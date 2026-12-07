/**
 * 偏好设置（官方 `Menu.File.Setting` / `Setting.*`）。
 *
 * 条目与说明都取自官方界面文案（`界面文案表`）：
 *   Setting.ImageSmooth      图片平滑显示（线性过滤 vs 最近邻）
 *   Setting.BOColor          骨骼颜色
 *   Setting.BGSize           背景网格尺寸
 *   Setting.DeleteConfirmation 删除确认提示
 *   Setting.Reset            重置所有偏好设置
 *
 * 存储放在 localStorage —— 这是**编辑器偏好**，不进骨架/工程数据。
 */
/** GPU 后端偏好：`auto` = 先试 WebGPU，失败回退 WebGL（Pixi 的默认顺序） */
export type RendererPreference = 'auto' | 'webgl' | 'webgpu';

/**
 * 界面主题偏好：
 *   - `system` 跟随系统亮暗（`prefers-color-scheme`）
 *   - `dark`   固定深色（专业深色工具风）
 *   - `light`  固定浅色（浅色扁平效率风）
 */
export type ThemePreference = 'system' | 'dark' | 'light';

export const THEME_PREFERENCES: readonly ThemePreference[] = ['system', 'dark', 'light'];

export interface StudioSettings {
  /** 图片平滑显示：true = 线性过滤（可能发糊），false = 最近邻（锐利） */
  imageSmooth: boolean;
  /** 骨骼线框颜色（十六进制，如 `#6cc7ff`） */
  boneColor: string;
  /** 舞台背景棋盘的格子尺寸（px） */
  backgroundGridSize: number;
  /** 删除骨骼/插槽前是否弹确认 */
  deleteConfirmation: boolean;
  /** GPU 后端偏好（官方 Setting 没有这一项：这是编辑器性能选项） */
  rendererPreference: RendererPreference;
  /** 高性能渲染：优先帧率（关闭抗锯齿、限制像素比、高功耗 GPU 优先） */
  highPerformance: boolean;
  /** 界面主题：跟随系统 / 固定深色 / 固定浅色 */
  theme: ThemePreference;
}

export const SETTINGS_KEY = 'bonestudio.settings';

export const DEFAULT_SETTINGS: StudioSettings = {
  imageSmooth: true,
  // 与 StageRenderer.drawBoneOverlay 一直用的颜色保持一致
  boneColor: '#6cc7ff',
  backgroundGridSize: 100,
  deleteConfirmation: true,
  rendererPreference: 'auto',
  highPerformance: true,
  theme: 'system',
};

