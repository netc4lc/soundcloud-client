import Hls from 'hls.js';
import { Track } from '@/types';
import { soundcloudApi, StreamCandidate } from './api';

export type PlaybackListener = (state: {
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  progress: number;
  speed: number;
  sleepTimerSeconds: number | null;
}) => void;

export type EqualizerPreset = 'flat' | 'bass_boost' | 'treble_boost' | 'vocal' | 'phonk' | 'rock';

export class AudioService {
  private static instance: AudioService;
  private audio: HTMLAudioElement;
  private hls: Hls | null = null;
  private listeners: Set<PlaybackListener> = new Set();
  private currentTrack: Track | null = null;
  private isPlaying: boolean = false;
  private isBuffering: boolean = false;
  private onEndedCallback: (() => void) | null = null;
  private onNextCallback: (() => void) | null = null;
  private onPrevCallback: (() => void) | null = null;
  private onErrorCallback: ((track: Track, message: string) => void) | null = null;
  private repeatMode: boolean = false;
  private speed: number = 1.0;
  private lastNonZeroVolume: number = 75;
  private currentPlaySessionId: number = 0;
  private loadWatchdogTimer: ReturnType<typeof setTimeout> | null = null;

  private nextCandidateOffset: number = 0;
  private recoveryAttempts: number = 0;
  private isRecovering: boolean = false;

  private sleepTimerId: any = null;
  private sleepTimerEndsAt: number | null = null;
  private progressInterval: any = null;

  private audioContext: AudioContext | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private bassFilter: BiquadFilterNode | null = null;
  private midFilter: BiquadFilterNode | null = null;
  private trebleFilter: BiquadFilterNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private currentEqPreset: EqualizerPreset = 'flat';

  private constructor() {
    this.audio = new Audio();
    this.audio.crossOrigin = 'anonymous';
    this.audio.preload = 'auto';
    this.setupListeners();
  }

  public static getInstance(): AudioService {
    if (!AudioService.instance) {
      AudioService.instance = new AudioService();
    }
    return AudioService.instance;
  }

