import type { DbArmatureData } from '../types';
import type { SpineVersion } from './spineSource';
import {
  ensureAnimation, ensureSkinAttachments, FRAME_EPS, frameToTime, isSpine38, isSpine43, iterSkins,
  keyTimesToFrames, mutateSpineJson, readSpineJson, removeKeyByTime, sampleNumberKeys, upsertKeyByTime,
  type SpineConstraintKind, type SpineJsonDoc, type SpineSequenceMode,
} from './spineEditBase';

export { hasBinaryOnlySpineSource, hasEditableSpineSource, type SpineConstraintKind, type SpineSequenceMode } from './spineEditBase';

export interface SpineConstraintItem {
  kind: SpineConstraintKind;
  name: string;
  bones: string[];
  target: string;
  order: number;
  props: Record<string, number | string | boolean>;
}

export interface SpineClippingItem {
  skin: string;
  slot: string;
  attachment: string;
  end: string;
  convex?: boolean;
  vertices: number[];
}

export interface SpineSequenceItem {
  skin: string;
  slot: string;
  attachment: string;
  path: string;
  count: number;
  start: number;
  digits: number;
  setup: number;
}

export interface SpineSequenceKey {
  mode: SpineSequenceMode;
  index: number;
  delay: number;
}

function constraintList(doc: SpineJsonDoc, kind: SpineConstraintKind, version: string): Array<Record<string, unknown>> {
  if (version === '4.3') {
    return (doc.constraints ?? []).filter((c) => c.type === kind);
  }
  if (kind === 'slider') return [];
  const arr = doc[kind];
  return Array.isArray(arr) ? arr : [];
}

function findConstraintRecord(doc: SpineJsonDoc, kind: SpineConstraintKind, name: string, version: string): Record<string, unknown> | undefined {
  return constraintList(doc, kind, version).find((c) => c.name === name);
}

/** 列出当前骨架所有 Spine 专有约束（Transform / Path / Physics / Slider）。 */
export function listSpineConstraints(armature: DbArmatureData | undefined): SpineConstraintItem[] {
  const doc = readSpineJson(armature);
  if (!doc || !armature?.spineSource) return [];
  const version = armature.spineSource.version;
  const out: SpineConstraintItem[] = [];
  const kinds: SpineConstraintKind[] = ['transform', 'path', 'physics', 'slider'];
  for (const kind of kinds) {
    for (const raw of constraintList(doc, kind, version)) {
      const name = String(raw.name ?? '');
      if (!name) continue;
      const bones = Array.isArray(raw.bones) ? raw.bones.map(String) : raw.bone ? [String(raw.bone)] : [];
      const target = String(raw.source ?? raw.target ?? raw.animation ?? '');
      const order = Number(raw.order ?? 0);
      const props: Record<string, number | string | boolean> = {};
      if (kind === 'transform') {
        const v38 = isSpine38(version);
        props.mixRotate = Number(raw[v38 ? 'rotateMix' : 'mixRotate'] ?? 1);
        props.mixX = Number(raw[v38 ? 'translateMix' : 'mixX'] ?? 1);
        props.mixY = Number(raw[v38 ? 'translateMix' : 'mixY'] ?? props.mixX);
        props.mixScaleX = Number(raw[v38 ? 'scaleMix' : 'mixScaleX'] ?? 1);
        props.mixScaleY = Number(raw[v38 ? 'scaleMix' : 'mixScaleY'] ?? props.mixScaleX);
        props.mixShearY = Number(raw[v38 ? 'shearMix' : 'mixShearY'] ?? 1);
        props.rotation = Number(raw.rotation ?? 0);
        props.x = Number(raw.x ?? 0);
        props.y = Number(raw.y ?? 0);
        props.scaleX = Number(raw.scaleX ?? 0);
        props.scaleY = Number(raw.scaleY ?? 0);
        props.shearY = Number(raw.shearY ?? 0);
        props.local = Boolean(raw.local);
        props.relative = Boolean(raw.relative);
      } else if (kind === 'path') {
        const v38 = isSpine38(version);
        props.position = Number(raw.position ?? 0);
        props.spacing = Number(raw.spacing ?? 0);
        props.mixRotate = Number(raw[v38 ? 'rotateMix' : 'mixRotate'] ?? 1);
        props.mixX = Number(raw[v38 ? 'translateMix' : 'mixX'] ?? 1);
        props.mixY = Number(raw[v38 ? 'translateMix' : 'mixY'] ?? props.mixX);
        props.rotation = Number(raw.rotation ?? 0);
        props.positionMode = String(raw.positionMode ?? 'percent');
        props.spacingMode = String(raw.spacingMode ?? 'length');
        props.rotateMode = String(raw.rotateMode ?? 'tangent');
      } else if (kind === 'physics') {
        props.inertia = Number(raw.inertia ?? 0.5);
        props.strength = Number(raw.strength ?? 100);
        props.damping = Number(raw.damping ?? 0.85);
        props.mass = Number(raw.mass ?? 1);
        props.wind = Number(raw.wind ?? 0);
        props.gravity = Number(raw.gravity ?? 0);
        props.mix = Number(raw.mix ?? 1);
        props.x = Number(raw.x ?? 0);
        props.y = Number(raw.y ?? 0);
        props.rotate = Number(raw.rotate ?? 0);
        props.scaleX = Number(raw.scaleX ?? 0);
        props.shearX = Number(raw.shearX ?? 0);
        props.limit = Number(raw.limit ?? 5000);
      } else if (kind === 'slider') {
        props.animation = String(raw.animation ?? '');
        props.time = Number(raw.time ?? 0);
        props.mix = Number(raw.mix ?? 1);
        props.loop = Boolean(raw.loop);
        props.additive = Boolean(raw.additive);
      }
      out.push({ kind, name, bones, target, order, props });
    }
  }
  return out;
}

