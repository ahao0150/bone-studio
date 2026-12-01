import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentTool, AgentToolResult } from '@mariozechner/pi-agent-core';
import { Type, type ImageContent, type TextContent } from '@mariozechner/pi-ai';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { BUILTIN_MCP_ID } from './configStore';
import type { McpServerConfig, McpServerRuntimeStatus, McpToolBrief } from './types';

export interface McpRuntimeResolver {
  getMcpServerPath: () => string;
  getProjectsDir: () => string;
  getAppRoot: () => string;
  getExecPath: () => string;
  isPackaged: () => boolean;
}

export interface ExposedMcpTool {
  tool: AgentTool<any>;
  serverId: string;
  originalName: string;
  readOnlyHint: boolean;
}

interface ActiveConnection {
  config: McpServerConfig;
  client: Client;
  transport: StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport;
  tools: McpToolBrief[];
  schemas: Map<string, Record<string, unknown>>;
}

function sanitizeToolSegment(raw: string): string {
  return raw.replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'tool';
}

export function buildMcpToolName(serverId: string, toolName: string): string {
  if (serverId === BUILTIN_MCP_ID) return `mcp_${sanitizeToolSegment(toolName)}`;
  return `mcp_${sanitizeToolSegment(serverId)}__${sanitizeToolSegment(toolName)}`;
}

function formatMcpContent(rawContent: unknown[]): (TextContent | ImageContent)[] {
  const out: (TextContent | ImageContent)[] = [];
  for (const item of rawContent) {
    if (!item || typeof item !== 'object') continue;
    const block = item as { type?: unknown; text?: unknown; data?: unknown; mimeType?: unknown; uri?: unknown };
    if (block.type === 'text' && typeof block.text === 'string') {
      out.push({ type: 'text', text: block.text });
    } else if (block.type === 'image' && typeof block.data === 'string' && typeof block.mimeType === 'string') {
      out.push({ type: 'image', data: block.data, mimeType: block.mimeType });
    } else if (block.type === 'resource') {
      out.push({ type: 'text', text: JSON.stringify(block) });
    } else {
      out.push({ type: 'text', text: JSON.stringify(block) });
    }
  }
  if (out.length === 0) out.push({ type: 'text', text: '(MCP 工具返回空内容)' });
  return out;
}

export class McpHub {
  private readonly resolver: McpRuntimeResolver;
  private connections = new Map<string, ActiveConnection>();
  private statuses = new Map<string, McpServerRuntimeStatus>();
  private syncing: Promise<void> | null = null;

  constructor(resolver: McpRuntimeResolver) {
    this.resolver = resolver;
  }

  private resolveBuiltinStdio(): { command: string; args: string[]; env: Record<string, string>; cwd: string } {
    const serverPath = this.resolver.getMcpServerPath();
    const projectsDir = this.resolver.getProjectsDir();
    const env: Record<string, string> = {
      ...Object.fromEntries(
        Object.entries(process.env).filter((kv): kv is [string, string] => typeof kv[1] === 'string'),
      ),
      BONESTUDIO_PROJECTS: projectsDir,
    };
    const isElectron = Boolean(process.versions.electron) || this.resolver.isPackaged();
    if (isElectron) env.ELECTRON_RUN_AS_NODE = '1';
    const command = isElectron ? this.resolver.getExecPath() : process.execPath;
    const args = isElectron ? [serverPath, '--bonestudio-mcp'] : [serverPath];
    const cwd = existsSync(projectsDir) ? projectsDir : dirname(serverPath);
    return { command, args, env, cwd };
  }

