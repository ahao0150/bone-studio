/**
 * 骨骼叠加层（骨片 + 骨钉 + 父子连线 + 框选）的批量绘制。
 *
 * 为什么要批处理：`Graphics` 的每一次 `fill()` / `stroke()` 都会生成一条独立的绘制指令，
 * Pixi v8 每帧要对这些指令重算路径与三角化。逐骨骼调用一次（环 2 次描边 + 3 个造型的
 * 填/描）在 300+ 骨骼时是上千条指令/帧，实测是 320 骨骼工程掉帧的主因之一。
 * 这里把同一「层 + 样式」的路径累积进一个指令流，最后一次性 fill / stroke：
 * 视觉结果不变（同层同色的亚路径本来就可以合并成一次绘制），指令数从 ~1000 降到 ~20。
 *
 * 另外两条与画面无关的省法：
 * 1) **视口剔除**：完全在画布外的骨片不参与构建（放大编辑时 300 根骨骼里通常只有十几根可见）。
 * 2) **LOD**：骨片在屏幕上短于 `LOD_SCREEN_LENGTH` 时退化成一个点 + 一根方向线 ——
 *    那个尺寸下 SVG 骨片的环/肩/锥面本来就看不清；选中与悬停的骨片永远保持细节。
 */
import type { Graphics } from 'pixi.js';
import { BONE_SHAPE, type BoneShapeCommand, type BoneShapePath } from './boneShape.generated';
import {
  BONE_AXIS, BONE_BODY_RAD, BONE_PIN_PX, BONE_RING_R, STAGE_HAND, handJitter,
} from './stagePalette';
import type { BoneSegment } from './pixiRenderer';

/** 骨片在屏幕上的长度短于此值（px）时退化成「点 + 方向线」 */
const LOD_SCREEN_LENGTH = 26;

/**
 * 可见骨片数量超过它时，除选中 / 悬停外一律用「点 + 方向线」。
 * 337 骨骼的真实工程里整屏都是可读尺寸的骨片，逐根重建 SVG 环/肩/锥面的三角化
 * 会吃掉 30% 主线程（实测 `buildLine` + `round`）；这个规模下逐根细描本身也没有信息量。
 */
const DETAIL_BUDGET = 120;

/** 指令流操作码：0=M 1=L 2=Q 3=Z 4=circle */
const OP_M = 0;
const OP_L = 1;
const OP_Q = 2;
const OP_Z = 3;
const OP_CIRCLE = 4;

interface Bucket {
  cmds: number[];
  fillColor?: number;
  fillAlpha?: number;
  strokeColor?: number;
  strokeWidth?: number;
  strokeAlpha?: number;
}

/** 同层同样式的路径累积器：flush 时每条桶只出一次 fill / stroke */
class Buckets {
  private map = new Map<string, Bucket>();
  private order: string[] = [];

  bucket(key: string, style: Omit<Bucket, 'cmds'>): Bucket {
    let entry = this.map.get(key);
    if (!entry) {
      entry = { cmds: [], ...style };
      this.map.set(key, entry);
      this.order.push(key);
    }
    return entry;
  }

  flush(g: Graphics): void {
    for (const key of this.order) {
      const entry = this.map.get(key);
      if (!entry || entry.cmds.length === 0) continue;
      if (entry.fillColor !== undefined) {
        trace(g, entry.cmds);
        g.fill({ color: entry.fillColor, alpha: entry.fillAlpha ?? 1 });
      }
      if (entry.strokeColor !== undefined) {
        trace(g, entry.cmds);
        g.stroke({
          width: entry.strokeWidth ?? 1,
          color: entry.strokeColor,
          alpha: entry.strokeAlpha ?? 1,
          cap: 'round',
          join: 'round',
        });
      }
    }
    this.map.clear();
    this.order.length = 0;
  }
}

/** 只构建路径，不 fill / stroke（一个桶里的所有亚路径会合成一次绘制） */
function trace(g: Graphics, cmds: number[]): void {
  for (let i = 0; i < cmds.length;) {
    const op = cmds[i++];
    if (op === OP_M) {
      g.moveTo(cmds[i++], cmds[i++]);
    } else if (op === OP_L) {
      g.lineTo(cmds[i++], cmds[i++]);
    } else if (op === OP_Q) {
      const cx = cmds[i++];
      const cy = cmds[i++];
      g.quadraticCurveTo(cx, cy, cmds[i++], cmds[i++]);
    } else if (op === OP_CIRCLE) {
      g.circle(cmds[i++], cmds[i++], cmds[i++]);
    } else {
      g.closePath();
    }
  }
}

