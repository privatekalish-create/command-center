import { useMemo } from 'react';
import type { AgentRecord, ApprovalRecord, JobRecord, ResolveApprovalInput } from '@command-center/shared';
import { CheckCircle2, Clock, OctagonX, ShieldAlert, Square } from 'lucide-react';
import { ApprovalCard } from '../console/ApprovalCard.js';
import { AgentAvatarIcon } from '../icons/AgentAvatarIcon.js';
import { triggerHaptic } from '../../lib/mobileBridge.js';

interface MobileApprovalsJobsViewProps {
  agents: AgentRecord[];
  pendingApprovals: ApprovalRecord[];
  pendingApprovalsByAgent?: Record<string, number>;
  jobs: JobRecord[];
  onResolveApproval: (approvalId: string, input: ResolveApprovalInput) => Promise<void>;
  onCancelJob: (jobId: string) => void;
  onStopAll: () => void;
  onJumpToAgent: (agentId: string) => void;
}

function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(iso).toLocaleDateString();
}

export function MobileApprovalsJobsView({
  agents,
  pendingApprovals,
  pendingApprovalsByAgent,
  jobs,
  onResolveApproval,
  onCancelJob,
  onStopAll,
  onJumpToAgent,
}: MobileApprovalsJobsViewProps) {
  const agentMap = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);

  const approvalsByAgent = useMemo(() => {
    if (pendingApprovalsByAgent) return pendingApprovalsByAgent;
    const counts: Record<string, number> = {};
    for (const ap of pendingApprovals) {
      counts[ap.agentId] = (counts[ap.agentId] ?? 0) + 1;
    }
    return counts;
  }, [pendingApprovalsByAgent, pendingApprovals]);

  const activeJobs = useMemo(
    () =>
      jobs.filter(
        (j) => j.status === 'running' || j.status === 'queued' || j.status === 'awaiting_approval',
      ),
    [jobs],
  );

  const recentJobs = useMemo(
    () =>
      jobs
        .filter((j) => j.status === 'completed' || j.status === 'failed' || j.status === 'cancelled')
        .slice(0, 12),
    [jobs],
  );

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3 space-y-5">
      {/* Emergency Stop Banner */}
      {activeJobs.length > 0 && (
        <div
          className="rounded-xl border p-3 flex items-center justify-between gap-3"
          style={{
            backgroundColor: 'var(--status-danger-bg)',
            borderColor: 'rgba(244, 63, 94, 0.35)',
          }}
        >
          <div className="min-w-0">
            <div className="text-[12.5px] font-semibold" style={{ color: 'var(--status-danger-text)' }}>
              {activeJobs.length} active job{activeJobs.length === 1 ? '' : 's'} running
            </div>
            <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              Immediately cancel all queued &amp; running turns
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              void triggerHaptic('heavy');
              onStopAll();
            }}
            className="shrink-0 inline-flex items-center gap-1.5 px-3 min-h-[44px] rounded-lg text-[12px] font-semibold cursor-pointer active:scale-[0.97] transition-transform"
            style={{
              backgroundColor: 'var(--status-danger)',
              color: '#ffffff',
            }}
          >
            <OctagonX className="w-4 h-4" />
            Stop All
          </button>
        </div>
      )}

      {/* Pending Approvals */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-0.5">
          <h2
            className="text-[11px] font-semibold uppercase tracking-[0.06em] flex items-center gap-1.5"
            style={{ color: pendingApprovals.length > 0 ? 'var(--status-warning-text)' : 'var(--text-muted)' }}
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            Pending Approvals
          </h2>
          <span
            className="px-2 py-0.5 rounded-full text-[11px] font-semibold tabular-nums"
            style={{
              backgroundColor:
                pendingApprovals.length > 0 ? 'var(--status-warning-bg)' : 'var(--bg-elevated)',
              color: pendingApprovals.length > 0 ? 'var(--status-warning-text)' : 'var(--text-muted)',
            }}
          >
            {pendingApprovals.length}
          </span>
        </div>

        {pendingApprovals.length === 0 ? (
          <div
            className="rounded-xl border px-4 py-6 text-center space-y-1.5"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <CheckCircle2 className="w-5 h-5 mx-auto" style={{ color: 'var(--status-success)' }} />
            <div className="text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
              All clear
            </div>
            <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
              No agent actions are waiting for your approval.
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {pendingApprovals.map((approval) => {
              const agent = agentMap.get(approval.agentId);
              return (
                <ApprovalCard
                  key={approval.id}
                  approval={approval}
                  agentName={agent?.name}
                  compact
                  onResolve={async (id, input) => {
                    void triggerHaptic(input.decision === 'deny' ? 'medium' : 'light');
                    await onResolveApproval(id, input);
                  }}
                />
              );
            })}
          </div>
        )}
      </section>

      {/* Active Jobs */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-0.5">
          <h2
            className="text-[11px] font-semibold uppercase tracking-[0.06em] flex items-center gap-1.5"
            style={{ color: activeJobs.length > 0 ? 'var(--status-success)' : 'var(--text-muted)' }}
          >
            <Clock className="w-3.5 h-3.5" />
            Active Jobs
          </h2>
          <span
            className="px-2 py-0.5 rounded-full text-[11px] font-semibold tabular-nums"
            style={{
              backgroundColor: activeJobs.length > 0 ? 'var(--status-success-bg)' : 'var(--bg-elevated)',
              color: activeJobs.length > 0 ? 'var(--status-success)' : 'var(--text-muted)',
            }}
          >
            {activeJobs.length}
          </span>
        </div>

        {activeJobs.length === 0 ? (
          <div
            className="rounded-xl border px-4 py-4 text-[12px]"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            No active jobs in the queue.
          </div>
        ) : (
          <div className="space-y-2">
            {activeJobs.map((job) => {
              const agent = job.agentId ? agentMap.get(job.agentId) : undefined;
              const isAwaiting = job.status === 'awaiting_approval';
              return (
                <div
                  key={job.id}
                  className="rounded-xl border p-3 flex items-center gap-3"
                  style={{
                    backgroundColor: 'var(--bg-panel)',
                    borderColor: isAwaiting ? 'var(--status-warning-border)' : 'var(--border-subtle)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (agent) onJumpToAgent(agent.id);
                    }}
                    className="flex-1 min-w-0 flex items-center gap-2.5 text-left cursor-pointer"
                  >
                    {agent ? (
                      <AgentAvatarIcon
                        agent={agent}
                        status={agent.status}
                        pendingApprovalsCount={
                          isAwaiting
                            ? Math.max(1, approvalsByAgent[agent.id] ?? 0)
                            : approvalsByAgent[agent.id] ?? 0
                        }
                        size={32}
                      />
                    ) : (
                      <span
                        className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                        style={{ backgroundColor: 'var(--bg-elevated)' }}
                      >
                        <Clock className="w-4 h-4" style={{ color: 'var(--text-muted)' }} />
                      </span>
                    )}
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                        {agent?.name ?? job.triggerType}
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${isAwaiting ? 'pip-awaiting' : 'pip-executing'}`}
                        />
                        <span className="capitalize">{job.status.replace('_', ' ')}</span>
                        <span>·</span>
                        <span className="tabular-nums">{formatRelativeTime(job.createdAt)}</span>
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    aria-label="Cancel job"
                    onClick={() => {
                      void triggerHaptic('medium');
                      onCancelJob(job.id);
                    }}
                    className="shrink-0 w-11 h-11 rounded-lg border flex items-center justify-center cursor-pointer active:scale-[0.95] transition-transform"
                    style={{
                      backgroundColor: 'var(--status-danger-bg)',
                      borderColor: 'rgba(244, 63, 94, 0.3)',
                      color: 'var(--status-danger-text)',
                    }}
                  >
                    <Square className="w-3.5 h-3.5 fill-current" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Recent Jobs */}
      {recentJobs.length > 0 && (
        <section className="space-y-2">
          <h2
            className="text-[11px] font-semibold uppercase tracking-[0.06em] px-0.5"
            style={{ color: 'var(--text-muted)' }}
          >
            Recent History
          </h2>
          <div
            className="rounded-xl border divide-y overflow-hidden"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            {recentJobs.map((job) => {
              const agent = job.agentId ? agentMap.get(job.agentId) : undefined;
              const statusColor =
                job.status === 'completed'
                  ? 'var(--status-success)'
                  : job.status === 'failed'
                    ? 'var(--status-danger-text)'
                    : 'var(--text-muted)';
              return (
                <button
                  key={job.id}
                  type="button"
                  onClick={() => {
                    if (agent) onJumpToAgent(agent.id);
                  }}
                  className="w-full px-3 py-2.5 flex items-center justify-between gap-2 text-left cursor-pointer cc-hover-surface min-h-[44px]"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                      {agent?.name ?? job.triggerType}
                    </div>
                    <div className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                      {job.triggerType} · {formatRelativeTime(job.finishedAt ?? job.startedAt ?? job.createdAt)}
                    </div>
                  </div>
                  <span className="text-[11px] font-medium capitalize shrink-0" style={{ color: statusColor }}>
                    {job.status}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
