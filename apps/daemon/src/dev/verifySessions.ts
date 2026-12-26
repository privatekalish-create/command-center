import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentRecord,
  AgentSessionRecord,
  AgentSessionsSnapshot,
  CompactSessionResult,
  MessageRecord,
} from '@command-center/shared';
import { createDaemonApp } from '../index.js';

function pass(label: string, detail?: string): void {
  console.log(`[PASS] ${label}${detail ? ` — ${detail}` : ''}`);
}

interface CapturedLlmCall {
  messages: Array<{ role: string; content: string }>;
}

async function startCapturingMockLlm(): Promise<{
  baseUrl: string;
  calls: CapturedLlmCall[];
  close(): Promise<void>;
}> {
  const calls: CapturedLlmCall[] = [];
  const server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    if (req.method === 'GET' && url.includes('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-session-model', object: 'model' }] }));
      return;
    }
    if (req.method === 'POST' && url.includes('/chat/completions')) {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as {
          messages?: Array<{ role: string; content: string }>;
          stream?: boolean;
        };
        calls.push({ messages: body.messages ?? [] });
        if (body.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
          res.write(
            `data: ${JSON.stringify({
              id: 'cmpl-1',
              object: 'chat.completion.chunk',
              choices: [{ index: 0, delta: { content: 'ACK_MOCK_REPLY' }, finish_reason: null }],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              id: 'cmpl-1',
              object: 'chat.completion.chunk',
              choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            })}\n\n`,
          );
          res.write('data: [DONE]\n\n');
          res.end();
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'cmpl-1',
              object: 'chat.completion',
              choices: [{ index: 0, message: { role: 'assistant', content: 'ACK_MOCK_REPLY' }, finish_reason: 'stop' }],
            }),
          );
        }
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    calls,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function waitForMessageCount(base: string, channelId: string, minCount: number, timeoutMs = 8_000): Promise<MessageRecord[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const msgs = (await (await fetch(`${base}/api/channels/${channelId}/messages`)).json()) as {
      messages: MessageRecord[];
    };
    if (msgs.messages.length >= minCount) return msgs.messages;
    await new Promise((r) => setTimeout(r, 120));
  }
  const final = (await (await fetch(`${base}/api/channels/${channelId}/messages`)).json()) as {
    messages: MessageRecord[];
  };
  return final.messages;
}

