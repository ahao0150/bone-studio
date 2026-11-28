import { useCallback, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { Player } from '../../core/player';
import { addBoundingBoxSlot } from '../../core/bboxEdit';
import { addBone, cloneBone, removeBone } from '../../core/boneEdit';
import { copyBoneSubtree, pasteBoneSubtree, type BoneClipboard } from '../../core/boneClipboard';
import { convertMeshToImage } from '../../core/meshEdit';
import {
  addSlot, appendSlotDisplay, convertDisplayToArmature, readSlotColor, removeSlot,
  removeSlotDisplay, setSlotBlendMode, setSlotColor, setSlotDisplayIndex, slotData, swapDisplayImage,
} from '../../core/slotEdit';

export interface UseStageMenuActionsParams {
  player: Player | null;
  playerRef: MutableRefObject<Player | null>;
  editMode: 'armature' | 'animation';
  selectedBones: Set<string>;
  selectedSlots: Set<string>;
  lockedBones: Set<string>;
  hiddenBones: Set<string>;
  setStageMenu: Dispatch<SetStateAction<{ x: number; y: number; bone: string | null; slot: string | null } | null>>;
  setSelectedBone: Dispatch<SetStateAction<string | null>>;
  setSelectedBones: Dispatch<SetStateAction<Set<string>>>;
  setSelectedSlot: Dispatch<SetStateAction<string | null>>;
  setSelectedSlots: Dispatch<SetStateAction<Set<string>>>;
  setPasteDialog: Dispatch<SetStateAction<{ parent: string; children: boolean; keyFrames: boolean } | null>>;
  setSwapTarget: Dispatch<SetStateAction<{ slot: string; index: number } | null>>;
  setSymbolPicker: Dispatch<SetStateAction<{ slot: string; index: number } | null>>;
  setParentPick: Dispatch<SetStateAction<boolean>>;
  setLockedBones: Dispatch<SetStateAction<Set<string>>>;
  setLockedSlots: Dispatch<SetStateAction<Set<string>>>;
  setHiddenSlots: Dispatch<SetStateAction<Set<string>>>;
  setHiddenBones: Dispatch<SetStateAction<Set<string>>>;
  setLibraryHighlight: Dispatch<SetStateAction<string | null>>;
  setLibraryNode: Dispatch<SetStateAction<string | null>>;
  setSceneHover: Dispatch<SetStateAction<{ kind: 'bone' | 'slot'; name: string } | null>>;
  setModelVersion: Dispatch<SetStateAction<number>>;
  requireArmatureMode: (what: string) => boolean;
  runSlotEdit: (edit: (current: Player) => boolean) => boolean;
  autoOutlineSelection: (density: number, opts?: { slot?: string }) => Promise<void>;
  pushHistory: (snapshotOverride?: string | null) => void;
  refresh: () => void;
  flash: (message: string, duration?: number) => void;
  setNotice: Dispatch<SetStateAction<string | null>>;
}

export function useStageMenuActions({
  player,
  playerRef,
  editMode,
  selectedBones,
  selectedSlots,
  lockedBones,
  hiddenBones,
  setStageMenu,
  setSelectedBone,
  setSelectedBones,
  setSelectedSlot,
  setSelectedSlots,
  setPasteDialog,
  setSwapTarget,
  setSymbolPicker,
  setParentPick,
  setLockedBones,
  setLockedSlots,
  setHiddenSlots,
  setHiddenBones,
  setLibraryHighlight,
  setLibraryNode,
  setSceneHover,
  setModelVersion,
  requireArmatureMode,
  runSlotEdit,
  autoOutlineSelection,
  pushHistory,
  refresh,
  flash,
  setNotice,
}: UseStageMenuActionsParams) {
  const slotPropertyClipboardRef = useRef<{ color: ReturnType<typeof readSlotColor>; blendMode: number | string | undefined } | null>(null);
  const displayClipboardRef = useRef<Parameters<typeof appendSlotDisplay>[2] | null>(null);
  const boneClipboardRef = useRef<BoneClipboard | null>(null);

  const onInsertBone = useCallback((name: string) => {
    const current = playerRef.current;
    if (!current || !requireArmatureMode('插入骨骼')) return;
    pushHistory();
    const created = addBone(current, { parent: name, name: `${name}_bone`, length: 30 });
    if (created) {
      current.rebuildSkeleton();
      setSelectedBone(created);
      setSelectedSlot(null);
      setModelVersion((value) => value + 1);
      refresh();
      flash(`已插入骨骼 ${created}（父级 ${name}）`);
    } else setNotice('插入骨骼失败');
  }, [flash, playerRef, pushHistory, refresh, requireArmatureMode, setModelVersion, setNotice, setSelectedBone, setSelectedSlot]);

  const onInsertSlot = useCallback((name: string) => {
    runSlotEdit((current) => addSlot(current, name, `${name}_slot`) !== null);
  }, [runSlotEdit]);

  const onInsertBBox = useCallback((name: string) => {
    runSlotEdit((current) => addBoundingBoxSlot(current, name, 'bbox') !== null);
  }, [runSlotEdit]);

  const onDuplicateBone = useCallback((name: string) => {
    const current = playerRef.current;
    if (!current || !requireArmatureMode('克隆骨骼')) return;
    pushHistory();
    const created = cloneBone(current, name);
    if (created) {
      current.rebuildSkeleton();
      setSelectedBone(created);
      setSelectedSlot(null);
      setModelVersion((value) => value + 1);
      refresh();
      flash(`已克隆骨骼 ${name} → ${created}`);
    } else setNotice('克隆失败：骨骼不存在');
  }, [flash, playerRef, pushHistory, refresh, requireArmatureMode, setModelVersion, setNotice, setSelectedBone, setSelectedSlot]);

  const onCopyBone = useCallback((name: string) => {
    const clip = copyBoneSubtree(playerRef.current, name);
    if (clip) {
      boneClipboardRef.current = clip;
      flash(`已复制骨骼 ${name}（含子树 ${clip.bones.length} 根）`);
    } else setNotice('复制失败：骨骼不存在');
  }, [flash, playerRef, setNotice]);

  const onPasteBone = useCallback((name: string) => {
    const current = playerRef.current;
    if (!current || !requireArmatureMode('粘贴骨骼')) return;
    const clip = boneClipboardRef.current;
    if (!clip) { setNotice('剪贴板里还没有骨骼（先「复制」）'); return; }
    pushHistory();
    const created = pasteBoneSubtree(current, name, clip);
    if (created) {
      current.rebuildSkeleton();
      setSelectedBone(created);
      setSelectedSlot(null);
      setModelVersion((value) => value + 1);
      refresh();
      flash(`已粘贴骨骼到 ${name} 下`);
    } else setNotice('粘贴失败');
  }, [flash, playerRef, pushHistory, refresh, requireArmatureMode, setModelVersion, setNotice, setSelectedBone, setSelectedSlot]);

  const onSelectivePaste = useCallback((name: string) => {
    if (!boneClipboardRef.current) { setNotice('剪贴板里还没有骨骼（先「复制」）'); return; }
    setPasteDialog({ parent: name, children: true, keyFrames: true });
  }, [setNotice, setPasteDialog]);

  const onConfirmPasteDialog = useCallback((dialog: { parent: string; children: boolean; keyFrames: boolean }) => {
    const current = playerRef.current;
    const clip = boneClipboardRef.current;
    const options = { children: dialog.children, keyFrames: dialog.keyFrames };
    setPasteDialog(null);
    if (!current || !clip || !requireArmatureMode('粘贴骨骼')) return;
    pushHistory();
    const created = pasteBoneSubtree(current, dialog.parent, clip, options);
    if (created) {
      current.rebuildSkeleton();
      setSelectedBone(created);
      setSelectedSlot(null);
      setModelVersion((value) => value + 1);
      refresh();
      flash(`已选择性粘贴到 ${dialog.parent} 下（子骨骼 ${options.children ? '开' : '关'} · 关键帧 ${options.keyFrames ? '开' : '关'}）`);
    } else setNotice('选择性粘贴失败');
  }, [flash, playerRef, pushHistory, refresh, requireArmatureMode, setModelVersion, setNotice, setPasteDialog, setSelectedBone, setSelectedSlot]);

  const onSetParent = useCallback((name: string) => {
    setSelectedBone(name);
    setParentPick(true);
  }, [setParentPick, setSelectedBone]);

  const onDeleteBone = useCallback((name: string) => {
    const current = playerRef.current;
    if (!current) return;
    const targets = selectedBones.has(name) && selectedBones.size > 1 ? [...selectedBones] : [name];
    pushHistory();
    let removed = 0;
    for (const target of targets) if (removeBone(current, target)) removed++;
    if (removed > 0) {
      current.rebuildSkeleton();
      setSelectedBone(null);
      setSelectedBones(new Set());
      setModelVersion((value) => value + 1);
      refresh();
      flash(targets.length > 1 ? `已删除 ${removed} 根骨骼` : `已删除骨骼 ${name}`);
    } else {
      setNotice('删除失败：骨骼不存在，或它是根骨骼');
    }
  }, [flash, playerRef, pushHistory, refresh, selectedBones, setModelVersion, setNotice, setSelectedBone, setSelectedBones]);

  const onToggleLockBone = useCallback((name: string) => {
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

  const onToggleHideBone = useCallback((name: string) => {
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

  const onShowAll = useCallback(() => {
    setLockedBones(new Set());
    setLockedSlots(new Set());
    setHiddenSlots(new Set());
    setHiddenBones(new Set());
  }, [setHiddenBones, setHiddenSlots, setLockedBones, setLockedSlots]);

  const onSelectChildSlots = useCallback((bone: string) => {
    const current = playerRef.current;
    if (!current) return;
    const index = current.skeleton.boneIndexByName.get(bone) ?? -1;
    const names = current.skeleton.slots.filter((slot) => slot.parentBone === index).map((slot) => slot.name);
    if (names.length === 0) { setNotice('这根骨骼上没有插槽'); return; }
    setSelectedSlots(new Set(names));
    setSelectedSlot(names[0]);
    setSelectedBone(null);
    flash(`已选中 ${names.length} 个插槽`);
  }, [flash, playerRef, setNotice, setSelectedBone, setSelectedSlot, setSelectedSlots]);

  const onDeleteSlot = useCallback((slot: string) => {
    const targets = selectedSlots.has(slot) && selectedSlots.size > 1 ? [...selectedSlots] : [slot];
    setSelectedSlot(slot);
    runSlotEdit((current) => {
      let ok = false;
      for (const name of targets) ok = removeSlot(current, name) || ok;
      return ok;
    });
    setSelectedSlots(new Set());
    if (targets.length > 1) flash(`已删除 ${targets.length} 个插槽`);
  }, [flash, runSlotEdit, selectedSlots, setSelectedSlot, setSelectedSlots]);

  const onCopySlotProperty = useCallback((slot: string) => {
    const current = playerRef.current;
    if (!current) return;
    slotPropertyClipboardRef.current = {
      color: readSlotColor(current, slot),
      blendMode: slotData(current.skeleton.armature, slot)?.blendMode,
    };
    flash(`已复制插槽属性：${slot}`);
  }, [flash, playerRef]);

  const onPasteSlotProperty = useCallback((slot: string) => {
    const clip = slotPropertyClipboardRef.current;
    if (!clip) { setNotice('剪贴板里还没有插槽属性（先「复制插槽属性」）'); return; }
    runSlotEdit((current) => {
      let ok = false;
      if (clip.color) ok = setSlotColor(current, slot, clip.color) || ok;
      if (clip.blendMode !== undefined) ok = setSlotBlendMode(current, slot, clip.blendMode) || ok;
      return ok;
    });
  }, [runSlotEdit, setNotice]);

  const onSwapImage = useCallback((slot: string) => {
    if (!requireArmatureMode('替换图片')) return;
    setStageMenu(null);
    const current = playerRef.current;
    if (!current) return;
    setSwapTarget({ slot, index: slotData(current.skeleton.armature, slot)?.displayIndex ?? 0 });
  }, [playerRef, requireArmatureMode, setStageMenu, setSwapTarget]);

  const onShowInLibrary = useCallback((slot: string) => {
    const current = playerRef.current;
    if (!current) return;
    const skinSlot = current.skeleton.currentSkin()?.slot.find((entry) => entry.name === slot);
    const index = slotData(current.skeleton.armature, slot)?.displayIndex ?? 0;
    const display = skinSlot?.display?.[index];
    const name = display?.path ?? display?.name ?? null;
    if (!name) { setNotice('这个插槽没有可显示的图片'); return; }
    setLibraryHighlight(name);
    setLibraryNode(`img:${current.skeleton.armature.name}:${name}`);
    setSceneHover(null);
    flash(editMode === 'armature'
      ? `在资源库中显示：${name}`
      : `在资源库中显示：${name}（资源窗口只在「骨架装配」显示）`);
  }, [editMode, flash, playerRef, setLibraryHighlight, setLibraryNode, setNotice, setSceneHover]);

  const onConvertToMesh = useCallback((slot: string) => {
    if (!requireArmatureMode('转换为网格')) return;
    setStageMenu(null);
    setSelectedSlot(slot);
    void autoOutlineSelection(3, { slot });
  }, [autoOutlineSelection, requireArmatureMode, setSelectedSlot, setStageMenu]);

  const onConvertToImage = useCallback((slot: string) => {
    setSelectedSlot(slot);
    runSlotEdit((current) => {
      const skinSlot = current.skeleton.currentSkin()?.slot.find((entry) => entry.name === slot);
      const index = slotData(current.skeleton.armature, slot)?.displayIndex ?? 0;
      const display = skinSlot?.display?.[index];
      if (!display) return false;
      const ok = convertMeshToImage(display);
      if (ok) flash(`已转换为图片：${slot}`);
      else flash('转换为图片：这个显示对象不是网格');
      return ok;
    });
  }, [flash, runSlotEdit, setSelectedSlot]);

  const onConvertToSymbol = useCallback((slot: string) => {
    const current = playerRef.current;
    if (!current) return;
    setSymbolPicker({ slot, index: slotData(current.skeleton.armature, slot)?.displayIndex ?? 0 });
  }, [playerRef, setSymbolPicker]);

  const onConvertSymbol = useCallback((picker: { slot: string; index: number }, name: string) => {
    const current = playerRef.current;
    if (!current) return;
    setSelectedSlot(picker.slot);
    runSlotEdit((target) => {
      const list = target.skeleton.currentSkin()?.slot.find((entry) => entry.name === picker.slot)?.display;
      const display = list?.[picker.index];
      if (!display) return false;
      const ok = convertDisplayToArmature(display, name);
      if (ok) flash(`已把 ${picker.slot} 转换为元件 ${name}`);
      return ok;
    });
  }, [flash, playerRef, runSlotEdit, setSelectedSlot]);

  const onCopyDisplay = useCallback((slot: string) => {
    const current = playerRef.current;
    if (!current) return;
    const index = slotData(current.skeleton.armature, slot)?.displayIndex ?? 0;
    const display = current.skeleton.currentSkin()?.slot.find((entry) => entry.name === slot)?.display?.[index];
    if (!display) { setNotice('这个插槽没有显示对象'); return; }
    displayClipboardRef.current = JSON.parse(JSON.stringify(display));
    flash(`已复制显示对象：${display.path ?? display.name ?? slot}`);
  }, [flash, playerRef, setNotice]);

  const onPasteDisplay = useCallback((slot: string) => {
    const clip = displayClipboardRef.current;
    if (!clip) { setNotice('剪贴板里还没有显示对象（先「复制显示对象」）'); return; }
    setSelectedSlot(slot);
    runSlotEdit((target) => appendSlotDisplay(target, slot, clip));
  }, [runSlotEdit, setNotice, setSelectedSlot]);

  const onSwitchDisplay = useCallback((slot: string) => {
    const current = playerRef.current;
    if (!current) return;
    const list = current.skeleton.currentSkin()?.slot.find((entry) => entry.name === slot)?.display ?? [];
    if (list.length < 2) { setNotice('这个插槽只有一个显示对象'); return; }
    const index = slotData(current.skeleton.armature, slot)?.displayIndex ?? 0;
    runSlotEdit((target) => setSlotDisplayIndex(target, slot, (index + 1) % list.length));
  }, [playerRef, runSlotEdit, setNotice]);

  const onDeleteDisplay = useCallback((slot: string) => {
    setSelectedSlot(slot);
    runSlotEdit((target) => removeSlotDisplay(target, slot));
  }, [runSlotEdit, setSelectedSlot]);

  const onSelectAllSlots = useCallback(() => {
    const current = playerRef.current;
    if (!current) return;
    const names = current.skeleton.slots.map((entry) => entry.name);
    if (names.length === 0) { setNotice('当前骨架没有插槽'); return; }
    setSelectedSlots(new Set(names));
    setSelectedSlot(names[0]);
    setSelectedBone(null);
    flash(`已选中全部 ${names.length} 个插槽`);
  }, [flash, playerRef, setNotice, setSelectedBone, setSelectedSlot, setSelectedSlots]);

  const onInvertSlotSelection = useCallback(() => {
    const current = playerRef.current;
    if (!current) return;
    const names = current.skeleton.slots.map((entry) => entry.name);
    const next = new Set(names.filter((name) => !selectedSlots.has(name)));
    setSelectedSlots(next);
    setSelectedSlot(next.size > 0 ? [...next][0] : null);
    setSelectedBone(null);
    flash(next.size > 0 ? `反选后选中 ${next.size} 个插槽` : '反选后没有插槽被选中');
  }, [flash, playerRef, selectedSlots, setSelectedBone, setSelectedSlot, setSelectedSlots]);

  const onPickSwapImage = useCallback((target: { slot: string; index: number }, name: string) => {
    if (!player) return;
    pushHistory();
    if (swapDisplayImage(player, target.slot, target.index, name)) {
      setModelVersion((value) => value + 1);
      refresh();
      flash(`替换图片 → ${name}`);
    } else {
      flash('替换图片：当前已经引用这张图片');
    }
    setSwapTarget(null);
  }, [flash, player, pushHistory, refresh, setModelVersion, setSwapTarget]);

  return {
    onInsertBone,
    onInsertSlot,
    onInsertBBox,
    onDuplicateBone,
    onCopyBone,
    onPasteBone,
    onSelectivePaste,
    onConfirmPasteDialog,
    onSetParent,
    onDeleteBone,
    onToggleLockBone,
    onToggleHideBone,
    onShowAll,
    onSelectChildSlots,
    onDeleteSlot,
    onCopySlotProperty,
    onPasteSlotProperty,
    onSwapImage,
    onShowInLibrary,
    onConvertToMesh,
    onConvertToImage,
    onConvertToSymbol,
    onConvertSymbol,
    onCopyDisplay,
    onPasteDisplay,
    onSwitchDisplay,
    onDeleteDisplay,
    onSelectAllSlots,
    onInvertSlotSelection,
    onPickSwapImage,
  };
}
