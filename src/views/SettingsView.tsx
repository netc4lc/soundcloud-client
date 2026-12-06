import { soundcloudApi } from '@/services/api';
import React, { useState, useEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Palette,
  Network,
  Download,
  User,
  Check,
  Folder,
  RefreshCw,
  LogOut,
  Zap,
  CheckCircle2,
  Languages,
  MonitorPlay,
  Sliders,
  ImageIcon,
  Upload,
  Search,
  Film,
  Compass,
  Link2,
  ExternalLink,
  Loader2,
  Headphones,
  Sparkles,
  AudioLines,
  ArrowUpCircle,
  BarChart3,
  AudioWaveform,
  Waves,
  Orbit,
  EyeOff,
} from 'lucide-react';
import { themeService, ThemeDefinition, CustomBackground, VisualizerMode } from '@/services/theme';
import { authService } from '@/services/auth';
import { ALL_WALLPAPERS } from '@/data/wallpapers';
import { pinterestService, PinterestWallpaperItem, AESTHETIC_SEARCH_TAGS } from '@/services/pinterest';
import { Tabs } from '@/components/ui/Tabs';
import { Button } from '@/components/ui/Button';
import { NetworkSettingsPanel } from '@/components/NetworkSettingsPanel';
import { UpdateSettingsPanel } from '@/components/UpdateSettingsPanel';
import { LiveWallpaperCanvas } from '@/components/LiveWallpaperCanvas';
import { useI18n } from '@/services/i18n';

