import { useMemo, useState } from 'react';
import {
  normalizeTaughtSkillSteps,
  parseTaughtSkillWorkflowBlock,
  renderTaughtSkillMarkdown,
  type TaughtSkillStep,
  type TaughtSkillTargetKind,
  type TeachDraftCardPayload,
} from '@command-center/shared';
import { CheckCircle2, ChevronDown, ChevronRight, Save, Video, X } from 'lucide-react';
import { api } from '../../lib/api.js';
import { TaughtSkillStepEditor, TaughtSkillTargetBadge } from '../teach/TaughtSkillStepEditor.js';

interface TeachDraftCardProps {
  draft: TeachDraftCardPayload;
  channelId: string;
  onSaved: (agentId: string) => Promise<void>;
  onDismissed: (recordingId: string, channelId: string) => Promise<void>;
}

export function TeachDraftCard({ draft, channelId, onSaved, onDismissed }: TeachDraftCardProps) {
  const initialWorkflow = useMemo(
    () => parseTaughtSkillWorkflowBlock(draft.draftSkillMd),
    [draft.draftSkillMd],
  );
  const [filename, setFilename] = useState(draft.suggestedFilename || 'workflow.md');
  const [cronExpr, setCronExpr] = useState('');
  const [content, setContent] = useState(draft.draftSkillMd);
  const [steps, setSteps] = useState<TaughtSkillStep[]>(() =>
    initialWorkflow ? normalizeTaughtSkillSteps(initialWorkflow.steps) : [],
  );
  const [targetKind] = useState<TaughtSkillTargetKind>(
    initialWorkflow?.targetKind ?? 'browser',
  );
  const [editorMode, setEditorMode] = useState<'steps' | 'markdown'>(
    initialWorkflow ? 'steps' : 'markdown',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  if (draft.status === 'dismissed') {
    return (
      <div
        className="border rounded-xl px-3.5 py-2.5 flex items-center gap-2 text-[12px]"
        style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
      >
        <Video className="w-3.5 h-3.5 shrink-0" />
        <span>
          Teach a Task draft dismissed — {draft.name} ({draft.stepsCount} step{draft.stepsCount === 1 ? '' : 's'})
        </span>
      </div>
    );
  }

  if (draft.status === 'saved') {
    return (
      <div
        className="border rounded-xl overflow-hidden flex"
        style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'rgba(16, 185, 129, 0.28)' }}
      >
        <div className="w-[3px] shrink-0" style={{ backgroundColor: 'var(--status-success)' }} />
        <div className="flex-1 min-w-0 px-3.5 py-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-[12.5px] font-medium" style={{ color: 'var(--status-success)' }}>
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                Saved skill: {draft.savedSkillFilename || filename}
                {draft.routineId ? ' + scheduled routine' : ''}
              </span>
              {initialWorkflow && <TaughtSkillTargetBadge targetKind={initialWorkflow.targetKind} />}
            </div>
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center gap-1 text-[11.5px] font-medium cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              {expanded ? 'Hide' : 'View'}
            </button>
          </div>
          {expanded && (
            initialWorkflow ? (
              <TaughtSkillStepEditor
                steps={initialWorkflow.steps}
                targetKind={initialWorkflow.targetKind}
                onChange={() => {}}
                readOnly
                compact
              />
            ) : (
              <pre
                className="p-3 rounded-lg border font-mono-tech text-[11px] whitespace-pre-wrap overflow-x-auto m-0"
                style={{
                  backgroundColor: 'var(--bg-code)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                {draft.draftSkillMd}
              </pre>
            )
          )}
        </div>
      </div>
    );
  }

  const syncMarkdownFromSteps = (nextSteps: TaughtSkillStep[]) => {
    const rendered = renderTaughtSkillMarkdown({
      id: initialWorkflow?.id || draft.recordingId,
      name: draft.name,
      description:
        initialWorkflow?.description ||
        `Recorded workflow (${nextSteps.length} steps) captured via Teach a Task.`,
      targetKind,
      filename: filename.trim() || 'workflow.md',
      agentId: draft.agentId,
      recordingId: draft.recordingId,
      steps: nextSteps,
      lastRun: initialWorkflow?.lastRun ?? null,
      createdAt: initialWorkflow?.createdAt,
      updatedAt: new Date().toISOString(),
    });
    setContent(rendered);
  };

  const handleSave = async () => {
    const cleanFile = filename.trim();
    const normalizedSteps = normalizeTaughtSkillSteps(steps);
    const contentToSave =
      editorMode === 'steps' && initialWorkflow
        ? renderTaughtSkillMarkdown({
            id: initialWorkflow.id || draft.recordingId,
            name: draft.name,
            description: initialWorkflow.description,
            targetKind,
            filename: cleanFile,
            agentId: draft.agentId,
            recordingId: draft.recordingId,
            steps: normalizedSteps,
            lastRun: initialWorkflow.lastRun ?? null,
            createdAt: initialWorkflow.createdAt,
            updatedAt: new Date().toISOString(),
          })
        : content;

    if (!cleanFile || !contentToSave.trim()) {
      setError('Filename and skill content are required.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.saveTeachSkill(draft.recordingId, {
        filename: cleanFile,
        content: contentToSave,
        ...(initialWorkflow ? { steps: normalizedSteps, targetKind } : {}),
        createRoutine: cronExpr.trim()
          ? {
              name: `${draft.name} (Taught)`,
              cronExpr: cronExpr.trim(),
              timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
            }
          : undefined,
      });
      await onSaved(draft.agentId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDismiss = async () => {
    setBusy(true);
    setError(null);
    try {
      await onDismissed(draft.recordingId, channelId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="border rounded-xl overflow-hidden flex cc-modal-in"
      style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-default)', boxShadow: 'var(--shadow-card)' }}
    >
      <div className="w-[3px] shrink-0" style={{ backgroundColor: 'var(--accent-primary)' }} />
      <div className="flex-1 min-w-0 p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[13px] font-semibold flex-wrap" style={{ color: 'var(--text-primary)' }}>
            <Video className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
            <span>
              Teach a Task draft — {draft.name}{' '}
              <span className="font-normal tabular-nums" style={{ color: 'var(--text-muted)' }}>
                ({initialWorkflow ? steps.length : draft.stepsCount} step
                {(initialWorkflow ? steps.length : draft.stepsCount) === 1 ? '' : 's'})
              </span>
            </span>
            {initialWorkflow && <TaughtSkillTargetBadge targetKind={targetKind} />}
          </div>
          <div className="flex items-center gap-1.5">
            {initialWorkflow && (
              <div className="flex items-center border control-radius overflow-hidden" style={{ borderColor: 'var(--border-subtle)' }}>
                <button
                  type="button"
                  onClick={() => setEditorMode('steps')}
                  className="px-2 py-0.5 font-mono-tech text-[9.5px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: editorMode === 'steps' ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                    color: editorMode === 'steps' ? 'var(--accent-primary)' : 'var(--text-muted)',
                  }}
                >
                  Steps
                </button>
                <button
                  type="button"
                  onClick={() => {
                    syncMarkdownFromSteps(steps);
                    setEditorMode('markdown');
                  }}
                  className="px-2 py-0.5 font-mono-tech text-[9.5px] font-semibold cursor-pointer border-l"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: editorMode === 'markdown' ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                    color: editorMode === 'markdown' ? 'var(--accent-primary)' : 'var(--text-muted)',
                  }}
                >
                  SKILL.md
                </button>
              </div>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDismiss()}
              className="h-7 inline-flex items-center gap-1 px-2.5 rounded-md border text-[11.5px] font-medium cursor-pointer cc-hover-surface disabled:opacity-40"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
            >
              <X className="w-3.5 h-3.5" />
              Dismiss
            </button>
          </div>
        </div>

        {error && (
          <div
            className="p-2.5 rounded-lg border text-[11.5px]"
            style={{
              backgroundColor: 'var(--status-danger-bg)',
              borderColor: 'rgba(244, 63, 94, 0.35)',
              color: 'var(--status-danger-text)',
            }}
          >
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label className="space-y-1">
            <span className="cc-section-label text-[10px]">Skill filename</span>
            <input
              value={filename}
              onChange={(e) => setFilename(e.target.value)}
              placeholder="workflow.md"
              className="w-full px-2.5 py-1.5 rounded-lg border outline-none font-mono-tech text-[11.5px]"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            />
          </label>
          <label className="space-y-1">
            <span className="cc-section-label text-[10px]">Optional cron schedule</span>
            <input
              value={cronExpr}
              onChange={(e) => setCronExpr(e.target.value)}
              placeholder="e.g. 0 9 * * 1-5"
              className="w-full px-2.5 py-1.5 rounded-lg border outline-none font-mono-tech text-[11.5px]"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            />
          </label>
        </div>

        {editorMode === 'steps' && initialWorkflow ? (
          <TaughtSkillStepEditor
            steps={steps}
            targetKind={targetKind}
            onChange={(nextSteps) => {
              setSteps(nextSteps);
              syncMarkdownFromSteps(nextSteps);
            }}
            compact
          />
        ) : (
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={8}
            aria-label="Draft SKILL.md content"
            className="w-full p-3 rounded-lg border outline-none font-mono-tech text-[11.5px] leading-relaxed"
            style={{
              backgroundColor: 'var(--bg-code)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          />
        )}

        <div className="flex justify-end">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSave()}
            className="h-8 inline-flex items-center gap-1.5 px-3.5 rounded-lg text-[12px] font-medium cursor-pointer hover:brightness-110 disabled:opacity-40"
            style={{
              backgroundColor: 'var(--accent-primary)',
              color: '#090a0d',
            }}
          >
            <Save className="w-3.5 h-3.5" />
            {busy ? 'Saving…' : cronExpr.trim() ? 'Save skill & routine' : 'Save skill'}
          </button>
        </div>
      </div>
    </div>
  );
}
