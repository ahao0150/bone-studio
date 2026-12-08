import type { Player } from '../player';
import type { DbArmatureData, DbDisplayData } from '../types';
import {
  addMeshVertexInsideTriangle, addMeshVertexOnEdge, constrainMeshEdge, isMeshDisplay, outlineEdges, removeUserEdge,
  deleteMeshVerticesSmart, findUserEdgeIndex,
} from '../meshEdit';
import type { OutlineMeshData } from '../meshOutline';
import { currentSlotDisplay } from '../slotPose';
import { apply, invert, type Mat2D } from '../runtime/math';
import { deformArray } from './spineEdit';
import { iterSkins, mutateSpineJson, readSpineJson, type SpineJsonDoc } from './spineEditBase';

export type SpineMeshOperation =
  | { kind: 'edge'; a: number; b: number; t: number }
  | { kind: 'inside'; x: number; y: number }
  | { kind: 'delete'; indices: number[] }
  | { kind: 'connect'; a: number; b: number }
  | { kind: 'rebuild'; mesh: OutlineMeshData };

interface Influence { bone: number; x: number; y: number; weight: number; offset: number }
type Blend = Array<[index: number, factor: number]>;
type MeshDisplay = DbDisplayData & { vertices: number[]; uvs: number[]; triangles: number[] };

function spineAttachment(player: Player, doc: SpineJsonDoc, slot: string) {
  const name = currentSlotDisplay(player, slot)?.name;
  if (!name) return null;
  const skins = iterSkins(doc);
  const active = player.skeleton.skinName || 'default';
  const lookup = (skin: string) => skins.find((entry) => entry.name === skin)?.attachments[slot]?.[name];
  const owner = lookup(active) ? active : 'default';
  const attachment = lookup(owner);
  return attachment ? { name, owner, attachment, lookup, skins } : null;
}

export function spineMeshTopologyIssue(player: Player, slot: string): string | null {
  const doc = readSpineJson(player.skeleton.armature);
  const mesh = doc && spineAttachment(player, doc, slot);
  if (!mesh || mesh.attachment.type !== 'mesh') return '请选择可编辑的 Spine JSON 独立网格。';
  if (mesh.skins.some((skin) => Object.values(skin.attachments[slot] ?? {}).some((attachment) =>
    attachment.type === 'linkedmesh' && attachment.parent === mesh.name && (attachment.skin ?? 'default') === mesh.owner))) {
    return '这个网格是关联式网格的来源，当前只能编辑独立拓扑。';
  }
  return null;
}

function readInfluences(raw: number[], count: number, bones: number): Influence[][] | null {
  let cursor = 0, offset = 0;
  const out: Influence[][] = [];
  for (let vertex = 0; vertex < count; vertex++) {
    const length = raw[cursor++];
    if (!Number.isInteger(length) || length < 1 || cursor + length * 4 > raw.length) return null;
    const list: Influence[] = [];
    for (let j = 0; j < length; j++) {
      const [bone, x, y, weight] = raw.slice(cursor, cursor + 4);
      if (!Number.isInteger(bone) || bone < 0 || bone >= bones || ![x, y, weight].every(Number.isFinite) || weight < 0) return null;
      list.push({ bone, x, y, weight, offset });
      offset += 2;
      cursor += 4;
    }
    out.push(list);
  }
  return cursor === raw.length ? out : null;
}

export function shiftSpineWeightedVertex(raw: number[], count: number, player: Player, display: DbDisplayData, index: number, dx: number, dy: number): boolean {
  const vertices = readInfluences(raw, count, player.skeleton.bones.length);
  if (!vertices?.[index]) return false;
  const binds = display.bonePose ?? [];
  let at = 0;
  for (const [i, entries] of vertices.entries()) {
    at++;
    for (const influence of entries) {
      if (i === index) {
        let bind: Mat2D | undefined;
        for (let j = 0; j < binds.length; j += 7) if (binds[j] === influence.bone) bind = binds.slice(j + 1, j + 7) as Mat2D;
        bind ??= player.skeleton.bindWorld[influence.bone];
        if (!bind || Math.abs(bind[0] * bind[3] - bind[1] * bind[2]) < 1e-8) return false;
        const inv = invert(bind);
        raw[at + 1] += inv[0] * dx + inv[2] * dy;
        raw[at + 2] -= inv[1] * dx + inv[3] * dy;
      }
      at += 4;
    }
    if (i === index) break;
  }
  return true;
}

function barycentric(values: number[], [a, b, c]: number[], x: number, y: number): Blend | null {
  const ax = values[a * 2], ay = values[a * 2 + 1];
  const bx = values[b * 2] - ax, by = values[b * 2 + 1] - ay;
  const cx = values[c * 2] - ax, cy = values[c * 2 + 1] - ay;
  const det = bx * cy - by * cx;
  if (Math.abs(det) < 1e-8) return null;
  const v = ((x - ax) * cy - (y - ay) * cx) / det;
  const w = ((y - ay) * bx - (x - ax) * by) / det;
  return [[a, 1 - v - w], [b, v], [c, w]];
}