async function main(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-sessions-'));
  const mockLlm = await startCapturingMockLlm();
  const daemon = await createDaemonApp({
    dataDir: tmpDir,
    port: 0,
    serveWeb: false,
    autoConnectMcp: false,
    startScheduler: false,
    healthCheckIntervalMs: 0,
    ociTransports: {},
  });

  try {
    const base = daemon.url;
    const provRes = await fetch(`${base}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Mock Session LLM',
        kind: 'openai_compat',
        config: { baseUrl: mockLlm.baseUrl, model: 'mock-session-model', contextWindow: 8_000 },
        maxSlots: 2,
      }),
    });
    assert.equal(provRes.status, 201);
    const { provider } = (await provRes.json()) as { provider: { id: string } };

    const agentA = ((await (
      await fetch(`${base}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Alpha Session Agent',
          division: 'Ops',
          role: 'Tester',
          primaryProviderId: provider.id,
          modelOverride: 'mock-session-model',
        }),
      })
    ).json()) as { agent: AgentRecord }).agent;
    const agentB = ((await (
      await fetch(`${base}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Beta Untouched Agent',
          division: 'Ops',
          role: 'Bystander',
          primaryProviderId: provider.id,
          modelOverride: 'mock-session-model',
        }),
      })
    ).json()) as { agent: AgentRecord }).agent;

    // Seed workspace AGENTS.md + memory item on Agent A to verify deletion/fresh never touches them
    const agentsMdPath = path.join(agentA.workspacePath, 'AGENTS.md');
    fs.writeFileSync(agentsMdPath, '# Keep Me Safe\nDo not delete.\n', 'utf-8');
    daemon.store.createMemoryItem({
      agentId: agentA.id,
      tier: 'core',
      category: 'preference',
      content: 'PRESERVE_THIS_MEMORY_FACT',
      pinned: true,
    });

    // Populate Agent A & Agent B conversations
    const aCh = agentA.dmChannelId!;
    const bCh = agentB.dmChannelId!;
    const msgA1 = daemon.store.createMessage({
      channelId: aCh,
      senderType: 'user',
      contentMd: 'UNIQUE_ALPHA_OLD_GOAL: Refactor apps/daemon/src/runtime/sessionCompactor.ts carefully.',
    });
    daemon.store.createMessage({
      channelId: aCh,
      senderType: 'agent',
      senderAgentId: agentA.id,
      contentMd: 'UNIQUE_ALPHA_OLD_REPLY: Reviewed sessionCompactor.ts and planned safe compaction.',
    });
    daemon.store.createMessage({
      channelId: bCh,
      senderType: 'user',
      contentMd: 'BETA_MUST_SURVIVE_EVERYTHING',
    });

    // ── Check 1: Per-agent Fresh Chat (no carry-over) & strict cross-agent isolation
    const fresh1 = (await (
      await fetch(`${base}/api/agents/${agentA.id}/sessions/fresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ carryOverSummary: false }),
      })
    ).json()) as { activeSession: AgentSessionRecord; archivedSession: AgentSessionRecord | null; contextUsage: AgentSessionsSnapshot['contextUsage'] };

    assert.ok(fresh1.archivedSession, 'Previous non-empty thread must be archived');
    assert.equal(fresh1.activeSession.messageCount, 0, 'Fresh thread must start empty');
    assert.equal(fresh1.contextUsage.currentTokens, 0, 'Fresh thread must start at 0 tokens');
    assert.equal(fresh1.activeSession.compactedSummary, null, 'carryOverSummary=false must not carry summary');

    const aActiveMsgs = (await (await fetch(`${base}/api/channels/${aCh}/messages`)).json()) as { messages: MessageRecord[] };
    assert.equal(aActiveMsgs.messages.length, 0);
    const archivedMsgs = (await (
      await fetch(`${base}/api/agents/${agentA.id}/sessions/${fresh1.archivedSession!.id}/messages`)
    ).json()) as { messages: MessageRecord[] };
    assert.equal(archivedMsgs.messages.length, 2, 'Archived thread must keep verbatim messages');
    assert.equal(archivedMsgs.messages[0].id, msgA1.id);

    const bMsgs = (await (await fetch(`${base}/api/channels/${bCh}/messages`)).json()) as { messages: MessageRecord[] };
    assert.equal(bMsgs.messages.length, 1);
    assert.equal(bMsgs.messages[0].contentMd, 'BETA_MUST_SURVIVE_EVERYTHING');
    pass('1. Per-agent Fresh Chat & cross-agent isolation', `archived=${fresh1.archivedSession!.id}, agentB intact`);

    // ── Check 2: Fresh Chat WITH carryOverSummary=true reaches live LLM ───
    daemon.store.createMessage({
      channelId: aCh,
      senderType: 'user',
      contentMd: 'CARRY_OVER_MARKER_GOAL: Deploy docs/REMOTE-SANDBOX-PROTOCOL.md updates.',
    });
    daemon.store.createMessage({
      channelId: aCh,
      senderType: 'agent',
      senderAgentId: agentA.id,
      contentMd: 'Confirmed plan for REMOTE-SANDBOX-PROTOCOL.md.',
    });
    const freshCarry = (await (
      await fetch(`${base}/api/agents/${agentA.id}/sessions/fresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ carryOverSummary: true }),
      })
    ).json()) as { activeSession: AgentSessionRecord };
    assert.ok(freshCarry.activeSession.compactedSummary?.includes('CARRY_OVER_MARKER_GOAL'));

    mockLlm.calls.length = 0;
    await fetch(`${base}/api/channels/${aCh}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Continue from the handoff.' }),
    });
    await waitForMessageCount(base, aCh, 3); // system handoff + user + agent
    assert.ok(mockLlm.calls.length >= 1, 'Expected live call to mock LLM');
    const firstTurnText = JSON.stringify(mockLlm.calls[0].messages);
    assert.ok(firstTurnText.includes('<compacted_context_summary'), 'Live LLM call must receive compacted handoff block');
    assert.ok(firstTurnText.includes('CARRY_OVER_MARKER_GOAL'), 'Handoff summary marker must reach the LLM');
    pass('2. Fresh Chat with carry-over handoff summary', 'LLM received <compacted_context_summary> cleanly');

    // ── Check 3: Manual Compaction (`Compact Now`), token drop & LLM context trim
    const padLong = (tag: string) => `${tag} ` + 'detail '.repeat(120);
    for (let i = 1; i <= 3; i++) {
      daemon.store.createMessage({ channelId: aCh, senderType: 'user', contentMd: padLong(`OLD_DROPPED_USER_${i}`) });
      daemon.store.createMessage({
        channelId: aCh,
        senderType: 'agent',
        senderAgentId: agentA.id,
        contentMd: padLong(`OLD_DROPPED_AGENT_${i}`),
      });
    }
    daemon.store.createMessage({ channelId: aCh, senderType: 'user', contentMd: 'KEEP_RECENT_USER_TAIL' });
    daemon.store.createMessage({
      channelId: aCh,
      senderType: 'agent',
      senderAgentId: agentA.id,
      contentMd: 'KEEP_RECENT_AGENT_TAIL',
    });

    const compactRes = (await (
      await fetch(`${base}/api/agents/${agentA.id}/sessions/current/compact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keepRecentTurns: 2, focusNote: 'Preserve release checklist' }),
      })
    ).json()) as CompactSessionResult;

    assert.equal(compactRes.compacted, true);
    assert.equal(compactRes.keptMessages, 2);
    assert.ok(compactRes.droppedMessages >= 6, `Expected >=6 dropped, got ${compactRes.droppedMessages}`);
    assert.ok(compactRes.afterTokens < compactRes.beforeTokens, `Tokens must drop (${compactRes.beforeTokens} -> ${compactRes.afterTokens})`);
    assert.ok(compactRes.summary?.includes('Preserve release checklist'));

    // Next live LLM turn must include summary + KEEP_RECENT_* but NOT the raw repeated payload of OLD_DROPPED_USER_1
    mockLlm.calls.length = 0;
    await fetch(`${base}/api/channels/${aCh}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Follow-up after manual compaction.' }),
    });
    await new Promise((r) => setTimeout(r, 800));
    assert.ok(mockLlm.calls.length >= 1, 'Expected live call after manual compaction');
    const postCompactPayload = JSON.stringify(mockLlm.calls[0].messages);
    assert.ok(postCompactPayload.includes('KEEP_RECENT_USER_TAIL'), 'Kept recent turn must be sent verbatim');
    assert.ok(!postCompactPayload.includes('detail '.repeat(35)), 'Dropped verbose turn body must NOT be sent verbatim');

    // Verify SQLite still holds the full verbatim messages
    const allInDb = daemon.store.listMessagesForSession(aCh, compactRes.session.id, 100);
    assert.ok(allInDb.some((m) => m.contentMd.includes('OLD_DROPPED_USER_1')), 'Verbatim transcript must remain archived in SQLite');
    const audits = daemon.store.listAuditLogs({ agentId: agentA.id, limit: 20 });
    assert.ok(audits.some((a) => a.agentId === agentA.id && a.actionType === 'context_compacted'));
    pass('3. Manual compaction (Compact Now)', `dropped=${compactRes.droppedMessages}, kept=2, tokens=${compactRes.beforeTokens}->${compactRes.afterTokens}`);

    // ── Check 4: Reopen archived session & Delete chat scoping ────────────
    const snapBefore = (await (await fetch(`${base}/api/agents/${agentA.id}/sessions`)).json()) as AgentSessionsSnapshot;
    assert.ok(snapBefore.archivedSessions.length >= 2);
    const oldSessionId = fresh1.archivedSession!.id;
    const searchSnap = (await (
      await fetch(`${base}/api/agents/${agentA.id}/sessions?q=UNIQUE_ALPHA_OLD_GOAL`)
    ).json()) as AgentSessionsSnapshot;
    assert.ok(searchSnap.archivedSessions.some((s) => s.id === oldSessionId), 'Search must match archived session content');

    await fetch(`${base}/api/agents/${agentA.id}/sessions/${oldSessionId}/activate`, { method: 'POST' });
    const reopenedMsgs = (await (await fetch(`${base}/api/channels/${aCh}/messages`)).json()) as { messages: MessageRecord[] };
    assert.ok(reopenedMsgs.messages.some((m) => m.contentMd.includes('UNIQUE_ALPHA_OLD_GOAL')), 'Reopened session messages must appear');

    // Delete current (reopened) session
    const delActive = (await (
      await fetch(`${base}/api/agents/${agentA.id}/sessions/${oldSessionId}`, { method: 'DELETE' })
    ).json()) as { ok: boolean; deleted: boolean; activeSession: AgentSessionRecord };
    assert.equal(delActive.ok, true);
    assert.equal(delActive.activeSession.messageCount, 0);

    // Workspace AGENTS.md, memory, and Agent B's thread must ALL remain untouched
    assert.ok(fs.readFileSync(agentsMdPath, 'utf-8').includes('Keep Me Safe'), 'AGENTS.md must remain intact');
    assert.ok(daemon.store.listMemoryItems(agentA.id).some((m) => m.content.includes('PRESERVE_THIS_MEMORY_FACT')), 'Memory must remain intact');
    const bAfter = (await (await fetch(`${base}/api/channels/${bCh}/messages`)).json()) as { messages: MessageRecord[] };
    assert.equal(bAfter.messages.length, 1);
    assert.equal(bAfter.messages[0].contentMd, 'BETA_MUST_SURVIVE_EVERYTHING');
    pass('4. Search, reopen & scoped delete', 'old thread restored & deleted; AGENTS.md, memory & Agent B intact');

    // ── Check 5: Context Usage Meter thresholds & custom override ─────────
    await fetch(`${base}/api/agents/${agentA.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toolPolicy: {
          ...agentA.toolPolicy,
          contextCompaction: { mode: 'custom', maxContextTokens: 800, compactThresholdTokens: 200, keepRecentTurns: 2 },
        },
      }),
    });
    daemon.store.createMessage({
      channelId: aCh,
      senderType: 'user',
      contentMd: 'x'.repeat(1000), // ~250 tokens > 200 threshold -> red!
    });
    const customSnap = (await (await fetch(`${base}/api/agents/${agentA.id}/sessions`)).json()) as AgentSessionsSnapshot;
    assert.equal(customSnap.contextUsage.policySource, 'custom');
    assert.equal(customSnap.contextUsage.thresholdTokens, 200);
    assert.equal(customSnap.contextUsage.level, 'red');
    pass('5. Context usage meter thresholds & custom override', `level=${customSnap.contextUsage.level}, source=${customSnap.contextUsage.policySource}, tok=${customSnap.contextUsage.currentTokens}/${customSnap.contextUsage.thresholdTokens}`);

    // ── Check 6: Reconciled message counts, tool/image estimation & provider telemetry ──
    const toolMsg = daemon.store.createMessage({
      channelId: aCh,
      senderType: 'agent',
      senderAgentId: agentA.id,
      contentMd: 'Done.',
      metadata: {
        attachments: [
          { id: 'img-1', agentId: agentA.id, channelId: aCh, messageId: null, kind: 'image', filename: 's.png', storedName: 's.png', workspaceRelPath: 'files/s.png', mimeType: 'image/png', sizeBytes: 12000, createdAt: new Date().toISOString() },
        ],
      },
    });
    daemon.store.saveMessageSteps(toolMsg.id, aCh, null, [
      {
        id: 'stp-tok-1',
        seq: 1,
        kind: 'tool',
        status: 'success',
        label: 'Run shell',
        toolName: 'desktop_exec',
        inputArgs: { command: 'ls -la' },
        outputText: 'T'.repeat(8_000), // ~2k tokens
        startedAt: new Date().toISOString(),
      },
    ]);
    const estSnap = (await (await fetch(`${base}/api/agents/${agentA.id}/sessions`)).json()) as AgentSessionsSnapshot;
    const u6 = estSnap.contextUsage;
    assert.equal(
      (u6.conversationalMessageCount ?? 0),
      u6.uncompactedMessageCount + (u6.compactedMessageCount ?? 0),
      'conversationalMessageCount MUST equal uncompacted + compacted',
    );
    assert.equal(
      u6.totalMessageCount,
      (u6.conversationalMessageCount ?? 0) + (u6.systemMessageCount ?? 0),
      'totalMessageCount MUST equal conversational + system',
    );
    assert.equal(u6.usageSource, 'estimated');
    assert.ok(u6.currentTokens >= 3_500, `Expected tool+image+baseline >= 3500 tokens, got ${u6.currentTokens}`);

    // Provider telemetry overrides estimate until compaction resets it
    daemon.store.recordSessionUsage(estSnap.activeSession.id, {
      inputTokens: 42_500,
      outputTokens: 1_200,
      cachedTokens: 30_000,
      source: 'provider',
    });
    const provSnap = (await (await fetch(`${base}/api/agents/${agentA.id}/sessions`)).json()) as AgentSessionsSnapshot;
    assert.equal(provSnap.contextUsage.usageSource, 'provider');
    assert.equal(provSnap.contextUsage.currentTokens, 42_500);
    assert.equal(provSnap.contextUsage.providerCachedTokens, 30_000);
    pass('6. Reconciled counts, tool/image estimation & provider usage', `est=${u6.currentTokens} tok, provider=${provSnap.contextUsage.currentTokens} tok, sum=${u6.uncompactedMessageCount}+${u6.compactedMessageCount}+${u6.systemMessageCount}=${u6.totalMessageCount}`);

    console.log('\n[verify:sessions] ALL 6/6 CHECKS PASSED.');
  } finally {
    await daemon.close();
    await mockLlm.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[verify:sessions] FAILED:', err);
  process.exit(1);
});
