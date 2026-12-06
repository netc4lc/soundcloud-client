import { Track, DownloadItem } from '@/types';
import { soundcloudApi } from './api';

export type DownloadProgressListener = (items: DownloadItem[]) => void;

export class DownloaderService {
  private static instance: DownloaderService;
  private downloads: Map<number, DownloadItem> = new Map();
  private listeners: Set<DownloadProgressListener> = new Set();

  private constructor() {}

  public static getInstance(): DownloaderService {
    if (!DownloaderService.instance) {
      DownloaderService.instance = new DownloaderService();
    }
    return DownloaderService.instance;
  }

  public subscribe(listener: DownloadProgressListener): () => void {
    this.listeners.add(listener);
    listener(Array.from(this.downloads.values()));
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const list = Array.from(this.downloads.values());
    for (const listener of this.listeners) {
      listener(list);
    }
  }

  public async downloadTrack(track: Track, folderPath?: string): Promise<boolean> {
    if (this.downloads.get(track.id)?.status === 'downloading') return false;
    const defaultName = `${track.artist} - ${track.title}`.replace(/[\\/:*?"<>|]/g, '_').trim();
    const item: DownloadItem = {
      id: Date.now(),
      trackId: track.id,
      title: track.title,
      artist: track.artist,
      artwork: track.artwork,
      progress: 0,
      status: 'downloading',
    };

    this.downloads.set(track.id, item);
    this.notify();

    try {
      const initial = await soundcloudApi.getTrackStreamCandidate(track);
      if (initial.rateLimited) throw new Error('SoundCloud rate limit reached');
      const candidate = initial.candidate;
      if (!candidate || candidate.snipped) throw new Error('No complete audio stream available');

      const desktop = window.electronAPI;
      if (desktop?.downloadTrack) {
        const download = (source: typeof candidate) => desktop.downloadTrack({
          title: track.title,
          artist: track.artist,
          streamUrl: source.url,
          protocol: source.protocol,
          mimeType: source.mimeType,
          destinationFolder: folderPath,
        });
        let result = await download(candidate);
        if (!result.success && [401, 403, 404, 410].includes(result.status ?? 0)) {
          const fresh = await soundcloudApi.getTrackStreamCandidate(track, 0, true);
          if (fresh.candidate && !fresh.candidate.snipped) result = await download(fresh.candidate);
        }
        if (result.canceled) {
          this.downloads.delete(track.id);
          this.notify();
          return false;
        }
        if (!result.success) throw new Error(result.error || 'Download failed');
        item.status = 'completed';
        item.progress = 1;
        item.filePath = result.filePath;
      } else {
        if (candidate.protocol === 'hls' || /\.m3u8(?:$|[?#])/i.test(candidate.url)) {
          throw new Error('HLS downloads require the desktop app');
        }
        const res = await fetch(candidate.url, { credentials: 'omit', signal: AbortSignal.timeout(30000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const mime = res.headers.get('Content-Type')?.split(';')[0] || candidate.mimeType;
        const suffixes: Record<string, string> = {
          'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/ogg': 'ogg', 'audio/flac': 'flac',
        };
        const extension = suffixes[mime];
        if (!extension) throw new Error('Unsupported browser audio format');
        const blob = await res.blob();
        const a = document.createElement('a');
        const url = URL.createObjectURL(blob);
        a.href = url;
        a.download = `${defaultName}.${extension}`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);

        item.status = 'completed';
        item.progress = 1;
      }
      this.notify();
      return item.status === 'completed';
    } catch (err: any) {
      item.status = 'error';
      item.error = err.message || 'Download failed';
      this.notify();
      return false;
    }
  }

  public async downloadPlaylist(tracks: Track[]): Promise<void> {
    if (tracks.length === 0) return;

    let targetFolder: string | null = null;
    if (window.electronAPI?.selectDownloadFolder) {
      targetFolder = await window.electronAPI.selectDownloadFolder();
      if (!targetFolder) {
        return;
      }
    }

    for (const track of tracks) {
      await this.downloadTrack(track, targetFolder || undefined);
    }
  }

  public getDownloads(): DownloadItem[] {
    return Array.from(this.downloads.values());
  }
}

export const downloaderService = DownloaderService.getInstance();
