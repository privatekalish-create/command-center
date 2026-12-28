import { useCallback, useEffect, useRef, useState } from 'react';
import {
  normalizeTaughtSkillSteps,
  parseTaughtSkillWorkflowBlock,
  recordedStepsToTaughtSkillSteps,
  renderTaughtSkillMarkdown,
  teachTargetToWorkflowTargetKind,
  workflowTargetKindToTeachTarget,
  type AgentRecord,
  type RecordedStep,
  type ReplayTaughtSkillResult,
  type TaughtSkillStep,
  type TaughtSkillTargetKind,
  type TaughtSkillWorkflow,
  type TeachRecordingRecord,
  type TeachTarget,
} from '@command-center/shared';
import {
  ChevronDown,
  ChevronRight,
  Circle,
  Globe,
  Loader2,
  Monitor,
  Pencil,
  Play,
  RotateCcw,
  Save,
  Square,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { api } from '../../lib/api.js';
import {
  TaughtSkillLastRunBadge,
  TaughtSkillStepEditor,
  TaughtSkillTargetBadge,
} from '../teach/TaughtSkillStepEditor.js';

interface TeachTaskModalProps {
  open: boolean;
  agents: AgentRecord[];
  selectedAgentId: string | null;
  liveStep: { recordingId: string; step: RecordedStep } | null;
  initialReRecord?: { name: string; targetKind: TaughtSkillTargetKind } | null;
  onClose: () => void;
  onSkillSaved: (agentId: string) => Promise<void>;
}

function slugifyFilename(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${base || 'workflow'}.md`;
}

function getWorkflowSkillKey(wf: TaughtSkillWorkflow): string {
  return wf.filename || wf.name || wf.id;
}

export function TeachTaskModal({
  open,
  agents,
  selectedAgentId,
  liveStep,
  initialReRecord = null,
  onClose,
  onSkillSaved,
}: TeachTaskModalProps) {
  const [recordings, setRecordings] = useState<TeachRecordingRecord[]>([]);
  const [taughtSkills, setTaughtSkills] = useState<TaughtSkillWorkflow[]>([]);
  const [loadingSkills, setLoadingSkills] = useState(false);
  const [agentId, setAgentId] = useState('');
  const [name, setName] = useState('');
  const [target, setTarget] = useState<TeachTarget>('browser');
  const [startUrl, setStartUrl] = useState('https://example.com');
  const [headless, setHeadless] = useState(false);
  const [activeRec, setActiveRec] = useState<TeachRecordingRecord | null>(null);
  const [draftSteps, setDraftSteps] = useState<TaughtSkillStep[]>([]);
  const [draftTargetKind, setDraftTargetKind] = useState<TaughtSkillTargetKind>('browser');
  const [draftDescription, setDraftDescription] = useState('');
  const [draftEditorTab, setDraftEditorTab] = useState<'steps' | 'markdown'>('steps');
  const [draftMd, setDraftMd] = useState('');
  const [skillFilename, setSkillFilename] = useState('');
  const [scheduleCron, setScheduleCron] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Saved taught skills inspection / editing / replay state
  const [expandedSkillId, setExpandedSkillId] = useState<string | null>(null);
  const [editingSkillId, setEditingSkillId] = useState<string | null>(null);
  const [editSkillName, setEditSkillName] = useState('');
  const [editSkillDesc, setEditSkillDesc] = useState('');
  const [editSkillSteps, setEditSkillSteps] = useState<TaughtSkillStep[]>([]);
  const [savingSkillId, setSavingSkillId] = useState<string | null>(null);
  const [replayingSkillId, setReplayingSkillId] = useState<string | null>(null);
  const [replayResultsBySkillId, setReplayResultsBySkillId] = useState<
    Record<string, ReplayTaughtSkillResult>
  >({});

  const loadList = useCallback(async () => {
    setRecordings(await api.listTeachRecordings());
  }, []);

  const loadTaughtSkills = useCallback(async (targetAgentId: string) => {
    if (!targetAgentId) {
      setTaughtSkills([]);
      return;
    }
    setLoadingSkills(true);
    try {
      const skills = await api.listTaughtSkills(targetAgentId);
      setTaughtSkills(skills);
    } catch {
      setTaughtSkills([]);
    } finally {
      setLoadingSkills(false);
    }
  }, []);

  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const loadListRef = useRef(loadList);
  loadListRef.current = loadList;
  const loadTaughtSkillsRef = useRef(loadTaughtSkills);
  loadTaughtSkillsRef.current = loadTaughtSkills;

  useEffect(() => {
    if (!open) return;
    setError(null);
    setNotice(null);
    const nextAgentId = selectedAgentId || agentsRef.current[0]?.id || '';
    setAgentId(nextAgentId);
    const nextAgent = agentsRef.current.find((a) => a.id === nextAgentId);
    if (initialReRecord) {
      setName(initialReRecord.name);
      const desiredTarget = workflowTargetKindToTeachTarget(initialReRecord.targetKind);
      setTarget(
        desiredTarget === 'desktop_vm' && nextAgent?.environment?.mode !== 'isolated_desktop'
          ? 'browser'
          : desiredTarget,
      );
      setActiveRec(null);
    } else if (nextAgent?.environment?.mode !== 'isolated_desktop') {
      setTarget('browser');
    }
    void loadListRef.current();
    if (nextAgentId) {
      void loadTaughtSkillsRef.current(nextAgentId);
    }
  }, [open, selectedAgentId, initialReRecord]);

  useEffect(() => {
    if (!open || !agentId) return;
    void loadTaughtSkills(agentId);
  }, [open, agentId, loadTaughtSkills]);

  const selectedAgent = agents.find((a) => a.id === agentId) ?? null;
  const supportsDesktopVm = selectedAgent?.environment?.mode === 'isolated_desktop';

  useEffect(() => {
    if (!supportsDesktopVm && target === 'desktop_vm') {
      setTarget('browser');
    }
  }, [supportsDesktopVm, target]);

  useEffect(() => {
    if (!liveStep || !activeRec || liveStep.recordingId !== activeRec.id) return;
    setActiveRec((prev) => (prev ? { ...prev, steps: [...prev.steps, liveStep.step] } : prev));
  }, [liveStep, activeRec?.id]);

  if (!open) return null;

  const hydrateDraftFromRecording = (rec: TeachRecordingRecord) => {
    const parsedWf = rec.workflow ?? parseTaughtSkillWorkflowBlock(rec.draftSkillMd);
    const nextTargetKind = parsedWf?.targetKind ?? teachTargetToWorkflowTargetKind(rec.target);
    const nextSteps = normalizeTaughtSkillSteps(
      parsedWf?.steps ?? recordedStepsToTaughtSkillSteps(rec.steps),
    );
    const nextDesc =
      parsedWf?.description ??
      `Recorded workflow (${nextSteps.length} step${nextSteps.length === 1 ? '' : 's'}) captured via Teach a Task (${nextTargetKind}).`;

    setActiveRec(rec);
    setDraftTargetKind(nextTargetKind);
    setDraftSteps(nextSteps);
    setDraftDescription(nextDesc);
    setDraftEditorTab('steps');
    setSkillFilename(rec.savedSkillFilename || slugifyFilename(rec.name));
    setDraftMd(
      rec.draftSkillMd ||
        renderTaughtSkillMarkdown({
          id: rec.id,
          name: rec.name,
          description: nextDesc,
          targetKind: nextTargetKind,
          agentId: rec.agentId,
          recordingId: rec.id,
          steps: nextSteps,
          lastRun: null,
          updatedAt: new Date().toISOString(),
        }),
    );
  };

  const syncDraftMarkdownFromSteps = (
    nextSteps: TaughtSkillStep[],
    nextDesc = draftDescription,
    nextTargetKind = draftTargetKind,
  ) => {
    if (!activeRec) return;
    setDraftMd(
      renderTaughtSkillMarkdown({
        id: activeRec.workflow?.id || activeRec.id,
        name: activeRec.name,
        description: nextDesc,
        targetKind: nextTargetKind,
        filename: skillFilename.trim() || slugifyFilename(activeRec.name),
        agentId: activeRec.agentId,
        recordingId: activeRec.id,
        steps: nextSteps,
        lastRun: activeRec.workflow?.lastRun ?? null,
        createdAt: activeRec.createdAt,
        updatedAt: new Date().toISOString(),
      }),
    );
  };

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!agentId || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const rec = await api.startTeachRecording({
        agentId,
        name: name.trim(),
        target,
        startUrl: target === 'browser' ? startUrl.trim() || undefined : undefined,
        headless: target === 'browser' ? headless : false,
      });
      setActiveRec(rec);
      setNotice(
        target === 'desktop_vm'
          ? 'Desktop VM recording active — perform your task inside the Isolated Desktop VM, then click STOP & INSPECT STEPS.'
          : 'Recording active — interact with the browser window, then click STOP & INSPECT STEPS.',
      );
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
      hydrateDraftFromRecording(rec);
      await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async () => {
    if (!activeRec || !skillFilename.trim()) return;
    const normalizedSteps = normalizeTaughtSkillSteps(draftSteps);
    const contentToSave =
      draftEditorTab === 'steps'
        ? renderTaughtSkillMarkdown({
            id: activeRec.workflow?.id || activeRec.id,
            name: activeRec.name,
            description: draftDescription,
            targetKind: draftTargetKind,
            filename: skillFilename.trim(),
            agentId: activeRec.agentId,
            recordingId: activeRec.id,
            steps: normalizedSteps,
            lastRun: activeRec.workflow?.lastRun ?? null,
            createdAt: activeRec.createdAt,
            updatedAt: new Date().toISOString(),
          })
        : draftMd;

    if (!contentToSave.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.saveTeachSkill(activeRec.id, {
        filename: skillFilename.trim(),
        content: contentToSave,
        steps: normalizedSteps,
        targetKind: draftTargetKind,
        description: draftDescription.trim() || undefined,
        createRoutine: scheduleCron.trim()
          ? {
              name: `${activeRec.name} (Taught)`,
              cronExpr: scheduleCron.trim(),
              timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
            }
          : undefined,
      });
      setActiveRec(res.recording);
      setNotice(
        `Saved durable taught skill "${res.skillFilename}" (${normalizedSteps.length} steps)${res.routineId ? ' and scheduled routine!' : '!'}`,
      );
      await Promise.all([
        loadList(),
        loadTaughtSkills(activeRec.agentId),
        onSkillSaved(activeRec.agentId),
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleBeginEditSavedSkill = (wf: TaughtSkillWorkflow) => {
    setExpandedSkillId(wf.id);
    setEditingSkillId(wf.id);
    setEditSkillName(wf.name);
    setEditSkillDesc(wf.description ?? '');
    setEditSkillSteps(normalizeTaughtSkillSteps(wf.steps));
    setError(null);
  };

  const handleSaveEditedSkill = async (wf: TaughtSkillWorkflow) => {
    if (!agentId) return;
    setSavingSkillId(wf.id);
    setError(null);
    setNotice(null);
    try {
      const updated = await api.updateTaughtSkill(agentId, getWorkflowSkillKey(wf), {
        name: editSkillName.trim() || wf.name,
        description: editSkillDesc.trim(),
        steps: normalizeTaughtSkillSteps(editSkillSteps),
      });
      setTaughtSkills((prev) =>
        prev.map((item) => (item.id === wf.id ? updated ?? { ...wf, steps: editSkillSteps } : item)),
      );
      setEditingSkillId(null);
      setNotice(`Updated taught skill "${editSkillName.trim() || wf.name}".`);
      await onSkillSaved(agentId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSkillId(null);
    }
  };

  const handleReplaySavedSkill = async (wf: TaughtSkillWorkflow) => {
    if (!agentId) return;
    setReplayingSkillId(wf.id);
    setExpandedSkillId(wf.id);
    setError(null);
    setNotice(null);
    try {
      const result = await api.replayTaughtSkill(agentId, getWorkflowSkillKey(wf));
      setReplayResultsBySkillId((prev) => ({ ...prev, [wf.id]: result }));
      setTaughtSkills((prev) =>
        prev.map((item) => (item.id === wf.id ? { ...item, lastRun: result.lastRun } : item)),
      );
      setNotice(
        `Replay finished (${result.lastRun.status}): ${result.lastRun.summary} (${result.lastRun.stepsExecuted} steps).`,
      );
      await onSkillSaved(agentId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setReplayingSkillId(null);
    }
  };

  const handleReRecordSavedSkill = (wf: TaughtSkillWorkflow) => {
    setActiveRec(null);
    setName(wf.name);
    const nextTarget = workflowTargetKindToTeachTarget(wf.targetKind);
    setTarget(nextTarget === 'desktop_vm' && !supportsDesktopVm ? 'browser' : nextTarget);
    setNotice(`Ready to re-record "${wf.name}". Click START RECORDING to capture updated steps.`);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 cc-backdrop-in"
      style={{
        backgroundColor: 'var(--backdrop-bg)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Teach a Task Workflow Recorder"
        data-testid="teach-task-modal"
        className="w-full max-w-4xl max-h-[88vh] flex flex-col border panel-radius overflow-hidden cc-modal-in"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
          boxShadow: 'var(--shadow-modal)',
        }}
      >
        <div
          className="shrink-0 px-5 py-3.5 border-b flex items-center justify-between gap-3"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-8 h-8 rounded-lg flex items-center justify-center border shrink-0"
              style={{
                backgroundColor: 'var(--bg-panel)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--accent-primary)',
              }}
            >
              <Video className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                className="text-[15px] font-semibold tracking-[-0.015em]"
                style={{ color: 'var(--text-primary)' }}
              >
                Teach a Task — Record, Inspect, Edit &amp; Replay
              </h2>
              <p className="text-[12px] truncate" style={{ color: 'var(--text-muted)' }}>
                Record workflows in Browser or Isolated Desktop VM, edit captured steps, and replay on demand. Passwords become <code className="font-mono-tech text-[11px]">vault://</code> placeholders.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close teach modal"
            onClick={onClose}
            className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {error && (
            <div
              className="p-2.5 border control-radius"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                borderColor: 'var(--status-danger)',
                color: 'var(--status-danger-text)',
              }}
            >
              {error}
            </div>
          )}
          {notice && (
            <div
              className="p-2.5 border control-radius font-mono-tech text-[11px]"
              style={{
                backgroundColor: 'var(--status-success-bg)',
                borderColor: 'var(--status-success-muted)',
                color: 'var(--status-success)',
              }}
            >
              ✓ {notice}
            </div>
          )}

          {/* Start Recorder Form */}
          {(!activeRec || activeRec.status === 'saved') && (
            <form
              onSubmit={(e) => void handleStart(e)}
              className="p-3 border control-radius space-y-3"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="space-y-1">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    WORKFLOW NAME
                  </span>
                  <input
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Download Monthly Invoice"
                    className="w-full px-2.5 py-1.5 border outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    AGENT
                  </span>
                  <select
                    value={agentId}
                    onChange={(e) => setAgentId(e.target.value)}
                    className="w-full px-2 py-1.5 border outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    START URL
                  </span>
                  <input
                    value={startUrl}
                    onChange={(e) => setStartUrl(e.target.value)}
                    disabled={target === 'desktop_vm'}
                    placeholder={target === 'desktop_vm' ? 'N/A for Desktop VM' : 'https://...'}
                    className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px] disabled:opacity-45"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </label>
              </div>

              <div className="space-y-1.5">
                <span className="block font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  TARGET ENVIRONMENT
                </span>
                <div
                  className="grid grid-cols-1 sm:grid-cols-2 gap-2"
                  role="radiogroup"
                  aria-label="Target Environment"
                >
                  <button
                    type="button"
                    data-testid="teach-target-browser"
                    onClick={() => setTarget('browser')}
                    aria-pressed={target === 'browser'}
                    className="flex items-start gap-2 p-2.5 border control-radius text-left cursor-pointer"
                    style={{
                      backgroundColor: target === 'browser' ? 'var(--accent-bg)' : 'var(--bg-input)',
                      borderColor: target === 'browser' ? 'var(--accent-primary)' : 'var(--border-subtle)',
                    }}
                  >
                    <Globe
                      className="w-4 h-4 shrink-0 mt-0.5"
                      style={{ color: target === 'browser' ? 'var(--accent-primary)' : 'var(--text-muted)' }}
                    />
                    <div>
                      <div className="font-mono-tech text-[10.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                        Embedded Browser
                      </div>
                      <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                        Records clicks, inputs, and navigation inside the agent&apos;s isolated Playwright browser.
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    data-testid="teach-target-desktop-vm"
                    disabled={!supportsDesktopVm}
                    onClick={() => {
                      if (supportsDesktopVm) setTarget('desktop_vm');
                    }}
                    aria-pressed={target === 'desktop_vm'}
                    title={
                      !supportsDesktopVm
                        ? 'Requires Isolated Desktop VM mode on the selected agent'
                        : 'Record actions inside the Isolated Desktop VM'
                    }
                    className="flex items-start gap-2 p-2.5 border control-radius text-left cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    style={{
                      backgroundColor: target === 'desktop_vm' ? 'var(--accent-bg)' : 'var(--bg-input)',
                      borderColor: target === 'desktop_vm' ? 'var(--accent-primary)' : 'var(--border-subtle)',
                    }}
                  >
                    <Monitor
                      className="w-4 h-4 shrink-0 mt-0.5"
                      style={{ color: target === 'desktop_vm' ? 'var(--accent-primary)' : 'var(--text-muted)' }}
                    />
                    <div>
                      <div className="font-mono-tech text-[10.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                        Isolated Desktop VM
                      </div>
                      <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                        {supportsDesktopVm
                          ? 'Wakes the Linux desktop VM and records desktop clicks, keys, and windows.'
                          : 'Disabled — switch this agent to Isolated Desktop VM mode in Agent Settings to enable.'}
                      </div>
                    </div>
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 flex-wrap">
                {target === 'browser' ? (
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={headless} onChange={(e) => setHeadless(e.target.checked)} />
                    <span style={{ color: 'var(--text-secondary)' }}>
                      Record headlessly (otherwise opens visible Chrome/Edge window)
                    </span>
                  </label>
                ) : (
                  <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Uses the agent&apos;s Isolated Desktop VM in live takeover mode.
                  </span>
                )}
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 border control-radius font-mono-tech text-[10.5px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--status-danger-bg)',
                    borderColor: 'var(--status-danger)',
                    color: 'var(--status-danger-text)',
                  }}
                >
                  <Circle className="w-3 h-3 fill-current" />
                  START RECORDING
                </button>
              </div>
            </form>
          )}

          {/* Active Recording Live Step Log */}
          {activeRec && activeRec.status === 'recording' && (
            <div
              className="p-3 border control-radius space-y-2.5"
              style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)' }}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span
                  className="font-mono-tech text-[11px] font-bold flex items-center gap-2"
                  style={{ color: 'var(--status-danger-text)' }}
                >
                  <span className="w-2.5 h-2.5 rounded-full pip-awaiting" />
                  RECORDING: {activeRec.name} ({activeRec.steps.length} steps)
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleStop(activeRec.id)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--accent-bg-strong)',
                    borderColor: 'var(--accent-primary)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  <Square className="w-3 h-3 fill-current" />
                  STOP &amp; INSPECT STEPS
                </button>
              </div>
              <div
                className="max-h-48 overflow-y-auto space-y-1 font-mono-tech text-[10.5px] p-2 bg-black/40 border"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {activeRec.steps.length === 0 ? (
                  <div style={{ color: 'var(--text-muted)' }}>
                    Waiting for {activeRec.target === 'desktop_vm' ? 'desktop VM' : 'browser'} interactions...
                  </div>
                ) : (
                  activeRec.steps.map((s) => (
                    <div key={s.index} className="flex gap-2">
                      <span style={{ color: 'var(--accent-primary)' }}>#{s.index + 1}</span>
                      <span style={{ color: 'var(--status-success)' }}>{s.action.toUpperCase()}</span>
                      <span className="truncate" style={{ color: 'var(--text-primary)' }}>
                        {s.label || s.selector || s.url}
                        {s.x !== undefined && s.y !== undefined ? ` (${s.x}, ${s.y})` : ''}
                        {s.value ? ` = ${s.value}` : ''}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Draft Captured Step Inspector & Editor */}
          {activeRec && activeRec.status === 'drafted' && (
            <div
              data-testid="teach-draft-step-inspector"
              className="p-3.5 border control-radius space-y-3"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-default)' }}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono-tech text-[11px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                    CAPTURED WORKFLOW: {activeRec.name} ({draftSteps.length} step{draftSteps.length === 1 ? '' : 's'})
                  </span>
                  <TaughtSkillTargetBadge targetKind={draftTargetKind} />
                </div>
                <div className="flex items-center gap-1.5">
                  <div className="flex items-center border control-radius overflow-hidden" style={{ borderColor: 'var(--border-subtle)' }}>
                    <button
                      type="button"
                      onClick={() => setDraftEditorTab('steps')}
                      className="px-2 py-1 font-mono-tech text-[9.5px] font-semibold cursor-pointer"
                      style={{
                        backgroundColor: draftEditorTab === 'steps' ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                        color: draftEditorTab === 'steps' ? 'var(--accent-primary)' : 'var(--text-muted)',
                      }}
                    >
                      STEPS ({draftSteps.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        syncDraftMarkdownFromSteps(draftSteps);
                        setDraftEditorTab('markdown');
                      }}
                      className="px-2 py-1 font-mono-tech text-[9.5px] font-semibold cursor-pointer border-l"
                      style={{
                        borderColor: 'var(--border-subtle)',
                        backgroundColor: draftEditorTab === 'markdown' ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                        color: draftEditorTab === 'markdown' ? 'var(--accent-primary)' : 'var(--text-muted)',
                      }}
                    >
                      SKILL.MD
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSave()}
                    data-testid="teach-save-skill-btn"
                    className="inline-flex items-center gap-1 px-3 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                    style={{
                      backgroundColor: 'var(--status-success-bg)',
                      borderColor: 'var(--status-success)',
                      color: 'var(--status-success)',
                    }}
                  >
                    <Save className="w-3 h-3" />
                    SAVE TAUGHT SKILL
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <label className="space-y-0.5">
                  <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                    SKILL FILENAME
                  </span>
                  <input
                    value={skillFilename}
                    onChange={(e) => setSkillFilename(e.target.value)}
                    className="w-full px-2 py-1 border font-mono-tech text-[10.5px] outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                    placeholder="workflow.md"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                    DESCRIPTION
                  </span>
                  <input
                    value={draftDescription}
                    onChange={(e) => {
                      setDraftDescription(e.target.value);
                      syncDraftMarkdownFromSteps(draftSteps, e.target.value);
                    }}
                    className="w-full px-2 py-1 border text-[11px] outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                    placeholder="What this skill automates..."
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                    CRON SCHEDULE (OPT)
                  </span>
                  <input
                    value={scheduleCron}
                    onChange={(e) => setScheduleCron(e.target.value)}
                    className="w-full px-2 py-1 border font-mono-tech text-[10.5px] outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                    placeholder="e.g. 0 9 * * 1-5"
                  />
                </label>
              </div>

              {draftEditorTab === 'steps' ? (
                <TaughtSkillStepEditor
                  steps={draftSteps}
                  targetKind={draftTargetKind}
                  onChange={(nextSteps) => {
                    setDraftSteps(nextSteps);
                    syncDraftMarkdownFromSteps(nextSteps);
                  }}
                />
              ) : (
                <textarea
                  value={draftMd}
                  onChange={(e) => setDraftMd(e.target.value)}
                  rows={12}
                  className="w-full p-2.5 border outline-none font-mono-tech text-[11px] leading-relaxed"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              )}
            </div>
          )}

          {/* Saved Durable Taught Skills (Inspect, Edit, Replay & Re-record) */}
          <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono-tech text-[10.5px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                SAVED TAUGHT SKILLS — {selectedAgent?.name?.toUpperCase() || 'AGENT'} ({taughtSkills.length})
              </span>
              {loadingSkills && (
                <span className="inline-flex items-center gap-1 font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Loading...
                </span>
              )}
            </div>

            {taughtSkills.length === 0 ? (
              <div
                className="p-3 border control-radius text-[11px] text-center"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-muted)',
                }}
              >
                No saved taught skills for {selectedAgent?.name || 'this agent'} yet. Record a workflow above to save a replayable skill.
              </div>
            ) : (
              <div className="space-y-2">
                {taughtSkills.map((wf) => {
                  const isExpanded = expandedSkillId === wf.id;
                  const isEditing = editingSkillId === wf.id;
                  const isReplaying = replayingSkillId === wf.id;
                  const isSaving = savingSkillId === wf.id;
                  const replayRes = replayResultsBySkillId[wf.id];
                  return (
                    <div
                      key={wf.id}
                      data-testid={`modal-taught-skill-${wf.filename || wf.id}`}
                      className="p-3 border control-radius space-y-2"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: isExpanded ? 'var(--border-default)' : 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-start justify-between gap-2 flex-wrap">
                        <button
                          type="button"
                          onClick={() => setExpandedSkillId(isExpanded ? null : wf.id)}
                          className="flex items-start gap-2 min-w-0 flex-1 text-left cursor-pointer"
                        >
                          {isExpanded ? (
                            <ChevronDown className="w-3.5 h-3.5 mt-0.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 mt-0.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                          )}
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-semibold text-[12px]" style={{ color: 'var(--text-primary)' }}>
                                {wf.name}
                              </span>
                              <TaughtSkillTargetBadge targetKind={wf.targetKind} />
                              <span
                                className="px-1.5 py-0.5 border rounded font-mono-tech text-[9px]"
                                style={{
                                  borderColor: 'var(--border-subtle)',
                                  color: 'var(--text-muted)',
                                }}
                              >
                                {wf.steps.length} step{wf.steps.length === 1 ? '' : 's'}
                              </span>
                              <TaughtSkillLastRunBadge lastRun={wf.lastRun} replaying={isReplaying} />
                            </div>
                            {wf.description && (
                              <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                                {wf.description}
                              </div>
                            )}
                            {wf.lastRun?.summary && (
                              <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                                Last run: {wf.lastRun.summary}
                              </div>
                            )}
                          </div>
                        </button>

                        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                          <button
                            type="button"
                            disabled={isReplaying || isSaving}
                            onClick={() => void handleReplaySavedSkill(wf)}
                            data-testid={`modal-replay-taught-${wf.filename || wf.id}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-45"
                            style={{
                              backgroundColor: 'var(--status-success-bg)',
                              borderColor: 'var(--status-success)',
                              color: 'var(--status-success)',
                            }}
                          >
                            {isReplaying ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Play className="w-3 h-3 fill-current" />
                            )}
                            {isReplaying ? 'REPLAYING...' : 'REPLAY'}
                          </button>
                          <button
                            type="button"
                            disabled={isReplaying || isSaving}
                            onClick={() => handleBeginEditSavedSkill(wf)}
                            className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer disabled:opacity-45"
                            style={{
                              borderColor: 'var(--border-subtle)',
                              backgroundColor: 'var(--bg-input)',
                              color: 'var(--accent-primary)',
                            }}
                          >
                            <Pencil className="w-3 h-3" />
                            EDIT STEPS
                          </button>
                          <button
                            type="button"
                            disabled={isReplaying || isSaving}
                            onClick={() => handleReRecordSavedSkill(wf)}
                            className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer disabled:opacity-45"
                            style={{
                              borderColor: 'var(--border-subtle)',
                              backgroundColor: 'var(--bg-input)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            <RotateCcw className="w-3 h-3" />
                            RE-RECORD
                          </button>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="pt-2 border-t space-y-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
                          {isEditing ? (
                            <div className="space-y-2">
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <input
                                  value={editSkillName}
                                  onChange={(e) => setEditSkillName(e.target.value)}
                                  placeholder="Skill name"
                                  className="px-2 py-1 border text-[11px] outline-none"
                                  style={{
                                    backgroundColor: 'var(--bg-input)',
                                    borderColor: 'var(--border-subtle)',
                                    color: 'var(--text-primary)',
                                  }}
                                />
                                <input
                                  value={editSkillDesc}
                                  onChange={(e) => setEditSkillDesc(e.target.value)}
                                  placeholder="Description"
                                  className="px-2 py-1 border text-[11px] outline-none"
                                  style={{
                                    backgroundColor: 'var(--bg-input)',
                                    borderColor: 'var(--border-subtle)',
                                    color: 'var(--text-primary)',
                                  }}
                                />
                              </div>
                              <TaughtSkillStepEditor
                                steps={editSkillSteps}
                                targetKind={wf.targetKind}
                                onChange={setEditSkillSteps}
                                compact
                              />
                              <div className="flex justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setEditingSkillId(null)}
                                  className="px-2.5 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer"
                                  style={{
                                    borderColor: 'var(--border-subtle)',
                                    color: 'var(--text-secondary)',
                                  }}
                                >
                                  CANCEL
                                </button>
                                <button
                                  type="button"
                                  disabled={isSaving}
                                  onClick={() => void handleSaveEditedSkill(wf)}
                                  className="inline-flex items-center gap-1 px-3 py-1 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-45"
                                  style={{
                                    backgroundColor: 'var(--accent-bg-strong)',
                                    borderColor: 'var(--accent-primary)',
                                    color: 'var(--accent-primary)',
                                  }}
                                >
                                  <Save className="w-3 h-3" />
                                  {isSaving ? 'SAVING...' : 'SAVE STEPS'}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <TaughtSkillStepEditor
                              steps={wf.steps}
                              targetKind={wf.targetKind}
                              onChange={() => {}}
                              readOnly
                              compact
                            />
                          )}

                          {replayRes && replayRes.stepResults.length > 0 && (
                            <div
                              className="p-2 border control-radius space-y-1"
                              style={{
                                backgroundColor: 'var(--bg-panel)',
                                borderColor: 'var(--border-subtle)',
                              }}
                            >
                              <div className="font-mono-tech text-[9.5px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                                REPLAY TRACE ({replayRes.lastRun.stepsExecuted}/{replayRes.stepResults.length})
                              </div>
                              {replayRes.stepResults.map((sr) => (
                                <div
                                  key={`${sr.stepId}-${sr.order}`}
                                  className="flex items-center justify-between gap-2 font-mono-tech text-[9.5px]"
                                >
                                  <span className="truncate" style={{ color: 'var(--text-primary)' }}>
                                    #{sr.order + 1} {sr.action}
                                    {sr.detail ? ` — ${sr.detail}` : ''}
                                    {sr.error ? ` (${sr.error})` : ''}
                                  </span>
                                  <span
                                    className="shrink-0 uppercase font-semibold"
                                    style={{
                                      color:
                                        sr.status === 'success'
                                          ? 'var(--status-success)'
                                          : sr.status === 'failed'
                                            ? 'var(--status-danger-text)'
                                            : 'var(--text-muted)',
                                    }}
                                  >
                                    {sr.status}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Previous Recordings */}
          {recordings.length > 0 && (
            <div className="space-y-1.5 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                RECORDING ARCHIVE ({recordings.length})
              </div>
              {recordings.map((r) => (
                <div
                  key={r.id}
                  className="px-2.5 py-1.5 border flex items-center justify-between gap-2 font-mono-tech text-[10px]"
                  style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="truncate">
                    <span style={{ color: 'var(--text-primary)' }}>{r.name}</span>
                    {r.target === 'desktop_vm' && (
                      <span
                        className="ml-2 px-1 py-0.5 border text-[9px]"
                        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                      >
                        ISOLATED VM
                      </span>
                    )}
                    <span
                      className="ml-2"
                      style={{
                        color: r.status === 'saved' ? 'var(--status-success)' : 'var(--accent-primary)',
                      }}
                    >
                      [{r.status.toUpperCase()}
                      {r.savedSkillFilename ? `: ${r.savedSkillFilename}` : ''}]
                    </span>
                    <span className="ml-2" style={{ color: 'var(--text-muted)' }}>
                      {r.steps.length} steps
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {r.status !== 'recording' && (
                      <button
                        type="button"
                        onClick={() => hydrateDraftFromRecording(r)}
                        className="px-2 py-0.5 border cursor-pointer"
                        style={{ borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}
                      >
                        INSPECT / EDIT
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void api.deleteTeachRecording(r.id).then(loadList)}
                      className="p-0.5 cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                    >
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
