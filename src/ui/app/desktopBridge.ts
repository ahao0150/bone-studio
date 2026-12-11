export type DesktopUpdateState =
  | { status: 'idle' | 'unsupported' }
  | { status: 'downloading'; version: string; percent: number }
  | { status: 'ready' | 'installing'; version: string }
  | { status: 'error'; version: string; message: string };

export interface BoneStudioDesktopBridge {
  isDesktop: true;
  platform: string;
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<boolean>;
  close: () => Promise<void>;
  forceClose: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  onMaximizeChange: (callback: (maximized: boolean) => void) => () => void;
  onCloseRequested: (callback: (reason: 'close' | 'update') => void) => () => void;
  getUpdateState?: () => Promise<DesktopUpdateState>;
  startUpdate?: (version: string) => Promise<void>;
  installUpdate?: () => Promise<boolean>;
  onUpdateState?: (callback: (state: DesktopUpdateState) => void) => () => void;
  pickWorkspaceDir: () => Promise<string | null>;
  openProjectFiles: () => Promise<string[] | null>;
  openProjectFolder: () => Promise<string | null>;
  saveDbprojDialog: (defaultName?: string) => Promise<string | null>;
  revealPath: (absPath: string) => Promise<boolean>;
  getPathForFile?: (file: File) => string;
}

declare global {
  interface Window {
    boneStudioDesktop?: BoneStudioDesktopBridge;
  }
}

export function getDesktopBridge(): BoneStudioDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.boneStudioDesktop;
  return bridge && bridge.isDesktop ? bridge : null;
}

export function isDesktopApp(): boolean {
  return getDesktopBridge() !== null;
}
