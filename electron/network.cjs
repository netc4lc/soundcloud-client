const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const dns = require('dns');
const netSocket = require('net');

const DNS_CACHE_TTL_MS = 5 * 60 * 1000;

class BuiltinBypassProxy {
  constructor() {
    this.server = null;
    this.port = 8899;
    this.running = false;
    this.dohEnabled = true;
    this.dnsCache = new Map();
    this.inFlightDns = new Map();
    this.activeSockets = new Set();
    this.pendingStart = null;
  }

  async resolveViaDoH(hostname) {
    if (!hostname) throw new Error('Empty hostname');
    if (netSocket.isIP(hostname)) return hostname;

    if (!this.dohEnabled) return dns.promises.lookup(hostname).then(({ address }) => address);

    const cached = this.dnsCache.get(hostname);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.ip;
    }

    if (this.inFlightDns.has(hostname)) {
      return this.inFlightDns.get(hostname);
    }

    const promise = (async () => {
      const providers = [
        { host: '1.1.1.1', servername: 'cloudflare-dns.com', path: `/dns-query?name=${encodeURIComponent(hostname)}&type=A` },
        { host: '8.8.8.8', servername: 'dns.google', path: `/resolve?name=${encodeURIComponent(hostname)}&type=A` },
      ];

      const queryProvider = (p) =>
        new Promise((resolve, reject) => {
          const req = https.request(
            {
              host: p.host,
              port: 443,
              path: p.path,
              method: 'GET',
              servername: p.servername,
              timeout: 1800,
              headers: {
                Accept: 'application/dns-json',
                Host: p.servername,
              },
            },
            (res) => {
              if (res.statusCode !== 200) { res.resume(); reject(new Error('DoH provider unavailable')); return; }
              res.on('error', reject);
              let body = '';
              res.on('data', (chunk) => {
                body += chunk;
                if (body.length > 64 * 1024) req.destroy(new Error('Oversized DNS response'));
              });
              res.on('end', () => {
                try {
                  const json = JSON.parse(body);
                  const answer = (json.Answer || []).find((a) => a.type === 1 && netSocket.isIPv4(a.data));
                  if (answer?.data) {
                    resolve({ ip: answer.data, ttl: answer.TTL });
                  } else {
                    reject(new Error('No A record'));
                  }
                } catch (e) {
                  reject(e);
                }
              });
            }
          );
          req.on('timeout', () => req.destroy(new Error('DoH timeout')));
          req.on('error', reject);
          req.end();
        });

      try {
        const { ip, ttl } = await Promise.any(providers.map(queryProvider));
        if (this.dnsCache.size >= 512) this.dnsCache.delete(this.dnsCache.keys().next().value);
        this.dnsCache.set(hostname, { ip, expiresAt: Date.now() + Math.min(DNS_CACHE_TTL_MS, Math.max(0, Number(ttl) || 0) * 1000) });
        return ip;
      } catch {}

      return new Promise((resolve, reject) => {
        dns.lookup(hostname, (err, address) => {
          if (err || !address) return reject(err || new Error('DNS lookup failed'));
          resolve(address);
        });
      });
    })();