function mix(values: number[], terms: Blend, axis: number): number {
  return terms.reduce((sum, [index, weight]) => sum + values[index * 2 + axis] * weight, 0);
}

function meshPlan(mesh: MeshDisplay, operation: SpineMeshOperation) {
  const slots = { skin: [{ name: 'default', slot: [{ name: 'mesh', display: [mesh] }] }] } as DbArmatureData;
  const count = mesh.vertices.length / 2;
  const samples: Blend[] = Array.from({ length: count }, (_, index) => [[index, 1]]);
  let vertex: number | null = null;
  if (operation.kind === 'edge') {
    const { a, b, t } = operation;
    if (![a, b].every(Number.isInteger) || !(t > 0.001 && t < 0.999)) return null;
    vertex = addMeshVertexOnEdge(slots, 'mesh', a, b, t);
    if (vertex === null) return null;
    samples.push([[a, 1 - t], [b, t]]);
  } else if (operation.kind === 'inside') {
    const { x, y } = operation;
    const triangles = [...mesh.triangles];
    const vertices = [...mesh.vertices];
    vertex = addMeshVertexInsideTriangle(slots, 'mesh', x, y);
    if (vertex === null) return null;
    const changed = triangles.findIndex((v, i) => v !== mesh.triangles[i]);
    const start = changed - changed % 3;
    const blend = barycentric(vertices, triangles.slice(start, start + 3), x, y);
    if (!blend || blend.some(([, factor]) => factor <= 0.001)) return null;
    samples.push(blend);
  } else if (operation.kind === 'delete') {
    if (!deleteMeshVerticesSmart(slots, 'mesh', operation.indices)) return null;
    const removed = new Set(operation.indices);
    return { samples: samples.filter((_, i) => !removed.has(i)), vertex };
  } else if (operation.kind === 'connect') {
    const { a, b } = operation;
    const existing = findUserEdgeIndex(mesh, a, b);
    if (!(existing < 0 ? constrainMeshEdge(slots, 'mesh', a, b) : removeUserEdge(slots, 'mesh', a, b))) return null;
  }
  return { samples, vertex };
}

/** Spine 将整条外轮廓放在顶点数组开头，内部点随后。孔洞保留其三角形及边。 */
function orderedHull(mesh: MeshDisplay) {
  const count = mesh.vertices.length / 2;
  if (count < 3 || count > 65535 || !mesh.triangles.length || mesh.triangles.length % 3 ||
      mesh.triangles.some((i) => !Number.isInteger(i) || i < 0 || i >= count)) return null;
  const graph = new Map<number, number[]>();
  const edges = outlineEdges(mesh);
  for (const [a, b] of edges) {
    graph.set(a, [...(graph.get(a) ?? []), b]);
    graph.set(b, [...(graph.get(b) ?? []), a]);
  }
  if ([...graph.values()].some((entry) => entry.length !== 2)) return null;
  const visited = new Set<number>();
  let hull: number[] = [], largest = 0;
  for (const first of graph.keys()) {
    if (visited.has(first)) continue;
    const loop: number[] = [];
    let current = first, last = -1;
    do {
      loop.push(current);
      visited.add(current);
      const next = graph.get(current)!.find((entry) => entry !== last)!;
      last = current;
      current = next;
    } while (!visited.has(current));
    if (current !== first || loop.length < 3) return null;
    const area = loop.reduce((sum, point, i) => {
      const next = loop[(i + 1) % loop.length];
      return sum + mesh.vertices[point * 2] * mesh.vertices[next * 2 + 1] - mesh.vertices[next * 2] * mesh.vertices[point * 2 + 1];
    }, 0);
    if (Math.abs(area) > largest) {
      hull = area < 0 ? [first, ...loop.slice(1).reverse()] : loop;
      largest = Math.abs(area);
    }
  }
  if (!hull.length) return null;
  const added = new Set(hull);
  const order = [...hull, ...Array.from({ length: count }, (_, i) => i).filter((i) => !added.has(i))];
  return { order, hull: hull.length, edges: edges.flat() };
}

interface MixedInfluence extends Influence { deform: Blend }

