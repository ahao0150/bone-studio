import type { AgentStreamEvent, ChatMessage, MessagePart, ToolCallState } from '../../../agent/types';

/**
 * 将历史或实时 ChatMessage 归一化为有序分段列表；兼容旧版无 parts 的消息。
 */
export function normalizeMessageParts(msg: ChatMessage): MessagePart[] {
  if (Array.isArray(msg.parts) && msg.parts.length > 0) {
    return msg.parts;
  }
  const out: MessagePart[] = [];
  if (msg.thinking) {
    out.push({
      id: `${msg.id}_legacy_think`,
      type: 'thinking',
      text: msg.thinking,
      status: 'done',
      startedAt: msg.createdAt,
    });
  }
  for (const tc of msg.toolCalls ?? []) {
    out.push({
      id: `${msg.id}_legacy_tool_${tc.id}`,
      type: 'tool',
      toolCallId: tc.id,
    });
  }
  if (msg.text) {
    out.push({
      id: `${msg.id}_legacy_text`,
      type: 'text',
      text: msg.text,
      status: 'done',
    });
  }
  return out;
}

function upsertThinkingDelta(
  parts: MessagePart[],
  ev: Extract<AgentStreamEvent, { type: 'thinking_delta' }>,
  msgCreatedAt: number,
): MessagePart[] {
  const targetId = ev.partId;
  const idx = targetId
    ? parts.findIndex((p) => p.type === 'thinking' && p.id === targetId)
    : (() => {
        const last = parts[parts.length - 1];
        return last && last.type === 'thinking' && last.status === 'streaming' ? parts.length - 1 : -1;
      })();

  if (idx >= 0) {
    const prev = parts[idx] as Extract<MessagePart, { type: 'thinking' }>;
    const next = [...parts];
    next[idx] = { ...prev, text: `${prev.text}${ev.delta}` };
    return next;
  }

  return [
    ...parts,
    {
      id: targetId || `think_${parts.length + 1}`,
      type: 'thinking',
      text: ev.delta,
      status: 'streaming',
      startedAt: ev.startedAt ?? msgCreatedAt ?? Date.now(),
    },
  ];
}

function upsertTextDelta(
  parts: MessagePart[],
  ev: Extract<AgentStreamEvent, { type: 'text_delta' }>,
): MessagePart[] {
  const targetId = ev.partId;
  const idx = targetId
    ? parts.findIndex((p) => p.type === 'text' && p.id === targetId)
    : (() => {
        const last = parts[parts.length - 1];
        return last && last.type === 'text' && last.status === 'streaming' ? parts.length - 1 : -1;
      })();

  if (idx >= 0) {
    const prev = parts[idx] as Extract<MessagePart, { type: 'text' }>;
    const next = [...parts];
    next[idx] = { ...prev, text: `${prev.text}${ev.delta}` };
    return next;
  }

  return [
    ...parts,
    {
      id: targetId || `text_${parts.length + 1}`,
      type: 'text',
      text: ev.delta,
      status: 'streaming',
    },
  ];
}

function finalizeOpenParts(parts: MessagePart[]): MessagePart[] {
  let changed = false;
  const next = parts.map((part) => {
    if (part.type === 'thinking' && part.status === 'streaming') {
      changed = true;
      return { ...part, status: 'done' as const, durationMs: part.durationMs ?? 50 };
    }
    if (part.type === 'text' && part.status === 'streaming') {
      changed = true;
      return { ...part, status: 'done' as const };
    }
    return part;
  });
  return changed ? next : parts;
}

/**
 * 纯函数归并单条 AgentStreamEvent 到消息列表，同步维护有序 parts[] 与兼容扁平字段。
 */