/** 读取设置；解析失败或字段非法时回落到默认值（逐字段校验，不整份丢弃）。 */
export function readSettings(storage: Pick<globalThis.Storage, 'getItem'> | null | undefined): StudioSettings {
  const raw = storage?.getItem(SETTINGS_KEY);
  if (!raw) return { ...DEFAULT_SETTINGS };
  let parsed: Partial<StudioSettings>;
  try {
    parsed = JSON.parse(raw) as Partial<StudioSettings>;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
  const out = { ...DEFAULT_SETTINGS };
  if (typeof parsed.imageSmooth === 'boolean') out.imageSmooth = parsed.imageSmooth;
  if (typeof parsed.boneColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(parsed.boneColor)) out.boneColor = parsed.boneColor;
  if (typeof parsed.backgroundGridSize === 'number' && parsed.backgroundGridSize >= 8 && parsed.backgroundGridSize <= 400) {
    out.backgroundGridSize = Math.round(parsed.backgroundGridSize);
  }
  if (typeof parsed.deleteConfirmation === 'boolean') out.deleteConfirmation = parsed.deleteConfirmation;
  if (parsed.rendererPreference === 'auto' || parsed.rendererPreference === 'webgl' || parsed.rendererPreference === 'webgpu') {
    out.rendererPreference = parsed.rendererPreference;
  }
  if (typeof parsed.highPerformance === 'boolean') out.highPerformance = parsed.highPerformance;
  if (parsed.theme === 'system' || parsed.theme === 'dark' || parsed.theme === 'light') out.theme = parsed.theme;
  return out;
}

export function writeSettings(storage: Pick<globalThis.Storage, 'setItem'> | null | undefined, settings: StudioSettings): void {
  try {
    storage?.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // 存储被禁用时静默忽略：偏好设置丢了不影响编辑数据
  }
}

/** `#rrggbb` → Pixi 用的 0xRRGGBB。 */
export function colorToNumber(color: string): number {
  return Number.parseInt(color.replace('#', ''), 16) || 0;
}

/**
 * 舞台辅助线（官方 `MenuItem-ruler` 辅助标尺 / `MenuItem-clearRulerLines` 清除所有辅助线）。
 *
 * 位置存**世界坐标**（与当前缩放/平移无关），所以缩放舞台时线仍贴在同一个世界位置。
 * 与偏好设置一样属于编辑器状态，存在 localStorage，不进骨架/工程数据。
 */
export interface GuideLine {
  /** `x` = 竖直辅助线（记 x 坐标）；`y` = 水平辅助线（记 y 坐标） */
  axis: 'x' | 'y';
  /** 世界坐标 */
  value: number;
}

export const GUIDES_KEY = 'bonestudio.guides';

/** 读取辅助线；过滤掉轴不合法或数值非有限的项。 */
export function readGuides(storage: Pick<globalThis.Storage, 'getItem'> | null | undefined): GuideLine[] {
  const raw = storage?.getItem(GUIDES_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is GuideLine => {
        if (!entry || typeof entry !== 'object') return false;
        const guide = entry as Partial<GuideLine>;
        return (guide.axis === 'x' || guide.axis === 'y')
          && typeof guide.value === 'number' && Number.isFinite(guide.value);
      })
      .map((guide) => ({ axis: guide.axis, value: Math.round(guide.value * 100) / 100 }));
  } catch {
    return [];
  }
}

export function writeGuides(
  storage: Pick<globalThis.Storage, 'setItem'> | null | undefined, guides: readonly GuideLine[],
): void {
  try {
    storage?.setItem(GUIDES_KEY, JSON.stringify(guides));
  } catch {
    // 存储不可用时静默忽略
  }
}

/**
 * 「最近打开」列表（官方欢迎页 `Welcome.project` 一带的入口）。
 *
 * 浏览器里**无法按路径重新打开本地文件**（没有持久化的文件权限），所以：
 *   - 样例（`kind: 'sample'`）记名字，点击可以直接重新载入；
 *   - 本地文件（`kind: 'file'`）只记文件名，点击时提示重新选择 —— 诚实反映平台限制；
 *   - 工作区工程（`kind: 'workspace'`）记 `projects/<name>` 的工程名，点击按最新版本重新载入。
 */
export interface RecentEntry {
  kind: 'sample' | 'file' | 'workspace';
  name: string;
  /** 最近一次打开的时间戳 */
  at: number;
  /** 桌面版外部工程磁盘主路径（文件或文件夹） */
  filePath?: string;
  /** 桌面版多选打开时的原始文件路径列表 */
  paths?: string[];
  /** 是否以文件夹形式打开 */
  isFolder?: boolean;
  /** 格式展示标签（如 DragonBones 工程 (.dbproj)） */
  formatLabel?: string;
}

export type RecentInput = Omit<RecentEntry, 'at'> & { at?: number };

export const RECENTS_KEY = 'bonestudio.recents';
export const RECENTS_MAX = 12;

export function recentIdentityMatch(
  a: Pick<RecentEntry, 'kind' | 'name' | 'filePath'>,
  b: Pick<RecentEntry, 'kind' | 'name' | 'filePath'>,
): boolean {
  if (a.kind !== b.kind) return false;
  if (a.filePath && b.filePath) {
    return a.filePath.toLowerCase() === b.filePath.toLowerCase();
  }
  if (!a.filePath && !b.filePath) return a.name === b.name;
  return false;
}

