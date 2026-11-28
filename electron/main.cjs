const { app, BrowserWindow, ipcMain, shell, dialog, session, net, protocol, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');
const { pathToFileURL } = require('url');
const overlayLayout = require('./overlay-layout.json');
const { setupUpdates } = require('./updates.cjs');
const { createDiscordPresence, buildDiscordActivity } = require('./discord-presence.cjs');
const { applicationId: discordApplicationId } = require('./discord-config.json');
const { getWindowSize, getCardBounds, isInsideCard, fitInWorkArea, readCardSize } = require('./overlay-geometry.cjs');
const {
  BuiltinBypassProxy,
  checkTcpPort,
  parseProxyHostPort,
  detectSystemVpnInterfaces,
  detectLocalProxy,
} = require('./network.cjs');

process.on('uncaughtException', (err) => {
  console.error('[Main] Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[Main] Unhandled Rejection:', reason);
});

try {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'local-media',
      privileges: {
        standard: true,
        secure: true,
        bypassCSP: true,
        allowServiceWorkers: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ]);
} catch {}

let mainWindow = null;
const discordPresence = createDiscordPresence(discordApplicationId);
let overlayWindow = null;
let cachedOverlayState = null;
const isWindows = process.platform === 'win32';
const overlayPadding = isWindows ? overlayLayout.windowsPadding : overlayLayout.defaultPadding;
let overlayCard = { width: overlayLayout.defaultWidth, height: overlayLayout.compactHeight, radius: 25 };
let overlayPointerCaptured = false;
let overlayIgnoresMouse = false;
let overlayInputTimer = null;

function safeSend(win, channel, ...args) {
  try {
    if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, ...args);
    }
  } catch {}
}
let currentProxyRule = null;
let cachedClientId = 'QhVEWrrJKvW4uSU5u5EoI0FTXYUGzy5k';
const builtinBypass = new BuiltinBypassProxy();
let activeNetworkStatus = {
  mode: 'auto',
  routeLabel: 'Direct / System',
  proxyRule: null,
  vpnActive: false,
  builtinActive: false,
  vpnInterfaces: [],
};

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else {
      createWindow();
    }
  });
}

app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Origin': 'https://soundcloud.com',
  'Referer': 'https://soundcloud.com/',
  'Accept': '*/*',
};

function getProxySettingsPath() {
  return path.join(app.getPath('userData'), 'proxy-settings.json');
}

function loadSavedProxy() {
  try {
    const file = getProxySettingsPath();
    if (fs.existsSync(file)) {
      const data = JSON.parse(fs.readFileSync(file, 'utf-8'));
      if (data && typeof data.proxy === 'string') {
        return data.proxy;
      }
    }
  } catch {}
  return null;
}

function saveProxySettings(proxy) {
  try {
    const file = getProxySettingsPath();
    fs.writeFileSync(file, JSON.stringify({ proxy }), 'utf-8');
  } catch {}
}