  private async connectOne(cfg: McpServerConfig): Promise<void> {
    if (!cfg.enabled) {
      this.statuses.set(cfg.id, {
        id: cfg.id,
        name: cfg.name,
        enabled: false,
        builtin: Boolean(cfg.builtin),
        transport: cfg.transport,
        status: 'disabled',
        tools: [],
      });
      return;
    }

    this.statuses.set(cfg.id, {
      id: cfg.id,
      name: cfg.name,
      enabled: true,
      builtin: Boolean(cfg.builtin),
      transport: cfg.transport,
      status: 'connecting',
      tools: [],
    });

    let transport: StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport;
    try {
      if (cfg.builtin) {
        const serverPath = this.resolver.getMcpServerPath();
        if (!existsSync(serverPath)) {
          throw new Error(`找不到内置 MCP 入口：${serverPath}`);
        }
        const spec = this.resolveBuiltinStdio();
        transport = new StdioClientTransport({
          command: spec.command,
          args: spec.args,
          env: spec.env,
          cwd: spec.cwd,
          stderr: 'pipe',
        });
      } else if (cfg.transport === 'stdio') {
        if (!cfg.command) throw new Error('stdio MCP 缺少 command');
        const inherited = Object.fromEntries(
          Object.entries(process.env).filter((kv): kv is [string, string] => typeof kv[1] === 'string'),
        );
        transport = new StdioClientTransport({
          command: cfg.command,
          args: cfg.args ?? [],
          env: { ...inherited, ...(cfg.env ?? {}) },
          cwd: cfg.cwd || this.resolver.getProjectsDir(),
          stderr: 'pipe',
        });
      } else if (cfg.transport === 'http') {
        if (!cfg.url) throw new Error('http MCP 缺少 url');
        transport = new StreamableHTTPClientTransport(new URL(cfg.url), {
          requestInit: cfg.headers ? { headers: cfg.headers } : undefined,
        });
      } else {
        if (!cfg.url) throw new Error('sse MCP 缺少 url');
        transport = new SSEClientTransport(new URL(cfg.url), {
          requestInit: cfg.headers ? { headers: cfg.headers } : undefined,
        });
      }

      const client = new Client({ name: 'bonestudio-builtin-agent', version: '1.0.0' }, { capabilities: {} });
      await Promise.race([
        client.connect(transport),
        new Promise<never>((_res, rej) => setTimeout(() => rej(new Error('连接 MCP 超时 (15s)')), 15_000)),
      ]);
      const listed = await client.listTools();
      const tools: McpToolBrief[] = [];
      const schemas = new Map<string, Record<string, unknown>>();
      for (const tool of listed.tools ?? []) {
        tools.push({
          name: tool.name,
          description: tool.description ?? '',
          readOnlyHint: Boolean(tool.annotations?.readOnlyHint),
        });
        schemas.set(
          tool.name,
          (tool.inputSchema && typeof tool.inputSchema === 'object'
            ? (tool.inputSchema as Record<string, unknown>)
            : { type: 'object', properties: {} }),
        );
      }

      this.connections.set(cfg.id, { config: cfg, client, transport, tools, schemas });
      this.statuses.set(cfg.id, {
        id: cfg.id,
        name: cfg.name,
        enabled: true,
        builtin: Boolean(cfg.builtin),
        transport: cfg.transport,
        status: 'connected',
        tools,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.statuses.set(cfg.id, {
        id: cfg.id,
        name: cfg.name,
        enabled: true,
        builtin: Boolean(cfg.builtin),
        transport: cfg.transport,
        status: 'error',
        error: msg,
        tools: [],
      });
    }
  }

  private async closeOne(id: string): Promise<void> {
    const conn = this.connections.get(id);
    this.connections.delete(id);
    if (!conn) return;
    try {
      await conn.client.close();
    } catch {
      try {
        await conn.transport.close();
      } catch {
        /* ignore */
      }
    }
  }

  async sync(configs: McpServerConfig[]): Promise<void> {
    const run = async () => {
      const wantedIds = new Set(configs.map((c) => c.id));
      for (const id of [...this.connections.keys()]) {
        if (!wantedIds.has(id)) {
          await this.closeOne(id);
          this.statuses.delete(id);
        }
      }
      for (const cfg of configs) {
        const existing = this.connections.get(cfg.id);
        const sameConfig = existing && JSON.stringify(existing.config) === JSON.stringify(cfg);
        if (sameConfig && cfg.enabled) continue;
        await this.closeOne(cfg.id);
        await this.connectOne(cfg);
      }
    };
    const next = (this.syncing ?? Promise.resolve()).then(run, run);
    this.syncing = next;
    await next;
  }

  async reconnect(configs: McpServerConfig[], serverId?: string): Promise<void> {
    const targets = serverId ? configs.filter((c) => c.id === serverId) : configs;
    for (const cfg of targets) {
      await this.closeOne(cfg.id);
      await this.connectOne(cfg);
    }
  }

  getStatuses(): McpServerRuntimeStatus[] {
    return [...this.statuses.values()];
  }

  listAgentTools(): ExposedMcpTool[] {
    const out: ExposedMcpTool[] = [];
    for (const conn of this.connections.values()) {
      for (const brief of conn.tools) {
        const schema = conn.schemas.get(brief.name) ?? { type: 'object', properties: {} };
        const exposedName = buildMcpToolName(conn.config.id, brief.name);
        const tool: AgentTool<any> = {
          name: exposedName,
          label: `${conn.config.name} · ${brief.name}`,
          description: `[MCP:${conn.config.id}] ${brief.description || brief.name}`,
          parameters: Type.Unsafe(schema),
          async execute(_toolCallId, params): Promise<AgentToolResult<Record<string, unknown>>> {
            const res = await conn.client.callTool({
              name: brief.name,
              arguments: (params && typeof params === 'object' ? params : {}) as Record<string, unknown>,
            });
            const formatted = formatMcpContent(Array.isArray(res.content) ? res.content : []);
            if (res.isError) {
              const errText = formatted
                .filter((c): c is TextContent => c.type === 'text')
                .map((c) => c.text)
                .join('\n');
              throw new Error(errText || 'MCP 工具返回错误');
            }
            return {
              content: formatted,
              details: { serverId: conn.config.id, toolName: brief.name },
            };
          },
        };
        out.push({
          tool,
          serverId: conn.config.id,
          originalName: brief.name,
          readOnlyHint: Boolean(brief.readOnlyHint),
        });
      }
    }
    return out;
  }

  async dispose(): Promise<void> {
    for (const id of [...this.connections.keys()]) {
      await this.closeOne(id);
    }
    this.statuses.clear();
  }
}

export function fallbackMcpServerPath(appRoot: string): string {
  return join(appRoot, 'dist-mcp', 'server.js');
}
