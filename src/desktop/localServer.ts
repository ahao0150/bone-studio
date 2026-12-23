/**
 * BoneStudio 桌面版内嵌本地服务（127.0.0.1 HTTP + SSE）：
 *   - 真实磁盘工作区管理（持久化 config.json / runtime.json，增删改查、重命名、复制、缩略图、fs.watch 实时同步）
 *   - 零依赖 AI-MCP 引擎状态、自检、客户端一键安装与 Skill 下载
 *   - 内置示例（/dbsamples）、工作区文件（/aiprojects）与生产前端静态托管（dist/）
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { spawn } from 'node:child_process';
import {
  realpathSync, copyFileSync, cpSync, createReadStream, existsSync, mkdirSync, readFileSync,
  readdirSync, renameSync, rmSync, statSync, watch, writeFileSync, type FSWatcher,
} from 'node:fs';
import { homedir } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { buildZip } from '../core/export/zip';
import { Player } from '../core/player';
import { animationBounds, renderPlayer } from '../core/render/softRaster';
import type { DbSkeletonData, DbTextureAtlasData } from '../core/types';
import { COLLAB_PREFIX, clearEditorState, listActiveLocks, listSessions, lockHolder, readEditorState, readLock } from '../mcp/session';
import { createCollabBridge } from '../mcp/collabBridge';
import { saveToWorkspace, type ManifestEntry } from '../mcp/workspace';
import { decodePng, encodePng } from '../tools/png';
import { defaultDbprojSearchRoots, resolveDbprojLibraryFiles, type ResolveDbprojLibraryRequest } from '../../tools/dbprojLibrary';
import { APP_VERSION, GITHUB_LATEST_RELEASE_API, GITHUB_RELEASES_URL, parseGitHubRelease } from '../core/appVersion';
import {
  pushRecentToList, removeRecentFromList, sanitizeRecentsList, type RecentEntry, type RecentInput,
} from '../core/project/settings';
import { readExternalProjectFromDisk, writeDbprojPackageToDisk } from './dbprojDisk';
import { installMcpForClient, resolveMcpRuntime, runMcpSelfCheck, type McpClientId, type McpSelfCheckResult } from './mcpInstaller';
import { createAgentRouter } from '../agent/httpRoutes';
import { rejectCrossSiteRequest } from './requestGuard';

export interface DesktopServerOptions {
  distDir: string;
  samplesDir: string | null;
  mcpServerPath: string;
  skillPath: string;
  userDataDir: string;
  execPath: string;
  isPackaged: boolean;
  appRoot: string;
  onReveal?: (target: string) => Promise<string> | void;
}

export interface DesktopServerHandle {
  port: number;
  url: string;
  getWorkspaceDir: () => string;
  close: () => Promise<void>;
}

interface DesktopConfig {
  workspaceDir: string;
  recentWorkspaces: string[];
  recentProjects: RecentEntry[];
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.atlas': 'text/plain; charset=utf-8',
  '.dbbin': 'application/octet-stream',
  '.dbproj': 'application/octet-stream',
};

function inside(root: string, target: string): boolean {
  const base = resolve(root);
  const abs = resolve(target);
  const prefix = base.endsWith(sep) ? base : base + sep;
  return abs === base || abs.toLowerCase().startsWith(prefix.toLowerCase());
}


/** 目标文件真实路径（解析符号链接后）必须仍在 root 内 */
function realInside(root: string, target: string): boolean {
  try {
    return inside(realpathSync(root), realpathSync(target));
  } catch {
    return false;
  }
}

function cleanProjectName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.trim();
  if (!name || name.length > 120 || /[. ]$/.test(name)) return null;
  const safe = name.replace(/[^\w.-]+/g, '_').replace(/^\.+/, '');
  return safe === name ? name : null;
}

function readBody(req: IncomingMessage, limit = 16 * 1024): Promise<string> {
  return new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > limit) { tooLarge = true; return; }
      chunks.push(buf);
    });
    req.on('end', () => (tooLarge ? fail(new Error('body too large')) : done(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', fail);
  });
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

function emptyAtlas(name: string): DbTextureAtlasData {
  return { name, imagePath: `${name}_tex.png`, width: 4, height: 4, SubTexture: [] } as unknown as DbTextureAtlasData;
}

function decodeImage(raw: unknown): Uint8Array | null {
  if (raw === undefined || raw === null || raw === '') return encodePng({ width: 4, height: 4, rgba: new Uint8Array(64) });
  if (typeof raw !== 'string') return null;
  const bytes = Buffer.from(raw.replace(/^data:[^,]*,/, ''), 'base64');
  if (bytes.length < 8 || bytes[0] !== 0x89 || bytes.toString('latin1', 1, 4) !== 'PNG') return null;
  return bytes;
}

function readManifestEntries(dir: string): ManifestEntry[] {
  const file = join(dir, 'manifest.json');
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as { samples?: ManifestEntry[] };
    return Array.isArray(parsed.samples) ? parsed.samples : [];
  } catch {
    return [];
  }
}

function writeManifestEntries(dir: string, entries: ManifestEntry[]): void {
  const file = join(dir, 'manifest.json');
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ samples: entries }, null, 2) + '\n', 'utf8');
  renameSync(tmp, file);
}

