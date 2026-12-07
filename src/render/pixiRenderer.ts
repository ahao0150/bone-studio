import { syncChildOrder } from './childOrder';
import { Application, ColorMatrixFilter, Container, Graphics, Mesh, MeshGeometry, Texture, type Buffer } from 'pixi.js';
import type { Quad2D } from '../core/slotOutline';
import type { RenderItem } from '../core/runtime/skeleton';
import { boneOverlaySignature, drawBoneOverlayLayer } from './boneOverlay';
import { handJitter, STAGE_HAND } from './stagePalette';

/** 一根骨骼在舞台上的绘制参数（骨片：关节 + 方向 + 长度） */
export interface BoneSegment {
  x: number;
  y: number;
  /** 世界方向（弧度） */
  angle: number;
  /** 世界长度 */
  length: number;
  selected: boolean;
  /** 鼠标悬停在这一根骨片上（官方 `ROLLOVER_BONE` → `Stage._5366:_827` 的白色高亮） */
  hovered?: boolean;
  /** 骨骼级「隐藏」（官方 MenuItem-hide）：不画骨片 / 骨钉，也不参与拾取 */
  hidden?: boolean;
  /** 当前工具给选中骨上的颜色：X 缩放把骨片涂红，C 宽高把骨钉涂青 */
  accent?: 'red' | 'cyan';
}

/**
 * 骨片造型直接取自 `主体.svg`：环 + 连接杆 + 肩部帽 + 可伸缩锥形下段。
 * 几何数字由 `work/jioz-gen-bone-shape.mjs` 从源文件生成到 `boneShape.generated.ts`（不手抄、不推导）。
 * 绘制在 `./boneOverlay.ts`（批处理 + 视口剔除 + LOD）；配色与骨钉口径在 `./stagePalette.ts`。
 */


export interface MeshOverlayOptions {
  /** posed triangle edges as [x0, y0, x1, y1] */
  edges?: Array<[number, number, number, number]>;
  /** posed user-drawn edges (\`display.userEdges\`) */
  userEdges?: Array<[number, number, number, number]>;
  joints?: Array<[number, number]>;
  highlightEdge?: number;
  highlightUserEdge?: [number, number, number, number];
  pendingVertex?: [number, number];
  /** 屏幕 1 像素对应的世界长度（保证线宽和顶点圆点在任何缩放下恒定清晰） */
  px?: number;
  /** 外轮廓边（亮青实线） */
  outlineEdges?: Array<[number, number, number, number]>;
  /** 自动三角化内部边（浅灰半透明虚线/细线） */
  autoEdges?: Array<[number, number, number, number]>;
  /** 当前编辑网格的全部顶点（世界坐标），绘制为 Zipzi 风格空心/浅心圆点 */
  vertices?: Array<[number, number]>;
  /** 多选中的顶点下标 */
  selectedVertices?: number[];
  /** 鼠标悬停的顶点下标（Zipzi 翠绿高亮） */
  hoverVertex?: number;
  /** 加点模式 / Alt 悬停边线时的精确落点预览 */
  edgePreviewPoint?: [number, number];
  /** Ctrl+拖连线预览线段 */
  connectPreview?: [number, number, number, number];
  /** 手动绘制轮廓（TOOL_OUTLINE）的实时折线与起点吸附预览 */
  outlinePreview?: { points: Array<[number, number]>; cursor?: [number, number]; closing?: boolean; invalid?: boolean };
  /** 重绘轮廓时的图片边界参考框（对应官方 `_885._11829` 白色边界框） */
  boundsEdges?: Array<[number, number, number, number]>;
  /** 网格顶点框选矩形 [x0, y0, x1, y1]（世界坐标） */
  meshMarquee?: [number, number, number, number];
  /** 权重工具：顶点饼图（世界坐标）。扇区 weight 相加后按比例铺满一圈。 */
  pies?: Array<{ x: number; y: number; slices: Array<{ color: number; weight: number }> }>;
  /** 屏幕 1 像素对应的世界长度，饼图半径按它保持屏幕大小 */
  piePx?: number;
  /** 饼图在屏幕上的半径（像素）。权重工具用它把顶点画大，方便点中。 */
  pieScreen?: number;
  /** 点中的顶点：白环 + 外圈蓝环，并略放大 */
  selectedPie?: number;
  /** 鼠标下的顶点：亮青环，并略放大 */
  hoverPie?: number;
}

interface SlotMesh {
  mesh: Mesh;
  geometry: MeshGeometry;
  positionBuffer: Buffer | null;
  uvBuffer: Buffer | null;
  vertexCount: number;
  /** 建几何时的三角索引：顶点数不变但三角拓扑变了（图片↔4 角点网格）也要重建 */
  indices: Uint32Array;
  /** 上次写入的 UV 源数组：引用不变说明 UV 没变，跳过归一化与 GPU 上传 */
  uvSource?: Float32Array;
  tintFilter?: ColorMatrixFilter;
}

