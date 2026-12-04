import { frontPanelRenderItem, suggestPanelEdge, type PanelPoint } from './frontPanel';
import type { TextureAtlas } from './parse/texture';
import { cropRaster, type RasterImage } from './raster';
import { invert, multiply, type Mat2D } from './runtime/math';
import type { ImageRenderItem, RenderItem, Skeleton } from './runtime/skeleton';

export interface BootMouth {
  left: number;
  right: number;
  entryY: number;
  edge: PanelPoint[];
  found: boolean;
}

/** 按横向透明间隙拆分同一张贴图中的靴子，只在每只靴子的顶部寻找前缘。 */
export function suggestBootMouths(image: RasterImage): BootMouth[] {
  const { width, height, rgba } = image;
  const tops = new Int32Array(width).fill(height);
  const bottoms = new Int32Array(width).fill(-1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] <= 24) continue;
      tops[x] = Math.min(tops[x], y);
      bottoms[x] = y;
    }
  }
  const ranges: { left: number; right: number }[] = [];
  const gap = Math.max(2, Math.round(width * 0.012));
  for (let x = 0; x < width; x++) {
    if (bottoms[x] < 0) continue;
    const prior = ranges[ranges.length - 1];
    if (prior && x - prior.right <= gap) prior.right = x + 1;
    else ranges.push({ left: x, right: x + 1 });
  }
  return ranges.flatMap(({ left, right }) => {
    const top = tops.slice(left, right).reduce((min, y) => Math.min(min, y), height);
    const bottom = bottoms.slice(left, right).reduce((max, y) => Math.max(max, y), -1);
    const extent = bottom - top + 1;
    if (right - left < Math.max(3, width * 0.035) || extent < Math.max(4, height * 0.12)) return [];
    const x0 = Math.max(0, left - 1);
    const x1 = Math.min(width, right + 1);
    const mouthHeight = Math.min(height - top, Math.max(4, Math.ceil(extent * 0.255)));
    const suggestion = suggestPanelEdge(cropRaster(image, x0, top, x1 - x0, mouthHeight));
    return [{
      left: x0, right: x1, entryY: top + Math.max(1, Math.min(4, extent * 0.018)),
      edge: suggestion.points.map(([x, y]): PanelPoint => [x + x0, y + top]),
      found: suggestion.found,
    }];
  });
}

function pixelToWorld(art: ImageRenderItem): Mat2D {
  const p = art.positions;
  const { width, height } = art.region;
  return [(p[2] - p[0]) / width, (p[3] - p[1]) / width, (p[6] - p[0]) / height, (p[7] - p[1]) / height, p[0], p[1]];
}

/** 腿和靴共用骨骼，像素之间的变换可以在确认时固定下来。 */
export function clipLegInBoots(
  leg: RasterImage, legArt: ImageRenderItem, boot: RasterImage, bootArt: ImageRenderItem, mouths: BootMouth[],
): RasterImage {
  if (!mouths.length) return leg;
  const [a, b, c, d, tx, ty] = multiply(invert(pixelToWorld(bootArt)), pixelToWorld(legArt));
  const rgba = leg.rgba.slice();
  const divisions = mouths.slice(1).map((mouth, index) => (mouths[index].right + mouth.left) / 2);
  for (let row = 0; row < leg.height; row++) {
    let bx = tx + c * (row + 0.5) + a * 0.5;
    let by = ty + d * (row + 0.5) + b * 0.5;
    for (let col = 0; col < leg.width; col++, bx += a, by += b) {
      const alpha = (row * leg.width + col) * 4 + 3;
      if (!rgba[alpha]) continue;
      let band = 0;
      while (band < divisions.length && bx >= divisions[band]) band++;
      if (by < mouths[band].entryY) continue;
      const x = Math.floor(bx);
      const y = Math.floor(by);
      const inside = x >= 0 && x < boot.width && y >= 0 && y < boot.height ? boot.rgba[(y * boot.width + x) * 4 + 3] : 0;
      rgba[alpha] = Math.round(rgba[alpha] * inside / 255);
    }
  }
  return { ...leg, rgba };
}

/** Spine 源附件仍有自己的名字和姿态，当前显示使用工程里保存的等尺寸裁剪贴图。 */
export function drawNativeBootClips(items: RenderItem[], skeleton: Skeleton, atlas: TextureAtlas | null): RenderItem[] {
  if (!atlas) return items;
  let rendered: RenderItem[] | null = null;
  for (const slot of skeleton.slots) {
    const display = skeleton.skinSlots.get(slot.name)?.display[slot.displayIndex];
    if (!display?.bootClip || !display.path) continue;
    const sourceRegion = display.bootClip.sourceRegion;
    const index = items.findIndex((item) => item.slot === slot.name && item.region.name === sourceRegion);
    const item = items[index];
    if (!item) continue;
    const region = atlas.byName.get(display.path);
    if (!region || region.width !== item.region.width || region.height !== item.region.height) continue;
    rendered ??= [...items];
    rendered[index] = frontPanelRenderItem(item, item.slot, region);
  }
  return rendered ?? items;
}
