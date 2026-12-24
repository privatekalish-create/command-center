import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentRecord,
  ApprovalRecord,
  GlobalSettings,
  JobRecord,
  MessageActivityStep,
  MessageRecord,
  SseEvent,
} from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import { SecretRedactor, redactSensitiveValue } from '../vault/secretRedactor.js';
import { startMockOpenAIServer } from './mockOpenAIServer.js';

function pass(name: string, detail?: string): void {
  console.log(`[PASS] ${name}${detail ? ` — ${detail}` : ''}`);
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = { ...(init?.headers as Record<string, string> | undefined) };
  if (init?.body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(url, {
    ...init,
    headers,
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

async function main(): Promise<void> {
  // ── Check 1: SecretRedactor scrubs Vault, TOTP, API keys, Bearer, Cookie, .env, PEM, JSON keys
  const redactor = new SecretRedactor();
  redactor.updateSecrets(['MySuperVaultPassword123!'], []);
  const dirtyText = [
    'vault=MySuperVaultPassword123!',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456',
    'openai=sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX1234',
    'anthropic=sk-ant-api03-abcdefghijklmnop123456',
    'google=AIzaSyA1234567890abcdefghijklmno',
    'Cookie: session=topsecretcookie; csrftoken=xyz',
    'DB_PASSWORD="env-password-value"',
    '{"api_key":"json-secret-value","normal":"hello"}',
    '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0\n-----END PRIVATE KEY-----',
  ].join('\n');
  const scrubbed = redactor.redact(dirtyText);
  for (const forbidden of [
    'MySuperVaultPassword123!',
    'eyJhbGciOiJIUzI1NiJ9.abcdef123456',
    'sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX1234',
    'sk-ant-api03-abcdefghijklmnop123456',
    'AIzaSyA1234567890abcdefghijklmno',
    'topsecretcookie',
    'env-password-value',
    'json-secret-value',
    'MIIEvQIBADANBgkqhkiG9w0',
  ]) {
    assert.ok(!scrubbed.includes(forbidden), `Redactor leaked secret: ${forbidden}`);
  }
  const scrubbedObj = redactSensitiveValue(
    {
      path: 'notes/ok.txt',
      apiKey: 'should-redact',
      nested: { password: 'hidden', token: 'hidden2', note: 'Bearer abcdef1234567890' },
    },
    redactor,
  );
  assert.equal(scrubbedObj.path, 'notes/ok.txt');
  assert.equal(scrubbedObj.apiKey, '[REDACTED:SECRET]');
  assert.equal(scrubbedObj.nested.password, '[REDACTED:SECRET]');
  assert.equal(scrubbedObj.nested.token, '[REDACTED:SECRET]');
  assert.ok(!scrubbedObj.nested.note.includes('abcdef1234567890'));
  pass('Check 1: SecretRedactor scrubs Vault, tokens, API keys, cookies, .env, PEM & JSON keys');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-activity-'));
  const mock = await startMockOpenAIServer({ port: 0, delayMs: 80 });
  const daemon = await createDaemonApp({
    dataDir: tempDir,
    host: '127.0.0.1',
    port: 0,
    healthCheckIntervalMs: 0,
    serveWeb: false,
    autoConnectMcp: false,
    startScheduler: false,
  });

  const events: SseEvent[] = [];
  const sseAbort = new AbortController();
  const sseTask = (async () => {
    try {
      const res = await fetch(`${daemon.url}/api/events`, { signal: sseAbort.signal });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx = buf.indexOf('\n\n');
        while (idx !== -1) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const dataLine = block.split('\n').find((l) => l.startsWith('data: '));
          if (dataLine) {
            try {
              events.push(JSON.parse(dataLine.slice(6)) as SseEvent);
            } catch {
              // ignore heartbeat
            }
          }
          idx = buf.indexOf('\n\n');
        }
      }
    } catch {
      // aborted
    }
  })();

  await new Promise((r) => setTimeout(r, 120));

  try {
    const provRes = await jsonFetch<{ provider: { id: string } }>(`${daemon.url}/api/providers`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Mock Activity Local',
        kind: 'openai_compat',
        maxSlots: 2,
        config: { baseUrl: mock.baseUrl, model: 'local-model', contextWindow: 32768 },
      }),
    });
    assert.equal(provRes.status, 201);

    const agRes = await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Activity Agent',
        division: 'Ops',
        role: 'Verifier',
        primaryProviderId: provRes.data.provider.id,
        approvalMode: 'smart_auto',
      }),
    });
    assert.equal(agRes.status, 201);
    const agent = agRes.data.agent;
    const channelId = agent.dmChannelId!;

    // ── Check 2: Global verboseActivityMode persistence
    const patchSettings = await jsonFetch<{ settings: GlobalSettings }>(`${daemon.url}/api/settings/global`, {
      method: 'PATCH',
      body: JSON.stringify({ appearance: { verboseActivityMode: true } }),
    });
    assert.equal(patchSettings.status, 200);
    assert.equal(patchSettings.data.settings.appearance.verboseActivityMode, true);
    pass('Check 2: Global appearance.verboseActivityMode persists in SQLite');

    // ── Check 3: Multi-step reasoning + tool turn emits SSE & redacts secrets
    const startIdx = events.length;
    const send1 = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${channelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:activity_secret' }),
    });
    assert.equal(send1.status, 202);
    const job1Id = send1.data.job.id;

    let completedMsg: MessageRecord | null = null;
    const deadline1 = Date.now() + 10_000;
    while (Date.now() < deadline1) {
      const doneEv = events
        .slice(startIdx)
        .find((e) => e.type === 'message_completed' && e.data.jobId === job1Id);
      if (doneEv && doneEv.type === 'message_completed') {
        completedMsg = doneEv.data;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(completedMsg, 'Expected message_completed for activity_secret turn');

    const turnEvents = events.slice(startIdx);
    const types = new Set(turnEvents.map((e) => e.type));
    for (const needed of ['status_change', 'thinking_delta', 'tool_start', 'tool_output', 'tool_end', 'turn_summary']) {
      assert.ok(types.has(needed as SseEvent['type']), `Missing SSE event type: ${needed}`);
    }

    const sseSerialized = JSON.stringify(turnEvents);
    for (const leak of [
      'sk-proj-SUPERSECRET1234567890abcdef',
      'sk-ant-api03-ShouldNeverAppear123456',
      'TopSecretPassword99!',
      'sid=xyz999',
    ]) {
      assert.ok(!sseSerialized.includes(leak), `SSE stream leaked secret: ${leak}`);
    }

    const stepsRes = await jsonFetch<{ messageId: string; steps: MessageActivityStep[] }>(
      `${daemon.url}/api/messages/${completedMsg.id}/steps`,
    );
    assert.equal(stepsRes.status, 200);
    assert.ok(stepsRes.data.steps.length >= 2, `Expected >=2 steps, got ${stepsRes.data.steps.length}`);
    const toolStep = stepsRes.data.steps.find((s) => s.kind === 'tool' && s.toolName === 'workspace_write_file');
    assert.ok(toolStep, 'Expected workspace_write_file step in SQLite message_steps');
    assert.equal(toolStep.label, 'Write file');
    assert.equal(toolStep.decision, 'auto_approved');
    assert.equal(toolStep.status, 'success');
    assert.ok(!JSON.stringify(stepsRes.data.steps).includes('sk-ant-api03-ShouldNeverAppear123456'));
    assert.ok(!JSON.stringify(stepsRes.data.steps).includes('TopSecretPassword99!'));

    const listMsgs = await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${channelId}/messages`);
    const reloaded = listMsgs.data.messages.find((m) => m.id === completedMsg!.id)!;
    assert.ok(Array.isArray(reloaded.metadata.activitySteps));
    assert.ok((reloaded.metadata.activitySteps as MessageActivityStep[]).length >= 2);
    pass('Check 3: SSE events emitted, secrets redacted, SQLite message_steps & reload verified');

    // ── Check 4: Manual approval emits approval_wait & records user_approved verdict
    await jsonFetch(`${daemon.url}/api/agents/${agent.id}/approval-mode`, {
      method: 'PATCH',
      body: JSON.stringify({ approvalMode: 'manual' }),
    });
    const idx4 = events.length;
    const send2 = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${channelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:workspace_write_file' }),
    });
    assert.equal(send2.status, 202);
    let approval: ApprovalRecord | null = null;
    const deadline2 = Date.now() + 8_000;
    while (Date.now() < deadline2) {
      const ev = events.slice(idx4).find((e) => e.type === 'approval_requested');
      if (ev && ev.type === 'approval_requested') {
        approval = ev.data;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(approval, 'Expected approval_requested in manual mode');
    assert.ok(
      events.slice(idx4).some((e) => e.type === 'approval_wait'),
      'Expected approval_wait SSE event',
    );
    await jsonFetch(`${daemon.url}/api/approvals/${approval.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'approve' }),
    });
    let msg2: MessageRecord | null = null;
    while (Date.now() < deadline2) {
      const doneEv = events
        .slice(idx4)
        .find((e) => e.type === 'message_completed' && e.data.jobId === send2.data.job.id);
      if (doneEv && doneEv.type === 'message_completed') {
        msg2 = doneEv.data;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(msg2, 'Expected message_completed after approval');
    const steps2 = await jsonFetch<{ steps: MessageActivityStep[] }>(`${daemon.url}/api/messages/${msg2.id}/steps`);
    const approvedStep = steps2.data.steps.find((s) => s.toolName === 'workspace_write_file');
    assert.equal(approvedStep?.decision, 'user_approved');
    pass('Check 4: approval_wait emitted and user_approved verdict persisted');

    // ── Check 5: Kill Switch abort marks active step stopped & persists turn_summary
    const idx5 = events.length;
    const send3 = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${channelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:activity_slow' }),
    });
    assert.equal(send3.status, 202);
    const deadline3 = Date.now() + 5_000;
    while (Date.now() < deadline3) {
      if (events.slice(idx5).some((e) => e.type === 'thinking_delta')) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    await jsonFetch(`${daemon.url}/api/jobs/${send3.data.job.id}/cancel`, { method: 'POST' });
    let stoppedSummary: { status: string } | null = null;
    let stoppedMsgId: string | null = null;
    while (Date.now() < deadline3 + 4_000) {
      const ts = events
        .slice(idx5)
        .find((e) => e.type === 'turn_summary' && e.data.jobId === send3.data.job.id);
      if (ts && ts.type === 'turn_summary') {
        stoppedSummary = ts.data.summary;
        stoppedMsgId = ts.data.messageId;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(stoppedSummary, 'Expected turn_summary on cancel');
    assert.equal(stoppedSummary.status, 'stopped');
    assert.ok(stoppedMsgId);
    const steps3 = await jsonFetch<{ steps: MessageActivityStep[] }>(
      `${daemon.url}/api/messages/${stoppedMsgId}/steps`,
    );
    assert.ok(steps3.data.steps.some((s) => s.status === 'stopped'), 'Expected aborted step to be marked stopped');
    pass('Check 5: Kill Switch abort stops turn and persists stopped step status');

    console.log('\nALL VERIFY ACTIVITY TRACE CHECKS PASSED (5/5)');
  } finally {
    sseAbort.abort();
    await sseTask.catch(() => {});
    await daemon.close();
    await mock.close();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore transient lock
    }
  }
}

main().catch((err) => {
  console.error('VERIFY ACTIVITY TRACE FAILED:', err);
  process.exit(1);
});
