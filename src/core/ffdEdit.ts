/**
 * FFD（网格变形）编辑 —— M4 的「FFD 可视化编辑」。
 *
 * 数据契约（§23.12–23.18 已格式验证）：
 *   - `animation.ffd[]` 可按皮肤、槽位和附件区分轨道，每条轨道有自己的 `offset`；
 *   - 每个关键帧的 `vertices` 是**偏移量**（不是绝对坐标），索引 = `offset + 顶点浮点索引`；
 *   - 求值是 `base[i] = display.vertices[i] + lerp(frame.vertices[offset+i], next.vertices[offset+i])`
 *     （`runtime/animation.ts` 的 `sampleFfd`）。
 *
 * 写帧沿用骨骼时间轴的同一套插帧语义（`editing.ts` 的 `setBoneTransform`）：
 * 命中已有帧就改；落在区间里就把该帧一分为二；在末尾之后则缩短末帧并追加。
 */
import type { DbAnimationData, DbDisplayData, DbFfdFrame, DbFfdTimeline } from './types';
import { sampleFfd } from './runtime/animation';

const EPS = 1e-4;
const round = (value: number) => Math.round(value * 1000) / 1000;

/** 每条帧的起始帧号（累加 duration；缺省 duration = 1，见 §14.3）。 */
export function ffdFrameStarts(frames: DbFfdFrame[]): number[] {
  const starts: number[] = [];
  let at = 0;
  for (const frame of frames) {
    starts.push(round(at));
    at += frame.duration ?? 1;
  }
  return starts;
}

const startPositions = ffdFrameStarts;

export interface FfdDisplayTarget {
  display: DbDisplayData;
  skinName?: string;
}

export function findFfdTimelineForDisplay(
  tracks: readonly DbFfdTimeline[] | undefined, display: DbDisplayData, skinName?: string,
): DbFfdTimeline | undefined {
  const name = display.name || display.path;
  return tracks?.find((track) => name && track.name === name && track.skin === (skinName || 'default'))
    ?? tracks?.find((track) => (!track.name || track.name === display.name || track.name === display.path)
      && (!track.skin || track.skin === skinName || (track.skin === 'default' && !skinName)));
}

export function ffdTimelineOf(
  animation: DbAnimationData, slot: string, target?: FfdDisplayTarget,
): DbFfdTimeline | null {
  if (!target) return animation.ffd?.find((timeline) => timeline.slot === slot) ?? null;
  const tracks = animation.ffd?.filter((timeline) => timeline.slot === slot);
  return findFfdTimelineForDisplay(tracks, target.display, target.skinName) ?? null;
}

function ensureTimeline(animation: DbAnimationData, slot: string, target?: FfdDisplayTarget): DbFfdTimeline {
  const existing = ffdTimelineOf(animation, slot, target);
  if (existing && !target) return existing;
  const name = target?.display.name || target?.display.path;
  const skin = target ? target.skinName || 'default' : undefined;
  if (existing && existing.name === name && existing.skin === skin) return existing;

  // 旧轨道可能同时用于多个附件或皮肤。复制已有变形，再对当前附件写入。
  const created: DbFfdTimeline = existing ? structuredClone(existing) : { slot, frame: [] };
  if (target) Object.assign(created, { name, skin });
  (animation.ffd ??= []).push(created);
  return created;
}

/** 当前帧上某个顶点的 FFD 偏移（没有轨道/帧时是 0,0）。 */
export function readFfdVertex(
  timeline: DbFfdTimeline | null, position: number, vertex: number, vertexCount: number,
): [number, number] {
  const empty: [number, number] = [0, 0];
  if (!timeline || vertex < 0 || vertex >= vertexCount) return empty;
  const values = sampleFfd(timeline, position, timeline.offset ?? 0, vertexCount * 2);
  if (!values) return empty;
  return [values[vertex * 2], values[vertex * 2 + 1]];
}

/**
 * 把某个顶点在当前帧的 FFD 偏移增加 `(dx, dy)`。
 * 新帧会先以**当前采样值**为底（这样只动被拖的那个顶点，其余顶点保持不变）。
 */
