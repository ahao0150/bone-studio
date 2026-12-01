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
