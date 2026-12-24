export interface Env {
  GITHUB_TOKEN?: string;
  GITHUB_REPO?: string;
  ALLOWED_ORIGINS?: string;
}

interface ReportPayload {
  reportId?: string;
  kind?: 'bug' | 'feature';
  title?: string;
  summary?: string;
  severity?: 'low' | 'medium' | 'high' | 'critical';
  component?: string | null;
  stepsToReproduce?: string | null;
  expectedBehavior?: string | null;
  actualBehavior?: string | null;
  proposedSolution?: string | null;
  appVersion?: string | null;
  diagnostics?: Record<string, unknown> | null;
}

const MAX_BODY_BYTES = 32 * 1024;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 15;
const REPO_RE = /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/;

const ipBuckets = new Map<string, number[]>();

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bxai-[A-Za-z0-9_-]{16,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g,
  /(Bearer\s+)[A-Za-z0-9._-]{16,}/gi,
];

function scrubSecrets(input: string): string {
  let out = input;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (m, prefix) => (prefix && m.startsWith(prefix) ? `${prefix}[REDACTED]` : '[REDACTED]'));
  }
  return out;
}

function cleanText(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return scrubSecrets(trimmed).slice(0, maxLen);
}

function corsHeaders(origin: string | null, allowed?: string): Record<string, string> {
  let allowOrigin = '*';
  if (allowed && allowed.trim() && origin) {
    const list = allowed.split(',').map((s) => s.trim());
    allowOrigin = list.includes(origin) ? origin : list[0] || '*';
  }
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const prev = (ipBuckets.get(ip) ?? []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
  if (prev.length >= RATE_LIMIT_MAX_REQUESTS) {
    ipBuckets.set(ip, prev);
    return true;
  }
  prev.push(now);
  ipBuckets.set(ip, prev);
  if (ipBuckets.size > 5000) {
    const oldestKey = ipBuckets.keys().next().value;
    if (oldestKey) ipBuckets.delete(oldestKey);
  }
  return false;
}

function formatIssueBody(p: ReportPayload): string {
  const kindLabel = p.kind === 'feature' ? 'Feature Request' : 'Bug Report';
  const title = cleanText(p.title, 200) ?? 'Untitled report';
  const summary = cleanText(p.summary, 4000) ?? '';
  const lines: string[] = [
    `## [${kindLabel}] ${title}`,
    '',
    `- **Report ID:** \`${cleanText(p.reportId, 80) ?? 'unknown'}\``,
    `- **Severity:** \`${p.severity ?? 'medium'}\``,
  ];
  const component = cleanText(p.component, 120);
  if (component) lines.push(`- **Component:** \`${component}\``);
  const appVer = cleanText(p.appVersion, 40);
  if (appVer) lines.push(`- **App Version:** \`${appVer}\``);
  lines.push('', '### Summary', '', summary);

  if (p.kind === 'feature') {
    const proposed = cleanText(p.proposedSolution, 4000);
    if (proposed) lines.push('', '### Proposed Solution', '', proposed);
  } else {
    const steps = cleanText(p.stepsToReproduce, 4000);
    const expected = cleanText(p.expectedBehavior, 2000);
    const actual = cleanText(p.actualBehavior, 2000);
    if (steps) lines.push('', '### Steps to Reproduce', '', steps);
    if (expected) lines.push('', '### Expected Behavior', '', expected);
    if (actual) lines.push('', '### Actual Behavior', '', actual);
  }

  if (p.diagnostics && typeof p.diagnostics === 'object') {
    const safeDiag = scrubSecrets(JSON.stringify(p.diagnostics, null, 2)).slice(0, 3000);
    lines.push('', '<details><summary>Sanitized Diagnostics</summary>', '', '```json', safeDiag, '```', '', '</details>');
  }

  lines.push('', '_Submitted via Command Center zero-setup feedback relay._');
  return lines.join('\n');
}

function json(data: unknown, status: number, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

async function readBodyBounded(request: Request, maxBytes: number): Promise<{ tooLarge: boolean; text: string }> {
  const clHeader = request.headers.get('Content-Length');
  if (clHeader) {
    const cl = Number(clHeader);
    if (Number.isFinite(cl) && cl > maxBytes) {
      return { tooLarge: true, text: '' };
    }
  }
  if (!request.body) {
    return { tooLarge: false, text: '' };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          return { tooLarge: true, text: '' };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return { tooLarge: false, text: new TextDecoder().decode(merged) };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const headers = corsHeaders(request.headers.get('Origin'), env.ALLOWED_ORIGINS);
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }

    if (url.pathname === '/health' && request.method === 'GET') {
      return json(
        {
          ok: true,
          service: 'command-center-feedback-relay',
          configured: Boolean(env.GITHUB_TOKEN?.trim() && env.GITHUB_REPO && REPO_RE.test(env.GITHUB_REPO)),
        },
        200,
        headers,
      );
    }

    if (url.pathname === '/report' && request.method === 'POST') {
      const ip = request.headers.get('CF-Connecting-IP') ?? request.headers.get('X-Forwarded-For') ?? 'unknown';
      if (isRateLimited(ip)) {
        console.log(JSON.stringify({ event: 'rate_limited', path: url.pathname }));
        return json({ error: 'Rate limit exceeded (max 15 reports/hour per IP).' }, 429, headers);
      }

      const bodyRead = await readBodyBounded(request, MAX_BODY_BYTES);
      if (bodyRead.tooLarge) {
        console.log(JSON.stringify({ event: 'payload_too_large', maxBytes: MAX_BODY_BYTES }));
        return json({ error: 'Payload too large (max 32 KB).' }, 413, headers);
      }

      let payload: ReportPayload;
      try {
        payload = JSON.parse(bodyRead.text) as ReportPayload;
      } catch {
        return json({ error: 'Invalid JSON payload.' }, 400, headers);
      }

      const title = cleanText(payload.title, 200);
      const summary = cleanText(payload.summary, 4000);
      if (!title || title.length < 3 || !summary || summary.length < 3) {
        return json({ error: 'title and summary (min 3 chars each) are required.' }, 400, headers);
      }

      const repo = env.GITHUB_REPO?.trim() ?? '';
      const token = env.GITHUB_TOKEN?.trim() ?? '';
      if (!token || !repo || !REPO_RE.test(repo)) {
        return json({ error: 'Relay is not configured with GITHUB_TOKEN and valid GITHUB_REPO.' }, 503, headers);
      }

      const kind = payload.kind === 'feature' ? 'feature' : 'bug';
      const issueTitle = `${kind === 'feature' ? '[Feature]' : '[Bug]'} ${title}`;
      const body = formatIssueBody({ ...payload, kind, title, summary });
      const label = kind === 'feature' ? 'enhancement' : 'bug';

      const ghRes = await fetch(`https://api.github.com/repos/${repo}/issues`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'User-Agent': 'command-center-feedback-relay/1.0',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        body: JSON.stringify({ title: issueTitle, body, labels: [label] }),
      });

      if (!ghRes.ok) {
        const errText = await ghRes.text().catch(() => '');
        console.error(JSON.stringify({ event: 'github_api_error', status: ghRes.status, kind }));
        return json(
          { error: `GitHub API returned HTTP ${ghRes.status}: ${errText.slice(0, 200) || ghRes.statusText}` },
          502,
          headers,
        );
      }

      const created = (await ghRes.json()) as { html_url?: string; number?: number };
      if (!created.html_url) {
        console.error(JSON.stringify({ event: 'github_missing_url', kind }));
        return json({ error: 'GitHub API did not return html_url.' }, 502, headers);
      }

      console.log(
        JSON.stringify({
          event: 'report_created',
          kind,
          severity: payload.severity ?? 'medium',
          issueNumber: typeof created.number === 'number' ? created.number : null,
        }),
      );

      return json(
        {
          ok: true,
          issueUrl: created.html_url,
          issueNumber: typeof created.number === 'number' ? created.number : null,
        },
        201,
        headers,
      );
    }

    return json({ error: 'Not found' }, 404, headers);
  },
};
