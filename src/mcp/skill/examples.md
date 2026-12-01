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
