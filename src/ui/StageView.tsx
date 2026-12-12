import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import { Texture } from 'pixi.js';
import type { AlphaMask } from '../core/alphaHit';
import type { RenderItem } from '../core/runtime/skeleton';
import { StageRenderer } from '../render/pixiRenderer';
import type { Player } from '../core/player';
import { computeSelectionGizmo } from '../core/multiTransform';
import { colorToNumber } from '../core/project/settings';
import { loadAlphaMask } from './atlasAlpha';
import { isImageFile } from './fileTypes';
import { REGION_DRAG_MIME } from './SymbolLibraryTree';
import { renderStageFrame } from './stage/renderStageFrame';
import { publishStageHud } from './app/stageHud';
import { StageOverlays } from './stage/StageOverlays';
import {
  loadTexture,
  MAX_SCALE,
  MIN_SCALE,
  type StageDragState,
  type StageStateSnapshot,
  type StageStats,
  type StageViewProps,
} from './stage/stageTypes';
import { useStagePointer } from './stage/useStagePointer';

export type { StageStats, StageViewProps };

export function StageView(props: StageViewProps) {
  const itemsRef = useRef<RenderItem[]>([]);
  const {
    player, atlasUrl, pma, showBones, onion, onionPrev, onionNext, onionBefore = 1, onionAfter = 1,
    background, hiddenSlots, lockedBones, hideImages, disableBonePick, disableSlotPick, boneColor,
    imageSmooth, showFrameBorder, guides, onGuidesChange, showGuides, transformSpace, selectedBone,
    onSelectBone, scale, onScaleChange, fitToken, tool, version, onBeginEdit, onEditBone, onEditSlot,
    onFocusArea, onStats, onPaintWeight, weightVertex, onClearWeightVertex, onCreateBone,
    onMeshVertexMove, onMeshVertexRemove, onMeshEdgeAdd, onMeshVertexInsertInside, onMeshLineToggle,
    onOutlineComplete, meshEditSlot, selectedMeshVertices, onSelectMeshVertices, selectedSlot,
    onSelectSlot, bboxMode, weightBonePick, onAddWeightBone, ikTargetPick, onPickIkTarget,
    onBBoxAddEdge, onBBoxDeletePoint, selectedBones, onToggleBone, onToggleSlot, onSelectBonesRect, onSelectRect,
    onEditGroup, readonlyMode, onStageContextMenu, sheetDrag, sheetSlot, onSheetDrag, ffdMode, onFfdModeChange,
    onFfdVertexMove, onRegionDrop, onImageFileDrop, externalHover,
    rendererPreference = 'auto', highPerformance = true,
  } = props;

  const hostRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<StageRenderer | null>(null);
  const textureRef = useRef<Texture | null>(null);
  const alphaMaskRef = useRef<AlphaMask | null>(null);
  const atlasUrlRef = useRef<string | null>(atlasUrl);
  atlasUrlRef.current = atlasUrl;
  const panRef = useRef({ x: 0, y: 0 });
  const scaleRef = useRef(scale);
  const prevScaleRef = useRef(scale);
  const handledScaleRef = useRef<number | null>(null);
  const [ready, setReady] = useState(false);
  const [view, setView] = useState({ scale, panX: 0, panY: 0, w: 0, h: 0 });
  const needsDraw = useRef(true);
  const invalidate = useCallback(() => { needsDraw.current = true; }, []);
  // 每次提交合并到下一帧。只改 ref 的指针交互、纹理解码和画布尺寸变化另行通知。
  useEffect(invalidate);

  const syncView = useCallback(() => {
    const host = hostRef.current;
    if (!host) return;
    const next = { scale: scaleRef.current, panX: panRef.current.x, panY: panRef.current.y, w: host.clientWidth, h: host.clientHeight };
    setView((prev) => (prev.scale === next.scale && prev.panX === next.panX && prev.panY === next.panY && prev.w === next.w && prev.h === next.h ? prev : next));
  }, []);

  const dragRef = useRef<StageDragState | null>(null);
  const suppressContextMenuRef = useRef(false);
  const overlaySigRef = useRef('');
  const frameBorderSigRef = useRef('');
  const frameEdgeCountRef = useRef(0);
  const weightVertexRef = useRef<number | null>(null);
  const hoverWeightRef = useRef<number | null>(null);
  const [weightPointer, setWeightPointer] = useState(false);
  const weightPieCountRef = useRef(0);
  const pendingVertexRef = useRef<{ slot: string; vertex: number } | null>(null);
  const hoverUserEdgeRef = useRef<{ slot: string; index: number } | null>(null);
  const outlinePointsRef = useRef<Array<{ x: number; y: number }>>([]);
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const marqueeRef = useRef(marquee);
  marqueeRef.current = marquee;
  const [cameraVersion, setCameraVersion] = useState(0);
  const [hoverBone, setHoverBone] = useState<string | null>(null);
  const [hoverSlot, setHoverSlot] = useState<string | null>(null);
  const [outlinePick, setOutlinePick] = useState<{ slot: string; kind: 'vertex' | 'edge'; vertices: number[] } | null>(null);
  const outlinePickRef = useRef(outlinePick);
  outlinePickRef.current = outlinePick;
  const anatomyRef = useRef(false);
  anatomyRef.current = !!props.anatomyMode;
  const hiddenBonesRef = useRef<Set<string>>(new Set());
  hiddenBonesRef.current = props.hiddenBones ?? new Set<string>();
  const lockedSlotsRef = useRef<Set<string>>(new Set());
  lockedSlotsRef.current = props.lockedSlots ?? new Set<string>();
  const selectedSlotsRef = useRef<Set<string>>(new Set());
  selectedSlotsRef.current = props.selectedSlots ?? new Set<string>();

  useEffect(() => { setOutlinePick(null); }, [selectedSlot, tool]);
  const hoverBoneRef = useRef<string | null>(null);
  hoverBoneRef.current = hoverBone;
  const hoverSlotRef = useRef<string | null>(null);
  hoverSlotRef.current = hoverSlot;
  const externalHoverRef = useRef<{ kind: 'bone' | 'slot'; name: string } | null>(null);
  externalHoverRef.current = externalHover ?? null;
  const bumpCamera = () => setCameraVersion((value) => value + 1);

  const selectionGizmo = (() => {
    void cameraVersion;
    return computeSelectionGizmo({
      player,
      selectedBone,
      selectedBones,
      selectedSlot,
      selectedSlots: props.selectedSlots,
      showBones,
      anatomyMode: !!props.anatomyMode,
      scale,
    });
  })();

  const gizmo = selectionGizmo?.kind === 'bone'
    ? {
      name: selectionGizmo.anchorName,
      x: selectionGizmo.worldX * scale + panRef.current.x,
      y: selectionGizmo.worldY * scale + panRef.current.y,
      angle: selectionGizmo.angle ?? 0,
      length: selectionGizmo.length ?? 12,
      rawLength: selectionGizmo.rawLength ?? 0,
      angleRad: selectionGizmo.angleRad ?? 0,
    }
    : null;

  const slotGizmo = selectionGizmo?.kind === 'slot'
    ? {
      name: selectionGizmo.anchorName,
      x: selectionGizmo.worldX * scale + panRef.current.x,
      y: selectionGizmo.worldY * scale + panRef.current.y,
    }
    : null;

  const handleGizmo = selectionGizmo
    ? {
      x: selectionGizmo.worldX * scale + panRef.current.x,
      y: selectionGizmo.worldY * scale + panRef.current.y,
      count: selectionGizmo.count,
      kind: selectionGizmo.kind,
      anchorName: selectionGizmo.anchorName,
    }
    : null;

  const hoverEdgeRef = useRef<{ slot: string; index: number; a: number; b: number; t: number; wx: number; wy: number } | null>(null);
  const hoverMeshVertexRef = useRef<{ slot: string; vertex: number } | null>(null);
  const connectTargetRef = useRef<{ slot: string; vertex: number } | null>(null);
  const meshMarqueeRef = useRef<[number, number, number, number] | null>(null);
  const cursorWorldRef = useRef<{ x: number; y: number } | null>(null);
  const [meshPointerKind, setMeshPointerKind] = useState<'default' | 'move' | 'crosshair'>('default');
  const meshEditSlotRef = useRef<string | null>(meshEditSlot ?? null);
  meshEditSlotRef.current = meshEditSlot ?? null;
  const selectedMeshVerticesRef = useRef<Set<number>>(new Set());
  selectedMeshVerticesRef.current = selectedMeshVertices ?? new Set<number>();
  const createPreview = useRef<null | { x: number; y: number }>(null);
  const createFrom = useRef<null | { x: number; y: number }>(null);

  const stateSnapshot: StageStateSnapshot = {
    player, showBones, scale, tool, selectedBone, hiddenSlots, lockedBones, hideImages, disableBonePick,
    disableSlotPick, onSelectSlot, onion, onionPrev, onionNext, onionBefore, onionAfter,
    onSelectBone, onEditBone, onEditSlot, anatomyMode: !!props.anatomyMode, onBeginEdit, onStats,
    onCreateBone, onMeshVertexMove, onMeshVertexRemove, onMeshEdgeAdd, onMeshVertexInsertInside,
    onMeshLineToggle, onOutlineComplete, meshEditSlot: meshEditSlot ?? null, onSelectMeshVertices,
    selectedSlot, selectedSlots: props.selectedSlots, bboxMode, weightBonePick: !!weightBonePick, onAddWeightBone, onClearWeightVertex,
    ikTargetPick: !!ikTargetPick, onPickIkTarget, onBBoxAddEdge, onBBoxDeletePoint, selectedBones,
    onToggleBone, onToggleSlot, onSelectBonesRect, onSelectRect, onEditGroup, readonlyMode, ffdMode, onFfdModeChange, onFfdVertexMove, guides,
    onGuidesChange, showGuides, transformSpace, version, sheetDrag: !!sheetDrag,
    sheetSlot: sheetSlot ?? null, onSheetDrag, showFrameBorder: !!showFrameBorder,
  };
  const stateRef = useRef<StageStateSnapshot>(stateSnapshot);
  stateRef.current = stateSnapshot;
  scaleRef.current = scale;

  useEffect(() => { weightVertexRef.current = weightVertex ?? null; }, [weightVertex]);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    renderer.setBoneColor(colorToNumber(boneColor ?? '#6cc7ff'));
    renderer.setTextureSmoothing(imageSmooth ?? true);
  }, [boneColor, imageSmooth, ready]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const renderer = new StageRenderer();
    if (import.meta.env.DEV) (window as unknown as { __bonestudioRenderer?: StageRenderer }).__bonestudioRenderer = renderer;
    rendererRef.current = renderer;
    let disposed = false;
    void renderer.init(host, 0x000000, 0, { preference: rendererPreference, highPerformance }).then(() => {
      if (disposed) return;
      const texture = textureRef.current;
      renderer.setTexture(texture, texture?.width ?? 1, texture?.height ?? 1);
      renderer.resizeToHost();
      setReady(true);
    });
    // 网格连线、权重、轮廓和创建骨骼的预览会直接写 ref，不一定触发 React 更新。
    const events = ['pointerdown', 'pointerup', 'pointercancel', 'pointerleave', 'contextmenu', 'webglcontextrestored'];
    const onMove = () => {
      const tool = stateRef.current.tool;
      if (dragRef.current || tool.startsWith('mesh') || tool === 'weight') invalidate();
    };
    host.addEventListener('pointermove', onMove, true);
    for (const event of events) host.addEventListener(event, invalidate, true);
    return () => {
      disposed = true;
      host.removeEventListener('pointermove', onMove, true);
      for (const event of events) host.removeEventListener(event, invalidate, true);
      setReady(false);
      rendererRef.current = null;
      renderer.destroy();
    };
    // 后端偏好 / 高性能渲染只在 init 时生效：改设置就重建渲染器（纹理在 then 里重新绑定）
  }, [rendererPreference, highPerformance, invalidate]);

  useLayoutEffect(() => {
    let cancelled = false;
    // 切换文档时同时清掉旧图集和旧拾取遮罩，包括没有图集的新文档。
    textureRef.current = null;
    alphaMaskRef.current = null;
    rendererRef.current?.setTexture(null, 1, 1);
    if (!atlasUrl) return;
    void loadAlphaMask(atlasUrl).then((mask) => {
      if (cancelled) return;
      alphaMaskRef.current = mask;
      invalidate();
    });
    void loadTexture(atlasUrl, Boolean(pma)).then((texture) => {
      if (cancelled || !texture) return;
      textureRef.current = texture;
      rendererRef.current?.setTexture(texture, texture.width, texture.height);
      invalidate();
    });
    return () => { cancelled = true; };
  }, [atlasUrl, pma, invalidate]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !player) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const item of player.renderItems()) {
      for (let i = 0; i < item.positions.length; i += 2) {
        minX = Math.min(minX, item.positions[i]);
        maxX = Math.max(maxX, item.positions[i]);
        minY = Math.min(minY, item.positions[i + 1]);
        maxY = Math.max(maxY, item.positions[i + 1]);
      }
    }
    // 只记住点「适应窗口」时的取景范围。手动平移或缩放会替换 pan，之后保留用户的视角。
    const hasBounds = Number.isFinite(minX) && maxX > minX && maxY > minY;
    let fittedPan = panRef.current;
    const fit = () => {
      const width = host.clientWidth, height = host.clientHeight;
      if (width < 2 || height < 2 || panRef.current !== fittedPan) return;
      const ratio = Math.min(width / (maxX - minX), height / (maxY - minY));
      const next = hasBounds ? Math.max(MIN_SCALE, Math.min(MAX_SCALE, ratio * 0.82)) : 1;
      fittedPan = {
        x: (width - (hasBounds ? (minX + maxX) * next : 0)) / 2,
        y: (height - (hasBounds ? (minY + maxY) * next : 0)) / 2,
      };
      panRef.current = fittedPan;
      handledScaleRef.current = next;
      prevScaleRef.current = next;
      onScaleChange(next);
    };
    fit();
    const watch = new ResizeObserver(() => {
      rendererRef.current?.resizeToHost();
      fit();
      invalidate();
    });
    watch.observe(host);
    return () => watch.disconnect();
  }, [fitToken, player, onScaleChange, invalidate]);

  useEffect(() => {
    const prev = prevScaleRef.current;
    prevScaleRef.current = scale;
    if (handledScaleRef.current !== null && Math.abs(handledScaleRef.current - scale) < 1e-6) {
      handledScaleRef.current = null;
      return;
    }
    const host = hostRef.current;
    if (!host || prev <= 0 || Math.abs(scale - prev) < 1e-6) return;
    const cx = (host.clientWidth || 640) / 2;
    const cy = (host.clientHeight || 480) / 2;
    const ratio = scale / prev;
    const pan = panRef.current;
    panRef.current = { x: cx - (cx - pan.x) * ratio, y: cy - (cy - pan.y) * ratio };
    bumpCamera();
    syncView();
  }, [scale, syncView]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = host.getBoundingClientRect();
      const cx = event.clientX - rect.left;
      const cy = event.clientY - rect.top;
      const factor = Math.exp(-event.deltaY * 0.0016);
      const from = scaleRef.current;
      const to = Math.max(MIN_SCALE, Math.min(MAX_SCALE, from * factor));
      if (Math.abs(to - from) < 1e-6) return;
      const pan = panRef.current;
      const ratio = to / from;
      panRef.current = { x: cx - (cx - pan.x) * ratio, y: cy - (cy - pan.y) * ratio };
      handledScaleRef.current = to;
      onScaleChange(to);
      bumpCamera();
    };
    host.addEventListener('wheel', onWheel, { passive: false });
    return () => host.removeEventListener('wheel', onWheel);
  }, [onScaleChange]);

  const pointer = useStagePointer({
    hostRef, itemsRef, panRef, scaleRef, alphaMaskRef, dragRef, suppressContextMenuRef,
    stateRef, hiddenBonesRef, lockedSlotsRef, weightVertexRef, hoverWeightRef,
    pendingVertexRef, hoverUserEdgeRef, outlinePointsRef, externalHoverRef,
    hoverEdgeRef, hoverMeshVertexRef, connectTargetRef, meshMarqueeRef, cursorWorldRef,
    meshEditSlotRef, selectedMeshVerticesRef, createPreview, createFrom,
    marquee, setMarquee, setHoverBone, setHoverSlot, outlinePick, setOutlinePick,
    setMeshPointerKind, setWeightPointer, tool, onPaintWeight, onSelectBone,
    onStageContextMenu, bumpCamera,
  });

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!ready || !renderer || !player) return;
    let raf = 0;
    let last = performance.now();
    let fps = 0;
    let frameMs = 0;
    let lastPosition = NaN;
    let wasPlaying = false;
    let statsAt = -Infinity;
    overlaySigRef.current = frameBorderSigRef.current = 'reset';
    const tick = () => {
      // 渲染器可能在重建（切 GPU 后端 / 高性能开关）期间被销毁：这一帧直接让位，由新实例接管
      if (!renderer.isAlive()) return;
      const now = performance.now();
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      // 保留轻量时钟，暂停时跳过姿态计算、洋葱皮采样和 GPU 提交。停播末帧仍要绘制。
      raf = requestAnimationFrame(tick);
      if (!needsDraw.current && !player.playing && !wasPlaying && player.position === lastPosition) return;
      needsDraw.current = false;
      wasPlaying = player.playing;
      player.step(dt);
      lastPosition = player.position;
      // 帧率只统计连续播放，避免待机时把浏览器回调频率显示成实际渲染帧率。
      const stopped = !player.playing && fps > 0;
      const rate = 1 / Math.max(dt, 1e-3);
      fps = !player.playing ? 0 : fps > 0 ? fps * 0.9 + rate * 0.1 : rate;
      frameMs = renderStageFrame({
        player, renderer, showBones, state: stateRef.current, scale: scaleRef.current, pan: panRef.current,
        atlasUrl: atlasUrlRef.current, textureReady: !!textureRef.current, alphaMaskReady: !!alphaMaskRef.current,
        hiddenBones: hiddenBonesRef.current, lockedSlots: lockedSlotsRef.current, selectedSlots: selectedSlotsRef.current,
        hoverBone: hoverBoneRef.current, hoverSlot: hoverSlotRef.current, externalHover: externalHoverRef.current,
        anatomyMode: anatomyRef.current, marquee: marqueeRef.current, selectedMeshVertices: selectedMeshVerticesRef.current,
        drag: dragRef.current, outlinePick: outlinePickRef.current, createPreview: createPreview.current, createFrom: createFrom.current,
        itemsRef, outlinePointsRef, frameBorderSigRef, frameEdgeCountRef, weightVertexRef, hoverWeightRef, weightPieCountRef,
        overlaySigRef, meshMarqueeRef, cursorWorldRef, hoverEdgeRef, hoverUserEdgeRef, hoverMeshVertexRef,
        connectTargetRef, pendingVertexRef, syncView, fps, frameMs,
      });
      if (now - statsAt >= 150 || stopped || (!player.playing && !dragRef.current)) {
        statsAt = now;
        const hud = {
          items: itemsRef.current.length,
          fps: Math.round(fps * 10) / 10,
          ms: Math.round(frameMs * 10) / 10,
          position: Math.round(player.position * 100) / 100,
        };
        // HUD 走外部订阅（只有显示数字的小组件重渲染），不回流到 App 的 state
        publishStageHud(hud);
        stateRef.current.onStats?.(hud);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [ready, player, showBones, syncView]);

  const outlineGizmoPos = (() => {
    if (!outlinePick) return null;
    const geometry = pointer.slotOutlineGeometry(outlinePick.slot);
    if (!geometry) return null;
    let sx = 0;
    let sy = 0;
    let n = 0;
    for (const v of outlinePick.vertices) {
      if (v * 2 + 1 >= geometry.positions.length) continue;
      sx += geometry.positions[v * 2] * view.scale + view.panX;
      sy += geometry.positions[v * 2 + 1] * view.scale + view.panY;
      n++;
    }
    return n > 0 ? { x: sx / n, y: sy / n } : null;
  })();

  const cursor = ikTargetPick ? 'crosshair'
    : weightBonePick ? 'crosshair'
    : tool === 'pan' ? 'grab'
    : (tool === 'meshAdd' || tool === 'meshEdge' || tool === 'meshOutline') ? 'crosshair'
    : meshPointerKind !== 'default' ? meshPointerKind
    : weightPointer ? 'pointer'
    : 'default';

  const canDrop = !!(onRegionDrop || onImageFileDrop);
  const onDragOver = canDrop ? (event: ReactDragEvent<HTMLDivElement>) => {
    const types = event.dataTransfer.types;
    const hasRegion = !!onRegionDrop && types.includes(REGION_DRAG_MIME);
    const hasFiles = !!onImageFileDrop && types.includes('Files');
    if (!hasRegion && !hasFiles) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  } : undefined;

  const onDrop = canDrop ? (event: ReactDragEvent<HTMLDivElement>) => {
    const host = hostRef.current;
    if (!host) return;
    const rect = host.getBoundingClientRect();
    const s = scaleRef.current;
    const pan = panRef.current;
    const world = { x: (event.clientX - rect.left - pan.x) / s, y: (event.clientY - rect.top - pan.y) / s };
    const name = onRegionDrop ? event.dataTransfer.getData(REGION_DRAG_MIME) : '';
    if (name && onRegionDrop) {
      event.preventDefault();
      event.stopPropagation();
      onRegionDrop(name, world);
      return;
    }
    if (onImageFileDrop && event.dataTransfer.files.length > 0) {
      const files = Array.from(event.dataTransfer.files);
      if (!files.every((file) => isImageFile(file.name))) return;
      event.preventDefault();
      event.stopPropagation();
      onImageFileDrop(files, world);
    }
  } : undefined;

  return (
    <StageOverlays
      hostRef={hostRef}
      view={view}
      background={background}
      cursor={cursor}
      tool={tool}
      playing={!!player?.playing}
      readonlyMode={readonlyMode}
      gizmo={gizmo}
      slotGizmo={slotGizmo}
      handleGizmo={handleGizmo}
      outlinePick={outlinePick}
      outlineGizmoPos={outlineGizmoPos}
      showGuides={showGuides}
      guides={guides}
      canDrop={canDrop}
      onFocusStage={() => onFocusArea?.('stage')}
      onCreateGuideFromRuler={pointer.createGuideFromRuler}
      onBeginGuideDrag={pointer.beginGuideDrag}
      onDeleteGuide={pointer.deleteGuide}
      onStartGizmo={pointer.startGizmo}
      onStartOutlineGizmo={pointer.startOutlineGizmo}
      onPointerDown={pointer.onPointerDown}
      onPointerMove={pointer.onPointerMove}
      onPointerUp={pointer.onPointerUp}
      onDoubleClick={pointer.onDoubleClick}
      onPointerCancel={() => { dragRef.current = null; setMarquee(null); meshMarqueeRef.current = null; connectTargetRef.current = null; }}
      onPointerLeave={() => { dragRef.current = null; setHoverBone(null); setHoverSlot(null); hoverWeightRef.current = null; setWeightPointer(false); }}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onContextMenu={pointer.onContextMenu}
    />
  );
}
