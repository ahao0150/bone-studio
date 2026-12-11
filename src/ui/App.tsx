import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Player } from '../core/player';
import type { DbTextureAtlasData } from '../core/types';
import { readCovers } from '../core/project/covers';
import { ACCEPT_OPEN_PROJECT, ACCEPT_IMPORT_ASSET, isImageFile } from './fileTypes';
import { FOLDER_INPUT_ATTRS, collectDroppedFiles, hasFileTransfer } from './folderFiles';
import { addBoneBetween } from '../core/boneEdit';
import { DocumentControls, HeadButton, MenuBar, Panel, Tabs, ToolRail, type MenuDef, type ToolId, TOOLS, STRUCTURE_MESH_TOOLS } from './chrome';
import { InfoPanel, ProjectBrowser, PropertiesPanel, SpineFeaturePanel } from './panels';
import { StageSelectionStatus } from './app/StageHudViews';
import { TimelineDock } from './TimelineDock';
import { addEventFrame, eventsAt, removeEventFrame, updateEventParams } from '../core/eventEdit';
import { allTrackRefs } from '../core/trackKeyEdit';
import { setTweenRotate } from '../core/curveEdit';
import { BoneFramePanel } from './BoneFramePanel';
import { EventPanel } from './EventPanel';
import { CurveDock } from './CurvePanel';
import { SheetPanel, SheetProperties, SheetToolbar } from './SheetPanel';
import { SheetFrameBar } from './SheetFrameBar';
import { SymbolLibraryTree } from './SymbolLibraryTree';
import { DrawOrderPanel } from './DrawOrderPanel';
import { useStageMenuStyle } from './app/useStageMenuFit';
import { useAgentDock } from './app/useAgentDock';
import { AgentDockSlot, AgentRail, buildAgentEditorContext } from './app/AgentDockSlot';
import type { EditorContextSnapshot } from '../agent/types';
import { BUILTIN_AI_AGENT_PLUGIN_ID } from '../plugins/registry';
import { findConflict, labelOf, readHotkeys, writeHotkeys } from '../core/hotkeys';
import { isDesktopEdge } from '../core/browserEnv';
import { readLocale, setLocale, writeLocale, type Locale } from '../i18n';
import { readSceneTreeFilter, writeSceneTreeFilter } from '../core/sceneTreeFilter';
import { readStageFilter, type StageFilter } from '../core/stageFilter';
import { isLooping, isSheetArmature } from '../core/sheetEdit';
import { SlotPanel } from './SlotPanel';
import { MeshEditorBar } from './MeshEditorBar';
import { AnimationPanel } from './AnimationPanel';
import { TransformBar } from './TransformBar';
import { Sash, useStoredSize } from './Sash';
import type { WelcomeSample } from './WelcomeScreen';
import { type HelpTopic } from './HelpDialog';
import { assertWritable, isReadonly } from '../core/readonlyGuard';
import { AiCollabBar } from './AiCollabBar';
import {
  DEFAULT_SETTINGS, readGuides, readRecents, readSettings, writeGuides, writeSettings,
  type GuideLine, type RecentEntry, type StudioSettings,
} from '../core/project/settings';
import { Viewer } from './Viewer';
import type { ConfirmRequest } from './ConfirmDialog';
import type { PromptRequest } from './PromptDialog';
import {
  readonlyMenus, STAGE_BACKGROUNDS, type AiProjectState, type NoticeAction, type OpenDocument, type PendingLoad, type SampleDef,
} from './app/appHelpers';
import { buildAppMenus } from './app/appMenus';
import { AppContextMenus } from './app/AppContextMenus';
import { AppDialogs } from './app/AppDialogs';
import { FrontPanelDialog } from './app/FrontPanelDialog';
import { useFrontPanel } from './app/useFrontPanel';
import { useAppHotkeys } from './app/useAppHotkeys';
import { useBoneAndIkActions } from './app/useBoneAndIkActions';
import { useDocumentWorkspace } from './app/useDocumentWorkspace';
import { getDesktopBridge } from './app/desktopBridge';
import { useDesktopWorkspace } from './app/useDesktopWorkspace';
import { TitlebarActions } from './app/TitlebarActions';
import { useExportAndImport } from './app/useExportAndImport';
import { useAiCollab } from './app/useAiCollab';
import { useMeshEditActions } from './app/useMeshEditActions';
import { usePluginManager } from './app/usePluginManager';
import { useSheetActions } from './app/useSheetActions';
import { useSlotAndOrderActions } from './app/useSlotAndOrderActions';
import { useStageMenuActions } from './app/useStageMenuActions';
import { useTimelineActions } from './app/useTimelineActions';
import { armatureHasMesh, resolveFallbackTool } from './app/toolPolicy';
import { useToolSelection } from './app/useToolSelection';
import { useThemePreference, resolveTheme } from './app/useTheme';
import {
  setBoneTransform, snapshotArmature, type BoneTransformValues,
} from '../core/editing';
import { ikRoleOf } from '../core/ikEdit';
import { shouldFreezeChildren, snapshotChildWorlds, snapshotSlotWorlds, childLocalValues, displayOverridesFor } from '../core/inheritEdit';
import { readAutosave, writeAutosave } from '../core/project/autosave';
import { displayKeyAt } from '../core/slotEdit';

