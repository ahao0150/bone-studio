import type * as Spine42 from '@esotericsoftware/spine-core';
import type * as Spine43 from 'spine-core-43';
import type { TextureAtlas } from '../parse/texture';
import type { RenderItem } from '../runtime/skeleton';
import { drawSlots, type RuntimeSkeleton, type SpineColor, type SpineRuntime } from './spineRuntimeTypes';

const QUAD = [0, 1, 2, 2, 3, 0];
const LEGACY_UVS = [0, 1, 0, 0, 1, 0, 1, 1];
const BLENDS = ['normal', 'add', 'multiply', 'screen'];
const WHITE = { r: 1, g: 1, b: 1, a: 1 };
const rgb = (r: number, g: number, b: number) => (Math.round(r * 255) << 16) | (Math.round(g * 255) << 8) | Math.round(b * 255);

export function spineRenderItems(
  runtime: SpineRuntime, skeleton: RuntimeSkeleton, atlas: TextureAtlas, aliases: Map<string, string>,
  clip42: Spine42.SkeletonClipping | null, clip43: Spine43.SkeletonClipping | null,
): RenderItem[] {
  const items: RenderItem[] = [];
  for (const slot of drawSlots(skeleton)) {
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
    const positions = new Float32Array(mesh ? attachment.worldVerticesLength : 8);
    if (mesh) {
      if (runtime.version === '4.3') attachment.computeWorldVertices(skeleton, slot, 0, positions.length, positions, 0, 2);
      else attachment.computeWorldVertices(slot, 0, positions.length, positions, 0, 2);
    } else if (runtime.version === '4.3') {
      attachment.computeWorldVertices(slot, attachment.getOffsets(pose), positions, 0, 2);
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
      const coords = new Float32Array(vertices.length);
      const pixels = new Float32Array(uvs.length);
      for (let i = 0; i < vertices.length; i += 2) {
        const u = uvs[i], v = uvs[i + 1];
        const j = quad ? (v < 0.5 ? (u < 0.5 ? 0 : 2) : (u < 0.5 ? 6 : 4)) : i;
        coords[j] = vertices[i];
        coords[j + 1] = -vertices[i + 1];
        pixels[j] = region.x + u * region.width;
        pixels[j + 1] = region.y + v * region.height;
      }
      const color = pose.color;
      const common = {
        slot: slot.data.name, region, positions: coords, uvs: pixels, alpha,
        tint: rgb(color.r * light.r, color.g * light.g, color.b * light.b),
        darkTint: pose.darkColor ? rgb(pose.darkColor.r, pose.darkColor.g, pose.darkColor.b) : undefined,
        blend: BLENDS[slot.data.blendMode] ?? 'normal',
      };
      items.push(quad ? { kind: 'image', ...common } : { kind: 'mesh', ...common, triangles: Uint16Array.from(triangles) });
    }
    end();
  }
  clip42?.clipEnd();
  clip43?.clipEnd();
  return items;
}
