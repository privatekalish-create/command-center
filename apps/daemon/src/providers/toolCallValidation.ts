export interface ParsedToolCallArguments {
  args: Record<string, unknown>;
  parseError?: string;
}

export interface MalformedToolCallDetection {
  kind: 'raw_markup_tool_call' | 'raw_json_tool_call' | 'truncated_json_tool_call';
  suspectedToolName?: string;
  reason: string;
  snippet: string;
}

/**
 * Strictly parses a streamed tool-call JSON arguments string.
 * Surfaces an explicit `parseError` whenever JSON syntax is invalid or the
 * parsed payload is not a plain JSON object (#109).
 */
export function parseToolCallArguments(rawArgs: string): ParsedToolCallArguments {
  const trimmed = (rawArgs ?? '').trim();
  if (!trimmed) {
    return { args: {} };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { args: parsed as Record<string, unknown> };
    }
    const actualType = parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed;
    return {
      args: { _raw: rawArgs },
      parseError: `Tool arguments must be a JSON object, received ${actualType}.`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      args: { _raw: rawArgs },
      parseError: `Malformed tool arguments JSON: ${msg}`,
    };
  }
}

function isToolIdentifier(value: string): boolean {
  if (value.length < 2 || value.length > 80) return false;
  const first = value.charCodeAt(0);
  const startsAlpha = (first >= 65 && first <= 90) || (first >= 97 && first <= 122);
  if (!startsAlpha) return false;
  for (let i = 1; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    const ok =
      (c >= 65 && c <= 90) ||
      (c >= 97 && c <= 122) ||
      (c >= 48 && c <= 57) ||
      c === 95 || // _
      c === 45 || // -
      c === 46 || // .
      c === 58; // :
    if (!ok) return false;
  }
  return true;
}

