import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import type {
  AgentRecord,
  ContainerEngineHealthStatus,
  DesktopContainerState,
  SandboxRegistrySnapshot,
} from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import type {
  CreateOciContainerOptions,
  OciContainerInspect,
  OciEngineKind,
  OciEngineTransport,
} from '../env/ociTransport.js';
import { ContextBuilder } from '../runtime/contextBuilder.js';
import { EventBus } from '../runtime/eventBus.js';
import { BUILTIN_TOOL_CATALOG, executeBuiltInTool } from '../tools/builtinTools.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');

function pass(label: string, detail?: string): void {
  console.log(`[PASS] ${label}${detail ? ` — ${detail}` : ''}`);
}

interface MockEngineHandle {
  transport: OciEngineTransport;
  online: boolean;
  installed: boolean;
  startEngineCalls: number;
  startDelayMs: number;
  close(): Promise<void>;
}

async function createMockEngine(params: {
  engineKind: OciEngineKind;
  displayName: string;
  version: string;
  online: boolean;
  installed?: boolean;
  startDelayMs?: number;
}): Promise<MockEngineHandle> {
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
    startEngineCalls: 0,
    startDelayMs: params.startDelayMs ?? 120,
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
        await new Promise<void>((resolve) => setTimeout(resolve, handle.startDelayMs));
        handle.online = true;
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
        containers.set(id, { id, opts, running: false });
        return { id };
      },
      async startContainer(id) {
        const found = containers.get(id);
        if (found) found.running = true;
      },
      async stopContainer(id) {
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
        return { exitCode: 0, stdout: '/home/agent\n', stderr: '', killed: false };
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

interface SseSubscription {
  events: Array<{ type: string; data: Record<string, unknown> }>;
  close(): void;
}

function subscribeSse(baseUrl: string): Promise<SseSubscription> {
  return new Promise((resolve, reject) => {
    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    const req = http.get(`${baseUrl}/api/events`, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        buf += chunk;
        const parts = buf.split('\n\n');
        buf = parts.pop() ?? '';
        for (const frame of parts) {
          let eventType = 'message';
          const dataLines: string[] = [];
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) eventType = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length > 0) {
            try {
              const parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
              events.push({ type: eventType, data: parsed });
            } catch {
              // ignore non-JSON keepalives
            }
          }
        }
      });
      resolve({
        events,
        close() {
          res.destroy();
          req.destroy();
        },
      });
    });
    req.on('error', (err) => {
      reject(err);
    });
  });
}

