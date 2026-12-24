import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDaemonApp } from '../index.js';
import type { OciEngineTransport } from '../env/ociTransport.js';
import type { LocalEnvironmentRuntime } from '../env/localEnvironmentRuntime.js';

function pass(label: string, detail?: string): void {
  console.log(`[PASS] ${label}${detail ? ` — ${detail}` : ''}`);
}

function makeOfflineMockTransport(): OciEngineTransport {
  return {
    endpoint: 'mock://offline-oci',
    async ping() {
      return false;
    },
    async getVersion() {
      return null;
    },
    async inspectImage() {
      return null;
    },
    async buildImage() {
      return { exitCode: 1, error: 'Offline' };
    },
    async listContainers() {
      return [];
    },
    async inspectContainer() {
      return null;
    },
    async createContainer() {
      throw new Error('Offline');
    },
    async startContainer() {
      throw new Error('Offline');
    },
    async stopContainer() {},
    async removeContainer() {},
    async execCommand() {
      throw new Error('Offline');
    },
    async killExec() {},
    async checkWslStatus() {
      return { installed: false, version: null, distros: [] };
    },
    getVncProxyTarget() {
      return null;
    },
  };
}

// Minimal WebAssembly binary encoder helpers for WASI Preview1 smoke tests
function uleb(n: number): number[] {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n !== 0) b |= 0x80;
    out.push(b);
  } while (n !== 0);
  return out;
}

function strBytes(s: string): number[] {
  const b = Array.from(Buffer.from(s, 'utf-8'));
  return [...uleb(b.length), ...b];
}

function section(id: number, content: number[]): number[] {
  return [id, ...uleb(content.length), ...content];
}

function buildWasiHelloModule(text: string): Buffer {
  const msg = Buffer.from(text, 'utf-8');
  const typeSection = section(1, [
    ...uleb(2),
    // type 0: (i32,i32,i32,i32)->(i32)  [fd_write]
    0x60, ...uleb(4), 0x7f, 0x7f, 0x7f, 0x7f, ...uleb(1), 0x7f,
    // type 1: ()->() [_start]
    0x60, ...uleb(0), ...uleb(0),
  ]);
  const importSection = section(2, [
    ...uleb(1),
    ...strBytes('wasi_snapshot_preview1'),
    ...strBytes('fd_write'),
    0x00,
    ...uleb(0),
  ]);
  const funcSection = section(3, [...uleb(1), ...uleb(1)]);
  const memSection = section(5, [...uleb(1), 0x00, ...uleb(1)]);
  const exportSection = section(7, [
    ...uleb(2),
    ...strBytes('memory'), 0x02, ...uleb(0),
    ...strBytes('_start'), 0x00, ...uleb(1),
  ]);
  // iovec at 0: ptr=16, len=msg.length; nwritten at 8; message bytes at 16
  const startBody = [
    ...uleb(0), // 0 locals
    0x41, 0x01, // i32.const 1 (stdout)
    0x41, 0x00, // i32.const 0 (iovs ptr)
    0x41, 0x01, // i32.const 1 (iovs_len)
    0x41, 0x08, // i32.const 8 (nwritten ptr)
    0x10, ...uleb(0), // call fd_write
    0x1a, // drop
    0x0b, // end
  ];
  const codeSection = section(10, [...uleb(1), ...uleb(startBody.length), ...startBody]);
  const iovecBuf = Buffer.alloc(8);
  iovecBuf.writeUInt32LE(16, 0);
  iovecBuf.writeUInt32LE(msg.length, 4);
  const dataSection = section(11, [
    ...uleb(2),
    0x00, 0x41, 0x00, 0x0b, ...uleb(8), ...Array.from(iovecBuf),
    0x00, 0x41, 0x10, 0x0b, ...uleb(msg.length), ...Array.from(msg),
  ]);
  return Buffer.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...typeSection,
    ...importSection,
    ...funcSection,
    ...memSection,
    ...exportSection,
    ...codeSection,
    ...dataSection,
  ]);
}