function mixInfluences(vertices: Influence[][], terms: Blend): MixedInfluence[] {
  if (terms.length === 1) return vertices[terms[0][0]].map((value) => ({ ...value, deform: [[value.offset / 2, 1]] }));
  const grouped = new Map<number, MixedInfluence>();
  for (const [vertex, factor] of terms) for (const influence of vertices[vertex]) {
    const contribution = influence.weight * factor;
    if (contribution <= 0) continue;
    const entry = grouped.get(influence.bone) ?? { bone: influence.bone, x: 0, y: 0, weight: 0, offset: 0, deform: [] };
    entry.x += influence.x * contribution;
    entry.y += influence.y * contribution;
    entry.weight += contribution;
    entry.deform.push([influence.offset / 2, contribution]);
    grouped.set(influence.bone, entry);
  }
  return [...grouped.values()].map((entry) => ({ ...entry, x: entry.x / entry.weight, y: entry.y / entry.weight,
    deform: entry.deform.map(([offset, contribution]) => [offset, contribution / entry.weight]) }));
}

function deformLists(doc: SpineJsonDoc, skin: string, slot: string, name: string) {
  return Object.keys(doc.animations ?? {}).flatMap((anim) => (['3.8', '4.2'] as const).flatMap((version) => {
    const list = deformArray(doc, version, anim, skin, slot, name, false);
    return list ? [list] : [];
  }));
}

function clearDeform(doc: SpineJsonDoc, skin: string, slot: string, name: string): void {
  for (const animation of Object.values(doc.animations ?? {})) {
    const legacy = animation.deform as Record<string, Record<string, Record<string, unknown>>> | undefined;
    const modern = animation.attachments as Record<string, Record<string, Record<string, Record<string, unknown>>>> | undefined;
    const old = legacy?.[skin]?.[slot], current = modern?.[skin]?.[slot]?.[name];
    if (old) delete old[name];
    if (current) delete current.deform;
  }
}

export function spineMeshHasDeform(player: Player, slot: string): boolean {
  const doc = readSpineJson(player.skeleton.armature);
  const mesh = doc && spineAttachment(player, doc, slot);
  return Boolean(doc && mesh && deformLists(doc, mesh.owner, slot, mesh.name).some((list) => list.length));
}

function remapDeform(list: Array<Record<string, unknown>>, count: number, map: Blend[]) {
  for (const key of list) {
    const old = new Array<number>(count * 2).fill(0);
    const offset = Number(key.offset ?? 0);
    if (Array.isArray(key.vertices)) {
      for (let i = 0; i < key.vertices.length && offset + i < old.length; i++) old[offset + i] = Number(key.vertices[i]);
    }
    key.vertices = map.flatMap((blend) => [mix(old, blend, 0), mix(old, blend, 1)]);
    delete key.offset;
  }
}

function affineTerms(from: number[], triangles: number[], x: number, y: number): Blend | null {
  for (let i = 0; i < triangles.length; i += 3) {
    const terms = barycentric(from, triangles.slice(i, i + 3), x, y);
    if (terms) return terms;
  }
  return null;
}

function rebuildGeometry(player: Player, slot: string, display: MeshDisplay, build: OutlineMeshData): boolean {
  const parent = player.skeleton.slots.find((item) => item.name === slot)?.parentBone ?? -1;
  const parentWorld = player.skeleton.bones[parent]?.world;
  const local = display.weights?.length && parentWorld ? invert(parentWorld) : null;
  const rendered = local ? player.renderItems().find((item) => item.slot === slot && item.kind === 'mesh') : undefined;
  const reference = rendered?.positions.length === display.vertices.length ? [...rendered.positions] : display.vertices;
  const vertices = [];
  for (let i = 0; i < build.uvs.length; i += 2) {
    const terms = affineTerms(display.uvs, display.triangles, build.uvs[i], build.uvs[i + 1]);
    if (!terms) return false;
    const x = mix(reference, terms, 0), y = mix(reference, terms, 1);
    vertices.push(...(local ? apply(local, x, y) : [x, y]));
  }
  display.vertices = vertices;
  display.uvs = build.uvs.slice();
  display.triangles = build.triangles.slice();
  display.userEdges = [];
  delete display.weights;
  delete display.bonePose;
  delete display.slotPose;
  delete display.weightBones;
  return true;
}

export function spineMeshOutlineUv(player: Player, slot: string, x: number, y: number): [number, number] | null {
  const display = currentSlotDisplay(player, slot);
  if (!display?.vertices || !display.uvs || !display.triangles) return null;
  const parent = player.skeleton.slots.find((item) => item.name === slot)?.parentBone ?? -1;
  const world = player.skeleton.bones[parent]?.world;
  const point = !display.weights?.length && world ? apply(invert(world), x, y) : [x, y];
  const rendered = display.weights?.length ? player.renderItems().find((item) => item.slot === slot && item.kind === 'mesh') : undefined;
  const reference = rendered?.positions.length === display.vertices.length ? [...rendered.positions] : display.vertices;
  const terms = affineTerms(reference, display.triangles, point[0], point[1]);
  return terms ? [mix(display.uvs, terms, 0), mix(display.uvs, terms, 1)] : null;
}

