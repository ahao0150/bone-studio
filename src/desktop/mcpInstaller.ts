/**
 * 桌面端零依赖 AI-MCP 引擎管理：
 *   - resolveMcpRuntime: 打包模式下通过 `ELECTRON_RUN_AS_NODE=1` 复用随包自带的 Electron Node 运行时，用户无需单独安装 Node.js
 *   - runMcpSelfCheck:   拉起 stdio MCP 进程并验证 initialize + tools/list + project_list
 *   - installMcpForClient: 一键写入 Cursor / Claude Code / Codex 的 Skill 与 MCP 配置并执行自检
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { summarizeStderr, takeJsonLines } from '../../tools/mcpInfoCore';

export type McpClientId = 'cursor' | 'claude' | 'codex';

export interface McpRuntimeOptions {
  isPackaged: boolean;
  execPath: string;
  mcpServerPath: string;
  skillPath: string;
  projectsDir: string;
  cwd: string;
}

export interface McpRuntimeSpec {
  command: string;
  args: string[];
  env: Record<string, string>;
  zeroDep: boolean;
}

export interface McpToolInfo {
  name: string;
  description: string;
}

export interface McpSelfCheckResult {
  ok: boolean;
  tools: McpToolInfo[];
  toolCount: number;
  projectCount: number | null;
  projectsDir: string;
  latencyMs: number;
  error: string | null;
}

export interface McpInstallResult {
  ok: boolean;
  client: McpClientId;
  skillFile: string;
  configFile: string;
  method: string;
  selfCheck: McpSelfCheckResult;
  error: string | null;
}

const normalizeForward = (p: string): string => p.replace(/\\/g, '/');

export function resolveMcpRuntime(opts: McpRuntimeOptions): McpRuntimeSpec {
  const server = normalizeForward(opts.mcpServerPath);
  const projects = normalizeForward(opts.projectsDir);
  if (opts.isPackaged) {
    return {
      command: normalizeForward(opts.execPath),
      args: [server],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        BONESTUDIO_PROJECTS: projects,
      },
      zeroDep: true,
    };
  }
  return {
    command: 'node',
    args: [server],
    env: {
      BONESTUDIO_PROJECTS: projects,
    },
    zeroDep: false,
  };
}

export function runMcpSelfCheck(opts: McpRuntimeOptions): Promise<McpSelfCheckResult> {
  const startedAt = Date.now();
  if (!existsSync(opts.mcpServerPath)) {
    return Promise.resolve({
      ok: false,
      tools: [],
      toolCount: 0,
      projectCount: null,
      projectsDir: opts.projectsDir,
      latencyMs: Date.now() - startedAt,
      error: `未找到 MCP Server 入口文件：${opts.mcpServerPath}`,
    });
  }
  const runtime = resolveMcpRuntime(opts);
  const spawnCmd = opts.isPackaged ? opts.execPath : process.execPath;
  const spawnEnv: NodeJS.ProcessEnv = { ...process.env, BONESTUDIO_PROJECTS: opts.projectsDir };
  if (opts.isPackaged) spawnEnv.ELECTRON_RUN_AS_NODE = '1';
  else delete spawnEnv.ELECTRON_RUN_AS_NODE;

  return new Promise((done) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let tools: McpToolInfo[] | null = null;
    let projectCount: number | null = null;
    let projectsDir = opts.projectsDir;

    const finish = (partial: Omit<McpSelfCheckResult, 'latencyMs'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill(); } catch { /* gone */ }
      done({ ...partial, latencyMs: Date.now() - startedAt });
    };

    const spawnCwd = existsSync(opts.projectsDir) ? opts.projectsDir : dirname(opts.mcpServerPath);
    const child = spawn(spawnCmd, runtime.args, {
      cwd: spawnCwd,
      env: spawnEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    });

    const timer = setTimeout(() => finish({
      ok: false,
      tools: tools ?? [],
      toolCount: tools?.length ?? 0,
      projectCount,
      projectsDir,
      error: `自检超时（15s 内未完整返回 tools/list 与 project_list）${stderr ? `\n${summarizeStderr(stderr)}` : ''}`,
    }), 15000);

    child.on('error', (e) => finish({
      ok: false,
      tools: [],
      toolCount: 0,
      projectCount: null,
      projectsDir,
      error: `无法启动 ${spawnCmd}: ${e.message}`,
    }));
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
    child.on('exit', (code, signal) => finish({
      ok: false,
      tools: tools ?? [],
      toolCount: tools?.length ?? 0,
      projectCount,
      projectsDir,
      error: `MCP 进程提前退出（code ${code ?? signal}）${stderr ? `\n${summarizeStderr(stderr)}` : ''}`,
    }));

    child.stdout.on('data', (chunk: Buffer) => {
      const { messages, rest } = takeJsonLines(stdout + chunk.toString('utf8'));
      stdout = rest;
      for (const msg of messages as Array<{
        id?: number;
        result?: {
          tools?: McpToolInfo[];
          content?: Array<{ text?: string }>;
          isError?: boolean;
        };
        error?: { message?: string };
      }>) {
        if (msg.id === 2) {
          if (msg.result?.tools) {
            tools = msg.result.tools.map((t) => ({ name: t.name, description: t.description }));
          } else {
            finish({
              ok: false,
              tools: [],
              toolCount: 0,
              projectCount: null,
              projectsDir,
              error: `tools/list 返回错误：${msg.error?.message ?? JSON.stringify(msg)}`,
            });
            return;
          }
        }
        if (msg.id === 3) {
          if (msg.error) {
            finish({
              ok: false,
              tools: tools ?? [],
              toolCount: tools?.length ?? 0,
              projectCount: null,
              projectsDir,
              error: `project_list 返回错误：${msg.error.message ?? JSON.stringify(msg.error)}`,
            });
            return;
          }
          try {
            const payload = JSON.parse(msg.result?.content?.[0]?.text ?? '{}') as {
              dir?: string;
              projects?: unknown[];
            };
            if (payload.dir) projectsDir = payload.dir;
            if (Array.isArray(payload.projects)) projectCount = payload.projects.length;
          } catch { /* keep defaults */ }
        }
        if (tools !== null && projectCount !== null) {
          finish({
            ok: true,
            tools,
            toolCount: tools.length,
            projectCount,
            projectsDir,
            error: null,
          });
          return;
        }
      }
    });

    child.stdin.on('error', () => { /* exit handler reports */ });
    const reqs = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'bone-studio-desktop', version: '1.0.0' } } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'project_list', arguments: {} } }),
    ];
    child.stdin.write(reqs.join('\n') + '\n');
  });
}

