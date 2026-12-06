import { useState, useEffect, useCallback, useMemo } from 'react';
import { HashRouter, Routes, Route, useNavigate, useLocation, Navigate } from 'react-router-dom';
import Header from '@/components/Header';
import HomeView from '@/components/HomeView';
import PlaylistHero from '@/components/PlaylistHero';
import TrackList from '@/components/TrackList';
import { MiniPlayer } from '@/components/MiniPlayer';
import { QueuePanel } from '@/components/QueuePanel';
import { BackgroundVisualizer } from '@/components/BackgroundVisualizer';
import { LiveWallpaperCanvas } from '@/components/LiveWallpaperCanvas';
import LoginModal from '@/components/LoginModal';
import DownloadsView from '@/components/DownloadsView';
import ProfileView from '@/components/ProfileView';
import LibraryView from '@/components/LibraryView';
import PlaylistsView from '@/components/PlaylistsView';
import CommentsModal from '@/components/CommentsModal';
import LyricsModal from '@/components/LyricsModal';
import DesktopOverlay from '@/components/DesktopOverlay';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { FeedView, SearchResultsView, SettingsView, TrackPageView, ArtistView, PlaylistDetailView } from '@/views';
import { Track, Playlist, DownloadItem, UserProfile, Comment, ToastNotification, OverlayState, LyricsData } from '@/types';
import { emptyPlaylist } from '@/data';
import { audioService } from '@/services/audio';
import { soundcloudApi } from '@/services/api';
import { downloaderService } from '@/services/downloader';
import { authService } from '@/services/auth';
import { themeService, CustomBackground, VisualizerMode } from '@/services/theme';
import { queueService } from '@/services/queue';
import { lyricsService } from '@/services/lyrics';
import { i18n, useI18n } from '@/services/i18n';
import { useDiscordPresence } from '@/hooks/useDiscordPresence';
import { CheckCircle2, Info, AlertCircle } from 'lucide-react';

