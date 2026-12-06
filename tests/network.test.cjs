const assert = require('node:assert/strict');
const fs = require('node:fs');
const files = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { afterEach, test } = require('node:test');
const ts = require('typescript');
const { writeDownload } = require('../electron/media-download.cjs');
const { parseProxyHostPort } = require('../electron/network.cjs');

require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filename,
  });
  module._compile(outputText, filename);
};

const values = new Map();
global.localStorage = {
  getItem: (key) => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, value),
  removeItem: (key) => values.delete(key),
};
global.window = {};
const { ApiError, SoundCloudApi, soundcloudApi } = require('../src/services/api.ts');
const { authService } = require('../src/services/auth.ts');
const { lyricsService } = require('../src/services/lyrics.ts');
const realFetch = global.fetch;
const json = (data) => Response.json(data);
const apiOrigin = 'https://api-v2.soundcloud.com';
const mediaOrigin = 'https://audio.sndcdn.com';

afterEach(async () => {
  global.fetch = realFetch;
  global.window = {};
  await authService.clearSession();
  values.clear();
  soundcloudApi.invalidateNetworkCaches();
  soundcloudApi.rateLimitUntilByOrigin.clear();
});

test('preserves empty successful responses from the Electron bridge', async () => {
  window.electronAPI = { apiFetch: async () => ({ status: 204, body: '' }) };
  const response = await soundcloudApi.fetchWithRetry(apiOrigin, { method: 'DELETE' });
  assert.equal(response.status, 204);
  assert.equal(response.body, null);
});

test('propagates cancellation to an in-flight Electron request', async () => {
  const controller = new AbortController();
  let complete;
  let requestId;
  let aborted;
  window.electronAPI = {
    apiFetch: (options) => {
      requestId = options.requestId;
      return new Promise((resolve) => { complete = resolve; });
    },
    abortApiFetch: async (id) => { aborted = id; },
  };
  const pending = soundcloudApi.searchAll('Music', 'tracks', undefined, 25, controller.signal);
  controller.abort();
  complete({ status: 200, body: JSON.stringify({ collection: [] }) });
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(aborted, requestId);
});

test('keeps the browser timeout active while consuming the response body', async () => {
  const originalTimeout = AbortSignal.timeout;
  AbortSignal.timeout = () => originalTimeout.call(AbortSignal, 10);
  global.fetch = async (_url, { signal }) => new Response(new ReadableStream({
    start(controller) {
      signal.addEventListener('abort', () => controller.error(signal.reason));
    },
  }));
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    await assert.rejects(soundcloudApi.fetchWithRetry(apiOrigin, undefined, 1), { name: 'TimeoutError' });
  } finally {
    clearTimeout(keepAlive);
    AbortSignal.timeout = originalTimeout;
  }
});

test('keeps rate limiting distinct from an empty page and honors Retry-After', async () => {
  let requests = 0;
  global.fetch = async () => {
    requests++;
    return new Response(null, { status: 429, headers: { 'Retry-After': '20' } });
  };
  for (let i = 0; i < 2; i++) {
    await assert.rejects(soundcloudApi.getStreamPaginated(), (error) => error instanceof ApiError && error.status === 429);
  }
  assert.equal(requests, 1);
});

test('handles a query-relative pagination cursor', async () => {
  global.fetch = async (input) => {
    const url = new URL(input);
    assert.equal(url.pathname, '/stream');
    return json({ collection: [], next_href: url.searchParams.has('offset') ? null : '?offset=25' });
  };
  const page = await soundcloudApi.getStreamPaginated();
  assert.equal(new URL(page.nextCursor).searchParams.get('offset'), '25');
  assert.equal((await soundcloudApi.getStreamPaginated(page.nextCursor)).nextCursor, undefined);
});

test('does not report rejected comments as posted or repeat a mutation', async () => {
  let requests = 0;
  global.fetch = async () => { requests++; return new Response(null, { status: 503 }); };
  await assert.rejects(soundcloudApi.postTrackComment(24, 'Hello', 10), { status: 503 });
  assert.equal(requests, 1);
  assert.equal(values.size, 0);
});

