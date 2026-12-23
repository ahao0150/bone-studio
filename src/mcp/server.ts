/**
 * BoneStudio MCP server — exposes the editor kernel to agents over stdio.
 *
 * Transport is newline-delimited JSON-RPC 2.0 (the MCP stdio framing): one JSON object per
 * line, no embedded newlines. Zero dependencies on purpose — the whole surface is
 * `initialize` / `tools/list` / `tools/call`, and every tool lands in `core/editing`, so an
 * agent drives the *same* command path the UI does (undoable, verifiable).
 *
 * Build + run:
 *   npm run build:mcp      # vite build --ssr -> dist-mcp/server.js
 *   npm run mcp            # node dist-mcp/server.js
 *
 * Wire into an MCP client as a stdio server whose command is `npm run --silent mcp`.
 */

import { createInterface } from 'node:readline';
import {
aiApply, aiPlan,
  animationDetail, animationsList, boneCreate, boneDelete, boneKeyframeSet, boneTransformGet, boneUpdate,
  bonesList, bonesTree, historyRedo, historyStatus, historyUndo, meshDetail, openProject, skeletonExport,
  slotsList, summaryOf, type EditorState,
} from './tools';
import * as studio from './studio';
import { isCollabKey, lockHolder, LockedError, readEditorState, Session } from './session';
import { projectsDir, requestEditorSync, safeTargetKey, setWriteGuard } from './workspace';
import { SLOT_COLOR_CHANNELS } from '../core/parse/ske';
import { validateToolArgs } from './argValidate';
import type { StudioState } from './studio';
import { readFileSync as readFile, existsSync as exists } from 'node:fs';
import { dirname as dirOf, join as joinPath } from 'node:path';
import { decodePng as decode } from '../tools/png';
import { SERVER_INSTRUCTIONS } from './skill';
import {
  completeRef, getPrompt, listPrompts, listResources, listResourceTemplates, readResource, runSkillGuide,
} from './guide';

const PROTOCOL_VERSION = '2025-11-25';
/** 客户端声明的版本若在此列表里就照回（MCP 版本协商），否则回我们的默认版本 */
const SUPPORTED_PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];
const SERVER_INFO = { name: 'bone-studio', title: 'BoneStudio 2D Skeletal Animation', version: '2.0.0' };

const state: StudioState = { player: null, path: '' };

/* ---------- 会话登记 + 写锁 ---------- */
const session = new Session({ projectsDir: projectsDir() });
setWriteGuard((project) => session.acquire(project));
session.start();
const shutdown = () => { session.close(); };
process.on('exit', shutdown);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => { shutdown(); process.exit(0); });
process.stdin.on('end', () => { shutdown(); process.exit(0); });

/** 会改工程的工具：当前工程是工作区工程时，先抢写锁（被别的活会话锁住 → 报错，不改内存） */
const WRITE_TOOLS = new Set(['project_new', 'project_import', 'project_save', 'image_add', 'layers_add', 'slot_create', 'slot_update', 'mesh_create', 'mesh_auto', 'mesh_bind_joint', 'weights_auto', 'weights_set', 'animation_create', 'animation_update', 'bone_key', 'bone_keys', 'slot_key', 'ffd_key', 'ffd_keys', 'event_key', 'bone_keyframe_set', 'ai_apply', 'history_undo', 'history_redo', 'bone_create', 'bone_delete', 'bone_update', 'ik_set', 'snap_to_reference', 'weld_joints', 'fit_contour', 'mesh_stretch', 'region_erase', 'draw_order_key', 'skin_set', 'skin_clone', 'region_swap', 'paint_layer_add', 'paint_mask_stroke', 'paint_layer_update', 'paint_layer_remove', 'paint_bake']);
const RENDER_TOOLS = new Set(['render_frame', 'render_animation', 'editor_url', 'editor_screenshot']);
const READ_ONLY_TOOLS = new Set(['skill_guide', 'skeleton_summary', 'bones_list', 'bones_tree', 'slots_list', 'animations_list', 'animation_detail', 'mesh_detail', 'ffd_get', 'bone_transform_get', 'history_status', 'ai_plan', 'project_list', 'editor_tabs', 'ik_list', 'skin_list', 'paint_inspect']);
const DESTRUCTIVE_TOOLS = new Set(['bone_delete', 'region_erase', 'paint_layer_remove']);
const INLINE_IMAGE_TOOLS = new Set(['mesh_bind_joint', 'render_frame', 'render_animation', 'editor_screenshot', 'paint_preview']);
const workspaceProject = (): string | null => (state.name && state.autoSync ? safeTargetKey(state.name) : null);

interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Partial<ToolAnnotations>;
  run(args: Record<string, unknown>): unknown | Promise<unknown>;
}

function annotationsOf(tool: ToolDef): ToolAnnotations {
  const readOnly = READ_ONLY_TOOLS.has(tool.name);
  return {
    readOnlyHint: readOnly,
    destructiveHint: DESTRUCTIVE_TOOLS.has(tool.name),
    idempotentHint: readOnly,
    openWorldHint: false,
    ...tool.annotations,
  };
}

const str = (description: string) => ({ type: 'string', description });
const num = (description: string) => ({ type: 'number', description });
const obj = (properties: Record<string, unknown>, required: string[]) => ({
  type: 'object', properties, required, additionalProperties: false,
});

