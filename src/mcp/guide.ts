/**
 * MCP 2.0 内置技能与资源/提示词/补全层：
 * 让任何支持 tools / resources / prompts / instructions 的 MCP 客户端开箱即用，无需另装外部 Skill。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as studio from './studio';
import type { StudioState } from './studio';
import { summaryOf } from './tools';
import { findTopic, fullGuide, SKILL_TOPICS, SKILL_URI, skillIndex, topicUri } from './skill';

const EXAMPLE_EXTS = new Set(['.py', '.mjs', '.js', '.ts', '.json', '.md', '.txt']);

function repoRoot(): string {
  let dir = process.cwd();
  try { dir = dirname(fileURLToPath(import.meta.url)); } catch { /* cjs */ }
  for (let i = 0; i < 6; i++) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg) && /"name":\s*"bone-studio"/.test(readFileSync(pkg, 'utf8'))) return dir;
    dir = dirname(dir);
  }
  return process.cwd();
}

export interface ExampleGroup {
  demo: string;
  files: string[];
}

/** 扫描仓库内 examples/mcp-demos/* 与 examples/mcp-reskin 中的可读文本脚本/清单 */
export function listExamples(): ExampleGroup[] {
  const root = repoRoot();
  const out: ExampleGroup[] = [];
  const demosDir = join(root, 'examples', 'mcp-demos');
  if (existsSync(demosDir)) {
    for (const demo of readdirSync(demosDir).sort()) {
      const full = join(demosDir, demo);
      if (!statSync(full).isDirectory()) continue;
      const files = readdirSync(full)
        .filter((f) => EXAMPLE_EXTS.has(extname(f).toLowerCase()) && statSync(join(full, f)).isFile())
        .sort();
      if (files.length) out.push({ demo, files });
    }
  }
  const reskinDir = join(root, 'examples', 'mcp-reskin');
  if (existsSync(reskinDir)) {
    const files = readdirSync(reskinDir)
      .filter((f) => EXAMPLE_EXTS.has(extname(f).toLowerCase()) && statSync(join(reskinDir, f)).isFile())
      .sort();
    if (files.length) out.push({ demo: 'mcp-reskin', files });
  }
  return out;
}

function mimeOf(file: string): string {
  const ext = extname(file).toLowerCase();
  if (ext === '.json') return 'application/json';
  if (ext === '.md') return 'text/markdown';
  if (ext === '.py') return 'text/x-python';
  if (ext === '.mjs' || ext === '.js') return 'text/javascript';
  return 'text/plain';
}

export function readExampleFile(demo: string, file: string): { uri: string; mimeType: string; text: string } {
  const cleanDemo = String(demo ?? '').trim();
  const cleanFile = String(file ?? '').trim();
  if (!cleanDemo || !cleanFile || /[\\/]|\.\./.test(cleanDemo) || /[\\/]|\.\./.test(cleanFile)) {
    throw new Error(`非法示例路径: ${demo}/${file}`);
  }
  if (!EXAMPLE_EXTS.has(extname(cleanFile).toLowerCase())) {
    throw new Error(`仅支持读取文本脚本或清单文件: ${cleanFile}`);
  }
  const root = repoRoot();
  const base = cleanDemo === 'mcp-reskin'
    ? resolve(root, 'examples', 'mcp-reskin')
    : resolve(root, 'examples', 'mcp-demos', cleanDemo);
  const target = resolve(base, cleanFile);
  if (!target.startsWith(base) || !existsSync(target) || !statSync(target).isFile()) {
    throw new Error(`找不到示例文件: ${cleanDemo}/${cleanFile}`);
  }
  return {
    uri: `bonestudio://examples/${cleanDemo}/${cleanFile}`,
    mimeType: mimeOf(cleanFile),
    text: readFileSync(target, 'utf8'),
  };
}

/* ---------- skill_guide 工具 ---------- */

export function runSkillGuide(args: { topic?: string; example?: string }): Record<string, unknown> {
  if (args.example) {
    const parts = String(args.example).replace(/\\/g, '/').split('/').filter(Boolean);
    if (parts.length !== 2) {
      throw new Error('example 格式应为 "<demo>/<file>"，例如 "samurai-2d/build_samurai_mcp.mjs" 或 "mcp-reskin/README.md"');
    }
    const res = readExampleFile(parts[0], parts[1]);
    return { example: `${parts[0]}/${parts[1]}`, uri: res.uri, content: res.text };
  }
  const raw = String(args.topic ?? '').trim().toLowerCase();
  if (!raw) {
    return {
      index: skillIndex(),
      topics: SKILL_TOPICS.map(({ id, title, summary }) => ({ id, title, summary, uri: topicUri(id) })),
      examples: listExamples(),
    };
  }
  if (raw === 'all' || raw === 'full') {
    return { topic: 'all', content: fullGuide() };
  }
  const topic = findTopic(raw);
  if (!topic) {
    const valid = [...SKILL_TOPICS.map((t) => t.id), 'all'].join(', ');
    throw new Error(`未知主题 "${args.topic}"。可用主题: ${valid}`);
  }
  return {
    topic: topic.id,
    title: topic.title,
    uri: topicUri(topic.id),
    content: topic.body,
    ...(topic.id === 'examples' ? { availableExamples: listExamples() } : {}),
  };
}

