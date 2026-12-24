import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { AgentRecord, SandboxRegistrySnapshot } from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import {
  OciHttpEngineClient,
  type CreateOciContainerOptions,
  type OciContainerInspect,
  type OciEngineKind,
  type OciEngineTransport,
} from '../env/ociTransport.js';
import { Tier2OciProvider } from '../env/tier2OciProvider.js';
import { evaluateToolCall } from '../safety/policyEngine.js';

function pass(label: string, detail?: string): void {
  console.log(`[PASS] ${label}${detail ? ` — ${detail}` : ''}`);
}

interface MockEngineHandle {
  transport: OciEngineTransport;
  online: boolean;
  installed: boolean;
  createCalls: CreateOciContainerOptions[];
  stopCalls: string[];
  startEngineCalls: number;
  close(): Promise<void>;
}

async function createMockEngine(params: {
  engineKind: OciEngineKind;
  displayName: string;
  version: string;
  online: boolean;
  installed?: boolean;
}): Promise<MockEngineHandle> {
  // Tiny loopback HTTP server simulating Chromium CDP /json/version inside the container
  const cdpServer = http.createServer((req, res) => {
    if (req.url === '/json/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ Browser: 'Chrome/mock', webSocketDebuggerUrl: 'ws://127.0.0.1/mock' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => cdpServer.listen(0, '127.0.0.1', resolve));
  const cdpPort = String((cdpServer.address() as AddressInfo).port);

  const containers = new Map<string, { id: string; opts: CreateOciContainerOptions; running: boolean }>();

  const handle: MockEngineHandle = {
    online: params.online,
    installed: params.installed ?? params.online,
    createCalls: [],
    stopCalls: [],
    startEngineCalls: 0,
    transport: {
      engineKind: params.engineKind,
      displayName: params.displayName,
      endpoint: `mock://${params.engineKind}`,
      async ping() {
        return handle.online;
      },
      isInstalled() {
        return handle.installed;
      },
      async startEngine() {
        handle.startEngineCalls += 1;
        if (!handle.installed) return { started: false, error: 'Not installed' };
        setTimeout(() => {
          handle.online = true;
        }, 80);
        return { started: true };
      },
      async getVersion() {
        return handle.online ? { version: params.version, apiVersion: '1.45' } : null;
      },
      async inspectImage(imageName) {
        if (!handle.online) return null;
        return {
          id: `sha256:${params.engineKind}-img`,
          repoTags: [params.engineKind === 'oci-podman' ? `localhost/${imageName}` : imageName],
          created: new Date().toISOString(),
          size: 1024,
        };
      },
      async buildImage() {
        return { exitCode: handle.online ? 0 : 1, error: handle.online ? undefined : 'offline' };
      },
      async listContainers() {
        if (!handle.online) return [];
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
        const found =
          containers.get(idOrName) ?? Array.from(containers.values()).find((c) => c.opts.name === idOrName);
        if (!found) return null;
        return {
          id: found.id,
          name: found.opts.name,
          imageId: `sha256:${params.engineKind}-img`,
          state: {
            status: found.running ? 'running' : 'exited',
            running: found.running,
            startedAt: new Date().toISOString(),
            finishedAt: null,
            exitCode: 0,
          },
          ports: {
            '6901/tcp': [{ hostIp: '127.0.0.1', hostPort: '6901' }],
            '9222/tcp': [{ hostIp: '127.0.0.1', hostPort: cdpPort }],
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
      async createContainer(opts) {
        const id = `${params.engineKind}-${containers.size + 1}`;
        handle.createCalls.push(opts);
        containers.set(id, { id, opts, running: false });
        return { id };
      },
      async startContainer(id) {
        const found = containers.get(id);
        if (found) found.running = true;
      },
      async stopContainer(id) {
        handle.stopCalls.push(id);
        const found = containers.get(id);
        if (found) found.running = false;
      },
      async removeContainer(id) {
        containers.delete(id);
      },
      async execCommand(_id, opts) {
        const cmdText = opts.cmd.join(' ');
        if (cmdText.includes('xprop')) {
          return { exitCode: 0, stdout: '_NET_SUPPORTING_WM_CHECK(WINDOW): window id # 0x200001\n', stderr: '', killed: false };
        }
        return { exitCode: 0, stdout: 'OK\n', stderr: '', killed: false };
      },
      async killExec() {},
      async checkWslStatus() {
        return { installed: null, version: null, distros: [] };
      },
      getVncProxyTarget() {
        return 'ws://127.0.0.1:6901/websockify';
      },
    },
    async close() {
      await new Promise<void>((resolve) => cdpServer.close(() => resolve()));
    },
  };
  return handle;
}

async function main(): Promise<void> {
  const tmpRoots: string[] = [];
  const mkTmp = (prefix: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tmpRoots.push(dir);
    return dir;
  };
  const prevPolicyEnv = process.env.CC_SANDBOX_POLICY_PATH;

  try {
    // ── Check 1: Podman-first priority when both Podman and containerd are online
    const podman1 = await createMockEngine({ engineKind: 'oci-podman', displayName: 'Podman', version: '5.3.0', online: true });
    const ctd1 = await createMockEngine({ engineKind: 'oci-containerd', displayName: 'containerd (nerdctl)', version: '2.0.0', online: true });
    const daemon1 = await createDaemonApp({
      dataDir: mkTmp('cc-t2-c1-'),
      port: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      healthCheckIntervalMs: 0,
      ociTransports: { 'oci-podman': podman1.transport, 'oci-containerd': ctd1.transport },
    });
    try {
      const snap = (await (await fetch(`${daemon1.url}/api/sandboxes/providers`)).json()) as SandboxRegistrySnapshot;
      assert.ok(!snap.providers.some((p) => (p.capabilities.providerId as string) === 'oci-docker'), 'oci-docker must be completely removed');
      assert.equal(snap.activeTier2ProviderId, 'oci-podman', 'Podman must be selected over containerd under auto_podman_first');

      const health = (await (await fetch(`${daemon1.url}/api/desktops/health`)).json()) as {
        available: boolean;
        engineKind?: string;
        engineName?: string;
      };
      assert.equal(health.available, true);
      assert.equal(health.engineKind, 'oci-podman');
      assert.equal(health.engineName, 'Podman');

      const createRes = await fetch(`${daemon1.url}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Podman Agent',
          division: 'Ops',
          role: 'Tester',
          environment: { mode: 'isolated_desktop' },
        }),
      });
      assert.equal(createRes.status, 201);
      const { agent } = (await createRes.json()) as { agent: AgentRecord };

      const wakeRes = await fetch(`${daemon1.url}/api/desktops/${agent.id}/wake`, { method: 'POST' });
      assert.equal(wakeRes.status, 200, `wake failed: ${await wakeRes.clone().text()}`);
      assert.equal(podman1.createCalls.length, 1, 'Container must be created on Podman');
      assert.equal(ctd1.createCalls.length, 0, 'containerd must NOT be touched when Podman is active');
      pass('1. Podman-first priority (oci-docker removed)', `selected=oci-podman, podmanCreates=1, ctdCreates=0`);
    } finally {
      await daemon1.close();
      await podman1.close();
      await ctd1.close();
    }

    // ── Check 2: Enterprise policy blocks containerd even when online ───────
    const podman2 = await createMockEngine({ engineKind: 'oci-podman', displayName: 'Podman', version: '5.3.0', online: false, installed: false });
    const ctd2 = await createMockEngine({ engineKind: 'oci-containerd', displayName: 'containerd (nerdctl)', version: '2.0.0', online: true });
    const dir2 = mkTmp('cc-t2-c2-');
    const policyFile2 = path.join(dir2, 'policy.json');
    fs.writeFileSync(policyFile2, JSON.stringify({ blockedProviders: ['oci-containerd'] }), 'utf-8');
    process.env.CC_SANDBOX_POLICY_PATH = policyFile2;

    const daemon2 = await createDaemonApp({
      dataDir: dir2,
      port: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      healthCheckIntervalMs: 0,
      ociTransports: { 'oci-podman': podman2.transport, 'oci-containerd': ctd2.transport },
    });
    try {
      const snap = (await (await fetch(`${daemon2.url}/api/sandboxes/providers`)).json()) as SandboxRegistrySnapshot;
      const ctdInfo = snap.providers.find((p) => p.capabilities.providerId === 'oci-containerd');
      assert.equal(ctdInfo?.health.status, 'blocked_by_policy');
      assert.equal(snap.activeTier2ProviderId, null, 'containerd must not be active when blocked by policy');

      const startBlocked = await fetch(`${daemon2.url}/api/environments/engine/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId: 'oci-containerd' }),
      });
      assert.equal(startBlocked.status, 403, 'Starting blocked oci-containerd must return 403');

      const isoAgent = ((await (
        await fetch(`${daemon2.url}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Blocked Iso', division: 'Ops', role: 'Tester', environment: { mode: 'isolated_desktop' } }),
        })
      ).json()) as { agent: AgentRecord }).agent;
      const wakeRes = await fetch(`${daemon2.url}/api/desktops/${isoAgent.id}/wake`, { method: 'POST' });
      assert.equal(wakeRes.status, 503, 'Wake must fail cleanly when only containerd is online and blocked');
      assert.equal(ctd2.createCalls.length, 0);

      // Tier 1 native agent continues unaffected
      const nativeAgent = daemon2.store.listAgents().find((a) => a.environment?.mode !== 'isolated_desktop')!;
      const resolvedNative = await daemon2.sandboxRegistry.resolveForAgent(nativeAgent);
      assert.equal(resolvedNative.tier, 'tier1_builtin');
      pass('2. Policy blocks containerd even when online', 'oci-containerd blocked_by_policy, start->403, wake->503, tier1 OK');
    } finally {
      delete process.env.CC_SANDBOX_POLICY_PATH;
      await daemon2.close();
      await podman2.close();
      await ctd2.close();
    }

    // ── Check 3: Dynamic fallback to containerd & live policy switch podman <-> containerd
    const podman3 = await createMockEngine({ engineKind: 'oci-podman', displayName: 'Podman', version: '5.3.0', online: false, installed: false });
    const ctd3 = await createMockEngine({ engineKind: 'oci-containerd', displayName: 'containerd (nerdctl)', version: '2.0.0', online: true });
    const daemon3 = await createDaemonApp({
      dataDir: mkTmp('cc-t2-c3-'),
      port: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      healthCheckIntervalMs: 0,
      ociTransports: {
        'oci-podman': podman3.transport,
        'oci-containerd': ctd3.transport,
      },
    });
    try {
      const snapAuto = (await (await fetch(`${daemon3.url}/api/sandboxes/providers`)).json()) as SandboxRegistrySnapshot;
      assert.equal(snapAuto.activeTier2ProviderId, 'oci-containerd', 'Should pick containerd when Podman offline');

      podman3.online = true;
      const snapPodman = (await (
        await fetch(`${daemon3.url}/api/sandboxes/policy`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ preferredOciEngine: 'podman' }),
        })
      ).json()) as SandboxRegistrySnapshot;
      assert.equal(snapPodman.activeTier2ProviderId, 'oci-podman', 'Live policy switch must select oci-podman without restart');

      const snapCtd = (await (
        await fetch(`${daemon3.url}/api/sandboxes/policy`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ preferredOciEngine: 'containerd' }),
        })
      ).json()) as SandboxRegistrySnapshot;
      assert.equal(snapCtd.activeTier2ProviderId, 'oci-containerd', 'Live policy switch must select oci-containerd without restart');
      const healthCtd = (await (await fetch(`${daemon3.url}/api/desktops/health`)).json()) as { engineKind?: string };
      assert.equal(healthCtd.engineKind, 'oci-containerd');
      pass('3. Dynamic fallback & live policy switch', 'auto->oci-containerd, podman<->containerd live switch OK');
    } finally {
      await daemon3.close();
      await podman3.close();
      await ctd3.close();
    }

    // ── Check 4: Tier2OciProvider hardening, networkMode:none & Podman localhost/ image prefix
    const podman4 = await createMockEngine({ engineKind: 'oci-podman', displayName: 'Podman', version: '5.3.0', online: true });
    try {
      const prov = new Tier2OciProvider('oci-podman', podman4.transport);
      const handle = await prov.create({
        agentId: 'ag-1',
        agentSlug: 'test-podman',
        workspaceHostDir: '/tmp/ws',
        workspaceAccess: 'read-write',
        sharedAccess: 'none',
        networkPolicy: { mode: 'none', hosts: [] },
        limits: { cpuCores: 1.5, memoryMb: 1024, pidsLimit: 128, defaultTimeoutMs: 30_000, maxOutputBytes: 65536 },
      });
      assert.equal(handle.providerId, 'oci-podman');
      const created = podman4.createCalls[0];
      assert.equal(created.networkMode, 'none');
      assert.equal(created.memoryBytes, 1024 * 1024 * 1024);
      assert.equal(created.pidsLimit, 128);
      assert.equal(created.binds[0], '/tmp/ws:/home/agent:rw');

      // Test OciHttpEngineClient localhost/ prefix retry for Podman image inspection
      const requestedPaths: string[] = [];
      class TestPodmanClient extends OciHttpEngineClient {
        constructor() {
          super({
            engineKind: 'oci-podman',
            displayName: 'Podman',
            endpoint: 'mock://none',
            cliBinary: 'podman',
            tryLocalhostImagePrefix: true,
          });
        }
        protected override async requestJson<T>(_m: string, reqPath: string): Promise<{ status: number; data: T }> {
          requestedPaths.push(reqPath);
          if (reqPath.includes('localhost%2F')) {
            return { status: 200, data: { Id: 'sha256:lh', RepoTags: ['localhost/command-center-desktop:latest'], Created: 'now', Size: 42 } as T };
          }
          return { status: 404, data: {} as T };
        }
      }
      const img = await new TestPodmanClient().inspectImage('command-center-desktop:latest');
      assert.ok(img && img.id === 'sha256:lh', 'Must resolve localhost/-prefixed Podman image');
      assert.equal(requestedPaths.length, 2);
      pass('4. Tier2OciProvider hardening & Podman localhost/ image tag', `networkMode=none, paths=${requestedPaths.length}`);
    } finally {
      await podman4.close();
    }

    // ── Check 5: desktop_start_engine 3-layer VM-only gate & Podman auto-start
    const podman5 = await createMockEngine({ engineKind: 'oci-podman', displayName: 'Podman', version: '5.3.0', online: false, installed: true });
    const daemon5 = await createDaemonApp({
      dataDir: mkTmp('cc-t2-c5-'),
      port: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      healthCheckIntervalMs: 0,
      ociTransports: { 'oci-podman': podman5.transport },
    });
    try {
      const nativeAg = daemon5.store.listAgents().find((a) => a.environment?.mode !== 'isolated_desktop')!;
      const isoAg = ((await (
        await fetch(`${daemon5.url}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Engine Starter VM',
            division: 'Ops',
            role: 'VM',
            approvalMode: 'smart_auto',
            environment: { mode: 'isolated_desktop' },
          }),
        })
      ).json()) as { agent: AgentRecord }).agent;

      const nativeTools = daemon5.toolRegistry.listAllowedToolsForAgent(nativeAg, { channelKind: 'dm' }).map((t) => t.name);
      assert.ok(!nativeTools.includes('desktop_start_engine'), 'Native agent must NOT see desktop_start_engine');

      const denied = await daemon5.toolRegistry.executeToolCall({
        agent: nativeAg,
        channelId: nativeAg.dmChannelId ?? 'dm',
        jobId: 'job-native-deny',
        callId: 'call-native-engine-deny',
        qualifiedName: 'desktop_start_engine',
        args: { waitForReady: true },
        turnTainted: false,
        signal: new AbortController().signal,
      });
      assert.equal(denied.decision, 'denied', 'Native agent must be runtime-denied desktop_start_engine');

      const isoTools = daemon5.toolRegistry.listAllowedToolsForAgent(isoAg, { channelKind: 'dm' }).map((t) => t.name);
      assert.ok(isoTools.includes('desktop_start_engine'), 'Isolated desktop agent must see desktop_start_engine');

      const bootRes = await daemon5.toolRegistry.executeToolCall({
        agent: isoAg,
        channelId: isoAg.dmChannelId ?? 'dm',
        jobId: 'job-iso-start',
        callId: 'call-iso-engine-start',
        qualifiedName: 'desktop_start_engine',
        args: { waitForReady: true, timeoutMs: 5_000 },
        turnTainted: false,
        signal: new AbortController().signal,
      });
      assert.equal(bootRes.decision, 'auto_approved');
      assert.equal(podman5.startEngineCalls, 1, 'Must invoke Podman startEngine()');
      assert.ok(bootRes.output?.includes('"engineKind":"oci-podman"'));
      assert.ok(bootRes.output?.includes('"ready":true'));

      const manualPolicy = evaluateToolCall({
        agent: { ...isoAg, approvalMode: 'manual' },
        qualifiedToolName: 'desktop_start_engine',
        rawToolName: 'desktop_start_engine',
        source: 'builtin',
        riskTier: 'WORKSPACE_WRITE',
        args: {},
        turnTainted: false,
        security: daemon5.store.getGlobalSettings().security,
      });
      assert.equal(manualPolicy.action, 'require_approval');

      const taintedPolicy = evaluateToolCall({
        agent: { ...isoAg, approvalMode: 'smart_auto' },
        qualifiedToolName: 'desktop_start_engine',
        rawToolName: 'desktop_start_engine',
        source: 'builtin',
        riskTier: 'WORKSPACE_WRITE',
        args: {},
        turnTainted: true,
        security: daemon5.store.getGlobalSettings().security,
      });
      assert.equal(taintedPolicy.action, 'require_approval');

      pass('5. desktop_start_engine 3-layer gate & Podman auto-start', 'native hidden/denied; podman started offline->online');
    } finally {
      await daemon5.close();
      await podman5.close();
    }

    // ── Check 6: Global stop-all stops active Podman desktop + Tier 1 exec ─
    const podman6 = await createMockEngine({ engineKind: 'oci-podman', displayName: 'Podman', version: '5.3.0', online: true });
    const daemon6 = await createDaemonApp({
      dataDir: mkTmp('cc-t2-c6-'),
      port: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      healthCheckIntervalMs: 0,
      ociTransports: { 'oci-podman': podman6.transport },
    });
    try {
      const nativeAg = daemon6.store.listAgents().find((a) => a.environment?.mode !== 'isolated_desktop')!;
      const isoAg = ((await (
        await fetch(`${daemon6.url}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'StopAll Podman VM', division: 'Ops', role: 'VM', environment: { mode: 'isolated_desktop' } }),
        })
      ).json()) as { agent: AgentRecord }).agent;

      const wake = await fetch(`${daemon6.url}/api/desktops/${isoAg.id}/wake`, { method: 'POST' });
      assert.equal(wake.status, 200);

      const sleepCmd = process.platform === 'win32' ? 'Start-Sleep -Seconds 30' : 'sleep 30';
      const pending = daemon6.environmentRuntime.runCommand(nativeAg, sleepCmd, { initiatedBy: 'agent', timeoutMs: 35_000 });
      await new Promise((r) => setTimeout(r, 350));

      const stopRes = await fetch(`${daemon6.url}/api/sandboxes/stop-all`, { method: 'POST' });
      assert.equal(stopRes.status, 200);
      const execOut = await pending;
      assert.equal(execOut.killed, true, 'Tier 1 exec must be killed');
      assert.ok(podman6.stopCalls.length >= 1, 'Active Podman container must be stopped');
      pass('6. Global stop-all across Tier 1 + Tier 2 Podman', `podmanStops=${podman6.stopCalls.length}, tier1Killed=true`);
    } finally {
      await daemon6.close();
      await podman6.close();
    }

    console.log('\n[verify:sandbox-tier2] ALL 6/6 CHECKS PASSED.');
  } finally {
    if (prevPolicyEnv === undefined) delete process.env.CC_SANDBOX_POLICY_PATH;
    else process.env.CC_SANDBOX_POLICY_PATH = prevPolicyEnv;
    for (const dir of tmpRoots) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error('[verify:sandbox-tier2] FAILED:', err);
  process.exit(1);
});
