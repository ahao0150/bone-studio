import { useEffect, useRef, useState } from 'react';
import { Texture } from 'pixi.js';
import { frontPanelRenderItem, positionFrontLayers } from '../../core/frontPanel';
import type { RasterImage } from '../../core/raster';
import type { ImageRenderItem, RenderItem } from '../../core/runtime/skeleton';
import type { TextureRegion } from '../../core/parse/texture';
import { StageRenderer } from '../../render/pixiRenderer';

interface Props {
  page: RasterImage;
  atlasWidth: number;
  atlasHeight: number;
  region: TextureRegion;
  source: ImageRenderItem;
  items: RenderItem[];
  above: string;
  mask: HTMLCanvasElement | null;
  boot?: { item: ImageRenderItem; region: TextureRegion; image: RasterImage; replaceSlot?: string };
}

export function rasterImageData(image: RasterImage): ImageData {
  return new ImageData(new Uint8ClampedArray(image.rgba), image.width, image.height);
}

export function FrontPanelPreview({ page, atlasWidth, atlasHeight, region, source, items, above, mask, boot }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState<{ stage: StageRenderer; canvas: HTMLCanvasElement; texture: Texture } | null>(null);
  const [failed, setFailed] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const canvas = document.createElement('canvas');
    canvas.width = atlasWidth;
    canvas.height = atlasHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx || canvas.width === 0 || canvas.height === 0) { setFailed(true); return; }
    ctx.putImageData(rasterImageData(page), 0, 0);
    const texture = Texture.from(canvas);
    const stage = new StageRenderer();
    stage.showOriginCross = false;
    let active = true;
    void stage.init(host, 0, 0, { preference: 'webgl' }).then(() => {
      if (!active) return;
      if (!stage.isAlive()) { setFailed(true); return; }
      stage.setTexture(texture, canvas.width, canvas.height);
      setReady({ stage, canvas, texture });
    }).catch(() => { if (active) setFailed(true); });
    const observer = new ResizeObserver(([entry]) => {
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(host);
    return () => {
      active = false;
      observer.disconnect();
      stage.destroy();
      texture.destroy(true);
    };
  }, [atlasWidth, atlasHeight, page]);

  useEffect(() => {
    if (!ready?.stage.isAlive() || !size.width || !size.height) return;
    const { stage, canvas, texture } = ready;
    const target = items.find((item) => item.slot === above);
    const bounds = [source.positions, target?.positions].flatMap((positions) => positions ? [...positions] : []);
    const xs = bounds.filter((_, i) => i % 2 === 0);
    const ys = bounds.filter((_, i) => i % 2 === 1);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const scale = Math.min(size.width / Math.max(1, x1 - x0), size.height / Math.max(1, y1 - y0)) * 0.82;
    stage.setCamera(scale, (size.width - (x0 + x1) * scale) / 2, (size.height - (y0 + y1) * scale) / 2);
    let front: RenderItem | undefined;
    let previewItems = items;
    if (mask) {
      const ctx = canvas.getContext('2d')!;
      const { x, y, width, height } = region;
      ctx.clearRect(x, y, width, height);
      ctx.drawImage(mask, x, y);
      front = frontPanelRenderItem(source, source.slot + '\u0000前片', region);
      if (boot) {
        ctx.putImageData(rasterImageData(boot.image), boot.region.x, boot.region.y);
        previewItems = items.filter((item) => item.slot !== boot.replaceSlot)
          .map((item) => item === boot.item ? frontPanelRenderItem(item, item.slot, boot.region) : item);
      }
      texture.source.update();
    }
    stage.draw(boot && !mask ? items : positionFrontLayers(previewItems, source.slot, above || null, front));
    stage.render();
  }, [above, boot, items, mask, ready, region, size, source]);

  return <div className="front-panel-preview front-panel-checker" ref={hostRef} data-front-preview="">
    {failed && <span className="dialog-error">预览渲染器不可用，仍可在左侧编辑前片</span>}
  </div>;
}
