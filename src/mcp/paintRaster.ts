/** MCP 修图图层的纯像素运算；坐标均为插槽贴图像素。 */
import type { RasterImage } from '../tools/png';

export interface PaintLayer {
  id: string;
  name: string;
  png: string;
  mask: string;
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  opacity: number;
  visible: boolean;
  fillTransparent?: boolean;
}
export interface PaintStack {
  skin: string;
  slot: string;
  display: number;
  displayName: string;
  sourceRegion: string;
  base: string;
  layers: PaintLayer[];
}
export interface PaintDocument { version: 1; stacks: Record<string, PaintStack> }

export function blankMask(width: number, height: number, value: number): RasterImage {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = value;
  return { width, height, rgba };
}

function sample(src: RasterImage, x: number, y: number): [number, number, number, number] {
  if (x < -0.5 || y < -0.5 || x > src.width - 0.5 || y > src.height - 0.5) return [0, 0, 0, 0];
  const x0 = Math.max(0, Math.min(src.width - 1, Math.floor(x)));
  const y0 = Math.max(0, Math.min(src.height - 1, Math.floor(y)));
  const x1 = Math.min(src.width - 1, x0 + 1), y1 = Math.min(src.height - 1, y0 + 1);
  const fx = Math.max(0, Math.min(1, x - x0)), fy = Math.max(0, Math.min(1, y - y0));
  const points = [[x0, y0, (1 - fx) * (1 - fy)], [x1, y0, fx * (1 - fy)],
    [x0, y1, (1 - fx) * fy], [x1, y1, fx * fy]];
  let a = 0, r = 0, g = 0, b = 0;
  for (const [px, py, weight] of points) {
    const i = (py * src.width + px) * 4, wa = weight * src.rgba[i + 3] / 255;
    a += wa; r += src.rgba[i] * wa; g += src.rgba[i + 1] * wa; b += src.rgba[i + 2] * wa;
  }
  return a > 0 ? [r / a, g / a, b / a, a] : [0, 0, 0, 0];
}

/** 把补丁的不透明颜色向透明像素外推；只用于 RGB 修补，最终轮廓仍由原部件 alpha 控制。 */
function extendOpaqueColors(src: RasterImage): RasterImage {
  const count = src.width * src.height;
  const out: RasterImage = { width: src.width, height: src.height, rgba: src.rgba.slice() };
  const seen = new Uint8Array(count), queue = new Int32Array(count);
  let head = 0, tail = 0;
  for (let p = 0; p < count; p++) if (src.rgba[p * 4 + 3] >= 200) {
    seen[p] = 1; queue[tail++] = p; out.rgba[p * 4 + 3] = 255;
  }
  if (!tail) return src;
  while (head < tail) {
    const p = queue[head++], x = p % src.width, y = Math.floor(p / src.width);
    const neighbors = [x > 0 ? p - 1 : -1, x + 1 < src.width ? p + 1 : -1,
      y > 0 ? p - src.width : -1, y + 1 < src.height ? p + src.width : -1];
    for (const q of neighbors) {
      if (q < 0 || seen[q]) continue;
      seen[q] = 1; queue[tail++] = q;
      const a = p * 4, b = q * 4;
      out.rgba[b] = out.rgba[a]; out.rgba[b + 1] = out.rgba[a + 1];
      out.rgba[b + 2] = out.rgba[a + 2]; out.rgba[b + 3] = 255;
    }
  }
  return out;
}

/** 默认锁住原 alpha；补丁只修颜色，不改变已绑定网格的轮廓。 */
export function composePaint(base: RasterImage, layers: Array<{ layer: PaintLayer; patch: RasterImage; mask: RasterImage }>, preserveAlpha = true): RasterImage {
  const out: RasterImage = { width: base.width, height: base.height, rgba: base.rgba.slice() };
  for (const { layer, patch, mask } of layers) {
    if (!layer.visible || layer.opacity <= 0) continue;
    const paint = layer.fillTransparent ? extendOpaqueColors(patch) : patch;
    const rad = layer.rotation * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad);
    const cx = layer.x + patch.width * layer.scaleX / 2, cy = layer.y + patch.height * layer.scaleY / 2;
    for (let y = 0; y < base.height; y++) for (let x = 0; x < base.width; x++) {
      const i = (y * base.width + x) * 4;
      if (preserveAlpha && base.rgba[i + 3] === 0) continue;
      const m = mask.rgba[i + 3] / 255;
      if (m <= 0) continue;
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      const sx = (c * dx + s * dy) / layer.scaleX + patch.width / 2 - 0.5;
      const sy = (-s * dx + c * dy) / layer.scaleY + patch.height / 2 - 0.5;
      const [pr, pg, pb, pa] = sample(paint, sx, sy);
      const a = pa * m * layer.opacity;
      if (a <= 0) continue;
      if (preserveAlpha) {
        out.rgba[i] = Math.round(out.rgba[i] * (1 - a) + pr * a);
        out.rgba[i + 1] = Math.round(out.rgba[i + 1] * (1 - a) + pg * a);
        out.rgba[i + 2] = Math.round(out.rgba[i + 2] * (1 - a) + pb * a);
      } else {
        const oldA = out.rgba[i + 3] / 255, nextA = a + oldA * (1 - a);
        for (const [channel, color] of [[0, pr], [1, pg], [2, pb]]) {
          out.rgba[i + channel] = nextA > 0 ? Math.round((color * a + out.rgba[i + channel] * oldA * (1 - a)) / nextA) : 0;
        }
        out.rgba[i + 3] = Math.round(nextA * 255);
      }
    }
  }
  return out;
}

/** 折线笔刷：reveal 增加蒙版，erase 减少蒙版；feather=0 为硬边。 */
export function strokeMask(mask: RasterImage, points: Array<[number, number]>, radius: number, feather: number, mode: 'reveal' | 'erase'): number {
  if (!points.length || !Number.isFinite(radius) || radius <= 0 || radius > 1024 || !Number.isFinite(feather) || feather < 0 || feather > 1) throw new Error('bad brush parameters');
  let changed = 0;
  const x0 = Math.max(0, Math.floor(Math.min(...points.map((p) => p[0])) - radius));
  const y0 = Math.max(0, Math.floor(Math.min(...points.map((p) => p[1])) - radius));
  const x1 = Math.min(mask.width, Math.ceil(Math.max(...points.map((p) => p[0])) + radius));
  const y1 = Math.min(mask.height, Math.ceil(Math.max(...points.map((p) => p[1])) + radius));
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    let d2 = Infinity;
    for (let j = 0; j < points.length; j++) {
      const a = points[j], b = points[Math.min(j + 1, points.length - 1)];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((x + 0.5 - a[0]) * dx + (y + 0.5 - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      const px = a[0] + t * dx, py = a[1] + t * dy;
      d2 = Math.min(d2, (x + 0.5 - px) ** 2 + (y + 0.5 - py) ** 2);
    }
    const dist = Math.sqrt(d2);
    if (dist >= radius) continue;
    const strength = feather === 0 ? 1 : Math.min(1, (radius - dist) / (radius * feather));
    const i = (y * mask.width + x) * 4 + 3, old = mask.rgba[i];
    const next = mode === 'reveal' ? Math.round(old + (255 - old) * strength) : Math.round(old * (1 - strength));
    if (next !== old) { mask.rgba[i] = next; changed++; }
  }
  return changed;
}
