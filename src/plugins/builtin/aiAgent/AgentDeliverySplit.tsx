import { useEffect, useRef, useState } from 'react';
import type { AgentDelivery } from '../../../agent/types';
import { Icon } from '../../../ui/icons';

type ExplicitDelivery = Exclude<AgentDelivery, 'auto'>;

const OPTIONS: Array<{ id: ExplicitDelivery; label: string; hint: string; keys: string }> = [
  { id: 'queue', label: '加入队列', hint: '当前回复结束后自动发送', keys: 'Enter' },
  { id: 'steer', label: '引导当前任务', hint: '下一个工具间隙送达，不打断当前回复', keys: 'Alt+Enter' },
  { id: 'now', label: '立即发送', hint: '停止当前回复并立刻发送', keys: 'Ctrl+Enter' },
];

/**
 * 运行中的投递方式（借鉴 ZCode 的 queue / steer / send-now）：
 * 左半「排队」一键加入队列，右半箭头展开三种投递方式。仅在 AI 回复进行中出现。
 */
export function AgentDeliverySplit({
  disabled,
  onPick,
}: {
  disabled: boolean;
  onPick: (delivery: ExplicitDelivery) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  return (
    <div className="agent-split-btn" ref={rootRef} data-agent-delivery-split="">
      <button
        type="button"
        className="btn btn-primary agent-split-main"
        data-agent-queue-add=""
        disabled={disabled}
        title="加入队列：当前回复结束后自动发送（Enter）"
        onClick={() => onPick('queue')}
      >
        <Icon name="clock" size={11} />
        <span>排队</span>
      </button>
      <button
        type="button"
        className="btn btn-primary agent-split-caret"
        data-agent-delivery-menu-btn=""
        aria-label="选择投递方式"
        aria-expanded={open}
        disabled={disabled}
        title="更多投递方式：引导当前任务 / 立即发送"
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="chevronUp" size={11} />
      </button>
      {open && (
        <div className="agent-delivery-pop" data-agent-delivery-menu="" role="menu">
          {OPTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              className="agent-delivery-item"
              role="menuitem"
              data-agent-delivery-option={option.id}
              onClick={() => {
                setOpen(false);
                onPick(option.id);
              }}
            >
              <span className="agent-delivery-text">
                <span className="agent-delivery-label">{option.label}</span>
                <span className="agent-delivery-hint">{option.hint}</span>
              </span>
              <kbd className="agent-delivery-keys">{option.keys}</kbd>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
