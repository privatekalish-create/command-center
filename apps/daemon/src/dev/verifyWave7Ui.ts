import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import type { AgentRecord, DashboardRecord } from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import { detectBrowserExecutable } from '../browser/browserManager.js';
import type { AgentTurnRequest, ModelProviderAdapter, TurnEvent } from '../providers/types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function pass(label: string, detail?: string): void {
  console.log(`[PASS] ${label}${detail ? ` — ${detail}` : ''}`);
}

async function main(): Promise<void> {
  const webDistIndex = path.join(repoRoot, 'apps/web/dist/index.html');
  assert.ok(fs.existsSync(webDistIndex), `Built web bundle required at ${webDistIndex}. Run npm.cmd run build first.`);

  const executablePath = detectBrowserExecutable();
  assert.ok(
    executablePath,
    'Chrome or Edge executable is required for verifyWave7Ui (per qa-visual/SKILL.md).',
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-w7-ui-'));
  const prevDataDir = process.env.CC_DATA_DIR;
  process.env.CC_DATA_DIR = tmpDir;

  const daemon = await createDaemonApp({
    dataDir: tmpDir,
    webDistDir: path.join(repoRoot, 'apps', 'web', 'dist'),
    host: '127.0.0.1',
    port: 0,
    healthCheckIntervalMs: 0,
    serveWeb: true,
    autoConnectMcp: false,
    startScheduler: false,
  });

  const browser = await chromium.launch({
    headless: true,
    executablePath,
  });

  try {
    const base = daemon.url;
    const routerAny = daemon.router as unknown as {
      adapters: Map<string, ModelProviderAdapter>;
    };

    // Register a healthy mock provider so any quick-message turn completes cleanly with zero console errors
    const mockProv = daemon.store.createProvider({
      name: 'W7 UI Mock LLM',
      kind: 'openai_compat',
      config: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock-ui-1' },
      maxSlots: 4,
      enabled: true,
    });
    const mockAdapter: ModelProviderAdapter = {
      id: mockProv.id,
      kind: 'openai_compat',
      name: 'W7 UI Mock LLM',
      capabilities: {
        streaming: true,
        nativeToolLoop: false,
        supportsVision: false,
        supportsTools: true,
        supportsReasoningEffort: false,
        maxContextTokens: 64_000,
        isLocal: true,
      },
      async checkHealth() {
        return { ok: true, latencyMs: 1, status: 'healthy', models: ['mock-ui-1'] };
      },
      getSlotMetrics() {
        return { activeSlots: 0, maxSlots: 4, queuedRequests: 0 };
      },
      async *executeTurn(_req: AgentTurnRequest): AsyncGenerator<TurnEvent> {
        yield { type: 'text_delta', text: 'Acknowledged.' };
        yield { type: 'completed', finishReason: 'stop', model: 'mock-ui-1' };
      },
      async dispose() {},
    };
    routerAny.adapters.set(mockProv.id, mockAdapter);
    daemon.store.updateProviderHealth(mockProv.id, 'healthy', 1, 'ok');

    // Seed two native agents + one isolated_desktop agent + durable & scratch tables + dashboard
    const primaryAgent = ((await (
      await fetch(`${base}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Primary Native',
          division: 'Ops',
          role: 'Lead Operator',
          primaryProviderId: mockProv.id,
          environment: { mode: 'native' },
        }),
      })
    ).json()) as { agent: AgentRecord }).agent;

    const secondaryAgent = ((await (
      await fetch(`${base}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Secondary Peer',
          division: 'Ops',
          role: 'Helper',
          primaryProviderId: mockProv.id,
          environment: { mode: 'native' },
        }),
      })
    ).json()) as { agent: AgentRecord }).agent;

    const isoAgent = ((await (
      await fetch(`${base}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Desktop VM Agent',
          division: 'Labs',
          role: 'VM Specialist',
          primaryProviderId: mockProv.id,
          environment: { mode: 'isolated_desktop' },
        }),
      })
    ).json()) as { agent: AgentRecord }).agent;

    // Seed durable + scratch tables (#85, #92)
    const durableTableRes = await fetch(`${base}/api/tables`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Sprint Tasks',
        slug: 'sprint-tasks',
        description: 'Active sprint work items',
        columns: [
          { key: 'title', label: 'Title', type: 'text' },
          { key: 'points', label: 'Points', type: 'number' },
          { key: 'status', label: 'Status', type: 'status', options: ['open', 'done'] },
        ],
      }),
    });
    const durableTable = ((await durableTableRes.json()) as { table: { id: string } }).table;
    await fetch(`${base}/api/tables/${durableTable.id}/rows`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: { title: 'Initial Seed Row', points: 3, status: 'open' } }),
    });

    await fetch(`${base}/api/tables`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Scratch Temp',
        slug: 'scratch-temp',
        columns: [{ key: 'note', label: 'Note', type: 'text' }],
        isScratch: true,
      }),
    });

    // Seed dashboard with 2 widgets (#90)
    const dash = daemon.store.createDashboard({
      slug: 'ui-reorder-dash',
      title: 'UI Reorder Board',
      description: 'Test widget ordering',
      widgets: [
        { id: 'w-first', type: 'kpi', title: 'First KPI', span: 6, value: 100 },
        { id: 'w-second', type: 'markdown', title: 'Second Notes', span: 6, markdown: 'Hello' },
      ],
    });

    // Seed a skill on primaryAgent for #88 Skill Edit UI check
    daemon.workspaces.writeSkill(
      primaryAgent.workspacePath,
      'ui-test-skill.md',
      '---\nname: UI Test Skill\ndescription: Initial UI skill\n---\n\nInitial step 1.',
    );

    // Seed long chat history on primaryAgent so mobile chat-scroll-region scrolls (#86)
    for (let i = 1; i <= 30; i += 1) {
      daemon.store.createMessage({
        channelId: primaryAgent.dmChannelId!,
        senderType: i % 2 === 1 ? 'user' : 'agent',
        senderAgentId: i % 2 === 1 ? null : primaryAgent.id,
        contentMd: `Scroll test message #${i}: ${'detail '.repeat(12)}`,
      });
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // PART 1: Desktop Viewport (1440×900)
    // ═══════════════════════════════════════════════════════════════════════════
    const desktopCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    const page = await desktopCtx.newPage();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    try {
      await page.goto(base, { waitUntil: 'domcontentloaded' });

      // Select Primary Native explicitly so we have deterministic active channel
      const primaryItem = page.getByTestId(`roster-agent-${primaryAgent.id}`);
      await primaryItem.waitFor({ state: 'visible', timeout: 10_000 });
      await primaryItem.click();
      await page.waitForSelector('textarea');
      // Wait for chat-scroll-region smooth scroll on the 30 seeded messages to finish completely
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="chat-scroll-region"]');
        if (!el) return true;
        const win = window as unknown as { __prevScroll?: number; __stableTicks?: number };
        if (win.__prevScroll === el.scrollTop) {
          win.__stableTicks = (win.__stableTicks ?? 0) + 1;
        } else {
          win.__prevScroll = el.scrollTop;
          win.__stableTicks = 0;
        }
        return (win.__stableTicks ?? 0) >= 6;
      });

      // ── #84: Right-click non-selected agent -> [role="menu"] -> Quick Message without switching active channel ──
      const secondaryItem = page.getByTestId(`roster-agent-${secondaryAgent.id}`);
      await secondaryItem.scrollIntoViewIfNeeded();
      await secondaryItem.click({ button: 'right' });
      const ctxMenu = page.getByTestId('roster-context-menu');
      await ctxMenu.waitFor({ state: 'visible', timeout: 5_000 });
      assert.equal(await ctxMenu.getAttribute('role'), 'menu');

      await page.getByTestId('ctx-quick-message').click();
      await page.getByTestId('roster-quick-message-popover').waitFor({ state: 'visible' });
      await page.getByTestId('roster-quick-message-input').fill('Quick ping from context menu');
      await page.getByTestId('roster-quick-message-send').click();
      await page.getByTestId('roster-quick-message-popover').waitFor({ state: 'hidden', timeout: 5_000 });

      // Active channel remains primaryAgent
      const headerText = await page.locator('main').innerText();
      assert.ok(headerText.includes('Primary Native'), 'Quick Message must NOT switch active agent');
      // Secondary agent's DM received the quick message
      await new Promise((r) => setTimeout(r, 200));
      const secMsgs = daemon.store.listMessages(secondaryAgent.dmChannelId!, 10);
      assert.ok(
        secMsgs.some((m) => m.senderType === 'user' && m.contentMd === 'Quick ping from context menu'),
        'Quick Message must deliver user message to secondary agent DM',
      );
      pass('Desktop #84: Right-click context menu Quick Message sends without switching channel');

      // ── #85 & #92: Tables modal master-detail summary, filter rows, add typed row, Scratch badge & sweep ──
      await page.getByRole('button', { name: /^Tables$/i }).click();
      const tablesModal = page.getByTestId('tables-modal');
      await tablesModal.waitFor({ state: 'visible' });

      const sprintCard = page.getByTestId('table-card-sprint-tasks');
      await sprintCard.waitFor({ state: 'visible' });
      const cardSummary = await sprintCard.innerText();
      assert.ok(
        cardSummary.includes('3 columns') && cardSummary.includes('1 row'),
        `Expected master-detail summary "3 columns · 1 row", got: ${cardSummary}`,
      );
      await page.getByTestId('table-scratch-badge-scratch-temp').waitFor({ state: 'visible' });

      // Select Sprint Tasks, add a typed row, and filter rows
      await sprintCard.getByRole('button').click();
      await page.getByLabel('Add Title').fill('Verify Row Filtering');
      await page.getByLabel('Add Points').fill('8');
      await page.getByLabel('Add Status').selectOption('done');
      await page.getByTestId('table-add-row-submit').click();

      await page.getByText('Verify Row Filtering').waitFor({ state: 'visible', timeout: 5_000 });
      await page.getByTestId('table-row-search-input').fill('Filtering');
      assert.equal(await page.getByText('Initial Seed Row').isVisible(), false, 'Filtered-out row must hide');
      assert.equal(await page.getByText('Verify Row Filtering').isVisible(), true, 'Matching row must remain visible');

      // Sweep scratch table via UI
      await page.getByTestId('tables-sweep-btn').click();
      await page.getByTestId('tables-sweep-preview').waitFor({ state: 'visible' });
      await page.getByTestId('tables-sweep-confirm-btn').click();
      await page.getByTestId('table-card-scratch-temp').waitFor({ state: 'hidden', timeout: 5_000 });
      await page.getByLabel('Close tables modal').click();
      await tablesModal.waitFor({ state: 'hidden' });
      pass('Desktop #85 & #92: Tables master-detail, typed add row, row filter, Scratch badge & sweep');

      // ── #89 & #91: AgentModal "Sandboxed Host" wording + Host Desktop toggle -> HOST ACCESS badge ──
      await primaryItem.click({ button: 'right' });
      await page.getByTestId('ctx-edit-agent').click();
      const agentDialog = page.getByRole('dialog', { name: /Edit Primary Native/i });
      await agentDialog.waitFor({ state: 'visible' });

      const envOptionsText = await page.getByTestId('agent-env-mode-select').innerText();
      assert.ok(envOptionsText.includes('Sandboxed Host'), 'Environment select must label Tier 1 as Sandboxed Host');
      assert.equal(envOptionsText.includes('Native ('), false, 'Environment select must not use raw "Native (" wording');

      const hostToggle = page.getByTestId('agent-allow-host-desktop-toggle');
      assert.equal(await hostToggle.isChecked(), false, 'Host Desktop Control toggle must be default OFF');
      await hostToggle.check();
      await agentDialog.getByRole('button', { name: /SAVE CHANGES/i }).click();
      await agentDialog.waitFor({ state: 'hidden', timeout: 5_000 });

      await page.getByTestId('host-access-badge').waitFor({ state: 'visible', timeout: 5_000 });
      pass('Desktop #89 & #91: Sandboxed Host label, Host Desktop toggle default OFF & HOST ACCESS badge');

      // ── #90: Dashboard widget Move Later -> reload page -> persisted widget order ──
      await page.getByRole('button', { name: /UI Reorder Board/i }).click();
      await page.getByTestId('dashboard-widget-w-first').waitFor({ state: 'visible' });

      const getWidgetOrder = () =>
        page
          .locator('[data-testid^="dashboard-widget-"]')
          .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));

      const initialOrder = await getWidgetOrder();
      assert.deepEqual(initialOrder, ['dashboard-widget-w-first', 'dashboard-widget-w-second']);

      await page.getByTestId('widget-move-later-w-first').click();
      await page.waitForFunction(() => {
        const els = Array.from(document.querySelectorAll('[data-testid^="dashboard-widget-"]'));
        return els[0]?.getAttribute('data-testid') === 'dashboard-widget-w-second';
      });
      const movedOrder = await getWidgetOrder();
      assert.deepEqual(movedOrder, ['dashboard-widget-w-second', 'dashboard-widget-w-first']);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: /UI Reorder Board/i }).click();
      await page.getByTestId('dashboard-widget-w-first').waitFor({ state: 'visible' });
      const reloadedOrder = await getWidgetOrder();
      assert.deepEqual(
        reloadedOrder,
        ['dashboard-widget-w-second', 'dashboard-widget-w-first'],
        'Reordered dashboard widget order must persist across page reload',
      );
      const persistedDash = daemon.store.getDashboard(dash.id) as DashboardRecord;
      assert.deepEqual(
        persistedDash.widgets.map((w) => w.id),
        ['w-second', 'w-first'],
      );
      pass('Desktop #90: Dashboard widget Move Later persists across page reload');

      // Switch back to Primary Native for Inspector, Camera & Teach checks
      await page.getByTestId(`roster-agent-${primaryAgent.id}`).click();
      await page.waitForSelector('textarea');

      // ── #94: Inspector (IntelDrawer) zero horizontal overflow & top-to-bottom vertical flow ──
      const nav = page.getByTestId('inspector-section-nav');
      if (!(await nav.isVisible())) {
        await page.getByLabel('Toggle workspace inspector').click();
        await nav.waitFor({ state: 'visible' });
      }
      const navBox = await nav.evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }));
      assert.ok(
        navBox.scrollWidth <= navBox.clientWidth + 1,
        `inspector-section-nav must have zero horizontal overflow (scrollWidth=${navBox.scrollWidth}, clientWidth=${navBox.clientWidth})`,
      );
      const scrollCol = page.getByTestId('inspector-scroll-column');
      const colStyle = await scrollCol.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { flexDirection: cs.flexDirection, overflowX: cs.overflowX };
      });
      assert.equal(colStyle.flexDirection, 'column', 'Inspector scroll column must use vertical column layout');
      assert.equal(colStyle.overflowX, 'hidden');
      pass('Desktop #94: Inspector section nav zero horizontal overflow & vertical column layout');

      // ── #88: Inspector RULES tab Skill Edit UI -> Save -> Persists ──
      await nav.getByRole('button', { name: 'RULES' }).click();
      await page.getByTestId('skill-card-ui-test-skill.md').waitFor({ state: 'visible', timeout: 5_000 });
      await page.getByTestId('edit-skill-ui-test-skill.md').click();
      const skillTextarea = page.getByTestId('skill-editor-textarea');
      await skillTextarea.waitFor({ state: 'visible', timeout: 5_000 });
      const updatedSkillMd =
        '---\nname: UI Test Skill\ndescription: Updated UI skill\n---\n\nUpdated step 2 via UI.';
      await skillTextarea.fill(updatedSkillMd);
      await page.getByTestId('save-skill-btn').click();
      await skillTextarea.waitFor({ state: 'hidden', timeout: 5_000 });
      await page.getByText('Updated step 2 via UI.').waitFor({ state: 'visible', timeout: 5_000 });
      const persistedSkills = daemon.workspaces.listSkills(primaryAgent.workspacePath);
      const savedSkill = persistedSkills.find((s) => s.filename === 'ui-test-skill.md');
      assert.ok(savedSkill && savedSkill.content.includes('Updated step 2 via UI.'), 'Edited skill must persist on disk');
      pass('Desktop #88: Inspector RULES tab skill Edit & Save persists');

      // ── #99: + -> Take Photo opens Camera dialog (NOT OS file chooser) + Save Image to Workspace uploads to photos/ ──
      let unexpectedFileChooser = false;
      const onChooserGuard = () => {
        unexpectedFileChooser = true;
      };
      page.on('filechooser', onChooserGuard);
      await page.getByTestId('composer-action-menu-trigger').click();
      await page.getByTestId('composer-menu-take-photo').click();
      const camDialog = page.locator('[role="dialog"][aria-label*="Camera" i]');
      await camDialog.waitFor({ state: 'visible', timeout: 5_000 });
      assert.equal(unexpectedFileChooser, false, 'Take Photo must NOT open OS file chooser');
      page.off('filechooser', onChooserGuard);

      await page.getByTestId('webcam-cancel-btn').click();
      await camDialog.waitFor({ state: 'hidden' });

      // Save Image to Workspace (photos/)
      await page.getByTestId('composer-action-menu-trigger').click();
      const [wsChooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        page.getByTestId('composer-menu-save-workspace-photo').click(),
      ]);
      await wsChooser.setFiles({
        name: 'ui-camera-snap.png',
        mimeType: 'image/png',
        buffer: TINY_PNG,
      });
      await page.getByTestId('workspace-photo-notice').waitFor({ state: 'visible', timeout: 5_000 });
      const wsFilesRes = (await (
        await fetch(`${base}/api/env/${primaryAgent.id}/files?scope=agent_workspace`)
      ).json()) as { files: Array<{ name: string; path: string }> };
      assert.ok(
        wsFilesRes.files.some((f) => f.name.includes('ui-camera-snap') || f.path.includes('photos/')),
        'Save Image to Workspace must upload into workspace photos/',
      );
      pass('Desktop #99: Take Photo opens WebcamCaptureModal (no file chooser) & Save Image uploads to photos/');

      // ── #100: Teach a Task shows Browser vs Isolated Desktop VM choice (disabled on native, enabled on isolated_desktop) ──
      await page.getByTestId('composer-action-menu-trigger').click();
      await page.getByTestId('composer-menu-teach').click();
      await page.getByTestId('teach-target-popover').waitFor({ state: 'visible' });
      assert.equal(await page.getByTestId('teach-target-browser').isDisabled(), false);
      assert.equal(
        await page.getByTestId('teach-target-desktop-vm').isDisabled(),
        true,
        'Isolated Desktop VM choice must be disabled on native agent',
      );
      await page.getByLabel('Close teach target picker').click();

      await page.getByTestId(`roster-agent-${isoAgent.id}`).click();
      await page.getByTestId('composer-action-menu-trigger').click();
      await page.getByTestId('composer-menu-teach').click();
      await page.getByTestId('teach-target-popover').waitFor({ state: 'visible' });
      assert.equal(
        await page.getByTestId('teach-target-desktop-vm').isDisabled(),
        false,
        'Isolated Desktop VM choice must be enabled on isolated_desktop agent',
      );
      await page.getByLabel('Close teach target picker').click();
      pass('Desktop #100: Teach a Task Browser vs Isolated Desktop VM choice gating verified');
    } finally {
      await desktopCtx.close();
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // PART 2: Mobile Viewport (390×844, hasTouch: true)
    // ═══════════════════════════════════════════════════════════════════════════
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 1,
    });
    const mPage = await mobileCtx.newPage();
    mPage.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    mPage.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    try {
      await mPage.goto(base, { waitUntil: 'domcontentloaded' });

      // ── #86: Open mobile drawer -> RosterRail items visible (height > 0) & tappable -> switch agent -> chat-scroll-region scrolls ──
      await mPage.getByLabel('Toggle agents roster').tap();
      const mobileDrawer = mPage.getByTestId('mobile-roster-drawer');
      await mobileDrawer.waitFor({ state: 'visible', timeout: 5_000 });

      const secMobileItem = mobileDrawer.getByTestId(`roster-agent-${secondaryAgent.id}`);
      await secMobileItem.waitFor({ state: 'visible', timeout: 5_000 });
      const secBox = await secMobileItem.boundingBox();
      assert.ok(secBox && secBox.height > 0 && secBox.width > 0, 'Mobile RosterRail items must have height > 0');

      // Tap Secondary Peer to switch agent and close drawer
      await secMobileItem.tap();
      await mobileDrawer.waitFor({ state: 'hidden', timeout: 5_000 });
      const headerAfterSwitch = await mPage.locator('header').innerText();
      assert.ok(headerAfterSwitch.includes('Secondary Peer'), 'Tapping mobile roster item must switch active agent');

      // Switch back to Primary Native (which has 30 seeded messages) and verify chat-scroll-region scrolls
      await mPage.getByLabel('Toggle agents roster').tap();
      await mobileDrawer.waitFor({ state: 'visible' });
      await mobileDrawer.getByTestId(`roster-agent-${primaryAgent.id}`).tap();
      await mobileDrawer.waitFor({ state: 'hidden', timeout: 5_000 });

      const scrollRegion = mPage.getByTestId('chat-scroll-region');
      await scrollRegion.waitFor({ state: 'visible' });
      const scrollMetrics = await scrollRegion.evaluate((el) => {
        el.scrollTop = 0;
        el.scrollTop = 120;
        return {
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          scrollTop: el.scrollTop,
        };
      });
      assert.ok(
        scrollMetrics.scrollHeight > scrollMetrics.clientHeight,
        `chat-scroll-region must overflow vertically on mobile (scrollHeight=${scrollMetrics.scrollHeight}, clientHeight=${scrollMetrics.clientHeight})`,
      );
      assert.ok(
        scrollMetrics.scrollTop > 0,
        `chat-scroll-region must scroll on mobile (scrollTop=${scrollMetrics.scrollTop})`,
      );
      pass('Mobile #86: Mobile RosterRail visible & tappable, switches agents, chat-scroll-region scrolls');
    } finally {
      await mobileCtx.close();
    }

    assert.deepEqual(consoleErrors, [], `Unexpected browser console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `Unexpected browser pageerrors: ${pageErrors.join('; ')}`);
    console.log('\n[verify:wave7-ui] ALL DESKTOP & MOBILE PLAYWRIGHT CHECKS PASSED (0 console/page errors).');
  } finally {
    await browser.close();
    await daemon.close();
    if (prevDataDir === undefined) delete process.env.CC_DATA_DIR;
    else process.env.CC_DATA_DIR = prevDataDir;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore Windows SQLite lock release delay
    }
  }
}

main().catch((err) => {
  console.error('[verify:wave7-ui] FAILED:', err);
  process.exit(1);
});
