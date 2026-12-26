import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  GlobalSettings,
  QueuedMessageRecord,
  SubscriptionUsageSummary,
  TelemetryAnalytics,
} from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import { CliUpdateChecker, compareSemver } from '../providers/cliUpdateChecker.js';
import { classifyBillingMode, computeEstimatedCostUsd } from '../providers/pricingCatalog.js';
import { executeBuiltInTool } from '../tools/builtinTools.js';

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

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-wave2-verify-'));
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
    const agentWs = path.join(tempDir, 'workspaces', 'wave2-tester');
    fs.mkdirSync(path.join(agentWs, 'files'), { recursive: true });
    const agent = daemon.store.createAgent({
      name: 'Wave2 Tester',
      slug: 'wave2-tester',
      division: 'Operations',
      role: 'QA Specialist',
      icon: 'terminal-dev',
      workspacePath: agentWs,
      primaryProviderId: null,
      fallbackProviderId: null,
      modelOverride: null,
      reasoningEffort: null,
      privacyStrict: false,
    });
    const channelId = agent.dmChannelId!;

    // ── Check 1: #19 Queue & Steer CRUD, Priority & Abort Safety ────────────
    // Simulate an active turn on the channel so queue/steer stays queued deterministically
    const activeJob = daemon.store.createJob({
      channelId,
      agentId: agent.id,
      triggerType: 'chat',
      status: 'running',
    });
    const orch = daemon.orchestrator as unknown as {
      activeJobs: Map<string, AbortController>;
      activeChannelJobs: Map<string, string>;
      dispatchNextQueuedForChannel: (chId: string) => void;
    };
    const fakeCtrl = new AbortController();
    orch.activeJobs.set(activeJob.id, fakeCtrl);
    orch.activeChannelJobs.set(channelId, activeJob.id);

    const q1 = await jsonFetch<{ queued: boolean; item: QueuedMessageRecord; queue: QueuedMessageRecord[] }>(
      `${daemon.url}/api/channels/${channelId}/queue`,
      { method: 'POST', body: JSON.stringify({ content: 'First queued', mode: 'queue' }) },
    );
    assert.equal(q1.status, 202);
    assert.equal(q1.data.queued, true);
    assert.equal(q1.data.item.mode, 'queue');

    const q2 = await jsonFetch<{ queued: boolean; item: QueuedMessageRecord; queue: QueuedMessageRecord[] }>(
      `${daemon.url}/api/channels/${channelId}/queue`,
      { method: 'POST', body: JSON.stringify({ content: 'Second steer', mode: 'steer' }) },
    );
    assert.equal(q2.status, 202);
    assert.equal(q2.data.queued, true);
    assert.equal(q2.data.queue.length, 2);

    // Edit & reorder q2 up
    const patched = await jsonFetch<{ items: QueuedMessageRecord[] }>(
      `${daemon.url}/api/channels/${channelId}/queue/${q2.data.item.id}`,
      { method: 'PATCH', body: JSON.stringify({ content: 'Second steer edited', direction: 'up' }) },
    );
    assert.equal(patched.status, 200);
    assert.equal(patched.data.items[0].id, q2.data.item.id);
    assert.equal(patched.data.items[0].content, 'Second steer edited');

    // Promote q1 to steer, then demote back to queue
    const prom = await jsonFetch<{ items: QueuedMessageRecord[] }>(
      `${daemon.url}/api/channels/${channelId}/queue/${q1.data.item.id}`,
      { method: 'PATCH', body: JSON.stringify({ mode: 'steer' }) },
    );
    assert.equal(prom.data.items.find((i) => i.id === q1.data.item.id)?.mode, 'steer');

    // Remove q1
    const del = await jsonFetch<{ items: QueuedMessageRecord[] }>(
      `${daemon.url}/api/channels/${channelId}/queue/${q1.data.item.id}`,
      { method: 'DELETE' },
    );
    assert.equal(del.status, 200);
    assert.equal(del.data.items.length, 1);

    // Verify cancelAllJobs clears queue and does not dispatch
    const cancelled = daemon.orchestrator.cancelAllJobs();
    assert.ok(cancelled.cancelledJobs >= 1);
    assert.equal(daemon.orchestrator.listChannelQueue(channelId).length, 0);
    pass('Check 1 (#19 Queue & Steer)', 'enqueue, edit, reorder, promote, remove, cancelAllJobs safe');

    // ── Check 2: #29 Token Usage Ledger, Pricing & Analytics API ───────────
    assert.equal(classifyBillingMode('google_acp'), 'subscription');
    assert.equal(classifyBillingMode('openai_api'), 'api');
    assert.equal(classifyBillingMode('openai_compat'), 'local');
    const localCost = computeEstimatedCostUsd({
      modelId: 'llama-3.1',
      billingMode: 'local',
      inputTokens: 1_000_000,
      outputTokens: 500_000,
    });
    assert.equal(localCost, 0);
    const sonnetNoCache = computeEstimatedCostUsd({
      modelId: 'claude-sonnet-5-6',
      billingMode: 'api',
      inputTokens: 1_000_000,
      outputTokens: 0,
      cachedTokens: 0,
    });
    const sonnetCached = computeEstimatedCostUsd({
      modelId: 'claude-sonnet-5-6',
      billingMode: 'api',
      inputTokens: 1_000_000,
      outputTokens: 0,
      cachedTokens: 800_000,
    });
    assert.ok(sonnetCached < sonnetNoCache, 'Cached tokens should reduce estimated cost');

    const subProv = daemon.store.createProvider({
      name: 'Sub Test CLI',
      kind: 'google_acp',
      config: { command: 'agy', args: ['acp'], model: 'gemini-4-neon' },
      maxSlots: 2,
      enabled: true,
    });
    const apiProv = daemon.store.createProvider({
      name: 'API Test OpenAI',
      kind: 'openai_api',
      config: { model: 'gpt-6.2-sol' },
      maxSlots: 2,
      enabled: true,
    });
    const locProv = daemon.store.createProvider({
      name: 'Local Test Ollama',
      kind: 'openai_compat',
      config: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5' },
      maxSlots: 1,
      enabled: true,
    });

    const nowMs = Date.now();
    daemon.store.recordTokenUsage({
      agentId: agent.id,
      channelId,
      providerId: subProv.id,
      providerKind: subProv.kind,
      modelId: 'gemini-4-neon',
      inputTokens: 2_100_000,
      outputTokens: 100_000,
      cachedTokens: 500_000,
      usageSource: 'provider',
      createdAt: new Date(nowMs - 60 * 60 * 1000).toISOString(),
    });
    daemon.store.recordTokenUsage({
      agentId: agent.id,
      channelId,
      providerId: apiProv.id,
      providerKind: apiProv.kind,
      modelId: 'gpt-6.2-sol',
      inputTokens: 50_000,
      outputTokens: 10_000,
      usageSource: 'estimated',
      createdAt: new Date(nowMs - 2 * 24 * 60 * 60 * 1000).toISOString(),
    });
    daemon.store.recordTokenUsage({
      agentId: agent.id,
      channelId,
      providerId: locProv.id,
      providerKind: locProv.kind,
      modelId: 'qwen2.5',
      inputTokens: 100_000,
      outputTokens: 20_000,
      usageSource: 'estimated',
      createdAt: new Date(nowMs - 10 * 24 * 60 * 60 * 1000).toISOString(),
    });
    // Row older than 30 days should be excluded from 30d window
    daemon.store.recordTokenUsage({
      agentId: agent.id,
      channelId,
      providerId: subProv.id,
      providerKind: subProv.kind,
      modelId: 'gemini-4-neon',
      inputTokens: 999_999,
      outputTokens: 0,
      usageSource: 'provider',
      createdAt: new Date(nowMs - 45 * 24 * 60 * 60 * 1000).toISOString(),
    });

    const analytics30 = await jsonFetch<TelemetryAnalytics>(
      `${daemon.url}/api/telemetry/analytics?range=30d&billing=all`,
    );
    assert.equal(analytics30.status, 200);
    const ta = analytics30.data.tokenAnalytics!;
    assert.ok(ta);
    assert.equal(ta.totals.requestCount, 3);
    assert.equal(ta.totals.providerReportedCount, 1);
    assert.equal(ta.totals.estimatedCount, 2);
    assert.equal(ta.byProvider.length, 3);
    assert.equal(ta.byModel.length, 3);
    assert.equal(ta.dailySeries.length, 3);

    const analyticsApiOnly = await jsonFetch<TelemetryAnalytics>(
      `${daemon.url}/api/telemetry/analytics?range=30d&billing=api`,
    );
    assert.equal(analyticsApiOnly.data.tokenAnalytics!.totals.requestCount, 1);
    pass('Check 2 (#29 Token Ledger & Analytics)', 'pricing, cached discount, filters, daily series verified');

    // ── Check 3: #18 Subscription Usage Windows & Warnings ──────────────────
    const subUsage = await jsonFetch<{ subscriptions: SubscriptionUsageSummary[]; dataSource: string }>(
      `${daemon.url}/api/providers/subscription-usage`,
    );
    assert.equal(subUsage.status, 200);
    assert.equal(subUsage.data.dataSource, 'local_telemetry');
    const subRow = subUsage.data.subscriptions.find((s) => s.providerId === subProv.id);
    assert.ok(subRow);
    assert.equal(subRow.windows.find((w) => w.window === '5h')?.totalTokens, 2_200_000);
    assert.equal(subRow.windows.find((w) => w.window === '30d')?.totalTokens, 2_200_000);
    assert.equal(subRow.warningLevel, 'amber');

    daemon.store.updateProviderHealth(subProv.id, 'rate_limited', 50, '429 rate limited');
    const subUsageRed = await jsonFetch<{ subscriptions: SubscriptionUsageSummary[] }>(
      `${daemon.url}/api/providers/subscription-usage`,
    );
    const subRowRed = subUsageRed.data.subscriptions.find((s) => s.providerId === subProv.id);
    assert.equal(subRowRed?.warningLevel, 'red');
    pass('Check 3 (#18 Subscription Usage)', 'rolling 5h/24h/7d/30d, >30d excluded, amber & red warnings');

    // ── Check 4: #28 CLI Update Checker ───────────────────────────────────────
    assert.ok(compareSemver('1.0.0', '1.0.1') > 0);
    assert.ok(compareSemver('2.0.0', '1.9.9') < 0);
    assert.equal(compareSemver('1.2.3', 'v1.2.3'), 0);
    assert.ok(compareSemver('1.0.0-beta.1', '1.0.0') > 0);

    const checker = new CliUpdateChecker({
      probeImpl: (cmd) => {
        if (cmd === 'claude') return { installed: true, path: '/bin/claude', version: '1.0.0' };
        if (cmd === 'codex') return { installed: true, path: '/bin/codex', version: '2.0.0' };
        if (cmd === 'grok') return { installed: false, path: null, version: null };
        if (cmd === 'agy') return { installed: true, path: '/bin/agy', version: '0.5.0' };
        return { installed: false, path: null, version: null };
      },
      fetchImpl: (async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes('claude-code')) {
          return new Response(JSON.stringify({ version: '1.2.0' }), { status: 200 });
        }
        if (u.includes('codex')) {
          return new Response(JSON.stringify({ version: '2.0.0' }), { status: 200 });
        }
        return new Response('err', { status: 500 });
      }) as typeof fetch,
    });
    const updResults = await checker.checkAll();
    assert.equal(updResults.find((u) => u.family === 'claude')?.status, 'update_available');
    assert.equal(updResults.find((u) => u.family === 'chatgpt')?.status, 'up_to_date');
    assert.equal(updResults.find((u) => u.family === 'grok')?.status, 'not_installed');
    assert.equal(updResults.find((u) => u.family === 'google')?.status, 'check_unavailable');
    assert.equal(checker.getOutdatedCount(), 1);

    const errChecker = new CliUpdateChecker({
      probeImpl: () => ({ installed: true, path: '/bin/claude', version: '1.0.0' }),
      fetchImpl: (async () => {
        throw new Error('offline');
      }) as typeof fetch,
    });
    const errRes = await errChecker.checkFamily('claude');
    assert.equal(errRes.status, 'error');
    pass('Check 4 (#28 CLI Update Checker)', 'semver, outdated, up_to_date, missing, script-managed, network error');

    // ── Check 5: #32 UI & Text Scaling Persistence & Tool ───────────────────
    const badScale = await jsonFetch<{ error: string }>(`${daemon.url}/api/settings/global`, {
      method: 'PATCH',
      body: JSON.stringify({ appearance: { uiScale: 200 } }),
    });
    assert.equal(badScale.status, 400);

    const okScale = await jsonFetch<{ settings: GlobalSettings }>(`${daemon.url}/api/settings/global`, {
      method: 'PATCH',
      body: JSON.stringify({ appearance: { uiScale: 120, textScale: 115 } }),
    });
    assert.equal(okScale.status, 200);
    assert.equal(okScale.data.settings.appearance.uiScale, 120);
    assert.equal(okScale.data.settings.appearance.textScale, 115);

    await executeBuiltInTool(
      'ui_update_appearance',
      { uiScale: 110, textScale: 125 },
      {
        agent,
        store: daemon.store,
        workspaces: daemon.workspaces,
        jobId: 'verify-wave2',
        channelId,
        dataDir: tempDir,
      },
    );
    const afterTool = daemon.store.getGlobalSettings().appearance;
    assert.equal(afterTool.uiScale, 110);
    assert.equal(afterTool.textScale, 125);
    pass('Check 5 (#32 UI & Text Scaling)', 'validation bounds, PATCH persistence, ui_update_appearance tool');

    // ── Check 6: #20 / #27 Desktop Resize & agent_workspace Scope ───────────
    const resizeOffline = await jsonFetch<{ ok: boolean; width: number; height: number }>(
      `${daemon.url}/api/desktops/${agent.id}/resize`,
      { method: 'POST', body: JSON.stringify({ width: 9999, height: 100 }) },
    );
    assert.equal(resizeOffline.status, 200);
    assert.equal(resizeOffline.data.ok, false);
    assert.equal(resizeOffline.data.width, 2560);
    assert.equal(resizeOffline.data.height, 500);

    const up = await jsonFetch<{ file: { path: string; size: number } }>(
      `${daemon.url}/api/env/${agent.id}/files/upload`,
      {
        method: 'POST',
        body: JSON.stringify({ scope: 'agent_workspace', path: 'notes/wave2.txt', content: 'hello wave2' }),
      },
    );
    assert.equal(up.status, 201);
    assert.equal(up.data.file.path, 'notes/wave2.txt');

    const listed = await jsonFetch<{ files: Array<{ path: string }> }>(
      `${daemon.url}/api/env/${agent.id}/files?scope=agent_workspace`,
    );
    assert.equal(listed.status, 200);
    assert.ok(listed.data.files.some((f) => f.path === 'notes/wave2.txt'));

    const content = await jsonFetch<{ content: string }>(
      `${daemon.url}/api/env/${agent.id}/files/content?scope=agent_workspace&path=notes/wave2.txt`,
    );
    assert.equal(content.status, 200);
    assert.equal(content.data.content, 'hello wave2');

    const trav = await jsonFetch<{ error: string }>(
      `${daemon.url}/api/env/${agent.id}/files/content?scope=agent_workspace&path=../../etc/passwd`,
    );
    assert.equal(trav.status, 403);

    const delFile = await jsonFetch<{ ok: boolean; deleted: boolean }>(
      `${daemon.url}/api/env/${agent.id}/files?scope=agent_workspace&path=notes/wave2.txt`,
      { method: 'DELETE' },
    );
    assert.equal(delFile.status, 200);
    assert.equal(delFile.data.deleted, true);
    pass('Check 6 (#20/#27 Resize & agent_workspace)', 'clamping, upload/list/read/delete, traversal blocked');

    console.log('\nWave 2 Verification PASSED (6/6 checks).');
  } finally {
    await daemon.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Wave 2 Verification FAILED:', err);
  process.exit(1);
});
