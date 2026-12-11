import { Player } from '../../core/player';
import { decodeDbbin } from '../../core/parse/dbbinDecode';
import { MESH_DENSITY_THRESHOLDS } from '../../core/meshOutline';
import type { DbTextureAtlasData } from '../../core/types';
import type { MenuDef, ToolId } from '../chrome';

/** 官方 `Mesh.densityNumArr`：密度 1~5 对应的轮廓阈值（越大点越多）。 */
export const DENSITY_THRESHOLDS: readonly number[] = MESH_DENSITY_THRESHOLDS;

/** 官方网格编辑器 `_11511` 的四个工具（外加兼容旧的「添加边线」）；工具离开这一组即退出编辑。 */
export const MESH_EDIT_TOOLS: readonly ToolId[] = ['mesh', 'meshAdd', 'meshDelete', 'meshOutline', 'meshEdge'];

/** `type: "surface"` bones recovered by the binary reader (grid size + deform key count). */
export function decodeSurfaceBones(json: unknown): Array<{ name: string; vertices: number; timelines: number }> {
  const out: Array<{ name: string; vertices: number; timelines: number }> = [];
  const doc = json as {
    armature?: Array<{
      bone?: Array<{ name?: string; type?: unknown; vertices?: unknown[] }>;
      animation?: Array<{ surface?: Array<{ frame?: unknown[] }> }>;
    }>;
  };
  for (const armature of doc.armature ?? []) {
    const timelines = (armature.animation ?? []).flatMap((animation) => animation.surface ?? []).length;
    for (const bone of armature.bone ?? []) {
      if (bone.type === 'surface') {
        out.push({ name: bone.name ?? '', vertices: (bone.vertices?.length ?? 0) / 2, timelines });
      }
    }
  }
  return out;
}

/** 当前页签被 AI 锁定时：禁用会改动当前文档的菜单项；保留新建/打开/切页签/关闭、偏好设置、播放、视图、窗口、AI 与帮助 */
const READONLY_FILE_ALLOW = new Set([
  '新建项目…',
  '打开项目…',
  '打开项目文件夹…',
  '最近打开',
  '关闭项目',
  '偏好设置…',
]);
const READONLY_HELP_BLOCK = new Set(['插件管理…', '插件管理...']);
const READONLY_PROJECT_IO = new Set(['保存项目', '项目另存为…', '打包保存工程（含贴图）', '导出…']);
export function readonlyMenus(menus: MenuDef[], allowProjectIO = false): MenuDef[] {
  return menus.map((m) => {
    if (m.label === '编辑') {
      return { ...m, items: m.items.map((it) => (it.kind === 'sep' ? it : { ...it, disabled: true })) };
    }
    if (m.label === '文件') {
      return {
        ...m,
        items: m.items.map((it) => (
          it.kind === 'sep' || (it.label && (READONLY_FILE_ALLOW.has(it.label) || (allowProjectIO && READONLY_PROJECT_IO.has(it.label))))
            ? it
            : { ...it, disabled: true, children: undefined }
        )),
      };
    }
    if (m.label === '帮助') {
      return {
        ...m,
        items: m.items.map((it) => (
          it.kind === 'sep' || !(it.label && READONLY_HELP_BLOCK.has(it.label))
            ? it
            : { ...it, disabled: true }
        )),
      };
    }
    return m;
  });
}

export interface SampleDef {
  name: string;
  skeleton: string;
  texture: string;
  image: string;
  /** 文件所在路由：内置示例 `/dbsamples`（缺省），AI 工程 `/aiprojects` */
  root?: string;
  /** 来源：`'ui'` 表示用户通过编辑器「新建项目」或「基于它新建」保存的用户项目，只归入「项目」分类，不进「AI 工程」 */
  source?: string;
}

export const AI_ROOT = '/aiprojects';
export const COLLAB_PREFIX = '@collab:';
export const rootOf = (sample: { root?: string }) => sample.root ?? '/dbsamples';

export function isCollabKey(key: string): boolean {
  return key.startsWith(COLLAB_PREFIX);
}

export function collabMirrorId(key: string): string | null {
  if (!isCollabKey(key)) return null;
  const id = key.slice(COLLAB_PREFIX.length).trim();
  return id && /^[\w.-]+$/.test(id) && !id.startsWith('.') ? id : null;
}

/** 为每个打开的文档生成稳定的协作键：工作区项目用工程名，非工作区项目用 `@collab:<slug>_<docId>` */
export function makeCollabKey(docId: string, name: string, workspaceName?: string): string {
  if (workspaceName && workspaceName.trim()) return workspaceName.trim();
  const slug = name.replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'tab';
  const suffix = docId.replace(/[^\w-]+/g, '_');
  return `${COLLAB_PREFIX}${slug}_${suffix}`;
}

export interface AiProjectState {
  thumb: string;
  lockedBy: { sessionId: string; displayName: string; lastTool?: string | null; expiresAt?: string | null } | null;
}