const TOOLS: ToolDef[] = [
  {
    name: 'open_project',
    description: '打开 BoneStudio 工程或任一 *_ske.json / *_ske.dbbin（可选纹理图集），返回骨架摘要。',
    inputSchema: obj({
      file: str('骨架文件路径（*_ske.json 或 *_ske.dbbin）'),
      texture: str('可选的 *_tex.json 路径'),
      armature: str('可选：要切到的骨架名'),
      animation: str('可选：要切到的动画名'),
    }, ['file']),
    run: (args) => {
      const out = openProject(state, args as never);
      // 有纹理就把图集页也载进来，渲染 / 导出 / 同步才能用
      const a = args as { texture?: string };
      state.tex = null; state.page = null; state.autoSync = false; state.name = String(state.player?.doc.name ?? 'project');
      state.requiresWorkspace = false;
      if (a.texture && exists(a.texture)) {
        state.tex = JSON.parse(readFile(a.texture, 'utf8'));
        const png = joinPath(dirOf(a.texture), String(state.tex?.imagePath ?? ''));
        if (exists(png)) state.page = decode(readFile(png));
      }
      return out;
    },
  },
  {
    name: 'skeleton_summary',
    description: '当前工程的摘要：骨骼/槽位/皮肤/显示对象/IK 数量、动画列表、帧率。',
    inputSchema: obj({}, []),
    run: () => summaryOf(state),
  },
  {
    name: 'bones_list',
    description: '列出所有骨骼：索引、名称、父级、长度、绑定姿态。',
    inputSchema: obj({}, []),
    run: () => bonesList(state),
  },
  {
    name: 'animations_list',
    description: '列出动画名、当前动画、时长与帧率。',
    inputSchema: obj({}, []),
    run: () => animationsList(state),
  },
  {
    name: 'set_current_animation',
    description: '显式切换本 MCP 会话的当前动画，返回与 animations_list 相同的字段。bone_key / bone_keys 仍需显式指定写入目标。',
    inputSchema: obj({ animation: str('动画名') }, ['animation']),
    annotations: { idempotentHint: true },
    run: (args) => {
      studio.setCurrentAnimation(state, args as never);
      return animationsList(state);
    },
  },
  {
    name: 'bone_transform_get',
    description: '读取某骨骼在指定帧的绝对变换（x/y/skX/skY/scX/scY）、关键帧位置与当前世界矩阵。',
    inputSchema: obj({ bone: str('骨骼名'), frame: num('帧号，缺省用当前播放头') }, ['bone']),
    run: (args) => boneTransformGet(state, args as never),
  },
  {
    name: 'bone_keyframe_set',
    description: '在指定帧给骨骼打关键帧（transform 是绝对姿态，只需给出要改的字段）；remove=true 则删除该帧关键帧。',
    inputSchema: obj({
      bone: str('骨骼名'),
      frame: num('帧号'),
      remove: { type: 'boolean', description: '删除该帧的关键帧' },
      transform: {
        type: 'object',
        description: '绝对姿态补丁：x / y / skX / skY / scX / scY（只写给出的字段）',
        properties: { x: { type: 'number' }, y: { type: 'number' }, skX: { type: 'number' }, skY: { type: 'number' }, scX: { type: 'number' }, scY: { type: 'number' } },
        additionalProperties: false,
      },
    }, ['bone', 'frame']),
    run: (args) => {
      const out = boneKeyframeSet(state, args as never);
      studio.syncIfAuto(state);
      return out;
    },
  },
{
    name: 'ai_plan',
    description: '自然语言 → 命令清单（**不落盘**）：先看 AI 打算改什么。capability 可选（lip-sync / motion-transfer）。',
    inputSchema: obj({
      prompt: str('自然语言指令，例如「口型 slot=beak_lower: 你好」或「动作迁移 from=rooster_walk_anim to=walk-copy」'),
      capability: str('可选：只跑某个 capability'),
    }, ['prompt']),
    run: (args) => aiPlan(state, args as never),
  },
  {
    name: 'ai_apply',
    description: '自然语言 → 直接应用（进撤销栈，可 history_undo 回退）：返回应用条数与每步说明。',
    inputSchema: obj({
      prompt: str('自然语言指令'),
      capability: str('可选：只跑某个 capability'),
    }, ['prompt']),
    run: (args) => {
      const out = aiApply(state, args as never);
      studio.syncIfAuto(state);
      return out;
    },
  },
  {
    name: 'skeleton_export',
    description: '把当前文档导出到文件：type=json 写 *_ske.json，type=binary（默认）写 *_ske.dbbin。',
    inputSchema: obj({ out: str('输出文件路径'), type: { type: 'string', enum: ['json', 'binary'] } }, ['out']),
    run: (args) => skeletonExport(state, args as never),
  },
  {
    name: 'bones_tree',
    description: '骨骼层级树（按绘制顺序缩进）：名称、深度、索引、父级、长度、当前动画是否有关键帧。',
    inputSchema: obj({}, []),
    run: () => bonesTree(state),
  },
  {
    name: 'slots_list',
    description: '列出槽位：索引、名称、父骨骼、当前显示索引、显示对象数、z 序、混合模式、颜色变换。',
    inputSchema: obj({}, []),
    run: () => slotsList(state),
  },
  {
    name: 'animation_detail',
    description: '某条动画的完整关键帧表（逐骨骼：支持 5.x translateFrame/rotateFrame/scaleFrame 与 4.x frame[]，按累计 duration 换算真实帧号、keyCount 与各通道帧号），另附槽位/FFD/IK 时间轴帧号与计数。',
    inputSchema: obj({ animation: str('动画名，缺省用当前动画') }, []),
    run: (args) => animationDetail(state, args as never),
  },
  {
    name: 'mesh_detail',
    description: '某槽位网格的顶点、三角形、轮廓边与绑定骨骼列表（只读）。',
    inputSchema: obj({ slot: str('槽位名') }, ['slot']),
    run: (args) => meshDetail(state, args as never),
  },
  {
    name: 'history_status',
    description: '当前会话的撤销 / 重做栈深度。',
    inputSchema: obj({}, []),
    run: () => historyStatus(state),
  },
  {
    name: 'history_undo',
    description: '撤销最近一次写操作（回到上一个 armature 快照）。',
    inputSchema: obj({}, []),
    run: () => studio.syncAfterHistory(state, historyUndo(state)),
  },
  {
    name: 'history_redo',
    description: '重做刚才被撤销的那一步。',
    inputSchema: obj({}, []),
    run: () => studio.syncAfterHistory(state, historyRedo(state)),
  },
  {
    name: 'bone_create',
    description: '新建骨骼（可指定父级、绑定变换 transform{x,y,rotation,skX,skY,scX,scY} 或直接传顶层 x,y,rotation、长度 length）；名字冲突时自动加后缀。返回实际使用的名字与撤销栈深度。',
    inputSchema: {
      type: 'object',
      properties: {
        name: str('期望的骨骼名，缺省 bone'),
        parent: str('父骨骼名；省略或空串表示挂在骨架根下'),
        x: num('相对父级的绑定 x（等同 transform.x）'),
        y: num('相对父级的绑定 y（等同 transform.y）'),
        rotation: num('相对父级的绑定旋转角（度，顺时针，等同 transform.skX/skY）'),
        skX: num('相对父级的 skX'),
        skY: num('相对父级的 skY'),
        scX: num('相对父级的 scX'),
        scY: num('相对父级的 scY'),
        transform: {
          type: 'object',
          description: '相对父级的绑定变换',
          properties: { x: { type: 'number' }, y: { type: 'number' }, rotation: { type: 'number' }, skX: { type: 'number' }, skY: { type: 'number' }, scX: { type: 'number' }, scY: { type: 'number' }, scaleX: { type: 'number' }, scaleY: { type: 'number' } },
        },
        length: num('骨骼长度（参与双骨 IK 与骨骼 overlay 绘制）'),
      },
    },
    run: (args) => {
      const out = boneCreate(state, args as never);
      studio.syncIfAuto(state);
      return out;
    },
  },
  {
    name: 'bone_delete',
    description: '删除骨骼：它的子骨骼与挂在它下面的槽位会上提一级，并做世界坐标补偿（位置不跳）。可撤销。',
    inputSchema: { type: 'object', properties: { bone: str('骨骼名'), name: str('骨骼名（同 bone）') } },
    run: (args) => {
      const out = boneDelete(state, args as never);
      studio.syncIfAuto(state);
      return out;
    },
  },
  {
    name: 'bone_update',
    description: '修改骨骼：重命名 / 改父级 / 改长度 / 改绑定变换 transform{x,y,rotation,skX,skY,scX,scY}（keepChildren:true 时子骨骼与槽位世界位置不变），可同时给出。可撤销。',
    inputSchema: {
      type: 'object',
      properties: {
        bone: str('要改的骨骼名'),
        name: str('要改的骨骼名（同 bone）'),
        rename: str('新名字'),
        newName: str('新名字（同 rename）'),
        parent: str('新父级；空串表示改成根骨骼'),
        length: num('新长度'),
        x: num('相对父级的绑定 x'),
        y: num('相对父级的绑定 y'),
        rotation: num('相对父级的绑定旋转角（度）'),
        skX: num('相对父级的 skX'),
        skY: num('相对父级的 skY'),
        scX: num('相对父级的 scX'),
        scY: num('相对父级的 scY'),
        transform: {
          type: 'object',
          description: '新的绑定变换（相对父级，只改给出的分量）：x/y 像素、rotation 度（顺时针，同时设 skX/skY 并保留原斜切）、或直接 skX/skY/scX/scY',
          properties: { x: { type: 'number' }, y: { type: 'number' }, rotation: { type: 'number' }, skX: { type: 'number' }, skY: { type: 'number' }, scX: { type: 'number' }, scY: { type: 'number' }, scaleX: { type: 'number' }, scaleY: { type: 'number' } },
        },
        inherit: { type: 'object', description: '继承开关：{rotation,scale,translation,reflection: boolean}（false=不继承父级该分量）', properties: { rotation: { type: 'boolean' }, scale: { type: 'boolean' }, translation: { type: 'boolean' }, reflection: { type: 'boolean' } } },
        keepChildren: { type: 'boolean', description: 'true=子骨骼和挂在本骨骼上的槽位保持世界位置不变（只移动这根骨骼本身）；默认 false 子级跟着动' },
      },
    },
    run: (args) => {
      const out = boneUpdate(state, args as never);
      studio.syncIfAuto(state);
      return out;
    },
  },
];

