/**
 * 裁剪附件（clipping）几何。
 *
 * 算法参考 rigby2d/src/core/clipping.js（MIT OR Apache-2.0）：裁剪多边形先耳切三角化，
 * 再用 Sutherland-Hodgman 对每个绘制三角形裁剪并插值 UV。
 *
 * 坐标约定：外部输入/输出为 stage 坐标（y 向下）；内部统一转成 y 向上处理。
 */
function toUp(p: number[]): number[] {
  const out = new Array(p.length);
  for (let i = 0; i < p.length; i += 2) {
    out[i] = p[i];
    out[i + 1] = -p[i + 1];
  }
  return out;
}

function signedArea(p: number[]): number {
  let a = 0;
  for (let i = 0, n = p.length; i < n; i += 2) {
    const j = (i + 2) % n;
    a += p[i] * p[j + 1] - p[j] * p[i + 1];
  }
  return a / 2;
}

/** 简单多边形耳切三角化（y 向上、逆时针）。 */
export function triangulate(polygon: number[]): number[][] {
  let p = polygon.slice();
  if (signedArea(p) < 0) {
    const r: number[] = [];
    for (let i = p.length - 2; i >= 0; i -= 2) r.push(p[i], p[i + 1]);
    p = r;
  }
  const idx: number[] = [];
  for (let i = 0; i < p.length / 2; i++) idx.push(i);
  const x = (i: number) => p[2 * i];
  const y = (i: number) => p[2 * i + 1];
  const cross = (a: number, b: number, c: number) => (x(b) - x(a)) * (y(c) - y(a)) - (y(b) - y(a)) * (x(c) - x(a));
  const inside = (a: number, b: number, c: number, q: number) =>
    cross(a, b, q) >= 0 && cross(b, c, q) >= 0 && cross(c, a, q) >= 0;
  const out: number[][] = [];
  let guard = 0;
  while (idx.length > 3 && guard++ < 10000) {
    let clipped = false;
    for (let k = 0; k < idx.length; k++) {
      const a = idx[(k + idx.length - 1) % idx.length];
      const b = idx[k];
      const c = idx[(k + 1) % idx.length];
      if (cross(a, b, c) <= 0) continue;
      if (idx.some((q) => q !== a && q !== b && q !== c && inside(a, b, c, q))) continue;
      out.push([x(a), y(a), x(b), y(b), x(c), y(c)]);
      idx.splice(k, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (idx.length === 3) out.push(idx.flatMap((i) => [x(i), y(i)]));
  return out;
}

interface Vertex { x: number; y: number; u: number; v: number }

/** 凸多边形对凸三角形裁剪（y 向上、逆时针）。 */
function clipConvex(poly: Vertex[], tri: number[]): Vertex[] {
  let out = poly;
  for (let e = 0; e < 3 && out.length; e++) {
    const ax = tri[2 * e];
    const ay = tri[2 * e + 1];
    const bx = tri[(2 * e + 2) % 6];
    const by = tri[(2 * e + 3) % 6];
    const side = (p: Vertex) => (bx - ax) * (p.y - ay) - (by - ay) * (p.x - ax);
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const p = input[i];
      const q = input[(i + 1) % input.length];
      const sp = side(p);
      const sq = side(q);
      if (sp >= 0) out.push(p);
      if ((sp >= 0) !== (sq >= 0)) {
        const t = sp / (sp - sq);
        out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, u: p.u + (q.u - p.u) * t, v: p.v + (q.v - p.v) * t });
      }
    }
  }
  return out;
}

/** 活动裁剪区域：裁剪多边形的三角形（y 向上）。 */
export class Clipper {
  private readonly triangles: number[][];

  constructor(polygon: number[]) {
    this.triangles = triangulate(toUp(polygon));
  }

  /** 裁剪三角形网格；positions/uvs 为 stage 坐标，emit 输出 stage 坐标。 */
  clip(
    positions: ArrayLike<number>, uvs: ArrayLike<number>, triangles: ArrayLike<number>,
    emit: (positions: number[], uvs: number[], triangles: number[]) => void,
  ): void {
    const outP: number[] = [];
    const outUv: number[] = [];
    const outT: number[] = [];
    const vertex = (i: number): Vertex => ({
      x: positions[2 * i], y: -positions[2 * i + 1],
      u: uvs[2 * i] ?? 0, v: uvs[2 * i + 1] ?? 0,
    });
    for (let t = 0; t + 2 < triangles.length; t += 3) {
      let tri: Vertex[] = [vertex(triangles[t]), vertex(triangles[t + 1]), vertex(triangles[t + 2])];
      const area = (tri[1].x - tri[0].x) * (tri[2].y - tri[0].y) - (tri[1].y - tri[0].y) * (tri[2].x - tri[0].x);
      if (area < 0) tri = [tri[0], tri[2], tri[1]];
      for (const clip of this.triangles) {
        const poly = clipConvex(tri, clip);
        if (poly.length < 3) continue;
        const base = outP.length / 2;
        for (const p of poly) {
          outP.push(p.x, -p.y);
          outUv.push(p.u, p.v);
        }
        for (let k = 1; k + 1 < poly.length; k++) outT.push(base, base + k, base + k + 1);
      }
    }
    if (outT.length) emit(outP, outUv, outT);
  }
}
