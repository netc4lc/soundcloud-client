import { Track, Playlist, UserProfile, Comment, MixedSection, MixedSectionItem, StreamFeedItem, PaginatedResult } from '@/types';
import { authService } from './auth';

const API_BASE = 'https://api-v2.soundcloud.com';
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

export class SoundCloudApi {
  private static instance: SoundCloudApi;
  private trackRegistry: Map<number, Track> = new Map();
  private streamUrlCache: Map<number, { url: string; candidates: StreamCandidate[]; ts: number }> = new Map();
  private likeListeners: Set<(trackId: number, isLiked: boolean) => void> = new Set();
  private networkErrorListeners: Set<(err: string) => void> = new Set();
  private responseCache: Map<string, { data: any; expiresAt: number }> = new Map();

  private constructor() {
    if (typeof window !== 'undefined' && window.electronAPI?.onNetworkStatusChanged) {
      window.electronAPI.onNetworkStatusChanged(() => {
        this.invalidateNetworkCaches();
      });
    }
  }

  public invalidateNetworkCaches(): void {
    this.streamUrlCache.clear();
    for (const track of this.trackRegistry.values()) {
      delete (track as any).streamUrl;
    }
  }

  public subscribeNetworkErrors(listener: (err: string) => void): () => void {
    this.networkErrorListeners.add(listener);
    return () => this.networkErrorListeners.delete(listener);
  }

  private notifyNetworkError(msg: string): void {
    for (const listener of this.networkErrorListeners) {
      try {
        listener(msg);
      } catch {}
    }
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
    this.responseCache.set(key, { data, expiresAt: Date.now() + ttlMs });
  }

  private async fetchViaMainBridge(url: string, init?: RequestInit): Promise<Response | null> {
    if (typeof window === 'undefined' || !window.electronAPI?.apiFetch) return null;
    try {
      const headers = { ...this.getHeaders(), ...((init?.headers as Record<string, string>) || {}) };
      const res = await window.electronAPI.apiFetch({
        url,
        method: init?.method || 'GET',
        headers,
        body: typeof init?.body === 'string' ? init.body : undefined,
        timeoutMs: 6500,
      });
      if (res.status === 0) return null;
      return new Response(res.body, {
        status: res.status,
        statusText: res.statusText,
        headers: { 'Content-Type': 'application/json' },
      });
    } catch {
      return null;
    }
  }

  private async fetchWithRetry(url: string, init?: RequestInit, retries: number = 2, refreshClientId = true): Promise<Response> {
    let lastError: any = null;
    let currentUrl = url;
    let refreshedClientId = false;

    for (let attempt = 0; attempt < retries; attempt++) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 6000);
        let res: Response;
        try {
          res = await fetch(currentUrl, {
            ...init,
            signal: controller.signal,
            headers: { ...this.getHeaders(), ...((init?.headers as Record<string, string>) || {}) },
          });
        } finally {
          clearTimeout(timeoutId);
        }

        if (res.status === 401 && refreshClientId && !refreshedClientId) {
          refreshedClientId = true;
          await authService.refreshClientId(true);
          try {
            const newUrl = new URL(currentUrl);
            newUrl.searchParams.set('client_id', authService.getClientId());
            currentUrl = newUrl.toString();
            attempt--;
            continue;
          } catch {}
        }

