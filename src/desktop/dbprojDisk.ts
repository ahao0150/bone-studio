/**
 * 桌面版 `.dbproj` 磁盘落盘（含 `library/` 图集与贴图）与外部项目磁盘读取。
 * 纯 Node 模块，供 `localServer.ts` 与单元测试复用。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { bindDbprojTextureAtlas, parseDbproj, serializeDbproj } from '../core/project/dbproj';
import type { DbTextureAtlasData } from '../core/types';

export interface SaveDbprojDiskParams {
  targetPath: string;
  project: Record<string, unknown>;
  texture?: DbTextureAtlasData | null;
  imagePng?: Uint8Array | null;
}

export interface SaveDbprojDiskResult {
  targetPath: string;
  baseName: string;
  libraryDir: string;
  libraryFiles: string[];
}

export interface ExternalDiskFile {
  name: string;
  relativePath: string;
  absPath: string;
  mime: string;
  base64: string;
}

export type ExternalReadResult =
  | {
    ok: true;
    isFolder: boolean;
    primaryPath: string;
    dirPath: string;
    files: ExternalDiskFile[];
  }
  | {
    ok: false;
    reason: 'invalid_request' | 'not_found';
    missingPath?: string;
  };

const MIME_BY_EXT: Record<string, string> = {
  '.dbproj': 'application/octet-stream',
  '.json': 'application/json',
  '.dbbin': 'application/octet-stream',
  '.skel': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.atlas': 'text/plain',
  '.zip': 'application/zip',
};

const MAX_WALK_DEPTH = 5;
const MAX_FILES = 500;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;

function inside(root: string, target: string): boolean {
  const base = resolve(root);
  const abs = resolve(target);
  const prefix = base.endsWith(sep) ? base : base + sep;
  if (process.platform === 'win32') {
    return abs.toLowerCase() === base.toLowerCase() || abs.toLowerCase().startsWith(prefix.toLowerCase());
  }
  return abs === base || abs.startsWith(prefix);
}

function normRel(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+/, '');
}

function extractLibraryDirs(project: Record<string, unknown> | null | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const clean = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!clean || isAbsolute(clean)) return;
    if (clean.split('/').some((seg) => !seg || seg === '.' || seg === '..')) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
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
  return out;
}

/** 将 `.dbproj` 工程及其 `library/` 图集/贴图写到目标磁盘路径。 */
export function writeDbprojPackageToDisk(params: SaveDbprojDiskParams): SaveDbprojDiskResult {
  const trimmed = params.targetPath.trim();
  const normalizedTarget = /\.dbproj$/i.test(trimmed) ? trimmed : `${trimmed}.dbproj`;
  const targetPath = resolve(normalizedTarget);
  const dir = dirname(targetPath);
  const baseName = basename(targetPath).replace(/\.dbproj$/i, '') || 'project';
  const libraryDir = join(dir, 'library');

  mkdirSync(dir, { recursive: true });
  mkdirSync(libraryDir, { recursive: true });

  const hasAtlas = Boolean(params.texture && params.imagePng && params.imagePng.byteLength > 0);
  const texStem = `${baseName}_tex`;
  const finalProject = hasAtlas
    ? bindDbprojTextureAtlas(params.project, texStem, params.texture)
    : params.project;

  const dbprojBytes = serializeDbproj(finalProject, true);
  writeFileSync(targetPath, dbprojBytes);

  const libraryFiles: string[] = [];
  if (hasAtlas && params.texture && params.imagePng) {
    const pngName = `${texStem}.png`;
    const texName = `${texStem}.json`;
    writeFileSync(join(libraryDir, pngName), params.imagePng);
    const texPayload: Record<string, unknown> = {
      ...(params.texture as unknown as Record<string, unknown>),
      name: params.texture.name || baseName,
      imagePath: pngName,
    };
    writeFileSync(join(libraryDir, texName), JSON.stringify(texPayload, null, 2), 'utf8');
    libraryFiles.push(`library/${texName}`, `library/${pngName}`);
  }

  return { targetPath, baseName, libraryDir, libraryFiles };
}

