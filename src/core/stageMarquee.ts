import type { RenderItem } from './runtime/skeleton';

export interface WorldRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface MarqueeBoneInput {
  name: string;
  world: readonly number[];
  length?: number;
}

export interface MarqueeSelectionResult {
  bones: string[];
  slots: string[];
}

export function worldRectFromScreen(
  marquee: { x0: number; y0: number; x1: number; y1: number },
  scale: number,
  pan: { x: number; y: number },
): WorldRect {
  const s = scale || 1;
  const wx0 = (marquee.x0 - pan.x) / s;
  const wy0 = (marquee.y0 - pan.y) / s;
  const wx1 = (marquee.x1 - pan.x) / s;
  const wy1 = (marquee.y1 - pan.y) / s;
  return {
    minX: Math.min(wx0, wx1),
    minY: Math.min(wy0, wy1),
    maxX: Math.max(wx0, wx1),
    maxY: Math.max(wy0, wy1),
  };
}

function pointInRect(x: number, y: number, rect: WorldRect): boolean {
  return x >= rect.minX && x <= rect.maxX && y >= rect.minY && y <= rect.maxY;
}

/** Liang–Barsky 线段与轴对齐矩形相交判定 */
export function segmentIntersectsRect(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  rect: WorldRect,
): boolean {
  if (pointInRect(x0, y0, rect) || pointInRect(x1, y1, rect)) return true;
  const dx = x1 - x0;
  const dy = y1 - y0;
  let tMin = 0;
  let tMax = 1;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > tMax) return false;
      if (t > tMin) tMin = t;
    } else {
      if (t < tMin) return false;
      if (t < tMax) tMax = t;
    }
    return true;
  };
  return (
    clip(-dx, x0 - rect.minX)
    && clip(dx, rect.maxX - x0)
    && clip(-dy, y0 - rect.minY)
    && clip(dy, rect.maxY - y0)
    && tMin <= tMax
  );
}

export function boneIntersectsRect(bone: MarqueeBoneInput, rect: WorldRect): boolean {
  const world = bone.world;
  if (world.length < 6) return false;
  const ax = world[4];
  const ay = world[5];
  if (pointInRect(ax, ay, rect)) return true;
  const len = bone.length ?? 0;
  if (len <= 0) return false;
  const scaleX = Math.hypot(world[0], world[1]) || 1;
  const angle = Math.atan2(world[1], world[0]);
  const bx = ax + Math.cos(angle) * len * scaleX;
  const by = ay + Math.sin(angle) * len * scaleX;
  return segmentIntersectsRect(ax, ay, bx, by, rect);
}

function pointInTriangle(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): boolean {
  const c1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const c2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const c3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  const hasNeg = c1 < -1e-6 || c2 < -1e-6 || c3 < -1e-6;
  const hasPos = c1 > 1e-6 || c2 > 1e-6 || c3 > 1e-6;
  return !(hasNeg && hasPos);
}

/**
 * 判断渲染项（图片四边形或网格三角面）是否与世界空间框选矩形相交：
 * 1. 先做外包盒快速剔除；
 * 2. 任一顶点落在框内 → 相交；
 * 3. 框选矩形任意四角落在任一三角面内 → 相交；
 * 4. 任一三角形边与框选矩形相交 → 相交。
 */
