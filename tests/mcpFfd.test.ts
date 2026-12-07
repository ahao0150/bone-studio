/**
 * MCP FFD（网格顶点变形动画）工具单测：
 * 覆盖 ffd_key / ffd_keys / ffd_get 的写入语义、offset 窗口、easing 补间、
 * 渲染变形与相邻帧过渡、单步 history_undo 回退、批量原子性、严格校验报错、
 * dbbin 窗口轨道兼容及 JSON/dbbin 导出保留。
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { decodePng, encodePng } from '../src/tools/png';
import * as studio from '../src/mcp/studio';
import { animationDetail, boneCreate, historyRedo, historyUndo, meshDetail } from '../src/mcp/tools';
import { serializeSkeletonData } from '../src/core/parse/ske';
import { encodeDbbin } from '../src/core/export/dbbin';
import { decodeDbbin } from '../src/core/parse/dbbinDecode';
import type { DbSkeletonData } from '../src/core/types';

function makePng(dir: string, name: string, w: number, h: number, rgb: [number, number, number]): string {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // 加一点渐变纹理，确保内部顶点变形也能在像素上清晰体现
      const shade = 0.6 + 0.4 * ((x + y) / Math.max(1, w + h - 2));
      const i = (y * w + x) * 4;
      rgba[i] = Math.round(rgb[0] * shade);
      rgba[i + 1] = Math.round(rgb[1] * shade);
      rgba[i + 2] = Math.round(rgb[2] * shade);
      rgba[i + 3] = 255;
    }
  }
  const file = join(dir, `${name}.png`);
  writeFileSync(file, encodePng({ width: w, height: h, rgba }));
  return file;
}

function diffPixels(a: Uint8Array, b: Uint8Array): number {
  let diff = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) + Math.abs(a[i + 3] - b[i + 3]) > 8) {
      diff++;
    }
  }
  return diff;
}

describe('MCP FFD tools (ffd_key / ffd_keys / ffd_get)', () => {
  let dir: string;
  let s: studio.StudioState;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bs-ffd-'));
    process.env.BONESTUDIO_PROJECTS = join(dir, 'projects');
    s = { player: null, path: '' };
    studio.projectNew(s, { name: 'ear_demo', frameRate: 24 });
    boneCreate(s, { name: 'head_bone', parent: 'root', length: 60, transform: { x: 0, y: -40 } });
    s.player!.rebuildSkeleton();
    studio.imageAdd(s, { file: makePng(dir, 'head', 60, 60, [220, 140, 80]), slot: 'head', bone: 'head_bone', x: 0, y: 0 });
    studio.imageAdd(s, { file: makePng(dir, 'badge', 20, 20, [60, 120, 220]), slot: 'badge', bone: 'head_bone', x: 0, y: 20 });
    studio.meshCreate(s, { slot: 'head', cols: 2, rows: 2 }); // 9 vertices -> 18 floats
    studio.animationUpdate(s, { animation: 'idle', duration: 24, playTimes: 0 });
  });

  it('writes full-length FFD keys, interpolates smoothly, renders visible deformation, and updates animation_detail', () => {
    const mesh = meshDetail(s, { slot: 'head' }) as { vertexCount: number };
    expect(mesh.vertexCount).toBe(9);
    const zeros = new Array<number>(18).fill(0);
    const wiggle = [...zeros];
    // 模拟耳朵区间（顶点 0 与顶点 1）摆动，其余顶点不动
    wiggle[0] = -18; wiggle[1] = -14;
    wiggle[2] = 16; wiggle[3] = -10;

    studio.ffdKey(s, { slot: 'head', frame: 0, vertices: zeros });
    studio.ffdKey(s, { slot: 'head', frame: 6, vertices: wiggle });
    studio.ffdKey(s, { slot: 'head', frame: 12, vertices: zeros });

    // animation_detail 统计 FFD 帧数按预期增加，且带 slot 与 frames
    const detail = animationDetail(s, { animation: 'idle' }) as {
      ffd: Array<{ name: string; slot?: string; keys: number; frames?: number[] }>;
    };
    expect(detail.ffd).toHaveLength(1);
    expect(detail.ffd[0].slot).toBe('head');
    expect(detail.ffd[0].keys).toBe(3);
    expect(detail.ffd[0].frames).toEqual([0, 6, 12]);

    // ffd_get 自检：帧 0 / 3（50% 过渡）/ 6（峰值）/ 9（回落 50%）/ 12（归零）
    const g0 = studio.ffdGet(s, { slot: 'head', frame: 0 }) as { isKey: boolean; offsets: number[]; nonZeroVertices: unknown[] };
    const g3 = studio.ffdGet(s, { slot: 'head', frame: 3 }) as { isKey: boolean; offsets: number[]; nonZeroVertices: Array<{ index: number; dx: number; dy: number }> };
    const g6 = studio.ffdGet(s, { slot: 'head', frame: 6 }) as { isKey: boolean; offsets: number[]; keys: number[] };
    const g9 = studio.ffdGet(s, { slot: 'head', frame: 9 }) as { isKey: boolean; offsets: number[] };
    const g12 = studio.ffdGet(s, { slot: 'head', frame: 12 }) as { isKey: boolean; nonZeroVertices: unknown[] };

    expect(g0.isKey).toBe(true);
    expect(g0.nonZeroVertices).toHaveLength(0);
    expect(g3.isKey).toBe(false);
    expect(g3.offsets.slice(0, 4)).toEqual([-9, -7, 8, -5]);
    expect(g3.nonZeroVertices).toEqual([
      { index: 0, dx: -9, dy: -7 },
      { index: 1, dx: 8, dy: -5 },
    ]);
    expect(g6.isKey).toBe(true);
    expect(g6.offsets.slice(0, 4)).toEqual([-18, -14, 16, -10]);
    expect(g6.keys).toEqual([0, 6, 12]);
    expect(g9.offsets.slice(0, 4)).toEqual([-9, -7, 8, -5]);
    expect(g12.isKey).toBe(true);
    expect(g12.nonZeroVertices).toHaveLength(0);

    // render_frame 固定 bounds，验证 0 / 3 / 6 帧图像差异自然递增
    const f0 = join(dir, 'f0.png');
    const f3 = join(dir, 'f3.png');
    const f6 = join(dir, 'f6.png');
    const bounds: [number, number, number, number] = [-80, -110, 80, 30];
    studio.renderFrame(s, { out: f0, animation: 'idle', frame: 0, width: 128, height: 128, bounds });
    studio.renderFrame(s, { out: f3, animation: 'idle', frame: 3, width: 128, height: 128, bounds });
    studio.renderFrame(s, { out: f6, animation: 'idle', frame: 6, width: 128, height: 128, bounds });

    const p0 = decodePng(readFileSync(f0)).rgba;
    const p3 = decodePng(readFileSync(f3)).rgba;
    const p6 = decodePng(readFileSync(f6)).rgba;
    const d03 = diffPixels(p0, p3);
    const d36 = diffPixels(p3, p6);
    const d06 = diffPixels(p0, p6);
    expect(d03).toBeGreaterThan(30);
    expect(d36).toBeGreaterThan(30);
    expect(d06).toBeGreaterThan(d03);
  });

  it('supports offset windowed writes, easing modes, weighted meshes, and remove', () => {
    studio.weightsAuto(s, { slot: 'head', bones: ['root', 'head_bone'] });
    // 在空轨道直接写 frame=6（自动在 0 帧补全零基线），且仅覆盖顶点 2..3（offset=4，长度 4）
    const r = studio.ffdKey(s, { slot: 'head', frame: 6, offset: 4, vertices: [12, -8, 10, -4], easing: 'stepped' }) as { keys: number[] };
    expect(r.keys).toEqual([0, 6]);

    // 0->6 默认线性过渡
    const g3 = studio.ffdGet(s, { slot: 'head', frame: 3 }) as { offsets: number[] };
    expect(g3.offsets.slice(0, 8)).toEqual([0, 0, 0, 0, 6, -4, 5, -2]);

    // 6->12 设为 stepped：6 帧的 stepped 补间应让帧 9 保持帧 6 的值
    studio.ffdKey(s, { slot: 'head', frame: 12, offset: 4, vertices: [0, 0, 0, 0] });
    const g9Stepped = studio.ffdGet(s, { slot: 'head', frame: 9 }) as { offsets: number[] };
    expect(g9Stepped.offsets.slice(4, 8)).toEqual([12, -8, 10, -4]);

    // 改成 bezier 曲线后，帧 9 发生平滑插值
    studio.ffdKey(s, { slot: 'head', frame: 6, offset: 4, vertices: [12, -8, 10, -4], easing: [0.42, 0, 0.58, 1] });
    const g9Bezier = studio.ffdGet(s, { slot: 'head', frame: 9 }) as { offsets: number[] };
    expect(g9Bezier.offsets[4]).toBeGreaterThan(2);
    expect(g9Bezier.offsets[4]).toBeLessThan(10);

    // 删除 6 帧与 12 帧与 0 帧 → 轨道清空并移除
    studio.ffdKey(s, { slot: 'head', frame: 6, remove: true });
    studio.ffdKey(s, { slot: 'head', frame: 12, remove: true });
    studio.ffdKey(s, { slot: 'head', frame: 0, remove: true });
    const detail = animationDetail(s, { animation: 'idle' }) as { ffd: unknown[] };
    expect(detail.ffd).toHaveLength(0);
  });

  it('supports single-step history_undo for both ffd_key and batch ffd_keys with atomic rollback on error', () => {
    const beforeDepth = s.undo!.length;
    studio.ffdKey(s, { slot: 'head', frame: 6, offset: 0, vertices: [14, -10] });
    expect(s.undo!.length).toBe(beforeDepth + 1);
    expect((studio.ffdGet(s, { slot: 'head', frame: 6 }) as { offsets: number[] }).offsets.slice(0, 2)).toEqual([14, -10]);

    // 撤销一次回到变形前
    const u1 = studio.syncAfterHistory(s, historyUndo(s)) as { undone: boolean };
    expect(u1.undone).toBe(true);
    expect((animationDetail(s, { animation: 'idle' }) as { ffd: unknown[] }).ffd).toHaveLength(0);
    expect((studio.ffdGet(s, { slot: 'head', frame: 6 }) as { nonZeroVertices: unknown[] }).nonZeroVertices).toHaveLength(0);

    // 批量 ffd_keys：整批只压一次撤销快照，且支持末尾闭合帧 frame=24
    const depthBeforeBatch = s.undo!.length;
    const batch = studio.ffdKeys(s, {
      animation: 'idle',
      slot: 'head',
      keys: [
        { frame: 0, offset: 0, vertices: [0, 0] },
        { frame: 8, offset: 0, vertices: [10, -6] },
        { frame: 16, offset: 0, vertices: [-10, -6] },
        { frame: 24, offset: 0, vertices: [0, 0] },
      ],
    }) as { written: number; undoDepth: number };
    expect(batch.written).toBe(4);
    expect(s.undo!.length).toBe(depthBeforeBatch + 1);
    expect((animationDetail(s, { animation: 'idle' }) as { ffd: Array<{ keys: number; frames: number[] }> }).ffd[0]).toMatchObject({
      keys: 4,
      frames: [0, 8, 16, 24],
    });
    // 20 帧位于 16->24 中点，应回落到 [-5, -3]
    expect((studio.ffdGet(s, { slot: 'head', frame: 20 }) as { offsets: number[] }).offsets.slice(0, 2)).toEqual([-5, -3]);

    // 一次 history_undo 整批回退，一次 history_redo 整批恢复
    studio.syncAfterHistory(s, historyUndo(s));
    expect((animationDetail(s, { animation: 'idle' }) as { ffd: unknown[] }).ffd).toHaveLength(0);
    studio.syncAfterHistory(s, historyRedo(s));
    expect((animationDetail(s, { animation: 'idle' }) as { ffd: Array<{ keys: number }> }).ffd[0].keys).toBe(4);

    // 批量中第 2 项长度非法 → 抛错且整批回滚（第 1 项修改也被撤销）
    const depthBeforeErr = s.undo!.length;
    expect(() => studio.ffdKeys(s, {
      slot: 'head',
      keys: [
        { frame: 4, offset: 0, vertices: [99, 99] },
        { frame: 10, vertices: [1, 2, 3] }, // 缺少 offset 且长度 3 !== 18
      ],
    })).toThrow(/18/);
    expect(s.undo!.length).toBe(depthBeforeErr);
    expect((animationDetail(s, { animation: 'idle' }) as { ffd: Array<{ frames: number[] }> }).ffd[0].frames).toEqual([0, 8, 16, 24]);
  });

  it('throws clear validation errors instead of failing silently', () => {
    // 1. 不存在的槽位
    expect(() => studio.ffdKey(s, { slot: 'missing', frame: 0, vertices: new Array(18).fill(0) })).toThrow(/unknown slot/);
    // 2. 非网格插槽（badge 是普通图片）
    expect(() => studio.ffdKey(s, { slot: 'badge', frame: 0, vertices: [0, 0, 0, 0, 0, 0] })).toThrow(/不是网格|mesh_create/);
    expect(() => studio.ffdGet(s, { slot: 'badge', frame: 0 })).toThrow(/不是网格|mesh_create/);
    // 3. vertices 长度不匹配（给出期望长度 18）
    expect(() => studio.ffdKey(s, { slot: 'head', frame: 0, vertices: [1, 2, 3, 4] })).toThrow(/期望 18/);
    expect(() => studio.ffdKey(s, { slot: 'head', frame: 0, vertices: [] })).toThrow(/不能为空|期望 18/);
    expect(() => studio.ffdKey(s, { slot: 'head', frame: 0 })).toThrow(/缺少 vertices|期望 18/);
    expect(() => studio.ffdKey(s, { slot: 'head', frame: 0, vertices: [NaN, ...new Array(17).fill(0)] })).toThrow(/vertices\[0\]/);
    // 4. offset 越界或组合超长
    expect(() => studio.ffdKey(s, { slot: 'head', frame: 0, offset: -1, vertices: [1, 2] })).toThrow(/offset 越界/);
    expect(() => studio.ffdKey(s, { slot: 'head', frame: 0, offset: 18, vertices: [1, 2] })).toThrow(/offset 越界/);
    expect(() => studio.ffdKey(s, { slot: 'head', frame: 0, offset: 16, vertices: [1, 2, 3, 4] })).toThrow(/超出网格边界.*18/);
    // 5. 帧号超界
    expect(() => studio.ffdKey(s, { slot: 'head', frame: -1, vertices: new Array(18).fill(0) })).toThrow(/0\.\.24/);
    expect(() => studio.ffdKey(s, { slot: 'head', frame: 25, vertices: new Array(18).fill(0) })).toThrow(/0\.\.24/);
    // 6. 删除不存在的帧 & 非法 easing
    expect(() => studio.ffdKey(s, { slot: 'head', frame: 6, remove: true })).toThrow(/没有 FFD 关键帧/);
    expect(() => studio.ffdKey(s, { slot: 'head', frame: 0, vertices: new Array(18).fill(0), easing: 'bogus' })).toThrow(/不支持的 easing/);
  });

  it('normalizes existing windowed dbbin FFD tracks and round-trips through JSON and dbbin export', () => {
    // 模拟一条已解码的 dbbin 窗口 FFD 轨道（带 axisHead / frame.offset）
    const anim = s.player!.skeleton.armature.animation![0];
    anim.ffd = [{
      slot: 'head',
      name: 'head',
      axisHead: [0, 0],
      axisTail: new Array(12).fill(0),
      frame: [{ duration: 24, offset: 2, vertices: [5, -5, 3, -3], tweenEasing: 0 }],
    }];

    // 插入第 12 帧，原有第 0 帧窗口值应被完整规范化保留
    studio.ffdKey(s, { slot: 'head', frame: 12, offset: 2, vertices: [10, -10, 6, -6] });
    const g0 = studio.ffdGet(s, { slot: 'head', frame: 0 }) as { offsets: number[] };
    const g6 = studio.ffdGet(s, { slot: 'head', frame: 6 }) as { offsets: number[] };
    expect(g0.offsets.slice(0, 6)).toEqual([0, 0, 5, -5, 3, -3]);
    expect(g6.offsets.slice(0, 6)).toEqual([0, 0, 7.5, -7.5, 4.5, -4.5]);

    // JSON 序列化与 dbbin 编解码均保留 FFD 轨道
    const jsonDoc = JSON.parse(serializeSkeletonData(s.player!.doc)) as DbSkeletonData;
    expect(jsonDoc.armature[0].animation![0].ffd?.[0].frame).toHaveLength(2);
    const bin = encodeDbbin(jsonDoc);
    const decoded = decodeDbbin(bin).json as DbSkeletonData;
    expect(decoded.armature[0].animation![0].ffd?.length).toBeGreaterThan(0);
  });
});
