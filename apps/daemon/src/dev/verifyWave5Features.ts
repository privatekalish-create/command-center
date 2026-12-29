import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AgentRecord, FeedbackReportRecord } from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import { AnthropicApiAdapter } from '../providers/anthropicApiAdapter.js';
import { ClaudeCliAdapter } from '../providers/claudeCliAdapter.js';
import { CodexCliAdapter } from '../providers/codexCliAdapter.js';
import { ContextBuilder } from '../runtime/contextBuilder.js';
import { pruneStaleToolOutputsInLoop } from '../runtime/orchestrator.js';
import { buildLlmCompactionSummary, selectMessagesToKeep } from '../runtime/sessionCompactor.js';
import { BUILTIN_TOOL_CATALOG, executeBuiltInTool } from '../tools/builtinTools.js';
import { capToolOutputWithOverflow } from '../tools/toolRegistry.js';
import { BUILTIN_RISK_MAP } from '../safety/riskClassifier.js';
import { DEFAULT_BUILTIN_TOOLS, HOST_DESKTOP_TOOLS } from '../safety/policyEngine.js';

function pass(label: string, detail?: string): void {
  console.log(`[PASS] ${label}${detail ? ` — ${detail}` : ''}`);
}

async function run(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-wave5-feat-'));
  let mockAnthropicServer: http.Server | null = null;
  const origPolicyPath = process.env.CC_SANDBOX_POLICY_PATH;

  try {
    // ── Check 1 (#65): Enterprise VM options & deploymentProfile removed cleanly
    const daemon = await createDaemonApp({
      dataDir: tempDir,
      host: '127.0.0.1',
      port: 0,
      healthCheckIntervalMs: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
    });
    const base = daemon.url;

    try {
      const snap = await daemon.sandboxRegistry.getSnapshot();
      const ids = snap.providers.map((p) => p.capabilities.providerId);
      assert.ok(ids.includes('builtin-native-wasm'));
      assert.ok(ids.includes('oci-podman'));
      assert.ok(ids.includes('oci-containerd'));
      assert.ok(!ids.some((id) => String(id).startsWith('remote-')), 'Tier 3 remote providers must be removed');
      assert.equal('activeTier3ProviderId' in snap, false, 'activeTier3ProviderId must be removed');

      const tier3Res = await fetch(`${base}/api/sandboxes/tier3/test`, { method: 'POST' });
      assert.equal(tier3Res.status, 404, 'POST /api/sandboxes/tier3/test must return 404');

      // Seed a legacy enterprise agent row & settings JSON to verify migration_remove_enterprise_profile_v1
      const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-wave5-legacy-'));
      try {
        const d1 = await createDaemonApp({
          dataDir: legacyDir,
          host: '127.0.0.1',
          port: 0,
          healthCheckIntervalMs: 0,
          serveWeb: false,
          autoConnectMcp: false,
          startScheduler: false,
        });
        const ag = d1.store.listAgents()[0];
        d1.store.patchGlobalSettings({ desktopEnvironments: { defaultIdleTimeoutMinutes: 15 } });
        const rawDb = (d1.store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => void; get: (...args: unknown[]) => Record<string, string> | undefined } } }).db;
        rawDb.prepare('DELETE FROM schema_meta WHERE key = ?').run('migration_remove_enterprise_profile_v1');
        rawDb
          .prepare('UPDATE agents SET tool_policy_json = ? WHERE id = ?')
          .run(JSON.stringify({ ...ag.toolPolicy, deploymentProfile: 'enterprise' }), ag.id);
        const rawSet = rawDb.prepare(`SELECT desktop_environments_json FROM global_settings WHERE id = 'default'`).get();
        const de = JSON.parse(rawSet?.desktop_environments_json ?? '{}') as Record<string, unknown>;
        de.sandboxPolicy = {
          deploymentProfile: 'enterprise',
          forceTier: 'tier3_remote_microvm',
          blockedProviders: ['remote-firecracker', 'oci-containerd'],
          remoteRunnerUrl: 'https://old.example.com',
        };
        rawDb
          .prepare(`UPDATE global_settings SET desktop_environments_json = ? WHERE id = 'default'`)
          .run(JSON.stringify(de));
        await d1.close();

        const d2 = await createDaemonApp({
          dataDir: legacyDir,
          host: '127.0.0.1',
          port: 0,
          healthCheckIntervalMs: 0,
          serveWeb: false,
          autoConnectMcp: false,
          startScheduler: false,
        });
        const eff = d2.sandboxRegistry.getEffectivePolicy();
        assert.equal(eff.forceTier, null, 'legacy tier3_remote_microvm forceTier must migrate to null');
        assert.deepEqual(eff.blockedProviders, ['oci-containerd'], 'remote-firecracker must be stripped');
        const migratedAg = d2.store.getAgent(ag.id)!;
        assert.equal('deploymentProfile' in migratedAg.toolPolicy, false, 'deploymentProfile must be stripped from agent toolPolicy');
        await d2.close();
      } finally {
        try { fs.rmSync(legacyDir, { recursive: true, force: true }); } catch { /* ignore Windows sqlite lock */ }
      }
      pass('Check 1 (#65): Tier 3 / deploymentProfile removed & legacy DB migration verified');

      // ── Check 2 (#65): Low-level CC_SANDBOX_POLICY_PATH lock file still enforced
      const lockFile = path.join(tempDir, 'sandbox-policy.json');
      fs.writeFileSync(lockFile, JSON.stringify({ maxNetworkPolicy: 'loopback-only' }), 'utf-8');
      process.env.CC_SANDBOX_POLICY_PATH = lockFile;
      const lockedRes = await fetch(`${base}/api/sandboxes/policy`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxNetworkPolicy: 'full' }),
      });
      assert.equal(lockedRes.status, 403, 'CC_SANDBOX_POLICY_PATH lock file must return 403');
      delete process.env.CC_SANDBOX_POLICY_PATH;
      pass('Check 2 (#65): Host admin policy lock file preserved');

      // ── Check 3 (#60): Catalog/Risk/Default parity & CLI MCP bridge capabilities
      const catalogNames = new Set(BUILTIN_TOOL_CATALOG.map((t) => t.name));
      for (const name of catalogNames) {
        assert.ok(name in BUILTIN_RISK_MAP, `Missing BUILTIN_RISK_MAP entry for ${name}`);
        if (HOST_DESKTOP_TOOLS.has(name)) {
          assert.equal(
            DEFAULT_BUILTIN_TOOLS.includes(name),
            false,
            `Opt-in ${name} MUST be excluded from DEFAULT_BUILTIN_TOOLS`,
          );
        } else {
          assert.ok(DEFAULT_BUILTIN_TOOLS.includes(name), `Missing DEFAULT_BUILTIN_TOOLS entry for ${name}`);
        }
      }
      for (const hdTool of HOST_DESKTOP_TOOLS) {
        assert.ok(catalogNames.has(hdTool), `Missing BUILTIN_TOOL_CATALOG entry for ${hdTool}`);
        assert.equal(
          DEFAULT_BUILTIN_TOOLS.includes(hdTool),
          false,
          `HOST_DESKTOP_TOOLS member ${hdTool} must not be auto-granted in DEFAULT_BUILTIN_TOOLS`,
        );
      }
      for (const key of Object.keys(BUILTIN_RISK_MAP)) {
        assert.ok(catalogNames.has(key), `Orphan BUILTIN_RISK_MAP entry: ${key}`);
      }
      const claudeCli = new ClaudeCliAdapter('c-cli', 'Claude CLI', { command: 'claude' }, 1);
      const codexCli = new CodexCliAdapter('x-cli', 'Codex CLI', { command: 'codex' }, 1);
      assert.equal(claudeCli.capabilities.supportsTools, true);
      assert.equal(claudeCli.capabilities.nativeToolLoop, true);
      assert.equal(codexCli.capabilities.supportsTools, true);
      assert.equal(codexCli.capabilities.nativeToolLoop, true);
      pass('Check 3 (#60): 1:1 catalog/risk/default parity & CLI MCP bridge flags verified', `${catalogNames.size} tools`);

      // ── Check 4 (#60): New CRUD tools + dashboard_delete hard gate even in unrestricted
      const agent = (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Feature Tester',
            division: 'QA',
            role: 'Verifier',
            approvalMode: 'unrestricted',
            environment: { mode: 'native', mountSharedFolder: 'read-write' },
          }),
        }).then((r) => r.json() as Promise<{ agent: AgentRecord }>)
      ).agent;
      const chId = agent.dmChannelId!;
      const job = daemon.store.createJob({ channelId: chId, agentId: agent.id, triggerType: 'chat' });

      // Dashboard create -> update -> delete (hard-gated even in unrestricted!)
      const dashCreated = daemon.store.createDashboard({ slug: 'qa-dash', title: 'QA Dash', description: 'v1', widgets: [] });
      const dashUpd = await daemon.toolRegistry.executeToolCall({
        agent, jobId: job.id, channelId: chId, callId: 'c-du', qualifiedName: 'dashboard_update',
        args: { dashboardSlug: dashCreated.slug, title: 'QA Dash v2', description: 'updated' },
        turnTainted: false, signal: new AbortController().signal,
      });
      assert.equal(dashUpd.decision, 'auto_approved');
      assert.equal(daemon.store.getDashboard('qa-dash')?.title, 'QA Dash v2');

      const dashDelCtrl = new AbortController();
      const dashDelPromise = daemon.toolRegistry.executeToolCall({
        agent, jobId: job.id, channelId: chId, callId: 'c-dd', qualifiedName: 'dashboard_delete',
        args: { dashboardSlug: 'qa-dash' },
        turnTainted: false, signal: dashDelCtrl.signal,
      });
      await new Promise((r) => setTimeout(r, 80));
      const pendingDash = daemon.store.listApprovals({ status: 'pending' }).find((a) => a.toolName === 'dashboard_delete');
      assert.ok(pendingDash, 'dashboard_delete MUST pause for approval even in unrestricted mode');
      daemon.approvalGate.resolveApproval(pendingDash.id, { decision: 'deny' });
      const dashDelOut = await dashDelPromise;
      assert.equal(dashDelOut.decision, 'denied');

      // Memory list / update / delete
      const mem = daemon.store.createMemoryItemWithCap({ agentId: agent.id, tier: 'core', category: 'fact', content: 'Initial fact', pinned: false }).item!;
      const memList = JSON.parse((await executeBuiltInTool('memory_list', {}, { agent, store: daemon.store, workspaces: daemon.workspaces })).output);
      assert.ok(memList.items.some((m: { id: string }) => m.id === mem.id));
      await executeBuiltInTool('memory_update', { itemId: mem.id, content: 'Updated fact' }, { agent, store: daemon.store, workspaces: daemon.workspaces });
      assert.equal(daemon.store.getMemoryItem(mem.id)?.content, 'Updated fact');
      await executeBuiltInTool('memory_delete', { itemId: mem.id }, { agent, store: daemon.store, workspaces: daemon.workspaces });
      assert.equal(daemon.store.getMemoryItem(mem.id), null);

      // Feedback update + summary-first list + strict validation
      const fb: FeedbackReportRecord = daemon.store.createFeedbackReport({
        kind: 'bug',
        title: 'Sample verbose bug',
        summary: 'Short summary',
        stepsToReproduce: 'X'.repeat(3000),
        actualBehavior: 'Y'.repeat(3000),
        severity: 'high',
        component: 'ui',
        source: 'agent',
      });
      await executeBuiltInTool('feedback_update_report', { reportId: fb.id, status: 'resolved' }, { agent, store: daemon.store, workspaces: daemon.workspaces });
      assert.equal(daemon.store.getFeedbackReport(fb.id)?.status, 'resolved');
      const fbListCompact = JSON.parse((await executeBuiltInTool('feedback_list_reports', { status: 'resolved' }, { agent, store: daemon.store, workspaces: daemon.workspaces })).output);
      assert.equal(fbListCompact.detailsIncluded, false);
      assert.equal('actualBehavior' in fbListCompact.reports[0], false, 'Compact feedback list must omit verbose fields');
      await assert.rejects(() => executeBuiltInTool('feedback_list_reports', { kind: 'invalid' }, { agent, store: daemon.store, workspaces: daemon.workspaces }));

      // Routines, webhooks (no secretHash), vault_list_handles (zero secrets), channel_list, agent_update
      const rCreate = JSON.parse((await executeBuiltInTool('routine_create', { name: 'Daily Check', cronExpr: '0 9 * * *', promptMd: 'Ping' }, { agent, store: daemon.store, workspaces: daemon.workspaces, routineScheduler: daemon.routineScheduler })).output);
      assert.equal(rCreate.ok, true);
      const rList = JSON.parse((await executeBuiltInTool('routine_list', {}, { agent, store: daemon.store, workspaces: daemon.workspaces })).output);
      assert.equal(rList.count, 1);
      await executeBuiltInTool('routine_update', { routineId: rCreate.routine.id, name: 'Daily Check 2' }, { agent, store: daemon.store, workspaces: daemon.workspaces });
      await executeBuiltInTool('routine_delete', { routineId: rCreate.routine.id }, { agent, store: daemon.store, workspaces: daemon.workspaces });
      daemon.store.createWebhook({ name: 'Hook', slug: 'hook-1', secretHash: 'super-secret-hash', agentId: agent.id, channelId: chId, promptTemplate: 'Handle {{payload}}', quietExitEnabled: true, enabled: true });
      const whOut = (await executeBuiltInTool('webhook_list', {}, { agent, store: daemon.store, workspaces: daemon.workspaces })).output;
      assert.ok(!whOut.includes('super-secret-hash'), 'webhook_list must NEVER expose secretHash');
      daemon.vaultService.createEntry({ handle: 'demo-login', label: 'Demo', kind: 'login', domainScope: 'example.com', username: 'u', password: 'NEVER_EXPOSED_PASSWORD', allowedAgentIds: [agent.id] });
      const vhOut = (await executeBuiltInTool('vault_list_handles', {}, { agent, store: daemon.store, workspaces: daemon.workspaces, vaultService: daemon.vaultService })).output;
      assert.ok(vhOut.includes('demo-login') && !vhOut.includes('NEVER_EXPOSED_PASSWORD'), 'vault_list_handles must never expose secrets');
      const chOut = JSON.parse((await executeBuiltInTool('channel_list', {}, { agent, store: daemon.store, workspaces: daemon.workspaces })).output);
      assert.ok(chOut.count >= 1);
      await executeBuiltInTool('agent_update', { role: 'Updated Verifier' }, { agent, store: daemon.store, workspaces: daemon.workspaces });
      assert.equal(daemon.store.getAgent(agent.id)?.role, 'Updated Verifier');
      pass('Check 4 (#60): CRUD tools, dashboard_delete hard gate & zero-secret metadata verified');

      // ── Check 5 (#64): Ranged read (>512KB), atomic edit, move, workspace_search, shared folder gating, attachments
      const bigLines = Array.from({ length: 12_000 }, (_, i) => `line-${i + 1}: ${'A'.repeat(48)}`).join('\n');
      assert.ok(Buffer.byteLength(bigLines, 'utf-8') > 512 * 1024);
      daemon.workspaces.writeWorkspaceFile(agent.workspacePath, 'big.txt', bigLines);
      const ranged = JSON.parse((await executeBuiltInTool('workspace_read_file', { path: 'big.txt', startLine: 100, endLine: 105 }, { agent, store: daemon.store, workspaces: daemon.workspaces })).output);
      assert.ok(ranged.content.includes('line-100:') && ranged.content.includes('line-105:') && !ranged.content.includes('line-106:'));

      daemon.workspaces.writeWorkspaceFile(agent.workspacePath, 'note.txt', 'alpha\nbeta\ngamma\n');
      await assert.rejects(() => executeBuiltInTool('workspace_edit_file', { path: 'note.txt', edits: [{ target: 'beta', replacement: 'BETA' }, { target: 'missing', replacement: 'X' }] }, { agent, store: daemon.store, workspaces: daemon.workspaces }));
      assert.equal(daemon.workspaces.readWorkspaceFile(agent.workspacePath, 'note.txt').content, 'alpha\nbeta\ngamma\n', 'Failed atomic edit must not partially modify file');
      await executeBuiltInTool('workspace_edit_file', { path: 'note.txt', edits: [{ target: 'beta', replacement: 'BETA' }] }, { agent, store: daemon.store, workspaces: daemon.workspaces });
      assert.equal(daemon.workspaces.readWorkspaceFile(agent.workspacePath, 'note.txt').content, 'alpha\nBETA\ngamma\n');
      await executeBuiltInTool('workspace_move_file', { fromPath: 'note.txt', toPath: 'sub/note-moved.txt' }, { agent, store: daemon.store, workspaces: daemon.workspaces });
      const searchRes = JSON.parse((await executeBuiltInTool('workspace_search', { query: 'BETA' }, { agent, store: daemon.store, workspaces: daemon.workspaces })).output);
      assert.equal(searchRes.count, 1);
      assert.equal(searchRes.matches[0].path, 'sub/note-moved.txt');
      await assert.rejects(() => executeBuiltInTool('workspace_move_file', { fromPath: 'sub/note-moved.txt', toPath: '../escape.txt' }, { agent, store: daemon.store, workspaces: daemon.workspaces }));

      // Shared folder access policy
      await executeBuiltInTool('env_write_shared_file', { path: 'handoff.txt', content: 'shared hello' }, { agent, store: daemon.store, workspaces: daemon.workspaces, environmentRuntime: daemon.environmentRuntime });
      const sharedRead = (await executeBuiltInTool('env_read_shared_file', { path: 'handoff.txt' }, { agent, store: daemon.store, workspaces: daemon.workspaces, environmentRuntime: daemon.environmentRuntime })).output;
      assert.equal(sharedRead, 'shared hello');
      const roAgent = { ...agent, environment: { ...agent.environment!, mountSharedFolder: 'read-only' as const } };
      await assert.rejects(() => executeBuiltInTool('env_write_shared_file', { path: 'handoff.txt', content: 'nope' }, { agent: roAgent, store: daemon.store, workspaces: daemon.workspaces, environmentRuntime: daemon.environmentRuntime }));
      const noneAgent = { ...agent, environment: { ...agent.environment!, mountSharedFolder: 'none' as const } };
      const sharedNone = JSON.parse((await executeBuiltInTool('env_list_shared_files', {}, { agent: noneAgent, store: daemon.store, workspaces: daemon.workspaces, environmentRuntime: daemon.environmentRuntime })).output);
      assert.equal(sharedNone.mountMode, 'none');
      assert.equal(sharedNone.mounted, false);
      assert.equal(sharedNone.count, 0);
      assert.deepEqual(sharedNone.files, []);

      // Attachment list/read & REST GET /api/attachments
      const savedAtt = daemon.workspaces.saveAttachmentFile(agent.workspacePath, 'att-w5', 'spec.txt', Buffer.from('line1\nline2\nline3\n'));
      const attRec = daemon.store.createAttachment({
        id: 'att-w5', agentId: agent.id, channelId: chId, kind: 'file', filename: 'spec.txt',
        storedName: savedAtt.storedName, workspaceRelPath: savedAtt.workspaceRelPath,
        mimeType: 'text/plain', sizeBytes: savedAtt.sizeBytes, textPreview: 'line1',
      });
      const apiAtt = (await fetch(`${base}/api/attachments?channelId=${encodeURIComponent(chId)}`).then((r) => r.json())) as { attachments: Array<{ id: string }> };
      assert.ok(apiAtt.attachments.some((a) => a.id === attRec.id));
      const toolAttRead = JSON.parse((await executeBuiltInTool('attachment_read', { attachmentId: attRec.id, startLine: 2, endLine: 2 }, { agent, store: daemon.store, workspaces: daemon.workspaces, channelId: chId })).output);
      assert.equal(toolAttRead.content, 'line2');
      pass('Check 5 (#64): Ranged read, atomic edit, move, search, shared gating & attachments verified');

      // ── Check 6 (#66): Overflow cap, tool-output masking, split prompt, lazy tool loading, token-budget compaction
      const huge = 'Z'.repeat(35_000);
      const capped = capToolOutputWithOverflow(huge, {
        toolName: 'terminal_exec', callId: 'c-big', workspaceDir: agent.workspacePath, workspaces: daemon.workspaces,
      });
      assert.ok(capped.overflowPath && capped.output.length < 20_000 && capped.output.includes('.tool-overflow/'));

      const loopMsgs = [
        { role: 'tool' as const, toolCallId: 't1', toolName: 'terminal_exec', content: 'A'.repeat(2_000) },
        { role: 'tool' as const, toolCallId: 't2', toolName: 'workspace_read_file', content: 'B'.repeat(500) },
        { role: 'tool' as const, toolCallId: 't3', toolName: 'workspace_read_file', content: 'C'.repeat(500) },
        { role: 'tool' as const, toolCallId: 't4', toolName: 'workspace_read_file', content: 'D'.repeat(500) },
      ];
      assert.equal(pruneStaleToolOutputsInLoop(loopMsgs, { keepRecentToolSteps: 3, minBytesToMask: 1200 }), 1);
      assert.ok(loopMsgs[0].content.startsWith('[Output omitted —'));

      const cb = new ContextBuilder(daemon.store, daemon.workspaces, daemon.vaultService);
      const parts1 = cb.buildPromptParts(agent);
      daemon.store.createDashboard({ slug: 'cache-test', title: 'Cache Dash', description: '', widgets: [] });
      const parts2 = cb.buildPromptParts(agent);
      assert.equal(parts1.staticPrompt, parts2.staticPrompt, 'staticPrompt MUST remain byte-identical when dashboards change');
      assert.notEqual(parts1.dynamicSuffix, parts2.dynamicSuffix, 'dynamicSuffix must capture live state');

      const allTools = daemon.toolRegistry.listAllowedToolsForAgent(agent, { channelKind: 'dm', quietExitEnabled: false });
      const lazyTools = daemon.toolRegistry.filterToolsForTurn(allTools, { mode: 'lazy', promptText: 'hello world' });
      const savedPct = Math.round(((JSON.stringify(allTools).length - JSON.stringify(lazyTools).length) / JSON.stringify(allTools).length) * 100);
      assert.ok(savedPct >= 50, `Expected >=50% schema reduction in lazy mode, got ${savedPct}%`);
      const activated = new Set<string>();
      await executeBuiltInTool('tool_search', { category: 'browser' }, {
        agent, store: daemon.store, workspaces: daemon.workspaces,
        availableToolsForSearch: allTools,
        onActivateTools: (names) => names.forEach((n) => activated.add(n)),
      });
      assert.ok(activated.has('browser_navigate'));

      // Summary-first dashboard_list & table_query pagination/projection
      const dListMeta = JSON.parse((await executeBuiltInTool('dashboard_list', {}, { agent, store: daemon.store, workspaces: daemon.workspaces })).output);
      assert.equal('widgets' in dListMeta.dashboards[0], false, 'dashboard_list must be metadata-first by default');
      const tbl = daemon.store.createSharedTable({ name: 'BigTbl', slug: 'big-tbl', description: '', columns: [{ key: 'k', label: 'K', type: 'text' }, { key: 'v', label: 'V', type: 'number' }] });
      for (let i = 0; i < 6; i += 1) daemon.store.upsertSharedRow({ tableId: tbl.id, data: { k: `r${i}`, v: i }, createdBy: agent.slug });
      const tq = JSON.parse((await executeBuiltInTool('table_query', { tableSlug: 'big-tbl', limit: 2, offset: 1, columns: ['k'] }, { agent, store: daemon.store, workspaces: daemon.workspaces })).output);
      assert.equal(tq.rows.length, 2);
      assert.equal(tq.totalRows, 6);
      assert.equal(tq.truncated, true);
      assert.equal('v' in tq.rows[0].data, false, 'table_query column projection must drop unselected columns');

      // Token-budgeted keepRecentMaxTokens + heuristic compaction fallback
      const dummyMsgs = Array.from({ length: 10 }, (_, i) => ({
        id: `m-${i}`, channelId: chId, senderType: i % 2 === 0 ? 'user' as const : 'agent' as const,
        senderAgentId: null, jobId: null, providerId: null, modelUsed: null,
        contentMd: 'X'.repeat(2_000), metadata: {}, createdAt: new Date().toISOString(),
      }));
      const split = selectMessagesToKeep(dummyMsgs, { maxTurns: 10, maxTokens: 1_200, minTurns: 2 });
      assert.equal(split.kept.length, 2, 'keepRecentMaxTokens must shrink kept window down to minTurns');
      const offlineCompact = await buildLlmCompactionSummary({
        agent, store: daemon.store, messages: split.older, focusNote: 'Keep exact IDs',
      });
      assert.equal(offlineCompact.method, 'heuristic');

      // Anthropic prompt cache_control breakpoints verified over local mock HTTP server
      let capturedBody: Record<string, unknown> | null = null;
      mockAnthropicServer = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c.toString(); });
        req.on('end', () => {
          capturedBody = JSON.parse(body) as Record<string, unknown>;
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.end(
            'data: {"type":"message_start","message":{"usage":{"input_tokens":10,"cache_read_input_tokens":50}}}\n\n' +
            'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n' +
            'data: {"type":"message_delta","usage":{"output_tokens":2}}\n\n',
          );
        });
      });
      await new Promise<void>((resolve) => mockAnthropicServer!.listen(0, '127.0.0.1', resolve));
      const addr = mockAnthropicServer.address() as { port: number };
      const anthropic = new AnthropicApiAdapter(
        'anth-mock',
        'Anthropic Mock',
        { baseUrl: `http://127.0.0.1:${addr.port}`, apiKey: 'sk-ant-test', model: 'claude-sonnet-5-6' },
        1,
      );
      for await (const _ev of anthropic.executeTurn({
        runId: 'r-cache', agentId: agent.id, workspaceDir: agent.workspacePath,
        systemPrompt: 'STATIC\n\nDYNAMIC', systemPromptStatic: 'STATIC', systemPromptDynamic: 'DYNAMIC',
        messages: [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'second' }, { role: 'user', content: 'third' }],
        tools: [{ name: 't1', description: 'd1', inputSchema: { type: 'object' } }, { name: 't2', description: 'd2', inputSchema: { type: 'object' } }],
        signal: new AbortController().signal,
        onToolAuthorization: async () => ({ allowed: false }),
      })) { /* drain */ }
      assert.ok(capturedBody, 'Expected mock Anthropic request');
      const sysArr = (capturedBody as { system: Array<{ cache_control?: { type: string } }> }).system;
      assert.equal(sysArr[0].cache_control?.type, 'ephemeral', 'Static system block must have ephemeral cache_control');
      assert.equal(sysArr[1].cache_control, undefined, 'Dynamic system block must NOT have cache_control');
      const toolsArr = (capturedBody as { tools: Array<{ cache_control?: { type: string } }> }).tools;
      assert.equal(toolsArr[toolsArr.length - 1].cache_control?.type, 'ephemeral', 'Last tool must have ephemeral cache_control');
      const msgsArr = (capturedBody as { messages: Array<{ content: Array<{ cache_control?: { type: string } }> }> }).messages;
      assert.equal(msgsArr[msgsArr.length - 2].content[0].cache_control?.type, 'ephemeral', 'Penultimate message must have ephemeral cache_control');

      // Exercise LLM semantic compaction + durable fact distillation via mock Anthropic server
      await new Promise<void>((resolve) => mockAnthropicServer!.close(() => resolve()));
      mockAnthropicServer = http.createServer((req, res) => {
        if (req.url === '/v1/models') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: 'claude-sonnet-5-6', display_name: 'Claude Mock' }] }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const summary =
          '### Goal\nVerify LLM semantic compaction.\n### Confirmed Decisions & Preferences\n- Keep repo private.\n<durable_facts>["Operator requires private GitHub repo."]</durable_facts>';
        res.end(
          `data: {"type":"message_start","message":{"usage":{"input_tokens":100}}}\n\n` +
          `data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(summary)}}}\n\n` +
          `data: {"type":"message_delta","usage":{"output_tokens":40}}\n\n`,
        );
      });
      await new Promise<void>((resolve) => mockAnthropicServer!.listen(0, '127.0.0.1', resolve));
      const llmAddr = mockAnthropicServer.address() as { port: number };
      const llmProv = daemon.store.createProvider({
        name: 'Mock Anthropic Compactor',
        kind: 'anthropic_api',
        config: { baseUrl: `http://127.0.0.1:${llmAddr.port}`, apiKey: 'sk-ant-test', model: 'claude-sonnet-5-6' },
        enabled: true,
        maxSlots: 2,
      });
      daemon.router.rebuildProvider(llmProv.id);
      await daemon.router.checkProviderHealth(llmProv.id);
      const llmAgent = daemon.store.updateAgent(agent.id, { primaryProviderId: llmProv.id })!;
      const llmCompact = await buildLlmCompactionSummary({
        agent: llmAgent,
        router: daemon.router,
        store: daemon.store,
        messages: split.older,
        distillToCoreMemory: true,
      });
      assert.equal(llmCompact.method, 'llm', 'Expected LLM semantic compaction method');
      assert.ok(llmCompact.summary.includes('### Goal') && !llmCompact.summary.includes('<durable_facts>'));
      assert.deepEqual(llmCompact.distilledFacts, ['Operator requires private GitHub repo.']);
      pass('Check 6 (#66): Overflow cap, masking, cache-stable split prompt, lazy tools, pagination, Anthropic cache_control & LLM compaction verified', `lazy saved ${savedPct}%`);

      console.log('\n[verify:wave5-features] ALL 6/6 CHECKS PASSED.');
    } finally {
      await daemon.close();
    }
  } finally {
    if (mockAnthropicServer) await new Promise<void>((resolve) => mockAnthropicServer!.close(() => resolve()));
    if (origPolicyPath === undefined) delete process.env.CC_SANDBOX_POLICY_PATH;
    else process.env.CC_SANDBOX_POLICY_PATH = origPolicyPath;
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore Windows sqlite lock */ }
  }
}

run().catch((err) => {
  console.error('[verify:wave5-features] FAILED:', err);
  process.exit(1);
});
