/**
 * 自研 Spine 运行时的对象级缓存（按 SpineSource 复用解析结果）。
 */
import type { SpineRuntime } from '../spineRuntimeTypes';

const cache = new WeakMap<object, SpineRuntime>();

export function registerSpineRuntime(source: object, runtime: SpineRuntime): void {
  cache.set(source, runtime);
}

export function getCachedSpineRuntime(source: object): SpineRuntime | undefined {
  return cache.get(source);
}
