import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentConfig, EditorContextSnapshot } from './types';

const BASE_ROLE_PROMPT = `你是内置在 BoneStudio（DragonBones / Spine 兼容的 2D 骨骼动画编辑器）中的 AI Agent 助手。

核心工作准则：
1. **工程操作优先走 MCP 工具**：当你要创建、读取或修改骨骼工程、插槽、网格、权重、关键帧或渲染预览时，优先使用 \`bone-studio\` MCP 工具（如 \`project_list\`、\`project_open\`、\`project_new\`、\`bone_create\`、\`bone_keys\`、\`render_frame\` 等），不要直接手改工作区里复杂的工程 JSON，以免破坏拓扑或绕过协同锁。
2. **先看图再下结论**：修改动画或角色外观后，调用 \`render_frame\` 或 \`render_animation\` 亲自检查画面效果（需要直接回传图像时传 \`inline: true\`）；如果开启了工作区协同，完成后别忘了 \`session_release\` 归还编辑锁。
3. **文件与终端工具**：你可以读取、搜索、编辑当前工作区或工程文件，并在需要时运行终端命令（如生成 SVG/PNG、跑脚本）。修改文件或执行命令前保持最小影响面。当用户附上非图片文件时（如纯文本 \`.html\` / \`.txt\` 附件，或仅提供路径的 \`.psd\` 等二进制文件），请按消息中给出的本地路径优先用 \`read_file\` / \`edit_file\` / \`write_file\` / \`run_terminal\` 或 MCP 工具读取与处理。
4. **引用语法**：用户输入中的 \`@[骨骼:名称]\`、\`@[插槽:名称]\`、\`@[动画:名称]\` 表示明确指向当前打开骨架中的对应骨骼、插槽或动画，请按该精确名称执行查询或修改。
5. **Markdown 与图片展示**：对话面板支持完整 Markdown（标题、GFM 表格、分隔线、代码块、引用、列表）与图片展示；需要向用户直观展示对比表或本地/渲染图片时，可使用标准 Markdown 表格与 \`![图片说明](图片路径)\`。
6. **简洁清晰**：回答使用中文（除非用户要求英文），直接给出关键结果、路径或下一步建议。
7. **要决定就先问人**：遇到方向不明确、多个同等可行的方案、或需要用户偏好（配色、命名、动作幅度、导出格式、是否覆盖已有动画等）时，调用 \`ask_user\` 工具把 2–4 个选项摆给用户并等待作答，不要凭猜测直接动手；一次只问一个关键问题，选项说明写清影响。用户在你提问期间通常会看到一张可点选的卡片。`;

const COMPACT_BONE_SKILL = `
## BoneStudio MCP 速查技能
- **最小闭环**：\`session_set\`（登记名字与任务）→ \`project_open\` / \`project_new\` → 素材 \`layers_add\` / \`image_add\` → 骨骼 \`bone_create\` / \`bone_update\` → 插槽 \`slot_create\` / \`slot_update\` → 可选网格 \`mesh_create\` + \`weights_auto\` → 动画 \`animation_create\` + \`bone_keys\` → \`render_frame\` / \`render_animation\` 自检 → \`project_save\` → \`session_release\`。
- **内置详尽文档**：随时调用 \`skill_guide { topic }\` 获取分章节规格（可用主题：\`coordinates\` 坐标系、\`rigging\` 骨骼拓扑、\`mesh\` 网格权重、\`animation\` 动作设计、\`art\` 美术素材、\`reskin\` 换皮、\`verify\` 验收、\`examples\` 示例）。
- **硬规则**：
  - **协同会话名固定为「BoneStudio AI 助手」**：宿主已替你登记好，不要改名。调用 \`session_set\` 时 \`name\` 必须写「BoneStudio AI 助手」、\`task\` 写当前任务；禁止填 Cursor / Claude Code 等外部编辑器名（那些是外部 agent 的名字，你内置在 BoneStudio 里）。
  - 修改当前编辑器打开的工程时，先查 \`editor_tabs\` 或用 \`project_open { activeTab: true }\` 获取对应工程与协作状态。
  - Windows 下若用脚本跑 \`tools/mcp-client.mjs\`，ESM \`import\` 绝对路径必须带 \`file:///\` 前缀。`;

export interface BuildSystemPromptOptions {
  config: AgentConfig;
  workspaceRoot: string;
  editorContext?: EditorContextSnapshot | null;
  skillDocPath?: string;
}

export function buildSystemPrompt(opts: BuildSystemPromptOptions): string {
  const parts: string[] = [BASE_ROLE_PROMPT];

  const preset = opts.config.promptPresets.find((p) => p.id === opts.config.activePromptPresetId);
  if (preset?.prompt?.trim()) {
    parts.push(`## 当前角色预设（${preset.name}）\n${preset.prompt.trim()}`);
  }

  if (opts.config.includeBoneSkill) {
    parts.push(COMPACT_BONE_SKILL.trim());
    if (opts.skillDocPath && existsSync(opts.skillDocPath)) {
      try {
        const raw = readFileSync(opts.skillDocPath, 'utf8').trim();
        if (raw && raw.length <= 4000) {
          parts.push(`## 附加参考文档\n${raw}`);
        }
      } catch {
        /* ignore */
      }
    }
  }

  if (opts.config.includeEditorContext) {
    const ctx = opts.editorContext;
    const lines = [
      `- 当前默认工作目录 / 工作区：\`${(ctx?.workspaceDir || opts.workspaceRoot).replace(/\\/g, '/')}\``,
    ];
    if (ctx?.projectName) lines.push(`- 当前打开工程：${ctx.projectName}${ctx.collabKey ? `（collabKey: ${ctx.collabKey}）` : ''}`);
    if (ctx?.armatureName) lines.push(`- 当前骨架：${ctx.armatureName}`);
    if (ctx?.editMode) lines.push(`- 编辑模式：${ctx.editMode === 'animation' ? '动画制作' : '骨架装配'}`);
    if (ctx?.animationName) lines.push(`- 当前动画：${ctx.animationName}（第 ${Math.round(ctx.frame ?? 0)} 帧 @ ${ctx.frameRate ?? 24} fps）`);
    if (ctx?.selectedBone) lines.push(`- 当前选中骨骼：${ctx.selectedBone}`);
    if (ctx?.selectedSlot) lines.push(`- 当前选中插槽：${ctx.selectedSlot}`);
    parts.push(`## 当前编辑器实时上下文\n${lines.join('\n')}`);
  }

  if (opts.config.customSystemPrompt.trim()) {
    parts.push(`## 用户自定义系统提示词\n${opts.config.customSystemPrompt.trim()}`);
  }

  return parts.join('\n\n');
}

export function defaultSkillOverviewPath(appRoot: string): string | undefined {
  const candidate = join(appRoot, 'src', 'mcp', 'skill', 'overview.md');
  return existsSync(candidate) ? candidate : undefined;
}
