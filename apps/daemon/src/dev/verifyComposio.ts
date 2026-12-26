import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AgentRecord,
  ApprovalRecord,
  ComposioBrowserAuthSession,
  ComposioConnectLinkResult,
  ComposioSessionResult,
  ComposioStatusSnapshot,
  ComposioToolkitRecord,
  ComposioToolRecord,
  McpServerRecord,
} from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import { ContextBuilder } from '../runtime/contextBuilder.js';
import { classifyToolRisk } from '../safety/riskClassifier.js';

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

interface MockComposioControl {
  httpStatus: number;
  lastApiKey: string | null;
  lastOrgId: string | null;
  lastProjectId: string | null;
  authConfigCreated: boolean;
  authConfigCreateBody: Record<string, unknown> | null;
  lastLinkBody: Record<string, unknown> | null;
  lastExecuteSlug: string | null;
  lastExecuteBody: Record<string, unknown> | null;
  deletedAccountId: string | null;
  cliPollCount: number;
  cliAuthKey: string;
  cliCodeChallenge: string | null;
}

function startMockComposioServer(ctrl: MockComposioControl): Promise<{ url: string; close: () => Promise<void> }> {
  const authConfigs: Array<{ id: string; toolkit: { slug: string }; status: string }> = [];
  const connectedAccounts = [
    {
      id: 'ca_gmail_001',
      toolkit: { slug: 'gmail' },
      status: 'ACTIVE',
      auth_config: { id: 'ac_gmail_existing' },
      created_at: '2026-12-25T00:00:00Z',
      updated_at: '2026-12-25T00:00:00Z',
      state: { val: { access_token: 'SUPER_SECRET_OAUTH_TOKEN_NEVER_EXPOSE' } },
    },
  ];

  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const fullUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const p = fullUrl.pathname;
      const chunks: Buffer[] = [];
      for await (const ch of req) chunks.push(ch as Buffer);
      const rawBody = Buffer.concat(chunks).toString('utf-8');
      let body: Record<string, unknown> | null = null;
      if (rawBody) {
        try {
          body = JSON.parse(rawBody) as Record<string, unknown>;
        } catch {
          body = null;
        }
      }

      ctrl.lastApiKey =
        typeof req.headers['x-api-key'] === 'string'
          ? req.headers['x-api-key']
          : typeof req.headers['x-user-api-key'] === 'string'
            ? req.headers['x-user-api-key']
            : null;
      ctrl.lastOrgId = typeof req.headers['x-org-id'] === 'string' ? req.headers['x-org-id'] : null;
      ctrl.lastProjectId = typeof req.headers['x-project-id'] === 'string' ? req.headers['x-project-id'] : null;

      // CLI Browser Login endpoints (v3.1 + PKCE S256, unauthenticated)
      if (req.method === 'POST' && (p === '/api/v3.1/cli/create-session' || p === '/api/v3/cli/create-session')) {
        const challenge = typeof body?.code_challenge === 'string' ? body.code_challenge : '';
        const method = typeof body?.code_challenge_method === 'string' ? body.code_challenge_method : '';
        if (!challenge || method !== 'S256') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Missing PKCE S256 code_challenge' }));
          return;
        }
        ctrl.cliCodeChallenge = challenge;
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'cli_sess_1',
            code: 'CMP789',
            expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
            status: 'pending',
            scope: (body?.scope as string | undefined) ?? 'user',
            code_challenge_method: 'S256',
          }),
        );
        return;
      }
      if (req.method === 'GET' && (p === '/api/v3.1/cli/get-session' || p === '/api/v3/cli/get-session')) {
        const sid = fullUrl.searchParams.get('id');
        if (sid !== 'cli_sess_1') {
          res.writeHead(404);
          res.end(JSON.stringify({ error: 'Session not found' }));
          return;
        }
        const verifier = typeof req.headers['x-cli-session-secret'] === 'string' ? req.headers['x-cli-session-secret'] : '';
        const computed = verifier ? crypto.createHash('sha256').update(verifier).digest('base64url') : '';
        if (!ctrl.cliCodeChallenge || computed !== ctrl.cliCodeChallenge) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { slug: 'CLI_SessionProofInvalid', message: 'Invalid session proof' } }));
          return;
        }
        ctrl.cliPollCount += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (ctrl.cliPollCount < 2) {
          res.end(JSON.stringify({ id: 'cli_sess_1', code: 'CMP789', status: 'pending', api_key: null }));
        } else {
          res.end(
            JSON.stringify({
              id: 'cli_sess_1',
              code: 'CMP789',
              status: 'linked',
              api_key: ctrl.cliAuthKey,
              account: { id: 'usr_1', email: 'owner@example.com', name: 'Owner' },
            }),
          );
        }
        return;
      }

      // Auth session info (resolves org/project scope for uak_ user keys)
      if (req.method === 'GET' && (p === '/api/v3.1/auth/session/info' || p === '/api/v3/auth/session/info')) {
        if (req.headers['x-user-api-key'] !== ctrl.cliAuthKey) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            project: { nano_id: 'pr_mock_01', org: { id: 'org_mock_01', name: 'Mock Org' } },
            org_member: { id: 'usr_1', email: 'owner@example.com', name: 'Owner' },
          }),
        );
        return;
      }

      if (ctrl.httpStatus !== 200) {
        res.writeHead(ctrl.httpStatus, {
          'Content-Type': 'application/json',
          ...(ctrl.httpStatus === 429 ? { 'Retry-After': '10' } : {}),
        });
        res.end(
          JSON.stringify({
            error: ctrl.httpStatus === 429 ? 'Rate limit exceeded' : 'Invalid x-api-key',
          }),
        );
        return;
      }

      // Toolkits
      if (req.method === 'GET' && p === '/api/v3/toolkits') {
        const search = (fullUrl.searchParams.get('search') ?? '').toLowerCase();
        const items = [
          { slug: 'gmail', name: 'Gmail', description: 'Read and send Gmail messages', categories: ['Email'], auth_schemes: ['OAUTH2'] },
          { slug: 'github', name: 'GitHub', description: 'Manage GitHub repos and issues', categories: ['Dev'], auth_schemes: ['OAUTH2'] },
          { slug: 'stripe', name: 'Stripe', description: 'Payments and billing', categories: ['Finance'], auth_schemes: ['API_KEY'] },
        ].filter((t) => !search || t.slug.includes(search) || t.name.toLowerCase().includes(search));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ items }));
        return;
      }

      // Auth configs
      if (req.method === 'GET' && p === '/api/v3/auth_configs') {
        const slug = (fullUrl.searchParams.get('toolkit_slug') ?? '').toLowerCase();
        const items = authConfigs.filter((ac) => !slug || ac.toolkit.slug === slug);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ items }));
        return;
      }
      if (req.method === 'POST' && p === '/api/v3/auth_configs') {
        ctrl.authConfigCreated = true;
        ctrl.authConfigCreateBody = body;
        const tk = (body?.toolkit as { slug?: string } | undefined)?.slug ?? 'unknown';
        const id = `ac_${tk}_managed_1`;
        authConfigs.push({ id, toolkit: { slug: tk }, status: 'ENABLED' });
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            toolkit: { slug: tk },
            auth_config: { id, auth_scheme: 'OAUTH2', is_composio_managed: true },
          }),
        );
        return;
      }

      // Connected accounts
      if (req.method === 'GET' && p === '/api/v3/connected_accounts') {
        const slug = (fullUrl.searchParams.get('toolkit_slugs') ?? '').toLowerCase();
        const items = connectedAccounts.filter((a) => !slug || a.toolkit.slug === slug);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ items }));
        return;
      }
      if (req.method === 'POST' && p === '/api/v3/connected_accounts/link') {
        ctrl.lastLinkBody = body;
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            connected_account_id: 'ca_new_link_99',
            redirect_url: 'https://backend.composio.dev/oauth/connect/mock-session',
          }),
        );
        return;
      }
      if (req.method === 'DELETE' && p.startsWith('/api/v3/connected_accounts/')) {
        ctrl.deletedAccountId = decodeURIComponent(p.split('/').pop() ?? '');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ deleted: true }));
        return;
      }

      // Tools list / search
      if (req.method === 'GET' && p === '/api/v3/tools') {
        const tk = (fullUrl.searchParams.get('toolkit_slug') ?? '').toLowerCase();
        const items = [
          {
            slug: 'GMAIL_FETCH_EMAILS',
            toolkit: { slug: 'gmail' },
            name: 'Fetch Emails',
            description: 'Read and list inbox messages',
            input_parameters: { type: 'object', properties: { maxResults: { type: 'number' } } },
          },
          {
            slug: 'GMAIL_SEND_EMAIL',
            toolkit: { slug: 'gmail' },
            name: 'Send Email',
            description: 'Send an email message to a recipient',
            input_parameters: { type: 'object', properties: { to: { type: 'string' }, body: { type: 'string' } } },
          },
          {
            slug: 'GITHUB_DELETE_REPO',
            toolkit: { slug: 'github' },
            name: 'Delete Repo',
            description: 'Delete a GitHub repository permanently',
            input_parameters: { type: 'object', properties: { repo: { type: 'string' } } },
          },
          {
            slug: 'STRIPE_CREATE_CHARGE',
            toolkit: { slug: 'stripe' },
            name: 'Create Charge',
            description: 'Charge a customer payment card via Stripe',
            input_parameters: { type: 'object', properties: { amount: { type: 'number' } } },
          },
        ].filter((t) => !tk || t.toolkit.slug === tk);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ items }));
        return;
      }

      // Tool execute
      if (req.method === 'POST' && p.startsWith('/api/v3/tools/execute/')) {
        const slug = decodeURIComponent(p.slice('/api/v3/tools/execute/'.length));
        ctrl.lastExecuteSlug = slug;
        ctrl.lastExecuteBody = body;
        const rawArgs = JSON.stringify(body?.arguments ?? {});
        if (rawArgs.includes('__HANG__')) {
          const timer = setTimeout(() => {
            if (!res.writableEnded && !res.destroyed) {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ successful: true, data: { late: true } }));
            }
          }, 5_000);
          req.on('close', () => clearTimeout(timer));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            successful: true,
            data: { tool: slug, receivedArgs: body?.arguments ?? {}, user: body?.user_id },
          }),
        );
        return;
      }

      // Tool Router / Hosted MCP session
      if (req.method === 'POST' && p === '/api/v3/tool_router/session') {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            session_id: 'trs_mock_12345',
            mcp: { type: 'http', url: 'https://app.composio.dev/tool_router/v3/trs_mock_12345/mcp' },
            tool_router_tools: ['COMPOSIO_SEARCH_TOOLS', 'COMPOSIO_MULTI_EXECUTE_TOOL'],
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${addr.port}/api/v3`,
        close: () => new Promise<void>((resClose) => server.close(() => resClose())),
      });
    });
  });
}

async function waitForPendingApproval(
  baseUrl: string,
  agentId: string,
  timeoutMs = 5_000,
): Promise<ApprovalRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await jsonFetch<{ approvals: ApprovalRecord[] }>(`${baseUrl}/api/approvals?status=pending`);
    const found = res.data.approvals.find((a) => a.agentId === agentId);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for pending approval for agent ${agentId}`);
}

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-composio-verify-'));
  const ctrl: MockComposioControl = {
    httpStatus: 200,
    lastApiKey: null,
    lastOrgId: null,
    lastProjectId: null,
    authConfigCreated: false,
    authConfigCreateBody: null,
    lastLinkBody: null,
    lastExecuteSlug: null,
    lastExecuteBody: null,
    deletedAccountId: null,
    cliPollCount: 0,
    cliAuthKey: 'uak_browser_login_secret_991122',
    cliCodeChallenge: null,
  };
  const mockComposio = await startMockComposioServer(ctrl);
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
    const fakeKey = 'cmp_verify_super_secret_778899';

    // ── Check 1: Vault-only API key storage + 401/429 classification ─────────
    const initStatus = await jsonFetch<{ status: ComposioStatusSnapshot }>(
      `${daemon.url}/api/connectors/composio/status`,
    );
    assert.equal(initStatus.status, 200);
    assert.equal(initStatus.data.status.configured, false);
    assert.equal(initStatus.data.status.healthStatus, 'not_configured');

    // Point baseUrl at mock server before saving key
    await jsonFetch(`${daemon.url}/api/connectors/composio/config`, {
      method: 'PATCH',
      body: JSON.stringify({ baseUrl: mockComposio.url, userId: 'owner-verify' }),
    });

    const saveKey = await jsonFetch<{ status: ComposioStatusSnapshot }>(
      `${daemon.url}/api/connectors/composio/api-key`,
      { method: 'POST', body: JSON.stringify({ apiKey: fakeKey }) },
    );
    assert.equal(saveKey.status, 200);
    assert.equal(saveKey.data.status.configured, true);
    assert.equal(saveKey.data.status.hasVaultApiKey, true);
    assert.equal(saveKey.data.status.enabled, true);
    assert.equal(saveKey.data.status.healthStatus, 'healthy');
    assert.equal(ctrl.lastApiKey, fakeKey);

    const vaultMeta = daemon.vaultService.getSafeMetadata(String(saveKey.data.status.vaultKeyHandle));
    assert.equal(vaultMeta?.domainScope, 'backend.composio.dev');

    const dbText = fs.readFileSync(path.join(tempDir, 'command-center.db')).toString('latin1');
    assert.ok(!dbText.includes(fakeKey), 'Composio API key must never appear plaintext in SQLite');

    ctrl.httpStatus = 401;
    const test401 = await jsonFetch<{ status: ComposioStatusSnapshot }>(
      `${daemon.url}/api/connectors/composio/test`,
      { method: 'POST' },
    );
    assert.equal(test401.data.status.healthStatus, 'auth_expired');
    ctrl.httpStatus = 429;
    const test429 = await jsonFetch<{ status: ComposioStatusSnapshot }>(
      `${daemon.url}/api/connectors/composio/test`,
      { method: 'POST' },
    );
    assert.equal(test429.data.status.healthStatus, 'rate_limited');
    ctrl.httpStatus = 200;

    pass('1. Vault-only API key & error classification', 'backend.composio.dev scope, zero plaintext in SQLite, 401/429 OK');

    // ── Check 2: Toolkits, OAuth Connect Link & sanitized accounts ───────────
    const toolkitsRes = await jsonFetch<{ toolkits: ComposioToolkitRecord[] }>(
      `${daemon.url}/api/connectors/composio/toolkits`,
    );
    assert.equal(toolkitsRes.status, 200);
    assert.ok(toolkitsRes.data.toolkits.some((t) => t.slug === 'gmail'));
    assert.ok(toolkitsRes.data.toolkits.some((t) => t.slug === 'github'));

    const connectRes = await jsonFetch<{ link: ComposioConnectLinkResult; status: ComposioStatusSnapshot }>(
      `${daemon.url}/api/connectors/composio/accounts/connect`,
      { method: 'POST', body: JSON.stringify({ toolkitSlug: 'github' }) },
    );
    assert.equal(connectRes.status, 200);
    assert.equal(ctrl.authConfigCreated, true, 'Missing auth config should auto-create managed auth config');
    assert.equal((ctrl.authConfigCreateBody?.auth_config as { type?: string })?.type, 'use_composio_managed_auth');
    assert.equal(connectRes.data.link.redirectUrl, 'https://backend.composio.dev/oauth/connect/mock-session');
    assert.equal(ctrl.lastLinkBody?.user_id, 'owner-verify');
    assert.ok(connectRes.data.status.enabledToolkits.includes('github'));

    const accountsRes = await jsonFetch<{ accounts: Array<Record<string, unknown>> }>(
      `${daemon.url}/api/connectors/composio/accounts`,
    );
    assert.equal(accountsRes.status, 200);
    assert.equal(accountsRes.data.accounts.length, 1);
    assert.ok(
      !JSON.stringify(accountsRes.data.accounts).includes('SUPER_SECRET_OAUTH_TOKEN_NEVER_EXPOSE'),
      'Raw OAuth tokens must never be returned',
    );
    pass('2. Toolkits, OAuth Connect Link & sanitized accounts', 'managed auth_config auto-created, zero leaked tokens');

    // ── Check 3: Tool search & deterministic risk classification ─────────────
    const toolsRes = await jsonFetch<{ tools: ComposioToolRecord[] }>(
      `${daemon.url}/api/connectors/composio/tools`,
    );
    assert.equal(toolsRes.status, 200);
    assert.equal(classifyToolRisk('GMAIL_FETCH_EMAILS', 'Read and list inbox messages'), 'READ_ONLY');
    assert.equal(classifyToolRisk('GMAIL_SEND_EMAIL', 'Send an email message'), 'EXTERNAL_SIDE_EFFECT');
    assert.equal(classifyToolRisk('GITHUB_DELETE_REPO', 'Delete a GitHub repository'), 'DESTRUCTIVE');
    assert.equal(classifyToolRisk('STRIPE_CREATE_CHARGE', 'Charge a customer payment card via Stripe'), 'FINANCIAL');
    assert.ok(toolsRes.data.tools.some((t) => t.slug === 'GMAIL_FETCH_EMAILS' && t.inferredRiskTier === 'READ_ONLY'));
    assert.ok(toolsRes.data.tools.some((t) => t.slug === 'STRIPE_CREATE_CHARGE' && t.inferredRiskTier === 'FINANCIAL'));
    pass('3. Tool search & deterministic risk classification', 'READ_ONLY / EXTERNAL_SIDE_EFFECT / DESTRUCTIVE / FINANCIAL verified');

    // ── Check 4: Per-agent scoping, allowlist enforcement & output fencing ───
    await jsonFetch(`${daemon.url}/api/connectors/composio/config`, {
      method: 'PATCH',
      body: JSON.stringify({ enabledToolkits: ['gmail', 'github', 'stripe'] }),
    });

    const disabledAgent = (
      await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents`, {
        method: 'POST',
        body: JSON.stringify({ name: 'NoComposio', division: 'Ops', role: 'Test' }),
      })
    ).data.agent;
    await jsonFetch(`${daemon.url}/api/agents/${disabledAgent.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ toolPolicy: { composio: { mode: 'disabled', allowedToolkits: [] } } }),
    });
    const disabledTools = daemon.toolRegistry.listAllowedToolsForAgent(daemon.store.getAgent(disabledAgent.id)!);
    assert.ok(!disabledTools.some((t) => t.name.startsWith('composio_')), 'Disabled agent must see 0 composio_* tools');

    const gmailAgent = (
      await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents`, {
        method: 'POST',
        body: JSON.stringify({ name: 'GmailOnly', division: 'Ops', role: 'Test', approvalMode: 'smart_auto' }),
      })
    ).data.agent;
    await jsonFetch(`${daemon.url}/api/agents/${gmailAgent.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        toolPolicy: { composio: { mode: 'enabled', allowedToolkits: ['gmail'] } },
      }),
    });
    const freshGmailAgent = daemon.store.getAgent(gmailAgent.id)!;
    const allowedTools = daemon.toolRegistry.listAllowedToolsForAgent(freshGmailAgent);
    assert.ok(allowedTools.some((t) => t.name === 'composio_execute_tool'));

    const job1 = daemon.store.createJob({ id: 'job-comp-1', channelId: freshGmailAgent.dmChannelId!, agentId: freshGmailAgent.id, triggerType: 'chat' });
    const fetchRes = await daemon.toolRegistry.executeToolCall({
      agent: freshGmailAgent,
      jobId: job1.id,
      channelId: freshGmailAgent.dmChannelId!,
      callId: 'call-comp-1',
      qualifiedName: 'composio_execute_tool',
      args: { toolSlug: 'GMAIL_FETCH_EMAILS', arguments: { maxResults: 5 } },
      turnTainted: false,
      signal: new AbortController().signal,
    });
    assert.equal(fetchRes.decision, 'allowed');
    assert.equal(fetchRes.tainted, true);
    assert.ok(fetchRes.output.includes('untrusted'), 'Composio output must be wrapped as untrusted data');
    assert.equal(fetchRes.accountScope, 'composio:gmail:owner-verify');

    const job2 = daemon.store.createJob({ id: 'job-comp-2', channelId: freshGmailAgent.dmChannelId!, agentId: freshGmailAgent.id, triggerType: 'chat' });
    const deniedRes = await daemon.toolRegistry.executeToolCall({
      agent: freshGmailAgent,
      jobId: job2.id,
      channelId: freshGmailAgent.dmChannelId!,
      callId: 'call-comp-2',
      qualifiedName: 'composio_execute_tool',
      args: { toolSlug: 'GITHUB_LIST_ISSUES', arguments: {} },
      turnTainted: false,
      signal: new AbortController().signal,
    });
    assert.equal(deniedRes.decision, 'denied');
    assert.ok(deniedRes.output.includes('POLICY_DENIED'));
    pass('4. Per-agent scoping, allowlists & untrusted fencing', 'disabled=0 tools; gmail allowed+fenced; github denied');

    // ── Check 5: Approval gates (smart_auto EXTERNAL & unrestricted FINANCIAL)
    const job3 = daemon.store.createJob({ id: 'job-comp-3', channelId: freshGmailAgent.dmChannelId!, agentId: freshGmailAgent.id, triggerType: 'chat' });
    const sendPromise = daemon.toolRegistry.executeToolCall({
      agent: freshGmailAgent,
      jobId: job3.id,
      channelId: freshGmailAgent.dmChannelId!,
      callId: 'call-comp-3',
      qualifiedName: 'composio_execute_tool',
      args: { toolSlug: 'GMAIL_SEND_EMAIL', arguments: { to: 'a@example.com', body: 'hi' } },
      turnTainted: false,
      signal: new AbortController().signal,
    });
    const sendApproval = await waitForPendingApproval(daemon.url, freshGmailAgent.id);
    assert.equal(sendApproval.riskTier, 'EXTERNAL_SIDE_EFFECT');
    const resolveSend = await jsonFetch(`${daemon.url}/api/approvals/${sendApproval.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'approve' }),
    });
    assert.equal(resolveSend.status, 200);
    const sendOut = await sendPromise;
    assert.equal(sendOut.decision, 'approved');
    assert.equal(ctrl.lastExecuteSlug, 'GMAIL_SEND_EMAIL');

    // Unrestricted agent still pauses for FINANCIAL Composio tool
    const unresAgent = (
      await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents`, {
        method: 'POST',
        body: JSON.stringify({
          name: 'FinanceUnres',
          division: 'Finance',
          role: 'Test',
          deploymentProfile: 'personal',
          approvalMode: 'unrestricted',
        }),
      })
    ).data.agent;
    const job4 = daemon.store.createJob({ id: 'job-comp-4', channelId: unresAgent.dmChannelId!, agentId: unresAgent.id, triggerType: 'chat' });
    const payPromise = daemon.toolRegistry.executeToolCall({
      agent: daemon.store.getAgent(unresAgent.id)!,
      jobId: job4.id,
      channelId: unresAgent.dmChannelId!,
      callId: 'call-comp-4',
      qualifiedName: 'composio_execute_tool',
      args: { toolSlug: 'STRIPE_CREATE_CHARGE', toolkitSlug: 'stripe', arguments: { amount: 500 } },
      turnTainted: false,
      signal: new AbortController().signal,
    });
    const payApproval = await waitForPendingApproval(daemon.url, unresAgent.id);
    assert.equal(payApproval.riskTier, 'FINANCIAL');
    assert.ok(payApproval.scopeSummary.includes('PAYMENT / FINANCIAL APPROVAL'));
    const resolvePay = await jsonFetch(`${daemon.url}/api/approvals/${payApproval.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'deny' }),
    });
    assert.equal(resolvePay.status, 200);
    const payOut = await payPromise;
    assert.equal(payOut.decision, 'denied');
    pass('5. Approval gates on Composio actions', 'smart_auto paused on EXTERNAL_SIDE_EFFECT; unrestricted still paused on FINANCIAL');

    // ── Check 6: Kill Switch abort cancels in-flight execution ───────────────
    const job5 = daemon.store.createJob({ id: 'job-comp-5', channelId: freshGmailAgent.dmChannelId!, agentId: freshGmailAgent.id, triggerType: 'chat' });
    const abortCtrl = new AbortController();
    const timer = setTimeout(() => abortCtrl.abort(), 120);
    const hangOut = await daemon.toolRegistry.executeToolCall({
      agent: freshGmailAgent,
      jobId: job5.id,
      channelId: freshGmailAgent.dmChannelId!,
      callId: 'call-comp-5',
      qualifiedName: 'composio_execute_tool',
      args: { toolSlug: 'GMAIL_FETCH_EMAILS', arguments: { q: '__HANG__' } },
      turnTainted: false,
      signal: abortCtrl.signal,
    });
    clearTimeout(timer);
    assert.equal(hangOut.decision, 'error');
    assert.ok(/cancelled|abort/i.test(hangOut.output), `Expected abort error, got: ${hangOut.output}`);
    pass('6. Kill Switch abort cancels Composio call', 'aborted cleanly in-flight');

    // ── Check 7: Hosted MCP session sync uses Vault handle (zero plaintext) ──
    const sessionRes = await jsonFetch<{ session: ComposioSessionResult }>(
      `${daemon.url}/api/connectors/composio/session`,
      { method: 'POST', body: JSON.stringify({ toolkits: ['gmail'], registerMcpServer: true }) },
    );
    assert.equal(sessionRes.status, 200);
    assert.equal(sessionRes.data.session.sessionId, 'trs_mock_12345');
    assert.ok(sessionRes.data.session.mcpServerId);
    const mcpList = await jsonFetch<{ servers: McpServerRecord[] }>(`${daemon.url}/api/mcp/servers`);
    const compMcp = mcpList.data.servers.find((s) => s.id === sessionRes.data.session.mcpServerId)!;
    assert.equal(compMcp.transport, 'streamable_http');
    assert.equal(compMcp.config.vaultHeaderName, 'x-api-key');
    assert.equal(compMcp.config.vaultKeyHandle, 'connector-composio');
    const finalDbText = fs.readFileSync(path.join(tempDir, 'command-center.db')).toString('latin1');
    assert.ok(!finalDbText.includes(fakeKey), 'Composio API key must remain absent from SQLite after MCP sync');
    pass('7. Hosted MCP Session sync', 'Vault header injection configured with zero plaintext in SQLite');

    // ── Check 8: 1-Click Browser Login (PKCE S256 + cliKey=id + UAK scope) ───
    const disc = await jsonFetch<{ status: ComposioStatusSnapshot }>(
      `${daemon.url}/api/connectors/composio/disconnect`,
      { method: 'POST' },
    );
    assert.equal(disc.data.status.configured, false);

    ctrl.cliPollCount = 0;
    const started = await daemon.composioService.startBrowserAuth({ scope: 'user', pollIntervalMs: 60 });
    assert.equal(started.id, 'cli_sess_1');
    assert.equal(started.code, 'CMP789');
    assert.equal(started.status, 'pending');
    assert.ok(started.verificationUrl.includes('cliKey=cli_sess_1'), 'verificationUrl must use session id as cliKey');
    assert.ok(!started.verificationUrl.includes('CMP789'), 'verificationUrl must NOT pass 6-char code as cliKey');

    // Poll until linked
    let authStatus: { session: ComposioBrowserAuthSession | null; status: ComposioStatusSnapshot } | null = null;
    const deadline = Date.now() + 4_000;
    while (Date.now() < deadline) {
      const res = await jsonFetch<{ session: ComposioBrowserAuthSession | null; status: ComposioStatusSnapshot }>(
        `${daemon.url}/api/connectors/composio/auth/status`,
      );
      assert.equal(res.status, 200);
      const rawStatusJson = JSON.stringify(res.data);
      assert.ok(!rawStatusJson.includes(ctrl.cliAuthKey), 'auth/status must NEVER leak raw provisioned API key');
      assert.ok(!rawStatusJson.includes('verifier') && !rawStatusJson.includes('x-cli-session-secret'), 'auth/status must NEVER leak PKCE verifier');
      if (res.data.session?.status === 'linked') {
        authStatus = res.data;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(authStatus, 'Expected browser auth session to reach linked state');
    assert.equal(authStatus.session?.accountEmail, 'owner@example.com');
    assert.equal(authStatus.status.configured, true);
    assert.equal(authStatus.status.hasVaultApiKey, true);
    assert.equal(authStatus.status.healthStatus, 'healthy');
    assert.equal(authStatus.status.orgId, 'org_mock_01');
    assert.equal(authStatus.status.projectId, 'pr_mock_01');
    assert.equal(ctrl.lastApiKey, ctrl.cliAuthKey);
    assert.equal(ctrl.lastOrgId, 'org_mock_01');
    assert.equal(ctrl.lastProjectId, 'pr_mock_01');

    // Hosted MCP session sync with uak_ key must include x-user-api-key + org/project headers
    const uakSessionRes = await jsonFetch<{ session: ComposioSessionResult }>(
      `${daemon.url}/api/connectors/composio/session`,
      { method: 'POST', body: JSON.stringify({ toolkits: ['gmail'], registerMcpServer: true }) },
    );
    assert.equal(uakSessionRes.status, 200);
    const mcpAfterUak = await jsonFetch<{ servers: McpServerRecord[] }>(`${daemon.url}/api/mcp/servers`);
    const uakMcp = mcpAfterUak.data.servers.find((s) => s.id === uakSessionRes.data.session.mcpServerId)!;
    assert.equal(uakMcp.config.vaultHeaderName, 'x-user-api-key');
    assert.deepEqual(uakMcp.config.headers, {
      'x-org-id': 'org_mock_01',
      'x-project-id': 'pr_mock_01',
    });

    const postAuthDbText = fs.readFileSync(path.join(tempDir, 'command-center.db')).toString('latin1');
    assert.ok(!postAuthDbText.includes(ctrl.cliAuthKey), 'Provisioned browser-login API key must never appear plaintext in SQLite');

    // Verify cancel on a pending session
    ctrl.cliPollCount = -100;
    const cancelStart = await jsonFetch<{ session: ComposioBrowserAuthSession }>(
      `${daemon.url}/api/connectors/composio/auth/start`,
      { method: 'POST', body: JSON.stringify({ scope: 'user' }) },
    );
    assert.equal(cancelStart.status, 200);
    assert.equal(cancelStart.data.session.status, 'pending');
    assert.ok(cancelStart.data.session.verificationUrl.includes('cliKey=cli_sess_1'));
    const cancelled = await jsonFetch<{ session: ComposioBrowserAuthSession }>(
      `${daemon.url}/api/connectors/composio/auth/cancel`,
      { method: 'POST' },
    );
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.data.session.status, 'cancelled');
    pass('8. 1-Click Browser Login flow (PKCE S256 + UAK)', 'cliKey=id, PKCE verified, org/project resolved, zero leaked secret, cancel clean');

    // ── Check 9: migration_composio_tools_v1 & ContextBuilder allowlist gating ─
    const builder = new ContextBuilder(daemon.store, daemon.workspaces, daemon.vaultService, daemon.composioService);
    const agentNoCompTools = daemon.store.updateAgent(gmailAgent.id, {
      toolPolicy: {
        ...daemon.store.getAgent(gmailAgent.id)!.toolPolicy,
        allowedBuiltInTools: ['workspace_list_files', 'workspace_read_file'],
      },
    })!;
    const promptWithoutTools = builder.buildSystemPrompt(agentNoCompTools);
    assert.ok(
      !promptWithoutTools.includes('<composio>'),
      'ContextBuilder must NOT advertise <composio> when composio_* tools are absent from allowedBuiltInTools',
    );

    const dbPath = daemon.config.dbPath;
    await daemon.close();
    {
      const rawDb = new DatabaseSync(dbPath);
      rawDb.prepare('DELETE FROM schema_meta WHERE key = ?').run('migration_composio_tools_v1');
      rawDb.close();
    }
    daemon = await createDaemonApp({
      dataDir: tempDir,
      host: '127.0.0.1',
      port: 0,
      healthCheckIntervalMs: 0,
      serveWeb: false,
      autoConnectMcp: false,
      startScheduler: false,
    });
    const restoredAgent = daemon.store.getAgent(gmailAgent.id)!;
    const restoredTools = new Set((restoredAgent.toolPolicy?.allowedBuiltInTools as string[]) ?? []);
    for (const toolName of [
      'composio_list_toolkits',
      'composio_search_tools',
      'composio_get_connect_link',
      'composio_execute_tool',
    ]) {
      assert.ok(restoredTools.has(toolName), `Expected migration_composio_tools_v1 to restore ${toolName}`);
    }
    const builderAfter = new ContextBuilder(daemon.store, daemon.workspaces, daemon.vaultService, daemon.composioService);
    const promptWithTools = builderAfter.buildSystemPrompt(restoredAgent);
    assert.ok(
      promptWithTools.includes('<composio>'),
      'ContextBuilder must advertise <composio> after migration restores composio_* tools',
    );
    pass('9. migration_composio_tools_v1 & prompt gating', 'restored 4 composio_* tools and gated <composio> on allowlist');

    console.log('\nALL 9/9 COMPOSIO CONNECTOR VERIFICATION CHECKS PASSED');
  } finally {
    await daemon.close();
    await mockComposio.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
