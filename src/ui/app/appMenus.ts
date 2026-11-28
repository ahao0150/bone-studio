import type { Player } from '../../core/player';
import type { StageFilter } from '../../core/stageFilter';
import type { MenuDef } from '../chrome';
import type { HelpTopic } from '../HelpDialog';

export interface AppMenuContext {
  player: Player | null;
  historyState: { canUndo: boolean; canRedo: boolean };
  guidesCount: number;
  selectedBone: string | null;
  loop: boolean;
  animations: string[];
  currentAnimation: string;
  showBones: boolean;
  stageFilter: StageFilter;
  showGuides: boolean;
  showLeft: boolean;
  showRight: boolean;
  showTimeline: boolean;
  openNewProject: () => void;
  openFileDialog: () => void;
  saveProject: () => void;
  saveProjectAs: () => void;
  closeProject: () => void;
  openAssetDialog: (target: 'stage' | 'library') => void;
  openProjectImport: () => void;
  onShowNewSymbol: () => void;
  onShowExport: () => void;
  exportProject: () => void;
  restoreAutosave: () => void;
  onShowSettings: () => void;
  undo: () => void;
  redo: () => void;
  clearGuides: () => void;
  toggleKey: () => void;
  resetBone: () => void;
  togglePlay: () => void;
  seekStart: () => void;
  jumpKey: (dir: -1 | 1) => void;
  setLoop: (value: boolean) => void;
  selectAnimation: (name: string) => void;
  setShowBones: (value: boolean) => void;
  toggleStageFilterKey: (key: keyof StageFilter) => void;
  setShowGuides: (value: boolean) => void;
  fitView: () => void;
  resetZoom: () => void;
  setShowLeft: (value: boolean) => void;
  setShowRight: (value: boolean) => void;
  setShowTimeline: (value: boolean) => void;
  onShowAiPanel: () => void;
  onHelpTopic: (topic: HelpTopic) => void;
  onShowPlugins: () => void;
}

export function buildAppMenus(ctx: AppMenuContext): MenuDef[] {
  const { player } = ctx;
  return [
    {
      label: '文件',
      items: [
        { label: '新建项目…', accel: 'Ctrl+N', onSelect: ctx.openNewProject },
        { label: '打开项目…', accel: 'Ctrl+O', onSelect: ctx.openFileDialog },
        { label: '保存项目', accel: 'Ctrl+S', onSelect: () => ctx.saveProject(), disabled: !player },
        { label: '项目另存为…', onSelect: ctx.saveProjectAs, disabled: !player },
        { label: '关闭项目', onSelect: ctx.closeProject, disabled: !player },
        { kind: 'sep' },
        { label: '导入资源到舞台…', onSelect: () => ctx.openAssetDialog('stage'), disabled: !player },
        { label: '导入资源到资源库…', onSelect: () => ctx.openAssetDialog('library'), disabled: !player },
        { label: '导入数据到项目…', onSelect: ctx.openProjectImport, disabled: !player },
        { label: '新建元件…', onSelect: ctx.onShowNewSymbol, disabled: !player },
        { kind: 'sep' },
        { label: '导出…', accel: 'Ctrl+E', onSelect: ctx.onShowExport, disabled: !player },
        { label: '导出 BoneStudio 工程（含贴图）', onSelect: ctx.exportProject, disabled: !player },
        { label: '恢复自动保存…', onSelect: ctx.restoreAutosave },
        { kind: 'sep' },
        { label: '偏好设置…', accel: 'Ctrl+,', onSelect: ctx.onShowSettings },
      ],
    },
    {
      label: '编辑',
      items: [
        { label: '撤销', accel: 'Ctrl+Z', onSelect: ctx.undo, disabled: !ctx.historyState.canUndo },
        { label: '清除所有辅助线', onSelect: ctx.clearGuides, disabled: ctx.guidesCount === 0 },
        { label: '重做', accel: 'Ctrl+Shift+Z', onSelect: ctx.redo, disabled: !ctx.historyState.canRedo },
        { kind: 'sep' },
        { label: '在当前帧打 / 删关键帧', accel: 'K', onSelect: ctx.toggleKey, disabled: !ctx.selectedBone },
        { label: '重置为绑定姿态', onSelect: ctx.resetBone, disabled: !ctx.selectedBone },
      ],
    },
    {
      label: '动画',
      items: [
        { label: player?.playing ? '暂停' : '播放', accel: '空格', onSelect: ctx.togglePlay, disabled: !player },
        { label: '回到起点', accel: 'Home', onSelect: ctx.seekStart, disabled: !player },
        { kind: 'sep' },
        { label: '上一个关键帧', accel: 'Shift+←', onSelect: () => ctx.jumpKey(-1), disabled: !player },
        { label: '下一个关键帧', accel: 'Shift+→', onSelect: () => ctx.jumpKey(1), disabled: !player },
        { kind: 'sep' },
        { label: '循环播放', checked: ctx.loop, onSelect: () => ctx.setLoop(!ctx.loop) },
        { kind: 'sep' },
        ...(ctx.animations.length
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
        { label: '显示骨骼', checked: ctx.showBones, onSelect: () => ctx.setShowBones(!ctx.showBones) },
        { label: '显示图片', checked: ctx.stageFilter.imageVisible, onSelect: () => ctx.toggleStageFilterKey('imageVisible') },
        { label: '辅助标尺', accel: 'Ctrl+;', checked: ctx.showGuides, onSelect: () => ctx.setShowGuides(!ctx.showGuides) },
        { kind: 'sep' },
        { label: '适应窗口', accel: 'F', onSelect: ctx.fitView, disabled: !player },
        { label: '实际大小 100%', onSelect: ctx.resetZoom, disabled: !player },
      ],
    },
    {
      label: '窗口',
      items: [
        { label: '左侧面板', checked: ctx.showLeft, onSelect: () => ctx.setShowLeft(!ctx.showLeft) },
        { label: '右侧面板', checked: ctx.showRight, onSelect: () => ctx.setShowRight(!ctx.showRight) },
        { label: '时间轴', checked: ctx.showTimeline, onSelect: () => ctx.setShowTimeline(!ctx.showTimeline) },
      ],
    },
    {
      label: 'AI',
      items: [
        { label: 'MCP 服务…', onSelect: ctx.onShowAiPanel },
      ],
    },
    {
      label: '帮助',
      items: [
        { label: '快捷键速查…', accel: '?', onSelect: () => ctx.onHelpTopic('shortcuts') },
        { label: '学习 DragonBones', onSelect: () => ctx.onHelpTopic('learn') },
        { label: '插件管理...', onSelect: ctx.onShowPlugins },
        { kind: 'sep' },
        { label: '关于 BoneStudio', onSelect: () => ctx.onHelpTopic('about') },
      ],
    },
  ];
}
