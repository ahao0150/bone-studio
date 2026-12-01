import { useEffect, useState } from 'react';
import type {
  AgentApiType,
  AgentConfig,
  AgentThinkingLevel,
  McpServerConfig,
  McpServerRuntimeStatus,
  ModelProfile,
  PermissionMode,
  ProviderTemplate,
} from '../../../agent/types';
import { Icon } from '../../../ui/icons';

export interface AgentSettingsDrawerProps {
  config: AgentConfig;
  templates: ProviderTemplate[];
  mcpServers: McpServerRuntimeStatus[];
  initialTab: 'models' | 'mcp' | 'prompt';
  onSaveConfig: (patch: Partial<AgentConfig> & { clearApiKeyIds?: string[] }, toastMsg?: string) => Promise<boolean>;
  onTestProfile: (profile: ModelProfile) => Promise<{ ok: boolean; latencyMs: number; reply?: string; error?: string }>;
  onFetchModels: (profile: Partial<ModelProfile>) => Promise<{ ok: boolean; models: string[]; error?: string }>;
  onReconnectMcp: (serverId?: string) => Promise<void>;
  onRefreshMcp: () => Promise<void>;
  onClose: () => void;
}

function parseKeyValueLines(raw: string, sep: '=' | ':'): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf(sep);
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function AgentSettingsDrawer({
  config,
  templates,
  mcpServers,
  initialTab,
  onSaveConfig,
  onTestProfile,
  onFetchModels,
  onReconnectMcp,
  onRefreshMcp,
  onClose,
}: AgentSettingsDrawerProps) {
  const [tab, setTab] = useState<'models' | 'mcp' | 'prompt'>(initialTab);
  const [draft, setDraft] = useState<AgentConfig>(() => JSON.parse(JSON.stringify(config)) as AgentConfig);
  const [editingProfileId, setEditingProfileId] = useState<string>(config.activeProfileId || config.profiles[0]?.id || '');
  const [clearApiKeyIds, setClearApiKeyIds] = useState<string[]>([]);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);

  // 新增外部 MCP 表单状态
  const [showAddMcp, setShowAddMcp] = useState(false);
  const [newMcpName, setNewMcpName] = useState('');
  const [newMcpTransport, setNewMcpTransport] = useState<'stdio' | 'http' | 'sse'>('stdio');
  const [newMcpCommand, setNewMcpCommand] = useState('');
  const [newMcpArgs, setNewMcpArgs] = useState('');
  const [newMcpEnv, setNewMcpEnv] = useState('');
  const [newMcpUrl, setNewMcpUrl] = useState('');
  const [newMcpHeaders, setNewMcpHeaders] = useState('');

  // 新增自定义提示词预设状态
  const [newPresetName, setNewPresetName] = useState('');

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const currentProfile = draft.profiles.find((p) => p.id === editingProfileId) ?? draft.profiles[0];

  const updateProfile = (patch: Partial<ModelProfile>) => {
    if (!currentProfile) return;
    setTestResult(null);
    setDraft((prev) => ({
      ...prev,
      profiles: prev.profiles.map((p) => (p.id === currentProfile.id ? { ...p, ...patch } : p)),
    }));
  };

  const applyTemplate = (tpl: ProviderTemplate) => {
    if (!currentProfile) return;
    updateProfile({
      provider: tpl.provider,
      api: tpl.api,
      baseUrl: tpl.baseUrl,
      model: tpl.defaultModel,
      contextWindow: tpl.contextWindow,
      maxTokens: tpl.maxTokens,
      reasoning: tpl.reasoning,
      supportsImage: tpl.supportsImage,
      thinkingLevel: tpl.reasoning ? 'medium' : 'off',
    });
    setFetchedModels([]);
  };

  const addProfile = () => {
    const tpl = templates[0];
    const id = `profile_${Date.now().toString(36)}`;
    const next: ModelProfile = {
      id,
      name: `新模型 ${draft.profiles.length + 1}`,
      provider: tpl?.provider ?? 'custom-openai',
      api: tpl?.api ?? 'openai-completions',
      baseUrl: tpl?.baseUrl ?? 'https://api.openai.com/v1',
      apiKey: '',
      model: tpl?.defaultModel ?? 'gpt-4o-mini',
      contextWindow: tpl?.contextWindow ?? 128000,
      maxTokens: tpl?.maxTokens ?? 8192,
      reasoning: Boolean(tpl?.reasoning),
      supportsImage: tpl?.supportsImage !== false,
      thinkingLevel: 'off',
    };
    setDraft((prev) => ({
      ...prev,
      activeProfileId: prev.activeProfileId || id,
      profiles: [...prev.profiles, next],
    }));
    setEditingProfileId(id);
    setTestResult(null);
    setFetchedModels([]);
  };

  const removeProfile = (id: string) => {
    if (draft.profiles.length <= 1) return;
    const remaining = draft.profiles.filter((p) => p.id !== id);
    setDraft((prev) => ({
      ...prev,
      profiles: remaining,
      activeProfileId: prev.activeProfileId === id ? remaining[0].id : prev.activeProfileId,
    }));
    if (editingProfileId === id) setEditingProfileId(remaining[0].id);
  };

  const handleSave = async () => {
    setSaving(true);
    const ok = await onSaveConfig({ ...draft, clearApiKeyIds }, 'AI Agent 配置已保存');
    setSaving(false);
    if (ok) {
      setClearApiKeyIds([]);
      onClose();
    }
  };

  const handleTest = async () => {
    if (!currentProfile) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await onTestProfile(currentProfile);
      setTestResult({
        ok: res.ok,
        text: res.ok
          ? `连接成功（${res.latencyMs} ms）：${res.reply ?? 'OK'}`
          : `连接失败（${res.latencyMs} ms）：${res.error ?? '未知错误'}`,
      });
    } finally {
      setTesting(false);
    }
  };

  const handleFetchModels = async () => {
    if (!currentProfile) return;
    setFetchingModels(true);
    setTestResult(null);
    try {
      const res = await onFetchModels(currentProfile);
      if (res.ok) {
        setFetchedModels(res.models);
        setTestResult({ ok: true, text: `已获取 ${res.models.length} 个可用模型` });
      } else {
        setTestResult({ ok: false, text: `拉取模型失败：${res.error ?? '接口不支持'}` });
      }
    } finally {
      setFetchingModels(false);
    }
  };

  const handleAddMcp = () => {
    const name = newMcpName.trim();
    if (!name) return;
    const id = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || `mcp-${Date.now().toString(36)}`;
    const nextServer: McpServerConfig = {
      id: draft.mcpServers.some((s) => s.id === id) ? `${id}-${Date.now().toString(36).slice(-4)}` : id,
      name,
      enabled: true,
      builtin: false,
      transport: newMcpTransport,
      ...(newMcpTransport === 'stdio'
        ? {
            command: newMcpCommand.trim(),
            args: newMcpArgs.trim() ? newMcpArgs.trim().split(/\s+/) : [],
            env: parseKeyValueLines(newMcpEnv, '='),
          }
        : {
            url: newMcpUrl.trim(),
            headers: parseKeyValueLines(newMcpHeaders, ':'),
          }),
    };
    setDraft((prev) => ({ ...prev, mcpServers: [...prev.mcpServers, nextServer] }));
    setNewMcpName('');
    setNewMcpCommand('');
    setNewMcpArgs('');
    setNewMcpEnv('');
    setNewMcpUrl('');
    setNewMcpHeaders('');
    setShowAddMcp(false);
  };

  const statusById = new Map(mcpServers.map((s) => [s.id, s]));
  const selectedPreset = draft.promptPresets.find((p) => p.id === draft.activePromptPresetId);

  return (
    <div className="dialog-backdrop" data-agent-settings-dialog="" style={{ zIndex: 96 }} onClick={onClose}>
      <div className="panel dialog-panel agent-settings-panel" onClick={(e) => e.stopPropagation()}>
        <div className="panel-head">
          <Icon name="settings" size={13} />
          <span className="panel-title">AI Agent 设置</span>
          <div className="seg-control" style={{ marginLeft: 12 }}>
            <button
              type="button"
              className={`seg-btn${tab === 'models' ? ' on' : ''}`}
              data-agent-settings-tab="models"
              onClick={() => setTab('models')}
            >
              模型配置
            </button>
            <button
              type="button"
              className={`seg-btn${tab === 'mcp' ? ' on' : ''}`}
              data-agent-settings-tab="mcp"
              onClick={() => { setTab('mcp'); void onRefreshMcp(); }}
            >
              MCP 服务
            </button>
            <button
              type="button"
              className={`seg-btn${tab === 'prompt' ? ' on' : ''}`}
              data-agent-settings-tab="prompt"
              onClick={() => setTab('prompt')}
            >
              系统提示词与权限
            </button>
          </div>
          <span className="spacer" />
          <button type="button" className="head-btn" title="关闭" onClick={onClose}>
            <Icon name="x" size={13} />
          </button>
        </div>

        <div className="dialog-body agent-settings-body">
          {tab === 'models' && currentProfile && (
            <div className="agent-models-layout">
              <div className="agent-profile-sidebar">
                <div className="agent-sidebar-head">
                  <span>模型列表</span>
                  <button type="button" className="chip" data-agent-add-profile="" onClick={addProfile}>
                    <Icon name="plus" size={11} />
                    <span>新增</span>
                  </button>
                </div>
                <div className="agent-profile-list">
                  {draft.profiles.map((p) => (
                    <div
                      key={p.id}
                      className={`agent-profile-item${p.id === currentProfile.id ? ' selected' : ''}`}
                      data-agent-profile-item={p.id}
                      onClick={() => { setEditingProfileId(p.id); setTestResult(null); setFetchedModels([]); }}
                    >
                      <div className="agent-profile-item-top">
                        <span className="agent-profile-item-name">{p.name}</span>
                        {draft.activeProfileId === p.id && <span className="agent-badge-active">当前</span>}
                      </div>
                      <div className="agent-profile-item-sub">
                        {p.model || '未填模型'} · {p.hasApiKey || p.apiKey ? '已设 Key' : '未设 Key'}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="agent-profile-form">
                <div className="agent-template-bar">
                  <span className="muted" style={{ fontSize: 11 }}>快捷模板：</span>
                  {templates.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      className="chip"
                      data-agent-template={tpl.id}
                      onClick={() => applyTemplate(tpl)}
                    >
                      {tpl.name}
                    </button>
                  ))}
                </div>

                <div className="agent-form-grid">
                  <label>
                    <span>配置名称</span>
                    <input
                      type="text"
                      className="dialog-input"
                      data-agent-field="name"
                      value={currentProfile.name}
                      onChange={(e) => updateProfile({ name: e.target.value })}
                    />
                  </label>
                  <label>
                    <span>协议类型 (API)</span>
                    <select
                      value={currentProfile.api}
                      data-agent-field="api"
                      onChange={(e) => updateProfile({ api: e.target.value as AgentApiType })}
                    >
                      <option value="openai-completions">OpenAI Chat Completions 兼容</option>
                      <option value="openai-responses">OpenAI Responses API</option>
                      <option value="anthropic-messages">Anthropic Messages (Claude)</option>
                      <option value="google-generative-ai">Google Gemini API</option>
                    </select>
                  </label>
                  <label className="span-2">
                    <span>Base URL</span>
                    <input
                      type="text"
                      className="dialog-input"
                      data-agent-field="baseUrl"
                      placeholder="https://api.openai.com/v1"
                      value={currentProfile.baseUrl}
                      onChange={(e) => updateProfile({ baseUrl: e.target.value })}
                    />
                  </label>
                  <label className="span-2">
                    <span>API Key</span>
                    <div className="row" style={{ gap: 6 }}>
                      <input
                        type="password"
                        className="dialog-input"
                        data-agent-field="apiKey"
                        style={{ flex: 1 }}
                        placeholder={
                          currentProfile.hasApiKey && !clearApiKeyIds.includes(currentProfile.id)
                            ? `已保存 (${currentProfile.apiKeyMask ?? '****'}) — 留空保持不变`
                            : currentProfile.provider === 'ollama'
                              ? '本地 Ollama 可留空'
                              : '输入 sk-... API Key'
                        }
                        value={currentProfile.apiKey ?? ''}
                        onChange={(e) => {
                          setClearApiKeyIds((prev) => prev.filter((id) => id !== currentProfile.id));
                          updateProfile({ apiKey: e.target.value });
                        }}
                      />
                      {currentProfile.hasApiKey && !clearApiKeyIds.includes(currentProfile.id) && (
                        <button
                          type="button"
                          className="chip"
                          data-agent-clear-key=""
                          onClick={() => {
                            setClearApiKeyIds((prev) => [...prev, currentProfile.id]);
                            updateProfile({ apiKey: '', hasApiKey: false, apiKeyMask: '' });
                          }}
                        >
                          清除
                        </button>
                      )}
                    </div>
                  </label>
                  <label className="span-2">
                    <span>模型 ID</span>
                    <div className="row" style={{ gap: 6 }}>
                      <input
                        type="text"
                        className="dialog-input"
                        data-agent-field="model"
                        style={{ flex: 1 }}
                        value={currentProfile.model}
                        onChange={(e) => updateProfile({ model: e.target.value })}
                      />
                      <button
                        type="button"
                        className="btn"
                        data-agent-fetch-models=""
                        disabled={fetchingModels}
                        onClick={() => { void handleFetchModels(); }}
                      >
                        {fetchingModels ? '拉取中…' : '拉取模型'}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        data-agent-test-profile=""
                        disabled={testing}
                        onClick={() => { void handleTest(); }}
                      >
                        {testing ? '测试中…' : '测试连接'}
                      </button>
                    </div>
                  </label>
                  {fetchedModels.length > 0 && (
                    <div className="span-2 agent-fetched-models">
                      {fetchedModels.slice(0, 32).map((m) => (
                        <button
                          key={m}
                          type="button"
                          className={`chip${currentProfile.model === m ? ' on' : ''}`}
                          onClick={() => updateProfile({ model: m })}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  )}
                  <label>
                    <span>上下文窗口</span>
                    <input
                      type="number"
                      className="dialog-input"
                      value={currentProfile.contextWindow}
                      onChange={(e) => updateProfile({ contextWindow: Number(e.target.value) || 128000 })}
                    />
                  </label>
                  <label>
                    <span>最大输出 Tokens</span>
                    <input
                      type="number"
                      className="dialog-input"
                      value={currentProfile.maxTokens}
                      onChange={(e) => updateProfile({ maxTokens: Number(e.target.value) || 4096 })}
                    />
                  </label>
                  <label>
                    <span>思考强度</span>
                    <select
                      value={currentProfile.thinkingLevel}
                      disabled={!currentProfile.reasoning}
                      onChange={(e) => updateProfile({ thinkingLevel: e.target.value as AgentThinkingLevel })}
                    >
                      <option value="off">关闭</option>
                      <option value="minimal">极简 (minimal)</option>
                      <option value="low">低 (low)</option>
                      <option value="medium">中 (medium)</option>
                      <option value="high">高 (high)</option>
                    </select>
                  </label>
                  <div className="agent-form-checks">
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        checked={currentProfile.supportsImage}
                        onChange={(e) => updateProfile({ supportsImage: e.target.checked })}
                      />
                      <span>支持视觉图片</span>
                    </label>
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        checked={currentProfile.reasoning}
                        onChange={(e) => updateProfile({ reasoning: e.target.checked })}
                      />
                      <span>推理模型</span>
                    </label>
                  </div>
                </div>

                {testResult && (
                  <div className={`agent-test-banner ${testResult.ok ? 'ok' : 'err'}`} data-agent-test-result="">
                    {testResult.text}
                  </div>
                )}

                <div className="agent-profile-footer">
                  <button
                    type="button"
                    className="btn"
                    disabled={draft.activeProfileId === currentProfile.id}
                    onClick={() => setDraft((prev) => ({ ...prev, activeProfileId: currentProfile.id }))}
                  >
                    {draft.activeProfileId === currentProfile.id ? '已设为默认模型' : '设为当前默认模型'}
                  </button>
                  {draft.profiles.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={() => removeProfile(currentProfile.id)}
                    >
                      删除此配置
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === 'mcp' && (
            <div className="agent-mcp-tab">
              <div className="agent-mcp-toolbar">
                <span className="muted" style={{ fontSize: 11.5 }}>
                  BoneStudio 内置 MCP 自动与编辑器共享工作区与实时协同状态，也可挂载外部 stdio / HTTP / SSE MCP 服务。
                </span>
                <div className="row" style={{ gap: 6 }}>
                  <button type="button" className="btn" onClick={() => { void onReconnectMcp(); }}>
                    全部重连
                  </button>
                  <button type="button" className="btn btn-primary" data-agent-add-mcp-btn="" onClick={() => setShowAddMcp((v) => !v)}>
                    <Icon name="plus" size={12} />
                    <span>添加外部 MCP</span>
                  </button>
                </div>
              </div>

              {showAddMcp && (
                <div className="agent-mcp-add-card" data-agent-mcp-add-form="">
                  <div className="agent-form-grid">
                    <label>
                      <span>服务名称</span>
                      <input
                        type="text"
                        className="dialog-input"
                        placeholder="如 filesystem / blender"
                        value={newMcpName}
                        onChange={(e) => setNewMcpName(e.target.value)}
                      />
                    </label>
                    <label>
                      <span>传输方式</span>
                      <select value={newMcpTransport} onChange={(e) => setNewMcpTransport(e.target.value as 'stdio' | 'http' | 'sse')}>
                        <option value="stdio">stdio（本地进程）</option>
                        <option value="http">Streamable HTTP</option>
                        <option value="sse">SSE</option>
                      </select>
                    </label>
                    {newMcpTransport === 'stdio' ? (
                      <>
                        <label>
                          <span>命令 (command)</span>
                          <input
                            type="text"
                            className="dialog-input"
                            placeholder="npx / python / node"
                            value={newMcpCommand}
                            onChange={(e) => setNewMcpCommand(e.target.value)}
                          />
                        </label>
                        <label>
                          <span>参数 (args，空格分隔)</span>
                          <input
                            type="text"
                            className="dialog-input"
                            placeholder="-y @modelcontextprotocol/server-filesystem ."
                            value={newMcpArgs}
                            onChange={(e) => setNewMcpArgs(e.target.value)}
                          />
                        </label>
                        <label className="span-2">
                          <span>环境变量 (可选，每行 KEY=VALUE)</span>
                          <textarea
                            className="dialog-input agent-textarea-sm"
                            value={newMcpEnv}
                            onChange={(e) => setNewMcpEnv(e.target.value)}
                          />
                        </label>
                      </>
                    ) : (
                      <>
                        <label className="span-2">
                          <span>服务 URL</span>
                          <input
                            type="text"
                            className="dialog-input"
                            placeholder="http://127.0.0.1:8080/mcp"
                            value={newMcpUrl}
                            onChange={(e) => setNewMcpUrl(e.target.value)}
                          />
                        </label>
                        <label className="span-2">
                          <span>请求头 (可选，每行 Key: Value)</span>
                          <textarea
                            className="dialog-input agent-textarea-sm"
                            value={newMcpHeaders}
                            onChange={(e) => setNewMcpHeaders(e.target.value)}
                          />
                        </label>
                      </>
                    )}
                  </div>
                  <div className="row" style={{ justifyContent: 'flex-end', gap: 6, marginTop: 8 }}>
                    <button type="button" className="btn" onClick={() => setShowAddMcp(false)}>取消</button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={!newMcpName.trim() || (newMcpTransport === 'stdio' ? !newMcpCommand.trim() : !newMcpUrl.trim())}
                      onClick={handleAddMcp}
                    >
                      添加到列表（需点击保存生效）
                    </button>
                  </div>
                </div>
              )}

              <div className="agent-mcp-list">
                {draft.mcpServers.map((srv) => {
                  const st = statusById.get(srv.id);
                  const tools = st?.tools ?? [];
                  const expanded = Boolean(expandedTools[srv.id]);
                  const state = st?.status ?? (srv.enabled ? 'connecting' : 'disabled');
                  return (
                    <div key={srv.id} className="agent-mcp-card" data-agent-mcp-card={srv.id}>
                      <div className="agent-mcp-card-head">
                        <span className={`agent-status-dot status-${state}`} />
                        <strong>{srv.name}</strong>
                        {srv.builtin && <span className="agent-badge-builtin">内置</span>}
                        <span className="agent-badge-mono">{srv.transport}</span>
                        <span className="muted" style={{ fontSize: 11 }}>
                          {state === 'connected'
                            ? `已连接 · ${tools.length} 个工具`
                            : state === 'error'
                              ? `失败: ${st?.error ?? '连接错误'}`
                              : state === 'disabled'
                                ? '已禁用'
                                : '连接中…'}
                        </span>
                        <span className="spacer" />
                        <label className="checkbox" style={{ fontSize: 11 }}>
                          <input
                            type="checkbox"
                            checked={srv.enabled}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                mcpServers: prev.mcpServers.map((m) => (m.id === srv.id ? { ...m, enabled: e.target.checked } : m)),
                              }))
                            }
                          />
                          <span>启用</span>
                        </label>
                        {tools.length > 0 && (
                          <button
                            type="button"
                            className="chip"
                            onClick={() => setExpandedTools((prev) => ({ ...prev, [srv.id]: !prev[srv.id] }))}
                          >
                            {expanded ? '收起工具' : `查看工具 (${tools.length})`}
                          </button>
                        )}
                        <button type="button" className="chip" onClick={() => { void onReconnectMcp(srv.id); }}>
                          重连
                        </button>
                        {!srv.builtin && (
                          <button
                            type="button"
                            className="chip"
                            onClick={() =>
                              setDraft((prev) => ({
                                ...prev,
                                mcpServers: prev.mcpServers.filter((m) => m.id !== srv.id),
                              }))
                            }
                          >
                            移除
                          </button>
                        )}
                      </div>
                      {!srv.builtin && (
                        <div className="agent-mcp-meta">
                          {srv.transport === 'stdio' ? `${srv.command ?? ''} ${(srv.args ?? []).join(' ')}` : srv.url}
                        </div>
                      )}
                      {expanded && tools.length > 0 && (
                        <div className="agent-mcp-tools-grid">
                          {tools.map((t) => (
                            <span key={t.name} className="agent-mcp-tool-chip" title={t.description}>
                              {t.name}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {tab === 'prompt' && (
            <div className="agent-prompt-tab">
              <div className="agent-form-grid">
                <label>
                  <span>角色系统提示词预设</span>
                  <select
                    value={draft.activePromptPresetId}
                    data-agent-preset-select=""
                    onChange={(e) => setDraft((prev) => ({ ...prev, activePromptPresetId: e.target.value }))}
                  >
                    {draft.promptPresets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}{p.builtin ? '（内置）' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>工具执行权限策略</span>
                  <select
                    value={draft.permissionMode}
                    data-agent-permission-select=""
                    onChange={(e) => setDraft((prev) => ({ ...prev, permissionMode: e.target.value as PermissionMode }))}
                  >
                    <option value="ask">每次确认写入 / 命令 / MCP 修改</option>
                    <option value="workspace">工作区写操作与 MCP 免确认（命令仍询问）</option>
                    <option value="auto">全自动（文件/终端/MCP 均直接执行）</option>
                  </select>
                </label>
              </div>

              {selectedPreset && (
                <div className="agent-preset-box">
                  <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <span className="muted" style={{ fontSize: 11 }}>
                      当前预设内容{selectedPreset.builtin ? '（内置只读）' : '（可编辑）'}
                    </span>
                    <div className="row" style={{ gap: 6 }}>
                      <input
                        type="text"
                        className="dialog-input"
                        placeholder="新预设名称"
                        style={{ width: 130, height: 24, fontSize: 11 }}
                        value={newPresetName}
                        onChange={(e) => setNewPresetName(e.target.value)}
                      />
                      <button
                        type="button"
                        className="chip"
                        disabled={!newPresetName.trim()}
                        onClick={() => {
                          const id = `preset_${Date.now().toString(36)}`;
                          const promptText = draft.customSystemPrompt.trim() || selectedPreset.prompt;
                          setDraft((prev) => ({
                            ...prev,
                            activePromptPresetId: id,
                            promptPresets: [...prev.promptPresets, { id, name: newPresetName.trim(), prompt: promptText, builtin: false }],
                          }));
                          setNewPresetName('');
                        }}
                      >
                        存为新预设
                      </button>
                      {!selectedPreset.builtin && (
                        <button
                          type="button"
                          className="chip"
                          onClick={() =>
                            setDraft((prev) => {
                              const nextList = prev.promptPresets.filter((p) => p.id !== selectedPreset.id);
                              return {
                                ...prev,
                                promptPresets: nextList,
                                activePromptPresetId: nextList[0]?.id ?? 'general-studio',
                              };
                            })
                          }
                        >
                          删除预设
                        </button>
                      )}
                    </div>
                  </div>
                  <textarea
                    className="dialog-input agent-textarea-md"
                    readOnly={Boolean(selectedPreset.builtin)}
                    value={selectedPreset.prompt}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        promptPresets: prev.promptPresets.map((p) =>
                          p.id === selectedPreset.id ? { ...p, prompt: e.target.value } : p,
                        ),
                      }))
                    }
                  />
                </div>
              )}

              <div className="agent-prompt-switches">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={draft.includeBoneSkill}
                    onChange={(e) => setDraft((prev) => ({ ...prev, includeBoneSkill: e.target.checked }))}
                  />
                  <span>自动注入 BoneStudio 骨骼动画 MCP 技能规范</span>
                </label>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={draft.includeEditorContext}
                    onChange={(e) => setDraft((prev) => ({ ...prev, includeEditorContext: e.target.checked }))}
                  />
                  <span>自动注入当前打开工程 / 骨架 / 选中骨骼等编辑器实时上下文</span>
                </label>
              </div>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <span style={{ fontSize: 11.5, fontWeight: 500 }}>追加自定义系统提示词</span>
                <textarea
                  className="dialog-input agent-textarea-lg"
                  data-agent-custom-prompt=""
                  placeholder="例如：所有新建角色默认采用 24fps，骨骼命名使用下划线蛇形命名法…"
                  value={draft.customSystemPrompt}
                  onChange={(e) => setDraft((prev) => ({ ...prev, customSystemPrompt: e.target.value }))}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <span style={{ fontSize: 11.5, fontWeight: 500 }}>默认工作区目录覆盖（可选，留空跟随软件当前工程目录）</span>
                <input
                  type="text"
                  className="dialog-input"
                  placeholder="留空自动跟随当前工作区"
                  value={draft.defaultCwd ?? ''}
                  onChange={(e) => setDraft((prev) => ({ ...prev, defaultCwd: e.target.value }))}
                />
              </label>
            </div>
          )}
        </div>

        <div className="dialog-foot">
          <button type="button" className="btn" onClick={onClose}>取消</button>
          <button
            type="button"
            className="btn btn-primary"
            data-agent-save-config=""
            disabled={saving}
            onClick={() => { void handleSave(); }}
          >
            {saving ? '保存中…' : '保存并应用'}
          </button>
        </div>
      </div>
    </div>
  );
}
