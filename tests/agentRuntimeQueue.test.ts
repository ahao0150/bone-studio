import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRuntime } from '../src/agent/runtime';
import type { AgentStreamEvent } from '../src/agent/types';
import {
  allAgents,
  currentAgent,
  emitTo,
  finishRun,
  makeRuntime,
  resetHarness,
  sleep,
  until,
} from './agentRuntimeHarness';

function subscribe(runtime: AgentRuntime, sessionId: string): AgentStreamEvent[] {
  const events: AgentStreamEvent[] = [];
  runtime.subscribeSession(sessionId, (ev) => events.push(ev));
  return events;
}

function queueSnapshots(events: AgentStreamEvent[]) {
  return events.flatMap((e) => (e.type === 'queue_updated' ? [e.queue] : []));
}

function userStarts(events: AgentStreamEvent[]): string[] {
  return events.flatMap((e) => (e.type === 'message_start' && e.message.role === 'user' ? [e.message.text] : []));
}

async function queueText(runtime: AgentRuntime, sessionId: string, text: string): Promise<string> {
  const res = await runtime.sendChat({ sessionId, prompt: text, delivery: 'queue' });
  if (res.delivery !== 'queued') throw new Error(`expected queued, got ${res.delivery}`);
  return res.queueItemId;
}

function storedTranscript(runtime: AgentRuntime, sessionId: string): string[] {
  const snap = runtime.getSnapshot(sessionId);
  return (snap?.type === 'snapshot' ? snap.session.messages : []).map((m) => `${m.role}:${m.text}`);
}

afterEach(() => {
  resetHarness();
});

describe('AgentRuntime 运行中排队（借鉴 ZCode queue）', () => {
  it('queues while running and auto-drains in admission order after each run completes', async () => {
    const { runtime, sessionStore } = makeRuntime();
    const session = sessionStore.create();
    const events = subscribe(runtime, session.id);

    const first = await runtime.sendChat({ sessionId: session.id, prompt: 'A' });
    expect(first.delivery).toBe('started');
    const autoQueued = await runtime.sendChat({ sessionId: session.id, prompt: 'B' });
    expect(autoQueued.delivery).toBe('queued');
    await queueText(runtime, session.id, 'C');
    const queue = queueSnapshots(events).at(-1)!;
    expect(queue.items.map((i) => i.text)).toEqual(['B', 'C']);
    expect(queue.paused).toBe(false);

    await finishRun();
    await until(() => allAgents().length === 2, 'B starts');
    expect(runtime.getQueue(session.id).items.map((i) => i.text)).toEqual(['C']);
    await finishRun();
    await until(() => allAgents().length === 3, 'C starts');
    await finishRun();

    expect(runtime.getQueue(session.id).items).toEqual([]);
    expect(storedTranscript(runtime, session.id)).toEqual([
      'user:A', 'assistant:', 'user:B', 'assistant:', 'user:C', 'assistant:',
    ]);
  });

  it('pauses the queue on a manual stop and resumes it on demand', async () => {
    const { runtime, sessionStore } = makeRuntime();
    const session = sessionStore.create();
    subscribe(runtime, session.id);
    await runtime.sendChat({ sessionId: session.id, prompt: 'A' });
    const bId = await queueText(runtime, session.id, 'B');

    runtime.abortSession(session.id);
    expect(currentAgent().abortCount).toBe(1);
    await finishRun();
    await sleep(30);
    expect(allAgents()).toHaveLength(1);
    expect(runtime.getQueue(session.id)).toEqual({
      items: [expect.objectContaining({ id: bId, text: 'B' })],
      paused: true,
      pauseReason: 'stopped',
    });

    await runtime.queueAction(session.id, 'resume');
    expect(allAgents()).toHaveLength(2);
    expect(runtime.getQueue(session.id)).toEqual({ items: [], paused: false });
  });

  it('pauses the queue with reason error when the run fails', async () => {
    const { runtime, sessionStore } = makeRuntime();
    const session = sessionStore.create();
    subscribe(runtime, session.id);
    await runtime.sendChat({ sessionId: session.id, prompt: 'A' });
    await queueText(runtime, session.id, 'B');

    await emitTo(currentAgent(), {
      type: 'turn_end',
      message: { role: 'assistant', stopReason: 'error', errorMessage: 'boom' },
      toolResults: [],
    });
    await finishRun();
    await sleep(30);

    expect(allAgents()).toHaveLength(1);
    expect(runtime.getQueue(session.id)).toEqual({
      items: [expect.objectContaining({ text: 'B' })],
      paused: true,
      pauseReason: 'error',
    });
  });
});

