import { describe, expect, it } from 'vitest';
import { pauseQueueAfterRun, resolveDelivery, RunQueue } from '../src/agent/runQueue';
import { estimateTokens, formatTokensPerSecond, TokenRateTracker } from '../src/agent/tokenRate';
import type { QueuedInput } from '../src/agent/types';

function item(id: string): QueuedInput {
  return { id, sessionId: 's1', createdAt: 1, text: id, attachments: [] };
}

describe('resolveDelivery 运行中投递裁决', () => {
  it('starts a new run when idle regardless of the requested delivery', () => {
    for (const d of ['auto', 'queue', 'steer', 'now'] as const) {
      expect(resolveDelivery(d, false)).toBe('start');
    }
  });

  it('queues auto/queue and keeps steer/now explicit while running', () => {
    expect(resolveDelivery('auto', true)).toBe('queue');
    expect(resolveDelivery('queue', true)).toBe('queue');
    expect(resolveDelivery('steer', true)).toBe('steer');
    expect(resolveDelivery('now', true)).toBe('now');
  });

  it('pauses the queue only after a manual stop or an error', () => {
    expect(pauseQueueAfterRun('completed')).toBeNull();
    expect(pauseQueueAfterRun('preempt')).toBeNull();
    expect(pauseQueueAfterRun('user_stop')).toBe('stopped');
    expect(pauseQueueAfterRun('error')).toBe('error');
  });
});

describe('RunQueue 会话待发送队列', () => {
  it('drains in admission order and reports an immutable snapshot', () => {
    const q = new RunQueue();
    expect(q.canAutoDrain()).toBe(false);
    q.add(item('a'));
    q.add(item('b'));
    const snap = q.snapshot();
    snap.items[0].text = 'mutated';
    expect(q.snapshot().items[0].text).toBe('a');
    expect(q.canAutoDrain()).toBe(true);
    expect(q.takeFirst()?.item.id).toBe('a');
    expect(q.takeFirst()?.item.id).toBe('b');
    expect(q.takeFirst()).toBeNull();
  });

  it('keeps content but stops auto-draining once paused, until resumed', () => {
    const q = new RunQueue();
    q.add(item('a'));
    q.pause('stopped');
    expect(q.snapshot()).toEqual({ items: [item('a')], paused: true, pauseReason: 'stopped' });
    expect(q.canAutoDrain()).toBe(false);
    q.resume();
    expect(q.snapshot()).toEqual({ items: [item('a')], paused: false });
    expect(q.canAutoDrain()).toBe(true);
  });

  it('restores a removed item at its original position', () => {
    const q = new RunQueue();
    for (const id of ['a', 'b', 'c']) q.add(item(id));
    const entry = q.remove('b')!;
    expect(entry.index).toBe(1);
    expect(q.remove('missing')).toBeNull();
    q.restore(entry);
    expect(q.snapshot().items.map((it) => it.id)).toEqual(['a', 'b', 'c']);
    expect(q.clear().map((it) => it.id)).toEqual(['a', 'b', 'c']);
    expect(q.length).toBe(0);
  });
});

describe('estimateTokens / formatTokensPerSecond', () => {
  it('splits ASCII and wide characters and counts surrogate pairs once', () => {
    expect(estimateTokens('abcd')).toBeCloseTo(1, 5);
    expect(estimateTokens('中文')).toBeCloseTo(1.4, 5);
    expect(estimateTokens('😀')).toBeCloseTo(0.7, 5);
    expect(estimateTokens('')).toBe(0);
  });

  it('formats one decimal with a floor for tiny positive values', () => {
    expect(formatTokensPerSecond(null)).toBe('');
    expect(formatTokensPerSecond(Number.NaN)).toBe('');
    expect(formatTokensPerSecond(0)).toBe('0.0');
    expect(formatTokensPerSecond(0.03)).toBe('<0.1');
    expect(formatTokensPerSecond(12.34)).toBe('12.3');
  });
});

describe('TokenRateTracker 滑动窗口速度', () => {
  it('returns null before any output', () => {
    expect(new TokenRateTracker().rate(1000)).toBeNull();
  });

  it('measures steady output at its true rate', () => {
    const t = new TokenRateTracker(6000);
    for (let i = 0; i < 30; i++) t.addDelta('abcd', i * 100);
    // 30 个采样点共 30 token，窗口覆盖全程
    expect(t.rate(0)).toBeNull(); // 起点处没有可观测的跨度
    expect(t.rate(300)).toBeNull(); // 起步阶段窗口太短，不出读数（否则会被放大）
    expect(t.rate(3000)).toBeCloseTo(10, 0);
  });

  it('decays toward zero when output stalls instead of holding the last value', () => {
    const t = new TokenRateTracker(6000);
    for (let i = 0; i < 30; i++) t.addDelta('abcd', i * 100); // 到 2.9s 共 30 token
    const atStallStart = t.rate(3000) ?? 0;
    const later = t.rate(6000) ?? 0;
    const muchLater = t.rate(8000) ?? 0;
    expect(atStallStart).toBeCloseTo(10, 0);
    expect(later).toBeLessThan(atStallStart);
    expect(muchLater).toBeLessThan(later);
    // 样本全部滑出窗口后不再出读数，调用方保持上一次（已衰减的）值
    expect(t.rate(9000)).toBeNull();
  });

  it('drops samples older than the window so speed tracks the recent phase', () => {
    const t = new TokenRateTracker(2000);
    for (let i = 0; i < 40; i++) t.addDelta('abcd', i * 100); // 慢速阶段：10 tok/s，到 3.9s
    for (let i = 0; i < 10; i++) t.addDelta('abcd'.repeat(10), 4000 + i * 100); // 快速阶段：100 tok/s
    // 2s 窗口内：起点拍起 11 个慢速 token + 100 个快速 token = 111 token / 2s
    expect(t.rate(4900)).toBeCloseTo(55.5, 0);
  });
});