function AppContent() {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useI18n();

  const [currentPlaylist, setCurrentPlaylist] = useState<Playlist>(emptyPlaylist);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [progress, setProgress] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(75);
  const [speed, setSpeed] = useState(1.0);
  const [sleepTimerSeconds, setSleepTimerSeconds] = useState<number | null>(null);
  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState<'off' | 'one' | 'all'>('off');
  const [playlistLiked, setPlaylistLiked] = useState(false);
  const [downloadingIds, setDownloadingIds] = useState<Set<number>>(new Set());
  const [downloads, setDownloads] = useState<DownloadItem[]>([]);
  const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
  const [isDownloadingAll, setIsDownloadingAll] = useState(false);
  const [loading, setLoading] = useState(false);
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [commentTrack, setCommentTrack] = useState<Track | null>(null);
  const [currentTrackComments, setCurrentTrackComments] = useState<Comment[]>([]);
  const [isCommentsOpen, setIsCommentsOpen] = useState(false);
  const [isLyricsOpen, setIsLyricsOpen] = useState(false);
  const [isQueueOpen, setIsQueueOpen] = useState(false);
  const [customBg, setCustomBg] = useState<CustomBackground>(themeService.getBackground());
  const [themeAccent, setThemeAccent] = useState<string>(() => themeService.getTheme()?.colors?.accent || '#ff5500');
  const [visualizerMode, setVisualizerMode] = useState<VisualizerMode>(() => themeService.getVisualizerMode());
  const [toasts, setToasts] = useState<ToastNotification[]>([]);
  const [currentLyricsData, setCurrentLyricsData] = useState<LyricsData | null>(null);
  const [discordPresenceEnabled, setDiscordPresenceEnabled] = useDiscordPresence(
    currentTrack, isPlaying && !isBuffering, currentTime, duration, speed
  );

  const addToast = (
    message: string,
    type: 'info' | 'success' | 'warning' | 'error' = 'info'
  ) => {
    const id = `${Date.now()}_${Math.random()}`;
    setToasts((prev) => prev.some((toast) => toast.message === message && toast.type === type)
      ? prev
      : [...prev, { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3500);
  };

  const [authReady, setAuthReady] = useState(false);

  useEffect(() => {
    let active = true;
    let lastHealthCheckAt = Date.now();
    let healthCheckInFlight = false;

    const verifySessionHealth = async (forceClientRefresh = false) => {
      if (!active || healthCheckInFlight) return;
      healthCheckInFlight = true;
      try {
        if (forceClientRefresh) {
          await authService.refreshClientId(false).catch(() => {});
        }
        if (!authService.isAuthenticated()) return;
        const token = authService.getOAuthToken();
        const validation = await soundcloudApi.validateCurrentSession();
        if (!active || token !== authService.getOAuthToken()) return;
        if (validation.unauthorized) {
          void authService.expireSession().catch(() => {});
        } else if (validation.user) {
          setCurrentUser(validation.user);
          authService.setUser(validation.user);
        }
        lastHealthCheckAt = Date.now();
      } finally {
        healthCheckInFlight = false;
      }
    };

    authService.whenReady().then(async () => {
      if (!active) return;
      if (!authService.isAuthenticated()) {
        // Attempt silent recovery from Electron cookie store before prompting login.
        const recovered = await soundcloudApi.syncSessionFromCookies().catch(() => ({ success: false }));
        if (!active) return;
        if (!recovered.success) {
          const refreshed = await authService.refreshOAuthSession().catch(() => null);
          if (!active) return;
          if (!refreshed) {
            setIsLoginModalOpen(true);
          } else {
            await verifySessionHealth(false);
          }
        } else {
          const user = authService.getSession().user;
          if (user) setCurrentUser(user);
        }
      } else {
        await verifySessionHealth(false);
      }
      if (active) setAuthReady(true);
    });

    const unsubAuth = authService.subscribe((session) => {
      if (!active) return;
      if (!session.oauthToken) {
        setCurrentUser(null);
      } else if (session.user) {
        setCurrentUser(session.user);
      }
    });

    const unsubExpired = authService.subscribeSessionExpired(() => {
      if (!active) return;
      setCurrentUser(null);
      setIsLoginModalOpen(true);
      addToast(i18n.t('sessionExpiredToast'), 'warning');
    });

    const handleResumeOrFocus = () => {
      if (!active) return;
      if (Date.now() - lastHealthCheckAt < 120_000) return;
      void verifySessionHealth(true);
    };

    const unsubResume = window.electronAPI?.onAppResumed?.(() => {
      lastHealthCheckAt = 0;
      void verifySessionHealth(true);
    });

    const unsubNet = window.electronAPI?.onNetworkStatusChanged?.(() => {
      if (!active) return;
      if (authService.isAuthenticated() && !authService.getSession().user) {
        void verifySessionHealth(false);
      }
    });

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        handleResumeOrFocus();
      }
    };

    window.addEventListener('focus', handleResumeOrFocus);
    document.addEventListener('visibilitychange', handleVisibility);
    const keepAliveTimer = setInterval(() => {
      void verifySessionHealth(true);
    }, 15 * 60_000);

    return () => {
      active = false;
      unsubAuth();
      unsubExpired();
      unsubResume?.();
      unsubNet?.();
      window.removeEventListener('focus', handleResumeOrFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
      clearInterval(keepAliveTimer);
    };
  }, []);

  const [lyricsSyncOffset, setLyricsSyncOffset] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('sc_lyrics_sync_offset');
      if (saved !== null) {
        const val = parseFloat(saved);
        if (!isNaN(val)) return val;
      }
    } catch {}
    return 0.85;
  });

  useEffect(() => {
    const handleStorage = (e: StorageEvent | Event) => {
      try {
        const saved = localStorage.getItem('sc_lyrics_sync_offset');
        if (saved !== null) {
          const val = parseFloat(saved);
          if (!isNaN(val)) setLyricsSyncOffset(val);
        }
      } catch {}
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  useEffect(() => {

    setCurrentLyricsData(null);

    if (!currentTrack) {
      return;
    }
    const request = new AbortController();
    lyricsService
      .fetchLyrics(
        currentTrack.title,
        currentTrack.artist,
        currentTrack.id,
        currentTrack.description,
        currentTrack.duration,
        request.signal
      )
      .then((data) => {
        if (!request.signal.aborted) setCurrentLyricsData(data);
      });
    return () => {
      request.abort();
    };
  }, [currentTrack?.id]);

  const activeLyricInfo = useMemo(() => {
    if (!currentLyricsData?.lines || currentLyricsData.lines.length === 0) {
      return { activeLyric: '', nextLyric: '' };
    }
    const t = currentTime + lyricsSyncOffset;
    let activeIdx = -1;
    for (let i = 0; i < currentLyricsData.lines.length; i++) {
      if (t >= currentLyricsData.lines[i].time) {
        activeIdx = i;
      } else {
        break;
      }
    }
    if (activeIdx >= 0) {
      return {
        activeLyric: currentLyricsData.lines[activeIdx].text,
        nextLyric: currentLyricsData.lines[activeIdx + 1]?.text || '',
      };
    }
    return {
      activeLyric: '',
      nextLyric: currentLyricsData.lines[0]?.text || '',
    };
  }, [currentLyricsData, currentTime, lyricsSyncOffset]);

  const handleNext = useCallback(async (forceSkipRepeat = true) => {
    let nextTrack = queueService.next(forceSkipRepeat);

    if (!nextTrack && currentTrack && repeatMode !== 'all') {
      try {
        const related = await soundcloudApi.getRelatedTracks(currentTrack.id, 20);
        if (related.length > 0) {
          queueService.appendUnique(related);
          setTracks((prev) => {
            const existingIds = new Set(prev.map((t) => t.id));
            const fresh = related.filter((t) => !existingIds.has(t.id));
            return [...prev, ...fresh];
          });
          nextTrack = queueService.next(forceSkipRepeat);
        }
      } catch {}
    }

    if (!nextTrack && tracks.length > 0) {
      const currentId = currentTrack?.id;
      const curIdx = tracks.findIndex((t) => t.id === currentId);
      if (curIdx !== -1 && curIdx + 1 < tracks.length) {
        nextTrack = tracks[curIdx + 1];
        queueService.play(nextTrack, tracks);
      } else if (repeatMode === 'all') {
        nextTrack = tracks[0];
        queueService.play(nextTrack, tracks);
      }
    }
    if (nextTrack) {
      setCurrentTrack(nextTrack);
      setDuration(nextTrack.duration || 0);
      setProgress(0);
      setCurrentTime(0);
      audioService.playTrack(nextTrack);
    }
  }, [currentTrack, tracks, repeatMode]);

  const handlePrev = useCallback(() => {
    if (currentTime > 3) {
      audioService.seek(0);
      return;
    }
    let prevTrack = queueService.prev(true);
    if (!prevTrack && tracks.length > 0) {
      const currentId = currentTrack?.id;
      const curIdx = tracks.findIndex((t) => t.id === currentId);
      if (curIdx > 0) {
        prevTrack = tracks[curIdx - 1];
        queueService.play(prevTrack, tracks);
      } else if (repeatMode === 'all') {
        prevTrack = tracks[tracks.length - 1];
        queueService.play(prevTrack, tracks);
      }
    }
    if (prevTrack) {
      setCurrentTrack(prevTrack);
      setDuration(prevTrack.duration || 0);
      setProgress(0);
      setCurrentTime(0);
      audioService.playTrack(prevTrack);
    }
  }, [currentTime, currentTrack, tracks, repeatMode]);

  useEffect(() => {
    audioService.setNavigationCallbacks(
      () => handleNext(true),
      () => handlePrev()
    );
  }, [handleNext, handlePrev]);

  useEffect(() => {
    if (!isPlaying || progress < 0.6) return;
    const nextInQueue = queueService.peekNext();
    if (nextInQueue && !(nextInQueue as any).streamUrl) {
      soundcloudApi.getTrackStreamUrl(nextInQueue).catch(() => {});
    }
  }, [isPlaying, progress]);

  useEffect(() => {
    if (!currentTrack || repeatMode === 'one') return;
    const qState = queueService.getState();
    const remainingAhead = Math.max(0, qState.items.length - 1 - qState.currentIndex);
    if (remainingAhead <= 3) {
      let isCurrent = true;
      soundcloudApi.getRelatedTracks(currentTrack.id, 20).then((related) => {
        if (!isCurrent || !related || related.length === 0) return;
        const added = queueService.appendUnique(related);
        if (added > 0) {
          setTracks((prev) => {
            const existingIds = new Set(prev.map((t) => t.id));
            const fresh = related.filter((t) => !existingIds.has(t.id));
            return fresh.length > 0 ? [...prev, ...fresh] : prev;
          });
        }
      }).catch(() => {});
      return () => {
        isCurrent = false;
      };
    }
  }, [currentTrack?.id, repeatMode]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable ||
          target.closest('input, textarea, select, [contenteditable="true"]'))
      ) {
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        if (!authService.isAuthenticated()) {
          setIsLoginModalOpen(true);
          addToast(t('authRequired'), 'error');
          return;
        }
        audioService.togglePlay();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        audioService.seekBy(-5);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        audioService.seekBy(5);
      } else if (e.code === 'ArrowUp') {
        e.preventDefault();
        setVolume((v) => {
          const nv = Math.min(100, v + 5);
          audioService.setVolume(nv);
          return nv;
        });
      } else if (e.code === 'ArrowDown') {
        e.preventDefault();
        setVolume((v) => {
          const nv = Math.max(0, v - 5);
          audioService.setVolume(nv);
          return nv;
        });
      } else if (e.code === 'KeyM') {
        e.preventDefault();
        const nextVol = audioService.toggleMute();
        setVolume(nextVol);
      } else if (e.code === 'KeyL' && currentTrack) {
        e.preventDefault();
        void soundcloudApi.toggleLocalLike(currentTrack.id).catch(() => {});
      } else if (e.code === 'KeyK' && currentTrack) {
        e.preventDefault();
        setIsLyricsOpen((prev: boolean) => !prev);
      } else if (e.code === 'KeyQ') {
        e.preventDefault();
        setIsQueueOpen((prev: boolean) => !prev);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentTrack]);

  useEffect(() => {
    const overlayState: OverlayState = {
      track: currentTrack,
      isPlaying,
      progress,
      currentTime,
      duration,
      activeLyric: activeLyricInfo.activeLyric,
      nextLyric: activeLyricInfo.nextLyric,
      themeAccent,
      volume,
      speed,
    };

    if (window.electronAPI?.sendOverlayState) {
      window.electronAPI.sendOverlayState(overlayState);
    }
    try {
      const bc = new BroadcastChannel('sc_overlay_channel');
      bc.postMessage({ type: 'state', payload: overlayState });
      bc.close();
    } catch {}
  }, [currentTrack, isPlaying, progress, currentTime, duration, activeLyricInfo, themeAccent, volume, speed]);

  useEffect(() => {
    let lastCmdAction = '';
    let lastCmdTime = 0;

    const handleOverlayCommand = (cmd: { action: string; payload?: any }) => {
      if (!cmd) return;
      const now = Date.now();
      if (cmd.action === lastCmdAction && now - lastCmdTime < 200) {
        return;
      }
      lastCmdAction = cmd.action;
      lastCmdTime = now;

      switch (cmd.action) {
        case 'play-pause':
          if (!authService.isAuthenticated()) {
            setIsLoginModalOpen(true);
            addToast(t('authRequired'), 'error');
            return;
          }
          if (currentTrack) {
            audioService.togglePlay();
          } else if (tracks.length > 0) {
            handleTrackPlay(tracks[0]);
          }
          break;
        case 'next':
          handleNext(true);
          break;
        case 'prev':
          handlePrev();
          break;
        case 'seek':
          if (typeof cmd.payload === 'number') {
            let ratio = cmd.payload;
            if (ratio > 1 && currentTrack?.duration) {
              ratio = ratio / currentTrack.duration;
            }
            const clamped = Math.max(0, Math.min(1, ratio));
            audioService.seek(clamped);
            setProgress(clamped);
          }
          break;
        case 'set-speed':
          if (typeof cmd.payload === 'number') {
            const clamped = Math.max(0.5, Math.min(2.5, cmd.payload));
            audioService.setSpeed(clamped);
            setSpeed(clamped);
          }
          break;
        case 'set-volume':
          if (typeof cmd.payload === 'number') {
            const clamped = Math.max(0, Math.min(100, Math.round(cmd.payload)));
            audioService.setVolume(clamped);
            setVolume(clamped);
          }
          break;
        case 'toggle-mute': {
          const nextVol = audioService.toggleMute();
          setVolume(nextVol);
          break;
        }
        case 'toggle-like':
          if (currentTrack?.id) {
            handleLikeToggle(currentTrack.id);
          }
          break;
      }
    };

    let unsub: (() => void) | undefined;
    if (window.electronAPI?.onOverlayCommand) {
      unsub = window.electronAPI.onOverlayCommand(handleOverlayCommand);
    }

    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel('sc_overlay_channel');
      bc.onmessage = (e) => {
        if (e.data?.type === 'action') {
          handleOverlayCommand({ action: e.data.action, payload: e.data.payload });
        }
      };
    } catch {}

    return () => {
      if (unsub) unsub();
      if (bc) bc.close();
    };
  }, [currentTrack, tracks, handleNext, handlePrev]);

  useEffect(() => {

    try {
      const raw = localStorage.getItem('sc_playback_session');
      if (raw) {
        const saved = JSON.parse(raw);
        if (typeof saved.volume === 'number' && !isNaN(saved.volume)) {
          setVolume(saved.volume);
          audioService.setVolume(saved.volume);
        } else {
          audioService.setVolume(volume);
        }
        if (Array.isArray(saved.items) && saved.items.length > 0) {
          queueService.restoreState({
            items: saved.items,
            currentIndex: saved.currentIndex,
            shuffle: saved.shuffle,
            repeat: saved.repeat,
          });
          setTracks(saved.items);
          setShuffle(Boolean(saved.shuffle));
          setRepeatMode(saved.repeat === 'one' || saved.repeat === 'all' ? saved.repeat : 'off');
          const restoredTrack = queueService.getCurrentTrack();
          if (restoredTrack) {
            const pos = typeof saved.currentTime === 'number' ? saved.currentTime : 0;
            const dur = restoredTrack.duration || 0;
            setCurrentTrack(restoredTrack);
            setDuration(dur);
            setCurrentTime(pos);
            setProgress(dur > 0 ? Math.min(1, pos / dur) : 0);
            audioService.restoreTrackState(restoredTrack, pos);
          }
        }
      } else {
        audioService.setVolume(volume);
      }
    } catch {
      audioService.setVolume(volume);
    }

    const unsubAudio = audioService.subscribe((state) => {
      setIsPlaying(state.isPlaying);
      setIsBuffering(state.isBuffering);
      setCurrentTime(state.currentTime);
      setProgress(state.progress);
      setSpeed(state.speed);
      setSleepTimerSeconds(state.sleepTimerSeconds);
      if (state.duration > 0) {
        setDuration(state.duration);
      }
    });

    audioService.setOnError((track, message) => {
      addToast(`${track.title}: ${message}`, 'error');
    });

    const unsubDownloads = downloaderService.subscribe((items) => {
      setDownloads(items);
      const activeIds = new Set(
        items.filter((i) => i.status === 'downloading').map((i) => i.trackId)
      );
      setDownloadingIds(activeIds);
    });

    const unsubTheme = themeService.subscribe(() => {
      setCustomBg(themeService.getBackground());
      setThemeAccent(themeService.getTheme()?.colors?.accent || '#ff5500');
      setVisualizerMode(themeService.getVisualizerMode());
    });

    const unsubLikes = soundcloudApi.subscribeLikes((trackId, isLiked) => {
      setTracks((prev) =>
        prev.map((t) => (t.id === trackId ? { ...t, liked: isLiked } : t))
      );
      setCurrentTrack((prev) =>
        prev && prev.id === trackId ? { ...prev, liked: isLiked } : prev
      );
    });

    const unsubNetworkErr = soundcloudApi.subscribeNetworkErrors((msg, status) => {
      const message = status === 429 ? i18n.t('soundCloudRateLimited') : `${i18n.t('networkError')}: ${msg}`;
      addToast(message, 'warning');
    });

    return () => {
      unsubAudio();
      unsubDownloads();
      unsubTheme();
      unsubLikes();
      unsubNetworkErr();
    };
  }, []);

  useEffect(() => {
    const saveSession = () => {
      try {
        const qState = queueService.getState();
        const itemsToSave = qState.items.slice(0, 50).map((tr) => {
          const { streamUrl: _stream, track_authorization: _authorization, media: _media, ...rest } = tr;
          return rest;
        });
        localStorage.setItem(
          'sc_playback_session',
          JSON.stringify({
            items: itemsToSave,
            currentIndex: Math.min(qState.currentIndex, Math.max(0, itemsToSave.length - 1)),
            shuffle,
            repeat: repeatMode,
            volume,
            currentTime: audioService.getCurrentTime(),
          })
        );
      } catch {}
    };
    saveSession();
    const timer = setInterval(saveSession, 4000);
    window.addEventListener('beforeunload', saveSession);
    return () => {
      clearInterval(timer);
      window.removeEventListener('beforeunload', saveSession);
    };
  }, [currentTrack?.id, shuffle, repeatMode, volume]);

  useEffect(() => {
    if (currentTrack) {
      soundcloudApi.getTrackComments(currentTrack.id).catch(() => []).then((cList) => {
        setCurrentTrackComments(cList);
      });
    } else {
      setCurrentTrackComments([]);
    }
  }, [currentTrack]);

  useEffect(() => {
    audioService.setOnEnded(() => {
      if (repeatMode === 'one') {
        if (currentTrack) {
          audioService.seek(0);
          audioService.togglePlay();
        }
      } else {
        handleNext(false);
      }
    });
    audioService.setRepeat(repeatMode === 'one');
  }, [handleNext, repeatMode, currentTrack]);

  const loadUserData = useCallback(async () => {
    if (!authService.isAuthenticated()) {
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const user = await soundcloudApi.getCurrentUser();
      if (user) {
        setCurrentUser(user);
        authService.setUser(user);
      }
    } catch {
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadUserData();
  }, [loadUserData]);

  const handleTrackPlay = (track: Track, list?: Track[]) => {
    if (!authService.isAuthenticated()) {
      setIsLoginModalOpen(true);
      addToast(t('authRequired'), 'error');
      return;
    }

    if (currentTrack?.id === track.id) {
      if (isPlaying) {
        audioService.togglePlay();
      } else {
        if (currentTime >= (duration - 0.5) || duration === 0) {
          audioService.playTrack(track, true);
        } else {
          audioService.togglePlay();
        }
      }
    } else {
      const effectiveList = list && list.length > 0 ? list : tracks.length > 0 ? tracks : [track];
      setTracks(effectiveList);
      queueService.play(track, effectiveList);
      setCurrentTrack(track);
      setDuration(track.duration || 0);
      setProgress(0);
      setCurrentTime(0);
      audioService.playTrack(track);
    }
  };

  const handleSelectPlaylist = (p: Playlist) => {
    if (!authService.isAuthenticated()) {
      setIsLoginModalOpen(true);
      addToast(t('authRequired'), 'error');
      return;
    }

    setCurrentPlaylist(p);
    setTracks(p.tracks);
    navigate(`/playlist/${p.id}`, { state: { playlist: p } });
  };

  const handleLikeToggle = async (id: number) => {
    const isNowLiked = await soundcloudApi.toggleLocalLike(id).catch(() => undefined);
    if (isNowLiked === undefined) return;
    const track = soundcloudApi.getTrack(id);
    const title = track ? track.title : 'Track';
    addToast(isNowLiked ? `${t('trackLiked')}: ${title}` : `${t('trackUnliked')}: ${title}`, 'success');
  };

  const handleDownload = async (id: number) => {
    const track = soundcloudApi.getTrack(id) || tracks.find((tr) => tr.id === id);
    if (!track) return;
    addToast(`${t('downloading')}: ${track.title}`, 'info');
    const ok = await downloaderService.downloadTrack(track);
    if (!ok) {
      const failed = downloads.find((d) => d.trackId === id && d.status === 'error');
      if (failed?.error) addToast(failed.error, 'error');
    }
  };

  const handlePlayAll = (playlistTracks: Track[]) => {
    const firstTrack = playlistTracks[0];
    if (!firstTrack) return;

    if (!authService.isAuthenticated()) {
      setIsLoginModalOpen(true);
      addToast(t('authRequired'), 'error');
      return;
    }
    setTracks(playlistTracks);
    queueService.play(firstTrack, playlistTracks);
    setCurrentTrack(firstTrack);
    setDuration(firstTrack.duration || 0);
    setProgress(0);
    setCurrentTime(0);
    audioService.playTrack(firstTrack);
  };

  const handleDownloadAll = async () => {
    setIsDownloadingAll(true);
    addToast(`Preparing ${tracks.length} tracks to download...`, 'info');
    try {
      await downloaderService.downloadPlaylist(tracks);
    } catch (error) {
      addToast(error instanceof Error ? error.message : 'Download failed', 'error');
    } finally {
      setIsDownloadingAll(false);
    }
  };

  const handleSeek = (seekProgress: number) => {
    audioService.seek(seekProgress);
  };

  const handleVolumeChange = (newVolume: number) => {
    setVolume(newVolume);
    audioService.setVolume(newVolume);
  };

  const handleOpenCommentsModal = (trackToComment?: Track) => {
    const t = trackToComment || currentTrack;
    if (t) {
      setCommentTrack(t);
      setIsCommentsOpen(true);
    }
  };

  const handleCycleRepeat = () => {
    const next = queueService.cycleRepeat();
    setRepeatMode(next);
  };

  const handleToggleShuffle = () => {
    const next = !shuffle;
    setShuffle(next);
    queueService.setShuffle(next);
  };

  const isPlayerDownloading = currentTrack
    ? downloadingIds.has(currentTrack.id)
    : false;

  const resolvedBgSrc = useMemo(() => {
    if (!customBg.url) return '';
    const raw = customBg.url.trim();
    if (/^[a-zA-Z]:[\\/]/.test(raw)) {
      return `local-media://asset/${raw.replace(/\\/g, '/')}`;
    }
    if (raw.startsWith('file:///')) {
      const pathPart = raw.replace(/^file:\/\/\//, '');
      return `local-media://asset/${pathPart}`;
    }
    if (raw.startsWith('local-media://') && !raw.startsWith('local-media://asset/')) {
      const pathPart = raw.replace(/^local-media:\/*/, '');
      return `local-media://asset/${pathPart}`;
    }
    return raw;
  }, [customBg.url]);

  const isBgVideo = useMemo(() => {
    return customBg.type === 'video' || /\.(mp4|webm|m4v|mov)(\?.*)?$/i.test(customBg.url || '');
  }, [customBg.type, customBg.url]);

  const bgFitClass = useMemo(() => {
    const fit = customBg.fit || 'cover';
    if (fit === 'contain') return 'object-contain';
    if (fit === 'center') return 'object-none';
    return 'object-cover';
  }, [customBg.fit]);

  const isLivePresetBg = resolvedBgSrc.startsWith('live-preset://');
  const hasActiveBg = customBg.type !== 'none' && Boolean(resolvedBgSrc);

  return (
    <div
      className={`min-h-screen ${
        hasActiveBg ? 'bg-transparent sc-has-custom-bg' : 'bg-sc-bg'
      } text-white flex flex-col relative pb-20`}
    >
      {hasActiveBg && (
        <div className="sc-bg-layer">

          {!isLivePresetBg && customBg.fit === 'contain' && (
            isBgVideo ? (
              <video
                src={resolvedBgSrc}
                autoPlay
                loop
                muted
                playsInline
                className="sc-ambient-glow"
              />
            ) : (
              <img
                src={resolvedBgSrc}
                alt=""
                className="sc-ambient-glow"
              />
            )
          )}

          {isLivePresetBg ? (
            <LiveWallpaperCanvas
              key={resolvedBgSrc}
              presetUrl={resolvedBgSrc}
              blur={customBg.blur}
              className="w-full h-full"
            />
          ) : isBgVideo ? (
            <video
              key={resolvedBgSrc}
              src={resolvedBgSrc}
              autoPlay
              loop
              muted
              playsInline
              preload="auto"
              className={`w-full h-full ${bgFitClass} transition-opacity duration-300`}
              style={{ filter: `blur(${customBg.blur}px)` }}
              onError={(e) => {
                console.warn('Video background failed to load:', e);
              }}
            />
          ) : (
            <img
              key={resolvedBgSrc}
              src={resolvedBgSrc}
              alt="Custom background"
              className={`w-full h-full ${bgFitClass} transition-opacity duration-300`}
              style={{ filter: `blur(${customBg.blur}px)` }}
              onError={(e) => {
                console.warn('Image background failed to load:', e);
              }}
            />
          )}

          {customBg.vignette !== false && (
            <div className="sc-vignette pointer-events-none" />
          )}

          <div
            className="absolute inset-0 bg-[#0a0a0d] pointer-events-none transition-opacity duration-200"
            style={{ opacity: (customBg.opacity / 100) * 0.55 }}
          />
        </div>
      )}

      <BackgroundVisualizer
        mode={visualizerMode}
        accentColor={themeAccent}
        isPlaying={isPlaying && !isBuffering}
        artworkUrl={customBg.type === 'none' ? currentTrack?.artwork : undefined}
      />

      <Header
        onOpenLogin={() => setIsLoginModalOpen(true)}
        activeDownloadsCount={downloadingIds.size}
      />

      <main className="mx-auto max-w-[1400px] w-full flex-1 relative z-10 flex flex-col">
        <div key={location.pathname} className="sc-page-enter flex-1 flex flex-col">
        <Routes>
          <Route
            path="/"
            element={
              <HomeView
                currentTrackId={currentTrack?.id ?? null}
                isPlaying={isPlaying}
                downloadingIds={downloadingIds}
                onTrackPlay={(t, l) => handleTrackPlay(t, l)}
                onLikeToggle={handleLikeToggle}
                onDownload={handleDownload}
                onSelectPlaylist={handleSelectPlaylist}
                onOpenComments={handleOpenCommentsModal}
                onNavigateTab={(tab) => {
                  if (tab === 'Playlists') navigate('/playlists');
                  else if (tab === 'Library') navigate('/library');
                  else if (tab === 'Stream') navigate('/feed');
                }}
              />
            }
          />
          <Route
            path="/feed"
            element={
              <FeedView
                onPlayTrack={(t, l) => handleTrackPlay(t, l)}
                currentTrack={currentTrack}
                isPlaying={isPlaying}
                progress={progress}
                duration={duration}
                onSeek={handleSeek}
                onLikeTrack={(t) => handleLikeToggle(t.id)}
                onDownloadTrack={(t) => handleDownload(t.id)}
                onOpenComments={handleOpenCommentsModal}
                onSelectPlaylist={handleSelectPlaylist}
                onOpenLogin={() => setIsLoginModalOpen(true)}
              />
            }
          />
          <Route
            path="/library"
            element={
              <LibraryView
                currentTrackId={currentTrack?.id ?? null}
                isPlaying={isPlaying}
                downloadingIds={downloadingIds}
                onTrackPlay={(t, l) => handleTrackPlay(t, l)}
                onLikeToggle={handleLikeToggle}
                onDownload={handleDownload}
                onPlayAll={handlePlayAll}
                onOpenComments={handleOpenCommentsModal}
              />
            }
          />
          <Route
            path="/playlists"
            element={
              <PlaylistsView
                currentTrackId={currentTrack?.id ?? null}
                isPlaying={isPlaying}
                downloadingIds={downloadingIds}
                onTrackPlay={(t, l) => handleTrackPlay(t, l)}
                onLikeToggle={handleLikeToggle}
                onDownload={handleDownload}
                onSelectPlaylist={handleSelectPlaylist}
                onOpenComments={handleOpenCommentsModal}
              />
            }
          />
          <Route
            path="/search"
            element={
              <SearchResultsView
                onPlayTrack={(t, l) => handleTrackPlay(t, l)}
                currentTrack={currentTrack}
                isPlaying={isPlaying}
                onLikeTrack={(t) => handleLikeToggle(t.id)}
                onDownloadTrack={(t) => handleDownload(t.id)}
                onSelectPlaylist={handleSelectPlaylist}
              />
            }
          />
          <Route
            path="/tracks/:id"
            element={
              <TrackPageView
                onPlayTrack={(t, l) => handleTrackPlay(t, l)}
                currentTrack={currentTrack}
                isPlaying={isPlaying}
                progress={progress}
                currentTime={currentTime}
                duration={duration}
                onSeek={handleSeek}
                onLikeTrack={(t) => handleLikeToggle(t.id)}
                onDownloadTrack={(t) => handleDownload(t.id)}
              />
            }
          />
          <Route
            path="/artist/:query"
            element={
              <ArtistView
                currentTrackId={currentTrack?.id ?? null}
                isPlaying={isPlaying}
                downloadingIds={downloadingIds}
                onTrackPlay={(t, l) => handleTrackPlay(t, l)}
                onLikeToggle={handleLikeToggle}
                onDownload={handleDownload}
                onSelectPlaylist={handleSelectPlaylist}
                onOpenComments={handleOpenCommentsModal}
              />
            }
          />
          <Route
            path="/settings"
            element={<SettingsView
              onOpenLogin={() => setIsLoginModalOpen(true)}
              discordPresenceEnabled={discordPresenceEnabled}
              onDiscordPresenceChange={setDiscordPresenceEnabled}
            />}
          />
          <Route
            path="/profile"
            element={
              <ProfileView
                user={currentUser}
                currentTrackId={currentTrack?.id ?? null}
                isPlaying={isPlaying}
                downloadingIds={downloadingIds}
                onTrackPlay={(t, l) => handleTrackPlay(t, l)}
                onLikeToggle={handleLikeToggle}
                onDownload={handleDownload}
                onOpenLogin={() => setIsLoginModalOpen(true)}
              />
            }
          />
          <Route
            path="/downloads"
            element={<DownloadsView downloads={downloads} />}
          />
          <Route
            path="/playlist/:id"
            element={
              <PlaylistDetailView
                currentTrackId={currentTrack?.id ?? null}
                isPlaying={isPlaying}
                downloadingIds={downloadingIds}
                onTrackPlay={(t, l) => handleTrackPlay(t, l)}
                onLikeToggle={handleLikeToggle}
                onDownload={handleDownload}
                onOpenComments={handleOpenCommentsModal}
              />
            }
          />
          <Route
            path="/stream"
            element={<Navigate to="/feed" replace />}
          />
        </Routes>
        </div>
      </main>

      {currentTrack && (
        <MiniPlayer
          track={currentTrack}
          isPlaying={isPlaying}
          isBuffering={isBuffering}
          progress={progress}
          currentTime={currentTime}
          duration={duration}
          volume={volume}
          shuffle={shuffle}
          repeatMode={repeatMode}
          liked={currentTrack?.liked ?? false}
          downloading={isPlayerDownloading}
          queueCount={queueService.getState().items.length}
          isQueueOpen={isQueueOpen}
          comments={currentTrackComments}
          speed={speed}
          sleepTimerSeconds={sleepTimerSeconds}
          onPlayPause={() => audioService.togglePlay()}
          onPrev={handlePrev}
          onNext={handleNext}
          onSeek={handleSeek}
          onVolume={handleVolumeChange}
          onShuffle={handleToggleShuffle}
          onRepeat={handleCycleRepeat}
          onLike={() => currentTrack && handleLikeToggle(currentTrack.id)}
          onDownload={() => currentTrack && handleDownload(currentTrack.id)}
          onToggleQueue={() => setIsQueueOpen(!isQueueOpen)}
          onOpenComments={() => handleOpenCommentsModal()}
          onOpenLyrics={() => setIsLyricsOpen(true)}
          onTrackTitleClick={() => navigate(`/tracks/${currentTrack.id}`)}
          onArtistClick={(artist) => navigate(`/artist/${encodeURIComponent(currentTrack.artistId ? String(currentTrack.artistId) : artist)}`)}
        />
      )}

      <QueuePanel
        isOpen={isQueueOpen}
        onClose={() => setIsQueueOpen(false)}
        onPlayTrack={(t) => handleTrackPlay(t)}
        isPlaying={isPlaying}
        onPlayPause={() => audioService.togglePlay()}
      />

      <LoginModal
        isOpen={isLoginModalOpen}
        onClose={() => setIsLoginModalOpen(false)}
        onLoginSuccess={loadUserData}
        required={authReady && !authService.isAuthenticated()}
      />

      <CommentsModal
        track={commentTrack}
        currentTime={currentTime}
        isOpen={isCommentsOpen}
        onClose={() => setIsCommentsOpen(false)}
        onSeek={(sec) => {
          if (currentTrack && currentTrack.duration > 0) {
            audioService.seek(sec / currentTrack.duration);
          }
        }}
      />

      <LyricsModal
        track={currentTrack}
        currentTime={currentTime}
        isOpen={isLyricsOpen}
        onClose={() => setIsLyricsOpen(false)}
        onSeek={(sec) => {
          if (currentTrack && currentTrack.duration > 0) {
            audioService.seek(sec / currentTrack.duration);
          }
        }}
      />

      <div className="fixed bottom-24 right-6 z-50 flex flex-col gap-2 pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="flex items-center gap-2.5 rounded-sc-card bg-sc-surface-2/95 border border-sc-border-strong px-4 py-2.5 shadow-2xl backdrop-blur-md text-xs font-semibold text-white pointer-events-auto animate-in slide-in-from-right-4 duration-200"
          >
            {t.type === 'success' ? (
              <CheckCircle2 size={16} className="text-emerald-400 shrink-0" />
            ) : t.type === 'error' ? (
              <AlertCircle size={16} className="text-red-400 shrink-0" />
            ) : t.type === 'warning' ? (
              <AlertCircle size={16} className="text-amber-400 shrink-0" />
            ) : (
              <Info size={16} className="text-sc-accent shrink-0" />
            )}
            <span className="truncate max-w-xs">{t.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function App() {
  return (
    <HashRouter>
      <Routes>
        <Route path="/overlay" element={<ErrorBoundary><DesktopOverlay /></ErrorBoundary>} />
        <Route path="/*" element={<ErrorBoundary><AppContent /></ErrorBoundary>} />
      </Routes>
    </HashRouter>
  );
}

export default App;