/** 新建 Spine 专有约束（按当前骨架版本写入对应结构）。 */
export function addSpineConstraint(
  armature: DbArmatureData,
  kind: SpineConstraintKind,
  opts: { name: string; bone?: string; target?: string; animation?: string },
): boolean {
  return mutateSpineJson(armature, (doc, version) => {
    if (kind === 'slider' && !isSpine43(version)) return false;
    if (kind === 'physics' && isSpine38(version)) return false;
    if (findConstraintRecord(doc, kind, opts.name, version)) return false;
    const defaultBone = opts.bone || String(doc.bones?.[0]?.name ?? 'root');
    const defaultTarget = opts.target || String(doc.bones?.[Math.min(1, (doc.bones?.length ?? 1) - 1)]?.name ?? defaultBone);
    const defaultSlot = opts.target || String(doc.slots?.[0]?.name ?? '');
    let record: Record<string, unknown>;
    if (kind === 'transform') {
      record = isSpine38(version)
        ? { name: opts.name, order: 0, bones: [defaultBone], target: defaultTarget, rotateMix: 1, translateMix: 1, scaleMix: 1, shearMix: 1 }
        : isSpine43(version)
          ? {
            name: opts.name, order: 0, bones: [defaultBone], source: defaultTarget,
            properties: {
              rotate: { to: { rotate: {} } },
              x: { to: { x: {} } },
              y: { to: { y: {} } },
              scaleX: { to: { scaleX: {} } },
              scaleY: { to: { scaleY: {} } },
              shearY: { to: { shearY: {} } },
            },
            mixRotate: 1, mixX: 1, mixY: 1, mixScaleX: 1, mixScaleY: 1, mixShearY: 1,
          }
          : { name: opts.name, order: 0, bones: [defaultBone], target: defaultTarget, mixRotate: 1, mixX: 1, mixY: 1, mixScaleX: 1, mixScaleY: 1, mixShearY: 1 };
    } else if (kind === 'path') {
      record = isSpine38(version)
        ? { name: opts.name, order: 0, bones: [defaultBone], target: defaultSlot, position: 0, spacing: 0, rotateMix: 1, translateMix: 1 }
        : { name: opts.name, order: 0, bones: [defaultBone], target: defaultSlot, position: 0, spacing: 0, mixRotate: 1, mixX: 1, mixY: 1 };
    } else if (kind === 'physics') {
      record = { name: opts.name, order: 0, bone: defaultBone, x: 1, y: 1, inertia: 0.5, strength: 100, damping: 0.85, mass: 1, wind: 0, gravity: 0, mix: 1 };
    } else {
      const anim = opts.animation || Object.keys(doc.animations ?? {})[0] || '';
      record = { name: opts.name, order: 0, animation: anim, time: 0, mix: 1 };
    }
    if (isSpine43(version)) {
      if (!doc.constraints) doc.constraints = [];
      doc.constraints.push({ type: kind, ...record });
    } else {
      const list = (doc[kind] as Array<Record<string, unknown>> | undefined) ?? [];
      list.push(record);
      doc[kind] = list;
    }
    return true;
  });
}

