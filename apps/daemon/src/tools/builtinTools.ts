import crypto from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import {
  ACCENT_PRESET_IDS,
  AGENT_ICON_IDS,
  APP_VERSION,
  AppChangelogQuerySchema,
  AppearanceSettingsPatchSchema,
  BACKGROUND_PRESET_IDS,
  BackgroundSourceSchema,
  CreateRoutineInputSchema,
  DashboardWidgetInputSchema,
  ImportAgentInputSchema,
  normalizeMemoryTier,
  parseStrictDashboardWidgetInput,
  queryAppChangelog,
  FeedbackKindSchema,
  FeedbackSeveritySchema,
  FeedbackStatusSchema,
  ReplayTaughtSkillInputSchema,
  TableColumnDefSchema,
  TableQueryFilterSchema,
  TableQuerySortSchema,
  UpdateFeedbackReportInputSchema,
  WebSearchInputSchema,
  WebSearchResponseSchema,
  validateSharedRowData,
  normalizeAgentEnvironmentConfig,
  SweepTablesInputSchema,
  type AgentInboxMessageRecord,
  type AgentRecord,
  type AppearanceSettings,
  type BackgroundAssetRecord,
  type BuiltInToolMetadata,
  type ChannelWithMembers,
  type DashboardWidgetInput,
  type FeedbackKind,
  type FeedbackSeverity,
  type FeedbackStatus,
  type HtmlCardAttachment,
  type MemoryTier,
  type MessageRecord,
  type ReasoningEffort,
  type SkillProvenance,
  type SkillStatus,
  type SweepTablesInput,
  type SweepTablesResult,
  type TableColumnDef,
  type WebSearchInput,
  type WebSearchResponse,
  type WebSearchResult,
} from '@command-center/shared';
import { computeNextRun } from '../automation/cronParser.js';
import type { RoutineScheduler } from '../automation/routineScheduler.js';
import { generateWebhookSecret, hashWebhookSecret } from '../automation/webhookRouter.js';
import type { ToolDescriptor } from '../providers/types.js';
import type { BrowserManager } from '../browser/browserManager.js';
import type { BrowserSnapshotResult } from '../browser/snapshotEngine.js';
import { TeachRecorder } from '../browser/teachRecorder.js';
import type { ComposioService } from '../connectors/composioService.js';
import type { CommandCenterStore } from '../db/database.js';
import type { ContainerDesktopRuntime } from '../env/containerDesktopRuntime.js';
import type { EnvironmentRuntime } from '../env/environmentRuntime.js';
import { getHostDesktopDriver } from '../env/hostDesktopDriver.js';
import type { SandboxRegistry } from '../env/sandboxRegistry.js';
import type { ModelRouter } from '../providers/modelRouter.js';
import { getProviderFamily } from '../providers/providerCatalog.js';
import { importExternalAgent } from '../runtime/agentImporter.js';
import { provisionAgent } from '../runtime/agentProvisioner.js';
import type { EventBus } from '../runtime/eventBus.js';
import {
  buildPrefilledGitHubIssueUrl,
  collectSanitizedDiagnostics,
  formatFeedbackMarkdown,
  resolveEffectiveRelayUrl,
  sanitizeFeedbackField,
  submitFeedbackToGitHub,
} from '../runtime/feedbackService.js';
import { compactActiveSessionNow, computeAgentContextUsage } from '../runtime/sessionCompactor.js';
import type { WorkspaceManager } from '../runtime/workspaceManager.js';
import type { ApprovalGate } from '../safety/approvalGate.js';
import type { SecretRedactor } from '../vault/secretRedactor.js';
import type { VaultService } from '../vault/vaultService.js';

const UI_ACCENT_PRESETS: ReadonlyArray<{
  id: string;
  label: string;
  accentColor: string;
  surfaceTint: string;
  userBubbleColor: string;
  agentBubbleColor: string;
}> = [
  { id: 'slate-blue', label: 'Slate Blue', accentColor: '#60a5fa', surfaceTint: '#11141b', userBubbleColor: '#1d3557', agentBubbleColor: '#191e29' },
  { id: 'emerald', label: 'Emerald', accentColor: '#22c55e', surfaceTint: '#0e1713', userBubbleColor: '#123824', agentBubbleColor: '#14201a' },
  { id: 'amber', label: 'Amber', accentColor: '#f59e0b', surfaceTint: '#17140f', userBubbleColor: '#3b2b10', agentBubbleColor: '#211c15' },
  { id: 'crimson', label: 'Crimson', accentColor: '#ef4444', surfaceTint: '#171012', userBubbleColor: '#3d151b', agentBubbleColor: '#211619' },
  { id: 'violet', label: 'Violet', accentColor: '#a78bfa', surfaceTint: '#13111a', userBubbleColor: '#2d204d', agentBubbleColor: '#1c1826' },
  { id: 'neutral', label: 'Neutral', accentColor: '#94a3b8', surfaceTint: '#121316', userBubbleColor: '#272b33', agentBubbleColor: '#1b1d22' },
];

const UI_BACKGROUND_PRESETS: ReadonlyArray<{ id: string; label: string; description: string }> = [
  { id: 'subtle-grid', label: 'Subtle Grid', description: 'Fine architectural grid lines' },
  { id: 'radial-aurora', label: 'Radial Aurora', description: 'Soft ambient corner glow' },
  { id: 'dot-matrix', label: 'Dot Matrix', description: 'Clean drafting dot field' },
  { id: 'horizon-glow', label: 'Horizon Glow', description: 'Warm bottom gradient wash' },
  { id: 'blueprint-mesh', label: 'Blueprint Mesh', description: 'Dual-scale technical mesh' },
];

const MAX_UI_BG_BYTES = 15 * 1024 * 1024;
const BG_EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

function isHtmlNameChar(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 45 || // -
    code === 95 || // _
    code === 58 // :
  );
}

function isHtmlSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function hasDangerousUriScheme(rawValue: string): boolean {
  let compact = '';
  for (let i = 0; i < rawValue.length; i += 1) {
    const c = rawValue.charCodeAt(i);
    if (c <= 32) continue;
    compact += rawValue[i].toLowerCase();
  }
  return (
    compact.startsWith('javascript:') ||
    compact.startsWith('vbscript:') ||
    compact.startsWith('data:')
  );
}

function findTagCloseIndex(html: string, startAfterLt: number): number {
  let quote: number = 0;
  for (let i = startAfterLt; i < html.length; i += 1) {
    const c = html.charCodeAt(i);
    if (quote !== 0) {
      if (c === quote) quote = 0;
      continue;
    }
    if (c === 34 || c === 39) {
      quote = c;
    } else if (c === 62) {
      return i;
    }
  }
  return -1;
}

function sanitizeHtmlTagAttributes(tagText: string): string {
  // tagText starts with '<' and ends with '>'
  if (tagText.length < 3 || tagText[1] === '/' || tagText[1] === '!' || tagText[1] === '?') {
    return tagText;
  }
  let pos = 1;
  while (pos < tagText.length && isHtmlNameChar(tagText.charCodeAt(pos))) pos += 1;
  const tagName = tagText.slice(1, pos);
  if (!tagName) return tagText;

  const endLimit = tagText.endsWith('/>') ? tagText.length - 2 : tagText.length - 1;
  const keptAttrs: string[] = [];

  while (pos < endLimit) {
    while (pos < endLimit && (isHtmlSpace(tagText.charCodeAt(pos)) || tagText[pos] === '/')) pos += 1;
    if (pos >= endLimit) break;

    const nameStart = pos;
    while (
      pos < endLimit &&
      !isHtmlSpace(tagText.charCodeAt(pos)) &&
      tagText[pos] !== '=' &&
      tagText[pos] !== '/' &&
      tagText[pos] !== '>'
    ) {
      pos += 1;
    }
    const attrName = tagText.slice(nameStart, pos);
    if (!attrName) {
      pos += 1;
      continue;
    }
    const attrNameLower = attrName.toLowerCase();

    while (pos < endLimit && isHtmlSpace(tagText.charCodeAt(pos))) pos += 1;
    let rawAttrSlice = attrName;
    let attrValUnquoted = '';
    if (pos < endLimit && tagText[pos] === '=') {
      pos += 1;
      while (pos < endLimit && isHtmlSpace(tagText.charCodeAt(pos))) pos += 1;
      const valStart = pos;
      if (pos < endLimit && (tagText[pos] === '"' || tagText[pos] === "'")) {
        const q = tagText[pos];
        pos += 1;
        const innerStart = pos;
        while (pos < endLimit && tagText[pos] !== q) pos += 1;
        attrValUnquoted = tagText.slice(innerStart, pos);
        if (pos < endLimit && tagText[pos] === q) pos += 1;
        rawAttrSlice = `${attrName}=${tagText.slice(valStart, pos)}`;
      } else {
        while (pos < endLimit && !isHtmlSpace(tagText.charCodeAt(pos))) pos += 1;
        attrValUnquoted = tagText.slice(valStart, pos);
        rawAttrSlice = `${attrName}=${attrValUnquoted}`;
      }
    }

    // Drop inline event handlers (on*), dangerous URI schemes, and embedded script tags in attribute values
    if (attrNameLower.startsWith('on')) continue;
    if (attrValUnquoted && hasDangerousUriScheme(attrValUnquoted)) continue;
    if (attrValUnquoted && attrValUnquoted.toLowerCase().includes('<script')) continue;
    keptAttrs.push(rawAttrSlice);
  }

  const suffix = tagText.endsWith('/>') ? ' />' : '>';
  return keptAttrs.length > 0 ? `<${tagName} ${keptAttrs.join(' ')}${suffix}` : `<${tagName}${suffix}`;
}

function stripScriptTagsOnce(html: string): string {
  const lower = html.toLowerCase();
  const out: string[] = [];
  let i = 0;

  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      out.push(html.slice(i));
      break;
    }
    if (lt > i) {
      out.push(html.slice(i, lt));
    }

    // Check for `<script` open tag (followed by delimiter or EOF)
    if (lower.startsWith('<script', lt)) {
      const afterName = lt + 7;
      const nextCode = afterName < lower.length ? lower.charCodeAt(afterName) : 0;
      const isScriptOpen =
        afterName >= lower.length || !isHtmlNameChar(nextCode);
      if (isScriptOpen) {
        const openEnd = findTagCloseIndex(html, afterName);
        if (openEnd === -1) {
          // Unclosed `<script...` extends to end of input
          break;
        }
        const isSelfClosing = html.slice(lt, openEnd + 1).trimEnd().endsWith('/>');
        // Scan forward for a matching `</script` closing tag (allowing arbitrary attrs/whitespace before `>`)
        let searchPos = openEnd + 1;
        let closedAt = -1;
        while (searchPos < lower.length) {
          const closeIdx = lower.indexOf('</script', searchPos);
          if (closeIdx === -1) break;
          const afterCloseName = closeIdx + 8;
          const closeNextCode = afterCloseName < lower.length ? lower.charCodeAt(afterCloseName) : 0;
          if (afterCloseName >= lower.length || !isHtmlNameChar(closeNextCode)) {
            const closeGt = html.indexOf('>', afterCloseName);
            closedAt = closeGt === -1 ? html.length : closeGt + 1;
            break;
          }
          searchPos = afterCloseName;
        }
        if (closedAt !== -1) {
          i = closedAt;
        } else if (isSelfClosing) {
          i = openEnd + 1;
        } else {
          // Unclosed `<script>...` with no closing tag — strip remainder safely
          break;
        }
        continue;
      }
    }

    // Check for stray `</script...>` closing tags (with arbitrary whitespace/attributes)
    if (lower.startsWith('</script', lt)) {
      const afterCloseName = lt + 8;
      const nextCode = afterCloseName < lower.length ? lower.charCodeAt(afterCloseName) : 0;
      if (afterCloseName >= lower.length || !isHtmlNameChar(nextCode)) {
        const closeGt = html.indexOf('>', afterCloseName);
        if (closeGt === -1) break;
        i = closeGt + 1;
        continue;
      }
    }

    const gt = findTagCloseIndex(html, lt + 1);
    if (gt === -1) {
      const nextLt = html.indexOf('<', lt + 1);
      if (nextLt !== -1) {
        out.push(html.slice(lt, nextLt));
        i = nextLt;
        continue;
      }
      out.push(html.slice(lt));
      break;
    }
    // If another unquoted '<' appears before '>', this '<' is not a valid complete tag
    // (e.g. nested smuggling like `<scr<script>ipt>`). Emit up to the inner '<' and re-parse from there.
    let innerLt = -1;
    let quoteChar = 0;
    for (let k = lt + 1; k < gt; k += 1) {
      const code = html.charCodeAt(k);
      if (quoteChar !== 0) {
        if (code === quoteChar) quoteChar = 0;
        continue;
      }
      if (code === 34 || code === 39) {
        quoteChar = code;
      } else if (code === 60) {
        innerLt = k;
        break;
      }
    }
    if (innerLt !== -1) {
      out.push(html.slice(lt, innerLt));
      i = innerLt;
      continue;
    }
    out.push(sanitizeHtmlTagAttributes(html.slice(lt, gt + 1)));
    i = gt + 1;
  }

  return out.join('');
}

/**
 * Strictly linear, zero-regex fixed-point HTML backdrop sanitizer (#96, #97, #98).
 * Strips all `<script...>` / `</script...>` blocks (including nested smuggling and
 * arbitrary closing-tag attributes), inline `on*` event handlers, and `javascript:` URIs.
 */
export function stripScriptTags(html: string): string {
  let current = String(html ?? '');
  let prev = '';
  let passes = 0;
  do {
    prev = current;
    current = stripScriptTagsOnce(prev);
    passes += 1;
  } while (current !== prev && passes < 16);
  return current;
}

function trimEdgeDashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) === 45) start += 1;
  while (end > start && value.charCodeAt(end - 1) === 45) end -= 1;
  return value.slice(start, end);
}

// ============================================================================
// Linear-Time Thompson NFA Regex Engine for `workspace_search` (CodeQL #104)
// Zero `new RegExp(userInput)` calls — guaranteed O(pattern * line) time.
// ============================================================================

type NfaNode =
  | { kind: 'match' }
  | { kind: 'split'; out1: number; out2: number }
  | { kind: 'anchor_start'; out: number }
  | { kind: 'anchor_end'; out: number }
  | { kind: 'char'; test: (ch: string) => boolean; out: number };

const MAX_SAFE_REGEX_PATTERN_LEN = 200;
const MAX_SAFE_REGEX_STATES = 384;
const MAX_SAFE_REGEX_REPEAT = 64;

function makeEscapeCharPredicate(escaped: string): (ch: string) => boolean {
  switch (escaped) {
    case 'd':
      return (c) => c >= '0' && c <= '9';
    case 'D':
      return (c) => !(c >= '0' && c <= '9');
    case 'w':
      return (c) =>
        (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c === '_';
    case 'W':
      return (c) =>
        !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c === '_');
    case 's':
      return (c) => c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '\f' || c === '\v';
    case 'S':
      return (c) => !(c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '\f' || c === '\v');
    case 't':
      return (c) => c === '\t';
    case 'n':
      return (c) => c === '\n';
    case 'r':
      return (c) => c === '\r';
    default: {
      const target = escaped.toLowerCase();
      return (c) => c === target;
    }
  }
}

export function compileSafeLinearRegex(pattern: string): (line: string) => boolean {
  if (pattern.length === 0) {
    return () => true;
  }
  if (pattern.length > MAX_SAFE_REGEX_PATTERN_LEN) {
    throw new Error(
      `Regex pattern exceeds maximum length of ${MAX_SAFE_REGEX_PATTERN_LEN} characters.`,
    );
  }

  const nodes: NfaNode[] = [];
  const addNode = (node: NfaNode): number => {
    if (nodes.length >= MAX_SAFE_REGEX_STATES) {
      throw new Error('Regex pattern is too complex (exceeds linear NFA state limit).');
    }
    const id = nodes.length;
    nodes.push(node);
    return id;
  };

  interface Fragment {
    start: number;
    outs: Array<{ nodeId: number; field: 'out' | 'out1' | 'out2' }>;
  }

  const patch = (outs: Fragment['outs'], target: number): void => {
    for (const ref of outs) {
      const node = nodes[ref.nodeId];
      if (ref.field === 'out' && 'out' in node) node.out = target;
      else if (ref.field === 'out1' && node.kind === 'split') node.out1 = target;
      else if (ref.field === 'out2' && node.kind === 'split') node.out2 = target;
    }
  };

  let pos = 0;

  const parseCharClass = (): (ch: string) => boolean => {
    pos += 1; // skip '['
    let negated = false;
    if (pos < pattern.length && pattern[pos] === '^') {
      negated = true;
      pos += 1;
    }
    const predicates: Array<(ch: string) => boolean> = [];
    let first = true;
    while (pos < pattern.length && (first || pattern[pos] !== ']')) {
      first = false;
      let startChar: string | null = null;
      if (pattern[pos] === '\\') {
        pos += 1;
        if (pos >= pattern.length) throw new Error('Trailing backslash inside character class.');
        const esc = pattern[pos];
        pos += 1;
        if ('dDwWsS'.includes(esc)) {
          predicates.push(makeEscapeCharPredicate(esc));
          continue;
        }
        startChar =
          esc === 't' ? '\t' : esc === 'n' ? '\n' : esc === 'r' ? '\r' : esc.toLowerCase();
      } else {
        startChar = pattern[pos].toLowerCase();
        pos += 1;
      }

      if (pos + 1 < pattern.length && pattern[pos] === '-' && pattern[pos + 1] !== ']') {
        pos += 1; // skip '-'
        let endChar: string;
        if (pattern[pos] === '\\') {
          pos += 1;
          if (pos >= pattern.length) throw new Error('Trailing backslash in character range.');
          endChar = pattern[pos].toLowerCase();
          pos += 1;
        } else {
          endChar = pattern[pos].toLowerCase();
          pos += 1;
        }
        const lo = Math.min(startChar.charCodeAt(0), endChar.charCodeAt(0));
        const hi = Math.max(startChar.charCodeAt(0), endChar.charCodeAt(0));
        predicates.push((c) => {
          const code = c.charCodeAt(0);
          return code >= lo && code <= hi;
        });
      } else {
        const lit = startChar;
        predicates.push((c) => c === lit);
      }
    }
    if (pos >= pattern.length || pattern[pos] !== ']') {
      throw new Error('Unterminated character class "[".');
    }
    pos += 1; // skip ']'
    return (c) => {
      const matched = predicates.some((fn) => fn(c));
      return negated ? !matched : matched;
    };
  };

  // AST nodes so bounded `{m,n}` repetition can clone sub-expressions cleanly without mutating shared states
  type Ast =
    | { type: 'empty' }
    | { type: 'anchor_start' }
    | { type: 'anchor_end' }
    | { type: 'char'; test: (ch: string) => boolean }
    | { type: 'seq'; items: Ast[] }
    | { type: 'alt'; branches: Ast[] }
    | { type: 'star'; inner: Ast }
    | { type: 'plus'; inner: Ast }
    | { type: 'opt'; inner: Ast }
    | { type: 'repeat'; inner: Ast; min: number; max: number | null };

  const parseAtom = (): Ast => {
    const ch = pattern[pos];
    if (ch === '(') {
      pos += 1;
      if (pattern.startsWith('?:', pos)) pos += 2;
      const inner = parseAlt();
      if (pos >= pattern.length || pattern[pos] !== ')') {
        throw new Error('Unmatched "(" in regex pattern.');
      }
      pos += 1;
      return inner;
    }
    if (ch === '[') {
      return { type: 'char', test: parseCharClass() };
    }
    if (ch === '^') {
      pos += 1;
      return { type: 'anchor_start' };
    }
    if (ch === '$') {
      pos += 1;
      return { type: 'anchor_end' };
    }
    if (ch === '.') {
      pos += 1;
      return { type: 'char', test: (c) => c !== '\n' && c !== '\r' };
    }
    if (ch === '\\') {
      pos += 1;
      if (pos >= pattern.length) throw new Error('Trailing backslash in regex pattern.');
      const esc = pattern[pos];
      pos += 1;
      return { type: 'char', test: makeEscapeCharPredicate(esc) };
    }
    if (ch === '*' || ch === '+' || ch === '?' || ch === ')') {
      throw new Error(`Unexpected token "${ch}" at position ${pos} in regex pattern.`);
    }
    pos += 1;
    const lowerCh = ch.toLowerCase();
    return { type: 'char', test: (c) => c === lowerCh };
  };

  const parseQuantified = (): Ast => {
    let node = parseAtom();
    while (pos < pattern.length) {
      const q = pattern[pos];
      if (q === '*') {
        pos += 1;
        if (pos < pattern.length && pattern[pos] === '?') pos += 1;
        node = { type: 'star', inner: node };
      } else if (q === '+') {
        pos += 1;
        if (pos < pattern.length && pattern[pos] === '?') pos += 1;
        node = { type: 'plus', inner: node };
      } else if (q === '?') {
        pos += 1;
        if (pos < pattern.length && pattern[pos] === '?') pos += 1;
        node = { type: 'opt', inner: node };
      } else if (q === '{') {
        const closeBrace = pattern.indexOf('}', pos + 1);
        if (closeBrace === -1) break;
        const inner = pattern.slice(pos + 1, closeBrace);
        const m = inner.match(/^(\d{1,3})(?:,(\d{0,3}))?$/);
        if (!m) break;
        const min = Number(m[1]);
        const max = m[2] === undefined ? min : m[2] === '' ? null : Number(m[2]);
        if (min > MAX_SAFE_REGEX_REPEAT || (max !== null && (max > MAX_SAFE_REGEX_REPEAT || max < min))) {
          throw new Error(`Invalid or excessive quantifier "{${inner}}" (max ${MAX_SAFE_REGEX_REPEAT}).`);
        }
        pos = closeBrace + 1;
        if (pos < pattern.length && pattern[pos] === '?') pos += 1;
        node = { type: 'repeat', inner: node, min, max };
      } else {
        break;
      }
    }
    return node;
  };

  const parseSeq = (): Ast => {
    const items: Ast[] = [];
    while (pos < pattern.length && pattern[pos] !== '|' && pattern[pos] !== ')') {
      items.push(parseQuantified());
    }
    if (items.length === 0) return { type: 'empty' };
    if (items.length === 1) return items[0];
    return { type: 'seq', items };
  };

  const parseAlt = (): Ast => {
    const branches: Ast[] = [parseSeq()];
    while (pos < pattern.length && pattern[pos] === '|') {
      pos += 1;
      branches.push(parseSeq());
    }
    if (branches.length === 1) return branches[0];
    return { type: 'alt', branches };
  };

  const ast = parseAlt();
  if (pos !== pattern.length) {
    throw new Error(`Unexpected "${pattern[pos]}" at position ${pos} in regex pattern.`);
  }

  const compileAst = (node: Ast): Fragment => {
    switch (node.type) {
      case 'empty': {
        const id = addNode({ kind: 'split', out1: -1, out2: -1 });
        // Degenerate epsilon pass-through via single out1; set out2 to -1 (ignored)
        return { start: id, outs: [{ nodeId: id, field: 'out1' }] };
      }
      case 'anchor_start': {
        const id = addNode({ kind: 'anchor_start', out: -1 });
        return { start: id, outs: [{ nodeId: id, field: 'out' }] };
      }
      case 'anchor_end': {
        const id = addNode({ kind: 'anchor_end', out: -1 });
        return { start: id, outs: [{ nodeId: id, field: 'out' }] };
      }
      case 'char': {
        const id = addNode({ kind: 'char', test: node.test, out: -1 });
        return { start: id, outs: [{ nodeId: id, field: 'out' }] };
      }
      case 'seq': {
        let cur = compileAst(node.items[0]);
        for (let i = 1; i < node.items.length; i += 1) {
          const next = compileAst(node.items[i]);
          patch(cur.outs, next.start);
          cur = { start: cur.start, outs: next.outs };
        }
        return cur;
      }
      case 'alt': {
        let cur = compileAst(node.branches[0]);
        for (let i = 1; i < node.branches.length; i += 1) {
          const rhs = compileAst(node.branches[i]);
          const sp = addNode({ kind: 'split', out1: cur.start, out2: rhs.start });
          cur = { start: sp, outs: [...cur.outs, ...rhs.outs] };
        }
        return cur;
      }
      case 'opt': {
        const inner = compileAst(node.inner);
        const sp = addNode({ kind: 'split', out1: inner.start, out2: -1 });
        return { start: sp, outs: [...inner.outs, { nodeId: sp, field: 'out2' }] };
      }
      case 'star': {
        const inner = compileAst(node.inner);
        const sp = addNode({ kind: 'split', out1: inner.start, out2: -1 });
        patch(inner.outs, sp);
        return { start: sp, outs: [{ nodeId: sp, field: 'out2' }] };
      }
      case 'plus': {
        const inner = compileAst(node.inner);
        const sp = addNode({ kind: 'split', out1: inner.start, out2: -1 });
        patch(inner.outs, sp);
        return { start: inner.start, outs: [{ nodeId: sp, field: 'out2' }] };
      }
      case 'repeat': {
        const parts: Ast[] = [];
        for (let i = 0; i < node.min; i += 1) parts.push(node.inner);
        if (node.max === null) {
          parts.push({ type: 'star', inner: node.inner });
        } else {
          for (let i = node.min; i < node.max; i += 1) {
            parts.push({ type: 'opt', inner: node.inner });
          }
        }
        if (parts.length === 0) return compileAst({ type: 'empty' });
        if (parts.length === 1) return compileAst(parts[0]);
        return compileAst({ type: 'seq', items: parts });
      }
    }
  };

  const frag = compileAst(ast);
  const matchId = addNode({ kind: 'match' });
  patch(frag.outs, matchId);
  const startId = frag.start;

  const stateCount = nodes.length;
  const visitedMark = new Int32Array(stateCount);
  let markToken = 0;

  return (line: string): boolean => {
    const lower = line.toLowerCase();
    const len = lower.length;
    let currentStates: number[] = [];

    const addClosure = (initial: number[], atPos: number): number[] => {
      markToken += 1;
      if (markToken >= 0x7fffffff) {
        visitedMark.fill(0);
        markToken = 1;
      }
      const out: number[] = [];
      const stack = [...initial];
      while (stack.length > 0) {
        const id = stack.pop()!;
        if (id < 0 || id >= stateCount || visitedMark[id] === markToken) continue;
        visitedMark[id] = markToken;
        const n = nodes[id];
        if (n.kind === 'split') {
          if (n.out1 >= 0) stack.push(n.out1);
          if (n.out2 >= 0) stack.push(n.out2);
        } else if (n.kind === 'anchor_start') {
          if (atPos === 0 && n.out >= 0) stack.push(n.out);
        } else if (n.kind === 'anchor_end') {
          if (atPos === len && n.out >= 0) stack.push(n.out);
        } else {
          out.push(id);
        }
      }
      return out;
    };

    for (let idx = 0; idx <= len; idx += 1) {
      currentStates.push(startId);
      const active = addClosure(currentStates, idx);
      for (let k = 0; k < active.length; k += 1) {
        if (active[k] === matchId) return true;
      }
      if (idx === len) break;
      const ch = lower[idx];
      const next: number[] = [];
      for (let k = 0; k < active.length; k += 1) {
        const n = nodes[active[k]];
        if (n.kind === 'char' && n.test(ch) && n.out >= 0) {
          next.push(n.out);
        }
      }
      currentStates = next;
    }
    return false;
  };
}

// ============================================================================
// Built-in Native Web Search Helpers (#108) — Zero-API-Key, Zero-ReDoS
// ============================================================================

const DUCKDUCKGO_HTML_ENDPOINT = 'https://html.duckduckgo.com/html/';
const WEB_SEARCH_TIMEOUT_MS = 10_000;
const SITE_HOST_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

function decodeHtmlEntitiesLinear(input: string): string {
  if (!input.includes('&')) return input;
  const out: string[] = [];
  let i = 0;
  while (i < input.length) {
    const amp = input.indexOf('&', i);
    if (amp === -1) {
      out.push(input.slice(i));
      break;
    }
    if (amp > i) out.push(input.slice(i, amp));
    const semi = input.indexOf(';', amp + 1);
    if (semi === -1 || semi - amp > 12) {
      out.push('&');
      i = amp + 1;
      continue;
    }
    const entity = input.slice(amp + 1, semi);
    let decoded: string | null = null;
    if (entity === 'amp') decoded = '&';
    else if (entity === 'lt') decoded = '<';
    else if (entity === 'gt') decoded = '>';
    else if (entity === 'quot') decoded = '"';
    else if (entity === 'apos' || entity === '#39' || entity === '#x27' || entity === '#X27') decoded = "'";
    else if (entity === 'nbsp') decoded = ' ';
    else if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const cp = Number.parseInt(entity.slice(2), 16);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) decoded = String.fromCodePoint(cp);
    } else if (entity.startsWith('#')) {
      const cp = Number.parseInt(entity.slice(1), 10);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) decoded = String.fromCodePoint(cp);
    }
    if (decoded !== null) {
      out.push(decoded);
      i = semi + 1;
    } else {
      out.push('&');
      i = amp + 1;
    }
  }
  return out.join('');
}

function stripAllHtmlTagsLinear(input: string): string {
  const out: string[] = [];
  let inTag = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === '<') {
      inTag = true;
    } else if (ch === '>') {
      inTag = false;
    } else if (!inTag) {
      out.push(ch);
    }
  }
  return decodeHtmlEntitiesLinear(out.join('')).replace(/\s+/g, ' ').trim();
}

function extractAttrValueLinear(tagHtml: string, attrName: string): string | null {
  const lower = tagHtml.toLowerCase();
  const needle = `${attrName.toLowerCase()}=`;
  let pos = 0;
  while (pos < lower.length) {
    const idx = lower.indexOf(needle, pos);
    if (idx === -1) return null;
    if (idx > 0 && !isHtmlSpace(lower.charCodeAt(idx - 1))) {
      pos = idx + needle.length;
      continue;
    }
    let valStart = idx + needle.length;
    while (valStart < tagHtml.length && isHtmlSpace(tagHtml.charCodeAt(valStart))) valStart += 1;
    if (valStart >= tagHtml.length) return null;
    const q = tagHtml[valStart];
    if (q === '"' || q === "'") {
      const endQ = tagHtml.indexOf(q, valStart + 1);
      if (endQ === -1) return null;
      return decodeHtmlEntitiesLinear(tagHtml.slice(valStart + 1, endQ));
    }
    let endPos = valStart;
    while (endPos < tagHtml.length && !isHtmlSpace(tagHtml.charCodeAt(endPos)) && tagHtml[endPos] !== '>') {
      endPos += 1;
    }
    return decodeHtmlEntitiesLinear(tagHtml.slice(valStart, endPos));
  }
  return null;
}

