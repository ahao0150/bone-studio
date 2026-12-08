/**
 * 自研 Spine 渲染几何：区域 / 网格顶点 → RenderItem（stage 坐标，y 向下）。
 *
 * 顶点布局与官方公开格式一致；裁剪附件暂不参与裁剪（降级），其余照常绘制。
 */
import type { TextureAtlas, TextureRegion } from '../../parse/texture';
import type { RenderItem } from '../../runtime/skeleton';
import { attachmentKind } from './attachments';
import { Clipper } from './clipping';
import type { NativeBone, NativeSkeleton, NativeSlot } from './skeleton';

const DEG = Math.PI / 180;
const BLENDS = ['normal', 'additive', 'multiply', 'screen'];
const WHITE = { r: 1, g: 1, b: 1, a: 1 };
const QUAD = [0, 1, 2, 0, 2, 3];
const rgb = (r: number, g: number, b: number) => (Math.round(r * 255) << 16) | (Math.round(g * 255) << 8) | Math.round(b * 255);

function mapRegionUv(region: TextureRegion, u: number, v: number): [number, number] {
  const rot = region.rotate ?? 0;
  if (rot === 90) return [region.x + v * region.height, region.y + (1 - u) * region.width];
  if (rot === 270) return [region.x + (1 - v) * region.height, region.y + u * region.width];
  if (rot === 180) return [region.x + (1 - u) * region.width, region.y + (1 - v) * region.height];
  return [region.x + u * region.width, region.y + v * region.height];
}

export interface AttachmentLike {
  __kind?: string;
  name: string;
  path?: string;
  x: number; y: number; width: number; height: number;
  rotation: number; scaleX: number; scaleY: number;
  color?: { r: number; g: number; b: number; a: number };
  region?: { name: string };
  sequence?: { regions: Array<{ name: string } | null>; setupIndex: number; count?: number };
  vertices: ArrayLike<number>;
  bones: number[] | null;
  worldVerticesLength: number;
  uvs: ArrayLike<number>;
  regionUVs: ArrayLike<number>;
  triangles: number[];
  hullLength: number;
  end?: string;
}

/** 裁剪多边形的世界顶点（stage 坐标，y 向下）；deform 为编辑/动画的顶点偏移。 */
function clipPolygon(att: AttachmentLike, bone: NativeBone, deform: number[] = []): number[] {
  const verts = att.vertices;
  const out: number[] = [];
  for (let i = 0; i + 1 < verts.length; i += 2) {
    const x = verts[i] + (deform[i] ?? 0);
    const y = verts[i + 1] + (deform[i + 1] ?? 0);
    out.push(bone.a * x + bone.b * y + bone.worldX, -(bone.c * x + bone.d * y + bone.worldY));
  }
  return out;
}

function regionWorld(att: AttachmentLike, bone: NativeBone, region: TextureRegion | undefined, out: Float32Array): void {
  const w = att.width || region?.width || 1;
  const h = att.height || region?.height || 1;
  const sx = att.scaleX;
  const sy = att.scaleY;
  const lx = (-w / 2) * sx;
  const ly = (-h / 2) * sy;
  const lx2 = (w / 2) * sx;
  const ly2 = (h / 2) * sy;
  const cos = Math.cos(att.rotation * DEG);
  const sin = Math.sin(att.rotation * DEG);
  // 与旧预览的顶点序一致：左上、右上、右下、左下（stage 坐标 y 向下）
  const corners: Array<[number, number]> = [[lx, ly2], [lx2, ly2], [lx2, ly], [lx, ly]];
  for (let i = 0; i < 4; i++) {
    const [px, py] = corners[i];
    const x = att.x + px * cos - py * sin;
    const y = att.y + py * cos + px * sin;
    out[i * 2] = bone.a * x + bone.b * y + bone.worldX;
    out[i * 2 + 1] = -(bone.c * x + bone.d * y + bone.worldY);
  }
}

function meshWorld(att: AttachmentLike, slot: NativeSlot, skeleton: NativeSkeleton, out: Float32Array): void {
  const deform = slot.deform;
  const bones = att.bones;
  const verts = att.vertices;
  if (!bones) {
    for (let i = 0, o = 0; i + 1 < verts.length; i += 2, o += 2) {
      const lx = verts[i] + (deform[i] ?? 0);
      const ly = verts[i + 1] + (deform[i + 1] ?? 0);
      const bone = slot.bone;
      out[o] = bone.a * lx + bone.b * ly + bone.worldX;
      out[o + 1] = -(bone.c * lx + bone.d * ly + bone.worldY);
    }
    return;
  }
  let v = 0;
  let b = 0;
  let o = 0;
  let di = 0;
  while (v < verts.length) {
    const count = bones[b++];
    let x = 0;
    let y = 0;
    for (let i = 0; i < count; i++) {
      const index = bones[b++];
      const weight = verts[v + 2];
      const bone = skeleton.bones[index];
      // 加权网格的 deform 按 influence 逐对给偏移
      const dx = deform[di] ?? 0;
      const dy = deform[di + 1] ?? 0;
      di += 2;
      const lx = verts[v] + dx;
      const ly = verts[v + 1] + dy;
      x += (lx * bone.a + ly * bone.b + bone.worldX) * weight;
      y += (lx * bone.c + ly * bone.d + bone.worldY) * weight;
      v += 3;
    }
    out[o++] = x;
    out[o++] = -y;
  }
}

