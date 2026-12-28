import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentRecord,
  ContainerEngineHealthStatus,
  DesktopContainerState,
  FeedbackReportRecord,
  SseEvent,
} from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import type { CreateOciContainerOptions, OciContainerInspect, OciEngineKind, OciEngineTransport } from '../env/ociTransport.js';
import { evaluateToolCall } from '../safety/policyEngine.js';

function pass(label: string, detail?: string): void {
  console.log(`[PASS] ${label}${detail ? ` — ${detail}` : ''}`);
}

interface MockOciHandle extends OciEngineTransport {
  startCalls: number;
  execCmds: string[];
  stopCalls: string[];
  screenshotCalls: number;
  setOnline(v: boolean): void;
  setHasImage(v: boolean): void;
}

function makeMockTransport(opts: {
  engineKind: OciEngineKind;
  displayName: string;
  endpoint: string;
  installed: boolean;
  online: boolean;
  version: string;
  canStart?: boolean;
  hasImage?: boolean;
}): MockOciHandle {
  let isOnline = opts.online;
  let hasImage = opts.hasImage ?? false;
  const containers = new Map<string, { id: string; opts: CreateOciContainerOptions; running: boolean }>();

  const mock: MockOciHandle = {
    engineKind: opts.engineKind,
    displayName: opts.displayName,
    endpoint: opts.endpoint,
    startCalls: 0,
    execCmds: [],
    stopCalls: [],
    screenshotCalls: 0,
    setOnline(v: boolean) {
      isOnline = v;
    },
    setHasImage(v: boolean) {
      hasImage = v;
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
    async inspectImage(imageName) {
      if (!isOnline || !hasImage) return null;
      return {
        id: `sha256:${opts.engineKind}-img`,
        repoTags: [imageName],
        created: new Date().toISOString(),
        size: 1024,
      };
    },
    async buildImage() {
      return { exitCode: isOnline ? 0 : 1, error: isOnline ? undefined : 'offline' };
    },
    async listContainers() {
      if (!isOnline) return [];
      return Array.from(containers.values()).map((c) => ({
        id: c.id,
        names: [c.opts.name],
        image: c.opts.image,
        state: c.running ? 'running' : 'exited',
        status: c.running ? 'Up' : 'Exited',
        labels: c.opts.labels,
      }));
    },
    async inspectContainer(idOrName): Promise<OciContainerInspect | null> {
      if (!isOnline) return null;
      const found =
        containers.get(idOrName) ?? Array.from(containers.values()).find((c) => c.opts.name === idOrName);
      if (!found) return null;
      return {
        id: found.id,
        name: found.opts.name,
        imageId: `sha256:${opts.engineKind}-img`,
        state: {
          status: found.running ? 'running' : 'exited',
          running: found.running,
          startedAt: new Date().toISOString(),
          finishedAt: null,
          exitCode: 0,
        },
        ports: {
          '6901/tcp': [{ hostIp: '127.0.0.1', hostPort: '6901' }],
          '9222/tcp': [{ hostIp: '127.0.0.1', hostPort: '9222' }],
        },
        mounts: [],
        env: found.opts.env,
        hostConfig: {
          memory: found.opts.memoryBytes,
          nanoCpus: found.opts.nanoCpus,
          pidsLimit: found.opts.pidsLimit,
          capDrop: ['ALL'],
          securityOpt: ['no-new-privileges:true'],
        },
      };
    },
    async createContainer(createOpts) {
      const id = `${opts.engineKind}-c-${containers.size + 1}`;
      containers.set(id, { id, opts: createOpts, running: false });
      return { id };
    },
    async startContainer(id) {
      const found = containers.get(id);
      if (found) found.running = true;
    },
    async stopContainer(id) {
      mock.stopCalls.push(id);
      const found = containers.get(id);
      if (found) found.running = false;
    },
    async removeContainer(id) {
      containers.delete(id);
    },
    async execCommand(_id, execOpts) {
      mock.execCmds.push(execOpts.cmd.join(' '));
      return { exitCode: 0, stdout: 'OK\n', stderr: '', killed: false };
    },
    async killExec() {},
    async checkWslStatus() {
      return { installed: null, version: null, distros: [] };
    },
    getVncProxyTarget() {
      return 'ws://127.0.0.1:6901/websockify';
    },
    async captureScreenshot() {
      mock.screenshotCalls += 1;
      return Buffer.from([0x89, 0x50, 0x4e, 0x47]);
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
    // ── Check 1: Podman not installed + containerd installed & stopped
    const podman1 = makeMockTransport({
      engineKind: 'oci-podman',
      displayName: 'Podman',
      endpoint: '//./pipe/podman-machine-default',
      installed: false,
      online: false,
      version: '5.3.0',
      canStart: true,
    });
    const ctd1 = makeMockTransport({
      engineKind: 'oci-containerd',
      displayName: 'containerd (nerdctl)',
      endpoint: '//./pipe/containerd-containerd',
      installed: true,
      online: false,
      version: '2.0.1',
      canStart: true,
    });
    const daemon1 = await createDaemonApp({
      dataDir: mkTmp('cc-fbo-1-'),
      port: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      healthCheckIntervalMs: 0,
      ociTransports: { 'oci-podman': podman1, 'oci-containerd': ctd1 },
    });
    try {
      const health = (await (await fetch(`${daemon1.url}/api/desktops/health`)).json()) as ContainerEngineHealthStatus;
      assert.equal(health.available, false);
      assert.equal(health.engineKind, 'oci-containerd');
      assert.equal(health.engineName, 'containerd (nerdctl)');
      assert.equal(health.engineInstalled, true);
      assert.ok(health.error?.includes('containerd (nerdctl)'));
      assert.ok(!health.error?.includes('Podman appears to be stopped'));

      const agRes = await fetch(`${daemon1.url}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Iso Containerd Fallback',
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
      assert.ok(wakeState.desktop.lastError?.includes('containerd (nerdctl)'));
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
      const startJson = JSON.parse(startOutcome.output) as Record<string, unknown>;
      assert.equal(startJson.ok, true, `Expected desktop_start_engine ok=true, got: ${startOutcome.output}`);
      assert.equal(startJson.engineKind, 'oci-containerd');
      assert.equal(startJson.engineName, 'containerd (nerdctl)');
      assert.equal(startJson.engineInstalled, true);
      assert.equal(startJson.engineVersion, '2.0.1');
      assert.equal('dockerVersion' in startJson, false);
      assert.equal(ctd1.startCalls, 1);
      assert.equal(podman1.startCalls, 0);
      pass('1. containerd installed fallback when Podman absent', 'names containerd, status=engine_offline, starts oci-containerd cleanly');
    } finally {
      await daemon1.close();
    }

    // ── Check 2: Neither Podman nor containerd installed
    const podman2 = makeMockTransport({
      engineKind: 'oci-podman',
      displayName: 'Podman',
      endpoint: '//./pipe/podman-machine-default',
      installed: false,
      online: false,
      version: '5.3.0',
      canStart: true,
    });
    const ctd2 = makeMockTransport({
      engineKind: 'oci-containerd',
      displayName: 'containerd (nerdctl)',
      endpoint: '//./pipe/containerd-containerd',
      installed: false,
      online: false,
      version: '2.0.1',
      canStart: true,
    });
    const daemon2 = await createDaemonApp({
      dataDir: mkTmp('cc-fbo-2-'),
      port: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      healthCheckIntervalMs: 0,
      ociTransports: { 'oci-podman': podman2, 'oci-containerd': ctd2 },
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
      pass('2. Neither Podman nor containerd installed', 'accurate not-installed message & browser_list_tabs engineStatus=engine_offline');
    } finally {
      await daemon2.close();
    }

    // ── Check 3: preferredOciEngine='podman' ignores installed containerd
    const podman3 = makeMockTransport({
      engineKind: 'oci-podman',
      displayName: 'Podman',
      endpoint: '//./pipe/podman-machine-default',
      installed: false,
      online: false,
      version: '5.3.0',
      canStart: true,
    });
    const ctd3 = makeMockTransport({
      engineKind: 'oci-containerd',
      displayName: 'containerd (nerdctl)',
      endpoint: '//./pipe/containerd-containerd',
      installed: true,
      online: false,
      version: '2.0.1',
      canStart: true,
    });
    const daemon3 = await createDaemonApp({
      dataDir: mkTmp('cc-fbo-3-'),
      port: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      healthCheckIntervalMs: 0,
      ociTransports: { 'oci-podman': podman3, 'oci-containerd': ctd3 },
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
      const startJson = JSON.parse(startOutcome.output) as Record<string, unknown>;
      assert.equal(startJson.ok, false);
      assert.equal(startJson.engineKind, 'oci-podman');
      assert.equal(startJson.engineInstalled, false);
      assert.equal('dockerVersion' in startJson, false);
      assert.equal(ctd3.startCalls, 0, 'Must never touch containerd when preferredOciEngine is podman');
      pass('3. preferredOciEngine=podman respects missing Podman', 'never falls through to containerd');
    } finally {
      await daemon3.close();
    }

    // ── Check 4 (fb-26086b65-049): Mid-session Podman arrival must NOT break or orphan running containerd desktop
    const podman4 = makeMockTransport({
      engineKind: 'oci-podman',
      displayName: 'Podman',
      endpoint: '//./pipe/podman-machine-default',
      installed: true,
      online: false,
      version: '5.8.11',
      canStart: true,
      hasImage: false, // Image NOT built in Podman!
    });
    const ctd4 = makeMockTransport({
      engineKind: 'oci-containerd',
      displayName: 'containerd (nerdctl)',
      endpoint: '//./pipe/containerd-containerd',
      installed: true,
      online: true,
      version: '2.0.1',
      canStart: true,
      hasImage: true, // Image IS built in containerd!
    });
    const daemon4Pin = await createDaemonApp({
      dataDir: mkTmp('cc-fbo-4pin-'),
      port: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      healthCheckIntervalMs: 0,
      ociTransports: { 'oci-podman': podman4, 'oci-containerd': ctd4 },
    });
    try {
      const agRes = await fetch(`${daemon4Pin.url}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Pinned Desktop Agent',
          division: 'Ops',
          role: 'Tester',
          approvalMode: 'unrestricted',
          environment: { mode: 'isolated_desktop' },
        }),
      });
      const { agent } = (await agRes.json()) as { agent: AgentRecord };
      const wake1 = await fetch(`${daemon4Pin.url}/api/desktops/${agent.id}/wake`, { method: 'POST' });
      assert.equal(wake1.status, 200);

      // Bring Podman online MID-SESSION (without command-center-desktop:latest built in Podman!)
      podman4.setOnline(true);

      // Subsequent wake check, screenshot, exec, and sleep MUST remain pinned to containerd!
      const wake2 = await fetch(`${daemon4Pin.url}/api/desktops/${agent.id}/wake`, { method: 'POST' });
      assert.equal(wake2.status, 200, `Running containerd desktop broke when Podman came online: ${await wake2.clone().text()}`);

      const shotOutcome = await daemon4Pin.toolRegistry.executeToolCall({
        agent,
        jobId: 'job-pin-shot',
        channelId: agent.dmChannelId ?? 'ch-none',
        callId: 'call-pin-shot',
        qualifiedName: 'desktop_screenshot',
        args: {},
        turnTainted: false,
        signal: new AbortController().signal,
      });
      assert.ok(JSON.parse(shotOutcome.output).ok === true, 'desktop_screenshot must stay pinned to containerd');
      assert.equal(ctd4.screenshotCalls, 1);
      assert.equal(podman4.screenshotCalls, 0);

      const execOutcome = await daemon4Pin.toolRegistry.executeToolCall({
        agent,
        jobId: 'job-pin-exec',
        channelId: agent.dmChannelId ?? 'ch-none',
        callId: 'call-pin-exec',
        qualifiedName: 'desktop_exec',
        args: { command: 'echo pinned' },
        turnTainted: false,
        signal: new AbortController().signal,
      });
      assert.ok(execOutcome.output.includes('OK'));
      assert.equal(podman4.execCmds.length, 0, 'Podman must never receive execs for a containerd-owned container');

      // ── Check 5 (fb-7d862b5a-e53): .txt opens in mousepad & .docx opens in libreoffice --norestore
      const docsDir = path.join(daemon4Pin.desktopRuntime.getHomeHostDir(agent.id), 'Documents');
      fs.mkdirSync(docsDir, { recursive: true });
      fs.writeFileSync(path.join(docsDir, 'qa-test.txt'), 'hello world\n', 'utf-8');
      fs.writeFileSync(path.join(docsDir, 'report.docx'), 'mock docx', 'utf-8');

      ctd4.execCmds.length = 0;
      const openTxt = await daemon4Pin.desktopRuntime.desktopOpenFile(agent, 'Documents/qa-test.txt');
      assert.equal(openTxt.ok, true);
      assert.ok(ctd4.execCmds.some((c) => c.includes('mousepad "$1"')), '.txt MUST prefer mousepad over LibreOffice');

      ctd4.execCmds.length = 0;
      const openDocx = await daemon4Pin.desktopRuntime.desktopOpenFile(agent, 'Documents/report.docx');
      assert.equal(openDocx.ok, true);
      assert.ok(
        ctd4.execCmds.some((c) => c.includes('libreoffice --norestore --nologo "$1"')),
        '.docx MUST pass --norestore --nologo to LibreOffice',
      );

      // Verify containers/desktop-image Containerfile, mimeapps.list & entrypoint cleanup exist
      const cfFile = path.resolve(process.cwd(), 'containers', 'desktop-image', 'Containerfile');
      assert.ok(fs.existsSync(cfFile), 'containers/desktop-image/Containerfile must exist');
      const mimeFile = path.resolve(process.cwd(), 'containers', 'desktop-image', 'mimeapps.list');
      assert.ok(fs.existsSync(mimeFile), 'containers/desktop-image/mimeapps.list must exist');
      assert.ok(fs.readFileSync(mimeFile, 'utf-8').includes('text/plain=mousepad.desktop;'));
      const entryFile = path.resolve(process.cwd(), 'containers', 'desktop-image', 'entrypoint.sh');
      assert.ok(fs.readFileSync(entryFile, 'utf-8').includes('RecoveryList'));
      pass('5. desktop_open_file mousepad + LibreOffice --norestore (fb-7d862b5a-e53)', '.txt->mousepad, .docx->libreoffice --norestore, Containerfile/mimeapps.list/entrypoint verified');

      // Sleep MUST stop the containerd container (never orphaning it!)
      await daemon4Pin.desktopRuntime.sleepDesktop(agent.id, 'verify_pin');
      assert.equal(ctd4.stopCalls.length, 1, 'sleepDesktop must stop the containerd container');
      assert.equal(podman4.stopCalls.length, 0);
      pass('4. Mid-session engine switch pinning (fb-26086b65-049)', 'containerd desktop stayed alive & stopped cleanly when Podman came online');
    } finally {
      await daemon4Pin.close();
    }

    // ── Check 6: Feedback Hub + Zero-Setup Relay + pre-filled GitHub URL + safety gates + Vault PAT + REST CRUD
    const daemon6 = await createDaemonApp({
      dataDir: mkTmp('cc-fbo-6-'),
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
        const res = await fetch(`${daemon6.url}/api/events`, { signal: sseAbort.signal });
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

    let relayCapturedBody = '';
    const mockRelay = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        relayCapturedBody = Buffer.concat(chunks).toString('utf-8');
        if (req.url === '/report' && req.method === 'POST') {
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: true,
              issueNumber: 99,
              issueUrl: 'https://github.com/demo-org/command-center/issues/99',
            }),
          );
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });
    await new Promise<void>((resolve) => mockRelay.listen(0, '127.0.0.1', resolve));
    const relayPort = (mockRelay.address() as AddressInfo).port;

    try {
      const agRes = await fetch(`${daemon6.url}/api/agents`, {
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

      assert.equal(daemon6.store.getGlobalSettings().advanced.feedbackGithubSubmitMode, 'auto');
      assert.equal(
        evaluateToolCall({
          agent: { ...agent, approvalMode: 'manual' },
          qualifiedToolName: 'feedback_submit_report',
          rawToolName: 'feedback_submit_report',
          source: 'builtin',
          riskTier: 'WORKSPACE_WRITE',
          args: { kind: 'bug', title: 'Test bug', summary: 'Clean summary' },
          turnTainted: false,
          feedbackSubmitMode: 'auto',
        }).action,
        'allow',
      );
      assert.equal(
        evaluateToolCall({
          agent,
          qualifiedToolName: 'feedback_submit_report',
          rawToolName: 'feedback_submit_report',
          source: 'builtin',
          riskTier: 'WORKSPACE_WRITE',
          args: { kind: 'bug', title: 'Test bug', summary: 'Clean summary' },
          turnTainted: false,
          feedbackSubmitMode: 'manual',
        }).action,
        'require_approval',
      );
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

      // Fail-closed SSRF check: an explicit invalid feedbackRelayUrl MUST fail closed
      // and NEVER silently fall back to the public DEFAULT_FEEDBACK_RELAY_URL!
      const prevAllowLocalRelay = process.env.CC_ALLOW_LOCAL_FEEDBACK_RELAY;
      try {
        delete process.env.CC_ALLOW_LOCAL_FEEDBACK_RELAY;
        const { resolveEffectiveRelayUrl, submitFeedbackToGitHub } = await import('../runtime/feedbackService.js');
        daemon6.store.patchGlobalSettings({
          advanced: {
            feedbackRelayUrl: 'http://169.254.169.254/latest/meta-data',
            feedbackGithubRepo: '',
            feedbackGithubSubmitMode: 'auto',
          },
        });
        assert.equal(resolveEffectiveRelayUrl(daemon6.store), '', 'Invalid custom relay URL must not fall back to default relay');
        const dummyReport = daemon6.store.createFeedbackReport({
          kind: 'bug',
          title: 'SSRF fail-closed check',
          summary: 'Must reject invalid custom relay URL without hitting public relay.',
          source: 'user',
        });
        await assert.rejects(
          () => submitFeedbackToGitHub({ report: dummyReport, store: daemon6.store }),
          /https:\/\/|public HTTPS/i,
          'submitFeedbackToGitHub must fail closed on invalid custom feedbackRelayUrl',
        );
        daemon6.store.deleteFeedbackReport(dummyReport.id);

        // Also verify loopback relay is rejected when CC_ALLOW_LOCAL_FEEDBACK_RELAY is not set
        daemon6.store.patchGlobalSettings({
          advanced: {
            feedbackRelayUrl: `http://127.0.0.1:${relayPort}`,
            feedbackGithubRepo: '',
            feedbackGithubSubmitMode: 'auto',
          },
        });
        assert.equal(resolveEffectiveRelayUrl(daemon6.store), '', 'Loopback relay must fail closed without CC_ALLOW_LOCAL_FEEDBACK_RELAY=1');

        // Zero-setup relay test (with explicit local test harness flag): ONLY feedbackRelayUrl set
        process.env.CC_ALLOW_LOCAL_FEEDBACK_RELAY = '1';
        const relayOutcome = await daemon6.toolRegistry.executeToolCall({
          agent: { ...agent, approvalMode: 'manual' },
          jobId: 'job-fb-relay',
          channelId: agent.dmChannelId ?? 'ch-none',
          callId: 'call-fb-relay',
          qualifiedName: 'feedback_submit_report',
          args: {
            kind: 'bug',
            title: 'Zero-setup relay test',
            summary: 'Sent automatically with zero tester configuration.',
            severity: 'high',
            component: 'feedback',
          },
          turnTainted: false,
          signal: new AbortController().signal,
        });
        const relayJson = JSON.parse(relayOutcome.output) as {
          ok: boolean;
          githubSubmitted: boolean;
          transport?: string;
          issueNumber?: number;
          issueUrl?: string;
          report: FeedbackReportRecord;
        };
        assert.equal(relayJson.ok, true);
        assert.equal(relayJson.githubSubmitted, true);
        assert.equal(relayJson.transport, 'relay');
        assert.equal(relayJson.issueNumber, 99);
        assert.equal(relayJson.report.githubIssueNumber, 99);
        assert.ok(relayCapturedBody.includes('Zero-setup relay test'));
        await new Promise((r) => setTimeout(r, 120));
        assert.ok(events.some((e) => e.type === 'feedback_created' && e.data.id === relayJson.report.id));
        assert.ok(events.some((e) => e.type === 'feedback_updated' && e.data.id === relayJson.report.id));

        // Secret redaction & pre-filled GitHub link fallback
        const { buildPrefilledGitHubIssueUrl, sanitizeFeedbackField } = await import('../runtime/feedbackService.js');
        const scrubbed = sanitizeFeedbackField('Bad key sk-secret1234567890abcdef');
        assert.ok(scrubbed && !scrubbed.includes('sk-secret1234567890abcdef'));
        const prefill = buildPrefilledGitHubIssueUrl(relayJson.report, 'demo-org/command-center');
        assert.ok(prefill?.startsWith('https://github.com/demo-org/command-center/issues/new?'));
      } finally {
        if (prevAllowLocalRelay === undefined) {
          delete process.env.CC_ALLOW_LOCAL_FEEDBACK_RELAY;
        } else {
          process.env.CC_ALLOW_LOCAL_FEEDBACK_RELAY = prevAllowLocalRelay;
        }
      }

      // REST CRUD with skipGithubAuto
      const postRes = await fetch(`${daemon6.url}/api/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'feature',
          title: 'Bulk export feedback',
          summary: 'Export filtered reports as Markdown.',
          severity: 'low',
          component: 'ui',
          skipGithubAuto: true,
        }),
      });
      assert.equal(postRes.status, 201);
      const { report: feat } = (await postRes.json()) as { report: FeedbackReportRecord };
      const patchRes = await fetch(`${daemon6.url}/api/feedback/${feat.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'triaged' }),
      });
      assert.equal(patchRes.status, 200);
      assert.equal(((await patchRes.json()) as { report: FeedbackReportRecord }).report.status, 'triaged');
      assert.equal((await fetch(`${daemon6.url}/api/feedback/${feat.id}`, { method: 'DELETE' })).status, 200);

      pass('6. Feedback Hub + Zero-Setup Relay + prefilled link + safety gates + REST CRUD', 'transport=relay, #99 saved, redaction & gates OK');
    } finally {
      sseAbort.abort();
      await sseTask;
      await new Promise<void>((resolve) => mockRelay.close(() => resolve()));
      await daemon6.close();
    }

    console.log('\nALL 6/6 FEEDBACK RELAY & OCI ENGINE VERIFICATION CHECKS PASSED');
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
