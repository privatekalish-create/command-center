import {
  resolveEffectiveCompactionPolicy,
  type AgentContextUsage,
  type AgentRecord,
  type AgentSessionRecord,
  type CompactSessionResult,
  type MessageRecord,
} from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';
import type { ModelRouter } from '../providers/modelRouter.js';
import { findCatalogModel, getProviderFamily } from '../providers/providerCatalog.js';
import type { EventBus } from './eventBus.js';

const MAX_SUMMARY_CHARS = 3_500;
const PATH_EXTRACT_RE = /([a-zA-Z0-9_.-]+[\\/][a-zA-Z0-9_./\\-]{2,80})/g;

export function sliceUncompactedMessages(
  messages: MessageRecord[],
  compactedUpToMsgId: string | null,
): MessageRecord[] {
  const conversational = messages.filter((m) => m.senderType === 'user' || m.senderType === 'agent');
  if (!compactedUpToMsgId) return conversational;
  const idx = conversational.findIndex((m) => m.id === compactedUpToMsgId);
  if (idx < 0) return conversational;
  return conversational.slice(idx + 1);
}

export function estimateSessionTokens(
  uncompactedMessages: MessageRecord[],
  compactedSummary?: string | null,
): number {
  let chars = compactedSummary ? compactedSummary.length : 0;
  for (const m of uncompactedMessages) {
    chars += (m.contentMd ?? '').length;
  }
  return Math.ceil(chars / 4);
}

