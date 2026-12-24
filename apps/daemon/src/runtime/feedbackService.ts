import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import {
  APP_VERSION,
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
      const health = await params.desktopRuntime.getDockerHealth();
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
  store: CommandCenterStore;
  vaultService?: VaultService;
  apiBaseUrl?: string;
}): Promise<{ report: FeedbackReportRecord; issueUrl: string; issueNumber: number | null }> {
  const adv = params.store.getGlobalSettings().advanced;
  const configured = adv.feedbackGithubRepo?.trim() ?? '';
  const targetRepo = (params.repo?.trim() || configured)
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');
  if (!targetRepo || !REPO_RE.test(targetRepo)) {
    throw new Error(
      'No valid GitHub repository configured. Set "Feedback GitHub Repository" (owner/repo) in Global Settings > Advanced or enter one directly.',
    );
  }

  const titlePrefix = params.report.kind === 'bug' ? '[Bug]' : '[Feature]';
  const issueTitle = `${titlePrefix} ${params.report.title}`;
  const body = formatFeedbackMarkdown(params.report);
  const label = params.report.kind === 'bug' ? 'bug' : 'enhancement';
  const apiBase = (params.apiBaseUrl || process.env.CC_GITHUB_API_BASE || 'https://api.github.com').replace(/\/+$/, '');

  let issueUrl: string | null = null;
  let issueNumber: number | null = null;

  // Path 1: Encrypted Vault GitHub token (preferred when explicitly configured; never logged)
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
        'Could not create GitHub issue automatically. Configure a GitHub Token Vault handle in Global Settings > Advanced, log in with the official `gh` CLI, or set GITHUB_TOKEN.',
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
  }

  const updated = params.store.updateFeedbackReport(params.report.id, {
    githubIssueUrl: issueUrl,
    githubIssueNumber: issueNumber,
  });
  if (!updated) {
    throw new Error('Feedback report was deleted while submitting to GitHub.');
  }
  return { report: updated, issueUrl, issueNumber };
}
