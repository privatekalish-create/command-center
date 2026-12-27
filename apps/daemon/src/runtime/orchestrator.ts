import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  resolveEffectiveCompactionPolicy,
  type AgentActivityPhase,
  type AgentRecord,
  type HandoffPacket,
  type JobRecord,
  type JobTriggerType,
  type MessageActivityStep,
  type MessageActivitySummary,
  type MessageAttachmentRecord,
  type MessageRecord,
  type QueuedMessageMode,
  type QueuedMessageRecord,
  type RiskCategory,
  type TelemetrySnapshot,
} from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';
import type { BrowserManager } from '../browser/browserManager.js';
import type { ContainerDesktopRuntime } from '../env/containerDesktopRuntime.js';
import type { EnvironmentRuntime } from '../env/environmentRuntime.js';
import type { AcpToolBridge } from '../mcp/acpToolBridge.js';
import type { ModelRouter } from '../providers/modelRouter.js';
import type { AcpBridgeHandle, MessageImagePart, NormalizedMessage, ToolCallRef } from '../providers/types.js';
import type { ApprovalGate } from '../safety/approvalGate.js';
import { buildScopeSummary, normalizeAgentToolPolicy, resolveEffectiveApprovalMode } from '../safety/policyEngine.js';
import { classifyToolRisk } from '../safety/riskClassifier.js';
import { classifyToolSafety } from '../safety/safetyClassifier.js';
import { getBuiltInToolMeta } from '../tools/builtinTools.js';
import type { ToolRegistry } from '../tools/toolRegistry.js';
import { redactSensitiveText, redactSensitiveValue, type SecretRedactor } from '../vault/secretRedactor.js';
import {
  formatToolHumanLabel,
  summarizeReasoningPlain,
  summarizeToolTarget,
  truncateActivityOutput,
} from './activityFormatter.js';
import type { ContextBuilder } from './contextBuilder.js';
import {
  buildStructuredCompactionSummary,
  computeAgentContextUsage,
  estimateSessionTokens,
  resolveAgentContextWindow,
  sliceUncompactedMessages,
} from './sessionCompactor.js';
import type { EventBus } from './eventBus.js';
import type { WorkspaceManager } from './workspaceManager.js';

