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
  isAgentActivityTypingPhase,
  resolveAgentPortraitState,
  type AgentActivityPhase,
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
  'typing_a.webp',
  'typing_b.webp',
  'typing_depth_normal.webp',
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

function diffPngBuffersInternal(
  bufA: Buffer,
  bufB: Buffer,
  channelThreshold = 3,
  excludeYRange?: [number, number],
): PixelDiffStats {
  const a = decodePngRgba(bufA);
  const b = decodePngRgba(bufB);
  assert.equal(a.width, b.width, `PNG width mismatch (${a.width} vs ${b.width})`);
  assert.equal(a.height, b.height, `PNG height mismatch (${a.height} vs ${b.height})`);

  let sampledPixels = 0;
  let changedPixels = 0;
  let deltaSum = 0;

  for (let y = 0; y < a.height; y += 1) {
    if (excludeYRange) {
      const yNorm = y / a.height;
      if (yNorm >= excludeYRange[0] && yNorm <= excludeYRange[1]) {
        continue;
      }
    }
    for (let x = 0; x < a.width; x += 1) {
      const i = y * a.width + x;
      const off = i * 4;
      const dr = Math.abs(a.rgba[off] - b.rgba[off]);
      const dg = Math.abs(a.rgba[off + 1] - b.rgba[off + 1]);
      const db = Math.abs(a.rgba[off + 2] - b.rgba[off + 2]);
      const da = Math.abs(a.rgba[off + 3] - b.rgba[off + 3]);
      const maxD = Math.max(dr, dg, db, da);
      sampledPixels += 1;
      deltaSum += (dr + dg + db + da) / 4;
      if (maxD >= channelThreshold) {
        changedPixels += 1;
      }
    }
  }

  return {
    totalPixels: sampledPixels,
    changedPixels,
    changedRatio: sampledPixels > 0 ? changedPixels / sampledPixels : 0,
    meanChannelDelta: sampledPixels > 0 ? deltaSum / sampledPixels : 0,
  };
}

function diffPngBuffers(bufA: Buffer, bufB: Buffer, channelThreshold = 3): PixelDiffStats {
  return diffPngBuffersInternal(bufA, bufB, channelThreshold);
}

/** Excludes the y in [0.32, 0.50] eye strip so natural micro-blinks do not skew torso/head/rim idle-vs-typing deltas. */
function diffPngBuffersNonEyeBand(bufA: Buffer, bufB: Buffer, channelThreshold = 3): PixelDiffStats {
  return diffPngBuffersInternal(bufA, bufB, channelThreshold, [0.32, 0.5]);
}

