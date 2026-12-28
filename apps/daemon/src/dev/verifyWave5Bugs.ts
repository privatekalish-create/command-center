import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultSocketOrFileExists, PodmanEngineClient } from '../env/podmanEngineClient.js';
import { createDaemonApp } from '../index.js';
import { computeEstimatedCostUsd } from '../providers/pricingCatalog.js';
import { formatToolHumanLabel } from '../runtime/activityFormatter.js';
import { ContextBuilder } from '../runtime/contextBuilder.js';
import { EventBus } from '../runtime/eventBus.js';
import {
  buildStructuredCompactionSummary,
  compactActiveSession,
  estimateSessionTokens,
} from '../runtime/sessionCompactor.js';
import { evaluateToolCall } from '../safety/policyEngine.js';
import { BUILTIN_RISK_MAP } from '../safety/riskClassifier.js';
import { BUILTIN_TOOL_CATALOG, executeBuiltInTool } from '../tools/builtinTools.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');

function pass(label: string, detail?: string): void {
  console.log(`[PASS] ${label}${detail ? ` — ${detail}` : ''}`);
}

async function main(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-wave5-bugs-'));
  const daemon = await createDaemonApp({
    dataDir: tmpDir,
    host: '127.0.0.1',
    port: 0,
    healthCheckIntervalMs: 0,
    serveWeb: false,
    autoConnectMcp: false,
    startScheduler: false,
  });

  try {
    const base = daemon.url;
    const agents = daemon.store.listAgents();
    const nativeAgent = agents.find((a) => a.environment?.mode !== 'isolated_desktop') ?? agents[0];
    assert.ok(nativeAgent, 'Need at least one seeded agent');

    // Create a second peer agent
    const peerRes = (await (
      await fetch(`${base}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Wave5 Peer',
          division: 'QA',
          role: 'Verifier',
        }),
      })
    ).json()) as { agent: typeof nativeAgent };
    const peerAgent = peerRes.agent;

    // ── Check 1 (#52): Token measurement accuracy, reasoning cost, inline heading strip & receipts ──
    const bigStepMsg = daemon.store.createMessage({
      channelId: nativeAgent.dmChannelId!,
      senderType: 'agent',
      senderAgentId: nativeAgent.id,
      contentMd: 'A'.repeat(400), // ~100 tokens
    });
    daemon.store.saveMessageSteps(bigStepMsg.id, nativeAgent.dmChannelId!, null, [
      {
        id: 'stp-phantom-1',
        seq: 1,
        kind: 'tool',
        status: 'success',
        label: 'Read file',
        toolName: 'workspace_read_file',
        inputArgs: { path: 'big.log' },
        outputText: 'Z'.repeat(40_000), // 10k phantom tokens if mistakenly counted
        startedAt: new Date().toISOString(),
      },
    ]);
    const loadedWithSteps = daemon.store.listMessagesForSession(
      nativeAgent.dmChannelId!,
      daemon.store.ensureActiveSessionForAgent(nativeAgent.id).id,
      50,
    );
    const statelessEst = estimateSessionTokens(loadedWithSteps, null, { includeHistoricalSteps: false });
    const persistentEst = estimateSessionTokens(loadedWithSteps, null, { includeHistoricalSteps: true });
    assert.ok(statelessEst < 500, `Stateless estimate must exclude phantom steps, got ${statelessEst}`);
    assert.ok(persistentEst > 9_000, `Persistent estimate should include live steps, got ${persistentEst}`);

    // Reasoning cost: OpenAI/Fireworks reasoning already included in output; Gemini additive
    const openaiCost = computeEstimatedCostUsd({
      modelId: 'gpt-4o',
      billingMode: 'api',
      inputTokens: 1000,
      outputTokens: 1000,
      reasoningTokens: 800,
      reasoningIncludedInOutput: true,
    });
    const geminiCost = computeEstimatedCostUsd({
      modelId: 'gpt-4o',
      billingMode: 'api',
      inputTokens: 1000,
      outputTokens: 1000,
      reasoningTokens: 800,
      reasoningIncludedInOutput: false,
    });
    assert.ok(geminiCost > openaiCost, `Gemini additive reasoning (${geminiCost}) should exceed OpenAI inclusive (${openaiCost})`);

    // Ledger analytics must NOT double-count reasoning_tokens in totalTokens
    daemon.store.recordTokenUsage({
      agentId: nativeAgent.id,
      channelId: nativeAgent.dmChannelId,
      providerKind: 'fireworks_api',
      modelId: 'accounts/togocup/models/kestrel-ds41-r64',
      inputTokens: 1000,
      outputTokens: 500,
      reasoningTokens: 400,
      reasoningIncludedInOutput: true,
      usageSource: 'provider',
    });
    const analytics = daemon.store.getTokenAnalytics({ range: '24h', billing: 'api' });
    assert.equal(analytics.totals.totalTokens, 1500, `totalTokens must be 1000+500=1500, got ${analytics.totals.totalTokens}`);
    assert.equal(analytics.totals.reasoningTokens, 400);

    // Inline "### Prior Compacted Context" stripping
    const flat = buildStructuredCompactionSummary({
      priorSummary: 'foo ### Prior Compacted Context bar ### Prior Compacted Context baz',
      messages: [bigStepMsg],
    });
    const matches = flat.match(/Prior Compacted Context/gi) ?? [];
    assert.equal(matches.length, 1, `Expected 1 Prior Compacted Context heading, got ${matches.length}`);

    // GeminiApiAdapter buffers usageMetadata (static guard)
    const geminiSrc = fs.readFileSync(
      path.join(repoRoot, 'apps/daemon/src/providers/geminiApiAdapter.ts'),
      'utf8',
    );
    assert.ok(geminiSrc.includes('latestUsageMeta'), 'GeminiApiAdapter must buffer latestUsageMeta');

    // compactActiveSession receipts include systemBaselineTokens
    daemon.store.createMessage({ channelId: nativeAgent.dmChannelId!, senderType: 'user', contentMd: 'first' });
    daemon.store.createMessage({ channelId: nativeAgent.dmChannelId!, senderType: 'agent', senderAgentId: nativeAgent.id, contentMd: 'second' });
    const localBus = new EventBus();
    const cmp = await compactActiveSession({
      store: daemon.store,
      router: daemon.router,
      eventBus: localBus,
      agentId: nativeAgent.id,
      source: 'manual',
    });
    assert.ok(cmp.compacted && cmp.beforeTokens > 1000, `Expected receipt beforeTokens to include baseline, got ${cmp.beforeTokens}`);
    pass('1. #52 Token measurement, reasoning cost, inline heading strip & receipts');

    // ── Check 2 (#53): Lazy message_steps API + UI perf static guards ──
    const lazyRes = (await (
      await fetch(`${base}/api/channels/${nativeAgent.dmChannelId}/messages?includeSteps=false`)
    ).json()) as { messages: Array<{ id: string; metadata?: Record<string, unknown> }> };
    const lazyTarget = lazyRes.messages.find((m) => m.id === bigStepMsg.id);
    assert.ok(lazyTarget, 'Expected message in lazy response');
    assert.equal(lazyTarget.metadata?.activitySteps, undefined, 'includeSteps=false must omit activitySteps');

    const fullRes = (await (
      await fetch(`${base}/api/channels/${nativeAgent.dmChannelId}/messages`)
    ).json()) as { messages: Array<{ id: string; metadata?: Record<string, unknown> }> };
    const fullTarget = fullRes.messages.find((m) => m.id === bigStepMsg.id);
    assert.ok(Array.isArray(fullTarget?.metadata?.activitySteps), 'Default must still hydrate activitySteps');

    const stepsRes = (await (
      await fetch(`${base}/api/messages/${bigStepMsg.id}/steps`)
    ).json()) as { steps: unknown[] };
    assert.equal(stepsRes.steps.length, 1);

    const ocSrc = fs.readFileSync(path.join(repoRoot, 'apps/web/src/components/console/OperationsConsole.tsx'), 'utf8');
    const aabSrc = fs.readFileSync(path.join(repoRoot, 'apps/web/src/components/console/AgentActivityBox.tsx'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(repoRoot, 'apps/web/src/styles/theme.css'), 'utf8');
    assert.ok(ocSrc.includes('const REMARK_PLUGINS = [remarkGfm]'), 'REMARK_PLUGINS must be hoisted');
    assert.ok(ocSrc.includes('MemoizedMarkdown'), 'OperationsConsole must memoize markdown');
    assert.ok(ocSrc.includes('<ChatComposer'), 'OperationsConsole must use isolated ChatComposer');
    assert.ok(aabSrc.includes('memo(function AgentActivityBox'), 'AgentActivityBox must use React.memo');
    assert.ok(cssSrc.includes('.pip-online'), 'theme.css must define static .pip-online');
    pass('2. #53 Lazy message_steps API & UI performance guards');

    // ── Check 3 (#54): Podman Windows AF_UNIX stale socket detection & WSAEADDRINUSE retry ──
    const fakePodmanDir = path.join(tmpDir, 'podman');
    fs.mkdirSync(fakePodmanDir, { recursive: true });
    const fakeSock = path.join(fakePodmanDir, 'podman-machine-default-api.sock');
    fs.writeFileSync(fakeSock, '', 'utf8');
    assert.equal(defaultSocketOrFileExists(fakeSock), true);
    assert.equal(defaultSocketOrFileExists(path.join(fakePodmanDir, 'missing.sock')), false);

    let startAttempts = 0;
    let unlinked: string | null = null;
    const mockPodman = new PodmanEngineClient('//./pipe/podman-machine-default', {
      platform: 'win32',
      tmpdir: () => tmpDir,
      resolveBinary: () => 'podman.exe',
      isWinSshProxyRunning: () => false,
      fileExists: (p) => p === fakeSock && unlinked === null,
      unlinkFile: (p) => { unlinked = p; },
      refreshEndpoint: () => {},
      runCommand: async (_bin, args) => {
        if (args[0] === 'machine' && args[1] === 'list') {
          return { status: 0, stdout: JSON.stringify([{ Name: 'podman-machine-default', Default: true, Running: false }]), stderr: '' };
        }
        if (args[0] === 'machine' && args[1] === 'inspect') {
          return { status: 0, stdout: `${fakeSock}\n`, stderr: '' };
        }
        if (args[0] === 'machine' && args[1] === 'start') {
          startAttempts += 1;
          if (startAttempts === 1) {
            return { status: 1, stdout: '', stderr: 'listen unix: bind: WSAEADDRINUSE Only one usage of each socket address' };
          }
          return { status: 0, stdout: 'started', stderr: '' };
        }
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    const rec = await mockPodman.startEngine();
    assert.equal(rec.started, true, 'Podman must recover and retry on WSAEADDRINUSE');
    assert.equal(startAttempts, 2, 'Expected retry after stopAndClean');
    assert.equal(unlinked, fakeSock, 'Expected stale socket unlink');
    pass('3. #54 Podman AF_UNIX stale socket & WSAEADDRINUSE retry');

    // ── Check 4 (#55, #61, #63): Dashboards & Shared Tables integrity ──
    const ctx = {
      agent: nativeAgent,
      store: daemon.store,
      workspaces: daemon.workspaces,
      eventBus: localBus,
    };
    const tA = JSON.parse(
      (await executeBuiltInTool('table_create', {
        name: 'Alias Table A', // #59 name alias!
        slug: 'wave5-tbl-a',
        columns: [
          { key: 'state', label: 'State', type: 'status', options: ['open', 'closed'] },
          { key: 'score', label: 'Score', type: 'number' },
          { key: 'drop_me', label: 'Drop Me', type: 'text' },
        ],
      }, ctx)).output,
    ) as { ok: boolean; table: { id: string; slug: string } };
    assert.equal(tA.ok, true);

    const tB = JSON.parse(
      (await executeBuiltInTool('table_create', {
        title: 'Table B',
        slug: 'wave5-tbl-b',
        columns: [{ key: 'k', label: 'K', type: 'text' }],
      }, ctx)).output,
    ) as { ok: boolean; table: { id: string; slug: string } };

    // #63: Explicit duplicate slug rejected
    await assert.rejects(
      () => executeBuiltInTool('table_create', { title: 'Dup', slug: 'wave5-tbl-a', columns: [{ key: 'x', label: 'X', type: 'text' }] }, ctx),
      /already exists/i,
    );

    // #63: Cross-table rowId rejected cleanly (no raw SQLite UNIQUE error)
    const rA = JSON.parse(
      (await executeBuiltInTool('table_upsert_row', {
        tableSlug: 'wave5-tbl-a',
        data: { state: 'open', score: 42, drop_me: 'gone' },
      }, ctx)).output,
    ) as { row: { id: string } };
    await assert.rejects(
      () => executeBuiltInTool('table_upsert_row', { tableSlug: 'wave5-tbl-b', rowId: rA.row.id, data: { k: 'x' } }, ctx),
      /belongs to another table/i,
    );

    // #61: Schema update prunes dropped columns and warns on non-conforming rows
    const updRes = JSON.parse(
      (await executeBuiltInTool('table_update_schema', {
        tableSlug: 'wave5-tbl-a',
        columns: [{ key: 'score', label: 'Score', type: 'text' }],
      }, ctx)).output,
    ) as { migrationReport: { prunedRows: number; nonConformingRowCount: number }; warning?: string };
    assert.equal(updRes.migrationReport.prunedRows, 1, 'Expected dropped column to be pruned from 1 row');
    assert.equal(updRes.migrationReport.nonConformingRowCount, 1, 'Expected numeric 42 to violate new text type');
    assert.ok(updRes.warning, 'Expected migration warning');

    // #55: Dashboard table-binding validation + missing widgetId delete error
    const dash = JSON.parse(
      (await executeBuiltInTool('dashboard_create', { title: 'Wave5 Dash', slug: 'wave5-dash' }, ctx)).output,
    ) as { dashboard: { slug: string } };
    await assert.rejects(
      () => executeBuiltInTool('dashboard_upsert_widget', {
        dashboardSlug: 'wave5-dash',
        widget: { type: 'bar_chart', title: 'Bad Table', tableSlug: 'no-such-table', labelKey: 'a', valueKey: 'b' },
      }, ctx),
      /nonexistent tableSlug/i,
    );
    await assert.rejects(
      () => executeBuiltInTool('dashboard_upsert_widget', {
        dashboardSlug: 'wave5-dash',
        widget: { type: 'bar_chart', title: 'Bad Cols', tableSlug: 'wave5-tbl-a', labelKey: 'nope', valueKey: 'score' },
      }, ctx),
      /labelKey "nope" does not exist/i,
    );
    await assert.rejects(
      () => executeBuiltInTool('dashboard_delete_widget', { dashboardSlug: dash.dashboard.slug, widgetId: 'missing-w' }, ctx),
      /not found/i,
    );
    pass('4. #55, #61, #63 Dashboards & shared tables integrity');

    // ── Check 5 (#56): agent_send_message wake delivery status & hop limit ──
    const wakeCalls: Array<{ to: string }> = [];
    const wakeRes = JSON.parse(
      (await executeBuiltInTool('agent_send_message', {
        toAgentSlug: peerAgent.slug,
        subject: 'Ping',
        body: 'Hello peer',
      }, {
        ...ctx,
        onInboxMessageSent: async ({ toAgent }) => {
          wakeCalls.push({ to: toAgent.slug });
          return { status: 'woken', jobId: 'job-mock', detail: 'Woke peer' };
        },
      })).output,
    ) as { ok: boolean; delivery: { status: string } };
    assert.equal(wakeRes.ok, true);
    assert.equal(wakeRes.delivery.status, 'woken');
    assert.equal(wakeCalls.length, 1);

    const hopLimit = await daemon.orchestrator.wakeAgentForInboxMessage({
      message: { id: 'aim-hop', subject: 'loop', body: 'loop' },
      fromAgent: nativeAgent,
      toAgent: peerAgent,
      parentWakeDepth: 2,
    });
    assert.equal(hopLimit.status, 'skipped_hop_limit');
    pass('5. #56 Inter-agent inbox wake & hop limit');

    // ── Check 6 (#57): Room CRUD routes & header SOUL/MEMORY gating ──
    const room = (await (
      await fetch(`${base}/api/channels`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'wave5-room',
          coordinatorAgentId: nativeAgent.id,
          memberAgentIds: [nativeAgent.id, peerAgent.id],
        }),
      })
    ).json()) as { channel: { id: string; name: string } };
    const patchRes = await fetch(`${base}/api/channels/${room.channel.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'wave5-room-renamed', maxHandoffHops: 6 }),
    });
    assert.equal(patchRes.status, 200);
    const clearRes = await fetch(`${base}/api/channels/${room.channel.id}/messages`, { method: 'DELETE' });
    assert.equal(clearRes.status, 200);
    const delRes = await fetch(`${base}/api/channels/${room.channel.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    assert.ok(daemon.store.getAgent(nativeAgent.id), 'Deleting room must NOT delete member agents');
    assert.ok(ocSrc.includes('{!activeRoom ? ('), 'OperationsConsole must gate SOUL/MEMORY/EditAgent on !activeRoom');
    pass('6. #57 Room edit/clear/delete & header SOUL/MEMORY separation');

    // ── Check 7 (#58): 1:1 risk map parity, safety precedence & desktop_* gating ──
    const missingFromMap = BUILTIN_TOOL_CATALOG.filter((t) => !(t.name in BUILTIN_RISK_MAP)).map((t) => t.name);
    assert.deepEqual(missingFromMap, [], `Tools missing from BUILTIN_RISK_MAP: ${missingFromMap.join(', ')}`);
    const drifted = BUILTIN_TOOL_CATALOG.filter((t) => BUILTIN_RISK_MAP[t.name] !== t.riskTier).map(
      (t) => `${t.name}(catalog=${t.riskTier},map=${BUILTIN_RISK_MAP[t.name]})`,
    );
    assert.deepEqual(drifted, [], `Risk tier drift detected: ${drifted.join(', ')}`);

    const manualAutoWriteAgent = {
      ...nativeAgent,
      approvalMode: 'manual' as const,
      toolPolicy: { ...nativeAgent.toolPolicy, autoApproveWorkspaceWrites: true },
    };
    const peerEval = evaluateToolCall({
      agent: manualAutoWriteAgent,
      qualifiedToolName: 'agent_list_peers',
      rawToolName: 'agent_list_peers',
      source: 'builtin',
      riskTier: BUILTIN_RISK_MAP.agent_list_peers,
      args: {},
      turnTainted: false,
    });
    assert.equal(peerEval.action, 'allow', 'agent_list_peers must auto-allow');

    const termEval = evaluateToolCall({
      agent: manualAutoWriteAgent,
      qualifiedToolName: 'terminal_exec',
      rawToolName: 'terminal_exec',
      source: 'builtin',
      riskTier: BUILTIN_RISK_MAP.terminal_exec,
      args: { command: 'rm -rf /tmp/x' },
      turnTainted: false,
    });
    assert.equal(termEval.action, 'require_approval', 'terminal_exec must require approval in manual mode even with autoApproveWorkspaceWrites');

    const deskEval = evaluateToolCall({
      agent: {
        ...nativeAgent,
        environment: {
          mode: 'native',
          mountSharedFolder: 'read-write',
          idleTimeoutMinutes: null,
          memoryLimitMb: null,
          cpuCores: null,
        },
      },
      qualifiedToolName: 'desktop_exec',
      rawToolName: 'desktop_exec',
      source: 'builtin',
      riskTier: BUILTIN_RISK_MAP.desktop_exec,
      args: { command: 'ls' },
      turnTainted: false,
    });
    assert.equal(deskEval.action, 'deny', 'All desktop_* tools must be denied for native agents');
    pass('7. #58 Risk-map 1:1 parity, safety precedence & desktop_* gating');

    // ── Check 8 (#59): Prompt gating, ACP quietExitEnabled & TOOL_LABELS ──
    const cb = new ContextBuilder(daemon.store, daemon.workspaces, daemon.vaultService);
    const noToolsPrompt = cb.buildSystemPrompt(nativeAgent, { supportsTools: false });
    assert.ok(!noToolsPrompt.includes('<shared_tables>'), 'supportsTools:false must suppress tool blocks');
    assert.ok(!noToolsPrompt.includes('<feedback_reports>'), 'supportsTools:false must suppress feedback block');
    assert.notEqual(formatToolHumanLabel('composio_execute_tool'), 'Run shell');
    assert.notEqual(formatToolHumanLabel('agent_read_inbox'), 'Read file');
    const mcpSrc = fs.readFileSync(path.join(repoRoot, 'apps/web/src/components/modals/McpHubModal.tsx'), 'utf8');
    assert.ok(mcpSrc.includes('max={100}'), 'McpHubModal maxToolSteps must be 100');
    const acpBridgeSrc = fs.readFileSync(path.join(repoRoot, 'apps/daemon/src/mcp/acpToolBridge.ts'), 'utf8');
    assert.ok(acpBridgeSrc.includes('defaultQuietExitEnabled'), 'ACP bridge must default quietExitEnabled');
    pass('8. #59 Prompt gating, ACP quietExitEnabled, activity labels & McpHubModal max');

    // ── Check 9 (#62): File sandbox escape fix, benign .. filenames & truncation metadata ──
    const readEscape = await fetch(
      `${base}/api/env/${nativeAgent.id}/files/content?scope=agent_workspace&path=${encodeURIComponent('../AGENTS.md')}`,
    );
    assert.equal(readEscape.status, 403, `Expected 403 on ../AGENTS.md escape, got ${readEscape.status}`);
    const delEscape = await fetch(
      `${base}/api/env/${nativeAgent.id}/files?scope=agent_workspace&path=${encodeURIComponent('..')}`,
      { method: 'DELETE' },
    );
    assert.equal(delEscape.status, 403, `Expected 403 on DELETE .. escape, got ${delEscape.status}`);

    const written = daemon.workspaces.writeWorkspaceFile(nativeAgent.workspacePath, 'v1..v2.diff', 'diff content');
    assert.equal(written.path, 'v1..v2.diff');
    const readBack = daemon.workspaces.readWorkspaceFile(nativeAgent.workspacePath, 'v1..v2.diff');
    assert.equal(readBack.content, 'diff content');

    const dotdotPrefix = daemon.workspaces.writeWorkspaceFile(nativeAgent.workspacePath, '..notes.txt', 'ok');
    assert.equal(dotdotPrefix.path, '..notes.txt');

    const listRes = JSON.parse((await executeBuiltInTool('workspace_list_files', {}, ctx)).output) as {
      files: unknown[];
      truncated: boolean;
      maxDepth: number;
      maxEntries: number;
    };
    assert.equal(typeof listRes.truncated, 'boolean');
    assert.equal(listRes.maxDepth, 3);
    assert.equal(listRes.maxEntries, 200);
    pass('9. #62 File sandbox escape blocked, benign .. filenames allowed & list truncation reported');

    console.log('\n[verify:wave5-bugs] ALL 9/9 CHECKS PASSED.');
  } finally {
    await daemon.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[verify:wave5-bugs] FAILED:', err);
  process.exit(1);
});
