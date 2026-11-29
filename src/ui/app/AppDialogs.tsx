import { useEffect } from 'react';
import type { Player } from '../../core/player';
import type { SymbolKind } from '../../core/armatureEdit';
import type { StudioSettings } from '../../core/project/settings';
import type { Locale } from '../../i18n';
import type { UpdateCheckResult } from '../../core/appVersion';
import type { PluginManifest } from '../../plugins/registry';
import type { ExportRequest } from '../exportFormats';
import { HeadButton } from '../chrome';
import { installDialogDrag } from '../dialogDrag';
import { Icon } from '../icons';
import { AiMcpDialog } from '../AiMcpDialog';
import { ConfirmDialog, type ConfirmRequest } from '../ConfirmDialog';
import { ExportDialog } from '../ExportDialog';
import { HelpDialog, type HelpTopic } from '../HelpDialog';
import { ImportDataDialog, type ImportDataCommit } from '../ImportDataDialog';
import { NewProjectDialog, type NewProjectKind } from '../NewProjectDialog';
import { NewSymbolDialog } from '../NewSymbolDialog';
import { PluginDialog } from '../PluginDialog';
import { PromptDialog, type PromptRequest } from '../PromptDialog';
import { RenameDialog } from '../RenameDialog';
import { SettingsDialog } from '../SettingsDialog';
import { SwapImageDialog } from '../SwapImageDialog';
import { directoryPicker, type NoticeAction, type SampleDef } from './appHelpers';

export interface AppDialogsProps {
  player: Player | null;
  atlasUrl: string | null;
  hasTexture?: boolean;
  hasActiveProject?: boolean;
  projectNameFallback: string;
  symbolPicker: { slot: string; index: number } | null;
  onCloseSymbolPicker: () => void;
  onConvertSymbol: (picker: { slot: string; index: number }, targetArmature: string) => void;
  pasteDialog: { parent: string; children: boolean; keyFrames: boolean } | null;
  onChangePasteDialog: (next: { parent: string; children: boolean; keyFrames: boolean } | null) => void;
  onConfirmPasteDialog: (dialog: { parent: string; children: boolean; keyFrames: boolean }) => void;
  swapTarget: { slot: string; index: number } | null;
  onPickSwapImage: (target: { slot: string; index: number }, name: string) => void;
  onCloseSwapTarget: () => void;
  showNewSymbol: boolean;
  onCreateSymbol: (kind: SymbolKind, name: string) => void;
  onCloseNewSymbol: () => void;
  renameTarget: { kind: 'bone' | 'slot'; name: string } | null;
  onCommitRename: (next: string) => void;
  onCloseRename: () => void;
  confirmAsk: ConfirmRequest | null;
  onCloseConfirm: () => void;
  promptAsk: PromptRequest | null;
  onClosePrompt: () => void;
  showNewProject: boolean;
  onCreateProject: (kind: NewProjectKind) => void;
  onCloseNewProject: () => void;
  showImportData: boolean;
  onImportData: (commit: ImportDataCommit, onProgress: (text: string) => void) => Promise<boolean>;
  onCloseImportData: () => void;
  showPlugins: boolean;
  plugins: PluginManifest[];
  onInstallPluginFile: (file: File) => void;
  onInstallPluginFromUrl: (url: string) => void;
  onTogglePlugin: (id: string, enabled: boolean) => void;
  onRemovePlugin: (id: string) => void;
  onRunPlugin: (plugin: PluginManifest) => void;
  onClosePlugins: () => void;
  helpTopic: HelpTopic | null;
  onHelpTopic: (topic: HelpTopic | null) => void;
  availableUpdate?: UpdateCheckResult | null;
  aiLockPrompt: { sample: SampleDef; holder: string; sessionId: string } | null;
  onCloseAiLockPrompt: () => void;
  onNewFromAiProject: (name: string) => void;
  onLoadSample: (sample: SampleDef) => void;
  showAiPanel: boolean;
  onCloseAiPanel: () => void;
  liveSampleName: string | null;
  readonlyMode: boolean;
  onOpenAiProject: (name: string) => void;
  showExport: boolean;
  onExport: (request: ExportRequest) => Promise<boolean>;
  onCloseExport: () => void;
  showSettings: boolean;
  settings: StudioSettings;
  onChangeSettings: (patch: Partial<StudioSettings>) => void;
  onResetSettings: () => void;
  locale: Locale;
  onLocaleChange: (next: Locale) => void;
  hotkeys: Record<string, string>;
  onHotkeyChange: (id: string, keys: string) => void;
  onHotkeyReset: (id: string) => void;
  onHotkeyResetAll: () => void;
  onCloseSettings: () => void;
  toast: string | null;
  notice: string | null;
  noticeAction?: NoticeAction | null;
  onCloseNotice: () => void;
}