function getDownloadsPath() {
  const dir = path.join(app.getPath('downloads'), 'SoundCloud');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getAuthSessionPath() {
  return path.join(app.getPath('userData'), 'auth-session.json');
}

function loadSavedAuthSession() {
  try {
    const file = getAuthSessionPath();
    if (fs.existsSync(file)) {
      const data = JSON.parse(fs.readFileSync(file, 'utf-8'));
      if (data && typeof data === 'object') return data;
    }
  } catch {}
  return null;
}

function saveAuthSessionFile(sessionData) {
  try {
    fs.writeFileSync(getAuthSessionPath(), JSON.stringify(sessionData || {}), 'utf-8');
  } catch {}
}

function clearAuthSessionFile() {
  try {
    const file = getAuthSessionPath();
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch {}
}

function getNetworkSettingsPath() {
  return path.join(app.getPath('userData'), 'network-settings.json');
}

function loadNetworkSettings() {
  try {
    const file = getNetworkSettingsPath();
    if (fs.existsSync(file)) {
      const data = JSON.parse(fs.readFileSync(file, 'utf-8'));
      if (data && typeof data === 'object') {
        const mode = data.mode || (data.builtinProxyEnabled ? 'builtin' : 'auto');
        return {
          mode,
          dohEnabled: data.dohEnabled !== false,
          builtinProxyEnabled: mode === 'builtin',
          builtinProxyPort: data.builtinProxyPort || 8899,
          manualProxy: data.manualProxy || null,
        };
      }
    }
  } catch {}
  return {
    mode: 'auto',
    dohEnabled: true,
    builtinProxyEnabled: false,
    builtinProxyPort: 8899,
    manualProxy: null,
  };
}

function saveNetworkSettings(settings) {
  try {
    fs.writeFileSync(getNetworkSettingsPath(), JSON.stringify(settings || {}), 'utf-8');
  } catch {}
}

function getSessionProxyConfigForCurrentState() {
  if (activeNetworkStatus.mode === 'direct') {
    return { mode: 'direct' };
  }
  if (currentProxyRule) {
    return {
      proxyRules: currentProxyRule,
      proxyBypassRules: '127.0.0.1,localhost,<local>',
    };
  }
  return { mode: 'system' };
}

function notifyNetworkStatusChanged() {
  safeSend(mainWindow, 'sc:network-status-changed', activeNetworkStatus);
}

let networkRouteTask = Promise.resolve();
let appliedProxyConfig = '';
let appliedResolverMode = null;

function applyNetworkRoute() {
  const task = networkRouteTask.then(updateNetworkRoute);
  networkRouteTask = task.catch(() => {});
  return task;
}

async function updateNetworkRoute() {
  const settings = loadNetworkSettings();
  const sysVpn = detectSystemVpnInterfaces();
  builtinBypass.dohEnabled = settings.dohEnabled !== false;
  const mode = settings.mode || 'auto';
  let nextProxyRule = null;
  let routeLabel = 'Direct / System';
  let vpnActive = false;
  let builtinActive = false;
  const vpnInterfaces = sysVpn.interfaces;

  if (mode === 'builtin') {

    const started = await builtinBypass.start(settings.builtinProxyPort || 8899);
    if (started.success && started.proxy) {
      nextProxyRule = started.proxy;
      builtinActive = true;
      routeLabel = `Built-in Bypass (${started.port})`;
    } else {
      routeLabel = 'System route (built-in proxy unavailable)';
    }
  } else {
    if (mode === 'manual') {
      const rule = (settings.manualProxy || loadSavedProxy() || '').trim();
      if (rule) {
        const parsed = parseProxyHostPort(rule);
        const isLocal = parsed && (parsed.host === '127.0.0.1' || parsed.host === 'localhost');
        const ok = !isLocal || (await checkTcpPort(parsed.port, parsed.host, 600));
        if (ok) {
          nextProxyRule = rule;
          vpnActive = true;
          routeLabel = `Proxy (${rule})`;
        } else {
          routeLabel = `Proxy offline (${rule})`;
        }
      }
    } else if (mode === 'direct') {
      nextProxyRule = null;
      routeLabel = 'Direct Connection';
    } else {

      const detected = await detectLocalProxy();

      const savedRule = loadSavedProxy();
      let usableSaved = null;
      if (savedRule && !savedRule.includes(`:${builtinBypass.port}`)) {
        const parsed = parseProxyHostPort(savedRule);
        if (parsed && (parsed.host === '127.0.0.1' || parsed.host === 'localhost')) {
          if (await checkTcpPort(parsed.port, parsed.host, 400)) {
            usableSaved = savedRule;
          }
        }
      }

      if (usableSaved) {
        const matched = (detected.candidates || []).find((c) => c.proxy === usableSaved);
        nextProxyRule = usableSaved;
        vpnActive = true;
        routeLabel = matched ? matched.name : `VPN Proxy (${usableSaved})`;
      } else if (detected.success && detected.proxy) {
        nextProxyRule = detected.proxy;
        vpnActive = true;
        routeLabel = detected.name || 'Local VPN Proxy';
        saveProxySettings(nextProxyRule);
      } else if (sysVpn.hasTunnelVpn) {
        nextProxyRule = null;
        vpnActive = true;
        routeLabel = `System VPN (${vpnInterfaces[0]})`;
      } else {
        nextProxyRule = null;
        vpnActive = false;
        routeLabel = 'Direct / System';
      }
    }
  }

  const proxyCfg =
    mode === 'direct'
      ? { mode: 'direct' }
      : nextProxyRule
      ? { proxyRules: nextProxyRule, proxyBypassRules: '127.0.0.1,localhost,<local>' }
      : { mode: 'system' };
  const proxySignature = JSON.stringify(proxyCfg);
  const resolverMode = settings.dohEnabled && !vpnActive && !sysVpn.hasTunnelVpn ? 'automatic' : 'off';

  if (appliedResolverMode !== resolverMode && typeof app.configureHostResolver === 'function') {
    app.configureHostResolver({
      enableBuiltInResolver: resolverMode !== 'off',
      secureDnsMode: resolverMode,
      ...(resolverMode === 'automatic' ? {
        secureDnsServers: [
          'https://cloudflare-dns.com/dns-query',
          'https://dns.google/dns-query',
          'https://dns.adguard-dns.com/dns-query',
        ],
      } : {}),
    });
    await session.defaultSession.clearHostResolverCache();
    appliedResolverMode = resolverMode;
  }

  if (appliedProxyConfig !== proxySignature) {
    await session.defaultSession.setProxy(proxyCfg);
    if (appliedProxyConfig) await session.defaultSession.closeAllConnections();
    appliedProxyConfig = proxySignature;
  }
  if (mode !== 'builtin' && builtinBypass.running) await builtinBypass.stop();
  currentProxyRule = nextProxyRule;

  const prevSignature = JSON.stringify(activeNetworkStatus);
  activeNetworkStatus = {
    mode,
    routeLabel,
    proxyRule: currentProxyRule,
    vpnActive,
    builtinActive,
    vpnInterfaces,
  };

  if (JSON.stringify(activeNetworkStatus) !== prevSignature) {
    notifyNetworkStatusChanged();
  }

  return activeNetworkStatus;
}

async function fetchSoundCloudClientId(force = false) {
  if (cachedClientId && !force) {
    return cachedClientId;
  }
  try {
    const homeHtml = await fetchText('https://soundcloud.com');
    const scriptMatches = homeHtml.match(/https:\/\/a-v2\.sndcdn\.com\/assets\/[a-zA-Z0-9\-_.]+\.js/g) || [];

    const orderedScripts = [...scriptMatches].reverse().slice(0, 20);
    for (const sUrl of orderedScripts) {
      try {
        const jsText = await fetchText(sUrl);
        const match = jsText.match(/client_id\s*[:=]\s*["']([a-zA-Z0-9]{32})["']/);
        if (match && match[1]) {
          cachedClientId = match[1];
          try {
            fs.writeFileSync(
              path.join(app.getPath('userData'), 'client-id.json'),
              JSON.stringify({ clientId: cachedClientId, ts: Date.now() }),
              'utf-8'
            );
          } catch {}
          return cachedClientId;
        }
      } catch {}
    }
  } catch {}
  return cachedClientId || 'QhVEWrrJKvW4uSU5u5EoI0FTXYUGzy5k';
}

async function fetchBuffer(url) {
  const hostname = new URL(url).hostname;
  const headers = /(^|\.)(soundcloud\.com|sndcdn\.com)$/i.test(hostname)
    ? DEFAULT_HEADERS
    : { 'User-Agent': DEFAULT_HEADERS['User-Agent'], Accept: DEFAULT_HEADERS.Accept };
  if (net && typeof net.fetch === 'function') {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 18000);
    try {
      const res = await net.fetch(url, { headers, signal: controller.signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${res.statusText}`);
      }
      const ab = await res.arrayBuffer();
      return Buffer.from(ab);
    } finally {
      clearTimeout(timer);
    }
  }
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    const req = client.get(url, { headers }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return fetchBuffer(res.headers.location).then(resolve).catch(reject);
      }
      if (res.statusCode && res.statusCode >= 400) {
        return reject(new Error(`HTTP ${res.statusCode}: ${res.statusMessage}`));
      }
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.setTimeout(18000, () => {
      req.destroy(new Error('Network request timed out'));
    });
    req.on('error', reject);
  });
}

async function fetchText(url) {
  const buf = await fetchBuffer(url);
  return buf.toString('utf-8');
}

let networkProbeTask = Promise.resolve();

function testProxyRule(rule) {
  const task = networkProbeTask.then(() => probeProxyRule(rule));
  networkProbeTask = task.catch(() => {});
  return task;
}

async function probeProxyRule(rule) {
  const start = Date.now();
  const parsed = parseProxyHostPort(rule);
  if (parsed && (parsed.host === '127.0.0.1' || parsed.host === 'localhost')) {
    const isPortOpen = await checkTcpPort(parsed.port, parsed.host, 2000);
    if (!isPortOpen) {
      return {
        success: false,
        error: `Локальный порт ${parsed.host}:${parsed.port} закрыт. Убедитесь, что VPN/прокси-клиент запущен.`,
      };
    }
  }

  try {
    const config = rule
      ? { proxyRules: rule.trim(), proxyBypassRules: '127.0.0.1,localhost,<local>' }
      : getSessionProxyConfigForCurrentState();
    const probeSession = session.fromPartition('network-probe', { cache: false });
    await probeSession.setProxy(config);
    await probeSession.closeAllConnections();

    const res = await probeSession.fetch('https://soundcloud.com/', {
      headers: DEFAULT_HEADERS,
      signal: AbortSignal.timeout(7000),
    });
    await res.body?.cancel();
    if (res.ok) return { success: true, latency: Date.now() - start, status: res.status };
    return { success: false, status: res.status, error: `HTTP ${res.status}` };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function updateOverlayInput() {
  if (!isWindows || !overlayWindow?.isVisible()) return;
  const card = getCardBounds(overlayWindow.getContentBounds(), overlayCard, overlayPadding);
  const ignore = !overlayPointerCaptured && !isInsideCard(screen.getCursorScreenPoint(), card, overlayCard.radius);
  if (ignore !== overlayIgnoresMouse) {
    overlayWindow.setIgnoreMouseEvents(ignore);
    overlayIgnoresMouse = ignore;
  }
}

function stopOverlayInput() {
  if (overlayInputTimer) clearInterval(overlayInputTimer);
  overlayInputTimer = null;
  overlayPointerCaptured = false;
}

function createOverlayWindow() {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    return overlayWindow;
  }

  overlayCard = { width: overlayLayout.defaultWidth, height: overlayLayout.compactHeight, radius: 25 };
  overlayIgnoresMouse = false;
  const { workArea } = mainWindow && !mainWindow.isDestroyed()
    ? screen.getDisplayMatching(mainWindow.getBounds())
    : screen.getPrimaryDisplay();
  const size = getWindowSize(overlayCard, overlayPadding);
  const bounds = fitInWorkArea({
    ...size,
    x: workArea.x + (workArea.width - size.width) / 2,
    y: workArea.y + 14,
  }, workArea);

  overlayWindow = new BrowserWindow({
    title: 'SoundCloud Desktop Island',
    ...bounds,
    ...(isWindows ? { roundedCorners: false } : {}),
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    useContentSize: true,
    movable: true,
    show: false,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false,
    },
  });

  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  const distPath = path.join(__dirname, '../dist/index.html');
  if (process.env.VITE_DEV_SERVER_URL) {
    overlayWindow.loadURL(`${process.env.VITE_DEV_SERVER_URL}#/overlay`);
  } else if (fs.existsSync(distPath)) {
    overlayWindow.loadFile(distPath, { hash: '/overlay' });
  } else {
    overlayWindow.loadURL('http://localhost:5173/#/overlay').catch(() => {
      overlayWindow.loadFile(distPath, { hash: '/overlay' });
    });
  }

  overlayWindow.webContents.on('did-finish-load', () => {
    if (cachedOverlayState) {
      safeSend(overlayWindow, 'sc:overlay-state', cachedOverlayState);
    }
  });

  if (isWindows) {
    overlayWindow.on('show', () => {
      stopOverlayInput();
      updateOverlayInput();
      overlayInputTimer = setInterval(updateOverlayInput, 24);
    });
    overlayWindow.on('hide', stopOverlayInput);
  }

  overlayWindow.on('closed', () => {
    stopOverlayInput();
    overlayWindow = null;
  });

  return overlayWindow;
}

function createWindow() {
  const { width: availableWidth, height: availableHeight } = screen.getPrimaryDisplay().workAreaSize;
  const width = isWindows ? Math.min(1300, availableWidth) : 1300;
  const height = isWindows ? Math.min(870, availableHeight) : 870;
  mainWindow = new BrowserWindow({
    title: 'SoundCloud Desktop',
    width,
    height,
    minWidth: Math.min(1024, width),
    minHeight: Math.min(700, height),
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 18 } }
      : process.platform === 'win32'
      ? { titleBarStyle: 'hidden', roundedCorners: true }
      : { frame: false }),
    show: false,
    center: true,
    backgroundColor: '#121212',
    icon: path.join(__dirname, '../resources/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false,
    },
  });

  const showWindowSafely = () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      mainWindow.show();
      mainWindow.focus();
    }
  };

  mainWindow.once('ready-to-show', showWindowSafely);
  setTimeout(showWindowSafely, 1500);

  mainWindow.on('closed', () => {
    discordPresence.stop();
    mainWindow = null;
    if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.close();
  });

  mainWindow.on('minimize', () => {
    try {
      const win = createOverlayWindow();
      win.showInactive();
      win.setAlwaysOnTop(true, 'screen-saver');
      if (cachedOverlayState) {
        safeSend(win, 'sc:overlay-state', cachedOverlayState);
      }
    } catch {}
  });

  const distPath = path.join(__dirname, '../dist/index.html');
  mainWindow.webContents.on('render-process-gone', () => discordPresence.stop());
  mainWindow.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) discordPresence.stop();
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    console.warn('[Main] Failed to load URL:', validatedURL, errorCode, errorDescription);
    if (fs.existsSync(distPath) && validatedURL !== distPath) {
      mainWindow.loadFile(distPath).catch(() => {});
    }
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else if (fs.existsSync(distPath)) {
    mainWindow.loadFile(distPath);
  } else {
    mainWindow.loadURL('http://localhost:5173').catch(() => {
      mainWindow.loadFile(distPath);
    });
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

ipcMain.on('sc:discord-presence', (event, track) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame) return;
  discordPresence.update(buildDiscordActivity(track));
});

