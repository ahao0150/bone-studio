/**
 * 跨项目对象剪贴板（骨骼子树 / 插槽 / 显示对象）：
 * - 纯数据序列化与粘贴内核，无 DOM/浏览器依赖，便于单测直接覆盖；
 * - 保留完整结构：骨骼层级、IK 约束、插槽、显示对象（含网格权重索引重映射与引用子元件）、
 *   以及跨所有动画的关键帧轨道（按同名动画合并，无同名时回退到目标当前激活动画）；
 * - 同项目粘贴按 `_copy` / `_copy_1` 去重，跨项目粘贴在无重名冲突时保留干净原名。
 */
import type {
  DbArmatureData,
  DbBoneData,
  DbBoneTimeline,
  DbDisplayData,
  DbFfdTimeline,
  DbIkConstraintData,
  DbSkinSlotData,
  DbSlotData,
  DbSlotTimeline,
} from './types';
import type { Player } from './player';
import { mergeArmatures, remapArmatureRegionNames } from './armatureEdit';
import { rebuildRuntime } from './boneEdit';
import { subtreeBoneNames } from './boneClipboard';

export const OBJECT_CLIPBOARD_FORMAT = 'bonestudio.object-clipboard';
export const OBJECT_CLIPBOARD_VERSION = 1;

export interface ClipboardRegionAsset {
  name: string;
  width: number;
  height: number;
  frameX?: number;
  frameY?: number;
  frameWidth?: number;
  frameHeight?: number;
  pngDataUrl?: string;
}

export interface ClipboardAnimationTracks {
  animationName: string;
  boneTracks: DbBoneTimeline[];
  slotTracks: DbSlotTimeline[];
  ffdTracks: DbFfdTimeline[];
}

export interface ObjectClipboardPayload {
  format: typeof OBJECT_CLIPBOARD_FORMAT;
  version: typeof OBJECT_CLIPBOARD_VERSION;
  copiedAt: number;
  sourceProjectId: string;
  sourceArmatureName: string;
  kind: 'bone' | 'slot' | 'display';
  rootBones?: string[];
  bones?: DbBoneData[];
  ik?: DbIkConstraintData[];
  slots?: DbSlotData[];
  skinSlots?: DbSkinSlotData[];
  display?: DbDisplayData;
  sourceSlotName?: string;
  childArmatures?: DbArmatureData[];
  sourceBoneNames?: string[];
  activeAnimationName?: string | null;
  animations?: ClipboardAnimationTracks[];
  regions?: ClipboardRegionAsset[];
}

export interface PasteObjectOptions {
  targetBone?: string | null;
  targetSlot?: string | null;
  children?: boolean;
  keyFrames?: boolean;
  regionRenameMap?: Map<string, string>;
  sameProject?: boolean;
}

export interface PasteObjectResult {
  kind: 'bone' | 'slot' | 'display';
  createdBones: string[];
  createdSlots: string[];
  targetSlot?: string;
  addedTracks: number;
  mergedArmatures: string[];
}

const deepCopy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function isObjectClipboardPayload(value: unknown): value is ObjectClipboardPayload {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<ObjectClipboardPayload>;
  return (
    record.format === OBJECT_CLIPBOARD_FORMAT
    && record.version === OBJECT_CLIPBOARD_VERSION
    && (record.kind === 'bone' || record.kind === 'slot' || record.kind === 'display')
    && typeof record.copiedAt === 'number'
    && typeof record.sourceProjectId === 'string'
  );
}

function isNonRegionDisplay(display: DbDisplayData): boolean {
  return (
    display.type === 'armature'
    || display.type === 1
    || display.type === 'boundingBox'
    || display.type === 3
  );
}

function isArmatureDisplay(display: DbDisplayData): boolean {
  return display.type === 'armature' || display.type === 1;
}

function isMeshDisplay(display: DbDisplayData): boolean {
  return display.type === 'mesh' || display.type === 2;
}

function collectDisplayRegions(displays: DbDisplayData[] | undefined, out: Set<string>): void {
  for (const display of displays ?? []) {
    if (isNonRegionDisplay(display)) continue;
    const regionName = display.path ?? display.name;
    if (regionName) out.add(regionName);
  }
}

