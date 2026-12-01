/**
 * 内置 AI Agent 附件分类、视觉图片格式规范化与模型提示构造（前后端共用，无 Node 专属依赖）。
 *
 * 约定：
 * - 视觉模型统一只接收 PNG / JPEG（`image/png` / `image/jpeg`）；WebP/GIF/BMP/AVIF/SVG 等由前端自动转为 PNG。
 * - 文本类文件（.txt / .html / .md / .json / 代码等）转为纯文本并附路径，引导 AI 用读写工具读取/修改。
 * - 二进制/设计源文件（.psd / .psb / .dbproj / .dbbin / .zip / .pdf 等）仅传路径，引导 AI 用工具/脚本处理。
 */
import type { ChatAttachment } from './types';

export const MAX_INLINE_TEXT_CHARS = 8_000;
export const MAX_STORED_TEXT_CHARS = 16_000;
export const MAX_PREVIEW_TEXT_CHARS = 2_000;

export type VisionImageMime = 'image/png' | 'image/jpeg';

const BINARY_PATH_ONLY_EXTS = new Set([
  '.psd', '.psb', '.ai', '.eps', '.indd', '.xcf', '.kra', '.clip',
  '.tif', '.tiff', '.raw', '.cr2', '.nef', '.arw', '.dng', '.heic', '.heif',
  '.pdf', '.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz',
  '.dbbin', '.dbproj', '.skel',
  '.mp4', '.mov', '.webm', '.avi', '.mkv', '.mp3', '.wav', '.ogg', '.flac',
  '.ttf', '.otf', '.woff', '.woff2',
  '.fbx', '.obj', '.glb', '.gltf', '.blend',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.dat',
  '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
]);

const CONVERTIBLE_IMAGE_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.jfif', '.pjpeg', '.pjp',
  '.webp', '.gif', '.bmp', '.avif', '.ico', '.svg',
]);

const TEXT_FILE_EXTS = new Set([
  '.txt', '.md', '.markdown', '.html', '.htm', '.xhtml',
  '.css', '.scss', '.sass', '.less',
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.json', '.jsonc', '.json5', '.xml', '.yaml', '.yml', '.toml',
  '.ini', '.cfg', '.conf', '.env', '.csv', '.tsv', '.log', '.atlas',
  '.py', '.rb', '.php', '.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd',
  '.sql', '.glsl', '.vert', '.frag', '.wgsl',
  '.c', '.cc', '.cpp', '.h', '.hpp', '.cs', '.java', '.kt', '.swift', '.rs', '.go', '.lua', '.r',
  '.tex', '.rtf', '.srt', '.vtt', '.gitignore', '.editorconfig',
]);

const TEXT_MIMES = new Set([
  'application/json',
  'application/ld+json',
  'application/xml',
  'application/xhtml+xml',
  'application/javascript',
  'application/x-javascript',
  'application/typescript',
  'application/x-yaml',
  'application/yaml',
  'application/toml',
]);

export function fileExtLower(name?: string): string {
  if (!name) return '';
  const clean = name.trim().replace(/^.*[/\\]/, '');
  const dot = clean.lastIndexOf('.');
  return dot > 0 ? clean.slice(dot).toLowerCase() : '';
}

export function isBinaryPathOnlyExt(name?: string): boolean {
  return BINARY_PATH_ONLY_EXTS.has(fileExtLower(name));
}

export function classifyFileForAttachment(name: string, mimeType?: string): 'image' | 'text' | 'file' {
  const ext = fileExtLower(name);
  const mime = (mimeType ?? '').trim().toLowerCase().split(';')[0];

  // PSD/PSB 等设计文件在部分系统会上报 image/vnd.adobe.photoshop，必须优先归为纯路径文件
  if (BINARY_PATH_ONLY_EXTS.has(ext)) return 'file';
  if (mime.includes('photoshop') || mime === 'image/tiff' || mime === 'image/heic' || mime === 'image/heif') {
    return 'file';
  }

  if (CONVERTIBLE_IMAGE_EXTS.has(ext) || mime.startsWith('image/')) {
    return 'image';
  }

  if (TEXT_FILE_EXTS.has(ext) || mime.startsWith('text/') || TEXT_MIMES.has(mime)) {
    return 'text';
  }

  return 'file';
}

