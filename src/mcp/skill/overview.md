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
