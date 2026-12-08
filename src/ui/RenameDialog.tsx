/**
 * 骨骼、插槽和动画共用的重命名输入窗。
 */
import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons';

const renameKinds = {
  bone: { label: '骨骼', icon: 'bone' },
  slot: { label: '插槽', icon: 'layers' },
  animation: { label: '动画', icon: 'play' },
} as const;

export interface RenameDialogProps {
  kind: keyof typeof renameKinds;
  /** 当前名字：预填并全选，方便直接覆盖输入 */
  current: string;
  /** 同类其它对象的现有名字，用于即时查重 */
  taken?: string[];
  onSubmit: (next: string) => void;
  onClose: () => void;
}

export function RenameDialog({ kind, current, taken = [], onSubmit, onClose }: RenameDialogProps) {
  const { label, icon } = renameKinds[kind];
  const [name, setName] = useState(current);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // 打开就聚焦并全选原名：官方窗口也是预填当前名字，直接敲字即覆盖。
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const trimmed = name.trim();
  const empty = trimmed.length === 0;
  const unchanged = trimmed === current;
  const conflict = !empty && !unchanged && taken.includes(trimmed);
  const canSubmit = !empty && !unchanged && !conflict;

  // Enter：名字合法就提交；没改名字等于确认原名，直接关掉；空名 / 撞名则原地不动。
  const submit = () => {
    if (canSubmit) { onSubmit(trimmed); return; }
    if (unchanged) onClose();
  };
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

  return (
    <div
      className="dialog-backdrop rename-dialog"
      data-rename-dialog=""
      data-rename-kind={kind}
      onClick={onClose}
      style={{ zIndex: 97 }}
    >
      <div onClick={stop} className="panel dialog-panel rename-panel">
        <div className="panel-head">
          <Icon name={icon} size={13} />
          <span className="panel-title">重新命名</span>
          <span className="spacer" />
          <span className="muted" style={{ fontSize: 11 }}>{label}</span>
          <button type="button" className="head-btn" data-rename-close="" title="关闭" onClick={onClose}><Icon name="x" size={13} /></button>
        </div>
        <div className="dialog-body rename-body">
          <span className="dialog-note" data-rename-hint="">请输入新的名字</span>
          <input
            ref={inputRef}
            className="dialog-input"
            data-rename-input=""
            type="text"
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') submit();
              if (event.key === 'Escape') onClose();
            }}
          />
          {conflict && <span className="dialog-error rename-error" data-rename-error="">已经有同名的{label}了！</span>}
        </div>
        <div className="dialog-foot">
          <button type="button" className="btn" data-rename-cancel="" onClick={onClose}>取消</button>
          <button type="button" className="btn btn-primary" data-rename-ok="" disabled={!canSubmit} onClick={() => onSubmit(trimmed)}>确定</button>
        </div>
      </div>
    </div>
  );
}
