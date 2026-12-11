/**
 * MCP「工作室」工具：工程生命周期、素材导入、插槽/网格/权重、通道关键帧、预览渲染、导出、编辑器联动。
 * Studio tools for the MCP server: project lifecycle, pipeline import, slots/meshes/weights, channel keys,
 * headless preview rendering, Spine 4.x / DragonBones export and live editor sync.
 *
 * 所有写工具都先 `checkpoint`（与 tools.ts 共用撤销栈），成功后若工程在工作区里则自动同步（编辑器 live 重载）。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Player } from '../core/player';
import { animationNumber, serializeSkeletonData, SLOT_COLOR_CHANNELS } from '../core/parse/ske';
import { packAtlas, serializeTextureAtlas } from '../core/export/atlas';
import { exportSpineAsset } from '../core/export/spineAsset';
import { serializeSpineSkeleton } from '../core/export/spine';
import { serializeDragonBonesExport, type SpineVersion } from '../core/import/spineSource';
import { readNativeSpineRuntime } from '../core/import/spineNative/runtime';
import type { SpineJson } from '../core/import/spineCommon';
import { addAnimation, cloneAnimation, removeAnimation, setAnimationDuration } from '../core/animEdit';
import { addSlot, setSlotColorKeyframe, setSlotDisplayKeyframe } from '../core/slotEdit';
import { addEventFrame } from '../core/eventEdit';
import { removeZOrderKeyframe, setZOrderKeyframe } from '../core/zorderEdit';
import { deleteFfdKeyframe, ffdFrameStarts, ffdTimelineOf, removeFfdTrack, setFfdKeyframe } from '../core/ffdEdit';
import { isBakedMesh } from '../core/meshEdit';
import { buildMeshFromOutline, MESH_DENSITY_THRESHOLDS, outlineFromAlpha } from '../core/meshOutline';
import { sampleFfd, sampleSlotTimeline } from '../core/runtime/animation';
import { emptySkeleton } from '../core/project/newProject';
import { displayPivotOffset, Skeleton } from '../core/runtime/skeleton';
import { apply, invert, matFromTransform, multiply, type Mat2D } from '../core/runtime/math';
import { animationBounds, animationContentBounds, drawBoneOverlay, itemsBounds, renderItems, renderPlayer, type Bounds } from '../core/render/softRaster';
import type { DbAnimationData, DbArmatureData, DbBoneTimeline, DbColorTransform, DbDisplayData, DbSkeletonData, DbSlotData, DbTextureAtlasData } from '../core/types';
import { blitRaster, cropRaster, decodePng, encodePng, type RasterImage } from '../tools/png';
import { importCharacter } from '../tools/pipelineImport';
import { validateSpineExport } from '../tools/spineValidate';
import { findEditorUrl, loadFromWorkspace, projectsDir, readManifest, requestEditorFocus, requestEditorSync, saveToWorkspace, safeTargetKey } from './workspace';
import { collabMirrorId, isCollabKey, listActiveLocks, readEditorState } from './session';
import type { EditorState } from './tools';
import { capture, pushUndo, restore, stacksOf } from './history';
import { rebaseSlotDisplays } from '../core/bindCompensate';
import { addIkConstraint, removeIkConstraint, setIkConstraint, validateIkConstraint } from '../core/ikEdit';
import { blankMask, composePaint, strokeMask, type PaintDocument, type PaintLayer, type PaintStack } from './paintRaster';

export interface StudioState extends EditorState {
  name?: string;
  tex?: DbTextureAtlasData | null;
  page?: RasterImage | null;
  /** 工程在工作区或协作镜像中：每次写入后自动同步到编辑器对应 Tab */
  autoSync?: boolean;
  /** 直接打开外部文件时，先绑定工作区或显式选择内存编辑。 */
  requiresWorkspace?: boolean;
  /** 关联的编辑器 Tab ID（若从编辑器打开的 Tab 切入） */
  tabId?: string | null;
  lastSync?: { dir: string; rev?: number } | null;
  paint?: PaintDocument;
}

const need = (s: StudioState): Player => { if (!s.player) throw new Error('no project open — call project_new / project_import / project_open first'); return s.player; };
const armatureOf = (s: StudioState): DbArmatureData => need(s).skeleton.armature;

export function assertWriteTarget(s: StudioState): void {
  if (s.requiresWorkspace) {
    throw new Error('当前文件尚未绑定工作区。请先用 project_save 保存到工作区，或用 project_open 按 name / activeTab / collabKey 打开协作工程。仅在内存编辑时可用 project_open({file, sync:false})。');
  }
}

/** 写操作包装：拍快照，执行并同步，再提交撤销记录。 */
export function write<T>(s: StudioState, fn: () => T, opts: { rebuild?: boolean } = {}): T & { synced?: string | null } {
  assertWriteTarget(s);
  const snap = capture(s);
  const before = s.player && { animation: s.player.animation?.name, position: s.player.position, setup: s.player.setupPose };
  try {
    const out = fn();
    if (opts.rebuild !== false) s.player?.rebuildSkeleton();
    const synced = s.autoSync ? sync(s).dir : null;
    if (snap) {
      pushUndo(s, snap);
      stacksOf(s).redo.length = 0;
    }
    return { ...(out as object), synced, undoDepth: s.undo?.length ?? 0 } as unknown as T & { synced?: string | null };
  } catch (e) {
    if (snap) restore(s, snap);
    if (before && s.player) {
      if (before.animation && s.player.animation?.name !== before.animation) s.player.setAnimation(before.animation);
      s.player.setupPose = before.setup;
      s.player.seek(before.position);
    }
    throw e;
  }
}

function sync(s: StudioState, name?: string): { dir: string; rev?: number } {
  const p = need(s);
  if (!s.tex || !s.page) throw new Error('project has no texture atlas yet');
  const entry = saveToWorkspace(name ?? s.name ?? p.doc.name ?? 'project', serializeSkeletonData(p.doc), s.tex, encodePng(s.page));
  const paintFile = join(entry.dir, 'paint_layers.json');
  const pending = `${paintFile}.${process.pid}.tmp`;
  writeFileSync(pending, JSON.stringify(s.paint ?? { version: 1, stacks: {} }));
  renameSync(pending, paintFile);
  const stem = collabMirrorId(entry.name) ?? entry.name;
  s.lastSync = { dir: entry.dir, rev: entry.rev };
  s.path = join(entry.dir, `${stem}_ske.json`);
  return s.lastSync;
}

/** 供 tools.ts 等底层写工具调用：若工程已挂载工作区或协作镜像，立刻落盘以触发软件热更新 */
export function syncIfAuto(s: StudioState): void {
  if (s.autoSync && s.player && s.tex && s.page) sync(s);
}

/** 从工作区或协作镜像重新加载最新快照到内存（保持当前动画与播放头） */
export function reloadFromWorkspace(s: StudioState, key: string): void {
  const prevAnim = s.player?.animation?.name;
  const prevPos = s.player?.position ?? 0;
  const prevSetup = s.player?.setupPose ?? true;
  const w = loadFromWorkspace(key);
  setProject(s, w.key, w.ske, w.tex, decodePng(w.png));
  const paintFile = join(w.dir, 'paint_layers.json');
  if (existsSync(paintFile)) {
    const saved = JSON.parse(readFileSync(paintFile, 'utf8')) as PaintDocument;
    if (saved.version === 1 && saved.stacks && typeof saved.stacks === 'object') s.paint = saved;
  }
  if (s.player) {
    if (prevAnim && s.player.animationNames().includes(prevAnim)) s.player.setAnimation(prevAnim);
    s.player.setupPose = prevSetup;
    s.player.seek(prevPos);
  }
  s.autoSync = true;
  s.lastSync = { dir: w.dir };
  s.path = join(w.dir, `${w.stem}_ske.json`);
}

function setProject(s: StudioState, name: string, ske: unknown, tex: DbTextureAtlasData | null, page: RasterImage | null): void {
  s.player = new Player(ske, tex);
  s.name = name; s.tex = tex; s.page = page;
  s.requiresWorkspace = false;
  s.undo = []; s.redo = []; s.undoDropped = 0;
  s.paint = { version: 1, stacks: {} };
}

/** 用新的图集重建 Player（保持当前动画名和位置） */
function rebuildPlayer(s: StudioState): void {
  const p = need(s);
  const anim = p.animation?.name;
  const pos = p.position;
  const setup = p.setupPose;
  const skin = p.skeleton.skinName;
  const next = new Player(JSON.parse(serializeSkeletonData(p.doc)), s.tex ?? null);
  if (skin !== undefined) next.skeleton.setSkin(skin);
  if (anim) next.setAnimation(anim);
  next.setupPose = setup;
  next.seek(pos);
  s.player = next;
}

function summary(s: StudioState): Record<string, unknown> {
  const p = need(s);
  const a = p.skeleton.armature;
  return {
    name: s.name, bones: a.bone.length, slots: a.slot?.length ?? 0,
    animations: (a.animation ?? []).map((x) => ({ name: x.name, duration: x.duration, playTimes: x.playTimes })),
    frameRate: p.frameRate, regions: s.tex?.SubTexture?.length ?? 0,
    workspace: s.autoSync ? s.lastSync?.dir ?? null : null,
  };
}

/* ---------------- 工程 ---------------- */

export function projectNew(s: StudioState, args: { name: string; frameRate?: number }): unknown {
  const ske = emptySkeleton({ name: args.name, frameRate: args.frameRate ?? 24 } as never) as unknown as DbSkeletonData;
  const arm = ske.armature?.[0];
  if (arm) {
    if (!arm.bone?.length) arm.bone = [{ name: 'root', transform: {} } as never];
    if (!arm.animation?.length) arm.animation = [{ name: 'idle', duration: 24, playTimes: 0, bone: [], slot: [] } as never];
    arm.skin ??= [{ name: '', slot: [] } as never];
    arm.slot ??= [];
  }
  const page: RasterImage = { width: 4, height: 4, rgba: new Uint8Array(64) };
  const tex = { name: args.name, imagePath: `${args.name}_tex.png`, width: 4, height: 4, SubTexture: [] } as DbTextureAtlasData;
  setProject(s, args.name, ske, tex, page);
  s.autoSync = true;
  sync(s);
  return summary(s);
}

export function projectImport(s: StudioState, args: { path: string; name?: string; prefer?: 'dragonbones' | 'spine' | 'layers'; sync?: boolean }): unknown {
  const pkg = importCharacter(args.path, { name: args.name, prefer: args.prefer });
  setProject(s, pkg.name, JSON.parse(JSON.stringify(pkg.ske)), pkg.tex, decodePng(pkg.png));
  s.autoSync = args.sync !== false;
  if (s.autoSync) sync(s);
  const spine = pkg.ske.armature[0]?.spineSource;
  return { ...summary(s), source: pkg.source, from: pkg.from, ...(spine ? { spine: { version: spine.version, format: spine.format, features: spine.features } } : {}) };
}

export async function projectOpen(
  s: StudioState,
  args: { name?: string; tabId?: string; activeTab?: boolean; collabKey?: string; file?: string; texture?: string; image?: string; sync?: boolean },
  ctx?: { sessionId?: string; agentName?: string },
): Promise<unknown> {
  const editor = readEditorState(projectsDir());

  // 1) 按编辑器当前活动 Tab / 指定 tabId / collabKey 打开（支持工作区工程与外部 .dbproj 协作镜像）
  if (args.activeTab || args.tabId || args.collabKey) {
    let tab = args.tabId
      ? editor?.tabs.find((t) => t.id === args.tabId)
      : args.collabKey
        ? editor?.tabs.find((t) => t.collabKey === args.collabKey)
        : editor?.tabs.find((t) => t.active) ?? (editor?.activeTabId ? editor.tabs.find((t) => t.id === editor.activeTabId) : undefined);

    if (!tab && args.collabKey) {
      const w = loadFromWorkspace(args.collabKey);
      setProject(s, w.key, w.ske, w.tex, decodePng(w.png));
      s.autoSync = true;
      s.tabId = null;
      s.lastSync = { dir: w.dir };
      s.path = join(w.dir, `${w.stem}_ske.json`);
      return { ...summary(s), collabKey: w.key, isCollab: isCollabKey(w.key) };
    }
    if (!tab) {
      throw new Error(
        args.tabId
          ? `editor tab not found: ${args.tabId} (call editor_tabs to inspect open tabs)`
          : 'no active tab open in BoneStudio editor (open a project tab or pass name / file)',
      );
    }
    const targetKey = tab.collabKey;
    const mirror = isCollabKey(targetKey);
    if (mirror || tab.dirty) {
      const synced = await requestEditorSync({
        collabKey: targetKey,
        tabId: tab.id,
        reason: mirror ? 'mirror' : 'flush',
        sessionId: ctx?.sessionId ?? null,
        agentName: ctx?.agentName ?? null,
      });
      if (!synced.ok) {
        if (mirror) throw new Error(`同步编辑器页签「${tab.name}」到协作镜像失败：${synced.error ?? '未知错误'}`);
        // 工作区项目若同步失败但磁盘已有文件，降级警告不强行阻断
      }
    }
    const w = loadFromWorkspace(targetKey);
    setProject(s, w.key, w.ske, w.tex, decodePng(w.png));
    const paintFile = join(w.dir, 'paint_layers.json');
    if (existsSync(paintFile)) {
      const saved = JSON.parse(readFileSync(paintFile, 'utf8')) as PaintDocument;
      if (saved.version !== 1 || !saved.stacks || typeof saved.stacks !== 'object') throw new Error('invalid paint_layers.json');
      s.paint = saved;
    }
    s.autoSync = true;
    s.tabId = tab.id;
    s.lastSync = { dir: w.dir };
    s.path = join(w.dir, `${w.stem}_ske.json`);
    return {
      ...summary(s),
      tabId: tab.id,
      tabName: tab.name,
      tabKind: tab.kind,
      collabKey: w.key,
      isCollab: mirror,
      syncedFromEditor: mirror || tab.dirty,
    };
  }

  // 2) 按工作区工程名打开（若该工程在编辑器里正打开且有未保存修改，先同步再读）
  if (args.name) {
    const key = safeTargetKey(args.name);
    const openTab = editor?.tabs.find((t) => t.collabKey === key || t.workspaceName === key || t.name === args.name);
    if (openTab && isCollabKey(openTab.collabKey) && !readManifest().samples.some((m) => m.name === key)) {
      // 用户按名字点了一个外部已打开的 Tab（不在工作区里）→ 自动走镜像协作
      return projectOpen(s, { tabId: openTab.id }, ctx);
    }
    if (openTab && openTab.dirty) {
      await requestEditorSync({
        collabKey: openTab.collabKey,
        tabId: openTab.id,
        reason: 'flush',
        sessionId: ctx?.sessionId ?? null,
        agentName: ctx?.agentName ?? null,
      });
    }
    const w = loadFromWorkspace(key);
    setProject(s, w.key, w.ske, w.tex, decodePng(w.png));
    const paintFile = join(w.dir, 'paint_layers.json');
    if (existsSync(paintFile)) {
      const saved = JSON.parse(readFileSync(paintFile, 'utf8')) as PaintDocument;
      if (saved.version !== 1 || !saved.stacks || typeof saved.stacks !== 'object') throw new Error('invalid paint_layers.json');
      s.paint = saved;
    }
    s.autoSync = true;
    s.tabId = openTab?.id ?? null;
    s.lastSync = { dir: w.dir };
    s.path = join(w.dir, `${w.stem}_ske.json`);
    return { ...summary(s), tabId: s.tabId, syncedFromEditor: Boolean(openTab?.dirty) };
  }

  // 3) 按磁盘文件路径打开
  if (!args.file) throw new Error('give name (workspace project), activeTab/tabId (editor tab), or file');
  const sibling = args.file.replace(/_ske\.json$/i, '_tex.json');
  const texture = args.texture ?? (sibling !== args.file && existsSync(sibling) ? sibling : undefined);
  const tex = texture ? JSON.parse(readFileSync(texture, 'utf8')) as DbTextureAtlasData : null;
  const img = args.image ?? (tex && texture ? join(dirname(texture), tex.imagePath) : undefined);
  const page = img && existsSync(img) ? decodePng(readFileSync(img)) : null;
  const doc = JSON.parse(readFileSync(args.file, 'utf8'));
  setProject(s, String(doc.name ?? 'project'), doc, tex, page);
  s.autoSync = false; s.tabId = null; s.path = args.file;
  s.requiresWorkspace = args.sync !== false;
  return { ...summary(s), writeMode: s.requiresWorkspace ? 'unbound' : 'memory' };
}

export function projectSave(s: StudioState, args: { name?: string }): unknown {
  const r = sync(s, args.name || undefined);
  if (args.name) {
    s.name = args.name;
    s.tabId = null;
  }
  s.autoSync = true;
  s.requiresWorkspace = false;
  return { ...summary(s), dir: r.dir, rev: r.rev };
}

