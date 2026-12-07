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
