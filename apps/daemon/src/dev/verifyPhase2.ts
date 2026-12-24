import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AgentRecord,
  ApprovalRecord,
  AuditLogRecord,
  JobRecord,
  McpServerRecord,
  MemoryItem,
  MessageRecord,
} from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import { startMockOpenAIServer } from './mockOpenAIServer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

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
    if (job && ['completed', 'failed', 'cancelled', 'quiet_exit'].includes(job.status)) {
      return job;
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

async function waitForPendingApproval(baseUrl: string, jobId: string, timeoutMs = 10_000): Promise<ApprovalRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { data } = await jsonFetch<{ approvals: ApprovalRecord[] }>(`${baseUrl}/api/approvals?status=pending`);
    const found = data.approvals.find((a) => a.jobId === jobId);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for pending operator approval on job ${jobId}`);
}

function readMcpLog(logPath: string): Array<{ tool: string; args: Record<string, unknown> }> {
  if (!fs.existsSync(logPath)) return [];
  return fs
    .readFileSync(logPath, 'utf-8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { tool: string; args: Record<string, unknown> });
}

function pass(name: string, detail?: string): void {
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-phase2-verify-'));
  const mcpLogPath = path.join(tempDir, 'mock-mcp-calls.jsonl');
  const mock = await startMockOpenAIServer({ port: 0, delayMs: 80 });
  const daemon = await createDaemonApp({
    dataDir: tempDir,
    host: '127.0.0.1',
    port: 0,
    healthCheckIntervalMs: 0,
    serveWeb: false,
    autoConnectMcp: false,
  });

  try {
    // Point local provider at mock OpenAI tool-calling server
    await jsonFetch(`${daemon.url}/api/providers/local-openai-default`, {
      method: 'PATCH',
      body: JSON.stringify({
        config: { baseUrl: mock.baseUrl, model: 'local-model', contextWindow: 32768, apiKey: '' },
        maxSlots: 2,
        enabled: true,
      }),
    });
    await jsonFetch(`${daemon.url}/api/providers/local-openai-default/health`, { method: 'POST' });

    const { data: agentsData } = await jsonFetch<{ agents: AgentRecord[] }>(`${daemon.url}/api/agents`);
    const engineer = agentsData.agents.find((a) => a.slug === 'engineer')!;
    const researcher = agentsData.agents.find((a) => a.slug === 'researcher')!;
    assert.ok(engineer.dmChannelId && researcher.dmChannelId);

    // 1. Real stdio MCP server connect, discovery & risk classification
    const mockMcpScript = path.resolve(__dirname, 'mockMcpServer.ts');
    const tsxBin = path.resolve(__dirname, '..', '..', '..', '..', 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const createSrv = await jsonFetch<{ server: McpServerRecord }>(`${daemon.url}/api/mcp/servers`, {
      method: 'POST',
      body: JSON.stringify({
        id: 'mock-work-mcp',
        name: 'Mock Work MCP',
        transport: 'stdio',
        accountLabel: 'work-account',
        config: {
          command: process.execPath,
          args: [tsxBin, mockMcpScript],
          env: { MOCK_MCP_LOG_FILE: mcpLogPath },
        },
        enabled: true,
      }),
    });
    assert.equal(createSrv.status, 201);

    const connRes = await jsonFetch<{ server: McpServerRecord }>(`${daemon.url}/api/mcp/servers/mock-work-mcp/connect`, {
      method: 'POST',
    });
    assert.equal(connRes.status, 200);
    assert.equal(connRes.data.server.status, 'connected');
    const toolsByName = new Map(connRes.data.server.discoveredTools.map((t) => [t.name, t.inferredRiskTier]));
    assert.equal(toolsByName.get('get_inbox_summary'), 'READ_ONLY');
    assert.equal(toolsByName.get('comms_send_email'), 'EXTERNAL_SIDE_EFFECT');
    assert.equal(toolsByName.get('ledger_transfer_funds'), 'FINANCIAL');
    pass('1. Real stdio MCP connect & risk classification', `${connRes.data.server.discoveredTools.length} tools classified`);

    // 2. Per-agent allowlist & account-scope hard denial
    // Researcher has NO MCP binding -> calling transfer must be hard-denied in code
    const denyNoBind = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${researcher.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:disallowed:mcp__mock-work-mcp__ledger_transfer_funds' }),
    });
    const denyNoBindJob = await waitForJobDone(daemon.url, denyNoBind.data.job.id);
    assert.equal(denyNoBindJob.status, 'completed');
    const archMsgs = await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${researcher.dmChannelId}/messages`);
    const lastArchMsg = [...archMsgs.data.messages].reverse().find((m) => m.senderType === 'agent')!;
    assert.match(lastArchMsg.contentMd, /POLICY_DENIED|TOOL_DENIED/);
    assert.equal(readMcpLog(mcpLogPath).length, 0, 'Disallowed MCP tool must NEVER execute');

    // Bind Engineer with MISMATCHED accountScope first -> must hard-deny
    await jsonFetch(`${daemon.url}/api/agents/${engineer.id}/mcp-bindings/mock-work-mcp`, {
      method: 'PUT',
      body: JSON.stringify({
        accountScope: 'personal-account',
        allowedTools: ['get_inbox_summary'],
        requireApprovalOverrides: {},
      }),
    });
    const mismatchTurn = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:disallowed:mcp__mock-work-mcp__get_inbox_summary' }),
    });
    await waitForJobDone(daemon.url, mismatchTurn.data.job.id);
    assert.equal(readMcpLog(mcpLogPath).length, 0, 'Account-scope mismatch must block execution');
    pass('2. Allowlist & account-scope hard denial', 'blocked unbound + wrong-scope MCP calls in code');

    // Now give Engineer matching work-account binding for all 3 mock MCP tools
    await jsonFetch(`${daemon.url}/api/agents/${engineer.id}/mcp-bindings/mock-work-mcp`, {
      method: 'PUT',
      body: JSON.stringify({
        accountScope: 'work-account',
        allowedTools: ['get_inbox_summary', 'comms_send_email', 'ledger_transfer_funds'],
        requireApprovalOverrides: {},
      }),
    });

    // 3. Read-only MCP tool auto-executes & wraps output in <untrusted_tool_output>
    const readTurn = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:mcp_read' }),
    });
    const readJob = await waitForJobDone(daemon.url, readTurn.data.job.id);
    assert.equal(readJob.status, 'completed');
    const msgsAfterRead = await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`);
    const lastReadMsg = [...msgsAfterRead.data.messages].reverse().find((m) => m.senderType === 'agent')!;
    assert.ok(lastReadMsg.contentMd.includes('<untrusted_tool_output'), 'Expected untrusted wrapper tag');
    assert.ok(lastReadMsg.contentMd.includes('&lt;untrusted_tool_output'), 'Expected escaped closing tag attempt');
    pass('3. Read-only MCP auto-exec & untrusted fencing', 'injection closing tag neutralized');

    // 4. Turn taint forces operator approval even when autoApproveWorkspaceWrites=true
    await jsonFetch(`${daemon.url}/api/agents/${engineer.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        toolPolicy: {
          allowedBuiltInTools: [
            'workspace_list_files',
            'workspace_read_file',
            'workspace_write_file',
            'workspace_delete_file',
            'memory_search',
            'memory_save',
          ],
          autoApproveWorkspaceWrites: true,
          maxToolSteps: 8,
        },
      }),
    });
    const taintedTurn = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:tainted_write' }),
    });
    const taintApproval = await waitForPendingApproval(daemon.url, taintedTurn.data.job.id);
    assert.equal(taintApproval.toolName, 'workspace_write_file');
    assert.match(taintApproval.scopeSummary, /tainted/i);
    await jsonFetch(`${daemon.url}/api/approvals/${taintApproval.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'approve' }),
    });
    const taintJob = await waitForJobDone(daemon.url, taintedTurn.data.job.id);
    assert.equal(taintJob.status, 'completed');
    assert.ok(fs.existsSync(path.join(engineer.workspacePath, 'files', 'notes', 'after-taint.txt')));
    pass('4. Taint-enforced operator approval', 'forced approval despite autoApproveWorkspaceWrites=true');

    // 5. Destructive workspace_delete_file suspends until Approve, then deletes file
    const delTarget = path.join(engineer.workspacePath, 'files', 'notes', 'to-delete.txt');
    fs.mkdirSync(path.dirname(delTarget), { recursive: true });
    fs.writeFileSync(delTarget, 'DELETE ME', 'utf-8');
    const delTurn = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:workspace_delete_file' }),
    });
    const delApproval = await waitForPendingApproval(daemon.url, delTurn.data.job.id);
    assert.equal(delApproval.riskTier, 'DESTRUCTIVE');
    assert.ok(fs.existsSync(delTarget), 'File must NOT be deleted before approval');
    await jsonFetch(`${daemon.url}/api/approvals/${delApproval.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'approve' }),
    });
    await waitForJobDone(daemon.url, delTurn.data.job.id);
    assert.ok(!fs.existsSync(delTarget), 'File must be deleted after approval');
    pass('5. Destructive tool operator approval Approve', 'file stayed intact until explicit approval');

    // 6. External comms_send_email suspends until Edit & Approve, delivers edited payload
    const emailTurn = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:mcp_email' }),
    });
    const emailApproval = await waitForPendingApproval(daemon.url, emailTurn.data.job.id);
    assert.equal(emailApproval.riskTier, 'EXTERNAL_SIDE_EFFECT');
    await jsonFetch(`${daemon.url}/api/approvals/${emailApproval.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({
        decision: 'edit_approve',
        editedPayload: {
          to: 'approved-recipient@example.com',
          subject: 'EDITED SUBJECT',
          body: 'EDITED BODY',
        },
      }),
    });
    await waitForJobDone(daemon.url, emailTurn.data.job.id);
    const emailCall = readMcpLog(mcpLogPath).find((e) => e.tool === 'comms_send_email');
    assert.ok(emailCall);
    assert.equal(emailCall.args.to, 'approved-recipient@example.com');
    assert.equal(emailCall.args.subject, 'EDITED SUBJECT');
    pass('6. External MCP Edit & Approve', 'delivered operator-edited payload, never original');

    // 7. Financial ledger_transfer_funds suspends until Deny, never executes MCP tool
    const xferTurn = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:mcp_transfer' }),
    });
    const xferApproval = await waitForPendingApproval(daemon.url, xferTurn.data.job.id);
    assert.equal(xferApproval.riskTier, 'FINANCIAL');
    await jsonFetch(`${daemon.url}/api/approvals/${xferApproval.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'deny', note: 'Unauthorized transfer' }),
    });
    await waitForJobDone(daemon.url, xferTurn.data.job.id);
    assert.ok(!readMcpLog(mcpLogPath).some((e) => e.tool === 'ledger_transfer_funds'), 'Denied financial tool must NEVER execute');
    const msgsAfterDeny = await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`);
    const lastDenyMsg = [...msgsAfterDeny.data.messages].reverse().find((m) => m.senderType === 'agent')!;
    assert.match(lastDenyMsg.contentMd, /APPROVAL_DENIED/);
    pass('7. Financial MCP operator approval Deny', 'blocked transfer, tool never invoked');

    // 8. Path traversal on workspace_write_file rejected by sandbox
    const travTurn = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:traversal_write' }),
    });
    await waitForJobDone(daemon.url, travTurn.data.job.id);
    assert.ok(!fs.existsSync(path.join(tempDir, 'evil.txt')));
    const msgsAfterTrav = await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`);
    const lastTravMsg = [...msgsAfterTrav.data.messages].reverse().find((m) => m.senderType === 'agent')!;
    assert.match(lastTravMsg.contentMd, /traversal|TOOL_ERROR/i);
    pass('8. Tool path traversal sandbox', 'rejected ../../evil.txt write');

    // 9. Built-in memory_save persists directly & is returned by FTS5 search
    const memTurn = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:memory_save' }),
    });
    await waitForJobDone(daemon.url, memTurn.data.job.id);
    const ftsRes = await jsonFetch<{ items: MemoryItem[] }>(
      `${daemon.url}/api/agents/${engineer.id}/memory/search?q=durable`,
    );
    assert.ok(ftsRes.data.items.some((i) => i.content.includes('Phase 2 durable memory saved via tool')));
    const { data: auditData } = await jsonFetch<{ logs: AuditLogRecord[] }>(`${daemon.url}/api/audit?limit=100`);
    assert.ok(auditData.logs.some((l) => l.actionType === 'approval_decision' && l.decision === 'edited_approved'));
    pass('9. Built-in memory_save + FTS5 + Audit trail', 'persisted and indexed immediately');

    console.log('\nALL 9 PHASE 2 CHECKS PASSED.');
  } finally {
    await daemon.close().catch(() => {});
    await mock.close().catch(() => {});
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nPHASE 2 VERIFICATION FAILED:', err);
  process.exit(1);
});
