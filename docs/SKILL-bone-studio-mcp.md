---
name: bonestudio-mcp
description: >-
  BoneStudio 2D 骨骼动画 MCP 2.0 工作指南（DragonBones 5.5 / Spine 4.2）。注意：MCP 2.0 已将该指南内置（initialize instructions + skill_guide 工具 + bonestudio://skill/* 资源 + 内置 Prompts），接入 MCP 后即可直接使用，无需单独安装本文件。
---

# BoneStudio 骨骼动画指南 · 总览

BoneStudio 是 DragonBones 兼容的 2D 骨骼动画编辑器。本 MCP server 直接驱动编辑内核：建工程、导入素材、骨骼/插槽/网格/权重、关键帧、无头渲染、导出 Spine 4.2 / DragonBones，并把工程写进工作区，让正在运行的编辑器实时显示同一份数据。

这份指南**内置在 MCP 里**，不需要另装 Skill。随时调用 `skill_guide { topic }` 或读取资源 `bonestudio://skill/<topic>` 取对应章节。

## 怎么读这份指南

- **硬事实**（标 ⚙️）：坐标系、原点、关键帧语义、旋转展开规则等 API 行为。违背会直接出错，照着用。
- **经验与起点**（标 💡）：拆件、层级、网格密度、动作幅度、画风……都是过往作品里好用的做法，**不是规定**。角色设计、风格、节奏由你判断；有更好的想法就大胆偏离，用渲染结果说话。

## 最小工作循环

1. `session_set { name, task }`：登记你是谁、在做什么（编辑器「AI 协作」按这个名字显示你）。
2. 打开或新建工程：`project_new` / `project_open`（要改用户正在看的工程，先 `editor_tabs` 或 `project_open { activeTab: true }`）/ `project_import`。
3. 素材 → 骨骼 → 插槽挂骨 → （可选）网格与权重 → 动画关键帧。
4. **看图**：`render_frame` / `render_animation` 输出 PNG 后亲自打开看。动作好不好以你看到的画面为准，不要只看数字。
5. 导出：`spine_export`（自带 spine-core 对拍）/ `dragonbones_export`。
6. 本轮改完 `session_release`，把编辑权还给用户。

## 交互调用 vs 批量脚本

- 少量、探索式修改：直接调 MCP 工具。
- 从零建整副骨架、写上百个关键帧：写一个 Node `.mjs` 脚本，导入 `<repo>/tools/mcp-client.mjs` 的 `startMcp`，在同一个 stdio 会话里一次跑完（同一会话自动保持写锁，通常几秒完成）。

```js
import { startMcp } from 'file:///C:/path/to/bone-studio/tools/mcp-client.mjs';
const mcp = await startMcp({ BONESTUDIO_PROJECTS: 'C:/path/to/bone-studio/projects' });
try {
  await mcp.call('session_set', { name: 'My Agent', task: '角色动画' });
  await mcp.call('project_new', { name: 'my-character' });
  // layers_add → bone_create → slot_update → mesh/weights → animation_create / bone_keys
  // render_frame / render_animation → 看图 → 调整 → spine_export
  await mcp.call('project_save', {});
} finally { mcp.close(); }
```

⚙️ Windows 下用 ESM `import` 本地绝对路径必须写 `file:///` 前缀，否则报 `ERR_UNSUPPORTED_ESM_URL_SCHEME`。

## 环境

- AI 工作区：`<repo>/projects/<name>`（环境变量 `BONESTUDIO_PROJECTS` 可改）。工程会出现在编辑器欢迎页「AI 工程」分区。
- 实时预览：仓库里 `npm run dev`，或桌面版；`editor_url` 会让编辑器打开/聚焦当前工程。
- 工具参数以 `tools/list` 返回的 `inputSchema` 为准，本指南不重复罗列。

## 写锁（多 agent 协作）⚙️

- 第一次写某个工作区工程时自动取得写锁，会话存活期间持续续期；约 15 秒无写入或进程退出后释放。
- 写工具碰到别的会话锁住的工程会报「正被 <名字> 编辑」。不要硬重试：换工程、`project_save { name: "<新名>" }` 另存一份再改，或只做读取/渲染（不受锁限制）。

