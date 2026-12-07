import { blitRaster, type RasterImage } from './raster';
import { authoringToOrder } from './runtime/animation';
import { addSlot, slotData } from './slotEdit';
import { encodeOrder } from './zorderRemap';
import type { TextureAtlas, TextureRegion } from './parse/texture';
import type { Player } from './player';
import type { RenderItem, Skeleton } from './runtime/skeleton';
import type { DbDisplayData, DbSkinData, DbTextureAtlasData } from './types';

export type PanelPoint = [number, number];
export interface PanelStroke { points: PanelPoint[]; add: boolean }

/** 沿横向搜索连续的内部色差边缘。透明外缘不参与评分。 */
export function suggestPanelEdge(image: RasterImage): { points: PanelPoint[]; found: boolean } {
  const { width, height, rgba } = image;
  const step = Math.max(1, Math.ceil(Math.max(width, height) / 256));
  const columns = Math.ceil(width / step);
  const top = Math.floor(height * 0.36 / step);
  const rows = Math.max(1, Math.ceil(height * 0.52 / step));
  const back = new Int16Array(columns * rows);
  const edges = new Float32Array(columns * rows);
  let scores = new Float32Array(rows);
  const sample = (x: number, y: number) => (Math.min(height - 1, Math.max(0, y)) * width + x) * 4;
  for (let col = 0; col < columns; col++) {
    const x = Math.min(width - 1, col * step);
    const next = new Float32Array(rows);
    for (let row = 0; row < rows; row++) {
      const y = (top + row) * step;
      const a = sample(x, y - step);
      const b = sample(x, y + step);
      const contrast = rgba[a + 3] > 224 && rgba[b + 3] > 224
        ? (Math.abs(rgba[a] - rgba[b]) + Math.abs(rgba[a + 1] - rgba[b + 1]) + Math.abs(rgba[a + 2] - rgba[b + 2])) / 3
        : 0;
      edges[col * rows + row] = contrast;
      let best = -Infinity;
      let from = row;
      for (let prior = Math.max(0, row - 3); prior <= Math.min(rows - 1, row + 3); prior++) {
        const score = scores[prior] - 4 * Math.abs(prior - row);
        if (score > best) { best = score; from = prior; }
      }
      next[row] = best + Math.min(64, contrast) - 9 * Math.abs(y / height - 0.66);
      back[col * rows + row] = from;
    }
    scores = next;
  }
  let row = scores.reduce((best, value, index) => value > scores[best] ? index : best, 0);
  const path: PanelPoint[] = [];
  let strong = 0;
  for (let col = columns - 1; col >= 0; col--) {
    if (edges[col * rows + row] >= 15) strong++;
    path.push([col * step, (top + row) * step]);
    row = back[col * rows + row];
  }
  const found = strong >= Math.max(3, columns * 0.18);
  const stride = Math.max(1, Math.ceil(columns / 20));
  const points = path.reverse().filter((_, index) => index % stride === 0);
  points.push([width, path[path.length - 1][1]]);
  return {
    found,
    points: found ? points : [[0, height * 0.66], [width / 2, height * 0.66], [width, height * 0.66]],
  };
}

export function panelRegions(points: PanelPoint[], width: number, height: number, left = 0): [PanelPoint[], PanelPoint[]] {
  return [
    [[left, 0], [width, 0], ...[...points].reverse()],
    [...points, [width, height], [left, height]],
  ];
}

/** 等尺寸切片保留原图集的裁边和轴心坐标。摆放新切片时保留既有切片的像素位置。 */
export function frontPanelTexture(
  base: { width: number; height: number }, json: DbTextureAtlasData, source: TextureRegion, name: string,
): DbTextureAtlasData {
  const padding = 2;
  const right = [base.width + source.width + padding * 2, Math.max(base.height, source.height + padding * 2)];
  const bottom = [Math.max(base.width, source.width + padding * 2), base.height + source.height + padding * 2];
  const beside = Math.max(...right) < Math.max(...bottom)
    || (Math.max(...right) === Math.max(...bottom) && right[0] * right[1] <= bottom[0] * bottom[1]);
  const [width, height] = beside ? right : bottom;
  return { ...json, width, height, SubTexture: [...json.SubTexture, {
    ...source, name, x: beside ? base.width + padding : padding, y: beside ? padding : base.height + padding, rotate: undefined,
  }] };
}

export function renderFrontPanelAtlas(
  base: RasterImage, json: DbTextureAtlasData, pieces: { region: TextureRegion; image: RasterImage }[],
): RasterImage {
  const width = json.width!;
  const height = json.height!;
  const page = { width, height, rgba: new Uint8Array(width * height * 4) };
  blitRaster(page, base, 0, 0);
  for (const { region, image } of pieces) blitRaster(page, image, region.x, region.y);
  return page;
}

export function positionFrontLayers<T extends { slot: string }>(
  items: T[], source: string, above: string | null, front?: T,
): T[] {
  const ordered = [...items];
  const sourceIndex = ordered.findIndex((item) => item.slot === source);
  let anchorIndex = above === null ? ordered.length - 1 : ordered.findIndex((item) => item.slot === above);
  if (anchorIndex >= 0 && sourceIndex > anchorIndex) {
    const [back] = ordered.splice(sourceIndex, 1);
    ordered.splice(anchorIndex++, 0, back);
  }
  if (front) ordered.splice(anchorIndex < 0 ? ordered.length : anchorIndex + 1, 0, front);
  return ordered;
}

