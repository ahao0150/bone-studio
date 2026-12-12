/**
 * 统一导入包解析与纹理合并层：同时服务「打开项目…」、窗口拖拽与「导入数据到项目」弹窗。
 *
 * 支持格式：
 * - DragonBones JSON (`*_ske.json` + 可选 `*_tex.json` + `.png`)
 * - DragonBones 二进制 (`*_ske.dbbin` + 可选 `*_tex.json` + `.png`)
 * - DragonBones 工程 (`.dbproj`，JSON 或 AMF3 + 可选纹理)
 * - BoneStudio 自包含工程包 (`.bonestudio.json`，内嵌骨架、图集与贴图 dataURL)
 * - Spine JSON 或 `.skel`（3.8 / 4.2 / 4.3，可附图集和贴图）
 * - ZIP 数据包 (`.zip`，自动解包 STORE / DEFLATE 后走同一识别管线)
 */
import type { DbArmatureData, DbTextureAtlasData } from '../core/types';
import { remapArmatureRegionNames } from '../core/armatureEdit';
import { extractSpineRegion } from '../core/import/spineAtlasImage';
import { packAtlas, serializeTextureAtlas, type AtlasSource } from '../core/export/atlas';
import type { SpineJson } from '../core/import/spineCommon';
import type { readSpineFile } from './spineFileImport';
import { classifyJsonFile } from '../core/import/spineDetect';
import { decodeDbbin } from '../core/parse/dbbinDecode';
import { parseSpineAtlas, parseTextureAtlas, type TextureAtlas } from '../core/parse/texture';
import { extractZip, isZipBytes } from '../core/parse/zip';
import { parseDbproj, unwrapProjectSkeleton } from '../core/project/dbproj';
import { blitRaster, cropRaster, type RasterImage } from '../core/raster';
import {
  isAtlasFile, isBinarySkeletonFile, isImageFile, isJsonFile, isProjectFile, isZipFile,
} from './fileTypes';
import { attachRelativePath, extractProjectLibraryDirs, getRelativePath } from './folderFiles';
import { decodeImageFileInBrowser, encodePngInBrowser } from './pngBrowser';

export type ParsedAtlas = TextureAtlas;

/** 多个来源在舞台上共用一张图。编辑器把分组随纹理 JSON 保存，切片仍按实际名称拾取。 */
export interface LibraryGroup { name: string; regions: string[] }
type LibraryTexture = DbTextureAtlasData & { libraryGroups?: LibraryGroup[] };

export function libraryGroupsFor(
  texture: LibraryTexture | null, regions: Iterable<string>, fallback?: string,
): LibraryGroup[] {
  const remaining = new Set(regions);
  const groups: LibraryGroup[] = [];
  if (Array.isArray(texture?.libraryGroups)) {
    for (const group of texture.libraryGroups) {
      if (typeof group?.name !== 'string' || !group.name || !Array.isArray(group.regions)) continue;
      const names = group.regions.filter((name) => remaining.delete(name));
      if (names.length) groups.push({ name: group.name, regions: names });
    }
  }
  if (remaining.size) {
    const stem = shortName(texture?.imagePath || '').replace(/\.[^.]+$/, '');
    const name = fallback || (groups.length ? '散图' : stem || texture?.name || '图集');
    const existing = groups.find((group) => group.name === name);
    if (existing) existing.regions.push(...remaining);
    else groups.push({ name, regions: [...remaining] });
  }
  return groups;
}

/** 普通图片或舞台拖放重排了坐标，原切片的所属分组仍然有效。 */
export function inheritLibraryGroups(next: LibraryTexture, previous: LibraryTexture | null) {
  if (previous?.libraryGroups && !next.libraryGroups) {
    next.libraryGroups = libraryGroupsFor(previous, next.SubTexture.map((region) => region.name));
  }
}

export type ImportPackageFormat = 'db-json' | 'db-bin' | 'db-proj' | 'bonestudio' | 'spine' | 'zip' | 'unknown';

export interface ImportFileRole {
  name: string;
  role: 'skeleton' | 'texture' | 'atlas' | 'image' | 'project' | 'zip' | 'ignored';
  detail?: string;
}

export interface ImportPackagePreview {
  format: ImportPackageFormat;
  formatLabel: string;
  primaryFileName: string;
  companionCount: number;
  armatureNames: string[];
  hasTexture: boolean;
  missingDbprojLibrary?: boolean;
  textureSummary?: string;
  imageSummary?: string;
  files: ImportFileRole[];
  errors: string[];
  warnings: string[];
}

export interface LoadedImportPackage {
  format: ImportPackageFormat;
  formatLabel: string;
  skeleton: Record<string, unknown>;
  texture: DbTextureAtlasData | null;
  imageBlob: Blob | null;
  imageUrl: string | null;
  project?: Record<string, unknown>;
  projectName: string;
  initialArmature?: string;
  missingDbprojLibrary?: boolean;
  source?: 'spine';
  armatureNames: string[];
  warnings: string[];
}

export interface ImageCodecs {
  decodeImage: (blob: Blob) => Promise<RasterImage>;
  encodePng: (raster: RasterImage) => Promise<Blob>;
}

interface BoneStudioBundle {
  format: 'bone-studio-project';
  formatVersion?: number;
  skeleton: Record<string, unknown>;
  textures?: DbTextureAtlasData[];
  images?: Record<string, string>;
}