/** 从磁盘读取外部项目文件或工程文件夹（单选 `.dbproj`/`*_ske.json`/Spine 时自动补全配套贴图）。 */
export function readExternalProjectFromDisk(req: { paths?: string[]; dirPath?: string }): ExternalReadResult {
  const files: ExternalDiskFile[] = [];
  const seenAbs = new Set<string>();
  let totalBytes = 0;

  const tryAddFile = (absRaw: string, relativePath: string): boolean => {
    if (files.length >= MAX_FILES) return false;
    const abs = resolve(absRaw);
    const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
    if (seenAbs.has(key)) return false;
    const name = basename(abs);
    const ext = extname(name).toLowerCase();
    const mime = /\.atlas\.txt$/i.test(name) ? 'text/plain' : MIME_BY_EXT[ext];
    if (!mime) return false;
    try {
      const st = statSync(abs);
      if (!st.isFile()) return false;
      if (totalBytes + st.size > MAX_TOTAL_BYTES) return false;
      const bytes = readFileSync(abs);
      seenAbs.add(key);
      totalBytes += bytes.byteLength;
      files.push({
        name,
        relativePath: normRel(relativePath || name),
        absPath: abs,
        mime,
        base64: bytes.toString('base64'),
      });
      return true;
    } catch {
      return false;
    }
  };

  if (typeof req.dirPath === 'string' && req.dirPath.trim()) {
    const rootAbs = resolve(req.dirPath.trim());
    if (!existsSync(rootAbs) || !statSync(rootAbs).isDirectory()) {
      return { ok: false, reason: 'not_found', missingPath: rootAbs };
    }
    const walk = (dir: string, depth: number) => {
      if (depth > MAX_WALK_DEPTH || files.length >= MAX_FILES) return;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const abs = resolve(join(dir, entry.name));
        if (!inside(rootAbs, abs)) continue;
        if (entry.isDirectory()) walk(abs, depth + 1);
        else if (entry.isFile()) tryAddFile(abs, relative(rootAbs, abs));
      }
    };
    walk(rootAbs, 0);
    const primary = files.find((f) => /\.dbproj$/i.test(f.name))
      ?? files.find((f) => /_ske\.(json|dbbin)$/i.test(f.name))
      ?? files.find((f) => /\.skel$/i.test(f.name))
      ?? files.find((f) => /\.json$/i.test(f.name))
      ?? files[0];
    if (!primary) return { ok: false, reason: 'not_found', missingPath: rootAbs };
    return { ok: true, isFolder: true, primaryPath: rootAbs, dirPath: rootAbs, files };
  }

  const rawPaths = Array.isArray(req.paths)
    ? req.paths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    : [];
  if (rawPaths.length === 0) return { ok: false, reason: 'invalid_request' };

  const absPaths = rawPaths.map((p) => resolve(p.trim()));
  if (absPaths.length === 1 && existsSync(absPaths[0]) && statSync(absPaths[0]).isDirectory()) {
    return readExternalProjectFromDisk({ dirPath: absPaths[0] });
  }
  for (const abs of absPaths) {
    if (!existsSync(abs) || !statSync(abs).isFile()) {
      return { ok: false, reason: 'not_found', missingPath: abs };
    }
    tryAddFile(abs, basename(abs));
  }

  const primaryPath = absPaths.find((p) => /\.dbproj$/i.test(p))
    ?? absPaths.find((p) => /_ske\.(json|dbbin)$/i.test(p))
    ?? absPaths.find((p) => /\.skel$/i.test(p))
    ?? absPaths.find((p) => /\.json$/i.test(p))
    ?? absPaths[0];
  const primaryDir = dirname(primaryPath);

  // 单选或缺少配套文件时自动补全同目录资源
  const hasCompanion = files.some((f) => {
    const lower = f.name.toLowerCase();
    return lower.endsWith('_tex.json') || lower === 'texture.json'
      || lower.endsWith('.png') || lower.endsWith('.jpg') || lower.endsWith('.jpeg')
      || lower.endsWith('.webp') || /\.atlas(?:\.txt)?$/.test(lower);
  });

  if (!hasCompanion && files.length > 0) {
    const ext = extname(primaryPath).toLowerCase();
    if (ext === '.dbproj') {
      let libDirs = ['library'];
      try {
        const parsed = parseDbproj(readFileSync(primaryPath));
        if (parsed.data && typeof parsed.data === 'object') {
          libDirs = extractLibraryDirs(parsed.data as Record<string, unknown>);
        }
      } catch {
        // 解析失败时仍检查默认 library/
      }
      for (const relLib of libDirs) {
        const libAbs = resolve(join(primaryDir, relLib));
        if (!inside(primaryDir, libAbs) || !existsSync(libAbs)) continue;
        try {
          if (!statSync(libAbs).isDirectory()) continue;
        } catch {
          continue;
        }
        const walkLib = (dir: string, prefix: string, depth: number) => {
          if (depth > MAX_WALK_DEPTH || files.length >= MAX_FILES) return;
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
            if (!inside(primaryDir, abs)) continue;
            const rel = `${prefix}/${entry.name}`;
            if (entry.isDirectory()) walkLib(abs, rel, depth + 1);
            else if (entry.isFile() && !entry.name.toLowerCase().endsWith('.dbproj')) tryAddFile(abs, rel);
          }
        };
        walkLib(libAbs, relLib, 0);
      }
      // 也检查工程根目录直属纹理文件（避免误扫无关文件，只匹配 *_tex.json / *_tex.png / texture.*）
      try {
        for (const entry of readdirSync(primaryDir, { withFileTypes: true })) {
          if (!entry.isFile()) continue;
          const lower = entry.name.toLowerCase();
          if (lower.endsWith('_tex.json') || lower.endsWith('_tex.png')
            || lower === 'texture.json' || lower === 'texture.png') {
            tryAddFile(join(primaryDir, entry.name), entry.name);
          }
        }
      } catch { /* ignore */ }
    } else if (ext === '.json' || ext === '.dbbin' || ext === '.skel') {
      const stem = basename(primaryPath).replace(/(_ske)?\.(json|dbbin|skel)$/i, '').toLowerCase();
      try {
        for (const entry of readdirSync(primaryDir, { withFileTypes: true })) {
          if (!entry.isFile()) continue;
          const lower = entry.name.toLowerCase();
          if (lower === `${stem}_tex.json` || lower === `${stem}_tex.png`
            || lower === 'texture.json' || lower === 'texture.png'
            || lower === `${stem}.atlas` || lower === `${stem}.png`
            || /\.atlas(?:\.txt)?$/.test(lower) || lower.endsWith('_tex.json') || lower.endsWith('_tex.png')) {
            tryAddFile(join(primaryDir, entry.name), entry.name);
          }
        }
        // Spine 单 JSON 可能配任意名 .png，仅当同目录图片 <= 8 张时补充
        const siblingPngs = readdirSync(primaryDir, { withFileTypes: true })
          .filter((e) => e.isFile() && /\.(png|jpe?g|webp)$/i.test(e.name));
        if (siblingPngs.length <= 8) {
          for (const entry of siblingPngs) tryAddFile(join(primaryDir, entry.name), entry.name);
        }
      } catch { /* ignore */ }
    }
  }

  return {
    ok: true,
    isFolder: false,
    primaryPath,
    dirPath: primaryDir,
    files,
  };
}
