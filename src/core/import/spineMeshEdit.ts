import type { Player } from '../player';
import { setMeshDisplayVertex } from '../meshEdit';
import { currentSlotDisplay } from '../slotPose';
import { changeSpineAttachment } from './spineSlotEdit';
import { deformArray } from './spineEdit';
import { iterSkins, mutateSpineJson, readSpineJson, type SpineJsonDoc } from './spineEditBase';
import { spineKeyTime } from './spineBoneTracks';
import { shiftSpineWeightedVertex } from './spineMeshTopology';

export function setSpineMeshVertex(player: Player, slot: string, vertex: number, x: number, y: number, uvLinked = false): boolean {
  const display = currentSlotDisplay(player, slot);
  if (!display?.vertices || !Number.isInteger(vertex) || vertex < 0 || !Number.isFinite(x) || !Number.isFinite(y)) return false;
  const at = vertex * 2;
  const transformed = { ...display, vertices: [...display.vertices], uvs: display.uvs?.slice() };
  return changeSpineAttachment(player, slot, display, (attachment) => {
    const { vertices, uvs, type } = attachment;
    if (type !== 'mesh' || !Array.isArray(vertices) || !Array.isArray(uvs) || at + 1 >= uvs.length) return false;
    if (!setMeshDisplayVertex(transformed, vertex, x, y, { uvLinked })) return false;
    if (vertices.length === uvs.length) {
      vertices[at] = transformed.vertices[at];
      vertices[at + 1] = -transformed.vertices[at + 1];
    } else if (!shiftSpineWeightedVertex(vertices, uvs.length / 2, player, display, vertex,
      transformed.vertices[at] - display.vertices![at], transformed.vertices[at + 1] - display.vertices![at + 1])) return false;
    if (uvLinked && transformed.uvs) attachment.uvs = transformed.uvs;
    return true;
  }, () => {
    display.vertices = transformed.vertices;
    display.uvs = transformed.uvs;
  });
}

export function setSpineMeshWeight(player: Player, slot: string, vertex: number, bone: string, weight: number): boolean {
  const armature = player.skeleton.armature;
  const display = currentSlotDisplay(player, slot);
  const boneIndex = armature.bone.findIndex((entry) => entry.name === bone);
  if (!display?.weights || boneIndex < 0 || !Number.isInteger(vertex) || vertex < 0 || !Number.isFinite(weight)) return false;
  const projection: number[] = [];
  return changeSpineAttachment(player, slot, display, (attachment) => {
    const { vertices, uvs, type } = attachment;
    if (type !== 'mesh' || !Array.isArray(vertices) || !Array.isArray(uvs) || vertices.length === uvs.length || vertex >= uvs.length / 2) return false;
    let offset = 0;
    for (let i = 0; i < uvs.length / 2; i++) {
      const count = Number(vertices[offset++]);
      if (!Number.isInteger(count) || count < 1 || offset + count * 4 > vertices.length) return false;
      const positions = Array.from({ length: count }, (_, index) => offset + index * 4);
      if (i === vertex) {
        const chosen = positions.find((at) => vertices[at] === boneIndex);
        if (chosen === undefined) return false;
        const remaining = positions.filter((at) => at !== chosen);
        const next = remaining.length ? Math.max(0, Math.min(1, weight)) : 1;
        const total = remaining.reduce((sum, at) => sum + Number(vertices[at + 3]), 0);
        for (const at of remaining) vertices[at + 3] = (1 - next) * (total ? Number(vertices[at + 3]) / total : 1 / remaining.length);
        vertices[chosen + 3] = next;
      }
      projection.push(count, ...positions.flatMap((at) => [Number(vertices[at]), Number(vertices[at + 3])]));
      offset += count * 4;
    }
    return offset === vertices.length;
  }, () => { display.weights = projection; });
}

function findDeformMesh(player: Player, doc: SpineJsonDoc, slot: string) {
  const name = currentSlotDisplay(player, slot)?.name;
  if (!name) return null;
  const activeSkin = player.skeleton.skinName || 'default';
  const skins = iterSkins(doc);
  const owns = (skin: string) => skins.find((entry) => entry.name === skin)?.attachments[slot]?.[name];
  const skin = owns(activeSkin) ? activeSkin : 'default';
  const attachment = owns(skin);
  const vertices = attachment?.vertices, uvs = attachment?.uvs;
  return attachment?.type === 'mesh' && Array.isArray(vertices) && Array.isArray(uvs) && vertices.length === uvs.length
    ? { name, skin, count: vertices.length } : null;
}

export function spineMeshDeformKeyed(player: Player, slot: string): boolean {
  const armature = player.skeleton.armature;
  const doc = readSpineJson(armature);
  const mesh = doc && findDeformMesh(player, doc, slot);
  if (!doc || !mesh || !player.animation || !armature.spineSource) return false;
  return Boolean(deformArray(doc, armature.spineSource.version, player.animation.name, mesh.skin, slot, mesh.name, false)
    ?.some((key) => Math.abs(spineKeyTime(key) * player.frameRate - player.position) < 0.001));
}

export function changeSpineMeshDeform(player: Player, slot: string, move: { vertex: number; dx: number; dy: number } | null): boolean {
  const animation = player.animation?.name;
  if (!animation || player.setupPose) return false;
  const current = player.spineSlotDeform(slot);
  const frame = player.position;
  return mutateSpineJson(player.skeleton.armature, (doc, version) => {
    const mesh = findDeformMesh(player, doc, slot);
    if (!mesh) return false;
    const keys = deformArray(doc, version, animation, mesh.skin, slot, mesh.name, Boolean(move));
    if (!keys) return false;
    const index = keys.findIndex((key) => Math.abs(spineKeyTime(key) * player.frameRate - frame) < 0.001);
    if (!move) {
      if (index < 0) return false;
      keys.splice(index, 1);
    } else {
      const at = move.vertex * 2;
      if (!Number.isInteger(move.vertex) || at < 0 || at + 1 >= mesh.count || !Number.isFinite(move.dx) || !Number.isFinite(move.dy)) return false;
      const vertices = Array.from({ length: mesh.count }, (_, i) => current[i] ?? 0);
      vertices[at] += move.dx;
      vertices[at + 1] -= move.dy;
      if (index >= 0) {
        keys[index].vertices = vertices;
        delete keys[index].offset;
      } else {
        keys.push({ time: frame / player.frameRate, vertices });
        keys.sort((a, b) => spineKeyTime(a) - spineKeyTime(b));
      }
    }
    return true;
  });
}
