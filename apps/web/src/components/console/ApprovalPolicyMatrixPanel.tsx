import { useState } from 'react';
import {
  APPROVAL_ACTION_CLASSES,
  APPROVAL_POLICY_MATRIX,
  APPROVAL_TIER_METADATA,
  buildApprovalTierDiff,
  getEffectiveMatrixForTier,
  resolveApprovalModeWithSource,
  type AgentApprovalMode,
  type ApprovalGateDisposition,
  type ApprovalPolicySource,
  type EffectiveApprovalMode,
  type SecuritySettings,
} from '@command-center/shared';
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Lock,
  RotateCcw,
  Shield,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';

export type ApprovalStrictnessFlags = Partial<
  Pick<
    SecuritySettings,
    | 'smartAutoAlwaysAskShell'
    | 'smartAutoAlwaysAskBrowserClick'
    | 'smartAutoAlwaysAskOutsideWorkspace'
  >
>;

export function getDispositionBadgeStyle(disposition: ApprovalGateDisposition): {
  bg: string;
  border: string;
  color: string;
} {
  switch (disposition) {
    case 'auto':
      return {
        bg: 'var(--status-success-bg)',
        border: 'var(--status-success-muted)',
        color: 'var(--status-success)',
      };
    case 'hard_prompt':
      return {
        bg: 'var(--status-danger-bg)',
        border: 'var(--status-danger)',
        color: 'var(--status-danger-text)',
      };
    default:
      return {
        bg: 'var(--status-warning-bg)',
        border: 'var(--status-warning-border)',
        color: 'var(--status-warning-text)',
      };
  }
}

export function getTierColors(mode: EffectiveApprovalMode): {
  bg: string;
  border: string;
  color: string;
} {
  if (mode === 'unrestricted') {
    return {
      bg: 'var(--status-danger-bg)',
      border: 'var(--status-danger)',
      color: 'var(--status-danger-text)',
    };
  }
  if (mode === 'smart_auto') {
    return {
      bg: 'var(--status-success-bg)',
      border: 'var(--status-success-muted)',
      color: 'var(--status-success)',
    };
  }
  return {
    bg: 'var(--bg-elevated)',
    border: 'var(--border-default)',
    color: 'var(--text-primary)',
  };
}

export function ApprovalTierIcon({
  mode,
  className = 'w-3.5 h-3.5 shrink-0',
}: {
  mode: EffectiveApprovalMode;
  className?: string;
}) {
  if (mode === 'unrestricted') {
    return <ShieldAlert className={className} style={{ color: 'var(--status-danger-text)' }} />;
  }
  if (mode === 'smart_auto') {
    return <ShieldCheck className={className} style={{ color: 'var(--status-success)' }} />;
  }
  return <Shield className={className} style={{ color: 'var(--text-secondary)' }} />;
}

export function ApprovalSourceBadge({
  source,
  globalDefault,
  testId,
}: {
  source: ApprovalPolicySource;
  globalDefault?: EffectiveApprovalMode;
  testId?: string;
}) {
  const isOverride = source === 'override';
  return (
    <span
      data-testid={testId}
      data-policy-source={source}
      title={
        isOverride
          ? 'Per-agent override — ignores changes to Global Default Approval Mode'
          : `Inheriting Global Default (${APPROVAL_TIER_METADATA[globalDefault ?? 'manual'].label})`
      }
      className="inline-flex items-center px-1.5 py-0.5 border rounded font-mono-tech text-[9px] font-semibold tracking-wider uppercase leading-none shrink-0"
      style={{
        backgroundColor: isOverride ? 'var(--status-warning-bg)' : 'var(--accent-bg)',
        borderColor: isOverride ? 'var(--status-warning-border)' : 'var(--border-default)',
        color: isOverride ? 'var(--status-warning-text)' : 'var(--accent-primary)',
      }}
    >
      {isOverride ? 'OVERRIDE' : 'GLOBAL'}
    </span>
  );
}

