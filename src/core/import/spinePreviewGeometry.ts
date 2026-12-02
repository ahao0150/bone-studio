import type * as Spine42 from '@esotericsoftware/spine-core';
import type * as Spine43 from 'spine-core-43';
import type { TextureAtlas, TextureRegion } from '../parse/texture';
import type { RenderItem } from '../runtime/skeleton';
import { drawSlots, type RuntimeSkeleton, type SpineColor, type SpineRuntime } from './spineRuntimeTypes';

const QUAD = [0, 1, 2, 2, 3, 0];
const LEGACY_UVS = [0, 1, 0, 0, 1, 0, 1, 1];
const BLENDS = ['normal', 'add', 'multiply', 'screen'];
const WHITE = { r: 1, g: 1, b: 1, a: 1 };
const rgb = (r: number, g: number, b: number) => (Math.round(r * 255) << 16) | (Math.round(g * 255) << 8) | Math.round(b * 255);

interface SlotBuffers {
  positions: Float32Array;
  coords: Float32Array;
  pixels: Float32Array;
  triangles: Uint16Array;
}

/** 复用每槽位的几何缓冲区，避免 60fps 播放时每帧分配大量短生命周期 TypedArray。 */
export class SpineGeometryPool {
  private readonly slots = new Map<string, SlotBuffers>();

  acquire(slotName: string, posLen: number, coordLen: number, triLen: number): SlotBuffers {
    let entry = this.slots.get(slotName);
    if (!entry) {
      entry = {
        positions: new Float32Array(Math.max(8, posLen)),
        coords: new Float32Array(Math.max(8, coordLen)),
        pixels: new Float32Array(Math.max(8, coordLen)),
        triangles: new Uint16Array(Math.max(6, triLen)),
      };
      this.slots.set(slotName, entry);
      return entry;
    }
    if (entry.positions.length < posLen) entry.positions = new Float32Array(posLen);
    if (entry.coords.length < coordLen) {
      entry.coords = new Float32Array(coordLen);
      entry.pixels = new Float32Array(coordLen);
    }
    if (entry.triangles.length < triLen) entry.triangles = new Uint16Array(triLen);
    return entry;
  }
}

function mapRegionUv(region: TextureRegion, u: number, v: number): [number, number] {
  const rot = region.rotate ?? 0;
  if (rot === 90) {
    // Spine atlas 90° 逆时针旋转打包：图集里宽=逻辑高、高=逻辑宽
    return [region.x + v * region.height, region.y + (1 - u) * region.width];
  }
  if (rot === 270) {
    return [region.x + (1 - v) * region.height, region.y + u * region.width];
  }
  if (rot === 180) {
    return [region.x + (1 - u) * region.width, region.y + (1 - v) * region.height];
  }
  return [region.x + u * region.width, region.y + v * region.height];
}

