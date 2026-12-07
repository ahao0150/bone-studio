/**
 * 编辑器 ↔ 本地服务 ↔ MCP 双向协作桥接（Vite dev server 与 Electron 桌面本地服务共用）：
 *   - POST /api/editor/tabs          编辑器上报打开的 Tabs 清单与当前激活项
 *   - GET  /api/editor/tabs          查询当前活跃的编辑器 Tabs 状态
 *   - POST /api/editor/sync-request  MCP 请求编辑器把指定 Tab 的内存态刷盘（工作区或 .collab 镜像）
 *   - POST /api/editor/sync-reply    编辑器回传内存数据，由后端原子落盘并唤醒等待中的 MCP 请求
 *   - POST /api/editor/focus         MCP 通知编辑器在软件内打开/聚焦指定项目 Tab
 *   - POST /api/projects/unlock      用户在编辑器内点「接管编辑」：释放 AI 锁并进入短时保护窗
 *   - GET  /api/collab/<id>/<file>   读取协作镜像文件（.collab/<id>/*_ske.json / *_tex.json / *_tex.png）
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import type { DbTextureAtlasData } from '../core/types';
import { encodePng } from '../tools/png';
import {
  COLLAB_PREFIX,
  collabDir,
  collabMirrorId,
  isCollabKey,
  projectStorageDir,
  readEditorState,
  takeoverLock,
  writeEditorState,
  type EditorTabRecord,
} from './session';

const COLLAB_MIME: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

function inside(root: string, target: string): boolean {
  const base = resolve(root);
  const abs = resolve(target);
  const prefix = base.endsWith(sep) ? base : base + sep;
  return abs === base || abs.toLowerCase().startsWith(prefix.toLowerCase());
}

function cleanCollabKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 140) return null;
  if (isCollabKey(trimmed)) {
    const id = collabMirrorId(trimmed);
    return id ? `${COLLAB_PREFIX}${id}` : null;
  }
  if (/[. ]$/.test(trimmed)) return null;
  const safe = trimmed.replace(/[^\w.-]+/g, '_').replace(/^\.+/, '');
  return safe === trimmed ? trimmed : null;
}

function readBody(req: IncomingMessage, limit = 64 * 1024): Promise<string> {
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
  if (raw === undefined || raw === null || raw === '') {
    return encodePng({ width: 4, height: 4, rgba: new Uint8Array(64) });
  }
  if (typeof raw !== 'string') return null;
  const bytes = Buffer.from(raw.replace(/^data:[^,]*,/, ''), 'base64');
  if (bytes.length < 8 || bytes[0] !== 0x89 || bytes.toString('latin1', 1, 4) !== 'PNG') return null;
  return bytes;
}

/** 将编辑器回传的骨架/图集原子落盘到工作区或 .collab/<id> 镜像目录 */
function writeProjectPayload(
  projectsDir: string,
  collabKey: string,
  skeleton: unknown,
  texture: DbTextureAtlasData | null,
  png: Uint8Array,
): { dir: string; rev: number; isCollab: boolean } {
  const mirror = collabMirrorId(collabKey);
  const stem = mirror ?? collabKey;
  const dir = projectStorageDir(projectsDir, collabKey);
  mkdirSync(dir, { recursive: true });
  const texBase = texture ?? emptyAtlas(stem);
  const texOut = { ...texBase, imagePath: `${stem}_tex.png` };
  const writeAtomic = (file: string, content: string | Uint8Array) => {
    const tmp = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
    writeFileSync(tmp, content);
    try { renameSync(tmp, file); } catch (err) { rmSync(tmp, { force: true }); throw err; }
  };
  writeAtomic(join(dir, `${stem}_ske.json`), typeof skeleton === 'string' ? skeleton : JSON.stringify(skeleton));
  writeAtomic(join(dir, `${stem}_tex.json`), JSON.stringify(texOut, null, 1));
  writeAtomic(join(dir, `${stem}_tex.png`), png);

  const rev = Date.now();
  if (!mirror) {
    const manifestFile = join(projectsDir, 'manifest.json');
    let samples: Array<Record<string, unknown>> = [];
    if (existsSync(manifestFile)) {
      try {
        const parsed = JSON.parse(readFileSync(manifestFile, 'utf8').replace(/^\uFEFF/, '')) as { samples?: Array<Record<string, unknown>> };
        if (Array.isArray(parsed.samples)) samples = parsed.samples;
      } catch { /* fallback empty */ }
    }
    const idx = samples.findIndex((s) => s.name === stem);
    const nextEntry = {
      ...(idx >= 0 ? samples[idx] : {}),
      name: stem,
      skeleton: `${stem}/${stem}_ske.json`,
      texture: `${stem}/${stem}_tex.json`,
      image: `${stem}/${stem}_tex.png`,
      rev,
    };
    if (idx >= 0) samples[idx] = nextEntry;
    else samples.push(nextEntry);
    writeAtomic(manifestFile, JSON.stringify({ samples }, null, 1));
  }
  return { dir, rev, isCollab: Boolean(mirror) };
}