describe('AgentRuntime 中途引导（借鉴 ZCode steer）', () => {
  it('injects at the next boundary: persisted before the reply and marked guided once drained', async () => {
    const { runtime, sessionStore } = makeRuntime();
    const session = sessionStore.create();
    const events = subscribe(runtime, session.id);
    const started = await runtime.sendChat({ sessionId: session.id, prompt: 'A' });
    if (started.delivery !== 'started') throw new Error('expected started');

    const steered = await runtime.sendChat({ sessionId: session.id, prompt: 'B', delivery: 'steer' });
    expect(steered).toMatchObject({ delivery: 'steered', assistantMessageId: started.assistantMessageId });

    const agent = currentAgent();
    expect(agent.steering).toHaveLength(1);
    // 发给模型的投影带中途提示；存储与界面保持原文，且引导消息先于回复落盘
    const projected = agent.steering[0].content[0];
    expect(projected.type).toBe('text');
    expect(projected.text).toContain('B');
    expect(projected.text).toContain('中途补充');
    expect(sessionStore.get(session.id)!.messages.map((m) => `${m.role}:${m.text}`)).toEqual(['user:A', 'user:B']);
    expect(events.filter((e) => e.type === 'steer_state')).toEqual([]);

    // pi 在安全边界排空 steering 队列时原样发出 user 消息事件
    await emitTo(agent, { type: 'message_start', message: agent.steering[0] });
    expect(events.filter((e) => e.type === 'steer_state')).toEqual([
      { type: 'steer_state', messageId: steered.userMessageId, status: 'guided', targetMessageId: started.assistantMessageId },
    ]);

    await finishRun(agent);
    const stored = sessionStore.get(session.id)!.messages;
    expect(stored.map((m) => `${m.role}:${m.text}`)).toEqual(['user:A', 'user:B', 'assistant:']);
    expect(stored[1].delivery).toEqual({ kind: 'steer', status: 'guided', targetMessageId: stored[2].id });
  });

  it('marks an undelivered steer as discarded when the run ends first', async () => {
    const { runtime, sessionStore } = makeRuntime();
    const session = sessionStore.create();
    const events = subscribe(runtime, session.id);
    await runtime.sendChat({ sessionId: session.id, prompt: 'A' });
    const steered = await runtime.sendChat({ sessionId: session.id, prompt: 'B', delivery: 'steer' });

    await finishRun();

    expect(events.filter((e) => e.type === 'steer_state')).toEqual([
      { type: 'steer_state', messageId: steered.userMessageId, status: 'discarded', targetMessageId: expect.any(String) },
    ]);
    expect(sessionStore.get(session.id)!.messages[1].delivery?.status).toBe('discarded');
  });
});

