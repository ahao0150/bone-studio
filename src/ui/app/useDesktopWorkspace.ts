import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { checkForUpdates, type UpdateCheckResult } from '../../core/appVersion';
import { getDesktopBridge } from './desktopBridge';
import type { SampleDef } from './appHelpers';
import { validateWorkspaceProjectName, type PromptRequest } from '../PromptDialog';

export interface WorkspaceProjectItem {
  name: string;
  skeleton: string;
  texture: string;
  image: string;
  source: 'ui' | 'ai';
  mtime: number;
  rev: number;
  thumb: string;
  lockedBy: { sessionId: string; displayName: string } | null;
  dir: string;
}

export interface UseDesktopWorkspaceParams {
  refreshAiProjects: () => Promise<void>;
  setAiProjects: Dispatch<SetStateAction<SampleDef[] | null>>;
  setNotice: Dispatch<SetStateAction<string | null>>;
  setPromptAsk: Dispatch<SetStateAction<PromptRequest | null>>;
  flash: (message: string, duration?: number) => void;
}

export function useDesktopWorkspace({
  refreshAiProjects,
  setAiProjects,
  setNotice,
  setPromptAsk,
  flash,
}: UseDesktopWorkspaceParams) {
  const [isDesktop, setIsDesktop] = useState<boolean>(() => Boolean(getDesktopBridge()));
  const [workspaceDir, setWorkspaceDir] = useState<string>('');
  const [recentWorkspaces, setRecentWorkspaces] = useState<string[]>([]);
  const [workspaceProjects, setWorkspaceProjects] = useState<WorkspaceProjectItem[]>([]);
  const [activeAgentCount, setActiveAgentCount] = useState<number>(0);
  const [mcpReady, setMcpReady] = useState<boolean>(false);
  const [availableUpdate, setAvailableUpdate] = useState<UpdateCheckResult | null>(null);

  const pullWorkspace = useCallback(async (): Promise<boolean> => {
    try {
      const res = await fetch('/api/workspace', { cache: 'no-store' });
      const ct = res.headers.get('content-type') ?? '';
      if (!res.ok || !ct.includes('application/json')) return false;
      const info = (await res.json()) as {
        workspaceDir?: string;
        recentWorkspaces?: string[];
        isDesktop?: boolean;
      };
      if (info.isDesktop) setIsDesktop(true);
      if (info.workspaceDir) setWorkspaceDir(info.workspaceDir);
      if (Array.isArray(info.recentWorkspaces)) setRecentWorkspaces(info.recentWorkspaces);
      return Boolean(info.isDesktop);
    } catch {
      return false;
    }
  }, []);

  const pullWorkspaceProjects = useCallback(async () => {
    try {
      const res = await fetch('/api/workspace/projects', { cache: 'no-store' });
      const ct = res.headers.get('content-type') ?? '';
      if (!res.ok || !ct.includes('application/json')) return;
      const data = (await res.json()) as { workspaceDir?: string; projects?: WorkspaceProjectItem[] };
      if (data.workspaceDir) setWorkspaceDir(data.workspaceDir);
      if (Array.isArray(data.projects)) setWorkspaceProjects(data.projects);
    } catch {
      /* ignore */
    }
  }, []);

  const pullMcpBadge = useCallback(async () => {
    try {
      const res = await fetch('/api/mcp/info', { cache: 'no-store' });
      const ct = res.headers.get('content-type') ?? '';
      if (!res.ok || !ct.includes('application/json')) return;
      const data = (await res.json()) as { built?: boolean; tools?: unknown[]; toolsError?: string | null };
      setMcpReady(Boolean(data.built && !data.toolsError && Array.isArray(data.tools) && data.tools.length > 0));
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let es: EventSource | null = null;
    let updateTimer = 0;
    void pullWorkspace().then((desktopBackend) => {
      if (disposed || (!desktopBackend && !getDesktopBridge())) return;
      void pullWorkspaceProjects();
      void pullMcpBadge();
      updateTimer = window.setTimeout(() => {
        if (disposed) return;
        void checkForUpdates().then((res) => {
          if (!disposed && res.hasUpdate) setAvailableUpdate(res);
        }).catch(() => undefined);
      }, 3000);
      if (typeof EventSource === 'undefined') return;
      es = new EventSource('/api/live');
      es.addEventListener('agents', (event) => {
        try {
          const snap = JSON.parse((event as MessageEvent<string>).data) as {
            projectsDir?: string;
            counts?: { active?: number; idle?: number };
          };
          if (snap.projectsDir) setWorkspaceDir(snap.projectsDir);
          setActiveAgentCount((snap.counts?.active ?? 0) + (snap.counts?.idle ?? 0));
          void pullWorkspaceProjects();
          void refreshAiProjects();
        } catch { /* ignore */ }
      });
      es.addEventListener('project', () => {
        void pullWorkspaceProjects();
        void refreshAiProjects();
      });
      es.addEventListener('workspace', (event) => {
        try {
          const info = JSON.parse((event as MessageEvent<string>).data) as {
            workspaceDir?: string;
            recentWorkspaces?: string[];
          };
          if (info.workspaceDir) setWorkspaceDir(info.workspaceDir);
          if (Array.isArray(info.recentWorkspaces)) setRecentWorkspaces(info.recentWorkspaces);
          void pullWorkspaceProjects();
          void refreshAiProjects();
        } catch { /* ignore */ }
      });
    });
    return () => {
      disposed = true;
      if (updateTimer) window.clearTimeout(updateTimer);
      es?.close();
    };
  }, [pullMcpBadge, pullWorkspace, pullWorkspaceProjects, refreshAiProjects]);

  const switchWorkspaceDir = useCallback(async (explicitDir?: string) => {
    const bridge = getDesktopBridge();
    const targetDir = explicitDir ?? (bridge ? await bridge.pickWorkspaceDir() : null);
    if (!targetDir) return false;
    try {
      const res = await fetch('/api/workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dir: targetDir }),
      });
      const data = (await res.json()) as { workspaceDir?: string; recentWorkspaces?: string[]; error?: string };
      if (!res.ok) {
        setNotice(`切换工作区失败：${data.error ?? `HTTP ${res.status}`}`);
        return false;
      }
      if (data.workspaceDir) setWorkspaceDir(data.workspaceDir);
      if (Array.isArray(data.recentWorkspaces)) setRecentWorkspaces(data.recentWorkspaces);
      await Promise.all([pullWorkspaceProjects(), refreshAiProjects(), pullMcpBadge()]);
      flash(`工作区已切换至 ${data.workspaceDir ?? targetDir}`);
      return true;
    } catch (err) {
      setNotice(`切换工作区失败：${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }, [flash, pullMcpBadge, pullWorkspaceProjects, refreshAiProjects, setNotice]);

  const openWorkspaceFolder = useCallback(async () => {
    try {
      const res = await fetch('/api/reveal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'ai', dir: '' }),
      });
      if (!res.ok) setNotice('无法打开工作区目录');
    } catch {
      setNotice('无法连接本地工作区服务');
    }
  }, [setNotice]);

  const revealWorkspaceProject = useCallback(async (name: string) => {
    try {
      const res = await fetch('/api/reveal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'ai', dir: name }),
      });
      if (!res.ok) setNotice(`找不到工程「${name}」的磁盘目录`);
    } catch {
      setNotice('无法打开工程所在目录');
    }
  }, [setNotice]);

  const renameWorkspaceProject = useCallback(async (from: string, to: string): Promise<boolean> => {
    try {
      const res = await fetch('/api/projects/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to }),
      });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setNotice(`重命名失败：${data?.error ?? `HTTP ${res.status}`}`);
        return false;
      }
      await Promise.all([pullWorkspaceProjects(), refreshAiProjects()]);
      flash(`已重命名「${from}」→「${to}」`);
      return true;
    } catch (err) {
      setNotice(`重命名失败：${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }, [flash, pullWorkspaceProjects, refreshAiProjects, setNotice]);

  const duplicateWorkspaceProject = useCallback(async (from: string, to: string): Promise<boolean> => {
    try {
      const res = await fetch('/api/projects/duplicate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to }),
      });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setNotice(`复制工程失败：${data?.error ?? `HTTP ${res.status}`}`);
        return false;
      }
      setAiProjects((prev) => prev);
      await Promise.all([pullWorkspaceProjects(), refreshAiProjects()]);
      flash(`已复制工程「${to}」到工作区`);
      return true;
    } catch (err) {
      setNotice(`复制工程失败：${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }, [flash, pullWorkspaceProjects, refreshAiProjects, setAiProjects, setNotice]);

  const promptRenameProject = useCallback((name: string) => {
    setPromptAsk({
      title: '重命名工作区工程',
      message: `将「${name}」重命名为（仅英文、数字、_ . -）`,
      placeholder: name,
      defaultValue: name,
      confirmLabel: '重命名',
      icon: 'edit',
      validate: validateWorkspaceProjectName,
      onSubmit: (nextName) => { void renameWorkspaceProject(name, nextName); },
    });
  }, [renameWorkspaceProject, setPromptAsk]);

  return {
    isDesktop,
    workspaceDir,
    recentWorkspaces,
    workspaceProjects,
    activeAgentCount,
    mcpReady,
    availableUpdate,
    pullWorkspaceProjects,
    switchWorkspaceDir,
    openWorkspaceFolder,
    revealWorkspaceProject,
    renameWorkspaceProject,
    promptRenameProject,
    duplicateWorkspaceProject,
  };
}
