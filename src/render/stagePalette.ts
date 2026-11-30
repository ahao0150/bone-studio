/**
 * 舞台叠加层的视觉常量（配色 / 骨片几何口径 / 手绘抖动）。
 *
 * 从 `pixiRenderer.ts` 提出来给「骨片叠加层」批处理模块共用：颜色与骨片造型口径只有一份，
 * 避免两条绘制路径的画面对不上。几何数字仍来自 `boneShape.generated.ts`（由脚本从源文件生成）。
 */
import { BONE_SHAPE } from './boneShape.generated';

/**
 * 舞台叠加层配色（与 UI 主题 token 同源：`01-tokens-base.css` 的 accent / ok / warn / rec）：
 * 选中主蓝、悬停浅蓝、多选琥珀、父子链红、网格青 / 绿 / 紫。
 * `ink` 是描边墨色：所有描边先铺一层更宽的墨线再叠彩线，保证浅底深底都读得清。
 */
export const STAGE_HAND = {
  ink: 0x1b2029,
  select: 0x3b82f6,
  selectSoft: 0x60a5fa,
  multi: 0xf59e0b,
  link: 0xef4444,
  frame: 0xf59e0b,
  autoEdge: 0x8b93a1,
  meshEdge: 0x22d3ee,
  meshOutline: 0x4ade80,
  userEdge: 0xc084fc,
  cream: 0xffffff,
  paper: 0xe9edf4,
  leaf: 0x22c55e,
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
