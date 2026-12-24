import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { APP_VERSION, type AgentRecord, type AuditLogRecord, type ChangelogEntry, type JobRecord, type MessageRecord, type ProviderTelemetry, type TelemetrySnapshot } from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import { startMockOpenAIServer } from './mockOpenAIServer.js';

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

async function waitForJobDone(baseUrl: string, jobId: string, timeoutMs = 15_000): Promise<JobRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { data } = await jsonFetch<{ jobs: JobRecord[] }>(`${baseUrl}/api/jobs`);
    const job = data.jobs.find((j) => j.id === jobId);
    if (job && (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled' || job.status === 'quiet_exit')) {
      return job;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

function pass(name: string, detail?: string): void {
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-phase1-verify-'));
  let mock = await startMockOpenAIServer({ port: 0, delayMs: 700 });
  let daemon = await createDaemonApp({
    dataDir: tempDir,
    host: '127.0.0.1',
    port: 0,
    healthCheckIntervalMs: 0,
    serveWeb: false,
  });

  try {
    // 1. Seeded providers, divisions, and 3 agents
    const agentsRes = await jsonFetch<{ agents: AgentRecord[] }>(`${daemon.url}/api/agents`);
    assert.equal(agentsRes.status, 200);
    assert.equal(agentsRes.data.agents.length, 3, 'Expected 3 seeded agents');

    const telRes = await jsonFetch<TelemetrySnapshot>(`${daemon.url}/api/telemetry`);
    assert.equal(telRes.status, 200);
    assert.equal(telRes.data.totalAgents, 3);
    assert.equal(telRes.data.providers.length, 3);

    const healthRes = await jsonFetch<{ ok: boolean; version: string }>(`${daemon.url}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.data.version, APP_VERSION);

    const changelogRes = await jsonFetch<{ version: string; entries: ChangelogEntry[] }>(`${daemon.url}/api/changelog`);
    assert.equal(changelogRes.status, 200);
    assert.equal(changelogRes.data.version, APP_VERSION);
    assert.ok(changelogRes.data.entries.length >= 6);
    assert.equal(changelogRes.data.entries[0].version, APP_VERSION);

    pass('1. Seeded state, telemetry & version/changelog API', `${agentsRes.data.agents.map((a) => a.slug).join(', ')} (v${APP_VERSION})`);

    // Point local provider at our ephemeral mock server
    await jsonFetch(`${daemon.url}/api/providers/local-openai-default`, {
      method: 'PATCH',
      body: JSON.stringify({
        config: { baseUrl: mock.baseUrl, model: 'local-model', contextWindow: 32768, apiKey: '' },
        maxSlots: 2,
        enabled: true,
      }),
    });
    const localHealth = await jsonFetch<{ telemetry: ProviderTelemetry }>(`${daemon.url}/api/providers/local-openai-default/health`, {
      method: 'POST',
    });
    assert.equal(localHealth.data.telemetry.healthStatus, 'healthy');

    const engineer = agentsRes.data.agents.find((a) => a.slug === 'engineer')!;
    const researcher = agentsRes.data.agents.find((a) => a.slug === 'researcher')!;
    assert.ok(engineer.dmChannelId && researcher.dmChannelId);

    // 2. Soul & Memory hot-reload + FTS5 search
    const soulMarker = 'SOUL-MARKER-ALPHA-99';
    const memMarker = 'PROJECT-ORION';
    await jsonFetch(`${daemon.url}/api/agents/${engineer.id}/soul`, {
      method: 'PUT',
      body: JSON.stringify({ content: `# Soul\nSignature phrase: ${soulMarker}` }),
    });
    await jsonFetch(`${daemon.url}/api/agents/${engineer.id}/memory`, {
      method: 'PUT',
      body: JSON.stringify({ content: `# Memory\nPrimary dock: Workspace Hub 7` }),
    });
    await jsonFetch(`${daemon.url}/api/agents/${engineer.id}/memory/items`, {
      method: 'POST',
      body: JSON.stringify({
        tier: 'core',
        category: 'codename',
        content: `Project Codename: ${memMarker}`,
        pinned: true,
      }),
    });

    const ftsRes = await jsonFetch<{ items: Array<{ content: string }> }>(
      `${daemon.url}/api/agents/${engineer.id}/memory/search?q=${memMarker}`,
    );
    assert.ok(ftsRes.data.items.some((i) => i.content.includes(memMarker)), 'FTS5 search must return new memory item');

    const turnRes = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'Confirm Soul and Memory telemetry.' }),
    });
    assert.equal(turnRes.status, 202);
    const doneJob = await waitForJobDone(daemon.url, turnRes.data.job.id);
    assert.equal(doneJob.status, 'completed', `Expected completed, got ${doneJob.status}: ${doneJob.errorText}`);

    const msgRes = await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`);
    const lastAgentMsg = [...msgRes.data.messages].reverse().find((m) => m.senderType === 'agent');
    assert.ok(lastAgentMsg?.contentMd.includes(soulMarker), 'Streamed reply must reflect updated SOUL.md');
    assert.ok(lastAgentMsg?.contentMd.includes(memMarker), 'Streamed reply must reflect new FTS5 memory item');
    assert.ok(lastAgentMsg?.contentMd.includes('Workspace Hub 7'), 'Streamed reply must reflect updated MEMORY.md');
    pass('2. Soul & Memory hot-reload + FTS5 search', `verified ${soulMarker} + ${memMarker}`);

    // 3. GPU Slot Semaphore concurrency cap (maxSlots = 1)
    await jsonFetch(`${daemon.url}/api/providers/local-openai-default`, {
      method: 'PATCH',
      body: JSON.stringify({ maxSlots: 1 }),
    });
    mock.resetCounters();
    let maxObservedActive = 0;
    let maxObservedQueued = 0;

    const sendA = jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'Slot test Alpha' }),
    });
    const sendB = jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${researcher.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'Slot test Beta' }),
    });
    const [resA, resB] = await Promise.all([sendA, sendB]);

    const pollTimer = setInterval(() => {
      const tel = daemon.router.getProviderTelemetry('local-openai-default');
      if (tel) {
        if (tel.activeSlots > maxObservedActive) maxObservedActive = tel.activeSlots;
        if (tel.queuedRequests > maxObservedQueued) maxObservedQueued = tel.queuedRequests;
      }
    }, 25);

    const [jobA, jobB] = await Promise.all([
      waitForJobDone(daemon.url, resA.data.job.id),
      waitForJobDone(daemon.url, resB.data.job.id),
    ]);
    clearInterval(pollTimer);

    assert.equal(jobA.status, 'completed');
    assert.equal(jobB.status, 'completed');
    assert.equal(mock.getPeakConcurrentRequests(), 1, 'Mock server must never see >1 concurrent request when maxSlots=1');
    assert.ok(maxObservedActive <= 1, `activeSlots exceeded limit: ${maxObservedActive}`);
    assert.ok(maxObservedQueued >= 1, `expected queuedRequests >= 1, observed ${maxObservedQueued}`);
    pass('3. GPU Slot Semaphore throttling', `peakConcurrent=${mock.getPeakConcurrentRequests()}, maxQueued=${maxObservedQueued}`);

    // 4. Privacy-strict routing & fallback audit when local server stops
    await mock.close();
    const archTurn = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${researcher.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'Should fail locally without cloud leak' }),
    });
    const archJob = await waitForJobDone(daemon.url, archTurn.data.job.id);
    assert.equal(archJob.status, 'failed');
    assert.match(archJob.errorText ?? '', /offline|PRIVACY LOCK/i);

    // Ensure Engineer (non-privacy-strict) attempts fallback and records provider_fallback audit
    await jsonFetch(`${daemon.url}/api/agents/${engineer.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ fallbackProviderId: 'google-acp-default', privacyStrict: false }),
    });
    // Also check Researcher with an explicit non-local fallback refuses with PRIVACY LOCK
    await jsonFetch(`${daemon.url}/api/agents/${researcher.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ fallbackProviderId: 'google-acp-default', privacyStrict: true }),
    });
    const archStrictTurn = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${researcher.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'Refuse cloud fallback test' }),
    });
    const archStrictJob = await waitForJobDone(daemon.url, archStrictTurn.data.job.id);
    assert.equal(archStrictJob.status, 'failed');
    assert.match(archStrictJob.errorText ?? '', /PRIVACY LOCK/i);

    const engineerTurn = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'Trigger fallback audit test' }),
    });
    await waitForJobDone(daemon.url, engineerTurn.data.job.id, 15_000);
    const auditRes = await jsonFetch<{ logs: AuditLogRecord[] }>(`${daemon.url}/api/audit?limit=50`);
    assert.ok(auditRes.data.logs.some((l) => l.actionType === 'privacy_lock_blocked'), 'Expected privacy_lock_blocked audit entry');
    assert.ok(auditRes.data.logs.some((l) => l.actionType === 'provider_fallback'), 'Expected provider_fallback audit entry');
    pass('4. Privacy-strict lock & fallback audit', 'verified PRIVACY LOCK + fallback audit entry');

    // 5. SQLite persistence across daemon restart
    await daemon.close();
    daemon = await createDaemonApp({
      dataDir: tempDir,
      host: '127.0.0.1',
      port: 0,
      healthCheckIntervalMs: 0,
      serveWeb: false,
    });
    const brainAfter = await jsonFetch<{ soulMd: string; memoryMd: string; memoryItems: Array<{ content: string }> }>(
      `${daemon.url}/api/agents/${engineer.id}/brain`,
    );
    assert.ok(brainAfter.data.soulMd.includes(soulMarker));
    assert.ok(brainAfter.data.memoryMd.includes('Workspace Hub 7'));
    assert.ok(brainAfter.data.memoryItems.some((i) => i.content.includes(memMarker)));
    const msgsAfter = await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`);
    assert.ok(msgsAfter.data.messages.length >= 2);
    pass('5. SQLite & workspace persistence across restart', `${msgsAfter.data.messages.length} messages preserved`);

    // 6. Workspace path sandbox rejection (raw HTTP avoids WHATWG fetch collapsing '..' client-side)
    const parsedUrl = new URL(daemon.url);
    const rawTraversalStatus = await new Promise<number>((resolve, reject) => {
      const req = http.get(
        {
          hostname: parsedUrl.hostname,
          port: parsedUrl.port,
          path: `/api/agents/${engineer.id}/files/../../config.json`,
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
    });
    assert.ok(rawTraversalStatus === 400 || rawTraversalStatus === 403, `Expected 400/403 for raw traversal, got ${rawTraversalStatus}`);
    const encodedTraversal = await jsonFetch<{ error: string }>(
      `${daemon.url}/api/agents/${engineer.id}/files/..%2F..%2Fconfig.json`,
    );
    assert.ok(
      encodedTraversal.status === 400 || encodedTraversal.status === 403,
      `Expected 400/403 for encoded traversal, got ${encodedTraversal.status}`,
    );
    pass('6. Workspace path sandbox', `rejected raw=${rawTraversalStatus}, encoded=${encodedTraversal.status}`);

    // 7. Google ACP health probe (direct Node unwrap, no .ps1 failure)
    const acpHealth = await jsonFetch<{ telemetry: ProviderTelemetry }>(`${daemon.url}/api/providers/google-acp-default/health`, {
      method: 'POST',
    });
    assert.equal(acpHealth.status, 200);
    assert.equal(acpHealth.data.telemetry.healthStatus, 'healthy', `ACP health failed: ${acpHealth.data.telemetry.healthDetail}`);
    pass('7. Google ACP initialize probe', acpHealth.data.telemetry.healthDetail ?? 'healthy');

    // 8. Web SSE stream initial telemetry snapshot
    const sseController = new AbortController();
    const sseRes = await fetch(`${daemon.url}/api/events`, { signal: sseController.signal });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const { value } = await reader.read();
    const firstChunk = new TextDecoder().decode(value);
    assert.ok(firstChunk.includes('telemetry_snapshot'), 'Expected initial telemetry_snapshot on SSE connect');
    sseController.abort();
    pass('8. SSE telemetry stream', 'received initial telemetry_snapshot');

    console.log('\nALL 8 PHASE 1 CHECKS PASSED.');
  } finally {
    await daemon.close().catch(() => {});
    await mock.close().catch(() => {});
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nPHASE 1 VERIFICATION FAILED:', err);
  process.exit(1);
});