export function editorTabs(): unknown {
  const dir = projectsDir();
  const editor = readEditorState(dir);
  const locks = listActiveLocks(dir);
  if (!editor) {
    return {
      editorRunning: false,
      activeTabId: null,
      showingWelcome: true,
      tabs: [],
      hint: 'BoneStudio 编辑器尚未连接，可直接操作工作区工程（project_list / project_open）。',
    };
  }
  return {
    editorRunning: true,
    activeTabId: editor.activeTabId,
    showingWelcome: editor.showingWelcome,
    updatedAt: editor.updatedAt,
    tabs: editor.tabs.map((tab) => {
      const lock = locks[tab.collabKey];
      return {
        ...tab,
        lockedBy: lock ? { sessionId: lock.sessionId, displayName: lock.displayName ?? lock.sessionId, lastTool: lock.lastTool ?? null, expiresAt: lock.expiresAt ?? null } : null,
      };
    }),
  };
}

export function projectList(): unknown {
  const dir = projectsDir();
  const editor = readEditorState(dir);
  return {
    dir,
    projects: readManifest().samples,
    editorRunning: Boolean(editor),
    activeTabId: editor?.activeTabId ?? null,
    editorTabs: editor?.tabs ?? [],
  };
}

export function syncAfterHistory(s: StudioState, result: unknown): unknown {
  const changed = result as { undone?: boolean; redone?: boolean };
  if ((changed.undone || changed.redone) && s.autoSync) sync(s);
  return result;
}

/* ---------------- 素材 / 插槽 ---------------- */

function boneWorlds(arm: DbArmatureData): Mat2D[] { return new Skeleton(arm).bindWorld; }

/** 把一张 PNG 放进图集（整页重排），返回区域名 */
function addRegion(s: StudioState, name: string, img: RasterImage): string {
  const stem = collabMirrorId(s.name ?? '') ?? s.name ?? 'project';
  const tex = s.tex ?? ({ name: stem, imagePath: `${stem}_tex.png`, SubTexture: [] } as DbTextureAtlasData);
  const page = s.page ?? { width: 1, height: 1, rgba: new Uint8Array(4) };
  const existing = (tex.SubTexture ?? []).filter((t) => t.name !== name).map((t) => ({ meta: t, img: cropRaster(page, t.x, t.y, t.width, t.height) }));
  const sources = [...existing.map((e) => ({ name: e.meta.name, width: e.meta.width, height: e.meta.height, frameX: e.meta.frameX, frameY: e.meta.frameY, frameWidth: e.meta.frameWidth, frameHeight: e.meta.frameHeight })), { name, width: img.width, height: img.height }];
  const packed = packAtlas(sources, { padding: 2, maxWidth: 2048 });
  const out: RasterImage = { width: packed.width, height: packed.height, rgba: new Uint8Array(packed.width * packed.height * 4) };
  packed.placements.forEach((p, i) => blitRaster(out, i < existing.length ? existing[i].img : img, p.x, p.y));
  s.tex = serializeTextureAtlas(packed, { imagePath: `${stem}_tex.png`, name: stem });
  s.page = out;
  return name;
}

export function imageAdd(s: StudioState, args: { file: string; slot?: string; bone?: string; x?: number; y?: number; rotation?: number; region?: string; scale?: number; scaleX?: number; scaleY?: number }): unknown {
  const arm = armatureOf(s);
  const img = decodePng(readFileSync(args.file));
  const region = args.region ?? args.file.replace(/^.*[/\\]/, '').replace(/\.png$/i, '');
  return write(s, () => {
    addRegion(s, region, img);
    const bone = args.bone ?? arm.bone[0]?.name;
    let slotName = args.slot ?? region;
    let slot = arm.slot.find((x) => x.name === slotName);
    if (!slot) { const made = addSlot(need(s), bone, slotName); if (!made) throw new Error(`unknown bone: ${bone}`); slotName = made; slot = arm.slot.find((x) => x.name === slotName)!; }
    const skin = arm.skin?.[0] ?? (arm.skin = [{ name: '', slot: [] } as never])[0];
    let ss = skin.slot.find((x) => x.name === slotName);
    if (!ss) { ss = { name: slotName, display: [] }; skin.slot.push(ss); }
    const scX = args.scaleX ?? args.scale, scY = args.scaleY ?? args.scale;
    for (const [k, v] of [['scale', scX], ['scaleY', scY]] as const) if (v !== undefined && (!Number.isFinite(v) || v === 0)) throw new Error(`bad ${k}: ${v}`);
    ss.display.push({ name: region, transform: { x: args.x ?? 0, y: args.y ?? 0, ...(args.rotation ? { skX: args.rotation, skY: args.rotation } : {}), ...(scX !== undefined && scX !== 1 ? { scX } : {}), ...(scY !== undefined && scY !== 1 ? { scY } : {}) } });
    if ((slot.displayIndex ?? 0) < 0) slot.displayIndex = ss.display.length - 1;
    rebuildPlayer(s);
    return { slot: slotName, bone, region, size: [img.width, img.height], displayIndex: ss.display.length - 1, transform: ss.display[ss.display.length - 1].transform };
  });
}

/** 一次导入多层：`layers.json` 风格 [{file, name, left, top}]，坐标以画布底边中点为原点 */
export function layersAdd(s: StudioState, args: { layers: Array<{ file: string; name?: string; bone?: string; left: number; top: number }>; canvasWidth: number; canvasHeight: number }): unknown {
  const out: unknown[] = [];
  for (const l of args.layers) {
    const img = decodePng(readFileSync(l.file));
    out.push(imageAdd(s, { file: l.file, slot: l.name, bone: l.bone, x: l.left + img.width / 2 - args.canvasWidth / 2, y: l.top + img.height / 2 - args.canvasHeight }));
  }
  return { added: out.length, layers: out };
}

export function slotCreate(s: StudioState, args: { name: string; bone: string }): unknown {
  return write(s, () => { const n = addSlot(need(s), args.bone, args.name); if (!n) throw new Error(`unknown bone: ${args.bone}`); return { slot: n }; });
}

export interface DisplayTransformArgs { x?: number; y?: number; rotation?: number; skX?: number; skY?: number; scaleX?: number; scaleY?: number; scale?: number; pivotX?: number; pivotY?: number }

export function slotUpdate(s: StudioState, args: { slot: string; bone?: string; displayIndex?: number; attachment?: string; color?: Record<string, number>; blendMode?: string; zIndex?: number; transform?: DisplayTransformArgs; display?: number | string; mode?: 'set' | 'offset' }): unknown {
  const arm = armatureOf(s);
  return write(s, () => {
    const i = arm.slot.findIndex((x) => x.name === args.slot);
    if (i < 0) throw new Error(`unknown slot: ${args.slot}`);
    const slot = arm.slot[i];
    if (args.bone) {
      if (!arm.bone.some((b) => b.name === args.bone)) throw new Error(`unknown bone: ${args.bone}`);
      // 保持世界位置：把显示对象（所有 skin、含缩放/斜切）的局部变换换算到新骨骼
      const W = boneWorlds(arm);
      rebaseSlotDisplays(arm, slot.name, W[arm.bone.findIndex((b) => b.name === slot.parent)], W[arm.bone.findIndex((b) => b.name === args.bone)]);
      slot.parent = args.bone;
    }
    if (args.attachment !== undefined) {
      const list = arm.skin?.[0]?.slot.find((x) => x.name === slot.name)?.display ?? [];
      const k = args.attachment === '' ? -1 : list.findIndex((d) => (d.name ?? d.path) === args.attachment);
      if (args.attachment !== '' && k < 0) throw new Error(`slot ${slot.name} has no display ${args.attachment}`);
      slot.displayIndex = k;
    }
    if (args.displayIndex !== undefined) slot.displayIndex = args.displayIndex;
    if (args.color) slot.color = { ...(slot.color ?? {}), ...args.color };
    if (args.blendMode) slot.blendMode = args.blendMode;
    if (args.zIndex !== undefined) {
      arm.slot.splice(i, 1);
      arm.slot.splice(Math.max(0, Math.min(arm.slot.length, args.zIndex)), 0, slot);
      arm.slot.forEach((x) => { if (x.z !== undefined) delete x.z; });
    }
    let display: unknown;
    if (args.transform && Object.keys(args.transform).length) display = setDisplayTransform(arm, slot.name, args.display, args.transform, args.mode ?? 'set');
    return { slot: slot.name, bone: slot.parent, displayIndex: slot.displayIndex ?? 0, zIndex: arm.slot.indexOf(slot), ...(display ? { display } : {}) };
  });
}

/**
 * 改槽位显示对象的变换（相对父骨骼）。display = 显示索引或名字（默认当前显示，隐藏时用 0）。
 * mode set：给出的分量直接覆盖；offset：x/y/rotation 为增量、scale* 为倍率。
 * 未加权网格：顶点整体做同样的仿射变化；加权网格不支持（顶点在绑定空间）。
 */
function setDisplayTransform(arm: DbArmatureData, slotName: string, which: number | string | undefined, t: DisplayTransformArgs, mode: 'set' | 'offset'): unknown {
  for (const [k, v] of Object.entries(t)) if (v !== undefined && !Number.isFinite(v)) throw new Error(`bad transform.${k}: ${v}`);
  const slot = arm.slot.find((x) => x.name === slotName)!;
  const list = arm.skin?.[0]?.slot.find((x) => x.name === slotName)?.display ?? [];
  const idx = typeof which === 'string' ? list.findIndex((d) => (d.name ?? d.path) === which) : which ?? Math.max(0, slot.displayIndex ?? 0);
  const d = list[idx];
  if (!d) throw new Error(`slot ${slotName} has no display ${which ?? idx}`);
  if (d.weights?.length) throw new Error(`${slotName} 是加权网格，显示变换无意义（改骨骼或用 mesh_stretch）`);
  const sx = t.scaleX ?? t.scale, sy = t.scaleY ?? t.scale;
  const old = { ...(d.transform ?? {}) };
  const next = { ...old };
  if (mode === 'offset') {
    if (t.x !== undefined) next.x = (old.x ?? 0) + t.x;
    if (t.y !== undefined) next.y = (old.y ?? 0) + t.y;
    if (t.rotation !== undefined) { next.skX = (old.skX ?? 0) + t.rotation; next.skY = (old.skY ?? 0) + t.rotation; }
    if (t.skX !== undefined) next.skX = (next.skX ?? 0) + t.skX;
    if (t.skY !== undefined) next.skY = (next.skY ?? 0) + t.skY;
    if (sx !== undefined) next.scX = (old.scX ?? 1) * sx;
    if (sy !== undefined) next.scY = (old.scY ?? 1) * sy;
  } else {
    if (t.x !== undefined) next.x = t.x;
    if (t.y !== undefined) next.y = t.y;
    if (t.rotation !== undefined) { const skew = (old.skX ?? 0) - (old.skY ?? 0); next.skY = t.rotation; next.skX = t.rotation + skew; }
    if (t.skX !== undefined) next.skX = t.skX;
    if (t.skY !== undefined) next.skY = t.skY;
    if (sx !== undefined) next.scX = sx;
    if (sy !== undefined) next.scY = sy;
  }
  for (const k of ['x', 'y', 'skX', 'skY', 'scX', 'scY'] as const) if (next[k] !== undefined) next[k] = +next[k]!.toFixed(4);
  if (d.type === 'mesh' && d.vertices) {
    // 未加权网格：顶点在父骨骼空间，按 新矩阵·旧矩阵⁻¹ 变换
    const M = multiply(matFromTransform(next), invert(matFromTransform(old)));
    for (let k = 0; k + 1 < d.vertices.length; k += 2) { const [x, y] = apply(M, d.vertices[k], d.vertices[k + 1]); d.vertices[k] = +x.toFixed(3); d.vertices[k + 1] = +y.toFixed(3); }
  }
  d.transform = next;
  if (t.pivotX !== undefined || t.pivotY !== undefined) d.pivot = { x: t.pivotX ?? d.pivot?.x ?? 0.5, y: t.pivotY ?? d.pivot?.y ?? 0.5 };
  return { index: idx, name: d.name ?? d.path, transform: d.transform, ...(d.pivot ? { pivot: d.pivot } : {}) };
}

/** 图片显示对象 → 网格（cols×rows 网格，轮廓顶点在前 → Spine hull 正确） */
export function meshCreate(s: StudioState, args: { slot: string; cols?: number; rows?: number; display?: number }): unknown {
  const arm = armatureOf(s);
  return write(s, () => {
    const ss = arm.skin?.[0]?.slot.find((x) => x.name === args.slot);
    const slot = arm.slot.find((x) => x.name === args.slot);
    const displayIdx = args.display ?? Math.max(0, slot?.displayIndex ?? 0);
    const d = ss?.display?.[displayIdx];
    if (!d) throw new Error(`slot ${args.slot} has no display`);
    if (d.type === 'mesh') throw new Error('already a mesh');
    const sub = s.tex?.SubTexture.find((t) => t.name === (d.path ?? d.name));
    if (!sub) throw new Error(`region not found: ${d.path ?? d.name}`);
    const w = d.width ?? sub.frameWidth ?? sub.width, h = d.height ?? sub.frameHeight ?? sub.height;
    const cols = Math.max(1, Math.round(args.cols ?? 2)), rows = Math.max(1, Math.round(args.rows ?? 2));
    const px = w * (d.pivot?.x ?? 0.5), py = h * (d.pivot?.y ?? 0.5);
    const M = matFromTransform(d.transform);
    const grid: Array<[number, number]> = [];
    for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++) grid.push([c / cols, r / rows]);
    const gi = (c: number, r: number) => r * (cols + 1) + c;
    const ring: number[] = [];
    for (let c = 0; c < cols; c++) ring.push(gi(c, 0));
    for (let r = 0; r < rows; r++) ring.push(gi(cols, r));
    for (let c = cols; c > 0; c--) ring.push(gi(c, rows));
    for (let r = rows; r > 0; r--) ring.push(gi(0, r));
    const order = [...ring, ...grid.map((_, i) => i).filter((i) => !ring.includes(i))];
    const remap = new Map(order.map((g, i) => [g, i]));
    const vertices: number[] = [], uvs: number[] = [];
    for (const g of order) {
      const [u, v] = grid[g];
      // 网格顶点 uv 是相对区域（裁切后）矩形；这里区域未裁切时两者一致
      const [x, y] = apply(M, u * w - px, v * h - py);
      vertices.push(+x.toFixed(3), +y.toFixed(3)); uvs.push(+u.toFixed(6), +v.toFixed(6));
    }
    const triangles: number[] = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const a = remap.get(gi(c, r))!, b = remap.get(gi(c + 1, r))!, cc = remap.get(gi(c + 1, r + 1))!, dd = remap.get(gi(c, r + 1))!;
      triangles.push(a, b, cc, a, cc, dd);
    }
    const edges: number[] = [];
    for (let i = 0; i < ring.length; i++) edges.push(i, (i + 1) % ring.length);
    const mesh: DbDisplayData = { type: 'mesh', name: d.name, ...(d.path ? { path: d.path } : {}), width: w, height: h, vertices, uvs, triangles, edges, userEdges: [] };
    ss!.display[displayIdx] = mesh;
    // 重建网格时清掉该槽位可能残留的旧 FFD 轨道，避免顶点数变化导致错位
    for (const anim of arm.animation ?? []) removeFfdTrack(anim, args.slot);
    return { slot: args.slot, vertices: vertices.length / 2, triangles: triangles.length / 3, hull: ring.length };
  });
}

/** 最小二乘拟合 2D 仿射变换 `(sx, sy) -> (dx, dy)`，供重跑 `mesh_auto` 时无跳变还原已有网格的父骨骼局部放置。 */
function fitAffine2D(pairs: Array<{ sx: number; sy: number; dx: number; dy: number }>): Mat2D | null {
  const n = pairs.length;
  if (n < 3) return null;
  let mx = 0, my = 0, mdx = 0, mdy = 0;
  for (const p of pairs) { mx += p.sx; my += p.sy; mdx += p.dx; mdy += p.dy; }
  mx /= n; my /= n; mdx /= n; mdy /= n;
  let sxx = 0, sxy = 0, syy = 0, sux = 0, suy = 0, svx = 0, svy = 0;
  for (const p of pairs) {
    const ux = p.sx - mx, uy = p.sy - my;
    const vx = p.dx - mdx, vy = p.dy - mdy;
    sxx += ux * ux; sxy += ux * uy; syy += uy * uy;
    sux += ux * vx; suy += uy * vx;
    svx += ux * vy; svy += uy * vy;
  }
  const det = sxx * syy - sxy * sxy;
  if (!Number.isFinite(det) || Math.abs(det) <= 1e-8) return null;
  const a = (syy * sux - sxy * suy) / det;
  const c = (-sxy * sux + sxx * suy) / det;
  const b = (syy * svx - sxy * svy) / det;
  const d = (-sxy * svx + sxx * svy) / det;
  const tx = mdx - a * mx - c * my;
  const ty = mdy - b * mx - d * my;
  if (![a, b, c, d, tx, ty].every(Number.isFinite)) return null;
  return [a, b, c, d, tx, ty];
}

