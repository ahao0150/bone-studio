/**
 * AgentRuntime 队列 / 抢占 / 速度的测试夹具：用受控的假 Agent 替换 pi-agent-core。
 * run 何时输出、何时结束全由测试驱动，不触达真实模型。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import { AgentConfigStore } from '../src/agent/configStore';
import type { McpHub } from '../src/agent/mcpHub';
import { AgentRuntime } from '../src/agent/runtime';
import { AgentSessionStore } from '../src/agent/sessionStore';

type Listener = (ev: unknown) => unknown;

export interface FakeAgent {
  options: Record<string, unknown>;
  listeners: Set<Listener>;
  steering: Array<{ role: string; content: Array<{ type: string; text?: string }>; timestamp: number }>;
  abortCount: number;
  finishPrompt: (() => void) | null;
  subscribe(listener: Listener): () => void;
  abort(): void;
  steer(message: unknown): void;
  clearAllQueues(): void;
  hasQueuedMessages(): boolean;
  prompt(): Promise<void>;
  waitForIdle(): Promise<void>;
}

/** 已创建的假 Agent，按创建顺序排列（run 的启动顺序） */
const registry = vi.hoisted((): { agents: FakeAgent[] } => ({ agents: [] }));
export function allAgents(): FakeAgent[] {
  return registry.agents;
}

vi.mock('@mariozechner/pi-agent-core', () => {
  class FakeAgentImpl {
    options: Record<string, unknown>;
    listeners = new Set();
    steering: unknown[] = [];
    abortCount = 0;
    finishPrompt: (() => void) | null = null;
    constructor(options: Record<string, unknown>) {
      this.options = options;
      registry.agents.push(this as unknown as FakeAgent);
    }
    subscribe(listener: Listener) {
      this.listeners.add(listener);
      return () => {
        this.listeners.delete(listener);
      };
    }
    abort() {
      this.abortCount += 1;
    }
    steer(message: unknown) {
      this.steering.push(message);
    }
    clearAllQueues() {
      this.steering = [];
    }
    hasQueuedMessages() {
      return this.steering.length > 0;
    }
    async prompt() {
      await new Promise<void>((done) => {
        this.finishPrompt = done;
      });
    }
    async waitForIdle() {
      /* 结束时机由测试经 finishRun 决定 */
    }
  }
  return { Agent: FakeAgentImpl };
});

const tempDirs: string[] = [];

export function makeRuntime(): {
  runtime: AgentRuntime;
  sessionStore: AgentSessionStore;
  configStore: AgentConfigStore;
  profileId: string;
} {
  const dir = mkdtempSync(join(tmpdir(), 'bs-agent-rt-'));
  tempDirs.push(dir);
  const configStore = new AgentConfigStore(dir);
  const profile = configStore.get().profiles[0];
  configStore.update({ activeProfileId: profile.id, profiles: [{ ...profile, apiKey: 'sk-test' }] });
  const sessionStore = new AgentSessionStore(dir);
  const mcpHub = {
    sync: async () => undefined,
    listAgentTools: () => [],
    callTool: async () => undefined,
    dispose: async () => undefined,
  } as unknown as McpHub;
  const runtime = new AgentRuntime({
    configStore,
    sessionStore,
    mcpHub,
    getDefaultWorkspaceRoot: () => dir,
    attachmentsDir: join(dir, 'attachments'),
  });
  return { runtime, sessionStore, configStore, profileId: profile.id };
}

export function resetHarness(): void {
  registry.agents.length = 0;
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
}

export function currentAgent(): FakeAgent {
  const list = registry.agents;
  const agent = list[list.length - 1];
  if (!agent) throw new Error('no agent created');
  return agent;
}

export async function emitTo(agent: FakeAgent, ev: unknown): Promise<void> {
  for (const fn of [...agent.listeners]) await fn(ev);
}

export const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export async function until(cond: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${label}`);
    await sleep(10);
  }
}

/** 结束一个 run：先发 pi 的最后一个事件 agent_end，再放行 prompt，等到收尾退订监听 */
export async function finishRun(agent: FakeAgent = currentAgent()): Promise<void> {
  await emitTo(agent, { type: 'agent_end', messages: [] });
  await until(() => agent.finishPrompt !== null, 'prompt awaited');
  agent.finishPrompt!();
  await until(() => agent.listeners.size === 0, 'run settled');
}
