/**
 * 偏好设置弹窗（常规与界面 / 快捷键 / 语言与离线）。
 */
import { useEffect, useMemo, useState } from 'react';
import type { StudioSettings, ThemePreference } from '../core/project/settings';
import { DEFAULT_HOTKEYS, bindingOf, findConflict, labelOf, normalizeKey } from '../core/hotkeys';
import { LOCALES, t, type Locale } from '../i18n';
import { Icon } from './icons';

type SettingsTab = 'general' | 'hotkeys' | 'locale';

/** 主题三选项：跟随系统 / 固定深色 / 固定浅色（顺序即界面顺序） */
const THEME_OPTIONS: ReadonlyArray<{ value: ThemePreference; label: string; hint: string }> = [
  { value: 'system', label: '跟随系统', hint: '随系统亮暗自动切换主题' },
  { value: 'dark', label: '深色', hint: '固定使用专业深色工具风' },
  { value: 'light', label: '浅色', hint: '固定使用浅色扁平效率风' },
];

function formatKeyLabel(keys: string): string {
  if (!keys) return '未设置';
  return keys
    .split('+')
    .map((part) => (part === 'space' ? 'Space' : part.length === 1 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1)))
    .join(' + ');
}

function ToggleSwitch({
  checked,
  onChange,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
}) {
  return (
    <label className="settings-switch">
      <input
        type="checkbox"
        aria-label={ariaLabel}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="settings-switch-track" aria-hidden="true" />
    </label>
  );
}

