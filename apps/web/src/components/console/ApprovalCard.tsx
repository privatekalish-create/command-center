import { useState } from 'react';
import {
  formatRiskCategoryLabel,
  type ApprovalRecord,
  type ResolveApprovalInput,
} from '@command-center/shared';
import { Check, ChevronDown, ChevronRight, Edit3, Lock, ShieldAlert, X } from 'lucide-react';
import { ApprovalShieldIcon } from '../icons/BrandIcons.js';

interface ApprovalCardProps {
  approval: ApprovalRecord;
  agentName?: string;
  compact?: boolean;
  onResolve: (approvalId: string, input: ResolveApprovalInput) => Promise<void>;
}

export function ApprovalCard({ approval, agentName, compact = false, onResolve }: ApprovalCardProps) {
  const [editing, setEditing] = useState(false);
  const [denying, setDenying] = useState(false);
  const [showPayload, setShowPayload] = useState(false);
  const [payloadText, setPayloadText] = useState(() => JSON.stringify(approval.payload, null, 2));
  const [note, setNote] = useState('');
  const [rememberDuration, setRememberDuration] = useState<'' | '24' | '168' | '720' | '2160' | 'forever'>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canRemember = Boolean(approval.grantHint?.eligible);
  const isPayment = approval.riskTier === 'FINANCIAL' || approval.toolName === 'vault_fill_card';
  const isHardFloor = ['FINANCIAL', 'DESTRUCTIVE', 'SETTINGS_CHANGE'].includes(approval.riskTier);

  const stripeColor = isHardFloor ? 'var(--status-danger)' : 'var(--status-warning)';
  const accentText = isHardFloor ? 'var(--status-danger-text)' : 'var(--status-warning-text)';
  const tintBg = isHardFloor ? 'var(--status-danger-bg)' : 'var(--status-warning-bg)';
  const borderCol = isHardFloor ? 'rgba(244, 63, 94, 0.30)' : 'var(--status-warning-border)';

  const handleAction = async (decision: ResolveApprovalInput['decision']) => {
    setError(null);
    let editedPayload: Record<string, unknown> | undefined;
    if (decision === 'edit_approve') {
      try {
        const parsed = JSON.parse(payloadText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          setError('Edited payload must be a JSON object.');
          return;
        }
        editedPayload = parsed as Record<string, unknown>;
      } catch (err) {
        setError(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
    }

    setBusy(true);
    try {
      const rememberGrant =
        (decision === 'approve' || decision === 'edit_approve') && canRemember && rememberDuration
          ? {
              durationHours: rememberDuration === 'forever' ? null : Number(rememberDuration),
            }
          : undefined;
      await onResolve(approval.id, {
        decision,
        editedPayload,
        note: note.trim() || undefined,
        ...(rememberGrant ? { rememberGrant } : {}),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="border rounded-xl overflow-hidden flex cc-modal-in"
      style={{
        backgroundColor: 'var(--bg-panel)',
        borderColor: borderCol,
        boxShadow: 'var(--shadow-card)',
      }}
      role="alert"
    >
      <div className="w-[3px] shrink-0" style={{ backgroundColor: stripeColor }} />
      <div className={`flex-1 min-w-0 ${compact ? 'p-3' : 'p-4'} space-y-3`}>
        {/* Header */}
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="w-6 h-6 rounded-md flex items-center justify-center shrink-0"
              style={{ backgroundColor: tintBg, color: stripeColor }}
            >
              <ApprovalShieldIcon className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0">
              <div className="text-[12.5px] font-semibold leading-tight" style={{ color: accentText }}>
                {isPayment ? 'Payment approval required' : 'Approval required'}
              </div>
              <div className="flex items-center gap-1.5 font-mono-tech text-[10.5px] mt-0.5 flex-wrap" style={{ color: 'var(--text-muted)' }}>
                {agentName && <span style={{ color: 'var(--text-secondary)' }}>{agentName}</span>}
                {agentName && <span>→</span>}
                <span className="break-all" style={{ color: 'var(--text-primary)' }}>
                  {approval.toolName}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {approval.riskCategory && (
              <span
                data-testid="approval-risk-category"
                className="px-2 py-0.5 rounded-full border text-[10px] font-medium"
                style={{
                  borderColor: 'color-mix(in srgb, var(--accent-primary) 28%, transparent)',
                  backgroundColor: 'var(--accent-bg)',
                  color: 'var(--accent-primary)',
                }}
              >
                {formatRiskCategoryLabel(approval.riskCategory)}
              </span>
            )}
            <span
              className="px-2 py-0.5 rounded-full border font-mono-tech text-[10px] font-medium"
              style={{
                borderColor: borderCol,
                backgroundColor: tintBg,
                color: accentText,
              }}
            >
              {approval.riskTier}
            </span>
            {approval.accountScope && (
              <span
                className="px-2 py-0.5 rounded-full border font-mono-tech text-[10px]"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-secondary)',
                }}
              >
                {approval.accountScope}
              </span>
            )}
          </div>
        </div>

        {/* Plain-language summary */}
        <div className="space-y-1.5">
          {approval.riskReason && (
            <div
              data-testid="approval-risk-reason"
              className="text-[12.5px] font-medium leading-snug"
              style={{ color: 'var(--text-primary)' }}
            >
              {approval.riskReason}
            </div>
          )}
          <p className="text-[12px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {approval.scopeSummary}
          </p>
        </div>

        {error && (
          <div
            className="px-2.5 py-2 rounded-lg border text-[11.5px] flex items-center gap-1.5"
            style={{
              borderColor: 'rgba(244, 63, 94, 0.35)',
              backgroundColor: 'var(--status-danger-bg)',
              color: 'var(--status-danger-text)',
            }}
          >
            <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Payment Summary */}
        {!editing && isPayment && (
          <div
            data-testid="payment-approval-summary"
            className="grid grid-cols-2 gap-3 p-3 rounded-lg border text-[12px]"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-default)' }}
          >
            <div>
              <div className="cc-section-label text-[9.5px]">Merchant</div>
              <div className="font-medium truncate mt-0.5" style={{ color: 'var(--text-primary)' }}>
                {String(approval.payload.merchant ?? approval.payload.domain ?? 'Checkout page')}
              </div>
            </div>
            <div>
              <div className="cc-section-label text-[9.5px]">Total</div>
              <div className="font-semibold font-mono-tech tabular-nums mt-0.5" style={{ color: 'var(--accent-primary)' }}>
                {String(approval.payload.total ?? approval.payload.amount ?? 'See page')}
              </div>
            </div>
            <div>
              <div className="cc-section-label text-[9.5px]">Item</div>
              <div className="truncate mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                {String(approval.payload.item ?? approval.toolName)}
              </div>
            </div>
            <div>
              <div className="cc-section-label text-[9.5px]">Card</div>
              <div className="font-mono-tech font-medium tabular-nums mt-0.5" style={{ color: 'var(--status-success)' }}>
                {approval.payload.cardLast4
                  ? `${String(approval.payload.cardBrand ?? 'Card')} •••• ${String(approval.payload.cardLast4)}`
                  : 'Vault handle'}
              </div>
            </div>
          </div>
        )}

        {/* Collapsible Technical Parameters / JSON Editor */}
        {editing ? (
          <textarea
            value={payloadText}
            onChange={(e) => setPayloadText(e.target.value)}
            rows={compact ? 5 : 7}
            className="w-full p-2.5 rounded-lg border outline-none font-mono-tech text-[11px] leading-relaxed resize-y"
            style={{
              backgroundColor: 'var(--bg-code)',
              borderColor: 'var(--border-focus)',
              color: 'var(--text-primary)',
            }}
            aria-label="Edit tool payload JSON"
          />
        ) : (
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={() => setShowPayload((v) => !v)}
              className="inline-flex items-center gap-1 text-[11.5px] font-medium cursor-pointer hover:brightness-125"
              style={{ color: 'var(--text-muted)' }}
            >
              {showPayload ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              <span>{showPayload ? 'Hide parameters' : 'Technical details / parameters'}</span>
            </button>
            {showPayload && (
              <pre
                className="p-3 rounded-lg border overflow-x-auto font-mono-tech text-[11px] leading-snug max-h-48 m-0"
                style={{
                  backgroundColor: 'var(--bg-code)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                {JSON.stringify(approval.payload, null, 2)}
              </pre>
            )}
          </div>
        )}

        {/* Scoped Remember Approval */}
        {!editing && canRemember && approval.grantHint && (
          <div
            data-testid="remember-approval-bar"
            className="flex items-center justify-between gap-2 flex-wrap px-3 py-2 rounded-lg border text-[11.5px]"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="min-w-0">
              <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
                Remember approval
              </div>
              <div className="font-mono-tech text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
                {agentName ?? approval.agentId} · {approval.grantHint.toolName}
                {approval.grantHint.vaultHandle ? ` · vault://${approval.grantHint.vaultHandle}` : ''}
                {approval.grantHint.domainScope ? ` · ${approval.grantHint.domainScope}` : ''}
              </div>
            </div>
            <select
              aria-label="Remember approval duration"
              value={rememberDuration}
              onChange={(e) => setRememberDuration(e.target.value as typeof rememberDuration)}
              className="px-2 py-1 rounded-md border outline-none text-[11.5px]"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="">This time only</option>
              <option value="24">24 hours</option>
              <option value="168">7 days</option>
              <option value="720">30 days</option>
              <option value="2160">90 days</option>
              <option value="forever">Until revoked</option>
            </select>
          </div>
        )}

        {!editing && !canRemember && isHardFloor && (
          <div
            data-testid="hard-floor-note"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px]"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-base)',
              color: 'var(--text-muted)',
            }}
          >
            <Lock className="w-3 h-3 shrink-0" style={{ color: stripeColor }} />
            <span>Hard safety floor — manual approval required every time</span>
          </div>
        )}

        {denying && (
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional denial reason…"
            className="w-full px-3 py-1.5 rounded-lg border outline-none text-[12px]"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'rgba(244, 63, 94, 0.4)',
              color: 'var(--text-primary)',
            }}
            autoFocus
          />
        )}

        {/* Action Row */}
        <div className="flex items-center justify-end gap-2 flex-wrap pt-1">
          {editing ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setEditing(false);
                  setPayloadText(JSON.stringify(approval.payload, null, 2));
                  setError(null);
                }}
                className="h-7 px-3 rounded-md border text-[12px] font-medium cursor-pointer cc-hover-surface"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleAction('edit_approve')}
                className="h-7 inline-flex items-center gap-1.5 px-3 rounded-md border text-[12px] font-medium cursor-pointer hover:brightness-110 disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--status-success-bg)',
                  borderColor: 'rgba(16, 185, 129, 0.4)',
                  color: 'var(--status-success)',
                }}
              >
                <Check className="w-3.5 h-3.5" />
                Approve edited
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (!denying) {
                    setDenying(true);
                  } else {
                    void handleAction('deny');
                  }
                }}
                className="h-7 inline-flex items-center gap-1 px-2.5 rounded-md border text-[12px] font-medium cursor-pointer hover:brightness-110 disabled:opacity-40"
                style={{
                  backgroundColor: denying ? 'var(--status-danger-bg)' : 'transparent',
                  borderColor: denying ? 'rgba(244, 63, 94, 0.4)' : 'var(--border-subtle)',
                  color: denying ? 'var(--status-danger-text)' : 'var(--text-secondary)',
                }}
              >
                <X className="w-3.5 h-3.5" />
                {denying ? 'Confirm deny' : 'Deny'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setDenying(false);
                  setEditing(true);
                }}
                className="h-7 inline-flex items-center gap-1 px-2.5 rounded-md border text-[12px] font-medium cursor-pointer cc-hover-surface disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                <Edit3 className="w-3 h-3" />
                Edit
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleAction('approve')}
                className="h-7 inline-flex items-center gap-1.5 px-3 rounded-md border text-[12px] font-medium cursor-pointer hover:brightness-110 disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--status-success-bg)',
                  borderColor: 'rgba(16, 185, 129, 0.4)',
                  color: 'var(--status-success)',
                }}
              >
                <Check className="w-3.5 h-3.5" />
                {canRemember && rememberDuration ? 'Approve & remember' : !canRemember ? 'Approve once' : 'Approve'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
