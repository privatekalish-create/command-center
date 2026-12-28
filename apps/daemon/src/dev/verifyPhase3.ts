import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentRecord,
  ApprovalRecord,
  BrowserProfileRecord,
  JobRecord,
  MessageRecord,
  NotificationRecord,
  RoutineRecord,
  VaultHandleRecord,
  WebhookRecord,
} from '@command-center/shared';
import { computeNextRun, matchesCron, parseCronExpression } from '../automation/cronParser.js';
import { createDaemonApp } from '../index.js';
import { generateTotp } from '../vault/totp.js';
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

async function waitForJobDone(baseUrl: string, jobId: string, timeoutMs = 25_000): Promise<JobRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { data } = await jsonFetch<{ jobs: JobRecord[] }>(`${baseUrl}/api/jobs`);
    const job = data.jobs.find((j) => j.id === jobId);
    if (job && ['completed', 'failed', 'cancelled', 'quiet_exit'].includes(job.status)) {
      return job;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

async function waitForPendingApproval(baseUrl: string, jobId: string, timeoutMs = 20_000): Promise<ApprovalRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { data } = await jsonFetch<{ approvals: ApprovalRecord[] }>(`${baseUrl}/api/approvals?status=pending`);
    const found = data.approvals.find((a) => a.jobId === jobId);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`Timed out waiting for pending operator approval on job ${jobId}`);
}

