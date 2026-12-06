import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Track, Playlist, MixedSection, MixedSectionItem } from '@/types';
import { soundcloudApi } from '@/services/api';
import { authService } from '@/services/auth';
import { formatRelativeTime } from '@/services/utils';
import { useI18n } from '@/services/i18n';
import {
  Play,
  Pause,
  Heart,
  Download,
  Flame,
  Trophy,
  Loader2,
  ArrowRight,
  RefreshCw,
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Radio,
  Sparkles,
  ListMusic,
  Disc3,
} from 'lucide-react';
import TrackList from './TrackList';
import { PlayingBars } from './ui/PlayingBars';

interface HomeViewProps {
  currentTrackId: number | null;
  isPlaying: boolean;
  downloadingIds: Set<number>;
  onTrackPlay: (track: Track, list?: Track[]) => void;
  onLikeToggle: (id: number) => void;
  onDownload: (id: number) => void;
  onSelectPlaylist: (playlist: Playlist) => void;
  onOpenComments?: (track: Track) => void;
  onNavigateTab: (tab: string) => void;
}

const GENRES = ['All', 'Phonk', 'Electronic', 'Hip-Hop', 'Trap', 'Synthwave', 'Rock', 'Lo-Fi', 'Pop'];

function formatMetric(val: number | string | undefined): string {
  if (!val) return '';
  if (typeof val === 'string') {
    if (/[kmb]/i.test(val)) return val;
    const num = parseInt(val, 10);
    if (isNaN(num)) return val;
    val = num;
  }
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return val.toString();
}

