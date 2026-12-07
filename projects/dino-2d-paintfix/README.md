# dino-2d-paintfix

BoneStudio MCP 修图图层示例工程。打开后选择 `soft3d` 皮肤。

`torso`、`arm_far`、`arm_near`、`leglow_near`、`leglow_far` 五个部件用 AI 生成的独立素材补全，原贴图、补丁和蒙版保存在 `paint_layers.json`，可继续用 `paint_inspect`、`paint_layer_update`、`paint_preview`、`paint_bake` 修改。骨骼、动画和默认皮肤沿用原工程。

已检查 `hit`、`walk`、`run`、`attack` 动作；Spine 4.2 导出经官方运行时校验 `ok: true`，最大顶点误差 0.0602px。
