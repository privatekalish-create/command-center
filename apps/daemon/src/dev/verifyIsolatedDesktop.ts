import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium, type BrowserContext } from 'playwright-core';
import type {
  AgentRecord,
  ContainerEngineHealthStatus,
  DesktopContainerState,
  GlobalSettings,
} from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import { detectBrowserExecutable } from '../browser/browserManager.js';
import { evaluateToolCall } from '../safety/policyEngine.js';
import {
  OciHttpEngineClient,
  type CreateOciContainerOptions,
  type OciContainerInspect,
  type OciContainerSummary,
  type OciEngineTransport,
  type OciExecOptions,
  type OciExecResult,
  type OciImageInfo,
  type WslStatusInfo,
} from '../env/ociTransport.js';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function pass(name: string, detail?: string): void {
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<{ status: number; data: T }> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

// Minimal RFC 6455 loopback WebSocket echo server for testing /ws/desktop/:agentId/vnc proxy
function createMockVncWsServer(): Promise<{ port: number; receivedFrames: Buffer[]; close: () => Promise<void> }> {
  const receivedFrames: Buffer[] = [];
  const sockets = new Set<net.Socket>();
  const server = http.createServer();
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  server.on('upgrade', (req, socket) => {
    sockets.add(socket as net.Socket);
    socket.on('close', () => sockets.delete(socket as net.Socket));
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    let buf = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        if (opcode === 0x08) {
          socket.end();
          return;
        }
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < offset + maskLen + len) return;
        const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len));
        if (masked) {
          const mask = buf.subarray(offset, offset + 4);
          for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
        }
        receivedFrames.push(payload);
        // Echo back server->client unmasked binary frame
        const hdr = Buffer.from([0x82, payload.length]);
        socket.write(Buffer.concat([hdr, payload]));
        buf = buf.subarray(offset + maskLen + len);
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        port,
        receivedFrames,
        close: () =>
          new Promise<void>((r) => {
            for (const s of sockets) s.destroy();
            sockets.clear();
            server.close(() => r());
          }),
      });
    });
  });
}

interface MockContainerRecord {
  id: string;
  opts: CreateOciContainerOptions;
  running: boolean;
  cdpPort: number | null;
  vncPort: number | null;
  cdpContext: BrowserContext | null;
  vncServer: { port: number; receivedFrames: Buffer[]; close: () => Promise<void> } | null;
  execLog: string[][];
  killedTags: string[];
  startedAt: string | null;
  lastCreatedAt: string;
}

class MockOciTransport implements OciEngineTransport {
  public readonly engineKind = 'oci-podman' as const;
  public readonly displayName = 'Podman';
  public readonly endpoint = 'mock://podman-engine';
  public online = true;
  public imagePresent = true;
  public containers = new Map<string, MockContainerRecord>();
  public execAbortedCount = 0;
  public startEngineCalls = 0;

  async ping(): Promise<boolean> {
    return this.online;
  }

  isInstalled(): boolean {
    return true;
  }

  async startEngine(): Promise<{ started: boolean; error?: string }> {
    this.startEngineCalls += 1;
    setTimeout(() => {
      this.online = true;
    }, 60).unref?.();
    return { started: true };
  }

  async getVersion() {
    return this.online ? { version: '5.3.0-mock', apiVersion: '1.47' } : null;
  }

  async inspectImage(imageName: string): Promise<OciImageInfo | null> {
    if (!this.online || !this.imagePresent) return null;
    return { id: 'sha256:mockimg', repoTags: [imageName], created: new Date().toISOString(), size: 900_000_000 };
  }

  async buildImage(params: {
    contextDir: string;
    imageName: string;
    onLog: (line: string) => void;
  }): Promise<{ exitCode: number }> {
    params.onLog(`[mock] Building ${params.imageName} from ${params.contextDir}`);
    this.imagePresent = true;
    return { exitCode: 0 };
  }

  async listContainers(): Promise<OciContainerSummary[]> {
    return Array.from(this.containers.values()).map((c) => ({
      id: c.id,
      names: [`/${c.opts.name}`],
      image: c.opts.image,
      state: c.running ? 'running' : 'exited',
      status: c.running ? 'Up' : 'Exited',
      labels: c.opts.labels,
    }));
  }

  private find(idOrName: string): MockContainerRecord | undefined {
    return this.containers.get(idOrName) ?? Array.from(this.containers.values()).find((c) => c.opts.name === idOrName);
  }

  async inspectContainer(idOrName: string): Promise<OciContainerInspect | null> {
    const c = this.find(idOrName);
    if (!c) return null;
    return {
      id: c.id,
      name: c.opts.name,
      state: {
        status: c.running ? 'running' : 'exited',
        running: c.running,
        startedAt: c.startedAt,
        finishedAt: null,
        exitCode: c.running ? null : 0,
      },
      ports: c.running
        ? {
            '6901/tcp': [{ hostIp: '127.0.0.1', hostPort: String(c.vncPort) }],
            '9222/tcp': [{ hostIp: '127.0.0.1', hostPort: String(c.cdpPort) }],
          }
        : {},
      mounts: c.opts.binds.map((b) => {
        const parts = b.split(':');
        const mode = parts[parts.length - 1];
        const dest = parts[parts.length - 2];
        const src = parts.slice(0, -2).join(':');
        return { source: src, destination: dest, rw: mode !== 'ro' };
      }),
      env: c.opts.env,
      hostConfig: {
        memory: c.opts.memoryBytes,
        nanoCpus: c.opts.nanoCpus,
        pidsLimit: c.opts.pidsLimit,
        capDrop: ['ALL'],
        securityOpt: ['no-new-privileges:true'],
      },
    };
  }

  async createContainer(opts: CreateOciContainerOptions): Promise<{ id: string }> {
    const id = `mock-${crypto.randomUUID().slice(0, 12)}`;
    this.containers.set(id, {
      id,
      opts,
      running: false,
      cdpPort: null,
      vncPort: null,
      cdpContext: null,
      vncServer: null,
      execLog: [],
      killedTags: [],
      startedAt: null,
      lastCreatedAt: new Date().toISOString(),
    });
    return { id };
  }

  async startContainer(id: string): Promise<void> {
    const c = this.find(id);
    if (!c) throw new Error(`Container not found: ${id}`);
    if (c.running) return;
    const homeBind = c.opts.binds.find((b) => b.includes(':/home/agent:'));
    const homeDir = homeBind ? homeBind.slice(0, homeBind.indexOf(':/home/agent:')) : fs.mkdtempSync(path.join(os.tmpdir(), 'cc-mock-home-'));
    const profileDir = path.join(homeDir, '.config', 'chromium-profile');
    fs.mkdirSync(profileDir, { recursive: true });
    const cdpPort = await getFreePort();
    const executablePath = detectBrowserExecutable();
    const ctx = await chromium.launchPersistentContext(profileDir, {
      headless: true,
      executablePath: executablePath || undefined,
      args: [`--remote-debugging-port=${cdpPort}`, '--no-first-run', '--no-default-browser-check'],
    });
    const vnc = await createMockVncWsServer();
    c.cdpContext = ctx;
    c.cdpPort = cdpPort;
    c.vncServer = vnc;
    c.vncPort = vnc.port;
    c.running = true;
    c.startedAt = new Date().toISOString();
  }

  async stopContainer(id: string): Promise<void> {
    const c = this.find(id);
    if (!c || !c.running) return;
    c.running = false;
    try { await c.cdpContext?.close(); } catch {}
    try { await c.vncServer?.close(); } catch {}
    c.cdpContext = null;
    c.vncServer = null;
    c.cdpPort = null;
    c.vncPort = null;
  }

  async removeContainer(id: string): Promise<void> {
    await this.stopContainer(id);
    const c = this.find(id);
    if (c) this.containers.delete(c.id);
  }