interface BoneStyle {
  fill: number;
  fillAlpha: number;
  dark: number;
  light: number;
  lightAlpha: number;
}

function styleOf(bone: BoneSegment): BoneStyle {
  const bright = !!bone.hovered || bone.selected;
  return {
    fill: bone.accent === 'red' ? 0xef4444 : bright ? STAGE_HAND.cream : STAGE_HAND.paper,
    fillAlpha: bone.accent === 'red' || bright ? 1 : 0.85,
    dark: bone.accent === 'cyan' ? 0x22d3ee : bone.selected ? 0x1d4ed8 : STAGE_HAND.ink,
    light: bright ? STAGE_HAND.cream : 0xf2f5f9,
    lightAlpha: bright ? 1 : 0.9,
  };
}

/** 把 SVG 命令数组写进指令流（xf：SVG 根坐标 → 世界坐标） */
function pushPath(cmds: number[], path: BoneShapePath, xf: (x: number, y: number) => [number, number]): void {
  for (const c of path.commands as BoneShapeCommand[]) {
    if (c[0] === 'M') {
      const p = xf(c[1], c[2]);
      cmds.push(OP_M, p[0], p[1]);
    } else if (c[0] === 'L') {
      const p = xf(c[1], c[2]);
      cmds.push(OP_L, p[0], p[1]);
    } else if (c[0] === 'Q') {
      const q = xf(c[1], c[2]);
      const p = xf(c[3], c[4]);
      cmds.push(OP_Q, q[0], q[1], p[0], p[1]);
    } else {
      cmds.push(OP_Z);
    }
  }
}

/** 画一段 SVG 造型：源文件里的 `#aeaeae` 换成状态色（fill/浅描边），`#383838` 换成深描边色。 */
function pushShapePaths(
  buckets: Buckets,
  key: string,
  paths: readonly BoneShapePath[],
  xf: (x: number, y: number) => [number, number],
  s: number,
  style: BoneStyle,
): void {
  paths.forEach((path, index) => {
    if (!path.fill && !path.stroke) return;
    const fillColor = path.fill ? (path.fill === '#aeaeae' ? style.fill : hexToNum(path.fill)) : undefined;
    const strokeColor = path.stroke ? (path.stroke === '#aeaeae' ? style.light : style.dark) : undefined;
    const bucket = buckets.bucket(`${key}:${index}`, {
      fillColor,
      fillAlpha: path.fill ? style.fillAlpha : undefined,
      strokeColor,
      strokeWidth: strokeColor !== undefined ? (path.strokeWidth ?? 2.5) * s : undefined,
      strokeAlpha: path.stroke ? (path.stroke === '#aeaeae' ? style.lightAlpha : 0.9) : undefined,
    });
    pushPath(bucket.cmds, path, xf);
  });
}

export interface BoneOverlayInput {
  /** 画布尺寸（CSS px），用于视口剔除与 LOD */
  screenWidth: number;
  screenHeight: number;
  /** 叠加层相机的缩放与平移（世界 → 屏幕） */
  scale: number;
  panX: number;
  panY: number;
  segments: BoneSegment[];
  joints: Array<[number, number]>;
  links: Array<{ joint: number; parent: number }>;
  selected: number[];
  marquee?: [number, number, number, number];
  showOriginCross: boolean;
  anatomy: boolean;
  /** 短连线箭头朝向缓存（跨帧稳定，避免方向来回翻） */
  linkHeading: Map<number, number>;
}

/**
 * 骨片叠加层的「内容签名」：相机、画布尺寸、每根骨骼的世界位姿与选中/悬停态、
 * 框选矩形、骨骼显隐全部参与。签名不变就说明画面完全一样，可以整层跳过重建。
 */
