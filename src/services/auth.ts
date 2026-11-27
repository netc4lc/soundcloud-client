import { AuthSession, UserProfile } from '@/types';

const STORAGE_KEY = 'sc_auth_session';
export const DEFAULT_CLIENT_ID = 'QhVEWrrJKvW4uSU5u5EoI0FTXYUGzy5k';

export class AuthService {
  private static instance: AuthService;
  private session: AuthSession | null = null;
  private listeners: Set<(session: AuthSession) => void> = new Set();
  private refreshingPromise: Promise<string> | null = null;
  private readyPromise: Promise<void>;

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

  private persistSession(): void {
    if (!this.session) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.session));
    } catch {}
    if (typeof window !== 'undefined' && window.electronAPI?.saveAuthSession) {
      window.electronAPI.saveAuthSession(this.session).catch(() => {});
    }
    this.notify();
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

  private async initAutoSync(): Promise<void> {
    if (typeof window === 'undefined') return;

    if (!this.isAuthenticated() && window.electronAPI?.loadAuthSession) {
      try {
        const savedFile = await window.electronAPI.loadAuthSession();
        if (savedFile?.oauthToken) {
          this.session = {
            oauthToken: savedFile.oauthToken,
            clientId: savedFile.clientId || this.getClientId(),
            user: savedFile.user,
          };
          localStorage.setItem(STORAGE_KEY, JSON.stringify(this.session));
          this.notify();
        }
      } catch {}
    }

    this.refreshClientId().catch(() => {});

    if (!this.isAuthenticated() && window.electronAPI?.syncSession) {
      try {
        const syncRes = await window.electronAPI.syncSession();
        if (syncRes && syncRes.success && syncRes.token) {
          this.setSession(syncRes.token, syncRes.clientId);
        }
      } catch {}
    }
  }

  public async refreshClientId(force = false): Promise<string> {
    if (this.refreshingPromise && !force) {
      return this.refreshingPromise;
    }

    this.refreshingPromise = (async () => {
      try {
        if (window.electronAPI?.getClientId) {
          const freshId = await window.electronAPI.getClientId(force);
          if (freshId && typeof freshId === 'string' && freshId.length === 32) {
            if (this.session) {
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

  public async syncSessionFromCookies(): Promise<{ success: boolean; token?: string; error?: string }> {
    if (window.electronAPI?.syncSession) {
      try {
        const res = await window.electronAPI.syncSession();
        if (res && res.success && res.token) {
          this.setSession(res.token, res.clientId);
          return { success: true, token: res.token };
        }
        return { success: false, error: res?.error || 'No active SoundCloud cookies found' };
      } catch (err: any) {
        return { success: false, error: err?.message || 'Sync failed' };
      }
    }
    return { success: false, error: 'Desktop integration required for auto-sync' };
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
      user: user || this.session?.user,
    };
    this.persistSession();
  }

  public setUser(user: UserProfile): void {
    if (!this.session) {
      this.session = { oauthToken: '', clientId: DEFAULT_CLIENT_ID };
    }
    this.session.user = user;
    this.persistSession();
  }

  public clearSession(): void {
    this.session = {
      oauthToken: '',
      clientId: this.session?.clientId || DEFAULT_CLIENT_ID,
    };
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {}
    if (typeof window !== 'undefined' && window.electronAPI?.clearAuthSession) {
      window.electronAPI.clearAuthSession().catch(() => {});
    }
    this.notify();
  }

  public logout(): void {
    this.clearSession();
  }

  public isAuthenticated(): boolean {
    return Boolean(this.session?.oauthToken && this.session.oauthToken.trim().length > 0);
  }
}

export const authService = AuthService.getInstance();
