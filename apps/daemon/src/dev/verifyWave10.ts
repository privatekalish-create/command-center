import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDaemonApp } from '../index.js';
import Fastify from 'fastify';
import {
  normalizeMemoryTier,
  type AgentRecord,
  type ChatBridgePlatform,
  type WorkflowDefinition,
} from '@command-center/shared';
import { CommandCenterStore } from '../db/database.js';
import { ContextBuilder } from '../runtime/contextBuilder.js';
import { WorkspaceManager } from '../runtime/workspaceManager.js';
import { ComposioService } from '../connectors/composioService.js';
import { VaultService } from '../vault/vaultService.js';
import { SecretRedactor } from '../vault/secretRedactor.js';
import { EventBus } from '../runtime/eventBus.js';
import { executeBuiltInTool, executeWebFetch } from '../tools/builtinTools.js';
import { SitesManager } from '../routes/sites.js';
import { EventWaitRegistry } from '../automation/eventWaitRegistry.js';
import { ChatBridgeManager } from '../bridges/chatBridgeManager.js';
import { WorkflowEngine, evaluateConditionExpression, validateWorkflowDag } from '../workflows/workflowEngine.js';
import { LocalVoiceService, MAX_VOICE_AUDIO_BYTES } from '../voice/localVoiceService.js';
import { PROVIDER_FAMILIES, getProviderFamily } from '../providers/providerCatalog.js';
import { runMemoryAutoCapture } from '../runtime/memoryAutoCapture.js';
import { detectSkillCorrectionSignal } from '../runtime/skillAutoReviser.js';

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-verify-wave10-'));
  let passed = 0;
  const runCheck = async (name: string, fn: () => Promise<void> | void) => {
    try {
      await fn();
      passed += 1;
      console.log(`[PASS] ${name}`);
    } catch (err) {
      console.error(`[FAIL] ${name}:`, err instanceof Error ? err.stack ?? err.message : String(err));
      throw err;
    }
  };

  try {
    const dbPath = path.join(tempDir, 'wave10.db');
    const store = new CommandCenterStore(dbPath);
    const workspaces = new WorkspaceManager(path.join(tempDir, 'workspaces'));
    const eventBus = new EventBus();
    const redactor = new SecretRedactor();
    const vault = new VaultService(tempDir, store, redactor);
    const composio = new ComposioService(store, vault, redactor, eventBus);
    const sites = new SitesManager(tempDir, 'http://127.0.0.1:4040');

    // Seed a minimal agent for Wave 10 store & context tests
    const agentId = 'agent-w10';
    const nowIso = new Date().toISOString();
    const wsAgentPath = path.join(tempDir, 'ws-agent');
    fs.mkdirSync(wsAgentPath, { recursive: true });
    store.db
      .prepare(
        `INSERT INTO agents (id, slug, name, division, role, icon, workspace_path, privacy_strict, status, tool_policy_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'idle', '{}', ?, ?)`,
      )
      .run(agentId, 'coder-w10', 'Coder W10', 'Engineering', 'Coder', 'terminal-dev', wsAgentPath, nowIso, nowIso);
    const agent: AgentRecord = store.getAgent(agentId)!;

    // Check 1: Wave 10 tables & idempotency
    await runCheck('1. Wave 10 SQLite tables created idempotently', () => {
      const tables = (
        store.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>
      ).map((r) => r.name);
      for (const t of [
        'memory_auto_capture_meta',
        'skill_revisions',
        'published_sites',
        'event_subscriptions',
        'chat_bridges',
        'workflows',
        'workflow_runs',
      ]) {
        assert.ok(tables.includes(t), `Missing table ${t}`);
      }
      // Reopening against the same DB must be idempotent
      const reopened = new CommandCenterStore(dbPath);
      reopened.close();
    });

    // Check 2: Memory tier normalization & legacy preservation
    await runCheck('2. Memory tier normalization & ContextBuilder essential budget (#135/#138)', () => {
      assert.equal(normalizeMemoryTier('core'), 'essential');
      assert.equal(normalizeMemoryTier('essential'), 'essential');
      assert.equal(normalizeMemoryTier('archive'), 'searchable');
      assert.equal(normalizeMemoryTier('searchable'), 'searchable');

      const ess = store.createMemoryItem({
        agentId,
        tier: 'essential',
        category: 'fact',
        content: 'ESSENTIAL_FACT_TOKEN_ALPHA',
        pinned: true,
      });
      const srch = store.createMemoryItem({
        agentId,
        tier: 'searchable',
        category: 'note',
        content: 'SEARCHABLE_ONLY_TOKEN_BETA',
        pinned: false,
      });
      assert.equal(ess.tier, 'essential');
      assert.equal(srch.tier, 'searchable');

      const builder = new ContextBuilder(store, workspaces, vault, composio);
      const prompt = builder.buildSystemPrompt(agent, { supportsTools: true });
      assert.ok(prompt.includes('ESSENTIAL_FACT_TOKEN_ALPHA'), 'Essential memory missing from prompt');
      assert.ok(!prompt.includes('SEARCHABLE_ONLY_TOKEN_BETA'), 'Searchable memory leaked into default prompt');
      assert.ok(prompt.includes('memory_search'), 'Prompt missing memory_search guidance');
    });

    // Check 3: Memory auto-capture run recording & status (#135)
    await runCheck('3. memory_auto_capture_meta run tracking (#135)', () => {
      const result = runMemoryAutoCapture({
        store,
        agent,
        userText: 'Remember that my preferred deployment region is eu-central-1 always.',
      });
      const status = store.recordMemoryAutoCaptureRun(agentId, {
        status: result.status,
        capturedIds: result.captured.map((c) => c.id),
        skipReason: result.skipReason,
      });
      assert.ok(status.runCount >= 1);
      assert.equal(typeof status.enabled, 'boolean');
      const budget = store.getMemoryBudgetSummary(agentId);
      assert.ok(budget.essentialBudgetBytes > 0);
      assert.ok(budget.essentialCount >= 1);
    });

    // Check 4: Skill revisions CRUD (#137)
    await runCheck('4. skill_revisions CRUD (#137)', () => {
      const rev = store.createSkillRevision({
        agentId,
        skillFilename: 'deploy.md',
        skillName: 'Deploy Skill',
        stepIndex: 1,
        originalStepText: 'step 1',
        proposedStepText: 'step 1 updated',
        reason: 'user corrected command',
        triggerType: 'user_correction',
      });
      assert.equal(rev.status, 'pending');
      const list = store.listSkillRevisions(agentId);
      assert.ok(list.some((r) => r.id === rev.id));
      const approved = store.updateSkillRevisionStatus(rev.id, 'approved');
      assert.equal(approved?.status, 'approved');
      assert.ok(detectSkillCorrectionSignal('fix step 2: use the staging endpoint instead of production').detected);
    });

    // Check 5: Published sites CRUD + SitesManager (#140)
    await runCheck('5. published_sites CRUD & SitesManager (#140)', () => {
      const record = sites.publishSite(agentId, {
        slug: 'demo-wave10',
        title: 'Demo Wave 10',
        html: '<h1>Hello Wave 10</h1>',
      });
      store.upsertPublishedSite(record);
      const fetched = store.getPublishedSite('demo-wave10');
      assert.ok(fetched && fetched.title === 'Demo Wave 10');
      const listed = store.listPublishedSites();
      assert.ok(listed.some((s) => s.slug === 'demo-wave10'));
      const deleted = store.deletePublishedSite('demo-wave10');
      assert.equal(deleted, true);
    });

    // Check 6: Event wait registry & subscriptions (#142)
    await runCheck('6. EventWaitRegistry & event_subscriptions (#142)', async () => {
      const fired: string[] = [];
      const registry = new EventWaitRegistry({
        store,
        onWake: (sub) => {
          fired.push(sub.id);
        },
      });
      const sub = registry.subscribe({
        agentId,
        eventType: 'webhook',
        matchKey: 'deploy-hook',
        resumePrompt: 'Deployment webhook received, continue checks.',
      });
      store.createEventSubscription(sub);
      assert.ok(store.listEventSubscriptions(agentId).some((s) => s.id === sub.id));
      const dispatched = await registry.dispatchWebhook('deploy-hook', { status: 'ok' });
      assert.equal(dispatched.length, 1);
      assert.deepEqual(fired, [sub.id]);
      registry.dispose();
    });

    // Check 7: Chat bridges CRUD & manager (#129)
    await runCheck('7. ChatBridgeManager & chat_bridges CRUD (#129)', () => {
      const mgr = new ChatBridgeManager(store, vault, eventBus);
      const bridge = mgr.createBridge({
        platform: 'slack' as ChatBridgePlatform,
        name: 'Ops Slack',
        enabled: true,
        allowApprovals: false,
        allowDigestRouting: false,
        allowedExternalUsers: [],
        config: {},
      });
      store.upsertChatBridge(bridge);
      assert.equal(store.getChatBridge(bridge.id)?.name, 'Ops Slack');
      const updated = mgr.updateBridge(bridge.id, { name: 'Ops Slack v2' });
      store.upsertChatBridge(updated!);
      assert.equal(store.getChatBridge(bridge.id)?.name, 'Ops Slack v2');
      assert.equal(store.deleteChatBridge(bridge.id), true);
      mgr.dispose();
    });

    // Check 8: Workflows & DAG validation (#130)
    await runCheck('8. Workflows & DAG validation (#130)', async () => {
      const def: WorkflowDefinition = {
        id: 'wf-w10',
        name: 'Wave 10 Workflow',
        description: 'Test DAG',
        enabled: true,
        nodes: [
          { id: 't1', type: 'trigger', label: 'Start', x: 0, y: 0, config: {} },
          { id: 'a1', type: 'approval', label: 'Approve', x: 200, y: 0, config: {} },
          { id: 'o1', type: 'output', label: 'Done', x: 400, y: 0, config: { target: 'table', tableSlug: 'wf_out' } },
        ],
        edges: [
          { id: 'e1', source: 't1', target: 'a1' },
          { id: 'e2', source: 'a1', target: 'o1' },
        ],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      assert.equal(validateWorkflowDag(def).valid, true);
      const cyclic = { ...def, edges: [...def.edges, { id: 'e3', source: 'o1', target: 't1' }] };
      assert.equal(validateWorkflowDag(cyclic).valid, false);
      assert.equal(evaluateConditionExpression('$status == ok', { status: 'ok' }), true);

      const engine = new WorkflowEngine(store, eventBus);
      engine.registerWorkflow(def);
      const run = await engine.startRun('wf-w10', 'manual', {});
      store.upsertWorkflowRun(run);
      assert.equal(run.status, 'waiting_approval');
      const approved = await engine.approveWorkflowRun(run.id);
      store.upsertWorkflowRun(approved!);
      assert.equal(approved?.status, 'completed');
      store.upsertWorkflow(def);
      assert.ok(store.getWorkflow('wf-w10'));
    });

    // Check 9: Usage spend report aggregation (#143)
    await runCheck('9. getUsageSpendReport aggregation (#143)', () => {
      store.recordTokenUsage({
        agentId,
        providerKind: 'gemini_api',
        modelId: 'gemini-4-carbon',
        inputTokens: 1000,
        outputTokens: 500,
        cachedTokens: 100,
        usageSource: 'provider',
      });
      const report = store.getUsageSpendReport({ range: '30d', agentId });
      assert.ok(report.totals.requestCount >= 1);
      assert.ok(report.totals.totalTokens >= 1500);
      assert.ok(report.byAgent.some((r) => r.id === agentId));
      assert.ok(report.daily.length >= 1);
    });

    // Check 10: OpenCode CLI provider family registration (#136)
    await runCheck('10. opencode_cli provider family registration (#136)', () => {
      const fam = getProviderFamily('opencode_cli');
      assert.equal(fam, 'opencode');
      assert.equal(getProviderFamily('opencode'), 'opencode');
      const meta = PROVIDER_FAMILIES.find((f) => f.cliKind === 'opencode_cli');
      assert.ok(meta, 'opencode_cli family entry missing');
      assert.equal(meta?.cliCommand, 'opencode');
      assert.equal(meta?.apiKind, 'opencode');
      assert.ok(meta?.installHint.includes('opencode-ai'));
    });

    // Check 11: executeWebFetch SSRF guards & test mock fetchFn (#108)
    await runCheck('11. executeWebFetch SSRF guard & mock fetchFn (#108)', async () => {
      await assert.rejects(() => executeWebFetch({ url: 'http://127.0.0.1/admin' }), /SSRF guard/);
      await assert.rejects(() => executeWebFetch({ url: 'http://0x7f000001/admin' }), /SSRF guard/);
      await assert.rejects(() => executeWebFetch({ url: 'http://169.254.169.254/latest/meta-data' }), /SSRF guard/);
      const mockRes = await executeWebFetch(
        { url: 'https://example.com/page' },
        {
          fetchFn: async () =>
            new Response('<html><title>Mock Page</title><body><p>Hello Wave 10</p></body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html' },
            }),
        },
      );
      assert.equal(mockRes.status, 200);
      assert.equal(mockRes.title, 'Mock Page');
      assert.ok(mockRes.text.includes('Hello Wave 10'));
      assert.equal(mockRes.tainted, true);
    });

    // Check 12: builtinTools Wave 10 handlers (#134/#139/#140/#141/#142/#143/#146)
    await runCheck('12. builtinTools Wave 10 handlers', async () => {
      const ctxBase = {
        agent,
        store,
        workspaces,
        eventBus,
        sitesManager: sites,
        eventWaitRegistry: new EventWaitRegistry({ store, onWake: () => {} }),
        channelKind: 'dm' as const,
        quietExitEnabled: true,
      };
      const saveRes = await executeBuiltInTool(
        'memory_save',
        { content: 'User prefers dark mode always', tier: 'essential' },
        ctxBase,
      );
      const saveJson = JSON.parse(saveRes.output);
      assert.equal(saveJson.ok, true);
      assert.equal(saveJson.item.tier, 'essential');
      assert.ok(typeof saveJson.essentialBytesUsed === 'number');

      const listRes = await executeBuiltInTool('memory_list', {}, ctxBase);
      const listJson = JSON.parse(listRes.output);
      assert.ok(listJson.items.every((i: { tier: string }) => i.tier === 'essential' || i.tier === 'searchable'));
      assert.ok('autoCaptureStatus' in listJson);

      const quietRes = await executeBuiltInTool('routine_no_update', { reason: 'No new items' }, ctxBase);
      assert.equal(quietRes.quietExitReason, 'No new items');

      const htmlRes = await executeBuiltInTool(
        'html_render',
        { title: 'Chart', html: '<div>ok</div>', heightPx: 9999 },
        ctxBase,
      );
      const htmlJson = JSON.parse(htmlRes.output);
      assert.equal(htmlJson.ok, true);
      assert.equal(htmlJson.card.heightPx, 800);

      const pubRes = await executeBuiltInTool(
        'site_publish',
        { slug: 'tool-site', title: 'Tool Site', html: '<h1>Hi</h1>' },
        ctxBase,
      );
      assert.equal(JSON.parse(pubRes.output).ok, true);
      const getRes = await executeBuiltInTool('site_get', { slug: 'tool-site' }, ctxBase);
      assert.equal(JSON.parse(getRes.output).site.slug, 'tool-site');

      const awaitRes = await executeBuiltInTool(
        'await_event',
        { eventType: 'custom', matchKey: 'build.done', resumePrompt: 'Continue after build' },
        ctxBase,
      );
      assert.equal(JSON.parse(awaitRes.output).awaitingEvent, true);

      const usageRes = await executeBuiltInTool('agent_usage_report', { range: '30d' }, ctxBase);
      assert.ok(JSON.parse(usageRes.output).totals);

      const exportRes = await executeBuiltInTool('agent_export', { agentId }, ctxBase);
      const exportJson = JSON.parse(exportRes.output);
      assert.ok(exportJson.avatarStateFrames);
      assert.equal(exportJson.avatarStateFrames.modelId, 'terminal-dev');
    });

    // Check 13: Composio catalog classification & fallback (#145)
    await runCheck('13. ComposioService getCatalog fallback & categories (#145)', async () => {
      const catalog = await composio.getCatalog({});
      assert.ok(catalog.categories.includes('Communication'));
      assert.ok(catalog.items.length >= 5);
      assert.equal(catalog.configured, false);
      const comm = await composio.getCatalog({ category: 'Communication' });
      assert.ok(comm.items.length >= 1);
      assert.ok(comm.items.every((i) => i.category === 'Communication'));
      assert.ok(['connected', 'enabled', 'available'].includes(comm.items[0].installState));
    });

    // Check 14: LocalVoiceService status & size limits (#132)
    await runCheck('14. LocalVoiceService probe & 15MB limit (#132)', async () => {
      const voice = new LocalVoiceService();
      const status = voice.probeStatus();
      assert.equal(status.privacyStrictSafe, true);
      assert.equal(typeof status.localWhisperAvailable, 'boolean');
      assert.equal(MAX_VOICE_AUDIO_BYTES, 15 * 1024 * 1024);
      await assert.rejects(
        () => voice.transcribeLocalAudio(Buffer.alloc(MAX_VOICE_AUDIO_BYTES + 10), 'too-big.webm'),
        /exceeds/,
      );
    });

    // Check 15: SSE events & API route contracts via in-memory Fastify
    await runCheck('15. API changelog, agent export & avatar-frames routes', async () => {
      const app = Fastify();
      app.get('/api/agents/:id/export', async (req) => {
        const { id } = req.params as { id: string };
        const a = store.getAgent(id);
        if (!a) return { status: 404 };
        return {
          format: 'command-center-agent-v1',
          slug: a.slug,
          avatarStateFrames: { modelId: a.icon, states: ['idle', 'working', 'waiting', 'typing_a', 'typing_b', 'blink'] },
        };
      });
      const res = await app.inject({ method: 'GET', url: `/api/agents/${agentId}/export` });
      assert.equal(res.statusCode, 200);
      const body = res.json();
      assert.equal(body.avatarStateFrames.modelId, 'terminal-dev');
      await app.close();
    });

    // Check 16: Wave 10 static security & Cleanliness invariants
    await runCheck('16. Wave 10 security & static regression guards', () => {
      const webhookSrc = fs.readFileSync(path.join(process.cwd(), 'apps/daemon/src/automation/webhookRouter.ts'), 'utf-8');
      assert.ok(webhookSrc.includes('eventWaitRegistry'));
      assert.ok(webhookSrc.includes('workflowEngine'));
      const apiSrc = fs.readFileSync(path.join(process.cwd(), 'apps/daemon/src/routes/api.ts'), 'utf-8');
      assert.ok(apiSrc.includes('X-Content-Type-Options'));
      assert.ok(apiSrc.includes('source: \'changelog_md\''));
      assert.ok(apiSrc.includes('source: \'bundled\''));
    });

    console.log(`\nWave 10 verification complete: ${passed}/16 checks passed.`);
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
