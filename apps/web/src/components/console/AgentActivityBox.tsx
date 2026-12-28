import { memo, useEffect, useState } from 'react';
import type {
  AgentActivityPhase,
  MessageActivityStep,
  MessageActivitySummary,
} from '@command-center/shared';
import { api } from '../../lib/api.js';
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  ShieldAlert,
  Square,
  Wrench,
  XCircle,
} from 'lucide-react';

interface AgentActivityBoxProps {
  mode: 'live' | 'completed';
  messageId?: string;
  phase?: AgentActivityPhase;
  phaseLabel?: string;
  startedAt?: string;
  modelUsed?: string | null;
  steps: MessageActivityStep[];
  summary?: MessageActivitySummary | null;
  verboseMode: boolean;
  onToggleVerboseMode?: () => void;
}

const OUTPUT_PREVIEW_CHARS = 600;
const RAW_AIM_ID_RE = /\baim-[a-z0-9_-]+\b/gi;

function stripRawAimIds(raw: string): string {
  return raw
    .replace(/\s*\|\s*msg=aim-[a-z0-9_-]+/gi, '')
    .replace(/\(\s*aim-[a-z0-9_-]+\s*\)/gi, '')
    .replace(RAW_AIM_ID_RE, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;:])/g, '$1')
    .trim();
}

function parseJsonObjectSafe(raw?: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function sanitizeArgsForDisplay(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === 'string') {
      out[k] = RAW_AIM_ID_RE.test(v) ? (k.toLowerCase().includes('id') ? '[internal]' : stripRawAimIds(v)) : v;
      RAW_AIM_ID_RE.lastIndex = 0;
    } else if (Array.isArray(v)) {
      out[k] = v.map((item) => {
        if (typeof item === 'string') {
          const matched = RAW_AIM_ID_RE.test(item);
          RAW_AIM_ID_RE.lastIndex = 0;
          return matched ? '[internal]' : item;
        }
        return item;
      });
    } else {
      out[k] = v;
    }
  }
  return out;
}

function formatStepDisplay(step: MessageActivityStep): {
  label: string;
  subtitle: string | null;
  outputText: string;
} {
  const parsedOutput = parseJsonObjectSafe(step.outputText);
  const delivery =
    parsedOutput?.delivery && typeof parsedOutput.delivery === 'object' && !Array.isArray(parsedOutput.delivery)
      ? (parsedOutput.delivery as Record<string, unknown>)
      : null;

  const toAgentName =
    (typeof parsedOutput?.recipientDisplay === 'string' && parsedOutput.recipientDisplay) ||
    (typeof parsedOutput?.toAgentName === 'string' && parsedOutput.toAgentName) ||
    (typeof delivery?.toAgentName === 'string' && delivery.toAgentName) ||
    (typeof step.inputArgs?.toAgentName === 'string' && step.inputArgs.toAgentName) ||
    (typeof step.inputArgs?.toAgent === 'string' && step.inputArgs.toAgent) ||
    null;

  const fromAgentName =
    (typeof parsedOutput?.fromAgentName === 'string' && parsedOutput.fromAgentName) ||
    (typeof step.inputArgs?.fromAgentName === 'string' && step.inputArgs.fromAgentName) ||
    (typeof step.inputArgs?.fromAgent === 'string' && step.inputArgs.fromAgent) ||
    null;

  const subject =
    (typeof step.inputArgs?.subject === 'string' && step.inputArgs.subject) ||
    (typeof parsedOutput?.subject === 'string' && parsedOutput.subject) ||
    null;

  let label = stripRawAimIds(step.label) || step.label;
  if (step.toolName === 'agent_send_message' && toAgentName && !label.includes(toAgentName)) {
    label = `Message ${toAgentName}`;
  } else if (step.toolName === 'agent_read_inbox' && fromAgentName && !label.includes(fromAgentName)) {
    label = `Read inbox from ${fromAgentName}`;
  }

  const rawSubtitle =
    step.kind === 'reasoning'
      ? step.summary || 'Thinking…'
      : step.targetSummary || step.summary || '';
  let subtitle = rawSubtitle ? stripRawAimIds(rawSubtitle) : '';

  if (step.toolName === 'agent_send_message' && (!subtitle || RAW_AIM_ID_RE.test(rawSubtitle))) {
    RAW_AIM_ID_RE.lastIndex = 0;
    if (toAgentName) {
      subtitle = subject ? `To ${toAgentName}: ${stripRawAimIds(subject)}` : `To ${toAgentName}`;
    }
  } else if (step.toolName === 'agent_read_inbox' && !subtitle && fromAgentName) {
    subtitle = `From ${fromAgentName}`;
  }
  RAW_AIM_ID_RE.lastIndex = 0;

  let outputText = step.outputText ?? '';
  if (outputText) {
    outputText = stripRawAimIds(outputText);
  }

  return {
    label,
    subtitle: subtitle || null,
    outputText,
  };
}

