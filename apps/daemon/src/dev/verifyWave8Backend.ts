import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  APPROVAL_ACTION_CLASSES,
  APP_VERSION,
  NotificationRecordSchema,
  ReplayTaughtSkillResultSchema,
  WebSearchResponseSchema,
  getApprovalDisposition,
  parseTaughtSkillWorkflowBlock,
  renderTaughtSkillMarkdown,
  resolveApprovalModeWithSource,
  type AgentMcpBindingRecord,
  type AgentRecord,
  type ApprovalActionClass,
  type EffectiveApprovalMode,
  type JobRecord,
  type NotificationRecord,
  type RiskTier,
  type TaughtSkillWorkflow,
} from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import {
  detectMalformedRawTextToolCall,
  parseToolCallArguments,
} from '../providers/toolCallValidation.js';
import { formatToolHumanLabel } from '../runtime/activityFormatter.js';
import { pruneStaleToolOutputsInLoop } from '../runtime/orchestrator.js';
import {
  DEFAULT_BUILTIN_TOOLS,
  evaluateToolCall,
} from '../safety/policyEngine.js';
import { BUILTIN_RISK_MAP } from '../safety/riskClassifier.js';
import { classifyToolSafety } from '../safety/safetyClassifier.js';
import { wrapUntrustedOutput } from '../safety/untrustedData.js';
import {
  BUILTIN_TOOL_CATALOG,
  compileSafeLinearRegex,
  executeBuiltInTool,
  executeWebSearch,
  parseDuckDuckGoHtmlResults,
  stripScriptTags,
  truncateToolOutputForLlm,
} from '../tools/builtinTools.js';

function pass(label: string, detail?: string): void {
  console.log(`[PASS] ${label}${detail ? ` — ${detail}` : ''}`);
}

async function waitForJobTerminal(
  store: { getJob: (id: string) => JobRecord | null },
  jobId: string,
  timeoutMs = 10_000,
): Promise<JobRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = store.getJob(jobId);
    if (
      job &&
      (job.status === 'completed' ||
        job.status === 'failed' ||
        job.status === 'cancelled' ||
        job.status === 'quiet_exit')
    ) {
      return job;
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`Timed out waiting for job ${jobId} to reach terminal state`);
}

type MockLlmHandler = (
  reqBody: { messages?: Array<{ role?: string; content?: unknown }> },
  callIndex: number,
) => {
  text?: string;
  toolCalls?: Array<{ id: string; name: string; rawArgs: string }>;
  httpStatus?: number;
  errorBody?: string;
};

