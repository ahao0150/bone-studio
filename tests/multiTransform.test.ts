import { describe, expect, it } from 'vitest';
import { Player } from '../src/core/player';
import {
  captureGroupSnapshot,
  computeGroupTransformPatches,
  computeSelectionGizmo,
  filterTopLevelTransformTargets,
  resolveEffectiveTransformMode,
} from '../src/core/multiTransform';
import type { DbSkeletonData, DbTextureAtlasData } from '../src/core/types';

function makePlayer(): Player {
  const raw: DbSkeletonData = {
    name: 'test',
    frameRate: 24,
    version: '5.5',
    armature: [
      {
        name: 'armature',
        type: 'Armature',
        frameRate: 24,
        bone: [
          { name: 'root', transform: { x: 0, y: 0 }, length: 40 },
          { name: 'body', parent: 'root', transform: { x: 100, y: 0 }, length: 50 },
          { name: 'arm_l', parent: 'body', transform: { x: 20, y: -30 }, length: 40 },
          { name: 'hand_l', parent: 'arm_l', transform: { x: 40, y: 0 }, length: 20 },
          { name: 'arm_r', parent: 'root', transform: { x: -40, y: 20 }, length: 30 },
        ],
        slot: [
          { name: 's_body', parent: 'body', displayIndex: 0 },
          { name: 's_free_a', parent: 'arm_r', displayIndex: 0 },
          { name: 's_free_b', parent: 'root', displayIndex: 0 },
        ],
        skin: [
          {
            name: '',
            slot: [
              { name: 's_body', display: [{ name: 'img_a', type: 'image', transform: { x: 0, y: 0 } }] },
              { name: 's_free_a', display: [{ name: 'img_b', type: 'image', transform: { x: 0, y: 0 } }] },
              { name: 's_free_b', display: [{ name: 'img_c', type: 'image', transform: { x: 60, y: 20 } }] },
            ],
          },
        ],
        animation: [{ name: 'anim', duration: 10 }],
      },
    ],
  };
  const texRaw: DbTextureAtlasData = {
    name: 'test',
    imagePath: 'test_tex.png',
    width: 128,
    height: 128,
    SubTexture: [
      { name: 'img_a', x: 0, y: 0, width: 20, height: 20 },
      { name: 'img_b', x: 24, y: 0, width: 20, height: 20 },
      { name: 'img_c', x: 48, y: 0, width: 20, height: 20 },
    ],
  };
  const player = new Player(raw, texRaw);
  player.setupPose = true;
  player.applyPose();
  return player;
}

