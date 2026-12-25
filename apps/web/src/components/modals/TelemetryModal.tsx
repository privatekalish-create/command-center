import { useCallback, useEffect, useState } from 'react';
import type { RemoteAccessSettings, TelemetryAnalytics } from '@command-center/shared';
import { BarChart3, Copy, RefreshCw, Shield, X } from 'lucide-react';
import { api, clearAuthToken, setAuthToken } from '../../lib/api.js';

interface TelemetryModalProps {
  open: boolean;
  onClose: () => void;
}

export function TelemetryModal({ open, onClose }: TelemetryModalProps) {
  const [analytics, setAnalytics] = useState<TelemetryAnalytics | null>(null);
  const [remote, setRemote] = useState<RemoteAccessSettings | null>(null);
  const [generatedToken, setGeneratedToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadAll = useCallback(async () => {
    const [a, r] = await Promise.all([api.getAnalytics(), api.getRemoteAccess()]);
    setAnalytics(a);
    setRemote(r);
  }, []);

  useEffect(() => {
    if (!open) return;
    setGeneratedToken(null);
    void loadAll();
  }, [open, loadAll]);

  if (!open) return null;

  const toggleRemote = async (enabled: boolean, rotateToken = false) => {
    setBusy(true);
    try {
      const res = await api.updateRemoteAccess({ enabled, rotateToken });
      setRemote(res.settings);
      if (res.generatedToken) {
        setAuthToken(res.generatedToken);
        setGeneratedToken(res.generatedToken);
      } else if (!res.settings.enabled) {
        clearAuthToken();
        setGeneratedToken(null);
      }
    } finally {
      setBusy(false);
    }
  };

  const maxStatusCount = Math.max(1, ...(analytics?.jobsByStatus.map((j) => j.count) ?? [1]));
  const maxDuration = Math.max(100, ...(analytics?.recentJobDurations.map((j) => j.durationMs) ?? [100]));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Telemetry Dashboard and Remote Access"
        className="w-full max-w-3xl max-h-[90vh] flex flex-col border panel-radius overflow-hidden"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
      >
        <div className="shrink-0 px-4 py-3 border-b flex items-center justify-between" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}>
          <h2 className="font-mono-tech text-xs font-semibold tracking-[0.16em] flex items-center gap-1.5" style={{ color: 'var(--accent-primary)' }}>
            <BarChart3 className="w-3.5 h-3.5" />
            ANALYTICS &amp; REMOTE / TAILSCALE ACCESS
          </h2>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => void loadAll()} className="p-1 cursor-pointer" style={{ color: 'var(--accent-primary)' }} title="Refresh analytics">
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            <button type="button" aria-label="Close telemetry modal" onClick={onClose} className="p-1 cursor-pointer" style={{ color: 'var(--text-muted)' }}>
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          {/* Summary KPI strip */}
          {analytics && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 font-mono-tech">
                {[
                  { label: 'MESSAGES', value: analytics.totalMessages, color: 'var(--accent-primary)' },
                  { label: 'MEMORIES', value: analytics.totalMemories, color: 'var(--status-success)' },
                  { label: 'PROVIDERS', value: `${analytics.activeProviders}/${analytics.totalProviders}`, color: 'var(--status-success)' },
                  { label: 'DECISIONS', value: analytics.auditCountsByDecision.reduce((s, d) => s + d.count, 0), color: 'var(--text-primary)' },
                ].map((kpi) => (
                  <div key={kpi.label} className="p-2.5 border control-radius" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                    <div className="text-[9.5px]" style={{ color: 'var(--text-muted)' }}>{kpi.label}</div>
                    <div className="text-lg font-bold mt-0.5" style={{ color: kpi.color }}>{kpi.value}</div>
                  </div>
                ))}
              </div>

              {/* SVG Bar Charts */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-3 border control-radius space-y-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                  <div className="font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                    JOBS BY STATUS
                  </div>
                  {analytics.jobsByStatus.length === 0 ? (
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>No jobs recorded yet.</div>
                  ) : (
                    <div className="space-y-1.5">
                      {analytics.jobsByStatus.map((row) => {
                        const pct = Math.max(4, Math.round((row.count / maxStatusCount) * 100));
                        const fill =
                          row.status === 'failed'
                            ? 'var(--status-danger)'
                            : row.status === 'completed' || row.status === 'quiet_exit'
                              ? 'var(--status-success)'
                              : 'var(--accent-primary)';
                        return (
                          <div key={row.status} className="space-y-0.5 font-mono-tech text-[10px]">
                            <div className="flex justify-between">
                              <span style={{ color: 'var(--text-secondary)' }}>{row.status.toUpperCase()}</span>
                              <span style={{ color: 'var(--text-primary)' }}>{row.count}</span>
                            </div>
                            <div className="h-2 bg-black/50 overflow-hidden">
                              <div className="h-full" style={{ width: `${pct}%`, backgroundColor: fill }} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="p-3 border control-radius space-y-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                  <div className="font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                    RECENT JOB LATENCY (MS)
                  </div>
                  {analytics.recentJobDurations.length === 0 ? (
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>No completed jobs yet.</div>
                  ) : (
                    <svg viewBox="0 0 260 95" className="w-full h-24" role="img" aria-label="Recent job latency chart">
                      {analytics.recentJobDurations.map((item, idx) => {
                        const barW = Math.max(8, Math.floor(230 / Math.max(analytics.recentJobDurations.length, 1)) - 4);
                        const x = 10 + idx * (barW + 4);
                        const h = Math.max(4, Math.round((item.durationMs / maxDuration) * 72));
                        const color = item.status === 'failed' ? '#ef4444' : '#4ade80';
                        return (
                          <g key={item.jobId}>
                            <rect x={x} y={80 - h} width={barW} height={h} fill={color} opacity="0.85" />
                            <title>{`${item.agentName}: ${item.durationMs}ms (${item.status})`}</title>
                          </g>
                        );
                      })}
                      <line x1="6" y1="80" x2="254" y2="80" stroke="var(--border-subtle)" strokeWidth="1" />
                    </svg>
                  )}
                </div>
              </div>

              {analytics.toolBreakdown.length > 0 && (
                <div className="p-3 border control-radius space-y-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                  <div className="font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                    TOP TOOL INVOCATIONS
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {analytics.toolBreakdown.map((t) => (
                      <span key={t.toolName} className="px-2 py-0.5 border font-mono-tech text-[10px]" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                        {t.toolName}: <strong style={{ color: 'var(--status-success)' }}>{t.count}</strong>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {/* Remote / Tailscale Access Settings */}
          {remote && (
            <div className="p-3 border control-radius space-y-2.5" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-default)' }}>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-mono-tech text-[11px] font-semibold flex items-center gap-1.5" style={{ color: 'var(--accent-primary)' }}>
                  <Shield className="w-3.5 h-3.5" />
                  REMOTE / TAILSCALE BEARER AUTH
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void toggleRemote(!remote.enabled, false)}
                    className="px-2.5 py-1 border font-mono-tech text-[10px] cursor-pointer"
                    style={{
                      borderColor: remote.enabled ? 'var(--status-success)' : 'var(--border-subtle)',
                      color: remote.enabled ? 'var(--status-success)' : 'var(--text-secondary)',
                    }}
                  >
                    {remote.enabled ? 'AUTH: ENABLED' : 'ENABLE AUTH'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void toggleRemote(true, true)}
                    className="px-2.5 py-1 border font-mono-tech text-[10px] cursor-pointer"
                    style={{ borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
                  >
                    ROTATE TOKEN
                  </button>
                </div>
              </div>

              {generatedToken && (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2 font-mono-tech text-[10.5px]">
                    <code className="flex-1 p-1.5 bg-black/50 border truncate" style={{ borderColor: 'var(--accent-primary)', color: 'var(--status-success)' }}>
                      {generatedToken}
                    </code>
                    <button type="button" onClick={() => void navigator.clipboard?.writeText(generatedToken)} className="px-2 py-1 border cursor-pointer" style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }} title="Copy bearer token">
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void navigator.clipboard?.writeText(`${window.location.origin}/#cc_token=${generatedToken}`)}
                      className="px-2 py-1 border font-mono-tech text-[9.5px] cursor-pointer whitespace-nowrap"
                      style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
                      title="Copy one-time browser sign-in link (replace origin with your Tailscale HTTPS URL)"
                    >
                      COPY SIGN-IN LINK
                    </button>
                  </div>
                  <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    Remote browsers can open <code>&lt;your-tailscale-url&gt;/#cc_token=&lt;token&gt;</code> or paste the token on the browser login screen.
                  </div>
                </div>
              )}

              <div className="font-mono-tech text-[10px] space-y-1" style={{ color: 'var(--text-muted)' }}>
                <div>Listen bind: {remote.host}:{remote.port}</div>
                <div>Tailscale Serve command: <code style={{ color: 'var(--accent-primary)' }}>{remote.tailscaleHint}</code></div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
