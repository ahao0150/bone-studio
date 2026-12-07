import { findMesh, isMeshDisplay } from '../../core/meshEdit';
import type { Player } from '../../core/player';
import { READONLY_TOOLS } from '../../core/readonlyGuard';
import { STRUCTURE_MESH_TOOLS, TOOLS, type ToolId, type ToolLock } from '../chrome';

export interface ToolAvailabilityContext {
  editMode: 'armature' | 'animation';
  playing: boolean;
  readonlyMode: boolean;
  hasMesh: boolean;
  meshEditMode: boolean;
}

const ARMATURE_ONLY_REASON = '骨架装配模式下才能使用（Ctrl+Tab 切换）';
const NO_MESH_REASON = '当前骨架没有网格（先在骨架装配模式将图片转为网格）';

/** 判断当前骨架是否存在至少一个可用网格显示对象（含重绘轮廓过程中临时清空顶点的网格）。 */
export function armatureHasMesh(player: Player | null): boolean {
  if (!player) return false;
  return player.skeleton.slots.some((slot) => {
    if (findMesh(player.skeleton.armature, slot.name)) return true;
    const display = player.skeleton.skinSlots.get(slot.name)?.display?.[slot.displayIndex ?? 0];
    return isMeshDisplay(display);
  });
}

/**
 * 为网格编辑 / 权重工具挑选最合理的默认网格槽位：
 * 1) 若当前选中槽位已是网格，沿用它；
 * 2) 否则优先选当前选中骨骼名下的网格槽位；
 * 3) `preferWeighted` 时优先选已绑定权重的网格；
 * 4) 兜底返回第一个网格槽位。
 */
export function findDefaultMeshSlot(
  player: Player | null,
  selectedSlot: string | null,
  selectedBone: string | null,
  preferWeighted = false,
): string | null {
  if (!player) return null;
  const armature = player.skeleton.armature;
  if (selectedSlot && findMesh(armature, selectedSlot)) return selectedSlot;

  const meshSlots = player.skeleton.slots.filter((slot) => !!findMesh(armature, slot.name));
  if (meshSlots.length === 0) return null;

  if (selectedBone) {
    const underBone = meshSlots.find((slot) => player.skeleton.bones[slot.parentBone]?.name === selectedBone);
    if (underBone) return underBone.name;
  }

  if (preferWeighted) {
    const weighted = meshSlots.find((slot) => (findMesh(armature, slot.name)?.weights?.length ?? 0) > 0);
    if (weighted) return weighted.name;
  }

  return meshSlots[0].name;
}

/** 唯一工具可用性判定源：同时驱动左侧 ToolRail、快捷键与模式切换回退。 */
export function toolLockReason(id: ToolId, ctx: ToolAvailabilityContext): string | undefined {
  if (ctx.readonlyMode && !(READONLY_TOOLS as readonly string[]).includes(id)) return '只读观看模式';
  if (ctx.playing && id !== 'pan') return '播放中已禁用';
  if (id === 'bone' && ctx.editMode !== 'armature') return ARMATURE_ONLY_REASON;
  if (STRUCTURE_MESH_TOOLS.includes(id)) {
    if (ctx.editMode !== 'armature') return ARMATURE_ONLY_REASON;
    if (!ctx.hasMesh) return NO_MESH_REASON;
  }
  if ((id === 'mesh' || id === 'weight') && !ctx.hasMesh) return NO_MESH_REASON;
  return undefined;
}

/** 按判定原因聚合 ToolRail 的锁定列表（保留规则优先级顺序）。 */
export function buildToolLocks(ctx: ToolAvailabilityContext): ToolLock[] {
  const byReason = new Map<string, ToolId[]>();
  for (const entry of TOOLS) {
    const reason = toolLockReason(entry.id, ctx);
    if (!reason) continue;
    let group = byReason.get(reason);
    if (!group) {
      group = [];
      byReason.set(reason, group);
    }
    group.push(entry.id);
  }
  return Array.from(byReason, ([reason, ids]) => ({ reason, ids }));
}

/**
 * 切换模式或上下文变化时若当前工具不可用，自动回退到 `'select'`。
 * 忽略瞬时 `playing` 状态，避免按空格播放/暂停时把用户当前选中的工具重置掉。
 */
export function resolveFallbackTool(current: ToolId, ctx: ToolAvailabilityContext): ToolId {
  return toolLockReason(current, { ...ctx, playing: false }) ? 'select' : current;
}
