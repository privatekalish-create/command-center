import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentRecord,
  DesktopContainerState,
  DockerHealthStatus,
  FeedbackReportRecord,
  SseEvent,
} from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import type { OciEngineKind, OciEngineTransport } from '../env/ociTransport.js';
import { evaluateToolCall } from '../safety/policyEngine.js';

function pass(label: string, detail?: string): void {
  console.log(`[PASS] ${label}${detail ? ` — ${detail}` : ''}`);
}

function makeMockTransport(opts: {
  engineKind: OciEngineKind;
  displayName: string;
  endpoint: string;
  installed: boolean;
  online: boolean;
  version: string;
  canStart?: boolean;
}): OciEngineTransport & { startCalls: number; setOnline(v: boolean): void } {
  let isOnline = opts.online;
  const mock = {
    engineKind: opts.engineKind,
    displayName: opts.displayName,
    endpoint: opts.endpoint,
    startCalls: 0,
    setOnline(v: boolean) {
      isOnline = v;
    },
    async ping() {
      return isOnline;
    },
    isInstalled() {
      return opts.installed;
    },
    ...(opts.canStart
      ? {
          async startEngine() {
            mock.startCalls += 1;
            setTimeout(() => {
              isOnline = true;
            }, 60);
            return { started: true };
          },
        }
      : {}),
    async getVersion() {
      return isOnline ? { version: opts.version, apiVersion: '1.45' } : null;
    },
    async inspectImage() {
      return null;
    },
    async buildImage() {
      return { exitCode: isOnline ? 0 : 1, error: isOnline ? undefined : 'offline' };
    },
    async listContainers() {
      return [];
    },
    async inspectContainer() {
      return null;
    },
    async createContainer() {
      throw new Error('not implemented in mock');
    },
    async startContainer() {},
    async stopContainer() {},
    async removeContainer() {},
    async execCommand() {
      return { exitCode: 0, stdout: '', stderr: '', killed: false };
    },
    async killExec() {},
    async checkWslStatus() {
      return { installed: null, version: null, distros: [] };
    },
    getVncProxyTarget() {
      return null;
    },
  };
  return mock;
}

