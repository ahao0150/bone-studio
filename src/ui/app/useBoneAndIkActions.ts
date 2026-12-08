import { useCallback, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { Player } from '../../core/player';
import {
  effectiveTransform, keyFrames, relatedBone, renameBone, restoreArmature,
  sampleTransform, snapshotArmature, type BoneTransformValues,
} from '../../core/editing';
import { addBone, relatedBoneNames, removeBone, setBoneLength, setBoneParent } from '../../core/boneEdit';
import {
  addIkConstraint, addIkConstraintWithTarget, ikRoleOf, removeIkConstraint,
  setIkConstraint, validateIkConstraint,
} from '../../core/ikEdit';
import { ikBindValues, ikKeyAt, readIkKey, removeIkKeyframe, setIkKeyframe } from '../../core/ikKeyEdit';
import { applyMultiFrameDelta, autoKeyEdit } from '../../core/keyAssist';
import type { KeySelectionEntry } from '../../core/keyEdit';
import { assertWritable } from '../../core/readonlyGuard';
import { readSlotDisplayTransform, setSlotDisplayTransform, slotParentWorld, slotPoseEditable } from '../../core/slotPose';
import { removeSlot, renameSlot } from '../../core/slotEdit';
import { toggleStageFilter, writeStageFilter, type StageFilter } from '../../core/stageFilter';
import { applyMarqueeSelection } from '../../core/stageMarquee';
import type { GroupTransformPatch } from '../../core/multiTransform';
import type { ToolId } from '../chrome';
import type { ConfirmRequest } from '../ConfirmDialog';

export interface UseBoneAndIkActionsParams {
  player: Player | null;
  playerRef: MutableRefObject<Player | null>;
  editModeRef: MutableRefObject<'armature' | 'animation'>;
  stageFilterRef: MutableRefObject<StageFilter>;
  autoKeyRef: MutableRefObject<boolean>;
  multiFrameRef: MutableRefObject<boolean>;
  keySelectionRef: MutableRefObject<KeySelectionEntry[]>;
  tool: ToolId;
  parentPick: boolean;
  selectedBone: string | null;
  selectedBones: Set<string>;
  selectedSlot: string | null;
  selectedSlots: Set<string>;
  hiddenBones: Set<string>;
  lockedBones: Set<string>;
  renameTarget: { kind: 'bone' | 'slot'; name: string } | null;
  deleteConfirmation: boolean;
  history: MutableRefObject<{ stack: string[]; index: number }>;
  setStageFilter: Dispatch<SetStateAction<StageFilter>>;
  setSelectedTrack: Dispatch<SetStateAction<string | null>>;
  setSelectedBone: Dispatch<SetStateAction<string | null>>;
  setSelectedBones: Dispatch<SetStateAction<Set<string>>>;
  setSelectedSlot: Dispatch<SetStateAction<string | null>>;
  setSelectedSlots: Dispatch<SetStateAction<Set<string>>>;
  setWeightVertex: Dispatch<SetStateAction<number | null>>;
  setParentPick: Dispatch<SetStateAction<boolean>>;
  setIkTargetPick: Dispatch<SetStateAction<boolean>>;
  setRenameTarget: Dispatch<SetStateAction<{ kind: 'bone' | 'slot'; name: string } | null>>;
  setStageMenu: Dispatch<SetStateAction<{ x: number; y: number; bone: string | null; slot: string | null } | null>>;
  setHiddenBones: Dispatch<SetStateAction<Set<string>>>;
  setHiddenSlots: Dispatch<SetStateAction<Set<string>>>;
  setLockedBones: Dispatch<SetStateAction<Set<string>>>;
  setLockedSlots: Dispatch<SetStateAction<Set<string>>>;
  setHistoryState: Dispatch<SetStateAction<{ canUndo: boolean; canRedo: boolean }>>;
  setModelVersion: Dispatch<SetStateAction<number>>;
  requireArmatureMode: (what: string) => boolean;
  requireAnimationMode: (what: string) => boolean;
  runSlotEdit: (edit: (current: Player) => boolean) => boolean;
  applyBoneTransform: (name: string, patch: Partial<BoneTransformValues>, insert?: boolean) => boolean;
  pushHistory: (snapshotOverride?: string | null) => void;
  refresh: () => void;
  flash: (message: string, duration?: number) => void;
  setNotice: Dispatch<SetStateAction<string | null>>;
  setConfirmAsk: Dispatch<SetStateAction<ConfirmRequest | null>>;
}

export function useBoneAndIkActions({
  player,
  playerRef,
  editModeRef,
  stageFilterRef,
  autoKeyRef,
  multiFrameRef,
  keySelectionRef,
  tool,
  parentPick,
  selectedBone,
  selectedBones,
  selectedSlot,
  selectedSlots,
  hiddenBones,
  lockedBones,
  renameTarget,
  deleteConfirmation,
  history,
  setStageFilter,
  setSelectedTrack,
  setSelectedBone,
  setSelectedBones,
  setSelectedSlot,
  setSelectedSlots,
  setWeightVertex,
  setParentPick,
  setIkTargetPick,
  setRenameTarget,
  setStageMenu,
  setHiddenBones,
  setHiddenSlots,
  setLockedBones,
  setLockedSlots,
  setHistoryState,
  setModelVersion,
  requireArmatureMode,
  requireAnimationMode,
  runSlotEdit,
  applyBoneTransform,
  pushHistory,
  refresh,
  flash,
  setNotice,
  setConfirmAsk,
}: UseBoneAndIkActionsParams) {
  const transformClipboard = useRef<BoneTransformValues | null>(null);
  const [groupMemory, setGroupMemory] = useState<Array<string | null>>(() => new Array(10).fill(null));

  const toggleStageFilterKey = useCallback((key: keyof StageFilter) => {
    setStageFilter((prev) => {
      const next = toggleStageFilter(prev, key);
      writeStageFilter(window.localStorage, next);
      return next;
    });
  }, [setStageFilter]);

  const selectSlot = useCallback((name: string) => {
    if (!stageFilterRef.current.imageSelectable) return;
    setSelectedTrack(null);
    setSelectedSlot(name);
    setSelectedSlots(new Set([name]));
    setSelectedBone(null);
    setSelectedBones(new Set());
  }, [setSelectedBone, setSelectedBones, setSelectedSlot, setSelectedSlots, setSelectedTrack, stageFilterRef]);

  const selectBone = useCallback((name: string | null, additive = false) => {
    setSelectedTrack(null);
    if (!additive) setSelectedBones(name ? new Set([name]) : new Set());
    if (parentPick && player && name && selectedBone && name !== selectedBone) {
      pushHistory();
      const ok = setBoneParent(player, selectedBone, name);
      if (ok) player.rebuildSkeleton();
      setParentPick(false);
      if (ok) flash(`把 ${selectedBone} 的父级设为 ${name}`);
      else setNotice('设置父级失败（会形成环或骨骼不存在）');
      refresh();
      return;
    }
    setSelectedBone(name);
    if (tool === 'weight' && name) setWeightVertex(null);
    else {
      setSelectedSlot(null);
      setSelectedSlots(new Set());
    }
  }, [
    flash, parentPick, player, pushHistory, refresh, selectedBone, setNotice,
    setParentPick, setSelectedBone, setSelectedBones, setSelectedSlot, setSelectedSlots, setSelectedTrack, setWeightVertex, tool,
  ]);

  const applySnapshot = useCallback((index: number) => {
    if (!assertWritable('applySnapshot')) return;
    const current = playerRef.current;
    const snapshot = history.current.stack[index];
    if (!current || !snapshot) return;
    restoreArmature(current, snapshot, { followAnimationRename: true });
    history.current = { ...history.current, index };
    setModelVersion((value) => value + 1);
    setHistoryState({
      canUndo: index > 0,
      canRedo: index < history.current.stack.length - 1,
    });
    refresh();
  }, [history, playerRef, refresh, setHistoryState, setModelVersion]);

  const undo = useCallback(() => {
    if (!assertWritable('undo')) return;
    const current = playerRef.current;
    const now = snapshotArmature(current);
    let { index, stack } = history.current;
    if (now && index === stack.length - 1 && stack[index] !== now) {
      stack = [...stack, now];
      if (stack.length > 61) stack = stack.slice(stack.length - 61);
      index = stack.length - 1;
      history.current = { stack, index };
    }
    if (index <= 0) return;
    applySnapshot(index - 1);
  }, [applySnapshot, history, playerRef]);

  const redo = useCallback(() => {
    if (!assertWritable('redo')) return;
    const { index, stack } = history.current;
    if (index >= stack.length - 1) return;
    applySnapshot(index + 1);
  }, [applySnapshot, history]);

  const commitRename = useCallback((next: string) => {
    const target = renameTarget;
    const current = playerRef.current;
    setRenameTarget(null);
    if (!target || !current) return;
    if (target.kind === 'bone') {
      pushHistory();
      if (!renameBone(current, target.name, next)) {
        setNotice('重命名失败：名称为空、与既有骨骼重名或对象不存在。');
        return;
      }
      current.rebuildSkeleton();
      setSelectedBone(next.trim());
      setSelectedSlot(null);
      setModelVersion((value) => value + 1);
      refresh();
      flash(`骨骼 ${target.name} → ${next.trim()}`);
      return;
    }
    if (!runSlotEdit((targetPlayer) => renameSlot(targetPlayer, target.name, next))) {
      setNotice('重命名失败：名称为空、与既有槽位重名或对象不存在。');
      return;
    }
    setSelectedSlot(next.trim());
    flash(`槽位 ${target.name} → ${next.trim()}`);
  }, [
    flash, playerRef, pushHistory, refresh, renameTarget, runSlotEdit,
    setModelVersion, setNotice, setRenameTarget, setSelectedBone, setSelectedSlot,
  ]);

  const createBoneSelection = useCallback(() => {
    const bone = selectedBone;
    if (!bone) { setNotice('先在场景树中选择一根骨骼，再创建骨骼。'); return; }
    if (!requireArmatureMode('创建骨骼')) return;
    const current = playerRef.current;
    if (!current) return;
    pushHistory();
    const created = addBone(current, { parent: bone, name: 'bone' });
    if (!created) { setNotice('创建骨骼失败：父级骨骼不存在。'); return; }
    current.rebuildSkeleton();
    setSelectedBone(created);
    setSelectedBones(new Set([created]));
    setSelectedSlot(null);
    setModelVersion((value) => value + 1);
    refresh();
    flash(`创建骨骼 ${created}（父级 ${bone}）`);
  }, [
    flash, playerRef, pushHistory, refresh, requireArmatureMode, selectedBone,
    setModelVersion, setNotice, setSelectedBone, setSelectedBones, setSelectedSlot,
  ]);

  const deleteSceneSelection = useCallback(() => {
    const current = playerRef.current;
    if (!current) return;
    const boneTargets = selectedBones.size > 0 ? [...selectedBones] : (selectedBone ? [selectedBone] : []);
    const slotTargets = selectedSlots.size > 0 ? [...selectedSlots] : (selectedSlot ? [selectedSlot] : []);
    if (boneTargets.length === 0 && slotTargets.length === 0) {
      setNotice('没有可删除的对象（先在场景树中选择骨骼或插槽）');
      return;
    }
    if (boneTargets.length > 0 && !requireArmatureMode('删除骨骼')) return;
    const run = () => {
      const active = playerRef.current;
      if (!active) return;
      pushHistory();
      let removed = 0;
      if (boneTargets.length > 0) {
        for (const target of boneTargets) if (removeBone(active, target)) removed++;
        if (removed > 0) { active.rebuildSkeleton(); setSelectedBone(null); setSelectedBones(new Set()); }
      } else {
        for (const target of slotTargets) if (removeSlot(active, target)) removed++;
        if (removed > 0) { active.rebuildSkeleton(); setSelectedSlot(null); setSelectedSlots(new Set()); }
      }
      if (removed > 0) {
        setModelVersion((value) => value + 1);
        refresh();
        flash(boneTargets.length > 1 || slotTargets.length > 1 ? `已删除 ${removed} 个对象` : `已删除 ${boneTargets[0] ?? slotTargets[0]}`);
      } else {
        setNotice('删除失败：对象不存在，或骨架至少要保留一根骨骼。');
      }
    };
    if (deleteConfirmation) {
      const what = boneTargets.length > 0 ? `骨骼 ${boneTargets.join('、')}` : `插槽 ${slotTargets.join('、')}`;
      setConfirmAsk({
        title: boneTargets.length > 0 ? '删除骨骼' : '删除插槽',
        message: `删除${what}？`,
        confirmLabel: '删除',
        tone: 'danger',
        onConfirm: run,
      });
      return;
    }
    run();
  }, [
    deleteConfirmation, flash, playerRef, pushHistory, refresh, requireArmatureMode,
    selectedBone, selectedBones, selectedSlot, selectedSlots,
    setConfirmAsk, setModelVersion, setNotice, setSelectedBone, setSelectedBones, setSelectedSlot, setSelectedSlots,
  ]);

  const selectAllBones = useCallback(() => {
    const current = playerRef.current;
    if (!current) return 0;
    const names = current.skeleton.bones.map((bone) => bone.name);
    if (names.length === 0) return 0;
    setSelectedBones(new Set(names));
    setSelectedBone(names[0]);
    setSelectedSlot(null);
    return names.length;
  }, [playerRef, setSelectedBone, setSelectedBones, setSelectedSlot]);

  const toggleBoneSelection = useCallback((name: string) => {
    const next = new Set(selectedBones);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setSelectedBones(next);
    setSelectedBone(next.has(name) ? name : (next.size > 0 ? [...next][0] : null));
  }, [selectedBones, setSelectedBone, setSelectedBones]);

  const toggleSlotSelection = useCallback((name: string) => {
    if (!stageFilterRef.current.imageSelectable) return;
    const next = new Set(selectedSlots);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setSelectedSlots(next);
    setSelectedSlot(next.has(name) ? name : (next.size > 0 ? [...next][0] : null));
  }, [selectedSlots, setSelectedSlot, setSelectedSlots, stageFilterRef]);

  const handleStageContextMenu = useCallback((info: { x: number; y: number; bone: string | null; slot: string | null }) => {
    if (!assertWritable('handleStageContextMenu')) return;
    if (!info.bone && !info.slot) {
      const hasSelection = Boolean(selectedBone || selectedBones.size > 0 || selectedSlot || selectedSlots.size > 0);
      if (hasSelection) {
        setStageMenu(null);
        setSelectedBone(null);
        setSelectedBones(new Set());
        setSelectedSlot(null);
        setSelectedSlots(new Set());
        return;
      }
      setStageMenu(info);
      return;
    }
    if (info.slot) {
      setSelectedBone(null);
      setSelectedBones(new Set());
      setSelectedSlot(info.slot);
      setSelectedSlots((current) => (current.has(info.slot!) ? current : new Set([info.slot!])));
      setStageMenu(info);
      return;
    }
    const name = info.bone as string;
    setSelectedBone(name);
    setSelectedBones((current) => (current.has(name) ? current : new Set([name])));
    setSelectedSlot(null);
    setSelectedSlots(new Set());
    setStageMenu(info);
  }, [selectedBone, selectedBones, selectedSlot, selectedSlots, setSelectedBone, setSelectedBones, setSelectedSlot, setSelectedSlots, setStageMenu]);

  const selectBonesInRect = useCallback((names: string[]) => {
    setSelectedBones(new Set(names));
    setSelectedBone(names[0] ?? null);
    setSelectedSlot(null);
    flash(names.length > 0 ? `框选 ${names.length} 根骨骼` : '已清空选择');
  }, [flash, setSelectedBone, setSelectedBones, setSelectedSlot]);

  const selectInRect = useCallback((result: { bones: string[]; slots: string[]; additive?: boolean }) => {
    const { bones, slots } = applyMarqueeSelection(
      selectedBones,
      selectedSlots,
      result.bones,
      result.slots,
      Boolean(result.additive),
    );
    setSelectedBones(new Set(bones));
    setSelectedBone(bones[0] ?? null);
    setSelectedSlots(new Set(slots));
    setSelectedSlot(bones.length > 0 ? null : (slots[0] ?? null));
    if (bones.length > 0 && slots.length > 0) {
      flash(`框选 ${bones.length} 根骨骼、${slots.length} 个插槽`);
    } else if (bones.length > 0) {
      flash(`框选 ${bones.length} 根骨骼`);
    } else if (slots.length > 0) {
      flash(`框选 ${slots.length} 个插槽`);
    } else {
      flash('已清空选择');
    }
  }, [flash, selectedBones, selectedSlots, setSelectedBone, setSelectedBones, setSelectedSlot, setSelectedSlots]);

  const toggleRowVisible = useCallback((name: string) => {
    const targets = selectedBones.has(name) && selectedBones.size > 1 ? [...selectedBones] : [name];
    const shouldHide = !hiddenBones.has(name);
    setHiddenBones((current) => {
      const next = new Set(current);
      for (const target of targets) {
        if (shouldHide) next.add(target);
        else next.delete(target);
      }
      return next;
    });
  }, [hiddenBones, selectedBones, setHiddenBones]);

  const toggleRowLock = useCallback((name: string) => {
    const targets = selectedBones.has(name) && selectedBones.size > 1 ? [...selectedBones] : [name];
    const shouldLock = !lockedBones.has(name);
    setLockedBones((current) => {
      const next = new Set(current);
      for (const target of targets) {
        if (shouldLock) next.add(target);
        else next.delete(target);
      }
      return next;
    });
  }, [lockedBones, selectedBones, setLockedBones]);

  const armatureFlag = useCallback((mode: 'all' | 'invert', applyFn: (flip: (prev: Set<string>) => Set<string>) => void) => {
    const current = playerRef.current;
    const names = [
      ...(current?.skeleton.bones.map((bone) => bone.name) ?? []),
      ...(current?.skeleton.slots.map((slot) => slot.name) ?? []),
    ];
    applyFn(mode === 'all'
      ? () => new Set<string>()
      : (prev: Set<string>) => new Set(names.filter((name) => !prev.has(name))));
  }, [playerRef]);

  const armatureVisible = useCallback((mode: 'all' | 'invert') => {
    armatureFlag(mode, (flip) => { setHiddenBones(flip); setHiddenSlots(flip); });
  }, [armatureFlag, setHiddenBones, setHiddenSlots]);

  const armatureSelectable = useCallback((mode: 'all' | 'invert') => {
    armatureFlag(mode, (flip) => { setLockedBones(flip); setLockedSlots(flip); });
  }, [armatureFlag, setLockedBones, setLockedSlots]);

  const applyPoseEdit = useCallback((bone: string, patch: Partial<BoneTransformValues>): boolean => {
    const current = playerRef.current;
    if (!current || (!current.setupPose && !current.animation) || current.skeleton.armature.spineSource?.format === 'skel') return false;
    if (ikRoleOf(current.skeleton.armature, bone)?.role === 'chain') return false;
    if (current.setupPose) return applyBoneTransform(bone, patch, false);
    const onKey = keyFrames(current, bone).some((ref) => Math.abs(ref.frame - current.position) < (current.nativeSpine ? 0.001 : 0.5));
    const base = effectiveTransform(current, bone, current.position);
    let ok: boolean;
    ok = onKey && applyBoneTransform(bone, patch, false);
    if (!ok && autoKeyRef.current) {
      ok = autoKeyEdit(current, bone, base, patch);
      if (ok) current.setPoseOverride(bone, null);
    } else if (!ok) {
      current.setPoseOverride(bone, {
        x: patch.x ?? base.x,
        y: patch.y ?? base.y,
        skX: patch.skX ?? base.skX,
        skY: patch.skY ?? base.skY,
        scX: patch.scX ?? base.scX,
        scY: patch.scY ?? base.scY,
      });
      ok = true;
    }
    if (ok && multiFrameRef.current) applyMultiFrameDelta(current, bone, base, patch, keySelectionRef.current);
    return ok;
  }, [applyBoneTransform, autoKeyRef, keySelectionRef, multiFrameRef, playerRef]);

  const commitTransform = useCallback((patch: Partial<BoneTransformValues>, withHistory = true) => {
    if (!assertWritable('commitTransform')) return;
    const current = playerRef.current;
    const bone = selectedBone;
    if (!current || !bone || (!current.setupPose && !current.animation) || current.playing) return;
    const before = withHistory && current.nativeSpine ? snapshotArmature(current) : undefined;
    if (!applyPoseEdit(bone, patch)) return;
    if (withHistory) pushHistory(before);
    current.applyPose();
    setModelVersion((value) => value + 1);
    refresh();
  }, [applyPoseEdit, playerRef, pushHistory, refresh, selectedBone, setModelVersion]);

  const beginStageDrag = useCallback((bone?: string) => {
    if (!assertWritable('beginStageDrag')) return;
    const current = playerRef.current;
    if (bone && current && !current.setupPose && editModeRef.current === 'animation'
      && !(current.nativeSpine && autoKeyRef.current)
      && !keyFrames(current, bone).some((ref) => Math.abs(ref.frame - current.position) < 0.5)) return;
    pushHistory();
  }, [autoKeyRef, editModeRef, playerRef, pushHistory]);

  const commitDrag = useCallback((bone: string, patch: Partial<BoneTransformValues>) => {
    if (!assertWritable('commitDrag')) return;
    const current = playerRef.current;
    if (!current || (!current.setupPose && !current.animation) || current.playing) return;
    if (!applyPoseEdit(bone, patch)) return;
    current.applyPose();
    setModelVersion((value) => value + 1);
    refresh();
  }, [applyPoseEdit, playerRef, refresh, setModelVersion]);

  const commitGroupDrag = useCallback((groupPatch: GroupTransformPatch) => {
    if (!assertWritable('commitGroupDrag')) return;
    const current = playerRef.current;
    if (!current || current.playing) return;
    let changed = false;
    if (current.animation) {
      for (const entry of groupPatch.bones) {
        if (applyPoseEdit(entry.name, entry.patch)) changed = true;
      }
    }
    if (editModeRef.current === 'armature') {
      for (const entry of groupPatch.slots) {
        if (setSlotDisplayTransform(current, entry.name, entry.patch)) changed = true;
      }
    }
    if (!changed) return;
    current.applyPose();
    setModelVersion((value) => value + 1);
    refresh();
  }, [applyPoseEdit, editModeRef, playerRef, refresh, setModelVersion]);

  const changeBoneLength = useCallback((value: number) => {
    if (!assertWritable('changeBoneLength')) return;
    const current = playerRef.current;
    if (!current || !selectedBone || current.playing) return;
    pushHistory();
    if (!setBoneLength(current.skeleton.armature, selectedBone, value)) {
      flash('长度无效：必须是非负数');
      return;
    }
    current.rebuildSkeleton();
    refresh();
  }, [flash, playerRef, pushHistory, refresh, selectedBone]);

  const addIk = useCallback((chain = 1) => {
    const current = playerRef.current;
    if (!current || !selectedBone) {
      flash('先选中一根骨骼，再添加 IK 约束');
      return;
    }
    if (!requireArmatureMode('在骨骼末端生成约束目标')) return;
    pushHistory();
    const made = addIkConstraintWithTarget(current.skeleton, selectedBone, chain);
    if ('error' in made) {
      flash('无法创建 IK 约束：' + made.error);
      return;
    }
    current.rebuildSkeleton();
    setModelVersion((value) => value + 1);
    refresh();
    flash(`已创建 IK 约束 ${made.name}：骨骼 ${selectedBone} → 目标 ${made.target}`);
  }, [flash, playerRef, pushHistory, refresh, requireArmatureMode, selectedBone, setModelVersion]);

  const patchIk = useCallback((
    patch: { weight?: number; bendPositive?: boolean }, withHistory = true,
  ) => {
    const current = playerRef.current;
    if (!current || !selectedBone) return;
    const constraint = ikRoleOf(current.skeleton.armature, selectedBone)?.constraint;
    if (!constraint) return;
    if (withHistory) pushHistory();
    if (editModeRef.current === 'animation' && current.animation) {
      const base = ikBindValues(constraint);
      const sampled = readIkKey(current.animation, constraint.name, current.position) ?? base;
      if (!setIkKeyframe(current.animation, constraint.name, current.position, { ...sampled, ...patch })) return;
    } else if (!setIkConstraint(current.skeleton.armature, constraint.name, patch)) {
      flash('IK 约束更新未通过校验');
      return;
    }
    setModelVersion((value) => value + 1);
    current.rebuildSkeleton();
    refresh();
  }, [editModeRef, flash, playerRef, pushHistory, refresh, selectedBone, setModelVersion]);

  const beginIk = useCallback(() => { pushHistory(); }, [pushHistory]);

  const toggleIkKey = useCallback(() => {
    const current = playerRef.current;
    if (!selectedBone || !requireAnimationMode('打 IK 关键帧')) return;
    if (!current?.animation || current.playing) return;
    const constraint = ikRoleOf(current.skeleton.armature, selectedBone)?.constraint;
    if (!constraint) return;
    pushHistory();
    const at = current.position;
    const base = ikBindValues(constraint);
    const changed = ikKeyAt(current.animation, constraint.name, at)
      ? removeIkKeyframe(current.animation, constraint.name, at)
      : setIkKeyframe(
        current.animation, constraint.name, at,
        readIkKey(current.animation, constraint.name, at) ?? base,
      );
    if (!changed) return;
    setModelVersion((value) => value + 1);
    refresh();
    flash(ikKeyAt(current.animation, constraint.name, at)
      ? `已打 IK 关键帧（${constraint.name}）`
      : `已删除 IK 关键帧（${constraint.name}）`);
  }, [flash, playerRef, pushHistory, refresh, requireAnimationMode, selectedBone, setModelVersion]);

  const pickIkTarget = useCallback((boneName: string) => {
    if (!assertWritable('pickIkTarget')) return;
    const current = playerRef.current;
    setIkTargetPick(false);
    if (!current || !selectedBone) return;
    const armature = current.skeleton.armature;
    const existing = ikRoleOf(armature, selectedBone)?.constraint ?? null;
    if (!existing) {
      if (!requireArmatureMode('设置约束目标')) return;
      const check = validateIkConstraint(armature, { bone: selectedBone, target: boneName, chain: 0 });
      if (!check.ok) { flash(`不能设为约束目标：${check.reason}`); return; }
      pushHistory();
      const name = addIkConstraint(armature, { bone: selectedBone, target: boneName, chain: 0 });
      if (!name) { flash('IK 约束创建未通过校验'); return; }
      current.rebuildSkeleton();
      setModelVersion((value) => value + 1);
      refresh();
      flash(`已创建 IK 约束 ${name}：骨骼 ${selectedBone} → 目标 ${boneName}`);
      return;
    }
    const check = validateIkConstraint(armature, {
      bone: existing.bone, target: boneName, chain: existing.chain ?? 0,
    }, existing.name);
    if (!check.ok) { flash(`不能设为约束目标：${check.reason}`); return; }
    pushHistory();
    if (!setIkConstraint(armature, existing.name, { target: boneName })) {
      flash('IK 约束更新未通过校验');
      return;
    }
    current.rebuildSkeleton();
    setModelVersion((value) => value + 1);
    refresh();
    flash(`已把 ${existing.name} 的目标设为 ${boneName}`);
  }, [flash, playerRef, pushHistory, refresh, requireArmatureMode, selectedBone, setIkTargetPick, setModelVersion]);

  const dropIk = useCallback((name: string) => {
    const current = playerRef.current;
    if (!current) return;
    pushHistory();
    if (!removeIkConstraint(current.skeleton.armature, name)) {
      flash('删除 IK 约束失败：' + name + ' 不存在');
      return;
    }
    current.rebuildSkeleton();
    setModelVersion((value) => value + 1);
    refresh();
    flash('已删除 IK 约束 ' + name);
  }, [flash, playerRef, pushHistory, refresh, setModelVersion]);

  const selectRelative = useCallback((kind: 'parent' | 'child' | 'brother') => {
    const next = relatedBone(playerRef.current, selectedBone, kind);
    if (next) {
      setSelectedBone(next);
      setSelectedSlot(null);
      return;
    }
    setNotice(kind === 'parent' ? '该骨骼没有父级' : kind === 'child' ? '该骨骼没有子级' : '该骨骼没有兄弟骨骼');
  }, [playerRef, selectedBone, setNotice, setSelectedBone, setSelectedSlot]);

  const invertBoneSelection = useCallback(() => {
    const current = playerRef.current;
    if (!current) return;
    const all = current.skeleton.bones.map((entry) => entry.name);
    const next = new Set(all.filter((name) => !selectedBones.has(name)));
    setSelectedBones(next);
    setSelectedBone(next.size > 0 ? [...next][0] : null);
    setSelectedSlot(null);
    flash(next.size > 0 ? `反选 ${next.size} 根骨骼` : '反选后没有骨骼被选中');
  }, [flash, playerRef, selectedBones, setSelectedBone, setSelectedBones, setSelectedSlot]);

  const moveSelection = useCallback((dx: number, dy: number) => {
    const current = playerRef.current;
    const bone = selectedBone;
    if (current && !bone && selectedSlot && !current.playing && editModeRef.current === 'armature' && slotPoseEditable(current, selectedSlot)) {
      if (!assertWritable('nudgeSlot')) return;
      const prev = readSlotDisplayTransform(current, selectedSlot);
      if (!prev) return;
      const m = slotParentWorld(current, selectedSlot);
      const det = m[0] * m[3] - m[1] * m[2] || 1;
      const lx = (m[3] * dx - m[2] * dy) / det;
      const ly = (-m[1] * dx + m[0] * dy) / det;
      const before = snapshotArmature(current);
      if (!setSlotDisplayTransform(current, selectedSlot, { x: prev.x + lx, y: prev.y + ly })) return;
      pushHistory(before);
      current.applyPose();
      setModelVersion((value) => value + 1);
      refresh();
      return;
    }
    if (!current || !bone || !current.animation || current.playing) return;
    const values = effectiveTransform(current, bone, current.position);
    const before = snapshotArmature(current);
    if (!applyPoseEdit(bone, { x: values.x + dx, y: values.y + dy })) return;
    pushHistory(before);
    current.applyPose();
    setModelVersion((value) => value + 1);
    refresh();
  }, [applyPoseEdit, editModeRef, playerRef, pushHistory, refresh, selectedBone, selectedSlot, setModelVersion]);

  const applyBonePattern = useCallback((name: string, mode: 'others' | 'irrelevant' | 'related', kind: 'hide' | 'lock') => {
    const current = playerRef.current;
    if (!current) return;
    const all = current.skeleton.armature.bone.map((entry) => entry.name);
    const related = new Set(relatedBoneNames(current.skeleton.armature, name));
    const target = mode === 'related'
      ? related
      : mode === 'others'
        ? new Set(all.filter((entry) => entry !== name))
        : new Set(all.filter((entry) => !related.has(entry)));
    if (kind === 'lock') { setLockedBones(target); return; }
    const slots = current.skeleton.slots;
    const slotTarget = mode === 'others'
      ? new Set(slots.map((entry) => entry.name))
      : new Set(slots.filter((entry) => {
        const parent = current.skeleton.bones[entry.parentBone]?.name;
        const inRelated = !!parent && related.has(parent);
        return mode === 'related' ? inRelated : !inRelated;
      }).map((entry) => entry.name));
    setHiddenBones(target);
    setHiddenSlots(slotTarget);
  }, [playerRef, setHiddenBones, setHiddenSlots, setLockedBones]);

  const copyTransform = useCallback(() => {
    const current = playerRef.current;
    if (!current || !selectedBone) return;
    transformClipboard.current = sampleTransform(current, selectedBone, current.position);
    flash(`已复制 ${selectedBone} 的变换（Ctrl+Shift+V 粘贴到其它骨骼）`);
  }, [flash, playerRef, selectedBone]);

  const pasteTransform = useCallback(() => {
    const current = playerRef.current;
    const values = transformClipboard.current;
    if (!current || !selectedBone || !values || !current.animation) return;
    pushHistory();
    applyBoneTransform(selectedBone, values);
    current.applyPose();
    setModelVersion((value) => value + 1);
    refresh();
  }, [applyBoneTransform, playerRef, pushHistory, refresh, selectedBone, setModelVersion]);

  const renameSelection = useCallback(() => {
    const current = playerRef.current;
    if (!current) return;
    if (selectedBone) { setRenameTarget({ kind: 'bone', name: selectedBone }); return; }
    if (selectedSlot) { setRenameTarget({ kind: 'slot', name: selectedSlot }); }
  }, [playerRef, selectedBone, selectedSlot, setRenameTarget]);

  const storeGroup = useCallback((index: number) => {
    setGroupMemory((memory) => {
      const next = memory.slice();
      next[index] = selectedBone;
      return next;
    });
    flash(`${selectedBone ?? '（空）'} → 组 ${index === 9 ? 0 : index + 1}`);
  }, [flash, selectedBone]);

  const recallGroup = useCallback((index: number) => {
    const name = groupMemory[index];
    if (!name) return;
    setSelectedBone(name);
    setSelectedSlot(null);
  }, [groupMemory, setSelectedBone, setSelectedSlot]);

  return {
    toggleStageFilterKey,
    selectSlot,
    selectBone,
    applySnapshot,
    undo,
    redo,
    commitRename,
    createBoneSelection,
    deleteSceneSelection,
    selectAllBones,
    toggleBoneSelection,
    toggleSlotSelection,
    handleStageContextMenu,
    selectBonesInRect,
    selectInRect,
    toggleRowVisible,
    toggleRowLock,
    armatureVisible,
    armatureSelectable,
    commitTransform,
    beginStageDrag,
    commitDrag,
    commitGroupDrag,
    changeBoneLength,
    addIk,
    patchIk,
    beginIk,
    toggleIkKey,
    pickIkTarget,
    dropIk,
    selectRelative,
    invertBoneSelection,
    moveSelection,
    applyBonePattern,
    copyTransform,
    pasteTransform,
    renameSelection,
    storeGroup,
    recallGroup,
  };
}