describe('AgentRuntime 立即发送（借鉴 ZCode send-now）与队列操作', () => {
  it('aborts the running turn, starts a new one, and keeps the queue for later', async () => {
    const { runtime, sessionStore } = makeRuntime();
    const session = sessionStore.create();
    const events = subscribe(runtime, session.id);
    await runtime.sendChat({ sessionId: session.id, prompt: 'A' });
    await queueText(runtime, session.id, 'B');
    const firstAgent = currentAgent();

    const pending = runtime.sendChat({ sessionId: session.id, prompt: 'C', delivery: 'now' });
    await until(() => firstAgent.abortCount === 1, 'old run aborted');
    expect(runtime.getQueue(session.id).items.map((i) => i.text)).toEqual(['B']);
    await finishRun(firstAgent);
    const result = await pending;
    expect(result.delivery).toBe('started');
    expect(allAgents()).toHaveLength(2);

    // C 是新轮的普通用户消息，排在被抢占轮的收尾之后；队列未暂停
    const marks = events.flatMap((e) =>
      e.type === 'turn_done' ? ['turn_done'] : e.type === 'message_start' && e.message.role === 'user' ? [`user:${e.message.text}`] : [],
    );
    expect(marks).toEqual(['user:A', 'turn_done', 'user:C']);
    expect(runtime.getQueue(session.id).paused).toBe(false);

    await finishRun();
    await until(() => allAgents().length === 3, 'queued B resumes after the preempting run');
    await finishRun();
    expect(storedTranscript(runtime, session.id)).toEqual([
      'user:A', 'assistant:', 'user:C', 'assistant:', 'user:B', 'assistant:',
    ]);
  });

  it('sends a queued item now, restores it in place when the send is rejected, and removes on demand', async () => {
    const { runtime, sessionStore, configStore, profileId } = makeRuntime();
    const session = sessionStore.create();
    subscribe(runtime, session.id);
    await runtime.sendChat({ sessionId: session.id, prompt: 'A' });
    const bId = await queueText(runtime, session.id, 'B');
    const cId = await queueText(runtime, session.id, 'C');
    const firstAgent = currentAgent();

    const pending = runtime.queueAction(session.id, 'send_now', bId);
    await until(() => firstAgent.abortCount === 1, 'aborted');
    expect(runtime.getQueue(session.id).items.map((i) => i.text)).toEqual(['C']);
    await finishRun(firstAgent);
    await pending;
    expect(allAgents()).toHaveLength(2);

    // 发送前置校验失败：不动当前轮，原项原位放回
    configStore.update({ clearApiKeyIds: [profileId], profiles: configStore.getPublic().profiles });
    await expect(runtime.queueAction(session.id, 'send_now', cId)).rejects.toThrow('API Key');
    expect(runtime.getQueue(session.id).items.map((i) => i.text)).toEqual(['C']);
    expect(currentAgent().abortCount).toBe(0);

    await runtime.queueAction(session.id, 'remove', cId);
    await runtime.queueAction(session.id, 'remove', 'missing');
    expect(runtime.getQueue(session.id).items).toEqual([]);
    expect(storedTranscript(runtime, session.id)).toEqual(['user:A', 'assistant:', 'user:B', 'assistant:']);
  });
});

describe('AgentRuntime 输出速度', () => {
  it('streams an estimated rate while generating and settles on the reported output rate', async () => {
    const { runtime, sessionStore } = makeRuntime();
    const session = sessionStore.create();
    const events = subscribe(runtime, session.id);
    await runtime.sendChat({ sessionId: session.id, prompt: 'A' });
    const agent = currentAgent();

    // 两次模型请求，各输出 60 个估算 token（约 100 tok/s）
    for (let turn = 0; turn < 2; turn++) {
      if (turn === 1) await emitTo(agent, { type: 'turn_start' });
      for (let i = 0; i < 6; i++) {
        await emitTo(agent, {
          type: 'message_update',
          message: { role: 'assistant' },
          assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'x'.repeat(40), partial: {} },
        });
        await sleep(100);
      }
      await emitTo(agent, {
        type: 'turn_end',
        message: { role: 'assistant', stopReason: 'stop', usage: { input: 300, output: 60, totalTokens: 360 } },
        toolResults: [],
      });
    }

    const tokenRates = () => events.flatMap((e) => (e.type === 'token_rate' ? [e] : []));
    const lastStreaming = tokenRates().filter((e) => e.phase === 'streaming').at(-1);
    expect(lastStreaming?.tokensPerSecond).toBeGreaterThan(60);
    expect(lastStreaming?.tokensPerSecond).toBeLessThan(110);

    await finishRun(agent);
    const final = tokenRates().find((e) => e.phase === 'final');
    expect(final).toMatchObject({ phase: 'final', estimatedTokens: 120 });
    expect(final!.tokensPerSecond).toBeGreaterThan(80);
    expect(final!.tokensPerSecond).toBeLessThan(105);

    // 用量按整条回复累计；速度为报告值 ÷ 纯生成时长
    const reply = sessionStore.get(session.id)!.messages.at(-1)!;
    expect(reply.usage).toEqual({ input: 600, output: 120, totalTokens: 720 });
    expect(reply.stats).toMatchObject({ outputTokens: 120, estimated: false, tokensPerSecond: final!.tokensPerSecond });
  });
});
