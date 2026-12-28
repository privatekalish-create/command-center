import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserSnapshotResult } from '../browser/snapshotEngine.js';
import { createDaemonApp } from '../index.js';
import { ContextBuilder } from '../runtime/contextBuilder.js';
import { formatCompactBrowserSnapshot, truncateToolOutputForLlm } from '../tools/builtinTools.js';

function pass(label: string, detail?: string): void {
  console.log(`[PASS] ${label}${detail ? ` — ${detail}` : ''}`);
}

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-tokens-'));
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
    // ── Check 1: System prompt is byte-identical across turns (no ms timestamp cache busting)
    const nativeRes = await fetch(`${daemon.url}/api/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Native Token Agent', division: 'Ops', role: 'Native' }),
    }).then((r) => r.json() as Promise<{ agent: import('@command-center/shared').AgentRecord }>);
    const nativeAgent = nativeRes.agent;

    const cb = new ContextBuilder(daemon.store, daemon.workspaces, daemon.vaultService);
    const p1 = cb.buildSystemPrompt(nativeAgent);
    await new Promise((r) => setTimeout(r, 25));
    const p2 = cb.buildSystemPrompt(nativeAgent);
    assert.equal(p1, p2, 'System prompt MUST be byte-identical across turns to preserve ACP pooling & prompt cache');
    assert.ok(/Current Date:\s+\d{4}-\d{2}-\d{2}/.test(p1), 'Expected date-only Current Date line');
    assert.ok(!/Current Time:\s+\d{4}-\d{2}-\d{2}T/.test(p1), 'Must not include per-millisecond ISO timestamp');
    pass('Check 1: System prompt stable across turns (ACP session pool + prompt cache preserved)');

    // ── Check 2: Context-gated tool schema exposure
    const isoRes = await fetch(`${daemon.url}/api/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'VM Token Agent',
        division: 'Ops',
        role: 'Isolated',
        environment: { mode: 'isolated_desktop' },
      }),
    }).then((r) => r.json() as Promise<{ agent: import('@command-center/shared').AgentRecord }>);
    const isoAgent = isoRes.agent;

    const dmNativeTools = daemon.toolRegistry.listAllowedToolsForAgent(nativeAgent, {
      channelKind: 'dm',
      quietExitEnabled: false,
    });
    const dmNativeNames = new Set(dmNativeTools.map((t) => t.name));
    assert.ok(!dmNativeNames.has('desktop_exec'), 'Native agent must not receive desktop_exec schema');
    assert.ok(!dmNativeNames.has('desktop_screenshot'), 'Native agent must not receive desktop_screenshot schema');
    assert.ok(!dmNativeNames.has('desktop_start_engine'), 'Native agent must not receive desktop_start_engine schema');
    assert.ok(!dmNativeNames.has('delegate_task'), 'DM turn must not receive delegate_task schema');
    assert.ok(!dmNativeNames.has('report_quiet_exit'), 'Chat turn must not receive report_quiet_exit schema');
    assert.ok(!dmNativeNames.has('vault_fill_login'), 'Agent with zero Vault handles must not receive vault_fill_login schema');
    assert.ok(!dmNativeNames.has('vault_fill_card'), 'Agent with zero Vault handles must not receive vault_fill_card schema');

    const fullIsoTools = daemon.toolRegistry.listAllowedToolsForAgent(isoAgent, {
      channelKind: 'room',
      quietExitEnabled: true,
    });
    const fullIsoNames = new Set(fullIsoTools.map((t) => t.name));
    assert.ok(fullIsoNames.has('desktop_exec'));
    assert.ok(fullIsoNames.has('desktop_screenshot'));
    assert.ok(fullIsoNames.has('desktop_start_engine'));
    assert.ok(fullIsoNames.has('delegate_task'));
    assert.ok(fullIsoNames.has('report_quiet_exit'));

    // Granting a Vault handle enables vault_* tools dynamically
    daemon.vaultService.createEntry({
      handle: 'test-site',
      label: 'Test Site',
      kind: 'login',
      domainScope: 'example.com',
      username: 'alice',
      password: 'secret-value-1234',
      allowedAgentIds: [nativeAgent.id],
    });
    const nativeWithVault = daemon.toolRegistry.listAllowedToolsForAgent(nativeAgent, {
      channelKind: 'dm',
      quietExitEnabled: false,
    });
    assert.ok(nativeWithVault.some((t) => t.name === 'vault_fill_login'), 'Agent with Vault handle must see vault_fill_login');

    const fullBytes = JSON.stringify(fullIsoTools).length;
    const dmBytes = JSON.stringify(dmNativeTools).length;
    const savedPct = Math.round(((fullBytes - dmBytes) / fullBytes) * 100);
    pass(
      'Check 2: Context-gated tool schemas',
      `native DM=${dmNativeTools.length} tools (${dmBytes}B) vs full=${fullIsoTools.length} tools (${fullBytes}B), saved ${savedPct}%`,
    );

    // ── Check 3: Compact browser_snapshot & head+tail tool output truncation
    const sampleSnap: BrowserSnapshotResult = {
      url: 'https://example.com/dashboard',
      title: 'Example Dashboard',
      text: 'A'.repeat(4000),
      treeText: Array.from({ length: 40 }, (_, i) => `[e${i + 1}] button "Action ${i + 1}"`).join('\n'),
      elements: Array.from({ length: 40 }, (_, i) => ({
        ref: `e${i + 1}`,
        role: 'button',
        tag: 'button',
        label: `Action ${i + 1}`,
        selector: `#btn-${i + 1}`,
        href: `https://example.com/action/${i + 1}`,
        box: { x: i * 10, y: 100, width: 80, height: 32 },
      })),
      inputs: Array.from({ length: 15 }, (_, i) => ({
        ref: `i${i + 1}`,
        selector: `#inp-${i + 1}`,
        type: 'text',
        name: `field_${i + 1}`,
        placeholder: `Enter field ${i + 1}`,
      })),
      buttons: Array.from({ length: 40 }, (_, i) => ({
        ref: `e${i + 1}`,
        selector: `#btn-${i + 1}`,
        text: `Action ${i + 1}`,
      })),
    };
    const rawSize = JSON.stringify(sampleSnap).length;
    const compactSnap = formatCompactBrowserSnapshot(sampleSnap);
    const compactSize = JSON.stringify(compactSnap).length;
    const snapSavedPct = Math.round(((rawSize - compactSize) / rawSize) * 100);
    assert.ok(!('elements' in compactSnap));
    assert.ok(!('inputs' in compactSnap));
    assert.ok(!('buttons' in compactSnap));
    assert.equal(compactSnap.elementCount, 40);
    assert.equal(compactSnap.text.length, 2500);
    assert.ok(snapSavedPct >= 50, `Expected >=50% snapshot reduction, got ${snapSavedPct}%`);

    const bigLog = 'HEAD_MARKER\n' + 'x'.repeat(25_000) + '\nTAIL_ERROR_TRACE';
    const truncated = truncateToolOutputForLlm(bigLog, 16_000, 4_000);
    assert.equal(truncated.truncated, true);
    assert.ok(truncated.omittedChars > 0);
    assert.ok(truncated.text.startsWith('HEAD_MARKER'));
    assert.ok(truncated.text.endsWith('TAIL_ERROR_TRACE'));
    assert.ok(truncated.text.includes('omitted for token efficiency'));
    pass(
      'Check 3: Compact snapshot & head+tail truncation',
      `raw=${rawSize}B -> compact=${compactSize}B (${snapSavedPct}% smaller)`,
    );

    console.log('\nALL VERIFY TOKEN EFFICIENCY CHECKS PASSED (3/3)');
  } finally {
    await daemon.close();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((err) => {
  console.error('VERIFY TOKEN EFFICIENCY FAILED:', err);
  process.exit(1);
});