function truncateLine(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

/**
 * Deterministically compresses older turns into a structured handoff block
 * with zero extra LLM token cost (works offline and for local models).
 */
export function buildStructuredCompactionSummary(params: {
  priorSummary?: string | null;
  messages: MessageRecord[];
  focusNote?: string | null;
}): string {
  const sections: string[] = [];

  if (params.focusNote?.trim()) {
    sections.push(`### Operator Focus\n- ${truncateLine(params.focusNote, 320)}`);
  }

  if (params.priorSummary?.trim()) {
    const condensedPrior = truncateLine(params.priorSummary, 900);
    sections.push(`### Prior Compacted Context\n${condensedPrior}`);
  }

  const userMsgs = params.messages.filter((m) => m.senderType === 'user');
  const agentMsgs = params.messages.filter((m) => m.senderType === 'agent');

  if (userMsgs.length > 0) {
    const lines = userMsgs.slice(-10).map((m) => `- ${truncateLine(m.contentMd ?? '', 200)}`);
    sections.push(`### Active Goals & User Requests\n${lines.join('\n')}`);
  }

  if (agentMsgs.length > 0) {
    const lines = agentMsgs.slice(-10).map((m) => `- ${truncateLine(m.contentMd ?? '', 220)}`);
    sections.push(`### Key Decisions & Findings\n${lines.join('\n')}`);
  }

  const paths = new Set<string>();
  for (const m of params.messages) {
    const text = m.contentMd ?? '';
    for (const match of text.matchAll(PATH_EXTRACT_RE)) {
      const candidate = match[1].replace(/[),.;:`'"]+$/, '');
      if (candidate.length >= 4 && !candidate.startsWith('http') && !candidate.startsWith('//')) {
        paths.add(candidate);
        if (paths.size >= 15) break;
      }
    }
    if (paths.size >= 15) break;
  }
  if (paths.size > 0) {
    sections.push(`### Referenced Files & Paths\n${Array.from(paths).map((p) => `- \`${p}\``).join('\n')}`);
  }

  const joined = sections.join('\n\n').trim();
  if (joined.length <= MAX_SUMMARY_CHARS) return joined;
  return `${joined.slice(0, MAX_SUMMARY_CHARS - 24)}\n…[summary truncated]`;
}

export function resolveAgentContextWindow(
  store: CommandCenterStore,
  agent: AgentRecord,
): { isLocal: boolean; maxContextTokens: number } {
  const provider = agent.primaryProviderId ? store.getProvider(agent.primaryProviderId) : null;
  const isLocal = provider?.kind === 'openai_compat';
  const activeModelId = (
    agent.modelOverride ||
    (typeof provider?.config?.model === 'string' ? provider.config.model : '')
  ).trim();
  const catalogCtx =
    provider && activeModelId
      ? findCatalogModel(getProviderFamily(provider.kind), activeModelId)?.contextWindow
      : undefined;
  const cfgCtx =
    typeof provider?.config?.contextWindow === 'number' && provider.config.contextWindow > 0
      ? provider.config.contextWindow
      : catalogCtx ?? (isLocal ? 16_384 : 128_000);
  return { isLocal, maxContextTokens: cfgCtx };
}

export function computeAgentContextUsage(
  store: CommandCenterStore,
  agent: AgentRecord,
  sessionOverride?: AgentSessionRecord,
): AgentContextUsage {
  const settings = store.getGlobalSettings();
  const { isLocal, maxContextTokens: providerCtx } = resolveAgentContextWindow(store, agent);
  const effective = resolveEffectiveCompactionPolicy(agent, settings, isLocal);
  const session = sessionOverride ?? store.ensureActiveSessionForAgent(agent.id);
  const allMessages = store.listMessagesForSession(session.channelId, session.id, 500);
  const uncompacted = sliceUncompactedMessages(allMessages, session.compactedUpToMsgId);
  const currentTokens = estimateSessionTokens(uncompacted, session.compactedSummary);
  const maxContextTokens = effective.maxContextTokens ?? providerCtx;
  const thresholdTokens = Math.max(
    128,
    effective.compactThresholdTokens ?? Math.round((maxContextTokens * effective.compactThresholdPercent) / 100),
  );
  const ratio = currentTokens / thresholdTokens;
  const level: 'green' | 'amber' | 'red' =
    ratio >= 1 ? 'red' : ratio >= 0.7 ? 'amber' : 'green';
  const policySource: 'global' | 'provider_default' | 'custom' =
    effective.source === 'custom'
      ? 'custom'
      : effective.source === 'global_provider'
        ? 'provider_default'
        : 'global';

  return {
    agentId: agent.id,
    sessionId: session.id,
    currentTokens,
    thresholdTokens,
    maxContextTokens,
    percentUsed: Math.min(999, Math.round((currentTokens / Math.max(1, maxContextTokens)) * 100)),
    level,
    policySource,
    autoCompactEnabled: effective.autoCompactEnabled,
    keepRecentTurns: effective.keepRecentTurns,
    uncompactedMessageCount: uncompacted.length,
    totalMessageCount: allMessages.length,
    compactedTurnCount: session.compactedTurnCount,
    hasCompactedSummary: Boolean(session.compactedSummary),
  };
}

export async function compactActiveSession(params: {
  store: CommandCenterStore;
  router: ModelRouter;
  eventBus: EventBus;
  agentId: string;
  keepRecentTurns?: number;
  focusNote?: string | null;
  source?: 'manual' | 'auto';
}): Promise<CompactSessionResult> {
  const { store, router, eventBus, agentId } = params;
  const agent = store.getAgent(agentId);
  if (!agent) throw new Error(`Agent not found: ${agentId}`);

  const settings = store.getGlobalSettings();
  const { isLocal } = resolveAgentContextWindow(store, agent);
  const effective = resolveEffectiveCompactionPolicy(agent, settings, isLocal);
  const session = store.ensureActiveSessionForAgent(agent.id);
  const allMessages = store.listMessagesForSession(session.channelId, session.id, 500);
  const uncompacted = sliceUncompactedMessages(allMessages, session.compactedUpToMsgId);
  const beforeTokens = estimateSessionTokens(uncompacted, session.compactedSummary);

  const source = params.source ?? 'manual';
  const defaultKeep =
    source === 'manual'
      ? Math.min(effective.keepRecentTurns, Math.max(1, Math.floor(uncompacted.length / 2)))
      : effective.keepRecentTurns;
  const keepCount =
    typeof params.keepRecentTurns === 'number'
      ? Math.max(0, Math.min(50, params.keepRecentTurns))
      : defaultKeep;

  if (uncompacted.length < 2 || uncompacted.length <= keepCount) {
    const usage = computeAgentContextUsage(store, agent, session);
    return {
      compacted: false,
      session,
      droppedMessages: 0,
      keptMessages: uncompacted.length,
      beforeTokens,
      afterTokens: beforeTokens,
      summary: session.compactedSummary,
      contextUsage: usage,
    };
  }

  const splitAt = Math.max(1, uncompacted.length - keepCount);
  const older = uncompacted.slice(0, splitAt);
  const kept = uncompacted.slice(splitAt);
  const upToMsgId = older[older.length - 1]?.id ?? null;
  const summary = buildStructuredCompactionSummary({
    priorSummary: session.compactedSummary,
    messages: older,
    focusNote: params.focusNote,
  });

  const updatedSession = store.saveSessionCompaction(session.id, {
    summary,
    upToMsgId,
    compactedTurnCount: session.compactedTurnCount + older.length,
  });

  // Reset pooled provider/ACP sessions so the next turn starts cleanly from the compacted summary
  await router.invalidateAgentSessions(agentId);

  const afterTokens = estimateSessionTokens(kept, summary);
  const receiptMsg = store.createMessage({
    channelId: session.channelId,
    sessionId: session.id,
    senderType: 'system',
    contentMd: `Context compacted (${source}): summarized **${older.length}** older message(s), kept **${kept.length}** recent message(s) verbatim (~${beforeTokens.toLocaleString()} → ~${afterTokens.toLocaleString()} est. tokens). Full transcript remains archived in SQLite.`,
    metadata: {
      kind: 'session_compaction',
      source,
      droppedMessages: older.length,
      keptMessages: kept.length,
      beforeTokens,
      afterTokens,
    },
  });

  const audit = store.logAudit({
    agentId: agent.id,
    actionType: 'context_compacted',
    inputSummary: `source=${source} session=${session.id} beforeTokens=${beforeTokens}`,
    outputSummary: `Compacted ${older.length} older message(s), kept ${kept.length} recent (~${afterTokens} est. tokens)`,
    decision: 'compacted',
  });
  eventBus.emitEvent({ type: 'audit_logged', data: audit });
  eventBus.emitEvent({ type: 'message_created', data: receiptMsg });
  eventBus.emitEvent({
    type: 'session_changed',
    data: {
      agentId: agent.id,
      channelId: session.channelId,
      sessionId: updatedSession.id,
      action: 'compact',
    },
  });

  return {
    compacted: true,
    session: updatedSession,
    droppedMessages: older.length,
    keptMessages: kept.length,
    beforeTokens,
    afterTokens,
    summary,
    contextUsage: computeAgentContextUsage(store, agent, updatedSession),
  };
}