export function removeSpineConstraint(armature: DbArmatureData, kind: SpineConstraintKind, name: string): boolean {
  return mutateSpineJson(armature, (doc, version) => {
    let removed = false;
    if (isSpine43(version)) {
      const list = doc.constraints ?? [];
      const next = list.filter((c) => !(c.type === kind && c.name === name));
      removed = next.length !== list.length;
      if (removed) doc.constraints = next;
    } else if (kind !== 'slider') {
      const list = (doc[kind] as Array<Record<string, unknown>> | undefined) ?? [];
      const next = list.filter((c) => c.name !== name);
      removed = next.length !== list.length;
      if (removed) doc[kind] = next;
    }
    if (removed && doc.animations) {
      for (const anim of Object.values(doc.animations)) {
        const block = anim[kind] as Record<string, unknown> | undefined;
        if (block && name in block) delete block[name];
      }
    }
    return removed;
  });
}

/** 修改约束的 Setup Pose 属性（装配模式）。 */
export function patchSpineConstraintSetup(
  armature: DbArmatureData,
  kind: SpineConstraintKind,
  name: string,
  patch: Record<string, number | string | boolean | string[]>,
): boolean {
  return mutateSpineJson(armature, (doc, version) => {
    const rec = findConstraintRecord(doc, kind, name, version);
    if (!rec) return false;
    const v38 = isSpine38(version);
    const v43 = isSpine43(version);
    for (const [k, v] of Object.entries(patch)) {
      if (v43 && kind === 'transform' && k === 'target') { rec.source = v; continue; }
      if (v38 && kind === 'transform') {
        if (k === 'mixRotate') { rec.rotateMix = v; continue; }
        if (k === 'mixX' || k === 'mixY') { rec.translateMix = v; continue; }
        if (k === 'mixScaleX' || k === 'mixScaleY') { rec.scaleMix = v; continue; }
        if (k === 'mixShearY') { rec.shearMix = v; continue; }
      } else if (v38 && kind === 'path') {
        if (k === 'mixRotate') { rec.rotateMix = v; continue; }
        if (k === 'mixX' || k === 'mixY') { rec.translateMix = v; continue; }
      }
      rec[k] = v;
    }
    return true;
  });
}

function getConstraintTimeline(doc: SpineJsonDoc, animName: string, kind: SpineConstraintKind, name: string, channel?: string): Array<Record<string, unknown>> | undefined {
  const anim = doc.animations?.[animName];
  if (!anim) return undefined;
  const block = anim[kind] as Record<string, unknown> | undefined;
  const entry = block?.[name];
  if (!entry) return undefined;
  if (Array.isArray(entry)) return entry as Array<Record<string, unknown>>;
  if (typeof entry === 'object') {
    const map = entry as Record<string, Array<Record<string, unknown>>>;
    return channel ? map[channel] : undefined;
  }
  return undefined;
}

function ensureConstraintTimeline(doc: SpineJsonDoc, animName: string, kind: SpineConstraintKind, name: string, channel?: string): Array<Record<string, unknown>> {
  const anim = ensureAnimation(doc, animName);
  if (!anim[kind] || typeof anim[kind] !== 'object') anim[kind] = {};
  const block = anim[kind] as Record<string, unknown>;
  if (kind === 'transform') {
    if (!Array.isArray(block[name])) block[name] = [];
    return block[name] as Array<Record<string, unknown>>;
  }
  if (!block[name] || typeof block[name] !== 'object' || Array.isArray(block[name])) block[name] = {};
  const sub = block[name] as Record<string, Array<Record<string, unknown>>>;
  const key = channel || (kind === 'path' ? 'position' : kind === 'slider' ? 'time' : 'mix');
  if (!Array.isArray(sub[key])) sub[key] = [];
  return sub[key];
}

