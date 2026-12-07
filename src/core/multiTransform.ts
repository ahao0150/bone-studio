/**
 * 统一选择 + Z/X/C/V 变换内核（纯函数，无 DOM/Pixi 依赖）：
 * - 对齐 DragonBones Pro 5.6.3 (`_81/_87.as` + `_586/_600.as`) 与 Spine 交互模型：
 *   1. `select` 默认等价于 `move`（Z 平移），与 `move/rotate/scale/free` 共享点击重选、框选与摇杆操控；
 *   2. 多选骨骼摇杆落位按 DBPro `_87._2202`：有根选根，否则取选区内包含被选子孙最多子树的最高祖先关节；
 *      纯多选插槽（装配模式）取选区外包盒几何中心；
 *   3. 整体平移/旋转/缩放先剔除祖先已在选区内的子骨骼与子插槽（防父子叠加导致 2 倍位移），再对顶层节点统一施力。
 */
import type { Player } from './player';
import { effectiveTransform, type BoneTransformValues } from './editing';
import { ikRoleOf } from './ikEdit';
import { invert, type Mat2D } from './runtime/math';
import { slotDisplayWorld } from './runtime/skeleton';
import {
  pinDisplayCenter,
  readSlotDisplayTransform,
  slotCenterLocal,
  slotParentWorld,
  slotPoseEditable,
  slotVisualCenter,
} from './slotPose';

export type TransformMode = 'move' | 'rotate' | 'scale' | 'free';

export type MultiGizmoKind =
  | 'move'
  | 'move-x'
  | 'move-y'
  | 'rotate'
  | 'scale'
  | 'scale-free'
  | 'scale-x'
  | 'scale-y';

export interface SelectionGizmoInfo {
  kind: 'bone' | 'slot';
  anchorName: string;
  worldX: number;
  worldY: number;
  count: number;
  angle?: number;
  length?: number;
  rawLength?: number;
  angleRad?: number;
}

export interface GroupBoneTarget {
  name: string;
  startValues: BoneTransformValues;
  startWorld: { x: number; y: number };
  parentWorld: Mat2D;
  selfWorld: Mat2D;
}

export interface GroupSlotTarget {
  name: string;
  startValues: BoneTransformValues;
  centerLocal: { x: number; y: number };
  startWorldCenter: { x: number; y: number };
  parentWorld: Mat2D;
  selfWorld: Mat2D;
}

export interface GroupTargetSnapshot {
  bones: GroupBoneTarget[];
  slots: GroupSlotTarget[];
}

export interface GroupTransformPatch {
  bones: Array<{ name: string; patch: Partial<BoneTransformValues> }>;
  slots: Array<{ name: string; patch: Partial<BoneTransformValues> }>;
}

export function resolveEffectiveTransformMode(tool: string): TransformMode | null {
  if (tool === 'select' || tool === 'move') return 'move';
  if (tool === 'rotate') return 'rotate';
  if (tool === 'scale') return 'scale';
  if (tool === 'free') return 'free';
  return null;
}

function applyLinear(m: Mat2D, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y, m[1] * x + m[3] * y];
}

function normalizeSelectionBones(
  player: Player,
  selectedBone: string | null,
  selectedBones?: ReadonlySet<string>,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (name: string | null | undefined) => {
    if (!name || seen.has(name)) return;
    if (!player.skeleton.boneIndexByName.has(name)) return;
    seen.add(name);
    out.push(name);
  };
  push(selectedBone);
  if (selectedBones) {
    for (const name of selectedBones) push(name);
  }
  return out;
}

function normalizeEditableSlots(
  player: Player,
  selectedSlot: string | null | undefined,
  selectedSlots?: ReadonlySet<string>,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (name: string | null | undefined) => {
    if (!name || seen.has(name)) return;
    if (!slotPoseEditable(player, name)) return;
    seen.add(name);
    out.push(name);
  };
  push(selectedSlot);
  if (selectedSlots) {
    for (const name of selectedSlots) push(name);
  }
  return out;
}

