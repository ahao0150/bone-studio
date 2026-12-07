import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { Player } from '../../core/player';
import type { GuideLine } from '../../core/project/settings';
import type { DbTextureAtlasData } from '../../core/types';
import { assertWritable } from '../../core/readonlyGuard';
import { addBoundingBoxSlot } from '../../core/bboxEdit';
import { addBone, cloneBone, removeBone } from '../../core/boneEdit';
import {
  copyBonesToClipboard,
  copyDisplayToClipboard,
  copySlotsToClipboard,
  pasteObjectClipboard,
  type ObjectClipboardPayload,
} from '../../core/objectClipboard';
import { convertMeshToImage } from '../../core/meshEdit';
import {
  addSlot, convertDisplayToArmature, readSlotColor, removeSlot,
  removeSlotDisplay, setSlotBlendMode, setSlotColor, setSlotDisplayIndex, slotData, swapDisplayImage,
} from '../../core/slotEdit';
import {
  attachClipboardRegions,
  describeClipboardPayload,
  mergeClipboardRegionsIntoAtlas,
  OBJECT_CLIPBOARD_EVENT,
  OBJECT_CLIPBOARD_STORAGE_KEY,
  readSharedObjectClipboard,
  writeSharedObjectClipboard,
} from './crossProjectClipboard';

