import { describe, expect, it } from 'vitest';
import type { RenderItem } from '../src/core/runtime/skeleton';
import {
  applyMarqueeSelection,
  boneIntersectsRect,
  renderItemIntersectsRect,
  selectInMarquee,
  worldRectFromScreen,
  type MarqueeBoneInput,
} from '../src/core/stageMarquee';

const DUMMY_REGION = {
  name: 'dummy',
  x: 0,
  y: 0,
  width: 32,
  height: 32,
  frameX: 0,
  frameY: 0,
  frameWidth: 32,
  frameHeight: 32,
};

function makeImageItem(slot: string, x0: number, y0: number, x1: number, y1: number): RenderItem {
  return {
    slot,
    kind: 'image',
    region: DUMMY_REGION,
    blend: 'normal',
    alpha: 1,
    tint: 0xffffff,
    positions: new Float32Array([x0, y0, x1, y0, x1, y1, x0, y1]),
    uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
  };
}

function makeRotatedQuad(slot: string, cx: number, cy: number, halfDiag: number): RenderItem {
  // 45° 旋转菱形：外包盒为 [-halfDiag, +halfDiag]，但角落是空的
  return {
    slot,
    kind: 'image',
    region: DUMMY_REGION,
    blend: 'normal',
    alpha: 1,
    tint: 0xffffff,
    positions: new Float32Array([
      cx, cy - halfDiag,
      cx + halfDiag, cy,
      cx, cy + halfDiag,
      cx - halfDiag, cy,
    ]),
    uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
  };
}

function makeMeshTriangle(slot: string): RenderItem {
  return {
    slot,
    kind: 'mesh',
    region: DUMMY_REGION,
    blend: 'normal',
    alpha: 1,
    tint: 0xffffff,
    positions: new Float32Array([0, 0, 100, 0, 50, 100]),
    uvs: new Float32Array([0, 0, 1, 0, 0.5, 1]),
    triangles: new Uint16Array([0, 1, 2]),
  };
}

describe('stageMarquee', () => {
  const bones: MarqueeBoneInput[] = [
    { name: 'root', world: [1, 0, 0, 1, 0, 0], length: 20 },
    { name: 'arm', world: [1, 0, 0, 1, 50, 0], length: 80 },
    { name: 'hidden_bone', world: [1, 0, 0, 1, 60, 10], length: 20 },
    { name: 'locked_bone', world: [1, 0, 0, 1, 70, 10], length: 20 },
  ];

  const items: RenderItem[] = [
    makeImageItem('body_slot', -10, -10, 30, 30),
    makeImageItem('arm_slot', 45, -15, 110, 25),
    makeImageItem('hidden_slot', 50, -5, 90, 20),
    makeImageItem('locked_slot', 55, -5, 95, 20),
  ];

  it('同时框选骨骼与插槽', () => {
    const rect = worldRectFromScreen({ x0: 140, y0: 90, x1: 215, y1: 120 }, 1, { x: 100, y: 100 });
    const res = selectInMarquee({
      rect,
      bones,
      items,
      showBones: true,
      hiddenBones: new Set(['hidden_bone']),
      lockedBones: new Set(['locked_bone']),
      hiddenSlots: new Set(['hidden_slot']),
      lockedSlots: new Set(['locked_slot']),
    });
    expect(res.bones).toEqual(['arm']);
    expect(res.slots).toEqual(['arm_slot']);
  });

  it('隐藏骨骼（showBones: false）或关闭骨骼可选时，仅框选可见可选插槽', () => {
    const rect = { minX: 40, minY: -20, maxX: 115, maxY: 30 };
    const hiddenRes = selectInMarquee({
      rect,
      bones,
      items,
      showBones: false,
      hiddenSlots: new Set(['hidden_slot']),
      lockedSlots: new Set(['locked_slot']),
    });
    expect(hiddenRes.bones).toEqual([]);
    expect(hiddenRes.slots).toEqual(['arm_slot']);

    const disabledPick = selectInMarquee({
      rect,
      bones,
      items,
      showBones: true,
      disableBonePick: true,
      hiddenSlots: new Set(['hidden_slot']),
      lockedSlots: new Set(['locked_slot']),
    });
    expect(disabledPick.bones).toEqual([]);
    expect(disabledPick.slots).toEqual(['arm_slot']);
  });

  it('关闭图片可见或图片可选时跳过插槽，仅框选骨骼', () => {
    const rect = { minX: 40, minY: -20, maxX: 115, maxY: 30 };
    expect(selectInMarquee({ rect, bones, items, showBones: true, hideImages: true }).slots).toEqual([]);
    expect(selectInMarquee({ rect, bones, items, showBones: true, disableSlotPick: true }).slots).toEqual([]);
  });

  it('支持长骨片穿过框选框（关节在框外）命中骨骼', () => {
    const longBone: MarqueeBoneInput = { name: 'long', world: [1, 0, 0, 1, 0, 0], length: 120 };
    expect(boneIntersectsRect(longBone, { minX: 40, minY: -5, maxX: 80, maxY: 5 })).toBe(true);
    expect(boneIntersectsRect(longBone, { minX: 40, minY: 20, maxX: 80, maxY: 40 })).toBe(false);
  });

  it('精确判定旋转四边形与框选矩形（四角在菱形外包盒但不在菱形内部时不误选）', () => {
    const diamond = makeRotatedQuad('gem', 0, 0, 100);
    // 左上角 (-95,-95)..(-80,-80) 在菱形 AABB 内，但不在实际旋转四边形上
    expect(renderItemIntersectsRect(diamond, { minX: -95, minY: -95, maxX: -80, maxY: -80 })).toBe(false);
    // 完全落在菱形内部的小框应命中
    expect(renderItemIntersectsRect(diamond, { minX: -10, minY: -10, maxX: 10, maxY: 10 })).toBe(true);
    // 跨过菱形斜边的框应命中
    expect(renderItemIntersectsRect(diamond, { minX: 40, minY: 40, maxX: 70, maxY: 70 })).toBe(true);
    // 网格三角面相交与空隙剔除
    const mesh = makeMeshTriangle('cape');
    expect(renderItemIntersectsRect(mesh, { minX: 45, minY: 20, maxX: 55, maxY: 30 })).toBe(true);
    expect(renderItemIntersectsRect(mesh, { minX: 0, minY: 80, maxX: 15, maxY: 95 })).toBe(false);
  });

  it('支持增量框选与全包含反选语义', () => {
    const added = applyMarqueeSelection(new Set(['root']), new Set(['body_slot']), ['arm'], ['arm_slot'], true);
    expect(added).toEqual({ bones: ['root', 'arm'], slots: ['body_slot', 'arm_slot'] });

    const toggled = applyMarqueeSelection(new Set(['root', 'arm']), new Set(['body_slot']), ['arm'], [], true);
    expect(toggled).toEqual({ bones: ['root'], slots: ['body_slot'] });

    const keptOnEmpty = applyMarqueeSelection(new Set(['root']), new Set(['body_slot']), [], [], true);
    expect(keptOnEmpty).toEqual({ bones: ['root'], slots: ['body_slot'] });
  });
});
