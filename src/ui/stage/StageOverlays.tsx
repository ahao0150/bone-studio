import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode, RefObject } from 'react';
import { resolveEffectiveTransformMode } from '../../core/multiTransform';
import { niceStep, rulerTicks } from '../stageRuler';
import type { ToolId } from '../chrome';
import { Icon } from '../icons';
import { RULER_STEP_X, RULER_STEP_Y, type StageGizmoKind } from './stageTypes';

export interface StageOverlaysProps {
  hostRef: RefObject<HTMLDivElement>;
  view: { scale: number; panX: number; panY: number; w: number; h: number };
  background: string;
  cursor: string;
  tool: ToolId;
  playing: boolean;
  readonlyMode?: boolean;
  gizmo: { name: string } | null;
  slotGizmo: { name: string } | null;
  handleGizmo: { x: number; y: number; count?: number; kind?: 'bone' | 'slot'; anchorName?: string } | null;
  outlinePick: { slot: string; kind: 'vertex' | 'edge'; vertices: number[] } | null;
  outlineGizmoPos: { x: number; y: number } | null;
  showGuides?: boolean;
  guides?: Array<{ axis: 'x' | 'y'; value: number }>;
  canDrop: boolean;
  onFocusStage: () => void;
  onCreateGuideFromRuler: (event: ReactPointerEvent<HTMLDivElement>, axis: 'x' | 'y') => void;
  onBeginGuideDrag: (event: ReactPointerEvent<HTMLDivElement>, index: number) => void;
  onDeleteGuide: (event: ReactMouseEvent<HTMLDivElement>, index: number) => void;
  onStartGizmo: (event: ReactPointerEvent<HTMLButtonElement>, kind: StageGizmoKind) => void;
  onStartOutlineGizmo: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onDoubleClick: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onPointerCancel: () => void;
  onPointerLeave: () => void;
  onDragOver?: (event: React.DragEvent<HTMLDivElement>) => void;
  onDrop?: (event: React.DragEvent<HTMLDivElement>) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLDivElement>) => void;
  children?: ReactNode;
}