export function spineConstraintKeyFrames(
  armature: DbArmatureData | undefined,
  animName: string | undefined,
  kind: SpineConstraintKind,
  name: string,
  channel?: string,
): number[] {
  const doc = readSpineJson(armature);
  if (!doc || !animName) return [];
  const fps = armature?.frameRate ?? 24;
  if (kind === 'transform') {
    return keyTimesToFrames(getConstraintTimeline(doc, animName, kind, name), fps);
  }
  if (channel) {
    return keyTimesToFrames(getConstraintTimeline(doc, animName, kind, name, channel), fps);
  }
  const anim = doc.animations?.[animName];
  const block = anim?.[kind] as Record<string, Record<string, Array<Record<string, unknown>>>> | undefined;
  const sub = block?.[name];
  if (!sub || typeof sub !== 'object') return [];
  const all = new Set<number>();
  for (const list of Object.values(sub)) {
    if (Array.isArray(list)) for (const f of keyTimesToFrames(list, fps)) all.add(f);
  }
  return [...all].sort((a, b) => a - b);
}

/** 读取指定帧上约束的求值参数（无关键帧回退到 Setup 值）。 */
export function readSpineConstraintAtFrame(
  armature: DbArmatureData | undefined,
  animName: string | undefined,
  kind: SpineConstraintKind,
  name: string,
  frame: number,
): Record<string, number> {
  const item = listSpineConstraints(armature).find((c) => c.kind === kind && c.name === name);
  const doc = readSpineJson(armature);
  if (!item) return {};
  const fps = armature?.frameRate ?? 24;
  const time = frameToTime(frame, fps);
  const version = armature?.spineSource?.version ?? '4.2';
  const v38 = isSpine38(version);
  const num = (k: string, def = 0) => Number(item.props[k] ?? def);
  if (!doc || !animName) {
    return Object.fromEntries(Object.entries(item.props).filter(([, v]) => typeof v === 'number')) as Record<string, number>;
  }
  if (kind === 'transform') {
    const list = getConstraintTimeline(doc, animName, 'transform', name);
    return {
      mixRotate: sampleNumberKeys(list, time, v38 ? 'rotateMix' : 'mixRotate', num('mixRotate', 1)),
      mixX: sampleNumberKeys(list, time, v38 ? 'translateMix' : 'mixX', num('mixX', 1)),
      mixY: sampleNumberKeys(list, time, v38 ? 'translateMix' : 'mixY', num('mixY', 1)),
      mixScaleX: sampleNumberKeys(list, time, v38 ? 'scaleMix' : 'mixScaleX', num('mixScaleX', 1)),
      mixScaleY: sampleNumberKeys(list, time, v38 ? 'scaleMix' : 'mixScaleY', num('mixScaleY', 1)),
      mixShearY: sampleNumberKeys(list, time, v38 ? 'shearMix' : 'mixShearY', num('mixShearY', 1)),
    };
  }
  if (kind === 'path') {
    const posList = getConstraintTimeline(doc, animName, 'path', name, 'position');
    const spList = getConstraintTimeline(doc, animName, 'path', name, 'spacing');
    const mixList = getConstraintTimeline(doc, animName, 'path', name, 'mix');
    return {
      position: sampleNumberKeys(posList, time, v38 ? 'position' : 'value', num('position', 0)),
      spacing: sampleNumberKeys(spList, time, v38 ? 'spacing' : 'value', num('spacing', 0)),
      mixRotate: sampleNumberKeys(mixList, time, v38 ? 'rotateMix' : 'mixRotate', num('mixRotate', 1)),
      mixX: sampleNumberKeys(mixList, time, v38 ? 'translateMix' : 'mixX', num('mixX', 1)),
      mixY: sampleNumberKeys(mixList, time, v38 ? 'translateMix' : 'mixY', num('mixY', 1)),
    };
  }
  if (kind === 'physics') {
    const fields = ['inertia', 'strength', 'damping', 'mass', 'wind', 'gravity', 'mix'] as const;
    const out: Record<string, number> = {};
    for (const f of fields) {
      const list = getConstraintTimeline(doc, animName, 'physics', name, f);
      out[f] = sampleNumberKeys(list, time, 'value', num(f, f === 'mix' ? 1 : 0));
    }
    return out;
  }
  // slider (4.3)
  return {
    time: sampleNumberKeys(getConstraintTimeline(doc, animName, 'slider', name, 'time'), time, 'value', num('time', 0)),
    mix: sampleNumberKeys(getConstraintTimeline(doc, animName, 'slider', name, 'mix'), time, 'value', num('mix', 1)),
  };
}

