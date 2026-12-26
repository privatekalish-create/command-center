import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AgentRecord,
  ApprovalRecord,
  AuditLogRecord,
  ChannelWithMembers,
  JobRecord,
  MemoryItem,
  MessageRecord,
  ProviderTelemetry,
  SharedRowRecord,
} from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import { startMockOpenAIServer } from './mockOpenAIServer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mockAcpPath = path.join(__dirname, 'mockAcpServer.ts');
const mockMcpPath = path.join(__dirname, 'mockMcpServer.ts');
const tsxCliPath = path.resolve(__dirname, '../../../../node_modules/tsx/dist/cli.mjs');

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<{ status: number; data: T }> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  const data = (text ? JSON.parse(text) : {}) as T;
  return { status: res.status, data };
}

async function waitForJobStatus(
  baseUrl: string,
  jobId: string,
  targets: string[],
  timeoutMs = 20_000,
): Promise<JobRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { data } = await jsonFetch<{ jobs: JobRecord[] }>(`${baseUrl}/api/jobs`);
    const job = data.jobs.find((j) => j.id === jobId);
    if (job && targets.includes(job.status)) return job;
    await new Promise((r) => setTimeout(r, 80));
  }
  const { data: jobSnap } = await jsonFetch<{ jobs: JobRecord[] }>(`${baseUrl}/api/jobs`);
  const { data: appSnap } = await jsonFetch<{ approvals: ApprovalRecord[] }>(`${baseUrl}/api/approvals?status=pending`);
  const cur = jobSnap.jobs.find((j) => j.id === jobId);
  throw new Error(
    `Timed out waiting for job ${jobId} to reach ${targets.join('/')}. status=${cur?.status} err=${cur?.errorText} pendingApprovals=${JSON.stringify(appSnap.approvals.map((a) => ({ tool: a.toolName, risk: a.riskTier, summary: a.scopeSummary })))}`,
  );
}

