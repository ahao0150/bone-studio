/**
 * 路径约束：骨骼链被放到路径点上（参考 rigby2d constraints.js 的 solvePath 语义）。
 */
import { describe, expect, it } from 'vitest';
import { parseSpineJson } from '../src/core/import/spineNative';
import { NativeSkeleton } from '../src/core/import/spineNative/skeleton';

const SAMPLE = {
  skeleton: { spine: '4.2' },
  bones: [
    { name: 'root' },
    { name: 'b1', parent: 'root', x: 50, y: 50, length: 10 },
    { name: 'b2', parent: 'b1', x: 0, y: 0, length: 10 },
  ],
  slots: [{ name: 'pathSlot', bone: 'root', attachment: 'p' }],
  skins: [{
    name: 'default',
    attachments: {
      pathSlot: {
        p: {
          type: 'path',
          closed: false,
          constantSpeed: true,
          // 每点：[inHandle, point, outHandle]，沿 x 轴 0 → 100 的直线
          vertices: [0, 0, 0, 0, 10, 0, 90, 0, 100, 0, 100, 0],
          lengths: [100],
        },
      },
    },
  }],
  path: [{
    name: 'pc', bones: ['b1', 'b2'], target: 'pathSlot',
    position: 0, spacing: 0, rotate: 'tangent',
    mixRotate: 0, mixX: 1, mixY: 1,
  }],
};

describe('路径约束', () => {
  it('把骨骼链放到路径起点，并按骨长沿路径排布', () => {
    const data = parseSpineJson(SAMPLE);
    const skeleton = new NativeSkeleton(data);
    skeleton.updateWorldTransform(0);
    expect(skeleton.bones[1].worldX).toBeCloseTo(0, 2);
    expect(skeleton.bones[1].worldY).toBeCloseTo(0, 2);
    expect(skeleton.bones[2].worldX).toBeCloseTo(10, 1);
    expect(skeleton.bones[2].worldY).toBeCloseTo(0, 1);
  });

  it('路径 timeline 改变 position 时骨骼沿路径移动', () => {
    const withAnim = structuredClone(SAMPLE);
    (withAnim as { animations?: unknown }).animations = {
      move: {
        path: { pc: { position: [{ time: 0, value: 0.5 }, { time: 1, value: 0.5 }] } },
      },
    };
    const data = parseSpineJson(withAnim);
    const skeleton = new NativeSkeleton(data);
    skeleton.setToSetupPose();
    skeleton.setAnimation(data.animations[0], 0.5);
    skeleton.updateWorldTransform(0);
    expect(skeleton.bones[1].worldX).toBeCloseTo(50, 1);
    expect(skeleton.bones[2].worldX).toBeCloseTo(60, 1);
  });
});