/**
 * 选区包含骨骼时，按 DragonBones Pro `_81/_87.as` `_2202` 选出代表性主关节：
 * - 含根骨骼（parent < 0）直接返回该根骨骼；
 * - 否则将选区内每根骨骼归入其最顶层已选中祖先，取覆盖被选骨骼最多子树的顶层骨骼。
 */
function pickBoneGroupAnchor(player: Player, boneNames: readonly string[]): string {
  const bones = player.skeleton.bones;
  const byName = player.skeleton.boneIndexByName;
  const selectedSet = new Set(boneNames);
  const rootGroups: Array<{ anchor: string; count: number }> = [];
  const groupByAnchor = new Map<string, { anchor: string; count: number }>();

  for (const name of boneNames) {
    const idx = byName.get(name) ?? -1;
    if (idx < 0) continue;
    const bone = bones[idx];
    if (bone.parent < 0) return name;

    let highest = name;
    let cursor = bone.parent;
    while (cursor >= 0) {
      const ancestor = bones[cursor];
      if (!ancestor) break;
      if (selectedSet.has(ancestor.name)) highest = ancestor.name;
      cursor = ancestor.parent;
    }
    let group = groupByAnchor.get(highest);
    if (!group) {
      group = { anchor: highest, count: 0 };
      groupByAnchor.set(highest, group);
      rootGroups.push(group);
    }
    group.count += 1;
  }

  let best = rootGroups[0];
  for (let i = 1; i < rootGroups.length; i++) {
    if (rootGroups[i].count > best.count) best = rootGroups[i];
  }
  return best?.anchor ?? boneNames[0];
}

export function computeSelectionGizmo(params: {
  player: Player | null;
  selectedBone: string | null;
  selectedBones?: ReadonlySet<string>;
  selectedSlot?: string | null;
  selectedSlots?: ReadonlySet<string>;
  showBones: boolean;
  anatomyMode: boolean;
  scale: number;
}): SelectionGizmoInfo | null {
  const { player, selectedBone, selectedBones, selectedSlot, selectedSlots, showBones, anatomyMode, scale } = params;
  if (!player) return null;

  const bones = normalizeSelectionBones(player, selectedBone, selectedBones);
  const slots = normalizeEditableSlots(player, selectedSlot, selectedSlots);

  if (bones.length > 0) {
    if (!showBones) return null;
    const anchorName = bones.length === 1 ? bones[0] : pickBoneGroupAnchor(player, bones);
    const bone = player.skeleton.bones.find((entry) => entry.name === anchorName);
    if (!bone) return null;
    const angleRad = Math.atan2(bone.world[1], bone.world[0]);
    const rawLength = (bone.length || 0) * scale;
    return {
      kind: 'bone',
      anchorName,
      worldX: bone.world[4],
      worldY: bone.world[5],
      count: bones.length + (anatomyMode ? slots.length : 0),
      angle: (angleRad * 180) / Math.PI,
      length: Math.max(12, rawLength),
      rawLength,
      angleRad,
    };
  }

  if (slots.length > 0 && anatomyMode) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let valid = 0;
    for (const slotName of slots) {
      const center = slotVisualCenter(player, slotName);
      if (!center) continue;
      valid++;
      minX = Math.min(minX, center.x);
      maxX = Math.max(maxX, center.x);
      minY = Math.min(minY, center.y);
      maxY = Math.max(maxY, center.y);
    }
    if (valid === 0) return null;
    return {
      kind: 'slot',
      anchorName: slots[0],
      worldX: (minX + maxX) / 2,
      worldY: (minY + maxY) / 2,
      count: slots.length,
    };
  }

  return null;
}

