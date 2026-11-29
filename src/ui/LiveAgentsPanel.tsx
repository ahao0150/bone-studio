/**
 * 「AI · MCP 服务中心 → AI 协作」：按工程/协作页签分组列出 MCP 会话（SSE `/api/live` 推送，断线回退轮询 `/api/agents`）。
 * 点击条目或按钮直接在软件顶部的项目标签页中打开或切换，不再弹出独立浏览器窗口。
 */
import { useEffect, useMemo, useState } from 'react';
import { isCollabKey } from './app/appHelpers';

export interface LiveSession {
  id: string;
  displayName: string;
  clientName?: string;
  clientVersion?: string;
  task?: string;
  pid: number;
  project?: string | null;
  lastTool?: string | null;
  lastArgs?: string | null;
  lastToolAt?: string | null;
  lastRender?: { animation?: string | null; frame?: number | null } | null;
  startedAt: string;
  updatedAt: string;
  status: 'active' | 'idle' | 'stale';
}

export interface LiveProject {
  name: string;
  rev: number;
  lockedBy: { sessionId: string; displayName: string; lastTool?: string | null; expiresAt?: string | null } | null;
  thumb: string;
  sessions: string[];
}

export interface LiveEditorTab {
  id: string;
  name: string;
  kind: 'workspace' | 'external' | 'sample' | 'unsaved';
  collabKey: string;
  dirty: boolean;
  active: boolean;
}

export interface AgentsSnapshot {
  now: string;
  projectsDir: string;
  counts: Record<string, number>;
  sessions: LiveSession[];
  projects: LiveProject[];
  locks?: Record<string, { sessionId: string; displayName?: string; lastTool?: string | null; expiresAt?: string }>;
  editor?: { activeTabId: string | null; tabs: LiveEditorTab[] } | null;
}

export function relTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '—';
  const d = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (d < 5) return '刚刚';
  if (d < 60) return `${d} 秒前`;
  if (d < 3600) return `${Math.floor(d / 60)} 分钟前`;
  return `${Math.floor(d / 3600)} 小时前`;
}

const STATUS_LABEL = { active: '活动', idle: '空闲', stale: '失联' } as const;

export interface GroupedLiveItem {
  project: LiveProject | null;
  collabKey: string | null;
  name: string;
  isMirror?: boolean;
  lockedBy?: string | null;
  sessions: LiveSession[];
}

/** 分组：工作区工程 + 编辑器外部镜像协作页签 + 未打开工程的会话 */
export function groupByProject(snap: AgentsSnapshot, filter: string): GroupedLiveItem[] {
  const f = filter.trim().toLowerCase();
  const match = (s: LiveSession) => !f || [s.displayName, s.clientName, s.project, s.lastTool, s.task].some((v) => v?.toLowerCase().includes(f));
  const groups: GroupedLiveItem[] = snap.projects.map((p) => ({
    project: p,
    collabKey: p.name,
    name: p.name,
    lockedBy: p.lockedBy?.displayName ?? null,
    sessions: snap.sessions.filter((s) => s.project === p.name && match(s)),
  }));

  // 编辑器外部 .dbproj / 临时页签的协作镜像（@collab:*）
  const mirrorKeys = new Set<string>();
  for (const s of snap.sessions) if (s.project && isCollabKey(s.project)) mirrorKeys.add(s.project);
  for (const k of Object.keys(snap.locks ?? {})) if (isCollabKey(k)) mirrorKeys.add(k);
  for (const key of mirrorKeys) {
    const tab = snap.editor?.tabs?.find((t) => t.collabKey === key);
    const lock = snap.locks?.[key];
    const displayTitle = tab ? `${tab.name}（外部页签）` : key;
    const sess = snap.sessions.filter((s) => s.project === key && match(s));
    if (!f || sess.length > 0 || displayTitle.toLowerCase().includes(f)) {
      groups.push({
        project: null,
        collabKey: key,
        name: displayTitle,
        isMirror: true,
        lockedBy: lock && lock.sessionId !== '__user__' ? (lock.displayName ?? lock.sessionId) : null,
        sessions: sess,
      });
    }
  }

  const knownKeys = new Set(groups.map((g) => g.collabKey).filter(Boolean));
  const orphans = snap.sessions.filter((s) => (!s.project || !knownKeys.has(s.project)) && match(s));
  const out = groups.filter((g) => !f || g.sessions.length > 0 || g.name.toLowerCase().includes(f));
  out.sort((a, b) => (Number(Boolean(b.lockedBy)) - Number(Boolean(a.lockedBy))) || (b.sessions.length - a.sessions.length) || a.name.localeCompare(b.name));
  if (orphans.length) out.push({ project: null, collabKey: null, name: '未打开工程', sessions: orphans });
  return out;
}

