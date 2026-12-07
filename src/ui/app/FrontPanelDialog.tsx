import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react';
import { clipLegInBoots } from '../../core/bootOcclusion';
import { panelRegions, type PanelPoint, type PanelStroke } from '../../core/frontPanel';
import type { RasterImage } from '../../core/raster';
import { FrontPanelPreview, rasterImageData } from './FrontPanelPreview';
import { planBootCut, type FrontPanelActions } from './useFrontPanel';

type Mode = 'region' | 'nodes' | 'pen';
type Operation = 'panel' | 'boot';
interface DraftPatch { edge: PanelPoint[]; selected: boolean[] }
interface Draft { patches: DraftPatch[]; strokes: (PanelStroke & { patch: number })[] }
interface MaskShape extends PanelStroke { patch: number }
interface PatchBounds { left: number; right: number }
type Session = NonNullable<FrontPanelActions['session']>;
const tools: { id: Mode; label: string; hint: string }[] = [
  { id: 'region', label: '选区域', hint: '点选要提取的区域' },
  { id: 'nodes', label: '调轮廓', hint: '拖动节点修正分界' },
  { id: 'pen', label: '钢笔', hint: '点击放置节点，点回起点闭合路径' },
];
const toPoints = (points: PanelPoint[]) => points.map((point) => point.join(',')).join(' ');
const createCanvas = (width: number, height: number) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

function buildMask(source: HTMLCanvasElement, shapes: MaskShape[], bounds: PatchBounds[]) {
  const { width, height } = source;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  for (const { points, add, patch } of shapes) {
    const { left, right } = bounds[patch];
    const path = new Path2D();
    path.moveTo(...points[0]);
    points.slice(1).forEach((point) => path.lineTo(...point));
    path.closePath();
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, 0, right - left, height);
    ctx.clip();
    ctx.globalCompositeOperation = add ? 'source-over' : 'destination-out';
    ctx.fill(path, 'evenodd');
    ctx.restore();
  }
  ctx.globalCompositeOperation = 'source-in';
  ctx.drawImage(source, 0, 0);
  const data = ctx.getImageData(0, 0, width, height).data;
  let hasPixels = false;
  for (let index = 3; !hasPixels && index < data.length; index += 4) hasPixels = data[index] > 0;
  return { canvas, data, hasPixels };
}

export function FrontPanelDialog({ actions }: { actions: FrontPanelActions }) {
  const { name, session, close, error, busy } = actions;
  const dialog = useRef<HTMLDialogElement>(null);
  const penCanceller = useRef<(() => boolean) | null>(null);
  useEffect(() => {
    const node = dialog.current;
    if (!node || !name) return;
    node.showModal();
    return () => node.close();
  }, [name]);
  if (!name) return null;
  return <dialog ref={dialog} className="dialog-backdrop front-panel-backdrop" data-front-panel-dialog="" aria-label="提取前片"
    onCancel={(event) => { event.preventDefault(); if (!busy && !penCanceller.current?.()) close(); }}>
    <div className="panel dialog-panel front-panel-dialog">
      <div className="panel-head"><strong>提取前片</strong><span className="dialog-note">{name}</span></div>
      {session ? <FrontPanelEditor session={session} actions={actions} penCanceller={penCanceller} />
        : <div className="panel-body front-panel-pending">
          <span role="status">{error ?? '正在读取原始贴图和识别轮廓…'}</span>
          <button type="button" className="chip" data-front-action="cancel" onClick={close}>取消</button>
        </div>}
    </div>
  </dialog>;
}

