/**
 * Track A 单元测试：
 * 1. PKZIP 读取（STORE + DEFLATE + 与 buildZip 往返 + 跳过目录/__MACOSX）
 * 2. classifyJsonFile 识别 bonestudio 工程包
 * 3. mergeSkeletonDoc（rename / replace）与 remapArmatureRegionNames
 * 4. Player.loopOverride（不改写文档 animation.playTimes）
 * 5. Player.multiArmature（仅纯 sheet 工程为 true，多元件骨骼工程返回当前元件动画列表）
 * 6. snapshotArmature / restoreArmature 多元件撤销与旧版单元件快照兼容
 * 7. inspectImportFiles / loadImportPackage（.bonestudio.json / .dbproj / .zip / Spine 3.x skins）
 */
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { buildZip } from '../src/core/export/zip';
import { extractZip, isZipBytes } from '../src/core/parse/zip';
import { classifyJsonFile } from '../src/core/import/spineDetect';
import { normalizeSpineSkins, collectTextureAttachments } from '../src/core/import/spineCommon';
import { parseSkeletonData } from '../src/core/parse/ske';
import { addArmature, mergeSkeletonDoc, remapArmatureRegionNames } from '../src/core/armatureEdit';
import { emptySheetSkeleton, emptySkeleton } from '../src/core/project/newProject';
import { serializeDbproj, wrapSkeletonAsProject } from '../src/core/project/dbproj';
import { Player } from '../src/core/player';
import { restoreArmature, snapshotArmature } from '../src/core/editing';
import { attachRelativePath } from '../src/ui/folderFiles';
import { inspectImportFiles, libraryGroupsFor, loadDbprojLibraryFiles, loadImportPackage, loadLibraryAssets, type ImageCodecs } from '../src/ui/packageImport';
import { EXPORT_DATA_TYPES, exportFileNames } from '../src/ui/exportFormats';
import type { DbArmatureData, DbSkeletonData, DbTextureAtlasData } from '../src/core/types';

/** 构造一个带 method 8 (DEFLATE) 压缩条目的标准 ZIP，用来验证解压路径。 */
function buildDeflateZip(entries: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const compressed = new Uint8Array(deflateRawSync(entry.data));
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 8, true); // DEFLATE
    lv.setUint32(18, compressed.length, true);
    lv.setUint32(22, entry.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    locals.push(local, compressed);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 8, true); // DEFLATE
    cv.setUint32(20, compressed.length, true);
    cv.setUint32(24, entry.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centrals.push(central);
    offset += local.length + compressed.length;
  }

  const centralSize = centrals.reduce((sum, p) => sum + p.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const parts = [...locals, ...centrals, end];
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let cursor = 0;
  for (const p of parts) { out.set(p, cursor); cursor += p.length; }
  return out;
}