/** 前片继承原图当前姿态、裁剪和着色，将图集坐标换算到同尺寸的前片切片。 */
export function frontPanelRenderItem(source: RenderItem, slot: string, region: TextureRegion): RenderItem {
  const base = source.region;
  const uvs = source.uvs.slice();
  for (let index = 0; index < uvs.length; index += 2) {
    const x = uvs[index] - base.x;
    const y = uvs[index + 1] - base.y;
    let u = x;
    let v = y;
    if (base.rotate === 90) { u = base.width - y; v = x; }
    else if (base.rotate === 270) { u = y; v = base.height - x; }
    else if (base.rotate === 180) { u = base.width - x; v = base.height - y; }
    uvs[index] = region.x + u;
    uvs[index + 1] = region.y + v;
  }
  return { ...source, slot, region, uvs };
}

/** Spine 原生骨架只含源文件的插槽。在原生姿态上补画工程中提取的前片。 */
export function drawNativeFrontPanels(items: RenderItem[], skeleton: Skeleton, atlas: TextureAtlas | null): RenderItem[] {
  if (!atlas) return items;
  const slots = skeleton.slots;
  // 快速返回：原生 Spine 骨架上没有前片链接时，不必逐槽位跑 O(n²) 匹配
  let linked = false;
  for (const slot of slots) {
    if (slot.data?.frontPanel || /前片/u.test(slot.name)) { linked = true; break; }
  }
  if (!linked) return items;
  const fronts: { index: number; source: RenderItem; front: RenderItem }[] = [];
  for (let index = 0; index < slots.length; index++) {
    const slot = slots[index];
    const link = slot.data?.frontPanel;
    // 识别首版已生成的前片。槽名、父骨骼、前片切片名均匹配才接管。
    const sourceName = link?.sourceSlot ?? /^(.*)前片(?:_\d+|_x)?$/u.exec(slot.name)?.[1];
    if (!sourceName || slot.displayIndex < 0 || items.some((item) => item.slot === slot.name)) continue;
    const source = items.find((item) => item.slot === sourceName) ?? fronts.find(({ front }) => front.slot === sourceName)?.front;
    const display = skeleton.skinSlots.get(slot.name)?.display[slot.displayIndex];
    const path = display?.path ?? display?.name;
    const region = path ? atlas.byName.get(path) : undefined;
    if (!source || !region || region.width !== source.region.width || region.height !== source.region.height) continue;
    if (link) {
      if (link.sourceRegion && link.sourceRegion !== source.region.name) continue;
    } else {
      const stem = source.region.name + '_front';
      const suffix = region.name.slice(stem.length);
      if (slots.find((entry) => entry.name === sourceName)?.parentBone !== slot.parentBone
        || !region.name.startsWith(stem) || (suffix && !/^_\d+$/.test(suffix))) continue;
    }
    fronts.push({ index, source, front: frontPanelRenderItem(source, slot.name, region) });
  }
  if (!fronts.length) return items;
  function anchorBefore(index: number, available: RenderItem[], fallback: string): string {
    for (let prior = index - 1; prior >= 0; prior--) {
      const name = slots[prior].name;
      if (available.some((item) => item.slot === name)) return name;
    }
    return fallback;
  }
  let rendered = items;
  // 先把完整贴图放到被夹在中间的原生插槽后面，再叠前片，避免多片共用一个目标时互相盖住。
  const rank = new Map(slots.map((slot, index) => [slot.name, index]));
  const backToFront = [...fronts].sort((a, b) => rank.get(a.source.slot)! - rank.get(b.source.slot)!);
  for (const { index, source } of backToFront) {
    rendered = positionFrontLayers(rendered, source.slot, anchorBefore(index, items, source.slot));
  }
  for (const { index, source, front } of fronts) {
    rendered = positionFrontLayers(rendered, source.slot, anchorBefore(index, rendered, source.slot), front);
  }
  return rendered;
}

export function addFrontPanelSlot(
  player: Player, skin: DbSkinData, sourceName: string, display: DbDisplayData, regionName: string, above: string | null,
): string {
  const armature = player.skeleton.armature;
  const source = slotData(armature, sourceName);
  const oldSlots = [...armature.slot];
  const oldNames = oldSlots.map((slot) => slot.name);
  if (!source || (above !== null && (above === sourceName || !oldNames.includes(above))) || !armature.skin?.includes(skin)) {
    throw new Error('源插槽或叠放位置已变化');
  }
  const name = addSlot(player, source.parent, sourceName + '前片');
  if (!name) throw new Error('源插槽的骨骼不可用');
  const slot = armature.slot.pop()!;
  slot.frontPanel = { sourceSlot: sourceName, sourceRegion: display.path ?? display.name };
  slot.displayIndex = 0;
  slot.color = source.color ? { ...source.color } : undefined;
  slot.blendMode = source.blendMode;
  const ordered = positionFrontLayers(oldSlots.map((entry) => ({ slot: entry.name, entry })), sourceName, above, { slot: name, entry: slot });
  armature.slot.splice(0, armature.slot.length, ...ordered.map(({ entry }) => entry));
  skin.slot.find((entry) => entry.name === name)!.display.push({ ...structuredClone(display), name: regionName, path: regionName });
  const newIndices = new Map(armature.slot.map((entry, i) => [entry.name, i]));
  for (const animation of armature.animation ?? []) {
    for (const frame of animation.zOrder?.frame ?? []) {
      const order = frame.order ?? authoringToOrder(frame.zOrder, oldNames.length);
      if (!order || order.length !== oldNames.length || order.some((i) => !oldNames[i])) continue;
      const names = positionFrontLayers(order.map((i) => ({ slot: oldNames[i] })), sourceName, above, { slot: name });
      const mapped = names.map((entry) => newIndices.get(entry.slot)!);
      if (frame.order) frame.order = mapped;
      if (frame.zOrder) frame.zOrder = encodeOrder(mapped, mapped.length) ?? undefined;
    }
  }
  return name;
}
