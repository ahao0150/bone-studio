import type { BoneChannelKeys, BoneChannelName } from '../boneChannels';
import type { CurveState } from '../curveEdit';
import type { BoneTransformValues } from '../editing';
import type { Player } from '../player';
import { ensureAnimation, mutateSpineJson, readSpineJson, type SpineJsonDoc } from './spineEditBase';
import { sampleSpineBoneAxis, spineBoneCurve, spineBoneFields, spineBoneKeyValue, spineKeyTime, SPINE_BONE_TRACK,
  type SpineBoneKey, type SpineBoneProperty, type SpineBoneTracks } from './spineBoneTracks';

const EPS = 1e-5;
const value = (record: SpineBoneKey, name: string, fallback = 0) => Number(record[name] ?? fallback);
const frameOf = (key: SpineBoneKey, fps: number) => Math.round(spineKeyTime(key) * fps * 1000) / 1000;
const channelOf = (track: string): BoneChannelName => track.startsWith('translate') ? 'translate' : track.startsWith('scale') ? 'scale' : 'rotate';
const rawBone = (doc: SpineJsonDoc, bone: string) => doc.bones?.find((entry) => entry.name === bone);
const boneTracks = (animation: SpineBoneKey | undefined) => animation?.bones as Record<string, SpineBoneTracks> | undefined;
const closeFrame = (a: number, b: number) => Math.abs(a - b) < 0.001;

export function spineBoneChannels(player: Player, bone: string): BoneChannelKeys {
  const source = readSpineJson(player.skeleton.armature);
  const animation = player.animation && source?.animations?.[player.animation.name];
  const keys: BoneChannelKeys = { translate: [], rotate: [], scale: [] };
  for (const [track, frames] of Object.entries(boneTracks(animation || undefined)?.[bone] ?? {})) {
    if (!SPINE_BONE_TRACK.test(track) || !Array.isArray(frames)) continue;
    const group = keys[channelOf(track)];
    for (const key of frames) {
      const frame = frameOf(key, player.frameRate);
      const tween = key.curve === 'stepped' ? 0 : key.curve === undefined ? 1 : 2;
      const entry = group.find((candidate) => candidate.frame === frame);
      if (entry) entry.tween = Math.max(entry.tween, tween) as typeof tween;
      else group.push({ frame, tween });
    }
  }
  for (const group of Object.values(keys)) group.sort((a, b) => a.frame - b.frame);
  return keys;
}

export function sampleSpineBone(player: Player, bone: string, frame: number): BoneTransformValues | null {
  const armature = player.skeleton.armature;
  const source = readSpineJson(armature);
  const bind = source && rawBone(source, bone);
  if (!bind) return null;
  const tracks = !player.setupPose && player.animation ? boneTracks(source.animations?.[player.animation.name])?.[bone] : undefined;
  const axis = (name: SpineBoneProperty, direction: 'x' | 'y') => sampleSpineBoneAxis(tracks ?? {}, name, direction, armature.spineSource!.version, frame / player.frameRate);
  const rotation = value(bind, 'rotation') + axis('rotate', 'x');
  return {
    x: value(bind, 'x') + axis('translate', 'x'), y: -value(bind, 'y') - axis('translate', 'y'),
    skX: -rotation - value(bind, 'shearY') - axis('shear', 'y'),
    skY: -rotation - value(bind, 'shearX') - axis('shear', 'x'),
    scX: value(bind, 'scaleX', 1) * axis('scale', 'x'), scY: value(bind, 'scaleY', 1) * axis('scale', 'y'),
  };
}

function rewriteCurve(
  key: SpineBoneKey, next: SpineBoneKey, from: SpineBoneKey, oldNext: SpineBoneKey,
  track: string, version: string,
): void {
  if (!Array.isArray(from.curve) || /^3\./.test(version)) return;
  const t0 = spineKeyTime(from), dt = spineKeyTime(oldNext) - t0;
  const start = spineKeyTime(key), span = spineKeyTime(next) - start;
  if (dt <= 0 || span <= 0) return;
  const points = [...from.curve];
  for (const [index, field] of spineBoneFields(track).entries()) {
    const offset = index * 4;
    if (points.length < offset + 4) break;
    const a = spineBoneKeyValue(from, track, field), b = spineBoneKeyValue(oldNext, track, field);
    const c = spineBoneKeyValue(key, track, field), d = spineBoneKeyValue(next, track, field);
    for (const i of [offset, offset + 2]) {
      points[i] = start + (points[i] - t0) / dt * span;
      points[i + 1] = c + (points[i + 1] - a) * (b === a ? 1 : (d - c) / (b - a));
    }
  }
  key.curve = points;
}

