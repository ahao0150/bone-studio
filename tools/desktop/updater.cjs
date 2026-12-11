const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream, createWriteStream, existsSync } = require('node:fs');
const { mkdir, rename, rm } = require('node:fs/promises');
const { basename, dirname, extname, join } = require('node:path');
const { pipeline } = require('node:stream/promises');

const REPO = 'ahao0150/bone-studio';
const RELEASE_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const DOWNLOAD_HOSTS = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const STABLE_VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

function isNewer(version, currentVersion) {
  if (typeof version !== 'string' || !STABLE_VERSION.test(version) || !STABLE_VERSION.test(currentVersion)) return false;
  const current = currentVersion.split('.').map(Number);
  const next = version.split('.').map(Number);
  const index = next.findIndex((part, i) => part !== current[i]);
  return index !== -1 && next[index] > current[index];
}

async function getInstaller(net, version) {
  const response = await net.fetch(RELEASE_API, {
    headers: { Accept: 'application/vnd.github+json' },
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`GitHub 返回 HTTP ${response.status}`);
  const release = await response.json();
  const tag = `v${version}`;
  if (release.tag_name !== tag || release.draft || release.prerelease) {
    throw new Error('最新发行版已变化，请重新检查更新');
  }
  const name = `BoneStudio-Setup-${version}-x64.exe`;
  const url = `https://github.com/${REPO}/releases/download/${tag}/${name}`;
  const asset = release.assets?.find((entry) => entry.name === name && entry.state === 'uploaded');
  if (!asset || asset.browser_download_url !== url || !/^sha256:[0-9a-f]{64}$/.test(asset.digest) ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0) {
    throw new Error('GitHub 发行版缺少可校验的 Windows 安装包');
  }
  return { url, size: asset.size, sha256: asset.digest.slice(7) };
}

async function downloadInstaller(net, asset, partial, onProgress) {
  const signal = AbortSignal.timeout(30 * 60 * 1000);
  const request = net.request({ url: asset.url, redirect: 'manual', credentials: 'omit' });
  const abortRequest = () => request.abort();
  signal.addEventListener('abort', abortRequest, { once: true });
  try {
    const response = await new Promise((resolve, reject) => {
      let redirects = 0;
      request.on('redirect', (_status, _method, location) => {
        const url = new URL(location);
        if (++redirects > 5 || url.protocol !== 'https:' || !DOWNLOAD_HOSTS.has(url.host) || url.username || url.password) {
          reject(new Error('安装包下载重定向无效'));
          request.abort();
          return;
        }
        request.followRedirect();
      });
      request.once('response', resolve);
      request.once('error', reject);
      request.once('abort', () => reject(new Error('安装包下载超时')));
      request.end();
    });
    if (response.statusCode !== 200) throw new Error(`安装包下载失败（HTTP ${response.statusCode}）`);
    const hash = createHash('sha256');
    let size = 0;
    await pipeline(response, async function* (source) {
      for await (const chunk of source) {
        size += chunk.length;
        if (size > asset.size) throw new Error('安装包大小与发行版记录不一致');
        hash.update(chunk);
        yield chunk;
        onProgress(Math.min(99, Math.floor(100 * size / asset.size)));
      }
    }, createWriteStream(partial, { flags: 'wx' }), { signal });
    if (size !== asset.size || hash.digest('hex') !== asset.sha256) throw new Error('安装包校验失败');
  } catch (error) {
    request.abort();
    throw error;
  } finally {
    signal.removeEventListener('abort', abortRequest);
  }
}

function registerUpdateIpc({ app, ipcMain, net, getWindow, localUrl, canInstall }) {
  const productName = basename(process.execPath, extname(process.execPath));
  const supported = app.isPackaged && process.platform === 'win32' && process.arch === 'x64' &&
    existsSync(join(dirname(process.execPath), `Uninstall ${productName}.exe`));
  const localPrefix = `${new URL(localUrl).origin}/`;
  const directory = join(app.getPath('userData'), 'updates');
  const partial = join(directory, 'installer.part');
  const installer = join(directory, 'installer.exe');
  let state = { status: supported ? 'idle' : 'unsupported' };
  let stagedSha256;
  const cleanup = supported
    ? Promise.all([rm(partial, { force: true }), rm(installer, { force: true })]).catch(() => {})
    : Promise.resolve();

  function send(channel, value) {
    const contents = getWindow()?.webContents;
    if (contents && !contents.isDestroyed() && contents.getURL().startsWith(localPrefix)) {
      contents.send(channel, value);
    }
  }
  function setState(next) {
    state = next;
    send('update:changed', state);
  }
  function handle(channel, handler) {
    ipcMain.handle(channel, (event, ...args) => {
      const frame = event.senderFrame;
      if (!frame || frame !== getWindow()?.webContents.mainFrame || !frame.url.startsWith(localPrefix)) {
        throw new Error('更新请求必须来自 BoneStudio 主窗口');
      }
      return handler(...args);
    });
  }

  handle('update:status', () => state);
  handle('update:start', (version) => {
    if (!supported || !canInstall() || !isNewer(version, app.getVersion())) return;
    if (state.status === 'ready' && state.version === version) {
      send('window:close-requested', 'update');
      return;
    }
    if (state.status === 'downloading' || state.status === 'installing') return;
    setState({ status: 'downloading', version, percent: 0 });
    void (async () => {
      try {
        const asset = await getInstaller(net, version);
        await cleanup;
        await mkdir(directory, { recursive: true });
        await rm(partial, { force: true });
        await downloadInstaller(net, asset, partial, (percent) => {
          if (percent !== state.percent) setState({ status: 'downloading', version, percent });
        });
        await rm(installer, { force: true });
        await rename(partial, installer);
        stagedSha256 = asset.sha256;
        setState({ status: 'ready', version });
        if (canInstall()) send('window:close-requested', 'update');
      } catch (error) {
        await rm(partial, { force: true }).catch(() => {});
        setState({ status: 'error', version, message: error.message });
      }
    })();
  });

  handle('update:install', async () => {
    if (state.status !== 'ready' || !canInstall()) return false;
    const { version } = state;
    setState({ status: 'installing', version });
    try {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(installer)) hash.update(chunk);
      if (hash.digest('hex') !== stagedSha256) throw new Error('安装包校验失败');
      await new Promise((resolve, reject) => {
        const child = spawn(installer, ['/S', '--updated', '--force-run'], {
          cwd: directory, detached: true, stdio: 'ignore', windowsHide: true,
        });
        child.once('error', reject);
        child.once('spawn', () => { child.unref(); resolve(); });
      });
      app.quit();
      return true;
    } catch (error) {
      setState({ status: 'error', version, message: `无法启动安装包（${error.message}）` });
      return false;
    }
  });
}

module.exports = { registerUpdateIpc };
