import { useEffect, useRef, useState } from 'react';
import type { DiscordPresenceTrack, Track } from '@/types';

const STORAGE_KEY = 'sc_discord_presence_enabled';

export function useDiscordPresence(
  track: Track | null,
  playing: boolean,
  position: number,
  duration: number,
  speed: number,
) {
  const [enabled, setEnabled] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) !== 'false';
    } catch {
      return true;
    }
  });
  const lastPresence = useRef<{ track: Track; start?: number; end?: number } | null>(null);

  useEffect(() => () => {
    if (lastPresence.current) {
      window.electronAPI?.setDiscordPresence?.(null);
      lastPresence.current = null;
    }
  }, []);

  useEffect(() => {
    const send = window.electronAPI?.setDiscordPresence;
    if (!send) return;
    const previous = lastPresence.current;
    if (!enabled || !track || !playing) {
      if (previous) send(null);
      lastPresence.current = null;
      return;
    }

    const now = Date.now();
    const timed = duration > 0 && position < duration;
    const start = timed ? Math.round(now - position / speed * 1000) : undefined;
    const end = start === undefined ? undefined : Math.round(start + duration / speed * 1000);
    if (
      previous?.track.id === track.id && previous.track.title === track.title &&
      previous.track.artist === track.artist && previous.track.artwork === track.artwork &&
      previous.track.permalink_url === track.permalink_url &&
      Math.abs((previous.start ?? 0) - (start ?? 0)) < 1500 &&
      Math.abs((previous.end ?? 0) - (end ?? 0)) < 1500
    ) return;

    const presence: DiscordPresenceTrack = {
      title: track.title,
      artist: track.artist,
      artwork: track.artwork,
      permalink: track.permalink_url,
      start,
      end,
    };
    send(presence);
    lastPresence.current = { track, start, end };
  }, [enabled, track, playing, position, duration, speed]);

  function saveEnabled(nextEnabled: boolean) {
    setEnabled(nextEnabled);
    try {
      localStorage.setItem(STORAGE_KEY, String(nextEnabled));
    } catch {}
  }

  return [enabled, saveEnabled] as const;
}
