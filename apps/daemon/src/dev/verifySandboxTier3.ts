import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SandboxPolicySettingsSchema, type AgentRecord, type SandboxHealth, type SandboxRegistrySnapshot } from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import { startMockRemoteSandboxServer } from './mockRemoteSandboxServer.js';

function pass(label: string, detail?: string): void {
  console.log(`[PASS] ${label}${detail ? ` — ${detail}` : ''}`);
}

async function main(): Promise<void> {
  const tmpRoots: string[] = [];
  const mkTmp = (prefix: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tmpRoots.push(dir);
    return dir;
  };
  const prevPolicyEnv = process.env.CC_SANDBOX_POLICY_PATH;
  const prevVaultEnv = process.env.CC_VAULT_PASSPHRASE;
  const prevGeminiEnv = process.env.GEMINI_API_KEY;
  process.env.CC_VAULT_PASSPHRASE = 'HOST_VAULT_PASSPHRASE_SUPER_SECRET';
  process.env.GEMINI_API_KEY = 'AIzaHOST_GEMINI_KEY_NEVER_SEND';

  const mockRunner = await startMockRemoteSandboxServer({
    token: 'runner-bearer-token-42',
    version: '1.2.3-fc',
    kind: 'remote-firecracker',
  });

  try {
    // ── Checks 1–4 & 6 against live mock remote Firecracker runner ──────────
    const daemon = await createDaemonApp({
      dataDir: mkTmp('cc-t3-main-'),
      port: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      healthCheckIntervalMs: 0,
      ociTransports: {},
    });

    try {
      const base = daemon.url;
      // Store runner Bearer token strictly inside host Vault
      daemon.vaultService.createEntry({
        handle: 'corp-fc-token',
        label: 'Corporate Firecracker Token',
        kind: 'api_key',
        domainScope: null,
        secretValue: mockRunner.token,
        allowedAgentIds: [],
      });
      // Also store a separate sensitive Vault password that must NEVER leave the host
      daemon.vaultService.createEntry({
        handle: 'bank-login',
        label: 'Bank Login',
        kind: 'login',
        domainScope: 'bank.example.com',
        username: 'alice',
        password: 'BANK_RAW_PASSWORD_MUST_NEVER_LEAK',
        allowedAgentIds: [],
      });

      // ── Check 1: Authenticated Tier 3 Health & Wrong-Token Failure ────────
      const patchRes = await fetch(`${base}/api/sandboxes/policy`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          remoteRunnerKind: 'remote-firecracker',
          remoteRunnerUrl: mockRunner.url,
          remoteRunnerAuthMode: 'bearer',
          remoteRunnerVaultHandle: 'corp-fc-token',
        }),
      });
      assert.equal(patchRes.status, 200);
      const snap = (await patchRes.json()) as SandboxRegistrySnapshot;
      assert.equal(snap.activeTier3ProviderId, 'remote-firecracker', 'Firecracker runner must be active');

      const testRes = await fetch(`${base}/api/sandboxes/tier3/test`, { method: 'POST' });
      assert.equal(testRes.status, 200);
      const testJson = (await testRes.json()) as { health: SandboxHealth };
      assert.equal(testJson.health.available, true);
      assert.equal(testJson.health.status, 'ready');
      assert.equal(testJson.health.version, '1.2.3-fc');

      // Wrong token fails cleanly
      daemon.vaultService.createEntry({
        handle: 'bad-fc-token',
        label: 'Bad Token',
        kind: 'api_key',
        domainScope: null,
        secretValue: 'wrong-token',
        allowedAgentIds: [],
      });
      await fetch(`${base}/api/sandboxes/policy`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ remoteRunnerVaultHandle: 'bad-fc-token' }),
      });
      const badTest = (await (await fetch(`${base}/api/sandboxes/tier3/test`, { method: 'POST' })).json()) as {
        health: SandboxHealth;
      };
      assert.equal(badTest.health.available, false);
      assert.equal(badTest.health.status, 'error');

      // Restore valid token
      await fetch(`${base}/api/sandboxes/policy`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ remoteRunnerVaultHandle: 'corp-fc-token' }),
      });
      pass('1. Authenticated Tier 3 health & bad-token rejection', `version=${testJson.health.version}`);

      // ── Check 2: Lifecycle, Streaming NDJSON Exec & Abort Kill Switch ─────
      const t3 = daemon.sandboxRegistry.getTier3Provider('remote-firecracker');
      const created = await t3.create({
        agentId: 'ag-t3',
        agentSlug: 'fc-agent',
        workspaceHostDir: '/tmp/unused',
        workspaceAccess: 'read-write',
        sharedAccess: 'none',
        networkPolicy: { mode: 'full', hosts: [] },
        limits: { cpuCores: 2, memoryMb: 2048, pidsLimit: 256, defaultTimeoutMs: 15_000, maxOutputBytes: 65536 },
        desktopEnabled: true,
      });
      assert.equal(created.tier, 'tier3_remote_microvm');
      assert.equal(created.state, 'created');

      const started = await t3.start(created.sandboxId);
      assert.equal(started.state, 'running');
      assert.ok(started.vncTarget?.includes(created.sandboxId));
      assert.ok(started.cdpTarget?.includes(created.sandboxId));

      const chunks: string[] = [];
      const execOk = await t3.exec({
        sandboxId: created.sandboxId,
        command: 'echo hello',
        onStdout: (c) => chunks.push(c),
        env: {
          SAFE_VAR: 'hello-world',
          GEMINI_API_KEY: 'SHOULD_BE_SCRUBBED',
          CC_VAULT_PASSPHRASE: 'SHOULD_BE_SCRUBBED',
        },
      });
      assert.equal(execOk.exitCode, 0);
      assert.ok(chunks.length >= 2, `Expected >=2 streamed NDJSON chunks, got ${chunks.length}`);
      assert.ok(execOk.stdout.includes('CHUNK1:echo hello') && execOk.stdout.includes('CHUNK2:DONE'));
      assert.equal(execOk.isolationUsed, 'remote-firecracker-microvm');

      const ac = new AbortController();
      const killPromise = t3.exec({
        sandboxId: created.sandboxId,
        command: 'SLEEP_FOREVER',
        signal: ac.signal,
        timeoutMs: 15_000,
      });
      await new Promise((r) => setTimeout(r, 150));
      ac.abort();
      const killedRes = await killPromise;
      assert.equal(killedRes.killed, true, 'Aborted remote exec must return killed=true');
      await new Promise((r) => setTimeout(r, 50));
      assert.ok(mockRunner.killCalls.includes(created.sandboxId), 'Abort must hit POST /v1/sandboxes/:id/kill');

      // ── Check 3: Scoped Workspace File Sync & Path Traversal Guard ────────
      await t3.putWorkspaceFile(created.sandboxId, 'notes/hello.txt', Buffer.from('REMOTE_FILE_OK'));
      const listed = await t3.listWorkspaceFiles(created.sandboxId);
      assert.equal(listed.length, 1);
      assert.equal(listed[0].path, 'notes/hello.txt');
      const readBack = await t3.getWorkspaceFile(created.sandboxId, 'notes/hello.txt');
      assert.equal(readBack.bytes.toString('utf-8'), 'REMOTE_FILE_OK');

      await assert.rejects(() => t3.putWorkspaceFile(created.sandboxId, '../../etc/passwd', Buffer.from('x')), /traversal/i);
      await assert.rejects(() => t3.getWorkspaceFile(created.sandboxId, '../secret'), /traversal/i);
      await assert.rejects(() => t3.getWorkspaceFile(created.sandboxId, '/etc/passwd'), /Absolute path/i);
      // Direct server-side traversal rejection check
      const rawTrav = await fetch(`${mockRunner.url}/v1/sandboxes/${created.sandboxId}/files/content?path=..%2F..%2Fetc%2Fpasswd`, {
        headers: { Authorization: `Bearer ${mockRunner.token}` },
      });
      assert.equal(rawTrav.status, 403, 'Runner server must also reject path traversal with 403');

      const deleted = await t3.deleteWorkspaceFile(created.sandboxId, 'notes/hello.txt');
      assert.equal(deleted, true);
      pass('2 & 3. Lifecycle, streaming NDJSON exec, Kill Switch & file sync traversal guards', `chunks=${chunks.length}, killCalls=${mockRunner.killCalls.length}`);

      // ── Check 4: Host-Only Vault Boundary — Zero Secret Leakage on Wire ───
      const forbiddenSecrets = [
        'HOST_VAULT_PASSPHRASE_SUPER_SECRET',
        'AIzaHOST_GEMINI_KEY_NEVER_SEND',
        'BANK_RAW_PASSWORD_MUST_NEVER_LEAK',
        'SHOULD_BE_SCRUBBED',
      ];
      for (const rec of mockRunner.requests) {
        const serialized = `${rec.url}\n${JSON.stringify(rec.bodyText)}`;
        for (const sec of forbiddenSecrets) {
          assert.ok(!serialized.includes(sec), `Secret leaked in remote request ${rec.method} ${rec.url}!`);
        }
      }
      pass('4. Host-only Vault boundary', `inspected ${mockRunner.requests.length} remote requests — zero secret leaks`);

      // ── Check 6: Global stop-all hits Tier 3 /v1/sandboxes/stop-all ───────
      await t3.sleep(created.sandboxId);
      await t3.start(created.sandboxId);
      const stopAllRes = await fetch(`${base}/api/sandboxes/stop-all`, { method: 'POST' });
      assert.equal(stopAllRes.status, 200);
      assert.ok(mockRunner.stopAllCalls >= 1, 'stop-all must invoke remote /v1/sandboxes/stop-all');
      await t3.destroy(created.sandboxId);
      pass('6. Global stop-all stops remote Tier 3 sandboxes', `stopAllCalls=${mockRunner.stopAllCalls}`);
    } finally {
      await daemon.close();
    }

    // ── Check 5: Enterprise Policy Lockdown (forceTier, allowlist, maxNetworkPolicy)
    const dir5 = mkTmp('cc-t3-ent-');
    const policyFile = path.join(dir5, 'sandbox-policy.json');
    fs.writeFileSync(
      policyFile,
      JSON.stringify(
        {
          forceTier: 'tier3_remote_microvm',
          fallbackToTier1: true, // even if true, forceTier=tier3 must NEVER fall back!
          maxNetworkPolicy: 'loopback-only',
          defaultNetworkPolicy: 'none',
          allowedRemoteEndpoints: [mockRunner.url],
          remoteRunnerKind: 'remote-firecracker',
          remoteRunnerUrl: mockRunner.url,
          remoteRunnerVaultHandle: 'corp-fc-token',
        },
        null,
        2,
      ),
      'utf-8',
    );
    process.env.CC_SANDBOX_POLICY_PATH = policyFile;

    const entDaemon = await createDaemonApp({
      dataDir: dir5,
      port: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      healthCheckIntervalMs: 0,
      ociTransports: {},
    });
    try {
      const base5 = entDaemon.url;
      // Without token in vault, Tier 3 is offline — forceTier=tier3 must STILL NOT fall back!
      const agent = entDaemon.store.listAgents()[0];
      const resolved = await entDaemon.sandboxRegistry.resolveForAgent(agent);
      assert.equal(resolved.tier, 'tier3_remote_microvm', 'forceTier=tier3 must NEVER fall back to Tier 1/2');
      assert.equal(resolved.fallbackUsed, false);

      // PATCH /api/sandboxes/policy rejecting locked field
      const deny1 = await fetch(`${base5}/api/sandboxes/policy`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceTier: 'tier1_builtin' }),
      });
      assert.equal(deny1.status, 403);

      // PATCH /api/settings/global MUST ALSO enforce enterprise policy lock (cannot bypass!)
      const deny2 = await fetch(`${base5}/api/settings/global`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ desktopEnvironments: { sandboxPolicy: { maxNetworkPolicy: 'full' } } }),
      });
      assert.equal(deny2.status, 403);

      // Add token so we can test wire network clamping
      entDaemon.vaultService.createEntry({
        handle: 'corp-fc-token',
        label: 'Corporate Token',
        kind: 'api_key',
        domainScope: null,
        secretValue: mockRunner.token,
        allowedAgentIds: [],
      });
      const entT3 = entDaemon.sandboxRegistry.getTier3Provider('remote-firecracker');
      const clamped = await entT3.create({
        agentId: 'ag-clamp',
        agentSlug: 'clamped',
        workspaceHostDir: '/tmp/u',
        workspaceAccess: 'read-write',
        sharedAccess: 'none',
        networkPolicy: { mode: 'full', hosts: [] }, // must be clamped down to loopback-only!
        limits: { cpuCores: 1, memoryMb: 512, pidsLimit: 64, defaultTimeoutMs: 10_000, maxOutputBytes: 65536 },
      });
      const createdOnServer = mockRunner.sandboxes.get(clamped.sandboxId);
      assert.equal(createdOnServer?.networkPolicy.mode, 'loopback-only', 'Wire networkPolicy must be clamped to enterprise maxNetworkPolicy');
      await entT3.destroy(clamped.sandboxId);

      // Also verify disallowed endpoint check directly on Tier3RemoteProvider
      const entPolicyUnrestrictedUrl = path.join(dir5, 'policy-allowlist.json');
      fs.writeFileSync(
        entPolicyUnrestrictedUrl,
        JSON.stringify({ allowedRemoteEndpoints: ['https://corp.allowed.internal'] }, null, 2),
        'utf-8',
      );
      process.env.CC_SANDBOX_POLICY_PATH = entPolicyUnrestrictedUrl;
      const denyEvil = await fetch(`${base5}/api/sandboxes/policy`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ remoteRunnerUrl: 'https://evil.example.com' }),
      });
      assert.equal(denyEvil.status, 403, 'Disallowed remote URL must be rejected with 403');

      pass('5. Enterprise policy lockdown', 'no fallback on forceTier=tier3, 403 via both policy & global settings, network clamped to loopback-only, evil URL -> 403');
    } finally {
      await entDaemon.close();
    }

    // ── Check 7: Personal vs. Enterprise Setup Profiles & Legacy Docker Coercion
    const coerced = SandboxPolicySettingsSchema.parse({
      preferredOciEngine: 'docker',
      blockedProviders: ['oci-docker'],
    });
    assert.equal(coerced.preferredOciEngine, 'auto_podman_first');
    assert.deepEqual(coerced.blockedProviders, []);

    const dir7 = mkTmp('cc-t3-profiles-');
    delete process.env.CC_SANDBOX_POLICY_PATH;
    const profDaemon = await createDaemonApp({
      dataDir: dir7,
      port: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
      healthCheckIntervalMs: 0,
      ociTransports: {
        'oci-podman': {
          engineKind: 'oci-podman',
          displayName: 'Podman',
          endpoint: 'mock://podman-online',
          async ping() { return true; },
          isInstalled() { return true; },
          async getVersion() { return { version: '5.3.0', apiVersion: '1.45' }; },
          async inspectImage() { return null; },
          async buildImage() { return { exitCode: 0 }; },
          async listContainers() { return []; },
          async inspectContainer() { return null; },
          async createContainer() { return { id: 'mock' }; },
          async startContainer() {},
          async stopContainer() {},
          async removeContainer() {},
          async execCommand() { return { exitCode: 0, stdout: '', stderr: '', killed: false }; },
          async killExec() {},
          async checkWslStatus() { return { installed: null, version: null, distros: [] }; },
          getVncProxyTarget() { return null; },
        },
      },
    });
    try {
      // Set global default profile to enterprise
      const setEnt = await fetch(`${profDaemon.url}/api/sandboxes/policy`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deploymentProfile: 'enterprise' }),
      });
      assert.equal(setEnt.status, 200);

      // New agent without explicit profile inherits enterprise + manual
      const entAg = ((await (
        await fetch(`${profDaemon.url}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Inherited Ent', division: 'Corp', role: 'Analyst', environment: { mode: 'isolated_desktop' } }),
        })
      ).json()) as { agent: AgentRecord }).agent;
      assert.equal(entAg.deploymentProfile, 'enterprise');
      assert.equal(entAg.approvalMode, 'manual');

      // Enterprise isolated_desktop agent skips local Tier 2 Podman (falls back to Tier 1 when Tier 3 offline)
      const entOffResolved = await profDaemon.sandboxRegistry.resolveForAgent(entAg);
      assert.equal(entOffResolved.tier, 'tier1_builtin', 'Enterprise agent must skip local Tier 2 Podman when Tier 3 offline');
      assert.equal(entOffResolved.fallbackUsed, true);

      // Explicit Personal agent uses local Tier 2 Podman even when Tier 3 is offline
      const perAg = ((await (
        await fetch(`${profDaemon.url}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Personal Iso', division: 'Home', role: 'Helper', deploymentProfile: 'personal', environment: { mode: 'isolated_desktop' } }),
        })
      ).json()) as { agent: AgentRecord }).agent;
      assert.equal(perAg.deploymentProfile, 'personal');
      const perResolved = await profDaemon.sandboxRegistry.resolveForAgent(perAg);
      assert.equal(perResolved.tier, 'tier2_local_oci');
      assert.equal(perResolved.providerId, 'oci-podman');

      // Connect Tier 3: Enterprise agent -> Tier 3, Personal agent -> still Tier 2
      profDaemon.vaultService.createEntry({
        handle: 'corp-fc-token',
        label: 'Corporate Token',
        kind: 'api_key',
        domainScope: null,
        secretValue: mockRunner.token,
        allowedAgentIds: [],
      });
      await fetch(`${profDaemon.url}/api/sandboxes/policy`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          remoteRunnerKind: 'remote-firecracker',
          remoteRunnerUrl: mockRunner.url,
          remoteRunnerAuthMode: 'bearer',
          remoteRunnerVaultHandle: 'corp-fc-token',
        }),
      });
      const entOnResolved = await profDaemon.sandboxRegistry.resolveForAgent(entAg);
      assert.equal(entOnResolved.tier, 'tier3_remote_microvm');
      assert.equal(entOnResolved.providerId, 'remote-firecracker');
      const perOnResolved = await profDaemon.sandboxRegistry.resolveForAgent(perAg);
      assert.equal(perOnResolved.tier, 'tier2_local_oci');

      // Host enterprise policy lock rejects creating a Personal agent with 403
      const lockFile = path.join(dir7, 'ent-profile-lock.json');
      fs.writeFileSync(lockFile, JSON.stringify({ deploymentProfile: 'enterprise' }), 'utf-8');
      process.env.CC_SANDBOX_POLICY_PATH = lockFile;
      const denyPersonal = await fetch(`${profDaemon.url}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Blocked Personal', division: 'Home', role: 'Helper', deploymentProfile: 'personal' }),
      });
      assert.equal(denyPersonal.status, 403, 'Host-locked Enterprise policy must reject personal agent creation with 403');
      pass('7. Personal vs Enterprise setup profiles & legacy Docker coercion', 'routing, defaults, lock->403, coercion OK');
    } finally {
      await profDaemon.close();
    }

    console.log('\n[verify:sandbox-tier3] ALL 7/7 CHECKS PASSED.');
  } finally {
    await mockRunner.close();
    if (prevPolicyEnv === undefined) delete process.env.CC_SANDBOX_POLICY_PATH;
    else process.env.CC_SANDBOX_POLICY_PATH = prevPolicyEnv;
    if (prevVaultEnv === undefined) delete process.env.CC_VAULT_PASSPHRASE;
    else process.env.CC_VAULT_PASSPHRASE = prevVaultEnv;
    if (prevGeminiEnv === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGeminiEnv;
    for (const dir of tmpRoots) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error('[verify:sandbox-tier3] FAILED:', err);
  process.exit(1);
});
