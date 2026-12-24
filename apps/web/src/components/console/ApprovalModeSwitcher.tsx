import { useEffect, useRef, useState } from 'react';
import type { AgentApprovalMode, DeploymentProfile, EffectiveApprovalMode } from '@command-center/shared';
import { Check, ChevronUp, RotateCcw, Shield, ShieldAlert, ShieldCheck } from 'lucide-react';

interface ApprovalModeSwitcherProps {
  agentId: string;
  agentName: string;
  mode: AgentApprovalMode;
  globalDefault: EffectiveApprovalMode;
  deploymentProfile?: DeploymentProfile;
  onChange: (agentId: string, nextMode: AgentApprovalMode) => Promise<void>;
}

function formatModeName(mode: EffectiveApprovalMode): string {
  switch (mode) {
    case 'smart_auto':
      return 'Smart Auto-Approve';
    case 'unrestricted':
      return 'Unrestricted';
    default:
      return 'Manual';
  }
}

export function ApprovalModeSwitcher({
  agentId,
  agentName,
  mode,
  globalDefault,
  deploymentProfile = 'personal',
  onChange,
}: ApprovalModeSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const isEnterprise = deploymentProfile === 'enterprise';
  const rawEffective: EffectiveApprovalMode = mode === 'inherit_global' ? globalDefault : mode;
  const effectiveMode: EffectiveApprovalMode =
    isEnterprise && rawEffective === 'unrestricted' ? 'manual' : rawEffective;
  const isSmartAuto = effectiveMode === 'smart_auto';
  const isUnrestricted = effectiveMode === 'unrestricted';
  const isInherited = mode === 'inherit_global';

  useEffect(() => {
    setOpen(false);
    setError(null);
  }, [agentId]);

  useEffect(() => {
    if (!open) return;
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

  const buttonLabel = isUnrestricted
    ? 'Unrestricted'
    : isSmartAuto
      ? 'Auto-Approve (Safe)'
      : 'Manual';

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        data-testid="composer-approval-mode-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Approval mode for ${agentName}: ${buttonLabel}`}
        title={
          isUnrestricted
            ? `Unrestricted mode active for ${agentName}${isInherited ? ' (Global Default)' : ''} — auto-runs all allowed tools except payment cards`
            : isSmartAuto
              ? `Smart Auto-Approve active for ${agentName}${isInherited ? ' (Global Default)' : ''} — auto-runs safe work, pauses on unsafe actions`
              : `Manual Approval active for ${agentName}${isInherited ? ' (Global Default)' : ''} — asks before every mutating action`
        }
        onClick={() => setOpen((v) => !v)}
        disabled={saving}
        className="inline-flex items-center gap-1.5 px-2 py-1 border control-radius font-mono-tech text-[10px] font-semibold tracking-wider cursor-pointer hover:brightness-115 transition-colors disabled:opacity-50"
        style={{
          backgroundColor: isUnrestricted
            ? 'var(--status-danger-bg)'
            : isSmartAuto
              ? 'var(--status-success-bg)'
              : 'var(--bg-elevated)',
          borderColor: isUnrestricted
            ? 'var(--status-danger)'
            : isSmartAuto
              ? 'var(--status-success-muted)'
              : 'var(--border-subtle)',
          color: isUnrestricted
            ? 'var(--status-danger-text)'
            : isSmartAuto
              ? 'var(--status-success)'
              : 'var(--text-secondary)',
        }}
      >
        {isUnrestricted ? (
          <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
        ) : isSmartAuto ? (
          <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
        ) : (
          <Shield className="w-3.5 h-3.5 shrink-0" />
        )}
        <span data-testid="composer-approval-mode-label">{buttonLabel}</span>
        {isInherited && (
          <span className="opacity-65 text-[9px] font-normal hidden sm:inline">Global</span>
        )}
        <ChevronUp className={`w-3 h-3 opacity-70 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          role="menu"
          data-testid="composer-approval-mode-menu"
          aria-label={`Approval mode options for ${agentName}`}
          className="absolute right-0 bottom-full mb-2 w-80 max-w-[calc(100vw-2rem)] border control-radius p-1.5 space-y-1 z-50 shadow-xl"
          style={{
            backgroundColor: 'var(--bg-panel)',
            borderColor: 'var(--border-focus)',
          }}
        >
          <div className="px-2 py-1 flex items-center justify-between border-b" style={{ borderColor: 'var(--border-subtle)' }}>
            <span className="font-mono-tech text-[9.5px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
              APPROVAL MODE · {agentName.toUpperCase()}
            </span>
          </div>

          <button
            type="button"
            role="menuitemradio"
            aria-checked={effectiveMode === 'manual'}
            data-testid="approval-mode-opt-manual"
            disabled={saving}
            onClick={() => void handleSelect('manual')}
            className="w-full text-left px-2.5 py-2 border control-radius flex items-start gap-2.5 cursor-pointer hover:brightness-115 disabled:opacity-50"
            style={{
              backgroundColor: mode === 'manual' ? 'var(--accent-bg)' : 'transparent',
              borderColor: mode === 'manual' ? 'var(--border-default)' : 'transparent',
            }}
          >
            <Shield className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Manual
                </span>
                {mode === 'manual' && <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />}
              </div>
              <div className="text-[10.5px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                Ask before every mutating action, file write, shell command, or external click.
              </div>
            </div>
          </button>

          <button
            type="button"
            role="menuitemradio"
            aria-checked={effectiveMode === 'smart_auto'}
            data-testid="approval-mode-opt-smart-auto"
            disabled={saving}
            onClick={() => void handleSelect('smart_auto')}
            className="w-full text-left px-2.5 py-2 border control-radius flex items-start gap-2.5 cursor-pointer hover:brightness-115 disabled:opacity-50"
            style={{
              backgroundColor: mode === 'smart_auto' ? 'var(--status-success-bg)' : 'transparent',
              borderColor: mode === 'smart_auto' ? 'var(--status-success-muted)' : 'transparent',
            }}
          >
            <ShieldCheck className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--status-success)' }} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold" style={{ color: 'var(--status-success)' }}>
                  Smart Auto-Approve
                </span>
                {mode === 'smart_auto' && <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-success)' }} />}
              </div>
              <div className="text-[10.5px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                Auto-run safe routine work; always pause for destructive, payment, secret, shell, or outside-workspace actions.
              </div>
            </div>
          </button>

          <button
            type="button"
            role="menuitemradio"
            aria-checked={effectiveMode === 'unrestricted'}
            data-testid="approval-mode-opt-unrestricted"
            disabled={saving || isEnterprise}
            onClick={() => {
              if (!isEnterprise) void handleSelect('unrestricted');
            }}
            className="w-full text-left px-2.5 py-2 border control-radius flex items-start gap-2.5 cursor-pointer hover:brightness-115 disabled:opacity-45 disabled:cursor-not-allowed"
            style={{
              backgroundColor: mode === 'unrestricted' ? 'var(--status-danger-bg)' : 'transparent',
              borderColor: mode === 'unrestricted' ? 'var(--status-danger)' : 'transparent',
            }}
          >
            <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--status-danger-text)' }} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold" style={{ color: 'var(--status-danger-text)' }}>
                  Unrestricted
                </span>
                {mode === 'unrestricted' && <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-danger-text)' }} />}
              </div>
              <div className="text-[10.5px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                {isEnterprise
                  ? 'Disabled in Enterprise setup.'
                  : 'Auto-run all allowed tools (files, deletes, shell, browser, external, config) without asking. Payment cards stay gated; Kill Switch & audit log stay active.'}
              </div>
            </div>
          </button>

          {!isInherited && (
            <button
              type="button"
              role="menuitem"
              data-testid="approval-mode-opt-inherit"
              disabled={saving}
              onClick={() => void handleSelect('inherit_global')}
              className="w-full text-left px-2.5 py-1.5 border-t flex items-center gap-2 font-mono-tech text-[10px] cursor-pointer hover:brightness-115 disabled:opacity-50"
              style={{
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              <RotateCcw className="w-3 h-3 shrink-0" />
              <span>Reset to Global Default ({formatModeName(globalDefault)})</span>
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
