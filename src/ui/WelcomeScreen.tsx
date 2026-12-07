/**
 * 现代桌面工作台欢迎页（Workspace Hub）：
 *   - 左侧导航：本地工作区 / AI 协作工程 / 内置示例 / AI · MCP 中心 + 底部工作区路径与引擎徽标
 *   - 右侧主区：搜索过滤 + 快捷创作工具栏 + 16:10 预览卡片网格（支持悬停播放、资源管理器打开、复制、重命名、删除）
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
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

const hubTitles: Record<HubSection, string> = {
  workspace: '本地工作区',
  recent: '最近打开',
  ai: 'AI 协作工程',
  samples: '内置示例',
};

function openCardOnKey(event: KeyboardEvent<HTMLDivElement>, open: () => void) {
  if (event.target !== event.currentTarget || event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return;
  event.preventDefault();
  open();
}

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

function isBlankCover(image: HTMLImageElement): boolean {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 24;
  const context = canvas.getContext('2d');
  if (!context) return false;
  try {
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 4; i < pixels.length; i += 4) {
      if (Math.abs(pixels[i] - pixels[0]) > 3 || Math.abs(pixels[i + 1] - pixels[1]) > 3
        || Math.abs(pixels[i + 2] - pixels[2]) > 3 || Math.abs(pixels[i + 3] - pixels[3]) > 3) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** 封面：静止时显示封面图，`playing` 时取第一个动画的帧序列循环播放。 */
function Cover({ url, label, playing, load }: { url?: string; label: string; playing: boolean; load?: () => ReturnType<PreviewAnimation> }) {
  const [anim, setAnim] = useState<{ frames: string[]; interval: number } | null>(null);
  const [frame, setFrame] = useState(0);
  const [loading, setLoading] = useState(false);
  const [unavailable, setUnavailable] = useState<string>();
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
      {shown && shown !== unavailable ? (
        <img src={shown} alt={label} draggable={false} onError={() => setUnavailable(shown)}
          onLoad={(event) => { if (shown === url && isBlankCover(event.currentTarget)) setUnavailable(shown); }} />
      ) : (
        <span className="wl-cover-empty" data-welcome-cover-empty="">
          <Icon name="image" size={20} />
          无预览
        </span>
      )}
      {playing && loading && <span className="wl-cover-badge">载入动画…</span>}
      {playing && anim && <span className="wl-cover-badge">▶ 预览</span>}
    </div>
  );
}

