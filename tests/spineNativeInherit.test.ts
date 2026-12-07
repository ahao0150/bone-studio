/**
 * 骨骼继承模式的世界变换语义（对照 rigby2d inheritWorld）。
 *
 * 关键回归：noRotationOrReflection 不能把父级旋转继承下来，否则脚/手等骨骼会被压扁。
 */
import { describe, expect, it } from 'vitest';
import { parseSpineJson } from '../src/core/import/spineNative';
import { NativeSkeleton } from '../src/core/import/spineNative/skeleton';

function skeletonWith(inherit: string) {
  const json = {
    skeleton: { spine: '4.2' },
    bones: [
      { name: 'root' },
      { name: 'upper', parent: 'root', x: 100, y: 0, rotation: 90, length: 50 },
      { name: 'foot', parent: 'upper', x: 50, y: 0, rotation: 30, length: 20, inherit },
    ],
    slots: [], skins: [],
  };
  return new NativeSkeleton(parseSpineJson(json));
}

describe('骨骼继承模式', () => {
  it('normal 继承父级旋转', () => {
    const sk = skeletonWith('normal');
    sk.updateWorldTransform(0);
    const foot = sk.bones[2];
    // 父 90° + 自身 30° = 120°
    expect((Math.atan2(foot.c, foot.a) * 180) / Math.PI).toBeCloseTo(120, 3);
  });

  it('noRotationOrReflection 不继承父级旋转，只保留父级 X 轴长度', () => {
    const sk = skeletonWith('noRotationOrReflection');
    sk.updateWorldTransform(0);
    const foot = sk.bones[2];
    // 自身 30°，父级旋转被抵消
    expect((Math.atan2(foot.c, foot.a) * 180) / Math.PI).toBeCloseTo(30, 3);
    // X 轴长度 = 父级 X 轴长度 × 自身 scaleX（父级无缩放，故为 1）
    expect(Math.hypot(foot.a, foot.c)).toBeCloseTo(1, 3);
    // Y 轴保留 |det| / |xAxis|（父级 det = 1）
    expect(Math.hypot(foot.b, foot.d)).toBeCloseTo(1, 3);
  });

  it('onlyTranslation 只继承平移', () => {
    const sk = skeletonWith('onlyTranslation');
    sk.updateWorldTransform(0);
    const foot = sk.bones[2];
    expect((Math.atan2(foot.c, foot.a) * 180) / Math.PI).toBeCloseTo(30, 3);
    // upper 在 (100,0) 且旋转 90°，foot 的世界位置仍由父级平移 + 本地 50 偏移决定
    expect(foot.worldX).toBeCloseTo(100, 3);
    expect(foot.worldY).toBeCloseTo(50, 3);
  });

  it('父级带缩放时 noRotationOrReflection 保留缩放量', () => {
    const json = {
      skeleton: { spine: '4.2' },
      bones: [
        { name: 'root' },
        { name: 'upper', parent: 'root', rotation: 45, scaleX: 1.5, scaleY: 1.5, length: 50 },
        { name: 'foot', parent: 'upper', inherit: 'noRotationOrReflection' },
      ],
      slots: [], skins: [],
    };
    const sk = new NativeSkeleton(parseSpineJson(json));
    sk.updateWorldTransform(0);
    const foot = sk.bones[2];
    expect((Math.atan2(foot.c, foot.a) * 180) / Math.PI).toBeCloseTo(0, 3);
    expect(Math.hypot(foot.a, foot.c)).toBeCloseTo(1.5, 3);
  });
});
