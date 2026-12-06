import React, { useState, useEffect, useRef } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  ArrowUpRight,
  X,
  Mic2,
  Music2,
  Sliders,
  GripVertical,
  Clock,
  Volume2,
  Volume1,
  VolumeX,
  Heart,
} from 'lucide-react';
import { OverlayState } from '@/types';
import { useI18n } from '@/services/i18n';

import layout from '../../electron/overlay-layout.json';

const roundedRadius = { pill: 25, expanded: 24, squircle: 16 };

export default function DesktopOverlay() {
  const { t } = useI18n();

  const [state, setState] = useState<OverlayState>({
    track: null,
    isPlaying: false,
    progress: 0,
    currentTime: 0,
    duration: 0,
    activeLyric: '',
    nextLyric: '',
    themeAccent: '#ff5500',
    volume: 75,
  });

  const [mode, setMode] = useState<'compact' | 'expanded'>(() => {
    return localStorage.getItem('sc_overlay_mode') === 'expanded' ? 'expanded' : 'compact';
  });

  const [shapeStyle, setShapeStyle] = useState<'pill' | 'squircle'>(() => {
    return localStorage.getItem('sc_overlay_shape') === 'squircle' ? 'squircle' : 'pill';
  });

  const [{ width: cardWidth, anchor }, setCardSize] = useState<{
    width: number;
    anchor?: 'left' | 'right';
  }>(() => {
    const saved = Number.parseInt(localStorage.getItem('sc_overlay_width') || '', 10);
    return { width: Math.max(layout.minWidth, Math.min(layout.maxWidth, saved || layout.defaultWidth)) };
  });

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [volume, setVolume] = useState<number>(75);

  const [systemTime, setSystemTime] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => {
      setSystemTime(new Date());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (typeof state.volume === 'number' && !isNaN(state.volume)) {
      setVolume(state.volume);
    }
  }, [state.volume]);

  const [scrubRatio, setScrubRatio] = useState<number | null>(null);
  const progressBarRef = useRef<HTMLDivElement>(null);
  const cancelGestureRef = useRef<(() => void) | null>(null);
  const isWindows = window.electronAPI?.platform === 'win32';
  const nativeDrag = window.electronAPI?.overlayNativeDrag;
  const padding = isWindows ? layout.windowsPadding : layout.defaultPadding;
  const cardHeight = (mode === 'compact' ? layout.compactHeight : layout.expandedHeight)
    + (isSettingsOpen ? layout.settingsHeight : 0);
  const radius = shapeStyle === 'squircle'
    ? roundedRadius.squircle
    : mode === 'compact' && !isSettingsOpen ? roundedRadius.pill : roundedRadius.expanded;

  const startGesture = (
    event: React.PointerEvent<HTMLElement>,
    move: (event: PointerEvent) => void,
    end?: (event?: PointerEvent) => void,
  ) => {
    if (event.button !== 0 || cancelGestureRef.current) return false;
    const target = event.currentTarget;
    const pointerId = event.pointerId;
    event.preventDefault();

    const finish = (upEvent?: PointerEvent) => {
      cancelGestureRef.current = null;
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onEnd, true);
      window.removeEventListener('pointercancel', onEnd, true);
      target.removeEventListener('lostpointercapture', onEnd);
      window.removeEventListener('blur', cancel);
      if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
      window.electronAPI?.setOverlayPointerCaptured?.(false);
      end?.(upEvent);
    };
    const cancel = () => finish();
    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      if (moveEvent.pointerType === 'mouse' && !(moveEvent.buttons & 1)) cancel();
      else move(moveEvent);
    };
    const onEnd = (endEvent: PointerEvent) => {
      if (endEvent.pointerId === pointerId) {
        finish(endEvent.type === 'pointerup' ? endEvent : undefined);
      }
    };

    target.setPointerCapture(pointerId);
    cancelGestureRef.current = cancel;
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onEnd, true);
    window.addEventListener('pointercancel', onEnd, true);
    target.addEventListener('lostpointercapture', onEnd);
    window.addEventListener('blur', cancel);
    window.electronAPI?.setOverlayPointerCaptured?.(true);
    return true;
  };

  useEffect(() => () => cancelGestureRef.current?.(), []);

  const handleDragStart = (event: React.PointerEvent<HTMLElement>) => {
    let x = event.screenX;
    let y = event.screenY;
    let moved = false;
    startGesture(event, (moveEvent) => {
      const dx = moveEvent.screenX - x;
      const dy = moveEvent.screenY - y;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;
      if (dx || dy) window.electronAPI?.moveOverlay?.(dx, dy);
      x = moveEvent.screenX;
      y = moveEvent.screenY;
    });
  };

  const handleSeekStart = (event: React.PointerEvent<HTMLElement>) => {
    const rect = progressBarRef.current?.getBoundingClientRect();
    if (!rect?.width) return;
    const ratioAt = (clientX: number) => Math.max(0, Math.min(0.999, (clientX - rect.left) / rect.width));
    const started = startGesture(event, (moveEvent) => {
      setScrubRatio(ratioAt(moveEvent.clientX));
    }, (upEvent) => {
      setScrubRatio(null);
      if (!upEvent) return;
      const progress = ratioAt(upEvent.clientX);
      setState((prev) => ({ ...prev, progress }));
      handleAction('seek', progress);
    });
    if (started) setScrubRatio(ratioAt(event.clientX));
  };

  const handleResizeStart = (event: React.PointerEvent<HTMLElement>, edge: 'left' | 'right') => {
    const startX = nativeDrag ? event.clientX : event.screenX;
    let lastWidth = cardWidth;
    startGesture(event, (moveEvent) => {
      const x = nativeDrag ? moveEvent.clientX : moveEvent.screenX;
      const delta = (x - startX) * (edge === 'left' ? -1 : 1);
      const width = Math.max(layout.minWidth, Math.min(layout.maxWidth, Math.round(cardWidth + delta)));
      if (width === lastWidth) return;
      lastWidth = width;
      setCardSize({ width, anchor: edge === 'left' ? 'right' : 'left' });
    });
  };

  useEffect(() => {
    document.body.classList.add('overlay-mode');
    document.documentElement.classList.add('overlay-mode');
    return () => {
      document.body.classList.remove('overlay-mode');
      document.documentElement.classList.remove('overlay-mode');
    };
  }, []);

  useEffect(() => {
    if (window.electronAPI?.onOverlayState) {
      const unsub = window.electronAPI.onOverlayState((newState: OverlayState) => {
        if (newState) setState(newState);
      });
      return unsub;
    }
  }, []);

  useEffect(() => {
    try {
      const bc = new BroadcastChannel('sc_overlay_channel');
      bc.onmessage = (event) => {
        if (event.data?.type === 'state') {
          setState(event.data.payload);
        }
      };
      return () => bc.close();
    } catch {}
  }, []);

  useEffect(() => {
    localStorage.setItem('sc_overlay_mode', mode);
    localStorage.setItem('sc_overlay_width', String(cardWidth));
  }, [mode, cardWidth]);

  useEffect(() => {
    window.electronAPI?.resizeOverlay({ width: cardWidth, height: cardHeight, radius, anchor });
  }, [cardWidth, cardHeight, radius, anchor]);

  useEffect(() => {
    localStorage.setItem('sc_overlay_shape', shapeStyle);
  }, [shapeStyle]);

  const handleAction = (action: string, payload?: any) => {
    if (window.electronAPI?.sendOverlayAction) {
      window.electronAPI.sendOverlayAction(action, payload);
      return;
    }
    try {
      const bc = new BroadcastChannel('sc_overlay_channel');
      bc.postMessage({ type: 'action', action, payload });
      bc.close();
    } catch {}
  };

  const handleVolumeChange = (newVol: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(newVol)));
    setVolume(clamped);
    handleAction('set-volume', clamped);
  };

  const handleToggleMute = () => {
    handleAction('toggle-mute');
  };

  const handleRestoreApp = () => {
    if (window.electronAPI?.restoreMainWindow) {
      window.electronAPI.restoreMainWindow();
    } else {
      handleAction('restore');
    }
  };

  const handleClose = () => {
    handleAction('close');
  };

  const toggleMode = () => {
    setMode((prev) => (prev === 'compact' ? 'expanded' : 'compact'));
  };

  const accent = state.themeAccent || '#ff5500';
  const track = state.track;

  const currentRatio = scrubRatio !== null ? scrubRatio : state.progress || 0;
  const currentSeconds = Math.round(currentRatio * (state.duration || 0));

  const formatTime = (secs: number) => {
    if (!secs || isNaN(secs) || secs < 0) return '0:00';
    const mins = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${mins}:${s.toString().padStart(2, '0')}`;
  };

  const pcTimeFormatted = systemTime.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const pcTimeTooltip = `${systemTime.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })} • ${systemTime.toLocaleDateString()}`;

  return (
    <div
      className="box-border flex h-screen w-screen items-start justify-center overflow-hidden bg-transparent font-sans select-none"
      style={{ padding: `${padding.top}px ${padding.x}px ${padding.bottom}px` }}
    >
      <div
        data-overlay-card
        style={{ height: cardHeight, maxHeight: '100%', maxWidth: cardWidth, borderRadius: radius }}
        className={`relative flex w-full flex-col overflow-hidden border border-zinc-800/80 bg-[#0c0c0e] ${isWindows ? 'shadow-[0_5px_12px_rgba(0,0,0,0.65),0_2px_4px_rgba(0,0,0,0.55)]' : ''}`}
      >
        <div
          data-resize-handle="true"
          onPointerDown={(e) => handleResizeStart(e, 'left')}
          className="absolute left-0 top-[25px] z-50 flex h-6 w-2.5 -translate-y-1/2 touch-none items-center justify-center group cursor-ew-resize"
          title={t('overlayResizeTip')}
        >
          <div className="w-0.5 h-4 rounded-full bg-zinc-700/60 group-hover:bg-zinc-400 transition-colors" />
        </div>

        <div
          data-resize-handle="true"
          onPointerDown={(e) => handleResizeStart(e, 'right')}
          className="absolute right-0 top-[25px] z-50 flex h-6 w-2.5 -translate-y-1/2 touch-none items-center justify-center group cursor-ew-resize"
          title={t('overlayResizeTip')}
        >
          <div className="w-0.5 h-4 rounded-full bg-zinc-700/60 group-hover:bg-zinc-400 transition-colors" />
        </div>

        <div
          ref={progressBarRef}
          data-interactive="true"
          onPointerDown={handleSeekStart}
          className="absolute inset-x-0 top-0 z-40 h-2 touch-none cursor-pointer group/seek select-none"
          title={`${t('overlayScrubTip')}: ${formatTime(currentSeconds)} / ${formatTime(state.duration || 0)}`}
        >

          <div className="w-full h-[2.5px] group-hover/seek:h-[4px] bg-zinc-800 group-hover/seek:bg-zinc-700 transition-all relative overflow-visible">

            <div
              className="h-full relative pointer-events-none"
              style={{
                width: `${Math.min(100, Math.max(0, currentRatio * 100))}%`,
                backgroundColor: accent,
              }}
            >

              <div
                className={`absolute right-0 top-1/2 -translate-y-1/2 translate-x-1/2 w-2.5 h-2.5 rounded-full bg-white border border-black/40 shadow-sm transition-transform pointer-events-none ${
                  scrubRatio !== null ? 'scale-125 opacity-100' : 'opacity-0 group-hover/seek:opacity-100 scale-100'
                }`}
                style={{
                  boxShadow: `0 0 6px ${accent}`,
                }}
              />
            </div>
          </div>
        </div>

        <div
          className="flex h-[50px] shrink-0 items-center gap-1.5 px-3 py-1.5 min-[520px]:gap-2.5 min-[520px]:px-4"
        >

          <div
            onPointerDown={nativeDrag ? undefined : handleDragStart}
            style={nativeDrag ? ({ WebkitAppRegion: 'drag' } as React.CSSProperties) : undefined}
            className="flex h-6 w-5 shrink-0 touch-none cursor-grab items-center justify-center rounded text-zinc-500 transition-colors hover:text-white active:cursor-grabbing"
            title={t('overlayDragTip')}
          >
            <GripVertical size={14} />
          </div>

          <div
            data-interactive="true"
            className="relative shrink-0 cursor-pointer group"
            onClick={handleRestoreApp}
            title={t('overlayRestore')}
          >
            {track?.artwork ? (
              <img
                src={track.artwork}
                alt={track.title}
                className={`h-8 w-8 object-cover border-0 shadow-md transition-transform group-hover:scale-105 pointer-events-none ${
                  shapeStyle === 'pill' ? 'rounded-full' : 'rounded-lg'
                }`}
              />
            ) : (
              <div
                className={`h-8 w-8 bg-zinc-900 border-0 flex items-center justify-center text-zinc-400 ${
                  shapeStyle === 'pill' ? 'rounded-full' : 'rounded-lg'
                }`}
              >
                <Music2 size={15} />
              </div>
            )}
            {state.isPlaying && (
              <div
                className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border border-black animate-pulse shadow-sm"
                style={{ backgroundColor: accent }}
              />
            )}
          </div>

          <div
            onDoubleClick={handleRestoreApp}
            className="min-w-0 flex-1 pr-1"
            title={`2x: ${t('overlayRestore')}`}
          >
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-bold text-white truncate leading-snug">
                {track?.title || t('overlayPlaybackStopped')}
              </span>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-zinc-400 truncate leading-tight">
              <span className="truncate">{track?.artist || 'SoundCloud Desktop'}</span>
              {mode === 'compact' && state.activeLyric && (
                <>
                  <span className="text-zinc-600">•</span>
                  <span className="text-zinc-300 italic truncate font-medium" style={{ color: `${accent}ee` }}>
                    {state.activeLyric}
                  </span>
                </>
              )}
            </div>
          </div>

          {cardWidth >= 480 && (
            <div
              data-interactive="true"
              className="hidden min-[520px]:flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-zinc-900/90 hover:bg-zinc-800/80 border border-zinc-800/80 text-zinc-300 transition-colors select-none shrink-0"
              title={`${t('systemTime') || 'Время ПК'}: ${pcTimeTooltip}`}
            >
              <Clock size={11} className="shrink-0" style={{ color: accent }} />
              <span className="font-mono text-[11px] font-semibold tracking-tight text-zinc-200">
                {pcTimeFormatted}
              </span>
            </div>
          )}

          <div
            data-interactive="true"
            className="flex items-center gap-0.5 min-[520px]:gap-1.5 shrink-0"
          >
            <button
              onClick={() => handleAction('prev')}
              className="w-7 h-7 flex items-center justify-center rounded-full text-zinc-300 hover:text-white hover:bg-white/10 transition-colors"
              title={t('previous')}
            >
              <SkipBack size={14} fill="currentColor" />
            </button>

            <button
              onClick={() => handleAction('play-pause')}
              className="w-8 h-8 flex items-center justify-center rounded-full text-white shadow-md transition-transform active:scale-95 hover:brightness-110"
              style={{ backgroundColor: accent }}
              title={state.isPlaying ? t('pause') : t('play')}
            >
              {state.isPlaying ? (
                <Pause size={15} fill="white" />
              ) : (
                <Play size={15} fill="white" className="ml-0.5" />
              )}
            </button>

            <button
              onClick={() => handleAction('next')}
              className="w-7 h-7 flex items-center justify-center rounded-full text-zinc-300 hover:text-white hover:bg-white/10 transition-colors"
              title={t('next')}
            >
              <SkipForward size={14} fill="currentColor" />
            </button>

            {track && (
              <button
                onClick={() => {
                  setState((prev) =>
                    prev.track ? { ...prev, track: { ...prev.track, liked: !prev.track.liked } } : prev
                  );
                  handleAction('toggle-like');
                }}
                className={`w-7 h-7 flex items-center justify-center rounded-full transition-all active:scale-90 ${
                  track.liked
                    ? 'text-sc-accent hover:bg-sc-accent/15'
                    : 'text-zinc-400 hover:text-white hover:bg-white/10'
                }`}
                style={track.liked ? { color: accent } : undefined}
                title={track.liked ? t('unlike') || 'Убрать из избранного' : t('like') || 'В избранное'}
              >
                <Heart size={13} fill={track.liked ? 'currentColor' : 'none'} />
              </button>
            )}
          </div>

          <div
            data-interactive="true"
            className="flex shrink-0 items-center gap-0.5 border-l border-zinc-800/80 pl-1 min-[520px]:gap-1"
          >
            <button
              onClick={toggleMode}
              className={`w-7 h-7 flex items-center justify-center rounded-full transition-colors ${
                mode === 'expanded'
                  ? 'bg-white/20 text-white'
                  : 'text-zinc-400 hover:text-white hover:bg-white/10'
              }`}
              title={mode === 'expanded' ? t('overlayCompact') : t('overlayExpanded')}
            >
              <Mic2 size={13} style={mode === 'expanded' ? { color: accent } : undefined} />
            </button>

            <button
              onClick={() => setIsSettingsOpen((prev) => !prev)}
              className={`w-7 h-7 flex items-center justify-center rounded-full transition-all relative ${
                isSettingsOpen
                  ? 'bg-white/20 text-white ring-1 ring-white/30'
                  : 'text-zinc-400 hover:text-white hover:bg-white/10'
              }`}
              style={isSettingsOpen ? { color: accent } : undefined}
              title={`${t('overlaySettings') || 'Настройки формы и звука'}: ${
                shapeStyle === 'pill' ? 'Pill' : 'Squircle'
              } • ${volume}%`}
            >
              <Sliders size={12} />
              {volume === 0 && (
                <span
                  className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full border border-black bg-red-500 animate-pulse"
                  title="Звук выключен"
                />
              )}
            </button>

            <button
              onClick={handleRestoreApp}
              className="w-7 h-7 flex items-center justify-center rounded-full text-zinc-400 hover:text-white hover:bg-white/10 transition-colors"
              title={t('overlayRestore')}
            >
              <ArrowUpRight size={13} />
            </button>

            <button
              onClick={handleClose}
              className="w-6 h-6 flex items-center justify-center rounded-full text-zinc-500 hover:text-red-400 hover:bg-white/10 transition-colors"
              title={t('overlayClose')}
            >
              <X size={12} />
            </button>
          </div>
        </div>

        {isSettingsOpen && (
          <div
            data-interactive="true"
            className="flex h-[52px] shrink-0 items-center gap-2 border-t border-zinc-800/80 bg-[#09090b] px-3 py-2 text-xs min-[520px]:gap-3 min-[520px]:px-4"
          >

            <div className="flex items-center gap-1.5 shrink-0">
              <span className="mr-0.5 hidden text-[10px] font-bold uppercase tracking-wider text-zinc-500 min-[520px]:inline">
                {t('overlayShape') || 'Форма'}
              </span>
              <div className="flex items-center p-0.5 rounded-lg bg-zinc-900 border border-zinc-800">
                <button
                  type="button"
                  onClick={() => setShapeStyle('pill')}
                  className={`px-2 py-1 rounded-md text-[11px] font-medium transition-all flex items-center gap-1.5 ${
                    shapeStyle === 'pill'
                      ? 'bg-zinc-800 text-white shadow-sm font-semibold'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                  style={shapeStyle === 'pill' ? { borderLeft: `2px solid ${accent}` } : undefined}
                  title={t('overlayShapePill') || 'Капсула'}
                >
                  <span className="inline-block w-2.5 h-1.5 rounded-full border border-current" />
                  <span>Pill</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShapeStyle('squircle')}
                  className={`px-2 py-1 rounded-md text-[11px] font-medium transition-all flex items-center gap-1.5 ${
                    shapeStyle === 'squircle'
                      ? 'bg-zinc-800 text-white shadow-sm font-semibold'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                  style={shapeStyle === 'squircle' ? { borderLeft: `2px solid ${accent}` } : undefined}
                  title={t('overlayShapeSquircle') || 'Скругленный'}
                >
                  <span className="inline-block w-2 h-2 rounded-[3px] border border-current" />
                  <span>Box</span>
                </button>
              </div>
            </div>

            <div className="h-5 w-[1px] bg-zinc-800/80 shrink-0" />

            <div className="flex-1 min-w-0 flex items-center gap-2.5">
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleToggleMute}
                  className="p-1 rounded text-zinc-400 hover:text-white hover:bg-zinc-800/80 transition-colors"
                  title={volume === 0 ? 'Включить звук' : 'Выключить звук'}
                >
                  {volume === 0 ? (
                    <VolumeX size={14} className="text-red-400" />
                  ) : volume < 50 ? (
                    <Volume1 size={14} style={{ color: accent }} />
                  ) : (
                    <Volume2 size={14} style={{ color: accent }} />
                  )}
                </button>
                <span className="text-[10px] uppercase font-bold tracking-wider text-zinc-500 hidden sm:inline">
                  {t('overlayVolume') || 'Звук'}
                </span>
                <span
                  className="font-mono text-xs font-bold px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 min-w-[38px] text-center"
                  style={{ color: volume === 0 ? '#ef4444' : accent }}
                  title={t('overlayVolume')}
                >
                  {volume}%
                </span>
              </div>

              <div className="relative flex min-w-0 flex-1 items-center group/vol">
                <input
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  value={volume}
                  onChange={(e) => handleVolumeChange(parseInt(e.target.value, 10))}
                  className="w-full h-1.5 bg-zinc-800 rounded-lg appearance-none cursor-pointer focus:outline-none"
                  style={{
                    accentColor: accent,
                  }}
                />
              </div>

              <div className="hidden shrink-0 items-center gap-1 min-[540px]:flex">
                {[
                  { label: '0%', val: 0 },
                  { label: '50%', val: 50 },
                  { label: '100%', val: 100 },
                ].map((preset) => {
                  const isActive = volume === preset.val;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => handleVolumeChange(preset.val)}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono transition-colors ${
                        isActive
                          ? 'bg-zinc-800 text-white font-bold border border-zinc-700'
                          : 'text-zinc-500 hover:text-zinc-300 hover:bg-zinc-900'
                      }`}
                      style={isActive ? { color: accent } : undefined}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setIsSettingsOpen(false)}
              className="w-5 h-5 flex items-center justify-center rounded-full text-zinc-500 hover:text-white hover:bg-zinc-800 transition-colors shrink-0"
              title="Закрыть настройки"
            >
              <X size={11} />
            </button>
          </div>
        )}

        {mode === 'expanded' && (
          <div
            className="flex min-h-0 flex-1 flex-col justify-center border-t border-zinc-800/60 bg-black/40 px-5 py-2.5"
          >
            {state.activeLyric ? (
              <div
                className="flex flex-col gap-0.5"
                onDoubleClick={handleRestoreApp}
              >
                <div
                  className="text-xs font-semibold tracking-wide drop-shadow truncate animate-fade-in"
                  style={{ color: accent }}
                >
                  {state.activeLyric}
                </div>
                {state.nextLyric && (
                  <div className="text-[11px] text-zinc-400 truncate opacity-70">
                    {state.nextLyric}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-2 text-xs text-zinc-500 italic">
                <Music2 size={13} className="shrink-0 text-zinc-600" />
                <span>
                  {state.track ? t('connecting') : t('overlayPlaybackStopped')}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