/** 从已有网格的绑定姿态顶点 + UV 反算出「贴图区域像素 → 父骨骼局部坐标」仿射矩阵。 */
function existingMeshPixelToLocal(
  arm: DbArmatureData,
  slot: DbSlotData,
  d: DbDisplayData,
  sub: { width: number; height: number },
): Mat2D | null {
  const verts = d.vertices;
  const uvs = d.uvs;
  if (!verts || !uvs) return null;
  const vc = Math.floor(Math.min(verts.length, uvs.length) / 2);
  if (vc < 3) return null;
  const W = boneWorlds(arm);
  const parentIdx = arm.bone.findIndex((b) => b.name === slot.parent);
  const parentWorld: Mat2D = parentIdx >= 0 ? W[parentIdx] : [1, 0, 0, 1, 0, 0];
  const invParent = invert(parentWorld);
  const dt = d.transform && Object.keys(d.transform).length ? matFromTransform(d.transform) : null;
  const pairs: Array<{ sx: number; sy: number; dx: number; dy: number }> = [];

  if (d.weights && d.weights.length > 0) {
    const baked = (d.bindOffsets?.length ?? 0) > 0;
    const bonePose = new Map<number, Mat2D>();
    for (let i = 0; i + 6 < (d.bonePose ?? []).length; i += 7) {
      const bp = d.bonePose!;
      bonePose.set(bp[i], [bp[i + 1], bp[i + 2], bp[i + 3], bp[i + 4], bp[i + 5], bp[i + 6]]);
    }
    const sp: Mat2D = d.slotPose && d.slotPose.length >= 6
      ? [d.slotPose[0], d.slotPose[1], d.slotPose[2], d.slotPose[3], d.slotPose[4], d.slotPose[5]]
      : [1, 0, 0, 1, 0, 0];
    let wk = 0;
    let bk = 0;
    for (let v = 0; v < vc; v++) {
      const n = d.weights[wk++] ?? 0;
      const bn = baked ? (d.bindOffsets![bk++] ?? 0) : 0;
      let wx = 0;
      let wy = 0;
      if (baked && bn === n) {
        for (let k = 0; k < n; k++) {
          const bi = d.weights[wk++];
          const weight = d.weights[wk++];
          const bx = d.bindOffsets![bk++];
          const by = d.bindOffsets![bk++];
          const bw = W[bi] ?? [1, 0, 0, 1, 0, 0];
          const [px, py] = apply(bw, bx, by);
          wx += px * weight;
          wy += py * weight;
        }
      } else {
        if (baked) bk += bn * 2;
        const [bsx, bsy] = apply(sp, verts[v * 2], verts[v * 2 + 1]);
        for (let k = 0; k < n; k++) {
          const bi = d.weights[wk++];
          const weight = d.weights[wk++];
          const bw = W[bi] ?? [1, 0, 0, 1, 0, 0];
          const bind = bonePose.get(bi) ?? bw;
          const blended = multiply(bw, invert(bind));
          const [px, py] = apply(blended, bsx, bsy);
          wx += px * weight;
          wy += py * weight;
        }
      }
      let [lx, ly] = apply(invParent, wx, wy);
      if (dt) [lx, ly] = apply(dt, lx, ly);
      pairs.push({ sx: uvs[v * 2] * sub.width, sy: uvs[v * 2 + 1] * sub.height, dx: lx, dy: ly });
    }
  } else {
    for (let v = 0; v < vc; v++) {
      let lx = verts[v * 2];
      let ly = verts[v * 2 + 1];
      if (dt) [lx, ly] = apply(dt, lx, ly);
      pairs.push({ sx: uvs[v * 2] * sub.width, sy: uvs[v * 2 + 1] * sub.height, dx: lx, dy: ly });
    }
  }
  return fitAffine2D(pairs);
}

/**
 * 自动生成网格（与编辑器「编辑网格 → 自动生成」同源）：
 * 按插槽贴图 Alpha 通道追踪轮廓（密度 1~5）→ 可选六角交错内部控制点 → 约束 Delaunay 三角剖分。
 * 支持图片或已有网格（替换并清空旧权重与该槽位 FFD 轨道），保持世界位置/缩放/旋转不变。
 */
type MeshAutoArgs = {
  slot: string;
  density?: number;
  interior?: boolean;
  padding?: number;
  tolerance?: number;
  display?: number | string;
  skin?: string;
};

export function meshAuto(s: StudioState, args: MeshAutoArgs): unknown {
  return write(s, () => {
    const { mesh, displays, index, summary } = buildOutlineDisplay(s, args);
    displays[index] = mesh;
    let clearedFfdTracks = 0;
    for (const anim of armatureOf(s).animation ?? []) {
      const before = anim.ffd?.length ?? 0;
      if (before > 0) {
        removeFfdTrack(anim, args.slot);
        clearedFfdTracks += before - (anim.ffd?.length ?? 0);
      }
    }

    return { ...summary, clearedFfdTracks };
  });
}

function buildOutlineDisplay(s: StudioState, args: MeshAutoArgs) {
  const p = need(s);
  const arm = p.skeleton.armature;
  if (!s.tex || !s.page) throw new Error('当前工程没有纹理图集，无法基于像素 Alpha 自动生成网格');
  const density = args.density ?? 3;
  if (typeof density !== 'number' || !Number.isInteger(density) || density < 1 || density > 5) {
    throw new Error(`density 须为 1..5 的整数（收到 ${String(args.density)}）`);
  }
  const interior = args.interior !== false;
  const padding = args.padding ?? 1.5;
  if (typeof padding !== 'number' || !Number.isFinite(padding) || padding < 0) {
    throw new Error(`padding 须为非负有限数字（收到 ${String(args.padding)}）`);
  }
  const tolerance = args.tolerance ?? 1;
  if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance < 0 || tolerance > 254) {
    throw new Error(`tolerance 须在 0..254 范围内（收到 ${String(args.tolerance)}）`);
  }

  const slot = arm.slot.find((x) => x.name === args.slot);
  if (!slot) throw new Error(`unknown slot: ${args.slot}`);
  const skins = arm.skin ?? [];
  const targetSkinName = args.skin ?? p.skeleton.skinName ?? skins[0]?.name ?? '';
  const skin = skins.find((x) => (x.name ?? '') === targetSkinName) ?? (args.skin === undefined ? skins[0] : undefined);
  if (!skin) throw new Error(`unknown skin: ${targetSkinName}`);
  const ss = skin.slot.find((x) => x.name === args.slot);
  const displays = ss?.display ?? [];
  const idx = typeof args.display === 'number'
    ? args.display
    : typeof args.display === 'string'
      ? displays.findIndex((x) => x.name === args.display || x.path === args.display)
      : Math.max(0, slot.displayIndex ?? 0);
  const d = displays[idx];
  if (!d) throw new Error(`slot ${args.slot} has no display ${String(args.display ?? idx)}`);
  const isMesh = d.type === 'mesh' || d.type === 2;
  const isImage = d.type === undefined || d.type === 'image' || d.type === 0;
  if (!isMesh && !isImage) {
    throw new Error(`slot ${args.slot} 的显示对象类型为 "${String(d.type)}"，仅支持图片或网格`);
  }
  const regionName = d.path ?? d.name;
  const sub = regionName ? s.tex!.SubTexture.find((t) => t.name === regionName) : undefined;
  if (!regionName || !sub || sub.width <= 0 || sub.height <= 0) {
    throw new Error(`region not found: ${String(regionName ?? '(none)')}`);
  }

  const cropped = cropRaster(s.page!, sub.x, sub.y, sub.width, sub.height);
  const alpha = new Uint8Array(sub.width * sub.height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = cropped.rgba[i * 4 + 3];

  const threshold = MESH_DENSITY_THRESHOLDS[density - 1] ?? 0.5;
  const points = outlineFromAlpha(alpha, sub.width, sub.height, threshold, tolerance);
  if (points.length < 3) {
    throw new Error(`未能从插槽 "${args.slot}" 的贴图 "${regionName}" Alpha 中提取出有效轮廓（全透明或实体过小）`);
  }
  const built = buildMeshFromOutline(points, { x: sub.x, y: sub.y, width: sub.width, height: sub.height }, {
    interiorDensity: interior ? density : 0,
    padding,
  });
  if (built.triangles.length < 3) {
    throw new Error(`插槽 "${args.slot}" 轮廓三角化失败（顶点数=${built.vertices.length / 2}）`);
  }

  // 把区域像素坐标映射到父骨骼局部坐标：已有网格反算原仿射放置，图片按 pivot + display.transform 烘焙（与 mesh_create 一致）
  const existingAffine = isMesh ? existingMeshPixelToLocal(arm, slot, d, sub) : null;
  const fallbackMatrix = matFromTransform(d.transform);
  const fallbackPivot = displayPivotOffset(d, {
    name: sub.name,
    x: sub.x,
    y: sub.y,
    width: sub.width,
    height: sub.height,
    frameX: sub.frameX ?? 0,
    frameY: sub.frameY ?? 0,
    frameWidth: sub.frameWidth ?? sub.width,
    frameHeight: sub.frameHeight ?? sub.height,
  });
  const vertices: number[] = [];
  for (let i = 0; i + 1 < built.vertices.length; i += 2) {
    const px = built.vertices[i] + sub.width / 2;
    const py = built.vertices[i + 1] + sub.height / 2;
    const [lx, ly] = existingAffine
      ? apply(existingAffine, px, py)
      : apply(fallbackMatrix, px - fallbackPivot.x, py - fallbackPivot.y);
    vertices.push(+lx.toFixed(3), +ly.toFixed(3));
  }

  const hadWeights = (d.weights?.length ?? 0) > 0;
  const w = d.width ?? sub.frameWidth ?? sub.width;
  const h = d.height ?? sub.frameHeight ?? sub.height;
  const mesh: DbDisplayData = {
    type: 'mesh',
    name: d.name,
    ...(d.path ? { path: d.path } : {}),
    width: w,
    height: h,
    vertices,
    uvs: built.uvs,
    triangles: built.triangles,
    edges: built.edges,
    userEdges: [],
  };
  const hull = Math.floor(built.edges.length / 2);
  const vertexCount = Math.floor(vertices.length / 2);
  return {
    mesh, displays, index: idx,
    summary: {
      slot: args.slot,
      region: regionName,
      density,
      interior,
      padding,
      vertices: vertexCount,
      hull,
      interiorVertices: Math.max(0, vertexCount - hull),
      triangles: Math.floor(built.triangles.length / 3),
      hadWeights,
    },
  };
}

/** 自动权重：按顶点到骨骼线段的距离（反距离平方），每顶点最多 `maxInfluences` 根骨骼 */
export function weightsAuto(s: StudioState, args: { slot: string; bones: string[]; maxInfluences?: number; falloff?: number }): unknown {
  const arm = armatureOf(s);
  return write(s, () => {
    const slot = arm.slot.find((x) => x.name === args.slot);
    const d = arm.skin?.[0]?.slot.find((x) => x.name === args.slot)?.display?.[Math.max(0, slot?.displayIndex ?? 0)];
    if (!slot || !d || d.type !== 'mesh' || !d.vertices) throw new Error(`${args.slot} is not a mesh (call mesh_create first)`);
    applyAutoWeights(arm, slot, d, args.bones, args.maxInfluences ?? 2, args.falloff ?? 2);
    return { slot: args.slot, vertices: d.vertices.length / 2, bones: args.bones };
  });
}

function applyAutoWeights(arm: DbArmatureData, slot: DbSlotData, d: DbDisplayData, bones: string[], maxInfluences = 2, pw = 2): void {
  const W = boneWorlds(arm);
  const idx = bones.map((n) => { const i = arm.bone.findIndex((b) => b.name === n); if (i < 0) throw new Error(`unknown bone: ${n}`); return i; });
  const slotW = W[arm.bone.findIndex((b) => b.name === slot.parent)];
  const sp = d.slotPose && d.slotPose.length >= 6 ? d.slotPose as unknown as Mat2D : null;
  const worldPts: Array<[number, number]> = [];
  const source = d.vertices!;
  const vc = source.length / 2;
  for (let v = 0; v < vc; v++) {
    const x = source[v * 2], y = source[v * 2 + 1];
    if (d.weights?.length) { // 已加权：顶点已在 bind 空间
      worldPts.push(sp ? apply(sp, x, y) : [x, y]);
    } else worldPts.push(apply(slotW, x, y));
  }
  const segs = idx.map((i) => {
    const m = W[i];
    const len = arm.bone[i].length ?? 0;
    return { a: [m[4], m[5]] as [number, number], b: [m[4] + m[0] * len, m[5] + m[1] * len] as [number, number] };
  });
  const dist = (p: [number, number], sg: { a: [number, number]; b: [number, number] }) => {
    const dx = sg.b[0] - sg.a[0], dy = sg.b[1] - sg.a[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - sg.a[0]) * dx + (p[1] - sg.a[1]) * dy) / l2)) : 0;
    return Math.hypot(p[0] - sg.a[0] - t * dx, p[1] - sg.a[1] - t * dy);
  };
  const maxN = Math.max(1, maxInfluences);
  const weights: number[] = [];
  for (const p of worldPts) {
    const ws = segs.map((sg, k) => ({ k, w: 1 / Math.pow(dist(p, sg) + 1, pw) })).sort((a, b) => b.w - a.w).slice(0, maxN);
    const sum = ws.reduce((t, x) => t + x.w, 0);
    weights.push(ws.length, ...ws.flatMap((x) => [idx[x.k], +(x.w / sum).toFixed(4)]));
  }
  const verts: number[] = [];
  worldPts.forEach(([x, y]) => verts.push(+x.toFixed(3), +y.toFixed(3)));
  d.vertices = verts;
  d.weights = weights;
  d.slotPose = [1, 0, 0, 1, 0, 0];
  d.bonePose = [...new Set(idx)].sort((a, b) => a - b).flatMap((i) => [i, ...W[i]]);
}

type JointBindArgs = { slot: string; parent: string; child: string; out: string; angles?: number[]; density?: number; tolerance?: number };

/** 给一张跨关节的贴图绑定父子骨骼，同时输出无需打键的姿势联系表。 */
export function meshBindJoint(s: StudioState, args: JointBindArgs): unknown {
  assertWriteTarget(s);
  const p = need(s);
  if (p.nativeSpine) throw new Error('当前元件使用 Spine 原生预览，无法通过此工具写入网格');
  const page = s.page;
  if (!page) throw new Error('当前工程没有纹理图集');
  if (typeof args.out !== 'string' || !/\.png$/i.test(args.out)) throw new Error('out 须为 PNG 文件路径');
  const bends = args.angles ?? [45, 90];
  if (!Array.isArray(bends) || bends.length < 1 || bends.length > 4
    || bends.some((angle) => !Number.isFinite(angle) || angle === 0 || Math.abs(angle) > 180)) {
    throw new Error('angles 须包含 1 至 4 个非零角度，范围为 -180 至 180 度');
  }

  const arm = p.skeleton.armature;
  const parent = arm.bone.find((bone) => bone.name === args.parent);
  const child = arm.bone.find((bone) => bone.name === args.child);
  if (!parent || !child || child.parent !== parent.name || child === parent) throw new Error('parent 与 child 须为直接父子骨骼');
  const slot = arm.slot.find((entry) => entry.name === args.slot);
  const skin = p.skeleton.currentSkin();
  const skinSlot = skin?.slot.find((entry) => entry.name === args.slot);
  const displayIndex = slot?.displayIndex ?? 0;
  const source = skinSlot?.display[displayIndex];
  if (!slot || !skin || !skinSlot || !source) throw new Error(`当前皮肤的插槽 "${args.slot}" 须有可见附件`);
  if (!arm.bone.some((bone) => bone.name === slot.parent)) throw new Error('插槽须挂在有效骨骼下');
  if (source.weights?.length || isBakedMesh(source)
    || arm.animation?.some((anim) => ffdTimelineOf(anim, args.slot, { display: source, skinName: skin.name })?.frame?.length)) {
    throw new Error('当前附件已有权重、烘焙网格或 FFD。请选择原始图片或未绑定的网格，保留已有编辑');
  }
  const mesh = (source.type === 'mesh' || source.type === 2) && source.vertices?.length
    ? structuredClone(source)
    : buildOutlineDisplay(s, { slot: args.slot, density: args.density ?? 5, tolerance: args.tolerance }).mesh;
  const bones = [parent.name, child.name];
  applyAutoWeights(arm, slot, mesh, bones);

  const previewArm = { ...arm, slot: [slot], skin: [{ ...skin, slot: [skinSlot] }] };
  const original = new Skeleton(previewArm, skin.name).getRenderItems(p.atlas, null, 0);
  const displays = [...skinSlot.display];
  displays[displayIndex] = mesh;
  const bound = new Skeleton({ ...previewArm, skin: [{ ...skin, slot: [{ ...skinSlot, display: displays }] }] }, skin.name);
  const poses = [0, ...bends].map((angle) => {
    if (angle !== 0) {
      const base = child.transform;
      bound.localOverrides.set(child.name, { ...base, skX: (base?.skX ?? 0) + angle, skY: (base?.skY ?? 0) + angle });
    }
    bound.update(null, 0);
    return bound.getRenderItems(p.atlas, null, 0);
  });
  if (!poses[0][0] || !original.length) throw new Error('无法渲染当前附件，请检查图集与网格');
  const setup = poses[0][0].positions;
  if (!poses.slice(1).some(([item]) => item?.positions.some((value, index) => Math.abs(value - setup[index]) > 0.001))) {
    throw new Error('测试角度未驱动网格，请检查骨骼位置、长度与 IK 约束');
  }
  const bounds = itemsBounds([...original, ...poses.flat()]);
  const size = 256;
  const frames = [original, ...poses].map((items) => renderItems(items, [page], { width: size, height: size, bounds }));
  let alphaIntersection = 0;
  let alphaUnion = 0;
  for (let i = 3; i < frames[0].rgba.length; i += 4) {
    alphaIntersection += Math.min(frames[0].rgba[i], frames[1].rgba[i]);
    alphaUnion += Math.max(frames[0].rgba[i], frames[1].rgba[i]);
  }
  const setupIoU = alphaUnion > 0 ? alphaIntersection / alphaUnion : 0;
  if (setupIoU < 0.95) {
    throw new Error(`绑定姿态与原轮廓重合度为 ${(setupIoU * 100).toFixed(1)}%，请调整网格密度或先用 mesh_create 生成规则网格`);
  }

  const sheet = { width: size * frames.length, height: size, rgba: new Uint8Array(size * size * frames.length * 4) };
  frames.forEach((frame, index) => blitRaster(sheet, frame, index * size, 0));
  const preview = encodePng(sheet);
  const out = resolve(args.out);
  let previewWritten = false;
  try {
    return write(s, () => {
      mkdirSync(dirname(out), { recursive: true });
      const file = openSync(out, 'wx');
      previewWritten = true;
      try {
        writeFileSync(file, preview);
      } finally {
        closeSync(file);
      }
      skinSlot.display[displayIndex] = mesh;
      return {
        slot: args.slot, skin: skin.name ?? '', displayIndex, bones,
        vertices: mesh.vertices!.length / 2, triangles: (mesh.triangles?.length ?? 0) / 3,
        setupIoU: +setupIoU.toFixed(4), out, cellSize: [size, size], bounds: roundBounds(bounds),
        angles: [null, 0, ...bends],
      };
    });
  } catch (error) {
    if (previewWritten) {
      try { rmSync(out, { force: true }); } catch { /* 保留原始写入错误 */ }
    }
    throw error;
  }
}


