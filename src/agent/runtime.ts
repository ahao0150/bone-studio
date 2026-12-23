import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, isAbsolute, join, resolve } from 'node:path';
import { Agent, type AgentEvent, type AgentMessage, type AgentTool } from '@mariozechner/pi-agent-core';
import { completeSimple, type ImageContent, type Message, type Model, type TextContent, type ToolResultMessage } from '@mariozechner/pi-ai';
import { ASK_USER_TOOL_NAME, askUserToolMeta, buildAskAnswerText, createAskUserTool, type AskUserRequest } from './askTool';
import {
  buildAttachmentLlmBlocks,
  MAX_STORED_TEXT_CHARS,
  normalizeVisionImageMime,
  sanitizeAttachmentFileName,
} from './attachments';
import { createLocalTools, isPathInside, resolveToolPath, type LocalToolMeta } from './localTools';
import { BUILTIN_AGENT_SESSION_NAME, type ExposedMcpTool, McpHub } from './mcpHub';
import { AgentConfigStore, BUILTIN_MCP_ID } from './configStore';
import { AgentSessionStore, deriveSessionTitle } from './sessionStore';
import { buildSystemPrompt } from './systemPrompt';
import { createThinkTagSplitter } from './thinkSplitter';
import { TokenRateTracker } from './tokenRate';
import { pauseQueueAfterRun, resolveDelivery, RunQueue, type RunEndReason } from './runQueue';
import type {
  AgentDelivery,
  AgentQueueAction,
  AgentQueueState,
  AgentSessionData,
  AgentStreamEvent,
  ApprovalDecision,
  AskUserAnswer,
  ChatAttachment,
  ChatMessage,
  EditorContextSnapshot,
  MessagePart,
  ModelProfile,
  PendingApproval,
  PendingAsk,
  QueuedInput,
  ToolCallImage,
  ToolCallState,
} from './types';

/** 一次运行的用户输入（直接发送、队列续发、抢占发送共用） */
export interface AgentRunInput {
  sessionId: string;
  prompt: string;
  attachments?: ChatAttachment[];
  profileId?: string;
  editorContext?: EditorContextSnapshot | null;
}

export type SendChatResult =
  | { ok: true; delivery: 'started'; userMessageId: string; assistantMessageId: string }
  | { ok: true; delivery: 'queued'; userMessageId: string; queueItemId: string }
  | { ok: true; delivery: 'steered'; userMessageId: string; assistantMessageId: string };

/** 「立即发送」等待旧轮收尾的上限；超时则报错并保留输入，不强行并发开新轮 */
const PREEMPT_WAIT_MS = 10_000;
/** 输出速度采样间隔 */
const TOKEN_RATE_INTERVAL_MS = 500;
/** 估算校准比的合法区间，防止个别异常用量把估算带偏 */
const CALIBRATION_MIN = 0.3;
const CALIBRATION_MAX = 3;
/** 累计估算 token 达到该值才用实际用量校准估算系数 */
const CALIBRATION_MIN_TOKENS = 40;

function normalizePathKey(p: string): string {
  return process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p);
}

export interface AgentRuntimeOptions {
  configStore: AgentConfigStore;
  sessionStore: AgentSessionStore;
  mcpHub: McpHub;
  getDefaultWorkspaceRoot: () => string;
  getSkillDocPath?: () => string | undefined;
  /** 浏览器端上传的非图片附件暂存目录（用于引导 AI 通过 read_file/脚本按路径读取） */
  attachmentsDir?: string;
}

interface ActiveRunState {
  sessionId: string;
  agent: Agent;
  assistantMsg: ChatMessage;
  isRunning: boolean;
  pendingApproval: {
    info: PendingApproval;
    resolve: (decision: ApprovalDecision) => void;
  } | null;
  pendingAsk: {
    info: PendingAsk;
    resolve: (answer: AskUserAnswer) => void;
  } | null;
  /** 会话存储引用；引导消息要插在 assistant 消息之前持久化 */
  session: AgentSessionData;
  profile: ModelProfile;
  /** 'user_stop'：用户点停止（队列暂停）；'preempt'：被「立即发送」抢占（队列保留并照常续发） */
  abortReason?: 'user_stop' | 'preempt';
  /** pi 主循环已发出 agent_end：此后到达的引导不会再被排空 */
  loopEnded: boolean;
  /** 本次运行收尾（含持久化）后 resolve，供「立即发送」等待旧轮退出 */
  idle: Promise<void>;
  resolveIdle: () => void;
  /** 已提交但尚未送达模型的中途引导（按 pi 消息 timestamp 对应） */
  pendingSteers: { messageId: string; timestamp: number; message: ChatMessage }[];
  /** 中途引导的最终去向；收尾时同步到持久化副本 */
  steerStatus: Map<string, 'guided' | 'discarded'>;
  /** 随消息附带过的本地路径；工作区外读取这些路径不触发审批 */
  attachedPathKeys: Set<string>;
}

function isLocalBaseUrl(url: string): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(url.trim());
}

export function resolveEffectiveApiKey(profile: ModelProfile): string {
  const explicit = (profile.apiKey ?? '').trim();
  if (explicit) return explicit;
  if (profile.provider === 'ollama' || isLocalBaseUrl(profile.baseUrl)) {
    return 'not-needed';
  }
  return '';
}

export function toPiModel(profile: ModelProfile): Model<any> {
  const isCustomOpenAi =
    profile.api === 'openai-completions' &&
    (profile.provider === 'ollama' || profile.provider === 'custom-openai');

  return {
    id: profile.model,
    name: profile.name,
    api: profile.api,
    provider: profile.provider,
    baseUrl: profile.baseUrl,
    reasoning: profile.reasoning,
    input: profile.supportsImage ? ['text', 'image'] : ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: profile.contextWindow,
    maxTokens: profile.maxTokens,
    headers: profile.headers,
    ...(isCustomOpenAi
      ? {
          compat: {
            supportsStore: false,
            supportsDeveloperRole: false,
            maxTokensField: 'max_tokens' as const,
            supportsStrictMode: false,
          },
        }
      : {}),
  };
}

function chatHistoryToLlmMessages(messages: ChatMessage[], supportsImage: boolean): Message[] {
  const out: Message[] = [];
  for (const m of messages) {
    if (m.role === 'user') {
      const blocks: (TextContent | ImageContent)[] = [];
      const { textNotes, images } = buildAttachmentLlmBlocks(m.attachments, supportsImage);
      const combinedText = [m.text.trim(), ...textNotes].filter(Boolean).join('\n\n');
      if (combinedText) blocks.push({ type: 'text', text: combinedText });
      for (const img of images) {
        blocks.push({ type: 'image', data: img.data, mimeType: img.mimeType });
      }
      if (blocks.length === 0) blocks.push({ type: 'text', text: '(空消息)' });
      out.push({
        role: 'user',
        content: blocks,
        timestamp: m.createdAt,
      });
      continue;
    }

    if (m.role === 'assistant') {
      const toolNotes = (m.toolCalls ?? [])
        .map((tc) => `[工具 ${tc.name}: ${tc.status}]`)
        .join(' ');
      const combinedText = [m.text.trim(), toolNotes ? `\n${toolNotes}` : ''].join('').trim();
      if (!combinedText) continue;
      out.push({
        role: 'assistant',
        content: [{ type: 'text', text: combinedText }],
        api: 'openai-completions',
        provider: 'history',
        model: 'history',
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'stop',
        timestamp: m.createdAt,
      });
    }
  }
  return out;
}