ipcMain.on('sc:overlay-sync-state', (event, state) => {
  cachedOverlayState = state;
  safeSend(overlayWindow, 'sc:overlay-state', state);
});

ipcMain.on('sc:overlay-action', (event, data) => {
  const { action, payload } = data || {};
  if (action === 'expand-app' || action === 'restore') {
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      } else {
        createWindow();
      }
    } catch {}
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.hide();
    }
    return;
  }
  if (action === 'close') {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.hide();
    }
    return;
  }
  safeSend(mainWindow, 'sc:overlay-command', { action, payload });
});

ipcMain.on('sc:overlay-pointer-captured', (event, captured) => {
  if (!isWindows || event.sender !== overlayWindow?.webContents) return;
  overlayPointerCaptured = captured === true;
  updateOverlayInput();
});

ipcMain.on('sc:overlay-move', (event, deltaX, deltaY) => {
  if (event.sender !== overlayWindow?.webContents || ![deltaX, deltaY].every(Number.isFinite)) return;
  const bounds = overlayWindow.getBounds();
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const next = fitInWorkArea({ ...bounds, x: bounds.x + deltaX, y: bounds.y + deltaY }, workArea);
  overlayWindow.setPosition(next.x, next.y);
});

ipcMain.handle('sc:resize-overlay', (event, payload) => {
  if (event.sender !== overlayWindow?.webContents) return;
  const card = readCardSize(payload);
  if (!card) return;
  overlayCard = card;
  const bounds = overlayWindow.getBounds();
  const { workArea } = screen.getDisplayMatching(bounds);
  const size = getWindowSize(card, overlayPadding);
  const width = Math.min(size.width, workArea.width);
  const height = Math.min(size.height, workArea.height);
  const widthChange = width - bounds.width;
  const x = bounds.x - widthChange * (payload.anchor === 'left' ? 0 : payload.anchor === 'right' ? 1 : 0.5);
  const next = fitInWorkArea({ x, y: bounds.y, width, height }, workArea);
  if (next.width === bounds.width && next.height === bounds.height && next.x === bounds.x && next.y === bounds.y) {
    updateOverlayInput();
    return;
  }
  const toggleResizable = process.platform === 'linux';
  if (toggleResizable) overlayWindow.setResizable(true);
  try {
    overlayWindow.setBounds(next);
  } finally {
    if (toggleResizable) overlayWindow.setResizable(false);
  }
  updateOverlayInput();
});

