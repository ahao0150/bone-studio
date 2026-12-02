import { useEffect, useState } from 'react';
import type { Player } from '../../core/player';
import type { UpdateCheckResult } from '../../core/appVersion';
import { Icon } from '../icons';
import { getDesktopBridge } from './desktopBridge';

export interface TitlebarActionsProps {
  showWelcome: boolean;
  player: Player | null;
  sheetEditing: boolean;
  boneCount: number;
  mcpReady: boolean;
  activeAgentCount: number;
  agentPluginEnabled?: boolean;
  agentOpen?: boolean;
  onToggleAgent?: () => void;
  availableUpdate?: UpdateCheckResult | null;
  onOpenUpdates?: () => void;
  onOpenAiPanel: () => void;
  onSelectArmature: (name: string) => void;
  onSelectSkin: (name: string) => void;
  onCloseWindow?: () => void;
}

export function TitlebarActions({
  showWelcome,
  player,
  sheetEditing,
  boneCount,
  mcpReady,
  activeAgentCount,
  agentPluginEnabled = false,
  agentOpen = false,
  onToggleAgent,
  availableUpdate,
  onOpenUpdates,
  onOpenAiPanel,
  onSelectArmature,
  onSelectSkin,
  onCloseWindow,
}: TitlebarActionsProps) {
  const bridge = getDesktopBridge();
  const spine = player?.skeleton.armature.spineSource;
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!bridge) return;
    void bridge.isMaximized().then(setMaximized).catch(() => undefined);
    return bridge.onMaximizeChange(setMaximized);
  }, [bridge]);

  return (
    <>
      {!showWelcome && player && player.armatureNames().length > 1 && (
        <select
          className="chip"
          data-armature-select=""
          title="当前元件（官方多元件工程）"
          value={player.skeleton.armature.name}
          onChange={(event) => onSelectArmature(event.target.value)}
        >
          {player.armatureNames().map((name) => (
            <option key={name} value={name}>{name}</option>
          ))}
        </select>
      )}
      {!showWelcome && player && player.skeleton.skins().length > 1 && (
        <select
          data-skin-select=""
          title="皮肤（官方 Armature.skin[]）"
          value={player.skeleton.skinName ?? ''}
          onChange={(event) => onSelectSkin(event.target.value)}
          style={{ marginRight: 2 }}
        >
          {player.skeleton.skins().map((skin) => (
            <option key={skin.name || '__default'} value={skin.name}>{skin.name || '（默认皮肤）'}</option>
          ))}
        </select>
      )}
      {!showWelcome && player && !sheetEditing && (
        <span className="muted" style={{ padding: '0 6px' }}>{`${boneCount} 骨骼`}</span>
      )}
      {!showWelcome && !!spine && (
        <span className="muted" data-spine-preview="" title="原生 Spine 运行时驱动，支持编辑约束、裁剪、图像序列并按对应版本导出">
          {`Spine ${spine.version} 原生${spine.features.length ? '编辑' : '直驱'}`}
        </span>
      )}
      {availableUpdate?.hasUpdate && availableUpdate.latestVersion && onOpenUpdates && (
        <button
          type="button"
          className="titlebar-update-pill"
          data-titlebar-update=""
          title={`发现 GitHub 新版本 v${availableUpdate.latestVersion}，点击查看`}
          onClick={onOpenUpdates}
        >
          <Icon name="export" size={11} />
          <span>新版本 v{availableUpdate.latestVersion}</span>
        </button>
      )}
      <button
        type="button"
        className={`ai-pill${mcpReady ? ' ready' : ''}`}
        data-titlebar-ai=""
        title="打开 AI · MCP 服务中心"
        onClick={onOpenAiPanel}
      >
        <span className="ai-pill-dot" />
        <Icon name="sparkle" size={12} />
        <span>AI · MCP</span>
        {activeAgentCount > 0 && <span className="ai-pill-count">{activeAgentCount}</span>}
      </button>
      {agentPluginEnabled && onToggleAgent && (
        <button
          type="button"
          className={`agent-nav-pill${agentOpen ? ' on' : ''}`}
          data-titlebar-agent=""
          title={agentOpen ? '收起右侧 AI 对话面板' : '打开右侧 AI 对话面板'}
          onClick={onToggleAgent}
        >
          <Icon name="panelRight" size={12} />
          <span>AI 对话</span>
        </button>
      )}
      {bridge && (
        <div className="win-controls" data-win-controls="">
          <button
            type="button"
            className="win-btn"
            data-win-min=""
            title="最小化"
            aria-label="最小化"
            onClick={() => { void bridge.minimize(); }}
          >
            <Icon name="winMin" size={12} />
          </button>
          <button
            type="button"
            className="win-btn"
            data-win-max=""
            title={maximized ? '向下还原' : '最大化'}
            aria-label={maximized ? '向下还原' : '最大化'}
            onClick={() => { void bridge.toggleMaximize(); }}
          >
            <Icon name={maximized ? 'winRestore' : 'winMax'} size={11} />
          </button>
          <button
            type="button"
            className="win-btn close"
            data-win-close=""
            title="关闭"
            aria-label="关闭"
            onClick={() => {
              if (onCloseWindow) onCloseWindow();
              else void bridge.close();
            }}
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      )}
    </>
  );
}
