import type { EditorContextSnapshot } from '../../agent/types';
import type { Player } from '../../core/player';
import { AgentDock } from '../../plugins/builtin/aiAgent/AgentDock';
import { Sash } from '../Sash';
import type { useAgentDock } from './useAgentDock';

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

export function AgentDockSlot({
  dock,
  editorContext,
}: {
  dock: ReturnType<typeof useAgentDock>;
  editorContext: EditorContextSnapshot;
}) {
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