ipcMain.handle('sc:restore-main-window', () => {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else {
      createWindow();
    }
  } catch {}
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.hide();
  }
});

ipcMain.handle('sc:toggle-overlay', (event, explicitShow) => {
  const win = createOverlayWindow();
  const shouldShow = explicitShow !== undefined ? explicitShow : !win.isVisible();
  if (shouldShow) {
    win.showInactive();
    win.setAlwaysOnTop(true, 'screen-saver');
    if (cachedOverlayState) {
      safeSend(win, 'sc:overlay-state', cachedOverlayState);
    }
    return true;
  } else {
    win.hide();
    return false;
  }
});

async function resolvePinimgOriginal(rawUrl) {
  if (!rawUrl || !rawUrl.includes('pinimg.com')) return rawUrl;
  const origCandidate = rawUrl.replace(/\/(?:236x|474x|564x|736x|1200x)\//, '/originals/');
  if (origCandidate === rawUrl) return rawUrl;

  const probe = async (u) => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2000);
      const res = await fetch(u, { method: 'HEAD', signal: ctrl.signal });
      clearTimeout(timer);
      return res.ok;
    } catch {
      return false;
    }
  };

  if (await probe(origCandidate)) return origCandidate;

  const extMatch = origCandidate.match(/\.(jpg|jpeg|png|webp|gif)(\?.*)?$/i);
  if (extMatch) {
    const base = origCandidate.slice(0, extMatch.index);
    const suffix = extMatch[2] || '';
    for (const ext of ['png', 'jpg', 'webp', 'gif']) {
      if (ext.toLowerCase() === extMatch[1].toLowerCase()) continue;
      const altUrl = `${base}.${ext}${suffix}`;
      if (await probe(altUrl)) return altUrl;
    }
  }

  return rawUrl;
}

