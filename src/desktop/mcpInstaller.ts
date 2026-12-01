/**
 * 桌面端 AI-MCP 引擎管理：
 *   - detectSystemNode:    优先探测本机独立 Node.js（≥18，排除 Electron/BoneStudio 本体），
 *                          让 AI 客户端启动纯 Node 进程而非 BoneStudio.exe，彻底避免退出软件时被 AI 拉起或残留软件进程
 *   - resolveMcpRuntime:   优先系统独立 Node；仅在无可用 Node 时于打包模式回退 `ELECTRON_RUN_AS_NODE=1`（并附带 `--bonestudio-mcp` 守卫标记）
 *   - runMcpSelfCheck:     拉起 stdio MCP 进程并验证 initialize + tools/list + project_list，完成后优雅关闭 stdin 避免残留 .sessions 文件
 *   - installMcpForClient: 一键写入 Cursor / Claude Code / Codex 的 Skill 与 MCP 配置并执行自检
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { summarizeStderr, takeJsonLines } from '../../tools/mcpInfoCore';

export const MCP_LAUNCH_FLAG = '--bonestudio-mcp';
const MIN_NODE_MAJOR = 18;

export type McpClientId = 'cursor' | 'claude' | 'codex';
export type McpRuntimeKind = 'system-node' | 'bundled-electron-node' | 'dev-node';

export interface SystemNodeInfo {
  command: string;
  version: string;
}

export interface McpRuntimeOptions {
  isPackaged: boolean;
  execPath: string;
  mcpServerPath: string;
  skillPath?: string;
  /** 可选：是否额外写入旧版外部 SKILL.md（MCP 2.0 已内置技能，默认 false 无需安装） */
  installExternalSkill?: boolean;
  projectsDir: string;
  cwd: string;
  /** 可选覆盖：测试或调用方显式指定本机独立 Node（null 表示强制模拟无 Node 环境） */
  systemNode?: SystemNodeInfo | null;
}

export interface McpRuntimeSpec {
  command: string;
  args: string[];
  env: Record<string, string>;
  zeroDep: boolean;
  runtimeKind: McpRuntimeKind;
  nodeVersion?: string;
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

const systemNodeCache = new Map<string, SystemNodeInfo | null>();

export function resetSystemNodeCache(): void {
  systemNodeCache.clear();
}

export function parseNodeMajor(versionText: string): number | null {
  const m = versionText.trim().match(/^v?(\d+)\.\d+\.\d+/);
  return m ? Number(m[1]) : null;
}

function isStandaloneNodeBinary(filePath: string, platform: NodeJS.Platform): boolean {
  const base = basename(filePath).toLowerCase();
  return platform === 'win32' ? base === 'node.exe' : base === 'node';
}

function collectSystemNodeCandidates(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: string | null | undefined) => {
    if (!candidate) return;
    const trimmed = candidate.trim().replace(/^"+|"+$/g, '');
    if (!trimmed) return;
    const key = platform === 'win32' ? trimmed.toLowerCase() : trimmed;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(trimmed);
  };

  const binName = platform === 'win32' ? 'node.exe' : 'node';
  const pathVal = env.PATH || env.Path || '';
  for (const dir of pathVal.split(delimiter)) {
    const clean = dir.trim().replace(/^"+|"+$/g, '');
    if (clean) add(join(clean, binName));
  }

