import {
  normalizeTaughtSkillSteps,
  type TaughtSkillLastRun,
  type TaughtSkillStep,
  type TaughtSkillStepAction,
  type TaughtSkillTargetKind,
} from '@command-center/shared';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  Copy,
  Globe,
  KeyRound,
  Loader2,
  Monitor,
  Plus,
  Trash2,
  XCircle,
} from 'lucide-react';

export const TAUGHT_SKILL_STEP_ACTIONS: ReadonlyArray<{
  value: TaughtSkillStepAction;
  label: string;
}> = [
  { value: 'navigate', label: 'Navigate URL' },
  { value: 'click', label: 'Click' },
  { value: 'double_click', label: 'Double Click' },
  { value: 'right_click', label: 'Right Click' },
  { value: 'fill', label: 'Fill Input' },
  { value: 'type', label: 'Type Text' },
  { value: 'press', label: 'Press Key' },
  { value: 'hotkey', label: 'Hotkey Combo' },
  { value: 'submit', label: 'Submit Form' },
  { value: 'select', label: 'Select Option' },
  { value: 'scroll', label: 'Scroll' },
  { value: 'wait', label: 'Wait (Delay)' },
  { value: 'vault_fill', label: 'Vault Fill (Secret)' },
  { value: 'screenshot', label: 'Screenshot' },
  { value: 'note', label: 'Note / Checkpoint' },
];

export function TaughtSkillTargetBadge({ targetKind }: { targetKind: TaughtSkillTargetKind }) {
  const isDesktop = targetKind === 'isolated_desktop';
  return (
    <span
      data-testid={`taught-target-badge-${targetKind}`}
      className="inline-flex items-center gap-1 px-1.5 py-0.5 border rounded font-mono-tech text-[8.5px] font-semibold tracking-wider uppercase shrink-0"
      style={{
        borderColor: isDesktop ? 'var(--status-warning-border)' : 'var(--border-focus)',
        backgroundColor: isDesktop ? 'var(--status-warning-bg)' : 'var(--accent-bg)',
        color: isDesktop ? 'var(--status-warning-text)' : 'var(--accent-primary)',
      }}
    >
      {isDesktop ? <Monitor className="w-2.5 h-2.5" /> : <Globe className="w-2.5 h-2.5" />}
      {isDesktop ? 'Isolated VM' : 'Browser'}
    </span>
  );
}

export function TaughtSkillLastRunBadge({
  lastRun,
  replaying = false,
}: {
  lastRun: TaughtSkillLastRun | null | undefined;
  replaying?: boolean;
}) {
  if (replaying) {
    return (
      <span
        data-testid="taught-skill-last-run-badge"
        className="inline-flex items-center gap-1 px-1.5 py-0.5 border rounded font-mono-tech text-[9px] font-semibold"
        style={{
          borderColor: 'var(--accent-primary)',
          backgroundColor: 'var(--accent-bg)',
          color: 'var(--accent-primary)',
        }}
      >
        <Loader2 className="w-2.5 h-2.5 animate-spin" />
        REPLAYING…
      </span>
    );
  }
  if (!lastRun) {
    return (
      <span
        data-testid="taught-skill-last-run-badge"
        className="inline-flex items-center gap-1 px-1.5 py-0.5 border rounded font-mono-tech text-[9px]"
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-input)',
          color: 'var(--text-muted)',
        }}
      >
        <Clock className="w-2.5 h-2.5" />
        Never run
      </span>
    );
  }

  const isSuccess = lastRun.status === 'success';
  const isFailed = lastRun.status === 'failed';
  const color = isSuccess
    ? 'var(--status-success)'
    : isFailed
      ? 'var(--status-danger-text)'
      : 'var(--status-warning-text)';
  const bg = isSuccess
    ? 'var(--status-success-bg)'
    : isFailed
      ? 'var(--status-danger-bg)'
      : 'var(--status-warning-bg)';
  const border = isSuccess
    ? 'var(--status-success-muted)'
    : isFailed
      ? 'var(--status-danger)'
      : 'var(--status-warning-border)';

  let timeText = '';
  try {
    timeText = new Date(lastRun.runAt).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    timeText = lastRun.runAt;
  }

  const totalPart = typeof lastRun.totalSteps === 'number' ? `/${lastRun.totalSteps}` : '';

  return (
    <span
      data-testid="taught-skill-last-run-badge"
      title={`${lastRun.summary}${lastRun.error ? ` — ${lastRun.error}` : ''}`}
      className="inline-flex items-center gap-1 px-1.5 py-0.5 border rounded font-mono-tech text-[9px] font-semibold"
      style={{ borderColor: border, backgroundColor: bg, color }}
    >
      {isSuccess ? (
        <CheckCircle2 className="w-2.5 h-2.5 shrink-0" />
      ) : isFailed ? (
        <XCircle className="w-2.5 h-2.5 shrink-0" />
      ) : (
        <Clock className="w-2.5 h-2.5 shrink-0" />
      )}
      <span>
        {lastRun.status.toUpperCase()} · {lastRun.stepsExecuted}
        {totalPart} steps
      </span>
      {timeText && <span className="opacity-75 font-normal">· {timeText}</span>}
    </span>
  );
}