  async execCommand(containerId: string, opts: OciExecOptions): Promise<OciExecResult> {
    const c = this.find(containerId);
    if (!c || !c.running) throw new Error('Container not running');
    c.execLog.push(opts.cmd);

    const cmdJoined = opts.cmd.join(' ');
    if (cmdJoined.includes('SLEEP_LONG')) {
      return new Promise<OciExecResult>((resolve) => {
        const onAbort = () => {
          this.execAbortedCount += 1;
          resolve({ exitCode: null, stdout: '', stderr: 'killed', killed: true });
        };
        opts.signal?.addEventListener('abort', onAbort, { once: true });
        setTimeout(() => {
          opts.signal?.removeEventListener('abort', onAbort);
          resolve({ exitCode: 0, stdout: 'finished', stderr: '', killed: false });
        }, 10_000).unref?.();
      });
    }
    const out = `MOCK_EXEC:${cmdJoined}\n`;
    opts.onStdout?.(out);
    return { exitCode: 0, stdout: out, stderr: '', killed: false };
  }

  async killExec(containerId: string, pidTag: string): Promise<void> {
    const c = this.find(containerId);
    if (c) c.killedTags.push(pidTag);
  }

  async checkWslStatus(): Promise<WslStatusInfo> {
    return { installed: true, version: '2', distros: ['Ubuntu-Mock'] };
  }

  getVncProxyTarget(container: OciContainerInspect): string | null {
    const p = container.ports['6901/tcp']?.[0]?.hostPort;
    return p ? `ws://127.0.0.1:${p}/websockify` : null;
  }

  async captureScreenshot(): Promise<Buffer> {
    return TINY_PNG;
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function startFixtureWebServer(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/set-cookie') {
      const val = url.searchParams.get('v') ?? 'none';
      res.setHeader('Set-Cookie', `cc_iso=${encodeURIComponent(val)}; Path=/; Max-Age=86400; HttpOnly`);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<html><body>COOKIE_SET</body></html>');
      return;
    }
    if (url.pathname === '/read-cookie') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(`<html><body>COOKIE_VAL:${escapeHtml(req.headers.cookie ?? '')}</body></html>`);
      return;
    }
    if (url.pathname === '/login') {
      res.setHeader('Content-Type', 'text/html');
      res.end(`<html><body><form><input id="user" name="user" /><input id="pass" type="password" name="pass" /><button id="sub" type="button" onclick="document.body.dataset.u=user.value;document.body.dataset.p=pass.value.length">Login</button></form></body></html>`);
      return;
    }
    if (url.pathname === '/checkout') {
      res.setHeader('Content-Type', 'text/html');
      res.end(`<html><body><input id="card" name="cc-number" /><input id="cvv" name="cvv" /></body></html>`);
      return;
    }
    res.end('ok');
  });
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((r) => srv.close(() => r())),
      });
    });
  });
}

function openWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    ws.addEventListener('open', () => resolve(ws), { once: true });
    ws.addEventListener('error', (err) => reject(err), { once: true });
  });
}