test('returns the server comment and does not duplicate it on refresh', async () => {
  const comment = { id: 8, body: 'Hello', timestamp: 10, user: { id: 13, username: 'Listener' } };
  global.fetch = async (_url, options) => options.method === 'POST' ? json(comment) : json({ collection: [comment] });
  assert.equal((await soundcloudApi.postTrackComment(24, 'Hello', 10)).id, 8);
  assert.deepEqual((await soundcloudApi.getTrackComments(24)).map((item) => item.id), [8]);
});

test('serializes writes for the same track and changes local state after confirmation', async () => {
  authService.setSession('test-session', undefined, { id: 10 });
  const track = soundcloudApi.mapRawTrack({ id: 57, title: 'Song' });
  const methods = [];
  window.electronAPI = {
    apiFetch: async ({ method }) => {
      methods.push(method);
      return { status: 204, body: '' };
    },
  };
  assert.deepEqual(await Promise.all([soundcloudApi.toggleLocalLike(track), soundcloudApi.toggleLocalLike(track)]), [true, false]);
  assert.deepEqual(methods, ['PUT', 'DELETE']);
  assert.equal(soundcloudApi.isTrackLiked(track.id), false);
});

test('preserves playlist order and repeated tracks after batch expansion', async () => {
  const raw = (id) => ({ id, title: `Track ${id}`, media: { transcodings: [] } });
  global.fetch = async () => json([raw(3), raw(1)]);
  const items = await soundcloudApi.resolvePlaylistTracks([{ id: 1 }, raw(2), { id: 3 }, { id: 1 }]);
  assert.deepEqual(items.map((item) => item.id), [1, 2, 3, 1]);
});

test('keeps profiles with track counts in the users search results', async () => {
  global.fetch = async () => json({ collection: [{ id: 1, kind: 'user', username: 'Artist', track_count: 10 }] });
  const result = await soundcloudApi.searchAll('Artist', 'users');
  assert.deepEqual(result.users.map((profile) => profile.username), ['Artist']);
  assert.deepEqual(result.playlists, []);
});

test('discards personalized cached results on route and account changes', async () => {
  const api = SoundCloudApi.getInstance();
  const stream = (id) => json({ collection: [{ track: { id } }] });
  global.fetch = async () => stream(1);
  assert.equal((await api.getStream())[0].id, 1);
  api.invalidateNetworkCaches();
  global.fetch = async () => stream(2);
  assert.equal((await api.getStream())[0].id, 2);
  authService.setSession('another-session', undefined, { id: 15 });
  global.fetch = async () => stream(3);
  assert.equal((await api.getStream())[0].id, 3);
});

test('does not retain or restore the previous account profile', async () => {
  authService.setSession('old-token', undefined, { id: 9 });
  let complete;
  global.fetch = () => new Promise((resolve) => { complete = resolve; });
  const lateResponse = soundcloudApi.getCurrentUser();
  authService.setSession('new-token');
  assert.equal(authService.getSession().user, undefined);
  complete(json({ id: 9, username: 'Old', visuals: { visuals: [{ visual_url: 'cover' }] } }));
  assert.equal(await lateResponse, null);
  assert.equal(authService.getSession().user, undefined);
});

test('coalesces simultaneous client ID refreshes when requests receive 401', async () => {
  let refreshes = 0;
  const fresh = 'a'.repeat(32);
  authService.setSession('test-account', 'z'.repeat(32));
  const old = authService.getClientId();
  window.electronAPI = {
    getClientId: async () => { refreshes++; return fresh; },
    apiFetch: async ({ url }) => ({
      status: new URL(url).searchParams.get('client_id') === fresh ? 200 : 401,
      body: '{}',
    }),
  };
  const results = await Promise.all([
    soundcloudApi.fetchWithRetry(`${apiOrigin}/one?client_id=${old}`),
    soundcloudApi.fetchWithRetry(`${apiOrigin}/two?client_id=${old}`),
  ]);
  assert.deepEqual(results.map((response) => response.status), [200, 200]);
  assert.equal(refreshes, 1);
});

