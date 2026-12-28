import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  GlobalSettingsPatchSchema,
  GlobalSettingsSchema,
  SandboxPolicySettingsPatchSchema,
  UpdateAgentInputSchema,
  type AgentCompactionStatus,
  type AgentRecord,
  type BackgroundAssetRecord,
  type DiskUsageBreakdown,
  type GlobalSettings,
  type MemoryItem,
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

function pass(name: string, detail?: string): void {
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
}

function openWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.addEventListener('open', () => resolve(ws), { once: true });
    ws.addEventListener('error', (err) => reject(err), { once: true });
  });
}

// 1x1 PNG pixel
const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc settings verify '));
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
    // ── Check 1: SQLite global_settings persistence across restart & reset ───
    const initial = await jsonFetch<{ settings: GlobalSettings; compactionStatus: AgentCompactionStatus[] }>(
      `${daemon.url}/api/settings/global`,
    );
    assert.equal(initial.status, 200);
    assert.equal(initial.data.settings.appearance.accentPreset, 'slate-blue');
    assert.equal(initial.data.settings.contextMemory.maxMemoriesPerAgent, 256);

    const patched = await jsonFetch<{ settings: GlobalSettings }>(`${daemon.url}/api/settings/global`, {
      method: 'PATCH',
      body: JSON.stringify({
        appearance: { accentPreset: 'emerald', accentColor: '#22c55e', dimOpacity: 62, blurPx: 8, chatDensity: 'compact' },
        contextMemory: { compactThresholdPercent: 35, keepRecentTurns: 4 },
      }),
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.data.settings.appearance.accentColor, '#22c55e');
    assert.equal(patched.data.settings.contextMemory.compactThresholdPercent, 35);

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
    const afterRestart = await jsonFetch<{ settings: GlobalSettings }>(`${daemon.url}/api/settings/global`);
    assert.equal(afterRestart.data.settings.appearance.accentColor, '#22c55e');
    assert.equal(afterRestart.data.settings.appearance.dimOpacity, 62);
    assert.equal(afterRestart.data.settings.appearance.chatDensity, 'compact');
    assert.equal(afterRestart.data.settings.contextMemory.compactThresholdPercent, 35);

    const resetRes = await jsonFetch<{ settings: GlobalSettings }>(`${daemon.url}/api/settings/global/reset`, {
      method: 'POST',
      body: JSON.stringify({ section: 'appearance' }),
    });
    assert.equal(resetRes.data.settings.appearance.accentPreset, 'slate-blue');
    assert.equal(resetRes.data.settings.contextMemory.compactThresholdPercent, 35, 'Resetting appearance must not reset contextMemory');
    pass('1. SQLite global_settings persistence & section reset', 'survived restart; section reset isolated');

    // ── Check 2: Live settings:updated broadcast over /ws/events ────────────
    const wsUrl = `${daemon.url.replace(/^http/, 'ws')}/ws/events`;
    const ws = await openWs(wsUrl);
    const received: Array<{ type: string; data?: GlobalSettings }> = [];
    ws.addEventListener('message', (ev) => {
      try {
        received.push(JSON.parse(String(ev.data)) as { type: string; data?: GlobalSettings });
      } catch {}
    });
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(received.some((m) => m.type === 'settings:init'), 'Expected settings:init on connect');

    await jsonFetch(`${daemon.url}/api/settings/global`, {
      method: 'PATCH',
      body: JSON.stringify({ appearance: { accentColor: '#a78bfa', accentPreset: 'violet' } }),
    });
    const deadline = Date.now() + 4000;
    while (!received.some((m) => m.type === 'settings:updated' && m.data?.appearance.accentColor === '#a78bfa') && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(received.some((m) => m.type === 'settings:updated' && m.data?.appearance.accentColor === '#a78bfa'));
    ws.close();
    pass('2. Live settings:updated WebSocket broadcast', 'received settings:init & settings:updated on /ws/events');

    // ── Check 3: Custom background upload, nosniff serve & delete ───────────
    const upBg = await jsonFetch<{ asset: BackgroundAssetRecord }>(`${daemon.url}/api/settings/backgrounds`, {
      method: 'POST',
      body: JSON.stringify({ filename: 'night-sky.png', mimeType: 'image/png', dataBase64: TINY_PNG_B64 }),
    });
    assert.equal(upBg.status, 201);
    assert.ok(fs.existsSync(path.join(tempDir, 'backgrounds', upBg.data.asset.storedName)));
    const serveBg = await fetch(`${daemon.url}/api/settings/backgrounds/${upBg.data.asset.id}/content`);
    assert.equal(serveBg.status, 200);
    assert.equal(serveBg.headers.get('x-content-type-options'), 'nosniff');

    await jsonFetch(`${daemon.url}/api/settings/global`, {
      method: 'PATCH',
      body: JSON.stringify({ appearance: { backgroundSource: 'image', backgroundImageId: upBg.data.asset.id } }),
    });
    const delBg = await jsonFetch(`${daemon.url}/api/settings/backgrounds/${upBg.data.asset.id}`, { method: 'DELETE' });
    assert.equal(delBg.status, 200);
    const afterDelBg = await jsonFetch<{ settings: GlobalSettings }>(`${daemon.url}/api/settings/global`);
    assert.equal(afterDelBg.data.settings.appearance.backgroundImageId, null);
    assert.equal(afterDelBg.data.settings.appearance.backgroundSource, 'none');
    pass('3. Background image upload, serve & delete', 'stored under data/backgrounds/, nosniff, auto-cleared on delete');

    // ── Check 4: Global Auto-Compact Inheritance vs Custom Override ─────────
    const agents = (await jsonFetch<{ agents: AgentRecord[] }>(`${daemon.url}/api/agents`)).data.agents;
    const eng = agents.find((a) => a.slug === 'engineer')!;
    const coord = agents.find((a) => a.slug === 'coordinator')!;

    await jsonFetch(`${daemon.url}/api/agents/${coord.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        toolPolicy: {
          ...coord.toolPolicy,
          contextCompaction: { mode: 'custom', autoCompactEnabled: true, compactThresholdPercent: 78, keepRecentTurns: 12 },
        },
      }),
    });
    const globalPatch = await jsonFetch<{ compactionStatus: AgentCompactionStatus[] }>(`${daemon.url}/api/settings/global`, {
      method: 'PATCH',
      body: JSON.stringify({
        contextMemory: {
          autoCompactEnabled: true,
          compactThresholdPercent: 42,
          keepRecentTurns: 5,
          providerDefaults: { local: { enabled: false }, cloud: { enabled: false } },
        },
      }),
    });
    const engStatus = globalPatch.data.compactionStatus.find((s) => s.agentId === eng.id)!;
    const coordStatus = globalPatch.data.compactionStatus.find((s) => s.agentId === coord.id)!;
    assert.equal(engStatus.mode, 'inherit');
    assert.equal(engStatus.effective.compactThresholdPercent, 42);
    assert.equal(engStatus.effective.keepRecentTurns, 5);
    assert.equal(coordStatus.mode, 'custom');
    assert.equal(coordStatus.effective.compactThresholdPercent, 78, 'Custom override must NOT be overwritten by global change');
    assert.equal(coordStatus.effective.keepRecentTurns, 12);
    pass('4. Global Auto-Compact inheritance vs Custom Override', 'inherit=42%/5 kept; custom=78%/12 untouched');

    // ── Check 5: Memory cap enforcement (prune_oldest vs notify_stop) & budget
    // Seed 24 memories for engineer (1 pinned + 23 unpinned)
    const pinnedRes = await jsonFetch<{ item: MemoryItem }>(`${daemon.url}/api/agents/${eng.id}/memory/items`, {
      method: 'POST',
      body: JSON.stringify({ tier: 'core', category: 'rule', content: 'CRITICAL_PINNED_FACT', pinned: true }),
    });
    assert.equal(pinnedRes.status, 201);
    for (let i = 0; i < 23; i += 1) {
      const r = await jsonFetch(`${daemon.url}/api/agents/${eng.id}/memory/items`, {
        method: 'POST',
        body: JSON.stringify({ tier: 'archive', category: 'note', content: `Archive item #${i} padding ${'x'.repeat(80)}`, pinned: false }),
      });
      assert.equal(r.status, 201);
    }

    // Lower cap to 20 with prune_oldest -> prunes oldest unpinned while preserving pinned!
    await jsonFetch(`${daemon.url}/api/settings/global`, {
      method: 'PATCH',
      body: JSON.stringify({
        contextMemory: { maxMemoriesPerAgent: 20, memoryCapBehavior: 'prune_oldest', essentialMemoryBudgetBytes: 512 },
      }),
    });
    const afterPrune = daemon.store.listMemoryItems(eng.id);
    assert.equal(afterPrune.length, 20, `Expected prune_oldest to enforce cap=20, got ${afterPrune.length}`);
    assert.ok(afterPrune.some((m) => m.content === 'CRITICAL_PINNED_FACT'), 'Pinned memory must NEVER be pruned');

    // Switch to notify_stop -> adding 21st memory fails with 409 and deletes NOTHING!
    await jsonFetch(`${daemon.url}/api/settings/global`, {
      method: 'PATCH',
      body: JSON.stringify({ contextMemory: { maxMemoriesPerAgent: 20, memoryCapBehavior: 'notify_stop' } }),
    });
    const blockedMem = await jsonFetch<{ capReached: boolean }>(`${daemon.url}/api/agents/${eng.id}/memory/items`, {
      method: 'POST',
      body: JSON.stringify({ tier: 'archive', category: 'note', content: 'Should be blocked by cap', pinned: false }),
    });
    assert.equal(blockedMem.status, 409);
    assert.equal(blockedMem.data.capReached, true);
    assert.equal(daemon.store.listMemoryItems(eng.id).length, 20);

    // Essential memory budget bytes enforced inside ContextBuilder
    for (let i = 0; i < 6; i += 1) {
      daemon.store.createMemoryItem({
        agentId: coord.id,
        tier: 'core',
        category: 'fact',
        content: `LONG_CORE_FACT_${i}_` + 'A'.repeat(240),
        pinned: false,
      });
    }
    const prompt = daemon.orchestrator['contextBuilder'].buildSystemPrompt(coord);
    const memMatch = prompt.match(/<memory>\n([\s\S]*?)\n<\/memory>/);
    assert.ok(memMatch, 'Expected <memory> section in prompt');
    assert.ok(
      Buffer.byteLength(memMatch[1], 'utf-8') <= 580,
      `Expected <memory> bytes constrained near 512, got ${Buffer.byteLength(memMatch[1], 'utf-8')}`,
    );
    pass('5. Memory cap & prompt byte budget enforcement', 'prune_oldest preserved pinned; notify_stop returned 409; budget capped');

    // ── Check 6: Gaming Mode, Online Backup (spaces in path), Disk Usage & Export/Import
    await jsonFetch(`${daemon.url}/api/providers/local-openai-default`, {
      method: 'PATCH',
      body: JSON.stringify({ config: { baseUrl: mockLlm.baseUrl, model: 'mock-local', contextWindow: 32768 }, enabled: true }),
    });
    await jsonFetch(`${daemon.url}/api/settings/global`, {
      method: 'PATCH',
      body: JSON.stringify({ providers: { localModelsPaused: true } }),
    });
    await jsonFetch(`${daemon.url}/api/agents/${eng.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ fallbackProviderId: null, privacyStrict: true }),
    });
    await assert.rejects(
      () => daemon.router.selectProvider(daemon.store.getAgent(eng.id)!),
      /LOCAL_MODELS_PAUSED/i,
    );

    const backupRes = await jsonFetch<{ ok: boolean; backupPath: string; sizeBytes: number }>(
      `${daemon.url}/api/settings/backup-now`,
      { method: 'POST' },
    );
    assert.equal(backupRes.status, 200);
    assert.ok(backupRes.data.ok && fs.existsSync(backupRes.data.backupPath) && backupRes.data.sizeBytes > 1024);

    const diskRes = await jsonFetch<DiskUsageBreakdown>(`${daemon.url}/api/settings/disk-usage`);
    assert.equal(diskRes.status, 200);
    assert.ok(diskRes.data.sqliteBytes > 0 && diskRes.data.backupsBytes > 0 && diskRes.data.totalBytes > 0);

    const expRes = await jsonFetch<{ settings: GlobalSettings }>(`${daemon.url}/api/settings/global/export`);
    assert.equal(expRes.status, 200);
    expRes.data.settings.skills.learningMode = 'draft';
    const impRes = await jsonFetch<{ settings: GlobalSettings }>(`${daemon.url}/api/settings/global/import`, {
      method: 'POST',
      body: JSON.stringify({ settings: expRes.data.settings }),
    });
    assert.equal(impRes.data.settings.skills.learningMode, 'draft');
    pass('6. Gaming Mode, online VACUUM backup, disk usage & export/import', `backup=${backupRes.data.sizeBytes}B`);

    // ── Check 7: Agent UI appearance tools (clean allowed, WS broadcast, workspace image, tainted gated)
    const ws7 = await openWs(`${daemon.url.replace(/^http/, 'ws')}/ws/events`);
    const wsEvents7: Array<{ type: string; data?: GlobalSettings }> = [];
    ws7.addEventListener('message', (ev) => {
      try {
        wsEvents7.push(JSON.parse(String(ev.data)) as { type: string; data?: GlobalSettings });
      } catch {}
    });
    await new Promise((r) => setTimeout(r, 60));

    const toolReg = daemon.orchestrator['toolRegistry'];
    const engFresh = daemon.store.getAgent(eng.id)!;
    const allowedBuiltIns = Array.isArray(engFresh.toolPolicy.allowedBuiltInTools)
      ? (engFresh.toolPolicy.allowedBuiltInTools as string[])
      : [];
    assert.ok(allowedBuiltIns.includes('ui_get_appearance'), 'ui_get_appearance missing from policy');
    assert.ok(allowedBuiltIns.includes('ui_update_appearance'), 'ui_update_appearance missing from policy');

    const ac = new AbortController();
    const getRes = await toolReg.executeToolCall({
      agent: engFresh,
      jobId: 'verify-ui-get',
      channelId: engFresh.dmChannelId ?? 'verify-ch',
      callId: 'call-ui-get',
      qualifiedName: 'ui_get_appearance',
      args: {},
      turnTainted: false,
      signal: ac.signal,
    });
    assert.equal(getRes.decision, 'allowed');
    const getParsed = JSON.parse(getRes.output) as {
      appearance: GlobalSettings['appearance'];
      accentPresets: Array<{ id: string }>;
      backgroundPresets: Array<{ id: string }>;
      uploadedBackgrounds: BackgroundAssetRecord[];
    };
    assert.ok(getParsed.accentPresets.some((p) => p.id === 'violet'));
    assert.ok(getParsed.backgroundPresets.length >= 5);

    const htmlRes = await toolReg.executeToolCall({
      agent: engFresh,
      jobId: 'verify-ui-html',
      channelId: engFresh.dmChannelId ?? 'verify-ch',
      callId: 'call-ui-html',
      qualifiedName: 'ui_update_appearance',
      args: {
        accentPreset: 'violet',
        backgroundHtml: '<div style="background:#101">ok</div><script>alert(1)</script><script src="x.js" />',
        chatDensity: 'compact',
      },
      turnTainted: false,
      signal: ac.signal,
    });
    assert.equal(htmlRes.decision, 'allowed');
    const htmlParsed = JSON.parse(htmlRes.output) as { ok: boolean; appearance: GlobalSettings['appearance'] };
    assert.equal(htmlParsed.ok, true);
    assert.equal(htmlParsed.appearance.accentPreset, 'violet');
    assert.equal(htmlParsed.appearance.accentColor, '#a78bfa');
    assert.equal(htmlParsed.appearance.backgroundSource, 'html');
    assert.ok(!htmlParsed.appearance.backgroundHtml.toLowerCase().includes('<script'), 'Script tags must be stripped');
    assert.equal(htmlParsed.appearance.chatDensity, 'compact');

    const deadline7 = Date.now() + 4000;
    while (!wsEvents7.some((m) => m.type === 'settings:updated' && m.data?.appearance.backgroundSource === 'html') && Date.now() < deadline7) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(wsEvents7.some((m) => m.type === 'settings:updated' && m.data?.appearance.backgroundSource === 'html'));
    ws7.close();

    // Workspace image copy -> data/backgrounds/ -> nosniff HTTP 200
    const filesDir = path.join(engFresh.workspacePath, 'files');
    fs.mkdirSync(filesDir, { recursive: true });
    fs.writeFileSync(path.join(filesDir, 'agent-wall.png'), Buffer.from(TINY_PNG_B64, 'base64'));
    const imgRes = await toolReg.executeToolCall({
      agent: engFresh,
      jobId: 'verify-ui-img',
      channelId: engFresh.dmChannelId ?? 'verify-ch',
      callId: 'call-ui-img',
      qualifiedName: 'ui_update_appearance',
      args: { workspaceImagePath: 'agent-wall.png' },
      turnTainted: false,
      signal: ac.signal,
    });
    assert.equal(imgRes.decision, 'allowed');
    const imgParsed = JSON.parse(imgRes.output) as {
      ok: boolean;
      appearance: GlobalSettings['appearance'];
      uploadedAsset?: BackgroundAssetRecord;
    };
    assert.equal(imgParsed.ok, true);
    assert.equal(imgParsed.appearance.backgroundSource, 'image');
    assert.ok(imgParsed.uploadedAsset, 'Expected uploadedAsset receipt');
    assert.ok(fs.existsSync(path.join(tempDir, 'backgrounds', imgParsed.uploadedAsset.storedName)));
    const imgServe = await fetch(`${daemon.url}/api/settings/backgrounds/${imgParsed.uploadedAsset.id}/content`);
    assert.equal(imgServe.status, 200);
    assert.equal(imgServe.headers.get('x-content-type-options'), 'nosniff');

    // Tainted turn MUST pause for operator approval!
    const taintedJob = daemon.store.createJob({
      channelId: engFresh.dmChannelId ?? 'verify-ch',
      agentId: engFresh.id,
      triggerType: 'chat',
    });
    const taintedPromise = toolReg.executeToolCall({
      agent: engFresh,
      jobId: taintedJob.id,
      channelId: engFresh.dmChannelId ?? 'verify-ch',
      callId: 'call-ui-tainted',
      qualifiedName: 'ui_update_appearance',
      args: { accentPreset: 'crimson' },
      turnTainted: true,
      signal: ac.signal,
    });
    const waitApprovalDeadline = Date.now() + 3000;
    let pendingAppr = daemon.store.listApprovals({ status: 'pending' }).find((a) => a.jobId === taintedJob.id);
    while (!pendingAppr && Date.now() < waitApprovalDeadline) {
      await new Promise((r) => setTimeout(r, 30));
      pendingAppr = daemon.store.listApprovals({ status: 'pending' }).find((a) => a.jobId === taintedJob.id);
    }
    assert.ok(pendingAppr, 'Tainted ui_update_appearance must create a pending approval');
    const denyRes = await jsonFetch(`${daemon.url}/api/approvals/${pendingAppr.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'deny', note: 'Verify tainted gate' }),
    });
    assert.equal(denyRes.status, 200);
    const taintedOutcome = await taintedPromise;
    assert.equal(taintedOutcome.decision, 'denied');
    assert.equal(daemon.store.getGlobalSettings().appearance.accentPreset, 'violet', 'Denied tainted call must not change settings');

    const uiPrompt = daemon.orchestrator['contextBuilder'].buildSystemPrompt(engFresh);
    assert.ok(uiPrompt.includes('<ui_appearance>'), 'Expected <ui_appearance> section in system prompt');
    assert.ok(uiPrompt.includes('<agent_creation>'), 'Expected <agent_creation> section in system prompt');
    pass('7. Agent UI appearance tools & tainted-turn gate', 'clean allowed + WS broadcast + <script> stripped + image copied + tainted paused/denied');

    // 8. Agent creation & customization tools (always require SETTINGS_CHANGE approval)
    const allowedWithCreate = (engFresh.toolPolicy?.allowedBuiltInTools as string[]) ?? [];
    assert.ok(allowedWithCreate.includes('agent_list_creation_options'), 'agent_list_creation_options missing');
    assert.ok(allowedWithCreate.includes('agent_create'), 'agent_create missing');

    const optsRes = await toolReg.executeToolCall({
      agent: engFresh,
      jobId: 'verify-agent-opts',
      channelId: engFresh.dmChannelId ?? 'verify-ch',
      callId: 'call-agent-opts',
      qualifiedName: 'agent_list_creation_options',
      args: {},
      turnTainted: false,
      signal: ac.signal,
    });
    assert.equal(optsRes.decision, 'allowed');
    const optsParsed = JSON.parse(optsRes.output) as {
      providers: Array<{ id: string; kind: string; models: Array<{ id: string }> }>;
      icons: string[];
      effortLevels: string[];
      environmentModes: string[];
    };
    assert.equal(optsParsed.icons.length, 20, 'Expected 20 animated icons');
    assert.deepEqual(optsParsed.effortLevels, ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
    assert.deepEqual(optsParsed.environmentModes, ['native', 'isolated_desktop']);
    const googleAcpProv = optsParsed.providers.find((p) => p.kind === 'google_acp');
    assert.ok(googleAcpProv, 'Expected google_acp provider in creation options');
    const googleModelIds = googleAcpProv.models.map((m) => m.id);
    assert.ok(googleModelIds.includes('gemini-helium'), 'Expected gemini-helium in Google creation options');
    assert.ok(googleModelIds.includes('claude-opus-5-5'), 'Expected claude-opus-5-5 in Google creation options');
    assert.ok(googleModelIds.includes('claude-sonnet-5-5'), 'Expected claude-sonnet-5-5 in Google creation options');

    // Clean agent_create MUST pause for operator approval (SETTINGS_CHANGE Approval card)
    const createJob = daemon.store.createJob({
      channelId: engFresh.dmChannelId ?? 'verify-ch',
      agentId: engFresh.id,
      triggerType: 'chat',
    });
    const createdEvents: string[] = [];
    const sseSub = daemon.orchestrator['eventBus'].subscribe((ev) => {
      if (ev.type === 'agent_created') createdEvents.push(ev.data.slug);
    });
    const createPromise = toolReg.executeToolCall({
      agent: engFresh,
      jobId: createJob.id,
      channelId: engFresh.dmChannelId ?? 'verify-ch',
      callId: 'call-agent-create',
      qualifiedName: 'agent_create',
      args: {
        name: 'Research Scout',
        division: 'Research',
        role: 'Deep Analyst',
        icon: 'radar-scanner',
        primaryProviderId: googleAcpProv.id,
        modelOverride: 'gemini-helium',
        reasoningEffort: 'minimal',
        privacyStrict: false,
        createIsolatedBrowser: true,
        autoApproveBenignBrowserClicks: true,
        environment: {
          mode: 'isolated_desktop',
          mountSharedFolder: 'read-only',
          memoryLimitMb: 1536,
          cpuCores: 1.5,
        },
        contextCompaction: {
          mode: 'custom',
          autoCompactEnabled: true,
          compactThresholdPercent: 45,
          keepRecentTurns: 6,
          excludeFromAutoReset: true,
        },
        soulMd: '# Custom Scout Soul\nStay concise.',
        agentsMd: '# Custom Scout Rules\nVerify sources.',
      },
      turnTainted: false,
      signal: ac.signal,
    });

    const createDeadline = Date.now() + 3000;
    let createAppr = daemon.store.listApprovals({ status: 'pending' }).find((a) => a.jobId === createJob.id);
    while (!createAppr && Date.now() < createDeadline) {
      await new Promise((r) => setTimeout(r, 30));
      createAppr = daemon.store.listApprovals({ status: 'pending' }).find((a) => a.jobId === createJob.id);
    }
    assert.ok(createAppr, 'agent_create MUST pause for SETTINGS_CHANGE approval even on clean turns');
    assert.equal(createAppr.riskTier, 'SETTINGS_CHANGE');
    assert.ok(createAppr.scopeSummary.includes('Research Scout'));
    assert.equal(daemon.store.getAgentBySlug('research-scout'), null, 'Agent must not exist before approval');

    const approveCreateRes = await jsonFetch(`${daemon.url}/api/approvals/${createAppr.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'approve', note: 'Approved scout creation' }),
    });
    assert.equal(approveCreateRes.status, 200);
    const createOutcome = await createPromise;
    sseSub();
    assert.equal(createOutcome.decision, 'approved');
    const createdParsed = JSON.parse(createOutcome.output) as { ok: boolean; agent: { id: string; slug: string }; browserProfile: { id: string } | null };
    assert.equal(createdParsed.ok, true);
    assert.ok(createdEvents.includes(createdParsed.agent.slug), 'Expected agent_created SSE event');

    // Verify all customizations persisted via GET /api/agents and on disk
    const agentsList = await jsonFetch<{ agents: Array<{ id: string; slug: string; icon: string; modelOverride: string; reasoningEffort: string; environment?: { mode: string; mountSharedFolder: string }; toolPolicy: Record<string, unknown>; workspacePath: string }> }>(`${daemon.url}/api/agents`);
    const scout = agentsList.data.agents.find((a) => a.id === createdParsed.agent.id);
    assert.ok(scout, 'Created scout must appear in GET /api/agents');
    assert.equal(scout.icon, 'radar-scanner');
    assert.equal(scout.modelOverride, 'gemini-helium');
    assert.equal(scout.reasoningEffort, 'minimal');
    assert.equal(scout.environment?.mode, 'isolated_desktop');
    assert.equal(scout.environment?.mountSharedFolder, 'read-only');
    assert.equal((scout.toolPolicy.contextCompaction as { compactThresholdPercent?: number })?.compactThresholdPercent, 45);
    assert.ok(fs.readFileSync(path.join(scout.workspacePath, 'SOUL.md'), 'utf8').includes('Custom Scout Soul'));
    assert.ok(fs.readFileSync(path.join(scout.workspacePath, 'AGENTS.md'), 'utf8').includes('Custom Scout Rules'));
    assert.ok(createdParsed.browserProfile?.id, 'Expected isolated browser profile');
    assert.ok(fs.existsSync(daemon.desktopRuntime.getHomeHostDir(scout.id)), 'Expected isolated desktop home dir');

    // Verify incompatible reasoningEffort ('minimal' on Google-hosted claude-opus-5-5) fails validation cleanly
    const badJob = daemon.store.createJob({
      channelId: engFresh.dmChannelId ?? 'verify-ch',
      agentId: engFresh.id,
      triggerType: 'chat',
    });
    const badPromise = toolReg.executeToolCall({
      agent: engFresh,
      jobId: badJob.id,
      channelId: engFresh.dmChannelId ?? 'verify-ch',
      callId: 'call-agent-bad-effort',
      qualifiedName: 'agent_create',
      args: {
        name: 'Bad Effort Agent',
        primaryProviderId: googleAcpProv.id,
        modelOverride: 'claude-opus-5-5',
        reasoningEffort: 'minimal',
      },
      turnTainted: false,
      signal: ac.signal,
    });
    let badAppr = daemon.store.listApprovals({ status: 'pending' }).find((a) => a.jobId === badJob.id);
    while (!badAppr) {
      await new Promise((r) => setTimeout(r, 30));
      badAppr = daemon.store.listApprovals({ status: 'pending' }).find((a) => a.jobId === badJob.id);
    }
    await jsonFetch(`${daemon.url}/api/approvals/${badAppr.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'approve' }),
    });
    const badOutcome = await badPromise;
    assert.equal(badOutcome.decision, 'error');
    const badParsed = JSON.parse(badOutcome.output) as { error: string; message: string };
    assert.ok(badParsed.message.includes('not supported by "claude-opus-5-5"'), `Unexpected error: ${badOutcome.output}`);
    assert.equal(daemon.store.getAgentBySlug('bad-effort-agent'), null);

    // Verify denied tainted agent_create creates nothing
    const deniedJob = daemon.store.createJob({
      channelId: engFresh.dmChannelId ?? 'verify-ch',
      agentId: engFresh.id,
      triggerType: 'chat',
    });
    const deniedPromise = toolReg.executeToolCall({
      agent: engFresh,
      jobId: deniedJob.id,
      channelId: engFresh.dmChannelId ?? 'verify-ch',
      callId: 'call-agent-deny',
      qualifiedName: 'agent_create',
      args: { name: 'Blocked Tainted Agent' },
      turnTainted: true,
      signal: ac.signal,
    });
    let denyAppr = daemon.store.listApprovals({ status: 'pending' }).find((a) => a.jobId === deniedJob.id);
    while (!denyAppr) {
      await new Promise((r) => setTimeout(r, 30));
      denyAppr = daemon.store.listApprovals({ status: 'pending' }).find((a) => a.jobId === deniedJob.id);
    }
    await jsonFetch(`${daemon.url}/api/approvals/${denyAppr.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'deny' }),
    });
    const deniedOutcome = await deniedPromise;
    assert.equal(deniedOutcome.decision, 'denied');
    assert.equal(daemon.store.getAgentBySlug('blocked-tainted-agent'), null);

    pass('8. Agent creation & customization tools', 'list options + Approval SETTINGS_CHANGE gate + all customizations persisted + SSE broadcast + invalid effort rejected + denied blocked');

    // 9. Remote / Tailscale Auth HttpOnly session cookie, login, rotation & attachment access
    const enableRes = await fetch(`${daemon.url}/api/settings/remote-access`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, rotateToken: true }),
    });
    assert.equal(enableRes.status, 200);
    const enableData = (await enableRes.json()) as {
      settings: { enabled: boolean; hasToken: boolean };
      generatedToken: string | null;
    };
    assert.equal(enableData.settings.enabled, true);
    assert.ok(enableData.generatedToken && enableData.generatedToken.startsWith('cc_'));
    const cookie1 = (enableRes.headers.get('set-cookie') ?? '').split(';')[0];
    assert.ok(cookie1.startsWith('cc_session='), `Expected cc_session Set-Cookie, got: ${cookie1}`);

    // Unauthenticated requests MUST return 401
    const unauthAgents = await fetch(`${daemon.url}/api/agents`);
    assert.equal(unauthAgents.status, 401);
    const unauthAttach = await fetch(`${daemon.url}/api/attachments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: engFresh.id,
        channelId: engFresh.dmChannelId ?? 'verify-ch',
        filename: 'test.png',
        mimeType: 'image/png',
        dataBase64: TINY_PNG_B64,
      }),
    });
    assert.equal(unauthAttach.status, 401);
    const unauthStatus = await jsonFetch<{ remoteAuthEnabled: boolean; authenticated: boolean }>(
      `${daemon.url}/api/auth/status`,
    );
    assert.equal(unauthStatus.status, 200);
    assert.equal(unauthStatus.data.remoteAuthEnabled, true);
    assert.equal(unauthStatus.data.authenticated, false);

    // Cookie-authenticated requests (no Authorization header) MUST succeed
    const cookieStatus = await jsonFetch<{ remoteAuthEnabled: boolean; authenticated: boolean }>(
      `${daemon.url}/api/auth/status`,
      { headers: { Cookie: cookie1 } },
    );
    assert.equal(cookieStatus.status, 200);
    assert.equal(cookieStatus.data.authenticated, true);
    const cookieAgents = await fetch(`${daemon.url}/api/agents`, { headers: { Cookie: cookie1 } });
    assert.equal(cookieAgents.status, 200);
    const cookieAttach = await fetch(`${daemon.url}/api/attachments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({
        agentId: engFresh.id,
        channelId: engFresh.dmChannelId ?? 'verify-ch',
        filename: 'cookie-paste.png',
        mimeType: 'image/png',
        dataBase64: TINY_PNG_B64,
      }),
    });
    assert.equal(cookieAttach.status, 201, `Expected 201 uploading attachment with session cookie, got ${cookieAttach.status}`);
    const uploadedData = (await cookieAttach.json()) as { attachment: { id: string } };
    const cookieContent = await fetch(`${daemon.url}/api/attachments/${uploadedData.attachment.id}/content`, {
      headers: { Cookie: cookie1 },
    });
    assert.equal(cookieContent.status, 200);

    // Login endpoint rejects wrong token and accepts valid token
    const badLogin = await fetch(`${daemon.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'cc_wrong_token' }),
    });
    assert.equal(badLogin.status, 401);
    const okLogin = await fetch(`${daemon.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: enableData.generatedToken }),
    });
    assert.equal(okLogin.status, 200);
    assert.ok((okLogin.headers.get('set-cookie') ?? '').includes('HttpOnly'));

    // Rotating token immediately invalidates old cc_session cookie
    const rotateRes = await fetch(`${daemon.url}/api/settings/remote-access`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ enabled: true, rotateToken: true }),
    });
    assert.equal(rotateRes.status, 200);
    const cookie2 = (rotateRes.headers.get('set-cookie') ?? '').split(';')[0];
    assert.ok(cookie2.startsWith('cc_session=') && cookie2 !== cookie1);
    const oldCookieCheck = await fetch(`${daemon.url}/api/agents`, { headers: { Cookie: cookie1 } });
    assert.equal(oldCookieCheck.status, 401, 'Rotated token must invalidate old cc_session cookie');
    const newCookieCheck = await fetch(`${daemon.url}/api/agents`, { headers: { Cookie: cookie2 } });
    assert.equal(newCookieCheck.status, 200);

    // Disable remote auth and confirm unauthenticated requests work again
    const disableRes = await fetch(`${daemon.url}/api/settings/remote-access`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
      body: JSON.stringify({ enabled: false, rotateToken: false }),
    });
    assert.equal(disableRes.status, 200);
    const afterDisable = await fetch(`${daemon.url}/api/agents`);
    assert.equal(afterDisable.status, 200);

    pass('9. Remote / Tailscale Auth session cookie', '401 unauth, HttpOnly cookie works on API+attachments, rotation invalidates old cookie, disable restores open loopback');

    // 10. CORS origin allowlist (loopback & Tailscale HTTPS allowed; arbitrary web origins blocked)
    const corsLoop = await fetch(`${daemon.url}/api/health`, {
      headers: { Origin: 'http://127.0.0.1:5173' },
    });
    assert.equal(corsLoop.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5173');
    const corsTs = await fetch(`${daemon.url}/api/health`, {
      headers: { Origin: 'https://my-box.tail1234.ts.net' },
    });
    assert.equal(corsTs.headers.get('access-control-allow-origin'), 'https://my-box.tail1234.ts.net');
    const corsEvil = await fetch(`${daemon.url}/api/health`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(corsEvil.headers.get('access-control-allow-origin'), null, 'Arbitrary web origin must not receive CORS allow header');
    pass('10. CORS origin allowlist', 'loopback & Tailscale allowed; evil.example.com blocked');

    // 11. Zod v4 .prefault({}) & partialWithoutDefaults regression guard
    const parsedDefaults = GlobalSettingsSchema.parse({});
    assert.equal(parsedDefaults.appearance.accentPreset, 'slate-blue');
    assert.equal(parsedDefaults.desktopEnvironments.sandboxPolicy.preferredOciEngine, 'auto_podman_first');
    assert.equal(parsedDefaults.contextMemory.providerDefaults.local.enabled, true);

    assert.deepEqual(GlobalSettingsPatchSchema.parse({ appearance: {} }), { appearance: {} });
    assert.deepEqual(
      GlobalSettingsPatchSchema.parse({ desktopEnvironments: { sandboxPolicy: { wasmMemoryLimitMb: 512 } } }),
      { desktopEnvironments: { sandboxPolicy: { wasmMemoryLimitMb: 512 } } },
    );
    assert.deepEqual(UpdateAgentInputSchema.parse({ environment: {} }), { environment: {} });
    assert.deepEqual(SandboxPolicySettingsPatchSchema.parse({}), {});
    assert.deepEqual(
      SandboxPolicySettingsPatchSchema.parse({ blockedProviders: ['oci-docker'], forceTier: 'tier3_remote_microvm' }),
      { blockedProviders: [], forceTier: null },
    );

    // Partial patches must preserve existing non-default settings rather than resetting omitted fields
    const beforePatchPreset = daemon.store.getGlobalSettings().appearance.accentPreset;
    assert.equal(beforePatchPreset, 'violet', 'Expected accentPreset=violet before partial appearance patch');
    const patchedTextScale = daemon.store.patchGlobalSettings({ appearance: { textScale: 110 } });
    assert.equal(patchedTextScale.appearance.textScale, 110);
    assert.equal(patchedTextScale.appearance.accentPreset, 'violet', 'Partial appearance patch must preserve accentPreset');

    const policySet = await jsonFetch<{ effectivePolicy: { preferredOciEngine: string; wasmMemoryLimitMb: number } }>(
      `${daemon.url}/api/sandboxes/policy`,
      {
        method: 'PATCH',
        body: JSON.stringify({ preferredOciEngine: 'podman' }),
      },
    );
    assert.equal(policySet.status, 200);
    assert.equal(policySet.data.effectivePolicy.preferredOciEngine, 'podman');

    const policyPartial = await jsonFetch<{ effectivePolicy: { preferredOciEngine: string; wasmMemoryLimitMb: number } }>(
      `${daemon.url}/api/sandboxes/policy`,
      {
        method: 'PATCH',
        body: JSON.stringify({ wasmMemoryLimitMb: 512 }),
      },
    );
    assert.equal(policyPartial.status, 200);
    assert.equal(policyPartial.data.effectivePolicy.wasmMemoryLimitMb, 512);
    assert.equal(
      policyPartial.data.effectivePolicy.preferredOciEngine,
      'podman',
      'Partial sandbox policy patch must preserve preferredOciEngine',
    );
    pass('11. Zod v4 partialWithoutDefaults & prefault regression guard', 'nested defaults populated; partial patches preserve omitted keys');

    console.log('\nALL 11/11 GLOBAL SETTINGS VERIFICATION CHECKS PASSED');
  } finally {
    await daemon.close();
    await mockLlm.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('SETTINGS VERIFY FAILED:', err);
  process.exit(1);
});