export function setFfdVertex(
  animation: DbAnimationData, slot: string, position: number, vertex: number,
  dx: number, dy: number, vertexCount: number, target?: FfdDisplayTarget,
): boolean {
  if (vertex < 0 || vertex >= vertexCount) return false;
  if (target && !target.display.name && !target.display.path) return false;
  const timeline = ensureTimeline(animation, slot, target);
  const floatCount = vertexCount * 2;
  const offset = timeline.offset ?? 0;
  const values = Array.from(sampleFfd(timeline, position, offset, floatCount) ?? new Array(floatCount).fill(0));
  values[vertex * 2] = round(values[vertex * 2] + dx);
  values[vertex * 2 + 1] = round(values[vertex * 2 + 1] + dy);

  const duration = Math.max(1, animation.duration ?? 1);
  const at = Math.min(duration, Math.max(0, position));
  const frames = timeline.frame ?? (timeline.frame = []);
  const write = (frame: DbFfdFrame) => {
    const target = frame.vertices ?? (frame.vertices = []);
    for (let i = 0; i < floatCount; i++) target[offset + i] = values[i];
  };

  if (frames.length === 0) {
    if (at > EPS) frames.push({ duration: round(at), tweenEasing: 0 });
    frames.push({ duration: Math.max(0.01, round(duration - at)), tweenEasing: 0 });
    write(frames[frames.length - 1]);
    return true;
  }

  const starts = startPositions(frames);
  const exact = starts.findIndex((start) => Math.abs(start - at) < EPS);
  if (exact >= 0) {
    write(frames[exact]);
    return true;
  }

  for (let i = 0; i < frames.length; i++) {
    const span = frames[i].duration ?? 1;
    if (at > starts[i] + EPS && at < starts[i] + span - EPS) {
      const head = frames[i];
      const split = at - starts[i];
      const tail: DbFfdFrame = {
        duration: Math.max(0.01, round(span - split)),
        tweenEasing: head.tweenEasing,
        curve: head.curve,
        curveSamples: head.curveSamples,
      };
      head.duration = round(split);
      write(tail);
      frames.splice(i + 1, 0, tail);
      return true;
    }
  }

  const lastIndex = frames.length - 1;
  const tail: DbFfdFrame = { duration: Math.max(0.01, round(duration - at)), tweenEasing: 0 };
  write(tail);
  const lastSpan = frames[lastIndex].duration ?? 1;
  frames[lastIndex].duration = Math.max(0.01, round(lastSpan - (duration - at)));
  frames.push(tail);
  return true;
}

/** 当前播放头是不是这条 FFD 轨道上某个带偏移的帧的起点。没有 vertices 的占位帧不算键。 */
export function ffdKeyAt(
  animation: DbAnimationData | null | undefined, slot: string, position: number, target?: FfdDisplayTarget,
): boolean {
  const timeline = animation ? ffdTimelineOf(animation, slot, target) : null;
  if (!timeline?.frame?.length) return false;
  const starts = startPositions(timeline.frame);
  const index = starts.findIndex((start) => Math.abs(start - position) < EPS);
  return index >= 0 && (timeline.frame[index].vertices?.length ?? 0) > 0;
}

function dropFrame(frames: DbFfdFrame[], index: number): void {
  if (frames.length <= 1) {
    frames.splice(0, frames.length);
    return;
  }
  const removed = frames[index];
  const span = removed.duration ?? 1;
  if (index + 1 < frames.length) {
    frames[index + 1].duration = (frames[index + 1].duration ?? 1) + span;
  } else {
    frames[index - 1].duration = (frames[index - 1].duration ?? 1) + span;
  }
  frames.splice(index, 1);
}

/**
 * 删掉当前帧的 FFD 键，时长并进相邻帧。轨道被掏空就整条去掉。
 * 只清偏移会让帧还在，旗杆会一直亮。
 */