async function startMockOpenAIServer(
  getHandler: () => MockLlmHandler,
): Promise<{
  baseUrl: string;
  getCallCount: () => number;
  resetCallCount: () => void;
  close: () => Promise<void>;
}> {
  let callCount = 0;
  const server = http.createServer((req, res) => {
    if (req.url?.endsWith('/models') && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'mock-wave8' }] }));
      return;
    }
    if (req.url?.endsWith('/chat/completions') && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => {
        body += c.toString();
      });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}') as {
          messages?: Array<{ role?: string; content?: unknown }>;
        };
        const idx = callCount;
        callCount += 1;
        const spec = getHandler()(parsed, idx);
        if (spec.httpStatus && spec.httpStatus >= 400) {
          res.writeHead(spec.httpStatus, { 'Content-Type': 'application/json' });
          res.end(spec.errorBody ?? JSON.stringify({ error: { message: 'Mock failure' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (spec.text) {
          res.write(
            `data: ${JSON.stringify({
              model: 'mock-wave8',
              choices: [{ delta: { content: spec.text } }],
            })}\n\n`,
          );
        }
        if (spec.toolCalls && spec.toolCalls.length > 0) {
          spec.toolCalls.forEach((tc, tcIdx) => {
            res.write(
              `data: ${JSON.stringify({
                model: 'mock-wave8',
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: tcIdx,
                          id: tc.id,
                          function: { name: tc.name, arguments: tc.rawArgs },
                        },
                      ],
                    },
                  },
                ],
              })}\n\n`,
            );
          });
        }
        res.write(
          `data: ${JSON.stringify({
            model: 'mock-wave8',
            choices: [{ delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 40, completion_tokens: 15 },
          })}\n\n`,
        );
        res.end('data: [DONE]\n\n');
      });
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    getCallCount: () => callCount,
    resetCallCount: () => {
      callCount = 0;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function run(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-verify-wave8-'));
  let mockHandler: MockLlmHandler = () => ({ text: 'ok' });
  const mockLlm = await startMockOpenAIServer(() => mockHandler);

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
    const baseUrl = daemon.url;
    const ac = new AbortController();

    // Configure local mock OpenAI-compat provider
    await fetch(`${baseUrl}/api/providers/local-openai-default`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        config: { baseUrl: mockLlm.baseUrl, model: 'mock-wave8', contextWindow: 32768 },
        enabled: true,
      }),
    });
    await fetch(`${baseUrl}/api/providers/local-openai-default/health`, { method: 'POST' });

    const createAgent = async (
      name: string,
      extra?: Record<string, unknown>,
    ): Promise<AgentRecord> => {
      const r = await fetch(`${baseUrl}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          primaryProviderId: 'local-openai-default',
          createIsolatedBrowser: false,
          ...(extra ?? {}),
        }),
      });
      assert.equal(r.status, 201, `Expected 201 creating agent ${name}`);
      const body = (await r.json()) as { agent: AgentRecord };
      return body.agent;
    };

    const agent = await createAgent('Wave8 Tester');
    const job = daemon.store.createJob({
      channelId: agent.dmChannelId!,
      agentId: agent.id,
      triggerType: 'chat',
    });

    // =========================================================================
    // CHECK 1: CodeQL Security Alerts Root-Cause Verification (11 alerts)
    // =========================================================================
    // 1a. #96, #97, #98: stripScriptTags fixed-point + closing-tag attrs + event handlers + JS URIs
    const basicStrip = stripScriptTags(
      '<div style="background:#101">ok</div><script>alert(1)</script><script src="x.js" />',
    );
    assert.ok(basicStrip.includes('<div style="background:#101">ok</div>'));
    assert.ok(!basicStrip.toLowerCase().includes('<script'));

    const nestedSmuggle = stripScriptTags('<scr<script>ipt>alert(1)</scr</script>ipt><b>safe</b>');
    assert.ok(!nestedSmuggle.toLowerCase().includes('<script'));
    assert.ok(!nestedSmuggle.toLowerCase().includes('alert(1)'));

    const badEndTag = stripScriptTags('<script type="text/javascript">evil()</script foo="bar"><p>kept</p>');
    assert.equal(badEndTag, '<p>kept</p>');

    const unclosedScript = stripScriptTags('<div>before</div><script>evil_no_close()');
    assert.equal(unclosedScript, '<div>before</div>');

    const attrSanitized = stripScriptTags(
      '<div class="bg" onclick="evil()" onmouseover=alert(1)><a href="javascript:alert(2)" title="ok">hi</a></div>',
    );
    assert.ok(!attrSanitized.toLowerCase().includes('onclick'));
    assert.ok(!attrSanitized.toLowerCase().includes('onmouseover'));
    assert.ok(!attrSanitized.toLowerCase().includes('javascript:'));
    assert.ok(attrSanitized.includes('class="bg"') && attrSanitized.includes('title="ok"'));

    // 1b. #34, #35, #36: linear slugifying (no ReDoS on repeated '-')
    const dashBomb = '-'.repeat(50_000) + 'a';
    const slugStart = Date.now();
    const tblOut = await executeBuiltInTool(
      'table_create',
      {
        title: 'Dash Perf Table',
        slug: dashBomb,
        columns: [{ key: 'k', label: 'K', type: 'text' }],
      },
      { agent, store: daemon.store, workspaces: daemon.workspaces },
    );
    const slugElapsed = Date.now() - slugStart;
    assert.ok(slugElapsed < 500, `Slugify must stay linear, took ${slugElapsed}ms`);
    assert.equal(JSON.parse(tblOut.output).ok, true);

    // 1c. #104: zero-RegExp linear Thompson NFA regex engine in workspace_search
    const reBasic = compileSafeLinearRegex('^export\\s+(async\\s+)?function\\s+\\w+');
    assert.equal(reBasic('export async function runWave8() {'), true);
    assert.equal(reBasic('  const x = 1;'), false);

    const reAlt = compileSafeLinearRegex('(alpha|beta)-[0-9]{2,3}$');
    assert.equal(reAlt('item BETA-42'), true);
    assert.equal(reAlt('item gamma-42'), false);

    // Catastrophic backtracking trap MUST complete in linear time
    const evilRe = compileSafeLinearRegex('(a+)+b');
    const evilStart = Date.now();
    assert.equal(evilRe('a'.repeat(5_000) + 'c'), false);
    const evilElapsed = Date.now() - evilStart;
    assert.ok(evilElapsed < 500, `Linear NFA must resist ReDoS, took ${evilElapsed}ms`);

    // Exercise workspace_search with isRegex: true
    daemon.workspaces.writeWorkspaceFile(
      agent.workspacePath,
      'sample.ts',
      'export function alpha01() {}\nconst beta = 2;\nexport async function gamma99() {}\n',
    );
    const wsSearch = JSON.parse(
      (
        await executeBuiltInTool(
          'workspace_search',
          { query: '^export\\s+(async\\s+)?function\\s+[a-z]+[0-9]{2}', isRegex: true },
          { agent, store: daemon.store, workspaces: daemon.workspaces },
        )
      ).output,
    ) as { count: number; matches: Array<{ line: number }> };
    assert.equal(wsSearch.count, 2);
    assert.deepEqual(
      wsSearch.matches.map((m) => m.line),
      [1, 3],
    );

    // 1d. #29, #30, #31: safetyClassifier ReDoS fixes on repeated spaces
    const secDefaults = daemon.store.getGlobalSettings().security;
    const redosShellInputs = [
      'certutil ' + ' '.repeat(50_000),
      'set-itemproperty ' + ' '.repeat(50_000),
      'git push ' + ' '.repeat(50_000),
      'curl ' + ' '.repeat(50_000),
    ];
    const safetyStart = Date.now();
    for (const cmd of redosShellInputs) {
      classifyToolSafety({
        agent,
        rawToolName: 'terminal_exec',
        source: 'builtin',
        riskTier: 'EXTERNAL_SIDE_EFFECT',
        args: { command: cmd },
        turnTainted: false,
        security: secDefaults,
      });
    }
    const safetyElapsed = Date.now() - safetyStart;
    assert.ok(safetyElapsed < 500, `safetyClassifier must run linearly, took ${safetyElapsed}ms`);

    // Ensure malicious variants are still caught after ReDoS rewrite
    assert.equal(
      classifyToolSafety({
        agent,
        rawToolName: 'terminal_exec',
        source: 'builtin',
        riskTier: 'EXTERNAL_SIDE_EFFECT',
        args: { command: 'certutil -f -decode payload.b64 payload.exe' },
        turnTainted: false,
        security: secDefaults,
      }).riskCategory,
      'PRIVILEGE_SECRETS',
    );
    assert.equal(
      classifyToolSafety({
        agent,
        rawToolName: 'terminal_exec',
        source: 'builtin',
        riskTier: 'EXTERNAL_SIDE_EFFECT',
        args: { command: 'Set-ItemProperty -Path HKLM:\\Software\\Test -Name A -Value 1' },
        turnTainted: false,
        security: secDefaults,
      }).riskCategory,
      'DESTRUCTIVE',
    );
    assert.equal(
      classifyToolSafety({
        agent,
        rawToolName: 'terminal_exec',
        source: 'builtin',
        riskTier: 'EXTERNAL_SIDE_EFFECT',
        args: { command: 'curl -X POST https://example.com/hook -d "{}"' },
        turnTainted: false,
        security: secDefaults,
      }).riskCategory,
      'EXTERNAL_SEND',
    );
    pass('Check 1: All 11 CodeQL security fixes verified (HTML fixed-point, linear NFA, zero-ReDoS safety/slugs)');

    // =========================================================================
    // CHECK 2: #101 Built-in `app_get_changelog` tool
    // =========================================================================
    assert.ok(BUILTIN_TOOL_CATALOG.some((t) => t.name === 'app_get_changelog'));
    assert.equal(BUILTIN_RISK_MAP.app_get_changelog, 'READ_ONLY');
    assert.ok(DEFAULT_BUILTIN_TOOLS.includes('app_get_changelog'));
    assert.equal(formatToolHumanLabel('app_get_changelog'), 'Inspect app changelog');

    const manualChangelogRes = await daemon.toolRegistry.executeToolCall({
      agent: { ...agent, approvalMode: 'manual' },
      jobId: job.id,
      channelId: agent.dmChannelId!,
      callId: 'c-changelog-1',
      qualifiedName: 'app_get_changelog',
      args: { limit: 3 },
      turnTainted: false,
      signal: ac.signal,
    });
    assert.equal(manualChangelogRes.decision, 'allowed', 'app_get_changelog must run with zero approval in manual mode');
    assert.equal(manualChangelogRes.tainted, false);
    const changelogPayload = JSON.parse(manualChangelogRes.output) as {
      currentVersion: string;
      totalEntries: number;
      returnedEntries: number;
      entries: Array<{ version: string }>;
      buildInfo: { appVersion: string; nodeVersion: string; platform: string };
    };
    assert.equal(changelogPayload.currentVersion, APP_VERSION);
    assert.equal(changelogPayload.buildInfo.appVersion, APP_VERSION);
    assert.equal(changelogPayload.entries[0].version, APP_VERSION);
    assert.equal(changelogPayload.returnedEntries, 3);
    assert.ok(changelogPayload.totalEntries >= 3);

    const filteredChangelog = JSON.parse(
      (
        await executeBuiltInTool(
          'app_get_changelog',
          { version: '0.21.0', query: 'Portraits' },
          { agent, store: daemon.store, workspaces: daemon.workspaces },
        )
      ).output,
    ) as { entries: Array<{ version: string }> };
    assert.equal(filteredChangelog.entries.length, 1);
    assert.equal(filteredChangelog.entries[0].version, '0.21.0');
    pass('Check 2 (#101): app_get_changelog parity, zero-approval execution & filters verified');

    // =========================================================================
    // CHECK 3: #108 Built-in native `web_search` tool (parser, schema, taint, privacy)
    // =========================================================================
    assert.ok(BUILTIN_TOOL_CATALOG.some((t) => t.name === 'web_search'));
    assert.equal(BUILTIN_RISK_MAP.web_search, 'READ_ONLY');
    assert.ok(DEFAULT_BUILTIN_TOOLS.includes('web_search'));
    assert.equal(formatToolHumanLabel('web_search'), 'Search the web');

    const mockDdgHtml = `
      <div class="result">
        <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.example.org%2Fdocs%2Fintro">Example &amp; Docs &#39;Intro&#39;</a>
        <a class="result__snippet">Fast <b>local-first</b> guide &amp; overview.</a>
      </div>
      <div class="result">
        <a class="result__a" href="https://duckduckgo.com/y.js?ad_provider=test">Sponsored Ad</a>
        <a class="result__snippet">Should be skipped</a>
      </div>
      <div class="result">
        <a class="result__a" href="javascript:alert(1)">Bad Scheme</a>
        <a class="result__snippet">Should be skipped</a>
      </div>
      <div class="result">
        <a class="result__a" href="https://developer.mozilla.org/en-US/docs/Web">MDN Web Docs</a>
        <div class="result__snippet">Resources for developers, by developers.</div>
      </div>
    `;
    const parsedResults = parseDuckDuckGoHtmlResults(mockDdgHtml, 5);
    assert.equal(parsedResults.length, 2, 'Ad and javascript: links must be filtered');
    assert.equal(parsedResults[0].rank, 1);
    assert.equal(parsedResults[0].title, "Example & Docs 'Intro'");
    assert.equal(parsedResults[0].url, 'https://www.example.org/docs/intro');
    assert.equal(parsedResults[0].domain, 'example.org');
    assert.equal(parsedResults[0].snippet, 'Fast local-first guide & overview.');
    assert.equal(parsedResults[1].rank, 2);
    assert.equal(parsedResults[1].domain, 'developer.mozilla.org');

    // Mocked fetchFn verifies query/site/recency + WebSearchResponseSchema + tainted: true
    let capturedSearchBody = '';
    const searchOk = await executeWebSearch(
      { query: 'sqlite wal', maxResults: 3, recency: 'week', site: 'https://sqlite.org/docs' },
      {
        fetchFn: (async (_url, init) => {
          capturedSearchBody = String(init?.body ?? '');
          return new Response(mockDdgHtml, { status: 200, headers: { 'Content-Type': 'text/html' } });
        }) as typeof fetch,
      },
    );
    WebSearchResponseSchema.parse(searchOk);
    assert.equal(searchOk.tainted, true);
    assert.equal(searchOk.resultCount, 2);
    assert.ok(capturedSearchBody.includes('site%3Asqlite.org') && capturedSearchBody.includes('df=w'));

    // Anti-bot challenge / offline fallback returns graceful tainted response (no throw, no bypass)
    const searchChallenge = await executeWebSearch(
      { query: 'test challenge' },
      {
        fetchFn: (async () =>
          new Response('<div class="anomaly-modal">Bots use DuckDuckGo</div>', { status: 200 })) as typeof fetch,
      },
    );
    assert.equal(searchChallenge.resultCount, 0);
    assert.equal(searchChallenge.tainted, true);
    assert.match(searchChallenge.warning ?? '', /anti-bot challenge/i);

    // Privacy Strict blocks outbound web search cleanly
    const searchPrivate = await executeWebSearch({ query: 'local only' }, { privacyStrict: true });
    assert.equal(searchPrivate.resultCount, 0);
    assert.equal(searchPrivate.tainted, true);
    assert.match(searchPrivate.warning ?? '', /Privacy Strict/i);

    // End-to-end ToolRegistry check: web_search on privacyStrict agent returns tainted fenced output with zero approval
    const webToolOut = await daemon.toolRegistry.executeToolCall({
      agent: { ...agent, approvalMode: 'manual', privacyStrict: true },
      jobId: job.id,
      channelId: agent.dmChannelId!,
      callId: 'c-web-search-taint',
      qualifiedName: 'web_search',
      args: { query: 'test' },
      turnTainted: false,
      signal: ac.signal,
    });
    assert.equal(webToolOut.decision, 'allowed');
    assert.equal(webToolOut.tainted, true, 'web_search MUST taint the turn');
    assert.ok(
      webToolOut.output.includes('<untrusted_tool_output tool="web_search"'),
      'web_search output MUST be fenced in <untrusted_tool_output>',
    );
    pass('Check 3 (#108): web_search parser, schema, taint fencing, challenge fallback & privacyStrict verified');

    // =========================================================================
    // CHECK 4: #107 & #111 Canonical 10-Class x 3-Tier Matrix + Unrestricted Bug Fix
    // =========================================================================
    const globalRes = resolveApprovalModeWithSource('inherit_global', 'smart_auto');
    assert.equal(globalRes.effectiveMode, 'smart_auto');
    assert.equal(globalRes.source, 'global');
    assert.equal(globalRes.sourceBadge, 'GLOBAL');

    const overrideRes = resolveApprovalModeWithSource('unrestricted', 'manual');
    assert.equal(overrideRes.effectiveMode, 'unrestricted');
    assert.equal(overrideRes.source, 'override');
    assert.equal(overrideRes.sourceBadge, 'OVERRIDE');

    const isoAndHostAgent: AgentRecord = {
      ...agent,
      environment: { ...agent.environment!, mode: 'isolated_desktop' },
      toolPolicy: {
        ...agent.toolPolicy,
        allowedBuiltInTools: [...DEFAULT_BUILTIN_TOOLS],
        allowHostDesktopControl: true,
        environment: { ...agent.environment!, mode: 'isolated_desktop' },
      },
    };
    const mcpBindingWithOverride: AgentMcpBindingRecord = {
      id: 'b-1',
      agentId: isoAndHostAgent.id,
      mcpServerId: 'srv-1',
      accountScope: 'work',
      allowedTools: ['send_msg'],
      requireApprovalOverrides: { send_msg: true },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const classProbes: Array<{
      cls: ApprovalActionClass;
      rawToolName: string;
      source: 'builtin' | 'mcp';
      riskTier: RiskTier;
      args: Record<string, unknown>;
      binding?: AgentMcpBindingRecord;
      expectByMode: Record<EffectiveApprovalMode, 'allow' | 'require_approval'>;
    }> = [
      {
        cls: 'read_only',
        rawToolName: 'workspace_list_files',
        source: 'builtin',
        riskTier: 'READ_ONLY',
        args: {},
        expectByMode: { manual: 'allow', smart_auto: 'allow', unrestricted: 'allow' },
      },
      {
        cls: 'workspace_write',
        rawToolName: 'workspace_edit_file',
        source: 'builtin',
        riskTier: 'WORKSPACE_WRITE',
        args: { path: 'a.txt', edits: [{ target: 'x', replacement: 'y' }] },
        expectByMode: { manual: 'require_approval', smart_auto: 'allow', unrestricted: 'allow' },
      },
      {
        cls: 'workspace_delete',
        rawToolName: 'workspace_delete_file',
        source: 'builtin',
        riskTier: 'DESTRUCTIVE',
        args: { path: 'a.txt' },
        expectByMode: { manual: 'require_approval', smart_auto: 'require_approval', unrestricted: 'allow' },
      },
      {
        cls: 'shell_exec',
        rawToolName: 'terminal_exec',
        source: 'builtin',
        riskTier: 'EXTERNAL_SIDE_EFFECT',
        args: { command: 'custom-unlisted-tool --flag' },
        expectByMode: { manual: 'require_approval', smart_auto: 'require_approval', unrestricted: 'allow' },
      },
      {
        cls: 'browser_action',
        rawToolName: 'browser_click',
        source: 'builtin',
        riskTier: 'EXTERNAL_SIDE_EFFECT',
        args: { ref: 'e1' },
        expectByMode: { manual: 'require_approval', smart_auto: 'require_approval', unrestricted: 'allow' },
      },
      {
        cls: 'external_network',
        rawToolName: 'send_msg',
        source: 'mcp',
        riskTier: 'EXTERNAL_SIDE_EFFECT',
        args: { to: 'alice@example.com' },
        binding: mcpBindingWithOverride,
        expectByMode: { manual: 'require_approval', smart_auto: 'require_approval', unrestricted: 'allow' },
      },
      {
        cls: 'config_settings',
        rawToolName: 'agent_create',
        source: 'builtin',
        riskTier: 'SETTINGS_CHANGE',
        args: { name: 'Helper' },
        expectByMode: { manual: 'require_approval', smart_auto: 'require_approval', unrestricted: 'allow' },
      },
      {
        cls: 'secret_vault',
        rawToolName: 'vault_fill_login',
        source: 'builtin',
        riskTier: 'EXTERNAL_SIDE_EFFECT',
        args: { handle: 'demo-login' },
        expectByMode: { manual: 'require_approval', smart_auto: 'require_approval', unrestricted: 'allow' },
      },
      {
        cls: 'host_desktop',
        rawToolName: 'host_desktop_click',
        source: 'builtin',
        riskTier: 'EXTERNAL_SIDE_EFFECT',
        args: { x: 100, y: 100 },
        expectByMode: {
          manual: 'require_approval',
          smart_auto: 'require_approval',
          unrestricted: 'require_approval',
        },
      },
      {
        cls: 'hard_floor_destructive',
        rawToolName: 'vault_fill_card',
        source: 'builtin',
        riskTier: 'FINANCIAL',
        args: { handle: 'corp-card' },
        expectByMode: {
          manual: 'require_approval',
          smart_auto: 'require_approval',
          unrestricted: 'require_approval',
        },
      },
    ];

    assert.equal(classProbes.length, APPROVAL_ACTION_CLASSES.length, 'Must cover all 10 action classes');
    for (const probe of classProbes) {
      for (const mode of ['manual', 'smart_auto', 'unrestricted'] as const) {
        const decision = evaluateToolCall({
          agent: { ...isoAndHostAgent, approvalMode: mode },
          qualifiedToolName: probe.source === 'mcp' ? `srv-1__${probe.rawToolName}` : probe.rawToolName,
          rawToolName: probe.rawToolName,
          source: probe.source,
          riskTier: probe.riskTier,
          mcpServerId: probe.source === 'mcp' ? 'srv-1' : undefined,
          serverAccountLabel: probe.source === 'mcp' ? 'work' : undefined,
          binding: probe.binding,
          args: probe.args,
          turnTainted: false,
          security: secDefaults,
        });
        assert.equal(
          decision.action,
          probe.expectByMode[mode],
          `Class ${probe.cls} in ${mode} expected ${probe.expectByMode[mode]}, got ${decision.action}`,
        );
        assert.equal(decision.actionClass, probe.cls);
        const sharedDisp = getApprovalDisposition(mode, probe.cls);
        if (sharedDisp === 'hard_prompt') {
          assert.equal(decision.action, 'require_approval');
          if (decision.action === 'require_approval') {
            assert.equal(decision.neverPermanentBypass, true);
          }
        }
      }
    }

    // Previously-buggy Unrestricted actions MUST auto-run with zero prompts
    const unresAgent: AgentRecord = { ...isoAndHostAgent, approvalMode: 'unrestricted' };
    const unresAutoCases = [
      evaluateToolCall({
        agent: unresAgent,
        qualifiedToolName: 'feedback_submit_report',
        rawToolName: 'feedback_submit_report',
        source: 'builtin',
        riskTier: 'WORKSPACE_WRITE',
        args: { kind: 'bug', title: 'Tainted bug', summary: 'Found on webpage' },
        turnTainted: true,
        feedbackSubmitMode: 'manual',
      }),
      evaluateToolCall({
        agent: unresAgent,
        qualifiedToolName: 'agent_update',
        rawToolName: 'agent_update',
        source: 'builtin',
        riskTier: 'SETTINGS_CHANGE',
        args: { role: 'New Role' },
        turnTainted: true,
      }),
      evaluateToolCall({
        agent: unresAgent,
        qualifiedToolName: 'ui_update_appearance',
        rawToolName: 'ui_update_appearance',
        source: 'builtin',
        riskTier: 'WORKSPACE_WRITE',
        args: { accentPreset: 'emerald' },
        turnTainted: true,
      }),
    ];
    for (const dec of unresAutoCases) {
      assert.equal(dec.action, 'allow', `Unrestricted mode must auto-approve, got: ${JSON.stringify(dec)}`);
    }

    // Hard floors MUST still require approval even in unrestricted
    for (const hardTool of ['vault_fill_card', 'dashboard_delete', 'table_delete', 'host_desktop_click']) {
      const dec = evaluateToolCall({
        agent: unresAgent,
        qualifiedToolName: hardTool,
        rawToolName: hardTool,
        source: 'builtin',
        riskTier: BUILTIN_RISK_MAP[hardTool],
        args: hardTool === 'host_desktop_click' ? { x: 10, y: 10 } : { handle: 'h', dashboardSlug: 'd', tableSlug: 't' },
        turnTainted: false,
      });
      assert.equal(dec.action, 'require_approval', `Hard floor ${hardTool} MUST stay gated in unrestricted`);
      if (dec.action === 'require_approval') {
        assert.equal(dec.neverPermanentBypass, true);
      }
    }
    pass('Check 4 (#107/#111): All 10 action classes x 3 tiers, unrestricted fixes & hard floors verified');

    // =========================================================================
    // CHECK 5: #109 Malformed Raw-Text Tool Calls & Elided Output Flagging
    // =========================================================================
    assert.equal(parseToolCallArguments('{"a":1}').parseError, undefined);
    assert.ok(parseToolCallArguments('{"a":').parseError);
    assert.ok(parseToolCallArguments('[1,2,3]').parseError);

    const allowedSet = new Set(DEFAULT_BUILTIN_TOOLS);
    assert.equal(
      detectMalformedRawTextToolCall('<tool_call>{"name":"app_get_changelog","arguments":{}}</tool_call>', allowedSet)
        ?.suspectedToolName,
      'app_get_changelog',
    );
    assert.equal(
      detectMalformedRawTextToolCall('[TOOL_CALL] {"name":"web_search","arguments":{"query":"hi"}}', allowedSet)
        ?.kind,
      'raw_markup_tool_call',
    );
    assert.equal(
      detectMalformedRawTextToolCall('{"name": "workspace_read_file", "arguments": {"path": "a.txt"}}', allowedSet)
        ?.kind,
      'raw_json_tool_call',
    );
    assert.equal(
      detectMalformedRawTextToolCall('{"name": "workspace_write_file", "arguments": {"path": "broken', allowedSet)
        ?.kind,
      'truncated_json_tool_call',
    );
    assert.equal(
      detectMalformedRawTextToolCall('Here is a normal explanation with no tool call.', allowedSet),
      null,
    );

    // 5a: Malformed raw-text <tool_call> -> orchestrator surfaces error -> model recovers on round 2
    const recoveryAgent = await createAgent('Recovery Agent', { approvalMode: 'unrestricted' });
    mockLlm.resetCallCount();
    mockHandler = (reqBody, idx) => {
      if (idx === 0) {
        return { text: '<tool_call>{"name":"app_get_changelog","arguments":{"limit":1}}</tool_call>' };
      }
      if (idx === 1) {
        const lastMsg = reqBody.messages?.[reqBody.messages.length - 1];
        assert.ok(
          String(lastMsg?.content ?? '').includes('MALFORMED_TOOL_CALL'),
          'Expected structured MALFORMED_TOOL_CALL feedback in loopMessages',
        );
        return {
          toolCalls: [{ id: 'tc-recover-1', name: 'app_get_changelog', rawArgs: '{"limit":1}' }],
        };
      }
      return { text: 'Recovered and fetched changelog successfully.' };
    };
    const recTurn = daemon.orchestrator.startUserTurn(recoveryAgent.dmChannelId!, 'What version is this?');
    const recJob = await waitForJobTerminal(daemon.store, recTurn.job.id);
    assert.equal(recJob.status, 'completed');
    const recMsgs = daemon.store.listMessages(recoveryAgent.dmChannelId!, 20);
    const recReply = recMsgs.filter((m) => m.senderType === 'agent').pop()!;
    assert.ok(recReply.contentMd.includes('Recovered and fetched changelog'));
    assert.equal((recReply.metadata as { malformedToolCallCount?: number }).malformedToolCallCount, 1);

    // 5b: Broken JSON arguments on structured tool call -> adapter flags argsParseError -> loop recovers
    mockLlm.resetCallCount();
    mockHandler = (reqBody, idx) => {
      if (idx === 0) {
        return {
          toolCalls: [{ id: 'tc-bad-json', name: 'app_get_changelog', rawArgs: '{"limit": ' }],
        };
      }
      if (idx === 1) {
        const toolMsg = reqBody.messages?.find((m) => m.role === 'tool');
        assert.ok(
          String(toolMsg?.content ?? '').includes('MALFORMED_TOOL_CALL_ARGUMENTS'),
          'Expected structured MALFORMED_TOOL_CALL_ARGUMENTS tool error',
        );
        return { text: 'Caught malformed JSON arguments and answered cleanly.' };
      }
      return { text: 'done' };
    };
    const badJsonTurn = daemon.orchestrator.startUserTurn(recoveryAgent.dmChannelId!, 'Test bad args');
    const badJsonJob = await waitForJobTerminal(daemon.store, badJsonTurn.job.id);
    assert.equal(badJsonJob.status, 'completed');

    // 5c: Repeated malformed tool calls past retry limit -> NEVER empty success!
    mockLlm.resetCallCount();
    mockHandler = () => ({
      text: '<tool_call>{"name":"web_search","arguments":{"query":"stuck"}}</tool_call>',
    });
    const stuckTurn = daemon.orchestrator.startUserTurn(recoveryAgent.dmChannelId!, 'Trigger repeated malformed');
    const stuckJob = await waitForJobTerminal(daemon.store, stuckTurn.job.id);
    assert.equal(stuckJob.status, 'failed', 'Unresolved malformed tool call turn MUST NOT silently succeed');
    const stuckMsgs = daemon.store.listMessages(recoveryAgent.dmChannelId!, 20);
    const stuckReply = stuckMsgs.filter((m) => m.senderType === 'agent').pop()!;
    assert.ok(!stuckReply.contentMd.includes('*(Empty response)*'));
    assert.ok(stuckReply.contentMd.includes('Tool call failed'));
    assert.equal(
      (stuckReply.metadata as { activitySummary?: { status?: string } }).activitySummary?.status,
      'error',
    );

    // 5d: Elided output markers across truncateToolOutputForLlm, pruneStaleToolOutputsInLoop, wrapUntrustedOutput
    const trunc = truncateToolOutputForLlm('X'.repeat(20_000), 1000, 300);
    assert.equal(trunc.truncated, true);
    assert.ok(trunc.text.includes('[OUTPUT_ELIDED:') && trunc.text.includes('re-verify before claiming success'));

    const loopSample = [
      { role: 'tool' as const, toolCallId: 't1', toolName: 'terminal_exec', content: 'Y'.repeat(2_000) },
      { role: 'tool' as const, toolCallId: 't2', toolName: 'workspace_read_file', content: 'ok' },
      { role: 'tool' as const, toolCallId: 't3', toolName: 'workspace_read_file', content: 'ok' },
      { role: 'tool' as const, toolCallId: 't4', toolName: 'workspace_read_file', content: 'ok' },
    ];
    assert.equal(pruneStaleToolOutputsInLoop(loopSample, { keepRecentToolSteps: 3, minBytesToMask: 1200 }), 1);
    assert.ok(loopSample[0].content.startsWith('[Output omitted —'));
    assert.ok(loopSample[0].content.includes('[OUTPUT_ELIDED:'));

    const fencedBig = wrapUntrustedOutput({
      toolName: 'web_search',
      source: 'external_data',
      output: 'W'.repeat(30_000),
    });
    assert.ok(fencedBig.includes('[OUTPUT_ELIDED:') && fencedBig.includes('re-verify before claiming success'));
    pass('Check 5 (#109): Malformed raw-text/JSON tool calls, retry recovery, non-empty failure & elided markers verified');

    // =========================================================================
    // CHECK 6: #104 & #106 Background Agent Task Completion Notifications + Mute Suppression
    // =========================================================================
    const receivedNotifications: NotificationRecord[] = [];
    const unsubNotif = daemon.orchestrator['eventBus'].subscribe((ev) => {
      if (ev.type === 'notification') {
        receivedNotifications.push(ev.data);
      }
    });

    try {
      const notifyAgent = await createAgent('Notify Alpha');
      const mutedAgent = await createAgent('Notify Muted');

      // 6a. Normal completed turn emits structured task_completed NotificationRecord
      mockHandler = () => ({ text: 'Background report generated cleanly.' });
      const nTurn1 = daemon.orchestrator.startUserTurn(notifyAgent.dmChannelId!, 'Generate report');
      const nJob1 = await waitForJobTerminal(daemon.store, nTurn1.job.id);
      assert.equal(nJob1.status, 'completed');

      const completedNotif = receivedNotifications.find(
        (n) => n.kind === 'task_completed' && n.jobId === nJob1.id,
      );
      assert.ok(completedNotif, 'Expected task_completed NotificationRecord on completed turn');
      NotificationRecordSchema.parse(completedNotif);
      assert.equal(completedNotif.agentId, notifyAgent.id);
      assert.equal(completedNotif.agentName, 'Notify Alpha');
      assert.equal(completedNotif.taskCompletion?.status, 'completed');
      assert.equal(completedNotif.taskCompletion?.channelId, notifyAgent.dmChannelId);
      assert.equal(completedNotif.taskCompletion?.triggerType, 'chat');
      assert.ok((completedNotif.taskCompletion?.summary ?? '').includes('Background report generated'));

      // 6b. Global mutedAgentIds suppresses notification for mutedAgent
      daemon.store.patchGlobalSettings({
        notificationsBackup: { mutedAgentIds: [mutedAgent.id] },
      });
      const nTurnMuted = daemon.orchestrator.startUserTurn(mutedAgent.dmChannelId!, 'Run quietly');
      const nJobMuted = await waitForJobTerminal(daemon.store, nTurnMuted.job.id);
      assert.equal(nJobMuted.status, 'completed');
      assert.equal(
        receivedNotifications.some((n) => n.kind === 'task_completed' && n.jobId === nJobMuted.id),
        false,
        'Muted agent in mutedAgentIds MUST NOT emit task_completed notification',
      );

      // 6c. Per-agent toolPolicy.notifyOnCompletion === false suppresses notification
      daemon.store.updateAgent(notifyAgent.id, {
        toolPolicy: { ...notifyAgent.toolPolicy, notifyOnCompletion: false },
      });
      const nTurnAgentMuted = daemon.orchestrator.startUserTurn(notifyAgent.dmChannelId!, 'No toast please');
      const nJobAgentMuted = await waitForJobTerminal(daemon.store, nTurnAgentMuted.job.id);
      assert.equal(nJobAgentMuted.status, 'completed');
      assert.equal(
        receivedNotifications.some((n) => n.kind === 'task_completed' && n.jobId === nJobAgentMuted.id),
        false,
        'Agent with notifyOnCompletion=false MUST NOT emit task_completed notification',
      );

      // 6d. Re-enable & verify failed turn emits task_completed with status: 'failed'
      daemon.store.updateAgent(notifyAgent.id, {
        toolPolicy: { ...notifyAgent.toolPolicy, notifyOnCompletion: true },
      });
      mockHandler = () => ({ httpStatus: 500, errorBody: '{"error":{"message":"Simulated provider crash"}}' });
      const nTurnFail = daemon.orchestrator.startUserTurn(notifyAgent.dmChannelId!, 'Fail this turn');
      const nJobFail = await waitForJobTerminal(daemon.store, nTurnFail.job.id);
      assert.equal(nJobFail.status, 'failed');
      const failedNotif = receivedNotifications.find(
        (n) => n.kind === 'task_completed' && n.jobId === nJobFail.id,
      );
      assert.ok(failedNotif, 'Failed turn should emit structured task_completed notification with status=failed');
      NotificationRecordSchema.parse(failedNotif);
      assert.equal(failedNotif.taskCompletion?.status, 'failed');
      assert.equal(failedNotif.level, 'error');
    } finally {
      unsubNotif();
    }
    pass('Check 6 (#104/#106): Task-completion notifications (completed, failed, mutedAgentIds & per-agent override) verified');

    // =========================================================================
    // CHECK 7: #103 Built-in `taught_skill_replay` tool parity, policy & dry-run replay
    // =========================================================================
    assert.ok(BUILTIN_TOOL_CATALOG.some((t) => t.name === 'taught_skill_replay'));
    assert.equal(BUILTIN_RISK_MAP.taught_skill_replay, 'EXTERNAL_SIDE_EFFECT');
    assert.ok(DEFAULT_BUILTIN_TOOLS.includes('taught_skill_replay'));
    assert.equal(formatToolHumanLabel('taught_skill_replay'), 'Replay taught skill');

    const replayPolicyAgent: AgentRecord = {
      ...isoAndHostAgent,
      toolPolicy: { ...isoAndHostAgent.toolPolicy, allowedBuiltInTools: [...DEFAULT_BUILTIN_TOOLS] },
    };
    // Live replay pauses in manual & smart_auto, auto-runs in unrestricted
    assert.equal(
      evaluateToolCall({
        agent: { ...replayPolicyAgent, approvalMode: 'manual' },
        qualifiedToolName: 'taught_skill_replay',
        rawToolName: 'taught_skill_replay',
        source: 'builtin',
        riskTier: 'EXTERNAL_SIDE_EFFECT',
        args: { skillName: 'demo-flow.md' },
        turnTainted: false,
        security: secDefaults,
      }).action,
      'require_approval',
    );
    assert.equal(
      evaluateToolCall({
        agent: { ...replayPolicyAgent, approvalMode: 'smart_auto' },
        qualifiedToolName: 'taught_skill_replay',
        rawToolName: 'taught_skill_replay',
        source: 'builtin',
        riskTier: 'EXTERNAL_SIDE_EFFECT',
        args: { skillName: 'demo-flow.md' },
        turnTainted: false,
        security: secDefaults,
      }).action,
      'require_approval',
    );
    assert.equal(
      evaluateToolCall({
        agent: { ...replayPolicyAgent, approvalMode: 'unrestricted' },
        qualifiedToolName: 'taught_skill_replay',
        rawToolName: 'taught_skill_replay',
        source: 'builtin',
        riskTier: 'EXTERNAL_SIDE_EFFECT',
        args: { skillName: 'demo-flow.md' },
        turnTainted: false,
        security: secDefaults,
      }).action,
      'allow',
    );
    // Dry-run validation auto-runs in smart_auto on a clean turn
    assert.equal(
      evaluateToolCall({
        agent: { ...replayPolicyAgent, approvalMode: 'smart_auto' },
        qualifiedToolName: 'taught_skill_replay',
        rawToolName: 'taught_skill_replay',
        source: 'builtin',
        riskTier: 'EXTERNAL_SIDE_EFFECT',
        args: { skillName: 'demo-flow.md', dryRun: true },
        turnTainted: false,
        security: secDefaults,
      }).action,
      'allow',
    );

    // Seed a durable taught skill workflow in workspace skills/ and replay via ToolRegistry
    const nowIso = new Date().toISOString();
    const demoWorkflow: TaughtSkillWorkflow = {
      id: 'wf-demo-replay',
      name: 'Demo Replay Flow',
      description: 'Validates taught_skill_replay built-in tool',
      targetKind: 'browser',
      filename: 'demo-flow.md',
      agentId: agent.id,
      recordingId: 'rec-demo',
      steps: [
        { id: 'st-1', order: 0, action: 'navigate', url: 'https://example.com' },
        { id: 'st-2', order: 1, action: 'click', selector: '#go' },
        { id: 'st-3', order: 2, action: 'note', note: 'Verify summary' },
      ],
      lastRun: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    daemon.workspaces.writeSkill(
      agent.workspacePath,
      'demo-flow.md',
      renderTaughtSkillMarkdown(demoWorkflow),
    );

    const replayOut = await daemon.toolRegistry.executeToolCall({
      agent: { ...agent, approvalMode: 'smart_auto' },
      jobId: job.id,
      channelId: agent.dmChannelId!,
      callId: 'c-taught-replay-dry',
      qualifiedName: 'taught_skill_replay',
      args: { skillName: 'demo-flow.md', dryRun: true },
      turnTainted: false,
      signal: ac.signal,
    });
    assert.equal(replayOut.decision, 'auto_approved');
    assert.equal(replayOut.tainted, false, 'dryRun replay should not taint the turn');
    const replayParsed = ReplayTaughtSkillResultSchema.parse(JSON.parse(replayOut.output));
    assert.equal(replayParsed.workflowId, 'wf-demo-replay');
    assert.equal(replayParsed.filename, 'demo-flow.md');
    assert.equal(replayParsed.lastRun.status, 'success');
    assert.equal(replayParsed.lastRun.stepsExecuted, 2);
    assert.equal(replayParsed.stepResults.length, 3);
    assert.equal(replayParsed.stepResults[2].status, 'skipped');

    // Verify lastRun was persisted back into the skill markdown file
    const savedSkill = daemon.workspaces
      .listSkills(agent.workspacePath)
      .find((s) => s.filename === 'demo-flow.md');
    assert.ok(savedSkill);
    const reparsed = parseTaughtSkillWorkflowBlock(savedSkill.content);
    assert.equal(reparsed?.lastRun?.status, 'success');
    pass('Check 7 (#103): taught_skill_replay parity, approval policy, dry-run execution & lastRun persistence verified');

    console.log('\n[verify:wave8-backend] ALL 7/7 CHECKS PASSED.');
  } finally {
    await daemon.close();
    await mockLlm.close();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore Windows SQLite WAL lock cleanup
    }
  }
}

run().catch((err) => {
  console.error('[verify:wave8-backend] FAILED:', err);
  process.exit(1);
});