export function StageOverlays({
  hostRef,
  view,
  background,
  cursor,
  tool,
  playing,
  readonlyMode,
  gizmo,
  slotGizmo,
  handleGizmo,
  outlinePick,
  outlineGizmoPos,
  showGuides,
  guides,
  canDrop,
  onFocusStage,
  onCreateGuideFromRuler,
  onBeginGuideDrag,
  onDeleteGuide,
  onStartGizmo,
  onStartOutlineGizmo,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onDoubleClick,
  onPointerCancel,
  onPointerLeave,
  onDragOver,
  onDrop,
  onContextMenu,
}: StageOverlaysProps) {
  const stepX = niceStep(view.scale, RULER_STEP_X);
  const stepY = niceStep(view.scale, RULER_STEP_Y);
  const ticksX = rulerTicks(view.scale, view.panX, view.w, stepX);
  const ticksY = rulerTicks(view.scale, view.panY, view.h, stepY);
  const effectiveTool = resolveEffectiveTransformMode(tool);

  return (
    <div className="stage-frame">
      <div className="stage-corner" />
      <div
        className="stage-ruler top"
        title="从这里往下拖可以拉出水平辅助线（官方「辅助标尺」）"
        onPointerDown={(event) => onCreateGuideFromRuler(event, 'y')}
      >
        {ticksX.map((tick, index) => (
          <span key={index} className={`tk${tick.major ? ' major' : ''}${tick.zero ? ' zero' : ''}`} style={{ left: tick.px }}>
            {tick.label ? <b className="lab">{tick.label}</b> : null}
          </span>
        ))}
      </div>
      <div
        className="stage-ruler left"
        title="从这里往右拖可以拉出竖直辅助线（官方「辅助标尺」）"
        onPointerDown={(event) => onCreateGuideFromRuler(event, 'x')}
      >
        {ticksY.map((tick, index) => (
          <span key={index} className={`tk${tick.major ? ' major' : ''}${tick.zero ? ' zero' : ''}`} style={{ top: tick.px }}>
            {tick.label ? <b className="lab">{tick.label}</b> : null}
          </span>
        ))}
      </div>
      <div
        className="stage"
        ref={hostRef}
        onPointerEnter={onFocusStage}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onDoubleClick={onDoubleClick}
        onPointerCancel={onPointerCancel}
        onPointerLeave={onPointerLeave}
        onDragOver={onDragOver}
        onDrop={onDrop}
        data-stage-drop={canDrop ? '' : undefined}
        onContextMenu={onContextMenu}
        style={{ cursor, background }}
        data-tool={tool}
      >
        {handleGizmo && readonlyMode && (
          <span className="stage-selection-lock" data-stage-selection-lock=""
            style={{ left: handleGizmo.x, top: handleGizmo.y }} title="只读 · 此处无法变换">
            <Icon name="lock" size={13} />
          </span>
        )}
        {handleGizmo && !playing && !readonlyMode && effectiveTool && (
          <div
            className="bone-gizmo"
            data-bone-gizmo={gizmo?.name ?? (handleGizmo.kind === 'bone' ? handleGizmo.anchorName : undefined)}
            data-slot-gizmo={slotGizmo && !gizmo ? slotGizmo.name : (handleGizmo.kind === 'slot' ? handleGizmo.anchorName : undefined)}
            data-gizmo-tool={effectiveTool}
            data-gizmo-count={handleGizmo.count ?? 1}
            style={{ left: handleGizmo.x, top: handleGizmo.y }}
          >
            {effectiveTool === 'move' && (
              <>
                <button className="gizmo-handle gizmo-center" data-gizmo="move" title="自由平移" onPointerDown={(event) => onStartGizmo(event, 'move')} />
                <button className="gizmo-handle gizmo-move-x" data-gizmo="move-x" title="平移 X" onPointerDown={(event) => onStartGizmo(event, 'move-x')} />
                <button className="gizmo-handle gizmo-move-y" data-gizmo="move-y" title="平移 Y" onPointerDown={(event) => onStartGizmo(event, 'move-y')} />
              </>
            )}
            {effectiveTool === 'rotate' && (
              <>
                <div className="gizmo-rotate-ring" />
                <button className="gizmo-handle gizmo-rotate" data-gizmo="rotate" title="旋转" onPointerDown={(event) => onStartGizmo(event, 'rotate')} />
              </>
            )}
            {effectiveTool === 'scale' && (
              <>
                <button className="gizmo-handle gizmo-scale-x" data-gizmo="scale-x" title="宽度" onPointerDown={(event) => onStartGizmo(event, 'scale-x')} />
                <button className="gizmo-handle gizmo-scale-y" data-gizmo="scale-y" title="高度" onPointerDown={(event) => onStartGizmo(event, 'scale-y')} />
              </>
            )}
            {effectiveTool === 'free' && (
              <>
                <button className="gizmo-handle gizmo-center" data-gizmo="move" title="自由平移" onPointerDown={(event) => onStartGizmo(event, 'move')} />
                <button className="gizmo-handle gizmo-stretch" data-gizmo="scale" title="缩放" onPointerDown={(event) => onStartGizmo(event, 'scale')} />
                <button className="gizmo-handle gizmo-move-x" data-gizmo="move-x" title="平移 X" onPointerDown={(event) => onStartGizmo(event, 'move-x')} />
                <button className="gizmo-handle gizmo-move-y" data-gizmo="move-y" title="平移 Y" onPointerDown={(event) => onStartGizmo(event, 'move-y')} />
              </>
            )}
          </div>
        )}

        {outlinePick && outlineGizmoPos && (
          <button
            className="gizmo-outline-point"
            data-gizmo="slot-outline-point"
            data-outline-kind={outlinePick.kind}
            title={outlinePick.kind === 'edge' ? '拖动移动这条轮廓边' : '拖动移动这个轮廓点'}
            style={{ left: outlineGizmoPos.x, top: outlineGizmoPos.y }}
            onPointerDown={onStartOutlineGizmo}
          />
        )}
        {showGuides !== false && (guides ?? []).map((guide, index) => (
          <div
            key={`${guide.axis}-${index}`}
            data-guide={`${guide.axis}:${index}`}
            title="拖动可移动；右键删除"
            style={{
              position: 'absolute', zIndex: 10, pointerEvents: 'auto',
              ...(guide.axis === 'x'
                ? { left: guide.value * view.scale + view.panX - 3, top: 0, bottom: 0, width: 7, cursor: 'ew-resize' }
                : { top: guide.value * view.scale + view.panY - 3, left: 0, right: 0, height: 7, cursor: 'ns-resize' }),
            }}
            onPointerDown={(event) => onBeginGuideDrag(event, index)}
            onContextMenu={(event) => onDeleteGuide(event, index)}
          >
            <span
              style={{
                position: 'absolute', background: '#ff9f43', pointerEvents: 'none',
                ...(guide.axis === 'x'
                  ? { left: 3, top: 0, bottom: 0, width: 1 }
                  : { top: 3, left: 0, right: 0, height: 1 }),
              }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