## 章节索引

| topic | 内容 |
|---|---|
| `coordinates` | ⚙️ 坐标系、`layers_add` 原点、局部矩阵、关键帧增量、360° 旋转、IK 公式 |
| `rigging` | 骨骼拓扑、关节重叠、绘制顺序（含一份人形参考表） |
| `mesh` | 刚体 vs 网格、`weights_auto` 用法、关节焊接与轮廓贴合 |
| `animation` | 动作设计思路、循环、曲线、二级动作 |
| `art` | 部件从哪来：程序化 SVG、AI 生图、已有 PNG；光栅化常见坑 |
| `reskin` | 多皮肤、AI 换皮路线、修图图层 |
| `verify` | 看图自检与导出校验 |
| `examples` | 仓库内置的完整参考工程与脚本 |

---

# 坐标、矩阵与关键帧（⚙️ 硬事实）

这一章都是 API 行为，算错就会错位。公式可直接复制。

## 1. 坐标系

- 世界坐标：`x` 向右、`y` **向下**为正，角度**顺时针**为正（度）。
- 导出 Spine 时导出器自动翻转 Y 轴与角度，**不要自己取反**。

## 2. `layers_add` 的世界原点

`layers_add` 把世界原点 `(0,0)` 放在**画布底边中点** `(canvasWidth/2, canvasHeight)`。图层左上角 `(left, top)`、尺寸 `(w, h)` 时，图片中心的世界坐标：

```js
const OX = canvasWidth / 2, OY = canvasHeight;   // OY 是画布高，不是“地面线”
const worldX = left + w / 2 - OX;
const worldY = top  + h / 2 - OY;
```

建骨骼时关节像素 `(cx, cy)` 也要用**同一个原点**换算：`(cx - OX, cy - OY)`。原点不一致是“骨架整体偏离图片”的头号原因。

## 3. 零偏移挂骨：`layers_add` → `bone_create` → `slot_update`

1. `layers_add` 先把所有图层挂在 `root` 上，图片精确落在画布位置。
2. 父在前、子在后依次 `bone_create`（父骨骼必须已存在）。
3. `slot_update { slot, bone, zIndex? }` 改挂到目标骨骼：内部会把显示对象的局部变换反算到新父骨骼，**画面上纹丝不动**。

这条顺序免去了手算贴图局部偏移；你也可以用 `image_add` 直接给相对骨骼的 `x/y`，只要自己算对。

## 4. 骨骼局部变换

骨骼从局部 `(0,0)` 沿 `+x` 画到 `(length,0)`。由起点 `(cx,cy)`、终点 `(tx,ty)`（画布像素）和父骨骼世界矩阵 `P` 求局部变换：

```js
const RAD = Math.PI / 180, DEG = 180 / Math.PI;
const matFrom = (x, y, deg) => { const r = deg * RAD; return [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), x, y]; };
const mulMat = (A, B) => [
  A[0]*B[0] + A[2]*B[1], A[1]*B[0] + A[3]*B[1],
  A[0]*B[2] + A[2]*B[3], A[1]*B[2] + A[3]*B[3],
  A[0]*B[4] + A[2]*B[5] + A[4], A[1]*B[4] + A[3]*B[5] + A[5],
];
const invMat = (M) => { const det = M[0]*M[3] - M[1]*M[2];
  const a = M[3]/det, b = -M[1]/det, c = -M[2]/det, d = M[0]/det;
  return [a, b, c, d, -(a*M[4] + c*M[5]), -(b*M[4] + d*M[5])]; };

function boneLocal(from, to, parentWorld, OX, OY) {
  const wx = from[0] - OX, wy = from[1] - OY, ex = to[0] - OX, ey = to[1] - OY;
  const worldDeg = Math.atan2(ey - wy, ex - wx) * DEG;
  const W = matFrom(wx, wy, worldDeg);
  const L = mulMat(invMat(parentWorld), W);
  const deg = Math.atan2(L[1], L[0]) * DEG;
  return { length: Math.round(Math.hypot(ex - wx, ey - wy)), world: W, worldDeg,
           transform: { x: +L[4].toFixed(2), y: +L[5].toFixed(2), skX: +deg.toFixed(2), skY: +deg.toFixed(2) } };
}
// root 的世界矩阵是单位阵 matFrom(0, 0, 0)
```

