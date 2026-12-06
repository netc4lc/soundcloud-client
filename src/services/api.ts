import { Track, Playlist, UserProfile, Comment, MixedSection, MixedSectionItem, StreamFeedItem, PaginatedResult } from '@/types';
import { authService } from './auth';
import { fetchPublicJson } from './network';

const API_BASE = 'https://api-v2.soundcloud.com';
const API_ORIGIN = new URL(API_BASE).origin;
const isTrustedApiUrl = (url: URL) =>
  url.protocol === 'https:' && !url.port && !url.username && !url.password &&
  (url.origin === API_ORIGIN || /^api(?:-[a-z0-9]+)?\.soundcloud\.com$/.test(url.hostname));

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly retryAfter?: string | null, message?: string) {
    super(message || `SoundCloud: HTTP ${status}`);
  }
}

const RATE_LIMIT_STATUS = 429;
const DEFAULT_RATE_LIMIT_DELAY_MS = 30_000;
const LOCAL_LIKES_KEY = 'sc_local_likes';
const LOCAL_REPOSTS_KEY = 'sc_local_reposts';
const LOCAL_FOLLOWS_KEY = 'sc_local_follows';
const LOCAL_PLAYLISTS_KEY = 'sc_custom_playlists';
const LOCAL_LIKED_PLAYLISTS_KEY = 'sc_liked_playlists';

export interface StreamCandidate {
  url: string;
  protocol: string;
  preset: string;
  mimeType: string;
  snipped: boolean;
}

interface StreamCandidateResult {
  candidate: StreamCandidate | null;
  nextOffset: number;
  total: number;
  rateLimited?: boolean;
}

export class SoundCloudApi {
  private static instance: SoundCloudApi;
  private trackRegistry: Map<number, Track> = new Map();
  private streamUrlCache: Map<number, { url: string; candidates: StreamCandidate[]; ts: number }> = new Map();
  private likeListeners: Set<(trackId: number, isLiked: boolean) => void> = new Set();
  private networkErrorListeners: Set<(err: string, status?: number) => void> = new Set();
  private rateLimitUntilByOrigin = new Map<string, number>();
  private responseCache: Map<string, { data: any; expiresAt: number }> = new Map();

  private accountToken = authService.getOAuthToken();
  private cacheGeneration = 0;
  private mutationTasks = new Map<string, Promise<unknown>>();
  private lastRouteSignature = '';
  private lastNetworkErrorAt = 0;
  private routeRefreshPromise: Promise<void> | null = null;
  private activeNetworkRequests = 0;
  private readonly maxConcurrentNetworkRequests = 12;
  private networkWaitQueue: Array<() => void> = [];
  private playlistFallbackCache = new Map<string, Playlist>();

  private constructor() {
    authService.subscribe(({ oauthToken }) => {
      if (oauthToken === this.accountToken) return;
      this.accountToken = oauthToken;
      this.invalidateNetworkCaches();
      this.trackRegistry.clear();
    });
    if (typeof window !== 'undefined' && window.electronAPI?.onNetworkStatusChanged) {
      window.electronAPI.onNetworkStatusChanged((status) => {
        const sig = `${status?.mode || ''}:${status?.proxyRule || ''}`;
        if (sig === this.lastRouteSignature) return;
        this.lastRouteSignature = sig;
        this.invalidateNetworkCaches();
      });
    }
  }

  public invalidateNetworkCaches(): void {
    this.cacheGeneration++;
    this.responseCache.clear();
    this.playlistFallbackCache.clear();
    this.streamUrlCache.clear();
    for (const track of this.trackRegistry.values()) {
      delete (track as any).streamUrl;
    }
  }

  public subscribeNetworkErrors(listener: (err: string, status?: number) => void): () => void {
    this.networkErrorListeners.add(listener);
    return () => this.networkErrorListeners.delete(listener);
  }

  private notifyNetworkError(msg: string, status?: number): void {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const now = Date.now();
    if (now - this.lastNetworkErrorAt < 20_000) return;
    this.lastNetworkErrorAt = now;
    for (const listener of this.networkErrorListeners) {
      try {
        listener(msg, status);
      } catch {}
    }
  }

  private async refreshRouteOnce(): Promise<void> {
    if (typeof window === 'undefined' || !window.electronAPI?.refreshNetworkRoute) return;
    if (!this.routeRefreshPromise) {
      this.routeRefreshPromise = window.electronAPI.refreshNetworkRoute()
        .then(() => undefined)
        .catch(() => undefined)
        .finally(() => {
          this.routeRefreshPromise = null;
        });
    }
    await this.routeRefreshPromise;
  }

  private recordRateLimit(origin: string, response: Response): Response {
    const retryAfter = response.headers.get('Retry-After')?.trim();
    const now = Date.now();
    let retryAt = now + DEFAULT_RATE_LIMIT_DELAY_MS;
    if (retryAfter) {
      const parsed = /^\d+$/.test(retryAfter) ? now + Number(retryAfter) * 1000 : Date.parse(retryAfter);
      if (Number.isFinite(parsed)) retryAt = Math.max(now, parsed);
    }
    this.rateLimitUntilByOrigin.set(origin, Math.max(this.rateLimitUntilByOrigin.get(origin) ?? 0, retryAt));
    this.notifyNetworkError(`HTTP ${RATE_LIMIT_STATUS}`, RATE_LIMIT_STATUS);
    return response;
  }

  private getRateLimitResponse(origin: string): Response | null {
    const retryAt = this.rateLimitUntilByOrigin.get(origin);
    if (retryAt !== undefined && Date.now() < retryAt) {
      return new Response(null, { status: RATE_LIMIT_STATUS, headers: { 'Retry-After': String(Math.ceil((retryAt - Date.now()) / 1000)) } });
    }
    this.rateLimitUntilByOrigin.delete(origin);
    return null;
  }

  private getCachedData<T>(key: string): T | null {
    const item = this.responseCache.get(key);
    if (!item) return null;
    if (Date.now() > item.expiresAt) {
      this.responseCache.delete(key);
      return null;
    }
    return item.data as T;
  }

  private setCachedData<T>(key: string, data: T, ttlMs: number = 300000): void {
    for (const [cachedKey, entry] of this.responseCache) {
      if (entry.expiresAt <= Date.now()) this.responseCache.delete(cachedKey);
    }
    if (this.responseCache.size >= 256) {
      const oldest = this.responseCache.keys().next().value;
      if (oldest !== undefined) this.responseCache.delete(oldest);
    }
    this.responseCache.set(key, { data, expiresAt: Date.now() + ttlMs });
  }

  private acquireQueuedNetworkSlot(signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    return new Promise<() => void>((resolve, reject) => {
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        this.releaseNetworkSlot();
      };
      const entry = () => {
        signal?.removeEventListener('abort', onAbort);
        if (signal?.aborted) {
          release();
          reject(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
          return;
        }
        resolve(release);
      };
      const onAbort = () => {
        const idx = this.networkWaitQueue.indexOf(entry);
        if (idx !== -1) this.networkWaitQueue.splice(idx, 1);
        reject(signal?.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.networkWaitQueue.push(entry);
    });
  }

  private releaseNetworkSlot(): void {
    const next = this.networkWaitQueue.shift();
    if (next) {
      // Keep activeNetworkRequests reserved across handoff so queued burst traffic stays <= limit.
      next();
      return;
    }
    this.activeNetworkRequests = Math.max(0, this.activeNetworkRequests - 1);
  }

  private async runWithNetworkSlot<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (this.activeNetworkRequests < this.maxConcurrentNetworkRequests && this.networkWaitQueue.length === 0) {
      this.activeNetworkRequests++;
      try {
        return await task();
      } finally {
        this.releaseNetworkSlot();
      }
    }
    const release = await this.acquireQueuedNetworkSlot(signal);
    try {
      return await task();
    } finally {
      release();
    }
  }

  private async fetchViaMainBridge(url: string, init: RequestInit, headers: Headers): Promise<Response> {
    const bridge = window.electronAPI!;
    const requestId = crypto.randomUUID();
    const abort = () => { void bridge.abortApiFetch?.(requestId).catch(() => {}); };
    init.signal?.addEventListener('abort', abort, { once: true });
    const res = await bridge.apiFetch!({
      requestId,
      url,
      method: init.method || 'GET',
      headers: Object.fromEntries(headers.entries()),
      body: typeof init.body === 'string' ? init.body : undefined,
      timeoutMs: 10000,
    }).finally(() => init.signal?.removeEventListener('abort', abort));
    init.signal?.throwIfAborted();
    if (res.status === 0) throw new Error(res.error || 'SoundCloud network request failed');
    const responseHeaders = new Headers();
    if (res.retryAfter) responseHeaders.set('Retry-After', res.retryAfter);
    const body = [204, 205, 304].includes(res.status) || init.method === 'HEAD' ? null : res.body;
    return new Response(body, { status: res.status, headers: responseHeaders });
  }

  private isPrivateAuthEndpoint(pathname: string): boolean {
    return /^\/me(?:\/|$)|^\/stream(?:\/|$)/.test(pathname);
  }

  private async fetchWithRetry(url: string, init: RequestInit = {}, attempts = 3, refreshClientId = true): Promise<Response> {
    const target = new URL(url);
    if (!isTrustedApiUrl(target)) throw new Error('Untrusted SoundCloud API URL');
    let account = authService.getOAuthToken();
    const headers = new Headers(this.getHeaders());
    new Headers(init.headers).forEach((value, name) => headers.set(name, value));
    const readOnly = !init.method || ['GET', 'HEAD'].includes(init.method.toUpperCase());
    const maxAttempts = readOnly ? attempts : 1;
    const suppliedClientId = target.searchParams.get('client_id');
    let refreshedClientId = false;
    let refreshedOAuth = false;
    let droppedExpiredAuth = false;
    let lastError: unknown;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      init.signal?.throwIfAborted();
      if (!droppedExpiredAuth && account !== authService.getOAuthToken()) throw new DOMException('Account changed', 'AbortError');
      const blocked = this.getRateLimitResponse(target.origin);
      if (blocked) return blocked;

      try {
        const response = await this.runWithNetworkSlot(async () => {
          if (typeof window !== 'undefined' && window.electronAPI?.apiFetch) {
            return await this.fetchViaMainBridge(target.href, init, headers);
          }
          const timeout = AbortSignal.timeout(10000);
          const signal = init.signal ? AbortSignal.any([timeout, init.signal]) : timeout;
          const streamed = await fetch(target.href, { ...init, signal, headers, redirect: 'error' });
          const body = [204, 205, 304].includes(streamed.status) || init.method === 'HEAD' ? null : await streamed.text();
          return new Response(body, { status: streamed.status, headers: streamed.headers });
        }, init.signal ?? undefined);
        init.signal?.throwIfAborted();
        if (!droppedExpiredAuth && account !== authService.getOAuthToken()) throw new DOMException('Account changed', 'AbortError');
        if (response.status === RATE_LIMIT_STATUS) return this.recordRateLimit(target.origin, response);
        if (response.status === 401 && refreshClientId) {
          if (!refreshedClientId && suppliedClientId) {
            refreshedClientId = true;
            const current = authService.getClientId();
            const fresh = current !== suppliedClientId ? current : await authService.refreshClientId(true);
            if (fresh !== suppliedClientId) {
              target.searchParams.set('client_id', fresh);
              attempt--;
              continue;
            }
          }
          if (!refreshedOAuth && account && headers.has('Authorization')) {
            refreshedOAuth = true;
            const freshToken = await authService.refreshOAuthSession(account);
            if (freshToken && freshToken !== account) {
              account = freshToken;
              this.accountToken = freshToken;
              headers.set('Authorization', `OAuth ${freshToken}`);
              target.searchParams.set('client_id', authService.getClientId());
              attempt--;
              continue;
            }
            if (account === authService.getOAuthToken()) {
              await authService.expireSession().catch(() => {});
            }
            if (readOnly && !this.isPrivateAuthEndpoint(target.pathname)) {
              droppedExpiredAuth = true;
              account = '';
              headers.delete('Authorization');
              attempt--;
              continue;
            }
          }
        }
        if (response.status < 500 || attempt + 1 >= maxAttempts) return response;
      } catch (error) {
        if (init.signal?.aborted || (!droppedExpiredAuth && account !== authService.getOAuthToken())) throw error;
        lastError = error;
        if (attempt + 1 >= maxAttempts) break;
        if (attempt === 0) {
          await this.refreshRouteOnce();
        }
      }

      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }

    const message = lastError instanceof Error ? lastError.message : 'SoundCloud network request failed';
    throw lastError instanceof Error ? lastError : new Error(message);
  }

