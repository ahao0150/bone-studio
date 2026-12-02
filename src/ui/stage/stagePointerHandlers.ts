import type {
  Dispatch,
  MutableRefObject,
  PointerEvent as ReactPointerEvent,
  RefObject,
  SetStateAction,
} from 'react';
import { itemOpaqueAt, type AlphaMask } from '../../core/alphaHit';
import { boundingBoxOf, boundingBoxPoints } from '../../core/bboxEdit';
import { effectiveTransform } from '../../core/editing';
import { computeGroupTransformPatches, resolveEffectiveTransformMode } from '../../core/multiTransform';
import { findMesh, isMeshDisplay, readMesh } from '../../core/meshEdit';
import { apply, IDENTITY, invert } from '../../core/runtime/math';
import { displayPivotOffset, slotDisplayWorld, type RenderItem } from '../../core/runtime/skeleton';
import { pickOutlineEdge, pickOutlineVertex } from '../../core/slotOutlinePick';
import { poseFromGizmo, readSlotDisplayTransform, slotParentWorld } from '../../core/slotPose';
import { outlineSelfIntersects, type Point2 } from '../../core/triangulate';
import type { Player } from '../../core/player';
import {
  applyLinear,
  invertLinear,
  WEIGHT_PIE_HIT,
  type StageDragState,
  type StageGizmoKind,
  type StageStateSnapshot,
} from './stageTypes';

export interface StagePointerContext {
  hostRef: RefObject<HTMLDivElement>;
  itemsRef: MutableRefObject<RenderItem[]>;
  panRef: MutableRefObject<{ x: number; y: number }>;
  scaleRef: MutableRefObject<number>;
  alphaMaskRef: MutableRefObject<AlphaMask | null>;
  dragRef: MutableRefObject<StageDragState | null>;
  suppressContextMenuRef: MutableRefObject<boolean>;
  stateRef: MutableRefObject<StageStateSnapshot>;
  weightVertexRef: MutableRefObject<number | null>;
  hoverWeightRef: MutableRefObject<number | null>;
  pendingVertexRef: MutableRefObject<{ slot: string; vertex: number } | null>;
  hoverUserEdgeRef: MutableRefObject<{ slot: string; index: number } | null>;
  outlinePointsRef: MutableRefObject<Array<{ x: number; y: number }>>;
  hoverEdgeRef: MutableRefObject<{ slot: string; index: number; a: number; b: number; t: number; wx: number; wy: number } | null>;
  hoverMeshVertexRef: MutableRefObject<{ slot: string; vertex: number } | null>;
  connectTargetRef: MutableRefObject<{ slot: string; vertex: number } | null>;
  meshMarqueeRef: MutableRefObject<[number, number, number, number] | null>;
  cursorWorldRef: MutableRefObject<{ x: number; y: number } | null>;
  meshEditSlotRef: MutableRefObject<string | null>;
  selectedMeshVerticesRef: MutableRefObject<Set<number>>;
  createPreview: MutableRefObject<{ x: number; y: number } | null>;
  createFrom: MutableRefObject<{ x: number; y: number } | null>;
  setMarquee: Dispatch<SetStateAction<{ x0: number; y0: number; x1: number; y1: number } | null>>;
  setHoverBone: Dispatch<SetStateAction<string | null>>;
  setHoverSlot: Dispatch<SetStateAction<string | null>>;
  setOutlinePick: Dispatch<SetStateAction<{ slot: string; kind: 'vertex' | 'edge'; vertices: number[] } | null>>;
  setMeshPointerKind: Dispatch<SetStateAction<'default' | 'move' | 'crosshair'>>;
  setWeightPointer: Dispatch<SetStateAction<boolean>>;
  toArmature: (clientX: number, clientY: number) => { x: number; y: number };
  pick: (clientX: number, clientY: number) => string | null;
  pickSlot: (clientX: number, clientY: number) => string | null;
  pickWeight: (clientX: number, clientY: number, reach?: number, onlySlot?: string | null) => { slot: string; vertex: number } | null;
  pickMeshEdge: (clientX: number, clientY: number, onlySlot?: string | null) => { slot: string; index: number; a: number; b: number; t: number; wx: number; wy: number } | null;
  pickMeshLocalInside: (clientX: number, clientY: number, onlySlot?: string | null) => { slot: string; lx: number; ly: number } | null;
  pickUserEdge: (clientX: number, clientY: number, onlySlot?: string | null) => { slot: string; index: number; a: number; b: number } | null;
  slotOutlineGeometry: (slot: string) => { positions: Float32Array; outline: Array<[number, number]> } | null;
  beginGizmoDrag: (clientX: number, clientY: number, kind: StageGizmoKind, boneName: string) => void;
  beginSlotGizmo: (clientX: number, clientY: number, kind: StageGizmoKind, slotName: string) => void;
  beginGroupDrag: (clientX: number, clientY: number, kind: StageGizmoKind) => void;
  bumpCamera: () => void;
}