export interface PendingLoad {
  skeleton?: unknown;
  texture?: DbTextureAtlasData;
  imageUrl?: string;
  /** 打开的 .dbproj 外壳：保存时原样写回（stage / library / timeline 不丢） */
  project?: Record<string, unknown>;
  /** .dbproj 的文件名（去掉扩展名后用作保存的默认名） */
  projectName?: string;
  /** 内置样例在 samples 根下的相对目录（页签「打开项目所在资源管理器」） */
  sampleDir?: string;
  /** `sampleDir` 属于哪个根：内置示例 `/dbsamples`（缺省）或 AI 工作区 `/aiprojects` */
  dirSource?: 'samples' | 'ai';
  /** 文档属于工作区工程 `projects/<name>` 时记名字：Ctrl+S 写回该项目而不是下载文件 */
  workspaceName?: string;
  /** 工程文件声明的初始当前元件名（如 `currentArmatureName`） */
  initialArmature?: string;
  /** 打开来源：Spine 导入的文档在页签/提示里标出来（保存仍是普通 DB 工程） */
  source?: 'file' | 'spine';
  /** 桌面版外部工程磁盘主路径（Ctrl+S 覆盖与资源管理器定位） */
  externalPath?: string;
}

export interface NoticeAction {
  label: string;
  onAction: () => void;
}

/** P-09 可自定义的工具键：键 -> [动作 id, 工具 id]（官方 `Setting.hotkey`） */
export const HOTKEY_TOOL_KEYS: Record<string, [string, ToolId]> = {
  q: ['tool.select', 'select'],
  w: ['tool.pose', 'pose'],
  e: ['tool.bone', 'bone'],
  r: ['tool.weight', 'weight'],
  z: ['tool.move', 'move'],
  x: ['tool.rotate', 'rotate'],
  c: ['tool.scale', 'scale'],
  v: ['tool.free', 'free'],
};

/** P-19 一份打开的文档（页签）：自带 Player、图集 URL 与撤销栈 */
export interface OpenDocument {
  id: string;
  name: string;
  /** AI 协作唯一键：工作区项目为其工程名，外部/临时项目为 `@collab:<mirrorId>` */
  collabKey: string;
  player: Player;
  atlasUrl: string | null;
  texture: DbTextureAtlasData | null;
  history: { stack: string[]; index: number };
  /** 内置样例目录；本机文件打开时浏览器不给路径，留空 */
  sampleDir?: string;
  /** `sampleDir` 属于哪个根：内置示例（缺省）或 AI 工作区 */
  dirSource?: 'samples' | 'ai';
  /** 保存元数据：切页签时恢复到 projectRef / projectNameRef / workspaceRef */
  project?: Record<string, unknown>;
  projectName?: string;
  workspaceName?: string;
  /** 最近一次打开或保存时的骨架+图集指纹，用于判断是否有未保存更改 */
  savedSignature?: string;
  /** 窗口退出前按当前内容复核，覆盖第一次编辑尚未压入撤销栈的情况。 */
  savedContentSignature?: string;
  dirty?: boolean;
  /** 桌面版外部工程磁盘路径 */
  externalPath?: string;
}

export function computeDocumentSignature(
  player: Player | null, texture: DbTextureAtlasData | null, atlasUrl: string | null,
): string {
  if (!player) return '';
  return JSON.stringify([player.doc.raw, texture, atlasUrl]);
}

/**
 * 未保存判定用撤销栈顶快照与保存时快照比较。
 * 早年这里对整份骨架做序列化（337 骨骼的工程单次几百毫秒），而它会被渲染路径与
 * MCP 标签页心跳反复调用，直接拖垮打开与播放；撤销栈里本来就存着同一份快照，
 * 比较字符串即可，零成本。
 */
/** 撤销栈顶快照：保存成功后作为新的「未修改」基准，与 isDocumentDirty 的比较口径一致。 */
export function historyTopSig(doc: OpenDocument): string {
  return doc.history.stack[doc.history.index] ?? '';
}

export function isDocumentDirty(doc: OpenDocument, epoch?: number): boolean {
  void epoch;
  if (doc.savedSignature === undefined) return Boolean(doc.dirty);
  const top = doc.history.stack[doc.history.index] ?? '';
  return top !== doc.savedSignature;
}

/** Canvas backdrops. `checker` mirrors DragonBones 的舞台底纹
 *  (`assets/stage/canvasBg.png`, 16x16 white/#cccccc) — measured, see docs/UX-DESIGN.md. */
