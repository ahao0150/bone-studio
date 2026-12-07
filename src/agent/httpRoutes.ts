import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, isAbsolute, join, resolve } from 'node:path';
import { sanitizeAttachmentFileName } from './attachments';
import { AgentConfigStore, BUILTIN_MCP_ID, PROVIDER_TEMPLATES } from './configStore';
import { McpHub, type McpRuntimeResolver } from './mcpHub';
import { AgentRuntime } from './runtime';
import { AgentSessionStore } from './sessionStore';
import { defaultSkillOverviewPath } from './systemPrompt';
import type {
  AgentDelivery,
  AgentQueueAction,
  ApprovalDecision,
  ChatAttachment,
  EditorContextSnapshot,
  ModelProfile,
} from './types';

export interface AgentRouterOptions {
  dataDir: string;
  resolver: McpRuntimeResolver;
  getDefaultWorkspaceRoot: () => string;
}

export interface AgentRouterHandle {
  handleRequest: (req: IncomingMessage, res: ServerResponse, urlPath: string) => Promise<boolean>;
  dispose: () => Promise<void>;
  runtime: AgentRuntime;
  configStore: AgentConfigStore;
  sessionStore: AgentSessionStore;
  mcpHub: McpHub;
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

const MAX_AGENT_IMAGE_BYTES = 20 * 1024 * 1024;

function normalizeLocalImagePath(raw: string): string {
  let clean = raw.trim();
  if (/^file:\/\//i.test(clean)) {
    clean = clean.replace(/^file:\/{2,3}/i, '');
    if (/^[a-zA-Z]%3A/i.test(clean)) {
      try {
        clean = decodeURIComponent(clean);
      } catch {
        /* ignore */
      }
    }
    if (/^\/[a-zA-Z]:/.test(clean)) {
      clean = clean.slice(1);
    }
  }
  return clean;
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

function readJsonBody(req: IncomingMessage, limit = 16 * 1024 * 1024): Promise<Record<string, unknown>> {
  return new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > limit) {
        tooLarge = true;
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (tooLarge) {
        fail(new Error('请求体过大'));
        return;
      }
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        done({});
        return;
      }
      try {
        done(JSON.parse(text) as Record<string, unknown>);
      } catch {
        fail(new Error('JSON 格式无效'));
      }
    });
    req.on('error', fail);
  });
}

function readRawBody(req: IncomingMessage, limit = 50 * 1024 * 1024): Promise<Buffer> {
  return new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > limit) {
        tooLarge = true;
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (tooLarge) {
        fail(new Error('附件体积超过 50 MB 限制'));
        return;
      }
      done(Buffer.concat(chunks));
    });
    req.on('error', fail);
  });
}