/** 精确设置某顶点的权重 {bone: weight}（会归一化） */
export function weightsSet(s: StudioState, args: { slot: string; vertex: number; weights: Record<string, number> }): unknown {
  const arm = armatureOf(s);
  return write(s, () => {
    const slot = arm.slot.find((x) => x.name === args.slot);
    const d = arm.skin?.[0]?.slot.find((x) => x.name === args.slot)?.display?.[Math.max(0, slot?.displayIndex ?? 0)];
    if (!d?.weights?.length || !d.vertices) throw new Error(`${args.slot} has no weights (call weights_auto first)`);
    const rows: number[][] = [];
    let k = 0;
    for (let v = 0; v < d.vertices.length / 2; v++) { const n = d.weights[k]; rows.push(d.weights.slice(k, k + 1 + 2 * n)); k += 1 + 2 * n; }
    const entries = Object.entries(args.weights).map(([n, w]) => { const i = arm.bone.findIndex((b) => b.name === n); if (i < 0) throw new Error(`unknown bone: ${n}`); return [i, w] as [number, number]; });
    const sum = entries.reduce((t, e) => t + e[1], 0) || 1;
    if (args.vertex < 0 || args.vertex >= rows.length) throw new Error('vertex out of range');
    rows[args.vertex] = [entries.length, ...entries.flatMap(([i, w]) => [i, +(w / sum).toFixed(4)])];
    d.weights = rows.flat();
    const W = boneWorlds(arm);
    const pose = new Map<number, number[]>();
    for (let i = 0; i + 6 < (d.bonePose ?? []).length; i += 7) pose.set(d.bonePose![i], d.bonePose!.slice(i + 1, i + 7));
    for (const [i] of entries) if (!pose.has(i)) pose.set(i, [...W[i]]);
    d.bonePose = [...pose.entries()].sort((a, b) => a[0] - b[0]).flatMap(([i, m]) => [i, ...m]);
    return { slot: args.slot, vertex: args.vertex, weights: rows[args.vertex] };
  });
}

/* ---------------- 动画 / 关键帧 ---------------- */

export function animationCreate(s: StudioState, args: { name: string; duration?: number; playTimes?: number; from?: string }): unknown {
  const p = need(s);
  return write(s, () => {
    const made = args.from ? cloneAnimation(p, args.from) : addAnimation(p, args.name);
    if (!made) throw new Error('could not create animation');
    const anim = p.skeleton.armature.animation!.find((a) => a.name === made)!;
    if (args.from && made !== args.name && !p.skeleton.armature.animation!.some((a) => a.name === args.name)) anim.name = args.name;
    if (args.duration) setAnimationDuration(p, anim.name, args.duration);
    if (args.playTimes !== undefined) anim.playTimes = args.playTimes;
    return { animation: anim.name, duration: anim.duration, playTimes: anim.playTimes ?? 0 };
  });
}

export function animationUpdate(s: StudioState, args: { animation?: string; name?: string; duration?: number; playTimes?: number; rename?: string; newName?: string; remove?: boolean }): unknown {
  const p = need(s);
  const animName = args.animation ?? args.name ?? '';
  const renameTarget = args.rename ?? args.newName;
  return write(s, () => {
    if (args.remove) { if (!removeAnimation(p, animName)) throw new Error('remove failed'); return { removed: animName }; }
    const anim = p.skeleton.armature.animation?.find((a) => a.name === animName);
    if (!anim) throw new Error(`unknown animation: ${animName}`);
    if (args.duration) setAnimationDuration(p, anim.name, args.duration);
    if (args.playTimes !== undefined) anim.playTimes = args.playTimes;
    if (renameTarget) anim.name = renameTarget;
    return { animation: anim.name, duration: anim.duration, playTimes: anim.playTimes ?? 0 };
  });
}

function useAnimation(p: Player, name?: string) {
  if (name && p.animation?.name !== name) {
    if (!p.animationNames().includes(name)) throw new Error(`unknown animation: ${name}`);
    p.setAnimation(name);
  }
  if (!p.animation) throw new Error('no animation — call animation_create first');
  p.setupPose = false;
  return p.animation;
}

function requireAnimationName(p: Player, name: unknown): string {
  if (typeof name !== 'string' || !name.trim()) {
    throw new Error(`animation is required; current=${p.currentAnimationName() || '(none)'}`);
  }
  return name;
}

export function setCurrentAnimation(s: StudioState, args: { animation: string }): void {
  const p = need(s);
  const name = requireAnimationName(p, args.animation);
  if (!p.animationNames().includes(name)) throw new Error(`unknown animation: ${name}`);
  if (p.currentAnimationName() !== name) p.setAnimation(name);
  p.setupPose = false;
  p.seek(p.position);
}

type CF = { duration: number; tweenEasing?: number | null; curve?: number[]; x?: number; y?: number; rotate?: number; skew?: number };

function keyNumber(input: unknown, field: string): number {
  const value = animationNumber(input);
  if (value === undefined) throw new Error(`${field} 必须是有限数字`);
  return value;
}

function channelTween(easing: unknown) {
  if (Array.isArray(easing)) return parseKeyTween(easing.map((value, i) => keyNumber(value, `easing[${i}]`)));
  return parseKeyTween(animationNumber(easing) ?? easing);
}

/** 返回**新数组**：运行时按数组身份缓存展开后的旋转值（rotationCache），原地改会读到旧缓存 → NaN */
function putKey(list: CF[], at: number, total: number, values: Partial<CF>, tween: { tweenEasing?: number | null; curve?: number[] }, identity: Partial<CF>): CF[] {
  const items: Array<{ at: number; f: CF }> = [];
  let t = 0;
  for (const f of list) { items.push({ at: t, f: { ...f } }); t += f.duration ?? 0; }
  if (items.length === 0 && at > 0) items.push({ at: 0, f: { duration: 0, tweenEasing: 0, ...identity } });
  const hit = items.find((i) => Math.abs(i.at - at) < 1e-6);
  if (hit) {
    Object.assign(hit.f, values, tween.tweenEasing !== undefined ? { tweenEasing: tween.tweenEasing } : {}, tween.curve ? { curve: tween.curve } : {});
    // 显式给了非 bezier 补间（linear / stepped / 数字）时清掉旧 curve，否则旧曲线会一直残留
    if (tween.tweenEasing !== undefined && !tween.curve) delete (hit.f as { curve?: number[] }).curve;
  }
  else {
    // 新键的初值：前一键值（保持未给出的分量）
    const prev = [...items].reverse().find((i) => i.at < at)?.f ?? identity;
    const base: CF = { duration: 0, tweenEasing: tween.tweenEasing === undefined ? 0 : tween.tweenEasing, ...(tween.curve ? { curve: tween.curve } : {}) };
    for (const k of Object.keys(identity) as Array<keyof CF>) (base as Record<string, unknown>)[k] = (prev as Record<string, unknown>)[k] ?? identity[k];
    items.push({ at, f: Object.assign(base, values) });
  }
  items.sort((a, b) => a.at - b.at);
  const out = items.map((it, i) => ({ ...it.f, duration: i < items.length - 1 ? items[i + 1].at - it.at : Math.max(0, total - it.at) }));
  for (const f of out) { if (f.tweenEasing === null) delete f.tweenEasing; }
  return out;
}

/**
 * 通道关键帧（**相对绑定姿态**的增量，与 DragonBones 5.x / Spine 时间轴语义一致）：
 * rotate=角度（顺时针为正，y 向下）、x/y=位移、scaleX/scaleY=缩放倍率。
 * easing: 'linear' | 'stepped' | 数字（DB tweenEasing）| [x1,y1,x2,y2] bezier。
 */
interface BoneKeyArgs {
  bone: string;
  frame: number;
  animation?: string;
  rotate?: number;
  rotation?: number;
  shear?: number;
  x?: number;
  y?: number;
  scaleX?: number;
  scaleY?: number;
  easing?: unknown;
  curve?: unknown;
  remove?: boolean;
  clamp?: boolean;
}

const boneKeyChannels = {
  translate: 'translateFrame', rotate: 'rotateFrame', scale: 'scaleFrame',
} as const;
type BoneKeyChannel = keyof typeof boneKeyChannels;
type BoneKeyWarning =
  | { code: 'frame_clamped'; clampedFrom: number; clampedTo: number }
  | { code: 'closing_key_overwritten'; channels: BoneKeyChannel[] };

function componentKeyStarts(list: CF[] = []): number[] {
  let pos = 0;
  return list.map((f) => { const at = pos; pos += f.duration ?? 0; return at; });
}

function applyBoneKey(p: Player, input: BoneKeyArgs) {
  const name = requireAnimationName(p, input.animation);
  const arm = p.skeleton.armature;
  const anim = p.multiArmature && name === p.currentAnimationName()
    ? p.animation : arm.animation?.find((a) => a.name === name);
  if (!anim) throw new Error(`unknown animation: ${name}`);
  const animation = p.multiArmature ? p.currentAnimationName() : anim.name;
  const args = { ...input, frame: keyNumber(input.frame, 'frame') };
  const { duration } = anim;
  const outOfRange = args.frame < 0 || args.frame > duration;
  if (outOfRange && args.clamp !== true) {
    throw new Error(`frame ${args.frame} out of range for animation "${animation}" (0..${duration}); pass clamp:true to clamp`);
  }
  const at = args.frame >= duration ? duration : Math.max(0, Math.min(duration, Math.round(args.frame)));
  const warnings: BoneKeyWarning[] = [];
  if (outOfRange) warnings.push({ code: 'frame_clamped', clampedFrom: args.frame, clampedTo: at });
  for (const channel of ['x', 'y', 'rotate', 'rotation', 'shear', 'scaleX', 'scaleY'] as const) {
    if (args[channel] !== undefined) args[channel] = keyNumber(args[channel], channel);
  }
  if (!arm.bone.some((b) => b.name === args.bone)) throw new Error(`unknown bone: ${args.bone}`);
  const existing = anim.bone?.find((track) => track.name === args.bone);
  const t: DbBoneTimeline = existing ?? { name: args.bone };
  if (t.frame?.length) throw new Error(`${args.bone} uses the merged 4.x frame[] form; use bone_keyframe_set (absolute) instead`);
  const frames = new Set<number>();
  if (args.remove) {
    for (const field of Object.values(boneKeyChannels)) {
      const list = t[field];
      if (!list) continue;
      const index = componentKeyStarts(list).findIndex((pos) => Math.abs(pos - at) < 1e-6);
      if (index <= 0) continue;
      const next = list.map((f) => ({ ...f }));
      next[index - 1].duration += next[index].duration;
      next.splice(index, 1);
      t[field] = next;
      frames.add(at);
    }
  } else {
    const tween = channelTween(args.easing ?? args.curve);
    const rotate = args.rotate ?? args.rotation;
    const overwritten: BoneKeyChannel[] = [];
    const writeChannel = (channel: BoneKeyChannel, values: Partial<CF>, identity: Partial<CF>) => {
      const field = boneKeyChannels[channel];
      const list = t[field] ?? [];
      if (at === duration && componentKeyStarts(list).some((pos) => Math.abs(pos - at) < 1e-6)) overwritten.push(channel);
      if (list.length === 0 && at > 0) frames.add(0);
      t[field] = putKey(list, at, duration, values, tween, identity);
      frames.add(at);
    };
    if (args.x !== undefined || args.y !== undefined) {
      writeChannel('translate', { ...(args.x !== undefined ? { x: args.x } : {}), ...(args.y !== undefined ? { y: args.y } : {}) }, { x: 0, y: 0 });
    }
    if (rotate !== undefined || args.shear !== undefined) {
      writeChannel('rotate', { ...(rotate !== undefined ? { rotate } : {}), ...(args.shear !== undefined ? { skew: args.shear } : {}) },
        { rotate: 0, ...(args.shear !== undefined || t.rotateFrame?.some((f) => f.skew !== undefined) ? { skew: 0 } : {}) });
    }
    if (args.scaleX !== undefined || args.scaleY !== undefined) {
      writeChannel('scale', { ...(args.scaleX !== undefined ? { x: args.scaleX } : {}), ...(args.scaleY !== undefined ? { y: args.scaleY } : {}) }, { x: 1, y: 1 });
    }
    if (overwritten.length) warnings.push({ code: 'closing_key_overwritten', channels: overwritten });
  }
  if (!existing && frames.size) (anim.bone ??= []).push(t);
  if (p.animation === anim && frames.size) p.setupPose = false;
  const change = existing ? 'modified' as const : 'added' as const;
  return { animation, bone: args.bone, resolvedFrame: at, warnings, track: t, change, frames };
}

type BoneKeyResult = ReturnType<typeof applyBoneKey>;

function boneKeyDiff(results: BoneKeyResult[]) {
  const animations = new Map<string, Map<string, { bone: string; change: BoneKeyResult['change']; frames: Set<number> }>>();
  for (const result of results) {
    const { animation, bone, change, frames } = result;
    if (!frames.size) continue;
    let tracks = animations.get(animation);
    if (!tracks) animations.set(animation, tracks = new Map());
    const prior = tracks.get(bone);
    if (prior) for (const frame of frames) prior.frames.add(frame);
    else tracks.set(bone, { bone, change, frames });
  }
  return Array.from(animations, ([animation, tracks]) => ({
    animation,
    boneTracks: Array.from(tracks.values(), ({ bone, change, frames }) => ({ bone, change, frames: [...frames].sort((a, b) => a - b) })),
  }));
}

export function boneKey(s: StudioState, args: BoneKeyArgs): unknown {
  const p = need(s);
  return write(s, () => {
    const result = applyBoneKey(p, args);
    const { animation, bone, resolvedFrame, track, warnings } = result;
    return {
      animation, bone, frame: resolvedFrame, resolvedFrame, warnings, diff: boneKeyDiff([result]),
      keys: {
        translate: componentKeyStarts(track.translateFrame),
        rotate: componentKeyStarts(track.rotateFrame),
        scale: componentKeyStarts(track.scaleFrame),
      },
    };
  });
}

/** 批量写入共用一次撤销快照与同步，也兼容 {bone, keyframes:[...]}。 */
export function boneKeys(s: StudioState, args: { animation?: string; clamp?: boolean; bone?: string; keys?: BoneKeyArgs[]; keyframes?: Array<Omit<BoneKeyArgs, 'bone'> & { bone?: string }> }): unknown {
  const p = need(s);
  const list = args.keys ?? args.keyframes;
  if (!Array.isArray(list) || list.length === 0) throw new Error('keys 必须是非空数组');
  return write(s, () => {
    const results = list.map((key, index) => {
      if (!key || typeof key !== 'object' || Array.isArray(key)) throw new Error(`keys[${index}] 必须是对象`);
      try {
        return applyBoneKey(p, {
          ...key,
          bone: key.bone ?? args.bone ?? '',
          animation: key.animation === undefined ? args.animation : key.animation,
          clamp: key.clamp === undefined ? args.clamp : key.clamp,
        });
      } catch (e) {
        throw new Error(`keys[${index}] 失败: ${e instanceof Error ? e.message : String(e)}`);
      }
    });
    const animations = new Set(results.map((result) => result.animation));
    return {
      animation: animations.size === 1 ? results[0].animation : null,
      written: results.length,
      keys: results.map(({ animation, bone, resolvedFrame, warnings }, index) => ({ index, animation, bone, resolvedFrame, warnings })),
      diff: boneKeyDiff(results),
    };
  });
}

