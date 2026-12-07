import type { Player } from '../../core/player';
import type { RecentEntry } from '../../core/project/settings';
import type { StageFilter } from '../../core/stageFilter';
import type { MenuDef } from '../chrome';
import type { HelpTopic } from '../HelpDialog';

export interface AppMenuContext {
  player: Player | null;
  showWelcome: boolean;
  editMode: 'armature' | 'animation';
  sheetEditing: boolean;
  hasAutosave: boolean;
  historyState: { canUndo: boolean; canRedo: boolean };
  guidesCount: number;
  selectedBone: string | null;
  selectedSlot: string | null;
  hasObjectClipboard: boolean;
  clipboardKind: 'bone' | 'slot' | 'display' | null;
  loop: boolean;
  animations: string[];
  currentAnimation: string;
  stageFilter: StageFilter;
  showGuides: boolean;
  showLeft: boolean;
  showRight: boolean;
  showTimeline: boolean;
  openNewProject: () => void;
  openFileDialog: () => void;
  openFolderDialog: () => void;
  recents: RecentEntry[];
  onOpenRecent: (entry: RecentEntry) => void;
  onClearRecents: () => void;
  saveProject: () => void;
  saveProjectAs: () => void;
  closeProject: () => void;
  openAssetDialog: (target: 'stage' | 'library') => void;
  openImportData: () => void;
  onShowNewSymbol: () => void;
  onShowExport: () => void;
  exportProject: () => void;
  restoreAutosave: () => void;
  onShowSettings: () => void;
  undo: () => void;
  redo: () => void;
  onCopyObject: () => void;
  onPasteObject: () => void;
  onSelectivePasteObject: () => void;
  onSelectAllObjects: () => void;
  clearGuides: () => void;
  toggleKey: () => void;
  resetBone: () => void;
  togglePlay: () => void;
  seekStart: () => void;
  jumpKey: (dir: -1 | 1) => void;
  setLoop: (value: boolean) => void;
  selectAnimation: (name: string) => void;
  toggleStageFilterKey: (key: keyof StageFilter) => void;
  setShowGuides: (value: boolean) => void;
  fitView: () => void;
  resetZoom: () => void;
  setShowLeft: (value: boolean) => void;
  setShowRight: (value: boolean) => void;
  setShowTimeline: (value: boolean) => void;
  onShowAiPanel: () => void;
  agentPluginEnabled?: boolean;
  agentOpen?: boolean;
  onToggleAgent?: () => void;
  onOpenAgentSettings?: () => void;
  onHelpTopic: (topic: HelpTopic) => void;
  onShowPlugins: () => void;
}

