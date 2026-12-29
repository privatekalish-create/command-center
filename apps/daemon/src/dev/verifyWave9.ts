import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  APPROVAL_TIER_METADATA,
  PERSONA_PRESETS,
  ProviderKindSchema,
  classifyActionClassForTool,
  type AgentRecord,
  type RiskTier,
} from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import { DEFAULT_BUILTIN_TOOLS, evaluateToolCall } from '../safety/policyEngine.js';
import { BUILTIN_RISK_MAP } from '../safety/riskClassifier.js';
import { wrapUntrustedOutput } from '../safety/untrustedData.js';
import {
  BUILTIN_TOOL_CATALOG,
  executeBuiltInTool,
  executeWebFetch,
  stripScriptTags,
} from '../tools/builtinTools.js';
import { computeAgentContextUsage } from '../runtime/sessionCompactor.js';

function pass(label: string, detail?: string): void {
  console.log(`[PASS] ${label}${detail ? ` — ${detail}` : ''}`);
}

function makeReadableStream(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
}

async function run(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-verify-wave9-'));
  process.env.CC_DATA_DIR = tempDir;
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
    const ac = new AbortController();
    const agent = (
      await fetch(`${daemon.url}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Wave9 Tester',
          division: 'QA',
          role: 'Verifier',
          approvalMode: 'unrestricted',
          environment: { mode: 'native', mountSharedFolder: 'read-write' },
        }),
      }).then((r) => r.json() as Promise<{ agent: AgentRecord }>)
    ).agent;
    const chId = agent.dmChannelId!;
    const job = daemon.store.createJob({ channelId: chId, agentId: agent.id, triggerType: 'chat' });

    // =========================================================================
    // Check 1: CodeQL #105 & #106 guards
    // =========================================================================
    const strippedDataHtml = stripScriptTags('<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>');
    const strippedDataPlain = stripScriptTags('<a href="data:text/plain;base64,SGVsbG8=">plain</a>');
    const strippedDataSvg = stripScriptTags('<img src="data:image/svg+xml;base64,PHN2Zz4=">');
    assert.ok(!strippedDataHtml.toLowerCase().includes('data:text/html'));
    assert.ok(!strippedDataPlain.toLowerCase().includes('data:text/plain'), '#106: all data: URIs must be rejected');
    assert.ok(!strippedDataSvg.toLowerCase().includes('data:image/svg+xml'), '#106: data: SVG must be rejected');

    // #105: waitForInboxReply uses fixed interval + deadline instead of variable setTimeout
    const peer = (
      await fetch(`${daemon.url}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Wave9 Peer', division: 'QA', role: 'Peer' }),
      }).then((r) => r.json() as Promise<{ agent: AgentRecord }>)
    ).agent;
    const timeoutStart = Date.now();
    const timeoutOut = JSON.parse(
      (
        await executeBuiltInTool(
          'agent_send_message',
          {
            toAgentSlug: peer.slug,
            subject: 'Ping',
            body: 'No reply expected',
            wakeRecipient: false,
            awaitReplyTimeoutMs: 150,
          },
          { agent, store: daemon.store, workspaces: daemon.workspaces, eventBus: daemon.orchestrator['eventBus'] },
        )
      ).output,
    ) as { replyReceived: boolean; timedOut: boolean };
    assert.equal(timeoutOut.replyReceived, false);
    assert.equal(timeoutOut.timedOut, true);
    assert.ok(Date.now() - timeoutStart < 3_000);
    pass('Check 1 (#105/#106): All data: URI schemes rejected & fixed-interval inbox reply deadline verified');

    // =========================================================================
    // Check 2: #119 & #122 Context usage exact sum & compaction
    // =========================================================================
    const usage = computeAgentContextUsage(daemon.store, agent, undefined, daemon.router);
    const bd = usage.breakdown!;
    const sum =
      bd.systemBaselineTokens +
      bd.compactedSummaryTokens +
      bd.messagesAndMediaTokens +
      (bd.providerOverheadTokens ?? 0);
    assert.equal(sum, usage.currentTokens, '#119/#122: breakdown buckets must sum exactly to currentTokens');
    assert.ok(typeof bd.providerOverheadTokens === 'number');
    pass('Check 2 (#119/#122): Context breakdown exact sum & provider overhead bucket verified');

    // =========================================================================
    // Check 3: #120 Full Auto rename & #121 Persona presets
    // =========================================================================
    assert.equal(APPROVAL_TIER_METADATA.unrestricted.label, 'Full Auto');
    assert.equal(APPROVAL_TIER_METADATA.unrestricted.shortLabel, 'Full Auto');
    assert.ok(
      APPROVAL_TIER_METADATA.unrestricted.hardFloorsNote.includes('Payment cards stay gated'),
      '#120 boundary qualifier preserved',
    );
    assert.ok(PERSONA_PRESETS.length >= 9, '#121 must ship >= 9 persona presets');
    for (const presetId of ['tactical', 'analytical', 'concise', 'engineer', 'analyst', 'writer', 'reviewer', 'ops-qa', 'researcher']) {
      assert.ok(PERSONA_PRESETS.some((p) => p.id === presetId), `Missing persona preset: ${presetId}`);
    }
    daemon.workspaces.writeSoul(agent.workspacePath, '# Persona\nTactical operator');
    assert.ok(daemon.workspaces.readSoul(agent.workspacePath).includes('Tactical'), '#121 SOUL.md compatibility preserved');
    pass('Check 3 (#120/#121): Full Auto metadata & 9 Persona presets verified');

    // =========================================================================
    // Check 4: #123 Auto-capture memory settings & schema fields
    // =========================================================================
    const ctxMem = daemon.store.getGlobalSettings().contextMemory;
    assert.equal(typeof ctxMem.autoCaptureMemories, 'boolean');
    const patches = daemon.store.patchGlobalSettings({ contextMemory: { autoCaptureMemories: false } });
    assert.equal(patches.contextMemory.autoCaptureMemories, false);
    daemon.store.patchGlobalSettings({ contextMemory: { autoCaptureMemories: true } });
    assert.equal(daemon.store.getGlobalSettings().contextMemory.autoCaptureMemories, true);
    pass('Check 4 (#123): Auto-capture memory toggle & settings integration verified');

    // =========================================================================
    // Check 5: #124 desktop_list_windows internal ghost filtering & wmClass unescape
    // =========================================================================
    const isoAgent: AgentRecord = {
      ...agent,
      environment: { ...agent.environment!, mode: 'isolated_desktop' },
    };
    const fakeDesktopRuntime = {
      listWindows: async () => ({
        activeWindowId: '0x200001',
        windows: [
          { id: '0x100001', title: '', wmClass: null, pid: null, active: false },
          { id: '0x100002', title: '', wmClass: 'openbox', pid: 42, active: false },
          { id: '0x200001', title: 'Command Center', wmClass: 'Command\\"Center\\"App', pid: 100, active: true },
        ],
      }),
    } as unknown as typeof daemon.desktopRuntime;
    const winFiltered = JSON.parse(
      (
        await executeBuiltInTool(
          'desktop_list_windows',
          {},
          { agent: isoAgent, store: daemon.store, workspaces: daemon.workspaces, desktopRuntime: fakeDesktopRuntime },
        )
      ).output,
    ) as { windows: Array<{ id: string; wmClass: string | null }> };
    assert.equal(winFiltered.windows.length, 1, '#124 must filter internal/nameless X11 ghost windows by default');
    assert.equal(winFiltered.windows[0].id, '0x200001');
    assert.equal(winFiltered.windows[0].wmClass, 'Command"Center"App', '#124 wmClass escaped quotes must be unescaped');

    const winAll = JSON.parse(
      (
        await executeBuiltInTool(
          'desktop_list_windows',
          { includeInternal: true },
          { agent: isoAgent, store: daemon.store, workspaces: daemon.workspaces, desktopRuntime: fakeDesktopRuntime },
        )
      ).output,
    ) as { windows: unknown[] };
    assert.equal(winAll.windows.length, 3, '#124 includeInternal=true must include internal windows');
    pass('Check 5 (#124): desktop_list_windows ghost filtering, includeInternal & wmClass unescape verified');

    // =========================================================================
    // Check 6: #125 tool_search category boundary & session/runtime context filtering
    // =========================================================================
    const allTools = daemon.toolRegistry.listAllowedToolsForAgent(agent, { channelKind: 'dm', quietExitEnabled: false });
    const uiSearch = JSON.parse(
      (
        await executeBuiltInTool(
          'tool_search',
          { category: 'ui' },
          { agent, store: daemon.store, workspaces: daemon.workspaces, availableToolsForSearch: allTools },
        )
      ).output,
    ) as { tools: Array<{ name: string }> };
    assert.ok(uiSearch.tools.every((t) => t.name.startsWith('ui_')));
    assert.equal(
      uiSearch.tools.some((t) => t.name === 'report_quiet_exit'),
      false,
      '#125 category="ui" must never substring-match report_quiet_exit',
    );
    // Even if stale descriptors are supplied for DM, tool_search filters out delegate_task and report_quiet_exit
    const dmSearch = JSON.parse(
      (
        await executeBuiltInTool(
          'tool_search',
          { query: 'task' },
          {
            agent,
            store: daemon.store,
            workspaces: daemon.workspaces,
            availableToolsForSearch: allTools,
            channelKind: 'dm',
            quietExitEnabled: false,
          },
        )
      ).output,
    ) as { tools: Array<{ name: string }> };
    assert.equal(dmSearch.tools.some((t) => t.name === 'delegate_task'), false, '#125 delegate_task excluded in DM');
    assert.equal(dmSearch.tools.some((t) => t.name === 'report_quiet_exit'), false, '#125 report_quiet_exit excluded in DM');
    pass('Check 6 (#125): tool_search category boundary & context filtering verified');

    // =========================================================================
    // Check 7: #126 dashboard_upsert_widget case-insensitive title dedupe
    // =========================================================================
    const dash = daemon.store.createDashboard({ slug: 'w9-dash', title: 'W9 Dash', description: '', widgets: [] });
    await executeBuiltInTool(
      'dashboard_upsert_widget',
      {
        dashboardSlug: dash.slug,
        widget: { id: 'w-orig', type: 'kpi', title: 'Open Bugs', value: 3 },
      },
      { agent, store: daemon.store, workspaces: daemon.workspaces },
    );
    await executeBuiltInTool(
      'dashboard_upsert_widget',
      {
        dashboardSlug: dash.slug,
        widget: { id: 'w-brand-new-id', type: 'kpi', title: 'open bugs', value: 1 },
      },
      { agent, store: daemon.store, workspaces: daemon.workspaces },
    );
    const updatedDash = daemon.store.getDashboard(dash.slug)!;
    assert.equal(updatedDash.widgets.length, 1, '#126 must update existing widget by case-insensitive title, not duplicate');
    assert.equal(updatedDash.widgets[0].id, 'w-orig');
    pass('Check 7 (#126): dashboard_upsert_widget title dedupe verified');

    // =========================================================================
    // Check 8: #127 env_list_shared_files mount info & agent_read_inbox readAt/status
    // =========================================================================
    const noneAgent: AgentRecord = {
      ...agent,
      environment: { ...agent.environment!, mountSharedFolder: 'none' },
    };
    const sharedNone = JSON.parse(
      (
        await executeBuiltInTool(
          'env_list_shared_files',
          {},
          { agent: noneAgent, store: daemon.store, workspaces: daemon.workspaces, environmentRuntime: daemon.environmentRuntime },
        )
      ).output,
    ) as { mountMode: string; mounted: boolean; message?: string; files: unknown[] };
    assert.equal(sharedNone.mountMode, 'none');
    assert.equal(sharedNone.mounted, false);
    assert.ok(sharedNone.message && /not mounted/i.test(sharedNone.message));
    assert.deepEqual(sharedNone.files, []);

    const sharedRw = JSON.parse(
      (
        await executeBuiltInTool(
          'env_list_shared_files',
          {},
          { agent, store: daemon.store, workspaces: daemon.workspaces, environmentRuntime: daemon.environmentRuntime },
        )
      ).output,
    ) as { mountMode: string; mounted: boolean };
    assert.equal(sharedRw.mountMode, 'read-write');
    assert.equal(sharedRw.mounted, true);

    // agent_read_inbox markAsRead returns updated status: 'read' & readAt
    daemon.store.createAgentInboxMessage({
      fromAgentId: peer.id,
      fromAgentSlug: peer.slug,
      fromAgentName: peer.name,
      toAgentId: agent.id,
      toAgentSlug: agent.slug,
      toAgentName: agent.name,
      subject: 'ReadMe Test',
      body: 'Inspect markAsRead output',
      payload: null,
      replyToId: null,
    });
    const inboxOut = JSON.parse(
      (
        await executeBuiltInTool(
          'agent_read_inbox',
          { status: 'unread', markAsRead: true },
          { agent, store: daemon.store, workspaces: daemon.workspaces },
        )
      ).output,
    ) as { markedAsReadCount: number; messages: Array<{ status: string; readAt: string | null }> };
    assert.equal(inboxOut.markedAsReadCount, 1);
    assert.equal(inboxOut.messages[0].status, 'read', '#127 marked message must report status="read"');
    assert.ok(inboxOut.messages[0].readAt, '#127 marked message must report populated readAt timestamp');
    pass('Check 8 (#127): env_list_shared_files mount status & agent_read_inbox status/readAt verified');

    // =========================================================================
    // Check 9: #128 20 missing tools parity, SSRF guard, table_query filters, webhooks
    // =========================================================================
    const wave9Tools: Array<{ name: string; tier: RiskTier; actionClass: string }> = [
      { name: 'web_fetch', tier: 'READ_ONLY', actionClass: 'read_only' },
      { name: 'feedback_get_report', tier: 'READ_ONLY', actionClass: 'read_only' },
      { name: 'webhook_create', tier: 'EXTERNAL_SIDE_EFFECT', actionClass: 'external_network' },
      { name: 'webhook_update', tier: 'EXTERNAL_SIDE_EFFECT', actionClass: 'external_network' },
      { name: 'webhook_delete', tier: 'DESTRUCTIVE', actionClass: 'workspace_delete' },
      { name: 'webhook_get_logs', tier: 'READ_ONLY', actionClass: 'read_only' },
      { name: 'desktop_copy_to_workspace', tier: 'WORKSPACE_WRITE', actionClass: 'workspace_write' },
      { name: 'desktop_copy_from_workspace', tier: 'EXTERNAL_SIDE_EFFECT', actionClass: 'external_network' },
      { name: 'routine_get_runs', tier: 'READ_ONLY', actionClass: 'read_only' },
      { name: 'channel_create_room', tier: 'SETTINGS_CHANGE', actionClass: 'config_settings' },
      { name: 'channel_update_members', tier: 'SETTINGS_CHANGE', actionClass: 'config_settings' },
      { name: 'channel_delete', tier: 'DESTRUCTIVE', actionClass: 'workspace_delete' },
      { name: 'agent_compact_context', tier: 'WORKSPACE_WRITE', actionClass: 'workspace_write' },
      { name: 'browser_upload_file', tier: 'EXTERNAL_SIDE_EFFECT', actionClass: 'browser_action' },
      { name: 'browser_get_downloads', tier: 'READ_ONLY', actionClass: 'read_only' },
      { name: 'browser_evaluate', tier: 'EXTERNAL_SIDE_EFFECT', actionClass: 'browser_action' },
      { name: 'env_delete_shared_file', tier: 'DESTRUCTIVE', actionClass: 'workspace_delete' },
      { name: 'agent_delete', tier: 'DESTRUCTIVE', actionClass: 'workspace_delete' },
      { name: 'agent_import', tier: 'SETTINGS_CHANGE', actionClass: 'config_settings' },
      { name: 'agent_export', tier: 'READ_ONLY', actionClass: 'read_only' },
    ];
    const catalogNames = new Set(BUILTIN_TOOL_CATALOG.map((t) => t.name));
    for (const t of wave9Tools) {
      assert.ok(catalogNames.has(t.name), `Missing catalog entry for ${t.name}`);
      assert.equal(BUILTIN_RISK_MAP[t.name], t.tier, `Risk tier mismatch for ${t.name}`);
      assert.ok(DEFAULT_BUILTIN_TOOLS.includes(t.name), `Missing DEFAULT_BUILTIN_TOOLS entry for ${t.name}`);
      const cls = classifyActionClassForTool({
        rawToolName: t.name,
        source: 'builtin',
        riskTier: t.tier,
        hasSecretOrVaultAccess: false,
        isConfigFileWrite: false,
      });
      assert.equal(cls, t.actionClass, `Action class mismatch for ${t.name}: got ${cls}`);
    }
    // Hard floors preserved even in unrestricted
    const unresAgent: AgentRecord = {
      ...agent,
      approvalMode: 'unrestricted',
      environment: { ...agent.environment!, mode: 'isolated_desktop' },
      toolPolicy: {
        ...agent.toolPolicy,
        allowedBuiltInTools: [...DEFAULT_BUILTIN_TOOLS],
        allowHostDesktopControl: true,
        environment: { ...agent.environment!, mode: 'isolated_desktop' },
      },
    };
    for (const hardTool of ['vault_fill_card', 'dashboard_delete', 'table_delete', 'host_desktop_click']) {
      const dec = evaluateToolCall({
        agent: unresAgent,
        qualifiedToolName: hardTool,
        rawToolName: hardTool,
        source: 'builtin',
        riskTier: BUILTIN_RISK_MAP[hardTool],
        args: {},
        turnTainted: false,
      });
      assert.equal(dec.action, 'require_approval', `Hard floor ${hardTool} must remain gated in unrestricted mode`);
    }

    // web_fetch SSRF guard & privacyStrict
    await assert.rejects(() => executeWebFetch({ url: 'http://127.0.0.1:8080/admin' }));
    await assert.rejects(() => executeWebFetch({ url: 'http://localhost:3000' }));
    const privFetch = await executeWebFetch({ url: 'https://example.com' }, { privacyStrict: true });
    assert.equal(privFetch.tainted, true);
    assert.match(privFetch.warning ?? '', /Privacy Strict/i);

    // web_fetch mocked fetch returns sanitized text
    const mockFetch = await executeWebFetch(
      { url: 'https://example.com/page' },
      {
        fetchFn: (async () =>
          new Response('<html><head><title>Demo</title></head><body><script>bad()</script><p>Hello World</p></body></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          })) as typeof fetch,
      },
    );
    assert.equal(mockFetch.tainted, true);
    assert.equal(mockFetch.title, 'Demo');
    assert.ok(mockFetch.text.includes('Hello World') && !mockFetch.text.includes('bad()'));
    // ToolRegistry fences web_fetch output as untrusted
    const fenced = wrapUntrustedOutput({ toolName: 'web_fetch', source: 'external_data', output: JSON.stringify(mockFetch) });
    assert.ok(fenced.includes('<untrusted_tool_output'));

    // table_query filter/sort/offset/limit
    const tbl = daemon.store.createSharedTable({
      name: 'W9 Table',
      slug: 'w9-table',
      description: '',
      columns: [{ key: 'k', label: 'K', type: 'text' }, { key: 'v', label: 'V', type: 'number' }],
    });
    daemon.store.upsertSharedRow({ tableId: tbl.id, data: { k: 'alpha', v: 10 }, createdBy: agent.slug });
    daemon.store.upsertSharedRow({ tableId: tbl.id, data: { k: 'beta', v: 30 }, createdBy: agent.slug });
    daemon.store.upsertSharedRow({ tableId: tbl.id, data: { k: 'gamma', v: 20 }, createdBy: agent.slug });
    const tq = JSON.parse(
      (
        await executeBuiltInTool(
          'table_query',
          { tableSlug: 'w9-table', filter: { column: 'v', operator: 'gte', value: 15 }, sort: { column: 'v', direction: 'desc' }, limit: 1 },
          { agent, store: daemon.store, workspaces: daemon.workspaces },
        )
      ).output,
    ) as { totalRows: number; rows: Array<{ data: { k: string; v: number } }> };
    assert.equal(tq.totalRows, 2);
    assert.equal(tq.rows.length, 1);
    assert.equal(tq.rows[0].data.k, 'beta');

    // webhook create/update/get_logs/delete
    const whCreate = JSON.parse(
      (
        await executeBuiltInTool(
          'webhook_create',
          { name: 'W9 Hook', slug: 'w9-hook', promptTemplate: 'Payload: {{payload}}' },
          { agent, store: daemon.store, workspaces: daemon.workspaces },
        )
      ).output,
    ) as { ok: boolean; webhook: { id: string; slug: string }; secret: string };
    assert.equal(whCreate.ok, true);
    assert.ok(whCreate.secret.startsWith('whsec_'));
    const whLogs = JSON.parse(
      (
        await executeBuiltInTool(
          'webhook_get_logs',
          { webhookId: whCreate.webhook.id },
          { agent, store: daemon.store, workspaces: daemon.workspaces },
        )
      ).output,
    ) as { webhookId: string; logs: unknown[] };
    assert.equal(whLogs.webhookId, whCreate.webhook.id);
    assert.ok(Array.isArray(whLogs.logs));
    await executeBuiltInTool(
      'webhook_update',
      { webhookId: whCreate.webhook.id, enabled: false },
      { agent, store: daemon.store, workspaces: daemon.workspaces },
    );
    assert.equal(daemon.store.getWebhook(whCreate.webhook.id)?.enabled, false);
    await executeBuiltInTool(
      'webhook_delete',
      { webhookId: whCreate.webhook.id },
      { agent, store: daemon.store, workspaces: daemon.workspaces },
    );
    assert.equal(daemon.store.getWebhook(whCreate.webhook.id), null);

    // channel_create_room / update_members / delete
    const roomRes = JSON.parse(
      (
        await executeBuiltInTool(
          'channel_create_room',
          { name: 'W9 Room', coordinatorAgentId: agent.id, memberAgentIds: [peer.id] },
          { agent, store: daemon.store, workspaces: daemon.workspaces },
        )
      ).output,
    ) as { ok: boolean; channel: { id: string; memberAgentIds: string[] } };
    assert.equal(roomRes.ok, true);
    assert.equal(roomRes.channel.memberAgentIds.length, 2);
    await executeBuiltInTool(
      'channel_delete',
      { channelId: roomRes.channel.id },
      { agent, store: daemon.store, workspaces: daemon.workspaces },
    );
    assert.equal(daemon.store.getChannel(roomRes.channel.id), null);

    // feedback_get_report
    const fb = daemon.store.createFeedbackReport({
      kind: 'bug',
      title: 'W9 Feedback',
      summary: 'Details here',
      severity: 'low',
      component: 'ui',
      source: 'agent',
    });
    const fbGet = JSON.parse(
      (
        await executeBuiltInTool(
          'feedback_get_report',
          { reportId: fb.id },
          { agent, store: daemon.store, workspaces: daemon.workspaces },
        )
      ).output,
    ) as { report: { id: string } };
    assert.equal(fbGet.report.id, fb.id);

    // agent_export
    const expRes = JSON.parse(
      (
        await executeBuiltInTool(
          'agent_export',
          { agentId: agent.id },
          { agent, store: daemon.store, workspaces: daemon.workspaces },
        )
      ).output,
    ) as { format: string; slug: string };
    assert.equal(expRes.format, 'command-center-agent-v1');
    assert.equal(expRes.slug, agent.slug);
    pass('Check 9 (#128): 20 new built-in tools catalog, risk/default parity, web_fetch SSRF & handlers verified');

    // =========================================================================
    // Check 10: #133 OpenCode free-tier provider contracts
    // =========================================================================
    assert.equal(ProviderKindSchema.safeParse('opencode').success, true, '#133 opencode provider kind must be valid');
    pass('Check 10 (#133): OpenCode free-tier provider contract verified');

    console.log('\n[verify:wave9] ALL 10/10 CHECKS PASSED.');
  } finally {
    await daemon.close();
    delete process.env.CC_DATA_DIR;
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore Windows SQLite WAL lock cleanup
    }
  }
}

run().catch((err) => {
  console.error('[verify:wave9] FAILED:', err);
  process.exit(1);
});
