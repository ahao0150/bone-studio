import type { DbAnimationData, DbBoneTimeline, DbFfdTimeline, DbIkConstraintData } from '../types';
import { encodeOrder } from '../zorderRemap';
import { dbSpineColor, type SpineLayout } from './spineBind';
import { drawSlots, type RuntimeAnimation, type RuntimeConstraint, type RuntimeTimeline, type SpineRuntime } from './spineRuntimeTypes';

function ikData(runtime: SpineRuntime): RuntimeConstraint[] {
  return runtime.data.ikConstraints ?? (runtime.data.constraints ?? []).filter((c) => runtime.is(c, 'IkConstraintData'));
}

export function convertSpineIk(runtime: SpineRuntime): DbIkConstraintData[] {
  return ikData(runtime).map((c) => {
    const setup = c.setupPose ?? c;
    return {
      name: c.name, bone: c.bones[c.bones.length - 1].name, target: c.target.name,
      chain: c.bones.length - 1, bendPositive: setup.bendDirection < 0, weight: setup.mix,
    };
  });
}

function frameList<T>(keys: Map<number, T>, end: number) {
  const list = [...keys].sort(([a], [b]) => a - b);
  return list.map(([time, value], i) => ({ duration: (list[i + 1]?.[0] ?? end) - time, value }));
}

function deformTracks(runtime: SpineRuntime, animation: RuntimeAnimation, layout: SpineLayout, fps: number, end: number): DbFfdTimeline[] {
  const result: DbFfdTimeline[] = [];
  for (const track of animation.timelines) {
    if (!runtime.is(track, 'DeformTimeline')) continue;
    const attachment = track.getAttachment?.() ?? track.attachment;
    if (!attachment || attachment.bones) continue;
    const refs = layout.references.get(attachment);
    const times = track.frames;
    const vertices = track.vertices ?? track.frameVertices;
    if (!refs || !times?.length || !vertices?.length) continue;
    let key = 0;
    const frames = Array.from({ length: end + 1 }, (_, frame) => {
      const time = frame === end ? animation.duration : frame / fps;
      while (key + 1 < times.length && times[key + 1] <= time + 1e-7) key++;
      const from = vertices[key];
      const to = vertices[key + 1];
      const start = times[key];
      const span = (times[key + 1] ?? start) - start;
      const pct = to && time >= start && span > 0 ? Math.min(1, (time - start) / span) : 0;
      const offsets = Array.from(attachment.vertices, (base, i) => {
        if (time < start - 1e-7) return 0;
        // Spine 的 deform 帧就是「相对绑定顶点的偏移」；DB 的 ffd.vertices 也是偏移，所以不减 base
        const value = from[i] + ((to?.[i] ?? from[i]) - from[i]) * pct;
        return i % 2 ? -value : value;
      });
      return { duration: frame < end ? 1 : 0, vertices: offsets };
    });
    for (const ref of refs) result.push({ ...ref, frame: frames.map((frame) => ({ ...frame, vertices: frame.vertices.slice() })) });
  }
  return result;
}

function deformProgress(runtime: SpineRuntime, track: RuntimeTimeline, frame: number, time: number, ratio: number): number {
  const curve = track.getCurvePercent;
  if (!curve) return ratio;
  return runtime.version === '3.8' ? curve.call(track, frame, ratio) : curve.call(track, time, frame);
}

export function extractLightweightSpineAnimations(runtime: SpineRuntime, fps: number): { animation: DbAnimationData[]; frames: number } {
  const { data } = runtime;
  let frames = 0;
  const animation = data.animations.map((anim): DbAnimationData => {
    const end = Math.max(1, Math.round(anim.duration * fps));
    frames += end + 1;
    const result: DbAnimationData = {
      name: anim.name,
      duration: end,
      playTimes: /idle|walk|run/i.test(anim.name) ? 0 : 1,
      bone: [],
      slot: [],
    };
    const events = new Map<number, unknown[]>([[0, []]]);
    for (const track of anim.timelines) {
      for (const event of track.events ?? []) {
        const at = Math.min(end, Math.round(event.time * fps));
        const list = events.get(at) ?? [];
        list.push({ type: 10, name: event.data.name });
        events.set(at, list);
      }
    }
    if ([...events.values()].some((list) => list.length)) {
      result.frame = frameList(events, end).map(({ duration, value }) => ({ duration, actions: value }));
    }
    return result;
  });
  return { animation, frames };
}

