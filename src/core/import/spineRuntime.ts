import { normalizeSpineSkins, type SpineJson } from './spineCommon';
import { spineInputVersion, type SpineInput, type SpineVersion } from './spineSource';
import type { RuntimeClass, RuntimeData, RuntimeSkeleton, SpineRuntime } from './spineRuntimeTypes';

type Dimensions = (path: string) => { width: number; height: number } | undefined;
type Reader = { readSkeletonData(input: SpineInput): RuntimeData };
type NativeModule = Record<string, unknown>;
interface RuntimeAPI {
  Skeleton: new (data: RuntimeData) => RuntimeSkeleton;
  SkeletonJson: new (loader: unknown) => Reader;
  SkeletonBinary: new (loader: unknown) => Reader;
  AtlasAttachmentLoader: new (atlas: unknown) => unknown;
  Physics?: Record<'none' | 'reset' | 'update' | 'pose', number>;
  MixFrom?: { setup: number };
  MixBlend?: { setup: number };
  MixDirection?: { mixIn: number };
}

export function legacySpineModule(runtime: NativeModule, base: typeof import('@pixi-spine/base')): NativeModule {
  base.settings.yDown = false;
  return { ...runtime, MixBlend: base.MixBlend, MixDirection: base.MixDirection };
}

const moduleCache = new Map<SpineVersion, NativeModule>();
const runtimeCache = new WeakMap<object, SpineRuntime>();

export function registerSpineModule(version: SpineVersion, module: NativeModule): void {
  moduleCache.set(version, module);
}

export function getCachedSpineModule(version: SpineVersion): NativeModule | undefined {
  return moduleCache.get(version);
}

export function registerSpineRuntime(source: object, runtime: SpineRuntime): void {
  runtimeCache.set(source, runtime);
}

export function getCachedSpineRuntime(source: object): SpineRuntime | undefined {
  return runtimeCache.get(source);
}

export async function loadSpineModule(version: SpineVersion): Promise<NativeModule> {
  const cached = moduleCache.get(version);
  if (cached) return cached;
  let loaded: NativeModule;
  switch (version) {
    case '3.8': {
      const [runtime, base] = await Promise.all([import('@pixi-spine/runtime-3.8'), import('@pixi-spine/base')]);
      loaded = legacySpineModule(runtime, base);
      break;
    }
    case '4.0':
    case '4.1': loaded = await import('spine-core-41'); break;
    case '4.2': loaded = await import('@esotericsoftware/spine-core'); break;
    case '4.3': loaded = await import('spine-core-43'); break;
  }
  moduleCache.set(version, loaded);
  return loaded;
}

function prepareJson(input: SpineJson, version: SpineVersion): SpineJson {
  const json = structuredClone(input);
  if (json.skins && !Array.isArray(json.skins)) json.skins = normalizeSpineSkins(json.skins);
  if (version === '4.2') for (const bone of json.bones ?? []) bone.inherit ??= bone.transform;
  return json;
}

/** 使用全幅、未旋转的逻辑切片。纹理页在编辑器里统一重打包或原生映射。 */
export function readSpineRuntime(module: NativeModule, input: SpineInput, dimensions: Dimensions = () => undefined): SpineRuntime {
  const version = spineInputVersion(input);
  registerSpineModule(version, module);
  const api = module as unknown as RuntimeAPI;
  const regions = new Map<string, object>();
  const atlas = {
    findRegion(path: string) {
      const existing = regions.get(path);
      if (existing) return existing;
      const { width, height } = dimensions(path) ?? { width: 4, height: 4 };
      const region = {
        name: path, width, height, originalWidth: width, originalHeight: height,
        u: 0, v: 0, u2: 1, v2: 1, offsetX: 0, offsetY: 0, degrees: 0, rotate: false,
        page: { width, height },
      };
      regions.set(path, region);
      return region;
    },
  };
  const loader = new api.AtlasAttachmentLoader(atlas);
  const data = input instanceof Uint8Array
    ? new api.SkeletonBinary(loader).readSkeletonData(input.byteOffset || input.byteLength !== input.buffer.byteLength ? Uint8Array.from(input) : input)
    : new api.SkeletonJson(loader).readSkeletonData(prepareJson(input, version));
  if (!data?.bones?.length) throw new Error('Spine 骨架没有可用的骨骼');
  if (version === '3.8') {
    const RegionType = module.RegionAttachment as RuntimeClass | undefined;
    for (const skin of data.skins) {
      for (const { attachment } of skin.getAttachments()) {
        if (typeof RegionType === 'function' && attachment instanceof RegionType) {
          (attachment as unknown as { updateOffset?: () => void }).updateOffset?.();
        }
      }
    }
  }
  return {
    version,
    data,
    paths: new Set(regions.keys()),
    is(value, className) {
      const type = module[className] as RuntimeClass | undefined;
      return typeof type === 'function' && value instanceof type;
    },
    create: () => new api.Skeleton(data),
    apply(skeleton, animation, time, previous, physics) {
      if (version === '4.3') skeleton.setupPose();
      else skeleton.setToSetupPose();
      if (animation) {
        if (version === '4.3') animation.apply(skeleton, previous, time, false, null, 1, api.MixFrom?.setup, false, false, false);
        else animation.apply(skeleton, previous, time, false, null, 1, api.MixBlend?.setup, api.MixDirection?.mixIn);
      }
      if (physics === 'update' && api.Physics) skeleton.update(Math.max(0, time - Math.max(0, previous)));
      skeleton.updateWorldTransform(physics ? api.Physics?.[physics] : api.Physics?.none);
    },
  };
}
