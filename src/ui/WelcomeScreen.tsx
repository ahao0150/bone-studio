/**
 * 现代桌面工作台欢迎页（Workspace Hub）：
 *   - 左侧导航：本地工作区 / AI 协作工程 / 内置示例 / AI · MCP 中心 + 底部工作区路径与引擎徽标
 *   - 右侧主区：搜索过滤 + 快捷创作工具栏 + 16:10 预览卡片网格（支持悬停播放、资源管理器打开、复制、重命名、删除）
 */
import { useEffect, useMemo, useState } from 'react';
import type { RecentEntry } from '../core/project/settings';
import { coverKey } from '../core/project/covers';
import { Icon } from './icons';
import type { WorkspaceProjectItem } from './app/useDesktopWorkspace';

export interface WelcomeSample {
  name: string;
  skeleton: string;
}

/** AI 工作区工程（兼容旧传入方式） */
export interface WelcomeAiProject {
  name: string;
  thumb?: string;
  lockedBy?: string | null;
}

type HubSection = 'workspace' | 'recent' | 'ai' | 'samples';

function ago(at: number): string {
  if (!at) return '';
  const minutes = Math.round((Date.now() - at) / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}

type PreviewAnimation = (kind: 'sample' | 'file' | 'workspace', name: string) => Promise<{ frames: string[]; interval: number } | null>;

/** 封面：静止时显示封面图，`playing` 时取第一个动画的帧序列循环播放。 */
function Cover({ url, label, playing, load }: { url?: string; label: string; playing: boolean; load?: () => ReturnType<PreviewAnimation> }) {
  const [anim, setAnim] = useState<{ frames: string[]; interval: number } | null>(null);
  const [frame, setFrame] = useState(0);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!playing || !load) { setFrame(0); return; }
    let alive = true;
    let timer = 0;
    setLoading(!anim);
    void load().then((result) => {
      if (!alive) return;
      setLoading(false);
      setAnim(result);
      if (!result) return;
      timer = window.setInterval(() => setFrame((index) => (index + 1) % result.frames.length), result.interval);
    });
    return () => { alive = false; window.clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, load]);
  const shown = playing && anim ? anim.frames[frame % anim.frames.length] : url;
  return (
    <div className="wl-cover" data-welcome-playing={playing && anim ? '' : undefined}>
      {shown ? <img src={shown} alt={label} draggable={false} /> : <span className="wl-cover-wait">生成预览…</span>}
      {playing && loading && <span className="wl-cover-badge">载入动画…</span>}
      {playing && anim && <span className="wl-cover-badge">▶ 预览</span>}
    </div>
  );
}

/** 通用最近/示例卡片 */
function Card({ kind, name, cover, tag, data, onOpen, onRemove, onPreview }: {
  kind: 'sample' | 'file' | 'workspace';
  name: string;
  cover?: string;
  tag: string;
  data: string;
  onOpen: () => void;
  onRemove?: () => void;
  onPreview?: PreviewAnimation;
}) {
  const [hovered, setHovered] = useState(false);
  const load = useMemo(() => (onPreview ? () => onPreview(kind, name) : undefined), [onPreview, kind, name]);
  return (
    <div className="wl-card" role="button" tabIndex={0} data-welcome-card={data} data-welcome-name={name}
      onClick={onOpen}
      onKeyDown={(event) => { if (event.key === 'Enter') onOpen(); }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}>
      <Cover url={cover} label={name} playing={hovered} load={load} />
      <div className="wl-meta">
        <span className="wl-name" title={name}>{name}</span>
        <span className="wl-tag">{tag}</span>
      </div>
      {onRemove && (
        <button className="wl-remove" title="从列表移除（不删除文件）" data-welcome-remove=""
          onClick={(event) => { event.stopPropagation(); onRemove(); }}
          onKeyDown={(event) => event.stopPropagation()}><Icon name="x" size={11} /></button>
      )}
    </div>
  );
}

