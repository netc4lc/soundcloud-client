import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Playlist, Track, UserProfile } from '@/types';
import { soundcloudApi } from '@/services/api';
import { authService } from '@/services/auth';
import { useI18n } from '@/services/i18n';
import { Play, Heart, Clock, ListMusic, Disc3, Loader2, ArrowLeft, Users, Plus, BadgeCheck, RefreshCw, LayoutGrid, Library } from 'lucide-react';
import TrackList from './TrackList';
import { Button, IconButton } from './ui';

interface LibraryViewProps {
  currentTrackId: number | null;
  isPlaying: boolean;
  downloadingIds: Set<number>;
  onTrackPlay: (track: Track, list?: Track[]) => void;
  onLikeToggle: (id: number) => void;
  onDownload: (id: number) => void;
  onPlayAll: (tracks: Track[]) => void;
  onOpenComments?: (track: Track) => void;
}

export default function LibraryView({
  currentTrackId,
  isPlaying,
  downloadingIds,
  onTrackPlay,
  onLikeToggle,
  onDownload,
  onPlayAll,
  onOpenComments,
}: LibraryViewProps) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [tab, setTab] = useState<'overview' | 'playlists' | 'likes' | 'following' | 'history'>('overview');
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [likes, setLikes] = useState<Track[]>([]);
  const [history, setHistory] = useState<Track[]>([]);
  const [following, setFollowing] = useState<UserProfile[]>([]);
  const [trending, setTrending] = useState<Track[]>([]);
  const [selectedPlaylistView, setSelectedPlaylistView] = useState<Playlist | null>(null);
  const [selectedPlaylistLoading, setSelectedPlaylistLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [creatingPlaylist, setCreatingPlaylist] = useState(false);
  const [newPlaylistTitle, setNewPlaylistTitle] = useState('');
  const lastReloadAtRef = useRef(0);
  const inFlightRef = useRef(false);

  const reloadData = useCallback(async (silent = false, force = false) => {
    if (inFlightRef.current) return;
    if (!force && silent && Date.now() - lastReloadAtRef.current < 60_000) return;
    inFlightRef.current = true;
    if (!silent) setLoading(true);
    try {
      const [pRes, lRes, hRes, tRes, fRes] = await Promise.allSettled([
        soundcloudApi.getUserPlaylists(force),
        soundcloudApi.getUserLikes(),
        soundcloudApi.getUserPlayHistory(),
        soundcloudApi.getTrendingTracks(),
        soundcloudApi.getFollowingArtists(),
      ]);
      if (pRes.status === 'fulfilled') setPlaylists((prev) => (pRes.value.length > 0 || prev.length === 0 ? pRes.value : prev));
      if (lRes.status === 'fulfilled') setLikes((prev) => (lRes.value.length > 0 || prev.length === 0 ? lRes.value : prev));
      if (hRes.status === 'fulfilled') setHistory((prev) => (hRes.value.length > 0 || prev.length === 0 ? hRes.value : prev));
      if (tRes.status === 'fulfilled') setTrending((prev) => (tRes.value.length > 0 || prev.length === 0 ? tRes.value : prev));
      if (fRes.status === 'fulfilled') setFollowing((prev) => (fRes.value.length > 0 || prev.length === 0 ? fRes.value : prev));
      lastReloadAtRef.current = Date.now();
    } catch {
    } finally {
      inFlightRef.current = false;
      if (!silent) setLoading(false);
    }
  }, []);

  const handleOpenPlaylist = async (playlist: Playlist) => {
    setSelectedPlaylistView(playlist);
    if (playlist.tracks.length === 0) {
      setSelectedPlaylistLoading(true);
      try {
        const detailed = await soundcloudApi.getPlaylistDetails(playlist.id);
        if (detailed) setSelectedPlaylistView(detailed);
      } finally {
        setSelectedPlaylistLoading(false);
      }
    }
  };

  const handlePlayCardPlaylist = async (playlist: Playlist) => {
    if (playlist.tracks.length > 0) {
      onPlayAll(playlist.tracks);
      return;
    }
    const detailed = await soundcloudApi.getPlaylistDetails(playlist.id);
    if (detailed && detailed.tracks.length > 0) {
      onPlayAll(detailed.tracks);
    }
  };

  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlaylistTitle.trim() || creatingPlaylist) return;
    setCreatingPlaylist(true);
    try {
      const created = await soundcloudApi.createCustomPlaylist(newPlaylistTitle);
      setPlaylists((prev) => [created, ...prev]);
      setNewPlaylistTitle('');
    } catch {
      // The network error is surfaced by the API error listener.
    } finally {
      setCreatingPlaylist(false);
    }
  };

  useEffect(() => {
    void reloadData(false, true);
    const unsub = soundcloudApi.subscribeLikes((trackId, isLiked) => {
      setLikes((prev) => {
        if (isLiked) {
          const found = soundcloudApi.getTrack(trackId);
          if (found && !prev.some((t) => t.id === trackId)) {
            return [{ ...found, liked: true }, ...prev];
          }
          return prev.map((t) => (t.id === trackId ? { ...t, liked: true } : t));
        } else {
          return prev.filter((t) => t.id !== trackId);
        }
      });
    });

    let lastToken = authService.getOAuthToken();
    const unsubAuth = authService.subscribe((next) => {
      if (next.oauthToken !== lastToken) {
        lastToken = next.oauthToken;
        void reloadData(true, true);
      }
    });

    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') void reloadData(true);
    }, 120000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void reloadData(true);
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      unsub();
      unsubAuth();
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [reloadData]);

  const renderPlaylistCard = (playlist: Playlist) => (
    <div
      key={playlist.id}
      className="group relative rounded-sc-card border border-sc-border bg-sc-surface p-3.5 sc-depth-card hover:-translate-y-1 hover:border-sc-accent hover:bg-sc-hover"
    >
      <div className="relative mb-3 aspect-square overflow-hidden rounded-[10px] border border-sc-border sc-depth-artwork">
        <img
          src={playlist.artwork || undefined}
          alt=""
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
        />
        {playlist.isAlbum && (
          <span className="pointer-events-none absolute top-1.5 left-1.5 rounded bg-black/75 border border-white/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-sc-accent">
            {t('albumBadge')}
          </span>
        )}
        <div className="pointer-events-none absolute inset-0 bg-black/40 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100" />
        <IconButton
          type="button"
          variant="accent"
          size="lg"
          aria-label={`${t('playAll')}: ${playlist.title}`}
          onClick={() => void handlePlayCardPlaylist(playlist)}
          className="absolute inset-0 z-10 m-auto h-12 w-12 shadow-xl opacity-0 pointer-events-none group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 [@media(hover:none)]:pointer-events-auto"
        >
          <Play size={20} fill="currentColor" className="ml-0.5" />
        </IconButton>
      </div>

      <h4 className="text-sm font-bold text-white">
        <button
          type="button"
          onClick={() => void handleOpenPlaylist(playlist)}
          className="block w-full truncate rounded-sm text-left after:absolute after:inset-0 after:cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-sc-accent"
        >
          {playlist.title}
        </button>
      </h4>
      <p className="mt-0.5 truncate text-xs text-sc-text-secondary">{playlist.artist}</p>
      <span className="mt-2 inline-block text-[11px] font-medium text-sc-accent">
        {playlist.trackCount || playlist.tracks.length} {t('tracksCount')}
      </span>
    </div>
  );

  if (selectedPlaylistView) {
    return (
      <div className="p-8 max-w-7xl mx-auto pb-32">
        <button
          onClick={() => setSelectedPlaylistView(null)}
          className="flex items-center gap-2 text-xs font-bold text-sc-text-secondary hover:text-white mb-6 transition-colors"
        >
          <ArrowLeft size={16} />
          {t('backToLibrary')}
        </button>

        <div className="flex flex-col md:flex-row items-start md:items-end gap-6 mb-8 border-b border-sc-border pb-8">
          <img
            src={selectedPlaylistView.artwork}
            alt={selectedPlaylistView.title}
            className="w-48 h-48 rounded-sc object-cover border border-sc-border shadow-2xl shrink-0"
          />
          <div className="flex-1 min-w-0">
            <span className="text-xs uppercase font-extrabold tracking-wider text-sc-accent">
              {t('playlists')}
            </span>
            <h1 className="text-3xl md:text-4xl font-black text-white mt-1 mb-2 break-words">
              {selectedPlaylistView.title}
            </h1>
            <p className="text-sm text-sc-text-secondary mb-4">
              {t('curatedBy')} <span className="text-white font-semibold">{selectedPlaylistView.artist}</span> • {selectedPlaylistView.tracks.length} {t('tracksCount')}
            </p>

            <div className="flex items-center gap-3">
              <Button
                type="button"
                onClick={() => onPlayAll(selectedPlaylistView.tracks)}
                disabled={selectedPlaylistView.tracks.length === 0}
                icon={<Play size={16} fill="currentColor" />}
                className="rounded-sc px-6 py-2.5 shadow-lg shadow-sc-accent/25"
              >
                {t('playAll')}
              </Button>
            </div>
          </div>
        </div>

        <TrackList
          tracks={selectedPlaylistView.tracks}
          currentTrackId={currentTrackId}
          isPlaying={isPlaying}
          onTrackPlay={onTrackPlay}
          onLikeToggle={onLikeToggle}
          downloadingIds={downloadingIds}
          onDownload={onDownload}
          onOpenComments={onOpenComments}
          loading={selectedPlaylistLoading}
        />
      </div>
    );
  }

  return (
    <div className="p-8 max-w-7xl mx-auto pb-32">
      <div className="border-b border-sc-border pb-6 mb-8">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-3xl font-extrabold text-white flex items-center gap-3">
              <Library className="text-sc-accent" size={32} />
              {t('libraryTitle')}
            </h1>
            <p className="text-sm text-sc-text-secondary mt-1">
              {t('librarySubtitle')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void reloadData(false, true)}
            disabled={loading}
            className="flex items-center gap-1.5 rounded-sc border border-sc-border bg-sc-surface px-3 py-1.5 text-xs font-semibold text-sc-text-secondary hover:text-white hover:border-sc-accent transition-colors shrink-0"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin text-sc-accent' : ''} />
            <span>{t('refreshPlaylists')}</span>
          </button>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-pressed={tab === 'overview'}
            onClick={() => setTab('overview')}
            className={`px-4 py-1.5 rounded-sc border whitespace-nowrap text-xs font-semibold transition-all flex items-center gap-1.5 ${
              tab === 'overview'
                ? 'border-transparent bg-sc-accent text-sc-text-on-accent shadow-md'
                : 'bg-sc-surface border-sc-border text-sc-text-secondary hover:text-white hover:bg-sc-hover'
            }`}
          >
            <LayoutGrid size={13} />
            {t('overviewTab')}
          </button>
          <button
            type="button"
            aria-pressed={tab === 'playlists'}
            onClick={() => setTab('playlists')}
            className={`px-4 py-1.5 rounded-sc border whitespace-nowrap text-xs font-semibold transition-all flex items-center gap-1.5 ${
              tab === 'playlists'
                ? 'border-transparent bg-sc-accent text-sc-text-on-accent shadow-md'
                : 'bg-sc-surface border-sc-border text-sc-text-secondary hover:text-white hover:bg-sc-hover'
            }`}
          >
            <ListMusic size={13} />
            {t('playlistsTab')} ({playlists.length})
          </button>
          <button
            type="button"
            aria-pressed={tab === 'likes'}
            onClick={() => setTab('likes')}
            className={`px-4 py-1.5 rounded-sc border whitespace-nowrap text-xs font-semibold transition-all flex items-center gap-1.5 ${
              tab === 'likes'
                ? 'border-transparent bg-sc-accent text-sc-text-on-accent shadow-md'
                : 'bg-sc-surface border-sc-border text-sc-text-secondary hover:text-white hover:bg-sc-hover'
            }`}
          >
            <Heart size={13} />
            {t('likedTab')} ({likes.length})
          </button>
          <button
            type="button"
            aria-pressed={tab === 'following'}
            onClick={() => setTab('following')}
            className={`px-4 py-1.5 rounded-sc border whitespace-nowrap text-xs font-semibold transition-all flex items-center gap-1.5 ${
              tab === 'following'
                ? 'border-transparent bg-sc-accent text-sc-text-on-accent shadow-md'
                : 'bg-sc-surface border-sc-border text-sc-text-secondary hover:text-white hover:bg-sc-hover'
            }`}
          >
            <Users size={13} />
            {t('followingArtists')} ({following.length})
          </button>
          <button
            type="button"
            aria-pressed={tab === 'history'}
            onClick={() => setTab('history')}
            className={`px-4 py-1.5 rounded-sc border whitespace-nowrap text-xs font-semibold transition-all flex items-center gap-1.5 ${
              tab === 'history'
                ? 'border-transparent bg-sc-accent text-sc-text-on-accent shadow-md'
                : 'bg-sc-surface border-sc-border text-sc-text-secondary hover:text-white hover:bg-sc-hover'
            }`}
          >
            <Clock size={13} />
            {t('historyTab')} ({history.length})
          </button>
        </div>
      </div>

      {loading ? (
        <div className="flex flex-col items-center justify-center py-24 text-sc-text-secondary">
          <Loader2 size={32} className="animate-spin-slow text-sc-accent mb-3" />
          <p className="text-sm">{t('loadingLibrary')}</p>
        </div>
      ) : tab === 'playlists' ? (
        <div>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              <ListMusic className="text-sc-accent" size={18} />
              {t('featuredPlaylists')}
            </h2>

            <form onSubmit={handleCreatePlaylist} className="flex min-w-0 items-center gap-2">
              <input
                type="text"
                value={newPlaylistTitle}
                onChange={(e) => setNewPlaylistTitle(e.target.value)}
                placeholder="Новый плейлист..."
                className="min-w-0 rounded-sc border border-sc-border bg-sc-surface px-3 py-1.5 text-xs text-white placeholder:text-sc-text-tertiary focus:border-sc-accent focus:outline-none"
              />
              <Button type="submit" size="sm" icon={<Plus size={13} />} className="rounded-sc">
                Создать
              </Button>
            </form>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-6">
            {playlists.map(renderPlaylistCard)}
          </div>
        </div>
      ) : tab === 'likes' ? (
        <div>
          {likes.length === 0 ? (
            <div className="space-y-8">
              <div className="text-center py-12 rounded-sc border border-dashed border-sc-border bg-sc-surface p-8">
                <Heart size={44} className="text-sc-accent mb-3 mx-auto" />
                <h3 className="text-lg font-bold text-white">{t('noLikedTracks')}</h3>
                <p className="text-xs text-sc-text-secondary max-w-sm mx-auto mt-1 mb-4">
                  {t('noLikedTracksDesc')}
                </p>
              </div>

              <div>
                <h3 className="text-base font-bold text-white mb-4 flex items-center gap-2">
                  <Disc3 size={16} className="text-sc-accent" />
                  {t('trendingToLike')}
                </h3>
                <TrackList
                  tracks={trending}
                  currentTrackId={currentTrackId}
                  isPlaying={isPlaying}
                  onTrackPlay={onTrackPlay}
                  onLikeToggle={onLikeToggle}
                  downloadingIds={downloadingIds}
                  onDownload={onDownload}
                  onOpenComments={onOpenComments}
                />
              </div>
            </div>
          ) : (
            <TrackList
              tracks={likes}
              currentTrackId={currentTrackId}
              isPlaying={isPlaying}
              onTrackPlay={onTrackPlay}
              onLikeToggle={onLikeToggle}
              downloadingIds={downloadingIds}
              onDownload={onDownload}
              onOpenComments={onOpenComments}
            />
          )}
        </div>
      ) : tab === 'following' ? (
        following.length === 0 ? (
          <div className="text-center py-14 rounded-sc border border-dashed border-sc-border bg-sc-surface p-8">
            <Users size={40} className="text-sc-accent mb-3 mx-auto" />
            <h3 className="text-base font-bold text-white">Вы пока ни на кого не подписаны</h3>
            <p className="text-xs text-sc-text-secondary max-w-sm mx-auto mt-1">
              Откройте профиль любого исполнителя и нажмите «Подписаться», чтобы следить за его новинками.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-5">
            {following.map((artist) => (
              <div
                key={artist.id}
                onClick={() => navigate(`/artist/${artist.id}`)}
                className="group cursor-pointer rounded-sc-card border border-sc-border bg-sc-surface p-4 text-center hover:border-sc-accent hover:bg-sc-hover transition-all flex flex-col items-center"
              >
                <div className="w-24 h-24 rounded-full overflow-hidden border-2 border-sc-border mb-3 bg-sc-bg">
                  {artist.avatar_url ? (
                    <img src={artist.avatar_url} alt={artist.username} className="w-full h-full object-cover" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-2xl font-bold text-white">
                      {artist.username.charAt(0).toUpperCase()}
                    </div>
                  )}
                </div>
                <div className="flex items-center justify-center gap-1 max-w-full">
                  <span className="text-xs font-bold text-white truncate">{artist.username}</span>
                  {artist.verified && <BadgeCheck size={13} className="text-blue-400 shrink-0" />}
                </div>
                <span className="text-[11px] text-sc-text-secondary mt-1">
                  {artist.followers_count ? `${artist.followers_count.toLocaleString()} подп.` : `${artist.track_count || 0} треков`}
                </span>
              </div>
            ))}
          </div>
        )
      ) : tab === 'history' ? (
        <TrackList
          tracks={history}
          currentTrackId={currentTrackId}
          isPlaying={isPlaying}
          onTrackPlay={onTrackPlay}
          onLikeToggle={onLikeToggle}
          downloadingIds={downloadingIds}
          onDownload={onDownload}
          onOpenComments={onOpenComments}
        />
      ) : (
        <div className="space-y-12">
          <section>
            <div className="flex items-center justify-between gap-4 mb-4">
              <h2 className="text-lg font-bold text-white flex items-center gap-2">
                <ListMusic className="text-sc-accent" size={18} />
                {t('featuredPlaylists')}
              </h2>
              <button
                onClick={() => setTab('playlists')}
                className="text-xs text-sc-accent hover:underline font-semibold"
              >
                {t('viewAll')} ({playlists.length})
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-6">
              {playlists.slice(0, 5).map(renderPlaylistCard)}
            </div>
          </section>

          <section>
            <div className="flex items-center justify-between gap-4 mb-4">
              <h2 className="text-lg font-bold text-white flex items-center gap-2">
                <Heart className="text-sc-accent" size={18} />
                {t('likedTracks')} ({likes.length})
              </h2>
              <button
                onClick={() => setTab('likes')}
                className="text-xs text-sc-accent hover:underline font-semibold"
              >
                {t('viewAll')}
              </button>
            </div>

            {likes.length === 0 ? (
              <div className="rounded-sc border border-sc-border bg-sc-surface p-6 text-center">
                <p className="text-sm text-sc-text-secondary">{t('noLikedTracks')}</p>
              </div>
            ) : (
              <TrackList
                tracks={likes.slice(0, 8)}
                currentTrackId={currentTrackId}
                isPlaying={isPlaying}
                onTrackPlay={onTrackPlay}
                onLikeToggle={onLikeToggle}
                downloadingIds={downloadingIds}
                onDownload={onDownload}
                onOpenComments={onOpenComments}
              />
            )}
          </section>
        </div>
      )}
    </div>
  );
}
