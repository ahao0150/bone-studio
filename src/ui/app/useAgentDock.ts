import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AgentConfig,
  AgentDelivery,
  AgentQueueAction,
  AgentQueueState,
  AgentSessionSummary,
  AgentStreamEvent,
  AgentTokenRateEvent,
  ApprovalDecision,
  ChatAttachment,
  ChatMessage,
  EditorContextSnapshot,
  McpServerRuntimeStatus,
  ModelProfile,
  PendingApproval,
  PendingAsk,
  ProviderTemplate,
} from '../../agent/types';
import { formatSlotMentionTokens } from '../../plugins/builtin/aiAgent/AgentMentionMenu';
import { applyStreamEventToMessages } from '../../plugins/builtin/aiAgent/streamParts';
import { useStoredSize } from '../Sash';

/** 最近一次输出速度读数（流式估算或本轮准确值） */
export type AgentTokenRate = AgentTokenRateEvent;

const EMPTY_QUEUE: AgentQueueState = { items: [], paused: false };

export interface UseAgentDockParams {
  enabled: boolean;
  getEditorContext: () => EditorContextSnapshot;
  flash: (msg: string, duration?: number) => void;
}

export function useAgentDock(params: UseAgentDockParams) {
  const { enabled, getEditorContext, flash } = params;
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'j') return;
      event.preventDefault();
      if (!event.repeat) setOpen((value) => !value);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled]);

  const [width, setWidth] = useStoredSize('agentWidth', 370);
  const [config, setConfig] = useState<AgentConfig | null>(null);
  const [templates, setTemplates] = useState<ProviderTemplate[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServerRuntimeStatus[]>([]);
  const [sessions, setSessions] = useState<AgentSessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);
  const [pendingAsk, setPendingAsk] = useState<PendingAsk | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'models' | 'mcp' | 'prompt'>('models');
  const [pendingDraft, setPendingDraft] = useState<{ text: string; seq: number } | null>(null);
  // 待发送队列与输出速度都以服务端事件为准，前端不自行推断
  const [queue, setQueue] = useState<AgentQueueState>(EMPTY_QUEUE);
  const [tokenRate, setTokenRate] = useState<AgentTokenRate | null>(null);
  const draftSeqRef = useRef(0);
  const loadedOnceRef = useRef(false);
  const pendingDeltasRef = useRef<AgentStreamEvent[]>([]);
  const rafIdRef = useRef<number | null>(null);

  const refreshSessions = useCallback(async () => {
    try {
      const res = await fetch('/api/agent/sessions', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { sessions?: AgentSessionSummary[] };
      const list = Array.isArray(data.sessions) ? data.sessions : [];
      setSessions(list);
      return list;
    } catch {
      return undefined;
    }
  }, []);

  const refreshMcp = useCallback(async () => {
    try {
      const res = await fetch('/api/agent/mcp/status', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { servers?: McpServerRuntimeStatus[] };
      setMcpServers(Array.isArray(data.servers) ? data.servers : []);
    } catch {
      /* ignore */
    }
  }, []);

  const loadConfig = useCallback(async () => {
    try {
      const res = await fetch('/api/agent/config', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { config?: AgentConfig; templates?: ProviderTemplate[] };
      if (data.config) setConfig(data.config);
      if (Array.isArray(data.templates)) setTemplates(data.templates);
    } catch {
      /* ignore */
    }
  }, []);

  const createSession = useCallback(async (profileId?: string): Promise<string | null> => {
    try {
      const res = await fetch('/api/agent/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileId }),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { session?: { id: string; messages: ChatMessage[] } };
      if (!data.session) return null;
      setActiveSessionId(data.session.id);
      setMessages(data.session.messages ?? []);
      setPendingApproval(null);
      setPendingAsk(null);
      setChatError(null);
      setQueue(EMPTY_QUEUE);
      setTokenRate(null);
      await refreshSessions();
      return data.session.id;
    } catch {
      return null;
    }
  }, [refreshSessions]);

  const selectSession = useCallback((id: string) => {
    setChatError(null);
    setPendingApproval(null);
    setPendingAsk(null);
    setQueue(EMPTY_QUEUE);
    setTokenRate(null);
    setActiveSessionId(id);
  }, []);

  const deleteSession = useCallback(async (id: string) => {
    try {
      await fetch(`/api/agent/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const list = await refreshSessions();
      if (activeSessionId === id) {
        if (list && list.length > 0) {
          setActiveSessionId(list[0].id);
        } else {
          await createSession();
        }
      }
    } catch {
      /* ignore */
    }
  }, [activeSessionId, createSession, refreshSessions]);

  // 面板打开且插件启用时按需初始化配置、MCP 状态与默认会话
  useEffect(() => {
    if (!enabled || !open) return;
    if (loadedOnceRef.current) return;
    loadedOnceRef.current = true;
    void (async () => {
      await loadConfig();
      void refreshMcp();
      const list = await refreshSessions();
      if (list && list.length > 0) {
        setActiveSessionId((cur) => cur || list[0].id);
      } else {
        await createSession();
      }
    })();
  }, [createSession, enabled, loadConfig, open, refreshMcp, refreshSessions]);

  // 插件被禁用时自动收起面板
  useEffect(() => {
    if (!enabled && open) setOpen(false);
  }, [enabled, open, setOpen]);

  // 订阅当前会话 SSE 事件流（delta 经 32ms 合并批处理，结构事件先同步 flush 再落状态）
  useEffect(() => {
    if (!enabled || !open || !activeSessionId) return;
    const es = new EventSource(`/api/agent/sessions/${encodeURIComponent(activeSessionId)}/stream`);

    const flushPendingDeltas = () => {
      if (rafIdRef.current !== null) {
        window.clearTimeout(rafIdRef.current);
        rafIdRef.current = null;
      }
      const batch = pendingDeltasRef.current;
      if (batch.length === 0) return;
      pendingDeltasRef.current = [];
      setMessages((prev) => {
        let next = prev;
        for (const deltaEv of batch) {
          next = applyStreamEventToMessages(next, deltaEv);
        }
        return next;
      });
    };

    const enqueueDelta = (ev: Extract<AgentStreamEvent, { type: 'text_delta' | 'thinking_delta' }>) => {
      const queue = pendingDeltasRef.current;
      const last = queue[queue.length - 1];
      if (
        last &&
        last.type === ev.type &&
        last.messageId === ev.messageId &&
        (last.partId ?? '') === (ev.partId ?? '')
      ) {
        last.delta += ev.delta;
      } else {
        queue.push({ ...ev });
      }
      if (rafIdRef.current === null) {
        rafIdRef.current = window.setTimeout(() => {
          rafIdRef.current = null;
          flushPendingDeltas();
        }, 32);
      }
    };

    const applyEvent = (ev: AgentStreamEvent) => {
      if (ev.type === 'text_delta' || ev.type === 'thinking_delta') {
        enqueueDelta(ev);
        return;
      }

      flushPendingDeltas();

      if (ev.type === 'snapshot') {
        setMessages(ev.session.messages ?? []);
        setIsRunning(ev.isRunning);
        setPendingApproval(ev.pendingApproval ?? null);
        setPendingAsk(ev.pendingAsk ?? null);
        setQueue(ev.queue ?? EMPTY_QUEUE);
        setTokenRate(null);
        return;
      }
      if (ev.type === 'queue_updated') {
        setQueue(ev.queue);
        return;
      }
      if (ev.type === 'token_rate') {
        // 高频小事件：只更新读数，不触碰消息列表
        setTokenRate(ev);
        return;
      }
      if (ev.type === 'approval_required') {
        setPendingApproval(ev.approval);
        return;
      }
      if (ev.type === 'approval_resolved') {
        setPendingApproval((cur) => (cur?.approvalId === ev.approvalId ? null : cur));
        return;
      }
      if (ev.type === 'ask_required') {
        setPendingAsk(ev.ask);
        return;
      }
      if (ev.type === 'ask_resolved') {
        setPendingAsk((cur) => (cur?.askId === ev.askId ? null : cur));
        return;
      }
      if (ev.type === 'run_state') {
        setIsRunning(ev.isRunning);
        return;
      }
      if (ev.type === 'error') {
        setChatError(ev.error);
      }
      if (ev.type === 'turn_done') {
        setPendingApproval(null);
        setPendingAsk(null);
        void refreshSessions();
      }
      setMessages((prev) => applyStreamEventToMessages(prev, ev));
    };

    const eventNames: AgentStreamEvent['type'][] = [
      'snapshot',
      'message_start',
      'text_delta',
      'text_end',
      'thinking_delta',
      'thinking_end',
      'tool_start',
      'tool_update',
      'tool_end',
      'approval_required',
      'approval_resolved',
      'ask_required',
      'ask_resolved',
      'turn_done',
      'error',
      'run_state',
      'queue_updated',
      'steer_state',
      'token_rate',
    ];
    for (const name of eventNames) {
      es.addEventListener(name, (raw) => {
        try {
          applyEvent(JSON.parse((raw as MessageEvent).data) as AgentStreamEvent);
        } catch {
          /* ignore bad event */
        }
      });
    }
    return () => {
      if (rafIdRef.current !== null) {
        window.clearTimeout(rafIdRef.current);
        rafIdRef.current = null;
      }
      pendingDeltasRef.current = [];
      es.close();
    };
  }, [activeSessionId, enabled, open, refreshSessions]);

  /**
   * 发送消息。运行中按 `delivery` 裁决去向（默认 `auto`：运行中排队）；
   * 空闲时任何方式都等同直接发送。返回 false 时调用方应把内容留在输入框。
   */
  const sendMessage = useCallback(async (
    prompt: string,
    attachments: ChatAttachment[] = [],
    delivery: AgentDelivery = 'auto',
  ): Promise<boolean> => {
    setChatError(null);
    let sessionId = activeSessionId;
    if (!sessionId) {
      sessionId = await createSession(config?.activeProfileId);
    }
    if (!sessionId) {
      setChatError('无法创建对话会话，请检查本地服务连接');
      return false;
    }
    try {
      const res = await fetch(`/api/agent/sessions/${encodeURIComponent(sessionId)}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          attachments,
          profileId: config?.activeProfileId,
          editorContext: getEditorContext(),
          delivery,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setChatError(data.error || `请求失败（HTTP ${res.status}）`);
        return false;
      }
      return true;
    } catch (err) {
      setChatError(err instanceof Error ? err.message : String(err));
      return false;
    }
  }, [activeSessionId, config?.activeProfileId, createSession, getEditorContext]);

  /** 待发送队列操作；返回后端是否实际生效（目标项已不在队列时为 false，内容不应再移回输入框） */
  const queueAction = useCallback(async (action: AgentQueueAction, itemId?: string): Promise<boolean> => {
    if (!activeSessionId) return false;
    try {
      const res = await fetch(`/api/agent/sessions/${encodeURIComponent(activeSessionId)}/queue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, itemId }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; applied?: boolean };
      if (!res.ok) {
        setChatError(data.error || `队列操作失败（HTTP ${res.status}）`);
        return false;
      }
      return data.applied !== false;
    } catch (err) {
      setChatError(err instanceof Error ? err.message : String(err));
      return false;
    }
  }, [activeSessionId]);

  const abortRun = useCallback(async () => {
    if (!activeSessionId) return;
    try {
      await fetch(`/api/agent/sessions/${encodeURIComponent(activeSessionId)}/abort`, { method: 'POST' });
    } catch {
      /* ignore */
    }
  }, [activeSessionId]);

  const approveTool = useCallback(async (approvalId: string, decision: ApprovalDecision) => {
    if (!activeSessionId) return;
    try {
      await fetch(`/api/agent/sessions/${encodeURIComponent(activeSessionId)}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approvalId, decision }),
      });
    } catch {
      /* ignore */
    }
  }, [activeSessionId]);

  const answerAsk = useCallback(async (
    askId: string,
    selected: string[],
    custom?: string,
    cancelled?: boolean,
  ) => {
    if (!activeSessionId) return;
    try {
      const res = await fetch(`/api/agent/sessions/${encodeURIComponent(activeSessionId)}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ askId, selected, custom, cancelled: cancelled === true }),
      });
      if (res.ok) setPendingAsk((cur) => (cur?.askId === askId ? null : cur));
    } catch {
      /* ignore */
    }
  }, [activeSessionId]);

  const saveConfig = useCallback(async (
    patch: Partial<AgentConfig> & { clearApiKeyIds?: string[] },
    toastMsg?: string,
  ): Promise<boolean> => {
    try {
      const res = await fetch('/api/agent/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = (await res.json()) as { config?: AgentConfig; mcp?: McpServerRuntimeStatus[]; error?: string };
      if (!res.ok) {
        flash(data.error || '保存配置失败');
        return false;
      }
      if (data.config) setConfig(data.config);
      if (Array.isArray(data.mcp)) setMcpServers(data.mcp);
      if (toastMsg) flash(toastMsg);
      return true;
    } catch (err) {
      flash(`保存失败：${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }, [flash]);

  const testModelProfile = useCallback(async (profile: ModelProfile) => {
    const res = await fetch('/api/agent/models/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile }),
    });
    return (await res.json()) as { ok: boolean; latencyMs: number; reply?: string; error?: string };
  }, []);

  const fetchProfileModels = useCallback(async (profile: Partial<ModelProfile>) => {
    const res = await fetch('/api/agent/models/list', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile }),
    });
    return (await res.json()) as { ok: boolean; models: string[]; error?: string };
  }, []);

  const reconnectMcp = useCallback(async (serverId?: string) => {
    try {
      const res = await fetch('/api/agent/mcp/reconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverId }),
      });
      const data = (await res.json()) as { servers?: McpServerRuntimeStatus[] };
      if (Array.isArray(data.servers)) setMcpServers(data.servers);
      flash('已重新连接 MCP 服务');
    } catch {
      flash('MCP 重连失败');
    }
  }, [flash]);

  const consumePendingDraft = useCallback(() => {
    setPendingDraft(null);
  }, []);

  const addSlotsToChat = useCallback((slots: string[]) => {
    if (!enabled) return;
    const unique = slots.filter((s, idx, arr) => Boolean(s.trim()) && arr.indexOf(s) === idx);
    if (unique.length === 0) return;
    const tokens = formatSlotMentionTokens(unique);
    if (!tokens) return;
    setOpen(true);
    setPendingDraft((prev) => ({
      text: prev ? `${prev.text} ${tokens}` : tokens,
      seq: ++draftSeqRef.current,
    }));
    flash(unique.length === 1 ? `已将插槽「${unique[0]}」添加到 AI 对话` : `已将 ${unique.length} 个插槽添加到 AI 对话`);
  }, [enabled, flash, setOpen]);

  return {
    open,
    setOpen,
    width,
    setWidth,
    config,
    templates,
    mcpServers,
    sessions,
    activeSessionId,
    messages,
    isRunning,
    pendingApproval,
    pendingAsk,
    chatError,
    setChatError,
    queue,
    tokenRate,
    queueAction,
    pendingDraft,
    consumePendingDraft,
    addSlotsToChat,
    settingsOpen,
    setSettingsOpen,
    settingsTab,
    setSettingsTab,
    createSession,
    selectSession,
    deleteSession,
    sendMessage,
    abortRun,
    approveTool,
    answerAsk,
    saveConfig,
    testModelProfile,
    fetchProfileModels,
    reconnectMcp,
    refreshMcp,
  };
}
