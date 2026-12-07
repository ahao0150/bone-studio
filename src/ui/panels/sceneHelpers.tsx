import { Icon } from '../icons';
import type { Player } from '../../core/player';
import type { KeyFrameRef } from '../../core/editing';
import type { BoneChannelKeys } from '../../core/boneChannels';

export interface BoneRow {
  name: string;
  depth: number;
  index: number;
  keys: KeyFrameRef[];
  parent: string;
  /** 时间轴子行（平移 / 旋转 / 缩放）各自的关键帧与补间类型 */
  channels?: BoneChannelKeys;
}

/**
 * Official 场景树 draws a distinct glyph per display-object kind, and its 属性面板 reports
 * the kind as the "类型" row (插槽 for the slot itself, 网格/图片 for its display object).
 */
/** 场景树图标色：骨骼浅色、图片橙、网格青、骨架/包围盒另色。 */
export function sceneKindClass(icon: string): string {
  if (icon === 'bone') return 'bone';
  if (icon === 'image') return 'image';
  if (icon === 'grid') return 'mesh';
  return 'box';
}

export function displayKindOf(player: Player | null, slotName: string, displayIndex: number): { label: string; icon: 'grid' | 'image' | 'mesh' } {
  const display = player?.skeleton.skinSlots.get(slotName)?.display?.[displayIndex];
  if (!display) return { label: '空', icon: 'image' };
  const type = display.type;
  if (type === 'mesh' || type === 2) return { label: '网格', icon: 'grid' };
  if (type === 'armature' || type === 1) return { label: '骨架', icon: 'mesh' };
  if (type === 'boundingBox' || type === 3) return { label: '包围盒', icon: 'mesh' };
  return { label: '图片', icon: 'image' };
}

/** 行首固定列宽，显隐和锁定按钮跟随对齐，缩进从它们右侧开始。 */
export const SCENE_FLAG_GUTTER = 30;

/** 眼睛控制显隐，锁控制能否选中。 */
export function SceneFlags({
  id, visible, selectable, onToggleVisible, onToggleSelectable,
}: {
  id: string;
  visible: boolean;
  selectable: boolean;
  onToggleVisible: () => void;
  onToggleSelectable: () => void;
}) {
  return (
    <span className="scene-flags">
      <button
        type="button"
        className={`scene-flag eye${visible ? ' on' : ''}`}
        data-scene-eye={id}
        aria-pressed={visible}
        title={visible ? '隐藏' : '显示'}
        onClick={(event) => { event.stopPropagation(); onToggleVisible(); }}
      >
        <Icon name="eye" size={11} />
      </button>
      <button
        type="button"
        className={`scene-flag pick${selectable ? ' on' : ''}`}
        data-scene-pick={id}
        aria-pressed={selectable}
        title={selectable ? '设为不可选' : '设为可选'}
        onClick={(event) => { event.stopPropagation(); onToggleSelectable(); }}
      >
        <Icon name={selectable ? 'unlock' : 'lock'} size={11} />
      </button>
    </span>
  );
}

/**
 * 第一层骨架行：图标一直露着（参考图），管下面每一行。
 * 单击 = 全选（全部显示 / 全部可选），Shift+单击 = 反选。
 */
export function ArmatureFlags({
  allVisible, allSelectable, onVisible, onSelectable,
}: {
  allVisible: boolean;
  allSelectable: boolean;
  onVisible: (mode: 'all' | 'invert') => void;
  onSelectable: (mode: 'all' | 'invert') => void;
}) {
  const run = (event: { stopPropagation: () => void; shiftKey: boolean }, fn: (mode: 'all' | 'invert') => void) => {
    event.stopPropagation();
    fn(event.shiftKey ? 'invert' : 'all');
  };
  return (
    <span className="scene-flags">
      <button
        type="button"
        className={`scene-flag master eye${allVisible ? ' on' : ''}`}
        data-armature-eye=""
        aria-pressed={allVisible}
        title="全部显示（Shift：显隐反选）"
        onClick={(event) => run(event, onVisible)}
      >
        <Icon name="eye" size={11} />
      </button>
      <button
        type="button"
        className={`scene-flag master pick${allSelectable ? ' on' : ''}`}
        data-armature-pick=""
        aria-pressed={allSelectable}
        title="全部可选（Shift：可选反选）"
        onClick={(event) => run(event, onSelectable)}
      >
        <Icon name={allSelectable ? 'unlock' : 'lock'} size={11} />
      </button>
    </span>
  );
}