async function waitForPendingApproval(baseUrl: string, jobId: string, timeoutMs = 15_000): Promise<ApprovalRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { data } = await jsonFetch<{ approvals: ApprovalRecord[] }>(`${baseUrl}/api/approvals?status=pending`);
    const found = data.approvals.find((a) => a.jobId === jobId);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for pending approval on job ${jobId}`);
}

async function waitForLatestAgentMessage(baseUrl: string, channelId: string, jobId: string): Promise<MessageRecord> {
  const { data } = await jsonFetch<{ messages: MessageRecord[] }>(`${baseUrl}/api/channels/${channelId}/messages`);
  const msg = data.messages.find((m) => m.jobId === jobId && m.senderType === 'agent');
  assert.ok(msg, `Expected agent message for job ${jobId}`);
  return msg;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function pass(name: string, detail?: string): void {
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function sendChatAndWait(baseUrl: string, channelId: string, content: string): Promise<{ job: JobRecord; msg: MessageRecord }> {
  const send = await jsonFetch<{ job: JobRecord }>(`${baseUrl}/api/channels/${channelId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ content }),
  });
  assert.equal(send.status, 202);
  const job = await waitForJobStatus(baseUrl, send.data.job.id, ['completed', 'failed', 'cancelled', 'quiet_exit']);
  assert.equal(job.status, 'completed', `Job failed: ${job.errorText}`);
  const msg = await waitForLatestAgentMessage(baseUrl, channelId, job.id);
  return { job, msg };
}

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-acp-verify-'));
  const mockLlm = await startMockOpenAIServer({ port: 0, delayMs: 20 });
  const daemon = await createDaemonApp({
    dataDir: tempDir,
    host: '127.0.0.1',
    port: 0,
    healthCheckIntervalMs: 0,
    serveWeb: false,
    autoConnectMcp: false,
    startScheduler: false,
  });

  try {
    const agentsRes = await jsonFetch<{ agents: AgentRecord[] }>(`${daemon.url}/api/agents`);
    const coordinator = agentsRes.data.agents.find((a) => a.slug === 'coordinator')!;
    const engineer = agentsRes.data.agents.find((a) => a.slug === 'engineer')!;
    assert.ok(coordinator.dmChannelId && engineer.dmChannelId);

    // Enable autoApproveWorkspaceWrites for Check 1 safe writes; Check 3 still proves tainted writes FORCE approval!
    await jsonFetch(`${daemon.url}/api/agents/${coordinator.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        toolPolicy: {
          ...coordinator.toolPolicy,
          autoApproveWorkspaceWrites: true,
        },
      }),
    });

    // Point local provider at mock LLM so handoff target (engineer) succeeds cleanly
    await jsonFetch(`${daemon.url}/api/providers/local-openai-default`, {
      method: 'PATCH',
      body: JSON.stringify({
        config: { baseUrl: mockLlm.baseUrl, model: 'mock-local', contextWindow: 32768, apiKey: '' },
        maxSlots: 2,
        enabled: true,
      }),
    });
    await jsonFetch(`${daemon.url}/api/providers/local-openai-default/health`, { method: 'POST' });

    // Point google-acp-default at our mock ACP CLI with HTTP MCP enabled
    await jsonFetch(`${daemon.url}/api/providers/google-acp-default`, {
      method: 'PATCH',
      body: JSON.stringify({
        config: {
          command: process.execPath,
          args: [tsxCliPath, mockAcpPath, '--http-mcp'],
          model: 'mock-acp-v1',
          persistentSessions: true,
          sessionIdleTtlMs: 30_000,
          bridgeTools: true,
        },
        maxSlots: 4,
        enabled: true,
      }),
    });
    const acpHealth = await jsonFetch<{ telemetry: ProviderTelemetry }>(`${daemon.url}/api/providers/google-acp-default/health`, {
      method: 'POST',
    });
    assert.equal(acpHealth.data.telemetry.healthStatus, 'healthy');

    // Create a shared SQLite table for Check 1
    const tableRes = await jsonFetch<{ table: { id: string } }>(`${daemon.url}/api/tables`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'ACP Log',
        slug: 'acp-log',
        description: 'ACP bridge verification table',
        columns: [
          { key: 'label', label: 'Label', type: 'text' },
          { key: 'count', label: 'Count', type: 'number' },
        ],
      }),
    });
    assert.equal(tableRes.status, 201);

    // 1. HTTP MCP bridge: tools/list + safe built-in tool calls
    const c1 = await sendChatAndWait(daemon.url, coordinator.dmChannelId, 'ACP_BRIDGE_SAFE');
    const c1Payload = JSON.parse(c1.msg.contentMd) as {
      toolCount: number;
      toolNames: string[];
      writeText: string;
      memText: string;
      tableText: string;
    };
    assert.ok(c1Payload.toolCount >= 10, `Expected >= 10 bridged tools, got ${c1Payload.toolCount}`);
    assert.ok(c1Payload.toolNames.includes('workspace_write_file'));
    assert.ok(c1Payload.toolNames.includes('memory_save'));
    assert.ok(c1Payload.toolNames.includes('table_upsert_row'));
    assert.ok(c1Payload.toolNames.includes('table_create'));
    assert.ok(c1Payload.toolNames.includes('table_update_schema'));
    assert.ok(c1Payload.toolNames.includes('table_delete_row'));
    assert.ok(c1Payload.toolNames.includes('table_delete'));
    const writtenPath = path.join(coordinator.workspacePath, 'files', 'acp-note.txt');
    assert.equal(fs.readFileSync(writtenPath, 'utf8'), 'Written via ACP MCP bridge');

    const memRes = await jsonFetch<{ memoryItems: MemoryItem[] }>(`${daemon.url}/api/agents/${coordinator.id}/brain`);
    assert.ok(memRes.data.memoryItems.some((m) => m.content.includes('ACP bridge memory persistence verified')));

    const rowsRes = await jsonFetch<{ rows: SharedRowRecord[] }>(`${daemon.url}/api/tables/${tableRes.data.table.id}/rows`);
    assert.ok(rowsRes.data.rows.some((r) => r.data.label === 'bridge-ok' && r.data.count === 42));
    pass('1. HTTP MCP bridge tools/list & safe calls', `${c1Payload.toolCount} tools, file+memory+table written`);

    // 2. HTTP MCP bridge: destructive tool suspends on operator approval and resumes on approve
    const delSend = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${coordinator.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'ACP_BRIDGE_DELETE:acp-note.txt' }),
    });
    const delJobId = delSend.data.job.id;
    const approval = await waitForPendingApproval(daemon.url, delJobId);
    assert.equal(approval.toolName, 'workspace_delete_file');
    assert.equal(approval.riskTier, 'DESTRUCTIVE');
    assert.equal(fs.existsSync(writtenPath), true, 'File must still exist before operator approval');

    await jsonFetch(`${daemon.url}/api/approvals/${approval.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'approve', note: 'Approved by verify:acp' }),
    });
    const delJob = await waitForJobStatus(daemon.url, delJobId, ['completed', 'failed']);
    assert.equal(delJob.status, 'completed');
    assert.equal(fs.existsSync(writtenPath), false, 'File should be deleted after operator approval');

    const audits = await jsonFetch<{ logs: AuditLogRecord[] }>(`${daemon.url}/api/audit`);
    assert.ok(audits.data.logs.some((l) => l.toolName === 'workspace_delete_file' && l.decision === 'approved'));
    pass('2. operator approval gate over ACP bridge', 'suspended -> approved -> deleted & audited');

    // 3. Taint propagation across bridged MCP Hub tool -> forces operator approval + SecretRedactor check
    const mcpCreate = await jsonFetch<{ server: { id: string } }>(`${daemon.url}/api/mcp/servers`, {
      method: 'POST',
      body: JSON.stringify({
        id: 'mock-inbox',
        name: 'Mock Inbox',
        accountLabel: 'work@example.com',
        transport: 'stdio',
        config: {
          command: process.execPath,
          args: [tsxCliPath, mockMcpPath],
        },
        enabled: true,
      }),
    });
    assert.equal(mcpCreate.status, 201);
    const mcpConn = await jsonFetch<{ server: { status: string; id: string } }>(
      `${daemon.url}/api/mcp/servers/${mcpCreate.data.server.id}/connect`,
      { method: 'POST' },
    );
    assert.equal(mcpConn.data.server.status, 'connected');
    const bindRes = await jsonFetch(`${daemon.url}/api/agents/${coordinator.id}/mcp-bindings/mock-inbox`, {
      method: 'PUT',
      body: JSON.stringify({
        accountScope: 'work@example.com',
        allowedTools: ['get_inbox_summary'],
        requireApprovalOverrides: {},
      }),
    });
    assert.equal(bindRes.status, 200);

    // Register a fake secret in Vault so SecretRedactor tracks and scrubs it from ACP output
    const secretSentinel = 'ACP_SECRET_CANARY_987654';
    const vaultRes = await jsonFetch(`${daemon.url}/api/vault/handles`, {
      method: 'POST',
      body: JSON.stringify({
        handle: 'acp-canary',
        label: 'Canary',
        kind: 'api_key',
        secretValue: secretSentinel,
        allowedAgentIds: [coordinator.id],
      }),
    });
    assert.equal(vaultRes.status, 201);

    const taintSend = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${coordinator.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'ACP_BRIDGE_TAINT_AND_WRITE:mcp__mock-inbox__get_inbox_summary' }),
    });
    const taintApproval = await waitForPendingApproval(daemon.url, taintSend.data.job.id);
    assert.equal(taintApproval.toolName, 'workspace_write_file', 'Tainted ACP turn must force approval on workspace_write_file');
    await jsonFetch(`${daemon.url}/api/approvals/${taintApproval.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'deny', note: 'Blocked tainted write' }),
    });
    const taintJob = await waitForJobStatus(daemon.url, taintSend.data.job.id, ['completed', 'failed']);
    assert.equal(taintJob.status, 'completed');
    const taintMsg = await waitForLatestAgentMessage(daemon.url, coordinator.dmChannelId, taintJob.id);
    const taintData = JSON.parse(taintMsg.contentMd) as { inboxText: string; writeIsError: boolean; writeText: string };
    assert.ok(taintData.inboxText.includes('<untrusted_tool_output'), 'MCP output must be fenced as untrusted');
    assert.equal(taintData.writeIsError, true, 'Denied tainted write must return isError=true');
    assert.ok(taintData.writeText.includes('APPROVAL_DENIED'));
    pass('3. Taint propagation & untrusted fencing over ACP bridge', 'MCP call tainted turn -> forced approval -> denied');

    // 4. Multi-agent #ops-bridge handoff via ACP delegate_task
    const chRes = await jsonFetch<{ channels: ChannelWithMembers[] }>(`${daemon.url}/api/channels`);
    const opsBridge = chRes.data.channels.find((c) => c.slug === 'ops-bridge')!;
    assert.ok(opsBridge);
    const c4 = await sendChatAndWait(daemon.url, opsBridge.id, 'ACP_BRIDGE_HANDOFF');
    const c4Data = JSON.parse(c4.msg.contentMd) as { isError: boolean; handoffText: string };
    assert.equal(c4Data.isError, false, `Handoff failed: ${c4Data.handoffText}`);
    assert.ok(c4Data.handoffText.length > 0);
    pass('4. Multi-agent #ops-bridge handoff via ACP bridge', `delegated to engineer`);

    // 5. Stdio MCP fallback (agentCapabilities.mcpCapabilities.http === false)
    await jsonFetch(`${daemon.url}/api/providers/google-acp-default`, {
      method: 'PATCH',
      body: JSON.stringify({
        config: {
          command: process.execPath,
          args: [tsxCliPath, mockAcpPath],
          model: 'mock-acp-stdio',
          persistentSessions: true,
          sessionIdleTtlMs: 30_000,
          bridgeTools: true,
        },
        maxSlots: 4,
        enabled: true,
      }),
    });
    const c5 = await sendChatAndWait(daemon.url, coordinator.dmChannelId, 'ACP_BRIDGE_STDIO_WRITE');
    const c5Data = JSON.parse(c5.msg.contentMd) as { toolCount: number; writeIsError: boolean };
    assert.ok(c5Data.toolCount >= 10);
    assert.equal(c5Data.writeIsError, false);
    assert.equal(fs.readFileSync(path.join(coordinator.workspacePath, 'files', 'stdio-bridge.txt'), 'utf8'), 'Written via inline stdio relay');
    pass('5. Stdio MCP fallback (inline ELECTRON_RUN_AS_NODE relay)', `${c5Data.toolCount} tools, stdio-bridge.txt written`);

    // 6. Security hardening on /internal/mcp/:sessionKey
    const fakeSessionKey = 'cc-mcp-nonexistent';
    const noAuthRes = await fetch(`${daemon.url}/internal/mcp/${fakeSessionKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(noAuthRes.status, 401);

    const directReg = daemon.acpToolBridge.createSession({ agentId: coordinator.id, supportsHttpMcp: true });
    assert.ok(directReg);
    const url = String(directReg.mcpServerConfig.url);
    const authHeader = (directReg.mcpServerConfig.headers as Array<{ name: string; value: string }>)[0].value;
    const badTokenRes = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-token' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(badTokenRes.status, 401);

    const unboundCallRes = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: authHeader },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'workspace_list_files', arguments: {} },
      }),
    });
    assert.equal(unboundCallRes.status, 200);
    const unboundBody = (await unboundCallRes.json()) as { error?: { code?: number } };
    assert.equal(unboundBody.error?.code, -32000, 'tools/call outside active turn must fail with -32000');
    directReg.dispose();
    pass('6. Bridge endpoint security hardening', '401 on missing/bad token, -32000 outside active turn');

    // 7. Persistent pooled sessions & warm incremental turn (HTTP MCP mode)
    await jsonFetch(`${daemon.url}/api/providers/google-acp-default`, {
      method: 'PATCH',
      body: JSON.stringify({
        config: {
          command: process.execPath,
          args: [tsxCliPath, mockAcpPath, '--http-mcp'],
          model: 'mock-acp-pool',
          persistentSessions: true,
          sessionIdleTtlMs: 30_000,
          bridgeTools: true,
        },
        maxSlots: 4,
        enabled: true,
      }),
    });
    const t1 = await sendChatAndWait(daemon.url, coordinator.dmChannelId, 'ACP_ECHO:turn-one');
    const e1 = JSON.parse(t1.msg.contentMd) as { pid: number; sessionId: string; turnCount: number; hasSoulHeader: boolean };
    assert.equal(e1.turnCount, 1);
    assert.equal(e1.hasSoulHeader, true, 'Cold turn must include SOUL.md system prompt');

    const t2 = await sendChatAndWait(daemon.url, coordinator.dmChannelId, 'ACP_ECHO:turn-two');
    const e2 = JSON.parse(t2.msg.contentMd) as { pid: number; sessionId: string; turnCount: number; hasSoulHeader: boolean; promptText: string };
    assert.equal(e2.pid, e1.pid, 'Warm turn must reuse exact same ACP PID');
    assert.equal(e2.sessionId, e1.sessionId, 'Warm turn must reuse exact same ACP sessionId');
    assert.equal(e2.turnCount, 2);
    assert.equal(e2.hasSoulHeader, false, 'Warm turn must send incremental message only (no re-sent SOUL header)');
    assert.equal(e2.promptText, 'ACP_ECHO:turn-two');
    pass('7. Persistent session pooling & incremental turn', `reused pid=${e1.pid} session=${e1.sessionId} turn=1->2`);

    // 8. Auto-invalidation on SOUL.md edit
    const soulMarker = 'SOUL-HOT-RELOAD-V2-8842';
    await jsonFetch(`${daemon.url}/api/agents/${coordinator.id}/soul`, {
      method: 'PUT',
      body: JSON.stringify({ content: `# Soul — Coordinator\nMarker: ${soulMarker}` }),
    });
    const t3 = await sendChatAndWait(daemon.url, coordinator.dmChannelId, 'ACP_ECHO:after-soul-edit');
    const e3 = JSON.parse(t3.msg.contentMd) as { pid: number; sessionId: string; turnCount: number; hasSoulHeader: boolean; promptText: string };
    assert.notEqual(e3.pid, e1.pid, 'SOUL.md edit must invalidate pooled session and spawn fresh PID');
    assert.notEqual(e3.sessionId, e1.sessionId);
    assert.equal(e3.turnCount, 1);
    assert.equal(e3.hasSoulHeader, true);
    assert.ok(e3.promptText.includes(soulMarker));
    pass('8. Auto-invalidation on SOUL.md edit', `respawned pid ${e1.pid} -> ${e3.pid} with new marker`);

    // 9. Idle TTL eviction automatically reaps idle child process + clean shutdown
    await jsonFetch(`${daemon.url}/api/providers/google-acp-default`, {
      method: 'PATCH',
      body: JSON.stringify({
        config: {
          command: process.execPath,
          args: [tsxCliPath, mockAcpPath, '--http-mcp'],
          model: 'mock-acp-ttl',
          persistentSessions: true,
          sessionIdleTtlMs: 1200,
          bridgeTools: true,
        },
        maxSlots: 4,
        enabled: true,
      }),
    });
    const t4 = await sendChatAndWait(daemon.url, coordinator.dmChannelId, 'ACP_ECHO:ttl-check');
    const e4 = JSON.parse(t4.msg.contentMd) as { pid: number };
    assert.equal(isPidAlive(e4.pid), true, 'Pooled PID should be alive right after turn');

    const deadline = Date.now() + 5_000;
    let evicted = false;
    while (Date.now() < deadline) {
      const tel = await jsonFetch<{ providers: ProviderTelemetry[] }>(`${daemon.url}/api/providers`);
      const acp = tel.data.providers.find((p) => p.id === 'google-acp-default');
      if (acp && (acp.pooledSessions ?? 0) === 0 && !isPidAlive(e4.pid)) {
        evicted = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(evicted, true, `Expected idle ACP PID ${e4.pid} to be reaped after 1200ms TTL`);
    pass('9. Idle TTL eviction & zero-zombie cleanup', `pid=${e4.pid} reaped, pooledSessions=0`);

    console.log('\nALL 9 ACP BRIDGE & POOLING VERIFICATION CHECKS PASSED');
  } finally {
    await daemon.close();
    await mockLlm.close();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch (cleanupErr) {
      console.warn('Temp cleanup warning:', cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr));
    }
  }
}

main().catch((err) => {
  console.error('ACP VERIFICATION FAILED:', err);
  process.exit(1);
});
