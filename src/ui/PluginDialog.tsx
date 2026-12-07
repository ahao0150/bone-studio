/**
 * 插件管理对话框（官方 `Menu.Help.Plugin`「插件管理...」/ `Plugin.Title`「插件管理」）。
 *
 * 界面沿用官方那份**语义**（已安装数量 / 选择插件 / 开启·禁用 / 卸载），但清单与加载方式
 * 按新编辑器架构走：插件是 ESM 模块（`entry` URL 或导入时保存的单文件 `source`），
 * 导出 `activate(api)`。本组件**无状态** —— 安装 / 启停 / 卸载都交给 App 动 `localStorage`，
 * 便于端到端断言。
 */
import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons';
import { ACCEPT_PLUGIN } from './fileTypes';
import type { PluginManifest } from '../plugins/registry';

export interface PluginDialogProps {
  plugins: PluginManifest[];
  onInstallFile: (file: File) => void;
  onInstallUrl: (url: string) => void;
  onToggle: (id: string, enabled: boolean) => void;
  onRemove: (id: string) => void;
  onRun: (plugin: PluginManifest) => void;
  onOpenPanel?: (plugin: PluginManifest) => void;
  onClose: () => void;
}

const COLUMNS = 'minmax(0, 1fr) 62px 88px 66px 176px';

export function PluginDialog({
  plugins, onInstallFile, onInstallUrl, onToggle, onRemove, onRun, onOpenPanel, onClose,
}: PluginDialogProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState('');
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
  const installUrl = () => {
    const value = url.trim();
    if (value === '') return;
    onInstallUrl(value);
    setUrl('');
  };
  return (
    <div
      className="dialog-backdrop"
      data-plugin-dialog=""
      onClick={onClose}
      style={{ zIndex: 95 }}
    >
      <div onClick={stop} className="panel dialog-panel" style={{ width: 700 }}>
        <div className="panel-head">
          <Icon name="layers" size={13} />
          <span className="panel-title">插件管理</span>
          <span className="spacer" />
          <span className="muted" style={{ fontSize: 11 }} data-plugin-count={plugins.length}>已安装插件 {plugins.length} 款</span>
          <button className="head-btn" title="关闭" onClick={onClose}><Icon name="x" size={13} /></button>
        </div>
        <div className="dialog-body">
          <div className="row" style={{ gap: 8, alignItems: 'center' }}>
            <button className="btn" data-plugin-pick="" onClick={() => fileRef.current?.click()}>选择插件...</button>
            <input
              ref={fileRef}
              type="file"
              accept={ACCEPT_PLUGIN}
              data-plugin-file=""
              style={{ display: 'none' }}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) onInstallFile(file);
                event.target.value = '';
              }}
            />
            <input
              type="text"
              className="dialog-input url-input"
              data-plugin-url=""
              placeholder="或粘贴插件模块 URL（ESM）"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') installUrl(); }}
              style={{ flex: 1, minWidth: 180 }}
            />
            <button className="btn btn-primary" data-plugin-install-url="" disabled={url.trim() === ''} onClick={installUrl}>从 URL 安装</button>
          </div>
          <span className="dialog-note">
            插件是 ESM 模块，导出 <code>activate(api)</code>；用 <code>api.registerCapability()</code> 注册能力
            （只产出命令，编辑器审阅后应用 → 可撤销）。插件与编辑器同源运行，不是沙箱，只装可信插件。
          </span>
          <div className="plugin-table">
            <div className="table-head" style={{ gridTemplateColumns: COLUMNS }}>
              <span>名称</span><span>版本</span><span>作者</span><span>状态</span><span>操作</span>
            </div>
            {plugins.map((plugin) => (
              <div
                key={plugin.id}
                className="table-row"
                data-plugin-row={plugin.id}
                style={{ gridTemplateColumns: COLUMNS }}
                title={plugin.description ?? plugin.entry ?? ''}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{plugin.name}</span>
                  {plugin.builtin && <span className="agent-badge-builtin">内置</span>}
                </span>
                <span className="muted">{plugin.version ?? '-'}</span>
                <span className="muted">{plugin.author ?? '-'}</span>
                <span className="muted" data-plugin-status={plugin.id}>{plugin.enabled === false ? '已禁用' : '已启用'}</span>
                <span className="row" style={{ gap: 4 }}>
                  {plugin.kind === 'panel' ? (
                    <button
                      className="chip"
                      data-plugin-open-panel={plugin.id}
                      disabled={plugin.enabled === false}
                      onClick={() => { onOpenPanel?.(plugin); onClose(); }}
                    >
                      打开面板
                    </button>
                  ) : (
                    <button className="chip" data-plugin-run={plugin.id} disabled={plugin.enabled === false} onClick={() => onRun(plugin)}>运行</button>
                  )}
                  <button className="chip" data-plugin-toggle={plugin.id} onClick={() => onToggle(plugin.id, plugin.enabled === false)}>
                    {plugin.enabled === false ? '开启' : '禁用'}
                  </button>
                  {!plugin.builtin && (
                    <button className="chip" data-plugin-remove={plugin.id} onClick={() => onRemove(plugin.id)}>卸载</button>
                  )}
                </span>
              </div>
            ))}
            {plugins.length === 0 && (
              <div className="dialog-note" style={{ padding: '14px 12px', textAlign: 'center', background: 'var(--bg-sunken)' }}>
                还没有安装插件 —— 用「选择插件...」导入清单 JSON / 单文件 .js，或粘贴模块 URL
              </div>
            )}
          </div>
        </div>
        <div className="dialog-foot">
          <button className="btn" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}