interface TaughtSkillStepEditorProps {
  steps: TaughtSkillStep[];
  targetKind: TaughtSkillTargetKind;
  onChange: (nextSteps: TaughtSkillStep[]) => void;
  readOnly?: boolean;
  compact?: boolean;
}

export function TaughtSkillStepEditor({
  steps,
  targetKind,
  onChange,
  readOnly = false,
  compact = false,
}: TaughtSkillStepEditorProps) {
  const isDesktop = targetKind === 'isolated_desktop';

  const commit = (next: TaughtSkillStep[]) => {
    onChange(normalizeTaughtSkillSteps(next));
  };

  const updateStep = (index: number, patch: Partial<TaughtSkillStep>) => {
    const next = steps.map((s, idx) => (idx === index ? { ...s, ...patch } : s));
    commit(next);
  };

  const moveStep = (index: number, dir: -1 | 1) => {
    const targetIdx = index + dir;
    if (targetIdx < 0 || targetIdx >= steps.length) return;
    const next = [...steps];
    const [item] = next.splice(index, 1);
    next.splice(targetIdx, 0, item);
    commit(next);
  };

  const duplicateStep = (index: number) => {
    const src = steps[index];
    if (!src) return;
    const copy: TaughtSkillStep = {
      ...src,
      id: `step-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    };
    const next = [...steps];
    next.splice(index + 1, 0, copy);
    commit(next);
  };

  const deleteStep = (index: number) => {
    commit(steps.filter((_, idx) => idx !== index));
  };

  const addStep = () => {
    const newStep: TaughtSkillStep = {
      id: `step-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      order: steps.length,
      action: isDesktop ? 'click' : 'click',
      ...(isDesktop ? { x: 0, y: 0 } : { selector: '' }),
    };
    commit([...steps, newStep]);
  };

  const parseOptionalNumber = (raw: string): number | undefined => {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : undefined;
  };

  return (
    <div className="space-y-2" data-testid="taught-skill-step-editor">
      {steps.length === 0 ? (
        <div
          className="p-3 border control-radius text-[11px] text-center"
          style={{
            backgroundColor: 'var(--bg-input)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-muted)',
          }}
        >
          No workflow steps yet.{!readOnly ? ' Click Add Step below to build or customize steps.' : ''}
        </div>
      ) : (
        <div className="space-y-2">
          {steps.map((step, idx) => {
            const showUrl = step.action === 'navigate' || step.action === 'submit';
            const showSelector =
              !isDesktop &&
              step.action !== 'navigate' &&
              step.action !== 'wait' &&
              step.action !== 'screenshot' &&
              step.action !== 'note' &&
              step.action !== 'press' &&
              step.action !== 'hotkey';
            const showCoords =
              isDesktop &&
              (step.action === 'click' ||
                step.action === 'double_click' ||
                step.action === 'right_click' ||
                step.action === 'scroll' ||
                step.x !== undefined ||
                step.y !== undefined);
            const showKey = step.action === 'press' || step.action === 'hotkey';
            const showValue =
              step.action === 'fill' ||
              step.action === 'type' ||
              step.action === 'vault_fill' ||
              step.action === 'select' ||
              step.action === 'scroll';

            if (readOnly) {
              return (
                <div
                  key={step.id}
                  data-testid={`taught-step-row-${idx}`}
                  className="px-2.5 py-1.5 border control-radius flex items-start gap-2 text-[11px]"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <span
                    className="font-mono-tech text-[10px] font-semibold shrink-0 w-6"
                    style={{ color: 'var(--accent-primary)' }}
                  >
                    #{idx + 1}
                  </span>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className="px-1.5 py-0.5 border rounded font-mono-tech text-[9px] font-semibold uppercase"
                        style={{
                          borderColor: 'var(--border-default)',
                          backgroundColor: 'var(--bg-elevated)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {step.action}
                      </span>
                      {step.target && (
                        <span className="font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                          {step.target}
                        </span>
                      )}
                      {(step.isSecretPlaceholder || step.action === 'vault_fill') && (
                        <span
                          className="inline-flex items-center gap-0.5 px-1 py-0.5 border rounded font-mono-tech text-[8.5px]"
                          style={{
                            borderColor: 'var(--status-warning-border)',
                            backgroundColor: 'var(--status-warning-bg)',
                            color: 'var(--status-warning-text)',
                          }}
                        >
                          <KeyRound className="w-2.5 h-2.5" />
                          VAULT
                        </span>
                      )}
                    </div>
                    <div className="font-mono-tech text-[10px] flex flex-wrap gap-x-2.5 gap-y-0.5" style={{ color: 'var(--text-muted)' }}>
                      {step.url && <span className="truncate">url: {step.url}</span>}
                      {step.selector && <span className="truncate">selector: {step.selector}</span>}
                      {step.x !== undefined && step.y !== undefined && (
                        <span>
                          coords: ({step.x}, {step.y})
                        </span>
                      )}
                      {step.key && <span>key: {step.key}</span>}
                      {step.value !== undefined && step.value !== '' && (
                        <span className="truncate">value: {step.value}</span>
                      )}
                      {step.delayMs !== undefined && step.delayMs > 0 && <span>delay: {step.delayMs}ms</span>}
                    </div>
                    {step.note && (
                      <div className="text-[10.5px] italic" style={{ color: 'var(--text-secondary)' }}>
                        {step.note}
                      </div>
                    )}
                  </div>
                </div>
              );
            }

            return (
              <div
                key={step.id}
                data-testid={`taught-step-editor-row-${idx}`}
                className={`${compact ? 'p-2' : 'p-2.5'} border control-radius space-y-2`}
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor:
                    step.isSecretPlaceholder || step.action === 'vault_fill'
                      ? 'var(--status-warning-border)'
                      : 'var(--border-subtle)',
                }}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 flex-1 min-w-0">
                    <span
                      className="font-mono-tech text-[10px] font-semibold shrink-0"
                      style={{ color: 'var(--accent-primary)' }}
                    >
                      #{idx + 1}
                    </span>
                    <select
                      aria-label={`Step ${idx + 1} action`}
                      value={step.action}
                      onChange={(e) => {
                        const nextAction = e.target.value as TaughtSkillStepAction;
                        updateStep(idx, {
                          action: nextAction,
                          isSecretPlaceholder:
                            nextAction === 'vault_fill' ? true : step.isSecretPlaceholder,
                        });
                      }}
                      className="px-2 py-1 border font-mono-tech text-[10.5px] outline-none"
                      style={{
                        backgroundColor: 'var(--bg-base)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {TAUGHT_SKILL_STEP_ACTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label={`Step ${idx + 1} target label`}
                      value={step.target ?? ''}
                      onChange={(e) => updateStep(idx, { target: e.target.value || undefined })}
                      placeholder="Target label (e.g. Submit button)"
                      className="flex-1 min-w-[110px] px-2 py-1 border text-[11px] outline-none"
                      style={{
                        backgroundColor: 'var(--bg-base)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveStep(idx, -1)}
                      title="Move step up"
                      aria-label={`Move step ${idx + 1} up`}
                      className="p-1 border control-radius cursor-pointer disabled:opacity-30"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === steps.length - 1}
                      onClick={() => moveStep(idx, 1)}
                      title="Move step down"
                      aria-label={`Move step ${idx + 1} down`}
                      className="p-1 border control-radius cursor-pointer disabled:opacity-30"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => duplicateStep(idx)}
                      title="Duplicate step"
                      aria-label={`Duplicate step ${idx + 1}`}
                      className="p-1 border control-radius cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      <Copy className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteStep(idx)}
                      title="Delete step"
                      aria-label={`Delete step ${idx + 1}`}
                      className="p-1 border control-radius cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-danger-text)' }}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {showUrl && (
                    <input
                      aria-label={`Step ${idx + 1} URL`}
                      value={step.url ?? ''}
                      onChange={(e) => updateStep(idx, { url: e.target.value || undefined })}
                      placeholder="https://..."
                      className="sm:col-span-2 px-2 py-1 border font-mono-tech text-[10.5px] outline-none"
                      style={{
                        backgroundColor: 'var(--bg-base)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  )}
                  {showSelector && (
                    <input
                      aria-label={`Step ${idx + 1} selector`}
                      value={step.selector ?? ''}
                      onChange={(e) => updateStep(idx, { selector: e.target.value || undefined })}
                      placeholder="CSS / ARIA selector (e.g. button[type=submit])"
                      className="px-2 py-1 border font-mono-tech text-[10.5px] outline-none"
                      style={{
                        backgroundColor: 'var(--bg-base)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  )}
                  {showValue && (
                    <input
                      aria-label={`Step ${idx + 1} value`}
                      value={step.value ?? ''}
                      onChange={(e) => updateStep(idx, { value: e.target.value })}
                      placeholder={
                        step.action === 'vault_fill'
                          ? 'vault://<handle>'
                          : step.action === 'scroll'
                            ? 'e.g. down 400'
                            : 'Value / text to enter'
                      }
                      className="px-2 py-1 border font-mono-tech text-[10.5px] outline-none"
                      style={{
                        backgroundColor: 'var(--bg-base)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  )}
                  {showKey && (
                    <input
                      aria-label={`Step ${idx + 1} key`}
                      value={step.key ?? ''}
                      onChange={(e) => updateStep(idx, { key: e.target.value || undefined })}
                      placeholder={isDesktop ? 'Hotkey (e.g. Ctrl+S, Return)' : 'Key (e.g. Enter, Tab)'}
                      className="px-2 py-1 border font-mono-tech text-[10.5px] outline-none"
                      style={{
                        backgroundColor: 'var(--bg-base)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  )}
                  {showCoords && (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        aria-label={`Step ${idx + 1} X coordinate`}
                        value={step.x ?? ''}
                        onChange={(e) => updateStep(idx, { x: parseOptionalNumber(e.target.value) })}
                        placeholder="X"
                        className="w-1/2 px-2 py-1 border font-mono-tech text-[10.5px] outline-none"
                        style={{
                          backgroundColor: 'var(--bg-base)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      />
                      <input
                        type="number"
                        aria-label={`Step ${idx + 1} Y coordinate`}
                        value={step.y ?? ''}
                        onChange={(e) => updateStep(idx, { y: parseOptionalNumber(e.target.value) })}
                        placeholder="Y"
                        className="w-1/2 px-2 py-1 border font-mono-tech text-[10.5px] outline-none"
                        style={{
                          backgroundColor: 'var(--bg-base)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      />
                    </div>
                  )}
                  <div className="flex items-center gap-1.5 sm:col-span-2">
                    <input
                      type="number"
                      min={0}
                      max={120000}
                      step={100}
                      aria-label={`Step ${idx + 1} delay ms`}
                      value={step.delayMs ?? ''}
                      onChange={(e) => {
                        const v = parseOptionalNumber(e.target.value);
                        updateStep(idx, {
                          delayMs: v !== undefined ? Math.max(0, Math.min(120_000, Math.round(v))) : undefined,
                        });
                      }}
                      placeholder="Delay (ms)"
                      className="w-28 shrink-0 px-2 py-1 border font-mono-tech text-[10px] outline-none"
                      style={{
                        backgroundColor: 'var(--bg-base)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                    <input
                      aria-label={`Step ${idx + 1} note`}
                      value={step.note ?? ''}
                      onChange={(e) => updateStep(idx, { note: e.target.value || undefined })}
                      placeholder="Optional note / verification hint..."
                      className="flex-1 min-w-0 px-2 py-1 border text-[10.5px] outline-none"
                      style={{
                        backgroundColor: 'var(--bg-base)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!readOnly && (
        <button
          type="button"
          data-testid="taught-skill-add-step-btn"
          onClick={addStep}
          className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer hover:brightness-115"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-default)',
            color: 'var(--accent-primary)',
          }}
        >
          <Plus className="w-3 h-3" />
          ADD STEP
        </button>
      )}
    </div>
  );
}
