/**
 * 内置 AI Agent 共享类型（前后端共用，禁止引入 Node 专属依赖）。
 */

export type AgentApiType =
  | 'openai-completions'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'google-generative-ai';

export type AgentThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high';

export type PermissionMode = 'ask' | 'workspace' | 'auto';

export type ApprovalDecision = 'once' | 'session' | 'deny';

export interface ModelProfile {
  id: string;
  name: string;
  provider: string;
  api: AgentApiType;
  baseUrl: string;
  /** 仅后端持久化和请求大模型使用；返回给前端的 Public 配置会清空该字段 */
  apiKey?: string;
  /** 前端展示用掩码（如 sk-****1234） */
  apiKeyMask?: string;
  hasApiKey?: boolean;
  model: string;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  supportsImage: boolean;
  thinkingLevel: AgentThinkingLevel;
  headers?: Record<string, string>;
}

export interface McpServerConfig {
  id: string;
  name: string;
  enabled: boolean;
  builtin?: boolean;
  transport: 'stdio' | 'http' | 'sse';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
}

export interface McpToolBrief {
  name: string;
  description: string;
  readOnlyHint?: boolean;
}

export interface McpServerRuntimeStatus {
  id: string;
  name: string;
  enabled: boolean;
  builtin: boolean;
  transport: 'stdio' | 'http' | 'sse';
  status: 'connected' | 'connecting' | 'error' | 'disabled';
  error?: string;
  tools: McpToolBrief[];
}

export interface PromptPreset {
  id: string;
  name: string;
  prompt: string;
  builtin?: boolean;
}

export interface AgentConfig {
  activeProfileId: string;
  profiles: ModelProfile[];
  permissionMode: PermissionMode;
  includeBoneSkill: boolean;
  includeEditorContext: boolean;
  activePromptPresetId: string;
  customSystemPrompt: string;
  promptPresets: PromptPreset[];
  mcpServers: McpServerConfig[];
  defaultCwd?: string;
}

export interface ProviderTemplate {
  id: string;
  name: string;
  provider: string;
  api: AgentApiType;
  baseUrl: string;
  defaultModel: string;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  supportsImage: boolean;
  needsApiKey: boolean;
}

export interface EditorContextSnapshot {
  projectName?: string;
  collabKey?: string;
  armatureName?: string;
  animationName?: string;
  frame?: number;
  frameRate?: number;
  selectedBone?: string | null;
  selectedSlot?: string | null;
  editMode?: 'armature' | 'animation';
  workspaceDir?: string;
}

export type ChatAttachment =
  | {
      kind: 'image';
      mimeType: string;
      data: string;
      name?: string;
      /** 本地磁盘路径或后端暂存路径（可选） */
      path?: string;
      size?: number;
      /** 若由非 PNG/JPEG 格式自动转换（如 image/webp），记录原格式 */
      convertedFrom?: string;
    }
  | {
      kind: 'text';
      mimeType?: string;
      name: string;
      /** 纯文本内容（大文件可能截断，完整内容经 path 用 read_file 读取） */
      textContent?: string;
      truncated?: boolean;
      path?: string;
      size?: number;
    }
  | {
      kind: 'file';
      mimeType?: string;
      name: string;
      /** 二进制/设计文件（如 .psd）仅保留路径，引导 AI 用读写/脚本/MCP 工具处理 */
      path?: string;
      size?: number;
    };

export interface ToolCallImage {
  mimeType: string;
  data?: string;
  url?: string;
  alt?: string;
}

export interface ToolCallState {
  id: string;
  name: string;
  source: 'local' | 'mcp';
  serverId?: string;
  args: Record<string, unknown>;
  status: 'pending_approval' | 'running' | 'done' | 'error' | 'denied';
  outputText?: string;
  images?: ToolCallImage[];
  durationMs?: number;
  isError?: boolean;
  diffPreview?: string;
}

export type MessagePart =
  | {
      id: string;
      type: 'thinking';
      text: string;
      status: 'streaming' | 'done';
      startedAt: number;
      durationMs?: number;
    }
  | {
      id: string;
      type: 'text';
      text: string;
      status: 'streaming' | 'done';
    }
  | {
      id: string;
      type: 'tool';
      toolCallId: string;
    };

/**
 * 用户消息的运行中投递状态。只有「引导当前任务」的中途消息带此字段：
 * 消息在当前轮的下一个安全边界（工具批次之后、下一次模型请求之前）才送达模型。
 */
export interface MessageDelivery {
  kind: 'steer';
  status: 'pending' | 'guided' | 'discarded';
  /** 投向的 assistant 消息 id */
  targetMessageId: string;
}

