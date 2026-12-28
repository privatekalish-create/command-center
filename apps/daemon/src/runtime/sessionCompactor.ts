import {
  resolveEffectiveCompactionPolicy,
  type AgentContextUsage,
  type AgentRecord,
  type AgentSessionRecord,
  type CompactSessionResult,
  type MessageActivityStep,
  type MessageAttachmentRecord,
  type MessageRecord,
} from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';
import type { ModelRouter } from '../providers/modelRouter.js';
import { findCatalogModel, getProviderFamily } from '../providers/providerCatalog.js';
import { normalizeAgentToolPolicy } from '../safety/policyEngine.js';
import type { EventBus } from './eventBus.js';

const MAX_SUMMARY_CHARS = 3_500;
const PATH_EXTRACT_RE = /(?<![a-zA-Z0-9:/])((?:\.{1,2}[\\/]|[a-zA-Z]:[\\/]|\/)?[a-zA-Z0-9_.-]+(?:[\\/][a-zA-Z0-9_.-]+)+)/g;
const KNOWN_FILE_EXT_RE = /\.(ts|tsx|js|jsx|mjs|cjs|json|jsonc|md|txt|css|scss|html|py|go|rs|java|c|cpp|h|cs|sql|yml|yaml|toml|xml|sh|ps1|bat|cmd|png|jpe?g|webp|gif|svg|pdf|db|sqlite|env|lock|log|csv|tsv|zip|exe)$/i;
const PROSE_SLASH_PAIRS = new Set([
  '50/50',
  'off/on',
  'on/off',
  'vnc/novnc',
  'novnc/vnc',
  'cut/copy/paste',
  'read/write',
  'true/false',
  'in/out',
  'yes/no',
  'and/or',
  'up/down',
  'left/right',
  'dark/light',
  'http/https',
  'stdout/stderr',
  'ui/ux',
  'qa/dev',
  'input/output',
]);

