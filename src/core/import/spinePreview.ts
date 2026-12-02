import type * as Spine42 from '@esotericsoftware/spine-core';
import type * as Spine43 from 'spine-core-43';
import type { TextureAtlas } from '../parse/texture';
import type { RenderItem, Skeleton } from '../runtime/skeleton';
import { dbSpineColor } from './spineBind';
import { spineRenderItems } from './spinePreviewGeometry';
import { loadSpineModule, readSpineRuntime } from './spineRuntime';
import { boneMatrix, type RuntimeSkeleton, type SpineRuntime } from './spineRuntimeTypes';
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

  constructor(
    private readonly runtime: SpineRuntime,
    source: SpineSource,
    private readonly clip42: Spine42.SkeletonClipping | null,
    private readonly clip43: Spine43.SkeletonClipping | null,
  ) {
    this.native = runtime.create();
    this.physics = source.features.includes('physics');
    this.aliases = new Map(source.regions.map((r) => [r.path, r.alias ?? r.path]));
  }

  sample(name: string | null, frame: number, duration: number, frameRate: number, skinName?: string): void {
    const animation = this.runtime.data.animations.find((a) => a.name === name) ?? null;
    const time = animation ? Math.min(animation.duration, frame >= duration ? animation.duration : Math.max(0, frame / frameRate)) : 0;
    const changed = name !== this.animationName || skinName !== this.skinName;
    if (!changed && time === this.time) return;
    if (changed || time < this.time) {
      this.native = this.runtime.create();
      this.native.setSkin(this.runtime.data.skins.find((s) => s.name === skinName) ?? this.runtime.data.defaultSkin);
      if (this.physics) this.runtime.apply(this.native, animation, 0, -1, 'reset');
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
    } else this.runtime.apply(this.native, animation, time, -1);
    this.time = time;
  }

  sync(skeleton: Skeleton): void {
    for (let i = 0; i < this.native.bones.length; i++) {
      const bone = this.native.bones[i];
      if (skeleton.bones[i]?.name === bone.data.name) skeleton.bones[i].world = boneMatrix(bone);
    }
    for (let i = 0; i < this.native.slots.length; i++) {
      const slot = this.native.slots[i];
      if (skeleton.slots[i]?.name === slot.data.name) skeleton.slots[i].color = dbSpineColor((slot.appliedPose ?? slot).color);
    }
  }

  render(atlas: TextureAtlas | null): RenderItem[] {
    return atlas ? spineRenderItems(this.runtime, this.native, atlas, this.aliases, this.clip42, this.clip43) : [];
  }
}

export async function createSpinePreview(source: SpineSource): Promise<SpinePreview> {
  const module = await loadSpineModule(source.version);
  const clipping = source.features.includes('clipping');
  const regions = new Map(source.regions.map((r) => [r.path, r]));
  const runtime = readSpineRuntime(module, decodeSpineSource(source), (path) => regions.get(path));
  const clip43 = clipping && source.version === '4.3' ? new (module.SkeletonClipping as typeof Spine43.SkeletonClipping)() : null;
  const clip42 = clipping && source.version !== '4.3' ? new (await import('@esotericsoftware/spine-core')).SkeletonClipping() : null;
  return new SpinePreview(runtime, source, clip42, clip43);
}
