import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { Search, Music, ListMusic, Users, Play, BadgeCheck, UserPlus, UserCheck, Loader2 } from 'lucide-react';
import { Track, Playlist, UserProfile } from '@/types';
import { soundcloudApi } from '@/services/api';
import { Tabs } from '@/components/ui/Tabs';
import { TrackRow } from '@/components/ui/TrackRow';
import { Skeleton } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/ui/ErrorState';
import { Button } from '@/components/ui/Button';
import { useI18n } from '@/services/i18n';

interface SearchResultsViewProps {
  onPlayTrack: (track: Track, list?: Track[]) => void;
  currentTrack: Track | null;
  isPlaying: boolean;
  onLikeTrack: (track: Track) => void;
  onDownloadTrack?: (track: Track) => void;
  onSelectPlaylist?: (playlist: Playlist) => void;
}

type SearchTab = 'all' | 'tracks' | 'playlists' | 'users';

export const SearchResultsView: React.FC<SearchResultsViewProps> = ({
  onPlayTrack,
  currentTrack,
  isPlaying,
  onLikeTrack,
  onDownloadTrack,
  onSelectPlaylist,
}) => {
  const { t } = useI18n();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const query = searchParams.get('q') || '';

  const [activeTab, setActiveTab] = useState<SearchTab>('all');
  const [tracks, setTracks] = useState<Track[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [followedMap, setFollowedMap] = useState<Record<number, boolean>>({});

  const activeRequest = useRef<AbortController>();

  const runSearch = useCallback(
    async (tab: SearchTab, cursor?: string) => {
      activeRequest.current?.abort();
      setPageError(null);
      const request = new AbortController();
      activeRequest.current = request;
      if (!query.trim()) {
        setNextCursor(undefined);
        setLoading(false);
        setLoadingMore(false);
        setTracks([]);
        setPlaylists([]);
        setUsers([]);
        return;
      }

      const isMore = Boolean(cursor);
      if (isMore) setLoadingMore(true);
      else {
        setNextCursor(undefined);
        setLoading(true);
        setError(null);
      }

      try {
        const res = await soundcloudApi.searchAll(query, tab, cursor, 30, request.signal);
        if (request.signal.aborted) return;
        if (isMore) {
          setTracks((prev) => [...prev, ...res.tracks]);
          setPlaylists((prev) => [...prev, ...res.playlists]);
          setUsers((prev) => [...prev, ...res.users]);
        } else {
          setTracks(res.tracks);
          setPlaylists(res.playlists);
          setUsers(res.users);
          const fMap: Record<number, boolean> = {};
          for (const u of res.users) {
            fMap[u.id] = soundcloudApi.isArtistFollowed(u.id);
          }
          setFollowedMap(fMap);
        }
        setNextCursor(res.nextCursor);
      } catch (err: any) {
        if (!request.signal.aborted) (isMore ? setPageError : setError)(err?.message || 'Search failed');
      } finally {
        if (!request.signal.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [query]
  );

  useEffect(() => {
    runSearch(activeTab);
    return () => activeRequest.current?.abort();
  }, [query, activeTab, runSearch]);

  const handleToggleFollow = async (e: React.MouseEvent, user: UserProfile) => {
    e.stopPropagation();
    const next = await soundcloudApi.toggleFollowArtist(user).catch(() => undefined);
    if (next === undefined) return;
    setFollowedMap((prev) => ({ ...prev, [user.id]: next }));
  };

  const tabs = [
    { id: 'all', label: 'Всё' },
    { id: 'tracks', label: t('tabTracks'), count: tracks.length },
    { id: 'playlists', label: t('tabPlaylists'), count: playlists.length },
    { id: 'users', label: 'Исполнители', count: users.length },
  ];

  const isEmpty = tracks.length === 0 && playlists.length === 0 && users.length === 0;

  return (
    <div className="max-w-6xl mx-auto px-6 py-6 pb-32 space-y-6">
      <div className="border-b border-sc-border pb-4">
        <h1 className="text-xl font-bold text-white flex items-center gap-2">
          <Search size={20} className="text-sc-accent" />
          <span>{t('searchResultsFor')}</span>
          <span className="text-sc-accent">"{query}"</span>
        </h1>
        <p className="text-xs text-sc-text-secondary mt-1">
          Треков: {tracks.length} • Плейлистов: {playlists.length} • Исполнителей: {users.length}
        </p>
      </div>

      <Tabs
        items={tabs}
        activeId={activeTab}
        onChange={(id) => setActiveTab(id as SearchTab)}
      />

      {loading ? (
        <div className="space-y-2">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 p-3 rounded-sc bg-sc-surface border border-sc-border">
              <Skeleton className="w-10 h-10 rounded shrink-0" />
              <div className="flex-1 min-w-0 space-y-2">
                <Skeleton className="h-4 w-1/3" />
                <Skeleton className="h-3 w-1/4" />
              </div>
              <Skeleton className="w-12 h-3" />
            </div>
          ))}
        </div>
      ) : error ? (
        <ErrorState message={error} onRetry={() => runSearch(activeTab)} />
      ) : isEmpty ? (
        <EmptyState
          icon={<Music size={28} />}
          title={`${t('noSearchResults')} "${query}"`}
          description={t('checkSpelling')}
        />
      ) : (
        <div className="space-y-8">

          {(activeTab === 'all' || activeTab === 'users') && users.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-sm font-bold uppercase tracking-wider text-sc-text-secondary flex items-center gap-2">
                <Users size={15} className="text-sc-accent" />
                <span>Исполнители</span>
              </h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                {(activeTab === 'all' ? users.slice(0, 5) : users).map((u) => {
                  const isFollowing = followedMap[u.id] ?? soundcloudApi.isArtistFollowed(u.id);
                  return (
                    <div
                      key={u.id}
                      onClick={() => navigate(`/artist/${u.id}`)}
                      className="group cursor-pointer rounded-sc-card border border-sc-border bg-sc-surface/80 p-4 text-center hover:border-sc-accent/50 hover:bg-sc-hover transition-all flex flex-col items-center"
                    >
                      <div className="w-20 h-20 rounded-full overflow-hidden border-2 border-sc-border mb-3 bg-sc-bg shadow-md">
                        {u.avatar_url ? (
                          <img src={u.avatar_url} alt={u.username} className="w-full h-full object-cover" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-xl font-bold text-white">
                            {u.username.charAt(0).toUpperCase()}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center justify-center gap-1 max-w-full">
                        <span className="text-xs font-bold text-white truncate">{u.username}</span>
                        {u.verified && <BadgeCheck size={13} className="text-blue-400 shrink-0" />}
                      </div>
                      <p className="text-[11px] text-sc-text-tertiary mt-0.5">
                        {u.followers_count ? `${u.followers_count.toLocaleString()} подп.` : `${u.track_count || 0} треков`}
                      </p>
                      <button
                        type="button"
                        onClick={(e) => handleToggleFollow(e, u)}
                        className={`mt-3 w-full py-1.5 rounded-full text-[11px] font-semibold flex items-center justify-center gap-1 border transition-colors ${
                          isFollowing
                            ? 'bg-emerald-950/40 border-emerald-700 text-emerald-400'
                            : 'bg-sc-surface-2 border-sc-border text-white hover:border-sc-accent'
                        }`}
                      >
                        {isFollowing ? <UserCheck size={12} /> : <UserPlus size={12} />}
                        <span>{isFollowing ? t('followingArtist') : t('followArtist')}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {(activeTab === 'all' || activeTab === 'playlists') && playlists.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-sm font-bold uppercase tracking-wider text-sc-text-secondary flex items-center gap-2">
                <ListMusic size={15} className="text-sc-accent" />
                <span>Плейлисты и альбомы</span>
              </h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                {(activeTab === 'all' ? playlists.slice(0, 5) : playlists).map((pl) => (
                  <div
                    key={pl.id}
                    onClick={() => {
                      if (onSelectPlaylist) onSelectPlaylist(pl);
                      else navigate(`/playlist/${pl.id}`, { state: { playlist: pl } });
                    }}
                    className="group cursor-pointer rounded-sc-card border border-sc-border bg-sc-surface/90 p-3 hover:border-sc-accent/50 hover:bg-sc-hover hover:-translate-y-0.5 sc-depth-card"
                  >
                    <div className="relative aspect-square rounded-sc overflow-hidden bg-sc-bg mb-2.5 border border-sc-border sc-depth-artwork">
                      {pl.artwork ? (
                        <img src={pl.artwork} alt={pl.title} className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-sc-text-tertiary">
                          <ListMusic size={28} />
                        </div>
                      )}
                      {pl.isAlbum && (
                        <span className="absolute top-1.5 left-1.5 rounded bg-black/75 border border-white/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-sc-accent backdrop-blur-sm">
                          {t('albumBadge')}
                        </span>
                      )}
                      {pl.tracks.length > 0 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onPlayTrack(pl.tracks[0], pl.tracks);
                          }}
                          className="absolute bottom-2 right-2 h-9 w-9 rounded-full bg-sc-accent text-sc-text-on-accent flex items-center justify-center shadow-lg opacity-0 group-hover:opacity-100 transition-all hover:scale-110"
                        >
                          <Play size={15} fill="currentColor" className="ml-0.5" />
                        </button>
                      )}
                    </div>
                    <h3 className="text-xs font-bold text-white truncate">{pl.title}</h3>
                    <p className="text-[11px] text-sc-text-secondary truncate mt-0.5">{pl.artist}</p>
                  </div>
                ))}
              </div>
            </section>
          )}

          {(activeTab === 'all' || activeTab === 'tracks') && tracks.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-sm font-bold uppercase tracking-wider text-sc-text-secondary flex items-center gap-2">
                <Music size={15} className="text-sc-accent" />
                <span>{t('tabTracks')}</span>
              </h2>
              <div className="space-y-1 bg-sc-surface rounded-sc-card border border-sc-border p-2">
                {tracks.map((track, index) => (
                  <TrackRow
                    key={`${track.id}-${index}`}
                    track={track}
                    index={index}
                    showIndex={true}
                    isActive={currentTrack?.id === track.id}
                    isPlaying={isPlaying && currentTrack?.id === track.id}
                    onPlay={() => onPlayTrack(track, tracks)}
                    onLike={() => onLikeTrack(track)}
                    onDownload={onDownloadTrack ? () => onDownloadTrack(track) : undefined}
                    onArtistClick={(artist) => navigate(`/artist/${encodeURIComponent(artist)}`)}
                  />
                ))}
              </div>
            </section>
          )}

          {pageError && <p role="alert" className="text-sm text-red-400">{pageError}</p>}
          {nextCursor && (
            <div className="flex justify-center pt-2">
              <Button
                variant="secondary"
                size="md"
                disabled={loadingMore}
                icon={loadingMore ? <Loader2 size={14} className="animate-spin" /> : undefined}
                onClick={() => runSearch(activeTab, nextCursor)}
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
