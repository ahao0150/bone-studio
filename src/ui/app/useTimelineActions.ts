import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { Player } from '../../core/player';
import type { BoneChannelName } from '../../core/boneChannels';
import { boneChannelKeys } from '../../core/boneChannels';
import { addAnimation, animationNames, cloneAnimation, removeAnimation, renameAnimation, reorderAnimation } from '../../core/animEdit';
import {
  applyPreset, copyCurve, CURVE_PRESETS, curveEditable, pasteCurve, readKeyCurve, readKeyTween, setKeyCurve,
  type CurveClipboard, type CurvePresetName,
} from '../../core/curveEdit';
import {
  boneChannelKeyAt, effectiveTransform, insertFrameAt, keyFrameMap, keyFrames, neighbourKeyFrame,
  removeBoneChannelKey, removeFrameAt, removeKeyFrame, sampleTransform, setBoneChannelTransform, snapshotArmature,
  setTweenEasing, type BoneChannel, type BoneTransformValues,
} from '../../core/editing';
import { eventsAt, removeEventFrame } from '../../core/eventEdit';
import { ffdKeyAt, removeFfdKeyframe, setFfdVertex } from '../../core/ffdEdit';
import { changeSpineMeshDeform, spineMeshDeformKeyed } from '../../core/import/spineMeshEdit';
import { ikRoleOf } from '../../core/ikEdit';
import { ikBindValues, ikKeyAt, readIkKey, removeIkKeyframe, setIkKeyframe } from '../../core/ikKeyEdit';
import { pruneRedundantKeys } from '../../core/keyAssist';
import {
  copyKeys, deleteKeys, distributeKeys, moveKeys, pasteKeys, scaleKeys,
  type KeyClipboard, type KeySelectionEntry,
} from '../../core/keyEdit';
import { findMeshForPlayer, meshVertexCount } from '../../core/meshEdit';
import { assertWritable } from '../../core/readonlyGuard';
import {
  colorKeyAt, displayKeyAt, removeSlotColorKeyframe, removeSlotDisplayKeyframe,
  setSlotColorKeyframe, setSlotDisplayKeyframe, slotColorAt,
} from '../../core/slotEdit';
import { setSpanTween } from '../../core/spanTween';
import { extraTracks, type ExtraTrack } from '../../core/timelineTracks';
import {
  copyTrackKeys, deleteTrackKeys, expandTrackRef, mergeTrackRefs, pasteTrackKeys,
  type TrackClipboard, type TrackKeyRef,
} from '../../core/trackKeyEdit';
import { bindOrder, drawOrder, namesToOrder, removeZOrderKeyframe, setZOrderKeyframe, zOrderKeyed } from '../../core/zorderEdit';
import {
  clippingDeformKeyFrames, readClippingVerticesAtFrame, readSequenceKeyAtFrame, readSpineConstraintAtFrame,
  removeClippingDeformKeyframe, removeSequenceKeyframe, removeSpineConstraintKeyframe,
  sequenceKeyFrames, setClippingDeformKeyframe, setSequenceKeyframe, setSpineConstraintKeyframe,
  spineConstraintKeyFrames, type SpineConstraintKind,
} from '../../core/import/spineEdit';
import type { ConfirmRequest } from '../ConfirmDialog';
import type { BoneRow } from '../panels';

export interface UseTimelineActionsParams {
  player: Player | null;
  playerRef: MutableRefObject<Player | null>;
  modelVersion: number;
  selectedBone: string | null;
  selectedBones: Set<string>;
  setSelectedBone: Dispatch<SetStateAction<string | null>>;
  setSelectedBones: Dispatch<SetStateAction<Set<string>>>;
  selectedSlot: string | null;
  setSelectedSlot: Dispatch<SetStateAction<string | null>>;
  deleteConfirmation: boolean;
  showTimeline: boolean;
  tlTab: string;
  editModeRef: MutableRefObject<'armature' | 'animation'>;
  changeEditMode: (mode: 'armature' | 'animation') => void;
  requireAnimationMode: (what: string) => boolean;
  pushHistory: (snapshotOverride?: string | null) => void;
  runSlotEdit: (edit: (current: Player) => boolean) => boolean;
  applyBoneTransform: (name: string, patch: Partial<BoneTransformValues>, insert?: boolean) => boolean;
  locateBone: (name: string) => void;
  refresh: () => void;
  flash: (message: string, duration?: number) => void;
  setNotice: Dispatch<SetStateAction<string | null>>;
  setModelVersion: Dispatch<SetStateAction<number>>;
  setConfirmAsk: Dispatch<SetStateAction<ConfirmRequest | null>>;
}