export interface CollabBridgeOptions {
  getProjectsDir: () => string;
  broadcast: (event: string, data: unknown) => void;
  broadcastAgents: () => void;
  getClientCount: () => number;
}

interface PendingSync {
  collabKey: string;
  targetClientId: string | null;
  resolve: (result: { ok: boolean; collabKey?: string; dir?: string; rev?: number; error?: string }) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function createCollabBridge(options: CollabBridgeOptions) {
  const pending = new Map<string, PendingSync>();

  const sanitizeTabs = (raw: unknown): EditorTabRecord[] => {
    if (!Array.isArray(raw)) return [];
    const out: EditorTabRecord[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const t = item as Partial<EditorTabRecord>;
      const collabKey = cleanCollabKey(t.collabKey);
      if (typeof t.id !== 'string' || !t.id || typeof t.name !== 'string' || !collabKey) continue;
      const kind = t.kind === 'workspace' || t.kind === 'external' || t.kind === 'sample' || t.kind === 'unsaved' ? t.kind : 'unsaved';
      out.push({
        id: t.id,
        name: t.name,
        kind,
        collabKey,
        workspaceName: typeof t.workspaceName === 'string' && t.workspaceName ? t.workspaceName : undefined,
        externalPath: typeof t.externalPath === 'string' && t.externalPath ? t.externalPath : undefined,
        dirty: Boolean(t.dirty),
        active: Boolean(t.active),
        armature: typeof t.armature === 'string' ? t.armature : '',
        animation: typeof t.animation === 'string' ? t.animation : null,
        frame: typeof t.frame === 'number' && Number.isFinite(t.frame) ? t.frame : 0,
      });
    }
    return out;
  };

  async function handleRequest(req: IncomingMessage, res: ServerResponse, urlPath: string): Promise<boolean> {
    const method = req.method ?? 'GET';
    const dir = options.getProjectsDir();

    if (urlPath === '/api/editor/tabs' && method === 'GET') {
      sendJson(res, 200, { editor: readEditorState(dir) });
      return true;
    }

    if (urlPath === '/api/editor/tabs' && method === 'POST') {
      try {
        const body = JSON.parse(await readBody(req, 256 * 1024)) as {
          clientId?: unknown;
          activeTabId?: unknown;
          showingWelcome?: unknown;
          tabs?: unknown;
        };
        const state = writeEditorState(dir, {
          clientId: typeof body.clientId === 'string' && body.clientId ? body.clientId : 'editor',
          activeTabId: typeof body.activeTabId === 'string' && body.activeTabId ? body.activeTabId : null,
          showingWelcome: Boolean(body.showingWelcome),
          tabs: sanitizeTabs(body.tabs),
        });
        sendJson(res, 200, { ok: true, updatedAt: state.updatedAt });
      } catch {
        sendJson(res, 400, { error: 'bad body' });
      }
      return true;
    }

    if (urlPath === '/api/editor/sync-request' && method === 'POST') {
      try {
        const body = JSON.parse(await readBody(req, 32 * 1024)) as {
          tabId?: unknown;
          collabKey?: unknown;
          reason?: unknown;
          sessionId?: unknown;
          agentName?: unknown;
          timeoutMs?: unknown;
        };
        const collabKey = cleanCollabKey(body.collabKey);
        if (!collabKey) { sendJson(res, 400, { error: 'invalid collabKey' }); return true; }
        if (options.getClientCount() === 0) {
          sendJson(res, 409, { ok: false, error: 'no active editor window connected' });
          return true;
        }
        const requestId = `sync-${Date.now()}-${randomBytes(3).toString('hex')}`;
        const timeoutMs = typeof body.timeoutMs === 'number' && body.timeoutMs >= 500 && body.timeoutMs <= 20_000
          ? body.timeoutMs : 6000;
        const targetClientId = readEditorState(dir)?.clientId ?? null;
        const result = await new Promise<{ ok: boolean; collabKey?: string; dir?: string; rev?: number; error?: string }>((resolveReq) => {
          const timer = setTimeout(() => {
            pending.delete(requestId);
            resolveReq({ ok: false, error: 'editor sync timeout' });
          }, timeoutMs);
          pending.set(requestId, { collabKey, targetClientId, resolve: resolveReq, timer });
          options.broadcast('editor_cmd', {
            type: 'sync_request',
            requestId,
            targetClientId,
            tabId: typeof body.tabId === 'string' ? body.tabId : null,
            collabKey,
            reason: body.reason === 'mirror' ? 'mirror' : 'flush',
            sessionId: typeof body.sessionId === 'string' ? body.sessionId : null,
            agentName: typeof body.agentName === 'string' ? body.agentName : null,
          });
        });
        sendJson(res, result.ok ? 200 : 504, result);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'bad body' });
      }
      return true;
    }

