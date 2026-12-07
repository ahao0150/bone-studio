/**
 * 4.3 变换约束的编辑链路：写关键帧 → 导出 → 重导后约束生效。
 */
import { describe, expect, it } from 'vitest';
import { readNativeSpineRuntime } from '../src/core/import/spineNative/runtime';
import { convertLoadedSpine } from '../src/core/import/spineConvert';
import { setSpineConstraintKeyframe } from '../src/core/import/spineEdit';
import { exportSpineAsset } from '../src/core/export/spineAsset';
import type { DbArmatureData } from '../src/core/types';

const input = {
  skeleton: { spine: '4.3.0' },
  bones: [
    { name: 'root' },
    { name: 'src', parent: 'root', x: 0, y: 0, rotation: 30 },
    { name: 'dst', parent: 'root', x: 100, y: 0, rotation: 0 },
  ],
  slots: [], skins: [],
  // setup 时不混合（mixRotate=0），由动画关键帧打开
  constraints: [{ type: 'transform', name: 'tc', bones: ['dst'], target: 'src', mixRotate: 0 }],
  animations: { a: {} },
};

function dstRotationAt(json: unknown, time: number): number {
  const runtime = readNativeSpineRuntime(json as never);
  const sk = runtime.create() as unknown as import('../src/core/import/spineNative/skeleton').NativeSkeleton;
  sk.setToSetupPose();
  sk.setAnimation(runtime.data.animations[0], time);
  sk.updateWorldTransform(0);
  const dst = sk.bones.find((b) => b.data.name === 'dst')!;
  return (Math.atan2(dst.c, dst.a) * 180) / Math.PI;
}

describe('4.3 变换约束编辑', () => {
  it('写关键帧后导出，重导时约束在关键帧生效', () => {
    const doc = convertLoadedSpine(readNativeSpineRuntime(input as never), input as never, () => undefined, { name: 'tc' }).ske;
    const armature = doc.armature[0] as DbArmatureData;
    expect(dstRotationAt(input, 0)).toBeCloseTo(0, 1);

    const changed = setSpineConstraintKeyframe(armature, 'a', 'transform', 'tc', 12, { mixRotate: 1 });
    expect(changed).toBe(true);

    const exported = exportSpineAsset(doc, { version: '4.3' });
    if (exported.extension !== 'json') throw new Error('预期导出 JSON');
    const anim = (exported.json as { animations: { a: { transform: Record<string, Array<{ mixRotate?: number }>> } } }).animations.a;
    const keys = anim.transform?.tc ?? [];
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.some((k) => k.mixRotate === 1)).toBe(true);

    // 关键帧处受约束骨骼跟随源骨骼（30°）
    expect(dstRotationAt(exported.json, 0.5)).toBeCloseTo(30, 1);
    // 起始处仍未混合
    expect(dstRotationAt(exported.json, 0)).toBeCloseTo(0, 1);
  });
});
