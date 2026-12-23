/**
 * 轻量无依赖 PKZIP 读取器：给打开项目 / 导入数据（DragonBones ZIP、Spine ZIP）用。
 *
 * - 支持 method 0（STORE，与 `src/core/export/zip.ts` 的 `buildZip` 完美往返）
 * - 支持 method 8（DEFLATE，浏览器/Node 18+ 原生 `DecompressionStream('deflate-raw')`，旧 Node 兜底 `node:zlib`）
 * - 自动跳过目录项（`/` 结尾）、`__MACOSX/`、`.DS_Store` 等打包垃圾文件
 */

export interface ExtractedZipEntry {
  name: string;
  data: Uint8Array;
}

/** 通过 PKZIP 魔数判断是否为 ZIP 字节流（普通文件头 / 空归档 / 分卷头）。 */
export function isZipBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 22) return false;
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  return (
    (bytes[2] === 0x03 && bytes[3] === 0x04)
    || (bytes[2] === 0x05 && bytes[3] === 0x06)
    || (bytes[2] === 0x07 && bytes[3] === 0x08)
  );
}

/** 单个条目解压后的体积上限（防 zip 炸弹：极小的压缩数据可膨胀到数 GB） */
export const MAX_ZIP_ENTRY_BYTES = 512 * 1024 * 1024;
/** 整个归档解压后的总体积上限 */
export const MAX_ZIP_TOTAL_BYTES = 1024 * 1024 * 1024;

async function inflateRaw(compressed: Uint8Array, limit: number, name: string): Promise<Uint8Array> {
  const tooLarge = () => new Error(`ZIP 解压后体积超过上限：${name}`);
  if (typeof DecompressionStream !== 'undefined') {
    const stream = new DecompressionStream('deflate-raw');
    const writer = stream.writable.getWriter();
    const writeDone = writer.write(compressed as unknown as BufferSource).then(() => writer.close());
    const reader = stream.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        throw tooLarge();
      }
      chunks.push(value);
    }
    await writeDone;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  }
  const nodeZlib = 'node:' + 'zlib';
  const zlib = await import(/* @vite-ignore */ nodeZlib) as {
    inflateRawSync: (input: Uint8Array, options?: { maxOutputLength?: number }) => Uint8Array;
  };
  try {
    return new Uint8Array(zlib.inflateRawSync(compressed, { maxOutputLength: Math.max(1, limit) }));
  } catch (error) {
    if ((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw tooLarge();
    throw error;
  }
}

function findEocdOffset(bytes: Uint8Array): number {
  const minOffset = Math.max(0, bytes.length - 22 - 65535);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = bytes.length - 22; offset >= minOffset; offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      const commentLen = view.getUint16(offset + 20, true);
      if (offset + 22 + commentLen <= bytes.length) return offset;
    }
  }
  return -1;
}

function normalizeEntryName(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '');
}

function isIgnoredZipEntry(name: string): boolean {
  if (!name || name.endsWith('/')) return true;
  if (name.startsWith('__MACOSX/') || name.includes('/__MACOSX/')) return true;
  if (/(^|\/)\.DS_Store$/i.test(name)) return true;
  return false;
}

/** 解压 PKZIP 归档，返回所有有效文件条目（跳过目录与 macOS 元数据）。 */
export async function extractZip(bytes: Uint8Array): Promise<ExtractedZipEntry[]> {
  if (bytes.length < 22) throw new Error('无效的 ZIP 文件（长度不足）');
  const eocd = findEocdOffset(bytes);
  if (eocd < 0) throw new Error('无效的 ZIP 文件（找不到目录结束记录）');

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const totalEntries = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (centralOffset + centralSize > bytes.length) {
    throw new Error('ZIP 文件已截断或中央目录损坏');
  }

  const decoder = new TextDecoder('utf-8');
  const entries: ExtractedZipEntry[] = [];
  let cursor = centralOffset;
  let totalBytes = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error(`ZIP 中央目录第 ${i + 1} 项签名无效`);
    }
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const declaredSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);

    const rawName = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor += 46 + nameLen + extraLen + commentLen;

    const name = normalizeEntryName(rawName);
    if (isIgnoredZipEntry(name)) continue;

    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`ZIP 文件头损坏：${name}`);
    }
    const lfhNameLen = view.getUint16(localOffset + 26, true);
    const lfhExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length) {
      throw new Error(`ZIP 数据越界：${name}`);
    }

    if (declaredSize > MAX_ZIP_ENTRY_BYTES) {
      throw new Error(`ZIP 条目声明的解压体积超过上限：${name}`);
    }
    const remaining = Math.min(MAX_ZIP_ENTRY_BYTES, MAX_ZIP_TOTAL_BYTES - totalBytes);
    const compressed = bytes.subarray(dataStart, dataEnd);
    let data: Uint8Array;
    if (method === 0) {
      data = compressed.slice();
    } else if (method === 8) {
      data = await inflateRaw(compressed, remaining, name);
    } else {
      throw new Error(`不支持的 ZIP 压缩方式 (${method})：${name}`);
    }
    totalBytes += data.byteLength;
    if (data.byteLength > MAX_ZIP_ENTRY_BYTES || totalBytes > MAX_ZIP_TOTAL_BYTES) {
      throw new Error(`ZIP 解压后体积超过上限：${name}`);
    }
    entries.push({ name, data });
  }

  return entries;
}