export function renderItemIntersectsRect(item: RenderItem, rect: WorldRect): boolean {
  const pos = item.positions;
  if (pos.length < 6) return false;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 1 < pos.length; i += 2) {
    const x = pos[i];
    const y = pos[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX) || maxX < rect.minX || minX > rect.maxX || maxY < rect.minY || minY > rect.maxY) {
    return false;
  }

  for (let i = 0; i + 1 < pos.length; i += 2) {
    if (pointInRect(pos[i], pos[i + 1], rect)) return true;
  }

  const tris = item.kind === 'image'
    ? [0, 1, 2, 0, 2, 3]
    : item.triangles;
  const corners: Array<[number, number]> = [
    [rect.minX, rect.minY],
    [rect.maxX, rect.minY],
    [rect.maxX, rect.maxY],
    [rect.minX, rect.maxY],
  ];

  for (let i = 0; i + 2 < tris.length; i += 3) {
    const i0 = tris[i] * 2;
    const i1 = tris[i + 1] * 2;
    const i2 = tris[i + 2] * 2;
    if (i0 + 1 >= pos.length || i1 + 1 >= pos.length || i2 + 1 >= pos.length) continue;
    const ax = pos[i0], ay = pos[i0 + 1];
    const bx = pos[i1], by = pos[i1 + 1];
    const cx = pos[i2], cy = pos[i2 + 1];

    for (const [qx, qy] of corners) {
      if (pointInTriangle(qx, qy, ax, ay, bx, by, cx, cy)) return true;
    }
    if (
      segmentIntersectsRect(ax, ay, bx, by, rect)
      || segmentIntersectsRect(bx, by, cx, cy, rect)
      || segmentIntersectsRect(cx, cy, ax, ay, rect)
    ) {
      return true;
    }
  }
  return false;
}

export function selectInMarquee(params: {
  rect: WorldRect;
  bones: readonly MarqueeBoneInput[];
  items: readonly RenderItem[];
  showBones: boolean;
  disableBonePick?: boolean;
  hideImages?: boolean;
  disableSlotPick?: boolean;
  hiddenBones?: ReadonlySet<string>;
  lockedBones?: ReadonlySet<string>;
  hiddenSlots?: ReadonlySet<string>;
  lockedSlots?: ReadonlySet<string>;
}): MarqueeSelectionResult {
  const bones: string[] = [];
  if (params.showBones && !params.disableBonePick) {
    for (const bone of params.bones) {
      if (params.hiddenBones?.has(bone.name) || params.lockedBones?.has(bone.name)) continue;
      if (boneIntersectsRect(bone, params.rect)) bones.push(bone.name);
    }
  }

  const slots: string[] = [];
  if (!params.hideImages && !params.disableSlotPick) {
    const seen = new Set<string>();
    for (const item of params.items) {
      if (seen.has(item.slot)) continue;
      if (params.hiddenSlots?.has(item.slot) || params.lockedSlots?.has(item.slot)) continue;
      if (renderItemIntersectsRect(item, params.rect)) {
        seen.add(item.slot);
        slots.push(item.slot);
      }
    }
  }

  return { bones, slots };
}

/**
 * 合并框选结果（对齐 DragonBones Pro `_586/_603.as` 第 465-499 行）：
 * - 非增量模式：直接替换；
 * - 增量模式（Ctrl/Cmd/Shift）：命中为空保留原选区；若命中项全部已在原选区中则整批反选剔除，否则并入新命中项。
 */
export function applyMarqueeSelection(
  prevBones: ReadonlySet<string>,
  prevSlots: ReadonlySet<string>,
  hitBones: readonly string[],
  hitSlots: readonly string[],
  additive: boolean,
): MarqueeSelectionResult {
  if (!additive) {
    return { bones: [...hitBones], slots: [...hitSlots] };
  }
  if (hitBones.length === 0 && hitSlots.length === 0) {
    return { bones: [...prevBones], slots: [...prevSlots] };
  }
  const allAlreadySelected =
    hitBones.every((name) => prevBones.has(name))
    && hitSlots.every((name) => prevSlots.has(name));

  const nextBones = new Set(prevBones);
  const nextSlots = new Set(prevSlots);
  if (allAlreadySelected) {
    for (const name of hitBones) nextBones.delete(name);
    for (const name of hitSlots) nextSlots.delete(name);
  } else {
    for (const name of hitBones) nextBones.add(name);
    for (const name of hitSlots) nextSlots.add(name);
  }
  return { bones: [...nextBones], slots: [...nextSlots] };
}
