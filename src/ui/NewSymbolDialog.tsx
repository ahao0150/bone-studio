/**
 * 新建元件（官方 `NewSymbolWindow`）。
 *
 * 官方类型有 **主舞台 / 骨架 / 影片剪辑 / 序列帧**（`界面文案表` 第 1137-1140 行）；
 * 本仓库只提供 **骨架 / 序列帧**：「主舞台 / 影片剪辑」依赖 舞台工程，不在范围内，选项不显示。
 * 名称冲突与空名提示沿用官方文案（`NewSymbolWindow.nameConflict` / `nameNull`）。
 */
import { useEffect, useState } from 'react';
import { Icon } from './icons';
import type { SymbolKind } from '../core/armatureEdit';

export interface NewSymbolDialogProps {
  /** 已有元件名（用于冲突提示；真正的去重由 core 的 uniqueArmatureName 做） */
  existing: string[];
  onCreate: (kind: SymbolKind, name: string) => void;
  onClose: () => void;
}

export function NewSymbolDialog({ existing, onCreate, onClose }: NewSymbolDialogProps) {
  const [kind, setKind] = useState<SymbolKind>('armature');
  const [name, setName] = useState('Symbol1');
  const [error, setError] = useState<string | null>(null);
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
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) { setError('元件名字不能为空！'); return; }
    if (existing.includes(trimmed)) { setError(`已经有相同名字的元件了！（会改成 ${trimmed}_1）`); }
    onCreate(kind, trimmed);
  };

  return (
    <div
      className="dialog-backdrop"
      data-new-symbol-dialog=""
      onClick={onClose}
      style={{ zIndex: 96 }}
    >
      <div onClick={stop} className="panel dialog-panel" style={{ width: 440 }}>
        <div className="panel-head">
          <Icon name="plus" size={13} />
          <span className="panel-title">新建元件</span>
          <span className="spacer" />
          <button className="head-btn" title="关闭" onClick={onClose}><Icon name="x" size={13} /></button>
        </div>
        <div className="dialog-body">
          <div className="dialog-row">
            <span className="dialog-row-label">类型</span>
            <div className="seg-control" style={{ width: 'fit-content' }}>
              <button className={'seg-btn' + (kind === 'armature' ? ' on' : '')} data-symbol-kind="armature" onClick={() => setKind('armature')}>骨架</button>
              <button className={'seg-btn' + (kind === 'sheet' ? ' on' : '')} data-symbol-kind="sheet" onClick={() => setKind('sheet')}>序列帧</button>
            </div>
          </div>
          <label className="dialog-row">
            <span className="dialog-row-label">元件名</span>
            <input
              className="dialog-input"
              data-symbol-name=""
              type="text"
              value={name}
              onChange={(event) => { setName(event.target.value); setError(null); }}
              onKeyDown={(event) => { if (event.key === 'Enter') submit(); }}
            />
          </label>
          {error && <span className="dialog-error" data-symbol-error="">{error}</span>}
        </div>
        <div className="dialog-foot">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn btn-primary" data-symbol-create="" onClick={submit}>创建</button>
        </div>
      </div>
    </div>
  );
}