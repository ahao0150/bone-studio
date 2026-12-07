/**
 * 智能网格编辑与自适应采样回归测试（借鉴 Zipzi 2D）：
 *   1. 三角形内部插点（1 拆 3，面积守恒、UV 与权重重心插值）
 *   2. 智能批量删点（自动维持外轮廓并重三角化，不在内部留空洞）
 *   3. 约束边连接（写入 userEdges 并触发边翻转恢复三角形约束）
 *   4. 边分类（outline / user / auto 互斥且并集等于 meshEdges）
 *   5. 自适应轮廓外扩 + 六角网格内部采样（buildMeshFromOutline options）
 *   6. 基础网格移动顶点时 UV 联动偏移与区域钳制
 */
import { describe, expect, it } from 'vitest';
import {
  addMeshVertexInsideTriangle,
  classifyMeshEdges,
  constrainMeshEdge,
  deleteMeshVerticesSmart,
  findMesh,
  meshEdges,
  meshVertexCount,
  readMesh,
  setMeshVertex,
} from '../src/core/meshEdit';
import { buildMeshFromOutline, type OutlinePoint } from '../src/core/meshOutline';
import { hasEdge, triangleAreaSum, type Tri } from '../src/core/triangulate';
import type { DbArmatureData, DbDisplayData } from '../src/core/types';

function makeArmature(display: DbDisplayData): DbArmatureData {
  return {
    name: 'test',
    bone: [],
    slot: [],
    skin: [{ name: '', slot: [{ name: 'slotA', display: [display] }] }],
  } as unknown as DbArmatureData;
}

function quadWithCenter(): DbDisplayData {
  // 100x100 正方形四角 + 中心点 (0, 0)，共 4 个三角形
  return {
    type: 'mesh',
    vertices: [
      -50, -50,
      50, -50,
      50, 50,
      -50, 50,
      0, 0,
    ],
    uvs: [
      0, 0,
      1, 0,
      1, 1,
      0, 1,
      0.5, 0.5,
    ],
    triangles: [
      0, 1, 4,
      1, 2, 4,
      2, 3, 4,
      3, 0, 4,
    ],
    edges: [0, 1, 1, 2, 2, 3, 3, 0],
    userEdges: [],
    weights: [
      1, 0, 1,
      1, 1, 1,
      1, 1, 1,
      1, 0, 1,
      2, 0, 0.5, 1, 0.5,
    ],
  };
}

function areaOf(display: DbDisplayData): number {
  const { vertices, triangles } = readMesh(display);
  const tris: Tri[] = [];
  for (let i = 0; i + 2 < triangles.length; i += 3) {
    tris.push([triangles[i], triangles[i + 1], triangles[i + 2]]);
  }
  return triangleAreaSum(vertices, tris);
}

