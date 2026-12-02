import React, { useState, useRef, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  MoreHorizontal,
  ListPlus,
  ListEnd,
  Repeat2,
  ListMusic,
  ExternalLink,
  User,
  Link2,
  Download,
  Disc3,
} from 'lucide-react';
import { Track } from '@/types';
import { queueService } from '@/services/queue';
import { soundcloudApi } from '@/services/api';
import { AddToPlaylistModal } from './AddToPlaylistModal';

interface TrackActionMenuProps {
  track: Track;
  onDownload?: (track: Track) => void;
  onNotify?: (msg: string) => void;
}

export const TrackActionMenu: React.FC<TrackActionMenuProps> = ({
  track,
  onDownload,
  onNotify,
}) => {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [playlistModalOpen, setPlaylistModalOpen] = useState(false);
  const [reposted, setReposted] = useState(() => soundcloudApi.isTrackReposted(track.id));
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  const notify = (msg: string) => {
    onNotify?.(msg);
  };

  return (
    <div ref={menuRef} className="relative" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="h-7 w-7 flex items-center justify-center rounded-full text-sc-text-secondary hover:text-white hover:bg-sc-hover transition-colors"
        title="Действия с треком"
      >
        <MoreHorizontal size={15} />
      </button>

      {open && (
        <div className="absolute right-0 top-8 w-56 rounded-sc-card border border-sc-border-strong bg-sc-surface-3/95 backdrop-blur-2xl py-1.5 shadow-2xl z-50 text-xs">
          <button
            type="button"
            onClick={() => {
              queueService.enqueueNext(track);
              setOpen(false);
              notify(`Следующий в очереди: ${track.title}`);
            }}
            className="w-full px-3 py-2 text-left text-sc-text-primary hover:bg-sc-hover flex items-center gap-2.5 transition-colors"
          >
            <ListEnd size={14} className="text-sc-accent" />
            <span>Воспроизвести далее</span>
          </button>

          <button
            type="button"
            onClick={() => {
              queueService.enqueue(track);
              setOpen(false);
              notify(`Добавлено в очередь: ${track.title}`);
            }}
            className="w-full px-3 py-2 text-left text-sc-text-primary hover:bg-sc-hover flex items-center gap-2.5 transition-colors"
          >
            <ListPlus size={14} className="text-sc-accent" />
            <span>Добавить в очередь</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setOpen(false);
              setPlaylistModalOpen(true);
            }}
            className="w-full px-3 py-2 text-left text-sc-text-primary hover:bg-sc-hover flex items-center gap-2.5 transition-colors"
          >
            <ListMusic size={14} className="text-sc-accent" />
            <span>Добавить в плейлист</span>
          </button>

          <button
            type="button"
            onClick={async () => {
              const next = await soundcloudApi.toggleRepost(track).catch(() => undefined);
              if (next === undefined) return;
              setReposted(next);
              setOpen(false);
              notify(next ? `Репост: ${track.title}` : `Репост удалён: ${track.title}`);
            }}
            className={`w-full px-3 py-2 text-left hover:bg-sc-hover flex items-center gap-2.5 transition-colors ${
              reposted ? 'text-sc-accent font-semibold' : 'text-sc-text-primary'
            }`}
          >
            <Repeat2 size={14} />
            <span>{reposted ? 'Убрать репост' : 'Сделать репост'}</span>
          </button>

          <div className="my-1 border-t border-sc-border" />

          <button
            type="button"
            onClick={() => {
              setOpen(false);
              navigate(`/tracks/${track.id}`);
            }}
            className="w-full px-3 py-2 text-left text-sc-text-secondary hover:text-white hover:bg-sc-hover flex items-center gap-2.5 transition-colors"
          >
            <Disc3 size={14} />
            <span>Страница трека</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setOpen(false);
              navigate(`/artist/${encodeURIComponent(track.artistId ? String(track.artistId) : track.artist)}`);
            }}
            className="w-full px-3 py-2 text-left text-sc-text-secondary hover:text-white hover:bg-sc-hover flex items-center gap-2.5 transition-colors"
          >
            <User size={14} />
            <span>Перейти к артисту</span>
          </button>

          {onDownload && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onDownload(track);
              }}
              className="w-full px-3 py-2 text-left text-sc-text-secondary hover:text-white hover:bg-sc-hover flex items-center gap-2.5 transition-colors"
            >
              <Download size={14} />
              <span>Скачать MP3 / M4A</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              const url = track.permalink_url || `https://soundcloud.com/tracks/${track.id}`;
              navigator.clipboard?.writeText(url);
              setOpen(false);
              notify('Ссылка скопирована в буфер');
            }}
            className="w-full px-3 py-2 text-left text-sc-text-secondary hover:text-white hover:bg-sc-hover flex items-center gap-2.5 transition-colors"
          >
            <Link2 size={14} />
            <span>Копировать ссылку</span>
          </button>

          {track.permalink_url && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                window.open(track.permalink_url, '_blank');
              }}
              className="w-full px-3 py-2 text-left text-sc-text-secondary hover:text-white hover:bg-sc-hover flex items-center gap-2.5 transition-colors"
            >
              <ExternalLink size={14} />
              <span>Открыть на SoundCloud</span>
            </button>
          )}
        </div>
      )}

      <AddToPlaylistModal
        track={track}
        isOpen={playlistModalOpen}
        onClose={() => setPlaylistModalOpen(false)}
        onAdded={(plTitle) => notify(`Добавлено в «${plTitle}»`)}
      />
    </div>
  );
};
