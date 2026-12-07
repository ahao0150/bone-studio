/**
 * Spine 预览：自研运行时直驱（无官方 runtime 依赖）。
 *
 * 保持原有类名与对外接口，player.ts 无需改动。
 */
import type { TextureAtlas } from '../parse/texture';
import type { RenderItem, Skeleton } from '../runtime/skeleton';
import { dbSpineColor } from './spineBind';
import { nativeRenderItems } from './spineNative/geometry';
import { NativeSkeleton } from './spineNative/skeleton';
import { readNativeSpineRuntime, type NativeSpineRuntime } from './spineNative/runtime';
import { boneMatrix } from './spineRuntimeTypes';
import { decodeSpineSource, type SpineSource } from './spineSource';

export class SpinePreview {
  private native: NativeSkeleton;
  private skinName: string | undefined;
  private animationName: string | null | undefined;
  private time = -1;
  private readonly aliases: Map<string, string>;
  private readonly hasPhysics: boolean;
  readonly hasClipping: boolean;
  readonly clippingReady = true;

  constructor(readonly runtime: NativeSpineRuntime, source: SpineSource) {
    this.native = runtime.create() as unknown as NativeSkeleton;
    this.hasClipping = source.features.includes('clipping');
    this.hasPhysics = (runtime.data.physicsConstraints?.length ?? 0) > 0;
    this.aliases = new Map(source.regions.map((r) => [r.path, r.alias ?? r.path]));
  }

  sample(name: string | null, frame: number, duration: number, frameRate: number, skinName?: string): void {
    const animation = name ? (this.runtime.data.animations.find((a) => a.name === name) ?? null) : null;
    const time = animation
      ? Math.min(animation.duration, frame >= duration ? animation.duration : Math.max(0, frame / frameRate))
      : 0;
    const changed = name !== this.animationName || skinName !== this.skinName;
    if (!changed && time === this.time) return;
    if (changed || time < this.time) {
      if (skinName !== this.skinName) {
        this.native.setSkin(skinName
          ? this.runtime.data.skins.find((s) => s.name === skinName) ?? this.runtime.data.defaultSkin
          : this.runtime.data.defaultSkin);
      }
      this.animationName = name;
      this.skinName = skinName;
    }
    // 物理需要连续的模拟历史：首次打开、回退与跳跃时从 0 逐帧重放到目标时间；
    // 连续播放（每帧前进）直接沿用现有状态。
    const step = 1 / Math.max(1, frameRate);
    const jump = this.time < 0 || time < this.time || time - this.time > step * 2;
    const replay = this.hasPhysics && Boolean(animation) && jump;
    if (replay) {
      this.native.resetPhysics();
      let previous = -1;
      for (let t = 0; t < time - 1e-9; t += step) {
        this.runtime.apply(this.native, animation, t, previous);
        previous = t;
      }
      this.runtime.apply(this.native, animation, time, previous);
      this.time = time;
      return;
    }
    this.runtime.apply(this.native, animation, time, this.time);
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
      if (skeleton.slots[i]?.name === slot.data.name) skeleton.slots[i].color = dbSpineColor(slot.color);
    }
  }

  render(atlas: TextureAtlas | null, _reuseBuffers = true): RenderItem[] {
    return atlas ? nativeRenderItems(this.native, atlas, this.aliases) : [];
  }
}

/** 打开首帧零等待：解析与骨架构造都是同步的。 */
export function createSpinePreviewSync(source: SpineSource): SpinePreview | null {
  try {
    const runtime = readNativeSpineRuntime(decodeSpineSource(source));
    return new SpinePreview(runtime, source);
  } catch {
    return null;
  }
}

export async function createSpinePreview(source: SpineSource): Promise<SpinePreview> {
  const preview = createSpinePreviewSync(source);
  if (!preview) throw new Error('Spine JSON 解析失败');
  return preview;
}