export function normalizeRecentEntry(raw: unknown): RecentEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Partial<RecentEntry>;
  if (item.kind !== 'sample' && item.kind !== 'file' && item.kind !== 'workspace') return null;
  if (typeof item.name !== 'string' || !item.name.trim()) return null;
  const out: RecentEntry = {
    kind: item.kind,
    name: item.name,
    at: typeof item.at === 'number' && Number.isFinite(item.at) ? item.at : 0,
  };
  if (typeof item.filePath === 'string' && item.filePath.trim()) out.filePath = item.filePath.trim();
  if (Array.isArray(item.paths)) {
    const cleanPaths = item.paths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
    if (cleanPaths.length > 0) out.paths = cleanPaths;
  }
  if (typeof item.isFolder === 'boolean') out.isFolder = item.isFolder;
  if (typeof item.formatLabel === 'string' && item.formatLabel.trim()) out.formatLabel = item.formatLabel.trim();
  return out;
}

export function sanitizeRecentsList(list: unknown): RecentEntry[] {
  if (!Array.isArray(list)) return [];
  const out: RecentEntry[] = [];
  for (const item of list) {
    const norm = normalizeRecentEntry(item);
    if (!norm) continue;
    if (out.some((existing) => recentIdentityMatch(existing, norm))) continue;
    out.push(norm);
  }
  return out.sort((a, b) => b.at - a.at).slice(0, RECENTS_MAX);
}

export function pushRecentToList(list: readonly RecentEntry[], entry: RecentInput, now = Date.now()): RecentEntry[] {
  const norm = normalizeRecentEntry({ ...entry, at: entry.at ?? now });
  if (!norm) return [...list].slice(0, RECENTS_MAX);
  return [
    norm,
    ...list.filter((item) => !recentIdentityMatch(item, norm)),
  ].slice(0, RECENTS_MAX);
}

export function removeRecentFromList(
  list: readonly RecentEntry[],
  target: Pick<RecentEntry, 'kind' | 'name' | 'filePath'>,
): RecentEntry[] {
  return list.filter((item) => !recentIdentityMatch(item, target));
}

/** 读取最近列表：坏数据回落空数组，非法项逐条过滤。 */
export function readRecents(storage: Pick<globalThis.Storage, 'getItem'> | null | undefined): RecentEntry[] {
  const raw = storage?.getItem(RECENTS_KEY);
  if (!raw) return [];
  try {
    return sanitizeRecentsList(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function writeRecents(storage: Pick<globalThis.Storage, 'setItem'> | null | undefined, list: readonly RecentEntry[]): void {
  try {
    storage?.setItem(RECENTS_KEY, JSON.stringify(list.slice(0, RECENTS_MAX)));
  } catch {
    // 存储不可用时静默忽略
  }
}

/** 把一项推到最前（同 kind + filePath 或 kind + name 去重），只保留 RECENTS_MAX 条，并写回存储。 */
export function pushRecent(
  storage: Pick<globalThis.Storage, 'getItem' | 'setItem'> | null | undefined,
  entry: RecentInput,
  now = Date.now(),
): RecentEntry[] {
  const next = pushRecentToList(readRecents(storage), entry, now);
  writeRecents(storage, next);
  return next;
}

export function removeRecent(
  storage: Pick<globalThis.Storage, 'getItem' | 'setItem'> | null | undefined,
  target: Pick<RecentEntry, 'kind' | 'name' | 'filePath'>,
): RecentEntry[] {
  const next = removeRecentFromList(readRecents(storage), target);
  writeRecents(storage, next);
  return next;
}

export function clearRecents(storage: Pick<globalThis.Storage, 'setItem'> | null | undefined): void {
  writeRecents(storage, []);
}
