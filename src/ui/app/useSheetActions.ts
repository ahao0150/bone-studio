import { useCallback, useMemo, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { Player } from '../../core/player';
import type { DbArmatureData } from '../../core/types';
import { assertWritable } from '../../core/readonlyGuard';
import { IDENTITY } from '../../core/runtime/math';
import {
  appendSheetFrame, applyFrameToAll, flipFrame, frameAnchorWorld, isSheetArmature, pivotFromUi,
  readFrameValues, readSheetFrames, removeFrame, setFrameAnchorWorld, setFramePivot,
  setFramePosition, setFrameRate, setLoop as applySheetLoop, setPlayTimes, sortFramesByName,
} from '../../core/sheetEdit';

export interface UseSheetActionsParams {
  player: Player | null;
  playerRef: MutableRefObject<Player | null>;
  currentAnimation: string | null | undefined;
  position: number;
  modelVersion: number;
  pushHistory: (snapshotOverride?: string | null) => void;
  refresh: () => void;
  setModelVersion: Dispatch<SetStateAction<number>>;
  setLibraryHighlight: Dispatch<SetStateAction<string | null>>;
}

export function useSheetActions({
  player,
  playerRef,
  currentAnimation,
  position,
  modelVersion,
  pushHistory,
  refresh,
  setModelVersion,
  setLibraryHighlight,
}: UseSheetActionsParams) {
  const sheetFrames = useMemo(
    () => readSheetFrames(player?.skeleton.armature ?? null, currentAnimation ?? undefined),
    [player, currentAnimation, modelVersion],
  );

  const editSheet = useCallback((run: (armature: DbArmatureData) => boolean) => {
    const current = playerRef.current;
    if (!current) return;
    pushHistory();
    if (!run(current.skeleton.armature)) return;
    current.rebuildSkeleton();
    setModelVersion((value) => value + 1);
    refresh();
  }, [playerRef, pushHistory, refresh, setModelVersion]);

  const sortSheetFrames = useCallback((asc: boolean) => {
    if (!assertWritable('sortSheetFrames')) return;
    const slot = sheetFrames?.slot;
    if (!slot) return;
    editSheet((armature) => sortFramesByName(armature, slot, asc));
  }, [editSheet, sheetFrames]);

  const removeSheetFrame = useCallback((index: number) => {
    if (!assertWritable('removeSheetFrame')) return;
    const slot = sheetFrames?.slot;
    if (!slot) return;
    editSheet((armature) => removeFrame(armature, slot, index));
  }, [editSheet, sheetFrames]);

  const setSheetFrameRate = useCallback((value: number) => {
    if (!assertWritable('setSheetFrameRate')) return;
    editSheet((armature) => setFrameRate(armature, value));
  }, [editSheet]);

  const setSheetLoop = useCallback((loop: boolean) => {
    editSheet((armature) => applySheetLoop(armature.animation?.[0] ?? null, loop));
  }, [editSheet]);

  const setSheetPlayTimes = useCallback((times: number) => {
    if (!assertWritable('setSheetPlayTimes')) return;
    editSheet((armature) => setPlayTimes(armature.animation?.[0] ?? null, times));
  }, [editSheet]);

  const sheetIndex = useCallback(() => {
    const total = sheetFrames?.frames.length ?? 0;
    if (total === 0) return 0;
    return Math.max(0, Math.min(total - 1, Math.round(playerRef.current?.position ?? 0)));
  }, [playerRef, sheetFrames]);

  const patchSheetFrame = useCallback((patch: { x?: number; y?: number; pivotX?: number; pivotY?: number }, applyAll = false) => {
    if (!assertWritable('patchSheetFrame')) return;
    if (!sheetFrames) return;
    const index = sheetIndex();
    editSheet((armature) => {
      const current = readSheetFrames(armature, currentAnimation ?? undefined);
      const frame = current?.frames[index];
      if (!frame) return false;
      let changed = false;
      if (patch.x !== undefined) changed = setFramePosition(frame, 'x', patch.x) || changed;
      if (patch.y !== undefined) changed = setFramePosition(frame, 'y', patch.y) || changed;
      if (patch.pivotX !== undefined || patch.pivotY !== undefined) {
        const values = readFrameValues(frame);
        changed = setFramePivot(frame, patch.pivotX ?? values.pivotX, patch.pivotY ?? values.pivotY) || changed;
      }
      if (applyAll && current) {
        const which = patch.pivotX !== undefined || patch.pivotY !== undefined ? 'pivot' : 'transform';
        changed = applyFrameToAll(current.frames, index, which) > 0 || changed;
      }
      return changed;
    });
  }, [currentAnimation, editSheet, sheetFrames, sheetIndex]);

  const flipSheetFrame = useCallback((axis: 'x' | 'y', applyAll: boolean) => {
    if (!assertWritable('flipSheetFrame')) return;
    if (!sheetFrames) return;
    const index = sheetIndex();
    editSheet((armature) => {
      const current = readSheetFrames(armature, currentAnimation ?? undefined);
      const frame = current?.frames[index];
      if (!current || !frame) return false;
      if (applyAll) {
        for (const item of current.frames) flipFrame(item, axis);
        return true;
      }
      return flipFrame(frame, axis);
    });
  }, [currentAnimation, editSheet, sheetFrames, sheetIndex]);

  const applySheetFrameToAll = useCallback(() => {
    if (!assertWritable('applySheetFrameToAll')) return;
    if (!sheetFrames) return;
    const index = sheetIndex();
    editSheet((armature) => {
      const current = readSheetFrames(armature, currentAnimation ?? undefined);
      if (!current) return false;
      return applyFrameToAll(current.frames, index) > 0;
    });
  }, [currentAnimation, editSheet, sheetFrames, sheetIndex]);

  const sheetFrameValues = useMemo(
    () => readFrameValues(sheetFrames?.frames[sheetIndex()]),
    [sheetFrames, position, modelVersion, sheetIndex],
  );

  const setSheetPivotUi = useCallback((x: number, y: number) => {
    if (!assertWritable('setSheetPivotUi')) return;
    patchSheetFrame({ pivotX: pivotFromUi(x), pivotY: pivotFromUi(y) });
  }, [patchSheetFrame]);

  const dragSheetBy = useCallback((dx: number, dy: number) => {
    if (!assertWritable('dragSheetBy')) return;
    const current = playerRef.current;
    if (!current) return;
    const sheet = readSheetFrames(current.skeleton.armature, current.currentAnimationName());
    const index = Math.max(0, Math.min(Math.max(0, (sheet?.frames.length ?? 1) - 1), Math.round(current.position)));
    const frame = sheet?.frames[index];
    if (!sheet || !frame) return;
    const slot = current.skeleton.slots.find((entry) => entry.name === sheet.slot);
    const bone = slot && slot.parentBone >= 0 ? current.skeleton.bones[slot.parentBone]?.world ?? IDENTITY : IDENTITY;
    const world = frameAnchorWorld(bone, frame);
    if (!setFrameAnchorWorld(frame, bone, world.x + dx, world.y + dy)) return;
    current.applyPose();
    setModelVersion((value) => value + 1);
    refresh();
  }, [playerRef, refresh, setModelVersion]);

  const addSheetImage = useCallback((armatureName: string, image: string) => {
    const current = playerRef.current;
    if (!current) return;
    const target = current.doc.armatures.find((entry) => entry.name === armatureName);
    if (!target || !isSheetArmature(target)) {
      setLibraryHighlight(image);
      return;
    }
    if (current.skeleton.armature.name !== armatureName) current.setArmature(armatureName);
    let added = -1;
    editSheet((armature) => {
      const index = appendSheetFrame(armature, image);
      if (index === null) return false;
      added = index;
      return true;
    });
    const live = playerRef.current;
    if (added >= 0 && live) {
      live.position = added;
      live.applyPose();
      setModelVersion((value) => value + 1);
      refresh();
    }
  }, [editSheet, playerRef, refresh, setLibraryHighlight, setModelVersion]);

  return {
    sheetFrames,
    editSheet,
    sortSheetFrames,
    removeSheetFrame,
    setSheetFrameRate,
    setSheetLoop,
    setSheetPlayTimes,
    sheetIndex,
    patchSheetFrame,
    flipSheetFrame,
    applySheetFrameToAll,
    sheetFrameValues,
    setSheetPivotUi,
    dragSheetBy,
    addSheetImage,
  };
}