/** 组件形式（5.x displayFrame / colorFrame）的插槽键：按帧位置插入或覆盖，返回新数组 */
function putSlotFrame<T extends { duration?: number }>(list: T[], at: number, total: number, patch: Partial<T>, initial: T): T[] {
  const items: Array<{ at: number; f: T }> = [];
  let t = 0;
  for (const f of list) { items.push({ at: t, f: { ...f } }); t += f.duration ?? 1; }
  if (items.length === 0 && at > 0) items.push({ at: 0, f: { ...initial } });
  const hit = items.find((i) => i.at === at);
  if (hit) Object.assign(hit.f, patch);
  else {
    const prev = [...items].reverse().find((i) => i.at < at)?.f ?? initial;
    items.push({ at, f: { ...prev, ...patch } });
  }
  items.sort((a, b) => a.at - b.at);
  return items.map((it, i) => ({ ...it.f, duration: i < items.length - 1 ? items[i + 1].at - it.at : Math.max(0, total - it.at) }));
}

/**
 * 插槽关键帧。注：编辑器原有的 `setSlotDisplayKeyframe` 在空时间轴上追加时会把值写给「该帧之前」的区间
 * （见 docs/MCP.md「已知问题」），所以 MCP 这里直接写 5.x 组件时间轴。
 */
export function slotKey(s: StudioState, args: { slot: string; frame?: number; animation?: string; color?: DbColorTransform; removeColor?: boolean; attachment?: string; displayIndex?: number; easing?: unknown }): unknown {
  const p = need(s);
  const color = args.color === undefined ? undefined : slotKeyColor(args.color);
  const hasDisplay = args.attachment !== undefined || args.displayIndex !== undefined;
  if (args.removeColor !== undefined && typeof args.removeColor !== 'boolean') throw new Error('removeColor 必须是布尔值');
  if (args.removeColor && (color || hasDisplay)) throw new Error('removeColor: true 须单独使用');
  if (!args.removeColor && !color && !hasDisplay) throw new Error('请提供 color、attachment、displayIndex，或用 removeColor: true 删除颜色轨道');
  return write(s, () => {
    const anim = useAnimation(p, args.animation);
    const arm = p.skeleton.armature;
    const slot = arm.slot.find((x) => x.name === args.slot);
    if (!slot) throw new Error(`unknown slot: ${args.slot}`);
    let tl = anim.slot?.find((x) => x.name === args.slot);
    if (args.removeColor) {
      const removed = Boolean(tl?.colorFrame?.length || tl?.frame?.some((frame) => frame.color !== undefined));
      if (tl) {
        delete tl.colorFrame;
        for (const frame of tl.frame ?? []) delete frame.color;
        if (!tl.displayFrame?.length && !tl.frame?.length) anim.slot!.splice(anim.slot!.indexOf(tl), 1);
      }
      return { slot: args.slot, animation: anim.name, removedColor: removed };
    }
    const at = Math.max(0, Math.min(anim.duration, Math.round(keyNumber(args.frame, 'frame'))));
    const displayIndex = resolveDisplay(arm, args);
    const base = { aM: 100, rM: 100, gM: 100, bM: 100, ...slot.color };
    const currentColor = color && sampleSlotTimeline(tl, at, slot.displayIndex ?? 0).color;
    anim.slot ??= [];
    if (!tl) { tl = { name: args.slot }; anim.slot.push(tl); }
    const out: Record<string, unknown> = { slot: args.slot, frame: at };
    const value = color && { ...base, ...currentColor, ...color };
    if (tl.frame?.length && !tl.displayFrame?.length && !tl.colorFrame?.length) {
      // 4.x 合并帧形态：交给编辑器原有函数
      if (value && !setSlotColorKeyframe(p, args.slot, at, value)) throw new Error('color key failed');
      if (displayIndex !== undefined && !setSlotDisplayKeyframe(p, args.slot, at, displayIndex)) throw new Error('display key failed');
      return { ...out, form: 'merged' };
    }
    if (value) {
      const tween = channelTween(args.easing);
      tl.colorFrame = putSlotFrame(tl.colorFrame ?? [], at, anim.duration,
        { tweenEasing: tween.tweenEasing ?? 0, curve: tween.curve, value }, { duration: 0, tweenEasing: 0, value: base });
      out.color = color;
    }
    if (displayIndex !== undefined) {
      tl.displayFrame = putSlotFrame(tl.displayFrame ?? [], at, anim.duration, { value: displayIndex }, { duration: 0, value: slot.displayIndex ?? 0 });
      out.displayIndex = displayIndex;
    }
    return out;
  });
}

function slotKeyColor(input: DbColorTransform): DbColorTransform {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('color 必须是颜色通道对象');
  const color: DbColorTransform = {};
  for (const name of Object.keys(input)) {
    const channel = SLOT_COLOR_CHANNELS.find((key) => key === name);
    if (!channel) throw new Error(`未知颜色通道: color.${name}`);
    if (input[channel] !== undefined) color[channel] = keyNumber(input[channel], `color.${channel}`);
  }
  return color;
}

function resolveDisplay(arm: DbArmatureData, args: { slot: string; attachment?: string; displayIndex?: number }): number | undefined {
  if (args.attachment === undefined) return args.displayIndex === undefined ? undefined : keyNumber(args.displayIndex, 'displayIndex');
  if (args.attachment === '') return -1;
  const list = arm.skin?.[0]?.slot.find((x) => x.name === args.slot)?.display ?? [];
  const idx = list.findIndex((d) => (d.name ?? d.path) === args.attachment);
  if (idx < 0) throw new Error(`no display ${args.attachment} on ${args.slot}`);
  return idx;
}

/** 绘制顺序关键帧：order = 插槽名（底→顶）；给子集时其余插槽按原相对顺序填进剩下的位置 */
export function drawOrderKey(s: StudioState, args: { frame: number; animation?: string; order?: string[]; remove?: boolean }): unknown {
  const p = need(s);
  return write(s, () => {
    const anim = useAnimation(p, args.animation);
    const at = Math.max(0, Math.min(anim.duration, Math.round(args.frame)));
    p.seek(at);
    if (args.remove) { if (!removeZOrderKeyframe(p, at)) throw new Error(`no draw-order key at frame ${at}`); return { frame: at, removed: true }; }
    const slots = p.skeleton.armature.slot.map((x) => x.name);
    const names = args.order ?? [];
    if (!names.length) throw new Error('order required (slot names, bottom → top)');
    for (const n of names) if (!slots.includes(n)) throw new Error(`unknown slot: ${n}`);
    if (new Set(names).size !== names.length) throw new Error('order has duplicates');
    let full: string[];
    if (names.length === slots.length) full = names;
    else {
      // 子集：这些插槽占据它们原来位置的集合，按给定顺序重排
      const pos = names.map((n) => slots.indexOf(n)).sort((a, b) => a - b);
      full = [...slots]; pos.forEach((q, i) => { full[q] = names[i]; });
    }
    // 时间轴第一帧之前运行时会沿用第一帧 → 在 0 帧补一个「绑定顺序」键，键前保持原顺序
    if (at > 0 && !(anim.zOrder?.frame?.length)) { p.seek(0); if (!setZOrderKeyframe(p, slots.map((_, i) => i))) throw new Error('draw-order key failed'); p.seek(at); }
    if (!setZOrderKeyframe(p, full.map((n) => slots.indexOf(n)))) throw new Error('draw-order key failed');
    return { frame: at, animation: anim.name, order: full };
  });
}

export function eventKey(s: StudioState, args: { frame: number; name: string; animation?: string; kind?: 'event' | 'sound' | 'action' }): unknown {
  const p = need(s);
  return write(s, () => {
    useAnimation(p, args.animation);
    if (!addEventFrame(p, args.frame, args.kind === 'sound' || args.kind === 'action' ? args.kind : 'custom', args.name)) throw new Error('event add failed');
    return { frame: args.frame, name: args.name };
  });
}

/* ---------------- 网格顶点变形动画（FFD） ---------------- */

export interface FfdKeyArgs {
  slot: string;
  frame: number;
  animation?: string;
  /** 相对绑定网格顶点的局部坐标偏移增量 [dx0, dy0, ...]（单位像素，y 向下） */
  vertices?: number[];
  /** 可选：浮点坐标轴起始下标（窗口外分量为 0）；省略时 vertices.length 必须严格等于 vertexCount * 2 */
  offset?: number;
  /** 补间曲线："linear" | "stepped" | "easeIn" | "easeOut" | "easeInOut" | 数字(DB tweenEasing) | [x1,y1,x2,y2] */
  easing?: unknown;
  /** easing 别名 */
  curve?: unknown;
  /** true = 删除该帧的 FFD 关键帧（轨道清空时移除轨道） */
  remove?: boolean;
}

function resolveFfdMesh(p: Player, slotName: string) {
  if (!slotName || typeof slotName !== 'string') throw new Error('slot 必须是非空字符串');
  const arm = p.skeleton.armature;
  const slot = arm.slot.find((x) => x.name === slotName);
  if (!slot) throw new Error(`unknown slot: ${slotName}`);
  const skin = p.skeleton.currentSkin() ?? arm.skin?.[0];
  const ss = skin?.slot.find((x) => x.name === slotName);
  const displays = ss?.display ?? [];
  const di = slot.displayIndex ?? 0;
  let display: DbDisplayData | undefined;
  if (di >= 0 && displays[di]) {
    display = displays[di];
    if ((display.type !== 'mesh' && display.type !== 2) || (display.vertices?.length ?? 0) < 6) {
      throw new Error(`slot "${slotName}" 不是网格显示对象（当前 type=${String(display.type ?? 'image')}，请先调用 mesh_create）`);
    }
  } else {
    display = displays.find((d) => (d.type === 'mesh' || d.type === 2) && (d.vertices?.length ?? 0) >= 6);
    if (!display) throw new Error(`slot "${slotName}" 没有网格显示对象（请先调用 mesh_create）`);
  }
  if (isBakedMesh(display)) {
    throw new Error(`slot "${slotName}" 是 .dbbin 烘焙权重网格（含 bindOffsets），不支持 FFD 写入`);
  }
  const floatCount = display.vertices!.length;
  const vertexCount = Math.floor(floatCount / 2);
  return { slot, skin, display, vertexCount, floatCount, weighted: Boolean(display.weights?.length) };
}

function validateFfdFrame(frame: number, anim: DbAnimationData): number {
  if (typeof frame !== 'number' || !Number.isFinite(frame)) throw new Error(`无效帧号: ${String(frame)}`);
  const dur = Math.max(0, anim.duration ?? 0);
  if (frame < 0 || frame > dur) {
    throw new Error(`帧号超出动画时长：frame=${frame}，动画 "${anim.name}" 的有效范围是 0..${dur}（如需更长请先调用 animation_update 调整 duration）`);
  }
  return Math.round(frame * 1000) / 1000;
}

function parseKeyTween(easingVal: unknown): { tweenEasing?: number | null; curve?: number[] } {
  if (easingVal === undefined || easingVal === null) return {};
  if (easingVal === 'stepped') return { tweenEasing: NaN };
  if (easingVal === 'linear') return { tweenEasing: 0 };
  if (easingVal === 'easeIn') return { curve: [0.42, 0, 1, 1], tweenEasing: 0 };
  if (easingVal === 'easeOut') return { curve: [0, 0, 0.58, 1], tweenEasing: 0 };
  if (easingVal === 'easeInOut') return { curve: [0.42, 0, 0.58, 1], tweenEasing: 0 };
  if (typeof easingVal === 'number') {
    if (!Number.isFinite(easingVal)) throw new Error(`无效的 easing 数值: ${easingVal}`);
    return { tweenEasing: easingVal };
  }
  if (Array.isArray(easingVal)) {
    if (easingVal.length < 4 || !easingVal.every((v) => typeof v === 'number' && Number.isFinite(v))) {
      throw new Error(`无效的贝塞尔曲线 easing：期望至少 4 个有限数字 [x1,y1,x2,y2]，实际为 ${JSON.stringify(easingVal)}`);
    }
    return { curve: easingVal as number[], tweenEasing: 0 };
  }
  throw new Error(`不支持的 easing 值：${JSON.stringify(easingVal)}（可用 "linear" | "stepped" | "easeIn" | "easeOut" | "easeInOut" | 数字 | [x1,y1,x2,y2]）`);
}

function buildFfdFullVertices(slotName: string, vertexCount: number, floatCount: number, vertices: unknown, offset: unknown): number[] {
  if (!Array.isArray(vertices)) {
    throw new Error(`缺少 vertices 参数：槽位 "${slotName}" 的网格有 ${vertexCount} 个顶点（期望 ${floatCount} 个浮点数 [dx0,dy0,...]，或设 remove: true 删除关键帧）`);
  }
  if (vertices.length === 0) {
    throw new Error(`vertices 不能为空数组：槽位 "${slotName}" 的网格有 ${vertexCount} 个顶点（期望 ${floatCount} 个浮点数 [dx0,dy0,...]；若要归零请传全 0 数组，若要删除关键帧请设 remove: true）`);
  }
  for (let i = 0; i < vertices.length; i++) {
    if (typeof vertices[i] !== 'number' || !Number.isFinite(vertices[i])) {
      throw new Error(`vertices[${i}] 不是有效数字: ${String(vertices[i])}`);
    }
  }
  if (offset === undefined) {
    if (vertices.length !== floatCount) {
      throw new Error(`vertices 长度不匹配：槽位 "${slotName}" 的网格有 ${vertexCount} 个顶点，期望 ${floatCount} 个浮点数 [dx0,dy0,...]，实际传入 ${vertices.length} 个（若只修改连续子区间请显式传入 offset）`);
    }
    return (vertices as number[]).slice();
  }
  if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0 || offset >= floatCount) {
    throw new Error(`offset 越界：offset=${String(offset)}，槽位 "${slotName}" 的浮点轴有效范围是 0..${floatCount - 1}（共 ${vertexCount} 个顶点 / ${floatCount} 个浮点数）`);
  }
  if (offset + vertices.length > floatCount) {
    throw new Error(`vertices 长度超出网格边界：offset=${offset}，传入 ${vertices.length} 个浮点数，超出槽位 "${slotName}" 的期望总长度 ${floatCount}（${vertexCount} 个顶点，该 offset 下最多允许 ${floatCount - offset} 个浮点数）`);
  }
  const full = new Array<number>(floatCount).fill(0);
  for (let i = 0; i < vertices.length; i++) full[offset + i] = (vertices as number[])[i];
  return full;
}

function applyFfdKey(p: Player, args: FfdKeyArgs): Record<string, unknown> {
  const anim = useAnimation(p, args.animation);
  const mesh = resolveFfdMesh(p, args.slot);
  const at = validateFfdFrame(args.frame, anim);
  if (args.remove) {
    const res = deleteFfdKeyframe(anim, args.slot, at);
    if (!res.removed) {
      throw new Error(`槽位 "${args.slot}" 在动画 "${anim.name}" 的第 ${at} 帧没有 FFD 关键帧（当前关键帧: [${res.keys.join(', ')}]）`);
    }
    return { slot: args.slot, animation: anim.name, frame: at, removed: true, keys: res.keys };
  }
  const full = buildFfdFullVertices(args.slot, mesh.vertexCount, mesh.floatCount, args.vertices, args.offset);
  const tween = parseKeyTween(args.easing ?? args.curve);
  const keys = setFfdKeyframe(anim, args.slot, at, full, {
    name: mesh.display.name ?? mesh.display.path ?? args.slot,
    skin: mesh.skin?.name ?? '',
    ...tween,
  });
  let nonZeroCount = 0;
  for (let v = 0; v < mesh.vertexCount; v++) {
    if (Math.abs(full[v * 2]) > 1e-6 || Math.abs(full[v * 2 + 1]) > 1e-6) nonZeroCount++;
  }
  return {
    slot: args.slot,
    animation: anim.name,
    frame: at,
    vertexCount: mesh.vertexCount,
    floatCount: mesh.floatCount,
    offset: args.offset ?? 0,
    nonZeroVertices: nonZeroCount,
    keys,
  };
}

/** 网格顶点变形（FFD）关键帧：写入相对绑定网格顶点的局部坐标偏移增量 [dx0, dy0, ...]。 */
export function ffdKey(s: StudioState, args: FfdKeyArgs): unknown {
  const p = need(s);
  return write(s, () => applyFfdKey(p, args));
}

/** 批量写入多个 FFD 关键帧：整批共用一次撤销快照、失败全批回滚、只同步一次。 */
export function ffdKeys(
  s: StudioState,
  args: { animation?: string; slot?: string; keys: Array<Omit<FfdKeyArgs, 'slot'> & { slot?: string }> },
): unknown {
  const p = need(s);
  if (!Array.isArray(args.keys) || args.keys.length === 0) {
    throw new Error('keys 必须是非空数组');
  }
  return write(s, () => {
    const results: Array<Record<string, unknown>> = [];
    const perSlotKeys = new Map<string, number[]>();
    for (let i = 0; i < args.keys.length; i++) {
      const item = args.keys[i];
      if (!item || typeof item !== 'object') throw new Error(`keys[${i}] 必须是对象`);
      const merged: FfdKeyArgs = {
        ...item,
        slot: item.slot ?? args.slot ?? '',
        animation: item.animation ?? args.animation,
      };
      try {
        const r = applyFfdKey(p, merged);
        results.push(r);
        perSlotKeys.set(`${String(r.animation)}:${String(r.slot)}`, (r.keys as number[]) ?? []);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`keys[${i}] 失败: ${msg}`);
      }
    }
    return {
      written: results.length,
      slots: Object.fromEntries(perSlotKeys),
    };
  });
}

