import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { AgentTool, AgentToolResult } from '@mariozechner/pi-agent-core';
import { Type } from '@mariozechner/pi-ai';

export interface LocalToolMeta {
  isReadOnly: boolean;
  isOutsideWorkspace: (args: Record<string, unknown>) => boolean;
  summarize: (args: Record<string, unknown>) => string;
}

const READONLY_LOCAL_TOOLS = new Set(['read_file', 'list_dir', 'search_files']);
const IGNORE_DIRS = new Set(['node_modules', '.git', 'dist', 'dist-desktop', 'dist-mcp', '.build-tmp', 'release']);

export function isReadOnlyLocalTool(name: string): boolean {
  return READONLY_LOCAL_TOOLS.has(name);
}

export function isPathInside(root: string, target: string): boolean {
  const base = resolve(root);
  const abs = resolve(target);
  const prefix = base.endsWith(sep) ? base : base + sep;
  if (process.platform === 'win32') {
    return abs.toLowerCase() === base.toLowerCase() || abs.toLowerCase().startsWith(prefix.toLowerCase());
  }
  return abs === base || abs.startsWith(prefix);
}

export function resolveToolPath(workspaceRoot: string, rawPath: string): string {
  const cleaned = rawPath.trim() || '.';
  return isAbsolute(cleaned) ? resolve(cleaned) : resolve(workspaceRoot, cleaned);
}

function buildCompactDiff(target: string, replacement: string): string {
  const before = target.split(/\r?\n/).slice(0, 8).map((l) => `- ${l}`);
  const after = replacement.split(/\r?\n/).slice(0, 8).map((l) => `+ ${l}`);
  return [...before, ...after].join('\n');
}

function walkFiles(dir: string, out: string[], maxFiles = 2000): void {
  if (out.length >= maxFiles || !existsSync(dir)) return;
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (out.length >= maxFiles) break;
    if (IGNORE_DIRS.has(name)) continue;
    const full = join(dir, name);
    try {
      const st = statSync(full);
      if (st.isDirectory()) walkFiles(full, out, maxFiles);
      else if (st.isFile()) out.push(full);
    } catch {
      /* ignore inaccessible */
    }
  }
}