test('retries lyrics lookup after an earlier network failure', async () => {
  global.fetch = async () => { throw new Error('offline'); };
  assert.equal(await lyricsService.fetchLyrics('Song', 'Artist', 98), null);
  global.fetch = async () => json({ plainLyrics: 'The text is available now' });
  assert.equal((await lyricsService.fetchLyrics('Song', 'Artist', 98)).plainText, 'The text is available now');
});

test('validates proxy ports and handles IPv6 proxy addresses', () => {
  assert.equal(parseProxyHostPort('127.0.0.1:99999'), null);
  assert.equal(parseProxyHostPort('http://localhost:0'), null);
  assert.deepEqual(parseProxyHostPort('socks5://[::1]:1080'), {
    host: '::1', port: 1080, rule: 'socks5://[::1]:1080',
  });
});

async function createDownload(t, responseFor) {
  const folder = await files.mkdtemp(path.join(os.tmpdir(), 'sc-network-test-'));
  t.after(() => files.rm(folder, { recursive: true, force: true }));
  return {
    folder,
    run: (filename = 'master.m3u8') => writeDownload({
      url: `${mediaOrigin}/${filename}`,
      fetch: responseFor,
      readLimitedBody: async (response) => Buffer.from(await response.arrayBuffer()),
      chooseDestination: async (ext) => ({ file: path.join(folder, `song.${ext}`), overwrite: false }),
    }),
  };
}

test('downloads the HLS media referenced by a master playlist', async (t) => {
  const { run } = await createDownload(t, async (url) => {
    switch (new URL(url).pathname) {
      case '/master.m3u8':
        return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=64000\nvariant.m3u8\n');
      case '/variant.m3u8':
        return new Response('#EXTM3U\n#EXTINF:2,\npart.mp3\n#EXT-X-ENDLIST\n');
      case '/part.mp3':
        return new Response('ID3audio part', { headers: { 'Content-Type': 'audio/mpeg' } });
      default:
        throw new Error('Unexpected media URL');
    }
  });
  const result = await run();
  assert.equal(result.success, true);
  assert.equal(path.extname(result.filePath), '.mp3');
  assert.equal(await files.readFile(result.filePath, 'utf8'), 'ID3audio part');
});

test('resolves manifest URLs after redirects and downloads only declared byte ranges', async (t) => {
  const ranges = [];
  const { run } = await createDownload(t, async (url, options) => {
    switch (new URL(url).pathname) {
      case '/master.m3u8':
        return new Response(null, { status: 302, headers: { Location: '/cdn/media.m3u8' } });
      case '/cdn/media.m3u8':
        return new Response('#EXTM3U\n#EXTINF:2,\n#EXT-X-BYTERANGE:5@0\nall.mp3\n#EXTINF:2,\n#EXT-X-BYTERANGE:5\nall.mp3\n#EXT-X-ENDLIST\n');
      case '/cdn/all.mp3': {
        const range = options.headers.Range;
        ranges.push(range);
        const offset = range === 'bytes=0-4' ? 0 : 5;
        return new Response(offset === 0 ? 'ID3AB' : 'CDEFG', {
          status: 206,
          headers: { 'Content-Range': `bytes ${offset}-${offset + 4}/10`, 'Content-Type': 'audio/mpeg' },
        });
      }
      default:
        throw new Error('Unexpected media URL');
    }
  });
  const result = await run();
  assert.deepEqual(ranges, ['bytes=0-4', 'bytes=5-9']);
  assert.equal(await files.readFile(result.filePath, 'utf8'), 'ID3ABCDEFG');
});

test('leaves neither audio nor temporary files after a failed HLS segment', async (t) => {
  const { folder, run } = await createDownload(t, async (url) => {
    if (url.endsWith('master.m3u8')) return new Response('#EXTM3U\n#EXTINF:2,\npart.mp3\n#EXTINF:2,\nmissing.mp3\n#EXT-X-ENDLIST\n');
    if (url.endsWith('part.mp3')) return new Response('ID3audio part', { headers: { 'Content-Type': 'audio/mpeg' } });
    return new Response(null, { status: 403 });
  });
  await assert.rejects(run(), { status: 403 });
  assert.deepEqual(await files.readdir(folder), []);
});