function mergeJsonMcp(file: string, spec: McpRuntimeSpec): void {
  let data: { mcpServers?: Record<string, unknown>; [key: string]: unknown } = {};
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') data = parsed;
    } catch {
      data = {};
    }
  }
  data.mcpServers = {
    ...(data.mcpServers && typeof data.mcpServers === 'object' ? data.mcpServers : {}),
    'bone-studio': {
      command: spec.command,
      args: spec.args,
      env: spec.env,
    },
  };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

export async function installMcpForClient(client: McpClientId, opts: McpRuntimeOptions): Promise<McpInstallResult> {
  const home = homedir();
  const spec = resolveMcpRuntime(opts);
  const skillRelDir = client === 'cursor' ? '.cursor' : client === 'claude' ? '.claude' : '.codex';
  const skillFile = join(home, skillRelDir, 'skills', 'bonestudio-mcp', 'SKILL.md');

  let configFile = '';
  let method = 'json';

  try {
    if (!existsSync(opts.skillPath)) {
      throw new Error(`找不到内置 Skill 文档：${opts.skillPath}`);
    }
    mkdirSync(dirname(skillFile), { recursive: true });
    copyFileSync(opts.skillPath, skillFile);

    if (client === 'cursor') {
      configFile = join(home, '.cursor', 'mcp.json');
      mergeJsonMcp(configFile, spec);
      method = 'cursor-global-json';
    } else if (client === 'claude') {
      configFile = join(home, '.claude.json');
      const probe = spawnSync('claude', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32', windowsHide: true });
      if (probe.status === 0) {
        spawnSync('claude', ['mcp', 'remove', 'bone-studio', '-s', 'user'], { stdio: 'ignore', shell: process.platform === 'win32', windowsHide: true });
        const envFlags: string[] = [];
        for (const [k, v] of Object.entries(spec.env)) envFlags.push('-e', `${k}=${v}`);
        const added = spawnSync(
          'claude',
          ['mcp', 'add', 'bone-studio', '-s', 'user', ...envFlags, '--', spec.command, ...spec.args],
          { encoding: 'utf8', shell: process.platform === 'win32', windowsHide: true },
        );
        if (added.status === 0) {
          method = 'claude-cli';
        } else {
          mergeJsonMcp(configFile, spec);
          method = 'claude-json-fallback';
        }
      } else {
        mergeJsonMcp(configFile, spec);
        method = 'claude-json';
      }
    } else {
      configFile = join(home, '.codex', 'config.toml');
      const old = existsSync(configFile) ? readFileSync(configFile, 'utf8') : '';
      const q = (s: string) => JSON.stringify(s);
      const envLines = Object.entries(spec.env).map(([k, v]) => `${k} = ${q(v)}`).join('\n');
      const block = `[mcp_servers.bone-studio]\ncommand = ${q(spec.command)}\nargs = [${spec.args.map(q).join(', ')}]\n\n[mcp_servers.bone-studio.env]\n${envLines}\n`;
      const stripped = old
        .replace(/\[mcp_servers\.bone-studio(?:\.env)?\][\s\S]*?(?=\n\[(?!mcp_servers\.bone-studio)|$)/g, '')
        .trimEnd();
      mkdirSync(dirname(configFile), { recursive: true });
      writeFileSync(configFile, (stripped ? stripped + '\n\n' : '') + block, 'utf8');
      method = 'codex-toml';
    }

    const selfCheck = await runMcpSelfCheck(opts);
    return {
      ok: selfCheck.ok,
      client,
      skillFile: normalizeForward(skillFile),
      configFile: normalizeForward(configFile),
      method,
      selfCheck,
      error: selfCheck.error,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      client,
      skillFile: normalizeForward(skillFile),
      configFile: normalizeForward(configFile),
      method,
      selfCheck: {
        ok: false,
        tools: [],
        toolCount: 0,
        projectCount: null,
        projectsDir: opts.projectsDir,
        latencyMs: 0,
        error: message,
      },
      error: message,
    };
  }
}
