import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  isAllowedTailscaleMobileUrl,
  type PairedDeviceRecord,
  type PairingSessionResponse,
  type RemoteAccessSettings,
} from '@command-center/shared';
import {
  AlertTriangle,
  Check,
  Copy,
  Link2,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Wifi,
} from 'lucide-react';
import { api, normalizeHostBaseUrl, setAuthToken } from '../../lib/api.js';
import { renderQrSvg } from '../../lib/qrEncoder.js';

interface MobilePairingCardProps {
  remoteAccess?: RemoteAccessSettings | null;
  onRemoteAccessUpdated?: (settings: RemoteAccessSettings) => void;
  onNotice?: (message: string) => void;
  onError?: (message: string) => void;
}

function formatCountdown(remainingMs: number): string {
  if (remainingMs <= 0) return '0:00';
  const totalSec = Math.ceil(remainingMs / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}

function formatRelativeTime(iso: string | null): string {
  if (!iso) return 'Never';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ts).toLocaleDateString();
}

function formatManualCodeDisplay(code: string): string {
  const clean = code.trim().toUpperCase();
  if (clean.length === 6) {
    return `${clean.slice(0, 3)} ${clean.slice(3)}`;
  }
  return clean;
}

function classifyTailscaleUrl(url: string): 'tailscale_https' | 'tailscale_ip' | 'loopback' | null {
  const normalized = normalizeHostBaseUrl(url);
  if (!normalized) return null;
  const check = isAllowedTailscaleMobileUrl(normalized);
  if (!check.ok || !check.kind) return null;
  return check.kind;
}