export function ApprovalTierDiffPreview({
  currentMode,
  targetMode,
  compact = false,
  testId = 'approval-tier-diff-preview',
}: {
  currentMode: EffectiveApprovalMode;
  targetMode: EffectiveApprovalMode;
  compact?: boolean;
  testId?: string;
}) {
  if (currentMode === targetMode) return null;
  const rows = buildApprovalTierDiff(currentMode, targetMode);
  const changedRows = rows.filter((r) => r.changed);
  const hardFloorRows = rows.filter((r) => r.alwaysGated);
  const currentMeta = APPROVAL_TIER_METADATA[currentMode];
  const targetMeta = APPROVAL_TIER_METADATA[targetMode];

  return (
    <div
      data-testid={testId}
      className={`border control-radius space-y-2 ${compact ? 'p-2' : 'p-2.5'}`}
      style={{
        backgroundColor:
          targetMode === 'unrestricted'
            ? 'var(--status-danger-bg)'
            : targetMode === 'smart_auto'
              ? 'var(--status-success-bg)'
              : 'var(--bg-input)',
        borderColor:
          targetMode === 'unrestricted'
            ? 'var(--status-danger)'
            : targetMode === 'smart_auto'
              ? 'var(--status-success-muted)'
              : 'var(--border-default)',
      }}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span
          className="inline-flex items-center gap-1.5 font-mono-tech text-[9.5px] font-semibold uppercase tracking-wider"
          style={{ color: 'var(--text-primary)' }}
        >
          <span>Change preview:</span>
          <span style={{ color: 'var(--text-secondary)' }}>{currentMeta.label}</span>
          <ArrowRight className="w-3 h-3 shrink-0" />
          <span style={{ color: getTierColors(targetMode).color }}>{targetMeta.label}</span>
        </span>
        <span className="font-mono-tech text-[9px]" style={{ color: 'var(--text-muted)' }}>
          {changedRows.length} of {APPROVAL_ACTION_CLASSES.length} classes change
        </span>
      </div>

      {changedRows.length > 0 && (
        <div className="space-y-1">
          {changedRows.map((row) => {
            const fromStyle = getDispositionBadgeStyle(row.current.disposition);
            const toStyle = getDispositionBadgeStyle(row.target.disposition);
            return (
              <div
                key={row.actionClass}
                className="flex items-center justify-between gap-2 text-[10.5px] py-0.5 border-t"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                  {row.label}
                </span>
                <span className="inline-flex items-center gap-1 shrink-0 font-mono-tech text-[9px]">
                  <span
                    className="px-1 py-0.5 border rounded"
                    style={{
                      backgroundColor: fromStyle.bg,
                      borderColor: fromStyle.border,
                      color: fromStyle.color,
                    }}
                  >
                    {row.current.shortLabel}
                  </span>
                  <ArrowRight className="w-2.5 h-2.5" style={{ color: 'var(--text-muted)' }} />
                  <span
                    className="px-1 py-0.5 border rounded font-semibold"
                    style={{
                      backgroundColor: toStyle.bg,
                      borderColor: toStyle.border,
                      color: toStyle.color,
                    }}
                  >
                    {row.target.shortLabel}
                  </span>
                </span>
              </div>
            );
          })}
        </div>
      )}

      {hardFloorRows.length > 0 && (
        <div
          className="pt-1.5 border-t flex items-start gap-1.5 text-[10px]"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
        >
          <Lock className="w-3 h-3 mt-0.5 shrink-0" style={{ color: 'var(--status-danger-text)' }} />
          <span>
            <strong>Always hard-gated:</strong> {targetMeta.hardFloorsNote}
          </span>
        </div>
      )}
    </div>
  );
}

