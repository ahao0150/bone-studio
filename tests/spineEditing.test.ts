import { describe, expect, it } from 'vitest';
import { addAnimation, cloneAnimation, removeAnimation } from '../src/core/animEdit';
import { boneChannelKeys } from '../src/core/boneChannels';
import { readKeyCurve, setKeyCurve } from '../src/core/curveEdit';
import { effectiveTransform, removeBoneChannelKey, restoreArmature, setBoneTransform, snapshotArmature } from '../src/core/editing';
import { exportSpineAsset } from '../src/core/export/spineAsset';
import { convertLoadedSpine } from '../src/core/import/spineConvert';
import { readNativeSpineRuntime } from '../src/core/import/spineNative/runtime';
import { changeSpineMeshDeform, setSpineMeshVertex, setSpineMeshWeight, spineMeshDeformKeyed } from '../src/core/import/spineMeshEdit';
import { editSpineMeshTopology } from '../src/core/import/spineMeshTopology';
import { deformArray } from '../src/core/import/spineEdit';
import { iterSkins, readSpineJson } from '../src/core/import/spineEditBase';
import { serializeDragonBonesExport } from '../src/core/import/spineSource';
import { copyKeys, deleteKeys, moveKeys, pasteKeys } from '../src/core/keyEdit';
import { Player } from '../src/core/player';
import { parseTextureAtlas } from '../src/core/parse/texture';
import { removeSlot, renameSlot, setSlotColorKeyframe, setSlotDisplayIndex, setSlotDisplayKeyframe, slotColorAt } from '../src/core/slotEdit';
import type { SpineJson } from '../src/core/import/spineCommon';

function fixture(version = '4.2.22') {
  const attachments = {
    region: { width: 20, height: 20 },
    mesh: { type: 'mesh', uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2], vertices: [0, 0, 10, 0, 0, 10] },
    weighted: { type: 'mesh', uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2],
      vertices: [2, 0, 20, 0, 0.5, 1, 10, 0, 0.5, 1, 0, 30, 0, 1, 1, 0, 20, 10, 1] },
  };
  const skin = { body: attachments };
  return {
    skeleton: { spine: version }, bones: [{ name: 'root' }, { name: 'arm', parent: 'root', x: 10 }],
    slots: [{ name: 'body', bone: 'arm', attachment: 'region' }],
    skins: version.startsWith('3.') ? { default: skin } : [{ name: 'default', attachments: skin }],
    animations: { walk: { bones: { arm: { translate: [{ time: 0.5 }, { time: 1.5, x: 10 }] } }, events: [] } },
  };
}

function openSpine(fixtureData = fixture()): Player {
  const raw = fixtureData as SpineJson;
  return new Player(convertLoadedSpine(readNativeSpineRuntime(raw), raw, () => ({ width: 20, height: 20 }), { name: 'test' }).ske);
}

const worldX = (player: Player) => player.skeleton.bones[1].world[4];
const exported = (player: Player) => {
  const asset = exportSpineAsset(player.doc.raw);
  if (asset.extension !== 'json') throw new Error('预期为 Spine JSON 资源');
  return asset.json as unknown as ReturnType<typeof fixture>;
};

