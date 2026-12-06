import { AuthSession, UserProfile } from '@/types';

const STORAGE_KEY = 'sc_auth_session';
export const DEFAULT_CLIENT_ID = 'QhVEWrrJKvW4uSU5u5EoI0FTXYUGzy5k';

export class AuthService {
  private static instance: AuthService;
  private session: AuthSession | null = null;
  private listeners: Set<(session: AuthSession) => void> = new Set();
  private sessionExpiredListeners: Set<() => void> = new Set();
  private refreshingPromise: Promise<string> | null = null;
  private refreshingOAuthPromise: Promise<string | null> | null = null;
  private lastOAuthRefreshFailureAt = 0;
  private lastFailedStaleToken = '';
  private readyPromise: Promise<void>;
  private storageTask: Promise<unknown> = Promise.resolve();

  private constructor() {
    this.loadSession();
    this.readyPromise = this.initAutoSync();
  }

  public static getInstance(): AuthService {
    if (!AuthService.instance) {
      AuthService.instance = new AuthService();
    }
    return AuthService.instance;
  }

  public whenReady(): Promise<void> {
    return this.readyPromise;
  }

  private loadSession(): void {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        this.session = {
          oauthToken: typeof parsed?.oauthToken === 'string' ? parsed.oauthToken : '',
          clientId: parsed?.clientId || DEFAULT_CLIENT_ID,
          user: parsed?.user,
        };
        return;
      }
    } catch {}
    this.session = {
      oauthToken: '',
      clientId: DEFAULT_CLIENT_ID,
    };
  }

  private persistSession(): Promise<unknown> {
    if (!this.session) return Promise.resolve();
    const snapshot = { ...this.session };
    const bridge = typeof window === 'undefined' ? undefined : window.electronAPI;
    if (bridge?.saveAuthSession) {
      this.storageTask = this.storageTask.catch(() => {}).then(async () => {
        try { await bridge.saveAuthSession!(snapshot); }
        finally { this.removeLegacySession(); }
      });
      this.storageTask.catch(() => {});
    } else {
      this.removeLegacySession();
    }
    this.notify();
    return this.storageTask;
  }

  private removeLegacySession(): void {
    try { localStorage.removeItem(STORAGE_KEY); } catch {}
  }

  private notify(): void {
    if (!this.session) return;
    for (const cb of this.listeners) {
      try {
        cb(this.session);
      } catch {}
    }
  }

  public subscribe(cb: (session: AuthSession) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  public subscribeSessionExpired(cb: () => void): () => void {
    this.sessionExpiredListeners.add(cb);
    return () => {
      this.sessionExpiredListeners.delete(cb);
    };
  }

  private notifySessionExpired(): void {
    for (const cb of this.sessionExpiredListeners) {
      try {
        cb();
      } catch {}
    }
  }

  private async initAutoSync(): Promise<void> {
    if (typeof window === 'undefined') return;

    const previous = this.session;
    const bridge = window.electronAPI;
    if (bridge?.loadAuthSession) {
      try {
        const saved = await bridge.loadAuthSession();
        if (this.session !== previous) return;
        if (saved?.oauthToken) {
          this.session = saved;
          this.removeLegacySession();
          this.notify();
        } else if (this.isAuthenticated()) {
          await this.persistSession();
        } else if (bridge.syncSession) {
          const synced = await bridge.syncSession().catch(() => null);
          if (this.session === previous && synced?.success && synced.token) {
            this.session = {
              oauthToken: synced.token,
              clientId: synced.clientId || this.getClientId(),
            };
            await this.persistSession();
          }
        }
      } catch {
        this.removeLegacySession();
      }
    } else {
      this.removeLegacySession();
    }

    if (!this.isAuthenticated()) void this.refreshClientId().catch(() => {});
  }

  public async refreshOAuthSession(staleToken?: string): Promise<string | null> {
    if (this.refreshingOAuthPromise) {
      return this.refreshingOAuthPromise;
    }

    const failedToken = staleToken ?? this.getOAuthToken();
    if (
      failedToken &&
      failedToken === this.lastFailedStaleToken &&
      Date.now() - this.lastOAuthRefreshFailureAt < 15_000
    ) {
      return null;
    }

    const bridge = typeof window === 'undefined' ? undefined : window.electronAPI;
    const refreshFn = bridge?.refreshSession ?? bridge?.syncSession;
    if (!refreshFn) return null;

    this.refreshingOAuthPromise = (async () => {
      try {
        const res = await refreshFn(failedToken);
        if (res?.success && res.token) {
          const cleanToken = res.token.startsWith('OAuth ') ? res.token.slice(6).trim() : res.token.trim();
          if (cleanToken && cleanToken !== failedToken) {
            this.lastOAuthRefreshFailureAt = 0;
            this.lastFailedStaleToken = '';
            const preservedUser = this.session?.user;
            this.setSession(cleanToken, res.clientId || this.getClientId(), preservedUser);
            return cleanToken;
          }
        }
      } catch {}
      this.lastOAuthRefreshFailureAt = Date.now();
      this.lastFailedStaleToken = failedToken;
      return null;
    })().finally(() => {
      this.refreshingOAuthPromise = null;
    });

    return this.refreshingOAuthPromise;
  }

  public async refreshClientId(force = false): Promise<string> {
    if (this.refreshingPromise) {
      return this.refreshingPromise;
    }

    const session = this.session;
    this.refreshingPromise = (async () => {
      try {
        if (window.electronAPI?.getClientId) {
          const freshId = await window.electronAPI.getClientId(force);
          if (freshId && typeof freshId === 'string' && freshId.length === 32) {
            if (this.session && this.session === session && this.session.clientId !== freshId) {
              this.session.clientId = freshId;
              this.persistSession();
            }
            return freshId;
          }
        }
      } catch {}
      return this.getClientId();
    })();

    const result = await this.refreshingPromise;
    this.refreshingPromise = null;
    return result;
  }

  public whenStored(): Promise<unknown> {
    return this.storageTask;
  }

  public getSession(): AuthSession {
    if (!this.session) {
      this.loadSession();
    }
    return this.session!;
  }

  public getClientId(): string {
    return this.session?.clientId || DEFAULT_CLIENT_ID;
  }

  public getOAuthToken(): string {
    return this.session?.oauthToken || '';
  }

  public setSession(token: string, clientId?: string, user?: UserProfile): void {
    const cleanToken = token.startsWith('OAuth ') ? token.slice(6).trim() : token.trim();
    this.session = {
      oauthToken: cleanToken,
      clientId: clientId || this.getClientId(),
      user: user || (cleanToken === this.session?.oauthToken ? this.session.user : undefined),
    };
    this.persistSession();
  }

  public setUser(user: UserProfile): void {
    if (!this.session) {
      this.session = { oauthToken: '', clientId: DEFAULT_CLIENT_ID };
    }
    try {
      if (this.session.user && JSON.stringify(this.session.user) === JSON.stringify(user)) {
        return;
      }
    } catch {}
    this.session.user = user;
    this.persistSession();
  }

  public async clearSession(clearCookies = true): Promise<void> {
    this.session = { oauthToken: '', clientId: this.getClientId() };
    this.removeLegacySession();
    this.notify();
    const bridge = typeof window === 'undefined' ? undefined : window.electronAPI;
    if (bridge?.clearAuthSession) {
      this.storageTask = this.storageTask.catch(() => {}).then(() => bridge.clearAuthSession!({ clearCookies }));
      await this.storageTask;
    }
  }

  public async expireSession(): Promise<void> {
    await this.clearSession(false);
    this.notifySessionExpired();
  }

  public logout(): Promise<void> {
    return this.clearSession(true);
  }

  public isAuthenticated(): boolean {
    return Boolean(this.session?.oauthToken && this.session.oauthToken.trim().length > 0);
  }
}

export const authService = AuthService.getInstance();