/** 只读采样某网格插槽在指定帧的 FFD 顶点偏移与变形后局部顶点，用于自检。 */
export function ffdGet(s: StudioState, args: { slot: string; frame?: number; animation?: string }): unknown {
  const p = need(s);
  const arm = p.skeleton.armature;
  const wanted = args.animation ?? p.animation?.name;
  const anim = (arm.animation ?? []).find((a) => a.name === wanted) ?? (args.animation ? undefined : p.animation);
  if (!anim) throw new Error(`unknown animation: ${args.animation ?? '(none)'}`);
  const mesh = resolveFfdMesh(p, args.slot);
  const at = validateFfdFrame(args.frame ?? p.position, anim);
  const timeline = ffdTimelineOf(anim, args.slot);
  const keys = timeline?.frame?.length ? ffdFrameStarts(timeline.frame) : [];
  const isKey = keys.some((k) => Math.abs(k - at) < 1e-4);
  const sampled = timeline ? sampleFfd(timeline, at, timeline.offset ?? 0, mesh.floatCount) : null;
  const round3 = (v: number) => Math.round(v * 1000) / 1000;
  const offsets = sampled ? Array.from(sampled, round3) : new Array<number>(mesh.floatCount).fill(0);
  const baseVertices = mesh.display.vertices!.map(round3);
  const deformedVertices = baseVertices.map((v, i) => round3(v + offsets[i]));
  const nonZeroVertices: Array<{ index: number; dx: number; dy: number }> = [];
  for (let v = 0; v < mesh.vertexCount; v++) {
    const dx = offsets[v * 2], dy = offsets[v * 2 + 1];
    if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6) nonZeroVertices.push({ index: v, dx, dy });
  }
  return {
    slot: args.slot,
    animation: anim.name,
    frame: at,
    duration: anim.duration,
    vertexCount: mesh.vertexCount,
    floatCount: mesh.floatCount,
    weighted: mesh.weighted,
    hasTimeline: Boolean(timeline),
    isKey,
    keys,
    offsets,
    baseVertices,
    deformedVertices,
    nonZeroVertices,
  };
}

/* ---------------- 预览 ---------------- */

function renderSetup(s: StudioState, animation?: string): { p: Player; pages: RasterImage[] } {
  const p = need(s);
  if (!s.page) throw new Error('project has no atlas image');
  if (animation) useAnimation(p, animation); else if (p.animation) p.setupPose = false;
  return { p, pages: [s.page] };
}

const BG: Record<string, [number, number, number, number]> = { transparent: [0, 0, 0, 0], light: [232, 232, 232, 255], dark: [40, 42, 48, 255], white: [255, 255, 255, 255] };

type RenderView = { fit?: 'geometry' | 'content'; bounds?: [number, number, number, number]; bones?: 'off' | 'on' | 'only' | boolean; showBones?: boolean };

/** 取景：显式 bounds > fit:'content'（按不透明像素，图集重排/透明边不影响）> 'geometry'（默认，四边形几何，旧行为） */
function viewBounds(p: Player, page: RasterImage, args: RenderView, frames?: number[]): Bounds {
  if (args.bounds) {
    const [minX, minY, maxX, maxY] = args.bounds;
    if (![minX, minY, maxX, maxY].every(Number.isFinite) || maxX <= minX || maxY <= minY) throw new Error('bounds must be [minX,minY,maxX,maxY] with max>min');
    return { minX, minY, maxX, maxY };
  }
  return args.fit === 'content' ? animationContentBounds(p, page, frames) : animationBounds(p, frames);
}
function bonesMode(args: RenderView): 'off' | 'on' | 'only' {
  if (args.bones === true || args.showBones === true) return 'on';
  return args.bones === 'on' || args.bones === 'only' ? args.bones : 'off';
}
function renderWithBones(p: Player, pages: RasterImage[], opts: { width: number; height: number; bounds: Bounds; background: [number, number, number, number] }, mode: 'off' | 'on' | 'only'): RasterImage {
  if (mode === 'only') {
    const img: RasterImage = { width: opts.width, height: opts.height, rgba: new Uint8Array(opts.width * opts.height * 4) };
    for (let i = 0; i < opts.width * opts.height; i++) img.rgba.set(opts.background, i * 4);
    drawBoneOverlay(img, p, opts.bounds);
    return img;
  }
  const img = renderPlayer(p, pages, opts);
  if (mode === 'on') drawBoneOverlay(img, p, opts.bounds);
  return img;
}
const roundBounds = (b: Bounds) => [b.minX, b.minY, b.maxX, b.maxY].map((v) => +v.toFixed(3));

/**
 * bones：'off'（默认，只画部件像素）/ 'on'（部件 + 骨骼叠加层）/ 'only'（只画骨骼，同取景，可透明底）。
 * 返回实际用的 bounds，下次传回去即可得到完全相同取景的图。
 */
export function renderFrame(s: StudioState, args: { out: string; animation?: string; frame?: number; width?: number; height?: number; background?: string; setup?: boolean; trim?: number } & RenderView): unknown {
  const { p, pages } = renderSetup(s, args.animation);
  if (args.setup) p.setupPose = true;
  const bounds: Bounds = args.setup ? (p.seek(0), viewBounds(p, pages[0], args, [0])) : viewBounds(p, pages[0], args);
  p.seek(args.frame ?? 0);
  const mode = bonesMode(args);
  let img = renderWithBones(p, pages, { width: args.width ?? 512, height: args.height ?? 512, bounds, background: BG[args.background ?? 'light'] ?? BG.light }, mode);
  let crop: number[] | undefined;
  if (typeof args.trim === 'number' && args.trim >= 0) {
    // 按内容裁剪：透明底看 alpha，不透明底看与背景色不同的像素
    const bg = BG[args.background ?? 'light'] ?? BG.light;
    let x0 = img.width, y0 = img.height, x1 = -1, y1 = -1;
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      const fg = bg[3] === 0 ? img.rgba[i + 3] > 0 : (img.rgba[i] !== bg[0] || img.rgba[i + 1] !== bg[1] || img.rgba[i + 2] !== bg[2]);
      if (fg) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    if (x1 >= 0) {
      const m = Math.round(args.trim);
      x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(img.width - 1, x1 + m); y1 = Math.min(img.height - 1, y1 + m);
      crop = [x0, y0, x1 - x0 + 1, y1 - y0 + 1];
      img = cropRaster(img, x0, y0, crop[2], crop[3]);
    }
  }
  mkdirSync(dirname(resolve(args.out)), { recursive: true });
  writeFileSync(args.out, encodePng(img));
  p.setupPose = false;
  return { out: resolve(args.out), animation: p.animation?.name, frame: args.frame ?? 0, size: [img.width, img.height], bounds: roundBounds(bounds), fit: args.bounds ? 'explicit' : args.fit ?? 'geometry', bones: mode, ...(crop ? { crop } : {}) };
}

