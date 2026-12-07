import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildAttachmentLlmBlocks,
  classifyFileForAttachment,
  detectVisionImageMimeFromBase64,
  detectVisionImageMimeFromBytes,
  isLikelyPlainText,
  MAX_INLINE_TEXT_CHARS,
  normalizeVisionImageMime,
} from '../src/agent/attachments';
import { createAgentRouter } from '../src/agent/httpRoutes';
import { deriveSessionTitle } from '../src/agent/sessionStore';
import {
  filterMentionItems,
  findMentionTrigger,
  formatMentionToken,
  formatSlotMentionTokens,
  type AgentMentionItem,
} from '../src/plugins/builtin/aiAgent/AgentMentionMenu';

const tempDirs: string[] = [];
const servers: Server[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!;
    srv.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('agent/attachments 分类、视觉魔数检测与模型引导块', () => {
  it('classifies webp/png/jpg as image, html/txt as text, and psd (even with photoshop image mime) as file', () => {
    expect(classifyFileForAttachment('hero.webp', 'image/webp')).toBe('image');
    expect(classifyFileForAttachment('sprite.png', 'image/png')).toBe('image');
    expect(classifyFileForAttachment('ref.JPG', '')).toBe('image');
    expect(classifyFileForAttachment('page.html', 'text/html')).toBe('text');
    expect(classifyFileForAttachment('notes.txt', 'text/plain')).toBe('text');
    expect(classifyFileForAttachment('config.json', 'application/json')).toBe('text');
    expect(classifyFileForAttachment('character.psd', 'image/vnd.adobe.photoshop')).toBe('file');
    expect(classifyFileForAttachment('scene.psb', '')).toBe('file');
    expect(classifyFileForAttachment('rig.dbproj', 'application/octet-stream')).toBe('file');
  });

  it('detects PNG/JPEG magic bytes and rejects WebP disguised as JPEG', () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
    const webpBytes = new TextEncoder().encode('RIFF\x24\x00\x00\x00WEBPVP8 ');

    expect(detectVisionImageMimeFromBytes(pngBytes)).toBe('image/png');
    expect(detectVisionImageMimeFromBytes(jpgBytes)).toBe('image/jpeg');
    expect(detectVisionImageMimeFromBytes(webpBytes)).toBeNull();

    // 即使声明了 image/jpeg，真实字节是 WebP 时也必须返回 null 触发自动转换
    expect(normalizeVisionImageMime('image/jpeg', webpBytes)).toBeNull();
    expect(normalizeVisionImageMime('image/jpg')).toBe('image/jpeg');

    const pngB64 = Buffer.from(pngBytes).toString('base64');
    const webpB64 = Buffer.from(webpBytes).toString('base64');
    expect(detectVisionImageMimeFromBase64(pngB64)).toBe('image/png');
    expect(detectVisionImageMimeFromBase64(webpB64)).toBeNull();
  });

  it('detects plain text vs binary byte buffers', () => {
    expect(isLikelyPlainText(new TextEncoder().encode('hello world\n中文内容\t123'))).toBe(true);
    expect(isLikelyPlainText(new Uint8Array([0x38, 0x42, 0x50, 0x53, 0x00, 0x01]))).toBe(false); // 8BPS (PSD)
  });

  it('builds LLM blocks: PNG passes vision, legacy webp is downgraded safely, html/txt inline+read_file, psd path-only', () => {
    const pngB64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]).toString('base64');
    const webpB64 = Buffer.from('RIFF1234WEBPVP8 ').toString('base64');

    const res = buildAttachmentLlmBlocks(
      [
        { kind: 'image', mimeType: 'image/png', data: pngB64, name: 'a.webp', convertedFrom: 'image/webp', path: 'D:\\art\\a.webp' },
        { kind: 'image', mimeType: 'image/webp', data: webpB64, name: 'legacy.webp' },
        { kind: 'text', name: 'spec.html', textContent: '<h1>角色说明</h1>', path: 'D:\\docs\\spec.html', size: 22 },
        { kind: 'text', name: 'huge.txt', textContent: 'A'.repeat(MAX_INLINE_TEXT_CHARS + 500), truncated: true, path: 'D:\\docs\\huge.txt', size: 20000 },
        { kind: 'file', name: 'hero.psd', mimeType: 'image/vnd.adobe.photoshop', path: 'D:\\art\\hero.psd', size: 2 * 1024 * 1024 },
      ],
      true,
    );

    expect(res.images).toHaveLength(1);
    expect(res.images[0].mimeType).toBe('image/png');
    expect(res.textNotes.some((n) => n.includes('已自动由 image/webp 转为 image/png') && n.includes('D:/art/a.webp'))).toBe(true);
    expect(res.textNotes.some((n) => n.includes('legacy.webp') && n.includes('已跳过图像直传'))).toBe(true);
    expect(res.textNotes.some((n) => n.includes('spec.html') && n.includes('<h1>角色说明</h1>') && n.includes('read_file'))).toBe(true);
    expect(res.textNotes.some((n) => n.includes('huge.txt') && n.includes('已截断') && n.includes('read_file'))).toBe(true);
    expect(res.textNotes.some((n) => n.includes('hero.psd') && n.includes('D:/art/hero.psd') && n.includes('仅提供路径'))).toBe(true);
  });

  it('derives session title from attachment name when prompt text is empty', () => {
    const title = deriveSessionTitle([
      { id: 'u1', role: 'user', createdAt: 1, text: '', attachments: [{ kind: 'file', name: 'hero.psd', path: 'D:/hero.psd' }] },
    ]);
    expect(title).toBe('附件: hero.psd');
  });
});