function WorkspaceCardActions({ name, onReveal, onRename, onCopy, onDelete }: {
  name: string;
  onReveal?: (name: string) => void;
  onRename?: (name: string) => void;
  onCopy?: (name: string) => void;
  onDelete?: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const firstAction = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    firstAction.current?.querySelector('button')?.focus({ preventScroll: true });
    const dismiss = (event: PointerEvent) => {
      if (!host.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', dismiss);
    window.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('keydown', escape, true);
    };
  }, [open]);

  if (!onReveal && !onRename && !onCopy && !onDelete) return null;
  const run = (action: (name: string) => void) => {
    setOpen(false);
    trigger.current?.focus();
    action(name);
  };
  return (
    <div className="wl-project-actions" ref={host} onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
      <button ref={trigger} type="button" className="wl-project-more" data-welcome-project-menu={name}
        aria-expanded={open} aria-label={`${name}的项目操作`} title="项目操作" onClick={() => setOpen((value) => !value)}>
        <Icon name="menu" size={14} />
      </button>
      {open && <div ref={firstAction} className="wl-project-menu" role="group" aria-label="项目操作" data-welcome-project-actions="">
        {onReveal && <button type="button" data-welcome-project-reveal="" onClick={() => run(onReveal)}><Icon name="folder" size={13} />打开所在目录</button>}
        {onRename && <button type="button" data-welcome-project-rename="" onClick={() => run(onRename)}><Icon name="edit" size={13} />重命名</button>}
        {onCopy && <button type="button" data-welcome-ai-new={name} onClick={() => run(onCopy)}><Icon name="copy" size={13} />创建副本</button>}
        {onDelete && <button type="button" className="danger" data-welcome-ai-delete={name} onClick={() => run(onDelete)}><Icon name="trash" size={13} />删除工程</button>}
      </div>}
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
      onKeyDown={(event) => openCardOnKey(event, onOpen)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}>
      <Cover url={cover} label={name} playing={hovered && Boolean(load)} load={load} />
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
  const [sort, setSort] = useState<'updated' | 'name'>('updated');
  const [hoveredWs, setHoveredWs] = useState<string | null>(null);
  const [reduceMotion, setReduceMotion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const hubScroll = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduceMotion(preference.matches);
    preference.addEventListener('change', onChange);
    return () => preference.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    hubScroll.current?.scrollTo(0, 0);
    setHoveredWs(null);
  }, [section]);

  const needle = query.trim().toLowerCase();
  const hasDesktopWorkspace = Boolean(isDesktop || workspaceDir);
  const previewAnimation = reduceMotion ? undefined : onPreviewAnimation;
  const allWorkspace = useMemo(() => {
    if (workspaceProjects && workspaceProjects.length > 0) return workspaceProjects;
    return [] as WorkspaceProjectItem[];
  }, [workspaceProjects]);

  const filteredWorkspace = useMemo(
    () => allWorkspace.filter((project) => project.name.toLowerCase().includes(needle)).sort((a, b) =>
      (sort === 'updated' ? b.mtime - a.mtime : 0) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true })),
    [allWorkspace, needle, sort],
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
        onKeyDown={(event) => openCardOnKey(event, () => onLoadRecent(entry))}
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
    const previewLoad = previewAnimation ? () => previewAnimation('workspace', project.name) : undefined;
    const localCover = covers[coverKey('workspace', project.name)] ?? project.thumb;

    return (
      <div
        key={project.name}
        className={`wl-card wl-workspace-card${isAi ? ' wl-card-ai' : ''}`}
        data-welcome-card={isAi ? 'ai' : 'workspace'}
        data-welcome-name={project.name}
        onClick={() => onOpenAiProject?.(project.name)}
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
              {locked ? `${locked} 编辑中` : isAi ? 'AI 协作工程' : '本地工程'}
            </span>
            {project.mtime > 0 && <span className="wl-tag">{ago(project.mtime)}</span>}
          </div>
        </div>
        <button type="button" className="wl-project-open" data-welcome-project-open={project.name}
          aria-label={`打开项目 ${project.name}`} onKeyDown={(event) => event.stopPropagation()} />
        <WorkspaceCardActions name={project.name} onReveal={onRevealProject} onRename={onRenameProject}
          onCopy={onNewFromAiProject} onDelete={onDeleteAiProject} />
      </div>
    );
  };

  const renderLegacyRecentAndAi = () => (
    <>
      {recents.length > 0 && (
        <section className="wl-section">
          <h2 className="wl-head">最近打开<span className="wl-count">{recents.length}</span></h2>
          <div className="wl-grid">
            {recents.map((entry) => (
              <Card key={coverKey(entry.kind, entry.name)} kind={entry.kind} name={entry.name} data="recent"
                cover={covers[coverKey(entry.kind, entry.name)] ?? (entry.kind === 'workspace' ? `/api/thumb/${encodeURIComponent(entry.name)}.png` : undefined)}
                tag={`${entry.kind === 'sample' ? '示例' : entry.kind === 'workspace' ? '项目' : '本地'} · ${ago(entry.at)}`}
                onOpen={() => onLoadRecent(entry)} onRemove={() => onRemoveRecent(entry)} onPreview={previewAnimation} />
            ))}
          </div>
        </section>
      )}

      {filteredAi.length > 0 && (
        <section className="wl-section" data-welcome-ai="">
          <h2 className="wl-head">
            AI 工程
            <span className="wl-count">{filteredAi.length}</span>
          </h2>
          <div className="wl-grid">
            {filteredAi.map((project) => (
              <div key={project.name} className="wl-card wl-card-ai" role="button" tabIndex={0} data-welcome-card="ai" data-welcome-name={project.name}
                onClick={() => onOpenAiProject?.(project.name)}
                onKeyDown={(event) => openCardOnKey(event, () => onOpenAiProject?.(project.name))}>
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
                    onClick={(event) => { event.stopPropagation(); onDeleteAiProject(project.name); }}>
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

  const projectActions = (
    <div className="wl-actions">
      <button className="btn btn-primary" data-welcome-new=""
        data-welcome-card={!hasDesktopWorkspace || section === 'workspace' ? 'new' : undefined} onClick={onNewProject}>
        <Icon name="plus" size={16} />新建项目
      </button>
      <button className="btn" data-welcome-open="" onClick={onOpenFiles}>
        <Icon name="folder" size={15} />{hasDesktopWorkspace ? '打开文件…' : '打开项目…'}
      </button>
      {onOpenFolder && (
        <button className="btn btn-ghost" data-welcome-open-folder="" onClick={onOpenFolder}>
          <Icon name="folder" size={15} />打开文件夹…
        </button>
      )}
      {onImportData && (
        <button className="btn btn-ghost" data-welcome-import="" onClick={onImportData}>
          <Icon name="export" size={15} />导入数据…
        </button>
      )}
    </div>
  );

  return (
    <div data-welcome="" className={`wl-root${hasDesktopWorkspace ? ' is-hub' : ''}`}>
      {hasDesktopWorkspace ? (
        <div className="wl-hub">
          {/* 左侧工作室导航栏 */}
          <aside className="wl-sidebar">
            <nav className="wl-nav" aria-label="项目">
              {([['workspace', 'folder'], ['recent', 'refresh'], ['ai', 'sparkle'], ['samples', 'layers']] as const).map(([id, icon]) => (
                <button key={id} className={`wl-nav-item${section === id ? ' on' : ''}`} data-hub-nav={id}
                  aria-current={section === id ? 'page' : undefined} onClick={() => setSection(id)}>
                  <Icon name={icon} size={15} />{hubTitles[id]}
                </button>
              ))}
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
            <div className="wl-scroll" ref={hubScroll}>
              <h1 className="wl-heading" data-hub-title="">{hubTitles[section]}</h1>
              <div className="wl-hub-bar">
                <div className="wl-search-wrap" role="search">
                  <Icon name="search" size={15} className="wl-search-icon" />
                  <input type="search" className="wl-search" data-welcome-search="" value={query}
                    placeholder="搜索项目…" aria-label="搜索项目" onChange={(event) => setQuery(event.target.value)} />
                </div>
                {projectActions}
              </div>
              {section === 'workspace' && (
                <>
                  <section className="wl-section">
                    <div className="wl-section-head">
                      <h2 className="wl-head">本地项目<span className="wl-count">{filteredWorkspace.length}</span></h2>
                      <select className="chip" data-welcome-sort="" aria-label="项目排序" value={sort}
                        onChange={(event) => setSort(event.target.value === 'name' ? 'name' : 'updated')}>
                        <option value="updated">最近修改</option>
                        <option value="name">项目名称</option>
                      </select>
                    </div>
                    {filteredWorkspace.length > 0 ? (
                      <div className="wl-grid wl-project-grid">{filteredWorkspace.map(renderWorkspaceCard)}</div>
                    ) : (
                      <div className="wl-empty-card"><Icon name="folder" size={17} />{needle ? '没有匹配的项目' : '工作区暂无项目'}</div>
                    )}
                  </section>

                  {filteredExternalRecents.length > 0 && (
                    <section className="wl-section" data-welcome-external="">
                      <h2 className="wl-head">
                        最近打开的外部项目
                        <span className="wl-count">{filteredExternalRecents.length}</span>
                      </h2>
                      <div className="wl-grid wl-external-grid">
                        {filteredExternalRecents.map(renderRecentHubCard)}
                      </div>
                    </section>
                  )}

                  {filteredSamples.length > 0 && (
                    <section className="wl-section">
                      <h2 className="wl-head">内置示例<span className="wl-count">{filteredSamples.length}</span></h2>
                      <div className="wl-grid">
                        {filteredSamples.map((sample) => (
                          <Card key={sample.name} kind="sample" name={sample.name} data="sample"
                            cover={covers[coverKey('sample', sample.name)]}
                            tag={/\.dbbin$/i.test(sample.skeleton) ? '二进制 dbbin' : '原创示例'}
                            onOpen={() => onLoadSample(sample)} onPreview={previewAnimation} />
                        ))}
                      </div>
                    </section>
                  )}
                </>
              )}

              {section === 'recent' && (
                <section className="wl-section" data-welcome-recent-list="">
                  {recents.length > 0 && onClearRecents && (
                    <button className="chip wl-clear-recents" data-welcome-clear-recents="" onClick={onClearRecents}>清除记录</button>
                  )}
                  {filteredAllRecents.length > 0 ? (
                    <div className="wl-grid">
                      {filteredAllRecents.map(renderRecentHubCard)}
                    </div>
                  ) : (
                    <div className="wl-empty-card"><Icon name="refresh" size={17} />{needle ? '没有匹配的项目' : '还没有最近打开的项目记录。'}</div>
                  )}
                </section>
              )}

              {section === 'ai' && (
                <section className="wl-section" data-welcome-ai="">
                  {filteredAi.length > 0 ? (
                    <div className="wl-grid">
                      {allWorkspace.filter((p) => p.source === 'ai' && (!needle || p.name.toLowerCase().includes(needle))).map(renderWorkspaceCard)}
                    </div>
                  ) : (
                    <div className="wl-empty-card">
                      <Icon name="sparkle" size={17} />
                      <span>{needle ? '没有匹配的项目' : '当前工作区还没有 AI 协作工程。'}</span>
                      {!needle && onOpenAiPanel && (
                        <button className="btn" data-welcome-ai-center="" onClick={onOpenAiPanel}>
                          打开 AI · MCP 中心
                        </button>
                      )}
                    </div>
                  )}
                </section>
              )}

              {section === 'samples' && (
                <section className="wl-section">
                  {filteredSamples.length > 0 ? (
                    <div className="wl-grid">
                      {filteredSamples.map((sample) => (
                        <Card key={sample.name} kind="sample" name={sample.name} data="sample"
                          cover={covers[coverKey('sample', sample.name)]}
                          tag={/\.dbbin$/i.test(sample.skeleton) ? '二进制 dbbin' : '原创示例'}
                          onOpen={() => onLoadSample(sample)} onPreview={previewAnimation} />
                      ))}
                    </div>
                  ) : (
                    <div className="wl-empty-card"><Icon name="layers" size={17} />{needle ? '没有匹配的项目' : '没有发现内置示例'}</div>
                  )}
                </section>
              )}
            </div>
          </main>
        </div>
      ) : (
        <main className="wl-inner">
          <header className="wl-hero">
            <div className="wl-brand">
              <span className="wl-brand-mark" aria-hidden="true"><Icon name="logo" size={32} /></span>
              <div>
                <h1 className="wl-heading">BoneStudio</h1>
                <div className="wl-sub">DragonBones 5.x 兼容的 2D 骨骼动画工作室</div>
              </div>
            </div>
            {projectActions}
          </header>

          {renderLegacyRecentAndAi()}

          <section className="wl-section">
            <h2 className="wl-head">内置示例<span className="wl-count">{samples.length}</span></h2>
            {samples.length > 0 ? (
              <div className="wl-grid">
                {samples.map((sample) => (
                  <Card key={sample.name} kind="sample" name={sample.name} data="sample"
                    cover={covers[coverKey('sample', sample.name)]}
                    tag={/\.dbbin$/i.test(sample.skeleton) ? '二进制 dbbin' : 'JSON'}
                    onOpen={() => onLoadSample(sample)} onPreview={previewAnimation} />
                ))}
              </div>
            ) : (
              <div className="wl-empty">没有发现本地示例（用 BONESTUDIO_SAMPLES 指定目录）</div>
            )}
          </section>
        </main>
      )}
    </div>
  );
}
