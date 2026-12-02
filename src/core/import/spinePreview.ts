import type * as Spine42 from '@esotericsoftware/spine-core';
import type * as Spine43 from 'spine-core-43';
import type { TextureAtlas } from '../parse/texture';
import type { RenderItem, Skeleton } from '../runtime/skeleton';
import { dbSpineColor } from './spineBind';
import { SpineGeometryPool, spineRenderItems } from './spinePreviewGeometry';
import { getCachedSpineModule, getCachedSpineRuntime, loadSpineModule, readSpineRuntime, registerSpineRuntime } from './spineRuntime';
import { boneMatrix, type RuntimeAnimation, type RuntimeSkeleton, type RuntimeSkin, type SpineRuntime } from './spineRuntimeTypes';
import { decodeSpineSource, type SpineSource } from './spineSource';

const physicsStep = 1 / 60;

export class SpinePreview {
  private native: RuntimeSkeleton;
  private skinName: string | undefined;
  private animationName: string | null | undefined;
  private time = -1;
  private simulationFrame = 0;
  private readonly physics: boolean;
  private readonly aliases: Map<string, string>;
  private readonly animationsByName: Map<string, RuntimeAnimation>;
  private readonly skinsByName: Map<string, RuntimeSkin>;
  private readonly pool = new SpineGeometryPool();
  readonly hasClipping: boolean;
  readonly clippingReady: boolean;

  constructor(
    readonly runtime: SpineRuntime,
    source: SpineSource,
    private clip42: Spine42.SkeletonClipping | null,
    private clip43: Spine43.SkeletonClipping | null,
  ) {
    this.native = runtime.create();
    this.physics = source.features.includes('physics');
    this.hasClipping = source.features.includes('clipping');
    this.clippingReady = !this.hasClipping || Boolean(clip42 || clip43);
    this.aliases = new Map(source.regions.map((r) => [r.path, r.alias ?? r.path]));
    this.animationsByName = new Map(runtime.data.animations.map((a) => [a.name, a]));
    this.skinsByName = new Map(runtime.data.skins.map((s) => [s.name, s]));
  }

  attachClipping(clip42: Spine42.SkeletonClipping | null, clip43: Spine43.SkeletonClipping | null): void {
    this.clip42 = clip42;
    this.clip43 = clip43;
    this.time = -1;
  }

  sample(name: string | null, frame: number, duration: number, frameRate: number, skinName?: string): void {
    const animation = name ? (this.animationsByName.get(name) ?? null) : null;
    const time = animation ? Math.min(animation.duration, frame >= duration ? animation.duration : Math.max(0, frame / frameRate)) : 0;
    const changed = name !== this.animationName || skinName !== this.skinName;
    if (!changed && time === this.time) return;
    if (changed || time < this.time) {
      if (skinName !== this.skinName || this.skinName === undefined) {
        this.native.setSkin((skinName ? this.skinsByName.get(skinName) : undefined) ?? this.runtime.data.defaultSkin);
      }
      if (this.runtime.version === '4.3') this.native.setupPose();
      else this.native.setToSetupPose();
      if (this.physics) {
        // 清零物理累计时间与每个物理约束残留步长，零分配实现与全新实例等价的确定性重置
        (this.native as unknown as { time?: number }).time = 0;
        const list = (this.native as unknown as { physicsConstraints?: Array<{ remaining?: number }>; constraints?: Array<{ remaining?: number }> });
        for (const c of list.physicsConstraints ?? list.constraints ?? []) {
          if (typeof c.remaining === 'number') c.remaining = 0;
        }
        this.runtime.apply(this.native, animation, 0, -1, 'reset');
      }
      this.simulationFrame = 0;
      this.animationName = name;
      this.skinName = skinName;
    }
    if (this.physics && animation) {
      const target = Math.floor(time / physicsStep + 1e-7);
      while (this.simulationFrame < target) {
        const previous = this.simulationFrame * physicsStep;
        this.simulationFrame++;
        this.runtime.apply(this.native, animation, this.simulationFrame * physicsStep, previous, 'update');
      }
      this.runtime.apply(this.native, animation, time, this.simulationFrame * physicsStep, 'pose');
    } else {
      this.runtime.apply(this.native, animation, time, -1);
    }
    this.time = time;
  }

  sync(skeleton: Skeleton): void {
    const bones = this.native.bones;
    for (let i = 0; i < bones.length; i++) {
      const bone = bones[i];
      if (skeleton.bones[i]?.name === bone.data.name) skeleton.bones[i].world = boneMatrix(bone);
    }
    const slots = this.native.slots;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (skeleton.slots[i]?.name === slot.data.name) skeleton.slots[i].color = dbSpineColor((slot.appliedPose ?? slot).color);
    }
  }

  render(atlas: TextureAtlas | null, reuseBuffers = true): RenderItem[] {
    return atlas ? spineRenderItems(this.runtime, this.native, atlas, this.aliases, this.clip42, this.clip43, reuseBuffers ? this.pool : undefined) : [];
  }
}

/** 若运行模块或 Runtime 已在内存中缓存，则同步构造 SpinePreview（打开首帧零等待）。 */
export function createSpinePreviewSync(source: SpineSource): SpinePreview | null {
  const clipping = source.features.includes('clipping');
  let runtime = getCachedSpineRuntime(source);
  const mod = getCachedSpineModule(source.version);
  if (!runtime) {
    if (!mod) return null;
    const regions = new Map(source.regions.map((r) => [r.path, r]));
    runtime = readSpineRuntime(mod, decodeSpineSource(source), (path) => regions.get(path));
    registerSpineRuntime(source, runtime);
  }
  const clip43 = clipping && source.version === '4.3' && mod?.SkeletonClipping
    ? new (mod.SkeletonClipping as typeof Spine43.SkeletonClipping)()
    : null;
  const mod42 = clipping && source.version !== '4.3' ? getCachedSpineModule('4.2') : undefined;
  const clip42 = clipping && source.version !== '4.3' && mod42?.SkeletonClipping
    ? new (mod42.SkeletonClipping as typeof Spine42.SkeletonClipping)()
    : null;
  if (clipping && !clip42 && !clip43) return null;
  return new SpinePreview(runtime, source, clip42, clip43);
}

export async function createSpinePreview(source: SpineSource): Promise<SpinePreview> {
  const module = await loadSpineModule(source.version);
  const clipping = source.features.includes('clipping');
  let runtime = getCachedSpineRuntime(source);
  if (!runtime) {
    const regions = new Map(source.regions.map((r) => [r.path, r]));
    runtime = readSpineRuntime(module, decodeSpineSource(source), (path) => regions.get(path));
    registerSpineRuntime(source, runtime);
  }
  const clip43 = clipping && source.version === '4.3' ? new (module.SkeletonClipping as typeof Spine43.SkeletonClipping)() : null;
  const clip42 = clipping && source.version !== '4.3' ? new (await import('@esotericsoftware/spine-core')).SkeletonClipping() : null;
  return new SpinePreview(runtime, source, clip42, clip43);
}