/** 整轮生成的速度统计（outputTokens 为服务商报告值，缺失时为估算值） */
export interface MessageStats {
  outputTokens: number;
  /** 纯生成时长：各次模型请求「首 token → 流结束」的累计，不含工具执行等待 */
  generationMs: number;
  tokensPerSecond: number;
  estimated: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  createdAt: number;
  text: string;
  thinking?: string;
  parts?: MessagePart[];
  attachments?: ChatAttachment[];
  toolCalls?: ToolCallState[];
  error?: string;
  /** assistant 消息：本条回复全部模型请求的累计用量 */
  usage?: {
    input: number;
    output: number;
    totalTokens: number;
  };
  stats?: MessageStats;
  delivery?: MessageDelivery;
}

/**
 * 运行中提交输入的投递方式（借鉴 ZCode）：
 * - `auto`：空闲直接发送，运行中排队；
 * - `queue`：加入队列，等当前回复结束后自动按序发送；
 * - `steer`：引导当前任务，在下一个安全边界注入当前轮，不中断；
 * - `now`：立即发送，中止当前回复并以普通消息开新轮。
 */
export type AgentDelivery = 'auto' | 'queue' | 'steer' | 'now';

export interface QueuedInput {
  id: string;
  sessionId: string;
  createdAt: number;
  text: string;
  attachments: ChatAttachment[];
  profileId?: string;
  editorContext?: EditorContextSnapshot | null;
}

export interface AgentQueueState {
  items: QueuedInput[];
  /** 手动停止或出错后置 true：队列保留但不再自动续发，需用户点「继续」 */
  paused: boolean;
  pauseReason?: 'stopped' | 'error';
}

export type AgentQueueAction = 'remove' | 'resume' | 'send_now' | 'clear';

export interface AgentSessionSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  profileId?: string;
  messageCount: number;
}

export interface AgentSessionData {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  profileId?: string;
  messages: ChatMessage[];
}

export interface PendingApproval {
  approvalId: string;
  sessionId: string;
  toolCallId: string;
  toolName: string;
  source: 'local' | 'mcp';
  serverId?: string;
  summary: string;
  args: Record<string, unknown>;
  outOfWorkspace?: boolean;
}

export interface AskUserOption {
  label: string;
  description?: string;
  /** 回传给模型的取值，缺省用 label */
  value?: string;
}

/** AI 通过 `ask_user` 工具向用户发起的提问（等待前端作答） */
export interface PendingAsk {
  askId: string;
  sessionId: string;
  question: string;
  header?: string;
  options: AskUserOption[];
  multiSelect: boolean;
  allowCustom: boolean;
  customHint?: string;
}

export interface AskUserAnswer {
  askId: string;
  /** 最终回答文本（提交给模型）；取消时为空串 */
  answer: string;
  selected: string[];
  custom?: string;
  cancelled?: boolean;
}

export type AgentStreamEvent =
  | {
      type: 'snapshot';
      session: AgentSessionData;
      isRunning: boolean;
      pendingApproval: PendingApproval | null;
      pendingAsk?: PendingAsk | null;
      queue?: AgentQueueState;
    }
  | { type: 'message_start'; message: ChatMessage }
  | { type: 'text_delta'; messageId: string; partId?: string; delta: string }
  | { type: 'text_end'; messageId: string; partId: string }
  | { type: 'thinking_delta'; messageId: string; partId?: string; startedAt?: number; delta: string }
  | { type: 'thinking_end'; messageId: string; partId: string; durationMs: number }
  | { type: 'tool_start'; messageId: string; partId?: string; toolCall: ToolCallState }
  | { type: 'tool_update'; messageId: string; toolCallId: string; patch: Partial<ToolCallState> }
  | { type: 'tool_end'; messageId: string; toolCallId: string; patch: Partial<ToolCallState> }
  | { type: 'approval_required'; approval: PendingApproval }
  | { type: 'approval_resolved'; approvalId: string; decision: ApprovalDecision }
  | { type: 'ask_required'; ask: PendingAsk }
  | { type: 'ask_resolved'; askId: string; answer: string }
  | { type: 'turn_done'; message: ChatMessage; sessionTitle?: string }
  | { type: 'error'; messageId?: string; error: string }
  | { type: 'run_state'; isRunning: boolean }
  /** 待发送队列变化（整份快照，前端以此为准，不自行推断队列） */
  | { type: 'queue_updated'; queue: AgentQueueState }
  /** 中途引导消息已送达模型 / 因本轮结束而未送达 */
  | { type: 'steer_state'; messageId: string; status: 'guided' | 'discarded'; targetMessageId: string }
  /** 输出速度：`streaming` 为流式估算（前端标 ≈），`final` 为本轮准确值 */
  | {
      type: 'token_rate';
      messageId: string;
      estimatedTokens: number;
      tokensPerSecond: number;
      phase: 'streaming' | 'final';
    };

/** 最近一次输出速度读数（前端 state 直接复用事件形状） */
export type AgentTokenRateEvent = Extract<AgentStreamEvent, { type: 'token_rate' }>;
