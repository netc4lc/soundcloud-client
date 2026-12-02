const { Readable } = require('node:stream');
const { net } = require('electron');

// Electron's net.fetch rejects manual redirects instead of returning their Location.
function fetchWithManualRedirect(url, options = {}) {
  const { signal, headers = {}, method = 'GET' } = options;
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const request = net.request({ url, method, redirect: 'manual', useSessionCookies: false, credentials: 'omit' });
    const detach = () => signal?.removeEventListener('abort', abort);
    const abort = () => {
      request.abort();
      reject(signal.reason);
    };
    signal?.addEventListener('abort', abort, { once: true });
    request.on('error', (error) => {
      detach();
      reject(error);
    });
    request.on('close', detach);
    request.on('redirect', (status, _method, location) => {
      resolve(new Response(null, { status, headers: { Location: location } }));
      request.abort();
    });
    request.on('response', (response) => {
      const headers = new Headers();
      for (const [name, values] of Object.entries(response.headers)) {
        for (const value of Array.isArray(values) ? values : [values]) {
          if (value !== undefined) headers.append(name, String(value));
        }
      }
      response.once('end', detach);
      response.once('error', detach);
      const body = method === 'HEAD' || [204, 205, 304].includes(response.statusCode)
        ? null
        : Readable.toWeb(response);
      if (!body) response.resume();
      resolve(new Response(body, { status: response.statusCode, headers }));
    });
    for (const [name, value] of new Headers(headers)) request.setHeader(name, value);
    request.end();
  });
}

module.exports = { fetchWithManualRedirect };
