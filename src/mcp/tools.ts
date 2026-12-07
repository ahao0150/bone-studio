/**
 * MCP tool implementations. Each returns a JSON-serialisable payload; the transport layer
 * (`server.ts`) wraps it into MCP `content`. Kept separate so the tools can be unit-tested
 * without spinning up the server.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { extname } from 'node:path';
import { Player } from '../core/player';
import {
  keyFrames, meshWeightBones, removeKeyFrame, renameBone, restoreArmature, sampleTransform,
  setBoneTransform, snapshotArmature,
} from '../core/editing';
import { addBone, removeBone, setBoneLength, setBoneParent } from '../core/boneEdit';
import { capture, historyInfo, pushUndo, restore, stacksOf, type HistEntry, type HistItem } from './history';
import { setBoneBind, type BindPatch } from '../core/bindCompensate';
import { findMesh, meshEdges, readMesh } from '../core/meshEdit';
import { serializeDragonBonesExport } from '../core/import/spineSource';
import { decodeDbbin } from '../core/parse/dbbinDecode';
import { encodeDbbin } from '../core/export/dbbin';
import type { DbSkeletonData } from '../core/types';
import { registerBuiltinCapabilities } from '../ai/capabilities';
import { applyAiCommands, planAiCommands } from '../ai/pluginApi';

export interface EditorState {
  player: Player | null;
  path: string;
  /** 会话历史（撤销 / 重做）快照栈；调用方不必初始化，第一个写操作会自建 */
  undo?: HistItem[];
  redo?: HistItem[];
  /** 因上限 / 内存预算被挤掉的最旧步数 */
  undoDropped?: number;
}

function requirePlayer(state: EditorState): Player {
  if (!state.player) throw new Error('no project open — call open_project first');
  return state.player;
}

function readDoc(file: string): DbSkeletonData {
  if (!existsSync(file)) throw new Error(`no such file: ${file}`);
  const bytes = readFileSync(file);
  return extname(file).toLowerCase() === '.dbbin'
    ? (decodeDbbin(bytes).json as DbSkeletonData)
    : (JSON.parse(bytes.toString('utf8')) as DbSkeletonData);
}

export function openProject(state: EditorState, args: { file: string; texture?: string; armature?: string; animation?: string }): unknown {
  const doc = readDoc(args.file);
  const textureJson = args.texture && existsSync(args.texture)
    ? (JSON.parse(readFileSync(args.texture, 'utf8')) as never)
    : null;
  const player = new Player(doc, textureJson);
  if (args.armature) player.setArmature(args.armature);
  if (args.animation) player.setAnimation(args.animation);
  state.player = player;
  state.path = args.file;
  return summaryOf(state);
}

export function summaryOf(state: EditorState): unknown {
  const player = requirePlayer(state);
  const armature = player.skeleton.armature;
  const skin = armature.skin?.[0];
  return {
    file: state.path,
    armature: armature.name,
    bones: armature.bone.length,
    slots: armature.slot?.length ?? 0,
    skins: armature.skin?.length ?? 0,
    displays: (skin?.slot ?? []).reduce((total, slot) => total + (slot.display?.length ?? 0), 0),
    ik: armature.ik?.length ?? 0,
    frameRate: player.frameRate,
    currentAnimation: player.animation?.name ?? null,
    animations: (armature.animation ?? []).map((animation) => ({
      name: animation.name,
      duration: animation.duration,
      bones: (animation.bone ?? []).length,
    })),
  };
}

export function bonesList(state: EditorState): unknown {
  const player = requirePlayer(state);
  const rows = player.skeleton.bones.map((bone, index) => ({
    index,
    name: bone.name,
    parent: bone.parent >= 0 ? player.skeleton.bones[bone.parent].name : null,
    length: Math.round(bone.length * 1000) / 1000,
    bind: player.skeleton.armature.bone[index]?.transform ?? {},
  }));
  return { count: rows.length, bones: rows };
}

export function animationsList(state: EditorState): unknown {
  const player = requirePlayer(state);
  return {
    current: player.currentAnimationName() || null,
    names: player.animationNames(),
    duration: player.duration,
    frameRate: player.frameRate,
  };
}

