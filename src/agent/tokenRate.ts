/**
 * 粗略估算文本对应的 token 数（不依赖 tokenizer）：
 * ASCII 约 4 字符 / token；CJK 等非 ASCII 字符约 1.4 字 / token。
 */
export function estimateTokens(text: string): number {
  let ascii = 0;
  let wide = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      i++; // 代理对按一个字符计
      wide++;
    } else if (code < 0x80) {
      ascii++;
    } else {
      wide++;
    }
  }
  return ascii * 0.25 + wide * 0.7;
}

/** 速度展示：固定一位小数，极小正值显示为 `<0.1`，无效值返回空串 */
export function formatTokensPerSecond(tps: number | null | undefined): string {
  if (typeof tps !== 'number' || !Number.isFinite(tps) || tps < 0) return '';
  if (tps > 0 && tps < 0.05) return '<0.1';
  return tps.toFixed(1);
}

/**
 * 滑动窗口速度追踪：记录每次输出增量到达的时刻与「增量前」的累计 token。
 * 速度 = 窗口起点那一拍起的全部增量 ÷（当前时刻 − 窗口起点时刻），
 * 因此输出卡住时读数会自然衰减，而不是停在旧值。
 */
export class TokenRateTracker {
  /** 起点后不足这个跨度时不出读数：刚开始输出的头几拍窗口太短，读数会被放大 */
  static readonly MIN_SPAN_MS = 400;

  private samples: Array<{ t: number; tokens: number }> = [];
  private total = 0;

  constructor(private readonly windowMs = 6000) {}

  reset(): void {
    this.samples = [];
    this.total = 0;
  }

  get tokens(): number {
    return this.total;
  }

  get hasSamples(): boolean {
    return this.samples.length > 0;
  }

  addDelta(delta: string, now: number): void {
    if (!delta) return;
    this.samples.push({ t: now, tokens: this.total });
    this.total += estimateTokens(delta);
    this.trim(now);
  }

  /** 窗口内速度（token/s）；样本不足（刚起步，或已全部滑出窗口）返回 null，调用方保持上一次读数 */
  rate(now: number): number | null {
    this.trim(now);
    const start = this.samples[0];
    if (!start || this.samples.length < 2) return null;
    const span = now - start.t;
    if (span < TokenRateTracker.MIN_SPAN_MS) return null;
    return ((this.total - start.tokens) / span) * 1000;
  }

  /** 丢弃滑出窗口的采样，但至少保留最后一个，保证卡住时仍能算出衰减读数 */
  private trim(now: number): void {
    const cutoff = now - this.windowMs;
    let drop = 0;
    while (drop < this.samples.length - 1 && this.samples[drop].t < cutoff) drop++;
    if (drop > 0) this.samples.splice(0, drop);
  }
}
