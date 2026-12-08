import type { DbArmatureData } from '../types';
import { inspectSpineFeatures } from './spineFeatures';
import { getCachedSpineRuntime, registerSpineRuntime } from './spineNative/cache';
import { readNativeSpineRuntime } from './spineNative/runtime';
import { decodeSpineSource, spineProjectionRevision, type SpineFeature, type SpineSource, type SpineVersion } from './spineSource';

export type SpineConstraintKind = 'transform' | 'path' | 'physics' | 'slider';
export type SpineSequenceMode = 'hold' | 'once' | 'loop' | 'pingpong' | 'onceReverse' | 'loopReverse' | 'pingpongReverse';

export interface SpineJsonDoc {
  skeleton?: Record<string, unknown>;
  bones?: Array<Record<string, unknown>>;
  slots?: Array<Record<string, unknown>>;
  skins?: Record<string, Record<string, Record<string, Record<string, unknown>>>> | Array<{ name: string; attachments?: Record<string, Record<string, Record<string, unknown>>>; bones?: string[]; constraints?: string[] }>;
  ik?: Array<Record<string, unknown>>;
  transform?: Array<Record<string, unknown>>;
  path?: Array<Record<string, unknown>>;
  physics?: Array<Record<string, unknown>>;
  constraints?: Array<Record<string, unknown>>;
  events?: Record<string, unknown>;
  animations?: Record<string, Record<string, unknown>>;
  [key: string]: unknown;
}

const parsedCache = new WeakMap<SpineSource, { editVersion: number; dataRef: string; doc: SpineJsonDoc }>();

export const FRAME_EPS = 1e-4;
export const roundTime = (seconds: number) => Math.round(seconds * 10000) / 10000;
export const frameToTime = (frame: number, fps: number) => roundTime(Math.max(0, frame) / Math.max(1, fps));
export const timeToFrame = (time: number, fps: number) => Math.round(Math.max(0, time) * Math.max(1, fps));

export function isSpine43(version: SpineVersion): boolean {
  return version === '4.3';
}

export function isSpine38(version: SpineVersion): boolean {
  return version === '3.8';
}

/** 读取可编辑的 Spine JSON 对象（若源是 JSON 直接解析缓存；若是 .skel 则无法无损解析时返回 null 并提示）。 */
export function readSpineJson(armature: DbArmatureData | undefined): SpineJsonDoc | null {
  const source = armature?.spineSource;
  if (!source) return null;
  if (source.format === 'skel') return null;
  const editVersion = source.editVersion ?? 0;
  const cached = parsedCache.get(source);
  if (cached && cached.editVersion === editVersion && cached.dataRef === source.data) {
    return cached.doc;
  }
  try {
    const doc = decodeSpineSource(source) as SpineJsonDoc;
    parsedCache.set(source, { editVersion, dataRef: source.data, doc });
    return doc;
  } catch {
    return null;
  }
}

/** 提交修改后的 Spine JSON，重算专有特性列表（维持龙骨导出拦截一致）并更新缓存。 */
export function commitSpineJson(armature: DbArmatureData, doc: SpineJsonDoc, previousProjection?: string): boolean {
  const source = armature.spineSource;
  if (!source) return false;
  const serialized = JSON.stringify(doc);
  source.data = serialized;
  source.format = 'json';
  // 两份数据同步改名时沿用原有的播放和导出来源。
  if (previousProjection === undefined) source.edited = true;
  source.editVersion = (source.editVersion ?? 0) + 1;
  parsedCache.set(source, { editVersion: source.editVersion, dataRef: serialized, doc });
  try {
    const parsed = readNativeSpineRuntime(doc as never);
    registerSpineRuntime(source, parsed);
    source.features = [...inspectSpineFeatures(parsed, doc as never)];
  } catch {
    source.features = inferFeaturesFromJson(doc, source.features);
  }
  if (previousProjection === undefined || source.revision === previousProjection) {
    source.revision = spineProjectionRevision(armature);
  }
  return true;
}

/** 无运行时模块时的静态特性兜底扫描，保证龙骨导出拦截不漏项。 */
function inferFeaturesFromJson(doc: SpineJsonDoc, previous: SpineFeature[]): SpineFeature[] {
  const set = new Set<SpineFeature>(previous);
  const hasTransform = Boolean(doc.transform?.length || doc.constraints?.some((c) => c.type === 'transform'));
  const hasPath = Boolean(doc.path?.length || doc.constraints?.some((c) => c.type === 'path'));
  const hasPhysics = Boolean(doc.physics?.length || doc.constraints?.some((c) => c.type === 'physics'));
  const hasSlider = Boolean(doc.constraints?.some((c) => c.type === 'slider'));
  if (hasTransform) set.add('transform'); else set.delete('transform');
  if (hasPath) set.add('path'); else set.delete('path');
  if (hasPhysics) set.add('physics'); else set.delete('physics');
  if (hasSlider) set.add('slider'); else set.delete('slider');
  let hasClipping = false;
  let hasSequence = false;
  for (const skin of iterSkins(doc)) {
    for (const slotAtts of Object.values(skin.attachments)) {
      for (const att of Object.values(slotAtts)) {
        if (att.type === 'clipping') hasClipping = true;
        if (att.sequence) hasSequence = true;
      }
    }
  }
  if (hasClipping) set.add('clipping'); else set.delete('clipping');
  if (hasSequence) set.add('sequence'); else set.delete('sequence');
  return [...set];
}

