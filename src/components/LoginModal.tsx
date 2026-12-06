import { useState, useEffect, useRef } from 'react';
import { ArrowUpRight, ChevronDown, X } from 'lucide-react';
import { authService } from '@/services/auth';
import { soundcloudApi } from '@/services/api';
import { useI18n } from '@/services/i18n';
import { NetworkStatus } from '@/types';
import { Button, IconButton } from './ui';

interface LoginModalProps {
  isOpen: boolean;
  onClose: () => void;
  onLoginSuccess: () => void;
  required?: boolean;
}

export default function LoginModal({ isOpen, onClose, onLoginSuccess, required = false }: LoginModalProps) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const session = authService.getSession();
  const [token, setToken] = useState(session.oauthToken || '');
  const [clientId, setClientId] = useState('');
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState('');
  const [showManual, setShowManual] = useState(false);
  const [networkStatus, setNetworkStatus] = useState<NetworkStatus | null>(null);
  const [switchingNetwork, setSwitchingNetwork] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    if (window.electronAPI?.getNetworkStatus) {
      window.electronAPI.getNetworkStatus().then(setNetworkStatus).catch(() => {});
    }
    const unsub = window.electronAPI?.onNetworkStatusChanged?.((status) => {
      setNetworkStatus(status);
    });
    return () => {
      if (unsub) unsub();
    };
  }, [isOpen]);

  const handleSwitchNetworkMode = async (mode: 'auto' | 'builtin') => {
    if (!window.electronAPI?.setNetworkMode) return;
    setSwitchingNetwork(true);
    setError('');
    try {
      const res = await window.electronAPI.setNetworkMode(mode);
      if (res?.status) {
        setNetworkStatus(res.status);
      }
    } catch {
      setError(t('loginNetworkError'));
    } finally {
      setSwitchingNetwork(false);
    }
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!isOpen || !dialog) return;
    dialog.showModal();
    dialog.querySelector('h2')?.focus();
    return () => dialog.close();
  }, [isOpen]);

  if (!isOpen) return null;

  const handleBrowserLogin = async () => {
    if (window.electronAPI?.openLoginWindow) {
      setLoading(true);
      setError('');
      try {
        const result = await window.electronAPI.openLoginWindow();
        if (result.success && result.token) {
          const { user, unauthorized } = await soundcloudApi.validateCurrentSession({ token: result.token, clientId: result.clientId || '' });
          if (!user) {
            setError(t(unauthorized ? 'loginTokenInvalid' : 'loginTokenUnverified'));
            return;
          }
          authService.setSession(result.token, result.clientId, user);
          await authService.whenStored();
          onLoginSuccess();
          onClose();
        } else {
          setError(result.error || 'Окно авторизации было закрыто.');
        }
      } catch (err: any) {
        setError(err.message || 'Ошибка подключения к серверу авторизации.');
      } finally {
        setLoading(false);
      }
    } else {
      setError(t('loginDesktopOnly'));
    }
  };

  const handleSyncSession = async () => {
    setSyncing(true);
    setError('');
    try {
      const res = await soundcloudApi.syncSessionFromCookies();
      if (res.success) {
        onLoginSuccess();
        onClose();
      } else {
        setError(res?.error || 'Активная сессия не обнаружена. Воспользуйтесь входом через браузер.');
      }
    } catch (err: any) {
      setError(err?.message || 'Не удалось синхронизировать сессию.');
    } finally {
      setSyncing(false);
    }
  };

  const handleManualSave = async () => {
    const cleanToken = token.trim().replace(/^OAuth\s+/i, '').trim();
    if (!cleanToken) {
      setError(t('loginTokenRequired'));
      return;
    }
    setLoading(true);
    setError('');
    try {
      const { user, unauthorized } = await soundcloudApi.validateCurrentSession({
        token: cleanToken,
        clientId: clientId.trim(),
      });
      if (!user) {
        setError(t(unauthorized ? 'loginTokenInvalid' : 'loginTokenUnverified'));
        return;
      }
      authService.setSession(cleanToken, clientId.trim(), user);
      await authService.whenStored();
      onLoginSuccess();
      onClose();
    } catch {
      setError(t('loginTokenUnverified'));
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = async () => {
    try {
      await authService.logout();
      window.location.reload();
    } catch {
      setError(t('loginNetworkError'));
    }
  };

  const isAuth = authService.isAuthenticated();
  const busy = loading || syncing || switchingNetwork;
  const inputClass = 'w-full rounded-sc border border-sc-border bg-sc-bg px-3 py-2.5 text-sm text-white focus:border-sc-accent focus:outline-none';

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="soundcloud-login-title"
      aria-describedby={isAuth ? undefined : 'soundcloud-login-description'}
      onCancel={(event) => {
        event.preventDefault();
        if (!required) onClose();
      }}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-sm overflow-y-auto rounded-sc-card border border-sc-border-strong bg-sc-surface p-6 text-white sc-depth-popover backdrop:bg-black/75 sm:p-8"
    >
      {!required && (
        <IconButton
          type="button"
          size="sm"
          onClick={onClose}
          aria-label={t('cancel')}
          className="absolute right-3 top-3"
        >
          <X size={17} />
        </IconButton>
      )}

      <h2 id="soundcloud-login-title" tabIndex={-1} className="pr-6 text-xl font-semibold tracking-tight focus:outline-none">
        {t(isAuth ? 'loginAccountTitle' : 'loginToSoundCloud')}
      </h2>
      {isAuth ? (
        <>
          <p className="mt-2 break-words text-sm text-sc-text-secondary">
            {t('authorizedAs')} <strong className="font-semibold text-white">{session.user?.username || 'SoundCloud'}</strong>
          </p>
          <Button type="button" variant="secondary" onClick={handleLogout} className="mt-5 rounded-sc">
            {t('logout')}
          </Button>
        </>
      ) : (
        <>
          <p id="soundcloud-login-description" className="mt-2 max-w-[32ch] text-sm leading-relaxed text-sc-text-secondary">
            {t('loginDescription')}
          </p>
          <Button
            type="button"
            onClick={handleBrowserLogin}
            disabled={busy}
            loading={loading && !showManual}
            className="mt-6 w-full justify-between rounded-sc py-2.5 text-sm"
          >
            {t('browserLogin')}
            <ArrowUpRight size={16} aria-hidden="true" />
          </Button>
        </>
      )}

      <details className="group mt-5 border-t border-sc-border pt-4">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-sm text-sm text-sc-text-secondary hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-sc-accent [&::-webkit-details-marker]:hidden">
          {t('loginOtherOptions')}
          <ChevronDown size={15} className="shrink-0 group-open:rotate-180" aria-hidden="true" />
        </summary>

        <div className="mt-3 space-y-3">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={handleSyncSession}
            disabled={busy}
            loading={syncing}
            className="w-full justify-start rounded-sc"
          >
            {t('cookiesSync')}
          </Button>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              setShowManual(!showManual);
              setError('');
            }}
            aria-expanded={showManual}
            aria-controls="soundcloud-token-form"
            disabled={busy}
            className="w-full justify-start rounded-sc"
          >
            {t(showManual ? 'hideManualLogin' : 'tokenLogin')}
          </Button>

          <form
            id="soundcloud-token-form"
            hidden={!showManual}
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              handleManualSave();
            }}
          >
            <label className="block space-y-1.5 text-xs font-medium text-sc-text-secondary">
              <span>OAuth Token</span>
              <input
                type="password"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                className={inputClass}
              />
            </label>
            <label className="block space-y-1.5 text-xs font-medium text-sc-text-secondary">
              <span>Client ID</span>
              <input
                type="text"
                value={clientId}
                onChange={(event) => setClientId(event.target.value)}
                placeholder={t('loginClientIdOptional')}
                autoComplete="off"
                spellCheck={false}
                className={inputClass}
              />
            </label>
            <Button type="submit" size="sm" loading={loading} disabled={busy} className="rounded-sc">
              {t('applyToken')}
            </Button>
          </form>

          {networkStatus && (
            <div className="space-y-2 border-t border-sc-border pt-3">
              <p className="break-words text-xs text-sc-text-secondary" aria-live="polite">
                {t('connectionRoute')} · {networkStatus.routeLabel}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant={networkStatus.mode === 'auto' ? 'primary' : 'secondary'}
                  size="sm"
                  aria-pressed={networkStatus.mode === 'auto'}
                  disabled={busy}
                  onClick={() => handleSwitchNetworkMode('auto')}
                  className="rounded-sc"
                >
                  {t('loginRouteAuto')}
                </Button>
                <Button
                  type="button"
                  variant={networkStatus.mode === 'builtin' ? 'primary' : 'secondary'}
                  size="sm"
                  aria-pressed={networkStatus.mode === 'builtin'}
                  disabled={busy}
                  onClick={() => handleSwitchNetworkMode('builtin')}
                  className="rounded-sc"
                >
                  {t('loginRouteBuiltin')}
                </Button>
              </div>
            </div>
          )}
        </div>
      </details>

      {error && <p role="alert" className="mt-4 break-words text-sm text-red-400">{error}</p>}
    </dialog>
  );
}
