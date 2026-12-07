/**
 * 网格三角化（官方 `_653._5674`）。
 *
 * **官方契约**（格式规范）：输入「全部顶点 + 轮廓边（成对）+ 手绘边（成对）」→ 输出三角形。
 * 官方实现是「先 `_3165` 做 Delaunay，再 `_5682` 逐条把约束边恢复回来」。清洁室不搬它的代码，
 * 但**契约必须一致**：
 *
 *  1. 每条 `outline` / `userEdges` 边都要真的出现在某个三角形里（否则边界会漏，权重也会飘）；
 *  2. 三角形只覆盖多边形内部，不跨到外面；
 *  3. 所有顶点（含自动布点塞进来的内部点）都要被用上。
 *
 * **为什么不能用耳切**：真实网格的顶点顺序是任意的（网格状排列 + 内部点），
 * 只有 Delaunay 才对顺序不敏感 —— 这一点被 `tests/meshTriangulate.test.ts` 用真实样例钉住了
 * （耳切版本在 `shin_01` 上只覆盖了 23.4 / 3955.0）。
 */
export type Point2 = [number, number];
export type IndexEdge = [number, number];
export type Tri = [number, number, number];

/** 有符号面积（正 = 逆时针）。 */
export function signedArea(points: Point2[]): number {
  let sum = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    sum += (points[j][0] - points[i][0]) * (points[j][1] + points[i][1]);
  }
  return sum / 2;
}

function area2(a: Point2, b: Point2, c: Point2): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

const key = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
const edgeOf = (a: number, b: number): [number, number] => (a < b ? [a, b] : [b, a]);


/** 把三角形规范成逆时针（外接圆判定依赖朝向）。 */
function orient(points: Point2[], t: Tri): Tri {
  return area2(points[t[0]], points[t[1]], points[t[2]]) >= 0
    ? t
    : [t[0], t[2], t[1]];
}

/** 点是否在外接圆内（三角形必须已按逆时针给）。 */
function inCircumcircle(p: Point2, a: Point2, b: Point2, c: Point2): boolean {
  const ax = a[0] - p[0];
  const ay = a[1] - p[1];
  const bx = b[0] - p[0];
  const by = b[1] - p[1];
  const cx = c[0] - p[0];
  const cy = c[1] - p[1];
  const det = (ax * ax + ay * ay) * (bx * cy - by * cx)
    - (bx * bx + by * by) * (ax * cy - ay * cx)
    + (cx * cx + cy * cy) * (ax * by - ay * bx);
  return det > 0;
}

/** Bowyer–Watson 增量 Delaunay：结果只含真实顶点的三角形。 */
export function delaunay(points: Point2[]): Tri[] {
  if (points.length < 3) return [];
  let minX = points[0][0];
  let maxX = minX;
  let minY = points[0][1];
  let maxY = minY;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const span = Math.max(maxX - minX, maxY - minY, 1) * 20;
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const s0 = points.length;
  const s1 = s0 + 1;
  const s2 = s0 + 2;
  const all: Point2[] = [
    ...points,
    [midX - span, midY - span],
    [midX + span, midY - span],
    [midX, midY + span],
  ];
  let triangles: Tri[] = [orient(all, [s0, s1, s2])];

  for (let i = 0; i < points.length; i++) {
    const point = all[i];
    const bad = triangles.filter((t) =>
      inCircumcircle(point, all[t[0]], all[t[1]], all[t[2]]));
    if (bad.length === 0) continue;
    const border = new Map<string, [number, number]>();
    for (const t of bad) {
      for (const [x, y] of [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]] as IndexEdge[]) {
        const k = key(x, y);
        if (border.has(k)) border.delete(k); else border.set(k, edgeOf(x, y));
      }
    }
    const badKeys = new Set(bad.map((t) => `${t[0]},${t[1]},${t[2]}`));
    triangles = triangles.filter((t) => !badKeys.has(`${t[0]},${t[1]},${t[2]}`));
    for (const [x, y] of border.values()) triangles.push(orient(all, [x, y, i]));
  }
  return triangles.filter((t) => t[0] < points.length && t[1] < points.length && t[2] < points.length);
}
/** 线段真交叉（端点接触不算）。 */
export function segmentsCross(p1: Point2, p2: Point2, p3: Point2, p4: Point2): boolean {
  const d1 = area2(p3, p4, p1);
  const d2 = area2(p3, p4, p2);
  const d3 = area2(p1, p2, p3);
  const d4 = area2(p1, p2, p4);
  return ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9))
    && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9));
}

