import { useEffect, useState } from 'react';
import {
  countUnseenCompletedFeedbackReports,
  isFeedbackCompletionUnseen,
  type FeedbackKind,
  type FeedbackReportRecord,
  type FeedbackSeverity,
  type FeedbackStatus,
} from '@command-center/shared';
import {
  Bug,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Lightbulb,
  Plus,
  Search,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../../lib/api.js';

interface FeedbackModalProps {
  open: boolean;
  reports: FeedbackReportRecord[];
  defaultGithubRepo: string;
  defaultRelayUrl?: string;
  githubSubmitMode?: 'auto' | 'manual';
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onReportUpdated: (report: FeedbackReportRecord) => void;
  onReportDeleted: (id: string) => void;
  onMarkCompletionSeen?: (id: string) => Promise<void>;
  onMarkAllCompletionsSeen?: () => Promise<void>;
}

const SEVERITY_COLORS: Record<FeedbackSeverity, { color: string; bg: string }> = {
  low: { color: 'var(--text-secondary)', bg: 'var(--bg-elevated)' },
  medium: { color: 'var(--accent-primary)', bg: 'var(--accent-bg)' },
  high: { color: 'var(--status-danger)', bg: 'var(--status-danger-bg)' },
  critical: { color: 'var(--status-danger-text)', bg: 'var(--status-danger-bg)' },
};

function formatReportForClipboard(report: FeedbackReportRecord): string {
  const lines = [
    `## [${report.kind === 'bug' ? 'Bug Report' : 'Feature Request'}] ${report.title}`,
    `- Severity: ${report.severity}`,
    `- Status: ${report.status}`,
  ];
  if (report.component) lines.push(`- Component: ${report.component}`);
  lines.push('', report.summary);
  if (report.stepsToReproduce) lines.push('', '### Steps to Reproduce', report.stepsToReproduce);
  if (report.expectedBehavior) lines.push('', '### Expected Behavior', report.expectedBehavior);
  if (report.actualBehavior) lines.push('', '### Actual Behavior', report.actualBehavior);
  if (report.proposedSolution) lines.push('', '### Proposed Solution', report.proposedSolution);
  return lines.join('\n');
}

export function FeedbackModal({
  open,
  reports,
  defaultGithubRepo,
  defaultRelayUrl = '',
  githubSubmitMode = 'auto',
  onClose,
  onRefresh,
  onReportUpdated,
  onReportDeleted,
  onMarkCompletionSeen,
  onMarkAllCompletionsSeen,
}: FeedbackModalProps) {
  const [kindFilter, setKindFilter] = useState<'all' | FeedbackKind>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | FeedbackStatus>('all');
  const [query, setQuery] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [expandedDiagId, setExpandedDiagId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [pushingId, setPushingId] = useState<string | null>(null);
  const [markingSeenId, setMarkingSeenId] = useState<string | null>(null);
  const [markingAllSeen, setMarkingAllSeen] = useState(false);
  const [inlineRepoId, setInlineRepoId] = useState<string | null>(null);
  const [inlineRepoValue, setInlineRepoValue] = useState(defaultGithubRepo);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create form state
  const [draftKind, setDraftKind] = useState<FeedbackKind>('bug');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftSummary, setDraftSummary] = useState('');
  const [draftSeverity, setDraftSeverity] = useState<FeedbackSeverity>('medium');
  const [draftComponent, setDraftComponent] = useState('');
  const [draftSteps, setDraftSteps] = useState('');
  const [draftExpected, setDraftExpected] = useState('');
  const [draftActual, setDraftActual] = useState('');
  const [draftProposed, setDraftProposed] = useState('');

  useEffect(() => {
    setInlineRepoValue(defaultGithubRepo);
  }, [defaultGithubRepo]);

  const unseenCompletedCount = countUnseenCompletedFeedbackReports(reports);

  const handleCloseWithMarkSeen = () => {
    if (unseenCompletedCount > 0) {
      if (onMarkAllCompletionsSeen) {
        void onMarkAllCompletionsSeen().catch(() => {});
      } else {
        void api
          .markAllFeedbackCompletionsSeen({ markAll: true })
          .then(() => onRefresh())
          .catch(() => {});
      }
    }
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleCloseWithMarkSeen();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, unseenCompletedCount]);

  if (!open) return null;

  const filtered = reports.filter((r) => {
    if (kindFilter !== 'all' && r.kind !== kindFilter) return false;
    if (statusFilter !== 'all' && r.status !== statusFilter) return false;
    if (query.trim()) {
      const q = query.trim().toLowerCase();
      const hay = `${r.title} ${r.summary} ${r.component ?? ''} ${r.agentName ?? ''} ${r.resolvedVersion ?? ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const completedReports = filtered
    .filter((r) => r.status === 'resolved')
    .sort((a, b) => {
      const aUnseen = isFeedbackCompletionUnseen(a) ? 1 : 0;
      const bUnseen = isFeedbackCompletionUnseen(b) ? 1 : 0;
      if (aUnseen !== bUnseen) return bUnseen - aUnseen;
      return (b.resolvedAt ?? b.updatedAt).localeCompare(a.resolvedAt ?? a.updatedAt);
    });
  const activeReports = filtered.filter((r) => r.status !== 'resolved');

  const handleMarkSingleSeen = async (id: string) => {
    setMarkingSeenId(id);
    setError(null);
    try {
      if (onMarkCompletionSeen) {
        await onMarkCompletionSeen(id);
      } else {
        const res = await api.markFeedbackCompletionSeen(id);
        onReportUpdated(res.report);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setMarkingSeenId(null);
    }
  };

  const handleMarkAllSeen = async () => {
    setMarkingAllSeen(true);
    setError(null);
    try {
      if (onMarkAllCompletionsSeen) {
        await onMarkAllCompletionsSeen();
      } else {
        await api.markAllFeedbackCompletionsSeen({ markAll: true });
        await onRefresh();
      }
      setNotice('Marked all completed reports as seen.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setMarkingAllSeen(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftTitle.trim() || !draftSummary.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api.createFeedbackReport({
        kind: draftKind,
        title: draftTitle.trim(),
        summary: draftSummary.trim(),
        severity: draftSeverity,
        component: draftComponent.trim() || null,
        stepsToReproduce: draftKind === 'bug' ? draftSteps.trim() || null : null,
        expectedBehavior: draftKind === 'bug' ? draftExpected.trim() || null : null,
        actualBehavior: draftKind === 'bug' ? draftActual.trim() || null : null,
        proposedSolution: draftKind === 'feature' ? draftProposed.trim() || null : null,
        includeDiagnostics: true,
      });
      setDraftTitle('');
      setDraftSummary('');
      setDraftComponent('');
      setDraftSteps('');
      setDraftExpected('');
      setDraftActual('');
      setDraftProposed('');
      setShowCreate(false);
      await onRefresh();
      setNotice('Report saved to Feedback Hub.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStatusChange = async (id: string, status: FeedbackStatus) => {
    setError(null);
    try {
      const res = await api.updateFeedbackReport(id, { status });
      onReportUpdated(res.report);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCopyMarkdown = async (report: FeedbackReportRecord) => {
    try {
      const full = await api.getFeedbackReport(report.id).catch(() => null);
      const md = full?.markdown ?? formatReportForClipboard(report);
      await navigator.clipboard.writeText(md);
      setCopiedId(report.id);
      window.setTimeout(() => setCopiedId((prev) => (prev === report.id ? null : prev)), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePushGitHub = async (report: FeedbackReportRecord, repoOverride?: string) => {
    const repo = (repoOverride ?? defaultGithubRepo).trim();
    const relay = defaultRelayUrl.trim();
    if (!relay && !repo) {
      setInlineRepoId(report.id);
      setInlineRepoValue('');
      return;
    }
    setPushingId(report.id);
    setError(null);
    setNotice(null);
    try {
      const res = await api.submitFeedbackToGitHub(report.id, repo || undefined);
      onReportUpdated(res.report);
      setInlineRepoId(null);
      setNotice(`GitHub issue created: ${res.issueUrl}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPushingId(null);
    }
  };

  const buildPrefilledUrl = (r: FeedbackReportRecord): string | null => {
    const cleanRepo = defaultGithubRepo
      .trim()
      .replace(/^https?:\/\/github\.com\//i, '')
      .replace(/\.git$/i, '')
      .replace(/\/+$/, '');
    if (!cleanRepo || !/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(cleanRepo)) return null;
    const prefix = r.kind === 'bug' ? '[Bug]' : '[Feature]';
    const params = new URLSearchParams({
      title: `${prefix} ${r.title}`.slice(0, 200),
      body: formatReportForClipboard(r).slice(0, 4000),
      labels: r.kind === 'bug' ? 'bug' : 'enhancement',
    });
    return `https://github.com/${cleanRepo}/issues/new?${params.toString()}`;
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      await api.deleteFeedbackReport(id);
      onReportDeleted(id);
      setConfirmDeleteId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 cc-backdrop-in"
      style={{ backgroundColor: 'var(--backdrop-bg)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)' }}
      onClick={handleCloseWithMarkSeen}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Feedback Hub"
        className="w-full max-w-4xl max-h-[88vh] flex flex-col border panel-radius overflow-hidden cc-modal-in"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', boxShadow: 'var(--shadow-modal)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-5 py-3.5 border-b shrink-0 gap-3"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface)' }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg flex items-center justify-center border shrink-0" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}>
              <Bug className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-[15px] font-semibold tracking-[-0.015em]" style={{ color: 'var(--text-primary)' }}>
                  Feedback Hub
                </h2>
                <span
                  className="px-2 py-0.5 border rounded-full text-[10px] font-medium"
                  style={{
                    backgroundColor: githubSubmitMode === 'auto' ? 'var(--status-success-bg)' : 'var(--accent-bg)',
                    borderColor: githubSubmitMode === 'auto' ? 'rgba(16,185,129,0.3)' : 'color-mix(in srgb, var(--accent-primary) 30%, transparent)',
                    color: githubSubmitMode === 'auto' ? 'var(--status-success)' : 'var(--accent-primary)',
                  }}
                >
                  {githubSubmitMode === 'auto' ? 'Auto-submit' : 'Approval card'}
                </span>
                {defaultRelayUrl.trim() && (
                  <span
                    className="px-2 py-0.5 border rounded-full text-[10px] font-medium"
                    style={{
                      backgroundColor: 'var(--bg-panel)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    Relay
                  </span>
                )}
              </div>
              <p className="text-[12px] truncate" style={{ color: 'var(--text-muted)' }}>
                Bug reports and feature requests with sanitized diagnostics
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowCreate((v) => !v)}
              className="h-7 flex items-center gap-1.5 px-2.5 rounded-md text-[12px] font-medium cursor-pointer hover:brightness-110"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#090a0d',
              }}
            >
              <Plus className="w-3.5 h-3.5" />
              New report
            </button>
            <button
              type="button"
              onClick={handleCloseWithMarkSeen}
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface"
              style={{ color: 'var(--text-muted)' }}
              aria-label="Close Feedback Hub"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Notices */}
        {(error || notice) && (
          <div
            className="px-4 py-2 border-b font-mono-tech text-[11px] flex items-center justify-between"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: error ? 'var(--status-danger-bg)' : 'var(--status-success-bg)',
              color: error ? 'var(--status-danger-text)' : 'var(--status-success)',
            }}
          >
            <span className="truncate">{error || notice}</span>
            <button
              type="button"
              className="ml-2 cursor-pointer"
              onClick={() => {
                setError(null);
                setNotice(null);
              }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Filter bar */}
        <div
          className="px-4 py-2.5 border-b flex flex-wrap items-center gap-2 shrink-0"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          {(['all', 'bug', 'feature'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setKindFilter(k)}
              className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] tracking-wider cursor-pointer"
              style={{
                backgroundColor: kindFilter === k ? 'var(--accent-bg)' : 'var(--bg-elevated)',
                borderColor: kindFilter === k ? 'var(--accent-primary)' : 'var(--border-subtle)',
                color: kindFilter === k ? 'var(--accent-primary)' : 'var(--text-secondary)',
              }}
            >
              {k === 'all' ? 'ALL' : k === 'bug' ? 'BUGS' : 'FEATURES'}
            </button>
          ))}

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | FeedbackStatus)}
            className="px-2 py-1 border control-radius font-mono-tech text-[10px] outline-none"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          >
            <option value="all">All Statuses</option>
            <option value="open">Open</option>
            <option value="triaged">Triaged</option>
            <option value="resolved">Resolved</option>
            <option value="dismissed">Dismissed</option>
          </select>

          <div className="relative flex-1 min-w-[160px]">
            <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search title, summary, component..."
              className="w-full pl-7 pr-2.5 py-1 border control-radius text-xs outline-none"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {showCreate && (
            <form
              onSubmit={handleCreate}
              className="p-3 border control-radius space-y-2.5"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--accent-primary)' }}
            >
              <div className="flex flex-wrap gap-2 items-center justify-between">
                <span className="font-mono-tech text-[10.5px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                  NEW FEEDBACK REPORT
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setDraftKind('bug')}
                    className="px-2 py-0.5 border control-radius font-mono-tech text-[10px] cursor-pointer"
                    style={{
                      backgroundColor: draftKind === 'bug' ? 'var(--status-danger-bg)' : 'var(--bg-surface)',
                      borderColor: draftKind === 'bug' ? 'var(--status-danger)' : 'var(--border-subtle)',
                      color: draftKind === 'bug' ? 'var(--status-danger-text)' : 'var(--text-secondary)',
                    }}
                  >
                    BUG
                  </button>
                  <button
                    type="button"
                    onClick={() => setDraftKind('feature')}
                    className="px-2 py-0.5 border control-radius font-mono-tech text-[10px] cursor-pointer"
                    style={{
                      backgroundColor: draftKind === 'feature' ? 'var(--accent-bg)' : 'var(--bg-surface)',
                      borderColor: draftKind === 'feature' ? 'var(--accent-primary)' : 'var(--border-subtle)',
                      color: draftKind === 'feature' ? 'var(--accent-primary)' : 'var(--text-secondary)',
                    }}
                  >
                    FEATURE
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  required
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  placeholder="Short title..."
                  className="sm:col-span-2 px-2.5 py-1.5 border control-radius text-xs outline-none"
                  style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                />
                <div className="flex gap-2">
                  <select
                    value={draftSeverity}
                    onChange={(e) => setDraftSeverity(e.target.value as FeedbackSeverity)}
                    className="px-2 py-1.5 border control-radius font-mono-tech text-[10px] outline-none flex-1"
                    style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                  >
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="critical">Critical</option>
                  </select>
                  <input
                    value={draftComponent}
                    onChange={(e) => setDraftComponent(e.target.value)}
                    placeholder="Component"
                    className="px-2 py-1.5 border control-radius text-xs outline-none w-24"
                    style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                  />
                </div>
              </div>

              <textarea
                required
                rows={3}
                value={draftSummary}
                onChange={(e) => setDraftSummary(e.target.value)}
                placeholder="Describe the bug or feature request..."
                className="w-full px-2.5 py-1.5 border control-radius text-xs outline-none resize-y"
                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              />

              {draftKind === 'bug' ? (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <textarea
                    rows={2}
                    value={draftSteps}
                    onChange={(e) => setDraftSteps(e.target.value)}
                    placeholder="Steps to reproduce (optional)"
                    className="px-2.5 py-1.5 border control-radius text-xs outline-none resize-y"
                    style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                  />
                  <textarea
                    rows={2}
                    value={draftExpected}
                    onChange={(e) => setDraftExpected(e.target.value)}
                    placeholder="Expected behavior (optional)"
                    className="px-2.5 py-1.5 border control-radius text-xs outline-none resize-y"
                    style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                  />
                  <textarea
                    rows={2}
                    value={draftActual}
                    onChange={(e) => setDraftActual(e.target.value)}
                    placeholder="Actual behavior (optional)"
                    className="px-2.5 py-1.5 border control-radius text-xs outline-none resize-y"
                    style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                  />
                </div>
              ) : (
                <textarea
                  rows={2}
                  value={draftProposed}
                  onChange={(e) => setDraftProposed(e.target.value)}
                  placeholder="Proposed solution (optional)"
                  className="w-full px-2.5 py-1.5 border control-radius text-xs outline-none resize-y"
                  style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                />
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                >
                  CANCEL
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-3 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-60"
                  style={{
                    backgroundColor: 'var(--accent-bg)',
                    borderColor: 'var(--accent-primary)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  {busy ? 'SAVING...' : 'SUBMIT REPORT'}
                </button>
              </div>
            </form>
          )}

          {filtered.length === 0 ? (
            <div className="py-12 text-center font-mono-tech text-xs" style={{ color: 'var(--text-muted)' }}>
              No feedback reports match your filter.
            </div>
          ) : (
            (() => {
              const renderReportCard = (r: FeedbackReportRecord) => {
                const sevStyle = SEVERITY_COLORS[r.severity] ?? SEVERITY_COLORS.medium;
                const diagOpen = expandedDiagId === r.id;
                const isCompleted = r.status === 'resolved';
                const isUnseen = isFeedbackCompletionUnseen(r);
                const resolvedIssueNum = r.resolvedIssueNumber ?? r.githubIssueNumber;

                return (
                  <div
                    key={r.id}
                    data-testid={`feedback-report-card-${r.id}`}
                    className="p-3 border control-radius space-y-2"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: isUnseen
                        ? 'var(--status-success)'
                        : isCompleted
                          ? 'var(--status-success-muted)'
                          : 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 border control-radius font-mono-tech text-[9.5px] font-semibold uppercase"
                            style={{
                              backgroundColor: r.kind === 'bug' ? 'var(--status-danger-bg)' : 'var(--accent-bg)',
                              borderColor: r.kind === 'bug' ? 'var(--status-danger)' : 'var(--accent-primary)',
                              color: r.kind === 'bug' ? 'var(--status-danger-text)' : 'var(--accent-primary)',
                            }}
                          >
                            {r.kind === 'bug' ? <Bug className="w-3 h-3" /> : <Lightbulb className="w-3 h-3" />}
                            {r.kind}
                          </span>
                          {isCompleted && (
                            <span
                              data-testid={`feedback-completed-badge-${r.id}`}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 border control-radius font-mono-tech text-[9.5px] font-semibold uppercase"
                              style={{
                                backgroundColor: 'var(--status-success-bg)',
                                borderColor: 'var(--status-success)',
                                color: 'var(--status-success)',
                              }}
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              Completed{r.resolvedVersion ? ` · v${r.resolvedVersion}` : ''}
                            </span>
                          )}
                          {isUnseen && (
                            <span
                              data-testid={`feedback-unseen-pill-${r.id}`}
                              className="px-1.5 py-0.5 rounded-full font-mono-tech text-[9px] font-bold uppercase"
                              style={{
                                backgroundColor: 'var(--status-success)',
                                color: '#090a0d',
                              }}
                            >
                              NEW
                            </span>
                          )}
                          {isCompleted && resolvedIssueNum && (
                            <span
                              className="px-1.5 py-0.5 border control-radius font-mono-tech text-[9.5px]"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--accent-primary)',
                              }}
                            >
                              #{resolvedIssueNum}
                            </span>
                          )}
                          <span
                            className="px-1.5 py-0.5 border control-radius font-mono-tech text-[9.5px] uppercase"
                            style={{ backgroundColor: sevStyle.bg, borderColor: 'var(--border-subtle)', color: sevStyle.color }}
                          >
                            {r.severity}
                          </span>
                          {r.component && (
                            <span
                              className="px-1.5 py-0.5 border control-radius font-mono-tech text-[9.5px]"
                              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                            >
                              {r.component}
                            </span>
                          )}
                          {r.agentName && (
                            <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                              via {r.agentName}
                            </span>
                          )}
                        </div>
                        <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {r.title}
                        </h3>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {isUnseen && (
                          <button
                            type="button"
                            data-testid={`feedback-mark-seen-${r.id}`}
                            disabled={markingSeenId === r.id}
                            onClick={() => void handleMarkSingleSeen(r.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-50"
                            style={{
                              backgroundColor: 'var(--status-success-bg)',
                              borderColor: 'var(--status-success-muted)',
                              color: 'var(--status-success)',
                            }}
                          >
                            <Check className="w-3 h-3" />
                            {markingSeenId === r.id ? 'SAVING...' : 'MARK SEEN'}
                          </button>
                        )}
                        <select
                          value={r.status}
                          onChange={(e) => void handleStatusChange(r.id, e.target.value as FeedbackStatus)}
                          className="px-2 py-1 border control-radius font-mono-tech text-[10px] outline-none shrink-0"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                        >
                          <option value="open">Open</option>
                          <option value="triaged">Triaged</option>
                          <option value="resolved">Resolved</option>
                          <option value="dismissed">Dismissed</option>
                        </select>
                      </div>
                    </div>

                    <p className="text-xs whitespace-pre-wrap" style={{ color: 'var(--text-secondary)' }}>
                      {r.summary}
                    </p>

                    {r.kind === 'bug' && (r.stepsToReproduce || r.expectedBehavior || r.actualBehavior) && (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                        {r.stepsToReproduce && (
                          <div className="p-2 border control-radius" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                            <div className="font-mono-tech text-[9.5px] mb-0.5" style={{ color: 'var(--text-muted)' }}>STEPS</div>
                            <div className="whitespace-pre-wrap" style={{ color: 'var(--text-secondary)' }}>{r.stepsToReproduce}</div>
                          </div>
                        )}
                        {r.expectedBehavior && (
                          <div className="p-2 border control-radius" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                            <div className="font-mono-tech text-[9.5px] mb-0.5" style={{ color: 'var(--text-muted)' }}>EXPECTED</div>
                            <div className="whitespace-pre-wrap" style={{ color: 'var(--text-secondary)' }}>{r.expectedBehavior}</div>
                          </div>
                        )}
                        {r.actualBehavior && (
                          <div className="p-2 border control-radius" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                            <div className="font-mono-tech text-[9.5px] mb-0.5" style={{ color: 'var(--text-muted)' }}>ACTUAL</div>
                            <div className="whitespace-pre-wrap" style={{ color: 'var(--text-secondary)' }}>{r.actualBehavior}</div>
                          </div>
                        )}
                      </div>
                    )}

                    {r.kind === 'feature' && r.proposedSolution && (
                      <div className="p-2 border control-radius text-[11px]" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                        <div className="font-mono-tech text-[9.5px] mb-0.5" style={{ color: 'var(--text-muted)' }}>PROPOSED SOLUTION</div>
                        <div className="whitespace-pre-wrap" style={{ color: 'var(--text-secondary)' }}>{r.proposedSolution}</div>
                      </div>
                    )}

                    {r.diagnostics && (
                      <div>
                        <button
                          type="button"
                          onClick={() => setExpandedDiagId(diagOpen ? null : r.id)}
                          className="flex items-center gap-1 font-mono-tech text-[10px] cursor-pointer"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {diagOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                          Sanitized Diagnostics (v{r.diagnostics.appVersion} · {r.diagnostics.platform})
                        </button>
                        {diagOpen && (
                          <pre
                            className="mt-1 p-2 border control-radius font-mono-tech text-[10px] overflow-x-auto"
                            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                          >
                            {JSON.stringify(r.diagnostics, null, 2)}
                          </pre>
                        )}
                      </div>
                    )}

                    {inlineRepoId === r.id && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <input
                          type="text"
                          value={inlineRepoValue}
                          onChange={(e) => setInlineRepoValue(e.target.value)}
                          placeholder="owner/repo"
                          className="px-2 py-1 border control-radius font-mono-tech text-[10.5px] outline-none flex-1 min-w-[160px]"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                        />
                        <button
                          type="button"
                          disabled={!inlineRepoValue.trim() || pushingId === r.id}
                          onClick={() => void handlePushGitHub(r, inlineRepoValue)}
                          className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer disabled:opacity-60"
                          style={{
                            backgroundColor: 'var(--accent-bg)',
                            borderColor: 'var(--accent-primary)',
                            color: 'var(--accent-primary)',
                          }}
                        >
                          CREATE ISSUE
                        </button>
                        <button
                          type="button"
                          onClick={() => setInlineRepoId(null)}
                          className="px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
                          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                        >
                          CANCEL
                        </button>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                      <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                        Created {new Date(r.createdAt).toLocaleString()}
                        {isCompleted && r.resolvedAt ? ` · Completed ${new Date(r.resolvedAt).toLocaleString()}` : ''}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleCopyMarkdown(r)}
                          className="flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer hover:brightness-110"
                          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                        >
                          {copiedId === r.id ? <Check className="w-3 h-3" style={{ color: 'var(--status-success)' }} /> : <Copy className="w-3 h-3" />}
                          {copiedId === r.id ? 'COPIED' : 'COPY MD'}
                        </button>

                        {r.githubIssueUrl ? (
                          <a
                            href={r.githubIssueUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] hover:brightness-110"
                            style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success)', color: 'var(--status-success)' }}
                          >
                            <ExternalLink className="w-3 h-3" />
                            ISSUE #{r.githubIssueNumber ?? 'LINK'}
                          </a>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={pushingId === r.id}
                              onClick={() => void handlePushGitHub(r)}
                              className="flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer hover:brightness-110 disabled:opacity-60"
                              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}
                            >
                              <Send className="w-3 h-3" />
                              {pushingId === r.id ? 'PUSHING...' : 'PUSH TO GITHUB'}
                            </button>
                            {(() => {
                              const prefill = buildPrefilledUrl(r);
                              return prefill ? (
                                <a
                                  href={prefill}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] hover:brightness-110"
                                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                                  title="Open a pre-filled GitHub issue in your browser"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                  OPEN ON GITHUB
                                </a>
                              ) : null;
                            })()}
                          </>
                        )}

                        {confirmDeleteId === r.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleDelete(r.id)}
                              className="px-2 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
                              style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}
                            >
                              CONFIRM DELETE
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
                              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                            >
                              NO
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(r.id)}
                            className="p-1 border control-radius cursor-pointer hover:brightness-110"
                            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                            title="Delete report"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              };

              return (
                <div className="space-y-5">
                  {completedReports.length > 0 && (
                    <section data-testid="feedback-recently-completed-section" className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2">
                          <CheckCircle2 className="w-3.5 h-3.5" style={{ color: 'var(--status-success)' }} />
                          <span className="font-mono-tech text-[10.5px] font-semibold tracking-wider uppercase" style={{ color: 'var(--status-success)' }}>
                            Recently Completed ({completedReports.length})
                          </span>
                          {unseenCompletedCount > 0 && (
                            <span
                              className="px-1.5 py-0.5 rounded-full font-mono-tech text-[9.5px] font-bold"
                              style={{ backgroundColor: 'var(--status-success-bg)', color: 'var(--status-success)' }}
                            >
                              {unseenCompletedCount} new
                            </span>
                          )}
                        </div>
                        {unseenCompletedCount > 0 && (
                          <button
                            type="button"
                            data-testid="feedback-mark-all-seen-btn"
                            disabled={markingAllSeen}
                            onClick={() => void handleMarkAllSeen()}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-50"
                            style={{
                              backgroundColor: 'var(--status-success-bg)',
                              borderColor: 'var(--status-success-muted)',
                              color: 'var(--status-success)',
                            }}
                          >
                            <CheckCheck className="w-3 h-3" />
                            {markingAllSeen ? 'MARKING...' : 'MARK ALL SEEN'}
                          </button>
                        )}
                      </div>
                      <div className="space-y-2.5">{completedReports.map(renderReportCard)}</div>
                    </section>
                  )}

                  {activeReports.length > 0 && (
                    <section data-testid="feedback-open-items-section" className="space-y-2.5">
                      {completedReports.length > 0 && (
                        <div className="pt-2 border-t flex items-center gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
                          <span className="font-mono-tech text-[10.5px] font-semibold tracking-wider uppercase" style={{ color: 'var(--text-muted)' }}>
                            Open &amp; Active Items ({activeReports.length})
                          </span>
                        </div>
                      )}
                      <div className="space-y-2.5">{activeReports.map(renderReportCard)}</div>
                    </section>
                  )}
                </div>
              );
            })()
          )}
        </div>
      </div>
    </div>
  );
}
