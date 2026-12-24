import type { ApprovalGrantHint, ApprovalRecord, ResolveApprovalInput, RiskCategory, RiskTier } from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';
import type { EventBus } from '../runtime/eventBus.js';
import { isStandingGrantEligible } from './policyEngine.js';

export interface ApprovalGateResult {
  approved: boolean;
  edited: boolean;
  executedPayload: Record<string, unknown>;
  approval: ApprovalRecord;
  note?: string;
}

interface PendingWaiter {
  approval: ApprovalRecord;
  resolve: (result: ApprovalGateResult) => void;
  cleanup: () => void;
}

export class ApprovalGate {
  private pending = new Map<string, PendingWaiter>();

  constructor(
    private readonly store: CommandCenterStore,
    private readonly eventBus: EventBus,
  ) {}

  requestApproval(params: {
    jobId: string;
    channelId: string | null;
    agentId: string;
    toolName: string;
    riskTier: RiskTier;
    accountScope: string | null;
    scopeSummary: string;
    payload: Record<string, unknown>;
    grantHint?: ApprovalGrantHint | null;
    riskCategory?: RiskCategory | null;
    riskReason?: string | null;
    signal?: AbortSignal;
  }): Promise<ApprovalGateResult> {
    const approval = this.store.createApproval({
      jobId: params.jobId,
      channelId: params.channelId,
      agentId: params.agentId,
      toolName: params.toolName,
      riskTier: params.riskTier,
      accountScope: params.accountScope,
      scopeSummary: params.scopeSummary,
      payload: params.payload,
      grantHint: params.grantHint ?? null,
      riskCategory: params.riskCategory ?? null,
      riskReason: params.riskReason ?? null,
    });

    const job = this.store.updateJob(params.jobId, { status: 'awaiting_approval' });
    if (job) this.eventBus.emitEvent({ type: 'job_updated', data: job });
    this.store.setAgentStatus(params.agentId, 'awaiting_auth');
    this.eventBus.emitEvent({ type: 'agent_status', data: { agentId: params.agentId, status: 'awaiting_auth' } });
    this.eventBus.emitEvent({ type: 'approval_requested', data: approval });
    this.eventBus.emitEvent({
      type: 'notification',
      data: {
        id: `ntf-${approval.id}`,
        level: 'approval',
        title: `Approval Required (${params.riskTier})`,
        body: `${params.toolName.slice(0, 100)}${params.toolName.length > 100 ? '…' : ''} awaiting authorization`,
        agentId: params.agentId,
        channelId: params.channelId,
        jobId: params.jobId,
        createdAt: new Date().toISOString(),
      },
    });

    const audit = this.store.logAudit({
      jobId: params.jobId,
      agentId: params.agentId,
      actionType: 'approval_requested',
      toolName: params.toolName,
      accountScope: params.accountScope,
      inputSummary: JSON.stringify(params.payload).slice(0, 400),
      outputSummary: params.scopeSummary,
      decision: 'awaiting_approval',
      riskCategory: params.riskCategory ?? null,
      riskReason: params.riskReason ?? null,
    });
    this.eventBus.emitEvent({ type: 'audit_logged', data: audit });

    return new Promise<ApprovalGateResult>((resolve) => {
      const onAbort = () => {
        const waiter = this.pending.get(approval.id);
        if (!waiter) return;
        this.pending.delete(approval.id);
        waiter.cleanup();
        const expired =
          this.store.resolveApprovalRecord(approval.id, {
            status: 'expired',
            decisionNote: 'Operation aborted while awaiting operator approval',
          }) ?? approval;
        this.eventBus.emitEvent({ type: 'approval_resolved', data: expired });
        resolve({
          approved: false,
          edited: false,
          executedPayload: params.payload,
          approval: expired,
          note: 'Aborted while awaiting approval',
        });
      };

      const waiter: PendingWaiter = {
        approval,
        resolve,
        cleanup: () => {
          params.signal?.removeEventListener('abort', onAbort);
        },
      };

      this.pending.set(approval.id, waiter);
      params.signal?.addEventListener('abort', onAbort, { once: true });

      if (params.signal?.aborted) {
        onAbort();
      }
    });
  }