describe('PKZIP reader (extractZip / isZipBytes)', () => {
  it('round-trips STORE zip from buildZip and filters directory/__MACOSX entries', async () => {
    const encoder = new TextEncoder();
    const zipBytes = buildZip([
      { name: 'folder/', data: new Uint8Array(0) },
      { name: '__MACOSX/._hero_ske.json', data: encoder.encode('junk') },
      { name: 'hero/hero_ske.json', data: encoder.encode('{"armature":[]}') },
      { name: 'hero/hero_tex.png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]) },
    ]);

    expect(isZipBytes(zipBytes)).toBe(true);
    expect(isZipBytes(new Uint8Array([1, 2, 3]))).toBe(false);

    const extracted = await extractZip(zipBytes);
    expect(extracted.map((e) => e.name)).toEqual(['hero/hero_ske.json', 'hero/hero_tex.png']);
    expect(new TextDecoder().decode(extracted[0].data)).toBe('{"armature":[]}');
    expect(Array.from(extracted[1].data)).toEqual([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  });

  it('decompresses method 8 (DEFLATE) entries', async () => {
    const text = '{"armature":[{"name":"DeflatedHero","bone":[{"name":"root"}]}]}'.repeat(4);
    const zipBytes = buildDeflateZip([{ name: 'hero_ske.json', data: new TextEncoder().encode(text) }]);
    const extracted = await extractZip(zipBytes);
    expect(extracted).toHaveLength(1);
    expect(extracted[0].name).toBe('hero_ske.json');
    expect(new TextDecoder().decode(extracted[0].data)).toBe(text);
  });

  it('rejects invalid zip payloads', async () => {
    await expect(extractZip(new Uint8Array([0, 1, 2, 3, 4]))).rejects.toThrow();
  });
});

describe('classifyJsonFile & Spine 3.x skins compatibility', () => {
  it('recognizes bonestudio project format', () => {
    expect(classifyJsonFile({
      format: 'bone-studio-project',
      formatVersion: 1,
      skeleton: emptySkeleton(),
      textures: [],
      images: {},
    })).toBe('bonestudio');
    expect(classifyJsonFile({ format: 'bone-studio-project' })).toBe('unknown');
    expect(classifyJsonFile(emptySkeleton())).toBe('dragonbones');
    expect(classifyJsonFile({ SubTexture: [] })).toBe('texture');
    expect(classifyJsonFile({ skeleton: {}, bones: [], skins: [] })).toBe('spine');
  });

  it('normalizes Spine 3.x object-shaped skins into array form', () => {
    const skins3x = {
      default: {
        headSlot: { head: { width: 32, height: 32 } },
      },
    };
    const normalized = normalizeSpineSkins(skins3x);
    expect(normalized).toEqual([{ name: 'default', attachments: skins3x.default }]);
    const textures = collectTextureAttachments({ skeleton: {}, bones: [], skins: skins3x });
    expect(textures.map((t) => t.path)).toEqual(['head']);
  });
});

describe('mergeSkeletonDoc & remapArmatureRegionNames', () => {
  it('supports rename (default) and replace conflict policies', () => {
    const doc = parseSkeletonData(emptySkeleton({ name: 'Hero' }));
    const incoming = emptySkeleton({ name: 'Hero' }) as unknown as DbSkeletonData;
    incoming.armature[0].bone.push({ name: 'extra_bone', parent: 'root' });

    const renamed = mergeSkeletonDoc(doc, incoming, { conflictPolicy: 'rename' });
    expect(renamed).toEqual(['Hero_1']);
    expect(doc.armatures.map((a) => a.name)).toEqual(['Hero', 'Hero_1']);
    expect(doc.raw.armature.length).toBe(2);

    const replaced = mergeSkeletonDoc(doc, incoming, { conflictPolicy: 'replace' });
    expect(replaced).toEqual(['Hero']);
    expect(doc.armatures.map((a) => a.name)).toEqual(['Hero', 'Hero_1']);
    expect(doc.armatures[0].bone.some((b) => b.name === 'extra_bone')).toBe(true);
    expect(doc.raw.armature).toBe(doc.armatures);
  });

  it('remaps display.path and display.name (when path is absent) without touching non-image displays', () => {
    const armatures: DbArmatureData[] = [
      {
        name: 'A',
        bone: [{ name: 'root' }],
        slot: [{ name: 's1', parent: 'root' }],
        skin: [{
          name: '',
          slot: [{
            name: 's1',
            display: [
              { name: 'head', path: 'parts/head', type: 'image' },
              { name: 'arm', type: 'image' },
              { name: 'head', type: 'armature' },
              { name: 'head', type: 'boundingBox' },
            ],
          }],
        }],
      },
    ];
    remapArmatureRegionNames(armatures, new Map([['parts/head', 'parts/head_1'], ['arm', 'arm_1'], ['head', 'head_1']]));
    const displays = armatures[0].skin[0].slot[0].display;
    expect(displays[0].path).toBe('parts/head_1');
    expect(displays[0].name).toBe('head'); // path existed, display.name preserved
    expect(displays[1].name).toBe('arm_1'); // no path → display.name updated
    expect(displays[2].name).toBe('head'); // armature display untouched
    expect(displays[3].name).toBe('head'); // boundingBox display untouched
  });
});

describe('Player.loopOverride & Player.multiArmature', () => {
  function makeAnimatedDoc(playTimes: number): DbSkeletonData {
    const doc = emptySkeleton({ name: 'Hero' }) as unknown as DbSkeletonData;
    doc.armature[0].animation = [
      { name: 'run', duration: 10, playTimes, bone: [] },
      { name: 'jump', duration: 8, playTimes: 1, bone: [] },
    ];
    return doc;
  }

  it('loopOverride forces looping or one-shot without mutating authored animation.playTimes', () => {
    const doc = makeAnimatedDoc(1);
    const player = new Player(doc);
    player.setAnimation('run');
    player.setupPose = false;

    // loopOverride = true forces looping even when playTimes === 1
    player.loopOverride = true;
    player.play();
    player.step(1); // 24 frames > duration 10
    expect(player.playing).toBe(true);
    expect(player.position).toBeLessThan(10);
    expect(player.animation?.playTimes).toBe(1);

    // loopOverride = false stops at end even when playTimes === 0
    doc.armature[0].animation![0].playTimes = 0;
    player.loopOverride = false;
    player.seek(0);
    player.play();
    player.step(1);
    expect(player.playing).toBe(false);
    expect(player.position).toBe(10);
    expect(player.animation?.playTimes).toBe(0);
  });

  it('multiArmature is false for multi-armature skeletal projects and true only for multi-armature sheet projects', () => {
    const skelDoc = makeAnimatedDoc(0);
    const second = (emptySkeleton({ name: 'Weapon' }) as unknown as DbSkeletonData).armature[0];
    second.animation = [{ name: 'slash', duration: 6, playTimes: 1, bone: [] }];
    skelDoc.armature.push(second);

    const skelPlayer = new Player(skelDoc);
    expect(skelPlayer.multiArmature).toBe(false);
    expect(skelPlayer.animationNames()).toEqual(['run', 'jump']);
    skelPlayer.setArmature('Weapon');
    expect(skelPlayer.animationNames()).toEqual(['slash']);

    const sheetA = emptySheetSkeleton({ name: 'idle' }) as unknown as DbSkeletonData;
    const sheetB = (emptySheetSkeleton({ name: 'walk' }) as unknown as DbSkeletonData).armature[0];
    sheetA.armature.push(sheetB);
    const sheetPlayer = new Player(sheetA);
    expect(sheetPlayer.multiArmature).toBe(true);
    expect(sheetPlayer.animationNames()).toEqual(['idle', 'walk']);
  });
});

describe('snapshotArmature / restoreArmature multi-armature undo', () => {
  it('restores full armature list and active armature across addArmature and switches', () => {
    const player = new Player(emptySkeleton({ name: 'Main' }));
    const snap1 = snapshotArmature(player)!;

    addArmature(player.doc, 'armature', 'Sub');
    player.setArmature('Sub');
    expect(player.armatureNames()).toEqual(['Main', 'Sub']);
    expect(player.skeleton.armature.name).toBe('Sub');

    restoreArmature(player, snap1);
    expect(player.armatureNames()).toEqual(['Main']);
    expect(player.doc.raw.armature).toBe(player.doc.armatures);
    expect(player.skeleton.armature.name).toBe('Main');
  });

  it('remains compatible with legacy single-armature snapshots', () => {
    const player = new Player(emptySkeleton({ name: 'Legacy' }));
    const legacySnapshot = JSON.stringify(player.skeleton.armature);
    player.skeleton.armature.bone.push({ name: 'temp', parent: 'root' });
    player.rebuildSkeleton();
    expect(player.skeleton.armature.bone.length).toBe(2);

    restoreArmature(player, legacySnapshot);
    expect(player.skeleton.armature.bone.length).toBe(1);
  });
});

describe('packageImport (inspectImportFiles & loadImportPackage) & exportFileNames', () => {
  const TINY_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  it('inspects and loads .bonestudio.json with embedded texture and image', async () => {
    const tex: DbTextureAtlasData = {
      name: 'hero',
      imagePath: 'hero_tex.png',
      width: 1,
      height: 1,
      SubTexture: [{ name: 'dot', x: 0, y: 0, width: 1, height: 1 }],
    };
    const payload = {
      format: 'bone-studio-project',
      formatVersion: 1,
      skeleton: emptySkeleton({ name: 'Hero' }),
      textures: [tex],
      images: { 'hero_tex.png': TINY_PNG_DATA_URL },
    };
    const file = new File([JSON.stringify(payload)], 'hero.bonestudio.json', { type: 'application/json' });

    const preview = await inspectImportFiles([file]);
    expect(preview.format).toBe('bonestudio');
    expect(preview.errors).toEqual([]);
    expect(preview.armatureNames).toEqual(['Hero']);
    expect(preview.hasTexture).toBe(true);

    const loaded = await loadImportPackage([file]);
    expect(loaded.format).toBe('bonestudio');
    expect(loaded.projectName).toBe('hero');
    expect(loaded.texture?.SubTexture).toHaveLength(1);
    expect(loaded.imageBlob).toBeTruthy();
    expect(loaded.imageBlob!.size).toBeGreaterThan(0);
  });

  it('inspects and loads .zip containing DB skeleton + texture + image', async () => {
    const ske = emptySkeleton({ name: 'ZippedHero' });
    const tex: DbTextureAtlasData = {
      name: 'zipped',
      imagePath: 'zipped_tex.png',
      width: 1,
      height: 1,
      SubTexture: [{ name: 'p', x: 0, y: 0, width: 1, height: 1 }],
    };
    const pngBytes = Uint8Array.from(atob(TINY_PNG_DATA_URL.split(',')[1]), (c) => c.charCodeAt(0));
    const zipBytes = buildZip([
      { name: 'zipped_ske.json', data: new TextEncoder().encode(JSON.stringify(ske)) },
      { name: 'zipped_tex.json', data: new TextEncoder().encode(JSON.stringify(tex)) },
      { name: 'zipped_tex.png', data: pngBytes },
    ]);
    const zipFile = new File([zipBytes as unknown as BlobPart], 'zipped.zip', { type: 'application/zip' });

    const preview = await inspectImportFiles([zipFile]);
    expect(preview.format).toBe('zip');
    expect(preview.errors).toEqual([]);
    expect(preview.armatureNames).toEqual(['ZippedHero']);
    expect(preview.hasTexture).toBe(true);

    const loaded = await loadImportPackage([zipFile]);
    expect(loaded.format).toBe('zip');
    expect(loaded.armatureNames).toEqual(['ZippedHero']);
    expect(loaded.texture?.name).toBe('zipped');
    expect(loaded.imageBlob?.size).toBe(pngBytes.length);
  });

  it('loads .dbproj with companion texture and image', async () => {
    const ske = emptySkeleton({ name: 'ProjHero' }) as unknown as Record<string, unknown>;
    const projBytes = serializeDbproj(wrapSkeletonAsProject(ske));
    const tex: DbTextureAtlasData = {
      name: 'proj',
      imagePath: 'proj_tex.png',
      width: 1,
      height: 1,
      SubTexture: [{ name: 'a', x: 0, y: 0, width: 1, height: 1 }],
    };
    const pngBytes = Uint8Array.from(atob(TINY_PNG_DATA_URL.split(',')[1]), (c) => c.charCodeAt(0));
    const files = [
      new File([projBytes as unknown as BlobPart], 'proj.dbproj'),
      new File([JSON.stringify(tex)], 'proj_tex.json'),
      new File([pngBytes as unknown as BlobPart], 'proj_tex.png', { type: 'image/png' }),
    ];

    const loaded = await loadImportPackage(files);
    expect(loaded.format).toBe('db-proj');
    expect(loaded.project).toBeTruthy();
    expect(loaded.armatureNames).toEqual(['ProjHero']);
    expect(loaded.texture?.name).toBe('proj');
    expect(loaded.imageBlob?.size).toBe(pngBytes.length);
  });

  it('exportFileNames and EXPORT_DATA_TYPES support zip for Spine export', () => {
    expect(EXPORT_DATA_TYPES.find((t) => t.id === 'spine')?.zip).toBe(true);
    expect(exportFileNames({ type: 'spine', name: 'hero', data: true, texture: true, zip: true }, true)).toEqual(['hero.zip']);
    expect(exportFileNames({ type: 'spine', name: 'hero', data: true, texture: true, zip: false }, true)).toEqual(['hero.json', 'hero.atlas', 'hero.png']);
    expect(exportFileNames({ type: 'spine', name: 'hero', data: true, texture: false, zip: true }, false)).toEqual(['hero.zip']);
  });

  it('loads .dbproj with library/texture.json (no top-level width/height) and currentArmatureName', async () => {
    const ske = {
      armature: [
        {
          name: 'First',
          bone: [{ name: 'root' }],
          slot: [],
          skin: [{ name: '', slot: [] }],
          animation: [],
        },
        {
          name: 'Dragon',
          bone: [{ name: 'root' }],
          slot: [{ name: 'headSlot', parent: 'root' }],
          skin: [{ name: '', slot: [{ name: 'headSlot', display: [{ name: 'parts/head', path: 'parts/head', type: 'image' }] }] }],
          animation: [],
        },
      ],
    } as unknown as Record<string, unknown>;
    const proj = {
      ...wrapSkeletonAsProject(ske),
      currentArmatureName: 'Dragon',
      library: { Dragon: 'library/' },
    };
    const projBytes = serializeDbproj(proj);
    // Mimics real DragonBones library/texture.json (omits top-level width/height)
    const tex = {
      imagePath: 'texture.png',
      name: 'Dragon',
      SubTexture: [{ name: 'parts/head', x: 0, y: 0, width: 1, height: 1 }],
    };
    const pngBytes = Uint8Array.from(atob(TINY_PNG_DATA_URL.split(',')[1]), (c) => c.charCodeAt(0));
    const files = [
      attachRelativePath(new File([projBytes as unknown as BlobPart], 'Dragon.dbproj'), 'Dragon/Dragon.dbproj'),
      attachRelativePath(new File([JSON.stringify(tex)], 'texture.json'), 'Dragon/library/texture.json'),
      attachRelativePath(new File([pngBytes as unknown as BlobPart], 'texture.png', { type: 'image/png' }), 'Dragon/library/texture.png'),
    ];

    const preview = await inspectImportFiles(files);
    expect(preview.errors).toEqual([]);
    expect(preview.warnings).toEqual([]);
    expect(preview.hasTexture).toBe(true);
    expect(preview.missingDbprojLibrary).toBe(false);

    const loaded = await loadImportPackage(files);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.missingDbprojLibrary).toBe(false);
    expect(loaded.initialArmature).toBe('Dragon');
    expect(loaded.texture?.SubTexture?.map((s) => s.name)).toEqual(['parts/head']);
    expect(loaded.imageBlob?.size).toBe(pngBytes.length);
  });

  it('packs loose PNGs in library/ into an atlas for .dbproj', async () => {
    const ske = {
      armature: [
        {
          name: 'Hero',
          bone: [{ name: 'root' }],
          slot: [{ name: 'head', parent: 'root' }, { name: 'body', parent: 'root' }],
          skin: [{
            name: '',
            slot: [
              { name: 'head', display: [{ name: 'parts/head', path: 'parts/head', type: 'image' }] },
              { name: 'body', display: [{ name: 'parts/body', path: 'parts/body', type: 'image' }] },
            ],
          }],
          animation: [],
        },
      ],
    } as unknown as Record<string, unknown>;
    const proj = { ...wrapSkeletonAsProject(ske), library: { Hero: 'library/' } };
    const projBytes = serializeDbproj(proj);
    const pngBytes = Uint8Array.from(atob(TINY_PNG_DATA_URL.split(',')[1]), (c) => c.charCodeAt(0));
    const files = [
      attachRelativePath(new File([projBytes as unknown as BlobPart], 'Hero.dbproj'), 'Hero/Hero.dbproj'),
      attachRelativePath(new File([pngBytes as unknown as BlobPart], 'head.png', { type: 'image/png' }), 'Hero/library/parts/head.png'),
      attachRelativePath(new File([pngBytes as unknown as BlobPart], 'body.png', { type: 'image/png' }), 'Hero/library/parts/body.png'),
    ];
    const mockCodecs: ImageCodecs = {
      decodeImage: async () => ({ width: 4, height: 4, rgba: new Uint8Array(4 * 4 * 4).fill(255) }),
      encodePng: async (raster) => new Blob([raster.rgba as unknown as BlobPart], { type: 'image/png' }),
    };

    const preview = await inspectImportFiles(files);
    expect(preview.errors).toEqual([]);
    expect(preview.warnings).toEqual([]);
    expect(preview.hasTexture).toBe(true);

    const loaded = await loadImportPackage(files, { codecs: mockCodecs });
    expect(loaded.warnings).toEqual([]);
    expect(loaded.missingDbprojLibrary).toBe(false);
    expect(loaded.texture?.SubTexture?.map((s) => s.name).sort()).toEqual(['parts/body', 'parts/head']);
    expect(loaded.imageBlob).toBeTruthy();
  });

  it('skips missing-texture warning for empty .dbproj and flags missing library when displays exist', async () => {
    const emptyProjBytes = serializeDbproj(wrapSkeletonAsProject(emptySkeleton({ name: 'NewProject' }) as unknown as Record<string, unknown>));
    const emptyFiles = [new File([emptyProjBytes as unknown as BlobPart], 'NewProject.dbproj')];
    const emptyLoaded = await loadImportPackage(emptyFiles);
    expect(emptyLoaded.warnings).toEqual([]);
    expect(emptyLoaded.missingDbprojLibrary).toBe(false);

    const withDisplaySke = {
      armature: [{
        name: 'Dragon',
        bone: [{ name: 'root' }],
        slot: [{ name: 'head', parent: 'root' }],
        skin: [{ name: '', slot: [{ name: 'head', display: [{ name: 'parts/head', path: 'parts/head', type: 'image' }] }] }],
        animation: [],
      }],
    } as unknown as Record<string, unknown>;
    const loneProjBytes = serializeDbproj(wrapSkeletonAsProject(withDisplaySke));
    const loneLoaded = await loadImportPackage([new File([loneProjBytes as unknown as BlobPart], 'Dragon.dbproj')]);
    expect(loneLoaded.missingDbprojLibrary).toBe(true);
    expect(loneLoaded.warnings.some((w) => w.includes('library/'))).toBe(true);

    const pngBytes = Uint8Array.from(atob(TINY_PNG_DATA_URL.split(',')[1]), (c) => c.charCodeAt(0));
    const tex = { imagePath: 'texture.png', name: 'Dragon', SubTexture: [{ name: 'parts/head', x: 0, y: 0, width: 1, height: 1 }] };
    const attached = await loadDbprojLibraryFiles(
      [
        attachRelativePath(new File([JSON.stringify(tex)], 'texture.json'), 'library/texture.json'),
        attachRelativePath(new File([pngBytes as unknown as BlobPart], 'texture.png', { type: 'image/png' }), 'library/texture.png'),
      ],
      withDisplaySke,
      { library: { Dragon: 'library/' } },
      'Dragon',
    );
    expect(attached).not.toBeNull();
    expect(attached!.regionCount).toBe(1);
    expect(attached!.texture.SubTexture[0].name).toBe('parts/head');
  });

  it('keeps a group per texture json when a skeleton has more than one atlas', async () => {
    const ske = emptySkeleton({ name: 'Multi' });
    const pngBytes = Uint8Array.from(atob(TINY_PNG_DATA_URL.split(',')[1]), (c) => c.charCodeAt(0));
    const body = { name: 'body', imagePath: 'body_tex.png', width: 1, height: 1, SubTexture: [{ name: 'torso', x: 0, y: 0, width: 1, height: 1 }] };
    const head = { name: 'head', imagePath: 'head_tex.png', width: 1, height: 1, SubTexture: [{ name: 'face', x: 0, y: 0, width: 1, height: 1 }] };
    const codecs: ImageCodecs = {
      decodeImage: async () => ({ width: 4, height: 4, rgba: new Uint8Array(64).fill(255) }),
      encodePng: async (raster) => new Blob([raster.rgba as unknown as BlobPart], { type: 'image/png' }),
    };
    const files = [
      new File([JSON.stringify(ske)], 'multi_ske.json', { type: 'application/json' }),
      new File([JSON.stringify(body)], 'body_tex.json', { type: 'application/json' }),
      new File([pngBytes as unknown as BlobPart], 'body_tex.png', { type: 'image/png' }),
      new File([JSON.stringify(head)], 'head_tex.json', { type: 'application/json' }),
      new File([pngBytes as unknown as BlobPart], 'head_tex.png', { type: 'image/png' }),
    ];
    const preview = await inspectImportFiles(files);
    expect(preview.errors).toEqual([]);
    expect(preview.textureSummary).toContain('2 份图集');
    const loaded = await loadImportPackage(files, { codecs });
    const groups = (loaded.texture as { libraryGroups?: { name: string; regions: string[] }[] } | null)?.libraryGroups;
    expect(groups).toEqual([
      { name: 'body_tex', regions: ['torso'] },
      { name: 'head_tex', regions: ['face'] },
    ]);
    expect(loaded.texture?.SubTexture?.map((region) => region.name).sort()).toEqual(['face', 'torso']);
  });

  it('puts the first images of an empty library into one loose group', async () => {
    const codecs: ImageCodecs = {
      decodeImage: async () => ({ width: 4, height: 4, rgba: new Uint8Array(64).fill(255) }),
      encodePng: async (raster) => new Blob([raster.rgba as unknown as BlobPart], { type: 'image/png' }),
    };
    const loaded = await loadLibraryAssets([
      new File([Uint8Array.from([1, 2, 3]) as unknown as BlobPart], 'wing.png', { type: 'image/png' }),
    ], null, codecs);
    expect(loaded.added).toEqual(['wing']);
    expect(loaded.texture.libraryGroups).toEqual([{ name: '散图', regions: ['wing'] }]);
    expect(libraryGroupsFor(loaded.texture, [])).toEqual([]);
    expect(libraryGroupsFor(loaded.texture, loaded.added)).toEqual([{ name: '散图', regions: ['wing'] }]);
  });
});