/* ---------- MCP Resources ---------- */

export function listResources() {
  return [
    {
      uri: SKILL_URI,
      name: 'skill-index',
      title: 'BoneStudio 内置技能目录',
      description: '列出内置骨骼动画指南的全部章节',
      mimeType: 'text/markdown',
    },
    {
      uri: `${SKILL_URI}/all`,
      name: 'skill-all',
      title: 'BoneStudio 完整技能指南',
      description: '一次性读取全部章节的完整骨骼动画工作指南',
      mimeType: 'text/markdown',
    },
    ...SKILL_TOPICS.map((t) => ({
      uri: topicUri(t.id),
      name: `skill-${t.id}`,
      title: t.title,
      description: t.summary,
      mimeType: 'text/markdown',
    })),
    {
      uri: 'bonestudio://workspace/projects',
      name: 'workspace-projects',
      title: '工作区工程与编辑器页签',
      description: '当前工作区中的 AI 工程列表与 BoneStudio 打开的页签',
      mimeType: 'application/json',
    },
    {
      uri: 'bonestudio://project/summary',
      name: 'project-summary',
      title: '当前工程摘要',
      description: '当前打开工程的骨架、插槽与动画概览',
      mimeType: 'application/json',
    },
  ];
}

export function listResourceTemplates() {
  return [
    {
      uriTemplate: `${SKILL_URI}/{topic}`,
      name: 'skill-topic',
      title: '内置技能章节',
      description: '按主题读取 BoneStudio 内置指南（overview / coordinates / rigging / mesh / animation / art / reskin / verify / examples / all）',
      mimeType: 'text/markdown',
    },
    {
      uriTemplate: 'bonestudio://examples/{demo}/{file}',
      name: 'example-file',
      title: '内置参考工程脚本',
      description: '读取 examples/mcp-demos/<demo>/<file> 或 examples/mcp-reskin/<file>',
      mimeType: 'text/plain',
    },
  ];
}

export function readResource(uri: string, state: StudioState): { contents: Array<{ uri: string; mimeType: string; text: string }> } {
  if (uri === SKILL_URI || uri === `${SKILL_URI}/`) {
    return { contents: [{ uri, mimeType: 'text/markdown', text: skillIndex() }] };
  }
  if (uri === `${SKILL_URI}/all` || uri === `${SKILL_URI}/full`) {
    return { contents: [{ uri, mimeType: 'text/markdown', text: fullGuide() }] };
  }
  if (uri.startsWith(`${SKILL_URI}/`)) {
    const id = decodeURIComponent(uri.slice(SKILL_URI.length + 1));
    const topic = findTopic(id);
    if (!topic) throw new Error(`resource not found: ${uri}`);
    return { contents: [{ uri, mimeType: 'text/markdown', text: topic.body }] };
  }
  if (uri.startsWith('bonestudio://examples/')) {
    const rest = uri.slice('bonestudio://examples/'.length).split('/').map(decodeURIComponent);
    if (rest.length !== 2) throw new Error(`resource not found: ${uri}`);
    const file = readExampleFile(rest[0], rest[1]);
    return { contents: [{ uri, mimeType: file.mimeType, text: file.text }] };
  }
  if (uri === 'bonestudio://workspace/projects') {
    return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(studio.projectList(), null, 2) }] };
  }
  if (uri === 'bonestudio://project/summary') {
    const payload = state.player ? summaryOf(state) : { open: false, hint: '尚未打开工程，请调用 project_new 或 project_open' };
    return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(payload, null, 2) }] };
  }
  throw new Error(`resource not found: ${uri}`);
}

/* ---------- MCP Prompts ---------- */

interface PromptDef {
  name: string;
  title: string;
  description: string;
  arguments: Array<{ name: string; description: string; required?: boolean }>;
  build(args: Record<string, string>): Array<{ role: 'user'; content: { type: 'text'; text: string } }>;
}

const topicText = (id: string) => findTopic(id)?.body ?? '';