  resolveApproval(approvalId: string, input: ResolveApprovalInput): ApprovalRecord {
    const existing = this.store.getApproval(approvalId);
    if (!existing) {
      const err = new Error(`Approval not found: ${approvalId}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    if (existing.status !== 'pending') {
      const err = new Error(`Approval ${approvalId} is already ${existing.status}`) as Error & { statusCode?: number };
      err.statusCode = 409;
      throw err;
    }

    if (input.decision === 'edit_approve' && (!input.editedPayload || typeof input.editedPayload !== 'object' || Array.isArray(input.editedPayload))) {
      const err = new Error('editedPayload object is required for edit_approve') as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }

    const nextStatus =
      input.decision === 'approve'
        ? 'approved'
        : input.decision === 'edit_approve'
          ? 'edited_approved'
          : 'denied';
    const executedPayload = input.decision === 'edit_approve' ? input.editedPayload! : existing.payload;

    const updated = this.store.resolveApprovalRecord(approvalId, {
      status: nextStatus,
      editedPayload: input.decision === 'edit_approve' ? executedPayload : null,
      decisionNote: input.note ?? null,
    })!;

    // Restore job & agent states when no other approvals are pending for this job
    const job = this.store.updateJob(existing.jobId, { status: 'running' });
    if (job) this.eventBus.emitEvent({ type: 'job_updated', data: job });
    this.store.setAgentStatus(existing.agentId, 'executing');
    this.eventBus.emitEvent({ type: 'agent_status', data: { agentId: existing.agentId, status: 'executing' } });
    this.eventBus.emitEvent({ type: 'approval_resolved', data: updated });

    const auditDecision =
      input.decision === 'approve'
        ? 'user_approved'
        : input.decision === 'deny'
          ? 'user_denied'
          : 'edited_approved';
    const audit = this.store.logAudit({
      jobId: existing.jobId,
      agentId: existing.agentId,
      actionType: 'approval_decision',
      toolName: existing.toolName,
      accountScope: existing.accountScope,
      inputSummary:
        input.decision === 'edit_approve'
          ? `ORIGINAL: ${JSON.stringify(existing.payload).slice(0, 180)} | EDITED: ${JSON.stringify(executedPayload).slice(0, 180)}`
          : JSON.stringify(existing.payload).slice(0, 350),
      outputSummary: input.note ? `${nextStatus}: ${input.note}` : nextStatus,
      decision: auditDecision,
      riskCategory: existing.riskCategory ?? null,
      riskReason: existing.riskReason ?? null,
    });
    this.eventBus.emitEvent({ type: 'audit_logged', data: audit });

    // Optional atomic creation of a scoped, revocable standing approval grant
    if (
      (input.decision === 'approve' || input.decision === 'edit_approve') &&
      input.rememberGrant &&
      existing.grantHint?.eligible === true &&
      isStandingGrantEligible(existing.toolName, existing.riskTier)
    ) {
      const durationHours = input.rememberGrant.durationHours;
      const expiresAt =
        typeof durationHours === 'number' && Number.isFinite(durationHours) && durationHours > 0
          ? new Date(Date.now() + durationHours * 3600_000).toISOString()
          : null;
      const label =
        input.rememberGrant.label?.trim() ||
        `${existing.toolName}${existing.grantHint.domainScope ? ` @ ${existing.grantHint.domainScope}` : ''}`;
      const grant = this.store.createApprovalGrant({
        agentId: existing.agentId,
        toolName: existing.toolName,
        vaultHandle: existing.grantHint.vaultHandle,
        domainScope: existing.grantHint.domainScope,
        accountScope: existing.accountScope,
        label,
        expiresAt,
      });
      this.eventBus.emitEvent({ type: 'approval_grants_updated', data: { agentId: existing.agentId } });
      const grantAudit = this.store.logAudit({
        jobId: existing.jobId,
        agentId: existing.agentId,
        actionType: 'approval_grant_created',
        toolName: existing.toolName,
        accountScope: existing.accountScope,
        inputSummary: JSON.stringify({
          grantId: grant.id,
          vaultHandle: grant.vaultHandle,
          domainScope: grant.domainScope,
          expiresAt: grant.expiresAt,
        }),
        outputSummary: `Standing grant created: ${grant.label}`,
        decision: 'grant_created',
      });
      this.eventBus.emitEvent({ type: 'audit_logged', data: grantAudit });
    }

    const waiter = this.pending.get(approvalId);
    if (waiter) {
      this.pending.delete(approvalId);
      waiter.cleanup();
      waiter.resolve({
        approved: input.decision !== 'deny',
        edited: input.decision === 'edit_approve',
        executedPayload,
        approval: updated,
        note: input.note,
      });
    }

    return updated;
  }

  dispose(): void {
    for (const [id, waiter] of this.pending.entries()) {
      waiter.cleanup();
      const expired =
        this.store.resolveApprovalRecord(id, {
          status: 'expired',
          decisionNote: 'Daemon shutting down',
        }) ?? waiter.approval;
      waiter.resolve({
        approved: false,
        edited: false,
        executedPayload: waiter.approval.payload,
        approval: expired,
        note: 'Daemon shutting down',
      });
    }
    this.pending.clear();
  }
}