/** 渲染整段动画：frames(png 序列) / sheet(联系表) / gif / mp4（gif/mp4 需要 ffmpeg） */
export function renderAnimation(s: StudioState, args: { out: string; animation?: string; format?: 'frames' | 'sheet' | 'gif' | 'mp4'; width?: number; height?: number; step?: number; columns?: number; background?: string } & RenderView): unknown {
  const { p, pages } = renderSetup(s, args.animation);
  const fmt = args.format ?? 'sheet';
  const W = args.width ?? (fmt === 'sheet' ? 200 : 400), H = args.height ?? W;
  const bounds = viewBounds(p, pages[0], args);
  const mode = bonesMode(args);
  const step = Math.max(1, Math.round(args.step ?? (fmt === 'sheet' ? Math.max(1, Math.ceil(p.duration / 12)) : 1)));
  const frames: number[] = [];
  for (let f = 0; f < Math.max(1, p.duration); f += step) frames.push(f);
  const bg = BG[args.background ?? (fmt === 'mp4' ? 'light' : fmt === 'gif' ? 'light' : 'light')] ?? BG.light;
  const imgs = frames.map((f) => { p.seek(f); return renderWithBones(p, pages, { width: W, height: H, bounds, background: bg }, mode); });
  const out = resolve(args.out);
  if (fmt === 'sheet') {
    const cols = Math.max(1, Math.min(imgs.length, args.columns ?? 6));
    const rowsN = Math.ceil(imgs.length / cols);
    const sheet: RasterImage = { width: cols * W, height: rowsN * H, rgba: new Uint8Array(cols * W * rowsN * H * 4) };
    for (let i = 0; i < sheet.width * sheet.height; i++) sheet.rgba.set(bg, i * 4);
    imgs.forEach((im, i) => blitRaster(sheet, im, (i % cols) * W, Math.floor(i / cols) * H));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, encodePng(sheet));
    return { out, format: fmt, animation: p.animation?.name, frames, size: [sheet.width, sheet.height], bounds: roundBounds(bounds) };
  }
  const dir = fmt === 'frames' ? out : join(tmpdir(), `bs-frames-${process.pid}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  imgs.forEach((im, i) => writeFileSync(join(dir, `f_${String(i).padStart(4, '0')}.png`), encodePng(im)));
  if (fmt === 'frames') return { out: dir, format: fmt, animation: p.animation?.name, frames: frames.length };
  const fps = String(p.frameRate / step);
  mkdirSync(dirname(out), { recursive: true });
  const common = ['-y', '-loglevel', 'error', '-framerate', fps, '-i', join(dir, 'f_%04d.png')];
  if (fmt === 'gif') execFileSync('ffmpeg', [...common, '-vf', 'split[a][b];[a]palettegen=reserve_transparent=1[p];[b][p]paletteuse', '-loop', '0', out]);
  else execFileSync('ffmpeg', [...common, '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', out]);
  rmSync(dir, { recursive: true, force: true });
  return { out, format: fmt, animation: p.animation?.name, frames: frames.length, fps: Number(fps) };
}

/* ---------------- 导出 ---------------- */

export function spineExport(s: StudioState, args: { outDir: string; version?: SpineVersion | '3.6'; validate?: boolean; name?: string; curves?: 'auto' | 'bezier' | 'bake' }): unknown {
  const p = need(s);
  const name = args.name ?? s.name ?? 'skeleton';
  const outDir = resolve(args.outDir);
  mkdirSync(outDir, { recursive: true });
  const doc = JSON.parse(serializeSkeletonData(p.doc)) as DbSkeletonData;
  const armature = p.skeleton.armature;
  const version = args.version ?? armature.spineSource?.version ?? '4.2';
  if (version === '3.6') {
    if (armature.spineSource?.features.length) throw new Error('请按源版本导出 Spine 专有特性。');
    const legacy = serializeSpineSkeleton(doc, {});
    const file = join(outDir, `${name}.json`);
    writeFileSync(file, JSON.stringify(legacy.spines[0], null, 1));
    return { version, json: file, note: 'legacy 3.6 writer (no weighted meshes, no atlas)' };
  }
  const tex = s.tex ? { ...s.tex, imagePath: `${name}.png` } : null;
  const r = exportSpineAsset(doc, { armature: armature.name, version, texture: tex, images: './', curves: args.curves });
  const dataPath = join(outDir, `${name}.${r.extension}`);
  const input = r.extension === 'json' ? r.json as SpineJson : r.bytes;
  let validation: unknown = null;
  let spine = r.extension === 'json' ? (r.json.skeleton as { spine: string }).spine : version;
  if (args.validate !== false && tex) {
    if (!r.original && r.extension === 'json' && r.version === '4.2') {
      validation = summarizeValidation(validateSpineExport(r.json, r.atlas, { ...doc, armature: [armature] }, tex));
    } else {
      const parsed = readNativeSpineRuntime(input);
      spine = parsed.data.version ?? spine;
      validation = { ok: true, runtime: r.version, bones: parsed.data.bones.length, slots: parsed.data.slots.length, animations: parsed.data.animations.map((an) => an.name) };
    }
  }
  writeFileSync(dataPath, r.extension === 'json' ? JSON.stringify(r.json, null, 1) : r.bytes);
  let atlas: string | null = null, png: string | null = null;
  if (tex && s.page) {
    atlas = join(outDir, `${name}.atlas`); writeFileSync(atlas, r.atlas);
    png = join(outDir, `${name}.png`); writeFileSync(png, encodePng(s.page));
  }
  return { version, spine, [r.extension]: dataPath, atlas, png, validation };
}

function summarizeValidation(v: ReturnType<typeof validateSpineExport>) {
  return { ok: v.ok, runtime: v.spineRuntime, bones: v.bones, slots: v.slots, maxBoneErrorPx: +v.maxBoneError.toFixed(4), maxVertexErrorPx: +v.maxVertexError.toFixed(4), animations: v.animations };
}

export function dragonbonesExport(s: StudioState, args: { outDir: string; name?: string }): unknown {
  const p = need(s);
  const data = serializeDragonBonesExport(p.doc.raw);
  const name = args.name ?? s.name ?? 'skeleton';
  const outDir = resolve(args.outDir);
  mkdirSync(outDir, { recursive: true });
  const ske = join(outDir, `${name}_ske.json`);
  writeFileSync(ske, data);
  const out: Record<string, string> = { ske };
  if (s.tex && s.page) {
    out.tex = join(outDir, `${name}_tex.json`); writeFileSync(out.tex, JSON.stringify({ ...s.tex, name, imagePath: `${name}_tex.png` }, null, 1));
    out.png = join(outDir, `${name}_tex.png`); writeFileSync(out.png, encodePng(s.page));
  }
  return out;
}

/* ---------------- 编辑器联动 ---------------- */

export async function editorUrl(s: StudioState, args: { animation?: string; frame?: number; play?: boolean }): Promise<unknown> {
  const name = s.name;
  let focusRes: { running: boolean; delivered: boolean; baseUrl: string | null } = { running: false, delivered: false, baseUrl: null };
  if (name) {
    focusRes = await requestEditorFocus({
      project: name,
      collabKey: name,
      tabId: s.tabId ?? null,
      animation: args.animation ?? null,
      frame: typeof args.frame === 'number' ? args.frame : null,
      play: Boolean(args.play),
    });
  } else {
    const base = await findEditorUrl();
    focusRes = { running: Boolean(base), delivered: false, baseUrl: base };
  }
  const base = focusRes.baseUrl;
  const q = new URLSearchParams();
  if (name && !isCollabKey(name)) q.set('aiproject', name);
  if (args.animation) q.set('anim', args.animation);
  if (args.frame) q.set('frame', String(args.frame));
  if (args.play) q.set('play', '1');
  return {
    running: focusRes.running,
    focusedInEditor: focusRes.delivered,
    collabKey: name ?? null,
    url: base && name && !isCollabKey(name) ? `${base}/?${q}` : base,
    hint: focusRes.delivered
      ? '已在 BoneStudio 软件的项目标签页中打开/聚焦该项目；修改会自动原地同步并在操作期间锁定该页签。'
      : base
        ? 'BoneStudio 正在运行，请在软件内项目标签页查看（无需打开独立浏览器预览链接）。'
        : 'BoneStudio 未运行：启动软件后将在项目标签页中自动显示协作工程。',
    workspace: projectsDir(),
  };
}

export async function editorScreenshot(s: StudioState, args: { out: string; animation?: string; frame?: number; width?: number; height?: number; waitMs?: number }): Promise<unknown> {
  if (s.autoSync && s.player) sync(s);
  const info = await editorUrl(s, args) as { url: string | null };
  if (!info.url) throw new Error('editor dev server not found (run npm run dev in the repo, or set BONESTUDIO_EDITOR_URL)');
  const chrome = process.env.CHROME_PATH ?? ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find((c) => existsSync(c));
  if (!chrome) throw new Error('no Chrome found (set CHROME_PATH)');
  const puppeteer = (await import('puppeteer-core')).default;
  const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: args.width ?? 1440, height: args.height ?? 900 });
    // dev server 有 HMR websocket，networkidle 永远等不到 → 等 DOM + canvas 出现
    await page.goto(info.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('canvas', { timeout: 20000 }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, args.waitMs ?? 2500));
    mkdirSync(dirname(resolve(args.out)), { recursive: true });
    await page.screenshot({ path: resolve(args.out) as `${string}.png` });
  } finally { await browser.close(); }
  return { out: resolve(args.out), url: info.url };
}

/* ---------------- IK 约束 ---------------- */

/** 新建 / 修改 / 删除 IK 约束（DragonBones 约定：bone = 链末端，chain 1 = 双骨）。 */
export function ikSet(s: StudioState, args: { name?: string; bone?: string; target?: string; chain?: number; bendPositive?: boolean; weight?: number; remove?: boolean }): unknown {
  const arm = armatureOf(s);
  return write(s, () => {
    const existing = args.name ? (arm.ik ?? []).find((c) => c.name === args.name) : undefined;
    if (args.remove) {
      if (!args.name || !removeIkConstraint(arm, args.name)) throw new Error(`unknown ik: ${args.name}`);
      return { removed: args.name };
    }
    if (existing) {
      if (!setIkConstraint(arm, existing.name!, { bone: args.bone, target: args.target, chain: args.chain, bendPositive: args.bendPositive, weight: args.weight })) throw new Error('ik update rejected');
      // setIkConstraint 把 chain 夹到 1..2；保持 DB 约定 0/1
      existing.chain = Math.max(0, Math.min(1, Math.round(args.chain ?? existing.chain ?? 1)));
      return { ik: existing };
    }
    if (!args.bone || !args.target) throw new Error('bone and target required');
    const spec = { name: args.name, bone: args.bone, target: args.target, chain: args.chain ?? 1, bendPositive: args.bendPositive, weight: args.weight };
    const check = validateIkConstraint(arm, spec);
    if (!check.ok) throw new Error(check.reason);
    const name = addIkConstraint(arm, spec);
    if (!name) throw new Error('ik add failed');
    return { ik: (arm.ik ?? []).find((c) => c.name === name) };
  });
}

export function ikList(s: StudioState): unknown {
  return { ik: armatureOf(s).ik ?? [] };
}

/* ---------------- 吸附拼接 / 关节焊接 ---------------- */

import { boneJoints, prepareReference, type SnapReference } from '../core/snapFit';
import { currentDisplay, fitMeshContour, referenceIoU, renderToRef as renderToRefCore, setupItems, snapOrder, snapSlot } from '../core/snapAssemble';
import { extendRegion, weldMeshWeights } from '../core/jointWeld';

const refCache = new Map<string, { mtime: number; ref: SnapReference }>();
function loadReference(file: string): SnapReference {
  const st = statSync(file).mtimeMs;
  const hit = refCache.get(file);
  if (hit && hit.mtime === st) return hit.ref;
  const ref = prepareReference(decodePng(readFileSync(file)));
  refCache.set(file, { mtime: st, ref });
  return ref;
}

export function snapToReference(s: StudioState, args: { reference: string; origin?: [number, number]; scale?: number; slots?: string[]; exclude?: string[]; radius?: number; strength?: number; rotRange?: number; scaleRange?: number; joints?: boolean; apply?: boolean; passes?: number; minVisible?: number; prior?: number; overlayOut?: string }): unknown {
  const p = need(s);
  if (!s.page) throw new Error('project has no atlas image');
  const ref = loadReference(args.reference);
  const f = { origin: args.origin ?? [ref.width / 2, ref.height] as [number, number], scale: args.scale ?? 1 };
  const arm = armatureOf(s);
  const iouOf = () => { p.rebuildSkeleton(); return referenceIoU(p, s.page!, ref, f); };
  const iouBefore = iouOf();
  if (args.apply === false && !args.slots) {
    if (args.overlayOut) {
      // 叠图：参考图 50% + 当前绑定姿态 50%，红 = 只有参考有、青 = 只有部件有
      const src = decodePng(readFileSync(args.reference));
      const mine = renderToRefCore(s.page!, setupItems(p), ref, f);
      const out: RasterImage = { width: ref.width, height: ref.height, rgba: new Uint8Array(ref.width * ref.height * 4) };
      for (let i = 0; i < ref.width * ref.height; i++) {
        const a = mine.rgba[i * 4 + 3] / 255, fgm = ref.fg[i], hm = a > 0.5;
        for (let c = 0; c < 3; c++) {
          const r = src.rgba[i * 4 + c] * (src.rgba[i * 4 + 3] / 255) + 255 * (1 - src.rgba[i * 4 + 3] / 255);
          const m = mine.rgba[i * 4 + c] * a + 255 * (1 - a);
          out.rgba[i * 4 + c] = Math.round(0.5 * r + 0.5 * m);
        }
        if (fgm && !hm) out.rgba.set([230, 40, 40], i * 4); else if (hm && !fgm) out.rgba.set([0, 190, 210], i * 4);
        out.rgba[i * 4 + 3] = 255;
      }
      mkdirSync(dirname(resolve(args.overlayOut)), { recursive: true });
      writeFileSync(args.overlayOut, encodePng(out));
      // 同时输出参考图坐标系下的纯渲染（白底），方便和原图逐像素对比
      const plain: RasterImage = { width: ref.width, height: ref.height, rgba: new Uint8Array(ref.width * ref.height * 4) };
      for (let i = 0; i < ref.width * ref.height; i++) { const a = mine.rgba[i * 4 + 3] / 255; for (let c = 0; c < 3; c++) plain.rgba[i * 4 + c] = Math.round(mine.rgba[i * 4 + c] * a + 255 * (1 - a)); plain.rgba[i * 4 + 3] = 255; }
      writeFileSync(args.overlayOut.replace(/\.png$/i, '') + '_plain.png', encodePng(plain));
    }
    return { iou: iouBefore, reference: args.reference, size: [ref.width, ref.height], overlay: args.overlayOut ? resolve(args.overlayOut) : undefined };
  }
  const run = () => {
    const parts: unknown[] = [];
    const names = snapOrder(arm, (args.slots ?? arm.slot.map((x) => x.name)).filter((n) => !args.exclude?.includes(n)));
    for (let pass = 0; pass < Math.max(1, args.passes ?? 1); pass++) for (const name of names) {
      p.rebuildSkeleton();
      parts.push({ pass, ...snapSlot(p, s.page!, ref, f, name, args) });
    }
    return { iouBefore, iouAfter: iouOf(), parts };
  };
  return args.apply === false ? run() : write(s, run);
}

export function weldJoints(s: StudioState, args: { mode?: 'texture' | 'weights' | 'both'; overlap?: number; radius?: number; band?: number; lateral?: number; slots?: string[]; exclude?: string[] }): unknown {
  const p = need(s);
  if (!s.page || !s.tex) throw new Error('project has no atlas image');
  const arm = armatureOf(s);
  const mode = args.mode ?? 'both', overlap = args.overlap ?? 6, radius = args.radius ?? 18, band = args.band ?? 16, lateral = args.lateral ?? 60;
  return write(s, () => {
    const W = boneWorlds(arm);
    const joints = boneJoints(arm, W);
    const ok = (n: string) => (!args.slots || args.slots.includes(n)) && !args.exclude?.includes(n);
    const pairs: unknown[] = [];
    const extended: Record<string, number> = {}, welded: Record<string, number> = {}, skipped: string[] = [];
    // 世界坐标下各插槽的不透明区域（用来判断关节是否落在部件上）
    p.rebuildSkeleton();
    const items = setupItems(p);
    const b = animationBounds(p, [0]);
    const pad = radius + 4, org: [number, number] = [-b.minX + pad, -b.minY + pad];
    const box = { width: Math.ceil(b.maxX - b.minX + 2 * pad), height: Math.ceil(b.maxY - b.minY + 2 * pad) };
    const alphaOf = new Map<string, RasterImage>();
    const covers = (slot: string, x: number, y: number, r: number) => {
      let im = alphaOf.get(slot);
      if (!im) { im = renderToRefCore(s.page!, items.filter((it) => it.slot === slot), box, { origin: org, scale: 1 }); alphaOf.set(slot, im); }
      const cx = Math.round(x + org[0]), cy = Math.round(y + org[1]);
      for (let yy = cy - r; yy <= cy + r; yy++) for (let xx = cx - r; xx <= cx + r; xx++) {
        if (xx < 0 || yy < 0 || xx >= im.width || yy >= im.height || (xx - cx) ** 2 + (yy - cy) ** 2 > r * r) continue;
        if (im.rgba[(yy * im.width + xx) * 4 + 3] > 128) return true;
      }
      return false;
    };
    const texJoints = new Map<string, Array<{ x: number; y: number }>>();
    for (const j of joints) {
      const P = arm.bone[j.parent].name, C = arm.bone[j.child].name;
      const side = (bone: string) => arm.slot.filter((x) => x.parent === bone && ok(x.name) && (x.displayIndex ?? 0) >= 0 && covers(x.name, j.x, j.y, Math.round(radius / 2)));
      const ps = side(P), cs = side(C);
      if (!ps.length || !cs.length) continue;
      pairs.push(`${C}: ${ps.map((x) => x.name).join('+')} ↔ ${cs.map((x) => x.name).join('+')}`);
      for (const sl of [...ps, ...cs]) {
        const d = currentDisplay(arm, sl.name)!;
        if (d.type === 'mesh') {
          if (mode !== 'texture' && d.weights?.length) welded[sl.name] = (welded[sl.name] ?? 0) + weldMeshWeights(arm, W, d, j, band, lateral);
          else if (mode !== 'weights' && !d.weights?.length) skipped.push(`${sl.name}: 网格未加权，跳过`);
        } else if (mode !== 'weights') {
          const list = texJoints.get(sl.name) ?? []; list.push({ x: j.x, y: j.y }); texJoints.set(sl.name, list);
        }
      }
    }
    if (mode !== 'weights') for (const [slotName, js] of texJoints) {
      const slot = arm.slot.find((x) => x.name === slotName)!;
      const d = currentDisplay(arm, slotName)!;
      const region = d.path ?? d.name!;
      const sub = s.tex!.SubTexture.find((t) => t.name === region);
      if (!sub) continue;
      const shared = (arm.skin?.[0]?.slot ?? []).some((ss) => ss.display.some((x) => x !== d && (x.path ?? x.name) === region));
      if (shared) { skipped.push(`${slotName}: 区域 ${region} 被多个显示对象共用，跳过延伸`); continue; }
      const M = multiply(W[arm.bone.findIndex((bb) => bb.name === slot.parent)], matFromTransform(d.transform));
      const inv = invert(M);
      const local = js.map((j) => { const [lx, ly] = apply(inv, j.x, j.y); return { x: lx + sub.width * (d.pivot?.x ?? 0.5), y: ly + sub.height * (d.pivot?.y ?? 0.5) }; });
      const res = extendRegion(cropRaster(s.page!, sub.x, sub.y, sub.width, sub.height), local, overlap, radius);
      if (!res.filled) continue;
      // extendRegion 四周各补 overlap 像素；把没填到的透明边裁掉，并平移显示变换保证原像素世界位置不变
      // （否则四边多出的透明边让四边形变大 → 渲染自动取景变化 → setup 与原图 IoU 掉到 ~0.95）
      const P = Math.max(0, Math.round(overlap));
      const trimmed = trimExtended(res.image, P, sub.width, sub.height);
      const px = d.pivot?.x ?? 0.5, py = d.pivot?.y ?? 0.5;
      const ox = trimmed.x0 + px * trimmed.image.width - (P + px * sub.width), oy = trimmed.y0 + py * trimmed.image.height - (P + py * sub.height);
      if (Math.abs(ox) > 1e-9 || Math.abs(oy) > 1e-9) {
        const L = matFromTransform(d.transform);
        d.transform = { ...(d.transform ?? {}), x: +((d.transform?.x ?? 0) + L[0] * ox + L[2] * oy).toFixed(3), y: +((d.transform?.y ?? 0) + L[1] * ox + L[3] * oy).toFixed(3) };
      }
      addRegion(s, region, trimmed.image);
      extended[slotName] = res.filled;
    }
    if (Object.keys(extended).length) rebuildPlayer(s);
    return { pairs, extended, welded, skipped };
  });
}

/** 把 extendRegion 的结果裁到「原矩形 ∪ 新填像素」的包围盒；返回裁剪起点 */
export function trimExtended(img: RasterImage, P: number, w: number, h: number): { image: RasterImage; x0: number; y0: number } {
  let x0 = P, y0 = P, x1 = P + w, y1 = P + h;
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    if (img.rgba[(y * img.width + x) * 4 + 3] === 0) continue;
    if (x < x0) x0 = x; if (y < y0) y0 = y; if (x + 1 > x1) x1 = x + 1; if (y + 1 > y1) y1 = y + 1;
  }
  const image = cropRaster(img, x0, y0, x1 - x0, y1 - y0);
  return { image, x0, y0 };
}

/** 轮廓双向贴合：网格部件边界向参考图轮廓收 / 拉（被遮挡不算、关节重叠区保留） */
export function fitContour(s: StudioState, args: { reference: string; origin?: [number, number]; scale?: number; slots?: string[]; exclude?: string[]; maxShift?: number; jointKeep?: number; sigma?: number; iterations?: number }): unknown {
  const p = need(s);
  if (!s.page) throw new Error('project has no atlas image');
  const ref = loadReference(args.reference);
  const f = { origin: args.origin ?? [ref.width / 2, ref.height] as [number, number], scale: args.scale ?? 1 };
  const arm = armatureOf(s);
  return write(s, () => {
    p.rebuildSkeleton();
    const iouBefore = referenceIoU(p, s.page!, ref, f);
    const names = (args.slots ?? arm.slot.map((x) => x.name)).filter((n) => !args.exclude?.includes(n) && currentDisplay(arm, n)?.type === 'mesh');
    const parts: unknown[] = [];
    for (let it = 0; it < Math.max(1, args.iterations ?? 2); it++) for (const n of names) {
      p.rebuildSkeleton();
      parts.push({ it, ...fitMeshContour(p, s.page!, ref, f, n, args) });
    }
    p.rebuildSkeleton();
    return { iouBefore, iouAfter: referenceIoU(p, s.page!, ref, f), parts };
  });
}

/**
 * 网格单边拉伸：把网格靠某一边（世界坐标包围盒的 top/bottom/left/right）的顶点沿该方向推 amount 像素，
 * 往对边线性衰减到 0（对边不动）。用于把脖子下端伸进领口、袖口伸进手套等「补洞 / 做重叠」。
 */
export function meshStretch(s: StudioState, args: { slot: string; edge: 'top' | 'bottom' | 'left' | 'right'; amount: number; span?: number; from?: 'top' | 'bottom' | 'left' | 'right'; fromSpan?: number }): unknown {
  const arm = armatureOf(s);
  return write(s, () => {
    const slot = arm.slot.find((x) => x.name === args.slot);
    const d = currentDisplay(arm, args.slot);
    if (!slot || !d || d.type !== 'mesh' || !d.vertices) throw new Error(`${args.slot} is not a mesh (call mesh_create first)`);
    const W = boneWorlds(arm);
    const weighted = !!d.weights?.length;
    const M: Mat2D = weighted ? ((d.slotPose?.length === 6 ? d.slotPose : [1, 0, 0, 1, 0, 0]) as unknown as Mat2D) : W[arm.bone.findIndex((b) => b.name === slot.parent)];
    const inv = invert(M);
    const v = d.vertices;
    const pts: Array<[number, number]> = [];
    for (let k = 0; k + 1 < v.length; k += 2) pts.push(apply(M, v[k], v[k + 1]));
    const horiz = args.edge === 'left' || args.edge === 'right';
    const vals = pts.map((q) => (horiz ? q[0] : q[1]));
    const lo = Math.min(...vals), hi = Math.max(...vals);
    const toward = args.edge === 'bottom' || args.edge === 'right';
    const span = Math.max(1e-6, args.span ?? hi - lo);
    let moved = 0;
    // from：另一条边的就近权重（如 edge=left, from=bottom → 只把下端往左撑开，上端不动）
    const fromW = (x: number, y: number) => {
      if (!args.from || args.from === args.edge) return 1;
      const fh = args.from === 'left' || args.from === 'right';
      const fv = pts.map((q) => (fh ? q[0] : q[1]));
      const flo = Math.min(...fv), fhi = Math.max(...fv);
      const ft = args.from === 'bottom' || args.from === 'right';
      const fd = ft ? fhi - (fh ? x : y) : (fh ? x : y) - flo;
      return Math.max(0, 1 - fd / Math.max(1e-6, args.fromSpan ?? fhi - flo));
    };
    pts.forEach(([x, y], i) => {
      const dist = toward ? hi - (horiz ? x : y) : (horiz ? x : y) - lo;
      const w = Math.max(0, 1 - dist / span) * fromW(x, y);
      if (w <= 0) return;
      const delta = args.amount * w * (toward ? 1 : -1);
      const [lx, ly] = apply(inv, horiz ? x + delta : x, horiz ? y : y + delta);
      v[i * 2] = +lx.toFixed(3); v[i * 2 + 1] = +ly.toFixed(3); moved++;
    });
    return { slot: args.slot, edge: args.edge, amount: args.amount, moved };
  });
}

/**
 * 擦掉部件贴图里的一块（椭圆，区域像素坐标，带羽化）：例如把衣服领口里面那块深色「洞」挖空，
 * 让下层的脖子从领口里露出来、和领口重叠。只支持图片显示对象（要在 mesh_create 之前或网格 uv 不依赖这块时用）。
 */
export function regionErase(s: StudioState, args: { slot: string; ellipse: [number, number, number, number]; feather?: number }): unknown {
  const arm = armatureOf(s);
  return write(s, () => {
    const d = currentDisplay(arm, args.slot);
    const region = d?.path ?? d?.name;
    const sub = s.tex?.SubTexture.find((t) => t.name === region);
    if (!d || !region || !sub || !s.page) throw new Error(`slot ${args.slot} has no region`);
    const img = cropRaster(s.page, sub.x, sub.y, sub.width, sub.height);
    const [cx, cy, rx, ry] = args.ellipse, fe = Math.max(0.01, args.feather ?? 2);
    let erased = 0;
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
      const r = Math.hypot((x + 0.5 - cx) / rx, (y + 0.5 - cy) / ry);
      const k = Math.max(0, Math.min(1, (r - 1) * Math.min(rx, ry) / fe + 1)); // 1=保留 0=擦掉
      if (k >= 1) continue;
      const i = (y * img.width + x) * 4 + 3;
      const a = Math.round(img.rgba[i] * k);
      if (a !== img.rgba[i]) { img.rgba[i] = a; erased++; }
    }
    addRegion(s, region, img);
    rebuildPlayer(s);
    return { slot: args.slot, region, erased };
  });
}


/* ---------------- 皮肤 / 换皮（不动骨架、权重、网格与动画） ---------------- */

/** 双线性插值缩放到指定宽高（换皮 keepSize 时保持边缘平滑与预乘 alpha 质量） */
function resizeRaster(src: RasterImage, w: number, h: number): RasterImage {
  if (src.width === w && src.height === h) return src;
  const out: RasterImage = { width: w, height: h, rgba: new Uint8Array(w * h * 4) };
  for (let y = 0; y < h; y++) {
    const sy = Math.max(0, Math.min(src.height - 1, (y + 0.5) * src.height / h - 0.5));
    const y0 = Math.floor(sy), y1 = Math.min(src.height - 1, y0 + 1), fy = sy - y0;
    for (let x = 0; x < w; x++) {
      const sx = Math.max(0, Math.min(src.width - 1, (x + 0.5) * src.width / w - 0.5));
      const x0 = Math.floor(sx), x1 = Math.min(src.width - 1, x0 + 1), fx = sx - x0;
      const i00 = (y0 * src.width + x0) * 4, i10 = (y0 * src.width + x1) * 4;
      const i01 = (y1 * src.width + x0) * 4, i11 = (y1 * src.width + x1) * 4;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      const dst = (y * w + x) * 4;
      const a00 = src.rgba[i00 + 3], a10 = src.rgba[i10 + 3], a01 = src.rgba[i01 + 3], a11 = src.rgba[i11 + 3];
      const a = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
      out.rgba[dst + 3] = Math.round(a);
      if (a > 0.5) {
        const aw00 = a00 * w00, aw10 = a10 * w10, aw01 = a01 * w01, aw11 = a11 * w11;
        for (let c = 0; c < 3; c++) {
          out.rgba[dst + c] = Math.round((src.rgba[i00 + c] * aw00 + src.rgba[i10 + c] * aw10 + src.rgba[i01 + c] * aw01 + src.rgba[i11 + c] * aw11) / a);
        }
      }
    }
  }
  return out;
}

export function skinList(s: StudioState): unknown {
  const sk = need(s).skeleton;
  return { current: sk.skinName ?? '', skins: sk.skins() };
}

export function skinSet(s: StudioState, args: { name: string }): unknown {
  const sk = need(s).skeleton;
  if (!sk.setSkin(args.name)) throw new Error(`unknown skin: ${args.name} (have: ${sk.skins().map((x) => x.name || '(default)').join(', ')})`);
  if (s.autoSync) sync(s);
  return { current: sk.skinName ?? '', skins: sk.skins() };
}

export function skinClone(s: StudioState, args: { name: string; from?: string }): unknown {
  const arm = armatureOf(s);
  return write(s, () => {
    const skins = arm.skin ?? (arm.skin = []);
    if (skins.some((x) => (x.name ?? '') === args.name)) throw new Error(`skin already exists: ${args.name}`);
    const src = (args.from !== undefined ? skins.find((x) => (x.name ?? '') === args.from) : need(s).skeleton.currentSkin()) ?? skins[0];
    if (!src) throw new Error('no source skin to clone');
    const copy = JSON.parse(JSON.stringify(src)) as typeof src;
    copy.name = args.name;
    skins.push(copy);
    need(s).skeleton.setSkin(args.name);
    return { cloned: args.name, from: src.name ?? '', slots: copy.slot?.length ?? 0, skins: need(s).skeleton.skins() };
  });
}

export function regionSwap(s: StudioState, args: { slot: string; file: string; display?: number | string; skin?: string; keepSize?: boolean }): unknown {
  const arm = armatureOf(s);
  const raw = decodePng(readFileSync(args.file));
  return write(s, () => {
    const skins = arm.skin ?? [];
    const targetSkinName = args.skin ?? need(s).skeleton.skinName ?? skins[0]?.name ?? '';
    const skinIdx = skins.findIndex((x) => (x.name ?? '') === targetSkinName);
    const skin = skinIdx >= 0 ? skins[skinIdx] : skins[0];
    if (!skin) throw new Error(`unknown skin: ${targetSkinName}`);
    const ss = skin.slot.find((x) => x.name === args.slot);
    const slot = arm.slot.find((x) => x.name === args.slot);
    if (!ss || !slot) throw new Error(`unknown slot: ${args.slot}`);
    const idx = typeof args.display === 'number' ? args.display
      : typeof args.display === 'string' ? ss.display.findIndex((x) => (x.name ?? x.path) === args.display)
      : (slot.displayIndex ?? 0);
    const d = ss.display[idx];
    const baseName = d?.name ?? args.slot;
    const prevRegion = d?.path ?? d?.name;
    const sub = s.tex?.SubTexture.find((t) => t.name === prevRegion) ?? s.tex?.SubTexture.find((t) => t.name === baseName);
    if (!d || !prevRegion || !sub) throw new Error(`slot ${args.slot} display ${idx} has no region in atlas`);
    const keep = args.keepSize !== false;
    const img = keep ? resizeRaster(raw, sub.width, sub.height) : raw;
    const targetRegion = skinIdx > 0 && skin.name ? `${skin.name}__${baseName}` : prevRegion;
    d.path = targetRegion !== d.name ? targetRegion : undefined;
    addRegion(s, targetRegion, img);
    if (!keep && (d.width !== undefined || d.height !== undefined)) { d.width = img.width; d.height = img.height; }
    rebuildPlayer(s);
    if (args.skin !== undefined) need(s).skeleton.setSkin(args.skin);
    return {
      slot: args.slot,
      skin: skin.name ?? '',
      region: targetRegion,
      oldSize: [sub.width, sub.height],
      inputSize: [raw.width, raw.height],
      newSize: [img.width, img.height],
      resized: keep && (raw.width !== sub.width || raw.height !== sub.height),
      meshPreserved: d.type === 'mesh' || d.type === 2,
    };
  });
}

/* ---------------- MCP 修图图层（工程侧车，导出只取烘焙后的图集） ---------------- */

type PaintTarget = { slot: string; skin?: string; display?: number | string };
const paintKey = (skin: string, slot: string, display: number): string => JSON.stringify([skin, slot, display]);
const bakedPaintRegion = (key: string): string => `__paint_${createHash('sha1').update(key).digest('hex').slice(0, 16)}`;
const imageB64 = (img: RasterImage): string => Buffer.from(encodePng(img)).toString('base64');
const fromB64 = (value: string): RasterImage => decodePng(Buffer.from(value, 'base64'));

function paintTarget(s: StudioState, args: PaintTarget) {
  const arm = armatureOf(s);
  const skinName = args.skin ?? need(s).skeleton.skinName ?? '';
  const skin = arm.skin?.find((x) => (x.name ?? '') === skinName);
  if (!skin) throw new Error(`unknown skin: ${skinName}`);
  const slot = arm.slot.find((x) => x.name === args.slot);
  const skinSlot = skin.slot.find((x) => x.name === args.slot);
  if (!slot || !skinSlot) throw new Error(`unknown slot: ${args.slot}`);
  const index = typeof args.display === 'number' ? args.display
    : typeof args.display === 'string' ? skinSlot.display.findIndex((x) => x.name === args.display || x.path === args.display)
    : Math.max(0, slot.displayIndex ?? 0);
  const display = skinSlot.display[index];
  if (!display) throw new Error(`unknown display in slot ${args.slot}: ${String(args.display ?? index)}`);
  const region = display.path ?? display.name;
  if (!region) throw new Error(`display ${index} has no atlas region`);
  const displayName = display.name ?? region;
  const sub = s.tex?.SubTexture.find((x) => x.name === region);
  if (!sub || !s.page) throw new Error(`missing atlas region: ${region}`);
  return { arm, skinName, skin, slot, display, displayName, index, region, sub, key: paintKey(skinName, args.slot, index) };
}

function paintStack(s: StudioState, args: PaintTarget, create = false): { target: ReturnType<typeof paintTarget>; stack: PaintStack } {
  const target = paintTarget(s, args);
  s.paint ??= { version: 1, stacks: {} };
  let stack = s.paint.stacks[target.key];
  if (!stack && create) {
    const sub = target.sub;
    stack = { skin: target.skinName, slot: args.slot, display: target.index,
      displayName: target.displayName, sourceRegion: target.region,
      base: imageB64(cropRaster(s.page!, sub.x, sub.y, sub.width, sub.height)), layers: [] };
    s.paint.stacks[target.key] = stack;
  }
  if (!stack) throw new Error(`no paint layers for ${args.slot}; call paint_layer_add first`);
  if (stack.displayName !== target.displayName) throw new Error('display changed since paint stack was created');
  if (target.region !== stack.sourceRegion && target.region !== bakedPaintRegion(target.key)) throw new Error('atlas region changed since paint stack was created');
  return { target, stack };
}

function paintComposed(stack: PaintStack, preserveAlpha = true): RasterImage {
  const base = fromB64(stack.base);
  const layers = stack.layers.map((layer) => ({ layer, patch: fromB64(layer.png), mask: fromB64(layer.mask) }));
  for (const { mask } of layers) if (mask.width !== base.width || mask.height !== base.height) throw new Error('paint mask size differs from base');
  return composePaint(base, layers, preserveAlpha);
}

export function paintInspect(s: StudioState, args: PaintTarget & { outDir?: string }): unknown {
  const target = paintTarget(s, args);
  const stack = s.paint?.stacks[target.key] ?? { skin: target.skinName, slot: args.slot, display: target.index,
    displayName: target.displayName, sourceRegion: target.region,
    base: imageB64(cropRaster(s.page!, target.sub.x, target.sub.y, target.sub.width, target.sub.height)), layers: [] };
  const base = fromB64(stack.base);
  const files: Record<string, string> = {};
  if (args.outDir) {
    mkdirSync(args.outDir, { recursive: true });
    files.base = join(args.outDir, 'base.png');
    files.composite = join(args.outDir, 'composite.png');
    writeFileSync(files.base, encodePng(base));
    writeFileSync(files.composite, encodePng(paintComposed(stack)));
    for (const layer of stack.layers) {
      const file = join(args.outDir, `${layer.id}.png`), mask = join(args.outDir, `${layer.id}_mask.png`);
      writeFileSync(file, Buffer.from(layer.png, 'base64'));
      writeFileSync(mask, Buffer.from(layer.mask, 'base64'));
      files[layer.id] = file;
      files[`${layer.id}_mask`] = mask;
    }
  }
  return { skin: target.skinName, slot: args.slot, display: target.index, size: [base.width, base.height],
    sourceRegion: stack.sourceRegion, layers: stack.layers.map(({ png: _png, mask: _mask, ...meta }) => meta), files };
}

export function paintLayerAdd(s: StudioState, args: PaintTarget & { file: string; name?: string; x?: number; y?: number; mask?: 'full' | 'empty' }): unknown {
  const patch = decodePng(readFileSync(args.file));
  if (patch.width < 1 || patch.height < 1 || patch.width > 4096 || patch.height > 4096) throw new Error('patch size must be 1..4096');
  return write(s, () => {
    const { stack } = paintStack(s, args, true);
    const base = fromB64(stack.base);
    const layer: PaintLayer = { id: `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
      name: args.name ?? '补丁', png: imageB64(patch), mask: imageB64(blankMask(base.width, base.height, args.mask === 'empty' ? 0 : 255)),
      x: args.x ?? 0, y: args.y ?? 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true };
    if (![layer.x, layer.y].every(Number.isFinite)) throw new Error('bad patch position');
    stack.layers.push(layer);
    return { slot: args.slot, skin: stack.skin, display: stack.display, layer: layer.id,
      patchSize: [patch.width, patch.height], baseSize: [base.width, base.height] };
  }, { rebuild: false });
}

