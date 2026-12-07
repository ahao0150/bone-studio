import type { AgentQueueState } from '../../../agent/types';
import { Icon } from '../../../ui/icons';

const PAUSE_NOTE: Record<NonNullable<AgentQueueState['pauseReason']>, string> = {
  stopped: '由于你中断了当前回复，队列已暂停',
  error: '由于当前回复出错，队列已暂停（内容未丢失）',
};

export interface AgentQueueBarProps {
  queue: AgentQueueState;
  /** 队列请求进行中（立即发送需等当前回复停下），期间禁用按钮防止重复提交 */
  busy: boolean;
  onRemove: (itemId: string) => void;
  onSendNow: (itemId: string) => void;
  onResume: () => void;
  onClear: () => void;
}

function itemSummary(text: string, attachments: number): string {
  const trimmed = text.trim();
  if (trimmed) return trimmed;
  return attachments > 0 ? `附件 ×${attachments}` : '（空消息）';
}

/**
 * 待发送队列条（借鉴 ZCode：运行中提交的消息进入队列，当前回复结束后按序自动续发）。
 * 手动停止或出错后队列保留但暂停，需点「继续」；暂停态才提供清空，避免与自动续发撞车。
 */
export function AgentQueueBar({ queue, busy, onRemove, onSendNow, onResume, onClear }: AgentQueueBarProps) {
  if (queue.items.length === 0) return null;
  const pauseNote = queue.pauseReason ? PAUSE_NOTE[queue.pauseReason] : '队列已暂停';

  return (
    <div
      className="agent-queue-bar"
      data-agent-queue=""
      data-queue-paused={queue.paused ? '1' : '0'}
      data-queue-count={queue.items.length}
    >
      <div className="agent-queue-head">
        <Icon name="clock" size={11} />
        <span className="agent-queue-title">待发送消息（{queue.items.length}）</span>
        {!queue.paused && (
          <span className="agent-queue-hint" title="当前回复结束后按顺序自动发送">
            回复结束后自动发送
          </span>
        )}
        <span className="spacer" />
        {queue.paused && (
          <>
            <button
              type="button"
              className="btn agent-queue-btn"
              data-agent-queue-resume=""
              disabled={busy}
              title="继续：按顺序自动发送队列中的内容"
              onClick={onResume}
            >
              继续
            </button>
            <button
              type="button"
              className="btn agent-queue-btn"
              data-agent-queue-clear=""
              disabled={busy}
              title="清空队列，把全部内容移回输入框"
              onClick={onClear}
            >
              清空队列
            </button>
          </>
        )}
      </div>
      {queue.paused && (
        <div className="agent-queue-pause-note" data-agent-queue-pause-note="">
          {pauseNote}
        </div>
      )}
      {queue.items.map((item, idx) => (
        <div
          key={item.id}
          className="agent-queue-item"
          data-agent-queue-item={item.id}
          data-queue-text={item.text}
          title={item.text || undefined}
        >
          <span className="agent-queue-index">{idx + 1}</span>
          <span className="agent-queue-text">{itemSummary(item.text, item.attachments?.length ?? 0)}</span>
          <button
            type="button"
            className="agent-queue-act"
            data-agent-queue-send-now={item.id}
            disabled={busy}
            title="停止当前回复并立即发送这一条"
            onClick={() => onSendNow(item.id)}
          >
            立即
          </button>
          <button
            type="button"
            className="agent-queue-act icon"
            data-agent-queue-remove={item.id}
            disabled={busy}
            title="从队列移除并移回输入框"
            onClick={() => onRemove(item.id)}
          >
            <Icon name="x" size={11} />
          </button>
        </div>
      ))}
    </div>
  );
}