function buildWasiEscapeModule(): Buffer {
  // Calls path_open(fd=3, dirflags=0, path="../secret.txt", oflags=0, rights_base=2, rights_inh=0, fdflags=0, out_fd=100)
  // Writes "ESCAPE_BLOCKED\n" if errno != 0, else "ESCAPE_LEAKED\n"
  const relPath = Buffer.from('../secret.txt', 'utf-8');
  const blockedMsg = Buffer.from('ESCAPE_BLOCKED\n', 'utf-8');
  const leakedMsg = Buffer.from('ESCAPE_LEAKED\n', 'utf-8');
  const typeSection = section(1, [
    ...uleb(3),
    // type 0: fd_write (i32,i32,i32,i32)->(i32)
    0x60, ...uleb(4), 0x7f, 0x7f, 0x7f, 0x7f, ...uleb(1), 0x7f,
    // type 1: path_open (i32,i32,i32,i32,i32,i64,i64,i32,i32)->(i32)
    0x60, ...uleb(9), 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 0x7e, 0x7e, 0x7f, 0x7f, ...uleb(1), 0x7f,
    // type 2: _start ()->()
    0x60, ...uleb(0), ...uleb(0),
  ]);
  const importSection = section(2, [
    ...uleb(2),
    ...strBytes('wasi_snapshot_preview1'), ...strBytes('fd_write'), 0x00, ...uleb(0),
    ...strBytes('wasi_snapshot_preview1'), ...strBytes('path_open'), 0x00, ...uleb(1),
  ]);
  const funcSection = section(3, [...uleb(1), ...uleb(2)]);
  const memSection = section(5, [...uleb(1), 0x00, ...uleb(1)]);
  const exportSection = section(7, [
    ...uleb(2),
    ...strBytes('memory'), 0x02, ...uleb(0),
    ...strBytes('_start'), 0x00, ...uleb(2),
  ]);
  const startBody = [
    ...uleb(0),
    0x41, 0x03, // dirfd 3 (/workspace)
    0x41, 0x00, // dirflags
    0x41, ...uleb(64), // path ptr = 64
    0x41, ...uleb(relPath.length), // path len
    0x41, 0x00, // oflags
    0x42, 0x02, // rights_base (FD_READ)
    0x42, 0x00, // rights_inheriting
    0x41, 0x00, // fdflags
    0x41, ...uleb(100), // opened_fd out ptr
    0x10, ...uleb(1), // call path_open
    0x04, 0x40, // if errno != 0
      0x41, 0x01, 0x41, 0x00, 0x41, 0x01, 0x41, 0x10, 0x10, ...uleb(0), 0x1a, // write blockedMsg (iovec@0)
    0x05, // else
      0x41, 0x01, 0x41, 0x08, 0x41, 0x01, 0x41, 0x10, 0x10, ...uleb(0), 0x1a, // write leakedMsg (iovec@8)
    0x0b,
    0x0b,
  ];
  const codeSection = section(10, [...uleb(1), ...uleb(startBody.length), ...startBody]);
  const iovBlocked = Buffer.alloc(8);
  iovBlocked.writeUInt32LE(128, 0);
  iovBlocked.writeUInt32LE(blockedMsg.length, 4);
  const iovLeaked = Buffer.alloc(8);
  iovLeaked.writeUInt32LE(160, 0);
  iovLeaked.writeUInt32LE(leakedMsg.length, 4);
  const dataSection = section(11, [
    ...uleb(5),
    0x00, 0x41, 0x00, 0x0b, ...uleb(8), ...Array.from(iovBlocked),
    0x00, 0x41, 0x08, 0x0b, ...uleb(8), ...Array.from(iovLeaked),
    0x00, 0x41, ...uleb(64), 0x0b, ...uleb(relPath.length), ...Array.from(relPath),
    0x00, 0x41, ...uleb(128), 0x0b, ...uleb(blockedMsg.length), ...Array.from(blockedMsg),
    0x00, 0x41, ...uleb(160), 0x0b, ...uleb(leakedMsg.length), ...Array.from(leakedMsg),
  ]);
  return Buffer.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...typeSection,
    ...importSection,
    ...funcSection,
    ...memSection,
    ...exportSection,
    ...codeSection,
    ...dataSection,
  ]);
}