export function boneTransformGet(state: EditorState, args: { bone: string; frame?: number }): unknown {
  const player = requirePlayer(state);
  const frame = args.frame ?? player.position;
  const index = player.skeleton.boneIndexByName.get(args.bone);
  if (index === undefined) throw new Error(`unknown bone: ${args.bone}`);
  return {
    bone: args.bone,
    frame,
    transform: sampleTransform(player, args.bone, frame),
    keys: keyFrames(player, args.bone).map((ref) => ref.frame),
    world: Array.from(player.skeleton.bones[index].world),
  };
}

export interface KeyframeArgs {
  bone: string;
  frame: number;
  remove?: boolean;
  transform?: Partial<{ x: number; y: number; skX: number; skY: number; scX: number; scY: number }>;
}

export function boneKeyframeSet(state: EditorState, args: KeyframeArgs): unknown {
  const player = requirePlayer(state);
  if (args.remove) {
    const snapshot = checkpoint(state);
    const removed = removeKeyFrame(player, args.bone, args.frame);
    if (!removed) rollback(state, snapshot);
    return { bone: args.bone, frame: args.frame, removed, keys: keyFrames(player, args.bone).map((ref) => ref.frame) };
  }
  // 历史缺陷：关键帧写入没进撤销栈（文档说「写入都可撤销」），history_undo 会跳过它
  const snapshot = checkpoint(state);
  const ok = setBoneTransform(player, args.bone, args.frame, args.transform ?? {});
  if (!ok) { rollback(state, snapshot); throw new Error(`could not key ${args.bone} at frame ${args.frame}`); }
  return {
    bone: args.bone,
    frame: args.frame,
    applied: args.transform ?? {},
    values: sampleTransform(player, args.bone, args.frame),
    keys: keyFrames(player, args.bone).map((ref) => ref.frame),
  };
}

export function skeletonExport(state: EditorState, args: { out: string; type?: 'json' | 'binary' }): unknown {
  const player = requirePlayer(state);
  if (args.type === 'binary') {
    const bytes = encodeDbbin(player.doc.raw);
    writeFileSync(args.out, bytes);
    return { out: args.out, type: 'binary', bytes: bytes.length };
  }
  const json = serializeDragonBonesExport(player.doc.raw);
  writeFileSync(args.out, json, 'utf8');
  return { out: args.out, type: 'json', bytes: json.length };
}
/* ------------------------------------------------------------------ *
 * 会话历史：撤销 / 重做
 *
 * MCP 服务是独立进程，没有 UI 的撤销栈，所以这里自己维护一份 armature 快照栈。
 * 每个写工具先 `checkpoint`，agent 因此总能回滚；失败时 `rollback` 丢弃那一步。
 * 快照用 `editing.ts` 的 `snapshotArmature` —— 与 UI 的撤销走同一套原语。
 * ------------------------------------------------------------------ */

const stacks = (state: EditorState) => stacksOf(state);

function checkpoint(state: EditorState): HistEntry | null {
  const snapshot = capture(state);
  if (!snapshot) return null;
  pushUndo(state, snapshot);
  stacks(state).redo.length = 0;
  return snapshot;
}

function rollback(state: EditorState, snapshot: HistEntry | null): void {
  if (snapshot && state.player) restore(state, snapshot);
  const { undo, redo } = stacks(state);
  if (undo.length > 0) undo.pop();
  redo.length = 0;
}

export function historyStatus(state: EditorState): unknown {
  return historyInfo(state);
}

export function historyUndo(state: EditorState): unknown {
  const player = requirePlayer(state);
  const { undo, redo } = stacks(state);
  const snapshot = undo.pop();
  if (!snapshot) return { undone: false, reason: (state.undoDropped ?? 0) > 0 ? `撤销栈已空（更早的 ${state.undoDropped} 步因上限被丢弃）` : '撤销栈是空的', ...historyInfo(state) };
  const current = capture(state);
  if (current) redo.push(current);
  restore(state, snapshot);
  return { undone: true, position: (state.player ?? player).position, ...historyInfo(state) };
}

export function historyRedo(state: EditorState): unknown {
  const player = requirePlayer(state);
  const { undo, redo } = stacks(state);
  const snapshot = redo.pop();
  if (!snapshot) return { redone: false, reason: '重做栈是空的', ...historyInfo(state) };
  const current = capture(state);
  if (current) pushUndo(state, current);
  restore(state, snapshot);
  return { redone: true, position: (state.player ?? player).position, ...historyInfo(state) };
}

/** 写工具统一收尾：结果 + 当前历史深度，agent 据此决定要不要回滚。 */
function withHistory(state: EditorState, payload: Record<string, unknown>): Record<string, unknown> {
  return { ...payload, ...(historyStatus(state) as Record<string, unknown>) };
}