interface AnalyzedPackage {
  fromZip: boolean;
  zipFileName: string | null;
  expandedFiles: File[];
  fileRoles: ImportFileRole[];
  errors: string[];
  warnings: string[];
  bonestudio: { file: File; bundle: BoneStudioBundle } | null;
  dbproj: { file: File; project: Record<string, unknown>; skeleton: Record<string, unknown> } | null;
  dbbin: { file: File; skeleton: Record<string, unknown> } | null;
  dbJson: { file: File; skeleton: Record<string, unknown> } | null;
  spine: { file: File; loaded: Awaited<ReturnType<typeof readSpineFile>> } | null;
  texture: { file: File; data: DbTextureAtlasData } | null;
  textures: Array<{ file: File; data: DbTextureAtlasData }>;
  atlasFiles: Array<{ file: File; regionCount: number; regionNames: Set<string> }>;
  images: File[];
}

const shortName = (p: string) => p.replace(/^.*[/\\]/, '');

function deriveProjectName(filename: string, fallback?: string): string {
  const clean = shortName(filename)
    .replace(/\.bonestudio\.json$/i, '')
    .replace(/(_ske)?\.(json|dbbin|dbproj|skel|zip)$/i, '')
    .trim();
  return clean || fallback || 'project';
}

function armatureNamesOf(skeleton: Record<string, unknown> | null | undefined): string[] {
  const list = skeleton?.armature;
  if (!Array.isArray(list)) return [];
  return list
    .map((entry) => (entry && typeof entry === 'object' ? String((entry as { name?: unknown }).name ?? '') : ''))
    .filter((name) => name.length > 0);
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  const match = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(dataUrl);
  if (!match) return null;
  const mime = match[1] || 'image/png';
  const isBase64 = Boolean(match[2]);
  const payload = match[3];
  try {
    if (isBase64) {
      const binary = atob(payload);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    }
    return new Blob([decodeURIComponent(payload)], { type: mime });
  } catch {
    return null;
  }
}

function findMatchingImage(
  images: File[],
  wantedPath?: string,
  referenceFile?: File,
  allowSingleFallback = true,
): File | null {
  if (images.length === 0) return null;
  if (wantedPath) {
    const normWanted = wantedPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
    if (referenceFile) {
      const refRel = getRelativePath(referenceFile);
      const slash = refRel.lastIndexOf('/');
      const refDir = slash >= 0 ? refRel.slice(0, slash + 1) : '';
      const expectedRel = `${refDir}${normWanted}`.toLowerCase();
      const relHit = images.find((f) => getRelativePath(f).toLowerCase() === expectedRel);
      if (relHit) return relHit;
    }
    const directHit = images.find((f) => getRelativePath(f).toLowerCase() === normWanted.toLowerCase());
    if (directHit) return directHit;
    const target = shortName(normWanted).toLowerCase();
    const baseHit = images.find((f) => shortName(getRelativePath(f)).toLowerCase() === target);
    if (baseHit) return baseHit;
    if (!allowSingleFallback) return null;
    return images.length === 1 ? images[0] : images[images.length - 1];
  }
  if (!allowSingleFallback && images.length > 1) return null;
  return images[images.length - 1];
}

function makeVirtualFile(name: string, data: Uint8Array): File {
  const type = isJsonFile(name) ? 'application/json'
    : isImageFile(name) ? 'image/png'
      : isAtlasFile(name) ? 'text/plain'
        : 'application/octet-stream';
  return attachRelativePath(new File([data as unknown as BlobPart], shortName(name), { type }), name);
}

/** 收集骨架内引用的所有图片/网格贴图路径。 */
export function collectSkeletonDisplayPaths(skeleton: Record<string, unknown>): Set<string> {
  const wanted = new Set<string>();
  const armatures = Array.isArray(skeleton.armature) ? skeleton.armature : [];
  for (const arm of armatures) {
    if (!arm || typeof arm !== 'object') continue;
    const skins = Array.isArray((arm as { skin?: unknown }).skin) ? (arm as { skin: unknown[] }).skin : [];
    for (const skin of skins) {
      if (!skin || typeof skin !== 'object') continue;
      const slots = Array.isArray((skin as { slot?: unknown }).slot) ? (skin as { slot: unknown[] }).slot : [];
      for (const slot of slots) {
        if (!slot || typeof slot !== 'object') continue;
        const displays = Array.isArray((slot as { display?: unknown }).display) ? (slot as { display: unknown[] }).display : [];
        for (const dp of displays) {
          if (!dp || typeof dp !== 'object') continue;
          const rec = dp as { type?: unknown; path?: unknown; name?: unknown };
          if (rec.type && rec.type !== 'image' && rec.type !== 'mesh') continue;
          const key = typeof rec.path === 'string' && rec.path ? rec.path
            : typeof rec.name === 'string' && rec.name ? rec.name : '';
          if (key) wanted.add(key);
        }
      }
    }
  }
  return wanted;
}

/** 解析 `library/` 下散图 PNG 对应的切片名（例如 `Dragon/library/parts/head.png` → `parts/head`）。 */
export function resolveLooseImageRegionName(
  file: File,
  libraryDirs: string[],
  wantedDisplays: Set<string>,
): string {
  const relNoExt = getRelativePath(file).replace(/\.(png|jpe?g|webp)$/i, '');
  let candidate = relNoExt;
  for (const libDir of libraryDirs) {
    const cleanDir = libDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!cleanDir) continue;
    const lowerRel = relNoExt.toLowerCase();
    const lowerDir = cleanDir.toLowerCase();
    if (lowerRel.startsWith(`${lowerDir}/`)) {
      candidate = relNoExt.slice(cleanDir.length + 1);
      break;
    }
    const marker = `/${lowerDir}/`;
    const idx = lowerRel.indexOf(marker);
    if (idx >= 0) {
      candidate = relNoExt.slice(idx + marker.length);
      break;
    }
  }

  if (wantedDisplays.has(candidate)) return candidate;
  const lowerCand = candidate.toLowerCase();
  const suffixHits = [...wantedDisplays].filter((d) => {
    const ld = d.toLowerCase();
    return ld === lowerCand || ld.endsWith(`/${lowerCand}`) || lowerCand.endsWith(`/${ld}`);
  });
  if (suffixHits.length === 1) return suffixHits[0];

  const base = shortName(candidate).toLowerCase();
  const baseHits = [...wantedDisplays].filter((d) => shortName(d).toLowerCase() === base);
  if (baseHits.length === 1) return baseHits[0];

  return candidate;
}

