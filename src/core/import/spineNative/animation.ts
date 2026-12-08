/**
 * 自研 Spine 动画求值：把 timeline 关键帧应用到骨架姿态。
 * 曲线与插值语义按公开格式实现；不含官方源码。
 */
import type { RuntimeAnimation, RuntimeTimeline } from '../spineRuntimeTypes';
import { sampleSpineBoneTrack, type SpineBoneKey } from '../spineBoneTracks';
import type { NativeBone, NativeSkeleton } from './skeleton';

type Track = RuntimeTimeline & Record<string, unknown>;

interface Located { index: number; percent: number }

function locate(frames: ArrayLike<number>, time: number): Located {
  const n = frames.length;
  if (n === 0) return { index: 0, percent: 0 };
  if (time <= frames[0]) return { index: 0, percent: 0 };
  for (let i = 0; i < n - 1; i++) {
    if (time < frames[i + 1]) {
      const span = frames[i + 1] - frames[i];
      return { index: i, percent: span > 0 ? (time - frames[i]) / span : 1 };
    }
  }
  return { index: n - 2, percent: 1 };
}

function eased(track: Track, located: Located): number {
  if (located.percent >= 1) return 1;
  const curve = track.getCurvePercent as ((frame: number, percent: number) => number) | undefined;
  const percent = curve ? curve.call(track, located.index, located.percent) : located.percent;
  return Math.max(0, Math.min(1, percent));
}

function lerp(a: number, b: number, p: number): number {
  return a + (b - a) * p;
}

function sampleNumber(track: Track, values: number[], time: number): number {
  const frames = track.frames as ArrayLike<number>;
  if (!frames?.length) return values[0] ?? 0;
  const at = locate(frames, time);
  if (at.index >= values.length - 1) return values[values.length - 1] ?? 0;
  return lerp(values[at.index] ?? 0, values[at.index + 1] ?? 0, eased(track, at));
}

const setup = (bone: NativeBone) => bone.data.setupPose ?? bone.data;