/** 粗略探测无扩展名或未知扩展名文件是否为纯文本（无 NUL 字节且控制字符占比极低）。 */
export function isLikelyPlainText(bytes: Uint8Array): boolean {
  const len = Math.min(bytes.length, 4096);
  if (len === 0) return true;
  let suspicious = 0;
  for (let i = 0; i < len; i++) {
    const b = bytes[i];
    if (b === 0) return false;
    if (b < 0x09 || (b > 0x0d && b < 0x20 && b !== 0x1b)) {
      suspicious++;
    }
  }
  return suspicious / len < 0.05;
}

/** 根据文件头魔数识别是否为视觉模型原生支持的 PNG 或 JPEG。 */
export function detectVisionImageMimeFromBytes(bytes: Uint8Array): VisionImageMime | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  return null;
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** 从 base64 前缀解码前 12 字节并检查魔数（不依赖 Buffer/atob，前后端通用）。 */
export function detectVisionImageMimeFromBase64(base64: string): VisionImageMime | null {
  const clean = base64.replace(/\s+/g, '').slice(0, 16);
  if (clean.length < 4) return null;
  const out: number[] = [];
  for (let i = 0; i + 3 < clean.length; i += 4) {
    const a = B64_CHARS.indexOf(clean[i]);
    const b = B64_CHARS.indexOf(clean[i + 1]);
    const c = clean[i + 2] === '=' ? -1 : B64_CHARS.indexOf(clean[i + 2]);
    const d = clean[i + 3] === '=' ? -1 : B64_CHARS.indexOf(clean[i + 3]);
    if (a < 0 || b < 0) return null;
    out.push((a << 2) | (b >> 4));
    if (c >= 0) out.push(((b & 15) << 4) | (c >> 2));
    if (d >= 0) out.push(((c & 3) << 6) | d);
  }
  return detectVisionImageMimeFromBytes(new Uint8Array(out));
}

export function normalizeVisionImageMime(mimeType?: string, bytes?: Uint8Array): VisionImageMime | null {
  if (bytes && bytes.length >= 3) {
    return detectVisionImageMimeFromBytes(bytes);
  }
  const lower = (mimeType ?? '').trim().toLowerCase().split(';')[0];
  if (lower === 'image/png') return 'image/png';
  if (lower === 'image/jpeg' || lower === 'image/jpg') return 'image/jpeg';
  return null;
}

export function formatAttachmentSize(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function getAttachmentExtLabel(name?: string): string {
  const ext = fileExtLower(name);
  return ext ? ext.slice(1).toUpperCase().slice(0, 6) : 'FILE';
}

export function sanitizeAttachmentFileName(raw?: string): string {
  const base = (raw ?? 'attachment').trim().replace(/^.*[/\\]/, '');
  const cleaned = base
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120);
  return cleaned || 'attachment';
}

function normPath(raw?: string): string {
  return raw ? raw.trim().replace(/\\/g, '/') : '';
}

export interface AttachmentLlmBlocks {
  textNotes: string[];
  images: Array<{ type: 'image'; data: string; mimeType: VisionImageMime }>;
}

/**
 * 将用户附件转换为大模型可消费的文本引导块与视觉图像块：
 * - 视觉图像严格限定为 `image/png` / `image/jpeg`（并结合魔数兜底），杜绝 webp 等导致 API 报错。
 * - 文本文件（html/txt 等）输出纯文本或摘要 + 文件路径，明确引导 AI 用 `read_file` / `edit_file` / `write_file`。
 * - 其他文件（psd 等）仅输出元数据与文件路径，明确引导 AI 用读写/脚本/MCP 工具按路径处理。
 */
