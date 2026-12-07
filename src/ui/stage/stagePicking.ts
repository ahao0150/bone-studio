import type { Player } from '../../core/player';
import type { RenderItem } from '../../core/runtime/skeleton';
import type { BoneSegment } from '../../render/pixiRenderer';
import { itemOpaqueAt, type AlphaMask } from '../../core/alphaHit';
import { findMesh, isBakedMesh, meshEdges, outlineEdges, readMesh, readUserEdges } from '../../core/meshEdit';

export function computeBoneGeometry(
  current: Player,
  selectedBones: Set<string> | undefined,
  hoverBone: string | null,
  externalHover: { kind: 'bone' | 'slot'; name: string } | null,
  hiddenBones: Set<string>,
): { joints: Array<[number, number]>; segments: BoneSegment[] } {
  const joints: Array<[number, number]> = [];
  const segments: BoneSegment[] = [];
  for (const bone of current.skeleton.bones) {
    const world = bone.world;
    joints.push([world[4], world[5]]);
    const scaleX = Math.hypot(world[0], world[1]) || 1;
    segments.push({
      x: world[4],
      y: world[5],
      angle: Math.atan2(world[1], world[0]),
      length: (bone.length ?? 0) * scaleX,
      selected: !!selectedBones?.has(bone.name),
      hovered: hoverBone === bone.name
        || (externalHover?.kind === 'bone' && externalHover.name === bone.name),
      hidden: hiddenBones.has(bone.name),
    });
  }
  return { joints, segments };
}

export function pickWeightVertex(
  rect: DOMRect,
  items: RenderItem[],
  scale: number,
  pan: { x: number; y: number },
  clientX: number,
  clientY: number,
  reach = 14,
  onlySlot?: string | null,
): { slot: string; vertex: number } | null {
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  let best: { slot: string; vertex: number } | null = null;
  let bestDistance = reach;
  for (const item of items) {
    if (item.kind !== 'mesh') continue;
    if (onlySlot && item.slot !== onlySlot) continue;
    for (let v = 0; v * 2 + 1 < item.positions.length; v++) {
      const distance = Math.hypot(
        item.positions[v * 2] * scale + pan.x - px,
        item.positions[v * 2 + 1] * scale + pan.y - py,
      );
      if (distance < bestDistance) {
        bestDistance = distance;
        best = { slot: item.slot, vertex: v };
      }
    }
  }
  return best;
}

export function pickMeshEdgeAt(
  rect: DOMRect,
  items: RenderItem[],
  current: Player,
  scale: number,
  pan: { x: number; y: number },
  clientX: number,
  clientY: number,
  onlySlot?: string | null,
): { slot: string; index: number; a: number; b: number; t: number; wx: number; wy: number } | null {
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  let best: { slot: string; index: number; a: number; b: number; t: number; wx: number; wy: number } | null = null;
  let bestDistance = 9;
  for (const item of items) {
    if (item.kind !== 'mesh') continue;
    if (onlySlot && item.slot !== onlySlot) continue;
    const mesh = findMesh(current.skeleton.armature, item.slot);
    if (!mesh) continue;
    const pairs = meshEdges(mesh);
    for (let i = 0; i < pairs.length; i++) {
      const a = pairs[i][0];
      const b = pairs[i][1];
      const ax = item.positions[a * 2] * scale + pan.x - px;
      const ay = item.positions[a * 2 + 1] * scale + pan.y - py;
      const bx = item.positions[b * 2] * scale + pan.x - px;
      const by = item.positions[b * 2 + 1] * scale + pan.y - py;
      const vx = bx - ax;
      const vy = by - ay;
      const len2 = vx * vx + vy * vy;
      if (len2 < 1e-6) continue;
      const t = Math.min(1, Math.max(0, -(ax * vx + ay * vy) / len2));
      const distance = Math.hypot(ax + vx * t, ay + vy * t);
      if (distance < bestDistance) {
        bestDistance = distance;
        const wx = item.positions[a * 2] + (item.positions[b * 2] - item.positions[a * 2]) * t;
        const wy = item.positions[a * 2 + 1] + (item.positions[b * 2 + 1] - item.positions[a * 2 + 1]) * t;
        best = { slot: item.slot, index: i, a, b, t, wx, wy };
      }
    }
  }
  return best;
}

export function pickMeshLocalInsideAt(
  rect: DOMRect,
  items: RenderItem[],
  current: Player,
  scale: number,
  pan: { x: number; y: number },
  clientX: number,
  clientY: number,
  onlySlot?: string | null,
): { slot: string; lx: number; ly: number } | null {
  const s = scale || 1;
  const wx = (clientX - rect.left - pan.x) / s;
  const wy = (clientY - rect.top - pan.y) / s;
  for (let idx = items.length - 1; idx >= 0; idx--) {
    const item = items[idx];
    if (item.kind !== 'mesh') continue;
    if (onlySlot && item.slot !== onlySlot) continue;
    const mesh = findMesh(current.skeleton.armature, item.slot);
    if (!mesh) continue;
    const { vertices } = readMesh(mesh);
    const tris = item.triangles;
    const pos = item.positions;
    for (let i = 0; i + 2 < tris.length; i += 3) {
      const i0 = tris[i];
      const i1 = tris[i + 1];
      const i2 = tris[i + 2];
      const x0 = pos[i0 * 2], y0 = pos[i0 * 2 + 1];
      const x1 = pos[i1 * 2], y1 = pos[i1 * 2 + 1];
      const x2 = pos[i2 * 2], y2 = pos[i2 * 2 + 1];
      const denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
      if (Math.abs(denom) < 1e-6) continue;
      const w0 = ((y1 - y2) * (wx - x2) + (x2 - x1) * (wy - y2)) / denom;
      const w1 = ((y2 - y0) * (wx - x2) + (x0 - x2) * (wy - y2)) / denom;
      const w2 = 1 - w0 - w1;
      if (w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4) {
        const v0 = vertices[i0];
        const v1 = vertices[i1];
        const v2 = vertices[i2];
        if (!v0 || !v1 || !v2) continue;
        return {
          slot: item.slot,
          lx: v0[0] * w0 + v1[0] * w1 + v2[0] * w2,
          ly: v0[1] * w0 + v1[1] * w1 + v2[1] * w2,
        };
      }
    }
  }
  return null;
}

