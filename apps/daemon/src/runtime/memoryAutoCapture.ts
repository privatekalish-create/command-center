import type {
  AgentRecord,
  MemoryAutoCaptureStatus,
  MemoryItem,
  NormalizedMemoryTier,
} from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';

export interface ExtractedMemoryCandidate {
  content: string;
  category: string;
  tier: NormalizedMemoryTier;
  pinned: boolean;
  explicitPin: boolean;
}

export interface MemoryAutoCaptureRunResult {
  captured: MemoryItem[];
  status: MemoryAutoCaptureStatus['lastStatus'];
  skipReason: string | null;
}

const SECRET_LIKE_RE =
  /(?:sk-[a-zA-Z0-9]{16,}|ghp_[a-zA-Z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|password\s*[:=]\s*\S+|api[_-]?key\s*[:=]\s*\S+|bearer\s+[a-zA-Z0-9._-]{12,}|secret\s*[:=]\s*\S+)/i;

const GREETING_ONLY_RE =
  /^(?:hi|hello|hey|yo|howdy|good\s+(?:morning|afternoon|evening)|thanks|thank\s+you|ok|okay|sure|got\s+it)\b/i;

const QUESTION_PREFIX_RE =
  /^(?:what|how|why|when|where|who|whom|whose|which|can|could|would|should|shall|is|are|was|were|do|does|did|have|has|will)\b/i;

/**
 * Linear-time trailing punctuation stripper. Eliminates polynomial ReDoS
 * (CodeQL js/polynomial-redos #107) from unbounded `[.!?]+$` scans.
 */
function stripTrailingPunctuation(input: string): string {
  let end = input.length;
  while (end > 0) {
    const ch = input.charCodeAt(end - 1);
    if (ch === 46 || ch === 33 || ch === 63) {
      end -= 1;
    } else {
      break;
    }
  }
  return input.slice(0, end);
}

function stripLeadingBulletOrNumber(raw: string): string {
  let idx = 0;
  const len = raw.length;
  while (idx < len && (raw[idx] === ' ' || raw[idx] === '\t')) idx += 1;
  if (idx < len && (raw[idx] === '-' || raw[idx] === '*' || raw[idx] === '\u2022')) {
    idx += 1;
    if (idx < len && (raw[idx] === ' ' || raw[idx] === '\t')) idx += 1;
    return raw.slice(idx);
  }
  const numStart = idx;
  while (idx < len && raw.charCodeAt(idx) >= 48 && raw.charCodeAt(idx) <= 57) idx += 1;
  if (idx > numStart && idx < len && raw[idx] === '.') {
    idx += 1;
    if (idx < len && (raw[idx] === ' ' || raw[idx] === '\t')) idx += 1;
    return raw.slice(idx);
  }
  return raw;
}

function collapseWhitespaceLinear(input: string): string {
  const out: string[] = [];
  let inSpace = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      if (!inSpace && out.length > 0) {
        out.push(' ');
        inSpace = true;
      }
    } else {
      out.push(ch);
      inSpace = false;
    }
  }
  if (out.length > 0 && out[out.length - 1] === ' ') out.pop();
  return out.join('');
}

function cleanupCandidate(raw: string): string {
  const strippedBullet = stripLeadingBulletOrNumber(raw);
  const collapsed = collapseWhitespaceLinear(strippedBullet);
  return stripTrailingPunctuation(collapsed).trim();
}

function normalizeForDedupe(text: string): string {
  const lower = text.toLowerCase();
  const chars: string[] = [];
  let prevSpace = false;
  for (let i = 0; i < lower.length; i += 1) {
    const code = lower.charCodeAt(i);
    const isAlphaNum =
      (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
    if (isAlphaNum) {
      chars.push(lower[i]);
      prevSpace = false;
    } else if (!prevSpace && chars.length > 0) {
      chars.push(' ');
      prevSpace = true;
    }
  }
  while (chars.length > 0 && chars[chars.length - 1] === ' ') chars.pop();
  return chars.join('');
}

function tokenSet(normalized: string): Set<string> {
  const tokens = normalized.split(' ').filter((t) => t.length >= 2);
  return new Set(tokens);
}

function hasTokenOverlap(candidateNorm: string, existingNorm: string): boolean {
  if (!candidateNorm || !existingNorm) return false;
  if (candidateNorm === existingNorm) return true;
  if (existingNorm.length >= 12 && (existingNorm.includes(candidateNorm) || candidateNorm.includes(existingNorm))) {
    return true;
  }
  const candTokens = tokenSet(candidateNorm);
  const existTokens = tokenSet(existingNorm);
  if (candTokens.size < 2 || existTokens.size < 2) return false;
  let shared = 0;
  for (const tok of candTokens) {
    if (existTokens.has(tok)) shared += 1;
  }
  const denom = Math.min(candTokens.size, existTokens.size);
  return shared >= 2 && shared / denom >= 0.75;
}

function isGreetingOrQuestion(segment: string): boolean {
  const trimmed = segment.trim();
  if (!trimmed) return true;
  const withoutLead = stripLeadingBulletOrNumber(trimmed).trim();
  if (withoutLead.endsWith('?')) return true;
  if (GREETING_ONLY_RE.test(withoutLead) && withoutLead.length < 28) return true;
  if (QUESTION_PREFIX_RE.test(withoutLead) && withoutLead.endsWith('?')) return true;
  return false;
}

function splitSegmentsLinear(text: string): string[] {
  const segments: string[] = [];
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const trimmedLine = line.trim();
    if (!trimmedLine) continue;
    let start = 0;
    for (let i = 0; i < trimmedLine.length; i += 1) {
      const ch = trimmedLine[i];
      if ((ch === '.' || ch === '!' || ch === '?') && i + 1 < trimmedLine.length) {
        const next = trimmedLine[i + 1];
        if (next === ' ' || next === '\t') {
          const part = trimmedLine.slice(start, i + 1).trim();
          if (part) segments.push(part);
          start = i + 1;
        }
      }
    }
    const tail = trimmedLine.slice(start).trim();
    if (tail) segments.push(tail);
  }
  return segments;
}

