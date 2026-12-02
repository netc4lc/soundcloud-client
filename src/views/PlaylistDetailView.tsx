import React, { useState, useEffect } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Play, Download, Heart, ListMusic, Loader2 } from 'lucide-react';
import { Track, Playlist } from '@/types';
import { soundcloudApi } from '@/services/api';
import { useI18n } from '@/services/i18n';
import TrackList from '@/components/TrackList';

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

  const [playlist, setPlaylist] = useState<Playlist | null>(
    (location.state as { playlist?: Playlist })?.playlist ?? null
  );
  const [loading, setLoading] = useState(!playlist || playlist.tracks.length === 0);
  const [liked, setLiked] = useState(() =>
    playlist ? soundcloudApi.isPlaylistLiked(playlist.id) : false
  );

  useEffect(() => {
    let active = true;
    const initial = (location.state as { playlist?: Playlist })?.playlist;
    const preview = initial && String(initial.id) === id ? initial : null;
    setPlaylist(preview);
    setLiked(id ? soundcloudApi.isPlaylistLiked(id) : false);
    if (!id) {
      setLoading(false);
      return;
    }

    setLoading(!preview);
    soundcloudApi.getPlaylistDetails(id).then((detailed) => {
      if (active && detailed) {
        setPlaylist(detailed);
        setLiked(soundcloudApi.isPlaylistLiked(detailed.id));
      }
    }).catch(() => {}).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [id, location.state]);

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
    );
  }

  const totalSeconds = playlist.tracks.reduce((acc, tr) => acc + (tr.duration || 0), 0);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const durationText =
    hours > 0
      ? `${hours} ${t('hoursShort')} ${minutes} ${t('minShort')}`
      : `${minutes} ${t('minShort')}`;

  return (
    <div className="p-4 md:p-6 space-y-6">

      <button
        onClick={() => navigate(-1)}
        className="flex items-center gap-2 text-xs font-semibold text-sc-text-secondary hover:text-white transition-colors"
      >
        <ArrowLeft size={14} />
        {t('backToPlaylists')}
      </button>

      <div className="flex flex-col md:flex-row gap-6 items-center md:items-end rounded-sc-modal sc-glass border border-sc-border bg-sc-surface p-6 shadow-2xl">
        {playlist.artwork ? (
          <img
            src={playlist.artwork}
            alt={playlist.title}
            className="h-44 w-44 rounded-sc object-cover border border-sc-border shadow-2xl shrink-0"
          />
        ) : (
          <div className="h-44 w-44 rounded-sc bg-sc-bg border border-sc-border flex items-center justify-center text-sc-text-secondary shrink-0">
            <ListMusic size={48} className="opacity-40" />
          </div>
        )}

        <div className="flex-1 min-w-0 space-y-2 text-center md:text-left">
          <span className="text-[11px] font-bold uppercase tracking-wider text-sc-accent">
            {t('playlistUpper')}
          </span>
          <h1 className="text-2xl md:text-3xl font-extrabold text-white tracking-tight leading-tight">
            {playlist.title}
          </h1>
          <p className="text-xs text-sc-text-secondary">
            {playlist.artist && (
              <>
                <strong className="text-white">{playlist.artist}</strong>
                {' • '}
              </>
            )}
            {playlist.tracks.length} {t('tracksCount')}
            {totalSeconds > 0 && <> • {durationText}</>}
          </p>

          <div className="pt-3 flex flex-wrap items-center justify-center md:justify-start gap-3">
            {playlist.tracks.length > 0 && (
              <button
                onClick={() => onTrackPlay(playlist.tracks[0], playlist.tracks)}
                className="inline-flex items-center gap-2 rounded-full bg-sc-accent px-6 py-2.5 text-sm font-bold text-sc-text-on-accent hover:bg-sc-accent-hover transition-colors shadow-lg shadow-sc-accent/25 active:scale-95"
              >
                <Play size={16} fill="currentColor" />
                {t('playAll')}
              </button>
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
      />
    </div>
  );
};
