/**
 * 统一导入包解析与纹理合并层：同时服务「打开项目…」、窗口拖拽与「导入数据到项目」弹窗。
 *
 * 支持格式：
 * - DragonBones JSON (`*_ske.json` + 可选 `*_tex.json` + `.png`)
 * - DragonBones 二进制 (`*_ske.dbbin` + 可选 `*_tex.json` + `.png`)
 * - DragonBones 工程 (`.dbproj`，JSON 或 AMF3 + 可选纹理)
 * - BoneStudio 自包含工程包 (`.bonestudio.json`，内嵌骨架、图集与贴图 dataURL)
 * - Spine 4.x JSON (+ `.atlas` + `.png`，自动转换并烘焙动画；3.x 对象型 skins 兼容归一化)
 * - ZIP 数据包 (`.zip`，自动解包 STORE / DEFLATE 后走同一识别管线)
 */
import type { DbArmatureData, DbTextureAtlasData } from '../core/types';
import { remapArmatureRegionNames } from '../core/armatureEdit';
import { packAtlas, serializeTextureAtlas, type AtlasSource } from '../core/export/atlas';
import { collectTextureAttachments, type SpineJson } from '../core/import/spineCommon';
import { classifyJsonFile } from '../core/import/spineDetect';
import { decodeDbbin } from '../core/parse/dbbinDecode';
import { parseSpineAtlas, parseTextureAtlas, type TextureAtlas } from '../core/parse/texture';
import { extractZip, isZipBytes } from '../core/parse/zip';
import { parseDbproj, unwrapProjectSkeleton } from '../core/project/dbproj';
import { blitRaster, cropRaster, type RasterImage } from '../core/raster';
import {
  isAtlasFile, isBinarySkeletonFile, isImageFile, isJsonFile, isProjectFile, isZipFile,
} from './fileTypes';
import { decodeImageFileInBrowser, encodePngInBrowser } from './pngBrowser';

export type ParsedAtlas = TextureAtlas;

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
  source?: 'spine';
  armatureNames: string[];
  warnings: string[];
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
  spine: { file: File; json: SpineJson } | null;
  texture: { file: File; data: DbTextureAtlasData } | null;
  atlasFiles: Array<{ file: File; regionCount: number; regionNames: Set<string> }>;
  images: File[];
}

const shortName = (p: string) => p.replace(/^.*[/\\]/, '');

