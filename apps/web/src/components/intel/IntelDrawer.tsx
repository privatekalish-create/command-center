import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  normalizeTaughtSkillSteps,
  parseTaughtSkillWorkflowBlock,
  PERSONA_PRESETS,
  type AgentBrainSnapshot,
  type AgentRecord,
  type ApprovalRecord,
  type AuditLogRecord,
  type BrowserProfileRecord,
  type DesktopContainerState,
  type EnvActivityItem,
  type JobRecord,
  type MemoryAutoCaptureStatus,
  type MemoryBudgetSummary,
  type MemoryItem,
  type MemoryTier,
  type NormalizedMemoryTier,
  normalizeMemoryTier,
  type ReplayTaughtSkillResult,
  type ResolveApprovalInput,
  type SkillFile,
  type SkillRevisionRecord,
  type TaughtSkillStep,
  type TaughtSkillWorkflow,
  type TerminalSessionState,
} from '@command-center/shared';
import {
  Activity,
  Check,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FolderOpen,
  Globe,
  History,
  Loader2,
  Monitor,
  Pencil,
  Pin,
  Play,
  Plus,
  RotateCcw,
  Save,
  Search,
  Square,
  TerminalSquare,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { api } from '../../lib/api.js';
import { ApprovalCard } from '../console/ApprovalCard.js';
import { ActivityPanel } from '../env/ActivityPanel.js';
import { FilesPanel } from '../env/FilesPanel.js';
import { LiveDesktopPanel } from '../env/LiveDesktopPanel.js';
import { TerminalPanel } from '../env/TerminalPanel.js';
import {
  TaughtSkillLastRunBadge,
  TaughtSkillStepEditor,
  TaughtSkillTargetBadge,
} from '../teach/TaughtSkillStepEditor.js';
import { BrowserPanel } from './BrowserPanel.js';

export type IntelTab = 'desktop' | 'browser' | 'terminal' | 'files' | 'activity' | 'soul' | 'memory' | 'orders' | 'ops';

interface IntelDrawerProps {
  open: boolean;
  docked?: boolean;
  activeTab: IntelTab;
  onTabChange: (tab: IntelTab) => void;
  onClose: () => void;
  agent: AgentRecord | null;
  agents: AgentRecord[];
  brain: AgentBrainSnapshot | null;
  browserProfile: BrowserProfileRecord | null;
  browserProfiles?: BrowserProfileRecord[];
  spellCheckEnabled?: boolean;
  onBrowserProfileUpdated: (profile: BrowserProfileRecord) => void;
  onBrowserProfilesChanged?: () => Promise<void>;
  terminalState?: TerminalSessionState | null;
  onTerminalStateChange?: (state: TerminalSessionState) => void;
  desktopState?: DesktopContainerState | null;
  onDesktopStateUpdated?: (state: DesktopContainerState) => void;
  onOpenEnvironmentsSettings?: () => void;
  envActivities?: EnvActivityItem[];
  fileChangeTick?: number;
  jobs: JobRecord[];
  pendingApprovals: ApprovalRecord[];
  auditLogs: AuditLogRecord[];
  onRefreshBrain: (agentId: string) => Promise<void>;
  onCancelJob: (jobId: string) => void;
  onResolveApproval: (approvalId: string, input: ResolveApprovalInput) => Promise<void>;
  onReRecordTaughtSkill?: (workflow: TaughtSkillWorkflow) => void;
  onOpenTeachModal?: () => void;
  memoryAutoCaptureTick?: number;
  skillRevisionTick?: number;
}

export const IntelDrawer = memo(function IntelDrawer({
  open,
  docked = false,
  activeTab,
  onTabChange,
  onClose,
  agent,
  agents,
  brain,
  browserProfile,
  browserProfiles = [],
  spellCheckEnabled = true,
  onBrowserProfileUpdated,
  onBrowserProfilesChanged,
  terminalState = null,
  onTerminalStateChange,
  desktopState = null,
  onDesktopStateUpdated,
  onOpenEnvironmentsSettings,
  envActivities = [],
  fileChangeTick = 0,
  jobs,
  pendingApprovals,
  auditLogs,
  onRefreshBrain,
  onCancelJob,
  onResolveApproval,
  onReRecordTaughtSkill,
  onOpenTeachModal,
  memoryAutoCaptureTick = 0,
  skillRevisionTick = 0,
}: IntelDrawerProps) {
  const [soulDraft, setSoulDraft] = useState('');
  const [selectedPersonaPresetId, setSelectedPersonaPresetId] = useState<string | null>(null);
  const [memoryActionBusyId, setMemoryActionBusyId] = useState<string | null>(null);
  const [agentsDraft, setAgentsDraft] = useState('');
  const [memoryMdDraft, setMemoryMdDraft] = useState('');
  const [savingDoc, setSavingDoc] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  // Memory FTS5 search & add form
  const [memQuery, setMemQuery] = useState('');
  const [memResults, setMemResults] = useState<MemoryItem[] | null>(null);
  const [showRawMemMd, setShowRawMemMd] = useState(false);
  const [newMemContent, setNewMemContent] = useState('');
  const [newMemCategory, setNewMemCategory] = useState('fact');
  const [newMemTier, setNewMemTier] = useState<MemoryTier>('essential');
  const [newMemPinned, setNewMemPinned] = useState(true);
  const [memTierFilter, setMemTierFilter] = useState<'all' | NormalizedMemoryTier | 'auto'>('all');
  const [memAutoStatus, setMemAutoStatus] = useState<MemoryAutoCaptureStatus | null>(null);
  const [memBudget, setMemBudget] = useState<MemoryBudgetSummary | null>(null);
  const [pendingSkillRevisions, setPendingSkillRevisions] = useState<SkillRevisionRecord[]>([]);
  const [revisionActionBusyId, setRevisionActionBusyId] = useState<string | null>(null);

  const [selectedSkill, setSelectedSkill] = useState<string | null>(null);
  const [editingSkillFilename, setEditingSkillFilename] = useState<string | null>(null);
  const [skillDraftContent, setSkillDraftContent] = useState('');
  const [skillActionBusy, setSkillActionBusy] = useState<string | null>(null);
  const [skillActionError, setSkillActionError] = useState<string | null>(null);

  // Taught skills (durable replayable workflows) state
  const [taughtSkills, setTaughtSkills] = useState<TaughtSkillWorkflow[]>([]);
  const [expandedTaughtId, setExpandedTaughtId] = useState<string | null>(null);
  const [editingTaughtId, setEditingTaughtId] = useState<string | null>(null);
  const [editTaughtName, setEditTaughtName] = useState('');
  const [editTaughtDesc, setEditTaughtDesc] = useState('');
  const [editTaughtSteps, setEditTaughtSteps] = useState<TaughtSkillStep[]>([]);
  const [replayingTaughtId, setReplayingTaughtId] = useState<string | null>(null);
  const [savingTaughtId, setSavingTaughtId] = useState<string | null>(null);
  const [taughtReplayResults, setTaughtReplayResults] = useState<Record<string, ReplayTaughtSkillResult>>({});
  const [taughtError, setTaughtError] = useState<string | null>(null);
  const [drawerWidthMode, setDrawerWidthMode] = useState<'normal' | 'wide' | 'fullscreen'>('normal');
  const [splitPct, setSplitPct] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('cc_workspace_split_pct'));
      if (Number.isFinite(saved) && saved >= 24 && saved <= 75) return saved;
    } catch {
      // ignore storage errors
    }
    return 40;
  });
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [opsScope, setOpsScope] = useState<'agent' | 'all'>('agent');
  const [layoutMenuOpen, setLayoutMenuOpen] = useState(false);
  const layoutMenuRef = useRef<HTMLDivElement | null>(null);
  const tabStripRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!layoutMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (layoutMenuRef.current?.contains(e.target as Node)) return;
      setLayoutMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLayoutMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [layoutMenuOpen]);

  const applySplitPreset = (preset: 'chat' | 'half' | 'stage' | 'full') => {
    if (preset === 'full') {
      setDrawerWidthMode('fullscreen');
      return;
    }
    setDrawerWidthMode('normal');
    const next = preset === 'chat' ? 30 : preset === 'half' ? 50 : 62;
    setSplitPct(next);
    try {
      localStorage.setItem('cc_workspace_split_pct', String(next));
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!isDraggingSplit) return;
    const onMove = (e: MouseEvent) => {
      const pct = Math.max(24, Math.min(75, ((window.innerWidth - e.clientX) / window.innerWidth) * 100));
      setSplitPct(Math.round(pct * 10) / 10);
      setDrawerWidthMode('normal');
    };
    const onUp = () => {
      setIsDraggingSplit(false);
      try {
        localStorage.setItem('cc_workspace_split_pct', String(splitPct));
      } catch {
        // ignore
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [isDraggingSplit, splitPct]);

  useEffect(() => {
    if (activeTab === 'desktop' || activeTab === 'browser') {
      setSplitPct((cur) => {
        if (cur >= 45) return cur;
        try {
          if (localStorage.getItem('cc_workspace_split_pct')) return cur;
        } catch {
          // ignore
        }
        return 50;
      });
    }
  }, [activeTab]);

  useEffect(() => {
    setSoulDraft(brain?.soulMd ?? '');
    setAgentsDraft(brain?.agentsMd ?? '');
    setMemoryMdDraft(brain?.memoryMd ?? '');
    setMemResults(null);
    setMemQuery('');
  }, [brain?.agentId, brain?.soulMd, brain?.agentsMd, brain?.memoryMd]);

  useEffect(() => {
    setSelectedSkill((prev) =>
      prev && brain?.skills.some((s) => s.filename === prev) ? prev : brain?.skills[0]?.filename ?? null,
    );
    setSkillActionError(null);
  }, [brain?.agentId, brain?.skills]);

  useEffect(() => {
    setEditingSkillFilename(null);
    setSkillDraftContent('');
    setExpandedTaughtId(null);
    setEditingTaughtId(null);
    setTaughtError(null);
  }, [brain?.agentId]);

  const loadTaughtSkills = useCallback(async (agentIdToLoad: string) => {
    try {
      const list = await api.listTaughtSkills(agentIdToLoad);
      setTaughtSkills(list);
    } catch {
      // Fall back to workflows parsed directly from brain.skills
      setTaughtSkills([]);
    }
  }, []);

  useEffect(() => {
    if (!open || !agent?.id || activeTab !== 'orders') return;
    void loadTaughtSkills(agent.id);
  }, [open, agent?.id, activeTab, brain?.skills, loadTaughtSkills]);

  useEffect(() => {
    if (!saveNotice) return;
    const t = setTimeout(() => setSaveNotice(null), 2200);
    return () => clearTimeout(t);
  }, [saveNotice]);

  useEffect(() => {
    if (!open || !agent?.id || activeTab !== 'memory') return;
    void api
      .getMemoryAutoCaptureStatus(agent.id)
      .then((res) => {
        setMemAutoStatus(res.status);
        if (res.budget) setMemBudget(res.budget);
      })
      .catch(() => {
        // Keep locally derived fallback status if endpoint not wired yet
      });
  }, [open, agent?.id, activeTab, memoryAutoCaptureTick, brain?.memoryItems]);

  useEffect(() => {
    if (!open || !agent?.id || activeTab !== 'orders') return;
    void api
      .listSkillRevisions(agent.id, 'pending')
      .then((revs) => setPendingSkillRevisions(Array.isArray(revs) ? revs : []))
      .catch(() => {
        // Keep existing revisions if endpoint unavailable
      });
  }, [open, agent?.id, activeTab, skillRevisionTick, brain?.skills]);

  if (!open) return null;

  const soulDirty = brain !== null && soulDraft !== brain.soulMd;
  const agentsDirty = brain !== null && agentsDraft !== brain.agentsMd;
  const memoryMdDirty = brain !== null && memoryMdDraft !== brain.memoryMd;

  const handleSaveSoul = async () => {
    if (!agent) return;
    setSavingDoc('soul');
    try {
      await api.saveSoul(agent.id, soulDraft);
      await onRefreshBrain(agent.id);
      setSaveNotice('Persona saved (SOUL.md) — active on next turn');
    } finally {
      setSavingDoc(null);
    }
  };

  const handleSaveOrders = async () => {
    if (!agent) return;
    setSavingDoc('orders');
    try {
      await api.saveInstructions(agent.id, agentsDraft);
      await onRefreshBrain(agent.id);
      setSaveNotice('AGENTS.md saved — active on next turn');
    } finally {
      setSavingDoc(null);
    }
  };

  const handleSaveMemoryMd = async () => {
    if (!agent) return;
    setSavingDoc('memoryMd');
    try {
      await api.saveMemoryMd(agent.id, memoryMdDraft);
      await onRefreshBrain(agent.id);
      setSaveNotice('MEMORY.md saved — active on next turn');
    } finally {
      setSavingDoc(null);
    }
  };

  const handleSearchMemory = async (q: string) => {
    setMemQuery(q);
    if (!agent) return;
    if (!q.trim()) {
      setMemResults(null);
      return;
    }
    const items = await api.searchMemory(agent.id, q);
    setMemResults(items);
  };

  const handleAddMemoryItem = async () => {
    if (!agent || !newMemContent.trim()) return;
    await api.createMemoryItem(agent.id, {
      content: newMemContent.trim(),
      category: newMemCategory.trim() || 'fact',
      tier: newMemTier,
      pinned: newMemPinned,
    });
    setNewMemContent('');
    await onRefreshBrain(agent.id);
    if (memQuery.trim()) {
      setMemResults(await api.searchMemory(agent.id, memQuery));
    }
    setSaveNotice('Memory item indexed (FTS5)');
  };

  const handleTogglePin = async (item: MemoryItem) => {
    if (!agent) return;
    await api.updateMemoryItem(agent.id, item.id, { pinned: !item.pinned });
    await onRefreshBrain(agent.id);
    if (memQuery.trim()) {
      setMemResults(await api.searchMemory(agent.id, memQuery));
    }
  };

  const handleDeleteMemoryItem = async (item: MemoryItem) => {
    if (!agent) return;
    await api.deleteMemoryItem(agent.id, item.id);
    await onRefreshBrain(agent.id);
    if (memQuery.trim()) {
      setMemResults(await api.searchMemory(agent.id, memQuery));
    }
  };

  const handleUndoAutoMemory = async (item: MemoryItem) => {
    if (!agent || memoryActionBusyId) return;
    setMemoryActionBusyId(item.id);
    try {
      await api.undoAgentMemory(agent.id, item.id);
      await onRefreshBrain(agent.id);
      if (memQuery.trim()) {
        setMemResults(await api.searchMemory(agent.id, memQuery));
      }
      setSaveNotice('Auto-captured memory pruned');
    } finally {
      setMemoryActionBusyId(null);
    }
  };

  const handlePromoteAutoMemory = async (item: MemoryItem) => {
    if (!agent || memoryActionBusyId) return;
    setMemoryActionBusyId(item.id);
    try {
      await api.promoteAgentMemory(agent.id, item.id);
      await onRefreshBrain(agent.id);
      if (memQuery.trim()) {
        setMemResults(await api.searchMemory(agent.id, memQuery));
      }
      setSaveNotice('Memory pinned to Essential');
    } finally {
      setMemoryActionBusyId(null);
    }
  };

  const handleSetMemoryTier = async (item: MemoryItem, nextTier: MemoryTier) => {
    if (!agent || memoryActionBusyId) return;
    setMemoryActionBusyId(item.id);
    try {
      await api.updateMemoryTier(agent.id, item.id, nextTier);
      await onRefreshBrain(agent.id);
      if (memQuery.trim()) {
        setMemResults(await api.searchMemory(agent.id, memQuery));
      }
      setSaveNotice(
        nextTier === 'essential' ? 'Promoted to Essential (always in prompt)' : 'Demoted to Searchable (FTS5 archive)',
      );
    } finally {
      setMemoryActionBusyId(null);
    }
  };

  const handleApproveSkillRevision = async (rev: SkillRevisionRecord) => {
    if (!agent || revisionActionBusyId) return;
    setRevisionActionBusyId(rev.id);
    try {
      await api.approveSkillRevision(agent.id, rev.id);
      setPendingSkillRevisions((prev) => prev.filter((r) => r.id !== rev.id));
      await onRefreshBrain(agent.id);
      setSaveNotice(`Step patch applied to "${rev.skillName || rev.skillFilename}"`);
    } finally {
      setRevisionActionBusyId(null);
    }
  };

  const handleDismissSkillRevision = async (rev: SkillRevisionRecord) => {
    if (!agent || revisionActionBusyId) return;
    setRevisionActionBusyId(rev.id);
    try {
      await api.dismissSkillRevision(agent.id, rev.id);
      setPendingSkillRevisions((prev) => prev.filter((r) => r.id !== rev.id));
      setSaveNotice('Skill revision dismissed');
    } finally {
      setRevisionActionBusyId(null);
    }
  };

  const handleConfirmSkill = async (skill: SkillFile) => {
    if (!agent || skillActionBusy) return;
    setSkillActionBusy(skill.filename);
    setSkillActionError(null);
    try {
      await api.confirmSkill(agent.id, skill.filename);
      await onRefreshBrain(agent.id);
      setSaveNotice(`Approved skill "${skill.name || skill.filename}" — now active`);
    } catch (err) {
      setSkillActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSkillActionBusy(null);
    }
  };

  const handleDeleteSkill = async (skill: SkillFile) => {
    if (!agent || skillActionBusy) return;
    setSkillActionBusy(skill.filename);
    setSkillActionError(null);
    try {
      await api.deleteSkill(agent.id, skill.filename);
      setSelectedSkill((cur) => (cur === skill.filename ? null : cur));
      if (editingSkillFilename === skill.filename) {
        setEditingSkillFilename(null);
        setSkillDraftContent('');
      }
      await onRefreshBrain(agent.id);
      setSaveNotice(`Deleted skill "${skill.filename}"`);
    } catch (err) {
      setSkillActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSkillActionBusy(null);
    }
  };

  const handleStartEditSkill = (skill: SkillFile) => {
    setSelectedSkill(skill.filename);
    setEditingSkillFilename(skill.filename);
    setSkillDraftContent(skill.content);
    setSkillActionError(null);
  };

  const handleSaveSkill = async () => {
    if (!agent || !activeSkill || skillActionBusy) return;
    setSkillActionBusy(activeSkill.filename);
    setSkillActionError(null);
    try {
      await api.saveSkill(agent.id, activeSkill.filename, skillDraftContent);
      await onRefreshBrain(agent.id);
      setEditingSkillFilename(null);
      setSaveNotice(`Saved skill "${activeSkill.filename}"`);
    } catch (err) {
      setSkillActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSkillActionBusy(null);
    }
  };

  // Merge API taught skills with any structured workflows parsed from brain.skills
  const mergedTaughtSkills: TaughtSkillWorkflow[] = (() => {
    const byKey = new Map<string, TaughtSkillWorkflow>();
    for (const wf of taughtSkills) {
      byKey.set(wf.filename || wf.id, wf);
    }
    for (const s of brain?.skills ?? []) {
      const parsed = s.workflow ?? parseTaughtSkillWorkflowBlock(s.content);
      if (parsed) {
        const key = parsed.filename || s.filename || parsed.id;
        if (!byKey.has(key)) {
          byKey.set(key, { ...parsed, filename: parsed.filename || s.filename });
        }
      }
    }
    return Array.from(byKey.values());
  })();

  const handleStartEditTaughtSkill = (wf: TaughtSkillWorkflow) => {
    setExpandedTaughtId(wf.id);
    setEditingTaughtId(wf.id);
    setEditTaughtName(wf.name);
    setEditTaughtDesc(wf.description ?? '');
    setEditTaughtSteps(normalizeTaughtSkillSteps(wf.steps));
    setTaughtError(null);
  };

  const handleSaveTaughtSkill = async (wf: TaughtSkillWorkflow) => {
    if (!agent || savingTaughtId) return;
    setSavingTaughtId(wf.id);
    setTaughtError(null);
    try {
      const skillKey = wf.filename || wf.name || wf.id;
      const updated = await api.updateTaughtSkill(agent.id, skillKey, {
        name: editTaughtName.trim() || wf.name,
        description: editTaughtDesc.trim(),
        steps: normalizeTaughtSkillSteps(editTaughtSteps),
      });
      setTaughtSkills((prev) => {
        const exists = prev.some((x) => x.id === wf.id || (x.filename && x.filename === wf.filename));
        if (exists) {
          return prev.map((x) =>
            x.id === wf.id || (x.filename && x.filename === wf.filename)
              ? updated ?? { ...wf, name: editTaughtName.trim() || wf.name, description: editTaughtDesc.trim(), steps: editTaughtSteps }
              : x,
          );
        }
        return [updated ?? { ...wf, steps: editTaughtSteps }, ...prev];
      });
      setEditingTaughtId(null);
      await onRefreshBrain(agent.id);
      setSaveNotice(`Saved taught skill "${editTaughtName.trim() || wf.name}"`);
    } catch (err) {
      setTaughtError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingTaughtId(null);
    }
  };

  const handleReplayTaughtSkill = async (wf: TaughtSkillWorkflow) => {
    if (!agent || replayingTaughtId) return;
    setReplayingTaughtId(wf.id);
    setExpandedTaughtId(wf.id);
    setTaughtError(null);
    try {
      const skillKey = wf.filename || wf.name || wf.id;
      const result = await api.replayTaughtSkill(agent.id, skillKey);
      setTaughtReplayResults((prev) => ({ ...prev, [wf.id]: result }));
      setTaughtSkills((prev) => {
        const exists = prev.some((x) => x.id === wf.id || (x.filename && x.filename === wf.filename));
        if (exists) {
          return prev.map((x) =>
            x.id === wf.id || (x.filename && x.filename === wf.filename)
              ? { ...x, lastRun: result.lastRun }
              : x,
          );
        }
        return [{ ...wf, lastRun: result.lastRun }, ...prev];
      });
      await onRefreshBrain(agent.id);
      setSaveNotice(
        `Replayed "${wf.name}" (${result.lastRun.status}: ${result.lastRun.stepsExecuted} steps)`,
      );
    } catch (err) {
      setTaughtError(err instanceof Error ? err.message : String(err));
    } finally {
      setReplayingTaughtId(null);
    }
  };

  const getSkillBadgeInfo = (skill: SkillFile) => {
    if (skill.status === 'proposed') {
      return {
        label: skill.provenance === 'taught' ? 'PROPOSED (TAUGHT)' : 'PROPOSED (LEARNED)',
        borderColor: 'var(--status-warning-border, #f59e0b)',
        backgroundColor: 'var(--status-warning-bg, rgba(245, 158, 11, 0.14))',
        color: 'var(--status-warning-text, #fbbf24)',
      };
    }
    if (skill.provenance === 'taught') {
      return {
        label: 'TAUGHT',
        borderColor: 'var(--border-focus)',
        backgroundColor: 'var(--accent-bg)',
        color: 'var(--accent-primary)',
      };
    }
    if (skill.provenance === 'learned') {
      return {
        label: 'LEARNED',
        borderColor: 'var(--status-success-muted)',
        backgroundColor: 'var(--status-success-bg)',
        color: 'var(--status-success)',
      };
    }
    return {
      label: 'MANUAL',
      borderColor: 'var(--border-subtle)',
      backgroundColor: 'var(--bg-input)',
      color: 'var(--text-muted)',
    };
  };

  const allMemoryItems = memResults ?? brain?.memoryItems ?? [];
  const essentialMemoryItems = allMemoryItems.filter((m) => normalizeMemoryTier(m.tier) === 'essential');
  const searchableMemoryItems = allMemoryItems.filter((m) => normalizeMemoryTier(m.tier) === 'searchable');
  const effectiveBudget: MemoryBudgetSummary = memBudget ?? {
    essentialBytesUsed: essentialMemoryItems.reduce((sum, m) => sum + new Blob([m.content]).size, 0),
    essentialBudgetBytes: 8192,
    essentialCount: essentialMemoryItems.length,
    searchableCount: searchableMemoryItems.length,
  };
  const effectiveAutoStatus: MemoryAutoCaptureStatus = memAutoStatus ?? {
    enabled: true,
    runCount: 0,
    capturedCount: allMemoryItems.filter((m) => m.source === 'auto').length,
    lastRunAt: allMemoryItems.find((m) => m.source === 'auto')?.autoCapturedAt ?? null,
    lastCapturedAt: allMemoryItems.find((m) => m.source === 'auto')?.autoCapturedAt ?? null,
    lastStatus: allMemoryItems.some((m) => m.source === 'auto') ? 'captured' : 'never',
    lastCapturedIds: [],
  };
  const visibleMemoryItems = allMemoryItems.filter((item) => {
    if (memTierFilter === 'all') return true;
    if (memTierFilter === 'auto') return item.source === 'auto';
    return normalizeMemoryTier(item.tier) === memTierFilter;
  });
  const activeSkill = brain?.skills.find((s) => s.filename === selectedSkill) ?? null;

  const isIsolatedDesktop = agent?.environment?.mode === 'isolated_desktop';
  const tabs: Array<{ id: IntelTab; label: string; title: string; icon: React.ReactNode; badge?: boolean }> = [
    ...(isIsolatedDesktop
      ? [
          {
            id: 'desktop' as const,
            label: 'DESKTOP',
            title: 'Isolated Linux desktop container viewport',
            icon: <Monitor className="w-3.5 h-3.5" />,
            badge: Boolean(desktopState?.takeoverRequested),
          },
        ]
      : []),
    { id: 'browser', label: 'BROWSER', title: 'Persistent agent browser & tabs', icon: <Globe className="w-3.5 h-3.5" />, badge: Boolean(browserProfile?.takeoverRequested) },
    { id: 'terminal', label: 'TERM', title: 'Live terminal session', icon: <TerminalSquare className="w-3.5 h-3.5" />, badge: Boolean(terminalState?.runningCommand) },
    { id: 'files', label: 'FILES', title: 'Browse workspace, desktop home, and shared files', icon: <FolderOpen className="w-3.5 h-3.5" /> },
    { id: 'activity', label: 'ACT', title: 'Environment tool & file activity feed', icon: <History className="w-3.5 h-3.5" /> },
    { id: 'orders', label: 'RULES', title: 'Agent instructions (AGENTS.md), skills & workspace files', icon: <FileCode2 className="w-3.5 h-3.5" />, badge: agentsDirty },
    { id: 'ops', label: 'OPS', title: 'Pending approvals, running jobs & audit log', icon: <Activity className="w-3.5 h-3.5" />, badge: pendingApprovals.length > 0 },
  ];

  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  const widthClass =
    drawerWidthMode === 'fullscreen'
      ? 'w-full'
      : docked
        ? 'w-full min-w-0'
        : drawerWidthMode === 'wide'
          ? 'w-full xl:w-[50vw] xl:min-w-[520px] xl:max-w-[920px]'
          : 'w-full xl:w-[var(--cc-drawer-w)] xl:min-w-[320px]';

  const drawerStyle =
    !docked && drawerWidthMode === 'normal'
      ? ({
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          '--cc-drawer-w': `${splitPct}vw`,
        } as React.CSSProperties)
      : { backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' };

  const drawerBody = (
    <aside
      data-docked={docked ? 'true' : 'false'}
      className={`h-full ${widthClass} ${docked && drawerWidthMode !== 'fullscreen' ? 'min-h-0 flex-1' : 'shrink-0 border-l'} flex flex-col overflow-x-hidden`}
      style={drawerStyle}
    >
      {/* Vertical Inspector Header (Zero Horizontal Overflow) */}
      <div
        className="shrink-0 flex flex-col border-b overflow-x-hidden"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface)' }}
      >
        {!docked && (
          <div
            className="flex items-center justify-between gap-2 px-3 py-1.5 border-b"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <span className="font-mono-tech text-[9.5px] font-semibold tracking-[0.14em]" style={{ color: 'var(--text-muted)' }}>
              INSPECTOR
            </span>
            <div className="shrink-0 flex items-center gap-1">
              {drawerWidthMode === 'fullscreen' || splitPct >= 46 ? (
                <div className="hidden xl:flex items-center gap-0.5 shrink-0" data-testid="drawer-layout-presets">
                  {([
                    { id: 'chat', label: 'Chat', title: 'Prioritize chat (30% drawer)' },
                    { id: 'half', label: '50/50', title: 'Balanced split (50% drawer)' },
                    { id: 'stage', label: 'Stage', title: 'Wide stage (62% drawer)' },
                    { id: 'full', label: 'Full', title: 'Fullscreen drawer' },
                  ] as const).map((p) => {
                    const isActive =
                      (p.id === 'full' && drawerWidthMode === 'fullscreen') ||
                      (p.id === 'half' && drawerWidthMode === 'normal' && Math.abs(splitPct - 50) < 3) ||
                      (p.id === 'chat' && drawerWidthMode === 'normal' && Math.abs(splitPct - 30) < 3) ||
                      (p.id === 'stage' && drawerWidthMode === 'normal' && Math.abs(splitPct - 62) < 3);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        title={p.title}
                        onClick={() => applySplitPreset(p.id)}
                        className="px-1.5 py-0.5 font-mono-tech text-[8.5px] border cursor-pointer hover:brightness-125 whitespace-nowrap"
                        style={{
                          borderColor: isActive ? 'var(--accent-primary)' : 'var(--border-subtle)',
                          backgroundColor: isActive ? 'var(--accent-bg)' : 'transparent',
                          color: isActive ? 'var(--accent-primary)' : 'var(--text-muted)',
                        }}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="relative hidden xl:block shrink-0" ref={layoutMenuRef} data-testid="drawer-layout-presets">
                  <button
                    type="button"
                    onClick={() => setLayoutMenuOpen((v) => !v)}
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 font-mono-tech text-[9px] border cursor-pointer hover:brightness-125 whitespace-nowrap"
                    style={{
                      borderColor: layoutMenuOpen ? 'var(--accent-primary)' : 'var(--border-subtle)',
                      backgroundColor: layoutMenuOpen ? 'var(--accent-bg)' : 'var(--bg-elevated)',
                      color: layoutMenuOpen ? 'var(--accent-primary)' : 'var(--text-secondary)',
                    }}
                    title="Change workspace split layout"
                  >
                    {Math.round(splitPct)}%
                    <ChevronDown className="w-2.5 h-2.5" />
                  </button>
                  {layoutMenuOpen && (
                    <div
                      role="menu"
                      className="absolute right-0 mt-1 w-32 border control-radius shadow-xl z-40 py-1 font-mono-tech text-[9.5px]"
                      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
                    >
                      {([
                        { id: 'chat', label: 'Chat (30%)' },
                        { id: 'half', label: '50/50 (50%)' },
                        { id: 'stage', label: 'Stage (62%)' },
                        { id: 'full', label: 'Full (100%)' },
                      ] as const).map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setLayoutMenuOpen(false);
                            applySplitPreset(p.id);
                          }}
                          className="w-full text-left px-2.5 py-1.5 cursor-pointer hover:brightness-125"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded hover:brightness-125 cursor-pointer shrink-0"
                style={{ color: 'var(--text-muted)' }}
                title="Close drawer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        <nav
          ref={tabStripRef}
          aria-label="Inspector sections"
          data-testid="inspector-section-nav"
          className={`w-full min-w-0 flex items-center gap-1 px-2 py-1.5 ${
            docked ? 'flex-nowrap overflow-x-auto cc-no-scrollbar' : 'flex-wrap px-2.5 py-2 overflow-x-hidden'
          }`}
        >
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                title={tab.title}
                onClick={() => onTabChange(tab.id)}
                className={`relative flex items-center gap-1 ${
                  docked ? 'px-2 py-1 shrink-0 whitespace-nowrap' : 'px-2.5 py-1.5 gap-1.5'
                } rounded-md border font-mono-tech text-[10px] font-medium tracking-[0.06em] cursor-pointer transition-colors`}
                style={{
                  borderColor: active ? 'var(--accent-primary)' : 'var(--border-subtle)',
                  backgroundColor: active ? 'var(--accent-bg)' : 'var(--bg-elevated)',
                  color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
              >
                <span style={{ color: active ? 'var(--accent-primary)' : 'var(--text-muted)' }}>
                  {tab.icon}
                </span>
                <span>{tab.label}</span>
                {tab.badge && (
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: 'var(--status-warning)' }}
                  />
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {saveNotice && (
        <div
          className="shrink-0 px-3 py-1.5 font-mono-tech text-[10px] tracking-wider border-b"
          style={{
            backgroundColor: 'var(--status-success-bg)',
            borderColor: 'var(--status-success-muted)',
            color: 'var(--status-success)',
          }}
        >
          ✓ {saveNotice}
        </div>
      )}

      {/* Drawer Content — Top-to-Bottom Vertical Column */}
      <div
        data-testid="inspector-scroll-column"
        className={`flex-1 min-h-0 overflow-y-auto overflow-x-hidden ${docked ? 'p-2.5' : 'p-3.5'} flex flex-col gap-3`}
      >
        {!agent ? (
          <div className="text-xs font-mono-tech" style={{ color: 'var(--text-muted)' }}>
            Select an agent to inspect Persona &amp; Memory.
          </div>
        ) : activeTab === 'soul' ? (
          <div className="flex flex-col h-full gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-mono-tech text-[11px] font-semibold tracking-[0.12em]" style={{ color: 'var(--accent-primary)' }}>
                  PERSONA // IDENTITY &amp; VOICE
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Hot-loaded into every turn to shape {agent.name}&apos;s character (stored in SOUL.md).
                </div>
              </div>
              <button
                type="button"
                disabled={!soulDirty || savingDoc === 'soul'}
                onClick={() => void handleSaveSoul()}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                style={{
                  borderColor: soulDirty ? 'var(--accent-primary)' : 'var(--border-subtle)',
                  backgroundColor: soulDirty ? 'var(--accent-bg-strong)' : 'var(--bg-elevated)',
                  color: 'var(--accent-primary)',
                }}
              >
                <Save className="w-3 h-3" />
                {savingDoc === 'soul' ? 'SAVING' : 'SAVE'}
              </button>
            </div>

            <div className="space-y-1.5">
              <div className="font-mono-tech text-[9px] tracking-wider" style={{ color: 'var(--text-muted)' }}>
                PERSONA PRESETS:
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5" data-testid="persona-presets-grid">
                {PERSONA_PRESETS.map((preset) => {
                  const active = selectedPersonaPresetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-testid={`persona-preset-${preset.id}`}
                      title={preset.tagline}
                      onClick={() => {
                        setSelectedPersonaPresetId(preset.id);
                        setSoulDraft(preset.content);
                      }}
                      className="text-left px-2 py-1.5 border control-radius cursor-pointer hover:brightness-125"
                      style={{
                        borderColor: active ? 'var(--accent-primary)' : 'var(--border-subtle)',
                        backgroundColor: active ? 'var(--accent-bg)' : 'var(--bg-elevated)',
                        color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
                      }}
                    >
                      <div className="font-mono-tech text-[10px] font-semibold">{preset.label}</div>
                      <div className="text-[9.5px] leading-snug truncate" style={{ color: 'var(--text-muted)' }}>
                        {preset.tagline}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <textarea
              value={soulDraft}
              onChange={(e) => {
                setSoulDraft(e.target.value);
                setSelectedPersonaPresetId(null);
              }}
              spellCheck={spellCheckEnabled}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                  e.preventDefault();
                  void handleSaveSoul();
                }
              }}
              className="flex-1 min-h-[340px] w-full p-3 border control-radius outline-none font-mono-tech text-[12px] leading-relaxed resize-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: soulDirty ? 'var(--accent-primary)' : 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
              placeholder="Define voice, temperament, and core principles..."
            />
          </div>
        ) : activeTab === 'memory' ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="font-mono-tech text-[11px] font-semibold tracking-[0.12em]" style={{ color: 'var(--status-success)' }}>
                  MEMORY // ESSENTIAL &amp; SEARCHABLE
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Essential items always inject into every prompt · Searchable items stay in FTS5 archive.
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowRawMemMd((v) => !v)}
                className="px-2 py-1 border font-mono-tech text-[9px] tracking-wider cursor-pointer hover:brightness-125"
                style={{
                  borderColor: showRawMemMd ? 'var(--accent-primary)' : 'var(--border-subtle)',
                  color: showRawMemMd ? 'var(--accent-primary)' : 'var(--text-secondary)',
                }}
              >
                {showRawMemMd ? 'ITEMS' : 'MEMORY.MD'}
              </button>
            </div>

            {showRawMemMd ? (
              <div className="space-y-2">
                <div className="flex justify-between items-center">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    data/workspaces/{agent.slug}/MEMORY.md
                  </span>
                  <button
                    type="button"
                    disabled={!memoryMdDirty || savingDoc === 'memoryMd'}
                    onClick={() => void handleSaveMemoryMd()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                    style={{
                      borderColor: memoryMdDirty ? 'var(--accent-primary)' : 'var(--border-subtle)',
                      backgroundColor: memoryMdDirty ? 'var(--accent-bg-strong)' : 'var(--bg-elevated)',
                      color: 'var(--accent-primary)',
                    }}
                  >
                    <Save className="w-3 h-3" />
                    {savingDoc === 'memoryMd' ? 'SAVING' : 'SAVE'}
                  </button>
                </div>
                <textarea
                  value={memoryMdDraft}
                  onChange={(e) => setMemoryMdDraft(e.target.value)}
                  spellCheck={spellCheckEnabled}
                  className="w-full min-h-[380px] p-3 border control-radius outline-none font-mono-tech text-[12px] leading-relaxed resize-y"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: memoryMdDirty ? 'var(--accent-primary)' : 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            ) : (
              <>
                {/* Essential Budget Meter (X / 8 KB) */}
                {(() => {
                  const used = effectiveBudget.essentialBytesUsed;
                  const limit = Math.max(1, effectiveBudget.essentialBudgetBytes || 8192);
                  const pct = Math.min(100, Math.round((used / limit) * 100));
                  const nearFull = pct >= 85;
                  const barColor = pct >= 100 ? 'var(--status-danger)' : nearFull ? 'var(--status-warning)' : 'var(--status-success)';
                  return (
                    <div
                      data-testid="memory-budget-meter"
                      className="p-2.5 border control-radius space-y-1.5"
                      style={{ backgroundColor: 'var(--bg-panel)', borderColor: nearFull ? barColor : 'var(--border-subtle)' }}
                    >
                      <div className="flex items-center justify-between gap-2 font-mono-tech text-[10px]">
                        <span className="font-semibold" style={{ color: barColor }}>
                          ESSENTIAL PROMPT BUDGET
                        </span>
                        <span className="tabular-nums" style={{ color: nearFull ? barColor : 'var(--text-secondary)' }}>
                          {formatFileSize(used)} / {formatFileSize(limit)} ({pct}%)
                        </span>
                      </div>
                      <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-input)' }}>
                        <div
                          className="h-full transition-all duration-300"
                          style={{ width: `${Math.max(2, pct)}%`, backgroundColor: barColor }}
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2 font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                        <span>{effectiveBudget.essentialCount} essential always-in-prompt</span>
                        <span>{effectiveBudget.searchableCount} searchable (FTS5)</span>
                      </div>
                    </div>
                  );
                })()}

                {/* Auto-Capture Status Bar */}
                <div
                  data-testid="memory-auto-capture-status"
                  className="p-2.5 border control-radius space-y-1"
                  style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex items-center justify-between gap-2 font-mono-tech text-[9.5px]">
                    <span
                      className="inline-flex items-center gap-1.5 font-semibold"
                      style={{ color: effectiveAutoStatus.enabled ? 'var(--status-success)' : 'var(--text-muted)' }}
                    >
                      <span
                        className="w-1.5 h-1.5 rounded-full"
                        style={{ backgroundColor: effectiveAutoStatus.enabled ? 'var(--status-success)' : 'var(--text-muted)' }}
                      />
                      MEMORY AUTO-CAPTURE {effectiveAutoStatus.enabled ? 'LIVE' : 'OFF'}
                    </span>
                    <span style={{ color: 'var(--text-muted)' }}>
                      {effectiveAutoStatus.lastRunAt ? `last run ${new Date(effectiveAutoStatus.lastRunAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'no runs yet'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono-tech text-[10px]" style={{ color: 'var(--text-secondary)' }}>
                    <span>runs: {effectiveAutoStatus.runCount}</span>
                    <span>·</span>
                    <span style={{ color: 'var(--accent-primary)' }}>captured: {effectiveAutoStatus.capturedCount}</span>
                    <span>·</span>
                    <span>status: {effectiveAutoStatus.lastStatus}</span>
                  </div>
                  {effectiveAutoStatus.lastSkipReason && (
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      note: {effectiveAutoStatus.lastSkipReason}
                    </div>
                  )}
                </div>

                {/* Filter Pills */}
                <div className="flex flex-wrap items-center gap-1" data-testid="memory-tier-filter-pills">
                  {(
                    [
                      { id: 'all', label: `ALL (${allMemoryItems.length})` },
                      { id: 'essential', label: `Essential (${essentialMemoryItems.length})` },
                      { id: 'searchable', label: `Searchable (${searchableMemoryItems.length})` },
                      { id: 'auto', label: `Auto-Captured (${allMemoryItems.filter((m) => m.source === 'auto').length})` },
                    ] as const
                  ).map((pill) => {
                    const active = memTierFilter === pill.id;
                    return (
                      <button
                        key={pill.id}
                        type="button"
                        onClick={() => setMemTierFilter(pill.id)}
                        className="px-2 py-0.5 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer"
                        style={{
                          backgroundColor: active ? 'var(--accent-bg)' : 'var(--bg-input)',
                          borderColor: active ? 'var(--accent-primary)' : 'var(--border-subtle)',
                          color: active ? 'var(--accent-primary)' : 'var(--text-muted)',
                        }}
                      >
                        {pill.label}
                      </button>
                    );
                  })}
                </div>

                {/* Search FTS5 */}
                <div
                  className="flex items-center gap-2 px-2.5 py-1.5 border control-radius"
                  style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
                >
                  <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                  <input
                    value={memQuery}
                    onChange={(e) => void handleSearchMemory(e.target.value)}
                    placeholder="Search memory archive (FTS5)..."
                    className="flex-1 bg-transparent outline-none text-xs"
                    style={{ color: 'var(--text-primary)' }}
                  />
                </div>

                {/* Add Memory Form */}
                <div
                  className="p-2.5 border control-radius space-y-2"
                  style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
                >
                  <textarea
                    value={newMemContent}
                    onChange={(e) => setNewMemContent(e.target.value)}
                    spellCheck={spellCheckEnabled}
                    rows={2}
                    placeholder="Record durable fact, preference, or project decision..."
                    className="w-full bg-transparent outline-none text-xs leading-relaxed resize-none"
                    style={{ color: 'var(--text-primary)' }}
                  />
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5">
                      <input
                        value={newMemCategory}
                        onChange={(e) => setNewMemCategory(e.target.value)}
                        className="w-20 px-1.5 py-0.5 border font-mono-tech text-[10px] outline-none"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                        placeholder="category"
                      />
                      <select
                        value={newMemTier}
                        onChange={(e) => setNewMemTier(e.target.value as MemoryTier)}
                        className="px-1.5 py-0.5 border font-mono-tech text-[10px] outline-none"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <option value="essential">essential</option>
                        <option value="searchable">searchable</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => setNewMemPinned((p) => !p)}
                        className="p-1 border cursor-pointer"
                        style={{
                          borderColor: newMemPinned ? 'var(--accent-primary)' : 'var(--border-subtle)',
                          color: newMemPinned ? 'var(--accent-primary)' : 'var(--text-muted)',
                        }}
                        title="Pin to every prompt"
                      >
                        <Pin className="w-3 h-3" />
                      </button>
                    </div>
                    <button
                      type="button"
                      disabled={!newMemContent.trim()}
                      onClick={() => void handleAddMemoryItem()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                      style={{
                        backgroundColor: 'var(--status-success-bg)',
                        borderColor: 'var(--status-success-muted)',
                        color: 'var(--status-success)',
                      }}
                    >
                      <Plus className="w-3 h-3" />
                      ADD
                    </button>
                  </div>
                </div>

                {/* Memory Item Cards */}
                <div className="space-y-2">
                  {visibleMemoryItems.length === 0 ? (
                    <div className="text-xs py-4 text-center font-mono-tech" style={{ color: 'var(--text-muted)' }}>
                      {memQuery
                        ? 'No matching memory items.'
                        : memTierFilter === 'auto'
                          ? 'No auto-captured memories yet.'
                          : 'No memory items recorded yet.'}
                    </div>
                  ) : (
                    visibleMemoryItems.map((item) => {
                      const normalizedTier = normalizeMemoryTier(item.tier);
                      const isEssential = normalizedTier === 'essential';
                      return (
                        <div
                          key={item.id}
                          className="p-2.5 border control-radius space-y-1.5"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: isEssential ? 'var(--border-default)' : 'var(--border-subtle)',
                          }}
                        >
                          <div className="flex items-center justify-between gap-2 font-mono-tech text-[9px] uppercase tracking-wider">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                data-testid={`memory-tier-badge-${item.id}`}
                                className="px-1.5 py-0.5 border"
                                style={{
                                  borderColor: isEssential ? 'var(--status-success-muted)' : 'rgba(143,152,166,0.3)',
                                  backgroundColor: isEssential ? 'var(--status-success-bg)' : 'transparent',
                                  color: isEssential ? 'var(--status-success)' : 'var(--text-muted)',
                                }}
                              >
                                {isEssential ? 'Essential' : 'Searchable'}
                              </span>
                              {item.source === 'auto' && (
                                <>
                                  <span
                                    data-testid={`memory-auto-badge-${item.id}`}
                                    className="px-1.5 py-0.5 border"
                                    style={{
                                      borderColor: 'var(--status-warning-border, #f59e0b)',
                                      backgroundColor: 'var(--status-warning-bg, rgba(245, 158, 11, 0.14))',
                                      color: 'var(--status-warning-text, #fbbf24)',
                                    }}
                                  >
                                    AUTO
                                  </span>
                                  <button
                                    type="button"
                                    data-testid={`memory-undo-btn-${item.id}`}
                                    disabled={memoryActionBusyId === item.id}
                                    onClick={() => void handleUndoAutoMemory(item)}
                                    className="px-1.5 py-0.5 border font-mono-tech text-[8.5px] font-semibold cursor-pointer disabled:opacity-40"
                                    style={{
                                      borderColor: 'var(--status-danger)',
                                      color: 'var(--status-danger-text)',
                                    }}
                                    title="Undo / Prune auto-captured memory"
                                  >
                                    Undo / Prune
                                  </button>
                                </>
                              )}
                              <span style={{ color: 'var(--accent-primary)' }}>{item.category}</span>
                            </div>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                data-testid={`memory-tier-toggle-btn-${item.id}`}
                                disabled={memoryActionBusyId === item.id}
                                onClick={() => void handleSetMemoryTier(item, isEssential ? 'searchable' : 'essential')}
                                className="px-1.5 py-0.5 border font-mono-tech text-[8.5px] font-semibold cursor-pointer disabled:opacity-40"
                                style={{
                                  borderColor: isEssential ? 'var(--border-default)' : 'var(--status-success-muted)',
                                  backgroundColor: isEssential ? 'var(--bg-input)' : 'var(--status-success-bg)',
                                  color: isEssential ? 'var(--text-secondary)' : 'var(--status-success)',
                                }}
                                title={
                                  isEssential
                                    ? 'Demote to Searchable (FTS5 archive)'
                                    : 'Promote to Essential (always in prompt)'
                                }
                              >
                                {isEssential ? 'Demote to Searchable' : 'Promote to Essential'}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleTogglePin(item)}
                                className="p-0.5 cursor-pointer hover:brightness-125"
                                style={{ color: item.pinned ? 'var(--accent-primary)' : 'var(--text-muted)' }}
                                title={item.pinned ? 'Unpin' : 'Pin'}
                              >
                                <Pin className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteMemoryItem(item)}
                                className="p-0.5 cursor-pointer hover:brightness-125"
                                style={{ color: 'var(--text-muted)' }}
                                title="Delete"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                          <p className="text-xs leading-relaxed" style={{ color: 'var(--text-primary)' }}>
                            {item.content}
                          </p>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </div>
        ) : activeTab === 'orders' ? (
          <div className="flex flex-col gap-4 min-w-0">
            {pendingSkillRevisions.length > 0 && (
              <div
                data-testid="rules-skill-revisions-section"
                className="flex flex-col gap-2 p-2.5 border control-radius min-w-0"
                style={{ backgroundColor: 'var(--status-warning-bg)', borderColor: 'var(--status-warning-border)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono-tech text-[10px] font-semibold tracking-[0.14em]" style={{ color: 'var(--status-warning-text)' }}>
                    PENDING SKILL AUTO-REVISIONS ({pendingSkillRevisions.length})
                  </span>
                  <span className="font-mono-tech text-[9px] uppercase" style={{ color: 'var(--text-muted)' }}>
                    Review diff
                  </span>
                </div>
                {pendingSkillRevisions.map((rev) => {
                  const busy = revisionActionBusyId === rev.id;
                  return (
                    <div
                      key={rev.id}
                      data-testid={`skill-revision-card-${rev.id}`}
                      className="p-2.5 border control-radius space-y-2 min-w-0"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="font-semibold text-[11.5px] truncate" style={{ color: 'var(--text-primary)' }}>
                          {rev.skillName || rev.skillFilename}
                        </span>
                        <span
                          className="px-1.5 py-0.5 border font-mono-tech text-[8.5px] uppercase"
                          style={{
                            borderColor: rev.triggerType === 'tool_failure' ? 'var(--status-danger)' : 'var(--accent-primary)',
                            color: rev.triggerType === 'tool_failure' ? 'var(--status-danger-text)' : 'var(--accent-primary)',
                          }}
                        >
                          {rev.triggerType.replace('_', ' ')}
                        </span>
                      </div>
                      <div className="font-mono-tech text-[10px]" style={{ color: 'var(--text-secondary)' }}>
                        Step #{rev.stepIndex + 1} · {rev.reason}
                      </div>
                      <div className="grid grid-cols-1 gap-1.5 font-mono-tech text-[10.5px]">
                        <div
                          className="p-2 border control-radius"
                          style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'rgba(244,63,94,0.35)', color: 'var(--text-secondary)' }}
                        >
                          <div className="text-[9px] font-semibold mb-0.5" style={{ color: 'var(--status-danger-text)' }}>- ORIGINAL</div>
                          <div className="break-words">{rev.originalStepText}</div>
                        </div>
                        <div
                          className="p-2 border control-radius"
                          style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success-muted)', color: 'var(--text-primary)' }}
                        >
                          <div className="text-[9px] font-semibold mb-0.5" style={{ color: 'var(--status-success)' }}>+ PROPOSED</div>
                          <div className="break-words">{rev.proposedStepText}</div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 justify-end">
                        <button
                          type="button"
                          data-testid={`approve-skill-revision-${rev.id}`}
                          disabled={busy}
                          onClick={() => void handleApproveSkillRevision(rev)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40"
                          style={{
                            backgroundColor: 'var(--status-success-bg)',
                            borderColor: 'var(--status-success-muted)',
                            color: 'var(--status-success)',
                          }}
                        >
                          <Check className="w-3 h-3" />
                          Approve Step Patch
                        </button>
                        <button
                          type="button"
                          data-testid={`dismiss-skill-revision-${rev.id}`}
                          disabled={busy}
                          onClick={() => void handleDismissSkillRevision(rev)}
                          className="px-2.5 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer disabled:opacity-40"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="flex flex-col gap-2 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono-tech text-[11px] font-semibold tracking-[0.12em]" style={{ color: 'var(--accent-primary)' }}>
                  AGENTS.MD // INSTRUCTIONS
                </span>
                <button
                  type="button"
                  disabled={!agentsDirty || savingDoc === 'orders'}
                  onClick={() => void handleSaveOrders()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                  style={{
                    borderColor: agentsDirty ? 'var(--accent-primary)' : 'var(--border-subtle)',
                    backgroundColor: agentsDirty ? 'var(--accent-bg-strong)' : 'var(--bg-elevated)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  <Save className="w-3 h-3" />
                  SAVE
                </button>
              </div>
              <textarea
                value={agentsDraft}
                onChange={(e) => setAgentsDraft(e.target.value)}
                spellCheck={spellCheckEnabled}
                rows={10}
                className="w-full p-2.5 border control-radius outline-none font-mono-tech text-[11.5px] leading-relaxed resize-y"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: agentsDirty ? 'var(--accent-primary)' : 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            {/* Taught Skills — Inspect, Edit & Replay (#103, #105) */}
            <div
              data-testid="rules-taught-skills-section"
              className="flex flex-col gap-2 pt-2 border-t min-w-0"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-mono-tech text-[10px] font-semibold tracking-[0.14em]" style={{ color: 'var(--accent-primary)' }}>
                  TAUGHT SKILLS ({mergedTaughtSkills.length})
                </span>
                {onOpenTeachModal && (
                  <button
                    type="button"
                    data-testid="rules-open-teach-modal-btn"
                    onClick={onOpenTeachModal}
                    className="inline-flex items-center gap-1 px-2 py-0.5 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer hover:brightness-115"
                    style={{
                      borderColor: 'var(--border-default)',
                      backgroundColor: 'var(--accent-bg)',
                      color: 'var(--accent-primary)',
                    }}
                  >
                    <Video className="w-3 h-3" />
                    Teach / Record
                  </button>
                )}
              </div>

              {taughtError && (
                <div
                  className="px-2.5 py-1.5 border control-radius text-[11px]"
                  style={{
                    backgroundColor: 'var(--status-danger-bg)',
                    borderColor: 'var(--status-danger)',
                    color: 'var(--status-danger-text)',
                  }}
                >
                  {taughtError}
                </div>
              )}

              {mergedTaughtSkills.length === 0 ? (
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  No replayable taught skills recorded yet. Use <strong>Teach a Task</strong> in the composer or click <strong>Teach / Record</strong> to capture a workflow.
                </div>
              ) : (
                <div className="flex flex-col gap-2 min-w-0">
                  {mergedTaughtSkills.map((wf) => {
                    const isExpanded = expandedTaughtId === wf.id;
                    const isEditing = editingTaughtId === wf.id;
                    const isReplaying = replayingTaughtId === wf.id;
                    const isSaving = savingTaughtId === wf.id;
                    const replayRes = taughtReplayResults[wf.id];
                    return (
                      <div
                        key={wf.id}
                        data-testid={`taught-skill-card-${wf.filename || wf.id}`}
                        className="p-2.5 border control-radius flex flex-col gap-2 min-w-0"
                        style={{
                          borderColor: isExpanded ? 'var(--accent-primary)' : 'var(--border-subtle)',
                          backgroundColor: 'var(--bg-elevated)',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => setExpandedTaughtId(isExpanded ? null : wf.id)}
                          className="w-full text-left flex items-start gap-1.5 cursor-pointer min-w-0"
                        >
                          {isExpanded ? (
                            <ChevronDown className="w-3.5 h-3.5 mt-0.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 mt-0.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                          )}
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center flex-wrap gap-1.5 min-w-0">
                              <span className="text-[11.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                                {wf.name}
                              </span>
                              <TaughtSkillTargetBadge targetKind={wf.targetKind} />
                              <span
                                className="px-1.5 py-0.5 border rounded font-mono-tech text-[8.5px]"
                                style={{
                                  borderColor: 'var(--border-subtle)',
                                  color: 'var(--text-muted)',
                                }}
                              >
                                {wf.steps.length} step{wf.steps.length === 1 ? '' : 's'}
                              </span>
                            </div>
                            <div className="flex items-center flex-wrap gap-1.5">
                              <TaughtSkillLastRunBadge lastRun={wf.lastRun} replaying={isReplaying} />
                            </div>
                            {wf.lastRun?.summary && (
                              <div className="text-[10.5px] break-words" style={{ color: 'var(--text-secondary)' }}>
                                {wf.lastRun.summary}
                              </div>
                            )}
                          </div>
                        </button>

                        <div className="flex items-center flex-wrap gap-1.5">
                          <button
                            type="button"
                            data-testid={`replay-taught-skill-${wf.filename || wf.id}`}
                            disabled={isReplaying || isSaving}
                            onClick={() => void handleReplayTaughtSkill(wf)}
                            className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-45"
                            style={{
                              borderColor: 'var(--status-success)',
                              backgroundColor: 'var(--status-success-bg)',
                              color: 'var(--status-success)',
                            }}
                          >
                            {isReplaying ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Play className="w-3 h-3 fill-current" />
                            )}
                            {isReplaying ? 'Replaying…' : 'Replay'}
                          </button>
                          <button
                            type="button"
                            data-testid={`edit-taught-skill-${wf.filename || wf.id}`}
                            disabled={isReplaying || isSaving}
                            onClick={() => handleStartEditTaughtSkill(wf)}
                            className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer disabled:opacity-45"
                            style={{
                              borderColor: 'var(--border-subtle)',
                              backgroundColor: 'var(--bg-input)',
                              color: 'var(--accent-primary)',
                            }}
                          >
                            <Pencil className="w-3 h-3" />
                            Edit Steps
                          </button>
                          {onReRecordTaughtSkill && (
                            <button
                              type="button"
                              data-testid={`rerecord-taught-skill-${wf.filename || wf.id}`}
                              disabled={isReplaying || isSaving}
                              onClick={() => onReRecordTaughtSkill(wf)}
                              className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer disabled:opacity-45"
                              style={{
                                borderColor: 'var(--border-subtle)',
                                backgroundColor: 'var(--bg-input)',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              <RotateCcw className="w-3 h-3" />
                              Re-record
                            </button>
                          )}
                        </div>

                        {isExpanded && (
                          <div className="pt-2 border-t space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
                            {isEditing ? (
                              <div className="space-y-2">
                                <input
                                  value={editTaughtName}
                                  onChange={(e) => setEditTaughtName(e.target.value)}
                                  placeholder="Skill name"
                                  className="w-full px-2 py-1 border text-[11px] outline-none"
                                  style={{
                                    backgroundColor: 'var(--bg-input)',
                                    borderColor: 'var(--border-subtle)',
                                    color: 'var(--text-primary)',
                                  }}
                                />
                                <input
                                  value={editTaughtDesc}
                                  onChange={(e) => setEditTaughtDesc(e.target.value)}
                                  placeholder="Description"
                                  className="w-full px-2 py-1 border text-[11px] outline-none"
                                  style={{
                                    backgroundColor: 'var(--bg-input)',
                                    borderColor: 'var(--border-subtle)',
                                    color: 'var(--text-primary)',
                                  }}
                                />
                                <TaughtSkillStepEditor
                                  steps={editTaughtSteps}
                                  targetKind={wf.targetKind}
                                  onChange={setEditTaughtSteps}
                                  compact
                                />
                                <div className="flex items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setEditingTaughtId(null)}
                                    className="px-2 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer"
                                    style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    data-testid={`save-taught-skill-${wf.filename || wf.id}`}
                                    disabled={isSaving}
                                    onClick={() => void handleSaveTaughtSkill(wf)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-45"
                                    style={{
                                      borderColor: 'var(--accent-primary)',
                                      backgroundColor: 'var(--accent-bg-strong)',
                                      color: 'var(--accent-primary)',
                                    }}
                                  >
                                    <Save className="w-3 h-3" />
                                    {isSaving ? 'Saving…' : 'Save Steps'}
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
                                  backgroundColor: 'var(--bg-input)',
                                  borderColor: 'var(--border-subtle)',
                                }}
                              >
                                <div className="font-mono-tech text-[9.5px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                                  REPLAY STEPS ({replayRes.lastRun.stepsExecuted}/{replayRes.stepResults.length})
                                </div>
                                {replayRes.stepResults.map((sr) => (
                                  <div
                                    key={`${sr.stepId}-${sr.order}`}
                                    className="flex items-center justify-between gap-2 font-mono-tech text-[9.5px]"
                                  >
                                    <span className="truncate" style={{ color: 'var(--text-primary)' }}>
                                      #{sr.order + 1} {sr.action}
                                      {sr.detail ? ` · ${sr.detail}` : ''}
                                      {sr.error ? ` — ${sr.error}` : ''}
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

            <div className="flex flex-col gap-2 pt-2 border-t min-w-0" style={{ borderColor: 'var(--border-subtle)' }}>
              <span className="font-mono-tech text-[10px] font-semibold tracking-[0.14em]" style={{ color: 'var(--accent-primary)' }}>
                SKILLS ({brain?.skills.length ?? 0})
              </span>
              {skillActionError && (
                <div
                  className="px-2.5 py-1.5 border control-radius text-[11px]"
                  style={{
                    backgroundColor: 'var(--status-danger-bg)',
                    borderColor: 'var(--status-danger)',
                    color: 'var(--status-danger-text)',
                  }}
                >
                  {skillActionError}
                </div>
              )}
              {brain?.skills.length ? (
                <div className="flex flex-col gap-2 min-w-0">
                  {brain.skills.map((s) => {
                    const badge = getSkillBadgeInfo(s);
                    const isSelected = selectedSkill === s.filename;
                    const busy = skillActionBusy === s.filename;
                    return (
                      <div
                        key={s.filename}
                        data-testid={`skill-card-${s.filename}`}
                        className="p-2.5 border control-radius flex flex-col gap-2 min-w-0"
                        style={{
                          borderColor: isSelected ? 'var(--accent-primary)' : 'var(--border-subtle)',
                          backgroundColor: 'var(--bg-elevated)',
                        }}
                      >
                        <div className="flex items-start justify-between gap-2 min-w-0">
                          <button
                            type="button"
                            onClick={() => setSelectedSkill(s.filename)}
                            className="min-w-0 flex-1 text-left cursor-pointer"
                          >
                            <div className="flex items-center flex-wrap gap-1.5 min-w-0">
                              <span
                                className="text-[11.5px] font-semibold truncate"
                                style={{ color: isSelected ? 'var(--accent-primary)' : 'var(--text-primary)' }}
                              >
                                {s.name || s.filename}
                              </span>
                              <span
                                data-testid={`skill-badge-${s.filename}`}
                                className="px-1.5 py-0.5 border font-mono-tech text-[8.5px] font-semibold tracking-wider shrink-0"
                                style={{
                                  borderColor: badge.borderColor,
                                  backgroundColor: badge.backgroundColor,
                                  color: badge.color,
                                }}
                              >
                                {badge.label}
                              </span>
                            </div>
                            <div className="font-mono-tech text-[9.5px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                              {s.filename}
                              {s.triggerSummary ? ` · ${s.triggerSummary}` : ''}
                            </div>
                            {s.description && (
                              <div className="text-[11px] mt-1 break-words" style={{ color: 'var(--text-secondary)' }}>
                                {s.description}
                              </div>
                            )}
                          </button>
                        </div>

                        <div className="flex items-center flex-wrap gap-1.5">
                          {s.status === 'proposed' && (
                            <button
                              type="button"
                              data-testid={`confirm-skill-${s.filename}`}
                              disabled={busy}
                              onClick={() => void handleConfirmSkill(s)}
                              className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40"
                              style={{
                                borderColor: 'var(--status-success-muted)',
                                backgroundColor: 'var(--status-success-bg)',
                                color: 'var(--status-success)',
                              }}
                            >
                              <Check className="w-3 h-3" />
                              Approve &amp; Keep
                            </button>
                          )}
                          <button
                            type="button"
                            data-testid={`edit-skill-${s.filename}`}
                            disabled={busy}
                            onClick={() => handleStartEditSkill(s)}
                            className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer disabled:opacity-40"
                            style={{
                              borderColor: 'var(--border-subtle)',
                              backgroundColor: 'var(--bg-input)',
                              color: 'var(--accent-primary)',
                            }}
                          >
                            <Pencil className="w-3 h-3" />
                            Edit
                          </button>
                          <button
                            type="button"
                            data-testid={`delete-skill-${s.filename}`}
                            disabled={busy}
                            onClick={() => void handleDeleteSkill(s)}
                            className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer disabled:opacity-40"
                            style={{
                              borderColor: 'var(--border-subtle)',
                              backgroundColor: 'var(--bg-input)',
                              color: 'var(--status-danger-text, var(--status-danger))',
                            }}
                          >
                            <Trash2 className="w-3 h-3" />
                            Delete
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {activeSkill && (
                    <div
                      className="border control-radius flex flex-col gap-2 p-2.5 min-w-0"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="font-mono-tech text-[10px] font-semibold truncate" style={{ color: 'var(--accent-primary)' }}>
                          {activeSkill.filename}
                        </span>
                        {editingSkillFilename === activeSkill.filename ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              data-testid="cancel-skill-edit-btn"
                              disabled={skillActionBusy === activeSkill.filename}
                              onClick={() => {
                                setEditingSkillFilename(null);
                                setSkillDraftContent('');
                              }}
                              className="px-2 py-0.5 border control-radius font-mono-tech text-[9.5px] cursor-pointer disabled:opacity-40"
                              style={{
                                borderColor: 'var(--border-subtle)',
                                backgroundColor: 'var(--bg-elevated)',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              data-testid="save-skill-btn"
                              disabled={skillActionBusy === activeSkill.filename}
                              onClick={() => void handleSaveSkill()}
                              className="inline-flex items-center gap-1 px-2.5 py-0.5 border control-radius font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40"
                              style={{
                                borderColor: 'var(--accent-primary)',
                                backgroundColor: 'var(--accent-bg-strong)',
                                color: 'var(--accent-primary)',
                              }}
                            >
                              <Save className="w-3 h-3" />
                              {skillActionBusy === activeSkill.filename ? 'Saving…' : 'Save'}
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            data-testid="edit-active-skill-btn"
                            disabled={skillActionBusy === activeSkill.filename}
                            onClick={() => handleStartEditSkill(activeSkill)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 border control-radius font-mono-tech text-[9.5px] cursor-pointer disabled:opacity-40"
                            style={{
                              borderColor: 'var(--border-subtle)',
                              backgroundColor: 'var(--bg-elevated)',
                              color: 'var(--accent-primary)',
                            }}
                          >
                            <Pencil className="w-3 h-3" />
                            Edit
                          </button>
                        )}
                      </div>

                      {editingSkillFilename === activeSkill.filename ? (
                        <textarea
                          data-testid="skill-editor-textarea"
                          value={skillDraftContent}
                          onChange={(e) => setSkillDraftContent(e.target.value)}
                          spellCheck={spellCheckEnabled}
                          rows={12}
                          className="w-full p-2.5 border control-radius outline-none font-mono-tech text-[11px] leading-relaxed resize-y"
                          style={{
                            backgroundColor: 'var(--bg-base)',
                            borderColor: 'var(--accent-primary)',
                            color: 'var(--text-primary)',
                          }}
                        />
                      ) : (
                        <pre
                          className="text-[11px] font-mono-tech whitespace-pre-wrap break-words m-0"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {activeSkill.content}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  No SKILL.md files found.
                </div>
              )}
            </div>

            <div className="flex flex-col gap-1.5 pt-2 border-t min-w-0" style={{ borderColor: 'var(--border-subtle)' }}>
              <span className="font-mono-tech text-[10px] font-semibold tracking-[0.14em]" style={{ color: 'var(--accent-primary)' }}>
                WORKSPACE FILES ({brain?.files.length ?? 0})
              </span>
              <div className="font-mono-tech text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
                {brain?.workspacePath}
              </div>
              {brain?.files.length ? (
                <ul className="space-y-1 text-xs font-mono-tech" style={{ color: 'var(--text-secondary)' }}>
                  {brain.files.map((f) => (
                    <li key={f.path} className="flex justify-between gap-2 min-w-0">
                      <span className="truncate">{f.path}</span>
                      <span className="shrink-0" style={{ color: 'var(--text-muted)' }}>{formatFileSize(f.size)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Sandbox <code className="font-mono-tech">files/</code> folder is empty.
                </div>
              )}
            </div>
          </div>
        ) : activeTab === 'desktop' ? (
          <div className="h-full min-h-[420px] flex flex-col">
            <LiveDesktopPanel
              agent={agent}
              desktopState={desktopState}
              onDesktopStateUpdated={(st) => onDesktopStateUpdated?.(st)}
              onOpenEnvironmentsSettings={onOpenEnvironmentsSettings}
              onTakeOverAutoWiden={() => {
                if (drawerWidthMode === 'normal' && splitPct < 55) {
                  applySplitPreset('stage');
                }
              }}
              expanded={drawerWidthMode === 'fullscreen'}
              onExpandToggle={() => setDrawerWidthMode((m) => (m === 'fullscreen' ? 'normal' : 'fullscreen'))}
            />
          </div>
        ) : activeTab === 'browser' ? (
          <div className="h-full min-h-[420px] flex flex-col">
            <BrowserPanel
              agent={agent}
              profile={browserProfile}
              allProfiles={browserProfiles}
              onProfileUpdated={onBrowserProfileUpdated}
              onBrowserProfilesChanged={onBrowserProfilesChanged}
              expanded={drawerWidthMode === 'fullscreen'}
              onExpandToggle={() => setDrawerWidthMode((m) => (m === 'fullscreen' ? 'normal' : 'fullscreen'))}
            />
          </div>
        ) : activeTab === 'terminal' ? (
          <TerminalPanel
            agent={agent}
            terminalState={terminalState}
            onTerminalStateChange={onTerminalStateChange}
          />
        ) : activeTab === 'files' ? (
          <div className="flex flex-col flex-1 min-w-0">
            <FilesPanel agent={agent} fileChangeTick={fileChangeTick} />
          </div>
        ) : activeTab === 'activity' ? (
          <ActivityPanel items={envActivities} />
        ) : (() => {
          const scopedApprovals =
            opsScope === 'agent' ? pendingApprovals.filter((ap) => ap.agentId === agent.id) : pendingApprovals;
          const scopedJobs = opsScope === 'agent' ? jobs.filter((j) => j.agentId === agent.id) : jobs;
          const scopedAuditLogs = opsScope === 'agent' ? auditLogs.filter((l) => l.agentId === agent.id) : auditLogs;
          const fmtShortTime = (iso: string) => {
            try {
              return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
            } catch {
              return '';
            }
          };
          const fmtDuration = (job: JobRecord) => {
            const start = new Date(job.startedAt || job.createdAt).getTime();
            const end = job.status === 'running' ? Date.now() : new Date(job.finishedAt || job.startedAt || job.createdAt).getTime();
            const ms = Math.max(0, end - start);
            if (ms < 1000) return `${ms}ms`;
            if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
            return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
          };

          return (
            <div className="flex flex-col gap-4 min-w-0">
              {/* Scope Toggle */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                <span className="font-mono-tech text-[10px] tracking-wider truncate" style={{ color: 'var(--text-muted)' }}>
                  {opsScope === 'agent' ? `SCOPED TO ${agent.name.toUpperCase()}` : 'ALL AGENTS (FLEET)'}
                </span>
                <div className="flex items-center border control-radius overflow-hidden shrink-0" style={{ borderColor: 'var(--border-subtle)' }}>
                  {(['agent', 'all'] as const).map((sc) => {
                    const active = opsScope === sc;
                    return (
                      <button
                        key={sc}
                        type="button"
                        onClick={() => setOpsScope(sc)}
                        className="px-2 py-0.5 font-mono-tech text-[9.5px] font-semibold cursor-pointer"
                        style={{
                          backgroundColor: active ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                          color: active ? 'var(--accent-primary)' : 'var(--text-muted)',
                        }}
                      >
                        {sc === 'agent' ? 'THIS AGENT' : 'ALL AGENTS'}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <div className="font-mono-tech text-[11px] font-semibold tracking-[0.12em]" style={{ color: scopedApprovals.length > 0 ? 'var(--status-danger)' : 'var(--text-muted)' }}>
                  PENDING APPROVALS ({scopedApprovals.length})
                </div>
                {scopedApprovals.length === 0 ? (
                  <div className="px-2.5 py-2 border control-radius text-[11px]" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                    {opsScope === 'agent' ? `No pending approvals for ${agent.name}.` : 'No pending approvals.'}
                  </div>
                ) : (
                  scopedApprovals.map((ap) => (
                    <ApprovalCard
                      key={ap.id}
                      approval={ap}
                      agentName={agents.find((a) => a.id === ap.agentId)?.name}
                      compact
                      onResolve={onResolveApproval}
                    />
                  ))
                )}
              </div>

              <div className="space-y-2">
                <div className="font-mono-tech text-[11px] font-semibold tracking-[0.12em]" style={{ color: 'var(--accent-primary)' }}>
                  ACTIVE &amp; RECENT OPS ({scopedJobs.length})
                </div>
                {scopedJobs.length === 0 ? (
                  <div className="text-xs font-mono-tech" style={{ color: 'var(--text-muted)' }}>
                    {opsScope === 'agent' ? `No jobs recorded for ${agent.name} yet.` : 'No jobs recorded yet.'}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {scopedJobs.slice(0, 16).map((job) => {
                      const jobAgent = agents.find((a) => a.id === job.agentId);
                      return (
                        <div
                          key={job.id}
                          className="p-2 border control-radius flex items-center justify-between gap-2 font-mono-tech text-[10px]"
                          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {jobAgent && (
                                <span
                                  className="px-1 py-0.5 border text-[8.5px] font-semibold uppercase"
                                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}
                                >
                                  {jobAgent.name}
                                </span>
                              )}
                              <span className="truncate" style={{ color: 'var(--text-primary)' }}>
                                {job.modelUsed || job.providerId || job.id}
                              </span>
                            </div>
                            <div className="flex items-center gap-2 text-[9px]" style={{ color: 'var(--text-muted)' }}>
                              <span
                                style={{
                                  color:
                                    job.status === 'running'
                                      ? 'var(--status-success)'
                                      : job.status === 'failed'
                                        ? 'var(--status-danger)'
                                        : 'var(--text-muted)',
                                }}
                              >
                                {job.status.toUpperCase()}
                              </span>
                              <span>{fmtShortTime(job.createdAt)}</span>
                              <span>{fmtDuration(job)}</span>
                              {job.stepCount > 0 && <span>{job.stepCount} steps</span>}
                            </div>
                          </div>
                          {job.status === 'running' && (
                            <button
                              type="button"
                              onClick={() => onCancelJob(job.id)}
                              className="p-1 border cursor-pointer shrink-0"
                              style={{ borderColor: 'var(--status-danger)', color: 'var(--status-danger)' }}
                              title="Abort op"
                            >
                              <Square className="w-3 h-3 fill-current" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="font-mono-tech text-[11px] font-semibold tracking-[0.12em]" style={{ color: 'var(--accent-primary)' }}>
                  LIVE AUDIT LEDGER ({scopedAuditLogs.length})
                </div>
                <div className="space-y-1.5">
                  {scopedAuditLogs.length === 0 ? (
                    <div className="text-xs font-mono-tech" style={{ color: 'var(--text-muted)' }}>
                      No audit entries yet.
                    </div>
                  ) : (
                    scopedAuditLogs.slice(0, 30).map((log) => {
                      const logAgent = log.agentId ? agents.find((a) => a.id === log.agentId) : null;
                      return (
                        <div
                          key={log.id}
                          className="px-2 py-1.5 border text-[10px] font-mono-tech space-y-0.5"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor:
                              log.decision === 'error' || log.decision === 'blocked' || log.decision === 'denied'
                                ? 'rgba(239,68,68,0.45)'
                                : 'var(--accent-bg-strong)',
                          }}
                        >
                          <div className="flex justify-between gap-2">
                            <span className="truncate" style={{ color: 'var(--accent-primary)' }}>
                              {opsScope === 'all' && logAgent ? `[${logAgent.name}] ` : ''}
                              {log.actionType}
                              {log.toolName ? ` · ${log.toolName}` : ''}
                            </span>
                            <span
                              className="shrink-0"
                              style={{
                                color:
                                  log.decision === 'ok' || log.decision === 'allowed' || log.decision === 'approved'
                                    ? 'var(--status-success)'
                                    : log.decision === 'fallback' || log.decision === 'edited_approved' || log.decision === 'awaiting_approval'
                                      ? 'var(--accent-primary)'
                                      : 'var(--status-danger)',
                              }}
                            >
                              {log.decision.toUpperCase()}
                            </span>
                          </div>
                          <div className="flex justify-between gap-2 text-[9px]" style={{ color: 'var(--text-muted)' }}>
                            <span>{fmtShortTime(log.createdAt)}</span>
                            {log.durationMs ? <span>{log.durationMs}ms</span> : null}
                          </div>
                          {log.accountScope && (
                            <div style={{ color: 'var(--status-success-muted)' }}>scope: {log.accountScope}</div>
                          )}
                          {log.outputSummary && (
                            <div className="truncate" style={{ color: 'var(--text-muted)' }}>
                              {log.outputSummary}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          );
        })()}
      </div>
    </aside>
  );

  return (
    <>
      {drawerWidthMode === 'fullscreen' ? (
        <div className="fixed inset-0 z-50 flex">{drawerBody}</div>
      ) : docked ? (
        <div className="w-full h-full relative flex flex-col min-w-0 min-h-0">{drawerBody}</div>
      ) : (
        <div className="fixed inset-0 z-50 flex justify-end xl:static xl:inset-auto xl:z-auto xl:block xl:h-full xl:shrink-0">
          <button
            type="button"
            className="flex-1 bg-black/60 cursor-pointer xl:hidden"
            onClick={onClose}
            aria-label="Close intel drawer backdrop"
          />
          <div className="h-full w-[94vw] max-w-[440px] shadow-2xl xl:w-auto xl:max-w-none xl:shadow-none xl:flex xl:flex-row">
            <div
              role="separator"
              aria-orientation="vertical"
              title="Drag to resize panel"
              data-testid="drawer-splitter"
              onMouseDown={(e) => {
                e.preventDefault();
                setIsDraggingSplit(true);
              }}
              className="hidden xl:flex w-1.5 h-full shrink-0 cursor-col-resize items-center justify-center group"
              style={{ backgroundColor: 'transparent' }}
            >
              <span
                className="w-[2px] h-full transition-colors"
                style={{
                  backgroundColor: isDraggingSplit ? 'var(--accent-primary)' : 'var(--border-subtle)',
                }}
              />
            </div>
            {drawerBody}
          </div>
        </div>
      )}
    </>
  );
});
