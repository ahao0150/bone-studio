import { useMemo, useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import type { CurvePresetName, CurveState } from '../core/curveEdit';
import { CURVE_PRESETS, curveSamples } from '../core/curveEdit';
import { Icon, type IconName } from './icons';
import { HeadButton, Tabs } from './chrome';
import { Sash } from './Sash';

const PRESET_ICONS: Record<CurvePresetName, IconName> = {
  step: 'curveStep',
  linear: 'curveLinear',
  easeIn: 'curveEaseIn',
  easeOut: 'curveEaseOut',
  easeInOut: 'curveEaseInOut',
};

export interface CurvePanelProps {
  /** the keyframe the panel is editing (official: the curve *after* the selected key) */
  target: { bone: string; frame: number } | null;
  state: CurveState | null;
  onPreset: (preset: CurvePresetName) => void;
  onEdit: (points: number[]) => void;
  onCopy: () => void;
  onPaste: () => void;
  hasClipboard: boolean;
}

export function CurveDock({
  active, onTab, expanded, onExpanded, split, onSplit, onHelp, info, ...curve
}: CurvePanelProps & {
  active: 'curve' | 'info';
  onTab: (tab: 'curve' | 'info') => void;
  expanded: boolean;
  onExpanded: (expanded: boolean) => void;
  split: number;
  onSplit: (split: number) => void;
  onHelp: () => void;
  info: ReactNode;
}) {
  const showBody = active === 'info' || Boolean(curve.state) || expanded;
  const changeTab = (id: string) => {
    onTab(id === 'info' ? 'info' : 'curve');
    if (id === 'curve' && !curve.state) onExpanded(true);
  };
  return (
    <>
      {showBody && <Sash axis="y" value={split} min={96} max={860} onChange={onSplit}
        title="拖动调整属性与曲线编辑器的高度" />}
      <div className="dock left-bottom" data-curve-dock={showBody ? 'expanded' : 'collapsed'}>
        <Tabs tabs={[{ id: 'curve', name: '曲线编辑器' }, { id: 'info', name: '统计' }]}
          active={active} onChange={changeTab}
          tools={active === 'curve' && !curve.state ? (
            <button type="button" className="chip curve-disclosure" data-curve-disclosure=""
              aria-expanded={showBody} onClick={() => onExpanded(!expanded)}>
              {showBody ? '收起' : '无曲线 · 展开'}
            </button>
          ) : <HeadButton icon="menu" title="曲线编辑帮助" onClick={onHelp} />}
        />
        {showBody && <div className="dock-body">
          {active === 'info' ? info : curve.state ? <CurvePanel {...curve} />
            : <div className="curve-empty">选中关键帧后编辑曲线</div>}
        </div>}
      </div>
    </>
  );
}

const W = 240;
const H = 150;
const PAD = 22;

/** value (0..1+) -> canvas y */
const toY = (value: number) => H - PAD - value * (H - PAD * 2);
const toX = (t: number) => PAD + t * (W - PAD * 2);

/**
 * Animation curve editor (official 曲线编辑器): shows the curve after the selected
 * keyframe, its draggable bezier handles and the vendor's preset buttons.
 * See docs/UX-DESIGN.md 「曲线编辑器」 and docs/DBPRO-SPEC.md §21.
 */
export function CurvePanel(props: CurvePanelProps) {
  const { target, state, onPreset, onEdit, onCopy, onPaste, hasClipboard } = props;
  const svgRef = useRef<SVGSVGElement>(null);

  const points = state?.kind === 'curve' ? state.points : [];
  const samples = useMemo(
    () => curveSamples(points, 33, state?.kind === 'step' ? 'step' : state?.kind === 'curve' ? 'curve' : 'linear'),
    [points, state?.kind],
  );
  // 台阶：进度一直停在 0，到区间右端才跳到 1。均匀采样连成折线会把这一跳画成贴底横线。
  const polyline = state?.kind === 'step'
    ? `${toX(0).toFixed(1)},${toY(0).toFixed(1)} ${toX(1).toFixed(1)},${toY(0).toFixed(1)} ${toX(1).toFixed(1)},${toY(1).toFixed(1)}`
    : samples.map((value, index) => {
      const t = samples.length > 1 ? index / (samples.length - 1) : 0;
      return `${toX(t).toFixed(1)},${toY(value).toFixed(1)}`;
    }).join(' ');

  const dragHandle = (event: ReactPointerEvent<SVGCircleElement>, index: 0 | 1) => {
    const svg = svgRef.current;
    if (!svg || state?.kind !== 'curve') return;
    svg.dataset.dragging = '1';
    event.stopPropagation();
    event.preventDefault();
    const move = (moveEvent: PointerEvent) => {
      const matrix = svg.getScreenCTM();
      if (!matrix) return;
      const point = new DOMPoint(moveEvent.clientX, moveEvent.clientY).matrixTransform(matrix.inverse());
      const t = (point.x - PAD) / (W - PAD * 2);
      const value = (H - PAD - point.y) / (H - PAD * 2);
      const next = [...points];
      const at = index * 2;
      next[at] = Math.round(Math.max(0, Math.min(1, t)) * 1000) / 1000;
      next[at + 1] = Math.round(value * 1000) / 1000;
      onEdit(next);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      delete svg.dataset.dragging;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const handles = state?.kind === 'curve' && points.length >= 4
    ? [
      { x: toX(points[0]), y: toY(points[1]) },
      { x: toX(points[2]), y: toY(points[3]) },
    ]
    : [];

  const presetButtons: Array<{ id: CurvePresetName; label: string }> = [
    { id: 'step', label: CURVE_PRESETS.step.label },
    { id: 'linear', label: CURVE_PRESETS.linear.label },
    { id: 'easeIn', label: CURVE_PRESETS.easeIn.label },
    { id: 'easeOut', label: CURVE_PRESETS.easeOut.label },
    { id: 'easeInOut', label: CURVE_PRESETS.easeInOut.label },
  ];

  const isPresetActive = (id: CurvePresetName): boolean => {
    if (!state) return false;
    if (id === 'step' || id === 'linear') return state.kind === id;
    if (state.kind !== 'curve' || points.length !== 4) return false;
    const presetPoints = CURVE_PRESETS[id].points;
    return presetPoints.every((v, idx) => Math.abs(v - points[idx]) < 1e-3);
  };

  return (
    <div className="curve-panel">
      <div className="curve-head">
        {target ? (
          <span className="curve-target">
            <span className="curve-bone">{target.bone}</span>
            <span className="curve-at">@ {target.frame} 帧</span>
          </span>
        ) : (
          <span className="muted">选中一个关键帧</span>
        )}
        <span className="spacer" />
        {state && (
          <span className="curve-kind">
            {state.kind}{state.duration ? ` · ${state.duration} 帧` : ''}
          </span>
        )}
      </div>
      <svg
        ref={svgRef}
        className="curve-canvas"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="xMidYMid meet"
        data-testid="curve-canvas"
        data-curve={points.join(",")}
        data-kind={state?.kind ?? "none"}
      >
        <rect x={PAD} y={PAD} width={W - PAD * 2} height={H - PAD * 2} className="curve-box" />
        {[0.25, 0.5, 0.75].map((t) => (
          <line key={`h${t}`} x1={PAD} x2={W - PAD} y1={toY(t)} y2={toY(t)} className="curve-grid" />
        ))}
        {[0.25, 0.5, 0.75].map((t) => (
          <line key={`v${t}`} y1={PAD} y2={H - PAD} x1={toX(t)} x2={toX(t)} className="curve-grid" />
        ))}
        <line x1={PAD} y1={toY(0)} x2={W - PAD} y2={toY(1)} className="curve-linear" />
        <polyline points={polyline} className={`curve-line${state?.kind === 'step' ? ' stepped' : ''}`} />
        {state && (
          <>
            <circle cx={toX(0)} cy={toY(0)} r={2.5} className="curve-endpoint" />
            <circle cx={toX(1)} cy={toY(1)} r={2.5} className="curve-endpoint" />
          </>
        )}
        {handles.map((handle, index) => (
          <g key={`h-${index}`}>
            <line x1={toX(index === 0 ? 0 : 1)} y1={toY(index === 0 ? 0 : 1)} x2={handle.x} y2={handle.y} className="curve-arm" />
            <circle
              cx={handle.x}
              cy={handle.y}
              r={4}
              className="curve-handle"
              onPointerDown={(event) => dragHandle(event, index === 0 ? 0 : 1)}
            />
          </g>
        ))}
        <text x={4} y={PAD + 4} className="curve-label">100</text>
        <text x={10} y={H - PAD + 2} className="curve-label">0</text>
      </svg>
      <div className="curve-presets">
        {presetButtons.map((entry) => (
          <button
            key={entry.id}
            className={`chip${isPresetActive(entry.id) ? ' on' : ''}`}
            data-curve-preset={entry.id}
            disabled={!target}
            onClick={() => onPreset(entry.id)}
            title={entry.label}
            aria-label={entry.label}
          >
            <Icon name={PRESET_ICONS[entry.id]} size={14} />
          </button>
        ))}
        <span className="spacer" />
        <button className="chip" data-curve-preset="copy" disabled={!target} onClick={onCopy} title="复制当前曲线" aria-label="复制当前曲线"><Icon name="copy" size={13} /></button>
        <button className="chip" data-curve-preset="paste" disabled={!hasClipboard || !target} onClick={onPaste} title="粘贴曲线" aria-label="粘贴曲线"><Icon name="paste" size={13} /></button>
      </div>
    </div>
  );
}