describe('Agent HTTP /api/agent/attachments/stage', () => {
  it('stages uploaded binary/text files to disk and returns readable absolute path', async () => {
    const dataDir = makeTempDir('bs-agent-stage-');
    const router = createAgentRouter({
      dataDir,
      resolver: {
        getMcpServerPath: () => join(dataDir, 'noop.js'),
        getProjectsDir: () => dataDir,
        getAppRoot: () => dataDir,
        getExecPath: () => process.execPath,
        isPackaged: () => false,
      },
      getDefaultWorkspaceRoot: () => dataDir,
    });

    const srv = createServer((req, res) => {
      const urlPath = (req.url ?? '/').split('?')[0];
      void router.handleRequest(req, res, urlPath).then((handled) => {
        if (!handled) {
          res.statusCode = 404;
          res.end('not found');
        }
      });
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const payload = Buffer.from('8BPS_FAKE_PSD_HEADER', 'utf8');
    const res = await fetch(`http://127.0.0.1:${port}/api/agent/attachments/stage?name=${encodeURIComponent('../hero.psd')}`, {
      method: 'POST',
      body: payload,
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; path: string; size: number };
    expect(json.ok).toBe(true);
    expect(json.size).toBe(payload.length);
    expect(json.path.endsWith('hero.psd')).toBe(true);
    expect(existsSync(json.path)).toBe(true);
    expect(readFileSync(json.path, 'utf8')).toBe('8BPS_FAKE_PSD_HEADER');
    await router.dispose();
  });
});

describe('AgentMentionMenu @ 引用解析与过滤', () => {
  const catalog: AgentMentionItem[] = [
    { kind: 'bone', name: 'root', detail: '根骨骼' },
    { kind: 'bone', name: 'wing_l_bone', detail: '父: root' },
    { kind: 'slot', name: 'wing_l', detail: '属: wing_l_bone · wing_l_img' },
    { kind: 'slot', name: 'head_slot', detail: '属: root · head' },
    { kind: 'animation', name: 'idle', detail: '24 帧' },
    { kind: 'animation', name: 'attack_spin', detail: '36 帧' },
  ];

  it('detects @ trigger at start, after space or punctuation, and ignores email-like tokens', () => {
    expect(findMentionTrigger('@wi', 3)).toEqual({ start: 0, end: 3, query: 'wi' });
    expect(findMentionTrigger('调整 @wing', 8)).toEqual({ start: 3, end: 8, query: 'wing' });
    expect(findMentionTrigger('把，@idle', 7)).toEqual({ start: 2, end: 7, query: 'idle' });
    expect(findMentionTrigger('test@example.com', 16)).toBeNull();
    expect(findMentionTrigger('@wing 后续', 8)).toBeNull();
  });

  it('filters by tab, keyword, and Chinese/English kind prefix', () => {
    expect(filterMentionItems(catalog, 'all', 'wing').map((i) => `${i.kind}:${i.name}`)).toEqual([
      'bone:wing_l_bone',
      'slot:wing_l',
    ]);
    expect(filterMentionItems(catalog, 'slot', 'wing').map((i) => i.name)).toEqual(['wing_l']);
    expect(filterMentionItems(catalog, 'all', '动画:att').map((i) => i.name)).toEqual(['attack_spin']);
    expect(filterMentionItems(catalog, 'all', 'bone:root').map((i) => i.name)).toEqual(['root', 'wing_l_bone']);
    expect(filterMentionItems(catalog, 'animation', '').map((i) => i.name)).toEqual(['idle', 'attack_spin']);
  });

  it('formats mention tokens consistently for bone, slot, animation, and multi-slot stage action', () => {
    expect(formatMentionToken({ kind: 'bone', name: 'root' })).toBe('@[骨骼:root]');
    expect(formatMentionToken({ kind: 'slot', name: 'wing l' })).toBe('@[插槽:wing l]');
    expect(formatMentionToken({ kind: 'animation', name: 'idle' })).toBe('@[动画:idle]');
    expect(formatSlotMentionTokens(['wing_l', 'head_slot'])).toBe('@[插槽:wing_l] @[插槽:head_slot]');
  });
});