    this.inFlightDns.set(hostname, promise);
    try {
      return await promise;
    } finally {
      this.inFlightDns.delete(hostname);
    }
  }

  async resolvePublicHost(hostname) {
    const ip = await this.resolveViaDoH(hostname);
    const v4 = netSocket.isIPv4(ip) && ip.split('.').map(Number);
    const prohibited = v4
      ? v4[0] === 0 || v4[0] === 10 || v4[0] === 127 || v4[0] >= 224 ||
        (v4[0] === 100 && v4[1] >= 64 && v4[1] <= 127) ||
        (v4[0] === 169 && v4[1] === 254) || (v4[0] === 172 && v4[1] >= 16 && v4[1] <= 31) ||
        (v4[0] === 192 && v4[1] === 168) || (v4[0] === 198 && [18, 19].includes(v4[1]))
      : !/^[23][0-9a-f]{3}:/i.test(ip);
    if (prohibited) throw new Error('Proxy target must be a public host');
    return ip;
  }

  writeFragmentedClientHello(remoteSocket, chunk, onComplete) {
    if (!chunk || chunk.length < 16 || chunk[0] !== 0x16) {
      remoteSocket.write(chunk, onComplete);
      return;
    }
    remoteSocket.write(chunk.subarray(0, 8));
    setImmediate(() => {
      if (!remoteSocket.destroyed) remoteSocket.write(chunk.subarray(8), onComplete);
    });
  }

  async handleConnect(req, clientSocket, head) {
    const destination = /^(?:\[([^\]]+)\]|([^:/\s]+)):(\d+)$/.exec(req.url || '');
    if (!destination || destination[3] !== '443') {
      clientSocket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }
    const hostname = destination[1] || destination[2];
    const port = 443;
    clientSocket.on('error', () => clientSocket.destroy());

    let remoteSocket = null;
    try {
      const targetIp = await this.resolvePublicHost(hostname);
      if (clientSocket.destroyed) return;
      remoteSocket = netSocket.connect({ host: targetIp, port });
      remoteSocket.setNoDelay(true);
      remoteSocket.setTimeout(60000);
      clientSocket.setNoDelay(true);

      this.activeSockets.add(remoteSocket);
      this.activeSockets.add(clientSocket);

      const cleanup = () => {
        this.activeSockets.delete(remoteSocket);
        this.activeSockets.delete(clientSocket);
        try {
          if (!remoteSocket.destroyed) remoteSocket.destroy();
        } catch {}
        try {
          if (!clientSocket.destroyed) clientSocket.destroy();
        } catch {}
      };

      remoteSocket.once('connect', () => {
        if (clientSocket.destroyed) {
          cleanup();
          return;
        }
        clientSocket.write('HTTP/1.1 200 Connection Established\r\nProxy-Agent: SoundCloud-Builtin-Bypass\r\n\r\n');

        const forward = (chunk) => {
          clientSocket.pause();
          this.writeFragmentedClientHello(remoteSocket, chunk, () => {
            if (!remoteSocket.destroyed && !clientSocket.destroyed) clientSocket.pipe(remoteSocket);
          });
        };
        if (head?.length) forward(head);
        else clientSocket.once('data', forward);
        remoteSocket.pipe(clientSocket);
      });

      remoteSocket.on('error', cleanup);
      remoteSocket.on('timeout', cleanup);
      remoteSocket.on('close', cleanup);
      clientSocket.on('error', cleanup);
      clientSocket.on('close', cleanup);
    } catch {
      try {
        clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        clientSocket.destroy();
      } catch {}
      if (remoteSocket && !remoteSocket.destroyed) {
        remoteSocket.destroy();
      }
    }
  }

  async handleHttpRequest(clientReq, clientRes) {
    try {
      const targetUrl = new URL(clientReq.url);
      if (targetUrl.protocol !== 'http:' || targetUrl.username || targetUrl.password || targetUrl.port) {
        clientRes.writeHead(400).end();
        return;
      }
      const targetIp = await this.resolvePublicHost(targetUrl.hostname.replace(/^\[|\]$/g, ''));
      if (clientRes.destroyed) return;
      const headers = { ...clientReq.headers };
      for (const name of (headers.connection || '').split(',')) delete headers[name.trim().toLowerCase()];
      for (const name of ['connection', 'proxy-connection', 'proxy-authorization', 'keep-alive', 'upgrade']) delete headers[name];
      headers.host = targetUrl.host;

      const proxyReq = http.request(
        {
          host: targetIp,
          port: parseInt(targetUrl.port || '80', 10) || 80,
          path: targetUrl.pathname + targetUrl.search,
          method: clientReq.method,
          headers,
          timeout: 20000,
        },
        (proxyRes) => {
          proxyRes.on('error', () => clientRes.destroy());
          clientRes.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
          proxyRes.pipe(clientRes);
        }
      );

      proxyReq.on('error', () => {
        if (!clientRes.headersSent) clientRes.writeHead(502);
        clientRes.end();
      });
      proxyReq.on('timeout', () => proxyReq.destroy());
      clientRes.on('close', () => proxyReq.destroy());
      clientReq.pipe(proxyReq);
    } catch {
      if (!clientRes.headersSent) clientRes.writeHead(502);
      clientRes.end();
    }
  }

  async start(preferredPort = 8899) {
    if (this.pendingStart) return this.pendingStart;
    this.pendingStart = this.startServer(preferredPort).finally(() => { this.pendingStart = null; });
    return this.pendingStart;
  }

  async startServer(preferredPort) {
    if (this.running && this.server) {
      return { success: true, port: this.port, proxy: `http://127.0.0.1:${this.port}` };
    }

    const tryListen = (port) =>
      new Promise((resolve, reject) => {
        const srv = http.createServer((req, res) => this.handleHttpRequest(req, res));
        srv.on('connection', (socket) => {
          this.activeSockets.add(socket);
          socket.once('close', () => this.activeSockets.delete(socket));
        });
        srv.on('connect', (req, socket, head) => this.handleConnect(req, socket, head));
        srv.once('error', reject);
        srv.listen(port, '127.0.0.1', () => {
          const addr = srv.address();
          resolve({ srv, port: typeof addr === 'object' && addr ? addr.port : port });
        });
      });

    try {
      let bound;
      try {
        bound = await tryListen(preferredPort || 8899);
      } catch {
        bound = await tryListen(0);
      }
      this.server = bound.srv;
      this.port = bound.port;
      this.running = true;
      return { success: true, port: this.port, proxy: `http://127.0.0.1:${this.port}` };
    } catch (err) {
      this.running = false;
      return { success: false, error: err.message };
    }
  }

  async stop() {
    for (const sock of this.activeSockets) {
      try {
        sock.destroy();
      } catch {}
    }
    this.activeSockets.clear();
    if (this.server) {
      await new Promise((resolve) => {
        try {
          this.server.close(() => resolve());
        } catch {
          resolve();
        }
      });
      this.server = null;
    }
    this.running = false;
    return { success: true };
  }

  getStatus() {
    return {
      running: this.running,
      port: this.port,
      proxy: this.running ? `http://127.0.0.1:${this.port}` : null,
    };
  }
}

