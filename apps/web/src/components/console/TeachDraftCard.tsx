import { useState } from 'react';
import type { TeachDraftCardPayload } from '@command-center/shared';
import { CheckCircle2, ChevronDown, ChevronRight, Save, Video, X } from 'lucide-react';
import { api } from '../../lib/api.js';

interface TeachDraftCardProps {
  draft: TeachDraftCardPayload;
  channelId: string;
  onSaved: (agentId: string) => Promise<void>;
  onDismissed: (recordingId: string, channelId: string) => Promise<void>;
}

export function TeachDraftCard({ draft, channelId, onSaved, onDismissed }: TeachDraftCardProps) {
  const [filename, setFilename] = useState(draft.suggestedFilename || 'workflow.md');
  const [cronExpr, setCronExpr] = useState('');
  const [content, setContent] = useState(draft.draftSkillMd);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  if (draft.status === 'dismissed') {
    return (
      <div
        className="border control-radius px-3 py-2 flex items-center gap-2 font-mono-tech text-[10.5px]"
        style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
      >
        <Video className="w-3.5 h-3.5" />
        Teach a Task draft dismissed — {draft.name} ({draft.stepsCount} step{draft.stepsCount === 1 ? '' : 's'})
      </div>
    );
  }

  if (draft.status === 'saved') {
    return (
      <div
        className="border control-radius px-3.5 py-2.5 space-y-2"
        style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success-muted)' }}
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 font-mono-tech text-[11px] font-semibold" style={{ color: 'var(--status-success)' }}>
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>
              SAVED SKILL: {draft.savedSkillFilename || filename}
              {draft.routineId ? ' + SCHEDULED ROUTINE' : ''}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 font-mono-tech text-[10px] cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            {expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            {expanded ? 'HIDE' : 'VIEW'}
          </button>
        </div>
        {expanded && (
          <pre
            className="p-2.5 border font-mono-tech text-[11px] whitespace-pre-wrap overflow-x-auto"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            {draft.draftSkillMd}
          </pre>
        )}
      </div>
    );
  }

  const handleSave = async () => {
    const cleanFile = filename.trim();
    if (!cleanFile || !content.trim()) {
      setError('Filename and skill content are required.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.saveTeachSkill(draft.recordingId, {
        filename: cleanFile,
        content,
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
      className="border control-radius p-3.5 space-y-2.5 text-xs"
      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-default)' }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-mono-tech text-[11px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
          <Video className="w-4 h-4" />
          TEACH A TASK DRAFT — {draft.name.toUpperCase()} ({draft.stepsCount} STEP{draft.stepsCount === 1 ? '' : 'S'})
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleDismiss()}
          className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer disabled:opacity-40"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
        >
          <X className="w-3 h-3" />
          DISMISS
        </button>
      </div>

      {error && (
        <div
          className="p-2 border text-[11px]"
          style={{
            backgroundColor: 'var(--status-danger-bg)',
            borderColor: 'var(--status-danger)',
            color: 'var(--status-danger-text)',
          }}
        >
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <label className="space-y-1">
          <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
            SKILL FILENAME
          </span>
          <input
            value={filename}
            onChange={(e) => setFilename(e.target.value)}
            placeholder="workflow.md"
            className="w-full px-2 py-1.5 border outline-none font-mono-tech text-[11px]"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
        </label>
        <label className="space-y-1">
          <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
            SCHEDULE AS ROUTINE (OPTIONAL CRON)
          </span>
          <input
            value={cronExpr}
            onChange={(e) => setCronExpr(e.target.value)}
            placeholder="e.g. 0 9 * * 1-5"
            className="w-full px-2 py-1.5 border outline-none font-mono-tech text-[11px]"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
        </label>
      </div>

      <textarea
        value={content}
        onChange={(e) => setContent(e.target.value)}
        rows={8}
        aria-label="Draft SKILL.md content"
        className="w-full p-2.5 border outline-none font-mono-tech text-[11px] leading-relaxed"
        style={{
          backgroundColor: 'var(--bg-input)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-primary)',
        }}
      />

      <div className="flex justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleSave()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10.5px] font-semibold cursor-pointer disabled:opacity-40"
          style={{
            backgroundColor: 'var(--status-success-bg)',
            borderColor: 'var(--status-success)',
            color: 'var(--status-success)',
          }}
        >
          <Save className="w-3.5 h-3.5" />
          {busy ? 'SAVING...' : cronExpr.trim() ? 'SAVE SKILL & ROUTINE' : 'SAVE SKILL'}
        </button>
      </div>
    </div>
  );
}
