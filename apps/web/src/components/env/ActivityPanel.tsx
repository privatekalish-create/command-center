import { useState } from 'react';
import { formatRiskCategoryLabel, type EnvActivityItem } from '@command-center/shared';
import { Activity, FileText, Globe, KeyRound, TerminalSquare, Wrench } from 'lucide-react';
import { EmptyState } from '../ui/EmptyState.js';

interface ActivityPanelProps {
  items: EnvActivityItem[];
}

const CATEGORIES: Array<{ id: 'all' | EnvActivityItem['category']; label: string }> = [
  { id: 'all', label: 'ALL' },
  { id: 'browser', label: 'BROWSER' },
  { id: 'terminal', label: 'TERM' },
  { id: 'file', label: 'FILES' },
  { id: 'vault', label: 'VAULT' },
  { id: 'tool', label: 'TOOLS' },
];

function categoryIcon(cat: EnvActivityItem['category']) {
  switch (cat) {
    case 'browser':
      return <Globe className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />;
    case 'terminal':
      return <TerminalSquare className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-success)' }} />;
    case 'file':
      return <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />;
    case 'vault':
      return <KeyRound className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />;
    default:
      return <Wrench className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />;
  }
}

export function ActivityPanel({ items }: ActivityPanelProps) {
  const [filter, setFilter] = useState<'all' | EnvActivityItem['category']>('all');
  const visible = filter === 'all' ? items : items.filter((i) => i.category === filter);

  return (
    <div className="flex flex-col h-full gap-2 text-xs">
      <div className="flex flex-wrap gap-1 shrink-0">
        {CATEGORIES.map((c) => {
          const active = filter === c.id;
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => setFilter(c.id)}
              className="px-2 py-0.5 border font-mono-tech text-[9.5px] cursor-pointer"
              style={{
                backgroundColor: active ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                borderColor: active ? 'var(--border-focus)' : 'var(--border-subtle)',
                color: active ? 'var(--accent-primary)' : 'var(--text-muted)',
              }}
            >
              {c.label}
            </button>
          );
        })}
      </div>

      <div className="flex-1 overflow-y-auto space-y-1.5">
        {visible.length === 0 ? (
          <EmptyState
            icon={<Activity className="w-4 h-4" />}
            title="No activity yet"
            description="Browser, terminal, file, and tool events will appear here in real time."
          />
        ) : (
          visible.map((item) => (
            <div
              key={item.id}
              className="px-3 py-2.5 border rounded-xl flex items-start gap-2.5"
              style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', boxShadow: 'var(--highlight-top)' }}
            >
              <div className="mt-0.5">{categoryIcon(item.category)}</div>
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                    <span className="font-mono-tech text-[10.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                      {item.title}
                    </span>
                    {item.decision && (
                      <span
                        data-testid="activity-decision-badge"
                        className="px-1.5 py-0.5 border font-mono-tech text-[8.5px] font-semibold uppercase tracking-wider shrink-0"
                        style={{
                          borderColor:
                            item.decision === 'user_denied'
                              ? 'var(--status-danger)'
                              : item.decision === 'auto_approved'
                                ? 'var(--status-success-muted)'
                                : 'var(--border-default)',
                          backgroundColor:
                            item.decision === 'user_denied'
                              ? 'var(--status-danger-bg)'
                              : item.decision === 'auto_approved'
                                ? 'var(--status-success-bg)'
                                : 'var(--accent-bg)',
                          color:
                            item.decision === 'user_denied'
                              ? 'var(--status-danger-text)'
                              : item.decision === 'auto_approved'
                                ? 'var(--status-success)'
                                : 'var(--accent-primary)',
                        }}
                      >
                        {item.decision}
                      </span>
                    )}
                    {item.riskCategory && item.decision !== 'auto_approved' && (
                      <span
                        data-testid="activity-risk-badge"
                        className="px-1.5 py-0.5 border font-mono-tech text-[8.5px] font-semibold uppercase tracking-wider shrink-0"
                        style={{
                          borderColor: 'var(--accent-primary)',
                          color: 'var(--accent-primary)',
                        }}
                      >
                        {formatRiskCategoryLabel(item.riskCategory)}
                      </span>
                    )}
                  </div>
                  <span className="font-mono-tech text-[9px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                    {new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                  </span>
                </div>
                <div className="font-mono-tech text-[9.5px] truncate" style={{ color: item.status === 'error' ? 'var(--status-danger-text)' : item.status === 'warning' ? 'var(--accent-primary)' : 'var(--text-muted)' }}>
                  {item.riskReason ? `${item.riskReason} · ${item.detail}` : item.detail}
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