function extractNameNear(text: string, fromIdx: number): string | undefined {
  const windowText = text.slice(fromIdx, Math.min(text.length, fromIdx + 240));
  const attrMatch = windowText.match(/\bname\s*=\s*["']([a-zA-Z][a-zA-Z0-9_.:-]{1,79})["']/);
  if (attrMatch) return attrMatch[1];
  const jsonNameMatch = windowText.match(
    /"(?:name|tool|tool_name|function)"\s*:\s*"([a-zA-Z][a-zA-Z0-9_.:-]{1,79})"/,
  );
  if (jsonNameMatch) return jsonNameMatch[1];
  const callColonMatch = windowText.match(/^\[call:([a-zA-Z][a-zA-Z0-9_.:-]{1,79})\{/i);
  if (callColonMatch) return callColonMatch[1];
  return undefined;
}

/**
 * Extracts balanced top-level `{ ... }` JSON object slices linearly in O(n).
 * Also returns the last unclosed `{` slice if it looks truncated.
 */
function scanJsonObjectCandidates(text: string): Array<{ slice: string; closed: boolean; start: number }> {
  const results: Array<{ slice: string; closed: boolean; start: number }> = [];
  let i = 0;
  while (i < text.length && results.length < 12) {
    const open = text.indexOf('{', i);
    if (open === -1) break;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let j = open; j < text.length; j += 1) {
      const ch = text[j];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          end = j + 1;
          break;
        }
      }
    }
    if (end !== -1) {
      results.push({ slice: text.slice(open, end), closed: true, start: open });
      i = end;
    } else {
      results.push({ slice: text.slice(open), closed: false, start: open });
      break;
    }
  }
  return results;
}

function inspectToolEnvelopeObject(
  obj: Record<string, unknown>,
  allowedToolNames?: ReadonlySet<string>,
  wholeResponseIsEnvelope = false,
): { toolName: string; argsKey: string } | null {
  const fnObj =
    obj.function && typeof obj.function === 'object' && !Array.isArray(obj.function)
      ? (obj.function as Record<string, unknown>)
      : null;
  const candidateObj = fnObj ?? obj;

  const rawName =
    typeof candidateObj.name === 'string'
      ? candidateObj.name.trim()
      : typeof candidateObj.tool === 'string'
        ? candidateObj.tool.trim()
        : typeof candidateObj.tool_name === 'string'
          ? candidateObj.tool_name.trim()
          : '';
  if (!rawName || !isToolIdentifier(rawName)) return null;

  const argsKey =
    'arguments' in candidateObj
      ? 'arguments'
      : 'parameters' in candidateObj
        ? 'parameters'
        : 'args' in candidateObj
          ? 'args'
          : 'input' in candidateObj
            ? 'input'
            : null;
  if (!argsKey) return null;

  const isAllowed = allowedToolNames ? allowedToolNames.has(rawName) : false;
  const looksLikeSnakeOrScopedTool = rawName.includes('_') || rawName.includes('__');
  if (isAllowed || (wholeResponseIsEnvelope && looksLikeSnakeOrScopedTool)) {
    return { toolName: rawName, argsKey };
  }
  return null;
}

/**
 * Strictly linear-time detector for models that emit raw-text tool-call markup
 * (e.g. `<tool_call>`, `[TOOL_CALL]`, `{"name":...,"arguments":...}`, or truncated
 * tool JSON) as plain assistant text instead of structured tool invocations (#109).
 */
export function detectMalformedRawTextToolCall(
  text: string,
  allowedToolNames?: ReadonlySet<string>,
): MalformedToolCallDetection | null {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();

  // 1. Explicit raw tool-call tag / delimiter markers
  const explicitMarkers: Array<{ needle: string; label: string }> = [
    { needle: '<tool_call', label: '<tool_call>' },
    { needle: '</tool_call>', label: '</tool_call>' },
    { needle: '<function_call', label: '<function_call>' },
    { needle: '</function_call>', label: '</function_call>' },
    { needle: '<|tool_call|>', label: '<|tool_call|>' },
    { needle: '<|call|>', label: '<|call|>' },
    { needle: '<|plugin|>', label: '<|plugin|>' },
    { needle: '[tool_call]', label: '[TOOL_CALL]' },
    { needle: '[tool_calls]', label: '[TOOL_CALLS]' },
    { needle: '<<tool_call>>', label: '<<TOOL_CALL>>' },
    { needle: '[call:', label: '[call:...]' },
  ];

  for (const marker of explicitMarkers) {
    const idx = lower.indexOf(marker.needle);
    if (idx !== -1) {
      // For `[call:` verify it's actually `[call:ident{`
      if (marker.needle === '[call:') {
        const sub = trimmed.slice(idx, Math.min(trimmed.length, idx + 120));
        if (!/^\[call:[a-zA-Z][a-zA-Z0-9_.:-]{1,79}\{/i.test(sub)) {
          continue;
        }
      }
      const suspectedToolName = extractNameNear(trimmed, idx);
      return {
        kind: 'raw_markup_tool_call',
        suspectedToolName,
        reason: `Model emitted raw-text tool-call markup (${marker.label})${suspectedToolName ? ` for "${suspectedToolName}"` : ''} instead of a structured tool invocation.`,
        snippet: trimmed.slice(idx, Math.min(trimmed.length, idx + 220)),
      };
    }
  }

  // XML `<invoke name="...">` tool-call markup
  const invokeIdx = lower.indexOf('<invoke');
  if (invokeIdx !== -1) {
    const gt = trimmed.indexOf('>', invokeIdx);
    const header = gt !== -1 ? trimmed.slice(invokeIdx, Math.min(gt + 1, invokeIdx + 200)) : trimmed.slice(invokeIdx, invokeIdx + 200);
    const nameMatch = header.match(/\bname\s*=\s*["']([a-zA-Z][a-zA-Z0-9_.:-]{1,79})["']/i);
    if (nameMatch) {
      const suspectedToolName = nameMatch[1];
      return {
        kind: 'raw_markup_tool_call',
        suspectedToolName,
        reason: `Model emitted raw-text <invoke name="${suspectedToolName}"> markup instead of a structured tool invocation.`,
        snippet: trimmed.slice(invokeIdx, Math.min(trimmed.length, invokeIdx + 220)),
      };
    }
  }

  // 2. Raw JSON tool-call envelopes (either bare JSON or fenced ```json blocks)
  // Strip optional single markdown fence wrapper to check if the whole reply is a raw JSON envelope.
  let unfenced = trimmed;
  if (unfenced.startsWith('```')) {
    const nl = unfenced.indexOf('\n');
    const closingFence = unfenced.lastIndexOf('```');
    if (nl !== -1 && closingFence > nl) {
      unfenced = unfenced.slice(nl + 1, closingFence).trim();
    } else if (nl !== -1) {
      unfenced = unfenced.slice(nl + 1).trim();
    }
  }

  const candidates = scanJsonObjectCandidates(trimmed);
  for (const cand of candidates) {
    const wholeResponseIsEnvelope =
      cand.slice.trim() === trimmed || cand.slice.trim() === unfenced;

    if (cand.closed) {
      try {
        const parsed: unknown = JSON.parse(cand.slice);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const hit = inspectToolEnvelopeObject(
            parsed as Record<string, unknown>,
            allowedToolNames,
            wholeResponseIsEnvelope,
          );
          if (hit) {
            return {
              kind: 'raw_json_tool_call',
              suspectedToolName: hit.toolName,
              reason: `Model emitted a raw JSON tool-call envelope for "${hit.toolName}" as plain text instead of invoking the tool.`,
              snippet: cand.slice.slice(0, 220),
            };
          }
        }
      } catch {
        // Check if this closed-braces block is a broken JSON tool-call envelope
        const nameMatch = cand.slice.match(
          /"(?:name|tool|tool_name|function)"\s*:\s*"([a-zA-Z][a-zA-Z0-9_.:-]{1,79})"/,
        );
        const hasArgsField = /"(?:arguments|parameters|args|input)"\s*:/.test(cand.slice);
        if (nameMatch && hasArgsField) {
          const toolName = nameMatch[1];
          const isAllowed = allowedToolNames ? allowedToolNames.has(toolName) : false;
          if (isAllowed || (wholeResponseIsEnvelope && toolName.includes('_'))) {
            return {
              kind: 'truncated_json_tool_call',
              suspectedToolName: toolName,
              reason: `Model emitted malformed JSON tool-call text for "${toolName}" instead of a structured tool invocation.`,
              snippet: cand.slice.slice(0, 220),
            };
          }
        }
      }
    } else {
      // Unclosed JSON object — detect truncated raw tool call like `{"name": "workspace_write_file", "arguments": {"path": ...`
      const nameMatch = cand.slice.match(
        /"(?:name|tool|tool_name|function)"\s*:\s*"([a-zA-Z][a-zA-Z0-9_.:-]{1,79})"/,
      );
      const hasArgsField = /"(?:arguments|parameters|args|input)"\s*:/.test(cand.slice);
      if (nameMatch && hasArgsField) {
        const toolName = nameMatch[1];
        const isAllowed = allowedToolNames ? allowedToolNames.has(toolName) : false;
        if (isAllowed || toolName.includes('_')) {
          return {
            kind: 'truncated_json_tool_call',
            suspectedToolName: toolName,
            reason: `Model emitted truncated/unclosed JSON tool-call text for "${toolName}" instead of a structured tool invocation.`,
            snippet: cand.slice.slice(0, 220),
          };
        }
      }
    }
  }

  return null;
}