把关节表 `J` 与父子表放在脚本里循环调用 `bone_create { name, parent, length, transform }` 即可；`bone_create` 也接受顶层 `x, y, rotation`。

## 5. 关键帧是“相对绑定姿态的增量”

- `bone_key` / `bone_keys` 的 `rotate / x / y / scaleX / scaleY` 叠加在 setup 姿态上；setup 姿态本身就是全 0。
- `x, y` 在**父骨骼局部坐标系**里。挂在 `root`（或 0° 骨骼）下的骨骼，`x/y` 增量就等于世界像素位移 —— 需要整体平移的部件（重心、车架、地面接触点）放这类骨骼下最省心。
- 已知某帧骨骼 B 的目标世界角 `worldB` 与父骨骼 P 的世界角 `worldP`：

```js
const rotateKey = (worldB - bindWorldB) - (worldP - bindWorldP);
```

## 6. 连续旋转（车轮、齿轮、螺旋桨）

旋转时间轴在相邻两帧之间走**最短路径**（差值归一化到 ±180°）：

- 只打 `0` 与 `360` 两帧 → 差值为 0，不转。
- 步长恰好 180° → 方向不确定，会抖或反转。
- 做法：相邻关键帧步长 **< 180°**（如每 2 帧 30°~45°）。
- 子部件要随父公转但保持朝向（踏板）：子骨骼打相反的 `rotate`。

## 7. 解析双骨 IK（烘焙到关键帧）

手握把手、脚踩踏板/地面时，用余弦定理逐帧求上下段世界角，再按第 5 节公式转成 `rotate` 写入，末端零漂移；也可以用 `ik_set` 建运行时 IK 约束（导出 Spine 为 ik 约束）。

```js
function solve2BoneIK(rx, ry, tx, ty, L1, L2, bend = 1) {
  const dx = tx - rx, dy = ty - ry;
  const d = Math.max(Math.abs(L1 - L2) + 0.01, Math.min(L1 + L2 - 0.01, Math.hypot(dx, dy)));
  const cosA = Math.max(-1, Math.min(1, (L1*L1 + d*d - L2*L2) / (2 * L1 * d)));
  const a1 = Math.atan2(dy, dx) + bend * Math.acos(cosA);
  const mx = rx + L1 * Math.cos(a1), my = ry + L1 * Math.sin(a1);
  return { upperWorldDeg: a1 * 180 / Math.PI, lowerWorldDeg: Math.atan2(ty - my, tx - mx) * 180 / Math.PI, midX: mx, midY: my };
}
```

`L1/L2` 用建骨时关节间的实际距离；setup 帧的目标点取绑定姿态的关节坐标，这样第 0 帧算出的增量恰好为 0。

---

# 骨骼、关节与绘制顺序（💡 经验与起点）

下面是做过的角色里反复验证有效的思路。它们解释“为什么”，具体怎么拆、拆几段、层级怎么排，按你的角色设计决定。

## 骨骼拓扑

- 骨骼服务于“哪些部分要独立运动”。人形常见链：`root → hip → torso → neck → head`、`torso → arm_upper → arm_lower (→ hand)`、`hip → thigh → shin → foot`；机械、软体、四足、飘带、尾巴各有各的结构，不必套人形。
- 需要整体平移/挤压的根部件（重心、接地点）用 0° 朝向的骨骼，`x/y/scale` 关键帧与画面方向一一对应，写动画更直观。
- 想让头部能独立俯仰而不挤压领口时，单独的脖子段很好用；Q 版、软体或戴高领的设计可以没有。
- 用关节表 + 父子表在脚本里批量建骨（公式见 `coordinates`），比手算可靠，也方便以后整体调比例。

## 关节处的重叠

相邻两段绕同一关节旋转时，如果两端都是平直切口，一转就会露出三角缺口。常用解法（任选、可组合）：

- 两段都以关节点为圆心画圆弧端头，重叠区随任意角度保持连续。半径大约取肢体宽度的一半左右，粗细不同的肢体自然不同。
- 让上层部件（袖口、护甲、衣摆、毛发）盖住下层切口。
- 用加权网格把关节两侧焊在一起（见 `mesh` 的 `weld_joints`）。
- 风格化设计里，可见的球关节、机械铰链本身也可以是一种美术选择。

