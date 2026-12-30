import { useEffect, useState } from 'react';
import type { AgentRecord, DashboardRecord, DashboardWidgetInput, PublishedSiteRecord } from '@command-center/shared';
import { Globe, LayoutDashboard, Plus, X } from 'lucide-react';
import { api } from '../../lib/api.js';
import { PublishedSitesPanel } from './PublishedSitesPanel.js';

interface DashboardModalProps {
  open: boolean;
  agents: AgentRecord[];
  onClose: () => void;
  onCreated: (dashboard: DashboardRecord) => void;
}

type TemplateId = 'blank' | 'ops_kpi' | 'project_tracker';

function buildTemplateWidgets(template: TemplateId): DashboardWidgetInput[] {
  if (template === 'ops_kpi') {
    return [
      { type: 'kpi', title: 'Open Objectives', value: 0, tone: 'accent', span: 3, subtitle: 'Tracked goals' },
      { type: 'kpi', title: 'Completed Today', value: 0, tone: 'success', span: 3, subtitle: 'Verified ops' },
      { type: 'kpi', title: 'Alerts', value: 0, tone: 'danger', span: 3, subtitle: 'Needs attention' },
      { type: 'kpi', title: 'Uptime', value: '100%', tone: 'success', span: 3, subtitle: 'Daemon link' },
      {
        type: 'status_list',
        title: 'Live Checklist',
        span: 6,
        items: [{ label: 'Initial Board Setup', status: 'ok', detail: 'Ready for agent updates' }],
      },
      {
        type: 'bar_chart',
        title: 'Throughput',
        span: 6,
        items: [
          { label: 'Mon', value: 2, tone: 'success' },
          { label: 'Tue', value: 4, tone: 'success' },
          { label: 'Wed', value: 3, tone: 'accent' },
        ],
      },
    ];
  }
  if (template === 'project_tracker') {
    return [
      {
        type: 'table',
        title: 'Milestone Tracker',
        span: 8,
        columns: ['Milestone', 'Owner', 'Status'],
        rows: [
          ['Kickoff & Scope', 'Coordinator', 'Active'],
          ['Implementation', 'Engineer', 'Queued'],
        ],
      },
      {
        type: 'markdown',
        title: 'Project Brief',
        span: 4,
        markdown: 'Ask your assigned owner agent to maintain milestones, risks, and status updates here.',
      },
    ];
  }
  return [];
}

export function DashboardModal({ open, agents, onClose, onCreated }: DashboardModalProps) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [ownerAgentId, setOwnerAgentId] = useState('');
  const [template, setTemplate] = useState<TemplateId>('ops_kpi');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sites, setSites] = useState<PublishedSiteRecord[]>([]);

  useEffect(() => {
    if (!open) return;
    void api
      .listSites()
      .then((list) => setSites(list))
      .catch(() => {
        // Sites endpoint optional until wired
      });
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('Title is required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const created = await api.createDashboard({
        title: title.trim(),
        description: description.trim(),
        ownerAgentId: ownerAgentId || agents[0]?.id || null,
        widgets: buildTemplateWidgets(template),
        createdBy: 'user',
      });
      setTitle('');
      setDescription('');
      setTemplate('ops_kpi');
      onCreated(created);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 cc-backdrop-in"
      style={{ backgroundColor: 'var(--backdrop-bg)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Create Dashboard"
        className="w-full max-w-lg border panel-radius overflow-hidden cc-modal-in"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', boxShadow: 'var(--shadow-modal)' }}
      >
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between gap-3"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg flex items-center justify-center border shrink-0" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}>
              <LayoutDashboard className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold tracking-[-0.015em]" style={{ color: 'var(--text-primary)' }}>
                Create Dashboard
              </h2>
              <p className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                Agent-maintained live bento dashboard
              </p>
            </div>
          </div>
          <button type="button" aria-label="Close dashboard modal" onClick={onClose} className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface" style={{ color: 'var(--text-muted)' }}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-3.5 text-xs">
          {error && (
            <div className="p-2 border" style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger)' }}>
              {error}
            </div>
          )}

          <label className="block space-y-1">
            <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>TITLE</span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Weekly Release Deck"
              className="w-full px-2.5 py-1.5 border outline-none"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              required
            />
          </label>

          <label className="block space-y-1">
            <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>DESCRIPTION</span>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What this dashboard tracks"
              className="w-full px-2.5 py-1.5 border outline-none"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>OWNER AGENT</span>
              <select
                value={ownerAgentId}
                onChange={(e) => setOwnerAgentId(e.target.value)}
                className="w-full px-2 py-1.5 border outline-none"
                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              >
                <option value="">-- First Available --</option>
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>STARTER TEMPLATE</span>
              <select
                value={template}
                onChange={(e) => setTemplate(e.target.value as TemplateId)}
                className="w-full px-2 py-1.5 border outline-none"
                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              >
                <option value="ops_kpi">Operations KPI Deck</option>
                <option value="project_tracker">Project Tracker</option>
                <option value="blank">Blank Canvas</option>
              </select>
            </label>
          </div>

          <button
            type="button"
            data-testid="dashboard-add-usage-widget-btn"
            onClick={() => {
              setTemplate('blank');
              setTitle((prev) => prev.trim() || 'Usage & Spend');
              setDescription((prev) => prev.trim() || 'Live token & USD usage tracking');
            }}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer hover:brightness-115"
            style={{
              backgroundColor: 'var(--status-success-bg)',
              borderColor: 'var(--status-success-muted)',
              color: 'var(--status-success)',
            }}
          >
            <Plus className="w-3.5 h-3.5" />
            + USAGE &amp; SPEND WIDGET
          </button>

          <div
            className="pt-3 border-t space-y-2"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center gap-1.5 font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
              <Globe className="w-3 h-3" />
              PUBLISHED SITES
            </div>
            <PublishedSitesPanel
              sites={sites}
              agents={agents}
              onSitesChange={setSites}
            />
          </div>

          <div className="pt-2 flex justify-end gap-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <button type="button" onClick={onClose} className="px-3 py-1.5 border font-mono-tech text-[10px] cursor-pointer" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
              CANCEL
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: 'var(--accent-bg-strong)', borderColor: 'var(--border-focus)', color: 'var(--accent-primary)' }}
            >
              {saving ? 'CREATING...' : 'CREATE'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
