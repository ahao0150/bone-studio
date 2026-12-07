import { useCallback, useEffect, useMemo, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { Player } from '../../core/player';
import { TOOLS, type ToolId } from '../chrome';
import {
  buildToolLocks, findDefaultMeshSlot, resolveFallbackTool, toolLockReason,
  type ToolAvailabilityContext,
} from './toolPolicy';

export interface UseToolSelectionParams {
  player: Player | null;
  playerRef: MutableRefObject<Player | null>;
  editMode: 'armature' | 'animation';
  editModeRef: MutableRefObject<'armature' | 'animation'>;
  readonlyMode: boolean;
  hasMesh: boolean;
  meshEditMode: boolean;
  selectedBone: string | null;
  selectedSlot: string | null;
  setTool: Dispatch<SetStateAction<ToolId>>;
  setFfdMode: Dispatch<SetStateAction<boolean>>;
  setSelectedBone: Dispatch<SetStateAction<string | null>>;
  setSelectedBones: Dispatch<SetStateAction<Set<string>>>;
  setSelectedSlot: Dispatch<SetStateAction<string | null>>;
  setSelectedSlots: Dispatch<SetStateAction<Set<string>>>;
  openMeshEditor: (slotOverride?: string) => void;
  flash: (message: string, duration?: number) => void;
}

/** 统一管理左侧工具栏锁定表、模式/上下文自动回退与工具切换逻辑。 */
export function useToolSelection(params: UseToolSelectionParams) {
  const {
    player, playerRef, editMode, editModeRef, readonlyMode, hasMesh, meshEditMode,
    selectedBone, selectedSlot, setTool, setFfdMode,
    setSelectedBone, setSelectedBones, setSelectedSlot, setSelectedSlots,
    openMeshEditor, flash,
  } = params;

  const toolCtx: ToolAvailabilityContext = useMemo(() => ({
    editMode,
    playing: Boolean(player?.playing),
    readonlyMode,
    hasMesh,
    meshEditMode,
  }), [editMode, player?.playing, readonlyMode, hasMesh, meshEditMode]);

  const toolCtxRef = useRef(toolCtx);
  toolCtxRef.current = toolCtx;

  const toolLocks = useMemo(() => buildToolLocks(toolCtx), [toolCtx]);

  useEffect(() => {
    setTool((current) => resolveFallbackTool(current, {
      editMode,
      playing: false,
      readonlyMode,
      hasMesh,
      meshEditMode,
    }));
  }, [editMode, readonlyMode, hasMesh, meshEditMode, setTool]);

  const selectTool = useCallback((id: ToolId) => {
    const reason = toolLockReason(id, toolCtxRef.current);
    if (reason) {
      const def = TOOLS.find((entry) => entry.id === id);
      flash(`${def?.name ?? id}：${reason}`);
      return;
    }
    if (id === 'mesh') {
      if (editModeRef.current === 'animation') {
        setFfdMode(true);
        setTool('mesh');
        return;
      }
      if (meshEditMode) {
        setTool('mesh');
        return;
      }
      const target = findDefaultMeshSlot(playerRef.current, selectedSlot, selectedBone);
      if (!target) {
        flash('当前骨架没有网格（先将图片转为网格）');
        return;
      }
      if (target !== selectedSlot) {
        setSelectedBone(null);
        setSelectedBones(new Set());
        setSelectedSlot(target);
        setSelectedSlots(new Set([target]));
      }
      openMeshEditor(target);
      return;
    }
    if (id === 'weight') {
      const target = findDefaultMeshSlot(playerRef.current, selectedSlot, selectedBone, true);
      if (target && target !== selectedSlot) {
        setSelectedBone(null);
        setSelectedBones(new Set());
        setSelectedSlot(target);
        setSelectedSlots(new Set([target]));
      }
      setTool('weight');
      return;
    }
    setTool(id);
  }, [
    editModeRef, flash, meshEditMode, openMeshEditor, playerRef,
    selectedBone, selectedSlot, setFfdMode,
    setSelectedBone, setSelectedBones, setSelectedSlot, setSelectedSlots, setTool,
  ]);

  return { toolLocks, selectTool };
}