const TOOL_OUTPUT_IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

const IMAGE_PATH_KEYS = new Set([
  'out',
  'path',
  'file',
  'image',
  'imagePath',
  'partOut',
  'frameOut',
  'preview',
  'output',
  'files',
  'images',
  'frames',
]);

/**
 * 从工具文本输出（典型为 JSON）中浅层识别生成的本地图片路径，
 * 使未传 `inline: true` 的渲染工具也能在工具卡片自动显示缩略图。
 */
export function extractImagePathsFromToolOutput(outputText: string, workspaceRoot: string): ToolCallImage[] {
  const trimmed = outputText.trim();
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }

  const found: string[] = [];
  const collect = (node: unknown, depth: number, inImageField: boolean): void => {
    if (depth > 3 || found.length >= 6 || node === null || node === undefined) return;
    if (typeof node === 'string') {
      if (inImageField && node.trim()) {
        found.push(node.trim());
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        collect(item, depth + 1, inImageField);
      }
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (IMAGE_PATH_KEYS.has(k)) {
          collect(v, depth + 1, true);
        } else if (v && typeof v === 'object') {
          collect(v, depth + 1, false);
        }
      }
    }
  };

  collect(parsed, 0, false);

  const images: ToolCallImage[] = [];
  const seen = new Set<string>();
  for (const rawPath of found) {
    const clean = rawPath.replace(/^file:\/{2,3}/i, '').replace(/^\/([a-zA-Z]:)/, '$1');
    const ext = extname(clean).toLowerCase();
    const mimeType = TOOL_OUTPUT_IMAGE_MIME[ext];
    if (!mimeType) continue;
    const resolved = isAbsolute(clean) ? resolve(clean) : resolve(workspaceRoot, clean);
    const dedupKey = resolved.toLowerCase();
    if (seen.has(dedupKey)) continue;
    try {
      if (!existsSync(resolved) || !statSync(resolved).isFile()) continue;
    } catch {
      continue;
    }
    seen.add(dedupKey);
    images.push({
      mimeType,
      url: `/api/agent/image?path=${encodeURIComponent(resolved)}`,
      alt: basename(resolved),
    });
    if (images.length >= 6) break;
  }
  return images;
}

function extractResultBlocks(result: unknown): {
  outputText: string;
  images: ToolCallImage[];
  diffPreview?: string;
} {
  const res = result as { content?: unknown[]; details?: { diffPreview?: unknown } } | undefined;
  const textParts: string[] = [];
  const images: ToolCallImage[] = [];
  for (const item of Array.isArray(res?.content) ? res.content : []) {
    if (!item || typeof item !== 'object') continue;
    const block = item as { type?: unknown; text?: unknown; data?: unknown; mimeType?: unknown };
    if (block.type === 'text' && typeof block.text === 'string') {
      textParts.push(block.text);
    } else if (block.type === 'image' && typeof block.data === 'string' && typeof block.mimeType === 'string') {
      images.push({ mimeType: block.mimeType, data: block.data });
    }
  }
  const diffPreview = typeof res?.details?.diffPreview === 'string' ? res.details.diffPreview : undefined;
  return {
    outputText: textParts.join('\n'),
    images,
    diffPreview,
  };
}

export class AgentRuntime {
  private readonly options: AgentRuntimeOptions;
  private readonly listeners = new Map<string, Set<(ev: AgentStreamEvent) => void>>();
  private readonly activeRuns = new Map<string, ActiveRunState>();
  /** 正在做首次 MCP 同步的会话：这段时间 run 尚未登记，需计入「忙碌」 */
  private readonly startingRuns = new Set<string>();
  /** 各会话待发送队列（仅当前进程内存，不跨进程恢复） */
  private readonly queues = new Map<string, RunQueue>();
  /** 各模型「实际输出 token ÷ 估算 token」的校准比，让流式估算逐轮逼近真实值 */
  private readonly tokenCalibration = new Map<string, number>();
  private readonly sessionApprovedKeys = new Map<string, Set<string>>();
  private mcpSynced = false;

  private queueOf(sessionId: string): RunQueue {
    let queue = this.queues.get(sessionId);
    if (!queue) {
      queue = new RunQueue();
      this.queues.set(sessionId, queue);
    }
    return queue;
  }

  private isBusy(sessionId: string): boolean {
    return this.activeRuns.has(sessionId) || this.startingRuns.has(sessionId);
  }

  constructor(options: AgentRuntimeOptions) {
    this.options = options;
  }

  async ensureMcpSynced(): Promise<void> {
    if (this.mcpSynced) return;
    await this.options.mcpHub.sync(this.options.configStore.get().mcpServers);
    this.mcpSynced = true;
  }

  async syncMcpConfig(): Promise<void> {
    await this.options.mcpHub.sync(this.options.configStore.get().mcpServers);
    this.mcpSynced = true;
  }

  private emit(sessionId: string, event: AgentStreamEvent): void {
    const subs = this.listeners.get(sessionId);
    if (!subs) return;
    for (const fn of subs) {
      try {
        fn(event);
      } catch {
        /* ignore subscriber error */
      }
    }
  }

  getSnapshot(sessionId: string): AgentStreamEvent | null {
    const stored = this.options.sessionStore.get(sessionId);
    if (!stored) return null;
    // 运行中优先用内存副本：其中的中途引导状态比磁盘上的更实时
    const active = this.activeRuns.get(sessionId);
    const session = active?.session ?? stored;
    const mergedSession: AgentSessionData = active
      ? { ...session, messages: [...session.messages, active.assistantMsg] }
      : session;
    return {
      type: 'snapshot',
      session: mergedSession,
      isRunning: Boolean(active?.isRunning),
      pendingApproval: active?.pendingApproval?.info ?? null,
      pendingAsk: active?.pendingAsk?.info ?? null,
      queue: this.queueOf(sessionId).snapshot(),
    };
  }

  subscribeSession(sessionId: string, listener: (ev: AgentStreamEvent) => void): () => void {
    let set = this.listeners.get(sessionId);
    if (!set) {
      set = new Set();
      this.listeners.set(sessionId, set);
    }
    set.add(listener);
    const snap = this.getSnapshot(sessionId);
    if (snap) listener(snap);
    return () => {
      const cur = this.listeners.get(sessionId);
      if (!cur) return;
      cur.delete(listener);
      if (cur.size === 0) this.listeners.delete(sessionId);
    };
  }

  private getSessionApprovals(sessionId: string): Set<string> {
    let set = this.sessionApprovedKeys.get(sessionId);
    if (!set) {
      set = new Set();
      this.sessionApprovedKeys.set(sessionId, set);
    }
    return set;
  }