export function removeFfdKeyframe(
  animation: DbAnimationData, slot: string, position: number, target?: FfdDisplayTarget,
): boolean {
  if (target && !target.display.name && !target.display.path) return false;
  const source = ffdTimelineOf(animation, slot, target);
  if (!source?.frame?.length) return false;
  const starts = startPositions(source.frame);
  const index = starts.findIndex((start) => Math.abs(start - position) < EPS);
  if (index < 0 || (source.frame[index].vertices?.length ?? 0) === 0) return false;
  const timeline = ensureTimeline(animation, slot, target);
  const frames = timeline.frame!;
  dropFrame(frames, index);
  if (frames.every((frame) => (frame.vertices?.length ?? 0) === 0)) {
    const tracks = animation.ffd!;
    const remaining = tracks.filter((track) => track !== timeline && track.slot === slot);
    // 保留空的专属轨道，避免渲染回退到仍供其他附件使用的旧轨道。
    if (!target || !findFfdTimelineForDisplay(remaining, target.display, target.skinName)) {
      tracks.splice(tracks.indexOf(timeline), 1);
    }
  }
  return true;
}

/** 清掉某个槽位的整条 FFD 轨道。 */
export function removeFfdTrack(animation: DbAnimationData, slot: string): boolean {
  const list = animation.ffd;
  if (!list) return false;
  const index = list.findIndex((timeline) => timeline.slot === slot);
  if (index < 0) return false;
  list.splice(index, 1);
  return true;
}

/** 清掉某一帧的 FFD（把该帧的偏移归零；帧本身保留）。 */
export function clearFfdFrame(
  animation: DbAnimationData, slot: string, position: number,
): boolean {
  const timeline = ffdTimelineOf(animation, slot);
  if (!timeline?.frame?.length) return false;
  const starts = startPositions(timeline.frame);
  const index = starts.findIndex((start) => Math.abs(start - position) < EPS);
  if (index < 0) return false;
  delete timeline.frame[index].vertices;
  return true;
}

function expandFfdFrameValues(timeline: DbFfdTimeline, frame: DbFfdFrame, floatCount: number): number[] {
  const out = new Array<number>(floatCount).fill(0);
  const verts = frame.vertices ?? [];
  const isWindowed = (timeline.axisHead?.length ?? 0) > 0
    || (timeline.axisTail?.length ?? 0) > 0
    || (frame.offset ?? 0) > 0;
  if (isWindowed) {
    const head = timeline.axisHead ?? [];
    const tail = timeline.axisTail ?? [];
    const fromOffset = frame.offset ?? 0;
    for (let i = 0; i < floatCount; i++) {
      if (i < fromOffset) out[i] = round(head[i] ?? 0);
      else {
        const at = i - fromOffset;
        out[i] = round(at >= verts.length ? (tail[at - verts.length] ?? 0) : (verts[at] ?? 0));
      }
    }
    return out;
  }
  const baseOffset = timeline.offset ?? 0;
  for (let i = 0; i < floatCount; i++) out[i] = round(verts[baseOffset + i] ?? 0);
  return out;
}

/**
 * 把可能来自 `.dbbin` 窗口形态或稀疏形态的 FFD 轨道规范化为 JSON 全长数组形态（每帧 `vertices.length === floatCount`），
 * 保留已有全部变形值并消除后续插帧/插值的窗口错位风险。
 */
export function normalizeFfdTimeline(timeline: DbFfdTimeline, floatCount: number): void {
  const frames = timeline.frame ?? [];
  const needs = (timeline.axisHead?.length ?? 0) > 0
    || (timeline.axisTail?.length ?? 0) > 0
    || (timeline.offset ?? 0) !== 0
    || frames.some((f) => f.offset !== undefined || (f.vertices?.length ?? 0) !== floatCount);
  if (!needs) return;
  timeline.frame = frames.map((frame) => {
    const next: DbFfdFrame = { ...frame, vertices: expandFfdFrameValues(timeline, frame, floatCount) };
    delete next.offset;
    return next;
  });
  delete timeline.axisHead;
  delete timeline.axisTail;
  delete timeline.offset;
}

export interface SetFfdKeyframeOptions {
  skin?: string;
  name?: string;
  tweenEasing?: number | null;
  curve?: number[];
}

/**
 * 在指定帧写入完整的 FFD 顶点偏移数组（相对绑定网格顶点的增量 `[dx0, dy0, ...]`）。
 * - 空轨道且 `position > 0` 时，自动在 0 帧补全零偏移起点，确保 `[0, position)` 过渡自然；
 * - 命中已有关键帧则原地覆盖并更新补间，未命中则按帧号有序插入并重算 `duration`；
 * - 支持 `position === animation.duration` 的末尾闭合关键帧（`duration = 0`）。
 * 返回更新后轨道上全部关键帧的帧号列表。
 */
