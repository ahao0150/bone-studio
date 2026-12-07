/**
 * MCP 会话登记 + 工程写锁。
 *
 * 每个 MCP server 进程 = 一个会话：`<projectsDir>/.sessions/<id>.json`，每次工具调用和每 5 s 心跳刷新，
 * 退出（exit / SIGINT / SIGTERM）删除。30 s 没刷新算 stale，10 min 以上的残留文件被清掉。
 * 写锁：`<projectsDir>/<project>/.lock` 记 sessionId + 心跳；别的活会话持有时写工具报错，stale 锁直接接管。
 * 所有文件都 tmp + rename 原子写（Windows 上 rename 覆盖已存在文件也是原子的）。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export const HEARTBEAT_MS = 5_000;
export const STALE_MS = 30_000;
export const CLEANUP_MS = 10 * 60_000;
/** 最近一次工具调用在这个窗口内 → active，否则（心跳仍新鲜）→ idle */
export const ACTIVE_MS = 60_000;
/** 写操作活跃租约：每次写工具续约 15 s；AI 停止写入超过此窗口自动解锁，交还编辑器 */
export const EDIT_LEASE_MS = 15_000;
/** 用户点击「接管编辑」后的保护窗口，拦截 AI 正在连发的下一条写指令 */
export const USER_TAKEOVER_MS = 8_000;
/** 编辑器上报的 Tabs 状态过期时间 */
export const EDITOR_STATE_STALE_MS = 20_000;
export const USER_LOCK_ID = '__user__';
export const COLLAB_PREFIX = '@collab:';

export type SessionStatus = 'active' | 'idle' | 'stale';

export interface SessionRecord {
  id: string;
  displayName: string;
  nameSource: 'session_set' | 'clientInfo' | 'env' | 'pid';
  task?: string;
  clientName?: string;
  clientVersion?: string;
  pid: number;
  project?: string | null;
  lastTool?: string | null;
  lastArgs?: string | null;
  lastToolAt?: string | null;
  lastRender?: { animation?: string | null; frame?: number | null; at: string } | null;
  startedAt: string;
  updatedAt: string;
}

export interface LockRecord {
  sessionId: string;
  displayName?: string;
  pid?: number;
  heartbeat: string;
  /** 写操作租约截止时间（ISO）；超过则自动解锁 */
  expiresAt?: string;
  lastTool?: string | null;
}

export interface EditorTabRecord {
  id: string;
  name: string;
  kind: 'workspace' | 'external' | 'sample' | 'unsaved';
  collabKey: string;
  workspaceName?: string;
  externalPath?: string;
  dirty: boolean;
  active: boolean;
  armature: string;
  animation: string | null;
  frame: number;
}

export interface EditorStateRecord {
  clientId: string;
  activeTabId: string | null;
  showingWelcome: boolean;
  tabs: EditorTabRecord[];
  updatedAt: string;
}

export function isCollabKey(project: string): boolean {
  return project.startsWith(COLLAB_PREFIX);
}

export function collabMirrorId(project: string): string | null {
  if (!isCollabKey(project)) return null;
  const id = project.slice(COLLAB_PREFIX.length).trim();
  if (!id || !/^[\w.-]+$/.test(id) || id.startsWith('.')) return null;
  return id;
}

export function collabDir(projectsDir: string): string {
  return join(projectsDir, '.collab');
}

export function projectStorageDir(projectsDir: string, project: string): string {
  const mirror = collabMirrorId(project);
  if (mirror) return join(collabDir(projectsDir), mirror);
  return join(projectsDir, project);
}

export function atomicWriteJson(file: string, data: unknown): void {
  const tmp = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 1));
  try { renameSync(tmp, file); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}

function readJson<T>(file: string): T | null {
  try { return JSON.parse(readFileSync(file, 'utf8')) as T; } catch { return null; }
}

/** 名字优先级：session_set > clientInfo.name > BONESTUDIO_AGENT_NAME > Agent-<pid> */
export function resolveDisplayName(o: { setName?: string | null; clientName?: string | null; envName?: string | null; pid: number }): { name: string; source: SessionRecord['nameSource'] } {
  const ok = (v?: string | null) => (v && v.trim() ? v.trim() : null);
  if (ok(o.setName)) return { name: ok(o.setName)!, source: 'session_set' };
  if (ok(o.clientName)) return { name: ok(o.clientName)!, source: 'clientInfo' };
  if (ok(o.envName)) return { name: ok(o.envName)!, source: 'env' };
  return { name: `Agent-${o.pid}`, source: 'pid' };
}

