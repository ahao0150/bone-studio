import { useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import type {
  AgentConfig,
  AgentSessionSummary,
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
} from '../../../agent/types';
import { Icon } from '../../../ui/icons';
import { AgentMessageList } from './AgentMessageList';
import { AgentSettingsDrawer } from './AgentSettingsDrawer';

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
  settingsOpen: boolean;
  settingsTab: 'models' | 'mcp' | 'prompt';
  onOpenSettings: (tab?: 'models' | 'mcp' | 'prompt') => void;
  onCloseSettings: () => void;
  onClose: () => void;
  onCreateSession: () => Promise<string | null>;
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => Promise<void>;
  onSendMessage: (prompt: string, attachments?: ChatAttachment[]) => Promise<boolean>;
  onAbortRun: () => Promise<void>;
  onApproveTool: (approvalId: string, decision: ApprovalDecision) => Promise<void>;
  onAnswerAsk: (askId: string, selected: string[], custom?: string, cancelled?: boolean) => Promise<void>;
  onSaveConfig: (patch: Partial<AgentConfig> & { clearApiKeyIds?: string[] }, toastMsg?: string) => Promise<boolean>;
  onTestProfile: (profile: ModelProfile) => Promise<{ ok: boolean; latencyMs: number; reply?: string; error?: string }>;
  onFetchModels: (profile: Partial<ModelProfile>) => Promise<{ ok: boolean; models: string[]; error?: string }>;
  onReconnectMcp: (serverId?: string) => Promise<void>;
  onRefreshMcp: () => Promise<void>;
}

async function fileToAttachment(file: File): Promise<ChatAttachment | null> {
  if (!file.type.startsWith('image/')) return null;
  return await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = typeof reader.result === 'string' ? reader.result : '';
      const comma = raw.indexOf(',');
      if (comma < 0) { resolve(null); return; }
      resolve({
        kind: 'image',
        mimeType: file.type || 'image/png',
        data: raw.slice(comma + 1),
        name: file.name,
      });
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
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
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const activeProfile = config?.profiles.find((p) => p.id === config.activeProfileId) ?? config?.profiles[0];
  const hasApiKey = Boolean(activeProfile && (activeProfile.hasApiKey || activeProfile.provider === 'ollama'));
  const mcpConnectedCount = mcpServers.filter((s) => s.status === 'connected').length;
  const showSlash = input.startsWith('/') && !input.includes('\n') && input.length <= 16;

  const handleSubmit = async () => {
    const trimmed = input.trim();
    if (trimmed === '/clear') {
      setInput('');
      setAttachments([]);
      await onCreateSession();
      return;
    }
    if (!trimmed && attachments.length === 0) return;
    if (isRunning) return;
    const sentPrompt = trimmed;
    const sentFiles = [...attachments];
    setInput('');
    setAttachments([]);
    const ok = await onSendMessage(sentPrompt, sentFiles);
    if (!ok) {
      setInput(sentPrompt);
      setAttachments(sentFiles);
    }
  };

  const onKeyDown = (ev: KeyboardEvent<HTMLTextAreaElement>) => {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.nativeEvent.isComposing) {
      ev.preventDefault();
      void handleSubmit();
    }
  };

  const onPaste = (ev: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(ev.clipboardData?.items ?? []);
    const imgItem = items.find((i) => i.type.startsWith('image/'));
    if (!imgItem) return;
    const file = imgItem.getAsFile();
    if (!file) return;
    ev.preventDefault();
    void fileToAttachment(file).then((att) => {
      if (att) setAttachments((prev) => [...prev.slice(-3), att]);
    });
  };

  return (
    <aside
      className="agent-dock"
      data-agent-dock=""
      style={{ width }}
    >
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
        onPickStarter={(prompt) => { void onSendMessage(prompt); }}
        onOpenSettings={(tab) => onOpenSettings(tab ?? 'models')}
        onApprove={(id, decision) => { void onApproveTool(id, decision); }}
        onAnswerAsk={(askId, selected, custom, cancelled) => { void onAnswerAsk(askId, selected, custom, cancelled); }}
      />

      <div className="agent-composer-wrap">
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
                    void onCreateSession();
                  } else {
                    setInput(cmd.text);
                  }
                }}
              >
                <code>{cmd.cmd}</code>
                <span>{cmd.label}</span>
              </button>
            ))}
          </div>
        )}

        {attachments.length > 0 && (
          <div className="agent-attach-strip">
            {attachments.map((att, idx) => (
              <div key={idx} className="agent-attach-thumb">
                <img src={`data:${att.mimeType};base64,${att.data}`} alt={att.name ?? '附图'} />
                <button
                  type="button"
                  title="移除图片"
                  onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                >
                  <Icon name="x" size={10} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="agent-composer-box">
          <textarea
            className="agent-textarea"
            data-agent-input=""
            rows={3}
            placeholder="输入需求，支持 / 快捷指令、粘贴参考图（Enter 发送，Shift+Enter 换行）"
            value={input}
            onChange={(e) => setInput(e.target.value)}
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
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                void Promise.all(files.map(fileToAttachment)).then((list) => {
                  const valid = list.filter((x): x is ChatAttachment => x !== null);
                  if (valid.length > 0) setAttachments((prev) => [...prev, ...valid].slice(-4));
                });
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="head-btn"
              title="附加图片"
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon name="paperclip" size={13} />
            </button>
            {isRunning ? (
              <button
                type="button"
                className="btn btn-danger agent-send-btn"
                data-agent-stop=""
                onClick={() => { void onAbortRun(); }}
              >
                <Icon name="stop" size={11} />
                <span>停止</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary agent-send-btn"
                data-agent-send=""
                disabled={!input.trim() && attachments.length === 0}
                onClick={() => { void handleSubmit(); }}
              >
                <Icon name="send" size={12} />
                <span>发送</span>
              </button>
            )}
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