function matchDbprojTextures(
  state: AnalyzedPackage,
  project: Record<string, unknown> | null,
  skeleton: Record<string, unknown>,
) {
  const wantedDisplays = collectSkeletonDisplayPaths(skeleton);
  const libraryDirs = extractProjectLibraryDirs(project);
  const matchedAtlases: Array<{ file: File; data: DbTextureAtlasData; image: File }> = [];
  const usedImages = new Set<File>();

  for (const texEntry of state.textures) {
    const available = state.images.filter((img) => !usedImages.has(img));
    const path = texEntry.data.imagePath || shortName(texEntry.file.name).replace(/\.json$/i, '.png');
    const img = findMatchingImage(available, path, texEntry.file, false)
      ?? (!texEntry.data.imagePath && state.textures.length === 1 && available.length === 1 ? available[0] : null);
    if (img) {
      usedImages.add(img);
      matchedAtlases.push({ file: texEntry.file, data: texEntry.data, image: img });
    }
  }

  const looseImages = state.images.filter((img) => !usedImages.has(img));
  return { matchedAtlases, looseImages, wantedDisplays, libraryDirs };
}

async function buildCombinedAtlas(
  matchedAtlases: Array<{ file?: File; data: DbTextureAtlasData; image: Blob; renamed?: Map<string, string> }>,
  looseImages: File[],
  atlasName: string,
  libraryDirs: string[],
  wantedDisplays: Set<string>,
  codecs: ImageCodecs = { decodeImage: decodeImageFileInBrowser, encodePng: encodePngInBrowser },
  skeleton?: Record<string, unknown>,
): Promise<{ texture: LibraryTexture; imageBlob: Blob } | null> {
  if (matchedAtlases.length === 0 && looseImages.length === 0) return null;
  if (matchedAtlases.length === 1 && looseImages.length === 0) {
    const { data, image, file } = matchedAtlases[0];
    const label = file && shortName(file.name).replace(/\.json$/i, '');
    const libraryGroups = libraryGroupsFor(data, data.SubTexture.map((s) => s.name), label);
    return { texture: { ...data, libraryGroups }, imageBlob: image };
  }

  const usedNames = new Set<string>();
  const usedGroups = new Set<string>();
  const libraryGroups: LibraryGroup[] = [];
  const sources: AtlasSource[] = [];
  const rasters = new Map<string, RasterImage>();

  for (const entry of matchedAtlases) {
    const pageRaster = await codecs.decodeImage(entry.image);
    const parsed = parseTextureAtlas(entry.data);
    const label = entry.file && shortName(entry.file.name).replace(/\.json$/i, '');
    const renamed = entry.renamed ?? new Map<string, string>();
    for (const source of libraryGroupsFor(entry.data, parsed.byName.keys(), label)) {
      const group = { name: allocateRegionName(usedGroups, source.name), regions: [] as string[] };
      libraryGroups.push(group);
      for (const original of source.regions) {
        const region = parsed.byName.get(original)!;
        const name = allocateRegionName(usedNames, original);
        if (name !== original) renamed.set(original, name);
        group.regions.push(name);
        const { x, y, width, height, frameX, frameY, frameWidth, frameHeight } = region;
        const swapped = region.rotate === 90 || region.rotate === 270;
        if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0
          || x + (swapped ? height : width) > pageRaster.width || y + (swapped ? width : height) > pageRaster.height) {
          throw new Error(`图集「${group.name}」的切片「${original}」超出图片范围`);
        }
        sources.push({ name, width, height, frameX, frameY, frameWidth, frameHeight });
        rasters.set(name, region.rotate || entry.data.pma
          ? extractSpineRegion(pageRaster, { ...region, frameX: 0, frameY: 0, frameWidth: width, frameHeight: height }, entry.data.pma)
          : cropRaster(pageRaster, x, y, width, height));
      }
    }
    // .dbproj 可用 textureName 区分不同图集的同名显示对象。无明确来源的引用沿用首份图集。
    if (label && renamed.size && Array.isArray(skeleton?.armature)) {
      for (const arm of skeleton.armature as DbArmatureData[]) {
        for (const skin of arm.skin ?? []) for (const slot of skin.slot ?? []) for (const display of slot.display ?? []) {
          if (!('textureName' in display) || typeof display.textureName !== 'string') continue;
          if (shortName(display.textureName).replace(/\.json$/i, '') !== label) continue;
          const replacement = renamed.get(display.path || display.name || '');
          if (replacement) display.path = replacement;
        }
      }
    }
  }

  for (const imgFile of looseImages) {
    const regionName = allocateRegionName(usedNames, resolveLooseImageRegionName(imgFile, libraryDirs, wantedDisplays));
    const raster = await codecs.decodeImage(imgFile);
    let loose = libraryGroups.find((group) => group.name === '散图');
    if (!loose) { loose = { name: '散图', regions: [] }; libraryGroups.push(loose); }
    loose.regions.push(regionName);
    sources.push({ name: regionName, width: raster.width, height: raster.height });
    rasters.set(regionName, raster);
  }

  if (sources.length === 0) return null;
  const packed = packAtlas(sources, { maxWidth: 2048, padding: 2 });
  const page: RasterImage = {
    width: Math.max(1, packed.width),
    height: Math.max(1, packed.height),
    rgba: new Uint8Array(Math.max(1, packed.width) * Math.max(1, packed.height) * 4),
  };
  for (const placement of packed.placements) {
    const sprite = rasters.get(placement.name);
    if (sprite) blitRaster(page, sprite, placement.x, placement.y);
  }
  const safeName = atlasName || 'atlas';
  const json = serializeTextureAtlas(packed, { imagePath: `${safeName}_tex.png`, name: safeName });
  const imageBlob = await codecs.encodePng(page);
  return { texture: { ...json, libraryGroups }, imageBlob };
}

