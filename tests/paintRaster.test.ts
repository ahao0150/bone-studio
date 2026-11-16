import { describe, expect, it } from 'vitest';
import { blankMask, composePaint, strokeMask, type PaintLayer } from '../src/mcp/paintRaster';
import type { RasterImage } from '../src/tools/png';

const image = (w: number, h: number, rgba: number[]): RasterImage => ({ width: w, height: h, rgba: Uint8Array.from(rgba) });
const layer = (patch: RasterImage): PaintLayer => ({ id: 'a', name: '补丁', png: '', mask: '',
  x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true });

describe('MCP 修图图层像素合成', () => {
  it('蒙版只显露选中区域，并保留原透明度', () => {
    const base = image(2, 1, [255, 0, 0, 255, 0, 0, 0, 0]);
    const patch = image(2, 1, [0, 0, 255, 255, 0, 255, 0, 255]);
    const mask = blankMask(2, 1, 0);
    strokeMask(mask, [[0.5, 0.5]], 0.6, 0, 'reveal');
    const out = composePaint(base, [{ layer: layer(patch), patch, mask }]);
    expect([...out.rgba]).toEqual([0, 0, 255, 255, 0, 0, 0, 0]);
  });

  it('擦除笔刷可撤回局部补丁，不改变未刷像素', () => {
    const mask = blankMask(3, 1, 255);
    expect(strokeMask(mask, [[1.5, 0.5]], 0.6, 0, 'erase')).toBe(1);
    expect([mask.rgba[3], mask.rgba[7], mask.rgba[11]]).toEqual([255, 0, 255]);
  });

  it('可旋转并缩放局部素材，图层隐藏时输出等于原图', () => {
    const base = image(3, 3, Array.from({ length: 9 }, () => [20, 20, 20, 255]).flat());
    const patch = image(1, 1, [240, 10, 10, 255]);
    const mask = blankMask(3, 3, 255);
    const p = { ...layer(patch), x: 1, y: 1, scaleX: 1, scaleY: 1, rotation: 90 };
    const out = composePaint(base, [{ layer: p, patch, mask }]);
    expect([...out.rgba.slice(16, 20)]).toEqual([240, 10, 10, 255]);
    p.visible = false;
    expect([...composePaint(base, [{ layer: p, patch, mask }]).rgba]).toEqual([...base.rgba]);
  });

  it('可向透明补丁边缘外推颜色，防止底图残影透出', () => {
    const base = image(2, 1, [255, 0, 0, 255, 255, 0, 0, 255]);
    const patch = image(2, 1, [0, 0, 255, 255, 0, 0, 0, 0]);
    const mask = blankMask(2, 1, 255);
    const out = composePaint(base, [{ layer: { ...layer(patch), fillTransparent: true }, patch, mask }]);
    expect([...out.rgba]).toEqual([0, 0, 255, 255, 0, 0, 255, 255]);
  });
});
