import {
  useCallback,
  type Dispatch,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { AlphaMask } from '../../core/alphaHit';
import { effectiveTransform } from '../../core/editing';
import { captureGroupSnapshot, computeSelectionGizmo } from '../../core/multiTransform';
import { selectInMarquee, worldRectFromScreen } from '../../core/stageMarquee';
import { findMesh, readMesh } from '../../core/meshEdit';
import type { Player } from '../../core/player';
import type { RenderItem } from '../../core/runtime/skeleton';
import { readSlotDisplayTransform, slotCenterLocal, slotPoseEditable, slotVisualCenter } from '../../core/slotPose';
import type { ToolId } from '../chrome';
import {
  buildSlotOutlineGeometry,
  computeBoneGeometry,
  pickBoneAt,
  pickMeshEdgeAt,
  pickMeshLocalInsideAt,
  pickSlotAt,
  pickUserEdgeAt,
  pickWeightVertex,
} from './stagePicking';
import {
  handleStagePointerDown,
  handleStagePointerMove,
  type StagePointerContext,
} from './stagePointerHandlers';
import {
  invertLinear,
  WEIGHT_PIE_HIT,
  type StageDragState,
  type StageGizmoKind,
  type StageStateSnapshot,
} from './stageTypes';

export interface UseStagePointerParams {
  hostRef: RefObject<HTMLDivElement>;
  itemsRef: MutableRefObject<RenderItem[]>;
  panRef: MutableRefObject<{ x: number; y: number }>;
  scaleRef: MutableRefObject<number>;
  alphaMaskRef: MutableRefObject<AlphaMask | null>;
  dragRef: MutableRefObject<StageDragState | null>;
  suppressContextMenuRef: MutableRefObject<boolean>;
  stateRef: MutableRefObject<StageStateSnapshot>;
  hiddenBonesRef: MutableRefObject<Set<string>>;
  lockedSlotsRef: MutableRefObject<Set<string>>;
  weightVertexRef: MutableRefObject<number | null>;
  hoverWeightRef: MutableRefObject<number | null>;
  pendingVertexRef: MutableRefObject<{ slot: string; vertex: number } | null>;
  hoverUserEdgeRef: MutableRefObject<{ slot: string; index: number } | null>;
  outlinePointsRef: MutableRefObject<Array<{ x: number; y: number }>>;
  externalHoverRef: MutableRefObject<{ kind: 'bone' | 'slot'; name: string } | null>;
  hoverEdgeRef: MutableRefObject<{ slot: string; index: number; a: number; b: number; t: number; wx: number; wy: number } | null>;
  hoverMeshVertexRef: MutableRefObject<{ slot: string; vertex: number } | null>;
  connectTargetRef: MutableRefObject<{ slot: string; vertex: number } | null>;
  meshMarqueeRef: MutableRefObject<[number, number, number, number] | null>;
  cursorWorldRef: MutableRefObject<{ x: number; y: number } | null>;
  meshEditSlotRef: MutableRefObject<string | null>;
  selectedMeshVerticesRef: MutableRefObject<Set<number>>;
  createPreview: MutableRefObject<{ x: number; y: number } | null>;
  createFrom: MutableRefObject<{ x: number; y: number } | null>;
  marquee: { x0: number; y0: number; x1: number; y1: number } | null;
  setMarquee: Dispatch<SetStateAction<{ x0: number; y0: number; x1: number; y1: number } | null>>;
  setHoverBone: Dispatch<SetStateAction<string | null>>;
  setHoverSlot: Dispatch<SetStateAction<string | null>>;
  outlinePick: { slot: string; kind: 'vertex' | 'edge'; vertices: number[] } | null;
  setOutlinePick: Dispatch<SetStateAction<{ slot: string; kind: 'vertex' | 'edge'; vertices: number[] } | null>>;
  setMeshPointerKind: Dispatch<SetStateAction<'default' | 'move' | 'crosshair'>>;
  setWeightPointer: Dispatch<SetStateAction<boolean>>;
  tool: ToolId;
  onPaintWeight?: (slot: string, vertex: number) => void;
  onSelectBone: (name: string | null) => void;
  onStageContextMenu?: (info: { x: number; y: number; bone: string | null; slot: string | null }) => void;
  bumpCamera: () => void;
}

export function useStagePointer(params: UseStagePointerParams) {
  const {
    hostRef, itemsRef, panRef, scaleRef, alphaMaskRef, dragRef, suppressContextMenuRef,
    stateRef, hiddenBonesRef, lockedSlotsRef, weightVertexRef, hoverWeightRef,
    pendingVertexRef, hoverUserEdgeRef, outlinePointsRef, externalHoverRef,
    hoverEdgeRef, hoverMeshVertexRef, connectTargetRef, meshMarqueeRef, cursorWorldRef,
    meshEditSlotRef, selectedMeshVerticesRef, createPreview, createFrom,
    marquee, setMarquee, setHoverBone, setHoverSlot, outlinePick, setOutlinePick,
    setMeshPointerKind, setWeightPointer, tool, onPaintWeight, onSelectBone,
    onStageContextMenu, bumpCamera,
  } = params;

  const boneGeometry = useCallback((current: Player) => computeBoneGeometry(
    current,
    stateRef.current.selectedBones,
    null,
    externalHoverRef.current,
    hiddenBonesRef.current,
  ), [externalHoverRef, hiddenBonesRef, stateRef]);

  const pickWeight = useCallback((clientX: number, clientY: number, reach = 14, onlySlot?: string | null) => {
    const rect = hostRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return pickWeightVertex(rect, itemsRef.current, scaleRef.current, panRef.current, clientX, clientY, reach, onlySlot);
  }, [hostRef, itemsRef, panRef, scaleRef]);

  const pickMeshEdge = useCallback((clientX: number, clientY: number, onlySlot?: string | null) => {
    const rect = hostRef.current?.getBoundingClientRect();
    const current = stateRef.current.player;
    if (!rect || !current) return null;
    return pickMeshEdgeAt(rect, itemsRef.current, current, scaleRef.current, panRef.current, clientX, clientY, onlySlot);
  }, [hostRef, itemsRef, panRef, scaleRef, stateRef]);

  const pickMeshLocalInside = useCallback((clientX: number, clientY: number, onlySlot?: string | null) => {
    const rect = hostRef.current?.getBoundingClientRect();
    const current = stateRef.current.player;
    if (!rect || !current) return null;
    return pickMeshLocalInsideAt(rect, itemsRef.current, current, scaleRef.current, panRef.current, clientX, clientY, onlySlot);
  }, [hostRef, itemsRef, panRef, scaleRef, stateRef]);

  const pickUserEdge = useCallback((clientX: number, clientY: number, onlySlot?: string | null) => {
    const rect = hostRef.current?.getBoundingClientRect();
    const current = stateRef.current.player;
    if (!rect || !current) return null;
    return pickUserEdgeAt(rect, itemsRef.current, current, scaleRef.current, panRef.current, clientX, clientY, onlySlot);
  }, [hostRef, itemsRef, panRef, scaleRef, stateRef]);

  const pick = useCallback((clientX: number, clientY: number): string | null => {
    const rect = hostRef.current?.getBoundingClientRect();
    const current = stateRef.current.player;
    if (!rect || !current) return null;
    const { joints } = boneGeometry(current);
    return pickBoneAt(
      rect, current, scaleRef.current, panRef.current, clientX, clientY,
      stateRef.current.lockedBones ?? new Set<string>(),
      hiddenBonesRef.current,
      !!stateRef.current.disableBonePick || !stateRef.current.showBones,
      joints,
    );
  }, [boneGeometry, hiddenBonesRef, hostRef, panRef, scaleRef, stateRef]);

  const pickSlot = useCallback((clientX: number, clientY: number): string | null => {
    const rect = hostRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return pickSlotAt(
      rect, itemsRef.current, scaleRef.current, panRef.current, alphaMaskRef.current,
      clientX, clientY, stateRef.current.hiddenSlots ?? new Set<string>(), lockedSlotsRef.current,
    );
  }, [alphaMaskRef, hostRef, itemsRef, lockedSlotsRef, panRef, scaleRef, stateRef]);

  const slotOutlineGeometry = useCallback((slot: string) => {
    const current = stateRef.current.player;
    if (!current) return null;
    return buildSlotOutlineGeometry(current, itemsRef.current, slot);
  }, [itemsRef, stateRef]);

  const toArmature = (clientX: number, clientY: number): { x: number; y: number } => {
    const host = hostRef.current;
    const scaleNow = scaleRef.current || 1;
    if (!host) return { x: 0, y: 0 };
    const rect = host.getBoundingClientRect();
    return {
      x: (clientX - rect.left - panRef.current.x) / scaleNow,
      y: (clientY - rect.top - panRef.current.y) / scaleNow,
    };
  };

  const createGuideFromRuler = (event: ReactPointerEvent<HTMLDivElement>, axis: 'x' | 'y') => {
    const host = hostRef.current;
    const rect = host?.getBoundingClientRect();
    if (!host || !rect) return;
    const stageScale = scaleRef.current || 1;
    const raw = axis === 'x'
      ? (event.clientX - rect.left - panRef.current.x) / stageScale
      : (event.clientY - rect.top - panRef.current.y) / stageScale;
    const pan = axis === 'x' ? panRef.current.x : panRef.current.y;
    const span = axis === 'x' ? rect.width : rect.height;
    const value = Math.min((span - pan) / stageScale, Math.max(-pan / stageScale, raw));
    const next = [...(stateRef.current.guides ?? []), { axis, value: Math.round(value * 100) / 100 }];
    stateRef.current.onGuidesChange?.(next);
    host.setPointerCapture(event.pointerId);
    dragRef.current = {
      mode: 'guide', guide: next.length - 1, guideAxis: axis,
      lastX: event.clientX, lastY: event.clientY, moved: false,
    };
  };

  const beginGuideDrag = (event: ReactPointerEvent<HTMLDivElement>, index: number) => {
    event.stopPropagation();
    if (event.button !== 0) return;
    hostRef.current?.setPointerCapture(event.pointerId);
    dragRef.current = { mode: 'guide', guide: index, lastX: event.clientX, lastY: event.clientY, moved: false };
  };

  const deleteGuide = (event: ReactMouseEvent<HTMLDivElement>, index: number) => {
    event.preventDefault();
    event.stopPropagation();
    stateRef.current.onGuidesChange?.(
      (stateRef.current.guides ?? []).filter((_, i) => i !== index),
    );
  };

  const startOutlineGizmo = (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const current = stateRef.current.player;
    const picked = outlinePick;
    if (!current || !picked) return;
    const mesh = findMesh(current.skeleton.armature, picked.slot);
    if (!mesh) return;
    const { vertices } = readMesh(mesh);
    const group = picked.vertices.map((vertex) => {
      const local = vertices[vertex];
      const jacobian = current.skeleton.meshVertexJacobian(picked.slot, vertex);
      return {
        vertex,
        originX: local ? local[0] : 0,
        originY: local ? local[1] : 0,
        inv: jacobian ? invertLinear(jacobian) : null,
      };
    });
    const first = group[0];
    if (!first) return;
    stateRef.current.onBeginEdit?.();
    dragRef.current = {
      mode: 'outlineVertex',
      lastX: event.clientX,
      lastY: event.clientY,
      moved: false,
      mesh: {
        slot: picked.slot,
        vertex: first.vertex,
        startX: event.clientX,
        startY: event.clientY,
        originX: first.originX,
        originY: first.originY,
        inv: first.inv,
        group,
      },
    };
    if (!first.inv) {
      stateRef.current.onMeshVertexMove?.(picked.slot, first.vertex, first.originX, first.originY);
    }
  };

  const beginGroupDrag = (clientX: number, clientY: number, kind: StageGizmoKind) => {
    const current = stateRef.current.player;
    const host = hostRef.current;
    if (!current || !host || current.playing || stateRef.current.readonlyMode) return;
    const snapshot = captureGroupSnapshot({
      player: current,
      selectedBone: stateRef.current.selectedBone,
      selectedBones: stateRef.current.selectedBones,
      selectedSlot: stateRef.current.selectedSlot,
      selectedSlots: stateRef.current.selectedSlots,
      anatomyMode: stateRef.current.anatomyMode,
    });
    if (snapshot.bones.length === 0 && snapshot.slots.length === 0) return;

    const gizmoInfo = computeSelectionGizmo({
      player: current,
      selectedBone: stateRef.current.selectedBone,
      selectedBones: stateRef.current.selectedBones,
      selectedSlot: stateRef.current.selectedSlot,
      selectedSlots: stateRef.current.selectedSlots,
      showBones: stateRef.current.showBones,
      anatomyMode: stateRef.current.anatomyMode,
      scale: scaleRef.current,
    });
    const fallbackPivot = snapshot.bones[0]?.startWorld ?? snapshot.slots[0]?.startWorldCenter ?? { x: 0, y: 0 };
    const pivotWorld = gizmoInfo ? { x: gizmoInfo.worldX, y: gizmoInfo.worldY } : fallbackPivot;

    const rect = host.getBoundingClientRect();
    const originScreenX = rect.left + pivotWorld.x * scaleRef.current + panRef.current.x;
    const originScreenY = rect.top + pivotWorld.y * scaleRef.current + panRef.current.y;
    const alongX = clientX - originScreenX;
    const alongY = clientY - originScreenY;
    const axis = (value: number) => (Math.abs(value) < 12 ? (value < 0 ? -12 : 12) : value);
    const along = kind === 'scale-y' ? alongY : alongX;

    stateRef.current.onBeginEdit?.(
      snapshot.bones.length === 1 && snapshot.slots.length === 0 ? snapshot.bones[0].name : undefined,
    );
    dragRef.current = {
      mode: 'group',
      gizmo: kind,
      lastX: clientX,
      lastY: clientY,
      moved: false,
      groupTransform: {
        gizmo: kind,
        pivotWorld,
        snapshot,
        originScreenX,
        originScreenY,
        startClientX: clientX,
        startClientY: clientY,
        startAngle: Math.atan2(alongY, alongX),
        startDistance: Math.max(60, Math.hypot(alongX, alongY)),
        startAxis: axis(along),
        startAxisY: axis(alongY),
      },
    };
  };

  const beginGizmoDrag = (clientX: number, clientY: number, kind: StageGizmoKind, boneName: string) => {
    const current = stateRef.current.player;
    const host = hostRef.current;
    if (!current || !host || current.playing) return;
    const bone = current.skeleton.bones.find((entry) => entry.name === boneName);
    if (!bone) return;
    const rect = host.getBoundingClientRect();
    const originScreenX = rect.left + bone.world[4] * scaleRef.current + panRef.current.x;
    const originScreenY = rect.top + bone.world[5] * scaleRef.current + panRef.current.y;
    const alongX = clientX - originScreenX;
    const alongY = clientY - originScreenY;
    const axis = (value: number) => (Math.abs(value) < 12 ? (value < 0 ? -12 : 12) : value);
    const along = kind === 'scale-y' ? alongY : alongX;
    stateRef.current.onBeginEdit?.(boneName);
    dragRef.current = {
      mode: 'bone', bone: boneName, lastX: clientX, lastY: clientY, moved: false,
      gizmo: kind, originScreenX, originScreenY,
      startAngle: Math.atan2(alongY, alongX),
      startDistance: Math.max(60, Math.hypot(alongX, alongY)),
      startAxis: axis(along), startAxisY: axis(alongY),
      startValues: effectiveTransform(current, boneName, current.position),
    };
  };

  const beginSlotGizmo = (clientX: number, clientY: number, kind: StageGizmoKind, slotName: string) => {
    const current = stateRef.current.player;
    const host = hostRef.current;
    if (!current || !host || current.playing || !stateRef.current.anatomyMode) return;
    if (!slotPoseEditable(current, slotName)) return;
    const center = slotVisualCenter(current, slotName);
    const startValues = readSlotDisplayTransform(current, slotName);
    if (!center || !startValues) return;
    const rect = host.getBoundingClientRect();
    const originScreenX = rect.left + center.x * scaleRef.current + panRef.current.x;
    const originScreenY = rect.top + center.y * scaleRef.current + panRef.current.y;
    const alongX = clientX - originScreenX;
    const alongY = clientY - originScreenY;
    const axis = (value: number) => (Math.abs(value) < 12 ? (value < 0 ? -12 : 12) : value);
    const along = kind === 'scale-y' ? alongY : alongX;
    stateRef.current.onBeginEdit?.();
    dragRef.current = {
      mode: 'slot', slot: slotName, lastX: clientX, lastY: clientY, moved: false,
      gizmo: kind, originScreenX, originScreenY,
      startAngle: Math.atan2(alongY, alongX),
      startDistance: Math.max(60, Math.hypot(alongX, alongY)),
      startAxis: axis(along), startAxisY: axis(alongY),
      startValues, centerLocal: slotCenterLocal(current, slotName) ?? { x: 0, y: 0 },
    };
  };

  const startGizmo = (event: ReactPointerEvent<HTMLButtonElement>, kind: StageGizmoKind) => {
    event.stopPropagation();
    event.preventDefault();
    beginGroupDrag(event.clientX, event.clientY, kind);
  };

  const ctx: StagePointerContext = {
    hostRef, itemsRef, panRef, scaleRef, alphaMaskRef, dragRef, suppressContextMenuRef,
    stateRef, weightVertexRef, hoverWeightRef, pendingVertexRef, hoverUserEdgeRef,
    outlinePointsRef, hoverEdgeRef, hoverMeshVertexRef, connectTargetRef, meshMarqueeRef,
    cursorWorldRef, meshEditSlotRef, selectedMeshVerticesRef, createPreview, createFrom,
    setMarquee, setHoverBone, setHoverSlot, setOutlinePick, setMeshPointerKind,
    setWeightPointer, toArmature, pick, pickSlot, pickWeight, pickMeshEdge,
    pickMeshLocalInside, pickUserEdge, slotOutlineGeometry, beginGizmoDrag, beginSlotGizmo, beginGroupDrag, bumpCamera,
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => handleStagePointerDown(event, ctx);
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => handleStagePointerMove(event, ctx);

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.mode === 'meshConnect') {
      const drag = dragRef.current;
      dragRef.current = null;
      const from = drag.connectFrom;
      const to = connectTargetRef.current ?? (from ? pickWeight(event.clientX, event.clientY, 14, from.slot) : null);
      connectTargetRef.current = null;
      if (from && to && to.slot === from.slot && to.vertex !== from.vertex) {
        stateRef.current.onMeshLineToggle?.(from.slot, from.vertex, to.vertex);
      }
      return;
    }
    if (dragRef.current?.mode === 'meshMarquee') {
      const drag = dragRef.current;
      dragRef.current = null;
      const rect = meshMarqueeRef.current;
      meshMarqueeRef.current = null;
      if (drag.moved && rect) {
        const minX = Math.min(rect[0], rect[2]);
        const maxX = Math.max(rect[0], rect[2]);
        const minY = Math.min(rect[1], rect[3]);
        const maxY = Math.max(rect[1], rect[3]);
        const onlySlot = meshEditSlotRef.current;
        const item = itemsRef.current.find((entry) => entry.kind === 'mesh' && (!onlySlot || entry.slot === onlySlot));
        if (item) {
          const next = event.shiftKey ? new Set(selectedMeshVerticesRef.current) : new Set<number>();
          for (let v = 0; v * 2 + 1 < item.positions.length; v++) {
            const vx = item.positions[v * 2];
            const vy = item.positions[v * 2 + 1];
            if (vx >= minX && vx <= maxX && vy >= minY && vy <= maxY) next.add(v);
          }
          stateRef.current.onSelectMeshVertices?.(next);
        }
      } else if (!event.shiftKey) {
        stateRef.current.onSelectMeshVertices?.(new Set());
      }
      return;
    }
    if (dragRef.current?.mode === 'marquee') {
      const current = stateRef.current.player;
      if (current && marquee) {
        const span = Math.hypot(marquee.x1 - marquee.x0, marquee.y1 - marquee.y0);
        const additive = Boolean(event.shiftKey || event.ctrlKey || event.metaKey);
        if (span < 4) {
          if (!additive) {
            if (stateRef.current.onSelectRect) {
              stateRef.current.onSelectRect({ bones: [], slots: [], additive: false });
            } else {
              stateRef.current.onSelectBonesRect?.([]);
            }
          }
        } else {
          const rect = worldRectFromScreen(marquee, scaleRef.current || 1, panRef.current);
          const result = selectInMarquee({
            rect,
            bones: current.skeleton.bones,
            items: itemsRef.current,
            showBones: stateRef.current.showBones,
            disableBonePick: stateRef.current.disableBonePick,
            hideImages: stateRef.current.hideImages,
            disableSlotPick: stateRef.current.disableSlotPick,
            hiddenBones: hiddenBonesRef.current,
            lockedBones: stateRef.current.lockedBones,
            hiddenSlots: stateRef.current.hiddenSlots,
            lockedSlots: lockedSlotsRef.current,
          });
          if (stateRef.current.onSelectRect) {
            stateRef.current.onSelectRect({ bones: result.bones, slots: result.slots, additive });
          } else {
            stateRef.current.onSelectBonesRect?.(result.bones);
          }
        }
      }
      setMarquee(null);
      dragRef.current = null;
      return;
    }
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || drag.mode === 'outlinePick') return;
    if (drag.mode === 'create') {
      const from = createFrom.current;
      const to = toArmature(event.clientX, event.clientY);
      createFrom.current = null;
      createPreview.current = null;
      if (from && Math.hypot(to.x - from.x, to.y - from.y) >= 4) {
        stateRef.current.onCreateBone?.(from, to);
      }
      return;
    }
    if (drag.mode === 'ikTarget' && !drag.moved) {
      const hit = pick(event.clientX, event.clientY);
      if (hit) stateRef.current.onPickIkTarget?.(hit);
      return;
    }
    if (drag.mode === 'pick' && !drag.moved) {
      if (stateRef.current.weightBonePick) {
        const hit = pick(event.clientX, event.clientY);
        if (hit) stateRef.current.onAddWeightBone?.(hit);
        return;
      }
      if (tool === 'weight') {
        const target = onPaintWeight ? pickWeight(event.clientX, event.clientY, WEIGHT_PIE_HIT) : null;
        if (target) {
          weightVertexRef.current = target.vertex;
          onPaintWeight?.(target.slot, target.vertex);
          return;
        }
        const boneHit = pick(event.clientX, event.clientY);
        if (boneHit) {
          weightVertexRef.current = null;
          stateRef.current.onClearWeightVertex?.();
          onSelectBone(boneHit);
          return;
        }
        const slotHit = pickSlot(event.clientX, event.clientY);
        const current = stateRef.current.player;
        const meshHit = !!(slotHit && current && findMesh(current.skeleton.armature, slotHit));
        if (meshHit && slotHit && stateRef.current.onSelectSlot && !stateRef.current.disableSlotPick) {
          weightVertexRef.current = null;
          stateRef.current.onSelectSlot(slotHit);
          return;
        }
        weightVertexRef.current = null;
        stateRef.current.onClearWeightVertex?.();
        return;
      }
      const hit = pick(event.clientX, event.clientY);
      const slotHit = hit ? null : pickSlot(event.clientX, event.clientY);
      const modifier = event.shiftKey || event.ctrlKey || event.metaKey;
      if (hit && modifier) stateRef.current.onToggleBone?.(hit);
      else if (hit) onSelectBone(hit);
      else if (slotHit && stateRef.current.onSelectSlot && !stateRef.current.disableSlotPick) {
        if (modifier && stateRef.current.onToggleSlot) stateRef.current.onToggleSlot(slotHit);
        else stateRef.current.onSelectSlot(slotHit);
      } else if (!modifier) {
        if (stateRef.current.onSelectRect) stateRef.current.onSelectRect({ bones: [], slots: [], additive: false });
        else onSelectBone(null);
      }
    }
  };

  const onDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const current = stateRef.current.player;
    if (!current || current.playing || stateRef.current.tool !== 'mesh') return;
    const onlySlot = meshEditSlotRef.current;
    const edge = pickMeshEdge(event.clientX, event.clientY, onlySlot);
    if (edge) { stateRef.current.onMeshEdgeAdd?.(edge.slot, edge.a, edge.b, edge.t); return; }
    const inside = pickMeshLocalInside(event.clientX, event.clientY, onlySlot);
    if (inside) stateRef.current.onMeshVertexInsertInside?.(inside.slot, inside.lx, inside.ly);
  };

  const onContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (suppressContextMenuRef.current) { suppressContextMenuRef.current = false; return; }
    if (stateRef.current.tool === 'meshOutline' && outlinePointsRef.current.length > 0) {
      outlinePointsRef.current = outlinePointsRef.current.slice(0, -1);
      return;
    }
    const hit = pick(event.clientX, event.clientY);
    const slot = hit ? null : pickSlot(event.clientX, event.clientY);
    onStageContextMenu?.({ x: event.clientX, y: event.clientY, bone: hit, slot });
  };

  return {
    boneGeometry,
    slotOutlineGeometry,
    createGuideFromRuler,
    beginGuideDrag,
    deleteGuide,
    startOutlineGizmo,
    startGizmo,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onDoubleClick,
    onContextMenu,
  };
}
