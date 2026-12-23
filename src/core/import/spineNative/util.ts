/**
 * 自研 Spine 解析内核的基础工具。
 *
 * 目标：产出的数据结构与 `spineRuntimeTypes.ts` 中的 Runtime* 接口同构，
 * 这样 spineBind / spineAnimation / spinePreview 等下游代码无需改动即可消费。
 * 只依赖 Spine JSON 的公开字段（格式事实），不复制官方运行时源码。
 */

/** 宽松的原始 JSON 对象；只在解析期使用。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Raw = Record<string, any>;

export const num = (v: unknown, fallback = 0): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Spine 颜色：`"rrggbbaa"`（可省略 alpha）→ 0..1 的 r/g/b/a 与官方一致的顺序。 */
export function parseColor(value: unknown): { r: number; g: number; b: number; a: number } {
  if (typeof value !== 'string') return { r: 1, g: 1, b: 1, a: 1 };
  const hex = value.trim();
  if (hex.length < 6) return { r: 1, g: 1, b: 1, a: 1 };
  const byte = (at: number) => parseInt(hex.slice(at, at + 2), 16) / 255;
  return {
    r: byte(0), g: byte(2), b: byte(4),
    a: hex.length >= 8 ? byte(6) : 1,
  };
}

export function parseColorOrNull(value: unknown): { r: number; g: number; b: number; a: number } | null {
  return typeof value === 'string' ? parseColor(value) : null;
}

/** 3.8 `inherit` 字符串与 4.x `transform` 字符串 → 官方 TransformMode 数字。 */
export function transformMode(value: unknown): { inherit: number; mode: string } {
  const mode = str(value);
  switch (mode) {
    case 'onlyTranslation': return { inherit: 1, mode };
    case 'noRotationOrReflection': return { inherit: 2, mode };
    case 'noScale': return { inherit: 3, mode };
    case 'noScaleOrReflection': return { inherit: 4, mode };
    default: return { inherit: 0, mode: 'normal' };
  }
}

/** Spine 曲线 control 点展开：`"0.25,0.1,0.75,0.9"` 或数字；返回 4 个控制点或 null。 */
export function parseCurve(value: unknown): [number, number, number, number] | null {
  if (typeof value === 'number') return [0, value, 1, value];
  if (typeof value !== 'string') return null;
  const parts = value.split(',').map((v) => Number(v.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  return [parts[0], parts[1], parts[2], parts[3]];
}

/**
 * Spine 的曲线求值：给定 key 索引与段内时间比例 t（0..1），返回缓动后的比例。
 * 语义与 Spine 运行时一致（三次贝塞尔；`stepped` 单独处理）。
 */
/** 三次贝塞尔求值：给定归一化 x 控制点 (cx1, cx2)、任意端点 y (p0, p3) 与 y 控制点 (cy1, cy2)，解 x(u)=t 处的 y。 */
export function curveBezierY(
  cx1: number, cy1: number, cx2: number, cy2: number,
  p0: number, p3: number, t: number,
): number {
  if (t <= 0) return p0;
  if (t >= 1) return p3;
  const bezier = (a: number, b: number, c: number, d: number, u: number) => {
    const v = 1 - u;
    return v * v * v * a + 3 * v * v * u * b + 3 * v * u * u * c + u * u * u * d;
  };
  const dx = (u: number) => bezier(0, cx1, cx2, 1, u) - t;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (dx(mid) < 0) lo = mid;
    else hi = mid;
  }
  return bezier(p0, cy1, cy2, p3, (lo + hi) / 2);
}

export function curvePercent(curve: [number, number, number, number] | null, t: number): number {
  if (!curve) return t;
  return curveBezierY(curve[0], curve[1], curve[2], curve[3], 0, 1, t);
}

/** 时间轴曲线：每帧后携带下一段曲线，`getCurvePercent(frame, percent)` 与官方同名方法语义一致。 */
export interface CurveTrack {
  getCurvePercent(frame: number, percent: number): number;
  getCurveType(frame: number): number;
}

export function buildCurves(rawKeys: Raw[], duration: number): {
  frames: number[];
  curves: Array<[number, number, number, number] | 'stepped' | null>;
} {
  const frames = rawKeys.map((key) => num(key.time));
  const curves = rawKeys.map((key, i) => {
    const next = rawKeys[i + 1];
    if (!next) return null;
    if (key.curve === 'stepped') return 'stepped' as const;
    return parseCurve(key.curve);
  });
  if (frames.length && frames[frames.length - 1] < duration) {
    // 末帧之后保持末值；官方以最后一个 key 的 duration 为终点
  }
  return { frames, curves };
}

/** 生成与官方 RuntimeTimeline 相同的曲线方法。 */
export function curveMethods(frames: number[], curves: Array<[number, number, number, number] | 'stepped' | null>): CurveTrack {
  return {
    getCurvePercent(frame, percent) {
      const curve = curves[frame];
      if (curve === 'stepped') return 0;
      return curvePercent(curve, percent);
    },
    getCurveType(frame) {
      const curve = curves[frame];
      if (curve === 'stepped') return 1;
      return curve ? 0 : 2;
    },
  };
}

/** 把 `[x0,y0,x1,y1,...]` 扁平数组按 2 维打包为 `[x, y]` 数组。 */
export function pairs(values: ArrayLike<number>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i + 1 < values.length; i += 2) out.push([values[i], values[i + 1]]);
  return out;
}
