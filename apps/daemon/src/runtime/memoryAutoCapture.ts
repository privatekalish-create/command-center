import type { AgentRecord, MemoryItem, MemoryTier } from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';

export interface ExtractedMemoryCandidate {
  content: string;
  category: string;
  tier: MemoryTier;
  pinned: boolean;
  explicitPin: boolean;
}

const SECRET_LIKE_RE = /(?:sk-[a-zA-Z0-9]{16,}|ghp_[a-zA-Z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|password\s*[:=]\s*\S+|api[_-]?key\s*[:=]\s*\S+|bearer\s+[a-zA-Z0-9._-]{16,})/i;

function normalizeForDedupe(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanupCandidate(raw: string): string {
  return raw
    .replace(/^\s*(?:[-*•]\s*|(?:\d+\.\s*))/, '')
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .trim();
}

/**
 * Deterministically extracts durable preferences, constraints, and decisions from
 * user messages with zero LLM cost. Explicit memory-pin phrasing promotes to core;
 * routine durable preferences go to archive with source='auto'.
 */
export function extractMemoriesFromUserText(userText: string): ExtractedMemoryCandidate[] {
  const text = (userText ?? '').trim();
  if (!text || text.length < 8) return [];
  if (SECRET_LIKE_RE.test(text)) return [];

  const results: ExtractedMemoryCandidate[] = [];
  const seen = new Set<string>();
  const explicitPinRe = /\b(?:pin this|pin it|save (?:this )?to core|remember this permanently|store in core memory|keep this in core)\b/i;
  const isExplicitPinRequest = explicitPinRe.test(text);

  const add = (rawContent: string, category: string, explicitPin: boolean) => {
    const cleaned = cleanupCandidate(rawContent);
    if (cleaned.length < 8 || cleaned.length > 400) return;
    if (SECRET_LIKE_RE.test(cleaned)) return;
    const key = normalizeForDedupe(cleaned);
    if (!key || seen.has(key)) return;
    seen.add(key);
    results.push({
      content: cleaned,
      category,
      tier: explicitPin ? 'core' : 'archive',
      pinned: explicitPin,
      explicitPin,
    });
  };

  // Split user text into statements/lines to isolate durable directives cleanly
  const segments = text
    .split(/\r?\n|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const pinPrefixRe = /^(?:please\s+)?(?:remember(?:\s+this)?(?:\s+permanently)?|pin this|pin it|save (?:this )?to core)[:\s,-]+(.+)$/i;
  const durableRe = /\b(?:always|never|prefer|from now on|going forward|don't|do not|must|must not|remember that|keep in mind|decision:|constraint:|rule:|use .+ instead of|default to|stop using)\b/i;

  for (const seg of segments) {
    if (seg.length < 8 || seg.length > 400) continue;
    const pinMatch = seg.match(pinPrefixRe);
    if (pinMatch && pinMatch[1]) {
      add(pinMatch[1], 'preference', true);
      continue;
    }
    if (durableRe.test(seg)) {
      const category = /\b(?:don't|do not|never|must not|constraint)\b/i.test(seg)
        ? 'constraint'
        : /\b(?:decided|decision:)\b/i.test(seg)
          ? 'decision'
          : 'preference';
      add(seg, category, isExplicitPinRequest);
    }
  }

  // Also handle multi-line pin requests where the directive itself doesn't contain "always/never"
  if (isExplicitPinRequest && results.length === 0) {
    const stripped = cleanupCandidate(text.replace(explicitPinRe, '').trim());
    if (stripped.length >= 8 && stripped.length <= 400) {
      add(stripped, 'preference', true);
    }
  }

  return results;
}

export function runMemoryAutoCapture(params: {
  store: CommandCenterStore;
  agent: AgentRecord;
  userText: string;
  assistantText?: string;
  tainted?: boolean;
}): MemoryItem[] {
  const { store, agent, userText, tainted } = params;
  if (tainted) return [];
  const settings = store.getGlobalSettings();
  if (settings.contextMemory?.autoCaptureMemories === false) return [];

  const candidates = extractMemoriesFromUserText(userText);
  if (candidates.length === 0) return [];

  const existing = store.listMemoryItems(agent.id, { includeUndone: true });
  const existingKeys = new Set(
    existing
      .filter((m) => !m.undoneAt)
      .map((m) => normalizeForDedupe(m.content)),
  );
  // Do not re-capture items the user explicitly undid
  const undoneKeys = new Set(
    existing
      .filter((m) => Boolean(m.undoneAt))
      .map((m) => normalizeForDedupe(m.content)),
  );

  const savedItems: MemoryItem[] = [];
  const now = new Date().toISOString();
  for (const cand of candidates) {
    const key = normalizeForDedupe(cand.content);
    if (!key || existingKeys.has(key) || undoneKeys.has(key)) continue;
    // Also skip if an existing memory already contains or is contained by the candidate content
    const overlapsExisting = existing.some((m) => {
      if (m.undoneAt) return false;
      const ek = normalizeForDedupe(m.content);
      return ek.length >= 12 && (ek.includes(key) || key.includes(ek));
    });
    if (overlapsExisting) continue;

    const res = store.createMemoryItemWithCap({
      agentId: agent.id,
      tier: cand.tier,
      category: cand.category,
      content: cand.content,
      pinned: cand.pinned,
      source: 'auto',
      autoCapturedAt: now,
    });
    if (res.saved && res.item) {
      savedItems.push(res.item);
      existingKeys.add(key);
    }
  }
  return savedItems;
}
