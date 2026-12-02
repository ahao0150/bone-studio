import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { remapArmatureRegionNames } from '../src/core/armatureEdit';
import { encodeDbbin } from '../src/core/export/dbbin';
import { exportSpineAsset } from '../src/core/export/spineAsset';
import type { SpineJson } from '../src/core/import/spineCommon';
import { convertLoadedSpine } from '../src/core/import/spineConvert';
import { readSpineRuntime } from '../src/core/import/spineRuntime';
import { dragonBonesExportIssues, serializeDragonBonesExport, spineInputVersion, type SpineVersion } from '../src/core/import/spineSource';
import { Player } from '../src/core/player';
import { bindDbprojTextureAtlas, unwrapProjectSkeleton, wrapSkeletonAsProject } from '../src/core/project/dbproj';
import type { DbTextureAtlasData } from '../src/core/types';
import { importSpineDir } from '../src/tools/pipelineImport';
import { nodeSpineModule } from '../src/tools/spineModules';

const versions = ['3.8', '4.2', '4.3'] as const;
const size = { width: 20, height: 20 };
const texture: DbTextureAtlasData = {
  imagePath: 'sheet.png', width: 60, height: 20,
  SubTexture: ['first', 'second', 'third'].map((name, index) => ({ name, x: index * 20, y: 0, ...size })),
};

function fixture(version: SpineVersion) {
  const attachments = { image: { first: { ...size, x: 4, y: 2, path: 'first' }, other: {
    type: 'mesh', path: 'second', uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2],
    vertices: [-10, 10, 10, 10, -10, -10], hull: 3,
  } } };
  const deform = [{ time: 0 }, { time: 1, offset: 2, vertices: [4, 6] }];
  return {
    skeleton: { spine: `${version}.23`, width: 30, height: 25 }, bones: [{ name: 'root' }],
    slots: [{ name: 'image', bone: 'root', attachment: 'first' }],
    skins: version === '3.8' ? { default: attachments } : [{ name: 'default', attachments }],
    animations: { motion: {
      bones: { root: { rotate: [{}, { time: 1, [version === '3.8' ? 'angle' : 'value']: 90 }] } },
      slots: { image: { attachment: [{ time: 0.25, name: 'other' }, { time: 0.75, name: 'other' }] } },
      ...(version === '3.8' ? { deform: { default: { image: { other: deform } } } }
        : { attachments: { default: { image: { other: { deform } } } } }),
    } },
  };
}

function importJson(raw: unknown) {
  const input = raw as SpineJson;
  const runtime = readSpineRuntime(nodeSpineModule(spineInputVersion(input)), input, () => size);
  return convertLoadedSpine(runtime, input, () => size, { name: 'compat' }).ske;
}

