/**
 * 内置技能（Skill）：骨骼动画工作指南随 MCP server 一起发布，不需要客户端单独安装 SKILL.md。
 *
 * 暴露方式（见 ../guide.ts 与 ../server.ts）：
 *   - initialize.instructions   —— 精简要点，支持 instructions 的客户端会自动放进上下文
 *   - tools: skill_guide        —— 任何只支持 tools 的客户端都能按主题取章节
 *   - resources: bonestudio://skill/<topic>
 *   - prompts: 常用工作流模板（自动嵌入相关章节）
 *
 * 章节正文是同目录的 *.md（vite `?raw` 内联进 dist-mcp/server.js），改文案只改 md。
 */
import overview from './overview.md?raw';
import coordinates from './coordinates.md?raw';
import rigging from './rigging.md?raw';
import mesh from './mesh.md?raw';
import animation from './animation.md?raw';
import art from './art.md?raw';
import reskin from './reskin.md?raw';
import verify from './verify.md?raw';
import examples from './examples.md?raw';

export interface SkillTopic {
  id: string;
  title: string;
  summary: string;
  body: string;
  aliases?: string[];
}

const clean = (s: string) => s.replace(/\r\n/g, '\n').trim() + '\n';

export const SKILL_TOPICS: SkillTopic[] = [
  { id: 'overview', title: '总览与工作循环', summary: '这份指南怎么读、最小工作循环、批量脚本、写锁、章节索引', body: clean(overview), aliases: ['index', 'start', 'readme'] },
  { id: 'coordinates', title: '坐标、矩阵与关键帧（硬事实）', summary: 'y 向下/顺时针、layers_add 原点、局部变换公式、关键帧增量、360° 旋转、双骨 IK', body: clean(coordinates), aliases: ['coords', 'math', 'ik', 'matrix'] },
  { id: 'rigging', title: '骨骼、关节与绘制顺序', summary: '骨骼拓扑、关节重叠的几种解法、zIndex 夹心关系与参考排序', body: clean(rigging), aliases: ['bones', 'zindex', 'draw-order', 'rig'] },
  { id: 'mesh', title: '网格、蒙皮权重与 FFD 变形', summary: '刚体还是网格、mesh_auto 自动生成网格、weights_auto 行为、ffd_key/ffd_keys 顶点变形动画、骨骼链累加、软体角色', body: clean(mesh), aliases: ['weights', 'skinning', 'ffd', 'deform', 'outline'] },
  { id: 'animation', title: '动画与表演', summary: 'idle/playTimes/easing/FFD 等事实，动画原理与写关键帧的套路', body: clean(animation), aliases: ['anim', 'keys', 'keyframes'] },
  { id: 'art', title: '美术部件', summary: '部件来源（素材/AI/程序化）、统一画布、切图、光栅化常见坑', body: clean(art), aliases: ['svg', 'parts', 'layers'] },
  { id: 'reskin', title: '多皮肤、AI 换皮与修图图层', summary: 'skin_clone + region_swap、两条换皮路线、paint_* 局部补全', body: clean(reskin), aliases: ['skin', 'paint'] },
  { id: 'verify', title: '看图自检与导出', summary: '渲染检查方法、看什么、spine/dragonbones 导出校验', body: clean(verify), aliases: ['render', 'export', 'check'] },
  { id: 'examples', title: '内置参考工程', summary: 'examples/mcp-demos 下的完整作品与脚本', body: clean(examples), aliases: ['demos', 'samples'] },
];

export const SKILL_URI = 'bonestudio://skill';
export const topicUri = (id: string) => `${SKILL_URI}/${id}`;

export function findTopic(id: string | undefined | null): SkillTopic | undefined {
  const key = String(id ?? '').trim().toLowerCase();
  if (!key) return undefined;
  return SKILL_TOPICS.find((t) => t.id === key || t.aliases?.includes(key));
}

/** 章节目录（Markdown） */
export function skillIndex(): string {
  const rows = SKILL_TOPICS.map((t) => `- \`${t.id}\` — **${t.title}**：${t.summary}`).join('\n');
  return `# BoneStudio 内置技能目录\n\n用 \`skill_guide { topic }\` 或读取 \`${SKILL_URI}/<topic>\` 获取章节；\`topic: "all"\` 取全文。\n\n${rows}\n`;
}

/** 全部章节拼成一份完整指南（等价于旧版 SKILL.md） */
export function fullGuide(): string {
  return SKILL_TOPICS.map((t) => t.body).join('\n---\n\n');
}

/**
 * initialize.instructions：客户端会放进模型上下文，只放最关键的事实与入口，保持简短。
 */
export const SERVER_INSTRUCTIONS = [
  'BoneStudio MCP：驱动 2D 骨骼动画编辑器（DragonBones 5.5 / Spine 4.2）的编辑内核。完整工作指南已内置，无需另装 Skill：',
  `调用 skill_guide（无参数看目录，topic 取章节）或读取资源 ${SKILL_URI}/<topic>。`,
  '',
  '开工：session_set {name, task} → project_new / project_open（改用户正在看的工程先 editor_tabs 或 project_open {activeTab:true}）→ 改完 session_release。',
  '硬事实：世界坐标 y 向下、角度顺时针为正；layers_add 原点在画布底边中点 (W/2, H)，建骨用同一原点；bone_key 的值是相对绑定姿态的增量，x/y 在父骨骼坐标系；连续旋转相邻关键帧步长须 < 180°；weights_auto 要在骨骼就位后调用；project_new 已自带 idle 动画。',
  '工作方式：渲染（render_frame / render_animation，加 inline:true 可直接拿到图片）后亲自看图再迭代。指南里的拆件、层级、网格、动作幅度等都是经验起点而非规定——角色设计、风格与表演由你自由发挥。',
  '工具参数以 tools/list 的 inputSchema 为准；被别的会话锁住的工程不要硬写，可另存或只读。',
].join('\n');
