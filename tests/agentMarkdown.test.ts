import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentRouter } from '../src/agent/httpRoutes';
import { extractImagePathsFromToolOutput } from '../src/agent/runtime';
import {
  parseTableAlignment,
  resolveMarkdownImageSrc,
  splitTableCells,
} from '../src/plugins/builtin/aiAgent/SimpleMarkdown';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAADklEQVQIW2NgQAX/GSAAAgwBAQ0pZ6MAAAAASUVORK5CYII=',
  'base64',
);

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

function invokeRouter(
  router: ReturnType<typeof createAgentRouter>,
  method: string,
  fullUrl: string,
): Promise<{ handled: boolean; status: number; headers: Record<string, string>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter() as IncomingMessage;
    req.method = method;
    req.url = fullUrl;

    const headers: Record<string, string> = {};
    const chunks: Buffer[] = [];
    const res = new EventEmitter() as unknown as ServerResponse & { statusCode: number };
    res.statusCode = 200;
    res.setHeader = (name: string, value: string | number | readonly string[]) => {
      headers[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
      return res;
    };
    res.end = ((chunk?: unknown) => {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      resolve({
        handled: true,
        status: res.statusCode,
        headers,
        body: Buffer.concat(chunks),
      });
      return res;
    }) as ServerResponse['end'];

    const urlPath = fullUrl.split('?')[0];
    void router.handleRequest(req, res, urlPath).then((handled) => {
      if (!handled) {
        resolve({ handled: false, status: res.statusCode, headers, body: Buffer.concat(chunks) });
      }
    }, reject);
  });
}

describe('SimpleMarkdown 纯函数解析与图片路径校验', () => {
  it('resolves safe image sources and rejects unsafe or non-image local paths', () => {
    expect(resolveMarkdownImageSrc('https://example.com/a.png')).toBe('https://example.com/a.png');
    expect(resolveMarkdownImageSrc('http://127.0.0.1:5178/api/agent/image?path=a.png')).toBe(
      'http://127.0.0.1:5178/api/agent/image?path=a.png',
    );
    expect(resolveMarkdownImageSrc('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
    expect(resolveMarkdownImageSrc('/aiprojects/fox/preview.png')).toBe('/aiprojects/fox/preview.png');

    expect(resolveMarkdownImageSrc('renders/idle.png')).toBe('/api/agent/image?path=renders%2Fidle.png');
    expect(resolveMarkdownImageSrc('file:///D:/work/demo.webp "预览图"')).toBe(
      '/api/agent/image?path=D%3A%2Fwork%2Fdemo.webp',
    );
    expect(resolveMarkdownImageSrc('<preview.jpg?v=2>')).toBe('/api/agent/image?path=preview.jpg%3Fv%3D2');

    expect(resolveMarkdownImageSrc('javascript:alert(1)')).toBeNull();
    expect(resolveMarkdownImageSrc('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(resolveMarkdownImageSrc('src/agent/runtime.ts')).toBeNull();
  });

  it('splits table cells with escaped pipes and parses GFM alignment rows', () => {
    expect(splitTableCells('| 动画 | 时长 | 循环 |')).toEqual(['动画', '时长', '循环']);
    expect(splitTableCells('| a \\| b | `idle` |')).toEqual(['a | b', '`idle`']);

    expect(parseTableAlignment('|---|---|---|')).toEqual([undefined, undefined, undefined]);
    expect(parseTableAlignment('|:---|:---:|---:|')).toEqual(['left', 'center', 'right']);
    expect(parseTableAlignment('| not | table |')).toBeNull();
    expect(parseTableAlignment('plain text')).toBeNull();
  });
});

describe('工具输出图片提取与 /api/agent/image 安全接口', () => {
  it('extracts existing local image paths from tool JSON output', () => {
    const ws = makeTempDir('bs-tool-img-');
    const pngPath = join(ws, 'frame_0.png');
    writeFileSync(pngPath, TINY_PNG);

    const jsonOut = JSON.stringify({
      ok: true,
      out: 'frame_0.png',
      nested: { frameOut: pngPath, missing: 'nope.png', script: 'index.ts' },
    });
    const imgs = extractImagePathsFromToolOutput(jsonOut, ws);
    expect(imgs).toHaveLength(1);
    expect(imgs[0].mimeType).toBe('image/png');
    expect(imgs[0].url).toBe(`/api/agent/image?path=${encodeURIComponent(pngPath)}`);
  });

  it('serves allowed images via /api/agent/image and rejects non-images or missing files', async () => {
    const dataDir = makeTempDir('bs-img-data-');
    const ws = makeTempDir('bs-img-ws-');
    const pngPath = join(ws, 'preview.png');
    const txtPath = join(ws, 'secret.json');
    writeFileSync(pngPath, TINY_PNG);
    writeFileSync(txtPath, '{"ok":true}');

    const router = createAgentRouter({
      dataDir,
      resolver: {
        getMcpServerPath: () => join(ws, 'noop-mcp.mjs'),
        getProjectsDir: () => ws,
        getAppRoot: () => ws,
        getExecPath: () => process.execPath,
        isPackaged: () => false,
      },
      getDefaultWorkspaceRoot: () => ws,
    });

    const okRel = await invokeRouter(router, 'GET', '/api/agent/image?path=preview.png');
    expect(okRel.status).toBe(200);
    expect(okRel.headers['content-type']).toBe('image/png');
    expect(okRel.body.equals(TINY_PNG)).toBe(true);

    const fileUri = `file:///${pngPath.replace(/\\/g, '/')}`;
    const okFileUri = await invokeRouter(
      router,
      'GET',
      `/api/agent/image?path=${encodeURIComponent(fileUri)}`,
    );
    expect(okFileUri.status).toBe(200);
    expect(okFileUri.body.equals(TINY_PNG)).toBe(true);

    const forbidden = await invokeRouter(router, 'GET', '/api/agent/image?path=secret.json');
    expect(forbidden.status).toBe(403);

    const missing = await invokeRouter(router, 'GET', '/api/agent/image?path=missing.png');
    expect(missing.status).toBe(404);

    await router.dispose();
  });
});
