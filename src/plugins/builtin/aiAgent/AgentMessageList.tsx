import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { formatAttachmentSize, getAttachmentExtLabel } from '../../../agent/attachments';
import { formatTokensPerSecond } from '../../../agent/tokenRate';
import type {
  AgentTokenRateEvent,
  ApprovalDecision,
  ChatAttachment,
  ChatMessage,
  MessageDelivery,
  MessagePart,
  PendingApproval,
  PendingAsk,
  ToolCallState,
} from '../../../agent/types';
import { Icon } from '../../../ui/icons';
import { TextPartBlock, ThinkingPartBlock, ToolCallCard } from './AgentTurnParts';
import { formatDuration, formatToolDisplay, normalizeMessageParts } from './streamParts';

/** 中途引导消息的送达状态文案（借鉴 ZCode：pending → guided / discarded） */
const DELIVERY_LABEL: Record<MessageDelivery['status'], string> = {
  pending: '等待引导当前任务…',
  guided: '已引导对话',
  discarded: '未送达（当前回复已结束）',
};

const STARTER_PROMPTS = [
  {
    title: '检查当前工程骨骼结构',
    prompt: '请列出当前工作区或已打开工程的骨架、骨骼层级、插槽与动画列表，并简述结构特点。',
  },
  {
    title: '制作待机呼吸动画',
    prompt: '请检查当前打开的角色工程，在合理命名下新建或优化一个 24 帧循环待机（idle）呼吸与微摆动画，并渲染首中末帧预览图检查。',
  },
  {
    title: '渲染并检查关键帧效果',
    prompt: '请调用 render_frame 渲染当前动画关键帧画面，查看后给出骨骼比例与动作改进建议。',
  },
  {
    title: '查看工作区目录与文件',
    prompt: '列出当前工作区根目录的工程文件与目录结构。',
  },
];

function ApprovalCard({
  approval,
  onApprove,
}: {
  approval: PendingApproval;
  onApprove: (approvalId: string, decision: ApprovalDecision) => void;
}) {
  return (
    <div className="agent-approval-card" data-agent-approval={approval.approvalId}>
      <div className="agent-approval-head">
        <Icon name="shield" size={13} />
        <span>请求执行权限</span>
        {approval.outOfWorkspace && <span className="agent-badge-warn">工作区外路径</span>}
      </div>
      <div className="agent-approval-summary">{approval.summary}</div>
      <pre className="agent-tool-pre">{JSON.stringify(approval.args, null, 2)}</pre>
      <div className="agent-approval-actions">
        <button
          type="button"
          className="btn btn-primary"
          data-agent-approve="once"
          onClick={() => onApprove(approval.approvalId, 'once')}
        >
          允许一次
        </button>
        <button
          type="button"
          className="btn"
          data-agent-approve="session"
          onClick={() => onApprove(approval.approvalId, 'session')}
        >
          本会话允许此类
        </button>
        <button
          type="button"
          className="btn btn-danger"
          data-agent-approve="deny"
          onClick={() => onApprove(approval.approvalId, 'deny')}
        >
          拒绝
        </button>
      </div>
    </div>
  );
}

