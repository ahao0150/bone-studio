import type { DbArmatureData, DbColorTransform, DbDisplayData } from '../types';
import { apply } from '../runtime/math';
import { inheritFlags, r2 } from './spineCommon';
import { boneMatrix, type RuntimeAttachment, type RuntimeSkeleton, type SpineColor, type SpineRuntime } from './spineRuntimeTypes';
import type { SpineFeature } from './spineSource';

/** Spine 图集区域的原图尺寸和页面位置。 */
export interface RegionInfo {
  x: number; y: number; width: number; height: number;
  frameX: number; frameY: number; frameWidth: number; frameHeight: number;
  rotate?: number; pageWidth: number; pageHeight: number; scale?: number;
}
export type RegionMap = Map<string, RegionInfo>;
export type SpineDimensions = (path: string) => { width: number; height: number } | undefined;

const inheritModes = ['normal', 'onlyTranslation', 'noRotationOrReflection', 'noScale', 'noScaleOrReflection'];
const blendModes = [undefined, 'add', 'multiply', 'screen'];
const flipY = (values: ArrayLike<number>) => Array.from(values, (n, i) => i % 2 ? -n : n);

export function dbSpineColor(c: SpineColor): DbColorTransform {
  return { rM: c.r * 100, gM: c.g * 100, bM: c.b * 100, aM: c.a * 100 };
}

function displayOf(
  runtime: SpineRuntime, skeleton: RuntimeSkeleton, attachment: RuntimeAttachment, name: string,
  dimensions: SpineDimensions, features: Set<SpineFeature>,
): DbDisplayData {
  const a = attachment;
  const image = a.sequence?.regions[a.sequence.setupIndex]?.name ?? a.region?.name ?? a.path ?? name;
  const ref = { name, ...(name !== image ? { path: image } : {}) };
  if (runtime.is(a, 'RegionAttachment')) {
    const size = dimensions(image);
    return { ...ref, transform: {
      x: a.x, y: -a.y, skX: -a.rotation, skY: -a.rotation,
      scX: a.scaleX * ((a.width || size?.width || 1) / (size?.width || a.width || 1)),
      scY: a.scaleY * ((a.height || size?.height || 1) / (size?.height || a.height || 1)),
    } };
  }
  if (runtime.is(a, 'BoundingBoxAttachment') && !a.bones) return { name, type: 'boundingBox', path: '', vertices: flipY(a.vertices) };
  if (!runtime.is(a, 'MeshAttachment')) return { name, path: '' };

  const mesh: DbDisplayData = {
    ...ref, type: 'mesh', width: a.width || undefined, height: a.height || undefined,
    triangles: Array.from(a.triangles), uvs: Array.from(a.regionUVs),
    vertices: a.bones ? [] : flipY(a.vertices), edges: [], userEdges: [],
  };
  if (!a.bones) return mesh;
  const used = new Map<number, ReturnType<typeof boneMatrix>>();
  const weights: number[] = [];
  let b = 0, v = 0;
  for (let i = 0; i < a.worldVerticesLength; i += 2) {
    const influences = a.bones[b++];
    weights.push(influences);
    let x = 0, y = 0;
    const points: Array<[number, number]> = [];
    for (let j = 0; j < influences; j++) {
      const index = a.bones[b++];
      const weight = a.vertices[v + 2];
      const matrix = used.get(index) ?? boneMatrix(skeleton.bones[index]);
      used.set(index, matrix);
      const point = apply(matrix, a.vertices[v], -a.vertices[v + 1]);
      points.push(point);
      x += point[0] * weight;
      y += point[1] * weight;
      weights.push(index, weight);
      v += 3;
    }
    if (points.some((p) => Math.hypot(p[0] - x, p[1] - y) > 0.05)) features.add('weightedBind');
    mesh.vertices!.push(x, y);
  }
  mesh.weights = weights;
  mesh.slotPose = [1, 0, 0, 1, 0, 0];
  mesh.bonePose = [...used].flatMap(([index, matrix]) => [index, ...matrix]);
  return mesh;
}

export interface SpineLayout {
  names: Array<Map<string, number>>;
  references: Map<RuntimeAttachment, Array<{ skin: string; slot: string; name: string }>>;
}

export function convertBindPose(
  runtime: SpineRuntime, skeleton: RuntimeSkeleton, dimensions: SpineDimensions, features: Set<SpineFeature>,
): { armature: Pick<DbArmatureData, 'bone' | 'slot' | 'skin'>; layout: SpineLayout } {
  const { data } = runtime;
  const skins = data.defaultSkin ? [data.defaultSkin, ...data.skins.filter((s) => s !== data.defaultSkin)] : data.skins;
  const names = data.slots.map(() => new Map<string, number>());
  const references: SpineLayout['references'] = new Map();
  const skinEntries = skins.map((skin) => {
    const slots = data.slots.map(() => new Map<string, RuntimeAttachment>());
    for (const entry of skin.getAttachments()) {
      const { slotIndex, attachment } = entry;
      const name = entry.placeholder ?? entry.name ?? attachment.name;
      const map = names[slotIndex];
      if (!map.has(name)) map.set(name, map.size);
      slots[slotIndex].set(name, attachment);
    }
    return slots;
  });
  const fallback = data.defaultSkin ? skinEntries[0] : undefined;
  const armature: Pick<DbArmatureData, 'bone' | 'slot' | 'skin'> = {
    bone: data.bones.map((b) => {
      const p = b.setupPose ?? b;
      return {
        name: b.name, parent: b.parent?.name, length: b.length,
        ...inheritFlags(inheritModes[p.inherit ?? b.transformMode ?? 0]),
        transform: { x: p.x, y: -p.y, skX: r2(-p.rotation - p.shearY), skY: r2(-p.rotation - p.shearX), scX: p.scaleX, scY: p.scaleY },
      };
    }),
    slot: data.slots.map((s) => ({
      name: s.name, parent: s.boneData.name, displayIndex: names[s.index].get(s.attachmentName ?? '') ?? -1,
      color: dbSpineColor((s.setupPose ?? s).color), blendMode: blendModes[s.blendMode],
    })),
    skin: skins.map((skin, i) => ({ name: skin.name, slot: data.slots.flatMap((slot, si) => {
      if (!names[si].size) return [];
      const display = [...names[si].keys()].map((name) => {
        const attachment = skinEntries[i][si].get(name) ?? fallback?.[si].get(name);
        if (!attachment) return { name, path: '' };
        const refs = references.get(attachment) ?? [];
        refs.push({ name, skin: skin.name, slot: slot.name });
        references.set(attachment, refs);
        return displayOf(runtime, skeleton, attachment, name, dimensions, features);
      });
      return [{ name: slot.name, display }];
    }) })),
  };
  if (!armature.skin.length) armature.skin.push({ name: 'default', slot: [] });
  return { armature, layout: { names, references } };
}
