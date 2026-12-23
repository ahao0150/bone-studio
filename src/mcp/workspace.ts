/**
 * MCP 工作区：MCP 写出的工程放在 `projects/<name>/`，并登记到 `projects/manifest.json`。
 * dev server 把同一个目录挂在 `/aiprojects/...`（BONESTUDIO_PROJECTS > <repo>/projects），编辑器读到同一份文件；
 * BoneStudio 的软件内协作中枢（useAiCollab）通过 SSE `/api/live` 在项目标签页中实时原地同步，无需独立预览链接。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DbSkeletonData, DbTextureAtlasData } from '../core/types';
import { COLLAB_PREFIX, collabMirrorId, isCollabKey, projectStorageDir } from './session';

export interface ManifestEntry { name: string; skeleton: string; texture: string; image: string; rev?: number; source?: string }

function repoRoot(): string {
  let dir = process.cwd();
  try { dir = dirname(fileURLToPath(import.meta.url)); } catch { /* cjs */ }
  for (let i = 0; i < 6; i++) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg) && /"name":\s*"bone-studio"/.test(readFileSync(pkg, 'utf8'))) return dir;
    dir = dirname(dir);
  }
  return process.cwd();
}

export function projectsDir(): string {
  // BONESTUDIO_SAMPLES 不再兼作 AI 工作区（它只是编辑器内置示例目录）
  const dir = resolve(process.env.BONESTUDIO_PROJECTS?.trim() || join(repoRoot(), 'projects'));
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** 扫描工作区目录：合并本地 manifest.json（若存在）与磁盘上所有含 *_ske.json / .dbbin 的工程子目录。 */
export function scanWorkspaceManifest(dir: string): ManifestEntry[] {
  const byName = new Map<string, ManifestEntry>();
  const file = join(dir, 'manifest.json');
  if (existsSync(file)) {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as { samples?: ManifestEntry[] };
      for (const item of raw.samples ?? []) {
        if (!item?.name || !item.skeleton) continue;
        if (existsSync(join(dir, item.skeleton))) byName.set(item.name, item);
      }
    } catch { /* ignore broken manifest */ }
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
        });
      }
    }
  } catch { /* ignore */ }
  return [...byName.values()];
}

export function readManifest(dir = projectsDir()): { samples: ManifestEntry[] } {
  return { samples: scanWorkspaceManifest(dir) };
}

export function safeName(name: string): string {
  const n = name.replace(/[^\w.-]+/g, '_').replace(/^\.+/, '');
  if (!n) throw new Error('bad project name');
  return n;
}

/** 兼容工作区工程名与 `@collab:<mirrorId>` 协作镜像键 */
export function safeTargetKey(name: string): string {
  if (isCollabKey(name)) {
    const id = collabMirrorId(name);
    if (!id) throw new Error('bad collab mirror key');
    return `${COLLAB_PREFIX}${id}`;
  }
  return safeName(name);
}

/** 写守卫（server.ts 装上会话写锁）：saveToWorkspace 落盘前调用，抛错即拒绝写入 */
let writeGuard: ((project: string) => void) | null = null;
export function setWriteGuard(fn: ((project: string) => void) | null): void { writeGuard = fn; }

export function saveToWorkspace(name: string, ske: DbSkeletonData | string, tex: DbTextureAtlasData, png: Uint8Array, source?: string): ManifestEntry & { dir: string } {
  const key = safeTargetKey(name);
  writeGuard?.(key);
  const mirror = collabMirrorId(key);
  const stem = mirror ?? key;
  const dir = projectStorageDir(projectsDir(), key);
  mkdirSync(dir, { recursive: true });
  const texOut = { ...tex, imagePath: `${stem}_tex.png` };
  writeFileSync(join(dir, `${stem}_ske.json`), typeof ske === 'string' ? ske : JSON.stringify(ske));
  writeFileSync(join(dir, `${stem}_tex.json`), JSON.stringify(texOut, null, 1));
  writeFileSync(join(dir, `${stem}_tex.png`), png);
  if (mirror) {
    return {
      name: key,
      skeleton: `.collab/${mirror}/${stem}_ske.json`,
      texture: `.collab/${mirror}/${stem}_tex.json`,
      image: `.collab/${mirror}/${stem}_tex.png`,
      rev: Date.now(),
      dir,
    };
  }
  const manifest = readManifest();
  const entry: ManifestEntry = { name: stem, skeleton: `${stem}/${stem}_ske.json`, texture: `${stem}/${stem}_tex.json`, image: `${stem}/${stem}_tex.png`, rev: Date.now(), ...(source ? { source } : {}) };
  const i = manifest.samples.findIndex((s) => s.name === stem);
  if (i >= 0) { const prevSource = manifest.samples[i].source; manifest.samples[i] = { ...manifest.samples[i], ...entry, ...(prevSource ? { source: prevSource } : {}) }; if (!prevSource && source === 'ui') delete manifest.samples[i].source; } else manifest.samples.push(entry);
  writeFileSync(join(projectsDir(), 'manifest.json'), JSON.stringify(manifest, null, 1));
  return { ...entry, dir };
}

