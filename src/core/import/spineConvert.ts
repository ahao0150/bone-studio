import type { DbArmatureData, DbSkeletonData } from '../types';
import { parseSpineAtlas } from '../parse/texture';
import type { SpineJson, SpineModule } from './spineCommon';
import { convertBindPose, type RegionMap, type SpineDimensions } from './spineBind';
import { bakeSpineAnimations, convertSpineIk } from './spineAnimation';
import { inspectSpineFeatures } from './spineFeatures';
import { readSpineRuntime } from './spineRuntime';
import type { SpineRuntime } from './spineRuntimeTypes';
import { encodeSpineSource, spineProjectionRevision, type SpineInput } from './spineSource';

export interface SpineConvertOptions {
  name: string;
  fps?: number;
  onProgress?: (done: number, total: number) => void;
  regions?: RegionMap;
}

export interface SpineConvertResult {
  ske: DbSkeletonData;
  textures: string[];
  animations: number;
  frames: number;
  warnings: string[];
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
  const baked = bakeSpineAnimations(runtime, layout, fps, options.onProgress);
  const { x = 0, y = 0, width = 0, height = 0 } = data;
  const armature: DbArmatureData = {
    type: 'Armature', name: 'armature', frameRate: fps,
    aabb: { x, y: -y - height, width, height },
    ...bind, animation: baked.animation, ik: convertSpineIk(runtime),
    defaultActions: [{ gotoAndPlay: baked.animation[0]?.name ?? '' }],
  };
  const textures = [...runtime.paths];
  armature.spineSource = {
    version: runtime.version,
    data: encodeSpineSource(source),
    format: source instanceof Uint8Array ? 'skel' : 'json',
    features: [...features],
    regions: textures.map((path) => ({ path, ...(dimensions(path) ?? { width: 4, height: 4 }) })),
    revision: spineProjectionRevision(armature),
  };
  const warnings = features.has('unknown') ? ['检测到当前运行时未识别的 Spine 数据。该数据随 Spine 源文件保留。'] : [];
  return {
    ske: { frameRate: fps, name: options.name, version: '5.5', compatibleVersion: '5.5', armature: [armature] },
    textures, animations: baked.animation.length, frames: baked.frames, warnings,
  };
}

/** 4.2 运行时同步转换入口，供原有脚本与对拍复用。 */
export function convertSpineRuntime(spine: SpineModule, source: SpineJson, atlasText: string, options: SpineConvertOptions): SpineConvertResult {
  const pages = new Map(parseSpineAtlas(atlasText).flatMap((page) => page.regions.map((region) => [region.name, region] as const)));
  const dimensions: SpineDimensions = (path) => {
    const region = options.regions?.get(path) ?? pages.get(path);
    return region ? { width: region.frameWidth || region.width, height: region.frameHeight || region.height } : undefined;
  };
  return convertLoadedSpine(readSpineRuntime(spine, source, dimensions), source, dimensions, options);
}

export { classifyJsonFile } from './spineDetect';
