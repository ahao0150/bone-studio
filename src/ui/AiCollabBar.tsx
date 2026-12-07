/**
 * 舞台顶部的紧凑 AI 协作状态条（仅在当前激活页签被 AI 锁定时渲染）。
 * 不遮挡菜单栏与项目标签栏；支持切换「跟随 AI 视角」和「接管编辑」。
 */
export interface ActiveAiLockInfo {
  collabKey: string;
  sessionId: string;
  displayName: string;
  status: 'active' | 'idle' | 'stale';
  task?: string | null;
  lastTool?: string | null;
  lastRender?: { animation?: string | null; frame?: number | null; at?: string } | null;
  isMirror?: boolean;
}

export interface AiCollabBarProps {
  lock: ActiveAiLockInfo;
  connected: boolean;
  syncCount: number;
  follow: boolean;
  onFollowChange: (next: boolean) => void;
  onTakeover: () => void;
}

export function AiCollabBar({
  lock,
  connected,
  syncCount,
  follow,
  onFollowChange,
  onTakeover,
}: AiCollabBarProps) {
  return (
    <div
      className="ai-collab-bar"
      data-ai-collab-bar=""
      data-readonly-banner=""
      role="status"
      title={`${lock.displayName} 正在操作此项目，当前页签已锁定编辑；切换至其它空闲页签可正常编辑`}
    >
      <span className={`live-dot ${lock.status} pulse`} />
      <span className="ai-collab-title">
        {lock.displayName} 操作中 · 已锁定编辑
      </span>
      {lock.lastTool && (
        <span className="muted ai-collab-meta" data-live-last="">
          · {lock.lastTool}
        </span>
      )}
      <span className="muted" data-live-updates={syncCount}>
        {connected ? `同步 ${syncCount}` : '重连中…'}
      </span>
      <label className="ai-collab-follow" title="AI 渲染或切换帧时自动跟随它的动画与帧">
        <input
          type="checkbox"
          data-ai-collab-follow=""
          data-live-follow=""
          checked={follow}
          onChange={(e) => onFollowChange(e.target.checked)}
        />
        跟随
      </label>
      <button
        type="button"
        className="chip on ai-collab-takeover"
        data-ai-collab-takeover=""
        title="立即解除 AI 锁并接管当前页签的编辑权"
        onClick={onTakeover}
      >
        接管编辑
      </button>
    </div>
  );
}
