const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('boneStudioDesktop', {
  isDesktop: true,
  platform: process.platform,
  minimize: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
  close: () => ipcRenderer.invoke('window:close'),
  forceClose: () => ipcRenderer.invoke('window:forceClose'),
  isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  onMaximizeChange: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, maximized) => callback(Boolean(maximized));
    ipcRenderer.on('window:maximize-changed', listener);
    return () => ipcRenderer.removeListener('window:maximize-changed', listener);
  },
  onCloseRequested: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, reason) => callback(reason === 'update' ? 'update' : 'close');
    ipcRenderer.on('window:close-requested', listener);
    return () => ipcRenderer.removeListener('window:close-requested', listener);
  },
  getUpdateState: () => ipcRenderer.invoke('update:status'),
  startUpdate: (version) => ipcRenderer.invoke('update:start', version),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateState: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('update:changed', listener);
    return () => ipcRenderer.removeListener('update:changed', listener);
  },
  pickWorkspaceDir: () => ipcRenderer.invoke('dialog:pickWorkspaceDir'),
  openProjectFiles: () => ipcRenderer.invoke('dialog:openProjectFiles'),
  openProjectFolder: () => ipcRenderer.invoke('dialog:openProjectFolder'),
  saveDbprojDialog: (defaultName) => ipcRenderer.invoke('dialog:saveDbproj', defaultName),
  revealPath: (absPath) => ipcRenderer.invoke('shell:revealPath', absPath),
  getPathForFile: (file) => {
    try {
      return webUtils && typeof webUtils.getPathForFile === 'function' ? webUtils.getPathForFile(file) || '' : '';
    } catch {
      return '';
    }
  },
});
