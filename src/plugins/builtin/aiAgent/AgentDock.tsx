import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import { formatAttachmentSize, getAttachmentExtLabel } from '../../../agent/attachments';
import type {
  AgentConfig,
  AgentDelivery,
  AgentQueueAction,
  AgentQueueState,
  AgentSessionSummary,
  AgentTokenRateEvent,
  ApprovalDecision,
  ChatAttachment,
  ChatMessage,
  EditorContextSnapshot,
  McpServerRuntimeStatus,
  ModelProfile,
  PendingApproval,
  PendingAsk,
  PermissionMode,
  ProviderTemplate,
  QueuedInput,
} from '../../../agent/types';
import { hasFileTransfer } from '../../../ui/folderFiles';
import { Icon } from '../../../ui/icons';
import { AgentDeliverySplit } from './AgentDeliverySplit';
import {
  AgentMentionMenu,
  filterMentionItems,
  findMentionTrigger,
  formatMentionToken,
  type AgentMentionItem,
  type AgentMentionTab,
} from './AgentMentionMenu';
import { AgentMessageList } from './AgentMessageList';
import { AgentQueueBar } from './AgentQueueBar';
import { AgentSettingsDrawer } from './AgentSettingsDrawer';
import { prepareChatAttachment, snapshotFilesWithPaths, type DroppedFileInput } from './attachmentClient';

const MAX_ATTACHMENTS = 8;

const SLASH_COMMANDS = [
  { cmd: '/rig', label: '自动拆件与骨骼绑定', text: '请分析当前工程图片素材并规划合理的骨骼父子层级与插槽绑定。' },
  { cmd: '/animate', label: '创建或润色循环动画', text: '请为当前角色设计一个流畅的循环动作关键帧，并渲染检查。' },
  { cmd: '/render', label: '渲染预览并诊断画面', text: '请调用 render_frame 渲染当前骨架与关键帧画面，并给出修改建议。' },
  { cmd: '/clear', label: '新建空白对话', text: '' },
];

export interface AgentDockProps {
  width: number;
  config: AgentConfig | null;
  templates: ProviderTemplate[];
  mcpServers: McpServerRuntimeStatus[];
  sessions: AgentSessionSummary[];
  activeSessionId: string | null;
  messages: ChatMessage[];
  isRunning: boolean;
  pendingApproval: PendingApproval | null;
  pendingAsk: PendingAsk | null;
  chatError: string | null;
  editorContext: EditorContextSnapshot;
  mentionItems?: AgentMentionItem[];
  pendingDraft?: { text: string; seq: number } | null;
  onConsumePendingDraft?: () => void;
  /** 待发送队列与输出速度读数（均来自服务端事件） */
  queue: AgentQueueState;
  tokenRate: AgentTokenRateEvent | null;
  onQueueAction: (action: AgentQueueAction, itemId?: string) => Promise<boolean>;
  settingsOpen: boolean;
  settingsTab: 'models' | 'mcp' | 'prompt';
  onOpenSettings: (tab?: 'models' | 'mcp' | 'prompt') => void;
  onCloseSettings: () => void;
  onClose: () => void;
  onCreateSession: () => Promise<string | null>;
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => Promise<void>;
  onSendMessage: (prompt: string, attachments?: ChatAttachment[], delivery?: AgentDelivery) => Promise<boolean>;
  onAbortRun: () => Promise<void>;
  onApproveTool: (approvalId: string, decision: ApprovalDecision) => Promise<void>;
  onAnswerAsk: (askId: string, selected: string[], custom?: string, cancelled?: boolean) => Promise<void>;
  onSaveConfig: (patch: Partial<AgentConfig> & { clearApiKeyIds?: string[] }, toastMsg?: string) => Promise<boolean>;
  onTestProfile: (profile: ModelProfile) => Promise<{ ok: boolean; latencyMs: number; reply?: string; error?: string }>;
  onFetchModels: (profile: Partial<ModelProfile>) => Promise<{ ok: boolean; models: string[]; error?: string }>;
  onReconnectMcp: (serverId?: string) => Promise<void>;
  onRefreshMcp: () => Promise<void>;
}

function isFileDragEvent(dt: DataTransfer | null | undefined): boolean {
  if (!dt) return false;
  if (hasFileTransfer(dt)) return true;
  return Array.from(dt.types ?? []).includes('Files');
}

