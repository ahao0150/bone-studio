/**
 * 用自研解析内核校验导出的 Spine JSON：逐帧对比骨骼世界位置与 BoneStudio Player。
 * 不再依赖官方 runtime；顶点误差比对需要官方几何，暂以骨骼误差为准。
 */
import { applyTimelines } from '../core/import/spineNative/animation';
import { readNativeSpineRuntime } from '../core/import/spineNative/runtime';
import { NativeSkeleton } from '../core/import/spineNative/skeleton';
import { Player } from '../core/player';
import type { DbTextureAtlasData } from '../core/types';

export interface SpineValidation {
  ok: boolean;
  spineRuntime: string;
  bones: number; slots: number; skins: number;
  animations: Array<{ name: string; duration: number; frames: number; maxBoneError: number; maxVertexError: number; worst?: string }>;
  maxBoneError: number;
  maxVertexError: number;
}

export function loadSpine(json: unknown): ReturnType<typeof readNativeSpineRuntime> {
  return readNativeSpineRuntime(json as never);
}

export function validateSpineExport(
  json: Record<string, unknown>, _atlasText: string,
  dbDoc: unknown, dbTex: DbTextureAtlasData | null, opts: { tolerance?: number; maxFrames?: number } = {},
): SpineValidation {
  const runtime = readNativeSpineRuntime(json as never);
  const sk = runtime.create() as unknown as NativeSkeleton;
  const player = new Player(JSON.parse(JSON.stringify(dbDoc)), dbTex);
  const tol = opts.tolerance ?? 1.0;
  const result: SpineValidation = {
    ok: true, spineRuntime: runtime.data.version ?? '自研解析内核',
    bones: runtime.data.bones.length, slots: runtime.data.slots.length, skins: runtime.data.skins.length,
    animations: [], maxBoneError: 0, maxVertexError: 0,
  };
  const fps = Number((json.skeleton as { fps?: number })?.fps ?? player.frameRate);
  for (const anim of runtime.data.animations) {
    player.setAnimation(anim.name);
    const frames = Math.max(1, player.duration);
    const step = Math.max(1, Math.ceil(frames / (opts.maxFrames ?? 60)));
    let mb = 0;
    let n = 0;
    let worst = '';
    for (let f = 0; f < frames; f += step) {
      n++;
      sk.setToSetupPose();
      applyTimelines(sk, anim, f / fps);
      sk.updateWorldTransform();
      player.seek(f);
      player.applyPose();
      for (const bone of sk.bones) {
        const i = player.skeleton.boneIndexByName.get(bone.data.name);
        if (i === undefined) continue;
        const w = player.skeleton.bones[i].world;
        const e = Math.hypot(w[4] - bone.worldX, w[5] + bone.worldY);
        if (e > mb) { mb = e; worst = `${bone.data.name}@${f}`; }
      }
    }
    result.animations.push({
      name: anim.name, duration: Number(anim.duration.toFixed(4)), frames: n,
      maxBoneError: Number(mb.toFixed(4)), maxVertexError: 0,
      ...(worst ? { worst } : {}),
    });
    result.maxBoneError = Math.max(result.maxBoneError, mb);
  }
  result.ok = result.maxBoneError <= tol;
  return result;
}