function preserveSegments(original: SpineBoneKey[], list: Array<{ key: SpineBoneKey; from?: number }>, track: string, version: string): SpineBoneKey[] {
  return list.map(({ key, from }, i) => {
    const next = list[i + 1];
    if (from !== undefined && next && original[from + 1] &&
      (next.from !== from + 1 || key !== original[from] || next.key !== original[from + 1])) {
      key = { ...key };
      rewriteCurve(key, next.key, original[from], original[from + 1], track, version);
    }
    return key;
  });
}

function upsertBoneTrack(tracks: SpineBoneTracks, track: string, time: number, patch: SpineBoneKey, version: string, insert: boolean): boolean {
  const original = tracks[track] ?? [];
  const index = original.findIndex((key) => Math.abs(spineKeyTime(key) - time) < EPS);
  if (index < 0 && !insert) return false;
  const list = original.map((key, from) => ({ key: from === index ? { ...key, ...patch } : key, from: from as number | undefined }));
  if (index < 0) {
    list.push({ key: { ...(time ? { time } : {}), ...patch }, from: undefined });
    list.sort((a, b) => spineKeyTime(a.key) - spineKeyTime(b.key));
  }
  tracks[track] = preserveSegments(original, list, track, version);
  return true;
}

export function setSpineBoneTransform(
  player: Player, bone: string, frame: number, patch: Partial<BoneTransformValues>, insert: boolean, channel?: BoneChannelName,
): boolean {
  const armature = player.skeleton.armature;
  const current = sampleSpineBone(player, bone, frame);
  const setup = player.setupPose;
  const name = player.animation?.name;
  if (!current || (!setup && !name) || !Number.isFinite(frame)) return false;
  if (!Object.values(patch).every(Number.isFinite)) return false;
  const currentPose = { ...current, ...patch };
  const rotationDelta = current.skY - currentPose.skY;
  const shearDelta = current.skX - currentPose.skX - rotationDelta;
  const translate = channel ? channel === 'translate' : patch.x !== undefined || patch.y !== undefined;
  const rotate = channel ? channel === 'rotate' : patch.skX !== undefined || patch.skY !== undefined;
  const scale = channel ? channel === 'scale' : patch.scX !== undefined || patch.scY !== undefined;
  return mutateSpineJson(armature, (doc, version) => {
    const bind = rawBone(doc, bone)!;
    if (setup) {
      if (translate) Object.assign(bind, { x: currentPose.x, y: -currentPose.y });
      if (rotate) Object.assign(bind, { rotation: value(bind, 'rotation') + rotationDelta, shearY: value(bind, 'shearY') + shearDelta });
      if (scale) Object.assign(bind, { scaleX: currentPose.scX, scaleY: currentPose.scY });
      return translate || rotate || scale;
    }
    const animation = ensureAnimation(doc, name!);
    const bones = boneTracks(animation) ?? Object.create(null) as Record<string, SpineBoneTracks>;
    const tracks = Object.hasOwn(bones, bone) ? bones[bone] : {};
    const time = Math.max(0, frame / player.frameRate);
    const keyTime = (track: string) => {
      const nearest = (tracks[track] ?? []).find((key) => closeFrame(frameOf(key, player.frameRate), frame));
      return nearest ? spineKeyTime(nearest) : time;
    };
    let changed = false;
    const upsert = (track: string, fields: SpineBoneKey) => {
      changed = upsertBoneTrack(tracks, track, keyTime(track), fields, version, insert) || changed;
    };
    const vector = (track: string, x: number, y: number, editX: boolean, editY: boolean) => {
      if (tracks[`${track}x`] || tracks[`${track}y`]) {
        if (editX) upsert(`${track}x`, { value: x });
        if (editY) upsert(`${track}y`, { value: y });
      } else upsert(track, { x, y });
    };
    if (translate) vector('translate', currentPose.x - value(bind, 'x'), -currentPose.y - value(bind, 'y'), patch.x !== undefined, patch.y !== undefined);
    if (rotate) {
      const r = sampleSpineBoneAxis(tracks, 'rotate', 'x', version, time);
      const sx = sampleSpineBoneAxis(tracks, 'shear', 'x', version, time);
      const sy = sampleSpineBoneAxis(tracks, 'shear', 'y', version, time);
      if (insert || Math.abs(rotationDelta) > EPS) upsert('rotate', { [/^3\./.test(version) ? 'angle' : 'value']: r + rotationDelta });
      if (Math.abs(shearDelta) > EPS || (insert && (sx !== 0 || sy !== 0))) vector('shear', sx, sy + shearDelta, false, true);
    }
    if (scale) {
      const x = value(bind, 'scaleX', 1), y = value(bind, 'scaleY', 1);
      if ((x === 0 && currentPose.scX !== 0) || (y === 0 && currentPose.scY !== 0)) return false;
      vector('scale', x ? currentPose.scX / x : 1, y ? currentPose.scY / y : 1, patch.scX !== undefined, patch.scY !== undefined);
    }
    if (changed) {
      Object.defineProperty(bones, bone, { value: tracks, enumerable: true, writable: true, configurable: true });
      animation.bones = bones;
    }
    return changed;
  }, setup ? () => {
    const target = armature.bone.find((entry) => entry.name === bone);
    if (target) target.transform = { ...target.transform, ...currentPose };
  } : undefined);
}