describe('Spine 3.8 / 4.2 / 4.3 资源兼容', () => {
  it.each(versions)('%s 的曲线、附件切换、网格变形可播放，并支持龙骨导出', (version) => {
    const input = fixture(version);
    const doc = importJson(input);
    expect(dragonBonesExportIssues(doc)).toEqual([]);
    const player = new Player(doc, texture);
    const image = player.renderItems()[0];
    expect(image.kind).toBe('image');
    expect(image.positions[0]).toBeCloseTo(-6);
    expect(image.positions[1]).toBeCloseTo(-12);
    player.seek(12);
    const mesh = player.renderItems()[0];
    expect(mesh.kind).toBe('mesh');
    expect(mesh.region.name).toBe('second');
    expect(mesh.positions[2]).toBeCloseTo((12 - 13) / Math.sqrt(2), 4);
    expect(mesh.positions[3]).toBeCloseTo((-12 - 13) / Math.sqrt(2), 4);
    expect(JSON.parse(serializeDragonBonesExport(doc)).armature[0].spineSource).toBeUndefined();
    expect(encodeDbbin(doc).byteLength).toBeGreaterThan(100);
    const same = exportSpineAsset(doc, { version, texture });
    expect(same).toMatchObject({ version, original: true, extension: 'json', json: input });
    const foreignVersion = version === '4.3' ? '3.8' : '4.3';
    const exported = exportSpineAsset(doc, { version: foreignVersion, texture });
    if (exported.extension !== 'json') throw new Error('预期生成 Spine JSON');
    const reimported = new Player(importJson(exported.json), texture);
    reimported.seek(12);
    expect(Array.from(reimported.renderItems()[0].positions)).toEqual(Array.from(mesh.positions));
  });

  it('裁剪与双色着色走原生舞台，保存、合并和导出保留源数据', async () => {
    const input = {
      skeleton: { spine: '4.3.13' }, bones: [{ name: 'root' }],
      slots: [{ name: 'mask', bone: 'root', attachment: 'mask' }, { name: 'image', bone: 'root', attachment: 'first', dark: 'ff2244' }],
      skins: [{ name: 'default', attachments: {
        mask: { mask: { type: 'clipping', convex: true, end: 'image', vertexCount: 4, vertices: [-10, -10, 0, -10, 0, 10, -10, 10] } },
        image: { first: size },
      } }, { name: 'alternate', attachments: { image: { first: { ...size, path: 'third' } } } }],
    };
    const doc = importJson(input);
    expect(doc.armature[0].spineSource?.features).toEqual(expect.arrayContaining(['clipping', 'tint']));
    expect(() => encodeDbbin(doc)).toThrow(/请导出 Spine/);
    expect(() => serializeDragonBonesExport(doc)).toThrow(/双色着色/);
    expect(() => exportSpineAsset(doc, { version: '4.2' })).toThrow(/源版本 4.3/);
    remapArmatureRegionNames(doc.armature, new Map([['first', 'second']]));
    const project = wrapSkeletonAsProject({ ...doc });
    const raw = JSON.parse(JSON.stringify(bindDbprojTextureAtlas({ ...project }, 'sheet', texture)));
    const player = new Player(unwrapProjectSkeleton(raw), texture);
    await player.prepareSpinePreview();
    const items = player.renderItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'mesh', darkTint: 0xff2244, region: { name: 'second' } });
    expect(Math.max(...Array.from(items[0].positions).filter((_, i) => i % 2 === 0))).toBeCloseTo(0);
    expect(player.setSkin('alternate')).toBe(true);
    expect(player.renderItems()[0].region.name).toBe('third');
    expect(exportSpineAsset(player.doc.raw, { texture }).atlas).toContain('first\nbounds:20,0,20,20');
    const mixed = { ...doc, armature: [{ ...importJson(fixture('4.2')).armature[0], name: 'normal' }, { ...doc.armature[0], name: 'advanced' }] };
    expect(dragonBonesExportIssues(mixed)[0]).toMatch(/^advanced（/);
    expect(() => serializeDragonBonesExport(mixed)).toThrow(/advanced/);
  });

  it.each(['4.2', '4.3'] as const)('%s 播放图像序列与物理约束，拖回同一帧得到相同姿态', async (version) => {
    const physics = { name: 'spring', bone: 'spring', x: 1, inertia: 1, damping: 0.1, strength: 20 };
    const input = {
      skeleton: { spine: version },
      bones: [{ name: 'root' }, { name: 'spring', parent: 'root', x: 3 }],
      slots: [{ name: 'image', bone: 'spring', attachment: 'image' }],
      skins: [{ name: 'default', attachments: { image: { image: { ...size, path: 'pic', sequence: { count: 2, start: 1, digits: 1, setup: 0 } } } } }],
      ...(version === '4.3' ? { constraints: [{ type: 'physics', ...physics }] } : { physics: [physics] }),
      animations: { motion: {
        bones: { root: { translate: [{}, { time: 1, x: 60 }] } },
        attachments: { default: { image: { image: { sequence: [{ time: 0, mode: 'loop', index: 0, delay: 0.25 }] } } } },
      } },
    };
    const doc = importJson(input);
    expect(doc.armature[0].spineSource?.features).toEqual(expect.arrayContaining(['physics', 'sequence']));
    const atlas = { ...texture, SubTexture: texture.SubTexture.slice(0, 2).map((region, i) => ({ ...region, name: `pic${i + 1}` })) };
    const player = new Player(doc, atlas);
    await player.prepareSpinePreview();
    expect(player.renderItems()[0].region.name).toBe('pic1');
    player.seek(8);
    const item = player.renderItems()[0];
    expect(item.region.name).toBe('pic2');
    expect(Math.abs(player.skeleton.bones[1].world[4] - 23)).toBeGreaterThan(1);
    player.seek(20);
    player.renderItems();
    player.seek(8);
    expect(player.renderItems()[0].positions).toEqual(item.positions);
  });

  it('4.3 滑块驱动另一条动画的骨骼姿态并触发导出限制', async () => {
    const doc = importJson({
      skeleton: { spine: '4.3' }, bones: [{ name: 'root' }],
      slots: [{ name: 'image', bone: 'root', attachment: 'first' }],
      skins: [{ name: 'default', attachments: { image: { first: size } } }],
      constraints: [{ type: 'slider', name: 'driver', animation: 'drive', time: 0.25 }],
      animations: {
        main: { slider: { driver: { time: [{ value: 0 }, { time: 1, value: 1 }] } } },
        drive: { bones: { root: { translate: [{}, { time: 1, x: 40 }] } } },
      },
    });
    expect(dragonBonesExportIssues(doc)).toEqual(['armature（滑块约束）']);
    const player = new Player(doc, texture);
    await player.prepareSpinePreview();
    player.seek(12);
    expect(player.renderItems()[0].positions[0]).toBeCloseTo(10);
  });
});

const fixtures = process.env.BONESTUDIO_SPINE_FIXTURES;
describe('官方 Spine JSON 和二进制样例', () => {
  it.skipIf(!fixtures).each(versions)('%s Spineboy 两种源格式可加载和预览，二进制字节原样导出', async (version) => {
    const dir = join(fixtures!, version);
    expect(existsSync(join(dir, 'spineboy-pro.skel'))).toBe(true);
    for (const file of ['spineboy-pro.json', 'spineboy-pro.skel']) {
      const imported = importSpineDir(dir, `spineboy-${version}`, 24, file);
      const player = new Player(imported.ske, imported.tex);
      await player.prepareSpinePreview();
      player.setAnimation('run');
      const before = player.renderItems();
      expect(before.length).toBeGreaterThan(10);
      expect(before.some((item) => item.kind === 'mesh')).toBe(true);
      expect(before.every((item) => item.positions.every(Number.isFinite))).toBe(true);
      player.seek(player.duration / 2);
      expect(Array.from(player.renderItems()[0].positions)).not.toEqual(Array.from(before[0].positions));
      if (file.endsWith('.skel')) {
        const result = exportSpineAsset(player.doc.raw, { texture: imported.tex });
        if (result.extension !== 'skel') throw new Error('预期导出原始二进制');
        expect(Buffer.from(result.bytes).equals(readFileSync(join(dir, file)))).toBe(true);
      }
    }
  });
});