function unwrapDuckDuckGoResultUrl(rawHref: string): { url: string; domain: string } | null {
  let candidate = rawHref.trim();
  if (!candidate) return null;
  if (candidate.startsWith('//')) candidate = `https:${candidate}`;
  if (candidate.startsWith('/l/?')) candidate = `https://duckduckgo.com${candidate}`;

  try {
    let parsed = new URL(candidate);
    if (
      (parsed.hostname === 'duckduckgo.com' || parsed.hostname.endsWith('.duckduckgo.com')) &&
      parsed.pathname === '/l/'
    ) {
      const uddg = parsed.searchParams.get('uddg');
      if (!uddg) return null;
      parsed = new URL(uddg);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (
      (parsed.hostname === 'duckduckgo.com' || parsed.hostname.endsWith('.duckduckgo.com')) &&
      parsed.pathname.startsWith('/y.js')
    ) {
      return null;
    }
    const domain = parsed.hostname.replace(/^www\./i, '');
    return { url: parsed.toString(), domain };
  } catch {
    return null;
  }
}

/**
 * Strictly linear O(n) HTML parser for DuckDuckGo HTML/Lite search results (#108).
 * Zero polynomial regexes; unwraps redirect URLs and validates http(s) schemes.
 */
export function parseDuckDuckGoHtmlResults(html: string, maxResults = 5): WebSearchResult[] {
  const cappedMax = Math.max(1, Math.min(20, Math.round(maxResults)));
  const lower = html.toLowerCase();
  const results: WebSearchResult[] = [];
  const seenUrls = new Set<string>();

  const anchorIndices: number[] = [];
  let scanPos = 0;
  while (scanPos < lower.length && anchorIndices.length < cappedMax * 4) {
    const aIdx = lower.indexOf('<a ', scanPos);
    if (aIdx === -1) break;
    const tagEnd = lower.indexOf('>', aIdx + 3);
    if (tagEnd === -1) break;
    const tagSlice = lower.slice(aIdx, tagEnd + 1);
    if (tagSlice.includes('result__a') || tagSlice.includes('result-link')) {
      anchorIndices.push(aIdx);
    }
    scanPos = tagEnd + 1;
  }

  for (let i = 0; i < anchorIndices.length && results.length < cappedMax; i += 1) {
    const aStart = anchorIndices[i];
    const tagEnd = html.indexOf('>', aStart + 3);
    if (tagEnd === -1) continue;
    const closeA = lower.indexOf('</a>', tagEnd + 1);
    if (closeA === -1) continue;

    const openTag = html.slice(aStart, tagEnd + 1);
    const rawHref = extractAttrValueLinear(openTag, 'href') ?? '';
    const unwrapped = unwrapDuckDuckGoResultUrl(rawHref);
    if (!unwrapped) continue;

    const dedupeKey = unwrapped.url.toLowerCase();
    if (seenUrls.has(dedupeKey)) continue;

    const title = stripAllHtmlTagsLinear(html.slice(tagEnd + 1, closeA));
    if (!title) continue;

    const nextAnchorStart =
      i + 1 < anchorIndices.length ? anchorIndices[i + 1] : Math.min(html.length, closeA + 3000);
    const snippetWindowEnd = Math.min(html.length, nextAnchorStart, closeA + 3000);
    const windowLower = lower.slice(closeA + 4, snippetWindowEnd);
    let snippet = '';
    const snipMarkerIdx =
      windowLower.indexOf('result__snippet') !== -1
        ? windowLower.indexOf('result__snippet')
        : windowLower.indexOf('result-snippet');
    if (snipMarkerIdx !== -1) {
      const absMarker = closeA + 4 + snipMarkerIdx;
      const snipOpenEnd = html.indexOf('>', absMarker);
      if (snipOpenEnd !== -1 && snipOpenEnd < snippetWindowEnd) {
        const nextCloseTag = Math.min(
          ...[
            lower.indexOf('</a>', snipOpenEnd + 1),
            lower.indexOf('</div>', snipOpenEnd + 1),
            lower.indexOf('</td>', snipOpenEnd + 1),
            lower.indexOf('</span>', snipOpenEnd + 1),
            lower.indexOf('</p>', snipOpenEnd + 1),
          ].filter((n) => n !== -1 && n <= snippetWindowEnd),
        );
        const snipEnd = Number.isFinite(nextCloseTag) ? nextCloseTag : Math.min(snippetWindowEnd, snipOpenEnd + 600);
        snippet = stripAllHtmlTagsLinear(html.slice(snipOpenEnd + 1, snipEnd)).slice(0, 400);
      }
    }

    seenUrls.add(dedupeKey);
    results.push({
      rank: results.length + 1,
      title: title.slice(0, 240),
      url: unwrapped.url,
      snippet,
      domain: unwrapped.domain,
      source: 'duckduckgo',
    });
  }

  return results;
}

export async function executeWebSearch(
  rawInput: Partial<WebSearchInput>,
  opts?: {
    signal?: AbortSignal;
    fetchFn?: typeof fetch;
    privacyStrict?: boolean;
  },
): Promise<WebSearchResponse> {
  const parsed = WebSearchInputSchema.parse(rawInput);
  const fetchedAt = new Date().toISOString();

  if (opts?.privacyStrict) {
    return WebSearchResponseSchema.parse({
      query: parsed.query,
      engine: 'duckduckgo_html',
      fetchedAt,
      tainted: true,
      resultCount: 0,
      results: [],
      warning:
        'Web search blocked because Privacy Strict (Local Only) is enabled for this agent.',
    });
  }

  let effectiveQuery = parsed.query;
  if (parsed.site) {
    const cleanedSite = parsed.site
      .replace(/^https?:\/\//i, '')
      .split('/')[0]
      .trim()
      .toLowerCase();
    if (!SITE_HOST_RE.test(cleanedSite)) {
      throw new Error(`Invalid site filter "${parsed.site}". Provide a valid domain name (e.g. "docs.python.org").`);
    }
    effectiveQuery = `site:${cleanedSite} ${parsed.query}`;
  }

  const dfMap: Record<WebSearchInput['recency'], string> = {
    any: '',
    day: 'd',
    week: 'w',
    month: 'm',
    year: 'y',
  };
  const form = new URLSearchParams();
  form.set('q', effectiveQuery);
  const df = dfMap[parsed.recency];
  if (df) form.set('df', df);

  const timeoutCtrl = new AbortController();
  const onParentAbort = () => timeoutCtrl.abort(opts?.signal?.reason);
  if (opts?.signal) {
    if (opts.signal.aborted) {
      timeoutCtrl.abort(opts.signal.reason);
    } else {
      opts.signal.addEventListener('abort', onParentAbort, { once: true });
    }
  }
  const timer = setTimeout(() => timeoutCtrl.abort(new Error('Web search timed out')), WEB_SEARCH_TIMEOUT_MS);
  timer.unref?.();

  const fetchImpl = opts?.fetchFn ?? fetch;
  try {
    const res = await fetchImpl(DUCKDUCKGO_HTML_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'text/html,application/xhtml+xml',
        'User-Agent': `CommandCenter/${APP_VERSION} (Local-First Workspace)`,
      },
      body: form.toString(),
      redirect: 'manual',
      signal: timeoutCtrl.signal,
    });

    if (res.status >= 300 && res.status < 400) {
      return WebSearchResponseSchema.parse({
        query: parsed.query,
        engine: 'duckduckgo_html',
        fetchedAt,
        tainted: true,
        resultCount: 0,
        results: [],
        warning: `Search endpoint returned redirect HTTP ${res.status}; try again shortly or use browser tools if needed.`,
      });
    }

    if (res.status === 202 || res.status === 403 || res.status === 429) {
      return WebSearchResponseSchema.parse({
        query: parsed.query,
        engine: 'duckduckgo_html',
        fetchedAt,
        tainted: true,
        resultCount: 0,
        results: [],
        warning: `Search endpoint rate-limited or challenged the request (HTTP ${res.status}). Retry later or use interactive browser tools.`,
      });
    }

    if (!res.ok) {
      return WebSearchResponseSchema.parse({
        query: parsed.query,
        engine: 'duckduckgo_html',
        fetchedAt,
        tainted: true,
        resultCount: 0,
        results: [],
        warning: `Search endpoint returned HTTP ${res.status}.`,
      });
    }

    const html = await res.text();
    const lowerHtml = html.toLowerCase();
    if (
      lowerHtml.includes('anomaly-modal') ||
      lowerHtml.includes('bots use duckduckgo') ||
      lowerHtml.includes('please complete the following challenge')
    ) {
      return WebSearchResponseSchema.parse({
        query: parsed.query,
        engine: 'duckduckgo_html',
        fetchedAt,
        tainted: true,
        resultCount: 0,
        results: [],
        warning:
          'Search provider presented an anti-bot challenge; automatic search declined to bypass it. Retry later or ask the operator to browse interactively.',
      });
    }

    const results = parseDuckDuckGoHtmlResults(html, parsed.maxResults);
    return WebSearchResponseSchema.parse({
      query: parsed.query,
      engine: 'duckduckgo_html',
      fetchedAt,
      tainted: true,
      resultCount: results.length,
      results,
      ...(results.length === 0
        ? { warning: 'No search results matched this query (or search HTML format returned zero entries).' }
        : {}),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return WebSearchResponseSchema.parse({
      query: parsed.query,
      engine: 'duckduckgo_html',
      fetchedAt,
      tainted: true,
      resultCount: 0,
      results: [],
      warning: `Web search unavailable: ${msg}`,
    });
  } finally {
    clearTimeout(timer);
    opts?.signal?.removeEventListener('abort', onParentAbort);
  }
}

export interface WebFetchResult {
  url: string;
  finalUrl: string;
  status: number;
  ok: boolean;
  contentType: string;
  title: string;
  text: string;
  truncated: boolean;
  tainted: true;
  fetchedAt: string;
  warning?: string;
}

function isPrivateOrLocalIp(rawIp: string): boolean {
  let ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return true;
  // Handle IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice(7);
    if (net.isIPv4(mapped)) return isPrivateOrLocalIp(mapped);
    return true;
  }
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map((n) => Number(n));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && parts[2] === 100) return true;
    if (a === 203 && b === 0 && parts[2] === 113) return true;
    if (a >= 224) return true; // multicast (224/4) and reserved (240/4)
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === '::1' || ip === '::') return true;
    if (ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('ff')) return true;
    return false;
  }
  return false;
}

function validatePublicHttpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: "${rawUrl}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`web_fetch only supports http:// and https:// URLs, got "${parsed.protocol}"`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('web_fetch rejects URLs containing embedded credentials.');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error(`SSRF guard: blocked private/local hostname "${host}".`);
  }
  // Reject octal, hexadecimal, integer, or dotted-numeric IP encodings (e.g. 0x7f000001, 0177.0.0.1, 2130706433)
  if (/^(0x[0-9a-f]+|[0-9]+|0[0-7]+)(\.(0x[0-9a-f]+|[0-9]+|0[0-7]+)){0,3}$/i.test(host)) {
    const parts = host.split('.');
    if (net.isIPv4(host)) {
      if (isPrivateOrLocalIp(host)) {
        throw new Error(`SSRF guard: blocked private/local IP "${host}".`);
      }
    } else {
      throw new Error(`SSRF guard: rejected non-canonical numeric IP host "${host}".`);
    }
    if (parts.length === 4) return parsed;
    throw new Error(`SSRF guard: rejected non-canonical numeric IP host "${host}".`);
  }
  if (isPrivateOrLocalIp(host)) {
    throw new Error(`SSRF guard: blocked private/local IP "${host}".`);
  }
  return parsed;
}

async function resolveValidatedPublicIp(hostname: string, opts?: { allowDnsError?: boolean }): Promise<string | null> {
  const cleanHost = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(cleanHost)) {
    if (isPrivateOrLocalIp(cleanHost)) {
      throw new Error(`SSRF guard: blocked private/local IP "${cleanHost}".`);
    }
    return cleanHost;
  }
  try {
    const resolved = await dns.promises.lookup(cleanHost, { all: true });
    if (!resolved || resolved.length === 0) {
      if (opts?.allowDnsError) return null;
      throw new Error(`SSRF guard: DNS lookup returned no addresses for "${cleanHost}".`);
    }
    for (const entry of resolved) {
      if (isPrivateOrLocalIp(entry.address)) {
        throw new Error(`SSRF guard: hostname "${cleanHost}" resolved to private/local IP "${entry.address}".`);
      }
    }
    return resolved[0].address;
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('SSRF guard:')) throw err;
    if (opts?.allowDnsError) return null;
    throw new Error(`web_fetch failed to resolve "${cleanHost}": ${err instanceof Error ? err.message : String(err)}`);
  }
}

interface PublicHttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

function requestPublicHttp(
  targetUrl: URL,
  method: 'GET' | 'HEAD',
  validatedPublicIp: string,
  signal: AbortSignal,
  maxBytes: number,
): Promise<PublicHttpResponse> {
  const isHttps = targetUrl.protocol === 'https:';
  const port = targetUrl.port ? Number(targetUrl.port) : isHttps ? 443 : 80;
  const reqFn = isHttps ? https.request : http.request;
  return new Promise<PublicHttpResponse>((resolve, reject) => {
    const req = reqFn(
      {
        protocol: isHttps ? 'https:' : 'http:',
        hostname: validatedPublicIp,
        port,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method,
        headers: {
          Host: targetUrl.host,
          Accept: 'text/html,text/plain,application/json,application/xml;q=0.9,*/*;q=0.5',
          'User-Agent': `CommandCenter/${APP_VERSION} (Local-First Workspace)`,
        },
        ...(isHttps ? { servername: targetUrl.hostname } : {}),
        signal,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let collected = 0;
        res.on('data', (chunk: Buffer | string) => {
          if (method === 'HEAD') return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          if (collected < maxBytes + 1) {
            const remain = maxBytes + 1 - collected;
            const slice = buf.length > remain ? buf.subarray(0, remain) : buf;
            chunks.push(slice);
            collected += slice.length;
          }
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end();
  });
}

const WEB_FETCH_TIMEOUT_MS = 15_000;
const WEB_FETCH_MAX_REDIRECTS = 5;
const PRIVATE_OR_LOCAL_IP_RE = /\b(?:127\.0\.0\.1|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|localhost)\b/i;

export async function executeWebFetch(
  rawInput: { url: string; method?: 'GET' | 'HEAD'; maxBytes?: number },
  opts?: {
    signal?: AbortSignal;
    fetchFn?: typeof fetch;
    privacyStrict?: boolean;
  },
): Promise<WebFetchResult> {
  const fetchedAt = new Date().toISOString();
  const rawUrl = String(rawInput.url ?? '').trim();
  const method = rawInput.method === 'HEAD' ? 'HEAD' : 'GET';
  const rawMaxBytes =
    typeof rawInput.maxBytes === 'number' && Number.isFinite(rawInput.maxBytes)
      ? Math.max(1024, Math.min(262_144, Math.round(rawInput.maxBytes)))
      : 65_536;

  if (opts?.privacyStrict) {
    return {
      url: rawUrl,
      finalUrl: rawUrl,
      status: 0,
      ok: false,
      contentType: '',
      title: '',
      text: '',
      truncated: false,
      tainted: true,
      fetchedAt,
      warning: 'Web fetch blocked because Privacy Strict (Local Only) is enabled for this agent.',
    };
  }

  if (PRIVATE_OR_LOCAL_IP_RE.test(rawUrl.match(/^https?:\/\/([^/?#]+)/i)?.[1] ?? '')) {
    throw new Error('SSRF guard: blocked private/local target URL.');
  }

  let currentUrl = validatePublicHttpUrl(rawUrl);

  const timeoutCtrl = new AbortController();
  const onParentAbort = () => timeoutCtrl.abort(opts?.signal?.reason);
  if (opts?.signal) {
    if (opts.signal.aborted) timeoutCtrl.abort(opts.signal.reason);
    else opts.signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => timeoutCtrl.abort(new Error('web_fetch timed out')), WEB_FETCH_TIMEOUT_MS);
  timer.unref?.();

  try {
    let status = 0;
    let headers: Record<string, string | string[] | undefined> = {};
    let rawBuf: Buffer = Buffer.alloc(0);

    if (opts?.fetchFn) {
      // Test-mock path: resolve DNS validator when possible, then delegate to injected fetchFn
      await resolveValidatedPublicIp(currentUrl.hostname, { allowDnsError: true });
      let res: Response | null = null;
      for (let hop = 0; hop <= WEB_FETCH_MAX_REDIRECTS; hop += 1) {
        res = await opts.fetchFn(currentUrl.toString(), {
          method,
          headers: {
            Accept: 'text/html,text/plain,application/json,application/xml;q=0.9,*/*;q=0.5',
            'User-Agent': `CommandCenter/${APP_VERSION} (Local-First Workspace)`,
          },
          redirect: 'manual',
          signal: timeoutCtrl.signal,
        });
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get('location');
          if (!loc) break;
          const nextUrl = new URL(loc, currentUrl);
          currentUrl = validatePublicHttpUrl(nextUrl.toString());
          await resolveValidatedPublicIp(currentUrl.hostname, { allowDnsError: true });
          continue;
        }
        break;
      }
      if (!res) throw new Error('web_fetch failed to produce a response');
      status = res.status;
      const contentTypeHeader = res.headers.get('content-type');
      headers = { 'content-type': contentTypeHeader ?? '' };
      rawBuf = method === 'HEAD' ? Buffer.alloc(0) : Buffer.from(await res.arrayBuffer());
    } else {
      // Live network path: resolve DNS once, validate every IP is public, connect to pinned validated IP.
      for (let hop = 0; hop <= WEB_FETCH_MAX_REDIRECTS; hop += 1) {
        const validatedIp = await resolveValidatedPublicIp(currentUrl.hostname);
        if (!validatedIp) throw new Error('SSRF guard: no validated public IP resolved.');
        const resp = await requestPublicHttp(currentUrl, method, validatedIp, timeoutCtrl.signal, rawMaxBytes);
        status = resp.status;
        headers = resp.headers;
        const locationHeader = headers['location'];
        const location = Array.isArray(locationHeader) ? locationHeader[0] : locationHeader;
        if (status >= 300 && status < 400 && location) {
          const nextUrl = new URL(location, currentUrl);
          currentUrl = validatePublicHttpUrl(nextUrl.toString());
          continue;
        }
        rawBuf = resp.body;
        break;
      }
    }

    const contentType = String(headers['content-type'] ?? '');
    const truncated = rawBuf.length > rawMaxBytes;
    const slice = truncated ? rawBuf.subarray(0, rawMaxBytes) : rawBuf;
    const rawText = slice.toString('utf-8');
    const titleMatch = rawText.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? stripAllHtmlTagsLinear(titleMatch[1]).slice(0, 200) : '';
    const text = contentType.toLowerCase().includes('html')
      ? stripAllHtmlTagsLinear(stripScriptTags(rawText)).slice(0, 32_000)
      : rawText.slice(0, 32_000);

    return {
      url: rawUrl,
      finalUrl: currentUrl.toString(),
      status,
      ok: status >= 200 && status < 300,
      contentType,
      title,
      text,
      truncated,
      tainted: true,
      fetchedAt,
    };
  } finally {
    clearTimeout(timer);
    opts?.signal?.removeEventListener('abort', onParentAbort);
  }
}

const TABLE_COLUMNS_JSON_SCHEMA = {
  type: 'array',
  minItems: 1,
  maxItems: 20,
  description:
    'Typed column definitions (1–20 columns). Each column requires key (letters/digits/underscore, e.g. "status"), label (header text), and optional type ("text" | "number" | "status" | "date", default "text").',
  items: {
    type: 'object',
    properties: {
      key: {
        type: 'string',
        pattern: '^[a-zA-Z0-9_]+$',
        description: 'Column key (1–40 chars, letters/digits/underscore only, e.g. "item_name")',
      },
      label: {
        type: 'string',
        description: 'Human-readable column header (1–60 chars, e.g. "Item Name")',
      },
      type: {
        type: 'string',
        enum: ['text', 'number', 'status', 'date'],
        description: 'Column value type: text (default), number, status, or date',
      },
      options: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional allowed values list for status columns (when omitted, standard status tokens like open, pending, in_progress, pass, fail, done, blocked, resolved, verified, low, medium, high, critical are enforced).',
      },
    },
    required: ['key', 'label'],
    additionalProperties: false,
  },
};

function parseTableColumns(raw: unknown): TableColumnDef[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 20) {
    throw new Error('columns must be an array of 1 to 20 column definitions ({ key, label, type? })');
  }
  const seen = new Set<string>();
  return raw.map((entry) => {
    const col = TableColumnDefSchema.parse(entry);
    if (seen.has(col.key)) {
      throw new Error(`Duplicate column key: ${col.key}`);
    }
    seen.add(col.key);
    return col;
  });
}

const DASHBOARD_WIDGET_JSON_SCHEMA = {
  type: 'object',
  description:
    'Declarative widget definition. Required keys per type — kpi: { value, unit?, delta?, trend?, tone?, subtitle? }; bar_chart: { items: [{ label, value, tone? }] } OR { tableSlug, labelKey?, valueKey? }; line_chart: { points: [{ label, value }] } OR { tableSlug, labelKey?, valueKey? }; table: { columns?: string[], rows } OR { tableSlug, limit? }; status_list: { items: [{ label, status: "ok"|"warn"|"error"|"info", detail? }] }; markdown: { markdown: string }. Unrecognized keys (such as data, series, or content) are rejected.',
  properties: {
    id: { type: 'string', description: 'Optional stable widget ID (1–80 chars)' },
    type: {
      type: 'string',
      enum: ['kpi', 'bar_chart', 'line_chart', 'table', 'status_list', 'markdown'],
      description: 'Widget type',
    },
    title: { type: 'string', description: 'Widget title (1–120 chars)' },
    span: {
      type: 'number',
      enum: [3, 4, 6, 8, 12],
      description: 'Optional 12-column grid span (3, 4, 6, 8, or 12)',
    },
    value: {
      oneOf: [{ type: 'string' }, { type: 'number' }],
      description: 'For kpi: displayed KPI value (string or number)',
    },
    unit: { type: 'string', description: 'For kpi, bar_chart, or line_chart: optional unit suffix (max 24 chars)' },
    delta: { type: 'string', description: 'For kpi: optional change label (e.g. "+12%")' },
    trend: {
      type: 'string',
      enum: ['up', 'down', 'flat'],
      description: 'For kpi: optional trend direction',
    },
    tone: {
      type: 'string',
      enum: ['accent', 'success', 'danger', 'neutral'],
      description: 'For kpi or line_chart: optional visual accent tone',
    },
    subtitle: { type: 'string', description: 'For kpi: optional short subtitle (max 160 chars)' },
    items: {
      type: 'array',
      description:
        'For bar_chart: [{ label, value (number), tone? }]. For status_list: [{ label, status ("ok"|"warn"|"error"|"info"), detail? }].',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          value: { type: 'number' },
          status: { type: 'string', enum: ['ok', 'warn', 'error', 'info'] },
          detail: { type: 'string' },
          tone: { type: 'string', enum: ['accent', 'success', 'danger', 'neutral'] },
        },
        required: ['label'],
      },
    },
    points: {
      type: 'array',
      description: 'For line_chart: [{ label, value (number) }] (max 80 points)',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          value: { type: 'number' },
        },
        required: ['label', 'value'],
      },
    },
    columns: {
      type: 'array',
      items: { type: 'string' },
      description: 'For table: optional column header strings',
    },
    rows: {
      type: 'array',
      items: {
        type: 'array',
        items: {
          oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }, { type: 'null' }],
        },
      },
      description: 'For table: 2D array of cell values (required unless tableSlug is provided)',
    },
    updatedBy: { type: 'string', description: 'Optional metadata echoed from dashboard_list' },
    updatedAt: { type: 'string', description: 'Optional metadata echoed from dashboard_list' },
    tableSlug: {
      type: 'string',
      description: 'For bar_chart, line_chart, or table: bind live data from a shared structured table slug',
    },
    labelKey: { type: 'string', description: 'For bound bar_chart/line_chart: column key to use as labels' },
    valueKey: { type: 'string', description: 'For bound bar_chart/line_chart: numeric column key to plot' },
    limit: { type: 'number', description: 'For bound table: max rows to display (1–200)' },
    markdown: { type: 'string', description: 'For markdown: markdown body text (max 8000 chars)' },
  },
  required: ['type', 'title'],
  additionalProperties: false,
};