interface SpineKeySelection { bone: string; frame: number; channel?: BoneChannelName }

/** 原生时间轴以真实时间为基准，移动或删除时保持分轴、关键帧扩展字段和曲线。 */
export function changeSpineBoneKeys(player: Player, selection: SpineKeySelection[], target: (frame: number, bone: string, channel: BoneChannelName) => number | null): number {
  const name = player.animation?.name;
  if (!name) return 0;
  const fps = player.frameRate;
  const byBone = new Map<string, SpineKeySelection[]>();
  for (const item of selection) {
    const group = byBone.get(item.bone) ?? [];
    group.push(item);
    byBone.set(item.bone, group);
  }
  let count = 0;
  const committed = mutateSpineJson(player.skeleton.armature, (doc, version) => {
    const tracksByBone = boneTracks(doc.animations?.[name]);
    for (const [bone, items] of byBone) {
      const tracks = tracksByBone?.[bone];
      if (!tracks) continue;
      for (const [track, original] of Object.entries(tracks)) {
        if (!SPINE_BONE_TRACK.test(track) || !Array.isArray(original)) continue;
        const kept: Array<{ key: SpineBoneKey; from: number }> = [];
        const moved: typeof kept = [];
        original.forEach((key, from) => {
          const frame = frameOf(key, fps);
          if (!items.some((item) => closeFrame(item.frame, frame) && (!item.channel || channelOf(track) === item.channel))) {
            kept.push({ key, from });
            return;
          }
          const next = target(frame, bone, channelOf(track));
          if (next !== null && (!Number.isFinite(next) || closeFrame(next, frame))) {
            kept.push({ key, from });
            return;
          }
          count++;
          if (next !== null) moved.push({ key: { ...key, time: Math.max(0, next / fps) }, from });
        });
        if (kept.length === original.length) continue;
        const byTime = new Map(kept.map((entry) => [frameOf(entry.key, fps), entry]));
        for (const entry of moved) byTime.set(frameOf(entry.key, fps), entry);
        const ordered = [...byTime.values()].sort((a, b) => spineKeyTime(a.key) - spineKeyTime(b.key));
        if (ordered.length) tracks[track] = preserveSegments(original, ordered, track, version);
        else delete tracks[track];
      }
    }
    return count > 0;
  });
  return committed ? count : 0;
}

export interface SpineBoneClipboard {
  version: string;
  first: number;
  tracks: Array<{ bone: string; track: string; channel: BoneChannelName; keys: Array<{ frame: number; key: SpineBoneKey; next?: SpineBoneKey }> }>;
}

export function copySpineBoneKeys(player: Player, selection: SpineKeySelection[]): SpineBoneClipboard | null {
  const armature = player.skeleton.armature;
  const doc = readSpineJson(armature);
  if (!doc || !player.animation || !armature.spineSource) return null;
  const bones = boneTracks(doc.animations?.[player.animation.name]);
  const tracks = Object.entries(bones ?? {}).flatMap(([bone, channels]) => Object.entries(channels).flatMap(([track, original]) => {
    if (!SPINE_BONE_TRACK.test(track)) return [];
    const channel = channelOf(track);
    const selected = selection.filter((entry) => entry.bone === bone && (!entry.channel || entry.channel === channel));
    const keys = original.flatMap((key, index) => {
      const frame = frameOf(key, player.frameRate);
      return selected.some((entry) => closeFrame(entry.frame, frame)) ? [{ frame, key, next: original[index + 1] }] : [];
    });
    return keys.length ? [{ bone, track, channel, keys }] : [];
  }));
  if (!tracks.length) return null;
  const first = Math.min(...tracks.flatMap(({ keys }) => keys.map(({ frame }) => frame)));
  return structuredClone({ version: armature.spineSource.version, first, tracks });
}

