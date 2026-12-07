export interface ThinkSplitChunk {
  kind: 'thinking' | 'text';
  text: string;
}

const OPEN_TAG = '<think>';
const CLOSE_TAG = '</think>';

/**
 * 流式分离正文中的 `<think>...</think>` 思考标签（支持跨分片截断的标签前缀缓冲）。
 */
export function createThinkTagSplitter() {
  let inThink = false;
  let pending = '';

  const push = (chunk: string): ThinkSplitChunk[] => {
    if (!chunk) return [];
    pending += chunk;
    const out: ThinkSplitChunk[] = [];

    while (pending.length > 0) {
      const tag = inThink ? CLOSE_TAG : OPEN_TAG;
      const lower = pending.toLowerCase();
      const idx = lower.indexOf(tag);

      if (idx >= 0) {
        if (idx > 0) {
          out.push({ kind: inThink ? 'thinking' : 'text', text: pending.slice(0, idx) });
        }
        pending = pending.slice(idx + tag.length);
        inThink = !inThink;
        continue;
      }

      // 尾部若可能构成未闭合的标签前缀，暂留至下一个 chunk 再判定
      let keep = 0;
      const maxCheck = Math.min(pending.length, tag.length - 1);
      for (let k = maxCheck; k >= 1; k--) {
        if (lower.endsWith(tag.slice(0, k))) {
          keep = k;
          break;
        }
      }
      const emitLen = pending.length - keep;
      if (emitLen > 0) {
        out.push({ kind: inThink ? 'thinking' : 'text', text: pending.slice(0, emitLen) });
        pending = pending.slice(emitLen);
      }
      break;
    }

    return out;
  };

  const flush = (): ThinkSplitChunk[] => {
    if (!pending) {
      inThink = false;
      return [];
    }
    const text = pending;
    const kind = inThink ? 'thinking' : 'text';
    pending = '';
    inThink = false;
    return [{ kind, text }];
  };

  return { push, flush };
}
