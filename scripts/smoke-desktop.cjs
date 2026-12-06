const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { version } = require('../package.json');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function eventually(check, description) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const result = await check();
    if (result) return result;
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

function cdpSession(address, protocolErrors) {
  const socket = new WebSocket(address);
  const pending = new Map();
  let nextId = 0;
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    const request = pending.get(message.id);
    if (request) {
      pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    } else if (message.method === 'Runtime.exceptionThrown') {
      protocolErrors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    }
  });
  socket.addEventListener('close', () => {
    for (const { reject } of pending.values()) reject(new Error('Renderer disconnected'));
    pending.clear();
  });
  return {
    socket,
    ready: new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    }),
    send(method, params) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
  };
}

async function executableFor(local, release, portable) {
  if (process.platform === 'win32') {
    if (portable) return path.join(release, `SoundCloud-Desktop-Portable-${version}-${process.arch}.exe`);
    const installer = path.join(release, `SoundCloud-Desktop-Setup-${version}.exe`);
    const destination = path.join(local, 'installed');
    execFileSync(installer, ['/S', `/D=${destination}`], { timeout: 120_000, stdio: 'inherit' });
    return path.join(destination, 'SoundCloud Desktop.exe');
  }
  if (process.platform === 'darwin') {
    execFileSync('/usr/bin/ditto', ['-x', '-k', path.join(release, `SoundCloud-Desktop-${version}-universal.zip`), local], {
      timeout: 120_000, stdio: 'inherit',
    });
    const executable = path.join(local, 'SoundCloud Desktop.app', 'Contents', 'MacOS', 'SoundCloud Desktop');
    const archs = execFileSync('/usr/bin/lipo', ['-archs', executable], { encoding: 'utf8' }).trim().split(/\s+/);
    assert(archs.includes('x86_64') && archs.includes('arm64'), 'The macOS executable must be universal');
    return executable;
  }
  const arch = process.arch === 'x64' ? 'x86_64' : process.arch;
  return path.join(release, `SoundCloud-Desktop-${version}-${arch}.AppImage`);
}

async function smoke() {
  const local = await fs.mkdtemp(path.join(os.tmpdir(), 'sc-desktop-test-'));
  const profile = path.join(local, 'profile');
  const release = path.resolve(process.argv[2] || 'release');
  const portable = process.argv.includes('--portable');
  let child;
  let cdp;
  let logs = '';
  const protocolErrors = [];
  try {
    const executable = process.env.SC_TEST_EXECUTABLE || await executableFor(local, release, portable);
    const downloads = path.join(local, 'downloads');
    await fs.mkdir(profile);
    await fs.mkdir(downloads);
    const settings = { mode: 'direct', dohEnabled: false };
    await fs.writeFile(path.join(profile, 'network-settings.json'), JSON.stringify(settings));
    await fs.writeFile(path.join(profile, 'download-folder.json'), JSON.stringify({ folder: downloads }));
    child = spawn(executable, [
      `--user-data-dir=${profile}`,
      '--remote-debugging-port=0',
      '--disable-gpu',
      ...(process.platform === 'linux' ? ['--ozone-platform=headless'] : []),
    ], {
      env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: '1' },
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    child.on('error', (error) => { logs += error.message; });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { logs += data.toString(); });
    const port = await eventually(async () => {
      const metadata = await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
      return metadata.split('\n')[0] || logs.match(/ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1];
    }, 'Electron debugging endpoint');
    const targets = async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) });
        return await response.json();
      } catch {
        return [];
      }
    };
    const page = await eventually(async () => (await targets()).find(({ type, url }) =>
      type === 'page' && /\/dist\/index\.html(?:$|#)/.test(url) && !url.endsWith('/overlay')), 'main window');
    cdp = cdpSession(page.webSocketDebuggerUrl, protocolErrors);
    await cdp.ready;
    await cdp.send('Runtime.enable');
    const evaluate = async (expression) => {
      const response = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
      return response.result.value;
    };
    await eventually(() => evaluate("Boolean(document.querySelector('#root > *') && window.electronAPI)"), 'main window renderer');
    const actual = await evaluate(`(async () => ({
      platform: electronAPI.platform,
      arch: electronAPI.architecture,
      network: (await electronAPI.getNetworkStatus()).mode,
      invalidProxy: (await electronAPI.setNetworkMode('manual', 'localhost:65536')).success,
      session: await electronAPI.loadAuthSession(),
      windowOpened: await electronAPI.toggleOverlay(true),
      downloads: await electronAPI.getDownloadFolder(),
      appVersion: (await electronAPI.getUpdateStatus()).currentVersion,
    }))()`);
    assert.equal(actual.platform, process.platform);
    assert.equal(actual.arch, process.arch);
    assert.equal(actual.network, 'direct');
    assert.equal(actual.invalidProxy, false);
    assert.equal(actual.session, null);
    assert.equal(actual.appVersion, version);
    assert.equal(actual.downloads, downloads);
    assert(actual.windowOpened);
    await eventually(async () => (await targets()).some(({ url }) => url.endsWith('#/overlay')), 'overlay window');
    assert.equal(await evaluate('electronAPI.toggleOverlay(false)'), false);
    assert.deepEqual(protocolErrors, []);
    console.log(`Packaged ${actual.platform}/${actual.arch}${portable ? ' portable' : ''}: renderer, overlay, network, session, downloads and updates IPC passed`);
  } catch (error) {
    console.error(logs.slice(-5000));
    throw error;
  } finally {
    cdp?.socket.close();
    if (child?.pid) {
      if (process.platform === 'win32') {
        try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
      } else {
        try { process.kill(-child.pid, 'SIGTERM'); } catch {}
      }
    }
    await fs.rm(local, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
  }
}

const timer = setTimeout(() => {
  console.error('Desktop smoke test exceeded its time limit');
  process.exit(1);
}, 240_000);
smoke().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => clearTimeout(timer));
