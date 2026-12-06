import React, { useState } from 'react';
import { X, Plus, ListMusic, Check } from 'lucide-react';
import { Track, Playlist } from '@/types';
import { soundcloudApi } from '@/services/api';
import { Button } from '@/components/ui/Button';

interface AddToPlaylistModalProps {
  track: Track | null;
  isOpen: boolean;
  onClose: () => void;
  onAdded?: (playlistTitle: string) => void;
}

export const AddToPlaylistModal: React.FC<AddToPlaylistModalProps> = ({
  track,
  isOpen,
  onClose,
  onAdded,
}) => {
  const [playlists, setPlaylists] = useState<Playlist[]>(() => soundcloudApi.getCustomPlaylists());
  const [newTitle, setNewTitle] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  if (!isOpen || !track) return null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || saving) return;
    setSaving(true);
    setError('');
    try {
      const created = await soundcloudApi.createCustomPlaylist(newTitle, track);
      setPlaylists(soundcloudApi.getCustomPlaylists());
      setNewTitle('');
      onAdded?.(created.title);
      onClose();
    } catch {
      setError('Не удалось создать плейлист');
    } finally {
      setSaving(false);
    }
  };

  const handleAdd = async (pl: Playlist) => {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      if (!await soundcloudApi.addTrackToCustomPlaylist(pl.id, track)) throw new Error('Playlist unavailable');
      setPlaylists(soundcloudApi.getCustomPlaylists());
      onAdded?.(pl.title);
      onClose();
    } catch {
      setError('Не удалось добавить трек');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-4 select-none"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-sc-modal border border-sc-border-strong bg-sc-surface p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between gap-3 border-b border-sc-border pb-3">
          <div className="flex items-center gap-2 min-w-0">
            <ListMusic size={18} className="text-sc-accent shrink-0" />
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-white truncate">Добавить в плейлист</h3>
              <p className="text-[11px] text-sc-text-secondary truncate">{track.title}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-full text-sc-text-secondary hover:text-white hover:bg-sc-hover"
          >
            <X size={16} />
          </button>
        </div>

        {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
        <form onSubmit={handleCreate} className="flex gap-2">
          <input
            type="text"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="Название нового плейлиста..."
            className="flex-1 rounded-sc border border-sc-border bg-sc-bg px-3 py-1.5 text-xs text-white placeholder:text-sc-text-tertiary focus:border-sc-accent focus:outline-none"
          />
          <Button type="submit" disabled={saving} size="sm" variant="primary" icon={<Plus size={13} />}>
            Создать
          </Button>
        </form>

        <div className="max-h-64 overflow-y-auto space-y-1.5">
          {playlists.length === 0 ? (
            <p className="text-xs text-sc-text-tertiary text-center py-6">
              У вас пока нет своих плейлистов. Создайте первый выше!
            </p>
          ) : (
            playlists.map((pl) => {
              const alreadyIn = pl.tracks.some((t) => t.id === track.id);
              return (
                <button
                  key={pl.id}
                  disabled={saving}
                  onClick={() => handleAdd(pl)}
                  className="w-full flex items-center justify-between p-2.5 rounded-sc border border-sc-border bg-sc-surface-2/60 hover:bg-sc-hover hover:border-sc-accent/50 transition-colors text-left"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {pl.artwork ? (
                      <img src={pl.artwork} alt="" className="w-9 h-9 rounded object-cover shrink-0" />
                    ) : (
                      <div className="w-9 h-9 rounded bg-sc-bg flex items-center justify-center text-sc-text-tertiary shrink-0">
                        <ListMusic size={15} />
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white truncate">{pl.title}</div>
                      <div className="text-[10px] text-sc-text-secondary">{pl.tracks.length} треков</div>
                    </div>
                  </div>
                  {alreadyIn ? (
                    <span className="text-[11px] text-emerald-400 flex items-center gap-1 font-semibold">
                      <Check size={13} /> Добавлен
                    </span>
                  ) : (
                    <span className="text-[11px] text-sc-accent font-semibold">+ Добавить</span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