/**
 * 过滤掉祖先已被选中的子骨骼、位于被选骨骼下的插槽、以及 IK 从动链骨骼，
 * 确保父子同时在选区内时整体平移/旋转/缩放不会产生 2 倍位移或重复累加。
 */
export function filterTopLevelTransformTargets(params: {
  player: Player;
  bones: readonly string[];
  slots: readonly string[];
  anatomyMode: boolean;
}): { bones: string[]; slots: string[] } {
  const { player, anatomyMode } = params;
  const runtimeBones = player.skeleton.bones;
  const byName = player.skeleton.boneIndexByName;
  const armature = player.skeleton.armature;
  const rawBoneSet = new Set(params.bones.filter((name) => byName.has(name)));

  const hasSelectedAncestor = (boneIndex: number): boolean => {
    let cursor = runtimeBones[boneIndex]?.parent ?? -1;
    while (cursor >= 0) {
      const anc = runtimeBones[cursor];
      if (!anc) break;
      if (rawBoneSet.has(anc.name)) return true;
      cursor = anc.parent;
    }
    return false;
  };

  const topBones: string[] = [];
  for (const name of params.bones) {
    const idx = byName.get(name) ?? -1;
    if (idx < 0) continue;
    if (ikRoleOf(armature, name)?.role === 'chain') continue;
    if (hasSelectedAncestor(idx)) continue;
    topBones.push(name);
  }

  if (!anatomyMode) return { bones: topBones, slots: [] };

  const topSlots: string[] = [];
  const seenSlots = new Set<string>();
  for (const slotName of params.slots) {
    if (seenSlots.has(slotName) || !slotPoseEditable(player, slotName)) continue;
    seenSlots.add(slotName);
    const runtimeSlot = player.skeleton.slots.find((entry) => entry.name === slotName);
    const parentIdx = runtimeSlot?.parentBone ?? -1;
    if (parentIdx >= 0) {
      const parentName = runtimeBones[parentIdx]?.name;
      if ((parentName && rawBoneSet.has(parentName)) || hasSelectedAncestor(parentIdx)) continue;
    }
    topSlots.push(slotName);
  }

  return { bones: topBones, slots: topSlots };
}

export function captureGroupSnapshot(params: {
  player: Player;
  selectedBone: string | null;
  selectedBones?: ReadonlySet<string>;
  selectedSlot?: string | null;
  selectedSlots?: ReadonlySet<string>;
  anatomyMode: boolean;
}): GroupTargetSnapshot {
  const { player, selectedBone, selectedBones, selectedSlot, selectedSlots, anatomyMode } = params;
  const bonesIn = normalizeSelectionBones(player, selectedBone, selectedBones);
  const slotsIn = normalizeEditableSlots(player, selectedSlot, selectedSlots);
  const filtered = filterTopLevelTransformTargets({
    player,
    bones: bonesIn,
    slots: slotsIn,
    anatomyMode,
  });

  const bones: GroupBoneTarget[] = [];
  for (const name of filtered.bones) {
    const idx = player.skeleton.boneIndexByName.get(name) ?? -1;
    const bone = idx >= 0 ? player.skeleton.bones[idx] : null;
    if (!bone) continue;
    const parentWorld = bone.parent >= 0 ? player.skeleton.bones[bone.parent].world : ([1, 0, 0, 1, 0, 0] as Mat2D);
    bones.push({
      name,
      startValues: effectiveTransform(player, name, player.position),
      startWorld: { x: bone.world[4], y: bone.world[5] },
      parentWorld: [...parentWorld] as Mat2D,
      selfWorld: [...bone.world] as Mat2D,
    });
  }

  const slots: GroupSlotTarget[] = [];
  for (const name of filtered.slots) {
    const startValues = readSlotDisplayTransform(player, name);
    const startWorldCenter = slotVisualCenter(player, name);
    const selfWorld = slotDisplayWorld(player.skeleton, name);
    if (!startValues || !startWorldCenter || !selfWorld) continue;
    slots.push({
      name,
      startValues,
      centerLocal: slotCenterLocal(player, name) ?? { x: 0, y: 0 },
      startWorldCenter,
      parentWorld: [...slotParentWorld(player, name)] as Mat2D,
      selfWorld: [...selfWorld] as Mat2D,
    });
  }

  return { bones, slots };
}