describe('multiTransform', () => {
  it('resolveEffectiveTransformMode maps select -> move and preserves Z/X/C/V', () => {
    expect(resolveEffectiveTransformMode('select')).toBe('move');
    expect(resolveEffectiveTransformMode('move')).toBe('move');
    expect(resolveEffectiveTransformMode('rotate')).toBe('rotate');
    expect(resolveEffectiveTransformMode('scale')).toBe('scale');
    expect(resolveEffectiveTransformMode('free')).toBe('free');
    expect(resolveEffectiveTransformMode('pose')).toBeNull();
    expect(resolveEffectiveTransformMode('weight')).toBeNull();
    expect(resolveEffectiveTransformMode('pan')).toBeNull();
  });

  it('places multi-bone gizmo at root or highest ancestor of the largest selected subtree (DBPro _87._2202)', () => {
    const player = makePlayer();

    // 1. 连通子树 body + arm_l + hand_l -> 最高祖先 body (x=100, y=0)
    const connected = computeSelectionGizmo({
      player,
      selectedBone: 'hand_l',
      selectedBones: new Set(['hand_l', 'arm_l', 'body']),
      showBones: true,
      anatomyMode: true,
      scale: 1,
    });
    expect(connected?.kind).toBe('bone');
    expect(connected?.anchorName).toBe('body');
    expect(connected?.worldX).toBeCloseTo(100, 4);
    expect(connected?.worldY).toBeCloseTo(0, 4);

    // 2. 不连通两棵子树：arm_l+hand_l（2 根，顶层 arm_l）vs arm_r（1 根）-> 选最多子树顶层 arm_l
    const disconnected = computeSelectionGizmo({
      player,
      selectedBone: 'arm_r',
      selectedBones: new Set(['arm_r', 'arm_l', 'hand_l']),
      showBones: true,
      anatomyMode: true,
      scale: 1,
    });
    expect(disconnected?.anchorName).toBe('arm_l');
    expect(disconnected?.worldX).toBeCloseTo(120, 4);

    // 3. 含 root 时优先 root
    const withRoot = computeSelectionGizmo({
      player,
      selectedBone: 'arm_l',
      selectedBones: new Set(['arm_l', 'root']),
      showBones: true,
      anatomyMode: true,
      scale: 1,
    });
    expect(withRoot?.anchorName).toBe('root');

    // 4. 关闭骨骼显示时不显示骨骼摇杆
    expect(computeSelectionGizmo({
      player,
      selectedBone: 'body',
      selectedBones: new Set(['body']),
      showBones: false,
      anatomyMode: true,
      scale: 1,
    })).toBeNull();
  });

  it('places pure multi-slot gizmo at bounding-box geometric center in armature mode and hides in animation mode', () => {
    const player = makePlayer();
    // s_free_a 在 arm_r (-40, 20)，s_free_b 在 root+transform (60, 20) -> 中心应为 (10, 20)
    const multiSlot = computeSelectionGizmo({
      player,
      selectedBone: null,
      selectedBones: new Set(),
      selectedSlot: 's_free_a',
      selectedSlots: new Set(['s_free_a', 's_free_b']),
      showBones: false,
      anatomyMode: true,
      scale: 1,
    });
    expect(multiSlot?.kind).toBe('slot');
    expect(multiSlot?.worldX).toBeCloseTo(10, 4);
    expect(multiSlot?.worldY).toBeCloseTo(20, 4);
    expect(multiSlot?.count).toBe(2);

    const inAnim = computeSelectionGizmo({
      player,
      selectedBone: null,
      selectedSlot: 's_free_a',
      selectedSlots: new Set(['s_free_a', 's_free_b']),
      showBones: false,
      anatomyMode: false,
      scale: 1,
    });
    expect(inAnim).toBeNull();
  });

  it('filters child bones and child slots under selected ancestor bones to avoid double transform', () => {
    const player = makePlayer();
    const filtered = filterTopLevelTransformTargets({
      player,
      bones: ['body', 'arm_l', 'hand_l', 'arm_r'],
      slots: ['s_body', 's_free_a', 's_free_b'],
      anatomyMode: true,
    });
    expect(filtered.bones).toEqual(['body', 'arm_r']);
    // s_body 挂在 body 下、s_free_a 挂在 arm_r 下都会随骨骼动，只有 s_free_b 保留顶层独立槽位变换
    expect(filtered.slots).toEqual(['s_free_b']);
  });

  it('computes group move, rotate-around-center, and scale-around-center patches for multi-slot selection', () => {
    const player = makePlayer();
    const selectedSlots = new Set(['s_free_a', 's_free_b']);
    const gizmo = computeSelectionGizmo({
      player,
      selectedBone: null,
      selectedSlot: 's_free_a',
      selectedSlots,
      showBones: false,
      anatomyMode: true,
      scale: 1,
    })!;
    const snapshot = captureGroupSnapshot({
      player,
      selectedBone: null,
      selectedSlot: 's_free_a',
      selectedSlots,
      anatomyMode: true,
    });
    expect(snapshot.slots).toHaveLength(2);

    // 1. 整体右移 +30
    const moved = computeGroupTransformPatches({
      gizmo: 'move-x',
      snapshot,
      pivotWorld: { x: gizmo.worldX, y: gizmo.worldY },
      originScreenX: gizmo.worldX,
      originScreenY: gizmo.worldY,
      startClientX: gizmo.worldX,
      startClientY: gizmo.worldY,
      clientX: gizmo.worldX + 30,
      clientY: gizmo.worldY,
      startAngle: 0,
      startDistance: 50,
      startAxis: 50,
      startAxisY: 50,
      stageScale: 1,
      space: 'world',
    })!;
    expect(moved.slots[0].patch.x).toBeCloseTo(30, 4);
    expect(moved.slots[1].patch.x).toBeCloseTo(90, 4);

    // 2. 绕几何中心 (10, 20) 顺时针转 90°：
    // s_free_a 原在 (-40, 20) -> 相对中心 (-50, 0) -> 转 90° 为 (0, -50) -> 新中心 (10, -30) -> dx=+50, dy=-50
    // s_free_b 原在 (60, 20) -> 相对中心 (+50, 0) -> 转 90° 为 (0, +50) -> 新中心 (10, +70) -> dx=-50, dy=+50
    const rotated = computeGroupTransformPatches({
      gizmo: 'rotate',
      snapshot,
      pivotWorld: { x: gizmo.worldX, y: gizmo.worldY },
      originScreenX: gizmo.worldX,
      originScreenY: gizmo.worldY,
      startClientX: gizmo.worldX + 20,
      startClientY: gizmo.worldY,
      clientX: gizmo.worldX,
      clientY: gizmo.worldY + 20,
      startAngle: 0,
      startDistance: 50,
      startAxis: 50,
      startAxisY: 50,
      stageScale: 1,
      space: 'world',
    })!;
    expect(rotated.slots[0].patch.skX).toBeCloseTo(90, 4);
    expect(rotated.slots[0].patch.x).toBeCloseTo(50, 4);
    expect(rotated.slots[0].patch.y).toBeCloseTo(-50, 4);
    expect(rotated.slots[1].patch.skX).toBeCloseTo(90, 4);
    expect(rotated.slots[1].patch.x).toBeCloseTo(10, 4);
    expect(rotated.slots[1].patch.y).toBeCloseTo(70, 4);

    // 3. 绕几何中心 (10, 20) 等比放大 2 倍
    const scaled = computeGroupTransformPatches({
      gizmo: 'scale',
      snapshot,
      pivotWorld: { x: gizmo.worldX, y: gizmo.worldY },
      originScreenX: gizmo.worldX,
      originScreenY: gizmo.worldY,
      startClientX: gizmo.worldX,
      startClientY: gizmo.worldY - 25,
      clientX: gizmo.worldX,
      clientY: gizmo.worldY - 50,
      startAngle: 0,
      startDistance: 25,
      startAxis: 50,
      startAxisY: 50,
      stageScale: 1,
      space: 'world',
    })!;
    expect(scaled.slots[0].patch.scX).toBeCloseTo(2, 4);
    expect(scaled.slots[0].patch.x).toBeCloseTo(-50, 4);
    expect(scaled.slots[1].patch.scX).toBeCloseTo(2, 4);
    expect(scaled.slots[1].patch.x).toBeCloseTo(110, 4);
  });
});
