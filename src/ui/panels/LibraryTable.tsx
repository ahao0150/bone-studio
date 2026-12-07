import { useEffect, useMemo, useState } from 'react';
import type { Player } from '../../core/player';
import { filterRegions, slotDisplayUsage } from '../../core/library';

export function LibraryTable({ player, onImport, highlight }: { player: Player | null; onImport?: () => void; highlight?: string | null }) {
  const [query, setQuery] = useState('');
  /** 素材库的「刷新」：重新统计切片与引用次数（revision 参与 useMemo 依赖） */
  const [revision, setRevision] = useState(0);
  const atlas = player?.atlas;
  const usage = useMemo(
    () => slotDisplayUsage(player?.skeleton.currentSkin()?.slot ?? []),
    [player, revision],
  );
  if (!atlas) return <div className="hint">载入 <code>*_tex.json</code> 后显示图集切片。</div>;
  const regions = filterRegions(atlas.regions, query);
  const citedCount = atlas.regions.filter((region) => usage.has(region.name)).length;
  // 「在资源库中显示」：滚到被点名的那个切片
  useEffect(() => {
    if (!highlight) return;
    const el = document.querySelector(`[data-library-row="${CSS.escape(highlight)}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [highlight, revision]);

  return (
    <div className="table" data-library-revision={revision}>
      <div className="library-bar">
        <input
          data-library-search=""
          value={query}
          placeholder="搜索切片…"
          onChange={(event) => setQuery(event.target.value)}
        />
        <span className="muted" data-library-count={`${regions.length}/${atlas.regions.length}`}>{regions.length} / {atlas.regions.length}</span>
        <span style={{ flex: 1 }} />
        <button className="chip" data-library-import="" disabled={!onImport} title="把 PNG 并进当前图集" onClick={() => onImport?.()}>导入到库</button>
        <button className="chip" data-library-refresh="" title="重新统计切片与引用次数" onClick={() => setRevision((value) => value + 1)}>刷新</button>
      </div>
      <div className="table-head" style={{ gridTemplateColumns: '1fr 70px 44px 44px 44px' }}>
        <span>切片</span>
        <span>尺寸</span>
        <span>X</span>
        <span>Y</span>
        <span>引用</span>
      </div>
      {regions.map((region) => (
        <div key={region.name} className={`table-row${region.name === highlight ? ' library-highlight' : ''}`} data-library-row={region.name} data-library-highlight={region.name === highlight ? '1' : undefined} style={{ gridTemplateColumns: '1fr 70px 44px 44px 44px' }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{region.name}</span>
          <span className="muted">{region.width}×{region.height}</span>
          <span className="num">{region.x}</span>
          <span className="num">{region.y}</span>
          <span className="num" data-library-usage={usage.get(region.name) ?? 0}>{usage.get(region.name) ?? 0}</span>
        </div>
      ))}
      {regions.length === 0 && <div className="hint">没有匹配「{query}」的切片。</div>}
      <div className="note">
        图集：<code>{atlas.imagePath}</code> · {atlas.regions.length} 个切片 · 被引用 {citedCount} 个
      </div>
    </div>
  );
}
