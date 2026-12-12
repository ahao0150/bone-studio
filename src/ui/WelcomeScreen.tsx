/**
 * 现代桌面工作台欢迎页（Workspace Hub）：
 *   - 左侧导航：本地工作区 / AI 协作工程 / 内置示例 / AI · MCP 中心 + 底部工作区路径与引擎徽标
 *   - 右侧主区：搜索过滤 + 快捷创作工具栏 + 16:10 预览卡片网格（支持悬停播放、资源管理器打开、复制、重命名、删除）
 */
import { useEffect, useMemo, useRef, useState, type HTMLAttributes, type KeyboardEvent } from 'react';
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

/** 鼠标短暂经过不启动离屏渲染，离开后取消等待或播放。 */
function Cover({ url, label, kind, load }: {
  url?: string; label: string; kind?: Parameters<PreviewAnimation>[0]; load?: PreviewAnimation;
}) {
  const [anim, setAnim] = useState<{ frames: string[]; interval: number } | null>(null);
  const [frame, setFrame] = useState(0);
  const [loading, setLoading] = useState(false);
  const [unavailable, setUnavailable] = useState<string>();
  useEffect(() => {
    setAnim(null);
    setLoading(false);
    if (!load || !kind) return;
    let alive = true;
    let timer = 0;
    const delay = window.setTimeout(() => {
      setLoading(true);
      void load(kind, label).then((result) => {
        if (!alive) return;
        setLoading(false);
        if (!result?.frames.length) return;
        setAnim(result);
        setFrame(0);
        timer = window.setInterval(() => setFrame((index) => (index + 1) % result.frames.length), result.interval);
      }).catch(() => { if (alive) setLoading(false); });
    }, 160);
    return () => {
      alive = false;
      window.clearTimeout(delay);
      window.clearInterval(timer);
    };
  }, [kind, label, load]);
  const shown = anim ? anim.frames[frame] : url;
  return (
    <div className="wl-cover" data-welcome-playing={anim ? '' : undefined}>
      {shown && shown !== unavailable ? (
        <img src={shown} alt={label} loading="lazy" decoding="async" draggable={false} onError={() => setUnavailable(shown)}
          onLoad={(event) => { if (shown === url && isBlankCover(event.currentTarget)) setUnavailable(shown); }} />
      ) : (
        <span className="wl-cover-empty" data-welcome-cover-empty="">
          <Icon name="image" size={20} />
          无预览
        </span>
      )}
      {loading && <span className="wl-cover-badge">载入动画…</span>}
      {anim && <span className="wl-cover-badge"><Icon name="play" size={11} />预览</span>}
    </div>
  );
}