export function LiveAgentsPanel({
  onOpenProject,
  openCollabKeys,
}: {
  onOpenProject?: (collabKey: string) => void;
  openCollabKeys?: Set<string>;
} = {}) {
  const [snap, setSnap] = useState<AgentsSnapshot | null>(null);
  const [filter, setFilter] = useState('');
  const [sse, setSse] = useState(false);
  const [, setTick] = useState(0);

  useEffect(() => {
    const es = new EventSource('/api/live');
    es.onopen = () => setSse(true);
    es.onerror = () => setSse(false);
    es.addEventListener('agents', (ev) => {
      try { setSnap(JSON.parse((ev as MessageEvent).data) as AgentsSnapshot); } catch { /* ignore */ }
    });
    const poll = window.setInterval(() => {
      setTick((t) => t + 1);
      if (es.readyState !== EventSource.OPEN) {
        fetch('/api/agents', { cache: 'no-store' }).then((r) => r.json()).then(setSnap).catch(() => undefined);
      }
    }, 5000);
    return () => { es.close(); window.clearInterval(poll); };
  }, []);

  const groups = useMemo(() => (snap ? groupByProject(snap, filter) : []), [snap, filter]);
  const openInTab = (collabKey: string | null) => {
    if (collabKey && onOpenProject) onOpenProject(collabKey);
  };

  return (
    <div style={{ display: 'grid', gap: 8 }} data-live-panel="">
      <div className="dialog-note">
        AI 操作对应项目时会自动在软件顶部项目标签页中实时同步并锁定该页签；操作期间切换至其它空闲标签页可正常编辑，AI 释放锁或点击「接管编辑」后立刻恢复可编辑。
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <input className="dialog-input" data-live-filter="" placeholder="过滤：agent / 客户端 / 工程 / 工具" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ flex: 1 }} />
        <span className="muted" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
          {snap ? `活动 ${snap.counts.active ?? 0} · 空闲 ${snap.counts.idle ?? 0} · 失联 ${snap.counts.stale ?? 0}` : '…'} · {sse ? 'SSE 实时' : '轮询'}
        </span>
      </div>
      <div className="live-list" data-live-list="">
        {snap && groups.length === 0 && (
          <span className="muted">还没有 MCP 会话。agent 调用 session_set / editor_tabs / project_* 后会出现在这里（工作区 {snap.projectsDir}）。</span>
        )}
        {groups.map((g) => {
          const isOpened = Boolean(g.collabKey && openCollabKeys?.has(g.collabKey));
          return (
            <div key={g.collabKey ?? g.name} className="live-group" data-live-project={g.collabKey ?? g.name}>
              {g.project ? (
                <img
                  className="live-thumb"
                  src={g.project.thumb}
                  alt={g.name}
                  loading="lazy"
                  onClick={() => openInTab(g.collabKey)}
                  style={{ cursor: 'pointer' }}
                />
              ) : (
                <div className="live-thumb" style={{ display: 'grid', placeItems: 'center', fontSize: 11, color: 'var(--text-mute)' }}>
                  {g.isMirror ? '页签' : '会话'}
                </div>
              )}
              <div style={{ display: 'grid', gap: 2, alignContent: 'start', minWidth: 0 }}>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 600 }}>{g.name}</span>
                  {isOpened && <span className="mcp-badge">已在页签中</span>}
                  {g.lockedBy && (
                    <span className="muted" style={{ fontSize: 11, color: 'var(--ok)' }}>
                      ● {g.lockedBy} 操作中（已锁编辑）
                    </span>
                  )}
                  <span className="spacer" style={{ flex: 1 }} />
                  {g.collabKey && onOpenProject && (
                    <button
                      className={`chip${g.lockedBy ? ' on' : ''}`}
                      data-live-open={g.collabKey}
                      title={isOpened ? '切换到此项目页签' : '在当前软件的项目标签页中打开'}
                      onClick={() => openInTab(g.collabKey)}
                    >
                      {isOpened ? '切换页签' : '在页签中打开'}
                    </button>
                  )}
                </div>
                {g.sessions.length === 0 && <span className="muted" style={{ fontSize: 11 }}>当前没有 agent 在操作</span>}
                {g.sessions.map((s) => (
                  <div
                    key={s.id}
                    className="live-agent"
                    data-live-agent={s.id}
                    title={`${s.lastTool ?? ''} ${s.lastArgs ?? ''}`}
                    onClick={() => openInTab(g.collabKey)}
                  >
                    <span className={`live-dot ${s.status}`} title={STATUS_LABEL[s.status]} />
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      <b>{s.displayName}</b>
                      <span className="muted"> · {s.clientName ?? '未知客户端'}{s.clientVersion ? ` ${s.clientVersion}` : ''}</span>
                      {s.task && <span className="muted"> · {s.task}</span>}
                      <br />
                      <span className="muted" style={{ fontFamily: 'var(--mono)', fontSize: 11 }}>{s.lastTool ?? '—'} {s.lastArgs ?? ''}</span>
                    </span>
                    <span className="muted" style={{ fontSize: 11 }}>{relTime(s.lastToolAt ?? s.updatedAt)}</span>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
