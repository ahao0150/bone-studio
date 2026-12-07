/**
 * Dev-only：当浏览器通过 <input type="file"> 单独选取一个 `.dbproj` 时，
 * 在本机 DragonBones 常见工程目录下按「文件名 + 字节大小 + 可选 SHA-256」定位其工程目录，
 * 并把同级 `library/`（及 `project.library` 声明的目录）与目录直属的配套图集/贴图一并返回。
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path';

export interface ResolveDbprojLibraryRequest {
  fileName: string;
  size: number;
  sha256?: string;
  libraryDirs?: string[];
}

export interface ResolvedLibraryFile {
  name: string;
  relativePath: string;
  mime: string;
  base64: string;
}

export type ResolveDbprojLibraryResult =
  | { ok: true; projectDirName: string; files: ResolvedLibraryFile[] }
  | { ok: false; reason: 'invalid_request' | 'not_found' };

const COMPANION_MIME: Record<string, string> = {
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.atlas': 'text/plain',
};

const MAX_SEARCH_DEPTH = 3;
const MAX_LIBRARY_DEPTH = 6;
const MAX_FILES = 500;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;

function inside(root: string, target: string): boolean {
  const base = resolve(root);
  const resolved = resolve(target);
  const prefix = base.endsWith(sep) ? base : base + sep;
  if (process.platform === 'win32') {
    return resolved.toLowerCase() === base.toLowerCase()
      || resolved.toLowerCase().startsWith(prefix.toLowerCase());
  }
  return resolved === base || resolved.startsWith(prefix);
}

function sameName(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** 收集默认的 `.dbproj` 查找根目录（去重且仅保留存在的目录）。 */
export function defaultDbprojSearchRoots(
  env: NodeJS.ProcessEnv = process.env,
  extraRoots: Array<string | null | undefined> = [],
): string[] {
  const candidates: string[] = [];
  const custom = env.BONESTUDIO_DBPROJECTS;
  if (custom) {
    for (const part of custom.split(delimiter)) {
      const trimmed = part.trim();
      if (trimmed) candidates.push(trimmed);
    }
  }
  const home = homedir();
  if (home) candidates.push(join(home, 'Documents', 'DBProjects'));
  if (env.APPDATA) {
    candidates.push(join(env.APPDATA, 'DragonBonesPro', 'Local Store', 'newProjectTemp'));
  }
  for (const extra of extraRoots) {
    if (extra && extra.trim()) candidates.push(extra.trim());
  }

  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of candidates) {
    const abs = resolve(raw);
    const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
    if (seen.has(key)) continue;
    try {
      if (existsSync(abs) && statSync(abs).isDirectory()) {
        seen.add(key);
        out.push(abs);
      }
    } catch {
      // 忽略不可访问的根目录
    }
  }
  return out;
}

function findMatchingDbprojInRoot(
  root: string,
  fileName: string,
  size: number,
  sha256: string | null,
): string | null {
  const rootAbs = resolve(root);
  const exactHits: string[] = [];
  const caseHits: string[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > MAX_SEARCH_DEPTH) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const full = resolve(join(dir, entry.name));
      if (!inside(rootAbs, full)) continue;
      if (entry.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile() || !sameName(entry.name, fileName)) continue;
      try {
        if (statSync(full).size !== size) continue;
      } catch {
        continue;
      }
      if (entry.name === fileName) exactHits.push(full);
      else caseHits.push(full);
    }
  };

  walk(rootAbs, 0);
  const ordered = [...exactHits, ...caseHits];
  for (const candidate of ordered) {
    if (!sha256) return candidate;
    try {
      const digest = createHash('sha256').update(readFileSync(candidate)).digest('hex').toLowerCase();
      if (digest === sha256) return candidate;
    } catch {
      // 读取失败时继续尝试后续候选
    }
  }
  return null;
}

