/**
 * Spine 动画解析：把 JSON 关键帧转成与官方 `Animation.timelines` 同构的对象。
 *
 * 只负责结构与曲线；求值（apply）在自研 Skeleton 中实现（第二期）。
 */
import type { RuntimeAnimation, RuntimeAttachment, RuntimeConstraint, RuntimeTimeline } from '../spineRuntimeTypes';
import type { ParseResult } from './parse';
import { buildCurves, curveMethods, num, parseColor, str, type Raw } from './util';

interface AnimContext {
  data: ParseResult;
  boneIndex: Map<string, number>;
  slotIndex: Map<string, number>;
  attachments: Map<string, Map<string, Map<string, RuntimeAttachment>>>;
  constraints: Map<string, RuntimeConstraint>;
}

function lastFrame(keys: Raw[]): number {
  return keys.length ? num(keys[keys.length - 1].time) : 0;
}

function boneTimeline(ctx: AnimContext, kind: string, keys: Raw[], boneIndex: number): RuntimeTimeline {
  const { frames, curves } = buildCurves(keys, 0);
  const methods = curveMethods(frames, curves);
  if (kind === 'rotate') return { __kind: 'RotateTimeline', boneIndex, frames, rotate: keys.map((k) => num(k.value ?? k.angle)), ...methods } as unknown as RuntimeTimeline;
  if (kind === 'translate') return { __kind: 'TranslateTimeline', boneIndex, frames, x: keys.map((k) => num(k.x)), y: keys.map((k) => num(k.y)), ...methods } as unknown as RuntimeTimeline;
  if (kind === 'scale') return { __kind: 'ScaleTimeline', boneIndex, frames, x: keys.map((k) => num(k.x, 1)), y: keys.map((k) => num(k.y, 1)), ...methods } as unknown as RuntimeTimeline;
  if (kind === 'shear') return { __kind: 'ShearTimeline', boneIndex, frames, x: keys.map((k) => num(k.x)), y: keys.map((k) => num(k.y)), ...methods } as unknown as RuntimeTimeline;
  return { __kind: 'InheritTimeline', boneIndex, frames, inherit: keys.map((k) => num(k.inherit)), ...methods } as unknown as RuntimeTimeline;
}

function deformTimeline(ctx: AnimContext, slotName: string, attName: string, keys: Raw[], slotIndex: number): RuntimeTimeline | null {
  const attachment = ctx.attachments.get('default')?.get(slotName)?.get(attName)
    ?? [...(ctx.attachments.get('default')?.get(slotName)?.values() ?? [])].find((a) => a.name === attName);
  if (!attachment) return null;
  const list = keys;
  const { frames, curves } = buildCurves(list, 0);
  const len = (attachment as unknown as { deformLength?: number }).deformLength
    ?? (attachment.bones ? attachment.worldVerticesLength : attachment.vertices.length);
  const vertexFrames = list.map((k) => {
    const out = new Array(len).fill(0);
    const start = num(k.offset, 0);
    const src = (k.vertices ?? []) as number[];
    for (let i = 0; i < src.length && start + i < out.length; i++) out[start + i] = num(src[i]);
    return out;
  });
  return {
    __kind: 'DeformTimeline', slotIndex, frames, attachment,
    getAttachment: () => attachment,
    frameVertices: vertexFrames,
    vertices: vertexFrames,
    ...curveMethods(frames, curves),
  } as unknown as RuntimeTimeline;
}

function slotTimelines(ctx: AnimContext, slotName: string, tracks: Raw, slotIndex: number): RuntimeTimeline[] {
  const out: RuntimeTimeline[] = [];
  for (const [kind, value] of Object.entries(tracks)) {
    if (kind === 'deform') {
      for (const [attName, keys] of Object.entries(value as Record<string, Raw[]>)) {
        const timeline = deformTimeline(ctx, slotName, attName, keys as Raw[], slotIndex);
        if (timeline) out.push(timeline);
      }
      continue;
    }
    if (!Array.isArray(value)) continue;
    const keys = value as Raw[];
    const { frames, curves } = buildCurves(keys, 0);
    const methods = curveMethods(frames, curves);
    if (kind === 'attachment') {
      out.push({
        __kind: 'AttachmentTimeline', slotIndex, frames,
        attachmentNames: keys.map((k) => (typeof k.name === 'string' ? k.name : null)),
      } as unknown as RuntimeTimeline);
    } else if (kind === 'color' || kind === 'rgba') {
      out.push({
        __kind: 'RGBATimeline', slotIndex, frames,
        rgba: keys.flatMap((k) => {
          const c = parseColor(k.color);
          return [c.r, c.g, c.b, c.a];
        }),
        ...methods,
      } as unknown as RuntimeTimeline);
    } else if (kind === 'rgba2' || kind === 'rgb2') {
      out.push({
        __kind: kind === 'rgba2' ? 'RGBA2Timeline' : 'RGB2Timeline', slotIndex, frames,
        rgba: keys.flatMap((k) => {
          const c = parseColor(k.color);
          return [c.r, c.g, c.b, c.a];
        }),
        rgb2: keys.flatMap((k) => {
          const c = parseColor(k.color2);
          return [c.r, c.g, c.b];
        }),
        ...methods,
      } as unknown as RuntimeTimeline);
    }
  }
  return out;
}