ipcMain.handle('sc:search-pinterest', async (event, query, animated) => {
  try {
    const cleanQuery = (query || 'dark aesthetic').trim();
    const fullQuery = animated
      ? `site:pinterest.com ${cleanQuery} gif loop`
      : `site:pinterest.com ${cleanQuery} wallpaper 4k`;

    const tokenRes = await fetch(`https://duckduckgo.com/?q=${encodeURIComponent(fullQuery)}&iax=images&ia=images`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    const html = await tokenRes.text();
    const match = html.match(/vqd=["']?([0-9-]+)["']?/i) || html.match(/vqd=([0-9-]+)/i);
    if (!match) return [];

    const vqd = match[1];
    const filterParam = animated ? '&f=type:gif' : '';
    const apiReq = `https://duckduckgo.com/i.js?l=us-en&o=json&q=${encodeURIComponent(fullQuery)}&vqd=${vqd}${filterParam}`;

    const res = await fetch(apiReq, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      },
    });
    const data = await res.json();
    const items = data.results || [];

    const filtered = items
      .filter((item) => {
        if (!item.image || !item.image.startsWith('http')) return false;
        if (item.image.includes('d53b014d86a6b6761bf649a0ed813c2b')) return false;
        if (item.image.includes('bing.net') || item.image.includes('gstatic.com')) return false;
        if (item.width && item.width < (animated ? 720 : 1200)) return false;
        if (item.height && item.height < (animated ? 480 : 720)) return false;
        return true;
      })
      .slice(0, 24);

    const resolved = await Promise.all(
      filtered.map(async (item, index) => {
        const fullUrl = await resolvePinimgOriginal(item.image);
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 1800);
          const headRes = await fetch(fullUrl, { method: 'HEAD', signal: ctrl.signal });
          clearTimeout(timer);
          if (!headRes.ok) return null;
        } catch {
          return null;
        }

        let thumbUrl = item.thumbnail || fullUrl;
        if (thumbUrl.includes('bing.net') && fullUrl.includes('pinimg.com')) {
          thumbUrl = fullUrl.replace('/originals/', '/736x/');
        } else if (thumbUrl.includes('pinimg.com/originals/')) {
          thumbUrl = thumbUrl.replace('/originals/', '/736x/');
        }

        const isVideo = /\.(mp4|webm)$/i.test(fullUrl);
        const isGif = /\.(gif)$/i.test(fullUrl) || !!animated;
        const cleanTitle = (item.title || 'Wallpaper')
          .replace(/\|.*|Etsy.*|-.*|Pinterest|Photo by .* on .*|Pin by .* on .*/gi, '')
          .trim() || 'Wallpaper';

        return {
          id: `pin-${Date.now()}-${index}`,
          title: cleanTitle,
          url: fullUrl,
          thumbnail: thumbUrl,
          width: item.width,
          height: item.height,
          source: item.url,
          type: isVideo ? 'video' : 'image',
          isAnimated: isVideo || isGif,
        };
      })
    );
    return resolved.filter(Boolean);
  } catch (err) {
    console.error('Electron Pinterest search error:', err);
    return [];
  }
});

ipcMain.handle('sc:resolve-pinterest-url', async (event, pinUrl) => {
  try {
    const trimmed = (pinUrl || '').trim();
    if (!trimmed) return { success: false, error: 'Empty URL' };

    if (/\.(jpg|jpeg|png|webp|gif|mp4|webm)(\?.*)?$/i.test(trimmed)) {
      const origUrl = trimmed.replace(/\/(?:236x|474x|564x|736x|1200x)\//, '/originals/');
      const isVideo = /\.(mp4|webm)(\?.*)?$/i.test(origUrl);
      return { success: true, url: origUrl, type: isVideo ? 'video' : 'image' };
    }

    const res = await fetch(trimmed, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      redirect: 'follow',
    });
    const html = await res.text();

    const mp4Matches = [...html.matchAll(/https:\/\/(?:v1\.pinimg\.com|v\.pinimg\.com)[^"'<>\s]+\.mp4/g)].map((m) => m[0]);
    if (mp4Matches.length > 0) {
      const bestVideo = mp4Matches.find((v) => v.includes('720p') || v.includes('1080p')) || mp4Matches[0];
      return { success: true, url: bestVideo, type: 'video' };
    }

    const ogVideo = html.match(/<meta property="og:video" content="([^"]+)"/);
    if (ogVideo) {
      return { success: true, url: ogVideo[1], type: 'video' };
    }

    const allOriginals = [...html.matchAll(/https:\/\/i\.pinimg\.com\/originals\/[a-zA-Z0-9\/._-]+\.(?:jpg|png|webp|gif)/g)]
      .map((m) => m[0])
      .filter((u) => !u.includes('d53b014d86a6b6761bf649a0ed813c2b'));

    if (allOriginals.length > 0) {
      return { success: true, url: allOriginals[0], type: 'image' };
    }

    const resMatches = [...html.matchAll(/https:\/\/i\.pinimg\.com\/(?:736x|1200x|564x|474x)\/[a-zA-Z0-9\/._-]+\.(?:jpg|png|webp|gif)/g)]
      .map((m) => m[0])
      .filter((u) => !u.includes('d53b014d86a6b6761bf649a0ed813c2b'));

    if (resMatches.length > 0) {
      const upgraded = resMatches[0].replace(/\/(?:736x|1200x|564x|474x)\//, '/originals/');
      return { success: true, url: upgraded, type: 'image' };
    }

    const ogImg = html.match(/<meta property="og:image" content="([^"]+)"/);
    if (ogImg && !ogImg[1].includes('d53b014d86a6b6761bf649a0ed813c2b')) {
      const upgraded = ogImg[1].replace(/\/(?:736x|1200x|564x|474x)\//, '/originals/');
      return { success: true, url: upgraded, type: 'image' };
    }

    return { success: false, error: 'Не удалось извлечь оригинальный медиафайл из ссылки Pinterest' };
  } catch (err) {
    return { success: false, error: err.message || 'Resolve failed' };
  }
});

ipcMain.handle('sc:window-minimize', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
});

ipcMain.handle('sc:window-maximize', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  }
});