/**
 * 检查手动绘制轮廓是否自交（对应官方 `_11503._4218` 与 `_326._3188`）：
 *  - 传 `nextPoint`：检查新增边 `(last, nextPoint)` 是否与已有轮廓边交叉；
 *  - `close = true`：检查闭合边 `(last, first)` 是否与中间轮廓边交叉；
 *  - 两者都省略：检查整条闭合多边形自身是否有任意非相邻边交叉。
 */
export function outlineSelfIntersects(
  points: Point2[],
  nextPoint?: Point2,
  close = false,
): boolean {
  const n = points.length;
  if (nextPoint) {
    if (n < 2) return false;
    const last = points[n - 1];
    for (let i = 0; i < n - 2; i++) {
      if (segmentsCross(last, nextPoint, points[i], points[i + 1])) return true;
    }
    return false;
  }
  if (close) {
    if (n < 4) return false;
    const last = points[n - 1];
    const first = points[0];
    for (let i = 1; i < n - 2; i++) {
      if (segmentsCross(last, first, points[i], points[i + 1])) return true;
    }
    return false;
  }
  if (n < 4) return false;
  for (let i = 0; i < n; i++) {
    const a1 = points[i];
    const a2 = points[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const b1 = points[j];
      const b2 = points[(j + 1) % n];
      if (segmentsCross(a1, a2, b1, b2)) return true;
    }
  }
  return false;
}

/** 收集所有与线段 (a,b) 真交叉且未锁定的无向边。 */
function collectCrossingEdges(
  triangles: Tri[],
  points: Point2[],
  a: number,
  b: number,
  locked?: ReadonlySet<string>,
): IndexEdge[] {
  const seen = new Set<string>();
  const out: IndexEdge[] = [];
  for (const t of triangles) {
    for (const [u, v] of [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]] as IndexEdge[]) {
      if (u === a || u === b || v === a || v === b) continue;
      const k = key(u, v);
      if (seen.has(k) || locked?.has(k)) continue;
      if (segmentsCross(points[a], points[b], points[u], points[v])) {
        seen.add(k);
        out.push(edgeOf(u, v));
      }
    }
  }
  return out;
}

/** 翻转一条共享边；四边形必须**严格凸**（两条对角线互跨），成功时返回新对角线 `[x, y]`。 */
function flipEdge(points: Point2[], triangles: Tri[], u: number, v: number): IndexEdge | null {
  const want = key(u, v);
  let at = -1;
  let bt = -1;
  for (let i = 0; i < triangles.length; i++) {
    const t = triangles[i];
    if (key(t[0], t[1]) === want || key(t[1], t[2]) === want || key(t[2], t[0]) === want) {
      if (at < 0) at = i;
      else if (bt < 0) { bt = i; break; }
    }
  }
  if (at < 0 || bt < 0) return null;
  const x = triangles[at].find((i) => i !== u && i !== v);
  const y = triangles[bt].find((i) => i !== u && i !== v);
  if (x === undefined || y === undefined || x === y) return null;
  const pu = points[u];
  const pv = points[v];
  const px = points[x];
  const py = points[y];
  const a1 = area2(pu, pv, px);
  const a2 = area2(pu, pv, py);
  const b1 = area2(px, py, pu);
  const b2 = area2(px, py, pv);
  if (Math.abs(a1) < 1e-12 || Math.abs(a2) < 1e-12 || Math.abs(b1) < 1e-12 || Math.abs(b2) < 1e-12) return null;
  // 严格凸性：x/y 落在 uv 两侧，且 u/v 落在 xy 两侧（漏掉后者会翻转凹四边形导致三角形自叠撕裂）
  if (a1 * a2 >= 0 || b1 * b2 >= 0) return null;
  triangles[at] = orient(points, [x, y, v]);
  triangles[bt] = orient(points, [y, x, u]);
  return edgeOf(x, y);
}

