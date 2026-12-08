import type { Player } from '../player';
import type { DbColorTransform, DbDisplayData, DbTransform } from '../types';
import { ensureAnimation, iterSkins, mutateSpineJson, readSpineJson, type SpineJsonDoc } from './spineEditBase';
import { spineKeyTime, type SpineBoneKey } from './spineBoneTracks';
import { decodeSpineDrawOrder } from './spineNative/timelines';
import { encodeOrder } from '../zorderRemap';

type SlotChannel = 'attachment' | 'color';
type SlotTracks = Record<string, SpineBoneKey[]>;

function getTracks(doc: SpineJsonDoc | null, animation: string, slot: string): SlotTracks | undefined {
  const slots = doc?.animations?.[animation]?.slots as Record<string, SlotTracks> | undefined;
  return slots && Object.hasOwn(slots, slot) ? slots[slot] : undefined;
}

function trackName(tracks: SlotTracks, channel: SlotChannel, version: string): string {
  if (channel === 'attachment') return channel;
  return ['rgba2', 'twoColor', 'rgb2', 'rgba', 'color'].find((name) => tracks[name]) ?? (version === '3.8' ? 'color' : 'rgba');
}

export function spineSlotKeyFrames(player: Player, slot: string, channel: SlotChannel): number[] {
  const source = player.skeleton.armature.spineSource;
  if (!source || !player.animation) return [];
  const tracks = getTracks(readSpineJson(player.skeleton.armature), player.animation.name, slot) ?? {};
  return (tracks[trackName(tracks, channel, source.version)] ?? []).map((key) => Math.round(spineKeyTime(key) * player.frameRate * 1000) / 1000);
}

export function changeSpineSlotKey(player: Player, slot: string, frame: number, channel: SlotChannel, patch: SpineBoneKey | null, insert = true): boolean {
  const name = player.animation?.name;
  if (!name || !Number.isFinite(frame)) return false;
  return mutateSpineJson(player.skeleton.armature, (doc, version) => {
    if (!doc.slots?.some((entry) => entry.name === slot)) return false;
    const animation = ensureAnimation(doc, name);
    const tracks = getTracks(doc, name, slot) ?? {};
    const kind = trackName(tracks, channel, version);
    const keys = tracks[kind] ?? [];
    const twoColor = kind === 'rgba2' || kind === 'rgb2' || kind === 'twoColor';
    const fields = patch && twoColor ? { light: patch.color } : patch;
    const index = keys.findIndex((key) => Math.abs(spineKeyTime(key) * player.frameRate - frame) < 0.001);
    if (!patch) {
      if (index < 0) return false;
      keys.splice(index, 1);
    } else if (index >= 0) {
      Object.assign(keys[index], fields);
    } else {
      if (!insert) return false;
      const previous = twoColor ? [...keys].reverse().find((key) => spineKeyTime(key) < frame / player.frameRate) : undefined;
      const dark = twoColor ? { dark: previous?.dark ?? doc.slots.find((entry) => entry.name === slot)?.dark ?? '000000' } : {};
      keys.push({ time: Math.max(0, frame) / player.frameRate, ...dark, ...fields });
      keys.sort((a, b) => spineKeyTime(a) - spineKeyTime(b));
    }
    if (keys.length) tracks[kind] = keys;
    else delete tracks[kind];
    animation.slots = { ...animation.slots as object | undefined, [slot]: tracks };
    return true;
  });
}

export function spineSlotAttachmentName(player: Player, slot: string, index: number): string | null | undefined {
  if (!Number.isInteger(index) || index < -1) return undefined;
  if (index === -1) return null;
  const display = player.skeleton.skinSlots.get(slot)?.display?.[index];
  return display?.path === '' ? undefined : display?.name;
}

export function setSpineSlotSetup(player: Player, slot: string, fields: SpineBoneKey, sync: () => void): boolean {
  return mutateSpineJson(player.skeleton.armature, (doc) => {
    const entry = doc.slots?.find((raw) => raw.name === slot);
    if (!entry) return false;
    Object.assign(entry, fields);
    return true;
  }, sync);
}

function editSlotMap(value: unknown, from: string, to: string | null): boolean {
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, from)) return true;
  const map = value as Record<string, unknown>;
  if (to) {
    if (Object.hasOwn(map, to)) return false;
    Object.defineProperty(map, to, { value: map[from], enumerable: true, writable: true, configurable: true });
  }
  delete map[from];
  return true;
}