export function setSpineConstraintKeyframe(
  armature: DbArmatureData,
  animName: string,
  kind: SpineConstraintKind,
  name: string,
  frame: number,
  values: Record<string, number>,
  channel?: string,
): boolean {
  const fps = armature.frameRate ?? 24;
  const time = frameToTime(frame, fps);
  return mutateSpineJson(armature, (doc, version) => {
    const v38 = isSpine38(version);
    if (kind === 'transform') {
      const list = ensureConstraintTimeline(doc, animName, 'transform', name);
      const patch: Record<string, number> = {};
      if (v38) {
        if (values.mixRotate !== undefined) patch.rotateMix = values.mixRotate;
        if (values.mixX !== undefined) patch.translateMix = values.mixX;
        if (values.mixScaleX !== undefined) patch.scaleMix = values.mixScaleX;
        if (values.mixShearY !== undefined) patch.shearMix = values.mixShearY;
      } else {
        for (const k of ['mixRotate', 'mixX', 'mixY', 'mixScaleX', 'mixScaleY', 'mixShearY'] as const) {
          if (values[k] !== undefined) patch[k] = values[k];
        }
      }
      upsertKeyByTime(list, time, patch);
      return true;
    }
    if (kind === 'path') {
      const ch = channel || 'position';
      const list = ensureConstraintTimeline(doc, animName, 'path', name, ch);
      if (ch === 'position') {
        upsertKeyByTime(list, time, { [v38 ? 'position' : 'value']: values.position ?? 0 });
      } else if (ch === 'spacing') {
        upsertKeyByTime(list, time, { [v38 ? 'spacing' : 'value']: values.spacing ?? 0 });
      } else {
        const patch: Record<string, number> = v38
          ? { rotateMix: values.mixRotate ?? 1, translateMix: values.mixX ?? 1 }
          : { mixRotate: values.mixRotate ?? 1, mixX: values.mixX ?? 1, mixY: values.mixY ?? (values.mixX ?? 1) };
        upsertKeyByTime(list, time, patch);
      }
      return true;
    }
    if (kind === 'physics') {
      const ch = channel || 'mix';
      const list = ensureConstraintTimeline(doc, animName, 'physics', name, ch);
      upsertKeyByTime(list, time, { value: values[ch] ?? (ch === 'mix' ? 1 : 0) });
      return true;
    }
    const ch = channel || 'time';
    const list = ensureConstraintTimeline(doc, animName, 'slider', name, ch);
    upsertKeyByTime(list, time, { value: values[ch] ?? (ch === 'mix' ? 1 : 0) });
    return true;
  });
}

export function removeSpineConstraintKeyframe(
  armature: DbArmatureData,
  animName: string,
  kind: SpineConstraintKind,
  name: string,
  frame: number,
  channel?: string,
): boolean {
  const fps = armature.frameRate ?? 24;
  const time = frameToTime(frame, fps);
  return mutateSpineJson(armature, (doc) => {
    if (kind === 'transform') {
      const list = getConstraintTimeline(doc, animName, 'transform', name);
      return list ? removeKeyByTime(list, time) : false;
    }
    if (channel) {
      const list = getConstraintTimeline(doc, animName, kind, name, channel);
      return list ? removeKeyByTime(list, time) : false;
    }
    const sub = (doc.animations?.[animName]?.[kind] as Record<string, Record<string, Array<Record<string, unknown>>>> | undefined)?.[name];
    if (!sub) return false;
    let removed = false;
    for (const list of Object.values(sub)) {
      if (Array.isArray(list) && removeKeyByTime(list, time)) removed = true;
    }
    return removed;
  });
}

// ---------------------------------------------------------------------------
// 裁剪（Clipping）
// ---------------------------------------------------------------------------