/** 悬停状态只属于当前卡片，避免整个工作区列表随指针移动重新渲染。 */
function PreviewCard({ kind, name, cover, onPreview, children, ...props }: HTMLAttributes<HTMLDivElement> & {
  kind: Parameters<PreviewAnimation>[0]; name: string; cover?: string; onPreview?: PreviewAnimation;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <div {...props} data-welcome-name={name} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      <Cover url={cover} label={name} kind={kind} load={hovered ? onPreview : undefined} />
      {children}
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
  return (
    <PreviewCard className="wl-card" role="button" tabIndex={0} data-welcome-card={data}
      kind={kind} name={name} cover={cover} onPreview={onPreview}
      onClick={onOpen} onKeyDown={(event) => openCardOnKey(event, onOpen)}>
      <div className="wl-meta">
        <span className="wl-name" title={name}>{name}</span>
        <span className="wl-tag">{tag}</span>
      </div>
      {onRemove && (
        <button className="wl-remove" title="从列表移除（不删除文件）" data-welcome-remove=""
          onClick={(event) => { event.stopPropagation(); onRemove(); }}
          onKeyDown={(event) => event.stopPropagation()}><Icon name="x" size={11} /></button>
      )}
    </PreviewCard>
  );
}

/** 欢迎页的骨骼示意图，保持静态，不占用编辑器的渲染器。 */
function RigIllustration() {
  return (
    <svg className="wl-rig" viewBox="0 0 560 224" fill="none" aria-hidden="true" focusable="false">
      <g stroke="currentColor">
        <path opacity=".4" strokeDasharray="4 6" d="M8 177Q279 -54 548 133" />
        <path opacity=".28" d="M59 205H502M207 45V215M349 12V215M16 104H536" />
        <path opacity=".7" d="M56 104h10m-5-5v10m146 91v10m-5-5h10m137-5v10m-5-5h10M495 70h10m-5-5v10" />
      </g>
      <g fill="#5141ad">
        <path d="M188 124l51-25 18 43-19 33 4 15-22-8 5-30z" />
        <path d="M329 96l39 6 34 43 60 24 17-1 11 14-31-1-73-20z" />
        <path d="M385 58l42-35-3 43z" />
      </g>
      <path fill="#9782fa" d="M215 95L146 60 81 53 28 21 53 79 104 114 158 126 203 114z" />
      <path fill="#dbd6ff" d="M28 21L81 53 102 55 86 69 105 87 74 83 82 99 53 79z" />
      <path fill="#b6aaff" d="M28 21L86 69 105 87 74 83 82 99 53 79z" />
      <path fill="#6952d0" d="M104 114L82 99 74 83 105 87 146 60 177 94 205 109 158 126z" />
      <path fill="#47359f" d="M105 87L158 109 205 109 158 126 104 114z" />
      <path fill="#8d77f0" d="M174 110L198 82 261 68 327 62 373 51 411 83 372 117 343 135 300 119 254 126 221 145z" />
      <path fill="#baaaff" d="M174 110L198 82 261 68 281 94 212 116z" />
      <path fill="#a08dfa" d="M261 68L327 62 373 51 328 83 281 94z" />
      <path fill="#7254da" d="M221 145L281 94 328 83 300 119 254 126z" />
      <path fill="#e5deff" d="M300 119L339 95 386 76 411 83 372 117 343 135z" />
      <path fill="#7860e3" d="M197 90L243 110 221 145 165 160 117 196 88 199 92 189 108 182 154 139 176 130 174 110z" />
      <path fill="#513eb3" d="M165 160L202 129 243 110 221 145zM88 199L117 196 165 160 111 189z" />
      <path fill="#9d8aff" d="M174 110L197 90 243 110 202 129 154 139 176 130z" />
      <path fill="#a794ff" d="M313 97L352 87 390 129 461 117 501 122 514 136 497 137 480 132 392 155 340 133z" />
      <path fill="#7256da" d="M313 97L390 129 392 155 340 133zM392 155L461 117 480 132z" />
      <path fill="#e4dfff" d="M461 117L501 122 514 136 497 137 480 132z" />
      <path fill="#a28bf8" d="M354 73L370 54 359 14 407 46 421 45 440 63 473 75 451 93 422 101 391 95z" />
      <path fill="#6246c3" d="M370 54L359 14 403 61 387 81 354 73z" />
      <path fill="#eca1d6" d="M379 53L370 31 397 58z" />
      <path fill="#c6baff" d="M407 46L421 45 440 63 473 75 432 72z" />
      <path fill="#faf8ff" d="M391 95L384 68 425 82 473 75 451 93 422 101z" />
      <path fill="#221b50" d="M459 70L473 75 464 83zM414 62L431 66 428 73 422 72z" />
      <path fill="#fff" d="M424 66h3v3h-3z" />
      <g stroke="#e6ffff" strokeLinejoin="round" strokeWidth="1.5" fill="#81e8ea" fillOpacity=".45">
        <path fill="none" d="M61 66L137 81 207 104 281 94 349 104 391 73M207 104L202 134 157 149 109 188M349 104L391 142 460 126 494 129" />
        <path d="M207 104L233 95 281 94 235 106zM281 94L309 92 349 104 307 102zM349 104L363 88 391 73 369 96z" />
        <path d="M207 104L179 101 137 81 182 92zM391 142L372 132 349 104 379 125zM202 134L185 135 157 149 188 143z" />
      </g>
      <g fill="#251d54" stroke="#c2ffff" strokeWidth="2.5">
        {[[61,66],[137,81],[207,104],[281,94],[349,104],[391,73],[202,134],[157,149],[109,188],[391,142],[460,126],[494,129]].map(([x,y]) =>
          <circle key={`${x},${y}`} cx={x} cy={y} r={x === 207 || x === 349 ? 6 : 4} />)}
      </g>
      <circle cx="207" cy="104" r="13" stroke="#8df7eb" strokeWidth="1.5" />
    </svg>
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
  }, [section]);

  const needle = query.trim().toLowerCase();
  const hasDesktopWorkspace = Boolean(isDesktop || workspaceDir);
  const previewAnimation = reduceMotion ? undefined : onPreviewAnimation;

  const filteredWorkspace = useMemo(
    () => (workspaceProjects ?? []).filter((project) => project.name.toLowerCase().includes(needle)).sort((a, b) =>
      (sort === 'updated' ? b.mtime - a.mtime : 0) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true })),
    [workspaceProjects, needle, sort],
  );
  const filteredAi = useMemo(() => filteredWorkspace.filter((p) => p.source === 'ai'), [filteredWorkspace]);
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
        <Cover url={localCover} label={entry.name} />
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
    const localCover = covers[coverKey('workspace', project.name)] ?? project.thumb;

    return (
      <PreviewCard
        key={project.name}
        kind="workspace" name={project.name} cover={localCover} onPreview={previewAnimation}
        className={`wl-card wl-workspace-card${isAi ? ' wl-card-ai' : ''}`}
        data-welcome-card={isAi ? 'ai' : 'workspace'}
        onClick={() => onOpenAiProject?.(project.name)}
      >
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
      </PreviewCard>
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

      {aiProjects && aiProjects.length > 0 && (
        <section className="wl-section" data-welcome-ai="">
          <h2 className="wl-head">
            AI 工程
            <span className="wl-count">{aiProjects.length}</span>
          </h2>
          <div className="wl-grid">
            {aiProjects.map((project) => (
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

  const sampleSection = (
    <section className="wl-section wl-samples">
      {(!hasDesktopWorkspace || section !== 'samples') && (
        <div className="wl-section-head">
          <h2 className="wl-head">内置示例<span className="wl-count">{filteredSamples.length}</span></h2>
          {filteredSamples.length > 0 && previewAnimation && (
            <span className="wl-preview-hint"><Icon name="play" size={12} />悬停预览动画</span>
          )}
        </div>
      )}
      {filteredSamples.length > 0 ? (
        <div className="wl-grid">
          {filteredSamples.map((sample) => (
            <Card key={sample.name} kind="sample" name={sample.name} data="sample"
              cover={covers[coverKey('sample', sample.name)]}
              tag={/\.dbbin$/i.test(sample.skeleton) ? 'DBBIN' : 'JSON'}
              onOpen={() => onLoadSample(sample)} onPreview={previewAnimation} />
          ))}
        </div>
      ) : (
        <div className="wl-empty-card">
          <Icon name="layers" size={17} />{needle ? '没有匹配的项目' : '没有发现内置示例'}
          {!hasDesktopWorkspace && <span>用 BONESTUDIO_SAMPLES 指定示例目录</span>}
        </div>
      )}
    </section>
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

                  {filteredSamples.length > 0 && sampleSection}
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
                      {filteredAi.map(renderWorkspaceCard)}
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

              {section === 'samples' && sampleSection}
            </div>
          </main>
        </div>
      ) : (
        <main className="wl-inner">
          <header className="wl-hero">
            <RigIllustration />
            <div className="wl-brand">
              <span className="wl-brand-mark" aria-hidden="true"><Icon name="logo" size={32} /></span>
              <div>
                <h1 className="wl-heading">BoneStudio</h1>
                <div className="wl-sub">2D 骨骼动画工作室 · DragonBones / Spine</div>
              </div>
            </div>
            {projectActions}
          </header>

          {renderLegacyRecentAndAi()}

          {sampleSection}
        </main>
      )}
    </div>
  );
}