export function collectClipboardRegionNames(payload: ObjectClipboardPayload): string[] {
  const names = new Set<string>();
  for (const skinSlot of payload.skinSlots ?? []) collectDisplayRegions(skinSlot.display, names);
  if (payload.display) collectDisplayRegions([payload.display], names);
  for (const arm of payload.childArmatures ?? []) {
    for (const skin of arm.skin ?? []) {
      for (const skinSlot of skin.slot ?? []) collectDisplayRegions(skinSlot.display, names);
    }
  }
  return [...names];
}

function remapDisplayRegion(display: DbDisplayData, renameMap: Map<string, string>): void {
  if (renameMap.size === 0 || isNonRegionDisplay(display)) return;
  if (display.path) {
    const mapped = renameMap.get(display.path);
    if (mapped) display.path = mapped;
  } else if (display.name) {
    const mapped = renameMap.get(display.name);
    if (mapped) display.name = mapped;
  }
}

function currentSkinSlots(player: Player): DbSkinSlotData[] {
  const activeSkin = player.skeleton.currentSkin();
  return activeSkin?.slot ?? player.skeleton.armature.skin?.[0]?.slot ?? [];
}

function collectReferencedArmatures(
  armatures: DbArmatureData[],
  displays: DbDisplayData[],
): DbArmatureData[] {
  const byName = new Map(armatures.map((arm) => [arm.name, arm]));
  const collected: DbArmatureData[] = [];
  const visited = new Set<string>();
  const queue: DbDisplayData[] = [...displays];

  while (queue.length > 0) {
    const display = queue.shift()!;
    if (!isArmatureDisplay(display) || !display.name) continue;
    const targetName = display.name;
    if (visited.has(targetName)) continue;
    visited.add(targetName);
    const arm = byName.get(targetName);
    if (!arm) continue;
    const cloned = deepCopy(arm);
    collected.push(cloned);
    for (const skin of cloned.skin ?? []) {
      for (const slot of skin.slot ?? []) {
        for (const nested of slot.display ?? []) queue.push(nested);
      }
    }
  }
  return collected;
}

function collectAnimationTracks(
  armature: DbArmatureData,
  boneSet: Set<string>,
  slotSet: Set<string>,
  displayFilter?: { slotName: string; displayName?: string },
): ClipboardAnimationTracks[] {
  const out: ClipboardAnimationTracks[] = [];
  for (const anim of armature.animation ?? []) {
    const boneTracks = boneSet.size > 0
      ? (anim.bone ?? []).filter((track) => boneSet.has(track.name)).map((track) => deepCopy(track))
      : [];
    const slotTracks = slotSet.size > 0
      ? (anim.slot ?? []).filter((track) => slotSet.has(track.name)).map((track) => deepCopy(track))
      : [];
    const ffdTracks = (anim.ffd ?? [])
      .filter((track) => {
        if (displayFilter) {
          if (track.slot !== displayFilter.slotName) return false;
          if (!displayFilter.displayName || !track.name) return true;
          return track.name === displayFilter.displayName;
        }
        return slotSet.has(track.slot);
      })
      .map((track) => deepCopy(track));
    if (boneTracks.length > 0 || slotTracks.length > 0 || ffdTracks.length > 0) {
      out.push({ animationName: anim.name, boneTracks, slotTracks, ffdTracks });
    }
  }
  return out;
}