test('coalesces silent OAuth session refresh when requests receive 401', async () => {
  let refreshes = 0;
  authService.setSession('expired-token', 'a'.repeat(32), { id: 10, username: 'Listener', avatar_url: '' });
  window.electronAPI = {
    getClientId: async () => 'a'.repeat(32),
    refreshSession: async () => {
      refreshes++;
      return { success: true, token: 'fresh-token', clientId: 'a'.repeat(32) };
    },
    apiFetch: async ({ headers }) => {
      const auth = headers.Authorization || headers.authorization;
      return auth === 'OAuth fresh-token'
        ? { status: 200, body: JSON.stringify({ id: 10, username: 'Listener' }) }
        : { status: 401, body: '' };
    },
  };
  const [one, two] = await Promise.all([
    soundcloudApi.getArtistById(10),
    soundcloudApi.getArtistById(11),
  ]);
  assert.equal(one?.username, 'Listener');
  assert.equal(two?.username, 'Listener');
  assert.equal(authService.getOAuthToken(), 'fresh-token');
  assert.equal(refreshes, 1);
});

test('preserves login cookies and retries public profile requests without dead OAuth header when refresh fails', async () => {
  let expiredEvents = 0;
  let clearCookiesFlag;
  const unsub = authService.subscribeSessionExpired(() => { expiredEvents++; });
  authService.setSession('dead-token', 'a'.repeat(32), { id: 5, username: 'Me', avatar_url: '' });
  window.electronAPI = {
    getClientId: async () => 'a'.repeat(32),
    refreshSession: async () => ({ success: false, error: 'expired' }),
    clearAuthSession: async (opts) => { clearCookiesFlag = opts?.clearCookies; return { success: true }; },
    apiFetch: async ({ headers }) => {
      const auth = headers.Authorization || headers.authorization;
      if (auth) return { status: 401, body: '' };
      return { status: 200, body: JSON.stringify({ id: 42, username: 'PublicArtist' }) };
    },
  };
  try {
    const profile = await soundcloudApi.getArtistById(42);
    assert.equal(profile?.username, 'PublicArtist');
    assert.equal(authService.isAuthenticated(), false);
    assert.equal(clearCookiesFlag, false);
    assert.equal(expiredEvents, 1);
  } finally {
    unsub();
  }
});

test('loads artist albums and playlists resiliently and preserves partial track batches', async () => {
  const rawTrack = (id) => ({ id, title: `Track ${id}`, media: { transcodings: [] } });
  global.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === '/users/77/playlists') {
      return json({ collection: [{ id: 101, title: 'My Mix', tracks: [{ id: 1 }] }] });
    }
    if (url.pathname === '/users/77/albums') {
      return json({ collection: [{ id: 202, title: 'Debut LP', set_type: 'album', tracks: [{ id: 2 }] }] });
    }
    if (url.pathname === '/tracks') {
      const ids = url.searchParams.get('ids');
      if (ids === '999') return new Response(null, { status: 404 });
      return json([rawTrack(1), rawTrack(2)]);
    }
    if (url.pathname.startsWith('/system-playlists/')) {
      return json({ id: 'sys-1', title: 'Trending Mix', tracks: [rawTrack(1)] });
    }
    return new Response(null, { status: 404 });
  };

  const playlists = await soundcloudApi.getArtistPlaylists(77);
  assert.equal(playlists.length, 2);
  assert.equal(playlists.find((p) => p.id === 202)?.isAlbum, true);
  assert.equal(playlists.find((p) => p.id === 101)?.isAlbum, false);

  const partial = await soundcloudApi.resolvePlaylistTracks([{ id: 1, title: 'Track 1' }, { id: 999 }]);
  assert.deepEqual(partial.map((tr) => tr.id), [1]);

  const sys = await soundcloudApi.getPlaylistDetails('soundcloud:system-playlists:trending:all');
  assert.equal(sys?.title, 'Trending Mix');
  assert.equal(sys?.tracks.length, 1);
});

