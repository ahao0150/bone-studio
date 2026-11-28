/**
 * 浏览器端跨项目对象剪贴板桥接层：
 * 1. `localStorage` + 内存镜像 + 同页/跨标签页同步（`storage` 与 `bonestudio-clipboard-change` 事件）；
 * 2. 复制时从当前图集裁出引用到的 `SubTexture` PNG（base64 dataURL）随载荷一起存储；
 * 3. 粘贴时把缺失或冲突的贴图一次性重打包合并进目标项目的纹理图集，返回 `renameMap`。
 */
import type { Player } from '../../core/player';
import {
  collectClipboardRegionNames,
  isObjectClipboardPayload,
  type ClipboardRegionAsset,
  type ObjectClipboardPayload,
} from '../../core/objectClipboard';
import { packAtlas, serializeTextureAtlas, type AtlasSource } from '../../core/export/atlas';
import { parseTextureAtlas, type TextureAtlas } from '../../core/parse/texture';
import { blitRaster, cropRaster, type RasterImage } from '../../core/raster';
import type { DbTextureAtlasData } from '../../core/types';
import { decodeImageFileInBrowser, encodePngInBrowser } from '../pngBrowser';

export const OBJECT_CLIPBOARD_STORAGE_KEY = 'bonestudio.objectClipboard';
export const OBJECT_CLIPBOARD_EVENT = 'bonestudio-clipboard-change';

let memoryClipboard: ObjectClipboardPayload | null = null;

function blobToPngDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('PNG 转 dataURL 失败'));
    reader.readAsDataURL(blob);
  });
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

export function writeSharedObjectClipboard(payload: ObjectClipboardPayload): { persisted: boolean } {
  memoryClipboard = payload;
  let persisted = false;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(OBJECT_CLIPBOARD_STORAGE_KEY, JSON.stringify(payload));
      persisted = true;
    } catch {
      persisted = false;
    }
    try {
      window.dispatchEvent(new CustomEvent(OBJECT_CLIPBOARD_EVENT));
    } catch {
      // ignore
    }
    try {
      void navigator.clipboard?.writeText?.(JSON.stringify(payload)).catch(() => undefined);
    } catch {
      // ignore permission denial
    }
  }
  return { persisted };
}

export function readSharedObjectClipboard(): ObjectClipboardPayload | null {
  let stored: ObjectClipboardPayload | null = null;
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(OBJECT_CLIPBOARD_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (isObjectClipboardPayload(parsed)) stored = parsed;
      }
    } catch {
      stored = null;
    }
  }
  if (memoryClipboard && stored) {
    return memoryClipboard.copiedAt >= stored.copiedAt ? memoryClipboard : stored;
  }
  return memoryClipboard ?? stored;
}

export function describeClipboardPayload(payload: ObjectClipboardPayload | null): string | null {
  if (!payload) return null;
  if (payload.kind === 'bone') {
    const root = payload.rootBones?.[0] ?? payload.bones?.[0]?.name ?? 'bone';
    const count = payload.bones?.length ?? 1;
    return count > 1 ? `骨骼 ${root}（共 ${count} 根）` : `骨骼 ${root}`;
  }
  if (payload.kind === 'slot') {
    const first = payload.slots?.[0]?.name ?? 'slot';
    const count = payload.slots?.length ?? 1;
    return count > 1 ? `插槽 ${first}（共 ${count} 个）` : `插槽 ${first}`;
  }
  const displayName = payload.display?.path ?? payload.display?.name ?? payload.sourceSlotName ?? 'display';
  return `显示对象 ${displayName}`;
}

/** 从源项目的纹理图集中裁出剪贴板载荷引用的切片并编码为 PNG dataURL。 */
export async function attachClipboardRegions(
  payload: ObjectClipboardPayload,
  player: Player,
  atlasUrl: string | null,
): Promise<ObjectClipboardPayload> {
  const names = collectClipboardRegionNames(payload);
  if (names.length === 0 || !player.atlas || !atlasUrl) return payload;

  let baseRaster: RasterImage;
  try {
    const blob = await (await fetch(atlasUrl)).blob();
    baseRaster = await decodeImageFileInBrowser(blob);
  } catch {
    return payload;
  }

  const regions: ClipboardRegionAsset[] = [];
  for (const name of names) {
    const region = player.atlas.byName.get(name);
    if (!region || region.width <= 0 || region.height <= 0) continue;
    try {
      const cropped = cropRaster(baseRaster, region.x, region.y, region.width, region.height);
      const pngBlob = await encodePngInBrowser(cropped);
      const pngDataUrl = await blobToPngDataUrl(pngBlob);
      regions.push({
        name: region.name,
        width: region.width,
        height: region.height,
        frameX: region.frameX,
        frameY: region.frameY,
        frameWidth: region.frameWidth,
        frameHeight: region.frameHeight,
        pngDataUrl,
      });
    } catch {
      // skip failing region
    }
  }
  return { ...payload, regions };
}

/** 将剪贴板里的切片一次性合并并重打包进目标项目的图集（若无需新增切片则返回 null）。 */
export async function mergeClipboardRegionsIntoAtlas(params: {
  targetAtlas: TextureAtlas | null;
  targetAtlasUrl: string | null;
  regions: ClipboardRegionAsset[];
  sameProject: boolean;
}): Promise<{
  atlas: TextureAtlas;
  json: DbTextureAtlasData;
  pngBlob: Blob;
  renameMap: Map<string, string>;
} | null> {
  const { targetAtlas, targetAtlasUrl, regions, sameProject } = params;
  const incoming = regions.filter((entry) => {
    if (!entry.pngDataUrl) return false;
    if (sameProject && targetAtlas?.byName.has(entry.name)) return false;
    return true;
  });
  if (incoming.length === 0) return null;

  const baseRaster: RasterImage | null = (targetAtlas && targetAtlasUrl)
    ? await decodeImageFileInBrowser(await (await fetch(targetAtlasUrl)).blob()).catch(() => null)
    : null;

  const usedNames = new Set<string>();
  const sources: AtlasSource[] = [];
  const rasters = new Map<string, RasterImage>();
  const renameMap = new Map<string, string>();

  if (targetAtlas && baseRaster) {
    for (const region of targetAtlas.regions) {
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

  for (const entry of incoming) {
    const blob = entry.pngDataUrl ? dataUrlToBlob(entry.pngDataUrl) : null;
    if (!blob) continue;
    const raster = await decodeImageFileInBrowser(blob);
    const finalName = allocateRegionName(usedNames, entry.name);
    if (finalName !== entry.name) renameMap.set(entry.name, finalName);
    sources.push({
      name: finalName,
      width: raster.width,
      height: raster.height,
      frameX: entry.frameX,
      frameY: entry.frameY,
      frameWidth: entry.frameWidth,
      frameHeight: entry.frameHeight,
    });
    rasters.set(finalName, raster);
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

  const json = serializeTextureAtlas(packed, {
    imagePath: targetAtlas?.imagePath || 'atlas_tex.png',
    name: targetAtlas?.name || 'atlas',
  });
  const pngBlob = await encodePngInBrowser(page);

  return {
    atlas: parseTextureAtlas(json),
    json,
    pngBlob,
    renameMap,
  };
}