/** 找出严格落在线段 (a, b) 内部的共线顶点（按参数 t 递增排序）。 */
function collinearInteriorVertices(points: Point2[], a: number, b: number): number[] {
  const pa = points[a];
  const pb = points[b];
  const dx = pb[0] - pa[0];
  const dy = pb[1] - pa[1];
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return [];
  const len = Math.sqrt(len2);
  const hits: Array<{ idx: number; t: number }> = [];
  for (let i = 0; i < points.length; i++) {
    if (i === a || i === b) continue;
    const p = points[i];
    const dist = Math.abs(area2(pa, pb, p)) / len;
    if (dist > 1e-6) continue;
    const t = ((p[0] - pa[0]) * dx + (p[1] - pa[1]) * dy) / len2;
    if (t > 1e-6 && t < 1 - 1e-6) hits.push({ idx: i, t });
  }
  hits.sort((l, r) => l.t - r.t);
  return hits.map((h) => h.idx);
}

/** 简单多边形耳切（用于退化空腔兜底，保证任何简单半腔都能无重叠三角化）。 */
function earClipSimple(points: Point2[], poly: number[]): Tri[] {
  if (poly.length < 3) return [];
  if (poly.length === 3) {
    const tri = orient(points, [poly[0], poly[1], poly[2]]);
    return Math.abs(area2(points[tri[0]], points[tri[1]], points[tri[2]])) > 1e-12 ? [tri] : [];
  }
  // 规范为逆时针（area2 > 0 为左转）
  const ring = [...poly];
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = points[ring[i]];
    const q = points[ring[(i + 1) % ring.length]];
    area += p[0] * q[1] - q[0] * p[1];
  }
  if (area < 0) ring.reverse();

  const pointInTri = (p: Point2, a: Point2, b: Point2, c: Point2): boolean => {
    const c1 = area2(a, b, p);
    const c2 = area2(b, c, p);
    const c3 = area2(c, a, p);
    return c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9;
  };

  const out: Tri[] = [];
  let guard = ring.length * ring.length + 16;
  while (ring.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < ring.length; i++) {
      const prev = ring[(i - 1 + ring.length) % ring.length];
      const curr = ring[i];
      const next = ring[(i + 1) % ring.length];
      const pa = points[prev];
      const pb = points[curr];
      const pc = points[next];
      if (area2(pa, pb, pc) <= 1e-12) continue;
      let containsOther = false;
      for (let j = 0; j < ring.length; j++) {
        const idx = ring[j];
        if (idx === prev || idx === curr || idx === next) continue;
        if (pointInTri(points[idx], pa, pb, pc)) { containsOther = true; break; }
      }
      if (containsOther) continue;
      out.push(orient(points, [prev, curr, next]));
      ring.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (ring.length === 3 && Math.abs(area2(points[ring[0]], points[ring[1]], points[ring[2]])) > 1e-12) {
    out.push(orient(points, [ring[0], ring[1], ring[2]]));
  }
  return out;
}

