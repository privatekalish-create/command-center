import { useCallback, useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type {
  AgentRecord,
  DashboardDetailResponse,
  DashboardSpan,
  DashboardTone,
  DashboardWidget,
  DashboardWidgetInput,
  SharedRowRecord,
  SharedTableRecord,
  UsageSpendReport,
} from '@command-center/shared';
import {
  ArrowDown,
  ArrowUp,
  GripVertical,
  LayoutDashboard,
  Minus,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { api } from '../../lib/api.js';
import { AgentAvatarIcon } from '../icons/AgentAvatarIcon.js';

interface DashboardViewProps {
  dashboardId: string;
  agents: AgentRecord[];
  pendingApprovalsByAgent?: Record<string, number>;
  refreshTick: number;
  onDeleted: (dashboardId: string) => void;
  onAskAgentToUpdate: (agentId: string, prompt: string) => Promise<void>;
}

function toneColor(tone?: DashboardTone): string {
  switch (tone) {
    case 'success':
      return 'var(--status-success)';
    case 'danger':
      return 'var(--status-danger)';
    case 'neutral':
      return 'var(--text-primary)';
    default:
      return 'var(--accent-primary)';
  }
}

function spanClass(span?: DashboardSpan): string {
  switch (span) {
    case 3:
      return 'md:col-span-3';
    case 4:
      return 'md:col-span-4';
    case 8:
      return 'md:col-span-8';
    case 12:
      return 'md:col-span-12';
    default:
      return 'md:col-span-6';
  }
}

function formatShortTime(iso?: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function resolveSeriesFromTable(
  resolved: { table: SharedTableRecord; rows: SharedRowRecord[] } | undefined,
  labelKey?: string,
  valueKey?: string,
): Array<{ label: string; value: number }> {
  if (!resolved || resolved.rows.length === 0) return [];
  const cols = resolved.table.columns;
  const resolvedLabelKey = labelKey || cols.find((c) => c.type !== 'number')?.key || cols[0]?.key || '';
  const resolvedValueKey = valueKey || cols.find((c) => c.type === 'number')?.key || cols[1]?.key || cols[0]?.key || '';
  return resolved.rows.map((r, idx) => {
    const rawLabel = r.data[resolvedLabelKey];
    const rawVal = Number(r.data[resolvedValueKey] ?? 0);
    return {
      label: rawLabel !== undefined && rawLabel !== null && String(rawLabel).trim() ? String(rawLabel) : `Row ${idx + 1}`,
      value: Number.isFinite(rawVal) ? rawVal : 0,
    };
  });
}

type ExtendedDashboardWidget =
  | DashboardWidget
  | (Omit<DashboardWidget, 'type'> & { type: 'usage_spend'; subtitle?: string });

type ExtendedDashboardWidgetInput =
  | DashboardWidgetInput
  | { type: 'usage_spend'; title: string; span?: DashboardSpan; subtitle?: string };

function formatTokensCompact(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(tokens);
}

function UsageSpendWidgetBody({ widget }: { widget: ExtendedDashboardWidget }) {
  const [range, setRange] = useState<'24h' | '7d' | '30d' | 'all'>('7d');
  const [report, setReport] = useState<UsageSpendReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void api
      .getUsageSpendReport(range)
      .then((rep) => {
        if (!cancelled) setReport(rep);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [range, widget.updatedAt]);

  const agents = report?.byAgent ?? [];
  const maxTokens = Math.max(1, ...agents.map((a) => a.totalTokens));

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1">
          {(['24h', '7d', '30d', 'all'] as const).map((r) => (
            <button
              key={r}
              type="button"
              data-testid={`usage-range-${r}`}
              onClick={() => setRange(r)}
              className="px-2 py-0.5 border rounded font-mono-tech text-[9.5px] font-semibold cursor-pointer"
              style={{
                backgroundColor: range === r ? 'var(--accent-bg)' : 'var(--bg-input)',
                borderColor: range === r ? 'var(--accent-primary)' : 'var(--border-subtle)',
                color: range === r ? 'var(--accent-primary)' : 'var(--text-muted)',
              }}
            >
              {r.toUpperCase()}
            </button>
          ))}
        </div>
        {loading && (
          <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
            LOADING...
          </span>
        )}
      </div>

      {error ? (
        <div className="text-[11px] font-mono-tech" style={{ color: 'var(--status-danger)' }}>
          {error}
        </div>
      ) : !report ? (
        <div className="text-[11px] font-mono-tech" style={{ color: 'var(--text-muted)' }}>
          No usage spend data yet.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2">
            <div
              className="p-2 border control-radius"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="font-mono-tech text-[9px] uppercase" style={{ color: 'var(--text-muted)' }}>
                TOTAL TOKENS
              </div>
              <div className="font-mono-tech text-lg font-bold tabular-nums" style={{ color: 'var(--accent-primary)' }}>
                {formatTokensCompact(report.totals.totalTokens)}
              </div>
              <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                in {formatTokensCompact(report.totals.inputTokens)} · out {formatTokensCompact(report.totals.outputTokens)}
              </div>
            </div>
            <div
              className="p-2 border control-radius"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="font-mono-tech text-[9px] uppercase" style={{ color: 'var(--text-muted)' }}>
                ESTIMATED SPEND
              </div>
              <div className="font-mono-tech text-lg font-bold tabular-nums" style={{ color: 'var(--status-success)' }}>
                ${report.totals.estimatedCostUsd.toFixed(4)}
              </div>
              <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                {report.totals.requestCount} request{report.totals.requestCount === 1 ? '' : 's'}
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="font-mono-tech text-[9.5px] uppercase" style={{ color: 'var(--text-muted)' }}>
              BY AGENT
            </div>
            {agents.length === 0 ? (
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                No per-agent usage recorded in this timeframe.
              </div>
            ) : (
              agents.slice(0, 8).map((row) => {
                const pct = Math.max(4, Math.round((row.totalTokens / maxTokens) * 100));
                return (
                  <div key={row.id} className="space-y-0.5 font-mono-tech text-[10px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
                        {row.name || row.id}
                      </span>
                      <span className="tabular-nums" style={{ color: 'var(--accent-primary)' }}>
                        {formatTokensCompact(row.totalTokens)} · ${row.estimatedCostUsd.toFixed(4)}
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-input)' }}>
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${pct}%`, backgroundColor: 'var(--accent-primary)' }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </>
      )}
    </div>
  );
}

function WidgetBody({
  widget,
  resolvedTables,
}: {
  widget: ExtendedDashboardWidget;
  resolvedTables: DashboardDetailResponse['resolvedTables'];
}) {
  if (widget.type === 'usage_spend') {
    return <UsageSpendWidgetBody widget={widget} />;
  }

  if (widget.type === 'kpi') {
    const color = toneColor(widget.tone);
    return (
      <div className="space-y-1.5">
        <div className="flex items-baseline gap-2 flex-wrap">
          <span className="font-mono-tech text-2xl md:text-3xl font-bold tracking-tight tabular-nums" style={{ color }}>
            {String(widget.value)}
          </span>
          {widget.unit && (
            <span className="font-mono-tech text-xs" style={{ color: 'var(--text-muted)' }}>
              {widget.unit}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {widget.delta && (
            <span
              className="inline-flex items-center gap-1 px-1.5 py-0.5 border font-mono-tech text-[9.5px]"
              style={{
                borderColor: 'var(--border-subtle)',
                color:
                  widget.trend === 'up'
                    ? 'var(--status-success)'
                    : widget.trend === 'down'
                      ? 'var(--status-danger)'
                      : 'var(--text-secondary)',
              }}
            >
              {widget.trend === 'up' && <TrendingUp className="w-2.5 h-2.5" />}
              {widget.trend === 'down' && <TrendingDown className="w-2.5 h-2.5" />}
              {widget.trend === 'flat' && <Minus className="w-2.5 h-2.5" />}
              {widget.delta}
            </span>
          )}
          {widget.subtitle && (
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {widget.subtitle}
            </span>
          )}
        </div>
      </div>
    );
  }

  if (widget.type === 'bar_chart') {
    const resolved = widget.tableSlug ? resolvedTables[widget.tableSlug] : undefined;
    const items = widget.tableSlug
      ? resolveSeriesFromTable(resolved, widget.labelKey, widget.valueKey).map((x) => ({
          label: x.label,
          value: x.value,
          tone: 'success' as DashboardTone,
        }))
      : widget.items ?? [];

    if (items.length === 0) {
      return (
        <div className="text-[11px] font-mono-tech" style={{ color: 'var(--text-muted)' }}>
          {widget.tableSlug ? `No rows in linked table "${widget.tableSlug}" yet.` : 'No chart bars defined.'}
        </div>
      );
    }

    const maxVal = Math.max(1, ...items.map((i) => Math.abs(i.value)));
    return (
      <div className="space-y-2">
        {items.map((item, idx) => {
          const pct = Math.max(3, Math.round((Math.abs(item.value) / maxVal) * 100));
          return (
            <div key={`${item.label}-${idx}`} className="space-y-0.5 font-mono-tech text-[10.5px]">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
                  {item.label}
                </span>
                <span style={{ color: toneColor(item.tone) }}>
                  {item.value}
                  {widget.unit ? ` ${widget.unit}` : ''}
                </span>
              </div>
              <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-input)' }}>
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{ width: `${pct}%`, backgroundColor: toneColor(item.tone) }}
                  title={`${item.label}: ${item.value}${widget.unit ? ` ${widget.unit}` : ''}`}
                />
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  if (widget.type === 'line_chart') {
    const resolved = widget.tableSlug ? resolvedTables[widget.tableSlug] : undefined;
    const points = widget.tableSlug
      ? resolveSeriesFromTable(resolved, widget.labelKey, widget.valueKey)
      : widget.points ?? [];

    if (points.length === 0) {
      return (
        <div className="text-[11px] font-mono-tech" style={{ color: 'var(--text-muted)' }}>
          {widget.tableSlug ? `No rows in linked table "${widget.tableSlug}" yet.` : 'No trend points defined.'}
        </div>
      );
    }

    const stroke = toneColor(widget.tone ?? 'success');
    const values = points.map((p) => p.value);
    const minV = Math.min(...values, 0);
    const maxV = Math.max(...values, minV + 1);
    const range = maxV - minV || 1;
    const w = 320;
    const h = 115;
    const padX = 22;
    const padY = 16;
    const plotW = w - padX * 2;
    const plotH = h - padY * 2;

    const coords = points.map((p, i) => {
      const x = points.length === 1 ? padX + plotW / 2 : padX + (i / (points.length - 1)) * plotW;
      const y = padY + plotH - ((p.value - minV) / range) * plotH;
      return { x, y, label: p.label, value: p.value };
    });

    const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
    const areaPath =
      `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${(padY + plotH).toFixed(1)} ` +
      `L${coords[0].x.toFixed(1)},${(padY + plotH).toFixed(1)} Z`;

    return (
      <div className="space-y-1">
        <svg viewBox={`0 0 ${w} ${h + 18}`} className="w-full h-36" role="img" aria-label={widget.title}>
          <line x1={padX} y1={padY} x2={w - padX} y2={padY} stroke="var(--border-subtle)" strokeDasharray="3 3" />
          <line x1={padX} y1={padY + plotH / 2} x2={w - padX} y2={padY + plotH / 2} stroke="var(--border-subtle)" strokeDasharray="3 3" />
          <line x1={padX} y1={padY + plotH} x2={w - padX} y2={padY + plotH} stroke="var(--border-subtle)" />
          <text x={padX - 4} y={padY + 3} textAnchor="end" fontSize="8" fill="#8f98a6" fontFamily="monospace">
            {maxV}
          </text>
          <text x={padX - 4} y={padY + plotH} textAnchor="end" fontSize="8" fill="#8f98a6" fontFamily="monospace">
            {minV}
          </text>
          <path d={areaPath} fill={stroke} opacity="0.14" />
          <path d={linePath} fill="none" stroke={stroke} strokeWidth="2" strokeLinejoin="round" />
          {coords.map((c, idx) => (
            <g key={`${c.label}-${idx}`}>
              <circle cx={c.x} cy={c.y} r="3.2" fill={stroke} />
              <title>{`${c.label}: ${c.value}${widget.unit ? ` ${widget.unit}` : ''}`}</title>
              {(points.length <= 6 || idx === 0 || idx === points.length - 1 || idx % Math.ceil(points.length / 5) === 0) && (
                <text x={c.x} y={h + 10} textAnchor="middle" fontSize="8" fill="#8f98a6" fontFamily="monospace">
                  {c.label.slice(0, 10)}
                </text>
              )}
            </g>
          ))}
        </svg>
      </div>
    );
  }

  if (widget.type === 'table') {
    const resolved = widget.tableSlug ? resolvedTables[widget.tableSlug] : undefined;
    const limit = widget.limit ?? 20;
    const inlineRows = widget.rows?.slice(0, limit) ?? [];
    const inlineCols =
      (widget.columns && widget.columns.length > 0
        ? widget.columns
        : inlineRows.length > 0
          ? Array.from({ length: inlineRows[0].length }, (_, idx) => `Col ${idx + 1}`)
          : []);
    const columns = widget.tableSlug
      ? (resolved?.table.columns.map((c) => c.label) ?? [])
      : inlineCols;
    const keys = widget.tableSlug ? (resolved?.table.columns.map((c) => c.key) ?? []) : [];
    const rows = widget.tableSlug
      ? (resolved?.rows.slice(0, limit).map((r) => keys.map((k) => r.data[k] ?? '')) ?? [])
      : inlineRows;

    if (columns.length === 0) {
      return (
        <div className="text-[11px] font-mono-tech" style={{ color: 'var(--text-muted)' }}>
          {widget.tableSlug ? `Linked table "${widget.tableSlug}" not found or empty.` : 'No columns defined.'}
        </div>
      );
    }

    return (
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse font-mono-tech text-[10.5px]">
          <thead>
            <tr>
              {columns.map((col, i) => (
                <th
                  key={`${col}-${i}`}
                  className="px-2 py-1.5 border uppercase tracking-wider"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)', backgroundColor: 'var(--accent-bg)' }}
                >
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="px-2 py-2 border" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                  No rows yet.
                </td>
              </tr>
            ) : (
              rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) => (
                    <td
                      key={cIdx}
                      className="px-2 py-1.5 border"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      {cell === null || cell === undefined ? '' : String(cell)}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    );
  }

  if (widget.type === 'status_list') {
    return (
      <div className="space-y-2">
        {widget.items.map((item, idx) => {
          const dotColor =
            item.status === 'ok'
              ? 'var(--status-success)'
              : item.status === 'warn'
                ? 'var(--accent-primary)'
                : item.status === 'error'
                  ? 'var(--status-danger)'
                  : '#94a3b8';
          return (
            <div
              key={`${item.label}-${idx}`}
              className="flex items-start justify-between gap-2 pb-1.5 border-b last:border-b-0 last:pb-0"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-start gap-2 min-w-0">
                <span className="w-2 h-2 rounded-full mt-1.5 shrink-0" style={{ backgroundColor: dotColor }} />
                <div className="min-w-0">
                  <div className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
                    {item.label}
                  </div>
                  {item.detail && (
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {item.detail}
                    </div>
                  )}
                </div>
              </div>
              <span className="font-mono-tech text-[9.5px] uppercase shrink-0" style={{ color: dotColor }}>
                {item.status}
              </span>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="markdown-body text-xs">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{widget.markdown}</ReactMarkdown>
    </div>
  );
}

export function DashboardView({
  dashboardId,
  agents,
  pendingApprovalsByAgent = {},
  refreshTick,
  onDeleted,
  onAskAgentToUpdate,
}: DashboardViewProps) {
  const [detail, setDetail] = useState<DashboardDetailResponse | null>(null);
  const [tables, setTables] = useState<SharedTableRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const [draggedWidgetId, setDraggedWidgetId] = useState<string | null>(null);
  const [dragOverWidgetId, setDragOverWidgetId] = useState<string | null>(null);
  const [askDraft, setAskDraft] = useState('');
  const [asking, setAsking] = useState(false);

  const [addingWidget, setAddingWidget] = useState(false);
  const [wType, setWType] = useState<DashboardWidgetInput['type']>('kpi');
  const [wTitle, setWTitle] = useState('');
  const [wSpan, setWSpan] = useState<DashboardSpan>(3);
  const [wTone, setWTone] = useState<DashboardTone>('success');
  const [wValue, setWValue] = useState('0');
  const [wDelta, setWDelta] = useState('');
  const [wSubtitle, setWSubtitle] = useState('');
  const [wTableSlug, setWTableSlug] = useState('');
  const [wMarkdown, setWMarkdown] = useState('');
  const [wItemsText, setWItemsText] = useState('Item A: 10\nItem B: 20');
  const [wStatusText, setWStatusText] = useState('Subsystem A | ok | Nominal\nSubsystem B | warn | Monitoring');

  const loadDashboard = useCallback(async () => {
    setError(null);
    try {
      const [d, t] = await Promise.all([api.getDashboard(dashboardId), api.listTables()]);
      setDetail(d);
      setTables(t);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [dashboardId]);

  useEffect(() => {
    setLoading(true);
    void loadDashboard();
  }, [loadDashboard, refreshTick]);

  if (loading && !detail) {
    return (
      <main className="flex-1 flex items-center justify-center p-6" style={{ backgroundColor: 'var(--bg-base)' }}>
        <div className="font-mono-tech text-xs" style={{ color: 'var(--text-muted)' }}>
          LOADING DASHBOARD DECK...
        </div>
      </main>
    );
  }

  if (error || !detail) {
    return (
      <main className="flex-1 flex items-center justify-center p-6" style={{ backgroundColor: 'var(--bg-base)' }}>
        <div className="border control-radius p-4 text-xs" style={{ borderColor: 'var(--status-danger)', color: 'var(--status-danger)' }}>
          {error ?? 'Dashboard not found.'}
        </div>
      </main>
    );
  }

  const { dashboard, resolvedTables } = detail;
  const owner = dashboard.ownerAgentId ? agents.find((a) => a.id === dashboard.ownerAgentId) ?? null : agents[0] ?? null;

  const handleAskAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    const request = askDraft.trim();
    if (!request || !owner || asking) return;
    setAsking(true);
    try {
      const prompt =
        `Update the dashboard "${dashboard.title}" (slug: \`${dashboard.slug}\`). ` +
        `First inspect it with \`dashboard_list\` if needed, then apply the requested changes using \`dashboard_upsert_widget\` or \`dashboard_delete_widget\`:\n\n${request}`;
      setAskDraft('');
      await onAskAgentToUpdate(owner.id, prompt);
    } finally {
      setAsking(false);
    }
  };

  const handleAddWidget = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = wTitle.trim();
    if (!title) return;
    let widget: ExtendedDashboardWidgetInput;

    if (wType === 'kpi') {
      widget = {
        type: 'kpi',
        title,
        span: wSpan,
        value: wValue.trim() || '0',
        delta: wDelta.trim() || undefined,
        tone: wTone,
        subtitle: wSubtitle.trim() || undefined,
      };
    } else if ((wType as string) === 'usage_spend') {
      widget = {
        type: 'usage_spend',
        title,
        span: wSpan,
        subtitle: wSubtitle.trim() || undefined,
      };
    } else if (wType === 'bar_chart') {
      if (wTableSlug) {
        widget = { type: 'bar_chart', title, span: wSpan, tableSlug: wTableSlug };
      } else {
        const items = wItemsText
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => {
            const [lbl, val] = line.split(':');
            return { label: (lbl ?? 'Item').trim(), value: Number((val ?? '0').trim()) || 0, tone: wTone };
          });
        widget = { type: 'bar_chart', title, span: wSpan, items };
      }
    } else if (wType === 'line_chart') {
      if (wTableSlug) {
        widget = { type: 'line_chart', title, span: wSpan, tone: wTone, tableSlug: wTableSlug };
      } else {
        const points = wItemsText
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => {
            const [lbl, val] = line.split(':');
            return { label: (lbl ?? 'Pt').trim(), value: Number((val ?? '0').trim()) || 0 };
          });
        widget = { type: 'line_chart', title, span: wSpan, tone: wTone, points };
      }
    } else if (wType === 'table') {
      widget = wTableSlug
        ? { type: 'table', title, span: wSpan, tableSlug: wTableSlug, limit: 25 }
        : { type: 'table', title, span: wSpan, columns: ['Item', 'Value'], rows: [['Example', '1']] };
    } else if (wType === 'status_list') {
      const items = wStatusText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const [lbl, st, det] = line.split('|').map((s) => s.trim());
          const status: 'ok' | 'warn' | 'error' | 'info' =
            st === 'ok' || st === 'warn' || st === 'error' || st === 'info' ? st : 'info';
          return { label: lbl || 'Item', status, detail: det || undefined };
        });
      widget = { type: 'status_list', title, span: wSpan, items };
    } else {
      widget = { type: 'markdown', title, span: wSpan, markdown: wMarkdown || '*Empty note.*' };
    }

    await api.upsertDashboardWidget(dashboard.id, widget as DashboardWidgetInput);
    setAddingWidget(false);
    setWTitle('');
    await loadDashboard();
  };

  const handleRemoveWidget = async (widgetId: string) => {
    await api.deleteDashboardWidget(dashboard.id, widgetId);
    await loadDashboard();
  };

  const persistWidgets = async (nextWidgets: DashboardWidget[]) => {
    const previousWidgets = dashboard.widgets;
    setLayoutError(null);
    setDetail((prev) =>
      prev ? { ...prev, dashboard: { ...prev.dashboard, widgets: nextWidgets } } : prev,
    );
    try {
      const updated = await api.updateDashboard(dashboard.id, { widgets: nextWidgets });
      setDetail((prev) => (prev ? { ...prev, dashboard: updated } : prev));
    } catch (err) {
      setDetail((prev) =>
        prev ? { ...prev, dashboard: { ...prev.dashboard, widgets: previousWidgets } } : prev,
      );
      setLayoutError(err instanceof Error ? err.message : 'Failed to save widget layout.');
    }
  };

  const handleMoveWidget = async (index: number, delta: -1 | 1) => {
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= dashboard.widgets.length) return;
    const nextWidgets = [...dashboard.widgets];
    const [moved] = nextWidgets.splice(index, 1);
    nextWidgets.splice(targetIndex, 0, moved);
    await persistWidgets(nextWidgets);
  };

  const handleReorderWidgetById = async (sourceId: string, targetId: string) => {
    const fromIdx = dashboard.widgets.findIndex((w) => w.id === sourceId);
    const toIdx = dashboard.widgets.findIndex((w) => w.id === targetId);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
    const nextWidgets = [...dashboard.widgets];
    const [moved] = nextWidgets.splice(fromIdx, 1);
    nextWidgets.splice(toIdx, 0, moved);
    await persistWidgets(nextWidgets);
  };

  const handleCycleWidgetSpan = async (widgetId: string) => {
    const nextWidgets = dashboard.widgets.map((w) => {
      if (w.id !== widgetId) return w;
      const cur = w.span ?? 6;
      const nextSpan: DashboardSpan = cur === 3 ? 4 : cur === 4 ? 6 : cur === 6 || cur === 8 ? 12 : 3;
      return { ...w, span: nextSpan };
    });
    await persistWidgets(nextWidgets);
  };

  const handleDeleteDashboard = async () => {
    await api.deleteDashboard(dashboard.id);
    onDeleted(dashboard.id);
  };

  return (
    <main className="flex-1 min-w-0 flex flex-col overflow-hidden" style={{ backgroundColor: 'var(--bg-base)' }}>
      {/* Header */}
      <div
        className="shrink-0 px-5 py-3.5 border-b space-y-2.5"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <LayoutDashboard className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
              <h1 className="text-sm md:text-base font-semibold truncate" style={{ color: 'var(--accent-primary)' }}>
                {dashboard.title}
              </h1>
              <span
                className="font-mono-tech text-[9.5px] px-1.5 py-0.5 border"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
              >
                {dashboard.slug}
              </span>
            </div>
            {dashboard.description && (
              <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {dashboard.description}
              </p>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {owner && (
              <span className="hidden sm:inline-flex items-center gap-1.5 px-2 py-1 border control-radius font-mono-tech text-[10px]" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                <AgentAvatarIcon
                  agent={owner}
                  status={owner.status}
                  pendingApprovalsCount={pendingApprovalsByAgent[owner.id] ?? 0}
                  size={20}
                />
                {owner.name}
              </span>
            )}
            <button
              type="button"
              onClick={() => setAddingWidget((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer hover:brightness-115"
              style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
            >
              <Plus className="w-3 h-3" />
              ADD WIDGET
            </button>
            <button
              type="button"
              onClick={() => void loadDashboard()}
              className="p-1.5 border control-radius cursor-pointer hover:brightness-115"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-success)' }}
              title="Refresh dashboard"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteDashboard()}
              className="p-1.5 border control-radius cursor-pointer hover:brightness-115"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-danger)' }}
              title="Delete dashboard"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Ask Agent to Update Bar */}
        {owner && (
          <form onSubmit={(e) => void handleAskAgent(e)} className="flex items-center gap-2">
            <input
              value={askDraft}
              onChange={(e) => setAskDraft(e.target.value)}
              placeholder={`Ask ${owner.name} to add, update, or bind a widget on this dashboard...`}
              className="flex-1 px-2.5 py-1.5 border text-xs outline-none"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
            <button
              type="submit"
              disabled={!askDraft.trim() || asking}
              className="inline-flex items-center gap-1 px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
              style={{ backgroundColor: 'var(--status-success-muted)', borderColor: 'var(--status-success-muted)', color: 'var(--status-success)' }}
            >
              <Send className="w-3 h-3" />
              ASK AGENT
            </button>
          </form>
        )}
      </div>

      {/* Scrollable Canvas */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {layoutError && (
          <div
            className="px-3 py-2 border control-radius text-xs flex items-center justify-between gap-2"
            style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}
          >
            <span>{layoutError}</span>
            <button type="button" onClick={() => setLayoutError(null)} className="cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        {addingWidget && (
          <form
            onSubmit={(e) => void handleAddWidget(e)}
            className="p-3.5 border control-radius space-y-3 text-xs"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-default)' }}
          >
            <div className="flex items-center justify-between">
              <span className="font-mono-tech text-[10.5px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                ADD / UPDATE WIDGET
              </span>
              <button type="button" onClick={() => setAddingWidget(false)} className="cursor-pointer" style={{ color: 'var(--text-muted)' }}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
              <label className="space-y-1 sm:col-span-2">
                <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>TITLE</span>
                <input value={wTitle} onChange={(e) => setWTitle(e.target.value)} required className="w-full px-2 py-1 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
              </label>
              <label className="space-y-1">
                <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>TYPE</span>
                <select
                  value={wType}
                  onChange={(e) => {
                    const t = e.target.value as DashboardWidgetInput['type'];
                    setWType(t);
                    setWSpan(t === 'kpi' ? 3 : 6);
                  }}
                  className="w-full px-2 py-1 border outline-none"
                  style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                >
                  <option value="kpi">KPI Card</option>
                  <option value="usage_spend">Usage &amp; Spend</option>
                  <option value="bar_chart">Bar Chart</option>
                  <option value="line_chart">Line Chart</option>
                  <option value="table">Table</option>
                  <option value="status_list">Status List</option>
                  <option value="markdown">Markdown</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>WIDTH (COLS)</span>
                <select value={wSpan} onChange={(e) => setWSpan(Number(e.target.value) as DashboardSpan)} className="w-full px-2 py-1 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
                  <option value={3}>3 / 12 (Quarter)</option>
                  <option value={4}>4 / 12 (Third)</option>
                  <option value={6}>6 / 12 (Half)</option>
                  <option value={8}>8 / 12 (Two-Thirds)</option>
                  <option value={12}>12 / 12 (Full)</option>
                </select>
              </label>
            </div>

            {wType === 'kpi' && (
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                <input value={wValue} onChange={(e) => setWValue(e.target.value)} placeholder="Value" className="px-2 py-1 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                <input value={wDelta} onChange={(e) => setWDelta(e.target.value)} placeholder="Delta (e.g. +12%)" className="px-2 py-1 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                <input value={wSubtitle} onChange={(e) => setWSubtitle(e.target.value)} placeholder="Subtitle" className="px-2 py-1 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                <select value={wTone} onChange={(e) => setWTone(e.target.value as DashboardTone)} className="px-2 py-1 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
                  <option value="success">Green</option>
                  <option value="accent">Blue Accent</option>
                  <option value="danger">Red Alert</option>
                  <option value="neutral">Neutral</option>
                </select>
              </div>
            )}

            {(wType === 'bar_chart' || wType === 'line_chart' || wType === 'table') && (
              <div className="space-y-2">
                <select value={wTableSlug} onChange={(e) => setWTableSlug(e.target.value)} className="w-full px-2 py-1 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
                  <option value="">-- Static Inline Data (or bind to Shared Table) --</option>
                  {tables.map((t) => (
                    <option key={t.id} value={t.slug}>{t.name} ({t.slug})</option>
                  ))}
                </select>
                {!wTableSlug && (wType === 'bar_chart' || wType === 'line_chart') && (
                  <textarea value={wItemsText} onChange={(e) => setWItemsText(e.target.value)} rows={3} placeholder="Label: 12" className="w-full px-2 py-1 border outline-none font-mono-tech text-[11px]" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                )}
              </div>
            )}

            {wType === 'status_list' && (
              <textarea value={wStatusText} onChange={(e) => setWStatusText(e.target.value)} rows={3} placeholder="Label | ok|warn|error|info | Detail" className="w-full px-2 py-1 border outline-none font-mono-tech text-[11px]" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
            )}

            {wType === 'markdown' && (
              <textarea value={wMarkdown} onChange={(e) => setWMarkdown(e.target.value)} rows={3} placeholder="Markdown content..." className="w-full px-2 py-1 border outline-none font-mono-tech text-[11px]" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
            )}

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAddingWidget(false)} className="px-3 py-1 border font-mono-tech text-[10px] cursor-pointer" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                CANCEL
              </button>
              <button type="submit" className="px-3 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer" style={{ backgroundColor: 'var(--accent-bg-strong)', borderColor: 'var(--border-focus)', color: 'var(--accent-primary)' }}>
                SAVE WIDGET
              </button>
            </div>
          </form>
        )}

        {dashboard.widgets.length === 0 ? (
          <div className="border rounded-2xl p-10 text-center text-[13px]" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-panel)', color: 'var(--text-muted)' }}>
            No widgets yet. Add one above or ask {owner?.name ?? 'an agent'} to build this dashboard.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
            {dashboard.widgets.map((widget, idx) => {
              const curSpan = widget.span ?? 6;
              const isDropTarget = dragOverWidgetId === widget.id && draggedWidgetId !== widget.id;
              return (
                <section
                  key={widget.id}
                  data-testid={`dashboard-widget-${widget.id}`}
                  onDragOver={(e) => {
                    if (!draggedWidgetId || draggedWidgetId === widget.id) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (dragOverWidgetId !== widget.id) setDragOverWidgetId(widget.id);
                  }}
                  onDragLeave={() => {
                    if (dragOverWidgetId === widget.id) setDragOverWidgetId(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const srcId = draggedWidgetId || e.dataTransfer.getData('text/plain');
                    setDraggedWidgetId(null);
                    setDragOverWidgetId(null);
                    if (srcId && srcId !== widget.id) {
                      void handleReorderWidgetById(srcId, widget.id);
                    }
                  }}
                  className={`${spanClass(widget.span)} border rounded-xl p-4 flex flex-col justify-between gap-3 cc-interactive-card transition-all`}
                  style={{
                    backgroundColor: 'var(--bg-panel)',
                    borderColor: isDropTarget ? 'var(--accent-primary)' : 'var(--border-subtle)',
                    boxShadow: 'var(--shadow-card)',
                    opacity: draggedWidgetId === widget.id ? 0.55 : 1,
                  }}
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          draggable
                          data-testid={`widget-drag-handle-${widget.id}`}
                          aria-label={`Drag to reorder ${widget.title}`}
                          title="Drag to reorder widget"
                          onDragStart={(e) => {
                            setDraggedWidgetId(widget.id);
                            e.dataTransfer.effectAllowed = 'move';
                            e.dataTransfer.setData('text/plain', widget.id);
                          }}
                          onDragEnd={() => {
                            setDraggedWidgetId(null);
                            setDragOverWidgetId(null);
                          }}
                          className="p-0.5 rounded cursor-grab active:cursor-grabbing opacity-60 hover:opacity-100 cc-hover-surface shrink-0"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <GripVertical className="w-3.5 h-3.5" />
                        </span>
                        <h3 className="cc-section-label truncate">
                          {widget.title}
                        </h3>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => void handleMoveWidget(idx, -1)}
                          className="p-1 rounded cursor-pointer opacity-60 hover:opacity-100 disabled:opacity-25 disabled:cursor-not-allowed cc-hover-surface"
                          style={{ color: 'var(--text-muted)' }}
                          title="Move earlier"
                          aria-label={`Move ${widget.title} earlier`}
                          data-testid={`widget-move-earlier-${widget.id}`}
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === dashboard.widgets.length - 1}
                          onClick={() => void handleMoveWidget(idx, 1)}
                          className="p-1 rounded cursor-pointer opacity-60 hover:opacity-100 disabled:opacity-25 disabled:cursor-not-allowed cc-hover-surface"
                          style={{ color: 'var(--text-muted)' }}
                          title="Move later"
                          aria-label={`Move ${widget.title} later`}
                          data-testid={`widget-move-later-${widget.id}`}
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCycleWidgetSpan(widget.id)}
                          className="px-1.5 py-0.5 rounded border font-mono-tech text-[9.5px] cursor-pointer opacity-75 hover:opacity-100 cc-hover-surface"
                          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                          title="Cycle widget width (3 / 4 / 6 / 12 columns)"
                          aria-label={`Cycle width for ${widget.title}`}
                          data-testid={`widget-cycle-span-${widget.id}`}
                        >
                          {curSpan}/12
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRemoveWidget(widget.id)}
                          className="p-1 rounded cursor-pointer opacity-50 hover:opacity-100 cc-hover-surface"
                          style={{ color: 'var(--text-muted)' }}
                          title="Remove widget"
                          aria-label={`Remove ${widget.title}`}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <WidgetBody widget={widget} resolvedTables={resolvedTables} />
                  </div>

                  <div className="pt-2.5 border-t flex items-center justify-between gap-2 font-mono-tech text-[10px] tabular-nums" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                    <span>
                      {widget.type}
                      {widget.updatedBy ? ` · ${widget.updatedBy}` : ''}
                    </span>
                    <span>{formatShortTime(widget.updatedAt)}</span>
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
}