test('limits concurrent apiFetch calls and cancels aborted queued requests', async () => {
  let active = 0;
  let maxObserved = 0;
  let totalStarted = 0;
  window.electronAPI = {
    getClientId: async () => 'a'.repeat(32),
    apiFetch: async ({ url }) => {
      totalStarted++;
      active++;
      maxObserved = Math.max(maxObserved, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active--;
      const id = Number(new URL(url).pathname.split('/').pop());
      return { status: 200, body: JSON.stringify({ id, username: `Artist ${id}` }) };
    },
  };

  const abortedController = new AbortController();
  const calls = [];
  for (let i = 1; i <= 25; i++) {
    const signal = i === 25 ? abortedController.signal : undefined;
    calls.push(soundcloudApi.getArtistById(5000 + i, signal));
  }
  abortedController.abort();
  const results = await Promise.all(calls);
  assert.ok(maxObserved <= 12, `expected <= 12 concurrent calls, got ${maxObserved}`);
  assert.equal(results[24], null);
  assert.equal(totalStarted, 24);
  assert.equal(results[0]?.username, 'Artist 5001');
});

test('omits system artistId 193 on curated system playlists', async () => {
  window.electronAPI = {
    getClientId: async () => 'a'.repeat(32),
    apiFetch: async () => ({
      status: 200,
      body: JSON.stringify({
        id: 'soundcloud:system-playlists:your-moods:1:1',
        title: 'Your Mix 1',
        user: { id: 193, username: 'New!' },
        tracks: [{ id: 11, title: 'Curated Track', media: { transcodings: [] } }],
      }),
    }),
  };

  const detail = await soundcloudApi.getPlaylistDetails('soundcloud:system-playlists:your-moods:1:1');
  assert.equal(detail?.artist, 'SoundCloud Curated');
  assert.equal(detail?.artistId, undefined);
  assert.equal(detail?.tracks.length, 1);
});

test('downloads HLS tracks hosted on soundcloud.cloud with standard media headers', async () => {
  const folder = await files.mkdtemp(path.join(os.tmpdir(), 'sc-dl-cloud-'));
  const target = path.join(folder, 'track.m4a');
  const seenUrls = [];
  const ftyp = Buffer.from([0, 0, 0, 16, ...Buffer.from('ftypisom'), 0, 0, 0, 0]);
  const res = await writeDownload({
    url: 'https://playback.media-streaming.soundcloud.cloud/abc/aac_160k/playlist.m3u8',
    hls: true,
    mimeType: 'audio/mp4',
    chooseDestination: async () => ({ file: target, overwrite: true }),
    readLimitedBody: async (r) => Buffer.from(await r.text()),
    fetch: async (u, opts) => {
      seenUrls.push({ u, referer: opts?.headers?.Referer });
      if (u.endsWith('playlist.m3u8')) {
        return new Response('#EXTM3U\n#EXTINF:10,\nhttps://playback.media-streaming.soundcloud.cloud/abc/aac_160k/seg0.m4s\n#EXT-X-ENDLIST\n', {
          status: 200,
          headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
        });
      }
      return new Response(ftyp, { status: 200, headers: { 'Content-Type': 'audio/mp4' } });
    },
  });
  assert.equal(res.success, true);
  assert.equal(seenUrls.length, 2);
  assert.equal(seenUrls[0].referer, 'https://soundcloud.com/');
  assert.equal(Buffer.compare(await files.readFile(target), ftyp), 0);
});

test('surfaces CAPTCHA verification clearly when SoundCloud returns 403 DataDome body', async () => {
  authService.setSession('auth-tok', 'a'.repeat(32), { id: 10 });
  const track = soundcloudApi.mapRawTrack({ id: 901, title: 'Blocked' });
  window.electronAPI = {
    apiFetch: async () => ({
      status: 403,
      body: JSON.stringify({ url: 'https://geo.captcha-delivery.com/captcha/?initialCid=123' }),
    }),
  };
  await assert.rejects(soundcloudApi.toggleLocalLike(track), (err) => {
    assert.equal(err.status, 403);
    assert.match(err.message, /CAPTCHA|403/);
    return true;
  });
});