function drawOrderTimeline(ctx: AnimContext, keys: Raw[], slotCount: number): RuntimeTimeline {
  const { frames, curves } = buildCurves(keys, 0);
  const base = Array.from({ length: slotCount }, (_, i) => i);
  return {
    __kind: 'DrawOrderTimeline', frames, drawOrders: keys.map((k) => {
      const order = [...base];
      for (const offset of (k.offsets ?? []) as Array<{ slot: string; offset: number }>) {
        const at = ctx.slotIndex.get(offset.slot);
        if (at === undefined) continue;
        const from = order.indexOf(at);
        if (from < 0) continue;
        order.splice(from, 1);
        order.splice(Math.max(0, Math.min(order.length, from + num(offset.offset))), 0, at);
      }
      return order;
    }), ...curveMethods(frames, curves),
  } as unknown as RuntimeTimeline;
}

function eventTimeline(keys: Raw[]): RuntimeTimeline {
  const { frames, curves } = buildCurves(keys, 0);
  return {
    __kind: 'EventTimeline', frames,
    events: keys.map((k) => ({
      data: { name: str(k.name) }, time: num(k.time),
      intValue: num(k.int), floatValue: num(k.float), stringValue: str(k.string),
    })), ...curveMethods(frames, curves),
  } as unknown as RuntimeTimeline;
}

function constraintTimelines(ctx: AnimContext, raw: Raw): RuntimeTimeline[] {
  const out: RuntimeTimeline[] = [];
  const push = (kind: string, constraintName: string, keys: Raw[], fields: Record<string, (k: Raw) => number>) => {
    const constraint = ctx.constraints.get(constraintName);
    if (!constraint) return;
    const { frames, curves } = buildCurves(keys, 0);
    const values: Record<string, number[]> = {};
    for (const [field, read] of Object.entries(fields)) values[field] = keys.map(read);
    out.push({
      __kind: kind, constraint, constraintIndex: -1,
      frames, ...values, ...curveMethods(frames, curves),
    } as unknown as RuntimeTimeline);
  };
  for (const [name, keys] of Object.entries((raw.ik ?? {}) as Record<string, Raw[]>)) {
    push('IkConstraintTimeline', name, keys, {
      mix: (k) => num(k.mix, 1), softness: (k) => num(k.softness),
      bendDirection: (k) => (k.bendPositive === false ? -1 : 1),
      compress: (k) => (k.compress ? 1 : 0), stretch: (k) => (k.stretch ? 1 : 0),
    });
  }
  for (const [name, keys] of Object.entries((raw.transform ?? {}) as Record<string, Raw[]>)) {
    push('TransformConstraintTimeline', name, keys, {
      rotate: (k) => num(k.rotate), x: (k) => num(k.x), y: (k) => num(k.y),
      scaleX: (k) => num(k.scaleX), scaleY: (k) => num(k.scaleY), shearY: (k) => num(k.shearY),
      mixRotate: (k) => num(k.mixRotate, 1),
      mixX: (k) => num(k.mixX, 1),
      mixY: (k) => (k.mixY !== undefined ? num(k.mixY) : num(k.mixX, 1)),
      mixScaleX: (k) => num(k.mixScaleX, 1),
      mixScaleY: (k) => (k.mixScaleY !== undefined ? num(k.mixScaleY) : num(k.mixScaleX, 1)),
      mixShearY: (k) => num(k.mixShearY, 1),
    });
  }
  for (const [name, value] of Object.entries((raw.path ?? {}) as Record<string, Raw>)) {
    // 4.x：{ position: [...], spacing: [...], mix: [...] }；3.8/编辑写入可能是单个数组
    const obj = (Array.isArray(value) ? { position: value } : value) as Record<string, Raw[]>;
    const channels: Array<[string, Raw[], Record<string, (k: Raw) => number>]> = [
      ['position', obj.position ?? [], { position: (k) => num(k.value ?? k.position) }],
      ['spacing', obj.spacing ?? [], { spacing: (k) => num(k.value ?? k.spacing) }],
      ['mix', obj.mix ?? [], {
        mixRotate: (k) => num(k.mixRotate ?? k.rotateMix, 1),
        mixX: (k) => num(k.mixX ?? k.translateMix, 1),
        mixY: (k) => num(k.mixY ?? k.translateMix, 1),
      }],
    ];
    for (const [channel, keys, fields] of channels) {
      if (!keys.length) continue;
      const before = out.length;
      push('PathConstraintTimeline', name, keys, fields);
      for (let i = before; i < out.length; i++) {
        (out[i] as unknown as { pathChannel: string }).pathChannel = channel;
      }
    }
  }
  for (const [name, keys] of Object.entries((raw.physics ?? {}) as Record<string, Raw[]>)) {
    push('PhysicsConstraintTimeline', name, keys, {
      mixX: (k) => num(k.mixX, 1), mixY: (k) => num(k.mixY, 1), mixRotate: (k) => num(k.mixRotate, 1),
      mixScaleX: (k) => num(k.mixScaleX, 1), mixShearX: (k) => num(k.mixShearX, 1),
      mixInertia: (k) => num(k.mixInertia, 1), mixStrength: (k) => num(k.mixStrength, 1),
      mixDamping: (k) => num(k.mixDamping, 1), mixMass: (k) => num(k.mixMass, 1),
      mixWind: (k) => num(k.mixWind, 1), mixGravity: (k) => num(k.mixGravity, 1),
    });
  }
  for (const [name, value] of Object.entries((raw.slider ?? {}) as Record<string, Raw>)) {
    const constraint = ctx.constraints.get(name);
    if (!constraint) continue;
    const obj = value as Raw;
    for (const channel of ['time', 'mix'] as const) {
      const keys = obj[channel];
      if (!Array.isArray(keys)) continue;
      const { frames } = buildCurves(keys as Raw[], 0);
      out.push({
        __kind: 'SliderTimeline', constraint, sliderChannel: channel, frames,
        values: (keys as Raw[]).map((k) => num(k.value)),
      } as unknown as RuntimeTimeline);
    }
  }
  return out;
}

