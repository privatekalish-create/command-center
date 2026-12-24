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

export type FeedbackSubmitTransport = 'relay' | 'vault_api' | 'gh_cli' | 'env_api';

export function normalizeGithubRepo(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');
}

export function resolveEffectiveRelayUrl(
  store: CommandCenterStore,
  override?: string | null,
): string {
  const candidates = [
    override,
    store.getGlobalSettings().advanced.feedbackRelayUrl,
    process.env.CC_FEEDBACK_RELAY_URL,
    DEFAULT_FEEDBACK_RELAY_URL,
  ];
  for (const raw of candidates) {
    const cleaned = (raw ?? '').trim().replace(/\/+$/, '');
    if (cleaned && /^https?:\/\/.+/i.test(cleaned)) {
      return cleaned;
    }
  }
  return '';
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
      diag.activeTier3ProviderId = snap.activeTier3ProviderId;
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
    if (d.activeTier3ProviderId) diagLines.push(`- Active Tier 3: ${d.activeTier3ProviderId}`);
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

async function postIssueViaRestApi(params: {
  apiBase: string;
  targetRepo: string;
  token: string;
  title: string;
  body: string;
  label: string;
}): Promise<{ issueUrl: string; issueNumber: number | null }> {
  const res = await fetch(`${params.apiBase}/repos/${params.targetRepo}/issues`, {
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
  const effectiveRelay = resolveEffectiveRelayUrl(params.store, params.relayUrl);
  const targetRepo = normalizeGithubRepo(params.repo || adv.feedbackGithubRepo);

  // Path 0: Zero-Setup Serverless Relay (highest priority — testers need no GitHub login/token)
  if (effectiveRelay && !params.apiBaseUrl) {
    const relayRes = await fetch(`${effectiveRelay}/report`, {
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
  const apiBase = (params.apiBaseUrl || process.env.CC_GITHUB_API_BASE || 'https://api.github.com').replace(/\/+$/, '');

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