## 绘制顺序（zIndex）

`zIndex` 0 在最底。排序的本质是回答：**每个关节切口由谁来盖住？** 几条常用的“夹心”关系：

- 头 > 脖子，衣领/躯干 > 脖子下端：两端切口都被盖住。
- 3/4 侧面：远侧肢体在躯干后，近侧大臂在躯干前（肩部轮廓盖住肩窝）。
- 衣摆/甲裙压在近侧大腿根上，抬腿时盖住髋部切口。
- 握持：前臂/手掌包在武器柄外层。

动作中途需要换层（转身、手绕到身后）时用 `draw_order_key` 在指定帧改顺序，不必让一套顺序硬撑全片。

### 参考：一个 3/4 侧面人形的排序

仅作起点，按你的部件增删、换序：

| z | 插槽 | 说明 |
|---|---|---|
| 0 | ground_shadow | 地面投影 |
| 1–2 | cape_back / quiver_back | 背后的披风、箭袋、刀鞘 |
| 3–5 | thigh_r / shin_r / foot_r | 远侧腿 |
| 6–7 | arm_upper_l / arm_lower_l | 远侧臂 |
| 8–10 | thigh_l / shin_l / foot_l | 近侧腿 |
| 11 | neck | 脖子 |
| 12 | torso | 躯干（领口盖脖子，下摆盖大腿根） |
| 13 | hair_back | 脑后头发 |
| 14–15 | head / hat | 头部、头饰 |
| 16 | arm_upper_r | 近侧大臂 |
| 17 | weapon | 武器 |
| 18 | arm_lower_r | 近侧前臂与手 |
| 19+ | fx | 特效（可默认 `attachment: ""` 隐藏，用 `slot_key` 显示） |

## 常见症状 → 排查方向

| 现象 | 多半是 |
|---|---|
| 骨骼都堆在脚底、一播放全身乱飞 | `bone_create` 没传变换，或原点没用 `(canvasW/2, canvasH)` |
| 关节转动时露缺口 | 端头没有重叠，或该盖住切口的部件 zIndex 不够高 |
| 脖子像贴在胸口上 | 脖子层级高于躯干/头发 |
| 武器“悬浮”在手外 | 手/前臂层级低于武器，或武器骨骼不在手心 |

---

# 网格与蒙皮权重

## ⚙️ 工具行为

- `mesh_create { slot, cols, rows }`：把图片显示对象转成 `cols × rows` 均匀矩形网格（轮廓顶点在前）。
- `mesh_auto { slot, density?, interior?, padding?, tolerance? }`：**自动生成网格**（与编辑器「编辑网格 → 自动生成」同源）：按贴图 Alpha 通道追踪轮廓（`density` 1~5，默认 3）、可选生成六角交错内部控制点（`interior`，默认 `true`）、轮廓外扩 `padding`（默认 `1.5` px，避免半透明抗锯齿边缘被裁切）并做约束 Delaunay 三角剖分。支持图片或已有网格（重新生成会清空旧权重与该槽位 FFD 轨道，保持世界位置不变，可 `history_undo` 撤销）。
- `weights_auto { slot, bones, maxInfluences?, falloff? }`：按**绑定姿态**下顶点到骨骼线段的距离计算权重。所以要在骨骼都放到正确位置**之后**再调；骨骼还堆在原点时算出来的权重没有意义。
- `bones` 里的每根骨骼都会“拉”顶点。传进一根静止骨骼（如 `root`）会把附近顶点钉住 —— 想要的就是钉住时没问题，否则只传真正驱动这块布料/肉体的骨骼。
- `weights_set` 精修单个顶点；`weld_joints` 在关节处做贴图延伸或权重平滑；`fit_contour` / `snap_to_reference` 让部件贴合参考图轮廓；`mesh_stretch`、`region_erase` 用于补洞和做重叠。
- **网格顶点变形动画（FFD）**：`ffd_key` / `ffd_keys` / `ffd_get` 直接给网格打顶点关键帧（骨骼不动、只动局部顶点，例如耳朵/头发/脸颊局部摆动）。
  - 先用 `mesh_detail { slot }` 查 `vertexCount`（顶点数 `N`）与顶点索引顺序；`ffd_key` 的 `vertices` 是**相对绑定网格顶点的局部坐标偏移增量** `[dx0, dy0, dx1, dy1, ...]`（单位像素，y 向下）：未加权网格在父骨骼局部坐标系，加权网格（经 `weights_auto`）在绑定顶点空间（再随权重骨骼一起变换）。
  - **省略 `offset`**：`vertices` 长度必须严格等于 `N × 2`（否则显式报错并提示期望长度）。
  - **显式传 `offset`**：表示从浮点坐标轴下标 `offset`（顶点 `i` 从 `i × 2` 开始）覆盖连续子区间，窗口外分量为 `0`，且 `offset + vertices.length <= N × 2`。
  - 若该网格需要蒙皮，请先完成 `mesh_create` → `weights_auto`，再写 `ffd_key`（重跑 `mesh_create` 会清理该槽位旧 FFD 轨道）。
  - 导出说明：DragonBones JSON 与 `.dbbin` 原生保留 FFD 轨道；当前 `spine_export`（Spine 4.x）暂未导出 FFD deform 轨道。

