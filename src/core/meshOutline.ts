/**
 * 位图轮廓追踪 + 重采样（官方 `_654.outline(bitmapData, tolerance, threshold)`）。
 *
 * 格式验证（`格式规范`）：
 *  1. `_13917` 二值化：`(pixel32 >> 24 & 0xFF) <= tolerance ? 0 : 1` —— **alpha 大于容差即实心**；
 *     `Mesh._13924` 传的 `tolerance = 1`，所以"不是全透明"就算实体。
 *  2. `_13918` 提取所有连通轮廓，`outline()` 里**只取最长的一条**（`length` 最大）。
 *  3. `_13919(contour, threshold)` 按阈值重采样；`threshold` 来自
 *     `densityNumArr = [0.3, 0.4, 0.5, 0.6, 0.7]`（密度 1~5），**越大点越多**
 *     —— 与 `Mesh.tool.autoOutline`「密度范围1~5，数值越大边线点越多」一致。
 *
 * 本文件只做「像素 → 轮廓点」这半段（纯函数、可单测）；三角化在 `triangulate.ts`。
 */
import { triangulateMesh, type IndexEdge, type Point2 } from './triangulate';

/** 官方 `Mesh.densityNumArr`：密度 1~5 对应的轮廓阈值（越大点越多）。 */
export const MESH_DENSITY_THRESHOLDS = [0.3, 0.4, 0.5, 0.6, 0.7] as const;

export type OutlinePoint = [number, number];

/** 二值化：alpha > tolerance 记 1。 */
export function binarizeAlpha(
  alpha: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  tolerance = 1,
): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let i = 0; i < out.length; i++) out[i] = (alpha[i] ?? 0) > tolerance ? 1 : 0;
  return out;
}

const N8: Array<[number, number]> = [
  [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0],
];

/** 扫描每个八连通分量。像素数相同时保留先遇到的分量。 */
function largestComponentStart(binary: Uint8Array, width: number, height: number): number {
  const count = width * height;
  const visited = new Uint8Array(count);
  const queue = new Uint32Array(count);
  let largestStart = -1;
  let largestSize = 0;
  for (let start = 0; start < count; start++) {
    if (binary[start] !== 1 || visited[start]) continue;
    visited[start] = 1;
    queue[0] = start;
    let size = 1;
    for (let head = 0; head < size; head++) {
      const x = queue[head] % width;
      const y = Math.floor(queue[head] / width);
      for (const [dx, dy] of N8) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (binary[next] !== 1 || visited[next]) continue;
        visited[next] = 1;
        queue[size++] = next;
      }
    }
    if (size > largestSize) {
      largestSize = size;
      largestStart = start;
    }
  }
  return largestStart;
}

/**
 * Moore 邻域边界跟踪：从最大实心分量的左上像素出发，避免先碰到孤立的抗锯齿碎块。
 */
export function traceLongestOutline(
  binary: Uint8Array,
  width: number,
  height: number,
): OutlinePoint[] {
  const at = (x: number, y: number) =>
    (x < 0 || y < 0 || x >= width || y >= height) ? 0 : binary[y * width + x];

  const start = largestComponentStart(binary, width, height);
  if (start < 0) return [];
  const sx = start % width;
  const sy = Math.floor(start / width);

  const contour: OutlinePoint[] = [];
  let cx = sx;
  let cy = sy;
  let dir = 7;                                   // 上一步在"左"，从它开始逆时针找
  const guard = width * height * 8 + 16;
  for (let step = 0; step < guard; step++) {
    contour.push([cx, cy]);
    let moved = false;
    for (let k = 1; k <= 8; k++) {
      const d = (dir + k) % 8;
      const nx = cx + N8[d][0];
      const ny = cy + N8[d][1];
      if (at(nx, ny) === 1) {
        cx = nx;
        cy = ny;
        dir = (d + 6) % 8;                       // 背对来路，下一轮从这里继续
        moved = true;
        break;
      }
    }
    if (!moved) break;                            // 孤点
    if (cx === sx && cy === sy && contour.length > 2) break;
  }
  return contour;
}

/**
 * 按弧长等距重采样（官方 `_13919` 的同语义等价物：阈值越大点越多）。
 * 阈值来自 `densityNumArr`（0.3 ~ 0.7），这里把它映射成"沿周长取多少个点"。
 */
