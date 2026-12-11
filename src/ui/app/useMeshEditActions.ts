import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { changeSpineMeshDeform, setSpineMeshVertex, setSpineMeshWeight } from '../../core/import/spineMeshEdit';
import { editSpineMeshTopology, spineMeshHasDeform, spineMeshOutlineUv, spineMeshTopologyIssue, type SpineMeshOperation } from '../../core/import/spineMeshTopology';
import { extractSpineRegion } from '../../core/import/spineAtlasImage';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { Player } from '../../core/player';
import {
  addMeshWeightBone, meshWeightBones, removeMeshWeightBone, restoreArmature, setVertexWeight, snapshotArmature,
} from '../../core/editing';
import { setFfdVertex } from '../../core/ffdEdit';
import {
  addMeshVertexInsideTriangle, addMeshVertexOnEdge, clearMeshGeometry, constrainMeshEdge, convertImageToMesh, convertMeshToImage,
  deleteMeshVerticesSmart,
  findMeshForPlayer, findUserEdgeIndex, isBakedMesh, isDefaultRectMesh, isMeshDisplay, meshVertexCount,
  removeUserEdge, resetMeshGeometry, setMeshDisplayVertex,
} from '../../core/meshEdit';
import { buildMeshFromOutline, outlineFromAlpha } from '../../core/meshOutline';
import { assertWritable } from '../../core/readonlyGuard';
import { apply, invert } from '../../core/runtime/math';
import { displayPivotOffset, slotDisplayWorld } from '../../core/runtime/skeleton';
import { weldAllWeights } from '../../core/snapAssemble';
import { outlineSelfIntersects } from '../../core/triangulate';
import { autoWeightMesh } from '../../core/weightsAuto';
import { writeBoundingBox } from '../../core/bboxEdit';
import type { ToolId } from '../chrome';
import type { ConfirmRequest } from '../ConfirmDialog';
import { decodeImageFileInBrowser } from '../pngBrowser';
import { DENSITY_THRESHOLDS, MESH_EDIT_TOOLS } from './appHelpers';

export interface UseMeshEditActionsParams {
  player: Player | null;
  playerRef: MutableRefObject<Player | null>;
  editMode: 'armature' | 'animation';
  editModeRef: MutableRefObject<'armature' | 'animation'>;
  atlasUrl: string | null;
  version: number;
  tool: ToolId;
  setTool: Dispatch<SetStateAction<ToolId>>;
  selectedSlot: string | null;
  setSelectedSlot: Dispatch<SetStateAction<string | null>>;
  setSelectedSlots: Dispatch<SetStateAction<Set<string>>>;
  hiddenSlots: Set<string>;
  boneVisibleFilter: boolean;
  deleteConfirmation: boolean;
  requireArmatureMode: (what: string) => boolean;
  pushHistory: (snapshotOverride?: string | null) => void;
  runSlotEdit: (edit: (current: Player) => boolean) => boolean;
  refresh: () => void;
  flash: (message: string, duration?: number) => void;
  setNotice: (message: string | null) => void;
  setModelVersion: Dispatch<SetStateAction<number>>;
  setConfirmAsk: Dispatch<SetStateAction<ConfirmRequest | null>>;
}