function mkTmp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function main(): Promise<void> {
  const tmpDirs: string[] = [];
  const makeTmp = (prefix: string) => {
    const d = mkTmp(prefix);
    tmpDirs.push(d);
    return d;
  };

  try {
    // ── Check 1 (#71): Lazy initial engine health check + PATCH agent -> isolated_desktop SSE sync ──
    const podman1 = await createMockEngine({
      engineKind: 'oci-podman',
      displayName: 'Podman',
      version: '5.3.1',
      online: true,
      installed: true,
    });
    const daemon1 = await createDaemonApp({
      dataDir: makeTmp('cc-w6-c1-'),
      host: '127.0.0.1',
      port: 0,
      healthCheckIntervalMs: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      ociTransports: { 'oci-podman': podman1.transport },
    });
    try {
      const base = daemon1.url;
      // Create an isolated_desktop agent WITHOUT calling /api/desktops/health first
      const isoCreate = (await (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Wave6 Iso 1',
            division: 'QA',
            role: 'Desktop',
            environment: { mode: 'isolated_desktop' },
          }),
        })
      ).json()) as { agent: AgentRecord };
      const isoAgent = isoCreate.agent;

      const listRes = (await (await fetch(`${base}/api/desktops`)).json()) as {
        desktops: DesktopContainerState[];
      };
      const foundList = listRes.desktops.find((d) => d.agentId === isoAgent.id);
      assert.ok(foundList, 'GET /api/desktops must include isolated_desktop agent');
      assert.equal(foundList.status, 'asleep', 'GET /api/desktops must probe engine health and report asleep');

      const singleRes = (await (await fetch(`${base}/api/desktops/${isoAgent.id}`)).json()) as {
        desktop: DesktopContainerState;
      };
      assert.equal(singleRes.desktop.status, 'asleep', 'GET /api/desktops/:id must report asleep');

      // Convert a native agent to isolated_desktop via PATCH while subscribed to SSE
      const nativeCreate = (await (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Wave6 Converted',
            division: 'QA',
            role: 'Converter',
          }),
        })
      ).json()) as { agent: AgentRecord };
      const convertedId = nativeCreate.agent.id;

      const sse = await subscribeSse(base);
      try {
        const patchRes = await fetch(`${base}/api/agents/${convertedId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ environment: { mode: 'isolated_desktop' } }),
        });
        assert.equal(patchRes.status, 200);
        await new Promise((r) => setTimeout(r, 120));

        const stateEv = sse.events.find(
          (e) =>
            (e.type === 'desktop_state' && e.data.agentId === convertedId && e.data.status === 'asleep') ||
            (e.data.type === 'desktop_state' &&
              (e.data.data as DesktopContainerState | undefined)?.agentId === convertedId &&
              (e.data.data as DesktopContainerState | undefined)?.status === 'asleep'),
        );
        assert.ok(stateEv, 'PATCH to isolated_desktop must emit desktop_state SSE event with status=asleep');
      } finally {
        sse.close();
      }

      const listAfterPatch = (await (await fetch(`${base}/api/desktops`)).json()) as {
        desktops: DesktopContainerState[];
      };
      const foundConverted = listAfterPatch.desktops.find((d) => d.agentId === convertedId);
      assert.ok(foundConverted, 'GET /api/desktops must include newly converted isolated_desktop agent');
      assert.equal(foundConverted.status, 'asleep');

      const appTsx = fs.readFileSync(path.join(repoRoot, 'apps/web/src/App.tsx'), 'utf8');
      const agentUpdatedIdx = appTsx.indexOf("case 'agent_updated':");
      assert.ok(agentUpdatedIdx >= 0, "App.tsx must contain case 'agent_updated':");
      const agentUpdatedSlice = appTsx.slice(agentUpdatedIdx, agentUpdatedIdx + 600);
      assert.ok(
        agentUpdatedSlice.includes('listDesktops') && agentUpdatedSlice.includes('isolated_desktop'),
        "App.tsx case 'agent_updated': must refresh listDesktops() for isolated_desktop",
      );
      pass('1. #71 Initial engine health probe & PATCH isolated_desktop SSE sync');
    } finally {
      await daemon1.close();
      await podman1.close();
    }

    // ── Check 2 (#67): Deduplicated engine start, waitForReady, autoStartEngine wake, and UI guards ──
    const podman2 = await createMockEngine({
      engineKind: 'oci-podman',
      displayName: 'Podman',
      version: '5.3.1',
      online: false,
      installed: true,
      startDelayMs: 120,
    });
    const daemon2 = await createDaemonApp({
      dataDir: makeTmp('cc-w6-c2-'),
      host: '127.0.0.1',
      port: 0,
      healthCheckIntervalMs: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      ociTransports: { 'oci-podman': podman2.transport },
    });
    try {
      const base = daemon2.url;
      const isoAgent = ((await (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Wave6 Recovery',
            division: 'Ops',
            role: 'Recovery',
            environment: { mode: 'isolated_desktop' },
          }),
        })
      ).json()) as { agent: AgentRecord }).agent;

      // Default wake MUST still return 503 + engine_offline
      const wakeFail = await fetch(`${base}/api/desktops/${isoAgent.id}/wake`, { method: 'POST' });
      assert.equal(wakeFail.status, 503, 'Default POST /wake without autoStartEngine must return 503');
      const stateAfterFail = (await (await fetch(`${base}/api/desktops/${isoAgent.id}`)).json()) as {
        desktop: DesktopContainerState;
      };
      assert.equal(stateAfterFail.desktop.status, 'engine_offline');

      // Two simultaneous POST /api/environments/engine/start requests deduplicate to 1 startEngine() call
      const sse2 = await subscribeSse(base);
      try {
        const [r1, r2] = await Promise.all([
          fetch(`${base}/api/environments/engine/start`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ providerId: 'oci-podman', waitForReady: true }),
          }),
          fetch(`${base}/api/environments/engine/start`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ providerId: 'oci-podman', waitForReady: true }),
          }),
        ]);
        const j1 = (await r1.json()) as {
          ok: boolean;
          started: boolean;
          ready: boolean;
          health?: ContainerEngineHealthStatus;
          sandboxSnapshot?: SandboxRegistrySnapshot;
        };
        const j2 = (await r2.json()) as typeof j1;

        assert.equal(podman2.startEngineCalls, 1, 'Concurrent engine/start calls must deduplicate to 1');
        assert.equal(j1.ok, true);
        assert.equal(j1.started, true);
        assert.equal(j1.ready, true);
        assert.equal(j1.health?.available, true);
        assert.equal(j1.sandboxSnapshot?.activeTier2ProviderId, 'oci-podman');
        assert.equal(j2.ok, true);
        assert.equal(j2.ready, true);
        assert.equal(j2.health?.available, true);
        assert.equal(j2.sandboxSnapshot?.activeTier2ProviderId, 'oci-podman');

        await new Promise((r) => setTimeout(r, 80));
        const transitioned = sse2.events.find(
          (e) =>
            (e.type === 'desktop_state' && e.data.agentId === isoAgent.id && e.data.status === 'asleep') ||
            (e.data.type === 'desktop_state' &&
              (e.data.data as DesktopContainerState | undefined)?.agentId === isoAgent.id &&
              (e.data.data as DesktopContainerState | undefined)?.status === 'asleep'),
        );
        assert.ok(transitioned, 'Engine start must emit desktop_state transition to asleep via SSE');
      } finally {
        sse2.close();
      }

      // Flip back to offline/installed and wake with autoStartEngine: true
      podman2.online = false;
      const callsBeforeWake = podman2.startEngineCalls;
      const wakeAuto = await fetch(`${base}/api/desktops/${isoAgent.id}/wake`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoStartEngine: true }),
      });
      assert.equal(wakeAuto.status, 200, 'Wake with autoStartEngine:true must auto-start engine and return 200');
      const wakeAutoJson = (await wakeAuto.json()) as { desktop: DesktopContainerState };
      assert.equal(wakeAutoJson.desktop.status, 'running');
      assert.equal(podman2.startEngineCalls, callsBeforeWake + 1, 'Expected autoStartEngine to start Podman once');

      // Static UI guards
      const livePanelSrc = fs.readFileSync(
        path.join(repoRoot, 'apps/web/src/components/env/LiveDesktopPanel.tsx'),
        'utf8',
      );
      assert.ok(livePanelSrc.includes('desktop-start-engine-btn'), 'LiveDesktopPanel must have desktop-start-engine-btn');
      assert.ok(livePanelSrc.includes('desktop-start-and-wake-btn'), 'LiveDesktopPanel must have desktop-start-and-wake-btn');
      assert.ok(!livePanelSrc.includes('crosshair'), 'LiveDesktopPanel must NEVER contain crosshair');

      const settingsModalSrc = fs.readFileSync(
        path.join(repoRoot, 'apps/web/src/components/modals/GlobalSettingsModal.tsx'),
        'utf8',
      );
      assert.ok(settingsModalSrc.includes('startingEngineId'), 'GlobalSettingsModal must track startingEngineId');
      assert.ok(settingsModalSrc.includes('env-top-start-engine-btn'), 'GlobalSettingsModal must have env-top-start-engine-btn');
      assert.ok(
        !settingsModalSrc.includes('click Recheck once it finishes booting'),
        'GlobalSettingsModal must not contain stale manual recheck copy',
      );
      pass('2. #67 Deduplicated engine start, waitForReady, autoStartEngine wake & UI guards');
    } finally {
      await daemon2.close();
      await podman2.close();
    }

    // ── Check 3 (#68): Containerfile Chromium wrapper & entrypoint direct binary ──
    const containerfile = fs.readFileSync(path.join(repoRoot, 'containers/desktop-image/Containerfile'), 'utf8');
    assert.ok(containerfile.includes('/usr/local/bin/chromium'), 'Containerfile must install /usr/local/bin/chromium wrapper');
    assert.ok(containerfile.includes('--no-sandbox'), 'Chromium wrapper must pass --no-sandbox');
    assert.ok(containerfile.includes('--test-type'), 'Chromium wrapper must pass --test-type');
    assert.ok(containerfile.includes('--disable-gpu'), 'Chromium wrapper must pass --disable-gpu');
    assert.ok(containerfile.includes('--disable-dev-shm-usage'), 'Chromium wrapper must pass --disable-dev-shm-usage');
    assert.ok(containerfile.includes('--user-data-dir'), 'Chromium wrapper must pass --user-data-dir');
    assert.ok(containerfile.includes('chmod +x /usr/local/bin/chromium'), 'Chromium wrapper must be executable');
    assert.ok(
      containerfile.includes('/usr/share/applications/chromium.desktop'),
      'Containerfile must patch /usr/share/applications/chromium.desktop',
    );
    const entrypoint = fs.readFileSync(path.join(repoRoot, 'containers/desktop-image/entrypoint.sh'), 'utf8');
    assert.ok(entrypoint.includes('/usr/bin/chromium'), 'entrypoint.sh must invoke /usr/bin/chromium directly');
    pass('3. #68 Desktop image Chromium wrapper & entrypoint direct invocation');

    // ── Check 4 (#69): Mode-tailored terminal_exec descriptor, ContextBuilder & runtimeKind/cwd output ──
    const podman4 = await createMockEngine({
      engineKind: 'oci-podman',
      displayName: 'Podman',
      version: '5.3.1',
      online: true,
      installed: true,
    });
    const daemon4 = await createDaemonApp({
      dataDir: makeTmp('cc-w6-c4-'),
      host: '127.0.0.1',
      port: 0,
      healthCheckIntervalMs: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      ociTransports: { 'oci-podman': podman4.transport },
    });
    try {
      const nativeAgent = daemon4.store.listAgents().find((a) => a.environment?.mode !== 'isolated_desktop')!;
      assert.ok(nativeAgent, 'Need native agent');
      const isoAgent = ((await (
        await fetch(`${daemon4.url}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Wave6 Term Boundary',
            division: 'QA',
            role: 'Tester',
            environment: { mode: 'isolated_desktop' },
          }),
        })
      ).json()) as { agent: AgentRecord }).agent;

      const staticTermBefore = JSON.stringify(BUILTIN_TOOL_CATALOG.find((t) => t.name === 'terminal_exec'));

      const nativeTools = daemon4.toolRegistry.listAllowedToolsForAgent(nativeAgent);
      const nativeTerm = nativeTools.find((t) => t.name === 'terminal_exec');
      assert.ok(nativeTerm, 'Native agent must have terminal_exec');
      assert.ok(nativeTerm.description.includes('files/'), 'Native terminal_exec description must mention files/');
      assert.ok(!nativeTerm.description.includes('/home/agent'), 'Native terminal_exec description must NOT mention /home/agent');

      const isoTools = daemon4.toolRegistry.listAllowedToolsForAgent(isoAgent);
      const isoTerm = isoTools.find((t) => t.name === 'terminal_exec');
      assert.ok(isoTerm, 'Isolated agent must have terminal_exec');
      assert.ok(isoTerm.description.includes('/home/agent'), 'Isolated terminal_exec must mention /home/agent');
      assert.ok(isoTerm.description.includes('desktop_exec'), 'Isolated terminal_exec must mention desktop_exec');
      assert.ok(isoTerm.description.includes('workspace_*'), 'Isolated terminal_exec must mention workspace_*');
      assert.ok(isoTerm.description.includes('attachment_*'), 'Isolated terminal_exec must mention attachment_*');

      const staticTermAfter = JSON.stringify(BUILTIN_TOOL_CATALOG.find((t) => t.name === 'terminal_exec'));
      assert.equal(staticTermAfter, staticTermBefore, 'Static BUILTIN_TOOL_CATALOG must NOT be mutated');

      const cb = new ContextBuilder(daemon4.store, daemon4.workspaces, daemon4.vaultService, daemon4.composioService);
      const sysPrompt = cb.buildSystemPrompt(isoAgent);
      assert.ok(sysPrompt.includes('`terminal_exec` and `desktop_exec`'), 'System prompt must clarify terminal_exec/desktop_exec boundary');
      assert.ok(sysPrompt.includes('workspace_*') && sysPrompt.includes('attachment_*'), 'System prompt must mention workspace_* and attachment_*');

      const localBus = new EventBus();
      const nativeExecRes = await executeBuiltInTool(
        'terminal_exec',
        { command: process.platform === 'win32' ? 'echo hi' : 'pwd' },
        {
          agent: nativeAgent,
          store: daemon4.store,
          workspaces: daemon4.workspaces,
          eventBus: localBus,
          environmentRuntime: daemon4.environmentRuntime,
          desktopRuntime: daemon4.desktopRuntime,
        },
      );
      const nativeParsed = JSON.parse(nativeExecRes.output) as { cwd?: string; runtimeKind?: string };
      assert.equal(nativeParsed.runtimeKind, 'local', 'Native terminal_exec must return runtimeKind=local');
      assert.ok(typeof nativeParsed.cwd === 'string' && nativeParsed.cwd.length > 0, 'Native terminal_exec must return cwd');

      const isoExecRes = await executeBuiltInTool(
        'terminal_exec',
        { command: 'pwd' },
        {
          agent: isoAgent,
          store: daemon4.store,
          workspaces: daemon4.workspaces,
          eventBus: localBus,
          environmentRuntime: daemon4.environmentRuntime,
          desktopRuntime: daemon4.desktopRuntime,
        },
      );
      const isoParsed = JSON.parse(isoExecRes.output) as { cwd?: string; runtimeKind?: string };
      assert.equal(isoParsed.runtimeKind, 'container', 'Isolated terminal_exec must return runtimeKind=container');
      assert.equal(isoParsed.cwd, '/home/agent', 'Isolated terminal_exec must return cwd=/home/agent');

      pass('4. #69 Mode-tailored terminal_exec, ContextBuilder boundary & cwd/runtimeKind metadata');
    } finally {
      await daemon4.close();
      await podman4.close();
    }

    console.log('\nAll Wave 6 bug checks passed!');
  } finally {
    for (const d of tmpDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
