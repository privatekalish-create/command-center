import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import {
  APP_VERSION,
  DEFAULT_FEEDBACK_RELAY_URL,
  type AgentRecord,
  type FeedbackDiagnostics,
  type FeedbackReportRecord,
} from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';
import type { ContainerDesktopRuntime } from '../env/containerDesktopRuntime.js';
import type { SandboxRegistry } from '../env/sandboxRegistry.js';
import { redactSensitiveText, type SecretRedactor } from '../vault/secretRedactor.js';
import type { VaultService } from '../vault/vaultService.js';

const execFileAsync = promisify(execFile);

const REPO_RE = /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/;
const REPO_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;
const GITHUB_API_ORIGIN = 'https://api.github.com';
const SAFE_RELAY_PATH_SEGMENT_RE = /^[a-zA-Z0-9._~-]+$/;

export type FeedbackSubmitTransport = 'relay' | 'vault_api' | 'gh_cli' | 'env_api';

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
}

function isPrivateOrDisallowedIpv4(host: string): boolean {
  // Reject integer / hex / octal shorthand IPv4 notations (e.g. 2130706433, 0x7f000001, 0177.0.0.1)
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return true;
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  if (!parts.every((p) => /^\d{1,3}$/.test(p))) return false;
  if (parts.some((p) => p.length > 1 && p.startsWith('0'))) return true;
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = nums;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / Tailscale
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isDisallowedSsrfHostname(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata' ||
    host === 'instance-data'
  ) {
    return true;
  }
  if (host.includes(':')) {
    // Reject all IPv6 literals (loopback ::1, ULA fc00::/7, link-local fe80::/10, IPv4-mapped ::ffff:)
    return true;
  }
  if (isPrivateOrDisallowedIpv4(host)) return true;
  return false;
}

function parseValidatedPathSegments(pathname: string): string[] | null {
  const trimmed = stripTrailingSlashes(pathname);
  if (!trimmed || trimmed === '/') return [];
  const rawSegments = trimmed.split('/').filter((seg) => seg.length > 0);
  const encoded: string[] = [];
  for (const seg of rawSegments) {
    if (seg === '.' || seg === '..' || !SAFE_RELAY_PATH_SEGMENT_RE.test(seg)) {
      return null;
    }
    encoded.push(encodeURIComponent(seg));
  }
  return encoded;
}

export function validateFeedbackRelayUrl(
  raw: string | null | undefined,
): { valid: true; url: string; origin: string; pathSegments: string[] } | { valid: false; error: string } {
  const cleaned = stripTrailingSlashes((raw ?? '').trim());
  if (!cleaned) {
    return { valid: false, error: 'Feedback relay URL is empty.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return { valid: false, error: 'Feedback relay URL is not a valid URL.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: 'Feedback relay URL must not contain embedded credentials.' };
  }
  if (parsed.search || parsed.hash) {
    return { valid: false, error: 'Feedback relay URL must not contain query parameters or fragments.' };
  }
  if (parsed.protocol !== 'https:') {
    return { valid: false, error: 'Feedback relay URL must use https:// protocol.' };
  }
  if (isDisallowedSsrfHostname(parsed.hostname)) {
    return {
      valid: false,
      error: 'Feedback relay URL must target a public HTTPS host (loopback, private, link-local, and metadata hosts are rejected).',
    };
  }
  const pathSegments = parseValidatedPathSegments(parsed.pathname);
  if (pathSegments === null) {
    return { valid: false, error: 'Feedback relay URL contains invalid path segments.' };
  }
  const pathSuffix = pathSegments.length > 0 ? `/${pathSegments.join('/')}` : '';
  return {
    valid: true,
    url: `${parsed.origin}${pathSuffix}`,
    origin: parsed.origin,
    pathSegments,
  };
}

function parseLoopbackTestRelayPort(raw: string | null | undefined): number | null {
  if (process.env.CC_ALLOW_LOCAL_FEEDBACK_RELAY !== '1') return null;
  const cleaned = stripTrailingSlashes((raw ?? '').trim());
  if (!cleaned) return null;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1') return null;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    if (parsed.pathname !== '/' && parsed.pathname !== '') return null;
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return port;
  } catch {
    return null;
  }
}

