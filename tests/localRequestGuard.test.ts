import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { isLoopbackHostname, localRequestRejection } from '../src/desktop/requestGuard';
import { startDesktopServer } from '../src/desktop/localServer';

describe('本机服务跨站请求防护', () => {
  it('识别回环主机名', () => {
    for (const h of ['localhost', 'app.localhost', '127.0.0.1', '127.1.2.3', '[::1]', '::1']) expect(isLoopbackHostname(h)).toBe(true);
    for (const h of ['evil.example', '127.0.0.1.evil.example', 'localhost.evil', '10.0.0.1', '0.0.0.0']) expect(isLoopbackHostname(h)).toBe(false);
  });

  it('拒绝非回环 Host、跨站 Origin、null Origin 与跨站子资源请求', () => {
    expect(localRequestRejection({ host: 'evil.example:5178' })).toBe('forbidden host');
    expect(localRequestRejection({ host: '127.0.0.1:5178', origin: 'http://evil.example' })).toBe('forbidden origin');
    expect(localRequestRejection({ host: '127.0.0.1:5178', origin: 'null' })).toBe('forbidden origin');
    expect(localRequestRejection({ host: 'localhost:5178', 'sec-fetch-site': 'cross-site' })).toBe('cross-site request blocked');
  });

  it('放行本机页面与本机进程的请求', () => {
    expect(localRequestRejection({ host: '127.0.0.1:5178', origin: 'http://127.0.0.1:5178' })).toBeNull();
    expect(localRequestRejection({ host: 'localhost:5179', origin: 'http://localhost:5179', 'sec-fetch-site': 'same-origin' })).toBeNull();
    expect(localRequestRejection({ host: '127.0.0.1:5178' })).toBeNull();
    expect(localRequestRejection({})).toBeNull();
  });
});

const tempDirs: string[] = [];
const prevEnv = process.env.BONESTUDIO_PROJECTS;
afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
  if (prevEnv === undefined) delete process.env.BONESTUDIO_PROJECTS;
  else process.env.BONESTUDIO_PROJECTS = prevEnv;
});

function request(port: number, path: string, headers: Record<string, string>, method = 'GET', body?: string) {
  return new Promise<{ status: number; body: string }>((done, fail) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => done({ status: res.statusCode ?? 0, body: data }));
    });
    req.on('error', fail);
    if (body) req.write(body);
    req.end();
  });
}

describe('桌面本地服务：跨站防护与符号链接越界', () => {
  it('跨站 POST 被拒绝且不产生副作用；符号链接不能读出工作区外文件', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bs-guard-'));
    tempDirs.push(root);
    const distDir = join(root, 'dist');
    const userDataDir = join(root, 'userData');
    const wsDir = join(root, 'workspace');
    for (const d of [distDir, userDataDir, wsDir]) mkdirSync(d, { recursive: true });
    writeFileSync(join(distDir, 'index.html'), '<html>ok</html>');
    writeFileSync(join(distDir, 'app.js'), 'console.log(1)');
    process.env.BONESTUDIO_PROJECTS = wsDir;
    const secret = join(root, 'outside-secret.json');
    writeFileSync(secret, '{"secret":true}');
    symlinkSync(secret, join(wsDir, 'leak.json'));
    writeFileSync(join(wsDir, 'inside.json'), '{"ok":true}');

    const handle = await startDesktopServer({
      distDir, samplesDir: null,
      mcpServerPath: join(root, 'missing.js'), skillPath: join(root, 'SKILL.md'),
      userDataDir, execPath: process.execPath, isPackaged: false, appRoot: root,
    });
    try {
      const ok = await request(handle.port, '/api/workspace', {});
      expect(ok.status).toBe(200);

      const cross = await request(handle.port, '/api/workspace', {
        Origin: 'http://evil.example', 'Content-Type': 'text/plain',
      }, 'POST', JSON.stringify({ dir: join(root, 'hijacked') }));
      expect(cross.status).toBe(403);
      const after = JSON.parse((await request(handle.port, '/api/workspace', {})).body) as { workspaceDir: string };
      expect(after.workspaceDir).toBe(wsDir);

      const rebind = await request(handle.port, '/api/agent/config', { Host: 'evil.example' });
      expect(rebind.status).toBe(403);

      expect((await request(handle.port, '/aiprojects/inside.json', {})).status).toBe(200);
      const leak = await request(handle.port, '/aiprojects/leak.json', {});
      expect(leak.body).not.toContain('secret');
      expect(leak.status).toBe(404);
    } finally {
      await handle.close();
    }
  });
});
