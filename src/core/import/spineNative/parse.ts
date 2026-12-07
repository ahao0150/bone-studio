/**
 * 自研 Spine JSON 解析入口：产出与官方 `SkeletonData` 同构的 RuntimeData。
 *
 * 只读取 Spine JSON 的公开字段；不含任何官方运行时源码。
 */
import type {
  RuntimeAttachment, RuntimeBoneData, RuntimeConstraint, RuntimeData, RuntimeSkin,
  RuntimeSlotData, RuntimeSlotPose, SpineBonePose, SpineColor,
} from '../spineRuntimeTypes';
import { parseAttachment, type AttachmentContext } from './attachments';
import { dbBlendMode, parseConstraints, type ConstraintResult } from './constraints';
import { parseAnimations } from './timelines';
import { num, parseColor, parseColorOrNull, str, transformMode, type Raw } from './util';

export interface ParseResult extends RuntimeData {
  /** 供动画解析复用的索引（不进入 RuntimeData 接口）。 */
  __index: ParseIndex;
}

export interface ParseIndex {
  boneIndex: Map<string, number>;
  slotIndex: Map<string, number>;
  attachments: Map<string, Map<string, Map<string, RuntimeAttachment>>>;
  constraints: Map<string, RuntimeConstraint>;
}

interface SkinRaw { name: string; attachments: Record<string, Record<string, Raw>>; bones?: string[]; constraints?: string[] }

function readSkins(json: Raw): SkinRaw[] {
  const raw = json.skins;
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((skin: Raw) => ({
      name: str(skin.name) || 'default',
      attachments: (skin.attachments ?? {}) as Record<string, Record<string, Raw>>,
      bones: skin.bones as string[] | undefined,
      constraints: skin.constraints as string[] | undefined,
    }));
  }
  return Object.entries(raw as Record<string, Record<string, Raw>>).map(([name, attachments]) => ({ name, attachments: attachments ?? {} }));
}

function setupBones(json: Raw): { bones: RuntimeBoneData[]; index: Map<string, number> } {
  const rawBones = (json.bones ?? []) as Raw[];
  const index = new Map<string, number>();
  const bones = rawBones.map((raw, i): RuntimeBoneData => {
    const mode = transformMode(raw.inherit ?? raw.transform);
    const setup: SpineBonePose = {
      x: num(raw.x), y: num(raw.y), rotation: num(raw.rotation),
      scaleX: num(raw.scaleX, 1), scaleY: num(raw.scaleY, 1),
      shearX: num(raw.shearX), shearY: num(raw.shearY),
      inherit: mode.inherit, a: 1, b: 0, c: 0, d: 1, worldX: num(raw.x), worldY: num(raw.y),
    };
    const bone = {
      index: i, name: str(raw.name), length: num(raw.length), parent: null,
      skinRequired: Boolean(raw.skin), ...setup, setupPose: setup, transformMode: mode.inherit,
    } as RuntimeBoneData;
    index.set(bone.name, i);
    return bone;
  });
  rawBones.forEach((raw, i) => {
    const parent = str(raw.parent);
    bones[i].parent = parent ? bones[index.get(parent)!] ?? null : null;
  });
  return { bones, index };
}

export function parseSpineJson(input: unknown): ParseResult {
  const json = (input ?? {}) as Raw;
  const skeleton = (json.skeleton ?? {}) as Raw;
  const { bones, index: boneIndex } = setupBones(json);
  const constraints = parseConstraints(json, bones, boneIndex);

  const rawSlots = (json.slots ?? []) as Raw[];
  const slotIndex = new Map<string, number>();
  const slotAttachments: Array<Map<string, RuntimeAttachment>> = rawSlots.map(() => new Map());
  const attachments = new Map<string, Map<string, Map<string, RuntimeAttachment>>>();
  const constraintsByName = new Map<string, RuntimeConstraint>();
  for (const c of constraints.all) constraintsByName.set(c.name, c);

  const slots = rawSlots.map((raw, i): RuntimeSlotData => {
    const name = str(raw.name);
    slotIndex.set(name, i);
    const color = parseColor(raw.color) as SpineColor;
    const setup: RuntimeSlotPose = {
      color, darkColor: parseColorOrNull(raw.dark), deform: [],
      getAttachment: () => slotAttachments[i].get(str(raw.attachment)) ?? null,
    };
    return {
      index: i, name, boneData: bones[boneIndex.get(str(raw.bone))!], attachmentName: str(raw.attachment) || null,
      blendMode: dbBlendMode(raw.blend), setupPose: setup, visible: raw.visible !== false,
      color, darkColor: setup.darkColor,
    };
  });

  const ctx: AttachmentContext = {
    boneIndex: (name) => boneIndex.get(name) ?? -1,
    lookup: (skin, slot, name) => {
      const bySkin = attachments.get(skin ?? 'default');
      return bySkin?.get(slot)?.get(name) ?? null;
    },
  };

  const skins = readSkins(json).map((skin): RuntimeSkin => {
    const bySlot = new Map<string, Map<string, RuntimeAttachment>>();
    // 先登记 map，让 linkedmesh 能查到同皮肤下已解析的父网格
    attachments.set(skin.name, bySlot);
    for (const [slot, entries] of Object.entries(skin.attachments)) {
      const map = new Map<string, RuntimeAttachment>();
      bySlot.set(slot, map);
      for (const [name, raw] of Object.entries(entries)) {
        map.set(name, parseAttachment(raw, name, ctx, slot, skin.name));
      }
    }
    const si = slotIndex;
    return {
      name: skin.name,
      bones: (skin.bones ?? []).map((n) => bones[boneIndex.get(n)!]).filter(Boolean),
      constraints: (skin.constraints ?? []).map((n) => constraintsByName.get(n)).filter(Boolean) as RuntimeConstraint[],
      getAttachments: () => {
        const out: Array<{ name?: string; slotIndex: number; attachment: RuntimeAttachment }> = [];
        for (const [slot, map] of bySlot) {
          const at = si.get(slot);
          if (at === undefined) continue;
          for (const [name, attachment] of map) out.push({ name, slotIndex: at, attachment });
        }
        return out;
      },
    } as RuntimeSkin;
  });
  // 槽位的 getAttachment 需要真实的槽位附件集合（默认皮肤）
  for (const [slot, map] of attachments.get('default') ?? []) {
    const at = slotIndex.get(slot);
    if (at === undefined) continue;
    for (const [name, attachment] of map) slotAttachments[at].set(name, attachment);
  }

  const defaultSkin = skins.find((s) => s.name === 'default') ?? skins[0] ?? null;
  const events = Object.entries((json.events ?? {}) as Record<string, Raw>).map(([name, raw]) => ({
    name, intValue: num(raw.int), floatValue: num(raw.float), stringValue: str(raw.string),
    audioPath: typeof raw.audio === 'string' ? raw.audio : undefined,
  }));

  const data: ParseResult = {
    bones, slots, skins: skins as RuntimeSkin[], defaultSkin,
    constraints: constraints.all,
    ikConstraints: constraints.ik,
    transformConstraints: constraints.transform,
    pathConstraints: constraints.path,
    physicsConstraints: constraints.physics,
    animations: [],
    events,
    version: str(skeleton.spine) || undefined,
    x: num(skeleton.x), y: num(skeleton.y), width: num(skeleton.width), height: num(skeleton.height),
    fps: num(skeleton.fps, 30),
    __index: {
      boneIndex, slotIndex, attachments,
      constraints: constraintsByName,
    },
  };
  data.animations = parseAnimations(json, data);
  return data;
}

export type { ConstraintResult };
