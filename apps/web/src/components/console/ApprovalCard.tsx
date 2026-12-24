import { useState } from 'react';
import {
  formatRiskCategoryLabel,
  type ApprovalRecord,
  type ResolveApprovalInput,
} from '@command-center/shared';
import { Check, Edit3, Lock, ShieldAlert, X } from 'lucide-react';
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
  const [payloadText, setPayloadText] = useState(() => JSON.stringify(approval.payload, null, 2));
  const [note, setNote] = useState('');
  const [rememberDuration, setRememberDuration] = useState<'' | '24' | '168' | '720' | '2160' | 'forever'>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canRemember = Boolean(approval.grantHint?.eligible);
  const isHardFloor = ['FINANCIAL', 'DESTRUCTIVE', 'SETTINGS_CHANGE'].includes(approval.riskTier);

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
      className="border panel-radius p-3.5 space-y-2.5"
      style={{
        backgroundColor: 'var(--status-danger-bg)',
        borderColor: 'var(--status-danger)',
        boxShadow: 'var(--ring-danger)',
      }}
      role="alert"
    >
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <span style={{ color: 'var(--status-danger)' }}>
            <ApprovalShieldIcon className="w-4 h-4 shrink-0" />
          </span>
          <span
            className="font-mono-tech text-[11px] font-bold tracking-[0.14em]"
            style={{ color: 'var(--status-danger)' }}
          >
            {approval.riskTier === 'FINANCIAL' || approval.toolName === 'vault_fill_card'
              ? 'PAYMENT APPROVAL REQUIRED'
              : 'APPROVAL REQUIRED'}
          </span>
        </div>
        <div className="flex items-center gap-1.5 font-mono-tech text-[9px] tracking-wider flex-wrap">
          {approval.riskCategory && (
            <span
              data-testid="approval-risk-category"
              className="px-1.5 py-0.5 border font-bold"
              style={{
                borderColor: 'var(--accent-primary)',
                backgroundColor: 'var(--accent-bg)',
                color: 'var(--accent-primary)',
              }}
            >
              {formatRiskCategoryLabel(approval.riskCategory)}
            </span>
          )}
          <span
            className="px-1.5 py-0.5 border font-semibold"
            style={{
              borderColor: 'var(--status-danger)',
              backgroundColor: 'var(--status-danger-bg)',
              color: 'var(--status-danger-text)',
            }}
          >
            {approval.riskTier}
          </span>
          {approval.accountScope && (
            <span
              className="px-1.5 py-0.5 border"
              style={{
                borderColor: 'var(--border-default)',
                backgroundColor: 'var(--accent-bg)',
                color: 'var(--accent-primary)',
              }}
            >
              ACCT: {approval.accountScope}
            </span>
          )}
        </div>
      </div>

      <div className="text-xs space-y-1">
        <div className="flex items-center gap-2 font-mono-tech text-[11px] flex-wrap">
          {agentName && <span style={{ color: 'var(--accent-primary)' }}>{agentName}</span>}
          <span style={{ color: 'var(--text-muted)' }}>→</span>
          <span className="font-semibold break-all" style={{ color: 'var(--text-primary)' }}>
            {approval.toolName}
          </span>
        </div>
        {approval.riskReason && (
          <div
            data-testid="approval-risk-reason"
            className="text-[11px] font-medium leading-snug px-2 py-1 border control-radius"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            {approval.riskReason}
          </div>
        )}
        <p className="text-[11.5px] leading-snug" style={{ color: 'var(--text-secondary)' }}>
          {approval.scopeSummary}
        </p>
      </div>

      {error && (
        <div
          className="px-2.5 py-1.5 border text-[11px] font-mono-tech flex items-center gap-1.5"
          style={{
            borderColor: 'var(--status-danger)',
            backgroundColor: 'rgba(0,0,0,0.35)',
            color: 'var(--status-danger-text)',
          }}
        >
          <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {!editing && (approval.riskTier === 'FINANCIAL' || approval.toolName === 'vault_fill_card') && (
        <div
          data-testid="payment-approval-summary"
          className="grid grid-cols-2 gap-2 p-2.5 border control-radius text-[11px]"
          style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--accent-primary)' }}
        >
          <div>
            <div className="font-mono-tech text-[9px]" style={{ color: 'var(--text-muted)' }}>MERCHANT / DOMAIN</div>
            <div className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              {String(approval.payload.merchant ?? approval.payload.domain ?? 'Checkout page')}
            </div>
          </div>
          <div>
            <div className="font-mono-tech text-[9px]" style={{ color: 'var(--text-muted)' }}>TOTAL / AMOUNT</div>
            <div className="font-semibold font-mono-tech" style={{ color: 'var(--accent-primary)' }}>
              {String(approval.payload.total ?? approval.payload.amount ?? 'See page')}
            </div>
          </div>
          <div>
            <div className="font-mono-tech text-[9px]" style={{ color: 'var(--text-muted)' }}>ITEM</div>
            <div className="truncate" style={{ color: 'var(--text-secondary)' }}>
              {String(approval.payload.item ?? approval.toolName)}
            </div>
          </div>
          <div>
            <div className="font-mono-tech text-[9px]" style={{ color: 'var(--text-muted)' }}>CARD</div>
            <div className="font-mono-tech font-semibold" style={{ color: 'var(--status-success)' }}>
              {approval.payload.cardLast4
                ? `${String(approval.payload.cardBrand ?? 'Card')} •••• ${String(approval.payload.cardLast4)}`
                : 'Vault handle'}
            </div>
          </div>
        </div>
      )}

      {editing ? (
        <textarea
          value={payloadText}
          onChange={(e) => setPayloadText(e.target.value)}
          rows={compact ? 5 : 7}
          className="w-full p-2.5 border outline-none font-mono-tech text-[11px] leading-relaxed resize-y"
          style={{
            backgroundColor: 'var(--bg-code)',
            borderColor: 'var(--border-focus)',
            color: 'var(--text-primary)',
          }}
          aria-label="Edit tool payload JSON"
        />
      ) : (
        <pre
          className="p-2.5 border overflow-x-auto font-mono-tech text-[11px] leading-snug max-h-48"
          style={{
            backgroundColor: 'var(--bg-code)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        >
          {JSON.stringify(approval.payload, null, 2)}
        </pre>
      )}

      {!editing && canRemember && approval.grantHint && (
        <div
          data-testid="remember-approval-bar"
          className="flex items-center justify-between gap-2 flex-wrap px-2.5 py-2 border control-radius text-[11px]"
          style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="min-w-0">
            <div className="font-mono-tech text-[9.5px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
              REMEMBER APPROVAL (SCOPED)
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
            className="px-2 py-1 border outline-none font-mono-tech text-[10px]"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
          >
            <option value="">This time only</option>
            <option value="24">Remember 24 hours</option>
            <option value="168">Remember 7 days</option>
            <option value="720">Remember 30 days</option>
            <option value="2160">Remember 90 days</option>
            <option value="forever">Until revoked</option>
          </select>
        </div>
      )}

      {!editing && !canRemember && isHardFloor && (
        <div
          data-testid="hard-floor-note"
          className="flex items-center gap-1.5 px-2.5 py-1.5 border font-mono-tech text-[10px]"
          style={{ borderColor: 'rgba(239,68,68,0.35)', backgroundColor: 'rgba(0,0,0,0.2)', color: 'var(--text-muted)' }}
        >
          <Lock className="w-3 h-3 shrink-0" style={{ color: 'var(--status-danger)' }} />
          <span>Hard safety floor — manual approval required every time</span>
        </div>
      )}

      {denying && (
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Optional denial reason..."
          className="w-full px-2.5 py-1.5 border outline-none text-xs"
          style={{
            backgroundColor: 'var(--bg-input)',
            borderColor: 'var(--status-danger)',
            color: 'var(--text-primary)',
          }}
        />
      )}

      <div className="flex items-center justify-end gap-2 flex-wrap pt-0.5">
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
              className="px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            >
              CANCEL EDIT
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleAction('edit_approve')}
              className="inline-flex items-center gap-1 px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
              style={{
                backgroundColor: 'var(--status-success-bg)',
                borderColor: 'var(--status-success)',
                color: 'var(--status-success)',
              }}
            >
              <Check className="w-3.5 h-3.5" />
              APPROVE EDITED
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleAction('approve')}
              className="inline-flex items-center gap-1 px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer hover:brightness-125 disabled:opacity-40"
              style={{
                backgroundColor: 'var(--status-success-bg)',
                borderColor: 'var(--status-success)',
                color: 'var(--status-success)',
              }}
            >
              <Check className="w-3.5 h-3.5" />
              {canRemember && rememberDuration ? 'APPROVE & REMEMBER' : !canRemember ? 'APPROVE ONCE' : 'APPROVE'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setDenying(false);
                setEditing(true);
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer hover:brightness-125 disabled:opacity-40"
              style={{
                backgroundColor: 'var(--accent-bg)',
                borderColor: 'var(--border-focus)',
                color: 'var(--accent-primary)',
              }}
            >
              <Edit3 className="w-3.5 h-3.5" />
              EDIT PAYLOAD
            </button>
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
              className="inline-flex items-center gap-1 px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer hover:brightness-125 disabled:opacity-40"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                borderColor: 'var(--status-danger)',
                color: 'var(--status-danger-text)',
              }}
            >
              <X className="w-3.5 h-3.5" />
              {denying ? 'CONFIRM DENY' : 'DENY'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
