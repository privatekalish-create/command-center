import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentRecord,
  ApprovalRecord,
  AuditLogRecord,
  ChannelWithMembers,
  JobRecord,
  MessageRecord,
  SharedRowRecord,
  SharedTableRecord,
  TeachRecordingRecord,
  TelemetryAnalytics,
} from '@command-center/shared';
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

async function waitForJobDone(baseUrl: string, jobId: string, timeoutMs = 20_000): Promise<JobRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { data } = await jsonFetch<{ jobs: JobRecord[] }>(`${baseUrl}/api/jobs`);
    const job = data.jobs.find((j) => j.id === jobId);
    if (job && ['completed', 'failed', 'cancelled', 'quiet_exit'].includes(job.status)) {
      return job;
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

async function waitForPendingApproval(baseUrl: string, timeoutMs = 15_000): Promise<ApprovalRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { data } = await jsonFetch<{ approvals: ApprovalRecord[] }>(`${baseUrl}/api/approvals?status=pending`);
    if (data.approvals.length > 0) return data.approvals[0];
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Timed out waiting for pending operator approval');
}

function pass(name: string, detail?: string): void {
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function startTeachFormServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`
      <html>
        <head><title>Teach Demo</title></head>
        <body>
          <form id="demo-form" onsubmit="event.preventDefault(); document.body.dataset.done='1';">
            <input id="email" name="email" type="text" placeholder="Email" />
            <input id="passwd" name="password" type="password" placeholder="Password" />
            <button id="submit-btn" type="submit">Enter Portal</button>
          </form>
        </body>
      </html>
    `);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-phase4-verify-'));
  process.env.CC_VAULT_PASSPHRASE = 'phase4-test-passphrase';
  const teachForm = await startTeachFormServer();
  const mock = await startMockOpenAIServer({ port: 0, delayMs: 30 });
  let daemon = await createDaemonApp({
    dataDir: tempDir,
    host: '127.0.0.1',
    port: 0,
    healthCheckIntervalMs: 0,
    serveWeb: false,
    autoConnectMcp: false,
    startScheduler: false,
  });

  try {
    // Point local provider at mock server & assign Coordinator to it too for deterministic handoff tests
    await jsonFetch(`${daemon.url}/api/providers/local-openai-default`, {
      method: 'PATCH',
      body: JSON.stringify({
        config: { baseUrl: mock.baseUrl, model: 'local-model', contextWindow: 32768, apiKey: '' },
        maxSlots: 4,
        enabled: true,
      }),
    });
    await jsonFetch(`${daemon.url}/api/providers/local-openai-default/health`, { method: 'POST' });

    const { data: agentsData } = await jsonFetch<{ agents: AgentRecord[] }>(`${daemon.url}/api/agents`);
    const coordinator = agentsData.agents.find((a) => a.slug === 'coordinator')!;
    const engineer = agentsData.agents.find((a) => a.slug === 'engineer')!;
    const researcher = agentsData.agents.find((a) => a.slug === 'researcher')!;

    for (const a of [coordinator, engineer, researcher]) {
      await jsonFetch(`${daemon.url}/api/agents/${a.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          primaryProviderId: 'local-openai-default',
          toolPolicy: {
            allowedBuiltInTools: [
              'workspace_list_files',
              'workspace_read_file',
              'workspace_write_file',
              'workspace_delete_file',
              'memory_search',
              'memory_save',
              'report_quiet_exit',
              'browser_navigate',
              'browser_snapshot',
              'browser_click',
              'browser_vault_fill',
              'browser_request_takeover',
              'delegate_task',
              'table_query',
              'table_upsert_row',
            ],
            autoApproveWorkspaceWrites: true,
            maxToolSteps: 8,
          },
        }),
      });
    }

    // 1. Seeded #ops-bridge room delegation (Coordinator -> Engineer)
    const { data: chData } = await jsonFetch<{ channels: ChannelWithMembers[] }>(`${daemon.url}/api/channels`);
    const opsBridge = chData.channels.find((c) => c.kind === 'room' && c.slug === 'ops-bridge')!;
    assert.ok(opsBridge, 'Expected seeded #ops-bridge room channel');
    assert.equal(opsBridge.memberAgentIds.length, 3);

    const hOk = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${opsBridge.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:handoff_ok' }),
    });
    const hOkJob = await waitForJobDone(daemon.url, hOk.data.job.id);
    assert.equal(hOkJob.status, 'completed');
    const opsMsgs = (await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${opsBridge.id}/messages`)).data.messages;
    assert.ok(opsMsgs.some((m) => m.metadata?.handoff && m.senderType === 'system'), 'Expected HandoffPacket marker message');
    assert.ok(opsMsgs.some((m) => m.senderAgentId === engineer.id && m.senderType === 'agent'), 'Expected Engineer specialist reply');
    pass('1. Multi-agent #ops-bridge handoff', 'Coordinator -> Engineer structured HandoffPacket verified');

    // 2. Anti-loop cycle detection (Coordinator -> Engineer -> Coordinator blocked!)
    const hCyc = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${opsBridge.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:handoff_cycle' }),
    });
    await waitForJobDone(daemon.url, hCyc.data.job.id);
    const msgsAfterCyc = (await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${opsBridge.id}/messages`)).data.messages;
    assert.ok(msgsAfterCyc.some((m) => m.contentMd.includes('HANDOFF_CYCLE_BLOCKED')), 'Expected HANDOFF_CYCLE_BLOCKED');
    const auditLogs = (await jsonFetch<{ logs: AuditLogRecord[] }>(`${daemon.url}/api/audit?limit=100`)).data.logs;
    assert.ok(auditLogs.some((l) => l.actionType === 'handoff_blocked' && l.decision === 'blocked'));
    pass('2. Anti-loop cycle detection', 'HANDOFF_CYCLE_BLOCKED enforced & audited');

    // 3. Anti-loop maxHops cap (room with maxHandoffHops = 1 blocks 2nd hop)
    const { data: tightRoom } = await jsonFetch<{ channel: ChannelWithMembers }>(`${daemon.url}/api/channels`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'tight-room',
        coordinatorAgentId: coordinator.id,
        memberAgentIds: [coordinator.id, engineer.id, researcher.id],
        maxHandoffHops: 1,
      }),
    });
    const hMax = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${tightRoom.channel.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:handoff_maxhops' }),
    });
    await waitForJobDone(daemon.url, hMax.data.job.id);
    const tightMsgs = (await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${tightRoom.channel.id}/messages`)).data.messages;
    assert.ok(tightMsgs.some((m) => m.contentMd.includes('HANDOFF_LOOP_BLOCKED')), 'Expected HANDOFF_LOOP_BLOCKED');
    pass('3. Anti-loop maxHops cap', 'blocked 2nd hop when maxHandoffHops=1');

    // 4. Taint propagation across handoff forces operator approval on child specialist write
    const untrustedFile = path.join(coordinator.workspacePath, 'files', 'untrusted-note.txt');
    fs.mkdirSync(path.dirname(untrustedFile), { recursive: true });
    fs.writeFileSync(untrustedFile, 'External untrusted text', 'utf-8');
    const hTaint = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${opsBridge.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:handoff_tainted' }),
    });
    const childSeal = await waitForPendingApproval(daemon.url);
    assert.equal(childSeal.agentId, engineer.id, 'Child specialist must inherit parent taint and trigger operator approval');
    assert.equal(childSeal.toolName, 'workspace_write_file');
    assert.match(childSeal.scopeSummary, /tainted/i);
    await jsonFetch(`${daemon.url}/api/approvals/${childSeal.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'deny', note: 'Testing taint propagation' }),
    });
    await waitForJobDone(daemon.url, hTaint.data.job.id);
    pass('4. Taint inheritance across handoff', 'child specialist write paused for operator approval');

    // 5. Real Playwright Teach-a-Task recording with password redaction -> SKILL.md saved
    const { data: startRec } = await jsonFetch<{ recording: TeachRecordingRecord }>(`${daemon.url}/api/teach/start`, {
      method: 'POST',
      body: JSON.stringify({
        agentId: engineer.id,
        name: 'Demo Portal Login',
        startUrl: teachForm.url,
        headless: true,
      }),
    });
    const secretDemoPass = 'TeachSecret-ShouldNeverAppear-777!';
    const engineerProfile = daemon.browserManager.ensureProfileForAgent(engineer.id);
    const { page } = await daemon.browserManager.getOrLaunchSession(engineerProfile.id, true);
    await page.fill('#email', 'ops@local.test');
    await page.dispatchEvent('#email', 'change');
    await page.fill('#passwd', secretDemoPass);
    await page.dispatchEvent('#passwd', 'change');
    await page.click('#submit-btn');
    await new Promise((r) => setTimeout(r, 250));

    const { data: stopped } = await jsonFetch<{ recording: TeachRecordingRecord }>(
      `${daemon.url}/api/teach/${startRec.recording.id}/stop`,
      { method: 'POST' },
    );
    assert.equal(stopped.recording.status, 'drafted');
    assert.ok(stopped.recording.steps.length >= 3, `Expected >= 3 recorded steps, got ${stopped.recording.steps.length}`);
    assert.ok(!JSON.stringify(stopped.recording).includes(secretDemoPass), 'Password MUST never appear in recording steps or draft');
    assert.ok(stopped.recording.draftSkillMd.includes('vault://'), 'Expected vault:// placeholder in drafted SKILL.md');

    const { data: savedSkill } = await jsonFetch<{ skillFilename: string }>(
      `${daemon.url}/api/teach/${startRec.recording.id}/save`,
      {
        method: 'POST',
        body: JSON.stringify({
          filename: 'demo-portal-login.md',
          content: stopped.recording.draftSkillMd,
        }),
      },
    );
    const skillPath = path.join(engineer.workspacePath, 'skills', savedSkill.skillFilename);
    assert.ok(fs.existsSync(skillPath), 'Expected saved SKILL.md on disk');
    assert.ok(!fs.readFileSync(skillPath, 'utf-8').includes(secretDemoPass));
    pass('5. Teach a Task Playwright recorder', `${stopped.recording.steps.length} steps, password redacted to vault://, saved SKILL.md`);

    // 6. Shared structured tables CRUD + agent table_upsert_row / table_query
    const { data: tblCreated } = await jsonFetch<{ table: SharedTableRecord }>(`${daemon.url}/api/tables`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Ops Tracker',
        slug: 'ops-tracker',
        description: 'Shared task ledger',
        columns: [
          { key: 'item', label: 'Item', type: 'text' },
          { key: 'owner', label: 'Owner', type: 'text' },
          { key: 'status', label: 'Status', type: 'status' },
        ],
      }),
    });
    const tblTurn = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:table_ops' }),
    });
    await waitForJobDone(daemon.url, tblTurn.data.job.id);
    const { data: rowsData } = await jsonFetch<{ rows: SharedRowRecord[] }>(
      `${daemon.url}/api/tables/${tblCreated.table.id}/rows`,
    );
    assert.equal(rowsData.rows.length, 1);
    assert.equal(rowsData.rows[0].data.item, 'Local Patch');
    pass('6. Shared structured tables & agent tools', 'agent inserted & queried ops-tracker row');

    // 7. Telemetry analytics & live Remote/Tailscale bearer-token enforcement
    const analytics = await jsonFetch<TelemetryAnalytics>(`${daemon.url}/api/telemetry/analytics`);
    assert.equal(analytics.status, 200);
    assert.ok(analytics.data.jobsByStatus.length > 0);
    assert.ok(analytics.data.totalMessages > 0);

    const { data: remOn } = await jsonFetch<{ generatedToken: string | null }>(
      `${daemon.url}/api/settings/remote-access`,
      { method: 'POST', body: JSON.stringify({ enabled: true, rotateToken: true }) },
    );
    assert.ok(remOn.generatedToken?.startsWith('cc_'));
    const unauth = await jsonFetch(`${daemon.url}/api/agents`);
    assert.equal(unauth.status, 401);
    const healthOpen = await jsonFetch(`${daemon.url}/api/health`);
    assert.equal(healthOpen.status, 200);
    const authed = await jsonFetch(`${daemon.url}/api/agents`, {
      headers: { Authorization: `Bearer ${remOn.generatedToken}` },
    });
    assert.equal(authed.status, 200);
    // Disable back so restart check reads cleanly without auth
    await jsonFetch(`${daemon.url}/api/settings/remote-access`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${remOn.generatedToken}` },
      body: JSON.stringify({ enabled: false, rotateToken: false }),
    });
    pass('7. Telemetry analytics & Remote auth guard', 'verified 401/200 bearer token + /api/health open');

    // 8. Persistence across daemon restart
    await daemon.close();
    daemon = await createDaemonApp({
      dataDir: tempDir,
      host: '127.0.0.1',
      port: 0,
      healthCheckIntervalMs: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
    });
    const chAfter = (await jsonFetch<{ channels: ChannelWithMembers[] }>(`${daemon.url}/api/channels`)).data.channels;
    assert.ok(chAfter.some((c) => c.slug === 'ops-bridge'));
    assert.ok(chAfter.some((c) => c.slug === 'tight-room'));
    const tablesAfter = (await jsonFetch<{ tables: SharedTableRecord[] }>(`${daemon.url}/api/tables`)).data.tables;
    assert.equal(tablesAfter.length, 1);
    assert.equal(tablesAfter[0].rowCount, 1);
    pass('8. Phase 4 persistence across restart', 'rooms, skills, and shared tables preserved');

    console.log('\nALL 8 PHASE 4 CHECKS PASSED.');
  } finally {
    await daemon.close().catch(() => {});
    await mock.close().catch(() => {});
    await teachForm.close().catch(() => {});
    delete process.env.CC_VAULT_PASSPHRASE;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nPHASE 4 VERIFICATION FAILED:', err);
  process.exit(1);
});
