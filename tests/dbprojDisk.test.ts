import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildDbprojForSave } from '../src/core/project/dbproj';
import {
  RECENTS_KEY, clearRecents, pushRecent, readRecents, removeRecent,
} from '../src/core/project/settings';
import { readExternalProjectFromDisk, writeDbprojPackageToDisk } from '../src/desktop/dbprojDisk';
import { encodePng } from '../src/tools/png';
import { attachRelativePath } from '../src/ui/folderFiles';
import { loadImportPackage } from '../src/ui/packageImport';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('dbprojDisk + external recents', () => {
  it('writes .dbproj + non-empty library/ and round-trips through external read & loadImportPackage', async () => {
    const dir = makeTempDir('bs-dbproj-disk-');
    const targetPath = join(dir, 'kunge-basketball.dbproj');

    const skeletonDoc: Record<string, unknown> = {
      name: 'kunge-basketball',
      frameRate: 24,
      version: '5.5',
      armature: [
        {
          name: 'kunge',
          frameRate: 24,
          type: 'Armature',
          bone: [{ name: 'root' }],
          slot: [{ name: 'head', parent: 'root' }],
          skin: [{
            name: '',
            slot: [{ name: 'head', display: [{ type: 'image', name: 'parts/head' }] }],
          }],
          animation: [],
        },
      ],
    };

    const project = buildDbprojForSave(skeletonDoc, null, 'kunge');
    expect(project.library).toEqual({ kunge: 'library/' });
    expect(project.currentArmatureName).toBe('kunge');
    expect(project.currentArmature).toBe('kunge');

    const pngBytes = encodePng({
      width: 4,
      height: 4,
      rgba: new Uint8Array(4 * 4 * 4).fill(200),
    });
    const texture = {
      name: 'kunge-basketball',
      imagePath: 'old_name.png',
      width: 4,
      height: 4,
      SubTexture: [{ name: 'parts/head', x: 0, y: 0, width: 4, height: 4 }],
    };

    const saved = writeDbprojPackageToDisk({
      targetPath,
      project,
      texture: texture as never,
      imagePng: pngBytes,
    });

    expect(existsSync(saved.targetPath)).toBe(true);
    expect(saved.libraryFiles).toEqual([
      'library/kunge-basketball_tex.json',
      'library/kunge-basketball_tex.png',
    ]);
    const texJsonPath = join(saved.libraryDir, 'kunge-basketball_tex.json');
    const texPngPath = join(saved.libraryDir, 'kunge-basketball_tex.png');
    expect(existsSync(texJsonPath)).toBe(true);
    expect(existsSync(texPngPath)).toBe(true);
    expect(statSync(texPngPath).size).toBeGreaterThan(0);

    const parsedTex = JSON.parse(readFileSync(texJsonPath, 'utf8')) as { imagePath: string; SubTexture: unknown[] };
    expect(parsedTex.imagePath).toBe('kunge-basketball_tex.png');
    expect(parsedTex.SubTexture.length).toBe(1);

    // 落盘的 .dbproj 必须写入 display.textureName = <baseName>_tex，且不带会触发 AS3 truthy 误判的 isNew: "false"
    const writtenProj = JSON.parse(readFileSync(saved.targetPath, 'utf8')) as {
      isNew?: unknown;
      dragonBones: {
        armature: Array<{
          skin: Array<{
            slot: Array<{
              display: Array<{ name?: string; path?: string; textureName?: string; width?: number; height?: number }>;
            }>;
          }>;
        }>;
      };
    };
    expect(writtenProj.isNew).toBeUndefined();
    const writtenDisplay = writtenProj.dragonBones.armature[0].skin[0].slot[0].display[0];
    expect(writtenDisplay.textureName).toBe('kunge-basketball_tex');
    expect(writtenDisplay.width).toBe(4);
    expect(writtenDisplay.height).toBe(4);

    // 仅传 .dbproj 主路径时，自动发现同级 library/
    const ext = readExternalProjectFromDisk({ paths: [saved.targetPath] });
    expect(ext.ok).toBe(true);
    if (!ext.ok) return;
    const rels = ext.files.map((f) => f.relativePath).sort();
    expect(rels).toEqual([
      'kunge-basketball.dbproj',
      'library/kunge-basketball_tex.json',
      'library/kunge-basketball_tex.png',
    ]);

    const files = ext.files.map((f) => {
      const bytes = new Uint8Array(Buffer.from(f.base64, 'base64'));
      return attachRelativePath(new File([bytes as unknown as BlobPart], f.name, { type: f.mime }), f.relativePath);
    });
    const loaded = await loadImportPackage(files);
    expect(loaded.format).toBe('db-proj');
    expect(loaded.missingDbprojLibrary).toBe(false);
    expect(loaded.texture?.SubTexture?.length).toBe(1);
    expect(loaded.imageBlob).not.toBeNull();
  });

  it('binds textureName for image/mesh displays, refreshes stale textureName on Save As, and skips non-visual displays', () => {
    const dir = makeTempDir('bs-dbproj-texname-');
    const targetPath = join(dir, 'ubbie_renamed.dbproj');

    const skeletonDoc: Record<string, unknown> = {
      name: 'ubbie',
      frameRate: 24,
      version: '5.5',
      armature: [
        {
          name: 'ubbie',
          frameRate: 24,
          type: 'armature',
          bone: [{ name: 'root' }],
          slot: [
            { name: 'head', parent: 'root' },
            { name: 'logo', parent: 'root' },
            { name: 'skinSwap', parent: 'root' },
            { name: 'child', parent: 'root' },
            { name: 'hit', parent: 'root' },
          ],
          skin: [{
            name: '',
            slot: [
              { name: 'head', display: [{ type: 'mesh', name: 'head_2', path: 'head_2', width: 459, height: 422, textureName: 'old_tex' }] },
              { name: 'logo', display: [{ type: 'image', name: 'logo24', path: 'logo24' }] },
              { name: 'skinSwap', display: [{ name: 'weapon_slot', path: 'weapon_gold', textureName: 'texture' }] },
              { name: 'child', display: [{ type: 'armature', name: 'subArm' }] },
              { name: 'hit', display: [{ type: 'boundingBox', name: 'box1' }] },
            ],
          }],
          animation: [],
        },
      ],
    };

    const texture = {
      name: 'Ubbie_2',
      imagePath: 'old.png',
      width: 1024,
      height: 1024,
      SubTexture: [
        { name: 'head_2', x: 1, y: 1, width: 459, height: 422 },
        { name: 'logo24', x: 462, y: 1, width: 434, height: 196, frameX: -5, frameY: -10, frameWidth: 448, frameHeight: 214 },
        { name: 'weapon_gold', x: 1, y: 500, width: 60, height: 20 },
      ],
    };
    const pngBytes = encodePng({ width: 4, height: 4, rgba: new Uint8Array(64).fill(255) });

    // 即使调用方传入的 project 尚未绑定 textureName（或带着旧 textureName 与 isNew: "false"），落盘时必须对齐最终文件名
    const project = buildDbprojForSave(skeletonDoc, { isNew: 'false' }, 'ubbie');
    const saved = writeDbprojPackageToDisk({
      targetPath,
      project,
      texture: texture as never,
      imagePng: pngBytes,
    });

    const written = JSON.parse(readFileSync(saved.targetPath, 'utf8')) as {
      isNew?: unknown;
      dragonBones: {
        armature: Array<{
          skin: Array<{
            slot: Array<{
              name: string;
              display: Array<Record<string, unknown>>;
            }>;
          }>;
        }>;
      };
    };
    expect(written.isNew).toBeUndefined();
    const bySlot = new Map(written.dragonBones.armature[0].skin[0].slot.map((s) => [s.name, s.display[0]]));

    // mesh 刷新旧 textureName 且保留已有 width/height
    expect(bySlot.get('head')?.textureName).toBe('ubbie_renamed_tex');
    expect(bySlot.get('head')?.width).toBe(459);
    expect(bySlot.get('head')?.height).toBe(422);

    // image 绑定 textureName 并优先以 frameWidth/frameHeight 补齐尺寸
    expect(bySlot.get('logo')?.textureName).toBe('ubbie_renamed_tex');
    expect(bySlot.get('logo')?.width).toBe(448);
    expect(bySlot.get('logo')?.height).toBe(214);

    // 换装（path !== name，缺省 type 为 image）按 path 命中切片并刷新旧 textureName
    expect(bySlot.get('skinSwap')?.textureName).toBe('ubbie_renamed_tex');
    expect(bySlot.get('skinSwap')?.width).toBe(60);
    expect(bySlot.get('skinSwap')?.height).toBe(20);

    // 非贴图 display（armature / boundingBox）不得附加 textureName
    expect(bySlot.get('child')?.textureName).toBeUndefined();
    expect(bySlot.get('hit')?.textureName).toBeUndefined();

    // 不污染调用方原始 skeletonDoc
    const origHead = ((skeletonDoc.armature as Array<{ skin: Array<{ slot: Array<{ display: Array<Record<string, unknown>> }> }> }>)[0]
      .skin[0].slot[0].display[0]);
    expect(origHead.textureName).toBe('old_tex');

    // 浏览器下载路径：通过 buildDbprojForSave 的 options 直接绑定 textureName
    const browserProj = buildDbprojForSave(skeletonDoc, null, 'ubbie', {
      textureName: 'ubbie_zip_tex',
      texture,
    }) as typeof written;
    const browserBySlot = new Map(browserProj.dragonBones.armature[0].skin[0].slot.map((s) => [s.name, s.display[0]]));
    expect(browserBySlot.get('head')?.textureName).toBe('ubbie_zip_tex');
    expect(browserBySlot.get('logo')?.textureName).toBe('ubbie_zip_tex');
    expect(browserBySlot.get('logo')?.width).toBe(448);
    expect(browserBySlot.get('child')?.textureName).toBeUndefined();
  });

  it('returns not_found when external path is missing', () => {
    const res = readExternalProjectFromDisk({ paths: ['Z:/definitely-missing-file-12345/a.dbproj'] });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('not_found');
  });

  it('preserves filePath / paths / isFolder / formatLabel in RecentEntry helpers', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    };

    pushRecent(storage, {
      kind: 'file',
      name: 'Dragon',
      filePath: 'C:/Ext/Dragon/Dragon.dbproj',
      paths: ['C:/Ext/Dragon/Dragon.dbproj'],
      isFolder: false,
      formatLabel: 'DragonBones 工程 (.dbproj)',
    }, 100);
    pushRecent(storage, {
      kind: 'file',
      name: 'Dragon',
      filePath: 'D:/Other/Dragon/Dragon.dbproj',
      paths: ['D:/Other/Dragon/Dragon.dbproj'],
      isFolder: false,
    }, 200);
    // 不同磁盘路径的同名文件不应互相覆盖
    let list = readRecents(storage);
    expect(list.length).toBe(2);
    expect(list[0].filePath).toBe('D:/Other/Dragon/Dragon.dbproj');

    // 同路径不区分大小写去重并置顶
    pushRecent(storage, {
      kind: 'file',
      name: 'Dragon',
      filePath: 'c:/ext/dragon/dragon.dbproj',
      paths: ['C:/Ext/Dragon/Dragon.dbproj'],
      formatLabel: 'DragonBones 工程 (.dbproj)',
    }, 300);
    list = readRecents(storage);
    expect(list.length).toBe(2);
    expect(list[0].at).toBe(300);

    list = removeRecent(storage, { kind: 'file', name: 'Dragon', filePath: 'D:/Other/Dragon/Dragon.dbproj' });
    expect(list.length).toBe(1);

    clearRecents(storage);
    expect(map.get(RECENTS_KEY)).toBe('[]');
    expect(readRecents(storage)).toEqual([]);
  });
});
