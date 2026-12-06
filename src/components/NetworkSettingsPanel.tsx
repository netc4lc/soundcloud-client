import React, { useState, useEffect } from 'react';
import {
  Shield,
  ShieldCheck,
  Globe,
  RefreshCw,
  Network,
  CheckCircle2,
  AlertCircle,
  Zap,
  Activity,
} from 'lucide-react';
import { NetworkStatus } from '@/types';
import { Button } from '@/components/ui/Button';
import { useI18n } from '@/services/i18n';

export const NetworkSettingsPanel: React.FC = () => {
  const { t } = useI18n();
  const [status, setStatus] = useState<NetworkStatus | null>(null);
  const [dohEnabled, setDohEnabled] = useState(true);
  const [proxyInput, setProxyInput] = useState('');
  const [detectedProxies, setDetectedProxies] = useState<any[]>([]);
  const [detecting, setDetecting] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  const loadAll = async () => {
    try {
      const [ns, st] = await Promise.all([
        window.electronAPI?.getNetworkSettings?.(),
        window.electronAPI?.getNetworkStatus?.(),
      ]);
      if (ns) {
        setDohEnabled(ns.dohEnabled !== false);
        if (ns.manualProxy) setProxyInput(ns.manualProxy);
      }
      if (st) {
        setStatus(st);
        if (st.proxyRule && !st.builtinActive) {
          setProxyInput((prev) => prev || st.proxyRule || '');
        }
      }
    } catch {}
  };

  useEffect(() => {
    loadAll();
    handleAutoDetect();
    const unsub = window.electronAPI?.onNetworkStatusChanged?.((st) => {
      setStatus(st);
    });
    return () => {
      if (unsub) unsub();
    };
  }, []);

  const handleAutoDetect = async () => {
    if (!window.electronAPI?.detectLocalProxy) return;
    setDetecting(true);
    try {
      const res = await window.electronAPI.detectLocalProxy();
      setDetectedProxies(res?.candidates || []);
    } catch {
      setDetectedProxies([]);
    } finally {
      setDetecting(false);
    }
  };

  const handleSetMode = async (mode: 'auto' | 'builtin' | 'manual' | 'direct', manualProxy?: string) => {
    if (!window.electronAPI?.setNetworkMode) return;
    setSwitching(true);
    setTestResult(null);
    try {
      const res = await window.electronAPI.setNetworkMode(mode, manualProxy);
      if (res?.status) setStatus(res.status);
      if (!res?.success) setTestResult({ ok: false, msg: res?.error || 'Не удалось применить прокси' });
    } catch (error) {
      setTestResult({ ok: false, msg: error instanceof Error ? error.message : 'Не удалось применить прокси' });
    } finally {
      setSwitching(false);
    }
  };

  const handleTestConnectivity = async (ruleToTest?: string | null) => {
    if (!window.electronAPI?.testProxy) return;
    setTesting(true);
    setTestResult(null);
    try {
      const rule = ruleToTest !== undefined ? ruleToTest : status?.proxyRule || null;
      const res = await window.electronAPI.testProxy(rule);
      if (res?.success) {
        setTestResult({
          ok: true,
          msg: `API SoundCloud ответил по HTTPS (HTTP ${res.status}, ${res.latency} мс)`,
        });
      } else {
        setTestResult({
          ok: false,
          msg: res?.error || 'Серверы SoundCloud не отвечают',
        });
      }
    } catch (err: any) {
      setTestResult({ ok: false, msg: err?.message || 'Ошибка проверки' });
    } finally {
      setTesting(false);
    }
  };

  const handleToggleDoh = async () => {
    if (!window.electronAPI?.setDoh) return;
    setSwitching(true);
    setTestResult(null);
    try {
      const next = !dohEnabled;
      const res = await window.electronAPI.setDoh(next);
      if (res?.success) {
        setDohEnabled(next);
        if (res.status) setStatus(res.status);
      }
    } catch {
      await loadAll();
      setTestResult({ ok: false, msg: 'Не удалось применить настройку DNS.' });
    } finally {
      setSwitching(false);
    }
  };

  const currentMode = status?.mode || 'auto';

  return (
    <div className="space-y-5">

      <div className="rounded-sc-card border border-sc-border bg-sc-surface-2/80 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <span
            className={`w-3 h-3 rounded-full shrink-0 ${
              status?.builtinActive || status?.vpnActive
                ? 'bg-emerald-400 animate-pulse'
                : 'bg-zinc-500'
            }`}
          />
          <div className="min-w-0">
            <div className="text-xs font-bold text-white truncate">
              Активный маршрут: {status?.routeLabel || 'Direct / System'}
            </div>
            <div className="text-[11px] text-sc-text-secondary mt-0.5">
              {currentMode === 'builtin'
                ? 'Приложение подключается через встроенный прокси. Системный VPN может оставаться в маршруте.'
                : currentMode === 'auto'
                ? 'Приложение ищет локальный прокси и учитывает обнаруженный системный VPN.'
                : currentMode === 'manual'
                ? 'Используется вручную заданный прокси.'
                : 'Приложение использует системную маршрутизацию без прокси Chromium.'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            size="sm"
            variant="secondary"
            disabled={testing || switching}
            icon={<Activity size={13} className={testing ? 'animate-pulse text-sc-accent' : ''} />}
            onClick={() => handleTestConnectivity()}
          >
            {testing ? 'Проверка...' : 'Проверить связь'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={switching}
            icon={<RefreshCw size={13} className={switching ? 'animate-spin' : ''} />}
            onClick={async () => {
              setSwitching(true);
              try {
                const st = await window.electronAPI?.refreshNetworkRoute?.();
                if (st) setStatus(st);
                await handleAutoDetect();
              } finally {
                setSwitching(false);
              }
            }}
          >
            Обновить
          </Button>
        </div>
      </div>

      {testResult && (
        <div
          className={`flex items-center gap-2 rounded-sc-card border px-3.5 py-2.5 text-xs font-medium ${
            testResult.ok
              ? 'bg-emerald-950/30 border-emerald-500/40 text-emerald-300'
              : 'bg-red-950/30 border-red-500/40 text-red-300'
          }`}
        >
          {testResult.ok ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
          <span>{testResult.msg}</span>
        </div>
      )}

      <div>
        <h3 className="text-xs font-bold uppercase tracking-wider text-sc-text-secondary mb-2.5">
          Режим маршрутизации
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            type="button"
            disabled={switching}
            onClick={() => handleSetMode('auto')}
            className={`p-3.5 rounded-sc-card border text-left transition-all ${
              currentMode === 'auto'
                ? 'border-sc-accent bg-sc-accent/15 ring-1 ring-sc-accent/50'
                : 'border-sc-border bg-sc-surface-2/50 hover:bg-sc-surface-2'
            }`}
          >
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs font-bold text-white flex items-center gap-1.5">
                <Globe size={14} className="text-sc-accent" />
                Авто-VPN / Прокси
              </span>
              {currentMode === 'auto' && <CheckCircle2 size={14} className="text-sc-accent" />}
            </div>
            <p className="text-[11px] text-sc-text-secondary leading-relaxed">
              Ищет локальный прокси (Clash, v2rayN, sing-box) и поддерживаемые туннельные интерфейсы.
            </p>
          </button>

          <button
            type="button"
            disabled={switching}
            onClick={() => handleSetMode('builtin')}
            className={`p-3.5 rounded-sc-card border text-left transition-all ${
              currentMode === 'builtin'
                ? 'border-emerald-500 bg-emerald-500/15 ring-1 ring-emerald-500/50'
                : 'border-sc-border bg-sc-surface-2/50 hover:bg-sc-surface-2'
            }`}
          >
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs font-bold text-white flex items-center gap-1.5">
                <Shield size={14} className="text-emerald-400" />
                Встроенный прокси
              </span>
              {currentMode === 'builtin' && <CheckCircle2 size={14} className="text-emerald-400" />}
            </div>
            <p className="text-[11px] text-sc-text-secondary leading-relaxed">
              Настраивает локальный прокси приложения. Сетевой трафик подчиняется маршрутам ОС.
            </p>
          </button>

          <button
            type="button"
            disabled={switching}
            onClick={() => handleSetMode('manual', proxyInput)}
            className={`p-3.5 rounded-sc-card border text-left transition-all ${
              currentMode === 'manual'
                ? 'border-sc-accent bg-sc-accent/15 ring-1 ring-sc-accent/50'
                : 'border-sc-border bg-sc-surface-2/50 hover:bg-sc-surface-2'
            }`}
          >
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs font-bold text-white flex items-center gap-1.5">
                <Network size={14} className="text-sc-accent" />
                Ручной прокси
              </span>
              {currentMode === 'manual' && <CheckCircle2 size={14} className="text-sc-accent" />}
            </div>
            <p className="text-[11px] text-sc-text-secondary leading-relaxed">
              Указать конкретный адрес HTTP или SOCKS5 прокси вручную.
            </p>
          </button>

          <button
            type="button"
            disabled={switching}
            onClick={() => handleSetMode('direct')}
            className={`p-3.5 rounded-sc-card border text-left transition-all ${
              currentMode === 'direct'
                ? 'border-sc-border-strong bg-sc-surface-2 ring-1 ring-white/20'
                : 'border-sc-border bg-sc-surface-2/50 hover:bg-sc-surface-2'
            }`}
          >
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs font-bold text-white flex items-center gap-1.5">
                <Zap size={14} className="text-sc-text-secondary" />
                {t('directConnectionMode')}
              </span>
              {currentMode === 'direct' && <CheckCircle2 size={14} className="text-white" />}
            </div>
            <p className="text-[11px] text-sc-text-secondary leading-relaxed">
              Chromium подключается напрямую. Системные маршруты и VPN продолжают действовать.
            </p>
          </button>
        </div>
      </div>

      <div className="rounded-sc-card border border-sc-border bg-sc-surface-2/40 p-4 space-y-3">
        <div className="flex items-center justify-between gap-4">
          <span className="text-xs font-bold text-white">
            Обнаруженные VPN / прокси на устройстве ({detectedProxies.length})
          </span>
          <Button
            size="sm"
            variant="ghost"
            icon={<RefreshCw size={12} className={detecting ? 'animate-spin' : ''} />}
            onClick={handleAutoDetect}
          >
            {detecting ? t('searchingProxy') : t('autoDetect')}
          </Button>
        </div>

        {detectedProxies.length > 0 ? (
          <div className="space-y-2">
            {detectedProxies.map((p, idx) => {
              const isCurrent = status?.proxyRule === p.proxy && !status?.builtinActive;
              return (
                <div
                  key={idx}
                  className={`flex items-center justify-between p-2.5 rounded-sc border transition-all ${
                    isCurrent
                      ? 'border-emerald-500/50 bg-emerald-950/20'
                      : 'border-sc-border bg-sc-surface'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        isCurrent ? 'bg-emerald-400' : 'bg-zinc-500'
                      }`}
                    />
                    <div className="min-w-0">
                      <span className="text-xs font-semibold text-white block truncate">
                        {p.name || 'Local Proxy'}
                      </span>
                      <span className="text-[11px] text-sc-text-secondary font-mono">{p.proxy}</span>
                    </div>
                  </div>

                  <Button
                    size="sm"
                    variant={isCurrent ? 'primary' : 'secondary'}
                    onClick={() => {
                      setProxyInput(p.proxy);
                      handleSetMode('manual', p.proxy);
                    }}
                  >
                    {isCurrent ? t('connected') : t('connectToProxy')}
                  </Button>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-[11px] text-sc-text-tertiary">
            Локальные прокси-порты не обнаружены.{' '}
            {status?.vpnInterfaces && status.vpnInterfaces.length > 0
              ? `Обнаружен системный VPN-интерфейс: ${status.vpnInterfaces.join(', ')}.`
              : 'Если используете системный VPN или встроенный обход — всё работает автоматически.'}
          </p>
        )}

        <div className="pt-2 border-t border-sc-border space-y-2">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={proxyInput}
              onChange={(e) => setProxyInput(e.target.value)}
              placeholder="http://127.0.0.1:7890 или socks5://127.0.0.1:10808"
              className="flex-1 rounded-sc border border-sc-border bg-sc-bg px-3 py-1.5 text-xs text-white placeholder:text-sc-text-tertiary font-mono focus:border-sc-accent focus:outline-none"
            />
            <Button
              size="sm"
              variant="primary"
              onClick={() => handleSetMode('manual', proxyInput)}
            >
              {t('save')}
            </Button>
            {currentMode === 'manual' && (
              <Button size="sm" variant="ghost" onClick={() => handleSetMode('auto')}>
                Авто
              </Button>
            )}
          </div>
        </div>
      </div>

      <div className="flex items-start justify-between p-4 rounded-sc-card border border-sc-border bg-sc-surface-2/40 gap-4">
        <div>
          <h4 className="text-xs font-bold text-white flex items-center gap-2">
            <ShieldCheck size={14} className="text-sc-accent" />
            <span>DNS over HTTPS (DoH)</span>
          </h4>
          <p className="text-[11px] text-sc-text-secondary mt-1 leading-relaxed">
            При включении встроенный прокси пробует DoH перед системным DNS. Chromium использует автоматический DoH, когда приложение не обнаруживает VPN.
          </p>

        </div>
        <Button size="sm" variant={dohEnabled ? 'primary' : 'secondary'} aria-pressed={dohEnabled} disabled={switching} onClick={handleToggleDoh}>
          {dohEnabled ? 'Включено' : 'Отключено'}
        </Button>
      </div>
    </div>
  );
};