async function main(): Promise<void> {
  const tmpRoots: string[] = [];
  const mkTmp = (prefix: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tmpRoots.push(dir);
    return dir;
  };

  try {
    // ── Check 1: Podman not installed + Docker installed & stopped
    const podman1 = makeMockTransport({
      engineKind: 'oci-podman',
      displayName: 'Podman',
      endpoint: '//./pipe/podman-machine-default',
      installed: false,
      online: false,
      version: '5.3.0',
      canStart: true,
    });
    const docker1 = makeMockTransport({
      engineKind: 'oci-docker',
      displayName: 'Docker Engine',
      endpoint: '//./pipe/docker_engine',
      installed: true,
      online: false,
      version: '29.10.2',
      canStart: true,
    });
    const daemon1 = await createDaemonApp({
      dataDir: mkTmp('cc-fbo-1-'),
      port: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      healthCheckIntervalMs: 0,
      ociTransports: { 'oci-podman': podman1, 'oci-docker': docker1 },
    });
    try {
      const health = (await (await fetch(`${daemon1.url}/api/desktops/health`)).json()) as DockerHealthStatus;
      assert.equal(health.available, false);
      assert.equal(health.engineKind, 'oci-docker');
      assert.equal(health.engineName, 'Docker Engine');
      assert.equal(health.engineInstalled, true);
      assert.ok(health.error?.includes('Docker Engine'));
      assert.ok(!health.error?.includes('Podman appears to be stopped'));

      const agRes = await fetch(`${daemon1.url}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Iso Docker Fallback',
          division: 'Ops',
          role: 'Tester',
          approvalMode: 'smart_auto',
          environment: { mode: 'isolated_desktop' },
        }),
      });
      assert.equal(agRes.status, 201);
      const { agent } = (await agRes.json()) as { agent: AgentRecord };

      const wakeRes = await fetch(`${daemon1.url}/api/desktops/${agent.id}/wake`, { method: 'POST' });
      assert.equal(wakeRes.status, 503);
      const wakeState = (await (await fetch(`${daemon1.url}/api/desktops/${agent.id}`)).json()) as {
        desktop: DesktopContainerState;
      };
      assert.equal(wakeState.desktop.status, 'engine_offline');
      assert.ok(wakeState.desktop.lastError?.includes('Docker Engine'));
      assert.ok(wakeState.desktop.lastError?.includes('installed but stopped'));

      const startOutcome = await daemon1.toolRegistry.executeToolCall({
        agent,
        jobId: 'job-start-1',
        channelId: agent.dmChannelId ?? 'ch-none',
        callId: 'call-start-1',
        qualifiedName: 'desktop_start_engine',
        args: { waitForReady: true, timeoutMs: 5000 },
        turnTainted: false,
        signal: new AbortController().signal,
      });
      const startJson = JSON.parse(startOutcome.output) as {
        ok: boolean;
        engineKind: string;
        engineName: string;
        engineInstalled: boolean;
        engineVersion: string | null;
        dockerVersion: string | null;
      };
      assert.equal(startJson.ok, true, `Expected desktop_start_engine ok=true, got: ${startOutcome.output}`);
      assert.equal(startJson.engineKind, 'oci-docker');
      assert.equal(startJson.engineName, 'Docker Engine');
      assert.equal(startJson.engineInstalled, true);
      assert.equal(startJson.engineVersion, '29.10.2');
      assert.equal(startJson.dockerVersion, '29.10.2');
      assert.equal(docker1.startCalls, 1);
      assert.equal(podman1.startCalls, 0);
      pass('1. Docker installed fallback when Podman absent', 'names Docker Engine, status=engine_offline, starts oci-docker cleanly');
    } finally {
      await daemon1.close();
    }

    // ── Check 2: Neither Podman nor Docker installed
    const podman2 = makeMockTransport({
      engineKind: 'oci-podman',
      displayName: 'Podman',
      endpoint: '//./pipe/podman-machine-default',
      installed: false,
      online: false,
      version: '5.3.0',
      canStart: true,
    });
    const docker2 = makeMockTransport({
      engineKind: 'oci-docker',
      displayName: 'Docker Engine',
      endpoint: '//./pipe/docker_engine',
      installed: false,
      online: false,
      version: '29.10.2',
      canStart: true,
    });
    const daemon2 = await createDaemonApp({
      dataDir: mkTmp('cc-fbo-2-'),
      port: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      healthCheckIntervalMs: 0,
      ociTransports: { 'oci-podman': podman2, 'oci-docker': docker2 },
    });
    try {
      const agRes = await fetch(`${daemon2.url}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Iso No Engine',
          division: 'Ops',
          role: 'Tester',
          approvalMode: 'smart_auto',
          environment: { mode: 'isolated_desktop' },
        }),
      });
      const { agent } = (await agRes.json()) as { agent: AgentRecord };
      await fetch(`${daemon2.url}/api/desktops/${agent.id}/wake`, { method: 'POST' });

      const wakeState = (await (await fetch(`${daemon2.url}/api/desktops/${agent.id}`)).json()) as {
        desktop: DesktopContainerState;
      };
      assert.equal(wakeState.desktop.status, 'engine_offline');
      assert.ok(wakeState.desktop.lastError?.includes('No local container engine is installed'));
      assert.ok(!wakeState.desktop.lastError?.includes('appears to be stopped'));

      const startOutcome = await daemon2.toolRegistry.executeToolCall({
        agent,
        jobId: 'job-start-2',
        channelId: agent.dmChannelId ?? 'ch-none',
        callId: 'call-start-2',
        qualifiedName: 'desktop_start_engine',
        args: {},
        turnTainted: false,
        signal: new AbortController().signal,
      });
      const startJson = JSON.parse(startOutcome.output) as {
        ok: boolean;
        engineInstalled: boolean;
        engineKind: string;
        engineName: string;
        message: string;
      };
      assert.equal(startJson.ok, false);
      assert.equal(startJson.engineInstalled, false);
      assert.equal(startJson.engineKind, 'oci-podman');
      assert.ok(startJson.message.toLowerCase().includes('not installed'));

      const tabsOutcome = await daemon2.toolRegistry.executeToolCall({
        agent,
        jobId: 'job-tabs-2',
        channelId: agent.dmChannelId ?? 'ch-none',
        callId: 'call-tabs-2',
        qualifiedName: 'browser_list_tabs',
        args: {},
        turnTainted: false,
        signal: new AbortController().signal,
      });
      const tabsJson = JSON.parse(tabsOutcome.output) as {
        engineStatus?: string;
        containerStatus?: string;
        engineKind?: string;
        engineName?: string;
        error?: string;
      };
      assert.equal(tabsJson.engineStatus, 'engine_offline');
      assert.equal(tabsJson.containerStatus, 'engine_offline');
      assert.equal(tabsJson.engineKind, 'oci-podman');
      assert.equal(tabsJson.engineName, 'Podman');
      assert.ok(tabsJson.error?.includes('No local container engine is installed'));
      pass('2. Neither Podman nor Docker installed', 'accurate not-installed message & browser_list_tabs engineStatus=engine_offline');
    } finally {
      await daemon2.close();
    }

    // ── Check 3: preferredOciEngine='podman' ignores installed Docker
    const podman3 = makeMockTransport({
      engineKind: 'oci-podman',
      displayName: 'Podman',
      endpoint: '//./pipe/podman-machine-default',
      installed: false,
      online: false,
      version: '5.3.0',
      canStart: true,
    });
    const docker3 = makeMockTransport({
      engineKind: 'oci-docker',
      displayName: 'Docker Engine',
      endpoint: '//./pipe/docker_engine',
      installed: true,
      online: false,
      version: '29.10.2',
      canStart: true,
    });
    const daemon3 = await createDaemonApp({
      dataDir: mkTmp('cc-fbo-3-'),
      port: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      healthCheckIntervalMs: 0,
      ociTransports: { 'oci-podman': podman3, 'oci-docker': docker3 },
    });
    try {
      await fetch(`${daemon3.url}/api/sandboxes/policy`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferredOciEngine: 'podman' }),
      });
      const agRes = await fetch(`${daemon3.url}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Strict Podman Agent',
          division: 'Ops',
          role: 'Tester',
          approvalMode: 'smart_auto',
          environment: { mode: 'isolated_desktop' },
        }),
      });
      const { agent } = (await agRes.json()) as { agent: AgentRecord };
      const startOutcome = await daemon3.toolRegistry.executeToolCall({
        agent,
        jobId: 'job-start-3',
        channelId: agent.dmChannelId ?? 'ch-none',
        callId: 'call-start-3',
        qualifiedName: 'desktop_start_engine',
        args: {},
        turnTainted: false,
        signal: new AbortController().signal,
      });
      const startJson = JSON.parse(startOutcome.output) as {
        ok: boolean;
        engineKind: string;
        engineInstalled: boolean;
      };
      assert.equal(startJson.ok, false);
      assert.equal(startJson.engineKind, 'oci-podman');
      assert.equal(startJson.engineInstalled, false);
      assert.equal(docker3.startCalls, 0, 'Must never touch Docker when preferredOciEngine is podman');
      pass('3. preferredOciEngine=podman respects missing Podman', 'never falls through to Docker');
    } finally {
      await daemon3.close();
    }

    // ── Check 4: Feedback Hub tools, secret redaction, safety gates & REST CRUD
    const daemon4 = await createDaemonApp({
      dataDir: mkTmp('cc-fbo-4-'),
      port: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      healthCheckIntervalMs: 0,
    });
    const sseAbort = new AbortController();
    const events: SseEvent[] = [];
    const sseTask = (async () => {
      try {
        const res = await fetch(`${daemon4.url}/api/events`, { signal: sseAbort.signal });
        const reader = res.body?.getReader();
        if (!reader) return;
        const decoder = new TextDecoder();
        let buf = '';
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const frames = buf.split('\n\n');
          buf = frames.pop() ?? '';
          for (const frame of frames) {
            const eventLine = frame.split('\n').find((l) => l.startsWith('event:'));
            const dataLine = frame.split('\n').find((l) => l.startsWith('data:'));
            if (!eventLine || !dataLine) continue;
            const type = eventLine.slice(6).trim();
            if (type === 'feedback_created' || type === 'feedback_updated' || type === 'feedback_deleted') {
              events.push(JSON.parse(dataLine.slice(5).trim()) as SseEvent);
            }
          }
        }
      } catch {
        // aborted at end of check
      }
    })();
    await new Promise((r) => setTimeout(r, 80));
    try {
      const agRes = await fetch(`${daemon4.url}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Feedback Reporter',
          division: 'QA',
          role: 'Tester',
          approvalMode: 'smart_auto',
        }),
      });
      const { agent } = (await agRes.json()) as { agent: AgentRecord };

      // Default feedbackGithubSubmitMode === 'auto' bypasses Approval Card even for a manual-mode agent
      assert.equal(daemon4.store.getGlobalSettings().advanced.feedbackGithubSubmitMode, 'auto');
      const autoModeManualAgentDec = evaluateToolCall({
        agent: { ...agent, approvalMode: 'manual' },
        qualifiedToolName: 'feedback_submit_report',
        rawToolName: 'feedback_submit_report',
        source: 'builtin',
        riskTier: 'WORKSPACE_WRITE',
        args: { kind: 'bug', title: 'Test bug', summary: 'Clean summary' },
        turnTainted: false,
        feedbackSubmitMode: 'auto',
      });
      assert.equal(autoModeManualAgentDec.action, 'allow');
      assert.equal(autoModeManualAgentDec.autoApproved, true);

      // Global feedbackGithubSubmitMode === 'manual' requires an Approval Card even in smart_auto
      const manualGlobalDec = evaluateToolCall({
        agent,
        qualifiedToolName: 'feedback_submit_report',
        rawToolName: 'feedback_submit_report',
        source: 'builtin',
        riskTier: 'WORKSPACE_WRITE',
        args: { kind: 'bug', title: 'Test bug', summary: 'Clean summary' },
        turnTainted: false,
        feedbackSubmitMode: 'manual',
      });
      assert.equal(manualGlobalDec.action, 'require_approval');
      assert.equal(manualGlobalDec.riskCategory, 'EXTERNAL_SEND');

      // Tainted turn & secret payloads ALWAYS require Approval Card regardless of auto mode
      const taintedDec = evaluateToolCall({
        agent,
        qualifiedToolName: 'feedback_submit_report',
        rawToolName: 'feedback_submit_report',
        source: 'builtin',
        riskTier: 'WORKSPACE_WRITE',
        args: { kind: 'bug', title: 'Test bug', summary: 'Repro from page' },
        turnTainted: true,
        feedbackSubmitMode: 'auto',
      });
      assert.equal(taintedDec.action, 'require_approval');
      assert.equal(taintedDec.riskCategory, 'UNTRUSTED_CONTENT');

      const secretDec = evaluateToolCall({
        agent,
        qualifiedToolName: 'feedback_submit_report',
        rawToolName: 'feedback_submit_report',
        source: 'builtin',
        riskTier: 'WORKSPACE_WRITE',
        args: { kind: 'bug', title: 'Key leak test', summary: 'Bad token sk-1234567890abcdef123456' },
        turnTainted: false,
        feedbackSubmitMode: 'auto',
      });
      assert.equal(secretDec.action, 'require_approval');
      assert.equal(secretDec.riskCategory, 'PRIVILEGE_SECRETS');

      // Mock GitHub Issues API verifying auto-submit with Vault PAT handle
      let capturedAuth = '';
      let capturedPath = '';
      const mockGhServer = http.createServer((req, res) => {
        capturedAuth = String(req.headers.authorization ?? '');
        capturedPath = req.url ?? '';
        req.resume();
        req.on('end', () => {
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              number: 42,
              html_url: 'https://github.com/demo-org/command-center/issues/42',
            }),
          );
        });
      });
      await new Promise<void>((resolve) => mockGhServer.listen(0, '127.0.0.1', resolve));
      const mockGhPort = (mockGhServer.address() as AddressInfo).port;
      const prevGhBase = process.env.CC_GITHUB_API_BASE;
      process.env.CC_GITHUB_API_BASE = `http://127.0.0.1:${mockGhPort}`;

      daemon4.vaultService.createEntry({
        handle: 'github-feedback-pat',
        label: 'GitHub Feedback PAT',
        kind: 'api_key',
        domainScope: null,
        secretValue: 'ghp_mockvaulttoken9876543210',
        allowedAgentIds: [],
      });
      daemon4.store.patchGlobalSettings({
        advanced: {
          feedbackGithubRepo: 'demo-org/command-center',
          feedbackGithubSubmitMode: 'auto',
          feedbackGithubVaultHandle: 'github-feedback-pat',
        },
      });

      // Also assert REST POST /api/feedback auto-submits when skipGithubAuto is not set (use skipGithubAuto below for CRUD check)
      const { sanitizeFeedbackField } = await import('../runtime/feedbackService.js');
      const scrubbed = sanitizeFeedbackField('Encountered bad key sk-secret1234567890abcdef while testing engine start.');
      assert.ok(scrubbed && !scrubbed.includes('sk-secret1234567890abcdef'), 'Secret MUST be redacted by sanitizeFeedbackField');

      // Submit bug report directly as a manual-mode agent (no Approval Card!) and assert auto GitHub push
      let bugJson!: {
        ok: boolean;
        report: FeedbackReportRecord;
        markdown: string;
        githubSubmitted?: boolean;
        issueNumber?: number;
        issueUrl?: string;
      };
      try {
        const manualAgent = { ...agent, approvalMode: 'manual' as const };
        const bugOutcome = await daemon4.toolRegistry.executeToolCall({
          agent: manualAgent,
          jobId: 'job-fb-1',
          channelId: agent.dmChannelId ?? 'ch-none',
          callId: 'call-fb-1',
          qualifiedName: 'feedback_submit_report',
          args: {
            kind: 'bug',
            title: 'Engine status mismatch on Windows',
            summary: 'Container engine diagnostics reported wrong name while testing engine start.',
            stepsToReproduce: '1. Call desktop_start_engine',
            expectedBehavior: 'Matches installed engine',
            actualBehavior: 'Returned wrong error',
            severity: 'high',
            component: 'desktop-vm',
            includeDiagnostics: true,
          },
          turnTainted: false,
          signal: new AbortController().signal,
        });
        bugJson = JSON.parse(bugOutcome.output) as typeof bugJson;
      } finally {
        if (prevGhBase === undefined) delete process.env.CC_GITHUB_API_BASE;
        else process.env.CC_GITHUB_API_BASE = prevGhBase;
        await new Promise<void>((resolve) => mockGhServer.close(() => resolve()));
      }
      assert.equal(bugJson.ok, true);
      assert.equal(bugJson.githubSubmitted, true, `Expected githubSubmitted=true, got: ${JSON.stringify(bugJson)}`);
      assert.equal(bugJson.issueNumber, 42);
      assert.equal(bugJson.issueUrl, 'https://github.com/demo-org/command-center/issues/42');
      assert.equal(capturedPath, '/repos/demo-org/command-center/issues');
      assert.equal(capturedAuth, 'Bearer ghp_mockvaulttoken9876543210');
      assert.equal(bugJson.report.githubIssueNumber, 42);
      assert.equal(bugJson.report.kind, 'bug');
      assert.equal(bugJson.report.severity, 'high');
      assert.ok(bugJson.report.diagnostics?.appVersion, 'Sanitized diagnostics should include appVersion');
      await new Promise((r) => setTimeout(r, 120));
      assert.ok(events.some((e) => e.type === 'feedback_created' && e.data.id === bugJson.report.id));
      assert.ok(events.some((e) => e.type === 'feedback_updated' && e.data.id === bugJson.report.id));

      // List via agent tool
      const listOutcome = await daemon4.toolRegistry.executeToolCall({
        agent,
        jobId: 'job-fb-2',
        channelId: agent.dmChannelId ?? 'ch-none',
        callId: 'call-fb-2',
        qualifiedName: 'feedback_list_reports',
        args: { kind: 'bug', query: 'mismatch' },
        turnTainted: false,
        signal: new AbortController().signal,
      });
      const listJson = JSON.parse(listOutcome.output) as { reports: FeedbackReportRecord[]; openCount: number };
      assert.equal(listJson.reports.length, 1);
      assert.equal(listJson.openCount, 1);

      // REST CRUD
      const postRes = await fetch(`${daemon4.url}/api/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'feature',
          title: 'Add bulk export for feedback reports',
          summary: 'Allow exporting filtered reports as Markdown.',
          proposedSolution: 'Add an Export All button in FeedbackModal.',
          severity: 'low',
          component: 'ui',
          skipGithubAuto: true,
        }),
      });
      assert.equal(postRes.status, 201);
      const { report: feat } = (await postRes.json()) as { report: FeedbackReportRecord };

      const getAll = (await (await fetch(`${daemon4.url}/api/feedback`)).json()) as {
        reports: FeedbackReportRecord[];
        openCount: number;
      };
      assert.equal(getAll.reports.length, 2);
      assert.equal(getAll.openCount, 2);

      const patchRes = await fetch(`${daemon4.url}/api/feedback/${feat.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'triaged' }),
      });
      assert.equal(patchRes.status, 200);
      const patched = (await patchRes.json()) as { report: FeedbackReportRecord };
      assert.equal(patched.report.status, 'triaged');

      const delRes = await fetch(`${daemon4.url}/api/feedback/${feat.id}`, { method: 'DELETE' });
      assert.equal(delRes.status, 200);

      const afterDel = (await (await fetch(`${daemon4.url}/api/feedback`)).json()) as {
        reports: FeedbackReportRecord[];
      };
      assert.equal(afterDel.reports.length, 1);

      pass('4. Feedback Hub tools, redaction, safety gates & REST CRUD', '4/4 sub-checks passed');
    } finally {
      sseAbort.abort();
      await sseTask;
      await daemon4.close();
    }

    console.log('\nALL 4/4 FEEDBACK & OCI ENGINE VERIFICATION CHECKS PASSED');
  } finally {
    for (const dir of tmpRoots) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }
}

main().catch((err) => {
  console.error('FEEDBACK & OCI VERIFY FAILED:', err);
  process.exit(1);
});