export function loadFromWorkspace(name: string): { ske: unknown; tex: DbTextureAtlasData; png: Uint8Array; dir: string; key: string; stem: string } {
  const key = safeTargetKey(name);
  const mirror = collabMirrorId(key);
  const stem = mirror ?? key;
  const dir = projectStorageDir(projectsDir(), key);
  if (!existsSync(join(dir, `${stem}_ske.json`))) throw new Error(`no workspace project: ${key}`);
  return {
    ske: JSON.parse(readFileSync(join(dir, `${stem}_ske.json`), 'utf8')),
    tex: JSON.parse(readFileSync(join(dir, `${stem}_tex.json`), 'utf8')),
    png: readFileSync(join(dir, `${stem}_tex.png`)),
    dir,
    key,
    stem,
  };
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM 表示进程存在但无权发信号；ESRCH 表示进程已退出
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

export function desktopRuntimeUrl(baseDir?: string): string | null {
  try {
    const base = baseDir ?? (process.platform === 'win32'
      ? (process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'))
      : process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Application Support')
        : (process.env.XDG_CONFIG_HOME || join(homedir(), '.config')));
    // Electron 默认 userData 目录名来自 package.json.name（bone-studio），同时兼容 productName（BoneStudio）
    const candidates = [
      join(base, 'bone-studio', 'runtime.json'),
      join(base, 'BoneStudio', 'runtime.json'),
    ];
    let best: { url: string; ts: number } | null = null;
    for (const file of candidates) {
      if (!existsSync(file)) continue;
      try {
        const raw = JSON.parse(readFileSync(file, 'utf8')) as {
          port?: unknown;
          pid?: unknown;
          updatedAt?: unknown;
          startedAt?: unknown;
        };
        const port = Number(raw.port);
        if (!Number.isInteger(port) || port <= 0 || port > 65535) continue;
        if (raw.pid !== undefined && !isPidAlive(Number(raw.pid))) continue;
        const ts = Date.parse(String(raw.updatedAt ?? raw.startedAt ?? '')) || 0;
        if (!best || ts >= best.ts) best = { url: `http://127.0.0.1:${port}`, ts };
      } catch { /* ignore broken file */ }
    }
    return best?.url ?? null;
  } catch { /* ignore */ }
  return null;
}

/** 找到正在跑、且在服务这个工作区的编辑器（桌面端或 dev server） */
export async function findEditorUrl(): Promise<string | null> {
  const candidates: string[] = [];
  if (process.env.BONESTUDIO_EDITOR_URL) {
    candidates.push(process.env.BONESTUDIO_EDITOR_URL);
  } else {
    const desktopUrl = desktopRuntimeUrl();
    if (desktopUrl) candidates.push(desktopUrl);
    for (const p of [5178, 5179, 5180, 5181, 5182]) {
      for (const host of ['127.0.0.1', 'localhost']) {
        const url = `http://${host}:${p}`;
        if (!candidates.includes(url)) candidates.push(url);
      }
    }
  }
  const names = new Set(readManifest().samples.map((s) => s.name));
  for (const base of candidates) {
    try {
      const res = await fetch(`${base.replace(/\/$/, '')}/aiprojects/manifest.json`, { signal: AbortSignal.timeout(1500) });
      if (!res.ok) continue;
      const data = await res.json() as { samples?: Array<{ name: string }> };
      if (!Array.isArray(data.samples)) continue;
      if (names.size === 0 || data.samples.some((s) => names.has(s.name))) return base.replace(/\/$/, '');
    } catch { /* next */ }
  }
  return null;
}

/** 请求正在运行的编辑器把指定 Tab 的内存最新态刷盘（工作区或 .collab 镜像），确保 AI 基于用户当前画面操作 */
export async function requestEditorSync(opts: {
  collabKey: string;
  tabId?: string | null;
  reason: 'flush' | 'mirror';
  sessionId?: string | null;
  agentName?: string | null;
}): Promise<{ ok: boolean; error?: string; dir?: string; rev?: number }> {
  const base = await findEditorUrl();
  if (!base) return { ok: false, error: 'editor not running' };
  try {
    const res = await fetch(`${base}/api/editor/sync-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
      signal: AbortSignal.timeout(7000),
    });
    const data = await res.json().catch(() => null) as { ok?: boolean; error?: string; dir?: string; rev?: number } | null;
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error ?? `HTTP ${res.status}` };
    return { ok: true, dir: data.dir, rev: data.rev };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** 通知运行中的 BoneStudio 在项目 Tabs 中打开或聚焦对应项目 */
export async function requestEditorFocus(opts: {
  project: string;
  collabKey?: string | null;
  tabId?: string | null;
  animation?: string | null;
  frame?: number | null;
  play?: boolean;
}): Promise<{ running: boolean; delivered: boolean; baseUrl: string | null }> {
  const base = await findEditorUrl();
  if (!base) return { running: false, delivered: false, baseUrl: null };
  try {
    const res = await fetch(`${base}/api/editor/focus`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
      signal: AbortSignal.timeout(2500),
    });
    const data = await res.json().catch(() => null) as { ok?: boolean; delivered?: boolean } | null;
    return { running: true, delivered: Boolean(res.ok && data?.delivered), baseUrl: base };
  } catch {
    return { running: true, delivered: false, baseUrl: base };
  }
}