export function applyTimelines(skeleton: NativeSkeleton, animation: RuntimeAnimation, time: number): void {
  for (const raw of animation.timelines) {
    const track = raw as unknown as Track;
    const kind = track.__kind as string | undefined;
    if (!kind) continue;
    if (typeof track.spineBoneTrack === 'string') {
      const bone = skeleton.bones[track.boneIndex as number];
      if (!bone) continue;
      const name = track.spineBoneTrack;
      const sample = (field: string) => sampleSpineBoneTrack(track.spineBoneKeys as SpineBoneKey[], name, field, String(track.spineVersion), time);
      const base = setup(bone);
      if (name === 'rotate') {
        const value = sample('value');
        if (value !== undefined) bone.rotation = base.rotation + value;
      } else {
        const axis = /[xy]$/.test(name) ? name.slice(-1) : '';
        const x = axis === 'y' ? undefined : sample(axis ? 'value' : 'x');
        const y = axis === 'x' ? undefined : sample(axis ? 'value' : 'y');
        if (name.startsWith('translate')) {
          if (x !== undefined) bone.x = base.x + x;
          if (y !== undefined) bone.y = base.y + y;
        } else if (name.startsWith('scale')) {
          if (x !== undefined) bone.scaleX = base.scaleX * x;
          if (y !== undefined) bone.scaleY = base.scaleY * y;
        } else {
          if (x !== undefined) bone.shearX = base.shearX + x;
          if (y !== undefined) bone.shearY = base.shearY + y;
        }
      }
    } else if (kind === 'InheritTimeline') {
      const bone = skeleton.bones[track.boneIndex as number];
      if (!bone) continue;
      const frames = track.frames as ArrayLike<number>;
      if (!frames?.length || time < frames[0]) continue;
      const at = locate(frames, time);
      bone.inherit = (track.inherit as number[])[at.index + (at.percent === 1 ? 1 : 0)];
    } else if (kind === 'RGBATimeline' || kind === 'RGBA2Timeline') {
      applyColor(skeleton, track, time);
    } else if (kind === 'AttachmentTimeline') {
      const slot = skeleton.slots[track.slotIndex as number];
      if (!slot) continue;
      const frames = track.frames as ArrayLike<number>;
      const names = track.attachmentNames as Array<string | null>;
      if (!frames?.length) continue;
      // 首个关键帧之前保留 setup 附件（与官方语义一致）
      if (time < frames[0]) continue;
      const at = locate(frames, time);
      const index = at.percent >= 1 ? Math.min(names.length - 1, at.index + 1) : at.index;
      slot.attachmentName = names[index] ?? null;
    } else if (kind === 'DeformTimeline') {
      applyDeform(skeleton, track, time);
    } else if (kind === 'DrawOrderTimeline') {
      const frames = track.frames as ArrayLike<number>;
      const orders = track.drawOrders as number[][];
      if (!orders?.length) continue;
      const at = locate(frames, time);
      const order = orders[Math.min(at.index, orders.length - 1)];
      if (order?.length) skeleton.drawOrder = order.map((i) => skeleton.slots[i]).filter(Boolean);
    } else if (kind === 'IkConstraintTimeline') {
      const frames = track.frames as ArrayLike<number>;
      // 首个关键帧之前保持 setup 混合值
      if (!frames?.length || time < frames[0]) continue;
      const name = (track.constraint as { name?: string } | undefined)?.name;
      const state = name ? skeleton.ikStates.get(name) : undefined;
      if (state) {
        state.mix = sampleNumber(track, track.mix as number[], time);
        state.softness = sampleNumber(track, track.softness as number[], time);
        state.bendPositive = sampleNumber(track, track.bendDirection as number[], time) > 0;
        state.compress = sampleNumber(track, track.compress as number[], time) > 0.5;
        state.stretch = sampleNumber(track, track.stretch as number[], time) > 0.5;
      }
    } else if (kind === 'TransformConstraintTimeline') {
      const frames = track.frames as ArrayLike<number>;
      if (!frames?.length || time < frames[0]) continue;
      const name = (track.constraint as { name?: string } | undefined)?.name;
      const state = name ? skeleton.transformStates.get(name) : undefined;
      if (state) {
        state.rotate = sampleNumber(track, track.mixRotate as number[], time);
        state.x = sampleNumber(track, track.mixX as number[], time);
        state.y = sampleNumber(track, track.mixY as number[], time);
        state.scaleX = sampleNumber(track, track.mixScaleX as number[], time);
        state.scaleY = sampleNumber(track, track.mixScaleY as number[], time);
        state.shearY = sampleNumber(track, track.mixShearY as number[], time);
      }
    } else if (kind === 'PathConstraintTimeline') {
      const frames = track.frames as ArrayLike<number>;
      if (!frames?.length || time < frames[0]) continue;
      const name = (track.constraint as { name?: string } | undefined)?.name;
      const state = name ? skeleton.pathStates.get(name) : undefined;
      const channel = (track as unknown as { pathChannel?: string }).pathChannel;
      if (state) {
        if (channel === 'position') state.position = sampleNumber(track, (track.position as number[]) ?? [], time);
        else if (channel === 'spacing') state.spacing = sampleNumber(track, (track.spacing as number[]) ?? [], time);
        else {
          state.mixRotate = sampleNumber(track, (track.mixRotate as number[]) ?? [1], time);
          state.mixX = sampleNumber(track, (track.mixX as number[]) ?? [1], time);
          state.mixY = sampleNumber(track, (track.mixY as number[]) ?? [1], time);
        }
      }
    } else if (kind === 'PhysicsConstraintTimeline') {
      const frames = track.frames as ArrayLike<number>;
      if (!frames?.length || time < frames[0]) continue;
      const name = (track.constraint as { name: string }).name;
      const values = skeleton.physicsParameters.get(name) ?? {};
      values[String(track.physicsChannel)] = sampleNumber(track, track.values as number[], time);
      skeleton.physicsParameters.set(name, values);
    } else if (kind === 'SliderTimeline') {
      const frames = track.frames as ArrayLike<number>;
      if (!frames?.length || time < frames[0]) continue;
      const name = (track.constraint as { name?: string } | undefined)?.name;
      const state = name ? skeleton.sliderStates.get(name) : undefined;
      if (state) {
        const channel = (track as unknown as { sliderChannel?: string }).sliderChannel;
        const value = sampleNumber(track, (track.values as number[]) ?? [], time);
        if (channel === 'time') state.time = value;
        else state.mix = value;
      }
    } else if (kind === 'SequenceTimeline') {
      const slot = skeleton.slots[track.slotIndex as number];
      if (!slot) continue;
      const keys = track.sequenceKeys as Array<{ time: number; mode: string; index: number; delay?: number }> | undefined;
      const att = slot.getAttachment() as unknown as { sequence?: { count?: number; setupIndex?: number } } | null;
      const count = Math.max(1, att?.sequence?.count ?? 1);
      if (!keys?.length) continue;
      const index = sequenceIndexAt(keys, time, count);
      if (index !== null) slot.sequenceIndex = index;
    }
    // 事件由 Player 的播放头派发。
  }
}

