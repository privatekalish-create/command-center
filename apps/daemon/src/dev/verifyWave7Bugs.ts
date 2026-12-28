import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentInboxMessageRecord,
  AgentRecord,
  MessageRecord,
} from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import { GoogleAcpAdapter } from '../providers/googleAcpAdapter.js';
import type { AgentTurnRequest, ModelProviderAdapter, TurnEvent } from '../providers/types.js';
import { formatToolHumanLabel, summarizeToolTarget } from '../runtime/activityFormatter.js';
import { EventBus } from '../runtime/eventBus.js';
import { compactActiveSession, computeAgentContextUsage } from '../runtime/sessionCompactor.js';
import { executeBuiltInTool } from '../tools/builtinTools.js';

function pass(label: string, detail?: string): void {
  console.log(`[PASS] ${label}${detail ? ` — ${detail}` : ''}`);
}

interface SseCapturedEvent {
  type: string;
  data: Record<string, unknown>;
}

function subscribeSse(baseUrl: string): Promise<{ events: SseCapturedEvent[]; close(): void }> {
  return new Promise((resolve, reject) => {
    const events: SseCapturedEvent[] = [];
    const req = http.get(`${baseUrl}/api/events`, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        buf += chunk;
        const frames = buf.split('\n\n');
        buf = frames.pop() ?? '';
        for (const frame of frames) {
          let eventType = 'message';
          const dataLines: string[] = [];
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) eventType = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length > 0) {
            try {
              const parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
              events.push({ type: eventType, data: parsed });
            } catch {
              // ignore heartbeat/non-JSON
            }
          }
        }
      });
      resolve({
        events,
        close() {
          res.destroy();
          req.destroy();
        },
      });
    });
    req.on('error', reject);
  });
}

async function waitFor<T>(
  fn: () => T | Promise<T>,
  predicate: (v: T) => boolean,
  timeoutMs = 8_000,
  intervalMs = 60,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last = await fn();
  while (Date.now() < deadline) {
    if (predicate(last)) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
    last = await fn();
  }
  return last;
}