function normalizeLibraryDirs(rawDirs: string[] | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (dir: string) => {
    const clean = dir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!clean || isAbsolute(clean)) return;
    if (clean.split('/').some((seg) => !seg || seg === '.' || seg === '..')) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };
  for (const raw of rawDirs ?? []) {
    if (typeof raw === 'string') add(raw);
  }
  add('library');
  return out;
}

function collectCompanionFiles(projectDir: string, libraryDirs: string[]): ResolvedLibraryFile[] {
  const projectAbs = resolve(projectDir);
  const files: ResolvedLibraryFile[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;

  const tryPushFile = (absPath: string, relativePath: string) => {
    if (files.length >= MAX_FILES) return;
    const name = basename(absPath);
    if (name.startsWith('.') || name.toLowerCase().endsWith('.dbproj')) return;
    const mime = COMPANION_MIME[extname(name).toLowerCase()];
    if (!mime) return;
    const normRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
    const key = normRel.toLowerCase();
    if (seen.has(key)) return;
    try {
      const stat = statSync(absPath);
      if (!stat.isFile()) return;
      if (totalBytes + stat.size > MAX_TOTAL_BYTES) return;
      const bytes = readFileSync(absPath);
      seen.add(key);
      totalBytes += bytes.byteLength;
      files.push({
        name,
        relativePath: normRel,
        mime,
        base64: bytes.toString('base64'),
      });
    } catch {
      // 忽略单文件读取错误
    }
  };

  for (const relLib of libraryDirs) {
    const libAbs = resolve(join(projectAbs, relLib));
    if (!inside(projectAbs, libAbs)) continue;
    try {
      if (!existsSync(libAbs) || !statSync(libAbs).isDirectory()) continue;
    } catch {
      continue;
    }
    const walkLib = (dir: string, prefix: string, depth: number) => {
      if (depth > MAX_LIBRARY_DEPTH || files.length >= MAX_FILES) return;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const abs = resolve(join(dir, entry.name));
        if (!inside(projectAbs, abs)) continue;
        const rel = `${prefix}/${entry.name}`;
        if (entry.isDirectory()) {
          walkLib(abs, rel, depth + 1);
        } else if (entry.isFile()) {
          tryPushFile(abs, rel);
        }
      }
    };
    walkLib(libAbs, relLib, 0);
  }

  // 同时检查工程根目录直属图集/贴图（部分工程会把 *_tex.json 放同级）
  try {
    const rootEntries = readdirSync(projectAbs, { withFileTypes: true });
    rootEntries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of rootEntries) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      const abs = resolve(join(projectAbs, entry.name));
      if (inside(projectAbs, abs)) tryPushFile(abs, entry.name);
    }
  } catch {
    // 忽略目录枚举异常
  }

  return files;
}

/** 根据 `.dbproj` 文件名、字节数与可选 SHA-256 查找同级 `library/` 配套文件。 */
export function resolveDbprojLibraryFiles(
  req: ResolveDbprojLibraryRequest,
  roots: string[],
): ResolveDbprojLibraryResult {
  if (!req || typeof req.fileName !== 'string') return { ok: false, reason: 'invalid_request' };
  const fileName = req.fileName.trim();
  if (!fileName || fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) {
    return { ok: false, reason: 'invalid_request' };
  }
  if (!fileName.toLowerCase().endsWith('.dbproj')) {
    return { ok: false, reason: 'invalid_request' };
  }
  if (typeof req.size !== 'number' || !Number.isFinite(req.size) || !Number.isInteger(req.size) || req.size <= 0) {
    return { ok: false, reason: 'invalid_request' };
  }
  const sha256 = typeof req.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(req.sha256.trim())
    ? req.sha256.trim().toLowerCase()
    : null;

  for (const root of roots) {
    const hit = findMatchingDbprojInRoot(root, fileName, req.size, sha256);
    if (!hit) continue;
    const projectDir = dirname(hit);
    const libraryDirs = normalizeLibraryDirs(req.libraryDirs);
    const files = collectCompanionFiles(projectDir, libraryDirs);
    return {
      ok: true,
      projectDirName: basename(projectDir),
      files,
    };
  }

  return { ok: false, reason: 'not_found' };
}
