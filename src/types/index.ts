export interface Track {
  id: number;
  title: string;
  artist: string;
  artwork: string;
  duration: number;
  plays: string;
  playbackCount?: number;
  likesCount?: number;
  repostsCount?: number;
  commentsCount?: number;
  liked: boolean;
  reposted?: boolean;
  created_at?: string;
  display_date?: string;
  description?: string;
  genre?: string;
  tag_list?: string;
  permalink_url?: string;
  artistId?: number;
  user?: {
    id: number;
    username: string;
    avatar_url: string;
    permalink_url?: string;
    city?: string;
    country_code?: string;
  };
  waveform?: number[];
  waveform_url?: string;
  streamUrl?: string;
  track_authorization?: string;
  media?: {
    transcodings: Array<{
      url: string;
      preset: string;
      duration: number;
      format: {
        protocol: string;
        mime_type: string;
      };
      quality: string;
    }>;
  };
}

export interface MixedSectionItem {
  id: string | number;
  title: string;
  description?: string;
  artwork?: string;
  authorName?: string;
  authorPermalink?: string;
  authorFollowers?: number;
  kind: string; 
  trackCount?: number;
  urn?: string;
  tracks?: Track[];
  track?: Track;
  permalink_url?: string;
  playsCount?: number | string;
  likesCount?: number | string;
  repostsCount?: number | string;
  commentsCount?: number | string;
}

export interface MixedSection {
  id: string;
  title: string;
  description?: string;
  items: MixedSectionItem[];
}

export interface StreamFeedItem {
  id: string;
  type: 'track' | 'repost' | 'playlist';
  createdAt: string;
  actorName: string;
  actorAvatar?: string;
  actorId?: number;
  track?: Track;
  playlist?: Playlist;
}

export interface PaginatedResult<T> {
  items: T[];
  nextCursor?: string;
}

export interface Playlist {
  id: number | string;
  title: string;
  artist: string;
  artistId?: number;
  artwork: string;
  updatedDaysAgo: number;
  created_at?: string;
  updated_at?: string;
  isAlbum?: boolean;
  setType?: string;
  trackCount?: number;
  permalink_url?: string;
  tracks: Track[];
}

export interface UserProfile {
  id: number;
  username: string;
  avatar_url: string;
  header_image_url?: string;
  city?: string;
  country_code?: string;
  followers_count?: number;
  followings_count?: number;
  track_count?: number;
  playlist_count?: number;
  permalink_url?: string;
  description?: string;
  verified?: boolean;
}

export interface Comment {
  id: number;
  body: string;
  timestamp: number;
  created_at: string;
  user: {
    id: number;
    username: string;
    avatar_url: string;
  };
}

export interface DownloadItem {
  id: number;
  trackId: number;
  title: string;
  artist: string;
  artwork: string;
  progress: number;
  status: 'pending' | 'downloading' | 'completed' | 'error';
  filePath?: string;
  error?: string;
}

export interface AuthSession {
  oauthToken: string;
  clientId: string;
  user?: UserProfile;
}

export interface LyricLine {
  time: number;
  text: string;
}

export interface LyricsData {
  synced: boolean;
  lines: LyricLine[];
  plainText?: string;
}

export interface ToastNotification {
  id: string;
  message: string;
  type?: 'info' | 'success' | 'warning' | 'error';
}

export interface OverlayState {
  track: Track | null;
  isPlaying: boolean;
  progress: number;
  currentTime: number;
  duration: number;
  activeLyric?: string;
  nextLyric?: string;
  themeAccent?: string;
  volume?: number;
  speed?: number;
}

export interface NetworkStatus {
  mode: 'auto' | 'builtin' | 'manual' | 'direct';
  routeLabel: string;
  proxyRule: string | null;
  vpnActive: boolean;
  builtinActive: boolean;
  vpnInterfaces: string[];
  builtin?: { running: boolean; port: number; proxy: string | null };
}

export interface AppUpdateStatus {
  state: 'idle' | 'manual' | 'checking' | 'current' | 'downloading' | 'ready' | 'installing' | 'error';
  currentVersion: string;
  version?: string;
  progress?: number;
}