## 💡 刚体还是网格？

问自己：这个部件在动作里**应该弯吗**？

- 不该弯（头、硬质武器、盔甲片、机械件）：刚体插槽最干净，挂单根骨骼即可。
- 该弯、该飘、该挤压（披风、长袍下摆、头发、尾巴、软体、肚子）：网格 + 多骨权重。
- 关节处想要连续的皮肤/布料过渡：两侧都做网格，再用 `weld_joints { mode: "weights" }` 焊接。

网格密度跟着变形复杂度走：只是整体弯曲，`3×3`~`4×4` 足够；需要 S 形波动或软体挤压，可以到 `5×4`~`6×6`。太密只会让权重更难控制。

### 过往作品里的组合（参考）

| 部件 | 网格 | weights_auto.bones | falloff |
|---|---|---|---|
| 披风 | 5×4 / 4×3 | torso + cape_root/mid/tip | 2.0 |
| 长袍下摆 | 4×4 | hip + 左右大腿 | 1.8 |
| 史莱姆腔体 | 6×6 | body_base/mid/top + 左右脸颊 | 1.65 |

## 💡 骨骼链动画的累加

子骨骼继承父骨骼旋转，多节链的 `rotate` 会逐级累加。想要柔和的 S 形飘动，通常让各节同向、逐节递减，并让末节比根节滞后一两帧；先给小幅度渲染看效果，再往上加，比一开始就打大角度更容易收敛。

## 💡 软体角色

- 把根骨骼放在**接地点**，`scaleY` 压扁时底面贴地不悬空。
- 体积感：压扁时横向放大、拉伸时横向收窄（`scaleX ≈ 1 / scaleY` 是个好起点，夸张风格可以超出）。
- 父骨骼被大幅压扁时，挂在下面的刚性小部件（眼睛、宝石、帽子）也会被压扁；如果你希望它们保持比例，在同帧给它们打反向缩放补偿。
- 内部部件（气泡、晶核）相对外壳滞后几帧，果冻感立刻出来。

---

# 动画与表演

## ⚙️ 工具事实

- `project_new` 自带一个 `idle` 动画。要改它用 `animation_update { animation: "idle", duration, playTimes }`；再 `animation_create { name: "idle" }` 会得到重名的 `idle_1`。
- `duration` 单位是帧，帧率取工程设置（`project_new` 默认 24fps，可用 `frameRate` 改）。
- `playTimes: 0` 无限循环，`1` 播一次。编辑器里预览一次性动作时，循环播放更方便观察；交付时按用途设定即可。
- 关键帧补间 `easing`：`"linear"`、`"stepped"`、数字，或三次贝塞尔 `[x1, y1, x2, y2]`。
- `bone_keys` 一次写一批骨骼关键帧且只同步一次；`ffd_keys` 一次写一批网格顶点变形（FFD）关键帧，共用一次撤销快照且只同步一次。
- 其它时间轴：`slot_key`（颜色/透明度、换图、隐藏）、`ffd_key` / `ffd_keys` / `ffd_get`（网格顶点变形动画，偏移增量语义详见 `mesh` 章节）、`draw_order_key`（中途换层）、`event_key`（事件/音效）。