function AskCard({
  ask,
  onAnswer,
}: {
  ask: PendingAsk;
  onAnswer: (askId: string, selected: string[], custom?: string, cancelled?: boolean) => void;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [custom, setCustom] = useState('');

  useEffect(() => {
    setPicked([]);
    setCustom('');
  }, [ask.askId]);

  const toggle = (label: string) => {
    setPicked((prev) => {
      if (ask.multiSelect) {
        return prev.includes(label) ? prev.filter((item) => item !== label) : [...prev, label];
      }
      return prev.includes(label) ? [] : [label];
    });
  };

  const submit = () => {
    const valueOf = (label: string) => ask.options.find((opt) => opt.label === label)?.value ?? label;
    const values = picked.map(valueOf);
    const trimmed = custom.trim();
    if (values.length === 0 && !trimmed) return;
    onAnswer(ask.askId, values, trimmed || undefined);
  };

  const canSubmit = picked.length > 0 || custom.trim().length > 0;

  return (
    <div className="agent-ask-card" data-agent-ask={ask.askId}>
      <div className="agent-ask-head">
        <Icon name="sparkle" size={13} />
        <span>{ask.header || '需要你确认'}</span>
        {ask.options.length > 0 && (
          <span className="agent-ask-badge">{ask.multiSelect ? '可多选' : '单选'}</span>
        )}
      </div>
      <div className="agent-ask-question">{ask.question}</div>

      {ask.options.length > 0 && (
        <div className="agent-ask-options">
          {ask.options.map((opt) => {
            const active = picked.includes(opt.label);
            return (
              <button
                key={opt.label}
                type="button"
                className={`agent-ask-option${active ? ' selected' : ''}`}
                data-ask-option={opt.label}
                onClick={() => toggle(opt.label)}
              >
                <span className={`agent-ask-marker${ask.multiSelect ? ' square' : ''}${active ? ' on' : ''}`} />
                <span className="agent-ask-option-text">
                  <span className="agent-ask-option-label">{opt.label}</span>
                  {opt.description && <span className="agent-ask-option-desc">{opt.description}</span>}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {ask.allowCustom && (
        <input
          className="agent-ask-custom"
          data-ask-custom=""
          value={custom}
          placeholder={ask.customHint || (ask.options.length > 0 ? '也可以补充你自己的答案' : '请输入你的答案')}
          onChange={(ev) => setCustom(ev.target.value)}
          onKeyDown={(ev) => {
            if (ev.key === 'Enter' && !ev.nativeEvent.isComposing) {
              ev.preventDefault();
              submit();
            }
          }}
        />
      )}

      <div className="agent-ask-actions">
        <button
          type="button"
          className="btn btn-primary"
          data-agent-ask-submit={ask.askId}
          disabled={!canSubmit}
          onClick={submit}
        >
          提交
        </button>
        <button
          type="button"
          className="btn"
          data-agent-ask-skip={ask.askId}
          onClick={() => onAnswer(ask.askId, [], undefined, true)}
        >
          跳过（让 AI 自行决定）
        </button>
      </div>
    </div>
  );
}

function renderOrderedParts(
  msg: ChatMessage,
  onPreviewImage: (src: string) => void,
): ReactNode[] {
  const parts = normalizeMessageParts(msg);
  const toolById = new Map<string, ToolCallState>((msg.toolCalls ?? []).map((t) => [t.id, t]));
  const rendered: ReactNode[] = [];
  let stepBatch: MessagePart[] = [];

  const flushStepBatch = (keySeed: string) => {
    if (stepBatch.length === 0) return;
    const items = stepBatch;
    stepBatch = [];
    rendered.push(
      <div key={keySeed} className="agent-step-group" data-agent-step-group="">
        {items.map((part) => {
          if (part.type === 'thinking') {
            return <ThinkingPartBlock key={part.id} part={part} />;
          }
          if (part.type === 'tool') {
            const tc = toolById.get(part.toolCallId);
            return tc ? <ToolCallCard key={tc.id} toolCall={tc} onPreviewImage={onPreviewImage} /> : null;
          }
          return null;
        })}
      </div>,
    );
  };

  parts.forEach((part, idx) => {
    if (part.type === 'thinking' || part.type === 'tool') {
      stepBatch.push(part);
    } else {
      flushStepBatch(`steps_${idx}`);
      rendered.push(<TextPartBlock key={part.id} part={part} onPreviewImage={onPreviewImage} />);
    }
  });
  flushStepBatch('steps_tail');
  return rendered;
}

function resolveRunningStageLabel(msg: ChatMessage): string {
  const parts = normalizeMessageParts(msg);
  const last = parts[parts.length - 1];
  if (last?.type === 'thinking' && last.status === 'streaming') return '正在深度思考…';
  if (last?.type === 'tool') {
    const tc = (msg.toolCalls ?? []).find((t) => t.id === last.toolCallId);
    if (tc && tc.status === 'running') {
      return `正在执行 ${formatToolDisplay(tc).title}…`;
    }
    return '正在汇总工具结果…';
  }
  if (last?.type === 'text' && last.status === 'streaming') return '正在生成回复…';
  return '正在思考与生成…';
}

/** 最后一个分段仍在流式输出（思考或正文）时才展示实时速度；工具执行等阶段的读数已经过期 */
function isStreamingOutput(msg: ChatMessage): boolean {
  const parts = normalizeMessageParts(msg);
  const last = parts[parts.length - 1];
  return Boolean(last && (last.type === 'thinking' || last.type === 'text') && last.status === 'streaming');
}

/** 回复结束后的用量行：累计 token、本轮输出速度与纯生成时长 */
function usageLine(msg: ChatMessage): string | null {
  const parts: string[] = [];
  if (msg.usage && msg.usage.totalTokens > 0) {
    parts.push(`Tokens: ${msg.usage.input} in / ${msg.usage.output} out`);
  }
  if (msg.stats) {
    parts.push(`${formatTokensPerSecond(msg.stats.tokensPerSecond)} tok/s${msg.stats.estimated ? '（估算）' : ''}`);
    parts.push(`生成 ${formatDuration(msg.stats.generationMs)}`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

export interface AgentMessageListProps {
  sessionId: string | null;
  messages: ChatMessage[];
  isRunning: boolean;
  pendingApproval: PendingApproval | null;
  pendingAsk: PendingAsk | null;
  chatError: string | null;
  mcpConnectedCount: number;
  hasApiKey: boolean;
  /** 最近一次输出速度读数；只在流式输出阶段用于状态行 */
  tokenRate: AgentTokenRateEvent | null;
  onPickStarter: (prompt: string) => void;
  onOpenSettings: (tab?: 'models' | 'mcp' | 'prompt') => void;
  onApprove: (approvalId: string, decision: ApprovalDecision) => void;
  onAnswerAsk: (askId: string, selected: string[], custom?: string, cancelled?: boolean) => void;
}

export function AgentMessageList({
  sessionId,
  messages,
  isRunning,
  pendingApproval,
  pendingAsk,
  chatError,
  mcpConnectedCount,
  hasApiKey,
  tokenRate,
  onPickStarter,
  onOpenSettings,
  onApprove,
  onAnswerAsk,
}: AgentMessageListProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  // 贴底跟随：只有用户主动向上滚动离开底部时才解除跟随，内容增长引发的滞后不抢回用户状态也不误解绑
  const stickRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const [showJump, setShowJump] = useState(false);
  const [hasNew, setHasNew] = useState(false);

  const syncBottom = useCallback((el: HTMLDivElement) => {
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const prevTop = lastScrollTopRef.current;
    lastScrollTopRef.current = el.scrollTop;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 48;
    if (atBottom) {
      stickRef.current = true;
      setShowJump(false);
      setHasNew(false);
    } else if (el.scrollTop < prevTop - 2) {
      stickRef.current = false;
      setShowJump(true);
    }
  }, []);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = true;
    setShowJump(false);
    setHasNew(false);
    syncBottom(el);
    window.requestAnimationFrame(() => {
      if (stickRef.current && scrollRef.current) syncBottom(scrollRef.current);
    });
  }, [syncBottom]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (!stickRef.current) {
      setHasNew(true);
      return;
    }
    syncBottom(el);
  }, [messages, isRunning, chatError, syncBottom]);

  useEffect(() => {
    const content = contentRef.current;
    const el = scrollRef.current;
    if (!content || !el) return;
    const observer = new ResizeObserver(() => {
      if (!stickRef.current) {
        setHasNew(true);
        return;
      }
      syncBottom(el);
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [syncBottom]);

  const lastMessage = messages[messages.length - 1];
  useEffect(() => {
    if (lastMessage?.role === 'user') scrollToBottom();
  }, [lastMessage?.id, lastMessage?.role, scrollToBottom]);

  useEffect(() => {
    if (pendingAsk || pendingApproval) scrollToBottom();
  }, [pendingAsk?.askId, pendingApproval?.approvalId, scrollToBottom]);

  useEffect(() => {
    stickRef.current = true;
    setShowJump(false);
    setHasNew(false);
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [sessionId]);

  return (
    <div className={`agent-messages-wrap${showJump ? ' has-jump' : ''}`}>
      <div className="agent-messages" ref={scrollRef} onScroll={handleScroll} data-agent-messages="">
        <div className="agent-message-stack" ref={contentRef}>
          {messages.length === 0 && (
            <div className="agent-empty" data-agent-empty="">
              <div className="agent-empty-hero">
                <div className="agent-empty-icon">
                  <Icon name="sparkle" size={18} />
                </div>
                <div className="agent-empty-title">BoneStudio AI 助手</div>
                <div className="agent-empty-desc">
                  支持大模型对话、BoneStudio MCP 骨骼操控、文件读写与终端执行（已连 {mcpConnectedCount} 个 MCP 服务）。
                </div>
                {!hasApiKey && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    data-agent-goto-model-config=""
                    onClick={() => onOpenSettings('models')}
                  >
                    <Icon name="settings" size={12} />
                    <span>先配置模型 / API Key</span>
                  </button>
                )}
              </div>
              <div className="agent-starters">
                {STARTER_PROMPTS.map((item, idx) => (
                  <button
                    key={idx}
                    type="button"
                    className="agent-starter-btn"
                    data-agent-starter={String(idx)}
                    onClick={() => onPickStarter(item.prompt)}
                  >
                    <span className="agent-starter-title">{item.title}</span>
                    <span className="agent-starter-sub">{item.prompt}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg, msgIdx) => {
            const isLastRunning = isRunning && msgIdx === messages.length - 1 && msg.role === 'assistant';
            const liveRate = isLastRunning
              && tokenRate?.phase === 'streaming'
              && tokenRate.messageId === msg.id
              && isStreamingOutput(msg)
              ? tokenRate
              : null;
            const usageText = msg.role === 'assistant' ? usageLine(msg) : null;
            return (
              <div
                key={msg.id}
                className={`agent-msg role-${msg.role}`}
                data-agent-msg={msg.role}
              >
                {msg.role === 'user' ? (
                  <div className="agent-user-bubble">
                    {(() => {
                      const imgAtts = (msg.attachments ?? []).filter(
                        (a): a is Extract<ChatAttachment, { kind: 'image' }> => a.kind === 'image' && Boolean(a.data),
                      );
                      const fileAtts = (msg.attachments ?? []).filter(
                        (a): a is Extract<ChatAttachment, { kind: 'text' | 'file' }> => a.kind === 'text' || a.kind === 'file',
                      );
                      return (
                        <>
                          {imgAtts.length > 0 && (
                            <div className="agent-user-images">
                              {imgAtts.map((att, idx) => {
                                const src = `data:${att.mimeType};base64,${att.data}`;
                                return (
                                  <img
                                    key={idx}
                                    src={src}
                                    alt={att.name ?? '附件图片'}
                                    title={att.path ? `${att.name ?? '附件图片'}\n${att.path}` : (att.name ?? '附件图片')}
                                    className="agent-user-img"
                                    onClick={() => setLightboxSrc(src)}
                                  />
                                );
                              })}
                            </div>
                          )}
                          {fileAtts.length > 0 && (
                            <div className="agent-user-files">
                              {fileAtts.map((att, idx) => (
                                <span
                                  key={idx}
                                  className={`agent-user-file-chip kind-${att.kind}`}
                                  data-agent-user-file={att.kind}
                                  title={[att.name, formatAttachmentSize(att.size), att.path ?? ''].filter(Boolean).join('\n')}
                                >
                                  <Icon name="file" size={11} />
                                  <span className="agent-user-file-name">{att.name}</span>
                                  <span className="agent-user-file-tag">
                                    {att.kind === 'text' ? '文本' : getAttachmentExtLabel(att.name)}
                                  </span>
                                </span>
                              ))}
                            </div>
                          )}
                        </>
                      );
                    })()}
                    {msg.text && <div className="agent-user-text">{msg.text}</div>}
                  </div>
                ) : null}
                {/* 中途引导的送达状态：气泡下方的小字徽标 */}
                {msg.role === 'user' && msg.delivery?.kind === 'steer' && (
                  <div
                    className={`agent-delivery status-${msg.delivery.status}`}
                    data-agent-msg-delivery={msg.delivery.status}
                  >
                    <Icon name={msg.delivery.status === 'pending' ? 'clock' : msg.delivery.status === 'guided' ? 'check' : 'alert'} size={10} />
                    <span>{DELIVERY_LABEL[msg.delivery.status]}</span>
                  </div>
                )}
                {msg.role === 'assistant' && (
                  <div className="agent-assistant-turn">
                    {renderOrderedParts(msg, setLightboxSrc)}

                    {isLastRunning && !pendingAsk && !pendingApproval && (
                      <div className="agent-typing" data-agent-stage-status="">
                        <span className="agent-dot-pulse" />
                        <span>{resolveRunningStageLabel(msg)}</span>
                        {liveRate && (
                          <span
                            className="agent-rate"
                            data-agent-token-rate=""
                            data-rate-phase="streaming"
                            title={`实时输出速度（估算，已输出约 ${liveRate.estimatedTokens} token）`}
                          >
                            ≈ {formatTokensPerSecond(liveRate.tokensPerSecond)} tok/s
                          </span>
                        )}
                      </div>
                    )}

                    {msg.error && (
                      <div className="agent-inline-error" data-agent-msg-error="">
                        <Icon name="alert" size={12} />
                        <span>{msg.error}</span>
                      </div>
                    )}

                    {!isLastRunning && usageText && (
                      <div className="agent-usage-line" data-agent-usage-line="">
                        {usageText}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {pendingAsk && (
            <AskCard ask={pendingAsk} onAnswer={onAnswerAsk} />
          )}

          {pendingApproval && (
            <ApprovalCard approval={pendingApproval} onApprove={onApprove} />
          )}

          {chatError && (
            <div className="agent-inline-error" data-agent-chat-error="">
              <Icon name="alert" size={12} />
              <span>{chatError}</span>
            </div>
          )}
        </div>
      </div>

      {showJump && (
        <button
          type="button"
          className="agent-jump-bottom"
          data-agent-jump-bottom=""
          title="回到最新消息"
          onClick={scrollToBottom}
        >
          <Icon name="arrowDown" size={11} />
          <span>{hasNew ? '有新内容，回到底部' : '回到底部'}</span>
        </button>
      )}

      {lightboxSrc && (
        <div className="dialog-backdrop" style={{ zIndex: 160 }} onClick={() => setLightboxSrc(null)}>
          <div className="agent-lightbox" onClick={(e) => e.stopPropagation()}>
            <img src={lightboxSrc} alt="放大预览" />
            <button type="button" className="btn" onClick={() => setLightboxSrc(null)}>关闭预览</button>
          </div>
        </div>
      )}
    </div>
  );
}
