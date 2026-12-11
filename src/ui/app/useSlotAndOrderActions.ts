import { useCallback, useEffect, useMemo, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { Player } from '../../core/player';
import type { DbColorTransform } from '../../core/types';
import type { BoneTransformValues, SlotOrderMode } from '../../core/editing';
import { boneChannelKeyAt, keyFrames, readBoneTransform, reorderSlot } from '../../core/editing';
import { addBoundingBoxPointOnEdge, addBoundingBoxSlot, removeBoundingBoxPoint } from '../../core/bboxEdit';
import { ikRoleOf } from '../../core/ikEdit';
import { ikKeyAt, readIkKey } from '../../core/ikKeyEdit';
import { isSheetArmature } from '../../core/sheetEdit';
import { assertWritable } from '../../core/readonlyGuard';
import { apply, IDENTITY, invert, parseBoolean } from '../../core/runtime/math';
import { readSlotDisplayTransform, setSlotDisplayTransform, slotPoseEditable } from '../../core/slotPose';
import {
  addSlot, addSpineSlots, blendModeLabel, colorKeyAt, readSlotColor, removeSlot, removeSlotColorKeyframe,
  renameSlot, setSlotBlendMode, setSlotColor, setSlotColorKeyframe, setSlotDisplayIndex, setSlotDisplayKeyframe,
  slotColorAt, slotData,
} from '../../core/slotEdit';
import { vertexWeightByBone } from '../../core/weightPie';
import { findMeshForPlayer } from '../../core/meshEdit';
import {
  bindOrder, drawOrder, moveSlotOrder, namesToOrder, orderMarks, removeZOrderKeyframe,
  setBindOrder, setZOrderKeyframe, zOrderKeyed, zOrderKeyStatus,
} from '../../core/zorderEdit';
import type { ToolId } from '../chrome';
import type { ConfirmRequest } from '../ConfirmDialog';
import { STAGE_BACKGROUNDS } from './appHelpers';

export interface UseSlotAndOrderActionsParams {
  player: Player | null;
  playerRef: MutableRefObject<Player | null>;
  editMode: 'armature' | 'animation';
  editModeRef: MutableRefObject<'armature' | 'animation'>;
  position: number;
  modelVersion: number;
  keyMap: unknown;
  currentAnimation: string | null | undefined;
  selectedBone: string | null;
  selectedSlot: string | null;
  weightVertex: number | null;
  orderDraft: string[] | null;
  backgroundId: string;
  backgroundGridSize: number;
  deleteConfirmation: boolean;
  setOrderDraft: Dispatch<SetStateAction<string[] | null>>;
  setSelectedBone: Dispatch<SetStateAction<string | null>>;
  setSelectedBones: Dispatch<SetStateAction<Set<string>>>;
  setSelectedSlot: Dispatch<SetStateAction<string | null>>;
  setSelectedSlots: Dispatch<SetStateAction<Set<string>>>;
  setHiddenBones: Dispatch<SetStateAction<Set<string>>>;
  setHiddenSlots: Dispatch<SetStateAction<Set<string>>>;
  setLockedSlots: Dispatch<SetStateAction<Set<string>>>;
  setBboxMode: Dispatch<SetStateAction<'add' | 'delete' | null>>;
  setTool: Dispatch<SetStateAction<ToolId>>;
  setFocusArea: Dispatch<SetStateAction<'stage' | 'timeline'>>;
  setModelVersion: Dispatch<SetStateAction<number>>;
  setVersion: Dispatch<SetStateAction<number>>;
  requireArmatureMode: (what: string) => boolean;
  requireAnimationMode: (what: string) => boolean;
  runSlotEdit: (edit: (current: Player) => boolean) => boolean;
  addSheetImage: (armatureName: string, image: string) => void;
  pushHistory: (snapshotOverride?: string | null) => void;
  refresh: () => void;
  flash: (message: string, duration?: number) => void;
  setNotice: Dispatch<SetStateAction<string | null>>;
  setConfirmAsk: Dispatch<SetStateAction<ConfirmRequest | null>>;
}

export function useSlotAndOrderActions({
  player,
  playerRef,
  editMode,
  editModeRef,
  position,
  modelVersion,
  keyMap,
  currentAnimation,
  selectedBone,
  selectedSlot,
  weightVertex,
  orderDraft,
  backgroundId,
  backgroundGridSize,
  deleteConfirmation,
  setOrderDraft,
  setSelectedBone,
  setSelectedBones,
  setSelectedSlot,
  setSelectedSlots,
  setHiddenBones,
  setHiddenSlots,
  setLockedSlots,
  setBboxMode,
  setTool,
  setFocusArea,
  setModelVersion,
  setVersion,
  requireArmatureMode,
  requireAnimationMode,
  runSlotEdit,
  addSheetImage,
  pushHistory,
  refresh,
  flash,
  setNotice,
  setConfirmAsk,
}: UseSlotAndOrderActionsParams) {
  const renameSlotSelection = useCallback((next: string) => {
    const target = selectedSlot;
    if (!target) return;
    if (!runSlotEdit((current) => renameSlot(current, target, next))) {
      setNotice('重命名失败：名称为空、与既有槽位重名或对象不存在。');
      return;
    }
    setSelectedSlot(next.trim());
    flash(`槽位 ${target} → ${next.trim()}`);
  }, [flash, runSlotEdit, selectedSlot, setNotice, setSelectedSlot]);

  const changeSlotBlend = useCallback((mode: number) => {
    const target = selectedSlot;
    if (!target) return;
    if (!runSlotEdit((current) => setSlotBlendMode(current, target, mode))) return;
    flash(`槽位 ${target} 混合模式 → ${blendModeLabel(mode)}`);
  }, [flash, runSlotEdit, selectedSlot]);

  const changeSlotDisplay = useCallback((index: number) => {
    const target = selectedSlot;
    if (!target) return;
    if (!runSlotEdit((current) => current.nativeSpine && editModeRef.current === 'animation'
      ? setSlotDisplayKeyframe(current, target, current.position, index) : setSlotDisplayIndex(current, target, index))) return;
    flash(`槽位 ${target} 显示资源 → ${index < 0 ? '无' : index}`);
  }, [editModeRef, flash, runSlotEdit, selectedSlot]);

  const changeSlotColor = useCallback((color: Parameters<typeof setSlotColor>[2]) => {
    const target = selectedSlot;
    const current = playerRef.current;
    if (!target || !current) return;
    if (current.playing) current.playing = false;
    const ok = editModeRef.current === 'animation'
      ? setSlotColorKeyframe(current, target, current.position, color, true)
      : setSlotColor(current, target, color);
    if (!ok) return;
    current.applyPose();
    setModelVersion((value) => value + 1);
    refresh();
  }, [editModeRef, playerRef, refresh, selectedSlot, setModelVersion]);

  const beginSlotColor = useCallback(() => { pushHistory(); }, [pushHistory]);

  const colorPreviewRef = useRef<{
    slot: string;
    frame: number;
    mode: 'animation' | 'armature';
    keyed: boolean;
    color: DbColorTransform;
  } | null>(null);

  const beginColorPreview = useCallback(() => {
    const target = selectedSlot;
    const current = playerRef.current;
    if (!target || !current) return;
    const mode = editModeRef.current === 'animation' ? 'animation' : 'armature';
    const color = mode === 'animation'
      ? slotColorAt(current, target, current.position)
      : readSlotColor(current, target);
    if (!color) return;
    colorPreviewRef.current = {
      slot: target,
      frame: current.position,
      mode,
      keyed: mode === 'animation' && colorKeyAt(current, target, current.position),
      color: { ...color },
    };
  }, [editModeRef, playerRef, selectedSlot]);

  const cancelColorPreview = useCallback(() => {
    const baseline = colorPreviewRef.current;
    colorPreviewRef.current = null;
    const current = playerRef.current;
    if (!baseline || !current) return;
    if (baseline.mode === 'animation') {
      if (baseline.keyed) setSlotColorKeyframe(current, baseline.slot, baseline.frame, baseline.color, true);
      else if (colorKeyAt(current, baseline.slot, baseline.frame)) removeSlotColorKeyframe(current, baseline.slot, baseline.frame);
    } else {
      setSlotColor(current, baseline.slot, baseline.color);
    }
    current.applyPose();
    setModelVersion((value) => value + 1);
    refresh();
  }, [playerRef, refresh, setModelVersion]);

  const commitColorPreview = useCallback((changed: boolean) => {
    if (!colorPreviewRef.current) return;
    if (!changed) {
      cancelColorPreview();
      return;
    }
    colorPreviewRef.current = null;
    pushHistory();
  }, [cancelColorPreview, pushHistory]);

  const deleteSlotSelection = useCallback(() => {
    if (!assertWritable('deleteSlotSelection')) return;
    const target = selectedSlot;
    if (!target) { setNotice('没有可删除的槽位（先选中一个槽位）'); return; }
    const run = () => {
      if (!runSlotEdit((current) => removeSlot(current, target))) {
        setNotice('删除槽位失败：槽位不存在。');
        return;
      }
      setSelectedSlot(null);
      flash(`删除槽位 ${target}`);
    };
    if (deleteConfirmation) {
      setConfirmAsk({
        title: '删除插槽',
        message: `删除槽位「${target}」？`,
        confirmLabel: '删除',
        tone: 'danger',
        onConfirm: run,
      });
      return;
    }
    run();
  }, [deleteConfirmation, flash, runSlotEdit, selectedSlot, setConfirmAsk, setNotice, setSelectedSlot]);

  const createSlotSelection = useCallback(() => {
    const bone = selectedBone;
    if (!bone) { setNotice('先在场景树中选择一根骨骼，再创建插槽。'); return; }
    if (!requireArmatureMode('创建插槽')) return;
    let created: string | null = null;
    runSlotEdit((current) => { created = addSlot(current, bone, `${bone}_slot`); return created !== null; });
    if (created) {
      setSelectedBone(null);
      setSelectedSlot(created);
      flash(`创建槽位 ${created}（挂点 ${bone}）`);
    }
  }, [flash, requireArmatureMode, runSlotEdit, selectedBone, setNotice, setSelectedBone, setSelectedSlot]);

  const commitSlotDrag = useCallback((slot: string, patch: Partial<BoneTransformValues>) => {
    if (!assertWritable('commitSlotDrag')) return;
    const current = playerRef.current;
    if (!current || current.playing || editModeRef.current !== 'armature') return;
    if (!setSlotDisplayTransform(current, slot, patch)) return;
    current.applyPose();
    setModelVersion((value) => value + 1);
    refresh();
  }, [editModeRef, playerRef, refresh, setModelVersion]);

  const commitSlotPose = useCallback((patch: Partial<BoneTransformValues>) => {
    if (!assertWritable('commitSlotPose')) return;
    const current = playerRef.current;
    const slot = selectedSlot;
    if (!current || !slot || current.playing || editModeRef.current !== 'armature') return;
    if (!setSlotDisplayTransform(current, slot, patch)) return;
    pushHistory();
    current.applyPose();
    setModelVersion((value) => value + 1);
    refresh();
  }, [editModeRef, playerRef, pushHistory, refresh, selectedSlot, setModelVersion]);

  const createBoundingBoxSelection = useCallback(() => {
    const current = playerRef.current;
    if (!current) return;
    if (!requireArmatureMode('创建边界框')) return;
    let bone = selectedBone ?? '';
    if (!bone && selectedSlot) {
      const slot = current.skeleton.slots.find((entry) => entry.name === selectedSlot);
      bone = (slot ? current.skeleton.bones[slot.parentBone]?.name : '') ?? '';
    }
    if (!bone) { flash('创建边界框：先选中一根骨骼或一个插槽'); return; }
    let created: string | null = null;
    runSlotEdit((target) => { created = addBoundingBoxSlot(target, bone, 'bbox'); return created !== null; });
    if (created) {
      setSelectedSlot(created);
      setSelectedBone(null);
      flash(`创建边界框 ${created}（挂在 ${bone}）`);
    }
  }, [flash, playerRef, requireArmatureMode, runSlotEdit, selectedBone, selectedSlot, setSelectedBone, setSelectedSlot]);

  const redrawBoundingBox = useCallback(() => {
    if (!requireArmatureMode('重新画')) return;
    setTool('meshOutline');
    setFocusArea('stage');
    flash('边界框重新画：在舞台上依次点顶点，点回起点闭合');
  }, [flash, requireArmatureMode, setFocusArea, setTool]);

  const bboxPickMode = useCallback((mode: 'add' | 'delete' | null) => {
    setBboxMode(mode);
    if (mode) flash(mode === 'add' ? '添加点：点击一条边，会在中点插入' : '删除点：点击一个顶点');
  }, [flash, setBboxMode]);

  const onBBoxAddEdge = useCallback((a: number, b: number) => {
    if (!assertWritable('onBBoxAddEdge')) return;
    const current = playerRef.current;
    if (!current || !selectedSlot) return;
    let ok = false;
    runSlotEdit((target) => { ok = addBoundingBoxPointOnEdge(target.skeleton.armature, selectedSlot, a, b); return ok; });
    if (ok) flash('已在边的中点插入一个点');
  }, [flash, playerRef, runSlotEdit, selectedSlot]);

  const onBBoxDeletePoint = useCallback((index: number) => {
    if (!assertWritable('onBBoxDeletePoint')) return;
    const current = playerRef.current;
    if (!current || !selectedSlot) return;
    let ok = false;
    runSlotEdit((target) => { ok = removeBoundingBoxPoint(target.skeleton.armature, selectedSlot, index); return ok; });
    flash(ok ? '已删除该顶点' : '删除失败：至少保留 3 个顶点');
  }, [flash, playerRef, runSlotEdit, selectedSlot]);

  const dropRegionOnStage = useCallback((name: string, world: { x: number; y: number }) => {
    if (!assertWritable('dropRegionOnStage')) return;
    const current = playerRef.current;
    if (!current || !name) return;
    const armature = current.skeleton.armature;
    if (isSheetArmature(armature)) {
      addSheetImage(armature.name, name);
      return;
    }
    const rootBone = armature.bone[0];
    if (!rootBone) { flash('这个工程没有骨骼，无法新建插槽'); return; }
    const region = current.atlas?.byName.get(name);
    if (!region) { flash(`切片 ${name} 不在当前图集里`); return; }
    if (current.skeleton.armature.spineSource?.format === 'skel') { flash('请打开同版本 Spine JSON 后拖入图片'); return; }

    pushHistory();
    const bone = current.skeleton.bones.find((entry) => entry.name === rootBone.name);
    const toLocal = bone ? invert(bone.world) : IDENTITY;
    const [lx, ly] = apply(toLocal, world.x, world.y);
    const rotation = bone ? -Math.atan2(bone.world[1], bone.world[0]) * 180 / Math.PI : 0;
    const transform = { x: lx, y: ly, skX: rotation, skY: rotation };
    const slotName = current.nativeSpine ? addSpineSlots(current, rootBone.name, [{ name, region, transform }])[0] : addSlot(current, rootBone.name, name);
    if (!slotName) { flash('新建插槽失败'); return; }
    if (!current.nativeSpine) {
      const skinSlot = armature.skin?.[0]?.slot.find((entry) => entry.name === slotName);
      skinSlot?.display.push({ name, path: name, type: 'image', transform });
      const slot = slotData(armature, slotName);
      if (slot) slot.displayIndex = 0;
    }
    current.rebuildSkeleton();
    setSelectedSlot(slotName);
    setSelectedSlots(new Set([slotName]));
    setSelectedBone(null);
    setSelectedBones(new Set());
    setModelVersion((value) => value + 1);
    refresh();
    flash(`已把「${name}」加到 ${rootBone.name} 下的新插槽 ${slotName}`);
  }, [
    addSheetImage, flash, playerRef, pushHistory, refresh, setModelVersion,
    setSelectedBone, setSelectedBones, setSelectedSlot, setSelectedSlots,
  ]);

  const bindNames = useMemo(() => bindOrder(player), [player, modelVersion]);
  const effectiveOrder = useMemo(() => {
    if (orderDraft && orderDraft.length === bindNames.length && bindNames.every((name) => orderDraft.includes(name))) {
      return orderDraft;
    }
    return drawOrder(player);
  }, [orderDraft, bindNames, player, modelVersion, position, editMode]);
  const orderMarkMap = useMemo(
    () => orderMarks(bindNames, namesToOrder(bindNames, effectiveOrder)),
    [bindNames, effectiveOrder],
  );
  const orderPending = Boolean(orderDraft);
  const orderKeyed = useMemo(() => zOrderKeyed(player, position), [player, position, modelVersion]);
  const orderKeyState = zOrderKeyStatus(orderPending, orderKeyed);

  useEffect(() => {
    const current = playerRef.current;
    if (!current) return;
    current.zOrderOverride = orderDraft ? namesToOrder(bindNames, orderDraft) : null;
    setVersion((value) => value + 1);
  }, [orderDraft, bindNames, playerRef, setVersion]);

  const applyDrawOrder = useCallback((name: string, names: string[]) => {
    const current = playerRef.current;
    if (!current) return;
    if (editModeRef.current === 'armature') {
      pushHistory();
      if (!setBindOrder(current, names)) { setNotice('层级：改动没生效（槽位列表异常）'); return; }
      setModelVersion((value) => value + 1);
      refresh();
      flash(`层级：${name} 已改绑定顺序`);
      return;
    }
    setOrderDraft(names);
    flash(`层级：${name} 已改（还没落帧，点旗杆打层级关键帧）`);
  }, [editModeRef, flash, playerRef, pushHistory, refresh, setModelVersion, setNotice, setOrderDraft]);

  const moveDrawOrder = useCallback((name: string, delta: number) => {
    const current = playerRef.current;
    if (!current) return;
    const bind = bindOrder(current);
    const next = moveSlotOrder(bind, namesToOrder(bind, effectiveOrder), name, delta > 0 ? 'forward' : 'backward');
    if (!next) return;
    applyDrawOrder(name, next.map((index) => bind[index]));
  }, [applyDrawOrder, effectiveOrder, playerRef]);

  const toggleOrderKey = useCallback(() => {
    const current = playerRef.current;
    if (!current) return;
    if (!requireAnimationMode('层级关键帧')) return;
    const keyed = zOrderKeyed(current, current.position);
    pushHistory();
    if (!orderPending && keyed) {
      if (!removeZOrderKeyframe(current, current.position)) { setNotice('层级：这一帧没有关键帧'); return; }
      flash('已删除层级关键帧');
    } else {
      const bind = bindOrder(current);
      if (!setZOrderKeyframe(current, namesToOrder(bind, effectiveOrder))) {
        setNotice('层级：打关键帧失败（没有可以写的顺序）');
        return;
      }
      flash('已打层级关键帧');
    }
    setOrderDraft(null);
    setModelVersion((value) => value + 1);
    refresh();
  }, [effectiveOrder, flash, orderPending, playerRef, pushHistory, refresh, requireAnimationMode, setModelVersion, setNotice, setOrderDraft]);

  const reorderFromMenu = useCallback((slot: string, mode: SlotOrderMode) => {
    if (!assertWritable('reorderSlot')) return;
    const current = playerRef.current;
    if (!current) return;
    const changed = runSlotEdit((p) => reorderSlot(p, slot, mode));
    setSelectedSlot(slot);
    if (!changed) { flash(mode === 'front' || mode === 'forward' ? '已经在最上层' : '已经在最下层'); return; }
    const keyed = (current.animation?.zOrder?.frame?.length ?? 0) > 0 && editModeRef.current === 'animation';
    flash(keyed ? '已调整绑定层级；当前动画有层级关键帧，关键帧处仍按关键帧顺序显示' : '已调整层级');
  }, [editModeRef, flash, playerRef, runSlotEdit, setSelectedSlot]);

  const changeSlotOrder = useCallback((mode: SlotOrderMode) => {
    const current = playerRef.current;
    if (!current) return;
    const slot = selectedSlot ?? current.skeleton.slots[0]?.name ?? null;
    if (!slot) return;
    pushHistory();
    if (reorderSlot(current, slot, mode)) {
      setSelectedSlot(slot);
      setSelectedBone(null);
      setModelVersion((value) => value + 1);
      refresh();
    }
  }, [playerRef, pushHistory, refresh, selectedSlot, setModelVersion, setSelectedBone, setSelectedSlot]);

  const toggleImages = useCallback(() => {
    const current = playerRef.current;
    if (!current) return;
    setHiddenSlots((hidden) => (hidden.size > 0
      ? new Set<string>()
      : new Set(current.skeleton.slots.map((slot) => slot.name))));
  }, [playerRef, setHiddenSlots]);

  const applySlotPattern = useCallback((slotName: string, kind: 'hide' | 'lock') => {
    const current = playerRef.current;
    if (!current) return;
    const rest = new Set(current.skeleton.slots.map((entry) => entry.name).filter((entry) => entry !== slotName));
    if (kind === 'lock') { setLockedSlots(rest); return; }
    setHiddenSlots(rest);
    setHiddenBones(new Set(current.skeleton.bones.map((entry) => entry.name)));
  }, [playerRef, setHiddenBones, setHiddenSlots, setLockedSlots]);

  const values = useMemo(() => readBoneTransform(player, selectedBone), [player, currentAnimation, selectedBone, position, modelVersion, keyMap]);
  const slotPose = useMemo(() => (
    editMode === 'armature' && selectedSlot && slotPoseEditable(player, selectedSlot)
      ? readSlotDisplayTransform(player, selectedSlot)
      : null
  ), [editMode, player, selectedSlot, modelVersion]);
  const weightShares = useMemo(() => (
    player && selectedSlot && weightVertex != null
      ? vertexWeightByBone(player.skeleton.armature, selectedSlot, weightVertex, findMeshForPlayer(player, selectedSlot))
      : null
  ), [player, selectedSlot, weightVertex, modelVersion, currentAnimation, position]);
  const selectedKeys = useMemo(() => keyFrames(player, selectedBone ?? ''), [player, currentAnimation, selectedBone, modelVersion, keyMap]);
  const keyAtFrame = selectedKeys.some((ref) => Math.abs(ref.frame - position) < 0.5);
  const ikEntry = useMemo(() => (
    player && selectedBone ? ikRoleOf(player.skeleton.armature, selectedBone) : null
  ), [player, selectedBone, modelVersion]);
  const ikChainLocked = ikEntry?.role === 'chain';
  const channelKeyed = useMemo(() => {
    if (!player || !selectedBone) return null;
    return {
      translate: boneChannelKeyAt(player, selectedBone, 'translate', position),
      rotate: boneChannelKeyAt(player, selectedBone, 'rotate', position),
      scale: boneChannelKeyAt(player, selectedBone, 'scale', position),
    };
  }, [player, currentAnimation, selectedBone, position, modelVersion]);
  const ikKeyed = useMemo(() => {
    if (!player || !ikEntry) return false;
    return ikKeyAt(player.animation, ikEntry.constraint.name, position);
  }, [player, currentAnimation, ikEntry, position, modelVersion]);
  const ikView = useMemo(() => {
    if (!player || !ikEntry) return null;
    const { constraint, role } = ikEntry;
    const sampled = editMode === 'animation' ? readIkKey(player.animation, constraint.name, position) : null;
    return {
      name: constraint.name,
      target: constraint.target,
      chain: constraint.chain,
      role,
      weight: sampled?.weight ?? constraint.weight ?? 1,
      bendPositive: sampled ? sampled.bendPositive : parseBoolean(constraint.bendPositive, true),
    };
  }, [player, currentAnimation, ikEntry, position, modelVersion, editMode]);
  const boneCount = player?.skeleton.bones.length ?? 0;
  const docName = player ? `${player.skeleton.armature.name || 'armature'} · ${currentAnimation || 'static'}` : '未命名文档';

  const stageBackground = useMemo(() => {
    const withGrid = (css: string) => css.replace(/100px/g, `${backgroundGridSize}px`);
    if (backgroundId !== 'doc') {
      return withGrid(STAGE_BACKGROUNDS.find((entry) => entry.id === backgroundId)?.css ?? STAGE_BACKGROUNDS[0].css);
    }
    const canvas = (player?.skeleton.armature as { canvas?: { hasBackground?: boolean; color?: number } } | undefined)?.canvas;
    const color = typeof canvas?.color === 'number' && canvas.color >= 0 ? canvas.color : 0x808080;
    return `#${(color & 0xffffff).toString(16).padStart(6, '0')}`;
  }, [backgroundId, player, backgroundGridSize]);

  return {
    renameSlotSelection,
    changeSlotBlend,
    changeSlotDisplay,
    changeSlotColor,
    beginSlotColor,
    beginColorPreview,
    cancelColorPreview,
    commitColorPreview,
    deleteSlotSelection,
    createSlotSelection,
    commitSlotDrag,
    commitSlotPose,
    createBoundingBoxSelection,
    redrawBoundingBox,
    bboxPickMode,
    onBBoxAddEdge,
    onBBoxDeletePoint,
    dropRegionOnStage,
    bindNames,
    effectiveOrder,
    orderMarkMap,
    orderPending,
    orderKeyed,
    orderKeyState,
    applyDrawOrder,
    moveDrawOrder,
    toggleOrderKey,
    reorderFromMenu,
    changeSlotOrder,
    toggleImages,
    applySlotPattern,
    values,
    slotPose,
    weightShares,
    selectedKeys,
    keyAtFrame,
    ikEntry,
    ikChainLocked,
    channelKeyed,
    ikKeyed,
    ikView,
    boneCount,
    docName,
    stageBackground,
  };
}