export function mutateSpineJson(armature: DbArmatureData | undefined, mutator: (doc: SpineJsonDoc, version: SpineVersion) => boolean): boolean {
  if (!armature?.spineSource) return false;
  const current = readSpineJson(armature);
  if (!current) return false;
  const clone = structuredClone(current);
  if (!mutator(clone, armature.spineSource.version)) return false;
  return commitSpineJson(armature, clone);
}

/** 统一遍历 3.8（对象映射）和 4.x（数组）的 skins 结构。 */
export function iterSkins(doc: SpineJsonDoc): Array<{ name: string; attachments: Record<string, Record<string, Record<string, unknown>>> }> {
  const raw = doc.skins;
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((skin) => ({ name: skin.name, attachments: (skin.attachments ?? {}) as Record<string, Record<string, Record<string, unknown>>> }));
  }
  return Object.entries(raw).map(([name, attachments]) => ({ name, attachments: attachments ?? {} }));
}

export function ensureSkinAttachments(doc: SpineJsonDoc, version: SpineVersion, skinName = 'default'): Record<string, Record<string, Record<string, unknown>>> {
  if (!doc.skins) doc.skins = isSpine38(version) ? {} : [];
  if (Array.isArray(doc.skins)) {
    let skin = doc.skins.find((s) => s.name === skinName);
    if (!skin) {
      skin = { name: skinName, attachments: {} };
      doc.skins.push(skin);
    }
    if (!skin.attachments) skin.attachments = {};
    return skin.attachments;
  }
  if (!doc.skins[skinName]) doc.skins[skinName] = {};
  return doc.skins[skinName];
}

export function ensureAnimation(doc: SpineJsonDoc, animName: string): Record<string, unknown> {
  if (!doc.animations) doc.animations = {};
  if (!doc.animations[animName]) doc.animations[animName] = {};
  return doc.animations[animName];
}

export function upsertKeyByTime(list: Array<Record<string, unknown>>, time: number, patch: Record<string, unknown>): void {
  const idx = list.findIndex((k) => Math.abs(Number(k.time ?? 0) - time) < FRAME_EPS);
  if (idx >= 0) {
    Object.assign(list[idx], patch);
  } else {
    list.push({ ...(time > 0 ? { time } : {}), ...patch });
    list.sort((a, b) => Number(a.time ?? 0) - Number(b.time ?? 0));
  }
}

export function removeKeyByTime(list: Array<Record<string, unknown>>, time: number): boolean {
  const idx = list.findIndex((k) => Math.abs(Number(k.time ?? 0) - time) < FRAME_EPS);
  if (idx < 0) return false;
  list.splice(idx, 1);
  return true;
}

export function keyTimesToFrames(list: Array<Record<string, unknown>> | undefined, fps: number): number[] {
  if (!list?.length) return [];
  return [...new Set(list.map((k) => timeToFrame(Number(k.time ?? 0), fps)))].sort((a, b) => a - b);
}

/** 采样数值关键帧（支持线性插值与阶跃）。 */
export function sampleNumberKeys(list: Array<Record<string, unknown>> | undefined, time: number, field: string, fallback: number): number {
  if (!list?.length) return fallback;
  const firstT = Number(list[0].time ?? 0);
  if (time <= firstT + FRAME_EPS) return Number(list[0][field] ?? fallback);
  for (let i = 0; i < list.length; i++) {
    const curr = list[i];
    const t0 = Number(curr.time ?? 0);
    const next = list[i + 1];
    if (!next) return Number(curr[field] ?? fallback);
    const t1 = Number(next.time ?? 0);
    if (time <= t1 + FRAME_EPS) {
      const v0 = Number(curr[field] ?? fallback);
      if (curr.curve === 'stepped' || t1 <= t0) return v0;
      const v1 = Number(next[field] ?? fallback);
      const ratio = Math.max(0, Math.min(1, (time - t0) / (t1 - t0)));
      return v0 + (v1 - v0) * ratio;
    }
  }
  return Number(list[list.length - 1][field] ?? fallback);
}

export function hasEditableSpineSource(armature: DbArmatureData | undefined): boolean {
  return Boolean(armature?.spineSource && armature.spineSource.format === 'json');
}

export function hasBinaryOnlySpineSource(armature: DbArmatureData | undefined): boolean {
  return Boolean(armature?.spineSource && armature.spineSource.format === 'skel');
}

export function getActiveSpineRuntime(armature: DbArmatureData | undefined) {
  return armature?.spineSource ? getCachedSpineRuntime(armature.spineSource) : undefined;
}
