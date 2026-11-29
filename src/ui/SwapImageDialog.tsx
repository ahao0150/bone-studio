/**
 * 替换图片对话框（官方 `SwapImageWindow.title` / `SwapImageWindow.newTitle` / `SwapImageWindow.replace`）。
 *
 * 采用左右分栏布局（对齐官方「选择替换图片」窗口）：
 *   - 左侧：带透明棋盘格的切片大图预览，居中自适应缩放；
 *   - 右侧：搜索框 + 切片列表（单击切换预览，双击或点「替换」确认）；
 *   - 底栏：左侧显示当前预览图片的原始尺寸，右侧「替换 / 取消」。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { TextureRegion } from '../core/parse/texture';
import { Icon } from './icons';

export interface SwapImageDialogProps {
  regions: TextureRegion[];
  atlasUrl: string | null;
  /** 当前显示对象引用的区域名（初始高亮与徽标用） */
  current: string | null;
  onPick: (regionName: string) => void;
  onClose: () => void;
}

const PREVIEW_PAD = 32;
const PREVIEW_MAX_SCALE = 4;

export function SwapImageDialog({ regions, atlasUrl, current, onPick, onClose }: SwapImageDialogProps) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(() => (
    current && regions.some((region) => region.name === current)
      ? current
      : (regions[0]?.name ?? null)
  ));
  const [boxSize, setBoxSize] = useState({ width: 340, height: 324 });
  const previewBoxRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const list = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return regions;
    return regions.filter((region) => region.name.toLowerCase().includes(needle));
  }, [regions, query]);

  const activeRegion = useMemo(
    () => list.find((region) => region.name === selected) ?? list[0] ?? null,
    [list, selected],
  );

  // 监听预览容器尺寸，确保切图按当前容器自适应等比居中显示
  useEffect(() => {
    const box = previewBoxRef.current;
    if (!box) return;
    const sync = () => {
      const w = box.clientWidth;
      const h = box.clientHeight;
      if (w > 0 && h > 0) setBoxSize({ width: w, height: h });
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(sync);
    ro.observe(box);
    return () => ro.disconnect();
  }, []);

  // 列表滚动跟随当前高亮项
  useEffect(() => {
    if (!activeRegion || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-swap-region="${CSS.escape(activeRegion.name)}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeRegion?.name]);

  // 键盘导航：上下键切换预览、Enter 确认替换、Esc 关闭
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (list.length === 0) return;
        event.preventDefault();
        const curIndex = activeRegion ? list.findIndex((region) => region.name === activeRegion.name) : -1;
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        const base = curIndex >= 0 ? curIndex : 0;
        const nextIndex = Math.max(0, Math.min(list.length - 1, base + delta));
        setSelected(list[nextIndex].name);
        return;
      }
      if (event.key === 'Enter' && activeRegion) {
        const focused = document.activeElement as HTMLElement | null;
        if (focused?.closest('[data-swap-cancel], .head-btn')) return;
        event.preventDefault();
        onPick(activeRegion.name);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [activeRegion, list, onClose, onPick]);

  const previewMetrics = useMemo(() => {
    if (!activeRegion) return null;
    const innerW = Math.max(40, boxSize.width - PREVIEW_PAD);
    const innerH = Math.max(40, boxSize.height - PREVIEW_PAD);
    const rw = Math.max(1, activeRegion.width);
    const rh = Math.max(1, activeRegion.height);
    const scale = Math.min(PREVIEW_MAX_SCALE, innerW / rw, innerH / rh);
    return {
      scale,
      displayW: rw * scale,
      displayH: rh * scale,
    };
  }, [activeRegion, boxSize.height, boxSize.width]);

  const dimW = activeRegion ? (activeRegion.frameWidth || activeRegion.width) : 0;
  const dimH = activeRegion ? (activeRegion.frameHeight || activeRegion.height) : 0;
  const countText = list.length === regions.length
    ? `${regions.length} 张`
    : `${list.length} / ${regions.length} 张`;
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

  return (
    <div
      className="dialog-backdrop"
      data-swap-image=""
      onClick={onClose}
      style={{ zIndex: 95 }}
    >
      <div onClick={stop} className="panel dialog-panel swap-dialog-panel">
        <div className="panel-head">
          <Icon name="image" size={13} />
          <span className="panel-title">选择替换图片</span>
          <span className="spacer" />
          <span className="muted" style={{ fontSize: 11 }}>{countText}</span>
          <button type="button" className="head-btn" title="关闭" onClick={onClose}><Icon name="x" size={13} /></button>
        </div>

        <div className="swap-shell">
          <div ref={previewBoxRef} className="swap-preview-box" data-swap-preview="">
            {activeRegion && atlasUrl && previewMetrics ? (
              <div
                className="swap-preview-stage"
                data-swap-preview-region={activeRegion.name}
                style={{ width: previewMetrics.displayW, height: previewMetrics.displayH }}
              >
                <img
                  src={atlasUrl}
                  alt={activeRegion.name}
                  draggable={false}
                  style={{
                    transform: `scale(${previewMetrics.scale}) translate(${-activeRegion.x}px, ${-activeRegion.y}px)`,
                    imageRendering: previewMetrics.scale > 1.5 ? 'pixelated' : 'auto',
                  }}
                />
              </div>
            ) : activeRegion ? (
              <span className="swap-preview-empty">暂无图集纹理可预览</span>
            ) : (
              <span className="swap-preview-empty">未选择图片</span>
            )}
          </div>

          <div className="swap-right">
            <div className="swap-search-wrap">
              <Icon name="search" size={12} className="swap-search-icon" />
              <input
                autoFocus
                className="dialog-input swap-search-input"
                data-swap-search=""
                placeholder="搜索图片…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              {query && (
                <button
                  type="button"
                  className="swap-search-clear"
                  title="清空"
                  onClick={() => setQuery('')}
                >
                  <Icon name="x" size={11} />
                </button>
              )}
            </div>

            <div ref={listRef} className="swap-list" role="listbox" aria-label="图集切片列表">
              {list.map((region) => {
                const isSelected = activeRegion?.name === region.name;
                const isCurrent = region.name === current;
                return (
                  <button
                    key={region.name}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`swap-row${isSelected ? ' is-selected' : ''}${isCurrent ? ' is-current' : ''}`}
                    data-swap-region={region.name}
                    data-swap-selected={isSelected ? '1' : undefined}
                    data-swap-current={isCurrent ? '1' : undefined}
                    onClick={() => setSelected(region.name)}
                    onDoubleClick={() => onPick(region.name)}
                  >
                    <Icon name="image" size={13} className="swap-row-icon" />
                    <span className="swap-row-name" title={region.name}>{region.name}</span>
                    {isCurrent && <span className="swap-row-badge">当前</span>}
                  </button>
                );
              })}
              {list.length === 0 && <span className="dialog-note swap-empty">没有匹配的图片</span>}
            </div>
          </div>
        </div>

        <div className="dialog-foot swap-foot">
          <span className="swap-foot-size" data-swap-size={activeRegion ? `${dimW}x${dimH}` : ''}>
            {activeRegion ? `尺寸：${dimW}×${dimH}` : '尺寸：—'}
          </span>
          <span className="spacer" />
          <button
            type="button"
            className="btn btn-primary"
            data-swap-confirm=""
            disabled={!activeRegion}
            onClick={() => { if (activeRegion) onPick(activeRegion.name); }}
          >
            替换
          </button>
          <button type="button" className="btn" data-swap-cancel="" onClick={onClose}>取消</button>
        </div>
      </div>
    </div>
  );
}