/** 空腔切分兜底（对应官方 `_653._5682` 的两半重剖分思想）：移除被 (a,b) 穿过的三角形，两侧半腔各自耳切。 */
function restoreConstraintCavity(points: Point2[], triangles: Tri[], a: number, b: number): void {
  const removed: Tri[] = [];
  const kept: Tri[] = [];
  for (const t of triangles) {
    const crosses = ([[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]] as IndexEdge[]).some(([u, v]) =>
      u !== a && u !== b && v !== a && v !== b && segmentsCross(points[a], points[b], points[u], points[v]));
    if (crosses) removed.push(t);
    else kept.push(t);
  }
  if (removed.length === 0) return;
  const edgeCount = new Map<string, [number, number]>();
  for (const t of removed) {
    for (const [u, v] of [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]] as IndexEdge[]) {
      const k = key(u, v);
      if (edgeCount.has(k)) edgeCount.delete(k);
      else edgeCount.set(k, [u, v]);
    }
  }
  const adj = new Map<number, number[]>();
  const link = (u: number, v: number) => {
    const list = adj.get(u);
    if (list) list.push(v); else adj.set(u, [v]);
  };
  for (const [u, v] of edgeCount.values()) { link(u, v); link(v, u); }
  const walkChain = (side: 1 | -1): number[] => {
    const nexts = (adj.get(a) ?? []).filter((n) => area2(points[a], points[b], points[n]) * side > 0);
    if (nexts.length === 0) return [];
    const chain = [a, nexts[0]];
    const visited = new Set(chain);
    let curr = nexts[0];
    for (let guard = 0; guard <= edgeCount.size + 2; guard++) {
      if (curr === b) return chain;
      const cand = (adj.get(curr) ?? []).find((n) =>
        !visited.has(n) && (n === b || area2(points[a], points[b], points[n]) * side > 0));
      if (cand === undefined) break;
      chain.push(cand);
      visited.add(cand);
      curr = cand;
    }
    return [];
  };
  const left = walkChain(1);
  const right = walkChain(-1);
  if (left.length < 3 || right.length < 3) return;
  triangles.length = 0;
  triangles.push(...kept, ...earClipSimple(points, left), ...earClipSimple(points, right));
}

/** 单段无内共线顶点的约束边恢复：Sloan 队列翻边 + 空腔兜底 + 新边局部 Delaunay 优化。 */
function restoreSimpleConstraint(
  points: Point2[],
  triangles: Tri[],
  a: number,
  b: number,
  locked?: ReadonlySet<string>,
): void {
  if (hasEdge(triangles, a, b)) return;
  const queue = collectCrossingEdges(triangles, points, a, b, locked);
  const created: IndexEdge[] = [];
  let stalled = 0;
  let guard = 0;
  while (queue.length > 0 && stalled < queue.length && guard++ < 4096) {
    const [u, v] = queue.shift()!;
    if (!hasEdge(triangles, u, v)) continue;
    const flipped = flipEdge(points, triangles, u, v);
    if (flipped) {
      stalled = 0;
      const [x, y] = flipped;
      if (key(x, y) !== key(a, b)) created.push(flipped);
      if (
        x !== a && x !== b && y !== a && y !== b
        && segmentsCross(points[a], points[b], points[x], points[y])
      ) {
        queue.push(flipped);
      }
    } else {
      stalled++;
      queue.push([u, v]);
    }
  }
  if (!hasEdge(triangles, a, b)) {
    restoreConstraintCavity(points, triangles, a, b);
    return;
  }
  // 恢复新产生非约束边的 Delaunay 性质（减少狭长碎片三角形）
  const constraintKey = key(a, b);
  let swapped = true;
  let pass = 0;
  while (swapped && pass++ < 16) {
    swapped = false;
    for (let i = 0; i < created.length; i++) {
      const [u, v] = created[i];
      const k = key(u, v);
      if (k === constraintKey || locked?.has(k) || !hasEdge(triangles, u, v)) continue;
      let at = -1;
      let bt = -1;
      for (let ti = 0; ti < triangles.length; ti++) {
        const t = triangles[ti];
        if (key(t[0], t[1]) === k || key(t[1], t[2]) === k || key(t[2], t[0]) === k) {
          if (at < 0) at = ti; else { bt = ti; break; }
        }
      }
      if (at < 0 || bt < 0) continue;
      const ta = orient(points, triangles[at]);
      const y = triangles[bt].find((idx) => idx !== u && idx !== v);
      if (y === undefined) continue;
      if (inCircumcircle(points[y], points[ta[0]], points[ta[1]], points[ta[2]])) {
        const next = flipEdge(points, triangles, u, v);
        if (next) {
          created[i] = next;
          swapped = true;
        }
      }
    }
  }
}

