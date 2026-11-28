/**
 * 通用输入弹框（替代浏览器原生 `window.prompt`）。
 *
 * 与 `ConfirmDialog`、`RenameDialog`、`NewSymbolDialog` 共享 Obsidian Studio 弹窗壳体，
 * 支持自动聚焦全选、Enter 提交、Escape 取消及实时输入校验。
 */
import { useEffect, useRef, useState } from 'react';
import { Icon, type IconName } from './icons';

export interface PromptRequest {
  title: string;
  message?: string;
  placeholder?: string;
  defaultValue: string;
  confirmLabel?: string;
  cancelLabel?: string;
  icon?: IconName;
  validate?: (value: string) => string | null;
  onSubmit: (value: string) => void;
  onCancel?: () => void;
}

export interface PromptDialogProps {
  title: string;
  message?: string;
  placeholder?: string;
  defaultValue: string;
  confirmLabel?: string;
  cancelLabel?: string;
  icon?: IconName;
  validate?: (value: string) => string | null;
  onSubmit: (value: string) => void;
  onClose: () => void;
}

/** 校验工作区工程名（与 `tools/projectAdminPlugin.ts#cleanProjectName` 对齐）。 */
export function validateWorkspaceProjectName(raw: string): string | null {
  const name = raw.trim();
  if (!name) return '工程名称不能为空';
  if (name.length > 120) return '工程名称不能超过 120 个字符';
  if (name.startsWith('.')) return '工程名称不能以点号（.）开头';
  if (/[. ]$/.test(name)) return '工程名称不能以点号（.）或空格结尾';
  if (!/^[\w.-]+$/.test(name)) return '仅支持英文、数字、下划线（_）、点（.）和连字符（-）';
  return null;
}

/** 校验导出/另存为文件名（不含扩展名）。 */
export function validateFileBaseName(raw: string): string | null {
  const name = raw.trim();
  if (!name) return '文件名不能为空';
  if (name.length > 120) return '文件名不能超过 120 个字符';
  if (/[\\/:*?"<>|]/.test(name)) return '文件名不能包含 \\ / : * ? " < > |';
  if (/[. ]$/.test(name)) return '文件名不能以点号（.）或空格结尾';
  return null;
}

export function PromptDialog({
  title,
  message,
  placeholder,
  defaultValue,
  confirmLabel = '确定',
  cancelLabel = '取消',
  icon = 'save',
  validate,
  onSubmit,
  onClose,
}: PromptDialogProps) {
  const [value, setValue] = useState(defaultValue);
  const [touched, setTouched] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, []);

  const trimmed = value.trim();
  const error = validate ? validate(value) : (trimmed ? null : '名称不能为空');
  const showError = Boolean(error) && (touched || value !== defaultValue || trimmed.length > 0);
  const canSubmit = !error && trimmed.length > 0;

  const submit = () => {
    if (!canSubmit) {
      setTouched(true);
      return;
    }
    onSubmit(trimmed);
  };

  return (
    <div
      className="dialog-backdrop prompt-dialog"
      data-prompt-dialog=""
      onClick={onClose}
    >
      <div
        className="panel dialog-panel prompt-panel"
        role="dialog"
        aria-modal="true"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="panel-head">
          <Icon name={icon} size={13} />
          <span className="panel-title" data-prompt-title="">{title}</span>
          <span className="spacer" />
          <button type="button" className="head-btn" data-prompt-close="" title="关闭" onClick={onClose}>
            <Icon name="x" size={13} />
          </button>
        </div>
        <div className="dialog-body">
          {message && <span className="dialog-note prompt-message" data-prompt-message="">{message}</span>}
          <input
            ref={inputRef}
            className="dialog-input"
            data-prompt-input=""
            type="text"
            autoFocus
            placeholder={placeholder}
            value={value}
            onChange={(event) => { setTouched(true); setValue(event.target.value); }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                submit();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                onClose();
              }
            }}
          />
          {showError && <span className="dialog-error" data-prompt-error="">{error}</span>}
        </div>
        <div className="dialog-foot">
          <button type="button" className="btn" data-prompt-cancel="" onClick={onClose}>{cancelLabel}</button>
          <button
            type="button"
            className="btn btn-primary"
            data-prompt-ok=""
            disabled={!canSubmit}
            onClick={submit}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
