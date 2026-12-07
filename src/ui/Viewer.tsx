import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';
import { StageView, type StageStats } from './StageView';
import { StageStatsMetrics } from './app/StageHudViews';
import type { Player } from '../core/player';
import type { ToolId } from './chrome';
import type { BoneTransformValues } from '../core/editing';
import type { GroupTransformPatch } from '../core/multiTransform';
import { WelcomeScreen, type WelcomeAiProject, type WelcomeSample } from './WelcomeScreen';
import type { WorkspaceProjectItem } from './app/useDesktopWorkspace';
import type { RecentEntry } from '../core/project/settings';
import type { StageFilter } from '../core/stageFilter';
import { StageFilterBar } from './StageFilterBar';

function handleTabButtonKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
  // 保留原生按钮的键盘激活，避免编辑器把按键当成播放快捷键。
  if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
}

export interface ViewerProps {
  player: Player | null;
  atlasUrl: string | null;
  /** 图集像素已预乘 alpha（Spine `pma: true`）：纹理上传时不再预乘一次 */
  pma?: boolean;
  showBones: boolean;
  /** 骨架装配模式：骨片更醒目，图片不透明 */
  anatomyMode?: boolean;
  /** 骨骼级「隐藏」（官方 MenuItem-hide） */
  hiddenBones?: Set<string>;
  /** 插槽锁定（官方 MenuItem-lockOthersLayer） */
  lockedSlots?: Set<string>;
  /** 插槽多选集合 */
  selectedSlots?: Set<string>;
  /** 洋葱皮（官方 Timeline.onion.tooltip）：透传给舞台 */
  onion?: boolean;
  /** 前一帧洋葱皮（官方 `Sheet.onion.prev`） */
  onionPrev?: boolean;
  /** 后一帧洋葱皮（官方 `Sheet.onion.next`） */
  onionNext?: boolean;
  /** 洋葱皮范围：前 / 后各几帧（默认 1） */
  onionBefore?: number;
  onionAfter?: number;
  /**
   * 显示边框（官方 `Sheet.showframe` → `_948/_951.as` 第 159-168 行）：舞台上给每个显示
   * 对象描一圈边框 —— 不是序列帧列表缩略图上的线。
   */
  showFrameBorder?: boolean;
  background: string;
  backgroundId: string;
  backgrounds: Array<{ id: string; name: string }>;
  onBackground: (id: string) => void;
  hiddenSlots: Set<string>;
  /** 锁定的骨骼在舞台上不可选（官方右键菜单的「锁定」） */
  lockedBones?: Set<string>;
  /** 偏好设置（骨骼颜色 / 图片平滑 / 渲染）—— 见 core/project/settings.ts */
  settings?: {
    boneColor: string;
    imageSmooth: boolean;
    rendererPreference?: 'auto' | 'webgl' | 'webgpu';
    highPerformance?: boolean;
  };
  /** 舞台辅助线（官方「辅助标尺」） */
  guides?: Array<{ axis: 'x' | 'y'; value: number }>;
  onGuidesChange?: (guides: Array<{ axis: 'x' | 'y'; value: number }>) => void;
  showGuides?: boolean;
  /** 变换坐标系（官方 TransformPanel） */
  transformSpace?: 'world' | 'parent' | 'local';
  /** 关闭当前项目（官方 Menu.File.CloseProject / 页签 ×） */
  onCloseDocument?: () => void;
  /** 欢迎页是当前页：舞台只渲染欢迎内容，文档页签仍可切回去 */
  welcome?: boolean;
  /** P-19 选项卡管理：同时打开的文档（官方 CloseTabButton 的 关闭 / 关闭其他 / 关闭全部） */
  documents?: Array<{ id: string; name: string; dirty?: boolean; aiLockedBy?: string | null; aiTool?: string | null }>;
  activeDocId?: string | null;
  onActivateDoc?: (id: string) => void;
  onCloseDoc?: (id: string) => void;
  onCloseOtherDocs?: (id: string) => void;
  onCloseAllDocs?: () => void;
  /** 在资源管理器中打开该页签项目所在目录 */
  onRevealDoc?: (id: string) => void;
  /** 当前激活页签是否被 AI 锁定（只读预览） */
  readonlyMode?: boolean;
  /** 舞台顶部的 AI 协作状态条（仅当前激活页签被 AI 锁定时显示，不遮挡菜单栏和 Tab 栏） */
  collabBanner?: ReactNode;
  /** 舞台过滤器条（官方 StageFilterBar 的 6 个开关） */
  stageFilter?: StageFilter;
  /** 序列帧工程不显示过滤器条和变换条 */
  sheetMode?: boolean;
  onStageFilterToggle?: (key: keyof StageFilter) => void;
  /** 欢迎页（官方 Welcome.*）：本地示例、最近打开、文档索引 */
  samples?: WelcomeSample[];
  aiProjects?: WelcomeAiProject[];
  onOpenAiProject?: (name: string) => void;
  onNewFromAiProject?: (name: string) => void;
  /** 删除 AI 工程（磁盘目录一起删，宿主负责确认） */
  onDeleteAiProject?: (name: string) => void;
  isDesktop?: boolean;
  workspaceDir?: string;
  workspaceProjects?: WorkspaceProjectItem[];
  activeAgentCount?: number;
  mcpReady?: boolean;
  onSwitchWorkspace?: () => void;
  onOpenWorkspaceFolder?: () => void;
  onOpenAiPanel?: () => void;
  onRevealProject?: (name: string) => void;
  onRenameProject?: (name: string) => void;
  recents?: RecentEntry[];
  onNewProject?: () => void;
  onLoadRecent?: (entry: RecentEntry) => void;
  onRemoveRecent?: (entry: RecentEntry) => void;
  onClearRecents?: () => void;
  onRevealRecentPath?: (absPath: string) => void;
  /** 欢迎页卡片封面：`coverKey(kind, name)` → data URL */
  covers?: Record<string, string>;
  /** 欢迎页卡片悬停：第一个动画的帧序列 */
  onPreviewAnimation?: (kind: 'sample' | 'file' | 'workspace', name: string) => Promise<{ frames: string[]; interval: number } | null>;
  selectedBone: string | null;
  onSelectBone: (name: string | null) => void;
  /** 舞台点中图片时选中插槽 */
  onSelectSlot?: (name: string) => void;
  scale: number;
  onScaleChange: (scale: number) => void;
  fitToken: number;
  tool: ToolId;
  version?: number;
  onBeginEdit?: () => void;
  onEditBone?: (name: string, patch: Partial<BoneTransformValues>) => void;
  onEditSlot?: (name: string, patch: Partial<BoneTransformValues>) => void;
  onPaintWeight?: (slot: string, vertex: number) => void;
  /** 宿主选中的权重顶点（透传给 StageView 同步饼图选中环） */
  weightVertex?: number | null;
  /** 点舞台空白取消选中顶点（透传给 StageView） */
  onClearWeightVertex?: () => void;
  onMeshVertexMove?: (slot: string, vertex: number, x: number, y: number) => void;
  onMeshVertexRemove?: (slot: string, vertex: number) => void;
  onMeshEdgeAdd?: (slot: string, a: number, b: number, t: number) => void;
  onMeshVertexInsertInside?: (slot: string, x: number, y: number) => void;
  onMeshLineToggle?: (slot: string, a: number, b: number) => void;
  /** 官方 TOOL_OUTLINE(3)：手绘轮廓闭合后回传点（armature 空间） */
  onOutlineComplete?: (points: Array<{ x: number; y: number }>) => void;
  /** 正在网格编辑模式锁定的槽位 */
  meshEditSlot?: string | null;
  /** 网格编辑多选顶点集合 */
  selectedMeshVertices?: Set<number>;
  onSelectMeshVertices?: (next: Set<number>) => void;
  /** 当前选中的槽位（边界框的显示/拾取要用） */
  selectedSlot?: string | null;
  bboxMode?: 'add' | 'delete' | null;
  /** 权重列表正在等舞台上点一根骨骼 */
  weightBonePick?: boolean;
  onAddWeightBone?: (bone: string) => void;
  /** 「设置约束目标」：舞台上点中的骨骼作为 IK 约束目标 */
  ikTargetPick?: boolean;
  onPickIkTarget?: (bone: string) => void;
  onBBoxAddEdge?: (a: number, b: number) => void;
  onBBoxDeletePoint?: (index: number) => void;
  /** 多选：Ctrl+A 全选 / Shift 点选 / 舞台框选 */
  selectedBones?: Set<string>;
  onToggleBone?: (name: string) => void;
  onToggleSlot?: (name: string) => void;
  onSelectBonesRect?: (names: string[]) => void;
  onSelectRect?: (result: { bones: string[]; slots: string[]; additive?: boolean }) => void;
  onEditGroup?: (patch: GroupTransformPatch) => void;
  /** 画布下缘的变换控件条（官方 TransformPanel 的那条细长控件） */
  transformBar?: ReactNode;
  /** 画布右上角的非阻塞浮层（播放事件提示等），pointer-events: none */
  stageOverlay?: ReactNode;
  /** 网格编辑悬浮工具栏（官方 `_877/_11511`）：进入「编辑网格」后浮在变换条上方 */
  meshEditorBar?: ReactNode;
  /** 舞台右键菜单（官方 MenuItem-*） */
  onStageContextMenu?: (info: { x: number; y: number; bone: string | null; slot: string | null }) => void;
  /** 资源树拖切片到舞台（§109）：`world` 为落点的 armature 世界坐标 */
  onRegionDrop?: (name: string, world: { x: number; y: number }) => void;
  /** 本地图片文件拖到舞台：`world` 为落点的 armature 世界坐标 */
  onImageFileDrop?: (files: File[], world: { x: number; y: number }) => void;
  /** 序列帧「绝对」：拖当前帧 */
  sheetDrag?: boolean;
  sheetSlot?: string | null;
  onSheetDrag?: (dx: number, dy: number) => void;
  ffdMode?: boolean;
  onFfdModeChange?: (value: boolean) => void;
  onFfdVertexMove?: (slot: string, vertex: number, dx: number, dy: number) => void;
  onCreateBone?: (from: { x: number; y: number }, to: { x: number; y: number }) => void;
  onFocusArea?: (area: 'stage' | 'timeline') => void;
  /** 舞台 HUD 数据（帧率 / 耗时 / 对象数）；显示层默认走 stageHud 订阅，不需要也可以不传 */
  onStats?: (stats: StageStats) => void;
  /** 外部注入的悬停高亮（场景树行 hover → 舞台，§113）：直接透传给 StageView */
  externalHover?: { kind: 'bone' | 'slot'; name: string } | null;
  documentControls?: ReactNode;
  selectionStatus?: ReactNode;
  docName: string;
  animationName: string;
  armatureName: string;
  error: string | null;
  onDismissError?: () => void;
  onOpenFiles: () => void;
  onOpenFolder?: () => void;
  onImportData?: () => void;
  onLoadSample?: (sample?: WelcomeSample) => void;
  sampleName?: string;
  onFit: () => void;
}