function checkTcpPort(port, host = '127.0.0.1', timeoutMs = 400) {
  return new Promise((resolve) => {
    const socket = netSocket.connect({ host, port, timeout: timeoutMs });
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => resolve(false));
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

function parseProxyHostPort(rule) {
  if (typeof rule !== 'string') return null;
  const match = /^(?:(https?|socks[45])\:\/\/)?(\[[0-9a-f:]+\]|[a-z0-9._-]+):(\d{1,5})$/i.exec(rule.trim());
  const port = Number(match?.[3]);
  if (!match || port < 1 || port > 65535) return null;
  const protocol = (match[1] || 'http').toLowerCase();
  return { host: match[2].replace(/^\[|\]$/g, ''), port, rule: `${protocol}://${match[2]}:${port}` };
}

function detectSystemVpnInterfaces() {
  const vpnKeywords = [
    'tun', 'tap', 'wg', 'utun', 'ppp', 'nord', 'proton', 'amnezia',
    'xray', 'sing', 'clash', 'mihomo', 'warp', 'tailscale', 'mullvad',
    'outline', 'nekobox', 'v2ray', 'hiddify', 'forti', 'cisco', 'openvpn',
  ];
  const interfaces = os.networkInterfaces();
  const matched = [];

  for (const [name, addrs] of Object.entries(interfaces || {})) {
    const lower = name.toLowerCase();
    const hasIpv4 = (addrs || []).some((a) => !a.internal && a.family === 'IPv4');
    if (!hasIpv4) continue;
    const isLinuxTun = process.platform === 'linux' && fs.existsSync(path.join('/sys/class/net', name, 'tun_flags'));
    if (isLinuxTun || vpnKeywords.some((kw) => lower.includes(kw))) {
      matched.push(name);
    }
  }

  const envProxy =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy ||
    null;

  return {
    hasTunnelVpn: matched.length > 0,
    interfaces: matched,
    envProxy: envProxy ? envProxy.trim() : null,
  };
}

async function detectLocalProxy() {
  const foundCandidates = [];
  const homeDir = os.homedir();
  const appData = process.env.APPDATA;

  const configDirs = [
    appData && path.join(appData, 'io.github.clash-verge-rev.clash-verge-rev'),
    appData && path.join(appData, 'clash-verge-rev'),
    appData && path.join(appData, 'clash_verge'),
    appData && path.join(appData, 'Clash Verge'),
    path.join(homeDir, '.config', 'clash-verge-rev'),
    path.join(homeDir, '.config', 'clash'),
    path.join(homeDir, '.config', 'mihomo'),
  ];

  for (const dir of configDirs) {
    if (!dir) continue;
    for (const fileName of ['verge.yaml', 'clash-verge.yaml', 'config.yaml']) {
      const filePath = path.join(dir, fileName);
      if (!fs.existsSync(filePath)) continue;
      try {
        const content = fs.readFileSync(filePath, 'utf-8');
        const matches = [
          ...content.matchAll(/^(?:verge_mixed_port|mixed-port|verge_port|port):[ \t]*(\d+)/gm),
        ];
        for (const m of matches) {
          const port = parseInt(m[1], 10);
          if (port > 0 && port < 65536 && !foundCandidates.some((c) => c.port === port)) {
            if (await checkTcpPort(port)) {
              foundCandidates.push({
                proxy: `http://127.0.0.1:${port}`,
                name: `Clash / Mihomo (${port})`,
                port,
                protocol: 'http',
              });
            }
          }
        }
      } catch {}
    }
  }

  const sysVpn = detectSystemVpnInterfaces();
  if (sysVpn.envProxy) {
    const parsed = parseProxyHostPort(sysVpn.envProxy);
    if (parsed && (await checkTcpPort(parsed.port, parsed.host))) {
      foundCandidates.push({
        proxy: sysVpn.envProxy,
        name: `System Env Proxy (${parsed.port})`,
        port: parsed.port,
        protocol: sysVpn.envProxy.startsWith('socks') ? 'socks5' : 'http',
      });
    }
  }

  const commonPorts = [
    { port: 56234, type: 'http', name: 'Clash Verge (Active Profile)' },
    { port: 7897, type: 'http', name: 'Clash Verge Rev' },
    { port: 7890, type: 'http', name: 'Clash / FlClash / Mihomo' },
    { port: 7892, type: 'http', name: 'Clash / Mihomo Core' },
    { port: 7893, type: 'http', name: 'Mihomo Party' },
    { port: 2334, type: 'http', name: 'Hiddify / Sing-box HTTP' },
    { port: 12334, type: 'http', name: 'Hiddify Proxy' },
    { port: 10809, type: 'http', name: 'v2rayN / Xray HTTP' },
    { port: 10808, type: 'socks5', name: 'v2rayN / Xray SOCKS5' },
    { port: 2080, type: 'socks5', name: 'Nekobox / Sing-box SOCKS5' },
    { port: 2081, type: 'http', name: 'Nekobox / Sing-box HTTP' },
    { port: 1080, type: 'socks5', name: 'Zapret / ByeDPI / Shadowsocks' },
    { port: 1081, type: 'socks5', name: 'ByeDPI Alternate' },
    { port: 9050, type: 'socks5', name: 'Tor SOCKS5' },
    { port: 9150, type: 'socks5', name: 'Tor Browser SOCKS5' },
    { port: 39706, type: 'http', name: 'Clash Verge Legacy' },
  ];

  const probeResults = await Promise.all(
    commonPorts.map(async (item) => {
      if (foundCandidates.some((c) => c.port === item.port)) return null;
      const isOpen = await checkTcpPort(item.port, '127.0.0.1', 300);
      return isOpen ? item : null;
    })
  );

  for (const item of probeResults) {
    if (!item || foundCandidates.some((c) => c.port === item.port)) continue;
    const proto = item.type === 'socks5' ? 'socks5' : 'http';
    foundCandidates.push({
      proxy: `${proto}://127.0.0.1:${item.port}`,
      name: `${item.name} (${item.port})`,
      port: item.port,
      protocol: proto,
    });
  }

  if (foundCandidates.length > 0) {
    return {
      success: true,
      proxy: foundCandidates[0].proxy,
      name: foundCandidates[0].name,
      candidates: foundCandidates,
      systemVpn: sysVpn,
    };
  }

  return {
    success: false,
    candidates: [],
    systemVpn: sysVpn,
  };
}

module.exports = {
  BuiltinBypassProxy,
  checkTcpPort,
  parseProxyHostPort,
  detectSystemVpnInterfaces,
  detectLocalProxy,
};