function findPaintLayer(stack: PaintStack, id: string): PaintLayer {
  const layer = stack.layers.find((x) => x.id === id);
  if (!layer) throw new Error(`unknown paint layer: ${id}`);
  return layer;
}

export function paintMaskStroke(s: StudioState, args: PaintTarget & { layer: string; points: Array<[number, number]>; radius: number; feather?: number; mode: 'reveal' | 'erase' }): unknown {
  if (!Array.isArray(args.points) || args.points.length > 1000 || !args.points.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) throw new Error('bad brush points');
  if (args.mode !== 'reveal' && args.mode !== 'erase') throw new Error('mode must be reveal or erase');
  return write(s, () => {
    const { stack } = paintStack(s, args);
    const layer = findPaintLayer(stack, args.layer);
    const mask = fromB64(layer.mask);
    const changed = strokeMask(mask, args.points, args.radius, args.feather ?? 0.3, args.mode);
    layer.mask = imageB64(mask);
    return { slot: args.slot, layer: args.layer, changedPixels: changed };
  }, { rebuild: false });
}

export function paintLayerUpdate(s: StudioState, args: PaintTarget & { layer: string; name?: string; x?: number; y?: number; scaleX?: number; scaleY?: number; rotation?: number; opacity?: number; visible?: boolean; fillTransparent?: boolean; index?: number }): unknown {
  for (const key of ['x', 'y', 'scaleX', 'scaleY', 'rotation', 'opacity', 'index'] as const) {
    const v = args[key]; if (v !== undefined && !Number.isFinite(v)) throw new Error(`bad ${key}`);
  }
  if ((args.scaleX !== undefined && args.scaleX <= 0) || (args.scaleY !== undefined && args.scaleY <= 0)) throw new Error('scale must be positive');
  if (args.opacity !== undefined && (args.opacity < 0 || args.opacity > 1)) throw new Error('opacity must be 0..1');
  return write(s, () => {
    const { stack } = paintStack(s, args), layer = findPaintLayer(stack, args.layer);
    for (const key of ['name', 'x', 'y', 'scaleX', 'scaleY', 'rotation', 'opacity', 'visible', 'fillTransparent'] as const) {
      const value = args[key]; if (value !== undefined) (layer as unknown as Record<string, unknown>)[key] = value;
    }
    if (args.index !== undefined) {
      if (!Number.isInteger(args.index) || args.index < 0 || args.index >= stack.layers.length) throw new Error('bad layer index');
      stack.layers.splice(stack.layers.indexOf(layer), 1);
      stack.layers.splice(args.index, 0, layer);
    }
    return { slot: args.slot, layer: args.layer, index: stack.layers.indexOf(layer),
      x: layer.x, y: layer.y, scaleX: layer.scaleX, scaleY: layer.scaleY,
      rotation: layer.rotation, opacity: layer.opacity, visible: layer.visible, fillTransparent: layer.fillTransparent ?? false };
  }, { rebuild: false });
}

export function paintLayerRemove(s: StudioState, args: PaintTarget & { layer: string }): unknown {
  return write(s, () => {
    const { stack } = paintStack(s, args);
    const index = stack.layers.findIndex((x) => x.id === args.layer);
    if (index < 0) throw new Error(`unknown paint layer: ${args.layer}`);
    stack.layers.splice(index, 1);
    return { slot: args.slot, removed: args.layer, remaining: stack.layers.length };
  }, { rebuild: false });
}

/** 不修改工程；可以同时输出部件合成图和整角色动作帧。 */
export function paintPreview(s: StudioState, args: PaintTarget & { partOut: string; frameOut?: string; animation?: string; frame?: number; setup?: boolean; width?: number; height?: number; preserveAlpha?: boolean }): unknown {
  const { target, stack } = paintStack(s, args);
  const img = paintComposed(stack, args.preserveAlpha !== false);
  mkdirSync(dirname(args.partOut), { recursive: true });
  writeFileSync(args.partOut, encodePng(img));
  let frame: unknown = null;
  if (args.frameOut) {
    mkdirSync(dirname(args.frameOut), { recursive: true });
    const copy = new Player(JSON.parse(serializeSkeletonData(need(s).doc)), s.tex ?? null);
    const temp: StudioState = { player: copy, path: '', tex: s.tex ? JSON.parse(JSON.stringify(s.tex)) : null, page: s.page };
    const copySkin = copy.skeleton.armature.skin.find((x) => (x.name ?? '') === target.skinName)!;
    const copyDisplay = copySkin.slot.find((x) => x.name === args.slot)!.display[target.index];
    const previewRegion = `__paint_preview_${createHash('sha1').update(target.key).digest('hex').slice(0, 12)}`;
    addRegion(temp, previewRegion, img);
    copyDisplay.path = previewRegion;
    rebuildPlayer(temp);
    temp.player!.skeleton.setSkin(target.skinName);
    frame = renderFrame(temp, { out: args.frameOut, animation: args.animation, frame: args.frame,
      setup: args.setup, width: args.width, height: args.height, background: 'transparent' });
  }
  return { slot: args.slot, skin: target.skinName, display: target.index, part: args.partOut, frame };
}

/** 烘焙到当前皮肤的独立图集区域；源图、补丁、蒙版仍留在 paint_layers.json。 */
export function paintBake(s: StudioState, args: PaintTarget & { preserveAlpha?: boolean }): unknown {
  return write(s, () => {
    const { target, stack } = paintStack(s, args);
    const img = paintComposed(stack, args.preserveAlpha !== false);
    const region = bakedPaintRegion(target.key);
    target.display.path = region;
    addRegion(s, region, img);
    rebuildPlayer(s);
    need(s).skeleton.setSkin(target.skinName);
    return { slot: args.slot, skin: target.skinName, display: target.index, region,
      size: [img.width, img.height], layers: stack.layers.length, sourcePreserved: true };
  });
}