function formatBytesHuman(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface RecordedToolStep {
  callId: string;
  toolName: string;
  source: 'builtin' | 'mcp' | 'acp';
  accountScope: string | null;
  riskTier: string;
  decision: string;
  tainted: boolean;
  durationMs: number;
}

interface TurnOptions {
  triggerType: JobTriggerType;
  promptMd: string;
  quietExitEnabled: boolean;
  initialTainted: boolean;
  routineId?: string;
  routineName?: string;
  handoffPacket?: HandoffPacket;
  visitedAgentIds: string[];
  hopCount: number;
  maxHops: number;
  correlationId: string;
}

export class AgentOrchestrator {
  private activeJobs = new Map<string, AbortController>();
  private activeChannelJobs = new Map<string, string>();
  private channelQueues = new Map<string, QueuedMessageRecord[]>();
  private pendingSteers = new Map<string, QueuedMessageRecord[]>();
  private abortingAll = false;

  constructor(
    private readonly store: CommandCenterStore,
    private readonly router: ModelRouter,
    private readonly contextBuilder: ContextBuilder,
    private readonly eventBus: EventBus,
    private readonly toolRegistry: ToolRegistry,
    private readonly approvalGate: ApprovalGate,
    private readonly redactor?: SecretRedactor,
    private readonly acpToolBridge?: AcpToolBridge,
    private readonly workspaces?: WorkspaceManager,
    private readonly browserManager?: BrowserManager,
    private readonly environmentRuntime?: EnvironmentRuntime,
    private readonly desktopRuntime?: ContainerDesktopRuntime,
  ) {}

  private scrub(text: string): string {
    return this.redactor ? this.redactor.redact(text) : redactSensitiveText(text);
  }

  private emitNotification(params: {
    level: 'info' | 'warning' | 'error' | 'approval';
    title: string;
    body: string;
    agentId?: string | null;
    channelId?: string | null;
    jobId?: string | null;
  }): void {
    this.eventBus.emitEvent({
      type: 'notification',
      data: {
        id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
        level: params.level,
        title: params.title,
        body: this.scrub(params.body).slice(0, 240),
        agentId: params.agentId ?? null,
        channelId: params.channelId ?? null,
        jobId: params.jobId ?? null,
        createdAt: new Date().toISOString(),
      },
    });
  }

  getTelemetrySnapshot(): TelemetrySnapshot {
    const agents = this.store.listAgents();
    const onlineAgents = agents.filter((a) => a.status !== 'offline').length;
    return {
      onlineAgents,
      totalAgents: agents.length,
      runningJobs: this.store.countRunningJobs(),
      pendingApprovals: this.store.countPendingApprovals(),
      scheduledRoutines: this.store.countEnabledRoutines(),
      providers: this.router.listTelemetry(),
      agents: agents.map((a) => ({ id: a.id, status: a.status })),
      timestamp: new Date().toISOString(),
    };
  }

  private setAgentStatus(agentId: string, status: AgentRecord['status']): void {
    this.store.setAgentStatus(agentId, status);
    this.eventBus.emitEvent({ type: 'agent_status', data: { agentId, status } });
  }

  private resolveTargetAgentForUserMessage(channelId: string, contentMd: string): AgentRecord {
    const channel = this.store.getChannelWithMembers(channelId);
    if (!channel) {
      const err = new Error(`Channel not found: ${channelId}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }

    if (channel.kind === 'room') {
      const mentionMatch = contentMd.trim().match(/^@([a-z0-9-]+)\b/i);
      if (mentionMatch) {
        const mentioned = this.store.getAgentBySlug(mentionMatch[1].toLowerCase());
        if (mentioned && channel.memberAgentIds.includes(mentioned.id)) {
          return mentioned;
        }
      }
      const coordId = channel.coordinatorAgentId ?? channel.memberAgentIds[0];
      if (!coordId) {
        const err = new Error(`Room channel "${channel.name}" has no assigned coordinator`) as Error & { statusCode?: number };
        err.statusCode = 400;
        throw err;
      }
      const coord = this.store.getAgent(coordId);
      if (!coord) throw new Error(`Coordinator agent not found: ${coordId}`);
      return coord;
    }

    const agentId = channel.agentId ?? channel.coordinatorAgentId;
    if (!agentId) {
      const err = new Error(`Channel "${channel.name}" has no assigned agent`) as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }
    const agent = this.store.getAgent(agentId);
    if (!agent) {
      const err = new Error(`Agent not found: ${agentId}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    return agent;
  }

  startUserTurn(
    channelId: string,
    contentMd: string,
    attachmentIds: string[] = [],
  ): { userMessage: MessageRecord; job: JobRecord } {
    const channel = this.store.getChannelWithMembers(channelId);
    if (!channel) {
      const err = new Error(`Channel not found: ${channelId}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    const agent = this.resolveTargetAgentForUserMessage(channelId, contentMd);

    const uniqueIds = Array.from(new Set(attachmentIds.filter(Boolean)));
    const attachments = uniqueIds.length > 0 ? this.store.listAttachmentsByIds(uniqueIds) : [];
    const validAttachments = attachments.filter((att) => att.channelId === channelId && (channel.kind === 'room' || att.agentId === agent.id));

    const userMessage = this.store.createMessage({
      channelId,
      senderType: 'user',
      contentMd,
      metadata: validAttachments.length > 0 ? { attachments: validAttachments } : {},
    });
    if (validAttachments.length > 0) {
      this.store.linkAttachmentsToMessage(
        validAttachments.map((a) => a.id),
        userMessage.id,
        validAttachments[0].agentId,
        channelId,
      );
      for (const att of validAttachments) {
        att.messageId = userMessage.id;
      }
    }
    this.eventBus.emitEvent({ type: 'message_created', data: userMessage });

    const job = this.store.createJob({
      channelId,
      agentId: agent.id,
      triggerType: 'chat',
      status: 'running',
      providerId: agent.primaryProviderId,
      modelUsed: agent.modelOverride,
    });
    this.eventBus.emitEvent({ type: 'job_updated', data: job });
    this.setAgentStatus(agent.id, 'executing');

    const controller = new AbortController();
    this.activeJobs.set(job.id, controller);
    this.activeChannelJobs.set(channelId, job.id);

    void this.runTurn(job.id, channelId, agent.id, controller.signal, {
      triggerType: 'chat',
      promptMd: contentMd,
      quietExitEnabled: false,
      initialTainted: false,
      visitedAgentIds: [agent.id],
      hopCount: 0,
      maxHops: channel.maxHandoffHops || 4,
      correlationId: `cor-${crypto.randomUUID().slice(0, 10)}`,
    });

    return { userMessage, job };
  }

  hasActiveTurnForChannel(channelId: string): boolean {
    const jobId = this.activeChannelJobs.get(channelId);
    return Boolean(jobId && this.activeJobs.has(jobId));
  }

  listChannelQueue(channelId: string): QueuedMessageRecord[] {
    return (this.channelQueues.get(channelId) ?? []).map((item) => ({ ...item }));
  }

  private emitQueueUpdated(channelId: string): void {
    this.eventBus.emitEvent({
      type: 'channel_queue_updated',
      data: { channelId, items: this.listChannelQueue(channelId) },
    });
  }

  enqueueOrSteerChannelMessage(
    channelId: string,
    contentMd: string,
    attachmentIds: string[] = [],
    mode: QueuedMessageMode = 'queue',
  ): { queued: boolean; item?: QueuedMessageRecord; dispatched?: { userMessage: MessageRecord; job: JobRecord }; queue: QueuedMessageRecord[] } {
    const channel = this.store.getChannelWithMembers(channelId);
    if (!channel) {
      const err = new Error(`Channel not found: ${channelId}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    const agent = this.resolveTargetAgentForUserMessage(channelId, contentMd);
    if (!this.hasActiveTurnForChannel(channelId)) {
      const dispatched = this.startUserTurn(channelId, contentMd, attachmentIds);
      return { queued: false, dispatched, queue: this.listChannelQueue(channelId) };
    }
    const item: QueuedMessageRecord = {
      id: `qmsg-${crypto.randomUUID().slice(0, 10)}`,
      channelId,
      agentId: agent.id,
      content: contentMd,
      attachmentIds: Array.from(new Set(attachmentIds.filter(Boolean))),
      mode,
      createdAt: new Date().toISOString(),
    };
    const existing = this.channelQueues.get(channelId) ?? [];
    existing.push(item);
    this.channelQueues.set(channelId, existing);
    if (mode === 'steer') {
      const steers = this.pendingSteers.get(channelId) ?? [];
      steers.push(item);
      this.pendingSteers.set(channelId, steers);
    }
    this.emitQueueUpdated(channelId);
    return { queued: true, item: { ...item }, queue: this.listChannelQueue(channelId) };
  }

  updateQueuedMessage(
    channelId: string,
    queuedId: string,
    patch: { content?: string; mode?: QueuedMessageMode; direction?: 'up' | 'down' },
  ): QueuedMessageRecord[] {
    const list = this.channelQueues.get(channelId) ?? [];
    const idx = list.findIndex((i) => i.id === queuedId);
    if (idx === -1) return this.listChannelQueue(channelId);
    const current = list[idx];
    if (typeof patch.content === 'string' && patch.content.trim().length > 0) {
      current.content = patch.content;
    }
    if (patch.mode && patch.mode !== current.mode) {
      current.mode = patch.mode;
      const steers = (this.pendingSteers.get(channelId) ?? []).filter((s) => s.id !== current.id);
      if (patch.mode === 'steer') {
        steers.push(current);
      }
      this.pendingSteers.set(channelId, steers);
    }
    if (patch.direction === 'up' && idx > 0) {
      list.splice(idx, 1);
      list.splice(idx - 1, 0, current);
    } else if (patch.direction === 'down' && idx < list.length - 1) {
      list.splice(idx, 1);
      list.splice(idx + 1, 0, current);
    }
    this.channelQueues.set(channelId, list);
    this.emitQueueUpdated(channelId);
    return this.listChannelQueue(channelId);
  }

  removeQueuedMessage(channelId: string, queuedId: string): QueuedMessageRecord[] {
    const list = (this.channelQueues.get(channelId) ?? []).filter((i) => i.id !== queuedId);
    this.channelQueues.set(channelId, list);
    const steers = (this.pendingSteers.get(channelId) ?? []).filter((s) => s.id !== queuedId);
    this.pendingSteers.set(channelId, steers);
    this.emitQueueUpdated(channelId);
    return this.listChannelQueue(channelId);
  }

  resendUserMessage(
    channelId: string,
    messageId: string,
    mode: QueuedMessageMode = 'queue',
  ): { queued: boolean; item?: QueuedMessageRecord; dispatched?: { userMessage: MessageRecord; job: JobRecord }; queue: QueuedMessageRecord[] } {
    const msg = this.store.getMessage(messageId);
    if (!msg || msg.channelId !== channelId) {
      const err = new Error(`Message not found in channel: ${messageId}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    if (msg.senderType !== 'user') {
      const err = new Error('Only user messages can be resent.') as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }
    const rawAttachments = Array.isArray(msg.metadata?.attachments)
      ? (msg.metadata.attachments as Array<{ id?: string }>)
      : [];
    const attachmentIds = rawAttachments
      .map((a) => (typeof a?.id === 'string' ? a.id : ''))
      .filter(Boolean);
    return this.enqueueOrSteerChannelMessage(channelId, msg.contentMd ?? '', attachmentIds, mode);
  }

  private drainPendingSteersForChannel(channelId: string, jobId: string): QueuedMessageRecord[] {
    const steers = this.pendingSteers.get(channelId) ?? [];
    if (steers.length === 0) return [];
    this.pendingSteers.set(channelId, []);
    const steerIds = new Set(steers.map((s) => s.id));
    const remaining = (this.channelQueues.get(channelId) ?? []).filter((i) => !steerIds.has(i.id));
    this.channelQueues.set(channelId, remaining);
    this.emitQueueUpdated(channelId);

    for (const s of steers) {
      const msg = this.store.createMessage({
        channelId,
        jobId,
        senderType: 'user',
        contentMd: s.content,
        metadata: { steered: true, queuedId: s.id },
      });
      this.eventBus.emitEvent({ type: 'message_created', data: msg });
      this.eventBus.emitEvent({
        type: 'turn_steered',
        data: { channelId, jobId, queuedId: s.id, content: s.content },
      });
    }
    return steers;
  }

  private dispatchNextQueuedForChannel(channelId: string): void {
    if (this.abortingAll) return;
    if (this.hasActiveTurnForChannel(channelId)) return;
    const list = this.channelQueues.get(channelId) ?? [];
    if (list.length === 0) return;
    // Prioritize any pending 'steer' item submitted during a single-step native-loop turn
    const steerIdx = list.findIndex((i) => i.mode === 'steer');
    const [next] = list.splice(steerIdx >= 0 ? steerIdx : 0, 1);
    this.channelQueues.set(channelId, list);
    const steers = (this.pendingSteers.get(channelId) ?? []).filter((s) => s.id !== next.id);
    this.pendingSteers.set(channelId, steers);
    this.emitQueueUpdated(channelId);
    try {
      this.startUserTurn(channelId, next.content, next.attachmentIds);
    } catch {
      // Ignore dispatch error if channel/agent was deleted
    }
  }

  startAutomatedTurn(params: {
    channelId: string;
    agentId: string;
    promptMd: string;
    triggerType: 'cron' | 'webhook' | 'handoff';
    quietExitEnabled: boolean;
    initialTainted: boolean;
    routineId?: string;
    routineName?: string;
  }): JobRecord {
    const channel = this.store.getChannelWithMembers(params.channelId);
    const job = this.store.createJob({
      channelId: params.channelId,
      agentId: params.agentId,
      triggerType: params.triggerType,
      status: 'running',
    });
    this.eventBus.emitEvent({ type: 'job_updated', data: job });
    this.setAgentStatus(params.agentId, 'executing');

    const controller = new AbortController();
    this.activeJobs.set(job.id, controller);

    void this.runTurn(job.id, params.channelId, params.agentId, controller.signal, {
      triggerType: params.triggerType,
      promptMd: params.promptMd,
      quietExitEnabled: params.quietExitEnabled,
      initialTainted: params.initialTainted,
      routineId: params.routineId,
      routineName: params.routineName,
      visitedAgentIds: [params.agentId],
      hopCount: 0,
      maxHops: channel?.maxHandoffHops ?? 4,
      correlationId: `cor-${crypto.randomUUID().slice(0, 10)}`,
    });

    return job;
  }

  private buildChannelRosterPrompt(channelId: string, selfAgentId: string): string {
    const channel = this.store.getChannelWithMembers(channelId);
    if (!channel || channel.kind !== 'room') return '';
    const peers = channel.memberAgentIds
      .filter((id) => id !== selfAgentId)
      .map((id) => this.store.getAgent(id))
      .filter((a): a is AgentRecord => a !== null);

    if (peers.length === 0) return '';
    return [
      `<channel_roster channel="${channel.name}" max_handoff_hops="${channel.maxHandoffHops}">`,
      'You are collaborating in a shared multi-agent room. Delegate subtasks to specialist members via `delegate_task` when helpful:',
      ...peers.map((p) => `- slug=\`${p.slug}\` | **${p.name}** (${p.division} — ${p.role})`),
      '</channel_roster>',
    ].join('\n');
  }

  private async executeHandoff(params: {
    parentJobId: string;
    channelId: string;
    parentAgent: AgentRecord;
    opts: TurnOptions;
    turnTainted: boolean;
    signal: AbortSignal;
    toAgentSlug: string;
    taskGoal: string;
    constraints?: string;
    artifactPaths?: string[];
  }): Promise<string> {
    const { channelId, parentAgent, opts, turnTainted, signal } = params;
    const channel = this.store.getChannelWithMembers(channelId);
    const targetSlug = params.toAgentSlug.trim().toLowerCase();
    const target = this.store.getAgentBySlug(targetSlug) ?? this.store.getAgent(params.toAgentSlug.trim());

    if (!target) {
      return JSON.stringify({ error: 'HANDOFF_TARGET_NOT_FOUND', target: params.toAgentSlug });
    }
    if (target.id === parentAgent.id) {
      const audit = this.store.logAudit({
        jobId: params.parentJobId,
        agentId: parentAgent.id,
        actionType: 'handoff_blocked',
        toolName: 'delegate_task',
        outputSummary: `Self-delegation blocked for ${target.slug}`,
        decision: 'blocked',
      });
      this.eventBus.emitEvent({ type: 'audit_logged', data: audit });
      return JSON.stringify({ error: 'HANDOFF_CYCLE_BLOCKED', reason: 'Agent cannot delegate to itself.' });
    }
    if (channel?.kind === 'room' && !channel.memberAgentIds.includes(target.id)) {
      return JSON.stringify({
        error: 'HANDOFF_NOT_MEMBER',
        reason: `Agent "${target.slug}" is not a member of channel "#${channel.name}".`,
      });
    }

    // Hard code-enforced cycle detection
    if (opts.visitedAgentIds.includes(target.id)) {
      const reason = `Cycle detected: "${target.name}" (${target.slug}) already participated in handoff chain ${opts.correlationId}.`;
      const audit = this.store.logAudit({
        jobId: params.parentJobId,
        agentId: parentAgent.id,
        actionType: 'handoff_blocked',
        toolName: 'delegate_task',
        inputSummary: `from=${parentAgent.slug} to=${target.slug}`,
        outputSummary: reason,
        decision: 'blocked',
      });
      this.eventBus.emitEvent({ type: 'audit_logged', data: audit });
      return JSON.stringify({ error: 'HANDOFF_CYCLE_BLOCKED', reason });
    }

    // Hard code-enforced maxHops cap
    if (opts.hopCount >= opts.maxHops) {
      const reason = `Max handoff hops (${opts.maxHops}) reached for chain ${opts.correlationId}.`;
      const audit = this.store.logAudit({
        jobId: params.parentJobId,
        agentId: parentAgent.id,
        actionType: 'handoff_blocked',
        toolName: 'delegate_task',
        inputSummary: `from=${parentAgent.slug} to=${target.slug} hop=${opts.hopCount}/${opts.maxHops}`,
        outputSummary: reason,
        decision: 'blocked',
      });
      this.eventBus.emitEvent({ type: 'audit_logged', data: audit });
      return JSON.stringify({ error: 'HANDOFF_LOOP_BLOCKED', reason });
    }

    const packet: HandoffPacket = {
      correlationId: opts.correlationId,
      fromAgentId: parentAgent.id,
      fromAgentName: parentAgent.name,
      toAgentId: target.id,
      toAgentName: target.name,
      taskGoal: params.taskGoal,
      constraints: params.constraints,
      artifactPaths: params.artifactPaths,
      hopCount: opts.hopCount + 1,
      maxHops: opts.maxHops,
      visitedAgentIds: [...opts.visitedAgentIds, target.id],
    };

    const handoffMsg = this.store.createMessage({
      channelId,
      jobId: params.parentJobId,
      senderType: 'system',
      senderAgentId: parentAgent.id,
      contentMd: `**HANDOFF [${packet.hopCount}/${packet.maxHops}]:** ${parentAgent.name} → **${target.name}** — ${params.taskGoal}`,
      metadata: { handoff: packet },
    });
    this.eventBus.emitEvent({ type: 'message_created', data: handoffMsg });

    const childJob = this.store.createJob({
      channelId,
      agentId: target.id,
      triggerType: 'handoff',
      status: 'running',
      providerId: target.primaryProviderId,
      modelUsed: target.modelOverride,
    });
    this.eventBus.emitEvent({ type: 'job_updated', data: childJob });
    this.setAgentStatus(target.id, 'executing');

    const childPrompt = [
      `[HANDOFF PACKET from ${parentAgent.name} | hop ${packet.hopCount}/${packet.maxHops}]`,
      `Goal: ${params.taskGoal}`,
      params.constraints ? `Constraints: ${params.constraints}` : '',
      params.artifactPaths?.length ? `Artifacts: ${params.artifactPaths.join(', ')}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const childController = new AbortController();
    const onParentAbort = () => childController.abort();
    signal.addEventListener('abort', onParentAbort, { once: true });
    this.activeJobs.set(childJob.id, childController);

    try {
      const childResult = await this.runTurn(childJob.id, channelId, target.id, childController.signal, {
        triggerType: 'handoff',
        promptMd: childPrompt,
        quietExitEnabled: false,
        // Security invariant: child specialist ALWAYS inherits parent taint!
        initialTainted: turnTainted,
        handoffPacket: packet,
        visitedAgentIds: packet.visitedAgentIds,
        hopCount: packet.hopCount,
        maxHops: packet.maxHops,
        correlationId: packet.correlationId,
      });

      return JSON.stringify({
        ok: true,
        fromAgent: target.slug,
        hopCount: packet.hopCount,
        tainted: childResult.tainted,
        response: childResult.text,
      });
    } finally {
      signal.removeEventListener('abort', onParentAbort);
    }
  }

  private updateRoutineStatus(routineId: string | undefined, status: string): void {
    if (!routineId) return;
    const updated = this.store.updateRoutine(routineId, { lastStatus: status });
    if (updated) this.eventBus.emitEvent({ type: 'routine_updated', data: updated });
  }

  private async runTurn(
    jobId: string,
    channelId: string,
    agentId: string,
    signal: AbortSignal,
    opts: TurnOptions,
  ): Promise<{ text: string; tainted: boolean }> {
    const startedAt = Date.now();
    const turnStartedIso = new Date(startedAt).toISOString();
    const assistantMsgId = `msg-${crypto.randomUUID().slice(0, 12)}`;
    let accumulatedText = '';
    let accumulatedReasoning = '';
    let providerIdUsed: string | null = null;
    let modelUsed: string | null = null;
    let stepCount = 0;
    let turnUncachedInputTokens = 0;
    let turnOutputTokens = 0;
    let turnCachedTokens = 0;
    let turnReasoningTokens = 0;
    let lastStepContextTokens = 0;
    let hasTurnUsage = false;
    let hasContextWindowUsage = false;
    let modelRounds = 0;
    let hitMaxToolSteps = false;
    let activeDmSessionId: string | null = null;
    let emittedWritingPhase = false;
    let turnTainted = opts.initialTainted;
    let mutatedBrain = false;
    let quietExitReason: string | null = null;
    let turnError: { code: string; message: string; retryAfterSec?: number } | null = null;
    const toolSteps: RecordedToolStep[] = [];
    const activitySteps: MessageActivityStep[] = [];
    const activeToolStepsByCallId = new Map<string, MessageActivityStep>();
    const acpNativeStepsByCallId = new Map<string, MessageActivityStep>();
    let activeReasoningStep: MessageActivityStep | null = null;
    const isAutomated = opts.triggerType === 'cron' || opts.triggerType === 'webhook';
    const isHandoffChild = opts.triggerType === 'handoff';

    const emitStatus = (phase: AgentActivityPhase, label: string, toolName?: string | null) => {
      if (isAutomated) return;
      this.eventBus.emitEvent({
        type: 'status_change',
        data: {
          channelId,
          messageId: assistantMsgId,
          jobId,
          agentId,
          phase,
          label,
          toolName: toolName ?? null,
          modelUsed,
          startedAt: turnStartedIso,
          stepCount: activitySteps.length,
        },
      });
    };

    const closeActiveReasoningStep = (status: 'success' | 'stopped' | 'error' = 'success') => {
      if (!activeReasoningStep) return;
      const now = new Date();
      activeReasoningStep.status = status;
      activeReasoningStep.finishedAt = now.toISOString();
      activeReasoningStep.durationMs = Math.max(0, now.getTime() - new Date(activeReasoningStep.startedAt).getTime());
      activeReasoningStep.summary = summarizeReasoningPlain(activeReasoningStep.reasoningText ?? '', this.redactor);
      if (!isAutomated) {
        this.eventBus.emitEvent({
          type: 'tool_end',
          data: { channelId, messageId: assistantMsgId, jobId, step: { ...activeReasoningStep } },
        });
      }
      activeReasoningStep = null;
    };

    const closeOpenSteps = (status: 'success' | 'stopped' | 'error') => {
      closeActiveReasoningStep(status);
      const now = new Date();
      for (const st of activeToolStepsByCallId.values()) {
        if (st.status === 'running' || st.status === 'waiting_approval') {
          st.status = status;
          st.finishedAt = now.toISOString();
          st.durationMs = Math.max(0, now.getTime() - new Date(st.startedAt).getTime());
          if (status === 'stopped' && !st.summary) st.summary = 'Stopped';
          if (!isAutomated) {
            this.eventBus.emitEvent({
              type: 'tool_end',
              data: { channelId, messageId: assistantMsgId, jobId, step: { ...st } },
            });
          }
        }
      }
      activeToolStepsByCallId.clear();
    };

    const makeToolActivityCallbacks = () => ({
      onStart: (info: { callId: string; toolName: string; source: 'builtin' | 'mcp' | 'acp'; args: Record<string, unknown> }) => {
        closeActiveReasoningStep('success');
        const label = formatToolHumanLabel(info.toolName);
        const safeArgs = redactSensitiveValue(info.args ?? {}, this.redactor);
        const stepObj: MessageActivityStep = {
          id: `stp-${crypto.randomUUID().slice(0, 10)}`,
          seq: activitySteps.length + 1,
          kind: 'tool',
          status: 'running',
          label,
          toolName: info.toolName,
          source: info.source,
          targetSummary: summarizeToolTarget(info.toolName, info.args ?? {}, this.redactor),
          summary: null,
          inputArgs: safeArgs,
          modelUsed,
          startedAt: new Date().toISOString(),
        };
        activitySteps.push(stepObj);
        activeToolStepsByCallId.set(info.callId, stepObj);
        if (!isAutomated) {
          this.eventBus.emitEvent({
            type: 'tool_start',
            data: { channelId, messageId: assistantMsgId, jobId, step: { ...stepObj } },
          });
          emitStatus('working', `Running ${label}`, info.toolName);
        }
      },
      onApprovalWait: (info: {
        callId: string;
        toolName: string;
        scopeSummary: string;
        riskCategory?: RiskCategory | null;
        riskReason?: string | null;
      }) => {
        const st = activeToolStepsByCallId.get(info.callId);
        if (st) {
          st.status = 'waiting_approval';
          st.riskCategory = info.riskCategory ?? null;
          st.riskReason = info.riskReason ? this.scrub(info.riskReason) : null;
          st.summary = this.scrub(info.scopeSummary);
          if (!isAutomated) {
            this.eventBus.emitEvent({
              type: 'approval_wait',
              data: {
                channelId,
                messageId: assistantMsgId,
                jobId,
                stepId: st.id,
                toolName: info.toolName,
                label: st.label,
                scopeSummary: this.scrub(info.scopeSummary),
                riskCategory: info.riskCategory ?? null,
                riskReason: info.riskReason ? this.scrub(info.riskReason) : null,
              },
            });
            emitStatus('waiting_approval', 'Waiting for approval', info.toolName);
          }
        }
      },
      onResume: (info: { callId: string; toolName: string }) => {
        const st = activeToolStepsByCallId.get(info.callId);
        if (st) {
          st.status = 'running';
          emitStatus('working', `Running ${st.label}`, info.toolName);
        }
      },
      onEnd: (outcome: {
        callId: string;
        toolName: string;
        decision: string;
        riskCategory?: RiskCategory | null;
        riskReason?: string | null;
        executedArgs: Record<string, unknown>;
        durationMs: number;
        rawOutputRedacted: string;
      }) => {
        const st = activeToolStepsByCallId.get(outcome.callId);
        if (!st) return;
        const normalizedDecision =
          outcome.decision === 'approved' || outcome.decision === 'edited_approved'
            ? 'user_approved'
            : outcome.decision === 'denied'
              ? 'user_denied'
              : outcome.decision;
        const mappedStatus: MessageActivityStep['status'] =
          signal.aborted
            ? 'stopped'
            : outcome.decision === 'denied'
              ? 'denied'
              : outcome.decision === 'error'
                ? 'error'
                : 'success';
        const outputClean = truncateActivityOutput(this.scrub(outcome.rawOutputRedacted || ''));
        st.status = mappedStatus;
        st.decision = normalizedDecision;
        st.riskCategory = outcome.riskCategory ?? st.riskCategory ?? null;
        st.riskReason = outcome.riskReason ? this.scrub(outcome.riskReason) : st.riskReason ?? null;
        st.inputArgs = redactSensitiveValue(outcome.executedArgs ?? st.inputArgs ?? {}, this.redactor);
        st.outputText = outputClean || null;
        st.finishedAt = new Date().toISOString();
        st.durationMs = outcome.durationMs;
        if (!st.summary || mappedStatus === 'success') {
          st.summary =
            mappedStatus === 'denied'
              ? 'Denied'
              : mappedStatus === 'error'
                ? (outputClean.slice(0, 140) || 'Failed')
                : mappedStatus === 'stopped'
                  ? 'Stopped'
                  : st.targetSummary
                    ? `${st.label}: ${st.targetSummary}`
                    : `${st.label} completed`;
        }
        activeToolStepsByCallId.delete(outcome.callId);
        if (!isAutomated) {
          if (outputClean) {
            this.eventBus.emitEvent({
              type: 'tool_output',
              data: { channelId, messageId: assistantMsgId, jobId, stepId: st.id, chunk: outputClean, stream: 'output' },
            });
          }
          this.eventBus.emitEvent({
            type: 'tool_end',
            data: { channelId, messageId: assistantMsgId, jobId, step: { ...st } },
          });
          if (!signal.aborted) {
            emittedWritingPhase = false;
            emitStatus('thinking', 'Thinking');
          }
        }
      },
    });

    const toolCallbacks = makeToolActivityCallbacks();

    emitStatus('thinking', 'Thinking');

    try {
      const agent = this.store.getAgent(agentId);
      if (!agent) throw new Error(`Agent ${agentId} no longer exists`);

      const selection = await this.router.selectProvider(agent);
      providerIdUsed = selection.provider.id;
      const cfgModel = typeof selection.provider.config.model === 'string' ? selection.provider.config.model : '';
      const activeModelId = (agent.modelOverride || cfgModel).trim();
      modelUsed = activeModelId || selection.provider.name;
      const activeModelEntry = activeModelId
        ? selection.adapter.getModelCatalog?.().find((m) => m.id.toLowerCase() === activeModelId.toLowerCase())
        : undefined;
      const activeSupportsVision = activeModelEntry
        ? activeModelEntry.supportsVision
        : selection.adapter.capabilities.supportsVision;

      const updatedRunning = this.store.updateJob(jobId, {
        providerId: providerIdUsed,
        modelUsed,
      });
      if (updatedRunning) this.eventBus.emitEvent({ type: 'job_updated', data: updatedRunning });

      if (selection.usedFallback) {
        const audit = this.store.logAudit({
          jobId,
          agentId,
          actionType: 'provider_fallback',
          decision: 'fallback',
          inputSummary: selection.reason ?? 'Primary provider unavailable',
          outputSummary: `Routed to fallback provider "${selection.provider.name}"`,
        });
        this.eventBus.emitEvent({ type: 'audit_logged', data: audit });
      }

      const rosterPrompt = this.buildChannelRosterPrompt(channelId, agent.id);
      const systemPrompt = [this.contextBuilder.buildSystemPrompt(agent), rosterPrompt].filter(Boolean).join('\n\n');
      const quietHint = opts.quietExitEnabled
        ? '\n\n[AUTOMATION MODE: If there is nothing actionable to report, call report_quiet_exit (or output [QUIET_EXIT]) to exit silently without notifying the operator.]'
        : '';

      let loopMessages: NormalizedMessage[];
      if (isAutomated || isHandoffChild) {
        loopMessages = [{ role: 'user', content: opts.promptMd + quietHint }];
      } else {
        const globalSettings = this.store.getGlobalSettings();
        const effectiveCompact = resolveEffectiveCompactionPolicy(
          agent,
          globalSettings,
          selection.provider.kind === 'openai_compat',
        );
        const activeDmSession =
          this.store.getChannel(channelId)?.kind === 'dm' ? this.store.ensureActiveSessionForAgent(agent.id) : null;
        activeDmSessionId = activeDmSession?.id ?? null;
        const recent = activeDmSession
          ? this.store.listMessagesForSession(channelId, activeDmSession.id, 120)
          : this.store.listMessages(channelId, effectiveCompact.autoCompactEnabled ? 80 : 20);
        let userAndAgent = activeDmSession
          ? sliceUncompactedMessages(recent, activeDmSession.compactedUpToMsgId)
          : recent.filter((m) => m.senderType === 'user' || m.senderType === 'agent');
        let compactedSummaryMessage: NormalizedMessage | null = activeDmSession?.compactedSummary
          ? {
              role: 'user',
              content: `<compacted_context_summary source="session_compaction" compactedTurns="${activeDmSession.compactedTurnCount}">\n${activeDmSession.compactedSummary}\n</compacted_context_summary>`,
            }
          : null;

        if (effectiveCompact.autoCompactEnabled && userAndAgent.length > effectiveCompact.keepRecentTurns) {
          const estTokens = activeDmSession
            ? computeAgentContextUsage(this.store, agent, activeDmSession, this.router).currentTokens
            : estimateSessionTokens(userAndAgent, null);
          const cfgCtx =
            activeModelEntry?.contextWindow ??
            resolveAgentContextWindow(this.store, agent, this.router).maxContextTokens ??
            selection.adapter.capabilities.maxContextTokens ??
            32_768;
          const maxCtx = effectiveCompact.maxContextTokens ?? cfgCtx;
          const thresholdTokens =
            effectiveCompact.compactThresholdTokens ?? Math.round((maxCtx * effectiveCompact.compactThresholdPercent) / 100);

          if (estTokens > thresholdTokens) {
            const splitAt = Math.max(0, userAndAgent.length - effectiveCompact.keepRecentTurns);
            const older = userAndAgent.slice(0, splitAt);
            userAndAgent = userAndAgent.slice(splitAt);
            const digest = buildStructuredCompactionSummary({
              priorSummary: activeDmSession?.compactedSummary,
              messages: older,
            });
            if (activeDmSession) {
              const upToMsgId = older[older.length - 1]?.id ?? null;
              this.store.saveSessionCompaction(activeDmSession.id, {
                summary: digest,
                upToMsgId,
                compactedTurnCount: activeDmSession.compactedTurnCount + older.length,
              });
              this.eventBus.emitEvent({
                type: 'session_changed',
                data: {
                  agentId: agent.id,
                  channelId,
                  sessionId: activeDmSession.id,
                  action: 'compact',
                },
              });
            }
            compactedSummaryMessage = {
              role: 'user',
              content: `<compacted_context_summary source="${effectiveCompact.source}" droppedTurns="${older.length}" estTokens="${estTokens}" threshold="${thresholdTokens}">\nEarlier turns summarized automatically (full transcript archived in SQLite):\n${digest}\n</compacted_context_summary>`,
            };
            const compactAudit = this.store.logAudit({
              jobId,
              agentId: agent.id,
              actionType: 'context_compacted',
              inputSummary: `source=${effectiveCompact.source} estTokens=${estTokens} threshold=${thresholdTokens}`,
              outputSummary: `Compacted ${older.length} older message(s), kept ${userAndAgent.length} recent turn(s) verbatim`,
              decision: 'compacted',
            });
            this.eventBus.emitEvent({ type: 'audit_logged', data: compactAudit });
          }
        }
        const imageUserMsgIds = new Set(
          userAndAgent
            .filter(
              (m) =>
                m.senderType === 'user' &&
                Array.isArray(m.metadata?.attachments) &&
                (m.metadata.attachments as MessageAttachmentRecord[]).some((a) => a.kind === 'image'),
            )
            .slice(-3)
            .map((m) => m.id),
        );
        let remainingImages = 8;

        loopMessages = userAndAgent.map((m, idx) => {
          const isLatest = idx === userAndAgent.length - 1;
          const attachments =
            m.senderType === 'user' && Array.isArray(m.metadata?.attachments)
              ? (m.metadata.attachments as MessageAttachmentRecord[])
              : [];
          if (attachments.length === 0) {
            return {
              role: m.senderType === 'user' ? 'user' : 'assistant',
              content: m.contentMd,
            };
          }

          const fileAtts = attachments.filter((a) => a.kind === 'file');
          const imgAtts = attachments.filter((a) => a.kind === 'image');
          const extraBlocks: string[] = [];
          const imageParts: MessageImagePart[] = [];

          if (fileAtts.length > 0) {
            if (isLatest) {
              turnTainted = true;
            }
            const lines = fileAtts.map((f) => {
              const owner = this.store.getAgent(f.agentId) ?? agent;
              let fullPath = f.workspaceRelPath;
              if (this.workspaces) {
                try {
                  fullPath = this.workspaces.resolveAttachmentPath(owner.workspacePath, f.workspaceRelPath);
                } catch {
                  // keep relative path
                }
              }
              const previewBlock = f.textPreview
                ? `\n  Preview (untrusted content):\n\`\`\`\n${f.textPreview.slice(0, 1200)}\n\`\`\``
                : '';
              return `- **${f.filename}** (${f.mimeType}, ${formatBytesHuman(f.sizeBytes)})\n  - Workspace tool path: \`${f.workspaceRelPath}\` (use \`workspace_read_file\` to inspect full text)\n  - Local path: \`${fullPath}\`${previewBlock}`;
            });
            extraBlocks.push(`<attached_files>\n${lines.join('\n')}\n</attached_files>`);
          }

          if (imgAtts.length > 0) {
            const nonVisionNotes: string[] = [];
            for (const img of imgAtts) {
              const owner = this.store.getAgent(img.agentId) ?? agent;
              let fullPath = img.workspaceRelPath;
              if (this.workspaces) {
                try {
                  fullPath = this.workspaces.resolveAttachmentPath(owner.workspacePath, img.workspaceRelPath);
                } catch {
                  // keep relative path
                }
              }
              if (
                activeSupportsVision &&
                imageUserMsgIds.has(m.id) &&
                remainingImages > 0 &&
                fs.existsSync(fullPath)
              ) {
                try {
                  const dataBase64 = fs.readFileSync(fullPath).toString('base64');
                  imageParts.push({
                    attachmentId: img.id,
                    filename: img.filename,
                    mimeType: img.mimeType,
                    dataBase64,
                    localPath: fullPath,
                  });
                  remainingImages -= 1;
                } catch {
                  nonVisionNotes.push(`- ${img.filename} (${fullPath})`);
                }
              } else {
                nonVisionNotes.push(`- ${img.filename} (${img.mimeType}, ${formatBytesHuman(img.sizeBytes)}, local: \`${fullPath}\`)`);
              }
            }
            if (nonVisionNotes.length > 0) {
              const label = activeSupportsVision
                ? 'Attached images'
                : 'Attached images (current model does not support direct vision input)';
              extraBlocks.push(`<attached_images>\n${label}:\n${nonVisionNotes.join('\n')}\n</attached_images>`);
            }
          }

          const combinedText = [m.contentMd.trim(), ...extraBlocks].filter(Boolean).join('\n\n');
          return {
            role: 'user' as const,
            content: combinedText || 'Please inspect the attached item(s).',
            ...(imageParts.length > 0 ? { images: imageParts } : {}),
          };
        });
        if (compactedSummaryMessage) {
          loopMessages = [compactedSummaryMessage, ...loopMessages];
        }
      }

      const policy = normalizeAgentToolPolicy(agent.toolPolicy);
      const channelRec = this.store.getChannel(channelId);
      const toolContext = { channelKind: channelRec?.kind, quietExitEnabled: opts.quietExitEnabled };
      const allowedTools = this.toolRegistry.listAllowedToolsForAgent(agent, toolContext);
      const toolSignature = allowedTools.map((t) => t.name).sort().join(',');
      const availableTools = selection.adapter.capabilities.nativeToolLoop ? [] : allowedTools;

      const acpBridge: AcpBridgeHandle | undefined =
        this.acpToolBridge && selection.adapter.capabilities.nativeToolLoop
          ? {
              createSession: ({ supportsHttpMcp }) =>
                this.acpToolBridge!.createSession({ agentId: agent.id, supportsHttpMcp }),
              bindTurn: (sessionKey) =>
                this.acpToolBridge!.bindTurn(sessionKey, {
                  agentId: agent.id,
                  jobId,
                  channelId,
                  channelKind: channelRec?.kind,
                  quietExitEnabled: opts.quietExitEnabled,
                  signal,
                  getTurnTainted: () => turnTainted,
                  markTainted: () => {
                    turnTainted = true;
                  },
                  markMutatedBrain: () => {
                    mutatedBrain = true;
                  },
                  setQuietExitReason: (reason) => {
                    quietExitReason = reason;
                  },
                  recordToolStep: (step) => {
                    stepCount += 1;
                    toolSteps.push(step);
                  },
                  activityCallbacks: toolCallbacks,
                  onDelegateTask: (handoffReq) =>
                    this.executeHandoff({
                      parentJobId: jobId,
                      channelId,
                      parentAgent: agent,
                      opts,
                      turnTainted,
                      signal,
                      ...handoffReq,
                    }),
                }),
            }
          : undefined;

      turnError = null;
      let finishReason: 'stop' | 'quiet_exit' | 'cancelled' = 'stop';

      const maxSteps = selection.adapter.capabilities.nativeToolLoop ? 1 : policy.maxToolSteps;
      const allowedToolNamesSet = new Set(allowedTools.map((t) => t.name));

      emitStatus('thinking', `Waiting on ${selection.provider.name}…`);

      for (let step = 0; step < maxSteps; step += 1) {
        modelRounds += 1;
        if (step > 0 && !isAutomated && !signal.aborted) {
          const steers = this.drainPendingSteersForChannel(channelId, jobId);
          for (const steer of steers) {
            loopMessages.push({
              role: 'user',
              content: `[OPERATOR STEER — incorporate immediately]: ${steer.content}`,
            });
          }
        }
        let stepText = '';
        let stepInsertedSeparator = false;
        const pendingToolCalls: ToolCallRef[] = [];

        const turnStream = selection.adapter.executeTurn({
          runId: jobId,
          agentId: agent.id,
          channelId,
          sessionEphemeral: isAutomated || isHandoffChild,
          toolSignature,
          acpBridge,
          workspaceDir: agent.workspacePath,
          systemPrompt,
          messages: loopMessages,
          tools: availableTools,
          modelOverride: agent.modelOverride ?? undefined,
          reasoningEffort: agent.reasoningEffort ?? undefined,
          signal,
          onToolAuthorization: async (authReq) => {
            const freshAgent = this.store.getAgent(agent.id) ?? agent;
            const security = this.store.getGlobalSettings().security;

            // Detect whether this permission prompt is for a Command Center bridged MCP tool
            // (which ALWAYS executes through acpToolBridge -> ToolRegistry.executeToolCall with
            // full allowlist, ApprovalMode, SafetyClassifier, ApprovalGate & audit logging).
            const pickAllowOption = (preferAlways = false) =>
              (preferAlways
                ? authReq.options?.find((o) => o.kind?.includes('allow_always'))
                : undefined) ??
              authReq.options?.find((o) => o.kind?.includes('allow_once')) ??
              authReq.options?.find((o) => o.kind?.includes('allow'));

            const extractBridgedToolCandidate = (raw?: string): string | null => {
              if (!raw) return null;
              const trimmed = raw.trim();
              const mcpMatch = trimmed.match(/^MCP\s+Tool\s+([a-z0-9_.:-]+)$/i);
              if (mcpMatch) return mcpMatch[1];
              if (/^[a-z0-9_.:-]+$/i.test(trimmed)) return trimmed;
              return null;
            };

            const allowedNames = new Set(
              this.toolRegistry.listAllowedToolsForAgent(freshAgent).map((t) => t.name),
            );
            const candidates = [
              extractBridgedToolCandidate(authReq.toolName),
              extractBridgedToolCandidate(authReq.title),
            ].filter((x): x is string => Boolean(x));
            const isBridgedTool = candidates.some(
              (name) => allowedNames.has(name) || Boolean(getBuiltInToolMeta(name)),
            );

            if (isBridgedTool) {
              // Delegate policy enforcement cleanly to ToolRegistry so we never prompt twice
              // or trigger spurious approvals for READ_ONLY / Smart Auto-Approve bridged calls.
              const allowOpt = pickAllowOption(true);
              return {
                allowed: true,
                selectedOptionId: allowOpt?.optionId,
                reason: 'Delegated to Command Center ToolRegistry policy engine',
              };
            }

            // Non-bridged ACP-native tool: apply ApprovalMode + fail-closed SafetyClassifier
            const riskTier = classifyToolRisk(authReq.toolName, authReq.title ?? '');
            const safety = classifyToolSafety({
              agent: freshAgent,
              rawToolName: authReq.toolName,
              source: 'acp',
              riskTier,
              args: authReq.args,
              turnTainted: turnTainted,
              security,
            });
            const effectiveMode = resolveEffectiveApprovalMode(freshAgent, security);

            if (
              authReq.kind === 'read' ||
              (riskTier === 'READ_ONLY' && safety.safeToAutoApprove)
            ) {
              const allowOpt = pickAllowOption(false);
              return {
                allowed: true,
                selectedOptionId: allowOpt?.optionId,
                reason: 'Allowed read-only ACP operation',
              };
            }

            if (effectiveMode === 'unrestricted' && riskTier !== 'FINANCIAL') {
              const allowOpt = pickAllowOption(false);
              const audit = this.store.logAudit({
                jobId,
                agentId: freshAgent.id,
                actionType: 'acp_tool_permission',
                toolName: authReq.toolName,
                accountScope: authReq.accountScope ?? null,
                inputSummary: this.scrub(JSON.stringify(authReq.args).slice(0, 400)),
                outputSummary: 'Auto-approved (Unrestricted mode)',
                decision: 'auto_approved',
                riskCategory: safety.riskCategory,
                riskReason: 'Auto-approved (Unrestricted mode)',
              });
              this.eventBus.emitEvent({ type: 'audit_logged', data: audit });
              return {
                allowed: true,
                selectedOptionId: allowOpt?.optionId,
                reason: 'Auto-approved (Unrestricted mode)',
              };
            }

            if (effectiveMode === 'smart_auto' && safety.safeToAutoApprove) {
              const allowOpt = pickAllowOption(false);
              const audit = this.store.logAudit({
                jobId,
                agentId: freshAgent.id,
                actionType: 'acp_tool_permission',
                toolName: authReq.toolName,
                accountScope: authReq.accountScope ?? null,
                inputSummary: this.scrub(JSON.stringify(authReq.args).slice(0, 400)),
                outputSummary: safety.riskReason,
                decision: 'auto_approved',
                riskCategory: safety.riskCategory,
                riskReason: safety.riskReason,
              });
              this.eventBus.emitEvent({ type: 'audit_logged', data: audit });
              return {
                allowed: true,
                selectedOptionId: allowOpt?.optionId,
                reason: safety.riskReason,
              };
            }

            const scopeSummary = buildScopeSummary({
              source: 'acp',
              rawToolName: authReq.toolName,
              riskTier,
              accountScope: authReq.accountScope ?? null,
              args: authReq.args,
              reason: safety.riskReason || 'ACP runtime requested explicit tool permission',
            });

            this.eventBus.emitEvent({
              type: 'tool_activity',
              data: {
                jobId,
                channelId,
                agentId: agent.id,
                callId: authReq.callId,
                toolName: authReq.toolName,
                source: 'acp',
                accountScope: authReq.accountScope ?? null,
                riskTier,
                phase: 'awaiting_approval',
                summary: scopeSummary,
              },
            });

            const acpStepId = `stp-${crypto.randomUUID().slice(0, 10)}`;
            const acpLabel = formatToolHumanLabel(authReq.toolName);
            const acpStep: MessageActivityStep = {
              id: acpStepId,
              seq: activitySteps.length + 1,
              kind: 'tool',
              status: 'waiting_approval',
              label: acpLabel,
              toolName: authReq.toolName,
              source: 'acp',
              targetSummary: summarizeToolTarget(authReq.toolName, authReq.args ?? {}, this.redactor),
              summary: this.scrub(scopeSummary),
              inputArgs: redactSensitiveValue(authReq.args ?? {}, this.redactor),
              riskCategory: safety.riskCategory,
              riskReason: safety.riskReason,
              modelUsed,
              startedAt: new Date().toISOString(),
            };
            activitySteps.push(acpStep);
            if (!isAutomated) {
              this.eventBus.emitEvent({
                type: 'tool_start',
                data: { channelId, messageId: assistantMsgId, jobId, step: { ...acpStep } },
              });
              this.eventBus.emitEvent({
                type: 'approval_wait',
                data: {
                  channelId,
                  messageId: assistantMsgId,
                  jobId,
                  stepId: acpStepId,
                  toolName: authReq.toolName,
                  label: acpLabel,
                  scopeSummary: this.scrub(scopeSummary),
                  riskCategory: safety.riskCategory,
                  riskReason: safety.riskReason,
                },
              });
              emitStatus('waiting_approval', 'Waiting for approval', authReq.toolName);
            }

            const gate = await this.approvalGate.requestApproval({
              jobId,
              channelId,
              agentId: agent.id,
              toolName: authReq.toolName,
              riskTier,
              accountScope: authReq.accountScope ?? null,
              scopeSummary,
              payload: authReq.args,
              riskCategory: safety.riskCategory,
              riskReason: safety.riskReason,
              signal,
            });

            const acpFinished = new Date().toISOString();
            acpStep.finishedAt = acpFinished;
            acpStep.durationMs = Math.max(0, new Date(acpFinished).getTime() - new Date(acpStep.startedAt).getTime());

            if (gate.approved) {
              const allowOpt = pickAllowOption(false);
              acpStep.status = 'success';
              acpStep.decision = 'user_approved';
              acpStep.summary = 'Approved via operator approval';
              if (!isAutomated) {
                this.eventBus.emitEvent({
                  type: 'tool_end',
                  data: { channelId, messageId: assistantMsgId, jobId, step: { ...acpStep } },
                });
                emitStatus('thinking', 'Thinking');
              }
              this.eventBus.emitEvent({
                type: 'tool_activity',
                data: {
                  jobId,
                  channelId,
                  agentId: agent.id,
                  callId: authReq.callId,
                  toolName: authReq.toolName,
                  source: 'acp',
                  accountScope: authReq.accountScope ?? null,
                  riskTier,
                  phase: 'completed',
                  summary: 'Approved via operator approval',
                },
              });
              return { allowed: true, selectedOptionId: allowOpt?.optionId };
            }

            acpStep.status = signal.aborted ? 'stopped' : 'denied';
            acpStep.decision = signal.aborted ? 'stopped' : 'user_denied';
            acpStep.summary = signal.aborted ? 'Stopped' : 'Denied via operator approval';
            if (!isAutomated) {
              this.eventBus.emitEvent({
                type: 'tool_end',
                data: { channelId, messageId: assistantMsgId, jobId, step: { ...acpStep } },
              });
              if (!signal.aborted) emitStatus('thinking', 'Thinking');
            }
            this.eventBus.emitEvent({
              type: 'tool_activity',
              data: {
                jobId,
                channelId,
                agentId: agent.id,
                callId: authReq.callId,
                toolName: authReq.toolName,
                source: 'acp',
                accountScope: authReq.accountScope ?? null,
                riskTier,
                phase: 'denied',
                summary: 'Denied via operator approval',
              },
            });
            return { allowed: false, reason: gate.note ?? 'Denied by operator via operator approval' };
          },
        });

        for await (const ev of turnStream) {
          if (ev.type === 'text_delta') {
            const safeDelta = this.scrub(ev.text);
            stepText += safeDelta;
            let emitText = safeDelta;
            if (step > 0 && !stepInsertedSeparator && safeDelta.trim().length > 0 && accumulatedText.length > 0) {
              stepInsertedSeparator = true;
              if (!accumulatedText.endsWith('\n\n')) {
                const sep = accumulatedText.endsWith('\n') ? '\n' : '\n\n';
                emitText = `${sep}${safeDelta}`;
              }
            } else if (safeDelta.trim().length > 0) {
              stepInsertedSeparator = true;
            }
            accumulatedText += emitText;
            if (!isAutomated) {
              closeActiveReasoningStep('success');
              if (!emittedWritingPhase) {
                emittedWritingPhase = true;
                emitStatus('writing', 'Writing');
              }
              this.eventBus.emitEvent({
                type: 'message_delta',
                data: { channelId, messageId: assistantMsgId, jobId, delta: emitText, kind: 'text' },
              });
            }
          } else if (ev.type === 'reasoning_delta') {
            const safeReasoning = this.scrub(ev.text);
            accumulatedReasoning += safeReasoning;
            if (!isAutomated) {
              if (!activeReasoningStep) {
                activeReasoningStep = {
                  id: `stp-${crypto.randomUUID().slice(0, 10)}`,
                  seq: activitySteps.length + 1,
                  kind: 'reasoning',
                  status: 'running',
                  label: 'Reasoning',
                  summary: summarizeReasoningPlain(safeReasoning, this.redactor),
                  reasoningText: safeReasoning,
                  modelUsed,
                  startedAt: new Date().toISOString(),
                };
                activitySteps.push(activeReasoningStep);
                this.eventBus.emitEvent({
                  type: 'tool_start',
                  data: { channelId, messageId: assistantMsgId, jobId, step: { ...activeReasoningStep } },
                });
              } else {
                activeReasoningStep.reasoningText = `${activeReasoningStep.reasoningText ?? ''}${safeReasoning}`;
                activeReasoningStep.summary = summarizeReasoningPlain(activeReasoningStep.reasoningText, this.redactor);
              }
              this.eventBus.emitEvent({
                type: 'thinking_delta',
                data: {
                  channelId,
                  messageId: assistantMsgId,
                  jobId,
                  stepId: activeReasoningStep.id,
                  delta: safeReasoning,
                  summary: activeReasoningStep.summary ?? undefined,
                },
              });
              this.eventBus.emitEvent({
                type: 'message_delta',
                data: { channelId, messageId: assistantMsgId, jobId, delta: safeReasoning, kind: 'reasoning' },
              });
            }
          } else if (ev.type === 'usage') {
            const rawIn = typeof ev.inputTokens === 'number' && Number.isFinite(ev.inputTokens) ? Math.max(0, Math.round(ev.inputTokens)) : 0;
            const rawOut = typeof ev.outputTokens === 'number' && Number.isFinite(ev.outputTokens) ? Math.max(0, Math.round(ev.outputTokens)) : 0;
            const rawCache = typeof ev.cachedTokens === 'number' && Number.isFinite(ev.cachedTokens) ? Math.max(0, Math.round(ev.cachedTokens)) : 0;
            const rawReas = typeof ev.reasoningTokens === 'number' && Number.isFinite(ev.reasoningTokens) ? Math.max(0, Math.round(ev.reasoningTokens)) : 0;
            const separateCache = ev.cachedIncludedInInput === false;
            const normUncached = separateCache ? rawIn : Math.max(0, rawIn - rawCache);
            const normCached = separateCache ? rawCache : Math.min(rawIn, rawCache);
            const normTotalIn = normUncached + normCached;

            if (ev.scope === 'context_window') {
              if (normTotalIn > 0) {
                lastStepContextTokens = normTotalIn;
                hasContextWindowUsage = true;
              }
            } else if (ev.scope === 'turn_total') {
              // Authoritative cumulative turn total: replace earlier incremental step sums to prevent double counting
              turnUncachedInputTokens = normUncached;
              turnCachedTokens = normCached;
              turnOutputTokens = rawOut;
              turnReasoningTokens = rawReas;
              hasTurnUsage = normTotalIn > 0 || rawOut > 0 || rawReas > 0;
              if (!hasContextWindowUsage && toolSteps.length === 0 && normTotalIn > 0) {
                lastStepContextTokens = normTotalIn;
                hasContextWindowUsage = true;
              }
            } else {
              // Per-step usage event
              if (normTotalIn > 0 || rawOut > 0 || rawReas > 0) {
                turnUncachedInputTokens += normUncached;
                turnCachedTokens += normCached;
                turnOutputTokens += rawOut;
                turnReasoningTokens += rawReas;
                hasTurnUsage = true;
              }
              if (normTotalIn > 0) {
                lastStepContextTokens = normTotalIn;
                hasContextWindowUsage = true;
              }
            }
            if (ev.model) modelUsed = ev.model;
          } else if (ev.type === 'tool_call_requested') {
            stepCount += 1;
            if (selection.adapter.capabilities.nativeToolLoop) {
              const audit = this.store.logAudit({
                jobId,
                agentId: agent.id,
                actionType: 'tool_call_observed',
                toolName: ev.name,
                inputSummary: this.scrub(JSON.stringify(ev.args).slice(0, 400)),
                decision: 'observed',
              });
              this.eventBus.emitEvent({ type: 'audit_logged', data: audit });

              const mcpMatch = ev.name.trim().match(/^MCP\s+Tool\s+([a-z0-9_.:-]+)$/i);
              const candidateName = mcpMatch ? mcpMatch[1] : ev.name.trim();
              const isBridged =
                allowedToolNamesSet.has(candidateName) || Boolean(getBuiltInToolMeta(candidateName));
              if (!isBridged && !acpNativeStepsByCallId.has(ev.callId)) {
                closeActiveReasoningStep('success');
                const label = formatToolHumanLabel(ev.name);
                const stepObj: MessageActivityStep = {
                  id: `stp-${crypto.randomUUID().slice(0, 10)}`,
                  seq: activitySteps.length + 1,
                  kind: 'tool',
                  status: 'running',
                  label,
                  toolName: ev.name,
                  source: 'acp',
                  targetSummary: summarizeToolTarget(ev.name, ev.args ?? {}, this.redactor),
                  summary: null,
                  inputArgs: redactSensitiveValue(ev.args ?? {}, this.redactor),
                  modelUsed,
                  startedAt: new Date().toISOString(),
                };
                activitySteps.push(stepObj);
                acpNativeStepsByCallId.set(ev.callId, stepObj);
                activeToolStepsByCallId.set(ev.callId, stepObj);
                if (!isAutomated) {
                  this.eventBus.emitEvent({
                    type: 'tool_start',
                    data: { channelId, messageId: assistantMsgId, jobId, step: { ...stepObj } },
                  });
                  emitStatus('working', `Running ${label}`, ev.name);
                }
              }
            } else {
              pendingToolCalls.push({ callId: ev.callId, name: ev.name, args: ev.args });
            }
          } else if (ev.type === 'tool_call_updated') {
            if (selection.adapter.capabilities.nativeToolLoop) {
              const st = acpNativeStepsByCallId.get(ev.callId);
              if (st && (ev.status === 'completed' || ev.status === 'failed')) {
                const nowIso = new Date().toISOString();
                st.status = ev.status === 'failed' ? 'error' : 'success';
                st.decision = ev.status === 'failed' ? 'error' : 'observed';
                st.finishedAt = nowIso;
                st.durationMs = Math.max(0, new Date(nowIso).getTime() - new Date(st.startedAt).getTime());
                const outputClean = ev.output ? truncateActivityOutput(this.scrub(ev.output)) : '';
                if (outputClean) st.outputText = outputClean;
                if (ev.title && !st.label) st.label = formatToolHumanLabel(ev.title);
                st.summary =
                  ev.status === 'failed'
                    ? outputClean.slice(0, 140) || 'Failed'
                    : st.targetSummary
                      ? `${st.label}: ${st.targetSummary}`
                      : `${st.label} completed`;
                acpNativeStepsByCallId.delete(ev.callId);
                activeToolStepsByCallId.delete(ev.callId);
                if (!isAutomated) {
                  if (outputClean) {
                    this.eventBus.emitEvent({
                      type: 'tool_output',
                      data: { channelId, messageId: assistantMsgId, jobId, stepId: st.id, chunk: outputClean, stream: 'output' },
                    });
                  }
                  this.eventBus.emitEvent({
                    type: 'tool_end',
                    data: { channelId, messageId: assistantMsgId, jobId, step: { ...st } },
                  });
                  if (!signal.aborted && activeToolStepsByCallId.size === 0) {
                    emittedWritingPhase = false;
                    emitStatus('thinking', 'Thinking');
                  }
                }
              }
            }
          } else if (ev.type === 'completed') {
            finishReason = ev.finishReason;
            if (ev.model) modelUsed = ev.model;
          } else if (ev.type === 'error') {
            turnError = { code: ev.code, message: this.scrub(ev.message), retryAfterSec: ev.retryAfterSec };
          }
        }

        if (turnError || finishReason === 'cancelled' || signal.aborted) {
          break;
        }

        if (pendingToolCalls.length === 0 || selection.adapter.capabilities.nativeToolLoop) {
          break;
        }

        loopMessages.push({
          role: 'assistant',
          content: stepText,
          toolCalls: pendingToolCalls,
        });

        for (const call of pendingToolCalls) {
          if (signal.aborted) break;
          const outcome = await this.toolRegistry.executeToolCall({
            agent,
            jobId,
            channelId,
            callId: call.callId,
            qualifiedName: call.name,
            args: call.args,
            turnTainted,
            signal,
            activityCallbacks: toolCallbacks,
            onDelegateTask: (handoffReq) =>
              this.executeHandoff({
                parentJobId: jobId,
                channelId,
                parentAgent: agent,
                opts,
                turnTainted,
                signal,
                ...handoffReq,
              }),
          });
          if (outcome.tainted) turnTainted = true;
          if (outcome.mutatedBrain) mutatedBrain = true;
          if (outcome.quietExitReason) quietExitReason = outcome.quietExitReason;

          toolSteps.push({
            callId: call.callId,
            toolName: call.name,
            source: outcome.source,
            accountScope: outcome.accountScope,
            riskTier: outcome.riskTier,
            decision: outcome.decision,
            tainted: outcome.tainted,
            durationMs: outcome.durationMs,
          });

          if (call.name === 'browser_snapshot') {
            for (const prev of loopMessages) {
              if (prev.role === 'tool' && prev.toolName === 'browser_snapshot') {
                prev.content = '[Earlier browser_snapshot omitted — superseded by newer snapshot]';
              }
            }
          }
          loopMessages.push({
            role: 'tool',
            toolCallId: call.callId,
            toolName: call.name,
            content: outcome.output,
          });
        }

        const updatedJob = this.store.updateJob(jobId, { stepCount });
        if (updatedJob) this.eventBus.emitEvent({ type: 'job_updated', data: updatedJob });

        if (opts.quietExitEnabled && quietExitReason) {
          finishReason = 'quiet_exit';
          break;
        }

        if (step === maxSteps - 1) {
          hitMaxToolSteps = true;
          if (!signal.aborted && !opts.quietExitEnabled) {
            loopMessages.push({
              role: 'user',
              content:
                `[Tool step budget reached (${maxSteps} rounds). Do NOT call any more tools. Provide a concise final summary of what you completed, key findings, and any remaining steps.]`,
            });
            try {
              let wrapSepDone = false;
              const wrapStream = selection.adapter.executeTurn({
                runId: `${jobId}-wrap`,
                agentId: agent.id,
                channelId,
                sessionEphemeral: isAutomated || isHandoffChild,
                toolSignature: '',
                workspaceDir: agent.workspacePath,
                systemPrompt,
                messages: loopMessages,
                tools: [],
                modelOverride: agent.modelOverride ?? undefined,
                reasoningEffort: agent.reasoningEffort ?? undefined,
                signal,
                onToolAuthorization: async () => ({ allowed: false, reason: 'Tool budget reached — wrap-up only' }),
              });
              for await (const wev of wrapStream) {
                if (signal.aborted) break;
                if (wev.type === 'text_delta' && wev.text) {
                  const safeWrap = this.scrub(wev.text);
                  let emitWrap = safeWrap;
                  if (!wrapSepDone && safeWrap.trim().length > 0 && accumulatedText.length > 0) {
                    wrapSepDone = true;
                    if (!accumulatedText.endsWith('\n\n')) {
                      emitWrap = `${accumulatedText.endsWith('\n') ? '\n' : '\n\n'}${safeWrap}`;
                    }
                  }
                  accumulatedText += emitWrap;
                  if (!isAutomated) {
                    this.eventBus.emitEvent({
                      type: 'message_delta',
                      data: { channelId, messageId: assistantMsgId, jobId, delta: emitWrap, kind: 'text' },
                    });
                  }
                } else if (wev.type === 'usage') {
                  const wIn = typeof wev.inputTokens === 'number' ? Math.max(0, Math.round(wev.inputTokens)) : 0;
                  const wOut = typeof wev.outputTokens === 'number' ? Math.max(0, Math.round(wev.outputTokens)) : 0;
                  const wCache = typeof wev.cachedTokens === 'number' ? Math.max(0, Math.round(wev.cachedTokens)) : 0;
                  const wReas = typeof wev.reasoningTokens === 'number' ? Math.max(0, Math.round(wev.reasoningTokens)) : 0;
                  const sep = wev.cachedIncludedInInput === false;
                  turnUncachedInputTokens += sep ? wIn : Math.max(0, wIn - wCache);
                  turnCachedTokens += sep ? wCache : Math.min(wIn, wCache);
                  turnOutputTokens += wOut;
                  turnReasoningTokens += wReas;
                  if (wIn > 0 || wOut > 0 || wReas > 0) hasTurnUsage = true;
                }
              }
            } catch {
              // Fall through to limit notice below
            }
          }
          const limitMsg = `\n\n*[Reached maxToolSteps (${maxSteps}) safety bound — summary above]*`;
          accumulatedText += limitMsg;
          if (!isAutomated) {
            this.eventBus.emitEvent({
              type: 'message_delta',
              data: { channelId, messageId: assistantMsgId, jobId, delta: limitMsg, kind: 'text' },
            });
          }
        }
      }

      if (opts.quietExitEnabled && quietExitReason && !turnError && !signal.aborted) {
        finishReason = 'quiet_exit';
      }

      if (turnError) {
        throw new Error(turnError.message);
      }

      if (finishReason === 'cancelled' || signal.aborted) {
        closeOpenSteps('stopped');
        const durationMs = Date.now() - startedAt;
        const summary: MessageActivitySummary = {
          status: 'stopped',
          durationMs,
          stepCount: activitySteps.length,
          modelRounds,
          maxToolSteps: maxSteps,
          modelUsed,
          inputTokens: hasTurnUsage ? turnUncachedInputTokens + turnCachedTokens : null,
          outputTokens: hasTurnUsage ? turnOutputTokens : null,
          reasoningTokens: turnReasoningTokens > 0 ? turnReasoningTokens : null,
        };
        const finalMsg = !isAutomated
          ? this.store.createMessage({
              id: assistantMsgId,
              channelId,
              jobId,
              senderType: 'agent',
              senderAgentId: agentId,
              providerId: providerIdUsed,
              modelUsed,
              contentMd: accumulatedText.trim()
                ? this.scrub(accumulatedText) + '\n\n*[Operation aborted by operator]*'
                : '*[Stopped by operator]*',
              metadata: {
                cancelled: true,
                reasoning: accumulatedReasoning || undefined,
                toolSteps: toolSteps.length ? toolSteps : undefined,
                activitySummary: summary,
                turnTainted,
                mutatedBrain,
                durationMs,
              },
            })
          : null;
        if (finalMsg) {
          this.store.saveMessageSteps(finalMsg.id, channelId, jobId, activitySteps);
          finalMsg.metadata = { ...finalMsg.metadata, activitySteps };
          this.eventBus.emitEvent({
            type: 'turn_summary',
            data: { channelId, messageId: finalMsg.id, jobId, summary, steps: activitySteps },
          });
          this.eventBus.emitEvent({ type: 'message_completed', data: finalMsg });
        } else if (!isAutomated) {
          this.eventBus.emitEvent({
            type: 'turn_summary',
            data: { channelId, messageId: assistantMsgId, jobId, summary, steps: activitySteps },
          });
        }

        const job = this.store.updateJob(jobId, { status: 'cancelled', stepCount });
        if (job) this.eventBus.emitEvent({ type: 'job_updated', data: job });
        if (hasTurnUsage && (turnUncachedInputTokens > 0 || turnCachedTokens > 0 || turnOutputTokens > 0 || turnReasoningTokens > 0)) {
          this.store.recordTokenUsage({
            jobId,
            agentId,
            channelId,
            providerId: providerIdUsed,
            providerKind: providerIdUsed ? this.store.getProvider(providerIdUsed)?.kind ?? null : null,
            modelId: modelUsed,
            inputTokens: turnUncachedInputTokens,
            cachedTokens: turnCachedTokens,
            cachedIncludedInInput: false,
            outputTokens: turnOutputTokens,
            reasoningTokens: turnReasoningTokens,
            usageSource: 'provider',
          });
        }
        this.updateRoutineStatus(opts.routineId, 'cancelled');
        const audit = this.store.logAudit({
          jobId,
          agentId,
          actionType: 'agent_turn',
          decision: 'cancelled',
          durationMs: Date.now() - startedAt,
          outputSummary: `Cancelled after ${Date.now() - startedAt}ms`,
        });
        this.eventBus.emitEvent({ type: 'audit_logged', data: audit });
        return { text: accumulatedText, tainted: turnTainted };
      }

      const isSentinelQuiet =
        opts.quietExitEnabled &&
        accumulatedText.trim().length > 0 &&
        accumulatedText.trim().toUpperCase().startsWith('[QUIET_EXIT]');
      if (finishReason === 'quiet_exit' || quietExitReason || isSentinelQuiet) {
        const qJob = this.store.updateJob(jobId, {
          status: 'quiet_exit',
          stepCount,
          providerId: providerIdUsed,
          modelUsed,
        });
        if (qJob) this.eventBus.emitEvent({ type: 'job_updated', data: qJob });
        this.updateRoutineStatus(opts.routineId, 'quiet_exit');

        const audit = this.store.logAudit({
          jobId,
          agentId,
          actionType: 'quiet_exit',
          decision: 'quiet_exit',
          inputSummary: opts.routineName ?? opts.triggerType,
          outputSummary: this.scrub(quietExitReason ?? 'Nothing actionable to report'),
          durationMs: Date.now() - startedAt,
        });
        this.eventBus.emitEvent({ type: 'audit_logged', data: audit });
        return { text: '', tainted: turnTainted };
      }

      closeOpenSteps('success');
      const totalDurationMs = Date.now() - startedAt;
      const activitySummary: MessageActivitySummary = {
        status: hitMaxToolSteps ? 'limit_reached' : 'completed',
        durationMs: totalDurationMs,
        stepCount: activitySteps.length,
        modelRounds,
        maxToolSteps: maxSteps,
        modelUsed,
        inputTokens: hasTurnUsage ? turnUncachedInputTokens + turnCachedTokens : null,
        outputTokens: hasTurnUsage ? turnOutputTokens : null,
        reasoningTokens: turnReasoningTokens > 0 ? turnReasoningTokens : null,
      };
      const finalContent = this.scrub(accumulatedText.trim() ? accumulatedText : '*(Empty response)*');
      const assistantMsg = this.store.createMessage({
        id: assistantMsgId,
        channelId,
        jobId,
        senderType: 'agent',
        senderAgentId: agentId,
        providerId: providerIdUsed,
        modelUsed,
        contentMd: finalContent,
        metadata: {
          triggerType: opts.triggerType,
          routineName: opts.routineName,
          handoff: opts.handoffPacket,
          usedFallback: selection.usedFallback,
          reasoning: accumulatedReasoning || undefined,
          toolSteps: toolSteps.length ? toolSteps : undefined,
          activitySummary,
          turnTainted,
          mutatedBrain,
          durationMs: totalDurationMs,
        },
      });
      this.store.saveMessageSteps(assistantMsg.id, channelId, jobId, activitySteps);
      assistantMsg.metadata = { ...assistantMsg.metadata, activitySteps };
      if (activeDmSessionId && hasContextWindowUsage && lastStepContextTokens > 0) {
        this.store.recordSessionUsage(activeDmSessionId, {
          inputTokens: lastStepContextTokens,
          outputTokens: turnOutputTokens,
          cachedTokens: turnCachedTokens,
          source: 'provider',
        });
      }
      {
        const promptChars = loopMessages.reduce((acc, m) => acc + (typeof m.content === 'string' ? m.content.length : 0), 0);
        const estIn = Math.max(1, Math.ceil((systemPrompt.length + promptChars) / 4));
        const estOut = Math.max(1, Math.ceil((finalContent.length + accumulatedReasoning.length) / 4));
        const usedProvider =
          hasTurnUsage &&
          (turnUncachedInputTokens > 0 || turnCachedTokens > 0 || turnOutputTokens > 0 || turnReasoningTokens > 0);
        this.store.recordTokenUsage({
          jobId,
          agentId,
          channelId,
          providerId: providerIdUsed,
          providerKind: selection.provider.kind,
          modelId: modelUsed,
          inputTokens: usedProvider ? turnUncachedInputTokens : estIn,
          cachedTokens: usedProvider ? turnCachedTokens : 0,
          cachedIncludedInInput: false,
          outputTokens: usedProvider ? turnOutputTokens : estOut,
          reasoningTokens: usedProvider ? turnReasoningTokens : 0,
          usageSource: usedProvider ? 'provider' : 'estimated',
        });
      }
      if (!isAutomated) {
        this.eventBus.emitEvent({
          type: 'turn_summary',
          data: { channelId, messageId: assistantMsg.id, jobId, summary: activitySummary, steps: activitySteps },
        });
      }
      this.eventBus.emitEvent({ type: 'message_completed', data: assistantMsg });

      const doneJob = this.store.updateJob(jobId, {
        status: 'completed',
        stepCount,
        providerId: providerIdUsed,
        modelUsed,
      });
      if (doneJob) this.eventBus.emitEvent({ type: 'job_updated', data: doneJob });
      this.updateRoutineStatus(opts.routineId, 'completed');

      if (isAutomated) {
        this.emitNotification({
          level: 'info',
          title: `${opts.routineName ?? opts.triggerType.toUpperCase()} — Update`,
          body: finalContent.replace(/[#*_`]/g, '').slice(0, 180),
          agentId,
          channelId,
          jobId,
        });
      }

      const audit = this.store.logAudit({
        jobId,
        agentId,
        actionType: 'agent_turn',
        decision: 'ok',
        inputSummary: `provider=${selection.provider.id} model=${modelUsed} tools=${toolSteps.length} trigger=${opts.triggerType}`,
        outputSummary: `Completed in ${Date.now() - startedAt}ms (${finalContent.length} chars)${selection.usedFallback ? ' [fallback]' : ''}${turnTainted ? ' [tainted]' : ''}`,
        durationMs: Date.now() - startedAt,
      });
      this.eventBus.emitEvent({ type: 'audit_logged', data: audit });
      return { text: finalContent, tainted: turnTainted };
    } catch (err) {
      closeOpenSteps('error');
      const errDurationMs = Date.now() - startedAt;
      if (!isAutomated) {
        this.eventBus.emitEvent({
          type: 'turn_summary',
          data: {
            channelId,
            messageId: assistantMsgId,
            jobId,
            summary: {
              status: 'error',
              durationMs: errDurationMs,
              stepCount: activitySteps.length,
              modelUsed,
              inputTokens: hasTurnUsage ? turnUncachedInputTokens + turnCachedTokens : null,
              outputTokens: hasTurnUsage ? turnOutputTokens : null,
              reasoningTokens: turnReasoningTokens > 0 ? turnReasoningTokens : null,
            },
            steps: activitySteps,
          },
        });
      }
      const message = this.scrub(err instanceof Error ? err.message : String(err));
      const isPrivacyLock = message.includes('PRIVACY LOCK');
      const authExpired = turnError?.code === 'auth_expired' || message.includes('[AUTH_EXPIRED]');
      const rateLimited = turnError?.code === 'rate_limited' || message.includes('[RATE_LIMITED]');
      const errCode = isPrivacyLock
        ? 'privacy_lock'
        : authExpired
          ? 'auth_expired'
          : rateLimited
            ? 'rate_limited'
            : 'turn_failed';

      if (providerIdUsed && (authExpired || rateLimited)) {
        this.router.recordProviderRuntimeError(
          providerIdUsed,
          authExpired ? 'auth_expired' : 'rate_limited',
          message,
          turnError?.retryAfterSec,
        );
      }

      const heading = isPrivacyLock
        ? 'PRIVACY LOCK ENGAGED'
        : authExpired
          ? 'AUTHENTICATION EXPIRED'
          : rateLimited
            ? 'RATE LIMIT REACHED'
            : 'PROVIDER ERROR';

      const sysMsg = this.store.createMessage({
        channelId,
        jobId,
        senderType: 'system',
        senderAgentId: agentId,
        providerId: providerIdUsed,
        modelUsed,
        contentMd: `**${heading}:** ${message}`,
        metadata: { error: true, errorCode: errCode, privacyLock: isPrivacyLock, providerId: providerIdUsed },
      });
      this.eventBus.emitEvent({ type: 'message_created', data: sysMsg });

      const failedJob = this.store.updateJob(jobId, {
        status: 'failed',
        errorText: message,
        stepCount,
        providerId: providerIdUsed,
        modelUsed,
      });
      if (failedJob) this.eventBus.emitEvent({ type: 'job_updated', data: failedJob });
      this.updateRoutineStatus(opts.routineId, 'failed');

      this.emitNotification({
        level: 'error',
        title: isPrivacyLock ? 'Privacy Lock Blocked Failover' : authExpired ? 'Provider Auth Expired' : rateLimited ? 'Provider Rate Limited' : 'Agent Job Failed',
        body: message,
        agentId,
        channelId,
        jobId,
      });

      this.eventBus.emitEvent({
        type: 'error',
        data: { channelId, jobId, agentId, providerId: providerIdUsed ?? undefined, code: errCode, message },
      });

      const audit = this.store.logAudit({
        jobId,
        agentId,
        actionType: isPrivacyLock ? 'privacy_lock_blocked' : 'agent_turn',
        decision: isPrivacyLock ? 'blocked' : 'error',
        outputSummary: message.slice(0, 500),
        durationMs: Date.now() - startedAt,
      });
      this.eventBus.emitEvent({ type: 'audit_logged', data: audit });
      return { text: `ERROR: ${message}`, tainted: turnTainted };
    } finally {
      this.activeJobs.delete(jobId);
      if (this.activeChannelJobs.get(channelId) === jobId) {
        this.activeChannelJobs.delete(channelId);
      }
      const stillRunning = this.store
        .listJobs(30)
        .some((j) => j.agentId === agentId && (j.status === 'running' || j.status === 'awaiting_approval'));
      this.setAgentStatus(agentId, stillRunning ? 'executing' : 'idle');
      if (!signal.aborted && !isAutomated && !isHandoffChild) {
        this.dispatchNextQueuedForChannel(channelId);
      }
    }
  }

  cancelJob(jobId: string): JobRecord | null {
    const existing = this.store.getJob(jobId);
    if (existing) {
      this.browserManager?.abortAgentActions(existing.agentId);
      this.environmentRuntime?.killRunningCommand(existing.agentId);
    }
    const controller = this.activeJobs.get(jobId);
    if (controller) {
      controller.abort();
      return this.store.getJob(jobId);
    }
    if (existing && (existing.status === 'running' || existing.status === 'queued' || existing.status === 'awaiting_approval')) {
      const updated = this.store.updateJob(jobId, { status: 'cancelled' });
      if (updated) this.eventBus.emitEvent({ type: 'job_updated', data: updated });
      return updated;
    }
    return existing;
  }

  cancelAllJobs(): { cancelledJobs: number; killedTerminals: number } {
    this.abortingAll = true;
    try {
      this.channelQueues.clear();
      this.pendingSteers.clear();
      this.browserManager?.abortAllActions();
      this.desktopRuntime?.abortAllTakeovers();
      const killedTerminals = this.environmentRuntime?.killAll() ?? 0;
      let cancelledJobs = 0;
      for (const [jobId, controller] of Array.from(this.activeJobs.entries())) {
        controller.abort();
        cancelledJobs += 1;
        const updated = this.store.updateJob(jobId, { status: 'cancelled' });
        if (updated) this.eventBus.emitEvent({ type: 'job_updated', data: updated });
      }
      for (const job of this.store.listJobs(100)) {
        if (job.status === 'running' || job.status === 'queued' || job.status === 'awaiting_approval') {
          const updated = this.store.updateJob(job.id, { status: 'cancelled' });
          if (updated) {
            this.eventBus.emitEvent({ type: 'job_updated', data: updated });
            cancelledJobs += 1;
          }
        }
      }
      for (const agent of this.store.listAgents()) {
        if (agent.status === 'executing' || agent.status === 'awaiting_auth') {
          this.setAgentStatus(agent.id, 'idle');
        }
      }
      return { cancelledJobs, killedTerminals };
    } finally {
      this.abortingAll = false;
    }
  }

  abortAll(): void {
    this.abortingAll = true;
    this.channelQueues.clear();
    this.pendingSteers.clear();
    this.activeChannelJobs.clear();
    this.browserManager?.abortAllActions();
    this.desktopRuntime?.abortAllTakeovers();
    this.environmentRuntime?.killAll();
    for (const controller of this.activeJobs.values()) {
      controller.abort();
    }
    this.activeJobs.clear();
    this.abortingAll = false;
  }
}
