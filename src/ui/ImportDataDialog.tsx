/**
 * 「文件 → 导入数据到项目…」对话框（官方 `Menu.File.Import` / `Import.*`）。
 * 支持 DragonBones JSON / DBBIN / DBPROJ / ZIP、Spine 4.x 与 BoneStudio 工程包；
 * 欢迎页与编辑页均可打开，支持「导入到当前项目」或「导入到新项目」以及文件/文件夹拖拽。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import { Icon } from './icons';
import { inspectImportFiles, type ImportPackagePreview } from './packageImport';

export interface ImportDataCommit {
  mode: 'current' | 'new';
  files: File[];
  conflictPolicy: 'rename' | 'replace';
  mergeTextures: boolean;
}

export interface ImportDataDialogProps {
  hasActiveProject: boolean;
  existingArmatures: string[];
  onImport: (commit: ImportDataCommit, onProgress: (text: string) => void) => Promise<boolean>;
  onClose: () => void;
}

const IMPORT_ACCEPT = '.json,.JSON,.dbbin,.DBBIN,.dbproj,.DBPROJ,.zip,.ZIP,.atlas,.ATLAS,.png,.PNG,.jpg,.JPG,.jpeg,.JPEG,.webp,.WEBP';
const ROLE_LABELS: Record<string, string> = {
  skeleton: '骨架', texture: '图集', atlas: 'Atlas', image: '贴图', project: '工程', zip: '压缩包', ignored: '忽略',
};
const FOLDER_ATTRS = { webkitdirectory: '' } as Record<string, string>;

interface FsEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  file?: (ok: (file: File) => void, err?: (e: unknown) => void) => void;
  createReader?: () => { readEntries: (ok: (entries: FsEntryLike[]) => void, err?: (e: unknown) => void) => void };
}

async function readEntryFiles(entry: FsEntryLike): Promise<File[]> {
  if (entry.isFile && entry.file) {
    return new Promise<File[]>((done) => entry.file!((f) => done([f]), () => done([])));
  }
  if (!entry.isDirectory || !entry.createReader) return [];
  const reader = entry.createReader();
  const all: FsEntryLike[] = [];
  for (;;) {
    const batch = await new Promise<FsEntryLike[]>((done) => reader.readEntries(done, () => done([])));
    if (batch.length === 0) break;
    all.push(...batch);
  }
  return (await Promise.all(all.map(readEntryFiles))).flat();
}

async function collectDroppedFiles(dt: DataTransfer): Promise<File[]> {
  const entries: FsEntryLike[] = [];
  for (const item of Array.from(dt.items ?? [])) {
    const entry = (item as unknown as { webkitGetAsEntry?: () => FsEntryLike | null }).webkitGetAsEntry?.();
    if (entry) entries.push(entry);
  }
  if (entries.length > 0) {
    const collected = (await Promise.all(entries.map(readEntryFiles))).flat();
    if (collected.length > 0) return collected;
  }
  return Array.from(dt.files ?? []);
}

function mergeFilesByName(prev: File[], incoming: File[]): File[] {
  const map = new Map<string, File>();
  for (const file of prev) map.set(file.name.toLowerCase(), file);
  for (const file of incoming) map.set(file.name.toLowerCase(), file);
  return [...map.values()];
}

export function ImportDataDialog({ hasActiveProject, existingArmatures, onImport, onClose }: ImportDataDialogProps) {
  const [mode, setMode] = useState<'current' | 'new'>(hasActiveProject ? 'current' : 'new');
  const [files, setFiles] = useState<File[]>([]);
  const [preview, setPreview] = useState<ImportPackagePreview | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [conflictPolicy, setConflictPolicy] = useState<'rename' | 'replace'>('rename');
  const [mergeTextures, setMergeTextures] = useState(true);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [submitError, setSubmitError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const addMoreInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const inspectSeq = useRef(0);

  useEffect(() => {
    if (!hasActiveProject && mode === 'current') setMode('new');
  }, [hasActiveProject, mode]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (!busy) onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [busy, onClose]);

  const applySelection = useCallback((nextFiles: File[]) => {
    setFiles(nextFiles);
    setSubmitError(null);
    setProgress('');
    const seq = ++inspectSeq.current;
    if (nextFiles.length === 0) { setPreview(null); setInspecting(false); return; }
    setInspecting(true);
    void inspectImportFiles(nextFiles)
      .then((result) => { if (seq === inspectSeq.current) { setPreview(result); setInspecting(false); } })
      .catch((error: unknown) => {
        if (seq !== inspectSeq.current) return;
        setPreview(null);
        setInspecting(false);
        setSubmitError(error instanceof Error ? error.message : String(error));
      });
  }, []);

  const replaceFiles = useCallback((list: FileList | File[] | null) => {
    const arr = list ? Array.from(list) : [];
    if (arr.length > 0) applySelection(arr);
  }, [applySelection]);

  const appendFiles = useCallback((list: FileList | File[] | null) => {
    const arr = list ? Array.from(list) : [];
    if (arr.length > 0) applySelection(mergeFilesByName(files, arr));
  }, [applySelection, files]);

  const collisions = useMemo(() => {
    if (!preview || mode !== 'current') return [];
    const existing = new Set(existingArmatures);
    return preview.armatureNames.filter((name) => existing.has(name));
  }, [existingArmatures, mode, preview]);

  const pathDisplay = useMemo(() => {
    if (files.length === 0) return '';
    if (preview?.primaryFileName) {
      return preview.companionCount > 0
        ? `${preview.primaryFileName}（+ ${preview.companionCount} 个配套文件）`
        : preview.primaryFileName;
    }
    return files.length === 1 ? files[0].name : `${files[0].name}（共 ${files.length} 个文件）`;
  }, [files, preview]);

  const allErrors = useMemo(() => [...(preview?.errors ?? []), ...(submitError ? [submitError] : [])], [preview, submitError]);
  const canSubmit = !busy && !inspecting && files.length > 0 && preview !== null && preview.errors.length === 0;

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setSubmitError(null);
    setProgress('正在解析导入数据…');
    try {
      const ok = await onImport({ mode, files, conflictPolicy, mergeTextures }, setProgress);
      setBusy(false);
      if (ok) onClose();
    } catch (error: unknown) {
      setBusy(false);
      setProgress('');
      setSubmitError(error instanceof Error ? error.message : String(error));
    }
  };

  const onDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setDragOver(false);
    if (busy) return;
    void collectDroppedFiles(event.dataTransfer).then((dropped) => {
      if (dropped.length === 0) return;
      if (files.length > 0) appendFiles(dropped);
      else replaceFiles(dropped);
    });
  };

  return (
    <div className="dialog-backdrop" data-import-dialog="" onClick={() => { if (!busy) onClose(); }} style={{ zIndex: 96 }}>
      <div className="panel dialog-panel" onClick={(event) => event.stopPropagation()} style={{ width: 540 }}>
        <div className="panel-head">
          <Icon name="folder" size={13} />
          <span className="panel-title">导入数据到项目</span>
          <span className="spacer" />
          <button className="head-btn" title="取消" disabled={busy} onClick={onClose}><Icon name="x" size={13} /></button>
        </div>

        <div className="dialog-body">
          <div className="seg-control" style={{ width: 'fit-content' }}>
            <button
              type="button"
              className={`seg-btn${mode === 'current' ? ' on' : ''}`}
              data-import-mode="current"
              disabled={!hasActiveProject || busy}
              title={hasActiveProject ? '把导入的元件并入当前工程' : '先打开一个工程才能并入当前项目'}
              onClick={() => setMode('current')}
            >
              导入到当前项目
            </button>
            <button
              type="button"
              className={`seg-btn${mode === 'new' ? ' on' : ''}`}
              data-import-mode="new"
              disabled={busy}
              onClick={() => setMode('new')}
            >
              导入到新项目
            </button>
          </div>

          <div className="import-path-row">
            <span className="dialog-row-label">数据路径：</span>
            <input
              className="dialog-input"
              data-import-path=""
              type="text"
              readOnly
              value={pathDisplay}
              placeholder="选择文件、文件夹，或拖拽数据到下方区域…"
            />
            <button type="button" className="btn" data-import-browse="" disabled={busy} onClick={() => fileInputRef.current?.click()}>
              浏览…
            </button>
            <button
              type="button"
              className="btn"
              data-import-folder=""
              disabled={busy}
              title="选择整个目录（自动匹配骨架、图集 JSON / atlas 与贴图 PNG）"
              onClick={() => folderInputRef.current?.click()}
            >
              文件夹…
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={IMPORT_ACCEPT}
              data-import-file-input=""
              style={{ display: 'none' }}
              onChange={(event) => { replaceFiles(event.target.files); event.target.value = ''; }}
            />
            <input
              ref={addMoreInputRef}
              type="file"
              multiple
              accept={IMPORT_ACCEPT}
              style={{ display: 'none' }}
              onChange={(event) => { appendFiles(event.target.files); event.target.value = ''; }}
            />
            <input
              ref={folderInputRef}
              type="file"
              multiple
              {...FOLDER_ATTRS}
              style={{ display: 'none' }}
              onChange={(event) => { replaceFiles(event.target.files); event.target.value = ''; }}
            />
          </div>

          <div
            className={`import-dropzone${dragOver ? ' drag-over' : ''}${files.length > 0 ? ' has-files' : ''}`}
            data-import-dropzone=""
            onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); setDragOver(true); }}
            onDragLeave={(event) => { event.preventDefault(); setDragOver(false); }}
            onDrop={onDrop}
          >
            {files.length === 0 ? (
              <div className="import-formats">
                <span className="import-formats-label">支持导入：</span>
                <div className="import-formats-list">
                  <div>DragonBones 数据文件（_ske.json、_ske.dbbin，可同选 _tex.json + .png）</div>
                  <div>DragonBones 工程 / 数据包（.dbproj、.zip）</div>
                  <div>Spine 4.x 数据（.json + .atlas + .png，自动烘焙动画）</div>
                  <div>BoneStudio 工程包（.bonestudio.json，含骨架与贴图）</div>
                  <div className="import-formats-hint">
                    提示：浏览器无法自动读取同目录的配套贴图，建议多选整组文件、点「文件夹…」、导入 .zip 或直接把文件夹拖到这里。
                  </div>
                </div>
              </div>
            ) : (
              <div className="import-preview" data-import-status="">
                <div className="import-preview-head">
                  <span className="import-format-badge" data-import-format="">
                    {inspecting ? '正在识别…' : (preview?.formatLabel ?? '未识别')}
                  </span>
                  {preview && preview.armatureNames.length > 0 && (
                    <span className="muted" style={{ fontSize: 11 }}>
                      {preview.armatureNames.length} 个元件：{preview.armatureNames.slice(0, 3).join('、')}{preview.armatureNames.length > 3 ? '…' : ''}
                    </span>
                  )}
                  <span className="spacer" style={{ flex: 1 }} />
                  <button type="button" className="chip" data-import-add-more="" disabled={busy} onClick={() => addMoreInputRef.current?.click()}>
                    + 补充文件
                  </button>
                  <button type="button" className="chip" data-import-clear="" disabled={busy} onClick={() => applySelection([])}>
                    清空
                  </button>
                </div>

                {preview && (preview.textureSummary || preview.imageSummary) && (
                  <div className="import-meta-row">
                    {preview.textureSummary && <span>图集：{preview.textureSummary}</span>}
                    {preview.imageSummary && <span>贴图：{preview.imageSummary}</span>}
                  </div>
                )}

                {preview && preview.files.length > 0 && (
                  <div className="import-file-list">
                    {preview.files.map((item, index) => (
                      <div key={`${item.name}-${index}`} className={`import-file-row role-${item.role}`}>
                        <span className="import-role-tag">{ROLE_LABELS[item.role] ?? item.role}</span>
                        <span className="import-file-name" title={item.name}>{item.name}</span>
                        {item.detail && <span className="import-file-detail">{item.detail}</span>}
                      </div>
                    ))}
                  </div>
                )}

                {mode === 'current' && preview && (collisions.length > 0 || preview.hasTexture) && (
                  <div className="import-options">
                    {collisions.length > 0 && (
                      <div className="import-option-row">
                        <span className="dialog-row-label">
                          同名元件（{collisions.slice(0, 2).join('、')}{collisions.length > 2 ? '…' : ''}）
                        </span>
                        <select
                          data-import-conflict=""
                          value={conflictPolicy}
                          disabled={busy}
                          onChange={(event) => setConflictPolicy(event.target.value as 'rename' | 'replace')}
                        >
                          <option value="rename">保留两者（自动重命名）</option>
                          <option value="replace">替换同名元件</option>
                        </select>
                      </div>
                    )}
                    {preview.hasTexture && (
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          data-import-merge-tex=""
                          checked={mergeTextures}
                          disabled={busy}
                          onChange={(event) => setMergeTextures(event.target.checked)}
                        />
                        合并纹理到当前项目图集
                      </label>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {allErrors.length > 0 && (
            <div className="import-error" data-import-error="" role="alert">
              {allErrors.map((msg, i) => <div key={i}>{msg}</div>)}
            </div>
          )}
          {preview && preview.warnings.length > 0 && (
            <div className="import-warning" data-import-warning="">
              {preview.warnings.map((msg, i) => <div key={i}>{msg}</div>)}
            </div>
          )}
          {progress && <div className="import-progress" data-import-progress="">{progress}</div>}
        </div>

        <div className="dialog-foot">
          <button type="button" className="btn btn-primary" data-import-ok="" disabled={!canSubmit} onClick={() => { void submit(); }}>
            {busy ? '导入中…' : '完成'}
          </button>
          <button type="button" className="btn" data-import-cancel="" disabled={busy} onClick={onClose}>取消</button>
        </div>
      </div>
    </div>
  );
}
