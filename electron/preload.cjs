const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
  architecture: process.arch,
  overlayNativeDrag: process.platform === 'linux' && process.argv.includes('--sc-overlay-native-drag'),
  setDiscordPresence: (track) => ipcRenderer.send('sc:discord-presence', track),
  openLoginWindow: () => ipcRenderer.invoke('sc:open-login'),
  syncSession: () => ipcRenderer.invoke('sc:sync-session'),
  refreshSession: (staleToken) => ipcRenderer.invoke('sc:refresh-session', staleToken),
  getClientId: (forceRefresh) => ipcRenderer.invoke('sc:get-client-id', forceRefresh),
  downloadTrack: (trackData) => ipcRenderer.invoke('sc:download-track', trackData),
  openDownloadsFolder: () => ipcRenderer.invoke('sc:open-downloads-folder'),
  minimizeWindow: () => ipcRenderer.invoke('sc:window-minimize'),
  maximizeWindow: () => ipcRenderer.invoke('sc:window-maximize'),
  closeWindow: () => ipcRenderer.invoke('sc:window-close'),
  getDownloadFolder: () => ipcRenderer.invoke('sc:get-download-folder'),
  selectDownloadFolder: (saveAsDefault = false) => ipcRenderer.invoke('sc:select-download-folder', saveAsDefault),
  selectBackgroundFile: () => ipcRenderer.invoke('sc:select-background-file'),
  setProxy: (rule) => ipcRenderer.invoke('sc:set-proxy', rule),
  testProxy: (rule) => ipcRenderer.invoke('sc:test-proxy', rule),
  detectLocalProxy: () => ipcRenderer.invoke('sc:detect-local-proxy'),
  getNetworkSettings: () => ipcRenderer.invoke('sc:get-network-settings'),
  getNetworkStatus: () => ipcRenderer.invoke('sc:get-network-status'),
  setNetworkMode: (mode, manualProxy) => ipcRenderer.invoke('sc:set-network-mode', { mode, manualProxy }),
  refreshNetworkRoute: () => ipcRenderer.invoke('sc:refresh-network-route'),
  onNetworkStatusChanged: (callback) => {
    const listener = (event, status) => callback(status);
    ipcRenderer.on('sc:network-status-changed', listener);
    return () => ipcRenderer.removeListener('sc:network-status-changed', listener);
  },
  abortApiFetch: (id) => ipcRenderer.invoke('sc:api-abort', id),
  apiFetch: (opts) => ipcRenderer.invoke('sc:api-fetch', opts),
  loadAuthSession: () => ipcRenderer.invoke('sc:load-auth-session'),
  saveAuthSession: (data) => ipcRenderer.invoke('sc:save-auth-session', data),
  clearAuthSession: (options) => ipcRenderer.invoke('sc:clear-auth-session', options),
  onAppResumed: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('sc:app-resumed', listener);
    return () => ipcRenderer.removeListener('sc:app-resumed', listener);
  },
  openExternal: (url) => ipcRenderer.invoke('sc:open-external', url),
  setDoh: (enabled) => ipcRenderer.invoke('sc:set-doh', enabled),
  builtinProxyStart: (port) => ipcRenderer.invoke('sc:builtin-proxy-start', port),
  builtinProxyStop: () => ipcRenderer.invoke('sc:builtin-proxy-stop'),
  builtinProxyStatus: () => ipcRenderer.invoke('sc:builtin-proxy-status'),
  relaunchApp: () => ipcRenderer.invoke('sc:relaunch-app'),

  getUpdateStatus: () => ipcRenderer.invoke('sc:get-update-status'),
  checkForUpdates: () => ipcRenderer.invoke('sc:check-for-updates'),
  installUpdate: () => ipcRenderer.invoke('sc:install-update'),
  onUpdateStatusChanged: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('sc:update-status-changed', listener);
    return () => ipcRenderer.removeListener('sc:update-status-changed', listener);
  },

  sendOverlayState: (state) => ipcRenderer.send('sc:overlay-sync-state', state),
  onOverlayState: (callback) => {
    const listener = (event, state) => callback(state);
    ipcRenderer.on('sc:overlay-state', listener);
    return () => ipcRenderer.removeListener('sc:overlay-state', listener);
  },
  sendOverlayAction: (action, payload) => ipcRenderer.send('sc:overlay-action', { action, payload }),
  onOverlayCommand: (callback) => {
    const listener = (event, cmd) => callback(cmd);
    ipcRenderer.on('sc:overlay-command', listener);
    return () => ipcRenderer.removeListener('sc:overlay-command', listener);
  },
  resizeOverlay: (size) => ipcRenderer.invoke('sc:resize-overlay', size),
  moveOverlay: (deltaX, deltaY) => ipcRenderer.send('sc:overlay-move', deltaX, deltaY),
  setOverlayPointerCaptured: (captured) => ipcRenderer.send('sc:overlay-pointer-captured', captured),
  restoreMainWindow: () => ipcRenderer.invoke('sc:restore-main-window'),
  toggleOverlay: (show) => ipcRenderer.invoke('sc:toggle-overlay', show),

  searchPinterest: (query, animated) => ipcRenderer.invoke('sc:search-pinterest', query, animated),
  resolvePinterestUrl: (url) => ipcRenderer.invoke('sc:resolve-pinterest-url', url),
});
