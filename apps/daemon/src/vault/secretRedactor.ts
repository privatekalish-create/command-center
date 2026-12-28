import { generateTotpWindow } from './totp.js';

const SENSITIVE_KEY_RE =
  /(password|passwd|secret|api[_-]?key|apikey|token|cookie|cvv|cvc|card[_-]?number|pan|totp|private[_-]?key|authorization)/i;

const PEM_BEGIN_PREFIX = '-----BEGIN ';
const PEM_END_PREFIX = '-----END ';
const PEM_KEY_SUFFIX = 'PRIVATE KEY-----';

function firstInvalidPemLabelIndex(s: string, start: number, end: number): number {
  for (let i = start; i < end; i += 1) {
    const code = s.charCodeAt(i);
    const isUpper = code >= 65 && code <= 90;
    const isDigit = code >= 48 && code <= 57;
    const isSpace = code === 32;
    if (!isUpper && !isDigit && !isSpace) return i;
  }
  return -1;
}

function findPemMarker(input: string, prefix: string, fromIndex: number): { start: number; end: number } | null {
  let pos = fromIndex;
  while (pos < input.length) {
    const start = input.indexOf(prefix, pos);
    if (start === -1) return null;
    const labelStart = start + prefix.length;
    const suffixIdx = input.indexOf(PEM_KEY_SUFFIX, labelStart);
    if (suffixIdx === -1) return null;
    const badIdx = firstInvalidPemLabelIndex(input, labelStart, suffixIdx);
    if (badIdx === -1) {
      return { start, end: suffixIdx + PEM_KEY_SUFFIX.length };
    }
    pos = badIdx;
  }
  return null;
}

function redactPemPrivateKeys(input: string): string {
  if (!input.includes(PEM_BEGIN_PREFIX)) return input;
  let result = '';
  let cursor = 0;
  while (cursor < input.length) {
    const begin = findPemMarker(input, PEM_BEGIN_PREFIX, cursor);
    if (!begin) {
      result += input.slice(cursor);
      break;
    }
    const end = findPemMarker(input, PEM_END_PREFIX, begin.end);
    if (!end) {
      result += input.slice(cursor);
      break;
    }
    result += input.slice(cursor, begin.start);
    result += '[REDACTED:PRIVATE_KEY]';
    cursor = end.end;
  }
  return result;
}

const AUTH_HEADER_RE =
  /(\bAuthorization\s*:\s*)(?:Bearer|Basic)\s+[^\s"',;]+/gi;

const STANDALONE_BEARER_RE =
  /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{12,}/gi;

const KNOWN_API_KEY_RE =
  /\b(?:sk-ant-[A-Za-z0-9_-]{12,}|sk-proj-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{20,}|xai-[0-9A-Za-z_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g;

const COOKIE_HEADER_RE =
  /(\b(?:Set-)?Cookie\s*:\s*)[^\r\n]+/gi;

const JSON_SENSITIVE_KV_RE =
  /("(?:password|passwd|secret|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|session[_-]?token|private[_-]?key|cookie|totp[_-]?seed|cvv|cvc)"\s*:\s*)"(?:\\.|[^"\\])*"/gi;

const ENV_SENSITIVE_KV_RE =
  /(\b[A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|API_KEY|APIKEY|ACCESS_TOKEN|REFRESH_TOKEN|AUTH_TOKEN|PRIVATE_KEY|CLIENT_SECRET|SESSION_TOKEN|COOKIE)\b\s*=\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s&;]+)/g;

/**
 * Pattern-based scrubber for secrets, tokens, cookies, API keys, private keys,
 * and sensitive .env/JSON assignments. Safe to call even without a Vault instance.
 */
export function redactSensitiveText(input: string): string {
  if (!input) return input;
  let out = redactPemPrivateKeys(input);
  out = out.replace(AUTH_HEADER_RE, '$1[REDACTED:TOKEN]');
  out = out.replace(STANDALONE_BEARER_RE, '$1 [REDACTED:TOKEN]');
  out = out.replace(KNOWN_API_KEY_RE, '[REDACTED:API_KEY]');
  out = out.replace(COOKIE_HEADER_RE, '$1[REDACTED:COOKIE]');
  out = out.replace(JSON_SENSITIVE_KV_RE, '$1"[REDACTED:SECRET]"');
  out = out.replace(ENV_SENSITIVE_KV_RE, '$1[REDACTED:SECRET]');
  return out;
}

/**
 * Recursively clones a JSON-compatible value while redacting sensitive keys
 * and scrubbing all string leaves through SecretRedactor + pattern scrubbers.
 */
export function redactSensitiveValue<T>(value: T, redactor?: SecretRedactor): T {
  const scrubString = (s: string): string =>
    redactor ? redactor.redact(s) : redactSensitiveText(s);

  const walk = (v: unknown, seen: WeakSet<object>): unknown => {
    if (typeof v === 'string') return scrubString(v);
    if (v === null || v === undefined || typeof v !== 'object') return v;
    if (seen.has(v as object)) return '[Circular]';
    seen.add(v as object);

    if (Array.isArray(v)) {
      return v.map((item) => walk(item, seen));
    }

    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(v as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(key) && val !== null && val !== undefined && typeof val !== 'boolean') {
        out[key] = '[REDACTED:SECRET]';
      } else {
        out[key] = walk(val, seen);
      }
    }
    return out;
  };

  return walk(value, new WeakSet()) as T;
}

/**
 * Defense-in-depth outbound secret scrubber.
 * Replaces any active Vault secret value, current/adjacent TOTP code, and
 * common secret/API-key/cookie/token/.env patterns before data is streamed or saved.
 */
export class SecretRedactor {
  private staticSecrets: string[] = [];
  private totpSeeds: string[] = [];

  updateSecrets(plainSecrets: string[], totpSeeds: string[]): void {
    const uniq = new Set<string>();
    for (const s of plainSecrets) {
      const trimmed = s.trim();
      if (trimmed.length >= 4) uniq.add(trimmed);
    }
    // Sort longest first so partial substrings don't leave tails behind.
    this.staticSecrets = Array.from(uniq).sort((a, b) => b.length - a.length);
    this.totpSeeds = totpSeeds.filter((t) => t.trim().length >= 8);
  }

  redact(input: string): string {
    if (!input) return input;
    let out = input;

    for (const secret of this.staticSecrets) {
      if (out.includes(secret)) {
        out = out.split(secret).join('[REDACTED:VAULT]');
      }
    }

    for (const seed of this.totpSeeds) {
      try {
        for (const code of generateTotpWindow(seed)) {
          if (out.includes(code)) {
            out = out.split(code).join('[REDACTED:TOTP]');
          }
        }
      } catch {
        // ignore invalid seed
      }
    }

    return redactSensitiveText(out);
  }

  clear(): void {
    this.staticSecrets = [];
    this.totpSeeds = [];
  }
}
