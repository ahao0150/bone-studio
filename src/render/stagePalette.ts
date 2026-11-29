/**
 * 舞台叠加层的视觉常量（配色 / 骨片几何口径 / 手绘抖动）。
 *
 * 从 `pixiRenderer.ts` 提出来给「骨片叠加层」批处理模块共用：颜色与骨片造型口径只有一份，
 * 避免两条绘制路径的画面对不上。几何数字仍来自 `boneShape.generated.ts`（由脚本从源文件生成）。
 */
import { BONE_SHAPE } from './boneShape.generated';

/**
 * 舞台叠加层的手绘配色（与 UI 主题 `06-handdrawn-theme.css` 同源）：
 * 选中主橙、悬停浅橙、多选琥珀、父子链朱红、网格湖青 / 草绿 / 紫。
 * `ink` 是描边墨色：所有手绘描边先铺一层更宽的墨线再叠彩线，像彩笔压着墨稿上色。
 */
export const STAGE_HAND = {
  ink: 0x3b2312,
  select: 0xef6c1f,
  selectSoft: 0xff9440,
  multi: 0xf5a623,
  link: 0xe0492f,
  frame: 0xd99411,
  autoEdge: 0xb08355,
  meshEdge: 0x1d8ba0,
  meshOutline: 0x7fa63f,
  userEdge: 0xa06fc4,
  cream: 0xfff8ea,
  paper: 0xffe6c2,
  leaf: 0x6b9c3c,
} as const;

/** 骨片环半径（SVG 设计单位） */
export const BONE_RING_R = BONE_SHAPE.ring.r;
/** 设计轴（环心 → 锥尖）弧度，由生成脚本从源文件算出 */
export const BONE_AXIS = (BONE_SHAPE.axisDeg * Math.PI) / 180;
/** body 组 rotate 弧度 */
export const BONE_BODY_RAD = (BONE_SHAPE.body.deg * Math.PI) / 180;
/** 骨钉在屏幕上的目标半径（像素）：沿用改造前 7.2px 的骨钉口径 */
export const BONE_PIN_PX = 7.2;

/** 抖动偏移（世界单位）：坐标哈希，帧间稳定，不会闪。 */
export function handJitter(x: number, y: number, px: number, seed: number): number {
  return (
    Math.sin(x * 0.045 + y * 0.031 + seed * 2.7) * 0.6
    + Math.sin(y * 0.07 - x * 0.052 + seed) * 0.4
  ) * 0.7 * px;
}
