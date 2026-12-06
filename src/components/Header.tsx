import { soundcloudApi } from '@/services/api';
import React, { useState, useEffect, useRef } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  Search,
  User,
  Minus,
  Square,
  X,
  LogOut,
  Settings,
  RefreshCw,
  Globe,
  PictureInPicture2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
} from 'lucide-react';
import { authService } from '@/services/auth';
import { useI18n } from '@/services/i18n';

interface HeaderProps {
  onOpenLogin: () => void;
  activeDownloadsCount?: number;
}

const RECENT_SEARCHES_KEY = 'sc_recent_searches';

export default function Header({
  onOpenLogin,
  activeDownloadsCount = 0,
}: HeaderProps) {
  const { lang, t, toggleLanguage } = useI18n();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(RECENT_SEARCHES_KEY);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const [proxyInfo, setProxyInfo] = useState<{ active: boolean; name: string } | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [overlayActive, setOverlayActive] = useState(false);
  const navigate = useNavigate();
  const [session, setSession] = useState(() => authService.getSession());
  const isAuth = Boolean(session?.oauthToken && session.oauthToken.trim().length > 0);

  useEffect(() => {
    setSession({ ...authService.getSession() });
    return authService.subscribe((next) => {
      setSession({ ...next });
    });
  }, []);

  useEffect(() => {
    const syncNetworkStatus = async () => {
      if (window.electronAPI?.getNetworkStatus) {
        try {
          const st = await window.electronAPI.getNetworkStatus();
          if (st) {
            setProxyInfo({
              active: Boolean(st.vpnActive || st.builtinActive),
              name: st.routeLabel || 'Direct',
            });
            return;
          }
        } catch {}
      }
      if ((window as any).electronAPI?.detectLocalProxy) {
        try {
          const res = await (window as any).electronAPI.detectLocalProxy();
          if (res && res.success) {
            setProxyInfo({ active: true, name: res.name || 'Clash/VPN' });
          } else {
            setProxyInfo({ active: false, name: 'Direct' });
          }
        } catch {
          setProxyInfo({ active: false, name: 'Direct' });
        }
      }
    };
    syncNetworkStatus();
    const unsub = window.electronAPI?.onNetworkStatusChanged?.((st) => {
      setProxyInfo({
        active: Boolean(st.vpnActive || st.builtinActive),
        name: st.routeLabel || 'Direct',
      });
    });
    return () => {
      if (unsub) unsub();
    };
  }, []);

  useEffect(() => {
    if (!dropdownOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDropdownOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [dropdownOpen]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setSearchFocused(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const username = session.user?.username || 'User';
  const avatar = session.user?.avatar_url;

  const submitSearch = (rawQuery: string) => {
    const q = rawQuery.trim();
    if (!q) return;
    const nextRecent = [q, ...recentSearches.filter((item) => item.toLowerCase() !== q.toLowerCase())].slice(0, 8);
    setRecentSearches(nextRecent);
    try {
      localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(nextRecent));
    } catch {}
    setSearchFocused(false);
    navigate(`/search?q=${encodeURIComponent(q)}`);
  };

  const removeRecentSearch = (q: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const next = recentSearches.filter((item) => item !== q);
    setRecentSearches(next);
    try {
      localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
    } catch {}
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && searchInput.trim()) {
      submitSearch(searchInput);
    } else if (e.key === 'Escape') {
      setSearchFocused(false);
    }
  };

  const handleUploadClick = () => {
    window.open('https://soundcloud.com/upload', '_blank');
  };

  const handleToggleOverlay = async () => {
    if ((window as any).electronAPI?.toggleOverlay) {
      try {
        const nextState = await (window as any).electronAPI.toggleOverlay();
        setOverlayActive(Boolean(nextState));
      } catch (err) {
        console.error('Failed to toggle desktop overlay:', err);
      }
    }
  };

  const handleQuickSync = async () => {
    setIsSyncing(true);
    try {
      const res = await soundcloudApi.syncSessionFromCookies();
      if (res.success) {
        window.location.reload();
      } else {
        onOpenLogin();
      }
    } finally {
      setIsSyncing(false);
    }
  };

  const handleMinimize = () => {
    if ((window as any).electronAPI?.minimizeWindow) {
      (window as any).electronAPI.minimizeWindow();
    }
  };

  const handleMaximize = () => {
    if ((window as any).electronAPI?.maximizeWindow) {
      (window as any).electronAPI.maximizeWindow();
    }
  };

  const handleClose = () => {
    if ((window as any).electronAPI?.closeWindow) {
      (window as any).electronAPI.closeWindow();
    }
  };

  const isElectron = Boolean((window as any).electronAPI);
  const isMac = (window as any).electronAPI?.platform === 'darwin';

  const navLinks = [
    { to: '/', label: t('home') },
    { to: '/feed', label: t('feed') },
    { to: '/library', label: t('library') },
    { to: '/playlists', label: t('playlists') },
  ];

  return (
    <header
      className={`sticky top-0 z-40 flex h-14 w-full max-w-full items-center ${isMac ? 'pl-[78px] pr-3' : 'pl-3 pr-0'} select-none transition-colors`}
      style={{ WebkitAppRegion: 'drag' } as any}
    >
      <div className="pointer-events-none absolute inset-0 bg-sc-bg/95 backdrop-blur-md border-b border-sc-border shadow-sc-bar-top -z-10" />
      <div className="flex flex-1 min-w-0 items-center gap-2 pr-2">

      <div
        className="flex items-center gap-0.5 shrink-0"
        style={{ WebkitAppRegion: 'no-drag' } as any}
      >
        <button
          onClick={() => navigate(-1)}
          className="h-7 w-7 rounded-full flex items-center justify-center text-sc-text-secondary hover:text-white hover:bg-sc-hover transition-colors active:scale-95"
          title={t('back')}
        >
          <ChevronLeft size={16} />
        </button>
        <button
          onClick={() => navigate(1)}
          className="h-7 w-7 rounded-full flex items-center justify-center text-sc-text-secondary hover:text-white hover:bg-sc-hover transition-colors active:scale-95"
          title="Вперёд"
        >
          <ChevronRight size={16} />
        </button>
      </div>

      <div
        className="flex items-center gap-2 cursor-pointer shrink-0 group"
        style={{ WebkitAppRegion: 'no-drag' } as any}
        onClick={() => navigate('/')}
      >
        <div className="p-1.5 rounded-sc bg-sc-accent/15 group-hover:bg-sc-accent/25 transition-colors">
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            className="text-sc-accent"
            aria-hidden="true"
          >
            <rect x="2" y="12.5" width="1.8" height="5" rx="0.9" fill="currentColor" opacity="0.7" />
            <rect x="5.2" y="10" width="1.8" height="7.5" rx="0.9" fill="currentColor" opacity="0.85" />
            <rect x="8.4" y="8" width="1.8" height="9.5" rx="0.9" fill="currentColor" />
            <path
              d="M12.2 7.2a4.6 4.6 0 0 1 8.1 2.2 3.3 3.3 0 0 1-.4 6.6H12.2a.9.9 0 0 1-.9-.9V8.1c0-.5.4-.9.9-.9Z"
              fill="currentColor"
            />
          </svg>
        </div>
        <span className="text-sm font-extrabold tracking-tight text-white hidden lg:inline">
          SoundCloud
        </span>
      </div>

      <nav
        className="flex items-center gap-1 min-w-0 overflow-hidden shrink"
        style={{ WebkitAppRegion: 'no-drag' } as any}
      >
        {navLinks.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            className={({ isActive }) =>
              `rounded-full px-2.5 py-1.5 text-xs font-bold whitespace-nowrap transition-all duration-150 ${
                isActive
                  ? 'text-white bg-sc-surface border border-sc-border-strong sc-depth-card'
                  : 'text-sc-text-secondary hover:text-white hover:bg-sc-hover'
              }`
            }
          >
            {item.label}
          </NavLink>
        ))}
      </nav>

      <div
        ref={searchBoxRef}
        className="relative flex-1 min-w-[70px] max-w-sm mx-1 shrink"
        style={{ WebkitAppRegion: 'no-drag' } as any}
      >
        <Search
          size={14}
          className="absolute left-3 top-1/2 -translate-y-1/2 text-sc-text-tertiary pointer-events-none"
        />
        <input
          type="text"
          value={searchInput}
          onFocus={() => setSearchFocused(true)}
          onChange={(e) => setSearchInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t('searchPlaceholder')}
          className="w-full rounded-full border border-sc-border bg-sc-surface hover:border-sc-border-strong py-1.5 pl-8 pr-8 text-xs text-white placeholder:text-sc-text-tertiary focus:border-sc-accent focus:bg-sc-surface-2 focus:outline-none transition-all"
        />
        {searchInput && (
          <button
            onClick={() => setSearchInput('')}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-sc-text-tertiary hover:text-white transition-colors"
          >
            <X size={13} />
          </button>
        )}

        {searchFocused && recentSearches.length > 0 && (
          <div
            className="absolute left-0 top-full mt-2 w-[min(24rem,calc(100vw-2rem))] rounded-sc-card border border-sc-border-strong bg-sc-bg-elevated/95 backdrop-blur-2xl py-1.5 sc-depth-popover z-50"
            style={{ WebkitAppRegion: 'no-drag' } as any}
          >
            <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-sc-text-tertiary">
              Недавние запросы
            </div>
            {recentSearches
              .filter((q) => !searchInput.trim() || q.toLowerCase().includes(searchInput.trim().toLowerCase()))
              .slice(0, 6)
              .map((q) => (
                <div
                  key={q}
                  onClick={() => {
                    setSearchInput(q);
                    submitSearch(q);
                  }}
                  className="flex items-center justify-between px-3 py-1.5 text-xs text-sc-text-secondary hover:bg-sc-hover hover:text-white cursor-pointer transition-colors"
                >
                  <span className="flex items-center gap-2 truncate">
                    <Clock size={12} className="text-sc-text-tertiary shrink-0" />
                    <span className="truncate">{q}</span>
                  </span>
                  <button
                    onClick={(e) => removeRecentSearch(q, e)}
                    className="p-0.5 text-sc-text-tertiary hover:text-white"
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
          </div>
        )}
      </div>

      <div
        className="flex items-center gap-1.5 ml-auto shrink-0"
        style={{ WebkitAppRegion: 'no-drag' } as any}
      >

        <button
          onClick={() => navigate('/downloads')}
          className="relative h-8 flex items-center justify-center gap-1 rounded-full border border-sc-border bg-sc-surface px-2.5 text-xs font-semibold text-sc-text-secondary hover:text-white hover:border-sc-border-strong transition-all shadow-sm shrink-0 active:scale-95"
          title={t('downloads')}
        >
          <Download size={14} strokeWidth={1.75} className={activeDownloadsCount > 0 ? 'text-sc-accent animate-bounce' : 'text-sc-text-secondary'} />
          {activeDownloadsCount > 0 && (
            <span className="text-[10px] font-bold text-sc-accent tabular-nums">{activeDownloadsCount}</span>
          )}
        </button>

        {isElectron && !isMac && (
          <button
            onClick={handleToggleOverlay}
            className={`h-8 hidden md:flex items-center justify-center gap-1.5 rounded-full border px-2.5 2xl:px-3 text-xs font-semibold transition-all shadow-sm shrink-0 active:scale-95 ${
              overlayActive
                ? 'bg-sc-accent/20 border-sc-accent text-sc-accent'
                : 'border-sc-border bg-sc-surface text-sc-text-secondary hover:text-white hover:border-sc-border-strong'
            }`}
            title="Плавающий оверлей на рабочем столе (Desktop Island HUD)"
          >
            <PictureInPicture2 size={14} strokeWidth={1.75} className="text-sc-accent shrink-0" />
            <span className="hidden 2xl:inline">Оверлей</span>
          </button>
        )}

        <button
          onClick={toggleLanguage}
          className="h-8 flex items-center justify-center gap-1.5 rounded-full border border-sc-border bg-sc-surface px-2.5 text-xs font-bold text-sc-text-secondary hover:text-white hover:border-sc-accent transition-all shadow-sm shrink-0 active:scale-95"
          title={lang === 'ru' ? 'Сменить язык на English' : 'Switch language to Русский'}
        >
          <Globe size={14} strokeWidth={1.75} className="text-sc-accent shrink-0" />
          <span className="text-[11px] font-bold uppercase">{lang}</span>
        </button>

        {proxyInfo && (
          <button
            onClick={() => navigate('/settings?tab=network')}
            className={`h-8 hidden xl:flex items-center gap-1.5 rounded-full px-2.5 text-[11px] font-semibold transition-all border shrink-0 ${
              proxyInfo.active
                ? 'bg-emerald-950/40 text-emerald-400 border-emerald-800/60 hover:bg-emerald-900/40'
                : 'bg-sc-surface text-sc-text-tertiary border-sc-border hover:text-white'
            }`}
            title="Сетевой маршрут / Прокси / Встроенный обход"
          >
            <span
              className={`h-2 w-2 rounded-full shrink-0 ${
                proxyInfo.active ? 'bg-emerald-400 animate-pulse' : 'bg-zinc-600'
              }`}
            />
            <span className="truncate max-w-[100px]">{proxyInfo.name}</span>
          </button>
        )}

        <button
          onClick={() => navigate('/settings')}
          className="h-8 flex items-center justify-center gap-1.5 rounded-full border border-sc-border bg-sc-surface px-2.5 2xl:px-3 text-xs font-semibold text-white hover:border-sc-border-strong hover:bg-sc-surface-2 transition-all shadow-sm shrink-0 active:scale-95"
          title={t('themeAndSettings')}
        >
          <Settings size={14} strokeWidth={1.75} className="text-sc-accent shrink-0" />
          <span className="hidden 2xl:inline">{t('settings')}</span>
        </button>

        {isAuth ? (
          <div className="relative" style={{ WebkitAppRegion: 'no-drag' } as any}>
            <button
              onClick={() => setDropdownOpen((open) => !open)}
              className="h-8 flex items-center gap-2 rounded-full border border-sc-border bg-sc-surface py-0.5 pl-1 pr-1.5 xl:pr-2.5 transition-colors hover:border-sc-border-strong active:scale-95 shrink-0 cursor-pointer"
              title={t('profile')}
              aria-label={t('profile')}
              aria-expanded={dropdownOpen}
            >
              {avatar ? (
                <img
                  src={avatar}
                  alt={username}
                  className="h-6 w-6 rounded-full object-cover border border-sc-border shrink-0"
                />
              ) : (
                <div className="h-6 w-6 rounded-full bg-sc-surface-2 border border-sc-border flex items-center justify-center text-white text-xs font-bold shrink-0">
                  {username.charAt(0).toUpperCase()}
                </div>
              )}
              <span className="text-xs font-semibold max-w-[76px] truncate text-white hidden xl:inline">
                {username}
              </span>
            </button>

            {dropdownOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  style={{ WebkitAppRegion: 'no-drag' } as any}
                  onClick={() => setDropdownOpen(false)}
                />
                <div
                  className="absolute right-0 top-full mt-2 w-48 rounded-sc-card border border-sc-border-strong bg-sc-bg-elevated/95 backdrop-blur-2xl py-1.5 sc-depth-popover z-50 animate-in fade-in zoom-in-95 duration-100"
                  style={{ WebkitAppRegion: 'no-drag' } as any}
                >
                  <button
                    onClick={() => {
                      setDropdownOpen(false);
                      navigate('/profile');
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs text-sc-text-secondary hover:bg-sc-hover hover:text-white flex items-center gap-2.5 transition-colors"
                  >
                    <User size={14} className="text-sc-accent" />
                    {t('profile')}
                  </button>
                  <button
                    onClick={() => {
                      setDropdownOpen(false);
                      navigate('/settings');
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs text-sc-text-secondary hover:bg-sc-hover hover:text-white flex items-center gap-2.5 transition-colors"
                  >
                    <Settings size={14} className="text-sc-accent" />
                    {t('settings')}
                  </button>
                  <div className="my-1 border-t border-sc-border" />
                  <button
                    onClick={() => {
                      setDropdownOpen(false);
                      authService.logout();
                      window.location.reload();
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs text-red-400 hover:bg-red-500/10 font-medium flex items-center gap-2.5 transition-colors"
                  >
                    <LogOut size={14} />
                    {t('logout')}
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={handleQuickSync}
              disabled={isSyncing}
              className="h-8 hidden lg:flex items-center gap-1.5 rounded-full border border-sc-border bg-sc-surface px-2.5 text-xs font-semibold text-sc-text-secondary hover:text-white hover:border-sc-accent transition-colors shrink-0"
              title={t('syncBrowserCookies')}
            >
              <RefreshCw size={12} className={isSyncing ? 'animate-spin text-sc-accent' : ''} />
              <span className="hidden 2xl:inline">{t('syncCookies')}</span>
            </button>
            <button
              onClick={onOpenLogin}
              className="h-8 rounded-full bg-sc-accent px-3.5 text-xs font-bold text-sc-text-on-accent hover:bg-sc-accent-hover active:bg-sc-accent-active transition-all shadow-md shadow-sc-accent/25 shrink-0 flex items-center justify-center"
            >
              {t('login')}
            </button>
          </div>
        )}
      </div>

      </div>

      {isElectron && !isMac && (
        <div
          className="flex items-center h-14 shrink-0 z-50 select-none pl-1"
          style={{ WebkitAppRegion: 'no-drag' } as any}
        >
          <span aria-hidden="true" className="h-4 w-px bg-white/10 mr-1" />
          <button
            onClick={handleMinimize}
            aria-label={t('minimize')}
            className="flex h-14 w-11 items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10 active:bg-white/15 transition-colors cursor-pointer"
            title={t('minimize')}
          >
            <Minus size={16} strokeWidth={1.75} />
          </button>
          <button
            onClick={handleMaximize}
            aria-label={t('maximize')}
            className="flex h-14 w-11 items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10 active:bg-white/15 transition-colors cursor-pointer"
            title={t('maximize')}
          >
            <Square size={14} strokeWidth={1.75} />
          </button>
          <button
            onClick={handleClose}
            aria-label={t('close')}
            className="flex h-14 w-12 items-center justify-center text-zinc-300 hover:text-white hover:bg-[#e81123] active:bg-[#c40f1e] transition-colors cursor-pointer"
            title={t('close')}
          >
            <X size={16} strokeWidth={1.75} />
          </button>
        </div>
      )}
    </header>
  );
}