        if (res.ok || res.status === 404 || res.status === 401 || res.status === 403) {
          return res;
        }
        lastError = new Error(`HTTP ${res.status}`);
      } catch (err: any) {
        lastError = err;

        const bridgeRes = await this.fetchViaMainBridge(currentUrl, init);
        if (bridgeRes) {
          if (bridgeRes.status === 401 && refreshClientId && !refreshedClientId) {
            refreshedClientId = true;
            await authService.refreshClientId(true);
            try {
              const newUrl = new URL(currentUrl);
              newUrl.searchParams.set('client_id', authService.getClientId());
              currentUrl = newUrl.toString();
              attempt--;
              continue;
            } catch {}
          }
          return bridgeRes;
        }
      }

      if (attempt < retries - 1) {
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
      }
    }

    if (typeof window !== 'undefined' && window.electronAPI?.refreshNetworkRoute) {
      window.electronAPI.refreshNetworkRoute().catch(() => {});
    }
    const errMsg = lastError?.message || 'Network request failed';
    this.notifyNetworkError(errMsg);
    throw lastError || new Error(errMsg);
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
      let user = this.mapUserProfile(data);
      if (!user.header_image_url && user.id) {
        const full = await this.getArtistById(user.id);
        if (full) {
          user = { ...user, ...full, header_image_url: full.header_image_url || user.header_image_url };
        }
      }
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
        return { valid: true, unauthorized: false, user: null };
      }
      const data = await res.json();
      let user = this.mapUserProfile(data);
      if (!credentials && !user.header_image_url && user.id) {
        const full = await this.getArtistById(user.id);
        if (full) {
          user = { ...user, ...full, header_image_url: full.header_image_url || user.header_image_url };
        }
      }
      return { valid: true, unauthorized: false, user };
    } catch {
      return { valid: true, unauthorized: false, user: null };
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
  ): Promise<{ candidate: StreamCandidate | null; nextOffset: number; total: number }> {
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
        if (trackRes.ok) {
          const trackData = await trackRes.json();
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
        if (!res.ok) continue;

        const data = await res.json();
        const streamUrl = data.url || null;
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
    return this.getTopCharts();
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

      if (!res.ok) return [];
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
        this.setCachedData(cacheKey, sections, 120000);
      }
      return sections;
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
      const res = await this.fetchWithRetry(this.buildUrl('/me/play-history/tracks', { limit: 40 }));
      if (!res.ok) return [];
      const data = await res.json();
      const collection = data.collection || [];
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
      const res = await this.fetchWithRetry(this.buildUrl(`/users/${userId}/likes`, { limit: 50 }));
      let remoteLikes: Track[] = [];
      if (res.ok) {
        const data = await res.json();
        const collection = data.collection || [];
        remoteLikes = collection.map((item: any) => this.mapRawTrack(item.track || item));
      }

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
      const saved = localStorage.getItem(LOCAL_LIKES_KEY);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  }

  public isTrackLiked(trackId: number): boolean {
    const likes = this.getLocalLikes();
    return likes.some((t) => t.id === trackId);
  }

  public toggleLocalLike(trackOrId: Track | number): boolean {
    let track: Track | undefined;
    if (typeof trackOrId === 'number') {
      track = this.trackRegistry.get(trackOrId);
    } else {
      track = trackOrId;
      this.registerTrack(track);
    }

    if (!track) return false;

    const likes = this.getLocalLikes();
    const idx = likes.findIndex((t) => t.id === track!.id);
    let isNowLiked = false;

    if (idx >= 0) {
      likes.splice(idx, 1);
      isNowLiked = false;
    } else {
      likes.unshift({ ...track, liked: true });
      isNowLiked = true;
    }

    track.liked = isNowLiked;
    this.registerTrack(track);
    localStorage.setItem(LOCAL_LIKES_KEY, JSON.stringify(likes));
    this.notifyLikes(track.id, isNowLiked);

    const session = authService.getSession();
    const userId = session.user?.id;
    if (userId) {
      const method = isNowLiked ? 'PUT' : 'DELETE';
      fetch(this.buildUrl(`/users/${userId}/track_likes/${track.id}`), {
        method,
        headers: this.getHeaders(),
      }).catch(() => {});
    }

    return isNowLiked;
  }

  public async resolvePlaylistTracks(rawTracks: any[]): Promise<Track[]> {
    if (!rawTracks || rawTracks.length === 0) return [];

    const fullTracks: Track[] = [];
    const stubIds: number[] = [];

    for (const raw of rawTracks) {
      if (raw.title && raw.media) {
        const t = this.mapRawTrack(raw);
        fullTracks.push(t);
        this.registerTrack(t);
      } else if (raw.id) {
        stubIds.push(raw.id);
      }
    }

    if (stubIds.length > 0) {
      const chunkSize = 30;
      for (let i = 0; i < stubIds.length; i += chunkSize) {
        const slice = stubIds.slice(i, i + chunkSize);
        try {
          const res = await this.fetchWithRetry(this.buildUrl('/tracks', { ids: slice.join(',') }));
          if (res.ok) {
            const fetched = await res.json();
            if (Array.isArray(fetched)) {
              for (const item of fetched) {
                const t = this.mapRawTrack(item);
                fullTracks.push(t);
                this.registerTrack(t);
              }
            }
          }
        } catch {}
      }
    }

    const localLikes = this.getLocalLikes();
    const likedSet = new Set(localLikes.map((t) => t.id));
    for (const t of fullTracks) {
      if (likedSet.has(t.id)) {
        t.liked = true;
      }
    }

    return fullTracks;
  }

  private normalizeTitleKey(title: string): string {
    return (title || '')
      .toLowerCase()
      .replace(/^(related\s+tracks\s*:?|stations?\s+based\s+on\s*:?|station\s*:?|track\s+station\s*:?|playlist\s*:?)/i, '')
      .replace(/[^a-z0-9а-яё]/gi, '')
      .trim();
  }

  public async getUserPlaylists(forceRefresh: boolean = false): Promise<Playlist[]> {
    let session = authService.getSession();
    let userId = session.user?.id;
    if (!userId && authService.isAuthenticated()) {
      const current = await this.getCurrentUser();
      userId = current?.id;
      session = authService.getSession();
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

    if (userId) {
      try {
        const res = await this.fetchWithRetry(this.buildUrl(`/users/${userId}/playlists`, { limit: 30 }));
        if (res.ok) {
          const data = await res.json();
          const collection = data.collection || [];
          for (const item of collection) {
            const p = item.playlist || item;
            if (!p || !p.title) continue;
            const norm = this.normalizeTitleKey(p.title);
            if (seenIds.has(p.id) || (norm && seenTitles.has(norm))) continue;

            const resolvedTracks = await this.resolvePlaylistTracks(p.tracks || []);
            const fallbackArtwork = resolvedTracks.length > 0 ? resolvedTracks[0].artwork : (p.artwork_url || p.user?.avatar_url || '');

            seenIds.add(p.id);
            if (norm) seenTitles.add(norm);

            playlists.push({
              id: p.id,
              title: p.title,
              artist: p.user?.username || session.user?.username || 'You',
              artwork: p.artwork_url || fallbackArtwork,
              updatedDaysAgo: this.daysAgo(p.last_modified || p.created_at),
              created_at: p.created_at,
              updated_at: p.last_modified || p.updated_at,
              tracks: resolvedTracks,
            });
          }
        }
      } catch {}
    }

    const featured = await this.getFeaturedPlaylists(forceRefresh);
    for (const f of featured) {
      const norm = this.normalizeTitleKey(f.title);
      if (!seenIds.has(f.id) && (!norm || !seenTitles.has(norm))) {
        seenIds.add(f.id);
        if (norm) seenTitles.add(norm);
        playlists.push(f);
      }
    }

    return playlists;
  }

  public async getPlaylistDetails(playlistId: number | string): Promise<Playlist | null> {
    const custom = this.getCustomPlaylists().find((p) => String(p.id) === String(playlistId));
    if (custom) return custom;
    try {
      const res = await this.fetchWithRetry(this.buildUrl(`/playlists/${playlistId}`));
      if (!res.ok) return null;
      const p = await res.json();
      const resolvedTracks = await this.resolvePlaylistTracks(p.tracks || []);
      const fallbackArtwork = resolvedTracks.length > 0 ? resolvedTracks[0].artwork : '';
      return {
        id: p.id,
        title: p.title || 'SoundCloud Playlist',
        artist: p.user?.username === 'New!' ? 'SoundCloud Curated' : (p.user?.username || 'SoundCloud Curated'),
        artwork: p.artwork_url || fallbackArtwork || p.user?.avatar_url || '',
        updatedDaysAgo: this.daysAgo(p.last_modified || p.created_at),
        created_at: p.created_at,
        updated_at: p.last_modified || p.updated_at,
        tracks: resolvedTracks,
      };
    } catch {
      return null;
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
            if (!item) continue;
            if (item.kind === 'track') continue;

            const title = item.title || item.name;
            if (!title) continue;

            const fallbackArtwork =
              item.artwork_url ||
              item.user?.avatar_url ||
              (item.tracks?.[0]?.artwork_url) ||
              '';

            const resolvedTracks = item.tracks
              ? await this.resolvePlaylistTracks(item.tracks.slice(0, 35))
              : [];

            const p: Playlist = {
              id: item.id || item.urn,
              title: title,
              artist: item.user?.username || section.title || 'SoundCloud Curated',
              artwork: fallbackArtwork || (resolvedTracks[0]?.artwork ?? ''),
              updatedDaysAgo: this.daysAgo(item.last_modified || item.created_at),
              created_at: item.created_at,
              updated_at: item.last_modified || item.updated_at,
              tracks: resolvedTracks,
            };

            addPlaylistIfUnique(p);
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
      for (const q of curatedQueries) {
        try {
          const res = await this.fetchWithRetry(this.buildUrl('/search/playlists', { q, limit: 3 }));
          if (res.ok) {
            const data = await res.json();
            for (const item of data.collection || []) {
              const p = item.playlist || item;
              if (p && p.title && p.tracks && p.tracks.length > 0) {
                const resolvedTracks = await this.resolvePlaylistTracks(p.tracks.slice(0, 25));
                if (resolvedTracks.length > 0) {
                  const entry: Playlist = {
                    id: p.id,
                    title: p.title,
                    artist: p.user?.username || 'SoundCloud Curated',
                    artwork: p.artwork_url || resolvedTracks[0]?.artwork || '',
                    updatedDaysAgo: this.daysAgo(p.last_modified || p.created_at),
                    created_at: p.created_at,
                    updated_at: p.last_modified || p.updated_at,
                    tracks: resolvedTracks,
                  };
                  addPlaylistIfUnique(entry);
                }
              }
            }
          }
        } catch {}
      }
    }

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

  public async getTrackComments(trackId: number): Promise<Comment[]> {
    const localKey = `sc_comments_${trackId}`;
    let localComments: Comment[] = [];
    try {
      const stored = localStorage.getItem(localKey);
      if (stored) localComments = JSON.parse(stored);
    } catch {}

    try {
      const res = await this.fetchWithRetry(
        this.buildUrl(`/tracks/${trackId}/comments`, { threaded: 0, filter_replies: 0, limit: 40 })
      );
      let remoteComments: Comment[] = [];
      if (res.ok) {
        const data = await res.json();
        const collection = data.collection || [];
        remoteComments = collection.map((c: any) => ({
          id: c.id,
          body: c.body,
          timestamp: c.timestamp,
          created_at: c.created_at,
          user: {
            id: c.user?.id,
            username: c.user?.username || 'User',
            avatar_url: c.user?.avatar_url || 'https://a1.sndcdn.com/images/default_avatar_large.png',
          },
        }));
      }

      const map = new Map<number, Comment>();
      for (const c of localComments) map.set(c.id, c);
      for (const c of remoteComments) map.set(c.id, c);
      const all = Array.from(map.values());
      all.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
      return all;
    } catch {
      return localComments;
    }
  }

  public async postTrackComment(trackId: number, body: string, timestampMs: number): Promise<Comment | null> {
    if (!body.trim()) return null;
    const session = authService.getSession();
    const user = session.user;

    const newComment: Comment = {
      id: Date.now(),
      body: body.trim(),
      timestamp: Math.round(timestampMs),
      created_at: new Date().toISOString(),
      user: {
        id: user?.id || Date.now(),
        username: user?.username || 'You',
        avatar_url: user?.avatar_url || '',
      },
    };

    const localKey = `sc_comments_${trackId}`;
    try {
      const stored = localStorage.getItem(localKey);
      const list: Comment[] = stored ? JSON.parse(stored) : [];
      list.unshift(newComment);
      localStorage.setItem(localKey, JSON.stringify(list));
    } catch {}

    fetch(this.buildUrl(`/tracks/${trackId}/comments`), {
      method: 'POST',
      headers: {
        ...this.getHeaders(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        comment: {
          body: body.trim(),
          timestamp: Math.round(timestampMs),
        },
      }),
    }).catch(() => {});

    return newComment;
  }

  public async fetchWaveformData(waveformUrl: string): Promise<number[]> {
    try {
      const res = await fetch(waveformUrl);
      if (!res.ok) return [];
      const data = await res.json();
      const samples = data.samples || [];
      if (samples.length === 0) return [];

      const barsCount = 76;
      const step = Math.floor(samples.length / barsCount);
      const bars: number[] = [];
      const maxSample = Math.max(...samples, 1);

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

  public async getArtistById(userId: number | string): Promise<UserProfile | null> {
    try {
      const res = await this.fetchWithRetry(this.buildUrl(`/users/${userId}`));
      if (!res.ok) return null;
      const data = await res.json();
      return this.mapUserProfile(data);
    } catch {
      return null;
    }
  }

  public async getArtistByName(artistName: string): Promise<UserProfile | null> {
    const trimmed = artistName.trim();
    if (!trimmed) return null;

    try {
      const res = await this.fetchWithRetry(this.buildUrl('/search/users', { q: trimmed, limit: 5 }));
      if (!res.ok) return null;
      const data = await res.json();
      const collection = data.collection || [];
      if (collection.length === 0) return null;

      const exact = collection.find(
        (u: any) => u.username?.toLowerCase() === trimmed.toLowerCase()
      ) || collection[0];

      return this.getArtistById(exact.id);
    } catch {
      return null;
    }
  }

  public async getArtistTracks(userId: number | string, limit = 50): Promise<Track[]> {
    try {
      const res = await this.fetchWithRetry(this.buildUrl(`/users/${userId}/tracks`, { limit }));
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

  public async getArtistPlaylists(userId: number | string, limit = 20): Promise<Playlist[]> {
    try {
      const res = await this.fetchWithRetry(this.buildUrl(`/users/${userId}/playlists`, { limit }));
      if (!res.ok) return [];
      const data = await res.json();
      const collection = data.collection || [];
      const playlists: Playlist[] = [];

      for (const item of collection) {
        const p = item.playlist || item;
        const resolvedTracks = await this.resolvePlaylistTracks(p.tracks || []);
        const fallbackArtwork = resolvedTracks.length > 0 ? resolvedTracks[0].artwork : '';
        playlists.push({
          id: p.id,
          title: p.title,
          artist: p.user?.username || 'Artist',
          artwork: p.artwork_url || fallbackArtwork || p.user?.avatar_url || '',
          updatedDaysAgo: this.daysAgo(p.last_modified || p.created_at),
          created_at: p.created_at,
          updated_at: p.last_modified || p.updated_at,
          tracks: resolvedTracks,
        });
      }
      return playlists;
    } catch {
      return [];
    }
  }

  private getLocalRepostSet(): Set<number> {
    try {
      const saved = localStorage.getItem(LOCAL_REPOSTS_KEY);
      return new Set(saved ? JSON.parse(saved) : []);
    } catch {
      return new Set();
    }
  }

  public isTrackReposted(trackId: number): boolean {
    return this.getLocalRepostSet().has(trackId);
  }

  public toggleRepost(trackOrId: Track | number): boolean {
    const track = typeof trackOrId === 'number' ? this.trackRegistry.get(trackOrId) : trackOrId;
    const trackId = typeof trackOrId === 'number' ? trackOrId : trackOrId.id;
    const set = this.getLocalRepostSet();
    const isNow = !set.has(trackId);
    if (isNow) set.add(trackId);
    else set.delete(trackId);
    try {
      localStorage.setItem(LOCAL_REPOSTS_KEY, JSON.stringify(Array.from(set)));
    } catch {}
    if (track) {
      track.reposted = isNow;
      this.registerTrack(track);
    }
    if (authService.isAuthenticated()) {
      fetch(this.buildUrl(`/me/track_reposts/${trackId}`), {
        method: isNow ? 'PUT' : 'DELETE',
        headers: this.getHeaders(),
      }).catch(() => {});
    }
    return isNow;
  }

  private getLocalFollowSet(): Set<number> {
    try {
      const saved = localStorage.getItem(LOCAL_FOLLOWS_KEY);
      return new Set(saved ? JSON.parse(saved) : []);
    } catch {
      return new Set();
    }
  }

  public isArtistFollowed(artistId: number): boolean {
    if (this.getLocalFollowSet().has(artistId)) return true;
    try {
      return Boolean(localStorage.getItem(`sc_followed_${artistId}`));
    } catch {
      return false;
    }
  }

  public toggleFollowArtist(artist: UserProfile): boolean {
    const set = this.getLocalFollowSet();
    const isNow = !this.isArtistFollowed(artist.id);
    if (isNow) {
      set.add(artist.id);
      try {
        localStorage.setItem(`sc_followed_${artist.id}`, JSON.stringify(artist));
      } catch {}
    } else {
      set.delete(artist.id);
      try {
        localStorage.removeItem(`sc_followed_${artist.id}`);
      } catch {}
    }
    try {
      localStorage.setItem(LOCAL_FOLLOWS_KEY, JSON.stringify(Array.from(set)));
    } catch {}

    if (authService.isAuthenticated()) {
      fetch(this.buildUrl(`/me/followings/${artist.id}`), {
        method: isNow ? 'PUT' : 'DELETE',
        headers: this.getHeaders(),
      }).catch(() => {});
    }
    return isNow;
  }

  public async getFollowingArtists(limit = 40): Promise<UserProfile[]> {
    const localArtists: UserProfile[] = [];
    for (const id of this.getLocalFollowSet()) {
      try {
        const raw = localStorage.getItem(`sc_followed_${id}`);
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
      const res = await this.fetchWithRetry(this.buildUrl(endpoint, { limit }));
      if (!res.ok) return localArtists;
      const data = await res.json();
      const map = new Map<number, UserProfile>();
      for (const a of localArtists) map.set(a.id, a);
      for (const u of data.collection || []) {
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
      const saved = localStorage.getItem(LOCAL_LIKED_PLAYLISTS_KEY);
      const list: Array<number | string> = saved ? JSON.parse(saved) : [];
      return list.includes(playlistId);
    } catch {
      return false;
    }
  }

  public toggleLikePlaylist(playlistId: number | string): boolean {
    let list: Array<number | string> = [];
    try {
      const saved = localStorage.getItem(LOCAL_LIKED_PLAYLISTS_KEY);
      if (saved) list = JSON.parse(saved);
    } catch {}
    const idx = list.indexOf(playlistId);
    const isNow = idx === -1;
    if (isNow) list.unshift(playlistId);
    else list.splice(idx, 1);
    try {
      localStorage.setItem(LOCAL_LIKED_PLAYLISTS_KEY, JSON.stringify(list));
    } catch {}

    const userId = authService.getSession().user?.id;
    if (userId && typeof playlistId === 'number') {
      fetch(this.buildUrl(`/users/${userId}/playlist_likes/${playlistId}`), {
        method: isNow ? 'PUT' : 'DELETE',
        headers: this.getHeaders(),
      }).catch(() => {});
    }
    return isNow;
  }

  public getCustomPlaylists(): Playlist[] {
    try {
      const saved = localStorage.getItem(LOCAL_PLAYLISTS_KEY);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  }

  private saveCustomPlaylists(list: Playlist[]): void {
    try {
      localStorage.setItem(LOCAL_PLAYLISTS_KEY, JSON.stringify(list));
    } catch {}
  }

  public createCustomPlaylist(title: string, initialTrack?: Track): Playlist {
    const cleanTitle = title.trim() || 'Новый плейлист';
    const user = authService.getSession().user;
    const newPlaylist: Playlist = {
      id: `custom-${Date.now()}`,
      title: cleanTitle,
      artist: user?.username || 'Вы',
      artwork: initialTrack?.artwork || '',
      updatedDaysAgo: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      tracks: initialTrack ? [initialTrack] : [],
    };
    const existing = this.getCustomPlaylists();
    existing.unshift(newPlaylist);
    this.saveCustomPlaylists(existing);

    if (authService.isAuthenticated()) {
      fetch(this.buildUrl('/playlists'), {
        method: 'POST',
        headers: { ...this.getHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          playlist: {
            title: cleanTitle,
            sharing: 'public',
            tracks: initialTrack ? [initialTrack.id] : [],
          },
        }),
      }).catch(() => {});
    }
    return newPlaylist;
  }

  public addTrackToCustomPlaylist(playlistId: number | string, track: Track): boolean {
    const list = this.getCustomPlaylists();
    const target = list.find((p) => p.id === playlistId);
    if (!target) return false;
    if (!target.tracks.some((t) => t.id === track.id)) {
      target.tracks.push(track);
      if (!target.artwork && track.artwork) target.artwork = track.artwork;
      target.updated_at = new Date().toISOString();
      this.saveCustomPlaylists(list);
    }
    return true;
  }

  public async getStreamPaginated(
    cursor?: string,
    limit: number = 25
  ): Promise<PaginatedResult<StreamFeedItem>> {
    const targetUrl = cursor
      ? (() => {
          const u = new URL(cursor);
          u.searchParams.set('client_id', authService.getClientId());
          return u.toString();
        })()
      : this.buildUrl('/stream', { limit });

    try {
      const res = await this.fetchWithRetry(targetUrl);
      if (!res.ok) return { items: [] };
      const data = await res.json();
      const collection = data.collection || [];
      const localLikes = new Set(this.getLocalLikes().map((t) => t.id));
      const items: StreamFeedItem[] = [];

      for (const rawItem of collection) {
        const typeStr = String(rawItem.type || '');
        const isRepost = typeStr.includes('repost');
        const rawTrack = rawItem.track;
        const rawPlaylist = rawItem.playlist;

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
          const playlist: Playlist = {
            id: rawPlaylist.id,
            title: rawPlaylist.title || 'Playlist',
            artist: rawPlaylist.user?.username || 'SoundCloud',
            artwork: rawPlaylist.artwork_url || tracks[0]?.artwork || rawPlaylist.user?.avatar_url || '',
            updatedDaysAgo: this.daysAgo(rawPlaylist.last_modified || rawPlaylist.created_at),
            created_at: rawPlaylist.created_at,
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
        nextCursor: data.next_href || undefined,
      };
    } catch {
      return { items: [] };
    }
  }

  public async searchAll(
    query: string,
    kind: 'all' | 'tracks' | 'playlists' | 'users',
    cursor?: string,
    limit: number = 30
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

    const targetUrl = cursor
      ? (() => {
          const u = new URL(cursor);
          u.searchParams.set('client_id', authService.getClientId());
          return u.toString();
        })()
      : this.buildUrl(endpoint, { q: trimmed, limit });

    const res = await this.fetchWithRetry(targetUrl);
    if (!res.ok) return { tracks: [], playlists: [], users: [] };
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
      } else if (itemKind === 'playlist' || item.tracks || item.track_count !== undefined) {
        const resolved = item.tracks ? await this.resolvePlaylistTracks(item.tracks.slice(0, 12)) : [];
        playlists.push({
          id: item.id,
          title: item.title || 'Playlist',
          artist: item.user?.username || 'SoundCloud',
          artwork: item.artwork_url || resolved[0]?.artwork || item.user?.avatar_url || '',
          updatedDaysAgo: this.daysAgo(item.last_modified || item.created_at),
          created_at: item.created_at,
          tracks: resolved,
        });
      } else if (itemKind === 'user' || item.username) {
        users.push({
          id: item.id,
          username: item.username || 'User',
          avatar_url: item.avatar_url ? item.avatar_url.replace('-large', '-t500x500') : '',
          city: item.city,
          country_code: item.country_code,
          followers_count: item.followers_count,
          followings_count: item.followings_count,
          track_count: item.track_count,
          playlist_count: item.playlist_count,
          permalink_url: item.permalink_url,
          verified: Boolean(item.verified || item.badges?.pro_unlimited || item.badges?.verified),
        });
      }
    }

    return {
      tracks,
      playlists,
      users,
      nextCursor: data.next_href || undefined,
    };
  }
}

export const soundcloudApi = SoundCloudApi.getInstance();
