import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CommandCenterStore } from '../db/database.js';
import {
  isSafePodmanSocketFile,
  PodmanEngineClient,
} from '../env/podmanEngineClient.js';
import { createDaemonApp } from '../index.js';
import { provisionAgent } from '../runtime/agentProvisioner.js';
import { ContextBuilder } from '../runtime/contextBuilder.js';
import { buildAttributedHistoryMessages } from '../runtime/orchestrator.js';
import { normalizeAgentToolPolicy } from '../safety/policyEngine.js';
import { executeBuiltInTool } from '../tools/builtinTools.js';

function pass(name: string, detail?: string): void {
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function postJsonRpc(
  endpointUrl: string,
  token: string,
  body: Record<string, unknown>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(endpointUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-wave4-verify-'));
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
    const provA = provisionAgent(
      {
        name: 'Alpha Agent',
        slug: 'alpha-agent',
        division: 'Operations',
        role: 'Coordinator',
        icon: 'strategy-map',
      },
      { store: daemon.store, workspaces: daemon.workspaces },
    );
    const provB = provisionAgent(
      {
        name: 'Beta Specialist',
        slug: 'beta-specialist',
        division: 'Engineering',
        role: 'QA Specialist',
        icon: 'code-editor',
        maxToolSteps: 40,
      },
      { store: daemon.store, workspaces: daemon.workspaces },
    );
    const agentA = provA.agent;
    const agentB = provB.agent;

    // ── Check 1: #44 Strict appearance preset validation + legacy recovery ─
    await assert.rejects(
      () =>
        executeBuiltInTool(
          'ui_update_appearance',
          { accentPreset: 'does-not-exist' },
          { agent: agentA, store: daemon.store, workspaces: daemon.workspaces },
        ),
      /Invalid accentPreset/i,
    );
    await assert.rejects(
      () =>
        executeBuiltInTool(
          'ui_update_appearance',
          { backgroundPresetId: 'nonexistent-preset' },
          { agent: agentA, store: daemon.store, workspaces: daemon.workspaces },
        ),
      /Invalid backgroundPresetId/i,
    );
    await assert.rejects(
      () =>
        executeBuiltInTool(
          'ui_update_appearance',
          { backgroundSource: 'invalid-source' },
          { agent: agentA, store: daemon.store, workspaces: daemon.workspaces },
        ),
      /Invalid backgroundSource/i,
    );
    const validUi = await executeBuiltInTool(
      'ui_update_appearance',
      { accentPreset: 'emerald', backgroundPresetId: 'dot-matrix', backgroundSource: 'preset' },
      { agent: agentA, store: daemon.store, workspaces: daemon.workspaces },
    );
    assert.equal(JSON.parse(validUi.output).ok, true);
    assert.equal(daemon.store.getGlobalSettings().appearance.accentPreset, 'emerald');
    assert.equal(daemon.store.getGlobalSettings().appearance.backgroundPresetId, 'dot-matrix');

    // Legacy DB recovery: invalid persisted preset strings recover safely without throwing
    const legacyDbPath = path.join(tempDir, 'legacy-check.db');
    const legacyStore = new CommandCenterStore(legacyDbPath);
    try {
      const rawDb = new DatabaseSync(legacyDbPath);
      rawDb
        .prepare(
          `INSERT INTO global_settings (
            id, appearance_json, context_memory_json, providers_json, composio_json,
            skills_json, security_json, notifications_backup_json, desktop_environments_json, advanced_json, updated_at
          ) VALUES ('default', ?, '{}', '{}', '{}', '{}', '{}', '{}', '{}', '{}', ?)
          ON CONFLICT(id) DO UPDATE SET appearance_json = excluded.appearance_json`,
        )
        .run(
          JSON.stringify({ accentPreset: 'bogus-legacy', backgroundPresetId: 'legacy-unknown' }),
          new Date().toISOString(),
        );
      rawDb.close();
      const recovered = legacyStore.getGlobalSettings();
      assert.equal(recovered.appearance.accentPreset, 'slate-blue');
      assert.equal(recovered.appearance.backgroundPresetId, 'subtle-grid');
    } finally {
      legacyStore.close();
    }
    pass('Check 1 (#44 Appearance Preset Validation)', 'invalid enums rejected; legacy DB recovered cleanly');

    // ── Check 2: #45 maxToolSteps default 20, ceiling 100 & migration ──────
    assert.equal(agentA.toolPolicy.maxToolSteps, 20);
    assert.equal(agentB.toolPolicy.maxToolSteps, 40);
    assert.equal(normalizeAgentToolPolicy({ maxToolSteps: 100 }).maxToolSteps, 100);
    assert.equal(normalizeAgentToolPolicy({ maxToolSteps: 150 }).maxToolSteps, 100);
    assert.throws(() =>
      provisionAgent(
        { name: 'Too High', slug: 'too-high', maxToolSteps: 101 },
        { store: daemon.store, workspaces: daemon.workspaces },
      ),
    );
    const migDbPath = path.join(tempDir, 'mig-steps.db');
    const preMig = new CommandCenterStore(migDbPath);
    const preA = preMig.createAgent({
      slug: 'old-default',
      name: 'Old Default',
      division: 'Ops',
      role: 'Tester',
      icon: 'terminal-dev',
      workspacePath: path.join(tempDir, 'old-default'),
      primaryProviderId: null,
      fallbackProviderId: null,
      modelOverride: null,
      privacyStrict: false,
      toolPolicy: { allowedBuiltInTools: ['workspace_list_files'], maxToolSteps: 8 },
    });
    const preCustom = preMig.createAgent({
      slug: 'old-custom',
      name: 'Old Custom',
      division: 'Ops',
      role: 'Tester',
      icon: 'terminal-dev',
      workspacePath: path.join(tempDir, 'old-custom'),
      primaryProviderId: null,
      fallbackProviderId: null,
      modelOverride: null,
      privacyStrict: false,
      toolPolicy: { allowedBuiltInTools: ['workspace_list_files'], maxToolSteps: 32 },
    });
    preMig.close();
    // Re-run migration by clearing schema_meta marker
    const rawMig = new DatabaseSync(migDbPath);
    rawMig.prepare(`DELETE FROM schema_meta WHERE key = 'migration_max_tool_steps_default_v1'`).run();
    rawMig.close();
    const postMig = new CommandCenterStore(migDbPath);
    try {
      assert.equal(postMig.getAgent(preA.id)?.toolPolicy.maxToolSteps, 20);
      assert.equal(postMig.getAgent(preCustom.id)?.toolPolicy.maxToolSteps, 32);
    } finally {
      postMig.close();
    }
    pass('Check 2 (#45 maxToolSteps Ceiling & Migration)', 'default=20, max=100, legacy 8→20, custom=32 preserved');

    // ── Check 3: #46 Podman Windows split-brain & stale api.sock recovery ──
    const fakeTmp = path.join(tempDir, 'fake-tmp');
    const fakePodmanDir = path.join(fakeTmp, 'podman');
    fs.mkdirSync(fakePodmanDir, { recursive: true });
    const fakeSock = path.join(fakePodmanDir, 'podman-machine-default-api.sock');
    fs.writeFileSync(fakeSock, '');

    assert.equal(isSafePodmanSocketFile(fakeSock, fakeTmp), true);
    assert.equal(isSafePodmanSocketFile(path.join(tempDir, 'important.txt'), fakeTmp), false);
    assert.equal(isSafePodmanSocketFile(path.join(fakeTmp, 'unrelated.sock'), fakeTmp), false);

    const calls: string[] = [];
    let sockExists = true;
    const mockPodman = new PodmanEngineClient('//./pipe/podman-machine-default', {
      platform: 'win32',
      resolveBinary: () => 'C:\\Program Files\\RedHat\\Podman\\podman.exe',
      tmpdir: () => fakeTmp,
      isWinSshProxyRunning: () => false,
      fileExists: (p) => (p === fakeSock ? sockExists : false),
      unlinkFile: (p) => {
        assert.equal(p, fakeSock);
        sockExists = false;
      },
      refreshEndpoint: () => {},
      runCommand: async (_bin, args) => {
        calls.push(args.join(' '));
        if (args[0] === 'machine' && args[1] === 'list') {
          return {
            status: 0,
            stdout: JSON.stringify([
              { Name: 'podman-machine-default*', Running: true, Default: true },
            ]),
            stderr: '',
          };
        }
        if (args[0] === 'machine' && args[1] === 'inspect') {
          return { status: 0, stdout: fakeSock, stderr: '' };
        }
        if (args[0] === 'machine' && args[1] === 'stop') {
          return { status: 0, stdout: 'Machine stopped', stderr: '' };
        }
        if (args[0] === 'machine' && args[1] === 'start') {
          return { status: 0, stdout: 'Machine started', stderr: '' };
        }
        return { status: 1, stdout: '', stderr: 'unexpected command' };
      },
    });

    const diag = await mockPodman.diagnoseOffline();
    assert.ok(diag?.splitBrain, 'Expected splitBrain=true');
    assert.equal(diag.staleSocketPath, fakeSock);
    assert.match(diag.message, /win-sshproxy exited/i);

    const started = await mockPodman.startEngine();
    assert.equal(started.started, true);
    assert.equal(sockExists, false, 'Expected stale .sock file to be removed');
    assert.ok(calls.some((c) => c === 'machine stop podman-machine-default'));
    assert.ok(calls.some((c) => c === 'machine start podman-machine-default'));

    // Real stderr surfaced on failure instead of silent fire-and-forget
    const failingPodman = new PodmanEngineClient('//./pipe/podman-machine-default', {
      platform: 'win32',
      resolveBinary: () => 'podman.exe',
      tmpdir: () => fakeTmp,
      isWinSshProxyRunning: () => false,
      fileExists: () => false,
      unlinkFile: () => {},
      refreshEndpoint: () => {},
      runCommand: async (_bin, args) => {
        if (args[1] === 'list') {
          return {
            status: 0,
            stdout: JSON.stringify([{ Name: 'podman-machine-default', Running: false, Default: true }]),
            stderr: '',
          };
        }
        if (args[1] === 'start') {
          return { status: 125, stdout: '', stderr: 'Error: WSL2 distro failed to boot' };
        }
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    const failStart = await failingPodman.startEngine();
    assert.equal(failStart.started, false);
    assert.match(failStart.error ?? '', /WSL2 distro failed to boot/);
    pass('Check 3 (#46 Podman Windows Split-Brain Recovery)', 'detected dead win-sshproxy, cleaned stale sock, restarted, surfaced stderr');

    // ── Check 4: #47 Native inter-agent inbox messaging ───────────────────
    const peersRes = await executeBuiltInTool(
      'agent_list_peers',
      {},
      { agent: agentA, store: daemon.store, workspaces: daemon.workspaces },
    );
    const peers = (JSON.parse(peersRes.output) as { peers: Array<{ slug: string; isSelf: boolean }> }).peers;
    assert.ok(peers.length >= 2);
    assert.ok(peers.some((p) => p.slug === 'alpha-agent' && p.isSelf));
    assert.ok(peers.some((p) => p.slug === 'beta-specialist' && !p.isSelf));

    await assert.rejects(
      () =>
        executeBuiltInTool(
          'agent_send_message',
          { toAgentSlug: 'alpha-agent', subject: 'Hi', body: 'Self' },
          { agent: agentA, store: daemon.store, workspaces: daemon.workspaces },
        ),
      /yourself/i,
    );
    await assert.rejects(
      () =>
        executeBuiltInTool(
          'agent_send_message',
          { toAgentSlug: 'missing-peer', subject: 'Hi', body: 'Lost' },
          { agent: agentA, store: daemon.store, workspaces: daemon.workspaces },
        ),
      /beta-specialist/,
    );

    const sendRes = await executeBuiltInTool(
      'agent_send_message',
      {
        toAgentSlug: 'beta-specialist',
        subject: 'Handshake Request',
        body: 'Please verify the new inbox channel.',
        payload: { probe: 42 },
      },
      { agent: agentA, store: daemon.store, workspaces: daemon.workspaces },
    );
    const sent = JSON.parse(sendRes.output) as { ok: boolean; messageId: string; fromAgentSlug: string };
    assert.equal(sent.ok, true);
    assert.equal(sent.fromAgentSlug, 'alpha-agent');

    // ContextBuilder shows unread hint without inlining untrusted body
    const ctxBuilder = new ContextBuilder(daemon.store, daemon.workspaces);
    const sysPrompt = ctxBuilder.buildSystemPrompt(agentB);
    assert.match(sysPrompt, /1 unread inter-agent message/);
    assert.ok(!sysPrompt.includes('Please verify the new inbox channel.'));

    // REST route check
    const restInbox = await fetch(`${daemon.url}/api/agents/${agentB.id}/inbox?status=unread`);
    assert.equal(restInbox.status, 200);
    const restBody = (await restInbox.json()) as { unreadCount: number; messages: Array<{ id: string }> };
    assert.equal(restBody.unreadCount, 1);
    assert.equal(restBody.messages[0].id, sent.messageId);

    // Read via tool (must set tainted: true and mark read)
    const readRes = await executeBuiltInTool(
      'agent_read_inbox',
      { status: 'unread', markAsRead: true },
      { agent: agentB, store: daemon.store, workspaces: daemon.workspaces },
    );
    assert.equal(readRes.tainted, true);
    const readData = JSON.parse(readRes.output) as {
      unreadCountBefore: number;
      markedAsReadCount: number;
      messages: Array<{ fromAgentSlug: string; subject: string; payload: { probe: number } }>;
    };
    assert.equal(readData.unreadCountBefore, 1);
    assert.equal(readData.markedAsReadCount, 1);
    assert.equal(readData.messages[0].fromAgentSlug, 'alpha-agent');
    assert.equal(readData.messages[0].payload.probe, 42);
    assert.equal(daemon.store.countUnreadAgentInboxMessages(agentB.id), 0);
    pass('Check 4 (#47 Inter-Agent Inbox Messaging)', 'list/send/read, sender attribution, tainted=true, prompt hint & REST verified');

    // ── Check 5: #48 Chat box opacity & glass controls ────────────────────
    const glassRes = await executeBuiltInTool(
      'ui_update_appearance',
      {
        chatBubbleOpacity: 20,
        chatBubbleBlurPx: 8,
        chatShieldOpacity: 0,
        surfaceOpacity: 65,
      },
      { agent: agentA, store: daemon.store, workspaces: daemon.workspaces },
    );
    const glassData = JSON.parse(glassRes.output) as {
      ok: boolean;
      appearance: {
        chatBubbleOpacity: number;
        chatBubbleBlurPx: number;
        chatShieldOpacity: number;
        chatReadabilityShield: boolean;
        surfaceOpacity: number;
      };
    };
    assert.equal(glassData.ok, true);
    assert.equal(glassData.appearance.chatBubbleOpacity, 20);
    assert.equal(glassData.appearance.chatBubbleBlurPx, 8);
    assert.equal(glassData.appearance.chatShieldOpacity, 0);
    assert.equal(glassData.appearance.chatReadabilityShield, false);
    assert.equal(glassData.appearance.surfaceOpacity, 65);
    await assert.rejects(() =>
      executeBuiltInTool(
        'ui_update_appearance',
        { chatBubbleOpacity: 150 },
        { agent: agentA, store: daemon.store, workspaces: daemon.workspaces },
      ),
    );
    pass('Check 5 (#48 Chat Opacity & Glass Transparency)', 'bubble opacity, blur, shield=0 auto-off, surface opacity validated');

    // ── Check 6: #49 delegate_task DM gating symmetry & artifact staging ──
    const dmToolsApi = daemon.toolRegistry
      .listAllowedToolsForAgent(agentA, { channelKind: 'dm' })
      .map((t) => t.name);
    assert.ok(!dmToolsApi.includes('delegate_task'), 'API tools should hide delegate_task in DM');

    const dmBridge = daemon.acpToolBridge.createSession({
      agentId: agentA.id,
      supportsHttpMcp: true,
      channelKind: 'dm',
    })!;
    const dmMcpConfig = dmBridge.mcpServerConfig as { url: string; headers: Array<{ value: string }> };
    const dmToken = dmMcpConfig.headers[0].value.replace(/^Bearer\s+/, '');
    const dmListRpc = await postJsonRpc(dmMcpConfig.url, dmToken, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    });
    const dmMcpTools = (
      (dmListRpc.json.result as { tools: Array<{ name: string }> }).tools
    ).map((t) => t.name);
    assert.ok(!dmMcpTools.includes('delegate_task'), 'ACP tools/list MUST hide delegate_task in DM');

    // Bind DM turn and verify ACP tools/call also blocks delegate_task
    const dmTurnCtrl = new AbortController();
    const unbindDm = daemon.acpToolBridge.bindTurn(dmBridge.sessionKey, {
      agentId: agentA.id,
      jobId: 'job-dm-test',
      channelId: agentA.dmChannelId!,
      channelKind: 'dm',
      signal: dmTurnCtrl.signal,
      getTurnTainted: () => false,
      markTainted: () => {},
      markMutatedBrain: () => {},
      setQuietExitReason: () => {},
      recordToolStep: () => {},
    });
    const dmCallRpc = await postJsonRpc(dmMcpConfig.url, dmToken, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'delegate_task', arguments: { toAgentSlug: 'beta-specialist', taskGoal: 'Test' } },
    });
    assert.equal((dmCallRpc.json.result as { isError: boolean }).isError, true);
    assert.match(JSON.stringify(dmCallRpc.json.result), /POLICY_DENIED/);
    unbindDm();
    dmBridge.dispose();

    // Shared Room artifact staging test
    const room = daemon.store.createRoomChannel({
      name: 'wave4-room',
      slug: 'wave4-room',
      coordinatorAgentId: agentA.id,
      memberAgentIds: [agentA.id, agentB.id],
      maxHandoffHops: 3,
    });
    const probeContent = 'Wave 4 handoff artifact payload: verified!';
    daemon.workspaces.writeWorkspaceFile(agentA.workspacePath, 'handoff-probe.txt', probeContent);

    let capturedChildPrompt = '';
    const origRunTurn = (daemon.orchestrator as unknown as { runTurn: (...args: unknown[]) => Promise<{ text: string; tainted: boolean }> }).runTurn;
    (daemon.orchestrator as unknown as { runTurn: (...args: unknown[]) => Promise<{ text: string; tainted: boolean }> }).runTurn =
      async (...args: unknown[]) => {
        const targetAgentId = args[2];
        const turnOpts = args[4] as { promptMd: string };
        capturedChildPrompt = turnOpts.promptMd;
        const targetAg = daemon.store.getAgent(String(targetAgentId))!;
        const match = turnOpts.promptMd.match(/`([^`]+handoff-probe\.txt)`/);
        assert.ok(match, `Expected staged path in child prompt, got: ${turnOpts.promptMd}`);
        const readChild = await executeBuiltInTool(
          'workspace_read_file',
          { path: match[1] },
          { agent: targetAg, store: daemon.store, workspaces: daemon.workspaces },
        );
        assert.ok(readChild.output.includes(probeContent));
        return { text: `Read staged file OK: ${match[1]}`, tainted: true };
      };

    const handoffJson = await (
      daemon.orchestrator as unknown as {
        executeHandoff: (p: Record<string, unknown>) => Promise<string>;
      }
    ).executeHandoff({
      parentJobId: 'job-parent-room',
      channelId: room.id,
      parentAgent: agentA,
      opts: {
        triggerType: 'user',
        promptMd: 'go',
        quietExitEnabled: false,
        initialTainted: false,
        visitedAgentIds: [agentA.id],
        hopCount: 0,
        maxHops: 3,
        correlationId: 'corr-wave4-1234',
      },
      turnTainted: false,
      signal: new AbortController().signal,
      toAgentSlug: 'beta-specialist',
      taskGoal: 'Read staged file',
      artifactPaths: ['handoff-probe.txt', '../SOUL.md'],
    });
    const handoffRes = JSON.parse(handoffJson) as {
      ok: boolean;
      stagedArtifacts: Array<{ sourcePath: string; targetPath?: string; error?: string }>;
    };
    assert.equal(handoffRes.ok, true);
    assert.ok(handoffRes.stagedArtifacts[0].targetPath?.includes('handoff-probe.txt'));
    assert.ok(handoffRes.stagedArtifacts[1].error, 'Traversal ../SOUL.md must be blocked');
    assert.ok(capturedChildPrompt.includes(probeContent));
    (daemon.orchestrator as unknown as { runTurn: typeof origRunTurn }).runTurn = origRunTurn;
    pass('Check 6 (#49 delegate_task DM Symmetry & Artifacts)', 'DM blocked on ACP+API; Room staged artifact readable & traversal blocked');

    // ── Check 7: #50 Abort child handoff & expire approval on MCP disconnect ─
    const roomBridge = daemon.acpToolBridge.createSession({
      agentId: agentA.id,
      supportsHttpMcp: true,
      channelKind: 'room',
    })!;
    const roomMcpConfig = roomBridge.mcpServerConfig as { url: string; headers: Array<{ value: string }> };
    const roomToken = roomMcpConfig.headers[0].value.replace(/^Bearer\s+/, '');
    const parsedUrl = new URL(roomMcpConfig.url);

    let childApprovalId = '';
    const turnCtrl = new AbortController();
    const unbindRoom = daemon.acpToolBridge.bindTurn(roomBridge.sessionKey, {
      agentId: agentA.id,
      jobId: 'job-parent-disconnect',
      channelId: room.id,
      channelKind: 'room',
      signal: turnCtrl.signal,
      getTurnTainted: () => false,
      markTainted: () => {},
      markMutatedBrain: () => {},
      setQuietExitReason: () => {},
      recordToolStep: () => {},
      onDelegateTask: async ({ signal: callSignal }) => {
        const childJob = daemon.store.createJob({
          channelId: room.id,
          agentId: agentB.id,
          triggerType: 'handoff',
          status: 'running',
        });
        const gatePromise = daemon.approvalGate.requestApproval({
          jobId: childJob.id,
          channelId: room.id,
          agentId: agentB.id,
          toolName: 'table_upsert_row',
          riskTier: 'WORKSPACE_WRITE',
          accountScope: null,
          scopeSummary: 'Test approval wait for disconnect abort',
          payload: { tableSlug: 'test' },
          signal: callSignal,
        });
        const pending = daemon.store.listApprovals({ status: 'pending' }).find((a) => a.jobId === childJob.id)!;
        childApprovalId = pending.id;
        const gate = await gatePromise;
        if (!gate.approved) {
          daemon.store.updateJob(childJob.id, { status: 'cancelled' });
        }
        return JSON.stringify({ ok: gate.approved, cancelled: !gate.approved });
      },
    });

    const payload = Buffer.from(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 99,
        method: 'tools/call',
        params: {
          name: 'delegate_task',
          arguments: { toAgentSlug: 'beta-specialist', taskGoal: 'Trigger approval wait' },
        },
      }),
    );

    await new Promise<void>((resolve, reject) => {
      let clientDestroyed = false;
      const req = http.request({
        hostname: parsedUrl.hostname,
        port: Number(parsedUrl.port),
        path: parsedUrl.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': payload.length,
          Authorization: `Bearer ${roomToken}`,
        },
      });
      req.on('error', (err) => {
        if (!clientDestroyed) reject(err);
      });
      req.write(payload);
      req.end();

      const waitTimer = setInterval(() => {
        if (childApprovalId) {
          clearInterval(waitTimer);
          clientDestroyed = true;
          req.destroy(new Error('Simulated 3m MCP client timeout disconnect'));
          // Poll up to 1500ms for the server to observe socket close and expire the pending approval
          const pollStart = Date.now();
          const expirePoll = setInterval(() => {
            if (daemon.store.getApproval(childApprovalId)?.status === 'expired' || Date.now() - pollStart > 1500) {
              clearInterval(expirePoll);
              clearTimeout(safetyTimer);
              resolve();
            }
          }, 25);
        }
      }, 25);
      const safetyTimer = setTimeout(() => {
        clearInterval(waitTimer);
        reject(new Error('Timed out waiting for child approval to be created'));
      }, 4_000);
    });

    assert.ok(childApprovalId, 'Child approval should have been created');
    const finalAppr = daemon.store.getApproval(childApprovalId);
    assert.equal(finalAppr?.status, 'expired', `Expected expired approval, got ${finalAppr?.status}`);
    assert.throws(
      () => daemon.approvalGate.resolveApproval(childApprovalId, { decision: 'approve' }),
      /already expired/i,
    );
    unbindRoom();
    roomBridge.dispose();
    pass('Check 7 (#50 MCP Disconnect Aborts Orphaned Handoff)', 'client socket close immediately expired pending child approval');

    // ── Check 8: #51 Cross-agent speaker attribution ──────────────────────
    const attributed = buildAttributedHistoryMessages({
      messages: [
        { id: 'm1', senderType: 'user', senderAgentId: null, contentMd: 'Hello Alpha' },
        { id: 'm2', senderType: 'agent', senderAgentId: agentB.id, contentMd: 'Beta says delegate_task is absent.' },
        { id: 'm3', senderType: 'agent', senderAgentId: agentB.id, contentMd: 'Second reply from Beta.' },
        { id: 'm4', senderType: 'agent', senderAgentId: agentA.id, contentMd: 'Alpha own prior reply.' },
        { id: 'm5', senderType: 'user', senderAgentId: null, contentMd: 'Follow up question' },
      ],
      currentAgentId: agentA.id,
      resolveAgentIdentity: (id) =>
        id === agentB.id ? { name: agentB.name, slug: agentB.slug } : null,
    });
    assert.equal(attributed.length, 3);
    assert.equal(attributed[0].role, 'user');
    assert.ok(attributed[0].content.includes('Hello Alpha'));
    assert.ok(attributed[0].content.includes('[AGENT: Beta Specialist (beta-specialist)]'));
    assert.ok(attributed[0].content.includes('Beta says delegate_task is absent.'));
    assert.ok(attributed[0].content.includes('Second reply from Beta.'));
    assert.equal(attributed[1].role, 'assistant');
    assert.equal(attributed[1].content, 'Alpha own prior reply.');
    assert.equal(attributed[2].role, 'user');
    assert.equal(attributed[2].content, 'Follow up question');
    pass('Check 8 (#51 Cross-Agent Speaker Attribution)', 'peer replies mapped to attributed user turns; own turns stay assistant');

    console.log('\nWave 4 Verification PASSED (8/8 checks).');
  } finally {
    await daemon.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Wave 4 Verification FAILED:', err);
  process.exit(1);
});