export function setFfdKeyframe(
  animation: DbAnimationData,
  slot: string,
  position: number,
  fullVertices: number[],
  options?: SetFfdKeyframeOptions,
): number[] {
  const timeline = ensureTimeline(animation, slot);
  if (options?.name && !timeline.name) timeline.name = options.name;
  if (options?.skin !== undefined && timeline.skin === undefined) timeline.skin = options.skin;

  const floatCount = fullVertices.length;
  normalizeFfdTimeline(timeline, floatCount);

  const duration = Math.max(0, animation.duration ?? 0);
  const at = round(Math.max(0, Math.min(duration, position)));
  const items: Array<{ at: number; f: DbFfdFrame }> = [];
  let t = 0;
  for (const frame of timeline.frame ?? []) {
    items.push({
      at: round(t),
      f: { ...frame, vertices: frame.vertices ? [...frame.vertices] : new Array<number>(floatCount).fill(0) },
    });
    t += frame.duration ?? 1;
  }
  if (items.length === 0 && at > EPS) {
    items.push({ at: 0, f: { duration: 0, tweenEasing: 0, vertices: new Array<number>(floatCount).fill(0) } });
  }

  const roundedVertices = fullVertices.map(round);
  const hit = items.find((item) => Math.abs(item.at - at) < EPS);
  if (hit) {
    hit.f.vertices = roundedVertices;
    delete hit.f.offset;
    if (options?.curve) {
      hit.f.curve = [...options.curve];
      hit.f.tweenEasing = options.tweenEasing ?? 0;
      delete hit.f.curveSamples;
    } else if (options?.tweenEasing !== undefined) {
      if (options.tweenEasing === null) delete hit.f.tweenEasing;
      else hit.f.tweenEasing = options.tweenEasing;
      delete hit.f.curve;
      delete hit.f.curveSamples;
    }
  } else {
    const created: DbFfdFrame = { duration: 0, vertices: roundedVertices };
    if (options?.curve) {
      created.curve = [...options.curve];
      created.tweenEasing = options.tweenEasing ?? 0;
    } else if (options?.tweenEasing !== undefined) {
      if (options.tweenEasing !== null) created.tweenEasing = options.tweenEasing;
    } else {
      created.tweenEasing = 0;
    }
    items.push({ at, f: created });
  }

  items.sort((a, b) => a.at - b.at);
  const out: DbFfdFrame[] = items.map((item, i) => ({
    ...item.f,
    duration: i < items.length - 1 ? round(items[i + 1].at - item.at) : Math.max(0, round(duration - item.at)),
  }));
  for (const frame of out) {
    if (frame.tweenEasing === null) delete frame.tweenEasing;
  }
  timeline.frame = out;
  return items.map((item) => item.at);
}

/**
 * 删除指定帧的 FFD 关键帧（包括全零帧）：
 * - 删除非首帧（`index > 0`）时，把时长并入**前一帧**，保持所有后续关键帧的帧号不动；
 * - 删除首帧且仍有后续帧时，把时长并入后一帧；轨道清空时移除整条轨道。
 */
export function deleteFfdKeyframe(
  animation: DbAnimationData, slot: string, position: number,
): { removed: boolean; keys: number[] } {
  const timeline = ffdTimelineOf(animation, slot);
  if (!timeline?.frame?.length) return { removed: false, keys: [] };
  const starts = startPositions(timeline.frame);
  const index = starts.findIndex((start) => Math.abs(start - position) < EPS);
  if (index < 0) return { removed: false, keys: starts };
  const nextFrames = timeline.frame.map((f) => ({ ...f }));
  if (nextFrames.length <= 1) {
    removeFfdTrack(animation, slot);
    return { removed: true, keys: [] };
  }
  const span = nextFrames[index].duration ?? 1;
  if (index > 0) {
    nextFrames[index - 1].duration = round((nextFrames[index - 1].duration ?? 1) + span);
  } else {
    nextFrames[1].duration = round((nextFrames[1].duration ?? 1) + span);
  }
  nextFrames.splice(index, 1);
  timeline.frame = nextFrames;
  return { removed: true, keys: startPositions(nextFrames) };
}