export function createLocalTools(getWorkspaceRoot: () => string): {
  tools: AgentTool<any>[];
  meta: Map<string, LocalToolMeta>;
} {
  const meta = new Map<string, LocalToolMeta>();

  const readFileSchema = Type.Object({
    path: Type.String({ description: '文件路径（相对当前工作区或绝对路径）' }),
    startLine: Type.Optional(Type.Number({ description: '起始行号（从 1 开始，可选）' })),
    endLine: Type.Optional(Type.Number({ description: '结束行号（包含，可选）' })),
  });
  const readFileTool: AgentTool<typeof readFileSchema> = {
    name: 'read_file',
    label: '读取文件',
    description: '读取本地文本文件内容，支持指定起始行与结束行（1-indexed）。',
    parameters: readFileSchema,
    async execute(_id, params) {
      const abs = resolveToolPath(getWorkspaceRoot(), params.path);
      if (!existsSync(abs)) throw new Error(`文件不存在：${abs}`);
      const st = statSync(abs);
      if (!st.isFile()) throw new Error(`不是文件：${abs}`);
      if (st.size > 1024 * 1024) {
        throw new Error(`文件过大（${(st.size / 1024).toFixed(0)} KB > 1024 KB），请指定行号范围或用脚本处理`);
      }
      const text = readFileSync(abs, 'utf8');
      const lines = text.split(/\r?\n/);
      const start = Math.max(1, Math.floor(params.startLine ?? 1));
      const end = Math.min(lines.length, Math.floor(params.endLine ?? Math.min(lines.length, start + 399)));
      const slice = lines.slice(start - 1, end);
      const numbered = slice.map((line, i) => `${start + i}: ${line}`).join('\n');
      const truncated = end < lines.length ? `\n...（共 ${lines.length} 行，以上为 ${start}-${end} 行）` : '';
      return {
        content: [{ type: 'text', text: `文件: ${abs.replace(/\\/g, '/')}\n${numbered}${truncated}` }],
        details: { path: abs, totalLines: lines.length, start, end },
      };
    },
  };
  meta.set('read_file', {
    isReadOnly: true,
    isOutsideWorkspace: (args) => !isPathInside(getWorkspaceRoot(), resolveToolPath(getWorkspaceRoot(), String(args.path ?? ''))),
    summarize: (args) => `读取文件 ${String(args.path ?? '')}`,
  });

  const listDirSchema = Type.Object({
    path: Type.Optional(Type.String({ description: '目录路径（默认 "."）' })),
    maxDepth: Type.Optional(Type.Number({ description: '递归深度 1~3，默认 2' })),
  });
  const listDirTool: AgentTool<typeof listDirSchema> = {
    name: 'list_dir',
    label: '列出目录',
    description: '列出指定目录下的子目录和文件（默认当前工作区根目录）。',
    parameters: listDirSchema,
    async execute(_id, params) {
      const root = getWorkspaceRoot();
      const abs = resolveToolPath(root, params.path ?? '.');
      if (!existsSync(abs) || !statSync(abs).isDirectory()) {
        throw new Error(`目录不存在：${abs}`);
      }
      const depthLimit = Math.max(1, Math.min(3, Math.floor(params.maxDepth ?? 2)));
      const lines: string[] = [];
      const visit = (dir: string, depth: number) => {
        if (lines.length >= 250) return;
        let entries: string[] = [];
        try {
          entries = readdirSync(dir).sort();
        } catch {
          return;
        }
        for (const name of entries) {
          if (lines.length >= 250) break;
          if (IGNORE_DIRS.has(name)) continue;
          const full = join(dir, name);
          try {
            const st = statSync(full);
            const rel = relative(abs, full).replace(/\\/g, '/');
            if (st.isDirectory()) {
              lines.push(`${rel}/`);
              if (depth < depthLimit) visit(full, depth + 1);
            } else {
              lines.push(`${rel} (${st.size} B)`);
            }
          } catch {
            /* skip */
          }
        }
      };
      visit(abs, 1);
      return {
        content: [{ type: 'text', text: lines.length > 0 ? lines.join('\n') : '(空目录)' }],
        details: { path: abs, count: lines.length },
      };
    },
  };
  meta.set('list_dir', {
    isReadOnly: true,
    isOutsideWorkspace: (args) => !isPathInside(getWorkspaceRoot(), resolveToolPath(getWorkspaceRoot(), String(args.path ?? '.'))),
    summarize: (args) => `列出目录 ${String(args.path ?? '.')}`,
  });

  const searchFilesSchema = Type.Object({
    pattern: Type.String({ description: '搜索关键字或正则表达式' }),
    path: Type.Optional(Type.String({ description: '搜索根目录（默认 "."）' })),
    maxResults: Type.Optional(Type.Number({ description: '最多返回匹配条数，默认 40' })),
  });
  const searchFilesTool: AgentTool<typeof searchFilesSchema> = {
    name: 'search_files',
    label: '搜索文件',
    description: '在目录内按文本或正则搜索文件内容，返回匹配的文件路径与行号。',
    parameters: searchFilesSchema,
    async execute(_id, params) {
      const root = getWorkspaceRoot();
      const abs = resolveToolPath(root, params.path ?? '.');
      if (!existsSync(abs)) throw new Error(`目录不存在：${abs}`);
      const limit = Math.max(1, Math.min(100, Math.floor(params.maxResults ?? 40)));
      let regex: RegExp;
      try {
        regex = new RegExp(params.pattern, 'i');
      } catch {
        regex = new RegExp(params.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      }
      const files: string[] = [];
      walkFiles(abs, files, 1500);
      const hits: string[] = [];
      for (const file of files) {
        if (hits.length >= limit) break;
        try {
          const st = statSync(file);
          if (st.size > 512 * 1024) continue;
          const content = readFileSync(file, 'utf8');
          if (content.includes('\u0000')) continue;
          const lines = content.split(/\r?\n/);
          const rel = relative(abs, file).replace(/\\/g, '/');
          for (let i = 0; i < lines.length; i++) {
            if (regex.test(lines[i])) {
              hits.push(`${rel}:${i + 1}: ${lines[i].slice(0, 160)}`);
              if (hits.length >= limit) break;
            }
          }
        } catch {
          /* skip unreadable */
        }
      }
      return {
        content: [{ type: 'text', text: hits.length > 0 ? hits.join('\n') : '未找到匹配内容' }],
        details: { path: abs, matches: hits.length },
      };
    },
  };
  meta.set('search_files', {
    isReadOnly: true,
    isOutsideWorkspace: (args) => !isPathInside(getWorkspaceRoot(), resolveToolPath(getWorkspaceRoot(), String(args.path ?? '.'))),
    summarize: (args) => `搜索 "${String(args.pattern ?? '')}"`,
  });

  const writeFileSchema = Type.Object({
    path: Type.String({ description: '目标文件路径' }),
    content: Type.String({ description: '完整文件内容（UTF-8）' }),
  });
  const writeFileTool: AgentTool<typeof writeFileSchema> = {
    name: 'write_file',
    label: '写入文件',
    description: '创建新文件或完整覆写已有文本文件（自动创建父目录）。',
    parameters: writeFileSchema,
    async execute(_id, params) {
      const abs = resolveToolPath(getWorkspaceRoot(), params.path);
      const existed = existsSync(abs);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, params.content, 'utf8');
      const lines = params.content.split(/\r?\n/).length;
      return {
        content: [{ type: 'text', text: `${existed ? '已更新' : '已创建'} ${abs.replace(/\\/g, '/')}（${lines} 行，${Buffer.byteLength(params.content, 'utf8')} B）` }],
        details: { path: abs, existed, lines },
      };
    },
  };
  meta.set('write_file', {
    isReadOnly: false,
    isOutsideWorkspace: (args) => !isPathInside(getWorkspaceRoot(), resolveToolPath(getWorkspaceRoot(), String(args.path ?? ''))),
    summarize: (args) => `写入文件 ${String(args.path ?? '')}`,
  });

  const editFileSchema = Type.Object({
    path: Type.String({ description: '目标文件路径' }),
    target: Type.String({ description: '需要被替换的精确原文本' }),
    replacement: Type.String({ description: '替换后的新文本' }),
    replaceAll: Type.Optional(Type.Boolean({ description: '是否替换全部匹配项，默认 false' })),
  });
  const editFileTool: AgentTool<typeof editFileSchema> = {
    name: 'edit_file',
    label: '局部编辑文件',
    description: '按精确文本匹配替换文件中的片段（适合代码或配置文件小范围修改）。',
    parameters: editFileSchema,
    async execute(_id, params) {
      const abs = resolveToolPath(getWorkspaceRoot(), params.path);
      if (!existsSync(abs)) throw new Error(`文件不存在：${abs}`);
      const content = readFileSync(abs, 'utf8');
      if (!params.target) throw new Error('target 不能为空');
      if (!content.includes(params.target)) {
        throw new Error(`未在 ${abs} 中找到匹配的 target 文本`);
      }
      const occurrences = content.split(params.target).length - 1;
      if (!params.replaceAll && occurrences > 1) {
        throw new Error(`target 在文件中出现 ${occurrences} 次，请提供更精确上下文或传 replaceAll: true`);
      }
      const next = params.replaceAll
        ? content.split(params.target).join(params.replacement)
        : content.replace(params.target, params.replacement);
      writeFileSync(abs, next, 'utf8');
      const diffPreview = buildCompactDiff(params.target, params.replacement);
      return {
        content: [{ type: 'text', text: `已修改 ${abs.replace(/\\/g, '/')}（替换 ${params.replaceAll ? occurrences : 1} 处）\n${diffPreview}` }],
        details: { path: abs, replaced: params.replaceAll ? occurrences : 1, diffPreview },
      };
    },
  };
  meta.set('edit_file', {
    isReadOnly: false,
    isOutsideWorkspace: (args) => !isPathInside(getWorkspaceRoot(), resolveToolPath(getWorkspaceRoot(), String(args.path ?? ''))),
    summarize: (args) => `编辑文件 ${String(args.path ?? '')}`,
  });

  const runTerminalSchema = Type.Object({
    command: Type.String({ description: '要执行的命令文本' }),
    cwd: Type.Optional(Type.String({ description: '可选工作目录，默认当前工作区' })),
    timeoutSec: Type.Optional(Type.Number({ description: '超时秒数（默认 60，最大 300）' })),
  });
  const runTerminalTool: AgentTool<typeof runTerminalSchema> = {
    name: 'run_terminal',
    label: '执行终端命令',
    description: '在工作目录执行终端命令（Windows 使用 PowerShell，macOS/Linux 使用 bash），实时流式返回 stdout/stderr。',
    parameters: runTerminalSchema,
    async execute(_id, params, signal, onUpdate) {
      const root = getWorkspaceRoot();
      const cwd = params.cwd ? resolveToolPath(root, params.cwd) : root;
      if (!existsSync(cwd)) mkdirSync(cwd, { recursive: true });
      const timeoutMs = Math.max(2000, Math.min(300_000, Math.floor((params.timeoutSec ?? 60) * 1000)));
      const isWin = process.platform === 'win32';
      const shellCmd = isWin ? 'powershell.exe' : 'bash';
      const shellArgs = isWin
        ? [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ${params.command}`,
          ]
        : ['-lc', params.command];

      return await new Promise<AgentToolResult<Record<string, unknown>>>((resolveRun, rejectRun) => {
        let output = '';
        let timedOut = false;
        let aborted = false;

        const child = spawn(shellCmd, shellArgs, {
          cwd,
          env: { ...process.env },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });

        const pushChunk = (text: string) => {
          output += text;
          if (output.length > 64_000) {
            output = `...(早期输出已截断)\n${output.slice(-48_000)}`;
          }
          onUpdate?.({
            content: [{ type: 'text', text: output }],
            details: { cwd, running: true },
          });
        };

        child.stdout.on('data', (chunk: Buffer) => pushChunk(chunk.toString('utf8')));
        child.stderr.on('data', (chunk: Buffer) => pushChunk(chunk.toString('utf8')));

        const killTree = () => {
          try {
            if (isWin && child.pid) {
              spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
            } else {
              child.kill('SIGTERM');
            }
          } catch {
            /* ignore */
          }
        };

        const timer = setTimeout(() => {
          timedOut = true;
          killTree();
        }, timeoutMs);

        const onAbort = () => {
          aborted = true;
          killTree();
        };
        if (signal) {
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
        }

        child.on('error', (err) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          rejectRun(err);
        });

        child.on('close', (code) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          const trimmed = output.trimEnd();
          if (aborted) {
            rejectRun(new Error(`命令已被用户中止\n${trimmed}`));
            return;
          }
          if (timedOut) {
            rejectRun(new Error(`命令超时（>${Math.round(timeoutMs / 1000)}s）\n${trimmed}`));
            return;
          }
          if (code !== 0) {
            rejectRun(new Error(`退出码 ${code ?? -1}\n${trimmed || '(无输出)'}`));
            return;
          }
          resolveRun({
            content: [{ type: 'text', text: trimmed || '(命令执行成功，无标准输出)' }],
            details: { cwd, exitCode: code ?? 0 },
          });
        });
      });
    },
  };
  meta.set('run_terminal', {
    isReadOnly: false,
    isOutsideWorkspace: (args) => (
      typeof args.cwd === 'string' && args.cwd.trim() !== ''
        ? !isPathInside(getWorkspaceRoot(), resolveToolPath(getWorkspaceRoot(), args.cwd))
        : false
    ),
    summarize: (args) => `执行命令: ${String(args.command ?? '').slice(0, 80)}`,
  });

  return {
    tools: [readFileTool, listDirTool, searchFilesTool, writeFileTool, editFileTool, runTerminalTool],
    meta,
  };
}