export function editSpineMeshTopology(player: Player, slot: string, operation: SpineMeshOperation): { vertex: number | null; vertices: number; faces: number } | null {
  if (spineMeshTopologyIssue(player, slot)) return null;
  const armature = player.skeleton.armature;
  const display = currentSlotDisplay(player, slot);
  if (!isMeshDisplay(display) || !display?.vertices || !display.uvs || !display.triangles) return null;
  if (display.vertices.length !== display.uvs.length) return null;
  const edited: MeshDisplay = structuredClone(display as MeshDisplay);
  const originalCount = edited.vertices.length / 2;
  let projectionSkins: DbArmatureData['skin'] = [];
  let selected: number | null = null;
  const changed = mutateSpineJson(armature, (doc) => {
    const info = spineAttachment(player, doc, slot);
    if (!info) return false;
    const raw = info.attachment;
    if (!Array.isArray(raw.vertices) || !Array.isArray(raw.uvs) || raw.uvs.length !== originalCount * 2) return false;
    const weight = raw.vertices.length !== raw.uvs.length;
    const weights = weight ? readInfluences(raw.vertices, originalCount, armature.bone.length) : null;
    if (weight && !weights) return false;
    const frameLists = deformLists(doc, info.owner, slot, info.name);
    const boundary = new Set(outlineEdges(edited).map(([a, b]) => `${a}:${b}`));
    edited.userEdges = [];
    const edges = Array.isArray(raw.edges) ? raw.edges : [];
    for (let i = 0; i + 1 < edges.length; i += 2) {
      const [a, b] = [edges[i] / 2, edges[i + 1] / 2].sort((a, b) => a - b);
      if ([a, b].every((v) => Number.isInteger(v) && v >= 0 && v < originalCount) && !boundary.has(`${a}:${b}`)) edited.userEdges.push(a, b);
    }
    const packed = operation.kind === 'rebuild' ? null : meshPlan(edited, operation);
    if (operation.kind === 'rebuild') {
      if (!rebuildGeometry(player, slot, edited, operation.mesh)) return false;
      clearDeform(doc, info.owner, slot, info.name);
    } else if (!packed) return false;
    const boundaryOrder = orderedHull(edited);
    if (!boundaryOrder) return false;
    const { order, hull } = boundaryOrder;
    const remap = new Map(order.map((value, i) => [value, i]));
    const pairs = (values: number[]) => order.flatMap((index) => values.slice(index * 2, index * 2 + 2));
    edited.vertices = pairs(edited.vertices);
    edited.uvs = pairs(edited.uvs);
    edited.triangles = edited.triangles.map((i) => remap.get(i)!);
    edited.edges = boundaryOrder.edges.map((i) => remap.get(i)!);
    edited.userEdges = (edited.userEdges ?? []).map((i) => remap.get(i)!);
    if (packed && packed.vertex !== null) selected = remap.get(packed.vertex) ?? null;
    const recipes = packed ? order.map((i) => packed.samples[i]) : [];
    if (weights && packed) {
      const mixed = recipes.map((recipe) => mixInfluences(weights, recipe));
      raw.vertices = mixed.flatMap((entries) => [entries.length, ...entries.flatMap((entry) => [entry.bone, entry.x, entry.y, entry.weight])]);
      edited.weights = mixed.flatMap((entries) => [entries.length, ...entries.flatMap((entry) => [entry.bone, entry.weight])]);
      const offsets = mixed.flatMap((entries) => entries.map((entry) => entry.deform));
      const influenceCount = weights.reduce((n, entries) => n + entries.length, 0);
      for (const list of frameLists) remapDeform(list, influenceCount, offsets);
    } else {
      raw.vertices = edited.vertices.map((v, i) => i % 2 ? -v : v);
      if (packed) for (const list of frameLists) remapDeform(list, originalCount, recipes);
    }
    raw.uvs = edited.uvs;
    raw.triangles = edited.triangles;
    raw.hull = hull;
    raw.edges = [...edited.edges, ...edited.userEdges].map((i) => i * 2);
    projectionSkins = armature.skin.filter((skin) => (info.lookup(skin.name || 'default') ?? info.lookup('default')) === raw);
    return true;
  }, () => {
    for (const skin of projectionSkins) {
      const displays = skin.slot.find((entry) => entry.name === slot)?.display;
      const index = displays?.findIndex((entry) => entry.name === display.name) ?? -1;
      if (displays && index >= 0) displays[index] = { ...displays[index], ...structuredClone(edited), weights: edited.weights,
        bonePose: edited.bonePose, slotPose: edited.slotPose, weightBones: edited.weightBones };
    }
  });
  if (!changed) return null;
  player.rebuildSkeleton();
  return { vertex: selected, vertices: edited.vertices.length / 2, faces: edited.triangles.length / 3 };
}