export function listSpineClippings(armature: DbArmatureData | undefined, skinName?: string): SpineClippingItem[] {
  const doc = readSpineJson(armature);
  if (!doc) return [];
  const out: SpineClippingItem[] = [];
  for (const skin of iterSkins(doc)) {
    if (skinName && skin.name !== skinName) continue;
    for (const [slot, atts] of Object.entries(skin.attachments)) {
      for (const [attName, att] of Object.entries(atts)) {
        if (att.type !== 'clipping') continue;
        const verts = Array.isArray(att.vertices) ? att.vertices.map(Number) : [];
        out.push({
          skin: skin.name,
          slot,
          attachment: attName,
          end: String(att.end ?? ''),
          convex: att.convex === undefined ? undefined : Boolean(att.convex),
          vertices: verts,
        });
      }
    }
  }
  return out;
}

export function upsertSlotClipping(
  armature: DbArmatureData,
  slotName: string,
  patch: { attachment?: string; end?: string; convex?: boolean; vertices?: number[] },
  skinName = 'default',
): boolean {
  return mutateSpineJson(armature, (doc, version) => {
    const skinAtts = ensureSkinAttachments(doc, version, skinName);
    if (!skinAtts[slotName]) skinAtts[slotName] = {};
    const existing = Object.entries(skinAtts[slotName]).find(([, a]) => a.type === 'clipping');
    const attName = patch.attachment || existing?.[0] || `${slotName}_clip`;
    const prev = existing?.[1] ?? { type: 'clipping', vertexCount: 4, vertices: [-50, -50, 50, -50, 50, 50, -50, 50] };
    const verts = patch.vertices ?? (Array.isArray(prev.vertices) ? prev.vertices.map(Number) : [-50, -50, 50, -50, 50, 50, -50, 50]);
    const next: Record<string, unknown> = {
      ...prev,
      type: 'clipping',
      vertexCount: Math.floor(verts.length / 2),
      vertices: verts,
    };
    if (patch.end !== undefined) {
      if (patch.end) next.end = patch.end;
      else delete next.end;
    }
    if (patch.convex !== undefined) next.convex = patch.convex;
    skinAtts[slotName][attName] = next;
    // 确保槽位默认激活该裁剪附件（若原先没有激活附件）
    const slotRec = doc.slots?.find((s) => s.name === slotName);
    if (slotRec && !slotRec.attachment) slotRec.attachment = attName;
    return true;
  });
}

export function removeSlotClipping(armature: DbArmatureData, slotName: string, skinName = 'default'): boolean {
  return mutateSpineJson(armature, (doc, version) => {
    const skinAtts = ensureSkinAttachments(doc, version, skinName);
    const slotMap = skinAtts[slotName];
    if (!slotMap) return false;
    let removed = false;
    for (const [k, v] of Object.entries(slotMap)) {
      if (v.type === 'clipping') {
        delete slotMap[k];
        removed = true;
      }
    }
    return removed;
  });
}

export function deformArray(doc: SpineJsonDoc, version: SpineVersion, animName: string, skin: string, slot: string, att: string, create: boolean): Array<Record<string, unknown>> | undefined {
  const anim = create ? ensureAnimation(doc, animName) : doc.animations?.[animName];
  if (!anim) return undefined;
  if (isSpine38(version)) {
    if (create && !anim.deform) anim.deform = {};
    const deform = anim.deform as Record<string, Record<string, Record<string, Array<Record<string, unknown>>>>> | undefined;
    if (!deform) return undefined;
    if (create) {
      deform[skin] ??= {};
      deform[skin][slot] ??= {};
      deform[skin][slot][att] ??= [];
    }
    return deform[skin]?.[slot]?.[att];
  }
  if (create && !anim.attachments) anim.attachments = {};
  const atts = anim.attachments as Record<string, Record<string, Record<string, { deform?: Array<Record<string, unknown>>; sequence?: Array<Record<string, unknown>> }>>> | undefined;
  if (!atts) return undefined;
  if (create) {
    atts[skin] ??= {};
    atts[skin][slot] ??= {};
    atts[skin][slot][att] ??= {};
    atts[skin][slot][att].deform ??= [];
  }
  return atts[skin]?.[slot]?.[att]?.deform;
}

export function clippingDeformKeyFrames(
  armature: DbArmatureData | undefined, animName: string | undefined, skin: string, slot: string, att: string,
): number[] {
  const doc = readSpineJson(armature);
  if (!doc || !animName || !armature?.spineSource) return [];
  const list = deformArray(doc, armature.spineSource.version, animName, skin, slot, att, false);
  return keyTimesToFrames(list, armature.frameRate ?? 24);
}