export function WelcomeScreen({
  samples, recents, covers, onNewProject, onOpenFiles, onOpenFolder, onImportData, onLoadSample, onLoadRecent, onRemoveRecent, onClearRecents, onRevealRecentPath, onPreviewAnimation,
  aiProjects, onOpenAiProject, onNewFromAiProject, onDeleteAiProject,
  isDesktop, workspaceDir, workspaceProjects, activeAgentCount, mcpReady,
  onSwitchWorkspace, onOpenWorkspaceFolder, onOpenAiPanel, onRevealProject, onRenameProject,
}: {
  aiProjects?: WelcomeAiProject[];
  onOpenAiProject?: (name: string) => void;
  onNewFromAiProject?: (name: string) => void;
  onDeleteAiProject?: (name: string) => void;
  onPreviewAnimation?: PreviewAnimation;
  samples: WelcomeSample[];
  recents: RecentEntry[];
  covers: Record<string, string>;
  onNewProject: () => void;
  onOpenFiles: () => void;
  onOpenFolder?: () => void;
  onImportData?: () => void;
  onLoadSample: (sample: WelcomeSample) => void;
  onLoadRecent: (entry: RecentEntry) => void;
  onRemoveRecent: (entry: RecentEntry) => void;
  onClearRecents?: () => void;
  onRevealRecentPath?: (absPath: string) => void;
  isDesktop?: boolean;
  workspaceDir?: string;
  workspaceProjects?: WorkspaceProjectItem[];
  activeAgentCount?: number;
  mcpReady?: boolean;
  onSwitchWorkspace?: () => void;
  onOpenWorkspaceFolder?: () => void;
  onOpenAiPanel?: () => void;
  onRevealProject?: (name: string) => void;
  onRenameProject?: (name: string) => void;
}) {
  const [section, setSection] = useState<HubSection>('workspace');
  const [query, setQuery] = useState('');
  const [hoveredWs, setHoveredWs] = useState<string | null>(null);

  const needle = query.trim().toLowerCase();
  const hasDesktopWorkspace = Boolean(isDesktop || workspaceDir);
  const allWorkspace = useMemo(() => {
    if (workspaceProjects && workspaceProjects.length > 0) return workspaceProjects;
    return [] as WorkspaceProjectItem[];
  }, [workspaceProjects]);

  const filteredWorkspace = useMemo(
    () => (needle ? allWorkspace.filter((p) => p.name.toLowerCase().includes(needle)) : allWorkspace),
    [allWorkspace, needle],
  );
  const filteredAi = useMemo(
    () => {
      const base = aiProjects ?? [];
      return needle ? base.filter((p) => p.name.toLowerCase().includes(needle)) : base;
    },
    [aiProjects, needle],
  );
  const filteredSamples = useMemo(
    () => (needle ? samples.filter((s) => s.name.toLowerCase().includes(needle)) : samples),
    [samples, needle],
  );
  const externalRecents = useMemo(
    () => recents.filter((r) => r.kind === 'file'),
    [recents],
  );
  const filteredExternalRecents = useMemo(
    () => (needle
      ? externalRecents.filter((r) => r.name.toLowerCase().includes(needle) || (r.filePath ?? '').toLowerCase().includes(needle))
      : externalRecents),
    [externalRecents, needle],
  );
  const filteredAllRecents = useMemo(
    () => (needle
      ? recents.filter((r) => r.name.toLowerCase().includes(needle) || (r.filePath ?? '').toLowerCase().includes(needle))
      : recents),
    [recents, needle],
  );

  const renderRecentHubCard = (entry: RecentEntry) => {
    const key = entry.filePath ? `${entry.kind}:${entry.filePath}` : coverKey(entry.kind, entry.name);
    const localCover = covers[coverKey(entry.kind, entry.name)]
      ?? (entry.kind === 'workspace' ? `/api/thumb/${encodeURIComponent(entry.name)}.png` : undefined);
    const kindLabel = entry.formatLabel
      || (entry.kind === 'sample' ? '内置示例' : entry.kind === 'workspace' ? '工作区' : entry.isFolder ? '外部文件夹' : '外部项目');
    return (
      <div
        key={key}
        className="wl-card"
        role="button"
        tabIndex={0}
        data-welcome-card={entry.kind === 'file' ? 'external' : 'recent'}
        data-welcome-name={entry.name}
        title={entry.filePath || entry.name}
        onClick={() => onLoadRecent(entry)}
        onKeyDown={(event) => { if (event.key === 'Enter') onLoadRecent(entry); }}
      >
        <Cover url={localCover} label={entry.name} playing={false} />
        <div className="wl-meta">
          <span className="wl-name" title={entry.filePath || entry.name}>{entry.name}</span>
          <span className="wl-tag">{kindLabel} · {ago(entry.at)}</span>
          {entry.filePath && (
            <div className="wl-recent-path" title={entry.filePath}>{entry.filePath}</div>
          )}
          {entry.filePath && onRevealRecentPath && (
            <div className="wl-card-actions" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
              <button
                className="wl-act-btn"
                data-welcome-recent-reveal=""
                title="在资源管理器中打开所在位置"
                onClick={() => onRevealRecentPath(entry.filePath!)}
              >
                <Icon name="folder" size={11} />
              </button>
            </div>
          )}
        </div>
        <button
          className="wl-remove"
          title="从最近列表移除（不删除磁盘文件）"
          data-welcome-remove=""
          onClick={(event) => { event.stopPropagation(); onRemoveRecent(entry); }}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <Icon name="x" size={11} />
        </button>
      </div>
    );
  };

  const renderWorkspaceCard = (project: WorkspaceProjectItem) => {
    const isAi = project.source === 'ai';
    const locked = project.lockedBy?.displayName ?? null;
    const isHovered = hoveredWs === project.name;
    const previewLoad = onPreviewAnimation ? () => onPreviewAnimation('workspace', project.name) : undefined;
    const localCover = covers[coverKey('workspace', project.name)] ?? project.thumb;

    return (
      <div
        key={project.name}
        className={`wl-card${isAi ? ' wl-card-ai' : ''}`}
        role="button"
        tabIndex={0}
        data-welcome-card={isAi ? 'ai' : 'workspace'}
        data-welcome-name={project.name}
        onClick={() => onOpenAiProject?.(project.name)}
        onKeyDown={(event) => { if (event.key === 'Enter') onOpenAiProject?.(project.name); }}
        onMouseEnter={() => setHoveredWs(project.name)}
        onMouseLeave={() => setHoveredWs((cur) => (cur === project.name ? null : cur))}
      >
        <Cover url={localCover} label={project.name} playing={isHovered} load={previewLoad} />
        <div className="wl-meta">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span className="wl-name" title={project.name}>{project.name}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span className={`wl-status${locked ? ' locked' : isAi ? ' ai' : ''}`}>
              <span className="wl-status-dot" />
              {locked ? `${locked} 编辑中` : isAi ? 'AI · MCP' : '本地工程'}
            </span>
            {project.mtime > 0 && <span className="wl-tag">{ago(project.mtime)}</span>}
          </div>
          <div className="wl-card-actions" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            {onRevealProject && (
              <button className="wl-act-btn" title="在资源管理器中打开目录" onClick={() => onRevealProject(project.name)}>
                <Icon name="folder" size={11} />
              </button>
            )}
            {onRenameProject && (
              <button className="wl-act-btn" title="重命名工程" onClick={() => onRenameProject(project.name)}>
                <Icon name="edit" size={11} />
              </button>
            )}
            {onNewFromAiProject && (
              <button className="wl-act-btn" data-welcome-ai-new={project.name} title="基于它新建副本" onClick={() => onNewFromAiProject(project.name)}>
                <Icon name="copy" size={11} />
              </button>
            )}
          </div>
        </div>
        {onDeleteAiProject && (
          <button
            className="wl-remove"
            data-welcome-ai-delete={project.name}
            title="删除工程（磁盘目录一起删除）"
            onClick={(event) => { event.stopPropagation(); onDeleteAiProject(project.name); }}
            onKeyDown={(event) => { event.stopPropagation(); if (event.key === 'Enter') onDeleteAiProject(project.name); }}
          >
            <Icon name="x" size={11} />
          </button>
        )}
      </div>
    );
  };

  const renderLegacyRecentAndAi = () => (
    <>
      <section className="wl-section">
        <div className="wl-head">项目<span className="wl-count">{recents.length}</span></div>
        <div className="wl-grid">
          <button className="wl-card wl-new" data-welcome-card="new" onClick={onNewProject}>
            <div className="wl-cover"><span className="wl-plus"><Icon name="plus" size={18} /></span></div>
            <div className="wl-meta"><span className="wl-name">新建项目</span><span className="wl-tag">空白骨架 / 序列帧</span></div>
          </button>
          {recents.map((entry) => (
            <Card key={coverKey(entry.kind, entry.name)} kind={entry.kind} name={entry.name} data="recent"
              cover={covers[coverKey(entry.kind, entry.name)] ?? (entry.kind === 'workspace' ? `/api/thumb/${encodeURIComponent(entry.name)}.png` : undefined)}
              tag={`${entry.kind === 'sample' ? '示例' : entry.kind === 'workspace' ? '项目' : '本地'} · ${ago(entry.at)}`}
              onOpen={() => onLoadRecent(entry)} onRemove={() => onRemoveRecent(entry)} onPreview={onPreviewAnimation} />
          ))}
        </div>
      </section>

      {filteredAi.length > 0 && (
        <section className="wl-section" data-welcome-ai="">
          <div className="wl-head">
            AI 工程
            <span className="wl-count">{filteredAi.length}</span>
            <span className="wl-head-hint" title="agent 通过 MCP 写入的工作区（环境变量 BONESTUDIO_PROJECTS）">MCP 工作区</span>
          </div>
          <div className="wl-grid">
            {filteredAi.map((project) => (
              <div key={project.name} className="wl-card wl-card-ai" role="button" tabIndex={0} data-welcome-card="ai" data-welcome-name={project.name}
                onClick={() => onOpenAiProject?.(project.name)}
                onKeyDown={(event) => { if (event.key === 'Enter') onOpenAiProject?.(project.name); }}>
                <div className="wl-cover">{project.thumb ? <img src={project.thumb} alt={project.name} /> : <span className="wl-cover-wait">暂无缩略图</span>}</div>
                <div className="wl-meta">
                  <span className="wl-name" title={project.name}>{project.name}</span>
                  <span className={`wl-status${project.lockedBy ? ' locked' : ''}`}>
                    <span className="wl-status-dot" />
                    {project.lockedBy ? `${project.lockedBy} 编辑中` : 'AI · MCP'}
                  </span>
                  {onNewFromAiProject && (
                    <button className="wl-ai-new" data-welcome-ai-new={project.name} title="基于它新建独立工程"
                      onClick={(event) => { event.stopPropagation(); onNewFromAiProject(project.name); }}
                      onKeyDown={(event) => event.stopPropagation()}>
                      <Icon name="plus" size={11} />基于它新建
                    </button>
                  )}
                </div>
                {onDeleteAiProject && (
                  <button className="wl-remove" data-welcome-ai-delete={project.name} title="删除工程（磁盘目录一起删除）"
                    onClick={(event) => { event.stopPropagation(); onDeleteAiProject(project.name); }}
                    onKeyDown={(event) => { event.stopPropagation(); if (event.key === 'Enter') onDeleteAiProject(project.name); }}>
                    <Icon name="x" size={11} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );

  return (
    <div data-welcome="" className={`wl-root${hasDesktopWorkspace ? ' is-hub' : ''}`}>
      {hasDesktopWorkspace ? (
        <div className="wl-hub">
          {/* 左侧工作室导航栏 */}
          <aside className="wl-sidebar">
            <div className="wl-brand">
              <span className="wl-brand-mark" aria-hidden="true"><Icon name="logo" size={20} /></span>
              <div style={{ minWidth: 0 }}>
                <div className="wl-title">BoneStudio</div>
                <div className="wl-sub">AI Studio · 2D 骨骼动画</div>
              </div>
            </div>

            <nav className="wl-nav">
              <button className={`wl-nav-item${section === 'workspace' ? ' on' : ''}`} data-hub-nav="workspace" onClick={() => setSection('workspace')}>
                <Icon name="folder" size={14} />
                <span>本地工作区</span>
                <span className="wl-nav-badge">{allWorkspace.length}</span>
              </button>
              <button className={`wl-nav-item${section === 'recent' ? ' on' : ''}`} data-hub-nav="recent" onClick={() => setSection('recent')}>
                <Icon name="refresh" size={14} />
                <span>最近打开</span>
                <span className="wl-nav-badge">{recents.length}</span>
              </button>
              <button className={`wl-nav-item${section === 'ai' ? ' on' : ''}`} data-hub-nav="ai" onClick={() => setSection('ai')}>
                <Icon name="sparkle" size={14} />
                <span>AI 协作工程</span>
                <span className="wl-nav-badge">{filteredAi.length}</span>
              </button>
              <button className={`wl-nav-item${section === 'samples' ? ' on' : ''}`} data-hub-nav="samples" onClick={() => setSection('samples')}>
                <Icon name="layers" size={14} />
                <span>内置示例</span>
                <span className="wl-nav-badge">{samples.length}</span>
              </button>
              {onOpenAiPanel && (
                <button className="wl-nav-item ai-cta" data-hub-nav="mcp" onClick={onOpenAiPanel}>
                  <Icon name="control" size={14} />
                  <span>AI · MCP 中心</span>
                  <span className={`wl-mcp-dot${mcpReady ? ' ok' : ''}`} />
                </button>
              )}
            </nav>

            <div className="wl-sidebar-foot">
              <div className="wl-ws-box" data-workspace-box="">
                <div className="wl-ws-label">
                  <span>磁盘工作区</span>
                  <span className={`wl-mcp-status${mcpReady ? ' ok' : ''}`}>
                    {activeAgentCount && activeAgentCount > 0 ? `${activeAgentCount} Agent 在线` : mcpReady ? 'MCP 就绪' : '本地模式'}
                  </span>
                </div>
                <div className="wl-ws-path" title={workspaceDir} data-workspace-path="">{workspaceDir || '未挂载'}</div>
                <div className="wl-ws-btns">
                  {onOpenWorkspaceFolder && (
                    <button className="chip" data-workspace-reveal="" onClick={onOpenWorkspaceFolder}>
                      <Icon name="folder" size={11} /> 打开目录
                    </button>
                  )}
                  {onSwitchWorkspace && (
                    <button className="chip" data-workspace-switch="" onClick={onSwitchWorkspace}>
                      切换工作区…
                    </button>
                  )}
                </div>
              </div>
            </div>
          </aside>

          {/* 右侧主内容区 */}
          <main className="wl-main">
            <header className="wl-hub-bar">
              <div className="wl-search-wrap">
                <Icon name="search" size={13} className="wl-search-icon" />
                <input
                  className="wl-search"
                  data-welcome-search=""
                  value={query}
                  placeholder="搜索本地工程、AI 协作项目或示例…"
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <div className="wl-actions">
                <button className="btn btn-primary" data-welcome-new="" onClick={onNewProject}>
                  <Icon name="plus" size={14} />新建项目
                </button>
                <button className="btn" data-welcome-open="" onClick={onOpenFiles}>
                  <Icon name="folder" size={14} />打开文件…
                </button>
                {onOpenFolder && (
                  <button className="btn" data-welcome-open-folder="" onClick={onOpenFolder}>
                    <Icon name="folder" size={14} />打开文件夹…
                  </button>
                )}
                {onImportData && (
                  <button className="btn" data-welcome-import="" onClick={onImportData}>
                    <Icon name="export" size={14} />导入数据…
                  </button>
                )}
              </div>
            </header>

            <div className="wl-scroll">
              {section === 'workspace' && (
                <>
                  <section className="wl-section">
                    <div className="wl-head">
                      本地工作区工程
                      <span className="wl-count">{filteredWorkspace.length}</span>
                      <span className="wl-head-hint" title="直接保存到磁盘工作区文件夹，Ctrl+S 实时落盘">持久化存储</span>
                    </div>
                    <div className="wl-grid">
                      <button className="wl-card wl-new" data-welcome-card="new" onClick={onNewProject}>
                        <div className="wl-cover"><span className="wl-plus"><Icon name="plus" size={18} /></span></div>
                        <div className="wl-meta"><span className="wl-name">新建项目</span><span className="wl-tag">直接保存到本地工作区</span></div>
                      </button>
                      {filteredWorkspace.map(renderWorkspaceCard)}
                    </div>
                  </section>

                  {filteredExternalRecents.length > 0 && (
                    <section className="wl-section" data-welcome-external="">
                      <div className="wl-head">
                        外部项目 · 最近打开
                        <span className="wl-count">{filteredExternalRecents.length}</span>
                        <span className="wl-head-hint" title="从磁盘打开或另存为的外部工程，点击即可一键重新打开">一键重开</span>
                      </div>
                      <div className="wl-grid">
                        {filteredExternalRecents.map(renderRecentHubCard)}
                      </div>
                    </section>
                  )}

                  {filteredSamples.length > 0 && (
                    <section className="wl-section">
                      <div className="wl-head">内置示例<span className="wl-count">{filteredSamples.length}</span></div>
                      <div className="wl-grid">
                        {filteredSamples.map((sample) => (
                          <Card key={sample.name} kind="sample" name={sample.name} data="sample"
                            cover={covers[coverKey('sample', sample.name)]}
                            tag={/\.dbbin$/i.test(sample.skeleton) ? '二进制 dbbin' : '原创示例'}
                            onOpen={() => onLoadSample(sample)} onPreview={onPreviewAnimation} />
                        ))}
                      </div>
                    </section>
                  )}
                </>
              )}

              {section === 'recent' && (
                <section className="wl-section" data-welcome-recent-list="">
                  <div className="wl-head">
                    最近打开
                    <span className="wl-count">{filteredAllRecents.length}</span>
                    <span className="wl-head-hint" title="记录外部打开、另存为与本地工作区工程，可在「文件 → 最近打开」同步访问">同步历史记录</span>
                    {recents.length > 0 && onClearRecents && (
                      <button className="chip" style={{ marginLeft: 'auto' }} data-welcome-clear-recents="" onClick={onClearRecents}>
                        清除记录
                      </button>
                    )}
                  </div>
                  {filteredAllRecents.length > 0 ? (
                    <div className="wl-grid">
                      {filteredAllRecents.map(renderRecentHubCard)}
                    </div>
                  ) : (
                    <div className="wl-empty-card">
                      <div>还没有最近打开的项目记录。</div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button className="btn btn-primary" onClick={onOpenFiles}>
                          <Icon name="folder" size={13} />打开外部文件…
                        </button>
                        {onOpenFolder && (
                          <button className="btn" onClick={onOpenFolder}>
                            <Icon name="folder" size={13} />打开项目文件夹…
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </section>
              )}

              {section === 'ai' && (
                <section className="wl-section" data-welcome-ai="">
                  <div className="wl-head">
                    AI · MCP 协作工程
                    <span className="wl-count">{filteredAi.length}</span>
                    <span className="wl-head-hint" title="外部 AI Agent 通过 MCP 工具在工作区内创建或实时编辑的工程">MCP 实时联动</span>
                  </div>
                  {filteredAi.length > 0 ? (
                    <div className="wl-grid">
                      {allWorkspace.filter((p) => p.source === 'ai' && (!needle || p.name.toLowerCase().includes(needle))).map(renderWorkspaceCard)}
                    </div>
                  ) : (
                    <div className="wl-empty-card">
                      <div>当前工作区还没有 AI 协作工程。</div>
                      {onOpenAiPanel && (
                        <button className="btn btn-primary" onClick={onOpenAiPanel}>
                          <Icon name="sparkle" size={13} />前往 AI · MCP 中心一键接入 Cursor / Claude / Codex
                        </button>
                      )}
                    </div>
                  )}
                </section>
              )}

              {section === 'samples' && (
                <section className="wl-section">
                  <div className="wl-head">内置示例<span className="wl-count">{filteredSamples.length}</span></div>
                  {filteredSamples.length > 0 ? (
                    <div className="wl-grid">
                      {filteredSamples.map((sample) => (
                        <Card key={sample.name} kind="sample" name={sample.name} data="sample"
                          cover={covers[coverKey('sample', sample.name)]}
                          tag={/\.dbbin$/i.test(sample.skeleton) ? '二进制 dbbin' : '原创示例'}
                          onOpen={() => onLoadSample(sample)} onPreview={onPreviewAnimation} />
                      ))}
                    </div>
                  ) : (
                    <div className="wl-empty">没有发现内置示例</div>
                  )}
                </section>
              )}
            </div>
          </main>
        </div>
      ) : (
        <div className="wl-inner">
          <header className="wl-hero">
            <div className="wl-brand">
              <span className="wl-brand-mark" aria-hidden="true"><Icon name="logo" size={20} /></span>
              <div>
                <div className="wl-title">BoneStudio</div>
                <div className="wl-sub">DragonBones 5.x 兼容的 2D 骨骼动画工作室</div>
              </div>
            </div>
            <div className="wl-actions">
              <button className="btn btn-primary" data-welcome-new="" onClick={onNewProject}>
                <Icon name="plus" size={14} />新建项目
              </button>
              <button className="btn" data-welcome-open="" onClick={onOpenFiles}>
                <Icon name="folder" size={14} />打开项目…
              </button>
              {onOpenFolder && (
                <button className="btn" data-welcome-open-folder="" onClick={onOpenFolder}>
                  <Icon name="folder" size={14} />打开文件夹…
                </button>
              )}
              {onImportData && (
                <button className="btn" data-welcome-import="" onClick={onImportData}>
                  <Icon name="export" size={14} />导入数据…
                </button>
              )}
            </div>
          </header>

          {renderLegacyRecentAndAi()}

          <section className="wl-section">
            <div className="wl-head">示例<span className="wl-count">{samples.length}</span></div>
            {samples.length > 0 ? (
              <div className="wl-grid">
                {samples.map((sample) => (
                  <Card key={sample.name} kind="sample" name={sample.name} data="sample"
                    cover={covers[coverKey('sample', sample.name)]}
                    tag={/\.dbbin$/i.test(sample.skeleton) ? '二进制 dbbin' : 'JSON'}
                    onOpen={() => onLoadSample(sample)} onPreview={onPreviewAnimation} />
                ))}
              </div>
            ) : (
              <div className="wl-empty">没有发现本地示例（用 BONESTUDIO_SAMPLES 指定目录）</div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
