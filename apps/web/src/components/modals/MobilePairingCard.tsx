import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  CloudflareTunnelStatus,
  PairedDeviceRecord,
  PairingSessionResponse,
  RemoteAccessSettings,
  TunnelMode,
} from '@command-center/shared';
import {
  AlertTriangle,
  Check,
  Cloud,
  Copy,
  Globe,
  KeyRound,
  Link2,
  Play,
  RefreshCw,
  RotateCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Square,
  Trash2,
  Wifi,
} from 'lucide-react';
import { api, setAuthToken } from '../../lib/api.js';
import { renderQrSvg } from '../../lib/qrEncoder.js';
import type { FirewallPortStatus } from '../../types/desktop.js';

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
  const [enablingLan, setEnablingLan] = useState(false);
  const [restartingApp, setRestartingApp] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Windows Defender Firewall & NIC profile status (desktop app only)
  const [firewallStatus, setFirewallStatus] = useState<FirewallPortStatus | null>(null);
  const [loadingFirewall, setLoadingFirewall] = useState(false);
  const [allowingFirewall, setAllowingFirewall] = useState(false);

  // Managed Cloudflare Tunnel (cloudflared)
  const [tunnel, setTunnel] = useState<CloudflareTunnelStatus | null>(null);
  const [loadingTunnel, setLoadingTunnel] = useState(false);
  const [tunnelBusy, setTunnelBusy] = useState(false);
  const [tunnelMode, setTunnelMode] = useState<TunnelMode>('quick');
  const [namedHostnameInput, setNamedHostnameInput] = useState('');
  const [namedTokenInput, setNamedTokenInput] = useState('');

  const remoteAccess = remoteAccessProp !== undefined ? remoteAccessProp : localRemoteAccess;
  const activePort = remoteAccess?.port ?? 4040;
  const canManageFirewall =
    typeof window.commandCenterDesktop?.getFirewallPortStatus === 'function' &&
    typeof window.commandCenterDesktop?.allowFirewallPort === 'function';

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

  const generateSession = useCallback(
    async (publicUrlOverride?: string) => {
      setLoadingSession(true);
      setLocalError(null);
      try {
        const trimmed = (publicUrlOverride ?? customPublicUrl).trim();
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

  const loadFirewallStatus = useCallback(async (portToCheck: number) => {
    if (!window.commandCenterDesktop?.getFirewallPortStatus) return;
    setLoadingFirewall(true);
    try {
      const status = await window.commandCenterDesktop.getFirewallPortStatus(portToCheck);
      setFirewallStatus(status);
    } catch {
      // ignore desktop bridge probe failure
    } finally {
      setLoadingFirewall(false);
    }
  }, []);

  const loadTunnelStatus = useCallback(async (refreshBinary = false) => {
    setLoadingTunnel(true);
    try {
      const status = await api.getCloudflareTunnelStatus(refreshBinary);
      setTunnel(status);
      if (status.namedHostname) {
        setNamedHostnameInput((prev) => (prev.trim() ? prev : status.namedHostname ?? ''));
      }
      if (status.mode) {
        setTunnelMode(status.mode);
      }
    } catch {
      // ignore if tunnel route unavailable on older daemon
    } finally {
      setLoadingTunnel(false);
    }
  }, []);

  useEffect(() => {
    void generateSession('');
    void loadDevices();
    void loadTunnelStatus(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!canManageFirewall) return;
    void loadFirewallStatus(activePort);
  }, [canManageFirewall, activePort, loadFirewallStatus]);

  useEffect(() => {
    // Re-sync tunnel status whenever remote auth toggles (disabling remote auth stops any active tunnel)
    if (remoteAccess === null) return;
    void loadTunnelStatus(false);
  }, [remoteAccess?.enabled, loadTunnelStatus]);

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

  const activeDevices = devices.filter((d) => !d.revokedAt);

  const hasCustomHttpsUrl = /^https:\/\//i.test(customPublicUrl.trim());
  const hasActiveTunnelUrl = Boolean(
    tunnel?.state === 'running' && tunnel.publicUrl && /^https:\/\//i.test(tunnel.publicUrl),
  );
  const showLoopbackWarning = Boolean(
    remoteAccess &&
      remoteAccess.host === '127.0.0.1' &&
      !remoteAccess.restartRequired &&
      !hasCustomHttpsUrl &&
      !hasActiveTunnelUrl,
  );
  const isRestartGated = Boolean(remoteAccess?.restartRequired);
  const isLoopbackGated = Boolean(
    remoteAccess &&
      remoteAccess.host === '127.0.0.1' &&
      !hasCustomHttpsUrl &&
      !hasActiveTunnelUrl,
  );
  const isQrGated = isRestartGated || isLoopbackGated;
  const canRestartDesktop = typeof window.commandCenterDesktop?.restartApp === 'function';

  const handleAllowFirewallPort = async () => {
    if (!window.commandCenterDesktop?.allowFirewallPort) return;
    setAllowingFirewall(true);
    setLocalError(null);
    try {
      const result = await window.commandCenterDesktop.allowFirewallPort(activePort);
      if (result.status) {
        setFirewallStatus(result.status);
      } else {
        await loadFirewallStatus(activePort);
      }
      if (result.ok) {
        onNotice?.(result.message);
      } else if (result.cancelled) {
        onNotice?.(result.message);
      } else {
        setLocalError(result.message);
        onError?.(result.message);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setAllowingFirewall(false);
    }
  };

  const handleSaveNamedTunnelConfig = async () => {
    setTunnelBusy(true);
    setLocalError(null);
    try {
      const next = await api.updateCloudflareTunnelConfig({
        hostname: namedHostnameInput.trim() || null,
        ...(namedTokenInput.trim() ? { token: namedTokenInput.trim() } : {}),
      });
      setTunnel(next);
      setNamedHostnameInput(next.namedHostname ?? '');
      setNamedTokenInput('');
      onNotice?.('Saved Cloudflare Named Tunnel configuration (token encrypted in host Vault).');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setTunnelBusy(false);
    }
  };

  const handleClearNamedTunnelToken = async () => {
    setTunnelBusy(true);
    setLocalError(null);
    try {
      const next = await api.updateCloudflareTunnelConfig({ token: null });
      setTunnel(next);
      setNamedTokenInput('');
      onNotice?.('Cleared Cloudflare Tunnel token from host Vault.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setTunnelBusy(false);
    }
  };

  const handleStartTunnel = async () => {
    setTunnelBusy(true);
    setLocalError(null);
    try {
      const next = await api.startCloudflareTunnel(
        tunnelMode === 'quick'
          ? { mode: 'quick' }
          : {
              mode: 'named',
              hostname: namedHostnameInput.trim() || undefined,
              token: namedTokenInput.trim() || undefined,
            },
      );
      setTunnel(next);
      if (next.namedHostname) setNamedHostnameInput(next.namedHostname);
      setNamedTokenInput('');
      await generateSession();
      onNotice?.(
        next.publicUrl
          ? `Cloudflare Tunnel active at ${next.publicUrl} and added to QR pairing URLs.`
          : 'Cloudflare Tunnel started.',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLocalError(msg);
      onError?.(msg);
      await loadTunnelStatus(false);
    } finally {
      setTunnelBusy(false);
    }
  };

  const handleStopTunnel = async () => {
    setTunnelBusy(true);
    setLocalError(null);
    try {
      const next = await api.stopCloudflareTunnel();
      setTunnel(next);
      await generateSession();
      onNotice?.('Cloudflare Tunnel stopped.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setTunnelBusy(false);
    }
  };

  const handleEnableLanAccess = async () => {
    setEnablingLan(true);
    setLocalError(null);
    try {
      const res = await api.updateRemoteAccess({ enabled: true, lanListen: true });
      setLocalRemoteAccess(res.settings);
      onRemoteAccessUpdated?.(res.settings);
      if (res.generatedToken) {
        setAuthToken(res.generatedToken);
      }
      await generateSession();
      onNotice?.(
        res.settings.restartRequired
          ? `LAN access & remote auth enabled. Restart Command Center to bind 0.0.0.0:${res.settings.port}. If Windows Defender Firewall prompts, allow TCP port ${res.settings.port} on Private networks.`
          : `LAN access & remote auth enabled on 0.0.0.0:${res.settings.port}. If Windows Defender Firewall prompts, allow TCP port ${res.settings.port} on Private networks.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setEnablingLan(false);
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
              PAIR MOBILE DEVICE
            </div>
            <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
              Scan from the Command Center Android app to issue a revocable per-device token.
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
          <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
          <span>{localError}</span>
        </div>
      )}

      {showLoopbackWarning && remoteAccess && (
        <div
          data-testid="lan-access-callout"
          className="p-3 border control-radius space-y-2"
          style={{
            backgroundColor: 'var(--status-warning-bg)',
            borderColor: 'var(--status-warning-border)',
            color: 'var(--status-warning-text)',
          }}
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-1 min-w-0 flex-1">
              <div className="font-mono-tech text-[10.5px] font-semibold tracking-wider">
                LOOPBACK ONLY ({remoteAccess.host}:{remoteAccess.port})
              </div>
              <p className="text-[11px] leading-snug">
                Command Center is currently listening on <code>127.0.0.1</code> only — reachable on
                this PC or via Tailscale Serve, not directly over LAN Wi-Fi.
              </p>
              {remoteAccess.lanListen && (
                <p className="text-[10.5px] opacity-90">
                  If Windows Defender Firewall prompts, allow TCP port{' '}
                  <strong>{remoteAccess.port}</strong> on <strong>Private</strong> networks.
                </p>
              )}
            </div>
          </div>
          {!remoteAccess.lanListen && (
            <div className="flex items-center gap-2 flex-wrap pl-6">
              <button
                type="button"
                disabled={enablingLan}
                onClick={() => void handleEnableLanAccess()}
                data-testid="enable-lan-access-btn"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--accent-primary)',
                  borderColor: 'var(--accent-primary)',
                  color: '#090a0d',
                }}
              >
                <Wifi className={`w-3.5 h-3.5 ${enablingLan ? 'animate-pulse' : ''}`} />
                {enablingLan ? 'ENABLING...' : 'ENABLE LAN ACCESS & REMOTE AUTH'}
              </button>
              <span className="text-[10px] opacity-90">
                Allow TCP port {remoteAccess.port} on <strong>Private</strong> networks if Windows
                Defender Firewall prompts.
              </span>
            </div>
          )}
        </div>
      )}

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
              {remoteAccess.lanListen && (
                <div className="text-[10px] opacity-90 mt-0.5">
                  Allow TCP port <strong>{remoteAccess.port}</strong> on <strong>Private</strong>{' '}
                  networks if Windows Defender Firewall prompts.
                </div>
              )}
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
              {restartingApp ? 'RESTARTING...' : 'RESTART TO APPLY LAN ACCESS'}
            </button>
          )}
        </div>
      )}

      {/* Windows Defender Firewall & Network Profile Status (Desktop Windows only) */}
      {canManageFirewall && firewallStatus?.supported && (
        <div
          data-testid="windows-firewall-panel"
          className="p-3 border control-radius space-y-2"
          style={{
            backgroundColor: 'var(--bg-input)',
            borderColor:
              firewallStatus.ruleEnabled && !firewallStatus.hasPublicProfile
                ? 'var(--border-subtle)'
                : 'var(--status-warning-border)',
          }}
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 min-w-0">
              {firewallStatus.ruleEnabled ? (
                <ShieldCheck className="w-4 h-4 shrink-0" style={{ color: 'var(--status-success)' }} />
              ) : (
                <Shield className="w-4 h-4 shrink-0" style={{ color: 'var(--status-warning-text)' }} />
              )}
              <div className="min-w-0">
                <div
                  className="font-mono-tech text-[10px] font-semibold tracking-wider"
                  style={{ color: 'var(--text-primary)' }}
                >
                  WINDOWS DEFENDER FIREWALL · TCP PORT {firewallStatus.port}
                </div>
                <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  {firewallStatus.ruleEnabled
                    ? `Inbound rule active (${firewallStatus.matchingRuleNames.slice(0, 2).join(', ') || `TCP ${firewallStatus.port}`}).`
                    : `No enabled inbound TCP ${firewallStatus.port} allow rule found — phones on the same Wi-Fi may time out until allowed.`}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={loadingFirewall || allowingFirewall}
                onClick={() => void loadFirewallStatus(activePort)}
                className="p-1.5 border control-radius cursor-pointer disabled:opacity-40"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                title="Re-check Windows Firewall status"
                aria-label="Re-check Windows Firewall status"
              >
                <RefreshCw className={`w-3 h-3 ${loadingFirewall ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                disabled={allowingFirewall}
                onClick={() => void handleAllowFirewallPort()}
                data-testid="allow-firewall-port-btn"
                className="inline-flex items-center gap-1.5 px-2.5 py-1 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-50"
                style={{
                  backgroundColor: firewallStatus.ruleEnabled ? 'var(--bg-elevated)' : 'var(--accent-primary)',
                  borderColor: firewallStatus.ruleEnabled ? 'var(--border-default)' : 'var(--accent-primary)',
                  color: firewallStatus.ruleEnabled ? 'var(--text-secondary)' : '#090a0d',
                }}
              >
                <Shield className="w-3 h-3" />
                {allowingFirewall
                  ? 'REQUESTING UAC...'
                  : firewallStatus.ruleEnabled
                    ? `RE-APPLY PORT ${firewallStatus.port} RULE`
                    : `ALLOW PORT ${firewallStatus.port} IN WINDOWS FIREWALL`}
              </button>
            </div>
          </div>

          {firewallStatus.networkProfiles.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap pl-6">
              {firewallStatus.networkProfiles.map((prof, idx) => {
                const isPub = prof.networkCategory === 'Public';
                return (
                  <span
                    key={`${prof.interfaceAlias}-${idx}`}
                    className="px-1.5 py-0.5 border rounded font-mono-tech text-[9px]"
                    style={{
                      backgroundColor: isPub ? 'var(--status-warning-bg)' : 'var(--bg-elevated)',
                      borderColor: isPub ? 'var(--status-warning-border)' : 'var(--border-subtle)',
                      color: isPub ? 'var(--status-warning-text)' : 'var(--text-secondary)',
                    }}
                  >
                    {prof.interfaceAlias}: {prof.networkCategory}
                  </span>
                );
              })}
            </div>
          )}

          {firewallStatus.hasPublicProfile && (
            <div
              data-testid="public-network-profile-hint"
              className="pl-6 text-[10.5px] leading-snug"
              style={{ color: 'var(--status-warning-text)' }}
            >
              Public network profile detected on{' '}
              <strong>
                {firewallStatus.networkProfiles
                  .filter((p) => p.networkCategory === 'Public')
                  .map((p) => p.interfaceAlias)
                  .join(', ')}
              </strong>
              . The Private-network firewall rule will not apply to a Public adapter — switch your
              home Wi-Fi/Ethernet profile to <strong>Private</strong> in Windows Settings → Network
              &amp; internet for same-Wi-Fi pairing, or use Cloudflare Tunnel / Tailscale below.
            </div>
          )}
        </div>
      )}

      {/* Optional Custom Public / Tailscale URL */}
      <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-end">
        <label className="flex-1 space-y-1">
          <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
            CUSTOM PUBLIC / TAILSCALE URL (OPTIONAL)
          </span>
          <input
            type="url"
            value={customPublicUrl}
            onChange={(e) => setCustomPublicUrl(e.target.value)}
            placeholder="https://my-host.tail12345.ts.net"
            data-testid="pairing-custom-url-input"
            className="w-full px-2.5 py-1.5 border control-radius font-mono-tech text-[11px] outline-none"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
        </label>
        <button
          type="button"
          disabled={loadingSession}
          onClick={() => void generateSession(customPublicUrl)}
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
                  {isRestartGated ? 'RESTART REQUIRED' : 'LOOPBACK ONLY (127.0.0.1)'}
                </div>
                <div className="text-[10px] leading-snug opacity-90">
                  {isRestartGated
                    ? `Restart to bind ${remoteAccess?.configuredHost}:${activePort} before scanning.`
                    : 'Enable LAN access, start a Cloudflare Tunnel, or enter an HTTPS URL to unlock QR pairing.'}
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
                ) : !isRestartGated && remoteAccess && !remoteAccess.lanListen ? (
                  <button
                    type="button"
                    disabled={enablingLan}
                    onClick={() => void handleEnableLanAccess()}
                    className="mt-0.5 px-2.5 py-1 rounded font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-50"
                    style={{ backgroundColor: 'var(--accent-primary)', color: '#090a0d' }}
                  >
                    {enablingLan ? 'ENABLING...' : 'ENABLE LAN ACCESS'}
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
                {loadingSession ? 'Discovering LAN interfaces...' : 'No URLs reported by daemon.'}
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

      {/* Managed Cloudflare Tunnel (Off-LAN / 5G Pairing without Tailscale) */}
      <div
        data-testid="cloudflare-tunnel-panel"
        className="pt-3 border-t space-y-2.5"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Cloud className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
            <div>
              <div
                className="font-mono-tech text-[10px] font-semibold tracking-wider"
                style={{ color: 'var(--text-secondary)' }}
              >
                CLOUDFLARE TUNNEL (OFF-LAN / 5G PAIRING)
              </div>
              <div
                data-testid="pairing-privacy-notice"
                className="text-[10px]"
                style={{ color: 'var(--text-muted)' }}
              >
                Local Wi-Fi: 100% private · Cloudflare Tunnel: TLS via Cloudflare · Tailscale: private mesh VPN
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {tunnel && (
              <span
                data-testid="cloudflare-tunnel-state"
                className="px-2 py-0.5 border control-radius font-mono-tech text-[9.5px] uppercase"
                style={{
                  backgroundColor:
                    tunnel.state === 'running'
                      ? 'var(--status-success-bg)'
                      : tunnel.state === 'error'
                        ? 'var(--status-danger-bg)'
                        : 'var(--bg-input)',
                  borderColor:
                    tunnel.state === 'running'
                      ? 'var(--status-success)'
                      : tunnel.state === 'error'
                        ? 'var(--status-danger)'
                        : 'var(--border-subtle)',
                  color:
                    tunnel.state === 'running'
                      ? 'var(--status-success)'
                      : tunnel.state === 'error'
                        ? 'var(--status-danger-text)'
                        : 'var(--text-muted)',
                }}
              >
                {tunnel.installed ? tunnel.state : 'NOT INSTALLED'}
              </span>
            )}
            <button
              type="button"
              disabled={loadingTunnel || tunnelBusy}
              onClick={() => void loadTunnelStatus(true)}
              className="p-1 border control-radius cursor-pointer disabled:opacity-40"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
              title="Re-detect cloudflared"
              aria-label="Re-detect cloudflared"
            >
              <RefreshCw className={`w-3 h-3 ${loadingTunnel ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {tunnel && !tunnel.installed ? (
          <div
            data-testid="cloudflared-missing-notice"
            className="p-2.5 border control-radius space-y-1.5"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              Optional: install <code>cloudflared</code> to pair and connect from cellular (5G) without Tailscale or router port forwarding.
            </div>
            <div className="flex items-center gap-1.5">
              <code
                className="flex-1 min-w-0 truncate px-2 py-1 border control-radius font-mono-tech text-[10.5px]"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                {tunnel.installHint}
              </code>
              <button
                type="button"
                onClick={() => void handleCopy(tunnel.installHint, 'cf-install', 'install command')}
                className="px-2 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer shrink-0"
                style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
              >
                {copiedKey === 'cf-install' ? 'COPIED' : 'COPY'}
              </button>
            </div>
          </div>
        ) : tunnel ? (
          <div
            className="p-3 border control-radius space-y-2.5"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
          >
            {!remoteAccess?.enabled && (
              <div
                className="px-2.5 py-1.5 border control-radius text-[10.5px] flex items-center gap-1.5"
                style={{
                  backgroundColor: 'var(--status-warning-bg)',
                  borderColor: 'var(--status-warning-border)',
                  color: 'var(--status-warning-text)',
                }}
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>
                  Enable <strong>Remote Bearer Auth</strong> first before starting a Cloudflare Tunnel (fail-closed protection).
                </span>
              </div>
            )}

            {tunnel.lastError && (
              <div
                className="px-2.5 py-1.5 border control-radius text-[10.5px]"
                style={{
                  backgroundColor: 'var(--status-danger-bg)',
                  borderColor: 'var(--status-danger)',
                  color: 'var(--status-danger-text)',
                }}
              >
                {tunnel.lastError}
              </div>
            )}

            {/* Mode switcher */}
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="inline-flex border control-radius overflow-hidden" style={{ borderColor: 'var(--border-subtle)' }}>
                <button
                  type="button"
                  disabled={tunnelBusy || tunnel.state === 'running'}
                  onClick={() => setTunnelMode('quick')}
                  className="px-2.5 py-1 font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-50"
                  style={{
                    backgroundColor: tunnelMode === 'quick' ? 'var(--accent-bg)' : 'var(--bg-elevated)',
                    color: tunnelMode === 'quick' ? 'var(--accent-primary)' : 'var(--text-muted)',
                  }}
                >
                  QUICK TUNNEL (ZERO ACCOUNT)
                </button>
                <button
                  type="button"
                  disabled={tunnelBusy || tunnel.state === 'running'}
                  onClick={() => setTunnelMode('named')}
                  className="px-2.5 py-1 font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-50 border-l"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: tunnelMode === 'named' ? 'var(--accent-bg)' : 'var(--bg-elevated)',
                    color: tunnelMode === 'named' ? 'var(--accent-primary)' : 'var(--text-muted)',
                  }}
                >
                  NAMED TUNNEL (STABLE URL)
                </button>
              </div>
              {tunnel.version && (
                <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                  cloudflared {tunnel.version}
                </span>
              )}
            </div>

            {tunnelMode === 'quick' ? (
              <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                Starts a temporary <code>https://*.trycloudflare.com</code> tunnel forwarding to{' '}
                <code>127.0.0.1:{activePort}</code> and automatically adds it to the QR code alongside your LAN IP.
              </div>
            ) : (
              <div className="space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[9px] flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                      <Globe className="w-3 h-3" />
                      STABLE HTTPS HOSTNAME
                    </span>
                    <input
                      type="url"
                      value={namedHostnameInput}
                      onChange={(e) => setNamedHostnameInput(e.target.value)}
                      placeholder="https://cc.example.com"
                      disabled={tunnelBusy || tunnel.state === 'running'}
                      className="w-full px-2 py-1 border control-radius font-mono-tech text-[10.5px] outline-none disabled:opacity-50"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[9px] flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                      <KeyRound className="w-3 h-3" />
                      TUNNEL TOKEN {tunnel.hasStoredToken ? '(STORED IN VAULT)' : '(ENCRYPTED IN VAULT)'}
                    </span>
                    <input
                      type="password"
                      value={namedTokenInput}
                      onChange={(e) => setNamedTokenInput(e.target.value)}
                      placeholder={tunnel.hasStoredToken ? '•••••••••••••••• (leave blank to reuse)' : 'eyJhIjoi...'}
                      disabled={tunnelBusy || tunnel.state === 'running'}
                      className="w-full px-2 py-1 border control-radius font-mono-tech text-[10.5px] outline-none disabled:opacity-50"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </label>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    disabled={tunnelBusy || tunnel.state === 'running'}
                    onClick={() => void handleSaveNamedTunnelConfig()}
                    className="px-2.5 py-1 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    SAVE NAMED CONFIG
                  </button>
                  {tunnel.hasStoredToken && tunnel.state !== 'running' && (
                    <button
                      type="button"
                      disabled={tunnelBusy}
                      onClick={() => void handleClearNamedTunnelToken()}
                      className="px-2 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer disabled:opacity-40"
                      style={{
                        borderColor: 'var(--status-danger)',
                        color: 'var(--status-danger)',
                      }}
                    >
                      CLEAR VAULT TOKEN
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Active public URL */}
            {tunnel.state === 'running' && tunnel.publicUrl && (
              <div
                data-testid="cloudflare-tunnel-url"
                className="flex items-center gap-1.5 px-2.5 py-1.5 border control-radius"
                style={{
                  backgroundColor: 'var(--status-success-bg)',
                  borderColor: 'var(--status-success)',
                }}
              >
                <Globe className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-success)' }} />
                <code
                  className="flex-1 min-w-0 truncate font-mono-tech text-[10.5px]"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {tunnel.publicUrl}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopy(tunnel.publicUrl!, 'cf-url', 'Cloudflare Tunnel URL')}
                  className="inline-flex items-center gap-1 font-mono-tech text-[9.5px] cursor-pointer shrink-0"
                  style={{ color: 'var(--status-success)' }}
                >
                  {copiedKey === 'cf-url' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  {copiedKey === 'cf-url' ? 'COPIED' : 'COPY'}
                </button>
              </div>
            )}

            {/* Start / Stop button */}
            <div className="flex items-center gap-2">
              {tunnel.state === 'running' || tunnel.state === 'starting' ? (
                <button
                  type="button"
                  disabled={tunnelBusy}
                  onClick={() => void handleStopTunnel()}
                  data-testid="stop-cloudflare-tunnel-btn"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40"
                  style={{
                    backgroundColor: 'var(--status-danger-bg)',
                    borderColor: 'var(--status-danger)',
                    color: 'var(--status-danger-text)',
                  }}
                >
                  <Square className="w-3 h-3" />
                  {tunnelBusy ? 'STOPPING...' : 'STOP TUNNEL'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={tunnelBusy || !remoteAccess?.enabled}
                  onClick={() => void handleStartTunnel()}
                  data-testid="start-cloudflare-tunnel-btn"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40"
                  style={{
                    backgroundColor: 'var(--accent-primary)',
                    borderColor: 'var(--accent-primary)',
                    color: '#090a0d',
                  }}
                >
                  <Play className="w-3 h-3" />
                  {tunnelBusy
                    ? 'STARTING...'
                    : tunnelMode === 'quick'
                      ? 'START QUICK TUNNEL'
                      : 'START NAMED TUNNEL'}
                </button>
              )}
            </div>
          </div>
        ) : null}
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