function parseAnimation(name: string, raw: Raw, data: ParseResult): RuntimeAnimation {
  const ctx: AnimContext = {
    data,
    boneIndex: data.__index.boneIndex,
    slotIndex: data.__index.slotIndex,
    attachments: data.__index.attachments,
    constraints: data.__index.constraints,
  };
  const timelines: RuntimeTimeline[] = [];
  for (const [boneName, tracks] of Object.entries((raw.bones ?? {}) as Record<string, Raw>)) {
    const at = ctx.boneIndex.get(boneName);
    if (at === undefined) continue;
    for (const [kind, keys] of Object.entries(tracks)) {
      if (!Array.isArray(keys)) continue;
      timelines.push(boneTimeline(ctx, kind, keys, at));
    }
  }
  for (const [slotName, tracks] of Object.entries((raw.slots ?? {}) as Record<string, Raw>)) {
    const at = ctx.slotIndex.get(slotName);
    if (at === undefined) continue;
    timelines.push(...slotTimelines(ctx, slotName, tracks, at));
  }
  // 3.8：deform 在 animations.<anim>.deform.<skin>.<slot>.<attachment>
  for (const slots of Object.values((raw.deform ?? {}) as Record<string, Record<string, Record<string, Raw[]>>>)) {
    for (const [slotName, atts] of Object.entries(slots)) {
      const at = ctx.slotIndex.get(slotName);
      if (at === undefined) continue;
      for (const [attName, keys] of Object.entries(atts)) {
        if (!Array.isArray(keys)) continue;
        const timeline = deformTimeline(ctx, slotName, attName, keys, at);
        if (timeline) timelines.push(timeline);
      }
    }
  }
  // 4.2/4.3：attachments.<skin>.<slot>.<attachment>.deform
  for (const slots of Object.values((raw.attachments ?? {}) as Record<string, Record<string, Record<string, Raw>>>)) {
    for (const [slotName, atts] of Object.entries(slots)) {
      const at = ctx.slotIndex.get(slotName);
      if (at === undefined) continue;
      for (const [attName, tracks] of Object.entries(atts)) {
        const t = tracks as Raw;
        if (Array.isArray(t.deform)) {
          const timeline = deformTimeline(ctx, slotName, attName, t.deform, at);
          if (timeline) timelines.push(timeline);
        }
        if (Array.isArray(t.sequence)) {
          const { frames } = buildCurves(t.sequence, 0);
          timelines.push({
            __kind: 'SequenceTimeline', slotIndex: at, frames,
            sequenceKeys: (t.sequence as Raw[]).map((k) => ({
              time: num(k.time), mode: str(k.mode) || 'hold',
              index: num(k.index), delay: k.delay === undefined ? undefined : num(k.delay),
            })),
          } as unknown as RuntimeTimeline);
        }
      }
    }
  }
  if (Array.isArray(raw.drawOrder)) timelines.push(drawOrderTimeline(ctx, raw.drawOrder as Raw[], data.slots.length));
  if (Array.isArray(raw.events)) timelines.push(eventTimeline(raw.events as Raw[]));
  timelines.push(...constraintTimelines(ctx, raw));
  const duration = timelines.reduce((max, t) => {
    const frames = (t as unknown as { frames?: ArrayLike<number> }).frames;
    return frames?.length ? Math.max(max, Number(frames[frames.length - 1])) : max;
  }, 0);
  return {
    name, duration, timelines,
    // 求值在自研 Skeleton 中完成（第二期）；这里保留空实现以匹配接口
    apply: () => {},
  } as unknown as RuntimeAnimation;
}

export function parseAnimations(json: Raw, data: ParseResult): RuntimeAnimation[] {
  const animations = (json.animations ?? {}) as Record<string, Raw>;
  return Object.entries(animations).map(([name, raw]) => parseAnimation(name, raw, data));
}
