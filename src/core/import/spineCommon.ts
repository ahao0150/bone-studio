/**
 * Spine JSON 结构和转换中共用的格式工具。
 */
import type * as SpineTypes from '@esotericsoftware/spine-core';

export type SpineModule = typeof SpineTypes;

export interface SpineAttachment {
  type?: string;
  path?: string;
  [key: string]: unknown;
}

export interface SpineSkin {
  name?: string;
  attachments?: Record<string, Record<string, SpineAttachment>>;
}

export interface SpineBoneJson {
  name: string;
  parent?: string;
  length?: number;
  x?: number;
  y?: number;
  rotation?: number;
  shearY?: number;
  scaleX?: number;
  scaleY?: number;
  inherit?: string;
  transform?: string;
}

export interface SpineJson {
  skeleton?: { spine?: string; width?: number; height?: number; fps?: number };
  bones?: SpineBoneJson[];
  slots?: Array<{ name: string; bone: string; attachment?: string; color?: string; blend?: string }>;
  skins?: SpineSkin[] | Record<string, Record<string, Record<string, SpineAttachment>>>;
  animations?: Record<string, unknown>;
}

/** 兼容 Spine 3.x 对象形态 `skins: { default: { slot: { att } } }` 与 Spine 4.x 数组形态 `[{ name, attachments }]`。 */
export function normalizeSpineSkins(skins: SpineJson['skins']): SpineSkin[] {
  if (!skins) return [];
  if (Array.isArray(skins)) return skins;
  if (typeof skins === 'object') {
    return Object.entries(skins).map(([name, attachments]) => ({ name, attachments }));
  }
  return [];
}

export const r2 = (v: number) => {
  const n = Math.round(v * 100) / 100;
  return Object.is(n, -0) ? 0 : n;
};

export function inheritFlags(mode: string): Record<string, boolean> {
  switch (mode) {
    case 'onlyTranslation': return { inheritRotation: false, inheritScale: false };
    case 'noRotationOrReflection': return { inheritRotation: false };
    case 'noScale': case 'noScaleOrReflection': return { inheritScale: false };
    default: return {};
  }
}

/** skins 里真正需要贴图的附件（region 缺省类型也算；boundingbox/clipping/path/point 跳过），返回 `path ?? name`，去重保序。 */
export function collectTextureAttachments(sk: SpineJson): Array<{ name: string; path: string; attachment: SpineAttachment }> {
  const out: Array<{ name: string; path: string; attachment: SpineAttachment }> = [];
  const seen = new Set<string>();
  for (const skin of normalizeSpineSkins(sk.skins)) {
    for (const as of Object.values(skin.attachments ?? {})) {
      for (const [name, att] of Object.entries(as)) {
        const type = att.type ?? 'region';
        if (type !== 'region' && type !== 'mesh' && type !== 'linkedmesh') continue;
        const path = att.path ?? name;
        if (seen.has(path)) continue;
        seen.add(path);
        out.push({ name, path, attachment: att });
      }
    }
  }
  return out;
}

/** 合成 spine-core 用的图集文本：每张贴图一页、区域占满整页。 */
export function synthAtlasText(images: Array<{ path: string; width: number; height: number }>): string {
  return images
    .map((p) => `${p.path}.png\nsize:${p.width},${p.height}\nfilter:Linear,Linear\n${p.path}\nbounds:0,0,${p.width},${p.height}\n`)
    .join('\n');
}
