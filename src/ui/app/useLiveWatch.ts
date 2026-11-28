import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { Player } from '../../core/player';
import { restoreArmature, snapshotArmature } from '../../core/editing';
import { isSheetArmature } from '../../core/sheetEdit';
import { allowKey, allowTool, assertWritable, installDomGuard, isReadonly, setReadonly } from '../../core/readonlyGuard';
import type { ToolId } from '../chrome';
import { AI_ROOT } from './appHelpers';

export interface LiveParamsState {
  name: string | null;
  root: string;
  live: boolean;
  readonly: boolean;
  agent: string | null;
}

export interface UseLiveWatchParams {
  player: Player | null;
  playerRef: MutableRefObject<Player | null>;
  modelVersion: number;
  tool: ToolId;
  setTool: Dispatch<SetStateAction<ToolId>>;
  changeEditMode: (mode: 'armature' | 'animation') => void;
  closeProject: () => void;
  flash: (message: string, duration?: number) => void;
  setModelVersion: Dispatch<SetStateAction<number>>;
  setVersion: Dispatch<SetStateAction<number>>;
}

export function useLiveWatch({
  player,
  playerRef,
  modelVersion,
  tool,
  setTool,
  changeEditMode,
  closeProject,
  flash,
  setModelVersion,
  setVersion,
}: UseLiveWatchParams) {
  const [liveParams, setLiveParams] = useState<LiveParamsState>(() => {
    const q = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
    const ai = q.get('aiproject');
    const p = {
      name: ai ?? q.get('sample'),
      root: ai ? AI_ROOT : '/dbsamples',
      live: q.get('live') === '1',
      readonly: q.get('readonly') === '1',
      agent: q.get('agent'),
    };
    setReadonly(p.readonly);
    return p;
  });
  const readonlyMode = liveParams.readonly;

  const exitWatch = useCallback(() => {
    const opener = window.opener as Window | null;
    if (opener && !opener.closed) {
      try { opener.focus(); } catch { /* cross-origin / gone */ }
      window.close();
    }
    const q = new URLSearchParams(window.location.search);
    for (const k of ['readonly', 'live', 'agent', 'aiproject', 'sample', 'anim', 'frame', 'play']) q.delete(k);
    window.history.replaceState(null, '', `${window.location.pathname}${q.toString() ? `?${q}` : ''}`);
    setReadonly(false);
    window.__bonestudioLiveSse = false;
    setLiveParams({ name: null, root: '/dbsamples', live: false, readonly: false, agent: null });
    closeProject();
    flash('已退出观看');
  }, [closeProject, flash]);

  const roBaseline = useRef<string | null>(null);
  const roNotice = useRef(0);

  useEffect(() => {
    setReadonly(readonlyMode, () => {
      const now = Date.now();
      if (now - roNotice.current > 1200) {
        roNotice.current = now;
        flash('只读观看模式：不能编辑（正在观看 agent 编辑）');
      }
    });
  }, [readonlyMode, flash]);

  useEffect(() => {
    roBaseline.current = readonlyMode ? snapshotArmature(player) : null;
  }, [player, readonlyMode]);

  const enforceReadonly = useCallback(() => {
    const current = playerRef.current;
    if (!isReadonly() || !current || roBaseline.current === null) return;
    if (snapshotArmature(current) === roBaseline.current) return;
    const anim = current.animation?.name;
    const pos = current.position;
    restoreArmature(current, roBaseline.current);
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
      if (event.key === 'Escape' && !document.querySelector('.menu-pop, .stage-menu, [data-confirm-dialog], [data-ai-dialog], .modal-backdrop')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        exitWatch();
        return;
      }
      if (allowKey(event)) return;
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
  }, [readonlyMode, enforceReadonly, exitWatch, playerRef]);

  useEffect(() => { if (!allowTool(tool)) setTool('select'); }, [tool, setTool]);
  useEffect(() => {
    if (readonlyMode && player && !isSheetArmature(player.skeleton.armature)) changeEditMode('animation');
  }, [readonlyMode, player, changeEditMode]);

  const onLiveApplied = useCallback((kind: 'data' | 'follow') => {
    const current = playerRef.current;
    if (kind === 'data' && readonlyMode) roBaseline.current = snapshotArmature(current);
    setModelVersion((v) => v + 1);
    setVersion((v) => v + 1);
  }, [readonlyMode, playerRef, setModelVersion, setVersion]);

  useEffect(() => {
    const { name, root, live } = liveParams;
    if (!live || !name) return;
    let last: unknown;
    const timer = window.setInterval(() => {
      fetch(`${root}/manifest.json`, { cache: 'no-store' })
        .then((response) => (response.ok ? response.json() : null))
        .then((data: { samples?: Array<{ name: string; rev?: unknown }> } | null) => {
          const entry = data?.samples?.find((item) => item.name === name);
          if (!entry) return;
          if (last === undefined) { last = entry.rev ?? null; return; }
          if ((entry.rev ?? null) !== last) {
            if (window.__bonestudioLiveSse) { last = entry.rev ?? null; return; }
            window.location.reload();
          }
        })
        .catch(() => undefined);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [liveParams]);

  return { liveParams, setLiveParams, readonlyMode, exitWatch, onLiveApplied };
}
