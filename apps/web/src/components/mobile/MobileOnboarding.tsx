import { useEffect, useState } from 'react';
import { APP_VERSION, type AuthStatusResponse, type PairingSessionPayload } from '@command-center/shared';
import {
  ArrowLeft,
  CheckCircle2,
  ClipboardPaste,
  KeyRound,
  Loader2,
  QrCode,
  Radio,
  Server,
  ShieldCheck,
  Wifi,
  X,
} from 'lucide-react';
import { api, isAllowedHostUrl, normalizeHostBaseUrl } from '../../lib/api.js';
import {
  applyActiveHostConnection,
  parsePairingQrPayload,
  probeCandidateUrls,
  upsertHostProfile,
  type HostProfile,
} from '../../lib/hostProfiles.js';
import {
  isNativeAndroid,
  QrScanner,
  readClipboardText,
  SecureHostStore,
  triggerHaptic,
} from '../../lib/mobileBridge.js';

interface MobileOnboardingProps {
  onPaired: (profile: HostProfile) => void;
  onCancel?: () => void;
  initialQrPayload?: string | null;
}

interface VerifiedPreview {
  url: string;
  hostName: string;
  daemonVersion?: string;
  agentCount?: number;
  latencyMs: number;
  status: AuthStatusResponse;
  token: string;
  urls: string[];
  deviceId?: string;
  deviceName?: string;
}

function defaultDeviceLabel(): string {
  if (isNativeAndroid()) return 'Android Phone';
  return 'Mobile Web';
}

