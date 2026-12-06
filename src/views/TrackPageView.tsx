import React, { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  Play,
  Pause,
  Heart,
  Download,
  MessageSquare,
  Share2,
  ArrowLeft,
  Repeat2,
  ListPlus,
  ListMusic,
  Calendar,
  Tag,
} from 'lucide-react';
import { Track, Comment } from '@/types';
import { soundcloudApi } from '@/services/api';
import { queueService } from '@/services/queue';
import { formatTime, formatRelativeTime } from '@/services/utils';
import Waveform from '@/components/Waveform';
import { TrackRow } from '@/components/ui/TrackRow';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { ErrorState } from '@/components/ui/ErrorState';
import { AddToPlaylistModal } from '@/components/AddToPlaylistModal';
import { useI18n } from '@/services/i18n';

interface TrackPageViewProps {
  onPlayTrack: (track: Track, list?: Track[]) => void;
  currentTrack: Track | null;
  isPlaying: boolean;
  progress?: number;
  currentTime?: number;
  duration?: number;
  onSeek?: (progress: number) => void;
  onLikeTrack: (track: Track) => void;
  onDownloadTrack: (track: Track) => void;
}

export const TrackPageView: React.FC<TrackPageViewProps> = ({
  onPlayTrack,
  currentTrack,
  isPlaying,
  progress = 0,
  currentTime = 0,
  duration = 0,
  onSeek,
  onLikeTrack,
  onDownloadTrack,
}) => {
  const { t } = useI18n();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [track, setTrack] = useState<Track | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [relatedTracks, setRelatedTracks] = useState<Track[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [commentInput, setCommentInput] = useState('');
  const [reposted, setReposted] = useState(false);
  const [playlistModalOpen, setPlaylistModalOpen] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const trackId = Number(id);

  const showNotice = (msg: string) => {
    setActionNotice(msg);
    setTimeout(() => setActionNotice(null), 2500);
  };

  useEffect(() => {
    if (!trackId || isNaN(trackId)) return;

    let isCancelled = false;
    const loadTrackDetails = async () => {
      setLoading(true);
      setError(null);
      try {
        const [trackData, commentsData, related] = await Promise.all([
          soundcloudApi.fetchTrack(trackId),
          soundcloudApi.getTrackComments(trackId).catch(() => []),
          soundcloudApi.getRelatedTracks(trackId, 10),
        ]);
        if (!isCancelled) {
          setTrack(trackData);
          if (trackData) {
            setReposted(soundcloudApi.isTrackReposted(trackData.id) || Boolean(trackData.reposted));
          }
          setComments(commentsData);
          setRelatedTracks(related.filter((r) => r.id !== trackId));
        }
      } catch (err: any) {
        if (!isCancelled) {
          setError(err?.message || 'Failed to load track');
        }
      } finally {
        if (!isCancelled) {
          setLoading(false);
        }
      }
    };

    loadTrackDetails();

    const unsubLikes = soundcloudApi.subscribeLikes((likedId, isLiked) => {
      if (likedId === trackId) {
        setTrack((prev) => (prev ? { ...prev, liked: isLiked } : prev));
      }
    });

    return () => {
      isCancelled = true;
      unsubLikes();
    };
  }, [trackId]);

  const handlePostComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentInput.trim() || !track) return;
    const timestampMs = currentTrack?.id === track.id ? Math.round(currentTime * 1000) : 0;
    try {
      const newComment = await soundcloudApi.postTrackComment(track.id, commentInput.trim(), timestampMs);
      if (newComment) {
        setComments((prev) => [newComment, ...prev]);
        setCommentInput('');
      }
    } catch {}
  };

  const isCurrentPlaying = currentTrack?.id === track?.id;
  const effectiveDuration = isCurrentPlaying && duration > 0 ? duration : track?.duration || 0;

  const handleSeekTrack = (ratio: number) => {
    if (isCurrentPlaying && onSeek) {
      onSeek(ratio);
    } else if (track) {
      (track as any)._restoredPosition = ratio * (track.duration || 0);
      onPlayTrack(track);
    }
  };

  const parsedTags = (track?.tag_list || '')
    .match(/"[^"]+"|\S+/g)
    ?.map((tag) => tag.replace(/^"|"$/g, '').trim())
    .filter(Boolean)
    .slice(0, 10) || [];

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto px-6 py-6 space-y-6">
        <Skeleton className="h-56 w-full rounded-xl" />
        <div className="space-y-3">
          <Skeleton className="h-8 w-1/3" />
          <Skeleton className="h-4 w-1/4" />
        </div>
      </div>
    );
  }

  if (error || !track) {
    return (
      <div className="max-w-5xl mx-auto px-6 py-12">
        <ErrorState message={error || 'Track not found'} onRetry={() => navigate(-1)} />
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-6 py-6 pb-32 space-y-8 select-none">
      <button
        onClick={() => navigate(-1)}
        className="flex items-center gap-1.5 text-xs text-sc-text-secondary hover:text-white transition-colors"
      >
        <ArrowLeft size={14} />
        <span>{t('backToTracks')}</span>
      </button>

      <div className="relative rounded-sc-card overflow-hidden bg-sc-surface border border-sc-border-strong p-6 sc-depth-hero">
        <div className="flex flex-col md:flex-row gap-6 items-start">
          <div className="relative w-44 h-44 rounded-sc overflow-hidden shrink-0 bg-sc-surface-2 sc-depth-artwork border border-sc-border-strong">
            <img
              src={track.artwork || '/favicon.png'}
              alt={track.title}
              className="w-full h-full object-cover"
            />
          </div>

          <div className="flex-1 min-w-0 flex flex-col justify-between min-h-[11rem] py-1 w-full gap-4">
            <div>
              <div className="flex items-center gap-3 mb-2">
                <button
                  onClick={() => onPlayTrack(track)}
                  className="w-12 h-12 rounded-full bg-sc-accent hover:bg-sc-accent-hover flex items-center justify-center text-sc-text-on-accent shadow-lg shadow-sc-accent/25 transition-transform active:scale-95 shrink-0"
                >
                  {isCurrentPlaying && isPlaying ? (
                    <Pause size={22} className="fill-white" />
                  ) : (
                    <Play size={22} className="fill-white ml-0.5" />
                  )}
                </button>
                <div className="min-w-0">
                  <h1 className="text-2xl font-bold text-white tracking-tight leading-tight break-words">
                    {track.title}
                  </h1>
                  <p
                    onClick={() => navigate(`/artist/${encodeURIComponent(track.artistId ? String(track.artistId) : track.artist)}`)}
                    className="text-sm text-sc-text-secondary font-medium hover:text-white cursor-pointer hover:underline mt-0.5"
                  >
                    {track.artist}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-[11px] text-sc-text-tertiary mt-2">
                {(track.created_at || track.display_date) && (
                  <span className="flex items-center gap-1">
                    <Calendar size={12} />
                    {formatRelativeTime(track.created_at || track.display_date)}
                  </span>
                )}
                {track.genre && (
                  <span
                    onClick={() => navigate(`/search?q=${encodeURIComponent(track.genre!)}`)}
                    className="px-2 py-0.5 rounded-full bg-sc-surface-2 border border-sc-border text-sc-text-secondary hover:text-white cursor-pointer"
                  >
                    #{track.genre}
                  </span>
                )}
                <span className="font-mono">{formatTime(effectiveDuration)}</span>
                {track.plays && <span className="font-mono">▶ {track.plays}</span>}
              </div>
            </div>

            <div className="w-full">
              <Waveform
                waveformUrl={track.waveform_url}
                progress={isCurrentPlaying ? progress : 0}
                height={54}
                trackId={track.id}
                interactive={true}
                isPlaying={isCurrentPlaying && isPlaying}
                duration={effectiveDuration}
                comments={comments}
                onSeek={handleSeekTrack}
              />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 mt-6 pt-4 border-t border-sc-border">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              icon={<Heart size={15} className={track.liked ? 'fill-sc-accent text-sc-accent' : ''} />}
              onClick={() => onLikeTrack(track)}
            >
              {track.liked ? t('trackLiked') : t('like')} {track.likesCount ? `(${track.likesCount})` : ''}
            </Button>

            <Button
              size="sm"
              variant="secondary"
              icon={<Repeat2 size={15} className={reposted ? 'text-sc-accent' : ''} />}
              onClick={async () => {
                const next = await soundcloudApi.toggleRepost(track).catch(() => undefined);
                if (next === undefined) return;
                setReposted(next);
                showNotice(next ? 'Репост добавлен' : 'Репост удалён');
              }}
            >
              {reposted ? 'Репостнут' : 'Репост'} {track.repostsCount ? `(${track.repostsCount})` : ''}
            </Button>

            <Button
              size="sm"
              variant="secondary"
              icon={<ListMusic size={15} />}
              onClick={() => setPlaylistModalOpen(true)}
            >
              В плейлист
            </Button>

            <Button
              size="sm"
              variant="secondary"
              icon={<ListPlus size={15} />}
              onClick={() => {
                queueService.enqueueNext(track);
                showNotice('Добавлено следующим в очередь');
              }}
            >
              В очередь
            </Button>

            <Button
              size="sm"
              variant="secondary"
              icon={<Download size={15} />}
              onClick={() => onDownloadTrack(track)}
            >
              {t('download')}
            </Button>

            <Button
              size="sm"
              variant="ghost"
              icon={<Share2 size={15} />}
              onClick={() => {
                navigator.clipboard?.writeText(track.permalink_url || window.location.href);
                showNotice('Ссылка скопирована');
              }}
            >
              {t('shareTrack')}
            </Button>
          </div>

          {actionNotice && (
            <span className="text-xs font-semibold text-emerald-400">{actionNotice}</span>
          )}
        </div>
      </div>

      {(track.description || parsedTags.length > 0) && (
        <div className="rounded-sc-card border border-sc-border bg-sc-surface p-5 space-y-3">
          {track.description && (
            <p className="text-xs text-sc-text-secondary whitespace-pre-line leading-relaxed">
              {track.description}
            </p>
          )}
          {parsedTags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <Tag size={12} className="text-sc-accent mr-1" />
              {parsedTags.map((tag) => (
                <button
                  key={tag}
                  onClick={() => navigate(`/search?q=${encodeURIComponent(tag)}`)}
                  className="px-2.5 py-0.5 rounded-full text-[11px] bg-sc-surface-2 border border-sc-border text-sc-text-secondary hover:text-white hover:border-sc-accent transition-colors"
                >
                  #{tag}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
        <div className="md:col-span-2 space-y-4">
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <MessageSquare size={17} className="text-sc-accent" />
            <span>{t('commentsTitle')} ({comments.length})</span>
          </h2>

          <form onSubmit={handlePostComment} className="flex gap-2">
            <input
              type="text"
              value={commentInput}
              onChange={(e) => setCommentInput(e.target.value)}
              placeholder={
                isCurrentPlaying
                  ? `${t('writeComment')} (на ${formatTime(currentTime)})`
                  : t('writeComment')
              }
              className="flex-1 rounded-sc border border-sc-border bg-sc-surface px-3 py-2 text-xs text-white placeholder:text-sc-text-secondary focus:border-sc-accent focus:outline-none"
            />
            <Button size="sm" variant="primary" type="submit">
              {t('sendComment')}
            </Button>
          </form>

          <div className="space-y-2">
            {comments.map((c) => (
              <div key={c.id} className="flex items-start gap-3 p-3 rounded-sc bg-sc-surface border border-sc-border">
                <img
                  src={c.user.avatar_url || '/favicon.png'}
                  alt={c.user.username}
                  className="w-8 h-8 rounded-full object-cover shrink-0 ring-1 ring-sc-border"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-white">{c.user.username}</span>
                    {typeof c.timestamp === 'number' && c.timestamp > 0 && effectiveDuration > 0 && (
                      <button
                        type="button"
                        onClick={() => handleSeekTrack((c.timestamp / 1000) / effectiveDuration)}
                        className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-sc-accent/15 text-sc-accent hover:bg-sc-accent/25 transition-colors"
                      >
                        на {formatTime(c.timestamp / 1000)}
                      </button>
                    )}
                  </div>
                  <p className="text-xs text-sc-text-secondary mt-1 break-words">{c.body}</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div>
          <h2 className="text-sm font-bold text-white mb-3">{t('relatedTracks')}</h2>
          <div className="space-y-1">
            {relatedTracks.map((relTrack) => (
              <TrackRow
                key={relTrack.id}
                track={relTrack}
                isActive={currentTrack?.id === relTrack.id}
                isPlaying={isPlaying && currentTrack?.id === relTrack.id}
                onPlay={() => onPlayTrack(relTrack, relatedTracks)}
                onLike={() => onLikeTrack(relTrack)}
                onDownload={() => onDownloadTrack(relTrack)}
                onArtistClick={(artist) => navigate(`/artist/${encodeURIComponent(artist)}`)}
              />
            ))}
          </div>
        </div>
      </div>

      <AddToPlaylistModal
        track={track}
        isOpen={playlistModalOpen}
        onClose={() => setPlaylistModalOpen(false)}
        onAdded={(plTitle) => showNotice(`Добавлено в «${plTitle}»`)}
      />
    </div>
  );
};
