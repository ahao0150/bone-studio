import type { DbArmatureData, DbSkeletonData } from '../types';
import { parseSpineAtlas } from '../parse/texture';
import type { SpineJson, SpineModule } from './spineCommon';
import { convertBindPose, type RegionMap, type SpineDimensions } from './spineBind';
import { bakeSpineAnimations, convertSpineIk, extractLightweightSpineAnimations } from './spineAnimation';
import { inspectSpineFeatures } from './spineFeatures';
import { getCachedSpineRuntime, registerSpineRuntime } from './spineNative/cache';
import { attachmentWorldPositions, type AttachmentLike } from './spineNative/geometry';
import { readNativeSpineRuntime } from './spineNative/runtime';
import type { RuntimeSkeleton, SpineRuntime } from './spineRuntimeTypes';
import { decodeSpineSource, encodeSpineSource, registerLazySpineBaker, spineProjectionRevision, type SpineInput } from './spineSource';

export interface SpineConvertOptions {
  name: string;
  fps?: number;
  onProgress?: (done: number, total: number) => void;
  regions?: RegionMap;
  /** 默认为 false：走原生 Spine 运行时直驱，跳过耗时的全量逐帧烘焙；仅在需要同步龙骨帧时传 true。 */
  bake?: boolean;
}

export interface SpineConvertResult {
  ske: DbSkeletonData;
  textures: string[];
  animations: number;
  frames: number;
  warnings: string[];
}

/** 由 setup pose 的附件世界顶点计算内容包围盒（DB 坐标：y 向上）。无可见附件时返回 null。 */
function contentBounds(
  runtime: SpineRuntime, skeleton: RuntimeSkeleton,
): { x: number; y: number; width: number; height: number } | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const put = (px: number, py: number) => {
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  };
  for (const skin of runtime.data.skins) {
    for (const { slotIndex, attachment } of skin.getAttachments()) {
      const kind = (attachment as unknown as { __kind?: string }).__kind;
      if (kind && kind !== 'RegionAttachment' && kind !== 'MeshAttachment') continue;
      const slot = skeleton.slots[slotIndex];
      if (!slot) continue;
      const positions = attachmentWorldPositions(
        attachment as unknown as AttachmentLike, slot as never, skeleton as never,
      );
      for (let i = 0; i + 1 < positions.length; i += 2) put(positions[i], positions[i + 1]);
    }
  }
  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;
  // stage y 向下 → DB y 向上：底边取 -maxY
  return { x: minX, y: -maxY, width: maxX - minX, height: maxY - minY };
}

export function convertLoadedSpine(
  runtime: SpineRuntime, source: SpineInput, dimensions: SpineDimensions, options: SpineConvertOptions,
): SpineConvertResult {
  const fps = options.fps ?? 24;
  const { data } = runtime;
  const features = inspectSpineFeatures(runtime, source);
  const skeleton = runtime.create();
  runtime.apply(skeleton, null, 0, -1);
  const { armature: bind, layout } = convertBindPose(runtime, skeleton, dimensions, features);
  const shouldBake = options.bake === true;
  const animResult = shouldBake
    ? bakeSpineAnimations(runtime, layout, fps, options.onProgress)
    : extractLightweightSpineAnimations(runtime, fps);
  if (!shouldBake) options.onProgress?.(animResult.animation.length, animResult.animation.length);
  const { x = 0, y = 0, width = 0, height = 0 } = data;
  const bounds = contentBounds(runtime, skeleton);
  const armature: DbArmatureData = {
    type: 'Armature', name: 'armature', frameRate: fps,
    aabb: bounds ?? { x, y: -y - height, width, height },
    ...bind, animation: animResult.animation, ik: convertSpineIk(runtime),
    defaultActions: [{ gotoAndPlay: animResult.animation[0]?.name ?? '' }],
  };
  const textures = [...runtime.paths];
  const spineSource = {
    version: runtime.version,
    data: encodeSpineSource(source),
    format: (source instanceof Uint8Array ? 'skel' : 'json') as 'json' | 'skel',
    features: [...features],
    regions: textures.map((path) => ({ path, ...(dimensions(path) ?? { width: 4, height: 4 }) })),
    revision: spineProjectionRevision(armature),
    baked: shouldBake,
    edited: false,
    editVersion: 0,
    originX: data.x || 0,
    originY: data.y || 0,
  };
  armature.spineSource = spineSource;
  registerSpineRuntime(spineSource, runtime);
  const warnings = features.has('unknown') ? ['检测到当前运行时未识别的 Spine 数据。该数据随 Spine 源文件保留。'] : [];
  return {
    ske: { frameRate: fps, name: options.name, version: '5.5', compatibleVersion: '5.5', armature: [armature] },
    textures, animations: animResult.animation.length, frames: animResult.frames, warnings,
  };
}

/** 按需将未烘焙的原生 Spine 元件补齐为 DragonBones 动画帧（供导出 DragonBones 或跨版本转换使用）。 */
export function ensureSpineAnimationsBaked(armature: DbArmatureData): boolean {
  const source = armature.spineSource;
  if (!source || source.baked !== false) return false;
  let runtime = getCachedSpineRuntime(source);
  if (!runtime) {
    runtime = readNativeSpineRuntime(decodeSpineSource(source));
    registerSpineRuntime(source, runtime);
  }
  const regionMap = new Map(source.regions.map((r) => [r.path, r]));
  const skeleton = runtime.create();
  runtime.apply(skeleton, null, 0, -1);
  const features = new Set(source.features);
  const { layout } = convertBindPose(runtime, skeleton, (path) => regionMap.get(path), features);
  const baked = bakeSpineAnimations(runtime, layout, armature.frameRate ?? 24);
  armature.animation = baked.animation;
  source.baked = true;
  source.revision = spineProjectionRevision(armature);
  return true;
}

registerLazySpineBaker(ensureSpineAnimationsBaked);

/** 4.2 运行时同步转换入口，供原有脚本与对拍复用。 */
export function convertSpineRuntime(spine: SpineModule, source: SpineJson, atlasText: string, options: SpineConvertOptions): SpineConvertResult {
  void spine;
  const pages = new Map(parseSpineAtlas(atlasText).flatMap((page) => page.regions.map((region) => [region.name, region] as const)));
  const dimensions: SpineDimensions = (path) => {
    const region = options.regions?.get(path) ?? pages.get(path);
    return region ? { width: region.frameWidth || region.width, height: region.frameHeight || region.height } : undefined;
  };
  return convertLoadedSpine(readNativeSpineRuntime(source), source, dimensions, options);
}

export { classifyJsonFile } from './spineDetect';
