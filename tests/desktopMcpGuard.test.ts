import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import http from 'node:http';
import {
  MCP_LAUNCH_FLAG,
  detectSystemNode,
  parseNodeMajor,
  resetSystemNodeCache,
  resolveMcpRuntime,
  runMcpSelfCheck,
} from '../src/desktop/mcpInstaller';
import { startDesktopServer } from '../src/desktop/localServer';
import { agentPrompt, mcpSnippets } from '../src/ai/mcpSetup';
import { clearEditorState, editorStatePath, writeEditorState } from '../src/mcp/session';
import { desktopRuntimeUrl } from '../src/mcp/workspace';

const require = createRequire(import.meta.url);
const { MCP_FLAG, isMcpLaunchArgv } = require('../tools/desktop/launchGuard.cjs') as {
  MCP_FLAG: string;
  isMcpLaunchArgv: (argv: string[], knownMcpServerPath?: string) => boolean;
};

const ROOT = resolve(__dirname, '..');
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  resetSystemNodeCache();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

describe('tools/desktop/launchGuard.cjs: 拦截误以 GUI 模式启动的 MCP 调用', () => {
  it('识别显式标记与各类 MCP 入口脚本路径（兼容旧配置）', () => {
    expect(MCP_FLAG).toBe(MCP_LAUNCH_FLAG);
    expect(isMcpLaunchArgv(['BoneStudio.exe', '--bonestudio-mcp'])).toBe(true);
    expect(isMcpLaunchArgv(['BoneStudio.exe', '--mcp-server'])).toBe(true);
    expect(isMcpLaunchArgv(['BoneStudio.exe', '--bonestudio-mcp=1'])).toBe(true);
    expect(isMcpLaunchArgv([
      'C:\\Users\\Alice\\AppData\\Local\\Programs\\BoneStudio\\BoneStudio.exe',
      'C:/Users/Alice/AppData/Local/Programs/BoneStudio/resources/mcp/server.js',
    ])).toBe(true);
    expect(isMcpLaunchArgv([
      'C:\\Users\\Alice\\AppData\\Local\\Programs\\BoneStudio\\BoneStudio.exe',
      '"C:\\Users\\Alice\\AppData\\Local\\Programs\\BoneStudio\\resources\\mcp\\server.js"',
    ])).toBe(true);
    expect(isMcpLaunchArgv(['electron.exe', 'tools/desktop/main.cjs', 'dist-mcp/server.js'])).toBe(true);
    expect(isMcpLaunchArgv(['BoneStudio.exe', 'D:/custom/entry.mjs'], 'D:\\custom\\entry.mjs')).toBe(true);
  });

  it('不误伤正常双击或拖入工程文件启动桌面软件', () => {
    expect(isMcpLaunchArgv(['BoneStudio.exe'])).toBe(false);
    expect(isMcpLaunchArgv(['BoneStudio.exe', 'D:\\projects\\hero.dbproj'])).toBe(false);
    expect(isMcpLaunchArgv(['BoneStudio.exe', '--allow-file-access-from-files'])).toBe(false);
    expect(isMcpLaunchArgv(['electron.exe', 'tools/desktop/main.cjs'])).toBe(false);
  });

  it('main.cjs 顶层在加载 Electron 之前直接拒绝 MCP 参数并退出码 1', () => {
    const mainCjs = join(ROOT, 'tools', 'desktop', 'main.cjs');
    const rLegacy = spawnSync(
      process.execPath,
      [mainCjs, 'C:/Users/Alice/AppData/Local/Programs/BoneStudio/resources/mcp/server.js'],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(rLegacy.status).toBe(1);
    expect(rLegacy.stderr).toContain('Refusing to launch desktop GUI for an MCP server invocation');

    const rFlag = spawnSync(
      process.execPath,
      [mainCjs, MCP_LAUNCH_FLAG],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(rFlag.status).toBe(1);
    expect(rFlag.stderr).toContain('Refusing to launch desktop GUI for an MCP server invocation');
  });
});

describe('src/desktop/mcpInstaller.ts: 优先独立 Node 解耦 + 优雅关闭自检', () => {
  const baseOpts = {
    isPackaged: true,
    execPath: 'C:\\Users\\Alice\\AppData\\Local\\Programs\\BoneStudio\\BoneStudio.exe',
    mcpServerPath: 'C:\\Users\\Alice\\AppData\\Local\\Programs\\BoneStudio\\resources\\mcp\\server.js',
    skillPath: 'C:\\Users\\Alice\\AppData\\Local\\Programs\\BoneStudio\\resources\\mcp\\SKILL.md',
    projectsDir: 'D:\\BoneWorkspace',
    cwd: 'D:\\BoneWorkspace',
  };

  it('存在系统独立 Node 时，打包版优先使用 node 而非 BoneStudio.exe，且不依赖 ELECTRON_RUN_AS_NODE', () => {
    const spec = resolveMcpRuntime({
      ...baseOpts,
      systemNode: { command: 'C:\\Program Files\\nodejs\\node.exe', version: 'v24.19.0' },
    });
    expect(spec.runtimeKind).toBe('system-node');
    expect(spec.zeroDep).toBe(false);
    expect(spec.command).toBe('C:/Program Files/nodejs/node.exe');
    expect(spec.args).toEqual([
      'C:/Users/Alice/AppData/Local/Programs/BoneStudio/resources/mcp/server.js',
      MCP_LAUNCH_FLAG,
    ]);
    expect(spec.env).toEqual({ BONESTUDIO_PROJECTS: 'D:/BoneWorkspace' });
    expect(spec.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });

  it('无系统 Node 时，打包版回退随包运行时并强制附带 --bonestudio-mcp 守卫标记', () => {
    const spec = resolveMcpRuntime({
      ...baseOpts,
      systemNode: null,
    });
    expect(spec.runtimeKind).toBe('bundled-electron-node');
    expect(spec.zeroDep).toBe(true);
    expect(spec.command).toBe('C:/Users/Alice/AppData/Local/Programs/BoneStudio/BoneStudio.exe');
    expect(spec.args).toEqual([
      'C:/Users/Alice/AppData/Local/Programs/BoneStudio/resources/mcp/server.js',
      MCP_LAUNCH_FLAG,
    ]);
    expect(spec.env).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
      BONESTUDIO_PROJECTS: 'D:/BoneWorkspace',
    });
  });

  it('parseNodeMajor 与 detectSystemNode 正确解析版本并排除软件本体路径', () => {
    expect(parseNodeMajor('v24.19.0\n')).toBe(24);
    expect(parseNodeMajor('v18.0.0')).toBe(18);
    expect(parseNodeMajor('invalid')).toBeNull();

    const detected = detectSystemNode(baseOpts.execPath);
    expect(detected).not.toBeNull();
    expect(detected!.command.toLowerCase()).not.toContain('bonestudio.exe');
    expect(parseNodeMajor(detected!.version)).toBeGreaterThanOrEqual(18);
  });

  it('runMcpSelfCheck 完成后通过关闭 stdin 优雅退出，不残留 .sessions 文件', async () => {
    const dir = makeTempDir('bs-selfcheck-');
    const sessions = join(dir, '.sessions');
    const stubServer = join(dir, 'stub-mcp-server.mjs');
    // 真实模拟 server.ts 的会话落盘 + stdin end 清理语义
    writeFileSync(stubServer, `
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const projectsDir = process.env.BONESTUDIO_PROJECTS;
const sessDir = join(projectsDir, '.sessions');
mkdirSync(sessDir, { recursive: true });
const sessFile = join(sessDir, process.pid + '-test.json');
writeFileSync(sessFile, JSON.stringify({ id: 'test', pid: process.pid }));
const cleanup = () => { try { rmSync(sessFile, { force: true }); } catch {} };
process.stdin.on('end', () => { cleanup(); process.exit(0); });

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id === 1) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18' } }) + '\\n');
  if (msg.id === 2) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'project_list', description: 'list' }] } }) + '\\n');
  if (msg.id === 3) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 3, result: { content: [{ type: 'text', text: JSON.stringify({ dir: projectsDir, projects: ['a', 'b'] }) }] } }) + '\\n');
});
`, 'utf8');

    const res = await runMcpSelfCheck({
      isPackaged: true,
      execPath: baseOpts.execPath,
      mcpServerPath: stubServer,
      skillPath: join(dir, 'SKILL.md'),
      projectsDir: dir,
      cwd: dir,
      systemNode: { command: process.execPath, version: process.version },
    });

    expect(res.ok).toBe(true);
    expect(res.toolCount).toBe(1);
    expect(res.projectCount).toBe(2);
    expect(existsSync(sessions)).toBe(true);
    expect(readdirSync(sessions)).toEqual([]);
  });
});

describe('src/ai/mcpSetup.ts: 手动配置与提示词同步运行时解耦', () => {
  it('桌面独立 Node 模式输出 node 路径、--bonestudio-mcp 且不含 ELECTRON_RUN_AS_NODE', () => {
    const info = {
      mode: 'desktop' as const,
      repoRoot: 'C:/App/resources',
      serverPath: 'C:/App/resources/mcp/server.js',
      execPath: 'C:/App/BoneStudio.exe',
      runAsNode: false,
      runtimeCommand: 'C:/Program Files/nodejs/node.exe',
      runtimeArgs: ['C:/App/resources/mcp/server.js', MCP_LAUNCH_FLAG],
      runtimeKind: 'system-node' as const,
      projectsDir: 'D:/WS',
      platform: 'win32',
    };
    const cursor = mcpSnippets('cursor', 'windows', 'C:/App/resources', info)[0];
    expect(cursor.text).toContain('"C:/Program Files/nodejs/node.exe"');
    expect(cursor.text).toContain(MCP_LAUNCH_FLAG);
    expect(cursor.text).not.toContain('ELECTRON_RUN_AS_NODE');
    expect(cursor.text).not.toContain('BoneStudio.exe');

    const prompt = agentPrompt({ root: 'C:/App/resources', os: 'windows', editorOrigin: 'http://127.0.0.1:5178', info });
    expect(prompt).toContain('C:/Program Files/nodejs/node.exe');
    expect(prompt).not.toContain('ELECTRON_RUN_AS_NODE');
  });
});

describe('桌面本地服务干净退出与 runtime.json / editor.json 清理', () => {
  it('localServer.close() 在存在活跃 keep-alive 与 SSE 连接时迅速关闭并清理 runtime.json 与 editor.json', async () => {
    const root = makeTempDir('bs-local-close-');
    const distDir = join(root, 'dist');
    const userDataDir = join(root, 'userData');
    const wsDir = join(root, 'workspace');
    mkdirSync(distDir, { recursive: true });
    mkdirSync(userDataDir, { recursive: true });
    mkdirSync(wsDir, { recursive: true });
    writeFileSync(join(distDir, 'index.html'), '<!doctype html><html><body>ok</body></html>', 'utf8');

    const prevEnv = process.env.BONESTUDIO_PROJECTS;
    process.env.BONESTUDIO_PROJECTS = wsDir;
    let sseReq: http.ClientRequest | undefined;
    try {
      const handle = await startDesktopServer({
        distDir,
        samplesDir: null,
        mcpServerPath: join(root, 'missing-server.js'),
        skillPath: join(root, 'SKILL.md'),
        userDataDir,
        execPath: process.execPath,
        isPackaged: false,
        appRoot: root,
      });

      const runtimeFile = join(userDataDir, 'runtime.json');
      expect(existsSync(runtimeFile)).toBe(true);

      writeEditorState(wsDir, { clientId: 'desktop-test', activeTabId: 'tab-1', showingWelcome: false, tabs: [] });
      expect(existsSync(editorStatePath(wsDir))).toBe(true);

      // 建立一个持续保持打开的 SSE 连接 + 一个 keep-alive HTTP 请求
      await new Promise<void>((resolveReady, rejectReady) => {
        const connectTimer = setTimeout(() => rejectReady(new Error('SSE did not connect')), 3000);
        const req = http.get(`${handle.url}/api/live`, (res) => {
          res.once('data', () => { clearTimeout(connectTimer); resolveReady(); });
        });
        sseReq = req;
        req.on('error', () => { /* expected when closed */ });
      });

      const t0 = Date.now();
      await handle.close();
      const elapsed = Date.now() - t0;

      expect(elapsed).toBeLessThan(1200);
      expect(existsSync(runtimeFile)).toBe(false);
      expect(existsSync(editorStatePath(wsDir))).toBe(false);
    } finally {
      sseReq?.destroy();
      if (prevEnv === undefined) delete process.env.BONESTUDIO_PROJECTS;
      else process.env.BONESTUDIO_PROJECTS = prevEnv;
    }
  });

  it('desktopRuntimeUrl 兼容 bone-studio 与 BoneStudio 目录，并跳过已退出 PID 的残留文件', () => {
    const base = makeTempDir('bs-appdata-');
    const dirA = join(base, 'bone-studio');
    const dirB = join(base, 'BoneStudio');
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });

    // 写入已死亡 PID（999999）到 BoneStudio，写入当前存活 PID 到 bone-studio
    writeFileSync(join(dirB, 'runtime.json'), JSON.stringify({
      port: 5199,
      pid: 999999,
      updatedAt: '2026-11-29T20:00:00.000Z',
    }));
    writeFileSync(join(dirA, 'runtime.json'), JSON.stringify({
      port: 5188,
      pid: process.pid,
      updatedAt: '2026-11-29T19:00:00.000Z',
    }));
    expect(desktopRuntimeUrl(base)).toBe('http://127.0.0.1:5188');

    // 若都为死进程则返回 null
    writeFileSync(join(dirA, 'runtime.json'), JSON.stringify({
      port: 5188,
      pid: 999999,
      updatedAt: '2026-11-29T19:00:00.000Z',
    }));
    expect(desktopRuntimeUrl(base)).toBeNull();

    // clearEditorState 清理 editor.json
    const ws = makeTempDir('bs-clear-editor-');
    writeEditorState(ws, { clientId: 'desktop-test', activeTabId: null, showingWelcome: true, tabs: [] });
    expect(existsSync(editorStatePath(ws))).toBe(true);
    clearEditorState(ws);
    expect(existsSync(editorStatePath(ws))).toBe(false);
  });
});
