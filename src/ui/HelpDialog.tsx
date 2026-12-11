/**
 * 帮助弹窗（快捷键速查 + 关于 BoneStudio & GitHub 版本更新检测）。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  APP_VERSION, checkForUpdates, GITHUB_REPO_URL, GITHUB_RELEASES_URL, type UpdateCheckResult,
} from '../core/appVersion';
import { Icon } from './icons';
import { getDesktopBridge, type DesktopUpdateState } from './app/desktopBridge';

export type HelpTopic = 'shortcuts' | 'about' | 'updates';

const SHORTCUTS: Array<[string, string]> = [
  ['Q / W / E / R', '选择 · 姿态 · 创建骨骼 · 权重'],
  ['Z / X / C / V', '平移 · 旋转 · 缩放 · 自由变换'],
  ['B / N / M', '网格编辑 · 加点 · 删点（网格模式）；非网格模式为选父 / 子 / 兄弟'],
  ['H', '抓手（时间轴聚焦时 = 下一个关键帧）'],
  ['Ctrl+Tab', '切换骨架装配 / 动画制作模式'],
  ['T / G', '前一帧 / 后一帧'],
  ['Y / H', '上一个 / 下一个关键帧'],
  ['Home', '回到起点（第 0 帧）'],
  ['J / K', '添加补间 / 打或删关键帧'],
  ['空格 / Enter', '播放 / 暂停'],
  ['方向键', '微调选中对象（Shift 加速 · Ctrl 精细）'],
  ['= / -', '前置 / 后置层级（Ctrl 变体为置顶 / 置底）'],
  ['1..0', '应用组（Ctrl+1..0 存组）'],
  ['F2', '重命名'],
  ['F', '适应窗口'],
  ['Ctrl+N / Ctrl+O', '新建项目 · 打开项目…'],
  ['Ctrl+S / Ctrl+Shift+S', '保存项目 · 项目另存为…'],
  ['Ctrl+E', '导出…'],
  ['Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y', '撤销 / 重做'],
  ['Ctrl+Shift+C / Ctrl+Shift+V', '复制 / 粘贴变换'],
  ['Ctrl+B / Ctrl+I', '显示骨骼 / 显示图片'],
  ['Ctrl+; / Ctrl+Alt+;', '切换辅助标尺 / 显示辅助标尺'],
  ['Ctrl+,', '偏好设置…'],
  ['?', '快捷键速查'],
];

export function HelpDialog({
  topic, onTopic, onClose, initialUpdate,
}: {
  topic: HelpTopic;
  onTopic: (topic: HelpTopic) => void;
  onClose: () => void;
  initialUpdate?: UpdateCheckResult | null;
}) {
  const [checking, setChecking] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(initialUpdate ?? null);
  const [desktopUpdate, setDesktopUpdate] = useState<DesktopUpdateState>({ status: 'unsupported' });

  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge?.onUpdateState || !bridge.getUpdateState) return;
    let current = true;
    let receivedEvent = false;
    const off = bridge.onUpdateState((state) => {
      receivedEvent = true;
      setDesktopUpdate(state);
    });
    void bridge.getUpdateState().then((state) => {
      if (current && !receivedEvent) setDesktopUpdate(state);
    }).catch(() => {});
    return () => { current = false; off(); };
  }, []);

  const startUpdate = (version: string) => {
    void getDesktopBridge()?.startUpdate?.(version).catch(() => {
      setDesktopUpdate({ status: 'error', version, message: '无法连接桌面更新服务，请重试' });
    });
  };
  const busy = desktopUpdate.status === 'downloading' || desktopUpdate.status === 'installing';
  const latestVersion = updateInfo?.latestVersion;

  const runCheck = useCallback(async () => {
    setChecking(true);
    try {
      const res = await checkForUpdates();
      setUpdateInfo(res);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (topic === 'updates') {
      void runCheck();
    }
  }, [topic, runCheck]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[data-confirm-dialog]')) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const activeTab: 'shortcuts' | 'about' = topic === 'shortcuts' ? 'shortcuts' : 'about';
  const tabs: Array<{ id: 'shortcuts' | 'about'; label: string }> = [
    { id: 'shortcuts', label: '快捷键速查' },
    { id: 'about', label: '关于' },
  ];

  return (
    <div
      className="dialog-backdrop"
      data-help-dialog=""
      onClick={onClose}
      style={{ zIndex: 95 }}
    >
      <div onClick={(e) => e.stopPropagation()} className="panel dialog-panel" style={{ width: 620 }}>
        <div className="panel-head">
          <Icon name="info" size={13} />
          <span className="panel-title">帮助</span>
          <span className="spacer" />
          <button className="head-btn" title="关闭" onClick={onClose}><Icon name="x" size={13} /></button>
        </div>
        <div className="dialog-body">
          <div className="seg-control" style={{ width: 'fit-content' }}>
            {tabs.map((tab) => (
              <button
                key={tab.id}
                data-help-tab={tab.id}
                className={`seg-btn${tab.id === activeTab ? ' on' : ''}`}
                onClick={() => onTopic(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {activeTab === 'shortcuts' && (
            <>
              <div className="dialog-note">
                常用快捷键速查表（也可在「文件 → 偏好设置 → 快捷键」中自定义）。
              </div>
              <div className="help-table">
                {SHORTCUTS.map(([keys, what]) => (
                  <div className="help-row" key={keys} style={{ gridTemplateColumns: '190px minmax(0, 1fr)' }}>
                    <kbd className="help-kbd">{keys}</kbd>
                    <span className="muted">{what}</span>
                  </div>
                ))}
              </div>
            </>
          )}

          {activeTab === 'about' && (
            <>
              <div className="help-table" data-help-about="">
                <div className="help-row" style={{ gridTemplateColumns: '120px minmax(0, 1fr)' }}>
                  <span className="muted">版本</span>
                  <span data-about-version="">BoneStudio v{APP_VERSION}</span>
                </div>
                <div className="help-row" style={{ gridTemplateColumns: '120px minmax(0, 1fr)' }}>
                  <span className="muted">方式</span>
                  <span>独立实现：不搬运任何第三方实现代码</span>
                </div>
                <div className="help-row" style={{ gridTemplateColumns: '120px minmax(0, 1fr)' }}>
                  <span className="muted">兼容</span>
                  <span>DragonBones 5.x 骨架 / dbbin / 图集 / .dbproj / Spine 4.1 &amp; 4.2</span>
                </div>
                <div className="help-row" style={{ gridTemplateColumns: '120px minmax(0, 1fr)' }}>
                  <span className="muted">开源仓库</span>
                  <a href={GITHUB_REPO_URL} target="_blank" rel="noreferrer" style={{ color: 'var(--accent-soft)' }}>
                    {GITHUB_REPO_URL}
                  </a>
                </div>
              </div>

              <div className="help-update-box" data-update-box="">
                <div className="help-update-head">
                  <div style={{ display: 'grid', gap: 2 }}>
                    <span style={{ fontWeight: 600, color: 'var(--text-bright)', fontSize: 12.5 }}>GitHub 版本更新</span>
                    <span className="muted" style={{ fontSize: 11 }}>
                      当前版本 v{APP_VERSION} · 检查 GitHub Releases 最新发行版
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <a
                      className="btn"
                      href={updateInfo?.releaseUrl || GITHUB_RELEASES_URL}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <Icon name="external" size={12} /> Releases
                    </a>
                    <button
                      type="button"
                      className="btn btn-primary"
                      data-check-update=""
                      disabled={checking || busy}
                      onClick={() => { void runCheck(); }}
                    >
                      <Icon name="refresh" size={12} /> {checking ? '检查中…' : '检查更新'}
                    </button>
                  </div>
                </div>

                <div className="help-update-status" data-update-status={updateInfo?.status ?? 'idle'}>
                  {checking && <span>正在连接 GitHub Releases 检查最新版本…</span>}
                  {!checking && !updateInfo && (
                    <span className="muted">点击右侧「检查更新」检测 GitHub 是否有新版本发布。</span>
                  )}
                  {!checking && updateInfo?.status === 'available' && (
                    <div style={{ display: 'grid', gap: 6 }}>
                      <div style={{ color: 'var(--ok)', fontWeight: 600 }}>
                        发现新版本 v{updateInfo.latestVersion}
                        {updateInfo.publishedAt && (
                          <span className="muted" style={{ fontWeight: 400, marginLeft: 8, fontSize: 11 }}>
                            发布于 {new Date(updateInfo.publishedAt).toLocaleDateString()}
                          </span>
                        )}
                      </div>
                      {updateInfo.notes && (
                        <pre className="help-update-notes">{updateInfo.notes.slice(0, 420)}</pre>
                      )}
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {desktopUpdate.status === 'unsupported' && updateInfo.downloadUrl && (
                          <a
                            className="btn btn-primary"
                            data-update-download=""
                            href={updateInfo.downloadUrl}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <Icon name="export" size={12} /> 下载安装包{updateInfo.assetName ? `（${updateInfo.assetName}）` : ''}
                          </a>
                        )}
                        {desktopUpdate.status === 'idle' && latestVersion && (
                          <button type="button" className="btn btn-primary" data-update-install=""
                            title="下载完成后自动安装并重启"
                            onClick={() => startUpdate(latestVersion)}>
                            <Icon name="export" size={12} /> 立即更新
                          </button>
                        )}
                        <a className="btn" href={updateInfo.releaseUrl} target="_blank" rel="noreferrer">
                          查看更新说明
                        </a>
                      </div>
                    </div>
                  )}
                  {!checking && updateInfo?.status === 'up-to-date' && (
                    <span style={{ color: 'var(--ok)' }}>
                      当前已是最新版本（v{updateInfo.currentVersion}，GitHub 最新：v{updateInfo.latestVersion}）。
                    </span>
                  )}
                  {!checking && updateInfo?.status === 'no-release' && (
                    <span style={{ color: 'var(--text-dim)' }}>
                      {updateInfo.message ?? 'GitHub Releases 尚未发布正式版本'}（当前本地版本 v{updateInfo.currentVersion}）。
                    </span>
                  )}
                  {!checking && updateInfo?.status === 'error' && (
                    <span style={{ color: 'var(--warn)' }}>
                      检查更新失败：{updateInfo.error ?? '网络或接口异常'}（可点击 Releases 按钮手动查看）。
                    </span>
                  )}
                </div>
                <div data-auto-update-status={desktopUpdate.status} role="status"
                  hidden={desktopUpdate.status === 'idle' || desktopUpdate.status === 'unsupported'}>
                  {desktopUpdate.status === 'downloading' && (
                    <div style={{ display: 'grid', gap: 6 }}>
                      <span>正在下载更新 v{desktopUpdate.version}（{desktopUpdate.percent}%）</span>
                      <progress aria-label="更新下载进度" value={desktopUpdate.percent} max={100} style={{ width: '100%' }} />
                    </div>
                  )}
                  {desktopUpdate.status === 'ready' && (
                    <button type="button" className="btn btn-primary" data-update-restart=""
                      onClick={() => startUpdate(desktopUpdate.version)}>
                      <Icon name="refresh" size={12} /> 重启并安装 v{desktopUpdate.version}
                    </button>
                  )}
                  {desktopUpdate.status === 'installing' && <span>正在退出并安装 v{desktopUpdate.version}…</span>}
                  {desktopUpdate.status === 'error' && (
                    <div style={{ display: 'grid', gap: 6, justifyItems: 'start' }}>
                      <span style={{ color: 'var(--warn)' }}>更新失败：{desktopUpdate.message}</span>
                      <button type="button" className="btn" data-update-retry="" disabled={checking}
                        onClick={() => startUpdate(latestVersion ?? desktopUpdate.version)}>重试更新</button>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
        <div className="dialog-foot">
          <button className="btn" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}