/** 复制选中的骨骼及其子树到跨项目剪贴板格式。 */
export function copyBonesToClipboard(
  player: Player | null,
  boneNames: string[],
  sourceProjectId: string,
): ObjectClipboardPayload | null {
  if (!player) return null;
  const armature = player.skeleton.armature;
  const allBones = armature.bone ?? [];
  const boneByName = new Map(allBones.map((entry) => [entry.name, entry]));
  const selected = new Set(boneNames.filter((name) => boneByName.has(name)));
  if (selected.size === 0) return null;

  // 只保留森林顶层根（若父/祖先已在 selected 中则不重复作为根）
  const isAncestorSelected = (name: string): boolean => {
    const guard = new Set<string>();
    let cur = boneByName.get(name)?.parent;
    while (cur && !guard.has(cur)) {
      guard.add(cur);
      if (selected.has(cur)) return true;
      cur = boneByName.get(cur)?.parent;
    }
    return false;
  };
  const rootBones = allBones
    .map((entry) => entry.name)
    .filter((name) => selected.has(name) && !isAncestorSelected(name));

  const inTree = new Set<string>();
  for (const root of rootBones) {
    for (const member of subtreeBoneNames(armature, root)) inTree.add(member);
  }
  const bones = allBones.filter((entry) => inTree.has(entry.name)).map((entry) => deepCopy(entry));
  const slots = (armature.slot ?? [])
    .filter((entry) => inTree.has(entry.parent ?? ''))
    .map((entry) => deepCopy(entry));
  const slotSet = new Set(slots.map((entry) => entry.name));
  const skinBySlot = new Map(currentSkinSlots(player).map((entry) => [entry.name, entry]));
  const skinSlots = slots
    .map((entry) => skinBySlot.get(entry.name))
    .filter((entry): entry is DbSkinSlotData => Boolean(entry))
    .map((entry) => deepCopy(entry));
  const ik = (armature.ik ?? [])
    .filter((entry) => inTree.has(entry.bone) && inTree.has(entry.target))
    .map((entry) => deepCopy(entry));
  const childArmatures = collectReferencedArmatures(
    player.doc.armatures ?? [],
    skinSlots.flatMap((entry) => entry.display ?? []),
  );

  return {
    format: OBJECT_CLIPBOARD_FORMAT,
    version: OBJECT_CLIPBOARD_VERSION,
    copiedAt: Date.now(),
    sourceProjectId,
    sourceArmatureName: armature.name,
    kind: 'bone',
    rootBones,
    bones,
    ik,
    slots,
    skinSlots,
    childArmatures,
    sourceBoneNames: allBones.map((entry) => entry.name),
    activeAnimationName: player.animation?.name ?? null,
    animations: collectAnimationTracks(armature, inTree, slotSet),
  };
}

/** 复制一个或多个插槽（含显示列表与关键帧）到跨项目剪贴板格式。 */
export function copySlotsToClipboard(
  player: Player | null,
  slotNames: string[],
  sourceProjectId: string,
): ObjectClipboardPayload | null {
  if (!player) return null;
  const armature = player.skeleton.armature;
  const wanted = new Set(slotNames);
  const slots = (armature.slot ?? [])
    .filter((entry) => wanted.has(entry.name))
    .map((entry) => deepCopy(entry));
  if (slots.length === 0) return null;

  const slotSet = new Set(slots.map((entry) => entry.name));
  const skinBySlot = new Map(currentSkinSlots(player).map((entry) => [entry.name, entry]));
  const skinSlots = slots
    .map((entry) => skinBySlot.get(entry.name))
    .filter((entry): entry is DbSkinSlotData => Boolean(entry))
    .map((entry) => deepCopy(entry));
  const childArmatures = collectReferencedArmatures(
    player.doc.armatures ?? [],
    skinSlots.flatMap((entry) => entry.display ?? []),
  );

  return {
    format: OBJECT_CLIPBOARD_FORMAT,
    version: OBJECT_CLIPBOARD_VERSION,
    copiedAt: Date.now(),
    sourceProjectId,
    sourceArmatureName: armature.name,
    kind: 'slot',
    slots,
    skinSlots,
    childArmatures,
    sourceBoneNames: (armature.bone ?? []).map((entry) => entry.name),
    activeAnimationName: player.animation?.name ?? null,
    animations: collectAnimationTracks(armature, new Set(), slotSet),
  };
}

/** 复制插槽的当前显示对象到跨项目剪贴板格式。 */
export function copyDisplayToClipboard(
  player: Player | null,
  slotName: string,
  displayIndex: number,
  sourceProjectId: string,
): ObjectClipboardPayload | null {
  if (!player) return null;
  const armature = player.skeleton.armature;
  const skinSlot = currentSkinSlots(player).find((entry) => entry.name === slotName);
  const display = skinSlot?.display?.[displayIndex];
  if (!display) return null;

  const clonedDisplay = deepCopy(display);
  const childArmatures = collectReferencedArmatures(player.doc.armatures ?? [], [clonedDisplay]);
  const displayName = clonedDisplay.path ?? clonedDisplay.name;

  return {
    format: OBJECT_CLIPBOARD_FORMAT,
    version: OBJECT_CLIPBOARD_VERSION,
    copiedAt: Date.now(),
    sourceProjectId,
    sourceArmatureName: armature.name,
    kind: 'display',
    display: clonedDisplay,
    sourceSlotName: slotName,
    childArmatures,
    sourceBoneNames: (armature.bone ?? []).map((entry) => entry.name),
    activeAnimationName: player.animation?.name ?? null,
    animations: collectAnimationTracks(armature, new Set(), new Set([slotName]), {
      slotName,
      displayName,
    }),
  };
}