function CarouselRow({
  title,
  description,
  onViewAll,
  children,
}: {
  title: string;
  description?: string;
  onViewAll?: () => void;
  children: React.ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(true);

  const updateScrollState = useCallback(() => {
    if (!containerRef.current) return;
    const { scrollLeft, scrollWidth, clientWidth } = containerRef.current;
    setCanScrollLeft(scrollLeft > 10);
    setCanScrollRight(scrollLeft + clientWidth < scrollWidth - 10);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    updateScrollState();
    el.addEventListener('scroll', updateScrollState, { passive: true });
    window.addEventListener('resize', updateScrollState);
    return () => {
      el.removeEventListener('scroll', updateScrollState);
      window.removeEventListener('resize', updateScrollState);
    };
  }, [updateScrollState]);

  const handleScroll = (dir: 'left' | 'right') => {
    if (!containerRef.current) return;
    const step = 480;
    containerRef.current.scrollBy({
      left: dir === 'left' ? -step : step,
      behavior: 'smooth',
    });
  };

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="text-lg md:text-xl font-bold text-white tracking-tight">{title}</h2>
          {description && (
            <p className="text-xs text-sc-text-secondary mt-0.5 line-clamp-1">{description}</p>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {onViewAll && (
            <button
              onClick={onViewAll}
              className="text-xs text-sc-text-secondary hover:text-sc-accent font-semibold flex items-center gap-1 mr-2 transition-colors"
            >
              <span>Показать всё</span>
              <ArrowRight size={13} />
            </button>
          )}
          <button
            onClick={() => handleScroll('left')}
            disabled={!canScrollLeft}
            className={`p-1.5 rounded-full border border-sc-border bg-sc-surface transition-all ${
              canScrollLeft
                ? 'text-white hover:border-sc-accent hover:bg-sc-hover cursor-pointer'
                : 'text-sc-text-secondary/30 border-sc-border-subtle cursor-not-allowed opacity-40'
            }`}
            title="Назад"
          >
            <ChevronLeft size={16} />
          </button>
          <button
            onClick={() => handleScroll('right')}
            disabled={!canScrollRight}
            className={`p-1.5 rounded-full border border-sc-border bg-sc-surface transition-all ${
              canScrollRight
                ? 'text-white hover:border-sc-accent hover:bg-sc-hover cursor-pointer'
                : 'text-sc-text-secondary/30 border-sc-border-subtle cursor-not-allowed opacity-40'
            }`}
            title="Вперед"
          >
            <ChevronRight size={16} />
          </button>
        </div>
      </div>

      <div
        ref={containerRef}
        className="flex items-stretch gap-4 overflow-x-auto no-scrollbar scroll-smooth pt-3 pb-10 -mb-7 px-6 -mx-6"
      >
        {children}
      </div>
    </section>
  );
}

export default function HomeView({
  currentTrackId,
  isPlaying,
  downloadingIds,
  onTrackPlay,
  onLikeToggle,
  onDownload,
  onSelectPlaylist,
  onOpenComments,
  onNavigateTab,
}: HomeViewProps) {
  const navigate = useNavigate();
  const { t } = useI18n();

  const [mixedSections, setMixedSections] = useState<MixedSection[]>(() => {
    try {
      const saved = localStorage.getItem('sc_cache_mixed_sections');
      if (saved) return JSON.parse(saved);
    } catch {}
    return [];
  });
  const [charts, setCharts] = useState<Track[]>(() => {
    try {
      const saved = localStorage.getItem('sc_cache_top_charts');
      if (saved) return JSON.parse(saved);
    } catch {}
    return [];
  });
  const [genreTracks, setGenreTracks] = useState<Track[]>(() => {
    try {
      const saved = localStorage.getItem('sc_cache_genre_tracks');
      if (saved) return JSON.parse(saved);
    } catch {}
    return [];
  });
  const [activeGenre, setActiveGenre] = useState('All');
  const activeGenreRef = useRef('All');
  const [loading, setLoading] = useState(() => mixedSections.length === 0);
  const [genreLoading, setGenreLoading] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date>(new Date());
  const [resolvingId, setResolvingId] = useState<string | number | null>(null);

  const isMountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const hasMixedRef = useRef(mixedSections.length > 0);
  hasMixedRef.current = mixedSections.length > 0;

  const loadAllData = useCallback(async (initial = false, forceRefresh = false) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    if (initial && !hasMixedRef.current) setLoading(true);

    try {

      const sectionsPromise = soundcloudApi.getMixedSections(forceRefresh).then((sections) => {
        if (!isMountedRef.current || !sections || sections.length === 0) return;
        setMixedSections(sections);
        setLoading(false);
        try {
          localStorage.setItem('sc_cache_mixed_sections', JSON.stringify(sections));
        } catch {}

        const trendingSec = sections.find((s) => /trending|chart|genre|more of what/i.test(s.title));
        if (trendingSec) {
          const found = trendingSec.items.map((i) => i.track).filter((t): t is Track => !!t);
          if (found.length > 0) {
            setCharts((prev) => (prev.length === 0 ? found : prev));
            if (activeGenreRef.current === 'All') {
              setGenreTracks((prev) => (prev.length === 0 ? found : prev));
            }
          }
        }
      });

      const chartsPromise = soundcloudApi.getTopCharts(forceRefresh).then((topChartList) => {
        if (!isMountedRef.current || !topChartList || topChartList.length === 0) return;
        setCharts(topChartList);
        try {
          localStorage.setItem('sc_cache_top_charts', JSON.stringify(topChartList));
        } catch {}
        if (activeGenreRef.current === 'All') {
          setGenreTracks(topChartList);
          try {
            localStorage.setItem('sc_cache_genre_tracks', JSON.stringify(topChartList));
          } catch {}
        }
      });

      const genrePromise =
        activeGenreRef.current !== 'All'
          ? soundcloudApi.getGenreTracks(activeGenreRef.current, forceRefresh).then((gList) => {
              if (!isMountedRef.current || !gList || gList.length === 0) return;
              setGenreTracks(gList);
              try {
                localStorage.setItem('sc_cache_genre_tracks', JSON.stringify(gList));
              } catch {}
            })
          : Promise.resolve();

      await Promise.allSettled([sectionsPromise, chartsPromise, genrePromise]);
      if (isMountedRef.current) {
        setLastUpdated(new Date());
      }
    } catch {
    } finally {
      if (isMountedRef.current) setLoading(false);
      inFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    void loadAllData(true);

    const unsubLikes = soundcloudApi.subscribeLikes((trackId, isLiked) => {
      setCharts((prev) =>
        prev.map((t) => (t.id === trackId ? { ...t, liked: isLiked } : t))
      );
      setGenreTracks((prev) =>
        prev.map((t) => (t.id === trackId ? { ...t, liked: isLiked } : t))
      );
      setMixedSections((prev) =>
        prev.map((sec) => ({
          ...sec,
          items: sec.items.map((item) => {
            if (item.track && item.track.id === trackId) {
              return { ...item, track: { ...item.track, liked: isLiked } };
            }
            return item;
          }),
        }))
      );
    });

    let lastToken = authService.getOAuthToken();
    const unsubAuth = authService.subscribe((next) => {
      if (next.oauthToken !== lastToken) {
        lastToken = next.oauthToken;
        void loadAllData(false, true);
      }
    });

    const unsubResume = window.electronAPI?.onAppResumed?.(() => {
      void loadAllData(false, true);
    });

    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadAllData(false, false);
      }
    }, 60000);

    return () => {
      isMountedRef.current = false;
      unsubLikes();
      unsubAuth();
      unsubResume?.();
      clearInterval(interval);
    };
  }, [loadAllData]);

  const handleGenreChange = async (genre: string) => {
    activeGenreRef.current = genre;
    setActiveGenre(genre);
    setGenreLoading(true);
    try {
      const tracks = await soundcloudApi.getGenreTracks(genre);
      if (isMountedRef.current && activeGenreRef.current === genre) {
        setGenreTracks(tracks);
      }
    } finally {
      if (isMountedRef.current) setGenreLoading(false);
    }
  };

  const handlePlayMixedItem = async (item: MixedSectionItem, sectionItems: MixedSectionItem[]) => {
    if (item.track) {
      const sectionTracks = sectionItems
        .map((i) => i.track)
        .filter((t): t is Track => !!t);
      onTrackPlay(item.track, sectionTracks.length > 0 ? sectionTracks : [item.track]);

      setMixedSections((prev) =>
        prev.map((sec) => {
          if (!/recently\s*played/i.test(sec.title)) return sec;
          const cleanItems = [item, ...sec.items.filter((i) => i.id !== item.id)];
          return { ...sec, items: cleanItems };
        })
      );
      return;
    }

    setResolvingId(item.id);
    try {
      const tracks = await soundcloudApi.resolveMixedItemTracks(item);
      if (tracks.length > 0) {
        const playlist: Playlist = {
          id: item.id,
          title: item.title,
          artist: item.authorName || 'SoundCloud',
          artwork: item.artwork || '',
          updatedDaysAgo: 0,
          tracks,
        };
        onSelectPlaylist(playlist);
      }
    } finally {
      setResolvingId(null);
    }
  };

  const heroTrack =
    mixedSections.flatMap((s) => s.items).find((i) => i.track)?.track ||
    charts[0] ||
    genreTracks[0];

  return (
    <div className="p-6 md:p-8 max-w-7xl mx-auto pb-32 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-sc-border pb-4">
        <div>
          <h1 className="text-xl md:text-2xl font-bold tracking-tight text-white">
            {t('discoverNew')}
          </h1>
          <p className="text-xs text-sc-text-secondary mt-0.5">
            {t('top50Subtitle')}
          </p>
        </div>

        <button
          onClick={() => loadAllData(false, true)}
          disabled={loading}
          className="flex items-center gap-1.5 self-start sm:self-auto rounded-sc border border-sc-border bg-sc-surface px-3 py-1.5 text-xs font-semibold text-sc-text-secondary hover:text-white hover:border-sc-border-strong transition-colors cursor-pointer"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin text-sc-accent' : ''} />
          <span>{t('refreshStream')}</span>
        </button>
      </div>

      {heroTrack && (
        <div className="relative rounded-sc-card overflow-hidden border border-sc-border-strong bg-sc-surface p-6 md:p-7 sc-depth-hero">
          <div
            className="absolute inset-0 opacity-20 bg-cover bg-center filter blur-3xl pointer-events-none"
            style={{ backgroundImage: `url(${heroTrack.artwork})` }}
          />
          <div className="absolute inset-0 bg-gradient-to-r from-sc-bg/90 via-sc-surface/80 to-sc-bg/70 pointer-events-none" />

          <div className="relative z-10 flex flex-col md:flex-row items-center md:items-end justify-between gap-6">
            <div className="flex flex-col md:flex-row items-center gap-6 text-center md:text-left">
              <div className="relative group shrink-0">
                <img
                  src={heroTrack.artwork}
                  alt={heroTrack.title}
                  className="w-36 h-36 md:w-40 md:h-40 rounded-sc object-cover border border-sc-border-strong sc-depth-artwork"
                />
                <button
                  onClick={() => onTrackPlay(heroTrack, charts.length > 0 ? charts : [heroTrack])}
                  className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center rounded-sc cursor-pointer"
                >
                  <div className="h-12 w-12 rounded-full bg-sc-accent text-sc-text-on-accent flex items-center justify-center shadow-2xl">
                    {currentTrackId === heroTrack.id && isPlaying ? (
                      <Pause size={22} fill="currentColor" />
                    ) : (
                      <Play size={22} fill="currentColor" className="ml-1" />
                    )}
                  </div>
                </button>
              </div>

              <div className="max-w-xl">
                <span className="inline-block text-[11px] font-bold text-sc-accent uppercase tracking-wider mb-1">
                  {t('trending')}
                </span>
                <h2
                  onClick={() => navigate(`/tracks/${heroTrack.id}`)}
                  className="text-2xl md:text-3xl font-extrabold text-white leading-tight truncate hover:underline cursor-pointer"
                >
                  {heroTrack.title}
                </h2>
                <p className="text-sm text-sc-text-secondary mt-1 font-medium flex flex-wrap items-center justify-center md:justify-start gap-1.5">
                  <span
                    className="text-white hover:underline cursor-pointer"
                    onClick={() => navigate(`/artist/${encodeURIComponent(heroTrack.artistId ? String(heroTrack.artistId) : heroTrack.artist)}`)}
                  >
                    {heroTrack.artist}
                  </span>
                  {heroTrack.plays && (
                    <>
                      <span>&bull;</span>
                      <span className="text-sc-accent font-semibold">{formatMetric(heroTrack.plays)} прослушиваний</span>
                    </>
                  )}
                  {(heroTrack.created_at || heroTrack.display_date) && (
                    <>
                      <span>&bull;</span>
                      <span className="text-sc-text-secondary/70">
                        {formatRelativeTime(heroTrack.created_at || heroTrack.display_date)}
                      </span>
                    </>
                  )}
                </p>

                <div className="flex items-center justify-center md:justify-start gap-3 mt-5">
                  <button
                    onClick={() => onTrackPlay(heroTrack, charts.length > 0 ? charts : [heroTrack])}
                    className="flex items-center gap-2 rounded-sc bg-sc-accent px-5 py-2 text-xs font-bold text-sc-text-on-accent hover:bg-sc-accent-hover transition-colors shadow-lg shadow-sc-accent/25 cursor-pointer"
                  >
                    {currentTrackId === heroTrack.id && isPlaying ? (
                      <>
                        <Pause size={15} fill="currentColor" />
                        {t('pause')}
                      </>
                    ) : (
                      <>
                        <Play size={15} fill="currentColor" />
                        {t('play')}
                      </>
                    )}
                  </button>

                  <button
                    onClick={() => onLikeToggle(heroTrack.id)}
                    className={`flex items-center gap-1.5 rounded-sc border border-sc-border bg-sc-surface px-4 py-2 text-xs font-semibold transition-colors hover:border-sc-accent cursor-pointer ${
                      heroTrack.liked ? 'text-sc-accent' : 'text-white'
                    }`}
                  >
                    <Heart size={14} fill={heroTrack.liked ? 'var(--sc-accent)' : 'none'} />
                    {heroTrack.liked ? t('trackLiked') : t('like')}
                  </button>

                  <button
                    onClick={() => onDownload(heroTrack.id)}
                    className="flex items-center gap-1.5 rounded-sc border border-sc-border bg-sc-surface px-4 py-2 text-xs font-semibold text-white hover:bg-sc-hover transition-colors cursor-pointer"
                  >
                    <Download size={14} />
                    {t('download')}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {mixedSections.length > 0 ? (
        mixedSections.map((section) => (
          <CarouselRow
            key={section.id}
            title={section.title}
            description={section.description}
          >
            {section.items.map((item) => {
              const isTrack = item.kind === 'track' || !!item.track;
              const isCurrent = isTrack && item.track?.id === currentTrackId;
              const showPlay = isCurrent && isPlaying;
              const isResolving = resolvingId === item.id;

              return (
                <div
                  key={item.id}
                  className="group w-44 min-w-[176px] flex flex-col justify-between rounded-sc-card border border-sc-border bg-sc-surface p-2.5 sc-depth-card hover:border-sc-accent hover:bg-sc-hover hover:-translate-y-0.5"
                >
                  <div className="relative aspect-square rounded-[10px] overflow-hidden mb-2 border border-sc-border bg-sc-bg sc-depth-artwork">
                    {item.artwork ? (
                      <img
                        src={item.artwork}
                        alt={item.title}
                        className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                        loading="lazy"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-sc-text-secondary">
                        <Disc3 size={32} className="opacity-40 animate-pulse" />
                      </div>
                    )}

                    {!isTrack && (
                      <div className="pointer-events-none select-none absolute top-1.5 left-1.5 rounded bg-black/80 px-1.5 py-0.5 text-[9px] font-bold text-white uppercase tracking-wider backdrop-blur-sm border border-white/10">
                        {item.trackCount ? `${item.trackCount} tracks` : 'Station'}
                      </div>
                    )}

                    <button
                      onClick={() => handlePlayMixedItem(item, section.items)}
                      disabled={isResolving}
                      className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center cursor-pointer"
                    >
                      <div className="h-10 w-10 rounded-full bg-sc-accent text-sc-text-on-accent flex items-center justify-center shadow-xl">
                        {isResolving ? (
                          <Loader2 size={18} className="animate-spin" />
                        ) : showPlay ? (
                          <Pause size={16} fill="currentColor" />
                        ) : (
                          <Play size={16} fill="currentColor" className="ml-0.5" />
                        )}
                      </div>
                    </button>
                  </div>

                  <div className="space-y-0.5 min-w-0">
                    <h4
                      onClick={() => {
                        if (item.track) {
                          navigate(`/tracks/${item.track.id}`);
                        } else {
                          void handlePlayMixedItem(item, section.items);
                        }
                      }}
                      className={`text-xs font-bold truncate leading-snug cursor-pointer hover:underline ${
                        isCurrent ? 'text-sc-accent' : 'text-white group-hover:text-sc-accent'
                      }`}
                      title={item.title}
                    >
                      {item.title}
                    </h4>

                    {item.authorName && (
                      <p
                        className="text-[11px] text-sc-text-secondary truncate hover:text-white cursor-pointer"
                        onClick={(e) => {
                          e.stopPropagation();
                          const target = item.track?.artistId
                            ? String(item.track.artistId)
                            : item.authorPermalink || item.authorName || '';
                          if (target) navigate(`/artist/${encodeURIComponent(target)}`);
                        }}
                      >
                        {item.authorName}
                      </p>
                    )}

                    <div className="flex items-center justify-between text-[10px] text-sc-text-secondary/80 pt-0.5">
                      {item.playsCount ? (
                        <span className="text-sc-accent font-medium">{formatMetric(item.playsCount)} plays</span>
                      ) : item.likesCount ? (
                        <span>{formatMetric(item.likesCount)} likes</span>
                      ) : (
                        <span className="text-[10px] text-sc-text-secondary/50 font-medium">
                          {item.trackCount ? `${item.trackCount} tracks` : isTrack ? 'Track' : 'Mix'}
                        </span>
                      )}

                      {isTrack && item.track && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onLikeToggle(item.track!.id);
                          }}
                          className={`p-1 hover:text-sc-accent transition-colors ${
                            item.track.liked ? 'text-sc-accent' : 'text-sc-text-secondary/50'
                          }`}
                        >
                          <Heart size={13} fill={item.track.liked ? 'var(--sc-accent)' : 'none'} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </CarouselRow>
        ))
      ) : loading ? (
        <div className="flex items-center justify-center py-24 text-sc-text-secondary">
          <Loader2 size={28} className="animate-spin text-sc-accent mr-3" />
          <span>Загрузка персонализированного потока SoundCloud...</span>
        </div>
      ) : null}

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-sc-accent">
            <Trophy size={18} />
            <h2 className="text-lg md:text-xl font-bold text-white tracking-tight">{t('top50')}</h2>
          </div>
          <button
            onClick={() => {
              if (charts.length > 0) {
                onTrackPlay(charts[0], charts);
              } else {
                onNavigateTab('Stream');
              }
            }}
            className="text-xs text-sc-accent hover:underline font-semibold flex items-center gap-1 cursor-pointer"
          >
            {t('listenEntireChart')}
            <ArrowRight size={13} />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {charts.slice(0, 12).map((track, idx) => {
            const isCurrent = currentTrackId === track.id;
            const showPlay = isCurrent && isPlaying;
            return (
              <div
                key={track.id}
                className={`flex items-center gap-3 rounded-sc border border-sc-border bg-sc-surface p-2.5 sc-depth-card hover:border-sc-border-strong hover:bg-sc-hover ${
                  isCurrent ? 'border-sc-accent bg-sc-surface-2' : ''
                }`}
              >
                <span
                  className={`w-5 flex items-center justify-center text-xs font-black ${
                    idx < 3 ? 'text-sc-accent' : 'text-sc-text-secondary'
                  }`}
                >
                  {showPlay ? <PlayingBars /> : idx + 1}
                </span>

                <div className="relative group/cover shrink-0">
                  <img
                    src={track.artwork}
                    alt={track.title}
                    className="w-12 h-12 rounded-sc object-cover border border-sc-border"
                    loading="lazy"
                  />
                  <button
                    onClick={() => onTrackPlay(track, charts)}
                    className="absolute inset-0 bg-black/60 opacity-0 group-hover/cover:opacity-100 transition-opacity flex items-center justify-center rounded-sc cursor-pointer"
                  >
                    {showPlay ? (
                      <Pause size={16} fill="white" className="text-white" />
                    ) : (
                      <Play size={16} fill="white" className="ml-0.5 text-white" />
                    )}
                  </button>
                </div>

                <div className="flex-1 min-w-0">
                  <h4
                    onClick={() => navigate(`/tracks/${track.id}`)}
                    className={`text-xs font-bold truncate cursor-pointer hover:underline ${
                      isCurrent ? 'text-sc-accent' : 'text-white'
                    }`}
                  >
                    {track.title}
                  </h4>
                  <p
                    onClick={() => navigate(`/artist/${encodeURIComponent(track.artistId ? String(track.artistId) : track.artist)}`)}
                    className="text-[11px] text-sc-text-secondary truncate mt-0.5 hover:text-white cursor-pointer hover:underline"
                  >
                    {track.artist}
                  </p>
                  <span className="text-[10px] text-sc-accent font-semibold">
                    {formatMetric(track.plays)} plays
                  </span>
                </div>

                <button
                  onClick={() => onLikeToggle(track.id)}
                  className={`p-1.5 transition-colors hover:text-sc-accent cursor-pointer ${
                    track.liked ? 'text-sc-accent' : 'text-sc-text-secondary'
                  }`}
                >
                  <Heart size={15} fill={track.liked ? 'var(--sc-accent)' : 'none'} />
                </button>
              </div>
            );
          })}
        </div>
      </section>

      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg md:text-xl font-bold text-white tracking-tight">
              {t('genresAndCategories')}
            </h2>
            <p className="text-xs text-sc-text-secondary mt-0.5">{t('genresSubtitle')}</p>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {GENRES.map((g) => (
              <button
                key={g}
                onClick={() => handleGenreChange(g)}
                className={`px-3 py-1 rounded-full text-xs font-semibold transition-all shrink-0 cursor-pointer ${
                  activeGenre === g
                    ? 'bg-sc-accent text-sc-text-on-accent shadow-md'
                    : 'bg-sc-surface border border-sc-border text-sc-text-secondary hover:text-white hover:bg-sc-hover'
                }`}
              >
                {g}
              </button>
            ))}
          </div>
        </div>

        {genreLoading ? (
          <div className="flex items-center justify-center py-16 text-sc-text-secondary">
            <Loader2 size={24} className="animate-spin text-sc-accent mr-2" />
            <span>
              {t('loadingGenreTracks')} ({activeGenre})...
            </span>
          </div>
        ) : (
          <TrackList
            tracks={genreTracks}
            currentTrackId={currentTrackId}
            isPlaying={isPlaying}
            onTrackPlay={onTrackPlay}
            onLikeToggle={onLikeToggle}
            downloadingIds={downloadingIds}
            onDownload={onDownload}
            onOpenComments={onOpenComments}
            loading={genreLoading || (genreTracks.length === 0 && loading)}
            onRetry={() => handleGenreChange(activeGenre)}
          />
        )}
      </section>
    </div>
  );
}
