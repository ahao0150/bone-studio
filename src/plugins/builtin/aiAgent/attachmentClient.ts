/**
 * 前端附件预处理管线：
 * - 图片文件（含 webp / gif / bmp / avif / svg 或伪装后缀）统一校验魔数并自动转换为 PNG/JPEG
 * - 文本文件（html / txt / md / json / 代码等）读取为纯文本，并在浏览器无磁盘路径时暂存到后端以便 read_file 读取
 * - 二进制/设计文件（psd / psb / dbproj / zip 等）保留本地路径（桌面端直取磁盘路径，浏览器端按需暂存）
 */
import {
  classifyFileForAttachment,
  fileExtLower,
  isBinaryPathOnlyExt,
  isLikelyPlainText,
  MAX_STORED_TEXT_CHARS,
  normalizeVisionImageMime,
  type VisionImageMime,
} from '../../../agent/attachments';
import type { ChatAttachment } from '../../../agent/types';
import { getDesktopBridge } from '../../../ui/app/desktopBridge';

const MAX_PNG_BYTES_BEFORE_JPEG_FALLBACK = 8 * 1024 * 1024;
const MAX_STAGE_BYTES = 50 * 1024 * 1024;
const MAX_PROBE_TEXT_BYTES = 512 * 1024;

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = typeof reader.result === 'string' ? reader.result : '';
      const comma = raw.indexOf(',');
      if (comma < 0) {
        reject(new Error('无法读取 DataURL'));
        return;
      }
      resolve(raw.slice(comma + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'));
    reader.readAsDataURL(blob);
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, type: VisionImageMime, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error(`画布导出 ${type} 失败`));
      },
      type,
      quality,
    );
  });
}

async function renderBlobToCanvas(blob: Blob): Promise<HTMLCanvasElement> {
  // 优先 createImageBitmap（支持 webp/gif/bmp/avif/png/jpg）
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      try {
        const w = bitmap.width;
        const h = bitmap.height;
        if (w > 0 && h > 0) {
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('无法创建 2D 画布');
          ctx.drawImage(bitmap, 0, 0);
          return canvas;
        }
      } finally {
        bitmap.close?.();
      }
    } catch {
      /* SVG 等格式在部分浏览器下走 HTMLImageElement 兜底 */
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('浏览器无法解码该图片格式'));
      el.src = url;
    });
    const w = img.naturalWidth || img.width || 512;
    const h = img.naturalHeight || img.height || 512;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建 2D 画布');
    ctx.drawImage(img, 0, 0, w, h);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * 将浏览器图片文件规范化为视觉模型兼容格式（`image/png` 或 `image/jpeg`）：
 * - 魔数确认本来就是 PNG / JPEG 的，原样透传（零重编码损耗）。
 * - WebP / GIF / BMP / AVIF / SVG / 伪装后缀图片，自动经 Canvas 转为 PNG（超大则回退 JPEG）。
 */
export async function convertImageFileForVision(file: File): Promise<{
  mimeType: VisionImageMime;
  data: string;
  convertedFrom?: string;
}> {
  const headerBuf = await file.slice(0, 16).arrayBuffer();
  const header = new Uint8Array(headerBuf);
  const nativeMime = normalizeVisionImageMime(file.type, header);
  if (nativeMime) {
    const data = await blobToBase64(file);
    return { mimeType: nativeMime, data };
  }

  const canvas = await renderBlobToCanvas(file);
  let outBlob = await canvasToBlob(canvas, 'image/png');
  let outMime: VisionImageMime = 'image/png';

  if (outBlob.size > MAX_PNG_BYTES_BEFORE_JPEG_FALLBACK) {
    const jpegCanvas = document.createElement('canvas');
    jpegCanvas.width = canvas.width;
    jpegCanvas.height = canvas.height;
    const ctx = jpegCanvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, jpegCanvas.width, jpegCanvas.height);
      ctx.drawImage(canvas, 0, 0);
      const jpegBlob = await canvasToBlob(jpegCanvas, 'image/jpeg', 0.92);
      if (jpegBlob.size < outBlob.size) {
        outBlob = jpegBlob;
        outMime = 'image/jpeg';
      }
    }
  }

  const data = await blobToBase64(outBlob);
  const rawType = file.type?.trim() || fileExtLower(file.name).replace(/^\./, '') || 'image';
  return {
    mimeType: outMime,
    data,
    convertedFrom: rawType,
  };
}

