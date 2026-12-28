import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentRecord,
  ApprovalRecord,
  DashboardDetailResponse,
  DashboardRecord,
  JobRecord,
  ProviderTelemetry,
  SseEvent,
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
  const text = await res.text();
  const data = (text ? JSON.parse(text) : {}) as T;
  return { status: res.status, data };
}

async function waitForJobDone(baseUrl: string, jobId: string, timeoutMs = 15_000): Promise<JobRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { data } = await jsonFetch<{ jobs: JobRecord[] }>(`${baseUrl}/api/jobs`);
    const job = data.jobs.find((j) => j.id === jobId);
    if (job && ['completed', 'failed', 'cancelled', 'quiet_exit'].includes(job.status)) return job;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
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

function pass(name: string, detail?: string): void {
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-dashboards-verify-'));
  const mockLlm = await startMockOpenAIServer({ port: 0, delayMs: 20 });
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
    // 1. Starter dashboard seeded + legacy migration check
    const initialDash = await jsonFetch<{ dashboards: DashboardRecord[] }>(`${daemon.url}/api/dashboards`);
    assert.equal(initialDash.status, 200);
    const opsBoard = initialDash.data.dashboards.find((d) => d.slug === 'operations-overview');
    assert.ok(opsBoard, 'Expected seeded operations-overview dashboard');
    assert.ok(opsBoard.widgets.length >= 4);
    const migRow = daemon.store.db.prepare('SELECT value FROM schema_meta WHERE key = ?').get('migration_dashboards_tools_v1') as unknown as { value: string } | undefined;
    assert.ok(migRow, 'Expected schema_meta migration_dashboards_tools_v1 marker');
    pass('1. Seeded starter dashboard & migration marker', `${opsBoard.title} (${opsBoard.widgets.length} widgets)`);

    // Configure local provider & engineer
    await jsonFetch(`${daemon.url}/api/providers/local-openai-default`, {
      method: 'PATCH',
      body: JSON.stringify({
        config: { baseUrl: mockLlm.baseUrl, model: 'mock-local', contextWindow: 32768, apiKey: '' },
        maxSlots: 2,
        enabled: true,
      }),
    });
    const hp = await jsonFetch<{ telemetry: ProviderTelemetry }>(`${daemon.url}/api/providers/local-openai-default/health`, { method: 'POST' });
    assert.equal(hp.data.telemetry.healthStatus, 'healthy');

    const agentsRes = await jsonFetch<{ agents: AgentRecord[] }>(`${daemon.url}/api/agents`);
    const engineer = agentsRes.data.agents.find((a) => a.slug === 'engineer')!;
    assert.ok(engineer.dmChannelId);

    // Enable autoApproveWorkspaceWrites so untainted dashboard writes succeed automatically
    await jsonFetch(`${daemon.url}/api/agents/${engineer.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ toolPolicy: { ...engineer.toolPolicy, autoApproveWorkspaceWrites: true } }),
    });

    // Track SSE events
    const seenEvents: string[] = [];
    const origEmit = daemon.orchestrator.getTelemetrySnapshot.bind(daemon.orchestrator);
    void origEmit;
    const sseAbort = new AbortController();
    const ssePromise = fetch(`${daemon.url}/api/events`, { signal: sseAbort.signal }).then(async (res) => {
      const reader = res.body?.getReader();
      if (!reader) return;
      const dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        for (const match of buf.matchAll(/^event:\s*(\S+)/gm)) {
          seenEvents.push(match[1]);
        }
        if (buf.length > 2000) buf = buf.slice(-1000);
      }
    }).catch(() => {});
    await new Promise((r) => setTimeout(r, 150));

    // 2. Agent creates new dashboard via dashboard_create + emits dashboard_updated
    const sendCreate = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:dashboard_create' }),
    });
    const jobCreate = await waitForJobDone(daemon.url, sendCreate.data.job.id);
    assert.equal(jobCreate.status, 'completed', `Create job failed: ${jobCreate.errorText}`);

    const detail1 = await jsonFetch<DashboardDetailResponse>(`${daemon.url}/api/dashboards/release-telemetry`);
    assert.equal(detail1.status, 200);
    assert.equal(detail1.data.dashboard.createdBy, 'engineer');
    assert.equal(detail1.data.dashboard.widgets.length, 2);
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(seenEvents.includes('dashboard_updated'), `Expected dashboard_updated SSE event, got: ${seenEvents.join(',')}`);
    pass('2. Agent dashboard_create & live SSE', 'release-telemetry created with 2 widgets');

    // 3. Agent updates existing widget in-place by title + binds a Shared-Table bar_chart
    const sendUpsert = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:dashboard_upsert' }),
    });
    const jobUpsert = await waitForJobDone(daemon.url, sendUpsert.data.job.id);
    assert.equal(jobUpsert.status, 'completed');

    const detail2 = await jsonFetch<DashboardDetailResponse>(`${daemon.url}/api/dashboards/release-telemetry`);
    assert.equal(detail2.data.dashboard.widgets.length, 2, 'Upsert matching by title must update in-place, not duplicate');
    const buildWidget = detail2.data.dashboard.widgets.find((w) => w.title === 'Build Status')!;
    assert.equal(buildWidget.type === 'kpi' ? buildWidget.value : '', 'VERIFIED');
    assert.equal(buildWidget.updatedBy, 'engineer');

    const tblRes = await jsonFetch<{ table: { id: string; slug: string } }>(`${daemon.url}/api/tables`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Ops Metrics',
        slug: 'ops-metrics',
        columns: [
          { key: 'metric', label: 'Metric', type: 'text' },
          { key: 'value', label: 'Value', type: 'number' },
        ],
      }),
    });
    assert.equal(tblRes.status, 201);

    const sendBind = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'TEST_TOOL:dashboard_bind_table' }),
    });
    const jobBind = await waitForJobDone(daemon.url, sendBind.data.job.id);
    assert.equal(jobBind.status, 'completed');
    pass('3. Agent dashboard_upsert_widget & table binding', 'updated Build Status in-place + bound ops-metrics bar_chart');

    // 4. Shared table row update updates resolvedTables & emits table_updated
    const rowRes = await jsonFetch(`${daemon.url}/api/tables/${tblRes.data.table.id}/rows`, {
      method: 'POST',
      body: JSON.stringify({ data: { metric: 'Deployments', value: 14 }, createdBy: 'user' }),
    });
    assert.equal(rowRes.status, 201);
    const detail3 = await jsonFetch<DashboardDetailResponse>(`${daemon.url}/api/dashboards/release-telemetry`);
    assert.ok(detail3.data.resolvedTables['ops-metrics'], 'Expected ops-metrics in resolvedTables');
    assert.equal(detail3.data.resolvedTables['ops-metrics'].rows[0].data.value, 14);
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(seenEvents.includes('table_updated'), 'Expected table_updated SSE event');
    pass('4. Live table-bound chart resolution & SSE', 'ops-metrics resolved value=14');

    sseAbort.abort();
    await ssePromise;

    // 5. Tainted turn forces operator approval before dashboard_upsert_widget executes
    const taintedJob = daemon.orchestrator.startAutomatedTurn({
      channelId: engineer.dmChannelId,
      agentId: engineer.id,
      promptMd: 'TEST_TOOL:dashboard_upsert',
      triggerType: 'webhook',
      quietExitEnabled: false,
      initialTainted: true,
    });
    const approval = await waitForPendingApproval(daemon.url, taintedJob.id);
    assert.equal(approval.toolName, 'dashboard_upsert_widget');
    await jsonFetch(`${daemon.url}/api/approvals/${approval.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'deny', note: 'Denied tainted dashboard mutation' }),
    });
    const finishedTainted = await waitForJobDone(daemon.url, taintedJob.id);
    assert.equal(finishedTainted.status, 'completed');
    pass('5. Tainted turn forces operator approval on dashboard write', 'denied tainted dashboard_upsert_widget');

    // 6. Agent dashboard_delete_widget (now properly DESTRUCTIVE -> requires operator approval) & persistence across restart
    const targetWidgetId = detail3.data.dashboard.widgets.find((w) => w.title === 'Checks Passed')!.id;
    const sendDel = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: `TEST_TOOL:dashboard_delete_widget:${targetWidgetId}` }),
    });
    const delApproval = await waitForPendingApproval(daemon.url, sendDel.data.job.id);
    assert.equal(delApproval.toolName, 'dashboard_delete_widget');
    await jsonFetch(`${daemon.url}/api/approvals/${delApproval.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'approve', note: 'Approved destructive widget delete' }),
    });
    const jobDel = await waitForJobDone(daemon.url, sendDel.data.job.id);
    assert.equal(jobDel.status, 'completed');

    // 7. AcpToolBridge exposes all 4 dashboard_* tools via tools/list
    const reg = daemon.acpToolBridge.createSession({ agentId: engineer.id, supportsHttpMcp: true });
    assert.ok(reg);
    const listRes = await fetch(String(reg.mcpServerConfig.url), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: (reg.mcpServerConfig.headers as Array<{ name: string; value: string }>)[0].value,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    const listBody = (await listRes.json()) as {
      result: {
        tools: Array<{
          name: string;
          inputSchema?: { properties?: Record<string, Record<string, unknown>> };
        }>;
      };
    };
    const names = listBody.result.tools.map((t) => t.name);
    for (const needed of ['dashboard_list', 'dashboard_create', 'dashboard_upsert_widget', 'dashboard_delete_widget']) {
      assert.ok(names.includes(needed), `Missing ${needed} in ACP bridge tools/list`);
    }
    const upsertTool = listBody.result.tools.find((t) => t.name === 'dashboard_upsert_widget')!;
    const widgetSchema = upsertTool.inputSchema?.properties?.widget as {
      properties?: Record<string, unknown>;
    };
    for (const field of ['items', 'points', 'markdown', 'tableSlug', 'value', 'columns', 'rows']) {
      assert.ok(field in (widgetSchema?.properties ?? {}), `Expected "${field}" in dashboard_upsert_widget schema`);
    }
    const createTool = listBody.result.tools.find((t) => t.name === 'dashboard_create')!;
    const createWidgetsItems = (
      createTool.inputSchema?.properties?.widgets as { items?: { properties?: Record<string, unknown> } }
    )?.items;
    assert.ok('items' in (createWidgetsItems?.properties ?? {}), 'Expected explicit widget schema on dashboard_create');
    reg.dispose();

    // Strict widget payload validation rejects mismatched/empty keys with actionable hints
    const freshEngineer = daemon.store.getAgent(engineer.id)!;
    const dashAc = new AbortController();
    const badBar = await daemon.toolRegistry.executeToolCall({
      agent: freshEngineer,
      jobId: jobDel.id,
      channelId: engineer.dmChannelId,
      callId: 'c-bad-bar',
      qualifiedName: 'dashboard_upsert_widget',
      args: {
        dashboardSlug: 'release-telemetry',
        widget: { type: 'bar_chart', title: 'Bad Bar', data: [{ label: 'A', value: 1 }] },
      },
      turnTainted: false,
      signal: dashAc.signal,
    });
    assert.equal(badBar.decision, 'error');
    assert.match(badBar.output, /data/);
    assert.match(badBar.output, /items/);

    const badLine = await daemon.toolRegistry.executeToolCall({
      agent: freshEngineer,
      jobId: jobDel.id,
      channelId: engineer.dmChannelId,
      callId: 'c-bad-line',
      qualifiedName: 'dashboard_upsert_widget',
      args: {
        dashboardSlug: 'release-telemetry',
        widget: { type: 'line_chart', title: 'Bad Line', series: [{ label: 'A', value: 1 }] },
      },
      turnTainted: false,
      signal: dashAc.signal,
    });
    assert.equal(badLine.decision, 'error');
    assert.match(badLine.output, /series/);
    assert.match(badLine.output, /points/);

    const badMd = await daemon.toolRegistry.executeToolCall({
      agent: freshEngineer,
      jobId: jobDel.id,
      channelId: engineer.dmChannelId,
      callId: 'c-bad-md',
      qualifiedName: 'dashboard_upsert_widget',
      args: {
        dashboardSlug: 'release-telemetry',
        widget: { type: 'markdown', title: 'Bad MD', content: 'hello' },
      },
      turnTainted: false,
      signal: dashAc.signal,
    });
    assert.equal(badMd.decision, 'error');
    assert.match(badMd.output, /content/);
    assert.match(badMd.output, /markdown/);

    const emptyBar = await daemon.toolRegistry.executeToolCall({
      agent: freshEngineer,
      jobId: jobDel.id,
      channelId: engineer.dmChannelId,
      callId: 'c-empty-bar',
      qualifiedName: 'dashboard_upsert_widget',
      args: {
        dashboardSlug: 'release-telemetry',
        widget: { type: 'bar_chart', title: 'Empty Bar' },
      },
      turnTainted: false,
      signal: dashAc.signal,
    });
    assert.equal(emptyBar.decision, 'error');
    assert.match(emptyBar.output, /missing data source/i);

    pass('7. ACP MCP bridge exposes all 4 dashboard_* tools & strict widget validation', `${names.length} total tools`);

    // Restart daemon & verify persistence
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
    const afterRestart = await jsonFetch<DashboardDetailResponse>(`${daemon.url}/api/dashboards/release-telemetry`);
    assert.equal(afterRestart.status, 200);
    assert.equal(afterRestart.data.dashboard.widgets.length, 2, 'Expected 2 widgets after delete + restart');
    assert.ok(!afterRestart.data.dashboard.widgets.some((w) => w.id === targetWidgetId));
    pass('6. dashboard_delete_widget & restart persistence', '2 widgets preserved across SQLite reload');

    // Type-check sanity for unused import
    const _evCheck: SseEvent['type'] = 'dashboard_updated';
    void _evCheck;

    console.log('\nALL 7 DASHBOARD VERIFICATION CHECKS PASSED');
  } finally {
    await daemon.close();
    await mockLlm.close();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

main().catch((err) => {
  console.error('DASHBOARD VERIFICATION FAILED:', err);
  process.exit(1);
});
