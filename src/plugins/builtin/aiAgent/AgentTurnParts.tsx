import { memo, useEffect, useRef, useState } from 'react';
import type { MessagePart, ToolCallState } from '../../../agent/types';
import { Icon } from '../../../ui/icons';
import { SimpleMarkdown } from './SimpleMarkdown';
import { extractThinkingSummary, formatDuration, formatToolDisplay } from './streamParts';

type ThinkingPart = Extract<MessagePart, { type: 'thinking' }>;
type TextPart = Extract<MessagePart, { type: 'text' }>;

function toolStatusLabel(status: ToolCallState['status']): string {
  switch (status) {
    case 'pending_approval':
      return '待确认';
    case 'running':
      return '执行中';
    case 'done':
      return '完成';
    case 'error':
      return '失败';
    case 'denied':
      return '已拒绝';
  }
}

/**
 * 思考过程分段（借鉴 Zed + OpenCode）：
 * - 流式思考中默认展开紧凑预览窗并实时显示耗时；
 * - 思考结束自动折叠为单行摘要条，避免长篇推理遮挡对话；
 * - 若用户主动点击展开/折叠，则保持用户的选择。
 */
export const ThinkingPartBlock = memo(function ThinkingPartBlock({ part }: { part: ThinkingPart }) {
  const [userOverride, setUserOverride] = useState<boolean | null>(null);
  const [elapsedMs, setElapsedMs] = useState(() =>
    part.status === 'streaming' ? Math.max(0, Date.now() - part.startedAt) : (part.durationMs ?? 0),
  );
  const previewRef = useRef<HTMLDivElement>(null);

  const isStreaming = part.status === 'streaming';
  const isOpen = userOverride !== null ? userOverride : isStreaming;

  useEffect(() => {
    if (!isStreaming) {
      if (typeof part.durationMs === 'number') setElapsedMs(part.durationMs);
      return;
    }
    setElapsedMs(Math.max(0, Date.now() - part.startedAt));
    const timer = window.setInterval(() => {
      setElapsedMs(Math.max(0, Date.now() - part.startedAt));
    }, 200);
    return () => window.clearInterval(timer);
  }, [isStreaming, part.startedAt, part.durationMs]);

  useEffect(() => {
    if (!isStreaming || !isOpen) return;
    const el = previewRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [isStreaming, isOpen, part.text]);

  const summary = extractThinkingSummary(part.text);
  const durationLabel = formatDuration(isStreaming ? elapsedMs : (part.durationMs ?? elapsedMs));

  return (
    <div
      className={`agent-thinking-box${isStreaming ? ' streaming' : ' done'}`}
      data-agent-thinking={part.id}
      data-thinking-status={part.status}
      data-thinking-open={isOpen ? '1' : '0'}
    >
      <button
        type="button"
        className="agent-thinking-toggle"
        onClick={() => setUserOverride((cur) => !(cur !== null ? cur : isStreaming))}
      >
        {isStreaming ? (
          <span className="agent-dot-pulse small" />
        ) : (
          <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={11} />
        )}
        <span className="agent-thinking-label">
          {isStreaming ? `正在思考… ${durationLabel}` : `已思考 ${durationLabel}`}
        </span>
        {!isOpen && summary && (
          <span className="agent-thinking-summary" title={summary}>
            · {summary}
          </span>
        )}
        {!isOpen && !summary && (
          <span className="agent-thinking-summary">（{part.text.length} 字）</span>
        )}
      </button>
      {isOpen && (
        <div
          ref={previewRef}
          className={isStreaming ? 'agent-thinking-preview' : 'agent-thinking-body'}
        >
          {part.text}
        </div>
      )}
    </div>
  );
});

export const ToolCallCard = memo(function ToolCallCard({
  toolCall,
  onPreviewImage,
}: {
  toolCall: ToolCallState;
  onPreviewImage: (src: string) => void;
}) {
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const prevStatusRef = useRef(toolCall.status);

  const hasImages = Boolean(toolCall.images && toolCall.images.length > 0);
  const shouldAutoExpand =
    toolCall.name !== 'ask_user' &&
    (toolCall.status === 'error' ||
      hasImages ||
      (toolCall.status === 'running' && Boolean(toolCall.outputText)));

  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = toolCall.status;
    if (prev === 'running' && toolCall.status === 'done' && !hasImages && userExpanded === null) {
      setUserExpanded(false);
    }
  }, [toolCall.status, hasImages, userExpanded]);

  const expanded = userExpanded !== null ? userExpanded : shouldAutoExpand;
  const { title, detail, icon } = formatToolDisplay(toolCall);

  return (
    <div
      className={`agent-tool-card status-${toolCall.status}`}
      data-agent-tool-card={toolCall.name}
      title={`${toolCall.name}${detail ? ` · ${detail}` : ''}`}
    >
      <button
        type="button"
        className="agent-tool-head"
        onClick={() => setUserExpanded((cur) => !(cur !== null ? cur : shouldAutoExpand))}
      >
        <Icon name={icon} size={12} />
        <span className="agent-tool-name">{title}</span>
        {detail && <span className="agent-tool-args">{detail}</span>}
        <span className="spacer" />
        {typeof toolCall.durationMs === 'number' && (
          <span className="agent-tool-dur">{formatDuration(toolCall.durationMs)}</span>
        )}
        <span className={`agent-tool-status status-${toolCall.status}`}>{toolStatusLabel(toolCall.status)}</span>
        <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={11} />
      </button>
      {expanded && (
        <div className="agent-tool-body">
          <div className="agent-tool-raw-id">{toolCall.name}</div>
          {toolCall.diffPreview && (
            <pre className="agent-tool-pre diff">{toolCall.diffPreview}</pre>
          )}
          {toolCall.outputText && (
            <pre className="agent-tool-pre">{toolCall.outputText}</pre>
          )}
          {toolCall.images && toolCall.images.length > 0 && (
            <div className="agent-tool-images">
              {toolCall.images.map((img, idx) => {
                const src = img.url || (img.data ? `data:${img.mimeType};base64,${img.data}` : '');
                if (!src) return null;
                return (
                  <img
                    key={idx}
                    src={src}
                    alt={img.alt ?? `${title} 预览 ${idx + 1}`}
                    className="agent-tool-img"
                    data-agent-tool-img=""
                    onClick={() => onPreviewImage(src)}
                  />
                );
              })}
            </div>
          )}
          {!toolCall.outputText && !toolCall.diffPreview && (!toolCall.images || toolCall.images.length === 0) && (
            <div className="agent-tool-empty">
              {Object.keys(toolCall.args ?? {}).length > 0 ? JSON.stringify(toolCall.args) : '无额外输出'}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

export const TextPartBlock = memo(function TextPartBlock({
  part,
  onPreviewImage,
}: {
  part: TextPart;
  onPreviewImage: (src: string) => void;
}) {
  if (!part.text) return null;
  return (
    <div className={`agent-text-part${part.status === 'streaming' ? ' streaming' : ''}`}>
      <SimpleMarkdown text={part.text} onPreviewImage={onPreviewImage} />
      {part.status === 'streaming' && <span className="agent-stream-cursor" aria-hidden="true" />}
    </div>
  );
});