export function sessionStatus(rec: Pick<SessionRecord, 'updatedAt' | 'lastToolAt'>, now = Date.now()): SessionStatus {
  const updated = Date.parse(rec.updatedAt);
  if (!Number.isFinite(updated) || now - updated > STALE_MS) return 'stale';
  const tool = rec.lastToolAt ? Date.parse(rec.lastToolAt) : NaN;
  return Number.isFinite(tool) && now - tool <= ACTIVE_MS ? 'active' : 'idle';
}

/** 参数摘要：长字符串截断、数组只报长度，整段 ≤ 200 字符 */
export function summarizeArgs(args: Record<string, unknown> | undefined): string {
  if (!args) return '';
  const parts: string[] = [];
  for (const [k, v] of Object.entries(args)) {
    let s: string;
    if (Array.isArray(v)) s = `[${v.length}]`;
    else if (v && typeof v === 'object') s = '{…}';
    else s = String(v);
    if (s.length > 40) s = `${s.slice(0, 37)}…`;
    parts.push(`${k}=${s}`);
  }
  const out = parts.join(' ');
  return out.length > 200 ? `${out.slice(0, 197)}…` : out;
}

export function sessionsDir(projectsDir: string): string { return join(projectsDir, '.sessions'); }
export function editorStatePath(projectsDir: string): string { return join(sessionsDir(projectsDir), 'editor.json'); }

export function writeEditorState(projectsDir: string, state: Omit<EditorStateRecord, 'updatedAt'>, now = Date.now()): EditorStateRecord {
  mkdirSync(sessionsDir(projectsDir), { recursive: true });
  const rec: EditorStateRecord = { ...state, updatedAt: new Date(now).toISOString() };
  atomicWriteJson(editorStatePath(projectsDir), rec);
  return rec;
}

export function clearEditorState(projectsDir: string): void {
  try { rmSync(editorStatePath(projectsDir), { force: true }); } catch { /* ignore */ }
}

export function readEditorState(projectsDir: string, now = Date.now()): EditorStateRecord | null {
  const rec = readJson<EditorStateRecord>(editorStatePath(projectsDir));
  if (!rec || !Array.isArray(rec.tabs)) return null;
  const updated = Date.parse(rec.updatedAt);
  if (!Number.isFinite(updated) || now - updated > EDITOR_STATE_STALE_MS) return null;
  return rec;
}