/** 资源窗口一次导入所有散图与配对的纹理，完整校验后才交给调用方替换当前图集。 */
export async function loadLibraryAssets(
  files: File[], base: { data: DbTextureAtlasData; image: Blob } | null, codecs?: ImageCodecs,
) {
  const state = await analyzeFiles(files);
  if (state.errors.length) throw new Error(state.errors[0]);
  const invalid = state.fileRoles.find((entry) => entry.role !== 'image' && entry.role !== 'texture');
  if (invalid) throw new Error(`${invalid.name} 不是图片或纹理 JSON`);
  const { matchedAtlases, looseImages } = matchDbprojTextures(state, null, {});
  const missing = state.textures.find((tex) => !matchedAtlases.some((item) => item.file === tex.file));
  if (missing) throw new Error(`请同时选择 ${missing.file.name} 配套的图片 ${missing.data.imagePath || missing.file.name.replace(/\.json$/i, '.png')}`);
  const combined = await buildCombinedAtlas(
    base ? [base, ...matchedAtlases] : matchedAtlases, looseImages, base?.data.name || 'atlas', [], new Set(), codecs,
  );
  const old = new Set(base?.data.SubTexture.map((item) => item.name));
  const added = combined?.texture.libraryGroups?.flatMap((group) => group.regions.filter((name) => !old.has(name)));
  if (!combined || !added?.length) throw new Error('没有可导入的图片或切片');
  if (base?.data.imagePath) combined.texture.imagePath = base.data.imagePath;
  return { ...combined, added };
}