export function resampleOutline(points: OutlinePoint[], threshold: number): OutlinePoint[] {
  if (points.length <= 3) return points.map((p) => [...p] as OutlinePoint);
  const closed = [...points, points[0]];
  const lengths: number[] = [0];
  let total = 0;
  for (let i = 1; i < closed.length; i++) {
    total += Math.hypot(closed[i][0] - closed[i - 1][0], closed[i][1] - closed[i - 1][1]);
    lengths.push(total);
  }
  if (total <= 0) return points.map((p) => [...p] as OutlinePoint);

  const clamped = Math.max(0.05, Math.min(0.95, threshold));
  const wanted = Math.max(6, Math.round(24 * (clamped / 0.5)));
  const step = total / wanted;
  const out: OutlinePoint[] = [];
  let cursor = 1;
  for (let i = 0; i < wanted; i++) {
    const target = i * step;
    while (cursor < lengths.length - 1 && lengths[cursor] < target) cursor++;
    const prev = lengths[cursor - 1];
    const span = Math.max(1e-9, lengths[cursor] - prev);
    const t = (target - prev) / span;
    const a = closed[cursor - 1];
    const b = closed[cursor];
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

/** 位图 → 轮廓点（二值化 + 追踪 + 重采样一条链）。 */
export function outlineFromAlpha(
  alpha: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  threshold: number,
  tolerance = 1,
): OutlinePoint[] {
  const binary = binarizeAlpha(alpha, width, height, tolerance);
  return resampleOutline(traceLongestOutline(binary, width, height), threshold);
}
/** 轮廓点 → 可直接写进 `DbDisplayData` 的网格数据。 */
export interface OutlineMeshData {
  /** 平铺的 slot 局部顶点（官方 `_13924`：像素坐标减去图片宽高的一半，做居中） */
  vertices: number[];
  /** 平铺的图集像素 UV（`getRenderItems` 会再除以图集宽高） */
  uvs: number[];
  triangles: number[];
  /** 轮廓边（下标对，闭环） */
  edges: number[];
}

export interface AtlasRegionRect { x: number; y: number; width: number; height: number }

/** 射线法：点是否在多边形内。 */
function pointInOutline(px: number, py: number, polygon: OutlinePoint[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (((yi > py) !== (yj > py)) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** 点到多边形边界的最短距离。 */
function minDistanceToEdges(px: number, py: number, polygon: OutlinePoint[]): number {
  let best = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const [ax, ay] = polygon[i];
    const [bx, by] = polygon[(i + 1) % polygon.length];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    const dist = Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
    if (dist < best) best = dist;
  }
  return best;
}

/**
 * 轮廓外扩：按多边形绕向沿每个顶点的外法线平分方向外推 `margin` 像素，
 * 避免紧贴 alpha=1 像素边界导致半透明抗锯齿边缘被三角形裁掉。
 */
export function dilateOutline(
  points: OutlinePoint[],
  margin: number,
  width: number,
  height: number,
): OutlinePoint[] {
  if (margin <= 0 || points.length < 3) return points.map((p) => [...p] as OutlinePoint);
  let area2 = 0;
  for (let i = 0; i < points.length; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[(i + 1) % points.length];
    area2 += x0 * y1 - x1 * y0;
  }
  const sign = area2 >= 0 ? 1 : -1;
  const edgeNormal = (a: OutlinePoint, b: OutlinePoint): OutlinePoint => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return [0, 0];
    return [(sign * dy) / len, (-sign * dx) / len];
  };
  const out: OutlinePoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const prev = points[(i - 1 + points.length) % points.length];
    const curr = points[i];
    const next = points[(i + 1) % points.length];
    const n1 = edgeNormal(prev, curr);
    const n2 = edgeNormal(curr, next);
    let nx = n1[0] + n2[0];
    let ny = n1[1] + n2[1];
    const nLen = Math.hypot(nx, ny);
    if (nLen < 1e-6) {
      nx = n2[0];
      ny = n2[1];
    } else {
      nx /= nLen;
      ny /= nLen;
    }
    const px = Math.max(0, Math.min(width, curr[0] + nx * margin));
    const py = Math.max(0, Math.min(height, curr[1] + ny * margin));
    out.push([Math.round(px * 1000) / 1000, Math.round(py * 1000) / 1000]);
  }
  return out;
}

/**
 * 六角交错网格内部采样（借鉴 Zipzi 2D adaptive_mesh 分层思想）：
 * 在轮廓内部生成均匀、离边界留有安全距的内部控制点，让骨骼蒙皮与 FFD 形变更平滑自然。
 */
export function sampleInteriorPoints(polygon: OutlinePoint[], spacing: number): OutlinePoint[] {
  if (polygon.length < 3 || spacing <= 0) return [];
  let minX = polygon[0][0];
  let maxX = minX;
  let minY = polygon[0][1];
  let maxY = minY;
  for (const [x, y] of polygon) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const rowStep = spacing * 0.8660254;
  const borderGuard = spacing * 0.62;
  const out: OutlinePoint[] = [];
  let row = 0;
  for (let y = minY + rowStep; y < maxY - borderGuard * 0.5; y += rowStep, row++) {
    const xOffset = (row % 2 === 1) ? spacing * 0.5 : 0;
    for (let x = minX + spacing * 0.5 + xOffset; x < maxX - borderGuard * 0.5; x += spacing) {
      if (!pointInOutline(x, y, polygon)) continue;
      if (minDistanceToEdges(x, y, polygon) < borderGuard) continue;
      out.push([Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);
    }
  }
  return out;
}

export interface OutlineMeshOptions {
  /** 内部采样密度 1~5；不传或 0 表示仅保留轮廓顶点（保持向后兼容） */
  interiorDensity?: number;
  /** 轮廓外扩像素边距（如 1.5）；不传或 0 表示不外扩 */
  padding?: number;
}

export function buildMeshFromOutline(
  points: OutlinePoint[],
  region: AtlasRegionRect,
  options?: OutlineMeshOptions,
): OutlineMeshData {
  // 夹紧到贴图区域 [0, width] × [0, height] 并去除相邻重合点，避免 UV 越界采到图集邻图或退化零长边
  const clamped: OutlinePoint[] = [];
  for (const [rx, ry] of points) {
    const px = Math.max(0, Math.min(region.width, rx));
    const py = Math.max(0, Math.min(region.height, ry));
    const prev = clamped[clamped.length - 1];
    if (prev && Math.hypot(px - prev[0], py - prev[1]) < 1e-3) continue;
    clamped.push([Math.round(px * 1000) / 1000, Math.round(py * 1000) / 1000]);
  }
  if (clamped.length > 1) {
    const first = clamped[0];
    const last = clamped[clamped.length - 1];
    if (Math.hypot(last[0] - first[0], last[1] - first[1]) < 1e-3) clamped.pop();
  }
  const outline = options?.padding && options.padding > 0
    ? dilateOutline(clamped, options.padding, region.width, region.height)
    : clamped;
  let interior: OutlinePoint[] = [];
  if (options?.interiorDensity && options.interiorDensity > 0 && outline.length >= 3) {
    let minX = outline[0][0];
    let maxX = minX;
    let minY = outline[0][1];
    let maxY = minY;
    for (const [x, y] of outline) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const span = Math.max(maxX - minX, maxY - minY);
    const spacing = Math.max(12, span / (2.4 + options.interiorDensity * 1.35));
    interior = sampleInteriorPoints(outline, spacing);
  }
  const allPoints = [...outline, ...interior];
  const halfW = region.width / 2;
  const halfH = region.height / 2;
  const local: Point2[] = allPoints.map(([px, py]) => [px - halfW, py - halfH]);
  const vertices: number[] = [];
  const uvs: number[] = [];
  for (let i = 0; i < allPoints.length; i++) {
    vertices.push(local[i][0], local[i][1]);
    const u = Math.max(0, Math.min(1, allPoints[i][0] / Math.max(1, region.width)));
    const v = Math.max(0, Math.min(1, allPoints[i][1] / Math.max(1, region.height)));
    uvs.push(Math.round(u * 10000) / 10000, Math.round(v * 10000) / 10000);
  }
  const outlineEdges: IndexEdge[] = outline.map((_, i) => [i, (i + 1) % outline.length] as IndexEdge);
  const triangles: number[] = [];
  for (const [a, b, c] of triangulateMesh(local, outlineEdges)) triangles.push(a, b, c);
  const edges: number[] = [];
  for (const [a, b] of outlineEdges) edges.push(a, b);
  return { vertices, uvs, triangles, edges };
}
