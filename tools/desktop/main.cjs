/**
 * BoneStudio 原生桌面主进程：
 *   - 启动内嵌本地服务（127.0.0.1 HTTP + SSE，提供本地工作区持久化、缩略图、内置示例、零依赖 AI-MCP 管理）
 *   - 无边框现代桌面窗体（自绘一体式标题栏 + 专属应用图标 + 原生文件夹选择与资源管理器定位）
 */
const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const { existsSync, statSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const APP_ROOT = join(__dirname, '..', '..');
let mainWin = null;
let serverHandle = null;
let allowClose = false;

function resolveAssetPaths() {
  const packaged = app.isPackaged;
  const distDir = join(APP_ROOT, 'dist');
  const localServerModule = packaged
    ? join(process.resourcesPath, 'server', 'local-server.mjs')
    : join(APP_ROOT, 'dist-desktop', 'local-server.mjs');
  const mcpServerPath = packaged
    ? join(process.resourcesPath, 'mcp', 'server.js')
    : join(APP_ROOT, 'dist-mcp', 'server.js');
  const skillPath = packaged
    ? join(process.resourcesPath, 'mcp', 'SKILL.md')
    : join(APP_ROOT, 'docs', 'SKILL-bone-studio-mcp.md');
  const samplesDir = packaged
    ? join(process.resourcesPath, 'samples')
    : join(APP_ROOT, 'dist-desktop', 'samples');
  const iconPath = packaged
    ? join(process.resourcesPath, 'icon.ico')
    : join(APP_ROOT, 'tools', 'desktop', 'icon.png');
  return {
    packaged,
    distDir,
    localServerModule,
    mcpServerPath,
    skillPath,
    samplesDir: existsSync(samplesDir) ? samplesDir : null,
    iconPath: existsSync(iconPath) ? iconPath : undefined,
  };
}

function registerIpc() {
  ipcMain.handle('window:minimize', () => {
    mainWin?.minimize();
  });
  ipcMain.handle('window:toggleMaximize', () => {
    if (!mainWin) return false;
    if (mainWin.isMaximized()) mainWin.unmaximize();
    else mainWin.maximize();
    return mainWin.isMaximized();
  });
  ipcMain.handle('window:close', () => {
    mainWin?.close();
  });
  ipcMain.handle('window:forceClose', () => {
    allowClose = true;
    mainWin?.close();
  });
  ipcMain.handle('window:isMaximized', () => mainWin?.isMaximized() ?? false);
  ipcMain.handle('dialog:pickWorkspaceDir', async () => {
    const defaultPath = serverHandle?.getWorkspaceDir();
    const res = await dialog.showOpenDialog(mainWin ?? undefined, {
      title: '选择 BoneStudio 本地工作区文件夹',
      defaultPath,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });
  ipcMain.handle('dialog:openProjectFiles', async () => {
    const res = await dialog.showOpenDialog(mainWin ?? undefined, {
      title: '打开骨骼工程或数据文件',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '骨骼工程与动画数据',
          extensions: ['dbproj', 'json', 'dbbin', 'zip', 'atlas', 'png', 'jpg', 'jpeg', 'webp'],
        },
        { name: 'DragonBones 工程 (*.dbproj)', extensions: ['dbproj'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths;
  });
  ipcMain.handle('dialog:openProjectFolder', async () => {
    const res = await dialog.showOpenDialog(mainWin ?? undefined, {
      title: '打开外部项目文件夹',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });
  ipcMain.handle('dialog:saveDbproj', async (_event, defaultName) => {
    const base = typeof defaultName === 'string' && defaultName.trim() ? defaultName.trim() : 'project';
    const fileName = /\.dbproj$/i.test(base) ? base : `${base}.dbproj`;
    const res = await dialog.showSaveDialog(mainWin ?? undefined, {
      title: '保存 DragonBones 工程 (.dbproj)',
      defaultPath: fileName,
      filters: [
        { name: 'DragonBones Project (*.dbproj)', extensions: ['dbproj'] },
      ],
    });
    if (res.canceled || !res.filePath) return null;
    return res.filePath;
  });
  ipcMain.handle('shell:revealPath', async (_event, target) => {
    if (typeof target !== 'string' || !target.trim()) return false;
    const abs = resolve(target);
    if (!existsSync(abs)) return false;
    if (statSync(abs).isFile()) {
      shell.showItemInFolder(abs);
      return true;
    }
    const err = await shell.openPath(abs);
    return err === '';
  });
}

function createWindow(url, iconPath) {
  allowClose = false;
  const win = new BrowserWindow({
    width: 1480,
    height: 960,
    minWidth: 1120,
    minHeight: 720,
    frame: false,
    backgroundColor: '#0b0c10',
    autoHideMenuBar: true,
    icon: iconPath,
    show: false,
    title: 'BoneStudio - 龙骨动画编辑器',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.removeMenu();
  win.once('ready-to-show', () => win.show());
  win.on('maximize', () => win.webContents.send('window:maximize-changed', true));
  win.on('unmaximize', () => win.webContents.send('window:maximize-changed', false));
  win.loadURL(url);
  win.webContents.setWindowOpenHandler(({ url: nextUrl }) => {
    if (/^https?:\/\//i.test(nextUrl) && !nextUrl.startsWith(url)) {
      shell.openExternal(nextUrl);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });
  win.on('close', (event) => {
    if (!allowClose && !win.webContents.isLoading()) {
      event.preventDefault();
      if (!win.isDestroyed()) win.webContents.send('window:close-requested');
    }
  });
  win.on('closed', () => {
    if (mainWin === win) mainWin = null;
  });
  mainWin = win;
  return win;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWin) return;
    if (mainWin.isMinimized()) mainWin.restore();
    mainWin.focus();
  });

  app.whenReady().then(async () => {
    const assets = resolveAssetPaths();
    if (!existsSync(assets.localServerModule)) {
      dialog.showErrorBox('BoneStudio 启动失败', `缺少桌面后端模块：\n${assets.localServerModule}`);
      app.quit();
      return;
    }
    try {
      const mod = await import(pathToFileURL(assets.localServerModule).href);
      serverHandle = await mod.startDesktopServer({
        distDir: assets.distDir,
        samplesDir: assets.samplesDir,
        mcpServerPath: assets.mcpServerPath,
        skillPath: assets.skillPath,
        userDataDir: app.getPath('userData'),
        execPath: process.execPath,
        isPackaged: assets.packaged,
        appRoot: assets.packaged ? process.resourcesPath : APP_ROOT,
        onReveal: (target) => shell.openPath(target),
      });
      registerIpc();
      createWindow(serverHandle.url, assets.iconPath);
    } catch (err) {
      dialog.showErrorBox('BoneStudio 启动失败', err instanceof Error ? err.stack || err.message : String(err));
      app.quit();
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && serverHandle) {
      createWindow(serverHandle.url, resolveAssetPaths().iconPath);
    }
  });

  app.on('before-quit', async (event) => {
    if (serverHandle) {
      event.preventDefault();
      const handle = serverHandle;
      serverHandle = null;
      try { await handle.close(); } catch { /* ignore */ }
      app.exit(0);
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