async function main(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-w7-bugs-'));
  const prevDataDir = process.env.CC_DATA_DIR;
  process.env.CC_DATA_DIR = tmpDir;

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
    const daemonEventBus = (daemon.orchestrator as unknown as { eventBus: EventBus }).eventBus;
    const routerAny = daemon.router as unknown as {
      adapters: Map<string, ModelProviderAdapter>;
    };

    // ── Check 1 (#81): Session messageCount, sanitized preview, and breakdown sum invariant ──
    {
      const prov = daemon.store.createProvider({
        name: 'W7 Session Provider',
        kind: 'openai_compat',
        config: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock-w7-81', contextWindow: 100_000 },
        maxSlots: 2,
        enabled: true,
      });
      const agent = ((await (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Session Stats Agent',
            division: 'QA',
            role: 'Context Auditor',
            primaryProviderId: prov.id,
            modelOverride: 'mock-w7-81',
          }),
        })
      ).json()) as { agent: AgentRecord }).agent;
      const channelId = agent.dmChannelId!;
      const session = daemon.store.ensureActiveSessionForAgent(agent.id);

      // Insert 24 conversational messages (12 user + 12 agent)
      let lastConversationalText = '';
      for (let i = 1; i <= 24; i += 1) {
        const isUser = i % 2 === 1;
        lastConversationalText = `Conversational turn ${i}: verified clean preview text without markdown`;
        daemon.store.createMessage({
          channelId,
          sessionId: session.id,
          senderType: isUser ? 'user' : 'agent',
          senderAgentId: isUser ? null : agent.id,
          contentMd: isUser ? `User prompt ${i}` : lastConversationalText,
        });
      }

      // Insert a newer system compaction receipt containing bold **16** and (~96,875 tokens)
      daemon.store.createMessage({
        channelId,
        sessionId: session.id,
        senderType: 'system',
        contentMd:
          'Context compacted (auto, heuristic): summarized **16** older message(s), kept **8** recent message(s) verbatim (~96,875 → ~4,200 est. tokens).',
        metadata: { kind: 'session_compaction' },
      });

      const activeStats = daemon.store.getActiveSessionByChannel(channelId);
      assert.ok(activeStats, 'getActiveSessionByChannel must return active session');
      assert.equal(activeStats.messageCount, 24, 'getActiveSessionByChannel must exclude system receipts from messageCount');
      assert.ok(!activeStats.preview?.includes('**'), 'getActiveSessionByChannel preview must not contain **');
      assert.ok(
        activeStats.preview?.includes('Conversational turn 24'),
        `getActiveSessionByChannel preview must come from latest conversational message, got: ${activeStats.preview}`,
      );

      const loadedStats = daemon.store.getSession(agent.id, session.id);
      assert.ok(loadedStats);
      assert.equal(loadedStats.messageCount, 24, 'loadSessionWithStats must report messageCount === 24');
      assert.ok(!loadedStats.preview?.includes('**'));

      const listedNoSearch = daemon.store.listAgentSessions(agent.id);
      assert.equal(listedNoSearch.activeSession.messageCount, 24);
      assert.ok(!listedNoSearch.activeSession.preview?.includes('**'));

      // Archive the session so listAgentSessions search & non-search archived branches are also exercised
      daemon.store.startFreshSession(agent.id);
      const listedArchived = daemon.store.listAgentSessions(agent.id);
      const archNoSearch = listedArchived.archivedSessions.find((s) => s.id === session.id);
      assert.ok(archNoSearch);
      assert.equal(archNoSearch.messageCount, 24, 'listAgentSessions (non-search) must count 24 conversational messages');
      assert.ok(!archNoSearch.preview?.includes('**'));
      assert.ok(!archNoSearch.preview?.includes('96,875'));

      const listedSearch = daemon.store.listAgentSessions(agent.id, 'Conversational turn 24');
      const archSearch = listedSearch.archivedSessions.find((s) => s.id === session.id);
      assert.ok(archSearch);
      assert.equal(archSearch.messageCount, 24, 'listAgentSessions (search) must count 24 conversational messages');
      assert.ok(!archSearch.preview?.includes('**'));

      // Case A: currentTokens > estimatedTotalTokens -> providerOverheadTokens > 0 & sum(breakdown) === currentTokens
      const usageSess = listedArchived.activeSession;
      daemon.store.createMessage({
        channelId,
        sessionId: usageSess.id,
        senderType: 'user',
        contentMd: 'Short prompt for breakdown check.',
      });
      const estOnly = computeAgentContextUsage(daemon.store, agent, daemon.store.getSession(agent.id, usageSess.id)!);
      const higherProviderTokens = estOnly.estimatedTotalTokens + 5_432;
      daemon.store.recordSessionUsage(usageSess.id, {
        inputTokens: higherProviderTokens,
        outputTokens: 120,
        cachedTokens: 0,
        source: 'provider',
      });
      const usageOver = computeAgentContextUsage(daemon.store, agent, daemon.store.getSession(agent.id, usageSess.id)!);
      assert.equal(usageOver.usageSource, 'provider');
      assert.equal(usageOver.currentTokens, higherProviderTokens);
      assert.ok(usageOver.breakdown, 'Expected breakdown in usageOver');
      assert.ok((usageOver.breakdown.providerOverheadTokens ?? 0) > 0, 'providerOverheadTokens must be > 0 when provider > estimated');
      const sumOver =
        usageOver.breakdown.systemBaselineTokens +
        usageOver.breakdown.compactedSummaryTokens +
        usageOver.breakdown.messagesAndMediaTokens +
        (usageOver.breakdown.providerOverheadTokens ?? 0);
      assert.ok(Math.abs(sumOver - usageOver.currentTokens) <= 1, `sumOver=${sumOver} vs current=${usageOver.currentTokens}`);
      assert.equal(
        usageOver.thresholdPercentUsed,
        Math.min(999, Math.round((usageOver.currentTokens / Math.max(1, usageOver.thresholdTokens)) * 100)),
      );

      // Case B: currentTokens < estimatedTotalTokens -> proportional scale, providerOverheadTokens === 0 & sum(breakdown) === currentTokens
      const lowerProviderTokens = Math.max(200, Math.floor(estOnly.estimatedTotalTokens / 3));
      daemon.store.recordSessionUsage(usageSess.id, {
        inputTokens: lowerProviderTokens,
        outputTokens: 50,
        cachedTokens: 0,
        source: 'provider',
      });
      const usageUnder = computeAgentContextUsage(daemon.store, agent, daemon.store.getSession(agent.id, usageSess.id)!);
      assert.equal(usageUnder.usageSource, 'provider');
      assert.equal(usageUnder.currentTokens, lowerProviderTokens);
      assert.ok(usageUnder.breakdown, 'Expected breakdown in usageUnder');
      assert.equal(usageUnder.breakdown.providerOverheadTokens ?? 0, 0);
      const sumUnder =
        usageUnder.breakdown.systemBaselineTokens +
        usageUnder.breakdown.compactedSummaryTokens +
        usageUnder.breakdown.messagesAndMediaTokens +
        (usageUnder.breakdown.providerOverheadTokens ?? 0);
      assert.ok(Math.abs(sumUnder - usageUnder.currentTokens) <= 1, `sumUnder=${sumUnder} vs current=${usageUnder.currentTokens}`);

      pass('1. #81 Session messageCount=24, sanitized preview & breakdown sum invariant (both > and < estimated)');
    }

    // ── Check 2 (#87): terminal_exec structured truncation flags & char counts ──
    {
      const termAgent = ((await (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Term Trunc Agent', division: 'QA', role: 'Shell Tester' }),
        })
      ).json()) as { agent: AgentRecord }).agent;

      const localBus = new EventBus();
      const bigCmd =
        process.platform === 'win32'
          ? "[Console]::Out.Write('A' * 25000)"
          : "printf '%25000s' '' | tr ' ' A";
      const bigRes = await executeBuiltInTool(
        'terminal_exec',
        { command: bigCmd },
        {
          agent: termAgent,
          store: daemon.store,
          workspaces: daemon.workspaces,
          eventBus: localBus,
          environmentRuntime: daemon.environmentRuntime,
          desktopRuntime: daemon.desktopRuntime,
        },
      );
      const bigParsed = JSON.parse(bigRes.output) as {
        truncated: boolean;
        stdoutTruncated: boolean;
        stderrTruncated: boolean;
        stdoutTotalChars: number;
        stdoutOmittedChars: number;
      };
      assert.equal(bigParsed.truncated, true);
      assert.equal(bigParsed.stdoutTruncated, true);
      assert.equal(bigParsed.stderrTruncated, false);
      assert.ok(bigParsed.stdoutTotalChars >= 20_000, `Expected >=20000 chars, got ${bigParsed.stdoutTotalChars}`);
      assert.ok(bigParsed.stdoutOmittedChars > 0, `Expected omittedChars > 0, got ${bigParsed.stdoutOmittedChars}`);

      const smallCmd =
        process.platform === 'win32' ? "Write-Output 'short-output-ok'" : "printf 'short-output-ok'";
      const smallRes = await executeBuiltInTool(
        'terminal_exec',
        { command: smallCmd },
        {
          agent: termAgent,
          store: daemon.store,
          workspaces: daemon.workspaces,
          eventBus: localBus,
          environmentRuntime: daemon.environmentRuntime,
          desktopRuntime: daemon.desktopRuntime,
        },
      );
      const smallParsed = JSON.parse(smallRes.output) as {
        truncated: boolean;
        stdoutTruncated: boolean;
        stderrTruncated: boolean;
        stdoutTotalChars: number;
        stdoutOmittedChars: number;
      };
      assert.equal(smallParsed.truncated, false);
      assert.equal(smallParsed.stdoutTruncated, false);
      assert.equal(smallParsed.stderrTruncated, false);
      assert.equal(smallParsed.stdoutOmittedChars, 0);
      assert.ok(smallParsed.stdoutTotalChars > 0 && smallParsed.stdoutTotalChars < 200);

      pass('2. #87 terminal_exec explicit truncation metadata (>20k vs <200 chars)');
    }

    // ── Check 3 (#95): Human-readable peer names instead of raw aim- IDs ──
    {
      const capturedWakePrompts: string[] = [];
      const prov = daemon.store.createProvider({
        name: 'W7 Name Prov',
        kind: 'openai_compat',
        config: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock-w7-95' },
        maxSlots: 2,
        enabled: true,
      });
      const wakeAdapter: ModelProviderAdapter = {
        id: prov.id,
        kind: 'openai_compat',
        name: 'W7 Name Prov',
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
          return { ok: true, latencyMs: 1, status: 'healthy', models: ['mock-w7-95'] };
        },
        getSlotMetrics() {
          return { activeSlots: 0, maxSlots: 2, queuedRequests: 0 };
        },
        async *executeTurn(req: AgentTurnRequest): AsyncGenerator<TurnEvent> {
          for (const m of req.messages) {
            if (typeof m.content === 'string') capturedWakePrompts.push(m.content);
          }
          yield { type: 'text_delta', text: 'Reviewed inbox.' };
          yield { type: 'completed', finishReason: 'stop', model: 'mock-w7-95' };
        },
        async dispose() {},
      };
      routerAny.adapters.set(prov.id, wakeAdapter);
      daemon.store.updateProviderHealth(prov.id, 'healthy', 1, 'ok');

      const sender = ((await (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Atlas Sender', division: 'Ops', role: 'Lead', primaryProviderId: prov.id }),
        })
      ).json()) as { agent: AgentRecord }).agent;
      const recipient = ((await (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Nova Recipient', division: 'Ops', role: 'Reviewer', primaryProviderId: prov.id }),
        })
      ).json()) as { agent: AgentRecord }).agent;

      const sendOut = await executeBuiltInTool(
        'agent_send_message',
        { toAgentSlug: recipient.slug, subject: 'Deploy Readiness', body: 'Check build status.' },
        {
          agent: sender,
          channelId: sender.dmChannelId!,
          store: daemon.store,
          workspaces: daemon.workspaces,
          eventBus: daemonEventBus,
          onInboxMessageSent: (req) =>
            daemon.orchestrator.wakeAgentForInboxMessage({
              ...req,
              senderChannelId: req.senderChannelId ?? sender.dmChannelId!,
            }),
        },
      );
      const parsedSend = JSON.parse(sendOut.output) as {
        messageId: string;
        recipientDisplay: string;
        delivery: { status: string; detail: string };
      };
      assert.ok(parsedSend.messageId.startsWith('aim-'), 'messageId programmatic field remains intact');
      assert.ok(parsedSend.delivery.detail.includes('Nova Recipient'), 'delivery.detail must include recipient name');
      assert.ok(!/aim-/i.test(parsedSend.delivery.detail), `delivery.detail must have zero aim- substrings: ${parsedSend.delivery.detail}`);

      // Wait for wake turn to run and inspect captured wake prompt
      await waitFor(
        () => capturedWakePrompts.length,
        (n) => n > 0,
        5_000,
      );
      const joinedPrompts = capturedWakePrompts.join('\n');
      assert.ok(joinedPrompts.includes('Atlas Sender'), 'Wake prompt must include sender name');
      assert.ok(!joinedPrompts.includes('| msg=aim-'), 'Wake prompt must NOT include | msg=aim-');
      assert.ok(!/\baim-[a-z0-9-]+\b/i.test(joinedPrompts), 'Wake prompt must not leak raw aim- IDs');

      // Check activityFormatter human label & target summary
      assert.equal(formatToolHumanLabel('agent_send_message'), 'Send peer message');
      const targetSummary = summarizeToolTarget('agent_send_message', {
        toAgentName: 'Nova Recipient',
        toAgentSlug: recipient.slug,
        subject: 'Deploy Readiness',
        messageId: parsedSend.messageId,
      });
      assert.ok(targetSummary && targetSummary.includes('Nova Recipient'), `Expected recipient name in targetSummary: ${targetSummary}`);
      assert.ok(!/aim-/i.test(targetSummary), `activityFormatter targetSummary must have zero aim- strings: ${targetSummary}`);

      pass('3. #95 Human-readable peer names in delivery.detail, wake prompt & activityFormatter');
    }

    // ── Check 4 (#96): GoogleAcpAdapter.hasActivePersistentSession & post-turn auto-compact ──
    {
      // 4a. Unit check on GoogleAcpAdapter.hasActivePersistentSession single-colon pool key
      const acpUnit = new GoogleAcpAdapter(
        'acp-unit-test',
        'Google ACP Unit',
        { command: 'gemini', persistentSessions: true },
        2,
      );
      try {
        const acpAny = acpUnit as unknown as {
          sessions: Map<string, { key: string; alive: boolean; disposed: boolean }>;
        };
        acpAny.sessions.set('agt-unit-1:ch-dm-1', { key: 'agt-unit-1:ch-dm-1', alive: true, disposed: false });
        assert.equal(acpUnit.hasActivePersistentSession('agt-unit-1'), true, 'hasActivePersistentSession must match single-colon key');
        assert.equal(acpUnit.hasActivePersistentSession('agt-other'), false);
        acpAny.sessions.clear();
      } finally {
        await acpUnit.dispose();
      }

      // 4b. Full multi-tool ACP mock turn triggering post-turn auto-compact & invalidation
      const acpProv = daemon.store.createProvider({
        name: 'Mock Google ACP',
        kind: 'google_acp',
        config: { command: 'gemini', model: 'gemini-2.5-pro', contextWindow: 10_000, persistentSessions: true },
        maxSlots: 2,
        enabled: true,
      });
      let invalidateCalls = 0;
      let pooledActive = true;
      const mockAcpAdapter: ModelProviderAdapter = {
        id: acpProv.id,
        kind: 'google_acp',
        name: 'Mock Google ACP',
        capabilities: {
          streaming: true,
          nativeToolLoop: true,
          supportsVision: false,
          supportsTools: true,
          supportsReasoningEffort: false,
          maxContextTokens: 10_000,
          isLocal: false,
        },
        async checkHealth() {
          return { ok: true, latencyMs: 1, status: 'healthy', models: ['gemini-2.5-pro'] };
        },
        getSlotMetrics() {
          return { activeSlots: 0, maxSlots: 2, queuedRequests: 0 };
        },
        hasActivePersistentSession(agentId: string) {
          return pooledActive && Boolean(agentId);
        },
        async invalidateAgentSessions() {
          invalidateCalls += 1;
          pooledActive = false;
          return 1;
        },
        async *executeTurn(req: AgentTurnRequest): AsyncGenerator<TurnEvent> {
          const bridge = req.acpBridge?.createSession({
            supportsHttpMcp: true,
            channelKind: 'dm',
            quietExitEnabled: false,
          });
          const unbind = bridge ? req.acpBridge?.bindTurn(bridge.sessionKey) : undefined;
          try {
            if (bridge) {
              const cfg = bridge.mcpServerConfig as { url: string; headers: Array<{ name: string; value: string }> };
              const authHdr = cfg.headers[0]?.value ?? '';
              // Execute two bridged MCP tools so toolSteps.length > 0
              for (let i = 1; i <= 2; i += 1) {
                const rpcRes = await fetch(cfg.url, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', Authorization: authHdr },
                  body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: i,
                    method: 'tools/call',
                    params: { name: 'workspace_list_files', arguments: {} },
                  }),
                });
                assert.equal(rpcRes.status, 200);
              }
            }
            yield { type: 'text_delta', text: 'Completed multi-tool ACP work.' };
            // Emit turn_total exceeding thresholdTokens (50% of 10,000 = 5,000)
            yield {
              type: 'usage',
              inputTokens: 7_200,
              outputTokens: 300,
              cachedTokens: 200,
              cachedIncludedInInput: true,
              scope: 'turn_total',
              model: 'gemini-2.5-pro',
            };
            yield { type: 'completed', finishReason: 'stop', model: 'gemini-2.5-pro' };
          } finally {
            unbind?.();
            bridge?.dispose();
          }
        },
        async dispose() {},
      };
      routerAny.adapters.set(acpProv.id, mockAcpAdapter);
      daemon.store.updateProviderHealth(acpProv.id, 'healthy', 1, 'ok');

      const acpAgent = ((await (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'ACP Compact Agent',
            division: 'Eng',
            role: 'ACP Tester',
            primaryProviderId: acpProv.id,
            modelOverride: 'gemini-2.5-pro',
            contextCompaction: {
              mode: 'custom',
              autoCompactEnabled: true,
              compactThresholdPercent: 50,
              keepRecentTurns: 2,
            },
          }),
        })
      ).json()) as { agent: AgentRecord }).agent;
      const dmCh = acpAgent.dmChannelId!;
      const ses = daemon.store.ensureActiveSessionForAgent(acpAgent.id);

      // Seed 4 prior turns so older messages exist to compact after the turn completes
      for (let i = 1; i <= 4; i += 1) {
        daemon.store.createMessage({
          channelId: dmCh,
          sessionId: ses.id,
          senderType: i % 2 === 1 ? 'user' : 'agent',
          senderAgentId: i % 2 === 1 ? null : acpAgent.id,
          contentMd: `Seed ACP history message ${i} for compaction`,
        });
      }

      await daemon.orchestrator.startUserTurn(dmCh, 'Run two tools and emit turn_total usage');
      const updatedSes = await waitFor(
        () => daemon.store.getSession(acpAgent.id, ses.id)!,
        (s) => s.compactedTurnCount > 0,
        8_000,
      );
      assert.ok(updatedSes.compactedTurnCount > 0, 'Post-turn auto-compact must increment compactedTurnCount');
      assert.ok(invalidateCalls >= 1, 'Post-turn auto-compact must call invalidateAgentSessions');
      assert.equal(pooledActive, false, 'Pooled ACP session must be invalidated');

      // Check agent_get_context_status tool reports accurate effective threshold & counts
      const statusTool = await executeBuiltInTool(
        'agent_get_context_status',
        {},
        {
          agent: acpAgent,
          channelId: dmCh,
          store: daemon.store,
          workspaces: daemon.workspaces,
          router: daemon.router,
        },
      );
      const statusParsed = JSON.parse(statusTool.output) as {
        sessionId: string;
        maxContextTokens: number;
        thresholdTokens: number;
        autoCompactEnabled: boolean;
        compactedTurnCount: number;
        thresholdPercentUsed: number;
      };
      assert.equal(statusParsed.sessionId, ses.id);
      assert.equal(statusParsed.maxContextTokens, 10_000);
      assert.equal(statusParsed.thresholdTokens, 5_000);
      assert.equal(statusParsed.autoCompactEnabled, true);
      assert.equal(statusParsed.compactedTurnCount, updatedSes.compactedTurnCount);

      // Verify distilledFacts retention via compactActiveSession with mock stateless LLM + distillToCoreMemory
      let distServer: http.Server | null = null;
      try {
        distServer = http.createServer((req, res) => {
          if (req.url === '/v1/models') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ data: [{ id: 'claude-sonnet-5-6' }] }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          const payload =
            '### Goal\nRetain durable facts.\n<durable_facts>["Always preserve audit trail on compaction."]</durable_facts>';
          res.end(
            `data: {"type":"message_start","message":{"usage":{"input_tokens":50}}}\n\n` +
            `data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(payload)}}}\n\n` +
            `data: {"type":"message_delta","usage":{"output_tokens":20}}\n\n`,
          );
        });
        await new Promise<void>((r) => distServer!.listen(0, '127.0.0.1', r));
        const distPort = (distServer.address() as { port: number }).port;
        const anthProv = daemon.store.createProvider({
          name: 'Distill Mock Anthropic',
          kind: 'anthropic_api',
          config: { baseUrl: `http://127.0.0.1:${distPort}`, apiKey: 'sk-ant-test', model: 'claude-sonnet-5-6' },
          maxSlots: 2,
          enabled: true,
        });
        daemon.router.rebuildProvider(anthProv.id);
        await daemon.router.checkProviderHealth(anthProv.id);

        const distAgent = ((await (
          await fetch(`${base}/api/agents`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: 'Distill Agent',
              division: 'Eng',
              role: 'Memory Keeper',
              primaryProviderId: anthProv.id,
              contextCompaction: {
                mode: 'custom',
                keepRecentTurns: 1,
              },
            }),
          })
        ).json()) as { agent: AgentRecord }).agent;
        const distSes = daemon.store.ensureActiveSessionForAgent(distAgent.id);
        for (let i = 1; i <= 4; i += 1) {
          daemon.store.createMessage({
            channelId: distAgent.dmChannelId!,
            sessionId: distSes.id,
            senderType: i % 2 === 1 ? 'user' : 'agent',
            senderAgentId: i % 2 === 1 ? null : distAgent.id,
            contentMd: `Distillation turn ${i}`,
          });
        }
        const distCompact = await compactActiveSession({
          store: daemon.store,
          router: daemon.router,
          eventBus: daemonEventBus,
          agentId: distAgent.id,
          source: 'auto',
          keepRecentTurns: 1,
        });
        assert.equal(distCompact.compacted, true);
        assert.equal(distCompact.distilledFactsCount, 1);
        const coreMems = daemon.store.listMemoryItems(distAgent.id).filter((m) => m.tier === 'core');
        assert.ok(coreMems.some((m) => m.content.includes('Always preserve audit trail on compaction.')));
      } finally {
        if (distServer) await new Promise<void>((r) => distServer!.close(() => r()));
      }

      pass('4. #96 GoogleAcpAdapter single-colon pool key, multi-tool turn_total auto-compact, invalidation & distilledFacts');
    }

    // ── Check 5 (#97 & #83): Busy recipient mid-turn surfacing (stateless + native ACP), zero qwake-, SSE + durable delivery markers, handoff child post-turn wake ──
    {
      // 5a. Stateless busy recipient receives live_inbox_message on step 1, zero qwake- in channel queue, SSE + durable markers
      let releaseStep0Tool!: () => void;
      const step0Entered = new Promise<void>((resolve) => {
        // Triggered when recipient begins executing its step 0 tool
        releaseStep0Tool = resolve;
      });
      let allowStep0Finish!: () => void;
      const step0CanFinish = new Promise<void>((resolve) => {
        allowStep0Finish = resolve;
      });

      const statelessObservedMsgs: Array<Array<{ role: string; content: string }>> = [];
      let statelessRound = 0;

      const statProv = daemon.store.createProvider({
        name: 'Stateless Busy Prov',
        kind: 'openai_compat',
        config: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock-stateless-busy' },
        maxSlots: 2,
        enabled: true,
      });
      const statAdapter: ModelProviderAdapter = {
        id: statProv.id,
        kind: 'openai_compat',
        name: 'Stateless Busy Prov',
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
          return { ok: true, latencyMs: 1, status: 'healthy', models: ['mock-stateless-busy'] };
        },
        getSlotMetrics() {
          return { activeSlots: 0, maxSlots: 2, queuedRequests: 0 };
        },
        async *executeTurn(req: AgentTurnRequest): AsyncGenerator<TurnEvent> {
          statelessRound += 1;
          statelessObservedMsgs.push(req.messages.map((m) => ({ role: m.role, content: m.content })));
          if (statelessRound === 1) {
            // Pause briefly on step 0 before requesting tool, or yield a tool call and hold inside custom tool?
            // Actually hold right here in step 0 while agent is actively running!
            releaseStep0Tool();
            await step0CanFinish;
            yield { type: 'tool_call_requested', callId: 'tc-stat-1', name: 'workspace_list_files', args: {} };
            yield { type: 'completed', finishReason: 'stop', model: 'mock-stateless-busy' };
            return;
          }
          yield { type: 'text_delta', text: 'Saw live inbox notice mid-turn.' };
          yield { type: 'completed', finishReason: 'stop', model: 'mock-stateless-busy' };
        },
        async dispose() {},
      };
      routerAny.adapters.set(statProv.id, statAdapter);
      daemon.store.updateProviderHealth(statProv.id, 'healthy', 1, 'ok');

      const senderA = ((await (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Sender Alpha', division: 'Ops', role: 'Dispatcher', primaryProviderId: statProv.id }),
        })
      ).json()) as { agent: AgentRecord }).agent;
      const busyRecip = ((await (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Busy Beta', division: 'Ops', role: 'Worker', primaryProviderId: statProv.id }),
        })
      ).json()) as { agent: AgentRecord }).agent;

      const sse = await subscribeSse(base);
      try {
        const turnPromise = daemon.orchestrator.startUserTurn(busyRecip.dmChannelId!, 'Do multi-step work');
        await step0Entered;

        // Send inter-agent message while Busy Beta is mid-turn
        const sendRes = await executeBuiltInTool(
          'agent_send_message',
          { toAgentSlug: busyRecip.slug, subject: 'Urgent Mid-Turn Update', body: 'Switch to plan B immediately.' },
          {
            agent: senderA,
            channelId: senderA.dmChannelId!,
            store: daemon.store,
            workspaces: daemon.workspaces,
            eventBus: daemonEventBus,
            onInboxMessageSent: (req) =>
              daemon.orchestrator.wakeAgentForInboxMessage({
                ...req,
                senderChannelId: req.senderChannelId ?? senderA.dmChannelId!,
              }),
          },
        );
        const sendJson = JSON.parse(sendRes.output) as { delivery: { status: string } };
        assert.equal(sendJson.delivery.status, 'queued_for_busy_peer');

        // Verify GET /api/channels/:dm/queue remains 0 (no qwake- pollution)
        const queueRes = (await (await fetch(`${base}/api/channels/${busyRecip.dmChannelId!}/queue`)).json()) as {
          items: Array<{ id: string }>;
        };
        assert.equal(queueRes.items.length, 0, 'Busy DM queue must NOT be polluted with qwake- items');

        allowStep0Finish();
        await waitFor(
          () => statelessObservedMsgs.length,
          (n) => n >= 2,
          6_000,
        );

        // Step 1 (round 2) must have received <live_inbox_message>
        assert.ok(statelessObservedMsgs.length >= 2, 'Expected >=2 rounds in stateless loop');
        const round2Msgs = statelessObservedMsgs[1].map((m) => m.content).join('\n');
        assert.ok(round2Msgs.includes('<live_inbox_message'), 'Stateless step 1 must receive <live_inbox_message>');
        assert.ok(round2Msgs.includes('Urgent Mid-Turn Update'));

        // Verify agent_message_delivery SSE event & durable markers in both channels
        const isDeliveryMatch = (e: SseCapturedEvent) => {
          if (e.type !== 'agent_message_delivery') return false;
          const payload = (e.data.data as Record<string, unknown> | undefined) ?? e.data;
          return payload.toAgentId === busyRecip.id && payload.subject === 'Urgent Mid-Turn Update';
        };
        await waitFor(() => sse.events, (evs) => evs.some(isDeliveryMatch), 3_000);
        const deliverySse = sse.events.find(isDeliveryMatch);
        assert.ok(deliverySse, 'agent_message_delivery SSE event must fire');

        const senderMsgs = daemon.store.listMessages(senderA.dmChannelId!, 20);
        const recipMsgs = daemon.store.listMessages(busyRecip.dmChannelId!, 20);
        const senderMarker = senderMsgs.find(
          (m) => m.senderType === 'system' && m.metadata?.kind === 'inter_agent_delivery',
        );
        const recipMarker = recipMsgs.find(
          (m) => m.senderType === 'system' && m.metadata?.kind === 'inter_agent_delivery',
        );
        assert.ok(senderMarker, 'Durable inter_agent_delivery marker must persist in senderChannelId');
        assert.ok(recipMarker, 'Durable inter_agent_delivery marker must persist in recipient DM');
        assert.ok(!/aim-/i.test(senderMarker.contentMd), 'Sender marker must not contain raw aim- ID');
        assert.ok(!/aim-/i.test(recipMarker.contentMd), 'Recipient marker must not contain raw aim- ID');
      } finally {
        sse.close();
      }

      // 5b. Native-loop ACP busy recipient receives live inbox notice via acpToolBridge tools/call
      let acpToolResultTexts: string[] = [];
      let releaseAcpToolGate!: () => void;
      const acpTurnReady = new Promise<void>((resolve) => {
        releaseAcpToolGate = resolve;
      });
      let allowAcpProceed!: () => void;
      const acpCanProceed = new Promise<void>((resolve) => {
        allowAcpProceed = resolve;
      });

      const nativeBusyProv = daemon.store.createProvider({
        name: 'Native Busy ACP',
        kind: 'google_acp',
        config: { command: 'gemini', model: 'gemini-2.5-pro' },
        maxSlots: 2,
        enabled: true,
      });
      const nativeBusyAdapter: ModelProviderAdapter = {
        id: nativeBusyProv.id,
        kind: 'google_acp',
        name: 'Native Busy ACP',
        capabilities: {
          streaming: true,
          nativeToolLoop: true,
          supportsVision: false,
          supportsTools: true,
          supportsReasoningEffort: false,
          maxContextTokens: 64_000,
          isLocal: false,
        },
        async checkHealth() {
          return { ok: true, latencyMs: 1, status: 'healthy', models: ['gemini-2.5-pro'] };
        },
        getSlotMetrics() {
          return { activeSlots: 0, maxSlots: 2, queuedRequests: 0 };
        },
        async *executeTurn(req: AgentTurnRequest): AsyncGenerator<TurnEvent> {
          const bridge = req.acpBridge?.createSession({
            supportsHttpMcp: true,
            channelKind: 'dm',
            quietExitEnabled: false,
          });
          const unbind = bridge ? req.acpBridge?.bindTurn(bridge.sessionKey) : undefined;
          try {
            releaseAcpToolGate();
            await acpCanProceed;
            if (bridge) {
              const cfg = bridge.mcpServerConfig as { url: string; headers: Array<{ name: string; value: string }> };
              const authHdr = cfg.headers[0]?.value ?? '';
              const rpcRes = await fetch(cfg.url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: authHdr },
                body: JSON.stringify({
                  jsonrpc: '2.0',
                  id: 1,
                  method: 'tools/call',
                  params: { name: 'workspace_list_files', arguments: {} },
                }),
              });
              const rpcJson = (await rpcRes.json()) as {
                result?: { content?: Array<{ type: string; text: string }> };
              };
              acpToolResultTexts = (rpcJson.result?.content ?? []).map((c) => c.text);
            }
            yield { type: 'text_delta', text: 'Native ACP turn completed.' };
            yield { type: 'completed', finishReason: 'stop', model: 'gemini-2.5-pro' };
          } finally {
            unbind?.();
            bridge?.dispose();
          }
        },
        async dispose() {},
      };
      routerAny.adapters.set(nativeBusyProv.id, nativeBusyAdapter);
      daemon.store.updateProviderHealth(nativeBusyProv.id, 'healthy', 1, 'ok');

      const nativeRecip = ((await (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Native Busy Gamma', division: 'Ops', role: 'ACP Worker', primaryProviderId: nativeBusyProv.id }),
        })
      ).json()) as { agent: AgentRecord }).agent;

      const nativeTurnPromise = daemon.orchestrator.startUserTurn(nativeRecip.dmChannelId!, 'Run ACP bridge tool');
      await acpTurnReady;
      await executeBuiltInTool(
        'agent_send_message',
        { toAgentSlug: nativeRecip.slug, subject: 'Native Mid-Turn Ping', body: 'Check new artifact!' },
        {
          agent: senderA,
          channelId: senderA.dmChannelId!,
          store: daemon.store,
          workspaces: daemon.workspaces,
          eventBus: daemonEventBus,
          onInboxMessageSent: (req) =>
            daemon.orchestrator.wakeAgentForInboxMessage({
              ...req,
              senderChannelId: req.senderChannelId ?? senderA.dmChannelId!,
            }),
        },
      );
      allowAcpProceed();
      await nativeTurnPromise;
      await waitFor(
        () => acpToolResultTexts.length,
        (n) => n > 0,
        6_000,
      );

      const combinedAcpText = acpToolResultTexts.join('\n');
      assert.ok(
        combinedAcpText.includes('<live_inbox_notice>') && combinedAcpText.includes('Native Mid-Turn Ping'),
        `acpToolBridge tools/call must append live inbox notice, got: ${combinedAcpText}`,
      );

      // 5c. Post-turn wake completes even when the active turn was isHandoffChild: true
      let handoffRuns = 0;
      let releaseHandoffChild!: () => void;
      const handoffChildEntered = new Promise<void>((resolve) => {
        releaseHandoffChild = resolve;
      });
      let allowHandoffChildExit!: () => void;
      const handoffChildCanExit = new Promise<void>((resolve) => {
        allowHandoffChildExit = resolve;
      });
      const handoffPrompts: string[] = [];

      const handoffProv = daemon.store.createProvider({
        name: 'Handoff Post-Wake Prov',
        kind: 'openai_compat',
        config: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock-handoff-wake' },
        maxSlots: 2,
        enabled: true,
      });
      const handoffAdapter: ModelProviderAdapter = {
        id: handoffProv.id,
        kind: 'openai_compat',
        name: 'Handoff Post-Wake Prov',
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
          return { ok: true, latencyMs: 1, status: 'healthy', models: ['mock-handoff-wake'] };
        },
        getSlotMetrics() {
          return { activeSlots: 0, maxSlots: 2, queuedRequests: 0 };
        },
        async *executeTurn(req: AgentTurnRequest): AsyncGenerator<TurnEvent> {
          handoffRuns += 1;
          handoffPrompts.push(req.messages.map((m) => m.content).join('\n'));
          if (handoffRuns === 1) {
            // Active handoff child turn (produces text with zero tool calls so queued inbox message stays unread/unsurfaced)
            releaseHandoffChild();
            await handoffChildCanExit;
            yield { type: 'text_delta', text: 'First handoff wake done.' };
            yield { type: 'completed', finishReason: 'stop', model: 'mock-handoff-wake' };
            return;
          }
          yield { type: 'text_delta', text: 'Post-turn wake after handoff child executed!' };
          yield { type: 'completed', finishReason: 'stop', model: 'mock-handoff-wake' };
        },
        async dispose() {},
      };
      routerAny.adapters.set(handoffProv.id, handoffAdapter);
      daemon.store.updateProviderHealth(handoffProv.id, 'healthy', 1, 'ok');

      const handoffTarget = ((await (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Handoff Target', division: 'Ops', role: 'Responder', primaryProviderId: handoffProv.id }),
        })
      ).json()) as { agent: AgentRecord }).agent;

      // Trigger first wake (runs with triggerType: 'handoff' -> isHandoffChild = true)
      const firstWakeMsg: AgentInboxMessageRecord = daemon.store.createAgentInboxMessage({
        fromAgentId: senderA.id,
        fromAgentSlug: senderA.slug,
        fromAgentName: senderA.name,
        toAgentId: handoffTarget.id,
        toAgentSlug: handoffTarget.slug,
        toAgentName: handoffTarget.name,
        subject: 'Handoff Wake #1',
        body: 'Initial task',
      });
      const w1 = await daemon.orchestrator.wakeAgentForInboxMessage({
        message: { id: firstWakeMsg.id, subject: firstWakeMsg.subject, body: firstWakeMsg.body },
        fromAgent: senderA,
        toAgent: handoffTarget,
        senderChannelId: senderA.dmChannelId!,
      });
      assert.equal(w1.status, 'woken');
      await handoffChildEntered;

      // While isHandoffChild turn is active, send a second message so it queues in pendingInboxWakes
      const secondWakeMsg = daemon.store.createAgentInboxMessage({
        fromAgentId: senderA.id,
        fromAgentSlug: senderA.slug,
        fromAgentName: senderA.name,
        toAgentId: handoffTarget.id,
        toAgentSlug: handoffTarget.slug,
        toAgentName: handoffTarget.name,
        subject: 'Post-Handoff Queued Wake #2',
        body: 'Follow-up after handoff',
      });
      const w2 = await daemon.orchestrator.wakeAgentForInboxMessage({
        message: { id: secondWakeMsg.id, subject: secondWakeMsg.subject, body: secondWakeMsg.body },
        fromAgent: senderA,
        toAgent: handoffTarget,
        senderChannelId: senderA.dmChannelId!,
      });
      assert.equal(w2.status, 'queued_for_busy_peer');

      allowHandoffChildExit();
      await waitFor(
        () => handoffRuns,
        (n) => n >= 2,
        6_000,
      );
      assert.ok(handoffRuns >= 2, `Expected post-turn wake after isHandoffChild turn, got handoffRuns=${handoffRuns}`);
      assert.ok(
        handoffPrompts.some((p) => p.includes('Post-Handoff Queued Wake #2')),
        'Second queued wake must run immediately after isHandoffChild turn finishes',
      );

      pass('5. #97 & #83 Mid-turn live inbox surfacing (stateless + native ACP), zero qwake-, SSE/durable markers & isHandoffChild post-turn wake');
    }

    console.log('\n[verify:wave7-bugs] ALL 5/5 CHECKS PASSED.');
  } finally {
    await daemon.close();
    if (prevDataDir === undefined) delete process.env.CC_DATA_DIR;
    else process.env.CC_DATA_DIR = prevDataDir;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore Windows SQLite handle release delay
    }
  }
}

main().catch((err) => {
  console.error('[verify:wave7-bugs] FAILED:', err);
  process.exit(1);
});