export const STAGE_BACKGROUNDS = [
  // official stage grid: black/white checker, one cell = 100 px at 100% zoom
  { id: 'checker', name: '棋盘（100px 格）', css: 'repeating-conic-gradient(#ffffff 0% 25%, #cccccc 0% 50%) 50% / 100px 100px' },
  { id: 'checkerDark', name: '深色棋盘', css: 'repeating-conic-gradient(#2c2d33 0% 25%, #24252b 0% 50%) 50% / 100px 100px' },
  // 暖纸底 + 纸纹斑点 + 可调网格（100px 会被 backgroundGridSize 替换）
  {
    id: 'paper',
    name: '暖纸面',
    css: 'radial-gradient(rgba(168, 110, 52, 0.13) 1px, transparent 1.4px) 0 0 / 9px 9px, '
      + 'repeating-linear-gradient(90deg, rgba(168, 110, 52, 0.10) 0 1px, transparent 1px 100px) 0 0 / 100px 100px, '
      + 'repeating-linear-gradient(0deg, rgba(168, 110, 52, 0.10) 0 1px, transparent 1px 100px) 0 0 / 100px 100px, '
      + '#fff5e4',
  },
  { id: 'studioDark', name: '工作室深灰', css: '#2b2c31' },
  { id: 'dark', name: '深灰', css: '#2b2b2b' },
  { id: 'mid', name: '中灰', css: '#808080' },
  { id: 'light', name: '浅灰', css: '#e6e6e6' },
  { id: 'white', name: '白色', css: '#ffffff' },
  { id: 'doc', name: '文档背景色', css: '' },
];

/** 欢迎页封面 / 悬停预览用：从示例目录新建一个独立的 Player（绑定姿态），不碰当前工程。 */
export async function fetchSamplePreview(sample: SampleDef): Promise<{ player: Player; imageUrl: string }> {
  const skeleton = sample.skeleton.toLowerCase().endsWith('.dbbin')
    ? decodeDbbin(await fetch(`${rootOf(sample)}/${sample.skeleton}`).then((r) => r.arrayBuffer())).json
    : await fetch(`${rootOf(sample)}/${sample.skeleton}`).then((r) => r.json());
  const texture = await fetch(`${rootOf(sample)}/${sample.texture}`).then((r) => r.json()) as DbTextureAtlasData;
  const imageUrl = URL.createObjectURL(await fetch(`${rootOf(sample)}/${sample.image}`).then((r) => r.blob()));
  const player = new Player(skeleton, texture);
  player.playing = false;
  player.setupPose = true;
  player.position = 0;
  player.applyPose();
  return { player, imageUrl };
}

export function downloadText(text: string, filename: string, type = 'application/json') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  // 立刻 revoke 会在大文件（如整份 Spine JSON）还没写完时把下载取消掉 —— e2e 实测踩到
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function blobToDataUrl(url: string): Promise<string | null> {
  return fetch(url)
    .then((response) => response.blob())
    .then((blob) => new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    }))
    .catch(() => null);
}

export function downloadBinary(bytes: Uint8Array, filename: string) {
  downloadBlob(new Blob([bytes as unknown as BlobPart], { type: 'application/octet-stream' }), filename);
}

/** 工作区保存结果：exists=同名、locked=agent 持锁、invalid=名字非法、unavailable=没有 dev server */
export type WorkspaceSaveResult =
  | { ok: true; name: string }
  | { ok: false; reason: 'exists' | 'locked' | 'invalid' | 'unavailable' | 'error'; detail?: string };

/** 保存失败的人话原因 */
export function workspaceSaveReason(result: Extract<WorkspaceSaveResult, { ok: false }>): string {
  if (result.reason === 'exists') return '同名工程已存在';
  if (result.reason === 'locked') return `工程正被 ${result.detail ?? 'agent'} 编辑`;
  if (result.reason === 'invalid') return '工程名只能用英文、数字、下划线、点或连字符';
  if (result.reason === 'unavailable') return '本地 dev server 不可用';
  return result.detail ?? '未知错误';
}

/** 新建工程默认名去重：NewProject、NewProject-2、NewProject-3… */
export function uniqueProjectName(base: string, existing: Array<{ name: string }>): string {
  const names = new Set(existing.map((entry) => entry.name));
  if (!names.has(base)) return base;
  for (let i = 2; i < 1000; i++) if (!names.has(`${base}-${i}`)) return `${base}-${i}`;
  return `${base}-${Date.now()}`;
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  // 立刻 revoke 会在大文件（如整份 Spine JSON）还没写完时把下载取消掉 —— e2e 实测踩到
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function downloadJson(data: unknown, filename: string) {
  downloadText(JSON.stringify(data), filename);
}

/** 目录选择句柄的最小类型（`showDirectoryPicker` 不一定在 TS 的 lib.dom 里）。 */
export interface DirectoryHandleLike {
  getFileHandle(name: string, options?: { create?: boolean }): Promise<{
    createWritable(): Promise<{ write(data: Blob | string): Promise<void>; close(): Promise<void> }>;
  }>;
}

/** Chrome 的 File System Access API；Safari/Firefox 上为 undefined。 */
export function directoryPicker(): (() => Promise<DirectoryHandleLike>) | null {
  const picker = (window as unknown as { showDirectoryPicker?: () => Promise<DirectoryHandleLike> }).showDirectoryPicker;
  return typeof picker === 'function' ? picker.bind(window) : null;
}

/** 往选定的目录里写一个文件（用于 DragonBones 的导出目录约定）。 */
export async function writeDirectoryFile(dir: DirectoryHandleLike, filename: string, data: Blob | string, type = 'application/json'): Promise<void> {
  const handle = await dir.getFileHandle(filename, { create: true });
  const writable = await handle.createWritable();
  await writable.write(typeof data === 'string' ? new Blob([data], { type }) : data);
  await writable.close();
}
