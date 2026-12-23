import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { validateToolArgs } from '../src/mcp/argValidate';

describe('validateToolArgs', () => {
  const schema = {
    type: 'object',
    properties: {
      x: { type: 'number' },
      name: { type: 'string' },
      mode: { type: 'string', enum: ['a', 'b'] },
      list: { type: 'array', items: { type: 'number' } },
      easing: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'array', items: { type: 'number' } }] },
    },
    required: ['name'],
  };
  it('接受合法参数与未知字段', () => {
    expect(validateToolArgs(schema, { name: 'n', x: 1, mode: 'a', list: [1, 2], easing: [0, 0, 1, 1], extra: true })).toEqual([]);
  });
  it('报告类型不符、缺少必填与枚举外取值', () => {
    expect(validateToolArgs(schema, { name: 'n', x: 'abc' }).join()).toMatch(/x 应为 number/);
    expect(validateToolArgs(schema, { name: 'n', x: '12.5' })).toEqual([]); // 数字字符串沿用工具侧兼容
    expect(validateToolArgs(schema, { name: 'n', mode: 'z' }).join()).toMatch(/mode 只能是/);
    expect(validateToolArgs(schema, { name: 'n', list: 'x' }).join()).toMatch(/list 应为 array/);
    expect(validateToolArgs(schema, { name: 'n', easing: true }).join()).toMatch(/easing/);
    expect(validateToolArgs(schema, { name: 'n', x: Number.NaN }).join()).toMatch(/NaN/);
    expect(validateToolArgs(schema, { name: 'n', x: null })).toEqual([]);
  });
});

function client(cwdProjects: string) {
  const child = spawn(process.execPath, [resolve(__dirname, '..', 'dist-mcp', 'server.js')], {
    env: { ...process.env, BONESTUDIO_PROJECTS: cwdProjects }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  const pending = new Map<number, (m: { result?: { content?: Array<{ text?: string }>; isError?: boolean } }) => void>();
  child.stdout.on('data', (d: Buffer) => {
    buf += d.toString();
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try { const m = JSON.parse(line); pending.get(m.id)?.(m); pending.delete(m.id); } catch { /* ignore */ }
    }
  });
  let id = 0;
  const req = (method: string, params: unknown) => new Promise<{ result?: { content?: Array<{ text?: string }>; isError?: boolean } }>((done) => {
    const n = ++id;
    pending.set(n, done);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`);
  });
  return { child, req };
}

describe('MCP tools/call 参数类型校验（stdio）', () => {
  it('类型不符的参数返回 isError 且不修改工程', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bs-mcp-args-'));
    const { child, req } = client(dir);
    try {
      await req('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
      await req('tools/call', { name: 'project_new', arguments: { name: 'argcheck' } });
      const bad = await req('tools/call', { name: 'bone_create', arguments: { name: 'b1', x: 'abc' } });
      expect(bad.result?.isError).toBe(true);
      expect(bad.result?.content?.[0]?.text).toMatch(/参数无效/);
      const missing = await req('tools/call', { name: 'bone_keyframe_set', arguments: { bone: 'root', frame: 'x' } });
      expect(missing.result?.isError).toBe(true);
      const bones = await req('tools/call', { name: 'bones_list', arguments: {} });
      expect(bones.result?.content?.[0]?.text).not.toContain('b1');
      const good = await req('tools/call', { name: 'bone_create', arguments: { name: 'b1', x: 12 } });
      expect(good.result?.isError).not.toBe(true);
    } finally {
      child.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