/* ------------------------------------------------------------------ *
 * 结构只读
 * ------------------------------------------------------------------ */

export function bonesTree(state: EditorState): unknown {
  const player = requirePlayer(state);
  const byIndex = player.skeleton.bones;
  const rows = player.boneTree().map((entry) => {
    const bone = byIndex[entry.index];
    return {
      name: entry.name,
      depth: entry.depth,
      index: entry.index,
      parent: bone.parent >= 0 ? byIndex[bone.parent]?.name ?? null : null,
      length: Math.round(bone.length * 1000) / 1000,
      hasTimeline: entry.hasTimeline,
    };
  });
  return { count: rows.length, bones: rows };
}

export function slotsList(state: EditorState): unknown {
  const player = requirePlayer(state);
  const armature = player.skeleton.armature;
  const skin = armature.skin?.[0];
  const rows = (armature.slot ?? []).map((slot, index) => {
    const skinSlot = (skin?.slot ?? []).find((entry) => entry.name === slot.name);
    return {
      index,
      name: slot.name,
      parent: slot.parent,
      displayIndex: slot.displayIndex ?? 0,
      displays: skinSlot?.display?.length ?? 0,
      z: slot.z ?? 0,
      blendMode: slot.blendMode ?? 'normal',
      color: slot.color ?? null,
    };
  });
  return { count: rows.length, slots: rows };
}

