import { curveBezierY, curvePercent, parseCurve } from './spineNative/util';

export type SpineBoneKey = Record<string, unknown>;
export type SpineBoneTracks = Record<string, SpineBoneKey[]>;
export type SpineBoneProperty = 'translate' | 'rotate' | 'scale' | 'shear';
type Axis = 'x' | 'y';
type Bezier = [number, number, number, number];

export const SPINE_BONE_TRACK = /^(rotate|(?:translate|scale|shear)[xy]?)$/;
export const spineKeyTime = (key: SpineBoneKey) => Number(key.time ?? 0);

export function spineBoneFields(track: string): string[] {
  return track === 'rotate' || /[xy]$/.test(track) ? ['value'] : ['x', 'y'];
}

export function spineBoneKeyValue(key: SpineBoneKey, track: string, field: string): number {
  return Number(key[field] ?? (track === 'rotate' ? key.angle : undefined) ?? (track.startsWith('scale') ? 1 : 0));
}

export function spineBoneCurve(key: SpineBoneKey, next: SpineBoneKey, track: string, field: string, version: string): Bezier | 'stepped' | null {
  if (key.curve === 'stepped') return 'stepped';
  if (typeof key.curve === 'number') {
    return [key.curve, Number(key.c2 ?? 0), Number(key.c3 ?? 1), Number(key.c4 ?? 1)];
  }
  if (!Array.isArray(key.curve)) return parseCurve(key.curve);
  const points = key.curve.slice(field === 'y' ? 4 : 0, field === 'y' ? 8 : 4).map(Number);
  if (points.length !== 4 || !points.every(Number.isFinite)) return null;
  if (/^3\./.test(version)) return points as Bezier;
  const t0 = spineKeyTime(key), dt = spineKeyTime(next) - t0;
  const v0 = spineBoneKeyValue(key, track, field), dv = spineBoneKeyValue(next, track, field) - v0;
  if (dt <= 0) return null;
  return [(points[0] - t0) / dt, dv ? (points[1] - v0) / dv : 0, (points[2] - t0) / dt, dv ? (points[3] - v0) / dv : 1];
}

export function sampleSpineBoneTrack(keys: SpineBoneKey[], track: string, field: string, version: string, time: number): number | undefined {
  if (!keys.length || time < spineKeyTime(keys[0]) - 1e-9) return undefined;
  let lo = 0, hi = keys.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (spineKeyTime(keys[mid]) <= time + 1e-9) lo = mid;
    else hi = mid;
  }
  const key = keys[lo], next = keys[lo + 1];
  const start = spineBoneKeyValue(key, track, field);
  if (!next) return start;
  const rate = (time - spineKeyTime(key)) / (spineKeyTime(next) - spineKeyTime(key));
  const curve = spineBoneCurve(key, next, track, field, version);
  if (curve === 'stepped') return start;
  const end = spineBoneKeyValue(next, track, field);
  if (Array.isArray(key.curve) && !/^3\./.test(version) && curve && end === start) {
    // 等值端点（p0 = p3 = start）也可以有非水平控制点，不能复用 p3 = 1 的 curvePercent。
    const axis = field === 'y' ? 4 : 0;
    const cy1 = Number(key.curve[axis + 1]);
    const cy2 = Number(key.curve[axis + 3]);
    if (!Number.isFinite(cy1) || !Number.isFinite(cy2)) return start;
    return curveBezierY(curve[0], cy1, curve[2], cy2, start, start, rate);
  }
  return start + (end - start) * curvePercent(curve, rate);
}

export function sampleSpineBoneAxis(tracks: SpineBoneTracks, property: SpineBoneProperty, axis: Axis, version: string, time: number): number {
  const split = `${property}${axis}`;
  return sampleSpineBoneTrack(tracks[split] ?? [], split, 'value', version, time)
    ?? sampleSpineBoneTrack(tracks[property] ?? [], property, property === 'rotate' ? 'value' : axis, version, time)
    ?? (property === 'scale' ? 1 : 0);
}