function reply(id: unknown, result: unknown): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}
function replyError(id: unknown, code: number, message: string): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`);
}

async function handle(message: Record<string, unknown>): Promise<void> {
  const { id, method, params } = message as { id?: unknown; method?: string; params?: Record<string, unknown> };
  if (method === 'initialize') {
    const wanted = String((params as { protocolVersion?: string } | undefined)?.protocolVersion ?? '');
    session.setClient((params as { clientInfo?: { name?: string; version?: string } } | undefined)?.clientInfo);
    reply(id, {
      protocolVersion: SUPPORTED_PROTOCOLS.includes(wanted) ? wanted : PROTOCOL_VERSION,
      capabilities: {
        tools: { listChanged: false },
        resources: { subscribe: false, listChanged: false },
        prompts: { listChanged: false },
        completions: {},
      },
      serverInfo: SERVER_INFO,
      instructions: SERVER_INSTRUCTIONS,
    });
    return;
  }
  if (method === 'notifications/initialized' || method === 'initialized' || method === 'notifications/cancelled') return;      // notifications carry no id
  if (method === 'ping') { reply(id, {}); return; }
  if (method === 'tools/list') {
    reply(id, {
      tools: TOOLS.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: annotationsOf(tool),
      })),
    });
    return;
  }
  if (method === 'resources/list') {
    reply(id, { resources: listResources() });
    return;
  }
  if (method === 'resources/templates/list') {
    reply(id, { resourceTemplates: listResourceTemplates() });
    return;
  }
  if (method === 'resources/read') {
    const uri = String(params?.uri ?? '');
    try {
      reply(id, readResource(uri, state));
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      replyError(id, -32002, msg);
    }
    return;
  }
  if (method === 'prompts/list') {
    reply(id, { prompts: listPrompts() });
    return;
  }
  if (method === 'prompts/get') {
    const name = String(params?.name ?? '');
    const args = (params?.arguments ?? {}) as Record<string, string>;
    try {
      reply(id, getPrompt(name, args));
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      replyError(id, -32602, msg);
    }
    return;
  }
  if (method === 'completion/complete') {
    reply(id, completeRef(
      params?.ref as { type?: string; uri?: string; name?: string } | undefined,
      params?.argument as { name?: string; value?: string } | undefined,
      state,
    ));
    return;
  }
  if (method === 'tools/call') {
    const name = String(params?.name ?? '');
    const args = (params?.arguments ?? {}) as Record<string, unknown>;
    const tool = TOOLS.find((entry) => entry.name === name);
    if (!tool) { replyError(id, -32602, `unknown tool: ${name}`); return; }
    const argErrors = validateToolArgs(tool.inputSchema, params?.arguments ?? {});
    if (argErrors.length > 0) {
      reply(id, { content: [{ type: 'text', text: `参数无效（${name}）：${argErrors.join('；')}。未做任何修改。` }], isError: true });
      return;
    }
    session.noteTool(name, args);
    try {
      const current = workspaceProject();
      if (WRITE_TOOLS.has(name) && !['project_new', 'project_import', 'project_save'].includes(name)) studio.assertWriteTarget(state);
      // project_new / project_import / project_save{name} 写的是新目标，由 saveToWorkspace 的写守卫检查
      if (WRITE_TOOLS.has(name) && current && !['project_new', 'project_import'].includes(name) && !(name === 'project_save' && args.name)) {
        const otherHolder = lockHolder(projectsDir(), current, session.id);
        if (otherHolder) throw new LockedError(current, otherHolder);
        // 新一轮操作开始前：若编辑器打开着该项目且有未保存编辑（或外部镜像），先让编辑器把最新内存刷盘并重载，防止覆盖用户改动
        if (!session.holds(current)) {
          const editor = readEditorState(projectsDir());
          const tab = editor?.tabs.find((t) => t.collabKey === current);
          if (tab && (tab.dirty || isCollabKey(current))) {
            const synced = await requestEditorSync({
              collabKey: current,
              tabId: tab.id,
              reason: isCollabKey(current) ? 'mirror' : 'flush',
              sessionId: session.id,
              agentName: session.rec.displayName,
            });
            if (synced.ok) studio.reloadFromWorkspace(state, current);
          }
        }
        if (state.player?.skeleton.armature.spineSource?.features.length && !['project_save', 'skin_set'].includes(name)) {
          throw new Error('当前元件使用 Spine 原生预览，可切换皮肤、保存工程或按源版本导出。');
        }
        session.acquire(current);
      }
      if (RENDER_TOOLS.has(name)) await state.player?.prepareSpinePreview();
      const payload = await tool.run(args);
      if (RENDER_TOOLS.has(name)) {
        const anim = typeof args.animation === 'string' ? args.animation : state.player?.animation?.name ?? null;
        session.noteRender(anim, typeof args.frame === 'number' ? args.frame : null);
      }
      const content: Array<Record<string, unknown>> = [{ type: 'text', text: JSON.stringify(payload, null, 2) }];
      if (args.inline === true && INLINE_IMAGE_TOOLS.has(name) && payload && typeof payload === 'object') {
        const rec = payload as Record<string, unknown>;
        const imgPath = typeof rec.out === 'string' ? rec.out : typeof rec.partOut === 'string' ? rec.partOut : '';
        if (imgPath && /\.png$/i.test(imgPath) && exists(imgPath)) {
          content.push({ type: 'image', data: readFile(imgPath).toString('base64'), mimeType: 'image/png' });
        }
      }
      reply(id, { content });
    } catch (error) {
      const message2 = error instanceof Error ? error.message : String(error);
      reply(id, { content: [{ type: 'text', text: message2 }], isError: true });
    } finally {
      session.setProject(state.name ? safeTargetKey(state.name) : null);
      session.flush();
    }
    return;
  }
  if (id !== undefined) replyError(id, -32601, `method not found: ${method}`);
}

const arr = (description: string, items: Record<string, unknown> = { type: 'string' }) => ({ type: 'array', items, description });
const bool = (description: string) => ({ type: 'boolean', description });
const any = (description: string) => ({ description });
const loose = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required });

const keyEasing = {
  description: '补间模式、数值，或贝塞尔控制点',
  anyOf: [
    { type: 'string', enum: ['linear', 'stepped', 'easeIn', 'easeOut', 'easeInOut'] },
    { type: 'number' },
    { type: 'array', items: { type: 'number' }, minItems: 4 },
  ],
};
const boneKeyClamp = bool('显式允许把越界帧限制在 0..duration，并返回钳制警告（默认 false）');
const boneKeyProperties = {
  bone: str('骨骼'), frame: num('帧号，有效范围 0..duration（含末帧）'), animation: str('显式指定的目标动画'), clamp: boneKeyClamp,
  x: num('x 位移增量'), y: num('y 位移增量'), rotate: num('旋转增量（度，顺时针为正）'),
  rotation: num('rotate 别名'), shear: num('斜切增量（度）'), scaleX: num('x 缩放倍率'), scaleY: num('y 缩放倍率'),
  easing: keyEasing, curve: keyEasing, remove: bool('删除该帧'),
};
const slotKeyColorProperties = Object.fromEntries(SLOT_COLOR_CHANNELS.map((channel) => [channel,
  num(channel.endsWith('M') ? '颜色乘数（100 为原值）' : '颜色偏移（0 为原值）'),
]));

const STUDIO_TOOLS: ToolDef[] = [
  { name: 'project_new', description: '新建空工程（root 骨骼 + idle 动画），放进工作区并开启自动同步。', inputSchema: obj({ name: str('工程名'), frameRate: num('帧率，默认 24') }, ['name']), run: (a) => studio.projectNew(state, a as never) },
  { name: 'project_import', description: '导入角色目录、DragonBones 目录、Spine 3.8 / 4.2 / 4.3 JSON 或 .skel（带图集或独立 PNG）、layers.json。可同步到工作区。', inputSchema: obj({ path: str('路径'), name: str('工程名（默认目录名）'), prefer: { type: 'string', enum: ['dragonbones', 'spine', 'layers'], description: '角色目录下优先用哪种来源' }, sync: bool('写入工作区并自动同步（默认 true）') }, ['path']), run: (a) => studio.projectImport(state, a as never) },
  { name: 'project_open', description: '打开编辑器页签（activeTab:true / tabId）、工作区工程（name）或磁盘 *_ske.json（file）。按 file 打开后，先用 project_save 绑定工作区再写入，或明确传 sync:false 进行内存编辑。编辑器未保存的改动会先同步再打开。', inputSchema: obj({ name: str('工作区工程名'), activeTab: bool('true=直接打开 BoneStudio 当前激活的项目页签（支持外部 .dbproj 协作镜像）'), tabId: str('打开 editor_tabs 返回的指定页签 ID'), collabKey: str('协作键（工作区名或 @collab:<id>）'), file: str('*_ske.json'), texture: str('*_tex.json（默认查找同名前缀的图集）'), image: str('图集 png（默认按 imagePath 找）'), sync: bool('仅用于 file，false=明确允许仅在内存编辑') }, []), run: (a) => studio.projectOpen(state, a as never, { sessionId: session.id, agentName: session.rec.displayName }) },
  { name: 'project_save', description: '保存到工作区 projects/<name>/ 并开启自动同步（编辑器对应项目页签会实时原地更新）。', inputSchema: obj({ name: str('另存为的名字') }, []), run: (a) => studio.projectSave(state, a as never) },
  { name: 'project_list', description: '列出工作区里的工程，并附带 BoneStudio 当前打开的项目页签列表。', inputSchema: obj({}, []), run: () => studio.projectList() },
  { name: 'editor_tabs', description: '查询 BoneStudio 软件当前打开的所有项目页签（含 activeTabId、来源类型、dirty 状态与锁定情况）。要操作用户正在看的工程时先调它。', inputSchema: obj({}, []), run: () => studio.editorTabs() },
  { name: 'image_add', description: '把一张 PNG 加入图集（自动重排），挂到插槽上（插槽不存在就在 bone 下新建）。x/y 是相对骨骼的位置（y 向下），scale/scaleX/scaleY 写入显示变换。', inputSchema: obj({ file: str('PNG 路径'), slot: str('插槽名（默认=文件名）'), bone: str('父骨骼（默认根骨骼）'), x: num('x'), y: num('y'), rotation: num('角度（顺时针）'), region: str('区域名（默认=文件名）'), scale: num('等比缩放（写入显示变换 scX/scY，默认 1）'), scaleX: num('x 缩放（覆盖 scale）'), scaleY: num('y 缩放（覆盖 scale）') }, ['file']), run: (a) => studio.imageAdd(state, a as never) },
  { name: 'layers_add', description: '批量导入分层 PNG（layers.json 风格），原点=画布底边中点。', inputSchema: obj({ layers: arr('[{file,name,bone,left,top}]', { type: 'object' }), canvasWidth: num('画布宽'), canvasHeight: num('画布高') }, ['layers', 'canvasWidth', 'canvasHeight']), run: (a) => studio.layersAdd(state, a as never) },
  { name: 'slot_create', description: '在骨骼下新建空插槽。', inputSchema: obj({ name: str('插槽名'), bone: str('父骨骼') }, ['name', 'bone']), run: (a) => studio.slotCreate(state, a as never) },
  { name: 'slot_update', description: '改插槽：换父骨骼（保持世界位置）、当前附件/显示索引、颜色 {rM,gM,bM,aM 0-100}、混合模式、绘制顺序 zIndex、显示对象变换 transform{x,y,rotation,scaleX,scaleY,…}（display 选哪个，mode set/offset；未加权网格顶点同步变换）。', inputSchema: loose({ slot: str('插槽'), bone: str('新父骨骼'), attachment: str('附件名（空串=隐藏）'), displayIndex: num('显示索引'), color: { type: 'object' }, blendMode: str('normal/add/multiply/screen'), zIndex: num('绘制顺序位置（0=最底）'), transform: { type: 'object', description: '显示对象变换（相对父骨骼）：x,y,rotation(度),skX,skY,scaleX,scaleY,scale,pivotX,pivotY', properties: { x: { type: 'number' }, y: { type: 'number' }, rotation: { type: 'number' }, skX: { type: 'number' }, skY: { type: 'number' }, scaleX: { type: 'number' }, scaleY: { type: 'number' }, scale: { type: 'number' }, pivotX: { type: 'number' }, pivotY: { type: 'number' } } }, display: { description: '要改哪个显示对象：索引或名字（默认当前显示）' }, mode: { type: 'string', enum: ['set', 'offset'], description: 'set=覆盖（默认）；offset=x/y/rotation 增量、scale 倍率' } }, ['slot']), run: (a) => studio.slotUpdate(state, a as never) },
  { name: 'mesh_create', description: '把插槽的图片显示对象转成 cols×rows 均匀矩形网格（轮廓顶点在前）。', inputSchema: obj({ slot: str('插槽'), cols: num('列数，默认 2'), rows: num('行数，默认 2'), display: num('显示索引（默认当前）') }, ['slot']), run: (a) => studio.meshCreate(state, a as never) },
  {
    name: 'mesh_auto',
    description: '自动生成网格（对应编辑器「编辑网格 → 自动生成」）：按插槽贴图 Alpha 通道自动追踪轮廓点（密度 density 1~5），可选生成六角交错内部控制点（interior，默认 true）并做约束 Delaunay 三角剖分。支持图片或已有网格（重新生成时会替换网格并清空旧权重与该槽位 FFD 轨道，保持原世界位置/缩放/旋转不变，可 history_undo 撤销并自动同步到已打开页签）。',
    inputSchema: obj({
      slot: str('目标插槽名'),
      density: num('轮廓与内点密度 1~5（整数，默认 3，数值越大顶点越密）'),
      interior: bool('是否在轮廓内部自动生成六角交错控制点（默认 true；false 仅保留轮廓顶点）'),
      padding: num('轮廓沿外法线外扩像素边距（默认 1.5，避免抗锯齿边缘被裁切；0 表示不外扩）'),
      tolerance: num('Alpha 二值化容差 0~254（默认 1，alpha > tolerance 视为实体）'),
      display: any('可选：显示对象下标或名称（默认当前显示）'),
      skin: str('可选：皮肤名（默认当前皮肤）'),
    }, ['slot']),
    run: (a) => studio.meshAuto(state, a as never),
  },
  {
    name: 'mesh_bind_joint',
    description: '单片连续弯曲（肘、膝、软袖）：将一张跨关节的图片或未加权网格绑定到直接父子骨骼。校验原轮廓并输出绑定前、绑定后和测试角度的 PNG 联系表，可 inline:true 看图。只写一个撤销步骤，预览不写入动画。用之前先检查插槽和骨骼位置。',
    inputSchema: obj({
      slot: str('当前皮肤下跨关节的单片插槽'),
      parent: str('关节近端骨骼，如上臂'),
      child: str('关节远端骨骼，须是 parent 的直接子骨骼，如前臂'),
      out: str('联系表 PNG 路径，须为新文件'),
      angles: { type: 'array', items: { type: 'number', minimum: -180, maximum: 180 }, minItems: 1, maxItems: 4, description: '子骨骼相对绑定姿态的非零角度，顺时针为正，默认 [45, 90]' },
      density: num('轮廓网格密度 1~5，默认 5'),
      tolerance: num('轮廓 Alpha 容差 0~254，默认 1'),
      inline: bool('在 MCP 响应里附上联系表 PNG'),
    }, ['slot', 'parent', 'child', 'out']),
    run: (a) => studio.meshBindJoint(state, a as never),
  },
  { name: 'weights_auto', description: '按顶点到骨骼线段的距离给网格自动蒙皮（每顶点最多 maxInfluences 根）。', inputSchema: obj({ slot: str('网格插槽'), bones: arr('参与蒙皮的骨骼'), maxInfluences: num('默认 2'), falloff: num('距离衰减指数，默认 2') }, ['slot', 'bones']), run: (a) => studio.weightsAuto(state, a as never) },
  { name: 'ik_set', description: 'IK 约束：新建/修改/删除。bone=链末端骨骼（如前臂/小腿），chain 1=双骨（含父骨骼）0=单骨，target=目标骨骼（不能在链子树里），bendPositive 弯曲方向（DB y 向下坐标，true=顺时针侧），weight 0-1。同名已存在则修改；remove:true 删除。导出 Spine 4.2 为 ik 约束(mix=weight)，DragonBones 原样保留。', inputSchema: loose({ name: str('约束名'), bone: str('链末端骨骼'), target: str('目标骨骼'), chain: num('1=双骨(默认) 0=单骨'), bendPositive: bool('弯曲方向'), weight: num('0-1'), remove: bool('删除') }, []), run: (a) => studio.ikSet(state, a as never) },
  { name: 'snap_to_reference', description: '参考垫图吸附：把部件（插槽当前显示对象，图片或网格）在附近小范围内搜索平移/旋转/少量缩放，按轮廓与边缘（倒角距离+剪影越界）而不是颜色和参考图对齐；父骨骼先、子部件后，并约束部件继续盖住本来盖住的关节点（不拉断）。reference=参考 PNG（白底或透明底），origin=世界原点在参考图里的像素坐标（默认底边中点），scale=参考图像素/世界单位。radius 搜索半径(px，默认24)、strength 吸附强度 0-1(默认1)、rotRange ±度(默认8)、scaleRange ±比例(默认0.06)；apply:false 只评估返回 IoU。返回 iouBefore/iouAfter 与每个部件的位移。', inputSchema: loose({ reference: str('参考图 PNG 路径'), origin: { type: 'array', items: { type: 'number' } }, scale: num('像素/世界单位'), slots: { type: 'array', items: { type: 'string' } }, exclude: { type: 'array', items: { type: 'string' } }, radius: num('搜索半径 px'), strength: num('0-1'), rotRange: num('±度'), scaleRange: num('±比例'), joints: bool('关节约束(默认 true)'), apply: bool('false=只评估'), passes: num('迭代轮数'), minVisible: num('可见轮廓比例下限(默认0.35)，低于则不动'), prior: num('位移先验权重(默认0.15)'), overlayOut: str('apply:false 时输出叠图 PNG（红=缺、青=多）') }, ['reference']), run: (a) => studio.snapToReference(state, a as never) },
  { name: 'fit_contour', description: '轮廓双向贴合（网格变形）：网格部件的剪影边界逐点沿法线找参考图轮廓，青色（部件多盖、原图是背景）向内收，红色（原图有、没有任何部件盖住）向外拉，修正量用高斯核摊到网格顶点。被上层部件挡住的位置不算青色；关节 jointKeep 半径内（切口重叠/延伸）不动。建议在 snap_to_reference + weld_joints(texture) + 较密 mesh_create 之后、weights_auto 之前做（加权网格也支持）。maxShift 最大修正 px(默认12)、sigma 摊开半径(默认10)、iterations(默认2)。', inputSchema: loose({ reference: str('参考图 PNG'), origin: { type: 'array', items: { type: 'number' } }, scale: num('像素/世界单位'), slots: { type: 'array', items: { type: 'string' } }, exclude: { type: 'array', items: { type: 'string' } }, maxShift: num('最大修正 px'), jointKeep: num('关节保留半径 px(默认22)'), sigma: num('摊开半径'), iterations: num('迭代') }, ['reference']), run: (a) => studio.fitContour(state, a as never) },
  { name: 'mesh_stretch', description: '网格单边拉伸：把网格靠 edge(top/bottom/left/right，世界坐标) 那一边的顶点推 amount 像素，向对边线性衰减（span=衰减距离，默认整块高/宽）。用于脖子下端伸进领口补洞、切口做重叠。', inputSchema: loose({ slot: str('网格插槽'), edge: str('top|bottom|left|right'), amount: num('像素'), span: num('衰减距离'), from: str('另一条边的就近权重 top|bottom|left|right（如 edge=left from=bottom：只撑开下端）'), fromSpan: num('from 方向衰减距离') }, ['slot', 'edge', 'amount']), run: (a) => studio.meshStretch(state, a as never) },
  { name: 'region_erase', description: '擦掉部件贴图里的一块椭圆（区域像素坐标 [cx,cy,rx,ry]，feather 羽化 px）：如把衣服领口里面的深色洞挖空，让下层脖子露出来、伸进领口重叠。', inputSchema: loose({ slot: str('插槽'), ellipse: { type: 'array', items: { type: 'number' } }, feather: num('羽化 px') }, ['slot', 'ellipse']), run: (a) => studio.regionErase(state, a as never) },
  { name: 'skin_list', description: '列出当前工程的所有皮肤（Armature.skin[]）与当前激活皮肤。', inputSchema: obj({}, []), run: () => studio.skinList(state) },
  { name: 'skin_set', description: '切换当前皮肤（只换插槽→显示对象映射，骨架与全部动画不动；后续 render_frame / render_animation 即用该皮肤渲染）。', inputSchema: obj({ name: str('皮肤名（默认皮肤可传空串 "" 或 "default"）') }, ['name']), run: (a) => studio.skinSet(state, a as never) },
  { name: 'skin_clone', description: '从现有皮肤深拷贝出一套新皮肤（保留全部网格顶点、UV、蒙皮权重与局部变换）并切过去；接着对各插槽调 region_swap 即可做成换装皮肤，与原皮肤共存。', inputSchema: obj({ name: str('新皮肤名'), from: str('源皮肤名（默认当前皮肤）') }, ['name']), run: (a) => studio.skinClone(state, a as never) },
  { name: 'region_swap', description: '原地换某插槽的贴图 PNG（不动骨骼、关节、网格顶点、UV、蒙皮权重与任何动画）：非默认皮肤会自动分配独立图集区域（<skin>__<slot>），不覆盖默认皮肤；keepSize=true(默认)会把新图双线性缩放到原区域尺寸，因此网格 UV 0..1 与绑定变换 100% 兼容。', inputSchema: loose({ slot: str('插槽名'), file: str('新贴图 PNG 路径'), display: { description: '显示对象下标或名字（默认当前显示）' }, skin: str('目标皮肤名（默认当前皮肤）'), keepSize: bool('缩放到原区域像素尺寸以保持网格/变换（默认 true）') }, ['slot', 'file']), run: (a) => studio.regionSwap(state, a as never) },
  { name: 'paint_inspect', description: '查看一个插槽的修图图层；outDir 可导出原图、合成图及每层补丁/蒙版 PNG，供 AI 看图。坐标均是插槽贴图像素。', inputSchema: loose({ slot: str('插槽名'), skin: str('皮肤名'), display: any('显示对象下标或名称'), outDir: str('导出图片目录') }, ['slot']), run: (a) => studio.paintInspect(state, a as never) },
  { name: 'paint_layer_add', description: '给插槽添加一张透明 PNG 修图补丁；只保存可编辑图层，不立即改图集。mask=empty 后可用笔刷逐步显露。', inputSchema: loose({ slot: str('插槽名'), skin: str('皮肤名'), display: any('显示对象'), file: str('补丁 PNG 路径'), name: str('图层名称'), x: num('左上角 x，贴图像素'), y: num('左上角 y，贴图像素'), mask: { type: 'string', enum: ['full', 'empty'] } }, ['slot', 'file']), run: (a) => studio.paintLayerAdd(state, a as never) },
  { name: 'paint_mask_stroke', description: '在修图图层的蒙版上刷一笔；points 为贴图像素折线，reveal 显露补丁，erase 隐藏补丁。', inputSchema: loose({ slot: str('插槽名'), skin: str('皮肤名'), display: any('显示对象'), layer: str('图层 id'), points: arr('[[x,y],...]', { type: 'array', items: { type: 'number' } }), radius: num('笔刷半径 px'), feather: num('边缘羽化比例 0..1'), mode: { type: 'string', enum: ['reveal', 'erase'] } }, ['slot', 'layer', 'points', 'radius', 'mode']), run: (a) => studio.paintMaskStroke(state, a as never) },
  { name: 'paint_layer_update', description: '调整补丁位置、缩放、旋转、不透明度、显隐或图层顺序；fillTransparent 可把补丁颜色外推到透明区域，避免旧残影透出，最终轮廓仍由原 alpha 控制。', inputSchema: loose({ slot: str('插槽名'), skin: str('皮肤名'), display: any('显示对象'), layer: str('图层 id'), name: str('名称'), x: num('左上角 x'), y: num('左上角 y'), scaleX: num('水平倍率'), scaleY: num('垂直倍率'), rotation: num('顺时针角度'), opacity: num('0..1'), visible: bool('是否显示'), fillTransparent: bool('将补丁颜色外推到透明像素后再按原 alpha 合成'), index: num('目标顺序，0 为底层') }, ['slot', 'layer']), run: (a) => studio.paintLayerUpdate(state, a as never) },
  { name: 'paint_layer_remove', description: '移除一张修图图层，可用 history_undo 恢复。', inputSchema: loose({ slot: str('插槽名'), skin: str('皮肤名'), display: any('显示对象'), layer: str('图层 id') }, ['slot', 'layer']), run: (a) => studio.paintLayerRemove(state, a as never) },
  { name: 'paint_preview', description: '输出未烘焙的部件合成 PNG；可同时输出指定动作帧的整角色预览，不修改工程。默认锁定原贴图 alpha。inline:true 可在结果中附带图片块。', inputSchema: loose({ slot: str('插槽名'), skin: str('皮肤名'), display: any('显示对象'), partOut: str('部件 PNG 输出路径'), frameOut: str('整角色 PNG 输出路径'), animation: str('动作'), frame: num('帧'), setup: bool('绑定姿态'), width: num('预览宽'), height: num('预览高'), preserveAlpha: bool('保留原透明度，默认 true'), inline: bool('true=在 MCP 响应中直接附带 base64 PNG 图片') }, ['slot', 'partOut']), run: (a) => studio.paintPreview(state, a as never) },
  { name: 'paint_bake', description: '将指定部件的补丁与蒙版烘焙到当前皮肤独立图集区域；paint_layers.json 保留原图和全部图层，可重做/撤销。', inputSchema: loose({ slot: str('插槽名'), skin: str('皮肤名'), display: any('显示对象'), preserveAlpha: bool('保留原透明度，默认 true') }, ['slot']), run: (a) => studio.paintBake(state, a as never) },
  { name: 'weld_joints', description: '关节缝隙闭合：自动找出父子骨骼关节两侧的部件。mode texture=把图片部件在关节附近的切口向外延伸 overlap 像素（最近色填充，做出重叠，要在 mesh_create 之前做）；weights=加权网格在关节带(±band px)内统一用父→子平滑权重，两侧网格同步变形像焊在一起；both(默认)两者都做。radius 关节影响半径、lateral 横向范围、exclude 排除配件插槽。', inputSchema: loose({ mode: str('texture|weights|both'), overlap: num('延伸像素'), radius: num('关节半径'), band: num('权重过渡带'), lateral: num('横向范围'), slots: { type: 'array', items: { type: 'string' } }, exclude: { type: 'array', items: { type: 'string' } } }, []), run: (a) => studio.weldJoints(state, a as never) },
  { name: 'ik_list', description: '列出 IK 约束。', inputSchema: obj({}, []), run: () => studio.ikList(state) },
  { name: 'weights_set', description: '精确设置某个顶点的权重 {骨骼名: 权重}（自动归一化）。', inputSchema: loose({ slot: str('网格插槽'), vertex: num('顶点下标'), weights: { type: 'object' } }, ['slot', 'vertex', 'weights']), run: (a) => studio.weightsSet(state, a as never) },
  { name: 'animation_create', description: '新建动画（或从 from 复制），设置时长（帧）与循环次数（0=无限）。', inputSchema: obj({ name: str('动画名'), duration: num('帧数'), playTimes: num('0=循环'), from: str('复制自') }, ['name']), run: (a) => studio.animationCreate(state, a as never) },
  { name: 'animation_update', description: '改动画：时长 / 循环次数 / 重命名 / 删除。', inputSchema: obj({ animation: str('动画名'), duration: num('帧数'), playTimes: num('循环'), rename: str('新名字'), remove: bool('删除') }, ['animation']), run: (a) => studio.animationUpdate(state, a as never) },
  {
    name: 'bone_key',
    description: '写指定动画的通道关键帧（相对绑定姿态的增量）：rotate / shear（度）、x / y（像素）、scaleX / scaleY（倍率）。remove:true 删除该帧。返回 animation、resolvedFrame、warnings 和 diff。',
    inputSchema: loose(boneKeyProperties, ['animation', 'bone', 'frame']),
    run: (a) => studio.boneKey(state, a as never),
  },
  {
    name: 'bone_keys',
    description: '批量写通道关键帧。每条目标动画取该条 animation 或批次 animation。共用一次撤销和同步，失败时返回出错的下标并回滚整批。返回逐条落点、警告和 diff。',
    inputSchema: {
      ...loose({ animation: str('未单独指定动画的批量项使用此值'), clamp: boneKeyClamp,
        keys: arr('关键帧列表', loose(boneKeyProperties, ['bone', 'frame'])) }, ['keys']),
      anyOf: [{ required: ['animation'] }, { properties: { keys: { items: { required: ['animation'] } } } }],
    },
    run: (a) => studio.boneKeys(state, a as never),
  },
  {
    name: 'slot_key',
    description: '写入插槽颜色、透明度或附件关键帧（attachment 空串=隐藏）。removeColor:true 删除该动画中指定插槽的整条颜色轨道。',
    inputSchema: loose({
      slot: str('插槽'), frame: num('帧（写入关键帧时必填）'), animation: str('动画'),
      color: obj(slotKeyColorProperties, []), attachment: str('附件名'), displayIndex: num('显示索引'), easing: keyEasing,
      removeColor: bool('true=删除整条颜色轨道，可省略 frame'),
    }, ['slot']),
    run: (a) => studio.slotKey(state, a as never),
  },
  {
    name: 'ffd_key',
    description: '网格顶点变形（FFD）关键帧：写入相对绑定网格顶点的局部坐标偏移增量 [dx0, dy0, ...]（单位像素，y 向下；未加权网格为父骨骼局部坐标，加权网格为绑定顶点空间，顶点顺序与 mesh_detail 一致）。不传 offset 时 vertices 长度须严格等于 vertexCount×2；传 offset（浮点轴起始下标，顶点 i 对应 i×2）时仅覆盖该连续子区间、其余分量为 0。frame 须在 0..duration 范围内。easing: "linear"|"stepped"|"easeIn"|"easeOut"|"easeInOut"|数字|[x1,y1,x2,y2]。remove:true 删除该帧。走协同写锁与撤销栈并自动同步到已打开页签。',
    inputSchema: obj({
      slot: str('网格插槽名'),
      frame: num('帧号（0..duration）'),
      animation: str('动画名（默认当前动画）'),
      vertices: arr('相对绑定顶点的偏移增量 [dx0, dy0, ...]（省略 offset 时长度须严格等于 vertexCount×2）', { type: 'number' }),
      offset: num('可选：浮点坐标轴起始下标（非负整数，顶点 i 从 i×2 开始），窗口外分量置 0'),
      easing: any('补间："linear"|"stepped"|"easeIn"|"easeOut"|"easeInOut"|数字|[x1,y1,x2,y2]'),
      curve: any('easing 别名'),
      remove: bool('true=删除该帧 FFD 关键帧（轨道清空时移除轨道）'),
    }, ['slot', 'frame']),
    run: (a) => studio.ffdKey(state, a as never),
  },
  {
    name: 'ffd_keys',
    description: '批量写入网格顶点变形（FFD）关键帧：keys=[{slot?, frame, offset?, vertices?, easing?, remove?}]。整批共用一次撤销快照（history_undo 一次全退）、任一项校验失败整批回滚、只同步一次。顶层可传默认 slot 与 animation。',
    inputSchema: obj({
      animation: str('默认动画名（单条 key 可覆盖）'),
      slot: str('默认网格插槽名（单条 key 可覆盖）'),
      keys: arr('FFD 关键帧列表', {
        type: 'object',
        properties: {
          slot: str('网格插槽名（可继承顶层 slot）'),
          frame: num('帧号（0..duration）'),
          animation: str('动画名（可继承顶层 animation）'),
          vertices: arr('偏移增量 [dx0, dy0, ...]', { type: 'number' }),
          offset: num('可选：浮点轴起始下标'),
          easing: any('补间'),
          curve: any('easing 别名'),
          remove: bool('删除该帧'),
        },
        required: ['frame'],
      }),
    }, ['keys']),
    run: (a) => studio.ffdKeys(state, a as never),
  },
  {
    name: 'ffd_get',
    description: '只读采样某网格插槽在指定帧的 FFD 顶点偏移（offsets）、基础/变形后局部顶点、非零变形顶点摘要及全部 FFD 关键帧帧号，用于自检。',
    inputSchema: obj({
      slot: str('网格插槽名'),
      frame: num('帧号（0..duration，缺省用当前播放头）'),
      animation: str('动画名（缺省用当前动画）'),
    }, ['slot']),
    run: (a) => studio.ffdGet(state, a as never),
  },
  { name: 'draw_order_key', description: '绘制顺序关键帧（§10.3-10）：在某帧把插槽顺序设为 order（插槽名，底→顶，可只给需要改的子集：其余插槽保持相对顺序并排在原位置）；remove:true 删除该帧的绘制顺序键。', inputSchema: loose({ frame: num('帧'), animation: str('动画（默认当前）'), order: arr('插槽名，底→顶'), remove: bool('删除该帧') }, ['frame']), run: (a) => studio.drawOrderKey(state, a as never) },
  { name: 'event_key', description: '在某帧加事件（导出到 Spine events）。', inputSchema: obj({ frame: num('帧'), name: str('事件名'), animation: str('动画'), kind: { type: 'string', enum: ['event', 'sound', 'action'], description: '类型' } }, ['frame', 'name']), run: (a) => studio.eventKey(state, a as never) },
  { name: 'render_frame', description: '无头渲染一帧为 PNG（软件光栅，和编辑器同一套姿态计算）。setup:true 渲染绑定姿态；bones:on/only 输出骨骼叠加层；fit:content 或 bounds 固定取景（返回 bounds）；inline:true 直接在 MCP 响应中附带图片块。', inputSchema: obj({ out: str('PNG 路径'), animation: str('动画'), frame: num('帧'), width: num('宽'), height: num('高'), background: { type: 'string', enum: ['light', 'dark', 'white', 'transparent'], description: '背景' }, setup: bool('绑定姿态'), fit: { type: 'string', enum: ['geometry', 'content'], description: '取景：geometry=四边形几何（默认，旧行为）；content=按不透明像素（图集重排/焊接后的透明边不改变取景，可复现）' }, bounds: { type: 'array', items: { type: 'number' }, description: '显式取景 [minX,minY,maxX,maxY]（世界坐标；返回值里有上次用的 bounds，传回即可同取景）' }, bones: { type: 'string', enum: ['off', 'on', 'only'], description: '骨骼叠加层：off=只画部件（默认）/ on=部件+骨骼 / only=只画骨骼（同取景，可配 transparent）' }, trim: num('按内容裁剪（§10.3-12）：>=0 时把输出裁到 alpha>0 包围盒外扩 trim 像素；返回 crop=[x,y,w,h]'), inline: bool('true=在 MCP 响应中直接附带 base64 PNG 图片') }, ['out']), run: (a) => studio.renderFrame(state, a as never) },
  { name: 'render_animation', description: '渲染整段动画：sheet（联系表 PNG，默认）/ frames（PNG 序列目录）/ gif / mp4（需要 ffmpeg）。sheet 格式支持 inline:true 直接返回图片块。', inputSchema: obj({ out: str('输出路径'), animation: str('动画'), format: { type: 'string', enum: ['sheet', 'frames', 'gif', 'mp4'], description: '格式' }, width: num('单帧宽'), height: num('单帧高'), step: num('帧步长'), columns: num('联系表列数'), background: { type: 'string', enum: ['light', 'dark', 'white', 'transparent'], description: '背景' }, fit: { type: 'string', enum: ['geometry', 'content'], description: '取景：geometry=四边形几何（默认，旧行为）；content=按不透明像素（图集重排/焊接后的透明边不改变取景，可复现）' }, bounds: { type: 'array', items: { type: 'number' }, description: '显式取景 [minX,minY,maxX,maxY]（世界坐标；返回值里有上次用的 bounds，传回即可同取景）' }, bones: { type: 'string', enum: ['off', 'on', 'only'], description: '骨骼叠加层：off=只画部件（默认）/ on=部件+骨骼 / only=只画骨骼（同取景，可配 transparent）' }, trim: num('按内容裁剪（§10.3-12）：>=0 时把输出裁到 alpha>0 包围盒外扩 trim 像素；返回 crop=[x,y,w,h]'), inline: bool('true=当输出为 PNG 联系表时在 MCP 响应中直接附带 base64 图片') }, ['out']), run: (a) => studio.renderAnimation(state, a as never) },
  { name: 'spine_export', description: '导出 Spine 骨架、图集和贴图。Spine 元件默认使用源版本，含专有特性时使用源版本保留数据。', inputSchema: obj({ outDir: str('输出目录'), version: { type: 'string', enum: ['4.3', '4.2', '4.1', '3.8', '3.6'], description: '目标版本（普通工程默认 4.2）' }, validate: bool('用匹配版本的运行时校验（默认 true）'), name: str('文件名'), curves: { type: 'string', enum: ['auto', 'bezier', 'bake'], description: '补间曲线写法。auto 按需烘焙，bezier 保留单段贝塞尔，bake 烘焙非线性补间。' } }, ['outDir']), run: (a) => studio.spineExport(state, a as never) },
  { name: 'dragonbones_export', description: '导出 DragonBones 5.5 包（*_ske.json + *_tex.json + *_tex.png）。', inputSchema: obj({ outDir: str('输出目录'), name: str('文件名') }, ['outDir']), run: (a) => studio.dragonbonesExport(state, a as never) },
  { name: 'editor_url', description: '通知正在运行的 BoneStudio 在项目标签页中打开/聚焦当前协作工程（可指定动画/帧/播放），不再要求外部浏览器单独开预览页。', inputSchema: obj({ animation: str('动画'), frame: num('帧'), play: bool('自动播放') }, []), run: (a) => studio.editorUrl(state, a as never) },
  { name: 'editor_screenshot', description: '用无头 Chrome 打开编辑器（dev server）里的当前工程并截图，验证编辑器预览。inline:true 可在结果中附带图片块。', inputSchema: obj({ out: str('PNG 路径'), animation: str('动画'), frame: num('帧'), width: num('视口宽'), height: num('视口高'), waitMs: num('等待渲染毫秒'), inline: bool('true=在 MCP 响应中直接附带 base64 PNG 图片') }, ['out']), run: (a) => studio.editorScreenshot(state, a as never) },
];
STUDIO_TOOLS.push(
  {
    name: 'skill_guide',
    description: '读取内置的 BoneStudio 骨骼动画工作指南（MCP 2.0 已内置，无需另装外部 Skill）：不传参返回章节目录与参考工程列表；传 topic 返回对应章节；传 example（如 "samurai-2d/build_samurai_mcp.mjs"）读取参考脚本。',
    inputSchema: obj({
      topic: str('主题：overview | coordinates | rigging | mesh | animation | art | reskin | verify | examples | all'),
      example: str('读取内置参考脚本，格式 "<demo>/<file>"，例如 "samurai-2d/build_samurai_mcp.mjs"'),
    }, []),
    run: (a) => runSkillGuide(a as { topic?: string; example?: string }),
  },
  {
    name: 'session_set',
    description: '先调用它：设置本会话在编辑器项目页签与「AI 协作」里显示的 agent 名字和当前任务（优先级高于 clientInfo.name / BONESTUDIO_AGENT_NAME）。返回会话 id 与持有的写锁。',
    inputSchema: obj({ name: str('agent 显示名，用你自己真实的身份，如 "My Agent·吕布攻击"'), task: str('一句话任务描述') }, []),
    run: (a) => {
      const { name, task } = a as { name?: string; task?: string };
      session.setAgent(name, task);
      return { sessionId: session.id, displayName: session.rec.displayName, nameSource: session.rec.nameSource, task: session.rec.task ?? null, file: session.file, project: session.rec.project ?? null, heldLocks: session.heldProjects() };
    },
  },
  {
    name: 'session_release',
    description: '完成本轮修改后调用：立即释放项目编辑锁，让 BoneStudio 对应项目页签立刻恢复可编辑（若忘记调用也会在 15 秒无写入后自动释放）。',
    inputSchema: obj({ project: str('可选：仅释放指定工程/collabKey，省略则释放本会话持有的全部锁') }, []),
    run: (a) => {
      const { project } = a as { project?: string };
      const released = session.release(project ? safeTargetKey(project) : undefined);
      return { sessionId: session.id, released, remainingLocks: session.heldProjects() };
    },
  },
);
TOOLS.push(...STUDIO_TOOLS);

const lines = createInterface({ input: process.stdin, terminal: false });
lines.on('line', (line: string) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    void handle(JSON.parse(trimmed) as Record<string, unknown>).catch((error) => {
      replyError(null, -32603, error instanceof Error ? error.message : String(error));
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    replyError(null, -32700, `parse error: ${message}`);
  }
});