  private initAudioContext(): void {
    if (this.audioContext) return;
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;
      this.audioContext = new AudioCtx();
      this.sourceNode = this.audioContext.createMediaElementSource(this.audio);

      this.bassFilter = this.audioContext.createBiquadFilter();
      this.bassFilter.type = 'lowshelf';
      this.bassFilter.frequency.value = 100;
      this.bassFilter.gain.value = 0;

      this.midFilter = this.audioContext.createBiquadFilter();
      this.midFilter.type = 'peaking';
      this.midFilter.frequency.value = 1000;
      this.midFilter.Q.value = 1;
      this.midFilter.gain.value = 0;

      this.trebleFilter = this.audioContext.createBiquadFilter();
      this.trebleFilter.type = 'highshelf';
      this.trebleFilter.frequency.value = 3000;
      this.trebleFilter.gain.value = 0;

      this.analyserNode = this.audioContext.createAnalyser();
      this.analyserNode.fftSize = 128;
      this.analyserNode.smoothingTimeConstant = 0.82;

      this.sourceNode.connect(this.bassFilter);
      this.bassFilter.connect(this.midFilter);
      this.midFilter.connect(this.trebleFilter);
      this.trebleFilter.connect(this.analyserNode);
      this.analyserNode.connect(this.audioContext.destination);
    } catch {}
  }

  public getFrequencyData(target: Uint8Array): boolean {
    if (!this.isPlaying) return false;
    if (!this.analyserNode) {
      this.initAudioContext();
    }
    if (!this.analyserNode) return false;
    if (this.audioContext && this.audioContext.state === 'suspended') {
      void this.audioContext.resume().catch(() => {});
    }
    this.analyserNode.getByteFrequencyData(target);
    for (let i = 0; i < target.length; i++) {
      if (target[i] > 0) return true;
    }
    return false;
  }

  public setEqualizerPreset(preset: EqualizerPreset): void {
    this.initAudioContext();
    if (this.audioContext && this.audioContext.state === 'suspended') {
      this.audioContext.resume().catch(() => {});
    }
    this.currentEqPreset = preset;

    if (!this.bassFilter || !this.midFilter || !this.trebleFilter) return;

    switch (preset) {
      case 'bass_boost':
        this.bassFilter.gain.value = 7.5;
        this.midFilter.gain.value = 1.0;
        this.trebleFilter.gain.value = -1.0;
        break;
      case 'treble_boost':
        this.bassFilter.gain.value = -2.0;
        this.midFilter.gain.value = 1.5;
        this.trebleFilter.gain.value = 6.0;
        break;
      case 'vocal':
        this.bassFilter.gain.value = -3.0;
        this.midFilter.gain.value = 5.0;
        this.trebleFilter.gain.value = 2.0;
        break;
      case 'phonk':
        this.bassFilter.gain.value = 9.0;
        this.midFilter.gain.value = -2.0;
        this.trebleFilter.gain.value = 4.0;
        break;
      case 'rock':
        this.bassFilter.gain.value = 4.5;
        this.midFilter.gain.value = -1.0;
        this.trebleFilter.gain.value = 4.0;
        break;
      case 'flat':
      default:
        this.bassFilter.gain.value = 0;
        this.midFilter.gain.value = 0;
        this.trebleFilter.gain.value = 0;
        break;
    }
  }

  public getEqualizerPreset(): EqualizerPreset {
    return this.currentEqPreset;
  }

  private startProgressTicker(): void {
    this.stopProgressTicker();
    this.progressInterval = setInterval(() => {
      if (this.isPlaying) {
        this.notify();
      }
    }, 50);
  }

  private stopProgressTicker(): void {
    if (this.progressInterval) {
      clearInterval(this.progressInterval);
      this.progressInterval = null;
    }
  }

  private clearLoadWatchdog(): void {
    if (this.loadWatchdogTimer) {
      clearTimeout(this.loadWatchdogTimer);
      this.loadWatchdogTimer = null;
    }
  }

  private destroyHls(): void {
    this.clearLoadWatchdog();
    if (this.hls) {
      try {
        this.hls.stopLoad();
        this.hls.detachMedia();
        this.hls.destroy();
      } catch {}
      this.hls = null;
    }
  }

  private setupListeners(): void {
    this.audio.addEventListener('loadstart', () => {
      if (this.currentTrack) {
        this.isBuffering = true;
        this.notify();
      }
    });

    this.audio.addEventListener('waiting', () => {
      if (this.currentTrack) {
        this.isBuffering = true;
        this.startLoadWatchdog(this.currentPlaySessionId);
        this.notify();
      }
    });

    this.audio.addEventListener('canplay', () => {
      this.clearLoadWatchdog();
      if (this.isBuffering) {
        this.isBuffering = false;
        this.notify();
      }
    });

    this.audio.addEventListener('playing', () => {
      this.clearLoadWatchdog();
      this.isPlaying = true;
      this.isBuffering = false;
      this.recoveryAttempts = 0;
      if (this.audioContext && this.audioContext.state === 'suspended') {
        this.audioContext.resume().catch(() => {});
      }
      this.startProgressTicker();
      this.notify();
    });

    this.audio.addEventListener('play', () => {
      this.isPlaying = true;
      if (this.audioContext && this.audioContext.state === 'suspended') {
        this.audioContext.resume().catch(() => {});
      }
      this.startProgressTicker();
      this.notify();
    });

    this.audio.addEventListener('pause', () => {
      this.clearLoadWatchdog();
      this.isPlaying = false;
      this.isBuffering = false;
      this.stopProgressTicker();
      this.notify();
    });

    this.audio.addEventListener('timeupdate', () => {
      this.notify();
    });

    this.audio.addEventListener('ended', () => {
      this.isPlaying = false;
      this.isBuffering = false;
      this.stopProgressTicker();
      this.notify();
      if (this.repeatMode) {
        this.audio.currentTime = 0;
        this.audio.play().catch(() => {});
      } else if (this.onEndedCallback) {
        this.onEndedCallback();
      }
    });

    this.audio.addEventListener('error', () => {

      if (!this.currentTrack || !this.audio.getAttribute('src')) return;
      this.tryFallbackOrFail(this.currentPlaySessionId, 'Ошибка потока');
    });
  }

  private async tryFallbackOrFail(sessionId: number, reason: string): Promise<void> {
    if (this.isRecovering || sessionId !== this.currentPlaySessionId || !this.currentTrack) {
      return;
    }

    const track = this.currentTrack;
    if (this.recoveryAttempts >= 4) {
      this.isPlaying = false;
      this.isBuffering = false;
      this.destroyHls();
      this.notify();
      this.onErrorCallback?.(track, reason);
      return;
    }

    const resumeTime = Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
    this.isRecovering = true;
    this.recoveryAttempts += 1;
    this.isBuffering = true;
    this.notify();

    try {

      let nextRes = await soundcloudApi.getTrackStreamCandidate(
        track,
        this.nextCandidateOffset,
        false
      );

      if (sessionId !== this.currentPlaySessionId) return;

      if (!nextRes.candidate && !nextRes.rateLimited) {
        if (window.electronAPI?.refreshNetworkRoute) {
          await window.electronAPI.refreshNetworkRoute().catch(() => {});
        }
        if (sessionId !== this.currentPlaySessionId) return;
        nextRes = await soundcloudApi.getTrackStreamCandidate(track, 0, true);
      }

      if (sessionId !== this.currentPlaySessionId) return;

      if (nextRes.candidate) {
        this.nextCandidateOffset = nextRes.nextOffset;
        this.isRecovering = false;
        await this.attachAndPlayCandidate(nextRes.candidate, sessionId, track, resumeTime);
      } else {
        this.isPlaying = false;
        this.isBuffering = false;
        this.destroyHls();
        this.notify();
        if (!nextRes.rateLimited) {
          this.onErrorCallback?.(track, 'Трек недоступен или заблокирован в текущем сетевом маршруте');
        }
      }
    } finally {
      if (sessionId === this.currentPlaySessionId) this.isRecovering = false;
    }
  }

  private notify(): void {
    const rawAudioDur = this.audio.duration;
    const duration =
      isFinite(rawAudioDur) && rawAudioDur > 0
        ? rawAudioDur
        : this.currentTrack?.duration || 0;
    const currentTime = isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
    const progress =
      duration > 0 && isFinite(duration) ? Math.min(1, Math.max(0, currentTime / duration)) : 0;
    let sleepSeconds: number | null = null;
    if (this.sleepTimerEndsAt) {
      sleepSeconds = Math.max(0, Math.round((this.sleepTimerEndsAt - Date.now()) / 1000));
    }
    const state = {
      isPlaying: this.isPlaying,
      isBuffering: this.isBuffering,
      currentTime,
      duration,
      progress,
      speed: this.speed,
      sleepTimerSeconds: sleepSeconds,
    };
    for (const listener of this.listeners) {
      try {
        listener(state);
      } catch {}
    }
  }

  public setSpeed(speed: number): void {
    this.speed = Math.max(0.5, Math.min(2.5, speed));
    this.audio.playbackRate = this.speed;
    this.notify();
  }

  public getSpeed(): number {
    return this.speed;
  }

  public setSleepTimer(minutes: number | null): void {
    if (this.sleepTimerId) {
      clearTimeout(this.sleepTimerId);
      this.sleepTimerId = null;
      this.sleepTimerEndsAt = null;
    }
    if (!minutes || minutes <= 0) {
      this.notify();
      return;
    }

    this.sleepTimerEndsAt = Date.now() + minutes * 60 * 1000;
    this.sleepTimerId = setTimeout(() => {
      this.audio.pause();
      this.sleepTimerId = null;
      this.sleepTimerEndsAt = null;
      this.notify();
    }, minutes * 60 * 1000);
    this.notify();
  }

  public getSleepTimerRemainingSeconds(): number | null {
    if (!this.sleepTimerEndsAt) return null;
    return Math.max(0, Math.round((this.sleepTimerEndsAt - Date.now()) / 1000));
  }

  public subscribe(listener: PlaybackListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public setOnEnded(cb: () => void): void {
    this.onEndedCallback = cb;
  }

  public setOnError(cb: (track: Track, message: string) => void): void {
    this.onErrorCallback = cb;
  }

  public setNavigationCallbacks(onNext: () => void, onPrev: () => void): void {
    this.onNextCallback = onNext;
    this.onPrevCallback = onPrev;
    this.initMediaSessionHandlers();
  }

  public setRepeat(repeat: boolean): void {
    this.repeatMode = repeat;
  }

  private updateMediaSession(track: Track): void {
    if (typeof window === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: 'SoundCloud',
        artwork: track.artwork
          ? [
              { src: track.artwork, sizes: '96x96', type: 'image/png' },
              { src: track.artwork, sizes: '128x128', type: 'image/png' },
              { src: track.artwork, sizes: '256x256', type: 'image/png' },
              { src: track.artwork, sizes: '512x512', type: 'image/png' },
            ]
          : [{ src: '/favicon.png', sizes: '128x128', type: 'image/png' }],
      });
      navigator.mediaSession.playbackState = 'playing';
    } catch {}
  }

  private initMediaSessionHandlers(): void {
    if (typeof window === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.setActionHandler('play', () => {
        this.togglePlay();
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        this.togglePlay();
      });
      navigator.mediaSession.setActionHandler('previoustrack', () => {
        this.onPrevCallback?.();
      });
      navigator.mediaSession.setActionHandler('nexttrack', () => {
        this.onNextCallback?.();
      });
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (details.seekTime !== undefined && details.seekTime !== null) {
          const rawAudioDur = this.audio.duration;
          const duration =
            isFinite(rawAudioDur) && rawAudioDur > 0
              ? rawAudioDur
              : this.currentTrack?.duration || 0;
          if (duration > 0) this.seek(details.seekTime / duration);
        }
      });
      navigator.mediaSession.setActionHandler('seekforward', (details) => {
        const offset = details.seekOffset || 5;
        const rawAudioDur = this.audio.duration;
        const duration =
          isFinite(rawAudioDur) && rawAudioDur > 0
            ? rawAudioDur
            : this.currentTrack?.duration || 0;
        if (duration > 0) {
          const current = this.audio.currentTime;
          this.seek((current + offset) / duration);
        }
      });
      navigator.mediaSession.setActionHandler('seekbackward', (details) => {
        const offset = details.seekOffset || 5;
        const rawAudioDur = this.audio.duration;
        const duration =
          isFinite(rawAudioDur) && rawAudioDur > 0
            ? rawAudioDur
            : this.currentTrack?.duration || 0;
        if (duration > 0) {
          const current = this.audio.currentTime;
          this.seek(Math.max(0, current - offset) / duration);
        }
      });
    } catch {}
  }

  private startLoadWatchdog(sessionId: number): void {
    if (this.loadWatchdogTimer) return;
    this.loadWatchdogTimer = setTimeout(() => {
      this.loadWatchdogTimer = null;
      if (sessionId === this.currentPlaySessionId && this.isBuffering) {
        void this.tryFallbackOrFail(sessionId, 'Таймаут загрузки аудиопотока');
      }
    }, 12000);
  }

  private async attachAndPlayCandidate(
    candidate: StreamCandidate,
    sessionId: number,
    track: Track,
    startTimeSeconds: number = 0
  ): Promise<void> {
    if (sessionId !== this.currentPlaySessionId) return;

    this.destroyHls();
    (track as any).isPreview = candidate.snipped;
    const streamUrl = candidate.url;

    this.startLoadWatchdog(sessionId);

    if ((streamUrl.includes('.m3u8') || candidate.protocol === 'hls') && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        maxBufferLength: 45,
        maxMaxBufferLength: 90,
        maxBufferSize: 60 * 1000 * 1000,
        manifestLoadingTimeOut: 6000,
        manifestLoadingMaxRetry: 1,
        manifestLoadingRetryDelay: 400,
        fragLoadingTimeOut: 8000,
        fragLoadingMaxRetry: 2,
        fragLoadingRetryDelay: 400,
      });
      this.hls = hls;

      let mediaRecoveries = 0;
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (sessionId !== this.currentPlaySessionId || this.hls !== hls) return;
        if (data.fatal) {
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries++ === 0) {
            this.isBuffering = true;
            this.startLoadWatchdog(sessionId);
            hls.recoverMediaError();
            return;
          }
          hls.destroy();
          if (this.hls === hls) this.hls = null;
          this.tryFallbackOrFail(sessionId, 'Ошибка загрузки HLS-потока');
        }
      });

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (sessionId !== this.currentPlaySessionId || this.hls !== hls) return;
        if (startTimeSeconds > 0) {
          this.audio.currentTime = startTimeSeconds;
        }
        this.audio.playbackRate = this.speed;
        const p = this.audio.play();
        if (p !== undefined) {
          p.catch((err) => {
            if (err?.name !== 'AbortError') {
              console.warn('[Audio] HLS play error:', err);
              this.tryFallbackOrFail(sessionId, 'Не удалось воспроизвести HLS-поток');
            }
          });
        }
      });
      hls.attachMedia(this.audio);
      hls.loadSource(streamUrl);
    } else {
      this.audio.src = streamUrl;
      if (startTimeSeconds > 0) {
        this.audio.currentTime = startTimeSeconds;
      }
      this.audio.playbackRate = this.speed;
      const p = this.audio.play();
      if (p !== undefined) {
        p.catch((err) => {
          if (err?.name !== 'AbortError') {
            console.warn('[Audio] play error:', err);
            this.tryFallbackOrFail(sessionId, 'Не удалось воспроизвести аудиопоток');
          }
        });
      }
    }
  }

  public restoreTrackState(track: Track, positionSeconds: number = 0): void {
    this.currentPlaySessionId += 1;
    this.destroyHls();
    this.currentTrack = track;
    this.isPlaying = false;
    this.isBuffering = false;
    this.updateMediaSession(track);
    this.notify();
    if (positionSeconds > 0 && track.duration > 0) {

      (track as any)._restoredPosition = Math.min(positionSeconds, Math.max(0, track.duration - 1));
    }
  }

  public async playTrack(track: Track, forceRefresh = false): Promise<void> {
    const sessionId = ++this.currentPlaySessionId;
    this.currentTrack = track;
    this.isPlaying = false;
    this.isBuffering = true;
    this.nextCandidateOffset = 0;
    this.recoveryAttempts = 0;
    this.isRecovering = false;
    const restoredPos = (track as any)._restoredPosition || 0;
    delete (track as any)._restoredPosition;

    this.updateMediaSession(track);
    this.destroyHls();

    try {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
    } catch {}

    this.notify();

    let res = await soundcloudApi.getTrackStreamCandidate(track, 0, forceRefresh);
    if (sessionId !== this.currentPlaySessionId) return;

    if (!res.candidate && !res.rateLimited) {

      if (window.electronAPI?.refreshNetworkRoute) {
        await window.electronAPI.refreshNetworkRoute().catch(() => {});
      }
      if (sessionId !== this.currentPlaySessionId) return;
      res = await soundcloudApi.getTrackStreamCandidate(track, 0, true);
      if (sessionId !== this.currentPlaySessionId) return;
    }

    if (!res.candidate) {
      this.isPlaying = false;
      this.isBuffering = false;
      this.notify();
      if (!res.rateLimited) {
        this.onErrorCallback?.(track, 'Не удалось получить аудиопоток (проверьте сеть или обход)');
      }
      return;
    }

    this.nextCandidateOffset = res.nextOffset;
    await this.attachAndPlayCandidate(res.candidate, sessionId, track, restoredPos);
  }

  public togglePlay(): void {
    if (this.isPlaying) {
      this.audio.pause();
    } else {
      if (this.currentTrack && !this.audio.getAttribute('src') && !this.hls) {
        this.playTrack(this.currentTrack, false);
        return;
      }

      const rawAudioDur = this.audio.duration;
      const duration =
        isFinite(rawAudioDur) && rawAudioDur > 0
          ? rawAudioDur
          : this.currentTrack?.duration || 0;

      if (
        this.audio.ended ||
        (duration > 0 && isFinite(this.audio.currentTime) && this.audio.currentTime >= duration - 0.5)
      ) {
        this.audio.currentTime = 0;
      }
      const p = this.audio.play();
      if (p !== undefined) {
        p.catch(async () => {
          if (this.currentTrack) {
            await this.playTrack(this.currentTrack, true);
          }
        });
      }
    }
  }

  public seek(progress: number): void {
    const rawAudioDur = this.audio.duration;
    const duration =
      isFinite(rawAudioDur) && rawAudioDur > 0
        ? rawAudioDur
        : this.currentTrack?.duration || 0;

    if (duration > 0 && isFinite(duration)) {
      const clampedRatio = Math.max(0, Math.min(1, progress));
      const targetTime = Math.max(0, Math.min(duration - 0.2, clampedRatio * duration));
      if (isFinite(targetTime)) {
        if (!this.audio.getAttribute('src') && !this.hls && this.currentTrack) {
          (this.currentTrack as any)._restoredPosition = targetTime;
          this.playTrack(this.currentTrack, false);
          return;
        }
        this.audio.currentTime = targetTime;
      }
    }
  }

  public seekBy(deltaSeconds: number): void {
    const rawAudioDur = this.audio.duration;
    const duration =
      isFinite(rawAudioDur) && rawAudioDur > 0
        ? rawAudioDur
        : this.currentTrack?.duration || 0;

    if (duration > 0 && isFinite(duration)) {
      const cur = isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
      const nextTime = Math.max(0, Math.min(duration - 0.2, cur + deltaSeconds));
      if (isFinite(nextTime)) {
        this.audio.currentTime = nextTime;
      }
    }
  }

  public setVolume(vol: number): void {
    const clamped = Math.max(0, Math.min(100, vol));
    if (clamped > 0) {
      this.lastNonZeroVolume = clamped;
    }
    this.audio.volume = clamped / 100;
  }

  public toggleMute(): number {
    if (this.audio.volume > 0) {
      this.lastNonZeroVolume = Math.round(this.audio.volume * 100);
      this.setVolume(0);
      return 0;
    } else {
      const restore = this.lastNonZeroVolume || 75;
      this.setVolume(restore);
      return restore;
    }
  }

  public getCurrentTrack(): Track | null {
    return this.currentTrack;
  }

  public getCurrentTime(): number {
    return this.audio.currentTime || 0;
  }
}

export const audioService = AudioService.getInstance();
