/**
 * 「AI · MCP 服务中心」弹窗：
 *   - 桌面版零依赖 MCP 引擎状态、即时自检（tools/list + project_list）、一键接入 Cursor / Claude Code / Codex
 *   - 实时预览 Agent 会话、手动配置片段、Skill 下载与 Agent 提示词
 */
import { useEffect, useMemo, useState } from 'react';
import { Icon } from './icons';
import { LiveAgentsPanel } from './LiveAgentsPanel';
import { PLACEHOLDER, agentPrompt, mcpSnippets, repoPathFor, skillTargets, type ClientId, type OsId } from '../ai/mcpSetup';

export interface McpInfo {
  mode?: 'desktop' | 'dev';
  repoRoot: string;
  serverPath: string;
  execPath?: string;
  runAsNode?: boolean;
  runtimeCommand?: string;
  runtimeArgs?: string[];
  runtimeKind?: 'system-node' | 'bundled-electron-node' | 'dev-node';
  runtimeNodeVersion?: string | null;
  built: boolean;
  builtAt: string | null;
  buildHint: string | null;
  projectsDir: string;
  platform: string;
  node: string;
  skillAvailable: boolean;
  tools: Array<{ name: string; description: string }>;
  buildState?: 'ok' | 'stale' | 'missing' | 'unknown';
  buildReason?: string | null;
  toolsError?: string | null;
  lastCheckLatencyMs?: number;
  projectsSource?: 'BONESTUDIO_PROJECTS' | 'default' | 'desktop';
  legacySamplesEnv?: string | null;
  projectCount?: number;
  projectsHint?: string | null;
}

interface SelfCheckResponse {
  ok: boolean;
  toolCount: number;
  projectCount: number | null;
  projectsDir: string;
  latencyMs: number;
  error: string | null;
}

interface InstallResponse {
  ok: boolean;
  client: ClientId;
  skillFile: string;
  configFile: string;
  method: string;
  selfCheck: SelfCheckResponse;
  error: string | null;
}

const fmtTime = (iso: string | null | undefined) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};

const SOURCE_LABEL = {
  desktop: '本地桌面工作区（可在欢迎页切换目录）',
  BONESTUDIO_PROJECTS: '来自环境变量 BONESTUDIO_PROJECTS',
  default: '默认：仓库 projects/（可用 BONESTUDIO_PROJECTS 覆盖）',
} as const;

type Tab = 'status' | 'connect' | 'live' | 'config' | 'skill' | 'prompt';

async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const area = document.createElement('textarea');
    area.value = text; area.style.position = 'fixed'; area.style.opacity = '0';
    document.body.appendChild(area); area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

