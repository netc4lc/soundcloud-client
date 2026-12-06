const { app, BrowserWindow, ipcMain, shell, dialog, session, net, protocol, screen, safeStorage, powerMonitor } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL, fileURLToPath } = require('url');
const { randomUUID, randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const { Readable } = require('node:stream');
const overlayLayout = require('./overlay-layout.json');
const { usesWayland, mainWindowBounds, centeredWorkAreaBounds } = require('./window-platform.cjs');
const { writeDownload } = require('./media-download.cjs');
const { fetchWithManualRedirect } = require('./redirect-fetch.cjs');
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
const isMac = process.platform === 'darwin';
const isWayland = usesWayland();
if (isWindows) app.setAppUserModelId('com.soundcloud.desktop');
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
const fallbackClientId = 'QhVEWrrJKvW4uSU5u5EoI0FTXYUGzy5k';
let cachedClientId = '';
let clientIdFetchedAt = 0;
let clientIdTask;
let lastClientIdAttempt = 0;
let lastForcedClientIdAttempt = 0;
const hookedSessions = new WeakSet();
const appEntryPath = path.resolve(__dirname, '../dist/index.html');
const activeApiRequests = new Map();

function isSoundCloudApi(url) {
  return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
    /^api(?:-[a-z0-9]+)?\.soundcloud\.com$/.test(url.hostname);
}

function isAllowedAppUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'file:') return fileURLToPath(url) === appEntryPath;
    if (app.isPackaged) return false;
    const devUrl = new URL(process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173');
    return url.origin === devUrl.origin && url.pathname === devUrl.pathname;
  } catch {
    return false;
  }
}

function isAppFrame(event, allowOverlay = false) {
  const sender = event.sender;
  return Boolean(sender && (sender === mainWindow?.webContents || (allowOverlay && sender === overlayWindow?.webContents)) &&
    event.senderFrame === sender.mainFrame && isAllowedAppUrl(event.senderFrame?.url));
}

function handleApp(channel, handler, allowOverlay = false) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isAppFrame(event, allowOverlay)) throw new Error('Untrusted app frame');
    return handler(event, ...args);
  });
}

