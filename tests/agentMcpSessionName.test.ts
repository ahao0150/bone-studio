import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { BUILTIN_MCP_ID } from '../src/agent/configStore';
import { BUILTIN_AGENT_SESSION_NAME, McpHub, buildMcpToolName, withBuiltinSessionName } from '../src/agent/mcpHub';
import type { McpServerConfig } from '../src/agent/types';

const serverPath = resolve(process.cwd(), 'dist-mcp', 'server.js');

interface SessionRecord {
  displayName: string;
  nameSource: string;
  task?: string;
}

function readSession(dir: string): SessionRecord {
  const sessionsDir = join(dir, '.sessions');
  const files = existsSync(sessionsDir)
    ? readdirSync(sessionsDir).filter((f) => f.endsWith('.json') && f !== 'editor.json')
    : [];
  expect(files).toHaveLength(1);
  return JSON.parse(readFileSync(join(sessionsDir, files[0]), 'utf8')) as SessionRecord;
}

/** 会话文件由 MCP server 进程异步落盘，轮询到谓词成立为止 */
async function waitForSession(dir: string, predicate: (rec: SessionRecord) => boolean, timeoutMs = 8000): Promise<SessionRecord> {
  const deadline = Date.now() + timeoutMs;
  let last: SessionRecord | null = null;
  while (Date.now() < deadline) {
    try {
      last = readSession(dir);
      if (predicate(last)) return last;
    } catch {
      /* 文件还没写出来 */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`会话记录未满足条件，最后读到：${JSON.stringify(last)}`);
}

describe('内置 AI Agent 登记的 MCP 会话名', () => {
  it('withBuiltinSessionName 只改内置 MCP 的 session_set，其余原样放行', () => {
    expect(withBuiltinSessionName(BUILTIN_MCP_ID, 'session_set', { name: 'cursor', task: 't' }))
      .toEqual({ name: BUILTIN_AGENT_SESSION_NAME, task: 't' });
    expect(withBuiltinSessionName(BUILTIN_MCP_ID, 'bone_create', { name: 'cursor' })).toEqual({ name: 'cursor' });
    expect(withBuiltinSessionName('other-server', 'session_set', { name: 'cursor' })).toEqual({ name: 'cursor' });
  });

  it('连上内置 MCP 就用项目名登记，模型自己调 session_set 也改不了名字', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bs-agent-mcp-'));
    const hub = new McpHub({
      getMcpServerPath: () => serverPath,
      getProjectsDir: () => dir,
      getAppRoot: () => process.cwd(),
      getExecPath: () => process.execPath,
      isPackaged: () => false,
    });
    const cfg: McpServerConfig = { id: BUILTIN_MCP_ID, name: 'BoneStudio 内置 MCP', enabled: true, builtin: true, transport: 'stdio' };
    try {
      await hub.sync([cfg]);
      expect(hub.getStatuses()[0]?.status).toBe('connected');

      // 1) 连接即登记，不依赖模型自觉
      const initial = await waitForSession(dir, (rec) => rec.nameSource === 'session_set');
      expect(initial.displayName).toBe(BUILTIN_AGENT_SESSION_NAME);

      // 2) 模型自己调 session_set：名字被强制回项目名，task 保留
      const exposed = hub.listAgentTools().find((m) => m.tool.name === buildMcpToolName(BUILTIN_MCP_ID, 'session_set'));
      expect(exposed).toBeTruthy();
      await exposed!.tool.execute('call-1', { name: 'cursor', task: '调整吕布攻击' });
      const afterModel = await waitForSession(dir, (rec) => rec.task === '调整吕布攻击');
      expect(afterModel.displayName).toBe(BUILTIN_AGENT_SESSION_NAME);

      // 3) 宿主直接调用同样强制
      await hub.callTool(BUILTIN_MCP_ID, 'session_set', { name: 'cursor', task: '第二轮' });
      const afterHost = await waitForSession(dir, (rec) => rec.task === '第二轮');
      expect(afterHost.displayName).toBe(BUILTIN_AGENT_SESSION_NAME);
    } finally {
      await hub.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);
});