  abortSession(sessionId: string, reason: 'user_stop' | 'preempt' = 'user_stop'): boolean {
    const active = this.activeRuns.get(sessionId);
    if (!active) return false;
    active.abortReason = reason;
    if (active.pendingAsk) {
      const pendingAsk = active.pendingAsk;
      active.pendingAsk = null;
      pendingAsk.resolve({ askId: pendingAsk.info.askId, answer: '', selected: [], cancelled: true });
    }
    if (active.pendingApproval) {
      const pending = active.pendingApproval;
      active.pendingApproval = null;
      pending.resolve('deny');
    }
    active.agent.abort();
    return true;
  }

  resolveAsk(
    sessionId: string,
    askId: string,
    payload: { selected?: string[]; custom?: string; cancelled?: boolean },
  ): boolean {
    const active = this.activeRuns.get(sessionId);
    if (!active?.pendingAsk || active.pendingAsk.info.askId !== askId) {
      return false;
    }
    const pending = active.pendingAsk;
    active.pendingAsk = null;
    const selected = (Array.isArray(payload.selected) ? payload.selected : [])
      .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
      .map((item) => item.trim());
    const custom = typeof payload.custom === 'string' ? payload.custom.trim() : '';
    const cancelled = payload.cancelled === true || (!selected.length && !custom);
    const answer = cancelled ? '' : buildAskAnswerText(selected, custom);
    pending.resolve({ askId, answer, selected, custom: custom || undefined, cancelled });
    return true;
  }

  resolveApproval(sessionId: string, approvalId: string, decision: ApprovalDecision): boolean {
    const active = this.activeRuns.get(sessionId);
    if (!active?.pendingApproval || active.pendingApproval.info.approvalId !== approvalId) {
      return false;
    }
    const pending = active.pendingApproval;
    active.pendingApproval = null;
    pending.resolve(decision);
    return true;
  }

  /** 发送前置校验：须在任何中止动作之前完成，避免停掉旧轮才发现发不出 */
  private assertCanSend(sessionId: string, profileId?: string): ModelProfile {
    const session = this.options.sessionStore.get(sessionId);
    if (!session) throw new Error('会话不存在');
    const profile = this.options.configStore.getActiveProfile(profileId || session.profileId);
    if (!profile) throw new Error('未找到可用模型配置');
    if (!resolveEffectiveApiKey(profile)) {
      throw new Error(`模型「${profile.name}」尚未配置 API Key，请点击右上角设置填写`);
    }
    return profile;
  }