function protectAppWindow(win) {
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedAppUrl(url)) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
}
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
    } else if (app.isReady()) {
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

function downloadFolderSetting() {
  return path.join(app.getPath('userData'), 'download-folder.json');
}

function preferredDownloadFolder() {
  try {
    const { folder } = JSON.parse(fs.readFileSync(downloadFolderSetting(), 'utf8'));
    if (typeof folder === 'string' && path.isAbsolute(folder)) return folder;
  } catch {}
  return null;
}

function getDownloadsPath() {
  const folder = path.join(app.getPath('downloads'), 'SoundCloud');
  fs.mkdirSync(folder, { recursive: true });
  return folder;
}

function saveDownloadFolder(folder) {
  const file = downloadFolderSetting();
  const temporary = file + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify({ folder }), { mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function getAuthSessionPath() {
  return path.join(app.getPath('userData'), 'auth-session.json');
}

function getSessionKeyPath() {
  return path.join(app.getPath('userData'), 'session-key.bin');
}

function getOrCreateSessionKey() {
  const keyFile = getSessionKeyPath();
  try {
    if (fs.existsSync(keyFile)) {
      const existing = fs.readFileSync(keyFile);
      if (existing.length === 32) return existing;
    }
  } catch {}
  const fresh = randomBytes(32);
  fs.writeFileSync(keyFile, fresh, { mode: 0o600 });
  return fresh;
}

function loadSavedAuthSession() {
  try {
    const file = getAuthSessionPath();
    if (fs.existsSync(file)) {
      const data = JSON.parse(fs.readFileSync(file, 'utf-8'));
      if (data?.encrypted && canPersistCredentials()) {
        return { ...data.session, oauthToken: safeStorage.decryptString(Buffer.from(data.encrypted, 'base64')) };
      }
      if (data?.sealed && data.iv && data.tag && data.cipher) {
        const key = getOrCreateSessionKey();
        const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(data.iv, 'base64'));
        decipher.setAuthTag(Buffer.from(data.tag, 'base64'));
        const decrypted = Buffer.concat([
          decipher.update(Buffer.from(data.cipher, 'base64')),
          decipher.final(),
        ]).toString('utf8');
        return { ...data.session, oauthToken: decrypted };
      }
      if (typeof data?.oauthToken === 'string' && data.oauthToken) {
        saveAuthSessionFile(data);
        return data;
      }
    }
  } catch {}
  return null;
}

function canPersistCredentials() {
  return safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text');
}

function saveAuthSessionFile(data) {
  if (typeof data?.oauthToken !== 'string' || !data.oauthToken) {
    clearAuthSessionFile();
    return false;
  }
  const { oauthToken, clientId, user } = data;
  const filename = getAuthSessionPath();
  const temporary = filename + '.tmp';
  try {
    let payload;
    if (canPersistCredentials()) {
      const encrypted = safeStorage.encryptString(oauthToken).toString('base64');
      payload = { encrypted, session: { clientId, user } };
    } else {
      const key = getOrCreateSessionKey();
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(oauthToken, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      payload = {
        sealed: true,
        iv: iv.toString('base64'),
        tag: tag.toString('base64'),
        cipher: encrypted.toString('base64'),
        session: { clientId, user },
      };
    }
    fs.writeFileSync(temporary, JSON.stringify(payload), { mode: 0o600 });
    fs.renameSync(temporary, filename);
    return true;
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function clearAuthSessionFile() {
  fs.rmSync(getAuthSessionPath(), { force: true });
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
  const file = getNetworkSettingsPath();
  const temporary = file + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(settings), { mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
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
  if (['manual', 'builtin'].includes(activeNetworkStatus.mode)) return unavailableProxy;
  return { mode: 'system' };
}

function notifyNetworkStatusChanged() {
  safeSend(mainWindow, 'sc:network-status-changed', activeNetworkStatus);
}

let networkRouteTask = Promise.resolve();
let pendingRoute;
const proxyProbeCache = new Map();
const proxyProbeFailures = new Map();
const unavailableProxy = { mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:1' };
let appliedProxyConfig = '';
let appliedResolverMode = null;

function applyNetworkRoute() {
  const settings = loadNetworkSettings();
  const signature = JSON.stringify(settings);
  if (pendingRoute?.signature === signature) return pendingRoute.task;
  const task = networkRouteTask.then(() => updateNetworkRoute(settings));
  pendingRoute = { signature, task };
  networkRouteTask = task.catch(() => {}).finally(() => {
    if (pendingRoute?.task === task) pendingRoute = undefined;
  });
  return task;
}

async function updateNetworkRoute(settings) {
  const sysVpn = detectSystemVpnInterfaces();
  const useDoh = settings.dohEnabled !== false;
  if (builtinBypass.dohEnabled !== useDoh) builtinBypass.dnsCache.clear();
  builtinBypass.dohEnabled = useDoh;
  const mode = settings.mode || 'auto';
  let nextProxyRule = null;
  let routeLabel = 'Direct / System';
  let vpnActive = false;
  let builtinActive = false;
  const vpnInterfaces = sysVpn.interfaces;

  if (mode === 'builtin') {
    const wantedPort = settings.builtinProxyPort || 8899;
    if (builtinBypass.running && builtinBypass.requestedPort !== wantedPort) await builtinBypass.stop();
    const started = await builtinBypass.start(wantedPort);
    if (started.success) builtinBypass.requestedPort = wantedPort;
    if (started.success && started.proxy) {
      nextProxyRule = started.proxy;
      builtinActive = true;
      routeLabel = `Built-in Bypass (${started.port})`;
    } else {
      routeLabel = 'Built-in proxy unavailable';
    }
  } else {
    if (mode === 'manual') {
      const parsed = parseProxyHostPort(settings.manualProxy || loadSavedProxy());
      if (parsed) {
        const isLocal = ['127.0.0.1', 'localhost', '::1'].includes(parsed.host);
        const online = !isLocal || await checkTcpPort(parsed.port, parsed.host, 600);
        nextProxyRule = parsed.rule;
        vpnActive = online;
        routeLabel = online ? `Proxy (${parsed.rule})` : `Proxy offline (${parsed.rule})`;
      } else {
        routeLabel = 'Manual proxy unavailable';
      }

    } else if (mode === 'direct') {
      nextProxyRule = null;
      routeLabel = 'Direct Connection';
    } else {

      const detected = await detectLocalProxy();
      const saved = parseProxyHostPort(loadSavedProxy())?.rule;
      const candidates = [...new Set([currentProxyRule, saved, ...(detected.candidates || []).map((candidate) => candidate.proxy)].filter(Boolean))]
        .filter((rule) => rule !== builtinBypass.getStatus().proxy);
      for (const rule of candidates.slice(0, 4)) {
        let probe = proxyProbeCache.get(rule);
        if (!probe || probe.expires < Date.now()) {
          const result = await probeProxyRule(rule, 3500);
          if (result.success) {
            proxyProbeFailures.delete(rule);
            probe = { result, expires: Date.now() + 60_000 };
          } else {
            const failures = (proxyProbeFailures.get(rule) || 0) + 1;
            proxyProbeFailures.set(rule, failures);
            const parsedRule = parseProxyHostPort(rule);
            const isLocal = parsedRule && ['127.0.0.1', 'localhost', '::1'].includes(parsedRule.host);
            const portStillOpen = isLocal ? await checkTcpPort(parsedRule.port, parsedRule.host, 500) : false;
            // Keep an already-active proxy through a single slow probe if its local port is still listening.
            if (rule === currentProxyRule && failures < 2 && (!isLocal || portStillOpen)) {
              probe = { result: { success: true, softKeep: true }, expires: Date.now() + 15_000 };
            } else {
              probe = { result, expires: Date.now() + 30_000 };
            }
          }
          if (proxyProbeCache.size >= 32) proxyProbeCache.delete(proxyProbeCache.keys().next().value);
          proxyProbeCache.set(rule, probe);
        }
        if (probe.result.success) {
          nextProxyRule = rule;
          break;
        }
      }
      if (nextProxyRule) {
        vpnActive = true;
        routeLabel = detected.candidates?.find((candidate) => candidate.proxy === nextProxyRule)?.name || `VPN Proxy (${nextProxyRule})`;
        if (nextProxyRule !== saved) saveProxySettings(nextProxyRule);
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
      : ['manual', 'builtin'].includes(mode)
        ? unavailableProxy
        : { mode: 'system' };
  const proxySignature = JSON.stringify(proxyCfg);
  const resolverMode = settings.dohEnabled && !nextProxyRule && !sysVpn.hasTunnelVpn ? 'automatic' : 'off';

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
    const loginSession = session.fromPartition(LOGIN_PARTITION);
    await Promise.all([
      session.defaultSession.setProxy(proxyCfg),
      loginSession.setProxy(proxyCfg),
    ]);
    if (appliedProxyConfig) {
      await Promise.all([
        session.defaultSession.closeAllConnections().catch(() => {}),
        loginSession.closeAllConnections().catch(() => {}),
      ]);
    }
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
  const now = Date.now();
  if (clientIdTask) return clientIdTask;
  if (!force && cachedClientId) {
    if (now - clientIdFetchedAt > 45 * 60_000 && now - lastClientIdAttempt >= 30_000) {
      void fetchSoundCloudClientId(true);
    }
    return cachedClientId;
  }
  if (force) {
    if (now - lastForcedClientIdAttempt < 5_000) return cachedClientId || fallbackClientId;
    lastForcedClientIdAttempt = now;
  } else if (now - lastClientIdAttempt < 30_000) {
    return cachedClientId || fallbackClientId;
  }

  lastClientIdAttempt = now;
  clientIdTask = (async () => {
    const signal = AbortSignal.timeout(10000);
    try {
      const html = await fetchText('https://soundcloud.com', signal);
      const scripts = [...new Set(html.match(/https:\/\/a-v2\.sndcdn\.com\/assets\/[a-zA-Z0-9._-]+\.js/g) || [])].reverse().slice(0, 20);
      for (let offset = 0; offset < scripts.length && !signal.aborted; offset += 4) {
        const batch = await Promise.allSettled(scripts.slice(offset, offset + 4).map(async (url) => {
          const js = await fetchText(url, signal);
          return js.match(/client_id\s*[:=]\s*["']([a-zA-Z0-9]{32})["']/)?.[1];
        }));
        const found = batch.find((result) => result.status === 'fulfilled' && result.value)?.value;
        if (!found) continue;
        cachedClientId = found;
        clientIdFetchedAt = Date.now();
        try {
          fs.writeFileSync(path.join(app.getPath('userData'), 'client-id.json'),
            JSON.stringify({ clientId: cachedClientId, ts: clientIdFetchedAt }));
        } catch {}
        break;
      }
    } catch {}
    return cachedClientId || fallbackClientId;
  })().finally(() => { clientIdTask = undefined; });
  return clientIdTask;
}

async function fetchText(start, signal) {
  let url = new URL(start);
  for (let hops = 0; hops < 4; hops++) {
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
        !/(^|\.)(soundcloud\.com|sndcdn\.com)$/.test(url.hostname)) {
      throw new Error('Unsupported SoundCloud asset URL');
    }
    const res = await fetchWithManualRedirect(url.href, { headers: DEFAULT_HEADERS, signal });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      url = new URL(res.headers.get('Location'), url);
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`HTTP ${res.status}`);
    }
    return (await readLimitedBody(res, 8 * 1024 * 1024)).toString('utf8');
  }
  throw new Error('Too many SoundCloud asset redirects');
}

let networkProbeTask = Promise.resolve();

function testProxyRule(rule) {
  const task = networkProbeTask.then(() => probeProxyRule(rule));
  networkProbeTask = task.catch(() => {});
  return task;
}

async function probeProxyRule(rule, timeoutMs = 7000) {
  const start = Date.now();
  const parsed = parseProxyHostPort(rule);
  if (rule && !parsed) return { success: false, error: 'Invalid proxy address' };
  if (parsed && ['127.0.0.1', 'localhost', '::1'].includes(parsed.host)) {
    const isPortOpen = await checkTcpPort(parsed.port, parsed.host, 2000);
    if (!isPortOpen) {
      return {
        success: false,
        error: `Локальный порт ${parsed.host}:${parsed.port} закрыт. Убедитесь, что VPN/прокси-клиент запущен.`,
      };
    }
  }

  try {
    const config = parsed
      ? { proxyRules: parsed.rule, proxyBypassRules: '127.0.0.1,localhost,<local>' }
      : getSessionProxyConfigForCurrentState();
    const probeSession = session.fromPartition(timeoutMs === 7000 ? 'network-probe' : 'network-auto-probe', { cache: false });
    await probeSession.setProxy(config);
    await probeSession.closeAllConnections();

    const res = await probeSession.fetch('https://api-v2.soundcloud.com/', {
      headers: DEFAULT_HEADERS,
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
      credentials: 'omit',
    });
    await res.body?.cancel();
    if (res.ok || [400, 401, 403, 404, 429].includes(res.status)) {
      return { success: true, latency: Date.now() - start, status: res.status };
    }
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
      additionalArguments: isWayland ? ['--sc-overlay-native-drag'] : [],
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  protectAppWindow(overlayWindow);
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  if (isMac) overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });

  const distPath = path.join(__dirname, '../dist/index.html');
  if (!app.isPackaged && process.env.VITE_DEV_SERVER_URL) {
    overlayWindow.loadURL(`${process.env.VITE_DEV_SERVER_URL}#/overlay`);
  } else if (fs.existsSync(distPath)) {
    overlayWindow.loadFile(distPath, { hash: '/overlay' });
  } else if (!app.isPackaged) {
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

function showOverlay(win) {
  if (isWayland) win.show();
  else win.showInactive();
  if (cachedOverlayState) safeSend(win, 'sc:overlay-state', cachedOverlayState);
}

function createWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const initialBounds = centeredWorkAreaBounds(workArea);
  mainWindow = new BrowserWindow({
    title: 'SoundCloud Desktop',
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth: initialBounds.minWidth,
    minHeight: initialBounds.minHeight,
    ...(isWayland ? {} : { x: initialBounds.x, y: initialBounds.y }),
    autoHideMenuBar: true,
    ...(isMac
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 18 } }
      : isWindows
      ? { titleBarStyle: 'hidden', roundedCorners: true }
      : { frame: false }),
    show: false,
    backgroundColor: '#121212',
    icon: path.join(__dirname, '../resources', isWindows ? 'icon.ico' : 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  protectAppWindow(mainWindow);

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
      showOverlay(win);
    } catch {}
  });

  const distPath = path.join(__dirname, '../dist/index.html');
  mainWindow.webContents.on('render-process-gone', () => discordPresence.stop());
  mainWindow.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) discordPresence.stop();
  });

  mainWindow.webContents.on('did-fail-load', (event, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    console.warn('[Main] Failed to load app:', description);
    if (!url.startsWith('file:') && fs.existsSync(distPath)) {
      void mainWindow?.loadFile(distPath).catch(() => {});
    }
  });

  if (!app.isPackaged && process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else if (fs.existsSync(distPath)) {
    mainWindow.loadFile(distPath);
  } else if (!app.isPackaged) {
    mainWindow.loadURL('http://localhost:5173').catch(() => {
      mainWindow.loadFile(distPath);
    });
  }

}

ipcMain.on('sc:discord-presence', (event, track) => {
  if (!isAppFrame(event)) return;
  discordPresence.update(buildDiscordActivity(track));
});

ipcMain.on('sc:overlay-sync-state', (event, state) => {
  if (!isAppFrame(event)) return;
  cachedOverlayState = state;
  safeSend(overlayWindow, 'sc:overlay-state', state);
});

ipcMain.on('sc:overlay-action', (event, data) => {
  if (!isAppFrame(event, true) || event.sender !== overlayWindow?.webContents) return;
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
  if (!isWindows || !isAppFrame(event, true) || event.sender !== overlayWindow?.webContents) return;
  overlayPointerCaptured = captured === true;
  updateOverlayInput();
});

ipcMain.on('sc:overlay-move', (event, deltaX, deltaY) => {
  if (isWayland || !isAppFrame(event, true) || event.sender !== overlayWindow?.webContents || ![deltaX, deltaY].every(Number.isFinite)) return;
  const bounds = overlayWindow.getBounds();
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const next = fitInWorkArea({ ...bounds, x: bounds.x + deltaX, y: bounds.y + deltaY }, workArea);
  overlayWindow.setPosition(next.x, next.y);
});

ipcMain.handle('sc:resize-overlay', (event, payload) => {
  if (!isAppFrame(event, true) || event.sender !== overlayWindow?.webContents) return;
  const card = readCardSize(payload);
  if (!card) return;
  overlayCard = card;
  const bounds = overlayWindow.getBounds();
  const { workArea } = screen.getDisplayMatching(isWayland && mainWindow ? mainWindow.getBounds() : bounds);
  const size = getWindowSize(card, overlayPadding);
  const width = Math.min(size.width, workArea.width);
  const height = Math.min(size.height, workArea.height);
  const widthChange = width - bounds.width;
  const x = bounds.x - widthChange * (payload.anchor === 'left' ? 0 : payload.anchor === 'right' ? 1 : 0.5);
  const next = fitInWorkArea({ x, y: bounds.y, width, height }, workArea);
  if (next.width === bounds.width && next.height === bounds.height && (isWayland || (next.x === bounds.x && next.y === bounds.y))) {
    updateOverlayInput();
    return;
  }
  const toggleResizable = process.platform === 'linux';
  if (toggleResizable) overlayWindow.setResizable(true);
  try {
    if (isWayland) overlayWindow.setSize(next.width, next.height);
    else overlayWindow.setBounds(next);
  } finally {
    if (toggleResizable) overlayWindow.setResizable(false);
  }
  updateOverlayInput();
});

ipcMain.handle('sc:restore-main-window', (event) => {
  if (!isAppFrame(event, true)) return;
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

handleApp('sc:toggle-overlay', (event, explicitShow) => {
  const win = createOverlayWindow();
  const shouldShow = explicitShow !== undefined ? explicitShow : !win.isVisible();
  if (shouldShow) {
    showOverlay(win);
    return true;
  } else {
    win.hide();
    return false;
  }
});

function isPinterestUrl(value, mediaOnly = false) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      (/(^|\.)pinimg\.com$/.test(url.hostname) || (!mediaOnly && /(^|\.)(pinterest\.com|pin\.it)$/.test(url.hostname)));
  } catch { return false; }
}

async function fetchPinterestPage(start, options) {
  const signal = AbortSignal.timeout(8000);
  let target = start;
  for (let hops = 0; hops < 6; hops++) {
    if (!isPinterestUrl(target)) throw new Error('Pinterest redirected to an unsupported host');
    const response = await fetchWithManualRedirect(target, { ...options, signal });
    if (response.status < 300 || response.status >= 400) return response;
    await response.body?.cancel();
    const next = response.headers.get('Location');
    if (!next) throw new Error('Pinterest redirect had no target');
    target = new URL(next, target).href;
  }
  throw new Error('Too many Pinterest redirects');
}

async function resolvePinimgOriginal(rawUrl) {
  if (!rawUrl || !rawUrl.includes('pinimg.com')) return rawUrl;
  const origCandidate = rawUrl.replace(/\/(?:236x|474x|564x|736x|1200x)\//, '/originals/');
  if (origCandidate === rawUrl) return rawUrl;

  const probe = async (u) => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2000);
      const res = await net.fetch(u, { method: 'HEAD', signal: ctrl.signal, redirect: 'error', credentials: 'omit' });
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

handleApp('sc:search-pinterest', async (event, query, animated) => {
  const browserUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
  const fetchWithShortRetry = async (url, init, attempts = 2) => {
    let lastErr;
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await net.fetch(url, { ...init, signal: AbortSignal.timeout(9000) });
        if (res.ok || i + 1 >= attempts) return res;
      } catch (err) {
        lastErr = err;
        if (i + 1 >= attempts) throw err;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw lastErr || new Error('Wallpaper search request failed');
  };

  const probeMediaUrl = async (targetUrl) => {
    try {
      const headRes = await net.fetch(targetUrl, {
        method: 'HEAD',
        signal: AbortSignal.timeout(3500),
        redirect: 'follow',
        credentials: 'omit',
        headers: { 'User-Agent': browserUa },
      });
      if (headRes.ok) return true;
      if (headRes.status === 405 || headRes.status === 403) {
        const getRes = await net.fetch(targetUrl, {
          method: 'GET',
          signal: AbortSignal.timeout(3500),
          redirect: 'follow',
          credentials: 'omit',
          headers: { 'User-Agent': browserUa, Range: 'bytes=0-0' },
        });
        await getRes.body?.cancel().catch(() => {});
        return getRes.ok || getRes.status === 206;
      }
      return false;
    } catch {
      return false;
    }
  };

  const searchBing = async (cleanQuery, animQuery, isAnim) => {
    const queries = isAnim
      ? [
          { q: `${animQuery} animated wallpaper gif`, qft: '+filterui:photo-animatedgif+filterui:aspect-wide' },
          { q: `${animQuery} animated gif`, qft: '+filterui:photo-animatedgif' },
        ]
      : [
          { q: `${cleanQuery} desktop wallpaper 4k`, qft: '+filterui:imagesize-wallpaper+filterui:aspect-wide' },
          { q: `site:pinterest.com ${cleanQuery} wallpaper`, qft: '+filterui:imagesize-wallpaper+filterui:aspect-wide' },
          { q: `${cleanQuery} wallpaper 4k`, qft: '+filterui:imagesize-wallpaper' },
        ];

    const seen = new Set();
    const candidates = [];
    for (const entry of queries) {
      if (candidates.length >= 24) break;
      try {
        const url = `https://www.bing.com/images/async?q=${encodeURIComponent(entry.q)}&qft=${encodeURIComponent(entry.qft)}&first=1&count=30`;
        const res = await fetchWithShortRetry(url, {
          headers: { 'User-Agent': browserUa, 'Accept-Language': 'en-US,en;q=0.9' },
        });
        if (!res.ok) continue;
        const html = (await readLimitedBody(res, 2_500_000)).toString('utf8');
        for (const match of html.matchAll(/m="([^"]+)"/g)) {
          let meta;
          try { meta = JSON.parse(match[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&')); } catch { continue; }
          const murl = typeof meta?.murl === 'string' ? meta.murl : '';
          if (!/^https:\/\//i.test(murl) || seen.has(murl)) continue;
          if (murl.includes('d53b014d86a6b6761bf649a0ed813c2b') || murl.includes('gstatic.com')) continue;
          if (isAnim && !/\.gif(?:$|\?)|tenor\.com|giphy\.com|alphacoders|gifdb/i.test(murl)) continue;
          seen.add(murl);
          candidates.push({
            image: murl,
            thumbnail: typeof meta?.turl === 'string' && meta.turl.startsWith('https://') ? meta.turl : murl,
            title: String(meta?.t || meta?.desc || 'Wallpaper'),
            source: typeof meta?.purl === 'string' ? meta.purl : '',
          });
          if (candidates.length >= 24) break;
        }
      } catch {}
    }
    return candidates;
  };

  try {
    const cleanQuery = (query || 'dark aesthetic').trim();
    const animQuery = cleanQuery.replace(/\b4k\b/gi, '').replace(/\s+/g, ' ').trim() || 'dark aesthetic';

    let candidates = await searchBing(cleanQuery, animQuery, Boolean(animated));

    if (candidates.length === 0) {
      const fullQuery = animated
        ? `site:pinterest.com ${animQuery} gif loop`
        : `site:pinterest.com ${cleanQuery} wallpaper 4k`;
      try {
        const tokenRes = await fetchWithShortRetry(`https://duckduckgo.com/?q=${encodeURIComponent(fullQuery)}&iax=images&ia=images`, {
          headers: {
            'User-Agent': browserUa,
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
          },
        });
        const html = tokenRes.ok ? (await readLimitedBody(tokenRes, 2_000_000)).toString('utf8') : '';
        const match = html.match(/vqd=["']?([0-9-]+)["']?/i) || html.match(/vqd=([0-9-]+)/i);
        if (match) {
          const filterParam = animated ? '&f=type:gif' : '';
          const apiReq = `https://duckduckgo.com/i.js?l=us-en&o=json&q=${encodeURIComponent(fullQuery)}&vqd=${match[1]}${filterParam}`;
          const res = await fetchWithShortRetry(apiReq, {
            headers: { 'User-Agent': browserUa, 'Referer': 'https://duckduckgo.com/' },
          });
          if (res.ok && res.status === 200) {
            const data = JSON.parse((await readLimitedBody(res, 2_000_000)).toString('utf8'));
            if (!data?.challenge && Array.isArray(data?.results)) {
              const minWidth = animated ? 320 : 1200;
              const minHeight = animated ? 180 : 720;
              candidates = data.results
                .filter((item) => {
                  if (!isPinterestUrl(item?.image, true)) return false;
                  if (item.image.includes('d53b014d86a6b6761bf649a0ed813c2b')) return false;
                  if (item.image.includes('bing.net') || item.image.includes('gstatic.com')) return false;
                  if (item.width && item.width < minWidth) return false;
                  if (item.height && item.height < minHeight) return false;
                  return true;
                })
                .slice(0, 24)
                .map((item) => ({
                  image: item.image,
                  thumbnail: item.thumbnail || item.image,
                  title: item.title || 'Wallpaper',
                  width: item.width,
                  height: item.height,
                  source: item.url,
                }));
            }
          }
        }
      } catch {}
    }

    const resolved = [];
    for (let start = 0; start < candidates.length; start += 6) {
      const batch = candidates.slice(start, start + 6);
      const batchResults = await Promise.all(
        batch.map(async (item, offset) => {
          const index = start + offset;
          const fullUrl = item.image.includes('pinimg.com')
            ? await resolvePinimgOriginal(item.image)
            : item.image;
          // Reject low-res Pinterest thumbnails when original probe fell back to /236x/ or /474x/.
          if (/pinimg\.com\/(?:236x|474x)\//i.test(fullUrl)) return null;
          if (!(await probeMediaUrl(fullUrl))) return null;

          const isVideo = /\.(mp4|webm)$/i.test(fullUrl);
          const isGif = /\.(gif)$/i.test(fullUrl) || !!animated;

          let thumbUrl = item.thumbnail || fullUrl;
          if (isGif || isVideo) {
            thumbUrl = fullUrl.includes('pinimg.com') ? fullUrl : (item.thumbnail || fullUrl);
          } else if (thumbUrl.includes('pinimg.com/originals/')) {
            thumbUrl = thumbUrl.replace('/originals/', '/736x/');
          }
          const cleanTitle = (item.title || 'Wallpaper')
            .replace(/\|.*|Etsy.*|-.*|Pinterest|GIFs?|Photo by .* on .*|Pin by .* on .*/gi, '')
            .trim() || 'Wallpaper';

          return {
            id: `pin-${Date.now()}-${index}`,
            title: cleanTitle,
            url: fullUrl,
            thumbnail: thumbUrl,
            width: item.width,
            height: item.height,
            source: item.source,
            type: isVideo ? 'video' : 'image',
            isAnimated: isVideo || isGif,
          };
        })
      );
      resolved.push(...batchResults);
    }
    return resolved.filter(Boolean);
  } catch (err) {
    console.error('Electron Pinterest search error:', err);
    return [];
  }
});

handleApp('sc:resolve-pinterest-url', async (event, pinUrl) => {
  try {
    const trimmed = (pinUrl || '').trim();
    if (!isPinterestUrl(trimmed)) return { success: false, error: 'Invalid Pinterest URL' };

    if (/\.(jpg|jpeg|png|webp|gif|mp4|webm)$/i.test(new URL(trimmed).pathname) && isPinterestUrl(trimmed, true)) {
      const origUrl = await resolvePinimgOriginal(trimmed);
      const isVideo = /\.(mp4|webm)(\?.*)?$/i.test(origUrl);
      return { success: true, url: origUrl, type: isVideo ? 'video' : 'image' };
    }

    const res = await fetchPinterestPage(trimmed, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    if (!res.ok) throw new Error(`Pinterest: HTTP ${res.status}`);
    const rawHtml = (await readLimitedBody(res, 4_000_000)).toString('utf8');
    const html = rawHtml.replace(/\\\//g, '/').replace(/\\u002F/gi, '/');

    const mp4Matches = [...html.matchAll(/https:\/\/(?:v1\.pinimg\.com|v\.pinimg\.com)[^"'<>\s]+\.mp4/g)].map((m) => m[0]);
    if (mp4Matches.length > 0) {
      const bestVideo = mp4Matches.find((v) => v.includes('720p') || v.includes('1080p')) || mp4Matches[0];
      return { success: true, url: bestVideo, type: 'video' };
    }

    const ogVideo = html.match(/<meta property="og:video" content="([^"]+)"/);
    if (ogVideo && isPinterestUrl(ogVideo[1], true)) {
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
    if (ogImg && isPinterestUrl(ogImg[1], true) && !ogImg[1].includes('d53b014d86a6b6761bf649a0ed813c2b')) {
      const upgraded = ogImg[1].replace(/\/(?:736x|1200x|564x|474x)\//, '/originals/');
      return { success: true, url: upgraded, type: 'image' };
    }

    return { success: false, error: 'Не удалось извлечь оригинальный медиафайл из ссылки Pinterest' };
  } catch (err) {
    return { success: false, error: err.message || 'Resolve failed' };
  }
});

handleApp('sc:window-minimize', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
});

handleApp('sc:window-maximize', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  }
});

handleApp('sc:window-close', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
});

handleApp('sc:get-download-folder', () => preferredDownloadFolder() || getDownloadsPath());

handleApp('sc:select-download-folder', async (_event, saveAsDefault) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Destination Folder for Downloads',
    defaultPath: preferredDownloadFolder() || getDownloadsPath(),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
    return null;
  }
  const selected = await fs.promises.realpath(result.filePaths[0]);
  if (saveAsDefault === true) saveDownloadFolder(selected);
  else authorizedDownloadFolders.add(selected);
  return selected;
});

function backgroundGrants() {
  const file = path.join(app.getPath('userData'), 'background-files.json');
  try { return { file, entries: JSON.parse(fs.readFileSync(file, 'utf8')) }; }
  catch { return { file, entries: {} }; }
}

const backgroundExtension = /\.(gif|mp4|webm|m4v|mov|mkv|png|jpe?g|webp)$/i;

handleApp('sc:select-background-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose Background (GIF, Video, Image)',
    properties: ['openFile'],
    filters: [
      {
        name: 'Media Files (*.gif, *.mp4, *.webm, *.m4v, *.mov, *.png, *.jpg, *.jpeg, *.webp)',
        extensions: ['gif', 'mp4', 'webm', 'm4v', 'mov', 'png', 'jpg', 'jpeg', 'webp'],
      },
    ],
  });
  if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
    return null;
  }
  const filePath = await fs.promises.realpath(result.filePaths[0]);
  if (!backgroundExtension.test(filePath)) return null;
  const { file, entries } = backgroundGrants();
  const id = randomUUID();
  entries[id] = filePath;
  if (Object.keys(entries).length > 64) delete entries[Object.keys(entries)[0]];
  fs.writeFileSync(file, JSON.stringify(entries), { mode: 0o600 });
  return {
    url: `local-media://asset/${id}`,
    type: /\.(mp4|webm|m4v|mov|mkv)$/i.test(filePath) ? 'video' : 'image',
    fileName: path.basename(filePath),
  };
});

handleApp('sc:get-client-id', async (event, forceRefresh) => {
  return fetchSoundCloudClientId(Boolean(forceRefresh));
});

const LOGIN_PARTITION = 'persist:soundcloud-login';

handleApp('sc:sync-session', async () => {
  try {
    const targetSession = session.fromPartition(LOGIN_PARTITION);
    if (!targetSession) return { success: false, error: 'Session unavailable' };

    const cookies = await targetSession.cookies.get({ url: 'https://soundcloud.com' });
    const oauthCookie = cookies.find((c) => c.name === 'oauth_token');
    if (oauthCookie?.value && (!oauthCookie.expirationDate || oauthCookie.expirationDate > Date.now() / 1000)) {
      return { success: true, token: oauthCookie.value, clientId: await fetchSoundCloudClientId() };
    }

    if (cookies.length > 0) {
      return await refreshSoundCloudSession();
    }

    return { success: false, error: 'No active SoundCloud session cookie found' };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

let loginTokenCaptureCallback = null;
let loginWebContentsId = null;
let silentRefreshTokenCallback = null;
let silentRefreshWebContentsId = null;
let sessionRefreshTask = null;

async function refreshSoundCloudSession(staleToken = '') {
  if (sessionRefreshTask) return sessionRefreshTask;
  sessionRefreshTask = (async () => {
    try {
      const loginSession = session.fromPartition(LOGIN_PARTITION);
      if (!loginSession) return { success: false, error: 'Session unavailable' };

      const cookies = await loginSession.cookies.get({ url: 'https://soundcloud.com' });
      const nowSec = Date.now() / 1000;
      const oauthCookie = cookies.find((c) => c.name === 'oauth_token');
      if (oauthCookie?.value && (!oauthCookie.expirationDate || oauthCookie.expirationDate > nowSec) && oauthCookie.value !== staleToken) {
        return { success: true, token: oauthCookie.value, clientId: await fetchSoundCloudClientId() };
      }

      if (cookies.length === 0) {
        return { success: false, error: 'No SoundCloud session cookies found' };
      }

      await applyNetworkRoute().catch(() => {});
      await loginSession.setProxy(getSessionProxyConfigForCurrentState());
      await loginSession.closeAllConnections();
      installSessionHeaderHooks(loginSession);

      return await new Promise((resolve) => {
        let settled = false;
        let timeoutId;
        let finishTimer;
        let hiddenWin = null;

        const finish = (result) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutId);
          clearTimeout(finishTimer);
          silentRefreshWebContentsId = null;
          silentRefreshTokenCallback = null;
          loginSession.cookies.removeListener('changed', cookieListener);
          try {
            if (hiddenWin && !hiddenWin.isDestroyed()) hiddenWin.destroy();
          } catch {}
          resolve(result);
        };

        const cookieListener = (_event, cookie, _cause, removed) => {
          if (settled || removed || cookie.name !== 'oauth_token' || !cookie.value) return;
          if (!/(^|\.)soundcloud\.com$/i.test(cookie.domain || '')) return;
          if (cookie.expirationDate && cookie.expirationDate <= Date.now() / 1000) return;
          if (staleToken && cookie.value === staleToken) return;
          void fetchSoundCloudClientId().then((clientId) => {
            finish({ success: true, token: cookie.value, clientId });
          }).catch(() => {
            finish({ success: true, token: cookie.value, clientId: cachedClientId || fallbackClientId });
          });
        };

        hiddenWin = new BrowserWindow({
          width: 480,
          height: 640,
          show: false,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            session: loginSession,
          },
        });
        hiddenWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        hiddenWin.webContents.setAudioMuted(true);

        silentRefreshWebContentsId = hiddenWin.webContents.id;
        silentRefreshTokenCallback = (authHeader, reqUrl) => {
          if (settled || !authHeader?.startsWith('OAuth ')) return;
          const token = authHeader.slice(6).trim();
          if (!token || (staleToken && token === staleToken)) return;
          let clientId = cachedClientId || fallbackClientId;
          try {
            clientId = new URL(reqUrl).searchParams.get('client_id') || clientId;
          } catch {}
          finish({ success: true, token, clientId });
        };

        loginSession.cookies.on('changed', cookieListener);

        timeoutId = setTimeout(() => {
          finish({ success: false, error: 'Silent session refresh timed out' });
        }, 12000);

        hiddenWin.webContents.once('did-finish-load', () => {
          finishTimer = setTimeout(async () => {
            if (settled) return;
            try {
              const latest = await loginSession.cookies.get({ domain: '.soundcloud.com' });
              const freshCookie = latest.find((c) => c.name === 'oauth_token');
              if (freshCookie?.value && (!freshCookie.expirationDate || freshCookie.expirationDate > Date.now() / 1000) && (!staleToken || freshCookie.value !== staleToken)) {
                finish({ success: true, token: freshCookie.value, clientId: await fetchSoundCloudClientId() });
                return;
              }
            } catch {}
            finish({ success: false, error: 'SoundCloud session expired' });
          }, 2500);
        });

        hiddenWin.webContents.once('did-fail-load', (_event, errorCode, _desc, _url, isMainFrame) => {
          if (isMainFrame && errorCode !== -3) {
            finish({ success: false, error: 'Failed to reach SoundCloud for session refresh' });
          }
        });

        hiddenWin.loadURL('https://soundcloud.com/you/library').catch(() => {
          finish({ success: false, error: 'Could not load SoundCloud' });
        });
      });
    } catch (err) {
      return { success: false, error: err?.message || 'Session refresh failed' };
    }
  })().finally(() => {
    sessionRefreshTask = null;
  });
  return sessionRefreshTask;
}

handleApp('sc:refresh-session', async (_event, staleToken) => {
  return refreshSoundCloudSession(typeof staleToken === 'string' ? staleToken : '');
});

function installSessionHeaderHooks(targetSession) {
  if (!targetSession || hookedSessions.has(targetSession)) return;
  hookedSessions.add(targetSession);
  const filter = { urls: ['*://*.soundcloud.com/*', '*://*.sndcdn.com/*', '*://*.soundcloud.cloud/*'] };
  targetSession.webRequest.onHeadersReceived({ urls: ['https://*.sndcdn.com/*', 'https://*.soundcloud.cloud/*'] }, (details, callback) => {
    if (details.webContentsId !== mainWindow?.webContents.id || details.resourceType !== 'xhr') {
      callback({ responseHeaders: details.responseHeaders });
      return;
    }
    const headers = { ...details.responseHeaders };
    if (!Object.keys(headers).some((name) => name.toLowerCase() === 'access-control-allow-origin')) {
      headers['Access-Control-Allow-Origin'] = ['*'];
    }
    callback({ responseHeaders: headers });
  });

  targetSession.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
    const reqHeaders = { ...details.requestHeaders };

    if (new URL(details.url).hostname === 'api-v2.soundcloud.com') {
      const authHeader = reqHeaders['Authorization'] || reqHeaders['authorization'];
      if (authHeader && authHeader.startsWith('OAuth ')) {
        if (details.webContentsId === loginWebContentsId && loginTokenCaptureCallback) {
          try {
            loginTokenCaptureCallback(authHeader, details.url);
          } catch {}
        } else if (details.webContentsId === silentRefreshWebContentsId && silentRefreshTokenCallback) {
          try {
            silentRefreshTokenCallback(authHeader, details.url);
          } catch {}
        }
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

handleApp('sc:load-auth-session', () => loadSavedAuthSession());
handleApp('sc:save-auth-session', (event, data) => {
  return { success: saveAuthSessionFile(data) };
});
handleApp('sc:clear-auth-session', async (_event, options) => {
  clearAuthSessionFile();
  if (options?.clearCookies !== false) {
    await Promise.all([session.defaultSession, session.fromPartition(LOGIN_PARTITION), session.fromPartition('soundcloud-login')].map(async (target) => {
      const cookies = await target.cookies.get({ domain: 'soundcloud.com' });
      await Promise.all(cookies.map((cookie) => {
        const host = (cookie.domain || 'soundcloud.com').replace(/^\./, '');
        return target.cookies.remove(`https://${host}${cookie.path || '/'}`, cookie.name);
      }));
    }));
  }
  return { success: true };
});

handleApp('sc:open-external', (event, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    shell.openExternal(url);
    return true;
  }
  return false;
});

function pruneStaleApiRequests(now = Date.now()) {
  for (const [id, entry] of activeApiRequests.entries()) {
    if (entry.controller.signal.aborted || now - entry.createdAt > entry.timeoutMs + 3000) {
      try { entry.controller.abort(new Error('Stale request cleanup')); } catch {}
      activeApiRequests.delete(id);
    }
  }
}

function raceWithAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('Request aborted'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error('Request aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(
      (val) => { signal.removeEventListener('abort', onAbort); resolve(val); },
      (err) => { signal.removeEventListener('abort', onAbort); reject(err); }
    );
  });
}

handleApp('sc:api-abort', (_event, requestId) => {
  if (typeof requestId === 'string') {
    const entry = activeApiRequests.get(requestId);
    if (entry) {
      activeApiRequests.delete(requestId);
      entry.controller.abort(new Error('Request aborted'));
    }
  }
});

handleApp('sc:api-fetch', async (event, options) => {
  const { url, method = 'GET', headers = {}, body, requestId } = options || {};
  let entry;
  let timeoutId;
  try {
    const target = new URL(url);
    const waveform = /^waveform\.sndcdn\.com$/.test(target.hostname) && /^\/[a-zA-Z0-9._/-]+$/.test(target.pathname);
    const lyrics = (target.hostname === 'lrclib.net' && ['/api/get', '/api/search'].includes(target.pathname)) ||
      (target.hostname === 'api.lyrics.ovh' && target.pathname.startsWith('/v1/'));
    const soundcloud = isSoundCloudApi(target);
    if (target.protocol !== 'https:' || target.port || target.username || target.password ||
        (!soundcloud && !((waveform || lyrics) && method === 'GET'))) throw new Error('Unsupported API URL');
    if (!['GET', 'HEAD', 'PUT', 'DELETE', 'POST'].includes(method)) throw new Error('Unsupported API method');
    if (body !== undefined && (typeof body !== 'string' || Buffer.byteLength(body) > 256_000 || ['GET', 'HEAD'].includes(method))) {
      throw new Error('Invalid API request body');
    }
    pruneStaleApiRequests();
    if (activeApiRequests.size >= 64) throw new Error('Too many simultaneous network requests');
    const timeoutMs = Number.isFinite(options.timeoutMs) ? Math.max(1000, Math.min(20000, options.timeoutMs)) : 12000;
    const controller = new AbortController();
    entry = { controller, createdAt: Date.now(), timeoutMs };
    if (typeof requestId === 'string') activeApiRequests.set(requestId, entry);
    timeoutId = setTimeout(() => {
      try { controller.abort(new Error('Request timeout')); } catch {}
    }, timeoutMs);
    const outbound = new Headers(soundcloud ? DEFAULT_HEADERS : {});
    let hasAuth = false;
    for (const [key, value] of Object.entries(headers)) {
      const lower = key.toLowerCase();
      if (['accept', 'content-type'].includes(lower) || (soundcloud && lower === 'authorization')) {
        outbound.set(key, value);
        if (lower === 'authorization' && value) hasAuth = true;
      }
    }
    const useLoginSession = soundcloud && hasAuth;
    const fetcher = useLoginSession ? session.fromPartition(LOGIN_PARTITION) : null;
    if (fetcher) installSessionHeaderHooks(fetcher);
    const res = await raceWithAbort(
      (fetcher ? fetcher.fetch.bind(fetcher) : net.fetch)(target.href, {
        method,
        headers: outbound,
        body,
        credentials: useLoginSession ? 'include' : 'omit',
        redirect: 'error',
        signal: controller.signal,
      }),
      controller.signal
    );
    const data = await readLimitedBody(res, 8 * 1024 * 1024, controller.signal);
    return { ok: res.ok, status: res.status, statusText: res.statusText,
      retryAfter: res.headers.get('Retry-After'), body: data.toString('utf8') };
  } catch (error) {
    const msg = error?.message || '';
    if (/ERR_CONNECTION_|ERR_SOCKET_|ERR_PROXY_|ERR_NETWORK_CHANGED|ERR_TIMED_OUT|ERR_NAME_NOT_RESOLVED/i.test(msg)) {
      proxyProbeCache.clear();
      void session.defaultSession.closeAllConnections().catch(() => {});
    }
    return { ok: false, status: 0, statusText: 'Network error', body: '', error: msg };
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    if (entry && activeApiRequests.get(requestId) === entry) activeApiRequests.delete(requestId);
  }
});

async function readLimitedBody(response, limit, signal) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    while (true) {
      const { value, done } = await raceWithAbort(reader.read(), signal);
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new Error('Response exceeds size limit');
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, length);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try { reader.releaseLock(); } catch {}
  }
}

handleApp('sc:set-proxy', async (event, proxyRule) => {
  const rule = proxyRule && parseProxyHostPort(proxyRule)?.rule;
  if (proxyRule && !rule) return { success: false, error: 'Invalid proxy address', status: activeNetworkStatus };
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

handleApp('sc:test-proxy', async (event, rule) => {
  return testProxyRule(rule);
});

handleApp('sc:detect-local-proxy', () => detectLocalProxy());

handleApp('sc:get-network-status', () => ({
  ...activeNetworkStatus,
  builtin: builtinBypass.getStatus(),
}));

handleApp('sc:refresh-network-route', async () => {
  return applyNetworkRoute();
});

handleApp('sc:set-network-mode', async (event, { mode, manualProxy }) => {
  const settings = loadNetworkSettings();
  const nextMode = ['auto', 'builtin', 'manual', 'direct'].includes(mode) ? mode : 'auto';
  settings.mode = nextMode;
  settings.builtinProxyEnabled = nextMode === 'builtin';
  if (nextMode === 'manual') {
    const parsed = parseProxyHostPort(manualProxy ?? settings.manualProxy);
    if (!parsed) return { success: false, error: 'Invalid proxy address', status: activeNetworkStatus };
    settings.manualProxy = parsed.rule;
    saveProxySettings(parsed.rule);
  }
  saveNetworkSettings(settings);
  const status = await applyNetworkRoute();
  return { success: true, status };
});

let openingLogin = false;
handleApp('sc:open-login', async () => {
  if (openingLogin || loginWebContentsId !== null) return { success: false, error: 'SoundCloud login is already open' };
  openingLogin = true;
  try {
    await applyNetworkRoute();
    const loginSession = session.fromPartition(LOGIN_PARTITION);
    await loginSession.setProxy(getSessionProxyConfigForCurrentState());
    await loginSession.closeAllConnections();
    installSessionHeaderHooks(loginSession);

    return await new Promise((resolve) => {
      const loginWin = new BrowserWindow({
        width: 520,
        height: 720,
        parent: mainWindow,
        modal: true,
        title: 'Sign in to SoundCloud',
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          session: loginSession,
        },
      });

      const loginCookies = loginWin.webContents.session.cookies;
      loginWebContentsId = loginWin.webContents.id;
      let resolved = false;
      let cookieTimer;

      loginTokenCaptureCallback = (authHeader, reqUrl) => {
        if (authHeader && authHeader.startsWith('OAuth ') && !resolved) {
          resolved = true;
          loginTokenCaptureCallback = null;
          const token = authHeader.replace('OAuth ', '').trim();
          let clientId = cachedClientId || fallbackClientId;
          try {
            const urlObj = new URL(reqUrl);
            clientId = urlObj.searchParams.get('client_id') || clientId;
          } catch {}

          setTimeout(() => {
            if (!loginWin.isDestroyed()) {
              loginWin.close();
            }
          }, 800);

          resolve({ success: true, token, clientId });
        }
      };

      const cookieHandler = (event, cookie, cause, removed) => {
        if (!removed && !resolved && cookie.name === 'oauth_token' && cookie.value && /(^|\.)soundcloud\.com$/i.test(cookie.domain || '')) {
          clearTimeout(cookieTimer);
          cookieTimer = setTimeout(async () => {
            const clientId = await fetchSoundCloudClientId();
            if (resolved || loginWin.isDestroyed()) return;
            resolved = true;
            resolve({ success: true, token: cookie.value, clientId });
            loginWin.close();
          }, 800);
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
        clearTimeout(cookieTimer);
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
  } finally {
    openingLogin = false;
  }
});

const authorizedDownloadFolders = new Set();

handleApp('sc:download-track', async (_event, trackData) => {
  try {
    const { title, artist, streamUrl, protocol, mimeType, destinationFolder } = trackData || {};
    if (destinationFolder && !authorizedDownloadFolders.has(destinationFolder)) {
      throw new Error('Choose the download folder first');
    }
    const clean = (value, fallback) => String(value || fallback).replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim().slice(0, 64);
    const filename = `${clean(artist, 'Artist')} - ${clean(title, 'Track')}`;
    return await writeDownload({
      fetch: fetchWithManualRedirect,
      readLimitedBody,
      url: streamUrl,
      hls: protocol === 'hls',
      mimeType,
      chooseDestination: async (extension) => {
        const name = `${filename}.${extension}`;
        if (destinationFolder) return { file: path.join(destinationFolder, name), overwrite: false };
        const selection = await dialog.showSaveDialog(mainWindow, {
          title: 'Save Audio Track',
          defaultPath: path.join(preferredDownloadFolder() || getDownloadsPath(), name),
          filters: [{ name: 'Audio', extensions: [extension] }],
        });
        if (selection.canceled || !selection.filePath) return null;
        const chosen = selection.filePath;
        // A different extension indicates a different file than the one selected in the dialog.
        if (path.extname(chosen).toLowerCase() !== `.${extension}`) {
          return { file: `${chosen}.${extension}`, overwrite: false };
        }
        return { file: chosen, overwrite: true };
      },
    });
  } catch (error) {
    return { success: false, error: error.message, status: error.status };
  }
});

handleApp('sc:open-downloads-folder', async () => {
  const error = await shell.openPath(preferredDownloadFolder() || getDownloadsPath());
  return { success: !error, error: error || undefined };
});

handleApp('sc:get-network-settings', () => loadNetworkSettings());
handleApp('sc:set-doh', async (event, enabled) => {
  const settings = loadNetworkSettings();
  settings.dohEnabled = !!enabled;
  saveNetworkSettings(settings);
  const status = await applyNetworkRoute();
  return { success: true, requiresRestart: false, status };
});

handleApp('sc:builtin-proxy-start', async (event, port) => {
  const settings = loadNetworkSettings();
  settings.mode = 'builtin';
  settings.builtinProxyEnabled = true;
  if (Number.isInteger(port) && port > 0 && port <= 65535) settings.builtinProxyPort = port;
  saveNetworkSettings(settings);
  const status = await applyNetworkRoute();
  const bStatus = builtinBypass.getStatus();
  return { success: bStatus.running, port: bStatus.port, proxy: bStatus.proxy, status };
});

handleApp('sc:builtin-proxy-stop', async () => {
  const settings = loadNetworkSettings();
  settings.mode = 'auto';
  settings.builtinProxyEnabled = false;
  saveNetworkSettings(settings);
  const status = await applyNetworkRoute();
  return { success: true, status };
});

handleApp('sc:builtin-proxy-status', () => builtinBypass.getStatus());
handleApp('sc:relaunch-app', () => {
  app.relaunch();
  app.quit();
  return { success: true };
});

app.whenReady().then(async () => {
  try {

    try {
      protocol.handle('local-media', async (request) => {
        const url = new URL(request.url);
        const id = url.pathname.slice(1);
        if (url.host !== 'asset' || !/^[a-f0-9-]{36}$/.test(id)) return new Response(null, { status: 404 });
        const approved = backgroundGrants().entries[id];
        if (typeof approved !== 'string' || !backgroundExtension.test(approved)) return new Response(null, { status: 404 });
        try {
          if (await fs.promises.realpath(approved) !== approved) return new Response(null, { status: 404 });
          const stat = await fs.promises.stat(approved);
          const totalSize = stat.size;
          const ext = path.extname(approved).toLowerCase();
          const mimeMap = {
            '.mp4': 'video/mp4',
            '.m4v': 'video/mp4',
            '.webm': 'video/webm',
            '.mov': 'video/quicktime',
            '.mkv': 'video/x-matroska',
            '.gif': 'image/gif',
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.webp': 'image/webp',
          };
          const contentType = mimeMap[ext] || 'application/octet-stream';
          const rangeHeader = request.headers.get('Range');
          if (rangeHeader) {
            const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
            if (!match) {
              return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${totalSize}` } });
            }
            const start = match[1] ? Number(match[1]) : Math.max(0, totalSize - Number(match[2] || 0));
            const end = match[2] && match[1] ? Math.min(totalSize - 1, Number(match[2])) : totalSize - 1;
            if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= totalSize || end < start) {
              return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${totalSize}` } });
            }
            const chunkSize = end - start + 1;
            const stream = Readable.toWeb(fs.createReadStream(approved, { start, end }));
            return new Response(stream, {
              status: 206,
              headers: {
                'Content-Type': contentType,
                'Content-Length': String(chunkSize),
                'Content-Range': `bytes ${start}-${end}/${totalSize}`,
                'Accept-Ranges': 'bytes',
              },
            });
          }
          const stream = Readable.toWeb(fs.createReadStream(approved));
          return new Response(stream, {
            status: 200,
            headers: {
              'Content-Type': contentType,
              'Content-Length': String(totalSize),
              'Accept-Ranges': 'bytes',
            },
          });
        } catch {
          return new Response(null, { status: 404 });
        }
      });
    } catch (e) {
      console.error('Failed to register local-media handler:', e);
    }

    installSessionHeaderHooks(session.defaultSession);

    await applyNetworkRoute().catch((error) => console.warn('[Network] Could not configure route:', error.message));

    setupUpdates({
      isMainWindow: (event) => isAppFrame(event),
      notify: (status) => safeSend(mainWindow, 'sc:update-status-changed', status),
      getProxyConfig: getSessionProxyConfigForCurrentState,
    });
    createWindow();

    try {
      const savedIdPath = path.join(app.getPath('userData'), 'client-id.json');
      if (fs.existsSync(savedIdPath)) {
        const idData = JSON.parse(fs.readFileSync(savedIdPath, 'utf-8'));
        if (idData && idData.clientId) {
          cachedClientId = /^[a-zA-Z0-9]{32}$/.test(idData.clientId) ? idData.clientId : '';
          clientIdFetchedAt = Number(idData.ts) || 0;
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

    const handleSystemWake = () => {
      proxyProbeCache.clear();
      proxyProbeFailures.clear();
      builtinBypass.dnsCache.clear();
      lastClientIdAttempt = 0;
      lastForcedClientIdAttempt = 0;
      void session.defaultSession.closeAllConnections().catch(() => {});
      void session.defaultSession.clearHostResolverCache().catch(() => {});
      void applyNetworkRoute().catch(() => {});
      if (Date.now() - clientIdFetchedAt > 30 * 60_000) {
        void fetchSoundCloudClientId(true).catch(() => {});
      }
      safeSend(mainWindow, 'sc:app-resumed');
    };

    powerMonitor.on('resume', handleSystemWake);
    powerMonitor.on('unlock-screen', handleSystemWake);
  } catch (err) {
    console.error('[Main] Startup error in whenReady:', err);
  }
});

app.on('window-all-closed', () => {
  if (!isMac) {
    app.quit();
  }
});

app.on('activate', () => {
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  else if (mainWindow.isMinimized()) mainWindow.restore();
  else mainWindow.show();
});