export function boneOverlaySignature(input: BoneOverlayInput): number {
  let sig = 2166136261;
  const mix = (value: number) => {
    sig ^= Math.round(value * 1000) | 0;
    sig = Math.imul(sig, 16777619);
  };
  mix(input.scale);
  mix(input.panX);
  mix(input.panY);
  mix(input.screenWidth);
  mix(input.screenHeight);
  mix(input.anatomy ? 1 : 0);
  mix(input.showOriginCross ? 1 : 0);
  const marquee = input.marquee;
  mix(marquee ? 1 : 0);
  if (marquee) {
    mix(marquee[0]); mix(marquee[1]); mix(marquee[2]); mix(marquee[3]);
  }
  for (const bone of input.segments) {
    mix(bone.x);
    mix(bone.y);
    mix(bone.angle);
    mix(bone.length);
    mix((bone.selected ? 1 : 0) | (bone.hovered ? 2 : 0) | (bone.hidden ? 4 : 0));
    mix(bone.accent === 'red' ? 1 : bone.accent === 'cyan' ? 2 : 0);
  }
  for (const index of input.selected) mix(index);
  for (const link of input.links) mix(link.joint * 1000 + link.parent);
  return sig | 0;
}

export function drawBoneOverlayLayer(g: Graphics, input: BoneOverlayInput): void {
  const {
    segments, joints, links, selected, marquee, showOriginCross, anatomy, linkHeading,
  } = input;
  const scaleAbs = Math.abs(input.scale) || 1;
  const px = 1 / scaleAbs;
  const buckets = new Buckets();

  if (showOriginCross) {
    // 世界原点参考：棋盘上穿过 (0, 0) 的十字线，线宽保持 1 屏幕像素
    const span = 1e6;
    g.setStrokeStyle({ width: px, color: 0x8a5a2e, alpha: 0.55 });
    g.moveTo(-span, 0).lineTo(span, 0);
    g.moveTo(0, -span).lineTo(0, span);
    g.stroke();
  }

  if (marquee) {
    const [x0, y0, x1, y1] = marquee;
    const rx = Math.min(x0, x1);
    const ry = Math.min(y0, y1);
    const rw = Math.abs(x1 - x0);
    const rh = Math.abs(y1 - y0);
    buckets.bucket('marquee:fill', { fillColor: STAGE_HAND.select, fillAlpha: 0.10 }).cmds.push(
      OP_M, rx, ry, OP_L, rx + rw, ry, OP_L, rx + rw, ry + rh, OP_L, rx, ry + rh, OP_Z,
    );
    const ink = buckets.bucket('marquee:ink', { strokeColor: STAGE_HAND.ink, strokeWidth: (1.3 + 2.1) * px, strokeAlpha: 0.85 });
    const color = buckets.bucket('marquee:line', { strokeColor: STAGE_HAND.select, strokeWidth: 1.3 * px, strokeAlpha: 0.95 });
    handRect(ink.cmds, rx, ry, rx + rw, ry + rh, px, 23);
    handRect(color.cmds, rx, ry, rx + rw, ry + rh, px, 23);
  }

  if (selected.length > 0) {
    for (const index of selected) {
      const point = joints[index];
      if (!point) continue;
      buckets.bucket('joint:ink', { strokeColor: STAGE_HAND.ink, strokeWidth: 2.6, strokeAlpha: 0.75 })
        .cmds.push(OP_CIRCLE, point[0], point[1], 3.4);
      buckets.bucket('joint:multi', { strokeColor: STAGE_HAND.multi, strokeWidth: 1.5, strokeAlpha: 0.98 })
        .cmds.push(OP_CIRCLE, point[0], point[1], 3.4);
    }
  }

  // 父子连线先画（在骨片下层）：从父骨片末端连到子关节。离得近时箭头钉在中点，避免贴着关节被甩动。
  for (const link of links) {
    const child = segments[link.joint];
    const parent = link.parent >= 0 ? segments[link.parent] : undefined;
    if (!child || child.hidden || !parent || parent.hidden || !joints[link.joint]) continue;
    const fromX = parent.x + Math.cos(parent.angle) * parent.length;
    const fromY = parent.y + Math.sin(parent.angle) * parent.length;
    const dx = child.x - fromX;
    const dy = child.y - fromY;
    const dist = Math.hypot(dx, dy);
    const size = 7 * px;
    const near = dist < 36 * px;
    let angle = Math.atan2(dy, dx);
    if (dist >= 10 * px) linkHeading.set(link.joint, angle);
    else angle = linkHeading.get(link.joint) ?? parent.angle;
    const tipX = near ? fromX + dx * 0.5 : child.x - Math.cos(angle) * Math.min(size, dist);
    const tipY = near ? fromY + dy * 0.5 : child.y - Math.sin(angle) * Math.min(size, dist);
    const head = near ? Math.min(size, Math.max(4 * px, dist * 0.4)) : size;
    buckets.bucket('link:ink', { strokeColor: STAGE_HAND.ink, strokeWidth: 3.0 * px, strokeAlpha: 0.8 })
      .cmds.push(OP_M, fromX, fromY, OP_L, child.x, child.y);
    buckets.bucket('link:color', { strokeColor: STAGE_HAND.link, strokeWidth: 1.4 * px, strokeAlpha: 0.95 })
      .cmds.push(OP_M, fromX, fromY, OP_L, child.x, child.y);
    buckets.bucket('link:head', { fillColor: STAGE_HAND.link, fillAlpha: 0.95 }).cmds.push(
      OP_M, tipX, tipY,
      OP_L, tipX - Math.cos(angle - 0.45) * head, tipY - Math.sin(angle - 0.45) * head,
      OP_L, tipX - Math.cos(angle + 0.45) * head, tipY - Math.sin(angle + 0.45) * head,
      OP_Z,
    );
  }

  // 视口剔除：完全在画布外的骨片不参与构建
  const viewW = input.screenWidth;
  const viewH = input.screenHeight;
  const panX = input.panX;
  const panY = input.panY;
  const scale = input.scale;
  const visible: BoneSegment[] = [];
  for (const bone of segments) {
    if (bone.hidden) continue;
    const cx = bone.x * scale + panX;
    const cy = bone.y * scale + panY;
    const reach = Math.max(bone.length * scaleAbs, BONE_PIN_PX * 2) + 12;
    if (cx < -reach || cx > viewW + reach || cy < -reach || cy > viewH + reach) continue;
    visible.push(bone);
  }

  // 骨钉 / 骨片：造型来自 主体.svg（几何见 boneShape.generated.ts）。
  // 绘制顺序照抄 SVG 文档顺序：环 → 连接杆 → 肩部帽 → 锥形下段；先出所有环，再出所有造型，
  // 这样同一层的亚路径能合到一次绘制里（同层同色的绘制顺序对画面没有影响）。
  for (const bone of visible) {
    const style = styleOf(bone);
    const styleKey = `${bone.selected ? 1 : 0}${bone.hovered ? 1 : 0}${anatomy ? 1 : 0}${bone.accent ?? ''}`;
    const s = (BONE_PIN_PX / BONE_RING_R) * px * (anatomy ? 1.25 : 1) * (bone.hovered ? 1.25 : 1);
    const ringR = BONE_RING_R * s;
    buckets.bucket(`ring:dark:${styleKey}`, {
      strokeColor: style.dark, strokeWidth: BONE_SHAPE.ring.outerWidth * s, strokeAlpha: 0.9,
    }).cmds.push(OP_CIRCLE, bone.x, bone.y, ringR);
    buckets.bucket(`ring:light:${styleKey}`, {
      strokeColor: style.light, strokeWidth: BONE_SHAPE.ring.innerWidth * s, strokeAlpha: style.lightAlpha,
    }).cmds.push(OP_CIRCLE, bone.x, bone.y, ringR);
  }

  for (const bone of visible) {
    const style = styleOf(bone);
    const styleKey = `${bone.selected ? 1 : 0}${bone.hovered ? 1 : 0}${anatomy ? 1 : 0}${bone.accent ?? ''}`;
    const s = (BONE_PIN_PX / BONE_RING_R) * px * (anatomy ? 1.25 : 1) * (bone.hovered ? 1.25 : 1);
    // 选中 / 悬停永远画完整骨片；其余骨片太小时、或同屏骨片超过预算时退化成点 + 方向线
    const detailed = bone.selected || bone.hovered
      || (visible.length <= DETAIL_BUDGET && bone.length * scaleAbs >= LOD_SCREEN_LENGTH);
    if (!detailed) {
      const dotR = BONE_PIN_PX * 0.45 * px;
      buckets.bucket(`lod:dot:${styleKey}`, {
        fillColor: style.fill, fillAlpha: style.fillAlpha, strokeColor: style.dark,
        strokeWidth: 1.1 * px, strokeAlpha: 0.9,
      }).cmds.push(OP_CIRCLE, bone.x, bone.y, dotR);
      if (bone.length > 0) {
        buckets.bucket(`lod:line:${styleKey}`, {
          strokeColor: style.dark, strokeWidth: 1.4 * px, strokeAlpha: 0.9,
        }).cmds.push(
          OP_M, bone.x, bone.y,
          OP_L, bone.x + Math.cos(bone.angle) * bone.length, bone.y + Math.sin(bone.angle) * bone.length,
        );
      }
      continue;
    }

    const cosR = Math.cos(bone.angle - BONE_AXIS);
    const sinR = Math.sin(bone.angle - BONE_AXIS);
    const cos26 = Math.cos(BONE_BODY_RAD);
    const sin26 = Math.sin(BONE_BODY_RAD);
    // SVG 根坐标 → 世界坐标：环心为枢轴，先转到骨骼方向再各向同性缩放
    const place = (ox: number, oy: number): [number, number] => {
      const dx = ox - BONE_SHAPE.ring.cx;
      const dy = oy - BONE_SHAPE.ring.cy;
      return [bone.x + (dx * cosR - dy * sinR) * s, bone.y + (dx * sinR + dy * cosR) * s];
    };
    // body 组（translate + rotate）局部坐标 → SVG 根坐标
    const bodyRoot = (bx: number, by: number): [number, number] => [
      BONE_SHAPE.body.tx + bx * cos26 - by * sin26,
      BONE_SHAPE.body.ty + bx * sin26 + by * cos26,
    ];
    const xfBody = (x: number, y: number): [number, number] => { const r = bodyRoot(x, y); return place(r[0], r[1]); };
    if (bone.length > 0) {
      // 连接杆（SVG #connector）：上端插进环内，下端由肩部压住
      pushShapePaths(buckets, `connector:${styleKey}`, BONE_SHAPE.connector, place, s, style);
      // 肩部帽（SVG #shoulder）：固定尺寸，不随长度伸缩
      pushShapePaths(buckets, `shoulder:${styleKey}`, BONE_SHAPE.shoulder, xfBody, s, style);
      // 锥形下段（SVG #lower-length）：沿自身轴伸缩，锥尖够到骨骼末端（线性映射误差 < 0.1 单位）
      const ratio = (bone.length / s - BONE_SHAPE.anchorDistance) / BONE_SHAPE.lowerLength;
      if (ratio > 0) {
        const xfLower = (x: number, y: number): [number, number] => xfBody(
          x * BONE_SHAPE.lowerScale.x + BONE_SHAPE.anchor.tx,
          y * BONE_SHAPE.lowerScale.y * ratio + BONE_SHAPE.anchor.ty,
        );
        pushShapePaths(buckets, `lower:${styleKey}`, BONE_SHAPE.lower, xfLower, s, style);
      }
    }
  }

  buckets.flush(g);
}

