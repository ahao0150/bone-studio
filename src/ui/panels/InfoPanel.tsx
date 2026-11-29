import type { Player } from '../../core/player';
import { useStageHud } from '../app/stageHud';

export function InfoPanel({
  player, currentAnimation, atlasRegions, decode,
}: {
  player: Player | null;
  currentAnimation: string;
  atlasRegions: number;
  /** `*_ske.dbbin` reader report: recovered surface grids + families still pending */
  decode?: { surfaces: number; pending: string[] } | null;
}) {
  const hud = useStageHud();
  const armature = player?.skeleton.armature;
  const surfaces = player?.skeleton.surfaceInfo() ?? [];
  const rows: Array<[string, string]> = [
    ['骨架', armature?.name ?? '-'],
    ['骨骼 / 槽位', player ? `${player.skeleton.bones.length} / ${player.skeleton.slots.length}` : '-'],
    ['动画', currentAnimation || '-'],
    ['时长（帧）', player ? String(player.duration) : '-'],
    ['帧率', player ? String(player.frameRate) : '-'],
    ['IK 约束', player ? String(player.skeleton.ik?.length ?? 0) : '-'],
    ['图集切片', atlasRegions ? String(atlasRegions) : '-'],
    ['绘制对象', String(hud.items)],
    ['渲染耗时', `${hud.ms.toFixed(1)} ms`],
    ['视口 FPS', hud.fps.toFixed(0)],
  ];
  if (surfaces.length > 0) {
    const worst = surfaces.reduce((max, entry) => Math.max(max, entry.deformMax), 0);
    rows.push(['曲面形变', `${surfaces.length} 个 · 最大位移 ${worst.toFixed(1)}`]);
  }
  if (decode) {
    rows.push(['二进制解析', decode.surfaces > 0 ? `Surface 网格 ×${decode.surfaces}` : '全部支持']);
    if (decode.pending.length > 0) rows.push(['待解码族', decode.pending.join('、')]);
  }
  return (
    <>
      <div className="stat-list">
        {rows.map(([label, value]) => (
          <div className="stat-row" key={label}><span>{label}</span><span>{value}</span></div>
        ))}
      </div>
      <div className="note">
        独立实现，不使用第三方运行时代码。兼容 <code>*_ske.json</code> + <code>*_tex.json</code> +
        Spine <code>.atlas</code>；带权重网格在 CPU 侧做线性混合蒙皮（LBS）。
      </div>
    </>
  );
}
