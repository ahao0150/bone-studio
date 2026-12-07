/**
 * 自研 Spine 解析内核的结构断言（不依赖官方运行时）。
 *
 * 期望值来自此前与官方 4.2 运行时的逐项对拍结果（见 work/spine-native-compare.cjs），
 * 已固化为常量，避免仓库再次引入官方包。
 */
import { describe, expect, it } from 'vitest';
import { parseSpineJson } from '../src/core/import/spineNative';

const SAMPLE = {
  skeleton: { spine: '4.2', width: 200, height: 200, fps: 30 },
  bones: [
    { name: 'root' },
    { name: 'body', parent: 'root', x: 10, y: 20, rotation: 30, scaleX: 1.2, scaleY: 0.8, length: 100 },
    { name: 'arm', parent: 'body', x: 30, y: 5, rotation: -10, inherit: 'noScale' },
  ],
  slots: [
    { name: 'body', bone: 'body', attachment: 'body' },
    { name: 'arm', bone: 'arm', attachment: 'arm', color: 'ff000080', blend: 'additive' },
  ],
  skins: [{
    name: 'default',
    attachments: {
      body: {
        body: { type: 'region', width: 40, height: 60, x: 5, y: -10, rotation: 15 },
        mesh: { type: 'mesh', uvs: [0, 0, 1, 0, 1, 1, 0, 1], triangles: [0, 1, 2, 0, 2, 3], vertices: [0, 0, 40, 0, 40, 60, 0, 60], hull: 4 },
        linked: { type: 'linkedmesh', parent: 'mesh', path: 'mesh' },
        box: { type: 'boundingbox', vertices: [0, 0, 10, 0, 10, 10, 0, 10] },
        clip: { type: 'clipping', end: 'arm', vertices: [0, 0, 20, 0, 20, 20, 0, 20] },
      },
      arm: { arm: { type: 'region', width: 10, height: 80 } },
    },
  }],
  ik: [{ name: 'ik1', bones: ['arm'], target: 'body' }],
  transform: [{ name: 'tr1', bones: ['arm'], target: 'body' }],
  events: { hit: { int: 3, float: 1.5, string: 'x' } },
  animations: {
    idle: {
      bones: { arm: { rotate: [{ time: 0, value: 0 }, { time: 0.5, value: 30, curve: 'stepped' }, { time: 1, value: 0 }] } },
      slots: {
        body: {
          attachment: [{ time: 0, name: 'body' }, { time: 0.5, name: 'mesh' }],
          rgba: [{ time: 0, color: 'ffffffff' }, { time: 1, color: 'ff0000ff' }],
        },
      },
      drawOrder: [{ time: 0, offsets: [{ slot: 'arm', offset: 1 }] }],
      events: [{ time: 0.5, name: 'hit', int: 1 }],
      ik: { ik1: [{ time: 0, mix: 1 }, { time: 1, mix: 0.5 }] },
    },
  },
};

describe('自研 Spine 解析器', () => {
  it('骨骼结构与绑定变换', () => {
    const mine = parseSpineJson(SAMPLE);
    expect(mine.bones.map((b) => b.name)).toEqual(['root', 'body', 'arm']);
    expect(mine.bones.map((b) => b.parent?.name ?? null)).toEqual([null, 'root', 'body']);
    const body = mine.bones[1];
    const p = body.setupPose ?? body;
    expect(p.x).toBe(10);
    expect(p.y).toBe(20);
    expect(p.rotation).toBe(30);
    expect(p.scaleX).toBe(1.2);
    expect(p.scaleY).toBe(0.8);
    expect(body.length).toBe(100);
    expect(mine.bones[2].inherit).toBe(3);
  });

  it('槽位、皮肤附件类型与顺序', () => {
    const mine = parseSpineJson(SAMPLE);
    expect(mine.slots.map((s) => s.name)).toEqual(['body', 'arm']);
    expect(mine.slots[0].boneData.name).toBe('body');
    expect(mine.slots[0].attachmentName).toBe('body');
    expect(mine.slots[0].blendMode).toBe(0);
    expect(mine.slots[1].blendMode).toBe(1);
    expect(mine.slots[1].setupPose?.color.a).toBeCloseTo(0x80 / 255, 5);
    const kinds = mine.skins[0].getAttachments().map(({ attachment }) => (attachment as { __kind?: string }).__kind);
    expect(kinds).toEqual([
      'RegionAttachment', 'MeshAttachment', 'MeshAttachment',
      'BoundingBoxAttachment', 'ClippingAttachment', 'RegionAttachment',
    ]);
    const linked = mine.skins[0].getAttachments()[2].attachment as unknown as { getParentMesh?: () => unknown };
    expect(linked.getParentMesh?.()).toBeTruthy();
  });

  it('动画数量、时长与 timeline 类型', () => {
    const mine = parseSpineJson(SAMPLE);
    expect(mine.animations).toHaveLength(1);
    expect(mine.animations[0].name).toBe('idle');
    expect(mine.animations[0].duration).toBeCloseTo(1, 4);
    const kinds = (mine.animations[0].timelines as unknown as Array<{ __kind: string }>)
      .map((t) => t.__kind).sort();
    expect(kinds).toEqual([
      'AttachmentTimeline', 'DrawOrderTimeline', 'EventTimeline',
      'IkConstraintTimeline', 'RGBATimeline', 'RotateTimeline',
    ]);
  });

  it('约束与事件', () => {
    const mine = parseSpineJson(SAMPLE);
    expect(mine.ikConstraints?.map((c) => c.name)).toEqual(['ik1']);
    expect(mine.transformConstraints?.map((c) => c.name)).toEqual(['tr1']);
    expect(mine.ikConstraints?.[0].target.name).toBe('body');
    expect(mine.ikConstraints?.[0].mix).toBe(1);
    expect(mine.events).toHaveLength(1);
    expect(mine.events[0].intValue).toBe(3);
    expect(mine.events[0].floatValue).toBe(1.5);
  });
});