export function buildAttachmentLlmBlocks(
  attachments: ChatAttachment[] | undefined,
  supportsImage: boolean,
): AttachmentLlmBlocks {
  const textNotes: string[] = [];
  const images: Array<{ type: 'image'; data: string; mimeType: VisionImageMime }> = [];
  if (!Array.isArray(attachments) || attachments.length === 0) {
    return { textNotes, images };
  }

  for (const att of attachments) {
    if (!att || typeof att !== 'object') continue;

    if (att.kind === 'image') {
      const pathStr = normPath(att.path);
      const name = att.name || '未命名图片';
      const detectedMime = att.data
        ? (detectVisionImageMimeFromBase64(att.data) ?? normalizeVisionImageMime(att.mimeType))
        : null;

      if (supportsImage && att.data && detectedMime) {
        images.push({ type: 'image', data: att.data, mimeType: detectedMime });
        if (pathStr) {
          const convNote = att.convertedFrom ? `（已自动由 ${att.convertedFrom} 转为 ${detectedMime}）` : '';
          textNotes.push(`[附件图片] 文件名: ${name}${convNote} | 本地路径: ${pathStr}`);
        }
      } else if (!supportsImage) {
        const parts = [`[附件图片] 文件名: ${name}`];
        if (pathStr) parts.push(`本地路径: ${pathStr}`);
        textNotes.push(`${parts.join(' | ')}\n（当前模型未开启视觉输入，无法直接查看图片像素；如需读取或导入工程请使用本地路径或工具。）`);
      } else {
        const parts = [`[附件图片] 文件名: ${name}`, `原格式: ${att.mimeType || '未知'}`];
        if (pathStr) parts.push(`本地路径: ${pathStr}`);
        textNotes.push(`${parts.join(' | ')}\n（该图片格式不是 PNG/JPEG 且未能自动转换，已跳过图像直传，请按路径或工具处理。）`);
      }
      continue;
    }

    if (att.kind === 'text') {
      const pathStr = normPath(att.path);
      const sizeStr = formatAttachmentSize(att.size);
      const meta = [
        `[附件文本文件] 文件名: ${att.name}`,
        sizeStr ? `大小: ${sizeStr}` : '',
        pathStr ? `本地路径: ${pathStr}` : '',
      ].filter(Boolean).join(' | ');

      const lines = [meta];
      if (pathStr) {
        lines.push(`提示：已转为纯文本附件；如需读取完整内容、分段查阅或修改，请调用 read_file / edit_file / write_file 工具操作路径 \`${pathStr}\`。`);
      } else {
        lines.push('提示：已转为纯文本附件，以下为提取的纯文本内容。');
      }

      if (typeof att.textContent === 'string' && att.textContent.length > 0) {
        const overLimit = Boolean(att.truncated) || att.textContent.length > MAX_INLINE_TEXT_CHARS;
        if (!overLimit) {
          lines.push('```text\n' + att.textContent + '\n```');
        } else {
          const preview = att.textContent.slice(0, MAX_PREVIEW_TEXT_CHARS);
          lines.push('```text\n' + preview + '\n...(已截断)\n```');
          if (pathStr) {
            lines.push(`（正文较长，已截断；请使用 \`read_file\` 按行读取 \`${pathStr}\` 获取完整内容。）`);
          }
        }
      } else if (pathStr) {
        lines.push(`（未内联正文，请直接调用 \`read_file\` 读取 \`${pathStr}\`。）`);
      }

      textNotes.push(lines.join('\n'));
      continue;
    }

    if (att.kind === 'file') {
      const pathStr = normPath(att.path);
      const sizeStr = formatAttachmentSize(att.size);
      const extLabel = getAttachmentExtLabel(att.name);
      const meta = [
        `[附件文件] 文件名: ${att.name}`,
        `类型: ${att.mimeType || extLabel}`,
        sizeStr ? `大小: ${sizeStr}` : '',
        pathStr ? `本地路径: ${pathStr}` : '',
      ].filter(Boolean).join(' | ');

      const guidance = pathStr
        ? `提示：该文件为非图片/非纯文本格式，仅提供路径，未内联内容。请根据需要引导或调用读写工具、终端命令（run_terminal）或 MCP 工具按路径 \`${pathStr}\` 读取、解析或处理。`
        : '提示：该文件为非图片/非纯文本格式（当前浏览器环境未能获取本地磁盘路径），如需读取请使用 list_dir / search_files 在工作区定位，或通过 ask_user 向用户确认文件路径。';

      textNotes.push(`${meta}\n${guidance}`);
    }
  }

  return { textNotes, images };
}
