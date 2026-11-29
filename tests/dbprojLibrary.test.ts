import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveDbprojLibraryFiles } from '../tools/dbprojLibrary';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('resolveDbprojLibraryFiles', () => {
  it('resolves library/ atlas and loose PNGs by fileName + size + sha256', () => {
    const root = makeTempDir('dbproj-lib-');
    const projDir = join(root, 'Dragon');
    const libPartsDir = join(projDir, 'library', 'parts');
    mkdirSync(libPartsDir, { recursive: true });

    const dbprojBytes = Buffer.from('fake-dragon-dbproj-payload-bytes');
    const sha256 = createHash('sha256').update(dbprojBytes).digest('hex');
    writeFileSync(join(projDir, 'Dragon.dbproj'), dbprojBytes);
    writeFileSync(join(projDir, 'library', 'texture.json'), '{"SubTexture":[]}');
    writeFileSync(join(projDir, 'library', 'texture.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    writeFileSync(join(libPartsDir, 'head.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));

    const result = resolveDbprojLibraryFiles(
      { fileName: 'Dragon.dbproj', size: dbprojBytes.length, sha256, libraryDirs: ['library/'] },
      [root],
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.projectDirName).toBe('Dragon');
    const rels = result.files.map((f) => f.relativePath).sort();
    expect(rels).toEqual(['library/parts/head.png', 'library/texture.json', 'library/texture.png']);
  });

  it('rejects mismatched sha256 or path traversal inputs', () => {
    const root = makeTempDir('dbproj-lib-reject-');
    const projDir = join(root, 'Hero');
    mkdirSync(join(projDir, 'library'), { recursive: true });
    const dbprojBytes = Buffer.from('hero-dbproj-content');
    writeFileSync(join(projDir, 'Hero.dbproj'), dbprojBytes);
    writeFileSync(join(projDir, 'library', 'texture.json'), '{}');

    const badSha = resolveDbprojLibraryFiles(
      { fileName: 'Hero.dbproj', size: dbprojBytes.length, sha256: '0'.repeat(64) },
      [root],
    );
    expect(badSha).toEqual({ ok: false, reason: 'not_found' });

    const badName = resolveDbprojLibraryFiles(
      { fileName: '../Hero.dbproj', size: dbprojBytes.length },
      [root],
    );
    expect(badName).toEqual({ ok: false, reason: 'invalid_request' });

    const matchedWithTraversalLib = resolveDbprojLibraryFiles(
      { fileName: 'Hero.dbproj', size: dbprojBytes.length, libraryDirs: ['../outside'] },
      [root],
    );
    expect(matchedWithTraversalLib.ok).toBe(true);
    if (matchedWithTraversalLib.ok) {
      expect(matchedWithTraversalLib.files.map((f) => f.relativePath)).toEqual(['library/texture.json']);
    }
  });

  it('resolves the real Documents/DBProjects/Dragon project if present on disk', () => {
    const realRoot = 'C:\\Users\\Administrator\\Documents\\DBProjects';
    const realProj = join(realRoot, 'Dragon', 'Dragon.dbproj');
    if (!existsSync(realProj)) return;
    const bytes = readFileSync(realProj);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const res = resolveDbprojLibraryFiles(
      { fileName: 'Dragon.dbproj', size: statSync(realProj).size, sha256, libraryDirs: ['library/'] },
      [realRoot],
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const rels = res.files.map((f) => f.relativePath).sort();
    expect(rels).toContain('library/texture.json');
    expect(rels).toContain('library/texture.png');
  });
});
