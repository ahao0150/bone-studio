/**
 * MCP 新增 `mesh_auto`（自动生成网格）与 `animation_detail` 骨骼/槽位关键帧统计修复单测。
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { decodePng, encodePng } from '../src/tools/png';
import * as studio from '../src/mcp/studio';
import { animationDetail, boneCreate, historyUndo, meshDetail } from '../src/mcp/tools';

/** 画一个带透明边距的椭圆轮廓 PNG（测试 Alpha 轮廓追踪与六角内点） */
function makeBlobPng(dir: string, name: string, w: number, h: number, rgb: [number, number, number]): string {
  const rgba = new Uint8Array(w * h * 4);
  const cx = w / 2;
  const cy = h / 2;
  const rx = w * 0.36;
  const ry = h * 0.4;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (x + 0.5 - cx) / rx;
      const dy = (y + 0.5 - cy) / ry;
      if (dx * dx + dy * dy <= 1) {
        const i = (y * w + x) * 4;
        rgba[i] = rgb[0];
        rgba[i + 1] = rgb[1];
        rgba[i + 2] = rgb[2];
        rgba[i + 3] = 255;
      }
    }
  }
  const file = join(dir, `${name}.png`);
  writeFileSync(file, encodePng({ width: w, height: h, rgba }));
  return file;
}

function makeEmptyPng(dir: string, name: string, w: number, h: number): string {
  const file = join(dir, `${name}.png`);
  writeFileSync(file, encodePng({ width: w, height: h, rgba: new Uint8Array(w * h * 4) }));
  return file;
}

function alphaIoU(a: Uint8Array, b: Uint8Array): number {
  let inter = 0;
  let union = 0;
  for (let i = 3; i < a.length; i += 4) {
    const oa = a[i] > 64;
    const ob = b[i] > 64;
    if (oa && ob) inter++;
    if (oa || ob) union++;
  }
  return union > 0 ? inter / union : 1;
}

