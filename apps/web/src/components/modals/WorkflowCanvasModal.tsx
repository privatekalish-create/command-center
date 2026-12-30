import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AgentRecord,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNode,
  WorkflowNodeType,
  WorkflowRunRecord,
  WorkflowRunStatus,
} from '@command-center/shared';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  GitBranch,
  LayoutGrid,
  Play,
  Plus,
  Save,
  ShieldAlert,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

export interface WorkflowCanvasModalProps {
  open: boolean;
  onClose: () => void;
  agents: AgentRecord[];
  initialWorkflows?: WorkflowDefinition[];
  initialRuns?: WorkflowRunRecord[];
  onSaveWorkflow?: (workflow: WorkflowDefinition) => Promise<void> | void;
  onRunWorkflow?: (workflowId: string) => Promise<WorkflowRunRecord | void> | void;
  onApproveRun?: (runId: string, approve: boolean, note?: string) => Promise<void> | void;
  onDeleteWorkflow?: (workflowId: string) => Promise<void> | void;
}

interface StarterTemplate {
  id: string;
  name: string;
  description: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

const STARTER_TEMPLATES: StarterTemplate[] = [
  {
    id: 'triage-approve-publish',
    name: 'Triage -> Approve -> Publish',
    description: 'Classifies inbound request, requests human approval, then publishes output.',
    nodes: [
      { id: 'n-trigger', type: 'trigger', label: 'Inbound Request', x: 60, y: 160, config: { triggerType: 'manual' } },
      { id: 'n-triage', type: 'agent', label: 'Triage Agent', x: 270, y: 160, config: { agentId: '', model: '', promptTemplate: 'Classify and summarize the request.' } },
      { id: 'n-approve', type: 'approval', label: 'Owner Approval', x: 490, y: 160, config: { approvalNote: 'Confirm before publishing.' } },
      { id: 'n-output', type: 'output', label: 'Publish Output', x: 710, y: 160, config: { outputTarget: 'channel' } },
    ],
    edges: [
      { id: 'e1', source: 'n-trigger', target: 'n-triage', branch: 'default' },
      { id: 'e2', source: 'n-triage', target: 'n-approve', branch: 'default' },
      { id: 'e3', source: 'n-approve', target: 'n-output', branch: 'true' },
    ],
  },
  {
    id: 'condition-routing',
    name: 'Condition -> Specialist Branch',
    description: 'Routes high-priority items to an agent, otherwise logs directly.',
    nodes: [
      { id: 'n-trigger', type: 'trigger', label: 'Webhook Event', x: 60, y: 160, config: { triggerType: 'webhook' } },
      { id: 'n-cond', type: 'condition', label: 'Priority Check', x: 270, y: 160, config: { operator: 'contains', value: 'urgent' } },
      { id: 'n-agent', type: 'agent', label: 'Urgent Agent', x: 500, y: 90, config: { agentId: '', model: '', promptTemplate: 'Handle urgent escalation.' } },
      { id: 'n-out', type: 'output', label: 'Record Output', x: 500, y: 240, config: { outputTarget: 'table' } },
    ],
    edges: [
      { id: 'e1', source: 'n-trigger', target: 'n-cond', branch: 'default' },
      { id: 'e2', source: 'n-cond', target: 'n-agent', branch: 'true' },
      { id: 'e3', source: 'n-cond', target: 'n-out', branch: 'false' },
    ],
  },
];

const NODE_STYLES: Record<WorkflowNodeType, { bg: string; border: string; text: string; badge: string }> = {
  trigger: { bg: 'var(--accent-bg)', border: 'var(--accent-primary)', text: 'var(--accent-primary)', badge: 'TRIGGER' },
  agent: { bg: 'var(--status-success-bg)', border: 'var(--status-success-muted)', text: 'var(--status-success)', badge: 'AGENT' },
  condition: { bg: 'var(--status-warning-bg)', border: 'var(--status-warning-border)', text: 'var(--status-warning-text)', badge: 'CONDITION' },
  approval: { bg: 'var(--status-danger-bg)', border: 'var(--status-danger)', text: 'var(--status-danger-text)', badge: 'APPROVAL' },
  output: { bg: 'var(--bg-elevated)', border: 'var(--border-hover)', text: 'var(--text-primary)', badge: 'OUTPUT' },
};

const STATUS_COLORS: Record<WorkflowRunStatus, string> = {
  running: 'var(--accent-primary)',
  waiting_approval: 'var(--status-warning-text)',
  completed: 'var(--status-success)',
  failed: 'var(--status-danger)',
  cancelled: 'var(--text-muted)',
};

function nowIso(): string {
  return new Date().toISOString();
}

function makeEmptyWorkflow(name: string, nodes: WorkflowNode[] = [], edges: WorkflowEdge[] = []): WorkflowDefinition {
  const ts = nowIso();
  return {
    id: `wf-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    description: '',
    enabled: true,
    nodes,
    edges,
    lastRunAt: null,
    lastStatus: null,
    createdAt: ts,
    updatedAt: ts,
  };
}

export function WorkflowCanvasModal({
  open,
  onClose,
  agents,
  initialWorkflows,
  initialRuns,
  onSaveWorkflow,
  onRunWorkflow,
  onApproveRun,
  onDeleteWorkflow,
}: WorkflowCanvasModalProps) {
  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>(() =>
    initialWorkflows && initialWorkflows.length > 0
      ? initialWorkflows
      : [makeEmptyWorkflow('Triage -> Approve -> Publish', STARTER_TEMPLATES[0].nodes, STARTER_TEMPLATES[0].edges)],
  );
  const [runs, setRuns] = useState<WorkflowRunRecord[]>(initialRuns ?? []);
  const [activeId, setActiveId] = useState<string>(() => workflows[0]?.id ?? '');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [connectFromId, setConnectFromId] = useState<string | null>(null);
  const [connectBranch, setConnectBranch] = useState<'default' | 'true' | 'false'>('default');
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const activeWorkflow = useMemo(
    () => workflows.find((w) => w.id === activeId) ?? workflows[0] ?? null,
    [workflows, activeId],
  );
  const selectedNode = useMemo(
    () => activeWorkflow?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [activeWorkflow, selectedNodeId],
  );
  const pendingRuns = useMemo(
    () => runs.filter((r) => r.status === 'waiting_approval'),
    [runs],
  );
  const latestRun = useMemo(
    () => runs.find((r) => r.workflowId === activeWorkflow?.id) ?? null,
    [runs, activeWorkflow?.id],
  );

  useEffect(() => {
    if (!activeWorkflow) {
      if (workflows.length > 0) setActiveId(workflows[0].id);
    } else if (activeWorkflow.id !== activeId) {
      setActiveId(activeWorkflow.id);
    }
  }, [activeWorkflow, activeId, workflows]);

  const updateWorkflow = useCallback(
    (updater: (wf: WorkflowDefinition) => WorkflowDefinition) => {
      if (!activeWorkflow) return;
      setWorkflows((prev) =>
        prev.map((wf) => (wf.id === activeWorkflow.id ? { ...updater(wf), updatedAt: nowIso() } : wf)),
      );
    },
    [activeWorkflow],
  );

  const addNode = (type: WorkflowNodeType) => {
    if (!activeWorkflow) return;
    const id = `node-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const defaultConfig: Record<string, unknown> =
      type === 'agent'
        ? { agentId: agents[0]?.id ?? '', model: '', promptTemplate: '' }
        : type === 'condition'
          ? { operator: 'contains', value: '' }
          : type === 'approval'
            ? { approvalNote: 'Review before continuing' }
            : type === 'output'
              ? { outputTarget: 'channel' }
              : { triggerType: 'manual' };
    const node: WorkflowNode = {
      id,
      type,
      label: `New ${type.charAt(0).toUpperCase()}${type.slice(1)}`,
      x: 140 + activeWorkflow.nodes.length * 36,
      y: 120 + (activeWorkflow.nodes.length % 4) * 54,
      config: defaultConfig,
    };
    updateWorkflow((wf) => ({ ...wf, nodes: [...wf.nodes, node] }));
    setSelectedNodeId(id);
  };

  const applyTemplate = (tpl: StarterTemplate) => {
    const created = makeEmptyWorkflow(
      tpl.name,
      tpl.nodes.map((n) => ({ ...n, id: `${n.id}-${Date.now().toString(36)}`, config: { ...n.config } })),
      [],
    );
    const idMap = new Map<string, string>();
    tpl.nodes.forEach((orig, idx) => {
      idMap.set(orig.id, created.nodes[idx].id);
    });
    created.edges = tpl.edges.map((e) => ({
      ...e,
      id: `edge-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      source: idMap.get(e.source) ?? e.source,
      target: idMap.get(e.target) ?? e.target,
    }));
    created.description = tpl.description;
    setWorkflows((prev) => [...prev, created]);
    setActiveId(created.id);
    setSelectedNodeId(null);
    setNotice(`Loaded template: ${tpl.name}`);
  };

  const autoLayout = () => {
    updateWorkflow((wf) => {
      const levels = new Map<string, number>();
      const incoming = new Map<string, number>();
      wf.nodes.forEach((n) => incoming.set(n.id, 0));
      wf.edges.forEach((e) => incoming.set(e.target, (incoming.get(e.target) ?? 0) + 1));
      const queue = wf.nodes.filter((n) => (incoming.get(n.id) ?? 0) === 0).map((n) => n.id);
      queue.forEach((id) => levels.set(id, 0));
      wf.edges.forEach((e) => {
        const srcLevel = levels.get(e.source) ?? 0;
        const next = srcLevel + 1;
        if ((levels.get(e.target) ?? 0) < next) levels.set(e.target, next);
      });
      const rowsByLevel = new Map<number, number>();
      const nodes = wf.nodes.map((n) => {
        const level = levels.get(n.id) ?? 0;
        const row = rowsByLevel.get(level) ?? 0;
        rowsByLevel.set(level, row + 1);
        return { ...n, x: 60 + level * 230, y: 70 + row * 125 };
      });
      return { ...wf, nodes };
    });
  };

  const handleSave = async () => {
    if (!activeWorkflow) return;
    setBusy(true);
    try {
      await onSaveWorkflow?.(activeWorkflow);
      setNotice('Workflow saved.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunNow = async () => {
    if (!activeWorkflow) return;
    setBusy(true);
    try {
      const result = await onRunWorkflow?.(activeWorkflow.id);
      if (result && typeof result === 'object') {
        setRuns((prev) => [result, ...prev]);
        setNotice(`Run ${result.status}.`);
      } else {
        const synthetic: WorkflowRunRecord = {
          id: `run-${Date.now()}`,
          workflowId: activeWorkflow.id,
          status: 'running',
          triggerType: 'manual',
          nodeStates: {},
          pendingApprovalNodeId: activeWorkflow.nodes.find((n) => n.type === 'approval')?.id ?? null,
          startedAt: nowIso(),
          finishedAt: null,
          error: null,
        };
        setRuns((prev) => [synthetic, ...prev]);
        setNotice('Workflow run started.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteWorkflow = async () => {
    if (!activeWorkflow) return;
    await onDeleteWorkflow?.(activeWorkflow.id);
    setWorkflows((prev) => {
      const remaining = prev.filter((wf) => wf.id !== activeWorkflow.id);
      if (remaining.length === 0) {
        const fresh = makeEmptyWorkflow('New Workflow');
        setActiveId(fresh.id);
        return [fresh];
      }
      setActiveId(remaining[0].id);
      return remaining;
    });
    setSelectedNodeId(null);
  };

  const handleApproveRun = async (run: WorkflowRunRecord, approve: boolean) => {
    await onApproveRun?.(run.id, approve);
    setRuns((prev) =>
      prev.map((r) =>
        r.id === run.id
          ? {
              ...r,
              status: approve ? 'completed' : 'cancelled',
              pendingApprovalNodeId: null,
              finishedAt: nowIso(),
            }
          : r,
      ),
    );
    setNotice(approve ? 'Approval granted; run resumed.' : 'Run denied and cancelled.');
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5"
      style={{ backgroundColor: 'var(--backdrop-bg)', backdropFilter: 'blur(8px)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Workflow Canvas"
        className="w-full max-w-[1280px] h-[88vh] flex flex-col border panel-radius overflow-hidden"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', boxShadow: 'var(--shadow-modal)' }}
      >
        {/* Toolbar */}
        <div
          className="shrink-0 px-4 py-3 border-b flex flex-wrap items-center justify-between gap-2"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-8 h-8 rounded-lg flex items-center justify-center border shrink-0"
              style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}
            >
              <GitBranch className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                Workflow Canvas
              </h2>
              <p className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                {activeWorkflow?.name ?? 'Untitled Workflow'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={busy || !activeWorkflow}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            >
              <Save className="w-3.5 h-3.5" />
              SAVE
            </button>
            <button
              type="button"
              disabled={busy || !activeWorkflow}
              onClick={() => void handleRunNow()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: 'var(--accent-bg-strong)', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
            >
              <Play className="w-3.5 h-3.5" />
              RUN NOW
            </button>
            <button
              type="button"
              disabled={!activeWorkflow}
              onClick={() => updateWorkflow((wf) => ({ ...wf, enabled: !wf.enabled }))}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
              style={{
                backgroundColor: activeWorkflow?.enabled ? 'var(--status-success-bg)' : 'var(--bg-panel)',
                borderColor: activeWorkflow?.enabled ? 'var(--status-success-muted)' : 'var(--border-subtle)',
                color: activeWorkflow?.enabled ? 'var(--status-success)' : 'var(--text-muted)',
              }}
            >
              {activeWorkflow?.enabled ? 'ENABLED' : 'DISABLED'}
            </button>
            <button
              type="button"
              disabled={!activeWorkflow}
              onClick={() => void handleDeleteWorkflow()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}
            >
              <Trash2 className="w-3.5 h-3.5" />
              DELETE
            </button>
            <button
              type="button"
              aria-label="Close workflow canvas"
              onClick={onClose}
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {notice && (
          <div
            className="px-4 py-1.5 border-b font-mono-tech text-[10px]"
            style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}
          >
            {notice}
          </div>
        )}

        {pendingRuns.length > 0 && (
          <div
            className="px-4 py-2 border-b space-y-1.5"
            style={{ backgroundColor: 'var(--status-warning-bg)', borderColor: 'var(--status-warning-border)' }}
          >
            {pendingRuns.map((run) => (
              <div key={run.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--status-warning-text)' }}>
                  <ShieldAlert className="w-3.5 h-3.5" />
                  Pending Approval Checkpoint on run <span className="font-mono-tech">{run.id}</span>
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleApproveRun(run, true)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success)', color: 'var(--status-success)' }}
                  >
                    <Check className="w-3 h-3" />
                    APPROVE &amp; RESUME
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleApproveRun(run, false)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}
                  >
                    DENY
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left Sidebar */}
          <aside
            className="w-60 shrink-0 border-r flex flex-col overflow-y-auto p-3 space-y-4 text-xs"
            style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                  WORKFLOWS
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const fresh = makeEmptyWorkflow(`Workflow ${workflows.length + 1}`);
                    setWorkflows((prev) => [...prev, fresh]);
                    setActiveId(fresh.id);
                    setSelectedNodeId(null);
                  }}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 border control-radius font-mono-tech text-[10px] cursor-pointer"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}
                >
                  <Plus className="w-3 h-3" />
                  NEW
                </button>
              </div>
              <div className="space-y-1">
                {workflows.map((wf) => (
                  <button
                    key={wf.id}
                    type="button"
                    onClick={() => {
                      setActiveId(wf.id);
                      setSelectedNodeId(null);
                    }}
                    className="w-full text-left px-2 py-1.5 border control-radius cursor-pointer truncate"
                    style={{
                      backgroundColor: wf.id === activeWorkflow?.id ? 'var(--accent-bg)' : 'var(--bg-surface)',
                      borderColor: wf.id === activeWorkflow?.id ? 'var(--accent-primary)' : 'var(--border-subtle)',
                      color: wf.id === activeWorkflow?.id ? 'var(--accent-primary)' : 'var(--text-primary)',
                    }}
                  >
                    {wf.name}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                STARTER TEMPLATES
              </span>
              {STARTER_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => applyTemplate(tpl)}
                  className="w-full text-left px-2 py-1.5 border control-radius cursor-pointer cc-hover-surface"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                >
                  <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
                    {tpl.name}
                  </div>
                  <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    {tpl.description}
                  </div>
                </button>
              ))}
            </div>

            <div className="space-y-1.5">
              <span className="font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                RUN HISTORY
              </span>
              {runs.length === 0 ? (
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  No runs yet.
                </p>
              ) : (
                runs.map((run) => (
                  <div
                    key={run.id}
                    className="px-2 py-1.5 border control-radius space-y-0.5"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex items-center justify-between gap-1 font-mono-tech text-[10px]">
                      <span className="truncate" style={{ color: 'var(--text-primary)' }}>
                        {run.id}
                      </span>
                      <span style={{ color: STATUS_COLORS[run.status] }}>{run.status}</span>
                    </div>
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      {new Date(run.startedAt).toLocaleString()}
                    </div>
                  </div>
                ))
              )}
            </div>
          </aside>

          {/* Center Canvas */}
          <main className="flex-1 min-w-0 flex flex-col overflow-hidden" style={{ backgroundColor: 'var(--bg-base)' }}>
            <div
              className="px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2"
              style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                {(['trigger', 'agent', 'condition', 'approval', 'output'] as WorkflowNodeType[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => addNode(t)}
                    className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
                    style={{
                      backgroundColor: NODE_STYLES[t].bg,
                      borderColor: NODE_STYLES[t].border,
                      color: NODE_STYLES[t].text,
                    }}
                  >
                    <Plus className="w-3 h-3" />
                    {NODE_STYLES[t].badge}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={autoLayout}
                  className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                >
                  <LayoutGrid className="w-3 h-3" />
                  AUTO LAYOUT
                </button>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.1).toFixed(2))))}
                  className="p-1.5 border control-radius cursor-pointer"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                >
                  <ZoomOut className="w-3 h-3" />
                </button>
                <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(1.6, Number((z + 0.1).toFixed(2))))}
                  className="p-1.5 border control-radius cursor-pointer"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                >
                  <ZoomIn className="w-3 h-3" />
                </button>
              </div>
            </div>

            <div
              className="flex-1 relative overflow-auto"
              onMouseMove={(e) => {
                if (!draggingNodeId || !activeWorkflow) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const x = Math.max(10, Math.round((e.clientX - rect.left + e.currentTarget.scrollLeft) / zoom - 90));
                const y = Math.max(10, Math.round((e.clientY - rect.top + e.currentTarget.scrollTop) / zoom - 26));
                updateWorkflow((wf) => ({
                  ...wf,
                  nodes: wf.nodes.map((n) => (n.id === draggingNodeId ? { ...n, x, y } : n)),
                }));
              }}
              onMouseUp={() => setDraggingNodeId(null)}
            >
              <div
                className="relative"
                style={{
                  width: 1400,
                  height: 800,
                  transform: `scale(${zoom})`,
                  transformOrigin: 'top left',
                }}
              >
                <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 1400 800">
                  {activeWorkflow?.edges.map((edge) => {
                    const src = activeWorkflow.nodes.find((n) => n.id === edge.source);
                    const tgt = activeWorkflow.nodes.find((n) => n.id === edge.target);
                    if (!src || !tgt) return null;
                    const x1 = src.x + 180;
                    const y1 = src.y + 28;
                    const x2 = tgt.x;
                    const y2 = tgt.y + 28;
                    const midX = (x1 + x2) / 2;
                    const stroke =
                      edge.branch === 'true'
                        ? 'var(--status-success)'
                        : edge.branch === 'false'
                          ? 'var(--status-danger)'
                          : 'var(--accent-primary)';
                    return (
                      <g key={edge.id}>
                        <path
                          d={`M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`}
                          fill="none"
                          stroke={stroke}
                          strokeWidth={2}
                        />
                        {edge.branch && edge.branch !== 'default' && (
                          <text
                            x={midX}
                            y={(y1 + y2) / 2 - 6}
                            fill={stroke}
                            fontSize={10}
                            fontFamily="monospace"
                            textAnchor="middle"
                          >
                            {edge.branch.toUpperCase()}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>

                {activeWorkflow?.nodes.map((node) => {
                  const style = NODE_STYLES[node.type];
                  const isSelected = node.id === selectedNodeId;
                  const isPendingApproval = latestRun?.pendingApprovalNodeId === node.id;
                  return (
                    <div
                      key={node.id}
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        setDraggingNodeId(node.id);
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedNodeId(node.id);
                      }}
                      className="absolute w-[180px] px-2.5 py-2 border control-radius cursor-move select-none"
                      style={{
                        left: node.x,
                        top: node.y,
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: isSelected ? 'var(--accent-primary)' : style.border,
                        boxShadow: isSelected ? 'var(--focus-ring)' : 'var(--shadow-card)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-mono-tech text-[9px] font-semibold" style={{ color: style.text }}>
                          {style.badge}
                        </span>
                        {isPendingApproval && (
                          <span className="inline-flex items-center gap-0.5 font-mono-tech text-[9px]" style={{ color: 'var(--status-warning-text)' }}>
                            <AlertTriangle className="w-3 h-3" />
                            WAITING
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-medium truncate mt-0.5" style={{ color: 'var(--text-primary)' }}>
                        {node.label}
                      </div>
                      <div className="mt-1.5 flex items-center justify-between gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (connectFromId && connectFromId !== node.id) {
                              updateWorkflow((wf) => ({
                                ...wf,
                                edges: [
                                  ...wf.edges,
                                  {
                                    id: `edge-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                                    source: connectFromId,
                                    target: node.id,
                                    branch: connectBranch,
                                  },
                                ],
                              }));
                              setConnectFromId(null);
                            } else {
                              setConnectFromId(node.id);
                            }
                          }}
                          className="px-1.5 py-0.5 border control-radius font-mono-tech text-[9px] cursor-pointer"
                          style={{
                            backgroundColor: connectFromId === node.id ? 'var(--accent-bg-strong)' : 'var(--bg-elevated)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          {connectFromId === node.id ? 'PICK TARGET' : 'LINK'}
                        </button>
                        {node.type === 'condition' && (
                          <select
                            value={connectBranch}
                            onChange={(e) => setConnectBranch(e.target.value as 'default' | 'true' | 'false')}
                            onClick={(e) => e.stopPropagation()}
                            className="bg-transparent border control-radius font-mono-tech text-[9px] px-1"
                            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                          >
                            <option value="default">default</option>
                            <option value="true">true</option>
                            <option value="false">false</option>
                          </select>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </main>

          {/* Right Inspector */}
          <aside
            className="w-72 shrink-0 border-l flex flex-col overflow-y-auto p-3.5 space-y-3 text-xs"
            style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between">
              <span className="font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                INSPECTOR
              </span>
              {selectedNode && (
                <button
                  type="button"
                  onClick={() => {
                    updateWorkflow((wf) => ({
                      ...wf,
                      nodes: wf.nodes.filter((n) => n.id !== selectedNode.id),
                      edges: wf.edges.filter((e) => e.source !== selectedNode.id && e.target !== selectedNode.id),
                    }));
                    setSelectedNodeId(null);
                  }}
                  className="inline-flex items-center gap-1 font-mono-tech text-[10px] cursor-pointer"
                  style={{ color: 'var(--status-danger)' }}
                >
                  <Trash2 className="w-3 h-3" />
                  REMOVE NODE
                </button>
              )}
            </div>

            {!selectedNode || !activeWorkflow ? (
              <div className="space-y-2" style={{ color: 'var(--text-muted)' }}>
                <p>Select a node on the canvas to edit its configuration, or edit workflow metadata below.</p>
                <label className="block space-y-1">
                  <span className="font-mono-tech text-[10px]">WORKFLOW NAME</span>
                  <input
                    type="text"
                    value={activeWorkflow?.name ?? ''}
                    onChange={(e) => updateWorkflow((wf) => ({ ...wf, name: e.target.value }))}
                    className="w-full px-2 py-1.5 border control-radius text-xs"
                    style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                  />
                </label>
              </div>
            ) : (
              <div className="space-y-2.5">
                <label className="block space-y-1">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    NODE LABEL
                  </span>
                  <input
                    type="text"
                    value={selectedNode.label}
                    onChange={(e) => {
                      const label = e.target.value;
                      updateWorkflow((wf) => ({
                        ...wf,
                        nodes: wf.nodes.map((n) => (n.id === selectedNode.id ? { ...n, label } : n)),
                      }));
                    }}
                    className="w-full px-2 py-1.5 border control-radius text-xs"
                    style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                  />
                </label>

                {selectedNode.type === 'agent' && (
                  <>
                    <label className="block space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        AGENT
                      </span>
                      <select
                        value={String(selectedNode.config.agentId ?? '')}
                        onChange={(e) => {
                          const agentId = e.target.value;
                          updateWorkflow((wf) => ({
                            ...wf,
                            nodes: wf.nodes.map((n) => (n.id === selectedNode.id ? { ...n, config: { ...n.config, agentId } } : n)),
                          }));
                        }}
                        className="w-full px-2 py-1.5 border control-radius text-xs"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      >
                        <option value="">Select agent...</option>
                        {agents.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        MODEL OVERRIDE
                      </span>
                      <input
                        type="text"
                        value={String(selectedNode.config.model ?? '')}
                        onChange={(e) => {
                          const model = e.target.value;
                          updateWorkflow((wf) => ({
                            ...wf,
                            nodes: wf.nodes.map((n) => (n.id === selectedNode.id ? { ...n, config: { ...n.config, model } } : n)),
                          }));
                        }}
                        placeholder="Leave empty for agent default"
                        className="w-full px-2 py-1.5 border control-radius text-xs"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        PROMPT TEMPLATE
                      </span>
                      <textarea
                        rows={4}
                        value={String(selectedNode.config.promptTemplate ?? '')}
                        onChange={(e) => {
                          const promptTemplate = e.target.value;
                          updateWorkflow((wf) => ({
                            ...wf,
                            nodes: wf.nodes.map((n) => (n.id === selectedNode.id ? { ...n, config: { ...n.config, promptTemplate } } : n)),
                          }));
                        }}
                        className="w-full px-2 py-1.5 border control-radius text-xs"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      />
                    </label>
                  </>
                )}

                {selectedNode.type === 'condition' && (
                  <>
                    <label className="block space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        OPERATOR
                      </span>
                      <select
                        value={String(selectedNode.config.operator ?? 'contains')}
                        onChange={(e) => {
                          const operator = e.target.value;
                          updateWorkflow((wf) => ({
                            ...wf,
                            nodes: wf.nodes.map((n) => (n.id === selectedNode.id ? { ...n, config: { ...n.config, operator } } : n)),
                          }));
                        }}
                        className="w-full px-2 py-1.5 border control-radius text-xs"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      >
                        <option value="contains">contains</option>
                        <option value="equals">equals</option>
                        <option value="not_equals">not_equals</option>
                        <option value="gt">greater than</option>
                        <option value="lt">less than</option>
                      </select>
                    </label>
                    <label className="block space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        VALUE
                      </span>
                      <input
                        type="text"
                        value={String(selectedNode.config.value ?? '')}
                        onChange={(e) => {
                          const value = e.target.value;
                          updateWorkflow((wf) => ({
                            ...wf,
                            nodes: wf.nodes.map((n) => (n.id === selectedNode.id ? { ...n, config: { ...n.config, value } } : n)),
                          }));
                        }}
                        className="w-full px-2 py-1.5 border control-radius text-xs"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      />
                    </label>
                  </>
                )}

                {selectedNode.type === 'approval' && (
                  <label className="block space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      APPROVAL NOTE
                    </span>
                    <textarea
                      rows={3}
                      value={String(selectedNode.config.approvalNote ?? '')}
                      onChange={(e) => {
                        const approvalNote = e.target.value;
                        updateWorkflow((wf) => ({
                          ...wf,
                          nodes: wf.nodes.map((n) => (n.id === selectedNode.id ? { ...n, config: { ...n.config, approvalNote } } : n)),
                        }));
                      }}
                      className="w-full px-2 py-1.5 border control-radius text-xs"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                )}

                {selectedNode.type === 'output' && (
                  <label className="block space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      OUTPUT TARGET
                    </span>
                    <select
                      value={String(selectedNode.config.outputTarget ?? 'channel')}
                      onChange={(e) => {
                        const outputTarget = e.target.value;
                        updateWorkflow((wf) => ({
                          ...wf,
                          nodes: wf.nodes.map((n) => (n.id === selectedNode.id ? { ...n, config: { ...n.config, outputTarget } } : n)),
                        }));
                      }}
                      className="w-full px-2 py-1.5 border control-radius text-xs"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    >
                      <option value="table">Shared Table</option>
                      <option value="dashboard">Dashboard</option>
                      <option value="channel">Channel</option>
                    </select>
                  </label>
                )}
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