export function MobilePairingCard({
  remoteAccess: remoteAccessProp,
  onRemoteAccessUpdated,
  onNotice,
  onError,
}: MobilePairingCardProps) {
  const [session, setSession] = useState<PairingSessionResponse | null>(null);
  const [devices, setDevices] = useState<PairedDeviceRecord[]>([]);
  const [localRemoteAccess, setLocalRemoteAccess] = useState<RemoteAccessSettings | null>(
    remoteAccessProp ?? null,
  );
  const [customPublicUrl, setCustomPublicUrl] = useState('');
  const [loadingSession, setLoadingSession] = useState(false);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [togglingRemoteAuth, setTogglingRemoteAuth] = useState(false);
  const [restartingApp, setRestartingApp] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const remoteAccess = remoteAccessProp !== undefined ? remoteAccessProp : localRemoteAccess;
  const activePort = remoteAccess?.port ?? 4040;
  const serveTip = `tailscale serve --bg http://127.0.0.1:${activePort}`;

  useEffect(() => {
    if (remoteAccessProp !== undefined) {
      setLocalRemoteAccess(remoteAccessProp);
    }
  }, [remoteAccessProp]);

  useEffect(() => {
    if (remoteAccessProp !== undefined) return;
    let cancelled = false;
    void api
      .getRemoteAccess()
      .then((settings) => {
        if (!cancelled) setLocalRemoteAccess(settings);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [remoteAccessProp]);

  const loadDevices = useCallback(async () => {
    setLoadingDevices(true);
    try {
      const list = await api.listPairedDevices();
      setDevices(list);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setLoadingDevices(false);
    }
  }, [onError]);

  const normalizedOverride = customPublicUrl.trim() ? normalizeHostBaseUrl(customPublicUrl) : '';
  const overrideCheck = customPublicUrl.trim()
    ? normalizedOverride
      ? isAllowedTailscaleMobileUrl(normalizedOverride)
      : { ok: false as const, reason: 'Invalid URL format.' }
    : null;
  const overrideValid =
    overrideCheck === null || (overrideCheck.ok && overrideCheck.kind !== 'loopback');
  const overrideError =
    overrideCheck && !overrideValid
      ? overrideCheck.reason ??
        'Only Tailscale URLs (https://*.ts.net or http://100.64.x.x:4040) are allowed.'
      : null;

  const generateSession = useCallback(
    async (publicUrlOverride?: string) => {
      setLoadingSession(true);
      setLocalError(null);
      try {
        const trimmed = (publicUrlOverride ?? customPublicUrl).trim();
        if (trimmed) {
          const normalized = normalizeHostBaseUrl(trimmed);
          if (!normalized) {
            throw new Error('Invalid Tailscale URL format.');
          }
          const check = isAllowedTailscaleMobileUrl(normalized);
          if (!check.ok || check.kind === 'loopback') {
            throw new Error(
              check.reason ??
                'Only Tailscale URLs (https://*.ts.net or http://100.64.x.x:4040) are allowed.',
            );
          }
        }
        const next = await api.createPairingSession(trimmed || undefined);
        setSession(next);
        setNowMs(Date.now());
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setLocalError(msg);
        onError?.(msg);
      } finally {
        setLoadingSession(false);
      }
    },
    [customPublicUrl, onError],
  );

  useEffect(() => {
    void generateSession('');
    void loadDevices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!session) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [session]);

  const expiresAtMs = useMemo(() => {
    if (!session) return 0;
    const parsed = Date.parse(session.expiresAt);
    return Number.isNaN(parsed) ? 0 : parsed;
  }, [session]);

  const remainingMs = Math.max(0, expiresAtMs - nowMs);
  const isExpired = Boolean(session && remainingMs <= 0);

  const qrResult = useMemo(() => {
    if (!session?.qrPayload) return { svg: null as string | null, error: null as string | null };
    try {
      return { svg: renderQrSvg(session.qrPayload, 200), error: null };
    } catch (err) {
      return {
        svg: null,
        error: err instanceof Error ? err.message : 'Unable to encode QR payload.',
      };
    }
  }, [session?.qrPayload]);

  const handleCopy = async (value: string, key: string, label: string) => {
    try {
      await navigator.clipboard?.writeText(value);
      setCopiedKey(key);
      onNotice?.(`Copied ${label}.`);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      setLocalError(`Clipboard unavailable — copy ${label} manually.`);
    }
  };

  const handleRevoke = async (device: PairedDeviceRecord) => {
    setRevokingId(device.id);
    setLocalError(null);
    try {
      await api.revokePairedDevice(device.id);
      setDevices((prev) => prev.filter((d) => d.id !== device.id));
      onNotice?.(`Revoked paired device "${device.deviceName}".`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setRevokingId(null);
    }
  };

  const handleToggleRemoteAuth = async () => {
    if (!remoteAccess) return;
    setTogglingRemoteAuth(true);
    setLocalError(null);
    try {
      const res = await api.updateRemoteAccess({ enabled: !remoteAccess.enabled });
      setLocalRemoteAccess(res.settings);
      onRemoteAccessUpdated?.(res.settings);
      if (res.generatedToken) {
        setAuthToken(res.generatedToken);
      }
      onNotice?.(
        res.settings.enabled
          ? 'Remote Bearer Auth enabled for Tailscale mobile access.'
          : 'Remote Bearer Auth disabled. Daemon reverted to local loopback.',
      );
      await generateSession();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setTogglingRemoteAuth(false);
    }
  };

  const handleRestartApp = async () => {
    if (!window.commandCenterDesktop?.restartApp) return;
    setRestartingApp(true);
    setLocalError(null);
    try {
      await window.commandCenterDesktop.restartApp();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLocalError(msg);
      onError?.(msg);
      setRestartingApp(false);
    }
  };

  const activeDevices = devices.filter((d) => !d.revokedAt);

  const detectedTailscaleHttpsUrl = useMemo(
    () =>
      session?.urls.find((url) => classifyTailscaleUrl(url) === 'tailscale_https') ?? null,
    [session?.urls],
  );
  const detectedTailscaleIpUrl = useMemo(
    () => session?.urls.find((url) => classifyTailscaleUrl(url) === 'tailscale_ip') ?? null,
    [session?.urls],
  );
  const detectedTailscaleUrl = detectedTailscaleHttpsUrl ?? detectedTailscaleIpUrl;
  const hasTailscaleUrl = Boolean(detectedTailscaleUrl);

  const isRestartGated = Boolean(remoteAccess?.restartRequired);
  const isLoopbackGated = !hasTailscaleUrl;
  const isQrGated = isRestartGated || isLoopbackGated;
  const canRestartDesktop = typeof window.commandCenterDesktop?.restartApp === 'function';

  return (
    <div
      data-testid="mobile-pairing-card"
      className="p-3.5 border control-radius space-y-3.5"
      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Smartphone className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
          <div>
            <div
              className="font-mono-tech text-[10.5px] font-semibold tracking-wider"
              style={{ color: 'var(--accent-primary)' }}
            >
              PAIR MOBILE DEVICE (TAILSCALE)
            </div>
            <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
              Scan from the Command Center Android app over Tailscale to issue a revocable per-device token.
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {session && (
            <span
              data-testid="pairing-countdown"
              className="px-2 py-0.5 border control-radius font-mono-tech text-[10px] tabular-nums"
              style={{
                backgroundColor: isExpired
                  ? 'var(--status-danger-bg)'
                  : remainingMs < 60_000
                    ? 'var(--status-warning-bg)'
                    : 'var(--bg-input)',
                borderColor: isExpired
                  ? 'var(--status-danger)'
                  : remainingMs < 60_000
                    ? 'var(--status-warning-border)'
                    : 'var(--border-subtle)',
                color: isExpired
                  ? 'var(--status-danger-text)'
                  : remainingMs < 60_000
                    ? 'var(--status-warning-text)'
                    : 'var(--text-secondary)',
              }}
            >
              {isExpired ? 'EXPIRED' : `EXPIRES ${formatCountdown(remainingMs)}`}
            </span>
          )}
          <button
            type="button"
            disabled={loadingSession}
            onClick={() => void generateSession()}
            data-testid="pairing-regenerate-btn"
            className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40"
            style={{
              backgroundColor: 'var(--accent-bg)',
              borderColor: 'var(--border-default)',
              color: 'var(--accent-primary)',
            }}
          >
            <RefreshCw className={`w-3 h-3 ${loadingSession ? 'animate-spin' : ''}`} />
            {loadingSession ? 'GENERATING...' : 'REGENERATE'}
          </button>
        </div>
      </div>

      {localError && (
        <div
          className="px-2.5 py-1.5 border control-radius text-[11px] flex items-center gap-1.5"
          style={{
            backgroundColor: 'var(--status-danger-bg)',
            borderColor: 'var(--status-danger)',
            color: 'var(--status-danger-text)',
          }}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{localError}</span>
        </div>
      )}

      {/* Tailscale status & concise setup tip */}
      <div
        data-testid="tailscale-status-panel"
        className="p-3 border control-radius space-y-2"
        style={{
          backgroundColor: 'var(--bg-input)',
          borderColor: detectedTailscaleHttpsUrl
            ? 'var(--status-success)'
            : detectedTailscaleIpUrl
              ? 'var(--accent-primary)'
              : 'var(--status-warning-border)',
        }}
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <Wifi
              className="w-3.5 h-3.5 shrink-0"
              style={{
                color: detectedTailscaleHttpsUrl
                  ? 'var(--status-success)'
                  : detectedTailscaleIpUrl
                    ? 'var(--accent-primary)'
                    : 'var(--status-warning-text)',
              }}
            />
            <div className="min-w-0">
              <div
                className="font-mono-tech text-[10px] font-semibold tracking-wider"
                style={{
                  color: detectedTailscaleHttpsUrl
                    ? 'var(--status-success)'
                    : detectedTailscaleIpUrl
                      ? 'var(--accent-primary)'
                      : 'var(--status-warning-text)',
                }}
              >
                {detectedTailscaleHttpsUrl
                  ? 'TAILSCALE HTTPS SERVE DETECTED'
                  : detectedTailscaleIpUrl
                    ? 'TAILSCALE IP DETECTED (HTTP)'
                    : 'TAILSCALE NOT DETECTED (LOOPBACK ONLY)'}
              </div>
              <div className="text-[10.5px] leading-snug" style={{ color: 'var(--text-secondary)' }}>
                {detectedTailscaleHttpsUrl ? (
                  <code className="font-mono-tech text-[10.5px] break-all">
                    {detectedTailscaleHttpsUrl}
                  </code>
                ) : detectedTailscaleIpUrl ? (
                  <code className="font-mono-tech text-[10.5px] break-all">
                    {detectedTailscaleIpUrl}
                  </code>
                ) : (
                  <span>
                    Start Tailscale on this PC or enter a <code>https://*.ts.net</code> /{' '}
                    <code>100.64.x.x</code> URL below.
                  </span>
                )}
              </div>
            </div>
          </div>

          {remoteAccess && (
            <button
              type="button"
              disabled={togglingRemoteAuth}
              onClick={() => void handleToggleRemoteAuth()}
              data-testid="remote-auth-toggle-btn"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40 shrink-0"
              style={{
                backgroundColor: remoteAccess.enabled
                  ? 'var(--status-success-bg)'
                  : 'var(--bg-elevated)',
                borderColor: remoteAccess.enabled
                  ? 'var(--status-success)'
                  : 'var(--border-default)',
                color: remoteAccess.enabled
                  ? 'var(--status-success)'
                  : 'var(--text-secondary)',
              }}
            >
              <ShieldCheck className="w-3 h-3" />
              {togglingRemoteAuth
                ? 'UPDATING...'
                : remoteAccess.enabled
                  ? 'REMOTE AUTH: ON'
                  : 'ENABLE REMOTE AUTH'}
            </button>
          )}
        </div>

        {/* Concise Tailscale Serve tip */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2 pt-1.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <span className="text-[10px] leading-snug" style={{ color: 'var(--text-muted)' }}>
            End-to-end HTTPS on mobile/5G:
          </span>
          <div className="flex items-center gap-1.5 min-w-0">
            <code
              data-testid="tailscale-serve-tip"
              className="flex-1 min-w-0 truncate px-2 py-1 border control-radius font-mono-tech text-[10px]"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
              title={serveTip}
            >
              {serveTip}
            </code>
            <button
              type="button"
              onClick={() => void handleCopy(serveTip, 'ts-serve', 'Tailscale Serve command')}
              className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer shrink-0"
              style={{
                borderColor: 'var(--border-default)',
                color: copiedKey === 'ts-serve' ? 'var(--status-success)' : 'var(--accent-primary)',
              }}
            >
              {copiedKey === 'ts-serve' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
              {copiedKey === 'ts-serve' ? 'COPIED' : 'COPY'}
            </button>
          </div>
        </div>
      </div>

      {/* Restart Required Banner */}
      {remoteAccess?.restartRequired && (
        <div
          data-testid="restart-required-banner"
          className="p-3 border control-radius flex items-center justify-between gap-3 flex-wrap"
          style={{
            backgroundColor: 'var(--status-warning-bg)',
            borderColor: 'var(--status-warning-border)',
            color: 'var(--status-warning-text)',
          }}
        >
          <div className="flex items-start gap-2 min-w-0 flex-1">
            <RotateCw className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="text-[11px] leading-snug min-w-0">
              <div className="font-mono-tech text-[10.5px] font-semibold">
                RESTART REQUIRED TO APPLY {remoteAccess.configuredHost}:{remoteAccess.port}
              </div>
              <div className="opacity-90">
                {canRestartDesktop
                  ? `Currently bound to ${remoteAccess.host}:${remoteAccess.port}. Restart to apply the updated network binding.`
                  : `Currently bound to ${remoteAccess.host}:${remoteAccess.port}. Restart the Command Center daemon to apply this change.`}
              </div>
            </div>
          </div>
          {canRestartDesktop && (
            <button
              type="button"
              disabled={restartingApp}
              onClick={() => void handleRestartApp()}
              data-testid="restart-lan-access-btn"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-50 shrink-0"
              style={{
                backgroundColor: 'var(--accent-primary)',
                borderColor: 'var(--accent-primary)',
                color: '#090a0d',
              }}
            >
              <RotateCw className={`w-3.5 h-3.5 ${restartingApp ? 'animate-spin' : ''}`} />
              {restartingApp ? 'RESTARTING...' : 'RESTART NOW'}
            </button>
          )}
        </div>
      )}

      {/* Optional Tailscale URL Override */}
      <div className="space-y-1">
        <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-end">
          <label className="flex-1 space-y-1 min-w-0">
            <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
              TAILSCALE URL OVERRIDE (OPTIONAL)
            </span>
            <input
              type="url"
              value={customPublicUrl}
              onChange={(e) => setCustomPublicUrl(e.target.value)}
              placeholder="https://my-pc.tailnet.ts.net"
              data-testid="pairing-custom-url-input"
              className="w-full px-2.5 py-1.5 border control-radius font-mono-tech text-[11px] outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: overrideError
                  ? 'var(--status-danger)'
                  : 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </label>
          <button
            type="button"
            disabled={loadingSession || !overrideValid}
            onClick={() => void generateSession(customPublicUrl)}
            data-testid="pairing-apply-url-btn"
            className="px-3 py-1.5 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40 whitespace-nowrap"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-secondary)',
            }}
          >
            APPLY TO QR
          </button>
        </div>
        {overrideError && (
          <div className="text-[10px] leading-snug" style={{ color: 'var(--status-danger-text)' }}>
            {overrideError}
          </div>
        )}
      </div>

      {/* QR Code + Fallback Details */}
      <div className="grid grid-cols-1 sm:grid-cols-[216px_1fr] gap-4 items-start">
        <div className="flex flex-col items-center gap-1.5">
          <div
            className="relative w-[212px] h-[212px] p-1.5 rounded-lg border flex items-center justify-center overflow-hidden"
            style={{
              backgroundColor: '#ffffff',
              borderColor: isQrGated
                ? 'var(--status-warning-border)'
                : isExpired
                  ? 'var(--status-danger)'
                  : 'var(--border-default)',
            }}
          >
            {qrResult.svg ? (
              <div
                data-testid="pairing-qr-svg"
                className={
                  isQrGated || isExpired
                    ? 'opacity-20 blur-[2.5px] pointer-events-none select-none transition-all'
                    : 'transition-all'
                }
                // Safe self-contained SVG markup emitted by qrEncoder.renderQrSvg (integers & static tags only)
                dangerouslySetInnerHTML={{ __html: qrResult.svg }}
              />
            ) : (
              <div className="p-3 text-center font-mono-tech text-[10px]" style={{ color: '#090a0d' }}>
                {loadingSession
                  ? 'Generating QR...'
                  : qrResult.error ?? 'Click Regenerate to create a pairing code.'}
              </div>
            )}
            {isQrGated ? (
              <div
                data-testid="pairing-qr-gated"
                className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-3 text-center bg-black/70 text-white"
              >
                <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />
                <div className="font-mono-tech text-[10px] font-semibold tracking-wider leading-tight">
                  {isRestartGated ? 'RESTART REQUIRED' : 'TAILSCALE REQUIRED'}
                </div>
                <div className="text-[10px] leading-snug opacity-90">
                  {isRestartGated
                    ? `Restart to bind ${remoteAccess?.configuredHost}:${activePort} before scanning.`
                    : 'Start Tailscale (or enter a https://*.ts.net URL) to unlock QR pairing.'}
                </div>
                {isRestartGated && canRestartDesktop ? (
                  <button
                    type="button"
                    disabled={restartingApp}
                    onClick={() => void handleRestartApp()}
                    className="mt-0.5 px-2.5 py-1 rounded font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-50"
                    style={{ backgroundColor: 'var(--accent-primary)', color: '#090a0d' }}
                  >
                    {restartingApp ? 'RESTARTING...' : 'RESTART NOW'}
                  </button>
                ) : null}
              </div>
            ) : isExpired ? (
              <button
                type="button"
                onClick={() => void generateSession()}
                className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-black/50 text-white font-mono-tech text-[10.5px] font-semibold cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Code Expired — Regenerate</span>
              </button>
            ) : null}
          </div>
          {session && (
            <div className="font-mono-tech text-[9.5px] text-center" style={{ color: 'var(--text-muted)' }}>
              {session.hostName} · v{session.daemonVersion}
            </div>
          )}
        </div>

        <div className="space-y-3 min-w-0">
          {/* 6-character manual pairing code */}
          <div
            className="p-2.5 border control-radius space-y-1"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                6-CHARACTER MANUAL CODE
              </span>
              {session?.manualCode && (
                <button
                  type="button"
                  onClick={() => void handleCopy(session.manualCode, 'manual', 'manual pairing code')}
                  className="inline-flex items-center gap-1 font-mono-tech text-[9.5px] cursor-pointer"
                  style={{ color: 'var(--accent-primary)' }}
                >
                  {copiedKey === 'manual' ? (
                    <>
                      <Check className="w-3 h-3" /> COPIED
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" /> COPY
                    </>
                  )}
                </button>
              )}
            </div>
            <div
              data-testid="pairing-manual-code"
              className="font-mono-tech text-xl font-bold tracking-[0.22em]"
              style={{ color: isExpired ? 'var(--text-muted)' : 'var(--text-primary)' }}
            >
              {session?.manualCode ? formatManualCodeDisplay(session.manualCode) : '--- ---'}
            </div>
          </div>

          {/* Copyable Host URLs */}
          <div className="space-y-1.5">
            <div className="font-mono-tech text-[9.5px] flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
              <Link2 className="w-3 h-3" />
              CANDIDATE HOST URLS
            </div>
            {session && session.urls.length > 0 ? (
              <div className="space-y-1">
                {session.urls.map((url, idx) => {
                  const key = `url-${idx}`;
                  return (
                    <div
                      key={url}
                      className="flex items-center gap-1.5 px-2 py-1 border control-radius"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
                    >
                      <code
                        className="flex-1 min-w-0 truncate font-mono-tech text-[10.5px]"
                        style={{ color: 'var(--text-secondary)' }}
                        title={url}
                      >
                        {url}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopy(url, key, 'host URL')}
                        className="p-1 cursor-pointer shrink-0"
                        style={{ color: copiedKey === key ? 'var(--status-success)' : 'var(--accent-primary)' }}
                        title="Copy URL"
                        aria-label={`Copy ${url}`}
                      >
                        {copiedKey === key ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                {loadingSession ? 'Detecting Tailscale interface...' : 'No URLs reported by daemon.'}
              </div>
            )}
          </div>

          {/* Pairing URI Copy */}
          {session?.qrPayload && (
            <button
              type="button"
              onClick={() => void handleCopy(session.qrPayload, 'qr-uri', 'pairing link')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            >
              {copiedKey === 'qr-uri' ? (
                <Check className="w-3 h-3" style={{ color: 'var(--status-success)' }} />
              ) : (
                <Copy className="w-3 h-3" />
              )}
              <span>{copiedKey === 'qr-uri' ? 'COPIED PAIRING URI' : 'COPY PAIRING URI'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Paired Devices List */}
      <div className="pt-3 border-t space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center justify-between gap-2">
          <div className="font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
            PAIRED DEVICES ({activeDevices.length})
          </div>
          <button
            type="button"
            disabled={loadingDevices}
            onClick={() => void loadDevices()}
            className="inline-flex items-center gap-1 font-mono-tech text-[9.5px] cursor-pointer disabled:opacity-40"
            style={{ color: 'var(--text-muted)' }}
          >
            <RefreshCw className={`w-3 h-3 ${loadingDevices ? 'animate-spin' : ''}`} />
            REFRESH
          </button>
        </div>

        {activeDevices.length === 0 ? (
          <div
            className="px-3 py-2.5 border control-radius font-mono-tech text-[10px]"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            No mobile devices paired yet. Each paired device receives a unique revocable token.
          </div>
        ) : (
          <div className="space-y-1.5">
            {activeDevices.map((device) => (
              <div
                key={device.id}
                data-testid={`paired-device-${device.id}`}
                className="flex items-center justify-between gap-2 px-3 py-2 border control-radius"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="min-w-0 flex items-center gap-2.5">
                  <Smartphone className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-success)' }} />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[11.5px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                        {device.deviceName}
                      </span>
                      <span
                        className="px-1.5 py-0.5 border rounded font-mono-tech text-[8.5px] uppercase"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-muted)',
                        }}
                      >
                        {device.platform} · v{device.appVersion}
                      </span>
                    </div>
                    <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                      Paired {formatRelativeTime(device.createdAt)} · Last seen {formatRelativeTime(device.lastSeenAt)}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={revokingId === device.id}
                  onClick={() => void handleRevoke(device)}
                  className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40 shrink-0"
                  style={{
                    borderColor: 'var(--status-danger)',
                    color: 'var(--status-danger)',
                    backgroundColor: 'var(--status-danger-bg)',
                  }}
                >
                  <Trash2 className="w-3 h-3" />
                  {revokingId === device.id ? 'REVOKING...' : 'REVOKE'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
