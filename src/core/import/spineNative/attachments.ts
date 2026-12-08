/**
 * Spine 附件解析：region / mesh / linkedmesh / boundingbox / clipping / path / point。
 *
 * 产出与官方 RuntimeAttachment 同构的对象（含 `__kind` 供自研 `is()` 使用），
 * 顶点与权重布局对齐官方格式，供 spineBind / spinePreviewGeometry 直接读取。
 */
import type { RuntimeAttachment, RuntimeSlotPose, SpineColor } from '../spineRuntimeTypes';
import { num, pairs, parseColor, str, type Raw } from './util';

type AttachmentKind =
  | 'RegionAttachment' | 'MeshAttachment' | 'BoundingBoxAttachment'
  | 'ClippingAttachment' | 'PathAttachment' | 'PointAttachment';

export interface AttachmentContext {
  boneIndex(name: string): number;
  /** 所有附件按名索引，用于 linkedmesh 的 parent 查找。 */
  lookup(skin: string | undefined, slot: string, name: string): RuntimeAttachment | null;
}

const noOffsets = (): ArrayLike<number> => [];

function baseAttachment(name: string, path: string, kind: AttachmentKind): RuntimeAttachment {
  return {
    name, path, type: 0,
    x: 0, y: 0, width: 0, height: 0, rotation: 0, scaleX: 1, scaleY: 1,
    vertices: [], bones: null, worldVerticesLength: 0,
    regionUVs: [], uvs: [], triangles: [], hullLength: 0,
    getOffsets: noOffsets,
    computeWorldVertices: () => {},
    // 自研类型标记；官方对象上不存在
    __kind: kind,
  } as unknown as RuntimeAttachment;
}

export function attachmentKind(value: unknown): AttachmentKind {
  return (value as { __kind?: AttachmentKind }).__kind ?? 'RegionAttachment';
}

function readSequence(raw: Raw): RuntimeAttachment['sequence'] | undefined {
  const seq = raw.sequence;
  if (!seq) return undefined;
  const count = Math.max(1, num(seq.count, 1));
  const start = num(seq.start, 0);
  const regions = Array.from({ length: count }, (_, i) => {
    // 4.x: sequence 区域名由 path 派生成 `path + index`；官方由 atlas 解析
    return { name: `${str(raw.path) || str(raw.name)}${start + i}` };
  });
  return {
    regions,
    setupIndex: num(seq.setup, 0),
    count,
    hasPathSuffix: () => typeof seq.start === 'number' || typeof seq.count === 'number',
    resolveIndex: () => 0,
    getUVs: (index: number) => (index === 0 ? (raw.uvs as number[] | undefined) ?? [] : []),
  };
}

function parseRegion(raw: Raw, name: string): RuntimeAttachment {
  const att = baseAttachment(name, str(raw.path) || name, 'RegionAttachment');
  att.x = num(raw.x); att.y = num(raw.y);
  att.rotation = num(raw.rotation);
  att.width = num(raw.width); att.height = num(raw.height);
  att.scaleX = num(raw.scaleX, 1); att.scaleY = num(raw.scaleY, 1);
  att.color = parseColor(raw.color) as SpineColor;
  att.region = { name: str(raw.path) || name };
  att.sequence = readSequence({ ...raw, name });
  att.worldVerticesLength = 8;
  att.regionUVs = [0, 0, 1, 0, 1, 1, 0, 1];
  return att;
}

/** 顶点：[influences, boneIndex, x, y, weight, ...]（加权）或扁平坐标（非加权）。 */
function readWeightedVertices(input: number[]): { vertices: number[]; bones: number[]; worldVerticesLength: number } {
  const vertices: number[] = [];
  const bones: number[] = [];
  let i = 0;
  let points = 0;
  while (i < input.length) {
    const influences = input[i++];
    bones.push(influences);
    for (let j = 0; j < influences && i + 3 < input.length + 1; j++) {
      bones.push(input[i++]);
      vertices.push(num(input[i++]), num(input[i++]), num(input[i++]));
    }
    points++;
  }
  return { vertices, bones, worldVerticesLength: points * 2 };
}