export function buildAppMenus(ctx: AppMenuContext): MenuDef[] {
  const { player } = ctx;
  const canKey = Boolean(
    player && ctx.selectedBone && ctx.editMode === 'animation'
    && !ctx.sheetEditing && !player.playing && player.animation,
  );
  const canResetBone = Boolean(
    player && ctx.selectedBone && ctx.editMode === 'animation' && !player.playing,
  );
  return [
    {
      label: '文件',
      items: [
        { label: '新建项目…', accel: 'Ctrl+N', onSelect: ctx.openNewProject },
        { label: '打开项目…', accel: 'Ctrl+O', onSelect: ctx.openFileDialog },
        { label: '打开项目文件夹…', onSelect: ctx.openFolderDialog },
        {
          label: '最近打开',
          dataHook: 'menu-recent',
          children: ctx.recents.length > 0
            ? [
              ...ctx.recents.map((entry) => ({
                label: entry.name,
                rawLabel: true,
                accel: entry.kind === 'workspace' ? '工作区' : entry.kind === 'sample' ? '示例' : (entry.isFolder ? '文件夹' : '外部'),
                title: entry.filePath || entry.formatLabel || entry.name,
                dataHook: 'menu-recent-item',
                onSelect: () => ctx.onOpenRecent(entry),
              })),
              { kind: 'sep' as const },
              { label: '清除最近记录', dataHook: 'menu-recent-clear', onSelect: ctx.onClearRecents },
            ]
            : [{ label: '暂无最近项目', disabled: true }],
        },
        { label: '恢复自动保存…', onSelect: ctx.restoreAutosave, disabled: !ctx.hasAutosave },
        { kind: 'sep' },
        { label: '保存项目', accel: 'Ctrl+S', onSelect: () => ctx.saveProject(), disabled: !player },
        { label: '项目另存为…', accel: 'Ctrl+Shift+S', onSelect: ctx.saveProjectAs, disabled: !player },
        { label: '打包保存工程（含贴图）', onSelect: ctx.exportProject, disabled: !player },
        { label: '关闭项目', onSelect: ctx.closeProject, disabled: !player },
        { kind: 'sep' },
        { label: '导入数据到项目…', onSelect: ctx.openImportData },
        { label: '导入资源到舞台…', onSelect: () => ctx.openAssetDialog('stage'), disabled: !player },
        { label: '导入资源到资源库…', onSelect: () => ctx.openAssetDialog('library'), disabled: !player },
        { kind: 'sep' },
        { label: '导出…', accel: 'Ctrl+E', onSelect: ctx.onShowExport, disabled: !player },
        { kind: 'sep' },
        { label: '偏好设置…', accel: 'Ctrl+,', onSelect: ctx.onShowSettings },
      ],
    },
    {
      label: '编辑',
      items: [
        { label: '撤销', accel: 'Ctrl+Z', onSelect: ctx.undo, disabled: !player || !ctx.historyState.canUndo },
        { label: '重做', accel: 'Ctrl+Shift+Z', onSelect: ctx.redo, disabled: !player || !ctx.historyState.canRedo },
        { kind: 'sep' },
        { label: '复制', accel: 'Ctrl+C', onSelect: ctx.onCopyObject, disabled: !player || (!ctx.selectedBone && !ctx.selectedSlot) },
        { label: '粘贴', accel: 'Ctrl+V', onSelect: ctx.onPasteObject, disabled: !player || !ctx.hasObjectClipboard || ctx.editMode !== 'armature' || ctx.sheetEditing },
        { label: '选择性粘贴…', onSelect: ctx.onSelectivePasteObject, disabled: !player || ctx.clipboardKind !== 'bone' || ctx.editMode !== 'armature' || ctx.sheetEditing },
        { label: '全选', accel: 'Ctrl+A', onSelect: ctx.onSelectAllObjects, disabled: !player },
        { kind: 'sep' },
        { label: '在当前帧打 / 删关键帧', accel: 'K', onSelect: ctx.toggleKey, disabled: !canKey },
        { label: '重置为绑定姿态', onSelect: ctx.resetBone, disabled: !canResetBone },
        { kind: 'sep' },
        { label: '新建元件…', onSelect: ctx.onShowNewSymbol, disabled: !player },
      ],
    },
    {
      label: '动画',
      items: [
        { label: player?.playing ? '暂停' : '播放', accel: '空格', onSelect: ctx.togglePlay, disabled: !player },
        { label: '回到起点', accel: 'Home', onSelect: ctx.seekStart, disabled: !player },
        { kind: 'sep' },
        { label: '上一个关键帧', accel: 'Y', onSelect: () => ctx.jumpKey(-1), disabled: !player },
        { label: '下一个关键帧', accel: 'H', onSelect: () => ctx.jumpKey(1), disabled: !player },
        { kind: 'sep' },
        { label: '循环播放', checked: ctx.loop, disabled: !player, onSelect: () => ctx.setLoop(!ctx.loop) },
        { kind: 'sep' },
        ...(player && ctx.animations.length
          ? ctx.animations.map((name) => ({
            label: name,
            checked: name === ctx.currentAnimation,
            onSelect: () => ctx.selectAnimation(name),
          }))
          : [{ label: '无动画', disabled: true }]),
      ],
    },
    {
      label: '视图',
      items: [
        { label: '显示骨骼', accel: 'Ctrl+B', checked: ctx.stageFilter.boneVisible, onSelect: () => ctx.toggleStageFilterKey('boneVisible') },
        { label: '显示图片', accel: 'Ctrl+I', checked: ctx.stageFilter.imageVisible, onSelect: () => ctx.toggleStageFilterKey('imageVisible') },
        { label: '辅助标尺', accel: 'Ctrl+;', checked: ctx.showGuides, onSelect: () => ctx.setShowGuides(!ctx.showGuides) },
        { label: '清除所有辅助线', onSelect: ctx.clearGuides, disabled: ctx.guidesCount === 0 },
        { kind: 'sep' },
        { label: '适应窗口', accel: 'F', onSelect: ctx.fitView, disabled: !player },
        { label: '实际大小 100%', onSelect: ctx.resetZoom, disabled: !player },
      ],
    },
    {
      label: '窗口',
      items: [
        { label: '左侧面板', checked: ctx.showLeft, disabled: ctx.showWelcome, onSelect: () => ctx.setShowLeft(!ctx.showLeft) },
        { label: '右侧面板', checked: ctx.showRight, disabled: ctx.showWelcome, onSelect: () => ctx.setShowRight(!ctx.showRight) },
        {
          label: '时间轴',
          checked: ctx.showTimeline && ctx.editMode === 'animation',
          disabled: ctx.showWelcome || ctx.editMode !== 'animation',
          onSelect: () => ctx.setShowTimeline(!ctx.showTimeline),
        },
        ...(ctx.agentPluginEnabled && ctx.onToggleAgent
          ? [
              { kind: 'sep' as const },
              { label: 'AI 对话面板', checked: Boolean(ctx.agentOpen), onSelect: ctx.onToggleAgent },
            ]
          : []),
      ],
    },
    {
      label: 'AI',
      items: [
        ...(ctx.agentPluginEnabled && ctx.onToggleAgent
          ? [
              { label: 'AI 对话面板', checked: Boolean(ctx.agentOpen), onSelect: ctx.onToggleAgent },
              ...(ctx.onOpenAgentSettings
                ? [{ label: 'AI Agent 模型与系统提示词设置…', onSelect: ctx.onOpenAgentSettings }]
                : []),
              { kind: 'sep' as const },
            ]
          : []),
        { label: 'MCP 服务…', onSelect: ctx.onShowAiPanel },
      ],
    },
    {
      label: '帮助',
      items: [
        { label: '快捷键速查…', accel: '?', onSelect: () => ctx.onHelpTopic('shortcuts') },
        { label: '插件管理…', onSelect: ctx.onShowPlugins },
        { label: '检查更新…', onSelect: () => ctx.onHelpTopic('updates') },
        { kind: 'sep' },
        { label: '关于 BoneStudio', onSelect: () => ctx.onHelpTopic('about') },
      ],
    },
  ];
}
