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
import { EventBus } from './eventBus.js';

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

export type CompactorRouterLike =
  | ModelRouter
  | {
      invalidateAgentSessions(agentId: string): Promise<unknown>;
      hasActivePersistentSession?: (agentId: string) => boolean;
      getAdapter?: ModelRouter['getAdapter'];
      selectProvider?: ModelRouter['selectProvider'];
    };

export function estimateAgentSystemBaselineTokens(
  store: CommandCenterStore,
  agent: AgentRecord,
  router?: CompactorRouterLike,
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
  const adapter = provider ? router?.getAdapter?.(provider.id) : undefined;
  const supportsTools = adapter ? adapter.capabilities.supportsTools !== false : true;
  const isAcp = provider?.kind === 'google_acp';
  const policy = normalizeAgentToolPolicy(agent.toolPolicy);
  const toolCount = Array.isArray(policy.allowedBuiltInTools) ? policy.allowedBuiltInTools.length : 0;
  const toolSchemaMode = store.getGlobalSettings().contextMemory?.toolSchemaMode ?? 'lazy';
  const effectiveToolCount =
    toolSchemaMode === 'lazy' && !isAcp ? Math.min(toolCount, 18) : toolCount;
  const perToolTokens = !supportsTools ? 0 : isAcp ? 35 : TOOL_SCHEMA_TOKENS_EACH;
  return SYSTEM_BASE_FRAMING_TOKENS + Math.ceil(chars / 4) + effectiveToolCount * perToolTokens;
}

/**
 * Selects the trailing window of uncompacted messages to keep verbatim, honoring
 * both turn-count (`maxTurns`) and token-budget (`maxTokens`) limits while
 * keeping at least `minTurns` recent messages when available.
 */
export function selectMessagesToKeep(
  uncompacted: MessageRecord[],
  opts: { maxTurns: number; maxTokens: number; minTurns?: number },
): { older: MessageRecord[]; kept: MessageRecord[] } {
  const maxTurns = Math.max(0, opts.maxTurns);
  const maxTokens = Math.max(200, opts.maxTokens);
  const minTurns = opts.minTurns !== undefined ? Math.max(0, opts.minTurns) : Math.min(2, maxTurns, uncompacted.length);

  if (uncompacted.length === 0 || maxTurns === 0) {
    return { older: [...uncompacted], kept: [] };
  }

  let usedTokens = 0;
  let keepCount = 0;
  for (let i = uncompacted.length - 1; i >= 0; i -= 1) {
    if (keepCount >= maxTurns) break;
    const msg = uncompacted[i];
    const msgTokens = estimateSessionTokens([msg], null, { includeHistoricalSteps: false });
    if (keepCount >= minTurns && usedTokens + msgTokens > maxTokens) {
      break;
    }
    usedTokens += msgTokens;
    keepCount += 1;
  }

  const splitAt = Math.max(0, uncompacted.length - keepCount);
  return {
    older: uncompacted.slice(0, splitAt),
    kept: uncompacted.slice(splitAt),
  };
}

/**
 * Upgrades compaction with LLM-powered semantic summarization when a healthy
 * stateless API adapter is available, preserving exact IDs/paths/decisions and
 * optionally distilling durable facts into Core Memory. Always falls back
 * cleanly to deterministic heuristic compaction on offline/CLI/error paths.
 */