interface SettingsViewProps {
  onOpenLogin: () => void;
  discordPresenceEnabled: boolean;
  onDiscordPresenceChange: (enabled: boolean) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  onOpenLogin, discordPresenceEnabled, onDiscordPresenceChange,
}) => {
  const { lang, t, setLanguage } = useI18n();
  const [searchParams] = useSearchParams();
  const initialTab = searchParams.get('tab') || 'appearance';
  const [activeTab, setActiveTab] = useState(initialTab);
  const [currentTheme, setCurrentTheme] = useState<ThemeDefinition>(themeService.getTheme());
  const [themes] = useState<ThemeDefinition[]>(themeService.getAllThemes());
  const [visualizerMode, setVisualizerMode] = useState<VisualizerMode>(() => themeService.getVisualizerMode());
  const [bgConfig, setBgConfig] = useState<CustomBackground>(themeService.getBackground());
  const [customUrl, setCustomUrl] = useState(bgConfig.url || '');
  const [downloadFolder, setDownloadFolder] = useState('');
  const [folderError, setFolderError] = useState('');

  useEffect(() => {
    let active = true;
    window.electronAPI?.getDownloadFolder?.().then((folder) => {
      if (active) setDownloadFolder(folder);
    }).catch((error: Error) => {
      if (active) setFolderError(error.message);
    });
    return () => { active = false; };
  }, []);
  const [syncingSession, setSyncingSession] = useState(false);
  const [syncStatus, setSyncStatus] = useState<string | null>(null);

  useEffect(() => {
    const tabParam = searchParams.get('tab');
    if (tabParam) setActiveTab(tabParam);
  }, [searchParams]);

  const [bgSubTab, setBgSubTab] = useState<'pinterest' | 'curated' | 'adjust'>('pinterest');
  const [pinterestQuery, setPinterestQuery] = useState('Dark Aesthetic');
  const [pinterestAnimated, setPinterestAnimated] = useState(false);
  const [pinterestResults, setPinterestResults] = useState<PinterestWallpaperItem[]>([]);
  const [pinterestLoading, setPinterestLoading] = useState(false);
  const [pinterestError, setPinterestError] = useState<string | null>(null);
  const [pinLinkInput, setPinLinkInput] = useState('');
  const [pinLinkResolving, setPinLinkResolving] = useState(false);
  const [pinLinkStatus, setPinLinkStatus] = useState<{ success: boolean; msg: string } | null>(null);
  const [wallpaperFilter, setWallpaperFilter] = useState<'all' | 'live' | 'static'>('all');
  const [wallpaperGenre, setWallpaperGenre] = useState<string>('All');
  const [wallpaperSearch, setWallpaperSearch] = useState('');
  const [hoveredVideoId, setHoveredVideoId] = useState<string | null>(null);
  const [brokenWallpaperIds, setBrokenWallpaperIds] = useState<Set<string>>(new Set());

  const filteredWallpapers = useMemo(() => {
    return ALL_WALLPAPERS.filter((w) => {
      const isLive = w.type === 'video' || /\.(gif|mp4|webm)(\?.*)?$/i.test(w.url);
      if (wallpaperFilter === 'live' && !isLive) return false;
      if (wallpaperFilter === 'static' && isLive) return false;
      if (wallpaperGenre !== 'All' && w.category !== wallpaperGenre) return false;
      if (wallpaperSearch.trim()) {
        const q = wallpaperSearch.toLowerCase();
        return w.name.toLowerCase().includes(q) || w.category.toLowerCase().includes(q);
      }
      return true;
    });
  }, [wallpaperFilter, wallpaperGenre, wallpaperSearch]);

  const handleSearchPinterest = async (forcedQuery?: string, forcedAnimated?: boolean) => {
    const query = (forcedQuery !== undefined ? forcedQuery : pinterestQuery).trim();
    const isAnim = forcedAnimated !== undefined ? forcedAnimated : pinterestAnimated;
    if (!query) return;

    setPinterestLoading(true);
    setPinterestError(null);
    try {
      const results = await pinterestService.search(query, isAnim);
      setPinterestResults(results);
      if (results.length === 0) {
        setPinterestError('Ничего не найдено по данному запросу. Попробуйте другой тег.');
      }
    } catch (err: any) {
      setPinterestError(err.message || 'Ошибка поиска в Pinterest');
    } finally {
      setPinterestLoading(false);
    }
  };

  const handleResolvePinterestLink = async () => {
    const raw = pinLinkInput.trim();
    if (!raw) return;

    setPinLinkResolving(true);
    setPinLinkStatus(null);
    try {
      const res = await pinterestService.resolveUrl(raw);
      if (res.success && res.url) {
        const isVideo = res.type === 'video';
        const updated: CustomBackground = {
          ...bgConfig,
          type: isVideo ? 'video' : 'image',
          url: res.url,
        };
        setCustomUrl(res.url);
        handleApplyBackground(updated);
        setPinLinkStatus({
          success: true,
          msg: isVideo ? 'Оригинал видео (MP4) применен как живой фон!' : 'Оригинал высокого разрешения установлен как фон!',
        });
        setPinLinkInput('');
      } else {
        setPinLinkStatus({
          success: false,
          msg: res.error || 'Не удалось извлечь файл из ссылки Pinterest.',
        });
      }
    } catch (err: any) {
      setPinLinkStatus({
        success: false,
        msg: err.message || 'Сбой обработки ссылки Pinterest.',
      });
    } finally {
      setPinLinkResolving(false);
      setTimeout(() => setPinLinkStatus(null), 5000);
    }
  };

  useEffect(() => {
    if (activeTab === 'background' && pinterestResults.length === 0) {
      handleSearchPinterest('Dark Aesthetic');
    }
  }, [activeTab]);

  const isAuth = authService.isAuthenticated();
  const session = authService.getSession();

  const handleSelectTheme = (id: string) => {
    themeService.setTheme(id);
    setCurrentTheme(themeService.getTheme());
  };

  const handleApplyBackground = (newBg: CustomBackground) => {
    setBgConfig(newBg);
    themeService.setBackground(newBg);
  };

  const handleNativeFileSelect = async () => {
    if ((window as any).electronAPI?.selectBackgroundFile) {
      try {
        const result = await (window as any).electronAPI.selectBackgroundFile();
        if (result && result.url) {
          const updated: CustomBackground = {
            ...bgConfig,
            type: result.type,
            url: result.url,
          };
          setCustomUrl(result.url);
          handleApplyBackground(updated);
        }
      } catch (err) {
        console.error('Failed to select local background file:', err);
      }
    }
  };

  const handleRemoveBackground = () => {
    const cleared: CustomBackground = {
      type: 'none',
      url: '',
      opacity: 50,
      blur: 0,
      fit: 'cover',
      vignette: true,
    };
    setCustomUrl('');
    handleApplyBackground(cleared);
  };

  const handleToggleOverlay = async () => {
    if ((window as any).electronAPI?.toggleOverlay) {
      try {
        await (window as any).electronAPI.toggleOverlay();
      } catch {}
    }
  };

  const handleSyncSession = async () => {
    setSyncingSession(true);
    setSyncStatus(null);
    try {
      const res = await soundcloudApi.syncSessionFromCookies();
      if (res.success) {
        setSyncStatus(t('loginSuccess'));
        setTimeout(() => window.location.reload(), 1000);
      } else {
        setSyncStatus(res.error || 'No active session found.');
      }
    } catch (err: any) {
      setSyncStatus(err?.message || 'Sync error');
    } finally {
      setSyncingSession(false);
    }
  };

  const handleChooseFolder = async () => {
    setFolderError('');
    try {
      const folder = await window.electronAPI?.selectDownloadFolder(true);
      if (folder) setDownloadFolder(folder);
    } catch (error) {
      setFolderError(error instanceof Error ? error.message : t('downloadsFolderError'));
    }
  };

  const handleOpenFolder = async () => {
    setFolderError('');
    try {
      const result = await window.electronAPI?.openDownloadsFolder();
      if (result && !result.success) setFolderError(result.error || t('downloadsFolderError'));
    } catch (error) {
      setFolderError(error instanceof Error ? error.message : t('downloadsFolderError'));
    }
  };

  const tabs = [
    { id: 'appearance', label: 'Оформление и темы', icon: <Palette size={14} /> },
    { id: 'background', label: 'Обои и фон', icon: <ImageIcon size={14} /> },
    { id: 'overlay', label: 'Десктопный Оверлей', icon: <MonitorPlay size={14} /> },
    { id: 'language', label: 'Язык (Language)', icon: <Languages size={14} /> },
    { id: 'network', label: 'Сеть и DNS', icon: <Network size={14} /> },
    { id: 'downloads', label: t('downloads'), icon: <Download size={14} /> },
    { id: 'account', label: t('profile'), icon: <User size={14} /> },
    ...(window.electronAPI?.setDiscordPresence ? [{ id: 'discord', label: 'Discord', icon: <Headphones size={14} /> }] : []),
    ...(window.electronAPI ? [{ id: 'updates', label: t('appUpdates'), icon: <ArrowUpCircle size={14} /> }] : []),
  ];

  return (
    <div className="max-w-4xl mx-auto px-6 py-8 space-y-6 select-none">

      <div className="border-b border-sc-border pb-4">
        <h1 className="text-2xl font-bold text-white tracking-tight flex items-center gap-2.5">
          <Sliders className="text-sc-accent" size={24} />
          <span>{t('themeAndSettings')}</span>
        </h1>
        <p className="text-xs text-sc-text-secondary mt-1">
          {t('appearanceSubtitle')}
        </p>
      </div>

      <Tabs items={tabs} activeId={activeTab} onChange={setActiveTab} variant="grid" />

      {activeTab === 'appearance' && (
        <div className="space-y-6 bg-sc-surface border border-sc-border p-6 rounded-sc-card shadow-lg">
          <div>
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <Palette size={16} className="text-sc-accent" />
              <span>Палитра оформления</span>
            </h2>
            <p className="text-xs text-sc-text-secondary mt-1">
              Тёмные темы оформления и акцентный цвет интерфейса
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5 mt-4">
              {themes.map((th) => {
                const isSelected = currentTheme.id === th.id;
                return (
                  <button
                    key={th.id}
                    onClick={() => handleSelectTheme(th.id)}
                    className={`flex items-center justify-between p-3.5 rounded-sc-card border text-left transition-all active:scale-[0.98] ${
                      isSelected
                        ? 'border-sc-border-strong bg-sc-surface-2 ring-1 ring-white/20 shadow-md'
                        : 'border-sc-border bg-sc-surface-2/60 hover:border-sc-border-strong hover:bg-sc-surface-2'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className="w-4 h-4 rounded-full shrink-0 shadow-sm border border-white/20"
                        style={{ backgroundColor: th.colors.accent }}
                      />
                      <div className="min-w-0">
                        <span className="text-xs font-semibold text-white block truncate">
                          {th.name}
                        </span>
                        <span className="text-[10px] text-sc-text-tertiary block mt-0.5">
                          {th.category}
                        </span>
                      </div>
                    </div>
                    {isSelected && (
                      <span className="w-4 h-4 rounded-full bg-sc-accent text-sc-text-on-accent flex items-center justify-center shrink-0">
                        <Check size={10} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="border-t border-sc-border pt-6">
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <AudioLines size={16} className="text-sc-accent" />
              <span>{t('visualizerTitle')}</span>
            </h2>
            <p className="text-xs text-sc-text-secondary mt-1">
              {t('visualizerSubtitle')}
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-4">
              {([
                { id: 'bars-aurora', label: t('visualizerBarsAurora'), desc: t('visualizerBarsAuroraDesc'), icon: BarChart3 },
                { id: 'mirror-bars', label: t('visualizerMirror'), desc: t('visualizerMirrorDesc'), icon: AudioWaveform },
                { id: 'wave', label: t('visualizerWave'), desc: t('visualizerWaveDesc'), icon: Waves },
                { id: 'particles', label: t('visualizerParticles'), desc: t('visualizerParticlesDesc'), icon: Sparkles },
                { id: 'aurora', label: t('visualizerAurora'), desc: t('visualizerAuroraDesc'), icon: Orbit },
                { id: 'off', label: t('visualizerOff'), desc: t('visualizerOffDesc'), icon: EyeOff },
              ] as { id: VisualizerMode; label: string; desc: string; icon: React.ComponentType<{ size?: number; className?: string }> }[]).map((opt) => {
                const selected = visualizerMode === opt.id;
                const Icon = opt.icon;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      themeService.setVisualizerMode(opt.id);
                      setVisualizerMode(opt.id);
                    }}
                    className={`flex items-start justify-between gap-3 p-3.5 rounded-sc-card border text-left transition-all active:scale-[0.98] ${
                      selected
                        ? 'border-sc-border-strong bg-sc-surface-2 ring-1 ring-white/20 shadow-md'
                        : 'border-sc-border bg-sc-surface-2/60 hover:border-sc-border-strong hover:bg-sc-surface-2'
                    }`}
                  >
                    <div className="min-w-0">
                      <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                        <Icon size={13} className={opt.id === 'off' ? 'text-sc-text-tertiary shrink-0' : 'text-sc-accent shrink-0'} />
                        {opt.label}
                      </span>
                      <span className="text-[11px] text-sc-text-tertiary block mt-1 leading-snug">
                        {opt.desc}
                      </span>
                    </div>
                    {selected && (
                      <span className="w-4 h-4 rounded-full bg-sc-accent text-sc-text-on-accent flex items-center justify-center shrink-0 mt-0.5">
                        <Check size={10} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'background' && (
        <div className="space-y-6 bg-sc-surface border border-sc-border p-6 rounded-sc-card sc-depth-hero">
          <div className="flex items-center justify-between pb-3 border-b border-sc-border">
            <div>
              <h2 className="text-sm font-bold text-white flex items-center gap-2">
                <ImageIcon size={16} className="text-sc-accent" />
                <span>{t('customBackground')}</span>
              </h2>
              <p className="text-xs text-sc-text-secondary mt-0.5">
                Выбор фона: локальный файл, галерея 8K или поиск Pinterest
              </p>
            </div>
            {bgConfig.type !== 'none' && (
              <button
                onClick={handleRemoveBackground}
                className="text-xs text-red-400 hover:text-red-300 font-semibold px-2.5 py-1 rounded-sc border border-red-500/30 bg-red-500/10 transition-colors"
              >
                {t('resetToDefault')}
              </button>
            )}
          </div>

          {bgConfig.type !== 'none' && bgConfig.url && (
            <div className="p-3.5 rounded-sc-card border border-sc-border-strong bg-sc-surface-2 flex items-center justify-between gap-3 sc-depth-card">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-16 h-10 rounded-sc bg-black border border-sc-border overflow-hidden shrink-0 sc-depth-artwork">
                  {bgConfig.url.startsWith('live-preset://') ? (
                    <LiveWallpaperCanvas presetUrl={bgConfig.url} preview className="w-full h-full" />
                  ) : bgConfig.type === 'video' ? (
                    <video src={bgConfig.url} autoPlay loop muted playsInline className="w-full h-full object-cover" />
                  ) : (
                    <img src={bgConfig.url} alt="" className="w-full h-full object-cover" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-white block truncate">Активный фон установлен</span>
                    <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.2 rounded bg-sc-accent/20 text-sc-accent border border-sc-accent/30">
                      {bgConfig.type === 'video' ? 'Live Video' : 'Image'}
                    </span>
                  </div>
                  <span className="text-[10px] text-sc-text-tertiary font-mono block truncate max-w-md mt-0.5">
                    {bgConfig.url}
                  </span>
                </div>
              </div>
              <button
                onClick={handleRemoveBackground}
                className="text-xs text-red-400 hover:text-red-300 font-medium px-3 py-1.5 rounded-sc border border-red-500/20 hover:bg-red-500/10 transition-colors shrink-0"
              >
                Удалить фон
              </button>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-1.5 rounded-sc-card bg-sc-surface-2/60 border border-sc-border">
            <button
              type="button"
              onClick={() => setBgSubTab('pinterest')}
              className={`py-2 px-3 text-xs font-semibold rounded-sc border flex items-center justify-center gap-2 transition-all ${
                bgSubTab === 'pinterest'
                  ? 'bg-sc-surface-2 border-sc-border-strong text-white shadow-sm ring-1 ring-white/10'
                  : 'bg-transparent border-transparent text-sc-text-secondary hover:text-white hover:bg-sc-surface-2/50'
              }`}
            >
              <Search size={14} className={bgSubTab === 'pinterest' ? 'text-red-400' : 'text-sc-text-tertiary'} />
              <span>Pinterest Поиск</span>
            </button>

            <button
              type="button"
              onClick={() => setBgSubTab('curated')}
              className={`py-2 px-3 text-xs font-semibold rounded-sc border flex items-center justify-center gap-2 transition-all ${
                bgSubTab === 'curated'
                  ? 'bg-sc-surface-2 border-sc-border-strong text-white shadow-sm ring-1 ring-white/10'
                  : 'bg-transparent border-transparent text-sc-text-secondary hover:text-white hover:bg-sc-surface-2/50'
              }`}
            >
              <ImageIcon size={14} className={bgSubTab === 'curated' ? 'text-sc-accent' : 'text-sc-text-tertiary'} />
              <span>Галерея обоев ({ALL_WALLPAPERS.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setBgSubTab('adjust')}
              className={`py-2 px-3 text-xs font-semibold rounded-sc border flex items-center justify-center gap-2 transition-all ${
                bgSubTab === 'adjust'
                  ? 'bg-sc-surface-2 border-sc-border-strong text-white shadow-sm ring-1 ring-white/10'
                  : 'bg-transparent border-transparent text-sc-text-secondary hover:text-white hover:bg-sc-surface-2/50'
              }`}
            >
              <Sliders size={14} className={bgSubTab === 'adjust' ? 'text-sc-accent' : 'text-sc-text-tertiary'} />
              <span>Параметры и резкость</span>
            </button>

            <button
              type="button"
              onClick={handleNativeFileSelect}
              className="py-2 px-3 text-xs font-semibold rounded-sc border border-sc-border bg-sc-surface-2/80 text-sc-text-secondary hover:text-white hover:border-sc-border-strong flex items-center justify-center gap-2 transition-all"
            >
              <Upload size={14} className="text-sc-accent" />
              <span>Файл с ПК</span>
            </button>
          </div>

          {bgSubTab === 'pinterest' && (
            <div className="space-y-4 pt-1">

              <div className="space-y-2.5">
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <div className="relative flex-1">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-sc-text-tertiary" />
                    <input
                      type="text"
                      value={pinterestQuery}
                      onChange={(e) => setPinterestQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleSearchPinterest();
                      }}
                      placeholder="Поиск обоев: anime lofi, dark cyberpunk, rain aesthetic..."
                      className="w-full rounded-sc border border-sc-border bg-sc-bg-elevated py-2 pl-9 pr-3 text-xs text-white placeholder:text-sc-text-tertiary focus:border-red-500 focus:outline-none transition-all shadow-sm"
                    />
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const nextAnim = !pinterestAnimated;
                        setPinterestAnimated(nextAnim);
                        if (pinterestQuery.trim()) {
                          handleSearchPinterest(pinterestQuery, nextAnim);
                        }
                      }}
                      className={`px-3 py-2 rounded-sc border text-xs font-semibold transition-all flex items-center gap-1.5 shrink-0 ${
                        pinterestAnimated
                          ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300 shadow-sm'
                          : 'bg-sc-surface-2 border-sc-border text-sc-text-secondary hover:text-white'
                      }`}
                      title="Фильтровать только живые/анимированные циклы (GIF / Video)"
                    >
                      <Film size={14} />
                      <span>Live / GIF</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleSearchPinterest()}
                      disabled={pinterestLoading}
                      className="px-4 py-2 rounded-sc bg-red-600 hover:bg-red-700 text-white text-xs font-bold transition-all flex items-center gap-1.5 disabled:opacity-50 shrink-0 shadow-md shadow-red-600/20 active:scale-95"
                    >
                      {pinterestLoading ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <Search size={14} />
                      )}
                      <span>Найти в Pinterest</span>
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
                  {AESTHETIC_SEARCH_TAGS.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => {
                        setPinterestQuery(tag);
                        handleSearchPinterest(tag);
                      }}
                      className="px-2.5 py-1 text-[11px] font-semibold rounded-sc whitespace-nowrap bg-sc-surface-2/80 border border-sc-border text-sc-text-secondary hover:text-white hover:border-red-500/50 hover:bg-sc-surface-2 transition-all shrink-0"
                    >
                      #{tag}
                    </button>
                  ))}
                </div>
              </div>

              <div className="p-3.5 rounded-sc-card border border-sc-border bg-sc-surface-2/40 space-y-2">
                <span className="text-xs font-semibold text-white block">
                  Или вставьте прямую ссылку на Pin из Pinterest:
                </span>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={pinLinkInput}
                    onChange={(e) => setPinLinkInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleResolvePinterestLink();
                    }}
                    placeholder="https://pinterest.com/pin/123456789/ или https://pin.it/..."
                    className="flex-1 rounded-sc border border-sc-border bg-sc-bg-elevated px-3 py-1.5 text-xs text-white placeholder:text-sc-text-tertiary focus:border-red-500 focus:outline-none"
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={pinLinkResolving ? <Loader2 size={13} className="animate-spin" /> : <Link2 size={13} />}
                    onClick={handleResolvePinterestLink}
                    disabled={pinLinkResolving || !pinLinkInput.trim()}
                  >
                    Применить оригинал
                  </Button>
                </div>
                {pinLinkStatus && (
                  <p className={`text-[11px] font-medium ${pinLinkStatus.success ? 'text-emerald-400' : 'text-red-400'}`}>
                    {pinLinkStatus.msg}
                  </p>
                )}
              </div>

              {pinterestLoading ? (
                <div className="flex flex-col items-center justify-center py-16 gap-3 text-sc-text-secondary">
                  <Loader2 size={28} className="animate-spin text-red-500" />
                  <span className="text-xs font-medium">Поиск оригиналов с Pinterest в высоком разрешении...</span>
                </div>
              ) : pinterestError ? (
                <div className="p-6 rounded-sc-card bg-sc-surface-2 border border-sc-border text-center space-y-2">
                  <p className="text-xs text-sc-text-secondary">{pinterestError}</p>
                  <button
                    onClick={() => handleSearchPinterest('Cyberpunk Neon 4K')}
                    className="text-xs text-red-400 hover:underline font-semibold"
                  >
                    Попробовать популярный тег: #Cyberpunk Neon 4K
                  </button>
                </div>
              ) : pinterestResults.length > 0 ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3.5 max-h-[480px] overflow-y-auto pr-1">
                  {pinterestResults.map((item) => {
                    if (brokenWallpaperIds.has(item.id)) return null;
                    const isSelected = bgConfig.url === item.url;
                    const isHovered = hoveredVideoId === item.id;
                    const isVideo = item.type === 'video' || /\.(mp4|webm)(\?.*)?$/i.test(item.url);
                    const isGif = /\.(gif)(\?.*)?$/i.test(item.url);
                    const isLive = isVideo || isGif;

                    return (
                      <div
                        key={item.id}
                        onClick={async () => {
                          if (!isGif && !isVideo && pinterestAnimated && item.source && item.source.includes('pinterest.com/pin/')) {
                            try {
                              const resolved = await pinterestService.resolveUrl(item.source);
                              if (resolved.success && resolved.url) {
                                handleApplyBackground({
                                  ...bgConfig,
                                  type: resolved.type === 'video' ? 'video' : 'image',
                                  url: resolved.url,
                                });
                                return;
                              }
                            } catch {}
                          }
                          handleApplyBackground({
                            ...bgConfig,
                            type: isVideo ? 'video' : 'image',
                            url: item.url,
                          });
                        }}
                        onMouseEnter={() => setHoveredVideoId(item.id)}
                        onMouseLeave={() => setHoveredVideoId(null)}
                        className={`group cursor-pointer rounded-sc border overflow-hidden relative aspect-video transition-all hover:scale-[1.02] shadow-md bg-sc-bg-elevated ${
                          isSelected
                            ? 'border-red-500 ring-2 ring-red-500 shadow-red-500/25'
                            : 'border-sc-border hover:border-red-500/60'
                        }`}
                      >
                        <img
                          src={isGif && isHovered ? item.url : (item.thumbnail || item.url)}
                          alt=""
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                          loading="lazy"
                          onError={() => {
                            setBrokenWallpaperIds((prev) => {
                              const next = new Set(prev);
                              next.add(item.id);
                              return next;
                            });
                          }}
                        />
                        {isVideo && isHovered && (
                          <video
                            src={item.url}
                            autoPlay
                            loop
                            muted
                            playsInline
                            className="absolute inset-0 w-full h-full object-cover z-0"
                          />
                        )}

                        <div className="absolute top-1.5 left-1.5 right-1.5 flex items-center justify-between pointer-events-none">
                          <span
                            className={`px-1.5 py-0.5 text-[9px] font-extrabold rounded uppercase tracking-wider ${
                              isLive
                                ? 'bg-emerald-500/90 text-white shadow-sm'
                                : 'bg-black/70 text-zinc-300 border border-white/10'
                            }`}
                          >
                            {isVideo ? 'MP4 LIVE' : isGif ? 'GIF LIVE' : item.width ? `${item.width}x${item.height}` : '4K'}
                          </span>

                          {isSelected && (
                            <span className="h-5 w-5 rounded-full bg-red-600 text-white flex items-center justify-center shadow-md">
                              <Check size={12} />
                            </span>
                          )}
                        </div>

                        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/60 to-transparent p-2 flex flex-col justify-end pointer-events-none">
                          <span className="text-[11px] font-bold text-white leading-tight truncate">
                            {item.title}
                          </span>
                          <span className="text-[9px] text-red-400 font-bold mt-0.5 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                            <Check size={9} /> Установить как фон
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="p-8 text-center rounded-sc-card border border-dashed border-sc-border bg-sc-surface-2/30 space-y-2">
                  <Compass size={24} className="mx-auto text-sc-text-secondary" />
                  <p className="text-xs text-sc-text-secondary">
                    Выберите любой тег выше или введите поисковый запрос для загрузки обоев из Pinterest
                  </p>
                </div>
              )}
            </div>
          )}

          {bgSubTab === 'curated' && (
            <div className="space-y-4 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => setWallpaperFilter('all')}
                    className={`px-3 py-1.5 rounded-sc text-xs font-semibold border transition-all ${
                      wallpaperFilter === 'all'
                        ? 'bg-sc-surface-2 border-sc-border-strong text-white'
                        : 'bg-transparent border-sc-border text-sc-text-secondary hover:text-white'
                    }`}
                  >
                    Все ({ALL_WALLPAPERS.length})
                  </button>
                  <button
                    onClick={() => setWallpaperFilter('live')}
                    className={`px-3 py-1.5 rounded-sc text-xs font-semibold border transition-all flex items-center gap-1.5 ${
                      wallpaperFilter === 'live'
                        ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                        : 'bg-transparent border-sc-border text-sc-text-secondary hover:text-white'
                    }`}
                  >
                    <Film size={13} />
                    Live MP4 / GIF
                  </button>
                  <button
                    onClick={() => setWallpaperFilter('static')}
                    className={`px-3 py-1.5 rounded-sc text-xs font-semibold border transition-all ${
                      wallpaperFilter === 'static'
                        ? 'bg-sc-surface-2 border-sc-border-strong text-white'
                        : 'bg-transparent border-sc-border text-sc-text-secondary hover:text-white'
                    }`}
                  >
                    8K UHD
                  </button>
                </div>

                <div className="relative w-48">
                  <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-sc-text-tertiary" />
                  <input
                    type="text"
                    value={wallpaperSearch}
                    onChange={(e) => setWallpaperSearch(e.target.value)}
                    placeholder="Фильтр по названию..."
                    className="w-full rounded-sc border border-sc-border bg-sc-bg-elevated py-1 pl-8 pr-2.5 text-xs text-white placeholder:text-sc-text-tertiary focus:border-sc-accent focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3.5 max-h-[480px] overflow-y-auto pr-1">
                {filteredWallpapers.map((w) => {
                  const isSelected = bgConfig.url === w.url;
                  const isHovered = hoveredVideoId === w.id;
                  const isVideo = w.type === 'video' || /\.(mp4|webm)(\?.*)?$/i.test(w.url);
                  const isGif = /\.(gif)(\?.*)?$/i.test(w.url);
                  const isLive = isVideo || isGif;

                  const isLivePreset = w.url.startsWith('live-preset://');
                  return (
                    <div
                      key={w.id}
                      onClick={() =>
                        handleApplyBackground({
                          ...bgConfig,
                          type: isVideo ? 'video' : 'image',
                          url: w.url,
                        })
                      }
                      onMouseEnter={() => setHoveredVideoId(w.id)}
                      onMouseLeave={() => setHoveredVideoId(null)}
                      className={`group cursor-pointer rounded-sc border overflow-hidden relative aspect-video transition-all hover:scale-[1.02] sc-depth-card ${
                        isSelected
                          ? 'border-sc-accent ring-2 ring-sc-accent sc-depth-accent'
                          : 'border-sc-border hover:border-sc-accent/60'
                      }`}
                    >
                      {isLivePreset ? (
                        <LiveWallpaperCanvas presetUrl={w.url} preview className="w-full h-full" />
                      ) : (
                        <img
                          src={isGif && isHovered ? w.url : w.thumbnail}
                          alt={w.name}
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                          loading="lazy"
                        />
                      )}
                      {!isLivePreset && isVideo && isHovered && (
                        <video
                          src={w.url}
                          autoPlay
                          loop
                          muted
                          playsInline
                          className="absolute inset-0 w-full h-full object-cover z-0"
                        />
                      )}

                      <div className="absolute top-1.5 left-1.5 right-1.5 flex items-center justify-between pointer-events-none">
                        <span
                          className={`px-1.5 py-0.5 text-[9px] font-extrabold rounded uppercase tracking-wider ${
                            isLive
                              ? 'bg-emerald-500/90 text-white shadow-sm'
                              : 'bg-black/70 text-zinc-300 border border-white/10'
                          }`}
                        >
                          {isVideo ? 'MP4 LIVE' : isGif ? 'GIF LIVE' : w.resolution || '8K UHD'}
                        </span>

                        {isSelected && (
                          <span className="h-5 w-5 rounded-full bg-sc-accent text-sc-text-on-accent flex items-center justify-center shadow-md">
                            <Check size={12} />
                          </span>
                        )}
                      </div>

                      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent p-2 flex flex-col justify-end pointer-events-none">
                        <span className="text-[11px] font-bold text-white leading-tight truncate">
                          {w.name}
                        </span>
                        <span className="text-[9px] text-sc-text-secondary/90 truncate mt-0.5">
                          {w.category} &bull; {w.author || 'SoundCloud'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {bgSubTab === 'adjust' && (
            <div className="space-y-6 pt-1">

              <div className="space-y-2">
                <span className="text-xs font-semibold text-white block">
                  Режим масштабирования (Display Mode)
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <button
                    type="button"
                    onClick={() => handleApplyBackground({ ...bgConfig, fit: 'cover' })}
                    className={`p-3 rounded-sc-card border text-left transition-all ${
                      (bgConfig.fit || 'cover') === 'cover'
                        ? 'border-sc-border-strong bg-sc-surface-2 ring-1 ring-white/20'
                        : 'border-sc-border bg-sc-surface-2/60 text-sc-text-secondary hover:text-white'
                    }`}
                  >
                    <span className="block text-xs font-semibold text-white">Cover (Заполнение)</span>
                    <span className="block text-[11px] text-sc-text-tertiary mt-0.5">Растягивание на весь экран</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleApplyBackground({ ...bgConfig, fit: 'contain' })}
                    className={`p-3 rounded-sc-card border text-left transition-all ${
                      bgConfig.fit === 'contain'
                        ? 'border-sc-border-strong bg-sc-surface-2 ring-1 ring-white/20'
                        : 'border-sc-border bg-sc-surface-2/60 text-sc-text-secondary hover:text-white'
                    }`}
                  >
                    <span className="block text-xs font-semibold text-white">Ambient Glow (Мягкое свечение)</span>
                    <span className="block text-[11px] text-sc-text-tertiary mt-0.5">Без растяжения пикселей</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleApplyBackground({ ...bgConfig, fit: 'center' })}
                    className={`p-3 rounded-sc-card border text-left transition-all ${
                      bgConfig.fit === 'center'
                        ? 'border-sc-border-strong bg-sc-surface-2 ring-1 ring-white/20'
                        : 'border-sc-border bg-sc-surface-2/60 text-sc-text-secondary hover:text-white'
                    }`}
                  >
                    <span className="block text-xs font-semibold text-white">Center (100% масштаб)</span>
                    <span className="block text-[11px] text-sc-text-tertiary mt-0.5">Оригинальное четкое разрешение</span>
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between p-3.5 rounded-sc-card border border-sc-border bg-sc-surface-2/60">
                <div>
                  <span className="text-xs font-semibold text-white block">Мягкая виньетка (Vignette)</span>
                  <span className="text-[11px] text-sc-text-secondary block">
                    Затеняет края экрана для идеального контраста списков треков
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleApplyBackground({ ...bgConfig, vignette: bgConfig.vignette === false ? true : false })}
                  className={`px-3 py-1 rounded-full text-xs font-semibold transition-all ${
                    bgConfig.vignette !== false
                      ? 'bg-sc-accent text-sc-text-on-accent'
                      : 'bg-sc-surface-3 text-sc-text-tertiary'
                  }`}
                >
                  {bgConfig.vignette !== false ? 'Включена' : 'Выключена'}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-3.5 rounded-sc-card border border-sc-border bg-sc-surface-2/60 space-y-2">
                  <div className="flex justify-between text-xs text-sc-text-secondary">
                    <span>{t('backgroundDimming')}</span>
                    <span className="font-mono text-white">{bgConfig.opacity}%</span>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={95}
                    value={bgConfig.opacity}
                    onChange={(e) => handleApplyBackground({ ...bgConfig, opacity: Number(e.target.value) })}
                    className="w-full accent-sc-accent h-1.5 bg-sc-surface-3 rounded-full cursor-pointer"
                  />
                </div>

                <div className="p-3.5 rounded-sc-card border border-sc-border bg-sc-surface-2/60 space-y-2">
                  <div className="flex justify-between text-xs text-sc-text-secondary">
                    <span>{t('backgroundBlur')}</span>
                    <span className="font-mono text-white">{bgConfig.blur}px</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={30}
                    value={bgConfig.blur}
                    onChange={(e) => handleApplyBackground({ ...bgConfig, blur: Number(e.target.value) })}
                    className="w-full accent-sc-accent h-1.5 bg-sc-surface-3 rounded-full cursor-pointer"
                  />
                </div>
              </div>

              <div className="pt-2 flex items-center gap-3">
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Upload size={14} />}
                  onClick={handleNativeFileSelect}
                >
                  {t('chooseFileFromPc')} (MP4 / GIF / WebM / JPG)
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'overlay' && (
        <div className="space-y-6 bg-sc-surface border border-sc-border p-6 rounded-sc-card shadow-lg">
          <div>
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <MonitorPlay size={16} className="text-sc-accent" />
              <span>SoundCloud Desktop Island (Оверлей)</span>
            </h2>
            <p className="text-xs text-sc-text-secondary mt-1">
              Компактный плавающий виджет поверх рабочего стола и любых полноэкранных игр с текстом песен и системными часами
            </p>
          </div>

          <div className="p-4 rounded-sc-card border border-sc-border bg-sc-surface-2/70 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="space-y-1">
              <span className="text-xs font-semibold text-white block">Статус острова на рабочем столе</span>
              <p className="text-[11px] text-sc-text-secondary">
                Оверлей зафиксирован и не сворачивается при клике в главное окно приложения.
              </p>
            </div>
            <Button
              size="sm"
              variant="primary"
              icon={<MonitorPlay size={14} />}
              onClick={handleToggleOverlay}
            >
              Запустить оверлей
            </Button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div className="p-3.5 rounded-sc-card border border-sc-border bg-sc-surface-2/40 space-y-1">
              <span className="text-xs font-semibold text-white block flex items-center gap-1.5">
                <MonitorPlay size={13} className="text-sc-accent" />
                Синхронный караоке-текст
              </span>
              <p className="text-[11px] text-sc-text-tertiary leading-relaxed">
                В расширенном режиме отображается караоке-строка в реальном времени.
              </p>
            </div>

            <div className="p-3.5 rounded-sc-card border border-sc-border bg-sc-surface-2/40 space-y-1">
              <span className="text-xs font-semibold text-white block flex items-center gap-1.5">
                <Sliders size={13} className="text-sc-accent" />
                Шторка настроек звука
              </span>
              <p className="text-[11px] text-sc-text-tertiary leading-relaxed">
                Настройка формы (Pill / Squircle) и быстрая регулировка звука.
              </p>
            </div>

            <div className="p-3.5 rounded-sc-card border border-sc-border bg-sc-surface-2/40 space-y-1">
              <span className="text-xs font-semibold text-white block flex items-center gap-1.5">
                <Zap size={13} className="text-sc-accent" />
                Интерактивная ширина
              </span>
              <p className="text-[11px] text-sc-text-tertiary leading-relaxed">
                Потяните за левый или правый край оверлея, чтобы растянуть карточку.
              </p>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'language' && (
        <div className="space-y-6 bg-sc-surface border border-sc-border p-6 rounded-sc-card shadow-lg">
          <div>
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <Languages size={16} className="text-sc-accent" />
              <span>{t('chooseLanguage')}</span>
            </h2>
            <p className="text-xs text-sc-text-secondary mt-1">
              {t('languageHint')}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div
              onClick={() => setLanguage('ru')}
              className={`cursor-pointer rounded-sc-card border p-4 transition-all flex flex-col justify-between ${
                lang === 'ru'
                  ? 'border-sc-border-strong bg-sc-surface-2 ring-1 ring-white/20'
                  : 'border-sc-border bg-sc-surface-2/60 hover:bg-sc-surface-2'
              }`}
            >
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2.5">
                  <span className="px-2 py-0.5 rounded bg-sc-surface border border-sc-border text-[10px] font-bold text-white">RU</span>
                  <span className="text-xs font-bold text-white">Русский</span>
                </div>
                {lang === 'ru' && <CheckCircle2 size={16} className="text-sc-accent" />}
              </div>
              <p className="text-[11px] text-sc-text-secondary">
                Полный русскоязычный интерфейс и оверлей
              </p>
            </div>

            <div
              onClick={() => setLanguage('en')}
              className={`cursor-pointer rounded-sc-card border p-4 transition-all flex flex-col justify-between ${
                lang === 'en'
                  ? 'border-sc-border-strong bg-sc-surface-2 ring-1 ring-white/20'
                  : 'border-sc-border bg-sc-surface-2/60 hover:bg-sc-surface-2'
              }`}
            >
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2.5">
                  <span className="px-2 py-0.5 rounded bg-sc-surface border border-sc-border text-[10px] font-bold text-white">EN</span>
                  <span className="text-xs font-bold text-white">English</span>
                </div>
                {lang === 'en' && <CheckCircle2 size={16} className="text-sc-accent" />}
              </div>
              <p className="text-[11px] text-sc-text-secondary">
                Complete English interface and desktop overlay
              </p>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'network' && (
        <div className="bg-sc-surface border border-sc-border p-6 rounded-sc-card shadow-lg">
          <NetworkSettingsPanel />
        </div>
      )}

      {activeTab === 'updates' && <UpdateSettingsPanel />}

      {activeTab === 'discord' && window.electronAPI?.setDiscordPresence && (
        <section className="space-y-4 bg-sc-surface border border-sc-border p-6 rounded-sc-card shadow-lg">
          <div>
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <Headphones size={16} className="text-sc-accent" />
              Discord Rich Presence
            </h2>
            <p className="mt-1 text-xs text-sc-text-secondary">{t('discordPresenceDescription')}</p>
          </div>
          <label className="flex items-center gap-2 text-sm text-white">
            <input
              type="checkbox"
              role="switch"
              checked={discordPresenceEnabled}
              onChange={(event) => onDiscordPresenceChange(event.target.checked)}
              className="h-4 w-4 accent-sc-accent"
            />
            {t('discordPresenceEnabled')}
          </label>
        </section>
      )}

      {activeTab === 'downloads' && (
        <div className="space-y-4 bg-sc-surface border border-sc-border p-6 rounded-sc-card shadow-lg">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Download size={16} className="text-sc-accent" />
            <span>{t('downloadsTitle')}</span>
          </h2>
          <p className="text-xs text-sc-text-secondary">
            {t('downloadsSubtitle')}
          </p>

          <div className="flex flex-col sm:flex-row items-center gap-3 p-3.5 rounded-sc-card bg-sc-surface-2 border border-sc-border">
            <Folder size={18} className="text-sc-accent shrink-0" />
            <span className="text-xs font-mono text-sc-text-secondary truncate flex-1 min-w-0 w-full sm:w-auto">
              {downloadFolder || t('downloadsDefaultFolder')}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <Button size="sm" variant="secondary" onClick={handleChooseFolder}>
                {t('changeFolder')}
              </Button>
              <Button size="sm" variant="ghost" onClick={handleOpenFolder}>
                {t('openFolder')}
              </Button>
            </div>
          </div>
          {folderError && <p role="alert" className="text-xs text-red-400">{folderError}</p>}
        </div>
      )}

      {activeTab === 'account' && (
        <div className="space-y-5 bg-sc-surface border border-sc-border p-6 rounded-sc-card shadow-lg">
          <div className="flex items-center justify-between pb-3 border-b border-sc-border">
            <div>
              <h2 className="text-sm font-bold text-white flex items-center gap-2">
                <User size={16} className="text-sc-accent" />
                <span>{t('profile')}</span>
              </h2>
            </div>
            <Button
              size="sm"
              variant="primary"
              disabled={syncingSession}
              icon={<RefreshCw size={12} className={syncingSession ? 'animate-spin' : ''} />}
              onClick={handleSyncSession}
            >
              {t('cookiesSync')}
            </Button>
          </div>

          {syncStatus && (
            <p className="text-xs font-semibold text-sc-accent bg-sc-accent/10 p-3 rounded-sc border border-sc-accent/30">
              {syncStatus}
            </p>
          )}

          {isAuth ? (
            <div className="space-y-4">
              <div className="flex items-center gap-3.5">
                {session.user?.avatar_url ? (
                  <img
                    src={session.user.avatar_url}
                    alt={session.user?.username}
                    className="w-12 h-12 rounded-full object-cover border border-sc-border"
                  />
                ) : (
                  <div className="w-12 h-12 rounded-full bg-sc-surface-2 border border-sc-border flex items-center justify-center text-white font-bold">
                    {session.user?.username?.charAt(0).toUpperCase()}
                  </div>
                )}
                <div>
                  <h3 className="text-sm font-bold text-white">{session.user?.username}</h3>
                  <p className="text-xs text-sc-text-secondary">{session.user?.city || 'SoundCloud Member'}</p>
                </div>
              </div>

              <div className="pt-2 flex gap-2.5">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={onOpenLogin}
                >
                  {t('switchAccount')}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  icon={<LogOut size={13} />}
                  onClick={() => {
                    void authService.logout().then(() => window.location.reload()).catch(() => setSyncStatus(t('loginNetworkError')));
                  }}
                >
                  {t('logout')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-sc-text-secondary">
                {t('loginNotice')}
              </p>
              <div className="flex gap-2">
                <Button size="sm" variant="primary" onClick={onOpenLogin}>
                  {t('loginToSoundCloud')}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}


    </div>
  );
};
