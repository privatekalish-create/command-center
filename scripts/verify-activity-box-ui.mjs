import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createDaemonApp } from '../apps/daemon/dist/index.js';
import { startMockOpenAIServer } from '../apps/daemon/dist/dev/mockOpenAIServer.js';

function pass(label, detail) {
  console.log(`[PASS] ${label}${detail ? ` — ${detail}` : ''}`);
}

async function main() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-act-ui-'));
  const mock = await startMockOpenAIServer({ port: 0, delayMs: 250 });
  const daemon = await createDaemonApp({
    dataDir: tempDir,
    host: '127.0.0.1',
    port: 0,
    healthCheckIntervalMs: 0,
    serveWeb: true,
    autoConnectMcp: false,
    startScheduler: false,
  });

  const chromeCandidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  const executablePath = chromeCandidates.find((p) => fs.existsSync(p));
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ['--disable-gpu'],
  });
  try {
    const provRes = await fetch(`${daemon.url}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'UI Activity Mock',
        kind: 'openai_compat',
        maxSlots: 2,
        config: { baseUrl: mock.baseUrl, model: 'local-model', contextWindow: 32768 },
      }),
    }).then((r) => r.json());

    await fetch(`${daemon.url}/api/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'UI Activity Agent',
        division: 'Ops',
        role: 'Tester',
        primaryProviderId: provRes.provider.id,
        approvalMode: 'smart_auto',
      }),
    });

    const page = await browser.newPage({ viewport: { width: 1366, height: 860 } });
    await page.goto(daemon.url, { waitUntil: 'networkidle' });

    await page.getByText('UI Activity Agent', { exact: false }).first().click();
    await page.waitForSelector('[data-testid="verbose-mode-toggle"]');

    // Check 1: Standard mode — animated dots appear, drawer starts collapsed, completion clears dots
    const textarea = page.getByPlaceholder('Message UI Activity Agent...');
    await textarea.fill('TEST_TOOL:activity_demo');
    await textarea.press('Enter');

    await page.waitForSelector('[data-testid="agent-activity-live"] [data-testid="activity-dots"]', { timeout: 5000 });
    assert.equal(await page.locator('[data-testid="agent-activity-live"] [data-testid="activity-drawer"]').count(), 0, 'Standard mode live drawer must start collapsed');

    await page.waitForSelector('[data-testid="agent-activity-completed"]', { timeout: 10000 });
    assert.equal(await page.locator('[data-testid="activity-dots"]').count(), 0, 'Animated dots must clear after completion');
    const summaryText = await page.locator('[data-testid="agent-activity-completed"] [data-testid="activity-status-label"]').first().textContent();
    assert.ok(summaryText && summaryText.includes('Completed in') && summaryText.includes('step'), `Unexpected summary: ${summaryText}`);

    await page.locator('[data-testid="agent-activity-completed"] [data-testid="activity-toggle"]').first().click();
    await page.waitForSelector('[data-testid="agent-activity-completed"] [data-testid="activity-drawer"]');
    const stdDrawerText = await page.locator('[data-testid="agent-activity-completed"] [data-testid="activity-drawer"]').first().textContent();
    assert.ok(stdDrawerText.includes('Write file'), 'Expected human-friendly label in Standard drawer');
    assert.equal(await page.locator('[data-testid="activity-step-verbose"]').count(), 0, 'Standard mode must hide raw verbose sub-rows');
    pass('1. Standard mode live dots, collapsed default, completion summary & readable drawer');

    // Check 2: Verbose mode auto-expands live drawer, shows inputs/outputs/verdict & redacts secrets
    await page.locator('[data-testid="verbose-mode-toggle"]').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="verbose-mode-toggle"]')?.textContent?.includes('Verbose: On'));

    await textarea.fill('TEST_TOOL:activity_secret');
    await textarea.press('Enter');

    await page.waitForSelector('[data-testid="agent-activity-live"] [data-testid="activity-drawer"]', { timeout: 5000 });
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="agent-activity-completed"]').length >= 2,
      { timeout: 10000 },
    );
    const latestBox = page.locator('[data-testid="agent-activity-completed"]').last();
    await latestBox.locator('[data-testid="activity-toggle"]').click();
    await latestBox.locator('[data-testid="activity-step-verbose"]').first().waitFor({ timeout: 5000 });
    const verboseText = await latestBox.textContent();
    assert.ok(verboseText.includes('auto_approved'), 'Expected auto_approved verdict in Verbose mode');
    assert.ok(!verboseText.includes('sk-ant-api03-ShouldNeverAppear123456'), 'Secret leaked into Verbose UI!');
    assert.ok(!verboseText.includes('TopSecretPassword99!'), 'Password leaked into Verbose UI!');
    pass('2. Verbose mode auto-expands, shows verdict/details & redacts secrets');

    // Check 3: Reload page preserves collapsed dropdown from SQLite
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByText('UI Activity Agent', { exact: false }).first().click();
    await page.waitForSelector('[data-testid="agent-activity-completed"]', { timeout: 8000 });
    assert.ok((await page.locator('[data-testid="agent-activity-completed"]').count()) >= 2, 'Expected persisted activity boxes after reload');
    assert.equal(await page.locator('[data-testid="agent-activity-completed"] [data-testid="activity-drawer"]').count(), 0, 'Reloaded boxes must start collapsed');
    await page.locator('[data-testid="agent-activity-completed"]').last().locator('[data-testid="activity-toggle"]').click();
    await page.locator('[data-testid="agent-activity-completed"]').last().locator('[data-testid="activity-drawer"]').waitFor();
    pass('3. Reload restores persisted collapsed activity dropdowns from SQLite');

    // Check 4: Stop button clears dots immediately and renders Stopped status
    await textarea.fill('TEST_TOOL:activity_slow');
    await textarea.press('Enter');
    await page.waitForSelector('[data-testid="agent-activity-live"] [data-testid="activity-dots"]', { timeout: 5000 });
    await page.getByRole('button', { name: 'STOP', exact: true }).first().click();
    await page.waitForFunction(
      () => {
        const labels = Array.from(document.querySelectorAll('[data-testid="activity-status-label"]')).map((e) => e.textContent || '');
        return labels.some((t) => t.startsWith('Stopped after')) && !document.querySelector('[data-testid="activity-dots"]');
      },
      { timeout: 6000 },
    );
    pass('4. Stop / Kill Switch clears dots immediately and displays Stopped');

    console.log('\nALL ACTIVITY BOX PLAYWRIGHT UI CHECKS PASSED (4/4)');
  } finally {
    await browser.close();
    await daemon.close();
    await mock.close();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((err) => {
  console.error('ACTIVITY BOX UI VERIFY FAILED:', err);
  process.exit(1);
});
