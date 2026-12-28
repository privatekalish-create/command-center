import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  GlobalSettings,
  MessageRecord,
  SharedRowRecord,
  SharedTableRecord,
  TelemetryAnalytics,
} from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import { computeEstimatedCostUsd } from '../providers/pricingCatalog.js';
import type { AgentTurnRequest, ModelProviderAdapter, TurnEvent } from '../providers/types.js';
import { buildStructuredCompactionSummary } from '../runtime/sessionCompactor.js';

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

function pass(name: string, detail?: string): void {
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
}

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-wave3-verify-'));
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
    const agentWs = path.join(tempDir, 'workspaces', 'wave3-qa');
    fs.mkdirSync(path.join(agentWs, 'files'), { recursive: true });
    const agent = daemon.store.createAgent({
      name: 'Wave3 QA',
      slug: 'wave3-qa',
      division: 'Operations',
      role: 'QA Tester',
      icon: 'terminal-dev',
      workspacePath: agentWs,
      primaryProviderId: null,
      fallbackProviderId: null,
      modelOverride: null,
      reasoningEffort: null,
      privacyStrict: false,
      toolPolicy: {
        allowedBuiltInTools: [
          'table_query',
          'table_create',
          'table_update_schema',
          'table_upsert_row',
          'workspace_list_files',
        ],
        autoApproveWorkspaceWrites: true,
        maxToolSteps: 2,
      },
    });
    const channelId = agent.dmChannelId!;

    // ── Check 1: #41 / #43 Strict Shared Table Row Validation ───────────────
    const tblRes = await jsonFetch<{ table: SharedTableRecord }>(`${daemon.url}/api/tables`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Strict QA Table',
        slug: 'strict-qa-table',
        description: 'Schema validation test table',
        columns: [
          { key: 'item', label: 'Item', type: 'text' },
          { key: 'score', label: 'Score', type: 'number' },
          { key: 'state', label: 'State', type: 'status' },
          { key: 'check_date', label: 'Check Date', type: 'date' },
          { key: 'tier', label: 'Tier', type: 'status', options: ['alpha', 'beta', 'ga'] },
        ],
      }),
    });
    assert.equal(tblRes.status, 201);
    const tbl = tblRes.data.table;

    const ac = new AbortController();
    // Undeclared column rejected
    const badCol = await daemon.toolRegistry.executeToolCall({
      agent,
      jobId: 'job-w3-1',
      channelId,
      callId: 'c-bad-col',
      qualifiedName: 'table_upsert_row',
      args: { tableSlug: tbl.slug, data: { item: 'probe', bogus_col: 'nope' } },
      turnTainted: false,
      signal: ac.signal,
    });
    assert.equal(badCol.decision, 'error');
    assert.match(badCol.output, /Unknown column key/i);

    // Non-numeric string in number column rejected
    const badNum = await daemon.toolRegistry.executeToolCall({
      agent,
      jobId: 'job-w3-1',
      channelId,
      callId: 'c-bad-num',
      qualifiedName: 'table_upsert_row',
      args: { tableSlug: tbl.slug, data: { item: 'probe', score: 'not-a-number' } },
      turnTainted: false,
      signal: ac.signal,
    });
    assert.equal(badNum.decision, 'error');
    assert.match(badNum.output, /finite number/i);

    // Invalid calendar date rejected
    const badDate = await daemon.toolRegistry.executeToolCall({
      agent,
      jobId: 'job-w3-1',
      channelId,
      callId: 'c-bad-date',
      qualifiedName: 'table_upsert_row',
      args: { tableSlug: tbl.slug, data: { item: 'probe', check_date: '2026-02-30' } },
      turnTainted: false,
      signal: ac.signal,
    });
    assert.equal(badDate.decision, 'error');
    assert.match(badDate.output, /valid ISO date/i);

    // Invalid status rejected
    const badStatus = await daemon.toolRegistry.executeToolCall({
      agent,
      jobId: 'job-w3-1',
      channelId,
      callId: 'c-bad-status',
      qualifiedName: 'table_upsert_row',
      args: { tableSlug: tbl.slug, data: { item: 'probe', state: 'totally-invalid-status' } },
      turnTainted: false,
      signal: ac.signal,
    });
    assert.equal(badStatus.decision, 'error');
    assert.match(badStatus.output, /invalid status/i);

    // Custom options enum enforced
    const badOpt = await jsonFetch<{ error: string }>(`${daemon.url}/api/tables/${tbl.id}/rows`, {
      method: 'POST',
      body: JSON.stringify({ data: { item: 'probe', tier: 'omega' } }),
    });
    assert.equal(badOpt.status, 400);
    assert.match(badOpt.data.error, /Allowed options: alpha, beta, ga/i);

    // Ensure zero rows were mutated by failed probes
    assert.equal(daemon.store.listSharedRows(tbl.id).length, 0);

    // Valid typed row with null optional cell succeeds
    const okRow = await jsonFetch<{ row: SharedRowRecord }>(`${daemon.url}/api/tables/${tbl.id}/rows`, {
      method: 'POST',
      body: JSON.stringify({
        data: { item: 'valid-probe', score: 98.5, state: 'verified', check_date: '2026-12-27', tier: 'beta' },
      }),
    });
    assert.equal(okRow.status, 201);
    const okNull = await jsonFetch<{ row: SharedRowRecord }>(`${daemon.url}/api/tables/${tbl.id}/rows`, {
      method: 'POST',
      body: JSON.stringify({ data: { item: 'nullable-probe', score: null, check_date: null } }),
    });
    assert.equal(okNull.status, 201);
    assert.equal(daemon.store.listSharedRows(tbl.id).length, 2);
    pass('Check 1 (#41/#43 Strict Shared Table Validation)', 'undeclared keys, bad number/date/status/options rejected; valid & null accepted');

    // ── Check 2: #38 Token Ledger Unclamped Cache, Reasoning & Compaction ──
    const prov = daemon.store.createProvider({
      name: 'ACP Usage Test',
      kind: 'google_acp',
      config: { command: 'agy', args: ['acp'], model: 'gemini-4-neon' },
      maxSlots: 2,
      enabled: true,
    });
    daemon.store.recordTokenUsage({
      agentId: agent.id,
      channelId,
      providerId: prov.id,
      providerKind: prov.kind,
      modelId: 'gemini-4-neon',
      inputTokens: 92_998,
      cachedTokens: 634_772,
      cachedIncludedInInput: false,
      outputTokens: 12_321,
      reasoningTokens: 4_000,
      reasoningIncludedInOutput: false,
      usageSource: 'provider',
    });

    const analytics = await jsonFetch<TelemetryAnalytics>(`${daemon.url}/api/telemetry/analytics?range=30d`);
    const totals = analytics.data.tokenAnalytics!.totals;
    assert.equal(totals.cachedTokens, 634_772, 'Cached tokens must not be clamped to uncached input tokens');
    assert.equal(totals.inputTokens, 92_998 + 634_772);
    assert.equal(totals.outputTokens, 12_321 + 4_000);
    assert.equal(totals.reasoningTokens, 4_000);
    assert.equal(totals.totalTokens, 92_998 + 634_772 + 12_321 + 4_000);
    const expectedCost = computeEstimatedCostUsd({
      modelId: 'gemini-4-neon',
      billingMode: 'subscription',
      uncachedInputTokens: 92_998,
      cachedTokens: 634_772,
      outputTokens: 12_321,
      reasoningTokens: 4_000,
      reasoningIncludedInOutput: false,
      inputTokens: 92_998 + 634_772,
    });
    assert.ok(expectedCost > 0.25, `Expected realistic cost > $0.25, got ${expectedCost}`);

    // Compaction summary must NOT stack "### Prior Compacted Context" or match prose slash pairs
    let summary: string | null = null;
    for (let i = 0; i < 5; i += 1) {
      const msgs: MessageRecord[] = [
        {
          id: `u-${i}`,
          channelId,
          jobId: null,
          senderType: 'user',
          senderAgentId: null,
          providerId: null,
          modelUsed: null,
          contentMd: 'Check 50/50 split, off/on toggle, VNC/noVNC, Cut/Copy/Paste and edit apps/web/src/App.tsx',
          metadata: {},
          createdAt: new Date().toISOString(),
        },
      ];
      summary = buildStructuredCompactionSummary({ priorSummary: summary, messages: msgs });
    }
    const headerCount = (summary!.match(/### Prior Compacted Context/g) ?? []).length;
    assert.equal(headerCount, 1, `Expected 1 Prior Compacted Context header, got ${headerCount}`);
    assert.ok(summary!.includes('apps/web/src/App.tsx'), 'Real file path should be extracted');
    assert.ok(!summary!.includes('`50/50`'), '50/50 prose pair should be excluded');
    assert.ok(!summary!.includes('`off/on`'), 'off/on prose pair should be excluded');
    assert.ok(!summary!.includes('`VNC/noVNC`'), 'VNC/noVNC prose pair should be excluded');
    assert.ok(!summary!.includes('`Cut/Copy/Paste`'), 'Cut/Copy/Paste prose pair should be excluded');
    pass('Check 2 (#38 Token Accounting & Compaction)', '634,772 cached preserved, reasoning billed, flat summary, real paths only');

    // ── Check 3: #42 Multi-Step Tool Loop Spacing, Wrap-Up & limit_reached ──
    const mockProv = daemon.store.createProvider({
      name: 'Mock MultiStep',
      kind: 'openai_compat',
      config: { baseUrl: 'http://127.0.0.1:9999/v1', model: 'mock-multistep' },
      maxSlots: 2,
      enabled: true,
    });
    let callNum = 0;
    const mockAdapter: ModelProviderAdapter = {
      id: mockProv.id,
      kind: 'openai_compat',
      name: 'Mock MultiStep',
      capabilities: {
        streaming: true,
        nativeToolLoop: false,
        supportsVision: false,
        supportsTools: true,
        supportsReasoningEffort: false,
        maxContextTokens: 32_000,
        isLocal: true,
      },
      async checkHealth() {
        return { ok: true, latencyMs: 1, status: 'healthy', models: ['mock-multistep'] };
      },
      getSlotMetrics() {
        return { activeSlots: 0, maxSlots: 2, queuedRequests: 0 };
      },
      async *executeTurn(req: AgentTurnRequest): AsyncGenerator<TurnEvent> {
        callNum += 1;
        if (req.tools.length === 0) {
          yield { type: 'text_delta', text: 'Final wrap-up summary after hitting tool limit.' };
          yield { type: 'usage', inputTokens: 100, outputTokens: 20, cachedIncludedInInput: true, scope: 'step', model: 'mock-multistep' };
          yield { type: 'completed', finishReason: 'stop', model: 'mock-multistep' };
          return;
        }
        yield { type: 'text_delta', text: `Round ${callNum} narration.` };
        yield { type: 'tool_call_requested', callId: `tc-${callNum}`, name: 'workspace_list_files', args: {} };
        yield { type: 'usage', inputTokens: 50, outputTokens: 10, cachedIncludedInInput: true, scope: 'step', model: 'mock-multistep' };
        yield { type: 'completed', finishReason: 'stop', model: 'mock-multistep' };
      },
      async dispose() {},
    };
    const routerAny = daemon.router as unknown as {
      adapters: Map<string, ModelProviderAdapter>;
    };
    routerAny.adapters.set(mockProv.id, mockAdapter);
    daemon.store.updateProviderHealth(mockProv.id, 'healthy', 1, 'mock ok');
    daemon.store.updateAgent(agent.id, { primaryProviderId: mockProv.id });

    await daemon.orchestrator.startUserTurn(channelId, 'Run multi-step tool loop');
    // Wait for turn to finish
    let finalAgentMsg: MessageRecord | undefined;
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 80));
      const msgs = daemon.store.listMessages(channelId, 20);
      finalAgentMsg = [...msgs].reverse().find((m) => m.senderType === 'agent');
      if (finalAgentMsg) break;
    }
    assert.ok(finalAgentMsg, 'Expected completed assistant message');
    assert.ok(
      finalAgentMsg.contentMd.includes('Round 1 narration.\n\nRound 2 narration.'),
      `Expected paragraph break between rounds, got: ${JSON.stringify(finalAgentMsg.contentMd)}`,
    );
    assert.ok(
      finalAgentMsg.contentMd.includes('Final wrap-up summary'),
      'Expected tool-free wrap-up summary after hitting maxToolSteps',
    );
    const actSummary = finalAgentMsg.metadata?.activitySummary as {
      status?: string;
      modelRounds?: number;
      maxToolSteps?: number;
    };
    assert.equal(actSummary?.status, 'limit_reached');
    assert.equal(actSummary?.modelRounds, 2);
    assert.equal(actSummary?.maxToolSteps, 2);
    pass('Check 3 (#42 Multi-Step Tool Loop)', 'paragraph breaks, tool-free wrap-up, status=limit_reached');

    // ── Check 4: #39 Resend User Message (Preserves Text & Attachment) ──────
    const attUpload = await jsonFetch<{ attachment: { id: string } }>(`${daemon.url}/api/attachments`, {
      method: 'POST',
      body: JSON.stringify({
        agentId: agent.id,
        channelId,
        filename: 'resend-test.png',
        mimeType: 'image/png',
        dataBase64: TINY_PNG_B64,
      }),
    });
    assert.equal(attUpload.status, 201);
    const sent = await jsonFetch<{ userMessage: MessageRecord }>(`${daemon.url}/api/channels/${channelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'Analyze attached image', attachmentIds: [attUpload.data.attachment.id] }),
    });
    assert.equal(sent.status, 202);
    const origMsgId = sent.data.userMessage.id;

    // Wait briefly for turn to finish so next resend runs idle
    await new Promise((r) => setTimeout(r, 400));

    const resendIdle = await jsonFetch<{ queued: boolean; dispatched?: { userMessage: MessageRecord } }>(
      `${daemon.url}/api/channels/${channelId}/messages/${origMsgId}/resend`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    assert.equal(resendIdle.status, 202);
    assert.equal(resendIdle.data.queued, false);
    assert.equal(resendIdle.data.dispatched?.userMessage.contentMd, 'Analyze attached image');
    const resentAtts = (resendIdle.data.dispatched?.userMessage.metadata?.attachments ?? []) as Array<{ id: string }>;
    assert.equal(resentAtts[0]?.id, attUpload.data.attachment.id);
    // Original attachment link in SQLite must NOT be stolen from original message
    const origAttRow = daemon.store.listAttachmentsByIds([attUpload.data.attachment.id])[0];
    assert.equal(origAttRow.messageId, origMsgId);
    pass('Check 4 (#39 Resend User Message)', 'text + attachment preserved; original message_id untouched');

    // ── Check 5: #36 Spell Check Settings Persistence ───────────────────────
    const spPatch = await jsonFetch<{ settings: GlobalSettings }>(`${daemon.url}/api/settings/global`, {
      method: 'PATCH',
      body: JSON.stringify({ appearance: { spellCheckEnabled: false, spellCheckLanguages: ['en-US'] } }),
    });
    assert.equal(spPatch.status, 200);
    assert.equal(spPatch.data.settings.appearance.spellCheckEnabled, false);
    assert.deepEqual(spPatch.data.settings.appearance.spellCheckLanguages, ['en-US']);
    pass('Check 5 (#36 Spell Check Settings)', 'persisted spellCheckEnabled & spellCheckLanguages');

    // ── Check 6: #37 & #35 Static Regression Guards ─────────────────────────
    const repoRoot = path.resolve(process.cwd());
    const topBarSrc = fs.readFileSync(path.join(repoRoot, 'apps/web/src/components/chrome/TopStatusBar.tsx'), 'utf8');
    // Walk braces of each useEffect callback to verify zero nested useEffect calls
    let idx = 0;
    while ((idx = topBarSrc.indexOf('useEffect(', idx)) !== -1) {
      const start = topBarSrc.indexOf('{', idx);
      let depth = 0;
      let end = start;
      for (; end < topBarSrc.length; end += 1) {
        if (topBarSrc[end] === '{') depth += 1;
        else if (topBarSrc[end] === '}') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      const body = topBarSrc.slice(start + 1, end);
      assert.equal(body.includes('useEffect('), false, 'TopStatusBar.tsx must not nest useEffect inside useEffect');
      idx = end + 1;
    }
    const desktopSrc = fs.readFileSync(path.join(repoRoot, 'apps/web/src/components/env/LiveDesktopPanel.tsx'), 'utf8');
    assert.equal(desktopSrc.includes('crosshair'), false, 'LiveDesktopPanel.tsx must not use crosshair cursor');
    pass('Check 6 (#37/#35 Static Guards)', 'zero nested useEffect in TopStatusBar; zero crosshair in LiveDesktopPanel');

    console.log('\nWave 3 Verification PASSED (6/6 checks).');
  } finally {
    await daemon.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Wave 3 Verification FAILED:', err);
  process.exit(1);
});
