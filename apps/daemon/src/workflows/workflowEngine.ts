import crypto from 'node:crypto';
import type {
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNode,
  WorkflowRunRecord,
} from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';
import type { EventBus } from '../runtime/eventBus.js';

export interface WorkflowValidationResult {
  valid: boolean;
  errors: string[];
}

export interface WorkflowEngineCallbacks {
  runAgentNode?: (params: {
    agentId: string;
    prompt: string;
    context: Record<string, unknown>;
  }) => Promise<string>;
}

export function validateWorkflowDag(def: Pick<WorkflowDefinition, 'nodes' | 'edges'>): WorkflowValidationResult {
  const errors: string[] = [];
  const nodeIds = new Set<string>();
  for (const node of def.nodes) {
    if (!node.id) {
      errors.push('Workflow contains a node with empty id');
      continue;
    }
    if (nodeIds.has(node.id)) {
      errors.push(`Duplicate node id: ${node.id}`);
    }
    nodeIds.add(node.id);
  }

  if (def.nodes.length === 0) {
    errors.push('Workflow has no nodes');
  }

  const adj = new Map<string, string[]>();
  for (const id of nodeIds) adj.set(id, []);

  for (const edge of def.edges) {
    if (!nodeIds.has(edge.source)) {
      errors.push(`Edge ${edge.id} references missing source node: ${edge.source}`);
    }
    if (!nodeIds.has(edge.target)) {
      errors.push(`Edge ${edge.id} references missing target node: ${edge.target}`);
    }
    if (edge.source === edge.target) {
      errors.push(`Self-loop edge rejected on node: ${edge.source}`);
    }
    if (nodeIds.has(edge.source) && nodeIds.has(edge.target)) {
      adj.get(edge.source)!.push(edge.target);
    }
  }

  // Cycle detection via 3-color DFS (iterative stack-safe)
  const state = new Map<string, number>(); // 0=unvisited, 1=visiting, 2=done
  for (const startId of nodeIds) {
    if (state.get(startId) === 2) continue;
    const stack: Array<{ id: string; idx: number }> = [{ id: startId, idx: 0 }];
    state.set(startId, 1);
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const neighbors = adj.get(top.id) ?? [];
      if (top.idx < neighbors.length) {
        const next = neighbors[top.idx];
        top.idx += 1;
        const st = state.get(next) ?? 0;
        if (st === 1) {
          errors.push(`Workflow contains a cycle involving node: ${next}`);
          break;
        }
        if (st === 0) {
          state.set(next, 1);
          stack.push({ id: next, idx: 0 });
        }
      } else {
        state.set(top.id, 2);
        stack.pop();
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Linear, regex-and-eval-free condition evaluator.
 * Supports operators: contains, equals, startsWith, not_empty, numeric >, <, ==.
 */
export function evaluateConditionExpression(
  expr: string,
  context: Record<string, unknown>,
): boolean {
  const trimmed = (expr ?? '').trim();
  if (!trimmed) return false;

  const resolveValue = (token: string): string => {
    const clean = token.trim().replace(/^["']|["']$/g, '');
    if (clean.startsWith('$')) {
      const key = clean.slice(1);
      const v = context[key];
      return v === undefined || v === null ? '' : String(v);
    }
    return clean;
  };

  // Check operators in deterministic linear pass
  const ops = [' startsWith ', ' contains ', ' equals ', ' == ', ' > ', ' < '];
  for (const op of ops) {
    const idx = trimmed.indexOf(op);
    if (idx === -1) continue;
    const left = resolveValue(trimmed.slice(0, idx));
    const right = resolveValue(trimmed.slice(idx + op.length));
    const opName = op.trim();
    if (opName === 'contains') return left.includes(right);
    if (opName === 'equals' || opName === '==') {
      const ln = Number(left);
      const rn = Number(right);
      if (left !== '' && right !== '' && !Number.isNaN(ln) && !Number.isNaN(rn)) {
        return ln === rn;
      }
      return left === right;
    }
    if (opName === 'startsWith') return left.startsWith(right);
    if (opName === '>') {
      const ln = Number(left);
      const rn = Number(right);
      return !Number.isNaN(ln) && !Number.isNaN(rn) && ln > rn;
    }
    if (opName === '<') {
      const ln = Number(left);
      const rn = Number(right);
      return !Number.isNaN(ln) && !Number.isNaN(rn) && ln < rn;
    }
  }

  if (trimmed === 'not_empty') {
    return Object.keys(context).length > 0;
  }
  if (trimmed.startsWith('not_empty')) {
    const target = trimmed.slice('not_empty'.length).trim();
    if (target) return resolveValue(target).trim().length > 0;
  }
  const resolved = resolveValue(trimmed);
  return resolved.trim().length > 0;
}

export class WorkflowEngine {
  private readonly definitions = new Map<string, WorkflowDefinition>();
  private readonly runs = new Map<string, WorkflowRunRecord>();

  constructor(
    private readonly store: CommandCenterStore,
    private readonly eventBus: EventBus,
    private readonly callbacks: WorkflowEngineCallbacks = {},
  ) {}

  registerWorkflow(def: WorkflowDefinition): WorkflowValidationResult {
    const validation = validateWorkflowDag(def);
    if (validation.valid) {
      this.definitions.set(def.id, def);
    }
    return validation;
  }

  getWorkflow(id: string): WorkflowDefinition | null {
    return this.definitions.get(id) ?? null;
  }

  getRun(runId: string): WorkflowRunRecord | null {
    return this.runs.get(runId) ?? null;
  }

  listRuns(workflowId?: string): WorkflowRunRecord[] {
    const all = Array.from(this.runs.values());
    return workflowId ? all.filter((r) => r.workflowId === workflowId) : all;
  }

  private emitRun(run: WorkflowRunRecord): void {
    try {
      this.eventBus.emitEvent({ type: 'workflow_run_updated', data: run });
    } catch {
      // ignore event bus errors
    }
  }

  private nextEdge(
    edges: WorkflowEdge[],
    fromId: string,
    branch: 'default' | 'true' | 'false',
  ): WorkflowEdge | undefined {
    return (
      edges.find((e) => e.source === fromId && e.branch === branch) ??
      edges.find((e) => e.source === fromId && !e.branch)
    );
  }

  async startRun(
    workflowId: string,
    triggerType = 'manual',
    initialContext: Record<string, unknown> = {},
  ): Promise<WorkflowRunRecord> {
    const def = this.definitions.get(workflowId);
    if (!def) {
      throw new Error(`Workflow not found: ${workflowId}`);
    }
    const run: WorkflowRunRecord = {
      id: `wfrun-${crypto.randomUUID().slice(0, 12)}`,
      workflowId,
      status: 'running',
      triggerType,
      nodeStates: {},
      pendingApprovalNodeId: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
    };
    this.runs.set(run.id, run);
    this.emitRun(run);

    const triggerNode = def.nodes.find((n) => n.type === 'trigger') ?? def.nodes[0];
    if (!triggerNode) {
      return this.failRun(run, 'Workflow has no start node');
    }

    const context: Record<string, unknown> = { ...initialContext };
    await this.executeFromNode(def, run, triggerNode.id, context);
    return run;
  }

  private async executeFromNode(
    def: WorkflowDefinition,
    run: WorkflowRunRecord,
    startNodeId: string,
    context: Record<string, unknown>,
  ): Promise<void> {
    let currentId: string | null = startNodeId;
    const visited = new Set<string>();

    while (currentId) {
      if (visited.has(currentId)) {
        this.failRun(run, `Cycle detected during execution at node ${currentId}`);
        return;
      }
      visited.add(currentId);

      const node: WorkflowNode | undefined = def.nodes.find((n) => n.id === currentId);
      if (!node) {
        this.failRun(run, `Missing node: ${currentId}`);
        return;
      }

      run.nodeStates[node.id] = { status: 'running', startedAt: new Date().toISOString() };

      if (node.type === 'trigger') {
        run.nodeStates[node.id] = { status: 'completed', output: context };
        const edge = this.nextEdge(def.edges, node.id, 'default');
        currentId = edge?.target ?? null;
        continue;
      }

      if (node.type === 'agent') {
        const prompt = typeof node.config.prompt === 'string' ? node.config.prompt : '';
        const agentId = typeof node.config.agentId === 'string' ? node.config.agentId : '';
        let output = '';
        if (this.callbacks.runAgentNode && agentId) {
          output = await this.callbacks.runAgentNode({ agentId, prompt, context });
        } else {
          output = JSON.stringify(context);
        }
        context.lastAgentOutput = output;
        run.nodeStates[node.id] = { status: 'completed', output };
        const edge = this.nextEdge(def.edges, node.id, 'default');
        currentId = edge?.target ?? null;
        continue;
      }

      if (node.type === 'condition') {
        const expr = typeof node.config.expression === 'string' ? node.config.expression : '';
        const passed = evaluateConditionExpression(expr, context);
        run.nodeStates[node.id] = { status: 'completed', passed };
        const edge = this.nextEdge(def.edges, node.id, passed ? 'true' : 'false');
        currentId = edge?.target ?? null;
        continue;
      }

      if (node.type === 'approval') {
        run.status = 'waiting_approval';
        run.pendingApprovalNodeId = node.id;
        run.nodeStates[node.id] = { status: 'waiting_approval' };
        this.emitRun(run);
        return;
      }

      if (node.type === 'output') {
        const target = typeof node.config.target === 'string' ? node.config.target : 'channel';
        this.writeOutput(node, target, context);
        run.nodeStates[node.id] = { status: 'completed', target };
        const edge = this.nextEdge(def.edges, node.id, 'default');
        currentId = edge?.target ?? null;
        continue;
      }
    }

    run.status = 'completed';
    run.finishedAt = new Date().toISOString();
    run.pendingApprovalNodeId = null;
    this.emitRun(run);
  }

  private writeOutput(node: WorkflowNode, target: string, context: Record<string, unknown>): void {
    if (target === 'channel') {
      const channelId = typeof node.config.channelId === 'string' ? node.config.channelId : '';
      const text = typeof node.config.text === 'string' ? node.config.text : JSON.stringify(context);
      if (channelId) {
        this.store.createMessage({
          channelId,
          senderType: 'agent',
          contentMd: text,
          metadata: { source: 'workflow_output', nodeId: node.id },
        });
      }
    } else if (target === 'dashboard') {
      const dashboardId = typeof node.config.dashboardId === 'string' ? node.config.dashboardId : 'main';
      const title = typeof node.config.title === 'string' ? node.config.title : node.label || 'Workflow Output';
      const body = typeof node.config.text === 'string' ? node.config.text : JSON.stringify(context);
      this.store.upsertDashboardWidget(
        dashboardId,
        { type: 'markdown', title, markdown: body },
        'workflow-engine',
      );
    } else {
      const tableSlug = typeof node.config.tableSlug === 'string' ? node.config.tableSlug : 'workflow_outputs';
      const existing = this.store.listSharedTables().find((t) => t.slug === tableSlug);
      if (!existing) {
        this.store.createSharedTable({
          name: node.label || 'Workflow Outputs',
          slug: tableSlug,
          description: 'Workflow output table',
          columns: [{ key: 'payload', label: 'Payload', type: 'text' }],
        });
      }
    }
  }

  async approveWorkflowRun(runId: string): Promise<WorkflowRunRecord | null> {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'waiting_approval' || !run.pendingApprovalNodeId) return run ?? null;
    const def = this.definitions.get(run.workflowId);
    if (!def) return run;
    const approvalNodeId = run.pendingApprovalNodeId;
    run.status = 'running';
    run.pendingApprovalNodeId = null;
    run.nodeStates[approvalNodeId] = { status: 'completed', approved: true };
    this.emitRun(run);
    const edge = this.nextEdge(def.edges, approvalNodeId, 'true');
    if (edge) {
      await this.executeFromNode(def, run, edge.target, {});
    } else {
      run.status = 'completed';
      run.finishedAt = new Date().toISOString();
      this.emitRun(run);
    }
    return run;
  }

  async denyWorkflowRun(runId: string, reason = 'Denied by operator'): Promise<WorkflowRunRecord | null> {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'waiting_approval') return run ?? null;
    const approvalNodeId = run.pendingApprovalNodeId;
    run.status = 'cancelled';
    run.finishedAt = new Date().toISOString();
    run.pendingApprovalNodeId = null;
    run.error = reason;
    if (approvalNodeId) {
      run.nodeStates[approvalNodeId] = { status: 'denied', reason };
    }
    this.emitRun(run);
    return run;
  }

  private failRun(run: WorkflowRunRecord, error: string): WorkflowRunRecord {
    run.status = 'failed';
    run.error = error;
    run.finishedAt = new Date().toISOString();
    this.emitRun(run);
    return run;
  }
}