export function animationDetail(state: EditorState, args: { animation?: string }): unknown {
  const player = requirePlayer(state);
  const armature = player.skeleton.armature;
  const wanted = args.animation ?? player.animation?.name;
  const animation = (armature.animation ?? []).find((entry) => entry.name === wanted) ?? player.animation;
  if (!animation) throw new Error(`unknown animation: ${args.animation ?? '(none)'}`);
  const round3 = (value: number) => Math.round(value * 1000) / 1000;
  const formatEasing = (value: number | null | undefined): number | 'stepped' | null => {
    if (value === null || value === undefined) return null;
    return Number.isNaN(value) ? 'stepped' : value;
  };
  const collectDurationFrames = <T extends { duration?: number }>(list: T[] | undefined) => {
    const starts: number[] = [];
    const byFrame = new Map<number, T>();
    let at = 0;
    for (const frame of list ?? []) {
      const pos = round3(at);
      if (!byFrame.has(pos)) starts.push(pos);
      byFrame.set(pos, frame);
      at += typeof frame.duration === 'number' ? frame.duration : 1;
    }
    return { starts, byFrame };
  };

  const bones = (animation.bone ?? []).map((timeline) => {
    // 1) 4.x 合并帧形态：timeline.frame[]
    if ((timeline.frame?.length ?? 0) > 0) {
      let at = 0;
      const frames = (timeline.frame ?? []).map((frame) => {
        const row: Record<string, unknown> = {
          frame: round3(at),
          duration: frame.duration ?? 0,
          transform: frame.transform ?? {},
          tweenEasing: formatEasing(frame.tweenEasing),
        };
        if (frame.curve?.length) row.curve = frame.curve;
        at += typeof frame.duration === 'number' ? frame.duration : 1;
        return row;
      });
      return { bone: timeline.name, keyCount: frames.length, frames };
    }

    // 2) DragonBones 5.x 分通道形态：translateFrame / rotateFrame / scaleFrame（按累计 duration 换算帧号）
    const hasComponent5 = (timeline.translateFrame?.length ?? 0) > 0
      || (timeline.rotateFrame?.length ?? 0) > 0
      || (timeline.scaleFrame?.length ?? 0) > 0;
    if (hasComponent5) {
      const tr = collectDurationFrames(timeline.translateFrame);
      const rot = collectDurationFrames(timeline.rotateFrame);
      const sc = collectDurationFrames(timeline.scaleFrame);
      const allPositions = [...new Set([...tr.starts, ...rot.starts, ...sc.starts])].sort((a, b) => a - b);
      const frames = allPositions.map((pos, idx) => {
        const tf = tr.byFrame.get(pos);
        const rf = rot.byFrame.get(pos);
        const sf = sc.byFrame.get(pos);
        const transform: Record<string, number> = {};
        if (tf) {
          transform.x = tf.x ?? 0;
          transform.y = tf.y ?? 0;
        }
        if (rf) {
          transform.rotate = rf.rotate ?? 0;
          if (rf.skew !== undefined) transform.skew = rf.skew;
          if (rf.clockwise !== undefined) transform.clockwise = rf.clockwise;
        }
        if (sf) {
          transform.scX = sf.x ?? 1;
          transform.scY = sf.y ?? 1;
        }
        const present = [tf, rf, sf].filter(Boolean) as Array<{ duration?: number; tweenEasing?: number | null; curve?: number[] }>;
        const duration = idx < allPositions.length - 1
          ? round3(allPositions[idx + 1] - pos)
          : Math.max(0, ...present.map((f) => (typeof f.duration === 'number' ? f.duration : 0)));
        const easingSrc = present.find((f) => f.curve?.length)
          ?? present.find((f) => f.tweenEasing !== undefined && f.tweenEasing !== null)
          ?? present[0];
        const row: Record<string, unknown> = {
          frame: pos,
          duration,
          transform,
          tweenEasing: formatEasing(easingSrc?.tweenEasing),
        };
        if (easingSrc?.curve?.length) row.curve = easingSrc.curve;
        return row;
      });
      const channels: Record<string, number[]> = {};
      if (tr.starts.length) channels.translate = tr.starts;
      if (rot.starts.length) channels.rotate = rot.starts;
      if (sc.starts.length) channels.scale = sc.starts;
      return { bone: timeline.name, keyCount: frames.length, frames, channels };
    }

    // 3) Spine 风格分通道形态：translate / rotate / scale（显式 time 字段）
    const hasSpineComp = (timeline.translate?.length ?? 0) > 0
      || (timeline.rotate?.length ?? 0) > 0
      || (timeline.scale?.length ?? 0) > 0;
    if (hasSpineComp) {
      const trMap = new Map<number, NonNullable<typeof timeline.translate>[number]>();
      const rotMap = new Map<number, NonNullable<typeof timeline.rotate>[number]>();
      const scMap = new Map<number, NonNullable<typeof timeline.scale>[number]>();
      for (const f of timeline.translate ?? []) trMap.set(round3(f.time), f);
      for (const f of timeline.rotate ?? []) rotMap.set(round3(f.time), f);
      for (const f of timeline.scale ?? []) scMap.set(round3(f.time), f);
      const allPositions = [...new Set([...trMap.keys(), ...rotMap.keys(), ...scMap.keys()])].sort((a, b) => a - b);
      const frames = allPositions.map((pos, idx) => {
        const tf = trMap.get(pos);
        const rf = rotMap.get(pos);
        const sf = scMap.get(pos);
        const transform: Record<string, number> = {};
        if (tf) { transform.x = tf.x ?? 0; transform.y = tf.y ?? 0; }
        if (rf) { transform.rotate = rf.angle ?? 0; }
        if (sf) { transform.scX = sf.x ?? 1; transform.scY = sf.y ?? 1; }
        return {
          frame: pos,
          duration: idx < allPositions.length - 1 ? round3(allPositions[idx + 1] - pos) : 0,
          transform,
          tweenEasing: null,
        };
      });
      return { bone: timeline.name, keyCount: frames.length, frames };
    }

    return { bone: timeline.name, keyCount: 0, frames: [] };
  });

  // 槽位支持 4.x frame[] 与 5.x displayFrame[] / colorFrame[]，统一按累计 duration 汇总帧号。
  const slots = (animation.slot ?? []).map((timeline) => {
    const posSet = new Set<number>();
    for (const list of [timeline.frame, timeline.displayFrame, timeline.colorFrame]) {
      for (const pos of collectDurationFrames(list).starts) posSet.add(pos);
    }
    const frames = [...posSet].sort((a, b) => a - b);
    return { name: timeline.name, keys: frames.length, frames };
  });

  const ffd = (animation.ffd ?? []).map((timeline) => {
    let at = 0;
    const frames = (timeline.frame ?? []).map((frame) => {
      const start = round3(at);
      at += typeof frame.duration === 'number' ? frame.duration : 1;
      return start;
    });
    return { name: timeline.name ?? timeline.slot ?? '?', slot: timeline.slot, keys: frames.length, frames };
  });

  const ik = (animation.ik ?? []).map((timeline) => {
    const { starts: frames } = collectDurationFrames(timeline.frame);
    return { name: timeline.name ?? '?', keys: frames.length, frames };
  });

  return {
    name: animation.name,
    duration: animation.duration,
    frameRate: player.frameRate,
    bones,
    slots,
    ffd,
    ik,
  };
}