export function pasteSpineBoneKeys(player: Player, clip: SpineBoneClipboard, frame: number): number {
  const name = player.animation?.name;
  if (!name || !Number.isFinite(frame)) return 0;
  const fps = player.frameRate;
  let count = 0;
  const committed = mutateSpineJson(player.skeleton.armature, (doc, version) => {
    if (clip.version !== version) return false;
    const animation = ensureAnimation(doc, name);
    const bones = boneTracks(animation) ?? {};
    for (const { bone, track, keys } of clip.tracks) {
      if (!rawBone(doc, bone)) continue;
      const tracks = Object.hasOwn(bones, bone) ? bones[bone] : {};
      const original = tracks[track] ?? [];
      const byFrame = new Map(original.map((key, from) => [frameOf(key, fps), { key, from: from as number | undefined }]));
      const pasted = new Map<SpineBoneKey, (typeof keys)[number]>();
      for (const entry of keys) {
        const at = Math.round((Math.max(0, frame) + entry.frame - clip.first) * 1000) / 1000;
        const key = { ...entry.key, time: at / fps };
        byFrame.set(at, { key, from: undefined });
        pasted.set(key, entry);
        count++;
      }
      const ordered = [...byFrame.values()].sort((a, b) => spineKeyTime(a.key) - spineKeyTime(b.key));
      const list = preserveSegments(original, ordered, track, version);
      for (const [index, key] of list.entries()) {
        const entry = pasted.get(key), next = list[index + 1];
        if (entry?.next && next) rewriteCurve(key, next, entry.key, entry.next, track, version);
        else if (entry) delete key.curve;
      }
      tracks[track] = list;
      Object.defineProperty(bones, bone, { value: tracks, enumerable: true, writable: true, configurable: true });
    }
    animation.bones = bones;
    return count > 0;
  });
  return committed ? count : 0;
}

function curveSegments(doc: SpineJsonDoc, animation: string, bone: string, fps: number, frame: number, channel?: BoneChannelName) {
  const tracks = boneTracks(doc.animations?.[animation])?.[bone];
  const segments = Object.entries(tracks ?? {}).flatMap(([track, keys]) => {
    if (!SPINE_BONE_TRACK.test(track) || (channel && channelOf(track) !== channel)) return [];
    const before = keys.findIndex((key) => frameOf(key, fps) > frame + 0.001);
    if (before <= 0) return [];
    return [{ track, key: keys[before - 1], next: keys[before], at: frameOf(keys[before - 1], fps) }];
  });
  const at = Math.max(...segments.map((segment) => segment.at));
  return segments.filter((segment) => segment.at === at);
}

export function readSpineBoneCurve(player: Player, bone: string, frame: number, channel?: BoneChannelName): CurveState | null {
  const armature = player.skeleton.armature;
  const doc = readSpineJson(armature);
  if (!doc || !player.animation) return null;
  const segment = curveSegments(doc, player.animation.name, bone, player.frameRate, frame, channel)[0];
  if (!segment) return null;
  const { track, key, next, at } = segment;
  const points = spineBoneCurve(key, next, track, spineBoneFields(track)[0], armature.spineSource!.version);
  return { frame: at, duration: frameOf(next, player.frameRate) - at,
    kind: points === 'stepped' ? 'step' : points ? 'curve' : 'linear', points: Array.isArray(points) ? points : [] };
}

export function setSpineBoneCurve(player: Player, bone: string, frame: number, kind: CurveState['kind'], points?: number[], channel?: BoneChannelName): boolean {
  const animation = player.animation?.name;
  if (!animation || kind === 'easing') return false;
  if (kind === 'curve' && (!points || points.length !== 4 || !points.every(Number.isFinite))) return false;
  return mutateSpineJson(player.skeleton.armature, (doc, version) => {
    const segments = curveSegments(doc, animation, bone, player.frameRate, frame, channel);
    for (const { track, key, next } of segments) {
      delete key.c2;
      delete key.c3;
      delete key.c4;
      if (kind === 'linear') delete key.curve;
      else if (kind === 'step') key.curve = 'stepped';
      else {
        const [x1, y1, x2, y2] = points!;
        const cx1 = Math.min(1, Math.max(0, x1)), cx2 = Math.min(1, Math.max(cx1, x2));
        if (/^3\./.test(version)) Object.assign(key, { curve: cx1, c2: y1, c3: cx2, c4: y2 });
        else {
          const start = spineKeyTime(key), span = spineKeyTime(next) - start;
          key.curve = spineBoneFields(track).flatMap((field) => {
            const a = spineBoneKeyValue(key, track, field), b = spineBoneKeyValue(next, track, field);
            return [start + cx1 * span, a + y1 * (b - a), start + cx2 * span, a + y2 * (b - a)];
          });
        }
      }
    }
    return segments.length > 0;
  });
}