function applyColor(skeleton: NativeSkeleton, track: Track, time: number): void {
  const slot = skeleton.slots[track.slotIndex as number];
  if (!slot) return;
  const channels = track.channels as Array<{ dark: boolean; field: 'r' | 'g' | 'b' | 'a'; keys: SpineBoneKey[] }>;
  for (const { dark, field, keys } of channels) {
    const value = sampleSpineBoneTrack(keys, 'color', 'value', String(track.spineVersion), time);
    if (value === undefined) continue;
    const target = dark ? (slot.darkColor ??= { r: 0, g: 0, b: 0, a: 1 }) : slot.color;
    target[field] = Math.max(0, Math.min(1, value));
  }
}

function applyDeform(skeleton: NativeSkeleton, track: Track, time: number): void {
  const slot = skeleton.slots[track.slotIndex as number];
  const attachment = slot?.getAttachment();
  if (!slot || !attachment || (attachment !== track.attachment && attachment.getSourceMesh?.() !== track.attachment)) return;
  const frames = track.frames as ArrayLike<number>;
  const list = (track.frameVertices ?? track.vertices) as number[][];
  if (!frames?.length || !list?.length || time < frames[0]) return;
  const at = locate(frames, time);
  const p = eased(track, at);
  const from = list[at.index] ?? [];
  const to = list[at.index + 1] ?? from;
  // 复用插槽上已有的变形缓冲：长度不变时避免逐帧分配（网格顶点数可能上百）
  let out = slot.deform as number[] | undefined;
  if (!out || out.length !== from.length) out = new Array(from.length);
  for (let i = 0; i < from.length; i++) out[i] = lerp(from[i] ?? 0, to[i] ?? from[i] ?? 0, p);
  slot.deform = out;
}

/** 序列帧索引（参考 rigby2d sequence.js 的 sequenceIndexAt）。 */
function sequenceIndexAt(
  keys: Array<{ time: number; mode: string; index: number; delay?: number }>,
  time: number, count: number,
): number | null {
  let k = -1;
  let delay = 0;
  for (let i = 0; i < keys.length && (keys[i].time ?? 0) <= time; i++) {
    k = i;
    delay = keys[i].delay ?? delay;
  }
  if (k < 0) return null;
  const key = keys[k];
  const mode = key.mode || 'hold';
  const index = key.index ?? 0;
  if (mode === 'hold' || count <= 1) return Math.min(count - 1, Math.max(0, index));
  const steps = delay > 0 ? Math.floor((time - key.time) / delay + 1e-6) : 0;
  const reverse = mode.endsWith('Reverse');
  const base = mode.replace('Reverse', '');
  let f = index + steps;
  if (base === 'once') f = Math.min(f, count - 1);
  else if (base === 'loop') f %= count;
  else if (base === 'pingpong') {
    const period = 2 * (count - 1);
    f %= period;
    if (f >= count) f = period - f;
  }
  return reverse ? count - 1 - f : f;
}