export function Viewer(props: ViewerProps) {
  const {
    player, atlasUrl, showBones, background, backgroundId, backgrounds, onBackground, hiddenSlots, lockedBones, settings, onion, onionPrev, onionNext, onionBefore, onionAfter, showFrameBorder, guides, onGuidesChange, showGuides, transformSpace, stageFilter, onStageFilterToggle, sheetMode,
    documents, activeDocId, onActivateDoc, onCloseDoc, onCloseOtherDocs, onCloseAllDocs, onRevealDoc, transformBar, meshEditorBar,
    samples, recents, onNewProject, onLoadRecent, selectedBone, onSelectBone, onSelectSlot, scale, onScaleChange,
    fitToken, tool, version, onBeginEdit, onEditBone, onEditSlot, onPaintWeight, weightVertex, onClearWeightVertex, onMeshVertexMove, onMeshVertexRemove, onMeshEdgeAdd, onMeshVertexInsertInside, onMeshLineToggle, onOutlineComplete, meshEditSlot, selectedMeshVertices, onSelectMeshVertices, selectedSlot, bboxMode, weightBonePick, onAddWeightBone, ikTargetPick, onPickIkTarget, onBBoxAddEdge, onBBoxDeletePoint, selectedBones, onToggleBone, onSelectBonesRect, onStageContextMenu, onRegionDrop, onImageFileDrop, ffdMode, onFfdModeChange, onFfdVertexMove, onCreateBone, onFocusArea, onStats,
    error, onDismissError, onOpenFiles, onLoadSample, onFit, documentControls, selectionStatus,
  } = props;
  const [tabMenu, setTabMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const dismissErrorRef = useRef(onDismissError);
  dismissErrorRef.current = onDismissError;
  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => { dismissErrorRef.current?.(); }, 5000);
    return () => window.clearTimeout(timer);
  }, [error]);
  useEffect(() => {
    if (!tabMenu) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTabMenu(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tabMenu]);
  const divider = <span className="vf-divider" />;
  const gridTool = tool === 'mesh' || tool === 'meshAdd' || tool === 'meshDelete' || tool === 'meshOutline';
  const showingWelcome = Boolean(props.welcome) || !player;
  const docTabs: Array<{ id: string; name: string; pinned?: boolean; dirty?: boolean; aiLockedBy?: string | null; aiTool?: string | null }> = [
    { id: '__welcome', name: '工作区', pinned: true },
    ...(documents ?? []),
  ];
  const activeTabId = showingWelcome ? '__welcome' : (activeDocId ?? '__welcome');
  return (
    <div className="center">
      <div className="document-bar">
      <div className="doc-tabs" role="group" aria-label="项目页签">
        {docTabs.map((doc) => (
          <div
            key={doc.id}
            className={`doc-tab${doc.pinned ? ' pinned' : ''}${doc.id === activeTabId ? ' active' : ''}${doc.dirty ? ' dirty' : ''}${doc.aiLockedBy ? ' ai-locked' : ''}`}
            data-doc-tab={doc.id}
            data-doc-dirty={doc.dirty ? '1' : undefined}
            data-doc-ai-locked={doc.aiLockedBy || undefined}
            title={doc.pinned
              ? '欢迎（固定，不可关闭）'
              : doc.aiLockedBy
                ? `${doc.name} · ${doc.aiLockedBy} 正在操作${doc.aiTool ? `（${doc.aiTool}）` : ''}，此页签已锁定编辑（切换其它页签可正常编辑）`
                : `${doc.name}${doc.dirty ? '（未保存）' : ''}（右键：关闭 / 关闭其他 / 关闭全部 / 打开所在文件夹）`}
            onClick={() => onActivateDoc?.(doc.id)}
            onContextMenu={(event) => {
              event.preventDefault();
              if (!doc.pinned) {
                const x = Math.max(8, Math.min(event.clientX, window.innerWidth - 204));
                const y = Math.max(8, Math.min(event.clientY, window.innerHeight - 160));
                setTabMenu({ id: doc.id, x, y });
              }
            }}
            onAuxClick={(event) => {
              if (event.button === 1 && !doc.pinned) {
                event.preventDefault();
                onCloseDoc?.(doc.id);
              }
            }}
          >
            <button type="button" className="doc-tab-switch" data-doc-tab-switch="" onKeyDown={handleTabButtonKeyDown}
              aria-current={doc.id === activeTabId ? 'page' : undefined}>
              {doc.aiLockedBy ? (
                <span className="doc-tab-ai-dot" title={`${doc.aiLockedBy} 操作中`} aria-hidden="true" />
              ) : (
                <Icon name={doc.pinned ? 'logo' : 'image'} size={12} />
              )}
              <span className="doc-tab-name">{doc.name}</span>
              {doc.aiLockedBy && (
                <span className="doc-tab-ai-badge" data-doc-ai-badge="" title={`${doc.aiLockedBy} 操作中 · 已锁定编辑`}>AI</span>
              )}
              {doc.dirty && !doc.aiLockedBy && (
                <span className="doc-tab-dirty" data-doc-dirty-mark="" title="有未保存的更改">*</span>
              )}
            </button>
            {!doc.pinned && (
              <button
                type="button"
                className="x"
                title="关闭"
                aria-label={`关闭 ${doc.name}`}
                onKeyDown={handleTabButtonKeyDown}
                onClick={(event) => {
                  event.stopPropagation();
                  onCloseDoc?.(doc.id);
                }}
              >×</button>
            )}
          </div>
        ))}
        <button type="button" className="add" data-doc-tab-new="" title="新建项目" aria-label="新建项目"
          onKeyDown={handleTabButtonKeyDown} onClick={onNewProject}><Icon name="plus" size={14} /></button>
        {tabMenu && createPortal(
          <>
            <div
              className="stage-menu-backdrop"
              data-tab-menu-backdrop=""
              onPointerDown={() => setTabMenu(null)}
              onContextMenu={(event) => { event.preventDefault(); setTabMenu(null); }}
            />
            <div
              className="stage-menu tab-menu doc-tab-menu"
              data-tab-menu={tabMenu.id}
              style={{ left: tabMenu.x, top: tabMenu.y }}
            >
              <button data-tab-action="close" onClick={() => { const id = tabMenu.id; setTabMenu(null); onCloseDoc?.(id); }}>关闭</button>
              <button
                data-tab-action="closeOther"
                disabled={(documents?.length ?? 0) <= 1}
                onClick={() => { const id = tabMenu.id; setTabMenu(null); onCloseOtherDocs?.(id); }}
              >关闭其他</button>
              <button data-tab-action="closeAll" onClick={() => { setTabMenu(null); onCloseAllDocs?.(); }}>关闭全部</button>
              <hr />
              <button data-tab-action="reveal" onClick={() => { const id = tabMenu.id; setTabMenu(null); onRevealDoc?.(id); }}>打开项目所在资源管理器</button>
            </div>
          </>,
          document.body,
        )}
      </div>
      {documentControls}
      </div>
      {error && (
        <div className="load-error" data-load-error="" role="alert">
          <span className="load-error-text">{error}</span>
          {onDismissError && (
            <button
              type="button"
              className="load-error-close"
              data-load-error-close=""
              title="关闭提示"
              aria-label="关闭提示"
              onClick={onDismissError}
            >
              <Icon name="x" size={12} />
            </button>
          )}
        </div>
      )}
      <div className="viewer">
        {!showingWelcome && props.collabBanner}
        {!showingWelcome && !sheetMode && stageFilter && onStageFilterToggle && (
          <StageFilterBar filter={stageFilter} onToggle={onStageFilterToggle} />
        )}
        {!showingWelcome && player ? (
          <StageView
            player={player}
            atlasUrl={atlasUrl}
            pma={props.pma}
            showBones={showBones}
            anatomyMode={props.anatomyMode}
            hiddenBones={props.hiddenBones}
            lockedSlots={props.lockedSlots}
            selectedSlots={props.selectedSlots}
            hideImages={!stageFilter?.imageVisible}
            disableBonePick={!stageFilter?.boneSelectable}
            disableSlotPick={stageFilter ? !stageFilter.imageSelectable : false}
            onSelectSlot={onSelectSlot}
            onion={onion}
            onionPrev={onionPrev}
            onionNext={onionNext}
            onionBefore={onionBefore}
            onionAfter={onionAfter}
            showFrameBorder={showFrameBorder}
            background={background}
            hiddenSlots={hiddenSlots}
            lockedBones={lockedBones}
            boneColor={settings?.boneColor}
            imageSmooth={settings?.imageSmooth}
            guides={guides}
            onGuidesChange={onGuidesChange}
            showGuides={showGuides}
            transformSpace={transformSpace}
            selectedBone={selectedBone}
            onSelectBone={onSelectBone}
            scale={scale}
            onScaleChange={onScaleChange}
            fitToken={fitToken}
            tool={tool}
            version={version}
            onBeginEdit={onBeginEdit}
            onEditBone={onEditBone}
            onEditSlot={onEditSlot}
            onPaintWeight={onPaintWeight}
            weightVertex={weightVertex}
            onClearWeightVertex={onClearWeightVertex}
            onMeshVertexMove={onMeshVertexMove}
            onMeshVertexRemove={onMeshVertexRemove}
            onMeshEdgeAdd={onMeshEdgeAdd}
            onMeshVertexInsertInside={onMeshVertexInsertInside}
            onMeshLineToggle={onMeshLineToggle}
            onOutlineComplete={onOutlineComplete}
            meshEditSlot={meshEditSlot}
            selectedMeshVertices={selectedMeshVertices}
            onSelectMeshVertices={onSelectMeshVertices}
            selectedSlot={selectedSlot}
            bboxMode={bboxMode}
            weightBonePick={weightBonePick}
            onAddWeightBone={onAddWeightBone}
            ikTargetPick={ikTargetPick}
            onPickIkTarget={onPickIkTarget}
            onBBoxAddEdge={onBBoxAddEdge}
            onBBoxDeletePoint={onBBoxDeletePoint}
            selectedBones={selectedBones}
            onToggleBone={onToggleBone}
            onToggleSlot={props.onToggleSlot}
            onSelectBonesRect={onSelectBonesRect}
            onSelectRect={props.onSelectRect}
            onEditGroup={props.onEditGroup}
            readonlyMode={props.readonlyMode}
            onStageContextMenu={onStageContextMenu}
            onRegionDrop={onRegionDrop}
            onImageFileDrop={onImageFileDrop}
            sheetDrag={props.sheetDrag}
            sheetSlot={props.sheetSlot}
            onSheetDrag={props.onSheetDrag}
            ffdMode={ffdMode}
            onFfdModeChange={onFfdModeChange}
            onFfdVertexMove={onFfdVertexMove}
            onCreateBone={onCreateBone}
            onFocusArea={onFocusArea}
            onStats={onStats}
            externalHover={props.externalHover}
            rendererPreference={settings?.rendererPreference}
            highPerformance={settings?.highPerformance}
          />
        ) : (
          <WelcomeScreen
            samples={samples ?? []}
            aiProjects={props.aiProjects}
            onOpenAiProject={props.onOpenAiProject}
            onNewFromAiProject={props.onNewFromAiProject}
            onDeleteAiProject={props.onDeleteAiProject}
            isDesktop={props.isDesktop}
            workspaceDir={props.workspaceDir}
            workspaceProjects={props.workspaceProjects}
            activeAgentCount={props.activeAgentCount}
            mcpReady={props.mcpReady}
            onSwitchWorkspace={props.onSwitchWorkspace}
            onOpenWorkspaceFolder={props.onOpenWorkspaceFolder}
            onOpenAiPanel={props.onOpenAiPanel}
            onRevealProject={props.onRevealProject}
            onRenameProject={props.onRenameProject}
            recents={recents ?? []}
            onNewProject={() => onNewProject?.()}
            onOpenFiles={onOpenFiles}
            onOpenFolder={props.onOpenFolder}
            onImportData={props.onImportData}
            onLoadSample={(sample) => onLoadSample?.(sample)}
            onLoadRecent={(entry) => onLoadRecent?.(entry)}
            onRemoveRecent={(entry) => props.onRemoveRecent?.(entry)}
            onClearRecents={props.onClearRecents}
            onRevealRecentPath={props.onRevealRecentPath}
            covers={props.covers ?? {}}
            onPreviewAnimation={props.onPreviewAnimation}
          />
        )}
        {/* 网格编辑悬浮栏与底部变换条（z/x/c/v）互斥：进入网格编辑时只出网格栏 */}
        {!showingWelcome && meshEditorBar}
        {!showingWelcome && !meshEditorBar && transformBar}
        {!showingWelcome && props.stageOverlay}
      </div>
      {!showingWelcome && <div className="viewer-footer">
        {selectionStatus}
        <span className="spacer" />
        <button className="head-btn" title="适应窗口 (F)" onClick={onFit} disabled={!player}><Icon name="fit" size={13} /></button>
        <button className="head-btn zoom-step" title="缩小" onClick={() => onScaleChange(scale / 1.25)} disabled={!player}>－</button>
        <button type="button" className="metric hl zoom-reset" data-zoom-reset title="恢复 100%" disabled={!player} onClick={() => onScaleChange(1)}>{(scale * 100).toFixed(0)}%</button>
        <button className="head-btn zoom-step" title="放大" onClick={() => onScaleChange(scale * 1.25)} disabled={!player}>＋</button>
        {divider}
        <span className="row" style={{ gap: 4 }}>
          背景
          <select
            className="vf-bg-select"
            value={backgroundId}
            onChange={(event) => onBackground(event.target.value)}
            title="画布背景（默认与 DragonBones 相同的棋盘）"
          >
            {backgrounds.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </select>
        </span>
        {gridTool && (
          <>
            {divider}
            <label
              className="checkbox"
              title="勾选后拖动网格顶点写的是当前帧的 FFD 变形关键帧（官方 Mesh.property.ffd）"
            >
              <input
                type="checkbox"
                checked={!!ffdMode}
                onChange={(event) => onFfdModeChange?.(event.target.checked)}
              />
              FFD 变形
            </label>
          </>
        )}
        {divider}
        <StageStatsMetrics />
      </div>}
    </div>
  );
}





