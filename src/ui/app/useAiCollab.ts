/**
 * 多 Tab 级动态 AI 协作中枢：
 *   - 维护全应用唯一 `/api/live` SSE（断线降级轮询 `/api/agents`），分发会话、锁、项目热更新与编辑器控制指令；
 *   - 按 Tab 派生锁状态：仅锁死 AI 正在操作的那个页签，切到其它空闲页签或欢迎页立即恢复完全可编辑；
 *   - 支持：后台静默自动开 Tab、骨架+图集无刷新原地热更新、dirty 刷盘与外部 .dbproj 镜像回填、整轮可 Ctrl+Z 撤销、用户一键接管编辑。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { Player } from '../../core/player';
import type { DbTextureAtlasData } from '../../core/types';
import { parseTextureAtlas } from '../../core/parse/texture';
import { serializeSkeletonData } from '../../core/parse/ske';
import { restoreArmature, snapshotArmature } from '../../core/editing';
import { allowTool, assertWritable, guard, installDomGuard, isReadonly, setReadonly, shouldBlockReadonlyKey } from '../../core/readonlyGuard';
import type { ToolId } from '../chrome';
import type { ActiveAiLockInfo } from '../AiCollabBar';
import {
  AI_ROOT,
  blobToDataUrl,
  collabMirrorId,
  computeDocumentSignature,
  historyTopSig,
  isCollabKey,
  isDocumentDirty,
  type AiProjectState,
  type OpenDocument,
} from './appHelpers';

export interface LiveSessionInfo {
  id: string;
  displayName: string;
  clientName?: string;
  clientVersion?: string;
  task?: string;
  pid: number;
  project?: string | null;
  lastTool?: string | null;
  lastArgs?: string | null;
  lastToolAt?: string | null;
  lastRender?: { animation?: string | null; frame?: number | null; at?: string } | null;
  startedAt: string;
  updatedAt: string;
  status: 'active' | 'idle' | 'stale';
}

export interface LiveLockInfo {
  sessionId: string;
  displayName?: string;
  pid?: number;
  heartbeat: string;
  expiresAt?: string;
  lastTool?: string | null;
}

export interface LiveProjectInfo {
  name: string;
  rev: number;
  lockedBy: { sessionId: string; displayName: string; lastTool?: string | null; expiresAt?: string | null } | null;
  thumb: string;
  sessions: string[];
}

export interface LiveAgentsSnapshot {
  now: string;
  projectsDir: string;
  counts: Record<string, number>;
  sessions: LiveSessionInfo[];
  projects: LiveProjectInfo[];
  locks?: Record<string, LiveLockInfo>;
}

interface EditorCmdPayload {
  type: 'sync_request' | 'open_tab';
  requestId?: string;
  targetClientId?: string | null;
  tabId?: string | null;
  collabKey?: string | null;
  project?: string | null;
  reason?: 'flush' | 'mirror';
  sessionId?: string | null;
  agentName?: string | null;
  animation?: string | null;
  frame?: number | null;
  play?: boolean;
  focus?: boolean;
}

export interface UseAiCollabParams {
  documents: OpenDocument[];
  setDocuments: Dispatch<SetStateAction<OpenDocument[]>>;
  activeDocId: string | null;
  showWelcome: boolean;
  player: Player | null;
  playerRef: MutableRefObject<Player | null>;
  history: MutableRefObject<{ stack: string[]; index: number }>;
  setHistoryState: Dispatch<SetStateAction<{ canUndo: boolean; canRedo: boolean }>>;
  setAtlasUrl: Dispatch<SetStateAction<string | null>>;
  setTextureData: Dispatch<SetStateAction<DbTextureAtlasData | null>>;
  setAiState: Dispatch<SetStateAction<Record<string, AiProjectState>>>;
  modelVersion: number;
  setModelVersion: Dispatch<SetStateAction<number>>;
  setVersion: Dispatch<SetStateAction<number>>;
  tool: ToolId;
  setTool: Dispatch<SetStateAction<ToolId>>;
  changeEditMode: (mode: 'armature' | 'animation') => void;
  activateDocument: (id: string) => void;
  openWorkspaceTab: (name: string, opts?: { focus?: boolean; animation?: string | null; frame?: number | null; play?: boolean }) => Promise<OpenDocument | null>;
  refreshAiProjects: () => Promise<void>;
  flash: (message: string, duration?: number) => void;
}

function pngFingerprint(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let hash = bytes.byteLength;
  const step = Math.max(1, Math.floor(bytes.byteLength / 256));
  for (let i = 0; i < bytes.byteLength; i += step) {
    hash = ((hash * 31) + bytes[i]) | 0;
  }
  return `${bytes.byteLength}:${hash}`;
}

function pushSnapToHistory(hist: { stack: string[]; index: number }, snap: string): { stack: string[]; index: number } {
  const trimmed = hist.stack.slice(0, Math.max(0, hist.index + 1));
  if (trimmed[trimmed.length - 1] === snap) return { stack: trimmed, index: trimmed.length - 1 };
  trimmed.push(snap);
  if (trimmed.length > 61) trimmed.shift();
  return { stack: trimmed, index: trimmed.length - 1 };
}

export function useAiCollab({
  documents,
  setDocuments,
  activeDocId,
  showWelcome,
  player,
  playerRef,
  history,
  setHistoryState,
  setAtlasUrl,
  setTextureData,
  setAiState,
  modelVersion,
  setModelVersion,
  setVersion,
  tool,
  setTool,
  changeEditMode,
  activateDocument,
  openWorkspaceTab,
  refreshAiProjects,
  flash,
}: UseAiCollabParams) {
  const [agentsSnap, setAgentsSnap] = useState<LiveAgentsSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [followAgent, setFollowAgent] = useState(false);
  const [syncCounts, setSyncCounts] = useState<Record<string, number>>({});

  const clientIdRef = useRef(`ed-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);
  const documentsRef = useRef(documents);
  documentsRef.current = documents;
  const activeDocIdRef = useRef(activeDocId);
  activeDocIdRef.current = activeDocId;
  const showWelcomeRef = useRef(showWelcome);
  showWelcomeRef.current = showWelcome;
  /** 编辑代数：仅在真正编辑时递增，供脏检查缓存判定是否需要重新序列化 */
  const modelVersionRef = useRef(modelVersion);
  modelVersionRef.current = modelVersion;
  const followRef = useRef(followAgent);
  followRef.current = followAgent;

  const openingRef = useRef(new Set<string>());
  const dismissedLocksRef = useRef(new Set<string>());
  const reloadQueueRef = useRef(new Map<string, { busy: boolean; again: boolean }>());
  const atlasSigRef = useRef(new Map<string, { texText: string; pngSig: string }>());
  const prevLockedDocIdsRef = useRef(new Set<string>());
  const preSnapDocIdsRef = useRef(new Set<string>());
  const lastRenderAtRef = useRef<string | null>(null);
  const roBaselineRef = useRef<{ docId: string; snap: string | null } | null>(null);
  const roNoticeRef = useRef(0);

  /** 当前所有活跃 AI 锁（collabKey -> LockInfo） */
  const lockMap = useMemo<Record<string, LiveLockInfo>>(() => {
    const out: Record<string, LiveLockInfo> = {};
    if (agentsSnap?.locks) {
      for (const [k, v] of Object.entries(agentsSnap.locks)) {
        if (v && v.sessionId !== '__user__') out[k] = v;
      }
    }
    for (const p of agentsSnap?.projects ?? []) {
      if (p.lockedBy && !out[p.name] && p.lockedBy.sessionId !== '__user__') {
        out[p.name] = {
          sessionId: p.lockedBy.sessionId,
          displayName: p.lockedBy.displayName,
          heartbeat: agentsSnap?.now ?? new Date().toISOString(),
          expiresAt: p.lockedBy.expiresAt ?? undefined,
          lastTool: p.lockedBy.lastTool ?? null,
        };
      }
    }
    return out;
  }, [agentsSnap]);

  const lockMapRef = useRef(lockMap);
  lockMapRef.current = lockMap;

  const isDocLocked = useCallback((doc: OpenDocument): boolean => Boolean(lockMapRef.current[doc.collabKey]), []);

  const markDismissedLockedTab = useCallback((collabKey: string) => {
    dismissedLocksRef.current.add(collabKey);
  }, []);

  /** 当前激活页签的锁定详情（切到空闲 Tab 或欢迎页时为 null） */
  const activeLock = useMemo<ActiveAiLockInfo | null>(() => {
    if (showWelcome || !activeDocId) return null;
    const doc = documents.find((d) => d.id === activeDocId);
    if (!doc) return null;
    const lock = lockMap[doc.collabKey];
    if (!lock) return null;
    const sess = agentsSnap?.sessions.find((s) => s.id === lock.sessionId)
      ?? agentsSnap?.sessions.find((s) => s.project === doc.collabKey && s.status !== 'stale')
      ?? null;
    return {
      collabKey: doc.collabKey,
      sessionId: lock.sessionId,
      displayName: sess?.displayName ?? lock.displayName ?? `会话 ${lock.sessionId}`,
      status: sess?.status ?? 'active',
      task: sess?.task ?? null,
      lastTool: lock.lastTool ?? sess?.lastTool ?? null,
      lastRender: sess?.lastRender ?? null,
      isMirror: isCollabKey(doc.collabKey),
    };
  }, [activeDocId, agentsSnap, documents, lockMap, showWelcome]);

  const spinePreviewOnly = false;
  const allowPreviewProjectIO = false;
  const previewArmature = undefined;
  const readonlyMode = Boolean(activeLock);
  const activeAgentCount = useMemo(
    () => (agentsSnap ? (agentsSnap.counts.active ?? 0) + (agentsSnap.counts.idle ?? 0) : 0),
    [agentsSnap],
  );

  /** 为指定文档记录「AI 协作前」的撤销基线 */
  const ensurePreAiCheckpoint = useCallback((docId: string) => {
    if (preSnapDocIdsRef.current.has(docId)) return;
    const doc = documentsRef.current.find((d) => d.id === docId);
    if (!doc) return;
    const snap = snapshotArmature(doc.player);
    if (!snap) return;
    preSnapDocIdsRef.current.add(docId);
    const nextHist = pushSnapToHistory(doc.id === activeDocIdRef.current ? history.current : doc.history, snap);
    if (doc.id === activeDocIdRef.current) {
      history.current = nextHist;
      setHistoryState({
        canUndo: nextHist.index > 0,
        canRedo: nextHist.index < nextHist.stack.length - 1,
      });
    }
    setDocuments((prev) => prev.map((entry) => (entry.id === docId ? { ...entry, history: nextHist } : entry)));
  }, [history, setDocuments, setHistoryState]);

  /** 跟随 AI 视角跳到指定动画/帧 */
  const jumpToSessionView = useCallback((sess: LiveSessionInfo | null) => {
    const p = playerRef.current;
    const r = sess?.lastRender;
    if (!p || !r) return;
    if (r.animation && p.animationNames().includes(r.animation) && p.animation?.name !== r.animation) {
      p.setAnimation(r.animation);
      changeEditMode('animation');
    }
    if (typeof r.frame === 'number') {
      p.setupPose = false;
      p.playing = false;
      p.seek(r.frame);
    }
    setModelVersion((v) => v + 1);
    setVersion((v) => v + 1);
  }, [changeEditMode, playerRef, setModelVersion, setVersion]);

  /** 无刷新原地热更新单个文档（支持骨架 + 图集原位替换，绝不 reload 页面） */
  const hotReloadByCollabKey = useCallback(async (collabKey: string) => {
    const slot = reloadQueueRef.current.get(collabKey) ?? { busy: false, again: false };
    reloadQueueRef.current.set(collabKey, slot);
    if (slot.busy) { slot.again = true; return; }
    slot.busy = true;
    try {
      const doc = documentsRef.current.find((d) => d.collabKey === collabKey || d.workspaceName === collabKey);
      if (!doc) return;

      let skeUrl: string;
      let texUrl: string;
      let imgUrl: string;
      const mirrorId = collabMirrorId(collabKey);
      if (mirrorId) {
        const base = `/api/collab/${encodeURIComponent(mirrorId)}`;
        skeUrl = `${base}/${encodeURIComponent(mirrorId)}_ske.json`;
        texUrl = `${base}/${encodeURIComponent(mirrorId)}_tex.json`;
        imgUrl = `${base}/${encodeURIComponent(mirrorId)}_tex.png`;
      } else {
        const mRes = await fetch(`${AI_ROOT}/manifest.json`, { cache: 'no-store' });
        if (!mRes.ok) return;
        const m = (await mRes.json()) as { samples?: Array<{ name: string; skeleton: string; texture: string; image: string }> };
        const entry = m.samples?.find((e) => e.name === collabKey);
        if (!entry) return;
        skeUrl = `${AI_ROOT}/${entry.skeleton}`;
        texUrl = `${AI_ROOT}/${entry.texture}`;
        imgUrl = `${AI_ROOT}/${entry.image}`;
      }

      const [skeRes, texRes, imgRes] = await Promise.all([
        fetch(skeUrl, { cache: 'no-store' }),
        fetch(texUrl, { cache: 'no-store' }),
        fetch(imgUrl, { cache: 'no-store' }),
      ]);
      if (!skeRes.ok || !texRes.ok) return;
      const [skeText, texText, imgBuf] = await Promise.all([
        skeRes.text(),
        texRes.text(),
        imgRes.ok ? imgRes.arrayBuffer() : Promise.resolve<ArrayBuffer | null>(null),
      ]);

      const nextTex = JSON.parse(texText) as DbTextureAtlasData;
      const nextPngSig = imgBuf ? pngFingerprint(imgBuf) : '';
      const prevAtlasSig = atlasSigRef.current.get(doc.id);
      const atlasChanged = Boolean(
        imgBuf && (
          !prevAtlasSig
            ? (texText !== JSON.stringify(doc.texture ?? null))
            : (prevAtlasSig.texText !== texText || prevAtlasSig.pngSig !== nextPngSig)
        ),
      );
      atlasSigRef.current.set(doc.id, { texText, pngSig: nextPngSig });

      let nextAtlasUrl = doc.atlasUrl;
      if (atlasChanged && imgBuf) {
        const prevUrl = doc.atlasUrl;
        nextAtlasUrl = URL.createObjectURL(new Blob([imgBuf], { type: 'image/png' }));
        doc.player.atlases = [parseTextureAtlas(nextTex)];
        if (prevUrl && prevUrl.startsWith('blob:') && prevUrl !== nextAtlasUrl) {
          window.setTimeout(() => URL.revokeObjectURL(prevUrl), 5000);
        }
      }

      const fresh = new Player(JSON.parse(skeText), nextTex);
      const armName = doc.player.skeleton.armature.name;
      if (fresh.skeleton.armature.name !== armName && fresh.doc.armatures.some((a) => a.name === armName)) {
        fresh.setArmature(armName);
      }
      const nextSnap = snapshotArmature(fresh);
      const currentSnap = snapshotArmature(doc.player);
      const skeChanged = Boolean(nextSnap && nextSnap !== currentSnap);
      if (!skeChanged && !atlasChanged) return;

      ensurePreAiCheckpoint(doc.id);

      if (skeChanged && nextSnap) {
        const anim = doc.player.animation?.name;
        const pos = doc.player.position;
        const playing = doc.player.playing;
        const setup = doc.player.setupPose;
        restoreArmature(doc.player, nextSnap);
        if (anim && doc.player.animationNames().includes(anim)) doc.player.setAnimation(anim);
        doc.player.setupPose = setup;
        doc.player.seek(pos);
        doc.player.playing = playing;
      } else {
        doc.player.rebuildSkeleton();
      }

      const isMirror = isCollabKey(doc.collabKey);
      const nextSavedSig = isMirror ? doc.savedSignature : historyTopSig(doc);
      const savedContentSignature = isMirror
        ? doc.savedContentSignature
        : computeDocumentSignature(doc.player, nextTex, nextAtlasUrl);
      const nextDirty = isMirror ? true : false;

      setDocuments((prev) => prev.map((entry) => (
        entry.id === doc.id
          ? {
            ...entry,
            texture: nextTex,
            atlasUrl: nextAtlasUrl,
            savedSignature: nextSavedSig,
            savedContentSignature,
            dirty: nextDirty,
          }
          : entry
      )));

      if (doc.id === activeDocIdRef.current) {
        if (atlasChanged) {
          setTextureData(nextTex);
          setAtlasUrl(nextAtlasUrl);
        }
        if (roBaselineRef.current?.docId === doc.id) {
          roBaselineRef.current = { docId: doc.id, snap: snapshotArmature(doc.player) };
        }
        setModelVersion((v) => v + 1);
        setVersion((v) => v + 1);
      }

      (window as unknown as { __bonestudioLiveApplied?: number }).__bonestudioLiveApplied =
        ((window as unknown as { __bonestudioLiveApplied?: number }).__bonestudioLiveApplied ?? 0) + 1;
      setSyncCounts((prev) => ({ ...prev, [collabKey]: (prev[collabKey] ?? 0) + 1 }));
    } catch (err) {
      flash(`AI 实时同步失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      slot.busy = false;
      if (slot.again) {
        slot.again = false;
        void hotReloadByCollabKey(collabKey);
      }
    }
  }, [ensurePreAiCheckpoint, flash, setAtlasUrl, setDocuments, setModelVersion, setTextureData, setVersion]);

  /** 响应 MCP 的 sync_request：把编辑器指定 Tab 的最新内存回传并落盘 */
  const handleSyncRequest = useCallback(async (cmd: EditorCmdPayload) => {
    const requestId = cmd.requestId;
    if (!requestId) return;
    if (cmd.targetClientId && cmd.targetClientId !== clientIdRef.current) return;
    const docs = documentsRef.current;
    const target = (cmd.tabId ? docs.find((d) => d.id === cmd.tabId) : undefined)
      ?? (cmd.collabKey ? docs.find((d) => d.collabKey === cmd.collabKey || d.workspaceName === cmd.collabKey) : undefined);
    if (!target) {
      if (!cmd.targetClientId || cmd.targetClientId === clientIdRef.current) {
        await fetch('/api/editor/sync-reply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestId, clientId: clientIdRef.current, ok: false, error: 'tab not found in editor' }),
        }).catch(() => undefined);
      }
      return;
    }
    try {
      ensurePreAiCheckpoint(target.id);
      const savedContentSignature = computeDocumentSignature(target.player, target.texture, target.atlasUrl);
      const skeleton = JSON.parse(serializeSkeletonData(target.player.doc)) as Record<string, unknown>;
      const image = target.atlasUrl ? await blobToDataUrl(target.atlasUrl) : null;
      const res = await fetch('/api/editor/sync-reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId,
          clientId: clientIdRef.current,
          ok: true,
          collabKey: target.collabKey,
          skeleton,
          texture: target.texture ?? undefined,
          image: image ?? undefined,
        }),
      });
      if (res.ok && !isCollabKey(target.collabKey)) {
        const sig = historyTopSig(target);
        setDocuments((prev) => prev.map((d) => (d.id === target.id ? { ...d, savedSignature: sig, savedContentSignature, dirty: false } : d)));
      }
    } catch (err) {
      await fetch('/api/editor/sync-reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId, clientId: clientIdRef.current, ok: false, error: err instanceof Error ? err.message : String(err) }),
      }).catch(() => undefined);
    }
  }, [ensurePreAiCheckpoint, setDocuments]);

  /** 响应 MCP 的 open_tab 指令：在软件项目 Tabs 中打开或聚焦指定工程 */
  const handleOpenTabCmd = useCallback(async (cmd: EditorCmdPayload) => {
    const key = cmd.collabKey ?? cmd.project ?? '';
    const existing = (cmd.tabId ? documentsRef.current.find((d) => d.id === cmd.tabId) : undefined)
      ?? documentsRef.current.find((d) => d.collabKey === key || d.workspaceName === key);
    if (existing) {
      activateDocument(existing.id);
      if (cmd.animation && existing.player.animationNames().includes(cmd.animation)) {
        existing.player.setAnimation(cmd.animation);
        changeEditMode('animation');
        existing.player.setupPose = false;
      }
      if (typeof cmd.frame === 'number') {
        existing.player.setupPose = false;
        existing.player.playing = false;
        existing.player.seek(Math.round(cmd.frame));
      }
      if (cmd.play) {
        existing.player.setupPose = false;
        existing.player.play();
      }
      setModelVersion((v) => v + 1);
      setVersion((v) => v + 1);
      return;
    }
    if (key && !isCollabKey(key)) {
      dismissedLocksRef.current.delete(key);
      await openWorkspaceTab(key, {
        focus: cmd.focus !== false,
        animation: cmd.animation,
        frame: cmd.frame,
        play: cmd.play,
      });
    }
  }, [activateDocument, changeEditMode, openWorkspaceTab, setModelVersion, setVersion]);

  const sseHandlersRef = useRef({
    handleSyncRequest,
    handleOpenTabCmd,
    hotReloadByCollabKey,
    jumpToSessionView,
    openWorkspaceTab,
    refreshAiProjects,
    flash,
    setAiState,
  });
  sseHandlersRef.current = {
    handleSyncRequest,
    handleOpenTabCmd,
    hotReloadByCollabKey,
    jumpToSessionView,
    openWorkspaceTab,
    refreshAiProjects,
    flash,
    setAiState,
  };

  /** 全局唯一 SSE 通道（/api/live）+ 断线轮询兜底（单条长连接，不因切 Tab 频繁重连） */
  useEffect(() => {
    let alive = true;
    const applyAgentsSnapshot = (snap: LiveAgentsSnapshot) => {
      if (!alive) return;
      const h = sseHandlersRef.current;
      setAgentsSnap(snap);
      if (Array.isArray(snap.projects)) {
        h.setAiState(Object.fromEntries(snap.projects.map((p) => [p.name, { thumb: p.thumb, lockedBy: p.lockedBy }])));
      }

      // 整理当前活跃 AI 锁
      const activeKeys = new Set<string>();
      for (const [k, v] of Object.entries(snap.locks ?? {})) {
        if (v && v.sessionId !== '__user__') activeKeys.add(k);
      }
      for (const p of snap.projects ?? []) {
        if (p.lockedBy && p.lockedBy.sessionId !== '__user__') activeKeys.add(p.name);
      }

      // 已解锁的项目移出 dismissed 集合，下一轮协作时允许再次后台自动开 Tab
      for (const dismissed of [...dismissedLocksRef.current]) {
        if (!activeKeys.has(dismissed)) dismissedLocksRef.current.delete(dismissed);
      }

      // 后台自动开 Tab（策略：bg_open —— 不打断当前焦点）
      for (const key of activeKeys) {
        if (isCollabKey(key)) continue;
        if (dismissedLocksRef.current.has(key) || openingRef.current.has(key)) continue;
        const alreadyOpen = documentsRef.current.some((d) => d.collabKey === key || d.workspaceName === key);
        if (alreadyOpen) continue;
        openingRef.current.add(key);
        void h.openWorkspaceTab(key, { focus: false }).then((opened) => {
          if (opened) h.flash(`AI 正在协作「${key}」，已在项目标签页中打开预览`);
        }).finally(() => {
          openingRef.current.delete(key);
        });
      }

      // 跟随 AI 视角（仅当当前激活 Tab 被锁且开启跟随）
      if (followRef.current && !showWelcomeRef.current && activeDocIdRef.current) {
        const curDoc = documentsRef.current.find((d) => d.id === activeDocIdRef.current);
        const curLock = curDoc ? (snap.locks?.[curDoc.collabKey] ?? null) : null;
        if (curDoc && curLock && curLock.sessionId !== '__user__') {
          const sess = snap.sessions.find((s) => s.id === curLock.sessionId) ?? null;
          if (sess?.lastRender?.at && sess.lastRender.at !== lastRenderAtRef.current) {
            lastRenderAtRef.current = sess.lastRender.at;
            h.jumpToSessionView(sess);
          }
        }
      }
    };

    const pullFallback = () => {
      fetch('/api/agents', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: LiveAgentsSnapshot | null) => { if (d) applyAgentsSnapshot(d); })
        .catch(() => undefined);
    };

    if (typeof EventSource === 'undefined') {
      pullFallback();
      const poll = window.setInterval(pullFallback, 4000);
      return () => { alive = false; window.clearInterval(poll); };
    }

    const es = new EventSource('/api/live');
    es.onopen = () => {
      (window as unknown as { __bonestudioLiveSse?: boolean }).__bonestudioLiveSse = true;
      setConnected(true);
    };
    es.onerror = () => {
      (window as unknown as { __bonestudioLiveSse?: boolean }).__bonestudioLiveSse = false;
      setConnected(false);
    };
    es.addEventListener('agents', (ev) => {
      try {
        applyAgentsSnapshot(JSON.parse((ev as MessageEvent<string>).data) as LiveAgentsSnapshot);
      } catch { /* ignore */ }
    });
    es.addEventListener('project', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent<string>).data) as { name?: string; isCollab?: boolean };
        if (!data.name) return;
        const h = sseHandlersRef.current;
        if (!data.isCollab) void h.refreshAiProjects();
        void h.hotReloadByCollabKey(data.name);
      } catch { /* ignore */ }
    });
    es.addEventListener('editor_cmd', (ev) => {
      try {
        const cmd = JSON.parse((ev as MessageEvent<string>).data) as EditorCmdPayload;
        const h = sseHandlersRef.current;
        if (cmd.type === 'sync_request') void h.handleSyncRequest(cmd);
        else if (cmd.type === 'open_tab') void h.handleOpenTabCmd(cmd);
      } catch { /* ignore */ }
    });

    const poll = window.setInterval(() => {
      if (es.readyState !== EventSource.OPEN) pullFallback();
    }, 4000);

    return () => {
      alive = false;
      es.close();
      window.clearInterval(poll);
      (window as unknown as { __bonestudioLiveSse?: boolean }).__bonestudioLiveSse = false;
    };
  }, []);

  /** 监测每个 Tab 的锁定边沿：进入锁前拍基线，释放锁时将整轮 AI 改动落入单步 Undo */
  useEffect(() => {
    const nextLocked = new Set<string>();
    for (const doc of documents) {
      if (lockMap[doc.collabKey]) nextLocked.add(doc.id);
    }
    const prevLocked = prevLockedDocIdsRef.current;

    // 1) 未锁 -> 锁定：记录 AI 操作前快照
    for (const docId of nextLocked) {
      if (!prevLocked.has(docId)) ensurePreAiCheckpoint(docId);
    }

    // 2) 锁定 -> 解锁：把 AI 最终态作为一个整体撤销点压栈
    for (const docId of prevLocked) {
      if (nextLocked.has(docId)) continue;
      preSnapDocIdsRef.current.delete(docId);
      const doc = documents.find((d) => d.id === docId);
      if (!doc) continue;
      const finalSnap = snapshotArmature(doc.player);
      if (finalSnap) {
        const baseHist = doc.id === activeDocId ? history.current : doc.history;
        const nextHist = pushSnapToHistory(baseHist, finalSnap);
        if (doc.id === activeDocId) {
          history.current = nextHist;
          setHistoryState({
            canUndo: nextHist.index > 0,
            canRedo: nextHist.index < nextHist.stack.length - 1,
          });
        }
        setDocuments((prev) => prev.map((entry) => (entry.id === doc.id ? { ...entry, history: nextHist } : entry)));
      }
      flash(`「${doc.name}」AI 协作已结束，已恢复可编辑（可 Ctrl+Z 撤销）`);
    }

    prevLockedDocIdsRef.current = nextLocked;
  }, [activeDocId, documents, ensurePreAiCheckpoint, flash, history, lockMap, setDocuments, setHistoryState]);

  /** 动态 Tab 级只读守卫：切到被锁 Tab 立刻锁定，切到空闲 Tab/欢迎页或解锁后完整还原 */
  useEffect(() => {
    setReadonly(readonlyMode, () => {
      const now = Date.now();
      if (now - roNoticeRef.current > 1200) {
        roNoticeRef.current = now;
        flash(allowPreviewProjectIO ? '当前元件使用 Spine 原生预览，可播放、切换皮肤及保存或导出。'
          : 'AI 正在操作当前项目：已锁定编辑（可切换其它页签继续编辑，或点击「接管编辑」）');
      }
    }, { allowProjectIO: allowPreviewProjectIO });
  }, [readonlyMode, flash, allowPreviewProjectIO]);

  useEffect(() => {
    if (readonlyMode && activeDocId && player) {
      roBaselineRef.current = { docId: activeDocId, snap: snapshotArmature(player) };
    } else {
      roBaselineRef.current = null;
    }
  }, [activeDocId, player, readonlyMode, previewArmature]);

  const enforceReadonly = useCallback(() => {
    const current = playerRef.current;
    const base = roBaselineRef.current;
    if (!isReadonly() || !current || !base || base.docId !== activeDocIdRef.current || base.snap === null) return;
    if (snapshotArmature(current) === base.snap) return;
    const anim = current.animation?.name;
    const pos = current.position;
    restoreArmature(current, base.snap);
    if (anim && current.animationNames().includes(anim)) current.setAnimation(anim);
    current.seek(pos);
    assertWritable('integrity');
    setModelVersion((v) => v + 1);
    setVersion((v) => v + 1);
  }, [playerRef, setModelVersion, setVersion]);

  useEffect(() => { enforceReadonly(); }, [modelVersion, enforceReadonly]);

  useEffect(() => {
    if (!readonlyMode) return;
    const timer = window.setInterval(enforceReadonly, 1000);
    const onKey = (event: KeyboardEvent) => {
      if (!shouldBlockReadonlyKey(event, event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      assertWritable(`key:${event.key}`);
    };
    window.addEventListener('keydown', onKey, true);
    const root = document.querySelector('.app') as HTMLElement | null;
    const off = root ? installDomGuard(root, (a) => assertWritable(a)) : () => undefined;
    document.documentElement.classList.add('bs-readonly');
    (window as unknown as { __bonestudioSnapshot?: () => string | null }).__bonestudioSnapshot = () => snapshotArmature(playerRef.current);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('keydown', onKey, true);
      off();
      document.documentElement.classList.remove('bs-readonly');
    };
  }, [readonlyMode, enforceReadonly, playerRef]);

  useEffect(() => {
    if (readonlyMode && !allowTool(tool)) setTool('select');
  }, [readonlyMode, tool, setTool]);

  /** 上报当前打开的 Tabs 清单给后端（供 MCP `editor_tabs` / `project_open { activeTab: true }` 使用） */
  const pushTabsReport = useCallback(() => {
    const docs = documentsRef.current;
    const activeId = showWelcomeRef.current ? null : activeDocIdRef.current;
    const tabs = docs.map((doc) => ({
      id: doc.id,
      name: doc.name,
      kind: doc.workspaceName ? 'workspace'
        : doc.externalPath ? 'external'
          : doc.dirSource === 'samples' ? 'sample'
            : 'unsaved',
      collabKey: doc.collabKey,
      workspaceName: doc.workspaceName,
      externalPath: doc.externalPath,
      dirty: isDocumentDirty(doc, modelVersionRef.current),
      active: doc.id === activeId,
      armature: doc.player.skeleton.armature.name ?? '',
      animation: doc.player.animation?.name ?? null,
      frame: doc.player.position ?? 0,
    }));
    void fetch('/api/editor/tabs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: clientIdRef.current,
        activeTabId: activeId,
        showingWelcome: showWelcomeRef.current,
        tabs,
      }),
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(pushTabsReport, 180);
    return () => window.clearTimeout(timer);
  }, [activeDocId, documents, modelVersion, pushTabsReport, showWelcome]);

  useEffect(() => {
    pushTabsReport();
    const hb = window.setInterval(pushTabsReport, 5000);
    return () => window.clearInterval(hb);
  }, [pushTabsReport]);

  /** 用户主动点击「接管编辑」：解除 AI 锁并进入短时保护窗 */
  const takeoverActiveTab = useCallback(async () => {
    if (!activeLock) return;
    try {
      const res = await fetch('/api/projects/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ collabKey: activeLock.collabKey }),
      });
      if (!res.ok) {
        flash('接管编辑失败：本地服务无响应');
        return;
      }
      flash(`已接管编辑权（已暂停 ${activeLock.displayName} 的写入）`);
    } catch {
      flash('接管编辑失败：连不上本地服务');
    }
  }, [activeLock, flash]);

  const toggleFollowAgent = useCallback((next: boolean) => {
    setFollowAgent(next);
    if (next && activeLock && agentsSnap) {
      const sess = agentsSnap.sessions.find((s) => s.id === activeLock.sessionId) ?? null;
      jumpToSessionView(sess);
    }
  }, [activeLock, agentsSnap, jumpToSessionView]);

  const openCollabKeys = useMemo(() => new Set(documents.map((d) => d.collabKey)), [documents]);

  return {
    agentsSnap,
    connected,
    lockMap,
    activeLock,
    readonlyMode,
    allowPreviewProjectIO,
    activeAgentCount,
    followAgent,
    toggleFollowAgent,
    syncCounts,
    openCollabKeys,
    isDocLocked,
    markDismissedLockedTab,
    takeoverActiveTab,
  };
}
