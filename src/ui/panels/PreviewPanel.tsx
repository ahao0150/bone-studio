import { Icon } from '../icons';
import type { Player } from '../../core/player';

export function PreviewPanel({
  player, loop, onLoop, onTogglePlay, onToStart, onStep, onPrevKey, onNextKey, speed, onSpeed,
}: {
  player: Player | null;
  loop: boolean;
  onLoop: (value: boolean) => void;
  onTogglePlay: () => void;
  onToStart: () => void;
  onStep: (delta: number) => void;
  onPrevKey: () => void;
  onNextKey: () => void;
  speed: number;
  onSpeed: (value: number) => void;
}) {
  const duration = player?.duration ?? 0;
  const cached = Math.round(((player?.position ?? 0) / Math.max(1, duration)) * 100);
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px 4px' }}>
        <div className="transport">
          <button title="回到起点" disabled={!player} onClick={onToStart}><Icon name="toStart" size={12} /></button>
          <button title="上一帧" disabled={!player} onClick={() => onStep(-1)}><Icon name="prevKey" size={12} /></button>
          <button title="播放 / 暂停（空格）" disabled={!player} onClick={onTogglePlay}>
            <Icon name={player?.playing ? 'pause' : 'play'} size={12} />
          </button>
          <button title="下一帧" disabled={!player} onClick={() => onStep(1)}><Icon name="nextKey" size={12} /></button>
          <button title="上一个关键帧" disabled={!player} onClick={onPrevKey}><Icon name="key" size={12} /></button>
          <button title="下一个关键帧" disabled={!player} onClick={onNextKey}><Icon name="key" size={12} /></button>
        </div>
      </div>
      <div className="prop-row" style={{ gridTemplateColumns: '14px 1fr 96px 16px' }}>
        <span className="ico"><Icon name="clock" size={12} /></span>
        <span className="label">循环</span>
        <label className="checkbox" style={{ justifyContent: 'flex-end' }}>
          <input type="checkbox" checked={loop} onChange={(event) => onLoop(event.target.checked)} />
          {loop ? '开启' : '关闭'}
        </label>
        <span />
      </div>
      <div className="prop-row" style={{ gridTemplateColumns: '14px 1fr 96px 16px' }}>
        <span className="ico"><Icon name="dot" size={12} /></span>
        <span className="label">播放速度</span>
        <input
          type="number"
          step={0.1}
          min={0.1}
          max={4}
          value={speed}
          onChange={(event) => onSpeed(Number(event.target.value) || 1)}
        />
        <span />
      </div>
      <div className="cachebar"><i style={{ width: `${cached}%` }} /></div>
      <div className="hint" style={{ paddingTop: 4 }}>
        {player ? `${Math.round(player.position)} / ${duration} 帧已缓存` : '未载入工程'}
      </div>
    </>
  );
}