/** Rename/delete by slot identity. Drawing-order offsets are recomputed after removing a slot. */
export function editSpineSlotStructure(player: Player, from: string, to: string | null, sync: () => void): boolean {
  return mutateSpineJson(player.skeleton.armature, (doc) => {
    const slots = doc.slots ?? [];
    const index = slots.findIndex((entry) => entry.name === from);
    if (index < 0 || slots.some((entry) => entry.name === to)) return false;
    const names = slots.map((entry) => String(entry.name));
    const slotIndex = new Map(names.map((name, i) => [name, i]));
    const nextNames = names.filter((name) => name !== from);
    const nextIndex = new Map(nextNames.map((name, i) => [name, i]));
    const pathConstraints = [...(doc.path ?? []), ...(doc.constraints ?? []).filter((entry) => entry.type === 'path')];
    const paths = new Set(pathConstraints.filter((entry) => entry.target === from).map((entry) => String(entry.name)));
    for (const skin of iterSkins(doc)) {
      if (!editSlotMap(skin.attachments, from, to)) return false;
      for (const [slot, attachments] of Object.entries(skin.attachments)) {
        for (const attachment of Object.values(attachments)) {
          if (attachment.type !== 'clipping' || attachment.end !== from) continue;
          const preceding = names[index - 1];
          if (!to && (!preceding || preceding === slot)) return false;
          attachment.end = to ?? preceding;
        }
      }
    }
    for (const animation of Object.values(doc.animations ?? {})) {
      if (!editSlotMap(animation.slots, from, to)) return false;
      for (const block of [animation.deform, animation.attachments, animation.ffd]) {
        for (const data of Object.values((block ?? {}) as Record<string, unknown>)) {
          if (!editSlotMap(data, from, to)) return false;
        }
      }
      for (const key of ['drawOrder', 'draworder']) {
        const frames = animation[key];
        if (!Array.isArray(frames)) continue;
        for (const frame of frames) {
          if (!Array.isArray(frame.offsets)) continue;
          if (to) {
            for (const entry of frame.offsets) if (entry.slot === from) entry.slot = to;
          } else {
            const decoded = decodeSpineDrawOrder(slotIndex, frame.offsets);
            if (!decoded) return false;
            const remaining = decoded.filter((i) => i !== index).map((i) => nextIndex.get(names[i])!);
            const encoded = encodeOrder(remaining, nextNames.length) ?? [];
            frame.offsets = Array.from({ length: encoded.length / 2 }, (_, i) => ({ slot: nextNames[encoded[i * 2]], offset: encoded[i * 2 + 1] }));
          }
        }
      }
      if (!to) for (const name of paths) for (const block of [animation.path, animation.paths]) editSlotMap(block, name, null);
    }
    if (to) {
      slots[index].name = to;
      for (const entry of pathConstraints) if (entry.target === from) entry.target = to;
    } else {
      slots.splice(index, 1);
      if (paths.size) {
        if (doc.path) doc.path = doc.path.filter((entry) => !paths.has(String(entry.name)));
        if (doc.constraints) doc.constraints = doc.constraints.filter((entry) => entry.type !== 'path' || !paths.has(String(entry.name)));
        if (Array.isArray(doc.skins)) for (const skin of doc.skins) {
          if (skin.constraints) skin.constraints = skin.constraints.filter((name) => !paths.has(name));
        }
        const ordered = [...(doc.ik ?? []), ...(doc.transform ?? []), ...(doc.path ?? []), ...(doc.physics ?? [])]
          .sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0));
        ordered.forEach((entry, order) => { entry.order = order; });
      }
    }
    return true;
  }, sync);
}

export function spineColorHex(color: DbColorTransform): string {
  const byte = (value = 100) => Math.round(Math.min(100, Math.max(0, value)) * 2.55 + 1e-8).toString(16).padStart(2, '0');
  return [color.rM, color.gM, color.bM, color.aM].map(byte).join('');
}

export function changeSpineAttachment(player: Player, slot: string, display: DbDisplayData, edit: (data: SpineBoneKey) => boolean, sync: () => void): boolean {
  const name = display.name;
  if (!name) return false;
  const skinName = player.skeleton.skinName || 'default';
  return mutateSpineJson(player.skeleton.armature, (doc) => {
    const skins = iterSkins(doc);
    const lookup = (skin: string) => skins.find((entry) => entry.name === skin)?.attachments[slot]?.[name];
    const attachment = lookup(skinName) ?? lookup('default');
    return Boolean(attachment && edit(attachment));
  }, sync);
}

export function setSpineRegionTransform(player: Player, slot: string, display: DbDisplayData, transform: DbTransform): boolean {
  const previous = display.transform;
  const angle = transform.skY !== previous?.skY ? transform.skY : transform.skX;
  const scale = (raw: unknown, before = 1, after = 1) => before ? Number(raw ?? 1) * after / before : after;
  return changeSpineAttachment(player, slot, display, (attachment) => {
    if (attachment.type && attachment.type !== 'region') return false;
    Object.assign(attachment, { x: transform.x ?? 0, y: -(transform.y ?? 0), rotation: -(angle ?? 0),
      scaleX: scale(attachment.scaleX, previous?.scX, transform.scX), scaleY: scale(attachment.scaleY, previous?.scY, transform.scY) });
    return true;
  }, () => { display.transform = { ...transform, skX: angle, skY: angle }; });
}
