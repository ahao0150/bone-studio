import { useMemo } from 'react';
import type { EditorContextSnapshot } from '../../agent/types';
import type { Player } from '../../core/player';
import { AgentDock } from '../../plugins/builtin/aiAgent/AgentDock';
import type { AgentMentionItem } from '../../plugins/builtin/aiAgent/AgentMentionMenu';
import { Sash } from '../Sash';
import { Icon } from '../icons';
import type { useAgentDock } from './useAgentDock';

export function buildAgentMentionCatalog(player: Player | null, showWelcome: boolean): AgentMentionItem[] {
  if (showWelcome || !player) return [];
  const armature = player.skeleton.armature;
  const skin = player.skeleton.currentSkin();
  const items: AgentMentionItem[] = [];

  for (const bone of armature.bone ?? []) {
    items.push({
      kind: 'bone',
      name: bone.name,
      detail: bone.parent ? `父: ${bone.parent}` : '根骨骼',
    });
  }

  for (const slot of armature.slot ?? []) {
    const skinSlot = skin?.slot.find((s) => s.name === slot.name);
    const disp = skinSlot?.display?.[slot.displayIndex ?? 0];
    const dispName = disp?.name || disp?.path || '';
    const detailParts = [slot.parent ? `属: ${slot.parent}` : '', dispName].filter(Boolean);
    items.push({
      kind: 'slot',
      name: slot.name,
      detail: detailParts.length > 0 ? detailParts.join(' · ') : undefined,
    });
  }

  for (const anim of armature.animation ?? []) {
    items.push({
      kind: 'animation',
      name: anim.name,
      detail: typeof anim.duration === 'number' ? `${anim.duration} 帧` : undefined,
    });
  }

  return items;
}

export function buildAgentEditorContext(params: {
  showWelcome: boolean;
  docName: string;
  fallbackName: string;
  collabKey?: string;
  player: Player | null;
  editMode: 'armature' | 'animation';
  currentAnimation: string;
  position: number;
  selectedBone: string | null;
  selectedSlot: string | null;
  workspaceDir: string;
}): EditorContextSnapshot {
  const { showWelcome, player, editMode } = params;
  return {
    projectName: !showWelcome ? (params.docName || params.fallbackName || undefined) : undefined,
    collabKey: !showWelcome ? (params.collabKey || undefined) : undefined,
    armatureName: !showWelcome ? player?.skeleton.armature.name : undefined,
    animationName: !showWelcome && editMode === 'animation' ? params.currentAnimation : undefined,
    frame: !showWelcome && editMode === 'animation' ? params.position : undefined,
    frameRate: !showWelcome ? player?.skeleton.armature.frameRate : undefined,
    selectedBone: params.selectedBone,
    selectedSlot: params.selectedSlot,
    editMode,
    workspaceDir: params.workspaceDir || undefined,
  };
}

export function AgentRail({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <aside className="agent-rail" aria-label="AI 助手">
      <button type="button" className="head-btn" data-agent-rail-toggle="" aria-label="AI 对话"
        aria-expanded={open} title="AI 对话（Ctrl+J）" onClick={onToggle}
        onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}>
        <Icon name="sparkle" size={16} />
      </button>
    </aside>
  );
}

export function AgentDockSlot({
  dock,
  editorContext,
  player,
  showWelcome,
  modelVersion,
}: {
  dock: ReturnType<typeof useAgentDock>;
  editorContext: EditorContextSnapshot;
  player: Player | null;
  showWelcome: boolean;
  modelVersion: number;
}) {
  const mentionItems = useMemo(
    () => buildAgentMentionCatalog(player, showWelcome),
    [player, showWelcome, modelVersion],
  );

  return (
    <>
      <Sash
        className="sash-agent"
        axis="x"
        invert
        value={dock.width}
        min={280}
        max={720}
        onChange={dock.setWidth}
        title="拖动调整 AI 对话面板宽度"
      />
      <AgentDock
        width={dock.width}
        config={dock.config}
        templates={dock.templates}
        mcpServers={dock.mcpServers}
        sessions={dock.sessions}
        activeSessionId={dock.activeSessionId}
        messages={dock.messages}
        isRunning={dock.isRunning}
        pendingApproval={dock.pendingApproval}
        pendingAsk={dock.pendingAsk}
        chatError={dock.chatError}
        editorContext={editorContext}
        mentionItems={mentionItems}
        pendingDraft={dock.pendingDraft}
        onConsumePendingDraft={dock.consumePendingDraft}
        queue={dock.queue}
        tokenRate={dock.tokenRate}
        onQueueAction={dock.queueAction}
        settingsOpen={dock.settingsOpen}
        settingsTab={dock.settingsTab}
        onOpenSettings={(tab = 'models') => {
          dock.setSettingsTab(tab);
          dock.setSettingsOpen(true);
        }}
        onCloseSettings={() => dock.setSettingsOpen(false)}
        onClose={() => dock.setOpen(false)}
        onCreateSession={dock.createSession}
        onSelectSession={dock.selectSession}
        onDeleteSession={dock.deleteSession}
        onSendMessage={dock.sendMessage}
        onAbortRun={dock.abortRun}
        onApproveTool={dock.approveTool}
        onAnswerAsk={dock.answerAsk}
        onSaveConfig={dock.saveConfig}
        onTestProfile={dock.testModelProfile}
        onFetchModels={dock.fetchProfileModels}
        onReconnectMcp={dock.reconnectMcp}
        onRefreshMcp={dock.refreshMcp}
      />
    </>
  );
}
