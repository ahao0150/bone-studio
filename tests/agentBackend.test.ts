import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentConfigStore, BUILTIN_MCP_ID, maskApiKey } from '../src/agent/configStore';
import { AgentSessionStore, deriveSessionTitle } from '../src/agent/sessionStore';
import { createLocalTools, isPathInside, isReadOnlyLocalTool } from '../src/agent/localTools';
import { buildSystemPrompt } from '../src/agent/systemPrompt';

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

describe('AgentConfigStore 模型密钥脱敏与持久化', () => {
  it('masks apiKey in getPublic and preserves key across partial updates', () => {
    const dir = makeTempDir('bs-agent-cfg-');
    const store = new AgentConfigStore(dir);
    const initial = store.getPublic();
    expect(initial.mcpServers.some((s) => s.id === BUILTIN_MCP_ID && s.builtin && s.enabled)).toBe(true);
    expect(initial.profiles.length).toBeGreaterThanOrEqual(4);

    const targetId = initial.profiles[0].id;
    store.update({
      profiles: initial.profiles.map((p) => (p.id === targetId ? { ...p, apiKey: 'sk-1234567890abcdef' } : p)),
    });

    const pub1 = store.getPublic().profiles.find((p) => p.id === targetId)!;
    expect(pub1.apiKey).toBe('');
    expect(pub1.hasApiKey).toBe(true);
    expect(pub1.apiKeyMask).toBe(maskApiKey('sk-1234567890abcdef'));

    // 前端提交空 apiKey 不得覆盖已有密钥
    store.update({
      permissionMode: 'workspace',
      profiles: store.getPublic().profiles,
    });
    expect(store.getActiveProfile(targetId)?.apiKey).toBe('sk-1234567890abcdef');

    // 重新从磁盘加载依然存在
    const reloaded = new AgentConfigStore(dir);
    expect(reloaded.getActiveProfile(targetId)?.apiKey).toBe('sk-1234567890abcdef');
    expect(reloaded.get().permissionMode).toBe('workspace');

    // 显式传 clearApiKeyIds 时才清空
    reloaded.update({
      clearApiKeyIds: [targetId],
      profiles: reloaded.getPublic().profiles,
    });
    expect(reloaded.getActiveProfile(targetId)?.apiKey).toBe('');
    expect(reloaded.getPublic().profiles.find((p) => p.id === targetId)?.hasApiKey).toBe(false);
  });
});

describe('AgentSessionStore 会话持久化', () => {
  it('creates, updates, lists and deletes sessions', () => {
    const dir = makeTempDir('bs-agent-sess-');
    const store = new AgentSessionStore(dir);
    const s1 = store.create('default-deepseek');
    expect(s1.title).toBe('新对话');

    s1.messages.push({
      id: 'm1',
      role: 'user',
      createdAt: Date.now(),
      text: '帮我制作待机呼吸动画\n多行内容',
    });
    s1.title = deriveSessionTitle(s1.messages);
    store.save(s1);

    const list = store.list();
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe('帮我制作待机呼吸动画 多行内容');
    expect(list[0].messageCount).toBe(1);

    expect(store.delete(s1.id)).toBe(true);
    expect(store.get(s1.id)).toBeNull();
  });
});

describe('localTools 文件读写搜索与终端执行', () => {
  it('checks workspace containment and read-only classification', () => {
    const ws = makeTempDir('bs-agent-ws-');
    expect(isPathInside(ws, join(ws, 'sub', 'a.txt'))).toBe(true);
    expect(isPathInside(ws, join(ws, '..', 'outside.txt'))).toBe(false);
    expect(isReadOnlyLocalTool('read_file')).toBe(true);
    expect(isReadOnlyLocalTool('write_file')).toBe(false);
    expect(isReadOnlyLocalTool('run_terminal')).toBe(false);
  });

  it('executes write_file, read_file, edit_file, search_files, list_dir and run_terminal', async () => {
    const ws = makeTempDir('bs-agent-tools-');
    const { tools, meta } = createLocalTools(() => ws);
    const byName = new Map(tools.map((t) => [t.name, t]));

    await byName.get('write_file')!.execute('t1', {
      path: 'nested/hello.txt',
      content: 'alpha\nbeta\ngamma',
    });
    expect(existsSync(join(ws, 'nested', 'hello.txt'))).toBe(true);

    const readRes = await byName.get('read_file')!.execute('t2', { path: 'nested/hello.txt', startLine: 2, endLine: 3 });
    expect((readRes.content[0] as { text: string }).text).toContain('2: beta');

    await byName.get('edit_file')!.execute('t3', {
      path: 'nested/hello.txt',
      target: 'beta',
      replacement: 'BETA_OK',
    });
    expect(readFileSync(join(ws, 'nested', 'hello.txt'), 'utf8')).toContain('BETA_OK');

    const searchRes = await byName.get('search_files')!.execute('t4', { pattern: 'BETA_OK' });
    expect((searchRes.content[0] as { text: string }).text).toContain('nested/hello.txt:2:');

    const listRes = await byName.get('list_dir')!.execute('t5', { path: '.' });
    expect((listRes.content[0] as { text: string }).text).toContain('nested/');

    const termRes = await byName.get('run_terminal')!.execute('t6', { command: 'node -e "console.log(21*2)"' });
    expect((termRes.content[0] as { text: string }).text.trim()).toBe('42');

    expect(meta.get('write_file')!.isOutsideWorkspace({ path: '../escape.txt' })).toBe(true);
    expect(meta.get('write_file')!.isOutsideWorkspace({ path: 'inside.txt' })).toBe(false);
  });
});

describe('buildSystemPrompt 分层拼接', () => {
  it('combines preset, bone skill, live context and custom prompt', () => {
    const dir = makeTempDir('bs-agent-prompt-');
    const store = new AgentConfigStore(dir);
    store.update({ customSystemPrompt: '所有骨骼保持 24fps' });
    const text = buildSystemPrompt({
      config: store.get(),
      workspaceRoot: dir,
      editorContext: {
        projectName: 'hero',
        armatureName: 'Armature',
        selectedBone: 'hip',
        editMode: 'animation',
        animationName: 'idle',
        frame: 12,
        frameRate: 24,
      },
    });
    expect(text).toContain('BoneStudio');
    expect(text).toContain('当前打开工程：hero');
    expect(text).toContain('当前选中骨骼：hip');
    expect(text).toContain('所有骨骼保持 24fps');
  });
});
