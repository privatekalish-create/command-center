import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentRecord,
  ApprovalGrantRecord,
  ApprovalRecord,
  AuditLogRecord,
  BrowserProfileRecord,
  BrowserTabRecord,
  JobRecord,
  MessageRecord,
  TerminalSessionState,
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

async function waitForJobDone(baseUrl: string, jobId: string, timeoutMs = 20_000): Promise<JobRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { data } = await jsonFetch<{ jobs: JobRecord[] }>(`${baseUrl}/api/jobs`);
    const job = data.jobs.find((j) => j.id === jobId);
    if (job && ['completed', 'failed', 'cancelled', 'quiet_exit'].includes(job.status)) return job;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

async function waitForPendingApproval(baseUrl: string, jobId: string, timeoutMs = 15_000): Promise<ApprovalRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { data } = await jsonFetch<{ approvals: ApprovalRecord[] }>(`${baseUrl}/api/approvals?status=pending`);
    const found = data.approvals.find((a) => a.jobId === jobId);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`Timed out waiting for approval on job ${jobId}`);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function startLocalTestSite(): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const cookies = req.headers.cookie ?? '';

      if (reqUrl.pathname === '/set-cookie') {
        const tag = reqUrl.searchParams.get('tag') ?? 'none';
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Set-Cookie': `cc_env_cookie=${encodeURIComponent(tag)}; Path=/; Max-Age=86400`,
        });
        res.end('<html><head><title>Cookie Set</title></head><body><h1>COOKIE_SET</h1></body></html>');
        return;
      }

      if (reqUrl.pathname === '/whoami') {
        const m = cookies.match(/(?:^|;\s*)cc_env_cookie=([^;]+)/);
        const tag = m ? decodeURIComponent(m[1]) : 'NONE';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<html><head><title>WhoAmI</title></head><body><h1>TAG:${escapeHtml(tag)}</h1></body></html>`);
        return;
      }

      if (reqUrl.pathname === '/checkout') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html>
            <head><title>Checkout Page</title></head>
            <body>
              <h1>Checkout Total: $42.00</h1>
              <input id="card-name" type="text" placeholder="Cardholder" />
              <input id="card-num" type="text" placeholder="Card number" />
              <input id="card-exp" type="text" placeholder="MM/YY" />
              <input id="card-cvv" type="password" placeholder="CVV" />
              <button id="pay-btn">Pay Now</button>
            </body>
          </html>
        `);
        return;
      }

      if (reqUrl.pathname === '/mouse-lab') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html>
            <head><title>Mouse Lab</title></head>
            <body style="font-family: sans-serif; padding: 20px;">
              <button id="benign-tab" type="button" role="tab" onclick="document.getElementById('tab-status').textContent = 'TAB_OPENED'">Overview Tab</button>
              <div id="tab-status">TAB_CLOSED</div>

              <button id="hover-trigger" type="button" onmouseenter="document.getElementById('hover-status').textContent = 'HOVERED'" style="margin-top:10px; padding:10px;">Hover Menu</button>
              <div id="hover-status">NO_HOVER</div>

              <div style="display:flex; gap:40px; margin-top:14px;">
                <button id="drag-src" type="button" style="width:90px; height:40px;"
                  onmousedown="window.__dragging = true;">Drag Card</button>
                <button id="drag-dst" type="button" style="width:120px; height:60px;"
                  onmouseup="if (window.__dragging) { document.getElementById('drag-status').textContent = 'DROPPED'; window.__dragging = false; }">Drop Zone</button>
              </div>
              <div id="drag-status">NOT_DROPPED</div>

              <canvas id="paint-canvas" width="120" height="60" style="border:1px solid #333; margin-top:12px;"></canvas>

              <form onsubmit="event.preventDefault(); document.getElementById('form-status').textContent = 'FORM_SUBMITTED';" style="margin-top:12px;">
                <button id="form-submit" type="submit">Submit Form</button>
              </form>
              <div id="form-status">FORM_IDLE</div>

              <button id="transfer-btn" type="button" style="margin-top:10px;">Transfer Funds</button>
              <button id="delete-btn" type="button" style="margin-top:10px;">Delete Account</button>
            </body>
          </html>
        `);
        return;
      }

      if (reqUrl.pathname === '/bank-login') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html>
            <head><title>Online Bank Login</title></head>
            <body style="font-family: sans-serif; padding: 20px;">
              <h1>My Bank Portal</h1>
              <input id="bank-user" type="text" placeholder="Username" />
              <input id="bank-pass" type="password" placeholder="Password" />
              <input id="bank-totp" type="text" placeholder="2FA Code" />
              <button id="bank-signin" type="button" onclick="document.getElementById('bank-status').textContent = 'SIGNED_IN:' + document.getElementById('bank-user').value + ':' + (document.getElementById('bank-pass').value ? 'PW_OK' : 'NO_PW')">Sign In</button>
              <button id="bank-transfer" type="button">Transfer Funds</button>
              <div id="bank-status">LOGGED_OUT</div>
            </body>
          </html>
        `);
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`
        <html>
          <head><title>Live Env Demo</title></head>
          <body style="font-family: sans-serif; padding: 20px;">
            <h1 id="heading">Embedded Browser Ready</h1>
            <input id="demo-input" type="text" placeholder="Type here" style="width: 300px; height: 36px; font-size: 16px;" />
            <button id="demo-btn" onclick="document.getElementById('out').textContent = 'CLICKED:' + document.getElementById('demo-input').value">Submit</button>
            <p id="out">IDLE</p>
          </body>
        </html>
      `);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

function openWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.addEventListener('open', () => resolve(ws), { once: true });
    ws.addEventListener('error', (err) => reject(err), { once: true });
  });
}

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-env-verify-'));
  const prevPass = process.env.CC_VAULT_PASSPHRASE;
  process.env.CC_VAULT_PASSPHRASE = 'env-verify-passphrase';

  const site = await startLocalTestSite();
  const mockLlm = await startMockOpenAIServer({ port: 0, delayMs: 20 });
  const daemon = await createDaemonApp({
    dataDir: tempDir,
    host: '127.0.0.1',
    port: 0,
    healthCheckIntervalMs: 0,
    serveWeb: false,
    autoConnectMcp: false,
    startScheduler: false,
  });

  const wsBase = daemon.url.replace(/^http/, 'ws');

  try {
    // Wire local provider to mock LLM
    await jsonFetch(`${daemon.url}/api/providers/local-openai-default`, {
      method: 'PATCH',
      body: JSON.stringify({
        config: { baseUrl: mockLlm.baseUrl, model: 'mock-local', contextWindow: 32768, apiKey: '' },
        maxSlots: 2,
        enabled: true,
      }),
    });
    await jsonFetch(`${daemon.url}/api/providers/local-openai-default/health`, { method: 'POST' });

    const agentsData = (await jsonFetch<{ agents: AgentRecord[] }>(`${daemon.url}/api/agents`)).data.agents;
    const engineer = agentsData.find((a) => a.slug === 'engineer')!;
    const researcher = agentsData.find((a) => a.slug === 'researcher')!;
    assert.ok(engineer.dmChannelId);

    const engProfile = daemon.browserManager.resolveProfileForAgent(engineer.id);

    // ── Check 1: Live CDP Screencast Frames & 0->1 / 1->0 Watcher Lifecycle ─
    await jsonFetch(`${daemon.url}/api/browser/profiles/${engProfile.id}/navigate`, {
      method: 'POST',
      body: JSON.stringify({ url: site.url }),
    });
    const ws = await openWs(`${wsBase}/ws/browser/${engProfile.id}`);
    let frameCount = 0;
    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { type?: string; data?: string };
        if (msg.type === 'frame' && msg.data && msg.data.length > 200) frameCount += 1;
      } catch {}
    });
    const frameDeadline = Date.now() + 8000;
    while (frameCount === 0 && Date.now() < frameDeadline) {
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.ok(frameCount >= 1, `Expected >=1 live CDP JPEG frame, got ${frameCount}`);

    // Verify closing WS pauses screencast cleanly while keeping context alive
    ws.close();
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(daemon.browserManager.cdpBridge.getWatcherCount(engProfile.id), 0);
    assert.equal(daemon.browserManager.getProfile(engProfile.id)?.mode, 'headless');
    pass('1. Live CDP screencast & auto-pause', `received ${frameCount} frame(s), watchers=0 on close, context alive`);

    // ── Check 2: User-initiated Take Over input forwarding + Hand Back ──────
    const ws2 = await openWs(`${wsBase}/ws/browser/${engProfile.id}`);
    ws2.send(JSON.stringify({ type: 'takeover' }));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(daemon.browserManager.getProfile(engProfile.id)?.controlMode, 'human_takeover');

    // Focus input using snapshot element box, click via CDP mouse, type via CDP insert_text
    const snap = await daemon.browserManager.snapshot(engProfile.id);
    const inputEl = snap.elements.find((e) => e.selector === '#demo-input')!;
    const btnEl = snap.elements.find((e) => e.selector === '#demo-btn')!;
    assert.ok(inputEl?.box && btnEl?.box);

    ws2.send(JSON.stringify({ type: 'mouse', eventType: 'mousePressed', x: inputEl.box.x + 15, y: inputEl.box.y + 10, button: 'left', clickCount: 1 }));
    ws2.send(JSON.stringify({ type: 'mouse', eventType: 'mouseReleased', x: inputEl.box.x + 15, y: inputEl.box.y + 10, button: 'left', clickCount: 1 }));
    await new Promise((r) => setTimeout(r, 120));
    ws2.send(JSON.stringify({ type: 'insert_text', text: 'HELLO-CDP' }));
    await new Promise((r) => setTimeout(r, 120));
    ws2.send(JSON.stringify({ type: 'mouse', eventType: 'mousePressed', x: btnEl.box.x + 10, y: btnEl.box.y + 10, button: 'left', clickCount: 1 }));
    ws2.send(JSON.stringify({ type: 'mouse', eventType: 'mouseReleased', x: btnEl.box.x + 10, y: btnEl.box.y + 10, button: 'left', clickCount: 1 }));
    await new Promise((r) => setTimeout(r, 200));

    const snapAfter = await daemon.browserManager.snapshot(engProfile.id);
    assert.ok(snapAfter.text.includes('CLICKED:HELLO-CDP'), `Expected DOM click+type update, got: ${snapAfter.text}`);

    ws2.send(JSON.stringify({ type: 'hand_back' }));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(daemon.browserManager.getProfile(engProfile.id)?.controlMode, 'agent');
    ws2.close();
    pass('2. Take Over CDP input forwarding & Hand Back', 'mouse + insert_text updated live DOM (CLICKED:HELLO-CDP)');

    // ── Check 3: Blocking browser_request_takeover card + Hand Back resume ──
    const notifications: Array<{ title: string }> = [];
    const ntfAbort = new AbortController();
    const unsubNtf = daemon.orchestrator['eventBus'].subscribe((ev) => {
      if (ev.type === 'notification') notifications.push(ev.data);
    });
    void ntfAbort;

    const takeJobSend = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: `TEST_TOOL:browser_takeover_wait:${site.url}` }),
    });
    assert.equal(takeJobSend.status, 202);

    // Wait until in-chat Take Over Needed card appears
    const cardDeadline = Date.now() + 10_000;
    let foundCard = false;
    while (Date.now() < cardDeadline) {
      const msgs = (await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`)).data.messages;
      if (msgs.some((m) => (m.metadata?.browserTakeover as { status?: string } | undefined)?.status === 'waiting')) {
        foundCard = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.ok(foundCard, 'Expected in-chat Take Over Needed card in waiting state');
    assert.ok(notifications.some((n) => /Takeover/i.test(n.title)), 'Expected push notification event');

    // Hand back resumes the waiting agent turn cleanly!
    await jsonFetch(`${daemon.url}/api/browser/profiles/${engProfile.id}/hand-back`, { method: 'POST' });
    const resumedJob = await waitForJobDone(daemon.url, takeJobSend.data.job.id, 15_000);
    assert.equal(resumedJob.status, 'completed', `Resumed job failed: ${resumedJob.errorText}`);
    unsubNtf();
    const afterCardMsgs = (await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`)).data.messages;
    const cardMsg = afterCardMsgs.find((m) => Boolean(m.metadata?.browserTakeover));
    assert.equal((cardMsg?.metadata?.browserTakeover as { status: string }).status, 'handed_back');
    pass('3. Blocking browser_request_takeover & resume', 'in-chat card + notification fired, Hand Back resumed turn');

    // ── Check 4: Isolated vs Shared Named Profile separation ────────────────
    const resProfile = daemon.browserManager.resolveProfileForAgent(researcher.id);
    assert.notEqual(engProfile.id, resProfile.id);

    await daemon.browserManager.navigate(engProfile.id, `${site.url}/set-cookie?tag=eng-private`);
    const resWho = await daemon.browserManager.navigate(resProfile.id, `${site.url}/whoami`);
    assert.ok(resWho.snippet.includes('TAG:NONE'), 'Isolated agents must not share cookies');

    const sharedProf = (await jsonFetch<{ profile: BrowserProfileRecord }>(`${daemon.url}/api/browser/profiles`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Team Shared Portal', agentId: null, headlessDefault: true }),
    })).data.profile;
    assert.equal(sharedProf.isShared, true);

    const a1 = (await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Shared A', division: 'Ops', role: 'Tester', browserProfileId: sharedProf.id }),
    })).data.agent;
    const a2 = (await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Shared B', division: 'Ops', role: 'Tester', browserProfileId: sharedProf.id }),
    })).data.agent;
    assert.equal(daemon.browserManager.resolveProfileForAgent(a1.id).id, sharedProf.id);
    assert.equal(daemon.browserManager.resolveProfileForAgent(a2.id).id, sharedProf.id);

    await daemon.browserManager.navigate(sharedProf.id, `${site.url}/set-cookie?tag=shared-team`);
    const sharedCheck = await daemon.browserManager.navigate(sharedProf.id, `${site.url}/whoami`);
    assert.ok(sharedCheck.snippet.includes('TAG:shared-team'));
    pass('4. Isolated vs Shared named profiles', 'isolated agents separated, shared agents share session');

    // ── Check 5: Tab tracking, pinning & temporary tab cleanup ──────────────
    const pinnedRes = await jsonFetch<{ tab: BrowserTabRecord }>(`${daemon.url}/api/browser/profiles/${engProfile.id}/tabs`, {
      method: 'POST',
      body: JSON.stringify({ url: site.url, pinned: true }),
    });
    const tempRes = await jsonFetch<{ tab: BrowserTabRecord }>(`${daemon.url}/api/browser/profiles/${engProfile.id}/tabs`, {
      method: 'POST',
      body: JSON.stringify({ url: `${site.url}/whoami`, temporary: true }),
    });
    assert.ok(pinnedRes.data.tab.pinned);
    assert.ok(tempRes.data.tab.temporary);
    const cleanupRes = await jsonFetch<{ closed: number }>(`${daemon.url}/api/browser/profiles/${engProfile.id}/tabs/close-temp`, {
      method: 'POST',
    });
    assert.ok(cleanupRes.data.closed >= 1);
    const remainingTabs = (await jsonFetch<{ tabs: BrowserTabRecord[] }>(`${daemon.url}/api/browser/profiles/${engProfile.id}/tabs`)).data.tabs;
    assert.ok(remainingTabs.some((t) => t.tabId === pinnedRes.data.tab.tabId), 'Pinned tab must survive cleanup');
    assert.ok(!remainingTabs.some((t) => t.tabId === tempRes.data.tab.tabId), 'Temp tab must be closed');
    pass('5. Tab manager, pinning & cleanup', `closed ${cleanupRes.data.closed} temp tab(s), pinned preserved`);

    // ── Check 6: Vault blind card autofill + Payment Approval + Domain Guard
    const secretPan = '4111222233334444';
    const secretCvv = '987';
    const siteHost = new URL(site.url).hostname;
    await jsonFetch(`${daemon.url}/api/vault/handles`, {
      method: 'POST',
      body: JSON.stringify({
        handle: 'corp-visa',
        label: 'Corporate Visa',
        kind: 'card',
        domainScope: siteHost,
        cardholderName: 'Ada Tester',
        cardNumber: secretPan,
        cardExpMonth: '12',
        cardExpYear: '2029',
        cardCvv: secretCvv,
        billingZip: '10001',
        allowedAgentIds: [engineer.id],
      }),
    });
    await daemon.browserManager.navigate(engProfile.id, `${site.url}/checkout`);

    // Domain mismatch strictly rejected
    await jsonFetch(`${daemon.url}/api/vault/handles`, {
      method: 'POST',
      body: JSON.stringify({
        handle: 'wrong-domain-card',
        label: 'Wrong Domain Card',
        kind: 'card',
        domainScope: 'payments.other-site.test',
        cardNumber: secretPan,
        cardCvv: secretCvv,
        allowedAgentIds: [engineer.id],
      }),
    });
    await assert.rejects(
      () => daemon.browserManager.vaultFillCard(engProfile.id, { agentId: engineer.id, handle: 'wrong-domain-card', numberTarget: { selector: '#card-num' } }),
      /DOMAIN MISMATCH/i,
    );

    // Run vault_fill_card through ToolRegistry -> mandatory FINANCIAL Payment Approval Card!
    const payJob = daemon.store.createJob({ channelId: engineer.dmChannelId, agentId: engineer.id, triggerType: 'chat' });
    const toolPromise = daemon.orchestrator['toolRegistry'].executeToolCall({
      agent: engineer,
      jobId: payJob.id,
      channelId: engineer.dmChannelId,
      callId: 'call-card-1',
      qualifiedName: 'vault_fill_card',
      args: {
        handle: 'corp-visa',
        merchant: 'Local Test Shop',
        item: 'Test Widget',
        total: '$42.00',
        cardholderSelector: '#card-name',
        numberSelector: '#card-num',
        expSelector: '#card-exp',
        cvvSelector: '#card-cvv',
      },
      turnTainted: false,
      signal: new AbortController().signal,
    });
    const paySeal = await waitForPendingApproval(daemon.url, payJob.id);
    assert.equal(paySeal.riskTier, 'FINANCIAL');
    assert.equal(paySeal.payload.cardBrand, 'Visa');
    assert.equal(paySeal.payload.cardLast4, '4444');
    assert.ok(!JSON.stringify(paySeal).includes(secretPan), 'Payment card PAN must NEVER appear in approval card');
    assert.ok(!JSON.stringify(paySeal).includes(secretCvv), 'Payment card CVV must NEVER appear in approval card');

    await jsonFetch(`${daemon.url}/api/approvals/${paySeal.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'approve' }),
    });
    const cardOutcome = await toolPromise;
    assert.equal(cardOutcome.decision, 'approved');
    assert.ok(!cardOutcome.output.includes(secretPan), 'Tool output must NEVER contain PAN');
    const rawDb = fs.readFileSync(path.join(tempDir, 'command-center.db')).toString('latin1');
    assert.ok(!rawDb.includes(secretPan), 'SQLite DB must NEVER contain plaintext PAN');
    pass('6. Vault card blind autofill & Payment Approval', 'Visa •••• 4444 card shown, domain mismatch blocked, zero PAN/CVV leak');

    // ── Check 7: Streaming Terminal WS + Take Over + Kill Running Command ───
    const termWs = await openWs(`${wsBase}/ws/terminal/${engineer.id}`);
    let termOut = '';
    termWs.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { type?: string; data?: string };
        if (msg.type === 'output' && msg.data) termOut += msg.data;
      } catch {}
    });

    const echoCmd = process.platform === 'win32' ? 'Write-Output "TERM_LIVE_OK"' : 'echo TERM_LIVE_OK';
    const cmdRes = await daemon.environmentRuntime.runCommand(engineer, echoCmd, { initiatedBy: 'agent' });
    assert.equal(cmdRes.exitCode, 0);
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(termOut.includes('TERM_LIVE_OK'), `Expected live WS terminal output, got: ${termOut}`);

    // Take Over interactive command
    termWs.send(JSON.stringify({ type: 'takeover' }));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(daemon.environmentRuntime.getTerminalState(engineer).controlMode, 'human_takeover');
    termWs.send(JSON.stringify({ type: 'hand_back' }));
    await new Promise((r) => setTimeout(r, 100));

    // Kill long-running command cleanly in <2.5s
    const sleepCmd = process.platform === 'win32' ? 'Start-Sleep -Seconds 30' : 'sleep 30';
    const hangPromise = daemon.environmentRuntime.runCommand(engineer, sleepCmd, { initiatedBy: 'agent' });
    await new Promise((r) => setTimeout(r, 250));
    const killStart = Date.now();
    const killRes = await jsonFetch<{ killed: boolean; state: TerminalSessionState }>(
      `${daemon.url}/api/env/${engineer.id}/terminal/kill`,
      { method: 'POST' },
    );
    assert.equal(killRes.data.killed, true);
    await hangPromise;
    assert.ok(Date.now() - killStart < 2500);
    termWs.close();
    pass('7. Streaming Terminal WS & Kill', 'live output streamed, Take Over toggled, long command killed cleanly');

    // ── Check 8: Scoped Files + Shared Folder + Global Stop All Kill Switch ─
    const upWs = await jsonFetch(`${daemon.url}/api/env/${engineer.id}/files/upload`, {
      method: 'POST',
      body: JSON.stringify({ scope: 'workspace', path: 'hello.txt', content: 'private-workspace-content' }),
    });
    assert.equal(upWs.status, 201);
    const upSh = await jsonFetch(`${daemon.url}/api/env/${engineer.id}/files/upload`, {
      method: 'POST',
      body: JSON.stringify({ scope: 'shared', path: 'team-note.md', content: '# Shared Team Note' }),
    });
    assert.equal(upSh.status, 201);

    const traversal = await fetch(`${daemon.url}/api/env/${engineer.id}/files/content?scope=workspace&path=../../command-center.db`);
    assert.equal(traversal.status, 403, 'Path traversal must be rejected with 403');

    const resSharedList = await jsonFetch<{ files: Array<{ scope: string; path: string }> }>(
      `${daemon.url}/api/env/${researcher.id}/files?scope=shared`,
    );
    assert.ok(resSharedList.data.files.some((f) => f.path === 'team-note.md'));

    // Global Stop All kills running terminal command + cancels queued/running ops
    const hangAll = daemon.environmentRuntime.runCommand(engineer, sleepCmd, { initiatedBy: 'agent' });
    await new Promise((r) => setTimeout(r, 200));
    const stopAllRes = await jsonFetch<{ ok: boolean; killedTerminals: number }>(`${daemon.url}/api/jobs/cancel-all`, {
      method: 'POST',
    });
    assert.equal(stopAllRes.status, 200);
    assert.ok(stopAllRes.data.killedTerminals >= 1);
    await hangAll;
    pass('8. Workspace/Shared files & Global Stop All', '403 traversal guard, shared visible across agents, Stop All killed terminal');

    // ── Check 9: Mouse Tools (hover, drag, x/y click) & Benign Click Auto-Approve
    await daemon.browserManager.navigate(engProfile.id, `${site.url}/mouse-lab`);
    const mouseSnap = await daemon.browserManager.snapshot(engProfile.id);

    // 9a. browser_hover works without approval (READ_ONLY)
    const hoverJob = daemon.store.createJob({ channelId: engineer.dmChannelId, agentId: engineer.id, triggerType: 'chat' });
    const hoverOut = await daemon.orchestrator['toolRegistry'].executeToolCall({
      agent: engineer,
      jobId: hoverJob.id,
      channelId: engineer.dmChannelId,
      callId: 'call-hover-1',
      qualifiedName: 'browser_hover',
      args: { selector: '#hover-trigger' },
      turnTainted: false,
      signal: new AbortController().signal,
    });
    assert.equal(hoverOut.decision, 'allowed');
    assert.ok((await daemon.browserManager.snapshot(engProfile.id)).text.includes('HOVERED'));

    // 9b. browser_drag drags #drag-src -> #drag-dst (requires approval while benign auto-approve is off)
    const dragJob = daemon.store.createJob({ channelId: engineer.dmChannelId, agentId: engineer.id, triggerType: 'chat' });
    const dragPromise = daemon.orchestrator['toolRegistry'].executeToolCall({
      agent: engineer,
      jobId: dragJob.id,
      channelId: engineer.dmChannelId,
      callId: 'call-drag-1',
      qualifiedName: 'browser_drag',
      args: { fromSelector: '#drag-src', toSelector: '#drag-dst', steps: 6 },
      turnTainted: false,
      signal: new AbortController().signal,
    });
    const dragSeal = await waitForPendingApproval(daemon.url, dragJob.id);
    await jsonFetch(`${daemon.url}/api/approvals/${dragSeal.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'approve' }),
    });
    const dragOut = await dragPromise;
    assert.equal(dragOut.decision, 'approved');
    assert.ok((await daemon.browserManager.snapshot(engProfile.id)).text.includes('DROPPED'));

    // 9c. Fallback (x, y) click on #benign-tab requires approval when autoApproveBenignBrowserClicks=false
    const tabEl = mouseSnap.elements.find((e) => e.selector === '#benign-tab')!;
    assert.ok(tabEl?.box);
    const xyJob = daemon.store.createJob({ channelId: engineer.dmChannelId, agentId: engineer.id, triggerType: 'chat' });
    const xyPromise = daemon.orchestrator['toolRegistry'].executeToolCall({
      agent: engineer,
      jobId: xyJob.id,
      channelId: engineer.dmChannelId,
      callId: 'call-xy-1',
      qualifiedName: 'browser_click',
      args: { x: tabEl.box.x + 12, y: tabEl.box.y + 10 },
      turnTainted: false,
      signal: new AbortController().signal,
    });
    const xySeal = await waitForPendingApproval(daemon.url, xyJob.id);
    await jsonFetch(`${daemon.url}/api/approvals/${xySeal.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'approve' }),
    });
    const xyOut = await xyPromise;
    assert.equal(xyOut.decision, 'approved');
    assert.ok((await daemon.browserManager.snapshot(engProfile.id)).text.includes('TAB_OPENED'));

    // 9d. Enable autoApproveBenignBrowserClicks=true: benign click auto-runs, risky targets STILL pause!
    const engBenignRes = await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents/${engineer.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        toolPolicy: {
          ...engineer.toolPolicy,
          autoApproveBenignBrowserClicks: true,
        },
      }),
    });
    const engBenign = engBenignRes.data.agent;

    const benignJob = daemon.store.createJob({ channelId: engineer.dmChannelId, agentId: engineer.id, triggerType: 'chat' });
    const benignOut = await daemon.orchestrator['toolRegistry'].executeToolCall({
      agent: engBenign,
      jobId: benignJob.id,
      channelId: engineer.dmChannelId,
      callId: 'call-benign-1',
      qualifiedName: 'browser_click',
      args: { selector: '#benign-tab' },
      turnTainted: false,
      signal: new AbortController().signal,
    });
    assert.equal(benignOut.decision, 'allowed', 'Benign tab click should auto-approve when enabled');

    const riskyCases = [
      { id: 'submit', selector: '#form-submit', expectedTier: 'EXTERNAL_SIDE_EFFECT' },
      { id: 'transfer', selector: '#transfer-btn', expectedTier: 'FINANCIAL' },
      { id: 'delete', selector: '#delete-btn', expectedTier: 'DESTRUCTIVE' },
      { id: 'canvas', selector: '#paint-canvas', expectedTier: 'EXTERNAL_SIDE_EFFECT' },
    ];
    for (const rc of riskyCases) {
      const rJob = daemon.store.createJob({ channelId: engineer.dmChannelId, agentId: engineer.id, triggerType: 'chat' });
      const ac = new AbortController();
      const rPromise = daemon.orchestrator['toolRegistry'].executeToolCall({
        agent: engBenign,
        jobId: rJob.id,
        channelId: engineer.dmChannelId,
        callId: `call-risk-${rc.id}`,
        qualifiedName: 'browser_click',
        args: { selector: rc.selector },
        turnTainted: false,
        signal: ac.signal,
      });
      const rSeal = await waitForPendingApproval(daemon.url, rJob.id);
      assert.equal(rSeal.riskTier, rc.expectedTier, `Expected ${rc.id} to classify as ${rc.expectedTier}, got ${rSeal.riskTier}`);
      if (rc.id === 'canvas') {
        assert.equal(rSeal.grantHint?.eligible, false, 'Canvas target must NOT be grant-eligible');
      }
      await jsonFetch(`${daemon.url}/api/approvals/${rSeal.id}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ decision: 'deny', note: 'Verified hard gate' }),
      });
      const rOut = await rPromise;
      assert.equal(rOut.decision, 'denied');
    }
    pass('9. Mouse tools & benign click auto-approve', 'hover/drag/xy OK; benign allowed; submit/transfer/delete/canvas hard-gated');

    // ── Check 10: Scoped Long-Term Standing Approvals (Bank Login Checks) ───
    const bankSecretPw = 'BankSecretPass-CheckOnly-9988!';
    await jsonFetch(`${daemon.url}/api/vault/handles`, {
      method: 'POST',
      body: JSON.stringify({
        handle: 'my-bank',
        label: 'My Bank Login',
        kind: 'login',
        domainScope: '127.0.0.1',
        username: 'checking-user',
        password: bankSecretPw,
        allowedAgentIds: [engineer.id],
      }),
    });
    await daemon.browserManager.navigate(engProfile.id, `${site.url}/bank-login`);

    // Forbidden standing grants must return 400
    const badCardGrant = await jsonFetch(`${daemon.url}/api/approvals/grants`, {
      method: 'POST',
      body: JSON.stringify({
        agentId: engineer.id,
        toolName: 'vault_fill_card',
        vaultHandle: 'corp-visa',
        domainScope: '127.0.0.1',
      }),
    });
    assert.equal(badCardGrant.status, 400, 'vault_fill_card standing grant MUST be rejected with 400');
    const badDelGrant = await jsonFetch(`${daemon.url}/api/approvals/grants`, {
      method: 'POST',
      body: JSON.stringify({
        agentId: engineer.id,
        toolName: 'workspace_delete_file',
        domainScope: '127.0.0.1',
      }),
    });
    assert.equal(badDelGrant.status, 400, 'workspace_delete_file standing grant MUST be rejected with 400');

    // First vault_fill_login prompts with grantHint.eligible === true, approve & remember 30 days
    const bJob1 = daemon.store.createJob({ channelId: engineer.dmChannelId, agentId: engineer.id, triggerType: 'chat' });
    const bProm1 = daemon.orchestrator['toolRegistry'].executeToolCall({
      agent: engBenign,
      jobId: bJob1.id,
      channelId: engineer.dmChannelId,
      callId: 'call-bank-1',
      qualifiedName: 'vault_fill_login',
      args: {
        handle: 'my-bank',
        usernameSelector: '#bank-user',
        passwordSelector: '#bank-pass',
        submitSelector: '#bank-signin',
      },
      turnTainted: false,
      signal: new AbortController().signal,
    });
    const bSeal1 = await waitForPendingApproval(daemon.url, bJob1.id);
    assert.equal(bSeal1.grantHint?.eligible, true);
    assert.equal(bSeal1.grantHint?.vaultHandle, 'my-bank');
    assert.equal(bSeal1.grantHint?.domainScope, '127.0.0.1');
    await jsonFetch(`${daemon.url}/api/approvals/${bSeal1.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'approve', rememberGrant: { durationHours: 720 } }),
    });
    const bOut1 = await bProm1;
    assert.equal(bOut1.decision, 'approved');
    assert.ok(!bOut1.output.includes(bankSecretPw), 'Bank password must never appear in tool output');

    // Second vault_fill_login on matching domain auto-approves via standing grant!
    await daemon.browserManager.navigate(engProfile.id, `${site.url}/bank-login`);
    const bJob2 = daemon.store.createJob({ channelId: engineer.dmChannelId, agentId: engineer.id, triggerType: 'chat' });
    const bOut2 = await daemon.orchestrator['toolRegistry'].executeToolCall({
      agent: engBenign,
      jobId: bJob2.id,
      channelId: engineer.dmChannelId,
      callId: 'call-bank-2',
      qualifiedName: 'vault_fill_login',
      args: {
        handle: 'my-bank',
        usernameSelector: '#bank-user',
        passwordSelector: '#bank-pass',
        submitSelector: '#bank-signin',
      },
      turnTainted: false,
      signal: new AbortController().signal,
    });
    assert.equal(bOut2.decision, 'grant_approved', 'Second matching bank login should auto-execute via standing grant');
    assert.ok((await daemon.browserManager.snapshot(engProfile.id)).text.includes('SIGNED_IN:checking-user:PW_OK'));

    const grantsList = (await jsonFetch<{ grants: ApprovalGrantRecord[] }>(`${daemon.url}/api/approvals/grants?agentId=${engineer.id}`)).data.grants;
    const bankGrant = grantsList.find((g) => g.toolName === 'vault_fill_login' && g.vaultHandle === 'my-bank');
    assert.ok(bankGrant, 'Expected standing bank login grant in DB');
    assert.equal(bankGrant.useCount, 1);
    const audits = (await jsonFetch<{ logs: AuditLogRecord[] }>(`${daemon.url}/api/audit?agentId=${engineer.id}`)).data.logs;
    assert.ok(audits.some((a) => a.toolName === 'vault_fill_login' && a.decision === 'grant_approved'));
    assert.ok(!JSON.stringify(audits).includes(bankSecretPw), 'Audit log must NEVER contain bank password');

    // Even with a browser_click standing grant on 127.0.0.1, Transfer Funds (FINANCIAL) STILL requires manual approval!
    const clickGrantRes = await jsonFetch<{ grant: ApprovalGrantRecord }>(`${daemon.url}/api/approvals/grants`, {
      method: 'POST',
      body: JSON.stringify({
        agentId: engineer.id,
        toolName: 'browser_click',
        domainScope: '127.0.0.1',
        durationHours: 24,
      }),
    });
    assert.equal(clickGrantRes.status, 201);
    const trJob = daemon.store.createJob({ channelId: engineer.dmChannelId, agentId: engineer.id, triggerType: 'chat' });
    const trProm = daemon.orchestrator['toolRegistry'].executeToolCall({
      agent: engBenign,
      jobId: trJob.id,
      channelId: engineer.dmChannelId,
      callId: 'call-bank-transfer',
      qualifiedName: 'browser_click',
      args: { selector: '#bank-transfer' },
      turnTainted: false,
      signal: new AbortController().signal,
    });
    const trSeal = await waitForPendingApproval(daemon.url, trJob.id);
    assert.equal(trSeal.riskTier, 'FINANCIAL');
    assert.equal(trSeal.grantHint?.eligible, false);
    await jsonFetch(`${daemon.url}/api/approvals/${trSeal.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'deny', note: 'Transfers never auto-approved' }),
    });
    assert.equal((await trProm).decision, 'denied');

    // Revoking the bank login grant immediately forces manual approval again!
    const revRes = await jsonFetch(`${daemon.url}/api/approvals/grants/${bankGrant.id}`, { method: 'DELETE' });
    assert.equal(revRes.status, 200);
    await daemon.browserManager.navigate(engProfile.id, `${site.url}/bank-login`);
    const bJob3 = daemon.store.createJob({ channelId: engineer.dmChannelId, agentId: engineer.id, triggerType: 'chat' });
    const bProm3 = daemon.orchestrator['toolRegistry'].executeToolCall({
      agent: engBenign,
      jobId: bJob3.id,
      channelId: engineer.dmChannelId,
      callId: 'call-bank-3',
      qualifiedName: 'vault_fill_login',
      args: { handle: 'my-bank', usernameSelector: '#bank-user', passwordSelector: '#bank-pass' },
      turnTainted: false,
      signal: new AbortController().signal,
    });
    const bSeal3 = await waitForPendingApproval(daemon.url, bJob3.id);
    assert.equal(bSeal3.toolName, 'vault_fill_login');
    await jsonFetch(`${daemon.url}/api/approvals/${bSeal3.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'deny' }),
    });
    assert.equal((await bProm3).decision, 'denied');
    pass('10. Standing approvals (bank logins)', 'grant created -> auto-ran (grant_approved, useCount=1) -> FINANCIAL blocked -> revoke enforced');

    // ── Check 11: Orphan Room Cleanup & Full Isolated Agent Lifecycle ────────
    const cleanTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-cleanup-verify-'));
    let cleanDaemon1: Awaited<ReturnType<typeof createDaemonApp>> | null = null;
    let cleanDaemon2: Awaited<ReturnType<typeof createDaemonApp>> | null = null;
    try {
      cleanDaemon1 = await createDaemonApp({
        dataDir: cleanTempDir,
        host: '127.0.0.1',
        port: 0,
        healthCheckIntervalMs: 0,
        serveWeb: false,
        autoConnectMcp: false,
        startScheduler: false,
      });
      // Create a user agent with its own isolated environment
      const userAgentRes = await jsonFetch<{
        agent: AgentRecord;
        browserProfile: BrowserProfileRecord;
        environment: { workspacePath: string; browserProfileId: string | null; terminalCwd: string | null };
      }>(`${cleanDaemon1.url}/api/agents`, {
        method: 'POST',
        body: JSON.stringify({ name: 'My Custom Agent', division: 'Ops', role: 'Helper' }),
      });
      assert.equal(userAgentRes.status, 201);
      const customAgent = userAgentRes.data.agent;
      const customProfile = userAgentRes.data.browserProfile;
      assert.ok(customProfile && customProfile.agentId === customAgent.id && !customProfile.isShared);
      assert.ok(fs.existsSync(path.join(customAgent.workspacePath, 'files')));
      assert.ok(fs.existsSync(path.join(customAgent.workspacePath, 'skills')));
      assert.ok(userAgentRes.data.environment.terminalCwd);

      // Inject an empty orphaned room channel to verify startup cleanup
      cleanDaemon1.store.db.prepare(
        `INSERT INTO channels (id, slug, name, kind, agent_id, coordinator_agent_id, max_handoff_hops, created_at, updated_at)
         VALUES ('room-orphan-test', 'orphan-ops-bridge', 'orphan-ops-bridge', 'room', NULL, NULL, 4, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
      ).run();
      await cleanDaemon1.close();
      cleanDaemon1 = null;

      // Relaunch daemon on same dataDir -> orphan room cleanup runs automatically
      cleanDaemon2 = await createDaemonApp({
        dataDir: cleanTempDir,
        host: '127.0.0.1',
        port: 0,
        healthCheckIntervalMs: 0,
        serveWeb: false,
        autoConnectMcp: false,
        startScheduler: false,
      });
      const afterProfiles = cleanDaemon2.store.listBrowserProfiles();
      assert.ok(afterProfiles.some((p) => p.id === customProfile.id), 'User browser profile must survive restart');
      assert.ok(fs.existsSync(customAgent.workspacePath), 'User workspace must survive restart');
      assert.ok(!cleanDaemon2.store.listChannels().some((c) => c.id === 'room-orphan-test'));

      // Deleting the custom agent removes BOTH its browser profile dir and workspace dir
      const delRes = await jsonFetch(`${cleanDaemon2.url}/api/agents/${customAgent.id}`, { method: 'DELETE' });
      assert.equal(delRes.status, 200);
      assert.ok(!fs.existsSync(customProfile.userDataDir), 'Deleted agent browser dir must be removed');
      assert.ok(!fs.existsSync(customAgent.workspacePath), 'Deleted agent workspace dir must be removed');
    } finally {
      await cleanDaemon1?.close();
      await cleanDaemon2?.close();
      fs.rmSync(cleanTempDir, { recursive: true, force: true });
    }
    pass('11. Orphan room cleanup & isolated agent lifecycle', 'orphan room removed; user agent intact; delete removes workspace+browser');

    console.log('\nALL 11/11 EMBEDDED ENVIRONMENT VERIFICATION CHECKS PASSED');
  } finally {
    await daemon.close();
    await site.close();
    await mockLlm.close();
    if (prevPass === undefined) delete process.env.CC_VAULT_PASSPHRASE;
    else process.env.CC_VAULT_PASSPHRASE = prevPass;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('ENVIRONMENT VERIFY FAILED:', err);
  process.exit(1);
});