function isLikelyFilePath(raw: string): boolean {
  const cleaned = raw.replace(/[),.;:`'"]+$/, '').trim();
  if (cleaned.length < 4) return false;
  if (/^https?:\/\//i.test(cleaned) || cleaned.startsWith('//')) return false;
  if (/^\d+(?:\/\d+)+$/.test(cleaned)) return false;
  if (PROSE_SLASH_PAIRS.has(cleaned.toLowerCase())) return false;
  if (KNOWN_FILE_EXT_RE.test(cleaned)) return true;
  if (/^(?:\.{1,2}[\\/]|[a-zA-Z]:[\\/])/.test(cleaned)) return true;
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  if (parts.length >= 3 && parts.every((p) => !/^\d+$/.test(p))) return true;
  return false;
}
const IMAGE_EST_TOKENS = 1_600;
const TOOL_STEP_FALLBACK_CHARS = 350;
const TOOL_SCHEMA_TOKENS_EACH = 140;
const SYSTEM_BASE_FRAMING_TOKENS = 1_200;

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

export interface EstimateSessionTokensOptions {
  stepsByMessageId?: Map<string, MessageActivityStep[]>;
  systemBaselineTokens?: number;
  /**
   * Only count historical `message_steps` payloads when a live, un-invalidated
   * persistent ACP subprocess still holds them in memory. Stateless API adapters
   * and freshly compacted sessions only resend `contentMd` + recent images.
   */
  includeHistoricalSteps?: boolean;
}

export function estimateSessionTokens(
  uncompactedMessages: MessageRecord[],
  compactedSummary?: string | null,
  opts?: EstimateSessionTokensOptions,
): number {
  let chars = compactedSummary ? compactedSummary.length : 0;
  let imageTokens = 0;
  const includeSteps = opts?.includeHistoricalSteps === true;

  // Match orchestrator image window: only images in the last 3 user messages carrying images, capped at 8
  const eligibleImageMsgIds = new Set(
    uncompactedMessages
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

  for (const m of uncompactedMessages) {
    chars += (m.contentMd ?? '').length;

    if (includeSteps) {
      const reasoningMetaLen = typeof m.metadata?.reasoning === 'string' ? m.metadata.reasoning.length : 0;
      const steps =
        opts?.stepsByMessageId?.get(m.id) ??
        (Array.isArray(m.metadata?.activitySteps) ? (m.metadata.activitySteps as MessageActivityStep[]) : []);
      if (steps.length > 0) {
        let stepReasoningLen = 0;
        for (const st of steps) {
          if (st.inputArgs) {
            try {
              chars += JSON.stringify(st.inputArgs).length;
            } catch {
              // ignore
            }
          }
          if (st.outputText) chars += st.outputText.length;
          if (st.reasoningText) stepReasoningLen += st.reasoningText.length;
        }
        chars += Math.max(reasoningMetaLen, stepReasoningLen);
      } else {
        chars += reasoningMetaLen;
        if (Array.isArray(m.metadata?.toolSteps)) {
          chars += m.metadata.toolSteps.length * TOOL_STEP_FALLBACK_CHARS;
        }
      }
    }

    if (Array.isArray(m.metadata?.attachments)) {
      for (const att of m.metadata.attachments as MessageAttachmentRecord[]) {
        if (att.kind === 'image') {
          if (eligibleImageMsgIds.has(m.id) && remainingImages > 0) {
            imageTokens += IMAGE_EST_TOKENS;
            remainingImages -= 1;
          }
        } else {
          chars += att.textPreview ? att.textPreview.length : Math.min(Number(att.sizeBytes ?? 0), 8_000);
        }
      }
    }
  }

  const base = opts?.systemBaselineTokens ?? 0;
  return Math.ceil(chars / 4) + imageTokens + base;
}

export function estimateAgentSystemBaselineTokens(
  store: CommandCenterStore,
  agent: AgentRecord,
  router?: ModelRouter,
): number {
  let chars = 0;
  try {
    const coreMemories = store.listMemoryItems(agent.id).filter((m) => m.tier === 'core' || m.pinned);
    for (const mem of coreMemories) {
      chars += (mem.content ?? '').length + 24;
    }
  } catch {
    // ignore if unavailable
  }
  const provider = agent.primaryProviderId ? store.getProvider(agent.primaryProviderId) : null;
  const adapter = provider ? router?.getAdapter(provider.id) : undefined;
  const supportsTools = adapter ? adapter.capabilities.supportsTools !== false : true;
  const isAcp = provider?.kind === 'google_acp';
  const policy = normalizeAgentToolPolicy(agent.toolPolicy);
  const toolCount = Array.isArray(policy.allowedBuiltInTools) ? policy.allowedBuiltInTools.length : 0;
  const perToolTokens = !supportsTools ? 0 : isAcp ? 35 : TOOL_SCHEMA_TOKENS_EACH;
  return SYSTEM_BASE_FRAMING_TOKENS + Math.ceil(chars / 4) + toolCount * perToolTokens;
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
    // Strip ALL previously nested "### Prior Compacted Context" headers globally (inline or line-start)
    const flattenedPrior = params.priorSummary
      .replace(/#{1,4}\s*Prior Compacted Context\s*:?\s*/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (flattenedPrior) {
      sections.push(`### Prior Compacted Context\n${truncateLine(flattenedPrior, 900)}`);
    }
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
      if (isLikelyFilePath(candidate)) {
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
  router?: ModelRouter,
): { isLocal: boolean; maxContextTokens: number } {
  const provider = agent.primaryProviderId ? store.getProvider(agent.primaryProviderId) : null;
  const isLocal = provider?.kind === 'openai_compat';
  const activeModelId = (
    agent.modelOverride ||
    (typeof provider?.config?.model === 'string' ? provider.config.model : '')
  ).trim();
  const customModels = Array.isArray(provider?.config?.customModels)
    ? (provider.config.customModels as Array<{ id?: unknown; contextWindow?: unknown }>)
    : [];
  const customMatch = activeModelId
    ? customModels.find(
        (m) =>
          typeof m?.id === 'string' &&
          m.id.trim().toLowerCase() === activeModelId.toLowerCase() &&
          typeof m.contextWindow === 'number' &&
          Number.isFinite(m.contextWindow) &&
          m.contextWindow > 0,
      )
    : undefined;
  const liveEntry =
    provider && activeModelId
      ? router
          ?.getAdapter(provider.id)
          ?.getModelCatalog?.()
          .find((m) => m.id.toLowerCase() === activeModelId.toLowerCase())
      : undefined;
  const catalogCtx =
    provider && activeModelId
      ? findCatalogModel(getProviderFamily(provider.kind), activeModelId)?.contextWindow
      : undefined;
  const cfgCtx =
    typeof customMatch?.contextWindow === 'number' && customMatch.contextWindow > 0
      ? customMatch.contextWindow
      : typeof liveEntry?.contextWindow === 'number' && liveEntry.contextWindow > 0
        ? liveEntry.contextWindow
        : typeof provider?.config?.contextWindow === 'number' && provider.config.contextWindow > 0
          ? provider.config.contextWindow
          : catalogCtx ?? (isLocal ? 16_384 : 128_000);
  return { isLocal, maxContextTokens: cfgCtx };
}

export function computeAgentContextUsage(
  store: CommandCenterStore,
  agent: AgentRecord,
  sessionOverride?: AgentSessionRecord,
  router?: ModelRouter,
): AgentContextUsage {
  const settings = store.getGlobalSettings();
  const { isLocal, maxContextTokens: providerCtx } = resolveAgentContextWindow(store, agent, router);
  const effective = resolveEffectiveCompactionPolicy(agent, settings, isLocal);
  const session = sessionOverride ?? store.ensureActiveSessionForAgent(agent.id);
  const allMessages = store.listMessagesForSession(session.channelId, session.id, 500, { includeSteps: false });
  const conversational = allMessages.filter((m) => m.senderType === 'user' || m.senderType === 'agent');
  const systemMessageCount = allMessages.length - conversational.length;
  const uncompacted = sliceUncompactedMessages(allMessages, session.compactedUpToMsgId);
  const compactedMessageCount = Math.max(0, conversational.length - uncompacted.length);

  const hasContext = uncompacted.length > 0 || Boolean(session.compactedSummary);
  const includeHistoricalSteps = hasContext && Boolean(router?.hasActivePersistentSession(agent.id));
  const stepsByMessageId = includeHistoricalSteps
    ? store.listMessageStepsByMessageIds(uncompacted.map((m) => m.id))
    : new Map<string, MessageActivityStep[]>();
  const systemBaselineTokens = hasContext ? estimateAgentSystemBaselineTokens(store, agent, router) : 0;
  const compactedSummaryTokens = session.compactedSummary ? Math.ceil(session.compactedSummary.length / 4) : 0;
  const messagesAndMediaTokens = hasContext
    ? estimateSessionTokens(uncompacted, null, {
        stepsByMessageId,
        systemBaselineTokens: 0,
        includeHistoricalSteps,
      })
    : 0;
  const estimatedTokens = hasContext
    ? systemBaselineTokens + compactedSummaryTokens + messagesAndMediaTokens
    : 0;

  let currentTokens = estimatedTokens;
  let usageSource: 'provider' | 'estimated' = 'estimated';
  const hasProviderUsage =
    session.usageSource === 'provider' &&
    typeof session.lastProviderInputTokens === 'number' &&
    session.lastProviderInputTokens > 0;
  if (hasProviderUsage && hasContext) {
    const usageAtMs = session.lastUsageAt ? new Date(session.lastUsageAt).getTime() : 0;
    const postUsageMessages = usageAtMs
      ? uncompacted.filter((m) => new Date(m.createdAt).getTime() > usageAtMs)
      : [];
    const postDelta =
      postUsageMessages.length > 0
        ? estimateSessionTokens(postUsageMessages, null, { stepsByMessageId })
        : 0;
    currentTokens = session.lastProviderInputTokens! + postDelta;
    usageSource = 'provider';
  }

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
    conversationalMessageCount: conversational.length,
    compactedMessageCount,
    systemMessageCount,
    compactedTurnCount: session.compactedTurnCount,
    hasCompactedSummary: Boolean(session.compactedSummary),
    usageSource,
    providerInputTokens: session.lastProviderInputTokens ?? null,
    providerOutputTokens: session.lastProviderOutputTokens ?? null,
    providerCachedTokens: session.lastProviderCachedTokens ?? null,
    breakdown: {
      systemBaselineTokens,
      compactedSummaryTokens,
      messagesAndMediaTokens,
    },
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
  const { isLocal } = resolveAgentContextWindow(store, agent, router);
  const effective = resolveEffectiveCompactionPolicy(agent, settings, isLocal);
  const session = store.ensureActiveSessionForAgent(agent.id);
  const allMessages = store.listMessagesForSession(session.channelId, session.id, 500, { includeSteps: false });
  const uncompacted = sliceUncompactedMessages(allMessages, session.compactedUpToMsgId);
  const baselineTokens = estimateAgentSystemBaselineTokens(store, agent, router);
  const beforeTokens = estimateSessionTokens(uncompacted, session.compactedSummary, {
    systemBaselineTokens: baselineTokens,
    includeHistoricalSteps: false,
  });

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
    const usage = computeAgentContextUsage(store, agent, session, router);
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

  const afterTokens = estimateSessionTokens(kept, summary, {
    systemBaselineTokens: baselineTokens,
    includeHistoricalSteps: false,
  });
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
    contextUsage: computeAgentContextUsage(store, agent, updatedSession, router),
  };
}
