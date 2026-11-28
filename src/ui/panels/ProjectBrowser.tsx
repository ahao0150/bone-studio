import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../icons';
import type { Player } from '../../core/player';
import { displayChildrenVisible } from '../../core/sceneTreeFilter';
import { ArmatureFlags, displayKindOf, SCENE_FLAG_GUTTER, SceneFlags, sceneKindClass, type BoneRow } from './sceneHelpers';

export function ProjectBrowser({
  player, query, onQuery, selectedBone, onSelectBone, onToggleBoneSelection, selectedBones, rows, selectedSlot, onSelectSlot, selectedSlots, onToggleSlotSelection,
  hiddenSlots, onToggleSlot, hiddenBones, onToggleBoneVisible, lockedBones, lockedSlots, onToggleLockBone, onToggleLockSlot,
  onRenameBone, onRenameSlot,
  onHoverBone, onHoverSlot,
  onArmatureVisible, onArmatureSelectable,
  smartFilter, onToggleSmartFilter,
  revealBone, revealToken,
}: {
  player: Player | null;
  query: string;
  onQuery: (value: string) => void;
  selectedBone: string | null;
  onSelectBone: (name: string) => void;
  /** Ctrl / Shift 点骨骼行时的多选切换 */
  onToggleBoneSelection?: (name: string) => void;
  /** 骨骼多选集合：高亮，以及眼睛 / 指针的批量翻转由调用方按这个集合决定 */
  selectedBones?: Set<string>;
  rows: BoneRow[];
  selectedSlot: string | null;
  onSelectSlot: (name: string) => void;
  /** 插槽多选集合（Ctrl / Shift 点选插槽行时用） */
  selectedSlots?: Set<string>;
  onToggleSlotSelection?: (name: string) => void;
  hiddenSlots: Set<string>;
  onToggleSlot: (name: string) => void;
  /** 骨骼显隐（舞台不画、点不中；树上留着以便再显示） */
  hiddenBones: Set<string>;
  onToggleBoneVisible: (name: string) => void;
  /** 官方右键菜单的「锁定」：锁定的对象在树上点不中，骨骼在舞台上也不可选 */
  lockedBones: Set<string>;
  lockedSlots: Set<string>;
  onToggleLockBone: (name: string) => void;
  onToggleLockSlot: (name: string) => void;
  /** 双击骨骼行 / 插槽行：弹出「重新命名」输入窗（内核 renameBone / renameSlot） */
  onRenameBone?: (name: string) => void;
  onRenameSlot?: (name: string) => void;
  /**
   * 行 hover → 舞台高亮（官方 `StageNotification.ROLLOVER_BONE` / `ROLLOVER_SLOT`，
   * `_586/_588.as:275-307` 骨骼行 / `_555/_558.as:4124-4125` 插槽行）：移入传名字、移出传 null。
   * 骨骼行优先；插槽行与显示对象行都归到各自的插槽。
   */
  onHoverBone?: (name: string | null) => void;
  onHoverSlot?: (name: string | null) => void;
  /** 骨架行：全选（全部打开）或反选（逐个取反）显隐 / 可选 */
  onArmatureVisible: (mode: 'all' | 'invert') => void;
  onArmatureSelectable: (mode: 'all' | 'invert') => void;
  /**
   * 官方「智能过滤」（`ScenePanel.intelligentFilterButton`）：状态在 App（按钮在标题栏），
   * 这里只读它决定要不要列出槽位的显示对象子行。
   */
  smartFilter: boolean;
  onToggleSmartFilter: () => void;
  /**
   * 「定位到某根骨骼」：展开它的祖先链、滚进可视区（官方「点击 IK 目标 = 切换选择集」的落地）。
   * `revealToken` 让**重复点同一个目标**也能再滚一次（值相同不会触发 effect）。
   */
  revealBone?: string | null;
  revealToken?: number;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  /** 官方 `MenuItem-expandAll` / `MenuItem-collapseAll`：树区域右键菜单（`_710/_713.as:94-96`） */
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  // 「定位到骨骼」：先把祖先链从折叠集合里摘掉，再滚进可视区。
  // 行可能因为折叠要等一帧才挂上 DOM，所以用 rAF 小步重试（固定 sleep 会假红）。
  useEffect(() => {
    if (!revealBone) return;
    const bones = rowsRef.current;
    const byName = new Map(bones.map((row) => [row.name, row]));
    if (!byName.has(revealBone)) return;   // 被搜索过滤掉了：不折腾
    const ancestors: string[] = [];
    const guard = new Set<string>();
    let cursor = byName.get(revealBone)?.parent ?? '';
    while (cursor && !guard.has(cursor)) {
      guard.add(cursor);
      ancestors.push(cursor);
      cursor = byName.get(cursor)?.parent ?? '';
    }
    setCollapsed((prev) => {
      if (!ancestors.some((name) => prev.has(name))) return prev;
      const next = new Set(prev);
      for (const name of ancestors) next.delete(name);
      return next;
    });
    let tries = 0;
    let raf = requestAnimationFrame(function step() {
      const el = document.querySelector(`[data-bone-row="${CSS.escape(revealBone)}"]`);
      if (el) { el.scrollIntoView({ block: 'nearest' }); return; }
      if (tries++ < 8) raf = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(raf);
  }, [revealBone, revealToken]);
  const needle = query.trim().toLowerCase();
  const filtered = needle ? rows.filter((row) => row.name.toLowerCase().includes(needle)) : rows;
  const slots = (player?.skeleton.slots ?? []).filter((slot) => !needle || slot.name.toLowerCase().includes(needle));

  const seed = <T,>(map: Map<string, T[]>, key: string, value: T) => {
    const list = map.get(key);
    if (list) list.push(value); else map.set(key, [value]);
  };
  // The official 场景树 nests each slot under the bone it hangs from, so build two trees:
  // child bones by `parent`, and slots by their挂点骨骼 (skip-list style, as before).
  const known = new Set(filtered.map((row) => row.name));
  const childBones = new Map<string, BoneRow[]>();
  const roots: BoneRow[] = [];
  for (const row of filtered) {
    if (row.parent && known.has(row.parent)) seed(childBones, row.parent, row);
    else roots.push(row);
  }
  const childSlots = new Map<string, typeof slots>();
  for (const slot of slots) seed(childSlots, player?.skeleton.bones[slot.parentBone]?.name ?? '', slot);

  /**
   * 行 hover → 舞台高亮（官方 `ROLLOVER_BONE` / `ROLLOVER_SLOT`）。
   * 用容器上的 mouseover 冒泡、而不是逐行绑 `onMouseEnter`：折叠 / 搜索过滤会把行从 DOM 摘掉，
   * 那一刻不会触发 `mouseleave`，逐行绑定会留下残影；容器级监听 + 容器 `mouseleave` 收口更稳。
   */
  const hoverFromPoint = (target: EventTarget | null) => {
    const el = (target as HTMLElement | null)?.closest?.('[data-bone-row],[data-slot-row],[data-display-row]') as HTMLElement | null;
    if (!el) { onHoverBone?.(null); onHoverSlot?.(null); return; }
    const bone = el.getAttribute('data-bone-row');
    if (bone) { onHoverBone?.(bone); onHoverSlot?.(null); return; }
    // 显示对象行写成 `slot#index`：归到同名插槽（官方插槽行派发的就是插槽 vo）
    const slot = el.getAttribute('data-slot-row') ?? el.getAttribute('data-display-row');
    if (slot) { onHoverSlot?.(slot.split('#')[0]); onHoverBone?.(null); }
  };

  const toggle = (name: string) => {
    // 折叠 / 展开会把行子树从 DOM 摘掉，mouseleave 不会触发 —— 顺手清掉外部悬停，免得舞台残留高亮
    onHoverBone?.(null);
    onHoverSlot?.(null);
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name); else next.add(name);
      return next;
    });
  };

  const out: ReactNode[] = [];
  const emitBone = (row: BoneRow, depth: number) => {
    const kids = childBones.get(row.name) ?? [];
    const owned = childSlots.get(row.name) ?? [];
    const hasChildren = kids.length > 0 || owned.length > 0;
    const isCollapsed = collapsed.has(row.name);
    const boneHidden = hiddenBones.has(row.name);
    const boneSelected = selectedBones?.has(row.name) || selectedBone === row.name;
    out.push(
      <div
        key={`b-${row.index}`}
        className={`scene-row${boneSelected ? ' selected' : ''}${boneHidden ? ' concealed' : ''}`}
        data-bone-row={row.name}
        style={{ paddingLeft: SCENE_FLAG_GUTTER + 4 + (depth + 1) * 14 }}
        onClick={(event) => {
          if (lockedBones.has(row.name)) return;
          if (event.shiftKey || event.ctrlKey) onToggleBoneSelection?.(row.name);
          else onSelectBone(row.name);
        }}
        onDoubleClick={(event) => {
          // 眼睛 / 指针 / 折叠箭头是 button，双击它们不该弹重命名窗
          if (lockedBones.has(row.name) || (event.target as HTMLElement).closest('button')) return;
          event.stopPropagation();
          onRenameBone?.(row.name);
        }}
        title={row.parent ? `骨骼 · 父级：${row.parent}` : '骨骼 · 根骨骼'}
      >
        <SceneFlags
          id={`bone:${row.name}`}
          visible={!boneHidden}
          selectable={!lockedBones.has(row.name)}
          onToggleVisible={() => onToggleBoneVisible(row.name)}
          onToggleSelectable={() => onToggleLockBone(row.name)}
        />
        {hasChildren ? (
          <button
            className="tree-toggle"
            title={isCollapsed ? `展开 ${row.name}` : `折叠 ${row.name}`}
            onClick={(event) => { event.stopPropagation(); toggle(row.name); }}
          >
            <Icon name={isCollapsed ? 'chevronRight' : 'chevronDown'} size={11} />
          </button>
        ) : <span className="tree-toggle" />}
        <span className="scene-kind bone" title="骨骼"><Icon name="bone" size={12} /></span>
        <span className="tree-name"><span>{row.name}</span></span>
      </div>,
    );
    if (isCollapsed) return;
    for (const kid of kids) emitBone(kid, depth + 1);
    for (const slot of owned) {
      const displays = player?.skeleton.skinSlots.get(slot.name)?.display ?? [];
      const kind = displayKindOf(player, slot.name, slot.displayIndex ?? 0);
      const showDisplays = displayChildrenVisible(displays.length, smartFilter);
      const slotKey = `slot:${slot.name}`;
      const slotCollapsed = collapsed.has(slotKey);
      const slotHidden = hiddenSlots.has(slot.name);
      const slotLocked = lockedSlots.has(slot.name);
      out.push(
        <div
          key={`s-${slot.name}`}
          className={`scene-row${(selectedSlots?.has(slot.name) || selectedSlot === slot.name) ? ' selected' : ''}${slotHidden ? ' concealed' : ''}`}
          data-slot-row={slot.name}
          data-slot-displays={displays.length}
          style={{ paddingLeft: SCENE_FLAG_GUTTER + 4 + (depth + 2) * 14 }}
          onClick={(event) => {
            if (slotLocked) return;
            if (event.shiftKey || event.ctrlKey) onToggleSlotSelection?.(slot.name);
            else onSelectSlot(slot.name);
          }}
          onDoubleClick={(event) => {
            if (slotLocked || (event.target as HTMLElement).closest('button')) return;
            event.stopPropagation();
            onRenameSlot?.(slot.name);
          }}
          title={`${kind.label} · 挂点骨骼：${player?.skeleton.bones[slot.parentBone]?.name ?? '-'}`}
        >
          <SceneFlags
            id={`slot:${slot.name}`}
            visible={!slotHidden}
            selectable={!slotLocked}
            onToggleVisible={() => onToggleSlot(slot.name)}
            onToggleSelectable={() => onToggleLockSlot(slot.name)}
          />
          {showDisplays ? (
            <button
              className="tree-toggle"
              data-slot-expand={slot.name}
              title={slotCollapsed ? `展开 ${slot.name} 的显示对象` : `折叠 ${slot.name} 的显示对象`}
              onClick={(event) => { event.stopPropagation(); toggle(slotKey); }}
            >
              <Icon name={slotCollapsed ? 'chevronRight' : 'chevronDown'} size={11} />
            </button>
          ) : <span className="tree-toggle" />}
          <span className={`scene-kind ${sceneKindClass(kind.icon)}`} title={kind.label}><Icon name={kind.icon} size={12} /></span>
          <span className="tree-name"><span>{slot.name}</span></span>
        </div>,
      );
      if (!showDisplays || slotCollapsed) continue;
      displays.forEach((display, index) => {
        const displayKind = displayKindOf(player, slot.name, index);
        const active = index === (slot.displayIndex ?? 0);
        out.push(
          <div
            key={`d-${slot.name}-${index}`}
            className={`scene-row${selectedSlot === slot.name && active ? ' selected' : ''}${slotHidden ? ' concealed' : ''}`}
            data-display-row={`${slot.name}#${index}`}
            style={{ paddingLeft: SCENE_FLAG_GUTTER + 4 + (depth + 3) * 14 }}
            onClick={() => { if (!slotLocked) onSelectSlot(slot.name); }}
            title={`${displayKind.label}${active ? ' · 使用中' : ''}`}
          >
            <SceneFlags
              id={`slot:${slot.name}`}
              visible={!slotHidden}
              selectable={!slotLocked}
              onToggleVisible={() => onToggleSlot(slot.name)}
              onToggleSelectable={() => onToggleLockSlot(slot.name)}
            />
            <span className="tree-toggle" />
            <span className={`scene-kind ${sceneKindClass(displayKind.icon)}`} title={displayKind.label}><Icon name={displayKind.icon} size={12} /></span>
            <span className="tree-name"><span>{display.name ?? display.path ?? `显示对象 ${index}`}</span></span>
          </div>,
        );
      });
    }
  };
  for (const row of roots) emitBone(row, 0);

  return (
    <>
      <div className="searchbox">
        <Icon name="search" size={12} />
        <input
          value={query}
          placeholder="搜索工程…"
          onChange={(event) => onQuery(event.target.value)}
        />
        {query && <button className="head-btn" onClick={() => onQuery('')} title="清空"><Icon name="x" size={11} /></button>}
      </div>
      <div
        className="scene-tree"
        data-scene-tree=""
        onMouseOver={(event) => hoverFromPoint(event.target)}
        onMouseLeave={() => { onHoverBone?.(null); onHoverSlot?.(null); }}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenuAt({ x: event.clientX, y: event.clientY });
        }}
      >
        {menuAt && (
          <>
            <div className="stage-menu-backdrop" onClick={() => setMenuAt(null)} onContextMenu={(event) => { event.preventDefault(); setMenuAt(null); }} />
            <div className="stage-menu" data-scene-menu="" style={{ left: menuAt.x, top: menuAt.y }}>
              {/* 官方菜单项 `MenuItem-expandAll` / `MenuItem-collapseAll` */}
              <button data-scene-menu-item="expandAll" onClick={() => { setMenuAt(null); setCollapsed(new Set()); }}>展开全部</button>
              <button
                data-scene-menu-item="collapseAll"
                onClick={() => {
                  setMenuAt(null);
                  setCollapsed(new Set([
                    '__armature',
                    ...rows.map((row) => row.name),
                    ...(slots ?? []).map((slot) => `slot:${slot.name}`),
                  ]));
                }}
              >折叠全部</button>
            </div>
          </>
        )}
        {player && (
          <div
            className="scene-row"
            data-armature-row={player.skeleton.armature.name}
            style={{ paddingLeft: SCENE_FLAG_GUTTER + 4 }}
            title="骨架"
          >
            <ArmatureFlags
              allVisible={hiddenBones.size === 0 && hiddenSlots.size === 0}
              allSelectable={lockedBones.size === 0 && lockedSlots.size === 0}
              onVisible={onArmatureVisible}
              onSelectable={onArmatureSelectable}
            />
            <button
              className="tree-toggle"
              title={collapsed.has('__armature') ? '展开骨架' : '折叠骨架'}
              onClick={() => toggle('__armature')}
            >
              <Icon name={collapsed.has('__armature') ? 'chevronRight' : 'chevronDown'} size={11} />
            </button>
            <span className="scene-kind armature" title="骨架"><Icon name="layers" size={12} /></span>
            <span className="tree-name"><span>{player.skeleton.armature.name || 'armature'}</span></span>
          </div>
        )}
        {collapsed.has('__armature') ? null : out}
        {filtered.length === 0 && slots.length === 0 && (
          <div className="hint">{player ? '没有匹配的条目' : '打开工程或载入示例后显示工程结构'}</div>
        )}
      </div>
    </>
  );
}