export function applyStreamEventToMessages(
  messages: ChatMessage[],
  ev: AgentStreamEvent,
): ChatMessage[] {
  if (ev.type === 'message_start') {
    const exists = messages.some((m) => m.id === ev.message.id);
    return exists ? messages.map((m) => (m.id === ev.message.id ? ev.message : m)) : [...messages, ev.message];
  }

  if (ev.type === 'thinking_delta') {
    return messages.map((m) => {
      if (m.id !== ev.messageId) return m;
      const baseParts = Array.isArray(m.parts) ? m.parts : [];
      return {
        ...m,
        thinking: `${m.thinking ?? ''}${ev.delta}`,
        parts: upsertThinkingDelta(baseParts, ev, m.createdAt),
      };
    });
  }

  if (ev.type === 'thinking_end') {
    return messages.map((m) => {
      if (m.id !== ev.messageId || !Array.isArray(m.parts)) return m;
      return {
        ...m,
        parts: m.parts.map((p) =>
          p.type === 'thinking' && p.id === ev.partId
            ? { ...p, status: 'done', durationMs: ev.durationMs }
            : p,
        ),
      };
    });
  }

  if (ev.type === 'text_delta') {
    return messages.map((m) => {
      if (m.id !== ev.messageId) return m;
      const baseParts = Array.isArray(m.parts) ? m.parts : [];
      return {
        ...m,
        text: `${m.text}${ev.delta}`,
        parts: upsertTextDelta(baseParts, ev),
      };
    });
  }

  if (ev.type === 'text_end') {
    return messages.map((m) => {
      if (m.id !== ev.messageId || !Array.isArray(m.parts)) return m;
      return {
        ...m,
        parts: m.parts.map((p) => (p.type === 'text' && p.id === ev.partId ? { ...p, status: 'done' } : p)),
      };
    });
  }

  if (ev.type === 'tool_start') {
    return messages.map((m) => {
      if (m.id !== ev.messageId) return m;
      const list = m.toolCalls ?? [];
      const exists = list.some((t) => t.id === ev.toolCall.id);
      const nextCalls = exists
        ? list.map((t) => (t.id === ev.toolCall.id ? ev.toolCall : t))
        : [...list, ev.toolCall];
      const baseParts = finalizeOpenParts(Array.isArray(m.parts) ? m.parts : []);
      const hasToolPart = baseParts.some((p) => p.type === 'tool' && p.toolCallId === ev.toolCall.id);
      const nextParts = hasToolPart
        ? baseParts
        : [...baseParts, { id: ev.partId || `pt_${ev.toolCall.id}`, type: 'tool' as const, toolCallId: ev.toolCall.id }];
      return { ...m, toolCalls: nextCalls, parts: nextParts };
    });
  }

  if (ev.type === 'tool_update' || ev.type === 'tool_end') {
    return messages.map((m) => {
      if (m.id !== ev.messageId) return m;
      return {
        ...m,
        toolCalls: (m.toolCalls ?? []).map((t) => (t.id === ev.toolCallId ? { ...t, ...ev.patch } : t)),
      };
    });
  }

  if (ev.type === 'turn_done') {
    return messages.map((m) => (m.id === ev.message.id ? ev.message : m));
  }

  if (ev.type === 'steer_state') {
    // 中途引导的送达状态只改标记，不改内容与位置
    return messages.map((m) =>
      m.id === ev.messageId && m.delivery ? { ...m, delivery: { ...m.delivery, status: ev.status } } : m,
    );
  }

  if (ev.type === 'error' && ev.messageId) {
    return messages.map((m) => {
      if (m.id !== ev.messageId) return m;
      return {
        ...m,
        error: ev.error,
        parts: Array.isArray(m.parts) ? finalizeOpenParts(m.parts) : m.parts,
      };
    });
  }

  return messages;
}

