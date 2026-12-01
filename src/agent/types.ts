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
  usage?: {
    input: number;
    output: number;
    totalTokens: number;
  };
}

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
  | { type: 'run_state'; isRunning: boolean };