function uniqueCopyName(taken: Set<string>, wanted: string): string {
  const base = wanted.trim() || 'item';
  if (!taken.has(base)) {
    taken.add(base);
    return base;
  }
  const firstCopy = `${base}_copy`;
  if (!taken.has(firstCopy)) {
    taken.add(firstCopy);
    return firstCopy;
  }
  for (let i = 1; i < 10000; i++) {
    const candidate = `${firstCopy}_${i}`;
    if (!taken.has(candidate)) {
      taken.add(candidate);
      return candidate;
    }
  }
  const fallback = `${firstCopy}_${Date.now()}`;
  taken.add(fallback);
  return fallback;
}

function stripMeshSkinning(display: DbDisplayData): void {
  delete display.weights;
  delete display.bonePose;
  delete display.bindOffsets;
  delete display.weightBones;
  delete display.slotPose;
}

/**
 * 重映射网格顶点权重与 `bonePose` / `weightBones` 里的骨骼下标。
 * 若任意顶点在目标骨架中失去全部绑定骨骼，则剥离蒙皮数据使其保持有效的刚性网格。
 */
function remapMeshDisplayWeights(
  display: DbDisplayData,
  sourceBoneNames: string[],
  boneRenameMap: Map<string, string>,
  targetBoneIndexByName: Map<string, number>,
  sameProject: boolean,
): void {
  if (!isMeshDisplay(display)) return;
  delete display.offset;
  const weights = display.weights;
  if (!weights || weights.length === 0) return;

  const indexMap = new Map<number, number>();
  for (let i = 0; i < sourceBoneNames.length; i++) {
    const oldName = sourceBoneNames[i];
    const mappedName = boneRenameMap.get(oldName) ?? (sameProject ? oldName : undefined);
    if (!mappedName) continue;
    const targetIndex = targetBoneIndexByName.get(mappedName);
    if (targetIndex !== undefined) indexMap.set(i, targetIndex);
  }
  if (indexMap.size === 0) {
    stripMeshSkinning(display);
    return;
  }

  const vertexCount = Math.floor((display.vertices?.length ?? 0) / 2);
  const oldBindOffsets = display.bindOffsets;
  const hasBindOffsets = Boolean(oldBindOffsets && oldBindOffsets.length > 0);
  const newWeights: number[] = [];
  const newBindOffsets: number[] = [];
  let wCursor = 0;
  let bCursor = 0;

  for (let v = 0; v < vertexCount; v++) {
    const count = Math.max(0, Math.round(weights[wCursor++] ?? 0));
    const bCount = hasBindOffsets ? Math.max(0, Math.round(oldBindOffsets![bCursor++] ?? 0)) : 0;
    const keptPairs: Array<[number, number]> = [];
    const keptPoints: Array<[number, number]> = [];

    for (let k = 0; k < count; k++) {
      const oldBoneIndex = Math.round(weights[wCursor++] ?? -1);
      const weight = weights[wCursor++] ?? 0;
      const bx = hasBindOffsets && k < bCount ? (oldBindOffsets![bCursor + k * 2] ?? 0) : 0;
      const by = hasBindOffsets && k < bCount ? (oldBindOffsets![bCursor + k * 2 + 1] ?? 0) : 0;
      const newBoneIndex = indexMap.get(oldBoneIndex);
      if (newBoneIndex !== undefined && weight > 0) {
        keptPairs.push([newBoneIndex, weight]);
        if (hasBindOffsets && k < bCount) keptPoints.push([bx, by]);
      }
    }
    if (hasBindOffsets) bCursor += bCount * 2;

    if (keptPairs.length === 0) {
      stripMeshSkinning(display);
      return;
    }

    const total = keptPairs.reduce((sum, [, w]) => sum + w, 0) || 1;
    newWeights.push(keptPairs.length);
    for (const [boneIdx, w] of keptPairs) {
      newWeights.push(boneIdx, w / total);
    }
    if (hasBindOffsets) {
      newBindOffsets.push(keptPoints.length);
      for (const [bx, by] of keptPoints) newBindOffsets.push(bx, by);
    }
  }

  display.weights = newWeights;
  if (hasBindOffsets) display.bindOffsets = newBindOffsets;

  if (display.bonePose && display.bonePose.length > 0) {
    const nextPose: number[] = [];
    for (let i = 0; i + 6 < display.bonePose.length; i += 7) {
      const mapped = indexMap.get(Math.round(display.bonePose[i]));
      if (mapped !== undefined) {
        nextPose.push(
          mapped,
          display.bonePose[i + 1],
          display.bonePose[i + 2],
          display.bonePose[i + 3],
          display.bonePose[i + 4],
          display.bonePose[i + 5],
          display.bonePose[i + 6],
        );
      }
    }
    display.bonePose = nextPose;
  }

  if (display.weightBones && display.weightBones.length > 0) {
    const nextWeightBones: number[] = [];
    for (const oldIndex of display.weightBones) {
      const mapped = indexMap.get(Math.round(oldIndex));
      if (mapped !== undefined && !nextWeightBones.includes(mapped)) {
        nextWeightBones.push(mapped);
      }
    }
    display.weightBones = nextWeightBones;
  }
}