export function pickUserEdgeAt(
  rect: DOMRect,
  items: RenderItem[],
  current: Player,
  scale: number,
  pan: { x: number; y: number },
  clientX: number,
  clientY: number,
  onlySlot?: string | null,
): { slot: string; index: number; a: number; b: number } | null {
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  let best: { slot: string; index: number; a: number; b: number } | null = null;
  let bestDistance = 8;
  for (const item of items) {
    if (item.kind !== 'mesh') continue;
    if (onlySlot && item.slot !== onlySlot) continue;
    const mesh = findMesh(current.skeleton.armature, item.slot);
    if (!mesh || isBakedMesh(mesh)) continue;
    const pairs = readUserEdges(mesh);
    for (let i = 0; i < pairs.length; i++) {
      const ax = item.positions[pairs[i][0] * 2] * scale + pan.x - px;
      const ay = item.positions[pairs[i][0] * 2 + 1] * scale + pan.y - py;
      const bx = item.positions[pairs[i][1] * 2] * scale + pan.x - px;
      const by = item.positions[pairs[i][1] * 2 + 1] * scale + pan.y - py;
      const vx = bx - ax;
      const vy = by - ay;
      const len2 = vx * vx + vy * vy;
      if (len2 < 1e-6) continue;
      const t = Math.min(1, Math.max(0, -(ax * vx + ay * vy) / len2));
      const distance = Math.hypot(ax + vx * t, ay + vy * t);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = { slot: item.slot, index: i, a: pairs[i][0], b: pairs[i][1] };
      }
    }
  }
  return best;
}

export function pickBoneAt(
  rect: DOMRect,
  current: Player,
  scale: number,
  pan: { x: number; y: number },
  clientX: number,
  clientY: number,
  lockedBones: Set<string>,
  hiddenBones: Set<string>,
  disableBonePick: boolean,
  joints: Array<[number, number]>,
): string | null {
  if (disableBonePick) return null;
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  let bestPlate: string | null = null;
  let bestPlateDistance = Infinity;
  for (const bone of current.skeleton.bones) {
    if (lockedBones.has(bone.name) || hiddenBones.has(bone.name)) continue;
    const world = bone.world;
    const scaleX = Math.hypot(world[0], world[1]) || 1;
    const length = (bone.length ?? 0) * scaleX;
    const ax = world[4] * scale + pan.x;
    const ay = world[5] * scale + pan.y;
    const angle = Math.atan2(world[1], world[0]);
    const vx = Math.cos(angle) * length * scale;
    const vy = Math.sin(angle) * length * scale;
    const halfScreen = 8;
    const length2 = vx * vx + vy * vy;
    const tRaw = length2 > 0 ? ((px - ax) * vx + (py - ay) * vy) / length2 : 0;
    const t = Math.max(0, Math.min(1, tRaw));
    const distance = Math.hypot(ax + vx * t - px, ay + vy * t - py);
    if (distance <= halfScreen + 2 && distance < bestPlateDistance) {
      bestPlateDistance = distance;
      bestPlate = bone.name;
    }
  }
  if (bestPlate) return bestPlate;

  let best: string | null = null;
  let bestDistance = 12;
  current.skeleton.bones.forEach((bone, index) => {
    if (lockedBones.has(bone.name) || hiddenBones.has(bone.name)) return;
    const [x, y] = joints[index];
    const distance = Math.hypot(x * scale + pan.x - px, y * scale + pan.y - py);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = bone.name;
    }
  });
  return best;
}

export function pickSlotAt(
  rect: DOMRect,
  items: RenderItem[],
  scale: number,
  pan: { x: number; y: number },
  alphaMask: AlphaMask | null,
  clientX: number,
  clientY: number,
  hiddenSlots: Set<string>,
  lockedSlots: Set<string>,
): string | null {
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  let best: string | null = null;
  for (const item of items) {
    if (hiddenSlots.has(item.slot) || lockedSlots.has(item.slot)) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i + 1 < item.positions.length; i += 2) {
      minX = Math.min(minX, item.positions[i]);
      maxX = Math.max(maxX, item.positions[i]);
      minY = Math.min(minY, item.positions[i + 1]);
      maxY = Math.max(maxY, item.positions[i + 1]);
    }
    if (!Number.isFinite(minX)) continue;
    const x0 = minX * scale + pan.x;
    const x1 = maxX * scale + pan.x;
    const y0 = minY * scale + pan.y;
    const y1 = maxY * scale + pan.y;
    if (px < x0 || px > x1 || py < y0 || py > y1) continue;
    const invS = scale === 0 ? 1 : 1 / scale;
    if (itemOpaqueAt(item, alphaMask, (px - pan.x) * invS, (py - pan.y) * invS)) best = item.slot;
  }
  return best;
}

export function buildSlotOutlineGeometry(current: Player, items: RenderItem[], slot: string) {
  const item = items.find((entry) => entry.slot === slot);
  if (!item || item.positions.length < 6) return null;
  const mesh = findMesh(current.skeleton.armature, slot);
  return { positions: item.positions, outline: (mesh ? outlineEdges(mesh) : []) as Array<[number, number]> };
}
