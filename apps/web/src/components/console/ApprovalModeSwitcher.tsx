import { useEffect, useRef, useState } from 'react';
import {
  APPROVAL_TIER_METADATA,
  resolveApprovalModeWithSource,
  type AgentApprovalMode,
  type EffectiveApprovalMode,
} from '@command-center/shared';
import { Check, ChevronUp, Lock, RotateCcw } from 'lucide-react';
import {
  ApprovalPolicyMatrixTable,
  ApprovalSourceBadge,
  ApprovalTierDiffPreview,
  ApprovalTierIcon,
  type ApprovalStrictnessFlags,
} from './ApprovalPolicyMatrixPanel.js';

interface ApprovalModeSwitcherProps {
  agentId: string;
  agentName: string;
  mode: AgentApprovalMode;
  globalDefault: EffectiveApprovalMode;
  strictness?: ApprovalStrictnessFlags;
  onChange: (agentId: string, nextMode: AgentApprovalMode) => Promise<void>;
}

const TIER_OPTIONS: readonly EffectiveApprovalMode[] = ['manual', 'smart_auto', 'unrestricted'];

export function ApprovalModeSwitcher({
  agentId,
  agentName,
  mode,
  globalDefault,
  strictness,
  onChange,
}: ApprovalModeSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [hoveredTier, setHoveredTier] = useState<EffectiveApprovalMode | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const resolved = resolveApprovalModeWithSource(mode, globalDefault);
  const { effectiveMode, source, tierMeta } = resolved;
  const globalMeta = APPROVAL_TIER_METADATA[resolved.globalDefault];
  const isSmartAuto = effectiveMode === 'smart_auto';
  const isUnrestricted = effectiveMode === 'unrestricted';
  const isInherited = source === 'global';

  useEffect(() => {
    setOpen(false);
    setHoveredTier(null);
    setError(null);
  }, [agentId]);

  useEffect(() => {
    if (!open) {
      setHoveredTier(null);
      return;
    }
    const onMouseDown = (ev: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const handleSelect = async (next: AgentApprovalMode) => {
    setSaving(true);
    setError(null);
    try {
      await onChange(agentId, next);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const buttonLabel = tierMeta.shortLabel;
  const compareTier = hoveredTier && hoveredTier !== effectiveMode ? hoveredTier : null;

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        data-testid="composer-approval-mode-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Approval mode for ${agentName}: ${buttonLabel} (${resolved.sourceBadge})`}
        title={`${tierMeta.label} (${resolved.sourceBadge}) for ${agentName} — ${tierMeta.summary}${isUnrestricted ? ' · Payment cards stay gated; Kill Switch & audit log stay active.' : ''}`}
        onClick={() => setOpen((v) => !v)}
        disabled={saving}
        className="inline-flex items-center gap-1.5 px-2 py-1 border rounded-md text-[11px] font-medium cursor-pointer cc-hover-surface disabled:opacity-50"
        style={{
          backgroundColor: isUnrestricted
            ? 'var(--status-danger-bg)'
            : isSmartAuto
              ? 'var(--status-success-bg)'
              : 'transparent',
          borderColor: isUnrestricted
            ? 'rgba(244, 63, 94, 0.35)'
            : isSmartAuto
              ? 'rgba(16, 185, 129, 0.3)'
              : 'var(--border-subtle)',
          color: isUnrestricted
            ? 'var(--status-danger-text)'
            : isSmartAuto
              ? 'var(--status-success)'
              : 'var(--text-secondary)',
        }}
      >
        <ApprovalTierIcon mode={effectiveMode} />
        <span data-testid="composer-approval-mode-label">{buttonLabel}</span>
        <ApprovalSourceBadge
          source={source}
          globalDefault={resolved.globalDefault}
          testId="composer-approval-source-badge"
        />
        <ChevronUp className={`w-3 h-3 opacity-70 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          role="menu"
          data-testid="composer-approval-mode-menu"
          aria-label={`Approval mode options for ${agentName}`}
          className="absolute right-0 bottom-full mb-2 w-[370px] max-w-[calc(100vw-1.5rem)] max-h-[75vh] overflow-y-auto border rounded-xl p-2 space-y-1.5 z-50 cc-modal-in"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-default)',
            boxShadow: 'var(--shadow-popover)',
          }}
        >
          <div
            className="px-2 py-1 flex items-center justify-between gap-2 border-b"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <span
              className="font-mono-tech text-[9.5px] font-semibold tracking-wider truncate"
              style={{ color: 'var(--accent-primary)' }}
            >
              APPROVAL MODE · {agentName.toUpperCase()}
            </span>
            <ApprovalSourceBadge
              source={source}
              globalDefault={resolved.globalDefault}
              testId="composer-approval-menu-source-badge"
            />
          </div>

          <div className="space-y-1">
            {TIER_OPTIONS.map((tier) => {
              const meta = APPROVAL_TIER_METADATA[tier];
              const isConfigured = mode === tier;
              const isEffective = effectiveMode === tier;
              const optTestId =
                tier === 'smart_auto'
                  ? 'approval-mode-opt-smart-auto'
                  : `approval-mode-opt-${tier}`;
              const bgActive =
                tier === 'unrestricted'
                  ? 'var(--status-danger-bg)'
                  : tier === 'smart_auto'
                    ? 'var(--status-success-bg)'
                    : 'var(--accent-bg)';
              const borderActive =
                tier === 'unrestricted'
                  ? 'var(--status-danger)'
                  : tier === 'smart_auto'
                    ? 'var(--status-success-muted)'
                    : 'var(--border-default)';
              const titleColor =
                tier === 'unrestricted'
                  ? 'var(--status-danger-text)'
                  : tier === 'smart_auto'
                    ? 'var(--status-success)'
                    : 'var(--text-primary)';

              return (
                <button
                  key={tier}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isEffective}
                  data-testid={optTestId}
                  disabled={saving}
                  onMouseEnter={() => setHoveredTier(tier)}
                  onFocus={() => setHoveredTier(tier)}
                  onMouseLeave={() => setHoveredTier((cur) => (cur === tier ? null : cur))}
                  onClick={() => void handleSelect(tier)}
                  className="w-full text-left px-2.5 py-2 border control-radius flex items-start gap-2.5 cursor-pointer hover:brightness-115 disabled:opacity-50"
                  style={{
                    backgroundColor: isEffective ? bgActive : 'transparent',
                    borderColor: isEffective ? borderActive : 'transparent',
                  }}
                >
                  <ApprovalTierIcon mode={tier} className="w-4 h-4 mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold" style={{ color: titleColor }}>
                        <span>{meta.label}</span>
                        {isEffective && isInherited && (
                          <span
                            className="font-mono-tech text-[8.5px] px-1 py-0.5 border rounded"
                            style={{
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-muted)',
                            }}
                          >
                            ACTIVE (GLOBAL)
                          </span>
                        )}
                        {isConfigured && (
                          <span
                            className="font-mono-tech text-[8.5px] px-1 py-0.5 border rounded"
                            style={{
                              borderColor: 'var(--status-warning-border)',
                              color: 'var(--status-warning-text)',
                            }}
                          >
                            OVERRIDE
                          </span>
                        )}
                      </span>
                      {isEffective && <Check className="w-3.5 h-3.5 shrink-0" style={{ color: titleColor }} />}
                    </div>
                    <div className="text-[10.5px] leading-snug mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      {meta.summary}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {compareTier && (
            <ApprovalTierDiffPreview
              currentMode={effectiveMode}
              targetMode={compareTier}
              compact
              testId="composer-approval-tier-diff"
            />
          )}

          <ApprovalPolicyMatrixTable
            mode={compareTier ?? effectiveMode}
            strictness={strictness}
            compact
            testId="composer-approval-policy-matrix"
          />

          <div
            className="px-2 py-1 flex items-start gap-1.5 text-[9.5px]"
            style={{ color: 'var(--text-muted)' }}
          >
            <Lock className="w-3 h-3 mt-0.5 shrink-0" style={{ color: 'var(--status-danger-text)' }} />
            <span>
              Hard floors always gated: <code>vault_fill_card</code>, <code>dashboard_delete</code>,{' '}
              <code>table_delete</code>, and opt-in <code>host_desktop_*</code>.
            </span>
          </div>

          {!isInherited && (
            <button
              type="button"
              role="menuitem"
              data-testid="approval-mode-opt-inherit"
              disabled={saving}
              onClick={() => void handleSelect('inherit_global')}
              className="w-full text-left px-2.5 py-1.5 border-t flex items-center gap-2 font-mono-tech text-[10px] font-semibold cursor-pointer hover:brightness-115 disabled:opacity-50"
              style={{
                borderColor: 'var(--border-subtle)',
                color: 'var(--accent-primary)',
              }}
            >
              <RotateCcw className="w-3 h-3 shrink-0" />
              <span>Reset to Global Default ({globalMeta.label})</span>
            </button>
          )}

          {error && (
            <div
              className="px-2 py-1 text-[10px] font-mono-tech border"
              style={{
                borderColor: 'var(--status-danger)',
                backgroundColor: 'var(--status-danger-bg)',
                color: 'var(--status-danger-text)',
              }}
            >
              {error}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