export async function buildLlmCompactionSummary(params: {
  agent: AgentRecord;
  router?: CompactorRouterLike;
  store: CommandCenterStore;
  priorSummary?: string | null;
  messages: MessageRecord[];
  focusNote?: string | null;
  distillToCoreMemory?: boolean;
  signal?: AbortSignal;
}): Promise<{ summary: string; method: 'llm' | 'heuristic'; distilledFacts: string[] }> {
  const fallback = () => ({
    summary: buildStructuredCompactionSummary({
      priorSummary: params.priorSummary,
      messages: params.messages,
      focusNote: params.focusNote,
    }),
    method: 'heuristic' as const,
    distilledFacts: [],
  });

  if (!params.router?.selectProvider || params.messages.length === 0) return fallback();

  let selection;
  try {
    selection = await params.router.selectProvider(params.agent);
  } catch {
    return fallback();
  }
  // Only run side-channel summarization on stateless API adapters (never spin up heavy ACP/CLI subprocesses)
  if (selection.adapter.capabilities.nativeToolLoop) {
    return fallback();
  }

  const transcript = params.messages
    .map((m) => {
      const role = m.senderType === 'user' ? 'USER' : 'AGENT';
      const body = (m.contentMd ?? '').trim();
      const clipped = body.length > 2_000 ? `${body.slice(0, 1_500)}…${body.slice(-400)}` : body;
      return `[${role}] ${clipped}`;
    })
    .join('\n\n')
    .slice(-28_000);

  const sysPrompt = [
    'You are a context compaction engine. Produce a dense, lossless continuation checkpoint so the agent can seamlessly resume work without re-reading earlier turns.',
    'Use these exact Markdown sections:',
    '### Goal',
    '### Confirmed Decisions & Preferences',
    '### Exact IDs, Paths & Artifacts',
    '### Open Blockers & Issues',
    '### Next Step',
    'Preserve exact file paths, issue numbers, IDs, URLs, slugs, and numeric metrics verbatim. Never invent facts.',
    params.distillToCoreMemory
      ? 'At the very end, optionally emit up to 3 durable long-term facts/preferences worth saving to permanent Core Memory inside <durable_facts>["fact 1", ...]</durable_facts> (only genuinely durable facts, empty array [] if none).'
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const userPayload = [
    params.focusNote?.trim() ? `Operator Focus Note: ${params.focusNote.trim()}` : '',
    params.priorSummary?.trim() ? `Prior Checkpoint Summary:\n${params.priorSummary.trim()}` : '',
    `Messages to Compact:\n${transcript}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const timeoutCtrl = new AbortController();
  const timer = setTimeout(() => timeoutCtrl.abort(new Error('Compaction LLM timeout')), 20_000);
  timer.unref?.();
  const onParentAbort = () => timeoutCtrl.abort(params.signal?.reason);
  if (params.signal) {
    if (params.signal.aborted) {
      clearTimeout(timer);
      return fallback();
    }
    params.signal.addEventListener('abort', onParentAbort, { once: true });
  }

  try {
    let text = '';
    const stream = selection.adapter.executeTurn({
      runId: `compact-${Date.now()}`,
      agentId: params.agent.id,
      sessionEphemeral: true,
      workspaceDir: params.agent.workspacePath,
      systemPrompt: sysPrompt,
      messages: [{ role: 'user', content: userPayload }],
      tools: [],
      modelOverride: params.agent.modelOverride ?? undefined,
      reasoningEffort: 'low',
      signal: timeoutCtrl.signal,
      onToolAuthorization: async () => ({ allowed: false, reason: 'Compaction turn cannot execute tools' }),
    });
    for await (const ev of stream) {
      if (ev.type === 'text_delta' && ev.text) text += ev.text;
      if (ev.type === 'error') {
        return fallback();
      }
    }
    const cleaned = text.trim();
    if (cleaned.length < 40) return fallback();

    let summaryText = cleaned;
    const distilledFacts: string[] = [];
    const factsMatch = cleaned.match(/<durable_facts>\s*([\s\S]*?)\s*<\/durable_facts>/i);
    if (factsMatch) {
      summaryText = cleaned.replace(factsMatch[0], '').trim();
      try {
        const parsed = JSON.parse(factsMatch[1]);
        if (Array.isArray(parsed)) {
          for (const f of parsed) {
            if (typeof f === 'string' && f.trim().length >= 8 && distilledFacts.length < 3) {
              distilledFacts.push(f.trim().slice(0, 400));
            }
          }
        }
      } catch {
        // ignore malformed durable_facts JSON
      }
    }

    if (summaryText.length > MAX_SUMMARY_CHARS * 2) {
      summaryText = `${summaryText.slice(0, MAX_SUMMARY_CHARS * 2 - 24)}\n…[summary truncated]`;
    }
    return {
      summary: summaryText || fallback().summary,
      method: 'llm',
      distilledFacts,
    };
  } catch {
    return fallback();
  } finally {
    clearTimeout(timer);
    if (params.signal) params.signal.removeEventListener('abort', onParentAbort);
  }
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
  router?: CompactorRouterLike,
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
          ?.getAdapter?.(provider.id)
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
  router?: CompactorRouterLike,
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
  const includeHistoricalSteps = hasContext && Boolean(router?.hasActivePersistentSession?.(agent.id));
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
  const estimatedTotalTokens = hasContext
    ? systemBaselineTokens + compactedSummaryTokens + messagesAndMediaTokens
    : 0;

  let currentTokens = estimatedTotalTokens;
  let usageSource: 'provider' | 'estimated' = 'estimated';
  const hasProviderUsage =
    (session.usageSource === 'provider' ||
      (typeof session.lastProviderInputTokens === 'number' && session.lastProviderInputTokens > 0)) &&
    typeof session.lastProviderInputTokens === 'number' &&
    session.lastProviderInputTokens > 0;
  if (hasProviderUsage && hasContext) {
    const usageAtMs = session.lastUsageAt ? new Date(session.lastUsageAt).getTime() : 0;
    const postUsageMessages =
      usageAtMs && Number.isFinite(usageAtMs)
        ? uncompacted.filter((m) => new Date(m.createdAt).getTime() > usageAtMs)
        : [];
    const postDelta =
      postUsageMessages.length > 0
        ? estimateSessionTokens(postUsageMessages, null, {
            stepsByMessageId,
            systemBaselineTokens: 0,
            includeHistoricalSteps,
          })
        : 0;
    currentTokens = Math.max(0, Math.round(session.lastProviderInputTokens! + postDelta));
    usageSource = 'provider';
  }

  currentTokens = Math.max(0, Math.round(currentTokens));
  let bdSystem = Math.max(0, Math.round(systemBaselineTokens));
  let bdSummary = Math.max(0, Math.round(compactedSummaryTokens));
  let bdMessages = Math.max(0, Math.round(messagesAndMediaTokens));
  let providerOverheadTokens = 0;
  const reconciledEstimated = bdSystem + bdSummary + bdMessages;

  if (usageSource === 'provider') {
    if (currentTokens >= reconciledEstimated) {
      providerOverheadTokens = currentTokens - reconciledEstimated;
    } else if (reconciledEstimated > 0) {
      // Preserve exact provider total using Hamilton largest-remainder allocation across buckets
      const rawBuckets = [bdSystem, bdSummary, bdMessages, 0];
      const ratio = currentTokens / reconciledEstimated;
      const scaled = rawBuckets.map((v) => v * ratio);
      const floors = scaled.map((v) => Math.max(0, Math.floor(v)));
      const remainders = scaled.map((v, idx) => ({ idx, rem: v - floors[idx], raw: rawBuckets[idx] }));
      let remaining = currentTokens - floors.reduce((acc, v) => acc + v, 0);
      if (remaining > 0) {
        const order = [...remainders].sort((a, b) => b.rem - a.rem || b.raw - a.raw);
        for (let i = 0; i < order.length && remaining > 0; i += 1) {
          floors[order[i].idx] += 1;
          remaining -= 1;
        }
      } else if (remaining < 0) {
        const order = [...remainders].sort((a, b) => a.rem - b.rem || b.raw - a.raw);
        for (let i = 0; i < order.length && remaining < 0; i += 1) {
          if (floors[order[i].idx] > 0) {
            floors[order[i].idx] -= 1;
            remaining += 1;
          }
        }
      }
      bdSystem = floors[0];
      bdSummary = floors[1];
      bdMessages = floors[2];
      providerOverheadTokens = Math.max(0, floors[3]);
    }
  }

  // Hard invariant (#110): totalTokens === sum of the 4 breakdown buckets (exact integer sum)
  const breakdownSum = bdSystem + bdSummary + bdMessages + providerOverheadTokens;
  if (breakdownSum !== currentTokens) {
    currentTokens = breakdownSum;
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
  const percentUsed = Math.min(999, Math.round((currentTokens / Math.max(1, maxContextTokens)) * 100));
  const thresholdPercentUsed = Math.min(999, Math.round((currentTokens / Math.max(1, thresholdTokens)) * 100));

  return {
    agentId: agent.id,
    sessionId: session.id,
    currentTokens,
    thresholdTokens,
    maxContextTokens,
    percentUsed,
    thresholdPercentUsed,
    estimatedTotalTokens,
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
      systemBaselineTokens: bdSystem,
      compactedSummaryTokens: bdSummary,
      messagesAndMediaTokens: bdMessages,
      providerOverheadTokens,
    },
  };
}

export async function compactActiveSession(params: {
  store: CommandCenterStore;
  router?: CompactorRouterLike;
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
  const keepMaxTurns =
    typeof params.keepRecentTurns === 'number'
      ? Math.max(0, Math.min(50, params.keepRecentTurns))
      : defaultKeep;

  if (uncompacted.length < 2 || uncompacted.length <= keepMaxTurns) {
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

  const { older, kept } = selectMessagesToKeep(uncompacted, {
    maxTurns: keepMaxTurns,
    maxTokens: effective.keepRecentMaxTokens,
    minTurns: typeof params.keepRecentTurns === 'number' ? Math.min(keepMaxTurns, 1) : undefined,
  });
  if (older.length === 0) {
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

  const upToMsgId = older[older.length - 1]?.id ?? null;
  const compactOut = effective.useLlmCompaction
    ? await buildLlmCompactionSummary({
        agent,
        router,
        store,
        priorSummary: session.compactedSummary,
        messages: older,
        focusNote: params.focusNote,
        distillToCoreMemory: effective.distillToCoreMemory,
      })
    : {
        summary: buildStructuredCompactionSummary({
          priorSummary: session.compactedSummary,
          messages: older,
          focusNote: params.focusNote,
        }),
        method: 'heuristic' as const,
        distilledFacts: [],
      };
  const summary = compactOut.summary;

  let distilledFactsCount = 0;
  if (effective.distillToCoreMemory && compactOut.distilledFacts.length > 0) {
    const existing = new Set(
      store.listMemoryItems(agent.id).map((m) => m.content.trim().toLowerCase()),
    );
    for (const fact of compactOut.distilledFacts) {
      if (existing.has(fact.trim().toLowerCase())) continue;
      const saved = store.createMemoryItemWithCap({
        agentId: agent.id,
        tier: 'core',
        category: 'compacted_fact',
        content: fact,
        pinned: false,
      });
      if (saved.saved) {
        existing.add(fact.trim().toLowerCase());
        distilledFactsCount += 1;
      }
    }
  }

  const updatedSession = store.saveSessionCompaction(session.id, {
    summary,
    upToMsgId,
    compactedTurnCount: session.compactedTurnCount + older.length,
  });

  // Reset pooled provider/ACP sessions so the next turn starts cleanly from the compacted summary
  await router?.invalidateAgentSessions?.(agent.id);

  const afterTokens = estimateSessionTokens(kept, summary, {
    systemBaselineTokens: baselineTokens,
    includeHistoricalSteps: false,
  });
  const methodLabel = compactOut.method === 'llm' ? 'LLM semantic' : 'heuristic';
  const distilledNote =
    distilledFactsCount > 0 ? ` Distilled ${distilledFactsCount} fact(s) to Core Memory.` : '';
  const receiptMsg = store.createMessage({
    channelId: session.channelId,
    sessionId: session.id,
    senderType: 'system',
    contentMd: `Context compacted (${source}, ${methodLabel}): summarized **${older.length}** older message(s), kept **${kept.length}** recent message(s) verbatim (~${beforeTokens.toLocaleString()} → ~${afterTokens.toLocaleString()} est. tokens).${distilledNote} Full transcript remains archived in SQLite.`,
    metadata: {
      kind: 'session_compaction',
      source,
      method: compactOut.method,
      distilledFactsCount,
      droppedMessages: older.length,
      keptMessages: kept.length,
      beforeTokens,
      afterTokens,
    },
  });

  const audit = store.logAudit({
    agentId: agent.id,
    actionType: 'context_compacted',
    inputSummary: `source=${source} method=${compactOut.method} session=${session.id} beforeTokens=${beforeTokens}`,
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
    compactionMethod: compactOut.method,
    distilledFactsCount,
    contextUsage: computeAgentContextUsage(store, agent, updatedSession, router),
  };
}

/**
 * Compact active session immediately and return a compact summary result.
 * Accepts both `{ store, agent, channelId, router?, reason? }` and
 * `{ store, agentId, router?, eventBus?, keepRecentTurns?, focusNote?, source? }`
 * for tool parity with `agent_compact_context`.
 */
export async function compactActiveSessionNow(params: {
  store: CommandCenterStore;
  agent?: AgentRecord;
  agentId?: string;
  channelId?: string;
  router?: CompactorRouterLike;
  eventBus?: EventBus;
  reason?: string;
  keepRecentTurns?: number;
  focusNote?: string | null;
  source?: 'manual' | 'auto';
}): Promise<{ compacted: boolean; beforeTokens: number; afterTokens: number; summary?: string }> {
  const { store, router } = params;
  const agent = params.agent ?? (params.agentId ? store.getAgent(params.agentId) ?? undefined : undefined);
  if (!agent) {
    throw new Error(`Agent not found: ${params.agentId ?? 'unknown'}`);
  }
  const agentId = agent.id;
  const session = store.ensureActiveSessionForAgent(agentId);
  const eventBus = params.eventBus ?? new EventBus();
  const beforeSnap = computeAgentContextUsage(store, agent, session, router);
  const res = await compactActiveSession({
    store,
    router,
    eventBus,
    agentId,
    keepRecentTurns: params.keepRecentTurns,
    focusNote: params.focusNote ?? params.reason ?? null,
    source: params.source ?? 'manual',
  });
  if (!res.compacted) {
    return {
      compacted: false,
      beforeTokens: beforeSnap.currentTokens,
      afterTokens: res.afterTokens,
      summary: res.summary ?? undefined,
    };
  }
  return {
    compacted: true,
    beforeTokens: res.beforeTokens,
    afterTokens: res.afterTokens,
    summary: res.summary ?? undefined,
  };
}