function ensureTargetSkinSlots(armature: DbArmatureData, player: Player): DbSkinSlotData[] {
  if (!armature.skin || armature.skin.length === 0) {
    armature.skin = [{ name: '', slot: [] }];
  }
  const skin = player.skeleton.currentSkin() ?? armature.skin[0];
  if (!skin.slot) skin.slot = [];
  return skin.slot;
}

function appendTracksToAnimation(
  targetAnim: NonNullable<DbArmatureData['animation']>[number],
  entry: ClipboardAnimationTracks,
  boneRenameMap: Map<string, string>,
  slotRenameMap: Map<string, string>,
  regionRenameMap: Map<string, string>,
  fixedDisplaySlot?: string,
  fixedDisplayName?: string,
): number {
  let added = 0;
  for (const track of entry.boneTracks) {
    const mapped = boneRenameMap.get(track.name);
    if (!mapped) continue;
    const copy = deepCopy(track);
    copy.name = mapped;
    targetAnim.bone = [...(targetAnim.bone ?? []), copy];
    added++;
  }
  for (const track of entry.slotTracks) {
    const mapped = slotRenameMap.get(track.name);
    if (!mapped) continue;
    const copy = deepCopy(track);
    copy.name = mapped;
    targetAnim.slot = [...(targetAnim.slot ?? []), copy];
    added++;
  }
  for (const track of entry.ffdTracks) {
    const mappedSlot = fixedDisplaySlot ?? slotRenameMap.get(track.slot);
    if (!mappedSlot) continue;
    const copy = deepCopy(track);
    copy.slot = mappedSlot;
    if (fixedDisplayName) {
      copy.name = fixedDisplayName;
    } else if (copy.name) {
      copy.name = regionRenameMap.get(copy.name) ?? copy.name;
    }
    targetAnim.ffd = [...(targetAnim.ffd ?? []), copy];
    added++;
  }
  return added;
}

