# BoneStudio

Windows 上的 2D 骨骼动画编辑器。支持 DragonBones 5.x 骨架、图集、`.dbbin` 和 `.dbproj`，也能打开 Spine 3.8、4.2、4.3 的 JSON 骨架，以及 Spine 4.2 / 4.3 的 `.skel` 二进制（遇到未覆盖的冷门字段时会提示改用 JSON）。舞台、时间轴和曲线都在一个窗口里，兼容工程可通过内置 MCP 继续编辑。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/ahao0150/bone-studio)](https://github.com/ahao0150/bone-studio/releases/latest)

> 本项目是独立实现，与 DragonBones、Egret、Esoteric Software 及其维护方没有关联，也没有得到背书。
> 仓库里没有官方源码、官方运行时、官方示例或反编译产物。
> 格式依据公开发布的文档和开源实现，清单见 [`docs/OSS-REFERENCES.md`](docs/OSS-REFERENCES.md)。

## 下载

Windows 安装包：[BoneStudio-Setup-1.4.0-x64.exe](https://github.com/ahao0150/bone-studio/releases/download/v1.4.0/BoneStudio-Setup-1.4.0-x64.exe)（116.9 MB）

支持自动更新的 Windows 安装版可在「帮助 → 检查更新」中点击「立即更新」。安装包下载并校验后会覆盖安装并重新打开 BoneStudio。如果有未保存的工程，可以取消退出，保存后再点「重启并安装」。从旧版升级时，首次需要手动安装一个支持自动更新的版本。网页版和免安装版可从 Releases 手动下载。

| 项 | 值 |
|---|---|
| 系统 | Windows 10 / 11 x64 |
| 大小 | 122,593,487 字节 |
| SHA256 | `e3c20a2667dc195b04e752c39b1ba8a56d2b9af5944bbdf6d439bc13bbf8a89b` |

装好打开就是编辑器，不需要另外装 Node。源码构建见 [从源码运行](#从源码运行)。

## 打开之后

### 界面外观

整体是冷灰面的工具风界面，两套配色：浅色是扁平效率风（白面板、细边框、蓝色强调），深色是专业深色工具风（深灰分层、低饱和线、蓝色强调）。默认**跟随系统亮暗**，也可以在 **文件 → 偏好设置 → 界面主题** 里固定深色或固定浅色；切换只换配色，布局和面板位置不变。舞台默认铺随主题的棋盘底（底部下拉可切灰底或工程自带的文档背景色），数值和快捷键用等宽字体。

### 欢迎页

![BoneStudio 欢迎页（深色主题）：内置示例和右上角的 AI · MCP 入口](docs/screenshot-theme-dark-welcome.png)

欢迎页列出本机项目和内置示例。工程写在本机目录里；新建项目、打开文件夹和切换工作区都在欢迎页的动作按钮里。右上角 **AI · MCP** 进入服务中心。

五个内置示例可以直接打开：

| 工程 | 看什么 |
|---|---|
| `slime-2d` | 软体挤压、多表情切换 |
| `pelican-bicycle` | 连杆和双骨 IK |
| `archer-2d` | 拉弓、瞄准和多段动作 |
| `samurai-2d` | 近战角色和武器挂点 |
| `kunge-basketball` | 运球、行走和跳跃 |

### 动画制作

![动画制作（浅色主题）：舞台、属性、曲线、场景树、动画列表和时间轴](docs/screenshot-theme-light-editor.png)

顶栏在 **骨架装配** 和 **动画制作** 之间切换。

- 左侧是属性和曲线编辑器，关键帧的缓动在这里改。
- 中间是舞台：标尺、随主题亮暗的棋盘底（底部可切灰底 / 文档背景色）、选中后的移动 / 旋转 / 缩放拨杆。
- 右侧是场景树和动画列表。
- 底部是时间轴：按骨骼分行，关键帧可以框选、拖动和复制。

播放、循环和帧率在时间轴右侧。状态栏会显示缩放、对象数、帧时间和当前帧率。

下面是 `kunge-basketball` 里一段跳跃循环拆成的联系表。球留在身体侧面，落地时身体压低，再回到站立。

![kunge-basketball 跳跃循环联系表](docs/screenshot-kunge-jump-sheet.png)

### 把工程交给 AI

![AI 对话面板：右侧停靠，可接 DeepSeek、OpenAI、Claude、Gemini、OpenRouter、Ollama 或自定义 OpenAI 兼容端点](docs/screenshot-ai-agent-dock.png)

编辑器右侧轨道上的 **AI 对话**（`Ctrl+J`）打开右侧面板，直接给指令就能让它读当前工程、摆骨骼、打关键帧、渲染预览；也可以拖入参考图或工程文件，用 `@` 挑骨骼和插槽。面板走的是内置 MCP，和下面交给外部代理用的是同一套工具与撤销栈。模型在面板设置里选（DeepSeek、OpenAI、Claude、Gemini、OpenRouter、Ollama 或自定义 OpenAI 兼容端点），填上 API Key 就能用。

AI 正在回复时也能继续发消息：直接回车是**加入队列**，等当前回复结束后按顺序自动发送；`Ctrl+Enter` **立即发送**，会停下当前回复并马上处理这条；`Alt+Enter` **引导当前任务**，在下一个工具间隙送达，不打断当前回复。「停止」只停当前这一轮，队列里的消息会保留并暂停，点「继续」再发。回复进行中，状态行会实时显示输出速度（`≈ N tok/s`，估算值），结束后换成这一轮的实际速度与生成时长。AI 持有工程写锁、编辑器处于只读期间，对话输入框照常可以输入、删除和发送。

![AI · MCP 服务中心：一键接入 Cursor、Claude Code 和 Codex CLI](docs/screenshot-desktop-mcp.png)

桌面版自己带 MCP 2.0，不需要再装一套 Node，也不用单独安装 Skill——骨骼动画的操作指南（坐标约定、绑定、动画、预览、导出流程）直接内置在服务里，接上就能用。欢迎页进入 **AI · MCP 中心**，当前引擎提供 72 个工具，可以一键写入：

- Cursor（`~/.cursor/mcp.json`）
- Claude Code
- Codex CLI

接上之后，代理能新建工程、摆骨骼、打关键帧、换皮、把图片转成网格、给跨肘或膝关节的单片贴图做双骨蒙皮，渲染单帧或联系表，并导出 DragonBones / Spine。工具和参数见 [`docs/MCP.md`](docs/MCP.md)。

![AI 正在协作的工程标签会被锁定，舞台上显示当前工具](docs/screenshot-ai-tab-collab.png)

代理改哪个工程，哪个标签就锁定，舞台上能看到正在执行的工具。人在别的标签里继续编辑。改动走同一套撤销栈，可以退回去。

## 编辑能力

**文件**

- 打开 DragonBones 5.x 的 `*_ske.json`、`*_tex.json` 和 `.dbbin`
- 打开 `.dbproj`，并带上库里的贴图
- 打开 Spine 3.8、4.2、4.3 资源时，可同时选择 `.atlas` 和贴图页。舞台支持骨骼动画、皮肤、换装、带权网格和变形。
- Spine JSON 使用现有的「骨架装配」和「动画制作」工作区。可添加骨骼、调整骨骼和区域附件变换、编辑骨骼关键帧与补间、切换插槽显示资源并给颜色打键。独立网格可调整已有骨骼权重，非加权网格还可移动顶点和编辑变形。保存 `.dbproj` 后可继续编辑，也可按源版本导出 JSON。
- Spine JSON 装配时可在骨骼下新建插槽，也可把图片文件或资源库切片拖到舞台，在落点显示并自动创建挂在根骨骼下的插槽。
- Spine JSON 的独立网格可拖点、加减顶点、自动重建、手绘轮廓和重置。加删点会迁移相关的变形数据。重建会提示确认清除当前网格的权重和变形键。插槽支持改名和删除，相关皮肤和动画引用随之更新。
- Spine 4.2 / 4.3 `.skel` 可播放与按源版本导出。需要编辑时，打开同版本的 Spine JSON。若使用了尚未接入源数据的编辑工具，导出窗口会提示撤销这些操作。
- 工程里的任一元件含 DragonBones 无法保留的特性时，导出窗口会禁用 DragonBones JSON 和二进制，并列出原因、默认选择 Spine。Spine 按当前元件导出。

**骨架和动画**

- 父子变换，以及平移、旋转、缩放、反射的继承
- 采样：线性、二次缓动、贝塞尔、阶梯
- 图片、网格、CPU 线性混合蒙皮、FFD 变形、Surface 骨骼
- 图片和 4 角网格互相转换，网格编辑随时开关，改过的 UV 保留
- 单骨瞄准，双骨 IK（含膝肘弯曲方向）
- 两点画骨；删除时子骨骼和槽位自动重挂；改父级时保持绑定姿态，并拒绝成环
- 关键帧多选、重定时、复制粘贴
- 动画列表里直接重命名动画，时间轴与导出随之改名
- 撤销 / 重做，自动保存，崩溃后可以恢复

**舞台**

- 框选骨骼和插槽；隐藏骨骼时框选框仍然可见
- 多选之后整体移动、旋转、缩放
- 点选空白处默认平移视图
- 替换图片时左右对照预览

## 从源码运行

```bash
npm install
npm run dev            # 浏览器开发服务器，http://localhost:5178
npm run desktop        # Electron 桌面窗口
npm run dist:win       # 打出 Windows 安装包
```

检查：

```bash
npm test
npm run verify
```

开发时单独起 MCP：

```bash
npm run build:mcp
npm run mcp
```

## 代码布局

```
src/
  core/        解析、导出、骨架求值、编辑命令
  render/      PixiJS v8 渲染
  ui/          React 界面
  mcp/         MCP 工具
tools/         构建、桌面端、安装包
```

`core/` 不碰界面。渲染层只读求值结果。交互和命令都从界面或 MCP 进同一套编辑内核。

## 文档

| 文档 | 内容 |
|---|---|
| [`docs/UX-DESIGN.md`](docs/UX-DESIGN.md) | 界面规范 |
| [`docs/MCP.md`](docs/MCP.md) | MCP 工具与环境变量 |
| [`docs/SKILL-bone-studio-mcp.md`](docs/SKILL-bone-studio-mcp.md) | 给 AI 客户端的操作说明 |
| [`docs/PACKAGING.md`](docs/PACKAGING.md) | 构建产物与性能预算 |
| [`docs/OSS-REFERENCES.md`](docs/OSS-REFERENCES.md) | 参考实现与许可 |

## 格式互操作与参考实现

BoneStudio 使用独立内核处理用户提供的 Spine JSON、atlas 和 `.skel` 资源。`.skel` 二进制模块包含来自 Rigby2D 的 MIT 授权代码。参考资料、工作流及授权出处见[开源参考语料](docs/OSS-REFERENCES.md#spine-编辑和格式互操作)。

## 许可

[MIT](LICENSE)。第三方组件的许可见 [`docs/OSS-REFERENCES.md`](docs/OSS-REFERENCES.md)。