  private requireOk(response: Response): Response {
    if (!response.ok) throw new ApiError(response.status, response.headers.get('Retry-After'));
    return response;
  }

  private pageUrl(cursor: string, fallback: string): string {
    const url = new URL(cursor, fallback);
    if (!isTrustedApiUrl(url) || url.pathname !== new URL(fallback).pathname) {
      throw new Error('Invalid SoundCloud pagination cursor');
    }
    url.searchParams.set('client_id', authService.getClientId());
    return url.href;
  }

  private nextPage(data: any, current: string): string | undefined {
    if (typeof data?.next_href !== 'string' || !data.next_href) return undefined;
    const next = this.pageUrl(data.next_href, current);
    return next === current ? undefined : next;
  }

  private async readPages(url: string): Promise<any[]> {
    const items: any[] = [];
    const visited = new Set<string>();
    let next: string | undefined = url;
    while (next && !visited.has(next) && visited.size < 40) {
      visited.add(next);
      const response = this.requireOk(await this.fetchWithRetry(next));
      const data = await response.json();
      items.push(...(Array.isArray(data) ? data : Array.isArray(data.collection) ? data.collection : []));
      next = this.nextPage(data, next);
    }
    return items;
  }

  private async mutate(path: string, method: string, body?: object): Promise<Response> {
    try {
      const response = await this.fetchWithRetry(this.buildUrl(path), {
        method,
        ...(body && { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
      });
      if (!response.ok) {
        if (response.status === 403) {
          let payload = '';
          try { payload = await response.clone().text(); } catch {}
          if (/captcha|geo\.captcha-delivery\.com/i.test(payload)) {
            const isRu = typeof localStorage !== 'undefined' && localStorage.getItem('sc_language') !== 'en';
            throw new ApiError(
              403,
              response.headers.get('Retry-After'),
              isRu
                ? 'SoundCloud запросил CAPTCHA-проверку (HTTP 403) для этого действия с текущего IP/прокси'
                : 'SoundCloud required a CAPTCHA verification (HTTP 403) for this action on the current IP/proxy'
            );
          }
        }
        throw new ApiError(response.status, response.headers.get('Retry-After'));
      }
      return response;
    } catch (error) {
      if (!(error instanceof ApiError && error.status === RATE_LIMIT_STATUS)) {
        this.notifyNetworkError(error instanceof Error ? error.message : 'Could not update SoundCloud');
      }
      throw error;
    }
  }

  private queueMutation<T>(key: string, action: () => Promise<T>): Promise<T> {
    const token = authService.getOAuthToken();
    const previous = this.mutationTasks.get(key);
    const pending = (previous ?? Promise.resolve()).catch(() => {}).then(() => {
      if (token !== authService.getOAuthToken()) throw new DOMException('Account changed', 'AbortError');
      return action();
    });
    this.mutationTasks.set(key, pending);
    return pending.finally(() => {
      if (this.mutationTasks.get(key) === pending) this.mutationTasks.delete(key);
    });
  }

  private accountStorageKey(key: string): string {
    const user = authService.getSession().user;
    if (!user?.id) return key;
    const scoped = `${key}:user:${user.id}`;
    try {
      const legacy = localStorage.getItem(key);
      if (legacy !== null && localStorage.getItem(scoped) === null) {
        localStorage.setItem(scoped, legacy);
        localStorage.removeItem(key);
      }
    } catch {}
    return scoped;
  }

  private daysAgo(date?: string): number {
    if (!date) return 1;
    const ts = new Date(date).getTime();
    if (isNaN(ts)) return 1;
    const diff = Date.now() - ts;
    const days = Math.max(0, Math.floor(diff / (1000 * 60 * 60 * 24)));
    return days === 0 ? 0 : days;
  }

  public static getInstance(): SoundCloudApi {
    if (!SoundCloudApi.instance) {
      SoundCloudApi.instance = new SoundCloudApi();
    }
    return SoundCloudApi.instance;
  }

  private getHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Accept': 'application/json, text/javascript, */*; q=0.01',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    };
    const token = authService.getOAuthToken();
    if (token) {
      headers['Authorization'] = `OAuth ${token}`;
    }
    return headers;
  }

  private buildUrl(path: string, params: Record<string, string | number> = {}): string {
    const url = new URL(`${API_BASE}${path}`);
    url.searchParams.set('client_id', authService.getClientId());
    url.searchParams.set('app_version', '1792074084');
    url.searchParams.set('app_locale', 'en');
    for (const [key, val] of Object.entries(params)) {
      url.searchParams.set(key, String(val));
    }
    return url.toString();
  }

  public registerTrack(track: Track): void {
    this.trackRegistry.set(track.id, track);
  }

  public getTrack(id: number): Track | undefined {
    return this.trackRegistry.get(id);
  }

  public subscribeLikes(listener: (trackId: number, isLiked: boolean) => void): () => void {
    this.likeListeners.add(listener);
    return () => {
      this.likeListeners.delete(listener);
    };
  }

  private notifyLikes(trackId: number, isLiked: boolean): void {
    for (const listener of this.likeListeners) {
      try {
        listener(trackId, isLiked);
      } catch {}
    }
  }

  private mapUserProfile(data: any): UserProfile {
    return {
      id: data.id,
      username: data.username,
      avatar_url: data.avatar_url ? data.avatar_url.replace('-large', '-t500x500') : '',
      header_image_url: data.visuals?.visuals?.[0]?.visual_url || '',
      city: data.city,
      country_code: data.country_code,
      followers_count: data.followers_count,
      followings_count: data.followings_count,
      track_count: data.track_count,
      playlist_count: data.playlist_count,
      permalink_url: data.permalink_url,
      description: data.description,
      verified: Boolean(data.verified || data.badges?.pro_unlimited || data.badges?.verified),
    };
  }

  public async getCurrentUser(): Promise<UserProfile | null> {
    const token = authService.getOAuthToken();
    if (!token) return null;

    try {
      const res = await this.fetchWithRetry(this.buildUrl('/me'));
      if (res.status === 401 || !res.ok) return null;
      const data = await res.json();
      if (!data?.id || typeof data.username !== 'string') throw new Error('Invalid SoundCloud profile');
      let user = this.mapUserProfile(data);
      if (!user.header_image_url && user.id) {
        const full = await this.getArtistById(user.id);
        if (full) {
          user = { ...user, ...full, header_image_url: full.header_image_url || user.header_image_url };
        }
      }
      if (token !== authService.getOAuthToken()) return null;
      authService.setUser(user);
      return user;
    } catch {
      return null;
    }
  }

  public async validateCurrentSession(credentials?: { token: string; clientId: string }): Promise<{ valid: boolean; unauthorized: boolean; user: UserProfile | null }> {
    const token = credentials?.token ?? authService.getOAuthToken();
    if (!token) return { valid: false, unauthorized: true, user: null };

    try {
      const url = this.buildUrl('/me');
      const explicitUrl = new URL(url);
      if (credentials?.clientId) explicitUrl.searchParams.set('client_id', credentials.clientId);
      const res = credentials
        ? await this.fetchWithRetry(explicitUrl.toString(), { headers: { Authorization: `OAuth ${token}` } }, 2, false)
        : await this.fetchWithRetry(url);
      if (res.status === 401) {
        return { valid: false, unauthorized: true, user: null };
      }
      if (!res.ok) {
        return { valid: false, unauthorized: false, user: null };
      }
      const data = await res.json();
      if (!data?.id || typeof data.username !== 'string') throw new Error('Invalid SoundCloud profile');
      let user = this.mapUserProfile(data);
      if (!credentials && !user.header_image_url && user.id) {
        const full = await this.getArtistById(user.id);
        if (full) {
          user = { ...user, ...full, header_image_url: full.header_image_url || user.header_image_url };
        }
      }
      if (!credentials && token !== authService.getOAuthToken()) return { valid: false, unauthorized: false, user: null };
      return { valid: true, unauthorized: false, user };
    } catch {
      return { valid: false, unauthorized: false, user: null };
    }
  }

  public async syncSessionFromCookies(): Promise<{ success: boolean; error?: string }> {
    const bridge = typeof window === 'undefined' ? undefined : window.electronAPI;
    if (!bridge?.syncSession) return { success: false, error: 'Desktop session integration is unavailable' };
    try {
      const res = await bridge.syncSession();
      if (!res.success || !res.token) return { success: false, error: res.error };
      const validation = await this.validateCurrentSession({ token: res.token, clientId: res.clientId || '' });
      if (!validation.user) return {
        success: false,
        error: validation.unauthorized ? 'Invalid SoundCloud session' : 'Could not verify SoundCloud session',
      };
      authService.setSession(res.token, res.clientId, validation.user);
      await authService.whenStored();
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Could not sync SoundCloud session' };
    }
  }

  private prioritizeTranscodings(transcodings: any[]): any[] {
    if (!transcodings || !Array.isArray(transcodings)) return [];

    const clean = transcodings.filter((t) => t.preset !== 'abr_sq');

    const full = clean.filter((t) => !t.snipped);
    const snipped = clean.filter((t) => Boolean(t.snipped));

    const orderGroup = (group: any[]) => {
      const progressive = group.filter((t) => t.format?.protocol === 'progressive');
      const hlsAac = group.filter(
        (t) =>
          t.format?.protocol === 'hls' &&
          (t.preset === 'aac_160k' || t.preset === 'aac_96k' || t.format?.mime_type?.includes('mp4'))
      );
      const hlsMp3 = group.filter(
        (t) => t.format?.protocol === 'hls' && !hlsAac.includes(t) && t.format?.mime_type?.includes('mpeg')
      );
      const hlsOther = group.filter(
        (t) => t.format?.protocol === 'hls' && !hlsAac.includes(t) && !hlsMp3.includes(t)
      );
      const other = group.filter(
        (t) => !progressive.includes(t) && !hlsAac.includes(t) && !hlsMp3.includes(t) && !hlsOther.includes(t)
      );
      return [...progressive, ...hlsAac, ...hlsMp3, ...hlsOther, ...other];
    };

    return [...orderGroup(full), ...orderGroup(snipped)];
  }

  public async getTrackStreamCandidate(
    track: Track,
    startOffset: number = 0,
    forceRefresh: boolean = false
  ): Promise<StreamCandidateResult> {
    const generation = this.cacheGeneration;
    if (forceRefresh) {
      this.streamUrlCache.delete(track.id);
      delete (track as any).streamUrl;
    } else if (startOffset === 0) {
      const cached = this.streamUrlCache.get(track.id);
      if (cached && Date.now() - cached.ts < 150000 && cached.candidates[0]) {
        track.streamUrl = cached.url;
        return {
          candidate: cached.candidates[0],
          nextOffset: 1,
          total: track.media?.transcodings?.length || 1,
        };
      }
    }

    let transcodings = track.media?.transcodings;
    if (!transcodings || transcodings.length === 0 || (forceRefresh && startOffset === 0)) {
      try {
        const trackRes = await this.fetchWithRetry(this.buildUrl(`/tracks/${track.id}`));
        if (trackRes.status === RATE_LIMIT_STATUS) {
          return { candidate: null, nextOffset: startOffset, total: transcodings?.length ?? 0, rateLimited: true };
        }
        if (trackRes.ok) {
          const trackData = await trackRes.json();
          if (generation !== this.cacheGeneration) return { candidate: null, nextOffset: startOffset, total: 0 };
          if (trackData.media?.transcodings?.length) {
            transcodings = trackData.media.transcodings;
            track.media = trackData.media;
          }
          if (trackData.track_authorization) {
            track.track_authorization = trackData.track_authorization;
          }
        }
      } catch {
        if (!transcodings || transcodings.length === 0) {
          return { candidate: null, nextOffset: 0, total: 0 };
        }
      }
    }

    const ordered = this.prioritizeTranscodings(transcodings || []);
    if (ordered.length === 0 || startOffset >= ordered.length) {
      return { candidate: null, nextOffset: ordered.length, total: ordered.length };
    }

    for (let i = startOffset; i < ordered.length; i++) {
      const selected = ordered[i];
      try {
        const url = new URL(selected.url);
        url.searchParams.set('client_id', authService.getClientId());
        if (track.track_authorization) {
          url.searchParams.set('track_authorization', track.track_authorization);
        }

        const res = await this.fetchWithRetry(url.toString(), undefined, 1);
        if (res.status === RATE_LIMIT_STATUS) {
          return { candidate: null, nextOffset: i, total: ordered.length, rateLimited: true };
        }
        if (!res.ok) continue;

        const data = await res.json();
        if (generation !== this.cacheGeneration) return { candidate: null, nextOffset: i, total: ordered.length };
        const streamUrl = typeof data?.url === 'string' ? data.url : null;
        if (streamUrl && !/^https:\/\//i.test(streamUrl)) continue;
        if (streamUrl) {
          const candidate: StreamCandidate = {
            url: streamUrl,
            protocol: selected.format?.protocol || (streamUrl.includes('.m3u8') ? 'hls' : 'progressive'),
            preset: selected.preset || 'unknown',
            mimeType: selected.format?.mime_type || '',
            snipped: Boolean(selected.snipped),
          };
          if (i === 0) {
            track.streamUrl = candidate.url;
            this.streamUrlCache.set(track.id, {
              url: candidate.url,
              candidates: [candidate],
              ts: Date.now(),
            });
          }
          return { candidate, nextOffset: i + 1, total: ordered.length };
        }
      } catch {}
    }

    return { candidate: null, nextOffset: ordered.length, total: ordered.length };
  }

  public async getTrackStreamUrl(track: Track, forceRefresh = false): Promise<string | null> {
    const res = await this.getTrackStreamCandidate(track, 0, forceRefresh);
    return res.candidate?.url || null;
  }

  public async searchTracks(query: string, limit: number = 35): Promise<Track[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];

    const cacheKey = `search_${trimmed.toLowerCase()}_${limit}`;
    const cached = this.getCachedData<Track[]>(cacheKey);
    if (cached && cached.length > 0) return cached;

    try {
      const res = await this.fetchWithRetry(this.buildUrl('/search/tracks', { q: trimmed, limit }));
      if (!res.ok) return [];
      const data = await res.json();
      const collection = data.collection || [];
      const localLikes = this.getLocalLikes();
      const likedSet = new Set(localLikes.map((t) => t.id));

      const tracks = collection.map((raw: any) => {
        const t = this.mapRawTrack(raw);
        if (likedSet.has(t.id)) t.liked = true;
        this.registerTrack(t);
        return t;
      });
      if (tracks.length > 0) {
        this.setCachedData(cacheKey, tracks, 180000);
      }
      return tracks;
    } catch {
      return [];
    }
  }

  public async getStream(limit: number = 40): Promise<Track[]> {
    const cacheKey = `user_stream_${limit}`;
    const cached = this.getCachedData<Track[]>(cacheKey);
    if (cached && cached.length > 0) return cached;

    try {
      const res = await this.fetchWithRetry(this.buildUrl('/stream', { limit }));
      if (res.ok) {
        const data = await res.json();
        const collection = data.collection || [];
        const localLikes = this.getLocalLikes();
        const likedSet = new Set(localLikes.map((t) => t.id));
        const tracks: Track[] = [];
        const seenIds = new Set<number>();

        for (const item of collection) {
          const rawTrack = item.track || (item.tracks ? item.tracks[0] : null);
          if (rawTrack && rawTrack.id && !seenIds.has(rawTrack.id)) {
            seenIds.add(rawTrack.id);
            const t = this.mapRawTrack(rawTrack);
            if (likedSet.has(t.id)) t.liked = true;
            this.registerTrack(t);
            tracks.push(t);
          }
        }

        if (tracks.length > 0) {
          this.setCachedData(cacheKey, tracks, 60000);
          return tracks;
        }
      }
    } catch {}

    return this.getUserPlayHistory();
  }

  public async getTrending(limit: number = 50): Promise<Track[]> {
    return (await this.getTopCharts()).slice(0, limit);
  }

  public async getRelatedTracks(trackId: number, limit: number = 20): Promise<Track[]> {
    if (!trackId) return [];
    const cacheKey = `related_${trackId}_${limit}`;
    const cached = this.getCachedData<Track[]>(cacheKey);
    if (cached && cached.length > 0) return cached;

    try {
      const res = await this.fetchWithRetry(this.buildUrl(`/tracks/${trackId}/related`, { limit }));
      if (!res.ok) return [];
      const data = await res.json();
      const collection = data.collection || [];
      const localLikes = this.getLocalLikes();
      const likedSet = new Set(localLikes.map((t) => t.id));

      const tracks = collection.map((raw: any) => {
        const t = this.mapRawTrack(raw);
        if (likedSet.has(t.id)) t.liked = true;
        this.registerTrack(t);
        return t;
      });

      if (tracks.length > 0) {
        this.setCachedData(cacheKey, tracks, 300000);
      }
      return tracks;
    } catch {
      return [];
    }
  }

  public async getMixedSections(forceRefresh: boolean = false): Promise<MixedSection[]> {
    const generation = this.cacheGeneration;
    const cacheKey = 'mixed_selections_v3';
    if (!forceRefresh) {
      const cached = this.getCachedData<MixedSection[]>(cacheKey);
      if (cached && cached.length > 0) return cached;
    }

    try {
      const [res, historyTracks] = await Promise.all([
        this.fetchWithRetry(this.buildUrl('/mixed-selections', { limit: 12 })),
        this.getUserPlayHistory().catch(() => [] as Track[]),
      ]);

      if (!res.ok || generation !== this.cacheGeneration) return [];
      const data = await res.json();
      const collection = data.collection || [];
      const sections: MixedSection[] = [];

      for (const sec of collection) {
        const title = sec.title || '';

        if (/go\s*mobile|download/i.test(title)) continue;

        const isRecentlyPlayed = /recently\s*played/i.test(title);
        const items: MixedSectionItem[] = [];
        const seenKeys = new Set<string>();

        if (isRecentlyPlayed && historyTracks && historyTracks.length > 0) {
          for (const tr of historyTracks) {
            const key = tr.id ? String(tr.id) : tr.title.toLowerCase();
            if (seenKeys.has(key)) continue;
            seenKeys.add(key);

            items.push({
              id: tr.id,
              title: tr.title,
              description: `by ${tr.artist}`,
              artwork: tr.artwork,
              authorName: tr.artist,
              authorPermalink: tr.user?.permalink_url,
              kind: 'track',
              track: tr,
              permalink_url: tr.permalink_url,
              playsCount: tr.plays,
              likesCount: tr.liked ? 1 : undefined,
            });
          }
        } else {
          const rawItems = sec.items?.collection || [];

          for (const item of rawItems) {
            const kind = item.kind || item.type || 'track';
            const artwork =
              item.artwork_url ||
              item.avatar_url ||
              item.user?.avatar_url ||
              item.calculated_artwork_url ||
              item.tracks?.[0]?.artwork_url ||
              '';

            let cleanTitle = (item.title || item.username || 'SoundCloud Item')
              .replace(/^(related\s*tracks:?|stations?\s*based\s*on:?|station:?|track\s*station:?)\s*/i, '')
              .trim();

            let author = item.user?.username || (typeof item.user === 'string' ? item.user : '');
            if (!author || author === 'SoundCloud' || author === 'New!') {
              if (author === 'New!') {
                author = 'SoundCloud Editorial';
              } else if (cleanTitle.includes(' — ') || cleanTitle.includes(' - ')) {
                const parts = cleanTitle.split(/\s+[—-]\s+/);
                if (parts.length >= 2 && parts[0].length < 35) {
                  author = parts[0].trim();
                  cleanTitle = parts.slice(1).join(' — ').trim();
                } else {
                  author = title.includes('Mixed for') ? 'SoundCloud Mix' : title.includes('Stations') ? 'Artist Station' : 'SoundCloud Curated';
                }
              } else if (cleanTitle.endsWith("'s Picks")) {
                author = cleanTitle.replace("'s Picks", '').trim();
              } else if (title.includes('Trending by genre')) {
                author = 'Genre Station';
              } else if (title.includes('Mixed for')) {
                author = 'SoundCloud Mix';
              } else {
                author = 'SoundCloud Station';
              }
            }

            const normKey = cleanTitle.toLowerCase();
            if (seenKeys.has(normKey)) continue;
            seenKeys.add(normKey);

            let mappedTrack: Track | undefined;
            if (kind === 'track' || item.media) {
              mappedTrack = this.mapRawTrack(item);
              this.registerTrack(mappedTrack);
            }

            items.push({
              id: item.id || item.urn || `item-${Math.random()}`,
              title: cleanTitle,
              description: item.description || (author ? `by ${author}` : undefined),
              artwork: artwork ? artwork.replace('-large', '-t500x500') : '',
              authorName: author,
              authorPermalink: item.user?.permalink,
              authorFollowers: item.user?.followers_count,
              kind,
              trackCount: item.track_count || item.tracks?.length,
              urn: item.urn,
              track: mappedTrack,
              permalink_url: item.permalink_url,
              playsCount: item.playback_count,
              likesCount: item.likes_count || item.favoritings_count,
              repostsCount: item.reposts_count,
              commentsCount: item.comment_count,
            });
          }
        }

        if (items.length > 0) {
          sections.push({
            id: sec.id || `sec-${title}`,
            title,
            description: sec.description,
            items,
          });
        }
      }

      if (sections.length > 0) {
        if (generation === this.cacheGeneration) this.setCachedData(cacheKey, sections, 120000);
      }
      return generation === this.cacheGeneration ? sections : [];
    } catch {
      return [];
    }
  }

  public async resolveUrnTracks(urn: string, limit: number = 30): Promise<Track[]> {
    if (!urn) return [];
    const cacheKey = `urn_tracks_${urn}_${limit}`;
    const cached = this.getCachedData<Track[]>(cacheKey);
    if (cached && cached.length > 0) return cached;

    try {
      let endpoint = `/system-playlists/${urn}`;
      if (urn.includes(':playlists:') && !urn.includes('system-playlists')) {
        const playlistId = urn.split(':').pop();
        endpoint = `/playlists/${playlistId}`;
      }
      const res = await this.fetchWithRetry(this.buildUrl(endpoint, { limit }));
      if (!res.ok) return [];
      const data = await res.json();
      const rawTracks = data.tracks || data.collection || [];
      const tracks = await this.resolvePlaylistTracks(rawTracks);
      if (tracks.length > 0) {
        this.setCachedData(cacheKey, tracks, 300000);
      }
      return tracks;
    } catch {
      return [];
    }
  }

  public async resolveMixedItemTracks(item: MixedSectionItem): Promise<Track[]> {
    if (item.track) return [item.track];
    if (item.tracks && item.tracks.length > 0) return item.tracks;

    if (item.urn) {
      const urnTracks = await this.resolveUrnTracks(item.urn, 40);
      if (urnTracks.length > 0) return urnTracks;
    }

    if (item.kind === 'playlist' && item.id) {
      try {
        const res = await this.fetchWithRetry(this.buildUrl(`/playlists/${item.id}`));
        if (res.ok) {
          const data = await res.json();
          const rawTracks = data.tracks || [];
          return await this.resolvePlaylistTracks(rawTracks);
        }
      } catch {}
    }

    return [];
  }

  public async fetchTrack(id: number): Promise<Track | null> {
    const existing = this.getTrack(id);
    if (existing) return existing;
    try {
      const res = await this.fetchWithRetry(this.buildUrl(`/tracks/${id}`));
      if (!res.ok) return null;
      const data = await res.json();
      const t = this.mapRawTrack(data);
      this.registerTrack(t);
      return t;
    } catch {
      return null;
    }
  }

  public async getUserPlayHistory(): Promise<Track[]> {
    try {
      const collection = await this.readPages(this.buildUrl('/me/play-history/tracks', { limit: 50 }));
      const localLikes = this.getLocalLikes();
      const likedSet = new Set(localLikes.map((t) => t.id));

      return collection.map((item: any) => {
        const t = this.mapRawTrack(item.track || item);
        if (likedSet.has(t.id)) t.liked = true;
        this.registerTrack(t);
        return t;
      });
    } catch {
      return [];
    }
  }

  public async getUserLikes(): Promise<Track[]> {
    const localLikes = this.getLocalLikes();
    let session = authService.getSession();
    let userId = session.user?.id;
    if (!userId && authService.isAuthenticated()) {
      const current = await this.getCurrentUser();
      userId = current?.id;
    }
    if (!userId) return localLikes;

    try {
      const collection = await this.readPages(this.buildUrl(`/users/${userId}/likes`, { limit: 50 }));
      const remoteLikes = collection.filter((item) => item?.track?.id || item?.kind === 'track').map((item) => this.mapRawTrack(item.track || item));

      const mergedMap = new Map<number, Track>();
      for (const t of localLikes) {
        t.liked = true;
        mergedMap.set(t.id, t);
        this.registerTrack(t);
      }
      for (const t of remoteLikes) {
        t.liked = true;
        mergedMap.set(t.id, t);
        this.registerTrack(t);
      }
      return Array.from(mergedMap.values());
    } catch {
      for (const t of localLikes) {
        this.registerTrack(t);
      }
      return localLikes;
    }
  }

  public getLocalLikes(): Track[] {
    try {
      const saved = localStorage.getItem(this.accountStorageKey(LOCAL_LIKES_KEY));
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  }

  public isTrackLiked(trackId: number): boolean {
    return Boolean(this.trackRegistry.get(trackId)?.liked) || this.getLocalLikes().some((track) => track.id === trackId);
  }

  public async toggleLocalLike(trackOrId: Track | number): Promise<boolean> {
    const track = typeof trackOrId === 'number' ? this.trackRegistry.get(trackOrId) : trackOrId;
    if (!track) return false;
    return this.queueMutation(`like:${track.id}`, async () => {
      const isLiked = this.isTrackLiked(track.id);
      if (authService.isAuthenticated()) {
        const userId = authService.getSession().user?.id ?? (await this.getCurrentUser())?.id;
        if (!userId) {
          const message = 'Could not verify the SoundCloud account';
          this.notifyNetworkError(message);
          throw new Error(message);
        }
        await this.mutate(`/users/${userId}/track_likes/${track.id}`, isLiked ? 'DELETE' : 'PUT');
      }
      const updated = this.getLocalLikes().filter((item) => item.id !== track.id);
      if (!isLiked) updated.unshift({ ...track, liked: true });
      localStorage.setItem(this.accountStorageKey(LOCAL_LIKES_KEY), JSON.stringify(updated.map(({ streamUrl, track_authorization, ...item }) => item)));
      track.liked = !isLiked;
      this.registerTrack(track);
      this.notifyLikes(track.id, !isLiked);
      return !isLiked;
    });
  }

  public async resolvePlaylistTracks(rawTracks: any[]): Promise<Track[]> {
    if (!Array.isArray(rawTracks)) return [];
    const tracks = new Map<number, Track>();
    const missing = new Set<number>();
    for (const raw of rawTracks) {
      if (!raw?.id) continue;
      const existing = this.trackRegistry.get(raw.id);
      if (raw.title && raw.media) {
        tracks.set(raw.id, this.mapRawTrack(raw));
      } else if (existing?.media?.transcodings?.length) {
        tracks.set(raw.id, existing);
      } else {
        missing.add(raw.id);
      }
    }
    const ids = [...missing].filter((id) => !tracks.has(id));
    const chunks: number[][] = [];
    for (let i = 0; i < ids.length; i += 30) {
      chunks.push(ids.slice(i, i + 30));
    }
    for (let i = 0; i < chunks.length; i += 3) {
      const batch = chunks.slice(i, i + 3);
      await Promise.allSettled(
        batch.map(async (chunk) => {
          const response = await this.fetchWithRetry(this.buildUrl('/tracks', { ids: chunk.join(',') }));
          if (!response.ok) return;
          const data = await response.json();
          const collection = Array.isArray(data) ? data : data.collection;
          for (const raw of Array.isArray(collection) ? collection : []) {
            if (raw?.id) tracks.set(raw.id, this.mapRawTrack(raw));
          }
        })
      );
    }
    const liked = new Set(this.getLocalLikes().map((track) => track.id));
    return rawTracks.flatMap((raw) => {
      if (!raw?.id) return [];
      const track = tracks.get(raw.id) ?? (raw.title ? this.mapRawTrack(raw) : undefined);
      if (!track) return [];
      if (liked.has(track.id)) track.liked = true;
      this.registerTrack(track);
      return [track];
    });
  }

  private mapRawPlaylist(p: any, options?: { fromAlbumEndpoint?: boolean; fallbackArtist?: string }): Playlist {
    const rawTracks = Array.isArray(p.tracks) ? p.tracks : [];
    const mappedTracks = rawTracks
      .filter((track: any) => track?.id && track.title)
      .map((track: any) => {
        const mapped = this.mapRawTrack(track);
        this.registerTrack(mapped);
        return mapped;
      });
    const isAlbum = Boolean(
      options?.fromAlbumEndpoint ||
      p.is_album ||
      p.set_type === 'album' ||
      p.playlist_type === 'album'
    );
    const rawId = String(p.id || p.urn || '');
    const isSystemPlaylist = rawId.startsWith('soundcloud:system-playlists:') ||
      String(p.user?.username || '') === 'New!' ||
      Number(p.user?.id) === 193;
    const artistName = isSystemPlaylist
      ? (options?.fallbackArtist || 'SoundCloud Curated')
      : (p.user?.username || options?.fallbackArtist || 'SoundCloud');
    const artwork = p.artwork_url
      ? p.artwork_url.replace('-large', '-t500x500')
      : mappedTracks[0]?.artwork || (p.user?.avatar_url ? p.user.avatar_url.replace('-large', '-t500x500') : '');

    const playlist: Playlist = {
      id: p.id,
      title: p.title || 'SoundCloud Playlist',
      artist: artistName,
      artistId: isSystemPlaylist ? undefined : p.user?.id,
      artwork,
      updatedDaysAgo: this.daysAgo(p.last_modified || p.created_at),
      created_at: p.created_at,
      updated_at: p.last_modified || p.updated_at,
      isAlbum,
      setType: p.set_type || (isAlbum ? 'album' : 'playlist'),
      trackCount: typeof p.track_count === 'number' ? p.track_count : rawTracks.length,
      permalink_url: p.permalink_url,
      tracks: mappedTracks,
    };
    if (playlist.id !== undefined && playlist.tracks.length > 0) {
      if (this.playlistFallbackCache.size >= 128) {
        const oldest = this.playlistFallbackCache.keys().next().value;
        if (oldest !== undefined) this.playlistFallbackCache.delete(oldest);
      }
      this.playlistFallbackCache.set(String(playlist.id), playlist);
    }
    return playlist;
  }

  private normalizeTitleKey(title: string): string {
    return (title || '')
      .toLowerCase()
      .replace(/^(related\s+tracks\s*:?|stations?\s+based\s+on\s*:?|station\s*:?|track\s+station\s*:?|playlist\s*:?)/i, '')
      .replace(/[^a-z0-9а-яё]/gi, '')
      .trim();
  }

  public async getUserPlaylists(forceRefresh: boolean = false): Promise<Playlist[]> {
    const token = authService.getOAuthToken();
    const user = authService.getSession().user ?? (token ? await this.getCurrentUser() : null);
    if (token !== authService.getOAuthToken()) return [];
    const localPlaylists = this.getCustomPlaylists();
    const localById = new Map(localPlaylists.map((playlist) => [String(playlist.id), playlist]));
    const playlists = new Map<string, Playlist>(localById);
    if (user?.id) {
      const endpoints = [
        `/users/${user.id}/playlists/liked_and_owned`,
        `/users/${user.id}/playlists`,
      ];
      const results = await Promise.allSettled(
        endpoints.map((ep) => this.readPages(this.buildUrl(ep, { limit: 50 })))
      );
      if (token !== authService.getOAuthToken()) return [];
      for (const result of results) {
        if (result.status !== 'fulfilled') continue;
        for (const item of result.value) {
          const raw = item?.playlist ?? item;
          if (!raw?.id || !raw.title) continue;
          const idKey = String(raw.id);
          if (playlists.has(idKey) && !localById.has(idKey)) continue;
          const local = localById.get(idKey);
          const mapped = this.mapRawPlaylist(raw, { fallbackArtist: user.username });
          if (mapped.tracks.length === 0 && local?.tracks?.length) {
            mapped.tracks = local.tracks;
          }
          playlists.set(idKey, mapped);
        }
      }
    }
    if (token !== authService.getOAuthToken()) return [];
    const featured = await this.getFeaturedPlaylists(forceRefresh);
    if (token !== authService.getOAuthToken()) return [];
    for (const playlist of featured) {
      if (!playlists.has(String(playlist.id))) playlists.set(String(playlist.id), playlist);
    }
    return [...playlists.values()];
  }

  public async getPlaylistDetails(playlistId: number | string): Promise<Playlist | null> {
    const idStr = String(playlistId);
    const custom = this.getCustomPlaylists().find((p) => String(p.id) === idStr);
    if (custom && idStr.startsWith('custom-')) return custom;
    try {
      let endpoint: string;
      if (idStr.startsWith('soundcloud:system-playlists:')) {
        endpoint = `/system-playlists/${encodeURIComponent(idStr)}`;
      } else if (idStr.startsWith('soundcloud:playlists:')) {
        endpoint = `/playlists/${encodeURIComponent(idStr.split(':').pop() || idStr)}`;
      } else {
        endpoint = `/playlists/${encodeURIComponent(idStr)}`;
      }
      const res = await this.fetchWithRetry(this.buildUrl(endpoint));
      if (!res.ok) return this.playlistFallbackCache.get(idStr) ?? null;
      const p = await res.json();
      const resolvedTracks = await this.resolvePlaylistTracks(p.tracks || p.collection || []);
      const mapped = this.mapRawPlaylist(p, { fallbackArtist: 'SoundCloud Curated' });
      const cachedFallback = this.playlistFallbackCache.get(idStr);
      const finalTracks = resolvedTracks.length > 0 ? resolvedTracks : (cachedFallback?.tracks ?? []);
      const fallbackArtwork = finalTracks[0]?.artwork || cachedFallback?.artwork || '';
      return {
        ...mapped,
        artwork: mapped.artwork || fallbackArtwork,
        trackCount: mapped.trackCount || finalTracks.length,
        tracks: finalTracks,
      };
    } catch {
      return this.playlistFallbackCache.get(idStr) ?? null;
    }
  }

  public async getFeaturedPlaylists(forceRefresh: boolean = false): Promise<Playlist[]> {
    const cacheKey = 'featured_playlists_v3';
    if (!forceRefresh) {
      const cached = this.getCachedData<Playlist[]>(cacheKey);
      if (cached && cached.length > 0) return cached;
    }

    const playlists: Playlist[] = [];
    const seenIds = new Set<string | number>();
    const seenTitles = new Set<string>();

    for (const cp of this.getCustomPlaylists()) {
      const norm = this.normalizeTitleKey(cp.title);
      seenIds.add(cp.id);
      if (norm) seenTitles.add(norm);
      playlists.push(cp);
    }

    const addPlaylistIfUnique = (p: Playlist): boolean => {
      if (!p || !p.title) return false;
      const rawTitle = p.title.trim();
      const lower = rawTitle.toLowerCase();

      if (
        lower.startsWith('related tracks:') ||
        lower.startsWith('station:') ||
        lower.startsWith('stations based on') ||
        String(p.id).includes('track-station')
      ) {
        return false;
      }

      if (seenIds.has(p.id)) return false;

      const norm = this.normalizeTitleKey(p.title);
      if (!norm || seenTitles.has(norm)) return false;

      seenIds.add(p.id);
      seenTitles.add(norm);

      if (p.artist === 'New!' || !p.artist) {
        p.artist = 'SoundCloud Editorial';
      }

      playlists.push(p);
      return true;
    };

    try {
      const res = await this.fetchWithRetry(this.buildUrl('/mixed-selections', { limit: 16 }));
      if (res.ok) {
        const data = await res.json();
        for (const section of data.collection || []) {
          for (const item of section.items?.collection || []) {
            if (!item || item.kind === 'track') continue;

            const title = item.title || item.name;
            if (!title) continue;

            const mapped = this.mapRawPlaylist(
              { ...item, id: item.id || item.urn, title },
              { fallbackArtist: section.title || 'SoundCloud Curated' }
            );
            if (!mapped.artwork && Array.isArray(item.tracks) && item.tracks[0]?.id) {
              (mapped as any)._firstTrackId = item.tracks[0].id;
            }
            addPlaylistIfUnique(mapped);
          }
        }
      }
    } catch {}

    if (playlists.length < 24) {
      const curatedQueries = [
        'SoundCloud Weekly',
        'Electronic Essentials',
        'Trending Hip-Hop',
        'Emerging Indie Dreams',
        'Top 50 Hits',
        'Phonk Drift',
        'New Techno Now',
        'Deep House Chill',
        'Vocal Wave',
      ];
      const searchResults = await Promise.allSettled(
        curatedQueries.map((q) => this.fetchWithRetry(this.buildUrl('/search/playlists', { q, limit: 3 })))
      );
      for (const settled of searchResults) {
        if (settled.status !== 'fulfilled' || !settled.value.ok) continue;
        try {
          const data = await settled.value.json();
          for (const item of data.collection || []) {
            const p = item.playlist || item;
            if (p && p.title && (p.track_count > 0 || (Array.isArray(p.tracks) && p.tracks.length > 0))) {
              const entry = this.mapRawPlaylist(p, { fallbackArtist: 'SoundCloud Curated' });
              if (!entry.artwork && Array.isArray(p.tracks) && p.tracks[0]?.id) {
                (entry as any)._firstTrackId = p.tracks[0].id;
              }
              addPlaylistIfUnique(entry);
            }
          }
        } catch {}
      }
    }

    await this.hydrateMissingPlaylistArtwork(playlists);

    if (playlists.length > 0) {
      this.setCachedData(cacheKey, playlists, 120000);
    }

    return playlists;
  }

  public async getTrendingTracks(): Promise<Track[]> {
    return this.getTopCharts();
  }

  public async getTopCharts(forceRefresh: boolean = false): Promise<Track[]> {
    const cacheKey = 'top_charts_realtime_50';
    if (!forceRefresh) {
      const cached = this.getCachedData<Track[]>(cacheKey);
      if (cached && cached.length > 0) return cached;
    }

    try {
      const urn = 'soundcloud:system-playlists:trending-by-genre:all-genres';
      const res = await this.fetchWithRetry(
        this.buildUrl(`/system-playlists/${encodeURIComponent(urn)}`)
      );
      if (res.ok) {
        const data = await res.json();
        if (data && data.tracks && data.tracks.length > 0) {
          const resolved = await this.resolvePlaylistTracks(data.tracks.slice(0, 50));
          if (resolved.length > 0) {
            this.setCachedData(cacheKey, resolved, 90000);
            return resolved;
          }
        }
      }
    } catch {}

    try {
      const res = await this.fetchWithRetry(this.buildUrl('/mixed-selections', { limit: 10 }));
      if (res.ok) {
        const data = await res.json();
        for (const section of data.collection || []) {
          for (const item of section.items?.collection || []) {
            if (item.urn?.includes('all-genres') || item.title === 'All Genres' || item.title === 'Top 50') {
              if (item.tracks && item.tracks.length > 0) {
                const resolved = await this.resolvePlaylistTracks(item.tracks.slice(0, 50));
                if (resolved.length > 0) {
                  this.setCachedData(cacheKey, resolved, 90000);
                  return resolved;
                }
              }
            }
          }
        }
      }
    } catch {}

    try {
      const res = await this.fetchWithRetry(
        this.buildUrl('/charts', {
          kind: 'top',
          genre: 'soundcloud:genres:all-music',
          high_tier_only: 'false',
          limit: 50,
        })
      );
      if (res.ok) {
        const data = await res.json();
        const collection = data.collection || [];
        if (collection.length > 0) {
          const localLikes = this.getLocalLikes();
          const likedSet = new Set(localLikes.map((t) => t.id));
          const tracks = collection.map((item: any) => {
            const raw = item.track || item;
            const t = this.mapRawTrack(raw);
            if (likedSet.has(t.id)) t.liked = true;
            this.registerTrack(t);
            return t;
          });
          this.setCachedData(cacheKey, tracks, 90000);
          return tracks;
        }
      }
    } catch {}

    try {
      const res = await this.fetchWithRetry(this.buildUrl('/search/tracks', { q: 'popular trending hits', limit: 40 }));
      if (!res.ok) return [];
      const data = await res.json();
      const collection = data.collection || [];
      const localLikes = this.getLocalLikes();
      const likedSet = new Set(localLikes.map((t) => t.id));
      return collection.map((raw: any) => {
        const t = this.mapRawTrack(raw);
        if (likedSet.has(t.id)) t.liked = true;
        this.registerTrack(t);
        return t;
      });
    } catch {
      return [];
    }
  }

  public async getNewReleases(forceRefresh: boolean = false): Promise<Track[]> {
    const cacheKey = 'new_releases_realtime';
    if (!forceRefresh) {
      const cached = this.getCachedData<Track[]>(cacheKey);
      if (cached && cached.length > 0) return cached;
    }

    const collectedTracks: Track[] = [];
    const seenIds = new Set<number>();

    try {
      const res = await this.fetchWithRetry(this.buildUrl('/mixed-selections', { limit: 12 }));
      if (res.ok) {
        const data = await res.json();
        for (const section of data.collection || []) {
          const secTitle = (section.title || '').toLowerCase();
          if (
            secTitle.includes('watch out') ||
            secTitle.includes('buzzing') ||
            secTitle.includes('curated') ||
            secTitle.includes('fresh') ||
            secTitle.includes('new')
          ) {
            for (const item of section.items?.collection || []) {
              if (item.tracks && Array.isArray(item.tracks)) {
                for (const tr of item.tracks.slice(0, 10)) {
                  if (tr && tr.id && !seenIds.has(tr.id)) {
                    seenIds.add(tr.id);
                    if (tr.title && tr.media) {
                      collectedTracks.push(this.mapRawTrack(tr));
                    }
                  }
                }
              }
            }
          }
        }
      }
    } catch {}

    if (collectedTracks.length < 20) {
      try {
        const dynamicKeywords = ['new music release', 'fresh tracks', 'premiere single'];
        const chosen = dynamicKeywords[Math.floor(Math.random() * dynamicKeywords.length)];
        const res = await this.fetchWithRetry(this.buildUrl('/search/tracks', { q: chosen, limit: 30 }));
        if (res.ok) {
          const data = await res.json();
          for (const raw of data.collection || []) {
            const t = this.mapRawTrack(raw);
            if (!seenIds.has(t.id)) {
              seenIds.add(t.id);
              collectedTracks.push(t);
            }
          }
        }
      } catch {}
    }

    const localLikes = this.getLocalLikes();
    const likedSet = new Set(localLikes.map((t) => t.id));
    for (const t of collectedTracks) {
      if (likedSet.has(t.id)) t.liked = true;
      this.registerTrack(t);
    }

    if (collectedTracks.length > 0) {
      this.setCachedData(cacheKey, collectedTracks, 90000);
    }

    return collectedTracks;
  }

  public async getGenreTracks(genre: string, forceRefresh: boolean = false): Promise<Track[]> {
    const cacheKey = `genre_realtime_${genre}`;
    if (!forceRefresh) {
      const cached = this.getCachedData<Track[]>(cacheKey);
      if (cached && cached.length > 0) return cached;
    }

    const GENRE_PLAYLIST_MAP: Record<string, string> = {
      'All': 'soundcloud:system-playlists:trending-by-genre:all-genres',
      'Electronic': 'soundcloud:system-playlists:trending-by-genre:electronic',
      'Hip-Hop': 'soundcloud:system-playlists:trending-by-genre:hip-hop',
      'Trap': 'soundcloud:system-playlists:trending-by-genre:trap',
      'Pop': 'soundcloud:system-playlists:trending-by-genre:pop',
      'Rock': 'soundcloud:system-playlists:trending-by-genre:rock',
      'Lo-Fi': 'soundcloud:system-playlists:trending-by-genre:ambient',
      'Synthwave': 'soundcloud:system-playlists:trending-by-genre:electronic',
      'Phonk': 'soundcloud:system-playlists:trending-by-genre:trap',
    };

    const targetUrn = GENRE_PLAYLIST_MAP[genre];

    if (targetUrn) {
      try {
        const res = await this.fetchWithRetry(
          this.buildUrl(`/system-playlists/${encodeURIComponent(targetUrn)}`)
        );
        if (res.ok) {
          const data = await res.json();
          if (data && data.tracks && data.tracks.length > 0) {
            const resolved = await this.resolvePlaylistTracks(data.tracks.slice(0, 35));
            if (resolved.length > 0) {
              this.setCachedData(cacheKey, resolved, 90000);
              return resolved;
            }
          }
        }
      } catch {}
    }

    try {
      let query = `${genre} trending`;
      if (genre === 'Phonk') query = 'phonk drift wave';
      else if (genre === 'Lo-Fi') query = 'lo-fi chill beats';
      else if (genre === 'Synthwave') query = 'synthwave retro electro';
      else if (genre === 'All') query = 'trending hits';

      const res = await this.fetchWithRetry(this.buildUrl('/search/tracks', { q: query, limit: 30 }));
      if (!res.ok) return [];
      const data = await res.json();
      const collection = data.collection || [];
      const localLikes = this.getLocalLikes();
      const likedSet = new Set(localLikes.map((t) => t.id));

      const tracks = collection.map((raw: any) => {
        const t = this.mapRawTrack(raw);
        if (likedSet.has(t.id)) t.liked = true;
        this.registerTrack(t);
        return t;
      });
      if (tracks.length > 0) {
        this.setCachedData(cacheKey, tracks, 90000);
        return tracks;
      }
    } catch {}

    try {
      const fallback = await this.getTopCharts(false);
      if (fallback && fallback.length > 0) {
        return fallback;
      }
    } catch {}

    return [];
  }

  private mapComment(raw: any): Comment {
    return {
      id: raw.id,
      body: raw.body,
      timestamp: raw.timestamp,
      created_at: raw.created_at,
      user: {
        id: raw.user?.id,
        username: raw.user?.username || 'User',
        avatar_url: raw.user?.avatar_url || 'https://a1.sndcdn.com/images/default_avatar_large.png',
      },
    };
  }

  public async getTrackComments(trackId: number): Promise<Comment[]> {
    const res = this.requireOk(await this.fetchWithRetry(
      this.buildUrl(`/tracks/${trackId}/comments`, { threaded: 0, filter_replies: 0, limit: 40 })
    ));
    const data = await res.json();
    return (Array.isArray(data.collection) ? data.collection : []).map((comment: any) => this.mapComment(comment));
  }

  public async postTrackComment(trackId: number, body: string, timestampMs: number): Promise<Comment | null> {
    if (!body.trim()) return null;
    const res = await this.mutate(`/tracks/${trackId}/comments`, 'POST', {
      comment: { body: body.trim(), timestamp: Math.max(0, Math.round(timestampMs)) },
    });
    const data = await res.json();
    return this.mapComment(data.comment ?? data);
  }

  public async fetchWaveformData(waveformUrl: string): Promise<number[]> {
    try {
      const res = await fetchPublicJson(waveformUrl);
      if (!res.ok) return [];
      const data = await res.json();
      const samples = data.samples || [];
      if (samples.length === 0) return [];

      const barsCount = 76;
      const step = Math.floor(samples.length / barsCount);
      const bars: number[] = [];
      const maxSample = samples.reduce((max: number, sample: number) => Math.max(max, sample), 1);

      for (let i = 0; i < barsCount; i++) {
        const chunk = samples.slice(i * step, (i + 1) * step);
        const avg = chunk.reduce((acc: number, val: number) => acc + val, 0) / (chunk.length || 1);
        bars.push(Math.max(0.1, Math.min(1, avg / maxSample)));
      }
      return bars;
    } catch {
      return [];
    }
  }

  public mapRawTrack(raw: any): Track {
    const artwork = raw.artwork_url
      ? raw.artwork_url.replace('-large', '-t500x500')
      : raw.user?.avatar_url || 'https://images.pexels.com/photos/35113490/pexels-photo-35113490.jpeg?auto=compress&cs=tinysrgb&h=400&w=400';

    const playsFormatted = raw.playback_count
      ? raw.playback_count >= 1000000
        ? `${(raw.playback_count / 1000000).toFixed(1)}M`
        : raw.playback_count >= 1000
        ? `${Math.round(raw.playback_count / 1000)}K`
        : String(raw.playback_count)
      : '0';

    const localReposts = this.getLocalRepostSet();

    return {
      id: raw.id,
      title: raw.title || 'Untitled Track',
      artist: raw.user?.username || 'Unknown Artist',
      artwork,
      duration: Math.round((raw.duration || 0) / 1000),
      plays: playsFormatted,
      playbackCount: raw.playback_count || 0,
      likesCount: raw.likes_count || raw.favoritings_count || 0,
      repostsCount: raw.reposts_count || 0,
      commentsCount: raw.comment_count || 0,
      liked: Boolean(raw.user_favorite),
      reposted: Boolean(raw.user_reposted) || localReposts.has(raw.id),
      created_at: raw.created_at || raw.display_date || undefined,
      display_date: raw.display_date || raw.created_at || undefined,
      description: raw.description,
      genre: raw.genre,
      tag_list: raw.tag_list,
      permalink_url: raw.permalink_url,
      artistId: raw.user?.id,
      user: raw.user
        ? {
            id: raw.user.id,
            username: raw.user.username,
            avatar_url: raw.user.avatar_url,
            permalink_url: raw.user.permalink_url,
            city: raw.user.city,
            country_code: raw.user.country_code,
          }
        : undefined,
      waveform_url: raw.waveform_url,
      media: raw.media,
      track_authorization: raw.track_authorization,
    };
  }

  public async getArtistById(userId: number | string, signal?: AbortSignal): Promise<UserProfile | null> {
    const cacheKey = `artist_id_${userId}`;
    const cached = this.getCachedData<UserProfile>(cacheKey);
    if (cached) return cached;

    try {
      const res = await this.fetchWithRetry(this.buildUrl(`/users/${userId}`), { signal });
      if (!res.ok) return null;
      const data = await res.json();
      const profile = this.mapUserProfile(data);
      this.setCachedData(cacheKey, profile, 120000);
      return profile;
    } catch {
      return null;
    }
  }

  public async getArtistByName(artistName: string, signal?: AbortSignal): Promise<UserProfile | null> {
    const trimmed = artistName.trim();
    if (!trimmed) return null;

    const cacheKey = `artist_name_${trimmed.toLowerCase()}`;
    const cached = this.getCachedData<UserProfile>(cacheKey);
    if (cached) return cached;

    try {
      const res = await this.fetchWithRetry(this.buildUrl('/search/users', { q: trimmed, limit: 15 }), { signal });
      if (res.ok) {
        const data = await res.json();
        const collection = data.collection || [];
        if (collection.length > 0) {
          const lower = trimmed.toLowerCase();
          const exact =
            collection.find((u: any) => u.username?.toLowerCase() === lower) ||
            collection.find((u: any) => u.permalink?.toLowerCase() === lower) ||
            collection.find((u: any) => this.normalizeTitleKey(u.username) === this.normalizeTitleKey(trimmed)) ||
            collection[0];

          const full = (await this.getArtistById(exact.id, signal)) || this.mapUserProfile(exact);
          this.setCachedData(cacheKey, full, 120000);
          return full;
        }
      }

      const slug = trimmed.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9_-]/g, '');
      if (slug) {
        const resolveRes = await this.fetchWithRetry(
          this.buildUrl('/resolve', { url: `https://soundcloud.com/${slug}` }),
          { signal }
        );
        if (resolveRes.ok) {
          const resolved = await resolveRes.json();
          if (resolved?.id && resolved?.username) {
            const profile = this.mapUserProfile(resolved);
            this.setCachedData(cacheKey, profile, 120000);
            return profile;
          }
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  public async getArtistTracksPaginated(
    userId: number | string,
    cursor?: string,
    limit = 50,
    signal?: AbortSignal
  ): Promise<PaginatedResult<Track>> {
    const firstPage = this.buildUrl(`/users/${userId}/tracks`, { limit });
    const targetUrl = cursor ? this.pageUrl(cursor, firstPage) : firstPage;
    const res = this.requireOk(await this.fetchWithRetry(targetUrl, { signal }));
    const data = await res.json();
    const collection = data.collection || [];
    const likedSet = new Set(this.getLocalLikes().map((t) => t.id));
    const items: Track[] = collection.map((raw: any) => {
      const t = this.mapRawTrack(raw);
      if (likedSet.has(t.id)) t.liked = true;
      this.registerTrack(t);
      return t;
    });
    return {
      items,
      nextCursor: this.nextPage(data, targetUrl),
    };
  }

  public async getArtistTracks(userId: number | string, limit = 50): Promise<Track[]> {
    try {
      const page = await this.getArtistTracksPaginated(userId, undefined, limit);
      return page.items;
    } catch {
      return [];
    }
  }

  private async hydrateMissingPlaylistArtwork(playlists: Playlist[]): Promise<Playlist[]> {
    const needArtwork = playlists.filter((p) => !p.artwork && (p as any)._firstTrackId);
    if (needArtwork.length === 0) return playlists;
    const trackIds = [...new Set(needArtwork.map((p) => (p as any)._firstTrackId as number))].slice(0, 30);
    try {
      const res = await this.fetchWithRetry(this.buildUrl('/tracks', { ids: trackIds.join(',') }));
      if (res.ok) {
        const data = await res.json();
        const collection = Array.isArray(data) ? data : data.collection || [];
        const artMap = new Map<number, string>();
        for (const raw of collection) {
          if (raw?.id) {
            const mapped = this.mapRawTrack(raw);
            this.registerTrack(mapped);
            if (mapped.artwork) artMap.set(raw.id, mapped.artwork);
          }
        }
        for (const p of needArtwork) {
          const art = artMap.get((p as any)._firstTrackId);
          if (art) p.artwork = art;
        }
      }
    } catch {}
    return playlists;
  }

  public async getArtistAlbums(userId: number | string, limit = 30, signal?: AbortSignal): Promise<Playlist[]> {
    try {
      const res = await this.fetchWithRetry(this.buildUrl(`/users/${userId}/albums`, { limit }), { signal });
      if (!res.ok) return [];
      const data = await res.json();
      const collection = data.collection || [];
      const albums = collection
        .map((item: any) => item?.playlist || item)
        .filter((p: any) => p?.id && p?.title)
        .map((p: any) => {
          const mapped = this.mapRawPlaylist(p, { fromAlbumEndpoint: true, fallbackArtist: 'Artist' });
          if (!mapped.artwork && Array.isArray(p.tracks) && p.tracks[0]?.id) {
            (mapped as any)._firstTrackId = p.tracks[0].id;
          }
          return mapped;
        });
      return await this.hydrateMissingPlaylistArtwork(albums);
    } catch {
      return [];
    }
  }

  public async getArtistPlaylists(userId: number | string, limit = 30, signal?: AbortSignal): Promise<Playlist[]> {
    try {
      const [playlistsRes, albumsRes] = await Promise.allSettled([
        this.fetchWithRetry(this.buildUrl(`/users/${userId}/playlists`, { limit }), { signal }),
        this.fetchWithRetry(this.buildUrl(`/users/${userId}/albums`, { limit }), { signal }),
      ]);

      const byId = new Map<string, Playlist>();
      const ingest = async (settled: PromiseSettledResult<Response>, fromAlbumEndpoint: boolean) => {
        if (settled.status !== 'fulfilled' || !settled.value.ok) return;
        const data = await settled.value.json();
        for (const item of data.collection || []) {
          const p = item?.playlist || item;
          if (!p?.id || !p?.title) continue;
          const key = String(p.id);
          const mapped = this.mapRawPlaylist(p, { fromAlbumEndpoint, fallbackArtist: 'Artist' });
          if (!mapped.artwork && Array.isArray(p.tracks) && p.tracks[0]?.id) {
            (mapped as any)._firstTrackId = p.tracks[0].id;
          }
          const existing = byId.get(key);
          if (!existing || (fromAlbumEndpoint && !existing.isAlbum)) {
            byId.set(key, mapped);
          }
        }
      };

      await Promise.all([ingest(playlistsRes, false), ingest(albumsRes, true)]);
      return await this.hydrateMissingPlaylistArtwork([...byId.values()]);
    } catch {
      return [];
    }
  }

  private getLocalRepostSet(): Set<number> {
    try {
      const saved = localStorage.getItem(this.accountStorageKey(LOCAL_REPOSTS_KEY));
      return new Set(saved ? JSON.parse(saved) : []);
    } catch {
      return new Set();
    }
  }

  public isTrackReposted(trackId: number): boolean {
    return this.getLocalRepostSet().has(trackId);
  }

  public async toggleRepost(trackOrId: Track | number): Promise<boolean> {
    const trackId = typeof trackOrId === 'number' ? trackOrId : trackOrId.id;
    const track = typeof trackOrId === 'number' ? this.getTrack(trackId) : trackOrId;
    return this.queueMutation(`repost:${trackId}`, async () => {
      const wasReposted = track?.reposted ?? this.isTrackReposted(trackId);
      if (authService.isAuthenticated()) {
        await this.mutate(`/me/track_reposts/${trackId}`, wasReposted ? 'DELETE' : 'PUT');
      }
      const set = this.getLocalRepostSet();
      if (wasReposted) set.delete(trackId);
      else set.add(trackId);
      localStorage.setItem(this.accountStorageKey(LOCAL_REPOSTS_KEY), JSON.stringify([...set]));
      if (track) track.reposted = !wasReposted;
      const registered = this.getTrack(trackId);
      if (registered) registered.reposted = !wasReposted;
      return !wasReposted;
    });
  }

  private getLocalFollowSet(): Set<number> {
    try {
      const saved = localStorage.getItem(this.accountStorageKey(LOCAL_FOLLOWS_KEY));
      return new Set(saved ? JSON.parse(saved) : []);
    } catch {
      return new Set();
    }
  }

  public isArtistFollowed(artistId: number): boolean {
    if (this.getLocalFollowSet().has(artistId)) return true;
    try {
      return Boolean(localStorage.getItem(this.accountStorageKey(`sc_followed_${artistId}`)));
    } catch {
      return false;
    }
  }

  public async toggleFollowArtist(artist: UserProfile): Promise<boolean> {
    return this.queueMutation(`follow:${artist.id}`, async () => {
      const wasFollowed = this.isArtistFollowed(artist.id);
      if (authService.isAuthenticated()) {
        await this.mutate(`/me/followings/${artist.id}`, wasFollowed ? 'DELETE' : 'PUT');
      }
      const set = this.getLocalFollowSet();
      const key = this.accountStorageKey(`sc_followed_${artist.id}`);
      if (wasFollowed) {
        set.delete(artist.id);
        localStorage.removeItem(key);
      } else {
        set.add(artist.id);
        localStorage.setItem(key, JSON.stringify(artist));
      }
      localStorage.setItem(this.accountStorageKey(LOCAL_FOLLOWS_KEY), JSON.stringify([...set]));
      return !wasFollowed;
    });
  }

  public async getFollowingArtists(limit = 40): Promise<UserProfile[]> {
    const localArtists: UserProfile[] = [];
    for (const id of this.getLocalFollowSet()) {
      try {
        const raw = localStorage.getItem(this.accountStorageKey(`sc_followed_${id}`));
        if (raw && raw.startsWith('{')) {
          localArtists.push(JSON.parse(raw));
        }
      } catch {}
    }

    const userId = authService.getSession().user?.id;
    if (!userId && !authService.isAuthenticated()) {
      return localArtists;
    }

    try {
      const endpoint = userId ? `/users/${userId}/followings` : '/me/followings';
      const collection = await this.readPages(this.buildUrl(endpoint, { limit }));
      const map = new Map<number, UserProfile>();
      for (const a of localArtists) map.set(a.id, a);
      for (const u of collection) {
        if (!u?.id) continue;
        map.set(u.id, {
          id: u.id,
          username: u.username || 'Artist',
          avatar_url: u.avatar_url ? u.avatar_url.replace('-large', '-t500x500') : '',
          city: u.city,
          country_code: u.country_code,
          followers_count: u.followers_count,
          followings_count: u.followings_count,
          track_count: u.track_count,
          playlist_count: u.playlist_count,
          permalink_url: u.permalink_url,
          verified: Boolean(u.verified || u.badges?.pro_unlimited || u.badges?.verified),
        });
      }
      return Array.from(map.values());
    } catch {
      return localArtists;
    }
  }

  public isPlaylistLiked(playlistId: number | string): boolean {
    try {
      const saved = localStorage.getItem(this.accountStorageKey(LOCAL_LIKED_PLAYLISTS_KEY));
      const list: Array<number | string> = saved ? JSON.parse(saved) : [];
      return list.includes(playlistId);
    } catch {
      return false;
    }
  }

  public async toggleLikePlaylist(playlistId: number | string): Promise<boolean> {
    return this.queueMutation(`playlist-like:${playlistId}`, async () => {
      const wasLiked = this.isPlaylistLiked(playlistId);
      const isRemote = !String(playlistId).startsWith('custom-');
      if (isRemote && authService.isAuthenticated()) {
        const userId = authService.getSession().user?.id ?? (await this.getCurrentUser())?.id;
        if (!userId) {
          const message = 'Could not verify the SoundCloud account';
          this.notifyNetworkError(message);
          throw new Error(message);
        }
        await this.mutate(`/users/${userId}/playlist_likes/${playlistId}`, wasLiked ? 'DELETE' : 'PUT');
      }
      const key = this.accountStorageKey(LOCAL_LIKED_PLAYLISTS_KEY);
      const list: (number | string)[] = JSON.parse(localStorage.getItem(key) || '[]');
      const updated = list.filter((id) => String(id) !== String(playlistId));
      if (!wasLiked) updated.push(playlistId);
      localStorage.setItem(key, JSON.stringify(updated));
      return !wasLiked;
    });
  }

  public getCustomPlaylists(): Playlist[] {
    try {
      const saved = localStorage.getItem(this.accountStorageKey(LOCAL_PLAYLISTS_KEY));
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  }

  private saveCustomPlaylists(list: Playlist[]): void {
    try {
      localStorage.setItem(this.accountStorageKey(LOCAL_PLAYLISTS_KEY), JSON.stringify(list.map((playlist) => ({
        ...playlist,
        tracks: playlist.tracks.map(({ streamUrl, track_authorization, ...track }) => track),
      }))));
    } catch {}
  }

  public async createCustomPlaylist(title: string, initialTrack?: Track): Promise<Playlist> {
    const cleanTitle = title.trim() || 'Новый плейлист';
    const user = authService.getSession().user;
    let id: number | string = `custom-${crypto.randomUUID()}`;
    if (authService.isAuthenticated()) {
      const response = await this.mutate('/playlists', 'POST', {
        playlist: { title: cleanTitle, sharing: 'private', tracks: initialTrack ? [initialTrack.id] : [] },
      });
      const data = await response.json();
      id = data.id ?? data.playlist?.id;
      if (!id) throw new Error('SoundCloud did not return a playlist ID');
    }
    const timestamp = new Date().toISOString();
    const playlist: Playlist = {
      id,
      title: cleanTitle,
      artist: user?.username || 'Вы',
      artwork: initialTrack?.artwork || '',
      updatedDaysAgo: 0,
      created_at: timestamp,
      updated_at: timestamp,
      tracks: initialTrack ? [initialTrack] : [],
    };
    this.saveCustomPlaylists([playlist, ...this.getCustomPlaylists()]);
    this.responseCache.clear();
    return playlist;
  }

  public async addTrackToCustomPlaylist(playlistId: number | string, track: Track): Promise<boolean> {
    return this.queueMutation(`playlist:${playlistId}`, async () => {
      const target = this.getCustomPlaylists().find((playlist) => String(playlist.id) === String(playlistId));
      if (!target) return false;
      if (String(target.id).startsWith('custom-')) {
        if (target.tracks.some((entry) => entry.id === track.id)) return true;
      } else {
        const response = this.requireOk(await this.fetchWithRetry(this.buildUrl(`/playlists/${target.id}`)));
        const data = await response.json();
        if (!Array.isArray(data.tracks)) throw new Error('Could not read the SoundCloud playlist');
        const ids = data.tracks.map((entry: any) => entry?.id ?? entry);
        if (ids.some((id: unknown) => String(id) === String(track.id))) return true;
        await this.mutate(`/playlists/${target.id}`, 'PUT', { playlist: { tracks: [...ids, track.id] } });
      }
      const latest = this.getCustomPlaylists();
      const stored = latest.find((playlist) => String(playlist.id) === String(playlistId));
      if (!stored) return false;
      if (!stored.tracks.some((entry) => entry.id === track.id)) stored.tracks.push(track);
      if (!stored.artwork) stored.artwork = track.artwork;
      stored.updated_at = new Date().toISOString();
      this.saveCustomPlaylists(latest);
      this.responseCache.clear();
      return true;
    });
  }

  public async getStreamPaginated(
    cursor?: string,
    limit: number = 25,
    signal?: AbortSignal
  ): Promise<PaginatedResult<StreamFeedItem>> {
    const firstPage = this.buildUrl('/stream', { limit });
    const targetUrl = cursor ? this.pageUrl(cursor, firstPage) : firstPage;
    const res = this.requireOk(await this.fetchWithRetry(targetUrl, { signal }));
    const data = await res.json();
    const collection = data.collection || [];
    const localLikes = new Set(this.getLocalLikes().map((t) => t.id));
    const items: StreamFeedItem[] = [];

    for (const rawItem of collection) {
      const typeStr = String(rawItem.type || '');
      const isRepost = typeStr.includes('repost');
      const origin = rawItem.origin;
      const rawTrack = rawItem.track || (origin && (origin.kind === 'track' || origin.media) ? origin : null);
      const rawPlaylist = rawItem.playlist || (origin && (origin.kind === 'playlist' || Array.isArray(origin.tracks)) ? origin : null);

      if (rawTrack && rawTrack.id) {
        const track = this.mapRawTrack(rawTrack);
        if (localLikes.has(track.id)) track.liked = true;
        this.registerTrack(track);
        items.push({
          id: `${typeStr}-${track.id}-${rawItem.created_at || ''}`,
          type: isRepost ? 'repost' : 'track',
          createdAt: rawItem.created_at || track.created_at || '',
          actorName: rawItem.user?.username || track.artist,
          actorAvatar: rawItem.user?.avatar_url || track.user?.avatar_url,
          actorId: rawItem.user?.id || track.artistId,
          track,
        });
      } else if (rawPlaylist && rawPlaylist.id) {
        const tracks = await this.resolvePlaylistTracks((rawPlaylist.tracks || []).slice(0, 10));
        const mapped = this.mapRawPlaylist(rawPlaylist, { fallbackArtist: 'SoundCloud' });
        const playlist: Playlist = {
          ...mapped,
          artwork: mapped.artwork || tracks[0]?.artwork || '',
          tracks,
        };
        items.push({
          id: `playlist-${playlist.id}-${rawItem.created_at || ''}`,
          type: 'playlist',
          createdAt: rawItem.created_at || '',
          actorName: rawItem.user?.username || playlist.artist,
          actorAvatar: rawItem.user?.avatar_url,
          actorId: rawItem.user?.id,
          playlist,
        });
      }
    }

    return {
      items,
      nextCursor: this.nextPage(data, targetUrl),
    };
  }

  public async searchAll(
    query: string,
    kind: 'all' | 'tracks' | 'playlists' | 'users',
    cursor?: string,
    limit: number = 30,
    signal?: AbortSignal
  ): Promise<{
    tracks: Track[];
    playlists: Playlist[];
    users: UserProfile[];
    nextCursor?: string;
  }> {
    const trimmed = query.trim();
    if (!trimmed) return { tracks: [], playlists: [], users: [] };

    const endpoint =
      kind === 'tracks'
        ? '/search/tracks'
        : kind === 'playlists'
        ? '/search/playlists'
        : kind === 'users'
        ? '/search/users'
        : '/search';

    const firstPage = this.buildUrl(endpoint, { q: trimmed, limit });
    const targetUrl = cursor ? this.pageUrl(cursor, firstPage) : firstPage;
    const res = this.requireOk(await this.fetchWithRetry(targetUrl, { signal }));
    const data = await res.json();
    const collection = data.collection || [];
    const localLikes = new Set(this.getLocalLikes().map((t) => t.id));

    const tracks: Track[] = [];
    const playlists: Playlist[] = [];
    const users: UserProfile[] = [];

    for (const item of collection) {
      const itemKind = item.kind || (kind === 'tracks' ? 'track' : kind === 'playlists' ? 'playlist' : 'user');
      if (itemKind === 'track' || item.media) {
        const tr = this.mapRawTrack(item);
        if (localLikes.has(tr.id)) tr.liked = true;
        this.registerTrack(tr);
        tracks.push(tr);
      } else if (itemKind === 'playlist' || Array.isArray(item.tracks)) {
        playlists.push(this.mapRawPlaylist(item, { fallbackArtist: 'SoundCloud' }));
      } else if (itemKind === 'user' || item.username) {
        users.push(this.mapUserProfile(item));
      }
    }

    return {
      tracks,
      playlists,
      users,
      nextCursor: this.nextPage(data, targetUrl),
    };
  }
}

export const soundcloudApi = SoundCloudApi.getInstance();