export function readClippingVerticesAtFrame(
  armature: DbArmatureData | undefined, animName: string | undefined, skin: string, slot: string, att: string, frame: number,
): number[] {
  const clip = listSpineClippings(armature, skin).find((c) => c.slot === slot && c.attachment === att);
  if (!clip) return [];
  const base = clip.vertices.slice();
  const doc = readSpineJson(armature);
  if (!doc || !animName || !armature?.spineSource) return base;
  const list = deformArray(doc, armature.spineSource.version, animName, skin, slot, att, false);
  if (!list?.length) return base;
  const time = frameToTime(frame, armature.frameRate ?? 24);
  const expand = (k: Record<string, unknown>): number[] => {
    const out = base.slice();
    const offset = Number(k.offset ?? 0);
    const verts = Array.isArray(k.vertices) ? k.vertices.map(Number) : [];
    for (let i = 0; i < verts.length && offset + i < out.length; i++) out[offset + i] += verts[i];
    return out;
  };
  if (time < Number(list[0].time ?? 0) - FRAME_EPS) return base;
  for (let i = 0; i < list.length; i++) {
    const curr = list[i];
    const next = list[i + 1];
    if (!next) return expand(curr);
    const t0 = Number(curr.time ?? 0);
    const t1 = Number(next.time ?? 0);
    if (Math.abs(time - t1) < FRAME_EPS) return expand(next);
    if (time <= t1 + FRAME_EPS) {
      const a = expand(curr);
      if (curr.curve === 'stepped' || t1 <= t0) return a;
      const b = expand(next);
      const r = Math.max(0, Math.min(1, (time - t0) / (t1 - t0)));
      return a.map((v, idx) => v + (b[idx] - v) * r);
    }
  }
  return expand(list[list.length - 1]);
}

export function setClippingDeformKeyframe(
  armature: DbArmatureData, animName: string, skin: string, slot: string, att: string, frame: number, worldVertices: number[],
): boolean {
  const clip = listSpineClippings(armature, skin).find((c) => c.slot === slot && c.attachment === att);
  if (!clip) return false;
  const time = frameToTime(frame, armature.frameRate ?? 24);
  const deltas = clip.vertices.map((base, i) => Math.round(((worldVertices[i] ?? base) - base) * 1000) / 1000);
  return mutateSpineJson(armature, (doc, version) => {
    const list = deformArray(doc, version, animName, skin, slot, att, true)!;
    upsertKeyByTime(list, time, { offset: 0, vertices: deltas });
    return true;
  });
}

export function removeClippingDeformKeyframe(
  armature: DbArmatureData, animName: string, skin: string, slot: string, att: string, frame: number,
): boolean {
  const time = frameToTime(frame, armature.frameRate ?? 24);
  return mutateSpineJson(armature, (doc, version) => {
    const list = deformArray(doc, version, animName, skin, slot, att, false);
    return list ? removeKeyByTime(list, time) : false;
  });
}

// ---------------------------------------------------------------------------
// 图像序列（Sequence，Spine 4.1+ / 4.2 / 4.3）
// ---------------------------------------------------------------------------

export function listSpineSequences(armature: DbArmatureData | undefined, skinName?: string): SpineSequenceItem[] {
  const doc = readSpineJson(armature);
  if (!doc) return [];
  const out: SpineSequenceItem[] = [];
  for (const skin of iterSkins(doc)) {
    if (skinName && skin.name !== skinName) continue;
    for (const [slot, atts] of Object.entries(skin.attachments)) {
      for (const [attName, att] of Object.entries(atts)) {
        const seq = att.sequence as Record<string, unknown> | undefined;
        if (!seq || typeof seq !== 'object') continue;
        out.push({
          skin: skin.name,
          slot,
          attachment: attName,
          path: String(att.path ?? attName),
          count: Number(seq.count ?? 1),
          start: Number(seq.start ?? 1),
          digits: Number(seq.digits ?? 0),
          setup: Number(seq.setup ?? 0),
        });
      }
    }
  }
  return out;
}