export function MobileOnboarding({ onPaired, onCancel, initialQrPayload }: MobileOnboardingProps) {
  const [mode, setMode] = useState<'qr' | 'manual'>('qr');
  const [hostUrl, setHostUrl] = useState('');
  const [authKind, setAuthKind] = useState<'pair_code' | 'bearer'>('pair_code');
  const [pairCode, setPairCode] = useState('');
  const [bearerToken, setBearerToken] = useState('');
  const [deviceName, setDeviceName] = useState(defaultDeviceLabel);
  const [pastePayload, setPastePayload] = useState('');

  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<VerifiedPreview | null>(null);

  const handleParsedSession = async (payload: PairingSessionPayload) => {
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      const probe = await probeCandidateUrls(payload.urls, undefined, 2500);
      if (!probe.bestUrl || !probe.status) {
        throw new Error(
          `Host "${payload.hostName}" is unreachable at ${payload.urls.join(', ')}. Make sure you are on the same Wi-Fi or Tailscale network.`,
        );
      }

      const pairRes = await api.pairWithHost(probe.bestUrl, {
        pairCode: payload.pairCode,
        deviceName: deviceName.trim() || defaultDeviceLabel(),
        platform: isNativeAndroid() ? 'android' : 'web',
        appVersion: APP_VERSION,
      });

      const verifyProbe = await api.probeHostStatus(probe.bestUrl, pairRes.deviceToken, 2500);
      const status = verifyProbe.status ?? probe.status;

      setPreview({
        url: probe.bestUrl,
        urls: Array.from(new Set([probe.bestUrl, ...payload.urls])),
        hostName: pairRes.hostName || payload.hostName,
        daemonVersion: pairRes.daemonVersion || payload.daemonVersion,
        agentCount: status.agentCount,
        latencyMs: verifyProbe.ok ? verifyProbe.latencyMs : (probe.latencyMs ?? 0),
        status,
        token: pairRes.deviceToken,
        deviceId: pairRes.device.id,
        deviceName: pairRes.device.deviceName,
      });
      void triggerHaptic('medium');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!initialQrPayload) return;
    const parsed = parsePairingQrPayload(initialQrPayload);
    if (parsed) {
      void handleParsedSession(parsed);
    } else {
      setError('Invalid pairing link received. Try scanning the QR code again.');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQrPayload]);

  const handleScanNativeQr = async () => {
    setError(null);
    setBusy(true);
    try {
      const scanRes = await QrScanner.scan();
      const parsed = parsePairingQrPayload(scanRes.rawValue);
      if (!parsed) {
        throw new Error('Scanned QR code is not a valid Command Center pairing code.');
      }
      await handleParsedSession(parsed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.toLowerCase().includes('cancel')) {
        setError(msg);
      }
    } finally {
      setBusy(false);
    }
  };

  const handlePastePairingLink = async () => {
    setError(null);
    try {
      const text = (await readClipboardText()).trim();
      if (!text) {
        setError('Clipboard is empty.');
        return;
      }
      setPastePayload(text);
      const parsed = parsePairingQrPayload(text);
      if (!parsed) {
        setError('Clipboard text is not a valid commandcenter://pair link or QR payload.');
        return;
      }
      await handleParsedSession(parsed);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleManualConnectAndTest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setPreview(null);

    const normalized = normalizeHostBaseUrl(hostUrl);
    if (!normalized) {
      setError('Enter your host URL (for example http://192.168.1.42:4310 or https://my-pc.tailnet.ts.net).');
      return;
    }

    const urlCheck = isNativeAndroid()
      ? await SecureHostStore.validateHostUrl({ url: normalized })
      : isAllowedHostUrl(normalized);
    if (!urlCheck.ok) {
      setError(urlCheck.reason || 'Host URL is not allowed.');
      return;
    }

    setTesting(true);
    try {
      const initialProbe = await api.probeHostStatus(
        normalized,
        authKind === 'bearer' ? bearerToken.trim() || undefined : undefined,
        2500,
      );
      if (!initialProbe.ok || !initialProbe.status) {
        throw new Error(`Could not reach ${normalized}. Check the address, port, and Wi-Fi / Tailscale connection.`);
      }

      if (authKind === 'pair_code') {
        const cleanCode = pairCode.trim().toUpperCase();
        if (cleanCode.length < 4) {
          setError('Enter the 6-character pairing code shown on your desktop host.');
          return;
        }
        const pairRes = await api.pairWithHost(normalized, {
          pairCode: cleanCode,
          deviceName: deviceName.trim() || defaultDeviceLabel(),
          platform: isNativeAndroid() ? 'android' : 'web',
          appVersion: APP_VERSION,
        });
        const verifyProbe = await api.probeHostStatus(normalized, pairRes.deviceToken, 2500);
        const status = verifyProbe.status ?? initialProbe.status;
        setPreview({
          url: normalized,
          urls: [normalized],
          hostName: pairRes.hostName || status.hostName || normalized,
          daemonVersion: pairRes.daemonVersion || status.daemonVersion,
          agentCount: status.agentCount,
          latencyMs: verifyProbe.ok ? verifyProbe.latencyMs : initialProbe.latencyMs,
          status,
          token: pairRes.deviceToken,
          deviceId: pairRes.device.id,
          deviceName: pairRes.device.deviceName,
        });
        void triggerHaptic('medium');
      } else {
        const tok = bearerToken.trim();
        if (initialProbe.status.remoteAuthEnabled && !initialProbe.status.authenticated) {
          throw new Error('Bearer token was rejected by the host. Double-check the token in Settings → Vault & Security.');
        }
        setPreview({
          url: normalized,
          urls: [normalized],
          hostName: initialProbe.status.hostName || new URL(normalized).hostname,
          daemonVersion: initialProbe.status.daemonVersion,
          agentCount: initialProbe.status.agentCount,
          latencyMs: initialProbe.latencyMs,
          status: initialProbe.status,
          token: tok,
        });
        void triggerHaptic('medium');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const handleEnterWorkspace = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      const now = new Date().toISOString();
      const profile: HostProfile = {
        id: `host-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        hostName: preview.hostName,
        urls: preview.urls,
        activeUrl: preview.url,
        token: preview.token,
        deviceId: preview.deviceId,
        deviceName: preview.deviceName,
        daemonVersion: preview.daemonVersion,
        lastConnectedAt: now,
        lastLatencyMs: preview.latencyMs,
        createdAt: now,
      };
      applyActiveHostConnection(profile.activeUrl, profile.token);
      await upsertHostProfile(profile, true);
      void triggerHaptic('light');
      onPaired(profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="min-h-dvh flex flex-col cc-safe-top cc-safe-bottom cc-safe-x overflow-y-auto"
      style={{
        backgroundColor: 'var(--bg-base, #090a0d)',
        color: 'var(--text-primary, #f4f5f7)',
      }}
    >
      {/* Header */}
      <header className="shrink-0 flex items-center justify-between px-4 py-3 min-h-[52px]">
        <div className="flex items-center gap-2.5">
          {onCancel && (
            <button
              type="button"
              aria-label="Back"
              onClick={onCancel}
              className="w-10 h-10 rounded-xl flex items-center justify-center cursor-pointer cc-hover-surface"
              style={{ color: 'var(--text-secondary)' }}
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          )}
          <div className="flex items-center gap-2">
            <span
              className="w-7 h-7 rounded-lg flex items-center justify-center border"
              style={{
                backgroundColor: 'var(--accent-bg)',
                borderColor: 'color-mix(in srgb, var(--accent-primary) 35%, transparent)',
                color: 'var(--accent-primary)',
              }}
            >
              <Radio className="w-4 h-4" />
            </span>
            <span className="text-[14px] font-semibold tracking-[-0.015em]">Command Center</span>
          </div>
        </div>
        {onCancel && (
          <button
            type="button"
            aria-label="Close onboarding"
            onClick={onCancel}
            className="w-10 h-10 rounded-xl flex items-center justify-center cursor-pointer cc-hover-surface"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </header>

      <main className="flex-1 flex flex-col justify-center w-full max-w-md mx-auto px-5 py-4 space-y-5">
        <div className="space-y-1.5">
          <h1 className="text-[22px] font-semibold tracking-[-0.025em]">
            {onCancel ? 'Add Host Connection' : 'Pair with your host'}
          </h1>
          <p className="text-[13.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            Connect securely over LAN Wi-Fi or Tailscale. Credentials are stored in hardware-backed encrypted storage.
          </p>
        </div>

        {/* Mode Switcher */}
        <div
          className="grid grid-cols-2 p-1 rounded-xl border"
          style={{
            backgroundColor: 'var(--bg-panel)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <button
            type="button"
            onClick={() => {
              setMode('qr');
              setError(null);
            }}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] rounded-lg text-[13px] font-medium cursor-pointer transition-colors"
            style={{
              backgroundColor: mode === 'qr' ? 'var(--bg-elevated)' : 'transparent',
              color: mode === 'qr' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
          >
            <QrCode className="w-4 h-4" />
            Scan QR Code
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('manual');
              setError(null);
            }}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] rounded-lg text-[13px] font-medium cursor-pointer transition-colors"
            style={{
              backgroundColor: mode === 'manual' ? 'var(--bg-elevated)' : 'transparent',
              color: mode === 'manual' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
          >
            <KeyRound className="w-4 h-4" />
            Manual Connect
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-xl border p-3 text-[12.5px] leading-snug"
            style={{
              backgroundColor: 'var(--status-danger-bg)',
              borderColor: 'rgba(244, 63, 94, 0.35)',
              color: 'var(--status-danger-text)',
            }}
          >
            {error}
          </div>
        )}

        {/* Live Verified Connection Test Card */}
        {preview && (
          <div
            className="rounded-2xl border p-4 space-y-3 cc-modal-in"
            style={{
              backgroundColor: 'var(--status-success-bg)',
              borderColor: 'rgba(52, 211, 153, 0.35)',
            }}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <CheckCircle2 className="w-5 h-5 shrink-0" style={{ color: 'var(--status-success)' }} />
                <div className="min-w-0">
                  <div className="text-[14px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                    {preview.hostName}
                  </div>
                  <div className="text-[11px] font-mono-tech truncate" style={{ color: 'var(--text-secondary)' }}>
                    {preview.url}
                  </div>
                </div>
              </div>
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono-tech tabular-nums shrink-0"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  color: 'var(--status-success)',
                }}
              >
                <Wifi className="w-3 h-3" />
                {preview.latencyMs}ms
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 text-[12px]">
              <div
                className="rounded-lg px-3 py-2 border"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  Agents Ready
                </div>
                <div className="text-[14px] font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
                  {typeof preview.agentCount === 'number' ? preview.agentCount : '—'}
                </div>
              </div>
              <div
                className="rounded-lg px-3 py-2 border"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  Daemon
                </div>
                <div className="text-[14px] font-semibold font-mono-tech truncate" style={{ color: 'var(--text-primary)' }}>
                  {preview.daemonVersion ? `v${preview.daemonVersion}` : 'Ready'}
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleEnterWorkspace()}
              className="w-full min-h-[48px] rounded-xl text-[14px] font-semibold cursor-pointer active:scale-[0.98] transition-transform disabled:opacity-50"
              style={{
                backgroundColor: 'var(--status-success)',
                color: '#090a0d',
              }}
            >
              {busy ? 'Opening Workspace…' : 'Enter Workspace'}
            </button>
          </div>
        )}

        {/* QR Mode */}
        {mode === 'qr' && !preview && (
          <div
            className="rounded-2xl border p-5 space-y-4"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex flex-col items-center text-center space-y-2 py-2">
              <div
                className="w-16 h-16 rounded-2xl border flex items-center justify-center"
                style={{
                  backgroundColor: 'var(--accent-bg)',
                  borderColor: 'color-mix(in srgb, var(--accent-primary) 30%, transparent)',
                  color: 'var(--accent-primary)',
                }}
              >
                <QrCode className="w-8 h-8" />
              </div>
              <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                On your desktop Command Center, open <strong>Settings → Security → Pair Mobile Device</strong> and scan the QR code.
              </p>
            </div>

            <div className="space-y-2">
              <label className="block text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                Device Name
              </label>
              <input
                type="text"
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="Galaxy Fold 6"
                className="w-full min-h-[46px] px-3 rounded-xl border text-[14px] outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleScanNativeQr()}
              className="w-full min-h-[50px] rounded-xl text-[14px] font-semibold inline-flex items-center justify-center gap-2 cursor-pointer active:scale-[0.98] transition-transform disabled:opacity-50"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#090a0d',
              }}
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <QrCode className="w-4 h-4" />}
              {isNativeAndroid() ? 'Scan Host QR Code' : 'Scan QR (Android App)'}
            </button>

            <div className="flex items-center gap-2">
              <div className="flex-1 h-px" style={{ backgroundColor: 'var(--border-subtle)' }} />
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                or paste pairing link
              </span>
              <div className="flex-1 h-px" style={{ backgroundColor: 'var(--border-subtle)' }} />
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={pastePayload}
                onChange={(e) => setPastePayload(e.target.value)}
                placeholder="commandcenter://pair?v=1&data=..."
                className="flex-1 min-w-0 min-h-[46px] px-3 rounded-xl border font-mono-tech text-[12px] outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
              <button
                type="button"
                aria-label="Paste pairing link"
                onClick={() => void handlePastePairingLink()}
                className="w-12 min-h-[46px] rounded-xl border flex items-center justify-center shrink-0 cursor-pointer cc-hover-surface"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                <ClipboardPaste className="w-4 h-4" />
              </button>
            </div>

            {pastePayload.trim().length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const parsed = parsePairingQrPayload(pastePayload);
                  if (!parsed) {
                    setError('Invalid pairing link or base64 payload.');
                    return;
                  }
                  void handleParsedSession(parsed);
                }}
                className="w-full min-h-[46px] rounded-xl border text-[13px] font-medium cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                Verify &amp; Pair Link
              </button>
            )}
          </div>
        )}

        {/* Manual Connect Mode */}
        {mode === 'manual' && !preview && (
          <form
            onSubmit={(e) => void handleManualConnectAndTest(e)}
            className="rounded-2xl border p-5 space-y-4"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="space-y-1.5">
              <label className="block text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                Host URL (LAN or Tailscale)
              </label>
              <div className="relative">
                <Server
                  className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2"
                  style={{ color: 'var(--text-muted)' }}
                />
                <input
                  type="url"
                  required
                  value={hostUrl}
                  onChange={(e) => setHostUrl(e.target.value)}
                  placeholder="http://192.168.1.42:4310"
                  className="w-full min-h-[48px] pl-9 pr-3 rounded-xl border font-mono-tech text-[13px] outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setAuthKind('pair_code')}
                className="min-h-[40px] rounded-lg border text-[12px] font-medium cursor-pointer"
                style={{
                  backgroundColor: authKind === 'pair_code' ? 'var(--accent-bg)' : 'var(--bg-input)',
                  borderColor:
                    authKind === 'pair_code'
                      ? 'color-mix(in srgb, var(--accent-primary) 40%, transparent)'
                      : 'var(--border-subtle)',
                  color: authKind === 'pair_code' ? 'var(--accent-primary)' : 'var(--text-secondary)',
                }}
              >
                6-Char Pair Code
              </button>
              <button
                type="button"
                onClick={() => setAuthKind('bearer')}
                className="min-h-[40px] rounded-lg border text-[12px] font-medium cursor-pointer"
                style={{
                  backgroundColor: authKind === 'bearer' ? 'var(--accent-bg)' : 'var(--bg-input)',
                  borderColor:
                    authKind === 'bearer'
                      ? 'color-mix(in srgb, var(--accent-primary) 40%, transparent)'
                      : 'var(--border-subtle)',
                  color: authKind === 'bearer' ? 'var(--accent-primary)' : 'var(--text-secondary)',
                }}
              >
                Bearer Token
              </button>
            </div>

            {authKind === 'pair_code' ? (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <label className="block text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    Pairing Code
                  </label>
                  <input
                    type="text"
                    required
                    value={pairCode}
                    onChange={(e) => setPairCode(e.target.value.toUpperCase())}
                    placeholder="A7K9M2"
                    maxLength={64}
                    className="w-full min-h-[48px] px-3 rounded-xl border font-mono-tech text-[16px] tracking-[0.2em] text-center uppercase outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    Device Name
                  </label>
                  <input
                    type="text"
                    value={deviceName}
                    onChange={(e) => setDeviceName(e.target.value)}
                    placeholder="Galaxy Fold 6"
                    className="w-full min-h-[46px] px-3 rounded-xl border text-[14px] outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                <label className="block text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Bearer Token (optional if remote auth disabled)
                </label>
                <input
                  type="password"
                  value={bearerToken}
                  onChange={(e) => setBearerToken(e.target.value)}
                  placeholder="cc_... or ccdev_..."
                  className="w-full min-h-[48px] px-3 rounded-xl border font-mono-tech text-[13px] outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            )}

            <button
              type="submit"
              disabled={testing}
              className="w-full min-h-[50px] rounded-xl text-[14px] font-semibold inline-flex items-center justify-center gap-2 cursor-pointer active:scale-[0.98] transition-transform disabled:opacity-50"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#090a0d',
              }}
            >
              {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wifi className="w-4 h-4" />}
              Test Connection &amp; Verify
            </button>
          </form>
        )}

        <div className="flex items-center justify-center gap-1.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
          <ShieldCheck className="w-3.5 h-3.5" />
          <span>Public HTTP blocked · LAN, Tailscale &amp; HTTPS only</span>
        </div>
      </main>
    </div>
  );
}