export function ApprovalPolicyMatrixTable({
  mode,
  strictness,
  defaultExpanded = false,
  compact = false,
  testId = 'approval-policy-matrix',
}: {
  mode: EffectiveApprovalMode;
  strictness?: ApprovalStrictnessFlags;
  defaultExpanded?: boolean;
  compact?: boolean;
  testId?: string;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const rows = getEffectiveMatrixForTier(mode, strictness);
  const tierMeta = APPROVAL_TIER_METADATA[mode];
  const autoCount = rows.filter((r) => r.rule.disposition === 'auto').length;
  const promptCount = rows.filter((r) => r.rule.disposition === 'prompt').length;
  const hardCount = rows.filter((r) => r.rule.disposition === 'hard_prompt').length;

  return (
    <div
      data-testid={testId}
      className="border control-radius overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-input)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <button
        type="button"
        data-testid={`${testId}-toggle`}
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left cursor-pointer cc-hover-surface"
      >
        <span className="inline-flex items-center gap-1.5 min-w-0">
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
          )}
          <span
            className="font-mono-tech text-[10px] font-semibold tracking-wider uppercase truncate"
            style={{ color: 'var(--text-primary)' }}
          >
            What &ldquo;{tierMeta.label}&rdquo; does ({APPROVAL_POLICY_MATRIX.length} action classes)
          </span>
        </span>
        <span className="inline-flex items-center gap-1 shrink-0 font-mono-tech text-[9px]">
          <span
            className="px-1.5 py-0.5 rounded border"
            style={{
              backgroundColor: 'var(--status-success-bg)',
              borderColor: 'var(--status-success-muted)',
              color: 'var(--status-success)',
            }}
          >
            {autoCount} auto
          </span>
          {promptCount > 0 && (
            <span
              className="px-1.5 py-0.5 rounded border"
              style={{
                backgroundColor: 'var(--status-warning-bg)',
                borderColor: 'var(--status-warning-border)',
                color: 'var(--status-warning-text)',
              }}
            >
              {promptCount} ask
            </span>
          )}
          <span
            className="px-1.5 py-0.5 rounded border"
            style={{
              backgroundColor: 'var(--status-danger-bg)',
              borderColor: 'var(--status-danger)',
              color: 'var(--status-danger-text)',
            }}
          >
            {hardCount} hard
          </span>
        </span>
      </button>

      {expanded && (
        <div className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <div
            className="px-2.5 py-2 text-[10.5px] leading-snug border-b"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-panel)',
              color: 'var(--text-secondary)',
            }}
          >
            <div>{tierMeta.description}</div>
            <div className="mt-1 flex items-start gap-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>
              <Lock className="w-3 h-3 mt-0.5 shrink-0" style={{ color: 'var(--status-danger-text)' }} />
              <span>{tierMeta.hardFloorsNote}</span>
            </div>
          </div>

          <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
            {rows.map((row) => {
              const badgeStyle = getDispositionBadgeStyle(row.rule.disposition);
              return (
                <div
                  key={row.actionClass}
                  data-testid={`approval-matrix-row-${row.actionClass}`}
                  className={`flex items-start justify-between gap-2 ${compact ? 'px-2 py-1.5' : 'px-2.5 py-2'}`}
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[11px] font-medium" style={{ color: 'var(--text-primary)' }}>
                        {row.label}
                      </span>
                      {row.alwaysGated && (
                        <span
                          className="inline-flex items-center gap-0.5 px-1 py-0.5 border rounded font-mono-tech text-[8px] uppercase"
                          style={{
                            borderColor: 'var(--status-danger)',
                            backgroundColor: 'var(--status-danger-bg)',
                            color: 'var(--status-danger-text)',
                          }}
                        >
                          <Lock className="w-2.5 h-2.5" />
                          Hard Floor
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] leading-snug mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      {row.rule.detail}
                    </div>
                    {!compact && row.exampleTools.length > 0 && (
                      <div className="font-mono-tech text-[9px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                        Tools: {row.exampleTools.slice(0, 4).join(', ')}
                        {row.exampleTools.length > 4 ? ` +${row.exampleTools.length - 4}` : ''}
                      </div>
                    )}
                  </div>
                  <span
                    className="shrink-0 px-1.5 py-0.5 border rounded font-mono-tech text-[9px] font-semibold whitespace-nowrap"
                    style={{
                      backgroundColor: badgeStyle.bg,
                      borderColor: badgeStyle.border,
                      color: badgeStyle.color,
                    }}
                  >
                    {row.rule.shortLabel}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

interface AgentApprovalPolicyControlProps {
  configuredMode: AgentApprovalMode;
  savedConfiguredMode?: AgentApprovalMode;
  globalDefault: EffectiveApprovalMode;
  strictness?: ApprovalStrictnessFlags;
  onChange: (nextMode: AgentApprovalMode) => void;
}

export function AgentApprovalPolicyControl({
  configuredMode,
  savedConfiguredMode,
  globalDefault,
  strictness,
  onChange,
}: AgentApprovalPolicyControlProps) {
  const resolved = resolveApprovalModeWithSource(configuredMode, globalDefault);
  const baselineResolved = resolveApprovalModeWithSource(
    savedConfiguredMode ?? configuredMode,
    globalDefault,
  );
  const globalMeta = APPROVAL_TIER_METADATA[resolved.globalDefault];
  const tierColors = getTierColors(resolved.effectiveMode);

  return (
    <div
      data-testid="agent-approval-policy-panel"
      className="p-3 border control-radius space-y-2.5"
      style={{
        backgroundColor: 'var(--bg-panel)',
        borderColor: resolved.source === 'override' ? tierColors.border : 'var(--border-subtle)',
      }}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <ApprovalTierIcon mode={resolved.effectiveMode} />
          <span
            className="font-mono-tech text-[10px] font-semibold tracking-wider uppercase"
            style={{ color: 'var(--text-primary)' }}
          >
            Approval Mode (Per Agent)
          </span>
          <ApprovalSourceBadge
            source={resolved.source}
            globalDefault={resolved.globalDefault}
            testId="agent-approval-source-badge"
          />
        </div>
        {resolved.source === 'override' && (
          <button
            type="button"
            data-testid="agent-approval-reset-global-btn"
            onClick={() => onChange('inherit_global')}
            className="inline-flex items-center gap-1 px-2 py-0.5 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer hover:brightness-115"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--accent-primary)',
            }}
          >
            <RotateCcw className="w-3 h-3" />
            Reset to Global Default ({globalMeta.label})
          </button>
        )}
      </div>

      <select
        data-testid="agent-approval-mode-select"
        aria-label="Approval Mode (Per Agent)"
        value={configuredMode}
        onChange={(e) => onChange(e.target.value as AgentApprovalMode)}
        className="w-full px-2.5 py-1.5 border outline-none text-[11.5px]"
        style={{
          backgroundColor: 'var(--bg-input)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-primary)',
        }}
      >
        <option value="inherit_global">
          Inherit Global Default ({globalMeta.label})
        </option>
        <option value="manual">
          Manual — {APPROVAL_TIER_METADATA.manual.summary}
        </option>
        <option value="smart_auto">
          Smart Auto-Approve — {APPROVAL_TIER_METADATA.smart_auto.summary}
        </option>
        <option value="unrestricted">
          {APPROVAL_TIER_METADATA.unrestricted.label} — {APPROVAL_TIER_METADATA.unrestricted.summary}
        </option>
      </select>

      <div className="text-[10.5px] leading-snug" style={{ color: 'var(--text-secondary)' }}>
        <strong>Effective tier:</strong>{' '}
        <span style={{ color: tierColors.color, fontWeight: 600 }}>
          {resolved.tierMeta.label}
        </span>{' '}
        ({resolved.source === 'global' ? 'following Global Settings' : 'per-agent override'}).{' '}
        {resolved.tierMeta.summary}.
      </div>

      {baselineResolved.effectiveMode !== resolved.effectiveMode && (
        <ApprovalTierDiffPreview
          currentMode={baselineResolved.effectiveMode}
          targetMode={resolved.effectiveMode}
          testId="agent-approval-tier-diff"
        />
      )}

      <ApprovalPolicyMatrixTable
        mode={resolved.effectiveMode}
        strictness={strictness}
        compact
        testId="agent-approval-policy-matrix"
      />
    </div>
  );
}