/** 将重绘轮廓的舞台落点夹紧到当前图片/网格边界内（对应官方 `_11503._4228`），边界框不夹紧。 */
function clampOutlineWorldPoint(
  player: Player,
  slotName: string | null | undefined,
  pt: { x: number; y: number },
): { x: number; y: number } {
  if (!slotName) return pt;
  const slot = player.skeleton.slots.find((entry) => entry.name === slotName);
  const display = player.skeleton.skinSlots.get(slotName)?.display?.[slot?.displayIndex ?? 0];
  if (!display || display.type === 'boundingBox' || display.type === 3) return pt;
  const regionName = display.path ?? display.name;
  const region = regionName ? player.atlas?.byName.get(regionName) : undefined;
  const worldMat = slotDisplayWorld(player.skeleton, slotName);
  if (!region || !worldMat) return pt;
  const inv = invert(worldMat);
  const [lx, ly] = apply(inv, pt.x, pt.y);
  const origin = isMeshDisplay(display)
    ? { x: region.width / 2, y: region.height / 2 }
    : displayPivotOffset(display, region);
  const cx = Math.max(-origin.x, Math.min(region.width - origin.x, lx));
  const cy = Math.max(-origin.y, Math.min(region.height - origin.y, ly));
  const [wx, wy] = apply(worldMat, cx, cy);
  return { x: wx, y: wy };
}