describe('Spine JSON 的原生编辑', () => {
  it('自定义皮肤回退到默认附件，空结束槽释放裁剪，重打图集时重新计算 UV', () => {
    const raw = fixture();
    raw.slots.unshift({ name: 'mask', bone: 'root', attachment: 'clip' });
    raw.slots.push({ name: 'clipEnd', bone: 'root', attachment: '' }, { name: 'tail', bone: 'root', attachment: 'tail' });
    if (!Array.isArray(raw.skins)) throw new Error('预期为 Spine 4.x 皮肤');
    Object.assign(raw.skins[0].attachments, {
      mask: { clip: { type: 'clipping', end: 'clipEnd', vertexCount: 4, vertices: [-20, -20, 30, -20, 30, 20, -20, 20] } },
      tail: { tail: { width: 20, height: 20, x: 75, path: 'region' } },
    });
    raw.skins.push({ name: 'custom', attachments: {} as typeof raw.skins[0]['attachments'] });
    const player = openSpine(raw);
    const page = (x: number) => parseTextureAtlas({ imagePath: 'sheet.png', width: 80, height: 20,
      SubTexture: [{ name: 'region', x, y: 0, width: 20, height: 20 }] });
    player.atlases = [page(0)];
    expect(player.setSkin('custom')).toBe(true);
    const tail = () => player.renderItems().find((item) => item.slot === 'tail');
    expect(tail()?.kind).toBe('image');
    expect(Array.from(tail()!.uvs)).toEqual([0, 0, 20, 0, 20, 20, 0, 20]);
    player.atlases[0] = page(30);
    expect(Array.from(tail()!.uvs)).toEqual([30, 0, 50, 0, 50, 20, 30, 20]);
  });

  it.each(['3.8.99', '4.2.22', '4.3.75'])('分割边与删除顶点后重排 hull，同时迁移变形数据（%s）', (version) => {
    const raw = fixture(version);
    raw.slots[0].attachment = 'mesh';
    const key = [{ time: 0.5, offset: 2, vertices: [4, 6] }];
    Object.assign(raw.animations.walk, version.startsWith('3.')
      ? { deform: { default: { body: { mesh: key } } } }
      : { attachments: { default: { body: { mesh: { deform: key } } } } });
    const player = openSpine(raw);
    player.setupPose = true;
    const source = () => readSpineJson(player.skeleton.armature)!;
    const original = snapshotArmature(player)!;
    const attachment = () => iterSkins(source())[0].attachments.body.mesh;
    const frames = () => deformArray(source(), player.skeleton.armature.spineSource!.version, 'walk', 'default', 'body', 'mesh', false)!;
    const added = editSpineMeshTopology(player, 'body', { kind: 'edge', a: 0, b: 1, t: 0.5 });
    expect(added).toMatchObject({ vertices: 4, faces: 2 });
    expect(attachment().hull).toBe(4);
    const vertex = added!.vertex!;
    expect((frames()[0].vertices as number[]).slice(vertex * 2, vertex * 2 + 2)).toEqual([2, 3]);
    expect(editSpineMeshTopology(player, 'body', { kind: 'delete', indices: [vertex] })).toMatchObject({ vertices: 3, faces: 1 });
    expect(attachment().hull).toBe(3);
    expect((frames()[0].vertices as number[]).length).toBe(6);
    const vertexWithKey = (attachment().uvs as number[]).findIndex((v, i) => i % 2 === 0 && v === 1) / 2;
    expect((frames()[0].vertices as number[]).slice(vertexWithKey * 2, vertexWithKey * 2 + 2)).toEqual([4, 6]);
    expect(exportSpineAsset(player.doc.raw).extension).toBe('json');
    const reopened = new Player(JSON.parse(JSON.stringify(player.doc.raw)));
    expect(readSpineJson(reopened.skeleton.armature)).toEqual(source());
    restoreArmature(player, original);
    expect(frames()[0]).toEqual(key[0]);
  });

  it('拖动及分割加权网格时保留每根骨骼的绑定坐标和归一化权重', () => {
    const player = openSpine();
    player.setupPose = true;
    const displays = player.skeleton.skinSlots.get('body')!.display;
    expect(setSlotDisplayIndex(player, 'body', displays.findIndex((entry) => entry.name === 'weighted'))).toBe(true);
    player.applyPose();
    expect(setSpineMeshVertex(player, 'body', 0, 25, -3)).toBe(true);
    const readMesh = () => iterSkins(readSpineJson(player.skeleton.armature)!)[0].attachments.body.weighted;
    expect((readMesh().vertices as number[]).slice(0, 9)).toEqual([2, 0, 25, 3, 0.5, 1, 15, 3, 0.5]);
    const added = editSpineMeshTopology(player, 'body', { kind: 'edge', a: 0, b: 1, t: 0.5 });
    expect(added).toMatchObject({ vertices: 4, faces: 2 });
    const counts: number[] = [], weights: number[][] = [];
    const array = readMesh().vertices as number[];
    for (let i = 0; i < array.length;) {
      const count = array[i++];
      counts.push(count);
      const list = [];
      for (let j = 0; j < count; j++, i += 4) list.push(array[i + 3]);
      weights.push(list);
    }
    expect(counts[added!.vertex!]).toBe(2);
    expect(weights[added!.vertex!]).toEqual([0.75, 0.25]);
  });

  it('插槽改名迁移皮肤和时间轴，删除后保留其他插槽的绘制次序', () => {
    const raw = fixture('3.8.99');
    raw.slots.push({ name: 'middle', bone: 'root', attachment: '' }, { name: 'last', bone: 'root', attachment: '' });
    Object.assign(raw.animations.walk, {
      slots: { body: { attachment: [{ name: 'mesh' }] } },
      deform: { default: { body: { mesh: [{ time: 1, vertices: [1, 2] }] } } },
      draworder: [{ time: 0.5, offsets: [{ slot: 'body', offset: 2 }, { slot: 'last', offset: -2 }] }],
    });
    const player = openSpine(raw);
    const source = () => readSpineJson(player.skeleton.armature)!;
    expect(renameSlot(player, 'body', 'renamed')).toBe(true);
    expect(iterSkins(source())[0].attachments.renamed.mesh.type).toBe('mesh');
    const walk = () => source().animations!.walk;
    expect(walk().slots).toHaveProperty('renamed');
    expect(walk().draworder).toMatchObject([{ offsets: [{ slot: 'renamed' }, { slot: 'last' }] }]);
    expect(removeSlot(player, 'renamed')).toBe(true);
    expect(iterSkins(source())[0].attachments.renamed).toBeUndefined();
    expect(walk().slots).not.toHaveProperty('renamed');
    const preview = readNativeSpineRuntime(source() as SpineJson);
    const timeline = preview.data.animations[0].timelines.find((track) => preview.is(track, 'DrawOrderTimeline'));
    expect(timeline).toMatchObject({ drawOrders: [[1, 0]] });
    expect(exportSpineAsset(player.doc.raw).extension).toBe('json');
  });

  it.each(['3.8.99', '4.2.22', '4.3.75'])('装配、临时姿态、保存重开和撤销使用同一份源数据（%s）', (version) => {
    const player = openSpine(fixture(version));
    const before = snapshotArmature(player)!;
    expect(boneChannelKeys(player, 'arm').translate.map(({ frame }) => frame)).toEqual([12, 36]);
    player.setupPose = true;
    expect(setBoneTransform(player, 'arm', 0, { x: 15, y: -7 })).toBe(true);
    player.applyPose();
    expect(worldX(player)).toBe(15);
    expect(exported(player).bones[1]).toMatchObject({ x: 15, y: 7 });

    player.setupPose = false;
    player.seek(8);
    player.setPoseOverride('arm', { ...effectiveTransform(player, 'arm', 8), x: 28 });
    player.applyPose();
    expect(worldX(player)).toBe(28);
    expect(exported(player).animations.walk.bones.arm.translate).toHaveLength(2);
    expect(setBoneTransform(player, 'arm', 8, effectiveTransform(player, 'arm', 8))).toBe(true);
    player.setPoseOverride('arm', null);
    player.seek(8);
    expect(worldX(player)).toBeCloseTo(28);
    const reopened = new Player(JSON.parse(JSON.stringify(player.doc.raw)));
    reopened.seek(8);
    expect(worldX(reopened)).toBeCloseTo(28);
    restoreArmature(player, before);
    expect(worldX(player)).toBe(10);
    expect(boneChannelKeys(player, 'arm').translate.map(({ frame }) => frame)).toEqual([12, 36]);
  });

  it('保留首键之前的绑定姿态，并按 4.x 通道的绝对贝塞尔控制点求值', () => {
    const raw = fixture();
    Object.assign(raw.animations.walk.bones.arm, {
      translate: [{ time: 0.5, x: 4, curve: [5 / 6, 4, 7 / 6, 4, 5 / 6, 0, 7 / 6, 0] }, { time: 1.5, x: 14 }],
      scalex: [{ time: 0.5, value: 2 }],
    });
    const player = openSpine(raw);
    player.seek(4);
    expect(worldX(player)).toBe(10);
    player.seek(24);
    expect(worldX(player)).toBeCloseTo(15.25, 4);
    expect(effectiveTransform(player, 'arm', 24).scX).toBe(2);
    expect(readKeyCurve(player, 'arm', 12, 'translate')?.points).toHaveLength(4);
    expect(setKeyCurve(player, 'arm', 12, { kind: 'step' }, 'translate')).toBe(true);
    player.applyPose();
    expect(worldX(player)).toBe(14);
    expect(moveKeys(player, [{ bone: 'arm', frame: 36 }], 12)).toBe(1);
    expect(player.duration).toBe(48);
    player.seek(48);
    expect(worldX(player)).toBe(24);
    const clipboard = copyKeys(player, [{ bone: 'arm', frame: 48, channel: 'translate' }]);
    expect(pasteKeys(player, clipboard, 60)).toBe(1);
    expect(player.duration).toBe(60);
    expect(deleteKeys(player, [{ bone: 'arm', frame: 48 }])).toBe(1);
    expect(removeBoneChannelKey(player, 'arm', 'translate', 12)).toBe(true);
    expect(boneChannelKeys(player, 'arm').scale.map(({ frame }) => frame)).toEqual([12]);
  });

  it('写入显示和颜色键，可编辑原生网格顶点与既有权重', () => {
    const player = openSpine();
    const displays = player.skeleton.skinSlots.get('body')!.display;
    const index = (name: string) => displays.findIndex((display) => display.name === name);
    expect(setSlotDisplayKeyframe(player, 'body', 12, index('mesh'))).toBe(true);
    expect(setSlotColorKeyframe(player, 'body', 12, { rM: 25, gM: 50, bM: 75, aM: 100 })).toBe(true);
    player.seek(11);
    expect(player.skeleton.slots[0].displayIndex).toBe(index('region'));
    player.seek(12);
    expect(player.skeleton.slots[0].displayIndex).toBe(index('mesh'));
    expect(slotColorAt(player, 'body', 12)?.rM).toBeCloseTo(25.1, 1);
    expect(setSpineMeshVertex(player, 'body', 0, 2, -3)).toBe(true);
    expect(changeSpineMeshDeform(player, 'body', { vertex: 0, dx: 4, dy: -5 })).toBe(true);
    expect(spineMeshDeformKeyed(player, 'body')).toBe(true);
    expect(player.spineSlotDeform('body').slice(0, 2)).toEqual([4, 5]);
    expect(setSlotDisplayKeyframe(player, 'body', 24, index('weighted'))).toBe(true);
    player.seek(24);
    expect(player.spineSlotDeform('body')).toHaveLength(0);
    expect(setSpineMeshWeight(player, 'body', 0, 'arm', 0.8)).toBe(true);
    const skins = exported(player).skins;
    if (!Array.isArray(skins)) throw new Error('预期为 Spine 4.x 皮肤');
    const skin = skins[0].attachments.body;
    expect(skin.mesh.vertices.slice(0, 2)).toEqual([2, 3]);
    expect(skin.weighted.vertices[4]).toBeCloseTo(0.2);
    expect(skin.weighted.vertices[8]).toBeCloseTo(0.8);
  });

  it('克隆和删除动画，导出 DragonBones 时保留工作文档中的原生数据', () => {
    const player = openSpine();
    expect(cloneAnimation(player, 'walk')).toBe('walk_copy');
    expect(addAnimation(player, 'idle')).toBe('idle');
    expect(removeAnimation(player, 'walk')).toBe(true);
    const before = snapshotArmature(player);
    const db = JSON.parse(serializeDragonBonesExport(player.doc.raw));
    expect(db.armature[0].animation[0].bone[0].name).toBe('arm');
    expect(snapshotArmature(player)).toBe(before);
    expect(Object.keys(exported(player).animations)).toEqual(['walk_copy', 'idle']);
    player.skeleton.armature.slot[0].parent = 'root';
    player.setAnimation('walk_copy');
    expect(setBoneTransform(player, 'arm', 12, { x: 20 })).toBe(true);
    expect(() => exportSpineAsset(player.doc.raw)).toThrow('未同步到 Spine 源数据');
  });
});
