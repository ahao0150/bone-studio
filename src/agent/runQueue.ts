import type { AgentDelivery, AgentQueueState, QueuedInput } from './types';

/**
 * 运行中输入的投递裁决（纯函数，前后端共用）。
 * 空闲时任何投递方式都等同直接开新轮；运行中 `auto` 落到队列。
 */
export type ResolvedDelivery = 'start' | 'queue' | 'steer' | 'now';

export function resolveDelivery(requested: AgentDelivery, isRunning: boolean): ResolvedDelivery {
  if (!isRunning) return 'start';
  if (requested === 'auto' || requested === 'queue') return 'queue';
  return requested;
}

export type RunEndReason = 'completed' | 'user_stop' | 'preempt' | 'error';

/** 本轮结束后队列是否需要暂停：手动停止 / 出错时暂停并保留内容，其余情况不动 */
export function pauseQueueAfterRun(reason: RunEndReason): AgentQueueState['pauseReason'] | null {
  if (reason === 'user_stop') return 'stopped';
  if (reason === 'error') return 'error';
  return null;
}

export interface QueueEntry {
  item: QueuedInput;
  index: number;
}

/**
 * 会话级待发送队列：仅存在于当前进程内存，不跨进程恢复（与 ZCode 的 volatile queue 一致）。
 * 入队顺序即发送顺序；`take` 记住原位置，供「立即发送」失败时原位放回。
 */
export class RunQueue {
  private items: QueuedInput[] = [];
  private paused = false;
  private pauseReason: AgentQueueState['pauseReason'];

  get length(): number {
    return this.items.length;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  add(item: QueuedInput): void {
    this.items.push(item);
  }

  /** 取出并移除队首 */
  takeFirst(): QueueEntry | null {
    if (this.items.length === 0) return null;
    return this.remove(this.items[0].id);
  }

  /** 从队列摘掉指定项；不存在返回 null */
  remove(id: string): QueueEntry | null {
    const index = this.items.findIndex((it) => it.id === id);
    if (index < 0) return null;
    const [item] = this.items.splice(index, 1);
    return { item, index };
  }

  restore(entry: QueueEntry): void {
    this.items.splice(Math.min(entry.index, this.items.length), 0, entry.item);
  }

  pause(reason: NonNullable<AgentQueueState['pauseReason']>): void {
    this.paused = true;
    this.pauseReason = reason;
  }

  resume(): void {
    this.paused = false;
    this.pauseReason = undefined;
  }

  clear(): QueuedInput[] {
    const removed = this.items;
    this.items = [];
    return removed;
  }

  /** 未暂停且有内容时才允许自动续发 */
  canAutoDrain(): boolean {
    return !this.paused && this.items.length > 0;
  }

  snapshot(): AgentQueueState {
    return {
      items: this.items.map((it) => ({ ...it })),
      paused: this.paused,
      ...(this.paused && this.pauseReason ? { pauseReason: this.pauseReason } : {}),
    };
  }
}