async function analyzeFiles(inputFiles: File[]): Promise<AnalyzedPackage> {
  const state: AnalyzedPackage = {
    fromZip: false,
    zipFileName: null,
    expandedFiles: [],
    fileRoles: [],
    errors: [],
    warnings: [],
    bonestudio: null,
    dbproj: null,
    dbbin: null,
    dbJson: null,
    spine: null,
    texture: null,
    textures: [],
    atlasFiles: [],
    images: [],
  };

  for (const file of inputFiles) {
    let maybeZip = isZipFile(file.name);
    let cachedBytes: Uint8Array | null = null;
    if (!maybeZip && !isJsonFile(file.name) && !isImageFile(file.name) && !isAtlasFile(file.name)) {
      cachedBytes = new Uint8Array(await file.arrayBuffer());
      if (isZipBytes(cachedBytes)) maybeZip = true;
    }
    if (maybeZip) {
      state.fromZip = true;
      state.zipFileName ??= shortName(file.name);
      try {
        const bytes = cachedBytes ?? new Uint8Array(await file.arrayBuffer());
        const entries = await extractZip(bytes);
        state.fileRoles.push({ name: file.name, role: 'zip', detail: `含 ${entries.length} 个文件` });
        for (const entry of entries) {
          state.expandedFiles.push(makeVirtualFile(entry.name, entry.data));
        }
      } catch (err) {
        state.fileRoles.push({ name: file.name, role: 'zip', detail: '解包失败' });
        state.errors.push(`ZIP 解包失败（${file.name}）：${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      state.expandedFiles.push(file);
    }
  }

  for (const file of state.expandedFiles) {
    const addSpine = async (json?: SpineJson) => {
      try {
        const io = await import('./spineFileImport');
        const loaded = await io.readSpineFile(file, json);
        state.spine ??= { file, loaded };
        const { version, data } = loaded.runtime;
        state.fileRoles.push({ name: file.name, role: 'skeleton', detail: `Spine ${data.version || version} · ${data.animations.length} 条动画` });
      } catch (error) {
        state.fileRoles.push({ name: file.name, role: 'ignored', detail: 'Spine 解析失败' });
        state.errors.push(`${file.name}：${error instanceof Error ? error.message : String(error)}`);
      }
    };
    if (/\.skel$/i.test(file.name)) {
      await addSpine();
      continue;
    }
    if (isImageFile(file.name)) {
      state.images.push(file);
      state.fileRoles.push({ name: file.name, role: 'image' });
      continue;
    }
    if (isAtlasFile(file.name)) {
      try {
        const pages = parseSpineAtlas(await file.text());
        const regionNames = new Set(pages.flatMap((p) => p.regions.map((r) => r.name)));
        state.atlasFiles.push({ file, regionCount: regionNames.size, regionNames });
        state.fileRoles.push({ name: file.name, role: 'atlas', detail: `${regionNames.size} 个区域` });
      } catch {
        state.fileRoles.push({ name: file.name, role: 'ignored', detail: 'Atlas 解析失败' });
        state.warnings.push(`${file.name} 解析失败，已忽略`);
      }
      continue;
    }
    if (isBinarySkeletonFile(file.name)) {
      try {
        const decoded = decodeDbbin(await file.arrayBuffer());
        const skeleton = decoded.json as Record<string, unknown>;
        const names = armatureNamesOf(skeleton);
        if (names.length === 0) {
          state.errors.push(`${file.name}：二进制骨架里没有元件`);
          state.fileRoles.push({ name: file.name, role: 'ignored', detail: '无元件' });
        } else {
          state.dbbin ??= { file, skeleton };
          state.fileRoles.push({ name: file.name, role: 'skeleton', detail: `DragonBones 二进制 · ${names.length} 个元件` });
        }
      } catch (err) {
        state.errors.push(`${file.name}：.dbbin 解码失败（${err instanceof Error ? err.message : String(err)}）`);
        state.fileRoles.push({ name: file.name, role: 'ignored', detail: '解码失败' });
      }
      continue;
    }
    if (isProjectFile(file.name)) {
      try {
        const result = parseDbproj(new Uint8Array(await file.arrayBuffer()));
        const project = result.data as Record<string, unknown> | undefined;
        const skeleton = project ? unwrapProjectSkeleton(project) : null;
        if (!project || !skeleton) {
          state.errors.push(`${file.name}：工程里没有可用的骨架（dragonBones.armature 缺失）`);
          state.fileRoles.push({ name: file.name, role: 'ignored', detail: '缺少骨架' });
        } else {
          state.dbproj ??= { file, project, skeleton };
          const names = armatureNamesOf(skeleton);
          state.fileRoles.push({ name: file.name, role: 'project', detail: `DragonBones 工程 · ${names.length} 个元件` });
          if (result.format === 'amf3' && result.complete === false) {
            state.warnings.push('这个 AMF3 工程只解出一部分，建议导入后另存为新工程');
          }
        }
      } catch (err) {
        state.errors.push(`${file.name}：.dbproj 解析失败（${err instanceof Error ? err.message : String(err)}）`);
        state.fileRoles.push({ name: file.name, role: 'ignored', detail: '解析失败' });
      }
      continue;
    }
    if (isJsonFile(file.name)) {
      let json: unknown;
      try {
        json = JSON.parse(await file.text());
      } catch {
        state.errors.push(`${file.name}：JSON 解析失败`);
        state.fileRoles.push({ name: file.name, role: 'ignored', detail: 'JSON 语法错误' });
        continue;
      }
      const kind = classifyJsonFile(json);
      if (kind === 'bonestudio') {
        const bundle = json as BoneStudioBundle;
        const names = armatureNamesOf(bundle.skeleton);
        if (names.length === 0) {
          state.errors.push(`${file.name}：BoneStudio 工程包里没有元件`);
          state.fileRoles.push({ name: file.name, role: 'ignored', detail: '无元件' });
        } else {
          state.bonestudio ??= { file, bundle };
          const hasImg = Boolean(bundle.images && Object.keys(bundle.images).length > 0);
          state.fileRoles.push({
            name: file.name,
            role: 'project',
            detail: `BoneStudio 工程包 · ${names.length} 个元件${hasImg ? '（含贴图）' : ''}`,
          });
        }
      } else if (kind === 'dragonbones') {
        const skeleton = json as Record<string, unknown>;
        const names = armatureNamesOf(skeleton);
        if (names.length === 0) {
          state.errors.push(`${file.name}：DragonBones 文件里没有元件`);
          state.fileRoles.push({ name: file.name, role: 'ignored', detail: '无元件' });
        } else {
          state.dbJson ??= { file, skeleton };
          state.fileRoles.push({ name: file.name, role: 'skeleton', detail: `DragonBones JSON · ${names.length} 个元件` });
        }
      } else if (kind === 'texture') {
        const tex = json as DbTextureAtlasData;
        state.texture ??= { file, data: tex };
        state.textures.push({ file, data: tex });
        state.fileRoles.push({ name: file.name, role: 'texture', detail: `${tex.SubTexture?.length ?? 0} 个切片` });
      } else if (kind === 'spine') {
        await addSpine(json as SpineJson);
      } else {
        state.fileRoles.push({ name: file.name, role: 'ignored', detail: '非支持的 JSON 格式' });
      }
      continue;
    }
    state.fileRoles.push({ name: file.name, role: 'ignored', detail: '不支持的格式' });
  }

  return state;
}

function selectPrimary(state: AnalyzedPackage): {
  innerFormat: Exclude<ImportPackageFormat, 'zip'>;
  primaryFile: File | null;
  armatureNames: string[];
  hasTexture: boolean;
  missingDbprojLibrary?: boolean;
  textureSummary?: string;
  imageSummary?: string;
  extraWarnings: string[];
} {
  const extraWarnings: string[] = [];

  if (state.bonestudio) {
    const { file, bundle } = state.bonestudio;
    const tex = bundle.textures?.[0] ?? state.texture?.data ?? null;
    const imgCount = Object.keys(bundle.images ?? {}).length;
    const hasEmbeddedImg = imgCount > 0;
    const hasImg = hasEmbeddedImg || state.images.length > 0;
    if (tex && !hasImg) extraWarnings.push('工程包里缺少内嵌贴图，可补充 .png 图片');
    return {
      innerFormat: 'bonestudio',
      primaryFile: file,
      armatureNames: armatureNamesOf(bundle.skeleton),
      hasTexture: Boolean(tex && hasImg),
      textureSummary: tex ? `内嵌图集（${tex.SubTexture?.length ?? 0} 个切片）` : undefined,
      imageSummary: hasEmbeddedImg ? `内嵌贴图（${imgCount} 张）` : state.images.length ? `${state.images.length} 张图片` : undefined,
      extraWarnings,
    };
  }

  if (state.dbproj) {
    const { file, project, skeleton } = state.dbproj;
    const { matchedAtlases, looseImages, wantedDisplays } = matchDbprojTextures(state, project, skeleton);
    const hasAtlas = matchedAtlases.length > 0;
    const hasLoose = looseImages.length > 0;
    const hasTexture = hasAtlas || hasLoose;
    const missingDbprojLibrary = !hasTexture && wantedDisplays.size > 0;
    if (missingDbprojLibrary) {
      extraWarnings.push('未找到配套贴图（library/ 目录下的图集或散图 PNG）：可点击「选择项目 / library 文件夹…」补充，或直接拖入整个工程文件夹');
    }
    const totalAtlasRegions = matchedAtlases.reduce((sum, entry) => sum + (entry.data.SubTexture?.length ?? 0), 0);
    const textureSummary = matchedAtlases.length > 1
      ? `${matchedAtlases.length} 份图集（共 ${totalAtlasRegions} 个切片）${hasLoose ? ` + ${looseImages.length} 张散图` : ''}`
      : matchedAtlases.length === 1
        ? `${shortName(matchedAtlases[0].file.name)}（${totalAtlasRegions} 个切片）${hasLoose ? ` + ${looseImages.length} 张散图` : ''}`
        : hasLoose
          ? `散图目录（${looseImages.length} 张 PNG，导入时自动打包）`
          : undefined;
    const imageSummary = matchedAtlases.length === 1 && !hasLoose
      ? shortName(matchedAtlases[0].image.name)
      : hasTexture
        ? `${matchedAtlases.length + looseImages.length} 张贴图`
        : undefined;
    return {
      innerFormat: 'db-proj',
      primaryFile: file,
      armatureNames: armatureNamesOf(skeleton),
      hasTexture,
      missingDbprojLibrary,
      textureSummary,
      imageSummary,
      extraWarnings,
    };
  }

  if (state.dbbin || state.dbJson) {
    const isBin = Boolean(state.dbbin);
    const chosen = state.dbbin ?? state.dbJson!;
    if (state.textures.length > 1) {
      const { matchedAtlases } = matchDbprojTextures(state, null, chosen.skeleton);
      for (const tex of state.textures) {
        if (!matchedAtlases.some((item) => item.file === tex.file)) {
          extraWarnings.push(`${tex.file.name} 缺少配套图片 ${tex.data.imagePath || ''}`);
        }
      }
      return {
        innerFormat: isBin ? 'db-bin' : 'db-json', primaryFile: chosen.file,
        armatureNames: armatureNamesOf(chosen.skeleton), hasTexture: matchedAtlases.length > 0,
        textureSummary: `${matchedAtlases.length} 份图集（共 ${matchedAtlases.reduce((n, a) => n + a.data.SubTexture.length, 0)} 个切片）`,
        imageSummary: `${matchedAtlases.length} 张贴图`, extraWarnings,
      };
    }
    const tex = state.texture?.data ?? null;
    const img = findMatchingImage(state.images, tex?.imagePath);
    if (!tex && !img) {
      extraWarnings.push('未检测到纹理文件（*_tex.json + *.png），导入后元件将复用当前项目图集或显示空白');
    } else if (!tex) {
      extraWarnings.push('已选图片但缺少纹理配置（*_tex.json），无法按切片裁切纹理');
    } else if (!img) {
      extraWarnings.push(`缺少纹理图片（期望 ${tex.imagePath || '*_tex.png'}），可点击「+ 补充文件」添加`);
    }
    return {
      innerFormat: isBin ? 'db-bin' : 'db-json',
      primaryFile: chosen.file,
      armatureNames: armatureNamesOf(chosen.skeleton),
      hasTexture: Boolean(tex && img),
      textureSummary: tex ? `${shortName(state.texture!.file.name)}（${tex.SubTexture?.length ?? 0} 个切片）` : undefined,
      imageSummary: img ? shortName(img.name) : undefined,
      extraWarnings,
    };
  }

  if (state.spine) {
    const { file, loaded } = state.spine;
    const needed = [...loaded.runtime.paths];
    const bestAtlas = state.atlasFiles.reduce<{ file: File; matched: number; total: number } | null>((best, entry) => {
      const matched = needed.filter((p) => entry.regionNames.has(p)).length;
      if (!best || matched > best.matched) return { file: entry.file, matched, total: entry.regionCount };
      return best;
    }, null);
    const hasAtlas = Boolean(bestAtlas && bestAtlas.matched > 0);
    const hasImages = state.images.length > 0;
    if (needed.length > 0 && !hasAtlas) {
      extraWarnings.push('未提供匹配的 .atlas 文件，将尝试按同名 PNG 匹配贴图');
    }
    if (needed.length > 0 && !hasImages) {
      extraWarnings.push('未提供 Spine 贴图图片（.png），导入后缺失部位将用透明占位');
    }
    return {
      innerFormat: 'spine',
      primaryFile: file,
      // convertSpineRuntime 产出的 armature 名固定为 'armature'，与运行时一致以便准确检出命名冲突
      armatureNames: ['armature'],
      hasTexture: needed.length > 0 && hasImages,
      textureSummary: bestAtlas
        ? `${shortName(bestAtlas.file.name)}（匹配 ${bestAtlas.matched}/${needed.length} 张贴图）`
        : undefined,
      imageSummary: hasImages ? `${state.images.length} 张图片` : undefined,
      extraWarnings,
    };
  }

  return {
    innerFormat: 'unknown',
    primaryFile: null,
    armatureNames: [],
    hasTexture: false,
    extraWarnings,
  };
}

function formatLabelOf(inner: Exclude<ImportPackageFormat, 'zip'>, fromZip: boolean, spineVersion?: string): string {
  const base = inner === 'bonestudio' ? 'BoneStudio 工程包'
    : inner === 'db-proj' ? 'DragonBones 工程 (.dbproj)'
      : inner === 'db-bin' ? 'DragonBones 二进制 (.dbbin)'
        : inner === 'db-json' ? 'DragonBones JSON'
          : inner === 'spine' ? `Spine ${spineVersion ?? ''}`.trim()
            : '未识别格式';
  return fromZip && inner !== 'unknown' ? `ZIP 数据包 · ${base}` : base;
}

/** 预检待导入文件集合：解包 ZIP、分类文件、提取元件清单并生成错误与警告。 */
export async function inspectImportFiles(files: File[]): Promise<ImportPackagePreview> {
  if (files.length === 0) {
    return {
      format: 'unknown',
      formatLabel: '未选择文件',
      primaryFileName: '',
      companionCount: 0,
      armatureNames: [],
      hasTexture: false,
      files: [],
      errors: [],
      warnings: [],
    };
  }

  const state = await analyzeFiles(files);
  const picked = selectPrimary(state);
  const errors = [...state.errors];
  const warnings = [...state.warnings, ...picked.extraWarnings];
  if (picked.innerFormat === 'spine' && state.spine?.loaded.features.length) {
    warnings.push(`该元件使用 ${state.spine.loaded.features.join('、')}，动画数据需导出 Spine。`);
  }

  if (picked.innerFormat === 'unknown' && errors.length === 0) {
    if (state.texture || state.images.length > 0 || state.atlasFiles.length > 0) {
      errors.push('缺少骨架数据文件（请选择 DragonBones、BoneStudio 或 Spine JSON / .skel）');
    } else {
      errors.push('不支持的文件格式（支持 DragonBones、Spine JSON / .skel、BoneStudio 工程包及 ZIP）');
    }
  }

  const format: ImportPackageFormat = picked.innerFormat === 'unknown'
    ? 'unknown'
    : (state.fromZip ? 'zip' : picked.innerFormat);
  const primaryFileName = state.fromZip && state.zipFileName
    ? state.zipFileName
    : (picked.primaryFile ? shortName(picked.primaryFile.name) : shortName(files[0].name));
  const companionCount = Math.max(0, files.length - 1);

  return {
    format,
    formatLabel: formatLabelOf(picked.innerFormat, state.fromZip, state.spine?.loaded.runtime.version),
    primaryFileName,
    companionCount,
    armatureNames: picked.armatureNames,
    hasTexture: picked.hasTexture,
    missingDbprojLibrary: picked.missingDbprojLibrary,
    textureSummary: picked.textureSummary,
    imageSummary: picked.imageSummary,
    files: state.fileRoles,
    errors,
    warnings,
  };
}

/** 将文件集合完整加载为可直接建 Player 或合并入当前项目的载荷。 */
export async function loadImportPackage(
  files: File[],
  options: { onProgress?: (done: number, total: number) => void; codecs?: ImageCodecs } = {},
): Promise<LoadedImportPackage> {
  if (files.length === 0) throw new Error('没有可导入的文件');

  const state = await analyzeFiles(files);
  const picked = selectPrimary(state);

  if (picked.innerFormat === 'unknown') {
    if (state.errors.length > 0) throw new Error(state.errors[0]);
    if (state.texture || state.images.length > 0 || state.atlasFiles.length > 0) {
      throw new Error('缺少骨架数据文件（请选择 DragonBones、BoneStudio 或 Spine JSON / .skel）');
    }
    throw new Error('不支持的文件格式');
  }

  const format: ImportPackageFormat = state.fromZip ? 'zip' : picked.innerFormat;
  const formatLabel = formatLabelOf(picked.innerFormat, state.fromZip, state.spine?.loaded.runtime.version);
  const warnings = [...state.warnings, ...picked.extraWarnings];
  const makeUrl = (blob: Blob | null): string | null => (
    blob && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(blob)
      : null
  );

  if (state.bonestudio) {
    const { file, bundle } = state.bonestudio;
    const texture = bundle.textures?.[0] ?? state.texture?.data ?? null;
    let imageBlob: Blob | null = null;
    if (bundle.images) {
      const wanted = texture?.imagePath;
      const rawUrl = (wanted && bundle.images[wanted]) || Object.values(bundle.images)[0];
      if (rawUrl) imageBlob = dataUrlToBlob(rawUrl);
    }
    if (!imageBlob) {
      imageBlob = findMatchingImage(state.images, texture?.imagePath);
    }
    const armatures = armatureNamesOf(bundle.skeleton);
    const projectName = deriveProjectName(
      file.name,
      typeof bundle.skeleton.name === 'string' ? bundle.skeleton.name : armatures[0],
    );
    return {
      format,
      formatLabel,
      skeleton: bundle.skeleton,
      texture,
      imageBlob,
      imageUrl: makeUrl(imageBlob),
      projectName,
      armatureNames: armatures,
      warnings,
    };
  }

  if (state.dbproj) {
    const { file, project, skeleton } = state.dbproj;
    const armatures = armatureNamesOf(skeleton);
    const projectName = deriveProjectName(file.name, armatures[0]);
    const rawInitial = typeof project.currentArmatureName === 'string'
      ? project.currentArmatureName
      : typeof project.currentArmature === 'string'
        ? project.currentArmature
        : undefined;
    const initialArmature = rawInitial && armatures.includes(rawInitial) ? rawInitial : undefined;
    const { matchedAtlases, looseImages, wantedDisplays, libraryDirs } = matchDbprojTextures(state, project, skeleton);
    const combined = (matchedAtlases.length > 0 || looseImages.length > 0)
      ? await buildCombinedAtlas(matchedAtlases, looseImages, projectName, libraryDirs, wantedDisplays, options.codecs, skeleton)
      : null;
    const texture = combined?.texture ?? null;
    const imageBlob = combined?.imageBlob ?? null;
    const hasTexture = Boolean(texture && imageBlob);
    return {
      format,
      formatLabel,
      skeleton,
      texture,
      imageBlob,
      imageUrl: makeUrl(imageBlob),
      project,
      projectName,
      initialArmature,
      missingDbprojLibrary: !hasTexture && wantedDisplays.size > 0,
      armatureNames: armatures,
      warnings,
    };
  }

  if (state.dbbin || state.dbJson) {
    const chosen = state.dbbin ?? state.dbJson!;
    const armatures = armatureNamesOf(chosen.skeleton);
    const docName = typeof chosen.skeleton.name === 'string' ? chosen.skeleton.name : armatures[0];
    const projectName = deriveProjectName(chosen.file.name, docName);
    const multi = state.textures.length > 1;
    const combined = multi ? await buildCombinedAtlas(
      matchDbprojTextures(state, null, chosen.skeleton).matchedAtlases, [], projectName, [], new Set(), options.codecs, chosen.skeleton,
    ) : null;
    const texture = multi ? combined?.texture ?? null : state.texture?.data ?? null;
    const imageFile = multi ? combined?.imageBlob ?? null : findMatchingImage(state.images, texture?.imagePath);
    return {
      format,
      formatLabel,
      skeleton: chosen.skeleton,
      texture,
      imageBlob: imageFile,
      imageUrl: makeUrl(imageFile),
      projectName,
      armatureNames: armatures,
      warnings,
    };
  }

  const spineEntry = state.spine!;
  const projectName = deriveProjectName(spineEntry.file.name, 'spine');
  const { importSpineFiles } = await import('./spineFileImport');
  const result = await importSpineFiles(spineEntry.file, state.expandedFiles, {
    name: projectName,
    loaded: spineEntry.loaded,
    onProgress: options.onProgress,
  });
  const imageBlob = result.imageUrl
    ? await fetch(result.imageUrl).then((r) => r.blob()).catch(() => null)
    : null;
  const skeleton = result.skeleton as unknown as Record<string, unknown>;
  return {
    format,
    formatLabel,
    skeleton,
    texture: result.texture,
    imageBlob,
    imageUrl: result.imageUrl,
    projectName: result.name,
    source: 'spine',
    armatureNames: armatureNamesOf(skeleton),
    warnings: [...state.warnings, ...result.warnings],
  };
}

function allocateRegionName(used: Set<string>, wanted: string): string {
  const base = wanted || 'image';
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  for (let i = 1; i < 10000; i++) {
    const candidate = `${base}_${i}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  const fallback = `${base}_${Date.now()}`;
  used.add(fallback);
  return fallback;
}

/**
 * 将导入数据的纹理图集一次性重打包合并到当前项目图集：
 * - 现有切片原样保留，绝不改名；
 * - 若新切片与现有切片重名，仅重命名新切片并同步改写 `incomingArmatures` 内的贴图引用；
 * - 整页一次 `packAtlas` + `blitRaster` + `encodePngInBrowser`，避免 O(N²) 逐张重打。
 */
export async function mergeIncomingTextureAtlas(params: {
  currentAtlas: ParsedAtlas | null;
  currentTexture?: DbTextureAtlasData | null;
  currentAtlasUrl: string | null;
  incomingTexture: DbTextureAtlasData;
  incomingImage: Blob;
  incomingArmatures: DbArmatureData[];
}): Promise<{
  atlas: ParsedAtlas;
  json: DbTextureAtlasData;
  pngBlob: Blob;
  renamedRegions: Map<string, string>;
}> {
  const { currentAtlas, currentAtlasUrl, incomingTexture, incomingImage, incomingArmatures } = params;

  const renamedRegions = new Map<string, string>();
  const pages = [];
  if (currentAtlas && currentAtlasUrl) {
    const data = params.currentTexture ?? {
      name: currentAtlas.name, imagePath: currentAtlas.imagePath, SubTexture: currentAtlas.regions,
    };
    pages.push({ data, image: await (await fetch(currentAtlasUrl)).blob() });
  }
  pages.push({ data: incomingTexture, image: incomingImage, renamed: renamedRegions });
  const combined = await buildCombinedAtlas(pages, [], currentAtlas?.name || incomingTexture.name || 'atlas', [], new Set());
  if (!combined) throw new Error('图集中没有可合并的切片');
  if (renamedRegions.size > 0) {
    remapArmatureRegionNames(incomingArmatures, renamedRegions);
  }

  const { texture: json, imageBlob: pngBlob } = combined;
  json.imagePath = currentAtlas?.imagePath || incomingTexture.imagePath || 'atlas_tex.png';

  return {
    atlas: parseTextureAtlas(json),
    json,
    pngBlob,
    renamedRegions,
  };
}

/** 为已打开的 `.dbproj` 工程补充加载 `library/` 文件夹内的图集或散图 PNG。 */
export async function loadDbprojLibraryFiles(
  files: File[],
  skeleton: Record<string, unknown>,
  project: Record<string, unknown> | null,
  projectName: string,
  codecs?: ImageCodecs,
): Promise<{
  texture: DbTextureAtlasData;
  imageBlob: Blob;
  imageUrl: string | null;
  regionCount: number;
} | null> {
  if (files.length === 0) return null;
  const state = await analyzeFiles(files);
  const { matchedAtlases, looseImages, wantedDisplays, libraryDirs } = matchDbprojTextures(state, project, skeleton);
  const combined = await buildCombinedAtlas(
    matchedAtlases,
    looseImages,
    projectName || 'project',
    libraryDirs,
    wantedDisplays,
    codecs,
  );
  if (!combined) return null;
  const imageUrl = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
    ? URL.createObjectURL(combined.imageBlob)
    : null;
  return {
    texture: combined.texture,
    imageBlob: combined.imageBlob,
    imageUrl,
    regionCount: combined.texture.SubTexture?.length ?? 0,
  };
}