function sameIndices(a: Uint32Array, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** 渲染器初始化选项（偏好设置 → 渲染） */
export interface StageRenderOptions {
  /** GPU 后端偏好：`auto` 先试 WebGPU 再回退 WebGL */
  preference?: 'auto' | 'webgl' | 'webgpu';
  /** 高性能渲染：关抗锯齿、限制像素比、高功耗 GPU 优先 */
  highPerformance?: boolean;
}

/** 骨片批处理的绘制层：同一层用同一批路径指令，最后一次性 fill / stroke */
interface BoneBucket {
  /** 扁平指令流：0=M(x,y) 1=L(x,y) 2=Q(cx,cy,x,y) 3=Z */
  cmds: number[];
  fillColor?: number;
  fillAlpha?: number;
  strokeColor?: number;
  strokeWidth?: number;
  strokeAlpha?: number;
}

/**
 * WebGL stage renderer. Every drawable (image quad or deformed mesh) is emitted as a
 * triangle mesh, so bone skew/scale and weighted skinning are represented exactly.
 */
export class StageRenderer {
  app = new Application();
  /** WebGPU 起不来时是否已回退到 WebGL（设置面板 / 自检读它） */
  backendFallback = false;
  /** 初始化彻底失败时的错误文本（canvas 不存在时给上层显示） */
  initError: string | null = null;
  readonly world = new Container();
  readonly overlay = new Graphics();
  /** Grid-tool edges for the current mesh; kept on its own layer so the bone wireframe
   *  and the mesh wireframe can be drawn in the same frame without clearing each other. */
  readonly meshOverlay = new Graphics();
  /** 选中槽位的轮廓（有网格画网格轮廓、没有网格画矩形），单独一层：在贴图之上、骨骼之下 */
  readonly slotOverlay = new Graphics();
  /**
   * 显示边框（官方 `Sheet.showframe` → `_948/_951.as` 第 159-168 行）：勾选后给舞台上的每个
   * 显示对象描一圈边框。单独一层，画在贴图之上、骨骼线框之下。
   */
  readonly frameOverlay = new Graphics();
  /** 洋葱皮（官方 `Timeline.onion.tooltip`）：前一帧 / 后一帧的淡色副本，画在主体之下 */
  readonly ghostWorld = new Container();
  private ghostMeshes = new Map<string, SlotMesh>();
  /**
   * 鼠标悬停的插槽轮廓（官方 `StageNotification.ROLLOVER_SLOT`）：只画一圈**轮廓线**，移出即隐藏。
   * 单独一层、与世界同相机变换（`setCamera` 里必须一起设，否则会画在原点）。
   * 悬停对象**已经选中**时不再画（选中轮廓已经占了这个位置，两者重叠没有信息量）。
   */
  readonly hoverOutline = new Graphics();
  /** 最近一次 `drawHoverOutline` 真正描出的轮廓段数（headless 判据的渲染侧证据） */
  private hoverOutlinePrimitives = 0;
  /** 最近一次 `drawBoneOverlay` 是否绘制了舞台框选矩形（headless 判据用） */
  private hasMarquee = false;
  /** 骨架装配模式：骨片更醒目，图片保持不透明 */
  private anatomy = false;
  /** 短连线的箭头朝向：距离太短时方向会来回翻，沿用上一次稳定的角度 */
  private linkHeading = new Map<number, number>();
  private meshes = new Map<string, SlotMesh>();
  private texture: Texture | null = null;
  private atlasWidth = 1;
  private atlasHeight = 1;
  /** 图片附件的四角三角索引是常量，避免逐帧分配。 */
  private readonly imageIndices = new Uint16Array([0, 1, 2, 0, 2, 3]);
  /**
   * 归一化 UV 缓存：以源 UV 数组为键，静态网格可长期命中。
   * 归一化结果依赖图集尺寸，换纹理（切文档）时必须整体失效，否则旧文档的 UV
   * 会按新文档的图集尺寸归一化并永久留在缓存里，画面变成碎块。
   */
  private uvCache: WeakMap<Float32Array, Float32Array> = new WeakMap();
  private normalizedUvs(source: Float32Array): Float32Array {
    const hit = this.uvCache.get(source);
    if (hit && hit.length === source.length) return hit;
    const out = new Float32Array(source.length);
    for (let i = 0; i < source.length; i += 2) {
      out[i] = source[i] / this.atlasWidth;
      out[i + 1] = source[i + 1] / this.atlasHeight;
    }
    this.uvCache.set(source, out);
    return out;
  }
  private initialized = false;
  private destroyed = false;
  private highPerformance = true;
  /** 骨片叠加层的分桶指令（每帧重建，键 = 层 + 样式） */
  private boneBuckets = new Map<string, BoneBucket>();
  private boneBucketOrder: string[] = [];
  /** 上一帧骨片叠加层的签名：没变化就整层跳过重建（暂停 / 只动相机时） */
  private boneOverlaySig = 0;
  private boneOverlayVisible = false;
  /** 偏好设置：骨骼线框颜色（官方 Setting.BOColor） */
  private boneColor = 0x6cc7ff;
  /** 偏好设置：图片平滑（官方 Setting.ImageSmooth）—— 记住偏好，换纹理时沿用 */
  private smoothTexture = true;
  /** 世界原点十字线；离屏封面渲染时关掉 */
  showOriginCross = true;

  /** Stage backdrop is painted by CSS (`.stage`), never by Pixi: the canvas
   *  stays transparent so nothing can revert to a dark fill that swallows
   *  dark artwork. See docs/UX-DESIGN.md "画布背景".
   *
   *  `options`（偏好设置 → 渲染）：GPU 后端偏好 + 高性能渲染。两者只在 init 生效，
   *  改设置时由调用方重建渲染器（StageView 的 init effect 依赖它们）。 */
  async init(
    host: HTMLElement,
    background = 0x000000,
    backgroundAlpha = 0,
    options: StageRenderOptions = {},
  ): Promise<void> {
    if (this.initialized || this.destroyed) return;
    const highPerformance = options.highPerformance ?? true;
    const preference = options.preference ?? 'auto';
    const dpr = window.devicePixelRatio || 1;
    const baseOptions = {
      resizeTo: host,
      background,
      backgroundAlpha,
      // 高性能模式关掉 MSAA：舞台主体是贴图 + 手绘线框，抗锯齿的带宽成本高于收益
      antialias: !highPerformance,
      autoDensity: true,
      // 像素比封顶 1.5：高 DPI / 4K 屏上 2×~3× 的填充率是白送的帧开销
      resolution: highPerformance ? Math.min(dpr, 1.5) : dpr,
      powerPreference: 'high-performance',
      failIfMajorPerformanceCaveat: false,
    };
    try {
      await this.app.init({
        ...baseOptions,
        preference: preference === 'auto' ? ['webgpu', 'webgl'] : preference,
      } as never);
    } catch (error) {
      // 某些 Edge / 驱动组合下 WebGPU 起不来（requestAdapter 成功但 init 失败）：
      // 清掉半初始化的 Application，退回 WebGL 再试一次，别让舞台整块空白。
      console.warn('[BoneStudio] WebGPU 初始化失败，改走 WebGL：', error);
      try { this.app.destroy(true); } catch { /* ignore */ }
      this.app = new Application();
      this.backendFallback = true;
      try {
        await this.app.init({ ...baseOptions, preference: 'webgl' } as never);
      } catch (retryError) {
        console.error('[BoneStudio] 渲染器初始化失败（WebGPU 与 WebGL 都不可用）：', retryError);
        this.initError = retryError instanceof Error ? retryError.message : String(retryError);
        return;
      }
    }
    if (this.destroyed) {
      try { this.app.destroy(false, { children: true }); } catch { /* ignore */ }
      return;
    }
    this.highPerformance = highPerformance;
    host.appendChild(this.app.canvas as HTMLCanvasElement);
    this.app.stage.addChild(this.world);
    this.app.stage.addChild(this.ghostWorld);
    this.app.stage.addChild(this.frameOverlay);
    this.app.stage.addChild(this.meshOverlay);
    this.app.stage.addChild(this.overlay);
    // 槽位轮廓放最上层：骨片是实心的，轮廓画在下面会被盖住（官方截图里轮廓也始终可见）
    this.app.stage.addChild(this.slotOverlay);
    // 悬停轮廓比选中轮廓更晚画（暂态反馈要压在最上面）
    this.app.stage.addChild(this.hoverOutline);
    // the editor owns the frame loop, so the Pixi ticker stays stopped
    this.app.ticker.stop();
    this.initialized = true;
  }

  /** 实际使用的渲染后端（`webgl` / `webgpu` / 其它），给设置面板与自检用。 */
  backend(): string {
    if (!this.initialized) return 'none';
    const type = (this.app.renderer as unknown as { type?: number | string }).type;
    if (type === 1) return 'webgl';
    if (type === 2) return 'webgpu';
    return String(type ?? 'unknown');
  }

  /** 是否处于高性能渲染模式（只影响绘制细节取舍，不影响编辑数据）。 */
  performanceMode(): boolean {
    return this.highPerformance;
  }

  /* ---------- 手绘描边原语（舞台线框统一走这里） ---------- */

  /** 手绘直线：按约 12 屏幕像素细分并加稳定抖动；短线自动退化成直线。 */
  private handLine(g: Graphics, x0: number, y0: number, x1: number, y1: number, px: number, seed = 0): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    g.moveTo(x0, y0);
    if (len < 1e-6) return;
    const steps = Math.min(64, Math.max(1, Math.ceil(len / (12 * px))));
    const fade = Math.min(1, len / (16 * px));
    for (let i = 1; i <= steps; i++) {
      if (i === steps) {
        g.lineTo(x1, y1);
        return;
      }
      const t = i / steps;
      const x = x0 + dx * t;
      const y = y0 + dy * t;
      const w = handJitter(x, y, px, seed) * fade;
      g.lineTo(x + w, y + w * 0.5);
    }
  }

  /** 手绘矩形边框（四条手绘边，顺时针）：选中框 / 框选 / 悬停轮廓用。 */
  private handRect(g: Graphics, x0: number, y0: number, x1: number, y1: number, px: number, seed = 0): void {
    this.handLine(g, x0, y0, x1, y0, px, seed);
    this.handLine(g, x1, y0, x1, y1, px, seed + 1);
    this.handLine(g, x1, y1, x0, y1, px, seed + 2);
    this.handLine(g, x0, y1, x0, y0, px, seed + 3);
  }

  /** 手绘四边形：沿四边画抖动线（闭合）。 */
  private handQuad(g: Graphics, quad: Quad2D, px: number, seed = 0): void {
    this.handLine(g, quad[0], quad[1], quad[2], quad[3], px, seed);
    this.handLine(g, quad[2], quad[3], quad[4], quad[5], px, seed + 1);
    this.handLine(g, quad[4], quad[5], quad[6], quad[7], px, seed + 2);
    this.handLine(g, quad[6], quad[7], quad[0], quad[1], px, seed + 3);
  }

  /**
   * 双描边：同一批路径先铺墨线（比彩线宽 2.1 屏幕像素）再叠彩线。
   * `paint` 会被调用两次，内部只构建路径、不调 stroke。
   */
  private strokeHand(
    g: Graphics,
    paint: (g: Graphics) => void,
    px: number,
    color: number,
    width = 1.4,
    colorAlpha = 0.95,
  ): void {
    paint(g);
    g.stroke({ width: (width + 2.1) * px, color: STAGE_HAND.ink, alpha: 0.85, cap: 'round', join: 'round' });
    paint(g);
    g.stroke({ width: Math.max(1, width) * px, color, alpha: colorAlpha, cap: 'round', join: 'round' });
  }

  /**
   * 选中槽位的轮廓（官方截图的青色轮廓）：
   *  - 有网格：传 `edges`（网格外轮廓，世界坐标）与 `points`（轮廓顶点，画成白点）
   *  - 没有网格：传 `quad` / `quads`（随插槽旋转/斜切对齐的有向四边形，世界坐标）或兜底 `rect`
   * 内部顶点不在这里画 —— 那些只在网格编辑工具下出现（meshOverlay 负责）。
   */
  drawSlotOverlay(options: {
    edges?: Array<[number, number, number, number]>;
    points?: Array<[number, number]>;
    quad?: Quad2D;
    quads?: Quad2D[];
    rect?: [number, number, number, number];
    rects?: Array<[number, number, number, number]>;
  } = {}): void {
    this.slotOverlay.clear();
    const { edges = [], points = [], quad, quads = [], rect, rects = [] } = options;
    const px = 1 / (Math.abs(this.slotOverlay.scale.x) || 1);
    const allQuads = quad ? [quad, ...quads] : quads;
    if (allQuads.length > 0) {
      allQuads.forEach((q, index) => {
        this.strokeHand(this.slotOverlay, (g) => this.handQuad(g, q, px, index * 7), px, STAGE_HAND.select, 1.6);
      });
    }
    if (rect) {
      const [x0, y0, x1, y1] = rect;
      const rx = Math.min(x0, x1);
      const ry = Math.min(y0, y1);
      const rw = Math.abs(x1 - x0);
      const rh = Math.abs(y1 - y0);
      this.strokeHand(this.slotOverlay, (g) => this.handRect(g, rx, ry, rx + rw, ry + rh, px, 11), px, STAGE_HAND.select, 1.5);
    }
    if (rects.length > 0) {
      rects.forEach(([x0, y0, x1, y1], index) => {
        const rx = Math.min(x0, x1);
        const ry = Math.min(y0, y1);
        const rw = Math.abs(x1 - x0);
        const rh = Math.abs(y1 - y0);
        this.strokeHand(this.slotOverlay, (g) => this.handRect(g, rx, ry, rx + rw, ry + rh, px, 17 + index * 7), px, STAGE_HAND.select, 1.5);
      });
    }
    if (edges.length > 0) {
      this.strokeHand(this.slotOverlay, (g) => {
        for (const [ax, ay, bx, by] of edges) g.moveTo(ax, ay).lineTo(bx, by);
      }, px, STAGE_HAND.select, 1.5);
    }
    if (points.length > 0) {
      for (const [px0, py0] of points) this.slotOverlay.circle(px0, py0, 2.9 * px).fill({ color: STAGE_HAND.cream, alpha: 0.98 });
      for (const [px0, py0] of points) this.slotOverlay.circle(px0, py0, 2.9 * px).stroke({ width: 1.1 * px, color: STAGE_HAND.ink, alpha: 0.9 });
    }
  }

  /**
   * 显示边框（官方 `Sheet.showframe` → `_948/_951.as` 第 159-168 行）：
   * 官方在每个显示对象的 SlotDisplay 里 `lineStyle(0, _100._2257)` + `drawRect(-w/2, -h/2, w, h)`，
   * 颜色 `_100._2257` = `4282842367` = `0xFF46FCFF`，线宽 0 = 发丝线。
   * 这里由调用方把每个显示对象的边框算成世界坐标的四条边（[x0,y0,x1,y1]），逐条描边；
   * 传入空数组即清空（取消勾选）。
   */
  drawFrameOverlay(edges: Array<[number, number, number, number]> = []): void {
    this.frameOverlay.clear();
    if (edges.length === 0) return;
    const px = 1 / (Math.abs(this.frameOverlay.scale.x) || 1);
    const paint = (g: Graphics) => {
      for (const [x0, y0, x1, y1] of edges) g.moveTo(x0, y0).lineTo(x1, y1);
    };
    paint(this.frameOverlay);
    this.frameOverlay.stroke({ width: 2.6 * px, color: STAGE_HAND.ink, alpha: 0.55, cap: 'round', join: 'round' });
    paint(this.frameOverlay);
    this.frameOverlay.stroke({ width: 1.1 * px, color: STAGE_HAND.frame, alpha: 0.9, cap: 'round', join: 'round' });
  }

  /**
   * 骨架装配模式：骨片画得更粗。图片保持不透明。
   * 画布尺寸另由 `resizeToHost` 跟着舞台盒子走。
   */
  setAnatomyMode(enabled: boolean): void {
    this.anatomy = enabled;
    this.world.alpha = 1;
  }

  /** 舞台盒子变了（装配模式收起时间轴之后）把画布缓冲撑到同样大。ticker 是停着的，不会自己跟上。 */
  resizeToHost(): void {
    if (!this.initialized || this.destroyed) return;
    const canvas = this.app.canvas as HTMLCanvasElement | undefined;
    const host = canvas?.parentElement;
    if (!host) return;
    const width = host.clientWidth;
    const height = host.clientHeight;
    if (width < 2 || height < 2) return;
    this.app.renderer.resize(width, height);
  }

  /** 官方 Setting.BOColor：骨骼线框颜色。 */
  setBoneColor(color: number): void {
    this.boneColor = color;
  }

  /** 官方 Setting.ImageSmooth：线性过滤（可能发糊）vs 最近邻（锐利）。 */
  setTextureSmoothing(smooth: boolean): void {
    this.smoothTexture = smooth;
    if (this.texture?.source) this.texture.source.scaleMode = smooth ? 'linear' : 'nearest';
  }

  setTexture(texture: Texture | null, width = 1, height = 1): void {
    this.texture = texture;
    this.atlasWidth = Math.max(1, width);
    this.atlasHeight = Math.max(1, height);
    // 图集换了：归一化 UV 与每个网格的「上次写入的 UV 来源」都要作废，强制重新上传，
    // 否则切文档后旧 UV 会与别的图集配对（画面变碎块）或跳过必要的重传。
    this.uvCache = new WeakMap();
    for (const entry of this.meshes.values()) {
      entry.uvSource = undefined;
      if (texture) entry.mesh.texture = texture;
    }
    for (const entry of this.ghostMeshes.values()) {
      entry.uvSource = undefined;
      if (texture) entry.mesh.texture = texture;
    }
    // 新纹理进来时沿用已记住的平滑偏好
    if (texture) this.setTextureSmoothing(this.smoothTexture);
  }

  /** 渲染器是否还能画（重建 / 卸载期间为 false，避免碰到已销毁的显示对象） */
  isAlive(): boolean {
    return this.initialized && !this.destroyed;
  }

  setCamera(scale: number, x: number, y: number): void {
    if (this.destroyed) return;
    this.ghostWorld.scale.set(scale);
    this.ghostWorld.position.set(x, y);
    this.world.scale.set(scale);
    this.world.position.set(x, y);
    // 悬停高亮层与世界同变换 —— 漏掉它高亮就会画在原点、缩放也不对（§112 位置 bug 的根因）
    this.hoverOutline.scale.set(scale);
    this.hoverOutline.position.set(x, y);
    this.overlay.scale.set(scale);
    this.overlay.position.set(x, y);
    this.meshOverlay.scale.set(scale);
    this.meshOverlay.position.set(x, y);
    this.slotOverlay.scale.set(scale);
    this.slotOverlay.position.set(x, y);
    this.frameOverlay.scale.set(scale);
    this.frameOverlay.position.set(x, y);
  }

  clearOverlay(): void {
    this.overlay.clear();
    // 有人手动清掉了叠加层：下一帧必须重建，否则签名会误判「画面没变」
    this.boneOverlaySig = 0;
  }

  marqueeVisible(): boolean {
    return this.hasMarquee;
  }

  /**
   * Bone wireframe overlay. highlight marks the selected bone so the editor
   * can show selection even while the wireframe is hidden.
   *
   * 实际绘制在 `./boneOverlay.ts`：按「层 + 样式」批处理（300+ 骨骼时指令数从上千降到 ~20），
   * 再做视口剔除与 LOD。这里只负责：签名不变就跳过重建（暂停 / 只动悬停时几乎零开销）。
   */
  drawBoneOverlay(
    /** 每根骨骼的骨片：关节（骨钉）位置 + 世界方向角 + 长度（官方画面是"由粗到细的锥形"） */
    segments: BoneSegment[],
    joints: Array<[number, number]>,
    /** 要画出的父子连线（选中时是整条链路，悬停时是这一段） */
    links?: Array<{ joint: number; parent: number }>,
    /** 多选（官方 Menu.Edit.SelectAll / Shift 点选 / 框选）里的关节下标，画成金色圆环 */
    selected?: number[],
    /** 框选矩形（世界坐标 x0,y0,x1,y1），拖拽时实时画出来 */
    marquee?: [number, number, number, number],
  ): void {
    this.hasMarquee = Boolean(marquee);
    if (this.destroyed) return;
    const input = {
      screenWidth: this.app.screen.width,
      screenHeight: this.app.screen.height,
      scale: this.overlay.scale.x,
      panX: this.overlay.position.x,
      panY: this.overlay.position.y,
      segments,
      joints,
      links: links ?? [],
      selected: selected ?? [],
      marquee,
      showOriginCross: this.showOriginCross,
      anatomy: this.anatomy,
      linkHeading: this.linkHeading,
    };
    const sig = boneOverlaySignature(input);
    if (sig === this.boneOverlaySig && this.boneOverlayVisible === this.initialized) return;
    this.boneOverlaySig = sig;
    this.boneOverlayVisible = this.initialized;
    this.overlay.clear();
    drawBoneOverlayLayer(this.overlay, input);
  }

  /**
   * Mesh wireframe for the grid tools (Zipzi-inspired clarity & scale-invariant strokes).
   */
  drawMeshOverlay(options: MeshOverlayOptions = {}): void {
    const edges = options.edges ?? [];
    const outlineEdges = options.outlineEdges ?? [];
    const autoEdges = options.autoEdges ?? [];
    const userEdges = options.userEdges ?? [];
    const joints = options.joints ?? [];
    const vertices = options.vertices ?? [];
    const selectedSet = new Set(options.selectedVertices ?? []);
    const pies = options.pies ?? [];
    const outlinePreview = options.outlinePreview;
    const boundsEdges = options.boundsEdges ?? [];
    const hasContent = edges.length > 0 || outlineEdges.length > 0 || autoEdges.length > 0
      || userEdges.length > 0 || boundsEdges.length > 0 || joints.length > 0 || vertices.length > 0
      || !!options.pendingVertex || !!options.edgePreviewPoint || !!options.connectPreview
      || !!outlinePreview?.points.length || !!options.meshMarquee || pies.length > 0;
    this.meshOverlay.clear();
    if (!hasContent) return;

    const px = options.px ?? (1 / (Math.abs(this.meshOverlay.scale.x) || 1));

    const strokeDashed = (segs: Array<[number, number, number, number]>, dashPx: number, gapPx: number) => {
      const dash = dashPx * px;
      const gap = gapPx * px;
      const step = dash + gap;
      for (const [x0, y0, x1, y1] of segs) {
        const dx = x1 - x0;
        const dy = y1 - y0;
        const len = Math.hypot(dx, dy);
        if (len < 1e-4) continue;
        const ux = dx / len;
        const uy = dy / len;
        for (let d = 0; d < len; d += step) {
          const dEnd = Math.min(len, d + dash);
          this.meshOverlay.moveTo(x0 + ux * d, y0 + uy * d).lineTo(x0 + ux * dEnd, y0 + uy * dEnd);
        }
      }
    };

    if (autoEdges.length > 0) {
      this.meshOverlay.setStrokeStyle({ width: 0.85 * px, color: STAGE_HAND.autoEdge, alpha: 0.42 });
      if (autoEdges.length <= 260) {
        strokeDashed(autoEdges, 4, 3);
      } else {
        for (const [x0, y0, x1, y1] of autoEdges) this.meshOverlay.moveTo(x0, y0).lineTo(x1, y1);
      }
      this.meshOverlay.stroke();
    }
    if (edges.length > 0) {
      const width = (pies.length > 0 ? 1.3 : 1.0) * (options.piePx ?? px);
      this.meshOverlay.setStrokeStyle({ width, color: pies.length > 0 ? 0x2aa7b8 : STAGE_HAND.meshEdge, alpha: pies.length > 0 ? 0.9 : 0.62 });
      for (const [x0, y0, x1, y1] of edges) this.meshOverlay.moveTo(x0, y0).lineTo(x1, y1);
      this.meshOverlay.stroke();
    }
    if (outlineEdges.length > 0) {
      this.meshOverlay.setStrokeStyle({ width: 1.35 * px, color: STAGE_HAND.meshOutline, alpha: 0.95 });
      for (const [x0, y0, x1, y1] of outlineEdges) this.meshOverlay.moveTo(x0, y0).lineTo(x1, y1);
      this.meshOverlay.stroke();
    }
    if (userEdges.length > 0) {
      this.meshOverlay.setStrokeStyle({ width: 1.8 * px, color: STAGE_HAND.userEdge, alpha: 0.95 });
      for (const [x0, y0, x1, y1] of userEdges) this.meshOverlay.moveTo(x0, y0).lineTo(x1, y1);
      this.meshOverlay.stroke();
    }
    for (const [x, y] of joints) this.meshOverlay.circle(x, y, 2.0 * px).fill({ color: STAGE_HAND.cream, alpha: 0.85 });

    if (options.highlightEdge !== undefined) {
      const target = edges[options.highlightEdge] ?? autoEdges[options.highlightEdge] ?? outlineEdges[options.highlightEdge];
      if (target) {
        const [x0, y0, x1, y1] = target;
        this.meshOverlay.setStrokeStyle({ width: 2.4 * px, color: STAGE_HAND.leaf, alpha: 0.95 });
        this.meshOverlay.moveTo(x0, y0).lineTo(x1, y1).stroke();
      }
    }
    if (options.highlightUserEdge) {
      const [x0, y0, x1, y1] = options.highlightUserEdge;
      this.meshOverlay.setStrokeStyle({ width: 2.8 * px, color: STAGE_HAND.multi, alpha: 1 });
      this.meshOverlay.moveTo(x0, y0).lineTo(x1, y1).stroke();
    }
    if (options.connectPreview) {
      const [x0, y0, x1, y1] = options.connectPreview;
      this.meshOverlay.setStrokeStyle({ width: 1.8 * px, color: STAGE_HAND.userEdge, alpha: 0.95 });
      this.meshOverlay.moveTo(x0, y0).lineTo(x1, y1).stroke();
    }
    if (boundsEdges.length > 0) {
      this.meshOverlay.setStrokeStyle({ width: 1.0 * px, color: STAGE_HAND.cream, alpha: 0.65 });
      strokeDashed(boundsEdges, 5, 4);
      this.meshOverlay.stroke();
    }
    if (outlinePreview && outlinePreview.points.length > 0) {
      const pts = outlinePreview.points;
      this.meshOverlay.setStrokeStyle({ width: 1.6 * px, color: STAGE_HAND.meshOutline, alpha: 0.95 });
      for (let i = 1; i < pts.length; i++) {
        this.meshOverlay.moveTo(pts[i - 1][0], pts[i - 1][1]).lineTo(pts[i][0], pts[i][1]);
      }
      this.meshOverlay.stroke();
      if (outlinePreview.cursor) {
        const last = pts[pts.length - 1];
        const target = outlinePreview.closing && !outlinePreview.invalid ? pts[0] : outlinePreview.cursor;
        this.meshOverlay.setStrokeStyle({
          width: 1.4 * px,
          color: outlinePreview.invalid ? 0xf87171 : (outlinePreview.closing ? STAGE_HAND.leaf : STAGE_HAND.meshEdge),
          alpha: 0.9,
        });
        this.meshOverlay.moveTo(last[0], last[1]).lineTo(target[0], target[1]).stroke();
      }
      for (let i = 0; i < pts.length; i++) {
        const isFirst = i === 0;
        const r = (isFirst ? (outlinePreview.closing && !outlinePreview.invalid ? 5.2 : 4.2) : 3.0) * px;
        const fill = isFirst && outlinePreview.closing && !outlinePreview.invalid ? STAGE_HAND.leaf : STAGE_HAND.cream;
        this.meshOverlay.circle(pts[i][0], pts[i][1], r).fill({ color: fill, alpha: 0.95 });
        this.meshOverlay.circle(pts[i][0], pts[i][1], r).stroke({ width: 1.2 * px, color: STAGE_HAND.ink, alpha: 0.95 });
      }
    }
    if (vertices.length > 0) {
      // 普通顶点：手绘纸白圆点 + 墨棕描边
      for (let i = 0; i < vertices.length; i++) {
        if (selectedSet.has(i) || i === options.hoverVertex) continue;
        const [vx, vy] = vertices[i];
        this.meshOverlay.circle(vx, vy, 3.1 * px).fill({ color: STAGE_HAND.cream, alpha: 0.92 });
        this.meshOverlay.circle(vx, vy, 3.1 * px).stroke({ width: 1.15 * px, color: STAGE_HAND.ink, alpha: 0.9 });
      }
      for (const idx of selectedSet) {
        if (idx === options.hoverVertex || !vertices[idx]) continue;
        const [vx, vy] = vertices[idx];
        this.meshOverlay.circle(vx, vy, 4.1 * px).fill({ color: STAGE_HAND.select, alpha: 1 });
        this.meshOverlay.circle(vx, vy, 4.1 * px).stroke({ width: 1.4 * px, color: STAGE_HAND.cream, alpha: 1 });
      }
      if (options.hoverVertex !== undefined && vertices[options.hoverVertex]) {
        const [vx, vy] = vertices[options.hoverVertex];
        this.meshOverlay.circle(vx, vy, 4.4 * px).fill({ color: STAGE_HAND.leaf, alpha: 1 });
        this.meshOverlay.circle(vx, vy, 4.4 * px).stroke({ width: 1.4 * px, color: STAGE_HAND.cream, alpha: 1 });
      }
    }
    if (options.edgePreviewPoint) {
      const [ex, ey] = options.edgePreviewPoint;
      this.meshOverlay.circle(ex, ey, 3.8 * px).fill({ color: STAGE_HAND.leaf, alpha: 0.95 });
      this.meshOverlay.circle(ex, ey, 3.8 * px).stroke({ width: 1.3 * px, color: STAGE_HAND.cream, alpha: 1 });
    }
    if (options.pendingVertex) {
      const [px0, py0] = options.pendingVertex;
      this.meshOverlay.circle(px0, py0, 4.6 * px).stroke({ width: 1.8 * px, color: STAGE_HAND.select, alpha: 1 });
      this.meshOverlay.circle(px0, py0, 2.0 * px).fill({ color: 0xffd85e, alpha: 1 });
    }
    if (options.meshMarquee) {
      const [mx0, my0, mx1, my1] = options.meshMarquee;
      const rx = Math.min(mx0, mx1);
      const ry = Math.min(my0, my1);
      const rw = Math.abs(mx1 - mx0);
      const rh = Math.abs(my1 - my0);
      this.meshOverlay.rect(rx, ry, rw, rh).fill({ color: STAGE_HAND.select, alpha: 0.14 });
      this.strokeHand(this.meshOverlay, (g) => this.handRect(g, rx, ry, rx + rw, ry + rh, px, 41), px, STAGE_HAND.select, 1.2);
    }
    if (pies.length > 0) {
      const px = options.piePx ?? 1;
      const screen = options.pieScreen ?? 9;
      const paintPie = (pie: (typeof pies)[number], kind: 'plain' | 'hover' | 'selected') => {
        const grow = kind === 'selected' ? 1.35 : kind === 'hover' ? 1.18 : 1;
        const radius = screen * grow * px;
        const total = pie.slices.reduce((sum, slice) => sum + Math.max(0, slice.weight), 0);
        if (total <= 0 || pie.slices.length <= 1) {
          this.meshOverlay.circle(pie.x, pie.y, radius).fill({ color: pie.slices[0]?.color ?? 0x9aa4b2, alpha: 1 });
        } else {
          let angle = -Math.PI / 2;
          for (const slice of pie.slices) {
            const sweep = (Math.max(0, slice.weight) / total) * Math.PI * 2;
            if (sweep <= 0) continue;
            const steps = Math.max(1, Math.ceil(sweep / (Math.PI / 8)));
            const points: number[] = [pie.x, pie.y];
            for (let step = 0; step <= steps; step++) {
              const at = angle + sweep * (step / steps);
              points.push(pie.x + Math.cos(at) * radius, pie.y + Math.sin(at) * radius);
            }
            this.meshOverlay.poly(points).fill({ color: slice.color, alpha: 1 });
            angle += sweep;
          }
        }
        if (kind === 'selected') {
          this.meshOverlay.circle(pie.x, pie.y, radius + 2.6 * px).stroke({ width: 1.7 * px, color: STAGE_HAND.select, alpha: 1 });
          this.meshOverlay.circle(pie.x, pie.y, radius).stroke({ width: 2.2 * px, color: STAGE_HAND.cream, alpha: 1 });
        } else if (kind === 'hover') {
          this.meshOverlay.circle(pie.x, pie.y, radius + 1.8 * px).stroke({ width: 1.6 * px, color: STAGE_HAND.selectSoft, alpha: 1 });
          this.meshOverlay.circle(pie.x, pie.y, radius).stroke({ width: 1.6 * px, color: STAGE_HAND.cream, alpha: 1 });
        } else {
          this.meshOverlay.circle(pie.x, pie.y, radius).stroke({ width: 1.15 * px, color: STAGE_HAND.ink, alpha: 1 });
        }
      };
      const selected = options.selectedPie;
      const hovered = options.hoverPie;
      pies.forEach((pie, index) => {
        if (index === selected || index === hovered) return;
        paintPie(pie, 'plain');
      });
      if (hovered != null && hovered !== selected && pies[hovered]) paintPie(pies[hovered], 'hover');
      if (selected != null && pies[selected]) paintPie(pies[selected], 'selected');
    }
  }

  private obtainMesh(
    key: string,
    vertexCount: number,
    indices: Uint16Array,
    target: Map<string, SlotMesh> = this.meshes,
    layer: Container = this.world,
  ): SlotMesh {
    let entry = target.get(key);
    if (!entry || entry.vertexCount !== vertexCount || !sameIndices(entry.indices, indices)) {
      if (entry) {
        entry.tintFilter?.destroy();
        entry.mesh.destroy();
        target.delete(key);
      }
      const geometry = new MeshGeometry({
        positions: new Float32Array(vertexCount * 2),
        uvs: new Float32Array(vertexCount * 2),
        indices: Uint32Array.from(indices),
      });
      const mesh = new Mesh({ geometry, texture: this.texture ?? Texture.WHITE });
      mesh.label = key;
      entry = {
        mesh,
        geometry,
        positionBuffer: geometry.getBuffer('aPosition') as Buffer | null,
        uvBuffer: geometry.getBuffer('aUV') as Buffer | null,
        vertexCount,
        indices: Uint32Array.from(indices),
      };
      layer.addChild(mesh);
      target.set(key, entry);
    }
    return entry;
  }

  /** 舞台上实际的绘制顺序（可见网格的槽位名，自下而上；headless 判据用） */
  stageOrder(): string[] {
    return this.world.children.filter((child) => child.visible).map((child) => child.label);
  }

  draw(items: RenderItem[]): void {
    if (this.destroyed) return;
    // 纹理还在异步加载（切文档的空档）：先不画，避免用上一份图集把新文档画成碎块
    if (!this.texture) {
      this.world.visible = false;
      return;
    }
    this.world.visible = true;
    const order: Mesh[] = [];
    this.paint(items, this.meshes, this.world, '', undefined, true, order);
    syncChildOrder(this.world, order);
  }

  /** 洋葱皮（官方 `Timeline.onion.tooltip`）：前 / 后帧的淡色副本；alpha 与 tint 由调用方写好。 */
  drawGhosts(groups: Array<{ key: string; items: RenderItem[] }>): void {
    const seen = new Set<string>();
    const order: Mesh[] = [];
    for (const group of groups) {
      this.paint(group.items, this.ghostMeshes, this.ghostWorld, `ghost:${group.key}:`, seen, false, order);
    }
    syncChildOrder(this.ghostWorld, order);
    for (const [key, entry] of this.ghostMeshes) {
      if (!seen.has(key)) entry.mesh.visible = false;
    }
  }

  /** 当前可见的 ghost 网格数（headless 测试用来确认洋葱皮真的画到了画布上）。 */
  ghostVisibleCount(): number {
    let count = 0;
    for (const entry of this.ghostMeshes.values()) if (entry.mesh.visible) count++;
    return count;
  }

  /**
   * 鼠标悬停的插槽**轮廓**（官方 `StageNotification.ROLLOVER_SLOT`）。
   * 与 `drawSlotOverlay` 同一套入参（有网格给 `edges` / `points`，没有网格给 `rect`），
   * 但只描一圈亮白轮廓、不画顶点白点 —— 白点是"选中"的操作柄，悬停不该给。
   *
   * 传空对象即整层清空：这就是「移出即消失」。悬停对象已选中时调用方不该再调它 ——
   * 选中轮廓已经在同一个位置上，两条叠着画没有信息量。
   */
  drawHoverOutline(options: {
    edges?: Array<[number, number, number, number]>;
    points?: Array<[number, number]>;
    quad?: Quad2D;
    rect?: [number, number, number, number];
  } = {}): void {
    this.hoverOutline.clear();
    const { edges = [], points = [], quad, rect } = options;
    const px = 1 / (Math.abs(this.hoverOutline.scale.x) || 1);
    // 段数 = 真正描出去的轮廓段（判据用；0 表示画布上什么都没有）
    this.hoverOutlinePrimitives = edges.length + (quad ? 4 : 0) + (rect ? 4 : 0) + (points.length > 0 && edges.length === 0 ? 1 : 0);
    const paint = (g: Graphics) => {
      if (quad) this.handQuad(g, quad, px, 31);
      if (rect) {
        const [x0, y0, x1, y1] = rect;
        const rx = Math.min(x0, x1);
        const ry = Math.min(y0, y1);
        const rw = Math.abs(x1 - x0);
        const rh = Math.abs(y1 - y0);
        this.handRect(g, rx, ry, rx + rw, ry + rh, px, 37);
      }
      for (const [ax, ay, bx, by] of edges) g.moveTo(ax, ay).lineTo(bx, by);
    };
    if (quad || rect || edges.length > 0) {
      this.strokeHand(this.hoverOutline, paint, px, STAGE_HAND.selectSoft, 1.6, 0.98);
    }
  }

  /** 悬停轮廓的渲染证据（headless 判据用）：真正描出的段数 + 图层相机变换。
   *  只读渲染侧真实状态 —— "状态有值但没画" 与 "画错位置" 两类回归都抓得住
   *  （位置就是 §112 抓到的真 bug：`setCamera` 漏了这一层，轮廓会画在原点）。 */
  hoverDebug(): { primitives: number; scale: number; x: number; y: number } {
    return {
      primitives: this.hoverOutlinePrimitives,
      scale: this.hoverOutline.scale.x,
      x: this.hoverOutline.position.x,
      y: this.hoverOutline.position.y,
    };
  }

  private paint(
    items: RenderItem[],
    target: Map<string, SlotMesh>,
    layer: Container,
    keyPrefix: string,
    seen: Set<string> = new Set<string>(),
    hideUnseen = true,
    order?: Mesh[],
  ): void {
    for (const item of items) {
      const key = keyPrefix + item.slot;
      const vertexCount = item.positions.length / 2;
      const IMAGE_INDICES = this.imageIndices;
      const indices = item.kind === 'image' ? IMAGE_INDICES : item.triangles;
      const entry = this.obtainMesh(key, vertexCount, indices as Uint16Array, target, layer);
      seen.add(key);
      // UV 只在源数组换了引用时才归一化并上传：静态网格逐帧重算+重传是掉帧的主因
      const uvStale = entry.uvSource !== item.uvs;
      let normalizedUvs: Float32Array | null = null;
      try {
        if (entry.positionBuffer) {
          (entry.positionBuffer.data as Float32Array).set(item.positions);
          entry.positionBuffer.update();
        }
        if (entry.uvBuffer && uvStale) {
          normalizedUvs = this.normalizedUvs(item.uvs);
          (entry.uvBuffer.data as Float32Array).set(normalizedUvs);
          entry.uvBuffer.update();
          entry.uvSource = item.uvs as Float32Array;
        }
      } catch {
        entry.geometry = new MeshGeometry({
          positions: item.positions,
          uvs: normalizedUvs ?? this.normalizedUvs(item.uvs),
          indices: Uint32Array.from(indices as Uint16Array),
        });
        entry.mesh.geometry = entry.geometry;
        entry.positionBuffer = entry.geometry.getBuffer('aPosition') as Buffer | null;
        entry.uvBuffer = entry.geometry.getBuffer('aUV') as Buffer | null;
        entry.uvSource = item.uvs as Float32Array;
      }
      if (this.texture && entry.mesh.texture !== this.texture) entry.mesh.texture = this.texture;
      if (entry.mesh.alpha !== item.alpha) entry.mesh.alpha = item.alpha;
      // official slot 混合模式（语料里 107 处全部是 "add"）
      if (item.darkTint) {
        const filter = entry.tintFilter ??= new ColorMatrixFilter();
        const channels = (color: number) => [((color >> 16) & 255) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255];
        const [r, g, b] = channels(item.tint);
        const [dr, dg, db] = channels(item.darkTint);
        filter.matrix = [r - dr, 0, 0, 0, dr, 0, g - dg, 0, 0, dg, 0, 0, b - db, 0, db, 0, 0, 0, 1, 0];
        filter.blendMode = item.blend as never;
        entry.mesh.tint = 0xffffff;
        entry.mesh.blendMode = 'normal';
        if (!entry.mesh.filters?.length) entry.mesh.filters = [filter];
      } else {
        if (entry.mesh.filters?.length) entry.mesh.filters = null;
        entry.mesh.tint = item.tint;
        entry.mesh.blendMode = item.blend as never;
      }
      entry.mesh.visible = true;
      order?.push(entry.mesh);
    }
    if (hideUnseen) {
      for (const [key, entry] of target) {
        if (!seen.has(key)) entry.mesh.visible = false;
      }
    }
  }

  render(): void {
    if (!this.initialized || this.destroyed) return;
    this.app.renderer.render(this.app.stage);
  }


  destroy(): void {
    try {
      for (const entry of this.meshes.values()) { entry.tintFilter?.destroy(); entry.mesh.destroy(); }
      this.meshes.clear();
      for (const entry of this.ghostMeshes.values()) { entry.tintFilter?.destroy(); entry.mesh.destroy(); }
      this.ghostMeshes.clear();
      this.hoverOutlinePrimitives = 0;
      if (this.initialized) {
        const canvas = this.app.canvas as HTMLCanvasElement | undefined;
        this.app.destroy(false, { children: true });
        if (canvas?.parentElement) canvas.parentElement.removeChild(canvas);
      }
    } catch {
      // renderer may have been torn down before init() resolved (React StrictMode)
    }
    this.destroyed = true;
    this.initialized = false;
  }
}
export function hexToCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}

/** SVG 颜色字面量（如 `#aeaeae`）→ 0xRRGGBB */
export function hexToNum(hex: string): number {
  return Number.parseInt(hex.replace('#', ''), 16) || 0;
}








