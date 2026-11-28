/**
 * 通用二次确认弹框（删除、重置、覆盖等破坏性或高风险操作）。
 *
 * 统一使用 Obsidian Studio 弹窗壳体（`.dialog-backdrop` + `.panel.dialog-panel` +
 * `.panel-head` + `.dialog-body` + `.dialog-foot`），保留 `data-confirm-*` 钩子兼容既有端到端脚本。
 */
import { Icon } from './icons';

export type ConfirmTone = 'primary' | 'danger' | 'warn';

export interface ConfirmRequest {
  /** 面板标题，例如「删除动画」 */
  title: string;
  /** 正文提示，写清删的是什么、会连带什么 */
  message: string;
  /** 确认按钮文案（默认「确定」） */
  confirmLabel?: string;
  /** 取消按钮文案（默认「取消」） */
  cancelLabel?: string;
  /** 语义色调：danger 用红色主按钮 + 垃圾桶图标，warn 用警告图标，primary 用默认强调色 */
  tone?: ConfirmTone;
  onConfirm: () => void;
  onCancel?: () => void;
}

export interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: ConfirmTone;
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = '确定',
  cancelLabel = '取消',
  tone = 'primary',
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const iconName = tone === 'danger' ? 'trash' : tone === 'warn' ? 'alert' : 'info';
  return (
    <div
      className="dialog-backdrop confirm-dialog"
      data-confirm-dialog=""
      data-confirm-tone={tone}
      onClick={onClose}
    >
      <div
        className="panel dialog-panel confirm-panel"
        role="alertdialog"
        aria-modal="true"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="panel-head">
          <Icon name={iconName} size={13} className={`confirm-head-icon ${tone}`} />
          <span className="panel-title" data-confirm-title="">{title}</span>
          <span className="spacer" />
          <button type="button" className="head-btn" data-confirm-close="" title="关闭" onClick={onClose}>
            <Icon name="x" size={13} />
          </button>
        </div>
        <div className="dialog-body">
          <div className="confirm-message" data-confirm-message="">{message}</div>
        </div>
        <div className="dialog-foot">
          <button type="button" className="btn" data-confirm-cancel="" onClick={onClose}>{cancelLabel}</button>
          <button
            type="button"
            className={tone === 'danger' ? 'btn btn-danger' : 'btn btn-primary'}
            data-confirm-ok=""
            autoFocus
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
