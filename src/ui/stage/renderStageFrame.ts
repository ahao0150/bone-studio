import type { MutableRefObject } from 'react';
import type { Player } from '../../core/player';
import type { RenderItem } from '../../core/runtime/skeleton';
import type { StageRenderer } from '../../render/pixiRenderer';
import { sampleTransform } from '../../core/editing';
import { apply } from '../../core/runtime/math';
import { displayPivotOffset, slotDisplayWorld } from '../../core/runtime/skeleton';
import { slotVisualCenter } from '../../core/slotPose';
import { vertexWeightPies } from '../../core/weightPie';
import { classifyMeshEdges, findMeshForPlayer, isMeshDisplay, meshEdges, outlineEdges, readUserEdges } from '../../core/meshEdit';
import { outlineSelfIntersects, type Point2 } from '../../core/triangulate';
import { boundingBoxOf, boundingBoxPoints } from '../../core/bboxEdit';
import { computeSelectionGizmo } from '../../core/multiTransform';
import { computeSlotOutline, quadAngleDeg, type Quad2D, type SlotOutlineGeometry } from '../../core/slotOutline';
import { isSheetArmature } from '../../core/sheetEdit';
import { ikRoleOf } from '../../core/ikEdit';
import { drawOrder } from '../../core/zorderEdit';
import { ikTimelineOf } from '../../core/ikKeyEdit';
import { onionFrames } from '../onionSkin';
import { computeBoneGeometry } from './stagePicking';
import {
  longestOutlineEdge,
  WEIGHT_PIE_PX,
  type StageDragState,
  type StageStateSnapshot,
} from './stageTypes';

export interface RenderStageFrameContext {
  player: Player;
  renderer: StageRenderer;
  showBones: boolean;
  state: StageStateSnapshot;
  scale: number;
  pan: { x: number; y: number };
  atlasUrl: string | null;
  textureReady: boolean;
  alphaMaskReady: boolean;
  hiddenBones: Set<string>;
  lockedSlots: Set<string>;
  selectedSlots: Set<string>;
  hoverBone: string | null;
  hoverSlot: string | null;
  externalHover: { kind: 'bone' | 'slot'; name: string } | null;
  anatomyMode: boolean;
  marquee: { x0: number; y0: number; x1: number; y1: number } | null;
  selectedMeshVertices: Set<number>;
  drag: StageDragState | null;
  outlinePick: { slot: string; kind: 'vertex' | 'edge'; vertices: number[] } | null;
  createPreview: { x: number; y: number } | null;
  createFrom: { x: number; y: number } | null;
  itemsRef: MutableRefObject<RenderItem[]>;
  outlinePointsRef: MutableRefObject<Array<{ x: number; y: number }>>;
  frameBorderSigRef: MutableRefObject<string>;
  frameEdgeCountRef: MutableRefObject<number>;
  weightVertexRef: MutableRefObject<number | null>;
  hoverWeightRef: MutableRefObject<number | null>;
  weightPieCountRef: MutableRefObject<number>;
  overlaySigRef: MutableRefObject<string>;
  meshMarqueeRef: MutableRefObject<[number, number, number, number] | null>;
  cursorWorldRef: MutableRefObject<{ x: number; y: number } | null>;
  hoverEdgeRef: MutableRefObject<{ slot: string; index: number; a: number; b: number; t: number; wx: number; wy: number } | null>;
  hoverUserEdgeRef: MutableRefObject<{ slot: string; index: number } | null>;
  hoverMeshVertexRef: MutableRefObject<{ slot: string; vertex: number } | null>;
  connectTargetRef: MutableRefObject<{ slot: string; vertex: number } | null>;
  pendingVertexRef: MutableRefObject<{ slot: string; vertex: number } | null>;
  syncView: () => void;
  fps: number;
  frameMs: number;
}

/**
 * DEV 探针（`window.__boneStudio`）的重建节流。
 * 它要把全部骨骼世界矩阵、每个对象的拾取盒、每个网格的边表都摆出来 —— 337 骨骼工程里
 * 逐帧重建实测占 26% 主线程（`computeSelectionGizmo` + 上千个数组）。重字段按 200ms 重建，
 * 帧率 / 耗时 / 帧号 / 对象数这几个判据常用的字段仍然每帧刷新。
 */
const PROBE_INTERVAL_MS = 200;
let probeBuiltAt = 0;
let probeSnapshot: Record<string, unknown> | null = null;
const boneChildrenCache = new WeakMap<object, Map<number, number[]>>();

function getBoneChildren(skeleton: Player['skeleton']): Map<number, number[]> {
  let cached = boneChildrenCache.get(skeleton);
  if (cached) return cached;
  cached = new Map<number, number[]>();
  skeleton.bones.forEach((bone, boneIndex) => {
    if (bone.parent < 0) return;
    const list = cached!.get(bone.parent);
    if (list) list.push(boneIndex);
    else cached!.set(bone.parent, [boneIndex]);
  });
  boneChildrenCache.set(skeleton, cached);
  return cached;
}