export function SettingsDialog({
  settings, onChange, onReset, onClose,
  hotkeys, onHotkeyChange, onHotkeyReset, onHotkeyResetAll, locale, onLocaleChange,
}: {
  settings: StudioSettings;
  onChange: (patch: Partial<StudioSettings>) => void;
  onReset: () => void;
  onClose: () => void;
  hotkeys: Record<string, string>;
  onHotkeyChange: (id: string, keys: string) => void;
  onHotkeyReset: (id: string) => void;
  onHotkeyResetAll: () => void;
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
}) {
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  const [tab, setTab] = useState<SettingsTab>('general');
  const [capturing, setCapturing] = useState<string | null>(null);
  const [hotkeyQuery, setHotkeyQuery] = useState('');

  useEffect(() => {
    if (capturing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [capturing, onClose]);

  useEffect(() => {
    if (!capturing) return;
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') { setCapturing(null); return; }
      const keys = normalizeKey(event);
      if (!keys) return;
      onHotkeyChange(capturing, keys);
      setCapturing(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [capturing, onHotkeyChange]);

  const filteredHotkeys = useMemo(() => {
    const q = hotkeyQuery.trim().toLowerCase();
    if (!q) return DEFAULT_HOTKEYS;
    return DEFAULT_HOTKEYS.filter((action) => {
      const keys = bindingOf(action.id, hotkeys);
      return (
        t(action.label).toLowerCase().includes(q)
        || action.label.toLowerCase().includes(q)
        || keys.toLowerCase().includes(q)
        || formatKeyLabel(keys).toLowerCase().includes(q)
      );
    });
  }, [hotkeyQuery, hotkeys]);

  const navItems: Array<{ id: SettingsTab; icon: string; label: string }> = [
    { id: 'general', icon: 'control', label: '常规与界面' },
    { id: 'hotkeys', icon: 'key', label: t('快捷键') },
    { id: 'locale', icon: 'info', label: '语言与离线' },
  ];

  return (
    <div
      className="dialog-backdrop"
      data-settings-dialog=""
      onClick={onClose}
      style={{ zIndex: 90 }}
    >
      <div onClick={stop} className="panel dialog-panel settings-dialog-panel">
        <div className="panel-head">
          <Icon name="menu" size={13} />
          <span className="panel-title">{t('偏好设置')}</span>
          <span className="spacer" />
          <button className="head-btn" title={t('完成')} onClick={onClose}><Icon name="x" size={13} /></button>
        </div>

        <div className="settings-shell">
          <nav className="settings-nav" aria-label={t('偏好设置')}>
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`settings-nav-item${tab === item.id ? ' on' : ''}`}
                data-settings-nav={item.id}
                onClick={() => { setCapturing(null); setTab(item.id); }}
              >
                <Icon name={item.icon} size={14} />
                <span>{item.label}</span>
              </button>
            ))}
          </nav>

          <div className={`settings-content${tab === 'hotkeys' ? ' is-hotkeys' : ''}`}>
            {tab === 'general' && (
              <div className="settings-pane">
                <section className="settings-sec">
                  <div className="settings-sec-title">{t('常规')}</div>
                  <div className="settings-item">
                    <div className="settings-item-text">
                      <span className="settings-item-title">{t('删除确认提示')}</span>
                      <span className="settings-item-desc">删除骨骼、插槽或动画前弹出确认对话框</span>
                    </div>
                    <ToggleSwitch
                      ariaLabel={t('删除确认提示')}
                      checked={settings.deleteConfirmation}
                      onChange={(next) => onChange({ deleteConfirmation: next })}
                    />
                  </div>
                  <div className="settings-item">
                    <div className="settings-item-text">
                      <span className="settings-item-title">{t('图片平滑显示')}</span>
                      <span className="settings-item-desc">开启后使用线性过滤，关闭则保持像素锐利</span>
                    </div>
                    <ToggleSwitch
                      ariaLabel={t('图片平滑显示')}
                      checked={settings.imageSmooth}
                      onChange={(next) => onChange({ imageSmooth: next })}
                    />
                  </div>
                </section>

                <hr className="settings-divider" />

                <section className="settings-sec">
                  <div className="settings-sec-title">{t('渲染')}</div>
                  <div className="settings-item">
                    <div className="settings-item-text">
                      <span className="settings-item-title">{t('GPU 加速')}</span>
                      <span className="settings-item-desc">自动优先 WebGPU，不支持时回退 WebGL；改后舞台重建</span>
                    </div>
                    <select
                      className="dialog-input"
                      data-renderer-select=""
                      value={settings.rendererPreference}
                      onChange={(event) => onChange({ rendererPreference: event.target.value as StudioSettings['rendererPreference'] })}
                      style={{ width: 130 }}
                    >
                      <option value="auto">自动</option>
                      <option value="webgpu">WebGPU</option>
                      <option value="webgl">WebGL</option>
                    </select>
                  </div>
                  <div className="settings-item">
                    <div className="settings-item-text">
                      <span className="settings-item-title">{t('高性能渲染')}</span>
                      <span className="settings-item-desc">关闭抗锯齿、像素比封顶 1.5、独显优先：大骨架动画优先帧率</span>
                    </div>
                    <ToggleSwitch
                      ariaLabel={t('高性能渲染')}
                      checked={settings.highPerformance}
                      onChange={(next) => onChange({ highPerformance: next })}
                    />
                  </div>
                </section>

                <hr className="settings-divider" />

                <section className="settings-sec">
                  <div className="settings-sec-title">{t('界面')}</div>
                  <div className="settings-item">
                    <div className="settings-item-text">
                      <span className="settings-item-title">{t('界面主题')}</span>
                      <span className="settings-item-desc">跟随系统亮暗，或固定深色 / 浅色主题</span>
                    </div>
                    <div
                      className="seg-control"
                      data-theme-select=""
                      role="group"
                      aria-label={t('界面主题')}
                    >
                      {THEME_OPTIONS.map((option) => {
                        const active = settings.theme === option.value;
                        return (
                          <button
                            key={option.value}
                            type="button"
                            className={`seg-btn${active ? ' on' : ''}`}
                            data-theme-option={option.value}
                            aria-pressed={active}
                            title={t(option.hint)}
                            onClick={() => onChange({ theme: option.value })}
                          >
                            {t(option.label)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="settings-item">
                    <div className="settings-item-text">
                      <span className="settings-item-title">{t('骨骼颜色')}</span>
                      <span className="settings-item-desc">舞台中骨骼线框与关节的默认显示颜色</span>
                    </div>
                    <label className="settings-color-pill" title="点击选择骨骼颜色">
                      <span className="settings-color-swatch" style={{ background: settings.boneColor }} />
                      <span className="settings-color-hex">{settings.boneColor.toUpperCase()}</span>
                      <input
                        type="color"
                        value={settings.boneColor}
                        onChange={(event) => onChange({ boneColor: event.target.value })}
                      />
                    </label>
                  </div>
                  <div className="settings-item">
                    <div className="settings-item-text">
                      <span className="settings-item-title">{t('背景网格尺寸')}</span>
                      <span className="settings-item-desc">舞台透明背景棋盘格的单元格边长</span>
                    </div>
                    <div className="settings-unit-field">
                      <input
                        type="number"
                        min={8}
                        max={400}
                        step={4}
                        value={settings.backgroundGridSize}
                        onChange={(event) => onChange({ backgroundGridSize: Number(event.target.value) })}
                      />
                      <span className="settings-unit">px</span>
                    </div>
                  </div>
                </section>
              </div>
            )}

            {tab === 'hotkeys' && (
              <div className="settings-hotkey-pane">
                <div className="settings-hotkey-toolbar">
                  <div className="settings-search-box">
                    <Icon name="search" size={13} />
                    <input
                      type="text"
                      placeholder="搜索动作或按键…"
                      value={hotkeyQuery}
                      onChange={(event) => setHotkeyQuery(event.target.value)}
                    />
                  </div>
                  <button
                    className="btn"
                    data-hotkey-reset-all=""
                    onClick={onHotkeyResetAll}
                  >
                    恢复默认
                  </button>
                </div>
                <div className="dialog-note">
                  点击右侧键帽即可录制新快捷键（按 Esc 取消录制）。
                </div>
                <div className="settings-hotkey-list">
                  {filteredHotkeys.map((action) => {
                    const keys = bindingOf(action.id, hotkeys);
                    const custom = hotkeys[action.id] !== undefined;
                    const conflict = findConflict(action.id, keys, hotkeys);
                    const isCapturing = capturing === action.id;
                    return (
                      <div className="settings-hotkey-row" key={action.id}>
                        <div className="settings-hotkey-name">
                          <span className="label">{t(action.label)}</span>
                          {conflict && (
                            <span className="settings-conflict-badge" title={`与「${labelOf(conflict)}」冲突`}>
                              与「{labelOf(conflict)}」冲突
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          className={`settings-keycap${isCapturing ? ' capturing' : ''}`}
                          data-hotkey-bind={action.id}
                          title={conflict ? `与「${labelOf(conflict)}」冲突` : '点击后按新键'}
                          onClick={() => setCapturing(action.id)}
                        >
                          {isCapturing ? '请按下按键…' : formatKeyLabel(keys)}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost settings-hotkey-reset"
                          data-hotkey-reset={action.id}
                          disabled={!custom}
                          onClick={() => onHotkeyReset(action.id)}
                        >
                          {t('默认')}
                        </button>
                      </div>
                    );
                  })}
                  {filteredHotkeys.length === 0 && (
                    <div className="dialog-note" style={{ padding: '20px 12px', textAlign: 'center' }}>
                      没有匹配的快捷键
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === 'locale' && (
              <div className="settings-pane">
                <section className="settings-sec">
                  <div className="settings-sec-title">{t('语言')}</div>
                  <div className="settings-item">
                    <div className="settings-item-text">
                      <span className="settings-item-title">界面显示语言</span>
                      <span className="settings-item-desc">切换菜单栏、面板标题与检查器文本语言</span>
                    </div>
                    <select
                      className="dialog-input"
                      data-locale-select=""
                      value={locale}
                      onChange={(event) => onLocaleChange(event.target.value as Locale)}
                      style={{ width: 170 }}
                    >
                      {LOCALES.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
                    </select>
                  </div>
                </section>

                <hr className="settings-divider" />

                <div className="settings-offline-card">
                  <span className="settings-offline-title">离线工作模式</span>
                  <span className="settings-offline-desc">
                    BoneStudio 以纯本地离线模式运行，项目文件、纹理资源与偏好设置均直接保存在本地环境，无需登录或连接云端账户服务。
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="dialog-foot">
          <button className="btn btn-ghost" style={{ marginRight: 'auto' }} onClick={onReset}>{t('重置所有偏好设置')}</button>
          <button className="btn btn-primary" onClick={onClose}>{t('完成')}</button>
        </div>
      </div>
    </div>
  );
}
