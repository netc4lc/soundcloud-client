import React, { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Radio,
  RefreshCw,
  Flame,
  Play,
  Pause,
  Heart,
  Repeat2,
  MessageSquare,
  Download,
  Loader2,
  ListMusic,
} from 'lucide-react';
import { Track, Playlist, StreamFeedItem } from '@/types';
import { soundcloudApi } from '@/services/api';
import { authService } from '@/services/auth';
import { formatRelativeTime, formatTime } from '@/services/utils';
import Waveform from '@/components/Waveform';
import { TrackActionMenu } from '@/components/TrackActionMenu';
import { Skeleton } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/ui/ErrorState';
import { Button } from '@/components/ui/Button';
import { useI18n } from '@/services/i18n';

interface FeedViewProps {
  onPlayTrack: (track: Track, list?: Track[]) => void;
  currentTrack: Track | null;
  isPlaying: boolean;
  progress?: number;
  duration?: number;
  onSeek?: (progress: number) => void;
  onLikeTrack: (track: Track) => void;
  onDownloadTrack?: (track: Track) => void;
  onOpenComments?: (track: Track) => void;
  onSelectPlaylist?: (playlist: Playlist) => void;
  onOpenLogin: () => void;
}

export const FeedView: React.FC<FeedViewProps> = ({
  onPlayTrack,
  currentTrack,
  isPlaying,
  progress = 0,
  duration = 0,
  onSeek,
  onLikeTrack,
  onDownloadTrack,
  onOpenComments,
  onSelectPlaylist,
  onOpenLogin,
}) => {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [feedItems, setFeedItems] = useState<StreamFeedItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);
  const [filterMode, setFilterMode] = useState<'all' | 'tracks' | 'reposts'>('all');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [repostedMap, setRepostedMap] = useState<Record<number, boolean>>({});
  const [isAuth, setIsAuth] = useState(() => authService.isAuthenticated());

  useEffect(() => {
    return authService.subscribe((session) => {
      setIsAuth(Boolean(session.oauthToken && session.oauthToken.trim().length > 0));
    });
  }, []);

  const feedRequest = useRef<AbortController>();
  const [pageError, setPageError] = useState<string | null>(null);
  const [usingFallbackFeed, setUsingFallbackFeed] = useState(false);
  const loadFeed = useCallback(
    async (cursor?: string) => {
      const isMore = Boolean(cursor);
      feedRequest.current?.abort();
      const request = new AbortController();
      feedRequest.current = request;
      setPageError(null);
      if (isMore) setLoadingMore(true);
      else {
        setUsingFallbackFeed(false);
        setLoading(true);
        setError(null);
      }

      try {
        if (isAuth) {
          const res = await soundcloudApi.getStreamPaginated(cursor, 25, request.signal);
          if (request.signal.aborted) return;
          if (res.items.length > 0 || isMore) {
            setFeedItems((prev) => isMore ? [...new Map([...prev, ...res.items].map((item) => [item.id, item])).values()] : res.items);
            setNextCursor(res.nextCursor);
            return;
          }
          setUsingFallbackFeed(true);
        }
        if (!isMore) {
          const [trending, releases] = await Promise.allSettled([
            soundcloudApi.getTrending(30),
            soundcloudApi.getNewReleases(),
          ]);
          if (request.signal.aborted) return;
          const combined = [
            ...(trending.status === 'fulfilled' ? trending.value : []),
            ...(releases.status === 'fulfilled' ? releases.value : []),
          ];
          const unique = [...new Map(combined.map((tr) => [tr.id, tr])).values()].slice(0, 40);
          const fallbackItems: StreamFeedItem[] = unique.map((tr) => ({
            id: `trending-${tr.id}`,
            type: 'track',
            createdAt: tr.created_at || new Date().toISOString(),
            actorName: tr.artist,
            actorAvatar: tr.user?.avatar_url,
            actorId: tr.artistId,
            track: tr,
          }));
          setFeedItems(fallbackItems);
          setNextCursor(undefined);
        }
      } catch (err: any) {
        if (!request.signal.aborted) {
          (isMore ? setPageError : setError)(err?.message || 'Failed to load feed');
        }
      } finally {
        if (!request.signal.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [isAuth]
  );

  useEffect(() => {
    loadFeed();
    const unsubLikes = soundcloudApi.subscribeLikes((trackId, isLiked) => {
      setFeedItems((prev) =>
        prev.map((item) =>
          item.track && item.track.id === trackId
            ? { ...item, track: { ...item.track, liked: isLiked } }
            : item
        )
      );
    });
    return () => {
      feedRequest.current?.abort();
      unsubLikes();
    };
  }, [loadFeed]);

  const filteredItems = useMemo(() => {
    if (filterMode === 'all') return feedItems;
    if (filterMode === 'tracks') return feedItems.filter((i) => i.type === 'track');
    return feedItems.filter((i) => i.type === 'repost');
  }, [feedItems, filterMode]);

  const allFeedTracks = useMemo(
    () => filteredItems.map((i) => i.track).filter((tr): tr is Track => Boolean(tr)),
    [filteredItems]
  );

  const handleToggleRepost = async (track: Track) => {
    const next = await soundcloudApi.toggleRepost(track).catch(() => undefined);
    if (next === undefined) return;
    setRepostedMap((prev) => ({ ...prev, [track.id]: next }));
  };

  return (
    <div className="max-w-5xl mx-auto px-6 py-6 pb-32 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-sc-border">
        <div>
          <div className="flex items-center gap-2">
            <Radio size={22} className="text-sc-accent" />
            <h1 className="text-2xl font-bold text-white tracking-tight">{t('feedTitle')}</h1>
          </div>
          <p className="text-xs text-sc-text-secondary mt-1">
            {usingFallbackFeed
              ? t('feedFallbackSubtitle')
              : isAuth
              ? t('feedAuthSubtitle')
              : t('feedGuestSubtitle')}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 rounded-full bg-sc-surface border border-sc-border p-1">
            {[
              { id: 'all', label: 'Все' },
              { id: 'tracks', label: 'Новые треки' },
              { id: 'reposts', label: 'Репосты' },
            ].map((f) => (
              <button
                key={f.id}
                onClick={() => setFilterMode(f.id as any)}
                className={`px-3 py-1 rounded-full text-xs font-semibold transition-colors ${
                  filterMode === f.id
                    ? 'bg-sc-accent text-sc-text-on-accent'
                    : 'text-sc-text-secondary hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {!isAuth && (
            <Button size="sm" variant="secondary" onClick={onOpenLogin}>
              {t('signInForFeed')}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            icon={<RefreshCw size={14} className={loading ? 'animate-spin' : ''} />}
            onClick={() => loadFeed()}
          >
            {t('refreshFeed')}
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="space-y-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="p-4 rounded-sc-card bg-sc-surface border border-sc-border space-y-3">
              <div className="flex items-center gap-2.5">
                <Skeleton className="w-7 h-7 rounded-full" />
                <Skeleton className="h-3 w-48" />
              </div>
              <div className="flex gap-4">
                <Skeleton className="w-28 h-28 rounded-sc shrink-0" />
                <div className="flex-1 min-w-0 space-y-3">
                  <Skeleton className="h-5 w-1/2" />
                  <Skeleton className="h-12 w-full" />
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : error ? (
        <ErrorState message={error} onRetry={() => loadFeed()} />
      ) : filteredItems.length === 0 ? (
        <EmptyState
          icon={<Flame size={28} />}
          title={t('feedEmptyTitle')}
          description={t('feedEmptyDesc')}
          actionLabel={t('refreshFeed')}
          onAction={() => loadFeed()}
        />
      ) : (
        <div className="space-y-4">
          {filteredItems.map((item) => {
            if (item.playlist && !item.track) {
              const pl = item.playlist;
              return (
                <div
                  key={item.id}
                  onClick={() =>
                    onSelectPlaylist
                      ? onSelectPlaylist(pl)
                      : navigate(`/playlist/${pl.id}`, { state: { playlist: pl } })
                  }
                  className="p-4 rounded-sc-card bg-sc-surface/90 border border-sc-border hover:border-sc-border-strong transition-all cursor-pointer flex items-center gap-4"
                >
                  <img
                    src={pl.artwork || '/favicon.png'}
                    alt={pl.title}
                    className="w-20 h-20 rounded-sc object-cover border border-sc-border shrink-0"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="text-[11px] text-sc-text-secondary flex items-center gap-1.5">
                      <ListMusic size={12} className="text-sc-accent" />
                      <span>{item.actorName} опубликовал(а) плейлист</span>
                      {item.createdAt && <span>• {formatRelativeTime(item.createdAt)}</span>}
                    </div>
                    <h3 className="text-sm font-bold text-white truncate mt-1">{pl.title}</h3>
                    <p className="text-xs text-sc-text-tertiary mt-0.5">{pl.tracks.length} треков</p>
                  </div>
                </div>
              );
            }

            const track = item.track;
            if (!track) return null;

            const isActive = currentTrack?.id === track.id;
            const isTrackPlaying = isActive && isPlaying;
            const isReposted = repostedMap[track.id] ?? Boolean(track.reposted);

            return (
              <div
                key={item.id}
                className={`rounded-sc-card border p-4 transition-all ${
                  isActive
                    ? 'bg-sc-surface border-sc-accent/50 shadow-lg'
                    : 'bg-sc-surface/90 border-sc-border hover:border-sc-border-strong'
                }`}
              >

                <div className="flex items-center justify-between text-xs text-sc-text-secondary mb-3">
                  <div className="flex items-center gap-2 min-w-0">
                    {item.actorAvatar ? (
                      <img src={item.actorAvatar} alt="" className="w-5 h-5 rounded-full object-cover" />
                    ) : null}
                    <span
                      onClick={() => navigate(`/artist/${encodeURIComponent(item.actorId ? String(item.actorId) : item.actorName)}`)}
                      className="font-semibold text-white hover:underline cursor-pointer truncate"
                    >
                      {item.actorName}
                    </span>
                    <span className="text-sc-text-tertiary flex items-center gap-1 shrink-0">
                      {item.type === 'repost' ? (
                        <>
                          <Repeat2 size={13} className="text-sc-accent" />
                          <span>сделал(а) репост</span>
                        </>
                      ) : (
                        <span>выложил(а) трек</span>
                      )}
                      {item.createdAt && ` • ${formatRelativeTime(item.createdAt)}`}
                    </span>
                  </div>

                  {track.genre && (
                    <span
                      onClick={() => navigate(`/search?q=${encodeURIComponent(track.genre!)}`)}
                      className="text-[10px] px-2 py-0.5 rounded-full bg-sc-surface-2 border border-sc-border text-sc-text-secondary hover:text-white cursor-pointer shrink-0"
                    >
                      #{track.genre}
                    </span>
                  )}
                </div>

                <div className="flex flex-col sm:flex-row gap-4">
                  <div
                    onClick={() => onPlayTrack(track, allFeedTracks)}
                    className="relative w-28 h-28 rounded-sc overflow-hidden bg-sc-bg border border-sc-border shrink-0 cursor-pointer group shadow-md"
                  >
                    <img
                      src={track.artwork || '/favicon.png'}
                      alt={track.title}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                      loading="lazy"
                    />
                    <div
                      className={`absolute inset-0 bg-black/45 flex items-center justify-center transition-opacity ${
                        isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                      }`}
                    >
                      <div className="w-11 h-11 rounded-full bg-sc-accent text-sc-text-on-accent flex items-center justify-center shadow-lg">
                        {isTrackPlaying ? (
                          <Pause size={18} fill="currentColor" />
                        ) : (
                          <Play size={18} fill="currentColor" className="ml-0.5" />
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex-1 min-w-0 flex flex-col justify-between gap-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <button
                          onClick={() => onPlayTrack(track, allFeedTracks)}
                          className="w-9 h-9 rounded-full bg-sc-accent hover:bg-sc-accent-hover flex items-center justify-center text-sc-text-on-accent shrink-0 shadow-md active:scale-95 transition-transform"
                        >
                          {isTrackPlaying ? (
                            <Pause size={16} fill="currentColor" />
                          ) : (
                            <Play size={16} fill="currentColor" className="ml-0.5" />
                          )}
                        </button>
                        <div className="min-w-0">
                          <span
                            onClick={() => navigate(`/artist/${encodeURIComponent(track.artistId ? String(track.artistId) : track.artist)}`)}
                            className="text-xs text-sc-text-secondary hover:text-white hover:underline cursor-pointer block truncate"
                          >
                            {track.artist}
                          </span>
                          <h3
                            onClick={() => navigate(`/tracks/${track.id}`)}
                            className={`text-sm font-bold hover:underline cursor-pointer truncate ${
                              isActive ? 'text-sc-accent' : 'text-white'
                            }`}
                          >
                            {track.title}
                          </h3>
                        </div>
                      </div>

                      <span className="text-[11px] font-mono text-sc-text-tertiary shrink-0">
                        {formatTime(track.duration)}
                      </span>
                    </div>

                    <Waveform
                      waveformUrl={track.waveform_url}
                      progress={isActive ? progress : 0}
                      height={38}
                      interactive={true}
                      isPlaying={isTrackPlaying}
                      trackId={track.id}
                      duration={isActive && duration > 0 ? duration : track.duration}
                      onSeek={(p) => {
                        if (isActive && onSeek) {
                          onSeek(p);
                        } else {
                          (track as any)._restoredPosition = p * (track.duration || 0);
                          onPlayTrack(track, allFeedTracks);
                        }
                      }}
                    />

                    <div className="flex items-center justify-between pt-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          onClick={() => onLikeTrack(track)}
                          className={`flex items-center gap-1 px-2.5 py-1 rounded-sc border text-[11px] font-semibold transition-colors ${
                            track.liked
                              ? 'border-sc-accent/40 bg-sc-accent/15 text-sc-accent'
                              : 'border-sc-border bg-sc-surface-2/60 text-sc-text-secondary hover:text-white'
                          }`}
                        >
                          <Heart size={12} fill={track.liked ? 'var(--sc-accent)' : 'none'} />
                          <span>{track.likesCount || (track.liked ? 1 : 0)}</span>
                        </button>

                        <button
                          onClick={() => handleToggleRepost(track)}
                          className={`flex items-center gap-1 px-2.5 py-1 rounded-sc border text-[11px] font-semibold transition-colors ${
                            isReposted
                              ? 'border-sc-accent/40 bg-sc-accent/15 text-sc-accent'
                              : 'border-sc-border bg-sc-surface-2/60 text-sc-text-secondary hover:text-white'
                          }`}
                        >
                          <Repeat2 size={13} />
                          <span>{track.repostsCount || (isReposted ? 1 : 0)}</span>
                        </button>

                        {onOpenComments && (
                          <button
                            onClick={() => onOpenComments(track)}
                            className="flex items-center gap-1 px-2.5 py-1 rounded-sc border border-sc-border bg-sc-surface-2/60 text-[11px] font-semibold text-sc-text-secondary hover:text-white transition-colors"
                          >
                            <MessageSquare size={12} />
                            <span>{track.commentsCount || 0}</span>
                          </button>
                        )}

                        {onDownloadTrack && (
                          <button
                            onClick={() => onDownloadTrack(track)}
                            className="flex items-center gap-1 px-2.5 py-1 rounded-sc border border-sc-border bg-sc-surface-2/60 text-[11px] font-semibold text-sc-text-secondary hover:text-white transition-colors"
                            title={t('download')}
                          >
                            <Download size={12} />
                          </button>
                        )}

                        <TrackActionMenu
                          track={track}
                          onDownload={onDownloadTrack}
                        />
                      </div>

                      {track.plays && (
                        <span className="text-[11px] text-sc-text-tertiary font-mono flex items-center gap-1">
                          <Play size={10} className="fill-current" />
                          {track.plays}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}

          {pageError && <p role="alert" className="text-sm text-red-400">{pageError}</p>}
          {nextCursor && (
            <div className="flex justify-center pt-2">
              <Button
                variant="secondary"
                disabled={loadingMore}
                icon={loadingMore ? <Loader2 size={14} className="animate-spin" /> : undefined}
                onClick={() => loadFeed(nextCursor)}
              >
                {loadingMore ? t('loading') : 'Загрузить ещё'}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