const PROMPTS: PromptDef[] = [
  {
    name: 'create-character',
    title: '从零制作 2D 骨骼角色与动画',
    description: '注入 BoneStudio 坐标硬事实与自由创作指南，从概念到绑定、动作、看图自检与导出',
    arguments: [
      { name: 'concept', description: '角色概念、画风或题材（自由描述）', required: false },
      { name: 'animations', description: '希望包含的动作，例如 "idle, walk, attack"', required: false },
    ],
    build: (args) => [{
      role: 'user',
      content: {
        type: 'text',
        text: [
          args.concept ? `任务：使用 BoneStudio MCP 制作 2D 骨骼动画角色「${args.concept}」。` : '任务：使用 BoneStudio MCP 制作一个 2D 骨骼动画角色。',
          args.animations ? `目标动作：${args.animations}。` : '',
          '请自由发挥角色设计、美术风格、拆件方式与动作表演；遵守下面标 ⚙️ 的 API 硬事实，其余经验按需参考。完成每轮后用 render_frame / render_animation 渲染并亲自看图迭代。',
          '',
          topicText('overview'),
          '---',
          topicText('coordinates'),
          '---',
          topicText('rigging'),
          '---',
          topicText('animation'),
        ].filter(Boolean).join('\n'),
      },
    }],
  },
  {
    name: 'animate-character',
    title: '为当前角色编排新动画',
    description: '基于当前工程骨架制作或优化一段动画，附关键帧坐标公式与表演建议',
    arguments: [
      { name: 'animation', description: '动作名称或表演描述', required: true },
      { name: 'duration', description: '建议时长（帧），默认由你决定', required: false },
    ],
    build: (args) => [{
      role: 'user',
      content: {
        type: 'text',
        text: [
          `任务：为当前工程制作动作「${args.animation || 'new_anim'}」${args.duration ? `（约 ${args.duration} 帧）` : ''}。`,
          '先查看骨架（bones_tree / slots_list / animations_list），再编排关键帧并渲染联系表看图迭代。',
          '',
          topicText('coordinates'),
          '---',
          topicText('animation'),
          '---',
          topicText('verify'),
        ].join('\n'),
      },
    }],
  },
  {
    name: 'reskin-character',
    title: '多皮肤换装 / AI 换皮',
    description: '保持骨架、网格、权重与动画不变，为当前角色创建新皮肤并替换贴图',
    arguments: [
      { name: 'style', description: '目标皮肤名或画风描述', required: false },
    ],
    build: (args) => [{
      role: 'user',
      content: {
        type: 'text',
        text: [
          `任务：为当前角色制作新皮肤${args.style ? `「${args.style}」` : ''}，保持骨架与动画不变。`,
          '',
          topicText('reskin'),
          '---',
          topicText('verify'),
        ].join('\n'),
      },
    }],
  },
  {
    name: 'review-animation',
    title: '渲染并视觉自检当前工程',
    description: '渲染绑定图与动作联系表，从关节、遮挡、节奏、导出校验等角度排查问题',
    arguments: [
      { name: 'animation', description: '要检查的动画名（省略则检查全部）', required: false },
    ],
    build: (args) => [{
      role: 'user',
      content: {
        type: 'text',
        text: [
          `任务：对当前工程${args.animation ? `的动画「${args.animation}」` : ''}做一次渲染与视觉自检，找出问题并提出或直接执行改进。`,
          '',
          topicText('verify'),
        ].join('\n'),
      },
    }],
  },
];

export function listPrompts() {
  return PROMPTS.map(({ name, title, description, arguments: args }) => ({ name, title, description, arguments: args }));
}

export function getPrompt(name: string, args: Record<string, string>) {
  const prompt = PROMPTS.find((p) => p.name === name);
  if (!prompt) throw new Error(`unknown prompt: ${name}`);
  return { description: prompt.description, messages: prompt.build(args) };
}

/* ---------- MCP Completions ---------- */

export function completeRef(
  ref: { type?: string; uri?: string; name?: string } | undefined,
  argument: { name?: string; value?: string } | undefined,
  state: StudioState,
): { completion: { values: string[]; total: number; hasMore: boolean } } {
  const val = String(argument?.value ?? '').toLowerCase();
  const argName = String(argument?.name ?? '');
  let candidates: string[] = [];

  if (ref?.type === 'ref/resource') {
    if (ref.uri === `${SKILL_URI}/{topic}` && argName === 'topic') {
      candidates = [...SKILL_TOPICS.map((t) => t.id), 'all'];
    } else if (ref.uri === 'bonestudio://examples/{demo}/{file}') {
      const groups = listExamples();
      if (argName === 'demo') candidates = groups.map((g) => g.demo);
      else if (argName === 'file') candidates = [...new Set(groups.flatMap((g) => g.files))];
    }
  } else if (ref?.type === 'ref/prompt' && argName === 'animation') {
    candidates = state.player?.animationNames() ?? [];
  }

  const matched = candidates.filter((c) => c.toLowerCase().startsWith(val));
  const slice = matched.slice(0, 50);
  return { completion: { values: slice, total: matched.length, hasMore: matched.length > slice.length } };
}
