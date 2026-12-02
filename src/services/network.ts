export async function fetchPublicJson(url: string, signal = AbortSignal.timeout(8000)): Promise<Response> {
  signal.throwIfAborted();
  const bridge = typeof window === 'undefined' ? undefined : window.electronAPI;
  if (!bridge?.apiFetch) return fetch(url, { signal, credentials: 'omit', redirect: 'error' });

  const requestId = crypto.randomUUID();
  const abort = () => { void bridge.abortApiFetch?.(requestId).catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    const result = await bridge.apiFetch({ url, requestId, timeoutMs: 8000 });
    signal.throwIfAborted();
    if (!result.status) throw new Error(result.error || 'Network request failed');
    return new Response([204, 205, 304].includes(result.status) ? null : result.body, { status: result.status });
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