/** 读全部会话并按状态分类；顺便清掉超过 CLEANUP_MS 的残留文件。 */
export function listSessions(projectsDir: string, now = Date.now()): Array<SessionRecord & { status: SessionStatus }> {
  const dir = sessionsDir(projectsDir);
  if (!existsSync(dir)) return [];
  const out: Array<SessionRecord & { status: SessionStatus }> = [];
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (f === 'editor.json') continue;
    if (f.endsWith('.tmp')) { try { if (now - statSync(p).mtimeMs > CLEANUP_MS) rmSync(p, { force: true }); } catch { /* raced */ } continue; }
    if (!f.endsWith('.json')) continue;
    const rec = readJson<SessionRecord>(p);
    const updated = rec ? Date.parse(rec.updatedAt) : NaN;
    if (!rec || !Number.isFinite(updated) || now - updated > CLEANUP_MS) {
      // 文件可能正被别的 agent 进程写/被杀毒软件占用：删不掉就跳过，别让清理失败带崩调用方（dev server 的轮询 tick）
      try { rmSync(p, { force: true }); } catch { /* 下次再删 */ }
      continue;
    }
    out.push({ ...rec, status: sessionStatus(rec, now) });
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function lockPath(projectsDir: string, project: string): string {
  return join(projectStorageDir(projectsDir, project), '.lock');
}

export function readLock(projectsDir: string, project: string): LockRecord | null {
  return readJson<LockRecord>(lockPath(projectsDir, project));
}

/** 锁是否被「别的活会话」持有：检查写租约 / 心跳新鲜且该会话文件也新鲜 */
export function lockHolder(projectsDir: string, project: string, selfId: string, now = Date.now()): LockRecord | null {
  const lock = readLock(projectsDir, project);
  if (!lock || lock.sessionId === selfId) return null;
  if (lock.sessionId === USER_LOCK_ID) {
    // 前端/UI 查询（selfId === ''）不把用户自己的接管态视为 AI 锁
    if (!selfId || selfId === USER_LOCK_ID) return null;
    const exp = lock.expiresAt ? Date.parse(lock.expiresAt) : NaN;
    if (!Number.isFinite(exp) || now > exp) return null;
    return lock;
  }
  if (lock.expiresAt) {
    const exp = Date.parse(lock.expiresAt);
    if (!Number.isFinite(exp) || now > exp) return null;
  } else {
    const beat = Date.parse(lock.heartbeat);
    if (!Number.isFinite(beat) || now - beat > STALE_MS) return null;
  }
  const rec = readJson<SessionRecord>(join(sessionsDir(projectsDir), `${lock.sessionId}.json`));
  if (!rec || sessionStatus(rec, now) === 'stale') return null;
  return lock;
}

/** 用户在编辑器内点击「接管编辑」：释放 AI 锁并写入短时保护窗拦截正在连发的 AI 写入 */
export function takeoverLock(projectsDir: string, project: string, now = Date.now(), holdMs = USER_TAKEOVER_MS): LockRecord {
  const dir = projectStorageDir(projectsDir, project);
  mkdirSync(dir, { recursive: true });
  const rec: LockRecord = {
    sessionId: USER_LOCK_ID,
    displayName: '用户已接管编辑',
    heartbeat: new Date(now).toISOString(),
    expiresAt: new Date(now + holdMs).toISOString(),
  };
  atomicWriteJson(lockPath(projectsDir, project), rec);
  return rec;
}

/** 扫描工作区与 `.collab/` 中当前所有活跃的 AI 写锁 */
export function listActiveLocks(projectsDir: string, now = Date.now()): Record<string, LockRecord> {
  const out: Record<string, LockRecord> = {};
  if (!existsSync(projectsDir)) return out;
  try {
    for (const entry of readdirSync(projectsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const holder = lockHolder(projectsDir, entry.name, '', now);
      if (holder) out[entry.name] = holder;
    }
  } catch { /* ignore */ }
  const cDir = collabDir(projectsDir);
  if (existsSync(cDir)) {
    try {
      for (const entry of readdirSync(cDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const key = `${COLLAB_PREFIX}${entry.name}`;
        const holder = lockHolder(projectsDir, key, '', now);
        if (holder) out[key] = holder;
      }
    } catch { /* ignore */ }
  }
  return out;
}

export class LockedError extends Error {
  constructor(public project: string, public holder: LockRecord) {
    super(holder.sessionId === USER_LOCK_ID
      ? `工程「${project}」已被用户在编辑器中接管编辑，写操作已暂停，请等待用户完成或重新授权后再继续。 / project "${project}" was taken over by the user in editor.`
      : `工程「${project}」正被 ${holder.displayName ?? holder.sessionId}（会话 ${holder.sessionId}，pid ${holder.pid ?? '?'}）编辑，写操作被拒绝。` +
        `可以：等对方结束（写租约 ${EDIT_LEASE_MS / 1000}s 无写入自动失效）、用 project_save {name:"<新名字>"} 另存一份再改，或只做读取/渲染。` +
        ` / project "${project}" is locked by ${holder.displayName ?? holder.sessionId}; write rejected.`);
  }
}

export interface SessionOptions { projectsDir: string; pid?: number; env?: Record<string, string | undefined>; now?: () => number; id?: string; leaseMs?: number }

export class Session {
  readonly id: string;
  readonly projectsDir: string;
  rec: SessionRecord;
  private setName: string | null = null;
  private clientName: string | null = null;
  private env: Record<string, string | undefined>;
  private now: () => number;
  private leaseMs: number;
  /** project(collabKey) -> expiresAt timestamp(ms) */
  private lockLeases = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  closed = false;

  constructor(o: SessionOptions) {
    this.projectsDir = o.projectsDir;
    this.env = o.env ?? process.env;
    this.now = o.now ?? Date.now;
    this.leaseMs = o.leaseMs ?? EDIT_LEASE_MS;
    const pid = o.pid ?? process.pid;
    this.id = o.id ?? `${pid}-${randomBytes(3).toString('hex')}`;
    const at = new Date(this.now()).toISOString();
    const n = resolveDisplayName({ envName: this.env.BONESTUDIO_AGENT_NAME, pid });
    this.rec = { id: this.id, displayName: n.name, nameSource: n.source, pid, project: null, lastTool: null, lastArgs: null, lastToolAt: null, lastRender: null, startedAt: at, updatedAt: at };
  }

  get file(): string { return join(sessionsDir(this.projectsDir), `${this.id}.json`); }

  private rename(): void {
    const n = resolveDisplayName({ setName: this.setName, clientName: this.clientName, envName: this.env.BONESTUDIO_AGENT_NAME, pid: this.rec.pid });
    this.rec.displayName = n.name; this.rec.nameSource = n.source;
  }

  setClient(info: { name?: string; version?: string } | undefined): void {
    this.clientName = info?.name ?? null;
    this.rec.clientName = info?.name; this.rec.clientVersion = info?.version;
    this.rename(); this.flush();
  }

  setAgent(name: string | undefined, task?: string): void {
    if (name !== undefined) this.setName = name;
    if (task !== undefined) this.rec.task = task;
    this.rename(); this.flush();
  }

  setProject(project: string | null | undefined): void {
    const prev = this.rec.project ?? null;
    const next = project ?? null;
    if (prev === next) return;
    // 切换工程时立即释放上一个工程的写锁，避免霸占不再操作的 Tab
    if (prev && this.lockLeases.has(prev)) this.release(prev);
    this.rec.project = next;
  }

  noteTool(tool: string, args?: Record<string, unknown>): void {
    this.rec.lastTool = tool; this.rec.lastArgs = summarizeArgs(args);
    this.rec.lastToolAt = new Date(this.now()).toISOString();
  }

  noteRender(animation: string | null | undefined, frame: number | null | undefined): void {
    this.rec.lastRender = { animation: animation ?? null, frame: frame ?? null, at: new Date(this.now()).toISOString() };
  }

  /** 写之前调用：被别的活会话或用户接管锁住就抛 LockedError，否则取得 / 续上写租约 */
  acquire(project: string): void {
    const t = this.now();
    const holder = lockHolder(this.projectsDir, project, this.id, t);
    if (holder) throw new LockedError(project, holder);
    const dir = projectStorageDir(this.projectsDir, project);
    mkdirSync(dir, { recursive: true });
    const exp = t + this.leaseMs;
    this.lockLeases.set(project, exp);
    atomicWriteJson(lockPath(this.projectsDir, project), this.lockRecord(exp, t));
  }

  /** 显式释放指定工程或全部持有的写锁（AI 完成一轮操作后调用） */
  release(project?: string): string[] {
    const targets = project ? (this.lockLeases.has(project) ? [project] : []) : [...this.lockLeases.keys()];
    const released: string[] = [];
    for (const p of targets) {
      this.lockLeases.delete(p);
      try {
        const cur = readLock(this.projectsDir, p);
        if (cur?.sessionId === this.id) rmSync(lockPath(this.projectsDir, p), { force: true });
        released.push(p);
      } catch { /* ignore */ }
    }
    return released;
  }

  /** 当前持有的有效锁里有没有这个工程（同时校验未过租约） */
  holds(project: string): boolean {
    const exp = this.lockLeases.get(project);
    if (exp === undefined) return false;
    return this.now() <= exp;
  }

  /** 列出当前仍然有效的持锁工程名 */
  heldProjects(): string[] {
    const t = this.now();
    return [...this.lockLeases.entries()].filter(([, exp]) => t <= exp).map(([p]) => p);
  }

  private lockRecord(expiresAtMs: number, nowMs = this.now()): LockRecord {
    return {
      sessionId: this.id,
      displayName: this.rec.displayName,
      pid: this.rec.pid,
      heartbeat: new Date(nowMs).toISOString(),
      expiresAt: new Date(expiresAtMs).toISOString(),
      lastTool: this.rec.lastTool ?? null,
    };
  }

  /** 写会话文件 + 维护有效写租约（过期的租约自动释放 .lock，绝不无限续期） */
  flush(): void {
    if (this.closed) return;
    try {
      mkdirSync(sessionsDir(this.projectsDir), { recursive: true });
      const t = this.now();
      this.rec.updatedAt = new Date(t).toISOString();
      atomicWriteJson(this.file, this.rec);
      for (const [p, exp] of [...this.lockLeases.entries()]) {
        const cur = readLock(this.projectsDir, p);
        if (!cur || cur.sessionId !== this.id) { this.lockLeases.delete(p); continue; }   // 已被接管或手动释放
        if (t > exp) {
          this.lockLeases.delete(p);
          try { rmSync(lockPath(this.projectsDir, p), { force: true }); } catch { /* ignore */ }
          continue;
        }
        atomicWriteJson(lockPath(this.projectsDir, p), this.lockRecord(exp, t));
      }
    } catch { /* 工作区不可写不影响 MCP 本身 */ }
  }

  start(): void {
    this.flush();
    this.timer = setInterval(() => this.flush(), HEARTBEAT_MS);
    this.timer.unref?.();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    rmSync(this.file, { force: true });
    this.release();
  }
}
