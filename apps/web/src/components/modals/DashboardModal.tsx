import { useState } from 'react';
import type { AgentRecord, DashboardRecord, DashboardWidgetInput } from '@command-center/shared';
import { LayoutDashboard, X } from 'lucide-react';
import { api } from '../../lib/api.js';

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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Create Dashboard"
        className="w-full max-w-md border panel-radius overflow-hidden"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
      >
        <div
          className="px-4 py-3 border-b flex items-center justify-between"
          style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
        >
          <h2 className="font-mono-tech text-xs font-semibold tracking-[0.16em] flex items-center gap-1.5" style={{ color: 'var(--accent-primary)' }}>
            <LayoutDashboard className="w-3.5 h-3.5" />
            CREATE DASHBOARD
          </h2>
          <button type="button" aria-label="Close dashboard modal" onClick={onClose} className="p-1 cursor-pointer" style={{ color: 'var(--text-muted)' }}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-4 space-y-3 text-xs">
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