ipcMain.handle('sc:window-close', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
});

ipcMain.handle('sc:select-save-file', async (event, defaultName) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save Audio Track',
    defaultPath: path.join(app.getPath('downloads'), defaultName),
    filters: [{ name: 'Audio Files (*.m4a, *.mp3)', extensions: ['m4a', 'mp3'] }],
  });
  if (result.canceled || !result.filePath) {
    return null;
  }
  return result.filePath;
});

ipcMain.handle('sc:select-download-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Destination Folder for Downloads',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0];
});

ipcMain.handle('sc:select-background-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose Background (GIF, Video, Image)',
    properties: ['openFile'],
    filters: [
      {
        name: 'Media Files (*.gif, *.mp4, *.webm, *.m4v, *.mov, *.png, *.jpg, *.jpeg, *.webp)',
        extensions: ['gif', 'mp4', 'webm', 'm4v', 'mov', 'png', 'jpg', 'jpeg', 'webp'],
      },
      { name: 'All Files (*.*)', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
    return null;
  }
  const filePath = result.filePaths[0];
  const normalized = filePath.replace(/\\/g, '/');
  const isVideo = /\.(mp4|webm|m4v|mov|mkv)$/i.test(normalized);
  return {
    url: `local-media://asset/${normalized}`,
    type: isVideo ? 'video' : 'image',
    fileName: path.basename(filePath),
  };
});

ipcMain.handle('sc:get-client-id', async (event, forceRefresh) => {
  return fetchSoundCloudClientId(Boolean(forceRefresh));
});

ipcMain.handle('sc:sync-session', async () => {
  try {
    const targetSession = session.defaultSession;
    if (!targetSession) return { success: false, error: 'Session unavailable' };

    const cookies = await targetSession.cookies.get({ domain: '.soundcloud.com' });
    const oauthCookie = cookies.find((c) => c.name === 'oauth_token');
    const clientId = await fetchSoundCloudClientId();

    if (oauthCookie && oauthCookie.value) {
      return { success: true, token: oauthCookie.value, clientId };
    }

    const allCookies = await targetSession.cookies.get({});
    const fallbackOauth = allCookies.find((c) => c.name.toLowerCase().includes('oauth'));
    if (fallbackOauth && fallbackOauth.value) {
      return { success: true, token: fallbackOauth.value, clientId };
    }

    return { success: false, error: 'No active SoundCloud session cookie found' };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

let loginTokenCaptureCallback = null;
let loginWebContentsId = null;

function installSessionHeaderHooks(targetSession) {
  if (!targetSession) return;
  const filter = { urls: ['*://*.soundcloud.com/*', '*://*.sndcdn.com/*'] };
  targetSession.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
    const reqHeaders = { ...details.requestHeaders };

    if (details.webContentsId === loginWebContentsId && new URL(details.url).hostname === 'api-v2.soundcloud.com' && loginTokenCaptureCallback) {
      const authHeader = reqHeaders['Authorization'] || reqHeaders['authorization'];
      if (authHeader && authHeader.startsWith('OAuth ')) {
        try {
          loginTokenCaptureCallback(authHeader, details.url);
        } catch {}
      }
    }

    if (!reqHeaders['Origin'] || reqHeaders['Origin'].startsWith('file://') || reqHeaders['Origin'].includes('localhost')) {
      reqHeaders['Origin'] = 'https://soundcloud.com';
    }
    if (!reqHeaders['Referer'] || reqHeaders['Referer'].startsWith('file://') || reqHeaders['Referer'].includes('localhost')) {
      reqHeaders['Referer'] = 'https://soundcloud.com/';
    }
    if (!reqHeaders['User-Agent']) {
      reqHeaders['User-Agent'] = DEFAULT_HEADERS['User-Agent'];
    }

    callback({ requestHeaders: reqHeaders });
  });
}

ipcMain.handle('sc:load-auth-session', () => loadSavedAuthSession());
ipcMain.handle('sc:save-auth-session', (event, data) => {
  saveAuthSessionFile(data);
  return { success: true };
});
ipcMain.handle('sc:clear-auth-session', async () => {
  clearAuthSessionFile();
  try {
    if (session.defaultSession) {
      await session.defaultSession.clearStorageData({ storages: ['cookies'] });
    }
  } catch {}
  return { success: true };
});
ipcMain.handle('sc:open-external', (event, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    shell.openExternal(url);
    return true;
  }
  return false;
});