/** 将剪贴板载荷粘贴到目标 `Player`（支持同项目与跨项目粘贴）。 */
export function pasteObjectClipboard(
  player: Player | null,
  clipboard: ObjectClipboardPayload | null,
  options: PasteObjectOptions = {},
): PasteObjectResult | null {
  if (!player || !clipboard) return null;
  const armature = player.skeleton.armature;
  if (!armature.bone) armature.bone = [];
  if (!armature.slot) armature.slot = [];

  const children = options.children !== false;
  const keyFrames = options.keyFrames !== false;
  const regionRenameMap = options.regionRenameMap ?? new Map<string, string>();
  const sameProject = Boolean(options.sameProject);
  const sourceBoneNames = clipboard.sourceBoneNames ?? [];

  // ① 若附带引用子元件，先把它们并入目标工程（跳过目标已存在的同名且同源，否则按重名避让）
  const armatureRenameMap = new Map<string, string>();
  const mergedArmatures: string[] = [];
  if ((clipboard.childArmatures?.length ?? 0) > 0) {
    const clonedChildren = deepCopy(clipboard.childArmatures!);
    if (regionRenameMap.size > 0) remapArmatureRegionNames(clonedChildren, regionRenameMap);
    const added = mergeArmatures(player.doc, clonedChildren, { conflictPolicy: 'rename' });
    clonedChildren.forEach((child, idx) => {
      const finalName = added[idx];
      if (finalName) {
        armatureRenameMap.set(child.name, finalName);
        mergedArmatures.push(finalName);
      }
    });
  }

  const prepareDisplay = (
    display: DbDisplayData,
    boneRenameMap: Map<string, string>,
    targetBoneIndexByName: Map<string, number>,
  ): DbDisplayData => {
    const copy = deepCopy(display);
    remapDisplayRegion(copy, regionRenameMap);
    if (isArmatureDisplay(copy) && copy.name) {
      copy.name = armatureRenameMap.get(copy.name) ?? copy.name;
    }
    remapMeshDisplayWeights(copy, sourceBoneNames, boneRenameMap, targetBoneIndexByName, sameProject);
    return copy;
  };

  const takenSlots = new Set(armature.slot.map((entry) => entry.name));
  const skinSlots = ensureTargetSkinSlots(armature, player);
  const boneRenameMap = new Map<string, string>();
  const slotRenameMap = new Map<string, string>();
  const createdBones: string[] = [];
  const createdSlots: string[] = [];
  let targetSlotResult: string | undefined;
  let fixedDisplayName: string | undefined;

  const fallbackRootBone = armature.bone[0]?.name ?? null;
  const resolvedTargetBone = options.targetBone && armature.bone.some((b) => b.name === options.targetBone)
    ? options.targetBone
    : null;
  const resolvedTargetSlot = options.targetSlot && armature.slot.some((s) => s.name === options.targetSlot)
    ? options.targetSlot
    : null;

  if (clipboard.kind === 'bone') {
    const rootList = clipboard.rootBones ?? [];
    const sourceBones = children
      ? (clipboard.bones ?? [])
      : (clipboard.bones ?? []).filter((entry) => rootList.includes(entry.name));
    if (sourceBones.length === 0) return null;

    const takenBones = new Set(armature.bone.map((entry) => entry.name));
    for (const entry of sourceBones) {
      boneRenameMap.set(entry.name, uniqueCopyName(takenBones, entry.name));
    }
    const parentBone = resolvedTargetBone ?? fallbackRootBone;
    const rootSet = new Set(rootList);

    for (const entry of sourceBones) {
      const copy = deepCopy(entry);
      const newName = boneRenameMap.get(entry.name)!;
      copy.name = newName;
      const oldParent = entry.parent ?? '';
      if (boneRenameMap.has(oldParent)) {
        copy.parent = boneRenameMap.get(oldParent)!;
      } else if (rootSet.has(entry.name)) {
        if (parentBone) copy.parent = parentBone;
        else delete copy.parent;
      } else if (oldParent && takenBones.has(oldParent)) {
        copy.parent = oldParent;
      } else if (parentBone) {
        copy.parent = parentBone;
      } else {
        delete copy.parent;
      }
      armature.bone.push(copy);
      createdBones.push(newName);
    }

    // 所有新骨骼已进入 armature.bone，此时计算目标骨骼索引表供网格权重重映射使用
    const targetBoneIndexByName = new Map(armature.bone.map((entry, idx) => [entry.name, idx]));
    const skinSourceMap = new Map((clipboard.skinSlots ?? []).map((entry) => [entry.name, entry]));

    for (const slot of clipboard.slots ?? []) {
      const mappedParent = boneRenameMap.get(slot.parent ?? '');
      if (!mappedParent) continue;
      const copy = deepCopy(slot);
      copy.name = uniqueCopyName(takenSlots, slot.name);
      copy.parent = mappedParent;
      armature.slot.push(copy);
      slotRenameMap.set(slot.name, copy.name);
      createdSlots.push(copy.name);

      const srcSkin = skinSourceMap.get(slot.name);
      if (srcSkin) {
        skinSlots.push({
          name: copy.name,
          display: (srcSkin.display ?? []).map((disp) =>
            prepareDisplay(disp, boneRenameMap, targetBoneIndexByName),
          ),
        });
      }
    }

    if ((clipboard.ik?.length ?? 0) > 0) {
      const list = armature.ik ?? (armature.ik = []);
      const takenIk = new Set(list.map((entry) => entry.name));
      for (const ik of clipboard.ik!) {
        const mappedBone = boneRenameMap.get(ik.bone);
        const mappedTarget = boneRenameMap.get(ik.target);
        if (!mappedBone || !mappedTarget) continue;
        const copy = deepCopy(ik);
        copy.name = uniqueCopyName(takenIk, ik.name);
        copy.bone = mappedBone;
        copy.target = mappedTarget;
        list.push(copy);
      }
    }
  } else if (clipboard.kind === 'slot') {
    const sourceSlots = clipboard.slots ?? [];
    if (sourceSlots.length === 0) return null;

    let parentBone = resolvedTargetBone;
    if (!parentBone && resolvedTargetSlot) {
      parentBone = armature.slot.find((entry) => entry.name === resolvedTargetSlot)?.parent ?? null;
    }
    parentBone ??= fallbackRootBone;
    if (!parentBone) return null;

    const targetBoneIndexByName = new Map(armature.bone.map((entry, idx) => [entry.name, idx]));
    const skinSourceMap = new Map((clipboard.skinSlots ?? []).map((entry) => [entry.name, entry]));

    for (const slot of sourceSlots) {
      const copy = deepCopy(slot);
      copy.name = uniqueCopyName(takenSlots, slot.name);
      copy.parent = parentBone;
      armature.slot.push(copy);
      slotRenameMap.set(slot.name, copy.name);
      createdSlots.push(copy.name);

      const srcSkin = skinSourceMap.get(slot.name);
      if (srcSkin) {
        skinSlots.push({
          name: copy.name,
          display: (srcSkin.display ?? []).map((disp) =>
            prepareDisplay(disp, boneRenameMap, targetBoneIndexByName),
          ),
        });
      }
    }
  } else if (clipboard.kind === 'display') {
    if (!clipboard.display) return null;
    const targetBoneIndexByName = new Map(armature.bone.map((entry, idx) => [entry.name, idx]));
    const prepared = prepareDisplay(clipboard.display, boneRenameMap, targetBoneIndexByName);
    fixedDisplayName = prepared.path ?? prepared.name;

    if (resolvedTargetSlot) {
      let skinSlot = skinSlots.find((entry) => entry.name === resolvedTargetSlot);
      if (!skinSlot) {
        skinSlot = { name: resolvedTargetSlot, display: [] };
        skinSlots.push(skinSlot);
      }
      skinSlot.display.push(prepared);
      const slotEntry = armature.slot.find((entry) => entry.name === resolvedTargetSlot);
      if (slotEntry && (slotEntry.displayIndex === undefined || slotEntry.displayIndex < 0)) {
        slotEntry.displayIndex = 0;
      }
      targetSlotResult = resolvedTargetSlot;
    } else {
      const parentBone = resolvedTargetBone ?? fallbackRootBone;
      if (!parentBone) return null;
      const wantedName = clipboard.display.name || clipboard.display.path || clipboard.sourceSlotName || 'slot';
      const slotName = uniqueCopyName(takenSlots, wantedName);
      armature.slot.push({ name: slotName, parent: parentBone, displayIndex: 0, blendMode: 'normal' });
      skinSlots.push({ name: slotName, display: [prepared] });
      createdSlots.push(slotName);
      targetSlotResult = slotName;
    }
  }

  let addedTracks = 0;
  const clipAnimations = clipboard.animations ?? [];
  if (keyFrames && clipAnimations.length > 0) {
    const targetAnimations = armature.animation ?? [];
    const byName = new Map(targetAnimations.map((anim) => [anim.name, anim]));
    let matchedAny = false;
    for (const entry of clipAnimations) {
      const targetAnim = byName.get(entry.animationName);
      if (!targetAnim) continue;
      matchedAny = true;
      addedTracks += appendTracksToAnimation(
        targetAnim,
        entry,
        boneRenameMap,
        slotRenameMap,
        regionRenameMap,
        clipboard.kind === 'display' ? targetSlotResult : undefined,
        fixedDisplayName,
      );
    }
    if (!matchedAny && player.animation) {
      const fallbackEntry = clipAnimations.find((entry) => entry.animationName === clipboard.activeAnimationName)
        ?? clipAnimations[0];
      if (fallbackEntry) {
        addedTracks += appendTracksToAnimation(
          player.animation,
          fallbackEntry,
          boneRenameMap,
          slotRenameMap,
          regionRenameMap,
          clipboard.kind === 'display' ? targetSlotResult : undefined,
          fixedDisplayName,
        );
      }
    }
  }

  rebuildRuntime(player);
  return {
    kind: clipboard.kind,
    createdBones,
    createdSlots,
    targetSlot: targetSlotResult,
    addedTracks,
    mergedArmatures,
  };
}