export function App() {
  const [player, setPlayer] = useState<Player | null>(null);
  /** P-19 选项卡管理（官方 `CloseTabButton.*`）：同时打开的文档，每个自带撤销栈 */
  const [documents, setDocuments] = useState<OpenDocument[]>([]);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  /** 欢迎页是固定页签。启动停在这里；打开文档后仍可点回来，不能关掉。 */
  const [welcomeActive, setWelcomeActive] = useState(true);
  const docSeq = useRef(0);
  const [version, setVersion] = useState(0);
  const [atlasUrl, setAtlasUrl] = useState<string | null>(null);
  const [textureData, setTextureData] = useState<DbTextureAtlasData | null>(null);
  const [samples, setSamples] = useState<SampleDef[]>([]);
  const [samplesReady, setSamplesReady] = useState(false);
  /** AI 工作区工程（`/aiprojects/manifest.json`）；null = 还没拉到 */
  const [aiProjects, setAiProjects] = useState<SampleDef[] | null>(null);
  const [aiState, setAiState] = useState<Record<string, AiProjectState>>({});
  /** 欢迎页卡片封面（`coverKey(kind, name)` → JPEG data URL） */
  const [covers, setCovers] = useState<Record<string, string>>(() => {
    try {
      // 旧版封面缓存（带骨骼线框），腾出配额
      window.localStorage.removeItem('bonestudio.covers');
      window.localStorage.removeItem('bonestudio.covers.v2');
    } catch { /* 存储不可用 */ }
    return readCovers(window.localStorage);
  });
  /** 刚打开的项目的封面键：工程载入后拍一张封面写到这里 */
  const coverTargetRef = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** what the `*_ske.dbbin` reader recovered (surface grids + families still pending) */
  const [decodeStats, setDecodeStats] = useState<{ surfaces: number; pending: string[] } | null>(null);  const [tool, setTool] = useState<ToolId>('select');

  /** 舞台过滤器条（官方 StageFilterBar 的 6 个开关），落在 localStorage */
  const [stageFilter, setStageFilter] = useState<StageFilter>(() => readStageFilter(window.localStorage));
  const [showLeft, setShowLeft] = useState(() => window.matchMedia('(min-width: 1680px) and (min-height: 1040px)').matches);
  const [showRight, setShowRight] = useState(true);
  const [showTimeline, setShowTimeline] = useState(true);
  const [hiddenSlots, setHiddenSlots] = useState<Set<string>>(new Set());
  /** 官方右键菜单的「锁定」：锁定的骨骼在舞台上点不中，锁定的对象在场景树里也点不中 */
  const [lockedBones, setLockedBones] = useState<Set<string>>(new Set());
  /** 骨骼级「隐藏」（官方 MenuItem-hide）：不在舞台上画这根骨骼 */
  const [hiddenBones, setHiddenBones] = useState<Set<string>>(new Set());
  const [lockedSlots, setLockedSlots] = useState<Set<string>>(new Set());
  const [selectedBone, setSelectedBone] = useState<string | null>(null);
  /** "设置父级" (P): the next stage click picks the new parent bone */
  const [parentPick, setParentPick] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null);
  /** 插槽多选（官方 MenuItem-selectChildSlots 等批量操作的基础）：主选中仍是 selectedSlot */
  const [selectedSlots, setSelectedSlots] = useState<Set<string>>(new Set());
  /**
   * 多选集合（官方 `Menu.Edit.SelectAll`「全选」+ Shift 点选 + 舞台框选）。
   * `selectedBone` 仍是**主选**（属性面板 / 时间轴都用它），这个集合只负责"哪些还选中着"。
   */
  const [selectedBones, setSelectedBones] = useState<Set<string>>(() => new Set());
  /** 舞台右键菜单（官方 `MenuItem-*`） */
  const [stageMenu, setStageMenu] = useState<{ x: number; y: number; bone: string | null; slot: string | null } | null>(null);
  /** 菜单壳（量自然尺寸用；键盘/鼠标命中的 `.stage-menu` 都是它） */
  const stageMenuRef = useRef<HTMLDivElement | null>(null);
  const stageMenuStyle = useStageMenuStyle(stageMenu, stageMenuRef);
  /** 「转换为元件...」（官方 MenuItem-convertToSymbol）：先记住目标插槽，再弹元件列表 */
  const [symbolPicker, setSymbolPicker] = useState<{ slot: string; index: number } | null>(null);
  /** 「选择性粘贴」对话框（官方 SelectivePaste.selectPasteContents「选择粘贴内容」） */
  const [pasteDialog, setPasteDialog] = useState<{ parent: string; children: boolean; keyFrames: boolean } | null>(null);
  const [showFrameBorder, setShowFrameBorder] = useState(false);
  const [sheetPlace, setSheetPlace] = useState<'absolute' | 'relative'>('absolute');
  const [editMode, setEditMode] = useState<'armature' | 'animation'>('armature');
  const editModeRef = useRef(editMode);
  editModeRef.current = editMode;
  const [scale, setScale] = useState(1);
  const [fitToken, setFitToken] = useState(0);
  const [rightTab, setRightTab] = useState('scene');
  const [orderDraft, setOrderDraft] = useState<string[] | null>(null);
  const [sceneFilter, setSceneFilter] = useState<boolean>(() => readSceneTreeFilter(window.localStorage));
  const [createMenu, setCreateMenu] = useState(false);
  const [libraryNode, setLibraryNode] = useState<string | null>(null);
  const [libraryHighlight, setLibraryHighlight] = useState<string | null>(null);
  const [tlTab, setTlTab] = useState('timeline');
  const [leftBottomTab, setLeftBottomTab] = useState<'curve' | 'info'>('curve');
  const [curveExpanded, setCurveExpanded] = useState(false);
  const [query, setQuery] = useState('');
  /**
   * 外部注入的舞台悬停高亮（官方 `StageNotification.ROLLOVER_BONE` / `ROLLOVER_SLOT` 的
   * 「面板 → 舞台」方向，§113）：由右侧场景树行 hover 写入，透传给 `Viewer` → `StageView`。
   * 舞台自身鼠标悬停走的是另一条路（StageView 内部 state），两者在舞台侧合并。
   */
  const [sceneHover, setSceneHover] = useState<{ kind: 'bone' | 'slot'; name: string } | null>(null);
  /**
   * 同值 bail：行 hover 会连续触发（冒泡 / 行间移动），避免同值反复 setState 引起重渲染。
   * **清空只清自己那一类**：hoverFromPoint 在同一个 handler 里会同时调用两者（命中骨骼时也传
   * `onHoverSlot(null)`），若无脑清空，后一次调用会把前一次刚设好的值抹掉。
   */
  const hoverSceneBone = useCallback((name: string | null) => {
    setSceneHover((prev) => {
      if (name === null) return prev?.kind === 'bone' ? null : prev;
      return prev?.kind === 'bone' && prev.name === name ? prev : { kind: 'bone', name };
    });
  }, []);
  const hoverSceneSlot = useCallback((name: string | null) => {
    setSceneHover((prev) => {
      if (name === null) return prev?.kind === 'slot' ? null : prev;
      return prev?.kind === 'slot' && prev.name === name ? prev : { kind: 'slot', name };
    });
  }, []);
  const [tlHeight, setTlHeight] = useState(200);
  // 官方编辑器每个区域都能拉伸；尺寸记在 localStorage 里，刷新后保持
  const [leftWidth, setLeftWidth] = useStoredSize('leftWidth', 208);
  const [rightWidth, setRightWidth] = useStoredSize('rightWidth', 218);
  const [leftTop, setLeftTop] = useStoredSize('leftTop', 330);
  const [rightTop, setRightTop] = useStoredSize('rightTop', 360);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeAction, setNoticeAction] = useState<NoticeAction | null>(null);
  /** non-blocking status toast: DragonBones never blocks the stage after a completed action */
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  const flash = useCallback((message: string, duration = 2400) => {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), duration);
  }, []);
  useEffect(() => () => { if (toastTimer.current !== null) window.clearTimeout(toastTimer.current); }, []);
  /** 播放时触发的动作/事件帧：右上角非阻塞提示，自动消失 */
  const [eventToasts, setEventToasts] = useState<{ id: number; text: string }[]>([]);
  const eventToastSeq = useRef(0);
  const pushEventToast = useCallback((text: string) => {
    const id = ++eventToastSeq.current;
    setEventToasts((list) => [...list.slice(-3), { id, text }]);
    window.setTimeout(() => setEventToasts((list) => list.filter((t) => t.id !== id)), 1600);
  }, []);
  /**
   * Edge（桌面）的鼠标手势会抢走「右键拖 = 平移」：手势一旦被浏览器认走，`pointermove`
   * 就被节流、页面还会失焦，舞台拖拽会中途断掉。浏览器级手势不受页面默认行为支配
   * （判定与出处见 `src/core/browserEnv.ts`），所以退一步提示用户改用 `H` 抓手 / 中键。
   *
   * 只在**第一次有舞台**时提示一次：欢迎屏上没有舞台，提示也用不上；切页签不该重复打扰。
   * 推迟到本轮 effect 之后再 flash：开发模式 StrictMode 会立刻跑清理、清掉 toast 计时器，
   * 同步 flash 会被清掉且 ref 已置位、不再补弹。
   */
  const edgeNoticeShown = useRef(false);
  useEffect(() => {
    if (edgeNoticeShown.current || !player || !isDesktopEdge()) return;
    edgeNoticeShown.current = true;
    window.setTimeout(() => {
      flash('Edge 的鼠标手势会抢走右键拖动；舞台平移请按 H 切到抓手，或按住中键拖动', 7000);
    }, 0);
  }, [player, flash]);
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
  const [modelVersion, setModelVersion] = useState(0);
  const [focusArea, setFocusArea] = useState<'stage' | 'timeline'>('stage');
  const [backgroundId, setBackgroundId] = useState<string>(() => {
    const saved = window.localStorage.getItem('bonestudio.background');
    if (!window.localStorage.getItem('bonestudio.background.dark')) {
      window.localStorage.setItem('bonestudio.background.dark', '1');
    }
    // 专业工具主题：旧的手绘暖纸底（paper）与棋盘底都归位到「随主题的棋盘」
    if (!saved || saved === 'paper' || saved === 'checker' || saved === 'checkerDark') {
      return resolveTheme(readSettings(window.localStorage).theme) === 'dark' ? 'checkerDark' : 'checker';
    }
    return saved;
  });
  const [bboxMode, setBboxMode] = useState<'add' | 'delete' | null>(null);
  const [ikTargetPick, setIkTargetPick] = useState(false);
  useEffect(() => { setIkTargetPick(false); }, [selectedBone, activeDocId]);
  const [reveal, setReveal] = useState<{ name: string; token: number } | null>(null);
  const locateBone = useCallback((name: string) => {
    setRightTab('scene');
    setSelectedBones(new Set([name]));
    setSelectedBone(name);
    setReveal((prev) => ({ name, token: (prev?.token ?? 0) + 1 }));
  }, []);
  const [settings, setSettings] = useState<StudioSettings>(() => readSettings(window.localStorage));
  // 主题：跟随系统 / 固定深色 / 固定浅色 —— 写 html[data-theme]，CSS token 层跟随
  const resolvedTheme = useThemePreference(settings.theme);
  const [hotkeys, setHotkeys] = useState<Record<string, string>>(() => readHotkeys(window.localStorage));
  const [locale, setLocaleState] = useState<Locale>(() => readLocale(window.localStorage));
  setLocale(locale);
  const [showSettings, setShowSettings] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [helpTopic, setHelpTopic] = useState<HelpTopic | null>(null);
  const [showAiPanel, setShowAiPanel] = useState(false);
  const [swapTarget, setSwapTarget] = useState<{ slot: string; index: number } | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ kind: 'bone' | 'slot'; name: string } | null>(null);
  const [showNewProject, setShowNewProject] = useState(false);
  const [showImportData, setShowImportData] = useState(false);
  const [hasAutosave, setHasAutosave] = useState<boolean>(() => typeof window !== 'undefined' && Boolean(readAutosave(window.localStorage)));
  const [showNewSymbol, setShowNewSymbol] = useState(false);
  const [confirmAsk, setConfirmAsk] = useState<ConfirmRequest | null>(null);
  const [promptAsk, setPromptAsk] = useState<PromptRequest | null>(null);

  const [recents, setRecents] = useState<RecentEntry[]>(() => readRecents(window.localStorage));
  const [transformSpace, setTransformSpace] = useState<'world' | 'parent' | 'local'>('world');
  const [guides, setGuides] = useState<GuideLine[]>(() => readGuides(window.localStorage));
  const [showGuides, setShowGuides] = useState(true);
  const pending = useRef<PendingLoad>({});
  const projectRef = useRef<Record<string, unknown> | null>(null);
  const projectNameRef = useRef<string>('');
  const workspaceRef = useRef<string>('');
  const externalPathRef = useRef<string>('');
  const history = useRef<{ stack: string[]; index: number }>({ stack: [], index: -1 });
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const playerRef = useRef<Player | null>(null);
  playerRef.current = player;
  const stageFilterRef = useRef(stageFilter);
  stageFilterRef.current = stageFilter;

  const autosaveTimerRef = useRef<number | null>(null);
  const scheduleAutosave = useCallback(() => {
    if (typeof window === 'undefined' || isReadonly()) return;
    if (autosaveTimerRef.current !== null) window.clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      const current = playerRef.current;
      if (!current || isReadonly()) return;
      const ok = writeAutosave(window.localStorage, {
        name: projectNameRef.current || current.doc.name || 'untitled',
        savedAt: Date.now(),
        doc: current.doc.raw,
      });
      if (ok) setHasAutosave(true);
    }, 400);
  }, []);
  useEffect(() => () => { if (autosaveTimerRef.current !== null) window.clearTimeout(autosaveTimerRef.current); }, []);

  const refresh = useCallback(() => {
    setVersion((value) => value + 1);
  }, []);

  const pushHistory = useCallback((snapshotOverride?: string | null) => {
    if (!assertWritable('pushHistory')) return;
    const current = playerRef.current;
    const snapshot = snapshotOverride ?? snapshotArmature(current);
    if (!snapshot) return;
    const stack = history.current.stack.slice(0, history.current.index + 1);
    if (stack[stack.length - 1] !== snapshot) stack.push(snapshot);
    if (stack.length > 60) stack.shift();
    history.current = { stack, index: stack.length - 1 };
    setHistoryState({ canUndo: stack.length > 0, canRedo: false });
    scheduleAutosave();
  }, [scheduleAutosave]);

  const requireArmatureMode = (what: string): boolean => {
    if (editModeRef.current === 'armature') return true;
    if (isSheetArmature(playerRef.current?.skeleton.armature)) {
      flash(`${what}：序列帧不使用骨架装配`);
      return false;
    }
    flash(`${what}：骨骼装配模式下才能操作（Ctrl+Tab 切换）`);
    return false;
  };
  const requireAnimationMode = (what: string): boolean => {
    if (editModeRef.current === 'animation') return true;
    flash(`${what}：动画制作模式下才能操作（Ctrl+Tab 切换）`);
    return false;
  };
  const runSlotEdit = useCallback((edit: (current: Player) => boolean): boolean => {
    const current = playerRef.current;
    if (!current) return false;
    pushHistory();
    const changed = edit(current);
    if (changed) {
      current.rebuildSkeleton();
      setModelVersion((value) => value + 1);
      refresh();
    }
    return changed;
  }, [pushHistory, refresh]);

  const applyBoneTransform = useCallback((name: string, patch: Partial<BoneTransformValues>, insert = true) => {
    const current = playerRef.current;
    if (!current || (!current.setupPose && !current.animation)) return false;
    const snapshot = shouldFreezeChildren(stageFilterRef.current.boneInherit) ? snapshotChildWorlds(current, name) : [];
    const slotSnapshot = shouldFreezeChildren(stageFilterRef.current.imageInherit) ? snapshotSlotWorlds(current, name) : [];
    const ok = setBoneTransform(current, name, current.position, patch, insert);
    if (!ok) return false;
    if (snapshot.length > 0 || slotSnapshot.length > 0) {
      current.rebuildSkeleton();
      for (const child of childLocalValues(current, snapshot)) {
        setBoneTransform(current, child.name, current.position, child.values, insert);
      }
      if (snapshot.length > 0) current.rebuildSkeleton();
      for (const entry of displayOverridesFor(current, slotSnapshot)) {
        current.skeleton.setDisplayOverride(entry.slot, entry.matrix);
      }
    }
    if (ok) current.applyPose();
    return ok;
  }, []);

  const resetBone = useCallback(() => {
    if (!assertWritable('resetBone')) return;
    const current = playerRef.current;
    const bone = selectedBone;
    if (!current || !bone || !current.animation || current.playing || current.setupPose) return;
    if (ikRoleOf(current.skeleton.armature, bone)?.role === 'chain') {
      flash('该骨骼在 IK 约束链内：姿态由约束求解决定，重置不会生效');
      return;
    }
    const binding = current.skeleton.armature.bone.find((entry) => entry.name === bone)?.transform ?? {};
    pushHistory();
    applyBoneTransform(bone, {
      x: binding.x ?? 0,
      y: binding.y ?? 0,
      skX: binding.skX ?? 0,
      skY: binding.skY ?? 0,
      scX: binding.scX ?? 1,
      scY: binding.scY ?? 1,
    });
    current.setPoseOverride(bone, null);
    current.applyPose();
    setModelVersion((value) => value + 1);
    refresh();
  }, [applyBoneTransform, flash, pushHistory, refresh, selectedBone]);

  const {
    plugins, agentPluginEnabled, showPlugins, setShowPlugins,
    installPluginFile, installPluginFromUrl, togglePlugin, dropPlugin, runPlugin,
  } = usePluginManager({ playerRef, pushHistory, refresh, flash, setNotice, setModelVersion });

  const {
    weightVertex, setWeightVertex, ffdMode, setFfdMode, meshDensity, setMeshDensity,
    meshEditMode, setMeshEditMode, meshEditSlot, setMeshEditSlot,
    selectedMeshVertices, setSelectedMeshVertices, meshUvLinked, setMeshUvLinked,
    meshInteriorPoints, setMeshInteriorPoints, weightBonePick, setWeightBonePick,
    paintWeight, clearWeightVertex, setWeightShare, dragMeshVertex, dropMeshVertex,
    deleteSelectedMeshVertices, addMeshVertexAt, addMeshVertexInside, toggleMeshLine,
    openMeshEditor, closeMeshEditor, toggleMeshEditor, resetMeshSelection, setMeshEnabled,
    stageHiddenSlots, stageShowBones, meshEditStats, meshEditVertexCount,
    addWeightBone, removeWeightBone, weldAllJoints, autoWeightSelection,
    autoOutlineSelection, completeOutline, moveFfdVertex,
  } = useMeshEditActions({
    player, playerRef, editMode, editModeRef, atlasUrl, version, tool, setTool,
    selectedSlot, setSelectedSlot, setSelectedSlots, hiddenSlots,
    boneVisibleFilter: stageFilter.boneVisible,
    deleteConfirmation: settings.deleteConfirmation,
    requireArmatureMode, pushHistory, runSlotEdit, refresh, flash,
    setNotice, setModelVersion, setConfirmAsk,
  });

  const hasMesh = useMemo(() => armatureHasMesh(player), [player, modelVersion, version]);
  const readonlyModeRef = useRef(false);

  const changeEditMode = useCallback((mode: 'armature' | 'animation') => {
    setEditMode(mode);
    setMeshEditMode(false);
    setMeshEditSlot(null);
    setTool((current) => resolveFallbackTool(current, {
      editMode: mode,
      playing: false,
      readonlyMode: readonlyModeRef.current,
      hasMesh,
      meshEditMode: false,
    }));
    setFfdMode(mode === 'animation');
  }, [hasMesh, setFfdMode, setMeshEditMode, setMeshEditSlot]);

  const {
    onionPrev, setOnionPrev, onionNext, setOnionNext, onion, setOnion,
    onionBefore, setOnionBefore, onionAfter, setOnionAfter,
    autoKey, setAutoKey, multiFrame, setMultiFrame, autoKeyRef, multiFrameRef,
    loop, setLoop, timelineFilter, setTimelineFilter, speed, setSpeed,
    curveClipboard, keySelection, setKeySelection, keySelectionRef,
    selectedTrack, setSelectedTrack, hasKeyClipboard, trackSelection, setTrackSelection,
    keyPositions, entryExists, runKeyEdit,
    toggleTrackKey, deleteTrackKeyAt, runEventEdit,
    toggleSlotColorKey, toggleDisplayKey, toggleFfdKey, ffdKeyed,
    moveSelectedKeys, scaleSelectedKeys, deleteSelectedKeys, distributeSelectedKeys,
    copySelectedKeys, cutSelectedKeys, pasteCopiedKeys,
    deleteTrackSelection, copyTrackSelection, pasteTrackClipboard,
    copyAnyKeys, deleteAnyKeys, cutAnyKeys, pasteAnyKeys,
    trackSelect, selectIkTrack, selectTrackRow, selectAllKeys,
    shiftFrames, selectColumnKeys,
    toggleKey, seek, stepFrames, jumpKey, togglePlay,
    animations, currentAnimation, position,
    curveTarget, curveState,
    applyCurvePreset, editCurve, copyCurrentCurve, pasteCopiedCurve,
    createAnimation, duplicateAnimation, renameAnimationEntry, dropAnimation, reorderAnimations,
    addTween, trackKeyClick, pruneKeys, spanTween, boneTween,
    keyMap, rows, extraTrackRows, animationKeyFrames, timelineRows, filterLockTools,
  } = useTimelineActions({
    player, playerRef, modelVersion, selectedBone, selectedBones, setSelectedBone, setSelectedBones,
    selectedSlot, setSelectedSlot, deleteConfirmation: settings.deleteConfirmation,
    showTimeline, tlTab, editModeRef, changeEditMode, requireAnimationMode, pushHistory, runSlotEdit,
    applyBoneTransform, locateBone, refresh, flash, setNotice, setModelVersion, setConfirmAsk,
  });

  const importImagesRef = useRef<((files: File[]) => void) | null>(null);
  const attachLibraryRef = useRef<(() => void) | null>(null);
  const resetTransientSelection = useCallback(() => {
    setSelectedBone(null);
    setSelectedBones(new Set());
    setSelectedSlot(null);
    setSelectedSlots(new Set());
    setHiddenSlots(new Set());
    setHiddenBones(new Set());
    setLockedBones(new Set());
    setLockedSlots(new Set());
    setMeshEditMode(false);
    setMeshEditSlot(null);
    setOrderDraft(null);
    setParentPick(false);
    setSelectedTrack(null);
  }, [setMeshEditMode, setMeshEditSlot, setSelectedTrack]);

  const closeProject = useCallback(() => {
    projectRef.current = null;
    projectNameRef.current = '';
    workspaceRef.current = '';
    externalPathRef.current = '';
    pending.current = {};
    setDocuments((prev) => {
      const seen = new Set<string>();
      for (const doc of prev) {
        doc.player.playing = false;
        if (doc.atlasUrl?.startsWith('blob:') && !seen.has(doc.atlasUrl)) {
          seen.add(doc.atlasUrl);
          URL.revokeObjectURL(doc.atlasUrl);
        }
      }
      return [];
    });
    setActiveDocId(null);
    setWelcomeActive(true);
    setPlayer(null);
    setAtlasUrl(null);
    setTextureData(null);
    setDecodeStats(null);
    resetTransientSelection();
    setError(null);
    setNotice(null);
    history.current = { stack: [], index: -1 };
    setHistoryState({ canUndo: false, canRedo: false });
    flash('已关闭项目');
  }, [flash, resetTransientSelection]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as { __bonestudio?: unknown }).__bonestudio = {
      player: () => playerRef.current,
      slotOrder: () => playerRef.current?.skeleton.armature.slot.map((x) => x.name) ?? [],
      drawOrder: () => playerRef.current?.renderItems().map((x) => x.slot) ?? [],
    };
  }, []);

  const showWelcome = welcomeActive || !player;
  const effectivePlayer = showWelcome ? null : player;
  const isDocLockedRef = useRef<(doc: OpenDocument) => boolean>(() => false);
  const dismissLockedRef = useRef<(collabKey: string) => void>(() => {});

  const {
    activateDocument, closeDocumentById, closeOtherDocuments, revealDocumentFolder, closeAllDocuments,
    hasDirtyDocuments, requestCloseWindow,
    refreshAiProjects, buildPlayer, restoreAutosave, postWorkspaceSave, noticeSaveFailure,
    loadSample, onOpenFiles, openExternalFromDisk, openRecentEntry, recordRecent, removeRecentEntry, clearRecentEntries,
    openWorkspaceTab, openAiProject, newFromAiProject, deleteAiProject, previewAnimation,
    openNewProject, createProject, createSymbol,
    libraryArmatures, atlasLabel, atlasRegionNames, atlasRegionRects, usedRegions,
    selectLibraryArmature, refreshLibrary, deleteLibrarySelection,
  } = useDocumentWorkspace({
    player, playerRef, documents, setDocuments, activeDocId, setActiveDocId, showWelcome, setWelcomeActive, docSeq,
    atlasUrl, setAtlasUrl, textureData, setTextureData, samples, setSamples, samplesReady, setSamplesReady,
    aiProjects, setAiProjects, aiState, setAiState, covers, setCovers, coverTargetRef,
    speed, loop, editModeRef, changeEditMode, modelVersion, historyState, deleteConfirmation: settings.deleteConfirmation,
    libraryNode, setLibraryNode, libraryHighlight, setLibraryHighlight,
    setPlayer, setSelectedBone, setSelectedSlot, setHiddenSlots, setLockedBones, setLockedSlots,
    setGuides, setError, setNotice, setNoticeAction, onPromptAttachLibrary: () => attachLibraryRef.current?.(),
    setDecodeStats, setModelVersion, setFitToken, setHistoryState,
    setRecents, setShowNewProject, setShowNewSymbol, setConfirmAsk, setPromptAsk, pending, projectRef,
    projectNameRef, workspaceRef, externalPathRef, history, resetTransientSelection,
    onDropImagesWhenActive: (files) => importImagesRef.current?.(files),
    isDocLocked: (doc) => isDocLockedRef.current(doc),
    onCloseLockedDoc: (collabKey) => dismissLockedRef.current(collabKey),
    closeProject, pushHistory, refresh, flash, pushEventToast,
  });

  const aiCollab = useAiCollab({
    documents, setDocuments, activeDocId, showWelcome,
    player, playerRef, modelVersion, history, setHistoryState,
    setAtlasUrl, setTextureData, setAiState, setModelVersion, setVersion,
    tool, setTool, changeEditMode, openWorkspaceTab, activateDocument,
    refreshAiProjects, flash,
  });
  isDocLockedRef.current = aiCollab.isDocLocked;
  dismissLockedRef.current = aiCollab.markDismissedLockedTab;
  const readonlyMode = aiCollab.readonlyMode;
  readonlyModeRef.current = readonlyMode;

  const { toolLocks, selectTool } = useToolSelection({
    player, playerRef, editMode, editModeRef, readonlyMode, hasMesh, meshEditMode,
    selectedBone, selectedSlot, setTool, setFfdMode,
    setSelectedBone, setSelectedBones, setSelectedSlot, setSelectedSlots,
    openMeshEditor, flash,
  });

  const openCollabProject = useCallback((collabKey: string) => {
    const existing = documents.find((doc) => doc.collabKey === collabKey);
    if (existing) {
      activateDocument(existing.id);
      return;
    }
    void openAiProject(collabKey);
  }, [activateDocument, documents, openAiProject]);

  const desktopWs = useDesktopWorkspace({ refreshAiProjects, setAiProjects, setNotice, setPromptAsk, flash });
  useEffect(() => { void desktopWs.pullWorkspaceProjects(); }, [aiProjects, desktopWs.pullWorkspaceProjects]);
  const agentCtxRef = useRef<EditorContextSnapshot>({});
  const agentDock = useAgentDock({ enabled: agentPluginEnabled, getEditorContext: () => agentCtxRef.current, flash });

  useEffect(() => {
    const bridge = getDesktopBridge();
    if (bridge) {
      return bridge.onCloseRequested((reason) => {
        requestCloseWindow(() => {
          if (reason === 'update') {
            void bridge.installUpdate?.().then((started) => {
              if (!started) flash('无法启动更新，请重试');
            }).catch(() => flash('无法启动更新，请重试'));
          } else {
            void bridge.forceClose();
          }
        });
      });
    }
    if (!hasDirtyDocuments) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [flash, hasDirtyDocuments, requestCloseWindow]);

  // 舞台默认棋盘底跟随亮暗（用户选了其它背景则不动）
  useEffect(() => {
    setBackgroundId((current) => {
      if (current !== 'checker' && current !== 'checkerDark') return current;
      return resolvedTheme === 'dark' ? 'checkerDark' : 'checker';
    });
  }, [resolvedTheme]);

  useEffect(() => { writeSettings(window.localStorage, settings); }, [settings]);
  useEffect(() => { writeHotkeys(window.localStorage, hotkeys); }, [hotkeys]);
  useEffect(() => { writeLocale(window.localStorage, locale); }, [locale]);
  useEffect(() => { writeGuides(window.localStorage, guides); }, [guides]);
  useEffect(() => { window.localStorage.setItem('bonestudio.background', backgroundId); }, [backgroundId]);

  const sheetEditing = isSheetArmature(player?.skeleton.armature);
  useEffect(() => {
    if (sheetEditing && editMode === 'armature') changeEditMode('animation');
  }, [sheetEditing, editMode, changeEditMode]);

  useEffect(() => {
    const current = playerRef.current;
    if (!current) return;
    current.clearPoseOverrides();
    if (editMode === 'armature') {
      current.playing = false;
      current.setupPose = true;
      current.position = 0;
      current.applyPose();
    } else if (current.setupPose) {
      current.setupPose = false;
      if (isSheetArmature(current.skeleton.armature)) current.playing = false;
      current.applyPose();
    } else {
      return;
    }
    setModelVersion((value) => value + 1);
    refresh();
  }, [editMode, player, refresh]);

  useEffect(() => {
    if (!player?.playing) return;
    // 播放中不逐帧重渲染整棵界面树：320 骨骼工程里一次完整重渲染约 50ms（场景树 + 时间轴），
    // 原来 60ms 一次（≈16Hz）直接把主线程占满（实测 320 骨骼播放只有 17fps）。
    // 播放头 / 帧号 / fps / 渲染耗时走 stageHud 外部订阅（只有几行文字重渲染）；
    // 依赖「当前帧」的派生数据（属性取样、轨道重算）按 1Hz 兜底同步一次，暂停时立即回到精确值。
    const timer = window.setInterval(() => setVersion((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [player, player?.playing]);

  const {
    sheetFrames, sortSheetFrames, removeSheetFrame, setSheetFrameRate, setSheetLoop,
    setSheetPlayTimes, sheetIndex, patchSheetFrame, flipSheetFrame, applySheetFrameToAll,
    sheetFrameValues, setSheetPivotUi, dragSheetBy, addSheetImage,
  } = useSheetActions({
    player, playerRef, currentAnimation, position, modelVersion,
    pushHistory, refresh, setModelVersion, setLibraryHighlight,
  });

  const {
    assetInputRef, replaceActiveAtlasUrl, openFileDialog, openFolderDialog, openLibraryFolderDialog,
    handleFolderInputFiles, openAssetDialog, importAssetFiles,
    dropImageFilesOnStage, importDataCommit, runExport, saveProject, saveProjectAs, exportProject,
  } = useExportAndImport({
    playerRef, documents, activeDocId, atlasUrl, setAtlasUrl, textureData, setTextureData, setDocuments,
    pending, coverTargetRef, projectRef, projectNameRef, workspaceRef, externalPathRef, fileInputRef, folderInputRef,
    setSelectedBone, setSelectedBones, setSelectedSlot, setSelectedSlots,
    setModelVersion, recordRecent, openExternalFromDisk, buildPlayer, pushHistory, refresh, flash, setNotice, setPromptAsk,
    postWorkspaceSave, noticeSaveFailure, refreshAiProjects, addSheetImage,
  });
  importImagesRef.current = (files) => { void importAssetFiles(files, 'stage'); };
  attachLibraryRef.current = openLibraryFolderDialog;

  const {
    renameSlotSelection, changeSlotBlend, changeSlotDisplay, changeSlotColor, beginSlotColor,
    beginColorPreview, cancelColorPreview, commitColorPreview, deleteSlotSelection, createSlotSelection,
    commitSlotDrag, commitSlotPose, createBoundingBoxSelection, redrawBoundingBox, bboxPickMode,
    onBBoxAddEdge, onBBoxDeletePoint, dropRegionOnStage, bindNames, effectiveOrder, orderMarkMap,
    orderPending, orderKeyed, orderKeyState, applyDrawOrder, moveDrawOrder, toggleOrderKey,
    reorderFromMenu, changeSlotOrder, applySlotPattern,
    values, slotPose, weightShares, keyAtFrame, ikEntry, ikChainLocked,
    channelKeyed, ikKeyed, ikView, docName, stageBackground,
  } = useSlotAndOrderActions({
    player, playerRef, editMode, editModeRef, position, modelVersion, keyMap, currentAnimation,
    selectedBone, selectedSlot, weightVertex, orderDraft, backgroundId,
    backgroundGridSize: settings.backgroundGridSize, deleteConfirmation: settings.deleteConfirmation,
    setOrderDraft, setSelectedBone, setSelectedBones, setSelectedSlot, setSelectedSlots,
    setHiddenBones, setHiddenSlots, setLockedSlots, setBboxMode, setTool, setFocusArea,
    setModelVersion, setVersion, requireArmatureMode, requireAnimationMode, runSlotEdit,
    addSheetImage, pushHistory, refresh, flash, setNotice, setConfirmAsk,
  });
  const {
    toggleStageFilterKey, selectSlot, selectBone, undo, redo, commitRename,
    createBoneSelection, deleteSceneSelection, selectAllBones, toggleBoneSelection, toggleSlotSelection,
    handleStageContextMenu, selectBonesInRect, selectInRect, toggleRowVisible, toggleRowLock,
    armatureVisible, armatureSelectable, commitTransform, beginStageDrag, commitDrag, commitGroupDrag,
    changeBoneLength, addIk, patchIk, beginIk, toggleIkKey, pickIkTarget, dropIk,
    selectRelative, invertBoneSelection, moveSelection, applyBonePattern,
    copyTransform, pasteTransform, renameSelection, storeGroup, recallGroup,
  } = useBoneAndIkActions({
    player, playerRef, editModeRef, stageFilterRef, autoKeyRef, multiFrameRef, keySelectionRef,
    tool, parentPick, selectedBone, selectedBones, selectedSlot, selectedSlots,
    hiddenBones, lockedBones, renameTarget, deleteConfirmation: settings.deleteConfirmation,
    history, setStageFilter, setSelectedTrack, setSelectedBone, setSelectedBones,
    setSelectedSlot, setSelectedSlots, setWeightVertex, setParentPick, setIkTargetPick,
    setRenameTarget, setStageMenu, setHiddenBones, setHiddenSlots, setLockedBones, setLockedSlots,
    setHistoryState, setModelVersion, requireArmatureMode, requireAnimationMode, runSlotEdit,
    applyBoneTransform, pushHistory, refresh, flash, setNotice, setConfirmAsk,
  });
  const frontPanel = useFrontPanel({
    player, playerRef, editModeRef, atlasUrl, textureData, hiddenSlots, replaceActiveAtlasUrl, pushHistory, onError: setNotice,
    setSelectedSlot, setSelectedSlots, setSelectedBone, setSelectedBones, setModelVersion, refresh, flash,
  });
  const stageMenuActions = useStageMenuActions({
    player, playerRef, activeDocId, atlasUrl, replaceActiveAtlasUrl, editMode,
    selectedBone, selectedSlot, selectedBones, selectedSlots, lockedBones, hiddenBones,
    setStageMenu, setSelectedBone, setSelectedBones, setSelectedSlot, setSelectedSlots,
    setPasteDialog, setSwapTarget, setSymbolPicker, setParentPick, setLockedBones, setLockedSlots,
    setHiddenSlots, setHiddenBones, setLibraryHighlight, setLibraryNode, setSceneHover,
    setModelVersion, setGuides, selectAllBones, openAssetDialog, requireArmatureMode, runSlotEdit,
    autoOutlineSelection, pushHistory, refresh, flash, setNotice,
  });
  const openImportData = useCallback(() => {
    if (assertWritable('openImportData')) setShowImportData(true);
  }, []);
  const selectAnimation = useCallback((name: string) => {
    const current = playerRef.current;
    if (!current) return;
    if (current.setupPose || editModeRef.current === 'armature') {
      current.setupPose = false;
      changeEditMode('animation');
    }
    current.setAnimation(name);
    refresh();
  }, [changeEditMode, refresh]);

  const menus: MenuDef[] = buildAppMenus({
    player: effectivePlayer, showWelcome, editMode, sheetEditing, hasAutosave,
    historyState, guidesCount: guides.length, selectedBone, selectedSlot,
    hasObjectClipboard: Boolean(stageMenuActions.clipboardMeta),
    clipboardKind: stageMenuActions.clipboardMeta?.kind ?? null,
    loop, animations, currentAnimation,
    stageFilter, showGuides, showLeft, showRight, showTimeline,
    openNewProject, openFileDialog, openFolderDialog,
    recents,
    onOpenRecent: (entry) => openRecentEntry(entry, openFileDialog),
    onClearRecents: clearRecentEntries,
    saveProject: () => saveProject(), saveProjectAs,
    closeProject: () => (activeDocId ? closeDocumentById(activeDocId) : closeProject()),
    openAssetDialog, openImportData,
    onShowNewSymbol: () => setShowNewSymbol(true), onShowExport: () => setShowExport(true),
    exportProject: () => { void exportProject(); }, restoreAutosave,
    onShowSettings: () => setShowSettings(true), undo, redo,
    onCopyObject: stageMenuActions.onCopySelection, onPasteObject: stageMenuActions.onPasteObject,
    onSelectivePasteObject: () => (selectedBone
      ? stageMenuActions.onSelectivePaste(selectedBone)
      : stageMenuActions.onSelectivePasteRoot()),
    onSelectAllObjects: stageMenuActions.onSelectAllBlank,
    clearGuides: () => { setGuides([]); flash('已清除所有辅助线'); },
    toggleKey, resetBone, togglePlay, seekStart: () => seek(0), jumpKey, setLoop,
    selectAnimation, toggleStageFilterKey, setShowGuides,
    fitView: () => setFitToken((value) => value + 1), resetZoom: () => setScale(1),
    setShowLeft, setShowRight, setShowTimeline,
    onShowAiPanel: () => setShowAiPanel(true),
    agentPluginEnabled,
    agentOpen: agentDock.open,
    onToggleAgent: () => agentDock.setOpen((prev) => !prev),
    onOpenAgentSettings: () => { agentDock.setOpen(true); agentDock.setSettingsTab('models'); agentDock.setSettingsOpen(true); },
    onHelpTopic: setHelpTopic,
    onShowPlugins: () => setShowPlugins(true),
  });

  const activeDocument = documents.find((doc) => doc.id === activeDocId);
  const agentEditorCtx = buildAgentEditorContext({
    showWelcome, docName, fallbackName: projectNameRef.current || '',
    collabKey: activeDocument?.collabKey,
    player, editMode, currentAnimation, position, selectedBone, selectedSlot, workspaceDir: desktopWs.workspaceDir,
  });
  agentCtxRef.current = agentEditorCtx;

  useAppHotkeys({
    playerRef, showWelcome, editMode, editModeRef, tool, focusArea, hotkeys,
    deleteConfirmation: settings.deleteConfirmation, parentPick, selectedBone, selectedSlot,
    selectedTrack, meshEditMode, meshEditSlot, meshEditVertexCount, selectedMeshVertices,
    keySelection, trackSelection, hasKeyClipboard,
    hasObjectClipboard: Boolean(stageMenuActions.clipboardMeta),
    keyAtFrame, changeEditMode,
    selectTool, setFitToken, setScale, setShowExport, setShowSettings, setShowGuides,
    toggleStageFilterKey, setSelectedMeshVertices, setTlTab, setParentPick, setSelectedBone,
    setSelectedSlot, setHelpTopic, setNotice, openFileDialog, saveProject,
    saveProjectAs, openNewProject, deleteAnyKeys, copyAnyKeys, cutAnyKeys, pasteAnyKeys,
    onCopyObject: stageMenuActions.onCopySelection, onPasteObject: stageMenuActions.onPasteObject,
    undo, redo, copyTransform, pasteTransform, selectAllKeys, selectAllBones, changeSlotOrder,
    storeGroup, recallGroup, renameSelection, closeMeshEditor, togglePlay, seek, stepFrames,
    jumpKey, toggleKey, addTween, selectRelative, moveSelection,
    deleteSelectedMeshVertices, deleteTrackKeyAt, deleteSlotSelection, pushHistory, refresh, flash, setConfirmAsk,
  });

  const toolDef = TOOLS.find((entry) => entry.id === tool) ?? TOOLS[0];
  const selectionName = selectedSlot ?? selectedBone;
  const selectionPose = selectedSlot ? slotPose : values;
  const selectionCount = selectedSlot ? selectedSlots.size : selectedBones.size;
  const saveStatus = readonlyMode ? '只读' : activeDocument?.dirty ? '未保存'
    : activeDocument?.workspaceName || activeDocument?.externalPath || activeDocument?.project || activeDocument?.sampleDir
      ? '已保存' : '尚未保存';
  const canCreateUnderBone = editMode === 'armature' && !sheetEditing && !!selectedBone;
  const sceneDeleteEnabled = !sheetEditing && (
    selectedBones.size > 0 || selectedSlots.size > 0
    || (!!selectedBone && editMode === 'armature') || !!selectedSlot
  );
  const libraryTools = (
    <>
      <HeadButton dataHook="library-newSymbol" icon="newSymbol" title="新建元件..." onClick={() => setShowNewSymbol(true)} />
      <HeadButton dataHook="library-refresh" icon="refresh" title="刷新所有资源" onClick={() => { void refreshLibrary(); }} />
      <HeadButton dataHook="library-delete" icon="trash" title="删除" onClick={deleteLibrarySelection} />
    </>
  );
  const rightTools = rightTab === 'library' ? libraryTools : (
    <>
      <HeadButton
        dataHook="scene-filter"
        icon={sceneFilter ? 'filterOpen' : 'filterClose'}
        title="智能过滤"
        pressed={sceneFilter}
        onClick={() => {
          const next = !sceneFilter;
          setSceneFilter(next);
          writeSceneTreeFilter(window.localStorage, next);
        }}
      />
      <div className="tab-menu-host">
        <HeadButton dataHook="scene-create" icon="plus" title="新建元素" active={createMenu} onClick={() => setCreateMenu((open) => !open)} />
        {createMenu && (
          <>
            <div className="stage-menu-backdrop" onClick={() => setCreateMenu(false)} />
            <div className="stage-menu tab-menu" data-create-menu="">
              <button data-create="bone" disabled={!canCreateUnderBone} onClick={() => { setCreateMenu(false); createBoneSelection(); }}>新建骨骼</button>
              <button data-create="slot" disabled={!canCreateUnderBone} onClick={() => { setCreateMenu(false); createSlotSelection(); }}>新建插槽</button>
              <button data-create="bbox" disabled={!canCreateUnderBone} onClick={() => { setCreateMenu(false); createBoundingBoxSelection(); }}>新建边界框</button>
            </div>
          </>
        )}
      </div>
      <HeadButton dataHook="scene-delete" icon="trash" title="删除" disabled={!sceneDeleteEnabled} onClick={deleteSceneSelection} />
    </>
  );

  const toggleSet = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, group: Set<string>, currentSet: Set<string>, name: string) => {
    const targets = group.has(name) && group.size > 1 ? [...group] : [name];
    const add = !currentSet.has(name);
    setter((prev) => {
      const next = new Set(prev);
      for (const item of targets) if (add) next.add(item); else next.delete(item);
      return next;
    });
  };

  const libraryTree = (
    <SymbolLibraryTree
      armatures={libraryArmatures}
      current={player?.skeleton.armature.name ?? ''}
      atlasName={atlasLabel}
      regions={atlasRegionNames}
      highlight={libraryHighlight}
      onSelect={selectLibraryArmature}
      onAddFrame={addSheetImage}
      onHighlight={setLibraryHighlight}
      atlasUrl={atlasUrl}
      regionRects={atlasRegionRects}
      usedRegions={usedRegions}
      selectedNode={libraryNode}
      onSelectNode={setLibraryNode}
    />
  );

  return (
    <div
      className="app"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        // 资源树拖切片（§109）走舞台自己的 onDrop，别在这里当成「打开文件」（空列表会把工程清空）
        if (!hasFileTransfer(event.dataTransfer)) return;
        event.preventDefault();
        const bridge = getDesktopBridge();
        const rawFiles = Array.from(event.dataTransfer?.files ?? []);
        if (bridge?.getPathForFile && rawFiles.length > 0 && !rawFiles.every((f) => isImageFile(f.name))) {
          const paths = rawFiles.map((f) => bridge.getPathForFile!(f)).filter(Boolean);
          if (paths.length > 0) {
            void openExternalFromDisk({ paths }).then((res) => { if (!res.ok) void onOpenFiles(rawFiles); });
            return;
          }
        }
        void collectDroppedFiles(event.dataTransfer).then((dropped) => { if (dropped.length > 0) void onOpenFiles(dropped); });
      }}
    >
      <input ref={fileInputRef} type="file" multiple accept={ACCEPT_OPEN_PROJECT} style={{ display: 'none' }}
        onChange={(event) => { void onOpenFiles(event.target.files); event.target.value = ''; }} />
      <input ref={folderInputRef} type="file" multiple {...FOLDER_INPUT_ATTRS} data-project-folder-input="" style={{ display: 'none' }}
        onChange={(event) => { void handleFolderInputFiles(event.target.files, onOpenFiles); event.target.value = ''; }} />
      <input ref={assetInputRef} type="file" multiple accept={ACCEPT_IMPORT_ASSET} data-asset-input="" style={{ display: 'none' }}
        onChange={(event) => { void importAssetFiles(event.target.files); event.target.value = ''; }} />
      <MenuBar
        title="BoneStudio"
        menus={readonlyMode ? readonlyMenus(menus, aiCollab.allowPreviewProjectIO) : menus}
        right={(
          <TitlebarActions
            showWelcome={showWelcome}
            player={player}
            mcpReady={desktopWs.mcpReady}
            activeAgentCount={Math.max(aiCollab.activeAgentCount, desktopWs.activeAgentCount)}
            agentPluginEnabled={agentPluginEnabled && showWelcome}
            agentOpen={agentDock.open}
            onToggleAgent={() => agentDock.setOpen((prev) => !prev)}
            availableUpdate={desktopWs.availableUpdate}
            onOpenUpdates={() => setHelpTopic('updates')}
            onOpenAiPanel={() => setShowAiPanel(true)}
            onSelectArmature={selectLibraryArmature}
            onSelectSkin={(skin) => {
              if (player?.setSkin(skin)) {
                setModelVersion((value) => value + 1);
                refresh();
                flash(`切换皮肤 → ${skin || '默认'}`);
              }
            }}
            onCloseWindow={() => requestCloseWindow(() => { void getDesktopBridge()?.forceClose(); })}
          />
        )}
      />

      <div className="workspace-shell">
      <div
        className={`workspace${showWelcome ? ' welcome' : ''}${sheetEditing && !showWelcome ? ' mode-sheet' : ''}${showLeft ? '' : ' no-left'}${showRight ? '' : ' no-right'}`}
        style={{
          '--left-w': `${leftWidth}px`,
          '--right-w': `${rightWidth}px`,
          '--left-top': `${leftTop}px`,
          '--right-top': `${rightTop}px`,
        } as CSSProperties}
      >
        {!sheetEditing && (
        <ToolRail
          tool={tool}
          editMode={editMode}
          onTool={selectTool}
          onFit={() => setFitToken((value) => value + 1)}
          locks={toolLocks}
        />
        )}

        {/* 左列：属性（官方左上）＋ 曲线编辑器 / 统计（官方左下） */}
        <div data-ro-block={readonlyMode ? '' : undefined} className={`dock left${editMode === 'armature' ? ' mode-armature' : ''}${sheetEditing ? ' mode-sheet' : ''}`}>
          <Panel
            title="属性"
            icon="layers"
            actions={sheetEditing || selectedTrack === 'events' || selectedSlot
              ? undefined
              : <HeadButton icon="reset" title="重置为绑定姿态" onClick={resetBone} />}
            bodyClassName="dock-body"
            className="h-0"
          >
            {sheetEditing ? (
              <SheetProperties
                name={player?.skeleton.armature.name ?? ''}
                frameRate={sheetFrames?.frameRate ?? 24}
                animations={player?.skeleton.animationNames() ?? []}
                current={player?.animation?.name ?? ''}
                onFrameRate={setSheetFrameRate}
                onAnimation={selectAnimation}
              />
            ) : selectedTrack === 'events' ? (
              <EventPanel
                frame={player?.position ?? 0}
                events={eventsAt(player, player?.position ?? 0)}
                defaultAnimation={player?.animation?.name ?? ''}
                onAdd={(kind, name) => runEventEdit((current) => addEventFrame(current, current.position, kind, name))}
                onRemove={(position) => runEventEdit((current) => removeEventFrame(current, current.position, position))}
                bones={player?.skeleton.bones.map((bone) => bone.name) ?? []}
                onPatch={(position, patch) => runEventEdit((current) => updateEventParams(current, current.position, position, patch))}
              />
            ) : selectedSlot ? (
              <>
              <SlotPanel
                player={player}
                slotName={selectedSlot}
                onRename={renameSlotSelection}
                onBlendMode={changeSlotBlend}
                onDisplayIndex={changeSlotDisplay}
                onColor={changeSlotColor}
                onBeginColor={beginSlotColor}
                onBeginColorPreview={beginColorPreview}
                onCommitColorPreview={commitColorPreview}
                onCancelColorPreview={cancelColorPreview}
                animationMode={editMode === 'animation'}
                frame={player?.position ?? 0}
                onToggleColorKey={toggleSlotColorKey}
                onToggleDisplayKey={toggleDisplayKey}
                displayKeyed={player && selectedSlot ? displayKeyAt(player, selectedSlot, player.position) : false}
                onDelete={deleteSlotSelection}
                onAddWeightBone={addWeightBone}
                onRemoveWeightBone={removeWeightBone}
                weightBonePick={weightBonePick}
                armatureMode={editMode === 'armature'}
                sheetMode={sheetEditing}
                onWeightBonePick={(active) => {
                  if (active && !requireArmatureMode('添加绑定骨骼')) return;
                  setWeightBonePick(active);
                  if (active) flash('在舞台上点一根骨骼，把它加入权重列表');
                }}
                   onSwapImage={(index) => {
                     if (!requireArmatureMode('替换图片')) return;
                     if (selectedSlot) setSwapTarget({ slot: selectedSlot, index });
                   }}
                   onAutoWeight={autoWeightSelection}
                   onWeldJoints={weldAllJoints}
                   onMeshEdit={toggleMeshEditor}
                   onMeshToggle={setMeshEnabled}
                   onMeshReset={resetMeshSelection}
                   meshEditing={meshEditMode && meshEditSlot === selectedSlot}
                   onBBoxRedraw={redrawBoundingBox}
                   onBBoxMode={bboxPickMode}
                weightVertex={weightVertex}
                weightShares={weightShares}
                activeBone={selectedBone}
                weightMode={tool === 'weight'}
                onBeginWeight={pushHistory}
                onWeightShare={setWeightShare}
                ffdKeyed={ffdKeyed}
                onToggleFfdKey={toggleFfdKey}
              />
              {player?.skeleton.armature.spineSource && (
                <SpineFeaturePanel
                  player={player}
                  animationMode={editMode === 'animation'}
                  frame={player.position}
                  selectedSlot={selectedSlot}
                  selectedTrack={selectedTrack}
                  onBeforeMutate={pushHistory}
                  onMutate={(label) => {
                    setModelVersion((v) => v + 1);
                    refresh();
                    flash(label);
                  }}
                />
              )}
              </>
            ) : (
            <>
            {selectedBone && boneTween?.exact && !player?.nativeSpine && (
              <BoneFramePanel
                bone={selectedBone}
                tween={boneTween.tween}
                rotate={boneTween.rotate}
                onTween={(mode) => addTween(mode === 'none')}
                onRotate={(value) => runKeyEdit((current) => (setTweenRotate(current, selectedBone, current.position, value) ? 1 : 0))}
              />
            )}
            <PropertiesPanel
              player={player}
              boneName={selectedBone}
              values={values}
              keyAtFrame={keyAtFrame}
              keyed={channelKeyed}
              onChange={(key, value) => commitTransform({ [key]: value })}
              onToggleKey={toggleKey}
              onReset={resetBone}
              ik={ikView}
              onAddIk={addIk}
              onRemoveIk={dropIk}
              onIkPatch={patchIk}
              onBeginIk={beginIk}
              animationMode={editMode === 'animation'}
              ikKeyed={ikKeyed}
              onToggleIkKey={toggleIkKey}
              ikTargetPick={ikTargetPick}
              onIkTargetPick={setIkTargetPick}
              armatureMode={editMode === 'armature'}
              onLocateBone={locateBone}
              boneLength={player && selectedBone
                ? player.skeleton.bones[player.skeleton.boneIndexByName.get(selectedBone) ?? -1]?.length
                : undefined}
              onBoneLength={changeBoneLength}
              locked={!!player?.playing || player?.skeleton.armature.spineSource?.format === 'skel'}
              transformLocked={ikChainLocked}
              transformSpace={transformSpace}
              onTransformSpace={setTransformSpace}
            />
            {player?.skeleton.armature.spineSource && (
              <SpineFeaturePanel
                player={player}
                animationMode={editMode === 'animation'}
                frame={player.position}
                selectedSlot={null}
                selectedTrack={selectedTrack}
                onBeforeMutate={pushHistory}
                onMutate={(label) => {
                  setModelVersion((v) => v + 1);
                  refresh();
                  flash(label);
                }}
              />
            )}
            </>
            )}
          </Panel>
          {editMode === 'animation' && !sheetEditing && (
            <CurveDock
              active={leftBottomTab} onTab={setLeftBottomTab}
              expanded={curveExpanded} onExpanded={setCurveExpanded}
              split={leftTop} onSplit={setLeftTop}
              target={curveTarget} state={curveState} onPreset={applyCurvePreset} onEdit={editCurve}
              onCopy={copyCurrentCurve} onPaste={pasteCopiedCurve} hasClipboard={curveClipboard !== null}
              onHelp={() => setNotice('选中关键帧后可编辑它之后的动画曲线。')}
              info={<InfoPanel player={player} currentAnimation={currentAnimation}
                atlasRegions={player?.atlas?.regions.length ?? 0} decode={decodeStats} />}
            />
          )}
        </div>

        <Sash
          className="sash-left"
          axis="x"
          value={leftWidth}
          min={200}
          max={640}
          onChange={setLeftWidth}
          title="拖动调整左栏宽度"
        />

        <Viewer
          documentControls={!showWelcome && (
            <DocumentControls mode={editMode} allowArmatureMode={!sheetEditing} onChangeMode={changeEditMode}
              propertiesOpen={showLeft} onToggleProperties={() => setShowLeft((value) => !value)}
              canUndo={!readonlyMode && historyState.canUndo} canRedo={!readonlyMode && historyState.canRedo}
              onUndo={undo} onRedo={redo} saveStatus={saveStatus} />
          )}
          selectionStatus={
            <StageSelectionStatus tool={parentPick ? '设置父级' : toolDef.name}
              hint={parentPick ? '点击新父级骨骼，按 Esc 取消' : toolDef.hint}
              name={selectionName} count={selectionCount} pose={selectionPose} />
          }
          meshEditorBar={meshEditMode && meshEditSlot ? (
            <MeshEditorBar
              slot={meshEditSlot}
              vertexCount={meshEditStats.vertices}
              triangleCount={meshEditStats.triangles}
              selectedCount={selectedMeshVertices.size}
              tool={tool} onTool={selectTool} spine={player?.nativeSpine}
              deform={ffdMode}
              onDeform={(next) => {
                setFfdMode(next);
                if (next && STRUCTURE_MESH_TOOLS.includes(tool)) setTool('mesh');
              }}
              uvLinked={meshUvLinked}
              onUvLinked={setMeshUvLinked}
              interiorPoints={meshInteriorPoints}
              onInteriorPoints={setMeshInteriorPoints}
              density={meshDensity}
              onDensity={setMeshDensity}
              onAutoOutline={() => { void autoOutlineSelection(meshDensity, { slot: meshEditSlot }); }}
              onDeleteSelected={deleteSelectedMeshVertices}
              onReset={resetMeshSelection}
              onClose={closeMeshEditor}
            />
          ) : null}
          player={player}
          atlasUrl={atlasUrl}
          pma={Boolean(textureData?.pma)}
          showBones={stageShowBones}
          anatomyMode={editMode !== 'animation'}
          stageFilter={stageFilter}
          onStageFilterToggle={toggleStageFilterKey}
          sheetMode={sheetEditing}
          transformBar={sheetEditing ? (
            <SheetFrameBar
              values={sheetFrameValues}
              placeMode={sheetPlace}
              onPlaceMode={setSheetPlace}
              onPosition={(x, y) => patchSheetFrame({ x, y })}
              onPivot={setSheetPivotUi}
              onFlip={flipSheetFrame}
              onApplyAll={applySheetFrameToAll}
            />
          ) : (selectedBone || slotPose) && !readonlyMode ? (
            <TransformBar
              label={selectedBone ?? (slotPose ? selectedSlot : null)}
              values={selectedBone ? values : slotPose}
              length={player && selectedBone
                ? player.skeleton.bones[player.skeleton.boneIndexByName.get(selectedBone) ?? -1]?.length
                : undefined}
              keyAtFrame={keyAtFrame}
              keyed={channelKeyed}
              animationMode={editMode === 'animation'}
              tool={tool}
              onTool={selectTool}
              onChange={(patch) => { if (selectedBone) commitTransform(patch); else commitSlotPose(patch); }}
              onLength={changeBoneLength}
              onKey={toggleKey}
              playbackLock={!!player?.playing || player?.skeleton.armature.spineSource?.format === 'skel'}
              transformLocked={!!ikChainLocked}
            />
          ) : null}
          onion={onion}
          onionPrev={onionPrev}
          onionNext={onionNext}
          onionBefore={onionBefore}
          onionAfter={onionAfter}
          showFrameBorder={showFrameBorder}
          background={stageBackground}
          settings={settings}
          guides={guides}
          onGuidesChange={setGuides}
          showGuides={showGuides}
          transformSpace={transformSpace}
          onCloseDocument={closeAllDocuments}
          welcome={showWelcome}
          documents={documents.map(({ id, name, dirty, collabKey }) => ({
            id,
            name,
            dirty,
            aiLockedBy: aiCollab.lockMap[collabKey]?.displayName ?? null,
            aiTool: aiCollab.lockMap[collabKey]?.lastTool ?? null,
          }))}
          activeDocId={activeDocId}
          onActivateDoc={(id) => {
            setError(null);
            if (id === '__welcome') { setWelcomeActive(true); return; }
            activateDocument(id);
          }}
          onCloseDoc={closeDocumentById}
          onCloseOtherDocs={closeOtherDocuments}
          onCloseAllDocs={closeAllDocuments}
          onRevealDoc={revealDocumentFolder}
          readonlyMode={readonlyMode}
          collabBanner={aiCollab.activeLock ? (
            <AiCollabBar
              lock={aiCollab.activeLock}
              connected={aiCollab.connected}
              syncCount={aiCollab.syncCounts[aiCollab.activeLock.collabKey] ?? 0}
              follow={aiCollab.followAgent}
              onFollowChange={aiCollab.toggleFollowAgent}
              onTakeover={() => { void aiCollab.takeoverActiveTab(); }}
            />
          ) : null}
          backgroundId={backgroundId}
          backgrounds={STAGE_BACKGROUNDS.map((entry) => ({ id: entry.id, name: entry.name }))}
          onBackground={setBackgroundId}
          hiddenSlots={stageHiddenSlots}
          lockedBones={lockedBones}
          hiddenBones={hiddenBones}
          lockedSlots={lockedSlots}
          selectedSlots={selectedSlots}
          selectedBone={selectedBone}
          onSelectBone={selectBone}
          onSelectSlot={selectSlot}
          scale={scale}
          onScaleChange={setScale}
          fitToken={fitToken}
          tool={tool}
          onBeginEdit={beginStageDrag}
          onEditBone={commitDrag}
          onEditSlot={commitSlotDrag}
          stageOverlay={eventToasts.length > 0 ? (
            <div className="event-toasts" data-event-toasts="" role="status" aria-live="polite">
              {eventToasts.map((t) => <div key={t.id} className="event-toast" data-event-toast={t.text}>{t.text}</div>)}
            </div>
          ) : null}
          onPaintWeight={paintWeight}
          weightVertex={weightVertex}
          onClearWeightVertex={clearWeightVertex}
          onMeshVertexMove={dragMeshVertex}
          onMeshVertexRemove={dropMeshVertex}
          onMeshEdgeAdd={addMeshVertexAt}
          onMeshVertexInsertInside={addMeshVertexInside}
          onMeshLineToggle={toggleMeshLine}
          onOutlineComplete={completeOutline}
          meshEditSlot={meshEditMode ? meshEditSlot : null}
          selectedMeshVertices={selectedMeshVertices}
          onSelectMeshVertices={setSelectedMeshVertices}
          selectedSlot={selectedSlot}
          bboxMode={bboxMode}
          weightBonePick={weightBonePick}
          onAddWeightBone={addWeightBone}
          ikTargetPick={ikTargetPick}
          onPickIkTarget={pickIkTarget}
          onBBoxAddEdge={onBBoxAddEdge}
          onBBoxDeletePoint={onBBoxDeletePoint}
          selectedBones={selectedBones}
          onToggleBone={toggleBoneSelection}
          onToggleSlot={toggleSlotSelection}
          onSelectBonesRect={selectBonesInRect}
          onSelectRect={selectInRect}
          onEditGroup={commitGroupDrag}
          onStageContextMenu={handleStageContextMenu}
          onRegionDrop={dropRegionOnStage}
          onImageFileDrop={(files, world) => { void dropImageFilesOnStage(files, world); }}
          sheetDrag={sheetEditing && sheetPlace === 'absolute'}
          sheetSlot={sheetFrames?.slot ?? null}
          onSheetDrag={dragSheetBy}
          ffdMode={ffdMode}
          onFfdModeChange={setFfdMode}
          onFfdVertexMove={moveFfdVertex}
          version={version}
          onCreateBone={(from, to) => {
            if (!assertWritable('createBone')) return;
            if (!requireArmatureMode('创建骨骼')) return;
            if (!player) return;
            pushHistory();
            const created = addBoneBetween(player, from, to, selectedBone);
            if (created) {
              player.rebuildSkeleton();
              setSelectedBone(created);
              setSelectedSlot(null);
              flash(`创建骨骼 ${created}${selectedBone ? `（父级 ${selectedBone}）` : ''}`);
            } else {
              setNotice('创建骨骼失败：拖动距离太短');
            }
            refresh();
          }}
          onFocusArea={setFocusArea}
          externalHover={sceneHover}
          docName={docName}
          animationName={currentAnimation}
          armatureName={player?.skeleton.armature.name ?? ''}
          error={error}
          onDismissError={() => setError(null)}
          onFit={() => setFitToken((value) => value + 1)}
          onOpenFiles={openFileDialog}
          onOpenFolder={openFolderDialog}
          onImportData={openImportData}
          samples={samples}
          recents={recents}
          onNewProject={openNewProject}
          aiProjects={(aiProjects ?? [])
            .filter((entry) => entry.source !== 'ui')
            .map((entry) => ({ name: entry.name, thumb: aiState[entry.name]?.thumb ?? `/api/thumb/${encodeURIComponent(entry.name)}.png`, lockedBy: aiState[entry.name]?.lockedBy?.displayName ?? null }))}
          onOpenAiProject={(name) => { void openAiProject(name); }}
          onNewFromAiProject={newFromAiProject}
          onDeleteAiProject={deleteAiProject}
          isDesktop={desktopWs.isDesktop}
          workspaceDir={desktopWs.workspaceDir}
          workspaceProjects={desktopWs.workspaceProjects}
          activeAgentCount={Math.max(aiCollab.activeAgentCount, desktopWs.activeAgentCount)}
          mcpReady={desktopWs.mcpReady}
          onSwitchWorkspace={() => { void desktopWs.switchWorkspaceDir(); }}
          onOpenWorkspaceFolder={() => { void desktopWs.openWorkspaceFolder(); }}
          onOpenAiPanel={() => setShowAiPanel(true)}
          onRevealProject={(name) => { void desktopWs.revealWorkspaceProject(name); }}
          onRenameProject={desktopWs.promptRenameProject}
          onLoadSample={(sample?: WelcomeSample) => {
            const target = sample ? samples.find((item) => item.name === sample.name) : samples[0];
            if (target) void loadSample(target);
          }}
          onLoadRecent={(entry) => openRecentEntry(entry, openFileDialog)}
          onRemoveRecent={removeRecentEntry}
          onClearRecents={clearRecentEntries}
          onRevealRecentPath={(absPath) => {
            const bridge = getDesktopBridge();
            if (bridge) void bridge.revealPath(absPath);
            else void fetch('/api/reveal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ absPath }) });
          }}
          covers={covers}
          onPreviewAnimation={previewAnimation}
          sampleName={samples[0]?.name}
        />

        <Sash
          className="sash-right"
          axis="x"
          invert
          value={rightWidth}
          min={200}
          max={640}
          onChange={setRightWidth}
          title="拖动调整右栏宽度"
        />

        {/* 右列：场景树 / 层级（官方两套 LayoutTemplate 都常驻右上）＋ 资源（仅装配）/ 动画（仅动画） */}
        <div className={`dock right${sheetEditing ? ' mode-sheet' : ''}`}>
          {sheetEditing ? (
            <Panel title="资源" icon="image" bodyClassName="dock-body" className="h-0" actions={libraryTools}>
              {libraryTree}
            </Panel>
          ) : (
          <div className="dock" data-ro-block={readonlyMode ? '' : undefined}>
            <Tabs
              tabs={[{ id: 'scene', name: '场景树' }, { id: 'drawOrder', name: '层级' }]}
              active={rightTab}
              onChange={(id) => {
                // 切页会把整棵树换掉（行卸载不触发 mouseleave），先清掉外部悬停
                setSceneHover(null);
                setRightTab(id === 'drawOrder' ? 'drawOrder' : 'scene');
              }}
              tools={rightTab === 'drawOrder' ? undefined : rightTools}
            />
            <div className="dock-body">
              {rightTab === 'drawOrder' ? (
                <DrawOrderPanel
                  player={player}
                  order={effectiveOrder}
                  marks={orderMarkMap}
                  selectedSlot={selectedSlot}
                  selectedSlots={selectedSlots}
                  onSelectSlot={selectSlot}
                  onToggleSlotSelection={(name) => {
                    // React 的 updater 必须是纯的：先按当前集合算好，再分别 set
                    const next = new Set(selectedSlots);
                    if (next.has(name)) next.delete(name); else next.add(name);
                    setSelectedSlots(next);
                    setSelectedSlot(next.has(name) ? name : (next.size > 0 ? [...next][0] : null));
                  }}
                  onHoverSlot={hoverSceneSlot}
                  onMove={moveDrawOrder}
                  animationMode={editMode === 'animation'}
                  keyStatus={orderKeyState}
                  onToggleKey={toggleOrderKey}
                  atlasUrl={atlasUrl}
                  regionRects={atlasRegionRects}
                />
              ) : (
                <ProjectBrowser
                  player={player}
                  query={query}
                  onQuery={(value) => {
                    // 搜索会过滤掉行，鼠标停在行上时不会触发 mouseleave —— 先收口，免得舞台残留高亮
                    setSceneHover(null);
                    setQuery(value);
                  }}
                  onHoverBone={hoverSceneBone}
                  onHoverSlot={hoverSceneSlot}
                  selectedBone={selectedBone}
                  onSelectBone={selectBone}
                  onToggleBoneSelection={toggleBoneSelection}
                  revealBone={reveal?.name ?? null}
                  revealToken={reveal?.token ?? 0}
                  selectedBones={selectedBones}
                  rows={rows}
                  selectedSlot={selectedSlot}
                  onSelectSlot={selectSlot}
                  selectedSlots={selectedSlots}
                  onToggleSlotSelection={(name) => {
                    // React 的 updater 必须是纯的：先按当前集合算好，再分别 set
                    const next = new Set(selectedSlots);
                    if (next.has(name)) next.delete(name); else next.add(name);
                    setSelectedSlots(next);
                    setSelectedSlot(next.has(name) ? name : (next.size > 0 ? [...next][0] : null));
                  }}
                  hiddenSlots={hiddenSlots}
                  onToggleSlot={(name) => toggleSet(setHiddenSlots, selectedSlots, hiddenSlots, name)}
                  hiddenBones={hiddenBones}
                  onToggleBoneVisible={(name) => toggleSet(setHiddenBones, selectedBones, hiddenBones, name)}
                  lockedBones={lockedBones}
                  lockedSlots={lockedSlots}
                  onToggleLockBone={(name) => toggleSet(setLockedBones, selectedBones, lockedBones, name)}
                  onToggleLockSlot={(name) => toggleSet(setLockedSlots, selectedSlots, lockedSlots, name)}
                  onRenameBone={(name) => setRenameTarget({ kind: 'bone', name })}
                  onRenameSlot={(name) => setRenameTarget({ kind: 'slot', name })}
                  onArmatureVisible={armatureVisible}
                  onArmatureSelectable={armatureSelectable}
                  smartFilter={sceneFilter}
                  onToggleSmartFilter={() => {
                    const next = !sceneFilter;
                    setSceneFilter(next);
                    writeSceneTreeFilter(window.localStorage, next);
                  }}
                />
              )}
            </div>
          </div>
          )}
          {!sheetEditing && (
          <Sash
            axis="y"
            value={rightTop}
            min={96}
            max={860}
            onChange={setRightTop}
            title="拖动调整「场景树 / 层级」与下方面板的高度"
          />
          )}
          {/*
            右下停靠区（官方 `LayoutTemplate` 的差异所在）：资源库只出现在**骨架装配**布局，
            动画制作布局换成动画面板 —— 也就是动画制作模式下资源窗口收起（见 §117）。
          */}
          {editMode === 'armature' && !sheetEditing && (
          <Panel title="资源" icon="image" bodyClassName="dock-body" className="h-0" actions={libraryTools}>
            <div className="library-bar">
              <button className="chip" data-library-import="" title="把 PNG 并进当前图集" onClick={() => openAssetDialog('library')}>导入到库</button>
            </div>
            {libraryTree}
          </Panel>
          )}
          {editMode === 'animation' && !sheetEditing && (
          <Panel title="动画" icon="play" bodyClassName="dock-body" className="h-0">
            <AnimationPanel
              key={activeDocId}
              names={animations}
              animations={player?.skeleton.armature.animation}
              frameRate={player?.frameRate ?? 24}
              current={currentAnimation}
              onSelect={selectAnimation}
              onAdd={createAnimation}
              onClone={duplicateAnimation}
              onRename={renameAnimationEntry}
              renameDisabledReason={readonlyMode ? '只读观看模式' : player?.skeleton.armature.spineSource?.format === 'skel'
                ? '请导入 Spine JSON 以重命名动画' : undefined}
              onDelete={dropAnimation}
              onReorder={reorderAnimations}
            />
          </Panel>
          )}
        </div>
      </div>
      {agentPluginEnabled && agentDock.open && (
        <AgentDockSlot dock={agentDock} editorContext={agentEditorCtx} player={player} showWelcome={showWelcome} modelVersion={modelVersion} />
      )}
      {agentPluginEnabled && !showWelcome && (
        <AgentRail open={agentDock.open} onToggle={() => agentDock.setOpen((value) => !value)} />
      )}
      </div>

      {!showWelcome && showTimeline && editMode === 'animation' && (
        <TimelineDock
          player={player}
          height={tlHeight}
          onHeight={setTlHeight}
          sheetTools={sheetFrames ? (
            <SheetToolbar
              total={sheetFrames.frames.length}
              current={sheetIndex()}
              playing={player?.playing ?? false}
              frameRate={sheetFrames.frameRate}
              playTimes={sheetFrames.animation?.playTimes && sheetFrames.animation.playTimes > 0 ? sheetFrames.animation.playTimes : 1}
              loop={isLooping(sheetFrames.animation)}
              showBorder={showFrameBorder}
              onionPrev={onionPrev}
              onionNext={onionNext}
              onSeek={seek}
              onStep={stepFrames}
              onTogglePlay={togglePlay}
              onSort={sortSheetFrames}
              onRemove={removeSheetFrame}
              onOnionPrev={setOnionPrev}
              onOnionNext={setOnionNext}
              onFrameRate={setSheetFrameRate}
              onPlayTimes={setSheetPlayTimes}
              onLoop={setSheetLoop}
              onShowBorder={setShowFrameBorder}
            />
          ) : undefined}
          sheetPanel={sheetFrames ? (
            <SheetPanel
              player={player}
              sheet={sheetFrames}
              frame={Math.round(position)}
              atlasUrl={atlasUrl}
              onSeek={seek}
              onRemove={removeSheetFrame}
            />
          ) : undefined}
          rows={timelineRows}
          filterOn={timelineFilter}
          onFilter={setTimelineFilter}
          filterLock={filterLockTools}
          headerTools={{
            autoKey,
            onAutoKey: (value) => { setAutoKey(value); flash(value ? '自动关键帧：开（属性变化时在播放头处落键）' : '自动关键帧：关'); },
            multiFrame,
            onMultiFrame: (value) => { setMultiFrame(value); flash(value ? '编辑多帧：开（改一个选中的关键帧，其余选中的一起加同样的增量）' : '编辑多帧：关'); },
            onPrune: pruneKeys,
            onCurveEditor: () => { setShowLeft(true); setLeftBottomTab('curve'); setCurveExpanded(true); },
            onionBefore,
            onionAfter,
            onOnionRange: (before, after) => { setOnionBefore(before); setOnionAfter(after); },
          }}
          hiddenBones={hiddenBones}
          lockedBones={lockedBones}
          onArmatureVisible={armatureVisible}
          onArmatureSelectable={armatureSelectable}
          onToggleRowVisible={toggleRowVisible}
          onToggleRowLock={toggleRowLock}
          allKeyFrames={animationKeyFrames}
          extraTracks={extraTrackRows}
          selectedTrack={selectedTrack}
          onSelectTrack={selectTrackRow}
          onTrackKeyClick={trackKeyClick}
          trackSelection={trackSelection}
          onTrackSelection={trackSelect}
          boneTween={boneTween}
          onTween={(remove) => addTween(remove)}
          onSpanTween={spanTween}
          onSelectAllKeys={() => {
            selectAllKeys();
            setTrackSelection(allTrackRefs(extraTrackRows));
          }}
          onIsolate={(name, kind) => applyBonePattern(name, 'others', kind)}
          onToggleTrackKey={toggleTrackKey}
          onSelectColumn={selectColumnKeys}
          onShiftFrames={shiftFrames}
          selectedBone={selectedBone}
          onSelectBone={selectBone}
          onSeek={seek}
          loop={loop}
          onLoop={setLoop}
          onion={onion}
          onOnion={setOnion}
          onTogglePlay={togglePlay}
          onToggleKey={toggleKey}
          tab={tlTab}
          onTab={setTlTab}
          onFocusArea={setFocusArea}
          keySelection={keySelection}
          onKeySelection={setKeySelection}
          onKeysMove={moveSelectedKeys}
          onKeysScale={scaleSelectedKeys}
          onDeleteKeys={() => { deleteAnyKeys(); }}
          onCopyKeys={copyAnyKeys}
          onDistributeKeys={() => { distributeSelectedKeys(); }}
          onCutKeys={cutAnyKeys}
          onPasteKeys={pasteAnyKeys}
          hasClipboard={hasKeyClipboard}
          speed={speed}
          onSpeed={setSpeed}
        />
      )}

      <AppContextMenus
        stageMenu={stageMenu} stageMenuRef={stageMenuRef} stageMenuStyle={stageMenuStyle}
        editMode={editMode} sheetEditing={sheetEditing} lockedBones={lockedBones} hiddenBones={hiddenBones}
        hasObjectClipboard={Boolean(stageMenuActions.clipboardMeta)}
        clipboardKind={stageMenuActions.clipboardMeta?.kind ?? null}
        clipboardSummary={stageMenuActions.clipboardMeta?.summary ?? null}
        guidesCount={guides.length} onClose={() => setStageMenu(null)}
        onInsertBone={stageMenuActions.onInsertBone} onInsertSlot={stageMenuActions.onInsertSlot} onInsertBBox={stageMenuActions.onInsertBBox}
        onDuplicateBone={stageMenuActions.onDuplicateBone} onCopyBone={stageMenuActions.onCopyBone} onPasteBone={stageMenuActions.onPasteBone}
        onSelectivePaste={stageMenuActions.onSelectivePaste} onSelectivePasteRoot={stageMenuActions.onSelectivePasteRoot}
        onSetParent={stageMenuActions.onSetParent} onCopyTransform={copyTransform} onPasteTransform={pasteTransform}
        onRenameSelection={renameSelection} onDeleteBone={stageMenuActions.onDeleteBone}
        onToggleLockBone={stageMenuActions.onToggleLockBone} onToggleHideBone={stageMenuActions.onToggleHideBone}
        onApplyBonePattern={applyBonePattern} onShowAll={stageMenuActions.onShowAll}
        onSelectRelative={selectRelative} onSelectChildSlots={stageMenuActions.onSelectChildSlots} onInvertBoneSelection={invertBoneSelection}
        onDeleteSlot={stageMenuActions.onDeleteSlot} onReorderSlot={reorderFromMenu}
        onCopySlotProperty={stageMenuActions.onCopySlotProperty} onPasteSlotProperty={stageMenuActions.onPasteSlotProperty}
        onCopySlot={stageMenuActions.onCopySlot} onPasteSlot={stageMenuActions.onPasteSlot} onPasteObject={stageMenuActions.onPasteObject}
        onSelectAllBlank={stageMenuActions.onSelectAllBlank} onImportImagesBlank={stageMenuActions.onImportImagesBlank} onClearGuidesBlank={stageMenuActions.onClearGuidesBlank}
        onSwapImage={stageMenuActions.onSwapImage} onApplySlotPattern={applySlotPattern} onShowInLibrary={stageMenuActions.onShowInLibrary} onExtractFrontPanel={frontPanel.open}
        onConvertToMesh={stageMenuActions.onConvertToMesh} onConvertToImage={stageMenuActions.onConvertToImage} onConvertToSymbol={stageMenuActions.onConvertToSymbol}
        onCopyDisplay={stageMenuActions.onCopyDisplay} onPasteDisplay={stageMenuActions.onPasteDisplay}
        onSwitchDisplay={stageMenuActions.onSwitchDisplay} onDeleteDisplay={stageMenuActions.onDeleteDisplay}
        onSelectAllSlots={stageMenuActions.onSelectAllSlots} onInvertSlotSelection={stageMenuActions.onInvertSlotSelection}
        agentPluginEnabled={agentPluginEnabled}
        onAddSlotToAiChat={agentPluginEnabled ? (slot) => agentDock.addSlotsToChat(selectedSlots.has(slot) && selectedSlots.size > 1 ? [...selectedSlots] : [slot]) : undefined}
      />
      <FrontPanelDialog actions={frontPanel} />
      <AppDialogs
        player={player} atlasUrl={atlasUrl}
        hasTexture={Boolean(atlasUrl && textureData && player?.atlas)}
        hasActiveProject={!showWelcome && Boolean(player)}
        projectNameFallback={projectNameRef.current || ''}
        symbolPicker={symbolPicker} onCloseSymbolPicker={() => setSymbolPicker(null)} onConvertSymbol={stageMenuActions.onConvertSymbol}
        pasteDialog={pasteDialog} onChangePasteDialog={setPasteDialog} onConfirmPasteDialog={stageMenuActions.onConfirmPasteDialog}
        swapTarget={swapTarget} onPickSwapImage={stageMenuActions.onPickSwapImage} onCloseSwapTarget={() => setSwapTarget(null)}
        showNewSymbol={showNewSymbol} onCreateSymbol={createSymbol} onCloseNewSymbol={() => setShowNewSymbol(false)}
        renameTarget={renameTarget} onCommitRename={commitRename} onCloseRename={() => setRenameTarget(null)}
        confirmAsk={confirmAsk} onCloseConfirm={() => setConfirmAsk(null)}
        promptAsk={promptAsk} onClosePrompt={() => setPromptAsk(null)}
        showNewProject={showNewProject} onCreateProject={createProject} onCloseNewProject={() => setShowNewProject(false)}
        showImportData={showImportData} onImportData={importDataCommit} onCloseImportData={() => setShowImportData(false)}
        showPlugins={showPlugins} plugins={plugins}
        onInstallPluginFile={(file) => { void installPluginFile(file); }} onInstallPluginFromUrl={installPluginFromUrl}
        onTogglePlugin={togglePlugin} onRemovePlugin={dropPlugin}
        onRunPlugin={(plugin) => { void runPlugin(plugin); }}
        onOpenPluginPanel={(plugin) => { if (plugin.id === BUILTIN_AI_AGENT_PLUGIN_ID) agentDock.setOpen(true); }}
        onClosePlugins={() => setShowPlugins(false)}
        helpTopic={helpTopic} onHelpTopic={setHelpTopic}
        availableUpdate={desktopWs.availableUpdate}
        showAiPanel={showAiPanel} onCloseAiPanel={() => setShowAiPanel(false)}
        openCollabKeys={aiCollab.openCollabKeys}
        onOpenAiProject={openCollabProject}
        showExport={showExport} onExport={runExport} onCloseExport={() => setShowExport(false)}
        showSettings={showSettings} settings={settings}
        onChangeSettings={(patch) => setSettings((current) => ({ ...current, ...patch }))}
        onResetSettings={() => setSettings({ ...DEFAULT_SETTINGS })}
        locale={locale}
        onLocaleChange={(next) => { setLocaleState(next); setLocale(next); flash(next === 'en_US' ? 'Language: English' : '界面语言：简体中文'); }}
        hotkeys={hotkeys}
        onHotkeyChange={(id, keys) => {
          const conflict = findConflict(id, keys, hotkeys);
          setHotkeys((current) => ({ ...current, [id]: keys }));
          if (conflict) setNotice(`快捷键冲突：「${keys}」已经用在「${labelOf(conflict)}」上`);
          else flash(`快捷键：${labelOf(id)} → ${keys}`);
        }}
        onHotkeyReset={(id) => setHotkeys((current) => { const next = { ...current }; delete next[id]; return next; })}
        onHotkeyResetAll={() => { setHotkeys({}); flash('已恢复默认快捷键设置'); }}
        onCloseSettings={() => setShowSettings(false)}
        toast={toast} notice={notice} noticeAction={noticeAction}
        onCloseNotice={() => { setNotice(null); setNoticeAction(null); }}
      />
    </div>
  );
}