  /**
   * 统一发送入口：按 `delivery` 与当前是否运行中裁决去向。
   * 空闲一律直接开新轮；运行中 `auto`/`queue` 入队，`steer` 引导当前轮，`now` 抢占开新轮。
   */
  async sendChat(params: AgentRunInput & { delivery?: AgentDelivery }): Promise<SendChatResult> {
    const { sessionId } = params;
    const delivery = resolveDelivery(params.delivery ?? 'auto', this.isBusy(sessionId));

    if (delivery === 'queue') {
      this.assertCanSend(sessionId, params.profileId);
      const item: QueuedInput = {
        id: `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        sessionId,
        createdAt: Date.now(),
        text: params.prompt,
        attachments: params.attachments ?? [],
        profileId: params.profileId,
        editorContext: params.editorContext,
      };
      const queue = this.queueOf(sessionId);
      queue.add(item);
      this.emit(sessionId, { type: 'queue_updated', queue: queue.snapshot() });
      return { ok: true, delivery: 'queued', userMessageId: item.id, queueItemId: item.id };
    }

    if (delivery === 'steer') return this.steerRun(params);
    if (delivery === 'now') return this.preemptAndStart(params);
    return this.startRun(params);
  }

  /** 「引导当前任务」：进入 pi 的 steering 队列，在当前轮下一个安全边界（工具批次之后）注入 */
  private async steerRun(params: AgentRunInput): Promise<SendChatResult> {
    const { sessionId, prompt, attachments = [] } = params;
    this.assertCanSend(sessionId, params.profileId);
    const active = this.activeRuns.get(sessionId);
    if (!active || active.loopEnded) {
      // 本轮已不会再排空引导：退化为排队，由收尾逻辑续发
      return this.sendChat({ ...params, delivery: 'queue' });
    }
    const profile = active.profile;
    const normalized = this.normalizeAttachments(attachments);
    const { textNotes, images } = buildAttachmentLlmBlocks(normalized, profile.supportsImage);
    const body = [prompt.trim(), ...textNotes].filter(Boolean).join('\n\n') || '请查看附带内容并协助处理。';

    const userMsg: ChatMessage = {
      id: `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      createdAt: Date.now(),
      text: prompt,
      attachments: normalized.length > 0 ? normalized : undefined,
      delivery: { kind: 'steer', status: 'pending', targetMessageId: active.assistantMsg.id },
    };
    // 中途消息在当前 assistant 消息之前持久化：重建上下文时模型看到的是「两条用户输入 → 一条回复」
    active.session.messages.push(userMsg);
    this.options.sessionStore.save(active.session);
    for (const att of normalized) {
      if (att.path?.trim()) active.attachedPathKeys.add(normalizePathKey(att.path.trim()));
    }
    this.emit(sessionId, { type: 'message_start', message: userMsg });

    // 仅发给模型的投影带中途提示，存储与界面始终是原文
    active.agent.steer({
      role: 'user',
      content: [
        { type: 'text', text: `用户在你工作期间发来了一条新消息：\n${body}\n\n这是用户对当前任务的中途补充，请在继续本轮工作时一并处理。` },
        ...images,
      ],
      timestamp: userMsg.createdAt,
    });
    active.pendingSteers.push({ messageId: userMsg.id, timestamp: userMsg.createdAt, message: userMsg });
    return { ok: true, delivery: 'steered', userMessageId: userMsg.id, assistantMessageId: active.assistantMsg.id };
  }

  /** 「立即发送」：中止当前回复，等旧轮收尾后以普通消息开新轮（队列中原有项保留） */
  private async preemptAndStart(input: AgentRunInput): Promise<SendChatResult> {
    this.assertCanSend(input.sessionId, input.profileId);
    const active = this.activeRuns.get(input.sessionId);
    if (active) {
      this.abortSession(input.sessionId, 'preempt');
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<'timeout'>((done) => {
        timer = setTimeout(() => done('timeout'), PREEMPT_WAIT_MS);
      });
      try {
        const outcome = await Promise.race([active.idle.then(() => 'idle' as const), timeout]);
        if (outcome === 'timeout') throw new Error('当前回复未能及时停止，请稍后重试');
      } finally {
        clearTimeout(timer);
      }
    }
    return this.startRun(input);
  }

  /**
   * 待发送队列操作：`remove` 移回输入框 / `resume` 继续 / `send_now` 立即发送 / `clear` 清空。
   * 返回是否实际生效（目标项已不在队列时为 false，前端据此决定要不要把内容移回输入框）。
   */
  async queueAction(sessionId: string, action: AgentQueueAction, itemId?: string): Promise<boolean> {
    const queue = this.queues.get(sessionId);
    if (!queue) return false;
    if (action === 'clear') {
      queue.clear();
      queue.resume();
      this.emit(sessionId, { type: 'queue_updated', queue: queue.snapshot() });
      return true;
    }
    if (action === 'resume') {
      queue.resume();
      this.emit(sessionId, { type: 'queue_updated', queue: queue.snapshot() });
      await this.drainQueue(sessionId);
      return true;
    }
    if (!itemId) return false;
    const entry = queue.remove(itemId);
    if (!entry) return false;
    this.emit(sessionId, { type: 'queue_updated', queue: queue.snapshot() });
    if (action === 'remove') return true;

    const { item } = entry;
    try {
      await this.preemptAndStart({
        sessionId,
        prompt: item.text,
        attachments: item.attachments,
        profileId: item.profileId,
        editorContext: item.editorContext,
      });
    } catch (err) {
      // 失败时原项原位放回，字段不变
      queue.restore(entry);
      this.emit(sessionId, { type: 'queue_updated', queue: queue.snapshot() });
      throw err;
    }
    return true;
  }

  /** 待发送队列快照（无队列的会话返回空队列，不创建条目） */
  getQueue(sessionId: string): AgentQueueState {
    const queue = this.queues.get(sessionId);
    return queue ? queue.snapshot() : { items: [], paused: false };
  }

  /** 删除会话时一并丢弃其待发送队列 */
  discardQueue(sessionId: string): void {
    this.queues.delete(sessionId);
  }

  /** 取队首开新轮；暂停或忙碌时不动作，启动失败则原位放回并暂停队列 */
  private async drainQueue(sessionId: string): Promise<void> {
    const queue = this.queues.get(sessionId);
    if (!queue || !queue.canAutoDrain() || this.isBusy(sessionId)) return;
    const entry = queue.takeFirst();
    if (!entry) return;
    this.emit(sessionId, { type: 'queue_updated', queue: queue.snapshot() });
    const { item } = entry;
    try {
      await this.startRun({
        sessionId,
        prompt: item.text,
        attachments: item.attachments,
        profileId: item.profileId,
        editorContext: item.editorContext,
      });
    } catch (err) {
      queue.restore(entry);
      queue.pause('error');
      this.emit(sessionId, { type: 'queue_updated', queue: queue.snapshot() });
      this.emit(sessionId, { type: 'error', error: err instanceof Error ? err.message : String(err) });
    }
  }

  /** 本轮收尾后的队列处置：手动停止/出错则暂停保留；被抢占时由抢占方接手，不在这里续发 */
  private afterRunEnd(sessionId: string, reason: RunEndReason): void {
    const queue = this.queues.get(sessionId);
    if (!queue || queue.length === 0) return;
    const pauseReason = pauseQueueAfterRun(reason);
    if (pauseReason) queue.pause(pauseReason);
    if (queue.isPaused || reason === 'preempt') {
      if (pauseReason) this.emit(sessionId, { type: 'queue_updated', queue: queue.snapshot() });
      return;
    }
    void this.drainQueue(sessionId);
  }

  /** 文本附件落盘暂存、路径归一化；直接发送、队列续发与中途引导共用 */
  private normalizeAttachments(attachments: ChatAttachment[]): ChatAttachment[] {
    return attachments.map((att): ChatAttachment => {
      if (att.kind === 'image') {
        const normMime = normalizeVisionImageMime(att.mimeType);
        return {
          ...att,
          mimeType: normMime ?? att.mimeType,
        };
      }
      if (att.kind === 'text') {
        let stagedPath = att.path?.trim() || undefined;
        const rawText = typeof att.textContent === 'string' ? att.textContent : '';
        if (!stagedPath && rawText && this.options.attachmentsDir) {
          try {
            mkdirSync(this.options.attachmentsDir, { recursive: true });
            const safeName = sanitizeAttachmentFileName(att.name || 'attachment.txt');
            const outPath = join(
              this.options.attachmentsDir,
              `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}_${safeName}`,
            );
            writeFileSync(outPath, rawText, 'utf8');
            stagedPath = outPath;
          } catch {
            /* 写入暂存失败时继续走纯文本内联 */
          }
        }
        const overStored = rawText.length > MAX_STORED_TEXT_CHARS;
        return {
          ...att,
          path: stagedPath,
          textContent: overStored ? rawText.slice(0, MAX_STORED_TEXT_CHARS) : rawText || undefined,
          truncated: Boolean(att.truncated) || overStored || undefined,
        };
      }
      return {
        ...att,
        path: att.path?.trim() || undefined,
      };
    });
  }

  /** 空闲时直接开新轮（`sendChat` 的主体；运行中调用会被拒绝） */
  private async startRun(params: AgentRunInput): Promise<Extract<SendChatResult, { delivery: 'started' }>> {
    const { sessionId, prompt, attachments = [], profileId, editorContext } = params;
    const session = this.options.sessionStore.get(sessionId);
    if (!session) throw new Error('会话不存在');
    if (this.isBusy(sessionId)) throw new Error('当前会话正在生成中，请等待完成或先停止');

    const config = this.options.configStore.get();
    const profile = this.options.configStore.getActiveProfile(profileId || session.profileId);
    if (!profile) throw new Error('未找到可用模型配置');
    const apiKey = resolveEffectiveApiKey(profile);
    if (!apiKey) {
      throw new Error(`模型「${profile.name}」尚未配置 API Key，请点击右上角设置填写`);
    }

    if (!this.mcpSynced) {
      // 首次 MCP 同步是真正的异步窗口：先登记为「启动中」，避免并发请求同时开两个 run
      this.startingRuns.add(sessionId);
      try {
        await this.ensureMcpSynced();
      } finally {
        this.startingRuns.delete(sessionId);
      }
    }

    const requestUserInput = async (req: AskUserRequest): Promise<AskUserAnswer> => {
      const askId = `ask_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const info: PendingAsk = {
        askId,
        sessionId,
        question: req.question,
        header: req.header,
        options: req.options,
        multiSelect: req.multiSelect,
        allowCustom: req.allowCustom,
        customHint: req.customHint,
      };
      const cancelledAnswer: AskUserAnswer = { askId, answer: '', selected: [], cancelled: true };
      const active = this.activeRuns.get(sessionId);
      if (!active || req.signal?.aborted) return cancelledAnswer;
      const answer = await new Promise<AskUserAnswer>((resolveAnswer) => {
        const onAbort = () => {
          if (active.pendingAsk?.info.askId === askId) active.pendingAsk = null;
          resolveAnswer(cancelledAnswer);
        };
        req.signal?.addEventListener('abort', onAbort, { once: true });
        active.pendingAsk = {
          info,
          resolve: (value) => {
            req.signal?.removeEventListener('abort', onAbort);
            resolveAnswer(value);
          },
        };
        this.emit(sessionId, { type: 'ask_required', ask: info });
      });
      this.emit(sessionId, { type: 'ask_resolved', askId, answer: answer.answer });
      return answer;
    };

    const workspaceRoot = editorContext?.workspaceDir?.trim() || config.defaultCwd || this.options.getDefaultWorkspaceRoot();
    const { tools: localTools, meta: localMeta } = createLocalTools(() => workspaceRoot);
    localMeta.set(ASK_USER_TOOL_NAME, askUserToolMeta());
    const exposedMcp: ExposedMcpTool[] = this.options.mcpHub.listAgentTools();
    // 每轮开工把当前任务同步到编辑器「AI 协作」面板；会话名由 McpHub 固定为项目名，模型改不了
    const taskLine = prompt.replace(/\s+/g, ' ').trim();
    // 同步调用也可能抛（hub 未就绪 / 测试替身缺方法）：面板同步失败不能打断本轮对话
    void Promise.resolve()
      .then(() => this.options.mcpHub.callTool(BUILTIN_MCP_ID, 'session_set', {
        name: BUILTIN_AGENT_SESSION_NAME,
        task: taskLine ? (taskLine.length > 40 ? `${taskLine.slice(0, 40)}…` : taskLine) : '附件处理',
      }))
      .catch(() => { /* 面板同步失败不影响对话 */ });
    const mcpByName = new Map(exposedMcp.map((m) => [m.tool.name, m]));
    const allTools: AgentTool<any>[] = [
      ...localTools,
      createAskUserTool(requestUserInput),
      ...exposedMcp.map((m) => m.tool),
    ];

    const normalizedAttachments = this.normalizeAttachments(attachments);

    const attachedPathKeys = new Set<string>();
    const collectAttachedPaths = (list?: ChatAttachment[]) => {
      for (const item of list ?? []) {
        if (item.path && item.path.trim()) {
          attachedPathKeys.add(normalizePathKey(item.path.trim()));
        }
      }
    };
    for (const hm of session.messages) collectAttachedPaths(hm.attachments);
    collectAttachedPaths(normalizedAttachments);

    const historyMessages = [...session.messages];
    const userMsg: ChatMessage = {
      id: `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      createdAt: Date.now(),
      text: prompt,
      attachments: normalizedAttachments.length > 0 ? normalizedAttachments : undefined,
    };
    session.messages.push(userMsg);
    session.profileId = profile.id;
    if (!session.title || session.title === '新对话') {
      session.title = deriveSessionTitle(session.messages);
    }
    this.options.sessionStore.save(session);
    this.emit(sessionId, { type: 'message_start', message: userMsg });

    const assistantMsg: ChatMessage = {
      id: `a_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'assistant',
      createdAt: Date.now(),
      text: '',
      thinking: '',
      parts: [],
      toolCalls: [],
    };
    this.emit(sessionId, { type: 'message_start', message: assistantMsg });
    this.emit(sessionId, { type: 'run_state', isRunning: true });

    const model = toPiModel(profile);
    const systemPrompt = buildSystemPrompt({
      config,
      workspaceRoot,
      editorContext,
      skillDocPath: this.options.getSkillDocPath?.(),
    });

    const toolStartedAt = new Map<string, number>();
    let partSeq = 0;
    let activeThinking: { id: string; startedAt: number } | null = null;
    let activeTextId: string | null = null;
    const thinkSplitter = createThinkTagSplitter();
    // 输出速度：本次请求的首 token 时刻 / 各次请求纯生成时长累计 / 估算校准比
    const calibration = this.tokenCalibration.get(profile.id) ?? 1;
    const tokenTracker = new TokenRateTracker();
    let turnFirstTokenAt: number | null = null;
    let generationMs = 0;
    let estimatedTotal = 0;

    const closeActiveThinking = () => {
      if (!activeThinking) return;
      const cur = activeThinking;
      activeThinking = null;
      const durationMs = Math.max(50, Date.now() - cur.startedAt);
      const part = assistantMsg.parts?.find((p) => p.type === 'thinking' && p.id === cur.id) as
        | Extract<MessagePart, { type: 'thinking' }>
        | undefined;
      if (part) {
        part.status = 'done';
        part.durationMs = durationMs;
      }
      this.emit(sessionId, { type: 'thinking_end', messageId: assistantMsg.id, partId: cur.id, durationMs });
    };

    const closeActiveText = () => {
      if (!activeTextId) return;
      const id = activeTextId;
      activeTextId = null;
      const part = assistantMsg.parts?.find((p) => p.type === 'text' && p.id === id) as
        | Extract<MessagePart, { type: 'text' }>
        | undefined;
      if (part) {
        part.status = 'done';
      }
      this.emit(sessionId, { type: 'text_end', messageId: assistantMsg.id, partId: id });
    };

    const appendThinking = (delta: string) => {
      if (!delta) return;
      closeActiveText();
      assistantMsg.parts ??= [];
      if (!activeThinking) {
        // 新段落忽略首部纯换行（常见于 <think>\n）
        const trimmedStart = delta.replace(/^\r?\n+/, '');
        if (!trimmedStart) return;
        const startedAt = Date.now();
        const id = `p_${++partSeq}`;
        activeThinking = { id, startedAt };
        assistantMsg.parts.push({
          id,
          type: 'thinking',
          text: trimmedStart,
          status: 'streaming',
          startedAt,
        });
        assistantMsg.thinking = (assistantMsg.thinking ?? '') + trimmedStart;
        this.emit(sessionId, {
          type: 'thinking_delta',
          messageId: assistantMsg.id,
          partId: id,
          startedAt,
          delta: trimmedStart,
        });
        return;
      }
      const part = assistantMsg.parts.find((p) => p.type === 'thinking' && p.id === activeThinking?.id) as
        | Extract<MessagePart, { type: 'thinking' }>
        | undefined;
      if (part) part.text += delta;
      assistantMsg.thinking = (assistantMsg.thinking ?? '') + delta;
      this.emit(sessionId, {
        type: 'thinking_delta',
        messageId: assistantMsg.id,
        partId: activeThinking.id,
        startedAt: activeThinking.startedAt,
        delta,
      });
    };

    const appendText = (delta: string) => {
      if (!delta) return;
      closeActiveThinking();
      assistantMsg.parts ??= [];
      if (!activeTextId) {
        const cleaned = delta.replace(/^\r?\n+/, '');
        if (!cleaned) return;
        const id = `p_${++partSeq}`;
        activeTextId = id;
        assistantMsg.parts.push({
          id,
          type: 'text',
          text: cleaned,
          status: 'streaming',
        });
        const sep = assistantMsg.text && !assistantMsg.text.endsWith('\n') ? '\n\n' : '';
        assistantMsg.text += `${sep}${cleaned}`;
        this.emit(sessionId, {
          type: 'text_delta',
          messageId: assistantMsg.id,
          partId: id,
          delta: cleaned,
        });
        return;
      }
      const part = assistantMsg.parts.find((p) => p.type === 'text' && p.id === activeTextId) as
        | Extract<MessagePart, { type: 'text' }>
        | undefined;
      if (part) part.text += delta;
      assistantMsg.text += delta;
      this.emit(sessionId, {
        type: 'text_delta',
        messageId: assistantMsg.id,
        partId: activeTextId,
        delta,
      });
    };

    const flushThinkSplitter = () => {
      for (const seg of thinkSplitter.flush()) {
        if (seg.kind === 'thinking') appendThinking(seg.text);
        else appendText(seg.text);
      }
    };

    const ensureToolCard = (
      toolCallId: string,
      toolName: string,
      args: Record<string, unknown>,
      status: ToolCallState['status'],
    ): ToolCallState => {
      flushThinkSplitter();
      closeActiveThinking();
      closeActiveText();
      assistantMsg.toolCalls ??= [];
      assistantMsg.parts ??= [];
      let card = assistantMsg.toolCalls.find((t) => t.id === toolCallId);
      const mcpInfo = mcpByName.get(toolName);
      if (!card) {
        const partId = `pt_${toolCallId}`;
        card = {
          id: toolCallId,
          name: toolName,
          source: mcpInfo ? 'mcp' : 'local',
          serverId: mcpInfo?.serverId,
          args,
          status,
        };
        assistantMsg.toolCalls.push(card);
        if (!assistantMsg.parts.some((p) => p.type === 'tool' && p.toolCallId === toolCallId)) {
          assistantMsg.parts.push({ id: partId, type: 'tool', toolCallId });
        }
        this.emit(sessionId, { type: 'tool_start', messageId: assistantMsg.id, partId, toolCall: { ...card } });
      } else {
        card.status = status;
        this.emit(sessionId, { type: 'tool_update', messageId: assistantMsg.id, toolCallId, patch: { status } });
      }
      return card;
    };

    const agent = new Agent({
      initialState: {
        systemPrompt,
        model,
        thinkingLevel: profile.reasoning ? profile.thinkingLevel : 'off',
        tools: allTools,
        messages: chatHistoryToLlmMessages(historyMessages, profile.supportsImage),
      },
      getApiKey: () => apiKey,
      // 同一安全边界把已等待的引导按提交顺序一次全部注入
      steeringMode: 'all',
      convertToLlm: (msgs: AgentMessage[]): Message[] =>
        msgs.filter(
          (m): m is Message => m.role === 'user' || m.role === 'assistant' || m.role === 'toolResult',
        ),
      beforeToolCall: async ({ toolCall, args }, signal) => {
        const mode = this.options.configStore.get().permissionMode;
        const argsObj = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
        const localInfo: LocalToolMeta | undefined = localMeta.get(toolCall.name);
        const mcpInfo = mcpByName.get(toolCall.name);
        const isReadOnly = localInfo ? localInfo.isReadOnly : Boolean(mcpInfo?.readOnlyHint);
        let outOfWorkspace = localInfo ? localInfo.isOutsideWorkspace(argsObj) : false;
        if (outOfWorkspace && toolCall.name === 'read_file' && typeof argsObj.path === 'string' && argsObj.path.trim()) {
          const targetAbs = resolveToolPath(workspaceRoot, argsObj.path);
          const inAttachmentsDir = Boolean(
            this.options.attachmentsDir && isPathInside(this.options.attachmentsDir, targetAbs),
          );
          if (inAttachmentsDir || attachedPathKeys.has(normalizePathKey(targetAbs))) {
            outOfWorkspace = false;
          }
        }

        let needApproval = false;
        if (mode === 'ask') {
          needApproval = !isReadOnly || outOfWorkspace;
        } else if (mode === 'workspace') {
          needApproval = toolCall.name === 'run_terminal' || outOfWorkspace;
        }

        const approvalKey = `${mcpInfo ? `mcp:${mcpInfo.serverId}` : 'local'}:${toolCall.name}${outOfWorkspace ? ':ext' : ''}`;
        if (needApproval && this.getSessionApprovals(sessionId).has(approvalKey)) {
          needApproval = false;
        }

        if (!needApproval) return undefined;

        const summary = localInfo
          ? localInfo.summarize(argsObj)
          : `调用 MCP 工具 ${mcpInfo ? `${mcpInfo.serverId} · ${mcpInfo.originalName}` : toolCall.name}`;

        ensureToolCard(toolCall.id, toolCall.name, argsObj, 'pending_approval');

        const approvalId = `ap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const approval: PendingApproval = {
          approvalId,
          sessionId,
          toolCallId: toolCall.id,
          toolName: toolCall.name,
          source: mcpInfo ? 'mcp' : 'local',
          serverId: mcpInfo?.serverId,
          summary,
          args: argsObj,
          outOfWorkspace,
        };

        const decision = await new Promise<ApprovalDecision>((resolveDecision) => {
          const active = this.activeRuns.get(sessionId);
          if (!active || signal?.aborted) {
            resolveDecision('deny');
            return;
          }
          const onAbort = () => {
            if (active.pendingApproval?.info.approvalId === approvalId) {
              active.pendingApproval = null;
            }
            resolveDecision('deny');
          };
          signal?.addEventListener('abort', onAbort, { once: true });
          active.pendingApproval = {
            info: approval,
            resolve: (d) => {
              signal?.removeEventListener('abort', onAbort);
              resolveDecision(d);
            },
          };
          this.emit(sessionId, { type: 'approval_required', approval });
        });

        this.emit(sessionId, { type: 'approval_resolved', approvalId, decision });

        if (decision === 'deny') {
          const card = assistantMsg.toolCalls?.find((t) => t.id === toolCall.id);
          if (card) {
            card.status = 'denied';
            card.outputText = '已由用户拒绝执行';
            card.isError = true;
          }
          this.emit(sessionId, {
            type: 'tool_end',
            messageId: assistantMsg.id,
            toolCallId: toolCall.id,
            patch: { status: 'denied', outputText: '已由用户拒绝执行', isError: true },
          });
          return { block: true, reason: '用户拒绝了此操作，请采用其他安全方式或向用户说明。' };
        }

        if (decision === 'session') {
          this.getSessionApprovals(sessionId).add(approvalKey);
        }
        ensureToolCard(toolCall.id, toolCall.name, argsObj, 'running');
        return undefined;
      },
    });