export function useTimelineActions(params: UseTimelineActionsParams) {
  const {
    player, playerRef, modelVersion, selectedBone, selectedBones, setSelectedBone, setSelectedBones,
    selectedSlot, setSelectedSlot, deleteConfirmation, showTimeline, tlTab,
    editModeRef, changeEditMode,
    requireAnimationMode, pushHistory, runSlotEdit, applyBoneTransform, locateBone,
    refresh, flash, setNotice, setModelVersion, setConfirmAsk,
  } = params;

  const [onionPrev, setOnionPrev] = useState(false);
  const [onionNext, setOnionNext] = useState(false);
  const onion = onionPrev || onionNext;
  const setOnion = useCallback((value: boolean) => { setOnionPrev(value); setOnionNext(value); }, []);
  const [onionBefore, setOnionBefore] = useState(1);
  const [onionAfter, setOnionAfter] = useState(1);
  const [autoKey, setAutoKey] = useState(false);
  const [multiFrame, setMultiFrame] = useState(false);
  const autoKeyRef = useRef(autoKey);
  autoKeyRef.current = autoKey;
  const multiFrameRef = useRef(multiFrame);
  multiFrameRef.current = multiFrame;
  const [loop, setLoop] = useState(true);
  const [timelineFilter, setTimelineFilter] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [curveClipboard, setCurveClipboard] = useState<CurveClipboard | null>(null);
  const [keySelection, setKeySelection] = useState<KeySelectionEntry[]>([]);
  const keySelectionRef = useRef(keySelection);
  keySelectionRef.current = keySelection;
  const [selectedTrack, setSelectedTrack] = useState<string | null>(null);
  const [hasKeyClipboard, setHasKeyClipboard] = useState(false);
  const [trackSelection, setTrackSelection] = useState<TrackKeyRef[]>([]);
  const trackClipboard = useRef<TrackClipboard | null>(null);
  const clipKind = useRef<'bone' | 'track'>('bone');
  const keyClipboard = useRef<KeyClipboard | null>(null);
  const [filterLock, setFilterLock] = useState<Set<string> | null>(null);

  const keyPositions = useCallback((current: Player, bone: string): number[] => (
    keyFrames(current, bone).map((ref) => ref.frame)
  ), []);

  const entryExists = useCallback((current: Player, entry: KeySelectionEntry): boolean => {
    const frames = entry.channel
      ? boneChannelKeys(current, entry.bone)[entry.channel].map((key) => key.frame)
      : keyPositions(current, entry.bone);
    return frames.some((at) => Math.abs(at - entry.frame) < 1e-3);
  }, [keyPositions]);

  const runKeyEdit = useCallback((edit: (current: Player) => number): number => {
    if (!requireAnimationMode('关键帧编辑')) return 0;
    const current = playerRef.current;
    if (!current) return 0;
    pushHistory();
    const changed = edit(current);
    if (changed > 0) {
      setModelVersion((value) => value + 1);
      refresh();
    }
    return changed;
  }, [playerRef, pushHistory, refresh, requireAnimationMode, setModelVersion]);

  const toggleTrackKey = useCallback((trackId: string, channelId?: string) => {
    if (!assertWritable('toggleTrackKey')) return;
    const current = playerRef.current;
    if (!current?.animation) return;
    if (!requireAnimationMode('打关键帧')) return;
    const at = current.nativeSpine && trackId.startsWith('slot-') ? current.position : Math.round(current.position);
    pushHistory();
    let changed = false;
    if (trackId.startsWith('slot-')) {
      const slot = trackId.slice('slot-'.length);
      if (channelId?.endsWith('-color')) {
        changed = colorKeyAt(current, slot, at)
          ? removeSlotColorKeyframe(current, slot, at)
          : (() => { const color = slotColorAt(current, slot, at); return color ? setSlotColorKeyframe(current, slot, at, color, true) : false; })();
      } else if (channelId?.endsWith('-display')) {
        changed = displayKeyAt(current, slot, at)
          ? removeSlotDisplayKeyframe(current, slot, at)
          : setSlotDisplayKeyframe(current, slot, at, current.skeleton.slots.find((entry) => entry.name === slot)?.displayIndex ?? 0);
      }
    } else if (trackId.startsWith('ik-')) {
      const name = trackId.slice('ik-'.length);
      const constraint = current.skeleton.armature.ik?.find((entry) => entry.name === name);
      if (constraint) {
        changed = ikKeyAt(current.animation, name, at)
          ? removeIkKeyframe(current.animation, name, at)
          : setIkKeyframe(current.animation, name, at, readIkKey(current.animation, name, at) ?? ikBindValues(constraint));
      }
    } else if (trackId === 'zorder') {
      changed = zOrderKeyed(current, at)
        ? removeZOrderKeyframe(current, at)
        : setZOrderKeyframe(current, namesToOrder(bindOrder(current), drawOrder(current)));
    } else if (trackId.startsWith('spine-clip-')) {
      const [skin, slot, att] = trackId.slice('spine-clip-'.length).split('::');
      const arm = current.skeleton.armature;
      if (skin && slot && att) {
        const keyed = clippingDeformKeyFrames(arm, current.animation.name, skin, slot, att).includes(at);
        changed = keyed
          ? removeClippingDeformKeyframe(arm, current.animation.name, skin, slot, att, at)
          : setClippingDeformKeyframe(arm, current.animation.name, skin, slot, att, at, readClippingVerticesAtFrame(arm, current.animation.name, skin, slot, att, at));
        if (changed) current.invalidateSpinePreview();
      }
    } else if (trackId.startsWith('spine-seq-')) {
      const [skin, slot, att] = trackId.slice('spine-seq-'.length).split('::');
      const arm = current.skeleton.armature;
      if (skin && slot && att) {
        const keyed = sequenceKeyFrames(arm, current.animation.name, skin, slot, att).includes(at);
        changed = keyed
          ? removeSequenceKeyframe(arm, current.animation.name, skin, slot, att, at)
          : setSequenceKeyframe(arm, current.animation.name, skin, slot, att, at, readSequenceKeyAtFrame(arm, current.animation.name, skin, slot, att, at));
        if (changed) current.invalidateSpinePreview();
      }
    } else if (trackId.startsWith('spine-')) {
      const arm = current.skeleton.armature;
      for (const ckind of ['transform', 'path', 'physics', 'slider'] as SpineConstraintKind[]) {
        const prefix = `spine-${ckind}-`;
        if (!trackId.startsWith(prefix)) continue;
        const cname = trackId.slice(prefix.length);
        const sub = channelId && channelId.includes('::') ? channelId.split('::')[1] : undefined;
        const keyed = spineConstraintKeyFrames(arm, current.animation.name, ckind, cname, sub).includes(at);
        changed = keyed
          ? removeSpineConstraintKeyframe(arm, current.animation.name, ckind, cname, at, sub)
          : setSpineConstraintKeyframe(arm, current.animation.name, ckind, cname, at, readSpineConstraintAtFrame(arm, current.animation.name, ckind, cname, at), sub);
        if (changed) current.invalidateSpinePreview();
        break;
      }
    }
    if (!changed) { flash('这一帧没有可打 / 可删的键'); return; }
    current.applyPose();
    setModelVersion((value) => value + 1);
    refresh();
    flash(`已切换第 ${at} 帧这条轨道的键`);
  }, [flash, playerRef, pushHistory, refresh, requireAnimationMode, setModelVersion]);

  const deleteTrackKeyAt = useCallback((trackId: string, frame: number) => {
    const current = playerRef.current;
    if (!current?.animation) return 0;
    const at = current.nativeSpine && trackId.startsWith('slot-') ? frame : Math.round(frame);
    pushHistory();
    let removed = 0;
    if (trackId.startsWith('slot-')) {
      const slot = trackId.slice('slot-'.length);
      if (colorKeyAt(current, slot, at) && removeSlotColorKeyframe(current, slot, at)) removed += 1;
      if (displayKeyAt(current, slot, at) && removeSlotDisplayKeyframe(current, slot, at)) removed += 1;
    } else if (trackId.startsWith('ik-')) {
      const name = trackId.slice('ik-'.length);
      if (removeIkKeyframe(current.animation, name, at)) removed += 1;
    } else if (trackId === 'events') {
      let guard = 0;
      while (eventsAt(current, at).length > 0 && guard < 50) {
        if (!removeEventFrame(current, at, 0)) break;
        removed += 1;
        guard += 1;
      }
    } else if (trackId === 'zorder') {
      if (removeZOrderKeyframe(current, at)) removed += 1;
    } else if (trackId.startsWith('spine-clip-')) {
      const [skin, slot, att] = trackId.slice('spine-clip-'.length).split('::');
      if (skin && slot && att && removeClippingDeformKeyframe(current.skeleton.armature, current.animation.name, skin, slot, att, at)) {
        current.invalidateSpinePreview();
        removed += 1;
      }
    } else if (trackId.startsWith('spine-seq-')) {
      const [skin, slot, att] = trackId.slice('spine-seq-'.length).split('::');
      if (skin && slot && att && removeSequenceKeyframe(current.skeleton.armature, current.animation.name, skin, slot, att, at)) {
        current.invalidateSpinePreview();
        removed += 1;
      }
    } else if (trackId.startsWith('spine-')) {
      for (const ckind of ['transform', 'path', 'physics', 'slider'] as SpineConstraintKind[]) {
        const prefix = `spine-${ckind}-`;
        if (!trackId.startsWith(prefix)) continue;
        const cname = trackId.slice(prefix.length);
        if (removeSpineConstraintKeyframe(current.skeleton.armature, current.animation.name, ckind, cname, at)) {
          current.invalidateSpinePreview();
          removed += 1;
        }
        break;
      }
    }
    if (removed === 0) {
      setNotice(`这一帧上没有可删的键（${trackId}）`);
      return 0;
    }
    current.applyPose();
    setModelVersion((value) => value + 1);
    refresh();
    flash(`已删除该轨道第 ${at} 帧的 ${removed} 个键`);
    return removed;
  }, [flash, playerRef, pushHistory, refresh, setModelVersion, setNotice]);

  const runEventEdit = useCallback((edit: (player: Player) => boolean) => {
    if (!requireAnimationMode('编辑事件帧')) return;
    const current = playerRef.current;
    if (!current?.animation) return;
    pushHistory();
    if (!edit(current)) return;
    setModelVersion((value) => value + 1);
    refresh();
  }, [playerRef, pushHistory, refresh, requireAnimationMode, setModelVersion]);

  const toggleSlotColorKey = useCallback(() => {
    const target = selectedSlot;
    if (!target || !requireAnimationMode('打颜色关键帧')) return;
    const current = playerRef.current;
    if (!current || current.playing) return;
    runSlotEdit((p) => {
      const at = p.position;
      if (colorKeyAt(p, target, at)) return removeSlotColorKeyframe(p, target, at);
      const sampled = slotColorAt(p, target, at);
      return sampled ? setSlotColorKeyframe(p, target, at, sampled, true) : false;
    });
  }, [playerRef, requireAnimationMode, runSlotEdit, selectedSlot]);

  const toggleDisplayKey = useCallback(() => {
    const target = selectedSlot;
    if (!target || !requireAnimationMode('打显示资源关键帧')) return;
    const current = playerRef.current;
    if (!current || current.playing) return;
    runSlotEdit((p) => {
      const at = p.position;
      if (displayKeyAt(p, target, at)) return removeSlotDisplayKeyframe(p, target, at);
      const index = p.skeleton.slots.find((entry) => entry.name === target)?.displayIndex ?? 0;
      return setSlotDisplayKeyframe(p, target, at, index);
    });
  }, [playerRef, requireAnimationMode, runSlotEdit, selectedSlot]);

  const toggleFfdKey = useCallback(() => {
    const target = selectedSlot;
    if (!target || !requireAnimationMode('打 FFD 关键帧')) return;
    const current = playerRef.current;
    if (!current?.animation || current.playing) return;
    if (current.nativeSpine) {
      const keyed = spineMeshDeformKeyed(current, target);
      if (!runSlotEdit((entry) => changeSpineMeshDeform(entry, target, keyed ? null : { vertex: 0, dx: 0, dy: 0 }))) {
        flash('Spine 变形编辑需要当前显示资源是独立的非加权网格。');
      }
      return;
    }
    const mesh = findMeshForPlayer(current, target);
    if (!mesh) return;
    const count = meshVertexCount(mesh);
    if (count < 1) return;
    pushHistory();
    const at = current.position;
    const attachment = { display: mesh, skinName: current.skeleton.skinName };
    const keyed = ffdKeyAt(current.animation, target, at, attachment);
    const changed = keyed
      ? removeFfdKeyframe(current.animation, target, at, attachment)
      : setFfdVertex(current.animation, target, at, 0, 0, 0, count, attachment);
    if (!changed) return;
    setModelVersion((value) => value + 1);
    refresh();
    flash(keyed ? '已删除 FFD 关键帧' : '已打 FFD 关键帧');
  }, [flash, playerRef, pushHistory, refresh, requireAnimationMode, runSlotEdit, selectedSlot, setModelVersion]);

  const ffdMesh = player && selectedSlot && !player.nativeSpine ? findMeshForPlayer(player, selectedSlot) : null;
  const ffdKeyed = !!(player?.animation && selectedSlot && (player.nativeSpine
    ? spineMeshDeformKeyed(player, selectedSlot)
    : ffdMesh && ffdKeyAt(player.animation, selectedSlot, player.position, {
      display: ffdMesh, skinName: player.skeleton.skinName,
    })));

  const moveSelectedKeys = useCallback((delta: number) => {
    if (!assertWritable('moveSelectedKeys')) return;
    const current = playerRef.current;
    if (!current || keySelection.length === 0 || delta === 0) return;
    const before = keySelection;
    if (runKeyEdit((p) => moveKeys(p, before, delta)) === 0) return;
    const shift = current.nativeSpine ? Math.max(-Math.min(...before.map(({ frame }) => frame)), Math.round(delta)) : delta;
    const shifted = before.map((entry) => ({ ...entry, frame: current.nativeSpine
      ? Math.round((entry.frame + shift) * 1000) / 1000 : Math.round(entry.frame + shift) }));
    setKeySelection(shifted.filter((entry) => entryExists(current, entry)));
  }, [entryExists, keySelection, playerRef, runKeyEdit]);

  const scaleSelectedKeys = useCallback((factor: number) => {
    if (!assertWritable('scaleSelectedKeys')) return;
    const current = playerRef.current;
    if (!current || keySelection.length === 0) return;
    const before = keySelection;
    const anchor = Math.min(...before.map((entry) => entry.frame));
    if (runKeyEdit((p) => scaleKeys(p, before, factor)) === 0) return;
    setKeySelection(before.map((entry) => ({
      ...entry,
      frame: Math.round((anchor + (entry.frame - anchor) * factor) * (current.nativeSpine ? 1000 : 1)) / (current.nativeSpine ? 1000 : 1),
    })).filter((entry) => entryExists(current, entry)));
  }, [entryExists, keySelection, playerRef, runKeyEdit]);

  const deleteSelectedKeys = useCallback(() => {
    if (keySelection.length === 0) return 0;
    const removed = runKeyEdit((p) => deleteKeys(p, keySelection));
    if (removed > 0) setKeySelection([]);
    return removed;
  }, [keySelection, runKeyEdit]);

  const distributeSelectedKeys = useCallback(() => {
    if (!assertWritable('distributeSelectedKeys')) return;
    if (keySelection.length < 3) return 0;
    return runKeyEdit((p) => distributeKeys(p, keySelection));
  }, [keySelection, runKeyEdit]);

  const copySelectedKeys = useCallback(() => {
    const current = playerRef.current;
    if (!current || keySelection.length === 0) return;
    const clip = copyKeys(current, keySelection);
    if (!clip) return;
    keyClipboard.current = clip;
    clipKind.current = 'bone';
    setHasKeyClipboard(true);
    flash(`已复制 ${keySelection.length} 个关键帧（跨度 ${clip.span} 帧）`);
  }, [flash, keySelection, playerRef]);

  const cutSelectedKeys = useCallback(() => {
    copySelectedKeys();
    deleteSelectedKeys();
  }, [copySelectedKeys, deleteSelectedKeys]);

  const pasteCopiedKeys = useCallback(() => {
    const current = playerRef.current;
    const clip = keyClipboard.current;
    if (!current || !clip) return;
    const at = current.position;
    if (runKeyEdit((p) => pasteKeys(p, clip, at)) === 0) return;
    setKeySelection(clip.tracks.flatMap((track) => track.keys.map((key): KeySelectionEntry => ({
      bone: track.bone,
      frame: Math.round((at + key.offset) * 1000) / 1000,
      ...(track.channel ? { channel: track.channel } : {}),
    }))));
    flash(`已粘贴 ${clip.tracks.reduce((sum, track) => sum + track.keys.length, 0)} 个关键帧到第 ${Math.round(at)} 帧`);
  }, [flash, playerRef, runKeyEdit]);

  const deleteTrackSelection = useCallback(() => {
    if (trackSelection.length === 0) return 0;
    const removed = runKeyEdit((p) => deleteTrackKeys(p, trackSelection));
    if (removed > 0) setTrackSelection([]);
    return removed;
  }, [runKeyEdit, trackSelection]);

  const copyTrackSelection = useCallback(() => {
    const current = playerRef.current;
    if (!current || trackSelection.length === 0) return;
    const clip = copyTrackKeys(current, trackSelection);
    if (!clip || clip.items.length === 0) {
      setNotice('选中的轨道键没有可复制的内容（IK 与绘制顺序暂不支持复制）');
      return;
    }
    trackClipboard.current = clip;
    clipKind.current = 'track';
    setHasKeyClipboard(true);
    flash(`已复制 ${clip.items.length} 个轨道键${clip.skipped ? `（${clip.skipped} 个暂不支持复制，已跳过）` : ''}`);
  }, [flash, playerRef, setNotice, trackSelection]);

  const pasteTrackClipboard = useCallback(() => {
    const current = playerRef.current;
    const clip = trackClipboard.current;
    if (!current || !clip) return;
    const at = current.position;
    if (runKeyEdit((p) => pasteTrackKeys(p, clip, at)) === 0) return;
    flash(`已粘贴 ${clip.items.length} 个轨道键到第 ${Math.round(at)} 帧`);
  }, [flash, playerRef, runKeyEdit]);

  const copyAnyKeys = useCallback(() => {
    if (keySelection.length > 0) copySelectedKeys();
    else copyTrackSelection();
  }, [copySelectedKeys, copyTrackSelection, keySelection.length]);

  const deleteAnyKeys = useCallback(() => {
    if (!assertWritable('deleteAnyKeys')) return;
    if (keySelection.length > 0) return deleteSelectedKeys();
    return deleteTrackSelection();
  }, [deleteSelectedKeys, deleteTrackSelection, keySelection.length]);

  const cutAnyKeys = useCallback(() => { copyAnyKeys(); deleteAnyKeys(); }, [copyAnyKeys, deleteAnyKeys]);

  const pasteAnyKeys = useCallback(() => {
    if (!assertWritable('pasteAnyKeys')) return;
    if (clipKind.current === 'track' && trackClipboard.current) pasteTrackClipboard();
    else pasteCopiedKeys();
  }, [pasteCopiedKeys, pasteTrackClipboard]);

  const trackSelect = useCallback((refs: TrackKeyRef[], additive: boolean) => {
    setTrackSelection((current) => (additive ? mergeTrackRefs(current, refs) : refs));
  }, []);

  const selectIkTrack = useCallback((constraintName: string) => {
    const current = playerRef.current;
    const armature = current?.skeleton.armature;
    const constraint = (armature?.ik ?? []).find((entry) => entry.name === constraintName);
    if (!current || !armature || !constraint) return;
    const named = current.skeleton.boneIndexByName.has(constraintName)
      && ikRoleOf(armature, constraintName)?.constraint.name === constraintName;
    setSelectedTrack(null);
    setSelectedSlot(null);
    locateBone(named ? constraintName : constraint.bone);
  }, [locateBone, playerRef, setSelectedSlot]);

  const selectTrackRow = useCallback((id: string | null) => {
    if (id?.startsWith('ik-')) { selectIkTrack(id.slice('ik-'.length)); return; }
    setSelectedTrack(id);
    if (id?.startsWith('slot-')) setSelectedSlot(id.slice('slot-'.length));
  }, [selectIkTrack, setSelectedSlot]);

  const selectAllKeys = useCallback(() => {
    const current = playerRef.current;
    if (!current) return 0;
    const all: KeySelectionEntry[] = [];
    for (const timeline of current.animation?.bone ?? []) {
      for (const at of keyPositions(current, timeline.name)) all.push({ bone: timeline.name, frame: at });
    }
    setKeySelection(all);
    return all.length;
  }, [keyPositions, playerRef]);

  const shiftFrames = useCallback((direction: -1 | 1) => {
    if (!assertWritable('shiftFrames')) return;
    const current = playerRef.current;
    if (!current || !current.animation) return;
    if (current.nativeSpine) { flash('Spine 时间轴可拖动关键帧来调整时间。'); return; }
    if (!requireAnimationMode('插入 / 删除帧')) return;
    pushHistory();
    const at = Math.round(current.position);
    if (direction > 0) insertFrameAt(current, at); else removeFrameAt(current, at);
    setKeySelection((selection) => selection
      .map((entry) => {
        const frame = Math.round(entry.frame);
        const next = direction > 0 ? (frame >= at ? frame + 1 : frame) : (frame > at ? frame - 1 : frame);
        return { ...entry, frame: Math.max(0, next) };
      })
      .filter((entry) => entryExists(current, entry)));
    current.applyPose();
    setModelVersion((value) => value + 1);
    refresh();
    flash(direction > 0
      ? `已在第 ${at} 帧插入一帧：后面的帧整体后移`
      : `已删除第 ${at} 帧：后面的帧整体前移`);
  }, [entryExists, flash, playerRef, pushHistory, refresh, requireAnimationMode, setModelVersion]);

  const selectColumnKeys = useCallback((frame: number) => {
    const current = playerRef.current;
    if (!current || !current.animation) return;
    const at = Math.max(0, Math.round(frame));
    const column: KeySelectionEntry[] = [];
    for (const timeline of current.animation.bone ?? []) {
      if (keyPositions(current, timeline.name).some((value) => Math.abs(value - at) < 1e-3)) {
        column.push({ bone: timeline.name, frame: at });
      }
    }
    const picked = column.length > 0 && keySelection.length === column.length
      && keySelection.every((entry) => Math.abs(Math.round(entry.frame) - at) < 1e-3);
    if (picked) {
      setKeySelection([]);
      flash(`已取消第 ${at} 帧的整列选择`);
      return;
    }
    setKeySelection(column);
    flash(column.length > 0 ? `已选中第 ${at} 帧这一列的 ${column.length} 个关键帧` : `第 ${at} 帧没有关键帧`);
  }, [flash, keyPositions, keySelection, playerRef]);

  const toggleKey = useCallback((channel?: BoneChannel) => {
    if (!assertWritable('toggleKey')) return;
    const current = playerRef.current;
    const bone = selectedBone;
    if (!current || !bone || !current.animation) return;
    if (!requireAnimationMode('打关键帧')) return;
    pushHistory();
    if (channel) {
      if (boneChannelKeyAt(current, bone, channel, current.position)) {
        removeBoneChannelKey(current, bone, channel, current.position);
      } else {
        setBoneChannelTransform(current, bone, channel, current.position, effectiveTransform(current, bone, current.position));
      }
      current.setPoseOverride(bone, null);
      current.applyPose();
      setModelVersion((value) => value + 1);
      refresh();
      return;
    }
    const at = keyFrames(current, bone).find((ref) => Math.abs(ref.frame - current.position) < 0.5);
    if (at) removeKeyFrame(current, bone, at.frame);
    else applyBoneTransform(bone, effectiveTransform(current, bone, current.position));
    current.setPoseOverride(bone, null);
    current.applyPose();
    setModelVersion((value) => value + 1);
    refresh();
  }, [applyBoneTransform, playerRef, pushHistory, refresh, requireAnimationMode, selectedBone, setModelVersion]);

  const seek = useCallback((frame: number) => {
    const current = playerRef.current;
    if (!current) return;
    current.seek(Math.max(0, current.nativeSpine ? frame : Math.round(frame)));
    refresh();
  }, [playerRef, refresh]);

  const stepFrames = useCallback((delta: number) => {
    const current = playerRef.current;
    if (!current) return;
    current.seek(Math.round(current.position) + Math.round(delta));
    refresh();
  }, [playerRef, refresh]);

  const jumpKey = useCallback((direction: -1 | 1) => {
    const current = playerRef.current;
    if (!current) return;
    const next = neighbourKeyFrame(current, selectedBone, current.position, direction);
    if (next !== null) {
      current.seek(next);
      refresh();
    }
  }, [playerRef, refresh, selectedBone]);

  const togglePlay = useCallback(() => {
    const current = playerRef.current;
    if (!current) return;
    if (current.setupPose || editModeRef.current === 'armature') {
      current.setupPose = false;
      changeEditMode('animation');
    }
    current.toggle();
    refresh();
  }, [changeEditMode, editModeRef, playerRef, refresh]);

  useEffect(() => {
    const current = playerRef.current;
    if (!current) return;
    current.speed = speed;
  }, [playerRef, speed]);

  const animations = useMemo(() => player?.animationNames() ?? [], [player, modelVersion]);
  const currentAnimation = player?.currentAnimationName() ?? '';

  useEffect(() => {
    const current = playerRef.current;
    if (!current) return;
    current.loopOverride = loop;
  }, [loop, player, playerRef, currentAnimation, modelVersion]);

  useEffect(() => {
    setKeySelection([]);
  }, [currentAnimation, player]);

  const duration = player?.duration ?? 0;
  const position = player?.position ?? 0;

  const curveTarget = useMemo(() => {
    if (keySelection.length > 0) return keySelection[0];
    if (selectedBone) return { bone: selectedBone, frame: player?.nativeSpine ? position : Math.round(position) };
    return null;
  }, [keySelection, player, position, selectedBone]);

  const curveState = useMemo(
    () => readKeyCurve(player, curveTarget?.bone ?? null, curveTarget?.frame ?? 0, curveTarget?.channel),
    [player, currentAnimation, curveTarget, modelVersion, position],
  );

  const applyCurvePreset = useCallback((preset: CurvePresetName) => {
    const current = playerRef.current;
    if (!current || !curveTarget) return;
    if (runKeyEdit((entry) => (applyPreset(entry, curveTarget.bone, curveTarget.frame, preset, curveTarget.channel) ? 1 : 0)) === 0) return;
    flash(`曲线预设：${CURVE_PRESETS[preset].label}`);
  }, [curveTarget, flash, playerRef, runKeyEdit]);

  const editCurve = useCallback((points: number[]) => {
    const current = playerRef.current;
    if (!current || !curveTarget) return;
    runKeyEdit((entry) => (setKeyCurve(entry, curveTarget.bone, curveTarget.frame, { kind: 'curve', points }, curveTarget.channel) ? 1 : 0));
  }, [curveTarget, playerRef, runKeyEdit]);

  const copyCurrentCurve = useCallback(() => {
    if (!curveState) return;
    setCurveClipboard(copyCurve(curveState));
    flash('已复制曲线');
  }, [curveState, flash]);

  const pasteCopiedCurve = useCallback(() => {
    const current = playerRef.current;
    if (!current || !curveTarget || !curveClipboard) return;
    if (runKeyEdit((entry) => (pasteCurve(entry, curveTarget.bone, curveTarget.frame, curveClipboard, curveTarget.channel) ? 1 : 0)) === 0) return;
    flash('已粘贴曲线');
  }, [curveClipboard, curveTarget, flash, playerRef, runKeyEdit]);

  const createAnimation = useCallback(() => {
    const current = playerRef.current;
    if (!current) return;
    pushHistory();
    const name = addAnimation(current, 'new_animation');
    if (!name) return;
    current.setAnimation(name);
    setModelVersion((value) => value + 1);
    refresh();
    flash(`已添加动画 ${name}`);
  }, [flash, playerRef, pushHistory, refresh, setModelVersion]);

  const duplicateAnimation = useCallback(() => {
    const current = playerRef.current;
    if (!current || !currentAnimation) return;
    pushHistory();
    const name = cloneAnimation(current, currentAnimation);
    if (!name) return;
    current.setAnimation(name);
    setModelVersion((value) => value + 1);
    refresh();
    flash(`已克隆动画 ${name}`);
  }, [currentAnimation, flash, playerRef, pushHistory, refresh, setModelVersion]);

  const renameAnimationEntry = useCallback((from: string, to: string) => {
    if (!assertWritable('renameAnimation')) return;
    const current = playerRef.current;
    if (!current) return;
    const before = snapshotArmature(current);
    if (!renameAnimation(current, from, to)) {
      setNotice('动画重命名失败，请检查动画是否存在以及新名称是否重复。');
      return;
    }
    pushHistory(before);
    setModelVersion((value) => value + 1);
    refresh();
    flash(`动画 ${from} → ${to}`);
  }, [flash, playerRef, pushHistory, refresh, setModelVersion, setNotice]);

  const dropAnimation = useCallback((name: string) => {
    const current = playerRef.current;
    if (!current) return;
    const run = () => {
      const target = playerRef.current;
      if (!target) return;
      pushHistory();
      if (!removeAnimation(target, name)) {
        setNotice(target.nativeSpine ? '请保留至少一个动画，并先清除滑块对该动画的引用。' : '至少保留一个动画');
        return;
      }
      if (currentAnimation === name) {
        const next = animationNames(target)[0];
        if (next) target.setAnimation(next);
      }
      setModelVersion((value) => value + 1);
      refresh();
    };
    if (deleteConfirmation) {
      setConfirmAsk({
        title: '删除动画',
        message: `删除动画「${name}」？`,
        confirmLabel: '删除',
        tone: 'danger',
        onConfirm: run,
      });
      return;
    }
    run();
  }, [currentAnimation, deleteConfirmation, playerRef, pushHistory, refresh, setConfirmAsk, setModelVersion, setNotice]);

  const reorderAnimations = useCallback((name: string, toIndex: number) => {
    const current = playerRef.current;
    if (!current) return;
    const list = current.skeleton.armature.animation ?? [];
    const from = list.findIndex((entry) => entry.name === name);
    const to = Math.max(0, Math.min(list.length - 1, toIndex));
    if (from < 0 || from === to) return;
    pushHistory();
    reorderAnimation(current, name, to);
    setModelVersion((value) => value + 1);
    refresh();
  }, [playerRef, pushHistory, refresh, setModelVersion]);

  const addTween = useCallback((stepped: boolean) => {
    if (!assertWritable('addTween')) return;
    const current = playerRef.current;
    const bone = selectedBone;
    if (!current || !bone || !current.animation) return;
    pushHistory();
    applyBoneTransform(bone, sampleTransform(current, bone, current.position));
    const ok = setTweenEasing(current, bone, current.position, stepped ? Number.NaN : 0);
    setModelVersion((value) => value + 1);
    refresh();
    if (!ok) setNotice('当前帧没有关键帧：已先打上关键帧，再按一次 J 即可设置补间。');
  }, [applyBoneTransform, playerRef, pushHistory, refresh, selectedBone, setModelVersion, setNotice]);

  const trackKeyClick = useCallback((track: ExtraTrack, channel: string | null, frame: number, additive: boolean) => {
    const refs = expandTrackRef(track, channel, frame);
    setTrackSelection((current) => (additive ? mergeTrackRefs(current, refs) : refs));
    if (!additive) setKeySelection([]);
    setSelectedTrack(track.id);
    if (track.kind === 'slot') setSelectedSlot(track.name);
    if (track.kind === 'ik') selectIkTrack(track.name);
    seek(frame);
  }, [seek, selectIkTrack, setSelectedSlot]);

  const pruneKeys = useCallback(() => {
    const current = playerRef.current;
    if (!current?.animation) return;
    const bones = selectedBones.size > 0 ? [...selectedBones] : selectedBone ? [selectedBone] : (current.animation.bone ?? []).map((entry) => entry.name);
    pushHistory();
    const removed = pruneRedundantKeys(current, bones);
    setKeySelection([]);
    setModelVersion((value) => value + 1);
    refresh();
    flash(removed > 0 ? `已删除 ${removed} 个非必要关键帧` : '没有可删除的非必要帧');
  }, [flash, playerRef, pushHistory, refresh, selectedBone, selectedBones, setModelVersion]);

  const spanTween = useCallback((bone: string, channel: BoneChannelName | undefined, frame: number, on: boolean) => {
    if (!assertWritable('spanTween')) return;
    const current = playerRef.current;
    if (!current) return;
    pushHistory();
    if (!setSpanTween(current, bone, channel, frame, on)) return;
    setModelVersion((value) => value + 1);
    refresh();
  }, [playerRef, pushHistory, refresh, setModelVersion]);

  const boneTree = useMemo(() => player?.boneTree() ?? [], [player, currentAnimation, modelVersion]);
  const keyMap = useMemo(() => keyFrameMap(player), [player, currentAnimation, modelVersion]);
  const rows: BoneRow[] = useMemo(() => boneTree.map((bone) => ({
    name: bone.name,
    depth: bone.depth,
    index: bone.index,
    parent: player?.skeleton.bones[player.skeleton.bones[bone.index].parent]?.name ?? '',
    keys: keyMap.get(bone.name) ?? [],
    channels: boneChannelKeys(player, bone.name),
  })), [boneTree, keyMap, player, currentAnimation, modelVersion]);

  const trackKeyFrame = player?.playing ? -1 : Math.round(position);
  const extraTrackRows = useMemo(() => extraTracks(player, trackKeyFrame), [player, currentAnimation, trackKeyFrame, modelVersion]);

  const animationKeyFrames = useMemo(() => {
    if (!player) return [];
    const frames = new Set<number>();
    for (const refs of keyMap.values()) {
      for (const ref of refs) frames.add(player.nativeSpine ? ref.frame : Math.round(ref.frame));
    }
    return [...frames].sort((a, b) => a - b);
  }, [player, currentAnimation, keyMap, modelVersion]);

  const unlockedRows = useMemo(() => {
    if (!selectedBone || !timelineFilter) return rows;
    const keep = new Set<string>([selectedBone]);
    for (const row of rows) {
      if (row.parent && keep.has(row.parent)) keep.add(row.name);
    }
    return rows.filter((row) => keep.has(row.name));
  }, [rows, selectedBone, timelineFilter]);

  const timelineRows = useMemo(() => (filterLock ? rows.filter((row) => filterLock.has(row.name)) : unlockedRows), [filterLock, rows, unlockedRows]);

  const filterLockTools = {
    filterLocked: !!filterLock,
    onFilterLock: (value: boolean) => setFilterLock(value ? new Set(unlockedRows.map((row) => row.name)) : null),
    onFilterRefresh: () => setFilterLock(new Set(unlockedRows.map((row) => row.name))),
    onFilterSelect: () => {
      const names = timelineRows.map((row) => row.name);
      if (names.length === 0) return;
      setSelectedBone(names[0]);
      setSelectedBones(new Set(names));
      setSelectedSlot(null);
      flash(`已选中时间轴内的 ${names.length} 根骨骼`);
    },
  };

  const boneTween = readKeyTween(player, selectedBone, player?.position ?? 0);

  return {
    onionPrev, setOnionPrev,
    onionNext, setOnionNext,
    onion, setOnion,
    onionBefore, setOnionBefore,
    onionAfter, setOnionAfter,
    autoKey, setAutoKey,
    multiFrame, setMultiFrame,
    autoKeyRef, multiFrameRef,
    loop, setLoop,
    timelineFilter, setTimelineFilter,
    speed, setSpeed,
    curveClipboard,
    keySelection, setKeySelection,
    keySelectionRef,
    selectedTrack, setSelectedTrack,
    hasKeyClipboard,
    trackSelection, setTrackSelection,
    keyPositions, entryExists, runKeyEdit,
    toggleTrackKey, deleteTrackKeyAt, runEventEdit,
    toggleSlotColorKey, toggleDisplayKey, toggleFfdKey, ffdKeyed,
    moveSelectedKeys, scaleSelectedKeys, deleteSelectedKeys, distributeSelectedKeys,
    copySelectedKeys, cutSelectedKeys, pasteCopiedKeys,
    deleteTrackSelection, copyTrackSelection, pasteTrackClipboard,
    copyAnyKeys, deleteAnyKeys, cutAnyKeys, pasteAnyKeys,
    trackSelect, selectIkTrack, selectTrackRow, selectAllKeys,
    shiftFrames, selectColumnKeys,
    toggleKey, seek, stepFrames, jumpKey, togglePlay,
    animations, currentAnimation, duration, position,
    curveTarget, curveState, curveEditable,
    applyCurvePreset, editCurve, copyCurrentCurve, pasteCopiedCurve,
    createAnimation, duplicateAnimation, renameAnimationEntry, dropAnimation, reorderAnimations,
    addTween, trackKeyClick, pruneKeys, spanTween, boneTween,
    keyMap, rows, extraTrackRows, animationKeyFrames, timelineRows, filterLockTools,
  };
}