/** 手绘直线：按约 12 屏幕像素细分并加稳定抖动；短线自动退化成直线。 */
function handLine(cmds: number[], x0: number, y0: number, x1: number, y1: number, px: number, seed = 0): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  cmds.push(OP_M, x0, y0);
  if (len < 1e-6) return;
  const steps = Math.min(64, Math.max(1, Math.ceil(len / (12 * px))));
  const fade = Math.min(1, len / (16 * px));
  for (let i = 1; i <= steps; i++) {
    if (i === steps) {
      cmds.push(OP_L, x1, y1);
      return;
    }
    const t = i / steps;
    const x = x0 + dx * t;
    const y = y0 + dy * t;
    const w = handJitter(x, y, px, seed) * fade;
    cmds.push(OP_L, x + w, y + w * 0.5);
  }
}

/** 手绘矩形边框（四条手绘边，顺时针）：选中框 / 框选 / 悬停轮廓用。 */
function handRect(cmds: number[], x0: number, y0: number, x1: number, y1: number, px: number, seed = 0): void {
  handLine(cmds, x0, y0, x1, y0, px, seed);
  handLine(cmds, x1, y0, x1, y1, px, seed + 1);
  handLine(cmds, x1, y1, x0, y1, px, seed + 2);
  handLine(cmds, x0, y1, x0, y0, px, seed + 3);
}

/** SVG 颜色字面量（如 `#aeaeae`）→ 0xRRGGBB */
function hexToNum(hex: string): number {
  return Number.parseInt(hex.replace('#', ''), 16) || 0;
}