function buildValidatedRelayReportUrl(
  store: CommandCenterStore,
  override?: string | null,
): URL | null {
  const configuredStoreRaw = (store.getGlobalSettings().advanced.feedbackRelayUrl ?? '').trim();
  const configuredEnvRaw = (process.env.CC_FEEDBACK_RELAY_URL ?? '').trim();

  // If a caller supplied an override, it is ONLY accepted if it matches the built-in default
  // or an already-validated configured relay URL (prevents arbitrary per-request SSRF).
  if (override && override.trim()) {
    const ovCheck = validateFeedbackRelayUrl(override);
    if (!ovCheck.valid) {
      throw new Error(ovCheck.error);
    }
    const allowedUrls = new Set<string>();
    if (!configuredStoreRaw && !configuredEnvRaw) {
      const defCheck = validateFeedbackRelayUrl(DEFAULT_FEEDBACK_RELAY_URL);
      if (defCheck.valid) allowedUrls.add(defCheck.url);
    }
    for (const c of [configuredStoreRaw, configuredEnvRaw]) {
      if (!c) continue;
      const checked = validateFeedbackRelayUrl(c);
      if (checked.valid) allowedUrls.add(checked.url);
    }
    if (!allowedUrls.has(ovCheck.url)) {
      throw new Error(
        'Arbitrary per-request Feedback Relay URLs are not allowed. Configure a validated HTTPS relay URL in Global Settings > Advanced.',
      );
    }
  }

  // Fail closed: when an explicit feedbackRelayUrl is configured in settings or env and fails
  // SSRF validation, throw immediately — NEVER silently fall back to DEFAULT_FEEDBACK_RELAY_URL!
  for (const raw of [configuredStoreRaw, configuredEnvRaw]) {
    if (!raw) continue;
    const loopbackPort = parseLoopbackTestRelayPort(raw);
    if (loopbackPort !== null) {
      return new URL('/report', `http://127.0.0.1:${loopbackPort}`);
    }
    const checked = validateFeedbackRelayUrl(raw);
    if (!checked.valid) {
      throw new Error(checked.error);
    }
    if (checked.url === stripTrailingSlashes(DEFAULT_FEEDBACK_RELAY_URL)) {
      return new URL('/report', DEFAULT_FEEDBACK_RELAY_URL);
    }
    const reportPath =
      checked.pathSegments.length > 0
        ? `/${checked.pathSegments.join('/')}/report`
        : '/report';
    return new URL(reportPath, checked.origin);
  }

  const defaultCheck = validateFeedbackRelayUrl(DEFAULT_FEEDBACK_RELAY_URL);
  if (defaultCheck.valid) {
    return new URL('/report', DEFAULT_FEEDBACK_RELAY_URL);
  }
  return null;
}

export function normalizeGithubRepo(raw: string | null | undefined): string {
  if (!raw) return '';
  let cleaned = raw.trim();
  const lower = cleaned.toLowerCase();
  if (lower.startsWith('https://github.com/')) {
    cleaned = cleaned.slice('https://github.com/'.length);
  } else if (lower.startsWith('http://github.com/')) {
    cleaned = cleaned.slice('http://github.com/'.length);
  }
  cleaned = stripTrailingSlashes(cleaned);
  if (cleaned.toLowerCase().endsWith('.git')) {
    cleaned = cleaned.slice(0, -4);
  }
  return stripTrailingSlashes(cleaned);
}

export function resolveEffectiveRelayUrl(
  store: CommandCenterStore,
  override?: string | null,
): string {
  const configuredStoreRaw = (store.getGlobalSettings().advanced.feedbackRelayUrl ?? '').trim();
  const configuredEnvRaw = (process.env.CC_FEEDBACK_RELAY_URL ?? '').trim();

  if (override && override.trim()) {
    const ovCheck = validateFeedbackRelayUrl(override);
    if (ovCheck.valid) {
      if (!configuredStoreRaw && !configuredEnvRaw) {
        const defCheck = validateFeedbackRelayUrl(DEFAULT_FEEDBACK_RELAY_URL);
        if (defCheck.valid && ovCheck.url === defCheck.url) {
          return defCheck.url;
        }
      }
      for (const c of [configuredStoreRaw, configuredEnvRaw]) {
        if (!c) continue;
        const checked = validateFeedbackRelayUrl(c);
        if (checked.valid && checked.url === ovCheck.url) {
          return checked.url;
        }
      }
    }
    return '';
  }

  // Fail closed: if an explicit relay URL is configured and rejected by validation,
  // return '' instead of falling back to DEFAULT_FEEDBACK_RELAY_URL.
  for (const raw of [configuredStoreRaw, configuredEnvRaw]) {
    if (!raw) continue;
    const loopbackPort = parseLoopbackTestRelayPort(raw);
    if (loopbackPort !== null) {
      return `http://127.0.0.1:${loopbackPort}`;
    }
    const checked = validateFeedbackRelayUrl(raw);
    if (checked.valid) {
      return checked.url;
    }
    return '';
  }

  const defCheck = validateFeedbackRelayUrl(DEFAULT_FEEDBACK_RELAY_URL);
  return defCheck.valid ? defCheck.url : '';
}