/** 附件在世界空间的顶点（stage 坐标，y 向下）。用于内容包围盒与几何输出。 */
export function attachmentWorldPositions(
  att: AttachmentLike, slot: NativeSlot, skeleton: NativeSkeleton, region?: TextureRegion,
): Float32Array {
  const kind = att.__kind ?? 'RegionAttachment';
  if (kind === 'MeshAttachment') {
    const out = new Float32Array(att.worldVerticesLength);
    meshWorld(att, slot, skeleton, out);
    return out;
  }
  const out = new Float32Array(8);
  regionWorld(att, slot.bone, region, out);
  return out;
}

/** 附件级静态数据缓存：UV 与三角形不随动画变化，避免逐帧分配。 */
const uvCache = new WeakMap<object, WeakMap<TextureRegion, Float32Array>>();
const triCache = new WeakMap<object, Uint16Array>();

export function nativeRenderItems(  skeleton: NativeSkeleton, atlas: TextureAtlas, aliases: Map<string, string>,
): RenderItem[] {
  const items: RenderItem[] = [];
  let clipper: Clipper | null = null;
  let clipEnd: string | null = null;
  for (const slot of skeleton.drawOrder) {
    const currentClip = clipper;
    if (clipEnd === slot.data.name) { clipper = null; clipEnd = null; }
    if (!slot.bone.active || slot.data.visible === false) continue;
    const att = slot.getAttachment() as unknown as AttachmentLike | null;
    if (!att) continue;
    const kind = attachmentKind(att);
    if (kind === 'BoundingBoxAttachment' || kind === 'PathAttachment' || kind === 'PointAttachment') continue;
    if (kind === 'ClippingAttachment') {
      const poly = clipPolygon(att, slot.bone, slot.deform);
      if (poly.length >= 6) {
        clipper = new Clipper(poly);
        clipEnd = att.end && att.end !== slot.data.name ? att.end : null;
      }
      continue;
    }
    const sequence = att.sequence;
    const seqIndex = (slot as unknown as { sequenceIndex?: number }).sequenceIndex ?? 0;
    const image = sequence?.regions[seqIndex]?.name
      ?? sequence?.regions[sequence.setupIndex]?.name
      ?? att.region?.name ?? att.path ?? att.name;
    const region = image ? atlas.byName.get(aliases.get(image) ?? image) : undefined;
    if (!region) continue;
    const light = att.color ?? WHITE;
    const alpha = light.a * slot.color.a;
    if (alpha <= 0) continue;
    const mesh = kind === 'MeshAttachment';
    const len = mesh ? att.worldVerticesLength : 8;
    const positions = new Float32Array(len);
    if (mesh) meshWorld(att, slot, skeleton, positions);
    else regionWorld(att, slot.bone, region, positions);
    // UV 与三角形不随时间变化：按附件缓存，避免每帧重建数组造成 GC 抖动
    let byRegion = uvCache.get(att);
    if (!byRegion) {
      byRegion = new WeakMap();
      uvCache.set(att, byRegion);
    }
    let uvs = byRegion.get(region);
    if (!uvs) {
      uvs = new Float32Array(len);
      const source = att.regionUVs.length ? att.regionUVs : att.uvs;
      for (let i = 0; i < len; i += 2) {
        const u = source[i] ?? (i === 2 || i === 4 ? 1 : 0);
        const v = source[i + 1] ?? (i >= 4 ? 1 : 0);
        const [px, py] = mapRegionUv(region, u, v);
        uvs[i] = px;
        uvs[i + 1] = py;
      }
      byRegion.set(region, uvs);
    }
    const base = {
      slot: slot.data.name, region, alpha,
      tint: rgb(slot.color.r * light.r, slot.color.g * light.g, slot.color.b * light.b),
      darkTint: slot.darkColor ? rgb(slot.darkColor.r, slot.darkColor.g, slot.darkColor.b) : undefined,
      blend: BLENDS[slot.data.blendMode] ?? 'normal',
    };
    let triangles: ArrayLike<number> = mesh ? att.triangles : QUAD;
    if (mesh) {
      let cached = triCache.get(att as object);
      if (!cached || cached.length !== triangles.length) {
        cached = Uint16Array.from(triangles);
        triCache.set(att as object, cached);
      }
      triangles = cached;
    }
    const emitMesh = (p: ArrayLike<number>, u: ArrayLike<number>, t: ArrayLike<number>) => {
      items.push({
        kind: 'mesh', ...base,
        positions: p instanceof Float32Array ? p : Float32Array.from(p),
        uvs: u instanceof Float32Array ? u : Float32Array.from(u),
        triangles: t instanceof Uint16Array ? t : Uint16Array.from(t),
      });
    };
    if (currentClip) {
      currentClip.clip(positions, uvs, triangles, emitMesh);
    } else if (mesh) {
      emitMesh(positions, uvs, triangles);
    } else {
      items.push({ kind: 'image', ...base, positions, uvs });
    }
  }
  return items;
}
