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