export interface UseStageMenuActionsParams {
  player: Player | null;
  playerRef: MutableRefObject<Player | null>;
  activeDocId: string | null;
  atlasUrl: string | null;
  replaceActiveAtlasUrl: (nextUrl: string, nextTexture: DbTextureAtlasData) => void;
  editMode: 'armature' | 'animation';
  selectedBone: string | null;
  selectedSlot: string | null;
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
  setGuides: Dispatch<SetStateAction<GuideLine[]>>;
  selectAllBones: () => number;
  openAssetDialog: (target: 'stage' | 'library') => void;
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
  activeDocId,
  atlasUrl,
  replaceActiveAtlasUrl,
  editMode,
  selectedBone,
  selectedSlot,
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
  setGuides,
  selectAllBones,
  openAssetDialog,
  requireArmatureMode,
  runSlotEdit,
  autoOutlineSelection,
  pushHistory,
  refresh,
  flash,
  setNotice,
}: UseStageMenuActionsParams) {
  const slotPropertyClipboardRef = useRef<{ color: ReturnType<typeof readSlotColor>; blendMode: number | string | undefined } | null>(null);
  const [clipboardMeta, setClipboardMeta] = useState<{ kind: ObjectClipboardPayload['kind']; summary: string } | null>(() => {
    const existing = readSharedObjectClipboard();
    const summary = describeClipboardPayload(existing);
    return existing && summary ? { kind: existing.kind, summary } : null;
  });

  useEffect(() => {
    const sync = () => {
      const existing = readSharedObjectClipboard();
      const summary = describeClipboardPayload(existing);
      setClipboardMeta(existing && summary ? { kind: existing.kind, summary } : null);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === OBJECT_CLIPBOARD_STORAGE_KEY || event.key === null) sync();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(OBJECT_CLIPBOARD_EVENT, sync);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(OBJECT_CLIPBOARD_EVENT, sync);
    };
  }, []);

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

  const copyPayloadWithRegions = useCallback(async (payload: ObjectClipboardPayload, label: string) => {
    const current = playerRef.current;
    if (!current) return;
    let enriched = payload;
    try {
      enriched = await attachClipboardRegions(payload, current, atlasUrl);
    } catch {
      // 贴图裁剪失败时退回纯结构剪贴板，不中断复制
    }
    const { persisted } = writeSharedObjectClipboard(enriched);
    const regionCount = enriched.regions?.length ?? 0;
    const texNote = regionCount > 0 ? ` · ${regionCount} 张贴图` : '';
    const storeNote = persisted ? '（可跨项目粘贴）' : '（当前窗口有效，贴图超出本地存储配额）';
    flash(`${label}${texNote}${storeNote}`);
  }, [atlasUrl, flash, playerRef]);

  const pasteFromSharedClipboard = useCallback(async (target: {
    bone?: string | null;
    slot?: string | null;
    options?: { children?: boolean; keyFrames?: boolean };
  }) => {
    const current = playerRef.current;
    if (!current || !requireArmatureMode('粘贴对象') || !assertWritable('pasteObject')) return;
    const payload = readSharedObjectClipboard();
    if (!payload) {
      setNotice('剪贴板里还没有可粘贴的对象（先复制骨骼、插槽或显示对象）');
      return;
    }
    const sameProject = Boolean(activeDocId && payload.sourceProjectId === activeDocId);
    let merged: Awaited<ReturnType<typeof mergeClipboardRegionsIntoAtlas>> = null;
    try {
      if ((payload.regions?.length ?? 0) > 0) {
        merged = await mergeClipboardRegionsIntoAtlas({
          targetAtlas: current.atlas,
          targetAtlasUrl: atlasUrl,
          regions: payload.regions!,
          sameProject,
        });
      }
    } catch (error) {
      setNotice(`合并剪贴板贴图失败：${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    pushHistory();
    if (merged) {
      current.atlases[0] = merged.atlas;
      const nextUrl = URL.createObjectURL(merged.pngBlob);
      replaceActiveAtlasUrl(nextUrl, merged.json);
    }
    const result = pasteObjectClipboard(current, payload, {
      targetBone: target.bone,
      targetSlot: target.slot,
      children: target.options?.children,
      keyFrames: target.options?.keyFrames,
      regionRenameMap: merged?.renameMap,
      sameProject,
    });
    if (!result) {
      setNotice('粘贴失败：目标骨架或剪贴板数据不可用');
      return;
    }
    if (result.createdBones.length > 0) {
      setSelectedBone(result.createdBones[0]);
      setSelectedBones(new Set(result.createdBones));
      setSelectedSlot(null);
      setSelectedSlots(new Set());
    } else if (result.createdSlots.length > 0 || result.targetSlot) {
      const primarySlot = result.createdSlots[0] ?? result.targetSlot ?? null;
      setSelectedBone(null);
      setSelectedBones(new Set());
      setSelectedSlot(primarySlot);
      setSelectedSlots(new Set(result.createdSlots.length > 0 ? result.createdSlots : primarySlot ? [primarySlot] : []));
    }
    setModelVersion((value) => value + 1);
    refresh();
    const texNote = merged ? `（已合并 ${payload.regions?.length ?? 0} 张贴图）` : '';
    const armNote = result.mergedArmatures.length > 0 ? ` · 并入元件 ${result.mergedArmatures.join('、')}` : '';
    if (result.kind === 'bone') {
      flash(`已粘贴 ${result.createdBones.length} 根骨骼（${result.createdBones[0]}）${texNote}${armNote}`);
    } else if (result.kind === 'slot') {
      flash(`已粘贴 ${result.createdSlots.length} 个插槽（${result.createdSlots[0]}）${texNote}${armNote}`);
    } else {
      flash(`已粘贴显示对象到 ${result.targetSlot ?? '插槽'}${texNote}${armNote}`);
    }
  }, [
    activeDocId, atlasUrl, flash, playerRef, pushHistory, refresh, replaceActiveAtlasUrl,
    requireArmatureMode, setModelVersion, setNotice, setSelectedBone, setSelectedBones,
    setSelectedSlot, setSelectedSlots,
  ]);

  const onCopyBone = useCallback((name: string) => {
    const current = playerRef.current;
    const targets = selectedBones.has(name) && selectedBones.size > 1 ? [...selectedBones] : [name];
    const clip = copyBonesToClipboard(current, targets, activeDocId ?? 'local');
    if (!clip) { setNotice('复制失败：骨骼不存在'); return; }
    void copyPayloadWithRegions(
      clip,
      targets.length > 1
        ? `已复制 ${targets.length} 根骨骼（共 ${clip.bones?.length ?? 0} 根）`
        : `已复制骨骼 ${name}（含子树 ${clip.bones?.length ?? 0} 根）`,
    );
  }, [activeDocId, copyPayloadWithRegions, playerRef, selectedBones, setNotice]);

  const onPasteBone = useCallback((name: string) => {
    void pasteFromSharedClipboard({ bone: name });
  }, [pasteFromSharedClipboard]);

  const onSelectivePaste = useCallback((name: string) => {
    const clip = readSharedObjectClipboard();
    if (!clip || clip.kind !== 'bone') { setNotice('剪贴板里还没有骨骼（先「复制」骨骼）'); return; }
    setPasteDialog({ parent: name, children: true, keyFrames: true });
  }, [setNotice, setPasteDialog]);

  const onSelectivePasteRoot = useCallback(() => {
    const root = playerRef.current?.skeleton.armature.bone[0]?.name;
    if (!root) { setNotice('当前骨架没有根骨骼'); return; }
    onSelectivePaste(root);
  }, [onSelectivePaste, playerRef, setNotice]);

  const onConfirmPasteDialog = useCallback((dialog: { parent: string; children: boolean; keyFrames: boolean }) => {
    setPasteDialog(null);
    void pasteFromSharedClipboard({
      bone: dialog.parent,
      options: { children: dialog.children, keyFrames: dialog.keyFrames },
    });
  }, [pasteFromSharedClipboard, setPasteDialog]);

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
    const clip = copyDisplayToClipboard(current, slot, index, activeDocId ?? 'local');
    if (!clip) { setNotice('这个插槽没有显示对象'); return; }
    const label = clip.display?.path ?? clip.display?.name ?? slot;
    void copyPayloadWithRegions(clip, `已复制显示对象：${label}`);
  }, [activeDocId, copyPayloadWithRegions, playerRef, setNotice]);

  const onPasteDisplay = useCallback((slot: string) => {
    void pasteFromSharedClipboard({ slot });
  }, [pasteFromSharedClipboard]);

  const onCopySlot = useCallback((slot: string) => {
    const current = playerRef.current;
    if (!current) return;
    const targets = selectedSlots.has(slot) && selectedSlots.size > 1 ? [...selectedSlots] : [slot];
    const clip = copySlotsToClipboard(current, targets, activeDocId ?? 'local');
    if (!clip) { setNotice('复制失败：插槽不存在'); return; }
    void copyPayloadWithRegions(
      clip,
      targets.length > 1 ? `已复制 ${targets.length} 个插槽` : `已复制插槽：${slot}`,
    );
  }, [activeDocId, copyPayloadWithRegions, playerRef, selectedSlots, setNotice]);

  const onPasteSlot = useCallback((slot: string) => {
    void pasteFromSharedClipboard({ slot });
  }, [pasteFromSharedClipboard]);

  const onCopySelection = useCallback(() => {
    if (selectedBone) { onCopyBone(selectedBone); return; }
    if (selectedBones.size > 0) { onCopyBone([...selectedBones][0]); return; }
    if (selectedSlot) { onCopySlot(selectedSlot); return; }
    if (selectedSlots.size > 0) { onCopySlot([...selectedSlots][0]); return; }
    setNotice('先选中一根骨骼或一个插槽再复制');
  }, [onCopyBone, onCopySlot, selectedBone, selectedBones, selectedSlot, selectedSlots, setNotice]);

  const onPasteObject = useCallback(() => {
    void pasteFromSharedClipboard({ bone: selectedBone, slot: selectedSlot });
  }, [pasteFromSharedClipboard, selectedBone, selectedSlot]);

  const onSelectAllBlank = useCallback(() => {
    const count = selectAllBones();
    flash(count > 0 ? `已全选 ${count} 根骨骼` : '没有可选中的骨骼');
  }, [flash, selectAllBones]);

  const onImportImagesBlank = useCallback(() => {
    openAssetDialog('stage');
  }, [openAssetDialog]);

  const onClearGuidesBlank = useCallback(() => {
    setGuides([]);
    flash('已清除所有辅助线');
  }, [flash, setGuides]);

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
    clipboardMeta,
    onInsertBone,
    onInsertSlot,
    onInsertBBox,
    onDuplicateBone,
    onCopyBone,
    onPasteBone,
    onSelectivePaste,
    onSelectivePasteRoot,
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
    onCopySlot,
    onPasteSlot,
    onCopySelection,
    onPasteObject,
    onSelectAllBlank,
    onImportImagesBlank,
    onClearGuidesBlank,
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
