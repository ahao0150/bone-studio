/**
 * 选中与悬停插槽时的舞台轮廓几何计算（纯数据模块）。
 *
 * 对齐 DragonBones Pro（`_825/_827.as` + `_825/_824.as`）与 Spine 编辑器语义：
 * - 普通图片插槽：沿完整世界变换（父骨骼旋转/斜切/缩放 + 显示变换）绘制有向四边形（OBB / 平行四边形），
 *   不再退化为轴对齐包围盒（AABB）。
 * - 网格插槽：绘制变形后的外轮廓边线与轮廓顶点。
 */
import type { DbArmatureData } from './types';
import type { RenderItem } from './runtime/skeleton';
import { findMesh, outlineEdges } from './meshEdit';

/** 按外环顺时针/逆时针依次排列的 4 个角点：`[x0,y0, x1,y1, x2,y2, x3,y3]`（TL → TR → BR → BL）。 */
export type Quad2D = [number, number, number, number, number, number, number, number];

export interface SlotOutlineGeometry {
  edges?: Array<[number, number, number, number]>;
  points?: Array<[number, number]>;
  quad?: Quad2D;
  rect?: [number, number, number, number];
}

/** 将有向四边形拆成 4 条首尾相连的外围线段。 */
export function quadToEdges(quad: Quad2D): Array<[number, number, number, number]> {
  return [
    [quad[0], quad[1], quad[2], quad[3]],
    [quad[2], quad[3], quad[4], quad[5]],
    [quad[4], quad[5], quad[6], quad[7]],
    [quad[6], quad[7], quad[0], quad[1]],
  ];
}

/** 计算有向四边形顶边在世界空间中的角度（度，范围 `[-180, 180]`）。 */
export function quadAngleDeg(quad: Quad2D): number {
  return (Math.atan2(quad[3] - quad[1], quad[2] - quad[0]) * 180) / Math.PI;
}

/** 计算单个渲染插槽的世界空间轮廓几何。 */
export function computeSlotOutline(
  armature: DbArmatureData,
  item: RenderItem | undefined,
): SlotOutlineGeometry {
  if (!item || item.positions.length < 6) return {};
  const mesh = findMesh(armature, item.slot);
  const outline = mesh ? outlineEdges(mesh) : [];
  if (outline.length > 0) {
    const edges: Array<[number, number, number, number]> = [];
    const points: Array<[number, number]> = [];
    const seen = new Set<number>();
    for (const [a, b] of outline) {
      if (a * 2 + 1 >= item.positions.length || b * 2 + 1 >= item.positions.length) continue;
      edges.push([
        item.positions[a * 2],
        item.positions[a * 2 + 1],
        item.positions[b * 2],
        item.positions[b * 2 + 1],
      ]);
      for (const v of [a, b]) {
        if (seen.has(v)) continue;
        seen.add(v);
        points.push([item.positions[v * 2], item.positions[v * 2 + 1]]);
      }
    }
    return { edges, points };
  }

  if (item.kind === 'image' && item.positions.length >= 8) {
    const p = item.positions;
    return {
      quad: [p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7]],
    };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 1 < item.positions.length; i += 2) {
    minX = Math.min(minX, item.positions[i]);
    maxX = Math.max(maxX, item.positions[i]);
    minY = Math.min(minY, item.positions[i + 1]);
    maxY = Math.max(maxY, item.positions[i + 1]);
  }
  return Number.isFinite(minX) ? { rect: [minX, minY, maxX, maxY] } : {};
}