function classifyCategory(segment: string): string {
  if (/\b(?:don'?t|do not|never|must not|constraint:|avoid)\b/i.test(segment)) return 'constraint';
  if (/\b(?:decision:|decided to)\b/i.test(segment)) return 'decision';
  if (/\b(?:my name is|i work on|my timezone|i am based in)\b/i.test(segment)) return 'identity';
  if (/\b(?:our repo|our stack|we use|tech stack)\b/i.test(segment)) return 'stack';
  return 'preference';
}

/**
 * Deterministically extracts durable identity, preferences, stack choices,
 * decisions, and constraints from user messages with zero LLM cost.
 * Explicit pin phrasing promotes to 'essential'; routine durable facts go to 'searchable'.
 */
export function extractMemoriesFromUserText(userText: string): ExtractedMemoryCandidate[] {
  const text = (userText ?? '').trim();
  if (!text || text.length < 8) return [];
  if (SECRET_LIKE_RE.test(text)) return [];

  const results: ExtractedMemoryCandidate[] = [];
  const seen = new Set<string>();
  const explicitPinRe =
    /\b(?:pin this|pin it|save (?:this )?to core|remember this permanently|store in core memory|keep this in core)\b/i;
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
      tier: explicitPin ? 'essential' : 'searchable',
      pinned: explicitPin,
      explicitPin,
    });
  };

  const segments = splitSegmentsLinear(text);

  const pinPrefixRe =
    /^(?:please\s+)?(?:remember(?:\s+this)?(?:\s+permanently)?|pin this|pin it|save (?:this )?to core)\s*[:\s,-]+(.+)$/i;
  const durableRe =
    /\b(?:always|never|prefer|from now on|going forward|don'?t|do not|must not|constraint:|decision:|remember\b|keep in mind|my name is|i prefer|we use|our repo|our stack|my timezone|i work on|default to|stop using)\b/i;

  for (const seg of segments) {
    if (seg.length < 8 || seg.length > 400) continue;
    if (SECRET_LIKE_RE.test(seg)) continue;
    if (isGreetingOrQuestion(seg)) continue;

    const pinMatch = pinPrefixRe.exec(seg);
    if (pinMatch && pinMatch[1]) {
      const inner = pinMatch[1].trim();
      if (!isGreetingOrQuestion(inner)) {
        add(inner, classifyCategory(inner), true);
      }
      continue;
    }
    if (durableRe.test(seg)) {
      add(seg, classifyCategory(seg), isExplicitPinRequest);
    }
  }

  if (isExplicitPinRequest && results.length === 0) {
    const stripped = cleanupCandidate(text.replace(explicitPinRe, '').trim());
    if (stripped.length >= 8 && stripped.length <= 400 && !isGreetingOrQuestion(stripped)) {
      add(stripped, classifyCategory(stripped), true);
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
}): MemoryAutoCaptureRunResult {
  const { store, agent, userText, tainted } = params;
  if (tainted) {
    return { captured: [], status: 'skipped', skipReason: 'Tainted input rejected' };
  }
  const settings = store.getGlobalSettings();
  if (settings.contextMemory?.autoCaptureMemories === false) {
    return { captured: [], status: 'disabled', skipReason: 'Auto-capture disabled in settings' };
  }

  const candidates = extractMemoriesFromUserText(userText);
  if (candidates.length === 0) {
    return { captured: [], status: 'no_candidates', skipReason: null };
  }

  const existing = store.listMemoryItems(agent.id, { includeUndone: true });
  const existingKeys = existing.map((m) => normalizeForDedupe(m.content));

  const savedItems: MemoryItem[] = [];
  const now = new Date().toISOString();

  for (const cand of candidates) {
    const key = normalizeForDedupe(cand.content);
    if (!key) continue;
    const overlaps = existingKeys.some((ek) => hasTokenOverlap(key, ek));
    if (overlaps) continue;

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
      existingKeys.push(key);
    }
  }

  if (savedItems.length === 0) {
    return { captured: [], status: 'skipped', skipReason: 'Duplicate of existing memory' };
  }
  return { captured: savedItems, status: 'captured', skipReason: null };
}