/** 扫描工作区：合并 manifest.json 与磁盘上含 *_ske.json 的目录 */
function scanWorkspaceEntries(dir: string): ManifestEntry[] {
  const listed = readManifestEntries(dir);
  const byName = new Map<string, ManifestEntry>();
  for (const item of listed) {
    if (!item?.name) continue;
    if (existsSync(join(dir, item.skeleton))) byName.set(item.name, item);
  }
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || byName.has(entry.name)) continue;
      const sub = join(dir, entry.name);
      const files = readdirSync(sub);
      const ske = files.find((f) => f.endsWith('_ske.json') || f.endsWith('.dbbin'));
      const tex = files.find((f) => f.endsWith('_tex.json'));
      const img = files.find((f) => f.endsWith('_tex.png'));
      if (ske && tex && img) {
        byName.set(entry.name, {
          name: entry.name,
          skeleton: `${entry.name}/${ske}`,
          texture: `${entry.name}/${tex}`,
          image: `${entry.name}/${img}`,
          rev: Math.round(statSync(join(sub, ske)).mtimeMs),
          source: 'ui',
        });
      }
    }
  } catch { /* ignore */ }
  return [...byName.values()];
}

function ensureWorkspaceScaffold(dir: string): void {
  mkdirSync(join(dir, '.sessions'), { recursive: true });
  mkdirSync(join(dir, '.collab'), { recursive: true });
  const manifestFile = join(dir, 'manifest.json');
  if (!existsSync(manifestFile)) writeManifestEntries(dir, []);
}

function openWithOs(target: string): void {
  const [cmd, args]: [string, string[]] = process.platform === 'win32'
    ? ['explorer.exe', [target]]
    : process.platform === 'darwin'
      ? ['open', [target]]
      : ['xdg-open', [target]];
  const child = spawn(cmd, args, { detached: true, windowsHide: true, stdio: 'ignore' });
  child.on('error', () => { /* ignore */ });
  child.unref();
}

function serveStaticFile(res: ServerResponse, rootDir: string, reqPath: string, noStore: boolean, fallbackHtml?: string): boolean {
  const cleanPath = decodeURIComponent(reqPath.split('?')[0]);
  if (/(^|[\\/])\./.test(cleanPath)) return false;
  const rel = normalize(cleanPath).replace(/^([/\\])+/, '');
  let target = resolve(join(rootDir, rel || 'index.html'));
  if (!inside(rootDir, target) || !existsSync(target) || statSync(target).isDirectory() || !realInside(rootDir, target)) {
    if (!fallbackHtml || !existsSync(fallbackHtml)) return false;
    target = fallbackHtml;
  }
  const ext = extname(target).toLowerCase();
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME[ext] ?? 'application/octet-stream');
  if (noStore) res.setHeader('Cache-Control', 'no-store');
  createReadStream(target).pipe(res);
  return true;
}