describe('MCP mesh_auto (自动生成网格)', () => {
  let dir: string;
  let s: studio.StudioState;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bs-mesh-auto-'));
    process.env.BONESTUDIO_PROJECTS = join(dir, 'projects');
    s = { player: null, path: '' };
    studio.projectNew(s, { name: 'auto_mesh_demo', frameRate: 24 });
    boneCreate(s, { name: 'body_bone', parent: 'root', length: 80, transform: { x: 10, y: -30, skX: -85, skY: -85 } });
    boneCreate(s, { name: 'top_bone', parent: 'body_bone', length: 50, transform: { x: 45, y: 0 } });
    s.player!.rebuildSkeleton();
    studio.imageAdd(s, {
      file: makeBlobPng(dir, 'body', 96, 96, [220, 110, 70]),
      slot: 'body',
      bone: 'body_bone',
      x: 42,
      y: -6,
      rotation: 85,
      scale: 1.15,
    });
    studio.imageAdd(s, {
      file: makeEmptyPng(dir, 'blank', 32, 32),
      slot: 'blank',
      bone: 'body_bone',
    });
  });

  it('auto-generates contour + interior mesh from alpha while preserving world placement', () => {
    const beforeOut = join(dir, 'before.png');
    const afterOut = join(dir, 'after.png');
    const bounds: [number, number, number, number] = [-90, -150, 110, 30];
    studio.renderFrame(s, { out: beforeOut, setup: true, width: 160, height: 160, background: 'transparent', bounds });

    const res = studio.meshAuto(s, { slot: 'body', density: 3, interior: true }) as {
      slot: string;
      density: number;
      interior: boolean;
      vertices: number;
      hull: number;
      interiorVertices: number;
      triangles: number;
      hadWeights: boolean;
    };
    expect(res.slot).toBe('body');
    expect(res.density).toBe(3);
    expect(res.interior).toBe(true);
    expect(res.hull).toBeGreaterThanOrEqual(20);
    expect(res.interiorVertices).toBeGreaterThan(0);
    expect(res.vertices).toBe(res.hull + res.interiorVertices);
    expect(res.triangles).toBeGreaterThan(res.hull);
    expect(res.hadWeights).toBe(false);

    studio.renderFrame(s, { out: afterOut, setup: true, width: 160, height: 160, background: 'transparent', bounds });
    const iou = alphaIoU(decodePng(readFileSync(beforeOut)).rgba, decodePng(readFileSync(afterOut)).rgba);
    expect(iou).toBeGreaterThan(0.95);

    const detail = meshDetail(s, { slot: 'body' }) as { vertexCount: number; triangleCount: number };
    expect(detail.vertexCount).toBe(res.vertices);
    expect(detail.triangleCount).toBe(res.triangles);
  });

  it('traces the main alpha component even when a faint fragment appears first', () => {
    const file = makeBlobPng(dir, 'noisy', 96, 96, [220, 110, 70]);
    const image = decodePng(readFileSync(file));
    for (const [x, y] of [[4, 2], [5, 2], [4, 3]]) image.rgba[(y * image.width + x) * 4 + 3] = 4;
    writeFileSync(file, encodePng(image));
    studio.imageAdd(s, { file, slot: 'noisy', bone: 'root' });
    const view = { setup: true, width: 160, height: 160, background: 'transparent', bounds: [-52, -52, 52, 52] as [number, number, number, number] };
    const before = join(dir, 'noisy_before.png');
    const after = join(dir, 'noisy_after.png');
    studio.renderFrame(s, { ...view, out: before });
    studio.meshAuto(s, { slot: 'noisy' });
    studio.renderFrame(s, { ...view, out: after });
    expect(alphaIoU(decodePng(readFileSync(before)).rgba, decodePng(readFileSync(after)).rgba)).toBeGreaterThan(0.95);
  });

  it('scales vertex density 1..5, supports interior=false, re-runs on weighted mesh, clears FFD, and undoes in 1 step', () => {
    const d1 = studio.meshAuto(s, { slot: 'body', density: 1, interior: true }) as { vertices: number; hull: number };
    const d5 = studio.meshAuto(s, { slot: 'body', density: 5, interior: true }) as { vertices: number; hull: number };
    expect(d5.hull).toBeGreaterThan(d1.hull);
    expect(d5.vertices).toBeGreaterThan(d1.vertices);

    const noInterior = studio.meshAuto(s, { slot: 'body', density: 3, interior: false }) as {
      vertices: number; hull: number; interiorVertices: number;
    };
    expect(noInterior.interiorVertices).toBe(0);
    expect(noInterior.vertices).toBe(noInterior.hull);

    // 蒙皮 + FFD 之后重跑 mesh_auto：保持位置不跳变，清权重与 FFD，且一次 history_undo 完整回退
    studio.weightsAuto(s, { slot: 'body', bones: ['body_bone', 'top_bone'] });
    const beforeMesh = meshDetail(s, { slot: 'body' }) as { vertexCount: number; weightBones: string[] };
    expect(beforeMesh.weightBones).toEqual(['body_bone', 'top_bone']);
    studio.ffdKey(s, { slot: 'body', frame: 6, offset: 0, vertices: [4, -3] });

    const beforeOut = join(dir, 'weighted_before.png');
    const afterOut = join(dir, 'weighted_after.png');
    const bounds: [number, number, number, number] = [-90, -150, 110, 30];
    studio.renderFrame(s, { out: beforeOut, setup: true, width: 160, height: 160, background: 'transparent', bounds });

    const rebuilt = studio.meshAuto(s, { slot: 'body', density: 4, interior: true }) as {
      hadWeights: boolean; clearedFfdTracks: number; vertices: number;
    };
    expect(rebuilt.hadWeights).toBe(true);
    expect(rebuilt.clearedFfdTracks).toBe(1);
    expect(rebuilt.vertices).not.toBe(beforeMesh.vertexCount);

    studio.renderFrame(s, { out: afterOut, setup: true, width: 160, height: 160, background: 'transparent', bounds });
    const iou = alphaIoU(decodePng(readFileSync(beforeOut)).rgba, decodePng(readFileSync(afterOut)).rgba);
    expect(iou).toBeGreaterThan(0.95);

    const detailAfter = animationDetail(s, { animation: 'idle' }) as { ffd: unknown[] };
    expect(detailAfter.ffd).toHaveLength(0);

    // 一次撤销恢复旧权重、旧顶点数与 FFD 轨道
    const undone = historyUndo(s) as { undone: boolean };
    expect(undone.undone).toBe(true);
    const restoredMesh = meshDetail(s, { slot: 'body' }) as { vertexCount: number; weightBones: string[] };
    expect(restoredMesh.vertexCount).toBe(beforeMesh.vertexCount);
    expect(restoredMesh.weightBones).toEqual(['body_bone', 'top_bone']);
    const detailRestored = animationDetail(s, { animation: 'idle' }) as { ffd: Array<{ slot?: string; keys: number }> };
    expect(detailRestored.ffd).toHaveLength(1);
    expect(detailRestored.ffd[0].slot).toBe('body');
  });

  it('works cleanly with weights_auto, ffd_key, and Spine 4.2 validation', () => {
    const m = studio.meshAuto(s, { slot: 'body', density: 3, interior: true }) as { vertices: number; hull: number };
    studio.weightsAuto(s, { slot: 'body', bones: ['body_bone', 'top_bone'] });
    studio.boneKey(s, { animation: 'idle', bone: 'top_bone', frame: 12, rotate: 25 });
    const exp = studio.spineExport(s, { outDir: join(dir, 'sp42'), version: '4.2', validate: true }) as {
      json: string; validation: { ok: boolean; maxVertexErrorPx: number };
    };
    expect(exp.validation.ok).toBe(true);
    const sp = JSON.parse(readFileSync(exp.json, 'utf8'));
    const att = Object.values(sp.skins[0].attachments.body)[0] as { type: string; hull: number };
    expect(att.type).toBe('mesh');
    expect(att.hull).toBe(m.hull);

    // FFD 同样可直接作用在自动生成的网格上
    studio.ffdKey(s, { slot: 'body', frame: 6, offset: 0, vertices: [8, -6] });
    const sample = studio.ffdGet(s, { slot: 'body', frame: 3 }) as { offsets: number[] };
    expect(sample.offsets.slice(0, 2)).toEqual([4, -3]);
  });

  it('rejects invalid parameters and fully transparent textures without mutating state', () => {
    const undoBefore = s.undo?.length ?? 0;
    expect(() => studio.meshAuto(s, { slot: 'no_such_slot' })).toThrow(/unknown slot/i);
    expect(() => studio.meshAuto(s, { slot: 'body', density: 0 })).toThrow(/density/i);
    expect(() => studio.meshAuto(s, { slot: 'body', density: 6 })).toThrow(/density/i);
    expect(() => studio.meshAuto(s, { slot: 'body', density: 2.5 })).toThrow(/density/i);
    expect(() => studio.meshAuto(s, { slot: 'body', padding: -1 })).toThrow(/padding/i);
    expect(() => studio.meshAuto(s, { slot: 'body', tolerance: 255 })).toThrow(/tolerance/i);
    expect(() => studio.meshAuto(s, { slot: 'blank' })).toThrow(/轮廓/);
    expect(s.undo?.length ?? 0).toBe(undoBefore);
  });
});

