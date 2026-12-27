import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentRecord, RecordedStep, TeachRecordingRecord } from '@command-center/shared';
import { Circle, Save, Square, Trash2, Video, X } from 'lucide-react';
import { api } from '../../lib/api.js';

interface TeachTaskModalProps {
  open: boolean;
  agents: AgentRecord[];
  selectedAgentId: string | null;
  liveStep: { recordingId: string; step: RecordedStep } | null;
  onClose: () => void;
  onSkillSaved: (agentId: string) => Promise<void>;
}

export function TeachTaskModal({ open, agents, selectedAgentId, liveStep, onClose, onSkillSaved }: TeachTaskModalProps) {
  const [recordings, setRecordings] = useState<TeachRecordingRecord[]>([]);
  const [agentId, setAgentId] = useState('');
  const [name, setName] = useState('');
  const [startUrl, setStartUrl] = useState('https://example.com');
  const [headless, setHeadless] = useState(false);
  const [activeRec, setActiveRec] = useState<TeachRecordingRecord | null>(null);
  const [draftMd, setDraftMd] = useState('');
  const [skillFilename, setSkillFilename] = useState('');
  const [scheduleCron, setScheduleCron] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    setRecordings(await api.listTeachRecordings());
  }, []);

  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const loadListRef = useRef(loadList);
  loadListRef.current = loadList;

  useEffect(() => {
    if (!open) return;
    setError(null);
    setNotice(null);
    setAgentId(selectedAgentId || agentsRef.current[0]?.id || '');
    void loadListRef.current();
  }, [open, selectedAgentId]);

  useEffect(() => {
    if (!liveStep || !activeRec || liveStep.recordingId !== activeRec.id) return;
    setActiveRec((prev) =>
      prev ? { ...prev, steps: [...prev.steps, liveStep.step] } : prev,
    );
  }, [liveStep, activeRec?.id]);

  if (!open) return null;

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!agentId || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const rec = await api.startTeachRecording({
        agentId,
        name: name.trim(),
        startUrl: startUrl.trim() || undefined,
        headless,
      });
      setActiveRec(rec);
      setNotice('Recording active — interact with the browser window, then click STOP & DRAFT SKILL.');
      await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async (recId: string) => {
    setBusy(true);
    setError(null);
    try {
      const rec = await api.stopTeachRecording(recId);
      setActiveRec(rec);
      setDraftMd(rec.draftSkillMd);
      setSkillFilename(
        `${rec.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'workflow'}.md`,
      );
      await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async () => {
    if (!activeRec || !draftMd.trim() || !skillFilename.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.saveTeachSkill(activeRec.id, {
        filename: skillFilename.trim(),
        content: draftMd,
        createRoutine: scheduleCron.trim()
          ? {
              name: `${activeRec.name} (Taught)`,
              cronExpr: scheduleCron.trim(),
              timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
            }
          : undefined,
      });
      setActiveRec(res.recording);
      setNotice(`Saved skill "${res.skillFilename}"${res.routineId ? ' and scheduled routine!' : ' to agent workspace!'}`);
      await loadList();
      await onSkillSaved(activeRec.agentId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 cc-backdrop-in"
      style={{ backgroundColor: 'var(--backdrop-bg)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Teach a Task Workflow Recorder"
        className="w-full max-w-3xl max-h-[88vh] flex flex-col border panel-radius overflow-hidden cc-modal-in"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', boxShadow: 'var(--shadow-modal)' }}
      >
        <div className="shrink-0 px-5 py-3.5 border-b flex items-center justify-between gap-3" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg flex items-center justify-center border shrink-0" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}>
              <Video className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold tracking-[-0.015em]" style={{ color: 'var(--text-primary)' }}>
                Teach a Task
              </h2>
              <p className="text-[12px] truncate" style={{ color: 'var(--text-muted)' }}>
                Demonstrate once in the browser — passwords auto-convert to <code className="font-mono-tech text-[11px]">vault://</code> placeholders.
              </p>
            </div>
          </div>
          <button type="button" aria-label="Close teach modal" onClick={onClose} className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface shrink-0" style={{ color: 'var(--text-muted)' }}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {error && (
            <div className="p-2 border" style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}>
              {error}
            </div>
          )}
          {notice && (
            <div className="p-2 border font-mono-tech" style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success-muted)', color: 'var(--status-success)' }}>
              ✓ {notice}
            </div>
          )}

          {/* Start Recorder Form */}
          {(!activeRec || activeRec.status === 'saved') && (
            <form onSubmit={(e) => void handleStart(e)} className="p-3 border control-radius space-y-3" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="space-y-1">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>WORKFLOW NAME</span>
                  <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Download Monthly Invoice" className="w-full px-2.5 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                </label>
                <label className="space-y-1">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>AGENT</span>
                  <select value={agentId} onChange={(e) => setAgentId(e.target.value)} className="w-full px-2 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
                    {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>START URL</span>
                  <input value={startUrl} onChange={(e) => setStartUrl(e.target.value)} placeholder="https://..." className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px]" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                </label>
              </div>
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={headless} onChange={(e) => setHeadless(e.target.checked)} />
                  <span style={{ color: 'var(--text-secondary)' }}>Record headlessly (otherwise opens visible Chrome/Edge window)</span>
                </label>
                <button type="submit" disabled={busy} className="inline-flex items-center gap-1.5 px-4 py-1.5 border control-radius font-mono-tech text-[10.5px] font-semibold cursor-pointer" style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}>
                  <Circle className="w-3 h-3 fill-current" />
                  START RECORDING
                </button>
              </div>
            </form>
          )}

          {/* Active Recording Live Step Log */}
          {activeRec && activeRec.status === 'recording' && (
            <div className="p-3 border control-radius space-y-2.5" style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)' }}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono-tech text-[11px] font-bold flex items-center gap-2" style={{ color: 'var(--status-danger-text)' }}>
                  <span className="w-2.5 h-2.5 rounded-full pip-awaiting" />
                  RECORDING: {activeRec.name} ({activeRec.steps.length} steps)
                </span>
                <button type="button" disabled={busy} onClick={() => void handleStop(activeRec.id)} className="inline-flex items-center gap-1 px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer" style={{ backgroundColor: 'var(--accent-bg-strong)', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}>
                  <Square className="w-3 h-3 fill-current" />
                  STOP &amp; DRAFT SKILL
                </button>
              </div>
              <div className="max-h-48 overflow-y-auto space-y-1 font-mono-tech text-[10.5px] p-2 bg-black/40 border" style={{ borderColor: 'var(--border-subtle)' }}>
                {activeRec.steps.length === 0 ? (
                  <div style={{ color: 'var(--text-muted)' }}>Waiting for browser interactions...</div>
                ) : (
                  activeRec.steps.map((s) => (
                    <div key={s.index} className="flex gap-2">
                      <span style={{ color: 'var(--accent-primary)' }}>#{s.index + 1}</span>
                      <span style={{ color: 'var(--status-success)' }}>{s.action.toUpperCase()}</span>
                      <span className="truncate" style={{ color: 'var(--text-primary)' }}>
                        {s.selector || s.url}
                        {s.value ? ` = ${s.value}` : ''}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Draft SKILL.md Editor */}
          {activeRec && activeRec.status === 'drafted' && (
            <div className="p-3 border control-radius space-y-2.5" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-default)' }}>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-mono-tech text-[11px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                  EDIT DRAFT SKILL.MD ({activeRec.steps.length} steps)
                </span>
                <div className="flex items-center gap-2">
                  <input value={skillFilename} onChange={(e) => setSkillFilename(e.target.value)} className="px-2 py-1 border font-mono-tech text-[10.5px] outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} placeholder="workflow.md" />
                  <input value={scheduleCron} onChange={(e) => setScheduleCron(e.target.value)} className="w-32 px-2 py-1 border font-mono-tech text-[10.5px] outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} placeholder="Cron (optional)" title="Optional 5-field cron to schedule as routine" />
                  <button type="button" disabled={busy} onClick={() => void handleSave()} className="inline-flex items-center gap-1 px-3 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer" style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success)', color: 'var(--status-success)' }}>
                    <Save className="w-3 h-3" />
                    SAVE SKILL
                  </button>
                </div>
              </div>
              <textarea value={draftMd} onChange={(e) => setDraftMd(e.target.value)} rows={12} className="w-full p-2.5 border outline-none font-mono-tech text-[11px] leading-relaxed" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
            </div>
          )}

          {/* Previous Recordings */}
          {recordings.length > 0 && (
            <div className="space-y-1.5 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>RECORDING ARCHIVE ({recordings.length})</div>
              {recordings.map((r) => (
                <div key={r.id} className="px-2.5 py-1.5 border flex items-center justify-between gap-2 font-mono-tech text-[10px]" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}>
                  <div className="truncate">
                    <span style={{ color: 'var(--text-primary)' }}>{r.name}</span>
                    <span className="ml-2" style={{ color: r.status === 'saved' ? 'var(--status-success)' : 'var(--accent-primary)' }}>
                      [{r.status.toUpperCase()}{r.savedSkillFilename ? `: ${r.savedSkillFilename}` : ''}]
                    </span>
                    <span className="ml-2" style={{ color: 'var(--text-muted)' }}>{r.steps.length} steps</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {r.status !== 'recording' && (
                      <button type="button" onClick={() => { setActiveRec(r); setDraftMd(r.draftSkillMd); setSkillFilename(r.savedSkillFilename || `${r.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.md`); }} className="px-2 py-0.5 border cursor-pointer" style={{ borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}>
                        OPEN
                      </button>
                    )}
                    <button type="button" onClick={() => void api.deleteTeachRecording(r.id).then(loadList)} className="p-0.5 cursor-pointer" style={{ color: 'var(--text-muted)' }}>
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