function listenOnPreferredPorts(server: Server, ports: number[]): Promise<number> {
  return new Promise((done, fail) => {
    let idx = 0;
    const tryNext = () => {
      if (idx >= ports.length) { fail(new Error('无法绑定本地端口')); return; }
      const port = ports[idx++];
      const onError = (err: NodeJS.ErrnoException) => {
        server.off('listening', onListening);
        if (err.code === 'EADDRINUSE' || err.code === 'EACCES') tryNext();
        else fail(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address();
        done(typeof addr === 'object' && addr ? addr.port : port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    };
    tryNext();
  });
}

export async function startDesktopServer(options: DesktopServerOptions): Promise<DesktopServerHandle> {
  mkdirSync(options.userDataDir, { recursive: true });
  const configFile = join(options.userDataDir, 'config.json');
  const runtimeFile = join(options.userDataDir, 'runtime.json');
  const defaultWorkspace = process.env.BONESTUDIO_PROJECTS?.trim()
    ? resolve(process.env.BONESTUDIO_PROJECTS.trim())
    : join(homedir(), 'Documents', 'BoneStudioProjects');

  const loadConfig = (): DesktopConfig => {
    try {
      if (existsSync(configFile)) {
        const parsed = JSON.parse(readFileSync(configFile, 'utf8')) as Partial<DesktopConfig>;
        const ws = typeof parsed.workspaceDir === 'string' && parsed.workspaceDir.trim()
          ? resolve(parsed.workspaceDir.trim())
          : defaultWorkspace;
        const recents = Array.isArray(parsed.recentWorkspaces)
          ? parsed.recentWorkspaces.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          : [ws];
        const recentProjects = sanitizeRecentsList(parsed.recentProjects);
        return {
          workspaceDir: ws,
          recentWorkspaces: recents.includes(ws) ? recents : [ws, ...recents].slice(0, 8),
          recentProjects,
        };
      }
    } catch { /* fallback */ }
    return { workspaceDir: defaultWorkspace, recentWorkspaces: [defaultWorkspace], recentProjects: [] };
  };

  let config = loadConfig();
  if (process.env.BONESTUDIO_PROJECTS?.trim()) {
    config = {
      ...config,
      workspaceDir: defaultWorkspace,
      recentWorkspaces: [defaultWorkspace, ...config.recentWorkspaces.filter((p) => p !== defaultWorkspace)].slice(0, 8),
    };
  }
  let workspaceDir = config.workspaceDir;
  ensureWorkspaceScaffold(workspaceDir);
  process.env.BONESTUDIO_PROJECTS = workspaceDir;

  const saveConfig = () => {
    writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n', 'utf8');
  };
  saveConfig();

  const clients = new Set<ServerResponse>();
  const thumbCache = new Map<string, { key: number; png: Buffer }>();
  let mcpCache: { dir: string; result: McpSelfCheckResult } | null = null;
  let watchers: FSWatcher[] = [];
  let serverPort = 0;

  const writeRuntime = () => {
    try {
      writeFileSync(runtimeFile, JSON.stringify({
        port: serverPort,
        workspaceDir,
        pid: process.pid,
        updatedAt: new Date().toISOString(),
      }, null, 2) + '\n', 'utf8');
    } catch { /* ignore */ }
  };

  const broadcast = (event: string, data: unknown) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) {
      try { c.write(msg); } catch { /* closing */ }
    }
  };

  const aggregateState = (now = Date.now()) => {
    const sessions = listSessions(workspaceDir, now);
    const locks = listActiveLocks(workspaceDir, now);
    const editor = readEditorState(workspaceDir, now);
    const entries = scanWorkspaceEntries(workspaceDir);
    const projects = entries.filter((m) => {
      if (m.source !== 'ui') return true;
      return Boolean(locks[m.name]) || sessions.some((s) => s.project === m.name);
    }).map((m) => {
      const lock = readLock(workspaceDir, m.name);
      const holder = lock ? lockHolder(workspaceDir, m.name, '', now) : null;
      const skePath = join(workspaceDir, m.skeleton);
      const mtime = existsSync(skePath) ? statSync(skePath).mtimeMs : 0;
      return {
        name: m.name,
        rev: m.rev ?? mtime,
        lockedBy: holder ? { sessionId: holder.sessionId, displayName: holder.displayName ?? holder.sessionId, lastTool: holder.lastTool ?? null, expiresAt: holder.expiresAt ?? null } : null,
        thumb: `/api/thumb/${encodeURIComponent(m.name)}.png?v=${Math.round(mtime)}`,
        sessions: sessions.filter((s) => s.project === m.name).map((s) => s.id),
      };
    });
    const counts = { active: 0, idle: 0, stale: 0 };
    for (const s of sessions) counts[s.status]++;
    return { now: new Date(now).toISOString(), projectsDir: workspaceDir, counts, sessions, projects, locks, editor };
  };

  const collab = createCollabBridge({
    getProjectsDir: () => workspaceDir,
    broadcast,
    broadcastAgents: () => broadcast('agents', aggregateState()),
    getClientCount: () => clients.size,
  });

  const agentRouter = createAgentRouter({
    dataDir: join(options.userDataDir, 'agent-data'),
    resolver: {
      getMcpServerPath: () => options.mcpServerPath,
      getProjectsDir: () => workspaceDir,
      getAppRoot: () => options.appRoot,
      getExecPath: () => options.execPath,
      isPackaged: () => options.isPackaged,
    },
    getDefaultWorkspaceRoot: () => workspaceDir,
  });

  const workspaceProjectsPayload = (now = Date.now()) => {
    const entries = scanWorkspaceEntries(workspaceDir);
    const projects = entries.map((m) => {
      const lock = readLock(workspaceDir, m.name);
      const holder = lock ? lockHolder(workspaceDir, m.name, '', now) : null;
      const skePath = join(workspaceDir, m.skeleton);
      const mtime = existsSync(skePath) ? statSync(skePath).mtimeMs : 0;
      return {
        name: m.name,
        skeleton: m.skeleton,
        texture: m.texture,
        image: m.image,
        source: (m.source === 'ui' ? 'ui' : 'ai') as 'ui' | 'ai',
        mtime,
        rev: m.rev ?? mtime,
        thumb: `/api/thumb/${encodeURIComponent(m.name)}.png?v=${Math.round(mtime)}`,
        lockedBy: holder ? { sessionId: holder.sessionId, displayName: holder.displayName ?? holder.sessionId } : null,
        dir: join(workspaceDir, m.name),
      };
    }).sort((a, b) => b.mtime - a.mtime);
    return { workspaceDir, projects };
  };

  const renderThumb = (name: string): Buffer | null => {
    const entry = scanWorkspaceEntries(workspaceDir).find((m) => m.name === name);
    if (!entry) return null;
    const cover = join(workspaceDir, name, 'cover.png');
    if (existsSync(cover)) return readFileSync(cover);
    const ske = join(workspaceDir, entry.skeleton);
    if (!existsSync(ske)) return null;
    const key = statSync(ske).mtimeMs;
    const hit = thumbCache.get(`${workspaceDir}:${name}`);
    if (hit && hit.key === key) return hit.png;
    try {
      const tex = JSON.parse(readFileSync(join(workspaceDir, entry.texture), 'utf8'));
      const page = decodePng(readFileSync(join(workspaceDir, entry.image)));
      const p = new Player(JSON.parse(readFileSync(ske, 'utf8')), tex);
      p.playing = false;
      p.setupPose = true;
      p.seek(0);
      const img = renderPlayer(p, [page], {
        width: 240,
        height: 150,
        bounds: animationBounds(p, [0]),
        padding: 8,
        background: [18, 21, 30, 255],
      });
      const png = encodePng(img);
      thumbCache.set(`${workspaceDir}:${name}`, { key, png });
      return png;
    } catch {
      return null;
    }
  };

  let clearWatcherTimers = () => { /* noop */ };

  const resetWatchers = () => {
    clearWatcherTimers();
    for (const w of watchers) { try { w.close(); } catch { /* ignore */ } }
    watchers = [];
    let agentsTimer: ReturnType<typeof setTimeout> | null = null;
    const projTimers = new Map<string, ReturnType<typeof setTimeout>>();
    clearWatcherTimers = () => {
      if (agentsTimer) { clearTimeout(agentsTimer); agentsTimer = null; }
      for (const t of projTimers.values()) clearTimeout(t);
      projTimers.clear();
    };

    const scheduleAgents = () => {
      if (agentsTimer) clearTimeout(agentsTimer);
      agentsTimer = setTimeout(() => { agentsTimer = null; broadcast('agents', aggregateState()); }, 150);
    };

    const onChange = (rel: string | null) => {
      if (!rel) return;
      const norm = rel.replace(/\\/g, '/');
      if (norm.endsWith('.tmp') || norm === '.sessions/editor.json') return;
      const parts = norm.split('/');
      const head = parts[0];
      if (head === '.sessions' || parts[1] === '.lock') {
        scheduleAgents();
        return;
      }
      if (head === '.collab') {
        const mirrorId = parts[1];
        const file = parts[2];
        if (!mirrorId || !file) return;
        if (file === '.lock') { scheduleAgents(); return; }
        if (!/\.(json|png)$/.test(file)) return;
        const collabKey = `${COLLAB_PREFIX}${mirrorId}`;
        const prev = projTimers.get(collabKey);
        if (prev) clearTimeout(prev);
        projTimers.set(collabKey, setTimeout(() => {
          projTimers.delete(collabKey);
          const ske = join(workspaceDir, '.collab', mirrorId, `${mirrorId}_ske.json`);
          broadcast('project', {
            name: collabKey,
            isCollab: true,
            rev: Date.now(),
            mtime: existsSync(ske) ? statSync(ske).mtimeMs : null,
            at: Date.now(),
          });
          broadcast('agents', aggregateState());
        }, 150));
        return;
      }
      if (head === 'manifest.json' || parts.length < 2 || !/\.(json|png|dbbin)$/.test(norm) || parts[1] === 'cover.png') return;
      const prev = projTimers.get(head);
      if (prev) clearTimeout(prev);
      projTimers.set(head, setTimeout(() => {
        projTimers.delete(head);
        const entry = scanWorkspaceEntries(workspaceDir).find((m) => m.name === head);
        const ske = entry ? join(workspaceDir, entry.skeleton) : null;
        broadcast('project', { name: head, rev: entry?.rev ?? null, mtime: ske && existsSync(ske) ? statSync(ske).mtimeMs : null, at: Date.now() });
        broadcast('agents', aggregateState());
      }, 150));
    };

    try {
      watchers.push(watch(workspaceDir, { recursive: true }, (_e, f) => onChange(f ? String(f) : null)));
    } catch {
      const add = (sub: string) => {
        try {
          watchers.push(watch(join(workspaceDir, sub), (_e, f) => onChange(f ? (sub ? `${sub}${sep}${f}` : String(f)) : null)));
        } catch { /* ignore */ }
      };
      add('');
      add('.sessions');
      add('.collab');
      for (const n of readdirSync(workspaceDir)) {
        if (!n.startsWith('.') && statSync(join(workspaceDir, n)).isDirectory()) add(n);
      }
    }
  };

  resetWatchers();

  let lastSig = '';
  const lastRevs = new Map<string, number>();
  const tick = setInterval(() => {
    try {
      const a = aggregateState();
      const lockSig = Object.entries(a.locks).sort(([x], [y]) => x.localeCompare(y)).map(([k, v]) => `${k}:${v.sessionId}:${v.lastTool ?? ''}`).join(',');
      const sig = a.sessions.map((s) => `${s.id}:${s.status}`).join(',') + '|' + lockSig;
      if (sig !== lastSig) { lastSig = sig; broadcast('agents', a); }
      for (const p of a.projects) {
        const rev = Number(p.rev ?? 0);
        const prev = lastRevs.get(p.name);
        if (prev !== undefined && prev !== rev) {
          broadcast('project', { name: p.name, rev, at: Date.now() });
        }
        lastRevs.set(p.name, rev);
      }
      const cDir = join(workspaceDir, '.collab');
      if (existsSync(cDir)) {
        for (const entry of readdirSync(cDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const ske = join(cDir, entry.name, `${entry.name}_ske.json`);
          if (!existsSync(ske)) continue;
          const key = `${COLLAB_PREFIX}${entry.name}`;
          const mtime = Math.round(statSync(ske).mtimeMs);
          const prev = lastRevs.get(key);
          if (prev !== undefined && prev !== mtime) {
            broadcast('project', { name: key, isCollab: true, rev: mtime, mtime, at: Date.now() });
          }
          lastRevs.set(key, mtime);
        }
      }
      for (const c of clients) c.write(': ping\n\n');
    } catch { /* next tick */ }
  }, 1500);

  const mcpOpts = () => ({
    isPackaged: options.isPackaged,
    execPath: options.execPath,
    mcpServerPath: options.mcpServerPath,
    skillPath: options.skillPath,
    projectsDir: workspaceDir,
    cwd: options.appRoot,
  });

  const switchWorkspace = (nextRaw: string) => {
    const nextDir = resolve(nextRaw.trim());
    ensureWorkspaceScaffold(nextDir);
    workspaceDir = nextDir;
    process.env.BONESTUDIO_PROJECTS = workspaceDir;
    config = {
      ...config,
      workspaceDir,
      recentWorkspaces: [workspaceDir, ...config.recentWorkspaces.filter((p) => p !== workspaceDir)].slice(0, 8),
    };
    saveConfig();
    writeRuntime();
    thumbCache.clear();
    mcpCache = null;
    resetWatchers();
    const info = { workspaceDir, recentWorkspaces: config.recentWorkspaces, projectCount: scanWorkspaceEntries(workspaceDir).length, isDesktop: true };
    broadcast('workspace', info);
    broadcast('agents', aggregateState());
    return info;
  };

  const server = createServer(async (req, res) => {
    const rawUrl = req.url ?? '/';
    const urlPath = rawUrl.split('?')[0];
    const method = req.method ?? 'GET';

    // 跨站网页 / DNS rebinding 不得调用本机接口（见 requestGuard.ts）
    if (rejectCrossSiteRequest(req, res)) return;

    try {
      // ---- 工作区信息与切换 ----
      if (urlPath === '/api/workspace' && method === 'GET') {
        sendJson(res, 200, {
          workspaceDir,
          recentWorkspaces: config.recentWorkspaces,
          projectCount: scanWorkspaceEntries(workspaceDir).length,
          isDesktop: true,
        });
        return;
      }
      if (urlPath === '/api/workspace' && method === 'POST') {
        const body = JSON.parse(await readBody(req)) as { dir?: unknown };
        if (typeof body.dir !== 'string' || !body.dir.trim()) {
          sendJson(res, 400, { error: 'invalid workspace dir' });
          return;
        }
        sendJson(res, 200, switchWorkspace(body.dir));
        return;
      }
      if (urlPath === '/api/workspace/projects' && method === 'GET') {
        sendJson(res, 200, workspaceProjectsPayload());
        return;
      }

      // ---- 项目保存 / 删除 / 重命名 / 复制 ----
      if (urlPath === '/api/projects/save' && method === 'POST') {
        const raw = await readBody(req, 64 * 1024 * 1024);
        const body = JSON.parse(raw) as { name?: unknown; skeleton?: unknown; texture?: unknown; image?: unknown; overwrite?: unknown };
        const name = cleanProjectName(body.name);
        if (!name) { sendJson(res, 400, { error: 'invalid project name' }); return; }
        if (!body.skeleton || typeof body.skeleton !== 'object') { sendJson(res, 400, { error: 'missing skeleton' }); return; }
        const dir = join(workspaceDir, name);
        if (dir === workspaceDir || !inside(workspaceDir, dir)) { sendJson(res, 400, { error: 'invalid project name' }); return; }
        const holder = lockHolder(workspaceDir, name, '');
        if (holder) { sendJson(res, 409, { error: 'locked', holder: { displayName: holder.displayName ?? holder.sessionId, sessionId: holder.sessionId } }); return; }
        if (body.overwrite !== true && existsSync(dir)) { sendJson(res, 409, { error: 'exists', name }); return; }
        const png = decodeImage(body.image);
        if (!png) { sendJson(res, 400, { error: 'bad image' }); return; }
        const texture = body.texture && typeof body.texture === 'object' ? body.texture as DbTextureAtlasData : emptyAtlas(name);
        const entry = saveToWorkspace(name, body.skeleton as DbSkeletonData, texture, png, 'ui');
        sendJson(res, 200, { ok: true, ...entry });
        return;
      }

      if (urlPath === '/api/projects/delete' && method === 'POST') {
        const body = JSON.parse(await readBody(req)) as { name?: unknown };
        const name = cleanProjectName(body.name);
        if (!name) { sendJson(res, 400, { error: 'invalid project name' }); return; }
        const dir = join(workspaceDir, name);
        if (dir === workspaceDir || !inside(workspaceDir, dir)) { sendJson(res, 400, { error: 'invalid project name' }); return; }
        if (!existsSync(dir) || !statSync(dir).isDirectory()) { sendJson(res, 404, { error: 'project not found' }); return; }
        const holder = lockHolder(workspaceDir, name, '');
        if (holder) { sendJson(res, 409, { error: 'project is locked by an agent', holder: { displayName: holder.displayName ?? holder.sessionId } }); return; }
        const remaining = readManifestEntries(workspaceDir).filter((e) => e.name !== name);
        writeManifestEntries(workspaceDir, remaining);
        rmSync(dir, { recursive: true, force: true });
        sendJson(res, 200, { ok: true, name });
        return;
      }

      if (urlPath === '/api/projects/rename' && method === 'POST') {
        const body = JSON.parse(await readBody(req)) as { from?: unknown; to?: unknown };
        const from = cleanProjectName(body.from);
        const to = cleanProjectName(body.to);
        if (!from || !to) { sendJson(res, 400, { error: 'invalid project name' }); return; }
        if (from === to) { sendJson(res, 200, { ok: true, from, to }); return; }
        const fromDir = join(workspaceDir, from);
        const toDir = join(workspaceDir, to);
        if (!existsSync(fromDir)) { sendJson(res, 404, { error: 'project not found' }); return; }
        if (existsSync(toDir)) { sendJson(res, 409, { error: 'exists', name: to }); return; }
        const holder = lockHolder(workspaceDir, from, '');
        if (holder) { sendJson(res, 409, { error: 'locked', holder: { displayName: holder.displayName ?? holder.sessionId } }); return; }
        renameSync(fromDir, toDir);
        const oldSke = join(toDir, `${from}_ske.json`);
        const oldTex = join(toDir, `${from}_tex.json`);
        const oldPng = join(toDir, `${from}_tex.png`);
        if (existsSync(oldSke)) renameSync(oldSke, join(toDir, `${to}_ske.json`));
        if (existsSync(oldPng)) renameSync(oldPng, join(toDir, `${to}_tex.png`));
        if (existsSync(oldTex)) {
          const newTex = join(toDir, `${to}_tex.json`);
          renameSync(oldTex, newTex);
          try {
            const texDoc = JSON.parse(readFileSync(newTex, 'utf8')) as Record<string, unknown>;
            texDoc.imagePath = `${to}_tex.png`;
            writeFileSync(newTex, JSON.stringify(texDoc, null, 1), 'utf8');
          } catch { /* ignore */ }
        }
        const manifest = readManifestEntries(workspaceDir);
        const prev = manifest.find((e) => e.name === from);
        const nextEntry: ManifestEntry = {
          name: to,
          skeleton: `${to}/${to}_ske.json`,
          texture: `${to}/${to}_tex.json`,
          image: `${to}/${to}_tex.png`,
          rev: Date.now(),
          source: prev?.source ?? 'ui',
        };
        writeManifestEntries(workspaceDir, [...manifest.filter((e) => e.name !== from && e.name !== to), nextEntry]);
        sendJson(res, 200, { ok: true, from, to, entry: nextEntry });
        return;
      }

      if (urlPath === '/api/projects/duplicate' && method === 'POST') {
        const body = JSON.parse(await readBody(req)) as { from?: unknown; to?: unknown };
        const from = cleanProjectName(body.from);
        const to = cleanProjectName(body.to);
        if (!from || !to) { sendJson(res, 400, { error: 'invalid project name' }); return; }
        const fromDir = join(workspaceDir, from);
        const toDir = join(workspaceDir, to);
        if (!existsSync(fromDir)) { sendJson(res, 404, { error: 'project not found' }); return; }
        if (existsSync(toDir)) { sendJson(res, 409, { error: 'exists', name: to }); return; }
        cpSync(fromDir, toDir, { recursive: true });
        rmSync(join(toDir, '.lock'), { force: true });
        const oldSke = join(toDir, `${from}_ske.json`);
        const oldTex = join(toDir, `${from}_tex.json`);
        const oldPng = join(toDir, `${from}_tex.png`);
        if (existsSync(oldSke)) renameSync(oldSke, join(toDir, `${to}_ske.json`));
        if (existsSync(oldPng)) renameSync(oldPng, join(toDir, `${to}_tex.png`));
        if (existsSync(oldTex)) {
          const newTex = join(toDir, `${to}_tex.json`);
          renameSync(oldTex, newTex);
          try {
            const texDoc = JSON.parse(readFileSync(newTex, 'utf8')) as Record<string, unknown>;
            texDoc.imagePath = `${to}_tex.png`;
            writeFileSync(newTex, JSON.stringify(texDoc, null, 1), 'utf8');
          } catch { /* ignore */ }
        }
        const manifest = readManifestEntries(workspaceDir);
        const nextEntry: ManifestEntry = {
          name: to,
          skeleton: `${to}/${to}_ske.json`,
          texture: `${to}/${to}_tex.json`,
          image: `${to}/${to}_tex.png`,
          rev: Date.now(),
          source: 'ui',
        };
        writeManifestEntries(workspaceDir, [...manifest.filter((e) => e.name !== to), nextEntry]);
        sendJson(res, 200, { ok: true, from, to, entry: nextEntry });
        return;
      }

      if (urlPath === '/api/reveal' && method === 'POST') {
        const body = JSON.parse(await readBody(req)) as { source?: unknown; dir?: unknown; absPath?: unknown };
        if (typeof body.absPath === 'string' && body.absPath.trim()) {
          const absTarget = resolve(body.absPath.trim());
          if (!existsSync(absTarget)) { sendJson(res, 404, { error: 'path not found' }); return; }
          if (options.onReveal) await options.onReveal(absTarget);
          else openWithOs(absTarget);
          res.statusCode = 204;
          res.end();
          return;
        }
        const source = body.source === 'ai' ? 'ai' : 'sample';
        const root = source === 'ai' ? workspaceDir : options.samplesDir;
        if (!root) { sendJson(res, 404, { error: 'samples dir not configured' }); return; }
        const rootAbs = resolve(root);
        const clean = typeof body.dir === 'string' ? body.dir.replace(/\\/g, '/').replace(/^\/+/, '') : '';
        if (clean.split('/').some((p) => p === '..')) { sendJson(res, 400, { error: 'bad dir' }); return; }
        const target = resolve(join(rootAbs, clean));
        if (!inside(rootAbs, target) || !existsSync(target) || !statSync(target).isDirectory()) {
          sendJson(res, 404, { error: 'dir not found' });
          return;
        }
        if (options.onReveal) await options.onReveal(target);
        else openWithOs(target);
        res.statusCode = 204;
        res.end();
        return;
      }

      if (urlPath === '/api/recents' && method === 'GET') {
        sendJson(res, 200, { recents: config.recentProjects });
        return;
      }
      if (urlPath === '/api/recents' && method === 'POST') {
        const body = JSON.parse(await readBody(req)) as RecentInput;
        config = {
          ...config,
          recentProjects: pushRecentToList(config.recentProjects, body),
        };
        saveConfig();
        sendJson(res, 200, { recents: config.recentProjects });
        return;
      }
      if (urlPath === '/api/recents' && method === 'DELETE') {
        const body = JSON.parse(await readBody(req).catch(() => '{}')) as {
          clearAll?: unknown;
          kind?: RecentEntry['kind'];
          name?: string;
          filePath?: string;
        };
        const nextRecents = body.clearAll
          ? []
          : (body.kind && body.name
            ? removeRecentFromList(config.recentProjects, { kind: body.kind, name: body.name, filePath: body.filePath })
            : config.recentProjects);
        config = { ...config, recentProjects: nextRecents };
        saveConfig();
        sendJson(res, 200, { recents: config.recentProjects });
        return;
      }

      if (urlPath === '/api/dbproj/save' && method === 'POST') {
        const raw = await readBody(req, 64 * 1024 * 1024);
        const body = JSON.parse(raw) as {
          targetPath?: unknown;
          project?: unknown;
          texture?: unknown;
          image?: unknown;
        };
        if (typeof body.targetPath !== 'string' || !body.targetPath.trim()) {
          sendJson(res, 400, { error: 'missing targetPath' });
          return;
        }
        if (!body.project || typeof body.project !== 'object') {
          sendJson(res, 400, { error: 'missing project' });
          return;
        }
        let imagePng: Uint8Array | null = null;
        if (typeof body.image === 'string' && body.image.trim()) {
          const decoded = decodeImage(body.image);
          if (!decoded) { sendJson(res, 400, { error: 'bad image' }); return; }
          imagePng = decoded;
        }
        const texture = body.texture && typeof body.texture === 'object' ? (body.texture as DbTextureAtlasData) : null;
        const result = writeDbprojPackageToDisk({
          targetPath: body.targetPath,
          project: body.project as Record<string, unknown>,
          texture,
          imagePng,
        });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (urlPath === '/api/external/read' && method === 'POST') {
        const body = JSON.parse(await readBody(req, 1024 * 1024)) as { paths?: unknown; dirPath?: unknown };
        const result = readExternalProjectFromDisk({
          paths: Array.isArray(body.paths) ? body.paths.filter((x): x is string => typeof x === 'string') : undefined,
          dirPath: typeof body.dirPath === 'string' ? body.dirPath : undefined,
        });
        if (!result.ok) {
          sendJson(res, result.reason === 'not_found' ? 404 : 400, result);
          return;
        }
        sendJson(res, 200, result);
        return;
      }

      if (urlPath === '/api/dbproj/resolve-library' && method === 'POST') {
        const body = JSON.parse(await readBody(req, 16 * 1024)) as ResolveDbprojLibraryRequest;
        const roots = defaultDbprojSearchRoots(process.env, [options.samplesDir, workspaceDir]);
        sendJson(res, 200, resolveDbprojLibraryFiles(body, roots));
        return;
      }

      // ---- 编辑器 ↔ MCP 双向协作桥接 ----
      if (await collab.handleRequest(req, res, urlPath)) {
        return;
      }

      // ---- 内置 AI Agent 路由 ----
      if (await agentRouter.handleRequest(req, res, urlPath)) {
        return;
      }

      // ---- 实时监控 & 缩略图 ----
      if (urlPath === '/api/agents' && method === 'GET') {
        sendJson(res, 200, aggregateState());
        return;
      }
      if (urlPath === '/api/live' && method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write(`retry: 2000\nevent: agents\ndata: ${JSON.stringify(aggregateState())}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      const thumbMatch = /^\/api\/thumb\/(.+)\.png$/.exec(urlPath);
      if (thumbMatch && method === 'GET') {
        const png = renderThumb(decodeURIComponent(thumbMatch[1]));
        if (!png) { res.statusCode = 404; res.end(); return; }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'no-store');
        res.end(png);
        return;
      }

      // ---- AI-MCP 管理与一键安装 ----
      if (urlPath === '/api/mcp/info' && method === 'GET') {
        const opts = mcpOpts();
        const built = existsSync(options.mcpServerPath);
        if (!mcpCache || mcpCache.dir !== workspaceDir) {
          mcpCache = { dir: workspaceDir, result: await runMcpSelfCheck(opts) };
        }
        const spec = resolveMcpRuntime(opts);
        const count = scanWorkspaceEntries(workspaceDir).length;
        sendJson(res, 200, {
          mode: 'desktop',
          repoRoot: options.appRoot,
          serverPath: options.mcpServerPath,
          execPath: options.execPath,
          runAsNode: spec.zeroDep,
          runtimeCommand: spec.command,
          runtimeArgs: spec.args,
          runtimeKind: spec.runtimeKind,
          runtimeNodeVersion: spec.nodeVersion ?? null,
          runtimeSpec: spec,
          built,
          buildState: built ? 'ok' : 'missing',
          builtAt: built ? statSync(options.mcpServerPath).mtime.toISOString() : null,
          buildHint: built ? null : '缺少内置 MCP Server，请重新打包应用',
          projectsDir: workspaceDir,
          projectsSource: 'desktop',
          projectCount: count,
          projectsHint: count === 0 ? '工作区暂无工程：可直接新建或用 AI / MCP 工具创建' : null,
          platform: process.platform,
          node: process.version,
          skillAvailable: existsSync(options.skillPath),
          tools: mcpCache.result.tools,
          toolsError: mcpCache.result.error,
          lastCheckLatencyMs: mcpCache.result.latencyMs,
        });
        return;
      }

      if (urlPath === '/api/mcp/self-check' && method === 'POST') {
        const result = await runMcpSelfCheck(mcpOpts());
        mcpCache = { dir: workspaceDir, result };
        sendJson(res, result.ok ? 200 : 500, result);
        return;
      }

      if (urlPath === '/api/mcp/install' && method === 'POST') {
        const body = JSON.parse(await readBody(req)) as { client?: unknown };
        if (body.client !== 'cursor' && body.client !== 'claude' && body.client !== 'codex') {
          sendJson(res, 400, { error: 'client must be cursor | claude | codex' });
          return;
        }
        const result = await installMcpForClient(body.client as McpClientId, mcpOpts());
        if (result.selfCheck.ok) mcpCache = { dir: workspaceDir, result: result.selfCheck };
        sendJson(res, result.ok ? 200 : 500, result);
        return;
      }

      if (urlPath === '/api/mcp/skill.md' && method === 'GET') {
        if (!existsSync(options.skillPath)) { res.statusCode = 404; res.end('SKILL.md missing'); return; }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="SKILL.md"');
        res.end(readFileSync(options.skillPath));
        return;
      }

      if (urlPath === '/api/mcp/skill.zip' && method === 'GET') {
        if (!existsSync(options.skillPath)) { res.statusCode = 404; res.end('SKILL.md missing'); return; }
        const zip = buildZip([{ name: 'bonestudio-mcp/SKILL.md', data: readFileSync(options.skillPath) }]);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', 'attachment; filename="bonestudio-mcp.zip"');
        res.end(Buffer.from(zip));
        return;
      }

      if (urlPath === '/api/update/check' && method === 'GET') {
        try {
          const ghRes = await fetch(GITHUB_LATEST_RELEASE_API, {
            headers: {
              'User-Agent': `BoneStudio/${APP_VERSION}`,
              Accept: 'application/vnd.github+json',
            },
            signal: AbortSignal.timeout(10000),
          });
          if (ghRes.status === 404) {
            sendJson(res, 200, {
              status: 'no-release',
              currentVersion: APP_VERSION,
              latestVersion: null,
              hasUpdate: false,
              releaseUrl: GITHUB_RELEASES_URL,
              message: 'GitHub Releases 尚未发布正式版本',
            });
            return;
          }
          if (!ghRes.ok) {
            sendJson(res, 200, {
              status: 'error',
              currentVersion: APP_VERSION,
              latestVersion: null,
              hasUpdate: false,
              releaseUrl: GITHUB_RELEASES_URL,
              error: `GitHub API 返回 HTTP ${ghRes.status}`,
            });
            return;
          }
          sendJson(res, 200, parseGitHubRelease(await ghRes.json(), APP_VERSION));
        } catch (err) {
          sendJson(res, 200, {
            status: 'error',
            currentVersion: APP_VERSION,
            latestVersion: null,
            hasUpdate: false,
            releaseUrl: GITHUB_RELEASES_URL,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      // ---- 静态目录：工作区 & 内置示例 & 前端产物 ----
      if (urlPath.startsWith('/aiprojects/')) {
        const rel = urlPath.slice('/aiprojects/'.length);
        if (rel === 'manifest.json') {
          sendJson(res, 200, { samples: scanWorkspaceEntries(workspaceDir) });
          return;
        }
        if (!serveStaticFile(res, workspaceDir, rel, true)) { res.statusCode = 404; res.end('Not found'); }
        return;
      }

      if (urlPath.startsWith('/dbsamples/')) {
        if (!options.samplesDir || !existsSync(options.samplesDir)) {
          if (urlPath === '/dbsamples/manifest.json') { sendJson(res, 200, { samples: [] }); return; }
          res.statusCode = 404; res.end('No samples'); return;
        }
        const rel = urlPath.slice('/dbsamples/'.length);
        if (!serveStaticFile(res, options.samplesDir, rel, false)) { res.statusCode = 404; res.end('Not found'); }
        return;
      }

      if (!serveStaticFile(res, options.distDir, urlPath, false, join(options.distDir, 'index.html'))) {
        res.statusCode = 404;
        res.end('Not found');
      }
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  serverPort = await listenOnPreferredPorts(server, [5178, 5179, 5180, 5181, 0]);
  writeRuntime();

  return {
    port: serverPort,
    url: `http://127.0.0.1:${serverPort}`,
    getWorkspaceDir: () => workspaceDir,
    close: async () => {
      clearInterval(tick);
      clearWatcherTimers();
      collab.dispose();
      await agentRouter.dispose();
      for (const w of watchers) { try { w.close(); } catch { /* ignore */ } }
      watchers = [];
      for (const c of clients) { try { c.end(); } catch { /* ignore */ } }
      clients.clear();
      try { clearEditorState(workspaceDir); } catch { /* ignore */ }
      try { rmSync(runtimeFile, { force: true }); } catch { /* ignore */ }
      await new Promise<void>((resolveClose) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolveClose();
        };
        const timer = setTimeout(finish, 1500);
        timer.unref?.();
        server.close(finish);
        server.closeIdleConnections?.();
        server.closeAllConnections?.();
      });
    },
  };
}