async function stageFileToBackend(file: File): Promise<string | undefined> {
  if (file.size > MAX_STAGE_BYTES) return undefined;
  try {
    const res = await fetch(`/api/agent/attachments/stage?name=${encodeURIComponent(file.name || 'attachment')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { ok?: boolean; path?: string };
    return data.ok && typeof data.path === 'string' && data.path.trim() ? data.path.trim() : undefined;
  } catch {
    return undefined;
  }
}

export interface DroppedFileInput {
  file: File;
  knownPath?: string;
}

/** 同步提取文件列表与桌面端本地路径（须在 drop/change 事件微任务结束前调用）。 */
export function snapshotFilesWithPaths(files: FileList | File[]): DroppedFileInput[] {
  const bridge = getDesktopBridge();
  return Array.from(files).map((file) => {
    let knownPath = '';
    try {
      knownPath = bridge?.getPathForFile ? (bridge.getPathForFile(file) || '') : '';
    } catch {
      knownPath = '';
    }
    return { file, knownPath: knownPath || undefined };
  });
}

export async function prepareChatAttachment(input: DroppedFileInput): Promise<ChatAttachment> {
  const { file } = input;
  const diskPath = input.knownPath?.trim() || '';
  let kind = classifyFileForAttachment(file.name, file.type);

  // 1) 视觉图片：自动转换非 PNG/JPEG 格式；若解码失败则降级为路径文件附件
  if (kind === 'image') {
    try {
      const converted = await convertImageFileForVision(file);
      return {
        kind: 'image',
        mimeType: converted.mimeType,
        data: converted.data,
        name: file.name || '未命名图片.png',
        path: diskPath || undefined,
        size: file.size,
        convertedFrom: converted.convertedFrom,
      };
    } catch {
      kind = 'file';
    }
  }

  // 2) 未知后缀的小文件：探测是否为纯文本（PSD 等明确二进制后缀不探测）
  if (kind === 'file' && !isBinaryPathOnlyExt(file.name) && file.size > 0 && file.size <= MAX_PROBE_TEXT_BYTES) {
    try {
      const probe = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
      if (isLikelyPlainText(probe)) {
        kind = 'text';
      }
    } catch {
      /* ignore probe errors */
    }
  }

  // 3) 文本类附件（.html / .txt / .md / .json 等）：转为纯文本，并确保有本地路径供 read_file 读取
  if (kind === 'text') {
    let rawText = '';
    try {
      rawText = await file.text();
    } catch {
      rawText = '';
    }
    const finalPath = diskPath || (await stageFileToBackend(file)) || undefined;
    const truncated = rawText.length > MAX_STORED_TEXT_CHARS;
    return {
      kind: 'text',
      name: file.name || 'untitled.txt',
      mimeType: file.type || 'text/plain',
      textContent: truncated ? rawText.slice(0, MAX_STORED_TEXT_CHARS) : rawText,
      truncated: truncated || undefined,
      path: finalPath,
      size: file.size,
    };
  }

  // 4) 二进制/设计源文件（.psd / .psb / .dbproj / .zip 等）：仅保留路径（桌面端零拷贝，浏览器按需暂存）
  const finalPath = diskPath || (await stageFileToBackend(file)) || undefined;
  return {
    kind: 'file',
    name: file.name || 'attachment',
    mimeType: file.type || undefined,
    path: finalPath,
    size: file.size,
  };
}
