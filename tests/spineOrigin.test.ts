/**
 * 骨架原点（Spine 的 skeleton.x / skeleton.y）在导入、导出、重导之间保持一致。
 */
import { describe, expect, it } from 'vitest';
import { readNativeSpineRuntime } from '../src/core/import/spineNative/runtime';
import { convertLoadedSpine } from '../src/core/import/spineConvert';
import { exportSpineAsset } from '../src/core/export/spineAsset';
import type { DbTextureAtlasData } from '../src/core/types';

const texture: DbTextureAtlasData = {
  imagePath: 'sheet.png', width: 20, height: 20,
  SubTexture: [{ name: 'body', x: 0, y: 0, width: 20, height: 20 }],
};

const input = {
  skeleton: { spine: '4.2', x: -100, y: -50, width: 200, height: 100 },
  bones: [{ name: 'root', x: 10, y: 20 }],
  slots: [{ name: 'body', bone: 'root', attachment: 'body' }],
  skins: [{ name: 'default', attachments: { body: { body: { width: 20, height: 20 } } } }],
  animations: {},
};

function rootWorld(json: unknown) {
  const runtime = readNativeSpineRuntime(json as never);
  const sk = runtime.create();
  runtime.apply(sk, null, 0, -1);
  return { x: sk.bones[0].worldX, y: sk.bones[0].worldY };
}

describe('骨架原点', () => {
  it('导入时记录源原点，并作用到 root 骨骼', () => {
    const doc = convertLoadedSpine(readNativeSpineRuntime(input as never), input as never, () => ({ width: 20, height: 20 }), { name: 'origin' }).ske;
    expect(doc.armature[0].spineSource?.originX).toBe(-100);
    expect(doc.armature[0].spineSource?.originY).toBe(-50);
    const world = rootWorld(input);
    expect(world.x).toBeCloseTo(-90, 3);
    expect(world.y).toBeCloseTo(-30, 3);
  });

  it('导出回写源原点，重导后 root 位置不变', () => {
    const doc = convertLoadedSpine(readNativeSpineRuntime(input as never), input as never, () => ({ width: 20, height: 20 }), { name: 'origin' }).ske;
    const exported = exportSpineAsset(doc, { version: '4.3', texture });
    if (exported.extension !== 'json') throw new Error('预期导出 JSON');
    const skeleton = (exported.json as { skeleton: { x: number; y: number } }).skeleton;
    expect(skeleton.x).toBe(-100);
    expect(skeleton.y).toBe(-50);
    const reimported = rootWorld(exported.json);
    expect(reimported.x).toBeCloseTo(-90, 3);
    expect(reimported.y).toBeCloseTo(-30, 3);
  });

  it('纯 DB 工程导出时原点为 0', () => {
    const dbDoc = {
      frameRate: 24, name: 'db', version: '5.5', compatibleVersion: '5.5',
      armature: [{
        type: 'Armature', name: 'armature', frameRate: 24,
        aabb: { x: -10, y: -10, width: 20, height: 20 },
        bone: [{ name: 'root', transform: { x: 0, y: 0 } }],
        slot: [], skin: [{ name: 'default', slot: [] }], animation: [], ik: [],
      }],
    };
    const exported = exportSpineAsset(dbDoc, { version: '4.3' });
    if (exported.extension !== 'json') throw new Error('预期导出 JSON');
    const skeleton = (exported.json as { skeleton: { x: number; y: number } }).skeleton;
    expect(skeleton.x).toBe(0);
    expect(skeleton.y).toBe(0);
  });
});