function worldDeltaToLocal(
  worldDx: number,
  worldDy: number,
  parentWorld: Mat2D,
  selfWorld: Mat2D,
  space: 'world' | 'parent' | 'local',
): [number, number] {
  if (space === 'parent') {
    const sx = Math.hypot(parentWorld[0], parentWorld[1]) || 1;
    const sy = Math.hypot(parentWorld[2], parentWorld[3]) || 1;
    return [worldDx / sx, worldDy / sy];
  }
  if (space === 'local') {
    return applyLinear(invert(selfWorld), worldDx, worldDy);
  }
  return applyLinear(invert(parentWorld), worldDx, worldDy);
}

/** 计算多选刚性分组变换在当前鼠标点下的骨骼与插槽补丁。 */
export function computeGroupTransformPatches(input: {
  gizmo: MultiGizmoKind;
  snapshot: GroupTargetSnapshot;
  pivotWorld: { x: number; y: number };
  originScreenX: number;
  originScreenY: number;
  startClientX: number;
  startClientY: number;
  clientX: number;
  clientY: number;
  startAngle: number;
  startDistance: number;
  startAxis: number;
  startAxisY: number;
  stageScale: number;
  space: 'world' | 'parent' | 'local';
}): GroupTransformPatch | null {
  const { gizmo, snapshot, pivotWorld } = input;
  if (snapshot.bones.length === 0 && snapshot.slots.length === 0) return null;

  if (gizmo === 'move' || gizmo === 'move-x' || gizmo === 'move-y') {
    const s = input.stageScale || 1;
    let worldDx = (input.clientX - input.startClientX) / s;
    let worldDy = (input.clientY - input.startClientY) / s;
    if (gizmo === 'move-x') worldDy = 0;
    if (gizmo === 'move-y') worldDx = 0;

    return {
      bones: snapshot.bones.map((entry) => {
        const [lx, ly] = worldDeltaToLocal(worldDx, worldDy, entry.parentWorld, entry.selfWorld, input.space);
        return { name: entry.name, patch: { x: entry.startValues.x + lx, y: entry.startValues.y + ly } };
      }),
      slots: snapshot.slots.map((entry) => {
        const [lx, ly] = worldDeltaToLocal(worldDx, worldDy, entry.parentWorld, entry.selfWorld, input.space);
        return { name: entry.name, patch: { x: entry.startValues.x + lx, y: entry.startValues.y + ly } };
      }),
    };
  }

  if (gizmo === 'rotate') {
    const angle = Math.atan2(input.clientY - input.originScreenY, input.clientX - input.originScreenX);
    const deltaDeg = ((angle - input.startAngle) * 180) / Math.PI;
    const rad = (deltaDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    const orbitOffset = (wx: number, wy: number): [number, number] => {
      const rx = wx - pivotWorld.x;
      const ry = wy - pivotWorld.y;
      return [rx * cos - ry * sin - rx, rx * sin + ry * cos - ry];
    };

    return {
      bones: snapshot.bones.map((entry) => {
        const [owx, owy] = orbitOffset(entry.startWorld.x, entry.startWorld.y);
        const patch: Partial<BoneTransformValues> = {
          skX: entry.startValues.skX + deltaDeg,
          skY: entry.startValues.skY + deltaDeg,
        };
        if (Math.abs(owx) > 1e-6 || Math.abs(owy) > 1e-6) {
          const [lx, ly] = applyLinear(invert(entry.parentWorld), owx, owy);
          patch.x = entry.startValues.x + lx;
          patch.y = entry.startValues.y + ly;
        }
        return { name: entry.name, patch };
      }),
      slots: snapshot.slots.map((entry) => {
        const pinned = pinDisplayCenter(
          {
            ...entry.startValues,
            skX: entry.startValues.skX + deltaDeg,
            skY: entry.startValues.skY + deltaDeg,
          },
          entry.startValues,
          entry.centerLocal,
        );
        const [owx, owy] = orbitOffset(entry.startWorldCenter.x, entry.startWorldCenter.y);
        if (Math.abs(owx) > 1e-6 || Math.abs(owy) > 1e-6) {
          const [lx, ly] = applyLinear(invert(entry.parentWorld), owx, owy);
          pinned.x += lx;
          pinned.y += ly;
        }
        return { name: entry.name, patch: pinned };
      }),
    };
  }

  let rx = 1;
  let ry = 1;
  if (gizmo === 'scale') {
    const distance = Math.hypot(input.clientX - input.originScreenX, input.clientY - input.originScreenY);
    const ratio = Math.max(0.05, distance / (input.startDistance || 1));
    rx = ratio;
    ry = ratio;
  } else if (gizmo === 'scale-free') {
    rx = (input.clientX - input.originScreenX) / (input.startAxis || 1);
    ry = (input.clientY - input.originScreenY) / (input.startAxisY || 1);
    if (!Number.isFinite(rx) || !Number.isFinite(ry) || Math.abs(rx) < 0.05 || Math.abs(ry) < 0.05) return null;
  } else {
    const origin = gizmo === 'scale-x' ? input.originScreenX : input.originScreenY;
    const now = gizmo === 'scale-x' ? input.clientX : input.clientY;
    const ratio = (now - origin) / (input.startAxis || 1);
    if (!Number.isFinite(ratio) || Math.abs(ratio) < 0.05) return null;
    if (gizmo === 'scale-x') rx = ratio;
    else ry = ratio;
  }

  const scaleOffset = (wx: number, wy: number): [number, number] => [
    (wx - pivotWorld.x) * (rx - 1),
    (wy - pivotWorld.y) * (ry - 1),
  ];

  return {
    bones: snapshot.bones.map((entry) => {
      const [owx, owy] = scaleOffset(entry.startWorld.x, entry.startWorld.y);
      const patch: Partial<BoneTransformValues> = {};
      if (gizmo === 'scale' || gizmo === 'scale-free' || gizmo === 'scale-x') patch.scX = entry.startValues.scX * rx;
      if (gizmo === 'scale' || gizmo === 'scale-free' || gizmo === 'scale-y') patch.scY = entry.startValues.scY * ry;
      if (Math.abs(owx) > 1e-6 || Math.abs(owy) > 1e-6) {
        const [lx, ly] = applyLinear(invert(entry.parentWorld), owx, owy);
        patch.x = entry.startValues.x + lx;
        patch.y = entry.startValues.y + ly;
      }
      return { name: entry.name, patch };
    }),
    slots: snapshot.slots.map((entry) => {
      const pinned = pinDisplayCenter(
        {
          ...entry.startValues,
          scX: (gizmo === 'scale' || gizmo === 'scale-free' || gizmo === 'scale-x') ? entry.startValues.scX * rx : entry.startValues.scX,
          scY: (gizmo === 'scale' || gizmo === 'scale-free' || gizmo === 'scale-y') ? entry.startValues.scY * ry : entry.startValues.scY,
        },
        entry.startValues,
        entry.centerLocal,
      );
      const [owx, owy] = scaleOffset(entry.startWorldCenter.x, entry.startWorldCenter.y);
      if (Math.abs(owx) > 1e-6 || Math.abs(owy) > 1e-6) {
        const [lx, ly] = applyLinear(invert(entry.parentWorld), owx, owy);
        pinned.x += lx;
        pinned.y += ly;
      }
      return { name: entry.name, patch: pinned };
    }),
  };
}
