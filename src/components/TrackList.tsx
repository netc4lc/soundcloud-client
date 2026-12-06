import { Link } from 'react-router-dom';
import { Play, Pause, Heart, Download, Loader2, MessageSquare } from 'lucide-react';
import { Track } from '@/types';
import { formatTime, formatRelativeTime } from '@/services/utils';
import { useI18n } from '@/services/i18n';
import { TrackActionMenu } from './TrackActionMenu';
import { PlayingBars } from './ui/PlayingBars';

const trackColumns = 'grid grid-cols-[28px_minmax(0,1fr)_6rem_28px] items-center gap-2 md:grid-cols-[28px_minmax(0,1fr)_3.5rem_6rem_28px] xl:grid-cols-[28px_minmax(0,1fr)_minmax(5rem,0.35fr)_4rem_4.5rem_6rem_28px] xl:gap-4';

interface TrackListProps {
  tracks: Track[];
  currentTrackId: number | null;
  isPlaying: boolean;
  onTrackPlay: (track: Track, list?: Track[]) => void;
  onLikeToggle: (id: number) => void;
  downloadingIds: Set<number>;
  onDownload: (id: number) => void;
  onOpenComments?: (track: Track) => void;
  loading?: boolean;
  onRetry?: () => void;
}

export default function TrackList({
  tracks,
  currentTrackId,
  isPlaying,
  onTrackPlay,
  onLikeToggle,
  downloadingIds,
  onDownload,
  onOpenComments,
  loading = false,
  onRetry,
}: TrackListProps) {
  const { t } = useI18n();

  return (
    <div className="px-1 pb-32 sm:px-4 lg:px-8">
      <div className={`${trackColumns} select-none border-b border-sc-border pb-2 text-xs font-semibold uppercase tracking-wider text-sc-text-secondary`}>
        <span className="text-center">#</span>
        <span className="min-w-0 truncate">{t('colTitle')}</span>
        <span className="hidden truncate xl:block">{t('colArtist')}</span>
        <span className="hidden truncate text-right md:block">{t('colDuration')}</span>
        <span className="hidden truncate text-right xl:block">{t('colPlays')}</span>
        <span className="truncate text-center">{t('colActions')}</span>
        <span></span>
      </div>

      {loading ? (
        <div className="space-y-2 py-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className={`${trackColumns} animate-pulse py-3`}
            >
              <div className="h-4 w-4 bg-sc-surface-2 rounded mx-auto" />
              <div className="flex items-center gap-3 min-w-0">
                <div className="h-10 w-10 bg-sc-surface-2 rounded-sc shrink-0" />
                <div className="h-4 w-48 bg-sc-surface-2 rounded" />
              </div>
              <div className="hidden h-3 max-w-28 rounded bg-sc-surface-2 xl:block" />
              <div className="ml-auto hidden h-3 w-12 rounded bg-sc-surface-2 md:block" />
              <div className="ml-auto hidden h-3 w-16 rounded bg-sc-surface-2 xl:block" />
              <div className="h-4 w-14 bg-sc-surface-2 rounded mx-auto" />
              <div />
            </div>
          ))}
        </div>
      ) : tracks.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center space-y-3">
          <p className="text-sm text-sc-text-secondary max-w-md">
            {t('noTracksFound')}
          </p>
          {onRetry && (
            <button
              onClick={onRetry}
              className="rounded-sc border border-sc-border bg-sc-surface px-4 py-1.5 text-xs font-semibold text-white hover:border-sc-accent transition-colors cursor-pointer"
            >
              {t('refreshStream')}
            </button>
          )}
        </div>
      ) : (
        tracks.map((track, index) => {
          const isCurrent = currentTrackId === track.id;
          const isDownloading = downloadingIds.has(track.id);
          const showPlay = isCurrent && isPlaying;

          return (
            <div
              key={track.id}
              className={`group ${trackColumns} rounded-sc py-2.5 transition-all hover:bg-sc-hover select-none ${
                isCurrent ? 'bg-sc-surface-2 border border-sc-border-strong sc-depth-card' : 'hover:shadow-sc-card'
              }`}
            >
              <button
                type="button"
                aria-label={`${t(showPlay ? 'pause' : 'play')}: ${track.title}`}
                onClick={() => onTrackPlay(track, tracks)}
                className="grid h-7 w-7 place-items-center rounded-full text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sc-accent"
              >
                <span aria-hidden="true" className={`row-start-1 col-start-1 text-sm group-hover:opacity-0 group-focus-within:opacity-0 [@media(hover:none)]:opacity-0 ${isCurrent ? 'font-bold text-sc-accent' : 'text-sc-text-secondary'}`}>
                  {showPlay ? <PlayingBars /> : index + 1}
                </span>
                <span aria-hidden="true" className="row-start-1 col-start-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                  {showPlay ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" className="ml-0.5" />}
                </span>
              </button>

              <div className="flex items-center gap-3 min-w-0">
                <img
                  src={track.artwork}
                  alt={track.title}
                  className="h-10 w-10 rounded-sc object-cover border border-sc-border shrink-0 sc-depth-artwork"
                  loading="lazy"
                />
                <div className="min-w-0 flex-1">
                  <h4>
                    <Link
                      to={`/tracks/${track.id}`}
                      className={`block truncate text-sm font-semibold hover:underline ${isCurrent ? 'font-bold text-sc-accent' : 'text-white'}`}
                    >
                      {track.title}
                    </Link>
                  </h4>
                  <Link
                    to={`/artist/${encodeURIComponent(track.artistId ? String(track.artistId) : track.artist)}`}
                    className="block truncate text-xs text-sc-text-secondary hover:text-white hover:underline xl:hidden"
                  >
                    {track.artist}
                  </Link>
                  {(track.created_at || track.display_date) && (
                    <p className="text-[11px] text-sc-text-secondary truncate">
                      {formatRelativeTime(track.created_at || track.display_date)}
                    </p>
                  )}
                </div>
              </div>

              <Link
                to={`/artist/${encodeURIComponent(track.artistId ? String(track.artistId) : track.artist)}`}
                className="hidden truncate text-xs text-sc-text-secondary hover:text-white hover:underline xl:block"
              >
                {track.artist}
              </Link>

              <div className="hidden text-right font-mono text-xs text-sc-text-secondary md:block">
                {formatTime(track.duration)}
              </div>

              <div className="hidden text-right font-mono text-xs font-semibold text-sc-accent xl:block">
                {track.plays || '-'}
              </div>

              <div className="flex items-center justify-center gap-2">
                <button
                  onClick={() => onLikeToggle(track.id)}
                  className={`p-1.5 transition-colors hover:text-sc-accent ${track.liked ? 'text-sc-accent' : 'text-sc-text-secondary'}`}
                  title={track.liked ? t('trackLiked') : t('like')}
                >
                  <Heart size={16} fill={track.liked ? 'var(--sc-accent)' : 'none'} />
                </button>

                {onOpenComments && (
                  <button
                    onClick={() => onOpenComments(track)}
                    className="p-1.5 text-sc-text-secondary hover:text-sc-accent transition-colors"
                    title={t('comments')}
                  >
                    <MessageSquare size={16} />
                  </button>
                )}

                <button
                  onClick={() => onDownload(track.id)}
                  disabled={isDownloading}
                  className="p-1.5 text-sc-text-secondary hover:text-sc-accent transition-colors disabled:opacity-50"
                  title={t('download')}
                >
                  {isDownloading ? (
                    <Loader2 size={16} className="animate-spin-slow text-sc-accent" />
                  ) : (
                    <Download size={16} />
                  )}
                </button>
              </div>

              <div className="flex items-center justify-end">
                <TrackActionMenu
                  track={track}
                  onDownload={(tr) => onDownload(tr.id)}
                />
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}
