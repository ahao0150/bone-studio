/**
 * 舞台 HUD 的显示组件：各自订阅 `stageHud`，播放时只有这几行文字重渲染。
 */
import { useStageHud } from './stageHud';

export function StageSelectionStatus({ tool, hint, name, count, pose }: {
  tool: string;
  hint: string;
  name: string | null;
  count: number;
  pose: { x: number; y: number } | null;
}) {
  return (
    <div className="stage-status" data-stage-status="">
      <span className="stage-current-tool" title={hint}>{tool}</span>
      {name && (
        <span className="stage-selection" data-stage-selection="" title={name}>
          {count > 1 ? `已选 ${count} 个 · ` : ''}{name}
          {pose && ` · X ${pose.x.toFixed(1)} · Y ${pose.y.toFixed(1)}`}
        </span>
      )}
    </div>
  );
}

/** 舞台渲染性能与时间轴使用各自的帧率。 */
export function StageStatsMetrics() {
  const hud = useStageHud();
  return (
    <span className="metric stage-render-metric" data-stage-render-metric=""
      title={`绘制 ${hud.items} 个对象 · 每帧 ${hud.ms.toFixed(1)} ms`}>
      {hud.fps > 0 ? `渲染 ${hud.fps.toFixed(0)} fps` : '按需渲染'}
    </span>
  );
}