export function meshDetail(state: EditorState, args: { slot: string }): unknown {
  const player = requirePlayer(state);
  const armature = player.skeleton.armature;
  const display = findMesh(armature, args.slot);
  if (!display) throw new Error(`slot ${args.slot} 没有网格显示对象`);
  const { vertices, triangles } = readMesh(display);
  return {
    slot: args.slot,
    name: display.name ?? null,
    path: display.path ?? null,
    vertexCount: vertices.length,
    triangleCount: Math.floor(triangles.length / 3),
    vertices,
    triangles,
    edges: meshEdges(display),
    weightBones: meshWeightBones(armature, args.slot),
  };
}
/* ------------------------------------------------------------------ *
 * 结构编辑（写；每个都先 checkpoint，失败即回滚）
 * ------------------------------------------------------------------ */

export interface BoneCreateArgs {
  name?: string;
  parent?: string | null;
  transform?: Partial<{ x: number; y: number; rotation: number; skX: number; skY: number; scX: number; scY: number; scaleX: number; scaleY: number }>;
  x?: number;
  y?: number;
  rotation?: number;
  skX?: number;
  skY?: number;
  scX?: number;
  scY?: number;
  scaleX?: number;
  scaleY?: number;
  length?: number;
}

export function boneCreate(state: EditorState, args: BoneCreateArgs): unknown {
  const player = requirePlayer(state);
  const snapshot = checkpoint(state);
  const rawT = args.transform ?? {};
  const rot = rawT.rotation ?? args.rotation;
  const x = rawT.x ?? args.x;
  const y = rawT.y ?? args.y;
  const skX = rawT.skX ?? args.skX ?? rot;
  const skY = rawT.skY ?? args.skY ?? rot;
  const scX = rawT.scX ?? rawT.scaleX ?? args.scX ?? args.scaleX;
  const scY = rawT.scY ?? rawT.scaleY ?? args.scY ?? args.scaleY;
  const mergedTransform: Record<string, number> = {};
  if (typeof x === 'number') mergedTransform.x = x;
  if (typeof y === 'number') mergedTransform.y = y;
  if (typeof skX === 'number') mergedTransform.skX = skX;
  if (typeof skY === 'number') mergedTransform.skY = skY;
  if (typeof scX === 'number') mergedTransform.scX = scX;
  if (typeof scY === 'number') mergedTransform.scY = scY;
  const created = addBone(player, {
    name: args.name,
    parent: args.parent ?? null,
    transform: (Object.keys(mergedTransform).length ? mergedTransform : undefined) as never,
    length: args.length,
  });
  if (!created) {
    rollback(state, snapshot);
    throw new Error('创建骨骼失败：父级骨骼不存在');
  }
  return withHistory(state, { created, bones: player.skeleton.bones.length });
}

export function boneDelete(state: EditorState, args: { bone?: string; name?: string }): unknown {
  const player = requirePlayer(state);
  const snapshot = checkpoint(state);
  const boneName = args.bone ?? args.name ?? '';
  if (!removeBone(player, boneName)) {
    rollback(state, snapshot);
    throw new Error(`删除失败：${boneName} 不存在，或它是最后一根骨骼`);
  }
  return withHistory(state, { removed: boneName, bones: player.skeleton.bones.length });
}