ipcMain.handle('sc:api-fetch', async (event, { url, method = 'GET', headers = {}, body = null, timeoutMs = 15000 }) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await net.fetch(url, {
      method,
      headers: { ...DEFAULT_HEADERS, ...headers },
      body: body || undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      body: text,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      statusText: err?.message || 'Network error',
      body: '',
      error: err?.message || 'Network error',
    };
  } finally {
    clearTimeout(timer);
  }
});

ipcMain.handle('sc:set-proxy', async (event, proxyRule) => {
  const rule = proxyRule && proxyRule.trim();
  const settings = loadNetworkSettings();
  if (rule) {
    settings.mode = 'manual';
    settings.manualProxy = rule;
    settings.builtinProxyEnabled = false;
    saveProxySettings(rule);
  } else {
    settings.mode = 'auto';
    settings.manualProxy = null;
    settings.builtinProxyEnabled = false;
    saveProxySettings(null);
  }
  saveNetworkSettings(settings);
  const status = await applyNetworkRoute();
  return { success: true, proxy: status.proxyRule, status };
});

ipcMain.handle('sc:test-proxy', async (event, rule) => {
  return testProxyRule(rule);
});

ipcMain.handle('sc:detect-local-proxy', () => detectLocalProxy());

ipcMain.handle('sc:get-network-status', () => ({
  ...activeNetworkStatus,
  builtin: builtinBypass.getStatus(),
}));

ipcMain.handle('sc:refresh-network-route', async () => {
  return applyNetworkRoute();
});

ipcMain.handle('sc:set-network-mode', async (event, { mode, manualProxy }) => {
  const settings = loadNetworkSettings();
  const nextMode = ['auto', 'builtin', 'manual', 'direct'].includes(mode) ? mode : 'auto';
  settings.mode = nextMode;
  settings.builtinProxyEnabled = nextMode === 'builtin';
  if (typeof manualProxy === 'string') {
    settings.manualProxy = manualProxy.trim() || null;
    if (settings.manualProxy) saveProxySettings(settings.manualProxy);
  }
  saveNetworkSettings(settings);
  const status = await applyNetworkRoute();
  return { success: true, status };
});

ipcMain.handle('sc:open-login', async () => {
  await applyNetworkRoute();

  return new Promise((resolve) => {
    const loginWin = new BrowserWindow({
      width: 520,
      height: 720,
      parent: mainWindow,
      modal: true,
      title: 'Sign in to SoundCloud',
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
      },
    });

    const loginCookies = loginWin.webContents.session.cookies;
    loginWebContentsId = loginWin.webContents.id;
    let resolved = false;

    loginTokenCaptureCallback = (authHeader, reqUrl) => {
      if (authHeader && authHeader.startsWith('OAuth ') && !resolved) {
        resolved = true;
        loginTokenCaptureCallback = null;
        const token = authHeader.replace('OAuth ', '').trim();
        let clientId = cachedClientId;
        try {
          const urlObj = new URL(reqUrl);
          clientId = urlObj.searchParams.get('client_id') || cachedClientId;
        } catch {}

        setTimeout(() => {
          if (!loginWin.isDestroyed()) {
            loginWin.close();
          }
        }, 800);

        resolve({ success: true, token, clientId });
      }
    };

    const cookieHandler = (event, cookie) => {
      if (!resolved && cookie.name === 'oauth_token' && cookie.value && /(^|\.)soundcloud\.com$/i.test(cookie.domain || '')) {
        resolved = true;
        loginTokenCaptureCallback = null;
        loginCookies.removeListener('changed', cookieHandler);
        setTimeout(() => {
          if (!loginWin.isDestroyed()) loginWin.close();
        }, 800);
        resolve({ success: true, token: cookie.value, clientId: cachedClientId });
      }
    };
    loginCookies.on('changed', cookieHandler);

    loginWin.webContents.on('did-fail-load', (_event, errorCode, _description, _url, isMainFrame) => {
      if (resolved || !isMainFrame || errorCode === -3) return;
      const html = `<!doctype html>
<html lang="ru">
<meta charset="utf-8">
<title>Вход в SoundCloud</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #17171c; color: #fff; font: 15px system-ui, sans-serif; }
  main { max-width: 32ch; padding: 24px; }
  h1 { font-size: 20px; font-weight: 600; margin: 0 0 8px; }
  p { color: #a3a3b2; margin: 0 0 20px; line-height: 1.5; }
  a { color: #ffa373; text-underline-offset: 4px; }
</style>
<main>
  <h1>Страница входа недоступна</h1>
  <p>Проверьте подключение. Настройки сети находятся в окне приложения.</p>
  <a href="https://soundcloud.com/signin">Повторить загрузку</a>
</main>
</html>`;
      loginWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {});
    });

    loginWin.on('closed', () => {
      loginWebContentsId = null;
      loginTokenCaptureCallback = null;
      loginCookies.removeListener('changed', cookieHandler);
      if (!resolved) {
        resolved = true;
        resolve({ success: false, error: 'User closed the window' });
      }
    });

    loginWin.loadURL('https://soundcloud.com/signin').catch(() => {});
  });
});

