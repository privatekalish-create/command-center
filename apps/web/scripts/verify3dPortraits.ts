import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { chromium, type Browser, type BrowserContext, type Page, type Request } from 'playwright-core';
import {
  AgentPortrait3dConfigSchema,
  PORTRAIT_3D_MODEL_IDS,
  PORTRAIT_3D_STATES,
  resolveAgentPortraitState,
  type AgentRecord,
  type Portrait3dModelId,
} from '@command-center/shared';
import {
  buildMirroredPortrait3dPayload,
  hydrateMirroredPortrait3d,
  sanitizePortrait3dConfig,
} from '../src/lib/portraits3d/storage.js';
import { createDaemonApp } from '../../daemon/src/index.js';
import { detectBrowserExecutable } from '../../daemon/src/browser/browserManager.js';
import type { AgentTurnRequest, ModelProviderAdapter, TurnEvent } from '../../daemon/src/providers/types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const portraitsDir = path.join(repoRoot, 'apps', 'web', 'src', 'assets', 'portraits3d');
const legacyModelsDir = path.join(repoRoot, 'apps', 'web', 'src', 'assets', 'models', 'portraits');

const REQUIRED_PORTRAIT_FILES = [
  'idle.webp',
  'blink.webp',
  'working.webp',
  'waiting.webp',
  'depth_normal.webp',
] as const;

const MAX_SINGLE_ASSET_BYTES = 512 * 1024;
const MAX_TOTAL_ASSETS_BYTES = 6 * 1024 * 1024;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

interface DecodedPng {
  width: number;
  height: number;
  rgba: Uint8Array;
}

interface PixelDiffStats {
  totalPixels: number;
  changedPixels: number;
  changedRatio: number;
  meanChannelDelta: number;
}