export function upsertSlotSequence(
  armature: DbArmatureData,
  slotName: string,
  attachmentName: string,
  seq: { count: number; start: number; digits: number; setup: number },
  skinName = 'default',
): boolean {
  return mutateSpineJson(armature, (doc, version) => {
    if (isSpine38(version)) return false;
    const skinAtts = ensureSkinAttachments(doc, version, skinName);
    const att = skinAtts[slotName]?.[attachmentName];
    if (!att) return false;
    att.sequence = {
      count: Math.max(1, Math.round(seq.count)),
      start: Math.max(0, Math.round(seq.start)),
      digits: Math.max(0, Math.round(seq.digits)),
      setup: Math.max(0, Math.round(seq.setup)),
    };
    return true;
  });
}

export function removeSlotSequence(
  armature: DbArmatureData, slotName: string, attachmentName: string, skinName = 'default',
): boolean {
  return mutateSpineJson(armature, (doc, version) => {
    const skinAtts = ensureSkinAttachments(doc, version, skinName);
    const att = skinAtts[slotName]?.[attachmentName];
    if (!att || !att.sequence) return false;
    delete att.sequence;
    return true;
  });
}

function sequenceArray(doc: SpineJsonDoc, animName: string, skin: string, slot: string, att: string, create: boolean): Array<Record<string, unknown>> | undefined {
  const anim = create ? ensureAnimation(doc, animName) : doc.animations?.[animName];
  if (!anim) return undefined;
  if (create && !anim.attachments) anim.attachments = {};
  const atts = anim.attachments as Record<string, Record<string, Record<string, { sequence?: Array<Record<string, unknown>> }>>> | undefined;
  if (!atts) return undefined;
  if (create) {
    atts[skin] ??= {};
    atts[skin][slot] ??= {};
    atts[skin][slot][att] ??= {};
    atts[skin][slot][att].sequence ??= [];
  }
  return atts[skin]?.[slot]?.[att]?.sequence;
}

export function sequenceKeyFrames(
  armature: DbArmatureData | undefined, animName: string | undefined, skin: string, slot: string, att: string,
): number[] {
  const doc = readSpineJson(armature);
  if (!doc || !animName) return [];
  return keyTimesToFrames(sequenceArray(doc, animName, skin, slot, att, false), armature?.frameRate ?? 24);
}

export function readSequenceKeyAtFrame(
  armature: DbArmatureData | undefined, animName: string | undefined, skin: string, slot: string, att: string, frame: number,
): SpineSequenceKey {
  const seq = listSpineSequences(armature, skin).find((s) => s.slot === slot && s.attachment === att);
  const fallback: SpineSequenceKey = { mode: 'hold', index: seq?.setup ?? 0, delay: 1 / 30 };
  const doc = readSpineJson(armature);
  if (!doc || !animName) return fallback;
  const list = sequenceArray(doc, animName, skin, slot, att, false);
  if (!list?.length) return fallback;
  const time = frameToTime(frame, armature?.frameRate ?? 24);
  let active = list[0];
  for (const k of list) {
    if (Number(k.time ?? 0) <= time + FRAME_EPS) active = k;
    else break;
  }
  return {
    mode: (active.mode as SpineSequenceMode) ?? 'hold',
    index: Number(active.index ?? fallback.index),
    delay: Number(active.delay ?? fallback.delay),
  };
}

export function setSequenceKeyframe(
  armature: DbArmatureData, animName: string, skin: string, slot: string, att: string, frame: number, key: SpineSequenceKey,
): boolean {
  const time = frameToTime(frame, armature.frameRate ?? 24);
  return mutateSpineJson(armature, (doc, version) => {
    if (isSpine38(version)) return false;
    const list = sequenceArray(doc, animName, skin, slot, att, true)!;
    upsertKeyByTime(list, time, { mode: key.mode, index: Math.max(0, Math.round(key.index)), delay: Math.max(0, key.delay) });
    return true;
  });
}

export function removeSequenceKeyframe(
  armature: DbArmatureData, animName: string, skin: string, slot: string, att: string, frame: number,
): boolean {
  const time = frameToTime(frame, armature.frameRate ?? 24);
  return mutateSpineJson(armature, (doc) => {
    const list = sequenceArray(doc, animName, skin, slot, att, false);
    return list ? removeKeyByTime(list, time) : false;
  });
}