export function sanitizeFeedbackField(
  value: string | null | undefined,
  redactor?: SecretRedactor,
): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const scrubbed = redactor ? redactor.redact(trimmed) : redactSensitiveText(trimmed);
  return redactSensitiveText(scrubbed);
}

export async function collectSanitizedDiagnostics(params: {
  agent?: AgentRecord | null;
  sandboxRegistry?: SandboxRegistry;
  desktopRuntime?: ContainerDesktopRuntime;
}): Promise<FeedbackDiagnostics> {
  const diag: FeedbackDiagnostics = {
    appVersion: APP_VERSION,
    platform: process.platform,
    arch: process.arch,
    agentEnvMode: params.agent?.environment?.mode ?? null,
    providerId: params.agent?.primaryProviderId ?? null,
    modelId: params.agent?.modelOverride ?? null,
    capturedAt: new Date().toISOString(),
  };

  if (params.sandboxRegistry) {
    try {
      const snap = await params.sandboxRegistry.getSnapshot();
      diag.activeTier1ProviderId = snap.activeTier1ProviderId;
      diag.activeTier2ProviderId = snap.activeTier2ProviderId;
    } catch {
      // ignore non-critical diagnostic failure
    }
  }

  if (params.desktopRuntime) {
    try {
      const health = await params.desktopRuntime.getEngineHealth();
      diag.engineKind = health.engineKind ?? null;
      diag.engineName = health.engineName ?? null;
      diag.engineAvailable = health.available;
      diag.engineInstalled = health.engineInstalled ?? null;
    } catch {
      // ignore non-critical diagnostic failure
    }
  }

  return diag;
}

export function formatFeedbackMarkdown(report: FeedbackReportRecord): string {
  const kindLabel = report.kind === 'bug' ? 'Bug Report' : 'Feature Request';
  const lines: string[] = [
    `## [${kindLabel}] ${report.title}`,
    '',
    `- **ID:** \`${report.id}\``,
    `- **Kind:** \`${report.kind}\``,
    `- **Severity:** \`${report.severity}\``,
    `- **Status:** \`${report.status}\``,
  ];
  if (report.component) lines.push(`- **Component:** \`${report.component}\``);
  if (report.agentName) lines.push(`- **Reported By:** ${report.agentName} (\`${report.source}\`)`);
  else lines.push(`- **Reported By:** \`${report.source}\``);
  lines.push(`- **Created:** ${report.createdAt}`);
  lines.push('', '### Summary', '', report.summary);

  if (report.kind === 'bug') {
    if (report.stepsToReproduce) {
      lines.push('', '### Steps to Reproduce', '', report.stepsToReproduce);
    }
    if (report.expectedBehavior) {
      lines.push('', '### Expected Behavior', '', report.expectedBehavior);
    }
    if (report.actualBehavior) {
      lines.push('', '### Actual Behavior', '', report.actualBehavior);
    }
  } else if (report.proposedSolution) {
    lines.push('', '### Proposed Solution', '', report.proposedSolution);
  }

  if (report.diagnostics) {
    const d = report.diagnostics;
    const diagLines = [
      `- App Version: ${d.appVersion}`,
      `- Platform: ${d.platform} (${d.arch})`,
    ];
    if (d.agentEnvMode) diagLines.push(`- Agent Env Mode: ${d.agentEnvMode}`);
    if (d.providerId) diagLines.push(`- Provider: ${d.providerId}`);
    if (d.modelId) diagLines.push(`- Model: ${d.modelId}`);
    if (d.activeTier1ProviderId) diagLines.push(`- Active Tier 1: ${d.activeTier1ProviderId}`);
    if (d.activeTier2ProviderId) diagLines.push(`- Active Tier 2: ${d.activeTier2ProviderId}`);
    if (d.engineKind || d.engineName) {
      diagLines.push(
        `- OCI Engine: ${d.engineName ?? d.engineKind} (installed=${String(d.engineInstalled ?? 'unknown')}, available=${String(d.engineAvailable ?? 'unknown')})`,
      );
    }
    diagLines.push(`- Captured: ${d.capturedAt}`);
    lines.push('', '<details><summary>Sanitized Diagnostics</summary>', '', ...diagLines, '', '</details>');
  }

  return lines.join('\n');
}

