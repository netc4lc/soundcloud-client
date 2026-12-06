import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  Play,
  UserCheck,
  UserPlus,
  ExternalLink,
  MapPin,
  Users,
  Music,
  ListMusic,
  Loader2,
  ArrowLeft,
  BadgeCheck,
  Disc3,
  Share2,
  RefreshCw,
  Flame,
  Info,
} from 'lucide-react';
import { Track, Playlist, UserProfile } from '@/types';
import { soundcloudApi } from '@/services/api';
import { authService } from '@/services/auth';
import { useI18n } from '@/services/i18n';
import TrackList from '@/components/TrackList';
import { ErrorState } from '@/components/ui/ErrorState';
import { Button } from '@/components/ui/Button';

interface ArtistViewProps {
  currentTrackId: number | null;
  isPlaying: boolean;
  downloadingIds: Set<number>;
  onTrackPlay: (track: Track, list?: Track[]) => void;
  onLikeToggle: (id: number) => void;
  onDownload: (id: number) => void;
  onSelectPlaylist?: (playlist: Playlist) => void;
  onOpenComments?: (track: Track) => void;
}

export const ArtistView: React.FC<ArtistViewProps> = ({
  currentTrackId,
  isPlaying,
  downloadingIds,
  onTrackPlay,
  onLikeToggle,
  onDownload,
  onSelectPlaylist,
  onOpenComments,
}) => {
  const { t } = useI18n();
  const { query } = useParams<{ query: string }>();
  const navigate = useNavigate();

  const [artist, setArtist] = useState<UserProfile | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [tracksNextCursor, setTracksNextCursor] = useState<string | undefined>(undefined);
  const [loadingMoreTracks, setLoadingMoreTracks] = useState(false);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [albums, setAlbums] = useState<Playlist[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [resolvingPlaylistId, setResolvingPlaylistId] = useState<string | number | null>(null);
  const [activeTab, setActiveTab] = useState<'popular' | 'tracks' | 'albums' | 'playlists' | 'about'>('popular');
  const [isFollowing, setIsFollowing] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const loadArtistData = useCallback(async (signal?: AbortSignal) => {
    if (!query) return;
    setLoading(true);
    setError(null);

    try {
      const decoded = decodeURIComponent(query);
      let profile: UserProfile | null = null;

      if (/^\d+$/.test(decoded)) {
        profile = await soundcloudApi.getArtistById(decoded, signal);
      } else {
        profile = await soundcloudApi.getArtistByName(decoded, signal);
      }

      if (signal?.aborted) return;

      if (profile) {
        setArtist(profile);
        setIsFollowing(soundcloudApi.isArtistFollowed(profile.id));

        const [tracksRes, playlistsRes, albumsRes] = await Promise.allSettled([
          soundcloudApi.getArtistTracksPaginated(profile.id, undefined, 50, signal),
          soundcloudApi.getArtistPlaylists(profile.id, 30, signal),
          soundcloudApi.getArtistAlbums(profile.id, 30, signal),
        ]);

        if (signal?.aborted) return;

        if (tracksRes.status === 'fulfilled') {
          setTracks(tracksRes.value.items);
          setTracksNextCursor(tracksRes.value.nextCursor);
        } else {
          setTracks([]);
          setTracksNextCursor(undefined);
        }

        const albumMap = new Map<string, Playlist>();
        const playlistMap = new Map<string, Playlist>();

        if (albumsRes.status === 'fulfilled') {
          for (const al of albumsRes.value) {
            albumMap.set(String(al.id), { ...al, isAlbum: true });
          }
        }
        if (playlistsRes.status === 'fulfilled') {
          for (const pl of playlistsRes.value) {
            const key = String(pl.id);
            if (pl.isAlbum) {
              if (!albumMap.has(key)) albumMap.set(key, pl);
            } else if (!albumMap.has(key)) {
              playlistMap.set(key, pl);
            }
          }
        }

        setAlbums([...albumMap.values()]);
        setPlaylists([...playlistMap.values()]);
      } else {
        const searched = await soundcloudApi.searchTracks(decoded, 40);
        if (signal?.aborted) return;
        if (searched.length > 0) {
          setTracks(searched);
          setTracksNextCursor(undefined);
          setAlbums([]);
          setPlaylists([]);
          setArtist({
            id: searched[0]?.artistId || Date.now(),
            username: decoded,
            avatar_url: searched[0]?.artwork || '',
            track_count: searched.length,
          });
        } else {
          setArtist(null);
          setTracks([]);
          setAlbums([]);
          setPlaylists([]);
        }
      }
    } catch (err: any) {
      if (!signal?.aborted) {
        setError(err?.message || t('networkError'));
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [query, t]);

  useEffect(() => {
    const controller = new AbortController();
    setArtist(null);
    setTracks([]);
    setTracksNextCursor(undefined);
    setPlaylists([]);
    setAlbums([]);
    setActiveTab('popular');
    void loadArtistData(controller.signal);

    const unsubLikes = soundcloudApi.subscribeLikes((trackId, isLiked) => {
      setTracks((prev) => prev.map((tr) => (tr.id === trackId ? { ...tr, liked: isLiked } : tr)));
    });
    let lastToken = authService.getOAuthToken();
    const unsubAuth = authService.subscribe((next) => {
      if (next.oauthToken !== lastToken) {
        lastToken = next.oauthToken;
        void loadArtistData(controller.signal);
      }
    });

    return () => {
      controller.abort();
      unsubLikes();
      unsubAuth();
    };
  }, [loadArtistData]);

  const handleLoadMoreTracks = async () => {
    if (!artist?.id || !tracksNextCursor || loadingMoreTracks) return;
    setLoadingMoreTracks(true);
    try {
      const page = await soundcloudApi.getArtistTracksPaginated(artist.id, tracksNextCursor, 50);
      setTracks((prev) => {
        const seen = new Set(prev.map((tr) => tr.id));
        return [...prev, ...page.items.filter((tr) => !seen.has(tr.id))];
      });
      setTracksNextCursor(page.nextCursor);
    } catch {
    } finally {
      setLoadingMoreTracks(false);
    }
  };

  const handlePlayCollection = async (e: React.MouseEvent, collection: Playlist) => {
    e.stopPropagation();
    if (collection.tracks.length > 0) {
      onTrackPlay(collection.tracks[0], collection.tracks);
      return;
    }
    setResolvingPlaylistId(collection.id);
    try {
      const detailed = await soundcloudApi.getPlaylistDetails(collection.id);
      if (detailed && detailed.tracks.length > 0) {
        onTrackPlay(detailed.tracks[0], detailed.tracks);
      } else {
        onSelectPlaylist?.(detailed || collection);
      }
    } finally {
      setResolvingPlaylistId(null);
    }
  };

  const popularTracks = useMemo(
    () => [...tracks].sort((a, b) => (b.playbackCount || 0) - (a.playbackCount || 0)),
    [tracks]
  );

  const handleToggleFollow = async () => {
    if (!artist) return;
    const next = await soundcloudApi.toggleFollowArtist(artist).catch(() => undefined);
    if (next === undefined) return;
    setIsFollowing(next);
  };

  const handlePlayAll = () => {
    if (tracks.length > 0) {
      onTrackPlay(tracks[0], tracks);
    }
  };

  const handleShare = () => {
    if (artist?.permalink_url) {
      navigator.clipboard?.writeText(artist.permalink_url);
    } else {
      navigator.clipboard?.writeText(window.location.href);
    }
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] text-sc-text-secondary">
        <Loader2 size={36} className="animate-spin text-sc-accent mb-3" />
        <p className="text-sm font-semibold text-white">{t('connecting')}</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-8 max-w-4xl mx-auto py-20">
        <ErrorState message={error} onRetry={() => void loadArtistData()} />
      </div>
    );
  }

  if (!artist && !loading) {
    return (
      <div className="p-8 max-w-4xl mx-auto text-center py-24">
        <h2 className="text-xl font-bold text-white mb-2">{t('noSearchResults')}</h2>
        <p className="text-xs text-sc-text-secondary mb-6">
          {query ? decodeURIComponent(query) : ''}
        </p>
        <div className="flex items-center justify-center gap-3">
          <button
            onClick={() => void loadArtistData()}
            className="rounded-sc border border-sc-border bg-sc-surface px-5 py-2 text-xs font-bold text-white hover:border-sc-accent transition-colors inline-flex items-center gap-2"
          >
            <RefreshCw size={14} />
            {t('refreshStream')}
          </button>
          <button
            onClick={() => navigate(-1)}
            className="rounded-sc bg-sc-accent px-5 py-2 text-xs font-bold text-sc-text-on-accent hover:bg-sc-accent-hover transition-colors inline-flex items-center gap-2"
          >
            <ArrowLeft size={14} />
            {t('backToTracks')}
          </button>
        </div>
      </div>
    );
  }

  const renderCollectionGrid = (items: Playlist[]) => (
    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
      {items.map((p) => {
        const count = p.trackCount || p.tracks.length;
        const isResolving = resolvingPlaylistId === p.id;
        return (
          <div
            key={p.id}
            onClick={() => onSelectPlaylist?.(p)}
            className="group cursor-pointer rounded-sc-card border border-sc-border bg-sc-surface p-3 sc-depth-card hover:border-sc-accent hover:bg-sc-hover hover:-translate-y-0.5"
          >
            <div className="relative aspect-square rounded-[10px] overflow-hidden mb-2.5 bg-sc-bg border border-sc-border sc-depth-artwork">
              {p.artwork ? (
                <img
                  src={p.artwork}
                  alt={p.title}
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                  loading="lazy"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-sc-text-secondary">
                  {p.isAlbum ? <Disc3 size={32} className="opacity-40" /> : <ListMusic size={32} className="opacity-40" />}
                </div>
              )}
              {p.isAlbum && (
                <span className="absolute top-1.5 left-1.5 rounded bg-black/75 border border-white/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-sc-accent backdrop-blur-sm">
                  {t('albumBadge')}
                </span>
              )}
              <button
                type="button"
                onClick={(e) => handlePlayCollection(e, p)}
                disabled={isResolving}
                className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center"
              >
                <div className="h-10 w-10 rounded-full bg-sc-accent text-sc-text-on-accent flex items-center justify-center shadow-xl">
                  {isResolving ? (
                    <Loader2 size={16} className="animate-spin" />
                  ) : (
                    <Play size={16} fill="currentColor" className="ml-0.5" />
                  )}
                </div>
              </button>
            </div>
            <h4 className="text-xs font-bold text-white truncate" title={p.title}>
              {p.title}
            </h4>
            <p className="text-[11px] text-sc-text-secondary truncate mt-0.5">{p.artist}</p>
            <span className="text-[10px] text-sc-accent font-medium mt-1 inline-block">
              {count > 0 ? `${count} ${t('tracksCount')}` : (p.isAlbum ? t('albumBadge') : t('playlistBadge'))}
            </span>
          </div>
        );
      })}
    </div>
  );

  const location = artist?.city ? `${artist.city}${artist.country_code ? `, ${artist.country_code}` : ''}` : null;
  const followersFormatted = artist?.followers_count
    ? artist.followers_count >= 1000000
      ? `${(artist.followers_count / 1000000).toFixed(1)}M`
      : artist.followers_count >= 1000
      ? `${Math.round(artist.followers_count / 1000)}K`
      : String(artist.followers_count)
    : null;

  return (
    <div className="p-6 md:p-8 max-w-7xl mx-auto pb-36 space-y-6">

      <div className="flex items-center justify-between gap-4">
        <button
          onClick={() => navigate(-1)}
          className="flex items-center gap-2 text-xs font-semibold text-sc-text-secondary hover:text-white transition-colors"
        >
          <ArrowLeft size={14} />
          {t('backToTracks')}
        </button>

        <button
          onClick={() => void loadArtistData()}
          className="flex items-center gap-1.5 rounded-sc border border-sc-border bg-sc-surface px-3 py-1.5 text-xs font-semibold text-sc-text-secondary hover:text-white hover:border-sc-accent transition-colors"
        >
          <RefreshCw size={13} />
          <span>{t('refreshPlaylists')}</span>
        </button>
      </div>

      <div className="relative rounded-sc border border-sc-border-strong overflow-hidden bg-sc-surface sc-depth-hero">

        <div className="absolute inset-0 h-48 md:h-56 bg-gradient-to-r from-sc-surface to-sc-surface-2 overflow-hidden">
          {artist?.header_image_url ? (
            <img
              src={artist.header_image_url}
              alt={artist.username}
              className="w-full h-full object-cover opacity-60"
            />
          ) : artist?.avatar_url ? (
            <img
              src={artist.avatar_url}
              alt={artist.username}
              className="w-full h-full object-cover opacity-20 blur-2xl scale-125"
            />
          ) : null}
          <div className="absolute inset-0 bg-gradient-to-t from-sc-surface via-sc-surface/60 to-transparent" />
        </div>

        <div className="relative pt-24 md:pt-28 px-6 md:px-8 pb-6 flex flex-col md:flex-row md:items-end justify-between gap-6">
          <div className="flex flex-col sm:flex-row items-center sm:items-end gap-6 text-center sm:text-left">

            <div className="relative h-32 w-32 md:h-40 md:w-40 rounded-full overflow-hidden border-4 border-sc-surface bg-sc-surface-2 shadow-2xl shrink-0 ring-1 ring-sc-border">
              {artist?.avatar_url ? (
                <img
                  src={artist.avatar_url}
                  alt={artist.username}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-white text-3xl font-black">
                  {artist?.username?.charAt(0).toUpperCase()}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-center sm:justify-start gap-2 flex-wrap">
                <span className="text-[11px] font-bold uppercase tracking-wider text-sc-accent">
                  SoundCloud
                </span>
                {artist?.verified && (
                  <span className="inline-flex items-center gap-1 rounded bg-blue-500/10 px-2 py-0.5 text-[10px] font-bold text-blue-400 border border-blue-500/20">
                    <BadgeCheck size={12} />
                    Verified
                  </span>
                )}
              </div>

              <h1 className="text-3xl md:text-4xl font-extrabold text-white tracking-tight flex items-center justify-center sm:justify-start gap-2">
                {artist?.username}
              </h1>

              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-4 text-xs text-sc-text-secondary pt-1">
                {location && (
                  <span className="flex items-center gap-1">
                    <MapPin size={13} className="text-sc-accent" />
                    {location}
                  </span>
                )}
                {followersFormatted && (
                  <span className="flex items-center gap-1">
                    <Users size={13} />
                    <strong className="text-white">{followersFormatted}</strong> {t('followersCount')}
                  </span>
                )}
                <span>
                  <strong className="text-white">{artist?.track_count ?? tracks.length}</strong> {t('tracksCount')}
                </span>
                {albums.length > 0 && (
                  <span>
                    &bull; <strong className="text-white">{albums.length}</strong> {t('artistAlbums')}
                  </span>
                )}
                {playlists.length > 0 && (
                  <span>
                    &bull; <strong className="text-white">{playlists.length}</strong> {t('artistPlaylists')}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-center sm:justify-end gap-2.5 shrink-0 pt-2 md:pt-0">
            {tracks.length > 0 && (
              <button
                onClick={handlePlayAll}
                className="rounded-sc bg-sc-accent px-5 py-2.5 text-xs font-bold text-sc-text-on-accent hover:bg-sc-accent-hover transition-colors flex items-center gap-2 shadow-lg shadow-sc-accent/25"
              >
                <Play size={15} fill="currentColor" />
                {t('playAll')}
              </button>
            )}

            <button
              onClick={handleToggleFollow}
              className={`rounded-sc border px-4 py-2.5 text-xs font-semibold transition-all flex items-center gap-1.5 ${
                isFollowing
                  ? 'bg-emerald-950/40 border-emerald-800 text-emerald-400 hover:bg-emerald-900/40'
                  : 'bg-sc-surface border-sc-border text-white hover:border-sc-accent'
              }`}
            >
              {isFollowing ? (
                <>
                  <UserCheck size={14} />
                  {t('followingArtist')}
                </>
              ) : (
                <>
                  <UserPlus size={14} />
                  {t('followArtist')}
                </>
              )}
            </button>

            <button
              onClick={handleShare}
              className="rounded-sc border border-sc-border bg-sc-surface p-2.5 text-xs font-semibold text-sc-text-secondary hover:text-white hover:border-sc-accent transition-colors"
              title={t('shareTrack')}
            >
              <Share2 size={15} />
            </button>

            {artist?.permalink_url && (
              <button
                onClick={() => window.open(artist.permalink_url, '_blank')}
                className="rounded-sc border border-sc-border bg-sc-surface p-2.5 text-xs font-semibold text-sc-text-secondary hover:text-white hover:border-sc-accent transition-colors"
                title={t('openOnWeb')}
              >
                <ExternalLink size={15} />
              </button>
            )}
          </div>
        </div>

        {copiedLink && (
          <div className="px-6 py-1.5 bg-emerald-950/80 border-t border-emerald-800 text-[11px] font-semibold text-emerald-400 text-center">
            {t('shareTrack')}
          </div>
        )}
      </div>

      <div className="flex items-center gap-1.5 p-1 rounded-sc bg-sc-surface border border-sc-border w-fit flex-wrap">
        <button
          onClick={() => setActiveTab('popular')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded-sc transition-colors flex items-center gap-1.5 ${
            activeTab === 'popular'
              ? 'bg-sc-surface-2 text-white border border-sc-border-strong shadow-sm'
              : 'text-sc-text-secondary hover:text-white hover:bg-sc-surface-2/50'
          }`}
        >
          <Flame size={14} className={activeTab === 'popular' ? 'text-sc-accent' : ''} />
          Популярные ({tracks.length})
        </button>

        <button
          onClick={() => setActiveTab('tracks')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded-sc transition-colors flex items-center gap-1.5 ${
            activeTab === 'tracks'
              ? 'bg-sc-surface-2 text-white border border-sc-border-strong shadow-sm'
              : 'text-sc-text-secondary hover:text-white hover:bg-sc-surface-2/50'
          }`}
        >
          <Music size={14} />
          {t('artistTracks')} ({tracks.length})
        </button>

        {albums.length > 0 && (
          <button
            onClick={() => setActiveTab('albums')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-sc transition-colors flex items-center gap-1.5 ${
              activeTab === 'albums'
                ? 'bg-sc-surface-2 text-white border border-sc-border-strong shadow-sm'
                : 'text-sc-text-secondary hover:text-white hover:bg-sc-surface-2/50'
            }`}
          >
            <Disc3 size={14} />
            {t('artistAlbums')} ({albums.length})
          </button>
        )}

        {playlists.length > 0 && (
          <button
            onClick={() => setActiveTab('playlists')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-sc transition-colors flex items-center gap-1.5 ${
              activeTab === 'playlists'
                ? 'bg-sc-surface-2 text-white border border-sc-border-strong shadow-sm'
                : 'text-sc-text-secondary hover:text-white hover:bg-sc-surface-2/50'
            }`}
          >
            <ListMusic size={14} />
            {t('artistPlaylists')} ({playlists.length})
          </button>
        )}

        {artist?.description && (
          <button
            onClick={() => setActiveTab('about')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-sc transition-colors flex items-center gap-1.5 ${
              activeTab === 'about'
                ? 'bg-sc-surface-2 text-white border border-sc-border-strong shadow-sm'
                : 'text-sc-text-secondary hover:text-white hover:bg-sc-surface-2/50'
            }`}
          >
            <Info size={14} />
            {t('artistAbout')}
          </button>
        )}
      </div>

      {activeTab === 'popular' || activeTab === 'tracks' ? (
        tracks.length === 0 ? (
          <div className="text-center py-20 text-xs text-sc-text-secondary border border-dashed border-sc-border rounded-sc">
            {t('noTracksFound')}
          </div>
        ) : (
          <div className="space-y-4">
            <TrackList
              tracks={activeTab === 'popular' ? popularTracks : tracks}
              currentTrackId={currentTrackId}
              isPlaying={isPlaying}
              downloadingIds={downloadingIds}
              onTrackPlay={(tr, list) => onTrackPlay(tr, list)}
              onLikeToggle={onLikeToggle}
              onDownload={onDownload}
              onOpenComments={onOpenComments}
            />
            {tracksNextCursor && (
              <div className="flex justify-center">
                <Button
                  variant="secondary"
                  size="md"
                  loading={loadingMoreTracks}
                  onClick={handleLoadMoreTracks}
                >
                  {t('loadMore')}
                </Button>
              </div>
            )}
          </div>
        )
      ) : activeTab === 'albums' ? (
        renderCollectionGrid(albums)
      ) : activeTab === 'playlists' ? (
        renderCollectionGrid(playlists)
      ) : (
        <div className="max-w-2xl rounded-sc border border-sc-border bg-sc-surface p-6 space-y-4">
          <h3 className="text-sm font-bold text-white">{t('artistAbout')}</h3>
          <p className="text-xs text-sc-text-secondary leading-relaxed whitespace-pre-wrap font-sans">
            {artist?.description}
          </p>
          {artist?.permalink_url && (
            <div className="pt-2">
              <a
                href={artist.permalink_url}
                target="_blank"
                rel="noreferrer"
                className="text-xs text-sc-accent hover:underline inline-flex items-center gap-1 font-semibold"
              >
                {t('openOnWeb')}
                <ExternalLink size={12} />
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