    let markIdle: () => void = () => undefined;
    const activeRun: ActiveRunState = {
      sessionId,
      agent,
      assistantMsg,
      isRunning: true,
      pendingApproval: null,
      pendingAsk: null,
      session,
      profile,
      loopEnded: false,
      idle: new Promise<void>((done) => {
        markIdle = done;
      }),
      resolveIdle: () => markIdle(),
      pendingSteers: [],
      steerStatus: new Map(),
      attachedPathKeys,
    };
    this.activeRuns.set(sessionId, activeRun);

    // 流式阶段每 500ms 推一次滑动窗口估算；工具执行等无输出阶段不推送
    let lastRateLabel = '';
    const rateTimer = setInterval(() => {
      if (turnFirstTokenAt === null || this.activeRuns.get(sessionId) !== activeRun) return;
      const raw = tokenTracker.rate(Date.now());
      if (raw === null) return;
      const tokensPerSecond = raw * calibration;
      const label = tokensPerSecond.toFixed(1);
      if (label === lastRateLabel) return;
      lastRateLabel = label;
      this.emit(sessionId, {
        type: 'token_rate',
        messageId: assistantMsg.id,
        estimatedTokens: Math.round(tokenTracker.tokens * calibration),
        tokensPerSecond,
        phase: 'streaming',
      });
    }, TOKEN_RATE_INTERVAL_MS);

