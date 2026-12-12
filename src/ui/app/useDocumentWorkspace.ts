import { useCallback, useEffect, useMemo, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { Player } from '../../core/player';
import type { DbTextureAtlasData } from '../../core/types';
import { describeAutosaveAge, readAutosave } from '../../core/project/autosave';
import { coverKey, writeCover } from '../../core/project/covers';
import {
  clearRecents, pushRecent, removeRecent, sanitizeRecentsList, writeRecents,
  type GuideLine, type RecentEntry, type RecentInput,
} from '../../core/project/settings';
import { emptySheetSkeleton, emptySkeleton } from '../../core/project/newProject';
import { closeOne, closeOthers, nextActiveAfterClose } from '../../core/documents';
import { decodeDbbin } from '../../core/parse/dbbinDecode';
import { parseTextureAtlas } from '../../core/parse/texture';
import { serializeSkeletonData } from '../../core/parse/ske';
import { snapshotArmature } from '../../core/editing';
import { addArmature, removeArmature, type SymbolKind } from '../../core/armatureEdit';
import { removeRegion, removeSubTexture } from '../../core/textureEdit';
import { slotDisplayUsage } from '../../core/library';
import { isSheetArmature } from '../../core/sheetEdit';
import { assertWritable } from '../../core/readonlyGuard';
import { renderCover } from '../../render/coverRenderer';
import { renderCoverAnimation, type CoverAnimation } from '../../render/coverAnimation';
import { isImageFile } from '../fileTypes';
import { attachRelativePath, resolveDbprojCompanionFiles } from '../folderFiles';
import { getDesktopBridge } from './desktopBridge';
import type { ConfirmRequest } from '../ConfirmDialog';
import type { NewProjectKind } from '../NewProjectDialog';
import { validateWorkspaceProjectName, type PromptRequest } from '../PromptDialog';
import { libraryGroupsFor, loadImportPackage } from '../packageImport';
import {
  AI_ROOT, blobToDataUrl, computeDocumentSignature, decodeSurfaceBones, fetchSamplePreview,
  isDocumentDirty, makeCollabKey, rootOf, uniqueProjectName, workspaceSaveReason,
  type AiProjectState, type NoticeAction, type OpenDocument, type PendingLoad, type SampleDef, type WorkspaceSaveResult,
} from './appHelpers';

function revokeBlobIfUnused(url: string | null | undefined, remaining: readonly OpenDocument[]): void {
  if (!url || !url.startsWith('blob:')) return;
  if (remaining.some((doc) => doc.atlasUrl === url)) return;
  URL.revokeObjectURL(url);
}

function decodeBase64Bytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export interface UseDocumentWorkspaceParams {
  player: Player | null;
  playerRef: MutableRefObject<Player | null>;
  documents: OpenDocument[];
  setDocuments: Dispatch<SetStateAction<OpenDocument[]>>;
  activeDocId: string | null;
  setActiveDocId: Dispatch<SetStateAction<string | null>>;
  showWelcome: boolean;
  setWelcomeActive: Dispatch<SetStateAction<boolean>>;
  docSeq: MutableRefObject<number>;
  atlasUrl: string | null;
  setAtlasUrl: Dispatch<SetStateAction<string | null>>;
  textureData: DbTextureAtlasData | null;
  setTextureData: Dispatch<SetStateAction<DbTextureAtlasData | null>>;
  samples: SampleDef[];
  setSamples: Dispatch<SetStateAction<SampleDef[]>>;
  samplesReady: boolean;
  setSamplesReady: Dispatch<SetStateAction<boolean>>;
  aiProjects: SampleDef[] | null;
  setAiProjects: Dispatch<SetStateAction<SampleDef[] | null>>;
  aiState: Record<string, AiProjectState>;
  setAiState: Dispatch<SetStateAction<Record<string, AiProjectState>>>;
  /** 判断某个文档页签当前是否被 AI 锁定（按 Tab 粒度） */
  isDocLocked?: (doc: OpenDocument) => boolean;
  /** 用户主动关闭了某个正被 AI 锁定的页签 */
  onCloseLockedDoc?: (collabKey: string) => void;
  covers: Record<string, string>;
  setCovers: Dispatch<SetStateAction<Record<string, string>>>;
  coverTargetRef: MutableRefObject<string | null>;
  speed: number;
  loop: boolean;
  editModeRef: MutableRefObject<'armature' | 'animation'>;
  changeEditMode: (mode: 'armature' | 'animation') => void;
  modelVersion: number;
  historyState: { canUndo: boolean; canRedo: boolean };
  deleteConfirmation: boolean;
  libraryNode: string | null;
  setLibraryNode: Dispatch<SetStateAction<string | null>>;
  libraryHighlight: string | null;
  setLibraryHighlight: Dispatch<SetStateAction<string | null>>;
  setPlayer: Dispatch<SetStateAction<Player | null>>;
  setSelectedBone: Dispatch<SetStateAction<string | null>>;
  setSelectedSlot: Dispatch<SetStateAction<string | null>>;
  setHiddenSlots: Dispatch<SetStateAction<Set<string>>>;
  setLockedBones: Dispatch<SetStateAction<Set<string>>>;
  setLockedSlots: Dispatch<SetStateAction<Set<string>>>;
  setGuides: Dispatch<SetStateAction<GuideLine[]>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setNotice: Dispatch<SetStateAction<string | null>>;
  setNoticeAction?: Dispatch<SetStateAction<NoticeAction | null>>;
  onPromptAttachLibrary?: () => void;
  setDecodeStats: Dispatch<SetStateAction<{ surfaces: number; pending: string[] } | null>>;
  setModelVersion: Dispatch<SetStateAction<number>>;
  setFitToken: Dispatch<SetStateAction<number>>;
  setHistoryState: Dispatch<SetStateAction<{ canUndo: boolean; canRedo: boolean }>>;
  setRecents: Dispatch<SetStateAction<RecentEntry[]>>;
  setShowNewProject: Dispatch<SetStateAction<boolean>>;
  setShowNewSymbol: Dispatch<SetStateAction<boolean>>;
  setConfirmAsk: Dispatch<SetStateAction<ConfirmRequest | null>>;
  setPromptAsk: Dispatch<SetStateAction<PromptRequest | null>>;
  pending: MutableRefObject<PendingLoad>;
  projectRef: MutableRefObject<Record<string, unknown> | null>;
  projectNameRef: MutableRefObject<string>;
  workspaceRef: MutableRefObject<string>;
  externalPathRef: MutableRefObject<string>;
  history: MutableRefObject<{ stack: string[]; index: number }>;
  resetTransientSelection: () => void;
  onDropImagesWhenActive?: (files: File[]) => void;
  closeProject: () => void;
  pushHistory: (snapshotOverride?: string | null) => void;
  refresh: () => void;
  flash: (message: string, duration?: number) => void;
  pushEventToast: (text: string) => void;
}

export function useDocumentWorkspace({
  player,
  playerRef,
  documents,
  setDocuments,
  activeDocId,
  setActiveDocId,
  showWelcome,
  setWelcomeActive,
  docSeq,
  atlasUrl,
  setAtlasUrl,
  textureData,
  setTextureData,
  samples,
  setSamples,
  samplesReady,
  setSamplesReady,
  aiProjects,
  setAiProjects,
  aiState,
  setAiState,
  isDocLocked,
  onCloseLockedDoc,
  covers,
  setCovers,
  coverTargetRef,
  speed,
  loop,
  editModeRef,
  changeEditMode,
  modelVersion,
  historyState,
  deleteConfirmation,
  libraryNode,
  setLibraryNode,
  libraryHighlight,
  setLibraryHighlight,
  setPlayer,
  setSelectedBone,
  setSelectedSlot,
  setHiddenSlots,
  setLockedBones,
  setLockedSlots,
  setGuides: _setGuides,
  setError,
  setNotice,
  setNoticeAction,
  onPromptAttachLibrary,
  setDecodeStats,
  setModelVersion,
  setFitToken,
  setHistoryState,
  setRecents,
  setShowNewProject,
  setShowNewSymbol,
  setConfirmAsk,
  setPromptAsk,
  pending,
  projectRef,
  projectNameRef,
  workspaceRef,
  externalPathRef,
  history,
  resetTransientSelection,
  onDropImagesWhenActive,
  closeProject,
  pushHistory,
  refresh,
  flash,
  pushEventToast,
}: UseDocumentWorkspaceParams) {
  void _setGuides;
  const documentsRef = useRef(documents);
  documentsRef.current = documents;
  const isDocLockedRef = useRef<(doc: OpenDocument) => boolean>(isDocLocked ?? (() => false));
  isDocLockedRef.current = isDocLocked ?? (() => false);
  const onCloseLockedDocRef = useRef(onCloseLockedDoc);
  onCloseLockedDocRef.current = onCloseLockedDoc;
  const docNeedsSave = useCallback((doc: OpenDocument) => !isDocLockedRef.current(doc) && isDocumentDirty(doc, modelVersionRef.current), []);
  /** 编辑代数的 ref 镜像：供不依赖 React 生命周期的回调读取 */
  const modelVersionRef = useRef(modelVersion);
  modelVersionRef.current = modelVersion;

  const activateDocument = useCallback((id: string) => {
    setWelcomeActive(false);
    if (id === activeDocId) return;
    const list = documentsRef.current;
    const doc = list.find((entry) => entry.id === id);
    if (!doc) return;
    // 切离当前页签前把末尾尚未压栈的编辑态落进它的 history，避免切回来时丢失可撤销态
    const leaving = playerRef.current;
    const leavingNow = snapshotArmature(leaving);
    let leavingHistory = history.current;
    const currentDoc = list.find((entry) => entry.id === activeDocId);
    if (leavingNow && currentDoc && !isDocLockedRef.current(currentDoc)
      && leavingHistory.index === leavingHistory.stack.length - 1
      && leavingHistory.stack[leavingHistory.index] !== leavingNow) {
      const nextStack = [...leavingHistory.stack, leavingNow];
      if (nextStack.length > 61) nextStack.shift();
      leavingHistory = { stack: nextStack, index: nextStack.length - 1 };
    }
    const leavingDirty = leaving && currentDoc ? docNeedsSave(currentDoc) : false;
    setDocuments((prev) => prev.map((entry) => (
      entry.id === activeDocId ? { ...entry, history: leavingHistory, dirty: leavingDirty } : entry
    )));
    history.current = doc.history;
    const targetNow = snapshotArmature(doc.player);
    const targetDirty = Boolean(
      targetNow && doc.history.index === doc.history.stack.length - 1
      && doc.history.stack[doc.history.index] !== targetNow,
    );
    setHistoryState({
      canUndo: doc.history.index > 0 || targetDirty,
      canRedo: doc.history.index < doc.history.stack.length - 1,
    });
    doc.player.loopOverride = loop;
    playerRef.current = doc.player;
    projectRef.current = doc.project ?? null;
    projectNameRef.current = doc.projectName ?? '';
    workspaceRef.current = doc.workspaceName ?? '';
    externalPathRef.current = doc.externalPath ?? '';
    setPlayer(doc.player);
    setActiveDocId(doc.id);
    setAtlasUrl(doc.atlasUrl);
    setTextureData(doc.texture);
    resetTransientSelection();
    setModelVersion((value) => value + 1);
    setFitToken((value) => value + 1);
    refresh();
  }, [
    activeDocId, docNeedsSave, externalPathRef, history, loop, playerRef, projectNameRef, projectRef, refresh,
    resetTransientSelection, setActiveDocId, setAtlasUrl, setDocuments, setFitToken,
    setHistoryState, setModelVersion, setPlayer, setTextureData, setWelcomeActive, workspaceRef,
  ]);

  const performCloseDocumentById = useCallback((id: string) => {
    const closing = documents.find((entry) => entry.id === id);
    const remaining = closeOne(documents, id);
    if (closing) {
      if (isDocLockedRef.current(closing)) onCloseLockedDocRef.current?.(closing.collabKey);
      closing.player.playing = false;
      revokeBlobIfUnused(closing.atlasUrl, remaining);
    }
    if (id !== activeDocId) {
      setDocuments(remaining);
      return;
    }
    if (remaining.length === 0) {
      closeProject();
      return;
    }
    const nextId = nextActiveAfterClose(documents, id);
    const target = remaining.find((entry) => entry.id === nextId) ?? remaining[0];
    history.current = target.history;
    const targetNow = snapshotArmature(target.player);
    const targetDirty = Boolean(
      targetNow && target.history.index === target.history.stack.length - 1
      && target.history.stack[target.history.index] !== targetNow,
    );
    setHistoryState({
      canUndo: target.history.index > 0 || targetDirty,
      canRedo: target.history.index < target.history.stack.length - 1,
    });
    target.player.loopOverride = loop;
    playerRef.current = target.player;
    projectRef.current = target.project ?? null;
    projectNameRef.current = target.projectName ?? '';
    workspaceRef.current = target.workspaceName ?? '';
    externalPathRef.current = target.externalPath ?? '';
    setPlayer(target.player);
    setActiveDocId(target.id);
    setAtlasUrl(target.atlasUrl);
    setTextureData(target.texture);
    resetTransientSelection();
    setDocuments(remaining);
    setModelVersion((value) => value + 1);
    setFitToken((value) => value + 1);
    refresh();
  }, [
    activeDocId, closeProject, documents, externalPathRef, history, loop, playerRef, projectNameRef, projectRef,
    refresh, resetTransientSelection, setActiveDocId, setAtlasUrl, setDocuments, setFitToken,
    setHistoryState, setModelVersion, setPlayer, setTextureData, workspaceRef,
  ]);

  const closeDocumentById = useCallback((id: string) => {
    const closing = documents.find((entry) => entry.id === id);
    if (!closing) return;
    if (docNeedsSave(closing)) {
      setConfirmAsk({
        title: '未保存的更改',
        message: `项目「${closing.name}」尚未保存，关闭将丢失未保存的更改，确定关闭吗？`,
        confirmLabel: '确认关闭',
        cancelLabel: '取消',
        tone: 'warn',
        onConfirm: () => performCloseDocumentById(id),
      });
      return;
    }
    performCloseDocumentById(id);
  }, [docNeedsSave, documents, performCloseDocumentById, setConfirmAsk]);

  const performCloseOtherDocuments = useCallback((id: string) => {
    if (documents.length <= 1) return;
    if (id !== activeDocId) activateDocument(id);
    const kept = closeOthers(documents, id);
    for (const doc of documents) {
      if (doc.id !== id) {
        if (isDocLockedRef.current(doc)) onCloseLockedDocRef.current?.(doc.collabKey);
        doc.player.playing = false;
        revokeBlobIfUnused(doc.atlasUrl, kept);
      }
    }
    setDocuments(kept);
    flash('已关闭其他文档');
  }, [activateDocument, activeDocId, documents, flash, setDocuments]);

  const closeOtherDocuments = useCallback((id: string) => {
    if (documents.length <= 1) return;
    const dirtyOthers = documents.filter((doc) => doc.id !== id && docNeedsSave(doc));
    if (dirtyOthers.length > 0) {
      const names = dirtyOthers.map((d) => `「${d.name}」`).join('、');
      setConfirmAsk({
        title: '未保存的更改',
        message: `${names} 尚未保存，关闭其他文档将丢失这些更改，确定继续吗？`,
        confirmLabel: '确认关闭',
        cancelLabel: '取消',
        tone: 'warn',
        onConfirm: () => performCloseOtherDocuments(id),
      });
      return;
    }
    performCloseOtherDocuments(id);
  }, [docNeedsSave, documents, performCloseOtherDocuments, setConfirmAsk]);

  const revealDocumentFolder = useCallback((id: string) => {
    const doc = documents.find((entry) => entry.id === id);
    if (!doc) return;
    if (doc.externalPath) {
      const bridge = getDesktopBridge();
      if (bridge) {
        void bridge.revealPath(doc.externalPath).then((ok) => {
          if (!ok) flash('找不到项目所在文件或目录');
        });
        return;
      }
      void fetch('/api/reveal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ absPath: doc.externalPath }),
      }).then((response) => {
        if (!response.ok) flash('找不到项目所在文件或目录');
      }).catch(() => flash('打不开项目所在文件夹'));
      return;
    }
    const source = doc.dirSource === 'ai' ? 'ai' : 'samples';
    if (doc.sampleDir === undefined && source !== 'ai') {
      flash('这份文档没有磁盘目录。从本机文件打开时，浏览器不提供路径');
      return;
    }
    void fetch('/api/reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source, dir: doc.sampleDir ?? '' }),
    }).then((response) => {
      if (response.ok) return;
      flash(response.status === 404 ? '找不到项目所在文件夹' : '打不开项目所在文件夹');
    }).catch(() => flash('打不开项目所在文件夹'));
  }, [documents, flash]);

  const closeAllDocuments = useCallback(() => {
    const dirtyDocs = documents.filter((doc) => docNeedsSave(doc));
    const run = () => {
      for (const doc of documents) {
        if (isDocLockedRef.current(doc)) onCloseLockedDocRef.current?.(doc.collabKey);
      }
      closeProject();
    };
    if (dirtyDocs.length > 0) {
      const names = dirtyDocs.map((d) => `「${d.name}」`).join('、');
      setConfirmAsk({
        title: '未保存的更改',
        message: `${names} 尚未保存，关闭全部将丢失未保存的更改，确定继续吗？`,
        confirmLabel: '确认关闭',
        cancelLabel: '取消',
        tone: 'warn',
        onConfirm: run,
      });
      return;
    }
    run();
  }, [closeProject, docNeedsSave, documents, setConfirmAsk]);

  const hasDirtyDocuments = useMemo(
    () => documents.some((doc) => docNeedsSave(doc)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [documents, modelVersion, historyState, textureData, docNeedsSave],
  );

  const requestCloseWindow = useCallback((onProceed: () => void) => {
    const dirtyDocs = documents.filter((doc) => {
      if (isDocLockedRef.current(doc)) return false;
      if (doc.savedContentSignature === undefined) return docNeedsSave(doc);
      const active = doc.id === activeDocId;
      return doc.savedContentSignature !== computeDocumentSignature(
        doc.player, active ? textureData : doc.texture, active ? atlasUrl : doc.atlasUrl,
      );
    });
    if (dirtyDocs.length === 0) {
      onProceed();
      return;
    }
    const names = dirtyDocs.map((d) => `「${d.name}」`).join('、');
    setConfirmAsk({
      title: '未保存的更改',
      message: `${names} 尚未保存，退出应用将丢失未保存的更改，确定退出吗？`,
      confirmLabel: '确认退出',
      cancelLabel: '取消',
      tone: 'warn',
      onConfirm: onProceed,
    });
  }, [activeDocId, atlasUrl, docNeedsSave, documents, setConfirmAsk, textureData]);

  useEffect(() => {
    if (!activeDocId) return;
    setDocuments((prev) => {
      let changed = false;
      const next = prev.map((entry) => {
        if (entry.id !== activeDocId) return entry;
        if (isDocLockedRef.current(entry)) return entry;
        const dirty = isDocumentDirty(entry, modelVersion);
        if (Boolean(entry.dirty) === dirty) return entry;
        changed = true;
        return { ...entry, dirty };
      });
      return changed ? next : prev;
    });
  }, [activeDocId, modelVersion, historyState, textureData, setDocuments]);

  const refreshAiProjects = useCallback(async () => {
    try {
      const response = await fetch(`${AI_ROOT}/manifest.json`, { cache: 'no-store' });
      const data = (response.ok ? await response.json() : { samples: [] }) as { samples?: SampleDef[] };
      setAiProjects((data.samples ?? []).map((entry) => ({ ...entry, root: AI_ROOT })));
    } catch {
      setAiProjects([]);
    }
  }, [setAiProjects]);

  useEffect(() => {
    fetch('/dbsamples/manifest.json')
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`manifest ${response.status}`))))
      .then((data) => setSamples(data.samples ?? []))
      .catch(() => setSamples([]))
      .finally(() => setSamplesReady(true));
    void refreshAiProjects();
  }, [refreshAiProjects, setSamples, setSamplesReady]);

  useEffect(() => {
    let alive = true;
    void fetch('/api/recents', { cache: 'no-store' })
      .then(async (res) => {
        const ct = res.headers.get('content-type') ?? '';
        if (!res.ok || !ct.includes('application/json')) return null;
        return res.json() as Promise<{ recents?: unknown }>;
      })
      .then((data) => {
        if (!alive || !data || !Array.isArray(data.recents)) return;
        const normalized = sanitizeRecentsList(data.recents);
        if (normalized.length > 0 || getDesktopBridge()) {
          writeRecents(window.localStorage, normalized);
          setRecents(normalized);
        }
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [setRecents]);

  const recordRecent = useCallback((entry: RecentInput) => {
    const next = pushRecent(window.localStorage, entry);
    setRecents(next);
    if (getDesktopBridge()) {
      void fetch('/api/recents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(entry),
      })
        .then(async (res) => (res.ok ? res.json() as Promise<{ recents?: unknown }> : null))
        .then((data) => {
          if (!data || !Array.isArray(data.recents)) return;
          const synced = sanitizeRecentsList(data.recents);
          writeRecents(window.localStorage, synced);
          setRecents(synced);
        })
        .catch(() => undefined);
    }
  }, [setRecents]);

  const removeRecentEntry = useCallback((entry: RecentEntry) => {
    const next = removeRecent(window.localStorage, entry);
    setRecents(next);
    if (getDesktopBridge()) {
      void fetch('/api/recents', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: entry.kind, name: entry.name, filePath: entry.filePath }),
      }).catch(() => undefined);
    }
  }, [setRecents]);

  const clearRecentEntries = useCallback(() => {
    clearRecents(window.localStorage);
    setRecents([]);
    if (getDesktopBridge()) {
      void fetch('/api/recents', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clearAll: true }),
      }).catch(() => undefined);
    }
    flash('已清除最近打开记录');
  }, [flash, setRecents]);

  const revokeAtlas = useCallback(() => {
    setAtlasUrl((current) => {
      revokeBlobIfUnused(current, documents);
      return null;
    });
  }, [documents, setAtlasUrl]);

  const buildPlayer = useCallback((next: PendingLoad, opts?: { focus?: boolean }): OpenDocument | null => {
    if (!next.skeleton) return null;
    try {
      const instance = new Player(next.skeleton, next.texture ?? null, {
        onSpinePreviewError: (error) => setNotice(`Spine 原生预览加载失败：${error instanceof Error ? error.message : String(error)}`),
        onAction: (action) => {
          const item = action as { name?: string; gotoAndPlay?: string };
          const label = item.name ?? item.gotoAndPlay ?? 'action';
          pushEventToast((item.gotoAndPlay ? '⚡ 跳转：' : '⚡ 事件：') + label);
        },
      });
      instance.speed = speed;
      instance.loopOverride = loop;
      instance.playing = false;
      instance.setupPose = true;
      instance.position = 0;
      if (next.initialArmature && instance.armatureNames().includes(next.initialArmature)) {
        instance.setArmature(next.initialArmature);
        instance.setupPose = true;
        instance.position = 0;
      }
      instance.applyPose();
      const baseline = snapshotArmature(instance);
      const docHistory = baseline ? { stack: [baseline], index: 0 } : { stack: [], index: -1 };
      const docId = `doc-${++docSeq.current}`;
      const docName = next.projectName || instance.doc.name || `未命名文档 ${docSeq.current}`;
      const newDoc: OpenDocument = {
        id: docId,
        name: docName,
        collabKey: makeCollabKey(docId, docName, next.workspaceName),
        player: instance,
        atlasUrl: next.imageUrl ?? null,
        texture: next.texture ?? null,
        history: docHistory,
        sampleDir: next.sampleDir,
        dirSource: next.dirSource,
        project: next.project,
        projectName: next.projectName,
        workspaceName: next.workspaceName,
        savedSignature: baseline ?? '',
        savedContentSignature: computeDocumentSignature(instance, next.texture ?? null, next.imageUrl ?? null),
        dirty: false,
        externalPath: next.externalPath,
      };
      const focus = opts?.focus !== false;
      if (!focus) {
        // 后台静默打开（如 AI 开始协作某工程）：不抢占用户当前编辑的 Tab 或欢迎页焦点
        setDocuments((prev) => [...prev, newDoc]);
        return newDoc;
      }
      // 切离当前活动页签前把末尾未压栈编辑态落盘进其 history
      const leaving = playerRef.current;
      const leavingNow = snapshotArmature(leaving);
      const leavingDoc = documentsRef.current.find((entry) => entry.id === activeDocId);
      let leavingHistory = history.current;
      if (leavingNow && leavingDoc && !isDocLockedRef.current(leavingDoc)
        && leavingHistory.index === leavingHistory.stack.length - 1
        && leavingHistory.stack[leavingHistory.index] !== leavingNow) {
        const nextStack = [...leavingHistory.stack, leavingNow];
        if (nextStack.length > 61) nextStack.shift();
        leavingHistory = { stack: nextStack, index: nextStack.length - 1 };
      }
      const leavingDirty = leaving && leavingDoc ? docNeedsSave(leavingDoc) : false;

      changeEditMode('armature');
      setPlayer(instance);
      setAtlasUrl(next.imageUrl ?? null);
      setTextureData(next.texture ?? null);
      resetTransientSelection();
      setHiddenSlots(new Set());
      setLockedBones(new Set());
      setLockedSlots(new Set());
      setError(null);
      projectRef.current = next.project ?? null;
      projectNameRef.current = next.projectName ?? '';
      workspaceRef.current = next.workspaceName ?? '';
      externalPathRef.current = next.externalPath ?? '';
      if (next.workspaceName) coverTargetRef.current = coverKey('workspace', next.workspaceName);
      history.current = docHistory;
      setHistoryState({ canUndo: false, canRedo: false });
      setDocuments((prev) => [
        ...prev.map((entry) => (
          entry.id === activeDocId ? { ...entry, history: leavingHistory, dirty: leavingDirty } : entry
        )),
        newDoc,
      ]);
      setActiveDocId(docId);
      setWelcomeActive(false);
      setFitToken((value) => value + 1);
      refresh();
      return newDoc;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    }
  }, [
    activeDocId, changeEditMode, coverTargetRef, docNeedsSave, docSeq, externalPathRef, history, loop, playerRef, projectNameRef, projectRef,
    pushEventToast, refresh, resetTransientSelection, setActiveDocId, setAtlasUrl, setDocuments,
    setError, setFitToken, setHiddenSlots, setHistoryState, setLockedBones, setLockedSlots,
    setNotice, setPlayer, setTextureData, setWelcomeActive, speed, workspaceRef,
  ]);

  const restoreAutosave = useCallback(() => {
    if (!assertWritable('restoreAutosave')) return;
    if (typeof window === 'undefined') return;
    const record = readAutosave(window.localStorage);
    if (!record) {
      setNotice('没有可恢复的自动保存');
      return;
    }
    setNotice('恢复自动保存（' + describeAutosaveAge(record) + '）');
    buildPlayer({ skeleton: record.doc, projectName: record.name });
  }, [buildPlayer, setNotice]);

  const publishDecode = useCallback((decoded: ReturnType<typeof decodeDbbin>) => {
    setDecodeStats({ surfaces: decoded.stats.surfaces, pending: decoded.stats.pending });
    if (import.meta.env.DEV) {
      (window as unknown as Record<string, unknown>).__boneStudioDecode = {
        surfaces: decoded.stats.surfaces,
        pending: decoded.stats.pending,
        surfaceBones: decodeSurfaceBones(decoded.json),
      };
    }
    return decoded.json;
  }, [setDecodeStats]);

  const postWorkspaceSave = useCallback(async (
    name: string,
    skeleton: unknown,
    texture: DbTextureAtlasData | null,
    imageUrl: string | null,
    overwrite: boolean,
  ): Promise<WorkspaceSaveResult> => {
    const image = imageUrl ? await blobToDataUrl(imageUrl) : null;
    let response: Response;
    try {
      response = await fetch('/api/projects/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, skeleton, texture: texture ?? undefined, image: image ?? undefined, overwrite }),
      });
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
    if (response.status === 404) return { ok: false, reason: 'unavailable' };
    if (response.ok) return { ok: true, name };
    const detail = await response.json().catch(() => null) as { error?: string; holder?: { displayName?: string } } | null;
    if (response.status === 409) {
      return detail?.error === 'exists'
        ? { ok: false, reason: 'exists' }
        : { ok: false, reason: 'locked', detail: detail?.holder?.displayName ?? 'agent' };
    }
    if (response.status === 400) return { ok: false, reason: 'invalid' };
    return { ok: false, reason: 'error', detail: detail?.error ?? `HTTP ${response.status}` };
  }, []);

  const noticeSaveFailure = useCallback((result: Extract<WorkspaceSaveResult, { ok: false }>) => {
    if (result.reason === 'exists') setNotice('同名工程已存在，换一个名字再保存');
    else if (result.reason === 'locked') setNotice(`工程正被 ${result.detail ?? 'agent'} 编辑，等它结束再保存`);
    else if (result.reason === 'invalid') setNotice('工程名只能用英文、数字、下划线、点或连字符');
    else if (result.reason === 'unavailable') setNotice('保存到工作区失败，请检查工作区目录权限或使用「项目另存为…」导出 .dbproj');
    else setNotice(`保存到项目失败：${result.detail ?? '未知错误'}`);
  }, [setNotice]);

  const loadSamplePayload = useCallback(async (sample: SampleDef) => {
    const binary = sample.skeleton.toLowerCase().endsWith('.dbbin');
    const fetchInit: RequestInit | undefined = sample.root === AI_ROOT ? { cache: 'no-store' } : undefined;
    const [skeleton, texture, image] = await Promise.all([
      binary
        ? fetch(`${rootOf(sample)}/${sample.skeleton}`, { cache: 'no-store' })
          .then((response) => response.arrayBuffer())
          .then((buffer) => publishDecode(decodeDbbin(buffer)))
        : fetch(`${rootOf(sample)}/${sample.skeleton}`, fetchInit).then((response) => response.json()),
      fetch(`${rootOf(sample)}/${sample.texture}`, fetchInit).then((response) => response.json()),
      fetch(`${rootOf(sample)}/${sample.image}`, fetchInit).then((response) => response.blob()),
    ]);
    return { skeleton, texture: texture as DbTextureAtlasData, image };
  }, [publishDecode]);

  const loadSample = useCallback(async (sample: SampleDef, opts?: { focus?: boolean }): Promise<OpenDocument | null> => {
    const sampleDir = sample.skeleton.replace(/\\/g, '/').split('/').slice(0, -1).join('/');
    const dirSource: 'samples' | 'ai' = sample.root === AI_ROOT ? 'ai' : 'samples';
    // 同项目 Tab 去重：已打开就直接复用，不重复开多个同名 Tab
    const existing = documentsRef.current.find((doc) => (
      dirSource === 'ai'
        ? (doc.workspaceName === sample.name || doc.collabKey === sample.name)
        : (doc.dirSource === 'samples' && doc.sampleDir === sampleDir && doc.name === (sample.name || doc.name))
    ));
    if (existing) {
      if (opts?.focus !== false) activateDocument(existing.id);
      return existing;
    }
    try {
      const { skeleton, texture, image } = await loadSamplePayload(sample);
      const url = URL.createObjectURL(image);
      if (opts?.focus !== false) {
        if (dirSource === 'ai') recordRecent({ kind: 'workspace', name: sample.name });
        else if (!sample.root) recordRecent({ kind: 'sample', name: sample.name });
      }
      coverTargetRef.current = coverKey(dirSource === 'ai' ? 'workspace' : 'sample', sample.name);
      const next: PendingLoad = {
        skeleton,
        texture,
        imageUrl: url,
        projectName: dirSource === 'ai' ? sample.name : undefined,
        sampleDir,
        dirSource,
        workspaceName: dirSource === 'ai' ? sample.name : undefined,
      };
      pending.current = next;
      return buildPlayer(next, opts);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    }
  }, [activateDocument, buildPlayer, coverTargetRef, loadSamplePayload, pending, recordRecent, setError]);

  /** 在项目 Tabs 中打开或聚焦某个工作区工程（去重；focus=false 用于 AI 后台静默开 Tab） */
  const openWorkspaceTab = useCallback(async (
    name: string,
    opts?: { focus?: boolean; animation?: string | null; frame?: number | null; play?: boolean },
  ): Promise<OpenDocument | null> => {
    const applyView = (doc: OpenDocument | null) => {
      if (!doc || opts?.focus === false) return doc;
      if (opts?.animation && doc.player.animationNames().includes(opts.animation)) {
        doc.player.setAnimation(opts.animation);
        changeEditMode('animation');
        doc.player.setupPose = false;
      }
      if (typeof opts?.frame === 'number' && Number.isFinite(opts.frame)) {
        doc.player.setupPose = false;
        doc.player.playing = false;
        doc.player.seek(Math.round(opts.frame));
      }
      if (opts?.play) {
        doc.player.setupPose = false;
        doc.player.play();
      }
      if (opts?.animation || typeof opts?.frame === 'number' || opts?.play) {
        setModelVersion((v) => v + 1);
        refresh();
      }
      return doc;
    };

    const existing = documentsRef.current.find((doc) => doc.workspaceName === name || doc.collabKey === name);
    if (existing) {
      if (opts?.focus !== false) activateDocument(existing.id);
      return applyView(existing);
    }

    let entry = aiProjects?.find((e) => e.name === name) ?? null;
    if (!entry) {
      // AI 可能刚新建工程，manifest 还没刷新到前端状态，实时拉取一次
      try {
        const res = await fetch(`${AI_ROOT}/manifest.json`, { cache: 'no-store' });
        if (res.ok) {
          const data = (await res.json()) as { samples?: SampleDef[] };
          const list = (data.samples ?? []).map((item) => ({ ...item, root: AI_ROOT }));
          setAiProjects(list);
          entry = list.find((e) => e.name === name) ?? null;
        }
      } catch { /* ignore */ }
    }
    if (!entry) {
      if (opts?.focus !== false) setNotice(`找不到工作区工程「${name}」`);
      return null;
    }
    const opened = await loadSample(entry, { focus: opts?.focus });
    return applyView(opened);
  }, [activateDocument, aiProjects, changeEditMode, loadSample, refresh, setAiProjects, setModelVersion, setNotice]);

  const openExternalFromDisk = useCallback(async (
    req: { paths?: string[]; dirPath?: string },
  ): Promise<{ ok: true } | { ok: false; reason: 'not_found' | 'error'; message: string }> => {
    try {
      const res = await fetch('/api/external/read', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req),
      });
      const data = await res.json().catch(() => null) as {
        ok?: boolean;
        reason?: string;
        error?: string;
        isFolder?: boolean;
        primaryPath?: string;
        files?: Array<{ name: string; relativePath: string; mime: string; base64: string }>;
      } | null;
      if (!res.ok || !data?.ok || !Array.isArray(data.files) || data.files.length === 0) {
        const reason = res.status === 404 || data?.reason === 'not_found' ? 'not_found' : 'error';
        const message = reason === 'not_found' ? '找不到对应的磁盘文件或文件夹' : (data?.error ?? `HTTP ${res.status}`);
        return { ok: false, reason, message };
      }
      if (data.primaryPath) {
        const existing = documentsRef.current.find((doc) => doc.externalPath === data.primaryPath);
        if (existing) {
          activateDocument(existing.id);
          return { ok: true };
        }
      }
      const diskFiles = data.files.map((entry) => {
        const bytes = decodeBase64Bytes(entry.base64);
        const file = new File([bytes as unknown as BlobPart], entry.name, {
          type: entry.mime || 'application/octet-stream',
        });
        return attachRelativePath(file, entry.relativePath || entry.name);
      });
      const loaded = await loadImportPackage(diskFiles, {
        onProgress: (done, total) => setNotice(`正在烘焙 Spine 动画 ${done}/${total}…`),
      });
      const primaryPath = data.primaryPath;
      const next: PendingLoad = {
        skeleton: loaded.skeleton,
        texture: loaded.texture ?? undefined,
        imageUrl: loaded.imageUrl ?? undefined,
        project: loaded.project,
        projectName: loaded.projectName,
        initialArmature: loaded.initialArmature,
        source: loaded.source,
        externalPath: primaryPath,
      };
      pending.current = next;
      if (loaded.projectName) {
        recordRecent({
          kind: 'file',
          name: loaded.projectName,
          filePath: primaryPath,
          paths: data.isFolder ? undefined : (req.paths?.length ? req.paths : (primaryPath ? [primaryPath] : undefined)),
          isFolder: Boolean(data.isFolder),
          formatLabel: loaded.formatLabel,
        });
        coverTargetRef.current = coverKey('file', loaded.projectName);
      }
      buildPlayer(next);
      if (loaded.warnings.length > 0) {
        setNoticeAction?.(loaded.missingDbprojLibrary && onPromptAttachLibrary
          ? { label: '选择项目 / library 文件夹…', onAction: onPromptAttachLibrary }
          : null);
        setNotice(`已打开「${loaded.projectName}」（${loaded.warnings.join('；')}）`);
      } else {
        setNoticeAction?.(null);
        setNotice(null);
        flash(`已打开「${loaded.projectName}」（${loaded.formatLabel}）`);
      }
      return { ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setNoticeAction?.(null);
      setNotice(`打开外部项目失败：${message}`);
      return { ok: false, reason: 'error', message };
    }
  }, [
    activateDocument, buildPlayer, coverTargetRef, flash, onPromptAttachLibrary, pending, recordRecent,
    setNotice, setNoticeAction,
  ]);

  const openRecentEntry = useCallback((entry: RecentEntry, onFallbackPickFile?: () => void) => {
    if (entry.kind === 'workspace') {
      void openWorkspaceTab(entry.name, { focus: true }).then((opened) => {
        if (!opened) removeRecentEntry(entry);
      });
      return;
    }
    if (entry.kind === 'sample') {
      const sample = samples.find((item) => item.name === entry.name);
      if (sample) void loadSample(sample);
      else setNotice(`找不到示例「${entry.name}」`);
      return;
    }
    const bridge = getDesktopBridge();
    if (bridge && (entry.filePath || (entry.paths && entry.paths.length > 0))) {
      const req = entry.isFolder && entry.filePath
        ? { dirPath: entry.filePath }
        : { paths: entry.paths && entry.paths.length > 0 ? entry.paths : [entry.filePath!] };
      void openExternalFromDisk(req).then((result) => {
        if (!result.ok && result.reason === 'not_found') {
          setNotice(`找不到外部项目「${entry.name}」（文件或目录可能已移动或删除，已从最近列表移除）`);
          removeRecentEntry(entry);
        } else if (!result.ok) {
          setNotice(`打开「${entry.name}」失败：${result.message}`);
        }
      });
      return;
    }
    setNotice(`「${entry.name}」是本地文件：当前环境未保存磁盘路径，请重新选择`);
    onFallbackPickFile?.();
  }, [loadSample, openExternalFromDisk, openWorkspaceTab, removeRecentEntry, samples, setNotice]);

  const onOpenFiles = useCallback(async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    const list = Array.isArray(files) ? files : Array.from(files);

    if (list.every((file) => isImageFile(file.name))) {
      if (!assertWritable('onOpenFiles:images')) return;
      if (!showWelcome && playerRef.current && onDropImagesWhenActive) {
        onDropImagesWhenActive(list);
      } else {
        setNoticeAction?.(null);
        setNotice('这是图片素材文件：请先打开或新建一个工程，再拖入舞台或使用「文件 → 导入资源到舞台 / 资源库…」。');
      }
      return;
    }

    try {
      const resolvedList = await resolveDbprojCompanionFiles(list);
      const loaded = await loadImportPackage(resolvedList, {
        onProgress: (done, total) => setNotice(`正在烘焙 Spine 动画 ${done}/${total}…`),
      });
      const next: PendingLoad = {
        skeleton: loaded.skeleton,
        texture: loaded.texture ?? undefined,
        imageUrl: loaded.imageUrl ?? undefined,
        project: loaded.project,
        projectName: loaded.projectName,
        initialArmature: loaded.initialArmature,
        source: loaded.source,
      };
      pending.current = next;
      if (loaded.projectName) {
        recordRecent({ kind: 'file', name: loaded.projectName, formatLabel: loaded.formatLabel });
        coverTargetRef.current = coverKey('file', loaded.projectName);
      }
      buildPlayer(next);
      if (loaded.warnings.length > 0) {
        setNoticeAction?.(loaded.missingDbprojLibrary && onPromptAttachLibrary
          ? { label: '选择项目 / library 文件夹…', onAction: onPromptAttachLibrary }
          : null);
        setNotice(`已打开「${loaded.projectName}」（${loaded.warnings.join('；')}）`);
      } else {
        setNoticeAction?.(null);
        setNotice(null);
        flash(`已打开「${loaded.projectName}」（${loaded.formatLabel}）`);
      }
      if (import.meta.env.DEV && loaded.source === 'spine') {
        const arms = (loaded.skeleton.armature ?? []) as Array<{ bone?: unknown[]; animation?: unknown[] }>;
        (window as unknown as Record<string, unknown>).__boneStudioLastOpen = {
          kind: 'spine',
          name: loaded.projectName,
          bones: arms[0]?.bone?.length ?? 0,
          animations: arms[0]?.animation?.length ?? 0,
          regions: loaded.texture?.SubTexture?.length ?? 0,
          warnings: loaded.warnings,
        };
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      setNoticeAction?.(null);
      setNotice(`打开失败：${message}`);
    }
  }, [
    buildPlayer, coverTargetRef, flash, onDropImagesWhenActive, onPromptAttachLibrary, pending, playerRef,
    recordRecent, setError, setNotice, setNoticeAction, showWelcome,
  ]);

  const deepLinkDone = useRef(false);
  useEffect(() => {
    if (deepLinkDone.current || playerRef.current || !samplesReady || aiProjects === null) return;
    deepLinkDone.current = true;
    const q = new URLSearchParams(window.location.search);
    const ai = q.get('aiproject');
    if (ai) {
      const entry = aiProjects.find((e) => e.name === ai);
      if (entry) void loadSample(entry);
      else setNotice(`找不到 AI 工程「${ai}」`);
      return;
    }
    const wanted = q.get('sample');
    if (!wanted) return;
    const needle = wanted.toLowerCase();
    const sample = wanted === 'first'
      ? samples[0]
      : samples.find((entry) => entry.name.toLowerCase() === needle)
        ?? samples.find((entry) => entry.name.toLowerCase().includes(needle));
    if (sample) { void loadSample(sample); return; }
    const legacy = aiProjects.find((e) => e.name === wanted);
    if (legacy) {
      q.delete('sample');
      q.set('aiproject', legacy.name);
      window.history.replaceState(null, '', `${window.location.pathname}?${q}`);
      void loadSample(legacy);
    }
  }, [samples, samplesReady, aiProjects, loadSample, playerRef, setNotice]);

  const openAiProject = useCallback(async (name: string) => {
    await openWorkspaceTab(name, { focus: true });
  }, [openWorkspaceTab]);

  const newFromAiProject = useCallback((name: string) => {
    const entry = aiProjects?.find((e) => e.name === name);
    if (!entry) { setNotice(`找不到 AI 工程「${name}」`); return; }
    const suggested = `${name}-copy`;
    setPromptAsk({
      title: '基于 AI 工程新建',
      message: '新工程名称（保存到 projects/，仅英文、数字、_ . -）',
      placeholder: suggested,
      defaultValue: suggested,
      confirmLabel: '创建',
      icon: 'folder',
      validate: validateWorkspaceProjectName,
      onSubmit: (copyName) => {
        void (async () => {
          let payload: Awaited<ReturnType<typeof loadSamplePayload>>;
          try {
            payload = await loadSamplePayload(entry);
          } catch (err) {
            setNotice(`读取 AI 工程失败：${err instanceof Error ? err.message : String(err)}`);
            return;
          }
          const skeleton = JSON.parse(JSON.stringify(payload.skeleton)) as Record<string, unknown>;
          const imageUrl = URL.createObjectURL(payload.image);
          const saved = await postWorkspaceSave(copyName, skeleton, payload.texture, imageUrl, false);
          const next: PendingLoad = {
            skeleton,
            texture: payload.texture,
            imageUrl,
            projectName: copyName,
            sampleDir: saved.ok ? copyName : undefined,
            dirSource: saved.ok ? 'ai' : undefined,
            workspaceName: saved.ok ? copyName : undefined,
          };
          pending.current = next;
          buildPlayer(next);
          if (!saved.ok) {
            setNotice(`已打开临时副本，但未能保存到项目：${workspaceSaveReason(saved)}`);
            return;
          }
          await refreshAiProjects();
          recordRecent({ kind: 'workspace', name: copyName });
          flash(`已保存新工程「${copyName}」到项目`);
        })();
      },
    });
  }, [aiProjects, buildPlayer, flash, loadSamplePayload, pending, postWorkspaceSave, recordRecent, refreshAiProjects, setNotice, setPromptAsk]);

  const deleteAiProject = useCallback((name: string) => {
    const entry = aiProjects?.find((item) => item.name === name);
    if (!entry) { setNotice(`找不到 AI 工程「${name}」`); return; }
    const holder = aiState[name]?.lockedBy;
    if (holder) { setNotice(`「${name}」正被 ${holder.displayName} 编辑，等它结束再删`); return; }
    const run = () => {
      void fetch('/api/projects/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      }).then(async (response) => {
        if (!response.ok) {
          const detail = await response.json().catch(() => null) as { error?: string; holder?: { displayName?: string } } | null;
          if (response.status === 409) setNotice(`「${name}」正被 ${detail?.holder?.displayName ?? 'agent'} 编辑，未删除`);
          else setNotice(`删除 AI 工程失败：${detail?.error ?? `HTTP ${response.status}`}`);
          return;
        }
        setAiProjects((prev) => (prev ? prev.filter((item) => item.name !== name) : prev));
        setAiState((prev) => {
          if (!(name in prev)) return prev;
          const next = { ...prev };
          delete next[name];
          return next;
        });
        flash(`已删除 AI 工程「${name}」`);
      }).catch(() => setNotice('删除 AI 工程失败：连不上本地服务'));
    };
    if (deleteConfirmation) {
      setConfirmAsk({
        title: '删除 AI 工程',
        message: `删除工程「${name}」？磁盘上的工程目录会被永久删除，无法撤销。`,
        confirmLabel: '删除',
        tone: 'danger',
        onConfirm: run,
      });
      return;
    }
    run();
  }, [aiProjects, aiState, deleteConfirmation, flash, setAiProjects, setAiState, setConfirmAsk, setNotice]);

  useEffect(() => {
    const key = coverTargetRef.current;
    if (!player || !key) return;
    coverTargetRef.current = null;
    let cancelled = false;
    void renderCover(player, atlasUrl).then((url) => {
      if (!cancelled && url) setCovers(writeCover(window.localStorage, key, url));
    });
    return () => { cancelled = true; };
  }, [player, atlasUrl, coverTargetRef, setCovers]);

  useEffect(() => {
    const missing = samples.filter((sample) => !covers[coverKey('sample', sample.name)]);
    if (missing.length === 0) return;
    let cancelled = false;
    void (async () => {
      for (const sample of missing) {
        if (cancelled) return;
        let imageUrl: string | null = null;
        try {
          const source = await fetchSamplePreview(sample);
          imageUrl = source.imageUrl;
          const url = await renderCover(source.player, imageUrl);
          if (!cancelled && url) setCovers(writeCover(window.localStorage, coverKey('sample', sample.name), url));
        } catch {
          // ignore per-sample cover error
        } finally {
          if (imageUrl) URL.revokeObjectURL(imageUrl);
        }
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [samples]);

  const previewCache = useRef(new Map<string, Promise<CoverAnimation | null>>());
  const previewAnimation = useCallback((kind: 'sample' | 'file' | 'workspace', name: string): Promise<CoverAnimation | null> => {
    const key = coverKey(kind, name);
    const cached = previewCache.current.get(key);
    if (cached) return cached;
    const job = (async (): Promise<CoverAnimation | null> => {
      if (kind === 'sample' || kind === 'workspace') {
        const list = kind === 'sample' ? samples : (aiProjects ?? []);
        const sample = list.find((item) => item.name === name);
        if (!sample) return null;
        const source = await fetchSamplePreview(sample);
        try {
          return await renderCoverAnimation(source.player, source.imageUrl);
        } finally {
          URL.revokeObjectURL(source.imageUrl);
        }
      }
      const open = documents.find((doc) => doc.name === name);
      if (!open) return null;
      const copy = new Player(JSON.parse(serializeSkeletonData(open.player.doc)), open.texture);
      return renderCoverAnimation(copy, open.atlasUrl);
    })().catch(() => null);
    previewCache.current.set(key, job);
    if (kind === 'file') void job.then((result) => { if (!result) previewCache.current.delete(key); });
    return job;
  }, [documents, samples, aiProjects]);

  useEffect(() => {
    if (!player) return;
    const params = new URLSearchParams(window.location.search);
    const frame = Number(params.get('frame'));
    const wantedSkin = params.get('skin');
    if (wantedSkin !== null) player.setSkin(wantedSkin);
    const wantedAnim = params.get('anim');
    if (wantedAnim && player.animationNames().includes(wantedAnim)) {
      player.setAnimation(wantedAnim);
      changeEditMode('animation');
      window.setTimeout(() => {
        player.setupPose = false;
        if (Number.isFinite(frame) && frame > 0) player.seek(Math.round(frame));
        else player.applyPose();
        if (params.get('play') === '1') player.play();
        refresh();
      }, 0);
    } else if (Number.isFinite(frame) && frame > 0) player.seek(Math.round(frame));
    const wanted = params.get('select');
    if (wanted) {
      const match = wanted === 'first-with-keys'
        ? player.boneTree().find((entry) => player.animation?.bone?.some((t) => t.name === entry.name))?.name ?? null
        : (player.skeleton.boneIndexByName.has(wanted) ? wanted : null);
      if (match) setSelectedBone(match);
    }
    setFitToken((value) => value + 1);
    refresh();
  }, [player, refresh, changeEditMode, setFitToken, setSelectedBone]);

  const openNewProject = useCallback(() => {
    setShowNewProject(true);
  }, [setShowNewProject]);

  const createProject = useCallback((kind: NewProjectKind) => {
    const sheet = kind === 'sheet';
    const skeleton = sheet ? emptySheetSkeleton() : emptySkeleton();
    const hint = sheet
      ? '已新建序列帧工程：底部「序列帧」面板可排帧'
      : '已新建工程：1 根 root 骨骼，可直接创建骨骼 / 插槽';
    setShowNewProject(false);
    void (async () => {
      const name = uniqueProjectName('NewProject', aiProjects ?? []);
      const saved = await postWorkspaceSave(name, skeleton, null, null, false);
      projectRef.current = null;
      const next: PendingLoad = {
        skeleton,
        projectName: saved.ok ? name : 'NewProject',
        sampleDir: saved.ok ? name : undefined,
        dirSource: saved.ok ? 'ai' : undefined,
        workspaceName: saved.ok ? name : undefined,
      };
      pending.current = next;
      buildPlayer(next);
      if (!saved.ok) {
        flash(`${hint}；未能保存到项目：${workspaceSaveReason(saved)}`);
        return;
      }
      await refreshAiProjects();
      recordRecent({ kind: 'workspace', name });
      flash(`${hint}；已保存到项目 ${name}`);
    })();
  }, [aiProjects, buildPlayer, flash, pending, postWorkspaceSave, projectRef, recordRecent, refreshAiProjects, setShowNewProject]);

  const createSymbol = useCallback((kind: SymbolKind, name: string) => {
    const current = playerRef.current;
    if (!current) return;
    pushHistory();
    const created = addArmature(current.doc, kind, name);
    current.setArmature(created);
    setShowNewSymbol(false);
    setSelectedBone(null);
    setSelectedSlot(null);
    setModelVersion((value) => value + 1);
    refresh();
    flash(`已新建元件「${created}」（${kind === 'sheet' ? '序列帧' : '骨架'}）`);
  }, [flash, playerRef, pushHistory, refresh, setModelVersion, setSelectedBone, setSelectedSlot, setShowNewSymbol]);

  const libraryArmatures = useMemo(
    () => (player?.doc.armatures ?? []).map((arm) => ({ name: arm.name, sheet: isSheetArmature(arm) })),
    [player, modelVersion],
  );
  // 导入或撤销会替换图集，Player 本身通常保持不变。图集对象还是空的时候，用纹理 JSON 里的切片，避免继续显示「没有图集」。
  const atlas = player?.atlas;
  const atlasGroups = useMemo(() => {
    const live = atlas?.regions.map((region) => region.name) ?? [];
    const names = live.length > 0 ? live : (textureData?.SubTexture ?? []).map((region) => region.name);
    return libraryGroupsFor(textureData, names);
  }, [atlas, textureData, modelVersion]);
  const atlasRegionRects = useMemo(() => {
    const out: Record<string, { x: number; y: number; width: number; height: number }> = Object.create(null);
    const regions = atlas?.regions.length ? atlas.regions : (textureData?.SubTexture ?? []);
    for (const region of regions) {
      if (!region?.name) continue;
      out[region.name] = { x: region.x, y: region.y, width: region.width, height: region.height };
    }
    return out;
  }, [atlas, textureData, modelVersion]);
  const usedRegions = useMemo(
    () => new Set(slotDisplayUsage(player?.skeleton.currentSkin()?.slot ?? []).keys()),
    [player, modelVersion],
  );

  const selectLibraryArmature = useCallback((name: string) => {
    const current = playerRef.current;
    if (!current) return;
    const target = current.doc.armatures.find((entry) => entry.name === name);
    if (current.skeleton.armature.name !== name) {
      current.setArmature(name);
      current.playing = false;
      setSelectedBone(null);
      setSelectedSlot(null);
    }
    if (target && isSheetArmature(target)) {
      current.setupPose = false;
      current.applyPose();
      if (editModeRef.current !== 'animation') changeEditMode('animation');
      setFitToken((value) => value + 1);
    }
    setModelVersion((value) => value + 1);
    refresh();
  }, [changeEditMode, editModeRef, playerRef, refresh, setFitToken, setModelVersion, setSelectedBone, setSelectedSlot]);

  const refreshLibrary = useCallback(async () => {
    const current = playerRef.current;
    if (!current) { setNotice('刷新：先打开一个工程'); return; }
    if (textureData) current.atlases = [parseTextureAtlas(textureData)];
    setModelVersion((value) => value + 1);
    refresh();
    if (!atlasUrl) {
      flash(textureData ? '已刷新资源（这个工程没有贴图文件）' : '刷新：这个工程没有图集');
      return;
    }
    try {
      const response = await fetch(atlasUrl, { cache: 'reload' });
      if (!response.ok) throw new Error(`贴图 ${response.status}`);
      const blob = await response.blob();
      const nextUrl = URL.createObjectURL(blob);
      setAtlasUrl(nextUrl);
      setDocuments((prev) => prev.map((entry) => (entry.id === activeDocId ? { ...entry, atlasUrl: nextUrl } : entry)));
      setModelVersion((value) => value + 1);
      refresh();
      flash('已刷新所有资源');
    } catch (err) {
      setNotice(`刷新失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [activeDocId, atlasUrl, flash, playerRef, refresh, setAtlasUrl, setDocuments, setModelVersion, setNotice, textureData]);

  const deleteLibrarySelection = useCallback(() => {
    const current = playerRef.current;
    if (!current || !libraryNode) { setNotice('先在资源树中选择一个元件或切片'); return; }
    if (libraryNode.startsWith('arm:')) {
      const name = libraryNode.slice(4);
      if (current.doc.armatures.length <= 1) { setNotice('删除失败：工程至少要保留一个元件'); return; }
      const run = () => {
        const active = playerRef.current;
        if (!active) return;
        pushHistory();
        if (!removeArmature(active.doc, name)) { setNotice('删除元件失败：元件不存在'); return; }
        if (active.skeleton.armature.name === name) {
          active.setArmature(active.doc.armatures[0].name);
          setSelectedBone(null);
          setSelectedSlot(null);
        }
        setLibraryNode(null);
        setLibraryHighlight(null);
        setModelVersion((value) => value + 1);
        refresh();
        flash(`已删除元件「${name}」`);
      };
      if (deleteConfirmation) {
        setConfirmAsk({
          title: '删除元件',
          message: `删除元件「${name}」？它的骨骼、插槽与动画会一起消失。`,
          confirmLabel: '删除',
          tone: 'danger',
          onConfirm: run,
        });
        return;
      }
      run();
      return;
    }
    if (libraryNode.startsWith('img:')) {
      const rest = libraryNode.slice(4);
      const sep = rest.lastIndexOf(':');
      const slice = sep >= 0 ? rest.slice(sep + 1) : rest;
      const atlas = current.atlas;
      if (!atlas || !textureData) { setNotice('删除失败：这个工程没有图集'); return; }
      const cited = usedRegions.has(slice);
      const run = () => {
        const active = playerRef.current;
        if (!active?.atlas || !textureData) return;
        removeSubTexture(textureData, slice);
        removeRegion(active.atlas, slice);
        setLibraryNode(null);
        if (libraryHighlight === slice) setLibraryHighlight(null);
        setModelVersion((value) => value + 1);
        refresh();
        flash(`已删除切片「${slice}」${cited ? '（引用处变缺失）' : ''}`);
      };
      if (deleteConfirmation) {
        setConfirmAsk({
          title: '删除切片',
          message: cited
            ? `切片「${slice}」仍被显示对象引用，删除后这些引用会变成缺失。确定继续吗？`
            : `删除切片「${slice}」？`,
          confirmLabel: '删除',
          tone: 'danger',
          onConfirm: run,
        });
        return;
      }
      run();
      return;
    }
    setNotice('这个节点不能删除（元件或切片才可删）');
  }, [
    deleteConfirmation, flash, libraryHighlight, libraryNode, playerRef, pushHistory, refresh,
    setConfirmAsk, setLibraryHighlight, setLibraryNode, setModelVersion, setNotice, setSelectedBone, setSelectedSlot,
    textureData, usedRegions,
  ]);

  return {
    activateDocument,
    closeDocumentById,
    closeOtherDocuments,
    revealDocumentFolder,
    closeAllDocuments,
    hasDirtyDocuments,
    requestCloseWindow,
    refreshAiProjects,
    revokeAtlas,
    buildPlayer,
    restoreAutosave,
    publishDecode,
    postWorkspaceSave,
    noticeSaveFailure,
    loadSamplePayload,
    loadSample,
    openWorkspaceTab,
    onOpenFiles,
    openExternalFromDisk,
    openRecentEntry,
    recordRecent,
    removeRecentEntry,
    clearRecentEntries,
    openAiProject,
    newFromAiProject,
    deleteAiProject,
    previewAnimation,
    openNewProject,
    createProject,
    createSymbol,
    libraryArmatures,
    atlasGroups,
    atlasRegionRects,
    usedRegions,
    selectLibraryArmature,
    refreshLibrary,
    deleteLibrarySelection,
  };
}