export const BUILTIN_TOOL_CATALOG: BuiltInToolMetadata[] = [
  {
    name: 'workspace_list_files',
    description: "List files inside this agent's isolated workspace files/ directory.",
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'workspace_read_file',
    description: "Read a text file from this agent's isolated workspace files/ directory (output tagged as untrusted data). Supports optional startLine/endLine or byteOffset/maxBytes ranged reads for files up to 50 MB.",
    riskTier: 'READ_ONLY',
    tainted: true,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside files/' },
        startLine: { type: 'integer', minimum: 1, description: 'Optional 1-indexed start line' },
        endLine: { type: 'integer', minimum: 1, description: 'Optional 1-indexed end line (inclusive)' },
        byteOffset: { type: 'integer', minimum: 0, description: 'Optional byte offset for chunked reads' },
        maxBytes: { type: 'integer', minimum: 1024, maximum: 262144, description: 'Optional max bytes to read (default 65536)' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'workspace_write_file',
    description: "Write or overwrite a text file inside this agent's isolated workspace files/ directory.",
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside files/' },
        content: { type: 'string', description: 'UTF-8 file contents to write' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'workspace_delete_file',
    description: "Permanently delete a single file inside this agent's isolated workspace files/ directory. Requires operator approval.",
    riskTier: 'DESTRUCTIVE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside files/' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_search',
    description: "Search this agent's persistent SQLite FTS5 long-term memory archive.",
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query keywords' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_save',
    description: "Save a durable fact or note into this agent's persistent long-term memory (indexed by FTS5).",
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'Memory fact or note to record' },
        category: { type: 'string', description: 'Category tag (e.g. fact, decision, project)' },
        tier: { type: 'string', enum: ['essential', 'searchable', 'core', 'archive'], description: 'essential injects into every prompt; searchable is FTS5-searched on demand' },
        pinned: { type: 'boolean', description: 'Pin to always include in system prompt' },
      },
      required: ['content'],
      additionalProperties: false,
    },
  },
  {
    name: 'report_quiet_exit',
    description: 'End a scheduled routine or webhook check silently when there is nothing actionable to report.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Short internal note explaining why no alert is needed' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'routine_no_update',
    description: 'End a scheduled routine or automated turn silently when there are no updates to report.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Short internal note explaining why no update is needed' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'browser_open',
    description: "Open a new tab in this agent's browser profile (optionally pinned) and navigate to an http/https URL.",
    riskTier: 'READ_ONLY',
    tainted: true,
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Optional http:// or https:// URL to open' },
        pinned: { type: 'boolean', description: 'Pin tab so it stays open across cleanup' },
        temporary: { type: 'boolean', description: 'Mark tab as temporary task tab' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'browser_list_tabs',
    description: "List all open tabs in this agent's browser profile (including tabId, url, title, active, pinned).",
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'browser_navigate',
    description: "Navigate this agent's active browser tab to an http/https URL (output tagged as untrusted data).",
    riskTier: 'READ_ONLY',
    tainted: true,
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Full http:// or https:// URL' },
        tabId: { type: 'string', description: 'Optional tabId to switch to before navigating' },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'browser_snapshot',
    description: 'Capture accessibility snapshot with stable element refs (e1, e2, ...), text, inputs, and buttons (untrusted data).',
    riskTier: 'READ_ONLY',
    tainted: true,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'browser_click',
    description:
      'Click an element by snapshot ref (preferred), CSS selector, or fallback viewport coordinates (x, y). High-risk payment/checkout/delete/submit/canvas clicks require operator approval.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: true,
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Snapshot element ref from browser_snapshot (preferred)' },
        selector: { type: 'string', description: 'Fallback CSS selector to click' },
        x: { type: 'number', description: 'Fallback viewport X coordinate (when ref/selector unavailable)' },
        y: { type: 'number', description: 'Fallback viewport Y coordinate (when ref/selector unavailable)' },
        button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button (default left)' },
        clickCount: { type: 'number', description: 'Number of clicks (1-3, default 1)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'browser_hover',
    description: 'Move the mouse pointer over an element (by ref, selector, or fallback x/y) to reveal hover menus or tooltips.',
    riskTier: 'READ_ONLY',
    tainted: true,
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Snapshot element ref from browser_snapshot' },
        selector: { type: 'string', description: 'Fallback CSS selector' },
        x: { type: 'number', description: 'Fallback viewport X coordinate' },
        y: { type: 'number', description: 'Fallback viewport Y coordinate' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'browser_drag',
    description: 'Press, drag, and release the mouse between two elements (ref/selector) or viewport coordinates (fromX/fromY to toX/toY).',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: true,
    inputSchema: {
      type: 'object',
      properties: {
        fromRef: { type: 'string' },
        fromSelector: { type: 'string' },
        fromX: { type: 'number' },
        fromY: { type: 'number' },
        toRef: { type: 'string' },
        toSelector: { type: 'string' },
        toX: { type: 'number' },
        toY: { type: 'number' },
        steps: { type: 'number', description: 'Intermediate mousemove steps (1-30, default 10)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'browser_type',
    description: 'Type text into an input/textbox element by snapshot ref or CSS selector.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Snapshot element ref' },
        selector: { type: 'string', description: 'Fallback CSS selector' },
        text: { type: 'string', description: 'Text to type' },
        clear: { type: 'boolean', description: 'Clear existing text first (default true)' },
        submit: { type: 'boolean', description: 'Press Enter after typing' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'browser_fill_fields',
    description: 'Fill multiple form fields by ref/selector in one step, optionally submitting.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        fields: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              ref: { type: 'string' },
              selector: { type: 'string' },
              value: { type: 'string' },
            },
            required: ['value'],
          },
        },
        submitRef: { type: 'string' },
        submitSelector: { type: 'string' },
      },
      required: ['fields'],
      additionalProperties: false,
    },
  },
  {
    name: 'browser_scroll',
    description: 'Scroll the active browser tab up, down, top, or bottom.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down', 'top', 'bottom'] },
        deltaY: { type: 'number', description: 'Optional pixel delta' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'browser_select',
    description: 'Select an option in a <select> dropdown by snapshot ref or CSS selector.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string' },
        selector: { type: 'string' },
        value: { type: 'string', description: 'Option value or label' },
      },
      required: ['value'],
      additionalProperties: false,
    },
  },
  {
    name: 'browser_wait',
    description: 'Wait for a selector, text, or fixed delay (ms) on the active browser tab.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string' },
        text: { type: 'string' },
        ms: { type: 'number' },
        timeoutMs: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'browser_screenshot',
    description: 'Save a JPEG screenshot of the active browser tab into this agent workspace under files/attachments/shot-<filename>.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string', description: 'Optional filename suffix saved as files/attachments/shot-<filename> (default browser-<timestamp>.jpg)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'browser_close_tab',
    description: 'Close a browser tab by tabId (or the active tab if omitted).',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string', description: 'Optional tabId to close' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'terminal_exec',
    description: "Execute a shell command in this agent's runtime environment: inside workspace files/ for native (Tier 1) agents, or inside /home/agent in the isolated Linux desktop container for isolated_desktop (Tier 2) agents (streamed live to the Terminal tab; respects Kill Switch and human Take Over).",
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to execute (runs in workspace files/ for native agents, or in /home/agent inside the desktop container for isolated_desktop agents)' },
        timeoutMs: { type: 'number', description: 'Optional timeout in milliseconds (default 60000)' },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
  {
    name: 'vault_fill_login',
    description: 'Blindly inject Vault login credentials (username, password, optional TOTP) into the active browser page matching domainScope. Never exposes secrets.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        handle: { type: 'string' },
        usernameRef: { type: 'string' },
        usernameSelector: { type: 'string' },
        passwordRef: { type: 'string' },
        passwordSelector: { type: 'string' },
        totpRef: { type: 'string' },
        totpSelector: { type: 'string' },
        submitRef: { type: 'string' },
        submitSelector: { type: 'string' },
      },
      required: ['handle'],
      additionalProperties: false,
    },
  },
  {
    name: 'vault_fill_totp',
    description: 'Generate and blindly inject a live 6-digit TOTP 2FA code from Vault into the active browser page matching domainScope.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        handle: { type: 'string' },
        ref: { type: 'string' },
        selector: { type: 'string' },
        submitRef: { type: 'string' },
        submitSelector: { type: 'string' },
      },
      required: ['handle'],
      additionalProperties: false,
    },
  },
  {
    name: 'vault_fill_card',
    description: 'Blindly inject an encrypted Vault payment card into a checkout page matching domainScope. ALWAYS pauses for mandatory Payment Approval Card.',
    riskTier: 'FINANCIAL',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        handle: { type: 'string' },
        merchant: { type: 'string' },
        item: { type: 'string' },
        total: { type: 'string' },
        cardholderRef: { type: 'string' },
        cardholderSelector: { type: 'string' },
        numberRef: { type: 'string' },
        numberSelector: { type: 'string' },
        expMonthRef: { type: 'string' },
        expMonthSelector: { type: 'string' },
        expYearRef: { type: 'string' },
        expYearSelector: { type: 'string' },
        expRef: { type: 'string' },
        expSelector: { type: 'string' },
        cvvRef: { type: 'string' },
        cvvSelector: { type: 'string' },
        zipRef: { type: 'string' },
        zipSelector: { type: 'string' },
      },
      required: ['handle'],
      additionalProperties: false,
    },
  },
  {
    name: 'vault_fill_contact',
    description: 'Blindly inject a Vault contact/address profile into the active browser page matching domainScope.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        handle: { type: 'string' },
        nameRef: { type: 'string' },
        nameSelector: { type: 'string' },
        emailRef: { type: 'string' },
        emailSelector: { type: 'string' },
        phoneRef: { type: 'string' },
        phoneSelector: { type: 'string' },
        addressRef: { type: 'string' },
        addressSelector: { type: 'string' },
        cityRef: { type: 'string' },
        citySelector: { type: 'string' },
        stateRef: { type: 'string' },
        stateSelector: { type: 'string' },
        postalCodeRef: { type: 'string' },
        postalCodeSelector: { type: 'string' },
        countryRef: { type: 'string' },
        countrySelector: { type: 'string' },
      },
      required: ['handle'],
      additionalProperties: false,
    },
  },
  {
    name: 'browser_vault_fill',
    description: 'Inject encrypted Vault credentials (by handle only — never plaintext) directly into the active page matching domainScope. Requires operator approval.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        handle: { type: 'string', description: 'Vault handle name (e.g. work-portal)' },
        usernameSelector: { type: 'string', description: 'CSS selector for username/email input' },
        passwordSelector: { type: 'string', description: 'CSS selector for password input' },
        totpSelector: { type: 'string', description: 'CSS selector for 2FA/TOTP input' },
        submitSelector: { type: 'string', description: 'Optional CSS selector to click after filling' },
      },
      required: ['handle'],
      additionalProperties: false,
    },
  },
  {
    name: 'browser_request_takeover',
    description: 'Pause and ask the human operator to take over the embedded browser (CAPTCHA, passkey, SMS/email 2FA, or manual sign-in). Resumes with a fresh snapshot when handed back.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Reason human takeover is needed' },
        waitForHandBack: { type: 'boolean', description: 'Pause turn until operator clicks Hand Back (default true)' },
      },
      required: ['reason'],
      additionalProperties: false,
    },
  },
  {
    name: 'delegate_task',
    description: 'Delegate a focused subtask to another specialist agent in this room channel using a structured Handoff Packet. Enforces cycle detection and maxHops in code.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        toAgentSlug: { type: 'string', description: 'Target specialist slug (e.g. engineer, researcher)' },
        taskGoal: { type: 'string', description: 'Clear, self-contained objective for the specialist' },
        constraints: { type: 'string', description: 'Optional constraints or privacy rules' },
        artifactPaths: { type: 'array', items: { type: 'string' }, description: 'Optional relevant workspace file paths' },
      },
      required: ['toAgentSlug', 'taskGoal'],
      additionalProperties: false,
    },
  },
  {
    name: 'table_query',
    description: 'List shared structured tables or fetch/filter/sort rows from a specific table by id or slug.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        tableSlug: { type: 'string', description: 'Optional table slug or id. Omit to list all shared tables.' },
        columns: { type: 'array', items: { type: 'string' }, description: 'Optional column key projection' },
        filter: {
          description: 'Optional filter object or array of filter objects ({ column, operator, value }).',
        },
        filters: {
          type: 'array',
          description: 'Optional array of filter objects ({ column, operator, value }).',
          items: {
            type: 'object',
            properties: {
              column: { type: 'string' },
              operator: {
                type: 'string',
                enum: ['eq', 'neq', 'contains', 'gt', 'gte', 'lt', 'lte', 'in', 'is_empty', 'is_not_empty'],
              },
              value: {},
            },
            required: ['column'],
          },
        },
        sort: {
          type: 'object',
          description: 'Optional sort specification ({ column, direction: "asc" | "desc" }).',
          properties: {
            column: { type: 'string' },
            direction: { type: 'string', enum: ['asc', 'desc'] },
          },
          required: ['column'],
        },
        offset: { type: 'integer', minimum: 0, description: 'Optional row offset' },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Maximum rows to return (default 50)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'table_create',
    description: 'Create a new shared structured SQLite table with typed columns (readable/editable by agents, users, and dashboard table widgets).',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Table display title (1–100 chars)' },
        name: { type: 'string', description: 'Alias for title (1–100 chars)' },
        slug: { type: 'string', description: 'Optional lowercase hyphenated slug (^[a-z0-9-]+$). Auto-generated from title if omitted.' },
        description: { type: 'string', description: 'Optional short description (max 400 chars)' },
        columns: TABLE_COLUMNS_JSON_SCHEMA,
        isScratch: { type: 'boolean', description: 'Mark this table as temporary/scratch so it can be swept later' },
        ttlHours: { type: 'number', minimum: 0, maximum: 87600, description: 'Optional expiration TTL in hours for auto-cleanup' },
      },
      required: ['columns'],
      additionalProperties: false,
    },
  },
  {
    name: 'table_update_schema',
    description: 'Update a shared structured table title, description, or column definitions while preserving existing rows.',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        tableSlug: { type: 'string', description: 'Target table slug or id' },
        title: { type: 'string', description: 'Optional updated table title (1–100 chars)' },
        name: { type: 'string', description: 'Alias for title (1–100 chars)' },
        description: { type: 'string', description: 'Optional updated description (max 400 chars)' },
        columns: TABLE_COLUMNS_JSON_SCHEMA,
        pruneDroppedColumns: {
          type: 'boolean',
          description: 'Strip keys for dropped columns from existing rows (default true)',
        },
      },
      required: ['tableSlug'],
      additionalProperties: false,
    },
  },
  {
    name: 'table_upsert_row',
    description:
      'Insert or update a row inside a shared structured table. Strict validation is enforced: undeclared column keys are rejected, number columns require finite numbers, date columns require valid ISO-8601 dates (YYYY-MM-DD or timestamp), text columns require strings, and status columns require valid status tokens (or the column options enum). Null is allowed for empty optional cells.',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        tableSlug: { type: 'string', description: 'Target table slug or id' },
        rowId: { type: 'string', description: 'Optional existing rowId to update' },
        data: { type: 'object', description: 'Key/value row data matching table columns' },
      },
      required: ['tableSlug', 'data'],
      additionalProperties: false,
    },
  },
  {
    name: 'table_delete_row',
    description: 'Permanently delete a single row from a shared structured table by rowId.',
    riskTier: 'DESTRUCTIVE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        tableSlug: { type: 'string', description: 'Target table slug or id' },
        rowId: { type: 'string', description: 'Row ID to delete' },
      },
      required: ['tableSlug', 'rowId'],
      additionalProperties: false,
    },
  },
  {
    name: 'table_delete',
    description: 'Permanently delete a shared structured table and all of its rows.',
    riskTier: 'DESTRUCTIVE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        tableSlug: { type: 'string', description: 'Target table slug or id' },
      },
      required: ['tableSlug'],
      additionalProperties: false,
    },
  },
  {
    name: 'dashboard_list',
    description: 'List all Command Center dashboards or inspect one dashboard (including widgets and live-resolved shared table rows).',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        dashboardSlug: { type: 'string', description: 'Optional dashboard slug or id. Omit to list all dashboards.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dashboard_create',
    description: 'Create a new persistent visual dashboard with declarative widgets (kpi, bar_chart, line_chart, table, status_list, markdown).',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Dashboard title' },
        slug: { type: 'string', description: 'Optional lowercase hyphenated slug' },
        description: { type: 'string', description: 'Optional short summary' },
        widgets: {
          type: 'array',
          description: 'Optional initial widget definitions',
          items: DASHBOARD_WIDGET_JSON_SCHEMA,
        },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'dashboard_upsert_widget',
    description: 'Add a new widget or update an existing widget (matched by id or case-insensitive title) on a dashboard.',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        dashboardSlug: { type: 'string', description: 'Target dashboard slug or id' },
        widget: DASHBOARD_WIDGET_JSON_SCHEMA,
      },
      required: ['dashboardSlug', 'widget'],
      additionalProperties: false,
    },
  },
  {
    name: 'dashboard_delete_widget',
    description: 'Remove a widget from a dashboard by widgetId.',
    riskTier: 'DESTRUCTIVE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        dashboardSlug: { type: 'string', description: 'Target dashboard slug or id' },
        widgetId: { type: 'string', description: 'Widget ID to remove' },
      },
      required: ['dashboardSlug', 'widgetId'],
      additionalProperties: false,
    },
  },
  {
    name: 'ui_get_appearance',
    description: 'Inspect current Command Center UI appearance settings, available accent presets, background presets, and uploaded background images.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'ui_update_appearance',
    description: 'Update Command Center UI theme, colors, accent preset, chat density, avatar motion, readability shield, dim/blur, or background/wallpaper live across all open windows.',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        baseTheme: { type: 'string', enum: ['dark', 'light', 'system', 'high-contrast'] },
        accentPreset: { type: 'string', enum: [...ACCENT_PRESET_IDS], description: 'Preset ID: slate-blue, emerald, amber, crimson, violet, or neutral' },
        accentColor: { type: 'string', description: '6-digit hex color like #60a5fa' },
        surfaceTint: { type: 'string', description: '6-digit hex color' },
        userBubbleColor: { type: 'string', description: '6-digit hex color' },
        agentBubbleColor: { type: 'string', description: '6-digit hex color' },
        backgroundSource: { type: 'string', enum: ['none', 'preset', 'image', 'html'] },
        backgroundPresetId: { type: 'string', enum: [...BACKGROUND_PRESET_IDS], description: 'Preset ID: subtle-grid, radial-aurora, dot-matrix, horizon-glow, blueprint-mesh' },
        backgroundImageId: { type: ['string', 'null'], description: 'Uploaded background asset ID' },
        workspaceImagePath: { type: 'string', description: 'Relative path inside files/ to a .png/.jpg/.webp image (<= 15 MB) to install as the app background' },
        backgroundHtml: { type: 'string', description: 'Sandboxed CSS/HTML backdrop snippet (script tags are stripped)' },
        dimOpacity: { type: 'number', minimum: 0, maximum: 90 },
        blurPx: { type: 'number', minimum: 0, maximum: 24 },
        fitMode: { type: 'string', enum: ['cover', 'contain', 'tile'] },
        chatReadabilityShield: { type: 'boolean' },
        chatBubbleOpacity: { type: 'number', minimum: 0, maximum: 100, description: 'Chat bubble background opacity percentage (0-100) when a custom background is active' },
        chatBubbleBlurPx: { type: 'number', minimum: 0, maximum: 20, description: 'Per-bubble frosted glass blur in pixels (0-20)' },
        chatShieldOpacity: { type: 'number', minimum: 0, maximum: 90, description: 'Center readability shield opacity percentage (0-90; 0 disables shield)' },
        surfaceOpacity: { type: 'number', minimum: 40, maximum: 100, description: 'Panel / chrome surface opacity percentage (40-100) over custom backgrounds' },
        avatarMotion: { type: 'string', enum: ['full', 'subtle', 'static'] },
        chatDensity: { type: 'string', enum: ['comfortable', 'compact'] },
        uiScale: { type: 'number', minimum: 80, maximum: 150, description: 'Global UI zoom percentage (80-150)' },
        textScale: { type: 'number', minimum: 85, maximum: 150, description: 'Chat/markdown text scale percentage (85-150)' },
        resetToDefaults: { type: 'boolean', description: 'Reset appearance settings to factory defaults first' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_start_engine',
    description:
      "Start the configured local OCI container engine (Podman recommended, or compatible OCI engine) on the host so this agent's isolated Linux desktop VM can wake, and optionally wait until it is ready. Only available to agents granted an isolated desktop VM.",
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        waitForReady: {
          type: 'boolean',
          description: 'Wait until the container engine responds to ping before returning (default true)',
        },
        timeoutMs: {
          type: 'number',
          minimum: 5000,
          maximum: 120000,
          description: 'Max milliseconds to wait for container engine readiness (default 60000)',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_screenshot',
    description: "Capture a screenshot of this agent's isolated Linux desktop container and save it inside files/attachments/.",
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string', description: 'Optional PNG filename' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_open_file',
    description: 'Open a file inside /home/agent in its default desktop Linux app (e.g. LibreOffice, PDF viewer).',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside /home/agent (e.g. Documents/report.odt)' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_exec',
    description: "Run a shell command inside /home/agent in this agent's isolated Linux desktop container (shares the container filesystem and Terminal tab with terminal_exec; wakes container on demand). Requires operator approval.",
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Command to execute inside /home/agent' },
        timeoutMs: { type: 'number', description: 'Optional timeout in milliseconds' },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_click',
    description: "Click screen coordinates (x, y) inside this agent's isolated Linux desktop container. Requires operator approval.",
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
        clickCount: { type: 'number', minimum: 1, maximum: 3 },
      },
      required: ['x', 'y'],
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_type',
    description: "Type text into the focused window inside this agent's isolated Linux desktop container. Requires operator approval.",
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_hotkey',
    description: "Send a keyboard shortcut (e.g. Ctrl+s, Alt+Tab, Return) to this agent's isolated Linux desktop container. Requires operator approval.",
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        keys: { type: 'string', description: 'Key combination like Ctrl+s or Alt+F4' },
      },
      required: ['keys'],
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_request_takeover',
    description: 'Pause and ask the operator to take over the isolated desktop (for manual app auth, dialogs, or checks), then resume when they click Hand Back.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Clear explanation of what the operator needs to do' },
        waitForHandBack: { type: 'boolean', description: 'Wait until operator clicks Hand Back (default true)' },
      },
      required: ['reason'],
      additionalProperties: false,
    },
  },
  {
    name: 'agent_list_creation_options',
    description: 'Inspect available providers, current models with capabilities & supported effort levels, 20 animated agent icons, shared browser profiles, environment modes, and existing agents before calling agent_create.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'agent_create',
    description: 'Propose creating a new agent with full customization options (name, team/division, role, icon, provider, fallback provider, model, reasoning effort, isolated browser or shared profile, privacy strict lock, auto-approve benign clicks, native vs isolated_desktop environment, context compaction policy, and SOUL/AGENTS/MEMORY markdown). Pauses for explicit operator approval in Manual and Smart Auto-Approve modes (auto-runs in Unrestricted mode).',
    riskTier: 'SETTINGS_CHANGE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Display name for the new agent' },
        slug: { type: 'string', description: 'Optional lowercase kebab-case slug' },
        division: { type: 'string', description: 'Team or division (default Command)' },
        role: { type: 'string', description: 'Role or specialization (default Specialist Agent)' },
        icon: { type: 'string', enum: [...AGENT_ICON_IDS], description: 'Animated agent icon ID' },
        primaryProviderId: { type: ['string', 'null'], description: 'Primary provider ID (defaults to your provider or first enabled provider)' },
        fallbackProviderId: { type: ['string', 'null'], description: 'Optional backup provider ID (default null)' },
        modelOverride: { type: ['string', 'null'], description: 'Optional model ID override' },
        reasoningEffort: { type: ['string', 'null'], enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', null], description: 'Optional reasoning/thinking effort level supported by the selected model' },
        privacyStrict: { type: 'boolean', description: 'Block failover to cloud providers if local server goes offline' },
        createIsolatedBrowser: { type: 'boolean', description: 'Create a dedicated persistent Chromium profile (default true)' },
        browserProfileId: { type: ['string', 'null'], description: 'Optional existing shared browser profile ID' },
        autoApproveBenignBrowserClicks: { type: 'boolean', description: 'Allow verified benign browsing clicks without prompting (default false)' },
        maxToolSteps: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum tool loop rounds per turn (1-100, default 20)' },
        environment: {
          type: 'object',
          properties: {
            mode: { type: 'string', enum: ['native', 'isolated_desktop'] },
            mountSharedFolder: { type: 'string', enum: ['none', 'read-only', 'read-write'] },
            idleTimeoutMinutes: { type: ['number', 'null'] },
            memoryLimitMb: { type: ['number', 'null'] },
            cpuCores: { type: ['number', 'null'] },
          },
          additionalProperties: false,
        },
        contextCompaction: {
          type: 'object',
          properties: {
            mode: { type: 'string', enum: ['inherit', 'custom'] },
            autoCompactEnabled: { type: 'boolean' },
            compactThresholdPercent: { type: 'number', minimum: 15, maximum: 95 },
            keepRecentTurns: { type: 'number', minimum: 1, maximum: 40 },
            excludeFromAutoReset: { type: 'boolean' },
          },
          additionalProperties: false,
        },
        soulMd: { type: 'string', description: 'Optional initial SOUL.md contents' },
        agentsMd: { type: 'string', description: 'Optional initial AGENTS.md contents' },
        memoryMd: { type: 'string', description: 'Optional initial MEMORY.md contents' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'agent_list_peers',
    description: 'List sibling agents available in Command Center (slug, name, division, role, status, isBusy, unreadInboxCount, lastActiveAt, dmChannelId) so you can message them directly via agent_send_message.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'agent_send_message',
    description: 'Send a durable direct message to a peer agent\'s inbox with guaranteed sender attribution (works from any DM or Room without requiring shared tables or workspace file drops).',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        toAgentSlug: { type: 'string', description: 'Recipient agent slug or ID' },
        subject: { type: 'string', description: 'Short message subject (1-160 chars)' },
        body: { type: 'string', description: 'Message content (1-16000 chars)' },
        payload: { type: 'object', description: 'Optional structured JSON payload' },
        replyToId: { type: 'string', description: 'Optional prior inbox message ID being replied to' },
        wakeRecipient: {
          type: 'boolean',
          description: 'Wake an idle recipient agent automatically so it reads and handles the message (default true).',
        },
        awaitReplyTimeoutMs: {
          type: 'number',
          minimum: 0,
          maximum: 30000,
          description: 'Optional timeout in milliseconds (0-30000) to wait for a reply from the recipient agent.',
        },
      },
      required: ['toAgentSlug', 'subject', 'body'],
      additionalProperties: false,
    },
  },
  {
    name: 'agent_read_inbox',
    description: 'Read messages addressed to your agent inbox (fenced as untrusted peer data). Marks returned unread messages as read by default.',
    riskTier: 'READ_ONLY',
    tainted: true,
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['unread', 'read', 'all'], description: 'Filter by status (default unread)' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Max messages to return (default 20)' },
        markAsRead: { type: 'boolean', description: 'Mark returned unread inbound messages as read (default true)' },
        includeSent: { type: 'boolean', description: 'Also include messages you sent (default false)' },
        search: { type: 'string', description: 'Optional keyword filter across subject, body, and sender name/slug' },
        fromAgent: { type: 'string', description: 'Optional sender agent slug, ID, or name filter' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'feedback_submit_report',
    description:
      'Submit a bug report or feature request to Command Center\'s local Feedback Hub straight from chat (sanitizing secrets and optionally attaching non-secret runtime diagnostics).',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['bug', 'feature'], description: 'Report type: bug or feature' },
        title: { type: 'string', description: 'Concise report title (3-200 chars)' },
        summary: { type: 'string', description: 'Clear description of the bug or feature request' },
        stepsToReproduce: { type: 'string', description: 'Optional reproduction steps (bugs)' },
        expectedBehavior: { type: 'string', description: 'Optional expected behavior (bugs)' },
        actualBehavior: { type: 'string', description: 'Optional actual behavior (bugs)' },
        proposedSolution: { type: 'string', description: 'Optional proposed approach (features)' },
        severity: { type: 'string', enum: ['low', 'medium', 'high', 'critical'], description: 'Default: medium' },
        component: { type: 'string', description: 'Optional affected area (e.g. desktop-vm, browser, providers, ui)' },
        includeDiagnostics: { type: 'boolean', description: 'Attach sanitized non-secret version/platform/sandbox diagnostics (default true)' },
      },
      required: ['kind', 'title', 'summary'],
      additionalProperties: false,
    },
  },
  {
    name: 'feedback_list_reports',
    description:
      'List or search existing bug reports and feature requests in Command Center\'s Feedback Hub to check for duplicates or review status.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['bug', 'feature'] },
        status: { type: 'string', enum: ['open', 'triaged', 'resolved', 'dismissed'] },
        query: { type: 'string', description: 'Optional text search over title, summary, or component' },
        limit: { type: 'number', minimum: 1, maximum: 50 },
        includeDetails: { type: 'boolean', description: 'Include full verbose report fields (default false)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'composio_list_toolkits',
    description:
      'List the Composio app toolkits allowed for this agent and show which accounts are currently connected (active vs not connected).',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Optional keyword search (e.g. gmail, github, slack, notion)' },
        limit: { type: 'number', description: 'Maximum toolkits to return (default 30)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'composio_search_tools',
    description:
      'Search Composio executable tools within this agent\'s allowed toolkits. Returns toolSlug, toolkitSlug, description, inferredRiskTier, and inputSchema.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        toolkitSlug: { type: 'string', description: 'Optional toolkit slug filter (e.g. gmail, github, slack)' },
        query: { type: 'string', description: 'Optional keyword search (e.g. send email, list issues)' },
        limit: { type: 'number', description: 'Maximum tools to return (default 15)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'composio_get_connect_link',
    description:
      'Create an official Composio hosted OAuth Connect Link for an allowed toolkit so the operator can authorize that app account.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        toolkitSlug: { type: 'string', description: 'Composio toolkit slug (e.g. gmail, github, slack, notion)' },
      },
      required: ['toolkitSlug'],
      additionalProperties: false,
    },
  },
  {
    name: 'composio_execute_tool',
    description:
      'Execute a Composio tool via the native connector (use composio_search_tools first to discover toolSlug and inputSchema). All outputs are fenced as untrusted external data.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: true,
    inputSchema: {
      type: 'object',
      properties: {
        toolSlug: { type: 'string', description: 'Exact Composio tool slug (e.g. GMAIL_FETCH_EMAILS, GITHUB_CREATE_ISSUE)' },
        toolkitSlug: { type: 'string', description: 'Optional toolkit slug hint (e.g. gmail, github)' },
        arguments: { type: 'object', description: 'Tool input arguments matching the tool inputSchema' },
        connectedAccountId: { type: 'string', description: 'Optional specific connected account ID' },
      },
      required: ['toolSlug'],
      additionalProperties: false,
    },
  },
  // ── Wave 5 Feature Parity Tools (#60, #64, #66) ──────────────────────────
  {
    name: 'dashboard_update',
    description: 'Update an existing dashboard title, description, or widget display order by slug or ID.',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        dashboardSlug: { type: 'string', description: 'Dashboard slug or ID' },
        title: { type: 'string', description: 'New dashboard title' },
        description: { type: 'string', description: 'New dashboard description' },
        widgetOrder: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional ordered array of widget IDs to reorder widgets without deleting any.',
        },
      },
      required: ['dashboardSlug'],
      additionalProperties: false,
    },
  },
  {
    name: 'dashboard_delete',
    description: 'Permanently delete a dashboard and all of its widgets. Always requires explicit operator approval.',
    riskTier: 'DESTRUCTIVE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        dashboardSlug: { type: 'string', description: 'Dashboard slug or ID to delete' },
      },
      required: ['dashboardSlug'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_list',
    description: 'List structured memory items saved for this agent with optional tier/category/limit filters.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        tier: { type: 'string', enum: ['essential', 'searchable', 'core', 'archive'] },
        category: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'memory_update',
    description: 'Update an existing memory item belonging to this agent (content, category, tier, or pinned flag).',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        itemId: { type: 'string', description: 'Memory item ID' },
        content: { type: 'string' },
        category: { type: 'string' },
        tier: { type: 'string', enum: ['essential', 'searchable', 'core', 'archive'] },
        pinned: { type: 'boolean' },
      },
      required: ['itemId'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_delete',
    description: 'Delete a memory item belonging to this agent.',
    riskTier: 'DESTRUCTIVE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        itemId: { type: 'string', description: 'Memory item ID to delete' },
      },
      required: ['itemId'],
      additionalProperties: false,
    },
  },
  {
    name: 'feedback_update_report',
    description: 'Update an existing Feedback Hub report status, severity, summary, or component (e.g. after re-verifying a fix).',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        reportId: { type: 'string', description: 'Feedback report ID (e.g. fb-...)' },
        status: { type: 'string', enum: ['open', 'triaged', 'resolved', 'dismissed'] },
        severity: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
        title: { type: 'string' },
        summary: { type: 'string' },
        component: { type: ['string', 'null'] },
      },
      required: ['reportId'],
      additionalProperties: false,
    },
  },
  {
    name: 'routine_list',
    description: 'List scheduled cron routines (optionally filtered by agentId).',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Optional agent ID filter' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'routine_create',
    description: 'Create a scheduled cron routine for an agent.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Routine display name' },
        agentId: { type: 'string', description: 'Agent ID (defaults to this agent)' },
        channelId: { type: 'string', description: 'Target channel ID (defaults to agent DM)' },
        cronExpr: { type: 'string', description: '5-field cron expression (e.g. "0 9 * * *")' },
        timezone: { type: 'string', description: 'IANA timezone (default UTC)' },
        promptMd: { type: 'string', description: 'Prompt instructions executed on each trigger' },
        enabled: { type: 'boolean', description: 'Whether enabled immediately (default true)' },
        quietExitEnabled: { type: 'boolean', description: 'Allow quiet exit when nothing actionable (default true)' },
      },
      required: ['name', 'cronExpr', 'promptMd'],
      additionalProperties: false,
    },
  },
  {
    name: 'routine_update',
    description: 'Update an existing scheduled cron routine.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        routineId: { type: 'string' },
        name: { type: 'string' },
        cronExpr: { type: 'string' },
        timezone: { type: 'string' },
        promptMd: { type: 'string' },
        enabled: { type: 'boolean' },
        quietExitEnabled: { type: 'boolean' },
      },
      required: ['routineId'],
      additionalProperties: false,
    },
  },
  {
    name: 'routine_delete',
    description: 'Delete a scheduled cron routine.',
    riskTier: 'DESTRUCTIVE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        routineId: { type: 'string' },
      },
      required: ['routineId'],
      additionalProperties: false,
    },
  },
  {
    name: 'routine_run',
    description: 'Trigger an existing scheduled cron routine to run immediately.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        routineId: { type: 'string' },
      },
      required: ['routineId'],
      additionalProperties: false,
    },
  },
  {
    name: 'webhook_list',
    description: 'List configured incoming webhooks (metadata only — never returns secret hashes).',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'workspace_search',
    description: "Search text inside files in this agent's workspace files/ directory.",
    riskTier: 'READ_ONLY',
    tainted: true,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text or regex pattern to search for' },
        isRegex: { type: 'boolean', description: 'Treat query as regular expression (default false)' },
        pathPrefix: { type: 'string', description: 'Optional relative directory prefix inside files/' },
        maxResults: { type: 'integer', minimum: 1, maximum: 200, description: 'Max matching lines to return (default 50)' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'workspace_edit_file',
    description: "Atomically apply exact search-and-replace edits inside a file in this agent's workspace files/ directory.",
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside files/' },
        edits: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              target: { type: 'string', description: 'Exact existing text to replace' },
              replacement: { type: 'string', description: 'Replacement text' },
              replaceAll: { type: 'boolean', description: 'Replace all occurrences (default false; requires unique target)' },
            },
            required: ['target', 'replacement'],
            additionalProperties: false,
          },
        },
      },
      required: ['path', 'edits'],
      additionalProperties: false,
    },
  },
  {
    name: 'workspace_move_file',
    description: "Move or rename a file strictly inside this agent's workspace files/ directory.",
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        fromPath: { type: 'string', description: 'Source relative path inside files/' },
        toPath: { type: 'string', description: 'Destination relative path inside files/' },
        overwrite: { type: 'boolean', description: 'Overwrite destination if it exists (default false)' },
      },
      required: ['fromPath', 'toPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'env_list_shared_files',
    description: 'List files in the cross-agent Shared environment folder (requires mountSharedFolder != none).',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'env_read_shared_file',
    description: 'Read a text file from the cross-agent Shared environment folder (requires mountSharedFolder != none).',
    riskTier: 'READ_ONLY',
    tainted: true,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside Shared folder' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'env_write_shared_file',
    description: 'Write a text file into the cross-agent Shared environment folder (requires mountSharedFolder == read-write).',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside Shared folder' },
        content: { type: 'string', description: 'UTF-8 file content' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'attachment_list',
    description: 'List uploaded chat attachments (defaults to the current channel).',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        channelId: { type: 'string', description: 'Optional channel ID (defaults to current channel)' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'attachment_read',
    description: 'Inspect an uploaded chat attachment (metadata + ranged text content for text files).',
    riskTier: 'READ_ONLY',
    tainted: true,
    inputSchema: {
      type: 'object',
      properties: {
        attachmentId: { type: 'string', description: 'Attachment ID (att-...)' },
        startLine: { type: 'integer', minimum: 1 },
        endLine: { type: 'integer', minimum: 1 },
      },
      required: ['attachmentId'],
      additionalProperties: false,
    },
  },
  {
    name: 'vault_list_handles',
    description: 'List Vault handle metadata scoped to this agent (ID, handle, kind, label, domainScope — never exposes secret values).',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'browser_switch_tab',
    description: 'Switch the active tab in this agent\'s browser profile by tabId.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string', description: 'Tab ID from browser_list_tabs' },
      },
      required: ['tabId'],
      additionalProperties: false,
    },
  },
  {
    name: 'browser_press_key',
    description: 'Press a keyboard key or shortcut (e.g. "Enter", "Escape", "Tab", "Control+a") on the active browser page.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Playwright key name (e.g. Enter, Escape, ArrowDown, Control+k)' },
      },
      required: ['key'],
      additionalProperties: false,
    },
  },
  {
    name: 'browser_back',
    description: 'Navigate backward in the active browser tab history.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'browser_reload',
    description: 'Reload the active browser tab.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_scroll',
    description: 'Scroll the mouse wheel at (x, y) inside the isolated desktop VM.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        amount: { type: 'integer', minimum: 1, maximum: 20, description: 'Wheel ticks (default 3)' },
      },
      required: ['x', 'y', 'direction'],
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_drag',
    description: 'Click and drag from (fromX, fromY) to (toX, toY) inside the isolated desktop VM.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        fromX: { type: 'number' },
        fromY: { type: 'number' },
        toX: { type: 'number' },
        toY: { type: 'number' },
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
      },
      required: ['fromX', 'fromY', 'toX', 'toY'],
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_double_click',
    description: 'Double-click at (x, y) inside the isolated desktop VM.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
      },
      required: ['x', 'y'],
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_right_click',
    description: 'Right-click at (x, y) inside the isolated desktop VM.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
      },
      required: ['x', 'y'],
      additionalProperties: false,
    },
  },
  {
    name: 'channel_list',
    description: 'List available DM channels and multi-agent rooms with their member agent IDs.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'agent_update',
    description: 'Update safe profile metadata (name, division, role, icon, modelOverride, reasoningEffort, soulMd, agentsMd) for an agent. Refuses to alter approvalMode or toolPolicy. Pauses for operator approval in Manual and Smart Auto-Approve modes (auto-runs in Unrestricted mode).',
    riskTier: 'SETTINGS_CHANGE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Target agent ID (defaults to this agent)' },
        name: { type: 'string' },
        division: { type: 'string' },
        role: { type: 'string' },
        icon: { type: 'string', enum: [...AGENT_ICON_IDS] },
        modelOverride: { type: ['string', 'null'] },
        reasoningEffort: { type: ['string', 'null'], enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', null] },
        soulMd: { type: 'string' },
        agentsMd: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tool_search',
    description: 'Search and activate deferred tools (browser_*, desktop_*, host_desktop_*, vault_*, composio_*, dashboard_*, table_*, routine_*, feedback_*, ui_*, env_*, memory_*, channel_*, agent_*, skill_*, mcp__) for this turn. When lazy tool schema loading is enabled, call tool_search to load schemas for a capability before invoking it.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keyword search across tool names and descriptions' },
        category: { type: 'string', description: 'Optional prefix filter (e.g. browser, desktop, host_desktop, vault, dashboard, table, routine, feedback, composio, ui, env, memory, agent, channel, skill, mcp)' },
      },
      additionalProperties: false,
    },
  },
  // ── Wave 7 Tools (#70, #82, #88, #89, #92, #96) ─────────────────────────
  {
    name: 'desktop_list_windows',
    description: 'List open visible X11 windows inside this agent\'s isolated Linux desktop container (id, title, wmClass, pid, active).',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        includeInternal: {
          type: 'boolean',
          description: 'Include unmapped/internal nameless X11 frame windows (default false).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_focus_window',
    description: 'Activate and raise an open X11 window by windowId or partial title inside this agent\'s isolated Linux desktop container.',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        windowId: { type: 'string', description: 'X11 window ID from desktop_list_windows' },
        title: { type: 'string', description: 'Window title substring to match' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_clipboard_get',
    description: 'Read current text from the X11 clipboard inside this agent\'s isolated Linux desktop container (secrets redacted).',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_clipboard_set',
    description: 'Write text into the X11 clipboard inside this agent\'s isolated Linux desktop container.',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Text to place on the container clipboard' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_launch_app',
    description: 'Launch an application inside this agent\'s isolated Linux desktop container (DISPLAY=:1) using nohup without blocking.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Executable name or path (e.g. libreoffice, firefox, mousepad)' },
        args: { type: 'array', items: { type: 'string' }, description: 'Optional command-line arguments' },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_get_screen_info',
    description: 'Get screen dimensions, display ID, and active window details for this agent\'s isolated Linux desktop container.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'channel_post_message',
    description: 'Broadcast or post a message directly to a Command Center room or channel (defaults to current channel).',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        channelId: { type: 'string', description: 'Target channel or room ID (defaults to current channel)' },
        content: { type: 'string', description: 'Markdown message content (1-16000 chars)' },
        notifyMembers: { type: 'boolean', description: 'Wake other room members when posting (default true)' },
      },
      required: ['content'],
      additionalProperties: false,
    },
  },
  {
    name: 'channel_read_messages',
    description: 'Read recent broadcast or conversation messages from a Command Center room or channel (fenced as untrusted peer data).',
    riskTier: 'READ_ONLY',
    tainted: true,
    inputSchema: {
      type: 'object',
      properties: {
        channelId: { type: 'string', description: 'Channel or room ID (defaults to current channel)' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Max messages to return (default 30)' },
        includeSystem: { type: 'boolean', description: 'Include system status/delivery messages (default false)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'agent_archive_inbox',
    description: 'Archive one or more peer messages in your agent inbox by messageIds.',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        messageIds: {
          type: 'array',
          minItems: 1,
          maxItems: 100,
          items: { type: 'string' },
          description: 'Inbox message IDs to archive',
        },
      },
      required: ['messageIds'],
      additionalProperties: false,
    },
  },
  {
    name: 'agent_get_context_status',
    description: 'Inspect this agent\'s active session context window usage, auto-compaction threshold, token breakdown, and persistent session state.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'skill_list',
    description: 'List this agent\'s SKILL.md procedure files (including provenance and active/proposed status).',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['active', 'proposed', 'all'], description: 'Filter by skill status (default all)' },
        provenance: { type: 'string', enum: ['manual', 'taught', 'learned'], description: 'Optional provenance filter' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'skill_read',
    description: 'Read a specific SKILL.md procedure file belonging to this agent by filename.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string', description: 'Skill filename inside skills/ (e.g. deploy-check.md)' },
      },
      required: ['filename'],
      additionalProperties: false,
    },
  },
  {
    name: 'skill_propose',
    description: 'Propose a newly learned reusable skill (written with provenance=learned, status=proposed) for operator review and confirmation.',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string', description: 'Optional .md filename (auto-derived from name if omitted)' },
        name: { type: 'string', description: 'Human-readable skill title' },
        description: { type: 'string', description: 'Concise summary of what the skill does' },
        triggerSummary: { type: 'string', description: 'When to apply this skill' },
        content: { type: 'string', description: 'Markdown instructions/steps for the skill' },
      },
      required: ['name', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'skill_update',
    description: 'Update an existing SKILL.md procedure file inside this agent\'s skills/ directory.',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string', description: 'Target .md skill filename' },
        name: { type: 'string', description: 'Optional updated skill title' },
        description: { type: 'string', description: 'Optional updated description' },
        triggerSummary: { type: 'string', description: 'Optional updated trigger summary' },
        content: { type: 'string', description: 'Updated markdown content' },
      },
      required: ['filename', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'skill_delete',
    description: 'Permanently delete a SKILL.md file from this agent\'s skills/ directory.',
    riskTier: 'DESTRUCTIVE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string', description: 'Skill filename to delete' },
      },
      required: ['filename'],
      additionalProperties: false,
    },
  },
  {
    name: 'table_sweep_scratch',
    description: 'Sweep and delete temporary scratch, expired, or empty shared tables (supports dryRun). Always requires explicit operator approval.',
    riskTier: 'DESTRUCTIVE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        tableIds: { type: 'array', items: { type: 'string' }, description: 'Optional explicit table IDs/slugs to delete' },
        deleteScratch: { type: 'boolean', description: 'Delete tables marked isScratch=true' },
        deleteExpired: { type: 'boolean', description: 'Delete tables whose expiresAt timestamp has passed' },
        deleteEmpty: { type: 'boolean', description: 'Delete tables with zero rows' },
        olderThanHours: { type: 'number', minimum: 0, maximum: 87600, description: 'Only delete tables updated at least N hours ago' },
        dryRun: { type: 'boolean', description: 'Preview matching tables without deleting (default false)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'host_desktop_move',
    description: 'Move the host OS mouse cursor to screen coordinates (x, y). Available only when allowHostDesktopControl is enabled; always requires explicit operator approval.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'Host screen X coordinate' },
        y: { type: 'number', description: 'Host screen Y coordinate' },
      },
      required: ['x', 'y'],
      additionalProperties: false,
    },
  },
  {
    name: 'host_desktop_click',
    description: 'Click the host OS mouse at screen coordinates (x, y). Available only when allowHostDesktopControl is enabled; always requires explicit operator approval.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'Host screen X coordinate' },
        y: { type: 'number', description: 'Host screen Y coordinate' },
        button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button (default left)' },
        doubleClick: { type: 'boolean', description: 'Double-click instead of single click (default false)' },
      },
      required: ['x', 'y'],
      additionalProperties: false,
    },
  },
  {
    name: 'host_desktop_type',
    description: 'Type text onto the active window on the host OS desktop. Available only when allowHostDesktopControl is enabled; always requires explicit operator approval.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Text to type into the focused host window' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'host_desktop_hotkey',
    description: 'Send a keyboard shortcut (e.g. Ctrl+s, Alt+Tab, Return) to the host OS desktop. Available only when allowHostDesktopControl is enabled; always requires explicit operator approval.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        keys: { type: 'string', description: 'Key combination like Ctrl+c, Alt+Tab, or Return' },
      },
      required: ['keys'],
      additionalProperties: false,
    },
  },
  // ── Wave 8 Tools (#101, #108) ───────────────────────────────────────────
  {
    name: 'app_get_changelog',
    description:
      'Inspect Command Center\'s built-in app version, runtime build info, and release changelog entries (filterable by version, keyword/issue query, and limit). Read-only with zero approval needed.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        version: {
          type: 'string',
          description: 'Optional exact or prefix version filter (e.g. "0.21.0")',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Maximum changelog entries to return (default 5, max 50)',
        },
        query: {
          type: 'string',
          description: 'Optional keyword or issue filter (e.g. "#101", "portraits", "sandbox")',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'web_search',
    description:
      'Built-in native web search (works out-of-the-box with zero API keys or external connectors). Returns ranked titles, URLs, domains, and snippets. Output is always tagged as untrusted external data.',
    riskTier: 'READ_ONLY',
    tainted: true,
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search query (1–500 characters)',
        },
        maxResults: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          description: 'Maximum number of ranked results to return (default 5, max 20)',
        },
        recency: {
          type: 'string',
          enum: ['any', 'day', 'week', 'month', 'year'],
          description: 'Optional recency filter (default "any")',
        },
        site: {
          type: 'string',
          description: 'Optional domain filter (e.g. "developer.mozilla.org")',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'taught_skill_replay',
    description:
      'Replay one of this agent\'s saved Teach a Task workflow skills (Browser or Isolated Desktop VM) step-by-step by skill filename or workflow ID, recording the run summary to lastRun. Set dryRun=true to validate steps without executing live interactions.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: true,
    inputSchema: {
      type: 'object',
      properties: {
        skillName: {
          type: 'string',
          description: 'Saved taught skill filename (e.g. "weekly-export.md") or workflow ID',
        },
        dryRun: {
          type: 'boolean',
          description: 'Validate workflow steps without executing live browser or desktop actions (default false)',
        },
        startStepOrder: {
          type: 'integer',
          minimum: 0,
          description: 'Optional 0-indexed step order to resume replay from (default 0)',
        },
        stopOnError: {
          type: 'boolean',
          description: 'Stop replay immediately on the first failed step (default true)',
        },
      },
      required: ['skillName'],
      additionalProperties: false,
    },
  },
  // ── Wave 9 Tool Parity (#128) ───────────────────────────────────────────
  {
    name: 'web_fetch',
    description:
      'Fetch a public http/https URL with SSRF guards and return its sanitized text content (always tagged as untrusted external data).',
    riskTier: 'READ_ONLY',
    tainted: true,
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public http:// or https:// URL to fetch' },
        method: { type: 'string', enum: ['GET', 'HEAD'], description: 'HTTP method (default GET)' },
        maxBytes: { type: 'integer', minimum: 1024, maximum: 262144, description: 'Optional response byte cap (default 65536)' },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'feedback_get_report',
    description: 'Inspect a single Feedback Hub report by ID (full details, diagnostics, and markdown).',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        reportId: { type: 'string', description: 'Feedback report ID (e.g. fb-...)' },
      },
      required: ['reportId'],
      additionalProperties: false,
    },
  },
  {
    name: 'webhook_create',
    description: 'Create a new incoming webhook bound to an agent and channel. Returns the one-time webhook secret.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Webhook display name' },
        slug: { type: 'string', description: 'Optional lowercase URL slug' },
        agentId: { type: 'string', description: 'Target agent ID (defaults to this agent)' },
        channelId: { type: 'string', description: 'Target channel ID (defaults to agent DM)' },
        promptTemplate: { type: 'string', description: 'Prompt template (use {{payload}} placeholder)' },
        quietExitEnabled: { type: 'boolean', description: 'Allow quiet exit (default true)' },
        enabled: { type: 'boolean', description: 'Whether enabled immediately (default true)' },
      },
      required: ['name', 'promptTemplate'],
      additionalProperties: false,
    },
  },
  {
    name: 'webhook_update',
    description: 'Update an existing incoming webhook by ID, optionally rotating its secret.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        webhookId: { type: 'string', description: 'Webhook ID' },
        name: { type: 'string' },
        promptTemplate: { type: 'string' },
        quietExitEnabled: { type: 'boolean' },
        enabled: { type: 'boolean' },
        rotateSecret: { type: 'boolean', description: 'Generate a new webhook secret' },
      },
      required: ['webhookId'],
      additionalProperties: false,
    },
  },
  {
    name: 'webhook_delete',
    description: 'Permanently delete an incoming webhook by ID.',
    riskTier: 'DESTRUCTIVE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        webhookId: { type: 'string', description: 'Webhook ID to delete' },
      },
      required: ['webhookId'],
      additionalProperties: false,
    },
  },
  {
    name: 'webhook_get_logs',
    description: 'List recent delivery logs for an incoming webhook.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        webhookId: { type: 'string', description: 'Webhook ID' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Max log entries (default 20)' },
      },
      required: ['webhookId'],
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_copy_to_workspace',
    description: 'Copy a file from the isolated Linux desktop container (/home/agent) into this agent\'s host workspace files/ directory.',
    riskTier: 'WORKSPACE_WRITE',
    tainted: true,
    inputSchema: {
      type: 'object',
      properties: {
        sourcePath: { type: 'string', description: 'Relative path inside isolated desktop /home/agent' },
        destPath: { type: 'string', description: 'Destination relative path inside host workspace files/' },
      },
      required: ['sourcePath', 'destPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_copy_from_workspace',
    description: 'Copy a file from this agent\'s host workspace files/ directory into the isolated Linux desktop container (/home/agent).',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        sourcePath: { type: 'string', description: 'Relative path inside host workspace files/' },
        destPath: { type: 'string', description: 'Destination relative path inside isolated desktop /home/agent' },
      },
      required: ['sourcePath', 'destPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'routine_get_runs',
    description: 'Retrieve execution history (run summaries) for a scheduled cron routine.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        routineId: { type: 'string', description: 'Routine ID' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Max run summaries (default 20)' },
      },
      required: ['routineId'],
      additionalProperties: false,
    },
  },
  {
    name: 'channel_create_room',
    description: 'Create a multi-agent room channel with coordinator and members.',
    riskTier: 'SETTINGS_CHANGE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Room display name' },
        slug: { type: 'string', description: 'Optional lowercase hyphenated slug' },
        coordinatorAgentId: { type: 'string', description: 'Coordinator agent ID (defaults to this agent)' },
        memberAgentIds: { type: 'array', items: { type: 'string' }, description: 'Additional member agent IDs' },
        maxHandoffHops: { type: 'integer', minimum: 1, maximum: 10, description: 'Max delegation hops (default 4)' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'channel_update_members',
    description: 'Update members or coordinator of an existing room channel.',
    riskTier: 'SETTINGS_CHANGE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        channelId: { type: 'string', description: 'Room channel ID or slug' },
        name: { type: 'string' },
        coordinatorAgentId: { type: 'string' },
        memberAgentIds: { type: 'array', items: { type: 'string' } },
        addAgentIds: { type: 'array', items: { type: 'string' } },
        removeAgentIds: { type: 'array', items: { type: 'string' } },
        maxHandoffHops: { type: 'integer', minimum: 1, maximum: 10 },
      },
      required: ['channelId'],
      additionalProperties: false,
    },
  },
  {
    name: 'channel_delete',
    description: 'Permanently delete a room channel by ID or slug.',
    riskTier: 'DESTRUCTIVE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        channelId: { type: 'string', description: 'Room channel ID or slug' },
      },
      required: ['channelId'],
      additionalProperties: false,
    },
  },
  {
    name: 'agent_compact_context',
    description: 'Trigger immediate context compaction for this agent\'s active session.',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        keepRecentTurns: { type: 'integer', minimum: 1, maximum: 40 },
        focusNote: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'browser_upload_file',
    description: 'Upload a workspace file into a file input element on the active browser page.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string' },
        selector: { type: 'string' },
        filePath: { type: 'string', description: 'Relative path inside workspace files/' },
      },
      required: ['filePath'],
      additionalProperties: false,
    },
  },
  {
    name: 'browser_get_downloads',
    description: 'List recent browser downloads for this agent\'s profile.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'browser_evaluate',
    description: 'Evaluate a JavaScript expression on the active browser page and return the JSON-serialized result.',
    riskTier: 'EXTERNAL_SIDE_EFFECT',
    tainted: true,
    inputSchema: {
      type: 'object',
      properties: {
        expression: { type: 'string', description: 'JavaScript expression to evaluate in page context' },
      },
      required: ['expression'],
      additionalProperties: false,
    },
  },
  {
    name: 'env_delete_shared_file',
    description: 'Delete a file from the cross-agent Shared environment folder (requires mountSharedFolder == read-write).',
    riskTier: 'DESTRUCTIVE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside Shared folder' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'agent_delete',
    description: 'Permanently delete a peer agent (refuses to delete self or the last remaining agent).',
    riskTier: 'DESTRUCTIVE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Target agent ID or slug' },
      },
      required: ['agentId'],
      additionalProperties: false,
    },
  },
  {
    name: 'agent_import',
    description: 'Import an external agent definition (JSON or Markdown) into Command Center.',
    riskTier: 'SETTINGS_CHANGE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        sourceFormat: { type: 'string', enum: ['auto', 'openbot_json', 'generic_json', 'markdown'] },
        rawContent: { type: 'string' },
        definition: { type: 'object' },
        overrides: { type: 'object' },
        dryRun: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'agent_export',
    description: 'Export an agent\'s portable JSON definition (profile, SOUL.md, AGENTS.md, memories, and tool policy).',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Target agent ID or slug (defaults to this agent)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'html_render',
    description: 'Render a sandboxed interactive HTML card inline in the chat interface (max 64 KB).',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Card title (1-160 chars)' },
        html: { type: 'string', description: 'HTML markup to render (max 64 KB)' },
        heightPx: { type: 'integer', minimum: 80, maximum: 800, description: 'Card height in pixels (clamped 80-800, default 320)' },
        allowScripts: { type: 'boolean', description: 'Allow sandboxed scripts inside iframe (default true)' },
      },
      required: ['title', 'html'],
      additionalProperties: false,
    },
  },
  {
    name: 'site_publish',
    description: 'Publish a static HTML site (with optional asset files) under /sites/<slug>/.',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Site slug (a-z, 0-9, hyphen)' },
        title: { type: 'string', description: 'Site title' },
        description: { type: 'string', description: 'Optional description' },
        html: { type: 'string', description: 'Entry index.html content' },
        assetFiles: { type: 'object', description: 'Optional map of relative path -> content' },
      },
      required: ['slug', 'title', 'html'],
      additionalProperties: false,
    },
  },
  {
    name: 'site_list',
    description: 'List published static sites.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'site_get',
    description: 'Get metadata for a published static site by slug.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Site slug' },
      },
      required: ['slug'],
      additionalProperties: false,
    },
  },
  {
    name: 'site_delete',
    description: 'Delete a published static site by slug.',
    riskTier: 'DESTRUCTIVE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Site slug' },
      },
      required: ['slug'],
      additionalProperties: false,
    },
  },
  {
    name: 'await_event',
    description: 'Pause this turn until a matching webhook/file/custom event arrives, then resume automatically.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        eventType: { type: 'string', enum: ['webhook', 'file_change', 'inbox', 'custom'], description: 'Event type to wait for' },
        matchKey: { type: 'string', description: 'Webhook slug, file path, or custom event key' },
        resumePrompt: { type: 'string', description: 'Prompt to run when the event fires' },
        expiresAt: { type: 'string', description: 'Optional ISO-8601 expiration timestamp' },
      },
      required: ['eventType', 'matchKey', 'resumePrompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'event_subscriptions_list',
    description: 'List active and historical event subscriptions for this agent.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Optional filter by agent ID (defaults to this agent)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'event_subscription_cancel',
    description: 'Cancel a waiting event subscription by ID.',
    riskTier: 'WORKSPACE_WRITE',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        subscriptionId: { type: 'string', description: 'Subscription ID to cancel' },
      },
      required: ['subscriptionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'agent_usage_report',
    description: 'Get aggregated token usage and estimated spend report from the local token ledger.',
    riskTier: 'READ_ONLY',
    tainted: false,
    inputSchema: {
      type: 'object',
      properties: {
        range: { type: 'string', enum: ['24h', '7d', '30d', 'all'], description: 'Time range (default 30d)' },
        agentId: { type: 'string', description: 'Optional agent ID filter' },
      },
      additionalProperties: false,
    },
  },
];