function pass(step: string, detail?: string): void {
  console.log(`PASS  ${step}${detail ? ` — ${detail}` : ''}`);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngRgba(pngBuf: Buffer): DecodedPng {
  assert.ok(pngBuf.length >= 33, 'PNG buffer too short');
  assert.ok(pngBuf.subarray(0, 8).equals(PNG_SIG), 'Invalid PNG signature');

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatParts: Buffer[] = [];
  let offset = 8;

  while (offset + 12 <= pngBuf.length) {
    const length = pngBuf.readUInt32BE(offset);
    const type = pngBuf.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    assert.ok(dataEnd + 4 <= pngBuf.length, `PNG chunk ${type} exceeds buffer`);
    const data = pngBuf.subarray(dataStart, dataEnd);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  assert.ok(width > 0 && height > 0, 'PNG missing IHDR dimensions');
  assert.equal(bitDepth, 8, `Unsupported PNG bit depth ${bitDepth}`);
  assert.ok(colorType === 6 || colorType === 2, `Unsupported PNG color type ${colorType}`);
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  assert.equal(raw.length, height * (1 + stride), 'Unexpected inflated PNG byte length');

  const unfiltered = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    const rowIn = y * (1 + stride);
    const filter = raw[rowIn];
    const rowOut = y * stride;
    const prevRowOut = (y - 1) * stride;
    for (let x = 0; x < stride; x += 1) {
      const val = raw[rowIn + 1 + x];
      const a = x >= bpp ? unfiltered[rowOut + x - bpp] : 0;
      const b = y > 0 ? unfiltered[prevRowOut + x] : 0;
      const c = y > 0 && x >= bpp ? unfiltered[prevRowOut + x - bpp] : 0;
      let recon = val;
      if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
      unfiltered[rowOut + x] = recon;
    }
  }

  if (colorType === 6) {
    return { width, height, rgba: unfiltered };
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i += 1, j += 3) {
    rgba[i * 4] = unfiltered[j];
    rgba[i * 4 + 1] = unfiltered[j + 1];
    rgba[i * 4 + 2] = unfiltered[j + 2];
    rgba[i * 4 + 3] = 255;
  }
  return { width, height, rgba };
}

function diffPngBuffers(bufA: Buffer, bufB: Buffer, channelThreshold = 3): PixelDiffStats {
  const a = decodePngRgba(bufA);
  const b = decodePngRgba(bufB);
  assert.equal(a.width, b.width, `PNG width mismatch (${a.width} vs ${b.width})`);
  assert.equal(a.height, b.height, `PNG height mismatch (${a.height} vs ${b.height})`);

  const totalPixels = a.width * a.height;
  let changedPixels = 0;
  let deltaSum = 0;

  for (let i = 0; i < totalPixels; i += 1) {
    const off = i * 4;
    const dr = Math.abs(a.rgba[off] - b.rgba[off]);
    const dg = Math.abs(a.rgba[off + 1] - b.rgba[off + 1]);
    const db = Math.abs(a.rgba[off + 2] - b.rgba[off + 2]);
    const da = Math.abs(a.rgba[off + 3] - b.rgba[off + 3]);
    const maxD = Math.max(dr, dg, db, da);
    deltaSum += (dr + dg + db + da) / 4;
    if (maxD >= channelThreshold) {
      changedPixels += 1;
    }
  }

  return {
    totalPixels,
    changedPixels,
    changedRatio: changedPixels / totalPixels,
    meanChannelDelta: deltaSum / totalPixels,
  };
}

function verifyPortraitAssets(): void {
  assert.equal(
    PORTRAIT_3D_MODEL_IDS.length,
    6,
    `Expected 6 approved 3D portrait models, got ${PORTRAIT_3D_MODEL_IDS.length}`,
  );

  // Confirm no legacy procedural .glb files remain
  if (fs.existsSync(legacyModelsDir)) {
    const legacyGlbs = fs.readdirSync(legacyModelsDir).filter((f) => f.toLowerCase().endsWith('.glb'));
    assert.deepEqual(legacyGlbs, [], `Legacy .glb files must be removed: ${legacyGlbs.join(', ')}`);
  }

  let totalBytes = 0;
  const perModelDetails: string[] = [];

  for (const modelId of PORTRAIT_3D_MODEL_IDS) {
    const modelDir = path.join(portraitsDir, modelId);
    assert.ok(fs.existsSync(modelDir), `Missing portrait asset folder: ${modelDir}`);
    let modelBytes = 0;

    for (const fileName of REQUIRED_PORTRAIT_FILES) {
      const filePath = path.join(modelDir, fileName);
      assert.ok(fs.existsSync(filePath), `Missing portrait asset: ${filePath}`);
      const stat = fs.statSync(filePath);
      assert.ok(
        stat.size > 3_000 && stat.size <= MAX_SINGLE_ASSET_BYTES,
        `${modelId}/${fileName} size ${stat.size} bytes outside (3KB..${MAX_SINGLE_ASSET_BYTES})`,
      );
      const raw = fs.readFileSync(filePath);
      assert.ok(raw.length >= 12, `${modelId}/${fileName} too short for RIFF/WEBP header`);
      assert.equal(raw.toString('ascii', 0, 4), 'RIFF', `${modelId}/${fileName} missing RIFF header`);
      assert.equal(raw.toString('ascii', 8, 12), 'WEBP', `${modelId}/${fileName} missing WEBP signature`);
      modelBytes += stat.size;
    }

    totalBytes += modelBytes;
    perModelDetails.push(`${modelId} (${(modelBytes / 1024).toFixed(0)}KB)`);
  }

  assert.ok(
    totalBytes <= MAX_TOTAL_ASSETS_BYTES,
    `Total portrait WebP size ${totalBytes} exceeds ${MAX_TOTAL_ASSETS_BYTES} bytes`,
  );
  pass(
    '1. Offline WebP portrait asset integrity',
    `${PORTRAIT_3D_MODEL_IDS.length} models / ${PORTRAIT_3D_MODEL_IDS.length * REQUIRED_PORTRAIT_FILES.length} WebP files (${(totalBytes / (1024 * 1024)).toFixed(2)} MB total): ${perModelDetails.join('; ')}`,
  );
}

function verifyStateAndPersistenceUnits(): void {
  // State mapping across all status + pendingApprovalsCount combinations
  assert.equal(resolveAgentPortraitState(undefined, 0), 'idle');
  assert.equal(resolveAgentPortraitState('idle', 0), 'idle');
  assert.equal(resolveAgentPortraitState('offline', 0), 'idle');
  assert.equal(resolveAgentPortraitState('executing', 0), 'working');
  assert.equal(resolveAgentPortraitState('awaiting_auth', 0), 'waiting_approval');
  assert.equal(resolveAgentPortraitState('idle', 1), 'waiting_approval');
  assert.equal(resolveAgentPortraitState('executing', 2), 'waiting_approval');
  assert.equal(resolveAgentPortraitState('offline', 1), 'waiting_approval');

  // Round-trip mirrored payload & Zod schema validation for every model
  for (const modelId of PORTRAIT_3D_MODEL_IDS) {
    const mirrored = buildMirroredPortrait3dPayload(modelId);
    const parsed = AgentPortrait3dConfigSchema.parse(mirrored);
    assert.equal(parsed.version, 1);
    assert.equal(parsed.modelId, modelId);

    const hydrated = hydrateMirroredPortrait3d(mirrored);
    assert.deepEqual(hydrated, parsed);
  }

  // Safe handling of legacy pixelPortrait or malformed payloads
  assert.equal(
    hydrateMirroredPortrait3d({
      version: 1,
      paletteId: 'tactical-indigo',
      pngDataUrl: 'data:image/png;base64,AAAA',
    }),
    null,
  );
  assert.equal(hydrateMirroredPortrait3d({ version: 2, modelId: 'vanguard-architect' }), null);
  assert.equal(sanitizePortrait3dConfig({ version: 1, modelId: 'non-existent-model' }), null);
  assert.equal(sanitizePortrait3dConfig(null), null);

  pass(
    '2. State mapping & persistence unit checks',
    'resolveAgentPortraitState + buildMirroredPortrait3dPayload/hydrateMirroredPortrait3d + legacy payload rejection verified',
  );
}

function resolveChromeOrEdgeExecutable(): string {
  const detected = detectBrowserExecutable();
  if (detected) return detected;
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Chrome or Edge executable is required for verify3dPortraits.');
}

function attachNetworkAndErrorGuards(
  page: Page,
  localOrigin: string,
  consoleErrors: string[],
  pageErrors: string[],
  externalAssetRequests: string[],
): void {
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  // Intercept pre-existing index.html Google Font links locally so offline mode emits zero ERR_FAILED noise,
  // while still inspecting every outgoing request for forbidden external portrait/asset loads.
  void page.route('**/*', async (route) => {
    const reqUrl = route.request().url();
    if (
      reqUrl.startsWith(localOrigin) ||
      reqUrl.startsWith('data:') ||
      reqUrl.startsWith('blob:') ||
      reqUrl.startsWith('about:')
    ) {
      await route.continue();
      return;
    }
    const parsed = new URL(reqUrl);
    if (parsed.hostname === 'fonts.googleapis.com' || parsed.hostname === 'fonts.gstatic.com') {
      await route.fulfill({ status: 200, contentType: 'text/css', body: '' });
      return;
    }
    externalAssetRequests.push(reqUrl);
    await route.abort();
  });

  page.on('request', (req: Request) => {
    const reqUrl = req.url();
    if (
      reqUrl.startsWith(localOrigin) ||
      reqUrl.startsWith('data:') ||
      reqUrl.startsWith('blob:') ||
      reqUrl.startsWith('about:')
    ) {
      return;
    }
    const parsed = new URL(reqUrl);
    const isPreExistingFont =
      parsed.hostname === 'fonts.googleapis.com' || parsed.hostname === 'fonts.gstatic.com';
    const lowerPath = parsed.pathname.toLowerCase();
    const isForbiddenAsset =
      /\.(glb|gltf|hdr|exr|png|webp|jpg|jpeg|wasm|js|mjs|bin|ktx2)(\?|$)/.test(lowerPath) ||
      !isPreExistingFont;
    if (isForbiddenAsset) {
      externalAssetRequests.push(`${req.resourceType()}: ${reqUrl}`);
    }
  });
}

async function waitForPortraitsReady(page: Page): Promise<void> {
  await page.waitForSelector('canvas[data-portrait-3d="true"][data-portrait-ready="true"]', {
    timeout: 20_000,
  });
  await page.waitForFunction(
    () => {
      const canvases = Array.from(document.querySelectorAll('canvas[data-portrait-3d="true"]'));
      if (canvases.length === 0) return false;
      return canvases.every(
        (c) =>
          c.getAttribute('data-portrait-ready') === 'true' &&
          c.getAttribute('data-portrait-fallback') !== '2d',
      );
    },
    undefined,
    { timeout: 20_000 },
  );
  const fallbackCount = await page.locator('[data-portrait-fallback="2d"]').count();
  assert.equal(fallbackCount, 0, `Expected zero 2D portrait fallbacks, found ${fallbackCount}`);
}

async function captureSequentialFrames(
  target: ReturnType<Page['locator']>,
  count: number,
  intervalMs: number,
): Promise<Buffer[]> {
  const frames: Buffer[] = [];
  for (let i = 0; i < count; i += 1) {
    if (i > 0) {
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    frames.push(await target.screenshot({ animations: 'allow' }));
  }
  return frames;
}

async function verifyBrowserRenderOfflineDiffsAndViewports(screenshotDir: string): Promise<void> {
  const webDistIndex = path.join(repoRoot, 'apps', 'web', 'dist', 'index.html');
  assert.ok(fs.existsSync(webDistIndex), `Built web bundle required at ${webDistIndex}. Run npm.cmd run build first.`);

  const executablePath = resolveChromeOrEdgeExecutable();
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-portraits-3d-'));
  const prevDataDir = process.env.CC_DATA_DIR;
  process.env.CC_DATA_DIR = tmpDataDir;

  const daemon = await createDaemonApp({
    dataDir: tmpDataDir,
    webDistDir: path.join(repoRoot, 'apps', 'web', 'dist'),
    host: '127.0.0.1',
    port: 0,
    healthCheckIntervalMs: 0,
    serveWeb: true,
    logger: false,
    autoConnectMcp: false,
    startScheduler: false,
  });

  const browser: Browser = await chromium.launch({
    headless: true,
    executablePath,
    args: [
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
    ],
  });

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const externalAssetRequests: string[] = [];

  try {
    const base = daemon.url;
    const localOrigin = new URL(base).origin;

    // Register a healthy mock provider so the workspace renders cleanly with zero provider warnings
    const routerAny = daemon.router as unknown as {
      adapters: Map<string, ModelProviderAdapter>;
    };
    const mockProv = daemon.store.createProvider({
      name: 'Portrait QA Mock LLM',
      kind: 'openai_compat',
      config: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock-portrait-1' },
      maxSlots: 2,
      enabled: true,
    });
    const mockAdapter: ModelProviderAdapter = {
      id: mockProv.id,
      kind: 'openai_compat',
      name: 'Portrait QA Mock LLM',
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
        return { ok: true, latencyMs: 1, status: 'healthy', models: ['mock-portrait-1'] };
      },
      getSlotMetrics() {
        return { activeSlots: 0, maxSlots: 2, queuedRequests: 0 };
      },
      async *executeTurn(_req: AgentTurnRequest): AsyncGenerator<TurnEvent> {
        yield { type: 'text_delta', text: 'Ready.' };
        yield { type: 'completed', finishReason: 'stop', model: 'mock-portrait-1' };
      },
      async dispose() {},
    };
    routerAny.adapters.set(mockProv.id, mockAdapter);
    daemon.store.updateProviderHealth(mockProv.id, 'healthy', 1, 'ok');

    // Create a clean QA agent with empty chat so the 104px hero portrait renders
    const qaAgent = ((await (
      await fetch(`${base}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Vanguard Lead',
          division: 'Architecture',
          role: 'Lead Systems Architect',
          primaryProviderId: mockProv.id,
          environment: { mode: 'native' },
          portrait3d: buildMirroredPortrait3dPayload('vanguard-architect'),
        }),
      })
    ).json()) as { agent: AgentRecord }).agent;

    // ═══════════════════════════════════════════════════════════════════════════
    // PART A: Desktop (1440x900) — Offline Render, Model Persistence, State Diffs
    // ═══════════════════════════════════════════════════════════════════════════
    const desktopCtx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
    });
    const page = await desktopCtx.newPage();
    attachNetworkAndErrorGuards(page, localOrigin, consoleErrors, pageErrors, externalAssetRequests);

    try {
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      const rosterBtn = page.getByTestId(`roster-agent-${qaAgent.id}`);
      await rosterBtn.waitFor({ state: 'visible', timeout: 10_000 });
      await rosterBtn.click();

      await waitForPortraitsReady(page);
      // Move cursor away from buttons before screenshot
      await page.mouse.move(720, 20);
      await new Promise((r) => setTimeout(r, 350));

      const desktopWsShot = path.join(screenshotDir, 'desktop-workspace.png');
      await page.screenshot({ path: desktopWsShot });

      // Open AgentModal directly to Portrait Studio by clicking the clickable console portrait
      const customizeTrigger = page.locator('button[title="Customize agent portrait"]').first();
      await customizeTrigger.waitFor({ state: 'visible', timeout: 5_000 });
      await customizeTrigger.click();

      await page.getByTestId('portrait-studio-section').waitFor({ state: 'visible', timeout: 8_000 });
      for (const modelId of PORTRAIT_3D_MODEL_IDS) {
        const card = page.getByTestId(`portrait-model-card-${modelId}`);
        await card.waitFor({ state: 'visible', timeout: 10_000 });
      }
      await waitForPortraitsReady(page);

      // Verify Studio state animations + sequential frame diffs (idle -> working -> waiting_approval)
      const studioPreviewCanvas = page
        .getByTestId('portrait-studio-preview')
        .locator('canvas[data-portrait-3d="true"]');

      // 1) IDLE
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="portrait-studio-preview"] canvas[data-portrait-3d="true"]')
            ?.getAttribute('data-portrait-state') === 'idle',
      );
      await new Promise((r) => setTimeout(r, 300));
      const idleFrames = await captureSequentialFrames(studioPreviewCanvas, 3, 450);
      const idleDiff01 = diffPngBuffers(idleFrames[0], idleFrames[1]);
      const idleDiff12 = diffPngBuffers(idleFrames[1], idleFrames[2]);
      assert.ok(
        idleDiff01.changedPixels > 0 || idleDiff12.changedPixels > 0,
        `Expected active idle animation across sequential frames (diff01=${idleDiff01.changedPixels}, diff12=${idleDiff12.changedPixels})`,
      );
      await page.mouse.move(10, 10);
      await page.screenshot({ path: path.join(screenshotDir, 'studio-idle.png') });

      // 2) WORKING
      await page.getByTestId('portrait-state-btn-working').click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="portrait-studio-preview"] canvas[data-portrait-3d="true"]')
            ?.getAttribute('data-portrait-state') === 'working',
      );
      await new Promise((r) => setTimeout(r, 420)); // allow crossfade + motion
      const workingFrames = await captureSequentialFrames(studioPreviewCanvas, 3, 300);
      const workDiff01 = diffPngBuffers(workingFrames[0], workingFrames[1]);
      const workDiff12 = diffPngBuffers(workingFrames[1], workingFrames[2]);
      assert.ok(
        workDiff01.changedPixels > 0 && workDiff12.changedPixels > 0,
        `Expected active working animation across sequential frames (diff01=${workDiff01.changedPixels}, diff12=${workDiff12.changedPixels})`,
      );
      const idleVsWorking = diffPngBuffers(idleFrames[1], workingFrames[1]);
      assert.ok(
        idleVsWorking.changedPixels > 50,
        `Expected working state to differ visually from idle (changedPixels=${idleVsWorking.changedPixels})`,
      );
      await page.mouse.move(10, 10);
      await page.screenshot({ path: path.join(screenshotDir, 'studio-working.png') });

      // 3) WAITING APPROVAL
      await page.getByTestId('portrait-state-btn-waiting_approval').click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="portrait-studio-preview"] canvas[data-portrait-3d="true"]')
            ?.getAttribute('data-portrait-state') === 'waiting_approval',
      );
      await new Promise((r) => setTimeout(r, 420));
      const waitingFrames = await captureSequentialFrames(studioPreviewCanvas, 3, 300);
      const waitDiff01 = diffPngBuffers(waitingFrames[0], waitingFrames[1]);
      const waitDiff12 = diffPngBuffers(waitingFrames[1], waitingFrames[2]);
      assert.ok(
        waitDiff01.changedPixels > 0 && waitDiff12.changedPixels > 0,
        `Expected active waiting_approval animation across sequential frames (diff01=${waitDiff01.changedPixels}, diff12=${waitDiff12.changedPixels})`,
      );
      const idleVsWaiting = diffPngBuffers(idleFrames[1], waitingFrames[1]);
      const workVsWaiting = diffPngBuffers(workingFrames[1], waitingFrames[1]);
      assert.ok(
        idleVsWaiting.changedPixels > 50 && workVsWaiting.changedPixels > 50,
        `Expected waiting_approval to differ visually from idle (${idleVsWaiting.changedPixels} px) and working (${workVsWaiting.changedPixels} px)`,
      );
      await page.mouse.move(10, 10);
      await page.screenshot({ path: path.join(screenshotDir, 'studio-waiting-approval.png') });

      // Select alternate model (aegis-synth), capture studio-alt-model.png, save & verify persistence across reload
      const altModelId: Portrait3dModelId = 'aegis-synth';
      await page.getByTestId('portrait-state-btn-idle').click();
      await page.getByTestId(`portrait-model-card-${altModelId}`).click();
      await page.waitForFunction(
        (expectedModel) => {
          const c = document.querySelector(
            '[data-testid="portrait-studio-preview"] canvas[data-portrait-3d="true"]',
          );
          return (
            c?.getAttribute('data-portrait-model') === expectedModel &&
            c?.getAttribute('data-portrait-ready') === 'true' &&
            c?.getAttribute('data-portrait-fallback') !== '2d'
          );
        },
        altModelId,
        { timeout: 15_000 },
      );
      await new Promise((r) => setTimeout(r, 350));
      await page.mouse.move(10, 10);
      await page.screenshot({ path: path.join(screenshotDir, 'studio-alt-model.png') });

      await page.getByTestId('portrait-save-btn').click();
      await page.getByText('3D portrait saved to agent.').waitFor({ state: 'visible', timeout: 8_000 });
      await page.getByRole('button', { name: 'CANCEL' }).click();
      await page.getByTestId('portrait-studio-section').waitFor({ state: 'hidden', timeout: 5_000 });

      // Reload page & verify daemon toolPolicy.portrait3d persisted and re-rendered
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByTestId(`roster-agent-${qaAgent.id}`).click();
      await waitForPortraitsReady(page);

      const persistedAgent = daemon.store.getAgent(qaAgent.id)!;
      const mirrored = hydrateMirroredPortrait3d(
        (persistedAgent.toolPolicy as Record<string, unknown>)?.portrait3d,
      );
      assert.equal(mirrored?.modelId, altModelId, 'Daemon toolPolicy.portrait3d must persist selected model');

      // Live workspace agent status transitions (idle -> executing -> approvalGate waiting_approval -> idle)
      const heroCanvas = page
        .locator('main button[title="Customize agent portrait"] canvas[data-portrait-3d="true"]')
        .last();
      await heroCanvas.waitFor({ state: 'visible', timeout: 5_000 });
      assert.equal(await heroCanvas.getAttribute('data-portrait-model'), altModelId);
      assert.equal(await heroCanvas.getAttribute('data-portrait-state'), 'idle');
      const liveIdleFrame = await heroCanvas.screenshot({ animations: 'allow' });

      // Transition agent to executing -> working
      const patchExecRes = await fetch(`${base}/api/agents/${qaAgent.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'executing' }),
      });
      assert.equal(patchExecRes.ok, true);
      await page.waitForFunction(
        () => {
          const nodes = Array.from(
            document.querySelectorAll('main button[title="Customize agent portrait"] canvas[data-portrait-3d="true"]'),
          );
          const hero = nodes[nodes.length - 1];
          return hero?.getAttribute('data-portrait-state') === 'working';
        },
        undefined,
        { timeout: 8_000 },
      );
      await new Promise((r) => setTimeout(r, 420));
      const liveWorkingFrames = await captureSequentialFrames(heroCanvas, 2, 300);
      const liveWorkDiff = diffPngBuffers(liveWorkingFrames[0], liveWorkingFrames[1]);
      assert.ok(liveWorkDiff.changedPixels > 0, 'Live workspace working portrait must animate');
      assert.ok(
        diffPngBuffers(liveIdleFrame, liveWorkingFrames[1]).changedPixels > 25,
        'Live workspace working state must differ visually from idle',
      );

      // Trigger real pending approval via ApprovalGate -> waiting_approval
      const approvalJob = daemon.store.createJob({
        channelId: qaAgent.dmChannelId!,
        agentId: qaAgent.id,
        triggerType: 'chat',
        status: 'running',
      });
      const approvalPromise = daemon.approvalGate.requestApproval({
        jobId: approvalJob.id,
        channelId: qaAgent.dmChannelId!,
        agentId: qaAgent.id,
        toolName: 'file_write',
        riskTier: 'high',
        accountScope: null,
        scopeSummary: 'Verify live waiting_approval portrait state',
        payload: { path: 'test.txt' },
      });
      await page.waitForFunction(
        () => {
          const nodes = Array.from(
            document.querySelectorAll('main button[title="Customize agent portrait"] canvas[data-portrait-3d="true"]'),
          );
          const hero = nodes[nodes.length - 1];
          return hero?.getAttribute('data-portrait-state') === 'waiting_approval';
        },
        undefined,
        { timeout: 8_000 },
      );
      await new Promise((r) => setTimeout(r, 420));
      const liveWaitFrames = await captureSequentialFrames(heroCanvas, 2, 300);
      const liveWaitDiff = diffPngBuffers(liveWaitFrames[0], liveWaitFrames[1]);
      assert.ok(liveWaitDiff.changedPixels > 0, 'Live workspace waiting_approval portrait must animate');
      assert.ok(
        diffPngBuffers(liveWorkingFrames[1], liveWaitFrames[1]).changedPixels > 25,
        'Live workspace waiting_approval state must differ visually from working',
      );

      // Cleanly resolve pending approval & restore idle state
      const pendingList = daemon.store.listApprovals({ agentId: qaAgent.id, status: 'pending' });
      for (const ap of pendingList) {
        await fetch(`${base}/api/approvals/${ap.id}/resolve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision: 'deny', note: 'QA test complete' }),
        });
      }
      await approvalPromise;
      daemon.store.updateJob(approvalJob.id, { status: 'completed' });
      await fetch(`${base}/api/agents/${qaAgent.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'idle' }),
      });
      await page.waitForFunction(() => {
        const nodes = Array.from(
          document.querySelectorAll('main button[title="Customize agent portrait"] canvas[data-portrait-3d="true"]'),
        );
        const hero = nodes[nodes.length - 1];
        return hero?.getAttribute('data-portrait-state') === 'idle';
      });

      pass(
        '3. Desktop 3D render, persistence & sequential frame-diffs',
        `idleΔ=${idleDiff01.changedPixels}/${idleDiff12.changedPixels}px, workΔ=${workDiff01.changedPixels}/${workDiff12.changedPixels}px, waitΔ=${waitDiff01.changedPixels}/${waitDiff12.changedPixels}px, cross-state=${idleVsWorking.changedPixels}/${idleVsWaiting.changedPixels}/${workVsWaiting.changedPixels}px, persisted=${altModelId}`,
      );
    } finally {
      await desktopCtx.close();
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // PART B: Foldable (760x840) Screenshots & Layout Check
    // ═══════════════════════════════════════════════════════════════════════════
    const foldableCtx = await browser.newContext({
      viewport: { width: 760, height: 840 },
      deviceScaleFactor: 1,
    });
    const fPage = await foldableCtx.newPage();
    attachNetworkAndErrorGuards(fPage, localOrigin, consoleErrors, pageErrors, externalAssetRequests);
    try {
      await fPage.goto(base, { waitUntil: 'domcontentloaded' });
      // Select our QA agent via roster toggle if needed
      const rosterBtn = fPage.getByTestId(`roster-agent-${qaAgent.id}`);
      if (!(await rosterBtn.isVisible().catch(() => false))) {
        await fPage.getByLabel('Toggle agents roster').click();
      }
      await rosterBtn.waitFor({ state: 'visible', timeout: 8_000 });
      await rosterBtn.click();
      await waitForPortraitsReady(fPage);
      await new Promise((r) => setTimeout(r, 350));
      await fPage.mouse.move(10, 10);
      await fPage.screenshot({ path: path.join(screenshotDir, 'foldable-workspace.png') });

      await fPage.locator('button[title="Customize agent portrait"]').first().click();
      await fPage.getByTestId('portrait-studio-section').waitFor({ state: 'visible', timeout: 8_000 });
      await waitForPortraitsReady(fPage);
      await new Promise((r) => setTimeout(r, 350));
      await fPage.mouse.move(10, 10);
      await fPage.screenshot({ path: path.join(screenshotDir, 'foldable-studio.png') });

      const studioFits = await fPage.getByTestId('portrait-studio-section').evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && el.scrollWidth <= el.clientWidth + 2;
      });
      assert.equal(studioFits, true, 'Foldable Portrait Studio must fit cleanly without horizontal overflow');
      pass('4. Foldable (760x840) viewport & Studio check', '0 fallbacks, zero overflow');
    } finally {
      await foldableCtx.close();
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // PART C: Mobile (390x844, hasTouch: true) Screenshots & Layout Check
    // ═══════════════════════════════════════════════════════════════════════════
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 1,
    });
    const mPage = await mobileCtx.newPage();
    attachNetworkAndErrorGuards(mPage, localOrigin, consoleErrors, pageErrors, externalAssetRequests);
    try {
      await mPage.goto(base, { waitUntil: 'domcontentloaded' });
      await mPage.getByLabel('Toggle agents roster').tap();
      const drawer = mPage.getByTestId('mobile-roster-drawer');
      await drawer.waitFor({ state: 'visible', timeout: 8_000 });
      await drawer.getByTestId(`roster-agent-${qaAgent.id}`).tap();
      await drawer.waitFor({ state: 'hidden', timeout: 5_000 });

      await waitForPortraitsReady(mPage);
      await new Promise((r) => setTimeout(r, 350));
      await mPage.screenshot({ path: path.join(screenshotDir, 'mobile-workspace.png') });

      await mPage.locator('button[title="Customize agent portrait"]').first().tap();
      await mPage.getByTestId('portrait-studio-section').waitFor({ state: 'visible', timeout: 8_000 });
      await waitForPortraitsReady(mPage);
      await new Promise((r) => setTimeout(r, 350));
      await mPage.screenshot({ path: path.join(screenshotDir, 'mobile-studio.png') });

      const mobileFits = await mPage.getByTestId('portrait-studio-section').evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && el.scrollWidth <= el.clientWidth + 2;
      });
      assert.equal(mobileFits, true, 'Mobile Portrait Studio must fit cleanly without horizontal overflow');
      pass('5. Mobile (390x844) viewport & Studio check', '0 fallbacks, zero overflow');
    } finally {
      await mobileCtx.close();
    }

    assert.deepEqual(
      externalAssetRequests,
      [],
      `Forbidden external network requests detected: ${externalAssetRequests.join('; ')}`,
    );
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
    pass('6. Zero external network & error check', '0 external portrait/asset requests, 0 console/page errors');

    // ═══════════════════════════════════════════════════════════════════════════
    // PART D: Disabled-WebGL Graceful 2D Fallback Check
    // ═══════════════════════════════════════════════════════════════════════════
    const noGlBrowser = await chromium.launch({
      headless: true,
      executablePath,
      args: ['--disable-webgl', '--disable-webgl2', '--disable-gpu'],
    });
    const noGlConsoleErrors: string[] = [];
    const noGlPageErrors: string[] = [];
    try {
      const noGlCtx = await noGlBrowser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
      });
      const noGlPage = await noGlCtx.newPage();
      attachNetworkAndErrorGuards(
        noGlPage,
        localOrigin,
        noGlConsoleErrors,
        noGlPageErrors,
        externalAssetRequests,
      );
      try {
        await noGlPage.goto(base, { waitUntil: 'domcontentloaded' });
        await noGlPage.getByTestId(`roster-agent-${qaAgent.id}`).waitFor({ state: 'visible', timeout: 10_000 });
        await noGlPage.getByTestId(`roster-agent-${qaAgent.id}`).click();
        await noGlPage.waitForSelector(
          'canvas[data-portrait-3d="true"][data-portrait-fallback="2d"][data-portrait-ready="true"]',
          { timeout: 10_000 },
        );
        const fallbackInfo = await noGlPage.evaluate(() => {
          const canvases = Array.from(document.querySelectorAll('canvas[data-portrait-3d="true"]'));
          return {
            total: canvases.length,
            fallbackCount: canvases.filter((c) => c.getAttribute('data-portrait-fallback') === '2d').length,
            readyCount: canvases.filter((c) => c.getAttribute('data-portrait-ready') === 'true').length,
            allSized: canvases.every((c) => {
              const r = c.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            }),
          };
        });
        assert.ok(fallbackInfo.total > 0, 'Expected portrait canvases to mount when WebGL is disabled');
        assert.equal(
          fallbackInfo.fallbackCount,
          fallbackInfo.total,
          `All ${fallbackInfo.total} portraits should cleanly activate 2D fallback (got ${fallbackInfo.fallbackCount})`,
        );
        assert.equal(fallbackInfo.readyCount, fallbackInfo.total, 'All 2D fallback portraits must report ready');
        assert.equal(fallbackInfo.allSized, true, 'All 2D fallback portraits must have non-zero bounding boxes');
        assert.deepEqual(
          noGlConsoleErrors,
          [],
          `Unexpected console errors with WebGL disabled: ${noGlConsoleErrors.join('; ')}`,
        );
        assert.deepEqual(
          noGlPageErrors,
          [],
          `Unexpected page errors with WebGL disabled: ${noGlPageErrors.join('; ')}`,
        );
        assert.deepEqual(
          externalAssetRequests,
          [],
          `Forbidden external network requests with WebGL disabled: ${externalAssetRequests.join('; ')}`,
        );
        pass(
          '7. Disabled-WebGL 2D fallback regression check',
          `${fallbackInfo.fallbackCount}/${fallbackInfo.total} portraits rendered 2D fallback with 0 console/page errors`,
        );
      } finally {
        await noGlCtx.close();
      }
    } finally {
      await noGlBrowser.close();
    }
  } finally {
    await browser.close();
    await daemon.close();
    if (prevDataDir === undefined) delete process.env.CC_DATA_DIR;
    else process.env.CC_DATA_DIR = prevDataDir;
    try {
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    } catch {
      // Ignore Windows SQLite lock release delay
    }
  }
}

async function main(): Promise<void> {
  const customScreenshotDir = process.env.CC_PORTRAIT_SCREENSHOT_DIR?.trim();
  const screenshotDir = customScreenshotDir
    ? path.resolve(customScreenshotDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'cc-portrait-shots-'));
  fs.mkdirSync(screenshotDir, { recursive: true });

  try {
    verifyPortraitAssets();
    verifyStateAndPersistenceUnits();
    await verifyBrowserRenderOfflineDiffsAndViewports(screenshotDir);
    console.log(`\nALL 3D PORTRAIT VERIFICATION CHECKS PASSED (screenshots: ${screenshotDir})`);
  } finally {
    if (!customScreenshotDir) {
      try {
        fs.rmSync(screenshotDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}

void main().catch((err) => {
  console.error('[verify:portraits-3d] FAILED:', err);
  process.exit(1);
});