export function buildPrefilledGitHubIssueUrl(
  report: FeedbackReportRecord,
  repo: string | null | undefined,
): string | null {
  const targetRepo = normalizeGithubRepo(repo);
  if (!targetRepo || !REPO_RE.test(targetRepo)) return null;
  const prefix = report.kind === 'bug' ? '[Bug]' : '[Feature]';
  const title = `${prefix} ${report.title}`.slice(0, 200);
  const body = formatFeedbackMarkdown(report).slice(0, 4000);
  const label = report.kind === 'bug' ? 'bug' : 'enhancement';
  const params = new URLSearchParams({ title, body, labels: label });
  return `https://github.com/${targetRepo}/issues/new?${params.toString()}`;
}

function parseValidatedRepoParts(targetRepo: string): { owner: string; repo: string } {
  const parts = targetRepo.split('/');
  if (parts.length !== 2) {
    throw new Error(`Invalid GitHub repository format: "${targetRepo}"`);
  }
  const [owner, repo] = parts;
  if (
    !owner ||
    !repo ||
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..' ||
    !REPO_SEGMENT_RE.test(owner) ||
    !REPO_SEGMENT_RE.test(repo)
  ) {
    throw new Error(`Invalid GitHub repository owner/name: "${targetRepo}"`);
  }
  return { owner, repo };
}

function buildGithubIssuesEndpoint(targetRepo: string, customApiBase?: string): URL {
  const { owner, repo } = parseValidatedRepoParts(targetRepo);
  const pathStr = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`;
  const rawBase = stripTrailingSlashes((customApiBase ?? '').trim());
  if (!rawBase || rawBase === GITHUB_API_ORIGIN) {
    return new URL(pathStr, GITHUB_API_ORIGIN);
  }
  const loopbackPort = parseLoopbackTestRelayPort(rawBase);
  if (loopbackPort !== null) {
    return new URL(pathStr, `http://127.0.0.1:${loopbackPort}`);
  }
  throw new Error('GitHub API base URL must be https://api.github.com.');
}

async function postIssueViaRestApi(params: {
  apiBase: string;
  targetRepo: string;
  token: string;
  title: string;
  body: string;
  label: string;
}): Promise<{ issueUrl: string; issueNumber: number | null }> {
  const endpoint = buildGithubIssuesEndpoint(params.targetRepo, params.apiBase);
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify({
      title: params.title,
      body: params.body,
      labels: [params.label],
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`GitHub API error (HTTP ${res.status}): ${txt.slice(0, 240) || res.statusText}`);
  }
  const data = (await res.json()) as { html_url?: string; number?: number };
  if (!data.html_url) {
    throw new Error('GitHub API succeeded without returning an issue URL.');
  }
  return {
    issueUrl: data.html_url,
    issueNumber: typeof data.number === 'number' ? data.number : null,
  };
}

function resolveGhBinary(): string {
  if (process.platform === 'win32') {
    const standard = 'C:\\Program Files\\GitHub CLI\\gh.exe';
    if (fs.existsSync(standard)) return standard;
  }
  return 'gh';
}

