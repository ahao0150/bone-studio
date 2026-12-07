/**
 * 浏览器端 Spine 导入：同批选中的 Spine JSON + `.atlas` + png 图集页 → DB 骨架/图集。
 *
 * - atlas 只取「覆盖贴图路径最多」的一份（404 占位的 .atlas 解析出 0 个区域，自然淘汰）。
 * - 每个贴图按区域从图集页裁出来、转正、补透明边，再重打成一张 DB 图集。
 * - spine-core 动态 import，入口 chunk 不增长。
 */
import type { DbSkeletonData, DbTextureAtlasData } from '../core/types';
import type { RasterImage } from '../core/raster';
import { blitRaster } from '../core/raster';
import { packAtlas, serializeTextureAtlas } from '../core/export/atlas';
import { parseSpineAtlas, type SpineAtlasPage, type TextureRegion } from '../core/parse/texture';
import type { SpineJson } from '../core/import/spineCommon';
import { extractSpineRegion } from '../core/import/spineAtlasImage';
import { convertLoadedSpine } from '../core/import/spineConvert';
import { inspectSpineFeatures } from '../core/import/spineFeatures';
import { readNativeSpineRuntime, type NativeSpineRuntime } from '../core/import/spineNative/runtime';
import { SPINE_FEATURES, spineInputVersion, type SpineInput } from '../core/import/spineSource';
import { isAtlasFile, isImageFile } from './fileTypes';
import { getRelativePath } from './folderFiles';
import { decodeImageFileInBrowser, encodePngInBrowser } from './pngBrowser';

export interface SpineImportOptions {
  name?: string;
  fps?: number;
  onProgress?: (done: number, total: number) => void;
  loaded?: LoadedSpineFile;
}

export interface SpineImportResult {
  name: string;
  skeleton: DbSkeletonData;
  texture: DbTextureAtlasData;
  /** 重打包后的图集页（blob URL，调用方负责 revoke） */
  imageUrl: string;
  regions: number;
  animations: number;
  frames: number;
  warnings: string[];
}

const EMPTY: RasterImage = { width: 4, height: 4, rgba: new Uint8Array(64) };
const baseName = (p: string) => p.replace(/^.*[/\\]/, '').toLowerCase();

const inspected = new WeakMap<File, Promise<LoadedSpineFile>>();
type LoadedSpineFile = { input: SpineInput; runtime: NativeSpineRuntime; features: string[] };

export function readSpineFile(file: File, json?: SpineJson): Promise<LoadedSpineFile> {
  const cached = inspected.get(file);
  if (cached) return cached;
  const loading = (async () => {
    const input = json ?? (/\.skel$/i.test(file.name) ? new Uint8Array(await file.arrayBuffer()) : JSON.parse(await file.text()) as SpineJson);
    void spineInputVersion(input);
    const runtime = readNativeSpineRuntime(input);
    const features = Array.from(inspectSpineFeatures(runtime, input), (key) => SPINE_FEATURES[key]);
    return { input, runtime, features };
  })();
  inspected.set(file, loading);
  return loading;
}