function buildWasiLoopModule(): Buffer {
  const typeSection = section(1, [...uleb(1), 0x60, 0x00, 0x00]);
  const funcSection = section(3, [...uleb(1), ...uleb(0)]);
  const memSection = section(5, [...uleb(1), 0x00, ...uleb(1)]);
  const exportSection = section(7, [
    ...uleb(2),
    ...strBytes('memory'), 0x02, ...uleb(0),
    ...strBytes('_start'), 0x00, ...uleb(0),
  ]);
  const body = [0x00, 0x03, 0x40, 0x0c, 0x00, 0x0b, 0x0b];
  const codeSection = section(10, [...uleb(1), ...uleb(body.length), ...body]);
  return Buffer.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...typeSection,
    ...funcSection,
    ...memSection,
    ...exportSection,
    ...codeSection,
  ]);
}

async function run(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-verify-tier1-'));
  const policyFile = path.join(tmpDir, 'sandbox-policy.json');
  const prevPolicyEnv = process.env.CC_SANDBOX_POLICY_PATH;
  const prevVaultEnv = process.env.CC_VAULT_PASSPHRASE;
  const prevGeminiEnv = process.env.GEMINI_API_KEY;
  process.env.CC_VAULT_PASSPHRASE = 'TOP_SECRET_VAULT_PASS_XYZ';
  process.env.GEMINI_API_KEY = 'AIzaSECRET_TEST_KEY_999';

  const daemon = await createDaemonApp({
    dataDir: tmpDir,
    port: 0,
    serveWeb: false,
    autoConnectMcp: false,
    startScheduler: false,
    healthCheckIntervalMs: 0,
    ociTransports: { 'oci-podman': makeOfflineMockTransport() },
  });

  try {
    const base = daemon.url;
    const agent = daemon.store.listAgents()[0];
    assert.ok(agent, 'Seeded agent must exist');

    // ── Check 1: Zero-Docker startup & 3-tier discovery ────────────────────
    const provRes = await fetch(`${base}/api/sandboxes/providers`);
    assert.equal(provRes.status, 200);
    const snap = (await provRes.json()) as {
      providers: Array<{ capabilities: { providerId: string; tier: string }; health: { status: string; available: boolean } }>;
      activeTier1ProviderId: string;
      activeTier2ProviderId: string | null;
      enterprisePolicyLocked: boolean;
    };
    const t1 = snap.providers.find((p) => p.capabilities.providerId === 'builtin-native-wasm');
    assert.ok(t1 && t1.health.available && t1.health.status === 'ready', 'Tier 1 Built-in must be ready with zero Docker');
    assert.equal(snap.activeTier1ProviderId, 'builtin-native-wasm');
    assert.ok(snap.providers.some((p) => p.capabilities.providerId === 'oci-podman'), 'Podman provider must be registered');
    assert.ok(snap.providers.some((p) => p.capabilities.providerId === 'remote-firecracker'), 'Firecracker provider must be registered');
    const resolved = await daemon.sandboxRegistry.resolveForAgent(agent);
    assert.equal(resolved.tier, 'tier1_builtin');
    assert.equal(resolved.providerId, 'builtin-native-wasm');
    pass('1. Zero-Docker startup & 3-tier discovery', `tier1=ready, activeTier2=${snap.activeTier2ProviderId ?? 'none'}`);

    // ── Check 2: Native OS isolation & secret env scrubbing ────────────────
    const printCmd =
      process.platform === 'win32'
        ? 'Write-Output "TIER=$env:CC_SANDBOX_TIER VAULT=$env:CC_VAULT_PASSPHRASE KEY=$env:GEMINI_API_KEY"'
        : 'echo "TIER=$CC_SANDBOX_TIER VAULT=$CC_VAULT_PASSPHRASE KEY=$GEMINI_API_KEY"';
    const envRun = await daemon.environmentRuntime.runCommand(agent, printCmd, { initiatedBy: 'agent', timeoutMs: 15_000 });
    assert.equal(envRun.exitCode, 0, `Expected exit 0, got ${envRun.exitCode}: ${envRun.stderr}`);
    assert.ok(envRun.stdout.includes('TIER=tier1_builtin'), `Missing CC_SANDBOX_TIER in stdout: ${envRun.stdout}`);
    assert.ok(!envRun.stdout.includes('TOP_SECRET_VAULT_PASS_XYZ'), 'CC_VAULT_PASSPHRASE must be scrubbed from Tier 1 exec');
    assert.ok(!envRun.stdout.includes('AIzaSECRET_TEST_KEY_999'), 'GEMINI_API_KEY must be scrubbed from Tier 1 exec');
    pass('2. Secret env scrubbing & Tier 1 metadata', envRun.stdout.trim());

    // ── Check 3: WebAssembly WASI sandbox (hello, path escape blocked, infinite loop timeout)
    const filesDir = path.join(agent.workspacePath, 'files');
    fs.mkdirSync(filesDir, { recursive: true });
    fs.writeFileSync(path.join(agent.workspacePath, 'secret.txt'), 'OUTSIDE_WORKSPACE_SECRET');
    fs.writeFileSync(path.join(filesDir, 'hello.wasm'), buildWasiHelloModule('HELLO_WASI\n'));
    fs.writeFileSync(path.join(filesDir, 'escape.wasm'), buildWasiEscapeModule());
    fs.writeFileSync(path.join(filesDir, 'loop.wasm'), buildWasiLoopModule());

    const localRt = (daemon.environmentRuntime as unknown as { localRuntime: LocalEnvironmentRuntime }).localRuntime;
    const helloRes = await localRt.runWasmModule(agent, 'hello.wasm', { timeoutMs: 10_000 });
    assert.equal(helloRes.exitCode, 0, `hello.wasm stderr=${helloRes.stderr}`);
    assert.ok(helloRes.stdout.includes('HELLO_WASI'), `Unexpected stdout: ${helloRes.stdout}`);

    const escapeRes = await localRt.runWasmModule(agent, 'escape.wasm', { timeoutMs: 10_000 });
    assert.ok(!escapeRes.stdout.includes('ESCAPE_LEAKED'), 'WASI sandbox MUST block ../secret.txt escape');
    assert.ok(escapeRes.stdout.includes('ESCAPE_BLOCKED') || escapeRes.exitCode !== 0, `Expected blocked escape, got: ${escapeRes.stdout}`);

    const loopRes = await localRt.runWasmModule(agent, 'loop.wasm', { timeoutMs: 400 });
    assert.ok(loopRes.killed && loopRes.timedOut, `Expected infinite WASM loop to time out cleanly, got ${JSON.stringify(loopRes)}`);
    pass('3. WebAssembly WASI sandbox (exec, path isolation, timeout)', `engine=${helloRes.isolationUsed}, loopKilled=${loopRes.durationMs}ms`);

    // ── Check 4: Native Exec Kill Switch via POST /api/sandboxes/stop-all ──
    const sleepCmd = process.platform === 'win32' ? 'Start-Sleep -Seconds 30' : 'sleep 30';
    const pendingKill = daemon.environmentRuntime.runCommand(agent, sleepCmd, { initiatedBy: 'agent', timeoutMs: 35_000 });
    await new Promise((r) => setTimeout(r, 400));
    const stopAllRes = await fetch(`${base}/api/sandboxes/stop-all`, { method: 'POST' });
    assert.equal(stopAllRes.status, 200);
    const stopAllJson = (await stopAllRes.json()) as { ok: boolean; stopped: number };
    assert.equal(stopAllJson.ok, true);
    const killedResult = await pendingKill;
    assert.equal(killedResult.killed, true, 'Long-running Tier 1 command must be terminated by stop-all');
    pass('4. Global stop-all Kill Switch terminates Tier 1 exec', `stopped=${stopAllJson.stopped}, duration=${killedResult.durationMs}ms`);

    // ── Check 5: Enterprise policy lockdown (403 on locked fields, oci-containerd blocked)
    fs.writeFileSync(
      policyFile,
      JSON.stringify({ blockedProviders: ['oci-containerd'], forceTier: 'tier1_builtin' }, null, 2),
      'utf-8',
    );
    process.env.CC_SANDBOX_POLICY_PATH = policyFile;

    const lockedSnap = (await (await fetch(`${base}/api/sandboxes/providers`)).json()) as {
      enterprisePolicyLocked: boolean;
      lockedFields: string[];
      providers: Array<{ capabilities: { providerId: string }; health: { status: string; available: boolean } }>;
    };
    assert.equal(lockedSnap.enterprisePolicyLocked, true);
    assert.ok(lockedSnap.lockedFields.includes('blockedProviders'));
    assert.ok(lockedSnap.lockedFields.includes('forceTier'));
    assert.ok(!lockedSnap.providers.some((p) => p.capabilities.providerId === 'oci-docker'), 'oci-docker must NOT exist');
    const ctdEntry = lockedSnap.providers.find((p) => p.capabilities.providerId === 'oci-containerd');
    assert.equal(ctdEntry?.health.status, 'blocked_by_policy', 'oci-containerd must report blocked_by_policy');

    const denyRes = await fetch(`${base}/api/sandboxes/policy`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blockedProviders: [] }),
    });
    assert.equal(denyRes.status, 403, 'Modifying locked enterprise policy field must return 403');

    const allowRes = await fetch(`${base}/api/sandboxes/policy`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultNetworkPolicy: 'none' }),
    });
    assert.equal(allowRes.status, 200, 'Modifying non-locked field must still succeed');
    pass('5. Enterprise policy lockdown', 'oci-containerd blocked_by_policy; locked PATCH -> 403; unlocked PATCH -> 200');

    // ── Check 6: Docker-free UI & setup script copy audit ───────────────────
    const repoRoot = path.resolve(process.cwd());
    const filesToAudit = [
      'apps/web/src/components/modals/GlobalSettingsModal.tsx',
      'apps/web/src/components/modals/AgentModal.tsx',
      'apps/web/src/components/env/LiveDesktopPanel.tsx',
      'apps/desktop/scripts/setupPrerequisites.ps1',
    ];
    const forbidden = [
      '1-CLICK INSTALL WSL2 & DOCKER',
      'START DOCKER DESKTOP',
      'Docker.DockerDesktop',
      'Docker Desktop',
      'oci-docker',
      'desktop_start_docker',
      'docker_offline',
      'setup/start-docker',
    ];
    for (const rel of filesToAudit) {
      const content = fs.readFileSync(path.join(repoRoot, rel), 'utf-8');
      for (const phrase of forbidden) {
        assert.ok(!content.includes(phrase), `Forbidden Docker Desktop prompt "${phrase}" found in ${rel}`);
      }
    }
    assert.ok(fs.existsSync(path.join(repoRoot, 'NOTICE')), 'Apache-2.0 NOTICE attribution file must exist');
    pass('6. Docker-agnostic UI/script copy audit & NOTICE file', 'zero Docker Desktop install/start prompts');

    console.log('\n[verify:sandbox-tier1] ALL 6/6 CHECKS PASSED.');
  } finally {
    if (prevPolicyEnv === undefined) delete process.env.CC_SANDBOX_POLICY_PATH;
    else process.env.CC_SANDBOX_POLICY_PATH = prevPolicyEnv;
    if (prevVaultEnv === undefined) delete process.env.CC_VAULT_PASSPHRASE;
    else process.env.CC_VAULT_PASSPHRASE = prevVaultEnv;
    if (prevGeminiEnv === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGeminiEnv;
    await daemon.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('[verify:sandbox-tier1] FAILED:', err);
  process.exit(1);
});