export function renderStageFrame(ctx: RenderStageFrameContext): number {
  const {
    player, renderer, showBones, state, scale, pan, atlasUrl, alphaMaskReady,
    hiddenBones, lockedSlots, selectedSlots, hoverBone, hoverSlot, externalHover,
    anatomyMode, marquee, selectedMeshVertices, drag, outlinePick,
    createPreview, createFrom, itemsRef, outlinePointsRef, frameBorderSigRef,
    frameEdgeCountRef, weightVertexRef, hoverWeightRef, weightPieCountRef,
    overlaySigRef, meshMarqueeRef, cursorWorldRef, hoverEdgeRef, hoverUserEdgeRef,
    hoverMeshVertexRef, connectTargetRef, pendingVertexRef, syncView, fps,
  } = ctx;

  const started = performance.now();
  if (state.tool !== 'meshOutline' && outlinePointsRef.current.length > 0) {
    outlinePointsRef.current = [];
  }
  const hidden = state.hiddenSlots;
  // 隐藏图片仍需更新骨架供拾取和骨片绘制，但不需要生成贴图顶点或采样前后帧。
  if (state.hideImages) player.applyPose();
  let items = state.hideImages ? [] : player.renderItems();
  if (hidden.size > 0) items = items.filter((item) => !hidden.has(item.slot));
  itemsRef.current = items;
  renderer.setCamera(scale, pan.x, pan.y);
  syncView();
  renderer.draw(items);

  let ghostCount = 0;
  let ghostMeshCount = 0;
  const onionPrevOn = state.onionPrev ?? !!state.onion;
  const onionNextOn = state.onionNext ?? !!state.onion;
  if (!state.hideImages && ctx.textureReady && (onionPrevOn || onionNextOn)
    && !player.playing && !player.setupPose && player.duration > 0) {
    const at = player.position;
    const keep = (list: RenderItem[]) => (hidden.size > 0 ? list.filter((entry) => !hidden.has(entry.slot)) : list);
    const batches: Array<{ key: string; items: RenderItem[] }> = [];
    const collectGhost = (key: string, frame: number, tint: number, alpha: number) => {
      const list: RenderItem[] = [];
      for (const entry of player.renderItemsAt(frame)) {
        list.push({ ...entry, tint, darkTint: undefined, alpha: entry.alpha * alpha });
      }
      batches.push({ key, items: keep(list) });
    };
    const frames = onionFrames(at, player.duration ?? 0);
    if (frames) {
      const before = Math.max(1, state.onionBefore ?? 1);
      const after = Math.max(1, state.onionAfter ?? 1);
      const fade = (step: number, count: number) => 0.3 * (1 - (step - 1) / (count + 1));
      const span = Math.max(1, Math.round(player.duration ?? 0));
      const wrap = (frame: number) => ((frame % span) + span) % span;
      if (onionPrevOn) for (let step = 1; step <= before; step++) collectGhost(`prev${step}`, step === 1 ? frames.prev : wrap(Math.round(at) - step), 0xff7a7a, fade(step, before));
      if (onionNextOn) for (let step = 1; step <= after; step++) collectGhost(`next${step}`, step === 1 ? frames.next : wrap(Math.round(at) + step), 0x7ab8ff, fade(step, after));
    }
    player.applyPose();
    renderer.drawGhosts(batches);
    ghostCount = batches.reduce((sum, batch) => sum + batch.items.length, 0);
    ghostMeshCount = renderer.ghostVisibleCount();
  } else {
    renderer.drawGhosts([]);
  }

  const frameBorderSig = state.showFrameBorder
    ? `${state.version ?? 0}|${player.position.toFixed(3)}|${items.length}|${scale.toFixed(4)}`
    : '';
  if (frameBorderSig !== frameBorderSigRef.current) {
    frameBorderSigRef.current = frameBorderSig;
    const frameEdges: Array<[number, number, number, number]> = [];
    if (state.showFrameBorder) {
      for (const item of items) {
        const p = item.positions;
        if (item.kind === 'image' && p.length >= 8) {
          for (let i = 0; i < 4; i++) {
            const j = (i + 1) % 4;
            frameEdges.push([p[i * 2], p[i * 2 + 1], p[j * 2], p[j * 2 + 1]]);
          }
          continue;
        }
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (let i = 0; i + 1 < p.length; i += 2) {
          minX = Math.min(minX, p[i]);
          maxX = Math.max(maxX, p[i]);
          minY = Math.min(minY, p[i + 1]);
          maxY = Math.max(maxY, p[i + 1]);
        }
        if (Number.isFinite(minX)) {
          frameEdges.push(
            [minX, minY, maxX, minY], [maxX, minY, maxX, maxY],
            [maxX, maxY, minX, maxY], [minX, maxY, minX, minY],
          );
        }
      }
    }
    frameEdgeCountRef.current = frameEdges.length;
    renderer.drawFrameOverlay(frameEdges);
  }

  const { joints, segments } = computeBoneGeometry(
    player, state.selectedBones, hoverBone, externalHover, hiddenBones,
  );
  if (createPreview && createFrom) {
    const dx = createPreview.x - createFrom.x;
    const dy = createPreview.y - createFrom.y;
    segments.push({ x: createFrom.x, y: createFrom.y, angle: Math.atan2(dy, dx), length: Math.hypot(dx, dy), selected: true });
  }
  const selected = state.selectedBone;
  const index = selected ? player.skeleton.boneIndexByName.get(selected) ?? -1 : -1;
  const marqueeWorld: [number, number, number, number] | undefined = marquee
    ? [
        (marquee.x0 - pan.x) / Math.max(0.0001, scale),
        (marquee.y0 - pan.y) / Math.max(0.0001, scale),
        (marquee.x1 - pan.x) / Math.max(0.0001, scale),
        (marquee.y1 - pan.y) / Math.max(0.0001, scale),
      ]
    : undefined;
  if (showBones) {
    const selectedIdx = state.selectedBones
      ? [...state.selectedBones]
          .map((boneName) => player.skeleton.boneIndexByName.get(boneName) ?? -1)
          .filter((i2) => i2 >= 0)
      : [];
    const extBoneHover = externalHover?.kind === 'bone' ? externalHover.name : null;
    const linkName = hoverBone ?? extBoneHover ?? selected;
    const bones = player.skeleton.bones;
    const seeds: number[] = [];
    if (index >= 0) seeds.push(index);
    for (const extra of selectedIdx) if (!seeds.includes(extra)) seeds.push(extra);
    const links: Array<{ joint: number; parent: number }> = [];
    const seen = new Set<number>();
    const childrenOf = seeds.length > 0 ? getBoneChildren(player.skeleton) : null;
    const addChain = (seed: number) => {
      let cursor = seed;
      while (cursor >= 0 && !seen.has(cursor)) {
        seen.add(cursor);
        const parent = bones[cursor].parent;
        if (parent >= 0) links.push({ joint: cursor, parent });
        cursor = parent;
      }
      const stack = [seed];
      while (stack.length > 0) {
        const node = stack.pop() as number;
        for (const child of childrenOf?.get(node) ?? []) {
          if (seen.has(child)) continue;
          seen.add(child);
          links.push({ joint: child, parent: node });
          stack.push(child);
        }
      }
    };
    if (seeds.length > 0) {
      for (const seed of seeds) addChain(seed);
    } else if (linkName) {
      const hoverIndex = player.skeleton.boneIndexByName.get(linkName) ?? -1;
      const parent = hoverIndex >= 0 ? bones[hoverIndex].parent : -1;
      if (hoverIndex >= 0 && parent >= 0) links.push({ joint: hoverIndex, parent });
    }
    if (index >= 0 && segments[index]) {
      const active = state.tool;
      if (active === 'rotate') segments[index].accent = 'red';
      else if (active === 'scale' || active === 'free') segments[index].accent = 'cyan';
    }
    renderer.drawBoneOverlay(segments, joints, links, selectedIdx, marqueeWorld);
  } else if (index >= 0) {
    renderer.drawBoneOverlay([], [joints[index]], undefined, undefined, marqueeWorld);
  } else {
    renderer.drawBoneOverlay([], [], undefined, undefined, marqueeWorld);
  }

  const bboxSlotName = state.selectedSlot;
  const bboxDisplay = bboxSlotName ? boundingBoxOf(player.skeleton.armature, bboxSlotName) : null;
  const bboxLocal = boundingBoxPoints(bboxDisplay);
  const bboxWorldPts: Array<[number, number]> = [];
  if (bboxLocal.length > 0 && bboxSlotName) {
    const bboxRuntime = player.skeleton.slots.find((entry) => entry.name === bboxSlotName);
    const bm = bboxRuntime && bboxRuntime.parentBone >= 0
      ? player.skeleton.bones[bboxRuntime.parentBone].world
      : [1, 0, 0, 1, 0, 0];
    for (const [lx, ly] of bboxLocal) {
      bboxWorldPts.push([bm[0] * lx + bm[2] * ly + bm[4], bm[1] * lx + bm[3] * ly + bm[5]]);
    }
  }
  const weightSlot = state.tool === 'weight' ? state.selectedSlot : null;
  if (!weightSlot) weightVertexRef.current = null;
  const weightItem = weightSlot
    ? items.find((item) => item.kind === 'mesh' && item.slot === weightSlot)
    : undefined;
  const poseKey = `${player.skeleton.skinName ?? ''}|${player.animation?.name ?? ''}|${player.setupPose}|${player.position.toFixed(3)}`;
  const weightSig = weightItem
    ? `weight|${weightSlot}|${state.version ?? 0}|${poseKey}|${scale.toFixed(4)}|${pan.x.toFixed(2)}|${pan.y.toFixed(2)}|${weightVertexRef.current ?? -1}|h${hoverWeightRef.current ?? -1}|${weightItem.positions.length}`
    : '';
  const activeMeshSlot = state.meshEditSlot;
  const selectedVertKey = [...selectedMeshVertices].sort((a, b) => a - b).join(',');
  const connectDragging = drag?.mode === 'meshConnect';
  const marqueeRect = meshMarqueeRef.current;
  const cursorNow = (connectDragging || state.tool === 'meshOutline') ? cursorWorldRef.current : null;
  const gridTool = bboxWorldPts.length > 0 || state.tool === 'mesh' || state.tool === 'meshAdd'
    || state.tool === 'meshDelete' || state.tool === 'meshEdge' || state.tool === 'meshOutline';
  const overlaySig = gridTool
    ? `${state.tool}|${activeMeshSlot ?? ''}|${state.version ?? 0}|bb:${bboxWorldPts.length}|${outlinePointsRef.current.length}|${poseKey}|`
      + `${scale.toFixed(4)}|${pan.x.toFixed(2)}|${pan.y.toFixed(2)}|`
      + `${hoverEdgeRef.current?.slot ?? ''}:${hoverEdgeRef.current?.index ?? -1}:${hoverEdgeRef.current?.t.toFixed(3) ?? ''}|`
      + `${hoverUserEdgeRef.current?.slot ?? ''}:${hoverUserEdgeRef.current?.index ?? -1}|`
      + `${hoverMeshVertexRef.current?.slot ?? ''}:${hoverMeshVertexRef.current?.vertex ?? -1}|`
      + `sel:${selectedVertKey}|`
      + `ct:${connectTargetRef.current?.vertex ?? -1}|cd:${connectDragging ? 1 : 0}|`
      + `mq:${marqueeRect ? marqueeRect.map((n) => n.toFixed(1)).join(',') : ''}|`
      + `cur:${cursorNow ? `${cursorNow.x.toFixed(1)},${cursorNow.y.toFixed(1)}` : ''}|`
      + `${pendingVertexRef.current?.slot ?? ''}:${pendingVertexRef.current?.vertex ?? -1}|${items.length}`
    : '';
  if (weightItem && weightSig !== overlaySigRef.current) {
    overlaySigRef.current = weightSig;
    const mesh = findMeshForPlayer(player, weightSlot!);
    const slices = vertexWeightPies(player.skeleton.armature, weightSlot!, mesh);
    const pies = slices.map((pie, vertex) => ({
      x: weightItem.positions[vertex * 2],
      y: weightItem.positions[vertex * 2 + 1],
      slices: pie,
    })).filter((pie) => Number.isFinite(pie.x) && Number.isFinite(pie.y));
    const contour: Array<[number, number, number, number]> = [];
    if (mesh) {
      for (const [a, b] of outlineEdges(mesh)) {
        if (b * 2 + 1 >= weightItem.positions.length) continue;
        contour.push([
          weightItem.positions[a * 2], weightItem.positions[a * 2 + 1],
          weightItem.positions[b * 2], weightItem.positions[b * 2 + 1],
        ]);
      }
    }
    weightPieCountRef.current = pies.length;
    renderer.drawMeshOverlay({
      edges: contour,
      pies,
      piePx: 1 / Math.max(0.05, Math.abs(scale)),
      pieScreen: WEIGHT_PIE_PX,
      selectedPie: weightVertexRef.current ?? undefined,
      hoverPie: hoverWeightRef.current ?? undefined,
    });
  } else if (!weightSlot && gridTool && overlaySig !== overlaySigRef.current) {
    overlaySigRef.current = overlaySig;
    const px = 1 / Math.max(0.05, Math.abs(scale));
    const bboxLines: Array<[number, number, number, number]> = [];
    for (let i = 0; i < bboxWorldPts.length; i++) {
      const j = (i + 1) % bboxWorldPts.length;
      bboxLines.push([bboxWorldPts[i][0], bboxWorldPts[i][1], bboxWorldPts[j][0], bboxWorldPts[j][1]]);
    }
    const outlinePts = outlinePointsRef.current;
    const outlinePts2: Point2[] = outlinePts.map((pt) => [pt.x, pt.y]);
    const outlineClosing = outlinePts.length >= 3 && !!cursorNow
      && Math.hypot(cursorNow.x - outlinePts[0].x, cursorNow.y - outlinePts[0].y) <= 10 * px;
    const outlineInvalid = outlinePts.length >= 2 && !!cursorNow
      ? (outlineClosing
        ? outlineSelfIntersects(outlinePts2, undefined, true)
        : outlineSelfIntersects(outlinePts2, [cursorNow.x, cursorNow.y], false))
      : false;
    const outlinePreview = outlinePts.length > 0 ? {
      points: outlinePts2,
      cursor: cursorNow ? [cursorNow.x, cursorNow.y] as [number, number] : undefined,
      closing: outlineClosing,
      invalid: outlineInvalid,
    } : undefined;

    const boundsEdges: Array<[number, number, number, number]> = [];
    if (state.tool === 'meshOutline') {
      const targetSlot = activeMeshSlot ?? state.selectedSlot;
      if (targetSlot) {
        const slot = player.skeleton.slots.find((entry) => entry.name === targetSlot);
        const display = player.skeleton.skinSlots.get(targetSlot)?.display?.[slot?.displayIndex ?? 0];
        const regionName = display?.path ?? display?.name;
        const region = regionName ? player.atlas?.byName.get(regionName) : undefined;
        const worldMat = slotDisplayWorld(player.skeleton, targetSlot);
        if (display && region && worldMat && display.type !== 'boundingBox' && display.type !== 3) {
          const origin = isMeshDisplay(display)
            ? { x: region.width / 2, y: region.height / 2 }
            : displayPivotOffset(display, region);
          const x0 = -origin.x;
          const y0 = -origin.y;
          const x1 = x0 + region.width;
          const y1 = y0 + region.height;
          const corners: Array<[number, number]> = [
            apply(worldMat, x0, y0),
            apply(worldMat, x1, y0),
            apply(worldMat, x1, y1),
            apply(worldMat, x0, y1),
          ];
          for (let i = 0; i < 4; i++) {
            const j = (i + 1) % 4;
            boundsEdges.push([corners[i][0], corners[i][1], corners[j][0], corners[j][1]]);
          }
        }
      }
    }

    const meshOutlineLines: Array<[number, number, number, number]> = [];
    const autoLines: Array<[number, number, number, number]> = [];
    const userLines: Array<[number, number, number, number]> = [];
    const meshJoints: Array<[number, number]> = [];
    const meshVertices: Array<[number, number]> = [];
    for (const [x, y] of bboxWorldPts) meshJoints.push([x, y]);
    const hover = hoverEdgeRef.current;
    const hoverUser = hoverUserEdgeRef.current;
    const pending = pendingVertexRef.current;
    let highlight = -1;
    let highlightUser: [number, number, number, number] | undefined;
    let pendingWorld: [number, number] | undefined;
    let edgePreviewPoint: [number, number] | undefined;
    let connectPreview: [number, number, number, number] | undefined;
    let hoverVertexIndex: number | undefined;
    const selectedVertList: number[] = [];

    const isMeshTool = state.tool === 'mesh' || state.tool === 'meshAdd'
      || state.tool === 'meshDelete' || state.tool === 'meshEdge';
    for (const item of items) {
      if (item.kind !== 'mesh') continue;
      if (state.tool === 'meshOutline') continue;
      if (activeMeshSlot && isMeshTool && item.slot !== activeMeshSlot) continue;
      const mesh = findMeshForPlayer(player, item.slot);
      if (!mesh) continue;
      const classified = classifyMeshEdges(mesh);
      for (const [a, b] of classified.outline) {
        if (a * 2 + 1 >= item.positions.length || b * 2 + 1 >= item.positions.length) continue;
        meshOutlineLines.push([
          item.positions[a * 2], item.positions[a * 2 + 1],
          item.positions[b * 2], item.positions[b * 2 + 1],
        ]);
      }
      const autoBase = autoLines.length;
      for (const [a, b] of classified.auto) {
        if (a * 2 + 1 >= item.positions.length || b * 2 + 1 >= item.positions.length) continue;
        autoLines.push([
          item.positions[a * 2], item.positions[a * 2 + 1],
          item.positions[b * 2], item.positions[b * 2 + 1],
        ]);
      }
      for (const [edgeIndex, [a, b]] of readUserEdges(mesh).entries()) {
        if (a * 2 + 1 >= item.positions.length || b * 2 + 1 >= item.positions.length) continue;
        const line: [number, number, number, number] = [
          item.positions[a * 2], item.positions[a * 2 + 1],
          item.positions[b * 2], item.positions[b * 2 + 1],
        ];
        userLines.push(line);
        if (hoverUser && hoverUser.slot === item.slot && hoverUser.index === edgeIndex) {
          highlightUser = line;
        }
      }
      if (isMeshTool && (!activeMeshSlot || item.slot === activeMeshSlot) && meshVertices.length === 0) {
        for (let v = 0; v * 2 + 1 < item.positions.length; v++) {
          meshVertices.push([item.positions[v * 2], item.positions[v * 2 + 1]]);
          if (selectedMeshVertices.has(v)) selectedVertList.push(v);
        }
        if (hoverMeshVertexRef.current && hoverMeshVertexRef.current.slot === item.slot) {
          hoverVertexIndex = hoverMeshVertexRef.current.vertex;
        }
        if (connectTargetRef.current && connectTargetRef.current.slot === item.slot) {
          hoverVertexIndex = connectTargetRef.current.vertex;
        }
      }
      if (pending && pending.slot === item.slot && pending.vertex * 2 + 1 < item.positions.length) {
        pendingWorld = [item.positions[pending.vertex * 2], item.positions[pending.vertex * 2 + 1]];
      }
      if (hover && hover.slot === item.slot) {
        edgePreviewPoint = [hover.wx, hover.wy];
        const lo = Math.min(hover.a, hover.b);
        const hi = Math.max(hover.a, hover.b);
        const autoIdx = classified.auto.findIndex(([x, y]) => Math.min(x, y) === lo && Math.max(x, y) === hi);
        if (autoIdx >= 0) highlight = autoBase + autoIdx;
      }
      if (connectDragging && drag?.connectFrom?.slot === item.slot) {
        const fv = drag.connectFrom.vertex;
        if (fv * 2 + 1 < item.positions.length) {
          const fx = item.positions[fv * 2];
          const fy = item.positions[fv * 2 + 1];
          const ct = connectTargetRef.current;
          const tx = ct && ct.slot === item.slot && ct.vertex * 2 + 1 < item.positions.length
            ? item.positions[ct.vertex * 2]
            : (cursorNow?.x ?? fx);
          const ty = ct && ct.slot === item.slot && ct.vertex * 2 + 1 < item.positions.length
            ? item.positions[ct.vertex * 2 + 1]
            : (cursorNow?.y ?? fy);
          connectPreview = [fx, fy, tx, ty];
        }
      }
    }
    renderer.drawMeshOverlay({
      px,
      edges: bboxLines,
      outlineEdges: meshOutlineLines,
      autoEdges: autoLines,
      userEdges: userLines,
      boundsEdges,
      joints: meshJoints,
      vertices: meshVertices,
      selectedVertices: selectedVertList,
      hoverVertex: hoverVertexIndex,
      edgePreviewPoint,
      connectPreview,
      outlinePreview,
      meshMarquee: marqueeRect ?? undefined,
      highlightEdge: highlight >= 0 ? highlight : undefined,
      highlightUserEdge: highlightUser,
      pendingVertex: pendingWorld,
    });
  } else if (!weightItem && (weightSlot || !gridTool) && overlaySigRef.current) {
    overlaySigRef.current = '';
    weightPieCountRef.current = 0;
    hoverEdgeRef.current = null;
    hoverUserEdgeRef.current = null;
    hoverMeshVertexRef.current = null;
    connectTargetRef.current = null;
    hoverWeightRef.current = null;
    pendingVertexRef.current = null;
    renderer.drawMeshOverlay();
  }

  const outlineSlot = state.selectedSlot;
  const outlineOf = (slot: string): SlotOutlineGeometry => computeSlotOutline(
    items.find((entry) => entry.slot === slot),
  );
  const selectedSlotSet = new Set<string>(selectedSlots);
  if (outlineSlot) selectedSlotSet.add(outlineSlot);
  const drawSlotSet = new Set<string>(
    [...selectedSlotSet].filter((slotName) => !(gridTool && activeMeshSlot && slotName === activeMeshSlot)),
  );
  let drawnSlotQuads: Quad2D[] = [];
  let drawnSlotEdgesCount = 0;
  let drawnSlotRectsCount = 0;
  if (drawSlotSet.size === 0) {
    renderer.drawSlotOverlay({});
  } else if (drawSlotSet.size === 1) {
    const [only] = drawSlotSet;
    const geom = outlineOf(only);
    if (geom.quad) drawnSlotQuads = [geom.quad];
    drawnSlotEdgesCount = geom.edges?.length ?? 0;
    drawnSlotRectsCount = geom.rect ? 1 : 0;
    renderer.drawSlotOverlay(geom);
  } else {
    const mergedEdges: Array<[number, number, number, number]> = [];
    const mergedPoints: Array<[number, number]> = [];
    const mergedQuads: Quad2D[] = [];
    const mergedRects: Array<[number, number, number, number]> = [];
    for (const slotName of drawSlotSet) {
      const part = outlineOf(slotName);
      if (part.edges) mergedEdges.push(...part.edges);
      if (part.points && slotName === outlineSlot) mergedPoints.push(...part.points);
      if (part.quad) mergedQuads.push(part.quad);
      if (part.rect) mergedRects.push(part.rect);
    }
    drawnSlotQuads = mergedQuads;
    drawnSlotEdgesCount = mergedEdges.length;
    drawnSlotRectsCount = mergedRects.length;
    renderer.drawSlotOverlay({ edges: mergedEdges, points: mergedPoints, quads: mergedQuads, rects: mergedRects });
  }
  const hoverSlotName = hoverSlot ?? (externalHover?.kind === 'slot' ? externalHover.name : null);
  const hoverOutlineGeom: SlotOutlineGeometry = hoverSlotName && !selectedSlotSet.has(hoverSlotName)
    ? outlineOf(hoverSlotName)
    : {};
  renderer.drawHoverOutline(hoverOutlineGeom);

  renderer.setAnatomyMode(anatomyMode);
  renderer.render();
  const nextFrameMs = ctx.frameMs * 0.85 + (performance.now() - started) * 0.15;

  if (import.meta.env.DEV) {
    const probeNow = performance.now();
    // 停止播放或结束拖拽后可能不再重绘，最后一次必须留下完整快照。
    if (probeSnapshot && (player.playing || drag) && probeNow - probeBuiltAt < PROBE_INTERVAL_MS) {
      // 走快路径：只刷新轻量字段，重字段沿用上一次（≤200ms 旧值）
      probeSnapshot.fps = Number(fps.toFixed(1));
      probeSnapshot.ms = Number(nextFrameMs.toFixed(2));
      probeSnapshot.frame = Number(player.position.toFixed(3));
      probeSnapshot.items = items.length;
    } else {
    probeBuiltAt = probeNow;
    const first = items[0];
    const gizmoInfo = computeSelectionGizmo({
      player,
      selectedBone: state.selectedBone,
      selectedBones: state.selectedBones,
      selectedSlot: state.selectedSlot,
      selectedSlots,
      showBones: !!showBones,
      anatomyMode,
      scale,
    });
    const snapshot: Record<string, unknown> = {
      items: items.length,
      gizmoPos: gizmoInfo
        ? {
          kind: gizmoInfo.kind,
          anchor: gizmoInfo.anchorName,
          worldX: Number(gizmoInfo.worldX.toFixed(3)),
          worldY: Number(gizmoInfo.worldY.toFixed(3)),
          count: gizmoInfo.count,
        }
        : null,
      onion: !!state.onion,
      ghosts: ghostCount,
      frameBorder: frameEdgeCountRef.current,
      frameBorderOn: !!state.showFrameBorder,
      outlinePoints: outlinePointsRef.current.length,
      selectedBones: state.selectedBones?.size ?? 0,
      ghostMeshes: ghostMeshCount,
      fps: Number(fps.toFixed(1)),
      ms: Number(nextFrameMs.toFixed(2)),
      scale: Number(scale.toFixed(4)),
      pan: { ...pan },
      tool: state.tool,
      weightPies: weightPieCountRef.current,
      anatomyMode,
      showBones: !!showBones,
      marqueeVisible: renderer.marqueeVisible(),
      marquee: marqueeWorld ?? null,
      hoverSlot: hoverSlot ?? (externalHover?.kind === 'slot' ? externalHover.name : null),
      externalHover: externalHover ? { ...externalHover } : null,
      hoverMesh: renderer.hoverDebug(),
      hoverOutline: {
        quad: hoverOutlineGeom.quad
          ? {
            corners: hoverOutlineGeom.quad.map((n) => Number(n.toFixed(3))),
            angleDeg: Number(quadAngleDeg(hoverOutlineGeom.quad).toFixed(2)),
          }
          : null,
        edges: hoverOutlineGeom.edges?.length ?? 0,
        hasRect: Boolean(hoverOutlineGeom.rect),
      },
      hiddenBones: [...hiddenBones],
      lockedBones: [...(state.lockedBones ?? [])],
      slotOrder: player.skeleton.slots.map((entry) => entry.name),
      drawOrder: drawOrder(player),
      slotParents: (() => {
        const out: Record<string, string> = {};
        for (const entry of player.skeleton.armature.slot ?? []) out[entry.name] = entry.parent;
        return out;
      })(),
      boneOrder: player.skeleton.bones.map((entry) => entry.name),
      sheetFrames: (() => {
        const armature = player.skeleton.armature;
        if (!isSheetArmature(armature)) return null;
        const slotName = armature.slot?.[0]?.name;
        return (slotName ? player.skeleton.skinSlots.get(slotName)?.display?.length : 0) ?? 0;
      })(),
      hiddenSlots: [...(state.hiddenSlots ?? [])],
      displayKinds: (() => {
        const out: Record<string, string> = {};
        for (const slot of player.skeleton.slots) {
          const display = player.skeleton.skinSlots.get(slot.name)?.display?.[slot.displayIndex ?? 0];
          if (display) out[slot.name] = String(display.type ?? 'image');
        }
        return out;
      })(),
      lockedSlots: [...lockedSlots],
      selectedSlots: [...selectedSlots],
      worldAlpha: Number(renderer.world.alpha.toFixed(3)),
      pendingVertex: pendingVertexRef.current
        ? { slot: pendingVertexRef.current.slot, vertex: pendingVertexRef.current.vertex }
        : null,
      selected,
      frame: Number(player.position.toFixed(3)),
      bones: player.skeleton.bones.length,
      selectedKeys: player.animation?.bone?.find((t) => t.name === selected)?.frame?.length ?? 0,
      ikTarget: (() => {
        const entry = selected ? ikRoleOf(player.skeleton.armature, selected) : null;
        return entry?.constraint.target ?? null;
      })(),
      ikRole: (() => {
        const entry = selected ? ikRoleOf(player.skeleton.armature, selected) : null;
        return entry?.role ?? null;
      })(),
      ikKeys: (() => {
        const entry = selected ? ikRoleOf(player.skeleton.armature, selected) : null;
        const animation = player.animation;
        if (!entry || !animation) return 0;
        return ikTimelineOf(animation, entry.constraint.name)?.frame?.length ?? 0;
      })(),
      slots: player.skeleton.slots.length,
      slotCenters: (() => {
        const out: Record<string, number[]> = {};
        for (const slot of player.skeleton.slots) {
          const center = slotVisualCenter(player, slot.name);
          if (center) out[slot.name] = [center.x, center.y];
        }
        return out;
      })(),
      displayWorlds: (() => {
        const out: Record<string, number[]> = {};
        for (const slot of player.skeleton.slots) {
          const world = slotDisplayWorld(player.skeleton, slot.name);
          if (world) out[slot.name] = [world[4], world[5]];
        }
        return out;
      })(),
      selectedWorld: (() => {
        const bone = player.skeleton.bones.find((b) => b.name === selected);
        return bone ? [bone.world[4], bone.world[5]] : null;
      })(),
      boneWorlds: (() => {
        const out: Record<string, number[]> = {};
        for (const bone of player.skeleton.bones) out[bone.name] = [bone.world[4], bone.world[5]];
        return out;
      })(),
      displayIndexes: (() => {
        const out: Record<string, number> = {};
        for (const slot of player.skeleton.slots) out[slot.name] = slot.displayIndex ?? 0;
        return out;
      })(),
      selectedSlot: state.selectedSlot ?? null,
      selectedMeshVertices: [...selectedMeshVertices],
      hoverMeshVertex: hoverMeshVertexRef.current ? { ...hoverMeshVertexRef.current } : null,
      atlasUrl,
      alphaMaskReady,
      pickItems: items.map((item) => {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (let i = 0; i + 1 < item.positions.length; i += 2) {
          minX = Math.min(minX, item.positions[i]);
          maxX = Math.max(maxX, item.positions[i]);
          minY = Math.min(minY, item.positions[i + 1]);
          maxY = Math.max(maxY, item.positions[i + 1]);
        }
        return {
          slot: item.slot,
          kind: item.kind,
          bbox: Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null,
          positions: item.kind === 'image' ? Array.from(item.positions) : [],
          uvs: item.kind === 'image' ? Array.from(item.uvs) : [],
        };
      }),
      outlinePick: outlinePick
        ? { slot: outlinePick.slot, kind: outlinePick.kind, vertices: outlinePick.vertices }
        : null,
      slotOutline: (() => {
        const outline = outlineSlot ? outlineOf(outlineSlot) : {};
        return {
          edges: outline.edges?.length ?? drawnSlotEdgesCount,
          points: outline.points?.length ?? 0,
          rect: Boolean(outline.rect || outline.quad),
          quads: drawnSlotQuads.map((q) => ({
            corners: q.map((n) => Number(n.toFixed(3))),
            angleDeg: Number(quadAngleDeg(q).toFixed(2)),
          })),
          aabbRects: drawnSlotRectsCount,
          sample: outline.edges?.[0] ?? outline.quad ?? outline.rect ?? null,
          longestEdge: longestOutlineEdge(outline.edges),
        };
      })(),
      hoverBone: hoverBone ?? (externalHover?.kind === 'bone' ? externalHover.name : null),
      selectedRotation: (() => {
        if (!selected) return null;
        const values = sampleTransform(player, selected, player.position);
        return Number(values.skX.toFixed(3));
      })(),
      selectedScale: (() => {
        if (!selected) return null;
        const values = sampleTransform(player, selected, player.position);
        return Number(values.scX.toFixed(4));
      })(),
      selectedLength: (() => {
        const bone = player.skeleton.bones.find((b) => b.name === selected);
        return bone ? bone.length : null;
      })(),
      boneJoints: player.skeleton.bones.slice(0, 12).map((b) => [b.name, b.world[4], b.world[5]]),
      ik: player.skeleton.armature.ik?.length ?? 0,
      ffd: (player.animation?.ffd ?? []).map((t) => ({ slot: t.slot, frames: (t.frame ?? []).length })),
      animation: player.animation?.name ?? null,
      ikDetail: (() => {
        const list = player.skeleton.armature.ik ?? [];
        const parentOf = (name: string) => player.skeleton.armature.bone.find((b) => b.name === name)?.parent ?? null;
        const found = list.find((c) => c.bone === selected)
          ?? list.find((c) => (c.chain ?? 1) === 2 && parentOf(c.bone) === selected);
        return found ? { name: found.name, bendPositive: found.bendPositive ?? null, weight: found.weight ?? null } : null;
      })(),
      surfaces: player.skeleton.surfaceInfo(),
      blends: Object.fromEntries(items.map((item) => [item.slot, item.blend])),
      first: first
        ? {
          kind: first.kind,
          slot: first.slot,
          blend: first.blend,
          region: (first as { region?: { name?: string } }).region?.name ?? null,
          positions: Array.from(first.positions.slice(0, 6)),
        }
        : null,
      meshes: items
        .filter((item) => item.kind === 'mesh')
        .map((item) => {
          const mesh = findMeshForPlayer(player, item.slot);
          const pairs = mesh ? meshEdges(mesh) : [];
          const drawn = mesh ? readUserEdges(mesh) : [];
          return {
            slot: item.slot,
            vertices: item.positions.length / 2,
            tris: item.triangles.length / 3,
            userEdges: drawn.length,
            outlineEdges: (mesh?.edges?.length ?? 0) / 2,
            edgeSamples: pairs.slice(0, 8).map(([a, b]) => [
              item.positions[a * 2], item.positions[a * 2 + 1],
              item.positions[b * 2], item.positions[b * 2 + 1],
            ]),
            positions: Array.from(item.positions.slice(0, 48)),
          };
        }),
    };
    probeSnapshot = snapshot;
    (window as unknown as Record<string, unknown>).__boneStudio = snapshot;
    }
  }
  return nextFrameMs;
}
