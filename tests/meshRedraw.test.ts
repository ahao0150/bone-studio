import { describe, expect, it } from 'vitest';
import { clearMeshGeometry, convertImageToMesh, findMesh, isMeshDisplay } from '../src/core/meshEdit';
import { buildMeshFromOutline } from '../src/core/meshOutline';
import { Player } from '../src/core/player';
import { apply, invert } from '../src/core/runtime/math';
import { slotDisplayWorld } from '../src/core/runtime/skeleton';
import {
  hasEdge, outlineSelfIntersects, signedArea, triangleAreaSum, triangulateMesh, type IndexEdge, type Point2,
} from '../src/core/triangulate';
import { armatureHasMesh } from '../src/ui/app/toolPolicy';
import type { DbSkeletonData, DbTextureAtlasData } from '../src/core/types';

function makeTransformedPlayer(): { player: Player; region: { x: number; y: number; width: number; height: number } } {
  const region = { x: 100, y: 50, width: 120, height: 80 };
  const ske: DbSkeletonData = {
    name: 'redraw-test',
    frameRate: 24,
    armature: [{
      name: 'arm',
      frameRate: 24,
      bone: [
        { name: 'root' },
        { name: 'head', parent: 'root', transform: { x: 40, y: -30, skX: -25, skY: -25 } },
      ],
      slot: [{ name: 'part', parent: 'head' }],
      skin: [{
        name: '',
        slot: [{
          name: 'part',
          display: [{
            name: 'part_tex',
            path: 'part_tex',
            type: 'image',
            transform: { x: 35, y: -18, skX: 73, skY: 73 },
          }],
        }],
      }],
      animation: [],
    }],
  };
  const tex: DbTextureAtlasData = {
    name: 'redraw-test',
    imagePath: 'tex.png',
    width: 512,
    height: 512,
    SubTexture: [{ name: 'part_tex', ...region }],
  };
  return { player: new Player(ske, tex), region };
}

describe('重绘轮廓：约束三角化防裁碎（CDT 凹多边形与自交拦截）', () => {
  it('restores every outline edge and exact area across concave shapes (never flips concave quads)', () => {
    // 复现旧 flipEdge 漏检 u/v 相对 xy 侧别、翻转凹四边形导致撕裂的多种凹轮廓
    const shapes: Record<string, Point2[]> = {
      combWithCollinear: [
        [0, 0], [50, 0], [100, 0], [100, 100], [80, 100], [80, 20],
        [60, 20], [60, 100], [40, 100], [40, 20], [20, 20], [20, 100], [0, 100],
      ],
      spikyHair: [
        [0, 0], [40, 5], [80, 0], [95, 30], [70, 35], [100, 60],
        [65, 55], [90, 90], [50, 70], [30, 95], [25, 60], [0, 75], [20, 40],
      ],
      deepNotch: [[0, 0], [100, 0], [100, 100], [80, 100], [50, 10], [20, 100], [0, 100]],
    };
    for (const [name, pts] of Object.entries(shapes)) {
      const outline: IndexEdge[] = pts.map((_, i) => [i, (i + 1) % pts.length]);
      const tris = triangulateMesh(pts, outline);
      expect(tris.length, `${name}: 三角形数应为 n-2`).toBe(pts.length - 2);
      expect(triangleAreaSum(pts, tris), `${name}: 覆盖面积应精确等于多边形面积`).toBeCloseTo(Math.abs(signedArea(pts)), 4);
      for (const [a, b] of outline) {
        expect(hasEdge(tris, a, b), `${name}: 缺失轮廓边 (${a},${b})`).toBe(true);
      }
    }

    // 批量确定性随机凹星形多边形回归（旧版 100 个里会碎 4 个）
    let seed = 42;
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let trial = 0; trial < 200; trial++) {
      const n = 6 + Math.floor(rand() * 20);
      const pts: Point2[] = Array.from({ length: n }, (_, i) => {
        const a = (i + 0.1 + rand() * 0.8) * (Math.PI * 2 / n);
        const r = 12 + rand() * 88;
        return [Math.cos(a) * r, Math.sin(a) * r];
      });
      const outline: IndexEdge[] = pts.map((_, i) => [i, (i + 1) % n]);
      const tris = triangulateMesh(pts, outline);
      expect(tris.length, `trial ${trial}`).toBe(n - 2);
      expect(triangleAreaSum(pts, tris), `trial ${trial} area`).toBeCloseTo(Math.abs(signedArea(pts)), 2);
      for (const [a, b] of outline) {
        expect(hasEdge(tris, a, b), `trial ${trial} edge ${a}-${b}`).toBe(true);
      }
    }
  });

  it('detects self-intersecting outline segments while allowing valid concave outlines', () => {
    const validL: Point2[] = [[0, 0], [80, 0], [80, 30], [30, 30], [30, 80], [0, 80]];
    expect(outlineSelfIntersects(validL)).toBe(false);
    expect(outlineSelfIntersects(validL, undefined, true)).toBe(false);

    // 新增边穿过第一条边 (0,0)-(100,0)
    const open: Point2[] = [[0, 0], [100, 0], [100, 60]];
    expect(outlineSelfIntersects(open, [50, -30], false)).toBe(true);
    expect(outlineSelfIntersects(open, [50, 30], false)).toBe(false);

    // 闭合边穿过中间边（蝴蝶结自交）
    const bowtie: Point2[] = [[0, 0], [100, 0], [0, 100], [100, 100]];
    expect(outlineSelfIntersects(bowtie)).toBe(true);
    expect(outlineSelfIntersects(bowtie, undefined, true)).toBe(true);
  });
});