describe('MCP animation_detail 骨骼与槽位关键帧统计', () => {
  let dir: string;
  let s: studio.StudioState;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bs-anim-detail-'));
    process.env.BONESTUDIO_PROJECTS = join(dir, 'projects');
    s = { player: null, path: '' };
    studio.projectNew(s, { name: 'anim_detail_demo', frameRate: 24 });
    for (const name of ['hip', 'torso', 'head', 'ear_l', 'ear_r', 'arm_l', 'arm_r', 'eye_l', 'eye_r']) {
      boneCreate(s, { name, parent: 'root', length: 30 });
    }
    s.player!.rebuildSkeleton();
    studio.animationUpdate(s, { animation: 'idle', duration: 48, playTimes: 0 });
  });

  it('computes real frame numbers from accumulated duration across 5.x translateFrame/rotateFrame/scaleFrame', () => {
    // 复现用户反馈场景：7 根骨骼 0,4,8,...,48 共 13 帧，eye_l/eye_r 为 duration [28,2,2,16,0] -> 帧 [0,28,30,32,48]
    const expected13 = [0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48];
    const batch: Array<Parameters<typeof studio.boneKey>[1]> = [];
    for (const b of ['hip', 'torso', 'head', 'ear_l', 'ear_r', 'arm_l', 'arm_r']) {
      for (const f of expected13) {
        batch.push({ bone: b, frame: f, x: f * 0.1, y: -f * 0.05, rotate: Math.sin(f) * 5, scaleX: 1, scaleY: 1 });
      }
    }
    for (const eye of ['eye_l', 'eye_r']) {
      batch.push({ bone: eye, frame: 0, scaleX: 1, scaleY: 1 });
      batch.push({ bone: eye, frame: 28, scaleX: 1, scaleY: 1 });
      batch.push({ bone: eye, frame: 30, scaleX: 1, scaleY: 0.1 });
      batch.push({ bone: eye, frame: 32, scaleX: 1, scaleY: 1 });
      batch.push({ bone: eye, frame: 48, scaleX: 1, scaleY: 1 });
    }
    studio.boneKeys(s, { animation: 'idle', keys: batch });

    const detail = animationDetail(s, { animation: 'idle' }) as {
      name: string;
      duration: number;
      bones: Array<{
        bone: string;
        keyCount: number;
        frames: Array<{ frame: number; duration: number; transform: Record<string, number>; tweenEasing: unknown }>;
        channels?: Record<string, number[]>;
      }>;
    };
    expect(detail.name).toBe('idle');
    expect(detail.duration).toBe(48);
    expect(detail.bones).toHaveLength(9);

    for (const b of ['hip', 'torso', 'head', 'ear_l', 'ear_r', 'arm_l', 'arm_r']) {
      const entry = detail.bones.find((x) => x.bone === b)!;
      expect(entry.keyCount).toBe(13);
      expect(entry.frames.map((f) => f.frame)).toEqual(expected13);
      expect(entry.channels?.translate).toEqual(expected13);
      expect(entry.channels?.rotate).toEqual(expected13);
      expect(entry.channels?.scale).toEqual(expected13);
    }

    for (const eye of ['eye_l', 'eye_r']) {
      const entry = detail.bones.find((x) => x.bone === eye)!;
      expect(entry.keyCount).toBe(5);
      expect(entry.frames.map((f) => f.frame)).toEqual([0, 28, 30, 32, 48]);
      expect(entry.frames.map((f) => f.duration)).toEqual([28, 2, 2, 16, 0]);
      expect(entry.frames[2].transform.scY).toBeCloseTo(0.1, 4);
      expect(entry.channels).toEqual({ scale: [0, 28, 30, 32, 48] });
    }
  });

  it('merges staggered channels, preserves stepped/curve easing, keeps 4.x merged frames, and counts 5.x slot frames', () => {
    // 5.x 槽位颜色关键帧（先加图再打键，避免 imageAdd 重建 Player 时把内存态 NaN 序列化成 null）
    studio.imageAdd(s, { file: makeBlobPng(dir, 'slot_img', 24, 24, [100, 180, 240]), slot: 'badge', bone: 'head' });
    studio.slotKey(s, { slot: 'badge', frame: 0, color: { aM: 100 } });
    studio.slotKey(s, { slot: 'badge', frame: 16, color: { aM: 30 } });

    // 错峰通道：translate [0, 12, 48] + rotate [0, 6, 24]（含 stepped 与 bezier）
    studio.boneKey(s, { animation: 'idle', bone: 'head', frame: 0, x: 0, y: 0 });
    studio.boneKey(s, { animation: 'idle', bone: 'head', frame: 12, x: 10, y: -4, easing: 'stepped' });
    studio.boneKey(s, { animation: 'idle', bone: 'head', frame: 48, x: 0, y: 0 });
    studio.boneKey(s, { animation: 'idle', bone: 'head', frame: 6, rotate: 15, easing: [0.25, 0, 0.75, 1] });
    studio.boneKey(s, { animation: 'idle', bone: 'head', frame: 24, rotate: 0 });

    // 手动注入一条 4.x 合并帧轨道以验证向后兼容
    const idle = s.player!.skeleton.armature.animation![0];
    idle.bone!.push({
      name: 'legacy_bone',
      frame: [
        { duration: 10, transform: { skX: 0, skY: 0 }, tweenEasing: 0 },
        { duration: 14, transform: { skX: 20, skY: 20 }, tweenEasing: 0 },
      ],
    });

    const detail = animationDetail(s, { animation: 'idle' }) as {
      bones: Array<{
        bone: string;
        keyCount: number;
        frames: Array<{ frame: number; duration: number; transform: Record<string, number>; tweenEasing: unknown; curve?: number[] }>;
        channels?: Record<string, number[]>;
      }>;
      slots: Array<{ name: string; keys: number; frames: number[] }>;
    };

    const head = detail.bones.find((b) => b.bone === 'head')!;
    expect(head.keyCount).toBe(5);
    expect(head.frames.map((f) => f.frame)).toEqual([0, 6, 12, 24, 48]);
    expect(head.frames[1].curve).toEqual([0.25, 0, 0.75, 1]);
    expect(head.frames[2].tweenEasing).toBe('stepped');
    expect(head.channels).toEqual({ translate: [0, 12, 48], rotate: [0, 6, 24] });

    const legacy = detail.bones.find((b) => b.bone === 'legacy_bone')!;
    expect(legacy.keyCount).toBe(2);
    expect(legacy.frames.map((f) => f.frame)).toEqual([0, 10]);

    const badgeSlot = detail.slots.find((sl) => sl.name === 'badge')!;
    expect(badgeSlot.keys).toBe(2);
    expect(badgeSlot.frames).toEqual([0, 16]);
  });
});