export function formatDuration(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '0.1s';
  if (ms < 1000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(ms / 60_000);
  const secs = Math.round((ms % 60_000) / 1000);
  return `${mins}m${secs}s`;
}

/**
 * 提取思考过程首条可读摘要（跳过空行、代码围栏及冗余 Markdown 符号）。
 */
export function extractThinkingSummary(text: string, maxLen = 38): string {
  const lines = text.split(/\r?\n/);
  let inFence = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const cleaned = line
      .replace(/^#+\s*/, '')
      .replace(/^[-*>]\s*/, '')
      .replace(/^\d+\.\s*/, '')
      .replace(/[`*_]+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) continue;
    return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
  }
  return '';
}

const TOOL_TITLE_MAP: Record<string, { title: string; icon: string }> = {
  read_file: { title: '读取文件', icon: 'search' },
  list_dir: { title: '浏览目录', icon: 'folder' },
  search_files: { title: '搜索文件', icon: 'search' },
  write_file: { title: '写入文件', icon: 'edit' },
  edit_file: { title: '编辑文件', icon: 'edit' },
  run_terminal: { title: '执行命令', icon: 'terminal' },
  ask_user: { title: '向你确认', icon: 'info' },
  mcp_project_list: { title: '列出工作区工程', icon: 'folder' },
  mcp_project_open: { title: '打开工程', icon: 'folder' },
  mcp_project_new: { title: '新建工程', icon: 'plus' },
  mcp_project_save: { title: '保存工程', icon: 'save' },
  mcp_bone_create: { title: '创建骨骼', icon: 'bone' },
  mcp_bone_update: { title: '更新骨骼', icon: 'bone' },
  mcp_bone_delete: { title: '删除骨骼', icon: 'bone' },
  mcp_bones_list: { title: '读取骨骼列表', icon: 'bone' },
  mcp_bones_tree: { title: '读取骨骼树', icon: 'bone' },
  mcp_bone_keys: { title: '设置骨骼关键帧', icon: 'key' },
  mcp_slot_create: { title: '创建插槽', icon: 'layers' },
  mcp_slot_update: { title: '更新插槽', icon: 'layers' },
  mcp_slots_list: { title: '读取插槽列表', icon: 'layers' },
  mcp_layers_add: { title: '导入图层素材', icon: 'image' },
  mcp_image_add: { title: '生成或写入图片', icon: 'image' },
  mcp_render_frame: { title: '渲染帧预览', icon: 'image' },
  mcp_render_animation: { title: '渲染动画多帧', icon: 'play' },
  mcp_editor_screenshot: { title: '截取舞台画面', icon: 'image' },
  mcp_editor_tabs: { title: '查看打开页签', icon: 'info' },
  mcp_weights_auto: { title: '自动计算权重', icon: 'drop' },
  mcp_mesh_create: { title: '生成绑定网格', icon: 'mesh' },
  mcp_animation_create: { title: '创建动画', icon: 'play' },
  mcp_animation_detail: { title: '读取动画详情', icon: 'play' },
  mcp_session_set: { title: '登记协同会话', icon: 'sparkle' },
  mcp_session_release: { title: '释放协同锁', icon: 'unlock' },
  mcp_skill_guide: { title: '查阅 MCP 技能文档', icon: 'info' },
};

function summarizeToolDetail(args: Record<string, unknown>): string {
  if (typeof args.question === 'string') return args.question;
  if (typeof args.command === 'string') return args.command;
  if (typeof args.path === 'string') return args.path;
  if (typeof args.name === 'string') return args.name;
  if (typeof args.project === 'string') return args.project;
  if (typeof args.topic === 'string') return args.topic;
  if (typeof args.pattern === 'string') return args.pattern;
  const entries = Object.entries(args).slice(0, 2);
  if (entries.length === 0) return '';
  return entries.map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`).join(', ');
}

export function formatToolDisplay(toolCall: ToolCallState): { title: string; detail: string; icon: string } {
  const mapped = TOOL_TITLE_MAP[toolCall.name];
  const detail = summarizeToolDetail(toolCall.args ?? {});
  if (mapped) {
    return { title: mapped.title, detail, icon: mapped.icon };
  }
  const fallbackName = toolCall.name.startsWith('mcp_') ? toolCall.name.slice(4) : toolCall.name;
  const fallbackIcon = toolCall.name === 'run_terminal' ? 'terminal' : toolCall.source === 'mcp' ? 'sparkle' : 'edit';
  return { title: fallbackName, detail, icon: fallbackIcon };
}