export interface DiscordPresenceTrack {
  title: string;
  artist: string;
  artwork: string;
  permalink?: string;
  start?: number;
  end?: number;
}

export interface ElectronAPI {
  platform: string;
  architecture: string;
  overlayNativeDrag: boolean;
  setDiscordPresence: (track: DiscordPresenceTrack | null) => void;
  openLoginWindow: () => Promise<{ success: boolean; token?: string; clientId?: string; error?: string }>;
  syncSession: () => Promise<{ success: boolean; token?: string; clientId?: string; error?: string }>;
  refreshSession?: (staleToken?: string) => Promise<{ success: boolean; token?: string; clientId?: string; error?: string }>;
  getClientId: (forceRefresh?: boolean) => Promise<string>;
  downloadTrack: (trackData: { title: string; artist: string; streamUrl: string; protocol: string; mimeType: string; destinationFolder?: string }) => Promise<{ success: boolean; canceled?: boolean; filePath?: string; error?: string; status?: number }>;
  openDownloadsFolder: () => Promise<{ success: boolean; error?: string }>;
  minimizeWindow: () => Promise<void>;
  maximizeWindow: () => Promise<void>;
  closeWindow: () => Promise<void>;
  getDownloadFolder: () => Promise<string>;
  selectDownloadFolder: (saveAsDefault?: boolean) => Promise<string | null>;
  selectBackgroundFile: () => Promise<any>;
  setProxy: (rule: string | null) => Promise<{ success: boolean; proxy?: string; error?: string; status?: NetworkStatus }>;
  testProxy: (rule?: string | null) => Promise<any>;
  detectLocalProxy: () => Promise<any>;
  getNetworkSettings: () => Promise<any>;
  getNetworkStatus?: () => Promise<NetworkStatus>;
  setNetworkMode?: (mode: 'auto' | 'builtin' | 'manual' | 'direct', manualProxy?: string) => Promise<{ success: boolean; status: NetworkStatus; error?: string }>;
  refreshNetworkRoute?: () => Promise<NetworkStatus>;
  onNetworkStatusChanged?: (callback: (status: NetworkStatus) => void) => () => void;
  abortApiFetch?: (requestId: string) => Promise<void>;
  apiFetch?: (opts: { requestId?: string; url: string; method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number }) => Promise<{ ok: boolean; status: number; statusText: string; body: string; retryAfter?: string | null; error?: string }>;
  loadAuthSession?: () => Promise<AuthSession | null>;
  saveAuthSession?: (data: AuthSession) => Promise<{ success: boolean }>;
  clearAuthSession?: (options?: { clearCookies?: boolean }) => Promise<{ success: boolean }>;
  onAppResumed?: (callback: () => void) => () => void;
  openExternal?: (url: string) => Promise<boolean>;
  setDoh: (enabled: boolean) => Promise<any>;
  builtinProxyStart: (port: number) => Promise<any>;
  builtinProxyStop: () => Promise<any>;
  builtinProxyStatus: () => Promise<any>;
  relaunchApp: () => Promise<any>;
  getUpdateStatus: () => Promise<AppUpdateStatus | null>;
  checkForUpdates: () => Promise<AppUpdateStatus | null>;
  installUpdate: () => Promise<AppUpdateStatus | null>;
  onUpdateStatusChanged: (callback: (status: AppUpdateStatus) => void) => () => void;
  
  sendOverlayState: (state: OverlayState) => void;
  onOverlayState: (callback: (state: OverlayState) => void) => () => void;
  sendOverlayAction: (action: string, payload?: any) => void;
  onOverlayCommand: (callback: (cmd: { action: string; payload?: any }) => void) => () => void;
  resizeOverlay: (size: { width: number; height: number; radius: number; anchor?: 'left' | 'right' }) => Promise<void>;
  moveOverlay?: (deltaX: number, deltaY: number) => void;
  setOverlayPointerCaptured?: (captured: boolean) => void;
  restoreMainWindow: () => Promise<void>;
  toggleOverlay: (show?: boolean) => Promise<boolean>;
  searchPinterest?: (query: string, animated?: boolean) => Promise<any[]>;
  resolvePinterestUrl?: (url: string) => Promise<{ success: boolean; url?: string; type?: 'image' | 'video'; error?: string }>;
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}
