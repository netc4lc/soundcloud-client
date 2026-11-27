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
  }

  async resolveViaDoH(hostname) {
    if (!hostname) throw new Error('Empty hostname');
    if (netSocket.isIP(hostname)) return hostname;

    if (!this.dohEnabled) return dns.promises.lookup(hostname, { family: 4 }).then(({ address }) => address);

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
        { host: '94.140.14.14', servername: 'dns.adguard-dns.com', path: `/resolve?name=${encodeURIComponent(hostname)}&type=A` },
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
              let body = '';
              res.on('data', (chunk) => {
                body += chunk;
              });
              res.on('end', () => {
                try {
                  const json = JSON.parse(body);
                  const answer = (json.Answer || []).find((a) => a.type === 1 && netSocket.isIPv4(a.data));
                  if (answer?.data) {
                    resolve(answer.data);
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
        const ip = await Promise.any(providers.map(queryProvider));
        if (ip) {
          this.dnsCache.set(hostname, { ip, expiresAt: Date.now() + DNS_CACHE_TTL_MS });
          return ip;
        }
      } catch {}

      return new Promise((resolve, reject) => {
        dns.lookup(hostname, { family: 4 }, (err, address) => {
          if (err || !address) return reject(err || new Error('DNS lookup failed'));
          this.dnsCache.set(hostname, { ip: address, expiresAt: Date.now() + 60000 });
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

  writeFragmentedClientHello(remoteSocket, chunk) {
    if (!chunk || chunk.length < 16 || chunk[0] !== 0x16) {
      remoteSocket.write(chunk);
      return;
    }
    const splitAt = Math.min(8, Math.floor(chunk.length / 2));
    const first = chunk.subarray(0, splitAt);
    const rest = chunk.subarray(splitAt);
    remoteSocket.write(first);
    setImmediate(() => {
      if (!remoteSocket.destroyed) {
        remoteSocket.write(rest);
      }
    });
  }

  async handleConnect(req, clientSocket, head) {
    const [rawHost, rawPort] = (req.url || '').split(':');
    const hostname = rawHost;
    const port = parseInt(rawPort || '443', 10) || 443;

    let remoteSocket = null;
    try {
      const targetIp = await this.resolveViaDoH(hostname);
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

        let firstClientPacket = true;
        const forwardChunk = (data) => {
          if (remoteSocket.destroyed) return;
          if (firstClientPacket && port === 443) {
            firstClientPacket = false;
            this.writeFragmentedClientHello(remoteSocket, data);
          } else {
            firstClientPacket = false;
            remoteSocket.write(data);
          }
        };

        if (head && head.length > 0) {
          forwardChunk(head);
        }

        clientSocket.on('data', forwardChunk);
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
      const targetIp = await this.resolveViaDoH(targetUrl.hostname);
      if (clientRes.destroyed) return;
      const headers = { ...clientReq.headers };
      delete headers['proxy-connection'];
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
  if (!rule || typeof rule !== 'string') return null;
  const cleaned = rule.trim();
  const match =
    cleaned.match(/^(?:https?|socks5?|socks5h?):\/\/([^:/]+):(\d+)$/i) ||
    cleaned.match(/^([^:/]+):(\d+)$/);
  if (match) {
    return { host: match[1], port: parseInt(match[2], 10) };
  }
  return null;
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
  const appData = process.env.APPDATA || '';

  const configDirs = [
    path.join(appData, 'io.github.clash-verge-rev.clash-verge-rev'),
    path.join(appData, 'clash-verge-rev'),
    path.join(appData, 'clash_verge'),
    path.join(appData, 'Clash Verge'),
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
          ...content.matchAll(/(?:verge_mixed_port|mixed-port|verge_port|port):\s*(\d+)/g),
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
