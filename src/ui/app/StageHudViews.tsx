/**
 * 舞台 HUD 的显示组件：各自订阅 `stageHud`，播放时只有这几行文字重渲染。
 */
import { useStageHud } from './stageHud';

/** 状态栏：「绘制对象 / 渲染耗时 / FPS」 */
export function StageStatsMetrics() {
  const hud = useStageHud();
  return (
    <>
      <span className="metric">{hud.items} 对象</span>
      <span className="metric">{hud.ms.toFixed(1)} ms</span>
      <span className="metric">{hud.fps.toFixed(0)} fps</span>
    </>
  );
}

/** 舞台底栏：「播放头 / 渲染耗时 / 绘制对象」 */
export function StagePlayheadMetrics({ frameRate }: { frameRate: number }) {
  const hud = useStageHud();
  const fps = Math.max(1, frameRate);
  return (
    <>
      <span className="metric">{hud.position.toFixed(1)}f / {(hud.position / fps).toFixed(2)}s</span>
      <span className="metric">渲染 {hud.ms.toFixed(1)} ms</span>
      <span className="metric">{hud.items} 对象</span>
    </>
  );
}

/** 状态栏右侧：「当前帧 / 总帧」 */
export function StageFrameCounter({ duration }: { duration: number }) {
  const hud = useStageHud();
  return <span className="metric">{Math.round(hud.position)} / {duration} 帧</span>;
}