function parseMesh(raw: Raw, name: string, ctx: AttachmentContext, linked: boolean, slot: string, skin?: string): RuntimeAttachment {
  const att = baseAttachment(name, str(raw.path) || name, 'MeshAttachment');
  att.x = num(raw.x); att.y = num(raw.y);
  att.rotation = num(raw.rotation);
  att.width = num(raw.width); att.height = num(raw.height);
  att.scaleX = num(raw.scaleX, 1); att.scaleY = num(raw.scaleY, 1);
  att.color = parseColor(raw.color) as SpineColor;
  att.uvs = Array.isArray(raw.uvs) ? raw.uvs.map((v: unknown) => num(v)) : [];
  att.regionUVs = att.uvs;
  att.triangles = Array.isArray(raw.triangles) ? raw.triangles.map((v: unknown) => num(v)) : [];
  const hull = num(raw.hull, 0);
  const rawVerts = Array.isArray(raw.vertices) ? raw.vertices.map((v: unknown) => num(v)) : [];

  if (linked) {
    att.vertices = rawVerts;
    att.worldVerticesLength = rawVerts.length;
    att.hullLength = hull > 0 ? hull : rawVerts.length / 2;
    (att as unknown as { deformLength: number }).deformLength = rawVerts.length;
    const parent = ctx.lookup(str(raw.skin) || skin, slot, str(raw.parent) || '');
    if (parent) {
      att.getParentMesh = () => parent;
      att.getSourceMesh = () => raw.deform === false || raw.timelines === false ? null : parent;
      const p = parent as unknown as { uvs: number[]; triangles: number[] };
      if (!att.uvs.length) att.uvs = p.uvs ?? [];
      if (!att.regionUVs.length) att.regionUVs = att.uvs;
      if (!att.triangles.length) att.triangles = p.triangles ?? [];
    }
    att.sequence = readSequence({ ...raw, name });
    return att;
  }

  // 加权网格的顶点数组长度与 UV 数不同（多出影响数与权重）
  const weighted = att.uvs.length > 0 && rawVerts.length > 0 && rawVerts.length !== att.uvs.length;
  if (weighted) {
    const parsed = readWeightedVertices(rawVerts);
    att.vertices = parsed.vertices;
    att.bones = parsed.bones;
    att.worldVerticesLength = parsed.worldVerticesLength;
    att.hullLength = hull > 0 ? hull : 0;
    // 加权网格的 deform 帧按「每个 influence 两个偏移」计长
    (att as unknown as { deformLength: number }).deformLength = parsed.vertices.length / 3 * 2;
  } else {
    att.vertices = rawVerts;
    att.worldVerticesLength = rawVerts.length;
    att.hullLength = hull > 0 ? hull : rawVerts.length / 2;
    (att as unknown as { deformLength: number }).deformLength = rawVerts.length;
  }
  att.sequence = readSequence({ ...raw, name });
  void ctx;
  return att;
}

function parseBoundingBox(raw: Raw, name: string): RuntimeAttachment {
  const att = baseAttachment(name, str(raw.path) || name, 'BoundingBoxAttachment');
  att.vertices = (raw.vertices ?? []).map((v: unknown) => num(v));
  att.worldVerticesLength = att.vertices.length;
  att.hullLength = num(raw.hull, att.vertices.length / 2);
  att.color = parseColor(raw.color) as SpineColor;
  return att;
}

function parseClipping(raw: Raw, name: string): RuntimeAttachment {
  const att = baseAttachment(name, str(raw.path) || name, 'ClippingAttachment');
  att.vertices = (raw.vertices ?? []).map((v: unknown) => num(v));
  att.worldVerticesLength = att.vertices.length;
  att.hullLength = att.vertices.length / 2;
  (att as unknown as { end: string }).end = str(raw.end);
  att.color = parseColor(raw.color) as SpineColor;
  return att;
}

function parsePath(raw: Raw, name: string): RuntimeAttachment {
  const att = baseAttachment(name, str(raw.path) || name, 'PathAttachment');
  att.vertices = (raw.vertices ?? []).map((v: unknown) => num(v));
  att.worldVerticesLength = att.vertices.length;
  att.hullLength = att.vertices.length / 2;
  const extra = att as unknown as { closed: boolean; constantSpeed: boolean; lengths: number[] };
  extra.closed = Boolean(raw.closed);
  extra.constantSpeed = Boolean(raw.constantSpeed);
  extra.lengths = (raw.lengths ?? []).map((v: unknown) => num(v));
  return att;
}

function parsePoint(raw: Raw, name: string): RuntimeAttachment {
  const att = baseAttachment(name, str(raw.path) || name, 'PointAttachment');
  att.x = num(raw.x); att.y = num(raw.y); att.rotation = num(raw.rotation);
  return att;
}

export function parseAttachment(raw: Raw, name: string, ctx: AttachmentContext, slot: string, skin?: string): RuntimeAttachment {
  switch (str(raw.type) || 'region') {
    case 'region': return parseRegion(raw, name);
    case 'mesh': return parseMesh(raw, name, ctx, false, slot, skin);
    case 'linkedmesh': return parseMesh(raw, name, ctx, true, slot, skin);
    case 'boundingbox': return parseBoundingBox(raw, name);
    case 'clipping': return parseClipping(raw, name);
    case 'path': return parsePath(raw, name);
    case 'point': return parsePoint(raw, name);
    default: return parseRegion(raw, name);
  }
}

/** 非加权网格的摆动偏移：官方 `getOffsets` 在无变形时返回空。 */
export function attachmentOffsets(pose: RuntimeSlotPose | undefined): ArrayLike<number> {
  return pose?.deform?.length ? pose.deform : [];
}

export { pairs };