function deriveProjectName(filename: string, fallback?: string): string {
  const clean = shortName(filename)
    .replace(/\.bonestudio\.json$/i, '')
    .replace(/(_ske)?\.(json|dbbin|dbproj|zip)$/i, '')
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

function findMatchingImage(images: File[], wantedPath?: string): File | null {
  if (images.length === 0) return null;
  if (wantedPath) {
    const target = shortName(wantedPath).toLowerCase();
    const hit = images.find((f) => shortName(f.name).toLowerCase() === target);
    if (hit) return hit;
  }
  return images[images.length - 1];
}

function makeVirtualFile(name: string, data: Uint8Array): File {
  const type = isJsonFile(name) ? 'application/json'
    : isImageFile(name) ? 'image/png'
      : isAtlasFile(name) ? 'text/plain'
        : 'application/octet-stream';
  return new File([data as unknown as BlobPart], name, { type });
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
        state.fileRoles.push({ name: file.name, role: 'texture', detail: `${tex.SubTexture?.length ?? 0} 个切片` });
      } else if (kind === 'spine') {
        const sk = json as SpineJson;
        state.spine ??= { file, json: sk };
        const ver = sk.skeleton?.spine ? ` ${sk.skeleton.spine}` : '';
        const animCount = Object.keys(sk.animations ?? {}).length;
        state.fileRoles.push({ name: file.name, role: 'skeleton', detail: `Spine${ver} · ${animCount} 条动画` });
        if (sk.skins && !Array.isArray(sk.skins)) {
          state.warnings.push('检测到 Spine 3.x 对象型皮肤，将自动兼容转换（部分旧版动画曲线可能需在 Spine 4.x 重新导出）');
        }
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
    const { file, skeleton } = state.dbproj;
    const tex = state.texture?.data ?? null;
    const img = findMatchingImage(state.images, tex?.imagePath);
    if (!tex || !img) {
      extraWarnings.push('.dbproj 不含纹理图集：若需显示贴图，请同时补充 *_tex.json 与 *.png');
    }
    return {
      innerFormat: 'db-proj',
      primaryFile: file,
      armatureNames: armatureNamesOf(skeleton),
      hasTexture: Boolean(tex && img),
      textureSummary: tex ? `${shortName(state.texture!.file.name)}（${tex.SubTexture?.length ?? 0} 个切片）` : undefined,
      imageSummary: img ? shortName(img.name) : undefined,
      extraWarnings,
    };
  }

  if (state.dbbin || state.dbJson) {
    const isBin = Boolean(state.dbbin);
    const chosen = state.dbbin ?? state.dbJson!;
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
    const { file, json } = state.spine;
    const needed = collectTextureAttachments(json).map((t) => t.path);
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

function formatLabelOf(inner: Exclude<ImportPackageFormat, 'zip'>, fromZip: boolean, spineIs3x = false): string {
  const base = inner === 'bonestudio' ? 'BoneStudio 工程包'
    : inner === 'db-proj' ? 'DragonBones 工程 (.dbproj)'
      : inner === 'db-bin' ? 'DragonBones 二进制 (.dbbin)'
        : inner === 'db-json' ? 'DragonBones JSON'
          : inner === 'spine' ? (spineIs3x ? 'Spine 3.x（兼容）' : 'Spine 4.x')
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

  if (picked.innerFormat === 'unknown' && errors.length === 0) {
    if (state.texture || state.images.length > 0 || state.atlasFiles.length > 0) {
      errors.push('缺少骨架数据文件（请选择 *_ske.json、*.dbbin、*.dbproj、.bonestudio.json 或 Spine .json）');
    } else {
      errors.push('不支持的文件格式（当前支持 DragonBones JSON/DBBIN/DBPROJ/ZIP、Spine 4.x JSON 与 BoneStudio 工程包）');
    }
  }

  const spineIs3x = Boolean(state.spine?.json.skins && !Array.isArray(state.spine.json.skins));
  const format: ImportPackageFormat = picked.innerFormat === 'unknown'
    ? 'unknown'
    : (state.fromZip ? 'zip' : picked.innerFormat);
  const primaryFileName = state.fromZip && state.zipFileName
    ? state.zipFileName
    : (picked.primaryFile ? shortName(picked.primaryFile.name) : shortName(files[0].name));
  const companionCount = Math.max(0, files.length - 1);

  return {
    format,
    formatLabel: formatLabelOf(picked.innerFormat, state.fromZip, spineIs3x),
    primaryFileName,
    companionCount,
    armatureNames: picked.armatureNames,
    hasTexture: picked.hasTexture,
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
  options: { onProgress?: (done: number, total: number) => void } = {},
): Promise<LoadedImportPackage> {
  if (files.length === 0) throw new Error('没有可导入的文件');

  const state = await analyzeFiles(files);
  const picked = selectPrimary(state);

  if (picked.innerFormat === 'unknown') {
    if (state.errors.length > 0) throw new Error(state.errors[0]);
    if (state.texture || state.images.length > 0 || state.atlasFiles.length > 0) {
      throw new Error('缺少骨架数据文件（请选择 *_ske.json、*.dbbin、*.dbproj、.bonestudio.json 或 Spine .json）');
    }
    throw new Error('不支持的文件格式');
  }

  const spineIs3x = Boolean(state.spine?.json.skins && !Array.isArray(state.spine.json.skins));
  const format: ImportPackageFormat = state.fromZip ? 'zip' : picked.innerFormat;
  const formatLabel = formatLabelOf(picked.innerFormat, state.fromZip, spineIs3x);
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
    const texture = state.texture?.data ?? null;
    const imageFile = findMatchingImage(state.images, texture?.imagePath);
    const armatures = armatureNamesOf(skeleton);
    return {
      format,
      formatLabel,
      skeleton,
      texture,
      imageBlob: imageFile,
      imageUrl: makeUrl(imageFile),
      project,
      projectName: deriveProjectName(file.name, armatures[0]),
      armatureNames: armatures,
      warnings,
    };
  }

  if (state.dbbin || state.dbJson) {
    const chosen = state.dbbin ?? state.dbJson!;
    const texture = state.texture?.data ?? null;
    const imageFile = findMatchingImage(state.images, texture?.imagePath);
    const armatures = armatureNamesOf(chosen.skeleton);
    const docName = typeof chosen.skeleton.name === 'string' ? chosen.skeleton.name : armatures[0];
    return {
      format,
      formatLabel,
      skeleton: chosen.skeleton,
      texture,
      imageBlob: imageFile,
      imageUrl: makeUrl(imageFile),
      projectName: deriveProjectName(chosen.file.name, docName),
      armatureNames: armatures,
      warnings,
    };
  }

  // Spine 4.x（含 3.x 皮肤兼容）
  const spineEntry = state.spine!;
  const projectName = deriveProjectName(spineEntry.file.name, 'spine');
  const { importSpineFiles } = await import('./spineFileImport');
  const result = await importSpineFiles(spineEntry.file, state.expandedFiles, {
    name: projectName,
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

  const baseRaster: RasterImage | null = (currentAtlas && currentAtlasUrl)
    ? await decodeImageFileInBrowser(await (await fetch(currentAtlasUrl)).blob())
    : null;
  const incomingRaster = await decodeImageFileInBrowser(incomingImage);
  const incomingParsed = parseTextureAtlas(incomingTexture);

  const usedNames = new Set<string>();
  const sources: AtlasSource[] = [];
  const rasters = new Map<string, RasterImage>();
  const renamedRegions = new Map<string, string>();

  if (currentAtlas && baseRaster) {
    for (const region of currentAtlas.regions) {
      usedNames.add(region.name);
      sources.push({
        name: region.name,
        width: region.width,
        height: region.height,
        frameX: region.frameX,
        frameY: region.frameY,
        frameWidth: region.frameWidth,
        frameHeight: region.frameHeight,
      });
      rasters.set(region.name, cropRaster(baseRaster, region.x, region.y, region.width, region.height));
    }
  }

  for (const region of incomingParsed.regions) {
    const finalName = allocateRegionName(usedNames, region.name);
    if (finalName !== region.name) {
      renamedRegions.set(region.name, finalName);
    }
    sources.push({
      name: finalName,
      width: region.width,
      height: region.height,
      frameX: region.frameX,
      frameY: region.frameY,
      frameWidth: region.frameWidth,
      frameHeight: region.frameHeight,
    });
    rasters.set(finalName, cropRaster(incomingRaster, region.x, region.y, region.width, region.height));
  }

  if (renamedRegions.size > 0) {
    remapArmatureRegionNames(incomingArmatures, renamedRegions);
  }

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

  const json = serializeTextureAtlas(packed, {
    imagePath: currentAtlas?.imagePath || incomingTexture.imagePath || 'atlas_tex.png',
    name: currentAtlas?.name || incomingTexture.name || 'atlas',
  });
  const pngBlob = await encodePngInBrowser(page);

  return {
    atlas: parseTextureAtlas(json),
    json,
    pngBlob,
    renamedRegions,
  };
}