    if (urlPath === '/api/editor/sync-reply' && method === 'POST') {
      try {
        const body = JSON.parse(await readBody(req, 64 * 1024 * 1024)) as {
          requestId?: unknown;
          clientId?: unknown;
          ok?: unknown;
          error?: unknown;
          collabKey?: unknown;
          skeleton?: unknown;
          texture?: unknown;
          image?: unknown;
        };
        const requestId = typeof body.requestId === 'string' ? body.requestId : '';
        const replyClientId = typeof body.clientId === 'string' ? body.clientId : null;
        const waiter = requestId ? pending.get(requestId) : undefined;
        if (body.ok === false) {
          // 多窗口同时在线时，忽略非目标窗口的「找不到 tab」误报，避免抢答打断真正持有该 Tab 的窗口
          const authoritative = !waiter?.targetClientId || replyClientId === waiter.targetClientId || options.getClientCount() <= 1;
          if (waiter && authoritative) {
            clearTimeout(waiter.timer);
            pending.delete(requestId);
            const errMsg = typeof body.error === 'string' ? body.error : 'editor rejected sync';
            waiter.resolve({ ok: false, error: errMsg });
          }
          sendJson(res, 200, { ok: true });
          return true;
        }
        if (waiter) {
          clearTimeout(waiter.timer);
          pending.delete(requestId);
        }
        const collabKey = cleanCollabKey(body.collabKey ?? waiter?.collabKey);
        if (!collabKey || !body.skeleton || typeof body.skeleton !== 'object') {
          waiter?.resolve({ ok: false, error: 'invalid sync payload' });
          sendJson(res, 400, { ok: false, error: 'invalid sync payload' });
          return true;
        }
        const png = decodeImage(body.image);
        if (!png) {
          waiter?.resolve({ ok: false, error: 'bad image' });
          sendJson(res, 400, { ok: false, error: 'bad image' });
          return true;
        }
        const texture = body.texture && typeof body.texture === 'object' ? (body.texture as DbTextureAtlasData) : null;
        const written = writeProjectPayload(dir, collabKey, body.skeleton, texture, png);
        waiter?.resolve({ ok: true, collabKey, dir: written.dir, rev: written.rev });
        sendJson(res, 200, { ok: true, collabKey, rev: written.rev });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'bad body' });
      }
      return true;
    }

    if (urlPath === '/api/editor/focus' && method === 'POST') {
      try {
        const body = JSON.parse(await readBody(req, 16 * 1024)) as {
          project?: unknown;
          collabKey?: unknown;
          tabId?: unknown;
          animation?: unknown;
          frame?: unknown;
          play?: unknown;
        };
        const collabKey = cleanCollabKey(body.collabKey ?? body.project);
        if (!collabKey) { sendJson(res, 400, { error: 'invalid project' }); return true; }
        options.broadcast('editor_cmd', {
          type: 'open_tab',
          project: collabKey,
          collabKey,
          tabId: typeof body.tabId === 'string' ? body.tabId : null,
          animation: typeof body.animation === 'string' ? body.animation : null,
          frame: typeof body.frame === 'number' && Number.isFinite(body.frame) ? body.frame : null,
          play: Boolean(body.play),
          focus: true,
        });
        sendJson(res, 200, { ok: true, delivered: options.getClientCount() > 0, collabKey });
      } catch {
        sendJson(res, 400, { error: 'bad body' });
      }
      return true;
    }

    if (urlPath === '/api/projects/unlock' && method === 'POST') {
      try {
        const body = JSON.parse(await readBody(req, 8 * 1024)) as { collabKey?: unknown; name?: unknown };
        const collabKey = cleanCollabKey(body.collabKey ?? body.name);
        if (!collabKey) { sendJson(res, 400, { error: 'invalid collabKey' }); return true; }
        takeoverLock(dir, collabKey);
        options.broadcastAgents();
        sendJson(res, 200, { ok: true, collabKey });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'bad body' });
      }
      return true;
    }

    if (urlPath.startsWith('/api/collab/') && method === 'GET') {
      const rest = decodeURIComponent(urlPath.slice('/api/collab/'.length));
      if (/(^|[\\/])\./.test(rest)) { res.statusCode = 403; res.end('Forbidden'); return true; }
      const cRoot = collabDir(dir);
      const rel = normalize(rest).replace(/^([/\\])+/, '');
      const target = resolve(join(cRoot, rel));
      if (!inside(cRoot, target) || !existsSync(target) || statSync(target).isDirectory()) {
        res.statusCode = 404;
        res.end('Not found');
        return true;
      }
      const ext = extname(target).toLowerCase();
      res.statusCode = 200;
      res.setHeader('Content-Type', COLLAB_MIME[ext] ?? 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-store');
      createReadStream(target).pipe(res);
      return true;
    }

    return false;
  }

  const dispose = () => {
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.resolve({ ok: false, error: 'server closed' });
    }
    pending.clear();
  };

  return { handleRequest, dispose };
}
