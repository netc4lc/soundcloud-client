const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { app, ipcMain } = require('electron');

function canAutoUpdate() {
  if (!app.isPackaged || !fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))) return false;
  if (process.platform === 'win32') return !process.env.PORTABLE_EXECUTABLE_FILE;
  if (process.platform === 'darwin') {
    const bundle = path.resolve(process.resourcesPath, '../..');
    try {
      // Ad-hoc signed apps have no Developer ID team and cannot use Squirrel updates.
      const verified = spawnSync('/usr/bin/codesign', ['--verify', bundle], { timeout: 4000, encoding: 'utf8' });
      if (verified.status !== 0) return false;
      const signature = spawnSync('/usr/bin/codesign', ['--display', '--verbose=4', bundle], { timeout: 4000, encoding: 'utf8' });
      return signature.status === 0 &&
        /^Authority=Developer ID Application:/m.test(signature.stderr) &&
        /^TeamIdentifier=[A-Z0-9]{10}$/m.test(signature.stderr);
    } catch {
      return false;
    }
  }
  if (process.platform !== 'linux' || !process.env.APPIMAGE || process.env.SNAP) return false;
  try {
    fs.accessSync(path.dirname(process.env.APPIMAGE), fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function setupUpdates({ isMainWindow, notify, getProxyConfig }) {
  const updater = canAutoUpdate() ? require('electron-updater').autoUpdater : null;
  let status = { state: updater ? 'idle' : 'manual', currentVersion: app.getVersion() };
  let proxySignature;
  let checkTask;

  function setStatus(state, details = {}) {
    status = { currentVersion: status.currentVersion, state, ...details };
    notify(status);
  }

  function check() {
    if (!updater || ['downloading', 'ready', 'installing'].includes(status.state)) return Promise.resolve(status);
    if (checkTask) return checkTask;
    setStatus('checking');
    checkTask = (async () => {
      try {
        const proxy = getProxyConfig();
        const signature = JSON.stringify(proxy);
        if (signature !== proxySignature) {
          await updater.netSession.setProxy(proxy);
          if (proxySignature !== undefined) await updater.netSession.closeAllConnections();
          proxySignature = signature;
        }
        const result = await updater.checkForUpdates();
        if (!result) setStatus('manual');
        if (result?.downloadPromise) await result.downloadPromise;
      } catch (error) {
        console.warn('[Updates]', error.message);
        setStatus('error');
      }
      return status;
    })().finally(() => { checkTask = null; });
    return checkTask;
  }

  ipcMain.handle('sc:get-update-status', (event) => isMainWindow(event) ? status : null);
  ipcMain.handle('sc:check-for-updates', (event) => isMainWindow(event) ? check() : null);
  ipcMain.handle('sc:install-update', (event) => {
    if (!isMainWindow(event) || !updater || status.state !== 'ready') return status;
    setStatus('installing', { version: status.version });
    updater.quitAndInstall(false, true);
    return status;
  });

  if (!updater) return;

  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.disableWebInstaller = true;
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on('update-available', ({ version }) => setStatus('downloading', { version, progress: 0 }));
  updater.on('update-not-available', () => setStatus('current'));
  updater.on('download-progress', ({ percent }) => {
    const progress = Math.round(percent);
    if (status.state === 'downloading' && progress !== status.progress) {
      setStatus('downloading', { version: status.version, progress });
    }
  });
  updater.on('update-downloaded', ({ version }) => setStatus('ready', { version }));
  updater.on('error', (error) => {
    if (status.state === 'installing') {
      console.warn('[Updates]', error.message);
      setStatus('error');
    }
  });

  setTimeout(check, 8_000).unref();
  setInterval(check, 4 * 60 * 60_000).unref();
}

module.exports = { setupUpdates };
