import { useCallback, useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { Player } from '../../core/player';
import type { SlotOrderMode } from '../../core/editing';
import { removeBone } from '../../core/boneEdit';
import { bindingOf, matchHotkey } from '../../core/hotkeys';
import { isSheetArmature } from '../../core/sheetEdit';
import type { KeySelectionEntry } from '../../core/keyEdit';
import type { TrackKeyRef } from '../../core/trackKeyEdit';
import type { StageFilter } from '../../core/stageFilter';
import type { ToolId } from '../chrome';
import type { ConfirmRequest } from '../ConfirmDialog';
import type { HelpTopic } from '../HelpDialog';
import { HOTKEY_TOOL_KEYS } from './appHelpers';

export const APP_SHORTCUTS_HELP = [
  '工程   Ctrl+N 新建 · Ctrl+O 打开 · Ctrl+S 保存 · Ctrl+Shift+S 另存为 · Ctrl+E 导出 · Ctrl+, 偏好设置',
  '舞台   Ctrl+Tab 装配/动画模式 · Ctrl+Z/Shift+Z/Y 撤销重做 · Ctrl+A 全选 · ESC 取消选择 · H 拖动舞台',
  '       Delete 删除 · 方向键移动（Shift 快 / Ctrl 细）· = / - 前后层级 · Ctrl+= / Ctrl+- 置顶置底',
  '       Ctrl+1..0 存组 · 1..0 选组 · P 设置父级 · B 选父级 · N 选子级 · M 选兄弟',
  '工具   Q 选择 · W 姿态 · E 创建骨骼 · R 权重 · Z 平移 · X 旋转 · C 缩放 · V 自由变换',
  '       B 网格编辑 · N 加点 · M 删点（网格模式）',
  '显示   Ctrl+B 显示骨骼 · Ctrl+I 显示图片 · Ctrl+; 辅助标尺',
  '时间轴 空格/Enter 播放 · Home 回到起点 · K 关键帧 · T/G 前后帧 · J 添加补间 · Y/H 上/下一关键帧',
  '其他   F2 重命名 · Ctrl+C/V 复制/粘贴对象 · Ctrl+Shift+C/V 复制/粘贴变换 · Alt+= / Alt+- 缩放舞台 · F 适应窗口 · ? 本帮助',
].join('\n');

export interface UseAppHotkeysParams {
  playerRef: MutableRefObject<Player | null>;
  showWelcome: boolean;
  editMode: 'armature' | 'animation';
  editModeRef: MutableRefObject<'armature' | 'animation'>;
  tool: ToolId;
  focusArea: 'stage' | 'timeline';
  hotkeys: Record<string, string>;
  deleteConfirmation: boolean;
  parentPick: boolean;
  selectedBone: string | null;
  selectedSlot: string | null;
  selectedTrack: string | null;
  meshEditMode: boolean;
  meshEditSlot: string | null;
  meshEditVertexCount: number;
  selectedMeshVertices: Set<number>;
  keySelection: KeySelectionEntry[];
  trackSelection: TrackKeyRef[];
  hasKeyClipboard: boolean;
  hasObjectClipboard: boolean;
  keyAtFrame: boolean;
  changeEditMode: (mode: 'armature' | 'animation') => void;
  selectTool: (id: ToolId) => void;
  setFitToken: Dispatch<SetStateAction<number>>;
  setScale: Dispatch<SetStateAction<number>>;
  setShowExport: Dispatch<SetStateAction<boolean>>;
  setShowSettings: Dispatch<SetStateAction<boolean>>;
  setShowGuides: Dispatch<SetStateAction<boolean>>;
  toggleStageFilterKey: (key: keyof StageFilter) => void;
  setSelectedMeshVertices: Dispatch<SetStateAction<Set<number>>>;
  setTlTab: Dispatch<SetStateAction<string>>;
  setParentPick: Dispatch<SetStateAction<boolean>>;
  setSelectedBone: Dispatch<SetStateAction<string | null>>;
  setSelectedSlot: Dispatch<SetStateAction<string | null>>;
  setHelpTopic: Dispatch<SetStateAction<HelpTopic | null>>;
  setNotice: Dispatch<SetStateAction<string | null>>;
  openFileDialog: () => void;
  saveProject: (asNew?: boolean) => void;
  saveProjectAs: () => void;
  openNewProject: () => void;
  deleteAnyKeys: () => void;
  copyAnyKeys: () => void;
  cutAnyKeys: () => void;
  pasteAnyKeys: () => void;
  onCopyObject: () => void;
  onPasteObject: () => void;
  undo: () => void;
  redo: () => void;
  copyTransform: () => void;
  pasteTransform: () => void;
  selectAllKeys: () => number;
  selectAllBones: () => number;
  changeSlotOrder: (mode: SlotOrderMode) => void;
  storeGroup: (index: number) => void;
  recallGroup: (index: number) => void;
  renameSelection: () => void;
  closeMeshEditor: () => void;
  togglePlay: () => void;
  seek: (frame: number) => void;
  stepFrames: (delta: number) => void;
  jumpKey: (dir: -1 | 1) => void;
  toggleKey: () => void;
  addTween: (stepped: boolean) => void;
  selectRelative: (kind: 'parent' | 'child' | 'brother') => void;
  moveSelection: (dx: number, dy: number) => void;
  deleteSelectedMeshVertices: () => void;
  deleteTrackKeyAt: (trackKey: string, frame: number) => void;
  deleteSlotSelection: () => void;
  pushHistory: (snapshotOverride?: string | null) => void;
  refresh: () => void;
  flash: (message: string, duration?: number) => void;
  setConfirmAsk: Dispatch<SetStateAction<ConfirmRequest | null>>;
}

export function useAppHotkeys(params: UseAppHotkeysParams) {
  const {
    playerRef,
    showWelcome,
    editMode,
    editModeRef,
    tool,
    focusArea,
    hotkeys,
    deleteConfirmation,
    parentPick,
    selectedBone,
    selectedSlot,
    selectedTrack,
    meshEditMode,
    meshEditSlot,
    meshEditVertexCount,
    selectedMeshVertices,
    keySelection,
    trackSelection,
    hasKeyClipboard,
    hasObjectClipboard,
    keyAtFrame,
    changeEditMode,
    selectTool,
    setFitToken,
    setScale,
    setShowExport,
    setShowSettings,
    setShowGuides,
    toggleStageFilterKey,
    setSelectedMeshVertices,
    setTlTab,
    setParentPick,
    setSelectedBone,
    setSelectedSlot,
    setHelpTopic,
    setNotice,
    openFileDialog,
    saveProject,
    saveProjectAs,
    openNewProject,
    deleteAnyKeys,
    copyAnyKeys,
    cutAnyKeys,
    pasteAnyKeys,
    onCopyObject,
    onPasteObject,
    undo,
    redo,
    copyTransform,
    pasteTransform,
    selectAllKeys,
    selectAllBones,
    changeSlotOrder,
    storeGroup,
    recallGroup,
    renameSelection,
    closeMeshEditor,
    togglePlay,
    seek,
    stepFrames,
    jumpKey,
    toggleKey,
    addTween,
    selectRelative,
    moveSelection,
    deleteSelectedMeshVertices,
    deleteTrackKeyAt,
    deleteSlotSelection,
    pushHistory,
    refresh,
    flash,
    setConfirmAsk,
  } = params;

  const bound = useCallback((id: string, keys: string) => bindingOf(id, hotkeys) === keys, [hotkeys]);

  const runHotkeyAction = useCallback((id: string, shift: boolean): boolean => {
    switch (id) {
      case 'tool.select':
      case 'tool.pose':
      case 'tool.bone':
      case 'tool.weight':
      case 'tool.move':
      case 'tool.rotate':
      case 'tool.scale':
      case 'tool.free':
        selectTool(id === 'tool.select' ? 'select'
          : id === 'tool.pose' ? 'pose'
          : id === 'tool.bone' ? 'bone'
          : id === 'tool.weight' ? 'weight'
          : id === 'tool.move' ? 'move'
          : id === 'tool.rotate' ? 'rotate'
          : id === 'tool.scale' ? 'scale'
          : 'free');
        return true;
      case 'view.fit': setFitToken((value) => value + 1); return true;
      case 'play.toggle': togglePlay(); return true;
      case 'frame.prev': stepFrames(-1); return true;
      case 'frame.next': stepFrames(1); return true;
      case 'key.prev': jumpKey(-1); return true;
      case 'key.toggle': toggleKey(); return true;
      case 'key.tween': addTween(shift); return true;
      case 'layer.forward': changeSlotOrder('forward'); return true;
      case 'layer.backward': changeSlotOrder('backward'); return true;
      default: return false;
    }
  }, [addTween, changeSlotOrder, jumpKey, selectTool, setFitToken, stepFrames, toggleKey, togglePlay]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('.dialog-backdrop') !== null) return;
      const target = event.target as HTMLElement | null;
      if (target && (['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName) || target.isContentEditable)) {
        if (event.key === 'Escape') target.blur();
        return;
      }
      if (target?.closest('.agent-dock')) return;
      // 焦点在按钮 / 链接等可激活控件上时，Enter / 空格应触发该控件本身，而不是开始播放
      if ((event.key === 'Enter' || event.key === ' ')
        && target?.closest('button, a[href], summary, [role="button"], [role="menuitem"], [role="tab"], [role="checkbox"], [role="switch"]')) {
        return;
      }
      const key = event.key.toLowerCase();
      const meta = event.ctrlKey || event.metaKey;
      const shift = event.shiftKey;
      const alt = event.altKey;

      if (meta && !shift && key === 'o') { event.preventDefault(); openFileDialog(); return; }
      if (meta && !shift && key === 'n') { event.preventDefault(); openNewProject(); return; }
      if (meta && !shift && key === ',') { event.preventDefault(); setShowSettings(true); return; }
      if (event.key === '?') { event.preventDefault(); setHelpTopic('shortcuts'); return; }
      if (showWelcome || !playerRef.current) return;

      if ((event.ctrlKey || event.metaKey) && event.key === 'Tab') {
        event.preventDefault();
        if (!isSheetArmature(playerRef.current?.skeleton.armature)) {
          changeEditMode(editMode === 'armature' ? 'animation' : 'armature');
        }
        return;
      }
      const timelineFocus = focusArea === 'timeline';
      const meshMode = meshEditMode || tool === 'mesh' || tool === 'meshAdd' || tool === 'meshDelete' || tool === 'meshEdge' || tool === 'meshOutline' || tool === 'weight';

      if (meta && !shift && key === 'e') { event.preventDefault(); setShowExport(true); return; }
      if (meta && !shift && key === 's') { event.preventDefault(); saveProject(); return; }
      if (meta && shift && key === 's') { event.preventDefault(); saveProjectAs(); return; }
      if (meta && !alt && !shift && key === ';') { event.preventDefault(); setShowGuides((value) => !value); return; }
      if (meta && alt && !shift && key === ';') { event.preventDefault(); setShowGuides(true); return; }
      if (!meta && !alt && !shift && event.key === 'Home') { event.preventDefault(); seek(0); return; }

      const anyKeySelected = keySelection.length > 0 || trackSelection.length > 0;
      if ((key === 'delete' || key === 'backspace') && anyKeySelected) {
        event.preventDefault();
        deleteAnyKeys();
        return;
      }
      if (meta && !shift && key === 'c' && anyKeySelected) {
        event.preventDefault();
        copyAnyKeys();
        return;
      }
      if (meta && !shift && key === 'c' && !timelineFocus && (selectedBone || selectedSlot)) {
        event.preventDefault();
        onCopyObject();
        return;
      }
      if (meta && !shift && key === 'x' && anyKeySelected) {
        event.preventDefault();
        cutAnyKeys();
        return;
      }
      if (meta && !shift && key === 'v') {
        if (timelineFocus && hasKeyClipboard) {
          event.preventDefault();
          pasteAnyKeys();
          return;
        }
        if (hasObjectClipboard) {
          event.preventDefault();
          onPasteObject();
          return;
        }
        if (hasKeyClipboard) {
          event.preventDefault();
          pasteAnyKeys();
          return;
        }
      }
      if (meta && key === 'z') { event.preventDefault(); if (shift) redo(); else undo(); return; }
      if (meta && !shift && key === 'y') { event.preventDefault(); redo(); return; }
      if (meta && !shift && key === 'b') { event.preventDefault(); toggleStageFilterKey('boneVisible'); return; }
      if (meta && !shift && key === 'i') { event.preventDefault(); toggleStageFilterKey('imageVisible'); return; }
      if (meta && shift && key === 'c') { event.preventDefault(); copyTransform(); return; }
      if (meta && shift && key === 'v') { event.preventDefault(); pasteTransform(); return; }
      if (meta && !shift && key === 'a') {
        event.preventDefault();
        if (meshEditMode && meshEditSlot && !timelineFocus) {
          const allVerts = new Set<number>();
          for (let i = 0; i < meshEditVertexCount; i++) allVerts.add(i);
          setSelectedMeshVertices(allVerts);
          flash(allVerts.size > 0 ? `已全选 ${allVerts.size} 个网格顶点` : '当前网格没有顶点');
          return;
        }
        if (timelineFocus) {
          const count = selectAllKeys();
          flash(count > 0 ? `已全选 ${count} 个关键帧` : '当前动画没有关键帧');
        } else {
          const count = selectAllBones();
          flash(count > 0 ? `已全选 ${count} 根骨骼` : '没有可选中的骨骼');
        }
        return;
      }
      if (meta && !shift && key === 'd') {
        event.preventDefault();
        setTlTab('timeline');
        setNotice('时间轴跟随选中骨骼过滤：选中时只显示这条时间线，取消选中（Esc / 点舞台空白）恢复全部。');
        return;
      }
      if (meta && (key === '=' || key === '+')) { event.preventDefault(); changeSlotOrder('front'); return; }
      if (meta && (key === '-' || key === '_')) { event.preventDefault(); changeSlotOrder('bottom'); return; }
      if (meta && /^[0-9]$/.test(key)) { event.preventDefault(); storeGroup(key === '0' ? 9 : Number(key) - 1); return; }
      if (alt && (key === '=' || key === '+')) { event.preventDefault(); setScale((value) => Math.min(24, value * 1.25)); return; }
      if (alt && (key === '-' || key === '_')) { event.preventDefault(); setScale((value) => Math.max(0.03, value / 1.25)); return; }
      if (event.key === 'F2') { event.preventDefault(); renameSelection(); return; }
      if (event.key === 'Escape') {
        if (parentPick) { setParentPick(false); return; }
        if (meshEditMode) {
          if (tool === 'meshOutline') selectTool('mesh');
          else if (selectedMeshVertices.size > 0) setSelectedMeshVertices(new Set());
          else closeMeshEditor();
          return;
        }
        setSelectedBone(null);
        setSelectedSlot(null);
        return;
      }

      if (!meta && !alt) {
        const hotkeyAction = matchHotkey(event, hotkeys);
        if (hotkeyAction && runHotkeyAction(hotkeyAction, shift)) { event.preventDefault(); return; }
      }

      if (event.key === ' ' && bound('play.toggle', 'space')) { event.preventDefault(); togglePlay(); return; }
      if (event.key === 'Enter') { event.preventDefault(); togglePlay(); return; }
      if (!meta && key === 'k' && bound('key.toggle', 'k')) { toggleKey(); return; }
      if (!meta && key === 'j' && bound('key.tween', 'j')) { addTween(shift); return; }
      if (!meta && key === 't' && bound('frame.prev', 't')) { event.preventDefault(); stepFrames(-1); return; }
      if (!meta && key === 'g' && bound('frame.next', 'g')) { event.preventDefault(); stepFrames(1); return; }
      if (!meta && key === 'y' && bound('key.prev', 'y')) { event.preventDefault(); jumpKey(-1); return; }
      if (!meta && key === 'h' && timelineFocus) { event.preventDefault(); jumpKey(1); return; }

      if (!meta && (key === '=' || key === '+') && bound('layer.forward', '=')) { event.preventDefault(); changeSlotOrder('forward'); return; }
      if (!meta && (key === '-' || key === '_') && bound('layer.backward', '-')) { event.preventDefault(); changeSlotOrder('backward'); return; }
      if (!meta && /^[0-9]$/.test(key)) { event.preventDefault(); recallGroup(key === '0' ? 9 : Number(key) - 1); return; }

      if (!meta && !meshMode && (key === 'b' || key === 'n' || key === 'm')) {
        event.preventDefault();
        selectRelative(key === 'b' ? 'parent' : key === 'n' ? 'child' : 'brother');
        return;
      }

      if (event.key.indexOf('Arrow') === 0) {
        event.preventDefault();
        const step = shift ? 10 : meta ? 0.1 : 1;
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
        moveSelection(dx, dy);
        return;
      }

      if (!meta && !alt) {
        const toolKey = HOTKEY_TOOL_KEYS[key];
        if (toolKey && bound(toolKey[0], key)) {
          selectTool(toolKey[1]);
          return;
        }
      }
      switch (key) {
        case 'b':
          selectTool('mesh');
          break;
        case 'n':
          selectTool('meshAdd');
          break;
        case 'm':
          selectTool('meshDelete');
          break;
        case 'h':
          selectTool('pan');
          break;
        case 'f': if (bound('view.fit', 'f')) setFitToken((value) => value + 1); break;
        case 'p':
          if (!selectedBone) { setNotice('先选中一根骨骼，再按 P 设置父级'); break; }
          setParentPick(true);
          setNotice(null);
          break;
        case 'delete':
        case 'backspace':
          if (meshEditMode && meshEditSlot) {
            if (selectedMeshVertices.size > 0) deleteSelectedMeshVertices();
            else flash('先在舞台点击或框选要删除的网格顶点');
            break;
          }
          if (selectedTrack) { deleteTrackKeyAt(selectedTrack, playerRef.current?.position ?? 0); break; }
          if (!selectedBone && selectedSlot) { deleteSlotSelection(); break; }
          if (selectedBone && keyAtFrame) toggleKey();
          else if (selectedBone && playerRef.current) {
            const targetBone = selectedBone;
            const runDelete = () => {
              const current = playerRef.current;
              if (!current) return;
              pushHistory();
              const removed = removeBone(current, targetBone);
              if (removed) {
                current.rebuildSkeleton();
                setSelectedBone(null);
                setSelectedSlot(null);
                flash(`删除骨骼 ${targetBone}（子级上移到其父级）`);
              } else {
                setNotice('删除失败：骨架至少要保留一根骨骼');
              }
              refresh();
            };
            if (deleteConfirmation) {
              setConfirmAsk({
                title: '删除骨骼',
                message: `删除骨骼「${targetBone}」？（子级会上移到它的父级）`,
                confirmLabel: '删除',
                tone: 'danger',
                onConfirm: runDelete,
              });
              break;
            }
            runDelete();
          } else {
            setNotice('没有可删除的骨骼（先选中一根骨骼）');
          }
          break;
        default: break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    addTween, bound, changeEditMode, changeSlotOrder, closeMeshEditor, copyAnyKeys, copyTransform,
    cutAnyKeys, deleteAnyKeys, deleteConfirmation, deleteSelectedMeshVertices, deleteSlotSelection,
    deleteTrackKeyAt, editMode, editModeRef, flash, focusArea, hasKeyClipboard, hasObjectClipboard, hotkeys, jumpKey,
    keyAtFrame, keySelection.length, meshEditMode, meshEditSlot, meshEditVertexCount, moveSelection,
    onCopyObject, onPasteObject, openFileDialog, openNewProject, parentPick, pasteAnyKeys, pasteTransform, playerRef, pushHistory,
    recallGroup, redo, refresh, renameSelection, runHotkeyAction, saveProject,
    saveProjectAs, seek, selectAllBones, selectAllKeys, selectRelative, selectTool, selectedBone,
    selectedMeshVertices.size, selectedSlot, selectedTrack, setConfirmAsk, setFitToken, setHelpTopic,
    setNotice, setParentPick, setScale, setSelectedBone, setSelectedMeshVertices, setSelectedSlot,
    setShowExport, setShowGuides, setShowSettings, setTlTab, showWelcome, stepFrames,
    storeGroup, toggleKey, togglePlay, toggleStageFilterKey, tool, trackSelection.length, undo,
  ]);
}