## 💡 怎么把动作做“活”

这些是动画原理的提醒，不是配方。节奏、幅度、风格由你根据角色性格与用途决定。

- **先姿势，后中间帧**：先定关键姿势（预备 → 发力 → 收势），渲染看剪影是否一眼读得懂，再补过渡。
- **预备与跟随**：大动作前反向蓄力；动作结束后，头发、披风、尾巴、武器穗继续晃一下再停。
- **重叠与错峰**：身体各部分不要同帧到位。根先动、末梢后到，差一两帧就有重量感。
- **缓入缓出**：大多数运动两端慢中间快；撞击、落地用急停（`stepped` 或陡峭曲线）制造力度。
- **重心与接地**：走跑跳时重心有起伏；接触地面的脚在接触期内不应滑动（需要时用 IK 烘焙，见 `coordinates`）。
- **夸张**：游戏动画常常比真实更夸张，挤压拉伸、超出范围的挥动都可以，前提是画面读得清。
- **循环**：循环动画首尾姿态一致；周期性运动（呼吸、飘动）用正弦函数生成关键帧很顺滑，相位错开就是二级动作。

## 💡 写关键帧的套路

- 用脚本按函数生成：`rotate = A * Math.sin(2π * f / N + phase)`，不同部件不同振幅与相位。
- 需要末端精确落点（握把手、踩踏板、脚踩地）时逐帧求 IK 再写 `rotate`。
- 先写少量关键帧 → `render_animation` 联系表看整体 → 再细化，比一次写满后调整更省事。
- 特效（剑气、法球、尘土）作为独立插槽，默认隐藏，用 `slot_key` 在合适的帧显示，用颜色 `aM` 做淡入淡出。

---

# 美术部件：从哪来、怎么切

## 💡 部件来源随你选

- **已有分层素材**：PSD 导出的 PNG、`layers.json`、DragonBones/Spine 目录 → `project_import` 或 `layers_add`。
- **AI 生图**：先生成完整角色，再拆件/补遮挡区域；或按部件分别生成。换皮流程见 `reskin`。
- **程序化绘制**：SVG、Canvas、Python（PIL / cairo / pymupdf）等任何你顺手的方式。
- **混合**：程序化画结构、AI 补质感，或反过来。

画风（扁平、赛璐璐、厚涂、像素、线稿……）由需求和你的判断决定。经验上，部件比例与轮廓越接近最终想要的样子，后续动画与换皮的上限越高；但一个快速几何原型用来先验证骨骼和动作，也完全合理。

## 💡 统一画布设计 setup 姿态

- 所有部件和关节坐标放在同一张画布坐标系里设计，导入时用 `layers_add { canvasWidth, canvasHeight }`，坐标天然对齐（原点规则见 `coordinates`）。
- setup（绑定）姿态会用作编辑器缩略图，也是关键帧增量与权重计算的基准。选一个能代表角色、关节都看得清的姿态。

## 💡 切图

- 不要手猜裁剪框：把每个部件单独渲染到整张透明画布上，取非透明包围盒（PIL `getbbox()`）再外扩几像素作为 `(left, top, width, height)`，可避免描边被裁。
- 检查每张 PNG 最外圈像素 alpha 是否为 0，可以快速发现裁切。
- 输出一份清单（name / file / left / top / width / height / bone / zIndex），后面脚本直接读它建插槽。
- 被遮挡的部分要画出来：关节重叠区、衣摆下的大腿根、头发下的后脑。动起来时这些地方都会露出。

## ⚙️ 光栅化常见坑（事实）

- **pymupdf 渲染 SVG 渐变**：`fill="url(#grad)"` 会被画成纯黑。要么把渐变解析成显式色块/多层路径，要么换用支持渐变的渲染器（如 cairosvg、浏览器）。
- **pymupdf 半透明输出是预乘 alpha**：`get_pixmap(alpha=True)` 的 RGB 已乘过 A，直接存会发灰发暗。反预乘：

  ```python
  raw = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, 4).astype(np.float32)
  a = raw[..., 3:4]
  raw[..., :3] = np.where(a > 0, np.clip(raw[..., :3] * 255.0 / np.maximum(a, 1.0), 0, 255), 0)
  ```