function FrontPanelEditor({ session, actions, penCanceller }: {
  session: Session; actions: FrontPanelActions; penCanceller: React.MutableRefObject<(() => boolean) | null>;
}) {
  const { width, height, rgba } = session.image;
  const bootAvailable = session.mouths.length > 0 && session.bootTargets.length > 0;
  const [operation, setOperation] = useState<Operation>(() =>
    bootAvailable && (session.previousBootTarget || /footwear|boot|shoe|靴|鞋/i.test(session.art.slot)) ? 'boot' : 'panel');
  const [drafts, setDrafts] = useState<Record<Operation, Draft>>(() => ({
    panel: { patches: [{ edge: session.edge.points, selected: [session.edge.found, false] }], strokes: [] },
    boot: { patches: session.mouths.map(({ edge }) => ({ edge, selected: [false, true] })), strokes: [] },
  }));
  const draft = drafts[operation];
  const setDraft = (value: Draft) => setDrafts((previous) => ({ ...previous, [operation]: value }));
  const bootMode = operation === 'boot';
  const [activeBoot, setActiveBoot] = useState(0);
  const activePatch = bootMode ? activeBoot : 0;
  const patch = draft.patches[activePatch];
  const [mode, setMode] = useState<Mode>('region');
  const [above, setAbove] = useState(session.above);
  const [leg, setLeg] = useState(() => session.previousBootTarget ?? session.bootTargets.find(({ item }) => item.slot === session.above)?.item.slot
    ?? session.bootTargets.find(({ item }) => /leg|foot|腿|脚|足/i.test(item.slot))?.item.slot
    ?? session.bootTargets[0]?.item.slot ?? '');
  const [show, setShow] = useState(true);
  const [add, setAdd] = useState(true);
  const [pen, setPen] = useState<PanelPoint[]>([]);
  const [cursor, setCursor] = useState<PanelPoint | null>(null);
  const [histories, setHistories] = useState<Record<Operation, Draft[]>>({ panel: [], boot: [] });
  const history = histories[operation];
  const drag = useRef<{ index: number; pointer: number; before: Draft; latest: Draft } | null>(null);
  const selectionId = useId();
  const alphaId = useId();
  const source = useMemo(() => {
    const canvas = createCanvas(width, height);
    canvas.getContext('2d')!.putImageData(rasterImageData(session.image), 0, 0);
    return { canvas, url: canvas.toDataURL() };
  }, [height, session.image, width]);
  const bounds = useMemo(() => bootMode ? session.mouths : [{ left: 0, right: width }], [bootMode, session.mouths, width]);
  const areas = useMemo(() => draft.patches.map(({ edge }, index) => panelRegions(edge, bounds[index].right, height, bounds[index].left)),
    [bounds, draft.patches, height]);
  const shapes = useMemo<MaskShape[]>(() => [
    ...areas.flatMap((polygons, index) => polygons.flatMap((points, side) =>
      draft.patches[index].selected[side] ? [{ points, patch: index, add: true }] : [])),
    ...draft.strokes,
  ], [areas, draft]);
  const mask = useMemo(() => buildMask(source.canvas, shapes, bounds), [source.canvas, shapes, bounds]);
  const bootPlan = useMemo(() => bootMode ? planBootCut(session, leg) : null, [bootMode, leg, session]);
  const bootPreview = useMemo(() => bootPlan ? {
    item: bootPlan.target.item,
    region: bootPlan.region,
    image: clipLegInBoots(bootPlan.image, bootPlan.target.item, session.image, session.art, session.mouths),
    replaceSlot: bootPlan.replaceSlot,
  } : undefined, [bootPlan, session]);
  const remember = (current: Draft) => setHistories((previous) => ({
    ...previous, [operation]: [...previous[operation].slice(-39), current],
  }));
  const edit = (next: Draft) => { remember(draft); setDraft(next); };
  const clearPen = () => { setPen([]); setCursor(null); };
  const undo = () => {
    if (pen.length > 0) { setPen(pen.slice(0, -1)); setCursor(null); }
    else if (history.length) {
      setDraft(history[history.length - 1]);
      setHistories((previous) => ({ ...previous, [operation]: history.slice(0, -1) }));
    }
  };
  useEffect(() => {
    penCanceller.current = () => {
      if (!pen.length) return false;
      setPen([]);
      setCursor(null);
      return true;
    };
    return () => { penCanceller.current = null; };
  }, [pen.length, penCanceller]);

  function toggleRegion(index: number) {
    const selected = patch.selected.map((value, i) => i === index ? !value : value);
    edit({ ...draft, patches: draft.patches.map((value, i) => i === activePatch ? { ...value, selected } : value) });
  }
  function finishPen() {
    if (pen.length < 3) return;
    edit({ ...draft, strokes: [...draft.strokes, { add, points: pen, patch: activePatch }] });
    clearPen();
  }
  function point(event: PointerEvent<SVGSVGElement>): PanelPoint {
    const position = new DOMPoint(event.clientX, event.clientY).matrixTransform(event.currentTarget.getScreenCTM()!.inverse());
    return [position.x, position.y];
  }
  function begin(event: PointerEvent<SVGSVGElement>) {
    if (actions.busy || !event.isPrimary || event.button !== 0) return;
    const node = (event.target as SVGElement).dataset.frontNode;
    if (mode === 'nodes' && node !== undefined) {
      drag.current = { index: Number(node), pointer: event.pointerId, before: draft, latest: draft };
      event.currentTarget.setPointerCapture(event.pointerId);
    } else if (mode === 'region') {
      const [x, y] = point(event).map(Math.floor);
      const candidate = (event.target as SVGElement).dataset.frontCandidate;
      if (candidate !== undefined && x >= 0 && y >= 0 && x < width && y < height && rgba[(y * width + x) * 4 + 3]) {
        const [index, side] = candidate.split(':').map(Number);
        if (bootMode) setActiveBoot(index);
        else toggleRegion(side);
      }
    } else if (mode === 'pen') {
      const [x, y] = point(event);
      const pixelsPerUnit = event.currentTarget.getScreenCTM()?.a ?? 1;
      if (pen.length >= 3 && Math.hypot(x - pen[0][0], y - pen[0][1]) * pixelsPerUnit <= 9) finishPen();
      else if (x >= 0 && x <= width && y >= 0 && y <= height) setPen([...pen, [x, y]]);
    }
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    const gesture = drag.current;
    if (gesture?.pointer === event.pointerId) {
      const { index, latest } = gesture;
      const [x, y] = point(event);
      const edge = latest.patches[activePatch].edge;
      const { left: start, right: end } = bounds[activePatch];
      const left = edge[index - 1]?.[0] ?? start;
      const right = edge[index + 1]?.[0] ?? end;
      const nx = index === 0 ? start : index === edge.length - 1 ? end
        : Math.max(left + 0.1, Math.min(right - 0.1, x));
      const nextEdge = edge.map((p, i): PanelPoint => i === index ? [nx, Math.max(0, Math.min(height, y))] : p);
      gesture.latest = { ...latest, patches: latest.patches.map((value, i) => i === activePatch ? { ...value, edge: nextEdge } : value) };
      setDraft(gesture.latest);
    } else if (mode === 'pen' && pen.length) setCursor(point(event));
  }
  function end(event: PointerEvent<SVGSVGElement>) {
    const gesture = drag.current;
    if (gesture?.pointer !== event.pointerId) return;
    drag.current = null;
    if (event.type === 'pointercancel') setDraft(gesture.before);
    else if (gesture.latest !== gesture.before) remember(gesture.before);
  }
  const confirm = () => {
    const raster: RasterImage = { width, height, rgba: new Uint8Array(mask.data) };
    void actions.confirm(raster, bootMode ? leg : above, bootPlan && bootPreview ? { plan: bootPlan, image: bootPreview.image } : undefined);
  };
  return <div className="panel-body front-panel-body" onKeyDown={(event) => {
    if (!actions.busy && (event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
      event.preventDefault(); event.stopPropagation(); undo();
    }
  }}>
    <div className="front-panel-toolbar" role="group" aria-label="遮挡方式">
      <button type="button" className="chip" data-front-operation="panel" aria-pressed={!bootMode} disabled={actions.busy}
        onClick={() => { setOperation('panel'); clearPen(); }}>提取前片</button>
      <button type="button" className="chip" data-front-operation="boot" aria-pressed={bootMode}
        disabled={actions.busy || !bootAvailable} title={bootAvailable ? undefined : '需要与靴子共用骨骼的腿部图片插槽'}
        onClick={() => { setOperation('boot'); clearPen(); }}>靴口遮挡</button>
    </div>
    <div className="front-panel-toolbar" role="group" aria-label="轮廓工具">
      {tools.map((tool) => <button type="button" className="chip" data-front-tool={tool.id} key={tool.id}
        disabled={actions.busy} aria-pressed={mode === tool.id} onClick={() => { setMode(tool.id); clearPen(); }}>{tool.label}</button>)}
      <button type="button" className="chip front-panel-undo" data-front-action="undo"
        disabled={actions.busy || (!history.length && !pen.length)} onClick={undo}>撤销</button>
    </div>
    <div className="front-panel-columns">
      <section aria-label="轮廓编辑">
        <header><strong>{bootMode ? '靴口前沿' : '轮廓编辑'}</strong><span className="dialog-note">
          {bootMode ? (session.mouths[activePatch].found ? '已识别候选靴口' : '请校正靴口前沿')
            : session.edge.found ? '已识别候选分界' : '请校正候选分界'}
        </span></header>
        <div className="front-panel-edit front-panel-checker">
          <svg data-front-canvas={mode} viewBox={`0 0 ${width} ${height}`} aria-label="贴图轮廓画布"
            onPointerDown={begin} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onPointerLeave={() => setCursor(null)}>
            <defs>
              <mask id={alphaId} style={{ maskType: 'alpha' }}><image href={source.url} width={width} height={height} /></mask>
              {bounds.map(({ left, right }, index) => <clipPath key={index} id={selectionId + '-boot-' + index}>
                <rect x={left} width={right - left} height={height} />
              </clipPath>)}
              <mask id={selectionId}>
                {shapes.map((shape, index) => <polygon key={index} points={toPoints(shape.points)}
                  clipPath={`url(#${selectionId}-boot-${shape.patch})`} fill={shape.add ? 'white' : 'black'} fillRule="evenodd" />)}
              </mask>
            </defs>
            <image href={source.url} width={width} height={height} />
            <g mask={`url(#${alphaId})`}>
              <rect width={width} height={height} className="front-panel-highlight" mask={`url(#${selectionId})`} />
              {areas.flatMap((polygons, index) => polygons.map((area, side) => <polygon key={index + ':' + side}
                data-front-candidate={index + ':' + side} fill="transparent" points={toPoints(area)} />))}
              {draft.patches.map(({ edge }, index) => <polyline key={index} className="front-panel-line"
                opacity={index === activePatch ? 1 : 0.5} points={toPoints(edge)} />)}
            </g>
            {mode === 'nodes' && patch.edge.map(([x, y], index) => <circle key={index} className="front-panel-node"
              data-front-node={index} cx={x} cy={y} r={Math.max(width, height) * 0.011} />)}
            {mode === 'pen' && pen.length > 0 && <>
              <polyline className="front-panel-line" points={toPoints(cursor ? [...pen, cursor] : pen)} />
              {pen.map(([x, y], index) => <circle className="front-panel-pen-node" key={index} cx={x} cy={y}
                r={Math.max(width, height) * (index === 0 ? 0.011 : 0.006)} />)}
            </>}
          </svg>
        </div>
        {bootMode && <div className="front-panel-toolbar" role="group" aria-label="靴子选择">
          {session.mouths.map((mouth, index) => <button type="button" className="chip" data-front-boot={index} key={mouth.left}
            disabled={actions.busy} aria-pressed={index === activeBoot}
            onClick={() => { setActiveBoot(index); clearPen(); }}>
            {session.mouths.length === 2 ? (index === 0 ? '左靴' : '右靴') : '靴口 ' + (index + 1)}
          </button>)}
        </div>}
        <div className="front-panel-toolbar">
          {mode !== 'pen' ? !bootMode && ['分界线上方', '分界线下方'].map((label, index) => <button type="button" className="chip" key={label}
            data-front-region={index} disabled={actions.busy} aria-pressed={patch.selected[index]} onClick={() => toggleRegion(index)}>{label}</button>) : <>
            <button type="button" className="chip" data-front-pen="add" disabled={actions.busy} aria-pressed={add} onClick={() => setAdd(true)}>添加</button>
            <button type="button" className="chip" data-front-pen="subtract" disabled={actions.busy} aria-pressed={!add} onClick={() => setAdd(false)}>减去</button>
            <button type="button" className="chip" data-front-action="close-path" disabled={actions.busy || pen.length < 3} onClick={finishPen}>闭合路径</button>
          </>}
        </div>
      </section>
      <section aria-label="叠层预览">
        <header><strong>叠层预览</strong><label><input type="checkbox" data-front-show="" checked={show} onChange={(event) => setShow(event.target.checked)} /> {bootMode ? '显示遮挡' : '显示前片'}</label></header>
        <FrontPanelPreview page={session.page} atlasWidth={(bootPlan?.texture ?? session.texture).width!}
          atlasHeight={(bootPlan?.texture ?? session.texture).height!} region={session.region} source={session.art} items={session.items}
          above={bootMode ? leg : above} mask={show && mask.hasPixels ? mask.canvas : null}
          boot={bootPreview} />
        <label className="front-panel-order">{bootMode ? '腿部插槽' : '前片位置'}
          <select className="dialog-input" data-front-above="" disabled={actions.busy} value={bootMode ? leg : above}
            onChange={(event) => bootMode ? setLeg(event.target.value) : setAbove(event.target.value)}>
            {bootMode ? session.bootTargets.map(({ item }) => <option key={item.slot} value={item.slot}>{item.slot}</option>) : <>
              {session.targets.map((name) => <option key={name} value={name}>{name} 的上方</option>)}
              <option value="">最上层</option>
            </>}
          </select>
        </label>
      </section>
    </div>
    <footer className="front-panel-footer">
      <span role={actions.error ? 'alert' : 'status'} className={actions.error ? 'dialog-error' : 'dialog-note'}>
        {actions.error ?? (bootMode && mode === 'region' ? '选择靴口后可逐只修边。止溢从靴口开始。' : tools.find((tool) => tool.id === mode)?.hint)}
      </span>
      <button type="button" className="btn" data-front-action="cancel" disabled={actions.busy} onClick={actions.close}>取消</button>
      <button type="button" className="btn btn-primary" data-front-action="confirm"
        disabled={actions.busy || pen.length > 0 || !mask.hasPixels || (bootMode && !bootPlan)}
        onClick={confirm}>{actions.busy ? '正在创建…' : bootMode ? '应用靴口遮挡' : '确认并创建'}</button>
    </footer>
  </div>;
}