describe('重绘轮廓：先移除原有 4 顶点 → 未裁剪原图底图 → 闭合裁剪输出', () => {
  it('clears the 4 vertices while keeping mesh identity and showing the full unclipped image at the same world box', () => {
    const { player, region } = makeTransformedPlayer();
    const display = player.skeleton.skinSlots.get('part')!.display[0];
    expect(convertImageToMesh(display, region)).toBe(true);
    player.rebuildSkeleton();
    player.applyPose();

    const beforeItem = player.renderItems().find((i) => i.slot === 'part')!;
    expect(beforeItem.kind).toBe('mesh');
    expect(beforeItem.positions.length).toBe(8); // 4 角点

    // 进入重绘轮廓：移除原有 4 顶点
    expect(clearMeshGeometry(player.skeleton.armature, 'part')).toBe(true);
    expect(isMeshDisplay(display)).toBe(true);
    expect(findMesh(player.skeleton.armature, 'part')).toBeNull();
    // 单网格骨架临时清空顶点时，armatureHasMesh 仍应为 true（不被工具策略踢出 meshOutline）
    expect(armatureHasMesh(player)).toBe(true);

    player.rebuildSkeleton();
    player.applyPose();
    const duringItem = player.renderItems().find((i) => i.slot === 'part')!;
    expect(duringItem.kind).toBe('image'); // 自动退回展示完整未裁剪原图

    // 原图底图的 4 角包围盒应与原 4 角网格完全重合（零漂移）
    const bbox = (pos: Float32Array) => {
      let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
      for (let i = 0; i < pos.length; i += 2) {
        minX = Math.min(minX, pos[i]); maxX = Math.max(maxX, pos[i]);
        minY = Math.min(minY, pos[i + 1]); maxY = Math.max(maxY, pos[i + 1]);
      }
      return [minX, minY, maxX, maxY];
    };
    const b0 = bbox(beforeItem.positions);
    const b1 = bbox(duringItem.positions);
    for (let k = 0; k < 4; k++) expect(b1[k]).toBeCloseTo(b0[k], 3);
  });

  it('inverts full slotDisplayWorld (including display.transform rotation/offset) and keeps UVs in [0,1]', () => {
    const { player, region } = makeTransformedPlayer();
    const display = player.skeleton.skinSlots.get('part')!.display[0];
    convertImageToMesh(display, region);
    clearMeshGeometry(player.skeleton.armature, 'part');
    player.rebuildSkeleton();
    player.applyPose();

    const worldMat = slotDisplayWorld(player.skeleton, 'part')!;
    // 在图片局部坐标里画一个凹 L 形（含贴边和轻微超界点测试夹紧）
    const drawnLocal: Point2[] = [
      [-65, -45], // 超出 (-60,-40)，应被夹紧到 (-60,-40)
      [50, -35],
      [50, -5],
      [-5, -5],
      [-5, 35],
      [-55, 35],
    ];
    const drawnWorld = drawnLocal.map(([lx, ly]) => apply(worldMat, lx, ly));

    // 按 completeOutline 同公式求逆并构建网格
    const invWorld = invert(worldMat);
    const pixels: Point2[] = drawnWorld.map(([wx, wy]) => {
      const [lx, ly] = apply(invWorld, wx, wy);
      return [lx + region.width / 2, ly + region.height / 2];
    });
    const built = buildMeshFromOutline(pixels, region);
    expect(built.vertices.length).toBe(12);
    expect(built.triangles.length).toBe(4 * 3);
    // 所有 UV 严格在 [0, 1] 内（绝不越界采到图集相邻部件）
    for (const uv of built.uvs) {
      expect(uv).toBeGreaterThanOrEqual(0);
      expect(uv).toBeLessThanOrEqual(1);
    }

    display.vertices = built.vertices;
    display.uvs = built.uvs;
    display.triangles = built.triangles;
    display.edges = built.edges;
    player.rebuildSkeleton();
    player.applyPose();

    const afterItem = player.renderItems().find((i) => i.slot === 'part')!;
    expect(afterItem.kind).toBe('mesh');
    // 夹紧后的首点应回到 (-60,-40)，其余 5 点应精确落回用户点击的世界位置（误差 < 0.01px）
    const expectedLocal: Point2[] = [[-60, -40], [50, -35], [50, -5], [-5, -5], [-5, 35], [-55, 35]];
    for (let i = 0; i < expectedLocal.length; i++) {
      const [ewx, ewy] = apply(worldMat, expectedLocal[i][0], expectedLocal[i][1]);
      expect(afterItem.positions[i * 2]).toBeCloseTo(ewx, 2);
      expect(afterItem.positions[i * 2 + 1]).toBeCloseTo(ewy, 2);
    }
  });
});
