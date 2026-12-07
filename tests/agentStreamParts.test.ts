import { describe, expect, it } from 'vitest';
import { createThinkTagSplitter } from '../src/agent/thinkSplitter';
import type { AgentStreamEvent, ChatMessage } from '../src/agent/types';
import {
  applyStreamEventToMessages,
  extractThinkingSummary,
  formatDuration,
  formatToolDisplay,
  normalizeMessageParts,
} from '../src/plugins/builtin/aiAgent/streamParts';

describe('createThinkTagSplitter 流式标签切分', () => {
  it('separates <think> blocks even when tags are split across SSE chunks', () => {
    const splitter = createThinkTagSplitter();
    const chunks = ['先看', '<thi', 'nk>思考第一步\n', '思考第二步</th', 'ink>最终', '回答'];
    const parts: Array<{ kind: 'thinking' | 'text'; text: string }> = [];
    for (const c of chunks) {
      parts.push(...splitter.push(c));
    }
    parts.push(...splitter.flush());

    const thinking = parts.filter((p) => p.kind === 'thinking').map((p) => p.text).join('');
    const text = parts.filter((p) => p.kind === 'text').map((p) => p.text).join('');
    expect(thinking).toBe('思考第一步\n思考第二步');
    expect(text).toBe('先看最终回答');
  });

  it('emits buffered tail cleanly on flush when no closing tag appears', () => {
    const splitter = createThinkTagSplitter();
    const out = [...splitter.push('abc<thi'), ...splitter.flush()];
    expect(out.map((p) => p.text).join('')).toBe('abc<thi');
    expect(out.every((p) => p.kind === 'text')).toBe(true);
  });
});

describe('applyStreamEventToMessages 多轮有序分段归并', () => {
  it('keeps interleaved thinking, tool, thinking, tool, text parts in chronological order', () => {
    const baseMsg: ChatMessage = {
      id: 'a1',
      role: 'assistant',
      createdAt: 1000,
      text: '',
      thinking: '',
      parts: [],
      toolCalls: [],
    };
    const events: AgentStreamEvent[] = [
      { type: 'message_start', message: baseMsg },
      { type: 'thinking_delta', messageId: 'a1', partId: 'p1', startedAt: 1010, delta: '第1轮思考' },
      { type: 'thinking_end', messageId: 'a1', partId: 'p1', durationMs: 420 },
      {
        type: 'tool_start',
        messageId: 'a1',
        partId: 'pt_t1',
        toolCall: { id: 't1', name: 'list_dir', source: 'local', args: { path: '.' }, status: 'running' },
      },
      { type: 'tool_end', messageId: 'a1', toolCallId: 't1', patch: { status: 'done', durationMs: 120 } },
      { type: 'thinking_delta', messageId: 'a1', partId: 'p2', startedAt: 1600, delta: '第2轮思考' },
      { type: 'thinking_end', messageId: 'a1', partId: 'p2', durationMs: 850 },
      {
        type: 'tool_start',
        messageId: 'a1',
        partId: 'pt_t2',
        toolCall: { id: 't2', name: 'mcp_project_list', source: 'mcp', args: {}, status: 'running' },
      },
      { type: 'tool_end', messageId: 'a1', toolCallId: 't2', patch: { status: 'done', durationMs: 90 } },
      { type: 'text_delta', messageId: 'a1', partId: 'p3', delta: '完成' },
      { type: 'text_delta', messageId: 'a1', partId: 'p3', delta: '汇总！' },
      { type: 'text_end', messageId: 'a1', partId: 'p3' },
    ];

    let list: ChatMessage[] = [];
    for (const ev of events) {
      list = applyStreamEventToMessages(list, ev);
    }

    expect(list).toHaveLength(1);
    const parts = normalizeMessageParts(list[0]);
    expect(parts.map((p) => p.type)).toEqual(['thinking', 'tool', 'thinking', 'tool', 'text']);

    const t1 = parts[0] as Extract<(typeof parts)[number], { type: 'thinking' }>;
    const t2 = parts[2] as Extract<(typeof parts)[number], { type: 'thinking' }>;
    const txt = parts[4] as Extract<(typeof parts)[number], { type: 'text' }>;
    expect(t1.text).toBe('第1轮思考');
    expect(t1.status).toBe('done');
    expect(t1.durationMs).toBe(420);
    expect(t2.text).toBe('第2轮思考');
    expect(t2.durationMs).toBe(850);
    expect(txt.text).toBe('完成汇总！');
    expect(txt.status).toBe('done');
  });

  it('normalizes legacy ChatMessage without parts into thinking -> toolCalls -> text', () => {
    const legacy: ChatMessage = {
      id: 'legacy1',
      role: 'assistant',
      createdAt: 1000,
      thinking: '旧版思考',
      toolCalls: [{ id: 'tc1', name: 'read_file', source: 'local', args: { path: 'a.txt' }, status: 'done' }],
      text: '旧版回答',
    };
    const parts = normalizeMessageParts(legacy);
    expect(parts.map((p) => p.type)).toEqual(['thinking', 'tool', 'text']);
  });
});

describe('formatToolDisplay & extractThinkingSummary', () => {
  it('maps built-in MCP and local tools to readable titles', () => {
    const mcp = formatToolDisplay({
      id: '1',
      name: 'mcp_bone_create',
      source: 'mcp',
      args: { name: 'head' },
      status: 'done',
    });
    expect(mcp.title).toBe('创建骨骼');
    expect(mcp.detail).toBe('head');

    const unknown = formatToolDisplay({
      id: '2',
      name: 'mcp_custom_step',
      source: 'mcp',
      args: { path: 'foo.json' },
      status: 'done',
    });
    expect(unknown.title).toBe('custom_step');
    expect(unknown.detail).toBe('foo.json');
  });

  it('extracts concise first meaningful line from thinking text and formats duration', () => {
    const summary = extractThinkingSummary('\n```\ncode()\n```\n# 1. 先检查骨骼层级和插槽结构\n下一行');
    expect(summary).toBe('先检查骨骼层级和插槽结构');
    expect(formatDuration(840)).toBe('0.8s');
    expect(formatDuration(65000)).toBe('1m5s');
  });
});