export function boneUpdate(state: EditorState, args: {
  bone?: string;
  name?: string;
  rename?: string;
  newName?: string;
  parent?: string | null;
  length?: number;
  x?: number;
  y?: number;
  rotation?: number;
  skX?: number;
  skY?: number;
  scX?: number;
  scY?: number;
  scaleX?: number;
  scaleY?: number;
  /** 绑定变换（相对父级）：x/y/rotation(度)/skX/skY/scX/scY，只改给出的分量 */
  transform?: BindPatch;
  /** true = 子骨骼与挂在本骨骼上的槽位保持世界位置不变（默认 false：子级跟着动） */
  keepChildren?: boolean;
  /** 继承开关（§10.3-8）：rotation / scale / translation / reflection */
  inherit?: Partial<Record<'rotation' | 'scale' | 'translation' | 'reflection', boolean>>;
}): unknown {
  const player = requirePlayer(state);
  const armature = player.skeleton.armature;
  const boneName = args.bone ?? args.name ?? '';
  const renameTarget = args.rename ?? args.newName;
  if (!armature.bone.some((entry) => entry.name === boneName)) throw new Error(`unknown bone: ${boneName}`);
  const snapshot = checkpoint(state);
  const target = renameTarget?.trim() || boneName;
  const changed: Record<string, unknown> = {};

  if (renameTarget && renameTarget !== boneName) {
    if (!renameBone(player, boneName, renameTarget)) {
      rollback(state, snapshot);
      throw new Error(`重命名失败：${boneName} → ${renameTarget}`);
    }
    changed.name = renameTarget;
  }
  if (args.parent !== undefined) {
    if (!setBoneParent(player, target, args.parent)) {
      rollback(state, snapshot);
      throw new Error(`改父级失败：${target} → ${args.parent ?? '（根）'}`);
    }
    changed.parent = args.parent;
  }
  if (typeof args.length === 'number') {
    if (!setBoneLength(armature, target, args.length)) {
      rollback(state, snapshot);
      throw new Error(`改骨骼长度失败：${target}`);
    }
    player.rebuildSkeleton();
    changed.length = args.length;
  }
  const mergedTransform: BindPatch = { ...(args.transform ?? {}) };
  if (mergedTransform.x === undefined && typeof args.x === 'number') mergedTransform.x = args.x;
  if (mergedTransform.y === undefined && typeof args.y === 'number') mergedTransform.y = args.y;
  if (mergedTransform.rotation === undefined && typeof args.rotation === 'number') mergedTransform.rotation = args.rotation;
  if (mergedTransform.skX === undefined && typeof args.skX === 'number') mergedTransform.skX = args.skX;
  if (mergedTransform.skY === undefined && typeof args.skY === 'number') mergedTransform.skY = args.skY;
  if (mergedTransform.scX === undefined && typeof (args.scX ?? args.scaleX) === 'number') mergedTransform.scX = args.scX ?? args.scaleX;
  if (mergedTransform.scY === undefined && typeof (args.scY ?? args.scaleY) === 'number') mergedTransform.scY = args.scY ?? args.scaleY;
  if (Object.keys(mergedTransform).length) {
    try {
      changed.transform = setBoneBind(armature, target, mergedTransform, args.keepChildren === true);
      changed.keepChildren = args.keepChildren === true;
    } catch (error) {
      rollback(state, snapshot);
      throw error;
    }
    player.rebuildSkeleton();
  }
  if (args.inherit && Object.keys(args.inherit).length) {
    const bone = armature.bone.find((entry) => entry.name === target)!;
    const keyOf = { rotation: 'inheritRotation', scale: 'inheritScale', translation: 'inheritTranslation', reflection: 'inheritReflection' } as const;
    for (const [k, v] of Object.entries(args.inherit)) {
      const field = keyOf[k as keyof typeof keyOf];
      if (!field || typeof v !== 'boolean') { rollback(state, snapshot); throw new Error(`bad inherit.${k}`); }
      if (v) delete (bone as unknown as Record<string, unknown>)[field]; else (bone as unknown as Record<string, unknown>)[field] = false;
    }
    changed.inherit = args.inherit;
    player.rebuildSkeleton();
  }
  return withHistory(state, { bone: target, changed });
}
/* ------------------------------------------------------------------ *
 * AI 扩展（M6）：自然语言 → 命令清单 → 应用（与 UI 同一条编辑路径）
 * ------------------------------------------------------------------ */

export async function aiPlan(state: EditorState, args: { prompt: string; capability?: string }): Promise<unknown> {
  const player = requirePlayer(state);
  registerBuiltinCapabilities();
  const commands = await planAiCommands(player, args.prompt, args.capability);
  return { count: commands.length, commands: commands.map((entry) => ({ id: entry.id, label: entry.label })) };
}

export async function aiApply(state: EditorState, args: { prompt: string; capability?: string }): Promise<unknown> {
  const player = requirePlayer(state);
  registerBuiltinCapabilities();
  const before = capture(state);
  const commands = await planAiCommands(player, args.prompt, args.capability);
  const applied = applyAiCommands(player, commands);
  if (applied > 0) {
    const hist = stacks(state);
    if (before) { pushUndo(state, before); hist.redo.length = 0; }
    player.rebuildSkeleton();
  }
  return {
    applied,
    labels: commands.map((entry) => entry.label),
    ...(historyStatus(state) as Record<string, unknown>),
  };
}