export function bakeSpineAnimations(runtime: SpineRuntime, layout: SpineLayout, fps: number, onProgress?: (done: number, total: number) => void) {
  const { data } = runtime;
  const skeleton = runtime.create();
  let frames = 0;
  const animation = data.animations.map((anim, index): DbAnimationData => {
    const end = Math.max(1, Math.round(anim.duration * fps));
    frames += end + 1;
    const bones = data.bones.map(() => [] as number[][]);
    const colors = data.slots.map(() => [] as ReturnType<typeof dbSpineColor>[]);
    const ik = skeleton.ikConstraints ?? skeleton.constraints?.filter((c) => runtime.is(c.data, 'IkConstraintData')) ?? [];
    const ikSamples = ik.map(() => [] as Array<{ weight: number; bendPositive: boolean }>);
    const draw = new Map<number, number[]>();
    let previousOrder = data.slots.map((s) => s.index);
    for (let f = 0; f <= end; f++) {
      runtime.apply(skeleton, anim, f === end ? anim.duration : f / fps, -1);
      skeleton.bones.forEach((b, i) => {
        const p = b.pose ?? b;
        const d = b.data.setupPose ?? b.data;
        bones[i].push([
          p.x - d.x, d.y - p.y,
          d.rotation + d.shearX - p.rotation - p.shearX,
          d.shearY - d.shearX - p.shearY + p.shearX,
          p.scaleX / (d.scaleX || 1), p.scaleY / (d.scaleY || 1),
        ]);
      });
      skeleton.slots.forEach((s, i) => colors[i].push(dbSpineColor((s.appliedPose ?? s).color)));
      ik.forEach((c, i) => {
        const p = 'appliedPose' in c ? c.appliedPose as RuntimeConstraint : c;
        ikSamples[i].push({ weight: p.mix, bendPositive: p.bendDirection < 0 });
      });
      const order = drawSlots(skeleton).map((s) => s.data.index);
      if (order.some((id, i) => id !== previousOrder[i])) {
        if (!draw.size && f > 0) draw.set(0, []);
        draw.set(f, encodeOrder(order, data.slots.length) ?? []);
        previousOrder = order;
      }
    }
    const sample = <T, U extends object>(list: T[], fn: (value: T) => U) => list.map((value, i) => ({ duration: i < end ? 1 : 0, ...fn(value) }));
    const result: DbAnimationData = { name: anim.name, duration: end, playTimes: /idle|walk|run/.test(anim.name) ? 0 : 1, bone: [], slot: [] };
    bones.forEach((keys, i) => {
      const changed = (channel: number, setup = 0) => keys.some((k) => Math.abs(k[channel] - setup) > 1e-6);
      const track: DbBoneTimeline = { name: data.bones[i].name };
      if (changed(0) || changed(1)) track.translateFrame = sample(keys, ([x, y]) => ({ x, y }));
      if (changed(2) || changed(3)) track.rotateFrame = sample(keys, (k) => ({ rotate: k[2], skew: k[3] }));
      if (changed(4, 1) || changed(5, 1)) track.scaleFrame = sample(keys, (k) => ({ x: k[4], y: k[5] }));
      if (track.translateFrame || track.rotateFrame || track.scaleFrame) result.bone!.push(track);
    });
    data.slots.forEach((slot, i) => {
      const attachmentTrack = anim.timelines.find((t) => t.slotIndex === i && t.attachmentNames);
      const times = attachmentTrack?.frames;
      const timeline = { name: slot.name } as NonNullable<DbAnimationData['slot']>[number];
      if (times?.length) {
        const setup = layout.names[i].get(slot.attachmentName ?? '') ?? -1;
        const keys = new Map([[0, setup]]);
        Array.from(times).forEach((time, j) => keys.set(Math.min(end, Math.round(time * fps)), layout.names[i].get(attachmentTrack!.attachmentNames![j] ?? '') ?? -1));
        timeline.displayFrame = frameList(keys, end);
      }
      const setup = dbSpineColor((slot.setupPose ?? slot).color);
      if (colors[i].some((c) => c.aM !== setup.aM || c.rM !== setup.rM || c.gM !== setup.gM || c.bM !== setup.bM)) {
        timeline.colorFrame = sample(colors[i], (value) => ({ value }));
      }
      if (timeline.displayFrame || timeline.colorFrame) result.slot!.push(timeline);
    });
    result.ik = ikSamples.flatMap((keys, i) => {
      const d = ik[i].data.setupPose ?? ik[i].data;
      return keys.some((k) => k.weight !== d.mix || k.bendPositive !== (d.bendDirection < 0))
        ? [{ name: ik[i].data.name, frame: sample(keys, (key) => key) }] : [];
    });
    const ffd = deformTracks(runtime, anim, layout, fps, end);
    if (ffd.length) result.ffd = ffd;
    if (draw.size) result.zOrder = { frame: frameList(draw, end).map(({ duration, value }) => ({ duration, zOrder: value })) };
    const events = new Map<number, unknown[]>([[0, []]]);
    for (const track of anim.timelines) for (const event of track.events ?? []) {
      const at = Math.min(end, Math.round(event.time * fps));
      const list = events.get(at) ?? [];
      list.push({ type: 10, name: event.data.name });
      events.set(at, list);
    }
    if ([...events.values()].some((list) => list.length)) result.frame = frameList(events, end).map(({ duration, value }) => ({ duration, actions: value }));
    onProgress?.(index + 1, data.animations.length);
    return result;
  });
  return { animation, frames };
}