export function spineRenderItems(
  runtime: SpineRuntime, skeleton: RuntimeSkeleton, atlas: TextureAtlas, aliases: Map<string, string>,
  clip42: Spine42.SkeletonClipping | null, clip43: Spine43.SkeletonClipping | null,
  pool?: SpineGeometryPool,
): RenderItem[] {
  const items: RenderItem[] = [];
  const slots = drawSlots(skeleton);
  for (let s = 0; s < slots.length; s++) {
    const slot = slots[s];
    const end = () => { clip42?.clipEndWithSlot(slot as never); clip43?.clipEnd(slot as never); };
    const pose = slot.appliedPose ?? slot;
    const attachment = pose.getAttachment();
    if (!slot.bone.active || slot.data.visible === false || !attachment) { end(); continue; }
    if (runtime.is(attachment, 'ClippingAttachment')) {
      clip42?.clipStart(slot as never, attachment as never);
      clip43?.clipEnd(slot as never);
      clip43?.clipStart(skeleton as never, slot as never, attachment as never);
      continue;
    }
    const mesh = runtime.is(attachment, 'MeshAttachment');
    if (!mesh && !runtime.is(attachment, 'RegionAttachment')) { end(); continue; }
    const sequence = attachment.sequence;
    const index = sequence?.resolveIndex?.(pose) ?? 0;
    const posLen = mesh ? attachment.worldVerticesLength : 8;
    const buf = pool?.acquire(slot.data.name, posLen, posLen, mesh ? attachment.triangles.length : 6);
    const positions = buf ? buf.positions.subarray(0, posLen) : new Float32Array(posLen);
    if (mesh) {
      if (runtime.version === '4.3') attachment.computeWorldVertices(skeleton, slot, 0, posLen, positions, 0, 2);
      else attachment.computeWorldVertices(slot, 0, posLen, positions, 0, 2);
    } else if (runtime.version === '4.3') {
      attachment.computeWorldVertices(slot, attachment.getOffsets(pose), positions, 0, 2);
    } else if (runtime.version === '3.8') {
      attachment.computeWorldVertices(slot.bone, positions, 0, 2);
    } else attachment.computeWorldVertices(slot, positions, 0, 2);
    const path = runtime.version === '4.3' ? sequence?.regions[index]?.name : attachment.region?.name;
    const region = path ? atlas.byName.get(aliases.get(path) ?? path) : undefined;
    const light: SpineColor = attachment.color ?? WHITE;
    const alpha = light.a * pose.color.a;
    if (!region || alpha <= 0) { end(); continue; }
    let vertices: ArrayLike<number> = positions;
    let uvs = runtime.version === '4.3'
      ? sequence!.getUVs(index)
      : mesh ? (attachment.uvs ?? attachment.regionUVs) : runtime.version === '3.8' ? LEGACY_UVS : attachment.uvs;
    let triangles: ArrayLike<number> = mesh ? attachment.triangles : QUAD;
    const clipped = Boolean(clip43?.isClipping() || clip42?.isClipping());
    if (clip43?.isClipping()) {
      clip43.clipTrianglesUnpacked(positions, 0, triangles as number[], triangles.length, uvs as number[]);
      vertices = clip43.clippedVerticesTyped.subarray(0, clip43.clippedVerticesLength);
      uvs = clip43.clippedUVsTyped.subarray(0, clip43.clippedUVsLength);
      triangles = clip43.clippedTrianglesTyped.subarray(0, clip43.clippedTrianglesLength);
    } else if (clip42?.isClipping()) {
      clip42.clipTrianglesUnpacked(positions, triangles as number[], triangles.length, uvs as number[]);
      vertices = clip42.clippedVertices;
      uvs = clip42.clippedUVs;
      triangles = clip42.clippedTriangles;
    }
    if (triangles.length) {
      const quad = !mesh && !clipped;
      const vLen = vertices.length;
      const tLen = triangles.length;
      const coords = new Float32Array(vLen);
      const pixels = new Float32Array(vLen);
      const rot = region.rotate ?? 0;
      for (let i = 0; i < vLen; i += 2) {
        const u = uvs[i], v = uvs[i + 1];
        const j = quad ? (v < 0.5 ? (u < 0.5 ? 0 : 2) : (u < 0.5 ? 6 : 4)) : i;
        coords[j] = vertices[i];
        coords[j + 1] = -vertices[i + 1];
        if (rot === 0) {
          pixels[j] = region.x + u * region.width;
          pixels[j + 1] = region.y + v * region.height;
        } else {
          const [px, py] = mapRegionUv(region, u, v);
          pixels[j] = px;
          pixels[j + 1] = py;
        }
      }
      const color = pose.color;
      const common = {
        slot: slot.data.name, region, positions: coords, uvs: pixels, alpha,
        tint: rgb(color.r * light.r, color.g * light.g, color.b * light.b),
        darkTint: pose.darkColor ? rgb(pose.darkColor.r, pose.darkColor.g, pose.darkColor.b) : undefined,
        blend: BLENDS[slot.data.blendMode] ?? 'normal',
      };
      if (quad) {
        items.push({ kind: 'image', ...common });
      } else {
        items.push({ kind: 'mesh', ...common, triangles: Uint16Array.from(triangles) });
      }
    }
    end();
  }
  clip42?.clipEnd();
  clip43?.clipEnd();
  return items;
}