async function main(): Promise<void> {
  // ── Check 1: Real host container engine offline fallback ───────────────────
  const offlineDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-iso-offline-'));
  const offlineDaemon = await createDaemonApp({
    dataDir: offlineDir,
    host: '127.0.0.1',
    port: 0,
    healthCheckIntervalMs: 0,
    serveWeb: false,
    autoConnectMcp: false,
    startScheduler: false,
    ociTransports: {},
  });
  try {
    const h = await jsonFetch<ContainerEngineHealthStatus>(`${offlineDaemon.url}/api/desktops/health`);
    assert.equal(h.status, 200);
    assert.ok(typeof h.data.wslConfigSnippet === 'string' && h.data.wslConfigSnippet.includes('autoMemoryReclaim=gradual'));
    assert.equal(typeof h.data.wslConfigExists, 'boolean');
    if (!h.data.available) {
      const buildRes = await jsonFetch<{ running: boolean; exitCode: number | null; error: string | null }>(
        `${offlineDaemon.url}/api/desktops/image/build`,
        { method: 'POST' },
      );
      assert.equal(buildRes.status, 200);
      assert.equal(buildRes.data.running, false, 'Build must NOT stay stuck running when container engine is offline');
      assert.equal(buildRes.data.exitCode, 1);
      assert.ok(buildRes.data.error?.toLowerCase().includes('offline'));
      const ag = await jsonFetch<{ agent: AgentRecord }>(`${offlineDaemon.url}/api/agents`, {
        method: 'POST',
        body: JSON.stringify({ name: 'Offline Iso', division: 'Ops', role: 'Tester', environment: { mode: 'isolated_desktop' } }),
      });
      assert.equal(ag.status, 201);
      const wake = await jsonFetch<{ error: string }>(`${offlineDaemon.url}/api/desktops/${ag.data.agent.id}/wake`, { method: 'POST' });
      assert.equal(wake.status, 503);
      const st = await jsonFetch<{ desktop: DesktopContainerState }>(`${offlineDaemon.url}/api/desktops/${ag.data.agent.id}`);
      assert.equal(st.data.desktop.status, 'engine_offline');
      // Native agent still works fine
      const nativeAg = await jsonFetch<{ agent: AgentRecord }>(`${offlineDaemon.url}/api/agents`, {
        method: 'POST',
        body: JSON.stringify({ name: 'Native Still Works', division: 'Ops', role: 'Native' }),
      });
      assert.equal(nativeAg.status, 201);
      assert.equal(nativeAg.data.agent.environment?.mode, 'native');
    }
    pass('1. Real container engine offline fallback & .wslconfig snippet', h.data.available ? 'Engine online' : 'engine_offline graceful + native unaffected');
  } finally {
    await offlineDaemon.close();
    fs.rmSync(offlineDir, { recursive: true, force: true });
  }

  // ── Checks 2–10 with MockOciTransport (real Playwright CDP + real WS VNC + real FS mounts)
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-iso-mock-'));
  const mockOci = new MockOciTransport();
  const fixture = await startFixtureWebServer();
  const bearerToken = 'test-bearer-secret-token';
  const daemon = await createDaemonApp({
    dataDir: tempDir,
    host: '127.0.0.1',
    port: 0,
    bearerToken,
    healthCheckIntervalMs: 0,
    serveWeb: false,
    autoConnectMcp: false,
    startScheduler: false,
    ociTransports: { 'oci-podman': mockOci },
  });

  try {
    // Enable bearer auth checks cleanly for WS test later (Check 7)
    const authHdr = { Authorization: `Bearer ${bearerToken}` };

    // Create 2 isolated_desktop agents: Alpha (shared=none) and Beta (shared=read-only)
    const alphaRes = await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents`, {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({
        name: 'Alpha Desktop',
        division: 'Ops',
        role: 'Isolated A',
        environment: { mode: 'isolated_desktop', mountSharedFolder: 'none', memoryLimitMb: 1536, cpuCores: 1.5 },
      }),
    });
    const betaRes = await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents`, {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({
        name: 'Beta Desktop',
        division: 'Ops',
        role: 'Isolated B',
        environment: { mode: 'isolated_desktop', mountSharedFolder: 'read-only' },
      }),
    });
    assert.equal(alphaRes.status, 201);
    assert.equal(betaRes.status, 201);
    const alpha = alphaRes.data.agent;
    const beta = betaRes.data.agent;

    // ── Check 2: Two-agent isolation (files, traversal, shared mount, separate cookies)
    await jsonFetch(`${daemon.url}/api/env/${alpha.id}/files/upload`, {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({ scope: 'workspace', path: 'Documents/alpha-secret.txt', dataBase64: Buffer.from('ALPHA_ONLY_42').toString('base64') }),
    });
    const travRes = await fetch(`${daemon.url}/api/env/${beta.id}/files/content?scope=workspace&path=${encodeURIComponent('../../' + alpha.id + '/desktop-home/Documents/alpha-secret.txt')}`, { headers: authHdr });
    assert.equal(travRes.status, 403);
    const alphaSharedBlocked = await jsonFetch(`${daemon.url}/api/env/${alpha.id}/files/upload`, {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({ scope: 'shared', path: 'nope.txt', dataBase64: Buffer.from('no').toString('base64') }),
    });
    assert.equal(alphaSharedBlocked.status, 403);
    fs.writeFileSync(path.join(tempDir, 'shared', 'shared-doc.txt'), 'SHARED_OK');
    const betaSharedRead = await fetch(`${daemon.url}/api/env/${beta.id}/files/content?scope=shared&path=shared-doc.txt`, { headers: authHdr });
    assert.equal(betaSharedRead.status, 200);
    const betaSharedWrite = await jsonFetch(`${daemon.url}/api/env/${beta.id}/files/upload`, {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({ scope: 'shared', path: 'ro-fail.txt', dataBase64: Buffer.from('x').toString('base64') }),
    });
    assert.equal(betaSharedWrite.status, 403);

    // Wake both and test separate Chromium cookies over CDP bridge!
    const alphaWake = await jsonFetch<{ desktop: DesktopContainerState }>(`${daemon.url}/api/desktops/${alpha.id}/wake`, { method: 'POST', headers: authHdr });
    const betaWake = await jsonFetch<{ desktop: DesktopContainerState }>(`${daemon.url}/api/desktops/${beta.id}/wake`, { method: 'POST', headers: authHdr });
    assert.equal(alphaWake.status, 200, `alphaWake failed: ${JSON.stringify(alphaWake.data)}`);
    assert.equal(betaWake.status, 200, `betaWake failed: ${JSON.stringify(betaWake.data)}`);

    const alphaProf = daemon.browserManager.resolveProfileForAgent(alpha.id);
    const betaProf = daemon.browserManager.resolveProfileForAgent(beta.id);
    await daemon.browserManager.navigate(alphaProf.id, `${fixture.baseUrl}/set-cookie?v=ALPHA_COOKIE`);
    await daemon.browserManager.navigate(betaProf.id, `${fixture.baseUrl}/set-cookie?v=BETA_COOKIE`);
    await daemon.browserManager.navigate(alphaProf.id, `${fixture.baseUrl}/read-cookie`);
    await daemon.browserManager.navigate(betaProf.id, `${fixture.baseUrl}/read-cookie`);
    const alphaSnap = await daemon.browserManager.snapshot(alphaProf.id);
    const betaSnap = await daemon.browserManager.snapshot(betaProf.id);
    assert.ok(alphaSnap.text.includes('ALPHA_COOKIE') && !alphaSnap.text.includes('BETA_COOKIE'));
    assert.ok(betaSnap.text.includes('BETA_COOKIE') && !betaSnap.text.includes('ALPHA_COOKIE'));
    pass('2. Two-agent isolation (files, traversal, shared ro/none, separate Chromium cookies)', 'strictly isolated');

    // ── Check 3: Host-only Vault boundary + CDP blind autofill ───────────────
    daemon.vaultService.createEntry({
      kind: 'login',
      label: 'Alpha Test Bank',
      handle: 'alpha-login',
      domainScope: '127.0.0.1',
      allowedAgentIds: [alpha.id],
      username: 'alice',
      password: 'SUPER_SECRET_PASSWORD_999',
    });
    const alphaInsp = await mockOci.inspectContainer(alphaWake.data.desktop.containerId!);
    assert.ok(alphaInsp);
    assert.ok(!alphaInsp.env.join(' ').includes('SUPER_SECRET_PASSWORD_999'), 'Vault secret must NEVER enter container env');
    assert.ok(!alphaInsp.mounts.some((m) => m.source.toLowerCase().includes('vault')), 'Vault dir must NEVER mount in container');
    await daemon.browserManager.navigate(alphaProf.id, `${fixture.baseUrl}/login`);
    const fillOut = await daemon.browserManager.vaultFill(alphaProf.id, {
      agentId: alpha.id,
      handle: 'alpha-login',
      usernameSelector: '#user',
      passwordSelector: '#pass',
      submitSelector: '#sub',
    });
    assert.equal(fillOut.ok, true);
    assert.ok(!JSON.stringify(fillOut).includes('SUPER_SECRET_PASSWORD_999'), 'Zero secret leak in fill output');

    // Verify Payment Approval Card is required for vault_fill_card over CDP bridge (zero PAN/CVV leak)
    daemon.vaultService.createEntry({
      kind: 'card',
      label: 'Alpha Corporate Visa',
      handle: 'alpha-card',
      domainScope: '127.0.0.1',
      allowedAgentIds: [alpha.id],
      cardholderName: 'Alice Ops',
      cardNumber: '4111111111114242',
      cardExpMonth: '12',
      cardExpYear: '2029',
      cardCvv: '987',
    });
    await daemon.browserManager.navigate(alphaProf.id, `${fixture.baseUrl}/checkout`);
    const cardJob = daemon.store.createJob({
      channelId: alpha.dmChannelId ?? 'iso-ch',
      agentId: alpha.id,
      triggerType: 'chat',
    });
    const cardPromise = daemon.orchestrator['toolRegistry'].executeToolCall({
      agent: daemon.store.getAgent(alpha.id)!,
      jobId: cardJob.id,
      channelId: alpha.dmChannelId ?? 'iso-ch',
      callId: 'call-card-iso',
      qualifiedName: 'vault_fill_card',
      args: { handle: 'alpha-card', numberSelector: '#card', cvvSelector: '#cvv', merchant: '127.0.0.1', total: '$42.00' },
      turnTainted: false,
      signal: new AbortController().signal,
    });
    const cardDeadline = Date.now() + 3000;
    let cardApproval = daemon.store.listApprovals({ status: 'pending' }).find((a) => a.jobId === cardJob.id);
    while (!cardApproval && Date.now() < cardDeadline) {
      await new Promise((r) => setTimeout(r, 30));
      cardApproval = daemon.store.listApprovals({ status: 'pending' }).find((a) => a.jobId === cardJob.id);
    }
    assert.ok(cardApproval, 'vault_fill_card MUST create a pending Payment Approval Card');
    assert.equal(cardApproval.riskTier, 'FINANCIAL');
    const cardApprStr = JSON.stringify(cardApproval);
    assert.ok(cardApprStr.includes('4242'), 'Payment card must show last 4 digits');
    assert.ok(!cardApprStr.includes('4111111111114242') && !cardApprStr.includes('"987"'), 'Zero PAN/CVV leak in Payment Approval Card');
    await jsonFetch(`${daemon.url}/api/approvals/${cardApproval.id}/resolve`, {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({ decision: 'deny', note: 'Verify payment gate' }),
    });
    const cardOutcome = await cardPromise;
    assert.equal(cardOutcome.decision, 'denied');
    pass('3. Host-only Vault boundary & CDP blind autofill', 'zero secrets in container env/mounts/output + Payment Approval Card enforced');

    // ── Check 4: Sleep / Wake persistence (document & cookie survive sleep) ──
    await jsonFetch(`${daemon.url}/api/desktops/${alpha.id}/sleep`, { method: 'POST', headers: authHdr });
    // Read file while asleep via Files tab API
    const asleepRead = await fetch(`${daemon.url}/api/env/${alpha.id}/files/content?scope=workspace&path=Documents/alpha-secret.txt`, { headers: authHdr });
    assert.equal(asleepRead.status, 200);
    const asleepJson = (await asleepRead.json()) as { content: string };
    assert.equal(asleepJson.content, 'ALPHA_ONLY_42');
    // Wake again & confirm cookie survived!
    await jsonFetch(`${daemon.url}/api/desktops/${alpha.id}/wake`, { method: 'POST', headers: authHdr });
    await daemon.browserManager.navigate(alphaProf.id, `${fixture.baseUrl}/read-cookie`);
    const afterWakeSnap = await daemon.browserManager.snapshot(alphaProf.id);
    assert.ok(afterWakeSnap.text.includes('ALPHA_COOKIE'), 'Cookie must persist across sleep -> wake');
    pass('4. Sleep / Wake persistence', 'document readable asleep; cookie survived wake');

    // ── Check 5: maxConcurrentDesktops enforcement (auto-sleeps oldest idle) ─
    await jsonFetch(`${daemon.url}/api/settings/global`, {
      method: 'PATCH',
      headers: authHdr,
      body: JSON.stringify({ desktopEnvironments: { maxConcurrentDesktops: 2 } }),
    });
    const gammaRes = await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents`, {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({
        name: 'Gamma Desktop',
        division: 'Ops',
        role: 'Isolated C',
        environment: { mode: 'isolated_desktop' },
      }),
    });
    const gamma = gammaRes.data.agent;
    const gammaWake = await jsonFetch<{ desktop: DesktopContainerState }>(`${daemon.url}/api/desktops/${gamma.id}/wake`, { method: 'POST', headers: authHdr });
    assert.equal(gammaWake.status, 200);
    const statesAfterCap = await jsonFetch<{ desktops: DesktopContainerState[] }>(`${daemon.url}/api/desktops`, { headers: authHdr });
    const runningCount = statesAfterCap.data.desktops.filter((d) => d.status === 'running').length;
    assert.ok(runningCount <= 2, `Expected <= 2 concurrent desktops, got ${runningCount}`);
    pass('5. maxConcurrentDesktops cap enforcement', `running=${runningCount}/2`);

    // ── Check 6: Hard container resource & security limits ───────────────────
    assert.equal(alphaInsp.hostConfig.memory, 1536 * 1024 * 1024);
    assert.equal(alphaInsp.hostConfig.nanoCpus, 1_500_000_000);
    assert.equal(alphaInsp.hostConfig.pidsLimit, 256);
    assert.deepEqual(alphaInsp.hostConfig.capDrop, ['ALL']);
    assert.ok(alphaInsp.hostConfig.securityOpt.includes('no-new-privileges:true'));
    assert.equal(alphaInsp.ports['6901/tcp'][0].hostIp, '127.0.0.1');
    assert.equal(alphaInsp.ports['9222/tcp'][0].hostIp, '127.0.0.1');
    pass('6. Hard container resource & security limits', '1536MB, 1.5CPU, pids=256, CapDrop=ALL, 127.0.0.1 only');

    // ── Check 7: Authenticated WS /ws/desktop + /vnc proxy + Watch/Take Over + blocking takeover
    await assert.rejects(async () => {
      const badWs = new WebSocket(`${daemon.url.replace(/^http/, 'ws')}/ws/desktop/${alpha.id}?token=wrong`);
      await new Promise<void>((res, rej) => {
        badWs.addEventListener('close', (ev) => (ev.code === 4401 ? rej(new Error('4401')) : res()), { once: true });
        badWs.addEventListener('error', () => rej(new Error('err')), { once: true });
      });
    }, /4401|err/);

    const dWs = await openWs(`${daemon.url.replace(/^http/, 'ws')}/ws/desktop/${alpha.id}?token=${bearerToken}`);
    const dMsgs: Array<{ type: string; state?: DesktopContainerState }> = [];
    dWs.addEventListener('message', (ev) => {
      try { dMsgs.push(JSON.parse(String(ev.data)) as { type: string; state?: DesktopContainerState }); } catch {}
    });
    await new Promise((r) => setTimeout(r, 80));
    // Watch mode drops input!
    dWs.send(JSON.stringify({ type: 'mouse', eventType: 'click', x: 50, y: 60 }));
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(dMsgs.some((m) => m.type === 'input_ignored'));

    // VNC proxy drops RFB PointerEvent (0x05) in Watch mode, forwards in Take Over mode
    const vncWs = await openWs(`${daemon.url.replace(/^http/, 'ws')}/ws/desktop/${alpha.id}/vnc?token=${bearerToken}`);
    const mockRec = Array.from(mockOci.containers.values()).find((c) => c.opts.labels['cc.agentId'] === alpha.id)!;
    vncWs.send(Buffer.from([0x05, 0x01, 0x00, 0x10]));
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(mockRec.vncServer!.receivedFrames.length, 0, 'RFB PointerEvent must be dropped in Watch mode');

    dWs.send(JSON.stringify({ type: 'takeover' }));
    await new Promise((r) => setTimeout(r, 80));
    vncWs.send(Buffer.from([0x05, 0x01, 0x00, 0x20]));
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(mockRec.vncServer!.receivedFrames.length, 1, 'RFB PointerEvent must be forwarded in Take Over mode');
    vncWs.close();
    dWs.close();
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(daemon.desktopRuntime.getDesktopState(alpha).watchersCount, 0);

    // Blocking desktop_request_takeover + Hand Back resume
    const reqPromise = daemon.desktopRuntime.requestTakeoverAndWait(alpha, {
      channelId: alpha.dmChannelId ?? undefined,
      reason: 'Complete LibreOffice dialog',
      waitForHandBack: true,
    });
    await new Promise((r) => setTimeout(r, 60));
    await daemon.desktopRuntime.handBackDesktop(alpha);
    const reqResult = await reqPromise;
    assert.equal(reqResult.status, 'handed_back');

    // REST fallback input blocked in Watch mode, succeeds with ordered xdotool + keysym normalization in Take Over mode
    const watchInput = await jsonFetch<{ forwarded: boolean; reason?: string }>(
      `${daemon.url}/api/desktops/${alpha.id}/input`,
      { method: 'POST', headers: authHdr, body: JSON.stringify({ type: 'mouse', eventType: 'mousePressed', x: 10, y: 20 }) },
    );
    assert.equal(watchInput.status, 200);
    assert.equal(watchInput.data.forwarded, false, 'REST input must be rejected in Watch mode');

    await daemon.desktopRuntime.takeOverDesktop(alpha);
    const beforeLogLen = mockRec.execLog.length;
    const p1 = jsonFetch<{ forwarded: boolean }>(`${daemon.url}/api/desktops/${alpha.id}/input`, {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({ type: 'mouse', eventType: 'mousePressed', x: 120, y: 240, button: 'left' }),
    });
    const p2 = jsonFetch<{ forwarded: boolean }>(`${daemon.url}/api/desktops/${alpha.id}/input`, {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({ type: 'mouse', eventType: 'mouseReleased', x: 180, y: 240, button: 'left' }),
    });
    const p3 = daemon.desktopRuntime.forwardHumanInput(alpha, { type: 'mouse', eventType: 'dblclick', x: 200, y: 300 });
    const p4 = daemon.desktopRuntime.forwardHumanInput(alpha, { type: 'wheel', x: 200, y: 300, deltaY: 120 });
    const p5 = daemon.desktopRuntime.forwardHumanInput(alpha, { type: 'key', key: 'Control' }); // lone modifier no-op
    const p6 = daemon.desktopRuntime.forwardHumanInput(alpha, { type: 'key', key: 'Backspace' });
    const p7 = daemon.desktopRuntime.forwardHumanInput(alpha, { type: 'key', key: 'ArrowUp' });
    const p8 = daemon.desktopRuntime.forwardHumanInput(alpha, { type: 'insert_text', text: 'Hi VM' });
    const results = await Promise.all([p1, p2, p3, p4, p5, p6, p7, p8]);
    assert.equal(results[0].data.forwarded, true);
    assert.equal(results[1].data.forwarded, true);
    assert.equal(results[2].forwarded, true);
    assert.equal(results[3].forwarded, true);
    assert.equal(results[4].forwarded, true);
    assert.equal(results[5].forwarded, true);
    assert.equal(results[6].forwarded, true);
    assert.equal(results[7].forwarded, true);

    const xdoCmds = mockRec.execLog.slice(beforeLogLen).map((c) => c.join(' '));
    assert.ok(xdoCmds.some((c) => c.includes('mousemove --sync 120 240 mousedown 1')), `Missing mousedown: ${xdoCmds.join(' | ')}`);
    assert.ok(xdoCmds.some((c) => c.includes('mousemove --sync 180 240 mouseup 1')), `Missing mouseup: ${xdoCmds.join(' | ')}`);
    assert.ok(xdoCmds.some((c) => c.includes('click --repeat 2 1')), `Missing dblclick: ${xdoCmds.join(' | ')}`);
    assert.ok(xdoCmds.some((c) => c.includes('mousemove --sync 200 300 click --repeat')), `Missing wheel at cursor: ${xdoCmds.join(' | ')}`);
    assert.ok(!xdoCmds.some((c) => c.endsWith('key --clearmodifiers Control')), 'Lone Control modifier must be ignored');
    assert.ok(xdoCmds.some((c) => c.includes('key --clearmodifiers BackSpace')), `Missing BackSpace: ${xdoCmds.join(' | ')}`);
    assert.ok(xdoCmds.some((c) => c.includes('key --clearmodifiers Up')), `Missing Up: ${xdoCmds.join(' | ')}`);
    assert.ok(xdoCmds.some((c) => c.includes('type --clearmodifiers --delay 8 -- Hi VM')), `Missing insert_text: ${xdoCmds.join(' | ')}`);
    await daemon.desktopRuntime.handBackDesktop(alpha);
    pass('7. Authenticated WS proxy, Watch/Take Over & blocking takeover', '4401 enforced, RFB dropped/forwarded, REST fallback, xdotool queue & keysyms OK');

    // ── Check 8: Container Terminal exec, hybrid desktop tools & Kill Switch ─
    const termOut = await daemon.desktopRuntime.runCommand(alpha, 'echo hello-container', { initiatedBy: 'human' });
    assert.equal(termOut.exitCode, 0);
    assert.ok(termOut.stdout.includes('hello-container'));

    const shot = await daemon.desktopRuntime.desktopScreenshot(alpha);
    assert.ok(shot.length > 0);
    const openRes = await daemon.desktopRuntime.desktopOpenFile(alpha, 'Documents/alpha-secret.txt');
    assert.equal(openRes.containerPath, '/home/agent/Documents/alpha-secret.txt');
    await assert.rejects(
      () => daemon.desktopRuntime.desktopOpenFile(alpha, 'Documents/nonexistent-test.txt'),
      /File not found/i,
    );
    await assert.rejects(
      () => daemon.desktopRuntime.desktopOpenFile(alpha, '../../etc/passwd'),
      /Invalid desktop file path/i,
    );
    await daemon.desktopRuntime.desktopClick(alpha, { x: 100, y: 200 });
    await daemon.desktopRuntime.desktopType(alpha, 'hello desktop');
    await daemon.desktopRuntime.desktopHotkey(alpha, 'Ctrl+s');

    // Kill Switch terminates long container exec
    const longPromise = daemon.desktopRuntime.runCommand(alpha, 'SLEEP_LONG', { initiatedBy: 'agent' });
    await new Promise((r) => setTimeout(r, 80));
    const killed = daemon.desktopRuntime.killRunningCommand(alpha.id);
    assert.equal(killed, true);
    const longRes = await longPromise;
    assert.equal(longRes.killed, true);
    pass('8. Container Terminal WS, hybrid desktop tools & Kill Switch', 'exec/shot/open/click/type/hotkey + kill OK');

    // ── Check 9: Gaming Mode stop-all & DELETE /api/agents/:id cleanup ───────
    const gamingPatchRes = await jsonFetch<{ settings: GlobalSettings }>(`${daemon.url}/api/settings/global`, {
      method: 'PATCH',
      headers: authHdr,
      body: JSON.stringify({ providers: { localModelsPaused: true } }),
    });
    assert.equal(gamingPatchRes.status, 200);
    assert.equal(gamingPatchRes.data.settings.providers.localModelsPaused, true);
    assert.equal(gamingPatchRes.data.settings.desktopEnvironments.stopDesktopsOnGamingMode, true);
    const gamingDeadline = Date.now() + 6000;
    let runningAfterGaming = 1;
    let lastDesktopStatuses: string[] = [];
    while (Date.now() < gamingDeadline) {
      const afterGaming = await jsonFetch<{ desktops: DesktopContainerState[] }>(`${daemon.url}/api/desktops`, { headers: authHdr });
      lastDesktopStatuses = afterGaming.data.desktops.map((d) => `${d.agentSlug}:${d.status}`);
      runningAfterGaming = afterGaming.data.desktops.filter((d) => d.status === 'running' || d.status === 'stopping').length;
      if (runningAfterGaming === 0) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(runningAfterGaming, 0, `Gaming Mode must stop all running desktop containers (got: ${lastDesktopStatuses.join(', ')})`);

    const gammaHome = daemon.desktopRuntime.getHomeHostDir(gamma.id);
    assert.ok(fs.existsSync(gammaHome));
    const delRes = await jsonFetch(`${daemon.url}/api/agents/${gamma.id}`, { method: 'DELETE', headers: authHdr });
    assert.equal(delRes.status, 200);
    assert.ok(!fs.existsSync(gammaHome), 'DELETE /api/agents/:id must remove desktop-home/');
    pass('9. Gaming Mode stop-all & DELETE agent cleanup', 'all desktops stopped; desktop-home removed');

    // ── Check 10: Teach a Task captures desktop steps in Take Over mode ──────
    await jsonFetch(`${daemon.url}/api/desktops/${alpha.id}/wake`, { method: 'POST', headers: authHdr });
    const recStart = await daemon.teachRecorder.startRecording({ agentId: alpha.id, name: 'Desktop Workflow', headless: true });
    await daemon.desktopRuntime.takeOverDesktop(alpha);
    await daemon.desktopRuntime.forwardHumanInput(alpha, { type: 'mouse', eventType: 'click', x: 320, y: 240 });
    await daemon.desktopRuntime.forwardHumanInput(alpha, { type: 'insert_text', text: 'Quarterly Report' });
    const recStopped = await daemon.teachRecorder.stopAndDraft(recStart.id);
    assert.ok(recStopped.steps.length >= 2, `Expected >=2 recorded desktop steps, got ${recStopped.steps.length}`);
    pass('10. Teach a Task desktop step capture', `captured ${recStopped.steps.length} steps`);

    // ── Check 11: VM-only desktop_start_engine tool (desktop_start_docker removed)
    const nativeRes = await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents`, {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({
        name: 'Native No Engine',
        division: 'Ops',
        role: 'Native',
        approvalMode: 'smart_auto',
      }),
    });
    assert.equal(nativeRes.status, 201);
    const nativeAgent = nativeRes.data.agent;
    const nativeToolNames = daemon.toolRegistry.listAllowedToolsForAgent(nativeAgent).map((t) => t.name);
    assert.ok(!nativeToolNames.includes('desktop_start_engine'), 'Native agent must NOT see desktop_start_engine');
    assert.ok(!nativeToolNames.includes('desktop_start_docker'), 'desktop_start_docker must be removed');
    const nativeDenied = await daemon.toolRegistry.executeToolCall({
      agent: nativeAgent,
      jobId: 'job-engine-native-deny',
      channelId: nativeAgent.dmChannelId ?? 'ch-none',
      callId: 'call-native-engine',
      qualifiedName: 'desktop_start_engine',
      args: {},
      turnTainted: false,
      signal: new AbortController().signal,
    });
    assert.equal(nativeDenied.decision, 'denied', 'Native agent must be denied desktop_start_engine at runtime');

    // Switch alpha (isolated_desktop) to smart_auto and verify visibility + offline->online boot
    await jsonFetch(`${daemon.url}/api/agents/${alpha.id}/approval-mode`, {
      method: 'PATCH',
      headers: authHdr,
      body: JSON.stringify({ approvalMode: 'smart_auto' }),
    });
    const alphaSmart = daemon.store.getAgent(alpha.id)!;
    const alphaToolNames = daemon.toolRegistry.listAllowedToolsForAgent(alphaSmart).map((t) => t.name);
    assert.ok(alphaToolNames.includes('desktop_start_engine'), 'Isolated desktop agent must see desktop_start_engine');
    assert.ok(!alphaToolNames.includes('desktop_start_docker'), 'desktop_start_docker must be removed');

    mockOci.online = false;
    mockOci.startEngineCalls = 0;
    const bootOutcome = await daemon.toolRegistry.executeToolCall({
      agent: alphaSmart,
      jobId: 'job-engine-start-ok',
      channelId: alphaSmart.dmChannelId ?? 'ch-none',
      callId: 'call-engine-start-1',
      qualifiedName: 'desktop_start_engine',
      args: { waitForReady: true, timeoutMs: 5000 },
      turnTainted: false,
      signal: new AbortController().signal,
    });
    assert.equal(bootOutcome.decision, 'auto_approved');
    const bootJson = JSON.parse(bootOutcome.output) as {
      ok: boolean;
      alreadyRunning: boolean;
      started: boolean;
      ready: boolean;
    };
    assert.equal(bootJson.ok, true);
    assert.equal(bootJson.alreadyRunning, false);
    assert.equal(bootJson.started, true);
    assert.equal(bootJson.ready, true);
    assert.equal(mockOci.startEngineCalls, 1);

    // Calling again while already online returns alreadyRunning: true
    const alreadyOutcome = await daemon.toolRegistry.executeToolCall({
      agent: alphaSmart,
      jobId: 'job-engine-start-already',
      channelId: alphaSmart.dmChannelId ?? 'ch-none',
      callId: 'call-engine-start-2',
      qualifiedName: 'desktop_start_engine',
      args: {},
      turnTainted: false,
      signal: new AbortController().signal,
    });
    const alreadyJson = JSON.parse(alreadyOutcome.output) as {
      ok: boolean;
      alreadyRunning: boolean;
      started: boolean;
    };
    assert.equal(alreadyJson.ok, true);
    assert.equal(alreadyJson.alreadyRunning, true);
    assert.equal(alreadyJson.started, false);

    // Tainted turn in smart_auto must require approval
    const taintedDecision = evaluateToolCall({
      agent: alphaSmart,
      qualifiedToolName: 'desktop_start_engine',
      rawToolName: 'desktop_start_engine',
      source: 'builtin',
      riskTier: 'WORKSPACE_WRITE',
      args: {},
      turnTainted: true,
    });
    assert.equal(taintedDecision.action, 'require_approval');
    assert.equal(taintedDecision.riskCategory, 'UNTRUSTED_CONTENT');

    // Manual mode must require approval
    const manualAlpha = { ...alphaSmart, approvalMode: 'manual' as const };
    const manualDecision = evaluateToolCall({
      agent: manualAlpha,
      qualifiedToolName: 'desktop_start_engine',
      rawToolName: 'desktop_start_engine',
      source: 'builtin',
      riskTier: 'WORKSPACE_WRITE',
      args: {},
      turnTainted: false,
    });
    assert.equal(manualDecision.action, 'require_approval');
    assert.equal(manualDecision.riskCategory, 'MANUAL_APPROVAL');
    mockOci.online = true;
    pass('11. VM-only desktop_start_engine tool', 'native hidden/denied; desktop_start_docker removed; isolated boot, alreadyRunning, tainted & manual gates verified');

    // Check 12: Podman rootless WSL2 cgroup v2 memory.max fallback
    {
      const { ContainerDesktopRuntime } = await import('../env/containerDesktopRuntime.js');
      const { EventBus } = await import('../runtime/eventBus.js');
      const { SecretRedactor } = await import('../vault/secretRedactor.js');
      let createCalls = 0;
      let startCalls = 0;
      let lastOmitFlag: { memory?: boolean; cpu?: boolean; pids?: boolean } | undefined;
      const seenOmitFlags: Array<{ memory?: boolean; cpu?: boolean; pids?: boolean } | undefined> = [];
      const failedIds = new Set<string>();
      const cgroupMockTransport: OciEngineTransport = {
        engineKind: 'oci-podman',
        displayName: 'Podman',
        endpoint: '//./pipe/mock-podman',
        isInstalled: () => true,
        ping: async () => true,
        getVersion: async () => ({ version: '5.8.11', apiVersion: '1.44' }),
        inspectImage: async () => ({ id: 'img-cgroup-1', repoTags: ['command-center-desktop:latest'], created: new Date().toISOString(), size: 100 }),
        buildImage: async () => ({ exitCode: 0 }),
        listContainers: async () => [],
        inspectContainer: async (idOrName) => {
          if (idOrName.startsWith('cc-desktop-')) return null;
          return {
            id: idOrName,
            name: 'cc-desktop-cgroup-test',
            imageId: 'img-cgroup-1',
            state: { status: 'running', running: true, startedAt: new Date().toISOString(), finishedAt: null, exitCode: 0 },
            ports: {},
            mounts: [],
            env: [],
            hostConfig: { memory: 0, nanoCpus: 0, pidsLimit: 0, capDrop: ['ALL'], securityOpt: ['no-new-privileges:true'] },
          };
        },
        createContainer: async (opts) => {
          createCalls += 1;
          lastOmitFlag = opts.omitCgroupLimits;
          seenOmitFlags.push(opts.omitCgroupLimits);
          const id = `ctr-cg-${createCalls}`;
          if (!opts.omitCgroupLimits?.memory) {
            failedIds.add(id);
          }
          return { id };
        },
        startContainer: async (id) => {
          startCalls += 1;
          if (failedIds.has(id)) {
            throw new Error(
              "Failed to start container (Podman): crun: open `memory.max` for writing: No such file or directory: OCI runtime attempted to invoke a command that was not found",
            );
          }
        },
        stopContainer: async () => {},
        removeContainer: async () => {},
        execCommand: async () => ({
          exitCode: 0,
          stdout: '_NET_SUPPORTING_WM_CHECK(WINDOW): window id # 0x200001\n',
          stderr: '',
          killed: false,
        }),
        killExec: async () => {},
        checkWslStatus: async () => ({ installed: true, version: '2', distros: [] }),
        getVncProxyTarget: () => null,
      };
      const cgRuntime = new ContainerDesktopRuntime(
        tempDir,
        daemon.store,
        new EventBus(),
        new SecretRedactor(),
        cgroupMockTransport,
      );
      const wakeRes = await cgRuntime.wakeDesktop(alphaSmart);
      assert.equal(wakeRes.status, 'running');
      assert.equal(createCalls, 2, 'Expected retry createContainer after cgroup memory.max failure');
      assert.equal(startCalls, 2, 'Expected retry startContainer after cgroup recreate');
      assert.equal(seenOmitFlags[0], undefined);
      assert.deepEqual(lastOmitFlag, { memory: true, cpu: true, pids: true });
      cgRuntime.dispose();
    }
    pass('12. Podman cgroup v2 memory.max fallback', 'detected crun memory.max failure, recreated with omitCgroupLimits, started cleanly');

    // Check 13: Stale rootless Podman container without keep-id (or exited with error) is recreated cleanly
    {
      const { ContainerDesktopRuntime } = await import('../env/containerDesktopRuntime.js');
      const { PodmanEngineClient } = await import('../env/podmanEngineClient.js');
      const { EventBus } = await import('../runtime/eventBus.js');
      const { SecretRedactor } = await import('../vault/secretRedactor.js');

      const probeClient = new PodmanEngineClient('//./pipe/unused');
      assert.equal(
        (probeClient as unknown as { defaultUsernsMode?: string }).defaultUsernsMode,
        'keep-id:uid=1000,gid=1000',
      );

      let removedOld = false;
      let createdNew = false;
      let stalePresent = true;
      const usernsMockTransport: OciEngineTransport = {
        engineKind: 'oci-podman',
        displayName: 'Podman',
        endpoint: '//./pipe/mock-podman-userns',
        isInstalled: () => true,
        ping: async () => true,
        getVersion: async () => ({ version: '5.8.11', apiVersion: '1.44' }),
        getCgroupCapabilities: async () => ({ memory: false, cpu: false, pids: false, rootless: true }),
        inspectImage: async () => ({
          id: 'img-userns-1',
          repoTags: ['command-center-desktop:latest'],
          created: new Date().toISOString(),
          size: 100,
        }),
        buildImage: async () => ({ exitCode: 0 }),
        listContainers: async () => [],
        inspectContainer: async (idOrName) => {
          if (idOrName.startsWith('cc-desktop-') && stalePresent) {
            return {
              id: 'ctr-stale-no-keepid',
              name: idOrName,
              imageId: 'img-userns-1',
              state: { status: 'exited', running: false, startedAt: null, finishedAt: null, exitCode: 1 },
              ports: {},
              mounts: [],
              env: [],
              hostConfig: {
                memory: 0,
                nanoCpus: 0,
                pidsLimit: 0,
                capDrop: ['ALL'],
                securityOpt: ['no-new-privileges:true'],
                usernsMode: '',
              },
            };
          }
          if (idOrName === 'ctr-fresh-keepid') {
            return {
              id: 'ctr-fresh-keepid',
              name: 'cc-desktop-fresh',
              imageId: 'img-userns-1',
              state: { status: 'running', running: true, startedAt: new Date().toISOString(), finishedAt: null, exitCode: 0 },
              ports: {},
              mounts: [],
              env: [],
              hostConfig: {
                memory: 0,
                nanoCpus: 0,
                pidsLimit: 0,
                capDrop: ['ALL'],
                securityOpt: ['no-new-privileges:true'],
                usernsMode: 'keep-id:uid=1000,gid=1000',
              },
            };
          }
          return null;
        },
        createContainer: async () => {
          createdNew = true;
          return { id: 'ctr-fresh-keepid' };
        },
        startContainer: async () => {},
        stopContainer: async () => {},
        removeContainer: async (id) => {
          if (id === 'ctr-stale-no-keepid') {
            removedOld = true;
            stalePresent = false;
          }
        },
        execCommand: async () => ({
          exitCode: 0,
          stdout: '_NET_SUPPORTING_WM_CHECK(WINDOW): window id # 0x200001\n',
          stderr: '',
          killed: false,
        }),
        killExec: async () => {},
        checkWslStatus: async () => ({ installed: true, version: '2', distros: [] }),
        getVncProxyTarget: () => null,
      };
      const usernsRuntime = new ContainerDesktopRuntime(
        tempDir,
        daemon.store,
        new EventBus(),
        new SecretRedactor(),
        usernsMockTransport,
      );
      const res = await usernsRuntime.wakeDesktop(alphaSmart);
      assert.equal(res.status, 'running');
      assert.equal(removedOld, true, 'Expected stale container without keep-id to be removed');
      assert.equal(createdNew, true, 'Expected fresh container to be created');

      // Healthy stopped Podman container reporting HostConfig.UsernsMode="private" must be reused (not recreated)
      let reusedRemoveCount = 0;
      let reusedCreateCount = 0;
      let healthyStarted = false;
      const reuseMockTransport: OciEngineTransport = {
        ...usernsMockTransport,
        inspectContainer: async (idOrName) => ({
          id: 'ctr-healthy-private',
          name: idOrName,
          imageId: 'img-userns-1',
          state: {
            status: healthyStarted ? 'running' : 'exited',
            running: healthyStarted,
            startedAt: healthyStarted ? new Date().toISOString() : null,
            finishedAt: null,
            exitCode: 0,
          },
          ports: {},
          mounts: [],
          env: [],
          labels: { 'cc.userns': 'keep-id:uid=1000,gid=1000' },
          hostConfig: {
            memory: 0,
            nanoCpus: 0,
            pidsLimit: 0,
            capDrop: ['ALL'],
            securityOpt: ['no-new-privileges:true'],
            usernsMode: 'private',
          },
        }),
        createContainer: async () => {
          reusedCreateCount += 1;
          return { id: 'ctr-should-not-create' };
        },
        startContainer: async () => {
          healthyStarted = true;
        },
        removeContainer: async () => {
          reusedRemoveCount += 1;
        },
      };
      const reuseRuntime = new ContainerDesktopRuntime(
        tempDir,
        daemon.store,
        new EventBus(),
        new SecretRedactor(),
        reuseMockTransport,
      );
      const reuseRes = await reuseRuntime.wakeDesktop(alphaSmart);
      assert.equal(reuseRes.status, 'running');
      assert.equal(reusedRemoveCount, 0, 'Healthy Podman container with usernsMode="private" must NOT be removed');
      assert.equal(reusedCreateCount, 0, 'Healthy Podman container with usernsMode="private" must NOT be recreated');
      reuseRuntime.dispose();
      usernsRuntime.dispose();
    }
    pass('13. Rootless Podman keep-id & stale container recreate', 'defaultUsernsMode=keep-id:uid=1000,gid=1000; stale recreated; private reused');

    // ── Check 14: OCI execCommand HTTP 101 Upgrade + Windows named-pipe EOF stall drain ──
    {
      const pipePath =
        process.platform === 'win32'
          ? `//./pipe/cc-verify-exec-${crypto.randomUUID().slice(0, 8)}`
          : path.join(os.tmpdir(), `cc-verify-exec-${crypto.randomUUID().slice(0, 8)}.sock`);
      const frame = (streamType: 1 | 2, text: string): Buffer => {
        const payload = Buffer.from(text, 'utf-8');
        const hdr = Buffer.alloc(8);
        hdr[0] = streamType;
        hdr.writeUInt32BE(payload.length, 4);
        return Buffer.concat([hdr, payload]);
      };

      let stallRunning = true;
      let stallSocketClosed = false;
      let nextExecId = 'exec-upgrade-1';
      let sawUpgradeHeaders = false;
      const openUpgradeSockets = new Set<net.Socket>();

      const mockSrv = http.createServer((req, res) => {
        const url = req.url ?? '';
        req.resume();
        if (req.method === 'POST' && url.endsWith('/exec')) {
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ Id: nextExecId }));
          return;
        }
        if (req.method === 'GET' && url === '/exec/exec-upgrade-1/json') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ Running: false, ExitCode: 0 }));
          return;
        }
        if (req.method === 'GET' && url === '/exec/exec-stall-2/json') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ Running: stallRunning, ExitCode: stallRunning ? 0 : 7 }));
          return;
        }
        res.writeHead(404);
        res.end();
      });

      mockSrv.on('upgrade', (req, rawSocket) => {
        const socket = rawSocket as net.Socket;
        openUpgradeSockets.add(socket);
        socket.on('close', () => openUpgradeSockets.delete(socket));
        const url = req.url ?? '';
        if (
          String(req.headers.connection ?? '').toLowerCase().includes('upgrade') &&
          String(req.headers.upgrade ?? '').toLowerCase() === 'tcp'
        ) {
          sawUpgradeHeaders = true;
        }
        if (url === '/exec/exec-upgrade-1/start') {
          socket.write(
            'HTTP/1.1 101 Switching Protocols\r\n' +
              'Content-Type: application/vnd.docker.raw-stream\r\n' +
              'Connection: Upgrade\r\n' +
              'Upgrade: tcp\r\n\r\n',
          );
          socket.write(frame(1, 'HEAD_OUT_'));
          setTimeout(() => {
            if (!socket.destroyed) {
              socket.write(frame(2, 'TAIL_ERR\n'));
              socket.end();
            }
          }, 20);
          return;
        }
        if (url === '/exec/exec-stall-2/start') {
          socket.on('end', () => {
            stallSocketClosed = true;
          });
          socket.on('close', () => {
            stallSocketClosed = true;
          });
          socket.write(
            'HTTP/1.1 101 Switching Protocols\r\n' +
              'Content-Type: application/vnd.docker.raw-stream\r\n' +
              'Connection: Upgrade\r\n' +
              'Upgrade: tcp\r\n\r\n',
          );
          socket.write(frame(1, 'PART1_'));
          setTimeout(() => {
            stallRunning = false;
          }, 50);
          setTimeout(() => {
            if (!socket.destroyed) {
              socket.write(frame(1, 'PART2_OK\n'));
            }
          }, 90);
          // Intentionally leave socket open forever (simulates Windows win-sshproxy zero-byte CloseWrite).
          return;
        }
        socket.destroy();
      });

      await new Promise<void>((resolve, reject) => {
        mockSrv.once('error', reject);
        mockSrv.listen(pipePath, () => resolve());
      });

      try {
        const client = new OciHttpEngineClient({
          engineKind: 'oci-podman',
          displayName: 'MockPipe',
          endpoint: pipePath,
          cliBinary: 'podman',
        });

        nextExecId = 'exec-upgrade-1';
        const t1 = Date.now();
        const r1 = await client.execCommand('ctr-1', { cmd: ['echo', 'hi'], timeoutMs: 5_000 });
        const d1 = Date.now() - t1;
        assert.equal(sawUpgradeHeaders, true, 'execCommand must send Connection: Upgrade and Upgrade: tcp');
        assert.equal(r1.killed, false);
        assert.equal(r1.exitCode, 0);
        assert.equal(r1.stdout, 'HEAD_OUT_');
        assert.equal(r1.stderr, 'TAIL_ERR\n');
        assert.ok(d1 < 2_000, `exec-upgrade-1 took too long: ${d1}ms`);

        if (process.platform === 'win32') {
          nextExecId = 'exec-stall-2';
          stallRunning = true;
          stallSocketClosed = false;
          const t2 = Date.now();
          const r2 = await client.execCommand('ctr-1', { cmd: ['sh', '-c', 'stall'], timeoutMs: 5_000 });
          const d2 = Date.now() - t2;
          assert.equal(r2.killed, false, 'Windows named-pipe EOF stall must NOT hit timeout');
          assert.equal(r2.exitCode, 7);
          assert.equal(r2.stdout, 'PART1_PART2_OK\n', 'Post-Running:false drain must preserve trailing output');
          assert.ok(d2 < 2_000, `exec-stall-2 took too long: ${d2}ms`);
          await new Promise((r) => setTimeout(r, 80));
          assert.equal(stallSocketClosed, true, 'Stalled named-pipe socket must be closed to avoid pipe leaks');
        }
      } finally {
        for (const s of openUpgradeSockets) {
          s.destroy();
        }
        mockSrv.closeAllConnections?.();
        await new Promise<void>((resolve) => mockSrv.close(() => resolve()));
        if (process.platform !== 'win32') {
          try {
            fs.rmSync(pipePath, { force: true });
          } catch {
            // ignore
          }
        }
      }
    }
    pass(
      '14. OCI execCommand HTTP 101 Upgrade & Windows pipe EOF drain',
      process.platform === 'win32'
        ? '101 upgrade + stalled EOF drained cleanly with zero truncation & zero pipe leak'
        : '101 upgrade stdout/stderr demux verified',
    );

    // ── Check 15: Delayed-first-stdout pipe race & VNC watcher pauses PNG polling ──
    {
      const pipePath =
        process.platform === 'win32'
          ? `//./pipe/cc-verify-race-${crypto.randomUUID().slice(0, 8)}`
          : path.join(os.tmpdir(), `cc-verify-race-${crypto.randomUUID().slice(0, 8)}.sock`);
      const frame = (streamType: 1 | 2, text: string): Buffer => {
        const payload = Buffer.from(text, 'utf-8');
        const hdr = Buffer.alloc(8);
        hdr[0] = streamType;
        hdr.writeUInt32BE(payload.length, 4);
        return Buffer.concat([hdr, payload]);
      };
      let running = false;
      const openSockets = new Set<net.Socket>();
      const raceSrv = http.createServer((req, res) => {
        const url = req.url ?? '';
        req.resume();
        if (req.method === 'POST' && url.endsWith('/exec')) {
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ Id: 'exec-race-1' }));
          return;
        }
        if (req.method === 'GET' && url === '/exec/exec-race-1/json') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ Running: running, ExitCode: 0 }));
          return;
        }
        res.writeHead(404);
        res.end();
      });
      raceSrv.on('upgrade', (_req, rawSocket) => {
        const socket = rawSocket as net.Socket;
        openSockets.add(socket);
        socket.on('close', () => openSockets.delete(socket));
        socket.write(
          'HTTP/1.1 101 Switching Protocols\r\n' +
            'Content-Type: application/vnd.docker.raw-stream\r\n' +
            'Connection: Upgrade\r\n' +
            'Upgrade: tcp\r\n\r\n',
        );
        // Simulate Running: false BEFORE first stdout byte arrives on win-sshproxy (110ms delay).
        running = false;
        setTimeout(() => {
          if (!socket.destroyed) {
            socket.write(frame(1, 'DELAYED_PNG_BASE64_OK'));
            if (process.platform !== 'win32') socket.end();
          }
        }, 110);
      });
      await new Promise<void>((resolve, reject) => {
        raceSrv.once('error', reject);
        raceSrv.listen(pipePath, () => resolve());
      });
      try {
        const client = new OciHttpEngineClient({
          engineKind: 'oci-podman',
          displayName: 'MockRacePipe',
          endpoint: pipePath,
          cliBinary: 'podman',
        });
        const r = await client.execCommand('ctr-race', { cmd: ['scrot'], timeoutMs: 5_000 });
        assert.equal(r.killed, false);
        assert.equal(r.exitCode, 0);
        assert.equal(r.stdout, 'DELAYED_PNG_BASE64_OK', 'Must wait for delayed first stdout byte after Running:false');
      } finally {
        for (const s of openSockets) s.destroy();
        raceSrv.closeAllConnections?.();
        await new Promise<void>((resolve) => raceSrv.close(() => resolve()));
        if (process.platform !== 'win32') {
          try {
            fs.rmSync(pipePath, { force: true });
          } catch {
            // ignore
          }
        }
      }

      // Verify ContainerDesktopRuntime.attachVncWatcher pauses frame polling while VNC is active
      let shotCalls = 0;
      const vncMockTransport: OciEngineTransport = {
        engineKind: 'oci-podman',
        displayName: 'MockVnc',
        endpoint: 'mock://vnc',
        ping: async () => true,
        isInstalled: () => true,
        getVersion: async () => ({ version: '5.8.11', apiVersion: '1.44' }),
        inspectImage: async () => ({ id: 'img-1', repoTags: ['command-center-desktop:latest'], created: '', size: 100 }),
        buildImage: async () => ({ exitCode: 0 }),
        listContainers: async () => [],
        inspectContainer: async (id) => ({
          id,
          name: 'cc-desktop-vnc',
          imageId: 'img-1',
          state: { status: 'running', running: true, startedAt: new Date().toISOString(), finishedAt: null, exitCode: 0 },
          ports: { '6901/tcp': [{ hostIp: '127.0.0.1', hostPort: '35001' }] },
          mounts: [],
          env: [],
          hostConfig: { memory: 0, nanoCpus: 0, pidsLimit: 0, capDrop: ['ALL'], securityOpt: ['no-new-privileges:true'] },
        }),
        createContainer: async () => ({ id: 'ctr-vnc' }),
        startContainer: async () => {},
        stopContainer: async () => {},
        removeContainer: async () => {},
        execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '', killed: false }),
        killExec: async () => {},
        checkWslStatus: async () => ({ installed: true, version: '2', distros: [] }),
        getVncProxyTarget: () => null,
        captureScreenshot: async () => {
          shotCalls += 1;
          return TINY_PNG;
        },
      };
      const { ContainerDesktopRuntime: VncRuntime } = await import('../env/containerDesktopRuntime.js');
      const { EventBus: VncEventBus } = await import('../runtime/eventBus.js');
      const { SecretRedactor: VncRedactor } = await import('../vault/secretRedactor.js');
      const vncRuntime = new VncRuntime(
        tempDir,
        daemon.store,
        new VncEventBus(),
        new VncRedactor(),
        vncMockTransport,
      );
      const fakeWs = { readyState: 1, send: () => {} };
      const detachVnc = vncRuntime.attachVncWatcher(alpha.id);
      const detachWatcher = vncRuntime.attachDesktopWatcher(alpha, fakeWs);
      await vncRuntime.wakeDesktop(alpha);
      await new Promise((r) => setTimeout(r, 450));
      assert.equal(shotCalls, 0, 'PNG screenshot polling must stay paused while live VNC watcher is connected');
      detachVnc();
      await new Promise((r) => setTimeout(r, 450));
      assert.ok(shotCalls >= 1, 'PNG screenshot polling must resume after live VNC watcher disconnects');
      detachWatcher();
      vncRuntime.dispose();
    }
    pass('15. Delayed-stdout pipe race & VNC pauses PNG polling', '220ms initial grace preserved output; scrot paused during live VNC');

    console.log('\nALL 15/15 ISOLATED DESKTOP VERIFICATION CHECKS PASSED');
  } finally {
    await daemon.close();
    await fixture.close();
    await new Promise((r) => setTimeout(r, 250));
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore transient Windows profile lock on temp dir
    }
  }
}

main().catch((err) => {
  console.error('ISOLATED DESKTOP VERIFY FAILED:', err);
  process.exit(1);
});
