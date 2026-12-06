import React, { useState, useEffect, useCallback } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Play, Download, Heart, ListMusic, Loader2, Shuffle, Disc3 } from 'lucide-react';
import { Track, Playlist } from '@/types';
import { soundcloudApi } from '@/services/api';
import { useI18n } from '@/services/i18n';
import TrackList from '@/components/TrackList';
import { ErrorState } from '@/components/ui/ErrorState';

interface PlaylistDetailViewProps {
  currentTrackId: number | null;
  isPlaying: boolean;
  downloadingIds: Set<number>;
  onTrackPlay: (track: Track, list?: Track[]) => void;
  onLikeToggle: (id: number) => void;
  onDownload: (id: number) => void;
  onOpenComments?: (track: Track) => void;
  downloadingAll?: boolean;
  onDownloadAll?: (playlist: Playlist) => void;
}

export const PlaylistDetailView: React.FC<PlaylistDetailViewProps> = ({
  currentTrackId,
  isPlaying,
  downloadingIds,
  onTrackPlay,
  onLikeToggle,
  onDownload,
  onOpenComments,
  downloadingAll = false,
  onDownloadAll,
}) => {
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const { id } = useParams<{ id: string }>();

  const initialPreview = (() => {
    const candidate = (location.state as { playlist?: Playlist })?.playlist;
    return candidate && String(candidate.id) === id ? candidate : null;
  })();

  const [playlist, setPlaylist] = useState<Playlist | null>(initialPreview);
  const [loading, setLoading] = useState(!initialPreview);
  const [tracksLoading, setTracksLoading] = useState(!initialPreview || initialPreview.tracks.length === 0);
  const [error, setError] = useState<string | null>(null);
  const [liked, setLiked] = useState(() =>
    initialPreview ? soundcloudApi.isPlaylistLiked(initialPreview.id) : false
  );

  const loadDetails = useCallback(async (activeCheck: () => boolean) => {
    if (!id) {
      setLoading(false);
      setTracksLoading(false);
      return;
    }
    setError(null);
    setTracksLoading(true);
    try {
      const detailed = await soundcloudApi.getPlaylistDetails(id);
      if (!activeCheck()) return;
      if (detailed) {
        setPlaylist(detailed);
        setLiked(soundcloudApi.isPlaylistLiked(detailed.id));
      } else if (!playlist) {
        setError(t('noTracks'));
      }
    } catch (err: any) {
      if (activeCheck() && !playlist) {
        setError(err?.message || t('networkError'));
      }
    } finally {
      if (activeCheck()) {
        setLoading(false);
        setTracksLoading(false);
      }
    }
  }, [id, t]);

  useEffect(() => {
    let active = true;
    const candidate = (location.state as { playlist?: Playlist })?.playlist;
    const preview = candidate && String(candidate.id) === id ? candidate : null;
    setPlaylist(preview);
    setLiked(id ? soundcloudApi.isPlaylistLiked(id) : false);
    setLoading(!preview);
    setTracksLoading(!preview || preview.tracks.length === 0);
    setError(null);

    if (id) {
      void (async () => {
        try {
          const detailed = await soundcloudApi.getPlaylistDetails(id);
          if (!active) return;
          if (detailed) {
            setPlaylist(detailed);
            setLiked(soundcloudApi.isPlaylistLiked(detailed.id));
          } else if (!preview) {
            setError(t('noTracks'));
          }
        } catch (err: any) {
          if (active && !preview) {
            setError(err?.message || t('networkError'));
          }
        } finally {
          if (active) {
            setLoading(false);
            setTracksLoading(false);
          }
        }
      })();
    } else {
      setLoading(false);
      setTracksLoading(false);
    }

    return () => { active = false; };
  }, [id, location.state, t]);

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-4 text-sc-text-secondary">
        <Loader2 size={32} className="animate-spin text-sc-accent" />
        <span className="text-sm">{t('loading')}</span>
      </div>
    );
  }

  if (!playlist) {
    return (
      <div className="p-8 max-w-4xl mx-auto">
        {error ? (
          <ErrorState message={error} onRetry={() => void loadDetails(() => true)} />
        ) : (
          <div className="flex flex-col items-center justify-center h-64 gap-4 text-sc-text-secondary">
            <ListMusic size={48} className="opacity-30" />
            <span className="text-sm">{t('noTracks')}</span>
            <button
              onClick={() => navigate(-1)}
              className="flex items-center gap-2 text-xs font-semibold text-sc-accent hover:underline"
            >
              <ArrowLeft size={14} />
              {t('back')}
            </button>
          </div>
        )}
      </div>
    );
  }

  const totalSeconds = playlist.tracks.reduce((acc, tr) => acc + (tr.duration || 0), 0);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const durationText =
    hours > 0
      ? `${hours} ${t('hoursShort')} ${minutes} ${t('minShort')}`
      : `${minutes} ${t('minShort')}`;

  const handleShufflePlay = () => {
    if (playlist.tracks.length === 0) return;
    const shuffled = [...playlist.tracks].sort(() => Math.random() - 0.5);
    onTrackPlay(shuffled[0], shuffled);
  };

  return (
    <div className="p-4 md:p-6 space-y-6">

      <button
        onClick={() => navigate(-1)}
        className="flex items-center gap-2 text-xs font-semibold text-sc-text-secondary hover:text-white transition-colors"
      >
        <ArrowLeft size={14} />
        {t('backToPlaylists')}
      </button>

      <div className="flex flex-col md:flex-row gap-6 items-center md:items-end rounded-sc-modal sc-glass border border-sc-border-strong bg-sc-surface p-6 sc-depth-hero">
        {playlist.artwork ? (
          <img
            src={playlist.artwork}
            alt={playlist.title}
            className="h-44 w-44 rounded-sc object-cover border border-sc-border-strong sc-depth-artwork shrink-0"
          />
        ) : (
          <div className="h-44 w-44 rounded-sc bg-sc-bg border border-sc-border flex items-center justify-center text-sc-text-secondary shrink-0">
            {playlist.isAlbum ? <Disc3 size={48} className="opacity-40" /> : <ListMusic size={48} className="opacity-40" />}
          </div>
        )}

        <div className="flex-1 min-w-0 space-y-2 text-center md:text-left">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-sc-accent">
            {playlist.isAlbum ? <Disc3 size={12} /> : <ListMusic size={12} />}
            {playlist.isAlbum ? t('albumBadge') : t('playlistUpper')}
          </span>
          <h1 className="text-2xl md:text-3xl font-extrabold text-white tracking-tight leading-tight">
            {playlist.title}
          </h1>
          <p className="text-xs text-sc-text-secondary">
            {playlist.artist && (
              <>
                <strong
                  onClick={() => {
                    const target = playlist.artistId ? String(playlist.artistId) : playlist.artist;
                    navigate(`/artist/${encodeURIComponent(target)}`);
                  }}
                  className="text-white hover:text-sc-accent hover:underline cursor-pointer"
                >
                  {playlist.artist}
                </strong>
                {' • '}
              </>
            )}
            {playlist.tracks.length || playlist.trackCount || 0} {t('tracksCount')}
            {totalSeconds > 0 && <> • {durationText}</>}
          </p>

          <div className="pt-3 flex flex-wrap items-center justify-center md:justify-start gap-3">
            {playlist.tracks.length > 0 && (
              <>
                <button
                  onClick={() => onTrackPlay(playlist.tracks[0], playlist.tracks)}
                  className="inline-flex items-center gap-2 rounded-full bg-sc-accent px-6 py-2.5 text-sm font-bold text-sc-text-on-accent hover:bg-sc-accent-hover transition-colors shadow-lg shadow-sc-accent/25 active:scale-95"
                >
                  <Play size={16} fill="currentColor" />
                  {t('playAll')}
                </button>
                <button
                  onClick={handleShufflePlay}
                  className="inline-flex items-center gap-2 rounded-full border border-sc-border bg-sc-surface px-4 py-2.5 text-sm font-medium text-white hover:bg-sc-hover hover:border-sc-border-strong transition-colors active:scale-95"
                >
                  <Shuffle size={15} />
                  {t('shuffle')}
                </button>
              </>
            )}
            {onDownloadAll && (
              <button
                onClick={() => onDownloadAll(playlist)}
                disabled={downloadingAll}
                className="inline-flex items-center gap-2 rounded-full border border-sc-border bg-sc-surface px-5 py-2.5 text-sm font-medium hover:bg-sc-hover hover:border-sc-border-strong transition-colors active:scale-95 disabled:opacity-50"
              >
                {downloadingAll ? (
                  <Loader2 size={15} className="animate-spin text-sc-accent" />
                ) : (
                  <Download size={15} />
                )}
                {t('downloadPlaylistFree')}
              </button>
            )}
            <button
              onClick={() => { void soundcloudApi.toggleLikePlaylist(playlist.id).then(setLiked).catch(() => {}); }}
              className={`inline-flex items-center gap-2 rounded-full border border-sc-border bg-sc-surface px-4 py-2.5 text-sm font-medium hover:bg-sc-hover transition-colors active:scale-95 ${
                liked ? 'text-sc-accent border-sc-accent/40' : 'text-white'
              }`}
            >
              <Heart size={15} fill={liked ? 'var(--sc-accent)' : 'none'} />
              {t('like')}
            </button>
          </div>
        </div>
      </div>

      <TrackList
        tracks={playlist.tracks}
        currentTrackId={currentTrackId}
        isPlaying={isPlaying}
        onTrackPlay={(tr) => onTrackPlay(tr, playlist.tracks)}
        onLikeToggle={onLikeToggle}
        downloadingIds={downloadingIds}
        onDownload={onDownload}
        onOpenComments={onOpenComments}
        loading={tracksLoading && playlist.tracks.length === 0}
        onRetry={() => void loadDetails(() => true)}
      />
    </div>
  );
};