export function formatCompactBrowserSnapshot(snap: BrowserSnapshotResult): {
  url: string;
  title: string;
  treeText: string;
  text: string;
  elementCount: number;
} {
  return {
    url: snap.url,
    title: snap.title,
    treeText: snap.treeText,
    text: snap.text.slice(0, 2500),
    elementCount: Array.isArray(snap.elements) ? snap.elements.length : 0,
  };
}

export interface TruncatedToolOutput {
  text: string;
  truncated: boolean;
  totalChars: number;
  keptChars: number;
  omittedChars: number;
}

export function truncateToolOutputForLlm(
  text: string,
  maxChars = 16_000,
  headChars = 4_000,
): TruncatedToolOutput {
  const safeText = text ?? '';
  const totalChars = safeText.length;
  if (!safeText || totalChars <= maxChars) {
    return {
      text: safeText,
      truncated: false,
      totalChars,
      keptChars: totalChars,
      omittedChars: 0,
    };
  }
  const safeHead = Math.max(0, Math.min(headChars, Math.floor(maxChars * 0.75)));
  const tailChars = Math.max(256, maxChars - safeHead);
  const omittedChars = totalChars - safeHead - tailChars;
  if (omittedChars <= 0) {
    return {
      text: safeText,
      truncated: false,
      totalChars,
      keptChars: totalChars,
      omittedChars: 0,
    };
  }
  const keptChars = safeHead + tailChars;
  return {
    text: `${safeText.slice(0, safeHead)}\n\n... [${omittedChars} characters omitted for token efficiency | [OUTPUT_ELIDED: tool_output_truncated | omittedChars=${omittedChars} — re-verify before claiming success]] ...\n\n${safeText.slice(totalChars - tailChars)}`,
    truncated: true,
    totalChars,
    keptChars,
    omittedChars,
  };
}

export type DelegateTaskHandler = (input: {
  toAgentSlug: string;
  taskGoal: string;
  constraints?: string;
  artifactPaths?: string[];
  signal?: AbortSignal;
}) => Promise<string>;

export interface InboxWakeResult {
  status:
    | 'woken'
    | 'queued_for_busy_peer'
    | 'surfaced_mid_turn'
    | 'stored_only'
    | 'skipped_hop_limit'
    | 'skipped_no_provider';
  jobId?: string;
  detail: string;
}

export type InboxWakeHandler = (input: {
  message: { id: string; subject: string; body: string };
  fromAgent: AgentRecord;
  toAgent: AgentRecord;
  senderChannelId?: string | null;
}) => Promise<InboxWakeResult>;

export interface BuiltInExecutionContext {
  agent: AgentRecord;
  store: CommandCenterStore;
  workspaces: WorkspaceManager;
  browserManager?: BrowserManager;
  environmentRuntime?: EnvironmentRuntime;
  approvalGate?: ApprovalGate;
  eventBus?: EventBus;
  channelId?: string;
  jobId?: string;
  signal?: AbortSignal;
  onDelegateTask?: DelegateTaskHandler;
  onInboxMessageSent?: InboxWakeHandler;
  dataDir?: string;
  desktopRuntime?: ContainerDesktopRuntime;
  sandboxRegistry?: SandboxRegistry;
  vaultService?: VaultService;
  redactor?: SecretRedactor;
  router?: ModelRouter;
  composioService?: ComposioService;
  routineScheduler?: RoutineScheduler;
  teachRecorder?: TeachRecorder;
  availableToolsForSearch?: ToolDescriptor[];
  onActivateTools?: (toolNames: string[]) => void;
  channelKind?: 'dm' | 'room';
  quietExitEnabled?: boolean;
  sitesManager?: {
    publishSite: (agentId: string, input: unknown) => unknown;
    listSites: () => unknown[];
    getSite: (slug: string) => unknown | null;
    deleteSite: (slug: string) => boolean;
  };
  eventWaitRegistry?: {
    subscribe: (input: {
      agentId: string;
      channelId?: string | null;
      jobId?: string | null;
      eventType: 'webhook' | 'file_change' | 'inbox' | 'custom';
      matchKey: string;
      resumePrompt: string;
      expiresAt?: string | null;
    }) => unknown;
    list: (agentId?: string) => unknown[];
    cancel: (subscriptionId: string) => boolean;
  };
  wakeRoomMembers?: (input: {
    channel: ChannelWithMembers;
    message: MessageRecord;
    senderAgent: AgentRecord;
    notifyMembers: boolean;
  }) => { wokenAgents: string[]; skippedAgents: string[] };
  onHtmlCard?: (card: HtmlCardAttachment) => void;
  onAwaitEvent?: (sub: {
    eventType: 'webhook' | 'file_change' | 'inbox' | 'custom';
    matchKey: string;
    resumePrompt: string;
    expiresAt?: string | null;
  }) => void;
}

export function validateDashboardWidgetTableBinding(
  store: CommandCenterStore,
  widget: DashboardWidgetInput,
): void {
  if (
    (widget.type !== 'bar_chart' && widget.type !== 'line_chart' && widget.type !== 'table') ||
    !widget.tableSlug
  ) {
    return;
  }
  const table = store.getSharedTable(widget.tableSlug);
  if (!table) {
    const available = store
      .listSharedTables()
      .map((t) => t.slug)
      .slice(0, 12);
    const hint =
      available.length > 0
        ? `Available table slugs: ${available.join(', ')}.`
        : 'No shared tables exist yet — call table_create first.';
    const err = new Error(
      `Widget "${widget.title}" references nonexistent tableSlug "${widget.tableSlug}". ${hint}`,
    ) as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  }
  const validKeys = new Set(table.columns.map((c) => c.key));
  const validList = Array.from(validKeys).join(', ') || '(none)';
  if (widget.type === 'bar_chart' || widget.type === 'line_chart') {
    if (widget.labelKey && !validKeys.has(widget.labelKey)) {
      const err = new Error(
        `Widget "${widget.title}" labelKey "${widget.labelKey}" does not exist on table "${table.slug}". Valid columns: ${validList}.`,
      ) as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }
    if (widget.valueKey && !validKeys.has(widget.valueKey)) {
      const err = new Error(
        `Widget "${widget.title}" valueKey "${widget.valueKey}" does not exist on table "${table.slug}". Valid columns: ${validList}.`,
      ) as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }
  }
}

export function getBuiltInToolMeta(name: string): BuiltInToolMetadata | null {
  return BUILTIN_TOOL_CATALOG.find((t) => t.name === name) ?? null;
}