function verifyPortraitAssets(): void {
  assert.equal(
    PORTRAIT_3D_MODEL_IDS.length,
    12,
    `Expected 12 approved 3D portrait models, got ${PORTRAIT_3D_MODEL_IDS.length}`,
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

  // Typing phase classification across all AgentActivityPhase values
  const typingPhases: AgentActivityPhase[] = ['thinking', 'working', 'writing'];
  const nonTypingPhases: AgentActivityPhase[] = [
    'waiting_approval',
    'completed',
    'limit_reached',
    'stopped',
    'error',
  ];
  for (const ph of typingPhases) {
    assert.equal(isAgentActivityTypingPhase(ph), true, `Expected phase "${ph}" to be typing`);
  }
  for (const ph of nonTypingPhases) {
    assert.equal(isAgentActivityTypingPhase(ph), false, `Expected phase "${ph}" NOT to be typing`);
  }
  assert.equal(isAgentActivityTypingPhase(null), false);
  assert.equal(isAgentActivityTypingPhase(undefined), false);

  // Round-trip mirrored payload & Zod schema validation for all 12 models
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
    '2. State mapping, typing phases & 12-model persistence unit checks',
    `resolveAgentPortraitState + isAgentActivityTypingPhase + round-trip across ${PORTRAIT_3D_MODEL_IDS.length} models verified`,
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

async function waitForAnimationSettle(page: Page, minMs = 600, minFrames = 12): Promise<void> {
  await Promise.all([
    new Promise((r) => setTimeout(r, minMs)),
    page.evaluate(async (frames) => {
      for (let i = 0; i < frames; i += 1) {
        await new Promise((r) => requestAnimationFrame(r));
      }
    }, minFrames),
  ]);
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

function analyzeSequentialFrames(frames: Buffer[]): {
  diffs: PixelDiffStats[];
  nonEyeDiffs: PixelDiffStats[];
  meanNonEyeDelta: number;
  maxMeanDelta: number;
  allChanged: boolean;
} {
  const diffs: PixelDiffStats[] = [];
  const nonEyeDiffs: PixelDiffStats[] = [];
  for (let i = 0; i + 1 < frames.length; i += 1) {
    diffs.push(diffPngBuffers(frames[i], frames[i + 1]));
    nonEyeDiffs.push(diffPngBuffersNonEyeBand(frames[i], frames[i + 1]));
  }
  const meanNonEyeDelta =
    nonEyeDiffs.reduce((acc, d) => acc + d.meanChannelDelta, 0) / Math.max(1, nonEyeDiffs.length);
  const maxMeanDelta = diffs.reduce((m, d) => Math.max(m, d.meanChannelDelta), 0);
  const allChanged = diffs.every((d) => d.changedPixels > 0);
  return { diffs, nonEyeDiffs, meanNonEyeDelta, maxMeanDelta, allChanged };
}

async function assertNoPortraitClippingOrOverlap(page: Page, agentId: string): Promise<void> {
  const report = await page.evaluate((targetAgentId) => {
    const issues: string[] = [];
    const targets: Array<{ frame: Element; label: string }> = [];

    const headerBtns = Array.from(
      document.querySelectorAll('main button[title="Customize agent portrait"]'),
    );
    if (headerBtns[0]) {
      targets.push({ frame: headerBtns[0], label: 'header-32px' });
      const hr = headerBtns[0].getBoundingClientRect();
      const h1 = headerBtns[0].parentElement?.querySelector('h1');
      if (h1) {
        const b = h1.getBoundingClientRect();
        if (hr.left < b.right - 1 && hr.right > b.left + 1 && hr.top < b.bottom - 1 && hr.bottom > b.top + 1) {
          issues.push('header-32px overlaps h1 title');
        }
      }
      headerBtns[0].parentElement?.querySelectorAll('[data-testid="host-access-badge"]').forEach((badge) => {
        const b = badge.getBoundingClientRect();
        if (hr.left < b.right - 1 && hr.right > b.left + 1 && hr.top < b.bottom - 1 && hr.bottom > b.top + 1) {
          issues.push('header-32px overlaps status badge');
        }
      });
    }

    if (headerBtns.length > 1) {
      const heroBtn = headerBtns[headerBtns.length - 1];
      targets.push({ frame: heroBtn, label: 'hero-104px' });
      const heroR = heroBtn.getBoundingClientRect();
      const h2 = heroBtn.parentElement?.querySelector('h2');
      if (h2) {
        const b = h2.getBoundingClientRect();
        if (heroR.left < b.right - 1 && heroR.right > b.left + 1 && heroR.top < b.bottom - 1 && heroR.bottom > b.top + 1) {
          issues.push('hero-104px overlaps h2 heading');
        }
      }
    }

    const rosterBtn = document.querySelector(`[data-testid="roster-agent-${targetAgentId}"]`);
    if (rosterBtn) {
      const frame = rosterBtn.querySelector('.cc-avatar');
      if (frame) {
        targets.push({ frame, label: 'roster-30px' });
        const rr = frame.getBoundingClientRect();
        const textWrap = rosterBtn.querySelector('.min-w-0.flex-1');
        if (textWrap) {
          const b = textWrap.getBoundingClientRect();
          if (rr.left < b.right - 1 && rr.right > b.left + 1 && rr.top < b.bottom - 1 && rr.bottom > b.top + 1) {
            issues.push('roster-30px overlaps agent label column');
          }
        }
      }
    }

    for (const { frame, label } of targets) {
      const fr = frame.getBoundingClientRect();
      const canvas = frame.querySelector('canvas[data-portrait-3d="true"]');
      if (!canvas) {
        issues.push(`${label}: missing canvas`);
        continue;
      }
      const cr = canvas.getBoundingClientRect();
      if (fr.width <= 0 || fr.height <= 0 || cr.width <= 0 || cr.height <= 0) {
        issues.push(`${label}: zero bounding box (${fr.width}x${fr.height}, canvas ${cr.width}x${cr.height})`);
      }
      if (frame.scrollWidth > frame.clientWidth + 1) {
        issues.push(`${label}: frame overflow scrollWidth=${frame.scrollWidth} > clientWidth=${frame.clientWidth}`);
      }
      if (
        cr.left < fr.left - 1.5 ||
        cr.right > fr.right + 1.5 ||
        cr.top < fr.top - 1.5 ||
        cr.bottom > fr.bottom + 1.5
      ) {
        issues.push(`${label}: canvas clipped outside frame`);
      }
    }

    return issues;
  }, agentId);

  assert.deepEqual(report, [], `Portrait layout/clipping issues: ${report.join('; ')}`);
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

    // Register a healthy mock provider with controllable slow-stream support
    let holdStreamResolve: (() => void) | null = null;
    const armHoldStream = () =>
      new Promise<void>((resolve) => {
        holdStreamResolve = resolve;
      });
    let activeHoldPromise: Promise<void> | null = null;
    const releaseHoldStream = () => {
      if (holdStreamResolve) {
        holdStreamResolve();
        holdStreamResolve = null;
      }
      activeHoldPromise = null;
    };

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
      async *executeTurn(req: AgentTurnRequest): AsyncGenerator<TurnEvent> {
        const lastMsg = req.messages[req.messages.length - 1]?.content ?? '';
        if (lastMsg.includes('[hold-stream]')) {
          yield { type: 'text_delta', text: 'Compiling response telemetry... ' };
          const hold = activeHoldPromise ?? Promise.resolve();
          let settled = false;
          void hold.then(() => {
            settled = true;
          });
          const started = Date.now();
          while (!settled && !req.signal.aborted && Date.now() - started < 15_000) {
            await new Promise((r) => setTimeout(r, 220));
            if (!settled && !req.signal.aborted) {
              yield { type: 'text_delta', text: 'stream ' };
            }
          }
          yield { type: 'text_delta', text: 'done.' };
          yield { type: 'completed', finishReason: 'stop', model: 'mock-portrait-1' };
          return;
        }
        yield { type: 'text_delta', text: 'Ready.' };
        yield { type: 'completed', finishReason: 'stop', model: 'mock-portrait-1' };
      },
      async dispose() {},
    };
    routerAny.adapters.set(mockProv.id, mockAdapter);
    daemon.store.updateProviderHealth(mockProv.id, 'healthy', 1, 'ok');

    // Verify POST /api/agents & PATCH /api/agents/:id persistence for new Meta Muse models
    const museCreateRes = await fetch(`${base}/api/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Kestrel Recon',
        division: 'Telemetry',
        role: 'Recon & Telemetry Specialist',
        primaryProviderId: mockProv.id,
        environment: { mode: 'native' },
        portrait3d: buildMirroredPortrait3dPayload('kestrel-synth'),
      }),
    });
    assert.equal(museCreateRes.ok, true, 'POST /api/agents with kestrel-synth must succeed');
    const createdKestrel = ((await museCreateRes.json()) as { agent: AgentRecord }).agent;
    assert.equal(
      hydrateMirroredPortrait3d((createdKestrel.toolPolicy as Record<string, unknown>)?.portrait3d)?.modelId,
      'kestrel-synth',
      'POST /api/agents must persist kestrel-synth in toolPolicy.portrait3d',
    );

    const musePatchRes = await fetch(`${base}/api/agents/${createdKestrel.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toolPolicy: {
          ...createdKestrel.toolPolicy,
          portrait3d: buildMirroredPortrait3dPayload('solaris-muse'),
        },
      }),
    });
    assert.equal(musePatchRes.ok, true, 'PATCH /api/agents/:id updating portrait3d must succeed');
    const patchedSolaris = ((await musePatchRes.json()) as { agent: AgentRecord }).agent;
    assert.equal(
      hydrateMirroredPortrait3d((patchedSolaris.toolPolicy as Record<string, unknown>)?.portrait3d)?.modelId,
      'solaris-muse',
      'PATCH /api/agents/:id must persist solaris-muse in toolPolicy.portrait3d',
    );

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
        await card.scrollIntoViewIfNeeded();
        await card.waitFor({ state: 'visible', timeout: 10_000 });
      }
      await waitForPortraitsReady(page);

      // Verify Studio state animations + sequential frame diffs (idle -> working/typing -> waiting_approval -> settled idle)
      const studioPreviewCanvas = page
        .getByTestId('portrait-studio-preview')
        .locator('canvas[data-portrait-3d="true"]');

      // 1) IDLE baseline (5 frames x 250ms = 1000ms full-cycle span)
      await page.waitForFunction(
        () => {
          const c = document.querySelector(
            '[data-testid="portrait-studio-preview"] canvas[data-portrait-3d="true"]',
          );
          return (
            c?.getAttribute('data-portrait-state') === 'idle' &&
            c?.getAttribute('data-portrait-typing') === 'false'
          );
        },
      );
      await new Promise((r) => setTimeout(r, 300));
      const idleFrames = await captureSequentialFrames(studioPreviewCanvas, 5, 250);
      const idleStats = analyzeSequentialFrames(idleFrames);
      const idleNonEyeMean = idleStats.meanNonEyeDelta;
      assert.ok(
        idleStats.maxMeanDelta > 0,
        `Expected deterministic subtle idle breathing across sequential frames (maxDelta=${idleStats.maxMeanDelta.toFixed(4)})`,
      );
      await page.mouse.move(10, 10);
      await page.screenshot({ path: path.join(screenshotDir, 'studio-idle.png') });

      // 2) WORKING / TYPING (5 frames x 250ms = 1000ms full-cycle span)
      await page.getByTestId('portrait-state-btn-working').click();
      await page.waitForFunction(
        () => {
          const c = document.querySelector(
            '[data-testid="portrait-studio-preview"] canvas[data-portrait-3d="true"]',
          );
          return (
            c?.getAttribute('data-portrait-state') === 'working' &&
            c?.getAttribute('data-portrait-typing') === 'true'
          );
        },
      );
      await new Promise((r) => setTimeout(r, 450)); // allow crossfade + typing cadence
      const workingFrames = await captureSequentialFrames(studioPreviewCanvas, 5, 250);
      const workStats = analyzeSequentialFrames(workingFrames);
      const studioTypingNonEyeMean = workStats.meanNonEyeDelta;
      assert.ok(
        workStats.allChanged,
        `Expected active typing animation across all 4 sequential intervals (changed=${workStats.diffs.map((d) => d.changedPixels).join('/')})`,
      );
      assert.ok(
        studioTypingNonEyeMean > idleNonEyeMean * 2,
        `Expected working/typing non-eye motion (${studioTypingNonEyeMean.toFixed(3)}) > 2x idle (${idleNonEyeMean.toFixed(3)})`,
      );
      const idleVsWorking = diffPngBuffers(idleFrames[2], workingFrames[2]);
      assert.ok(
        idleVsWorking.changedPixels > 50,
        `Expected working state to differ visually from idle (changedPixels=${idleVsWorking.changedPixels})`,
      );
      await page.mouse.move(10, 10);
      await page.screenshot({ path: path.join(screenshotDir, 'studio-working.png') });

      // 3) WAITING APPROVAL
      await page.getByTestId('portrait-state-btn-waiting_approval').click();
      await page.waitForFunction(
        () => {
          const c = document.querySelector(
            '[data-testid="portrait-studio-preview"] canvas[data-portrait-3d="true"]',
          );
          return (
            c?.getAttribute('data-portrait-state') === 'waiting_approval' &&
            c?.getAttribute('data-portrait-typing') === 'false'
          );
        },
      );
      await new Promise((r) => setTimeout(r, 420));
      const waitingFrames = await captureSequentialFrames(studioPreviewCanvas, 3, 280);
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

      // Select new Meta Muse model (muse-oracle), verify stop-on-idle settle (5 frames x 250ms), save & verify persistence across reload
      const altModelId: Portrait3dModelId = 'muse-oracle';
      await page.getByTestId('portrait-state-btn-idle').click();
      await page.waitForFunction(
        () => {
          const c = document.querySelector(
            '[data-testid="portrait-studio-preview"] canvas[data-portrait-3d="true"]',
          );
          return (
            c?.getAttribute('data-portrait-state') === 'idle' &&
            c?.getAttribute('data-portrait-typing') === 'false'
          );
        },
      );
      await waitForAnimationSettle(page, 600, 12);
      const studioSettledFrames = await captureSequentialFrames(studioPreviewCanvas, 5, 250);
      const studioSettledStats = analyzeSequentialFrames(studioSettledFrames);
      const studioSettledNonEye = { meanChannelDelta: studioSettledStats.meanNonEyeDelta };
      assert.ok(
        studioSettledNonEye.meanChannelDelta < studioTypingNonEyeMean * 0.45 &&
          studioSettledNonEye.meanChannelDelta <= Math.max(idleNonEyeMean * 1.6, 0.5),
        `Expected Studio settled idle non-eye delta (${studioSettledNonEye.meanChannelDelta.toFixed(3)}) to return to idle baseline (${idleNonEyeMean.toFixed(3)}) and < 45% of typing (${studioTypingNonEyeMean.toFixed(3)})`,
      );

      await page.getByTestId(`portrait-model-card-${altModelId}`).scrollIntoViewIfNeeded();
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
      await assertNoPortraitClippingOrOverlap(page, qaAgent.id);

      const persistedAgent = daemon.store.getAgent(qaAgent.id)!;
      const mirrored = hydrateMirroredPortrait3d(
        (persistedAgent.toolPolicy as Record<string, unknown>)?.portrait3d,
      );
      assert.equal(mirrored?.modelId, altModelId, 'Daemon toolPolicy.portrait3d must persist selected model');

      // Live workspace agent status transitions (idle -> executing -> approvalGate waiting_approval -> settled idle -> live streaming)
      const headerCanvas = page
        .locator('main button[title="Customize agent portrait"] canvas[data-portrait-3d="true"]')
        .first();
      const heroCanvas = page
        .locator('main button[title="Customize agent portrait"] canvas[data-portrait-3d="true"]')
        .last();
      const rosterCanvas = page
        .getByTestId(`roster-agent-${qaAgent.id}`)
        .locator('canvas[data-portrait-3d="true"]');

      await heroCanvas.waitFor({ state: 'visible', timeout: 5_000 });
      assert.equal(await heroCanvas.getAttribute('data-portrait-model'), altModelId);
      assert.equal(await heroCanvas.getAttribute('data-portrait-state'), 'idle');
      assert.equal(await heroCanvas.getAttribute('data-portrait-typing'), 'false');
      assert.equal(await headerCanvas.getAttribute('data-portrait-typing'), 'false');
      assert.equal(await rosterCanvas.getAttribute('data-portrait-typing'), 'false');

      const liveIdleFrames = await captureSequentialFrames(heroCanvas, 5, 250);
      const liveIdleStats = analyzeSequentialFrames(liveIdleFrames);
      const liveIdleNonEye = { meanChannelDelta: liveIdleStats.meanNonEyeDelta };
      const liveIdleFrame = liveIdleFrames[2];

      // Transition agent to executing -> typing on header (32px), hero (104px), and roster (30px)
      const patchExecRes = await fetch(`${base}/api/agents/${qaAgent.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'executing' }),
      });
      assert.equal(patchExecRes.ok, true);
      await page.waitForFunction(
        (targetAgentId) => {
          const nodes = Array.from(
            document.querySelectorAll('main button[title="Customize agent portrait"] canvas[data-portrait-3d="true"]'),
          );
          const header = nodes[0];
          const hero = nodes[nodes.length - 1];
          const roster = document.querySelector(
            `[data-testid="roster-agent-${targetAgentId}"] canvas[data-portrait-3d="true"]`,
          );
          return (
            header?.getAttribute('data-portrait-typing') === 'true' &&
            hero?.getAttribute('data-portrait-typing') === 'true' &&
            roster?.getAttribute('data-portrait-typing') === 'true' &&
            hero?.getAttribute('data-portrait-state') === 'working'
          );
        },
        qaAgent.id,
        { timeout: 8_000 },
      );
      await new Promise((r) => setTimeout(r, 450));
      await assertNoPortraitClippingOrOverlap(page, qaAgent.id);

      const liveWorkingFrames = await captureSequentialFrames(heroCanvas, 5, 250);
      const liveWorkStats = analyzeSequentialFrames(liveWorkingFrames);
      const liveTypingNonEyeMean = liveWorkStats.meanNonEyeDelta;
      assert.ok(
        liveWorkStats.allChanged,
        `Live workspace working portrait must animate continuously (changed=${liveWorkStats.diffs.map((d) => d.changedPixels).join('/')})`,
      );
      assert.ok(
        liveTypingNonEyeMean > liveIdleNonEye.meanChannelDelta * 2,
        `Expected live typing non-eye delta (${liveTypingNonEyeMean.toFixed(3)}) > 2x idle (${liveIdleNonEye.meanChannelDelta.toFixed(3)})`,
      );
      assert.ok(
        diffPngBuffers(liveIdleFrame, liveWorkingFrames[2]).changedPixels > 25,
        'Live workspace working state must differ visually from idle',
      );

      // Trigger real pending approval while status === 'executing' -> waiting_approval precedence suppresses typing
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
        (targetAgentId) => {
          const nodes = Array.from(
            document.querySelectorAll('main button[title="Customize agent portrait"] canvas[data-portrait-3d="true"]'),
          );
          const header = nodes[0];
          const hero = nodes[nodes.length - 1];
          const roster = document.querySelector(
            `[data-testid="roster-agent-${targetAgentId}"] canvas[data-portrait-3d="true"]`,
          );
          return (
            header?.getAttribute('data-portrait-state') === 'waiting_approval' &&
            hero?.getAttribute('data-portrait-state') === 'waiting_approval' &&
            roster?.getAttribute('data-portrait-state') === 'waiting_approval' &&
            header?.getAttribute('data-portrait-typing') === 'false' &&
            hero?.getAttribute('data-portrait-typing') === 'false' &&
            roster?.getAttribute('data-portrait-typing') === 'false'
          );
        },
        qaAgent.id,
        { timeout: 8_000 },
      );
      await new Promise((r) => setTimeout(r, 420));
      const liveWaitFrames = await captureSequentialFrames(heroCanvas, 2, 280);
      const liveWaitDiff = diffPngBuffers(liveWaitFrames[0], liveWaitFrames[1]);
      assert.ok(liveWaitDiff.changedPixels > 0, 'Live workspace waiting_approval portrait must animate');
      assert.ok(
        diffPngBuffers(liveWorkingFrames[1], liveWaitFrames[1]).changedPixels > 25,
        'Live workspace waiting_approval state must differ visually from working',
      );

      // Cleanly resolve pending approval & restore idle state, then verify blink-independent stop-on-idle settle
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
      await page.waitForFunction(
        (targetAgentId) => {
          const nodes = Array.from(
            document.querySelectorAll('main button[title="Customize agent portrait"] canvas[data-portrait-3d="true"]'),
          );
          const header = nodes[0];
          const hero = nodes[nodes.length - 1];
          const roster = document.querySelector(
            `[data-testid="roster-agent-${targetAgentId}"] canvas[data-portrait-3d="true"]`,
          );
          return (
            header?.getAttribute('data-portrait-state') === 'idle' &&
            hero?.getAttribute('data-portrait-state') === 'idle' &&
            roster?.getAttribute('data-portrait-state') === 'idle' &&
            header?.getAttribute('data-portrait-typing') === 'false' &&
            hero?.getAttribute('data-portrait-typing') === 'false' &&
            roster?.getAttribute('data-portrait-typing') === 'false'
          );
        },
        qaAgent.id,
        { timeout: 8_000 },
      );
      await waitForAnimationSettle(page, 600, 12);
      const liveSettledFrames = await captureSequentialFrames(heroCanvas, 5, 250);
      const liveSettledStats = analyzeSequentialFrames(liveSettledFrames);
      const liveSettledNonEye = { meanChannelDelta: liveSettledStats.meanNonEyeDelta };
      assert.ok(
        liveSettledNonEye.meanChannelDelta < liveTypingNonEyeMean * 0.25,
        `Expected settled idle non-eye delta (${liveSettledNonEye.meanChannelDelta.toFixed(3)}) < 25% of typing (${liveTypingNonEyeMean.toFixed(3)})`,
      );

      // Live mock LLM streaming turn lifecycle (send message -> live streaming typing -> complete -> settled idle)
      activeHoldPromise = armHoldStream();
      const composerBox = page.locator('main textarea').first();
      await composerBox.fill('[hold-stream] Verify live streaming portrait typing');
      await composerBox.press('Enter');

      await page.waitForFunction(
        (targetAgentId) => {
          const header = document.querySelector(
            'main button[title="Customize agent portrait"] canvas[data-portrait-3d="true"]',
          );
          const roster = document.querySelector(
            `[data-testid="roster-agent-${targetAgentId}"] canvas[data-portrait-3d="true"]`,
          );
          const allCanvases = Array.from(document.querySelectorAll('main canvas[data-portrait-3d="true"]'));
          const bubble = allCanvases[allCanvases.length - 1];
          return (
            header?.getAttribute('data-portrait-typing') === 'true' &&
            roster?.getAttribute('data-portrait-typing') === 'true' &&
            bubble?.getAttribute('data-portrait-typing') === 'true' &&
            header?.getAttribute('data-portrait-state') === 'working'
          );
        },
        qaAgent.id,
        { timeout: 10_000 },
      );
      await new Promise((r) => setTimeout(r, 450));
      await assertNoPortraitClippingOrOverlap(page, qaAgent.id);

      const streamHeaderFrames = await captureSequentialFrames(headerCanvas, 5, 250);
      const streamHeaderStats = analyzeSequentialFrames(streamHeaderFrames);
      const streamHeaderNonEye = { meanChannelDelta: streamHeaderStats.meanNonEyeDelta };
      assert.ok(
        streamHeaderStats.allChanged,
        `Expected live streaming header portrait to animate across all intervals (changed=${streamHeaderStats.diffs.map((d) => d.changedPixels).join('/')})`,
      );

      releaseHoldStream();
      await page.waitForFunction(
        (targetAgentId) => {
          const header = document.querySelector(
            'main button[title="Customize agent portrait"] canvas[data-portrait-3d="true"]',
          );
          const roster = document.querySelector(
            `[data-testid="roster-agent-${targetAgentId}"] canvas[data-portrait-3d="true"]`,
          );
          return (
            header?.getAttribute('data-portrait-state') === 'idle' &&
            roster?.getAttribute('data-portrait-state') === 'idle' &&
            header?.getAttribute('data-portrait-typing') === 'false' &&
            roster?.getAttribute('data-portrait-typing') === 'false'
          );
        },
        qaAgent.id,
        { timeout: 10_000 },
      );
      await waitForAnimationSettle(page, 600, 12);
      const streamSettledFrames = await captureSequentialFrames(headerCanvas, 5, 250);
      const streamSettledStats = analyzeSequentialFrames(streamSettledFrames);
      const streamSettledNonEye = { meanChannelDelta: streamSettledStats.meanNonEyeDelta };
      assert.ok(
        streamSettledNonEye.meanChannelDelta < streamHeaderNonEye.meanChannelDelta * 0.25,
        `Expected post-stream settled header non-eye delta (${streamSettledNonEye.meanChannelDelta.toFixed(3)}) < 25% of streaming (${streamHeaderNonEye.meanChannelDelta.toFixed(3)})`,
      );

      pass(
        '3. Desktop 3D render, typing lifecycle, persistence & sequential frame-diffs',
        `studio(idle=${idleNonEyeMean.toFixed(3)}, typing=${studioTypingNonEyeMean.toFixed(3)}, settled=${studioSettledNonEye.meanChannelDelta.toFixed(3)}), live(idle=${liveIdleNonEye.meanChannelDelta.toFixed(3)}, typing=${liveTypingNonEyeMean.toFixed(3)}, settled=${liveSettledNonEye.meanChannelDelta.toFixed(3)}), stream(typing=${streamHeaderNonEye.meanChannelDelta.toFixed(3)}, settled=${streamSettledNonEye.meanChannelDelta.toFixed(3)}), persisted=${altModelId}`,
      );
    } finally {
      await desktopCtx.close();
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // PART A2: Regression Check — Empty DM (<button>) <-> Empty Room (<span>) Hero Registration & Room Attribution
    // ═══════════════════════════════════════════════════════════════════════════
    {
      const dmRoomAgentRes = await fetch(`${base}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Room Hero Coord',
          division: 'Coordination',
          role: 'Room Coordinator',
          primaryProviderId: mockProv.id,
          environment: { mode: 'native' },
          portrait3d: buildMirroredPortrait3dPayload('atelier-strategist'),
        }),
      });
      assert.equal(dmRoomAgentRes.ok, true);
      const roomCoord = ((await dmRoomAgentRes.json()) as { agent: AgentRecord }).agent;

      const roomRes = await fetch(`${base}/api/channels`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'portrait-reg-room',
          coordinatorAgentId: roomCoord.id,
          memberAgentIds: [roomCoord.id, createdKestrel.id],
          maxHandoffHops: 4,
        }),
      });
      assert.equal(roomRes.ok, true);
      const regRoom = ((await roomRes.json()) as { channel: { id: string } }).channel;

      const regCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
      });
      const regPage = await regCtx.newPage();
      attachNetworkAndErrorGuards(regPage, localOrigin, consoleErrors, pageErrors, externalAssetRequests);
      try {
        await regPage.goto(base, { waitUntil: 'domcontentloaded' });
        await regPage.getByTestId(`roster-agent-${roomCoord.id}`).click();
        await waitForPortraitsReady(regPage);

        // Switch from empty DM (<button> hero) -> empty Room (<span> hero)
        await regPage.getByTestId(`roster-room-${regRoom.id}`).click();
        await regPage.waitForSelector('main canvas[data-portrait-3d="true"][data-portrait-ready="true"]', {
          timeout: 5_000,
        });
        const roomHeroCheck = await regPage.evaluate(() => {
          const hero = document.querySelector('main canvas');
          return {
            has3d: hero?.getAttribute('data-portrait-3d'),
            ready: hero?.getAttribute('data-portrait-ready'),
            model: hero?.getAttribute('data-portrait-model'),
            fallback: hero?.getAttribute('data-portrait-fallback'),
          };
        });
        assert.equal(roomHeroCheck.has3d, 'true', 'Room hero canvas must register data-portrait-3d="true" after DM->Room switch');
        assert.equal(roomHeroCheck.ready, 'true', 'Room hero canvas must become ready after DM->Room switch');
        assert.equal(roomHeroCheck.model, 'atelier-strategist');
        assert.notEqual(roomHeroCheck.fallback, '2d');

        // Switch back from empty Room (<span> hero) -> empty DM (<button> hero)
        await regPage.getByTestId(`roster-agent-${roomCoord.id}`).click();
        await regPage.waitForSelector(
          'main button[title="Customize agent portrait"] canvas[data-portrait-3d="true"][data-portrait-ready="true"]',
          { timeout: 5_000 },
        );
        pass('3b. Regression: DM (<button>) <-> Room (<span>) hero portrait re-registration', `${roomHeroCheck.model} registered cleanly in both directions`);
      } finally {
        await regCtx.close();
      }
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

        // Verify 2D fallback animates on new Meta Muse model during working/typing and stops cleanly on idle
        const noGlHeaderCanvas = noGlPage
          .locator('main button[title="Customize agent portrait"] canvas[data-portrait-3d="true"]')
          .first();
        assert.equal(await noGlHeaderCanvas.getAttribute('data-portrait-model'), 'muse-oracle');

        await fetch(`${base}/api/agents/${qaAgent.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'executing' }),
        });
        await noGlPage.waitForFunction(
          () => {
            const c = document.querySelector(
              'main button[title="Customize agent portrait"] canvas[data-portrait-3d="true"]',
            );
            return (
              c?.getAttribute('data-portrait-state') === 'working' &&
              c?.getAttribute('data-portrait-typing') === 'true' &&
              c?.getAttribute('data-portrait-fallback') === '2d'
            );
          },
          undefined,
          { timeout: 8_000 },
        );
        await new Promise((r) => setTimeout(r, 200));
        const noGlWorkFrames = await captureSequentialFrames(noGlHeaderCanvas, 2, 260);
        const noGlWorkDiff = diffPngBuffers(noGlWorkFrames[0], noGlWorkFrames[1]);
        assert.ok(
          noGlWorkDiff.changedPixels > 0,
          `Expected 2D fallback portrait to animate during typing (changedPixels=${noGlWorkDiff.changedPixels})`,
        );

        await fetch(`${base}/api/agents/${qaAgent.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'idle' }),
        });
        await noGlPage.waitForFunction(
          () => {
            const c = document.querySelector(
              'main button[title="Customize agent portrait"] canvas[data-portrait-3d="true"]',
            );
            return (
              c?.getAttribute('data-portrait-state') === 'idle' &&
              c?.getAttribute('data-portrait-typing') === 'false'
            );
          },
          undefined,
          { timeout: 8_000 },
        );
        await new Promise((r) => setTimeout(r, 200));
        const noGlIdleFrames = await captureSequentialFrames(noGlHeaderCanvas, 2, 260);
        const noGlIdleDiff = diffPngBuffers(noGlIdleFrames[0], noGlIdleFrames[1]);
        assert.equal(
          noGlIdleDiff.changedPixels,
          0,
          `Expected 2D fallback portrait to stop animating when idle (changedPixels=${noGlIdleDiff.changedPixels})`,
        );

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
          '7. Disabled-WebGL 2D fallback & typing animation check',
          `${fallbackInfo.fallbackCount}/${fallbackInfo.total} portraits rendered 2D fallback (workΔ=${noGlWorkDiff.changedPixels}px -> idleΔ=${noGlIdleDiff.changedPixels}px) with 0 console/page errors`,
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