- **对透明图做模糊出黑边**：直接对非预乘 RGBA 做 `GaussianBlur`，透明像素的黑色 RGB 会渗进边缘。辉光效果改为只模糊 alpha 通道，再与纯色层合成。

## 💡 半透明与特效部件

半透明生物或材质按纵深拆层（后壁 → 内部悬浮物 → 主体 → 高光），动画时让内部层相对外壳有滞后或视差，立体感会好很多。发光特效单独成插槽，可用 `blendMode: "add"`。

---

# 多皮肤、AI 换皮与修图图层

## ⚙️ 皮肤工具

- `skin_list` / `skin_set { name }`：列出、切换皮肤（默认皮肤传 `""`）。之后的渲染使用当前皮肤。
- `skin_clone { name, from? }`：深拷贝一套皮肤（网格顶点、UV、权重、局部变换全保留）并切过去。
- `region_swap { slot, file, skin?, display?, keepSize? }`：只换某插槽的贴图，不动骨骼、网格、权重和动画。非默认皮肤会分配独立图集区域，不覆盖原图；`keepSize: true`（默认）把新图缩放到原区域尺寸，UV 与变换保持兼容。
- 换皮的标准组合：`skin_clone` → 逐插槽 `region_swap` → 渲染检查。

## 💡 AI 换皮的两条路线

| 路线 | 做法 | 适合 |
|---|---|---|
| A 整图重绘 + 投影采样 | AI 按 setup 姿态重绘整只角色 → 轮廓 IoU 配准回原画布 → 每个部件按包围盒采样新颜色，alpha 沿用原部件 | 道具/机械，或动作幅度不大的角色；流程短、光影连续 |
| B 部件图版 | 把全部部件平铺成图版（配一张完整角色做风格锚点）一起交给模型逐格重绘 → 逐格抠图配准，沿用原 alpha | 动作幅度大、需要“转起来也对”的角色 |

也可以逐部件单独 img2img，或者干脆让 AI 重画一套全新部件后重新绑定——取决于你想保留多少原设计。

参考脚本：`examples/mcp-reskin/`（make_sheet / extract_sheet / project_texture / apply_reskin）。

## 💡 过往踩过的点（按需参考）

- 渲染参考图时用纯色背景、不带骨骼叠加，方便抠图。
- 底座若画了显式的关节圆盘/铆钉，AI 往往会原样画回来，显得像木偶；不想要这种效果时先出一版无关节描边的参考图。
- 二值 mask 配准用矩初始化 + 坐标下降最大化 IoU 比较稳；`cv2.findTransformECC` 在二值图上常不收敛。
- 部件边缘采样到背景色会出白边：先把主体颜色向外膨胀若干像素再采样。
- 部件图版路线容易出现肢体末端浅色毛边（“白圈”）：边缘环带的亮色钳制、向部件中值色混合都有效。
- 地面投影一类的插槽通常保留原图更自然。
- 粗深色描边 + AI 再画一遍描边容易显得像贴纸；想要厚涂/水彩感时底座描边宜细、宜贴近本体色。

## ⚙️ 修图图层（局部补全）

用于整图换皮后某个部件采进了别的肢体纹理等局部问题。图层保存在工作区工程的 `paint_layers.json`，导出时使用烘焙后的图集。坐标都是**部件贴图像素**。

1. `paint_inspect { slot, outDir? }`：看尺寸与已有图层，`outDir` 导出原图/合成图/各层，先看图再动手。
2. `paint_layer_add { slot, file, x?, y?, mask?: "full"|"empty" }`：导入外部生成的透明 PNG 补丁；从 `mask: "empty"` 开始只刷出需要的区域最可控。
3. `paint_mask_stroke { slot, layer, points, radius, mode: "reveal"|"erase", feather? }`：折线笔刷显露/隐藏补丁。
4. `paint_layer_update`：位置、缩放、旋转、不透明度、顺序；`fillTransparent: true` 把补丁颜色外推到透明处，防止旧贴图透出。
5. `paint_preview { slot, partOut, frameOut?, animation?, frame? }`：未烘焙预览，检查极限帧。
6. `paint_bake { slot }`：烘焙到当前皮肤的独立图集区域；源图与图层仍保留，可反复修改再烘焙。默认锁定原 alpha，不改变轮廓与关节。

