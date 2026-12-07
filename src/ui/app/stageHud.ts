/**
 * 舞台 HUD 数据（帧率 / 渲染耗时 / 绘制对象数 / 播放头位置）的外部订阅源。
 *
 * 为什么不放 React state：这些数字每帧都变。挂在 App 上就意味着 `setState` → 整棵界面树
 * （场景树、时间轴、检查器）跟着重渲染 —— 320 骨骼工程实测每帧 196ms，其中 80% 花在这里。
 * 改成「StageView 发布 → 只有显示这几个数字的小组件订阅」，播放时 App 一次都不用重渲染。
 */
import { useSyncExternalStore } from 'react';

export interface StageHud {
  /** 本帧绘制的对象数 */
  items: number;
  /** 视口 FPS（指数平滑） */
  fps: number;
  /** 每帧渲染耗时（ms） */
  ms: number;
  /** 播放头所在帧 */
  position: number;
}

const EMPTY: StageHud = { items: 0, fps: 0, ms: 0, position: 0 };

let current: StageHud = EMPTY;
let revision = 0;
const listeners = new Set<() => void>();

/** 发布一帧的 HUD 数据（StageView 的 rAF 循环里节流调用） */
export function publishStageHud(next: StageHud): void {
  current = next;
  revision += 1;
  for (const listener of listeners) listener();
}

export function readStageHud(): StageHud {
  return current;
}

function readRevision(): number {
  return revision;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 订阅 HUD 的组件：只有它自己会随 HUD 重渲染 */
export function useStageHud(): StageHud {
  useSyncExternalStore(subscribe, readRevision, readRevision);
  return current;
}