function formatElapsed(ms: number): string {
  const safeMs = Math.max(0, ms);
  if (safeMs < 1000) return `${Math.max(1, Math.round(safeMs / 100) / 10)}s`;
  const totalSec = Math.round(safeMs / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m ${secs}s`;
}

function formatStepDuration(ms?: number | null): string | null {
  if (ms === null || ms === undefined) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function decisionLabel(decision?: string | null): string | null {
  if (!decision) return null;
  switch (decision) {
    case 'auto_approved':
      return 'auto_approved';
    case 'user_approved':
    case 'approved':
    case 'edited_approved':
      return 'user_approved';
    case 'user_denied':
    case 'denied':
      return 'user_denied';
    case 'grant_approved':
      return 'grant_approved';
    case 'allowed':
      return 'allowed';
    case 'stopped':
      return 'stopped';
    default:
      return decision;
  }
}

function stepStatusColor(status: MessageActivityStep['status']): string {
  switch (status) {
    case 'success':
      return 'var(--status-success)';
    case 'running':
      return 'var(--accent-primary)';
    case 'waiting_approval':
      return 'var(--accent-primary)';
    case 'denied':
    case 'error':
      return 'var(--status-danger)';
    case 'stopped':
      return 'var(--text-muted)';
  }
}

function StepStatusIcon({ step }: { step: MessageActivityStep }) {
  const color = stepStatusColor(step.status);
  if (step.status === 'running') {
    return <Loader2 className="w-3 h-3 shrink-0 animate-spin" style={{ color }} />;
  }
  if (step.status === 'waiting_approval') {
    return <ShieldAlert className="w-3 h-3 shrink-0" style={{ color }} />;
  }
  if (step.status === 'denied' || step.status === 'error') {
    return <XCircle className="w-3 h-3 shrink-0" style={{ color }} />;
  }
  if (step.status === 'stopped') {
    return <Square className="w-2.5 h-2.5 shrink-0 fill-current" style={{ color }} />;
  }
  if (step.kind === 'reasoning') {
    return <Brain className="w-3 h-3 shrink-0" style={{ color: 'var(--accent-primary)' }} />;
  }
  return <CheckCircle2 className="w-3 h-3 shrink-0" style={{ color }} />;
}

function ActivityStepRow({ step, verboseMode }: { step: MessageActivityStep; verboseMode: boolean }) {
  const [showFullOutput, setShowFullOutput] = useState(false);
  const dur = formatStepDuration(step.durationMs);
  const verdict = decisionLabel(step.decision);
  const display = formatStepDisplay(step);
  const outputText = display.outputText;
  const outputTruncated = outputText.length > OUTPUT_PREVIEW_CHARS && !showFullOutput;
  const visibleOutput = outputTruncated ? `${outputText.slice(0, OUTPUT_PREVIEW_CHARS)}…` : outputText;

  return (
    <div
      data-testid={`activity-step-${step.kind}`}
      className="px-2.5 py-1.5 border control-radius space-y-1.5"
      style={{
        backgroundColor: 'var(--bg-panel)',
        borderColor:
          step.status === 'denied' || step.status === 'error'
            ? 'rgba(239, 68, 68, 0.35)'
            : step.status === 'waiting_approval'
              ? 'var(--border-focus)'
              : 'var(--border-subtle)',
      }}
    >
      <div className="flex items-start justify-between gap-2 text-[11px]">
        <div className="flex items-start gap-2 min-w-0 flex-1">
          <span className="mt-0.5">
            <StepStatusIcon step={step} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center flex-wrap gap-1.5">
              <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                {display.label}
              </span>
              {step.status === 'waiting_approval' && (
                <span
                  className="font-mono-tech text-[9px] px-1 py-0.5 border"
                  style={{ borderColor: 'var(--border-focus)', color: 'var(--accent-primary)' }}
                >
                  Waiting for approval
                </span>
              )}
              {step.status === 'stopped' && (
                <span
                  className="font-mono-tech text-[9px] px-1 py-0.5 border"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                >
                  Stopped
                </span>
              )}
              {step.status === 'denied' && (
                <span
                  className="font-mono-tech text-[9px] px-1 py-0.5 border"
                  style={{ borderColor: 'rgba(239,68,68,0.45)', color: 'var(--status-danger-text)' }}
                >
                  Denied
                </span>
              )}
              {step.status === 'error' && (
                <span
                  className="font-mono-tech text-[9px] px-1 py-0.5 border"
                  style={{ borderColor: 'rgba(239,68,68,0.45)', color: 'var(--status-danger-text)' }}
                >
                  Error
                </span>
              )}
            </div>
            {display.subtitle && (
              <div
                className="text-[10.5px] truncate mt-0.5"
                style={{ color: 'var(--text-muted)' }}
                title={display.subtitle}
              >
                {display.subtitle}
              </div>
            )}
          </div>
        </div>
        {dur && (
          <span className="font-mono-tech text-[9.5px] shrink-0 tabular-nums" style={{ color: 'var(--text-muted)' }}>
            {dur}
          </span>
        )}
      </div>

      {/* Verbose Mode Technical Sub-Rows */}
      {verboseMode && (
        <div
          data-testid="activity-step-verbose"
          className="pl-5 pt-1.5 border-t space-y-1.5 text-[10px]"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          {(verdict || step.riskCategory || step.modelUsed || step.toolName) && (
            <div className="flex flex-wrap items-center gap-1.5 font-mono-tech text-[9px]">
              {step.toolName && (
                <span
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 border"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                >
                  <Wrench className="w-2.5 h-2.5" />
                  {step.toolName}
                </span>
              )}
              {verdict && (
                <span
                  className="px-1.5 py-0.5 border"
                  style={{
                    borderColor:
                      verdict === 'user_denied'
                        ? 'rgba(239,68,68,0.45)'
                        : verdict === 'auto_approved' || verdict === 'user_approved'
                          ? 'var(--status-success-muted)'
                          : 'var(--border-subtle)',
                    color:
                      verdict === 'user_denied'
                        ? 'var(--status-danger-text)'
                        : verdict === 'auto_approved' || verdict === 'user_approved'
                          ? 'var(--status-success)'
                          : 'var(--text-secondary)',
                  }}
                >
                  {verdict}
                </span>
              )}
              {step.riskCategory && (
                <span
                  className="px-1.5 py-0.5 border"
                  style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
                >
                  {step.riskCategory}
                </span>
              )}
              {step.modelUsed && (
                <span className="px-1.5 py-0.5 border" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                  {step.modelUsed}
                </span>
              )}
              {(step.inputTokens != null || step.outputTokens != null) && (
                <span className="px-1.5 py-0.5 border" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                  {step.inputTokens ?? 0} in / {step.outputTokens ?? 0} out tok
                </span>
              )}
            </div>
          )}

          {step.riskReason && (
            <div className="flex items-start gap-1 text-[10px]" style={{ color: 'var(--text-secondary)' }}>
              <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
              <span>{step.riskReason}</span>
            </div>
          )}

          {step.kind === 'reasoning' && step.reasoningText && (
            <div className="space-y-0.5">
              <div className="font-mono-tech text-[9px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                Reasoning
              </div>
              <pre
                className="p-2 border control-radius font-mono-tech text-[10px] whitespace-pre-wrap break-words max-h-48 overflow-y-auto m-0"
                style={{
                  backgroundColor: 'var(--bg-code)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                {step.reasoningText}
              </pre>
            </div>
          )}

          {step.kind === 'tool' && step.inputArgs && Object.keys(step.inputArgs).length > 0 && (
            <div className="space-y-0.5">
              <div className="font-mono-tech text-[9px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                Input arguments
              </div>
              <pre
                className="p-2 border control-radius font-mono-tech text-[10px] whitespace-pre-wrap break-words max-h-40 overflow-y-auto m-0"
                style={{
                  backgroundColor: 'var(--bg-code)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                {JSON.stringify(sanitizeArgsForDisplay(step.inputArgs), null, 2)}
              </pre>
            </div>
          )}

          {outputText && (
            <div className="space-y-0.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono-tech text-[9px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                  Output
                </span>
                {outputText.length > OUTPUT_PREVIEW_CHARS && (
                  <button
                    type="button"
                    onClick={() => setShowFullOutput((v) => !v)}
                    className="font-mono-tech text-[9px] underline cursor-pointer"
                    style={{ color: 'var(--accent-primary)' }}
                  >
                    {showFullOutput ? 'Collapse output' : 'Show full output'}
                  </button>
                )}
              </div>
              <pre
                data-testid="activity-step-output"
                className="p-2 border control-radius font-mono-tech text-[10px] whitespace-pre-wrap break-words max-h-56 overflow-y-auto m-0"
                style={{
                  backgroundColor: 'var(--bg-code)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                {visibleOutput}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export const AgentActivityBox = memo(function AgentActivityBox({
  mode,
  messageId,
  phase = 'thinking',
  phaseLabel,
  startedAt,
  modelUsed,
  steps,
  summary,
  verboseMode,
  onToggleVerboseMode,
}: AgentActivityBoxProps) {
  const [manualOverride, setManualOverride] = useState<boolean | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [lazySteps, setLazySteps] = useState<MessageActivityStep[] | null>(null);
  const [lazyLoading, setLazyLoading] = useState(false);

  // Reset manual override when switching between live/completed or toggling verbose mode live
  useEffect(() => {
    setManualOverride(null);
  }, [mode, verboseMode]);

  useEffect(() => {
    if (mode !== 'live') return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [mode]);

  const expanded = manualOverride !== null ? manualOverride : mode === 'live' && verboseMode;
  const effectiveSteps = steps.length > 0 ? steps : lazySteps ?? [];

  useEffect(() => {
    if (
      mode !== 'completed' ||
      !expanded ||
      !messageId ||
      steps.length > 0 ||
      lazySteps !== null ||
      lazyLoading ||
      (summary?.stepCount ?? 0) <= 0
    ) {
      return;
    }
    let cancelled = false;
    setLazyLoading(true);
    void api
      .getMessageSteps(messageId)
      .then((res) => {
        if (!cancelled) setLazySteps(res.steps ?? []);
      })
      .catch(() => {
        if (!cancelled) setLazySteps([]);
      })
      .finally(() => {
        if (!cancelled) setLazyLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, expanded, messageId, steps.length, lazySteps, lazyLoading, summary?.stepCount]);
  const startMs = startedAt ? new Date(startedAt).getTime() : nowMs;
  const elapsedMs = mode === 'live' ? Math.max(0, nowMs - startMs) : summary?.durationMs ?? 0;
  const stepCount = mode === 'live' ? steps.length : summary?.stepCount ?? steps.length;
  const stepText = `${stepCount} ${stepCount === 1 ? 'step' : 'steps'}`;

  const liveColor =
    phase === 'waiting_approval'
      ? 'var(--status-warning)'
      : phase === 'error'
        ? 'var(--status-danger)'
        : phase === 'stopped'
          ? 'var(--text-muted)'
          : 'var(--status-success)';

  const resolvedLabel =
    mode === 'live'
      ? phaseLabel ||
        (phase === 'waiting_approval'
          ? 'Waiting for approval'
          : phase === 'writing'
            ? 'Writing'
            : phase === 'working'
              ? 'Working'
              : 'Thinking')
      : summary?.status === 'stopped'
        ? `Stopped after ${formatElapsed(elapsedMs)}${stepCount > 0 ? ` • ${stepText}` : ''}`
        : summary?.status === 'error'
          ? `Failed after ${formatElapsed(elapsedMs)}${stepCount > 0 ? ` • ${stepText}` : ''}`
          : summary?.status === 'limit_reached'
            ? `Limit reached (${summary.modelRounds ?? '?'}/${summary.maxToolSteps ?? '?'} rounds${stepCount > 0 ? ` • ${stepText}` : ''}) in ${formatElapsed(elapsedMs)}`
            : `Completed in ${formatElapsed(elapsedMs)}${stepCount > 0 ? ` • ${stepText}` : ''}`;

  const displayModel = summary?.modelUsed ?? modelUsed ?? null;
  const hasTokens = summary?.inputTokens != null || summary?.outputTokens != null;

  return (
    <div
      data-testid={mode === 'live' ? 'agent-activity-live' : 'agent-activity-completed'}
      className="mb-2.5 border rounded-xl overflow-hidden"
      style={{
        backgroundColor: mode === 'live' ? 'var(--bg-panel)' : 'var(--bg-hover)',
        borderColor:
          mode === 'live' && phase === 'waiting_approval'
            ? 'var(--status-warning-border)'
            : 'var(--border-subtle)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5">
        <div className="flex items-center gap-2 min-w-0">
          {mode === 'live' ? (
            <span
              data-testid="activity-dots"
              className="cc-activity-dots shrink-0"
              style={{ color: liveColor }}
              aria-hidden="true"
            >
              <span className="cc-activity-dot" />
              <span className="cc-activity-dot" />
              <span className="cc-activity-dot" />
            </span>
          ) : (
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{
                backgroundColor:
                  summary?.status === 'stopped'
                    ? 'var(--text-muted)'
                    : summary?.status === 'error'
                      ? 'var(--status-danger)'
                      : summary?.status === 'limit_reached'
                        ? '#f59e0b'
                        : 'var(--status-success)',
              }}
            />
          )}
          <span
            data-testid="activity-status-label"
            className="text-[11px] font-medium truncate"
            style={{
              color:
                mode === 'live'
                  ? liveColor
                  : summary?.status === 'limit_reached'
                    ? '#fbbf24'
                    : 'var(--text-secondary)',
            }}
          >
            {resolvedLabel}
          </span>
          {mode === 'live' && (
            <span className="font-mono-tech text-[10px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
              {formatElapsed(elapsedMs)}
              {stepCount > 0 ? ` • ${stepText}` : ''}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {mode === 'live' && onToggleVerboseMode && (
            <button
              type="button"
              onClick={onToggleVerboseMode}
              className="px-1.5 py-0.5 border font-mono-tech text-[9px] cursor-pointer hover:brightness-125"
              style={{
                borderColor: verboseMode ? 'var(--border-focus)' : 'var(--border-subtle)',
                backgroundColor: verboseMode ? 'var(--accent-bg)' : 'transparent',
                color: verboseMode ? 'var(--accent-primary)' : 'var(--text-muted)',
              }}
              title="Toggle Verbose Mode"
            >
              {verboseMode ? 'Verbose' : 'Standard'}
            </button>
          )}
          <button
            type="button"
            data-testid="activity-toggle"
            aria-expanded={expanded}
            onClick={() => setManualOverride(!expanded)}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 font-mono-tech text-[9.5px] cursor-pointer hover:brightness-125"
            style={{ color: 'var(--text-muted)' }}
          >
            {expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            {expanded ? 'Hide activity' : 'Show activity'}
          </button>
        </div>
      </div>

      {expanded && (
        <div
          data-testid="activity-drawer"
          className="px-2.5 pb-2 pt-1.5 border-t space-y-1.5"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          {verboseMode && (displayModel || hasTokens) && (
            <div className="flex flex-wrap items-center gap-2 font-mono-tech text-[9.5px] pb-1" style={{ color: 'var(--text-muted)' }}>
              {displayModel && <span>Model: {displayModel}</span>}
              {hasTokens && (
                <span>
                  Tokens: {summary?.inputTokens ?? 0} in / {summary?.outputTokens ?? 0} out
                </span>
              )}
            </div>
          )}
          {lazyLoading ? (
            <div className="text-[10.5px] px-1 py-1 flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
              <Loader2 className="w-3 h-3 animate-spin" />
              Loading activity steps…
            </div>
          ) : effectiveSteps.length === 0 ? (
            <div className="text-[10.5px] px-1 py-1" style={{ color: 'var(--text-muted)' }}>
              {mode === 'live' ? 'Preparing next step…' : 'No tool or reasoning steps recorded.'}
            </div>
          ) : (
            effectiveSteps.map((step) => (
              <ActivityStepRow key={step.id} step={step} verboseMode={verboseMode} />
            ))
          )}
        </div>
      )}
    </div>
  );
});