    const unsubscribe = agent.subscribe((ev: AgentEvent) => {
      // pi 排空 steering 队列时原样发出 user 消息事件：据此把中途引导标记为「已送达」
      if (ev.type === 'message_start' && ev.message.role === 'user') {
        const idx = activeRun.pendingSteers.findIndex((s) => s.timestamp === (ev.message as { timestamp?: number }).timestamp);
        if (idx < 0) return;
        const [steered] = activeRun.pendingSteers.splice(idx, 1);
        steered.message.delivery = { kind: 'steer', status: 'guided', targetMessageId: assistantMsg.id };
        activeRun.steerStatus.set(steered.messageId, 'guided');
        this.emit(sessionId, { type: 'steer_state', messageId: steered.messageId, status: 'guided', targetMessageId: assistantMsg.id });
        return;
      }
      if (ev.type === 'agent_end') {
        activeRun.loopEnded = true;
        return;
      }
      if (ev.type === 'turn_start') {
        turnFirstTokenAt = null;
        return;
      }

      if (ev.type === 'message_update' && ev.message.role === 'assistant') {
        const sub = ev.assistantMessageEvent;
        if (sub.type === 'thinking_delta' || sub.type === 'text_delta' || sub.type === 'toolcall_delta') {
          const now = Date.now();
          if (turnFirstTokenAt === null) turnFirstTokenAt = now;
          tokenTracker.addDelta(sub.delta, now);
        }
        if (sub.type === 'thinking_start') {
          closeActiveText();
        } else if (sub.type === 'thinking_delta' && sub.delta) {
          appendThinking(sub.delta);
        } else if (sub.type === 'thinking_end') {
          closeActiveThinking();
        } else if (sub.type === 'text_delta' && sub.delta) {
          for (const seg of thinkSplitter.push(sub.delta)) {
            if (seg.kind === 'thinking') appendThinking(seg.text);
            else appendText(seg.text);
          }
        } else if (sub.type === 'text_end') {
          flushThinkSplitter();
          closeActiveText();
        }
        return;
      }

      if (ev.type === 'tool_execution_start') {
        toolStartedAt.set(ev.toolCallId, Date.now());
        const argsObj = (ev.args && typeof ev.args === 'object' ? ev.args : {}) as Record<string, unknown>;
        ensureToolCard(ev.toolCallId, ev.toolName, argsObj, 'running');
        return;
      }

      if (ev.type === 'tool_execution_update') {
        const { outputText } = extractResultBlocks(ev.partialResult);
        const card = assistantMsg.toolCalls?.find((t) => t.id === ev.toolCallId);
        if (card) card.outputText = outputText;
        this.emit(sessionId, {
          type: 'tool_update',
          messageId: assistantMsg.id,
          toolCallId: ev.toolCallId,
          patch: { outputText },
        });
        return;
      }

      if (ev.type === 'tool_execution_end') {
        const card = assistantMsg.toolCalls?.find((t) => t.id === ev.toolCallId);
        if (card?.status === 'denied') return;
        const started = toolStartedAt.get(ev.toolCallId);
        const durationMs = started ? Date.now() - started : undefined;
        const { outputText, images, diffPreview } = extractResultBlocks(ev.result);
        const finalImages =
          !ev.isError && images.length === 0 && outputText
            ? extractImagePathsFromToolOutput(outputText, workspaceRoot)
            : images;
        const nextStatus: ToolCallState['status'] = ev.isError ? 'error' : 'done';
        const patch: Partial<ToolCallState> = {
          status: nextStatus,
          outputText,
          images: finalImages.length > 0 ? finalImages : undefined,
          durationMs,
          isError: ev.isError,
          diffPreview,
        };
        if (card) Object.assign(card, patch);
        this.emit(sessionId, {
          type: 'tool_end',
          messageId: assistantMsg.id,
          toolCallId: ev.toolCallId,
          patch,
        });
        return;
      }

      if (ev.type === 'turn_end') {
        flushThinkSplitter();
        closeActiveThinking();
        closeActiveText();
        // 结算这次模型请求的纯生成时长与估算 token（工具执行等待不计入）
        if (turnFirstTokenAt !== null) {
          generationMs += Date.now() - turnFirstTokenAt;
          turnFirstTokenAt = null;
        }
        estimatedTotal += tokenTracker.tokens;
        tokenTracker.reset();
        if (ev.message.role === 'assistant') {
          if (ev.message.usage) {
            // 累计整条回复（可能含多次模型请求）的用量
            const u = ev.message.usage;
            const prev = assistantMsg.usage ?? { input: 0, output: 0, totalTokens: 0 };
            assistantMsg.usage = {
              input: prev.input + (u.input ?? 0),
              output: prev.output + (u.output ?? 0),
              totalTokens: prev.totalTokens + (u.totalTokens ?? 0),
            };
          }
          if (ev.message.stopReason === 'error' && ev.message.errorMessage) {
            assistantMsg.error = ev.message.errorMessage;
          } else if (ev.message.stopReason === 'aborted') {
            assistantMsg.error = assistantMsg.error || '已停止生成';
          }
        }
      }
    });