/** 把一条约束边恢复进三角化（支持共线中间点拆分、Sloan 队列翻边与空腔兜底），返回恢复出的子边。 */
export function restoreConstraint(
  points: Point2[],
  triangles: Tri[],
  a: number,
  b: number,
  locked?: ReadonlySet<string>,
): IndexEdge[] {
  const mids = collinearInteriorVertices(points, a, b);
  const chain = [a, ...mids, b];
  const segments: IndexEdge[] = [];
  for (let i = 0; i + 1 < chain.length; i++) {
    const u = chain[i];
    const v = chain[i + 1];
    restoreSimpleConstraint(points, triangles, u, v, locked);
    segments.push(edgeOf(u, v));
  }
  return segments;
}

/** 从边表走出一条闭环（只含轮廓顶点）。 */
function outlineLoop(outline: IndexEdge[], vertexCount: number): number[] {
  if (outline.length < 3) return [];
  const adj = new Map<number, number[]>();
  const link = (a: number, b: number) => {
    const list = adj.get(a);
    if (list) list.push(b); else adj.set(a, [b]);
  };
  for (const [a, b] of outline) { link(a, b); link(b, a); }
  const start = outline[0][0];
  const loop = [start];
  let prev = -1;
  let cursor = start;
  for (let guard = 0; guard <= outline.length; guard++) {
    const neighbours = (adj.get(cursor) ?? []).filter((n) => n !== prev);
    const step = neighbours.find((n) => n === start && loop.length >= 3)
      ?? neighbours.find((n) => !loop.includes(n));
    if (step === undefined) break;
    if (step === start) return loop;
    loop.push(step);
    prev = cursor;
    cursor = step;
  }
  return loop.length >= 3 ? loop : [];
}

/** 射线法：点是否在多边形内。 */
function pointInPolygon(p: Point2, polygon: Point2[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (((yi > p[1]) !== (yj > p[1])) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * 约束三角化。`outline` / `userEdges` 都是**顶点下标对**（与 `display.edges` / `display.userEdges` 同形）。
 * 有 `outline` 时会额外丢掉质心落在轮廓外的三角形 —— Delaunay 覆盖的是**凸包**，凹多边形必须裁。
 */
export function triangulateMesh(
  vertices: Point2[],
  outline: IndexEdge[] = [],
  userEdges: IndexEdge[] = [],
): Tri[] {
  if (vertices.length < 3) return [];
  const triangles = delaunay(vertices);
  if (triangles.length === 0) return [];
  const validEdge = ([a, b]: IndexEdge) => a !== b && a >= 0 && b >= 0 && a < vertices.length && b < vertices.length;
  const locked = new Set<string>();
  for (const [a, b] of outline.map(([u, v]) => edgeOf(u, v)).filter(validEdge)) {
    for (const [su, sv] of restoreConstraint(vertices, triangles, a, b, locked)) {
      locked.add(key(su, sv));
    }
  }

  const loop = outlineLoop(outline, vertices.length);
  const polygon = loop.map((index) => vertices[index]);
  const inside = triangles.filter(([a, b, c]) => {
    if (Math.abs(area2(vertices[a], vertices[b], vertices[c])) <= 1e-9) return false;
    if (polygon.length < 3) return true;
    const cx = (vertices[a][0] + vertices[b][0] + vertices[c][0]) / 3;
    const cy = (vertices[a][1] + vertices[b][1] + vertices[c][1]) / 3;
    return pointInPolygon([cx, cy], polygon);
  });

  for (const [a, b] of userEdges.map(([u, v]) => edgeOf(u, v)).filter(validEdge)) {
    for (const [su, sv] of restoreConstraint(vertices, inside, a, b, locked)) {
      locked.add(key(su, sv));
    }
  }
  return inside.filter(([a, b, c]) => Math.abs(area2(vertices[a], vertices[b], vertices[c])) > 1e-9);
}

/** 三角形面积和（测试用：判断有没有重叠 / 漏面）。 */
export function triangleAreaSum(vertices: Point2[], triangles: Tri[]): number {
  return triangles.reduce((total, [a, b, c]) =>
    total + Math.abs(area2(vertices[a], vertices[b], vertices[c])) / 2, 0);
}

/** 边是否出现在三角形集合里。 */
export function hasEdge(triangles: Tri[], a: number, b: number): boolean {
  const want = key(a, b);
  return triangles.some(([x, y, z]) => key(x, y) === want || key(y, z) === want || key(z, x) === want);
}