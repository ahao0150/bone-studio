/**
 * 「文件 → 导出...」对话框（官方 `Menu.File.Export` / `Export.*`）。
 * 三个页签对应官方 `Export.superType.data / image / webpage`；图片与 HTML 页后续支持，先灰显占位。
 * 纹理不内嵌预览，点「查看…」开独立的图片预览框。
 */
import { useEffect, useState } from 'react';
import { Icon } from './icons';
import { TextureViewer } from './TextureViewer';
import { EXPORT_DATA_TYPES, exportFileNames, type ExportDataType, type ExportRequest } from './exportFormats';

export function ExportDialog({
  armatureName, armatureCount, projectName, atlasUrl, hasTexture: hasTextureProp, canPickDirectory, onExport, onClose,
  dragonBonesIssues = [], spineSource,
}: {
  armatureName: string;
  armatureCount?: number;
  projectName: string;
  atlasUrl: string | null;
  hasTexture?: boolean;
  canPickDirectory: boolean;
  onExport: (request: ExportRequest) => Promise<boolean>;
  onClose: () => void;
  dragonBonesIssues?: string[];
  spineSource?: { version: string; required: boolean; unchanged: boolean; edited?: boolean; native?: boolean; stale?: boolean; format: 'json' | 'skel' };
}) {
  const [selectedType, setType] = useState<ExportDataType>(spineSource ? 'spine' : 'dbjson');
  const type = dragonBonesIssues.length ? 'spine' : selectedType;
  const [name, setName] = useState(projectName);
  const [data, setData] = useState(true);
  const [texture, setTexture] = useState(true);
  const [zip, setZip] = useState(false);
  const [toDirectory, setToDirectory] = useState(false);
  const [viewing, setViewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [versionByType, setVersionByType] = useState<Record<string, string>>({});
  const def = EXPORT_DATA_TYPES.find((entry) => entry.id === type) ?? EXPORT_DATA_TYPES[0];
  const hasTexture = hasTextureProp ?? !!atlasUrl;
  const sourceVersion = spineSource?.unchanged || spineSource?.required ? spineSource.version : undefined;
  const version = type === 'spine' && spineSource?.required ? spineSource.version
    : versionByType[type] ?? (type === 'spine' ? sourceVersion : undefined) ?? def.versions?.[0]?.id;
  const variants = def.versions?.map((entry) => spineSource?.native && entry.id === '3.6.52' ? { ...entry, disabled: true } : entry) ?? [];
  if (type === 'spine' && sourceVersion && !variants.some((entry) => entry.id === sourceVersion)) variants.push({ id: sourceVersion, label: sourceVersion });
  const request: ExportRequest = { type, name: name.trim(), data, texture: hasTexture && texture, zip: def.zip && zip, toDirectory, version };
  const sourceFormat = type === 'spine' && spineSource?.unchanged && !spineSource?.edited && version === spineSource.version ? spineSource.format : 'json';
  const files = exportFileNames(request, hasTexture, sourceFormat);
  const staleSource = spineSource?.stale;
  const canExport = !busy && !staleSource && request.name.length > 0 && files.length > 0;
  const targetLabel = type !== 'spine' && (armatureCount ?? 1) > 1
    ? `全部 ${armatureCount} 个元件`
    : armatureName;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (viewing) { setViewing(false); return; }
      if (!busy) onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [busy, onClose, viewing]);
  const submit = async () => {
    if (!canExport) return;
    setBusy(true);
    const ok = await onExport(request).catch(() => false);
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <div className="dialog-backdrop" data-export-dialog="" onClick={onClose} style={{ zIndex: 95 }}>
      <div className="panel dialog-panel" onClick={(event) => event.stopPropagation()} style={{ width: 480 }}>
        <div className="panel-head">
          <Icon name="export" size={13} />
          <span className="panel-title">导出</span>
          <span className="spacer" />
          <button className="head-btn" title="取消" onClick={onClose}><Icon name="x" size={13} /></button>
        </div>
        <div className="dialog-body">
          <div className="seg-control export-tabs">
            <button className="seg-btn on" data-export-tab="data">动画数据+纹理</button>
            <button className="seg-btn" data-export-tab="image" disabled title="后续支持（官方 Export.superType.image：序列帧 / GIF / 纹理图）">图片</button>
            <button className="seg-btn" data-export-tab="html" disabled title="后续支持（官方 Export.superType.webpage）">HTML</button>
          </div>
          <div className="dialog-row">
            <span className="dialog-row-label">目标</span>
            <span className="export-target-pill" data-export-target="">{targetLabel}</span>
          </div>
          <div className="dialog-section">
            <span className="dialog-section-head">数据设置</span>
            <label className="dialog-row">
              <span className="dialog-row-label">数据类型</span>
              <select data-export-type="" value={type} onChange={(event) => setType(event.target.value as ExportDataType)}>
                {EXPORT_DATA_TYPES.map((entry) => <option key={entry.id} value={entry.id} disabled={dragonBonesIssues.length > 0 && entry.id !== 'spine'}>{entry.label}</option>)}
              </select>
            </label>
            {dragonBonesIssues.length > 0 && (
              <p className="dialog-note" data-export-dragonbones-blocked="" role="status">
                DragonBones 无法保留 {dragonBonesIssues.join('；')}。请导出 Spine。{(armatureCount ?? 1) > 1 ? 'Spine 按当前元件导出，可切换元件后分别导出。' : ''}
              </p>
            )}
            {staleSource && <p className="dialog-note" data-export-spine-stale="" role="status">检测到未同步到 Spine 源数据的编辑。请撤销这些操作，再导出。</p>}
            {def.versions && (
              <label className="dialog-row">
                <span className="dialog-row-label">数据版本</span>
                <select data-export-version="" value={version} key={def.id} onChange={(event) => setVersionByType((prev) => ({ ...prev, [type]: event.target.value }))}>
                  {variants.map((v) => <option key={v.id} value={v.id} disabled={v.disabled || (type === 'spine' && !!spineSource?.required && v.id !== version)}>{v.label}</option>)}
                </select>
              </label>
            )}
          </div>
          <div className="dialog-section">
            <span className="dialog-section-head">纹理设置</span>
            <div className="dialog-row">
              <span className="dialog-row-label">纹理类型</span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span>纹理集 · 100 %</span>
                {hasTexture
                  ? <button className="chip" data-export-view-texture="" onClick={() => setViewing(true)}><Icon name="image" size={11} />查看…</button>
                  : <span className="dialog-note">（当前工程没有纹理）</span>}
              </span>
            </div>
          </div>
          <div className="dialog-section">
            <span className="dialog-section-head">输出设置</span>
            <label className="dialog-row">
              <span className="dialog-row-label">导出到</span>
              <select data-export-dest="" value={toDirectory ? 'dir' : 'download'} onChange={(event) => setToDirectory(event.target.value === 'dir')}>
                <option value="download">浏览器下载</option>
                <option value="dir" disabled={!canPickDirectory}>选择文件夹…{canPickDirectory ? '' : '（当前浏览器不支持）'}</option>
              </select>
            </label>
            <label className="dialog-row">
              <span className="dialog-row-label">项目名</span>
              <input data-export-name="" value={name} onChange={(event) => setName(event.target.value)} />
            </label>
            <div className="dialog-row" style={{ alignItems: 'start' }}>
              <span className="dialog-row-label" style={{ lineHeight: '24px' }}>生成</span>
              <div>
                <div style={{ display: 'flex', gap: 14, minHeight: 24, alignItems: 'center' }}>
                  <label className="checkbox"><input type="checkbox" data-export-data="" checked={data} onChange={(e) => setData(e.target.checked)} />数据</label>
                  <label className="checkbox"><input type="checkbox" data-export-texture="" checked={hasTexture && texture} disabled={!hasTexture} onChange={(e) => setTexture(e.target.checked)} />纹理</label>
                  {def.zip && <label className="checkbox"><input type="checkbox" data-export-zip="" checked={zip} onChange={(e) => setZip(e.target.checked)} />打包zip</label>}
                </div>
                <div className="export-files-box" data-export-files="">
                  {files.length > 0 ? files.map((file) => <div key={file}>{file}</div>) : <div>（没有要生成的文件）</div>}
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="dialog-foot">
          <button className="btn" data-export-cancel="" onClick={onClose}>取消</button>
          <button className="btn btn-primary" data-export-ok="" disabled={!canExport} onClick={() => { void submit(); }}>{busy ? '导出中…' : '完成'}</button>
        </div>
      </div>
      {viewing && atlasUrl && <TextureViewer url={atlasUrl} title={`纹理预览 · ${name.trim() || projectName}`} onClose={() => setViewing(false)} />}
    </div>
  );
}