export async function submitFeedbackToGitHub(params: {
  report: FeedbackReportRecord;
  repo?: string | null;
  relayUrl?: string | null;
  store: CommandCenterStore;
  vaultService?: VaultService;
  apiBaseUrl?: string;
}): Promise<{
  report: FeedbackReportRecord;
  issueUrl: string;
  issueNumber: number | null;
  transport: FeedbackSubmitTransport;
}> {
  const adv = params.store.getGlobalSettings().advanced;
  const relayEndpoint = !params.apiBaseUrl
    ? buildValidatedRelayReportUrl(params.store, params.relayUrl)
    : null;
  const targetRepo = normalizeGithubRepo(params.repo || adv.feedbackGithubRepo);

  // Path 0: Zero-Setup Serverless Relay (highest priority — testers need no GitHub login/token)
  if (relayEndpoint) {
    const relayRes = await fetch(relayEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reportId: params.report.id,
        kind: params.report.kind,
        title: params.report.title,
        summary: params.report.summary,
        severity: params.report.severity,
        component: params.report.component,
        stepsToReproduce: params.report.stepsToReproduce,
        expectedBehavior: params.report.expectedBehavior,
        actualBehavior: params.report.actualBehavior,
        proposedSolution: params.report.proposedSolution,
        appVersion: params.report.diagnostics?.appVersion ?? APP_VERSION,
        diagnostics: params.report.diagnostics,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!relayRes.ok) {
      const txt = await relayRes.text().catch(() => '');
      throw new Error(`Feedback relay error (HTTP ${relayRes.status}): ${txt.slice(0, 220) || relayRes.statusText}`);
    }
    const relayData = (await relayRes.json()) as { issueUrl?: string; issueNumber?: number | null };
    if (!relayData.issueUrl) {
      throw new Error('Feedback relay succeeded without returning an issueUrl.');
    }
    const issueNumber = typeof relayData.issueNumber === 'number' ? relayData.issueNumber : null;
    const updated = params.store.updateFeedbackReport(params.report.id, {
      githubIssueUrl: relayData.issueUrl,
      githubIssueNumber: issueNumber,
    });
    if (!updated) {
      throw new Error('Feedback report was deleted while submitting through relay.');
    }
    return { report: updated, issueUrl: relayData.issueUrl, issueNumber, transport: 'relay' };
  }

  if (!targetRepo || !REPO_RE.test(targetRepo)) {
    throw new Error(
      'No Feedback Relay URL or valid GitHub repository configured. Set "Feedback Relay URL" (zero-setup for testers) or "Feedback GitHub Repository" (owner/repo) in Global Settings > Advanced.',
    );
  }

  const titlePrefix = params.report.kind === 'bug' ? '[Bug]' : '[Feature]';
  const issueTitle = `${titlePrefix} ${params.report.title}`;
  const body = formatFeedbackMarkdown(params.report);
  const label = params.report.kind === 'bug' ? 'bug' : 'enhancement';
  const apiBase = stripTrailingSlashes(
    params.apiBaseUrl || process.env.CC_GITHUB_API_BASE || GITHUB_API_ORIGIN,
  );

  let issueUrl: string | null = null;
  let issueNumber: number | null = null;
  let transport: FeedbackSubmitTransport = 'env_api';

  // Path 1: Encrypted Vault GitHub token (never logged)
  const vaultHandle = adv.feedbackGithubVaultHandle?.trim() ?? '';
  if (vaultHandle && params.vaultService) {
    const vaultToken = params.vaultService.resolveInternalSecret(vaultHandle);
    if (!vaultToken) {
      throw new Error(`Vault handle "${vaultHandle}" was not found or has no secret token stored.`);
    }
    const created = await postIssueViaRestApi({
      apiBase,
      targetRepo,
      token: vaultToken,
      title: issueTitle,
      body,
      label,
    });
    issueUrl = created.issueUrl;
    issueNumber = created.issueNumber;
    transport = 'vault_api';
  }

  // Path 2: Official GitHub CLI (`gh`) if installed & authenticated (skipped when targeting a custom test API base)
  if (!issueUrl && !params.apiBaseUrl && !process.env.CC_GITHUB_API_BASE) {
    const ghBin = resolveGhBinary();
    try {
      const createArgs = [
        'issue',
        'create',
        '-R',
        targetRepo,
        '--title',
        issueTitle,
        '--body',
        body,
      ];
      let stdout = '';
      try {
        const res = await execFileAsync(ghBin, [...createArgs, '--label', label], {
          encoding: 'utf-8',
          timeout: 20_000,
          windowsHide: true,
        });
        stdout = res.stdout;
      } catch {
        const res = await execFileAsync(ghBin, createArgs, {
          encoding: 'utf-8',
          timeout: 20_000,
          windowsHide: true,
        });
        stdout = res.stdout;
      }
      const urlMatch = stdout.match(/https:\/\/github\.com\/[^\s]+\/issues\/(\d+)/i);
      if (urlMatch) {
        issueUrl = urlMatch[0];
        issueNumber = Number(urlMatch[1]);
        transport = 'gh_cli';
      }
    } catch {
      // Fall through to official REST API with GITHUB_TOKEN env var
    }
  }

  // Path 3: Official GitHub REST API via GITHUB_TOKEN env var
  if (!issueUrl) {
    const token = process.env.GITHUB_TOKEN?.trim() || '';
    if (!token) {
      throw new Error(
        'Could not create GitHub issue automatically. Set a Feedback Relay URL (zero-setup for testers), add a GitHub Token Vault handle, log in with `gh`, or set GITHUB_TOKEN.',
      );
    }
    const created = await postIssueViaRestApi({
      apiBase,
      targetRepo,
      token,
      title: issueTitle,
      body,
      label,
    });
    issueUrl = created.issueUrl;
    issueNumber = created.issueNumber;
    transport = 'env_api';
  }

  const updated = params.store.updateFeedbackReport(params.report.id, {
    githubIssueUrl: issueUrl,
    githubIssueNumber: issueNumber,
  });
  if (!updated) {
    throw new Error('Feedback report was deleted while submitting to GitHub.');
  }
  return { report: updated, issueUrl, issueNumber, transport };
}