function CopyBlock({ id, title, text, file, note }: { id: string; title: string; text: string; file?: string; note?: string }) {
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle');
  return (
    <div data-snippet={id} style={{ display: 'grid', gap: 4 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span className="label" style={{ fontWeight: 600 }}>{title}</span>
        {file && <span className="muted" style={{ fontFamily: 'var(--mono)', fontSize: 11 }}>{file}</span>}
        <span className="spacer" style={{ flex: 1 }} />
        <button
          className={`chip${state === 'ok' ? ' on' : ''}`}
          data-copy={id}
          onClick={() => { void copyText(text).then((ok) => { setState(ok ? 'ok' : 'fail'); window.setTimeout(() => setState('idle'), 1600); }); }}
        >
          <Icon name="copy" size={11} /> {state === 'ok' ? '已复制' : state === 'fail' ? '复制失败' : '复制'}
        </button>
      </div>
      <pre style={{ margin: 0, padding: 8, background: 'var(--bg-input)', border: '1px solid var(--line-soft)', borderRadius: 'var(--radius)', fontFamily: 'var(--mono)', fontSize: 11, whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: 220, overflow: 'auto' }}>{text}</pre>
      {note && <span className="muted" style={{ fontSize: 11 }}>{note}</span>}
    </div>
  );
}

const CLIENT_CARDS: Array<{ id: ClientId; name: string; subtitle: string; targetDesc: string }> = [
  { id: 'cursor', name: 'Cursor', subtitle: '自动写入全局 ~/.cursor/mcp.json（技能已内置于 MCP 2.0）', targetDesc: '~/.cursor/mcp.json' },
  { id: 'claude', name: 'Claude Code', subtitle: '自动注册 user 级 MCP（技能已内置于 MCP 2.0）', targetDesc: 'claude mcp add / ~/.claude.json' },
  { id: 'codex', name: 'Codex CLI', subtitle: '自动写入 ~/.codex/config.toml（技能已内置于 MCP 2.0）', targetDesc: '~/.codex/config.toml' },
];

export function AiMcpDialog({ onClose, onOpenProject, openCollabKeys }: {
  onClose: () => void;
  onOpenProject?: (name: string) => void;
  openCollabKeys?: Set<string>;
}) {
  const [tab, setTab] = useState<Tab>('status');
  const [info, setInfo] = useState<McpInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [client, setClient] = useState<ClientId>('cursor');
  const initialOs: OsId = /win/i.test(navigator.platform) ? 'windows' : 'unix';
  const [os, setOs] = useState<OsId>(initialOs);
  const [rebuilding, setRebuilding] = useState(false);
  const [rebuildLog, setRebuildLog] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<SelfCheckResponse | null>(null);
  const [installingClient, setInstallingClient] = useState<ClientId | null>(null);
  const [installLogs, setInstallLogs] = useState<Partial<Record<ClientId, InstallResponse>>>({});

  const reload = () => {
    setError(null);
    fetch('/api/mcp/info', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((data: McpInfo) => { setInfo(data); setOs(data.platform === 'win32' ? 'windows' : 'unix'); })
      .catch((e) => setError(`连不上本地 MCP 服务（${e instanceof Error ? e.message : e}）。`));
  };

  useEffect(reload, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const rebuildNow = () => {
    setRebuilding(true);
    setRebuildLog(null);
    fetch('/api/mcp/rebuild', { method: 'POST' })
      .then((r) => r.json() as Promise<{ ok: boolean; log: string }>)
      .then((r) => { setRebuildLog(r.ok ? null : r.log); })
      .catch((e: Error) => setRebuildLog(e.message))
      .finally(() => { setRebuilding(false); reload(); });
  };

  const runSelfCheck = () => {
    setChecking(true);
    fetch('/api/mcp/self-check', { method: 'POST' })
      .then((r) => r.json() as Promise<SelfCheckResponse>)
      .then((r) => { setCheckResult(r); reload(); })
      .catch((e: Error) => setCheckResult({ ok: false, toolCount: 0, projectCount: null, projectsDir: info?.projectsDir ?? '', latencyMs: 0, error: e.message }))
      .finally(() => setChecking(false));
  };

  const runOneClickInstall = (target: ClientId) => {
    setInstallingClient(target);
    fetch('/api/mcp/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: target }),
    })
      .then((r) => r.json() as Promise<InstallResponse>)
      .then((res) => {
        setInstallLogs((prev) => ({ ...prev, [target]: res }));
        if (res.selfCheck) setCheckResult(res.selfCheck);
        reload();
      })
      .catch((e: Error) => {
        setInstallLogs((prev) => ({
          ...prev,
          [target]: {
            ok: false,
            client: target,
            skillFile: '',
            configFile: '',
            method: 'error',
            selfCheck: { ok: false, toolCount: 0, projectCount: null, projectsDir: info?.projectsDir ?? '', latencyMs: 0, error: e.message },
            error: e.message,
          },
        }));
      })
      .finally(() => setInstallingClient(null));
  };

  const root = repoPathFor(os, info);
  const origin = window.location.origin;
  const snippets = useMemo(() => mcpSnippets(client, os, root, info), [client, os, root, info]);
  const prompt = useMemo(() => agentPrompt({ root, os, editorOrigin: origin, info }), [root, os, origin, info]);
  const isDesktopMode = info?.mode === 'desktop';
  const engineReady = Boolean(info?.built && !info?.toolsError && (info?.tools?.length ?? 0) > 0);

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: 'status', label: '引擎状态' },
    ...(isDesktopMode ? [{ id: 'connect' as Tab, label: '一键接入客户端' }] : []),
    { id: 'live', label: 'AI 协作' },
    { id: 'config', label: '手动配置' },
    { id: 'skill', label: 'Skill 下载' },
    { id: 'prompt', label: 'Agent 提示词' },
  ];

  const row = (label: string, value: React.ReactNode) => (
    <div className="dialog-row" style={{ gridTemplateColumns: '112px minmax(0, 1fr)' }}>
      <span className="dialog-row-label">{label}</span>
      <span style={{ fontFamily: 'var(--mono)', fontSize: 11.5, wordBreak: 'break-all' }}>{value}</span>
    </div>
  );

  return (
    <div className="dialog-backdrop" data-ai-dialog="" onClick={onClose} style={{ zIndex: 95 }}>
      <div onClick={(e) => e.stopPropagation()} className="panel dialog-panel" style={{ width: 820 }}>
        <div className="panel-head">
          <Icon name="sparkle" size={13} />
          <span className="panel-title">AI · MCP 服务中心</span>
          <span className="spacer" />
          <button className="head-btn" title="关闭" onClick={onClose}><Icon name="x" size={13} /></button>
        </div>
        <div className="dialog-body">
          {/* 顶部引擎状态横幅 */}
          <div className={`mcp-hero-banner${engineReady ? ' ready' : ''}`} data-mcp-banner="">
            <div className="mcp-hero-left">
              <div className="mcp-hero-icon"><Icon name="sparkle" size={16} /></div>
              <div style={{ display: 'grid', gap: 2, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <strong style={{ color: 'var(--text-bright)', fontSize: 13 }}>
                    {!info ? '正在探测本地 MCP 引擎…'
                      : engineReady ? `内置 MCP 引擎已就绪（${info.tools.length} 个工具）`
                        : 'MCP 引擎需要检查'}
                  </strong>
                  {isDesktopMode && info?.runtimeKind === 'system-node' && (
                    <span className="mcp-badge">独立 Node 运行时</span>
                  )}
                  {isDesktopMode && info?.runtimeKind !== 'system-node' && info?.runAsNode && (
                    <span className="mcp-badge">零外部 Node 依赖</span>
                  )}
                </div>
                <span className="muted" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  当前工作区：{info?.projectsDir ?? '—'}（{info?.projectCount ?? 0} 个工程）
                </span>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              {isDesktopMode && (
                <button className="btn btn-primary" data-mcp-selfcheck="" disabled={checking} onClick={runSelfCheck}>
                  <Icon name="refresh" size={12} /> {checking ? '自检中…' : '运行自检'}
                </button>
              )}
              <button className="btn" onClick={reload}><Icon name="refresh" size={12} /> 刷新</button>
            </div>
          </div>

          {checkResult && (
            <div
              data-mcp-check-result=""
              className="dialog-note"
              style={{
                borderColor: checkResult.ok ? 'rgba(52, 211, 153, 0.35)' : 'rgba(240, 93, 102, 0.4)',
                color: checkResult.ok ? 'var(--ok)' : 'var(--danger-text)',
              }}
            >
              {checkResult.ok
                ? `自检通过：${checkResult.toolCount} 个工具可用，工作区 ${checkResult.projectsDir} 内发现 ${checkResult.projectCount ?? 0} 个工程（耗时 ${checkResult.latencyMs} ms）。`
                : `自检失败：${checkResult.error}`}
            </div>
          )}

          <div className="seg-control" style={{ width: 'fit-content', flexWrap: 'wrap' }}>
            {tabs.map((t) => (
              <button key={t.id} data-ai-tab={t.id} className={`seg-btn${t.id === tab ? ' on' : ''}`} onClick={() => setTab(t.id)}>{t.label}</button>
            ))}
          </div>
          {error && <div className="dialog-note" style={{ color: 'var(--warn)' }}>{error}</div>}

          {tab === 'live' && <LiveAgentsPanel onOpenProject={onOpenProject} openCollabKeys={openCollabKeys} />}

          {tab === 'connect' && isDesktopMode && (
            <div style={{ display: 'grid', gap: 10 }} data-mcp-connect="">
              <div className="dialog-note">
                点击下方任意 AI 客户端的「一键接入」，BoneStudio 会自动将内置 MCP 2.0 服务（优先复用本机独立 Node.js 与软件本体进程解耦；未装 Node.js 时自动回退自带运行时）写入对应全局配置并立刻做一次握手自检。骨骼动画技能已直接内置在 MCP 中，无需再单独安装外部 Skill。
              </div>
              <div className="mcp-client-grid">
                {CLIENT_CARDS.map((card) => {
                  const res = installLogs[card.id];
                  const busy = installingClient === card.id;
                  return (
                    <div key={card.id} className="mcp-client-card" data-mcp-client-card={card.id}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <div>
                          <div style={{ fontWeight: 600, color: 'var(--text-bright)', fontSize: 13 }}>{card.name}</div>
                          <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>{card.subtitle}</div>
                        </div>
                        <button
                          className="btn btn-primary"
                          data-mcp-install={card.id}
                          disabled={busy}
                          onClick={() => runOneClickInstall(card.id)}
                        >
                          {busy ? '接入中…' : '一键接入'}
                        </button>
                      </div>
                      <div className="muted" style={{ fontFamily: 'var(--mono)', fontSize: 10.5 }}>{card.targetDesc}</div>
                      {res && (
                        <div className="mcp-install-result" style={{ color: res.ok ? 'var(--ok)' : 'var(--danger-text)' }}>
                          {res.ok
                            ? `✓ 已写入 ${res.configFile}${res.skillFile ? ` 与 ${res.skillFile}` : ''}，自检通过（${res.selfCheck.toolCount} 工具 / ${res.selfCheck.latencyMs}ms，技能已内置）。重启客户端后生效。`
                            : `✗ 接入失败：${res.error}`}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {tab === 'status' && (
            <>
              <div className="dialog-section">
                {row('运行模式', isDesktopMode
                  ? (
                    <span style={{ color: 'var(--ok)' }}>
                      桌面内置引擎（{info?.runtimeKind === 'system-node'
                        ? `独立 Node ${info.runtimeNodeVersion ?? ''} · 与软件进程解耦`
                        : info?.runAsNode
                          ? 'ELECTRON_RUN_AS_NODE 零依赖回退'
                          : 'Node 开发模式'}）
                    </span>
                  )
                  : 'Vite 开发服务器')}
                {row('构建状态', !info ? '…'
                  : info.buildState === 'ok' || (info.buildState === undefined && info.built)
                    ? <span data-mcp-built="yes" style={{ color: 'var(--ok)' }}>已就绪 · {fmtTime(info.builtAt)}</span>
                    : (
                      <span data-mcp-built={info.built ? 'stale' : 'no'} style={{ color: 'var(--warn)', display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        {info.built ? '需要重新构建' : '未构建'}：npm run build:mcp
                        {info.buildReason && <span className="muted" style={{ fontSize: 11 }}>（{info.buildReason}）</span>}
                        {!isDesktopMode && (
                          <button className="chip on" data-mcp-rebuild="" disabled={rebuilding} onClick={rebuildNow}>{rebuilding ? '构建中…' : '立即构建'}</button>
                        )}
                      </span>
                    ))}
                {rebuildLog && <pre data-mcp-rebuild-log="" style={{ whiteSpace: 'pre-wrap', fontSize: 11, color: 'var(--warn)', maxHeight: 160, overflow: 'auto', margin: 0 }}>{rebuildLog}</pre>}
                {row('MCP 入口', info?.serverPath ?? `${root}/dist-mcp/server.js`)}
                {row('工作区', (
                  <span data-mcp-workspace="" style={{ display: 'grid', gap: 2 }}>
                    <span style={{ fontFamily: 'var(--mono)' }}>{info?.projectsDir ?? `${root}/projects`}</span>
                    {info?.projectsSource && <span className="muted" style={{ fontSize: 11 }}>{SOURCE_LABEL[info.projectsSource]} · {info.projectCount ?? 0} 个工程</span>}
                    {info?.projectsHint && <span className="muted" style={{ fontSize: 11 }}>{info.projectsHint}</span>}
                    {info?.legacySamplesEnv && info.legacySamplesEnv === info.projectsDir.replace(/[\\/]+$/, '') && (
                      <span style={{ fontSize: 11, color: 'var(--warn)' }}>BONESTUDIO_SAMPLES 只用于内置示例目录，AI 工程请用 BONESTUDIO_PROJECTS。</span>
                    )}
                  </span>
                ))}
                {row('协作方式', '在软件顶部「项目标签页」中直接实时同步与动态锁定（操作期间锁定该页签，切换其它页签可正常编辑）')}
                {row('运行环境', info ? `${info.platform} · node ${info.node}` : '—')}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className="label" style={{ fontWeight: 600 }}>工具清单（{info?.tools.length ?? 0}）</span>
              </div>
              <div data-mcp-tools="" style={{ display: 'grid', gap: 2, maxHeight: 220, overflow: 'auto', background: 'var(--bg-sunken)', border: '1px solid var(--line)', borderRadius: 'var(--radius)', padding: 6 }}>
                {(info?.tools ?? []).map((t) => (
                  <div key={t.name} className="mcp-tool-row">
                    <span className="label" style={{ fontFamily: 'var(--mono)' }}>{t.name}</span>
                    <span className="muted" style={{ fontSize: 11 }}>{t.description}</span>
                  </div>
                ))}
                {info && info.tools.length === 0 && (info.toolsError
                  ? <pre data-mcp-tools-error="" style={{ whiteSpace: 'pre-wrap', fontSize: 11, color: 'var(--warn)', margin: 0 }}>读取工具清单失败：{info.toolsError}</pre>
                  : <span className="muted">{info.built ? '工具清单为空' : '构建后可见：npm run build:mcp'}</span>)}
              </div>
            </>
          )}

          {tab === 'config' && (
            <>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <span className="dialog-row-label">客户端</span>
                <div className="seg-control">
                  {([['cursor', 'Cursor'], ['claude', 'Claude Code'], ['codex', 'Codex / 通用']] as Array<[ClientId, string]>).map(([id, label]) => (
                    <button key={id} data-ai-client={id} className={`seg-btn${client === id ? ' on' : ''}`} onClick={() => setClient(id)}>{label}</button>
                  ))}
                </div>
                {!isDesktopMode && (
                  <>
                    <span className="dialog-row-label" style={{ marginLeft: 6 }}>系统</span>
                    <div className="seg-control">
                      {([['windows', 'Windows'], ['unix', 'macOS / Linux']] as Array<[OsId, string]>).map(([id, label]) => (
                        <button key={id} data-ai-os={id} className={`seg-btn${os === id ? ' on' : ''}`} onClick={() => setOs(id)}>{label}</button>
                      ))}
                    </div>
                  </>
                )}
              </div>
              <div className="dialog-note">
                工作区：<code>{info?.projectsDir ?? (root === PLACEHOLDER[os] ? `${root}/projects` : `${root}/projects`)}</code>
              </div>
              {snippets.map((s) => <CopyBlock key={s.id} id={s.id} title={s.title} text={s.text} file={s.file} note={s.note} />)}
            </>
          )}

          {tab === 'skill' && (
            <>
              <div className="dialog-note">
                <strong>MCP 2.0 已内置完整技能指南</strong>（通过 <code>instructions</code>、<code>skill_guide</code> 工具、<code>bonestudio://skill/*</code> 资源与内置 Prompts 自动提供），接入 MCP 后即可直接使用，<strong>无需单独安装 Skill</strong>。下方下载仅保留给离线阅读或旧客户端参考。
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <a className="btn" data-download="md" href="/api/mcp/skill.md" download="SKILL.md"><Icon name="export" size={12} /> 下载 SKILL.md</a>
                <a className="btn btn-primary" data-download="zip" href="/api/mcp/skill.zip" download="bonestudio-mcp.zip"><Icon name="export" size={12} /> 下载 bonestudio-mcp.zip</a>
              </div>
              <div className="help-table">
                {skillTargets(os).map((t) => (
                  <div key={t.client} className="help-row" style={{ gridTemplateColumns: '120px 1fr' }}>
                    <span className="muted">{t.client}</span>
                    <span style={{ fontFamily: 'var(--mono)', fontSize: 11 }}>{t.path}</span>
                  </div>
                ))}
              </div>
              {!isDesktopMode && (
                <CopyBlock id="skill-oneclick" title="一键安装（Skill + MCP + 自检）" text={`cd ${os === 'windows' ? `"${root}"` : root}\nnpm run install:ai -- --client ${client}`} note="--client 可选 cursor / claude / codex；加 --global 装到用户目录，--dry-run 只打印不写入。" />
              )}
            </>
          )}

          {tab === 'prompt' && (
            <>
              <div className="dialog-note">把下面整段粘进外部 agent（Cursor / Claude Code / Codex），它会自己接入 MCP 并用 project_list / skeleton_summary 自检。</div>
              <CopyBlock id="agent-prompt" title="Agent 提示词" text={prompt} />
            </>
          )}
        </div>
        <div className="dialog-foot">
          <button className="btn" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}