async function awaitInboxReply(params: {
  store: CommandCenterStore;
  eventBus?: EventBus;
  selfAgentId: string;
  peerAgentId: string;
  sentMessageId: string;
  sentCreatedAt: string;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<AgentInboxMessageRecord | null> {
  const findReply = (): AgentInboxMessageRecord | null => {
    const recent = params.store.listAgentInboxMessages(params.selfAgentId, {
      status: 'all',
      limit: 25,
      includeSent: false,
    });
    return (
      recent.find(
        (m) =>
          m.replyToId === params.sentMessageId ||
          (m.fromAgentId === params.peerAgentId &&
            m.id !== params.sentMessageId &&
            m.createdAt >= params.sentCreatedAt),
      ) ?? null
    );
  };

  const immediate = findReply();
  if (immediate || params.timeoutMs <= 0 || params.signal?.aborted) {
    return immediate;
  }

  return new Promise<AgentInboxMessageRecord | null>((resolve) => {
    let settled = false;
    let unsub: (() => void) | undefined;
    let pollTimer: ReturnType<typeof setInterval> | undefined;

    const clampedTimeoutMs = Math.min(
      30_000,
      Math.max(100, Math.trunc(Number(params.timeoutMs) || 5_000)),
    );
    const deadlineMs = Date.now() + clampedTimeoutMs;

    const finish = (reply: AgentInboxMessageRecord | null) => {
      if (settled) return;
      settled = true;
      unsub?.();
      if (pollTimer) clearInterval(pollTimer);
      params.signal?.removeEventListener('abort', onAbort);
      resolve(reply);
    };

    const check = () => {
      const hit = findReply();
      if (hit) {
        finish(hit);
        return;
      }
      if (Date.now() >= deadlineMs) {
        finish(null);
      }
    };

    const onAbort = () => finish(null);

    if (params.signal) {
      params.signal.addEventListener('abort', onAbort, { once: true });
    }
    if (params.eventBus) {
      unsub = params.eventBus.subscribe((ev) => {
        if (ev.type === 'agent_inbox_updated' && ev.data.toAgentId === params.selfAgentId) {
          check();
        }
      });
    }
    // Fixed 200ms polling interval; timeout deadline is checked inside the interval loop (CodeQL #105).
    pollTimer = setInterval(check, 200);
    pollTimer.unref?.();

    check();
  });
}

export async function executeBuiltInTool(
  name: string,
  args: Record<string, unknown>,
  ctx: BuiltInExecutionContext,
): Promise<{ output: string; tainted: boolean; mutatedBrain: boolean; quietExitReason?: string }> {
  switch (name) {
    case 'workspace_list_files': {
      const detailed = ctx.workspaces.listFilesDetailed(ctx.agent.workspacePath);
      return {
        output: JSON.stringify({
          files: detailed.files,
          count: detailed.files.length,
          truncated: detailed.truncated,
          truncatedByDepth: detailed.truncatedByDepth,
          truncatedByLimit: detailed.truncatedByLimit,
          maxDepth: detailed.maxDepth,
          maxEntries: detailed.maxEntries,
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'workspace_read_file': {
      const relPath = String(args.path ?? '');
      const hasRange =
        args.startLine !== undefined ||
        args.endLine !== undefined ||
        args.byteOffset !== undefined ||
        args.maxBytes !== undefined;
      if (hasRange) {
        const ranged = ctx.workspaces.readWorkspaceFileRange(ctx.agent.workspacePath, relPath, {
          startLine: typeof args.startLine === 'number' ? args.startLine : undefined,
          endLine: typeof args.endLine === 'number' ? args.endLine : undefined,
          byteOffset: typeof args.byteOffset === 'number' ? args.byteOffset : undefined,
          maxBytes: typeof args.maxBytes === 'number' ? args.maxBytes : undefined,
        });
        return {
          output: JSON.stringify(ranged),
          tainted: true,
          mutatedBrain: false,
        };
      }
      try {
        const file = ctx.workspaces.readWorkspaceFile(ctx.agent.workspacePath, relPath);
        return {
          output: truncateToolOutputForLlm(file.content, 32_000, 20_000).text,
          tainted: true,
          mutatedBrain: false,
        };
      } catch (err) {
        if ((err as { statusCode?: number })?.statusCode === 413) {
          const ranged = ctx.workspaces.readWorkspaceFileRange(ctx.agent.workspacePath, relPath, {
            byteOffset: 0,
            maxBytes: 65_536,
          });
          return {
            output: JSON.stringify({
              ...ranged,
              note: 'File exceeds 512 KB full read limit; returned first chunk. Use byteOffset or startLine/endLine to read more.',
            }),
            tainted: true,
            mutatedBrain: false,
          };
        }
        throw err;
      }
    }

    case 'workspace_write_file': {
      const relPath = String(args.path ?? '');
      const content = String(args.content ?? '');
      const res = ctx.workspaces.writeWorkspaceFile(ctx.agent.workspacePath, relPath, content);
      return { output: JSON.stringify({ ok: true, ...res }), tainted: false, mutatedBrain: true };
    }

    case 'workspace_delete_file': {
      const relPath = String(args.path ?? '');
      const res = ctx.workspaces.deleteWorkspaceFile(ctx.agent.workspacePath, relPath);
      return { output: JSON.stringify({ ok: true, ...res }), tainted: false, mutatedBrain: true };
    }

    case 'memory_search': {
      const query = String(args.query ?? '');
      const items = ctx.store.searchMemory(ctx.agent.id, query);
      return {
        output: JSON.stringify({
          count: items.length,
          items: items.map((i) => ({
            id: i.id,
            tier: normalizeMemoryTier(i.tier),
            legacyTier: i.tier,
            category: i.category,
            pinned: i.pinned,
            content: i.content,
            source: i.source ?? 'manual',
            autoCapturedAt: i.autoCapturedAt ?? null,
            undoneAt: i.undoneAt ?? null,
          })),
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'memory_save': {
      const content = String(args.content ?? '').trim();
      if (!content) {
        throw new Error('memory_save requires non-empty content');
      }
      const category = typeof args.category === 'string' && args.category.trim() ? args.category.trim() : 'fact';
      const normalizedTier =
        args.tier === 'essential' || args.tier === 'core'
          ? 'essential'
          : args.tier === 'searchable' || args.tier === 'archive'
            ? 'searchable'
            : 'essential';
      const tier: MemoryTier = normalizedTier;
      const pinned = typeof args.pinned === 'boolean' ? args.pinned : normalizedTier === 'essential';
      const res = ctx.store.createMemoryItemWithCap({
        agentId: ctx.agent.id,
        tier,
        category,
        content,
        pinned,
      });
      if (!res.saved) {
        ctx.eventBus?.emitEvent({
          type: 'notification',
          data: {
            id: `ntf-memcap-${Date.now()}`,
            level: 'warning',
            title: `Memory Limit Reached — ${ctx.agent.name}`,
            body: res.error ?? `Agent reached its maximum of ${res.limit} memories.`,
            agentId: ctx.agent.id,
            channelId: ctx.channelId ?? null,
            jobId: ctx.jobId ?? null,
            createdAt: new Date().toISOString(),
          },
        });
        return {
          output: JSON.stringify({
            ok: false,
            capReached: true,
            currentCount: res.currentCount,
            limit: res.limit,
            message: res.error,
          }),
          tainted: false,
          mutatedBrain: false,
        };
      }
      const budgetSummary = ctx.store.getMemoryBudgetSummary(ctx.agent.id);
      const autoStatus = ctx.store.getMemoryAutoCaptureStatus(ctx.agent.id);
      return {
        output: JSON.stringify({
          ok: true,
          item: res.item
            ? {
                ...res.item,
                tier: normalizeMemoryTier(res.item.tier),
                source: res.item.source ?? 'manual',
                autoCapturedAt: res.item.autoCapturedAt ?? null,
                undoneAt: res.item.undoneAt ?? null,
              }
            : null,
          prunedCount: res.prunedCount,
          autoCaptureStatus: autoStatus,
          essentialBytesUsed: budgetSummary.essentialBytesUsed,
          essentialBudgetBytes: budgetSummary.essentialBudgetBytes,
        }),
        tainted: false,
        mutatedBrain: true,
      };
    }

    case 'report_quiet_exit':
    case 'routine_no_update': {
      const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : 'Nothing actionable to report';
      return {
        output: JSON.stringify({ ok: true, quietExit: true, reason }),
        tainted: false,
        mutatedBrain: false,
        quietExitReason: reason,
      };
    }

    case 'browser_open': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const opened = await ctx.browserManager.openTab(profile.id, {
        url: typeof args.url === 'string' && args.url.trim() ? args.url.trim() : undefined,
        pinned: Boolean(args.pinned),
        temporary: typeof args.temporary === 'boolean' ? args.temporary : !args.pinned,
      });
      return { output: JSON.stringify({ ok: true, tab: opened.tab }), tainted: true, mutatedBrain: false };
    }

    case 'browser_list_tabs': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const tabs = ctx.browserManager.listTabs(profile.id);
      const isIsolated = ctx.agent.environment?.mode === 'isolated_desktop';
      const desktopState = isIsolated && ctx.desktopRuntime ? ctx.desktopRuntime.getDesktopState(ctx.agent) : null;
      const payload: Record<string, unknown> = { profileId: profile.id, tabs };
      if (desktopState) {
        payload.engineStatus = desktopState.status;
        payload.containerStatus = desktopState.status;
        if (ctx.desktopRuntime) {
          payload.engineKind = ctx.desktopRuntime.transport.engineKind ?? null;
          payload.engineName = ctx.desktopRuntime.transport.displayName ?? null;
        }
        if (
          desktopState.status === 'error' ||
          desktopState.status === 'engine_offline'
        ) {
          payload.error = desktopState.lastError ?? `Desktop container status is ${desktopState.status}.`;
        }
      }
      return { output: JSON.stringify(payload), tainted: false, mutatedBrain: false };
    }

    case 'browser_navigate': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      if (typeof args.tabId === 'string' && args.tabId.trim()) {
        await ctx.browserManager.switchTab(profile.id, args.tabId.trim());
      }
      const res = await ctx.browserManager.navigate(profile.id, String(args.url ?? ''), {
        agentId: ctx.agent.id,
        signal: ctx.signal,
      });
      return { output: JSON.stringify(res), tainted: true, mutatedBrain: false };
    }

    case 'browser_snapshot': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const res = await ctx.browserManager.snapshot(profile.id);
      return { output: JSON.stringify(formatCompactBrowserSnapshot(res)), tainted: true, mutatedBrain: false };
    }

    case 'browser_click': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const button =
        args.button === 'right' || args.button === 'middle' ? args.button : 'left';
      const res = await ctx.browserManager.click(
        profile.id,
        {
          ref: typeof args.ref === 'string' ? args.ref : undefined,
          selector: typeof args.selector === 'string' ? args.selector : undefined,
          x: typeof args.x === 'number' ? args.x : undefined,
          y: typeof args.y === 'number' ? args.y : undefined,
          button,
          clickCount: typeof args.clickCount === 'number' ? args.clickCount : undefined,
        },
        { agentId: ctx.agent.id, signal: ctx.signal },
      );
      return { output: JSON.stringify(res), tainted: true, mutatedBrain: false };
    }

    case 'browser_hover': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const res = await ctx.browserManager.hoverElement(
        profile.id,
        {
          ref: typeof args.ref === 'string' ? args.ref : undefined,
          selector: typeof args.selector === 'string' ? args.selector : undefined,
          x: typeof args.x === 'number' ? args.x : undefined,
          y: typeof args.y === 'number' ? args.y : undefined,
        },
        { agentId: ctx.agent.id, signal: ctx.signal },
      );
      return { output: JSON.stringify(res), tainted: true, mutatedBrain: false };
    }

    case 'browser_drag': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const res = await ctx.browserManager.dragElement(
        profile.id,
        {
          fromRef: typeof args.fromRef === 'string' ? args.fromRef : undefined,
          fromSelector: typeof args.fromSelector === 'string' ? args.fromSelector : undefined,
          fromX: typeof args.fromX === 'number' ? args.fromX : undefined,
          fromY: typeof args.fromY === 'number' ? args.fromY : undefined,
          toRef: typeof args.toRef === 'string' ? args.toRef : undefined,
          toSelector: typeof args.toSelector === 'string' ? args.toSelector : undefined,
          toX: typeof args.toX === 'number' ? args.toX : undefined,
          toY: typeof args.toY === 'number' ? args.toY : undefined,
          steps: typeof args.steps === 'number' ? args.steps : undefined,
        },
        { agentId: ctx.agent.id, signal: ctx.signal },
      );
      return { output: JSON.stringify(res), tainted: true, mutatedBrain: false };
    }

    case 'browser_type': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const res = await ctx.browserManager.typeText(
        profile.id,
        {
          ref: typeof args.ref === 'string' ? args.ref : undefined,
          selector: typeof args.selector === 'string' ? args.selector : undefined,
          text: String(args.text ?? ''),
          clear: typeof args.clear === 'boolean' ? args.clear : true,
          submit: Boolean(args.submit),
        },
        { agentId: ctx.agent.id, signal: ctx.signal },
      );
      return { output: JSON.stringify(res), tainted: true, mutatedBrain: false };
    }

    case 'browser_fill_fields': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const fields = Array.isArray(args.fields)
        ? args.fields.map((f) => {
            const obj = (f ?? {}) as Record<string, unknown>;
            return {
              ref: typeof obj.ref === 'string' ? obj.ref : undefined,
              selector: typeof obj.selector === 'string' ? obj.selector : undefined,
              value: String(obj.value ?? ''),
            };
          })
        : [];
      const submitTarget =
        typeof args.submitRef === 'string' || typeof args.submitSelector === 'string'
          ? {
              ref: typeof args.submitRef === 'string' ? args.submitRef : undefined,
              selector: typeof args.submitSelector === 'string' ? args.submitSelector : undefined,
            }
          : undefined;
      const res = await ctx.browserManager.fillFields(profile.id, fields, {
        agentId: ctx.agent.id,
        signal: ctx.signal,
        submitTarget,
      });
      return { output: JSON.stringify(res), tainted: true, mutatedBrain: false };
    }

    case 'browser_scroll': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const direction =
        args.direction === 'up' || args.direction === 'down' || args.direction === 'top' || args.direction === 'bottom'
          ? args.direction
          : 'down';
      const res = await ctx.browserManager.scrollPage(
        profile.id,
        { direction, deltaY: typeof args.deltaY === 'number' ? args.deltaY : undefined },
        { agentId: ctx.agent.id, signal: ctx.signal },
      );
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'browser_select': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const res = await ctx.browserManager.selectOption(
        profile.id,
        {
          ref: typeof args.ref === 'string' ? args.ref : undefined,
          selector: typeof args.selector === 'string' ? args.selector : undefined,
          value: String(args.value ?? ''),
        },
        { agentId: ctx.agent.id, signal: ctx.signal },
      );
      return { output: JSON.stringify(res), tainted: true, mutatedBrain: false };
    }

    case 'browser_wait': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const res = await ctx.browserManager.waitForCondition(profile.id, {
        selector: typeof args.selector === 'string' ? args.selector : undefined,
        text: typeof args.text === 'string' ? args.text : undefined,
        ms: typeof args.ms === 'number' ? args.ms : undefined,
        timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
      });
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'browser_screenshot': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const buf = await ctx.browserManager.captureScreenshot(profile.id);
      const rawName = typeof args.filename === 'string' && args.filename.trim() ? args.filename.trim() : `browser-${Date.now()}.jpg`;
      const saved = ctx.workspaces.saveAttachmentFile(ctx.agent.workspacePath, 'shot', rawName, buf);
      return {
        output: JSON.stringify({ ok: true, path: saved.workspaceRelPath, bytes: saved.sizeBytes }),
        tainted: false,
        mutatedBrain: true,
      };
    }

    case 'browser_close_tab': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const res = await ctx.browserManager.closeTab(
        profile.id,
        typeof args.tabId === 'string' ? args.tabId : undefined,
      );
      return { output: JSON.stringify({ ok: res.closed, tabCount: res.profile?.tabs?.length ?? 0 }), tainted: false, mutatedBrain: false };
    }

    case 'terminal_exec': {
      if (!ctx.environmentRuntime) throw new Error('EnvironmentRuntime unavailable');
      const res = await ctx.environmentRuntime.runCommand(ctx.agent, String(args.command ?? ''), {
        initiatedBy: 'agent',
        signal: ctx.signal,
        timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
      });
      const termState = ctx.environmentRuntime.getTerminalState(ctx.agent);
      const stdoutRes = truncateToolOutputForLlm(res.stdout ?? '', 16_000, 4_000);
      const stderrRes = truncateToolOutputForLlm(res.stderr ?? '', 8_000, 2_000);
      const compactRes = {
        ...res,
        cwd: termState.cwd,
        runtimeKind: termState.runtimeKind,
        stdout: stdoutRes.text,
        stderr: stderrRes.text,
        truncated: stdoutRes.truncated || stderrRes.truncated,
        stdoutTruncated: stdoutRes.truncated,
        stderrTruncated: stderrRes.truncated,
        stdoutTotalChars: stdoutRes.totalChars,
        stderrTotalChars: stderrRes.totalChars,
        stdoutOmittedChars: stdoutRes.omittedChars,
        stderrOmittedChars: stderrRes.omittedChars,
      };
      return { output: JSON.stringify(compactRes), tainted: false, mutatedBrain: false };
    }

    case 'vault_fill_login': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const res = await ctx.browserManager.vaultFill(profile.id, {
        agentId: ctx.agent.id,
        handle: String(args.handle ?? ''),
        usernameSelector:
          typeof args.usernameSelector === 'string'
            ? args.usernameSelector
            : typeof args.usernameRef === 'string'
              ? `[data-cc-ref="${args.usernameRef}"]`
              : undefined,
        passwordSelector:
          typeof args.passwordSelector === 'string'
            ? args.passwordSelector
            : typeof args.passwordRef === 'string'
              ? `[data-cc-ref="${args.passwordRef}"]`
              : undefined,
        totpSelector:
          typeof args.totpSelector === 'string'
            ? args.totpSelector
            : typeof args.totpRef === 'string'
              ? `[data-cc-ref="${args.totpRef}"]`
              : undefined,
        submitSelector:
          typeof args.submitSelector === 'string'
            ? args.submitSelector
            : typeof args.submitRef === 'string'
              ? `[data-cc-ref="${args.submitRef}"]`
              : undefined,
      });
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'vault_fill_totp': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const res = await ctx.browserManager.vaultFillTotp(profile.id, {
        agentId: ctx.agent.id,
        handle: String(args.handle ?? ''),
        target: {
          ref: typeof args.ref === 'string' ? args.ref : undefined,
          selector: typeof args.selector === 'string' ? args.selector : undefined,
        },
        submitTarget:
          typeof args.submitRef === 'string' || typeof args.submitSelector === 'string'
            ? {
                ref: typeof args.submitRef === 'string' ? args.submitRef : undefined,
                selector: typeof args.submitSelector === 'string' ? args.submitSelector : undefined,
              }
            : undefined,
      });
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'vault_fill_card': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const optTarget = (refKey: string, selKey: string) =>
        typeof args[refKey] === 'string' || typeof args[selKey] === 'string'
          ? {
              ref: typeof args[refKey] === 'string' ? (args[refKey] as string) : undefined,
              selector: typeof args[selKey] === 'string' ? (args[selKey] as string) : undefined,
            }
          : undefined;
      const res = await ctx.browserManager.vaultFillCard(profile.id, {
        agentId: ctx.agent.id,
        handle: String(args.handle ?? ''),
        cardholderTarget: optTarget('cardholderRef', 'cardholderSelector'),
        numberTarget: optTarget('numberRef', 'numberSelector'),
        expMonthTarget: optTarget('expMonthRef', 'expMonthSelector'),
        expYearTarget: optTarget('expYearRef', 'expYearSelector'),
        expTarget: optTarget('expRef', 'expSelector'),
        cvvTarget: optTarget('cvvRef', 'cvvSelector'),
        zipTarget: optTarget('zipRef', 'zipSelector'),
      });
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'vault_fill_contact': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const optTarget = (refKey: string, selKey: string) =>
        typeof args[refKey] === 'string' || typeof args[selKey] === 'string'
          ? {
              ref: typeof args[refKey] === 'string' ? (args[refKey] as string) : undefined,
              selector: typeof args[selKey] === 'string' ? (args[selKey] as string) : undefined,
            }
          : undefined;
      const res = await ctx.browserManager.vaultFillContact(profile.id, {
        agentId: ctx.agent.id,
        handle: String(args.handle ?? ''),
        nameTarget: optTarget('nameRef', 'nameSelector'),
        emailTarget: optTarget('emailRef', 'emailSelector'),
        phoneTarget: optTarget('phoneRef', 'phoneSelector'),
        addressTarget: optTarget('addressRef', 'addressSelector'),
        cityTarget: optTarget('cityRef', 'citySelector'),
        stateTarget: optTarget('stateRef', 'stateSelector'),
        postalCodeTarget: optTarget('postalCodeRef', 'postalCodeSelector'),
        countryTarget: optTarget('countryRef', 'countrySelector'),
      });
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'browser_vault_fill': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const res = await ctx.browserManager.vaultFill(profile.id, {
        agentId: ctx.agent.id,
        handle: String(args.handle ?? ''),
        usernameSelector: typeof args.usernameSelector === 'string' ? args.usernameSelector : undefined,
        passwordSelector: typeof args.passwordSelector === 'string' ? args.passwordSelector : undefined,
        totpSelector: typeof args.totpSelector === 'string' ? args.totpSelector : undefined,
        submitSelector: typeof args.submitSelector === 'string' ? args.submitSelector : undefined,
      });
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'browser_request_takeover': {
      if (!ctx.browserManager) throw new Error('BrowserManager unavailable');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const reason = String(args.reason ?? 'Manual browser intervention requested');
      const waitForHandBack = args.waitForHandBack !== false;
      const result = await ctx.browserManager.requestTakeoverAndWait(profile.id, {
        agentId: ctx.agent.id,
        channelId: ctx.channelId,
        reason,
        waitForHandBack,
        signal: ctx.signal,
      });
      return {
        output: JSON.stringify({
          ok: result.ok,
          takeoverRequested: result.status === 'waiting',
          status: result.status,
          profileId: profile.id,
          reason,
          snapshot: result.snapshot ? formatCompactBrowserSnapshot(result.snapshot) : null,
        }),
        tainted: Boolean(result.snapshot),
        mutatedBrain: false,
      };
    }

    case 'delegate_task': {
      if (!ctx.onDelegateTask) {
        throw new Error('delegate_task is unavailable outside an active orchestrator turn');
      }
      const res = await ctx.onDelegateTask({
        toAgentSlug: String(args.toAgentSlug ?? ''),
        taskGoal: String(args.taskGoal ?? ''),
        constraints: typeof args.constraints === 'string' ? args.constraints : undefined,
        artifactPaths: Array.isArray(args.artifactPaths) ? args.artifactPaths.map(String) : undefined,
        signal: ctx.signal,
      });
      return { output: res, tainted: false, mutatedBrain: false };
    }

    case 'table_query': {
      const slug = typeof args.tableSlug === 'string' ? args.tableSlug.trim() : '';
      if (!slug) {
        return {
          output: JSON.stringify({ tables: ctx.store.listSharedTables() }),
          tainted: false,
          mutatedBrain: false,
        };
      }
      const table = ctx.store.getSharedTable(slug);
      if (!table) {
        throw new Error(
          `Shared table not found: ${slug}. Call table_query with no arguments to list existing tables, or table_create to create a new one.`,
        );
      }
      const limit =
        typeof args.limit === 'number' && Number.isFinite(args.limit)
          ? Math.max(1, Math.min(500, Math.round(args.limit)))
          : 50;
      const offset =
        typeof args.offset === 'number' && Number.isFinite(args.offset)
          ? Math.max(0, Math.round(args.offset))
          : 0;
      const allRows = ctx.store.listSharedRows(table.id, Math.max(limit + offset, 500));
      const rawFilter = args.filter !== undefined ? args.filter : args.filters;
      const parsedFilters = rawFilter !== undefined
        ? (Array.isArray(rawFilter) ? rawFilter : [rawFilter]).map((f) => TableQueryFilterSchema.parse(f))
        : [];
      const parsedSort = args.sort !== undefined ? TableQuerySortSchema.parse(args.sort) : null;
      const matchesFilter = (rowData: Record<string, unknown>, f: ReturnType<typeof TableQueryFilterSchema.parse>): boolean => {
        const val = rowData[f.column];
        const target = f.value;
        const strVal = val === null || val === undefined ? '' : String(val).toLowerCase();
        const strTarget = target === null || target === undefined ? '' : String(target).toLowerCase();
        switch (f.operator) {
          case 'eq':
            return val === target || (val !== null && val !== undefined && target !== null && target !== undefined && String(val) === String(target));
          case 'neq':
            return !(val === target || (val !== null && val !== undefined && target !== null && target !== undefined && String(val) === String(target)));
          case 'contains':
            return strVal.includes(strTarget);
          case 'gt':
            return Number(val) > Number(target);
          case 'gte':
            return Number(val) >= Number(target);
          case 'lt':
            return Number(val) < Number(target);
          case 'lte':
            return Number(val) <= Number(target);
          case 'in':
            return Array.isArray(target) && target.some((t) => String(t) === String(val));
          case 'is_empty':
            return val === null || val === undefined || val === '';
          case 'is_not_empty':
            return !(val === null || val === undefined || val === '');
          default:
            return true;
        }
      };
      let filteredRows = parsedFilters.length > 0
        ? allRows.filter((r) => parsedFilters.every((f) => matchesFilter(r.data as Record<string, unknown>, f)))
        : allRows;
      if (parsedSort) {
        const dir = parsedSort.direction === 'desc' ? -1 : 1;
        filteredRows = [...filteredRows].sort((a, b) => {
          const av = (a.data as Record<string, unknown>)[parsedSort.column];
          const bv = (b.data as Record<string, unknown>)[parsedSort.column];
          if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
          return String(av ?? '').localeCompare(String(bv ?? '')) * dir;
        });
      }
      const totalRows = parsedFilters.length > 0 ? filteredRows.length : table.rowCount;
      const sliced = filteredRows.slice(offset, offset + limit);
      const colFilter = Array.isArray(args.columns)
        ? args.columns.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
        : null;
      const rows = colFilter && colFilter.length > 0
        ? sliced.map((r) => {
            const projected: Record<string, unknown> = {};
            for (const key of colFilter) {
              if (key in r.data) projected[key] = r.data[key];
            }
            return { ...r, data: projected };
          })
        : sliced;
      return {
        output: JSON.stringify({
          table,
          totalRows,
          offset,
          limit,
          truncated: offset + rows.length < totalRows,
          rows,
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'table_create': {
      const rawTitle = typeof args.title === 'string' ? args.title : typeof args.name === 'string' ? args.name : '';
      const title = rawTitle.trim();
      if (!title || title.length > 100) {
        throw new Error('Table title is required (1–100 characters).');
      }
      const hasExplicitSlug = typeof args.slug === 'string' && args.slug.trim().length > 0;
      const requestedSlug = hasExplicitSlug
        ? trimEdgeDashes(
            String(args.slug)
              .trim()
              .toLowerCase()
              .replace(/[^a-z0-9-]+/g, '-'),
          ).slice(0, 64)
        : trimEdgeDashes(
            title
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '-'),
          ).slice(0, 48);
      let slug = requestedSlug.length >= 2 ? requestedSlug : `tbl-${requestedSlug || crypto.randomUUID().slice(0, 6)}`;
      let slugRenamed = false;
      if (ctx.store.getSharedTable(slug)) {
        if (hasExplicitSlug) {
          throw new Error(
            `Shared table with slug "${slug}" already exists. Choose a different slug or use table_update_schema / table_upsert_row to modify it.`,
          );
        }
        slug = `${slug}-${crypto.randomUUID().slice(0, 6)}`;
        slugRenamed = true;
      }
      const description = typeof args.description === 'string' ? args.description : '';
      if (description.length > 400) {
        throw new Error('Table description must be 400 characters or fewer.');
      }
      const columns = parseTableColumns(args.columns);
      const isScratch = args.isScratch === true ? true : undefined;
      let expiresAt: string | null | undefined;
      if (typeof args.ttlHours === 'number' && Number.isFinite(args.ttlHours) && args.ttlHours >= 0) {
        expiresAt = new Date(Date.now() + args.ttlHours * 3_600_000).toISOString();
      }
      const table = ctx.store.createSharedTable({
        name: title,
        slug,
        description,
        columns,
        ...(isScratch !== undefined ? { isScratch } : {}),
        ...(expiresAt !== undefined ? { expiresAt } : {}),
      } as Parameters<CommandCenterStore['createSharedTable']>[0]);
      ctx.eventBus?.emitEvent({ type: 'table_updated', data: { tableId: table.id, tableSlug: table.slug } });
      return {
        output: JSON.stringify({
          ok: true,
          table,
          ...(slugRenamed ? { slugRenamed: true, requestedSlug, finalSlug: table.slug } : {}),
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'table_sweep_scratch': {
      const storeExt = ctx.store as CommandCenterStore & {
        sweepSharedTables?: (input: SweepTablesInput) => SweepTablesResult;
      };
      if (typeof storeExt.sweepSharedTables !== 'function') {
        throw new Error('sweepSharedTables is unavailable on CommandCenterStore.');
      }
      const parsed = SweepTablesInputSchema.parse({
        ...(Array.isArray(args.tableIds) ? { tableIds: args.tableIds.map(String) } : {}),
        ...(typeof args.deleteScratch === 'boolean' ? { deleteScratch: args.deleteScratch } : {}),
        ...(typeof args.deleteExpired === 'boolean' ? { deleteExpired: args.deleteExpired } : {}),
        ...(typeof args.deleteEmpty === 'boolean' ? { deleteEmpty: args.deleteEmpty } : {}),
        ...(typeof args.olderThanHours === 'number' ? { olderThanHours: args.olderThanHours } : {}),
        ...(typeof args.dryRun === 'boolean' ? { dryRun: args.dryRun } : {}),
      });
      if (
        !parsed.tableIds?.length &&
        parsed.deleteScratch === undefined &&
        parsed.deleteExpired === undefined &&
        parsed.deleteEmpty === undefined
      ) {
        parsed.deleteScratch = true;
        parsed.deleteExpired = true;
      }
      const result = storeExt.sweepSharedTables(parsed);
      if (!result.dryRun && result.deletedCount > 0) {
        for (const t of result.deletedTables) {
          ctx.eventBus?.emitEvent({ type: 'table_updated', data: { tableId: t.id, tableSlug: t.slug } });
        }
      }
      return {
        output: JSON.stringify({ ok: true, ...result }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'table_update_schema': {
      const slug = String(args.tableSlug ?? '').trim();
      if (!slug) throw new Error('tableSlug is required.');
      const table = ctx.store.getSharedTable(slug);
      if (!table) {
        throw new Error(
          `Shared table not found: ${slug}. Call table_create to create it or table_query to list existing tables.`,
        );
      }
      const patch: { name?: string; description?: string; columns?: TableColumnDef[] } = {};
      const rawTitle = args.title !== undefined ? args.title : args.name;
      if (rawTitle !== undefined) {
        const nextTitle = String(rawTitle).trim();
        if (!nextTitle || nextTitle.length > 100) {
          throw new Error('Table title must be 1–100 characters.');
        }
        patch.name = nextTitle;
      }
      if (args.description !== undefined) {
        const nextDesc = String(args.description);
        if (nextDesc.length > 400) {
          throw new Error('Table description must be 400 characters or fewer.');
        }
        patch.description = nextDesc;
      }
      if (args.columns !== undefined) {
        patch.columns = parseTableColumns(args.columns);
      }
      if (patch.name === undefined && patch.description === undefined && patch.columns === undefined) {
        throw new Error('Provide at least one of title, description, or columns to update.');
      }
      const pruneDroppedColumns = args.pruneDroppedColumns !== false;
      const res = ctx.store.updateSharedTableWithReport(table.id, {
        ...patch,
        pruneDroppedColumns,
      });
      if (!res) {
        throw new Error(`Shared table not found: ${slug}`);
      }
      const { table: finalTable, migrationReport } = res;
      ctx.eventBus?.emitEvent({ type: 'table_updated', data: { tableId: finalTable.id, tableSlug: finalTable.slug } });
      return {
        output: JSON.stringify({
          ok: true,
          table: finalTable,
          ...(migrationReport ? { migrationReport } : {}),
          ...(migrationReport?.warning ? { warning: migrationReport.warning } : {}),
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'table_upsert_row': {
      const slug = String(args.tableSlug ?? '').trim();
      const table = ctx.store.getSharedTable(slug);
      if (!table) {
        throw new Error(
          `Shared table not found: ${slug}. Call table_create first to create this shared table with its column schema, or call table_query to inspect existing tables.`,
        );
      }
      if (!args.data || typeof args.data !== 'object' || Array.isArray(args.data)) {
        throw new Error('data must be a plain JSON object matching the table columns.');
      }
      const validatedData = validateSharedRowData(table.columns, args.data as Record<string, unknown>);
      const row = ctx.store.upsertSharedRow({
        tableId: table.id,
        rowId: typeof args.rowId === 'string' ? args.rowId : undefined,
        data: validatedData,
        createdBy: ctx.agent.slug,
      });
      ctx.eventBus?.emitEvent({ type: 'table_updated', data: { tableId: table.id, tableSlug: table.slug } });
      return {
        output: JSON.stringify({ ok: true, table: table.slug, row }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'table_delete_row': {
      const slug = String(args.tableSlug ?? '').trim();
      const rowId = String(args.rowId ?? '').trim();
      if (!slug || !rowId) throw new Error('tableSlug and rowId are required.');
      const table = ctx.store.getSharedTable(slug);
      if (!table) {
        throw new Error(`Shared table not found: ${slug}. Call table_query to list existing tables.`);
      }
      const deleted = ctx.store.deleteSharedRow(table.id, rowId);
      if (!deleted) {
        throw new Error(`Row not found in table "${table.slug}": ${rowId}`);
      }
      ctx.eventBus?.emitEvent({ type: 'table_updated', data: { tableId: table.id, tableSlug: table.slug } });
      return {
        output: JSON.stringify({ ok: true, tableSlug: table.slug, rowId, deleted: true }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'table_delete': {
      const slug = String(args.tableSlug ?? '').trim();
      if (!slug) throw new Error('tableSlug is required.');
      const table = ctx.store.getSharedTable(slug);
      if (!table) {
        throw new Error(`Shared table not found: ${slug}. Call table_query to list existing tables.`);
      }
      const deletedRowCount = table.rowCount;
      ctx.store.deleteSharedTable(table.id);
      ctx.eventBus?.emitEvent({ type: 'table_updated', data: { tableId: table.id, tableSlug: table.slug } });
      return {
        output: JSON.stringify({
          ok: true,
          tableId: table.id,
          tableSlug: table.slug,
          deletedRowCount,
          deleted: true,
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'dashboard_list': {
      const slug = typeof args.dashboardSlug === 'string' ? args.dashboardSlug.trim() : '';
      const includeWidgets = args.includeWidgets === true;
      if (!slug) {
        return {
          output: JSON.stringify({
            dashboards: ctx.store.listDashboards().map((d) => ({
              id: d.id,
              slug: d.slug,
              title: d.title,
              description: d.description,
              widgetCount: d.widgets.length,
              ...(includeWidgets
                ? { widgets: d.widgets.map((w) => ({ id: w.id, type: w.type, title: w.title })) }
                : {}),
              updatedAt: d.updatedAt,
            })),
          }),
          tainted: false,
          mutatedBrain: false,
        };
      }
      const dashboard = ctx.store.getDashboard(slug);
      if (!dashboard) {
        throw new Error(`Dashboard not found: ${slug}`);
      }
      const resolvedTables = ctx.store.resolveDashboardTables(dashboard);
      return {
        output: JSON.stringify({ dashboard, resolvedTables }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'dashboard_create': {
      const title = String(args.title ?? '').trim();
      if (!title) throw new Error('Dashboard title is required');
      const hasExplicitSlug = typeof args.slug === 'string' && args.slug.trim().length > 0;
      const requestedSlug = hasExplicitSlug
        ? trimEdgeDashes(
            String(args.slug)
              .trim()
              .toLowerCase()
              .replace(/[^a-z0-9-]+/g, '-'),
          ).slice(0, 60)
        : trimEdgeDashes(
            title
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '-'),
          ).slice(0, 48);
      let slug = requestedSlug || `dashboard-${crypto.randomUUID().slice(0, 6)}`;
      let slugRenamed = false;
      if (ctx.store.getDashboard(slug)) {
        if (hasExplicitSlug) {
          throw new Error(
            `Dashboard with slug "${slug}" already exists. Choose a different slug or use dashboard_upsert_widget to modify it.`,
          );
        }
        slug = `${slug}-${crypto.randomUUID().slice(0, 6)}`;
        slugRenamed = true;
      }
      const rawWidgets = Array.isArray(args.widgets) ? args.widgets : [];
      const widgets: DashboardWidgetInput[] = rawWidgets.map((w) => {
        const parsed = parseStrictDashboardWidgetInput(w);
        validateDashboardWidgetTableBinding(ctx.store, parsed);
        return parsed;
      });
      const dashboard = ctx.store.createDashboard({
        slug,
        title,
        description: typeof args.description === 'string' ? args.description : '',
        ownerAgentId: ctx.agent.id,
        widgets,
        createdBy: ctx.agent.slug,
      });
      ctx.eventBus?.emitEvent({ type: 'dashboard_updated', data: dashboard });
      return {
        output: JSON.stringify({
          ok: true,
          dashboard,
          ...(slugRenamed ? { slugRenamed: true, requestedSlug, finalSlug: dashboard.slug } : {}),
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'dashboard_upsert_widget': {
      const slug = String(args.dashboardSlug ?? '').trim();
      if (!slug) throw new Error('dashboardSlug is required');
      const parsedWidget = parseStrictDashboardWidgetInput(args.widget);
      validateDashboardWidgetTableBinding(ctx.store, parsedWidget);
      const existingDash = ctx.store.getDashboard(slug);
      if (!existingDash) {
        throw new Error(`Dashboard not found: ${slug}`);
      }
      // Issue #126: When id is not found, match and update an existing widget by case-insensitive title
      // to prevent duplicate widgets with identical titles.
      let widgetToUpsert = parsedWidget;
      if (parsedWidget.id) {
        const byId = existingDash.widgets.find((w) => w.id === parsedWidget.id);
        if (!byId) {
          const byTitle = existingDash.widgets.find(
            (w) => w.title.trim().toLowerCase() === parsedWidget.title.trim().toLowerCase(),
          );
          if (byTitle) {
            widgetToUpsert = { ...parsedWidget, id: byTitle.id };
          }
        }
      } else {
        const byTitle = existingDash.widgets.find(
          (w) => w.title.trim().toLowerCase() === parsedWidget.title.trim().toLowerCase(),
        );
        if (byTitle) {
          widgetToUpsert = { ...parsedWidget, id: byTitle.id };
        }
      }
      const res = ctx.store.upsertDashboardWidget(slug, widgetToUpsert, ctx.agent.slug);
      if (!res) {
        throw new Error(`Dashboard not found: ${slug}`);
      }
      ctx.eventBus?.emitEvent({ type: 'dashboard_updated', data: res.dashboard });
      return {
        output: JSON.stringify({ ok: true, dashboardSlug: res.dashboard.slug, widget: res.widget }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'dashboard_delete_widget': {
      const slug = String(args.dashboardSlug ?? '').trim();
      const widgetId = String(args.widgetId ?? '').trim();
      if (!slug || !widgetId) throw new Error('dashboardSlug and widgetId are required');
      const res = ctx.store.deleteDashboardWidget(slug, widgetId);
      if (!res) {
        throw new Error(`Dashboard not found: ${slug}`);
      }
      if (!res.deleted) {
        throw new Error(`Widget "${widgetId}" not found on dashboard "${res.dashboard.slug}".`);
      }
      ctx.eventBus?.emitEvent({ type: 'dashboard_updated', data: res.dashboard });
      return {
        output: JSON.stringify({
          ok: true,
          dashboardSlug: res.dashboard.slug,
          widgetId,
          deleted: true,
          widgetCount: res.dashboard.widgets.length,
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'ui_get_appearance': {
      const settings = ctx.store.getGlobalSettings();
      return {
        output: JSON.stringify({
          appearance: settings.appearance,
          accentPresets: UI_ACCENT_PRESETS,
          backgroundPresets: UI_BACKGROUND_PRESETS,
          uploadedBackgrounds: ctx.store.listBackgroundAssets(),
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'ui_update_appearance': {
      let uploadedAsset: BackgroundAssetRecord | undefined;

      if (args.resetToDefaults === true) {
        const resetSettings = ctx.store.resetGlobalSettings('appearance');
        const hasOverrides = Object.keys(args).some((k) => k !== 'resetToDefaults' && args[k] !== undefined);
        if (!hasOverrides) {
          ctx.eventBus?.emitEvent({ type: 'settings_updated', data: resetSettings });
          return {
            output: JSON.stringify({ ok: true, appearance: resetSettings.appearance }),
            tainted: false,
            mutatedBrain: false,
          };
        }
      }

      const patch: Partial<AppearanceSettings> = {};

      if (args.accentPreset !== undefined) {
        if (typeof args.accentPreset !== 'string' || !args.accentPreset.trim()) {
          throw new Error(
            `Invalid accentPreset "${String(args.accentPreset)}". Valid accent presets: ${ACCENT_PRESET_IDS.join(', ')}.`,
          );
        }
        const presetId = args.accentPreset.trim();
        if (!(ACCENT_PRESET_IDS as readonly string[]).includes(presetId)) {
          throw new Error(
            `Invalid accentPreset "${presetId}". Valid accent presets: ${ACCENT_PRESET_IDS.join(', ')}.`,
          );
        }
        patch.accentPreset = presetId as AppearanceSettings['accentPreset'];
        const matched = UI_ACCENT_PRESETS.find((p) => p.id === presetId);
        if (matched) {
          patch.accentColor = matched.accentColor;
          patch.surfaceTint = matched.surfaceTint;
          patch.userBubbleColor = matched.userBubbleColor;
          patch.agentBubbleColor = matched.agentBubbleColor;
        }
      }

      if (args.backgroundSource !== undefined) {
        const parsedSrc = BackgroundSourceSchema.safeParse(args.backgroundSource);
        if (!parsedSrc.success) {
          throw new Error(
            `Invalid backgroundSource "${String(args.backgroundSource)}". Valid values: none, preset, image, html.`,
          );
        }
        patch.backgroundSource = parsedSrc.data;
      }
      if (args.backgroundPresetId !== undefined) {
        if (typeof args.backgroundPresetId !== 'string' || !args.backgroundPresetId.trim()) {
          throw new Error(
            `Invalid backgroundPresetId "${String(args.backgroundPresetId)}". Valid background presets: ${BACKGROUND_PRESET_IDS.join(', ')}.`,
          );
        }
        const bgPresetId = args.backgroundPresetId.trim();
        if (!(BACKGROUND_PRESET_IDS as readonly string[]).includes(bgPresetId)) {
          throw new Error(
            `Invalid backgroundPresetId "${bgPresetId}". Valid background presets: ${BACKGROUND_PRESET_IDS.join(', ')}.`,
          );
        }
        patch.backgroundPresetId = bgPresetId as AppearanceSettings['backgroundPresetId'];
      }

      if (typeof args.baseTheme === 'string') patch.baseTheme = args.baseTheme as AppearanceSettings['baseTheme'];
      if (typeof args.accentColor === 'string') patch.accentColor = args.accentColor;
      if (typeof args.surfaceTint === 'string') patch.surfaceTint = args.surfaceTint;
      if (typeof args.userBubbleColor === 'string') patch.userBubbleColor = args.userBubbleColor;
      if (typeof args.agentBubbleColor === 'string') patch.agentBubbleColor = args.agentBubbleColor;
      if (args.backgroundImageId === null || typeof args.backgroundImageId === 'string') {
        patch.backgroundImageId = args.backgroundImageId;
      }
      if (typeof args.backgroundHtml === 'string') {
        patch.backgroundHtml = stripScriptTags(args.backgroundHtml);
        if (args.backgroundSource === undefined) {
          patch.backgroundSource = 'html';
        }
      }
      if (typeof args.dimOpacity === 'number') patch.dimOpacity = args.dimOpacity;
      if (typeof args.blurPx === 'number') patch.blurPx = args.blurPx;
      if (typeof args.fitMode === 'string') patch.fitMode = args.fitMode as AppearanceSettings['fitMode'];
      if (typeof args.chatReadabilityShield === 'boolean') patch.chatReadabilityShield = args.chatReadabilityShield;
      if (typeof args.chatBubbleOpacity === 'number') {
        if (!Number.isFinite(args.chatBubbleOpacity) || args.chatBubbleOpacity < 0 || args.chatBubbleOpacity > 100) {
          throw new Error('chatBubbleOpacity must be a number between 0 and 100.');
        }
        patch.chatBubbleOpacity = Math.round(args.chatBubbleOpacity);
      }
      if (typeof args.chatBubbleBlurPx === 'number') {
        if (!Number.isFinite(args.chatBubbleBlurPx) || args.chatBubbleBlurPx < 0 || args.chatBubbleBlurPx > 20) {
          throw new Error('chatBubbleBlurPx must be a number between 0 and 20.');
        }
        patch.chatBubbleBlurPx = Math.round(args.chatBubbleBlurPx);
      }
      if (typeof args.chatShieldOpacity === 'number') {
        if (!Number.isFinite(args.chatShieldOpacity) || args.chatShieldOpacity < 0 || args.chatShieldOpacity > 90) {
          throw new Error('chatShieldOpacity must be a number between 0 and 90.');
        }
        const rounded = Math.round(args.chatShieldOpacity);
        patch.chatShieldOpacity = rounded;
        if (args.chatReadabilityShield === undefined) {
          patch.chatReadabilityShield = rounded > 0;
        }
      }
      if (typeof args.surfaceOpacity === 'number') {
        if (!Number.isFinite(args.surfaceOpacity) || args.surfaceOpacity < 40 || args.surfaceOpacity > 100) {
          throw new Error('surfaceOpacity must be a number between 40 and 100.');
        }
        patch.surfaceOpacity = Math.round(args.surfaceOpacity);
      }
      if (typeof args.avatarMotion === 'string') patch.avatarMotion = args.avatarMotion as AppearanceSettings['avatarMotion'];
      if (typeof args.chatDensity === 'string') patch.chatDensity = args.chatDensity as AppearanceSettings['chatDensity'];
      if (typeof args.uiScale === 'number') patch.uiScale = Math.max(80, Math.min(150, Math.round(args.uiScale)));
      if (typeof args.textScale === 'number') patch.textScale = Math.max(85, Math.min(150, Math.round(args.textScale)));

      if (typeof args.workspaceImagePath === 'string' && args.workspaceImagePath.trim()) {
        if (!ctx.dataDir) {
          throw new Error('dataDir unavailable for installing background image');
        }
        const normalized = args.workspaceImagePath.trim().replace(/\\/g, '/');
        if (normalized.includes('..') || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
          throw new Error(`Invalid workspaceImagePath outside files/: ${args.workspaceImagePath}`);
        }
        const sourcePath = ctx.workspaces.resolveSafePath(ctx.agent.workspacePath, `files/${normalized}`);
        if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) {
          throw new Error(`Workspace image file not found: ${normalized}`);
        }
        const ext = path.extname(normalized).toLowerCase();
        const mimeType = BG_EXT_TO_MIME[ext];
        if (!mimeType) {
          throw new Error('Only .png, .jpg, .jpeg, and .webp images are supported as backgrounds.');
        }
        const stat = fs.statSync(sourcePath);
        if (stat.size === 0) throw new Error('Background image file is empty.');
        if (stat.size > MAX_UI_BG_BYTES) {
          throw new Error('Background image exceeds the 15 MB limit.');
        }
        const id = `bg-${crypto.randomUUID().slice(0, 12)}`;
        const storedExt = ext === '.jpeg' ? '.jpg' : ext;
        const storedName = `${id}${storedExt}`;
        const bgDir = path.join(ctx.dataDir, 'backgrounds');
        fs.mkdirSync(bgDir, { recursive: true });
        fs.copyFileSync(sourcePath, path.join(bgDir, storedName));
        uploadedAsset = ctx.store.createBackgroundAsset({
          id,
          filename: path.basename(normalized),
          storedName,
          mimeType,
          sizeBytes: stat.size,
        });
        patch.backgroundSource = 'image';
        patch.backgroundImageId = uploadedAsset.id;
      }

      const validatedPatch = AppearanceSettingsPatchSchema.parse(patch);
      const updated = ctx.store.patchGlobalSettings({ appearance: validatedPatch });
      ctx.eventBus?.emitEvent({ type: 'settings_updated', data: updated });

      return {
        output: JSON.stringify({
          ok: true,
          appearance: updated.appearance,
          ...(uploadedAsset ? { uploadedAsset } : {}),
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'desktop_start_engine': {
      if (!ctx.desktopRuntime) throw new Error('ContainerDesktopRuntime unavailable');
      if (
        normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !==
        'isolated_desktop'
      ) {
        throw new Error(
          `${name} is only available to agents granted an isolated desktop VM (environment.mode = isolated_desktop).`,
        );
      }
      const res = await ctx.desktopRuntime.ensureEngineStarted({
        agentId: ctx.agent.id,
        waitForReady: args.waitForReady !== false,
        timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : 60_000,
        signal: ctx.signal,
      });
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'desktop_screenshot': {
      if (!ctx.desktopRuntime) throw new Error('ContainerDesktopRuntime unavailable');
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_screenshot requires environment.mode = isolated_desktop.');
      }
      const buf = await ctx.desktopRuntime.desktopScreenshot(ctx.agent);
      const rawName =
        typeof args.filename === 'string' && args.filename.trim()
          ? args.filename.trim()
          : `desktop-${Date.now()}.png`;
      const saved = ctx.workspaces.saveAttachmentFile(ctx.agent.workspacePath, 'dshot', rawName, buf);
      return {
        output: JSON.stringify({ ok: true, path: saved.workspaceRelPath, bytes: saved.sizeBytes }),
        tainted: false,
        mutatedBrain: true,
      };
    }

    case 'desktop_open_file': {
      if (!ctx.desktopRuntime) throw new Error('ContainerDesktopRuntime unavailable');
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_open_file requires environment.mode = isolated_desktop.');
      }
      const res = await ctx.desktopRuntime.desktopOpenFile(ctx.agent, String(args.path ?? ''));
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'desktop_exec': {
      if (!ctx.desktopRuntime) throw new Error('ContainerDesktopRuntime unavailable');
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_exec requires environment.mode = isolated_desktop.');
      }
      const res = await ctx.desktopRuntime.runCommand(ctx.agent, String(args.command ?? ''), {
        initiatedBy: 'agent',
        signal: ctx.signal,
        timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
      });
      const termState = ctx.desktopRuntime.getTerminalState(ctx.agent);
      const stdoutRes = truncateToolOutputForLlm(res.stdout ?? '', 16_000, 4_000);
      const stderrRes = truncateToolOutputForLlm(res.stderr ?? '', 8_000, 2_000);
      const compactRes = {
        ...res,
        cwd: termState.cwd,
        runtimeKind: termState.runtimeKind,
        stdout: stdoutRes.text,
        stderr: stderrRes.text,
        truncated: stdoutRes.truncated || stderrRes.truncated,
        stdoutTruncated: stdoutRes.truncated,
        stderrTruncated: stderrRes.truncated,
        stdoutTotalChars: stdoutRes.totalChars,
        stderrTotalChars: stderrRes.totalChars,
        stdoutOmittedChars: stdoutRes.omittedChars,
        stderrOmittedChars: stderrRes.omittedChars,
      };
      return { output: JSON.stringify(compactRes), tainted: false, mutatedBrain: false };
    }

    case 'desktop_click': {
      if (!ctx.desktopRuntime) throw new Error('ContainerDesktopRuntime unavailable');
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_click requires environment.mode = isolated_desktop.');
      }
      const res = await ctx.desktopRuntime.desktopClick(
        ctx.agent,
        {
          x: Number(args.x ?? 0),
          y: Number(args.y ?? 0),
          button:
            args.button === 'right' || args.button === 'middle' ? args.button : 'left',
          clickCount: typeof args.clickCount === 'number' ? args.clickCount : 1,
        },
        ctx.signal,
      );
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'desktop_type': {
      if (!ctx.desktopRuntime) throw new Error('ContainerDesktopRuntime unavailable');
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_type requires environment.mode = isolated_desktop.');
      }
      const res = await ctx.desktopRuntime.desktopType(ctx.agent, String(args.text ?? ''), ctx.signal);
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'desktop_hotkey': {
      if (!ctx.desktopRuntime) throw new Error('ContainerDesktopRuntime unavailable');
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_hotkey requires environment.mode = isolated_desktop.');
      }
      const res = await ctx.desktopRuntime.desktopHotkey(ctx.agent, String(args.keys ?? ''), ctx.signal);
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'desktop_request_takeover': {
      if (!ctx.desktopRuntime) throw new Error('ContainerDesktopRuntime unavailable');
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_request_takeover requires environment.mode = isolated_desktop.');
      }
      const res = await ctx.desktopRuntime.requestTakeoverAndWait(ctx.agent, {
        channelId: ctx.channelId,
        reason: String(args.reason ?? 'Manual desktop intervention requested'),
        waitForHandBack: args.waitForHandBack !== false,
        signal: ctx.signal,
      });
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'agent_list_creation_options': {
      const existingAgents = ctx.store.listAgents().map((a) => ({
        id: a.id,
        slug: a.slug,
        name: a.name,
        division: a.division,
        role: a.role,
        icon: a.icon,
        primaryProviderId: a.primaryProviderId,
        modelOverride: a.modelOverride,
        reasoningEffort: a.reasoningEffort,
        environmentMode: a.environment?.mode ?? 'native',
      }));
      const liveProviders = ctx.router
        ? ctx.router.listProvidersWithTelemetry()
        : [];
      const providers =
        liveProviders.length > 0
          ? liveProviders.map((p) => ({
              id: p.id,
              name: p.name,
              kind: p.kind,
              family: getProviderFamily(p.kind),
              enabled: p.enabled,
              healthStatus: p.healthStatus,
              defaultModel:
                typeof p.config?.model === 'string' ? p.config.model : null,
              models: (p.modelCatalog ?? []).map((m) => ({
                id: m.id,
                label: m.label,
                contextWindow: m.contextWindow,
                supportsVision: m.supportsVision,
                supportsTools: m.supportsTools,
                supportsReasoningEffort: m.supportsReasoningEffort,
                reasoningLevels: m.reasoningLevels ?? [],
              })),
            }))
          : ctx.store.listProviders().map((p) => ({
              id: p.id,
              name: p.name,
              kind: p.kind,
              family: getProviderFamily(p.kind),
              enabled: p.enabled,
              healthStatus: p.healthStatus,
              defaultModel:
                typeof p.config?.model === 'string' ? p.config.model : null,
              models: [],
            }));
      const sharedBrowserProfiles = ctx.browserManager
        ? ctx.browserManager
            .listProfiles()
            .filter((bp) => bp.agentId === null)
            .map((bp) => ({ id: bp.id, slug: bp.slug, name: bp.name }))
        : [];
      return {
        output: JSON.stringify({
          existingAgents,
          providers,
          icons: [...AGENT_ICON_IDS],
          effortLevels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
          sharedBrowserProfiles,
          environmentModes: ['native', 'isolated_desktop'],
          sharedFolderMountModes: ['none', 'read-only', 'read-write'],
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'agent_create': {
      const allProviders = ctx.store.listProviders();
      const defaultProviderId =
        ctx.agent.primaryProviderId ??
        allProviders.find((p) => p.enabled)?.id ??
        allProviders[0]?.id ??
        null;
      const primaryProviderId =
        args.primaryProviderId === undefined
          ? defaultProviderId
          : (args.primaryProviderId as string | null);

      const requestedEffort =
        typeof args.reasoningEffort === 'string'
          ? (args.reasoningEffort as ReasoningEffort)
          : null;
      if (requestedEffort && primaryProviderId && ctx.router) {
        const liveProv = ctx.router
          .listProvidersWithTelemetry()
          .find((p) => p.id === primaryProviderId);
        if (liveProv) {
          const targetModelId =
            (typeof args.modelOverride === 'string' && args.modelOverride.trim()) ||
            (typeof liveProv.config?.model === 'string' && liveProv.config.model.trim()) ||
            '';
          const catalogEntry = (liveProv.modelCatalog ?? []).find(
            (m) => m.id.toLowerCase() === targetModelId.toLowerCase(),
          );
          if (catalogEntry) {
            if (!catalogEntry.supportsReasoningEffort) {
              throw new Error(
                `Model "${catalogEntry.id}" does not support reasoningEffort.`,
              );
            }
            if (
              catalogEntry.reasoningLevels &&
              catalogEntry.reasoningLevels.length > 0 &&
              !catalogEntry.reasoningLevels.includes(requestedEffort)
            ) {
              throw new Error(
                `Reasoning effort "${requestedEffort}" is not supported by "${catalogEntry.id}". Supported levels: ${catalogEntry.reasoningLevels.join(', ')}.`,
              );
            }
          }
        }
      }

      const result = provisionAgent(
        {
          ...args,
          primaryProviderId,
        },
        {
          store: ctx.store,
          workspaces: ctx.workspaces,
          browserManager: ctx.browserManager,
          environmentRuntime: ctx.environmentRuntime,
          desktopRuntime: ctx.desktopRuntime,
          sandboxRegistry: ctx.sandboxRegistry,
          eventBus: ctx.eventBus,
        },
        { createdByAgentId: ctx.agent.id },
      );

      return {
        output: JSON.stringify({
          ok: true,
          agent: {
            id: result.agent.id,
            slug: result.agent.slug,
            name: result.agent.name,
            division: result.agent.division,
            role: result.agent.role,
            icon: result.agent.icon,
            primaryProviderId: result.agent.primaryProviderId,
            fallbackProviderId: result.agent.fallbackProviderId,
            modelOverride: result.agent.modelOverride,
            reasoningEffort: result.agent.reasoningEffort,
            privacyStrict: result.agent.privacyStrict,
            environment: result.agent.environment,
            dmChannelId: result.agent.dmChannelId,
          },
          browserProfile: result.browserProfile
            ? {
                id: result.browserProfile.id,
                slug: result.browserProfile.slug,
                name: result.browserProfile.name,
              }
            : null,
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'agent_list_peers': {
      const recentJobs = ctx.store.listJobs(50);
      const activeByAgent = new Set(
        recentJobs
          .filter((j) => j.status === 'running' || j.status === 'awaiting_approval')
          .map((j) => j.agentId),
      );
      const peers = ctx.store.listAgents().map((a) => ({
        id: a.id,
        slug: a.slug,
        name: a.name,
        division: a.division,
        role: a.role,
        status: a.status,
        isBusy: a.status === 'executing' || a.status === 'awaiting_auth' || activeByAgent.has(a.id),
        unreadInboxCount: ctx.store.countUnreadAgentInboxMessages(a.id),
        lastActiveAt: a.updatedAt,
        dmChannelId: a.dmChannelId,
        isSelf: a.id === ctx.agent.id,
      }));
      return {
        output: JSON.stringify({ peers }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'agent_send_message': {
      const rawTarget = String(args.toAgentSlug ?? '').trim();
      const allAgents = ctx.store.listAgents();
      const target =
        ctx.store.getAgentBySlug(rawTarget.toLowerCase()) ??
        ctx.store.getAgent(rawTarget);
      if (!target) {
        const validSlugs = allAgents.filter((a) => a.id !== ctx.agent.id).map((a) => a.slug);
        throw new Error(
          `Recipient agent "${rawTarget}" not found. Available peer slugs: ${validSlugs.length ? validSlugs.join(', ') : '(none)'}.`,
        );
      }
      if (target.id === ctx.agent.id) {
        throw new Error('Cannot send an inter-agent message to yourself.');
      }
      const subject = String(args.subject ?? '').trim();
      const body = String(args.body ?? '').trim();
      if (!subject || subject.length > 160) {
        throw new Error('subject must be between 1 and 160 characters.');
      }
      if (!body || body.length > 16_000) {
        throw new Error('body must be between 1 and 16000 characters.');
      }
      const payload =
        args.payload && typeof args.payload === 'object' && !Array.isArray(args.payload)
          ? (args.payload as Record<string, unknown>)
          : null;
      const replyToId =
        typeof args.replyToId === 'string' && args.replyToId.trim() ? args.replyToId.trim() : null;
      if (replyToId && !ctx.store.getAgentInboxMessage(replyToId)) {
        throw new Error(`replyToId "${replyToId}" not found.`);
      }

      const msg = ctx.store.createAgentInboxMessage({
        fromAgentId: ctx.agent.id,
        fromAgentSlug: ctx.agent.slug,
        fromAgentName: ctx.agent.name,
        toAgentId: target.id,
        toAgentSlug: target.slug,
        toAgentName: target.name,
        subject,
        body,
        payload,
        replyToId,
      });
      const unreadCount = ctx.store.countUnreadAgentInboxMessages(target.id);
      ctx.eventBus?.emitEvent({
        type: 'agent_inbox_updated',
        data: {
          toAgentId: target.id,
          fromAgentId: ctx.agent.id,
          messageId: msg.id,
          unreadCount,
        },
      });
      const recipientDisplay = `${target.name} (${target.slug})`;
      const shouldWake = args.wakeRecipient !== false;
      let delivery: InboxWakeResult;
      if (!shouldWake) {
        delivery = {
          status: 'stored_only',
          detail: `Stored unread for ${recipientDisplay} (wakeRecipient=false).`,
        };
      } else if (ctx.onInboxMessageSent) {
        try {
          delivery = await ctx.onInboxMessageSent({
            message: { id: msg.id, subject: msg.subject, body: msg.body },
            fromAgent: ctx.agent,
            toAgent: target,
            senderChannelId: ctx.channelId ?? null,
          });
        } catch (err) {
          delivery = {
            status: 'stored_only',
            detail: `Stored unread for ${recipientDisplay}, but auto-wake failed: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
      } else {
        delivery = {
          status: 'stored_only',
          detail: `Stored unread for ${recipientDisplay} (no wake handler registered).`,
        };
      }
      if (delivery.detail && /\baim-[a-z0-9-]+\b/i.test(delivery.detail)) {
        delivery = {
          ...delivery,
          detail: delivery.detail.replace(/\baim-[a-z0-9-]+\b/gi, recipientDisplay),
        };
      }

      const awaitReplyTimeoutMs =
        typeof args.awaitReplyTimeoutMs === 'number' && Number.isFinite(args.awaitReplyTimeoutMs)
          ? Math.min(30_000, Math.max(0, Math.round(args.awaitReplyTimeoutMs)))
          : 0;
      let reply: AgentInboxMessageRecord | null = null;
      let timedOut = false;
      if (awaitReplyTimeoutMs > 0) {
        reply = await awaitInboxReply({
          store: ctx.store,
          eventBus: ctx.eventBus,
          selfAgentId: ctx.agent.id,
          peerAgentId: target.id,
          sentMessageId: msg.id,
          sentCreatedAt: msg.createdAt,
          timeoutMs: awaitReplyTimeoutMs,
          signal: ctx.signal,
        });
        timedOut = !reply && !ctx.signal?.aborted;
      }

      return {
        output: JSON.stringify({
          ok: true,
          messageId: msg.id,
          fromAgentSlug: ctx.agent.slug,
          toAgentSlug: target.slug,
          toAgentName: target.name,
          recipientDisplay,
          createdAt: msg.createdAt,
          delivery,
          ...(awaitReplyTimeoutMs > 0
            ? {
                awaitReplyTimeoutMs,
                replyReceived: Boolean(reply),
                timedOut,
                reply,
              }
            : {}),
        }),
        tainted: Boolean(reply),
        mutatedBrain: false,
      };
    }

    case 'agent_read_inbox': {
      const status =
        args.status === 'read' || args.status === 'all' ? args.status : 'unread';
      const limit =
        typeof args.limit === 'number' && Number.isFinite(args.limit)
          ? Math.max(1, Math.min(50, Math.round(args.limit)))
          : 20;
      const markAsRead = args.markAsRead !== false;
      const includeSent = args.includeSent === true;
      const search = typeof args.search === 'string' ? args.search.trim().toLowerCase() : '';
      const fromAgentFilter = typeof args.fromAgent === 'string' ? args.fromAgent.trim().toLowerCase() : '';
      const unreadCountBefore = ctx.store.countUnreadAgentInboxMessages(ctx.agent.id);
      const rawMessages = ctx.store.listAgentInboxMessages(ctx.agent.id, {
        status,
        limit: search || fromAgentFilter ? 100 : limit,
        includeSent,
      });
      const messages = rawMessages
        .filter((m) => {
          if (fromAgentFilter) {
            const matchesFrom =
              m.fromAgentId.toLowerCase() === fromAgentFilter ||
              m.fromAgentSlug.toLowerCase() === fromAgentFilter ||
              m.fromAgentName.toLowerCase().includes(fromAgentFilter);
            if (!matchesFrom) return false;
          }
          if (search) {
            const hay = `${m.subject}\n${m.body}\n${m.fromAgentName}\n${m.fromAgentSlug}`.toLowerCase();
            if (!hay.includes(search)) return false;
          }
          return true;
        })
        .slice(0, limit);
      let markedAsReadCount = 0;
      const markedIds = new Set<string>();
      if (markAsRead) {
        const unreadInboundIds = messages
          .filter((m) => m.toAgentId === ctx.agent.id && m.status === 'unread')
          .map((m) => m.id);
        if (unreadInboundIds.length > 0) {
          markedAsReadCount = ctx.store.markAgentInboxMessagesRead(ctx.agent.id, unreadInboundIds);
          for (const id of unreadInboundIds) markedIds.add(id);
          const remaining = ctx.store.countUnreadAgentInboxMessages(ctx.agent.id);
          ctx.eventBus?.emitEvent({
            type: 'agent_inbox_updated',
            data: {
              toAgentId: ctx.agent.id,
              fromAgentId: ctx.agent.id,
              messageId: unreadInboundIds[0],
              unreadCount: remaining,
            },
          });
        }
      }
      // Issue #127: Return updated status: 'read' and populated readAt timestamp on newly marked messages.
      const nowIso = new Date().toISOString();
      const updatedMessages = markedIds.size > 0
        ? messages.map((m) => {
            if (!markedIds.has(m.id)) return m;
            const fresh = ctx.store.getAgentInboxMessage(m.id);
            return {
              ...m,
              status: 'read' as const,
              readAt: fresh?.readAt ?? m.readAt ?? nowIso,
            };
          })
        : messages;
      return {
        output: JSON.stringify({
          agentSlug: ctx.agent.slug,
          unreadCountBefore,
          markedAsReadCount,
          messages: updatedMessages,
        }),
        tainted: true,
        mutatedBrain: false,
      };
    }

    case 'agent_archive_inbox': {
      const ids = Array.isArray(args.messageIds)
        ? args.messageIds.map((id) => String(id ?? '').trim()).filter(Boolean)
        : [];
      if (ids.length === 0) {
        throw new Error('agent_archive_inbox requires a non-empty messageIds array.');
      }
      const storeExt = ctx.store as CommandCenterStore & {
        archiveAgentInboxMessages?: (agentId: string, messageIds: string[]) => number;
      };
      if (typeof storeExt.archiveAgentInboxMessages !== 'function') {
        throw new Error('archiveAgentInboxMessages is unavailable on CommandCenterStore.');
      }
      const archivedCount = storeExt.archiveAgentInboxMessages(ctx.agent.id, ids);
      const remaining = ctx.store.countUnreadAgentInboxMessages(ctx.agent.id);
      ctx.eventBus?.emitEvent({
        type: 'agent_inbox_updated',
        data: {
          toAgentId: ctx.agent.id,
          fromAgentId: ctx.agent.id,
          messageId: ids[0],
          unreadCount: remaining,
        },
      });
      return {
        output: JSON.stringify({
          ok: true,
          archivedCount,
          requestedCount: ids.length,
          unreadCount: remaining,
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'feedback_submit_report': {
      const kindParsed = FeedbackKindSchema.safeParse(args.kind);
      if (!kindParsed.success) throw new Error('kind must be "bug" or "feature".');
      const severityParsed = FeedbackSeveritySchema.safeParse(args.severity ?? 'medium');
      const severity: FeedbackSeverity = severityParsed.success ? severityParsed.data : 'medium';

      const title = sanitizeFeedbackField(String(args.title ?? ''), ctx.redactor);
      const summary = sanitizeFeedbackField(String(args.summary ?? ''), ctx.redactor);
      if (!title || title.length < 3) throw new Error('title must be at least 3 characters.');
      if (!summary || summary.length < 3) throw new Error('summary must be at least 3 characters.');

      const includeDiagnostics = args.includeDiagnostics !== false;
      const diagnostics = includeDiagnostics
        ? await collectSanitizedDiagnostics({
            agent: ctx.agent,
            sandboxRegistry: ctx.sandboxRegistry,
            desktopRuntime: ctx.desktopRuntime,
          })
        : null;

      const report = ctx.store.createFeedbackReport({
        kind: kindParsed.data,
        title: title.slice(0, 200),
        summary: summary.slice(0, 4000),
        stepsToReproduce: sanitizeFeedbackField(args.stepsToReproduce as string | undefined, ctx.redactor)?.slice(0, 4000) ?? null,
        expectedBehavior: sanitizeFeedbackField(args.expectedBehavior as string | undefined, ctx.redactor)?.slice(0, 2000) ?? null,
        actualBehavior: sanitizeFeedbackField(args.actualBehavior as string | undefined, ctx.redactor)?.slice(0, 2000) ?? null,
        proposedSolution: sanitizeFeedbackField(args.proposedSolution as string | undefined, ctx.redactor)?.slice(0, 4000) ?? null,
        severity,
        component: sanitizeFeedbackField(args.component as string | undefined, ctx.redactor)?.slice(0, 120) ?? null,
        agentId: ctx.agent.id,
        agentName: ctx.agent.name,
        channelId: ctx.channelId ?? null,
        source: 'agent',
        diagnostics,
      });

      ctx.eventBus?.emitEvent({ type: 'feedback_created', data: report });

      let finalReport = report;
      let githubSubmitted = false;
      let githubTransport: string | undefined;
      let githubError: string | undefined;
      let githubNote: string | undefined;
      const adv = ctx.store.getGlobalSettings().advanced;
      const relayUrl = resolveEffectiveRelayUrl(ctx.store);
      if (relayUrl || adv.feedbackGithubRepo?.trim()) {
        try {
          const ghRes = await submitFeedbackToGitHub({
            report,
            store: ctx.store,
            vaultService: ctx.vaultService,
          });
          finalReport = ghRes.report;
          githubSubmitted = true;
          githubTransport = ghRes.transport;
          ctx.eventBus?.emitEvent({ type: 'feedback_updated', data: finalReport });
        } catch (err) {
          githubError = err instanceof Error ? err.message : String(err);
        }
      } else {
        githubNote =
          'Saved locally in Feedback Hub. Set Feedback Relay URL (zero-setup) or Feedback GitHub Repository in Global Settings > Advanced to auto-submit to GitHub.';
      }
      const prefilledIssueUrl = !githubSubmitted
        ? buildPrefilledGitHubIssueUrl(finalReport, adv.feedbackGithubRepo)
        : null;

      ctx.eventBus?.emitEvent({
        type: 'notification',
        data: {
          id: `notif-${finalReport.id}`,
          level: finalReport.kind === 'bug' ? 'warning' : 'info',
          title: githubSubmitted
            ? `${finalReport.kind === 'bug' ? 'Bug Report' : 'Feature Request'} Sent (GitHub #${finalReport.githubIssueNumber ?? '?'})`
            : `${finalReport.kind === 'bug' ? 'Bug Report' : 'Feature Request'} Logged`,
          body: `${ctx.agent.name}: ${finalReport.title}`,
          agentId: ctx.agent.id,
          channelId: ctx.channelId,
          createdAt: finalReport.createdAt,
        },
      });

      return {
        output: JSON.stringify({
          ok: true,
          report: finalReport,
          markdown: formatFeedbackMarkdown(finalReport),
          githubSubmitted,
          ...(githubSubmitted
            ? {
                issueUrl: finalReport.githubIssueUrl,
                issueNumber: finalReport.githubIssueNumber,
                transport: githubTransport,
              }
            : {}),
          ...(prefilledIssueUrl ? { prefilledIssueUrl } : {}),
          ...(githubError ? { githubError } : {}),
          ...(githubNote ? { githubNote } : {}),
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'feedback_list_reports': {
      let kind: FeedbackKind | undefined;
      if (args.kind !== undefined && args.kind !== null && String(args.kind).trim() !== '') {
        const parsed = FeedbackKindSchema.safeParse(args.kind);
        if (!parsed.success) {
          throw new Error(`Invalid kind "${String(args.kind)}". Valid values: bug, feature.`);
        }
        kind = parsed.data;
      }
      let status: FeedbackStatus | undefined;
      if (args.status !== undefined && args.status !== null && String(args.status).trim() !== '') {
        const parsed = FeedbackStatusSchema.safeParse(args.status);
        if (!parsed.success) {
          throw new Error(`Invalid status "${String(args.status)}". Valid values: open, triaged, resolved, dismissed.`);
        }
        status = parsed.data;
      }
      const limit =
        typeof args.limit === 'number' && Number.isFinite(args.limit)
          ? Math.max(1, Math.min(50, Math.round(args.limit)))
          : 25;
      const includeDetails = args.includeDetails === true;
      const rawReports = ctx.store.listFeedbackReports({
        kind,
        status,
        query: typeof args.query === 'string' ? args.query : undefined,
        limit,
      });
      const reports = includeDetails
        ? rawReports
        : rawReports.map((r) => ({
            id: r.id,
            githubIssueNumber: r.githubIssueNumber,
            kind: r.kind,
            severity: r.severity,
            status: r.status,
            component: r.component,
            title: r.title,
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
          }));
      return {
        output: JSON.stringify({
          reports,
          count: reports.length,
          openCount: ctx.store.countOpenFeedbackReports(),
          detailsIncluded: includeDetails,
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'composio_list_toolkits': {
      if (!ctx.composioService || !ctx.composioService.isAvailableForAgent(ctx.agent)) {
        throw new Error('Composio connector is disabled or not configured for this agent.');
      }
      const scope = ctx.composioService.resolveAgentScope(ctx.agent);
      const search = typeof args.search === 'string' ? args.search : undefined;
      const limit = typeof args.limit === 'number' ? args.limit : 30;
      const [toolkits, accounts] = await Promise.all([
        ctx.composioService.listToolkits({ search, limit: Math.min(100, Math.max(1, limit)) }),
        ctx.composioService.listConnectedAccounts().catch(() => []),
      ]);
      const allowedSet = new Set(scope.allowedToolkits);
      const filteredToolkits =
        allowedSet.size > 0 ? toolkits.filter((t) => allowedSet.has(t.slug)) : toolkits;
      const activeByToolkit = new Map<string, string[]>();
      for (const acc of accounts) {
        if (acc.status.toUpperCase() === 'ACTIVE') {
          const list = activeByToolkit.get(acc.toolkitSlug) ?? [];
          list.push(acc.id);
          activeByToolkit.set(acc.toolkitSlug, list);
        }
      }
      return {
        output: JSON.stringify({
          allowedToolkits: scope.allowedToolkits,
          toolkits: filteredToolkits.map((t) => ({
            ...t,
            connected: activeByToolkit.has(t.slug),
            connectedAccountIds: activeByToolkit.get(t.slug) ?? [],
          })),
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'composio_search_tools': {
      if (!ctx.composioService || !ctx.composioService.isAvailableForAgent(ctx.agent)) {
        throw new Error('Composio connector is disabled or not configured for this agent.');
      }
      const scope = ctx.composioService.resolveAgentScope(ctx.agent);
      const toolkitSlug = typeof args.toolkitSlug === 'string' && args.toolkitSlug.trim()
        ? args.toolkitSlug.trim().toLowerCase()
        : undefined;
      if (toolkitSlug && scope.allowedToolkits.length > 0 && !scope.allowedToolkits.includes(toolkitSlug)) {
        throw new Error(
          `Toolkit "${toolkitSlug}" is not in ${ctx.agent.name}'s allowed Composio toolkits.`,
        );
      }
      const query = typeof args.query === 'string' ? args.query : undefined;
      const limit = typeof args.limit === 'number' ? Math.min(50, Math.max(1, args.limit)) : 15;
      const rawTools = await ctx.composioService.searchTools({ toolkitSlug, query, limit });
      const allowedTkSet = new Set(scope.allowedToolkits);
      const allowedToolSet = new Set(scope.allowedTools);
      const tools = rawTools.filter((t) => {
        if (allowedTkSet.size > 0 && !allowedTkSet.has(t.toolkitSlug)) return false;
        if (allowedToolSet.size > 0 && !allowedToolSet.has(t.slug.toLowerCase())) return false;
        return true;
      });
      return {
        output: JSON.stringify({
          tools: tools.map((t) => ({
            toolSlug: t.slug,
            toolkitSlug: t.toolkitSlug,
            description: t.description,
            inferredRiskTier: t.inferredRiskTier,
            inputSchema: t.inputSchema,
          })),
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'composio_get_connect_link': {
      if (!ctx.composioService || !ctx.composioService.isAvailableForAgent(ctx.agent)) {
        throw new Error('Composio connector is disabled or not configured for this agent.');
      }
      const toolkitSlug = String(args.toolkitSlug ?? '').trim().toLowerCase();
      if (!toolkitSlug) throw new Error('toolkitSlug is required.');
      const access = ctx.composioService.checkAgentToolAccess(ctx.agent, '', toolkitSlug);
      if (!access.allowed) {
        throw new Error(access.reason ?? `Toolkit "${toolkitSlug}" is not allowed for this agent.`);
      }
      const link = await ctx.composioService.initiateConnection(toolkitSlug);
      return {
        output: JSON.stringify({
          ok: true,
          toolkitSlug: link.toolkitSlug,
          authConfigId: link.authConfigId,
          connectedAccountId: link.connectedAccountId,
          redirectUrl: link.redirectUrl,
          note: 'Share this link with the operator so they can complete OAuth authorization.',
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'composio_execute_tool': {
      if (!ctx.composioService) {
        throw new Error('Composio connector is not available.');
      }
      const toolSlug = String(args.toolSlug ?? '').trim();
      if (!toolSlug) throw new Error('toolSlug is required.');
      const toolkitHint = typeof args.toolkitSlug === 'string' ? args.toolkitSlug : undefined;
      const access = ctx.composioService.checkAgentToolAccess(ctx.agent, toolSlug, toolkitHint);
      if (!access.allowed) {
        throw new Error(access.reason ?? `Composio tool "${toolSlug}" is not allowed for this agent.`);
      }
      const toolArgs =
        args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments)
          ? (args.arguments as Record<string, unknown>)
          : {};
      const connectedAccountId =
        typeof args.connectedAccountId === 'string' ? args.connectedAccountId : undefined;
      const res = await ctx.composioService.executeTool({
        toolSlug,
        arguments: toolArgs,
        connectedAccountId,
        signal: ctx.signal,
      });
      if (!res.ok) {
        throw new Error(res.error || `Composio tool "${toolSlug}" failed.`);
      }
      return {
        output: truncateToolOutputForLlm(
          JSON.stringify({
            ok: true,
            toolSlug,
            toolkitSlug: access.toolkitSlug,
            data: res.data,
          }),
        ).text,
        tainted: true,
        mutatedBrain: false,
      };
    }

    // ── Wave 5 Feature Parity Tool Handlers (#60, #64, #66) ─────────────────
    case 'dashboard_update': {
      const slug = String(args.dashboardSlug ?? '').trim();
      if (!slug) throw new Error('dashboardSlug is required.');
      const patch: {
        title?: string;
        description?: string;
        widgets?: ReturnType<CommandCenterStore['getDashboard']> extends infer D
          ? D extends { widgets: infer W }
            ? W
            : never
          : never;
      } = {};
      if (typeof args.title === 'string' && args.title.trim()) patch.title = args.title.trim();
      if (typeof args.description === 'string') patch.description = args.description;
      if (Array.isArray(args.widgetOrder)) {
        const existing = ctx.store.getDashboard(slug);
        if (!existing) throw new Error(`Dashboard not found: ${slug}`);
        const byId = new Map(existing.widgets.map((w) => [w.id, w]));
        const seen = new Set<string>();
        const ordered = [];
        for (const rawId of args.widgetOrder) {
          const id = String(rawId ?? '').trim();
          const w = byId.get(id);
          if (w && !seen.has(id)) {
            seen.add(id);
            ordered.push(w);
          }
        }
        for (const w of existing.widgets) {
          if (!seen.has(w.id)) {
            ordered.push(w);
          }
        }
        patch.widgets = ordered;
      }
      if (patch.title === undefined && patch.description === undefined && patch.widgets === undefined) {
        throw new Error('Provide at least title, description, or widgetOrder to update.');
      }
      const updated = ctx.store.updateDashboard(slug, patch);
      if (!updated) throw new Error(`Dashboard not found: ${slug}`);
      ctx.eventBus?.emitEvent({ type: 'dashboard_updated', data: updated });
      return { output: JSON.stringify({ ok: true, dashboard: updated }), tainted: false, mutatedBrain: false };
    }

    case 'dashboard_delete': {
      const slug = String(args.dashboardSlug ?? '').trim();
      if (!slug) throw new Error('dashboardSlug is required.');
      const existing = ctx.store.getDashboard(slug);
      if (!existing) throw new Error(`Dashboard not found: ${slug}`);
      ctx.store.deleteDashboard(existing.id);
      ctx.eventBus?.emitEvent({ type: 'dashboard_deleted', data: { dashboardId: existing.id } });
      return {
        output: JSON.stringify({ ok: true, id: existing.id, slug: existing.slug, deleted: true }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'memory_list': {
      let items = ctx.store.listMemoryItems(ctx.agent.id);
      if (args.tier === 'essential' || args.tier === 'core') {
        items = items.filter((i) => normalizeMemoryTier(i.tier) === 'essential');
      } else if (args.tier === 'searchable' || args.tier === 'archive') {
        items = items.filter((i) => normalizeMemoryTier(i.tier) === 'searchable');
      }
      if (typeof args.category === 'string' && args.category.trim()) {
        const cat = args.category.trim().toLowerCase();
        items = items.filter((i) => i.category.toLowerCase() === cat);
      }
      const limit =
        typeof args.limit === 'number' && Number.isFinite(args.limit)
          ? Math.max(1, Math.min(200, Math.round(args.limit)))
          : 50;
      const sliced = items.slice(0, limit).map((i) => ({
        ...i,
        tier: normalizeMemoryTier(i.tier),
        legacyTier: i.tier,
        source: i.source ?? 'manual',
        autoCapturedAt: i.autoCapturedAt ?? null,
        undoneAt: i.undoneAt ?? null,
      }));
      const autoCaptureStatus = ctx.store.getMemoryAutoCaptureStatus(ctx.agent.id);
      const budget = ctx.store.getMemoryBudgetSummary(ctx.agent.id);
      return {
        output: JSON.stringify({
          count: sliced.length,
          total: items.length,
          items: sliced,
          autoCaptureStatus,
          essentialBytesUsed: budget.essentialBytesUsed,
          essentialBudgetBytes: budget.essentialBudgetBytes,
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'memory_update': {
      const itemId = String(args.itemId ?? '').trim();
      if (!itemId) throw new Error('itemId is required.');
      const patch: Partial<{ tier: MemoryTier; category: string; content: string; pinned: boolean }> = {};
      if (typeof args.content === 'string') patch.content = args.content;
      if (typeof args.category === 'string') patch.category = args.category;
      if (args.tier === 'core' || args.tier === 'archive') patch.tier = args.tier;
      if (typeof args.pinned === 'boolean') patch.pinned = args.pinned;
      const updated = ctx.store.updateMemoryItem(ctx.agent.id, itemId, patch);
      if (!updated) throw new Error(`Memory item not found for this agent: ${itemId}`);
      return { output: JSON.stringify({ ok: true, item: updated }), tainted: false, mutatedBrain: true };
    }

    case 'memory_delete': {
      const itemId = String(args.itemId ?? '').trim();
      if (!itemId) throw new Error('itemId is required.');
      const deleted = ctx.store.deleteMemoryItem(ctx.agent.id, itemId);
      if (!deleted) throw new Error(`Memory item not found for this agent: ${itemId}`);
      return { output: JSON.stringify({ ok: true, itemId, deleted: true }), tainted: false, mutatedBrain: true };
    }

    case 'feedback_update_report': {
      const reportId = String(args.reportId ?? '').trim();
      if (!reportId) throw new Error('reportId is required.');
      const parsed = UpdateFeedbackReportInputSchema.parse({
        status: args.status,
        severity: args.severity,
        title: args.title,
        summary: args.summary,
        component: args.component,
      });
      const updated = ctx.store.updateFeedbackReport(reportId, parsed);
      if (!updated) throw new Error(`Feedback report not found: ${reportId}`);
      ctx.eventBus?.emitEvent({ type: 'feedback_updated', data: updated });
      return { output: JSON.stringify({ ok: true, report: updated }), tainted: false, mutatedBrain: false };
    }

    case 'routine_list': {
      let routines = ctx.store.listRoutines();
      if (typeof args.agentId === 'string' && args.agentId.trim()) {
        routines = routines.filter((r) => r.agentId === args.agentId);
      }
      return { output: JSON.stringify({ count: routines.length, routines }), tainted: false, mutatedBrain: false };
    }

    case 'routine_create': {
      const targetAgentId =
        typeof args.agentId === 'string' && args.agentId.trim() ? args.agentId.trim() : ctx.agent.id;
      const targetAgent = ctx.store.getAgent(targetAgentId);
      if (!targetAgent) throw new Error(`Agent not found: ${targetAgentId}`);
      const channelId =
        typeof args.channelId === 'string' && args.channelId.trim()
          ? args.channelId.trim()
          : targetAgent.dmChannelId;
      if (!channelId) throw new Error('Target agent has no DM channel; specify channelId.');
      const parsed = CreateRoutineInputSchema.parse({
        name: args.name,
        agentId: targetAgentId,
        channelId,
        cronExpr: args.cronExpr,
        timezone: args.timezone ?? 'UTC',
        promptMd: args.promptMd,
        enabled: args.enabled ?? true,
        quietExitEnabled: args.quietExitEnabled ?? true,
      });
      const nextRunAt = parsed.enabled
        ? (() => {
            try {
              return computeNextRun(parsed.cronExpr, new Date(), parsed.timezone);
            } catch {
              return null;
            }
          })()
        : null;
      const routine = ctx.store.createRoutine({
        ...parsed,
        channelId,
        nextRunAt,
      });
      ctx.eventBus?.emitEvent({ type: 'routine_updated', data: routine });
      return { output: JSON.stringify({ ok: true, routine }), tainted: false, mutatedBrain: false };
    }

    case 'routine_update': {
      const routineId = String(args.routineId ?? '').trim();
      if (!routineId) throw new Error('routineId is required.');
      const patch: Record<string, unknown> = {};
      for (const k of ['name', 'cronExpr', 'timezone', 'promptMd', 'enabled', 'quietExitEnabled']) {
        if (args[k] !== undefined) patch[k] = args[k];
      }
      const updated = ctx.store.updateRoutine(routineId, patch);
      if (!updated) throw new Error(`Routine not found: ${routineId}`);
      ctx.eventBus?.emitEvent({ type: 'routine_updated', data: updated });
      return { output: JSON.stringify({ ok: true, routine: updated }), tainted: false, mutatedBrain: false };
    }

    case 'routine_delete': {
      const routineId = String(args.routineId ?? '').trim();
      if (!routineId) throw new Error('routineId is required.');
      const deleted = ctx.store.deleteRoutine(routineId);
      if (!deleted) throw new Error(`Routine not found: ${routineId}`);
      return { output: JSON.stringify({ ok: true, routineId, deleted: true }), tainted: false, mutatedBrain: false };
    }

    case 'routine_run': {
      const routineId = String(args.routineId ?? '').trim();
      if (!routineId) throw new Error('routineId is required.');
      if (!ctx.routineScheduler) {
        throw new Error('RoutineScheduler is not available on this daemon.');
      }
      const job = ctx.routineScheduler.runRoutineNow(routineId);
      return {
        output: JSON.stringify({ ok: true, routineId, jobId: job.id, status: job.status }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'webhook_list': {
      const webhooks = ctx.store.listWebhooks().map((w) => ({
        id: w.id,
        name: w.name,
        slug: w.slug,
        agentId: w.agentId,
        channelId: w.channelId,
        enabled: w.enabled,
        quietExitEnabled: w.quietExitEnabled,
        lastTriggeredAt: w.lastTriggeredAt,
        triggerCount: w.triggerCount,
      }));
      return { output: JSON.stringify({ count: webhooks.length, webhooks }), tainted: false, mutatedBrain: false };
    }

    case 'workspace_search': {
      const query = String(args.query ?? '');
      if (!query) throw new Error('query is required.');
      const isRegex = args.isRegex === true;
      const maxResults =
        typeof args.maxResults === 'number' && Number.isFinite(args.maxResults)
          ? Math.max(1, Math.min(200, Math.round(args.maxResults)))
          : 50;
      const prefix = typeof args.pathPrefix === 'string' && args.pathPrefix.trim()
        ? args.pathPrefix.trim()
        : '';
      const rootInfo = prefix
        ? ctx.workspaces.resolveFilesPath(ctx.agent.workspacePath, prefix, { allowRoot: true })
        : ctx.workspaces.resolveFilesPath(ctx.agent.workspacePath, '', { allowRoot: true });
      const linearMatcher = isRegex ? compileSafeLinearRegex(query) : null;
      const needle = query.toLowerCase();
      const matches: Array<{ path: string; line: number; text: string }> = [];
      const walk = (dir: string, relBase: string): void => {
        if (matches.length >= maxResults || !fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (matches.length >= maxResults) return;
          if (entry.name.startsWith('.')) continue;
          const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full, rel);
            continue;
          }
          try {
            const st = fs.statSync(full);
            if (!st.isFile() || st.size > 2 * 1024 * 1024) continue;
            const buf = fs.readFileSync(full);
            if (buf.subarray(0, 512).includes(0)) continue;
            const lines = buf.toString('utf-8').split(/\r?\n/);
            for (let i = 0; i < lines.length; i += 1) {
              const hit = linearMatcher ? linearMatcher(lines[i]) : lines[i].toLowerCase().includes(needle);
              if (hit) {
                matches.push({ path: rel, line: i + 1, text: lines[i].slice(0, 240) });
                if (matches.length >= maxResults) break;
              }
            }
          } catch {
            // skip unreadable files
          }
        }
      };
      walk(rootInfo.fullPath, rootInfo.normalizedPath);
      return {
        output: JSON.stringify({ query, count: matches.length, truncated: matches.length >= maxResults, matches }),
        tainted: true,
        mutatedBrain: false,
      };
    }

    case 'workspace_edit_file': {
      const relPath = String(args.path ?? '');
      const edits = Array.isArray(args.edits)
        ? (args.edits as Array<{ target: string; replacement: string; replaceAll?: boolean }>)
        : [];
      const res = ctx.workspaces.editWorkspaceFile(ctx.agent.workspacePath, relPath, edits);
      return { output: JSON.stringify({ ok: true, ...res }), tainted: false, mutatedBrain: true };
    }

    case 'workspace_move_file': {
      const fromPath = String(args.fromPath ?? '');
      const toPath = String(args.toPath ?? '');
      const overwrite = args.overwrite === true;
      const res = ctx.workspaces.moveWorkspaceFile(ctx.agent.workspacePath, fromPath, toPath, overwrite);
      return { output: JSON.stringify({ ok: true, ...res }), tainted: false, mutatedBrain: true };
    }

    case 'env_list_shared_files': {
      if (!ctx.environmentRuntime) throw new Error('Environment runtime unavailable.');
      // Issue #127: Return mountMode and mounted boolean with explicit not-mounted message when mountSharedFolder === 'none'.
      const envCfg = normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment);
      const mountMode = envCfg.mountSharedFolder;
      const mounted = mountMode !== 'none';
      if (!mounted) {
        return {
          output: JSON.stringify({
            mountMode,
            mounted: false,
            count: 0,
            files: [],
            message: 'Shared folder is not mounted for this agent (mountSharedFolder=none).',
          }),
          tainted: false,
          mutatedBrain: false,
        };
      }
      const files = ctx.environmentRuntime.listFiles(ctx.agent, 'shared');
      return {
        output: JSON.stringify({ mountMode, mounted: true, count: files.length, files }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'env_read_shared_file': {
      if (!ctx.environmentRuntime) throw new Error('Environment runtime unavailable.');
      const relPath = String(args.path ?? '');
      const file = ctx.environmentRuntime.readFile(ctx.agent, 'shared', relPath);
      if (file.isBinary) {
        return {
          output: JSON.stringify({
            path: file.path,
            name: file.name,
            size: file.size,
            mimeType: file.mimeType,
            isBinary: true,
          }),
          tainted: true,
          mutatedBrain: false,
        };
      }
      return {
        output: truncateToolOutputForLlm(file.content ?? '', 32_000, 20_000).text,
        tainted: true,
        mutatedBrain: false,
      };
    }

    case 'env_write_shared_file': {
      if (!ctx.environmentRuntime) throw new Error('Environment runtime unavailable.');
      const relPath = String(args.path ?? '');
      const content = String(args.content ?? '');
      const entry = ctx.environmentRuntime.writeFile(
        ctx.agent,
        'shared',
        relPath,
        Buffer.from(content, 'utf-8'),
      );
      return { output: JSON.stringify({ ok: true, entry }), tainted: false, mutatedBrain: false };
    }

    case 'attachment_list': {
      const targetChannelId =
        typeof args.channelId === 'string' && args.channelId.trim()
          ? args.channelId.trim()
          : ctx.channelId;
      const limit =
        typeof args.limit === 'number' && Number.isFinite(args.limit)
          ? Math.max(1, Math.min(100, Math.round(args.limit)))
          : 50;
      const attachments = ctx.store.listAttachments({
        channelId: targetChannelId,
        limit,
      });
      return {
        output: JSON.stringify({
          count: attachments.length,
          attachments: attachments.map((a) => ({
            id: a.id,
            channelId: a.channelId,
            agentId: a.agentId,
            messageId: a.messageId,
            kind: a.kind,
            filename: a.filename,
            mimeType: a.mimeType,
            sizeBytes: a.sizeBytes,
            workspaceRelPath: a.workspaceRelPath,
            createdAt: a.createdAt,
          })),
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'attachment_read': {
      const attachmentId = String(args.attachmentId ?? '').trim();
      if (!attachmentId) throw new Error('attachmentId is required.');
      const att = ctx.store.getAttachment(attachmentId);
      if (!att) throw new Error(`Attachment not found: ${attachmentId}`);
      const owner = ctx.store.getAgent(att.agentId) ?? ctx.agent;
      if (att.kind === 'image') {
        return {
          output: JSON.stringify({
            id: att.id,
            kind: att.kind,
            filename: att.filename,
            mimeType: att.mimeType,
            sizeBytes: att.sizeBytes,
            workspaceRelPath: att.workspaceRelPath,
          }),
          tainted: true,
          mutatedBrain: false,
        };
      }
      try {
        const ranged = ctx.workspaces.readWorkspaceFileRange(owner.workspacePath, att.workspaceRelPath, {
          startLine: typeof args.startLine === 'number' ? args.startLine : undefined,
          endLine: typeof args.endLine === 'number' ? args.endLine : undefined,
        });
        return {
          output: JSON.stringify({
            id: att.id,
            filename: att.filename,
            mimeType: att.mimeType,
            sizeBytes: att.sizeBytes,
            ...ranged,
          }),
          tainted: true,
          mutatedBrain: false,
        };
      } catch {
        return {
          output: JSON.stringify({
            id: att.id,
            filename: att.filename,
            mimeType: att.mimeType,
            sizeBytes: att.sizeBytes,
            textPreview: att.textPreview,
          }),
          tainted: true,
          mutatedBrain: false,
        };
      }
    }

    case 'vault_list_handles': {
      if (!ctx.vaultService) {
        return { output: JSON.stringify({ count: 0, handles: [] }), tainted: false, mutatedBrain: false };
      }
      const handles = ctx.vaultService.listHandlesForAgent(ctx.agent.id).map((h) => ({
        id: h.id,
        handle: h.handle,
        kind: h.kind,
        label: h.label,
        domainScope: h.domainScope,
      }));
      return { output: JSON.stringify({ count: handles.length, handles }), tainted: false, mutatedBrain: false };
    }

    case 'browser_switch_tab': {
      if (!ctx.browserManager) throw new Error('Browser manager unavailable.');
      const tabId = String(args.tabId ?? '').trim();
      if (!tabId) throw new Error('tabId is required.');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const updated = await ctx.browserManager.switchTab(profile.id, tabId, {
        agentId: ctx.agent.id,
        signal: ctx.signal,
      });
      return {
        output: JSON.stringify({ ok: true, activeTabId: updated.activeTabId, currentUrl: updated.currentUrl }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'browser_press_key': {
      if (!ctx.browserManager) throw new Error('Browser manager unavailable.');
      const key = String(args.key ?? '').trim();
      if (!key) throw new Error('key is required.');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const res = await ctx.browserManager.pressKey(profile.id, key, {
        agentId: ctx.agent.id,
        signal: ctx.signal,
      });
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'browser_back': {
      if (!ctx.browserManager) throw new Error('Browser manager unavailable.');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const updated = await ctx.browserManager.goBack(profile.id, {
        agentId: ctx.agent.id,
        signal: ctx.signal,
      });
      return {
        output: JSON.stringify({ ok: true, currentUrl: updated.currentUrl, title: updated.title }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'browser_reload': {
      if (!ctx.browserManager) throw new Error('Browser manager unavailable.');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const updated = await ctx.browserManager.reload(profile.id, {
        agentId: ctx.agent.id,
        signal: ctx.signal,
      });
      return {
        output: JSON.stringify({ ok: true, currentUrl: updated.currentUrl, title: updated.title }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'desktop_scroll': {
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_scroll is restricted to agents granted an isolated desktop VM.');
      }
      if (!ctx.desktopRuntime) throw new Error('Desktop runtime unavailable.');
      const direction = args.direction === 'up' || args.direction === 'left' || args.direction === 'right' ? args.direction : 'down';
      const res = await ctx.desktopRuntime.desktopScroll(
        ctx.agent,
        {
          x: Number(args.x ?? 0),
          y: Number(args.y ?? 0),
          direction,
          amount: typeof args.amount === 'number' ? args.amount : 3,
        },
        ctx.signal,
      );
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'desktop_drag': {
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_drag is restricted to agents granted an isolated desktop VM.');
      }
      if (!ctx.desktopRuntime) throw new Error('Desktop runtime unavailable.');
      const button = args.button === 'right' || args.button === 'middle' ? args.button : 'left';
      const res = await ctx.desktopRuntime.desktopDrag(
        ctx.agent,
        {
          fromX: Number(args.fromX ?? 0),
          fromY: Number(args.fromY ?? 0),
          toX: Number(args.toX ?? 0),
          toY: Number(args.toY ?? 0),
          button,
        },
        ctx.signal,
      );
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'desktop_double_click': {
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_double_click is restricted to agents granted an isolated desktop VM.');
      }
      if (!ctx.desktopRuntime) throw new Error('Desktop runtime unavailable.');
      const res = await ctx.desktopRuntime.desktopClick(
        ctx.agent,
        { x: Number(args.x ?? 0), y: Number(args.y ?? 0), button: 'left', clickCount: 2 },
        ctx.signal,
      );
      return { output: JSON.stringify({ ...res, clickCount: 2 }), tainted: false, mutatedBrain: false };
    }

    case 'desktop_right_click': {
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_right_click is restricted to agents granted an isolated desktop VM.');
      }
      if (!ctx.desktopRuntime) throw new Error('Desktop runtime unavailable.');
      const res = await ctx.desktopRuntime.desktopClick(
        ctx.agent,
        { x: Number(args.x ?? 0), y: Number(args.y ?? 0), button: 'right', clickCount: 1 },
        ctx.signal,
      );
      return { output: JSON.stringify({ ...res, button: 'right' }), tainted: false, mutatedBrain: false };
    }

    case 'channel_list': {
      const channels = ctx.store.listChannelsWithMembers().map((c) => ({
        id: c.id,
        kind: c.kind,
        name: c.name,
        agentId: c.agentId,
        memberAgentIds: c.memberAgentIds,
        createdAt: c.createdAt,
      }));
      return { output: JSON.stringify({ count: channels.length, channels }), tainted: false, mutatedBrain: false };
    }

    case 'agent_update': {
      const targetId = typeof args.agentId === 'string' && args.agentId.trim() ? args.agentId.trim() : ctx.agent.id;
      const target = ctx.store.getAgent(targetId);
      if (!target) throw new Error(`Agent not found: ${targetId}`);
      const patch: Record<string, unknown> = {};
      for (const k of ['name', 'division', 'role', 'icon', 'modelOverride', 'reasoningEffort']) {
        if (args[k] !== undefined) patch[k] = args[k];
      }
      const updated = Object.keys(patch).length > 0 ? ctx.store.updateAgent(target.id, patch) ?? target : target;
      if (typeof args.soulMd === 'string') {
        ctx.workspaces.writeSoul(target.workspacePath, args.soulMd);
      }
      if (typeof args.agentsMd === 'string') {
        ctx.workspaces.writeAgentsMd(target.workspacePath, args.agentsMd);
      }
      ctx.eventBus?.emitEvent({ type: 'agent_updated', data: updated });
      return {
        output: JSON.stringify({
          ok: true,
          agent: {
            id: updated.id,
            slug: updated.slug,
            name: updated.name,
            division: updated.division,
            role: updated.role,
            icon: updated.icon,
            modelOverride: updated.modelOverride,
            reasoningEffort: updated.reasoningEffort,
          },
        }),
        tainted: false,
        mutatedBrain: typeof args.soulMd === 'string' || typeof args.agentsMd === 'string',
      };
    }

    case 'tool_search': {
      const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
      const category = typeof args.category === 'string' ? args.category.trim().toLowerCase() : '';
      const tokens = query ? query.split(/[\s_]+/).filter(Boolean) : [];
      const pool = (ctx.availableToolsForSearch ?? []).filter((t) => {
        if (t.name === 'delegate_task' && ctx.channelKind === 'dm') return false;
        if (
          (t.name === 'report_quiet_exit' || t.name === 'routine_no_update') &&
          ctx.quietExitEnabled !== true
        ) {
          return false;
        }
        if (
          t.name.startsWith('desktop_') &&
          normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !==
            'isolated_desktop'
        ) {
          return false;
        }
        return true;
      });
      const matches = pool.filter((t) => {
        const nameLow = t.name.toLowerCase();
        const descLow = (t.description ?? '').toLowerCase();
        // Issue #125: Match category strictly on prefix/category boundary (never arbitrary substring).
        if (category) {
          const catPrefix = category.endsWith('_') ? category : `${category}_`;
          if (!nameLow.startsWith(catPrefix)) return false;
        }
        if (tokens.length > 0 && !tokens.every((tok) => nameLow.includes(tok) || descLow.includes(tok))) {
          return false;
        }
        return true;
      });
      const activated = matches.slice(0, 25).map((m) => m.name);
      ctx.onActivateTools?.(activated);
      return {
        output: JSON.stringify({
          count: matches.length,
          activatedCount: activated.length,
          tools: matches.slice(0, 25).map((m) => ({
            name: m.name,
            description: (m.description ?? '').slice(0, 140),
          })),
          note: activated.length > 0
            ? 'Full schemas for these tools are now activated for the next step.'
            : 'No matching tools found.',
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    // ── Wave 7 Tool Handlers (#70, #82, #88, #89, #96) ──────────────────────
    case 'desktop_list_windows': {
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_list_windows is restricted to agents granted an isolated desktop VM.');
      }
      if (!ctx.desktopRuntime) throw new Error('Desktop runtime unavailable.');
      const includeInternal = args.includeInternal === true;
      const res = await ctx.desktopRuntime.listWindows(ctx.agent, ctx.signal);
      const unescapeWmClass = (raw: string | null): string | null => {
        if (!raw) return null;
        const cleaned = raw.replace(/\\"/g, '"').trim();
        return cleaned || null;
      };
      const isInternalGhost = (w: { title: string; wmClass: string | null; pid: number | null }): boolean => {
        const t = (w.title ?? '').trim();
        const cls = unescapeWmClass(w.wmClass);
        if (!t && cls === null && w.pid === null) return true;
        if (!t && cls !== null && /^(openbox|tint2|obconf|pcmanfm|desktop|panel)$/i.test(cls)) return true;
        return false;
      };
      const normalizedAll = res.windows.map((w) => ({
        ...w,
        wmClass: unescapeWmClass(w.wmClass),
      }));
      const windows = includeInternal ? normalizedAll : normalizedAll.filter((w) => !isInternalGhost(w));
      return {
        output: JSON.stringify({ activeWindowId: res.activeWindowId, windows }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'desktop_focus_window': {
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_focus_window is restricted to agents granted an isolated desktop VM.');
      }
      if (!ctx.desktopRuntime) throw new Error('Desktop runtime unavailable.');
      const res = await ctx.desktopRuntime.focusWindow(
        ctx.agent,
        {
          windowId: typeof args.windowId === 'string' ? args.windowId : undefined,
          title: typeof args.title === 'string' ? args.title : undefined,
        },
        ctx.signal,
      );
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'desktop_clipboard_get': {
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_clipboard_get is restricted to agents granted an isolated desktop VM.');
      }
      if (!ctx.desktopRuntime) throw new Error('Desktop runtime unavailable.');
      const res = await ctx.desktopRuntime.getClipboard(ctx.agent, ctx.signal);
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'desktop_clipboard_set': {
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_clipboard_set is restricted to agents granted an isolated desktop VM.');
      }
      if (!ctx.desktopRuntime) throw new Error('Desktop runtime unavailable.');
      const res = await ctx.desktopRuntime.setClipboard(ctx.agent, String(args.text ?? ''), ctx.signal);
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'desktop_launch_app': {
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_launch_app is restricted to agents granted an isolated desktop VM.');
      }
      if (!ctx.desktopRuntime) throw new Error('Desktop runtime unavailable.');
      const res = await ctx.desktopRuntime.launchApp(
        ctx.agent,
        {
          command: String(args.command ?? ''),
          args: Array.isArray(args.args) ? args.args.map(String) : undefined,
        },
        ctx.signal,
      );
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'desktop_get_screen_info': {
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_get_screen_info is restricted to agents granted an isolated desktop VM.');
      }
      if (!ctx.desktopRuntime) throw new Error('Desktop runtime unavailable.');
      const res = await ctx.desktopRuntime.getScreenInfo(ctx.agent, ctx.signal);
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'channel_post_message': {
      const targetChannelId =
        typeof args.channelId === 'string' && args.channelId.trim()
          ? args.channelId.trim()
          : (ctx.channelId ?? '');
      if (!targetChannelId) {
        throw new Error('channelId is required when called outside an active channel.');
      }
      const channel = ctx.store.getChannelWithMembers(targetChannelId) ?? ctx.store.getChannel(targetChannelId);
      if (!channel) {
        throw new Error(`Channel not found: ${targetChannelId}`);
      }
      const content = String(args.content ?? '').trim();
      if (!content || content.length > 16_000) {
        throw new Error('content must be between 1 and 16000 characters.');
      }
      const notifyMembers = args.notifyMembers !== false;
      const created = ctx.store.createMessage({
        channelId: channel.id,
        jobId: ctx.jobId ?? null,
        senderType: 'agent',
        senderAgentId: ctx.agent.id,
        contentMd: content,
        metadata: { viaTool: 'channel_post_message' },
      });
      ctx.eventBus?.emitEvent({ type: 'message_created', data: created });
      let wokenAgents: string[] = [];
      let skippedAgents: string[] = [];
      if (notifyMembers && ctx.wakeRoomMembers) {
        const wakeRes = ctx.wakeRoomMembers({
          channel: channel as ChannelWithMembers,
          message: created,
          senderAgent: ctx.agent,
          notifyMembers,
        });
        wokenAgents = wakeRes.wokenAgents;
        skippedAgents = wakeRes.skippedAgents;
      }
      return {
        output: JSON.stringify({
          ok: true,
          messageId: created.id,
          channelId: channel.id,
          channelName: channel.name,
          createdAt: created.createdAt,
          wokenAgents,
          skippedAgents,
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'channel_read_messages': {
      const targetChannelId =
        typeof args.channelId === 'string' && args.channelId.trim()
          ? args.channelId.trim()
          : (ctx.channelId ?? '');
      if (!targetChannelId) {
        throw new Error('channelId is required when called outside an active channel.');
      }
      const channel = ctx.store.getChannel(targetChannelId);
      if (!channel) {
        throw new Error(`Channel not found: ${targetChannelId}`);
      }
      const limit =
        typeof args.limit === 'number' && Number.isFinite(args.limit)
          ? Math.max(1, Math.min(100, Math.round(args.limit)))
          : 30;
      const includeSystem = args.includeSystem === true;
      const rawMessages = ctx.store.listMessages(channel.id, includeSystem ? limit : limit * 2, {
        includeSteps: false,
      });
      const agentCache = new Map<string, AgentRecord | null>();
      const resolveAgent = (id: string | null): AgentRecord | null => {
        if (!id) return null;
        if (!agentCache.has(id)) {
          agentCache.set(id, ctx.store.getAgent(id));
        }
        return agentCache.get(id) ?? null;
      };
      const filtered = rawMessages
        .filter((m) => includeSystem || m.senderType !== 'system')
        .slice(-limit)
        .map((m) => {
          const sender = m.senderType === 'agent' ? resolveAgent(m.senderAgentId) : null;
          return {
            id: m.id,
            senderType: m.senderType,
            senderAgentId: m.senderAgentId,
            senderName:
              m.senderType === 'user'
                ? 'Operator'
                : m.senderType === 'system'
                  ? 'System'
                  : (sender?.name ?? 'Agent'),
            senderSlug: sender?.slug ?? null,
            content: m.contentMd,
            createdAt: m.createdAt,
          };
        });
      return {
        output: JSON.stringify({
          channelId: channel.id,
          channelName: channel.name,
          kind: channel.kind,
          count: filtered.length,
          messages: filtered,
        }),
        tainted: true,
        mutatedBrain: false,
      };
    }

    case 'agent_get_context_status': {
      const usage = computeAgentContextUsage(ctx.store, ctx.agent, undefined, ctx.router);
      const hasActivePersistentSession = Boolean(ctx.router?.hasActivePersistentSession(ctx.agent.id));
      return {
        output: JSON.stringify({
          sessionId: usage.sessionId,
          currentTokens: usage.currentTokens,
          maxContextTokens: usage.maxContextTokens,
          thresholdTokens: usage.thresholdTokens,
          percentUsed: usage.percentUsed,
          thresholdPercentUsed: usage.thresholdPercentUsed,
          estimatedTotalTokens: usage.estimatedTotalTokens,
          level: usage.level,
          autoCompactEnabled: usage.autoCompactEnabled,
          keepRecentTurns: usage.keepRecentTurns,
          source: usage.usageSource ?? 'estimated',
          policySource: usage.policySource,
          hasActivePersistentSession,
          compactedTurnCount: usage.compactedTurnCount,
          hasCompactedSummary: usage.hasCompactedSummary,
          breakdown: usage.breakdown,
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'skill_list': {
      let skills = ctx.workspaces.listSkills(ctx.agent.workspacePath);
      if (args.status === 'active' || args.status === 'proposed') {
        skills = skills.filter((s) => (s.status ?? 'active') === args.status);
      }
      if (args.provenance === 'manual' || args.provenance === 'taught' || args.provenance === 'learned') {
        skills = skills.filter((s) => s.provenance === args.provenance);
      }
      return {
        output: JSON.stringify({
          count: skills.length,
          skills: skills.map((s) => ({
            filename: s.filename,
            name: s.name,
            description: s.description,
            provenance: s.provenance ?? 'manual',
            status: s.status ?? 'active',
            triggerSummary: s.triggerSummary ?? null,
            updatedAt: s.updatedAt,
          })),
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'skill_read': {
      const rawFilename = String(args.filename ?? '').trim();
      if (!rawFilename) throw new Error('filename is required.');
      const normalized = rawFilename.toLowerCase().endsWith('.md') ? rawFilename : `${rawFilename}.md`;
      const skills = ctx.workspaces.listSkills(ctx.agent.workspacePath);
      const found =
        skills.find((s) => s.filename === rawFilename) ??
        skills.find((s) => s.filename === normalized);
      if (!found) {
        throw new Error(`Skill not found: ${rawFilename}`);
      }
      return {
        output: JSON.stringify({ skill: found }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'skill_propose': {
      const name = String(args.name ?? '').trim();
      const content = String(args.content ?? '').trim();
      if (!name) throw new Error('skill_propose requires a non-empty name.');
      if (!content) throw new Error('skill_propose requires non-empty content.');
      const rawFilename = typeof args.filename === 'string' && args.filename.trim() ? args.filename.trim() : '';
      const normalizedFilename = rawFilename
        ? rawFilename.toLowerCase().endsWith('.md')
          ? rawFilename
          : `${rawFilename}.md`
        : undefined;
      const skill = ctx.workspaces.writeSkill(ctx.agent.workspacePath, {
        ...(normalizedFilename ? { filename: normalizedFilename } : {}),
        name,
        description: typeof args.description === 'string' ? args.description.trim() : undefined,
        triggerSummary: typeof args.triggerSummary === 'string' ? args.triggerSummary.trim() : undefined,
        content,
        provenance: 'learned' as SkillProvenance,
        status: 'proposed' as SkillStatus,
      });
      ctx.eventBus?.emitEvent({
        type: 'skill_proposed',
        data: {
          agentId: ctx.agent.id,
          filename: skill.filename,
          name: skill.name,
        },
      });
      return {
        output: JSON.stringify({ ok: true, skill }),
        tainted: false,
        mutatedBrain: true,
      };
    }

    case 'skill_update': {
      const rawFilename = String(args.filename ?? '').trim();
      if (!rawFilename) throw new Error('filename is required.');
      const normalized = rawFilename.toLowerCase().endsWith('.md') ? rawFilename : `${rawFilename}.md`;
      const content = String(args.content ?? '').trim();
      if (!content) throw new Error('skill_update requires non-empty content.');
      const existing = ctx.workspaces
        .listSkills(ctx.agent.workspacePath)
        .find((s) => s.filename === normalized);
      const skill = ctx.workspaces.writeSkill(ctx.agent.workspacePath, normalized, content, {
        name: typeof args.name === 'string' && args.name.trim() ? args.name.trim() : existing?.name,
        description:
          typeof args.description === 'string' && args.description.trim()
            ? args.description.trim()
            : existing?.description,
        triggerSummary:
          typeof args.triggerSummary === 'string' && args.triggerSummary.trim()
            ? args.triggerSummary.trim()
            : existing?.triggerSummary,
        provenance: existing?.provenance,
        status: existing?.status ?? 'active',
      });
      return {
        output: JSON.stringify({ ok: true, skill }),
        tainted: false,
        mutatedBrain: true,
      };
    }

    case 'skill_delete': {
      const rawFilename = String(args.filename ?? '').trim();
      if (!rawFilename) throw new Error('filename is required.');
      const normalized = rawFilename.toLowerCase().endsWith('.md') ? rawFilename : `${rawFilename}.md`;
      const deleted = ctx.workspaces.deleteSkill(ctx.agent.workspacePath, normalized);
      if (!deleted) {
        throw new Error(`Skill not found: ${normalized}`);
      }
      return {
        output: JSON.stringify({ ok: true, filename: normalized, deleted: true }),
        tainted: false,
        mutatedBrain: true,
      };
    }

    case 'host_desktop_move': {
      if (ctx.agent.toolPolicy?.allowHostDesktopControl !== true) {
        throw new Error('Direct host desktop control is disabled for this agent (allowHostDesktopControl=false).');
      }
      const res = await getHostDesktopDriver().move({
        x: Number(args.x),
        y: Number(args.y),
        signal: ctx.signal,
      });
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'host_desktop_click': {
      if (ctx.agent.toolPolicy?.allowHostDesktopControl !== true) {
        throw new Error('Direct host desktop control is disabled for this agent (allowHostDesktopControl=false).');
      }
      const button = args.button === 'right' || args.button === 'middle' ? args.button : 'left';
      const res = await getHostDesktopDriver().click({
        x: Number(args.x),
        y: Number(args.y),
        button,
        doubleClick: Boolean(args.doubleClick),
        signal: ctx.signal,
      });
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'host_desktop_type': {
      if (ctx.agent.toolPolicy?.allowHostDesktopControl !== true) {
        throw new Error('Direct host desktop control is disabled for this agent (allowHostDesktopControl=false).');
      }
      const res = await getHostDesktopDriver().type({
        text: String(args.text ?? ''),
        signal: ctx.signal,
      });
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'host_desktop_hotkey': {
      if (ctx.agent.toolPolicy?.allowHostDesktopControl !== true) {
        throw new Error('Direct host desktop control is disabled for this agent (allowHostDesktopControl=false).');
      }
      const res = await getHostDesktopDriver().hotkey({
        keys: String(args.keys ?? ''),
        signal: ctx.signal,
      });
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'app_get_changelog': {
      const parsed = AppChangelogQuerySchema.parse({
        ...(typeof args.version === 'string' && args.version.trim() ? { version: args.version.trim() } : {}),
        ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
        ...(typeof args.query === 'string' && args.query.trim() ? { query: args.query.trim() } : {}),
      });
      const response = queryAppChangelog(parsed);
      return {
        output: JSON.stringify({
          ...response,
          buildInfo: {
            appVersion: APP_VERSION,
            nodeVersion: process.version,
            platform: process.platform,
            arch: process.arch,
          },
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'web_search': {
      const result = await executeWebSearch(
        {
          query: typeof args.query === 'string' ? args.query : '',
          ...(typeof args.maxResults === 'number' ? { maxResults: args.maxResults } : {}),
          ...(typeof args.recency === 'string' ? { recency: args.recency as WebSearchInput['recency'] } : {}),
          ...(typeof args.site === 'string' && args.site.trim() ? { site: args.site.trim() } : {}),
        },
        {
          signal: ctx.signal,
          privacyStrict: ctx.agent.privacyStrict === true,
        },
      );
      return {
        output: JSON.stringify(result),
        tainted: true,
        mutatedBrain: false,
      };
    }

    case 'taught_skill_replay': {
      const skillName = typeof args.skillName === 'string' ? args.skillName.trim() : '';
      if (!skillName) {
        throw new Error('skillName is required (pass the saved taught skill filename or workflow ID).');
      }
      const parsedInput = ReplayTaughtSkillInputSchema.parse({
        ...(typeof args.dryRun === 'boolean' ? { dryRun: args.dryRun } : {}),
        ...(typeof args.startStepOrder === 'number' ? { startStepOrder: args.startStepOrder } : {}),
        ...(typeof args.stopOnError === 'boolean' ? { stopOnError: args.stopOnError } : {}),
      });

      let recorder = ctx.teachRecorder;
      let ownsTempRecorder = false;
      if (!recorder) {
        if (!ctx.browserManager || !ctx.eventBus) {
          throw new Error('TeachRecorder / BrowserManager is unavailable on this daemon.');
        }
        recorder = new TeachRecorder(ctx.store, ctx.workspaces, ctx.browserManager, ctx.eventBus);
        if (ctx.desktopRuntime) {
          recorder.attachDesktopRuntime(ctx.desktopRuntime);
        }
        ownsTempRecorder = true;
      }

      try {
        const result = await recorder.replayTaughtSkill(ctx.agent.id, skillName, parsedInput);
        return {
          output: JSON.stringify(result),
          tainted: !parsedInput.dryRun,
          mutatedBrain: true,
        };
      } finally {
        if (ownsTempRecorder) {
          recorder.dispose();
        }
      }
    }

    // ── Wave 9 Tool Parity Handlers (#128) ──────────────────────────────────
    case 'web_fetch': {
      const res = await executeWebFetch(
        {
          url: typeof args.url === 'string' ? args.url : '',
          method: args.method === 'HEAD' ? 'HEAD' : 'GET',
          maxBytes: typeof args.maxBytes === 'number' ? args.maxBytes : undefined,
        },
        {
          signal: ctx.signal,
          privacyStrict: ctx.agent.privacyStrict === true,
        },
      );
      return {
        output: JSON.stringify(res),
        tainted: true,
        mutatedBrain: false,
      };
    }

    case 'feedback_get_report': {
      const reportId = String(args.reportId ?? '').trim();
      if (!reportId) throw new Error('reportId is required.');
      const report = ctx.store.getFeedbackReport(reportId);
      if (!report) throw new Error(`Feedback report not found: ${reportId}`);
      return {
        output: JSON.stringify({
          report,
          markdown: formatFeedbackMarkdown(report),
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'webhook_create': {
      const name = String(args.name ?? '').trim();
      const promptTemplate = String(args.promptTemplate ?? '').trim();
      if (!name || name.length > 120) throw new Error('name must be 1–120 characters.');
      if (!promptTemplate || promptTemplate.length > 20_000) throw new Error('promptTemplate is required (1–20000 chars).');
      const targetAgentId =
        typeof args.agentId === 'string' && args.agentId.trim() ? args.agentId.trim() : ctx.agent.id;
      const targetAgent = ctx.store.getAgent(targetAgentId);
      if (!targetAgent) throw new Error(`Agent not found: ${targetAgentId}`);
      const channelId =
        typeof args.channelId === 'string' && args.channelId.trim()
          ? args.channelId.trim()
          : targetAgent.dmChannelId;
      if (!channelId) throw new Error('Target agent has no DM channel; specify channelId.');
      const rawSlug =
        typeof args.slug === 'string' && args.slug.trim()
          ? trimEdgeDashes(args.slug.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-')).slice(0, 48)
          : trimEdgeDashes(name.toLowerCase().replace(/[^a-z0-9]+/g, '-')).slice(0, 48);
      const slug = rawSlug || `hook-${crypto.randomUUID().slice(0, 6)}`;
      const secret = generateWebhookSecret();
      const webhook = ctx.store.createWebhook({
        name,
        slug,
        agentId: targetAgent.id,
        channelId,
        secretHash: hashWebhookSecret(secret),
        promptTemplate,
        quietExitEnabled: args.quietExitEnabled !== false,
        enabled: args.enabled !== false,
      });
      return {
        output: JSON.stringify({ ok: true, webhook, secret }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'webhook_update': {
      const webhookId = String(args.webhookId ?? '').trim();
      if (!webhookId) throw new Error('webhookId is required.');
      const patch: Record<string, unknown> = {};
      if (typeof args.name === 'string' && args.name.trim()) patch.name = args.name.trim().slice(0, 120);
      if (typeof args.promptTemplate === 'string' && args.promptTemplate.trim()) patch.promptTemplate = args.promptTemplate.trim().slice(0, 20_000);
      if (typeof args.quietExitEnabled === 'boolean') patch.quietExitEnabled = args.quietExitEnabled;
      if (typeof args.enabled === 'boolean') patch.enabled = args.enabled;
      let rotatedSecret: string | undefined;
      if (args.rotateSecret === true) {
        rotatedSecret = generateWebhookSecret();
        patch.secretHash = hashWebhookSecret(rotatedSecret);
      }
      const updated = ctx.store.updateWebhook(webhookId, patch);
      if (!updated) throw new Error(`Webhook not found: ${webhookId}`);
      return {
        output: JSON.stringify({
          ok: true,
          webhook: updated,
          ...(rotatedSecret ? { secret: rotatedSecret } : {}),
        }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'webhook_delete': {
      const webhookId = String(args.webhookId ?? '').trim();
      if (!webhookId) throw new Error('webhookId is required.');
      const deleted = ctx.store.deleteWebhook(webhookId);
      if (!deleted) throw new Error(`Webhook not found: ${webhookId}`);
      return {
        output: JSON.stringify({ ok: true, webhookId, deleted: true }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'webhook_get_logs': {
      const webhookId = String(args.webhookId ?? '').trim();
      if (!webhookId) throw new Error('webhookId is required.');
      const limit =
        typeof args.limit === 'number' && Number.isFinite(args.limit)
          ? Math.max(1, Math.min(100, Math.round(args.limit)))
          : 20;
      const storeExt = ctx.store as CommandCenterStore & {
        listWebhookLogs?: (webhookId: string, limit?: number) => unknown[];
      };
      const logs = typeof storeExt.listWebhookLogs === 'function' ? storeExt.listWebhookLogs(webhookId, limit) : [];
      return {
        output: JSON.stringify({ webhookId, count: logs.length, logs }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'desktop_copy_to_workspace': {
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_copy_to_workspace is restricted to agents granted an isolated desktop VM.');
      }
      if (!ctx.environmentRuntime) throw new Error('Environment runtime unavailable.');
      const sourcePath = String(args.sourcePath ?? '').trim();
      const destPath = String(args.destPath ?? '').trim();
      if (!sourcePath || !destPath) throw new Error('sourcePath and destPath are required.');
      const file = ctx.environmentRuntime.readFile(ctx.agent, 'workspace', sourcePath);
      const buf = file.bytes ?? Buffer.from(file.content ?? '', 'utf-8');
      const entry = ctx.workspaces.writeWorkspaceFile(ctx.agent.workspacePath, destPath, buf.toString('utf-8'));
      return {
        output: JSON.stringify({ ok: true, sourcePath, destPath: entry.path, bytes: entry.bytes }),
        tainted: true,
        mutatedBrain: true,
      };
    }

    case 'desktop_copy_from_workspace': {
      if (normalizeAgentEnvironmentConfig(ctx.agent.environment ?? ctx.agent.toolPolicy?.environment).mode !== 'isolated_desktop') {
        throw new Error('desktop_copy_from_workspace is restricted to agents granted an isolated desktop VM.');
      }
      if (!ctx.environmentRuntime) throw new Error('Environment runtime unavailable.');
      const sourcePath = String(args.sourcePath ?? '').trim();
      const destPath = String(args.destPath ?? '').trim();
      if (!sourcePath || !destPath) throw new Error('sourcePath and destPath are required.');
      const file = ctx.workspaces.readWorkspaceFile(ctx.agent.workspacePath, sourcePath);
      const entry = ctx.environmentRuntime.writeFile(
        ctx.agent,
        'workspace',
        destPath,
        Buffer.from(file.content, 'utf-8'),
      );
      return {
        output: JSON.stringify({ ok: true, sourcePath, destPath: entry.path, bytes: file.size }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'routine_get_runs': {
      const routineId = String(args.routineId ?? '').trim();
      if (!routineId) throw new Error('routineId is required.');
      const limit =
        typeof args.limit === 'number' && Number.isFinite(args.limit)
          ? Math.max(1, Math.min(100, Math.round(args.limit)))
          : 20;
      const storeExt = ctx.store as CommandCenterStore & {
        listRoutineRuns?: (routineId: string, limit?: number) => unknown[];
      };
      const runs = typeof storeExt.listRoutineRuns === 'function' ? storeExt.listRoutineRuns(routineId, limit) : [];
      return {
        output: JSON.stringify({ routineId, count: runs.length, runs }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'channel_create_room': {
      const name = String(args.name ?? '').trim();
      if (!name || name.length > 120) throw new Error('name must be 1–120 characters.');
      const rawSlug =
        typeof args.slug === 'string' && args.slug.trim()
          ? trimEdgeDashes(args.slug.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-')).slice(0, 48)
          : trimEdgeDashes(name.toLowerCase().replace(/[^a-z0-9]+/g, '-')).slice(0, 48);
      const slug = rawSlug || `room-${crypto.randomUUID().slice(0, 6)}`;
      const coordinatorAgentId =
        typeof args.coordinatorAgentId === 'string' && args.coordinatorAgentId.trim()
          ? args.coordinatorAgentId.trim()
          : ctx.agent.id;
      const memberIds = Array.isArray(args.memberAgentIds) ? args.memberAgentIds.map(String) : [];
      const maxHandoffHops =
        typeof args.maxHandoffHops === 'number' && Number.isFinite(args.maxHandoffHops)
          ? Math.max(1, Math.min(10, Math.round(args.maxHandoffHops)))
          : 4;
      const room = ctx.store.createRoomChannel({
        name,
        slug,
        coordinatorAgentId,
        memberAgentIds: memberIds,
        maxHandoffHops,
      });
      ctx.eventBus?.emitEvent({ type: 'channel_created', data: room });
      return {
        output: JSON.stringify({ ok: true, channel: room }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'channel_update_members': {
      const channelId = String(args.channelId ?? '').trim();
      if (!channelId) throw new Error('channelId is required.');
      const existing = ctx.store.getChannelWithMembers(channelId) ?? ctx.store.getChannelWithMembers(channelId);
      if (!existing) throw new Error(`Room channel not found: ${channelId}`);
      let members = existing.memberAgentIds;
      if (Array.isArray(args.memberAgentIds)) {
        members = args.memberAgentIds.map(String);
      } else {
        const add = Array.isArray(args.addAgentIds) ? args.addAgentIds.map(String) : [];
        const remove = new Set(Array.isArray(args.removeAgentIds) ? args.removeAgentIds.map(String) : []);
        members = Array.from(new Set([...members.filter((id) => !remove.has(id)), ...add]));
      }
      const patch: Record<string, unknown> = { memberAgentIds: members };
      if (typeof args.name === 'string' && args.name.trim()) patch.name = args.name.trim().slice(0, 120);
      if (typeof args.coordinatorAgentId === 'string' && args.coordinatorAgentId.trim()) {
        patch.coordinatorAgentId = args.coordinatorAgentId.trim();
      }
      if (typeof args.maxHandoffHops === 'number' && Number.isFinite(args.maxHandoffHops)) {
        patch.maxHandoffHops = Math.max(1, Math.min(10, Math.round(args.maxHandoffHops)));
      }
      const updated = ctx.store.updateRoomChannel(existing.id, patch);
      if (!updated) throw new Error(`Room channel not found: ${channelId}`);
      ctx.eventBus?.emitEvent({ type: 'channel_updated', data: updated });
      return {
        output: JSON.stringify({ ok: true, channel: updated }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'channel_delete': {
      const channelId = String(args.channelId ?? '').trim();
      if (!channelId) throw new Error('channelId is required.');
      const existing = ctx.store.getChannelWithMembers(channelId);
      if (!existing) throw new Error(`Room channel not found: ${channelId}`);
      if (existing.kind !== 'room') throw new Error('Only room channels can be deleted; DM channels are protected.');
      const deleted = ctx.store.deleteChannel(existing.id);
      if (!deleted) throw new Error(`Failed to delete room channel: ${channelId}`);
      ctx.eventBus?.emitEvent({ type: 'channel_deleted', data: { channelId: existing.id } });
      return {
        output: JSON.stringify({ ok: true, channelId: existing.id, deleted: true }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'agent_compact_context': {
      const keepRecentTurns =
        typeof args.keepRecentTurns === 'number' && Number.isFinite(args.keepRecentTurns)
          ? Math.max(1, Math.min(40, Math.round(args.keepRecentTurns)))
          : undefined;
      const focusNote = typeof args.focusNote === 'string' && args.focusNote.trim() ? args.focusNote.trim() : undefined;
      const result = await compactActiveSessionNow({
        store: ctx.store,
        router: ctx.router as Parameters<typeof compactActiveSessionNow>[0]['router'],
        eventBus: ctx.eventBus as Parameters<typeof compactActiveSessionNow>[0]['eventBus'],
        agentId: ctx.agent.id,
        keepRecentTurns,
        focusNote,
        source: 'manual',
      });
      return {
        output: JSON.stringify({ ok: true, compaction: result }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'browser_upload_file': {
      if (!ctx.browserManager) throw new Error('Browser manager unavailable.');
      const filePath = String(args.filePath ?? '').trim();
      if (!filePath) throw new Error('filePath is required.');
      const resolved = ctx.workspaces.resolveFilesPath(ctx.agent.workspacePath, filePath);
      if (!fs.existsSync(resolved.fullPath)) throw new Error(`Workspace file not found: ${filePath}`);
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const res = await ctx.browserManager.uploadFile(
        profile.id,
        {
          ref: typeof args.ref === 'string' ? args.ref : undefined,
          selector: typeof args.selector === 'string' ? args.selector : undefined,
          filePath: resolved.fullPath,
        },
        { agentId: ctx.agent.id, signal: ctx.signal },
      );
      return { output: JSON.stringify(res), tainted: false, mutatedBrain: false };
    }

    case 'browser_get_downloads': {
      if (!ctx.browserManager) throw new Error('Browser manager unavailable.');
      const limit =
        typeof args.limit === 'number' && Number.isFinite(args.limit)
          ? Math.max(1, Math.min(100, Math.round(args.limit)))
          : 25;
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const downloads = ctx.browserManager.getDownloads(profile.id, limit);
      return {
        output: JSON.stringify({ profileId: profile.id, count: downloads.length, downloads }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'browser_evaluate': {
      if (!ctx.browserManager) throw new Error('Browser manager unavailable.');
      const expression = String(args.expression ?? '').trim();
      if (!expression) throw new Error('expression is required.');
      const profile = ctx.browserManager.resolveProfileForAgent(ctx.agent.id);
      const res = await ctx.browserManager.evaluateScript(profile.id, expression, {
        agentId: ctx.agent.id,
        signal: ctx.signal,
      });
      return {
        output: truncateToolOutputForLlm(JSON.stringify(res), 32_000, 16_000).text,
        tainted: true,
        mutatedBrain: false,
      };
    }

    case 'env_delete_shared_file': {
      if (!ctx.environmentRuntime) throw new Error('Environment runtime unavailable.');
      const relPath = String(args.path ?? '').trim();
      if (!relPath) throw new Error('path is required.');
      const deleted = ctx.environmentRuntime.deleteFile(ctx.agent, 'shared', relPath);
      if (!deleted) throw new Error(`Shared file not found: ${relPath}`);
      return {
        output: JSON.stringify({ ok: true, path: relPath, deleted: true }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'agent_delete': {
      const rawTarget = String(args.agentId ?? '').trim();
      if (!rawTarget) throw new Error('agentId is required.');
      const target =
        ctx.store.getAgent(rawTarget) ??
        ctx.store.getAgentBySlug(rawTarget.toLowerCase());
      if (!target) throw new Error(`Agent not found: ${rawTarget}`);
      if (target.id === ctx.agent.id) {
        throw new Error('An agent cannot delete itself.');
      }
      if (ctx.store.listAgents().length <= 1) {
        throw new Error('Cannot delete the last remaining agent.');
      }
      const deleted = ctx.store.deleteAgent(target.id);
      if (!deleted) throw new Error(`Failed to delete agent: ${rawTarget}`);
      return {
        output: JSON.stringify({ ok: true, agentId: target.id, slug: target.slug, deleted: true }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'agent_import': {
      const input = ImportAgentInputSchema.parse({
        ...(typeof args.sourceFormat === 'string' ? { sourceFormat: args.sourceFormat } : {}),
        ...(typeof args.rawContent === 'string' ? { rawContent: args.rawContent } : {}),
        ...(args.definition && typeof args.definition === 'object' && !Array.isArray(args.definition)
          ? { definition: args.definition }
          : {}),
        ...(args.overrides && typeof args.overrides === 'object' && !Array.isArray(args.overrides)
          ? { overrides: args.overrides }
          : {}),
        ...(typeof args.dryRun === 'boolean' ? { dryRun: args.dryRun } : {}),
      });
      const report = importExternalAgent(input, {
        store: ctx.store,
        workspaces: ctx.workspaces,
        browserManager: ctx.browserManager,
        environmentRuntime: ctx.environmentRuntime,
        desktopRuntime: ctx.desktopRuntime,
        sandboxRegistry: ctx.sandboxRegistry,
        eventBus: ctx.eventBus,
      });
      return {
        output: JSON.stringify({ ok: true, ...report }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'agent_export': {
      const rawTarget = typeof args.agentId === 'string' && args.agentId.trim() ? args.agentId.trim() : ctx.agent.id;
      const target =
        ctx.store.getAgent(rawTarget) ??
        ctx.store.getAgentBySlug(rawTarget.toLowerCase());
      if (!target) throw new Error(`Agent not found: ${rawTarget}`);
      const memories = ctx.store.listMemoryItems(target.id).map((m) => ({
        category: m.category,
        content: m.content,
        tier: m.tier,
        pinned: m.pinned,
      }));
      const exported = {
        format: 'command-center-agent-v1',
        exportedAt: new Date().toISOString(),
        slug: target.slug,
        name: target.name,
        division: target.division,
        role: target.role,
        icon: target.icon,
        avatarStateFrames: {
          modelId: target.icon,
          states: ['idle', 'working', 'waiting', 'typing_a', 'typing_b', 'blink'],
        },
        modelOverride: target.modelOverride,
        reasoningEffort: target.reasoningEffort,
        environmentMode: target.environment?.mode ?? 'native',
        soulMd: ctx.workspaces.readSoul(target.workspacePath),
        agentsMd: ctx.workspaces.readAgentsMd(target.workspacePath),
        memoryMd: ctx.workspaces.readMemoryMd(target.workspacePath),
        memories,
        allowedBuiltInTools: target.toolPolicy?.allowedBuiltInTools ?? [],
      };
      return {
        output: JSON.stringify(exported),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'html_render': {
      const title = String(args.title ?? '').trim();
      const html = String(args.html ?? '');
      if (!title || title.length > 160) throw new Error('html_render requires title (1-160 chars)');
      const htmlBytes = Buffer.byteLength(html, 'utf-8');
      if (htmlBytes === 0) throw new Error('html_render requires non-empty html');
      if (htmlBytes > 64 * 1024) throw new Error(`html_render exceeds 64 KB limit (${htmlBytes} bytes)`);
      const rawHeight = typeof args.heightPx === 'number' && Number.isFinite(args.heightPx) ? Math.round(args.heightPx) : 320;
      const heightPx = Math.max(80, Math.min(800, rawHeight));
      const allowScripts = args.allowScripts !== false;
      const card: HtmlCardAttachment = {
        id: `html-${crypto.randomUUID().slice(0, 12)}`,
        title,
        html,
        heightPx,
        allowScripts,
        createdAt: new Date().toISOString(),
      };
      ctx.onHtmlCard?.(card);
      return {
        output: JSON.stringify({ ok: true, card }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'site_publish': {
      const sm = ctx.sitesManager;
      if (!sm) throw new Error('SitesManager unavailable');
      const agentId = ctx.agent.id;
      const record = sm.publishSite(agentId, {
        slug: String(args.slug ?? ''),
        title: String(args.title ?? ''),
        description: typeof args.description === 'string' ? args.description : '',
        html: String(args.html ?? ''),
        assetFiles:
          args.assetFiles && typeof args.assetFiles === 'object'
            ? (args.assetFiles as Record<string, string>)
            : undefined,
      });
      return { output: JSON.stringify({ ok: true, site: record }), tainted: false, mutatedBrain: false };
    }

    case 'site_list': {
      const sm = ctx.sitesManager;
      if (!sm) throw new Error('SitesManager unavailable');
      const sites = sm.listSites();
      return { output: JSON.stringify({ ok: true, sites }), tainted: false, mutatedBrain: false };
    }

    case 'site_get': {
      const sm = ctx.sitesManager;
      if (!sm) throw new Error('SitesManager unavailable');
      const slug = String(args.slug ?? '').trim();
      const site = sm.getSite(slug);
      if (!site) throw new Error(`Published site not found: ${slug}`);
      return { output: JSON.stringify({ ok: true, site }), tainted: false, mutatedBrain: false };
    }

    case 'site_delete': {
      const sm = ctx.sitesManager;
      if (!sm) throw new Error('SitesManager unavailable');
      const slug = String(args.slug ?? '').trim();
      const deleted = sm.deleteSite(slug);
      return { output: JSON.stringify({ ok: true, slug, deleted }), tainted: false, mutatedBrain: false };
    }

    case 'await_event': {
      const eventType = String(args.eventType ?? 'custom') as 'webhook' | 'file_change' | 'inbox' | 'custom';
      const matchKey = String(args.matchKey ?? '').trim();
      const resumePrompt = String(args.resumePrompt ?? '').trim();
      if (!matchKey) throw new Error('await_event requires matchKey');
      if (!resumePrompt) throw new Error('await_event requires resumePrompt');
      const expiresAt = typeof args.expiresAt === 'string' && args.expiresAt.trim() ? args.expiresAt.trim() : null;
      ctx.onAwaitEvent?.({ eventType, matchKey, resumePrompt, expiresAt });
      return {
        output: JSON.stringify({ ok: true, awaitingEvent: true, eventType, matchKey, resumePrompt }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'event_subscriptions_list': {
      const filterAgentId =
        typeof args.agentId === 'string' && args.agentId.trim() ? args.agentId.trim() : ctx.agent.id;
      const subscriptions = ctx.eventWaitRegistry
        ? ctx.eventWaitRegistry.list(filterAgentId)
        : ctx.store.listEventSubscriptions(filterAgentId);
      return {
        output: JSON.stringify({ ok: true, subscriptions }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'event_subscription_cancel': {
      const subscriptionId = String(args.subscriptionId ?? '').trim();
      if (!subscriptionId) throw new Error('subscriptionId is required');
      let cancelled = false;
      if (ctx.eventWaitRegistry) {
        cancelled = ctx.eventWaitRegistry.cancel(subscriptionId);
      }
      const updated = ctx.store.updateEventSubscriptionStatus(subscriptionId, 'cancelled');
      cancelled = cancelled || Boolean(updated);
      return {
        output: JSON.stringify({ ok: true, subscriptionId, cancelled }),
        tainted: false,
        mutatedBrain: false,
      };
    }

    case 'agent_usage_report': {
      const range = typeof args.range === 'string' ? args.range : '30d';
      const agentId = typeof args.agentId === 'string' && args.agentId.trim() ? args.agentId.trim() : undefined;
      const report = ctx.store.getUsageSpendReport({ range, agentId });
      return {
        output: JSON.stringify(report),
        tainted: false,
        mutatedBrain: false,
      };
    }

    default:
      throw new Error(`Unknown built-in tool: ${name}`);
  }
}
