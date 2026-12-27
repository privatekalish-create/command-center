import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  BillingMode,
  RemoteAccessSettings,
  TelemetryAnalytics,
  TokenAnalyticsBreakdownRow,
} from '@command-center/shared';
import { BarChart3, Copy, Download, RefreshCw, Shield, X } from 'lucide-react';
import { api, clearAuthToken, setAuthToken } from '../../lib/api.js';

interface TelemetryModalProps {
  open: boolean;
  onClose: () => void;
}

type RangeFilter = '24h' | '7d' | '30d' | 'all';
type BillingFilter = 'all' | BillingMode;
type AttributionTab = 'agent' | 'provider' | 'model';
type SortKey = 'totalTokens' | 'estimatedCostUsd' | 'requestCount';

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatUsd(n: number): string {
  if (n === 0) return '$0.00';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

function downloadBlob(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function TelemetryModal({ open, onClose }: TelemetryModalProps) {
  const [analytics, setAnalytics] = useState<TelemetryAnalytics | null>(null);
  const [remote, setRemote] = useState<RemoteAccessSettings | null>(null);
  const [generatedToken, setGeneratedToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [range, setRange] = useState<RangeFilter>('30d');
  const [billing, setBilling] = useState<BillingFilter>('all');
  const [tab, setTab] = useState<AttributionTab>('agent');
  const [sortKey, setSortKey] = useState<SortKey>('totalTokens');
  const [sortAsc, setSortAsc] = useState(false);

  const loadAll = useCallback(async () => {
    const [a, r] = await Promise.all([api.getAnalytics({ range, billing }), api.getRemoteAccess()]);
    setAnalytics(a);
    setRemote(r);
  }, [range, billing]);

  useEffect(() => {
    if (!open) return;
    setGeneratedToken(null);
    void loadAll();
  }, [open, loadAll]);

  const tokenStats = analytics?.tokenAnalytics ?? null;

  const sortedRows = useMemo<TokenAnalyticsBreakdownRow[]>(() => {
    if (!tokenStats) return [];
    const base =
      tab === 'agent'
        ? tokenStats.byAgent
        : tab === 'provider'
          ? tokenStats.byProvider
          : tokenStats.byModel;
    return [...base].sort((a, b) => {
      const diff = a[sortKey] - b[sortKey];
      return sortAsc ? diff : -diff;
    });
  }, [tokenStats, tab, sortKey, sortAsc]);

  if (!open) return null;

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortAsc((v) => !v);
    else {
      setSortKey(key);
      setSortAsc(false);
    }
  };

  const handleExportJson = () => {
    if (!tokenStats) return;
    downloadBlob(
      `command-center-analytics-${range}-${billing}.json`,
      JSON.stringify(tokenStats, null, 2),
      'application/json',
    );
  };

  const handleExportCsv = () => {
    if (!tokenStats) return;
    const header = [
      'group',
      'label',
      'sublabel',
      'billingMode',
      'inputTokens',
      'outputTokens',
      'cachedTokens',
      'totalTokens',
      'estimatedCostUsd',
      'requestCount',
      'providerReportedCount',
      'estimatedCount',
    ];
    const csvCell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [header.join(',')];
    const pushRows = (group: string, rows: TokenAnalyticsBreakdownRow[]) => {
      for (const r of rows) {
        lines.push(
          [
            group,
            r.label,
            r.sublabel ?? '',
            r.billingMode,
            r.inputTokens,
            r.outputTokens,
            r.cachedTokens,
            r.totalTokens,
            r.estimatedCostUsd,
            r.requestCount,
            r.providerReportedCount,
            r.estimatedCount,
          ]
            .map(csvCell)
            .join(','),
        );
      }
    };
    pushRows('agent', tokenStats.byAgent);
    pushRows('provider', tokenStats.byProvider);
    pushRows('model', tokenStats.byModel);
    downloadBlob(`command-center-analytics-${range}-${billing}.csv`, lines.join('\n'), 'text/csv');
  };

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
  const dailySeries = tokenStats?.dailySeries ?? [];
  const maxDailyTokens = Math.max(
    1,
    ...dailySeries.map((d) => d.subscriptionTokens + d.apiTokens + d.localTokens),
  );

  const sourceBadge = (provCount: number, estCount: number) => {
    if (provCount > 0 && estCount === 0) {
      return (
        <span
          className="px-1.5 py-0.5 border font-mono-tech text-[8.5px]"
          style={{
            borderColor: 'var(--status-success-muted)',
            backgroundColor: 'var(--status-success-bg)',
            color: 'var(--status-success)',
          }}
        >
          Provider Telemetry
        </span>
      );
    }
    if (provCount > 0 && estCount > 0) {
      return (
        <span
          className="px-1.5 py-0.5 border font-mono-tech text-[8.5px]"
          style={{ borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
        >
          Mixed ({provCount}P/{estCount}E)
        </span>
      );
    }
    return (
      <span
        className="px-1.5 py-0.5 border font-mono-tech text-[8.5px]"
        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
      >
        Estimated
      </span>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 cc-backdrop-in"
      style={{ backgroundColor: 'var(--backdrop-bg)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Telemetry Dashboard and Remote Access"
        className="w-full max-w-5xl max-h-[88vh] flex flex-col border panel-radius overflow-hidden cc-modal-in"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', boxShadow: 'var(--shadow-modal)' }}
      >
        <div
          className="shrink-0 px-5 py-3.5 border-b flex items-center justify-between gap-2 flex-wrap"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-8 h-8 rounded-lg flex items-center justify-center border shrink-0"
              style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)', boxShadow: 'var(--highlight-top)' }}
            >
              <BarChart3 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold tracking-[-0.015em]" style={{ color: 'var(--text-primary)' }}>
                Telemetry &amp; Remote Access
              </h2>
              <p className="text-[12px] truncate" style={{ color: 'var(--text-muted)' }}>
                Token usage, API-equivalent costs, and Tailscale / bearer access
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              disabled={!tokenStats}
              onClick={handleExportCsv}
              className="h-7 inline-flex items-center gap-1 px-2.5 border rounded-md text-[11.5px] font-medium cursor-pointer cc-hover-surface disabled:opacity-40"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            >
              <Download className="w-3 h-3" />
              CSV
            </button>
            <button
              type="button"
              disabled={!tokenStats}
              onClick={handleExportJson}
              className="h-7 inline-flex items-center gap-1 px-2.5 border rounded-md text-[11.5px] font-medium cursor-pointer cc-hover-surface disabled:opacity-40"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            >
              <Download className="w-3 h-3" />
              JSON
            </button>
            <button
              type="button"
              onClick={() => void loadAll()}
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface"
              style={{ color: 'var(--text-secondary)' }}
              title="Refresh analytics"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="Close telemetry modal"
              onClick={onClose}
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {/* Filters */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center gap-1 font-mono-tech text-[10px]" role="tablist" aria-label="Time range">
              {(['24h', '7d', '30d', 'all'] as const).map((r) => {
                const active = range === r;
                return (
                  <button
                    key={r}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setRange(r)}
                    className="px-2.5 py-1 border control-radius cursor-pointer uppercase"
                    style={{
                      borderColor: active ? 'var(--accent-primary)' : 'var(--border-subtle)',
                      backgroundColor: active ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                      color: active ? 'var(--accent-primary)' : 'var(--text-muted)',
                    }}
                  >
                    {r}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-1 font-mono-tech text-[10px]">
              <span style={{ color: 'var(--text-muted)' }}>BILLING:</span>
              {(['all', 'subscription', 'api', 'local'] as const).map((b) => {
                const active = billing === b;
                return (
                  <button
                    key={b}
                    type="button"
                    onClick={() => setBilling(b)}
                    className="px-2 py-1 border control-radius cursor-pointer capitalize"
                    style={{
                      borderColor: active ? 'var(--accent-primary)' : 'var(--border-subtle)',
                      backgroundColor: active ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                      color: active ? 'var(--accent-primary)' : 'var(--text-muted)',
                    }}
                  >
                    {b}
                  </button>
                );
              })}
            </div>
          </div>

          {tokenStats && (
            <>
              {/* Token & Cost KPI strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 font-mono-tech" data-testid="analytics-token-kpis">
                <div className="p-2.5 border control-radius" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                  <div className="text-[9.5px]" style={{ color: 'var(--text-muted)' }}>TOTAL TOKENS</div>
                  <div className="text-lg font-bold mt-0.5" style={{ color: 'var(--accent-primary)' }}>
                    {formatTokens(tokenStats.totals.totalTokens)}
                  </div>
                  <div className="text-[9px]" style={{ color: 'var(--text-muted)' }}>
                    {formatTokens(tokenStats.totals.inputTokens)} in · {formatTokens(tokenStats.totals.outputTokens)} out
                    {(tokenStats.totals.reasoningTokens ?? 0) > 0
                      ? ` · ${formatTokens(tokenStats.totals.reasoningTokens!)} reasoning`
                      : ''}
                  </div>
                </div>
                <div className="p-2.5 border control-radius" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                  <div className="text-[9.5px]" style={{ color: 'var(--text-muted)' }}>CACHED TOKENS</div>
                  <div className="text-lg font-bold mt-0.5" style={{ color: 'var(--status-success)' }}>
                    {formatTokens(tokenStats.totals.cachedTokens)}
                  </div>
                  <div className="text-[9px]" style={{ color: 'var(--text-muted)' }}>Prompt cache reuse</div>
                </div>
                <div className="p-2.5 border control-radius" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                  <div className="text-[9.5px]" style={{ color: 'var(--text-muted)' }}>EST. API-EQUIV COST</div>
                  <div className="text-lg font-bold mt-0.5" style={{ color: '#fbbf24' }}>
                    {formatUsd(tokenStats.totals.estimatedCostUsd)}
                  </div>
                  <div className="text-[9px]" style={{ color: 'var(--text-muted)' }}>
                    Pricing table: {tokenStats.pricingUpdatedAt}
                  </div>
                </div>
                <div className="p-2.5 border control-radius" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                  <div className="text-[9.5px]" style={{ color: 'var(--text-muted)' }}>REQUESTS / SOURCE</div>
                  <div className="text-lg font-bold mt-0.5" style={{ color: 'var(--text-primary)' }}>
                    {tokenStats.totals.requestCount}
                  </div>
                  <div className="mt-0.5">
                    {sourceBadge(tokenStats.totals.providerReportedCount, tokenStats.totals.estimatedCount)}
                  </div>
                </div>
              </div>

              {/* Daily Stacked Token Bar Chart */}
              <div className="p-3 border control-radius space-y-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                <div className="flex items-center justify-between gap-2 flex-wrap font-mono-tech text-[10px]">
                  <span className="font-semibold" style={{ color: 'var(--accent-primary)' }}>
                    DAILY TOKEN USAGE (SUBSCRIPTION / API / LOCAL)
                  </span>
                  <div className="flex items-center gap-3 text-[9px]" style={{ color: 'var(--text-muted)' }}>
                    <span className="inline-flex items-center gap-1"><span className="w-2 h-2 inline-block" style={{ backgroundColor: '#60a5fa' }} /> Subscription</span>
                    <span className="inline-flex items-center gap-1"><span className="w-2 h-2 inline-block" style={{ backgroundColor: '#f59e0b' }} /> API</span>
                    <span className="inline-flex items-center gap-1"><span className="w-2 h-2 inline-block" style={{ backgroundColor: '#4ade80' }} /> Local</span>
                  </div>
                </div>
                {dailySeries.length === 0 ? (
                  <div className="text-[11px] py-4 text-center" style={{ color: 'var(--text-muted)' }}>
                    No token usage recorded for this filter yet.
                  </div>
                ) : (
                  <svg viewBox="0 0 600 130" className="w-full h-32" role="img" aria-label="Daily stacked token usage chart">
                    {dailySeries.map((day, idx) => {
                      const slotW = Math.max(10, Math.floor(560 / Math.max(dailySeries.length, 1)));
                      const barW = Math.max(6, slotW - 6);
                      const x = 20 + idx * slotW;
                      const hSub = Math.round((day.subscriptionTokens / maxDailyTokens) * 92);
                      const hApi = Math.round((day.apiTokens / maxDailyTokens) * 92);
                      const hLoc = Math.round((day.localTokens / maxDailyTokens) * 92);
                      const ySub = 104 - hSub;
                      const yApi = ySub - hApi;
                      const yLoc = yApi - hLoc;
                      return (
                        <g key={day.date}>
                          {hSub > 0 && <rect x={x} y={ySub} width={barW} height={hSub} fill="#60a5fa" opacity="0.9" />}
                          {hApi > 0 && <rect x={x} y={yApi} width={barW} height={hApi} fill="#f59e0b" opacity="0.9" />}
                          {hLoc > 0 && <rect x={x} y={yLoc} width={barW} height={hLoc} fill="#4ade80" opacity="0.9" />}
                          <text
                            x={x + barW / 2}
                            y={118}
                            textAnchor="middle"
                            fontSize="8"
                            fill="var(--text-muted)"
                          >
                            {day.date.slice(5)}
                          </text>
                          <title>{`${day.date}: Sub ${formatTokens(day.subscriptionTokens)} · API ${formatTokens(day.apiTokens)} · Local ${formatTokens(day.localTokens)} · ${formatUsd(day.estimatedCostUsd)}`}</title>
                        </g>
                      );
                    })}
                    <line x1="12" y1="104" x2="588" y2="104" stroke="var(--border-subtle)" strokeWidth="1" />
                  </svg>
                )}
              </div>

              {/* Sortable Attribution Table */}
              <div className="p-3 border control-radius space-y-2.5" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1 font-mono-tech text-[10px]">
                    {([
                      { id: 'agent', label: 'BY AGENT' },
                      { id: 'provider', label: 'BY PROVIDER' },
                      { id: 'model', label: 'BY MODEL' },
                    ] as const).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setTab(t.id)}
                        className="px-2.5 py-1 border control-radius cursor-pointer font-semibold"
                        style={{
                          borderColor: tab === t.id ? 'var(--accent-primary)' : 'var(--border-subtle)',
                          backgroundColor: tab === t.id ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                          color: tab === t.id ? 'var(--accent-primary)' : 'var(--text-muted)',
                        }}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                  <span className="font-mono-tech text-[9px]" style={{ color: 'var(--text-muted)' }}>
                    Local estimates only — verify exact invoices in provider billing consoles
                  </span>
                </div>

                {sortedRows.length === 0 ? (
                  <div className="text-[11px] py-3 text-center" style={{ color: 'var(--text-muted)' }}>
                    No usage rows yet for this view.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse font-mono-tech text-[10.5px]">
                      <thead>
                        <tr className="border-b text-left" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                          <th className="py-1.5 pr-3">NAME</th>
                          <th className="py-1.5 pr-3">MODE</th>
                          <th className="py-1.5 pr-3 text-right cursor-pointer" onClick={() => toggleSort('totalTokens')}>
                            TOKENS {sortKey === 'totalTokens' ? (sortAsc ? '↑' : '↓') : ''}
                          </th>
                          <th className="py-1.5 pr-3 text-right cursor-pointer" onClick={() => toggleSort('estimatedCostUsd')}>
                            EST. COST {sortKey === 'estimatedCostUsd' ? (sortAsc ? '↑' : '↓') : ''}
                          </th>
                          <th className="py-1.5 pr-3 text-right cursor-pointer" onClick={() => toggleSort('requestCount')}>
                            REQS {sortKey === 'requestCount' ? (sortAsc ? '↑' : '↓') : ''}
                          </th>
                          <th className="py-1.5">SOURCE</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sortedRows.map((row) => (
                          <tr key={row.key} className="border-b last:border-b-0" style={{ borderColor: 'var(--border-subtle)' }}>
                            <td className="py-1.5 pr-3">
                              <div style={{ color: 'var(--text-primary)' }}>{row.label}</div>
                              {row.sublabel && <div className="text-[9px]" style={{ color: 'var(--text-muted)' }}>{row.sublabel}</div>}
                            </td>
                            <td className="py-1.5 pr-3 uppercase text-[9px]" style={{ color: 'var(--text-secondary)' }}>
                              {row.billingMode}
                            </td>
                            <td className="py-1.5 pr-3 text-right" style={{ color: 'var(--text-primary)' }}>
                              {formatTokens(row.totalTokens)}
                              <div className="text-[9px]" style={{ color: 'var(--text-muted)' }}>
                                {formatTokens(row.inputTokens)}/{formatTokens(row.outputTokens)}
                              </div>
                            </td>
                            <td className="py-1.5 pr-3 text-right" style={{ color: row.billingMode === 'local' ? 'var(--status-success)' : '#fbbf24' }}>
                              {formatUsd(row.estimatedCostUsd)}
                            </td>
                            <td className="py-1.5 pr-3 text-right" style={{ color: 'var(--text-secondary)' }}>
                              {row.requestCount}
                            </td>
                            <td className="py-1.5">
                              {sourceBadge(row.providerReportedCount, row.estimatedCount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}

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
                  <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                    Copy this token now. It is hashed locally in <code>config.json</code> and shown once.
                  </div>
                </div>
              )}

              <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                Listening on <code>{remote.host}:{remote.port}</code>. {remote.tailscaleHint}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