export function AppDialogs(props: AppDialogsProps) {
  const { player, confirmAsk, promptAsk, onCloseConfirm, onClosePrompt } = props;

  const cancelConfirm = () => {
    const cancel = confirmAsk?.onCancel;
    onCloseConfirm();
    cancel?.();
  };

  const cancelPrompt = () => {
    const cancel = promptAsk?.onCancel;
    onClosePrompt();
    cancel?.();
  };

  useEffect(() => installDialogDrag(), []);

  // 按弹窗叠放优先级响应 Escape（notice z150 > symbolPicker/pasteDialog z140 > promptAsk/confirmAsk z98）
  useEffect(() => {
    if (!props.notice && !props.symbolPicker && !props.pasteDialog && !promptAsk && !confirmAsk) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (props.notice) { props.onCloseNotice(); return; }
      if (props.symbolPicker) { props.onCloseSymbolPicker(); return; }
      if (props.pasteDialog) { props.onChangePasteDialog(null); return; }
      if (promptAsk) { cancelPrompt(); return; }
      if (confirmAsk) { cancelConfirm(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [
    confirmAsk, onCloseConfirm, onClosePrompt, props.notice, props.onChangePasteDialog,
    props.onCloseNotice, props.onCloseSymbolPicker, props.pasteDialog, props.symbolPicker, promptAsk,
  ]);

  return (
    <>
      {props.symbolPicker && (
        <div className="dialog-backdrop" style={{ zIndex: 140 }} onClick={props.onCloseSymbolPicker}>
          <div className="panel dialog-panel paste-dialog" data-symbol-picker onClick={(event) => event.stopPropagation()}>
            <div className="panel-head">
              <span className="panel-title">转换为元件</span>
              <span className="spacer" />
              <HeadButton icon="x" title="关闭" onClick={props.onCloseSymbolPicker} />
            </div>
            <div className="dialog-body">
              <div className="symbol-list">
                {(player?.armatureNames() ?? []).filter((name) => name !== player?.skeleton.armature.name).map((name) => (
                  <button key={name} className="btn" data-symbol-option={name} onClick={() => {
                    const picker = props.symbolPicker;
                    props.onCloseSymbolPicker();
                    if (picker) props.onConvertSymbol(picker, name);
                  }}>{name}</button>
                ))}
              </div>
            </div>
            <div className="dialog-foot">
              <button className="btn" data-symbol-action="cancel" onClick={props.onCloseSymbolPicker}>取消</button>
            </div>
          </div>
        </div>
      )}

      {props.pasteDialog && (
        <div className="dialog-backdrop" style={{ zIndex: 140 }} onClick={() => props.onChangePasteDialog(null)}>
          <div className="panel dialog-panel paste-dialog" data-paste-dialog onClick={(event) => event.stopPropagation()}>
            <div className="panel-head">
              <span className="panel-title">选择粘贴内容</span>
              <span className="spacer" />
              <HeadButton icon="x" title="关闭" onClick={() => props.onChangePasteDialog(null)} />
            </div>
            <div className="dialog-body" style={{ gap: 6 }}>
              <label className="paste-opt">
                <input type="checkbox" data-paste-option="children" checked={props.pasteDialog.children}
                  onChange={(event) => props.pasteDialog && props.onChangePasteDialog({ ...props.pasteDialog, children: event.target.checked })} />
                子骨骼
              </label>
              <label className="paste-opt">
                <input type="checkbox" data-paste-option="keyFrames" checked={props.pasteDialog.keyFrames}
                  onChange={(event) => props.pasteDialog && props.onChangePasteDialog({ ...props.pasteDialog, keyFrames: event.target.checked })} />
                动画关键帧
              </label>
            </div>
            <div className="dialog-foot">
              <button className="btn" data-paste-action="cancel" onClick={() => props.onChangePasteDialog(null)}>取消</button>
              <button className="btn btn-primary" data-paste-action="ok" onClick={() => {
                if (props.pasteDialog) props.onConfirmPasteDialog(props.pasteDialog);
              }}>确定</button>
            </div>
          </div>
        </div>
      )}

      {props.swapTarget && player?.atlas && (
        <SwapImageDialog
          regions={player.atlas.regions}
          atlasUrl={props.atlasUrl}
          current={(() => {
            const skinSlot = player.skeleton.currentSkin()?.slot.find((entry) => entry.name === props.swapTarget?.slot);
            const display = props.swapTarget ? skinSlot?.display?.[props.swapTarget.index] : undefined;
            return display ? (display.path ?? display.name ?? null) : null;
          })()}
          onPick={(name) => {
            if (props.swapTarget) props.onPickSwapImage(props.swapTarget, name);
          }}
          onClose={props.onCloseSwapTarget}
        />
      )}

      {props.showNewSymbol && (
        <NewSymbolDialog
          existing={player?.armatureNames() ?? []}
          onCreate={props.onCreateSymbol}
          onClose={props.onCloseNewSymbol}
        />
      )}

      {props.renameTarget && player && (
        <RenameDialog
          kind={props.renameTarget.kind}
          current={props.renameTarget.name}
          taken={props.renameTarget.kind === 'bone'
            ? (player.skeleton.armature.bone ?? []).map((entry) => entry.name)
            : (player.skeleton.armature.slot ?? []).map((entry) => entry.name)}
          onSubmit={props.onCommitRename}
          onClose={props.onCloseRename}
        />
      )}

      {confirmAsk && (
        <ConfirmDialog
          title={confirmAsk.title}
          message={confirmAsk.message}
          confirmLabel={confirmAsk.confirmLabel}
          cancelLabel={confirmAsk.cancelLabel}
          tone={confirmAsk.tone}
          onConfirm={() => { const run = confirmAsk.onConfirm; onCloseConfirm(); run(); }}
          onClose={cancelConfirm}
        />
      )}

      {promptAsk && (
        <PromptDialog
          title={promptAsk.title}
          message={promptAsk.message}
          placeholder={promptAsk.placeholder}
          defaultValue={promptAsk.defaultValue}
          confirmLabel={promptAsk.confirmLabel}
          cancelLabel={promptAsk.cancelLabel}
          icon={promptAsk.icon}
          validate={promptAsk.validate}
          onSubmit={(value) => { const run = promptAsk.onSubmit; onClosePrompt(); run(value); }}
          onClose={cancelPrompt}
        />
      )}

      {props.showNewProject && (
        <NewProjectDialog onPick={props.onCreateProject} onClose={props.onCloseNewProject} />
      )}

      {props.showImportData && (
        <ImportDataDialog
          hasActiveProject={Boolean(props.hasActiveProject ?? player)}
          existingArmatures={player?.armatureNames() ?? []}
          onImport={props.onImportData}
          onClose={props.onCloseImportData}
        />
      )}

      {props.showPlugins && (
        <PluginDialog
          plugins={props.plugins}
          onInstallFile={props.onInstallPluginFile}
          onInstallUrl={props.onInstallPluginFromUrl}
          onToggle={props.onTogglePlugin}
          onRemove={props.onRemovePlugin}
          onRun={props.onRunPlugin}
          onClose={props.onClosePlugins}
        />
      )}

      {props.helpTopic && (
        <HelpDialog
          topic={props.helpTopic}
          onTopic={props.onHelpTopic}
          onClose={() => props.onHelpTopic(null)}
          initialUpdate={props.availableUpdate}
        />
      )}

      {props.aiLockPrompt && (
        <div className="dialog-backdrop confirm-dialog" data-ai-lock-prompt="" onClick={props.onCloseAiLockPrompt}>
          <div className="panel dialog-panel ailock-panel" role="dialog" aria-labelledby="ailock-title" onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => { if (event.key === 'Escape') props.onCloseAiLockPrompt(); }}>
            <div className="panel-head">
              <Icon name="alert" size={13} className="confirm-head-icon warn" />
              <span className="panel-title">工程锁定提示</span>
              <span className="spacer" />
              <HeadButton icon="x" title="关闭" onClick={props.onCloseAiLockPrompt} />
            </div>
            <div className="dialog-body">
              <div className="ailock-head">
                <span className="ailock-icon" aria-hidden="true">🔒</span>
                <div className="ailock-headtext">
                  <span id="ailock-title" className="ailock-title">工程正被 agent 编辑</span>
                  <span className="ailock-sub">为避免和 agent 的写入冲突，请选择打开方式</span>
                </div>
              </div>
              <div className="ailock-info confirm-message">
                <div className="ailock-kv"><span className="ailock-k">工程</span><span className="ailock-v" title={props.aiLockPrompt.sample.name}>{props.aiLockPrompt.sample.name}</span></div>
                <div className="ailock-kv"><span className="ailock-k">持锁 agent</span><span className="ailock-v" title={props.aiLockPrompt.holder}><span className="ailock-dot" />{props.aiLockPrompt.holder}</span></div>
              </div>
              <div className="ailock-actions">
                <button className="ailock-opt primary" data-ai-lock-watch="" autoFocus onClick={() => {
                  const { sample: entry, sessionId } = props.aiLockPrompt!;
                  props.onCloseAiLockPrompt();
                  window.open(`/?aiproject=${encodeURIComponent(entry.name)}&live=1&readonly=1&agent=${encodeURIComponent(sessionId)}`, '_blank');
                }}>
                  <span className="ailock-opt-icon">👁</span>
                  <span className="ailock-opt-text"><span className="ailock-opt-label">只读观看（新标签页）</span><span className="ailock-opt-desc">实时看 agent 的编辑，不会影响它（推荐）</span></span>
                </button>
                <button className="ailock-opt" data-ai-lock-new="" onClick={() => {
                  const name = props.aiLockPrompt!.sample.name;
                  props.onCloseAiLockPrompt();
                  props.onNewFromAiProject(name);
                }}>
                  <span className="ailock-opt-icon">＋</span>
                  <span className="ailock-opt-text"><span className="ailock-opt-label">基于它新建</span><span className="ailock-opt-desc">复制当前已保存的版本，保存为 projects/ 里的独立新工程</span></span>
                </button>
                <button className="ailock-opt warn" data-ai-lock-open="" onClick={() => {
                  const entry = props.aiLockPrompt!.sample;
                  props.onCloseAiLockPrompt();
                  props.onLoadSample(entry);
                }}>
                  <span className="ailock-opt-icon">⚠</span>
                  <span className="ailock-opt-text"><span className="ailock-opt-label">仍然打开编辑</span><span className="ailock-opt-desc">只是本地副本，不写回工作区，可能很快与 agent 不一致</span></span>
                </button>
              </div>
            </div>
            <div className="dialog-foot">
              <button className="btn btn-ghost" data-ai-lock-cancel="" onClick={props.onCloseAiLockPrompt}>取消</button>
            </div>
          </div>
        </div>
      )}

      {props.showAiPanel && (
        <AiMcpDialog
          onClose={props.onCloseAiPanel}
          sampleName={props.liveSampleName}
          onOpenProject={props.readonlyMode ? undefined : (name) => { props.onCloseAiPanel(); props.onOpenAiProject(name); }}
        />
      )}

      {props.showExport && player && (
        <ExportDialog
          armatureName={player.skeleton.armature.name || 'armature'}
          armatureCount={player.doc.armatures.length}
          projectName={props.projectNameFallback || player.doc.name || player.skeleton.armature.name || 'project'}
          atlasUrl={props.atlasUrl}
          hasTexture={props.hasTexture}
          canPickDirectory={directoryPicker() !== null}
          onExport={props.onExport}
          onClose={props.onCloseExport}
        />
      )}

      {props.showSettings && (
        <SettingsDialog
          settings={props.settings}
          onChange={props.onChangeSettings}
          onReset={props.onResetSettings}
          locale={props.locale}
          onLocaleChange={props.onLocaleChange}
          hotkeys={props.hotkeys}
          onHotkeyChange={props.onHotkeyChange}
          onHotkeyReset={props.onHotkeyReset}
          onHotkeyResetAll={props.onHotkeyResetAll}
          onClose={props.onCloseSettings}
        />
      )}

      {props.toast && (
        <div className="toast" data-toast={props.toast} role="status">{props.toast}</div>
      )}

      {props.notice && (
        <div
          className="dialog-backdrop"
          style={{ zIndex: 150 }}
          onClick={props.onCloseNotice}
        >
          <div
            className="panel dialog-panel"
            style={{ width: 460 }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="panel-head">
              <Icon name="info" size={13} className="confirm-head-icon" />
              <span className="panel-title">提示</span>
              <span className="spacer" />
              <HeadButton icon="x" title="关闭" onClick={props.onCloseNotice} />
            </div>
            <div className="dialog-body" data-notice="" style={{ lineHeight: 1.75, whiteSpace: 'pre-wrap', color: 'var(--text-dim)' }}>{props.notice}</div>
            <div className="dialog-foot">
              {props.noticeAction ? (
                <>
                  <button
                    className="btn btn-primary"
                    data-notice-action=""
                    onClick={() => {
                      const run = props.noticeAction!.onAction;
                      props.onCloseNotice();
                      run();
                    }}
                  >
                    {props.noticeAction.label}
                  </button>
                  <button className="btn" onClick={props.onCloseNotice}>确定</button>
                </>
              ) : (
                <button className="btn btn-primary" onClick={props.onCloseNotice}>确定</button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