ipcMain.handle('sc:download-track', async (event, trackData) => {
  try {
    const { title, artist, streamUrl, destinationPath, destinationFolder } = trackData;
    const cleanArtist = String(artist || 'Artist').replace(/[\\/:*?"<>|\r\n\t]/g, '_').slice(0, 80).trim();
    const cleanTitle = String(title || 'Track').replace(/[\\/:*?"<>|\r\n\t]/g, '_').slice(0, 100).trim();
    const sanitizedTitle = `${cleanArtist} - ${cleanTitle}`;
    const isHls = Boolean(streamUrl && streamUrl.includes('.m3u8'));
    const ext = isHls ? 'm4a' : 'mp3';

    let targetFile = destinationPath ? path.resolve(destinationPath) : null;
    if (!targetFile && destinationFolder) {
      targetFile = path.resolve(destinationFolder, `${sanitizedTitle}.${ext}`);
    }
    if (!targetFile) {
      targetFile = path.resolve(getDownloadsPath(), `${sanitizedTitle}.${ext}`);
    }

    if (!targetFile.toLowerCase().endsWith(`.${ext}`)) {
      targetFile = `${targetFile.replace(/\.(?:m4a|mp3)$/i, '')}.${ext}`;
    }

    const targetDir = path.dirname(targetFile);
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    if (isHls) {
      const m3u8Content = await fetchText(streamUrl);
      const lines = m3u8Content.split('\n').map((l) => l.trim());
      const segmentUrls = [];

      for (const line of lines) {
        if (line.startsWith('#EXT-X-MAP:')) {
          const uri = line.match(/(?:^|[:,])URI="([^"]+)"/)?.[1];
          if (uri) segmentUrls.push(new URL(uri, streamUrl).href);
        } else if (line && !line.startsWith('#')) {
          segmentUrls.push(new URL(line, streamUrl).href);
        }
      }

      if (segmentUrls.length === 0) {
        throw new Error('No audio segments found in HLS stream');
      }

      const chunks = [];
      for (const segUrl of segmentUrls) {
        const chunk = await fetchBuffer(segUrl);
        chunks.push(chunk);
      }

      const audioBuffer = Buffer.concat(chunks);
      fs.writeFileSync(targetFile, audioBuffer);
      return { success: true, filePath: targetFile };
    } else {
      const audioBuffer = await fetchBuffer(streamUrl);
      fs.writeFileSync(targetFile, audioBuffer);
      return { success: true, filePath: targetFile };
    }
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('sc:open-downloads-folder', () => {
  shell.openPath(getDownloadsPath());
  return true;
});

ipcMain.handle('sc:get-network-settings', () => loadNetworkSettings());
ipcMain.handle('sc:set-doh', async (event, enabled) => {
  const settings = loadNetworkSettings();
  settings.dohEnabled = !!enabled;
  saveNetworkSettings(settings);
  const status = await applyNetworkRoute();
  return { success: true, requiresRestart: false, status };
});

ipcMain.handle('sc:builtin-proxy-start', async (event, port) => {
  const settings = loadNetworkSettings();
  settings.mode = 'builtin';
  settings.builtinProxyEnabled = true;
  if (port && Number(port) > 0) settings.builtinProxyPort = Number(port);
  saveNetworkSettings(settings);
  const status = await applyNetworkRoute();
  const bStatus = builtinBypass.getStatus();
  return { success: bStatus.running, port: bStatus.port, proxy: bStatus.proxy, status };
});

ipcMain.handle('sc:builtin-proxy-stop', async () => {
  const settings = loadNetworkSettings();
  settings.mode = 'auto';
  settings.builtinProxyEnabled = false;
  saveNetworkSettings(settings);
  const status = await applyNetworkRoute();
  return { success: true, status };
});

ipcMain.handle('sc:builtin-proxy-status', () => builtinBypass.getStatus());
ipcMain.handle('sc:relaunch-app', () => {
  app.relaunch();
  app.quit();
  return { success: true };
});

app.whenReady().then(async () => {
  try {

    try {
      protocol.handle('local-media', (request) => {
        try {
          const u = new URL(request.url);
          let decoded = decodeURIComponent(u.pathname);
          if (u.host && /^[a-zA-Z]$/.test(u.host)) {
            decoded = u.host + ':' + decoded;
          } else if (u.host && u.host !== 'asset' && u.host !== 'local' && u.host !== 'localhost') {
            decoded = u.host + decoded;
          }
          if (/^\/[a-zA-Z]:/.test(decoded)) {
            decoded = decoded.slice(1);
          }
          const targetPath = path.resolve(decoded);
          if (!fs.existsSync(targetPath)) {
            console.error('[local-media] File not found:', targetPath);
            return new Response('File not found: ' + targetPath, { status: 404 });
          }
          const fileUrl = pathToFileURL(targetPath).toString();
          return net.fetch(fileUrl);
        } catch (err) {
          return new Response('Media streaming error: ' + err.message, { status: 500 });
        }
      });
    } catch (e) {
      console.error('Failed to register local-media handler:', e);
    }

    installSessionHeaderHooks(session.defaultSession);

    await applyNetworkRoute();

    setupUpdates({
      isMainWindow: (event) => event.sender === mainWindow?.webContents,
      notify: (status) => safeSend(mainWindow, 'sc:update-status-changed', status),
      getProxyConfig: getSessionProxyConfigForCurrentState,
    });
    createWindow();

    try {
      const savedIdPath = path.join(app.getPath('userData'), 'client-id.json');
      if (fs.existsSync(savedIdPath)) {
        const idData = JSON.parse(fs.readFileSync(savedIdPath, 'utf-8'));
        if (idData && idData.clientId) {
          cachedClientId = idData.clientId;
        }
      }
    } catch {}

    setInterval(() => {
      const settings = loadNetworkSettings();
      if (settings.mode === 'auto' && mainWindow && !mainWindow.isDestroyed()) {
        applyNetworkRoute().catch(() => {});
      }
    }, 20000);

    fetchSoundCloudClientId().catch(() => {});
  } catch (err) {
    console.error('[Main] Startup error in whenReady:', err);
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