function pass(name: string, detail?: string): void {
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function startTestLoginPortal(totpSeed: string, expectedPassword: string): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const urlPath = reqUrl.pathname;
    const cookies = req.headers.cookie ?? '';
    const loggedIn = cookies.includes('cc_portal_session=AUTHENTICATED_OK');

    if (req.method === 'GET' && urlPath === '/set-cookie') {
      const tag = reqUrl.searchParams.get('tag') ?? 'unknown';
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Set-Cookie': `cc_agent_tag=${encodeURIComponent(tag)}; Path=/; Max-Age=86400`,
      });
      res.end('<html><head><title>Cookie Set</title></head><body>COOKIE_SET</body></html>');
      return;
    }

    if (req.method === 'GET' && urlPath === '/whoami') {
      const match = cookies.match(/(?:^|;\s*)cc_agent_tag=([^;]+)/);
      const tag = match ? decodeURIComponent(match[1]) : 'NONE';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<html><head><title>WhoAmI</title></head><body>COOKIE=${escapeHtml(tag)}</body></html>`);
      return;
    }

    if (req.method === 'POST' && urlPath === '/login') {
      let body = '';
      for await (const c of req) body += c.toString('utf-8');
      const params = new URLSearchParams(body);
      const user = params.get('username');
      const passVal = params.get('password');
      const totpVal = params.get('totp');
      const expectedTotp = generateTotp(totpSeed);

      if (user === 'commander@local' && passVal === expectedPassword && totpVal === expectedTotp) {
        res.writeHead(200, {
          'Content-Type': 'text/html',
          'Set-Cookie': 'cc_portal_session=AUTHENTICATED_OK; Path=/; HttpOnly; Max-Age=86400',
        });
        res.end('<html><head><title>Portal Dashboard</title></head><body><h1>PORTAL_LOGIN_SUCCESS</h1><p>Welcome back, Commander.</p></body></html>');
        return;
      }
      res.writeHead(401, { 'Content-Type': 'text/html' });
      res.end('<html><head><title>Login Failed</title></head><body><h1>INVALID_CREDENTIALS</h1></body></html>');
      return;
    }

    if (loggedIn) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><head><title>Portal Dashboard</title></head><body><h1>SESSION_PERSISTED_OK</h1></body></html>');
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`
      <html>
        <head><title>Portal Login</title></head>
        <body>
          <h1>UNAUTHENTICATED_LOGIN_PAGE</h1>
          <form method="POST" action="/login">
            <input id="username" name="username" type="text" placeholder="username" />
            <input id="password" name="password" type="password" placeholder="password" />
            <input id="totp" name="totp" type="text" placeholder="2FA code" />
            <button id="login-btn" type="submit">Sign In</button>
          </form>
        </body>
      </html>
    `);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-phase3-verify-'));
  const prevPass = process.env.CC_VAULT_PASSPHRASE;
  process.env.CC_VAULT_PASSPHRASE = 'phase3-test-passphrase-only';

  const superSecretPass = 'UltraSecret-VaultTest-98765!';
  const totpSeed = 'JBSWY3DPEHPK3PXP'; // RFC standard Base32 test seed
  const portal = await startTestLoginPortal(totpSeed, superSecretPass);
  const mock = await startMockOpenAIServer({ port: 0, delayMs: 40 });
  const daemon = await createDaemonApp({
    dataDir: tempDir,
    host: '127.0.0.1',
    port: 0,
    healthCheckIntervalMs: 0,
    serveWeb: false,
    autoConnectMcp: false,
    startScheduler: false,
  });

  const receivedNotifications: NotificationRecord[] = [];
  const receivedBrowserStates: BrowserProfileRecord[] = [];
  const sseAbort = new AbortController();
  const sseTask = (async () => {
    try {
      const res = await fetch(`${daemon.url}/api/events`, { signal: sseAbort.signal });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let sep = buf.indexOf('\n\n');
        while (sep !== -1) {
          const block = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          sep = buf.indexOf('\n\n');
          const dataLine = block.split('\n').find((l) => l.startsWith('data:'));
          if (!dataLine) continue;
          try {
            const ev = JSON.parse(dataLine.slice(5).trim()) as { type: string; data: unknown };
            if (ev.type === 'notification') receivedNotifications.push(ev.data as NotificationRecord);
            if (ev.type === 'browser_state') receivedBrowserStates.push(ev.data as BrowserProfileRecord);
          } catch {}
        }
      }
    } catch {}
  })();

  try {
    // 1. Cron parser validation, matching & computeNextRun
    const parsed = parseCronExpression('15 9 * * 1-5');
    assert.ok(matchesCron(parsed, new Date('2026-12-23T09:15:00Z'), 'UTC')); // Wednesday
    assert.ok(!matchesCron(parsed, new Date('2026-12-26T09:15:00Z'), 'UTC')); // Saturday
    const nextRun = computeNextRun('*/5 * * * *', new Date('2026-12-23T10:02:10Z'), 'UTC');
    assert.equal(nextRun, '2026-12-23T10:05:00.000Z');
    pass('1. Cron parser & nextRun computation', `next=${nextRun}`);

    // Configure local provider
    await jsonFetch(`${daemon.url}/api/providers/local-openai-default`, {
      method: 'PATCH',
      body: JSON.stringify({
        config: { baseUrl: mock.baseUrl, model: 'local-model', contextWindow: 32768, apiKey: '' },
        maxSlots: 2,
        enabled: true,
      }),
    });
    await jsonFetch(`${daemon.url}/api/providers/local-openai-default/health`, { method: 'POST' });

    const { data: agentsData } = await jsonFetch<{ agents: AgentRecord[] }>(`${daemon.url}/api/agents`);
    const engineer = agentsData.agents.find((a) => a.slug === 'engineer')!;
    const researcher = agentsData.agents.find((a) => a.slug === 'researcher')!;
    assert.ok(engineer.dmChannelId && researcher.dmChannelId);

    // 2. Encrypted Local Vault AES-256-GCM + zero plaintext in vault.enc/SQLite + allowlist
    const vCreate = await jsonFetch<{ handle: VaultHandleRecord }>(`${daemon.url}/api/vault/handles`, {
      method: 'POST',
      body: JSON.stringify({
        handle: 'work-portal',
        label: 'Local Test Portal',
        kind: 'login',
        domainScope: '127.0.0.1',
        username: 'commander@local',
        password: superSecretPass,
        totpSecret: totpSeed,
        allowedAgentIds: [engineer.id],
      }),
    });
    assert.equal(vCreate.status, 201);
    assert.equal(vCreate.data.handle.hasPassword, true);
    assert.equal(vCreate.data.handle.hasTotp, true);

    const vaultFileText = fs.readFileSync(path.join(tempDir, 'vault.enc'), 'utf-8');
    assert.ok(!vaultFileText.includes(superSecretPass), 'vault.enc must NOT contain plaintext password');
    assert.ok(!vaultFileText.includes(totpSeed), 'vault.enc must NOT contain plaintext TOTP seed');
    assert.ok(vaultFileText.includes('aes-256-gcm'));

    const dbBuf = fs.readFileSync(path.join(tempDir, 'command-center.db')).toString('latin1');
    assert.ok(!dbBuf.includes(superSecretPass), 'SQLite DB must NOT contain plaintext password');
    assert.ok(!dbBuf.includes(totpSeed), 'SQLite DB must NOT contain plaintext TOTP seed');

    // Enforce agent allowlist & domain scope mismatch
    assert.throws(() => daemon.vaultService.resolveForRuntime('work-portal', researcher.id, '127.0.0.1'), /VAULT DENIED/);
    assert.throws(() => daemon.vaultService.resolveForRuntime('work-portal', engineer.id, 'evil.example.com'), /DOMAIN MISMATCH/);
    pass('2. Vault AES-256-GCM, zero-plaintext DB & scoping', 'enforced agent allowlist + domain mismatch');

    // 3. RFC 6238 TOTP generation
    const code = generateTotp(totpSeed);
    assert.match(code, /^\d{6}$/);
    pass('3. RFC 6238 TOTP generation', `generated 6-digit code`);

    // 4. Cron routine quiet_exit vs actionable alert notification
    const { data: qRtn } = await jsonFetch<{ routine: RoutineRecord }>(`${daemon.url}/api/routines`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Quiet Status Poll',
        agentId: engineer.id,
        cronExpr: '0 * * * *',
        timezone: 'UTC',
        promptMd: 'QUIET_CHECK',
        quietExitEnabled: true,
        enabled: true,
      }),
    });
    const beforeMsgs = (await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`)).data.messages.length;
    const beforeNotifs = receivedNotifications.length;
    const { data: qRun } = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/routines/${qRtn.routine.id}/run`, { method: 'POST' });
    const qJob = await waitForJobDone(daemon.url, qRun.job.id);
    assert.equal(qJob.status, 'quiet_exit');
    await new Promise((r) => setTimeout(r, 150));
    const afterQuietMsgs = (await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`)).data.messages.length;
    assert.equal(afterQuietMsgs, beforeMsgs, 'quiet_exit must NOT post chat spam');
    assert.equal(receivedNotifications.length, beforeNotifs, 'quiet_exit must NOT fire notifications');

    const { data: aRtn } = await jsonFetch<{ routine: RoutineRecord }>(`${daemon.url}/api/routines`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Actionable Alert Poll',
        agentId: engineer.id,
        cronExpr: '30 * * * *',
        timezone: 'UTC',
        promptMd: 'ACTION_ALERT_CHECK — summarize urgent items',
        quietExitEnabled: true,
        enabled: true,
      }),
    });
    const { data: aRun } = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/routines/${aRtn.routine.id}/run`, { method: 'POST' });
    const aJob = await waitForJobDone(daemon.url, aRun.job.id);
    assert.equal(aJob.status, 'completed');
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(receivedNotifications.length > beforeNotifs, 'Actionable routine must emit notification');
    pass('4. Cron quiet_exit & alert notifications', 'silent exit suppressed spam; alert notified');

    // 5. Local webhook secret auth (401 invalid, 202 valid) + untrusted taint forcing operator approval on write
    await jsonFetch(`${daemon.url}/api/agents/${engineer.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        toolPolicy: {
          allowedBuiltInTools: [
            'workspace_list_files',
            'workspace_read_file',
            'workspace_write_file',
            'workspace_delete_file',
            'memory_search',
            'memory_save',
            'report_quiet_exit',
            'browser_navigate',
            'browser_snapshot',
            'browser_click',
            'browser_vault_fill',
            'browser_request_takeover',
          ],
          autoApproveWorkspaceWrites: true,
          maxToolSteps: 8,
        },
      }),
    });

    const { data: hookRes } = await jsonFetch<{ webhook: WebhookRecord; secret: string }>(`${daemon.url}/api/webhooks`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Test Hook',
        agentId: engineer.id,
        promptTemplate: 'WEBHOOK_WRITE_CHECK\n{{payload}}',
        quietExitEnabled: true,
        enabled: true,
      }),
    });
    const badAuth = await jsonFetch(`${daemon.url}/hooks/${hookRes.webhook.slug}`, {
      method: 'POST',
      headers: { 'X-Webhook-Secret': 'wrong-secret' },
      body: JSON.stringify({ event: 'test' }),
    });
    assert.equal(badAuth.status, 401);

    const goodAuth = await jsonFetch<{ ok: boolean; jobId: string }>(`${daemon.url}/hooks/${hookRes.webhook.slug}`, {
      method: 'POST',
      headers: { 'X-Webhook-Secret': hookRes.secret },
      body: JSON.stringify({ event: 'deploy', note: 'untrusted external payload' }),
    });
    assert.equal(goodAuth.status, 202);
    const whkApproval = await waitForPendingApproval(daemon.url, goodAuth.data.jobId);
    assert.equal(whkApproval.toolName, 'workspace_write_file');
    assert.match(whkApproval.scopeSummary, /tainted/i);
    await jsonFetch(`${daemon.url}/api/approvals/${whkApproval.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'deny', note: 'Testing webhook taint' }),
    });
    await waitForJobDone(daemon.url, goodAuth.data.jobId);
    pass('5. Webhook auth & automatic taint', 'rejected 401, accepted 202, forced operator approval');

    // 6. Real Playwright browser login using browser_vault_fill (zero secret leak!) + profile isolation
    const loginTurn = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: `TEST_TOOL:browser_login:${portal.url}` }),
    });
    const fillSeal = await waitForPendingApproval(daemon.url, loginTurn.data.job.id);
    assert.equal(fillSeal.toolName, 'browser_vault_fill');
    assert.ok(!JSON.stringify(fillSeal).includes(superSecretPass), 'operator approval card must NEVER contain password');
    await jsonFetch(`${daemon.url}/api/approvals/${fillSeal.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'approve' }),
    });
    const loginJob = await waitForJobDone(daemon.url, loginTurn.data.job.id, 30_000);
    assert.equal(loginJob.status, 'completed', `Login job failed: ${loginJob.errorText}`);

    const engineerMsgs = (await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`)).data.messages;
    const lastEngineer = [...engineerMsgs].reverse().find((m) => m.senderType === 'agent')!;
    assert.ok(lastEngineer.contentMd.includes('PORTAL_LOGIN_SUCCESS'), `Expected authenticated portal page after Vault fill + TOTP, got: ${lastEngineer.contentMd}`);
    assert.ok(!JSON.stringify(engineerMsgs).includes(superSecretPass), 'Chat history must NEVER contain plaintext password');
    assert.ok(!JSON.stringify(engineerMsgs).includes(totpSeed), 'Chat history must NEVER contain TOTP seed');

    // Verify Researcher has completely isolated cookies
    const { data: profilesData } = await jsonFetch<{ profiles: BrowserProfileRecord[] }>(`${daemon.url}/api/browser/profiles`);
    const engineerProfile = profilesData.profiles.find((p) => p.agentId === engineer.id)!;
    const archProfile = profilesData.profiles.find((p) => p.agentId === researcher.id)!;
    assert.notEqual(engineerProfile.userDataDir, archProfile.userDataDir);

    const archNav = await jsonFetch<{ result: { snippet: string } }>(
      `${daemon.url}/api/browser/profiles/${archProfile.id}/navigate`,
      { method: 'POST', body: JSON.stringify({ url: portal.url }) },
    );
    assert.ok(archNav.data.result.snippet.includes('UNAUTHENTICATED_LOGIN_PAGE'), 'Second agent profile must NOT share cookies');
    pass('6. Playwright Vault login & profile isolation', 'logged in with password+TOTP, zero leak, isolated cookies');

    // 7. Persistent cookie survives context stop & relaunch
    await jsonFetch(`${daemon.url}/api/browser/profiles/${engineerProfile.id}/stop`, { method: 'POST' });
    const engineerRenav = await jsonFetch<{ result: { snippet: string } }>(
      `${daemon.url}/api/browser/profiles/${engineerProfile.id}/navigate`,
      { method: 'POST', body: JSON.stringify({ url: portal.url }) },
    );
    assert.ok(
      engineerRenav.data.result.snippet.includes('SESSION_PERSISTED_OK'),
      `Expected persistent cookie after relaunch, got: ${engineerRenav.data.result.snippet}`,
    );
    pass('7. Persistent browser session across restart', 'cookie survived stop + relaunch');

    // 8. Live JPEG screenshot + human takeover request notification
    const shotRes = await fetch(`${daemon.url}/api/browser/profiles/${engineerProfile.id}/screenshot`);
    assert.equal(shotRes.status, 200);
    assert.equal(shotRes.headers.get('content-type'), 'image/jpeg');
    const shotBytes = new Uint8Array(await shotRes.arrayBuffer());
    assert.ok(shotBytes.length > 500 && shotBytes[0] === 0xff && shotBytes[1] === 0xd8, 'Expected valid JPEG bytes');

    const takeTurn = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: `TEST_TOOL:browser_takeover:${portal.url}` }),
    });
    await waitForJobDone(daemon.url, takeTurn.data.job.id, 25_000);
    const updatedProfile = (await jsonFetch<{ profiles: BrowserProfileRecord[] }>(`${daemon.url}/api/browser/profiles`)).data.profiles.find(
      (p) => p.id === engineerProfile.id,
    )!;
    assert.equal(updatedProfile.takeoverRequested, true);
    pass('8. Live JPEG screenshot & takeover flag', `${shotBytes.length}B JPEG, takeoverRequested=true`);

    // 9. Default isolated browser on POST /api/agents + SSE + runtime cookie isolation
    const alphaRes = await jsonFetch<{ agent: AgentRecord; browserProfile: BrowserProfileRecord | null }>(
      `${daemon.url}/api/agents`,
      { method: 'POST', body: JSON.stringify({ name: 'Alpha Scout', division: 'Research', role: 'Scout' }) },
    );
    const betaRes = await jsonFetch<{ agent: AgentRecord; browserProfile: BrowserProfileRecord | null }>(
      `${daemon.url}/api/agents`,
      { method: 'POST', body: JSON.stringify({ name: 'Beta Scout', division: 'Research', role: 'Scout' }) },
    );
    assert.equal(alphaRes.status, 201);
    assert.equal(betaRes.status, 201);
    const alphaProfile = alphaRes.data.browserProfile;
    const betaProfile = betaRes.data.browserProfile;
    assert.ok(alphaProfile && betaProfile, 'New agents must receive isolated browserProfile by default');
    assert.notEqual(alphaProfile.id, betaProfile.id);
    assert.notEqual(alphaProfile.slug, betaProfile.slug);
    assert.notEqual(alphaProfile.userDataDir, betaProfile.userDataDir);
    assert.ok(fs.existsSync(alphaProfile.userDataDir), 'Alpha profile dir must exist immediately');
    assert.ok(fs.existsSync(betaProfile.userDataDir), 'Beta profile dir must exist immediately');

    await new Promise((r) => setTimeout(r, 150));
    assert.ok(receivedBrowserStates.some((p) => p.id === alphaProfile.id), 'browser_state SSE must fire for Alpha');
    assert.ok(receivedBrowserStates.some((p) => p.id === betaProfile.id), 'browser_state SSE must fire for Beta');

    const allProfilesAfterCreate = (await jsonFetch<{ profiles: BrowserProfileRecord[] }>(`${daemon.url}/api/browser/profiles`)).data.profiles;
    assert.ok(allProfilesAfterCreate.some((p) => p.id === alphaProfile.id));
    assert.ok(allProfilesAfterCreate.some((p) => p.id === betaProfile.id));

    await jsonFetch(`${daemon.url}/api/browser/profiles/${alphaProfile.id}/navigate`, {
      method: 'POST',
      body: JSON.stringify({ url: `${portal.url}/set-cookie?tag=alpha-only` }),
    });
    const alphaWho = await jsonFetch<{ result: { snippet: string } }>(
      `${daemon.url}/api/browser/profiles/${alphaProfile.id}/navigate`,
      { method: 'POST', body: JSON.stringify({ url: `${portal.url}/whoami` }) },
    );
    assert.ok(alphaWho.data.result.snippet.includes('COOKIE=alpha-only'), `Expected alpha-only cookie, got: ${alphaWho.data.result.snippet}`);

    const betaWho = await jsonFetch<{ result: { snippet: string } }>(
      `${daemon.url}/api/browser/profiles/${betaProfile.id}/navigate`,
      { method: 'POST', body: JSON.stringify({ url: `${portal.url}/whoami` }) },
    );
    assert.ok(betaWho.data.result.snippet.includes('COOKIE=NONE'), `Beta must not see Alpha cookie, got: ${betaWho.data.result.snippet}`);
    pass('9. Default isolated browser & cookie separation', `${alphaProfile.slug} vs ${betaProfile.slug}`);

    // 10. Opt-out, on-demand provisioning, and delete + recreate isolation
    const noBrwRes = await jsonFetch<{ agent: AgentRecord; browserProfile: BrowserProfileRecord | null }>(
      `${daemon.url}/api/agents`,
      {
        method: 'POST',
        body: JSON.stringify({ name: 'NoBrowser Bot', division: 'Ops', role: 'Text Only', createIsolatedBrowser: false }),
      },
    );
    assert.equal(noBrwRes.status, 201);
    assert.equal(noBrwRes.data.browserProfile, null);
    assert.equal(noBrwRes.data.agent.toolPolicy.isolatedBrowser, false);
    const noBrwTools = (noBrwRes.data.agent.toolPolicy.allowedBuiltInTools as string[]) ?? [];
    assert.ok(!noBrwTools.includes('browser_navigate'), 'Opt-out agent should omit browser_navigate');
    const profilesBeforeProv = (await jsonFetch<{ profiles: BrowserProfileRecord[] }>(`${daemon.url}/api/browser/profiles`)).data.profiles;
    assert.ok(!profilesBeforeProv.some((p) => p.agentId === noBrwRes.data.agent.id));

    const provRes = await jsonFetch<{ profile: BrowserProfileRecord }>(
      `${daemon.url}/api/agents/${noBrwRes.data.agent.id}/browser-profile`,
      { method: 'POST' },
    );
    assert.equal(provRes.status, 200);
    assert.ok(fs.existsSync(provRes.data.profile.userDataDir));
    const updatedNoBrw = (await jsonFetch<{ agents: AgentRecord[] }>(`${daemon.url}/api/agents`)).data.agents.find(
      (a) => a.id === noBrwRes.data.agent.id,
    )!;
    assert.ok(((updatedNoBrw.toolPolicy.allowedBuiltInTools as string[]) ?? []).includes('browser_navigate'));

    // Delete Alpha Scout while its browser context is active, then recreate with same name
    const delAlpha = await jsonFetch<{ ok: boolean }>(`${daemon.url}/api/agents/${alphaRes.data.agent.id}`, {
      method: 'DELETE',
    });
    assert.equal(delAlpha.status, 200);
    const profilesAfterDel = (await jsonFetch<{ profiles: BrowserProfileRecord[] }>(`${daemon.url}/api/browser/profiles`)).data.profiles;
    assert.ok(!profilesAfterDel.some((p) => p.id === alphaProfile.id));

    const alphaRecreate = await jsonFetch<{ agent: AgentRecord; browserProfile: BrowserProfileRecord | null }>(
      `${daemon.url}/api/agents`,
      { method: 'POST', body: JSON.stringify({ name: 'Alpha Scout', division: 'Research', role: 'Scout' }) },
    );
    assert.equal(alphaRecreate.status, 201);
    assert.ok(alphaRecreate.data.browserProfile, 'Recreated agent must receive fresh isolated browser');
    const alphaRecWho = await jsonFetch<{ result: { snippet: string } }>(
      `${daemon.url}/api/browser/profiles/${alphaRecreate.data.browserProfile.id}/navigate`,
      { method: 'POST', body: JSON.stringify({ url: `${portal.url}/whoami` }) },
    );
    assert.ok(
      alphaRecWho.data.result.snippet.includes('COOKIE=NONE'),
      `Recreated agent must NOT inherit stale cookies, got: ${alphaRecWho.data.result.snippet}`,
    );
    pass('10. Opt-out, on-demand provisioning & recreate isolation', 'clean delete + fresh cookie jar');

    console.log('\nALL 10 PHASE 3 CHECKS PASSED.');
  } finally {
    sseAbort.abort();
    await sseTask.catch(() => {});
    await daemon.close().catch(() => {});
    await mock.close().catch(() => {});
    await portal.close().catch(() => {});
    if (prevPass === undefined) delete process.env.CC_VAULT_PASSPHRASE;
    else process.env.CC_VAULT_PASSPHRASE = prevPass;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nPHASE 3 VERIFICATION FAILED:', err);
  process.exit(1);
});