  if (platform === 'win32') {
    if (env.NVM_SYMLINK) add(join(env.NVM_SYMLINK, 'node.exe'));
    if (env.FNM_MULTISHELL_PATH) add(join(env.FNM_MULTISHELL_PATH, 'node.exe'));
    add(join(env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'));
    add(join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'nodejs', 'node.exe'));
    add(join(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs', 'nodejs', 'node.exe'));
  } else {
    add('/opt/homebrew/bin/node');
    add('/usr/local/bin/node');
    add('/usr/bin/node');
  }
  return out;
}

/**
 * 探测本机独立 Node.js（≥18），严格排除 Electron / BoneStudio 本体路径，
 * 避免 AI 客户端以 BoneStudio.exe 作为 MCP 宿主进程。
 */
export function detectSystemNode(excludeExecPath?: string): SystemNodeInfo | null {
  const platform = process.platform;
  const excludeNorm = excludeExecPath
    ? (platform === 'win32' ? resolve(excludeExecPath).toLowerCase() : resolve(excludeExecPath))
    : '';
  const cacheKey = `${platform}:${excludeNorm}`;
  if (systemNodeCache.has(cacheKey)) return systemNodeCache.get(cacheKey) ?? null;

  for (const candidate of collectSystemNodeCandidates(process.env, platform)) {
    if (!isStandaloneNodeBinary(candidate, platform)) continue;
    if (!existsSync(candidate)) continue;
    const resolved = platform === 'win32' ? resolve(candidate).toLowerCase() : resolve(candidate);
    if (excludeNorm && resolved === excludeNorm) continue;
    const probe = spawnSync(candidate, ['-v'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      shell: false,
    });
    if (probe.status !== 0) continue;
    const ver = (probe.stdout || '').trim();
    const major = parseNodeMajor(ver);
    if (major !== null && major >= MIN_NODE_MAJOR) {
      const info: SystemNodeInfo = { command: normalizeForward(candidate), version: ver };
      systemNodeCache.set(cacheKey, info);
      return info;
    }
  }

  systemNodeCache.set(cacheKey, null);
  return null;
}

export function resolveMcpRuntime(opts: McpRuntimeOptions): McpRuntimeSpec {
  const server = normalizeForward(opts.mcpServerPath);
  const projects = normalizeForward(opts.projectsDir);
  const args = [server, MCP_LAUNCH_FLAG];
  const systemNode = opts.systemNode !== undefined ? opts.systemNode : detectSystemNode(opts.execPath);

  if (systemNode) {
    return {
      command: normalizeForward(systemNode.command),
      args,
      env: {
        BONESTUDIO_PROJECTS: projects,
      },
      zeroDep: false,
      runtimeKind: 'system-node',
      nodeVersion: systemNode.version,
    };
  }
  if (opts.isPackaged) {
    return {
      command: normalizeForward(opts.execPath),
      args,
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        BONESTUDIO_PROJECTS: projects,
      },
      zeroDep: true,
      runtimeKind: 'bundled-electron-node',
    };
  }
  return {
    command: 'node',
    args,
    env: {
      BONESTUDIO_PROJECTS: projects,
    },
    zeroDep: false,
    runtimeKind: 'dev-node',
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
  const spawnEnv: NodeJS.ProcessEnv = { ...process.env };
  delete spawnEnv.ELECTRON_RUN_AS_NODE;
  Object.assign(spawnEnv, runtime.env);
  let spawnCmd = runtime.command;
  if (runtime.runtimeKind === 'dev-node') {
    spawnCmd = process.execPath;
    // 在 dev 桌面模式（process.execPath 为 electron.exe）下必须强制以 Node 模式运行，绝不弹 GUI
    if (process.versions.electron) spawnEnv.ELECTRON_RUN_AS_NODE = '1';
  }

  return new Promise((done) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let tools: McpToolInfo[] | null = null;
    let projectCount: number | null = null;
    let projectsDir = opts.projectsDir;

    const spawnCwd = existsSync(opts.projectsDir) ? opts.projectsDir : dirname(opts.mcpServerPath);
    const child = spawn(spawnCmd, runtime.args, {
      cwd: spawnCwd,
      env: spawnEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    });

    const finish = (partial: Omit<McpSelfCheckResult, 'latencyMs'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const result: McpSelfCheckResult = { ...partial, latencyMs: Date.now() - startedAt };
      // 先优雅关闭 stdin，让 server.ts 走 process.stdin.on('end') -> session.close() 清理 .sessions 文件；超时再兜底强杀
      if (child.exitCode !== null || child.signalCode !== null) {
        done(result);
        return;
      }
      let resolved = false;
      const finalize = () => {
        if (resolved) return;
        resolved = true;
        clearTimeout(killTimer);
        done(result);
      };
      const killTimer = setTimeout(() => {
        try { child.kill(); } catch { /* gone */ }
        finalize();
      }, 600);
      killTimer.unref?.();
      child.once('close', finalize);
      try { child.stdin.end(); } catch {
        try { child.kill(); } catch { /* gone */ }
        finalize();
      }
    };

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
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'bone-studio-desktop', version: '1.0.3' } } }),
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
  let skillFile = '';

  let configFile = '';
  let method = 'json';

  try {
    // MCP 2.0 已内置完整技能（instructions + skill_guide + resources + prompts），仅在显式要求时写入外部 SKILL.md
    if (opts.installExternalSkill && opts.skillPath && existsSync(opts.skillPath)) {
      const target = join(home, skillRelDir, 'skills', 'bonestudio-mcp', 'SKILL.md');
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(opts.skillPath, target);
      skillFile = normalizeForward(target);
    }

    if (client === 'cursor') {
      configFile = join(home, '.cursor', 'mcp.json');
      mergeJsonMcp(configFile, spec);
      method = 'cursor-global-json';
    } else if (client === 'claude') {
      configFile = join(home, '.claude.json');
      const probe = spawnSync('claude', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32', windowsHide: true });
      if (probe.status === 0) {
        const quoteWinArg = (val: string) => (process.platform === 'win32' && /[\s"&|<>^]/.test(val) ? `"${val.replace(/"/g, '\\"')}"` : val);
        spawnSync('claude', ['mcp', 'remove', 'bone-studio', '-s', 'user'], { stdio: 'ignore', shell: process.platform === 'win32', windowsHide: true });
        const envFlags: string[] = [];
        for (const [k, v] of Object.entries(spec.env)) envFlags.push('-e', quoteWinArg(`${k}=${v}`));
        const added = spawnSync(
          'claude',
          ['mcp', 'add', 'bone-studio', '-s', 'user', ...envFlags, '--', quoteWinArg(spec.command), ...spec.args.map(quoteWinArg)],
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
