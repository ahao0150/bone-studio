import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { decodeDbbin } from '../src/core/parse/dbbinDecode';
import { parseDbbin, readBinarySection } from '../src/core/parse/dbbin';
import { extractZip } from '../src/core/parse/zip';
import { buildZip } from '../src/core/export/zip';
import { decodePng, encodePng } from '../src/tools/png';

function mkDbbin(json: unknown, tail = new Uint8Array(8)): Uint8Array {
  const t = new TextEncoder().encode(JSON.stringify(json));
  const b = new Uint8Array(12 + t.length + tail.length);
  b.set([0x44, 0x42, 0x44, 0x54, 0, 0, 0, 2]);
  new DataView(b.buffer).setUint32(8, t.length, true);
  b.set(t, 12);
  b.set(tail, 12 + t.length);
  return b;
}

describe('dbbin 偏移表校验', () => {
  it('合法偏移表正常读取', () => {
    const b = mkDbbin({ offset: [0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], armature: [] });
    const doc = parseDbbin(b);
    expect(readBinarySection(b, doc.meta, 'intArray')?.length).toBe(4);
    expect(() => decodeDbbin(b)).not.toThrow();
  });

  it.each([
    ['负偏移', [-8, 4]],
    ['负长度', [0, -4]],
    ['非整数长度', [0, 3]],
    ['未对齐偏移', [1, 4]],
    ['字符串偏移', ['0', 4]],
  ])('拒绝%s', (_label, pair) => {
    const b = mkDbbin({ offset: [...(pair as unknown[]), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], armature: [] });
    expect(() => parseDbbin(b)).toThrow(/dbbin/);
  });
});

describe('ZIP 解压体积上限', () => {
  it('正常归档往返', async () => {
    const zip = buildZip([{ name: 'a.json', data: new TextEncoder().encode('{"a":1}') }]);
    const entries = await extractZip(zip);
    expect(entries.map((e) => e.name)).toEqual(['a.json']);
  });

  it('拒绝声明解压体积超限的条目（zip 炸弹）', async () => {
    const zip = new Uint8Array(buildZip([{ name: 'bomb.bin', data: new Uint8Array(deflateRawSync(Buffer.alloc(4096))) }]));
    const view = new DataView(zip.buffer);
    // 找到中央目录项，把「解压后大小」字段改成 4 GB
    let patched = false;
    for (let i = 0; i + 46 <= zip.length; i++) {
      if (view.getUint32(i, true) === 0x02014b50) {
        view.setUint16(i + 10, 8, true);
        view.setUint32(i + 24, 0xffffffff, true);
        patched = true;
        break;
      }
    }
    expect(patched).toBe(true);
    await expect(extractZip(zip)).rejects.toThrow(/上限/);
  });
});

describe('PNG 尺寸上限', () => {
  it('正常 PNG 解码', () => {
    const png = encodePng({ width: 3, height: 2, rgba: new Uint8Array(3 * 2 * 4).fill(255) });
    expect(decodePng(png)).toMatchObject({ width: 3, height: 2 });
  });

  it('拒绝 IHDR 声明的超大尺寸', () => {
    const png = new Uint8Array(encodePng({ width: 3, height: 2, rgba: new Uint8Array(24) }));
    const view = new DataView(png.buffer);
    view.setUint32(16, 0x7fffffff);
    view.setUint32(20, 0x7fffffff);
    expect(() => decodePng(png)).toThrow(/dimensions/);
  });
});