export function AgentDock(props: AgentDockProps) {
  const {
    width,
    config,
    templates,
    mcpServers,
    sessions,
    activeSessionId,
    messages,
    isRunning,
    pendingApproval,
    pendingAsk,
    chatError,
    editorContext,
    mentionItems = [],
    pendingDraft,
    onConsumePendingDraft,
    queue,
    tokenRate,
    onQueueAction,
    settingsOpen,
    settingsTab,
    onOpenSettings,
    onCloseSettings,
    onClose,
    onCreateSession,
    onSelectSession,
    onDeleteSession,
    onSendMessage,
    onAbortRun,
    onApproveTool,
    onAnswerAsk,
    onSaveConfig,
    onTestProfile,
    onFetchModels,
    onReconnectMcp,
    onRefreshMcp,
  } = props;

  const [input, setInput] = useState('');
  const [cursorPos, setCursorPos] = useState(0);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [attachingCount, setAttachingCount] = useState(0);
  const [dragActive, setDragActive] = useState(false);
  const [mentionTab, setMentionTab] = useState<AgentMentionTab>('all');
  const [mentionIndex, setMentionIndex] = useState(0);
  const [dismissedAtStart, setDismissedAtStart] = useState<number | null>(null);
  // 「立即发送」要等当前回复停下才返回，期间禁用队列按钮防止重复提交
  const [queueBusy, setQueueBusy] = useState(false);
  const dragDepthRef = useRef(0);
  const consumedDraftSeqRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const activeProfile = config?.profiles.find((p) => p.id === config.activeProfileId) ?? config?.profiles[0];
  const hasApiKey = Boolean(activeProfile && (activeProfile.hasApiKey || activeProfile.provider === 'ollama'));
  const mcpConnectedCount = mcpServers.filter((s) => s.status === 'connected').length;
  const showSlash = input.startsWith('/') && !input.includes('\n') && input.length <= 16;

  const mentionTrigger = useMemo(
    () => (showSlash ? null : findMentionTrigger(input, cursorPos)),
    [input, cursorPos, showSlash],
  );
  const showMention = Boolean(mentionTrigger && dismissedAtStart !== mentionTrigger.start);
  const filteredMentions = useMemo(
    () => (showMention && mentionTrigger ? filterMentionItems(mentionItems, mentionTab, mentionTrigger.query) : []),
    [showMention, mentionTrigger, mentionItems, mentionTab],
  );

  useEffect(() => {
    setMentionIndex(0);
  }, [mentionTrigger?.query, mentionTrigger?.start, mentionTab]);

  useEffect(() => {
    if (!mentionTrigger) {
      setDismissedAtStart(null);
      setMentionTab('all');
    } else if (dismissedAtStart !== null && dismissedAtStart !== mentionTrigger.start) {
      setDismissedAtStart(null);
    }
  }, [mentionTrigger, dismissedAtStart]);

  useEffect(() => {
    if (!pendingDraft?.text) return;
    if (consumedDraftSeqRef.current === pendingDraft.seq) return;
    consumedDraftSeqRef.current = pendingDraft.seq;
    const snippet = pendingDraft.text.trim();
    if (!snippet) {
      onConsumePendingDraft?.();
      return;
    }
    let nextCursor = 0;
    setInput((prev) => {
      const sep = prev.length > 0 && !/\s$/.test(prev) ? ' ' : '';
      const next = `${prev}${sep}${snippet} `;
      nextCursor = next.length;
      return next;
    });
    setDismissedAtStart(null);
    onConsumePendingDraft?.();
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const pos = nextCursor || el.value.length;
      el.setSelectionRange(pos, pos);
      setCursorPos(pos);
    });
  }, [pendingDraft, onConsumePendingDraft]);

  const addFileInputs = useCallback(async (items: DroppedFileInput[]) => {
    if (items.length === 0) return;
    setAttachingCount((c) => c + items.length);
    try {
      const prepared = await Promise.all(items.map((item) => prepareChatAttachment(item)));
      if (prepared.length > 0) {
        setAttachments((prev) => [...prev, ...prepared].slice(-MAX_ATTACHMENTS));
      }
    } finally {
      setAttachingCount((c) => Math.max(0, c - items.length));
      textareaRef.current?.focus();
    }
  }, []);

  const pickMention = useCallback((item: AgentMentionItem) => {
    if (!mentionTrigger) return;
    const token = `${formatMentionToken(item)} `;
    const nextValue = `${input.slice(0, mentionTrigger.start)}${token}${input.slice(mentionTrigger.end)}`;
    const nextPos = mentionTrigger.start + token.length;
    setInput(nextValue);
    setCursorPos(nextPos);
    setDismissedAtStart(null);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(nextPos, nextPos);
    });
  }, [input, mentionTrigger]);

  const openMentionTrigger = useCallback(() => {
    const el = textareaRef.current;
    const start = el ? el.selectionStart : input.length;
    const end = el ? el.selectionEnd : input.length;
    const before = input.slice(0, start);
    const needSpace = before.length > 0 && !/[\s,，、(\[（:：;；]$/.test(before);
    const insert = needSpace ? ' @' : '@';
    const nextValue = `${before}${insert}${input.slice(end)}`;
    const nextPos = start + insert.length;
    setInput(nextValue);
    setCursorPos(nextPos);
    setDismissedAtStart(null);
    setMentionTab('all');
    window.requestAnimationFrame(() => {
      const target = textareaRef.current;
      if (!target) return;
      target.focus();
      target.setSelectionRange(nextPos, nextPos);
    });
  }, [input]);

  // 空闲时任何投递方式都等同直接发送；运行中 auto = 加入队列，去向由服务端裁决
  const handleSubmit = async (delivery: AgentDelivery = 'auto') => {
    const trimmed = input.trim();
    if (trimmed === '/clear') {
      setInput('');
      setCursorPos(0);
      setAttachments([]);
      await onCreateSession();
      return;
    }
    if (!trimmed && attachments.length === 0) return;
    if (attachingCount > 0) return;
    const sentPrompt = trimmed;
    const sentFiles = [...attachments];
    setInput('');
    setCursorPos(0);
    setAttachments([]);
    const ok = await onSendMessage(sentPrompt, sentFiles, delivery);
    if (!ok) {
      setInput(sentPrompt);
      setCursorPos(sentPrompt.length);
      setAttachments(sentFiles);
    }
  };

  const restoreToComposer = (item: QueuedInput) => {
    setInput((prev) => (prev && !/\n$/.test(prev) ? `${prev}\n${item.text}` : `${prev}${item.text}`));
    if (item.attachments.length > 0) {
      setAttachments((prev) => [...prev, ...item.attachments].slice(-MAX_ATTACHMENTS));
    }
  };

  // 仅当服务端确认已移出队列才移回输入框：否则可能与自动续发撞车造成同一条消息发两遍
  const removeQueued = async (itemId: string) => {
    const item = queue.items.find((it) => it.id === itemId);
    if (!item || !(await onQueueAction('remove', itemId))) return;
    restoreToComposer(item);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const pos = el.value.length;
      el.setSelectionRange(pos, pos);
      setCursorPos(pos);
    });
  };

  const clearQueued = async () => {
    const items = [...queue.items];
    if (!(await onQueueAction('clear'))) return;
    items.forEach(restoreToComposer);
  };

  // resume / send_now 可能要等当前回复停下，期间锁定队列按钮
  const runQueueAction = async (action: AgentQueueAction, itemId?: string) => {
    setQueueBusy(true);
    try {
      await onQueueAction(action, itemId);
    } finally {
      setQueueBusy(false);
    }
  };

  const onKeyDown = (ev: KeyboardEvent<HTMLTextAreaElement>) => {
    if (showMention && !ev.nativeEvent.isComposing) {
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        if (filteredMentions.length > 0) {
          setMentionIndex((i) => (i + 1) % filteredMentions.length);
        }
        return;
      }
      if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        if (filteredMentions.length > 0) {
          setMentionIndex((i) => (i - 1 + filteredMentions.length) % filteredMentions.length);
        }
        return;
      }
      if (ev.key === 'Escape') {
        ev.preventDefault();
        if (mentionTrigger) setDismissedAtStart(mentionTrigger.start);
        return;
      }
      if ((ev.key === 'Enter' && !ev.shiftKey) || ev.key === 'Tab') {
        if (filteredMentions.length > 0) {
          ev.preventDefault();
          const chosen = filteredMentions[Math.min(mentionIndex, filteredMentions.length - 1)];
          if (chosen) pickMention(chosen);
          return;
        }
      }
    }

    if (ev.key === 'Enter' && !ev.shiftKey && !ev.nativeEvent.isComposing) {
      ev.preventDefault();
      // Ctrl/Alt+Enter 只在回复进行中有区别（空闲时都等同发送）
      const delivery: AgentDelivery = ev.ctrlKey || ev.metaKey ? 'now' : ev.altKey ? 'steer' : 'auto';
      void handleSubmit(delivery);
    }
  };

  const onPaste = (ev: ClipboardEvent<HTMLTextAreaElement>) => {
    const dt = ev.clipboardData;
    if (!dt) return;
    const rawFiles: File[] = [];
    if (dt.files && dt.files.length > 0) {
      rawFiles.push(...Array.from(dt.files));
    } else {
      for (const item of Array.from(dt.items ?? [])) {
        if (item.kind === 'file') {
          const f = item.getAsFile();
          if (f) rawFiles.push(f);
        }
      }
    }
    if (rawFiles.length === 0) return;
    ev.preventDefault();
    void addFileInputs(snapshotFilesWithPaths(rawFiles));
  };

  const onDockDragEnter = (ev: DragEvent<HTMLElement>) => {
    if (!isFileDragEvent(ev.dataTransfer)) return;
    ev.preventDefault();
    ev.stopPropagation();
    dragDepthRef.current += 1;
    setDragActive(true);
  };

  const onDockDragOver = (ev: DragEvent<HTMLElement>) => {
    if (!isFileDragEvent(ev.dataTransfer)) return;
    ev.preventDefault();
    ev.stopPropagation();
    ev.dataTransfer.dropEffect = 'copy';
  };

  const onDockDragLeave = (ev: DragEvent<HTMLElement>) => {
    if (!isFileDragEvent(ev.dataTransfer)) return;
    ev.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  };

  const onDockDrop = (ev: DragEvent<HTMLElement>) => {
    if (!isFileDragEvent(ev.dataTransfer)) return;
    ev.preventDefault();
    ev.stopPropagation();
    dragDepthRef.current = 0;
    setDragActive(false);
    const items = snapshotFilesWithPaths(ev.dataTransfer.files);
    if (items.length > 0) {
      void addFileInputs(items);
    }
  };

  return (
    <aside
      className={`agent-dock${dragActive ? ' drag-over' : ''}`}
      data-agent-dock=""
      style={{ width }}
      onDragEnter={onDockDragEnter}
      onDragOver={onDockDragOver}
      onDragLeave={onDockDragLeave}
      onDrop={onDockDrop}
    >
      {dragActive && (
        <div className="agent-drop-overlay" data-agent-drop-overlay="">
          <div className="agent-drop-card">
            <Icon name="paperclip" size={20} />
            <div className="agent-drop-title">松开即可添加到 AI 对话</div>
            <div className="agent-drop-sub">WebP 等图片自动转 PNG · HTML/TXT 转纯文本 · PSD 等保留路径</div>
          </div>
        </div>
      )}

      <div className="panel-head agent-dock-head">
        <Icon name="sparkle" size={13} className="agent-head-icon" />
        <span className="panel-title">AI 助手</span>
        <button
          type="button"
          className="agent-mcp-pill"
          data-agent-mcp-badge=""
          title="查看或配置 MCP 服务"
          onClick={() => onOpenSettings('mcp')}
        >
          <span className={`agent-status-dot status-${mcpConnectedCount > 0 ? 'connected' : 'disabled'}`} />
          <span>MCP {mcpConnectedCount}</span>
        </button>
        <span className="spacer" />
        <button
          type="button"
          className="head-btn"
          data-agent-new-session=""
          title="新建对话"
          onClick={() => { void onCreateSession(); }}
        >
          <Icon name="plus" size={13} />
        </button>
        <button
          type="button"
          className="head-btn"
          data-agent-open-settings=""
          title="模型、MCP 与系统提示词设置"
          onClick={() => onOpenSettings('models')}
        >
          <Icon name="settings" size={13} />
        </button>
        <button
          type="button"
          className="head-btn"
          data-agent-close=""
          title="收起 AI 对话面板"
          onClick={onClose}
        >
          <Icon name="x" size={13} />
        </button>
      </div>

      <div className="agent-session-bar">
        <select
          className="agent-session-select"
          data-agent-session-select=""
          value={activeSessionId ?? ''}
          onChange={(e) => onSelectSession(e.target.value)}
          title="切换历史对话"
        >
          {sessions.length === 0 && <option value="">新对话</option>}
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title} ({s.messageCount})
            </option>
          ))}
        </select>
        {activeSessionId && sessions.length > 0 && (
          <button
            type="button"
            className="head-btn"
            data-agent-delete-session=""
            title="删除当前对话"
            onClick={() => { void onDeleteSession(activeSessionId); }}
          >
            <Icon name="trash" size={12} />
          </button>
        )}
      </div>

      <AgentMessageList
        sessionId={activeSessionId}
        messages={messages}
        isRunning={isRunning}
        pendingApproval={pendingApproval}
        pendingAsk={pendingAsk}
        chatError={chatError}
        mcpConnectedCount={mcpConnectedCount}
        hasApiKey={hasApiKey}
        tokenRate={tokenRate}
        onPickStarter={(prompt) => { void onSendMessage(prompt); }}
        onOpenSettings={(tab) => onOpenSettings(tab ?? 'models')}
        onApprove={(id, decision) => { void onApproveTool(id, decision); }}
        onAnswerAsk={(askId, selected, custom, cancelled) => { void onAnswerAsk(askId, selected, custom, cancelled); }}
      />

      <div className="agent-composer-wrap">
        <AgentQueueBar
          queue={queue}
          busy={queueBusy}
          onRemove={(itemId) => { void removeQueued(itemId); }}
          onSendNow={(itemId) => { void runQueueAction('send_now', itemId); }}
          onResume={() => { void runQueueAction('resume'); }}
          onClear={() => { void clearQueued(); }}
        />
        <div className="agent-context-bar" data-agent-context-bar="">
          <span className="agent-context-chip" title="随对话自动同步给 AI 的当前编辑器上下文">
            {editorContext.projectName
              ? `工程: ${editorContext.projectName}${editorContext.selectedBone ? ` · 骨骼: ${editorContext.selectedBone}` : ''}`
              : '未打开工程（仅工作区环境）'}
          </span>
        </div>

        {showSlash && (
          <div className="agent-slash-pop" data-agent-slash-menu="">
            {SLASH_COMMANDS.filter((c) => c.cmd.startsWith(input.trim())).map((cmd) => (
              <button
                key={cmd.cmd}
                type="button"
                className="agent-slash-item"
                onClick={() => {
                  if (cmd.cmd === '/clear') {
                    setInput('');
                    setCursorPos(0);
                    void onCreateSession();
                  } else {
                    setInput(cmd.text);
                    setCursorPos(cmd.text.length);
                  }
                }}
              >
                <code>{cmd.cmd}</code>
                <span>{cmd.label}</span>
              </button>
            ))}
          </div>
        )}

        {showMention && (
          <AgentMentionMenu
            allItems={mentionItems}
            filteredItems={filteredMentions}
            activeTab={mentionTab}
            activeIndex={mentionIndex}
            hasProject={Boolean(editorContext.projectName || mentionItems.length > 0)}
            onSelectTab={setMentionTab}
            onHoverIndex={setMentionIndex}
            onPick={pickMention}
          />
        )}

        {(attachments.length > 0 || attachingCount > 0) && (
          <div className="agent-attach-strip" data-agent-attach-strip="">
            {attachments.map((att, idx) => (
              att.kind === 'image' ? (
                <div
                  key={idx}
                  className="agent-attach-thumb"
                  data-agent-attach-item="image"
                  data-agent-attach-mime={att.mimeType}
                  data-agent-attach-name={att.name ?? ''}
                  data-agent-attach-converted={att.convertedFrom || undefined}
                  title={[
                    att.name ?? '附图',
                    att.convertedFrom ? `已自动从 ${att.convertedFrom} 转为 ${att.mimeType}` : att.mimeType,
                    att.path ? `路径: ${att.path}` : '',
                  ].filter(Boolean).join('\n')}
                >
                  <img src={`data:${att.mimeType};base64,${att.data}`} alt={att.name ?? '附图'} />
                  {att.convertedFrom && <span className="agent-attach-badge">PNG</span>}
                  <button
                    type="button"
                    title="移除图片"
                    onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Icon name="x" size={10} />
                  </button>
                </div>
              ) : (
                <div
                  key={idx}
                  className={`agent-attach-chip kind-${att.kind}`}
                  data-agent-attach-item={att.kind}
                  data-agent-attach-name={att.name}
                  data-agent-attach-path={att.path || undefined}
                  title={[
                    att.name,
                    att.kind === 'text' ? '纯文本附件（AI 将按需读取或编辑）' : '路径附件（引导 AI 用工具读取）',
                    formatAttachmentSize(att.size),
                    att.path ? `路径: ${att.path}` : '',
                  ].filter(Boolean).join('\n')}
                >
                  <Icon name="file" size={12} className="agent-attach-chip-ico" />
                  <span className="agent-attach-chip-name">{att.name}</span>
                  <span className="agent-attach-chip-tag">
                    {att.kind === 'text' ? '文本' : getAttachmentExtLabel(att.name)}
                  </span>
                  <button
                    type="button"
                    className="agent-attach-chip-rm"
                    title="移除附件"
                    onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Icon name="x" size={10} />
                  </button>
                </div>
              )
            ))}
            {attachingCount > 0 && (
              <div className="agent-attach-loading">正在处理附件…</div>
            )}
          </div>
        )}

        <div className="agent-composer-box">
          <textarea
            ref={textareaRef}
            className="agent-textarea"
            data-agent-input=""
            rows={3}
            placeholder={isRunning
              ? 'AI 正在回复：Enter 加入队列，Ctrl+Enter 立即发送，Alt+Enter 引导当前任务（Shift+Enter 换行）'
              : '输入需求，支持 @ 引用骨骼/插槽/动画、/ 快捷指令、拖入或粘贴图片与文件（Enter 发送，Shift+Enter 换行）'}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setCursorPos(e.target.selectionStart ?? e.target.value.length);
            }}
            onClick={(e) => setCursorPos(e.currentTarget.selectionStart ?? 0)}
            onKeyUp={(e) => setCursorPos(e.currentTarget.selectionStart ?? 0)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
          />
          <div className="agent-composer-foot">
            <select
              className="agent-mini-select"
              data-agent-model-select=""
              title="切换当前模型"
              value={config?.activeProfileId ?? ''}
              onChange={(e) => { void onSaveConfig({ activeProfileId: e.target.value }); }}
            >
              {(config?.profiles ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <select
              className="agent-mini-select"
              data-agent-mode-select=""
              title="切换工具执行审批权限"
              value={config?.permissionMode ?? 'ask'}
              onChange={(e) => { void onSaveConfig({ permissionMode: e.target.value as PermissionMode }); }}
            >
              <option value="ask">每次确认</option>
              <option value="workspace">工作区免确认</option>
              <option value="auto">全自动</option>
            </select>
            <span className="spacer" />
            <div className="agent-composer-actions">
              <button
                type="button"
                className="head-btn agent-at-button"
                data-agent-mention-btn=""
                title="引用当前工程的骨骼、插槽或动画 (@)"
                onClick={openMentionTrigger}
              >
                @
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                data-agent-file-input=""
                style={{ display: 'none' }}
                onChange={(e) => {
                  const items = e.target.files ? snapshotFilesWithPaths(e.target.files) : [];
                  if (items.length > 0) void addFileInputs(items);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                className="head-btn"
                data-agent-attach-btn=""
                title="附加图片或文件（支持 WebP 自动转 PNG、TXT/HTML 纯文本、PSD 路径）"
                onClick={() => fileInputRef.current?.click()}
              >
                <Icon name="paperclip" size={13} />
              </button>
              {isRunning ? (
                <>
                  <AgentDeliverySplit
                    disabled={attachingCount > 0 || (!input.trim() && attachments.length === 0)}
                    onPick={(delivery) => { void handleSubmit(delivery); }}
                  />
                  <button
                    type="button"
                    className="btn btn-danger agent-stop-btn"
                    data-agent-stop=""
                    title="仅停止当前这一轮回复，队列中的后续消息会保留，需手动继续"
                    onClick={() => { void onAbortRun(); }}
                  >
                    <Icon name="stop" size={12} />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary agent-send-btn"
                  data-agent-send=""
                  disabled={attachingCount > 0 || (!input.trim() && attachments.length === 0)}
                  onClick={() => { void handleSubmit(); }}
                >
                  <Icon name="send" size={12} />
                  <span>发送</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {settingsOpen && config && (
        <AgentSettingsDrawer
          config={config}
          templates={templates}
          mcpServers={mcpServers}
          initialTab={settingsTab}
          onSaveConfig={onSaveConfig}
          onTestProfile={onTestProfile}
          onFetchModels={onFetchModels}
          onReconnectMcp={onReconnectMcp}
          onRefreshMcp={onRefreshMcp}
          onClose={onCloseSettings}
        />
      )}
    </aside>
  );
}