export async function importSpineFiles(
  skeletonFile: File,
  extraFiles: File[],
  options: SpineImportOptions = {},
): Promise<SpineImportResult> {
  const { input, runtime } = options.loaded ?? await readSpineFile(skeletonFile);
  const name = options.name ?? skeletonFile.name.replace(/\.(json|skel)$/i, '');
  const warnings: string[] = [];
  const textures = [...runtime.paths];
  if (!textures.length) warnings.push('骨架里没有可显示的贴图');

  // 1) 选覆盖最多的 .atlas
  const required = new Set(textures);
  const atlases = await Promise.all(extraFiles.filter((f) => isAtlasFile(f.name)).map(async (file) => {
    const pages = parseSpineAtlas(await file.text());
    return { pages, score: new Set(pages.flatMap((p) => p.regions.filter((r) => required.has(r.name)).map((r) => r.name))).size };
  }));
  atlases.sort((a, b) => b.score - a.score);
  const pageOf = new Map<string, { page: SpineAtlasPage; region: TextureRegion }>();
  for (const { pages } of atlases) for (const page of pages) for (const region of page.regions) {
    if (required.has(region.name) && !pageOf.has(region.name)) pageOf.set(region.name, { page, region });
  }

  // 2) PNG 解码缓存（占位/损坏的 png 记为 null）
  const pngFiles = extraFiles.filter((f) => isImageFile(f.name));
  const decoded = new Map<File, RasterImage | null>();
  const decode = async (file: File): Promise<RasterImage | null> => {
    if (!decoded.has(file)) {
      decoded.set(file, await decodeImageFileInBrowser(file).catch(() => null));
    }
    return decoded.get(file) ?? null;
  };
  const findPng = (wanted: string): File | undefined => {
    const path = wanted.replace(/\\/g, '/').toLowerCase().replace(/^\.\//, '');
    if (path.includes('/')) {
      const matching = pngFiles.find((file) => {
        const candidate = `/${getRelativePath(file).replace(/\\/g, '/').toLowerCase()}`;
        return candidate.endsWith(`/${path}`) || candidate.replace(/\.(png|jpe?g|webp)$/i, '').endsWith(`/${path}`);
      });
      if (matching) return matching;
    }
    const b = baseName(wanted);
    return pngFiles.find((f) => baseName(f.name) === b) ?? pngFiles.find((f) => baseName(f.name).replace(/\.(png|jpe?g|webp)$/i, '') === b);
  };

  // 2.5) 快速路径：单页图集直接零拷贝复用原 PNG，跳过整张解码与重打包。
  // PMA（预乘 alpha）、裁剪偏移（trim）与 90 度旋转都只影响采样参数（纹理的 alphaMode 与 UV），
  // 不需要在 JS 里逐像素重排，因此不再作为排除条件。
  const firstAtlas = atlases[0];
  const singlePage = firstAtlas && firstAtlas.pages.length === 1 ? firstAtlas.pages[0] : null;
  const singlePng = singlePage ? (findPng(singlePage.imagePath) ?? (pngFiles.length === 1 ? pngFiles[0] : undefined)) : undefined;
  const allCoveredBySingle = Boolean(
    singlePage && singlePng && textures.length > 0 && textures.every((path) => {
      const hit = pageOf.get(path);
      return Boolean(hit && hit.page === singlePage);
    }),
  );
  if (allCoveredBySingle && singlePage && singlePng) {
    const texture: DbTextureAtlasData = {
      name,
      imagePath: singlePage.imagePath || `${name}_tex.png`,
      width: singlePage.width || undefined,
      height: singlePage.height || undefined,
      ...(singlePage.pma ? { pma: true } : {}),
      SubTexture: textures.map((path) => {
        const r = pageOf.get(path)!.region;
        return {
          name: path,
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
          ...(r.rotate ? { rotate: r.rotate } : {}),
          ...(r.frameX ? { frameX: r.frameX } : {}),
          ...(r.frameY ? { frameY: r.frameY } : {}),
          ...(r.frameWidth ? { frameWidth: r.frameWidth } : {}),
          ...(r.frameHeight ? { frameHeight: r.frameHeight } : {}),
        };
      }),
    };
    const imageUrl = URL.createObjectURL(singlePng);
    try {
      const result = convertLoadedSpine(runtime, input, (path) => {
        const r = pageOf.get(path)?.region;
        return r ? { width: r.frameWidth || r.width, height: r.frameHeight || r.height } : undefined;
      }, { name, fps: options.fps, onProgress: options.onProgress });
      return {
        name, skeleton: result.ske, texture, imageUrl,
        regions: textures.length, animations: result.animations, frames: result.frames,
        warnings: [...warnings, ...result.warnings],
      };
    } catch (error) {
      URL.revokeObjectURL(imageUrl);
      throw error;
    }
  }

  // 3) 逐张贴图还原（多页 / PMA / 带透明裁切 / 散图回退重打包）
  const images: Array<{ name: string; img: RasterImage }> = [];
  const missing: string[] = [];
  for (const path of textures) {
    let img: RasterImage | null = null;
    const hit = pageOf.get(path);
    if (hit) {
      const pagesWithFile = findPng(hit.page.imagePath) ?? (pngFiles.length === 1 ? pngFiles[0] : undefined);
      const pageRaster = pagesWithFile ? await decode(pagesWithFile) : null;
      if (pageRaster) img = extractSpineRegion(pageRaster, hit.region, hit.page.pma);
    }
    if (!img) {
      const direct = findPng(path);
      const raster = direct ? await decode(direct) : null;
      if (raster) img = raster;
    }
    if (!img) {
      missing.push(path);
      img = EMPTY;
    }
    images.push({ name: path, img });
  }
  if (missing.length) {
    const head = missing.slice(0, 3).join('、');
    warnings.push(`缺少 ${missing.length} 张贴图（${head}${missing.length > 3 ? ' 等' : ''}）`);
  }

  // 4) 重打包成一张 DB 图集
  const packed = packAtlas(images.map((i) => ({ name: i.name, width: i.img.width, height: i.img.height })), { padding: 2, maxWidth: 2048 });
  const pageRaster: RasterImage = { width: packed.width, height: packed.height, rgba: new Uint8Array(packed.width * packed.height * 4) };
  packed.placements.forEach((p, i) => { const src = images[i]?.img; if (src) blitRaster(pageRaster, src, p.x, p.y); });
  const texture = serializeTextureAtlas(packed, { imagePath: `${name}_tex.png`, name });
  const imageUrl = URL.createObjectURL(await encodePngInBrowser(pageRaster));

  try {
    // 5) 动态加载官方运行时并转换
    const dimensions = new Map(images.map((i) => [i.name, i.img]));
    const result = convertLoadedSpine(runtime, input, (path) => dimensions.get(path), {
      name, fps: options.fps, onProgress: options.onProgress,
    });
    return {
      name, skeleton: result.ske, texture, imageUrl,
      regions: images.length, animations: result.animations, frames: result.frames,
      warnings: [...warnings, ...result.warnings],
    };
  } catch (error) {
    URL.revokeObjectURL(imageUrl);
    throw error;
  }
}
