import { useEffect, useState } from 'react';
import type { AppUpdateStatus } from '@/types';
import { useI18n } from '@/services/i18n';
import { Button } from './ui';

const releasesUrl = 'https://github.com/netc4lc/soundcloud-client/releases';
const statusKeys = {
  idle: 'updateIdle',
  manual: 'updateManual',
  checking: 'updateChecking',
  current: 'updateCurrent',
  downloading: 'updateDownloading',
  ready: 'updateReady',
  installing: 'updateInstalling',
  error: 'updateError',
} as const;

export function UpdateSettingsPanel() {
  const { t } = useI18n();
  const [status, setStatus] = useState<AppUpdateStatus | null>(null);
  const [requestFailed, setRequestFailed] = useState(false);
  const api = window.electronAPI;

  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let receivedEvent = false;
    const unsubscribe = api.onUpdateStatusChanged((next) => {
      receivedEvent = true;
      setStatus(next);
    });
    api.getUpdateStatus().then((initial) => {
      if (!cancelled && !receivedEvent) setStatus(initial);
    }).catch(() => {
      if (!cancelled) setRequestFailed(true);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [api]);

  const handleAction = () => {
    if (!api) return;
    setRequestFailed(false);
    const request = status?.state === 'ready' ? api.installUpdate() : api.checkForUpdates();
    request.catch(() => setRequestFailed(true));
  };

  const state = status?.state;
  const busy = state === 'checking' || state === 'downloading' || state === 'installing';

  return (
    <section className="space-y-4 rounded-sc-card border border-sc-border bg-sc-surface p-6 shadow-lg">
      <div>
        <h2 className="font-semibold text-white">{t('appUpdates')}</h2>
        {status && (
          <p className="mt-1 text-xs text-sc-text-secondary">{t('updateCurrentVersion')} {status.currentVersion}</p>
        )}
      </div>
      <p aria-live="polite" className="text-sm text-sc-text-secondary">
        {requestFailed ? t('updateError') : t(state ? statusKeys[state] : 'updateReadingStatus')}
        {!requestFailed && state === 'downloading' && ` ${status?.progress ?? 0}%`}
        {!requestFailed && state === 'ready' && status?.version && ` (${status.version})`}
      </p>
      {state === 'downloading' && (
        <progress
          className="block h-1.5 w-full accent-sc-accent"
          max={100}
          value={status?.progress ?? 0}
          aria-label={t('updateDownloading')}
        />
      )}
      <div className="flex flex-wrap items-center gap-3">
        {state !== 'manual' && (status || requestFailed) && (
          <Button type="button" onClick={handleAction} disabled={busy}>
            {t(state === 'ready' ? 'updateRestart' : 'updateCheck')}
          </Button>
        )}
        <a
          className="rounded-sm text-xs font-semibold text-sc-text-secondary hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sc-accent"
          href={releasesUrl}
          target="_blank"
          rel="noreferrer"
        >
          {t('updateGithubReleases')}
        </a>
      </div>
    </section>
  );
}