    const { textNotes, images: piImages } = buildAttachmentLlmBlocks(normalizedAttachments, profile.supportsImage);
    const llmPrompt = [prompt.trim(), ...textNotes].filter(Boolean).join('\n\n') || '请查看附带内容并协助处理。';

    void (async () => {
      try {
        await agent.prompt(llmPrompt, piImages.length > 0 ? piImages : undefined);
        await agent.waitForIdle();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!assistantMsg.error) assistantMsg.error = msg;
        this.emit(sessionId, { type: 'error', messageId: assistantMsg.id, error: msg });
      } finally {
        clearInterval(rateTimer);
        // 异常退出可能没有 turn_end：把进行中的流式阶段补结算进来
        if (turnFirstTokenAt !== null) {
          generationMs += Date.now() - turnFirstTokenAt;
          turnFirstTokenAt = null;
          estimatedTotal += tokenTracker.tokens;
        }
        // 尚未送达的中途引导：本轮已结束，标记为未送达（消息本身已持久化，不会丢）
        for (const steered of activeRun.pendingSteers) {
          activeRun.steerStatus.set(steered.messageId, 'discarded');
          this.emit(sessionId, { type: 'steer_state', messageId: steered.messageId, status: 'discarded', targetMessageId: assistantMsg.id });
        }
        activeRun.pendingSteers = [];
        unsubscribe();
        agent.clearAllQueues();
        flushThinkSplitter();
        closeActiveThinking();
        closeActiveText();

        // 本轮速度：优先服务商报告的输出 token，缺失时退回估算
        const reportedOutput = assistantMsg.usage?.output ?? 0;
        const finalTokens = reportedOutput > 0 ? reportedOutput : Math.round(estimatedTotal * calibration);
        if (generationMs > 0 && finalTokens > 0) {
          const tokensPerSecond = finalTokens / (generationMs / 1000);
          assistantMsg.stats = {
            outputTokens: finalTokens,
            generationMs: Math.round(generationMs),
            tokensPerSecond,
            estimated: reportedOutput <= 0,
          };
          this.emit(sessionId, {
            type: 'token_rate',
            messageId: assistantMsg.id,
            estimatedTokens: finalTokens,
            tokensPerSecond,
            phase: 'final',
          });
        }
        // 用本轮实测（报告值 ÷ 原始估算）校准系数，供同模型下一轮的流式估算
        if (reportedOutput > 0 && estimatedTotal >= CALIBRATION_MIN_TOKENS) {
          const ratio = Math.min(CALIBRATION_MAX, Math.max(CALIBRATION_MIN, reportedOutput / estimatedTotal));
          const prevRatio = this.tokenCalibration.get(profile.id);
          this.tokenCalibration.set(profile.id, prevRatio === undefined ? ratio : prevRatio * 0.6 + ratio * 0.4);
        }

        const latest = this.options.sessionStore.get(sessionId) ?? session;
        // 磁盘副本上的中途引导状态停留在提交时，按最终去向同步
        for (const [messageId, status] of activeRun.steerStatus) {
          const storedMsg = latest.messages.find((m) => m.id === messageId);
          if (storedMsg) storedMsg.delivery = { kind: 'steer', status, targetMessageId: assistantMsg.id };
        }
        latest.messages.push(assistantMsg);
        this.options.sessionStore.save(latest);
        this.activeRuns.delete(sessionId);
        activeRun.resolveIdle();
        this.emit(sessionId, { type: 'turn_done', message: assistantMsg, sessionTitle: latest.title });
        this.emit(sessionId, { type: 'run_state', isRunning: false });
        const reason: RunEndReason = activeRun.abortReason ?? (assistantMsg.error ? 'error' : 'completed');
        this.afterRunEnd(sessionId, reason);
      }
    })();

    return {
      ok: true,
      delivery: 'started',
      userMessageId: userMsg.id,
      assistantMessageId: assistantMsg.id,
    };
  }

  async testProfile(rawProfile: ModelProfile): Promise<{ ok: boolean; latencyMs: number; reply?: string; error?: string }> {
    const t0 = Date.now();
    const merged = this.mergeRawProfileWithStoredKey(rawProfile);
    const apiKey = resolveEffectiveApiKey(merged);
    if (!apiKey) {
      return { ok: false, latencyMs: Date.now() - t0, error: '请填写 API Key（本地 Ollama 可留空）' };
    }
    if (!merged.model.trim()) {
      return { ok: false, latencyMs: Date.now() - t0, error: '请填写模型 ID' };
    }
    try {
      const model = toPiModel({ ...merged, maxTokens: Math.min(merged.maxTokens || 128, 128) });
      const res = await completeSimple(
        model,
        {
          systemPrompt: 'Reply with a concise OK.',
          messages: [{ role: 'user', content: 'Say OK', timestamp: Date.now() }],
        },
        { apiKey, maxTokens: 64, signal: AbortSignal.timeout(20_000) },
      );
      if (res.stopReason === 'error') {
        return { ok: false, latencyMs: Date.now() - t0, error: res.errorMessage || '模型返回错误' };
      }
      const reply = res.content
        .filter((c): c is TextContent => c.type === 'text')
        .map((c) => c.text)
        .join('')
        .trim();
      return { ok: true, latencyMs: Date.now() - t0, reply: reply || 'OK' };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - t0, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async fetchModels(rawProfile: Partial<ModelProfile>): Promise<{ ok: boolean; models: string[]; error?: string }> {
    const merged = this.mergeRawProfileWithStoredKey(rawProfile as ModelProfile);
    const baseUrl = (merged.baseUrl || '').trim().replace(/\/+$/, '');
    const apiKey = resolveEffectiveApiKey(merged);
    if (!baseUrl) return { ok: false, models: [], error: '请填写 Base URL' };

    try {
      if (merged.api === 'google-generative-ai') {
        const res = await fetch(`${baseUrl}/models?key=${encodeURIComponent(apiKey)}`, {
          signal: AbortSignal.timeout(12_000),
        });
        if (!res.ok) return { ok: false, models: [], error: `HTTP ${res.status}` };
        const json = (await res.json()) as { models?: Array<{ name?: string }> };
        const models = (json.models ?? [])
          .map((m) => (m.name ?? '').replace(/^models\//, ''))
          .filter(Boolean);
        return { ok: true, models };
      }

      const headers: Record<string, string> = { ...(merged.headers ?? {}) };
      if (merged.api === 'anthropic-messages') {
        if (apiKey) headers['x-api-key'] = apiKey;
        headers['anthropic-version'] = '2023-06-01';
      } else if (apiKey && apiKey !== 'not-needed') {
        headers.Authorization = `Bearer ${apiKey}`;
      }

      const endpoint = baseUrl.endsWith('/v1') || /\/v\d+$/.test(baseUrl)
        ? `${baseUrl}/models`
        : `${baseUrl}/v1/models`;
      const res = await fetch(endpoint, { headers, signal: AbortSignal.timeout(12_000) });
      if (!res.ok) return { ok: false, models: [], error: `HTTP ${res.status}` };
      const json = (await res.json()) as { data?: Array<{ id?: string }>; models?: Array<{ id?: string; name?: string }> };
      const list = Array.isArray(json.data)
        ? json.data.map((m) => m.id ?? '').filter(Boolean)
        : Array.isArray(json.models)
          ? json.models.map((m) => m.id ?? m.name ?? '').filter(Boolean)
          : [];
      return { ok: true, models: list.sort() };
    } catch (err) {
      return { ok: false, models: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  private mergeRawProfileWithStoredKey(raw: Partial<ModelProfile>): ModelProfile {
    const stored = raw.id ? this.options.configStore.get().profiles.find((p) => p.id === raw.id) : undefined;
    const base = stored ?? {
      id: raw.id || 'temp',
      name: raw.name || '测试模型',
      provider: raw.provider || 'custom-openai',
      api: raw.api || 'openai-completions',
      baseUrl: raw.baseUrl || '',
      apiKey: '',
      model: raw.model || '',
      contextWindow: 128000,
      maxTokens: 4096,
      reasoning: Boolean(raw.reasoning),
      supportsImage: raw.supportsImage !== false,
      thinkingLevel: raw.thinkingLevel || 'off',
    };
    return {
      ...base,
      ...raw,
      apiKey: typeof raw.apiKey === 'string' && raw.apiKey.trim() ? raw.apiKey.trim() : base.apiKey,
    };
  }

  async dispose(): Promise<void> {
    for (const id of [...this.activeRuns.keys()]) {
      this.abortSession(id);
    }
    this.activeRuns.clear();
    this.queues.clear();
    await this.options.mcpHub.dispose();
  }
}