export function createAgentRouter(options: AgentRouterOptions): AgentRouterHandle {
  const configStore = new AgentConfigStore(options.dataDir);
  const sessionStore = new AgentSessionStore(options.dataDir);
  const mcpHub = new McpHub(options.resolver);
  const attachmentsDir = join(options.dataDir, 'attachments');
  const runtime = new AgentRuntime({
    configStore,
    sessionStore,
    mcpHub,
    getDefaultWorkspaceRoot: options.getDefaultWorkspaceRoot,
    getSkillDocPath: () => defaultSkillOverviewPath(options.resolver.getAppRoot()),
    attachmentsDir,
  });

  const handleRequest = async (req: IncomingMessage, res: ServerResponse, urlPath: string): Promise<boolean> => {
    if (!urlPath.startsWith('/api/agent/')) return false;
    const method = (req.method ?? 'GET').toUpperCase();

    try {
      if (urlPath === '/api/agent/attachments/stage' && method === 'POST') {
        const parsedUrl = new URL(req.url ?? urlPath, 'http://127.0.0.1');
        const rawName = (parsedUrl.searchParams.get('name') ?? 'attachment').trim() || 'attachment';
        const buf = await readRawBody(req, 50 * 1024 * 1024);
        mkdirSync(attachmentsDir, { recursive: true });
        const safeName = sanitizeAttachmentFileName(rawName);
        const absPath = join(
          attachmentsDir,
          `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}_${safeName}`,
        );
        writeFileSync(absPath, buf);
        sendJson(res, 200, { ok: true, path: absPath, name: rawName, size: buf.length });
        return true;
      }

      if (urlPath === '/api/agent/image' && method === 'GET') {
        const parsedUrl = new URL(req.url ?? urlPath, 'http://127.0.0.1');
        const rawPath = parsedUrl.searchParams.get('path') ?? '';
        const rawCwd = parsedUrl.searchParams.get('cwd') ?? '';
        const cleanPath = normalizeLocalImagePath(rawPath);
        if (!cleanPath) {
          sendJson(res, 400, { error: '缺少图片路径参数' });
          return true;
        }
        const ext = extname(cleanPath).toLowerCase();
        const mime = IMAGE_MIME_BY_EXT[ext];
        if (!mime) {
          sendJson(res, 403, { error: '仅允许读取图片文件' });
          return true;
        }

        let resolvedFile: string | null = null;
        if (isAbsolute(cleanPath)) {
          resolvedFile = resolve(cleanPath);
        } else {
          const candidates = [
            rawCwd && isAbsolute(rawCwd) ? rawCwd : '',
            configStore.get().defaultCwd ?? '',
            options.getDefaultWorkspaceRoot(),
            options.resolver.getAppRoot(),
          ].filter((dir, idx, arr) => Boolean(dir) && arr.indexOf(dir) === idx);
          for (const baseDir of candidates) {
            const candidate = resolve(baseDir, cleanPath);
            if (existsSync(candidate)) {
              resolvedFile = candidate;
              break;
            }
          }
          if (!resolvedFile && candidates[0]) {
            resolvedFile = resolve(candidates[0], cleanPath);
          }
        }

        if (!resolvedFile || !existsSync(resolvedFile)) {
          sendJson(res, 404, { error: '图片文件不存在' });
          return true;
        }
        const st = statSync(resolvedFile);
        if (!st.isFile()) {
          sendJson(res, 404, { error: '目标不是文件' });
          return true;
        }
        if (st.size > MAX_AGENT_IMAGE_BYTES) {
          sendJson(res, 413, { error: '图片体积超过 20 MB 限制' });
          return true;
        }

        const buf = readFileSync(resolvedFile);
        res.statusCode = 200;
        res.setHeader('Content-Type', mime);
        res.setHeader('Content-Length', String(buf.length));
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.end(buf);
        return true;
      }

      if (urlPath === '/api/agent/config' && method === 'GET') {
        sendJson(res, 200, {
          config: configStore.getPublic(),
          templates: PROVIDER_TEMPLATES,
          builtinMcpId: BUILTIN_MCP_ID,
        });
        return true;
      }

      if (urlPath === '/api/agent/config' && method === 'PUT') {
        const body = await readJsonBody(req);
        const prevMcp = JSON.stringify(configStore.get().mcpServers);
        configStore.update(body);
        if (JSON.stringify(configStore.get().mcpServers) !== prevMcp) {
          await runtime.syncMcpConfig();
        }
        sendJson(res, 200, {
          config: configStore.getPublic(),
          mcp: mcpHub.getStatuses(),
        });
        return true;
      }

      if (urlPath === '/api/agent/models/test' && method === 'POST') {
        const body = await readJsonBody(req);
        const profile = (body.profile ?? body) as ModelProfile;
        const result = await runtime.testProfile(profile);
        sendJson(res, 200, result);
        return true;
      }

      if (urlPath === '/api/agent/models/list' && method === 'POST') {
        const body = await readJsonBody(req);
        const profile = (body.profile ?? body) as Partial<ModelProfile>;
        const result = await runtime.fetchModels(profile);
        sendJson(res, 200, result);
        return true;
      }

      if (urlPath === '/api/agent/mcp/status' && method === 'GET') {
        await runtime.ensureMcpSynced();
        sendJson(res, 200, { servers: mcpHub.getStatuses() });
        return true;
      }

      if (urlPath === '/api/agent/mcp/reconnect' && method === 'POST') {
        const body = await readJsonBody(req);
        const serverId = typeof body.serverId === 'string' && body.serverId.trim() ? body.serverId.trim() : undefined;
        await mcpHub.reconnect(configStore.get().mcpServers, serverId);
        sendJson(res, 200, { ok: true, servers: mcpHub.getStatuses() });
        return true;
      }

      if (urlPath === '/api/agent/sessions' && method === 'GET') {
        sendJson(res, 200, { sessions: sessionStore.list() });
        return true;
      }

      if (urlPath === '/api/agent/sessions' && method === 'POST') {
        const body = await readJsonBody(req);
        const profileId = typeof body.profileId === 'string' && body.profileId.trim() ? body.profileId.trim() : undefined;
        const session = sessionStore.create(profileId || configStore.get().activeProfileId);
        sendJson(res, 200, { session });
        return true;
      }

      const streamMatch = /^\/api\/agent\/sessions\/([^/]+)\/stream$/.exec(urlPath);
      if (streamMatch && method === 'GET') {
        const id = decodeURIComponent(streamMatch[1]);
        if (!sessionStore.get(id)) {
          sendJson(res, 404, { error: '会话不存在' });
          return true;
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write('retry: 2000\n\n');
        const unsub = runtime.subscribeSession(id, (ev) => {
          try {
            res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
          } catch {
            /* client disconnected */
          }
        });
        const ping = setInterval(() => {
          try {
            res.write(': ping\n\n');
          } catch {
            /* ignore */
          }
        }, 15_000);
        req.on('close', () => {
          clearInterval(ping);
          unsub();
        });
        return true;
      }

      const chatMatch = /^\/api\/agent\/sessions\/([^/]+)\/chat$/.exec(urlPath);
      if (chatMatch && method === 'POST') {
        const id = decodeURIComponent(chatMatch[1]);
        const body = await readJsonBody(req, 24 * 1024 * 1024);
        const prompt = typeof body.prompt === 'string' ? body.prompt : '';
        const attachments = Array.isArray(body.attachments) ? (body.attachments as ChatAttachment[]) : [];
        if (!prompt.trim() && attachments.length === 0) {
          sendJson(res, 400, { error: '请输入内容或添加附件' });
          return true;
        }
        const rawDelivery = typeof body.delivery === 'string' ? body.delivery : 'auto';
        const delivery: AgentDelivery =
          rawDelivery === 'queue' || rawDelivery === 'steer' || rawDelivery === 'now' ? rawDelivery : 'auto';
        const result = await runtime.sendChat({
          sessionId: id,
          prompt,
          attachments,
          profileId: typeof body.profileId === 'string' ? body.profileId : undefined,
          editorContext: (body.editorContext ?? null) as EditorContextSnapshot | null,
          delivery,
        });
        sendJson(res, 200, result);
        return true;
      }

      // 待发送队列：移回输入框 / 继续 / 立即发送 / 清空
      const queueMatch = /^\/api\/agent\/sessions\/([^/]+)\/queue$/.exec(urlPath);
      if (queueMatch && method === 'POST') {
        const id = decodeURIComponent(queueMatch[1]);
        const body = await readJsonBody(req);
        const action = body.action as AgentQueueAction;
        const itemId = typeof body.itemId === 'string' && body.itemId.trim() ? body.itemId.trim() : undefined;
        const valid =
          action === 'remove' || action === 'resume' || action === 'send_now' || action === 'clear';
        if (!valid || ((action === 'remove' || action === 'send_now') && !itemId)) {
          sendJson(res, 400, { error: '无效队列操作' });
          return true;
        }
        const applied = await runtime.queueAction(id, action, itemId);
        sendJson(res, 200, { ok: true, applied, queue: runtime.getQueue(id) });
        return true;
      }

      const abortMatch = /^\/api\/agent\/sessions\/([^/]+)\/abort$/.exec(urlPath);
      if (abortMatch && method === 'POST') {
        const id = decodeURIComponent(abortMatch[1]);
        const aborted = runtime.abortSession(id);
        sendJson(res, 200, { ok: true, aborted });
        return true;
      }

      const approveMatch = /^\/api\/agent\/sessions\/([^/]+)\/approve$/.exec(urlPath);
      if (approveMatch && method === 'POST') {
        const id = decodeURIComponent(approveMatch[1]);
        const body = await readJsonBody(req);
        const approvalId = typeof body.approvalId === 'string' ? body.approvalId : '';
        const decision = body.decision as ApprovalDecision;
        if (!approvalId || (decision !== 'once' && decision !== 'session' && decision !== 'deny')) {
          sendJson(res, 400, { error: '无效审批参数' });
          return true;
        }
        const ok = runtime.resolveApproval(id, approvalId, decision);
        sendJson(res, ok ? 200 : 404, { ok });
        return true;
      }

      const askMatch = /^\/api\/agent\/sessions\/([^/]+)\/ask$/.exec(urlPath);
      if (askMatch && method === 'POST') {
        const id = decodeURIComponent(askMatch[1]);
        const body = await readJsonBody(req);
        const askId = typeof body.askId === 'string' ? body.askId.trim() : '';
        if (!askId) {
          sendJson(res, 400, { error: '缺少 askId' });
          return true;
        }
        const selected = Array.isArray(body.selected)
          ? body.selected.filter((item): item is string => typeof item === 'string')
          : [];
        const custom = typeof body.custom === 'string' ? body.custom : '';
        const ok = runtime.resolveAsk(id, askId, {
          selected,
          custom,
          cancelled: body.cancelled === true,
        });
        sendJson(res, ok ? 200 : 404, { ok });
        return true;
      }

      const itemMatch = /^\/api\/agent\/sessions\/([^/]+)$/.exec(urlPath);
      if (itemMatch && method === 'GET') {
        const id = decodeURIComponent(itemMatch[1]);
        const session = sessionStore.get(id);
        if (!session) {
          sendJson(res, 404, { error: '会话不存在' });
          return true;
        }
        sendJson(res, 200, { session });
        return true;
      }

      if (itemMatch && method === 'DELETE') {
        const id = decodeURIComponent(itemMatch[1]);
        runtime.abortSession(id);
        runtime.discardQueue(id);
        const deleted = sessionStore.delete(id);
        sendJson(res, deleted ? 200 : 404, { ok: deleted });
        return true;
      }

      sendJson(res, 404, { error: '未知 Agent 接口' });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, 400, { error: msg });
      return true;
    }
  };

  return {
    handleRequest,
    dispose: () => runtime.dispose(),
    runtime,
    configStore,
    sessionStore,
    mcpHub,
  };
}
