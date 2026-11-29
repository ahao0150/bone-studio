/**
 * 浏览器文件夹选择、拖拽目录递归遍历与 `.dbproj` 同目录 `library/` 自动补全工具。
 */
import { parseDbproj } from '../core/project/dbproj';
import { isAtlasFile, isImageFile, isJsonFile, isProjectFile, isZipFile } from './fileTypes';

export const FOLDER_INPUT_ATTRS = { webkitdirectory: '' } as Record<string, string>;

const relativePathMap = new WeakMap<File, string>();

function normalizeRelativePath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\/+/, '');
}

/** 为动态构造或拖拽解出的 File 附加相对路径（如 `library/parts/head.png`）。 */
export function attachRelativePath(file: File, relativePath: string): File {
  const norm = normalizeRelativePath(relativePath);
  if (norm) relativePathMap.set(file, norm);
  return file;
}

/** 获取文件的相对路径（优先内部标记，其次 `webkitRelativePath`，最后文件名）。 */
export function getRelativePath(file: File): string {
  const mapped = relativePathMap.get(file);
  if (mapped) return mapped;
  const webkitRel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
  if (webkitRel) return normalizeRelativePath(webkitRel);
  return normalizeRelativePath(file.name);
}

/** 判断 DataTransfer 是否携带真实文件/文件夹（避免劫持资源树到舞台的内部拖拽）。 */
export function hasFileTransfer(dt: DataTransfer | null | undefined): boolean {
  if (!dt) return false;
  if (dt.files && dt.files.length > 0) return true;
  if (dt.items) {
    for (const item of Array.from(dt.items)) {
      if (item.kind === 'file') return true;
    }
  }
  return false;
}

interface FsEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  fullPath?: string;
  name?: string;
  file?: (ok: (file: File) => void, err?: (e: unknown) => void) => void;
  createReader?: () => { readEntries: (ok: (entries: FsEntryLike[]) => void, err?: (e: unknown) => void) => void };
}

async function readEntryFiles(entry: FsEntryLike): Promise<File[]> {
  if (entry.isFile && entry.file) {
    return new Promise<File[]>((done) => entry.file!(
      (file) => {
        const rel = entry.fullPath ? normalizeRelativePath(entry.fullPath) : file.name;
        done([attachRelativePath(file, rel)]);
      },
      () => done([]),
    ));
  }
  if (!entry.isDirectory || !entry.createReader) return [];
  const reader = entry.createReader();
  const all: FsEntryLike[] = [];
  for (;;) {
    const batch = await new Promise<FsEntryLike[]>((done) => reader.readEntries(done, () => done([])));
    if (batch.length === 0) break;
    all.push(...batch);
  }
  return (await Promise.all(all.map(readEntryFiles))).flat();
}

/** 递归收集拖拽的文件或文件夹（保留每项相对路径）。 */
export async function collectDroppedFiles(dt: DataTransfer): Promise<File[]> {
  const entries: FsEntryLike[] = [];
  for (const item of Array.from(dt.items ?? [])) {
    const entry = (item as unknown as { webkitGetAsEntry?: () => FsEntryLike | null }).webkitGetAsEntry?.();
    if (entry) entries.push(entry);
  }
  if (entries.length > 0) {
    const collected = (await Promise.all(entries.map(readEntryFiles))).flat();
    if (collected.length > 0) return collected;
  }
  return Array.from(dt.files ?? []);
}

/** 从 `.dbproj` 的 `library` 字段提取相对资源目录列表（并始终兜底包含 `'library'`）。 */
export function extractProjectLibraryDirs(project: Record<string, unknown> | null | undefined): string[] {
  const dirs: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const clean = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!clean || clean.split('/').some((seg) => !seg || seg === '.' || seg === '..')) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(clean);
  };

  const lib = project?.library;
  if (Array.isArray(lib)) {
    for (const item of lib) {
      if (typeof item === 'string') add(item);
    }
  } else if (lib && typeof lib === 'object') {
    for (const val of Object.values(lib as Record<string, unknown>)) {
      if (typeof val === 'string') add(val);
    }
  }

  add('library');
  return dirs;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string | undefined> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle?.digest) return undefined;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return undefined;
  }
}

interface ResolveLibraryResponse {
  ok?: boolean;
  files?: Array<{ name: string; relativePath: string; mime: string; base64: string }>;
}

/** 请求本地 dev server 按文件指纹匹配同级 `library/` 配套贴图与图集。 */
export async function fetchResolvedDbprojLibrary(
  dbprojFile: File,
  project: Record<string, unknown>,
  rawBytes?: Uint8Array,
): Promise<File[]> {
  if (typeof fetch !== 'function') return [];
  try {
    const bytes = rawBytes ?? new Uint8Array(await dbprojFile.arrayBuffer());
    const sha256 = await computeSha256Hex(bytes);
    const libraryDirs = extractProjectLibraryDirs(project);
    const fileName = dbprojFile.name.replace(/^.*[/\\]/, '');
    const res = await fetch('/api/dbproj/resolve-library', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName, size: bytes.byteLength, sha256, libraryDirs }),
    });
    if (!res.ok) return [];
    const payload = await res.json().catch(() => null) as ResolveLibraryResponse | null;
    if (!payload?.ok || !Array.isArray(payload.files) || payload.files.length === 0) return [];
    return payload.files.map((entry) => {
      const data = base64ToUint8Array(entry.base64);
      const file = new File([data as unknown as BlobPart], entry.name, {
        type: entry.mime || 'application/octet-stream',
      });
      return attachRelativePath(file, entry.relativePath || entry.name);
    });
  } catch {
    return [];
  }
}

/** 当用户仅单选了 `.dbproj` 且未附带配套资源时，尝试自动拉取同目录 `library/` 文件。 */
export async function resolveDbprojCompanionFiles(files: File[]): Promise<File[]> {
  const dbprojFile = files.find((f) => isProjectFile(f.name));
  if (!dbprojFile) return files;
  const hasCompanion = files.some((f) => (
    isJsonFile(f.name) || isImageFile(f.name) || isAtlasFile(f.name) || isZipFile(f.name)
  ));
  if (hasCompanion) return files;
  try {
    const bytes = new Uint8Array(await dbprojFile.arrayBuffer());
    const parsed = parseDbproj(bytes);
    const project = parsed.data as Record<string, unknown> | undefined;
    if (!project || typeof project !== 'object') return files;
    const companions = await fetchResolvedDbprojLibrary(dbprojFile, project, bytes);
    if (companions.length === 0) return files;
    return [...files, ...companions];
  } catch {
    return files;
  }
}