describe('meshSmartEdit', () => {
  it('addMeshVertexInsideTriangle：1 拆 3 保持面积守恒、UV 与权重重心插值，外部点返回 null', () => {
    const display = quadWithCenter();
    const arm = makeArmature(display);
    const beforeArea = areaOf(display);

    // 落在 (0, -25) 处：在三角形 (0, 1, 4) 内部
    const idx = addMeshVertexInsideTriangle(arm, 'slotA', 0, -25);
    expect(idx).toBe(5);
    expect(meshVertexCount(display)).toBe(6);
    expect((display.triangles ?? []).length / 3).toBe(6);
    expect(areaOf(display)).toBeCloseTo(beforeArea, 5);

    // UV 应在 (0.5, 0.25) 附近
    expect(display.uvs![5 * 2]).toBeCloseTo(0.5, 3);
    expect(display.uvs![5 * 2 + 1]).toBeCloseTo(0.25, 3);

    // 权重记录总和应为 6 条且新顶点权重归一化为 1
    let at = 0;
    let count = 0;
    let lastSum = 0;
    const w = display.weights!;
    while (at < w.length) {
      const n = w[at++];
      let sum = 0;
      for (let k = 0; k < n; k++) sum += w[at + k * 2 + 1];
      lastSum = sum;
      at += n * 2;
      count++;
    }
    expect(count).toBe(6);
    expect(lastSum).toBeCloseTo(1, 2);

    // 多边形外部返回 null
    expect(addMeshVertexInsideTriangle(arm, 'slotA', 120, 120)).toBeNull();
  });

  it('deleteMeshVerticesSmart：删除内部点自动重三角化无空洞，且支持批量删点与轮廓删点', () => {
    const display = quadWithCenter();
    const arm = makeArmature(display);
    const beforeArea = areaOf(display);

    // 删除中心点 4：只剩外围 4 个点，重三角化后应仍有 2 个三角形、面积仍为 10000
    expect(deleteMeshVerticesSmart(arm, 'slotA', [4])).toBe(true);
    expect(meshVertexCount(display)).toBe(4);
    expect((display.triangles ?? []).length / 3).toBe(2);
    expect(areaOf(display)).toBeCloseTo(beforeArea, 4);

    // 少于 3 个点拒绝删除
    expect(deleteMeshVerticesSmart(arm, 'slotA', [0, 1])).toBe(false);

    // 删除 1 个轮廓点剩 3 点 1 三角形
    expect(deleteMeshVerticesSmart(arm, 'slotA', [2])).toBe(true);
    expect(meshVertexCount(display)).toBe(3);
    expect((display.triangles ?? []).length / 3).toBe(1);
    expect(areaOf(display)).toBeCloseTo(5000, 4);
  });

  it('constrainMeshEdge：在对角线画约束边会真正翻转三角形以包含该边', () => {
    const display: DbDisplayData = {
      type: 'mesh',
      vertices: [-50, -50, 50, -50, 50, 50, -50, 50],
      uvs: [0, 0, 1, 0, 1, 1, 0, 1],
      triangles: [0, 1, 2, 0, 2, 3], // 初始对角线为 0-2
      edges: [0, 1, 1, 2, 2, 3, 3, 0],
      userEdges: [],
    };
    const arm = makeArmature(display);

    // 在另一条对角线 1-3 上建立约束边
    expect(constrainMeshEdge(arm, 'slotA', 1, 3)).toBe(true);
    expect(display.userEdges).toEqual([1, 3]);
    const tris: Tri[] = [];
    for (let i = 0; i + 2 < display.triangles!.length; i += 3) {
      tris.push([display.triangles![i], display.triangles![i + 1], display.triangles![i + 2]]);
    }
    expect(hasEdge(tris, 1, 3)).toBe(true);
  });

  it('classifyMeshEdges：outline / user / auto 三类互斥且并集等于 meshEdges', () => {
    const display = quadWithCenter();
    display.userEdges = [0, 4];
    const classified = classifyMeshEdges(display);
    const key = ([a, b]: [number, number]) => (a < b ? `${a}:${b}` : `${b}:${a}`);

    const oKeys = new Set(classified.outline.map(key));
    const uKeys = new Set(classified.user.map(key));
    const aKeys = new Set(classified.auto.map(key));
    const allKeys = new Set(meshEdges(display).map(key));

    expect(oKeys.size).toBe(4);
    expect(uKeys.size).toBe(1);
    expect(uKeys.has('0:4')).toBe(true);
    expect(aKeys.size).toBe(3);

    // 互斥检查
    for (const k of oKeys) {
      expect(uKeys.has(k)).toBe(false);
      expect(aKeys.has(k)).toBe(false);
    }
    for (const k of uKeys) expect(aKeys.has(k)).toBe(false);

    // 并集等于全部边
    const union = new Set([...oKeys, ...uKeys, ...aKeys]);
    expect(union).toEqual(allKeys);
  });

  it('buildMeshFromOutline 带 interiorDensity 与 padding 生成带内部控制点的平滑网格', () => {
    const square: OutlinePoint[] = [
      [10, 10], [110, 10], [110, 110], [10, 110],
    ];
    const region = { x: 0, y: 0, width: 120, height: 120 };
    const outlineOnly = buildMeshFromOutline(square, region);
    const adaptive = buildMeshFromOutline(square, region, { interiorDensity: 3, padding: 2 });

    expect(adaptive.vertices.length / 2).toBeGreaterThan(outlineOnly.vertices.length / 2);
    expect(adaptive.triangles.length / 3).toBeGreaterThan(outlineOnly.triangles.length / 3);
    // UV 必须归一化在 [0, 1] 范围内，与运行时 Skeleton.buildMesh 契约一致
    expect(adaptive.uvs.every((v) => v >= 0 && v <= 1)).toBe(true);
    // 外扩 2px 后，左上角 x 从 -50（10-60）外推到约 -52（8-60）
    expect(adaptive.vertices[0]).toBeLessThan(outlineOnly.vertices[0]);
    expect(adaptive.vertices[1]).toBeLessThan(outlineOnly.vertices[1]);
  });

  it('setMeshVertex 开启 uvLinked 时同步更新 UV 并钳制在图集区域内', () => {
    const display = quadWithCenter();
    const arm = makeArmature(display);
    const region = { x: 0, y: 0, width: 100, height: 100 };

    // 中心点 (0, 0) 对应 UV (0.5, 0.5)；局部右移 20, 下移 10 → UV 应变为 (0.7, 0.6)
    expect(setMeshVertex(arm, 'slotA', 4, 20, 10, { uvLinked: true, region })).toBe(true);
    const mesh = findMesh(arm, 'slotA')!;
    expect(mesh.vertices![4 * 2]).toBe(20);
    expect(mesh.vertices![4 * 2 + 1]).toBe(10);
    expect(mesh.uvs![4 * 2]).toBeCloseTo(0.7, 3);
    expect(mesh.uvs![4 * 2 + 1]).toBeCloseTo(0.6, 3);

    // 大幅移出区域应钳制在 [0, 1]
    expect(setMeshVertex(arm, 'slotA', 4, 200, 200, { uvLinked: true, region })).toBe(true);
    expect(mesh.uvs![4 * 2]).toBeLessThanOrEqual(1);
    expect(mesh.uvs![4 * 2 + 1]).toBeLessThanOrEqual(1);
  });
});