export function handleStagePointerDown(event: ReactPointerEvent<HTMLDivElement>, ctx: StagePointerContext) {
  const {
    hostRef, itemsRef, panRef, scaleRef, alphaMaskRef, dragRef, suppressContextMenuRef,
    stateRef, pendingVertexRef, outlinePointsRef, connectTargetRef, meshMarqueeRef,
    cursorWorldRef, meshEditSlotRef, selectedMeshVerticesRef, createPreview, createFrom,
    setMarquee, setOutlinePick, toArmature, pick, pickSlot, pickWeight,
    pickMeshEdge, pickMeshLocalInside, pickUserEdge, slotOutlineGeometry, beginGizmoDrag, beginGroupDrag,
  } = ctx;

  const target = event.currentTarget;
  try { target.setPointerCapture(event.pointerId); } catch { /* ignore released pointer */ }
  suppressContextMenuRef.current = false;
  const current = stateRef.current.player;
  if (event.button === 2 || event.button === 1 || stateRef.current.tool === 'pan') {
    dragRef.current = {
      mode: 'pan', lastX: event.clientX, lastY: event.clientY, moved: false,
      button: event.button, originClientX: event.clientX, originClientY: event.clientY,
    };
    return;
  }
  if (current?.playing) return;
  if (stateRef.current.sheetDrag && event.button === 0 && stateRef.current.sheetSlot) {
    const point = toArmature(event.clientX, event.clientY);
    const item = itemsRef.current.find((entry) => entry.slot === stateRef.current.sheetSlot);
    if (item && itemOpaqueAt(item, alphaMaskRef.current, point.x, point.y)) {
      stateRef.current.onBeginEdit?.();
      dragRef.current = { mode: 'sheet', lastX: event.clientX, lastY: event.clientY, moved: false };
      return;
    }
  }
  if (stateRef.current.weightBonePick && event.button === 0) {
    dragRef.current = { mode: 'pick', lastX: event.clientX, lastY: event.clientY, moved: false };
    return;
  }
  if (stateRef.current.ikTargetPick && event.button === 0) {
    dragRef.current = { mode: 'ikTarget', lastX: event.clientX, lastY: event.clientY, moved: false };
    return;
  }
  if (stateRef.current.tool === 'bone' && current && event.button === 0) {
    const from = toArmature(event.clientX, event.clientY);
    createFrom.current = from;
    createPreview.current = from;
    dragRef.current = { mode: 'create', lastX: event.clientX, lastY: event.clientY, moved: false, from };
    return;
  }
  const toolNow = stateRef.current.tool;
  if (current && stateRef.current.bboxMode && stateRef.current.selectedSlot && event.button === 0) {
    const slotName = stateRef.current.selectedSlot;
    const display = boundingBoxOf(current.skeleton.armature, slotName);
    const pts = boundingBoxPoints(display);
    const slotRuntime = current.skeleton.slots.find((entry) => entry.name === slotName);
    const m = slotRuntime && slotRuntime.parentBone >= 0
      ? current.skeleton.bones[slotRuntime.parentBone].world
      : [1, 0, 0, 1, 0, 0];
    const world = pts.map(([lx, ly]) => [m[0] * lx + m[2] * ly + m[4], m[1] * lx + m[3] * ly + m[5]] as [number, number]);
    const at = toArmature(event.clientX, event.clientY);
    const threshold = 12 / Math.max(0.05, scaleRef.current);
    if (stateRef.current.bboxMode === 'delete') {
      let best = -1;
      let bestD = Infinity;
      world.forEach(([x, y], i) => {
        const d = Math.hypot(x - at.x, y - at.y);
        if (d < bestD) { bestD = d; best = i; }
      });
      if (best >= 0 && bestD <= threshold) stateRef.current.onBBoxDeletePoint?.(best);
      return;
    }
    let bestA = -1;
    let bestB = -1;
    let bestD = Infinity;
    for (let i = 0; i < world.length; i++) {
      const a = world[i];
      const b = world[(i + 1) % world.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy || 1;
      let t = ((at.x - a[0]) * dx + (at.y - a[1]) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(at.x - (a[0] + t * dx), at.y - (a[1] + t * dy));
      if (d < bestD) { bestD = d; bestA = i; bestB = (i + 1) % world.length; }
    }
    if (bestA >= 0 && bestD <= threshold) stateRef.current.onBBoxAddEdge?.(bestA, bestB);
    return;
  }
  if (current && toolNow === 'meshOutline' && event.button === 0) {
    const targetSlot = meshEditSlotRef.current ?? stateRef.current.selectedSlot;
    const at = clampOutlineWorldPoint(current, targetSlot, toArmature(event.clientX, event.clientY));
    const points = outlinePointsRef.current;
    const pts2: Point2[] = points.map((p) => [p.x, p.y]);
    const closeThreshold = 10 / Math.max(0.05, scaleRef.current);
    if (points.length >= 3 && Math.hypot(at.x - points[0].x, at.y - points[0].y) <= closeThreshold) {
      if (!outlineSelfIntersects(pts2, undefined, true)) {
        stateRef.current.onOutlineComplete?.(points);
        outlinePointsRef.current = [];
      }
    } else {
      const last = points[points.length - 1];
      const dupThreshold = 2 / Math.max(0.05, scaleRef.current);
      const isDup = !!last && Math.hypot(at.x - last.x, at.y - last.y) < dupThreshold;
      if (!isDup && !outlineSelfIntersects(pts2, [at.x, at.y], false)) {
        outlinePointsRef.current = [...points, at];
      }
    }
    return;
  }
  if (current && toolNow === 'meshEdge' && event.button === 0) {
    const onlySlot = meshEditSlotRef.current;
    const drawn = pickUserEdge(event.clientX, event.clientY, onlySlot);
    if (drawn) {
      stateRef.current.onMeshLineToggle?.(drawn.slot, drawn.a, drawn.b);
      pendingVertexRef.current = null;
      return;
    }
    const hit = pickWeight(event.clientX, event.clientY, 14, onlySlot);
    const wasPending = pendingVertexRef.current;
    if (!hit) {
      pendingVertexRef.current = null;
    } else if (!wasPending || wasPending.slot !== hit.slot || wasPending.vertex === hit.vertex) {
      pendingVertexRef.current = { slot: hit.slot, vertex: hit.vertex };
    } else {
      stateRef.current.onMeshLineToggle?.(hit.slot, wasPending.vertex, hit.vertex);
      pendingVertexRef.current = null;
    }
    return;
  }
  if (current && toolNow === 'meshAdd' && event.button === 0) {
    const onlySlot = meshEditSlotRef.current;
    const edge = pickMeshEdge(event.clientX, event.clientY, onlySlot);
    if (edge) {
      stateRef.current.onMeshEdgeAdd?.(edge.slot, edge.a, edge.b, edge.t);
      return;
    }
    const inside = pickMeshLocalInside(event.clientX, event.clientY, onlySlot);
    if (inside) {
      stateRef.current.onMeshVertexInsertInside?.(inside.slot, inside.lx, inside.ly);
      return;
    }
  }
  if (current && (toolNow === 'mesh' || toolNow === 'meshDelete') && event.button === 0) {
    const onlySlot = meshEditSlotRef.current;
    if (toolNow === 'mesh' && event.altKey) {
      const edge = pickMeshEdge(event.clientX, event.clientY, onlySlot);
      if (edge) {
        stateRef.current.onMeshEdgeAdd?.(edge.slot, edge.a, edge.b, edge.t);
        return;
      }
      const inside = pickMeshLocalInside(event.clientX, event.clientY, onlySlot);
      if (inside) {
        stateRef.current.onMeshVertexInsertInside?.(inside.slot, inside.lx, inside.ly);
        return;
      }
    }
    const hit = pickWeight(event.clientX, event.clientY, 14, onlySlot);
    if (hit && toolNow === 'meshDelete') {
      stateRef.current.onMeshVertexRemove?.(hit.slot, hit.vertex);
      return;
    }
    if (hit && toolNow === 'mesh' && (event.ctrlKey || event.metaKey)) {
      cursorWorldRef.current = toArmature(event.clientX, event.clientY);
      connectTargetRef.current = null;
      dragRef.current = {
        mode: 'meshConnect', lastX: event.clientX, lastY: event.clientY, moved: false,
        connectFrom: { slot: hit.slot, vertex: hit.vertex },
      };
      return;
    }
    if (hit) {
      if (toolNow === 'mesh' && event.shiftKey && stateRef.current.onSelectMeshVertices) {
        const next = new Set(selectedMeshVerticesRef.current);
        if (next.has(hit.vertex)) next.delete(hit.vertex);
        else next.add(hit.vertex);
        stateRef.current.onSelectMeshVertices(next);
        return;
      }
      const mesh = findMesh(current.skeleton.armature, hit.slot);
      const allLocal = mesh ? readMesh(mesh).vertices : [];
      const local = allLocal[hit.vertex];
      if (local) {
        const prevSel = selectedMeshVerticesRef.current;
        const activeList = (toolNow === 'mesh' && prevSel.has(hit.vertex) && prevSel.size > 1)
          ? [...prevSel]
          : [hit.vertex];
        if (toolNow === 'mesh' && stateRef.current.onSelectMeshVertices && !(prevSel.has(hit.vertex) && prevSel.size > 1)) {
          stateRef.current.onSelectMeshVertices(new Set([hit.vertex]));
        }
        const group = activeList
          .map((vertexIndex) => {
            const vLocal = allLocal[vertexIndex];
            const jac = vLocal ? current.skeleton.meshVertexJacobian(hit.slot, vertexIndex) : null;
            return vLocal ? {
              vertex: vertexIndex,
              originX: vLocal[0],
              originY: vLocal[1],
              inv: jac ? invertLinear(jac) : null,
            } : null;
          })
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
        const jacobian = current.skeleton.meshVertexJacobian(hit.slot, hit.vertex);
        stateRef.current.onBeginEdit?.();
        dragRef.current = {
          mode: 'meshVertex', lastX: event.clientX, lastY: event.clientY, moved: false,
          mesh: {
            slot: hit.slot, vertex: hit.vertex,
            startX: event.clientX, startY: event.clientY,
            originX: local[0], originY: local[1],
            inv: jacobian ? invertLinear(jacobian) : null,
            group: group.length > 1 ? group : undefined,
          },
        };
        if (!jacobian) stateRef.current.onMeshVertexMove?.(hit.slot, hit.vertex, local[0], local[1]);
        return;
      }
    }
    if (toolNow === 'mesh') {
      const origin = toArmature(event.clientX, event.clientY);
      meshMarqueeRef.current = [origin.x, origin.y, origin.x, origin.y];
      dragRef.current = {
        mode: 'meshMarquee', lastX: event.clientX, lastY: event.clientY, moved: false,
        marqueeOrigin: origin,
      };
      return;
    }
  }
  const name = stateRef.current.selectedBone;
  if (current && name && toolNow === 'pose') {
    const picked = pick(event.clientX, event.clientY);
    if (!picked || picked === name) {
      beginGizmoDrag(event.clientX, event.clientY, 'rotate', name);
      return;
    }
  }
  const slotName = stateRef.current.selectedSlot;
  if (current && event.button === 0 && toolNow === 'select' && slotName) {
    const slot = slotName;
    const geometry = slotOutlineGeometry(slot);
    const host = hostRef.current;
    if (geometry && host && geometry.outline.length > 0) {
      const rect = host.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      const view = { scale: scaleRef.current, panX: panRef.current.x, panY: panRef.current.y };
      const vertex = pickOutlineVertex(geometry.positions, geometry.outline, px, py, view);
      if (vertex != null) {
        setOutlinePick({ slot, kind: 'vertex', vertices: [vertex] });
        dragRef.current = { mode: 'outlinePick', lastX: event.clientX, lastY: event.clientY, moved: false };
        return;
      }
      const edge = pickOutlineEdge(geometry.positions, geometry.outline, px, py, view);
      if (edge) {
        setOutlinePick({ slot, kind: 'edge', vertices: [edge.a, edge.b] });
        dragRef.current = { mode: 'outlinePick', lastX: event.clientX, lastY: event.clientY, moved: false };
        return;
      }
    }
  }
  const xformMode = resolveEffectiveTransformMode(toolNow);
  if (xformMode && event.button === 0) {
    const host = hostRef.current;
    const rect = host?.getBoundingClientRect();
    const picked = pick(event.clientX, event.clientY);
    const slotUnder = !picked && !stateRef.current.disableSlotPick ? pickSlot(event.clientX, event.clientY) : null;
    const modifier = event.shiftKey || event.ctrlKey || event.metaKey;
    const hitSelectedBone = Boolean(
      picked && (picked === stateRef.current.selectedBone || stateRef.current.selectedBones?.has(picked)),
    );
    const hitSelectedSlot = Boolean(
      slotUnder && (slotUnder === stateRef.current.selectedSlot || stateRef.current.selectedSlots?.has(slotUnder)),
    );
    if (!modifier && !stateRef.current.readonlyMode && (hitSelectedBone || (hitSelectedSlot && stateRef.current.anatomyMode))) {
      const bodyKind: StageGizmoKind = xformMode === 'rotate' ? 'rotate' : xformMode === 'scale' ? 'scale-free' : 'move';
      beginGroupDrag(event.clientX, event.clientY, bodyKind);
      return;
    }
    if (rect) {
      if (picked || (slotUnder && stateRef.current.onSelectSlot)) {
        dragRef.current = {
          mode: 'pick',
          lastX: event.clientX,
          lastY: event.clientY,
          moved: false,
          originClientX: event.clientX,
          originClientY: event.clientY,
          canMarquee: true,
        };
        return;
      }
      const mx = event.clientX - rect.left;
      const my = event.clientY - rect.top;
      setMarquee({ x0: mx, y0: my, x1: mx, y1: my });
      dragRef.current = {
        mode: 'marquee',
        lastX: event.clientX,
        lastY: event.clientY,
        moved: false,
        originClientX: event.clientX,
        originClientY: event.clientY,
      };
      return;
    }
  }
  dragRef.current = { mode: 'pick', lastX: event.clientX, lastY: event.clientY, moved: false };
}

export function handleStagePointerMove(event: ReactPointerEvent<HTMLDivElement>, ctx: StagePointerContext) {
  const {
    hostRef, panRef, scaleRef, dragRef, suppressContextMenuRef, stateRef,
    hoverWeightRef, hoverUserEdgeRef, hoverEdgeRef, hoverMeshVertexRef, connectTargetRef,
    meshMarqueeRef, cursorWorldRef, meshEditSlotRef, createPreview,
    setMarquee, setHoverBone, setHoverSlot, setMeshPointerKind, setWeightPointer,
    toArmature, pick, pickSlot, pickWeight, pickMeshEdge, pickUserEdge, bumpCamera,
  } = ctx;

  const drag = dragRef.current;
  if (!drag) {
    const now = stateRef.current.tool;
    const onlySlot = meshEditSlotRef.current;
    const rawCursor = toArmature(event.clientX, event.clientY);
    cursorWorldRef.current = now === 'meshOutline' && stateRef.current.player
      ? clampOutlineWorldPoint(stateRef.current.player, onlySlot ?? stateRef.current.selectedSlot, rawCursor)
      : rawCursor;
    const hoveredBone = pick(event.clientX, event.clientY);
    setHoverBone(hoveredBone);
    hoverEdgeRef.current = (now === 'meshAdd' || (now === 'mesh' && event.altKey))
      ? pickMeshEdge(event.clientX, event.clientY, onlySlot)
      : null;
    hoverUserEdgeRef.current = now === 'meshEdge' ? pickUserEdge(event.clientX, event.clientY, onlySlot) : null;
    if (now === 'mesh' || now === 'meshDelete' || now === 'meshEdge' || now === 'meshAdd') {
      hoverMeshVertexRef.current = pickWeight(event.clientX, event.clientY, 12, onlySlot);
      const nextKind: 'default' | 'move' | 'crosshair' =
        (now === 'mesh' && (event.ctrlKey || event.metaKey || event.altKey)) || now === 'meshEdge' || now === 'meshAdd'
          ? 'crosshair'
          : hoverMeshVertexRef.current
            ? (now === 'meshDelete' ? 'crosshair' : 'move')
            : 'default';
      setMeshPointerKind((prev) => (prev === nextKind ? prev : nextKind));
    } else {
      hoverMeshVertexRef.current = null;
      setMeshPointerKind((prev) => (prev === 'default' ? prev : 'default'));
    }
    if (now === 'weight') {
      const hit = pickWeight(event.clientX, event.clientY, WEIGHT_PIE_HIT);
      const slot = stateRef.current.selectedSlot;
      const next = hit && hit.slot === slot ? hit.vertex : null;
      if (hoverWeightRef.current !== next) {
        hoverWeightRef.current = next;
        setWeightPointer(next != null);
      }
    } else if (hoverWeightRef.current != null) {
      hoverWeightRef.current = null;
      setWeightPointer(false);
    }
    const nextSlot = resolveEffectiveTransformMode(now) !== null
      && !hoveredBone
      && !hoverEdgeRef.current
      && !hoverUserEdgeRef.current
      && hoverWeightRef.current == null
      && !stateRef.current.disableSlotPick
      ? pickSlot(event.clientX, event.clientY)
      : null;
    setHoverSlot((prev) => (prev === nextSlot ? prev : nextSlot));
    return;
  }

  const dx = event.clientX - drag.lastX;
  const dy = event.clientY - drag.lastY;
  if (Math.abs(dx) > 0 || Math.abs(dy) > 0) drag.moved = true;
  if (drag.mode === 'pick' && drag.canMarquee) {
    const ox = drag.originClientX ?? event.clientX;
    const oy = drag.originClientY ?? event.clientY;
    const rect = hostRef.current?.getBoundingClientRect();
    if (rect && Math.hypot(event.clientX - ox, event.clientY - oy) >= 5) {
      drag.mode = 'marquee';
      setMarquee({
        x0: ox - rect.left,
        y0: oy - rect.top,
        x1: event.clientX - rect.left,
        y1: event.clientY - rect.top,
      });
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      return;
    }
  }
  if (drag.mode === 'guide' && drag.guide !== undefined) {
    const rect = hostRef.current?.getBoundingClientRect();
    const list = stateRef.current.guides ?? [];
    const axis = drag.guideAxis ?? list[drag.guide]?.axis;
    if (rect && axis) {
      const stageScale = scaleRef.current || 1;
      const value = axis === 'x'
        ? (event.clientX - rect.left - panRef.current.x) / stageScale
        : (event.clientY - rect.top - panRef.current.y) / stageScale;
      stateRef.current.onGuidesChange?.(
        list.map((guide, index) => (index === drag.guide ? { ...guide, value: Math.round(value * 100) / 100 } : guide)),
      );
    }
    drag.lastX = event.clientX; drag.lastY = event.clientY;
    return;
  }
  if (drag.mode === 'marquee') {
    const rect = hostRef.current?.getBoundingClientRect();
    if (rect) {
      const x1 = event.clientX - rect.left;
      const y1 = event.clientY - rect.top;
      setMarquee((m) => (m ? { ...m, x1, y1 } : m));
    }
    drag.lastX = event.clientX; drag.lastY = event.clientY;
    return;
  }
  if (drag.mode === 'sheet') {
    const stageScale = scaleRef.current || 1;
    stateRef.current.onSheetDrag?.(dx / stageScale, dy / stageScale);
    drag.lastX = event.clientX; drag.lastY = event.clientY;
    return;
  }
  if (drag.mode === 'pan') {
    if (drag.button === 2) {
      const dist = Math.hypot(event.clientX - (drag.originClientX ?? event.clientX), event.clientY - (drag.originClientY ?? event.clientY));
      if (dist < 4) return;
      suppressContextMenuRef.current = true;
    }
    panRef.current = { x: panRef.current.x + dx, y: panRef.current.y + dy };
    bumpCamera();
    drag.lastX = event.clientX; drag.lastY = event.clientY;
    return;
  }
  if (drag.mode === 'create') {
    createPreview.current = toArmature(event.clientX, event.clientY);
    drag.lastX = event.clientX; drag.lastY = event.clientY;
    return;
  }
  if (drag.mode === 'group' && drag.groupTransform) {
    const current = stateRef.current.player;
    if (!current || current.playing) { dragRef.current = null; return; }
    const gt = drag.groupTransform;
    const patch = computeGroupTransformPatches({
      gizmo: gt.gizmo,
      snapshot: gt.snapshot,
      pivotWorld: gt.pivotWorld,
      originScreenX: gt.originScreenX,
      originScreenY: gt.originScreenY,
      startClientX: gt.startClientX,
      startClientY: gt.startClientY,
      clientX: event.clientX,
      clientY: event.clientY,
      startAngle: gt.startAngle,
      startDistance: gt.startDistance,
      startAxis: gt.startAxis,
      startAxisY: gt.startAxisY,
      stageScale: scaleRef.current || 1,
      space: stateRef.current.transformSpace ?? 'world',
    });
    if (patch) {
      if (stateRef.current.onEditGroup) {
        stateRef.current.onEditGroup(patch);
      } else {
        for (const entry of patch.bones) stateRef.current.onEditBone?.(entry.name, entry.patch);
        for (const entry of patch.slots) stateRef.current.onEditSlot?.(entry.name, entry.patch);
      }
    }
    drag.moved = true;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    return;
  }
  if (drag.mode === 'bone' && drag.bone) {
    const current = stateRef.current.player;
    if (current?.playing) { dragRef.current = null; return; }
    if (current) {
      if (drag.gizmo === 'rotate' && drag.startValues) {
        const angle = Math.atan2(
          event.clientY - (drag.originScreenY ?? event.clientY),
          event.clientX - (drag.originScreenX ?? event.clientX),
        );
        const delta = ((angle - (drag.startAngle ?? 0)) * 180) / Math.PI;
        stateRef.current.onEditBone?.(drag.bone, {
          ...drag.startValues,
          skX: drag.startValues.skX + delta,
          skY: drag.startValues.skY + delta,
        });
        drag.moved = true; drag.lastX = event.clientX; drag.lastY = event.clientY;
        return;
      }
      if (drag.gizmo === 'scale' && drag.startValues) {
        const distance = Math.hypot(
          event.clientX - (drag.originScreenX ?? event.clientX),
          event.clientY - (drag.originScreenY ?? event.clientY),
        );
        const ratio = Math.max(0.05, distance / (drag.startDistance || 1));
        stateRef.current.onEditBone?.(drag.bone, {
          ...drag.startValues,
          scX: drag.startValues.scX * ratio,
          scY: drag.startValues.scY * ratio,
        });
        drag.moved = true; drag.lastX = event.clientX; drag.lastY = event.clientY;
        return;
      }
      if (drag.gizmo === 'scale-free' && drag.startValues) {
        const rx = (event.clientX - (drag.originScreenX ?? event.clientX)) / (drag.startAxis || 1);
        const ry = (event.clientY - (drag.originScreenY ?? event.clientY)) / (drag.startAxisY || 1);
        const scX = drag.startValues.scX * rx;
        const scY = drag.startValues.scY * ry;
        if (Number.isFinite(scX) && Number.isFinite(scY) && Math.abs(scX) >= 0.05 && Math.abs(scY) >= 0.05) {
          stateRef.current.onEditBone?.(drag.bone, { ...drag.startValues, scX, scY });
        }
        drag.moved = true; drag.lastX = event.clientX; drag.lastY = event.clientY;
        return;
      }
      if ((drag.gizmo === 'scale-x' || drag.gizmo === 'scale-y') && drag.startValues) {
        const origin = drag.gizmo === 'scale-x' ? drag.originScreenX : drag.originScreenY;
        const now = drag.gizmo === 'scale-x' ? event.clientX : event.clientY;
        const ratio = (now - (origin ?? now)) / (drag.startAxis || 1);
        const base = drag.gizmo === 'scale-x' ? drag.startValues.scX : drag.startValues.scY;
        const value = base * ratio;
        if (Number.isFinite(value) && Math.abs(value) >= 0.05) {
          stateRef.current.onEditBone?.(drag.bone, drag.gizmo === 'scale-x'
            ? { ...drag.startValues, scX: value }
            : { ...drag.startValues, scY: value });
        }
        drag.moved = true; drag.lastX = event.clientX; drag.lastY = event.clientY;
        return;
      }
      const index = current.skeleton.boneIndexByName.get(drag.bone) ?? -1;
      const bone = index >= 0 ? current.skeleton.bones[index] : null;
      const parent = bone && bone.parent >= 0 ? current.skeleton.bones[bone.parent].world : IDENTITY;
      const stageScale = scaleRef.current || 1;
      let worldDx = dx / stageScale;
      let worldDy = dy / stageScale;
      if (drag.gizmo === 'move-x') worldDy = 0;
      if (drag.gizmo === 'move-y') worldDx = 0;
      const space = stateRef.current.transformSpace ?? 'world';
      let lx: number;
      let ly: number;
      if (space === 'parent') {
        const sx = Math.hypot(parent[0], parent[1]) || 1;
        const sy = Math.hypot(parent[2], parent[3]) || 1;
        lx = worldDx / sx;
        ly = worldDy / sy;
      } else if (space === 'local' && bone) {
        [lx, ly] = applyLinear(invert(bone.world), worldDx, worldDy);
      } else {
        [lx, ly] = applyLinear(invert(parent), worldDx, worldDy);
      }
      const values = effectiveTransform(current, drag.bone, current.position);
      stateRef.current.onEditBone?.(drag.bone, { x: values.x + lx, y: values.y + ly });
    }
    drag.lastX = event.clientX; drag.lastY = event.clientY;
    return;
  }
  if (drag.mode === 'slot' && drag.slot && drag.gizmo && drag.startValues) {
    const current = stateRef.current.player;
    if (!current || current.playing || !stateRef.current.anatomyMode) { dragRef.current = null; return; }
    const currentValues = readSlotDisplayTransform(current, drag.slot);
    const selfWorld = slotDisplayWorld(current.skeleton, drag.slot);
    if (currentValues && selfWorld) {
      const patch = poseFromGizmo({
        gizmo: drag.gizmo,
        clientX: event.clientX, clientY: event.clientY, dx, dy,
        stageScale: scaleRef.current || 1,
        originScreenX: drag.originScreenX ?? event.clientX,
        originScreenY: drag.originScreenY ?? event.clientY,
        startAngle: drag.startAngle ?? 0,
        startDistance: drag.startDistance || 1,
        startAxis: drag.startAxis || 1,
        startAxisY: drag.startAxisY || 1,
        startValues: drag.startValues,
        current: currentValues,
        parent: slotParentWorld(current, drag.slot),
        selfWorld,
        space: stateRef.current.transformSpace ?? 'world',
        centerLocal: drag.centerLocal,
      });
      if (patch) stateRef.current.onEditSlot?.(drag.slot, patch);
    }
    drag.moved = true; drag.lastX = event.clientX; drag.lastY = event.clientY;
    return;
  }
  const groupDrag = drag.mesh;
  if (drag.mode === 'outlineVertex' && groupDrag?.group) {
    const stageScale = scaleRef.current || 1;
    if (stateRef.current.ffdMode) {
      const wdx = (event.clientX - drag.lastX) / stageScale;
      const wdy = (event.clientY - drag.lastY) / stageScale;
      for (const entry of groupDrag.group) {
        if (!entry.inv) continue;
        const [ia, ib, ic, id] = entry.inv;
        stateRef.current.onFfdVertexMove?.(groupDrag.slot, entry.vertex, ia * wdx + ic * wdy, ib * wdx + id * wdy);
      }
    } else {
      const wx = (event.clientX - groupDrag.startX) / stageScale;
      const wy = (event.clientY - groupDrag.startY) / stageScale;
      for (const entry of groupDrag.group) {
        if (!entry.inv) continue;
        const [ia, ib, ic, id] = entry.inv;
        stateRef.current.onMeshVertexMove?.(
          groupDrag.slot, entry.vertex,
          entry.originX + ia * wx + ic * wy,
          entry.originY + ib * wx + id * wy,
        );
      }
    }
    drag.lastX = event.clientX; drag.lastY = event.clientY; drag.moved = true;
    return;
  }
  if (drag.mode === 'meshConnect' && drag.connectFrom) {
    cursorWorldRef.current = toArmature(event.clientX, event.clientY);
    const hit = pickWeight(event.clientX, event.clientY, 14, drag.connectFrom.slot);
    connectTargetRef.current = hit && hit.vertex !== drag.connectFrom.vertex ? hit : null;
    drag.lastX = event.clientX; drag.lastY = event.clientY; drag.moved = true;
    return;
  }
  if (drag.mode === 'meshMarquee' && drag.marqueeOrigin) {
    const pt = toArmature(event.clientX, event.clientY);
    meshMarqueeRef.current = [drag.marqueeOrigin.x, drag.marqueeOrigin.y, pt.x, pt.y];
    drag.lastX = event.clientX; drag.lastY = event.clientY;
    return;
  }
  const info = drag.mesh;
  if (drag.mode === 'meshVertex' && info) {
    const stageScale = scaleRef.current || 1;
    const targets = info.group && info.group.length > 0
      ? info.group
      : [{ vertex: info.vertex, originX: info.originX, originY: info.originY, inv: info.inv }];
    if (stateRef.current.ffdMode) {
      const wdx = (event.clientX - drag.lastX) / stageScale;
      const wdy = (event.clientY - drag.lastY) / stageScale;
      for (const entry of targets) {
        if (!entry.inv) continue;
        const [ia, ib, ic, id] = entry.inv;
        stateRef.current.onFfdVertexMove?.(info.slot, entry.vertex, ia * wdx + ic * wdy, ib * wdx + id * wdy);
      }
    } else {
      const wx = (event.clientX - info.startX) / stageScale;
      const wy = (event.clientY - info.startY) / stageScale;
      for (const entry of targets) {
        if (!entry.inv) continue;
        const [ia, ib, ic, id] = entry.inv;
        stateRef.current.onMeshVertexMove?.(
          info.slot, entry.vertex,
          entry.originX + ia * wx + ic * wy,
          entry.originY + ib * wx + id * wy,
        );
      }
    }
    drag.lastX = event.clientX; drag.lastY = event.clientY; drag.moved = true;
  }
}