修图图层不会新建骨骼或插槽：独立运动的部件不要烘焙进同一张贴图。

---

# 看图自检与导出

数字只能说明“没报错”，好不好看要亲眼看。每完成一轮有意义的修改，渲染出来打开看一眼。

## 常用渲染

- 绑定检查：`render_frame { setup: true, bones: "on", out }` —— 骨骼是否落在部件的旋转轴心、有没有整体偏移。
- 动作联系表：`render_animation { animation, format: "sheet", step, columns, out }` —— 一张图看完整段动作。
- 单帧细看：`render_frame { animation, frame, out }`，可配合 `trim` 裁到内容、`bounds` 固定取景做前后对比。
- 动图：`render_animation { format: "gif" | "mp4" }`（mp4 需要 ffmpeg）。
- 编辑器里看：`editor_url { animation, play: true }` 让正在运行的 BoneStudio 打开当前工程；`editor_screenshot` 可无头截图编辑器画面。

## 看什么（按作品挑重点）

- 关节在极限姿态是否连续、没有缺口或穿帮。
- 遮挡层级是否符合空间关系，换层时机是否自然。
- 接触点（手握、脚踩、坐姿）是否稳定，不滑不飘。
- 旋转件方向与速度是否正确，没有半途反转。
- 循环动画首尾是否无缝。
- 剪影是否一眼读得懂动作意图，节奏是否有轻重。

不满意就回去改关键帧或部件，再渲染 —— 迭代几轮是常态。

## 导出

- `spine_export { outDir, version?: "4.2" | "4.1" | "3.6" }`：默认用官方 spine-core 4.2 运行时加载并逐帧对拍，返回 `validation`。`validation.ok` 为 true、顶点误差在 1px 内说明导出与编辑器一致；不一致时把返回的信息当线索排查（曲线类型可试 `curves: "bake"`）。
- `dragonbones_export { outDir }`：DragonBones 5.5 `*_ske.json` + `*_tex.json` + `*_tex.png`。
- `project_save` 把工程保存到工作区并开启自动同步；完成后 `session_release`。

---

# 内置参考工程

仓库 `examples/mcp-demos/<name>/` 里有几套完整作品：部件生成脚本、坐标清单 `layers_manifest.json`、`svg/` 与 `png/` 部件、以及一次跑完建骨+动画+导出的 MCP 构建脚本。它们展示**一种**做法，供你借鉴结构与技巧——不是需要复刻的模板。

可通过资源模板 `bonestudio://examples/{demo}/{file}` 直接读取脚本与清单（或 `skill_guide { topic: "examples" }` 查看当前可用的文件列表）。

| demo | 看点 | 主要文件 |
|---|---|---|
| `pelican-bicycle` | 机械联动、踏板圆周运动 + 解析 IK、披风网格 | `generate_svg_parts.py`、`build_pelican_mcp.mjs` |
| `archer-2d` | 远程角色、弓臂弯曲与弓弦回弹、抛物线箭矢 | `generate_archer_svg.py`、`build_archer_mcp.mjs` |
| `samurai-2d` | 近战角色、防穿帮拆件、alpha 辉光剑气 | `generate_samurai_svg.py`、`build_samurai_mcp.mjs` |
| `slime-2d` | 非人形半透明软体、6×6 网格、挤压拉伸与融化 | `generate_slime_svg.py`、`build_slime_mcp.mjs` |
| `kunge-basketball` | 运球、球体轨迹与角色配合 | `generate_kunge_svg.py`、`build_kunge_mcp.mjs` |

另有 `examples/mcp-reskin/`：AI 换皮的图版制作、抠图配准与 `region_swap` 落地脚本。

借鉴时可以只取需要的部分：比如只用它的“关节表 → 批量建骨”结构，配上完全不同的角色和动作。
