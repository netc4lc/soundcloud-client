import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { UserProfile, Track, Playlist } from '@/types';
import { soundcloudApi } from '@/services/api';
import { authService } from '@/services/auth';
import { useI18n } from '@/services/i18n';
import { ExternalLink, Heart, ListMusic, MapPin, Users, Disc3, BadgeCheck, Loader2, RefreshCw, History, AudioLines } from 'lucide-react';
import TrackList from './TrackList';

interface ProfileViewProps {
  user: UserProfile | null;
  currentTrackId: number | null;
  isPlaying: boolean;
  downloadingIds: Set<number>;
  onTrackPlay: (track: Track, list?: Track[]) => void;
  onLikeToggle: (id: number) => void;
  onDownload: (id: number) => void;
  onOpenLogin: () => void;
  onOpenComments?: (track: Track) => void;
}

export default function ProfileView({
  user,
  currentTrackId,
  isPlaying,
  downloadingIds,
  onTrackPlay,
  onLikeToggle,
  onDownload,
  onOpenLogin,
  onOpenComments,
}: ProfileViewProps) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [profileUser, setProfileUser] = useState<UserProfile | null>(user);
  const [profileTab, setProfileTab] = useState<'stream' | 'likes' | 'tracks' | 'albums' | 'playlists'>('stream');
  const [historyTracks, setHistoryTracks] = useState<Track[]>([]);
  const [likedTracks, setLikedTracks] = useState<Track[]>([]);
  const [uploadedTracks, setUploadedTracks] = useState<Track[]>([]);
  const [userAlbums, setUserAlbums] = useState<Playlist[]>([]);
  const [userPlaylists, setUserPlaylists] = useState<Playlist[]>([]);
  const [loading, setLoading] = useState(false);
  const inFlightRef = useRef(false);

  useEffect(() => {
    setProfileUser(user);
  }, [user]);

  const loadProfileData = useCallback(async (isMountedCheck: () => boolean = () => true, forceUserFetch = false) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setLoading(true);
    try {
      await authService.whenReady();
      if (!isMountedCheck()) return;

      let activeUser = user ?? authService.getSession().user ?? null;
      if (authService.isAuthenticated() && (!activeUser || forceUserFetch)) {
        const fresh = await soundcloudApi.getCurrentUser();
        if (isMountedCheck() && fresh) {
          activeUser = fresh;
          setProfileUser(fresh);
        }
      }

      const [historyRes, likesRes, playlistsRes, uploadedRes, albumsRes] = await Promise.allSettled([
        soundcloudApi.getUserPlayHistory(),
        soundcloudApi.getUserLikes(),
        soundcloudApi.getUserPlaylists(),
        activeUser?.id ? soundcloudApi.getArtistTracks(activeUser.id, 50) : Promise.resolve([] as Track[]),
        activeUser?.id ? soundcloudApi.getArtistAlbums(activeUser.id, 30) : Promise.resolve([] as Playlist[]),
      ]);

      if (!isMountedCheck()) return;

      if (historyRes.status === 'fulfilled' && (historyRes.value.length > 0 || historyTracks.length === 0)) {
        setHistoryTracks(historyRes.value);
      }
      if (likesRes.status === 'fulfilled' && (likesRes.value.length > 0 || likedTracks.length === 0)) {
        setLikedTracks(likesRes.value);
      }
      if (playlistsRes.status === 'fulfilled' && (playlistsRes.value.length > 0 || userPlaylists.length === 0)) {
        setUserPlaylists(playlistsRes.value);
      }
      if (uploadedRes.status === 'fulfilled') {
        setUploadedTracks(uploadedRes.value);
      }
      if (albumsRes.status === 'fulfilled') {
        setUserAlbums(albumsRes.value);
      }
    } catch {
    } finally {
      inFlightRef.current = false;
      if (isMountedCheck()) setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    let isMounted = true;
    let lastToken = authService.getOAuthToken();
    void loadProfileData(() => isMounted);

    const unsub = soundcloudApi.subscribeLikes((trackId, isLiked) => {
      setLikedTracks((prev) => {
        if (isLiked) {
          const found = soundcloudApi.getTrack(trackId);
          if (found && !prev.some((tr) => tr.id === trackId)) {
            return [{ ...found, liked: true }, ...prev];
          }
          return prev.map((tr) => (tr.id === trackId ? { ...tr, liked: true } : tr));
        } else {
          return prev.filter((tr) => tr.id !== trackId);
        }
      });
    });

    const unsubAuth = authService.subscribe((next) => {
      if (next.oauthToken !== lastToken) {
        lastToken = next.oauthToken;
        void loadProfileData(() => isMounted);
      }
    });

    return () => {
      isMounted = false;
      unsub();
      unsubAuth();
    };
  }, [loadProfileData]);

  const username = profileUser?.username || 'SoundCloud Member';
  const rawAvatar = profileUser?.avatar_url;
  const avatar = rawAvatar ? rawAvatar.replace('-large', '-t500x500') : '';
  const banner = profileUser?.header_image_url;
  const location = [profileUser?.city, profileUser?.country_code].filter(Boolean).join(', ');

  const handleOpenWebProfile = () => {
    if (profileUser?.permalink_url && (window as any).electronAPI?.openExternal) {
      (window as any).electronAPI.openExternal(profileUser.permalink_url);
    }
  };

  return (
    <div className="p-8 max-w-6xl mx-auto pb-32">
      <div className="relative rounded-sc-card overflow-hidden border border-sc-border-strong bg-sc-surface sc-depth-hero mb-8">
        <div className="absolute inset-0 h-52 md:h-60 bg-gradient-to-r from-sc-surface to-sc-surface-2 overflow-hidden pointer-events-none">
          {banner ? (
            <img
              src={banner}
              alt={username}
              className="w-full h-full object-cover opacity-75"
            />
          ) : avatar ? (
            <img
              src={avatar}
              alt={username}
              className="w-full h-full object-cover opacity-20 blur-2xl scale-125"
            />
          ) : null}
          <div className="absolute inset-0 bg-gradient-to-t from-sc-surface via-sc-surface/65 to-transparent" />
        </div>

        <div className="relative z-10 pt-24 md:pt-28 px-6 md:px-8 pb-6 flex flex-col md:flex-row items-center md:items-end gap-6">
          {avatar ? (
            <img
              src={avatar}
              alt={username}
              className="h-32 w-32 md:h-36 md:w-36 rounded-full object-cover border-4 border-sc-surface shadow-2xl shrink-0 ring-1 ring-sc-border"
            />
          ) : (
            <div className="h-32 w-32 md:h-36 md:w-36 rounded-full bg-sc-surface-2 border-4 border-sc-surface shadow-2xl shrink-0 flex items-center justify-center text-3xl font-black text-white ring-1 ring-sc-border">
              {username.charAt(0).toUpperCase()}
            </div>
          )}

          <div className="flex-1 text-center md:text-left min-w-0">
            <div className="flex items-center justify-center md:justify-start gap-2">
              <span className="text-[11px] font-bold uppercase tracking-widest text-sc-accent">{t('profileTitle')}</span>
              {profileUser?.verified && (
                <span className="inline-flex items-center gap-1 rounded bg-blue-500/10 px-2 py-0.5 text-[10px] font-bold text-blue-400 border border-blue-500/20">
                  <BadgeCheck size={12} />
                  Verified
                </span>
              )}
            </div>
            <h1 className="text-3xl md:text-4xl font-extrabold text-white mt-1 truncate">{username}</h1>

            <div className="flex flex-wrap items-center justify-center md:justify-start gap-4 text-xs text-sc-text-secondary mt-2">
              {location && (
                <div className="flex items-center gap-1">
                  <MapPin size={13} className="text-sc-accent" />
                  <span>{location}</span>
                </div>
              )}
              <div className="flex items-center gap-1">
                <Users size={13} />
                <span>{profileUser?.followers_count ?? 0} {t('followersCount')}</span>
              </div>
              <div className="flex items-center gap-1">
                <span>{profileUser?.followings_count ?? 0} {t('followingCount')}</span>
              </div>
              <div className="flex items-center gap-1">
                <History size={13} />
                <span>{historyTracks.length} {t('streamTracksCount')}</span>
              </div>
              <div className="flex items-center gap-1">
                <Heart size={13} />
                <span>{likedTracks.length} {t('likesCount')}</span>
              </div>
            </div>

            {profileUser?.description && (
              <p className="text-xs text-sc-text-secondary mt-3 line-clamp-2 max-w-2xl">
                {profileUser.description}
              </p>
            )}
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {profileUser?.permalink_url && (
              <button
                onClick={handleOpenWebProfile}
                className="flex items-center gap-1.5 rounded-sc border border-sc-border bg-sc-surface px-3.5 py-2 text-xs font-semibold text-white hover:bg-sc-hover transition-colors"
              >
                <ExternalLink size={14} />
                {t('openOnWeb')}
              </button>
            )}
            <button
              onClick={() => void loadProfileData(() => true, true)}
              disabled={loading}
              className="flex items-center justify-center rounded-sc border border-sc-border bg-sc-surface px-3 py-2 text-xs font-semibold text-sc-text-secondary hover:text-white hover:bg-sc-hover hover:border-sc-border-strong transition-colors cursor-pointer disabled:opacity-60 sc-depth-card"
              title={t('refreshStream')}
            >
              <RefreshCw size={13} className={loading ? 'animate-spin text-sc-accent' : ''} />
            </button>
            <button
              onClick={onOpenLogin}
              className="flex items-center gap-1.5 rounded-sc bg-sc-accent px-4 py-2 text-xs font-bold text-sc-text-on-accent hover:bg-sc-accent-hover transition-colors shadow-lg shadow-sc-accent/25"
            >
              {t('switchAccount')}
            </button>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 border-b border-sc-border pb-3 mb-6 flex-wrap">
        <button
          onClick={() => setProfileTab('stream')}
          className={`flex items-center gap-2 px-4 py-2 rounded-sc text-sm font-semibold transition-colors ${
            profileTab === 'stream'
              ? 'bg-sc-accent text-sc-text-on-accent'
              : 'text-sc-text-secondary hover:text-white hover:bg-sc-surface'
          }`}
        >
          <History size={15} />
          {t('recentlyPlayed')} ({historyTracks.length})
        </button>
        <button
          onClick={() => setProfileTab('likes')}
          className={`flex items-center gap-2 px-4 py-2 rounded-sc text-sm font-semibold transition-colors ${
            profileTab === 'likes'
              ? 'bg-sc-accent text-sc-text-on-accent'
              : 'text-sc-text-secondary hover:text-white hover:bg-sc-surface'
          }`}
        >
          <Heart size={15} />
          {t('likedTracks')} ({likedTracks.length})
        </button>
        {uploadedTracks.length > 0 && (
          <button
            onClick={() => setProfileTab('tracks')}
            className={`flex items-center gap-2 px-4 py-2 rounded-sc text-sm font-semibold transition-colors ${
              profileTab === 'tracks'
                ? 'bg-sc-accent text-sc-text-on-accent'
                : 'text-sc-text-secondary hover:text-white hover:bg-sc-surface'
            }`}
          >
            <AudioLines size={15} />
            {t('artistTracks')} ({uploadedTracks.length})
          </button>
        )}
        {userAlbums.length > 0 && (
          <button
            onClick={() => setProfileTab('albums')}
            className={`flex items-center gap-2 px-4 py-2 rounded-sc text-sm font-semibold transition-colors ${
              profileTab === 'albums'
                ? 'bg-sc-accent text-sc-text-on-accent'
                : 'text-sc-text-secondary hover:text-white hover:bg-sc-surface'
            }`}
          >
            <Disc3 size={15} />
            {t('artistAlbums')} ({userAlbums.length})
          </button>
        )}
        <button
          onClick={() => setProfileTab('playlists')}
          className={`flex items-center gap-2 px-4 py-2 rounded-sc text-sm font-semibold transition-colors ${
            profileTab === 'playlists'
              ? 'bg-sc-accent text-sc-text-on-accent'
              : 'text-sc-text-secondary hover:text-white hover:bg-sc-surface'
          }`}
        >
          <ListMusic size={15} />
          {t('playlists')} ({userPlaylists.length})
        </button>
      </div>

      <div>
        {loading && historyTracks.length === 0 && likedTracks.length === 0 ? (
          <div className="flex items-center justify-center py-16 text-sc-text-secondary gap-2">
            <Loader2 size={20} className="animate-spin text-sc-accent" />
          </div>
        ) : (
          <>
            {profileTab === 'stream' && (
              <TrackList
                tracks={historyTracks}
                currentTrackId={currentTrackId}
                isPlaying={isPlaying}
                onTrackPlay={onTrackPlay}
                onLikeToggle={onLikeToggle}
                downloadingIds={downloadingIds}
                onDownload={onDownload}
                onOpenComments={onOpenComments}
              />
            )}

            {profileTab === 'likes' && (
              <TrackList
                tracks={likedTracks}
                currentTrackId={currentTrackId}
                isPlaying={isPlaying}
                onTrackPlay={onTrackPlay}
                onLikeToggle={onLikeToggle}
                downloadingIds={downloadingIds}
                onDownload={onDownload}
                onOpenComments={onOpenComments}
              />
            )}

            {profileTab === 'tracks' && (
              <TrackList
                tracks={uploadedTracks}
                currentTrackId={currentTrackId}
                isPlaying={isPlaying}
                onTrackPlay={onTrackPlay}
                onLikeToggle={onLikeToggle}
                downloadingIds={downloadingIds}
                onDownload={onDownload}
                onOpenComments={onOpenComments}
              />
            )}

            {(profileTab === 'playlists' || profileTab === 'albums') && (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
                {(profileTab === 'albums' ? userAlbums : userPlaylists).map((p) => (
                  <div
                    key={p.id}
                    onClick={() => navigate(`/playlist/${p.id}`, { state: { playlist: p } })}
                    className="group cursor-pointer rounded-sc border border-sc-border bg-sc-surface p-3 hover:border-sc-accent transition-all"
                  >
                    <img
                      src={p.artwork || '/favicon.png'}
                      alt={p.title}
                      className="aspect-square w-full rounded-sc object-cover mb-2 border border-sc-border"
                    />
                    <h4 className="text-xs font-bold text-white truncate">{p.title}</h4>
                    <p className="text-[11px] text-sc-text-secondary truncate mt-0.5">
                      {p.trackCount || p.tracks.length} {t('tracksCount')}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