export function useMeshEditActions(params: UseMeshEditActionsParams) {
  const {
    player, playerRef, editMode, editModeRef, atlasUrl, version, tool, setTool,
    selectedSlot, setSelectedSlot, setSelectedSlots, hiddenSlots, boneVisibleFilter,
    deleteConfirmation, requireArmatureMode: requireSetupMode, pushHistory, runSlotEdit, refresh, flash,
    setNotice, setModelVersion, setConfirmAsk,
  } = params;

  const requireArmatureMode = useCallback((action: string) => {
    if (playerRef.current?.nativeSpine) {
      flash(`${action}目前仅适用于 DragonBones 网格。`);
      return false;
    }
    return requireSetupMode(action);
  }, [flash, playerRef, requireSetupMode]);

  const [weightVertex, setWeightVertex] = useState<number | null>(null);
  const [ffdMode, setFfdMode] = useState(false);
  const [meshDensity, setMeshDensity] = useState(3);
  const [meshEditMode, setMeshEditMode] = useState(false);
  const [meshEditSlot, setMeshEditSlot] = useState<string | null>(null);
  const [selectedMeshVertices, setSelectedMeshVertices] = useState<Set<number>>(() => new Set());
  const [meshUvLinked, setMeshUvLinked] = useState(true);
  const [meshInteriorPoints, setMeshInteriorPoints] = useState(true);
  const [weightBonePick, setWeightBonePick] = useState(false);

  const editNativeTopology = useCallback((current: Player, slot: string, operation: SpineMeshOperation) => {
    const issue = spineMeshTopologyIssue(current, slot);
    if (issue) { flash(issue); return null; }
    const before = snapshotArmature(current);
    const result = editSpineMeshTopology(current, slot, operation);
    if (result) {
      pushHistory(before);
      setModelVersion((value) => value + 1);
      refresh();
    }
    return result;
  }, [flash, pushHistory, refresh, setModelVersion]);

  const weightSlotSync = useRef<string | null>(null);
  const paintWeight = useCallback((slot: string, vertex: number) => {
    if (!assertWritable('paintWeight')) return;
    const current = playerRef.current;
    if (!current) return;
    if (meshWeightBones(current.skeleton.armature, slot, findMeshForPlayer(current, slot)).length === 0) {
      flash('这个网格还没有绑定骨骼');
      return;
    }
    weightSlotSync.current = slot;
    setSelectedSlot(slot);
    setSelectedSlots(new Set([slot]));
    setWeightVertex(vertex);
  }, [flash, playerRef, setSelectedSlot, setSelectedSlots]);

  useEffect(() => {
    if (weightSlotSync.current === selectedSlot) return;
    weightSlotSync.current = selectedSlot;
    setWeightVertex(null);
  }, [selectedSlot]);

  useEffect(() => {
    if (tool !== 'weight' || !selectedSlot) return;
    const current = playerRef.current;
    if (current && findMeshForPlayer(current, selectedSlot)) return;
    setSelectedSlot(null);
    setSelectedSlots(new Set());
    setWeightVertex(null);
  }, [playerRef, selectedSlot, setSelectedSlot, setSelectedSlots, tool]);

  useEffect(() => { setWeightBonePick(false); }, [selectedSlot]);
  useEffect(() => { if (editMode !== 'armature') setWeightBonePick(false); }, [editMode]);

  const clearWeightVertex = useCallback(() => setWeightVertex(null), []);
  useEffect(() => {
    if (tool !== 'weight') setWeightVertex(null);
  }, [tool]);

  const setWeightShare = useCallback((bone: string, percent: number) => {
    if (!assertWritable('setWeightShare')) return;
    const current = playerRef.current;
    if (!current || !selectedSlot || weightVertex == null) return;
    const weight = Math.max(0, Math.min(100, percent)) / 100;
    const changed = current.nativeSpine
      ? (setSpineMeshWeight(current, selectedSlot, weightVertex, bone, weight) ? weight : null)
      : setVertexWeight(current.skeleton.armature, { slot: selectedSlot, vertex: weightVertex, bone, weight }, 0,
        findMeshForPlayer(current, selectedSlot));
    if (changed === null && current.nativeSpine) flash('Spine 权重编辑需要当前顶点已绑定该骨骼，并使用独立的加权网格。');
    if (changed === null) return;
    current.applyPose();
    setModelVersion((value) => value + 1);
    refresh();
  }, [flash, playerRef, refresh, selectedSlot, setModelVersion, weightVertex]);

  const dragMeshVertex = useCallback((slot: string, vertex: number, x: number, y: number) => {
    if (!assertWritable('dragMeshVertex')) return;
    if (editModeRef.current !== 'armature') return;
    const current = playerRef.current;
    if (!current) return;
    const mesh = findMeshForPlayer(current, slot);
    if (!mesh) return;
    const regionName = mesh.path ?? mesh.name;
    const region = regionName ? current.atlas?.byName.get(regionName) : undefined;
    const ok = current.nativeSpine ? setSpineMeshVertex(current, slot, vertex, x, y, meshUvLinked) : setMeshDisplayVertex(mesh, vertex, x, y, {
      bindWorld: (index) => current.skeleton.bindWorld[index] ?? null,
      uvLinked: meshUvLinked && !ffdMode,
      region: region ? { x: region.x, y: region.y, width: region.width, height: region.height } : undefined,
    });
    if (!ok) return;
    refresh();
  }, [editModeRef, ffdMode, meshUvLinked, playerRef, refresh]);

  const dropMeshVertex = useCallback((slot: string, vertex: number) => {
    if (!assertWritable('dropMeshVertex')) return;
    if (!requireSetupMode('删除网格点')) return;
    const current = playerRef.current;
    if (!current) return;
    const mesh = findMeshForPlayer(current, slot);
    if (!mesh) return;
    if (!current.nativeSpine) pushHistory();
    const removed = current.nativeSpine ? editNativeTopology(current, slot, { kind: 'delete', indices: [vertex] })
      : deleteMeshVerticesSmart(current.skeleton.armature, slot, [vertex], mesh);
    if (!removed) {
      flash('删除失败：顶点越界，或网格至少需保留 3 个顶点');
      return;
    }
    setSelectedMeshVertices(new Set());
    refresh();
    flash('已删除网格顶点：' + slot + ' → 顶点 ' + vertex);
  }, [editNativeTopology, flash, playerRef, pushHistory, refresh, requireSetupMode]);

  const deleteSelectedMeshVertices = useCallback(() => {
    if (!assertWritable('deleteSelectedMeshVertices')) return;
    if (!requireSetupMode('删除网格点')) return;
    const current = playerRef.current;
    const slot = meshEditSlot;
    if (!current || !slot || selectedMeshVertices.size === 0) return;
    const mesh = findMeshForPlayer(current, slot);
    if (!mesh) return;
    if (!current.nativeSpine) pushHistory();
    const list = [...selectedMeshVertices];
    const removed = current.nativeSpine ? editNativeTopology(current, slot, { kind: 'delete', indices: list })
      : deleteMeshVerticesSmart(current.skeleton.armature, slot, list, mesh);
    if (!removed) {
      flash('删除失败：网格至少需保留 3 个顶点');
      return;
    }
    setSelectedMeshVertices(new Set());
    refresh();
    flash(`已删除 ${list.length} 个网格顶点`);
  }, [editNativeTopology, flash, meshEditSlot, playerRef, pushHistory, refresh, requireSetupMode, selectedMeshVertices]);

  const addMeshVertexAt = useCallback((slot: string, a: number, b: number, t: number) => {
    if (!assertWritable('addMeshVertexAt')) return;
    if (!requireSetupMode('添加网格点')) return;
    const current = playerRef.current;
    if (!current) return;
    const mesh = findMeshForPlayer(current, slot);
    if (!mesh) return;
    if (!current.nativeSpine) pushHistory();
    const index = current.nativeSpine ? editNativeTopology(current, slot, { kind: 'edge', a, b, t })?.vertex ?? null
      : addMeshVertexOnEdge(current.skeleton.armature, slot, a, b, t, {
      bindWorld: (bone) => current.skeleton.bindWorld[bone] ?? null,
    }, mesh);
    if (index === null) {
      flash('加点失败：这条边不属于任何三角形');
      return;
    }
    setSelectedMeshVertices(new Set([index]));
    refresh();
    flash('已在 ' + slot + ' 的边 ' + a + '–' + b + ' 上插入顶点 ' + index);
  }, [editNativeTopology, flash, playerRef, pushHistory, refresh, requireSetupMode]);

  const addMeshVertexInside = useCallback((slot: string, x: number, y: number) => {
    if (!assertWritable('addMeshVertexInside')) return;
    if (!requireSetupMode('添加网格点')) return;
    const current = playerRef.current;
    if (!current) return;
    const mesh = findMeshForPlayer(current, slot);
    if (!mesh) return;
    if (!current.nativeSpine) pushHistory();
    const index = current.nativeSpine ? editNativeTopology(current, slot, { kind: 'inside', x, y })?.vertex ?? null
      : addMeshVertexInsideTriangle(current.skeleton.armature, slot, x, y, {
      bindWorld: (bone) => current.skeleton.bindWorld[bone] ?? null,
    }, mesh);
    if (index === null) {
      flash('加点失败：点击位置不在网格三角形内');
      return;
    }
    setSelectedMeshVertices(new Set([index]));
    refresh();
    flash(`已在 ${slot} 内部插入顶点 ${index}`);
  }, [editNativeTopology, flash, playerRef, pushHistory, refresh, requireSetupMode]);

  const toggleMeshLine = useCallback((slot: string, a: number, b: number) => {
    if (!assertWritable('toggleMeshLine')) return;
    if (!requireSetupMode('添加边线')) return;
    const current = playerRef.current;
    if (!current) return;
    if (current.nativeSpine) {
      if (editNativeTopology(current, slot, { kind: 'connect', a, b })) flash(`已更新 ${slot} 的约束边`);
      setSelectedMeshVertices(new Set());
      return;
    }
    const mesh = findMeshForPlayer(current, slot);
    if (!mesh || isBakedMesh(mesh)) {
      flash('该网格是 dbbin 二进制形态，边线数据不在二进制里（官方写出器会清空），请用 JSON / .dbproj 保存');
      return;
    }
    const existing = findUserEdgeIndex(mesh, a, b);
    if (existing < 0) {
      const count = meshVertexCount(mesh);
      if (a < 0 || b < 0 || a >= count || b >= count || a === b) {
        flash('边线端点无效');
        return;
      }
    }
    pushHistory();
    const ok = existing >= 0
      ? removeUserEdge(current.skeleton.armature, slot, a, b, mesh)
      : constrainMeshEdge(current.skeleton.armature, slot, a, b, mesh);
    if (!ok) {
      flash('边线操作失败');
      return;
    }
    refresh();
    flash(existing >= 0 ? '已解除约束边 ' + a + '–' + b : '已连接约束边 ' + a + '–' + b);
  }, [editNativeTopology, flash, playerRef, pushHistory, refresh, requireSetupMode]);

  const openMeshEditor = useCallback((slotOverride?: string) => {
    const current = playerRef.current;
    if (!current?.nativeSpine && !requireSetupMode('编辑网格')) return;
    if (current?.skeleton.armature.spineSource?.format === 'skel') return;
    const target = typeof slotOverride === 'string' ? slotOverride : selectedSlot;
    if (!current || !target) { flash('编辑网格：先选中一个网格插槽'); return; }
    const slot = current.skeleton.slots.find((entry) => entry.name === target);
    const display = current.skeleton.skinSlots.get(target)?.display?.[slot?.displayIndex ?? 0];
    if (!isMeshDisplay(display)) { flash('编辑网格：选中的显示对象不是网格（先「转为网格并编辑」）'); return; }
    setMeshEditSlot(target);
    setMeshEditMode(true);
    setSelectedMeshVertices(new Set());
    setFfdMode(editModeRef.current === 'animation');
    setTool('mesh');
  }, [editModeRef, flash, playerRef, requireSetupMode, selectedSlot, setTool]);

  const closeMeshEditor = useCallback(() => {
    setMeshEditMode(false);
    setMeshEditSlot(null);
    setSelectedMeshVertices(new Set());
    setWeightVertex(null);
  }, []);

  const toggleMeshEditor = useCallback(() => {
    if (meshEditMode) closeMeshEditor();
    else openMeshEditor();
  }, [closeMeshEditor, meshEditMode, openMeshEditor]);

  const resetMeshSelection = useCallback(() => {
    if (!assertWritable('resetMeshSelection')) return;
    if (!requireSetupMode('重置网格')) return;
    const current = playerRef.current;
    const target = selectedSlot;
    if (!current || !target) { flash('重置网格：先选中一个网格插槽'); return; }
    if (outlineRollbackRef.current) {
      const pre = outlineRollbackRef.current.snapshot;
      outlineRollbackRef.current = null;
      restoreArmature(current, pre);
      setTool('mesh');
    }
    const slot = current.skeleton.slots.find((entry) => entry.name === target);
    const display = current.skeleton.skinSlots.get(target)?.display?.[slot?.displayIndex ?? 0];
    if (!display || !isMeshDisplay(display)) { flash('重置网格：选中的显示对象不是网格'); return; }
    const regionName = display.path ?? display.name;
    const region = regionName ? current.atlas?.byName.get(regionName) : undefined;
    if (!region) { flash('重置网格：这个显示对象没有可用的图片区域'); return; }
    if (current.nativeSpine) {
      const issue = spineMeshTopologyIssue(current, target);
      if (issue) { flash(issue); return; }
      setConfirmAsk({
        title: '重置网格',
        message: '重置会替换当前网格，并清除它的骨骼权重及变形关键帧。可撤销。',
        confirmLabel: '重置', tone: 'danger',
        onConfirm: () => {
          if (playerRef.current !== current) return;
          const { width, height } = region;
          const mesh = buildMeshFromOutline([[0, 0], [width, 0], [width, height], [0, height]], region);
          if (editNativeTopology(current, target, { kind: 'rebuild', mesh })) {
            setSelectedMeshVertices(new Set());
            flash('已重置 Spine 网格（4 个顶点，2 个三角形）');
          } else flash('重置网格失败：原贴图坐标无法映射到网格');
        },
      });
      return;
    }
    if (isDefaultRectMesh(display, region)) {
      setModelVersion((value) => value + 1);
      refresh();
      flash('重置网格：已经是默认矩形');
      return;
    }
    setConfirmAsk({
      title: '重置网格',
      message: '重置网格会删除当前选中图片上所有已添加的网格点，您确定要重置吗？',
      confirmLabel: '重置',
      tone: 'danger',
      onConfirm: () => {
        const active = playerRef.current;
        if (!active) return;
        pushHistory();
        if (!resetMeshGeometry(active.skeleton.armature, target, region)) { flash('重置网格失败（dbbin 二进制形态不支持）'); return; }
        setSelectedMeshVertices(new Set());
        for (const animation of active.skeleton.armature.animation ?? []) {
          animation.ffd = (animation.ffd ?? []).filter((track) => track.slot !== target);
        }
        active.rebuildSkeleton();
        setModelVersion((value) => value + 1);
        refresh();
        flash('已重置网格：' + target + ' → 4 个顶点 / 2 个三角形');
      },
    });
  }, [editNativeTopology, flash, playerRef, pushHistory, refresh, requireSetupMode, selectedSlot, setConfirmAsk, setModelVersion, setTool]);

  /** 属性面板「网格」复选框：开启 = 图片转 4 角点网格；关闭 = 恢复普通插槽图片。 */
  const setMeshEnabled = useCallback((enabled: boolean) => {
    if (!assertWritable('setMeshEnabled')) return;
    if (!requireArmatureMode(enabled ? '开启网格' : '关闭网格')) return;
    const current = playerRef.current;
    const target = selectedSlot;
    if (!current || !target) { flash('网格：先选中一个插槽'); return; }
    const slot = current.skeleton.slots.find((entry) => entry.name === target);
    const display = current.skeleton.skinSlots.get(target)?.display?.[slot?.displayIndex ?? 0];
    if (!display) { flash('网格：这个插槽没有显示对象'); return; }
    const isMesh = isMeshDisplay(display);
    if (enabled === isMesh) return;
    const regionName = display.path ?? display.name;
    const region = regionName ? current.atlas?.byName.get(regionName) : undefined;
    if (enabled) {
      if (!region) { flash('开启网格：这个显示对象没有可用的图片区域'); return; }
      pushHistory();
      if (!convertImageToMesh(display, region)) { flash('开启网格：只有图片可以转为网格'); return; }
      current.rebuildSkeleton();
      setModelVersion((value) => value + 1);
      refresh();
      flash('已开启网格：' + target + '（4 个顶点，可点「编辑网格」编辑）');
      return;
    }
    const hasFfd = (current.skeleton.armature.animation ?? []).some((anim) => (anim.ffd ?? []).some((t) => t.slot === target));
    const commit = () => {
      if (playerRef.current !== current) return;
      if (meshEditMode) closeMeshEditor();
      pushHistory();
      convertMeshToImage(display);
      for (const animation of current.skeleton.armature.animation ?? []) {
        animation.ffd = (animation.ffd ?? []).filter((track) => track.slot !== target);
      }
      setSelectedMeshVertices(new Set());
      current.rebuildSkeleton();
      setModelVersion((value) => value + 1);
      refresh();
      flash('已关闭网格：' + target + ' → 普通图片');
    };
    if ((region && !isDefaultRectMesh(display, region)) || (display.weights?.length ?? 0) > 0 || hasFfd) {
      setConfirmAsk({
        title: '关闭网格',
        message: '关闭网格会删除当前图片上所有网格点、绑定的骨骼权重与 FFD 关键帧，恢复为普通插槽图片（支持 Ctrl+Z 撤销），确定关闭吗？',
        confirmLabel: '关闭',
        tone: 'warn',
        onConfirm: commit,
      });
      return;
    }
    commit();
  }, [closeMeshEditor, flash, meshEditMode, playerRef, pushHistory, refresh, requireArmatureMode, selectedSlot, setConfirmAsk, setModelVersion]);

  const meshEditModeRef = useRef(meshEditMode);
  meshEditModeRef.current = meshEditMode;
  const meshEditSlotRef = useRef(meshEditSlot);
  meshEditSlotRef.current = meshEditSlot;
  const outlineRestoreDeformRef = useRef(false);
  const outlineArmedRef = useRef(false);
  const outlineRollbackRef = useRef<{ slot: string; snapshot: string } | null>(null);

  const rollbackOutlineRedraw = useCallback((quiet = false) => {
    const pending = outlineRollbackRef.current;
    if (!pending) return;
    outlineRollbackRef.current = null;
    const active = playerRef.current;
    if (!active) return;
    restoreArmature(active, pending.snapshot);
    setSelectedMeshVertices(new Set());
    setModelVersion((value) => value + 1);
    refresh();
    if (!quiet) flash('已取消重绘轮廓，已恢复原网格');
  }, [flash, playerRef, refresh, setModelVersion]);

  useEffect(() => {
    if (!meshEditMode) return;
    if (meshEditSlot && selectedSlot !== meshEditSlot) closeMeshEditor();
  }, [meshEditMode, meshEditSlot, selectedSlot, closeMeshEditor]);

  useEffect(() => {
    if (!meshEditMode) return;
    if (!MESH_EDIT_TOOLS.includes(tool)) closeMeshEditor();
  }, [meshEditMode, tool, closeMeshEditor]);

  useEffect(() => {
    if (!meshEditMode) {
      outlineArmedRef.current = false;
      rollbackOutlineRedraw();
      return;
    }
    if (tool === 'meshOutline') {
      if (!requireSetupMode('重绘网格边线')) { setTool('mesh'); return; }
      if (outlineArmedRef.current) return;
      const current = playerRef.current;
      const name = meshEditSlotRef.current ?? selectedSlot;
      if (current?.nativeSpine && name) {
        const issue = spineMeshTopologyIssue(current, name);
        if (issue) { flash(issue); setTool('mesh'); return; }
      }
      outlineArmedRef.current = true;
      setConfirmAsk({
        title: '重绘网格边线',
        message: '重绘网格边线会删除当前选中图片上所有已添加的网格点，删除所有绑定的骨骼权重，并删除相对应的时间轴关键帧，您确定要手动重绘网格边线吗？',
        confirmLabel: '确定',
        tone: 'warn',
        onConfirm: () => {
          if (ffdMode) { outlineRestoreDeformRef.current = true; setFfdMode(false); }
          const active = playerRef.current;
          const target = meshEditSlotRef.current ?? selectedSlot;
          if (!active || !target) return;
          if (active.nativeSpine) { flash('沿图片绘制轮廓，点回起点后应用'); return; }
          const snap = snapshotArmature(active);
          if (snap && clearMeshGeometry(active.skeleton.armature, target)) {
            outlineRollbackRef.current = { slot: target, snapshot: snap };
            setSelectedMeshVertices(new Set());
            active.rebuildSkeleton();
            setModelVersion((value) => value + 1);
            refresh();
            flash('重绘轮廓：已移除原有顶点，请沿图片绘制轮廓并点回起点闭合（右键退点，Esc 取消）');
          }
        },
        onCancel: () => {
          outlineArmedRef.current = false;
          setTool('mesh');
        },
      });
      return;
    }
    if (outlineArmedRef.current) {
      outlineArmedRef.current = false;
      rollbackOutlineRedraw();
      if (outlineRestoreDeformRef.current) { outlineRestoreDeformRef.current = false; setFfdMode(true); }
    }
  }, [tool, meshEditMode, ffdMode, playerRef, refresh, rollbackOutlineRedraw, selectedSlot, setConfirmAsk, setModelVersion, setTool, flash, requireSetupMode]);

  const stageHiddenSlots = useMemo(() => {
    if (!meshEditMode || ffdMode || !meshEditSlot || !player) return hiddenSlots;
    const next = new Set(hiddenSlots);
    for (const slot of player.skeleton.slots) {
      if (slot.name !== meshEditSlot) next.add(slot.name);
    }
    return next;
  }, [hiddenSlots, meshEditMode, ffdMode, meshEditSlot, player]);

  const stageShowBones = boneVisibleFilter && !(meshEditMode && !ffdMode);

  const meshEditStats = useMemo(() => {
    if (!meshEditSlot || !player) return { vertices: 0, triangles: 0 };
    const slot = player.skeleton.slots.find((entry) => entry.name === meshEditSlot);
    const display = player.skeleton.skinSlots.get(meshEditSlot)?.display?.[slot?.displayIndex ?? 0];
    return {
      vertices: Math.floor((display?.vertices?.length ?? 0) / 2),
      triangles: Math.floor((display?.triangles?.length ?? 0) / 3),
    };
  }, [meshEditSlot, player, version]);

  const addWeightBone = useCallback((bone: string) => {
    if (!assertWritable('addWeightBone')) return;
    const target = selectedSlot;
    const current = playerRef.current;
    if (!target || !current) return;
    if (!requireArmatureMode('添加绑定骨骼')) return;
    if (meshWeightBones(current.skeleton.armature, target, findMeshForPlayer(current, target)).includes(bone)) {
      flash(`${bone} 已在权重列表里`);
      return;
    }
    if (!runSlotEdit((p) => addMeshWeightBone(p.skeleton.armature, target, bone, findMeshForPlayer(p, target)))) {
      setNotice(`${bone} 无法绑定（当前槽位不是网格，或找不到这根骨骼）。`);
      return;
    }
    flash(`已绑定 ${bone}（权重 0）`);
  }, [flash, playerRef, requireArmatureMode, runSlotEdit, selectedSlot, setNotice]);

  const removeWeightBone = useCallback((bone: string) => {
    const target = selectedSlot;
    if (!target) return;
    if (!requireArmatureMode('解绑骨骼')) return;
    const run = () => {
      if (!runSlotEdit((p) => removeMeshWeightBone(p.skeleton.armature, target, bone, findMeshForPlayer(p, target)))) {
        setNotice(`${bone} 不在这个网格的权重骨骼列表里。`);
        return;
      }
      flash(`已解绑 ${bone}，其余权重已重新归一化`);
    };
    if (deleteConfirmation) {
      setConfirmAsk({
        title: '解绑骨骼',
        message: `解绑「${bone}」？它在 ${target} 上的顶点权重会被清掉，其余骨骼重新归一化。`,
        confirmLabel: '解绑',
        tone: 'danger',
        onConfirm: run,
      });
      return;
    }
    run();
  }, [deleteConfirmation, flash, requireArmatureMode, runSlotEdit, selectedSlot, setConfirmAsk, setNotice]);

  const weldAllJoints = useCallback(() => {
    if (!assertWritable('weldJoints')) return;
    if (!requireArmatureMode('焊接关节')) return;
    const current = playerRef.current;
    if (!current) return;
    const before = snapshotArmature(current);
    const out = weldAllWeights(current.skeleton.armature, { band: 16, lateral: 60 });
    const n = Object.values(out).reduce((a, b) => a + b, 0);
    if (!n) { flash('焊接关节：没有找到跨关节的加权网格（先给关节两侧的部件建网格并自动权重）'); return; }
    pushHistory(before);
    current.rebuildSkeleton();
    current.applyPose();
    setModelVersion((value) => value + 1);
    refresh();
    flash(`焊接关节：${Object.keys(out).length} 个网格 / ${n} 个顶点改成关节平滑权重`);
  }, [flash, playerRef, pushHistory, refresh, requireArmatureMode, setModelVersion]);

  const autoWeightSelection = useCallback(() => {
    if (!requireArmatureMode('自动权重')) return;
    const current = playerRef.current;
    if (!current || !selectedSlot) return;
    const before = snapshotArmature(current);
    const result = autoWeightMesh(current, selectedSlot);
    if (result.vertices === 0) {
      flash(`自动权重：${result.skipped ?? '没有可重算的顶点'}`);
      return;
    }
    pushHistory(before);
    setModelVersion((value) => value + 1);
    refresh();
    flash(`自动权重：${result.vertices} 个顶点 / ${result.bones} 根内部骨骼`);
  }, [flash, playerRef, pushHistory, refresh, requireArmatureMode, selectedSlot, setModelVersion]);

  const autoOutlineSelection = useCallback(async (density: number, options: { slot?: string; openEditor?: boolean } = {}) => {
    if (!assertWritable('autoOutlineSelection')) return;
    if (!requireSetupMode('自动生成边线')) return;
    const current = playerRef.current;
    const target = options.slot ?? selectedSlot;
    if (!current || !target || !atlasUrl) return;
    const slot = current.skeleton.slots.find((entry) => entry.name === target);
    const displayIndex = slot?.displayIndex ?? 0;
    const display = current.skeleton.skinSlots.get(target)?.display?.[displayIndex];
    const regionName = display?.path ?? display?.name;
    const region = regionName ? current.atlas?.byName.get(regionName) : undefined;
    if (!display || !region) { flash('自动生成边线：这个显示对象没有可用的图片区域'); return; }
    if (current.nativeSpine) {
      const issue = spineMeshTopologyIssue(current, target);
      if (issue) { flash(issue); return; }
    }
    const hasWeightsOrFfd = isMeshDisplay(display) && (
      (display.weights?.length ?? 0) > 0
      || (current.nativeSpine ? spineMeshHasDeform(current, target)
        : (current.skeleton.armature.animation ?? []).some((anim) => (anim.ffd ?? []).some((t) => t.slot === target)))
    );
    const run = async () => {
      if (playerRef.current !== current) return;
      if (current.nativeSpine) {
        const armature = current.skeleton.armature;
        const editVersion = armature.spineSource?.editVersion;
        try {
          const page = await decodeImageFileInBrowser(await (await fetch(atlasUrl)).blob());
          if (playerRef.current !== current || current.skeleton.armature !== armature || armature.spineSource?.editVersion !== editVersion ||
              current.skeleton.slots.find((item) => item.name === target)?.displayIndex !== displayIndex) return;
          const raster = extractSpineRegion(page, { ...region, frameWidth: region.width, frameHeight: region.height, frameX: 0, frameY: 0 });
          const alpha = Uint8Array.from({ length: raster.width * raster.height }, (_, i) => raster.rgba[i * 4 + 3]);
          const points = outlineFromAlpha(alpha, raster.width, raster.height, DENSITY_THRESHOLDS[density - 1] ?? 0.5);
          const mesh = buildMeshFromOutline(points, region, { interiorDensity: meshInteriorPoints ? density : 0, padding: 1.5 });
          const result = editNativeTopology(current, target, { kind: 'rebuild', mesh });
          if (!result) { flash('自动生成失败：贴图轮廓无法形成有效网格'); return; }
          setSelectedMeshVertices(new Set());
          if (options.openEditor) { setMeshEditMode(true); setMeshEditSlot(target); setFfdMode(false); setTool('mesh'); }
          flash(`已重建 Spine 网格（${result.vertices} 个顶点，${result.faces} 个三角形）`);
        } catch { flash('自动生成边线：图集图片读不出来'); }
        return;
      }
      const image = new Image();
      image.src = atlasUrl;
      try { await image.decode(); } catch { flash('自动生成边线：图集图片读不出来'); return; }
      const canvas = document.createElement('canvas');
      canvas.width = region.width;
      canvas.height = region.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) { flash('自动生成边线：拿不到画布上下文'); return; }
      ctx.drawImage(image, region.x, region.y, region.width, region.height, 0, 0, region.width, region.height);
      const rgba = ctx.getImageData(0, 0, region.width, region.height).data;
      const alpha = new Uint8Array(region.width * region.height);
      for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[i * 4 + 3];

      const points = outlineFromAlpha(alpha, region.width, region.height, DENSITY_THRESHOLDS[density - 1] ?? 0.5);
      if (points.length < 3) { flash('自动生成边线：没有从图片里找到轮廓'); return; }
      const built = buildMeshFromOutline(points, region, {
        interiorDensity: meshInteriorPoints ? density : 0,
        padding: 1.5,
      });
      if (built.triangles.length < 3) { flash('自动生成边线：三角化失败'); return; }

      const preSnapshot = outlineRollbackRef.current?.snapshot ?? null;
      outlineRollbackRef.current = null;
      pushHistory(preSnapshot);
      display.type = 'mesh';
      display.vertices = built.vertices;
      display.uvs = built.uvs;
      display.triangles = built.triangles;
      display.edges = built.edges;
      display.userEdges = [];
      delete display.weights;
      delete display.bindOffsets;
      delete display.bonePose;
      delete display.weightBones;
      delete display.slotPose;
      delete display.offset;
      for (const animation of current.skeleton.armature.animation ?? []) {
        animation.ffd = (animation.ffd ?? []).filter((track) => track.slot !== target);
      }
      setSelectedMeshVertices(new Set());
      current.rebuildSkeleton();
      setModelVersion((value) => value + 1);
      refresh();
      if (options.openEditor || tool === 'meshOutline') {
        if (options.openEditor) {
          setMeshEditSlot(target);
          setMeshEditMode(true);
          setFfdMode(false);
        }
        setTool('mesh');
      }
      const vertCount = Math.floor(built.vertices.length / 2);
      flash(`自动生成网格：${vertCount} 个顶点 / ${built.triangles.length / 3} 个三角形（密度 ${density}）`);
    };
    if (hasWeightsOrFfd) {
      setConfirmAsk({
        title: '自动生成网格边线',
        message: '自动生成网格边线会替换当前网格并清空已绑定的骨骼权重与 FFD 关键帧（支持 Ctrl+Z 撤销），确定继续吗？',
        confirmLabel: '继续',
        tone: 'warn',
        onConfirm: () => { void run(); },
      });
      return;
    }
    await run();
  }, [atlasUrl, editNativeTopology, flash, meshInteriorPoints, playerRef, pushHistory, refresh, requireSetupMode, selectedSlot, setConfirmAsk, setModelVersion, setTool, tool]);

  const completeOutline = useCallback((points: Array<{ x: number; y: number }>) => {
    if (!assertWritable('completeOutline')) return;
    if (!requireSetupMode('重绘网格边线')) return;
    const current = playerRef.current;
    const targetSlot = meshEditSlotRef.current ?? selectedSlot;
    if (!current || !targetSlot || points.length < 3) return;
    const slot = current.skeleton.slots.find((entry) => entry.name === targetSlot);
    const displayIndex = slot?.displayIndex ?? 0;
    const display = current.skeleton.skinSlots.get(targetSlot)?.display?.[displayIndex];
    if (!display) { flash('重绘：这个槽位没有显示对象'); return; }

    if (display.type === 'boundingBox' || display.type === 3) {
      const m = slot && slot.parentBone >= 0 ? current.skeleton.bones[slot.parentBone].world : [1, 0, 0, 1, 0, 0];
      const det = m[0] * m[3] - m[1] * m[2] || 1;
      const local: Array<[number, number]> = points.map((p) => [
        (m[3] * (p.x - m[4]) - m[2] * (p.y - m[5])) / det,
        (m[0] * (p.y - m[5]) - m[1] * (p.x - m[4])) / det,
      ]);
      setConfirmAsk({
        title: '重绘边界框',
        message: '重绘网格边线会删除当前选中图片上所有已添加的网格点，删除所有绑定的骨骼权重，并删除相对应的时间轴关键帧，您确定要手动重绘网格边线吗？',
        confirmLabel: '确定',
        tone: 'warn',
        onConfirm: () => {
          if (playerRef.current !== current) return;
          pushHistory();
          writeBoundingBox(current.skeleton.armature, targetSlot, local.flat());
          current.rebuildSkeleton();
          setModelVersion((value) => value + 1);
          refresh();
          flash(`边界框重新画：${local.length} 个顶点`);
        },
      });
      return;
    }

    const regionName = display.path ?? display.name;
    const region = regionName ? current.atlas?.byName.get(regionName) : undefined;
    if (!region) { flash('重绘网格边线：这个显示对象没有可用的图片区域'); return; }
    if (current.nativeSpine) {
      const pixels: Array<[number, number]> = [];
      for (const point of points) {
        const uv = spineMeshOutlineUv(current, targetSlot, point.x, point.y);
        if (!uv) { flash('重绘失败：无法映射原网格贴图坐标'); return; }
        pixels.push([uv[0] * region.width, uv[1] * region.height]);
      }
      if (outlineSelfIntersects(pixels)) { flash('重绘失败：轮廓存在自交'); return; }
      const applyOutline = () => {
        if (playerRef.current !== current) return;
        const result = editNativeTopology(current, targetSlot, { kind: 'rebuild', mesh: buildMeshFromOutline(pixels, region) });
        if (!result) { flash('重绘失败：轮廓无法形成有效网格'); return; }
        setSelectedMeshVertices(new Set());
        setTool('mesh');
        flash(`已重绘 Spine 网格（${result.vertices} 个顶点，${result.faces} 个三角形）`);
      };
      if (meshEditModeRef.current) applyOutline();
      else setConfirmAsk({ title: '重绘网格边线', message: '重绘会替换当前网格并清除它的权重及变形关键帧。可撤销。',
        confirmLabel: '重绘', tone: 'warn', onConfirm: applyOutline });
      return;
    }

    // 必须逆变换完整的「骨骼世界 × display.transform（含编辑期覆盖）」——
    // 只逆父骨骼会漏掉 display.transform 的平移/旋转/缩放，导致 UV 越界采到图集其他部位且顶点二次偏移。
    const worldMat = slotDisplayWorld(current.skeleton, targetSlot)
      ?? (slot && slot.parentBone >= 0 ? current.skeleton.bones[slot.parentBone].world : [1, 0, 0, 1, 0, 0]);
    const invWorld = invert(worldMat);
    const origin = isMeshDisplay(display)
      ? { x: region.width / 2, y: region.height / 2 }
      : displayPivotOffset(display, region);

    const commitMesh = () => {
      if (playerRef.current !== current) return;
      const pixels: Array<[number, number]> = [];
      for (const p of points) {
        const [lx, ly] = apply(invWorld, p.x, p.y);
        const px = Math.max(0, Math.min(region.width, lx + origin.x));
        const py = Math.max(0, Math.min(region.height, ly + origin.y));
        const prev = pixels[pixels.length - 1];
        if (prev && Math.hypot(px - prev[0], py - prev[1]) < 0.5) continue;
        pixels.push([px, py]);
      }
      if (pixels.length > 1) {
        const first = pixels[0];
        const last = pixels[pixels.length - 1];
        if (Math.hypot(last[0] - first[0], last[1] - first[1]) < 0.5) pixels.pop();
      }
      if (pixels.length < 3) { flash('重绘网格边线：至少需要 3 个不重合的轮廓顶点'); return; }
      if (outlineSelfIntersects(pixels)) { flash('重绘网格边线：轮廓线存在自交，请重新绘制'); return; }
      const built = buildMeshFromOutline(pixels, region);
      if (built.triangles.length < 3) { flash('重绘网格边线：三角化失败（点太密或共线）'); return; }

      const preSnapshot = outlineRollbackRef.current?.snapshot ?? null;
      outlineRollbackRef.current = null;
      pushHistory(preSnapshot);
      display.type = 'mesh';
      display.vertices = built.vertices;
      display.uvs = built.uvs;
      display.triangles = built.triangles;
      display.edges = built.edges;
      display.userEdges = [];
      delete display.weights;
      delete display.bindOffsets;
      delete display.bonePose;
      delete display.weightBones;
      delete display.slotPose;
      delete display.offset;
      for (const animation of current.skeleton.armature.animation ?? []) {
        animation.ffd = (animation.ffd ?? []).filter((track) => track.slot !== targetSlot);
      }
      setSelectedMeshVertices(new Set());
      current.rebuildSkeleton();
      setModelVersion((value) => value + 1);
      refresh();
      if (meshEditModeRef.current) setTool('mesh');
      const vertCount = Math.floor(built.vertices.length / 2);
      flash(`重绘网格边线：${vertCount} 个顶点 / ${built.triangles.length / 3} 个三角形`);
    };

    if (!meshEditModeRef.current) {
      setConfirmAsk({
        title: '重绘网格边线',
        message: '重绘网格边线会删除当前选中图片上所有已添加的网格点，删除所有绑定的骨骼权重，并删除相对应的时间轴关键帧，您确定要手动重绘网格边线吗？',
        confirmLabel: '确定',
        tone: 'warn',
        onConfirm: commitMesh,
      });
      return;
    }
    commitMesh();
  }, [editNativeTopology, flash, playerRef, pushHistory, refresh, requireSetupMode, selectedSlot, setConfirmAsk, setModelVersion, setTool]);

  const moveFfdVertex = useCallback((slot: string, vertex: number, dx: number, dy: number) => {
    if (!assertWritable('moveFfdVertex')) return;
    const current = playerRef.current;
    if (!current || !current.animation) {
      flash('FFD 需要先选中一个动画');
      return;
    }
    if (current.nativeSpine) {
      if (changeSpineMeshDeform(current, slot, { vertex, dx, dy })) {
        setModelVersion((value) => value + 1);
        refresh();
      }
      return;
    }
    const mesh = findMeshForPlayer(current, slot);
    if (!mesh) return;
    if (!setFfdVertex(current.animation, slot, current.position, vertex, dx, dy, meshVertexCount(mesh), {
      display: mesh, skinName: current.skeleton.skinName,
    })) return;
    refresh();
  }, [flash, playerRef, refresh, setModelVersion]);

  return {
    weightVertex,
    setWeightVertex,
    ffdMode,
    setFfdMode,
    meshDensity,
    setMeshDensity,
    meshEditMode,
    setMeshEditMode,
    meshEditSlot,
    setMeshEditSlot,
    selectedMeshVertices,
    setSelectedMeshVertices,
    meshUvLinked,
    setMeshUvLinked,
    meshInteriorPoints,
    setMeshInteriorPoints,
    weightBonePick,
    setWeightBonePick,
    paintWeight,
    clearWeightVertex,
    setWeightShare,
    dragMeshVertex,
    dropMeshVertex,
    deleteSelectedMeshVertices,
    addMeshVertexAt,
    addMeshVertexInside,
    toggleMeshLine,
    openMeshEditor,
    closeMeshEditor,
    toggleMeshEditor,
    resetMeshSelection,
    setMeshEnabled,
    stageHiddenSlots,
    stageShowBones,
    meshEditStats,
    meshEditVertexCount: meshEditStats.vertices,
    addWeightBone,
    removeWeightBone,
    weldAllJoints,
    autoWeightSelection,
    autoOutlineSelection,
    completeOutline,
    moveFfdVertex,
  };
}
