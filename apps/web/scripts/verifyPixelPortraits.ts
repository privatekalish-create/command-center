import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  assertValidPalette,
  buildMirroredPortraitPayload,
  composePortraitFrame,
  composePortraitFrames,
  COORDINATOR_COMMANDER_PRESET,
  createSeededPortraitForAgent,
  CURATED_PALETTES,
  downscaleRgbaNearestOrBox,
  encodeIndexedPngBytes,
  encodeIndexedPngDataUrl,
  ENGINEER_GOGGLED_MECHANIC_PRESET,
  generateLocalEndpointImage,
  generatePortraitFromPrompt,
  getPaletteById,
  getPortraitTickIntervalMs,
  getSignaturePresetForAgent,
  hydrateMirroredPortrait,
  MAX_MIRRORED_PNG_BYTES,
  normalizeSeed,
  PORTRAIT_FRAMES_PER_STATE,
  PORTRAIT_MAX_COLORS,
  PORTRAIT_MIN_COLORS,
  PORTRAIT_NATIVE_SIZE,
  PORTRAIT_STATES,
  quantizeAndEncodeRgbaToDataUrl,
  quantizeRgbaToPalette,
  RESEARCHER_ARCHIVIST_PRESET,
  resolveAgentPortrait,
  resolveEffectivePalette,
  utf8ByteLength,
  validateLocalEndpointUrl,
  validatePalette,
  type PixelPalette,
} from '../src/lib/pixelPortraits/index.js';

const HEX_RE = /^#[0-9a-f]{6}$/i;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function pass(step: string, detail?: string): void {
  console.log(`PASS  ${step}${detail ? ` — ${detail}` : ''}`);
}

function bytesEqual(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function parsePngChunks(bytes: Uint8Array): Array<{ type: string; data: Uint8Array }> {
  assert.ok(bytes.length >= 8, 'PNG buffer too short for signature');
  for (let i = 0; i < 8; i++) {
    assert.equal(bytes[i], PNG_SIGNATURE[i], `PNG signature byte ${i} mismatch`);
  }

  const chunks: Array<{ type: string; data: Uint8Array }> = [];
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length =
      ((bytes[offset] << 24) |
        (bytes[offset + 1] << 16) |
        (bytes[offset + 2] << 8) |
        bytes[offset + 3]) >>>
      0;
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7],
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    assert.ok(dataEnd + 4 <= bytes.length, `PNG chunk ${type} exceeds buffer`);
    chunks.push({ type, data: bytes.subarray(dataStart, dataEnd) });
    offset = dataEnd + 4;
    if (type === 'IEND') break;
  }
  assert.equal(offset, bytes.length, 'PNG trailing bytes after IEND');
  return chunks;
}

function verifyPalettes(): void {
  assert.ok(CURATED_PALETTES.length >= 4, 'Expected curated palettes');
  const seenIds = new Set<string>();

  for (const palette of CURATED_PALETTES) {
    assert.ok(!seenIds.has(palette.id), `Duplicate palette id: ${palette.id}`);
    seenIds.add(palette.id);

    assert.ok(
      palette.colors.length >= PORTRAIT_MIN_COLORS && palette.colors.length <= PORTRAIT_MAX_COLORS,
      `Palette ${palette.id} color count ${palette.colors.length} outside 16..32`,
    );
    for (const color of palette.colors) {
      assert.match(color, HEX_RE, `Invalid hex color ${color} in ${palette.id}`);
    }

    const res = validatePalette(palette);
    assert.equal(res.ok, true, `validatePalette(${palette.id}) failed: ${res.errors.join('; ')}`);
    assertValidPalette(palette);
  }

  // Negative palette validation checks
  const tooFew: PixelPalette = {
    ...CURATED_PALETTES[0],
    id: 'too-few',
    colors: CURATED_PALETTES[0].colors.slice(0, 15),
  };
  assert.equal(validatePalette(tooFew).ok, false, 'Palette with <16 colors must fail validation');

  const tooMany: PixelPalette = {
    ...CURATED_PALETTES[0],
    id: 'too-many',
    colors: [...CURATED_PALETTES[0].colors, ...CURATED_PALETTES[1].colors.slice(0, 9)],
  };
  assert.equal(validatePalette(tooMany).ok, false, 'Palette with >32 colors must fail validation');

  const badHex: PixelPalette = {
    ...CURATED_PALETTES[0],
    id: 'bad-hex',
    colors: ['not-a-hex', ...CURATED_PALETTES[0].colors.slice(1)],
  };
  assert.equal(validatePalette(badHex).ok, false, 'Palette with invalid hex must fail validation');

  // Slot completeness validation checks
  const emptySlots = {
    ...CURATED_PALETTES[0],
    id: 'empty-slots',
    slots: {} as PixelPalette['slots'],
  };
  assert.equal(validatePalette(emptySlots).ok, false, 'Palette with empty slots object must fail validation');

  const { outline: _omitOutline, skinMid: _omitSkinMid, ...partialSlotFields } = CURATED_PALETTES[0].slots;
  const partialSlots = {
    ...CURATED_PALETTES[0],
    id: 'partial-slots',
    slots: partialSlotFields as unknown as PixelPalette['slots'],
  };
  const partialRes = validatePalette(partialSlots);
  assert.equal(partialRes.ok, false, 'Palette missing outline/skinMid slots must fail validation');
  assert.ok(
    partialRes.errors.some((e) => e.includes('outline')) &&
      partialRes.errors.some((e) => e.includes('skinMid')),
    'Validation errors should identify missing required slots',
  );

  // Effective palette resolution preserves 16..32 invariant
  const effective = resolveEffectivePalette(CURATED_PALETTES[0], {
    bodyTone: 'synth-steel',
    hairColor: '#33aaff',
    outfitColor: '#992244',
  });
  assert.equal(validatePalette(effective).ok, true);

  pass('1. Curated palettes', `${CURATED_PALETTES.length} palettes validated (16..32 colors each)`);
}

function verifyPromptGenerator(): void {
  // Repeatability with explicit seed & paletteId
  const a1 = generatePortraitFromPrompt({
    prompt: 'tactical commander in indigo coat with comms headset',
    seed: 4242,
    paletteId: 'tactical-indigo',
  });
  const a2 = generatePortraitFromPrompt({
    prompt: 'tactical commander in indigo coat with comms headset',
    seed: 4242,
    paletteId: 'tactical-indigo',
  });
  assert.deepEqual(a1, a2, 'Identical (prompt, seed, paletteId) must produce deeply equal output');

  // Repeatability with omitted seed (derived from prompt)
  const b1 = generatePortraitFromPrompt({ prompt: 'goggled mechanic' });
  const b2 = generatePortraitFromPrompt({ prompt: 'goggled mechanic' });
  assert.deepEqual(b1, b2, 'Identical prompt without explicit seed must be deterministic');
  assert.equal(normalizeSeed(undefined, 'goggled mechanic'), b1.seed);

  // Different seeds produce distinct configs on neutral prompts
  const s1 = generatePortraitFromPrompt({ prompt: 'wanderer', seed: 101 });
  const s2 = generatePortraitFromPrompt({ prompt: 'wanderer', seed: 202 });
  assert.notEqual(s1.seed, s2.seed);
  assert.notDeepEqual(
    { paletteId: s1.config.paletteId, layers: s1.config.layers },
    { paletteId: s2.config.paletteId, layers: s2.config.layers },
    'Different seeds should yield distinct character traits',
  );

  // Required keyword mappings
  const goggledMechanic = generatePortraitFromPrompt({ prompt: 'goggled mechanic', seed: 7 });
  assert.equal(goggledMechanic.config.layers.accessory, 'brass-goggles');
  assert.equal(goggledMechanic.config.layers.outfit, 'mechanic-coveralls');

  const emeraldResearcher = generatePortraitFromPrompt({ prompt: 'emerald researcher', seed: 7 });
  assert.equal(emeraldResearcher.config.paletteId, 'scholar-emerald');
  assert.equal(emeraldResearcher.config.layers.outfit, 'lab-coat');
  assert.equal(emeraldResearcher.config.layers.outfitColor, '#2c705a');

  const tacticalCommander = generatePortraitFromPrompt({ prompt: 'tactical commander', seed: 7 });
  assert.equal(tacticalCommander.config.paletteId, 'tactical-indigo');
  assert.equal(tacticalCommander.config.layers.outfit, 'tactical-coat');
  assert.equal(tacticalCommander.config.layers.outfitColor, '#394c6e');

  const cyberVisorNeon = generatePortraitFromPrompt({ prompt: 'cyber visor neon', seed: 7 });
  assert.equal(cyberVisorNeon.config.paletteId, 'cyber-cyan');
  assert.equal(cyberVisorNeon.config.layers.outfit, 'cyber-armor');
  assert.equal(cyberVisorNeon.config.layers.accessory, 'tactical-visor');
  assert.equal(cyberVisorNeon.config.layers.eyes, 'cyber-mono');

  pass('2. Deterministic prompt + seed generator', 'repeatability, distinct seeds, and keyword mappings verified');
}

function verifyDefaultRolloutAndPresets(): void {
  const engineer = resolveAgentPortrait({
    id: 'agent-eng',
    slug: 'engineer',
    name: 'Engineer',
    role: 'Builder',
    icon: 'gear-engine',
    toolPolicy: {},
  });
  const coordinator = resolveAgentPortrait({
    id: 'agent-coord',
    slug: 'coordinator',
    name: 'Coordinator',
    role: 'Orchestrator',
    icon: 'strategy-map',
    toolPolicy: {},
  });
  const researcher = resolveAgentPortrait({
    id: 'agent-res',
    slug: 'researcher',
    name: 'Researcher',
    role: 'Analyst',
    icon: 'doc-writer',
    toolPolicy: {},
  });

  assert.deepEqual(engineer, ENGINEER_GOGGLED_MECHANIC_PRESET);
  assert.equal(engineer.layers.accessory, 'brass-goggles');
  assert.equal(engineer.layers.outfit, 'mechanic-coveralls');

  assert.deepEqual(coordinator, COORDINATOR_COMMANDER_PRESET);
  assert.deepEqual(researcher, RESEARCHER_ARCHIVIST_PRESET);

  // Distinct signature presets
  assert.notEqual(engineer.paletteId, coordinator.paletteId);
  assert.notEqual(coordinator.paletteId, researcher.paletteId);
  assert.notEqual(engineer.layers.outfit, coordinator.layers.outfit);
  assert.notEqual(coordinator.layers.outfit, researcher.layers.outfit);
  assert.notEqual(engineer.layers.accessory, researcher.layers.accessory);

  // Name-only preset matching works case-insensitively
  assert.deepEqual(
    getSignaturePresetForAgent({ slug: '', name: '  ENGINEER ' }),
    ENGINEER_GOGGLED_MECHANIC_PRESET,
  );
  assert.equal(getSignaturePresetForAgent({ slug: 'custom-bot', name: 'Nova' }), null);

  // Non-preset agents resolve to deterministic seeded characters
  const customInput = {
    id: 'agent-nova-1',
    slug: 'nova',
    name: 'Nova',
    role: 'Security Reviewer',
    icon: 'security-shield',
    toolPolicy: {},
  } as const;
  const custom1 = resolveAgentPortrait(customInput);
  const custom2 = resolveAgentPortrait(customInput);
  const customDirect = createSeededPortraitForAgent(customInput);
  assert.equal(custom1.meta.source, 'seeded');
  assert.deepEqual(custom1, custom2);
  assert.deepEqual(custom1, customDirect);
  assert.equal(validatePalette(custom1.palette).ok, true);

  const otherCustom = resolveAgentPortrait({
    id: 'agent-vega-2',
    slug: 'vega',
    name: 'Vega',
    role: 'QA Runner',
    icon: 'terminal-dev',
    toolPolicy: {},
  });
  assert.notDeepEqual(custom1.layers, otherCustom.layers);

  pass('3. Default rollout presets & seeded fallback', 'Engineer, Coordinator, Researcher + seeded agents verified');
}

function verifyLayerComposition(): void {
  const configs = [
    ENGINEER_GOGGLED_MECHANIC_PRESET,
    COORDINATOR_COMMANDER_PRESET,
    RESEARCHER_ARCHIVIST_PRESET,
  ];

  for (const config of configs) {
    const sheet = composePortraitFrames(config);

    for (const state of PORTRAIT_STATES) {
      const frames = sheet[state];
      assert.equal(
        frames.length,
        PORTRAIT_FRAMES_PER_STATE,
        `${config.meta.presetId} state ${state} should have ${PORTRAIT_FRAMES_PER_STATE} frames`,
      );

      for (let f = 0; f < frames.length; f++) {
        const frame = frames[f];
        assert.equal(frame.width, PORTRAIT_NATIVE_SIZE);
        assert.equal(frame.height, PORTRAIT_NATIVE_SIZE);
        assert.ok(frame.rgba instanceof Uint8ClampedArray);
        assert.equal(frame.rgba.length, 48 * 48 * 4);

        // Matches direct single-frame composer
        const direct = composePortraitFrame(config, state, f);
        assert.ok(bytesEqual(frame.rgba, direct.rgba), `Single frame mismatch for ${state}[${f}]`);

        // Verify valid alpha values (0 or 255) and non-empty silhouette pixels
        let opaqueCount = 0;
        const distinctColors = new Set<string>();
        for (let i = 0; i < frame.rgba.length; i += 4) {
          const a = frame.rgba[i + 3];
          assert.ok(a === 0 || a === 255, `Unexpected alpha ${a} in composed frame`);
          if (a === 255) {
            opaqueCount++;
            distinctColors.add(`${frame.rgba[i]},${frame.rgba[i + 1]},${frame.rgba[i + 2]}`);
          }
        }
        assert.ok(opaqueCount >= 400, `Expected non-empty bust silhouette (got ${opaqueCount} opaque px)`);
        assert.ok(distinctColors.size >= 6, `Expected multi-tone shaded pixels (got ${distinctColors.size})`);
      }

      // Animation motion within each state: at least 2 distinct frames across 0..3
      const uniqueFramesInState = new Set<string>();
      for (const frame of frames) {
        uniqueFramesInState.add(Buffer.from(frame.rgba).toString('base64'));
      }
      assert.ok(
        uniqueFramesInState.size >= 2,
        `State "${state}" for ${config.meta.presetId} must animate across frames (unique=${uniqueFramesInState.size})`,
      );
    }

    // Idle calm invariants (#98):
    // - frames 0, 1, 3 are identical (zero head/crown/torso bob or horizontal sway)
    // - frame 2 differs ONLY inside the eye-blink band (y = 17..20)
    const idleFrames = sheet.idle;
    assert.ok(
      bytesEqual(idleFrames[0].rgba, idleFrames[1].rgba),
      `${config.meta.presetId} idle[0] and idle[1] must be stationary/identical`,
    );
    assert.ok(
      bytesEqual(idleFrames[0].rgba, idleFrames[3].rgba),
      `${config.meta.presetId} idle[0] and idle[3] must be stationary/identical`,
    );
    let blinkEyeBandDiffs = 0;
    for (let y = 0; y < PORTRAIT_NATIVE_SIZE; y++) {
      for (let x = 0; x < PORTRAIT_NATIVE_SIZE; x++) {
        const off = (y * PORTRAIT_NATIVE_SIZE + x) * 4;
        const same =
          idleFrames[0].rgba[off] === idleFrames[2].rgba[off] &&
          idleFrames[0].rgba[off + 1] === idleFrames[2].rgba[off + 1] &&
          idleFrames[0].rgba[off + 2] === idleFrames[2].rgba[off + 2] &&
          idleFrames[0].rgba[off + 3] === idleFrames[2].rgba[off + 3];
        if (!same) {
          assert.ok(
            y >= 17 && y <= 20,
            `${config.meta.presetId} idle[2] changed outside eye-blink band at (${x},${y})`,
          );
          blinkEyeBandDiffs++;
        }
      }
    }
    assert.ok(
      blinkEyeBandDiffs > 0,
      `${config.meta.presetId} idle[2] must render eye blink inside y=17..20`,
    );

    // Working typing invariants (#98):
    // - lower foreground typing region (y >= 38) animates across frames 0..3
    // - differs from idle[0] in y >= 38 (keyboard/hands rendered)
    const typingSignatures = new Set<string>();
    const lowerStartOffset = 38 * PORTRAIT_NATIVE_SIZE * 4;
    const idleLowerSig = Buffer.from(idleFrames[0].rgba.subarray(lowerStartOffset)).toString('base64');
    for (let f = 0; f < PORTRAIT_FRAMES_PER_STATE; f++) {
      const lowerSig = Buffer.from(
        sheet.working[f].rgba.subarray(lowerStartOffset),
      ).toString('base64');
      typingSignatures.add(lowerSig);
      assert.notEqual(
        lowerSig,
        idleLowerSig,
        `${config.meta.presetId} working[${f}] lower region (y>=38) must show typing keyboard/hands vs idle`,
      );
    }
    assert.equal(
      typingSignatures.size,
      PORTRAIT_FRAMES_PER_STATE,
      `${config.meta.presetId} working frames 0..3 must animate distinct typing hand positions across y>=38`,
    );

    // Distinct appearance across states (compare frame 1 across all 4 states)
    const stateSignatures = new Map<string, string>();
    for (const state of PORTRAIT_STATES) {
      const sig = Buffer.from(sheet[state][1].rgba).toString('base64');
      for (const [prevState, prevSig] of stateSignatures.entries()) {
        assert.notEqual(
          sig,
          prevSig,
          `${config.meta.presetId} frame[1] for "${state}" must differ from "${prevState}"`,
        );
      }
      stateSignatures.set(state, sig);
    }
  }

  // Per-state tick cadence invariants (#98)
  const idleFullMs = getPortraitTickIntervalMs('idle', 'full');
  const workingFullMs = getPortraitTickIntervalMs('working', 'full');
  assert.ok(
    idleFullMs !== null && idleFullMs >= 1400 && idleFullMs <= 1600,
    `Expected calm idle tick interval in 1400..1600ms, got ${idleFullMs}`,
  );
  assert.ok(
    workingFullMs !== null && workingFullMs >= 180 && workingFullMs <= 220,
    `Expected crisp working tick interval in 180..220ms, got ${workingFullMs}`,
  );
  assert.equal(getPortraitTickIntervalMs('idle', 'static'), null);
  assert.equal(getPortraitTickIntervalMs('working', 'static'), null);

  pass('4. 48x48 layer composition', 'all 4 states x 4 frames validated for calm idle, working typing animation, cadence, and silhouette');
}

function verifyQuantizationAndPngEncoding(): void {
  const palette = getPaletteById('cyber-cyan');
  const allowedRgbSet = new Set(
    palette.colors.map((hex) => {
      const clean = hex.slice(1).toLowerCase();
      return `${Number.parseInt(clean.slice(0, 2), 16)},${Number.parseInt(clean.slice(2, 4), 16)},${Number.parseInt(clean.slice(4, 6), 16)}`;
    }),
  );

  // Build an arbitrary 96x72 noisy/gradient RGBA source with transparent border + opaque interior
  const srcW = 96;
  const srcH = 72;
  const srcRgba = new Uint8ClampedArray(srcW * srcH * 4);
  for (let y = 0; y < srcH; y++) {
    for (let x = 0; x < srcW; x++) {
      const idx = (y * srcW + x) * 4;
      const dx = x - srcW / 2;
      const dy = y - srcH / 2;
      const inside = dx * dx + dy * dy <= 28 * 28;
      if (!inside) {
        // Leave transparent margin
        srcRgba[idx + 3] = 0;
        continue;
      }
      srcRgba[idx] = (x * 7 + y * 13) & 0xff;
      srcRgba[idx + 1] = (x * 19 + y * 3 + 55) & 0xff;
      srcRgba[idx + 2] = (x * 11 + y * 23 + 110) & 0xff;
      srcRgba[idx + 3] = 255;
    }
  }

  const downscaled = downscaleRgbaNearestOrBox(srcRgba, srcW, srcH, 48);
  assert.equal(downscaled.length, 48 * 48 * 4);

  const quantized = quantizeRgbaToPalette(downscaled, 48, 48, palette, {
    alphaThreshold: 128,
    addOutline: true,
  });
  assert.equal(quantized.rgba.length, 48 * 48 * 4);
  assert.equal(quantized.indices.length, 48 * 48);
  assert.ok(quantized.usedColors >= 2 && quantized.usedColors <= palette.colors.length);

  // Zero out-of-palette opaque pixels
  let opaquePixels = 0;
  let transparentPixels = 0;
  for (let i = 0; i < 48 * 48; i++) {
    const off = i * 4;
    const a = quantized.rgba[off + 3];
    if (a === 0) {
      transparentPixels++;
      assert.equal(quantized.indices[i], 255);
    } else {
      assert.equal(a, 255);
      opaquePixels++;
      const rgbKey = `${quantized.rgba[off]},${quantized.rgba[off + 1]},${quantized.rgba[off + 2]}`;
      assert.ok(
        allowedRgbSet.has(rgbKey),
        `Out-of-palette color ${rgbKey} found at pixel ${i}`,
      );
      assert.ok(quantized.indices[i] < palette.colors.length);
    }
  }
  assert.ok(opaquePixels > 0, 'Expected quantized opaque silhouette pixels');
  assert.ok(transparentPixels > 0, 'Expected quantized transparent border pixels');

  // Verify PNG binary structure (IHDR + PLTE + tRNS + IDAT + IEND)
  const pngBytes = encodeIndexedPngBytes(quantized.indices, 48, 48, palette);
  const chunks = parsePngChunks(pngBytes);
  const chunkTypes = chunks.map((c) => c.type);
  assert.deepEqual(chunkTypes, ['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']);

  const ihdr = chunks[0].data;
  const pngWidth = ((ihdr[0] << 24) | (ihdr[1] << 16) | (ihdr[2] << 8) | ihdr[3]) >>> 0;
  const pngHeight = ((ihdr[4] << 24) | (ihdr[5] << 16) | (ihdr[6] << 8) | ihdr[7]) >>> 0;
  assert.equal(pngWidth, 48);
  assert.equal(pngHeight, 48);
  assert.equal(ihdr[8], 8, 'Expected 8-bit indexed PNG');
  assert.equal(ihdr[9], 3, 'Expected color type 3 (indexed PLTE)');

  // PLTE: index 0 transparent + palette.colors.length entries
  assert.equal(chunks[1].data.length, (1 + palette.colors.length) * 3);
  assert.deepEqual([...chunks[2].data], [0], 'tRNS must mark PLTE index 0 transparent');

  const dataUrl = encodeIndexedPngDataUrl(quantized.indices, 48, 48, palette);
  assert.ok(dataUrl.startsWith('data:image/png;base64,'));

  const oneShot = quantizeAndEncodeRgbaToDataUrl(srcRgba, srcW, srcH, {
    palette,
    addOutline: true,
  });
  assert.equal(oneShot.pngDataUrl, dataUrl);
  assert.ok(
    oneShot.byteLength < MAX_MIRRORED_PNG_BYTES,
    `Quantized 48x48 PNG (${oneShot.byteLength} bytes) should be well under 16 KB`,
  );

  pass(
    '5. Palette quantization & indexed PNG',
    `0 out-of-palette pixels, ${oneShot.usedColors} colors used, ${oneShot.byteLength} bytes (< 16384)`,
  );
}

function verifyMirroredPayloadCap(): void {
  const baseConfig = ENGINEER_GOGGLED_MECHANIC_PRESET;
  const frame = composePortraitFrame(baseConfig, 'idle', 0);
  const smallQuantized = quantizeAndEncodeRgbaToDataUrl(frame.rgba, 48, 48, {
    palette: baseConfig.palette,
  });
  assert.ok(smallQuantized.byteLength <= MAX_MIRRORED_PNG_BYTES);

  // Small custom sprite is preserved in mirrored payload
  const smallMirrored = buildMirroredPortraitPayload({
    ...baseConfig,
    customSpriteDataUrl: smallQuantized.pngDataUrl,
    meta: { ...baseConfig.meta, source: 'uploaded-image' },
  });
  assert.equal(smallMirrored.pngDataUrl, smallQuantized.pngDataUrl);
  assert.equal(smallMirrored.localOnlyLargeImage, undefined);
  assert.ok(utf8ByteLength(smallMirrored.pngDataUrl ?? '') <= MAX_MIRRORED_PNG_BYTES);

  // Hydrating small mirrored uploaded-image preserves customSpriteDataUrl
  const hydratedSmall = hydrateMirroredPortrait(smallMirrored);
  assert.ok(hydratedSmall);
  assert.equal(hydratedSmall.customSpriteDataUrl, smallQuantized.pngDataUrl);

  // Exact boundary: 16384 bytes preserved, 16385 bytes stripped
  const prefix = 'data:image/png;base64,';
  const exactCapUrl = prefix + 'A'.repeat(MAX_MIRRORED_PNG_BYTES - prefix.length);
  assert.equal(utf8ByteLength(exactCapUrl), MAX_MIRRORED_PNG_BYTES);
  const exactMirrored = buildMirroredPortraitPayload({
    ...baseConfig,
    customSpriteDataUrl: exactCapUrl,
    meta: { ...baseConfig.meta, source: 'uploaded-image' },
  });
  assert.equal(exactMirrored.pngDataUrl, exactCapUrl);
  assert.equal(exactMirrored.localOnlyLargeImage, undefined);

  const overCapUrl = prefix + 'A'.repeat(MAX_MIRRORED_PNG_BYTES - prefix.length + 1);
  assert.equal(utf8ByteLength(overCapUrl), MAX_MIRRORED_PNG_BYTES + 1);
  const overMirrored = buildMirroredPortraitPayload({
    ...baseConfig,
    customSpriteDataUrl: overCapUrl,
    meta: { ...baseConfig.meta, source: 'uploaded-image' },
  });
  assert.equal(overMirrored.pngDataUrl, undefined);
  assert.equal(overMirrored.localOnlyLargeImage, true);

  // Large 32 KB custom sprite is omitted and marked localOnlyLargeImage
  const largeUrl = prefix + 'A'.repeat(32 * 1024);
  const largeMirrored = buildMirroredPortraitPayload({
    ...baseConfig,
    customSpriteDataUrl: largeUrl,
    meta: { ...baseConfig.meta, source: 'local-endpoint' },
  });
  assert.equal(largeMirrored.pngDataUrl, undefined);
  assert.equal(largeMirrored.localOnlyLargeImage, true);

  // Fallback snapshot parameter also obeys 16 KB cap
  const oversizedSnapshotMirrored = buildMirroredPortraitPayload(baseConfig, largeUrl);
  assert.equal(oversizedSnapshotMirrored.pngDataUrl, undefined);
  assert.equal(oversizedSnapshotMirrored.localOnlyLargeImage, true);

  pass('6. Mirrored toolPolicy payload cap', `strict <= ${MAX_MIRRORED_PNG_BYTES} byte cap & localOnlyLargeImage verified`);
}

function verifyLocalEndpointUrlValidation(): void {
  const allowedUrls = [
    'http://127.0.0.1:7860/sdapi/v1/txt2img',
    'http://[::1]:7860/sdapi/v1/txt2img',
    'http://[::ffff:127.0.0.1]:7860/sdapi/v1/txt2img',
    'http://localhost:1234/v1/images/generations',
    'http://foo.localhost:1234/v1/images/generations',
    'http://sd-host.local:7860',
    'http://192.168.1.50:1234/v1/images/generations',
    'http://10.42.0.9:7860',
    'http://172.16.0.10:7860',
    'http://172.31.255.254:7860',
    'http://100.64.0.1:7860',
    'https://100.127.255.254:8443/v1/images/generations',
  ];

  for (const url of allowedUrls) {
    const res = validateLocalEndpointUrl(url);
    assert.equal(res.ok, true, `Expected allowed local/LAN URL to pass: ${url} (${res.ok ? '' : res.reason})`);
  }

  const rejectedUrls = [
    '',
    'not-a-url',
    'http://user:pass@localhost:7860/v1/images/generations',
    'http://169.254.169.254/latest/meta-data',
    'http://[::ffff:169.254.169.254]/latest/meta-data',
    'https://example.com/v1/images/generations',
    'http://8.8.8.8:8080/v1/images/generations',
    'http://172.15.255.254:7860',
    'http://172.32.0.1:7860',
    'http://100.63.255.254:7860',
    'http://100.128.0.1:7860',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:image/png;base64,iVBORw0KGgo=',
    'ftp://127.0.0.1/model.png',
  ];

  for (const url of rejectedUrls) {
    const res = validateLocalEndpointUrl(url);
    assert.equal(res.ok, false, `Expected unsafe/public URL to be rejected: ${url}`);
  }

  pass('7. Local image endpoint SSRF guardrails', `${allowedUrls.length} allowed, ${rejectedUrls.length} rejected`);
}

async function verifyLocalEndpointFetchGuards(): Promise<void> {
  const server = http.createServer((req, res) => {
    const urlPath = req.url ?? '/';
    if (urlPath.startsWith('/redirect/')) {
      res.writeHead(302, { Location: 'https://example.com/evil.png' });
      res.end();
      return;
    }
    if (urlPath === '/text/v1/images/generations') {
      const origin = `http://${req.headers.host}`;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ url: `${origin}/asset.txt` }] }));
      return;
    }
    if (urlPath === '/svg/v1/images/generations') {
      const origin = `http://${req.headers.host}`;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ url: `${origin}/asset.svg` }] }));
      return;
    }
    if (urlPath === '/asset.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not an image');
      return;
    }
    if (urlPath === '/asset.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      res.end('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  try {
    await assert.rejects(
      () =>
        generateLocalEndpointImage({
          endpointUrl: `${base}/redirect`,
          kind: 'openai_images',
          prompt: 'test redirect',
          timeoutMs: 5000,
        }),
      /redirect|fetch/i,
      'Endpoint returning 302 redirect must be rejected',
    );

    await assert.rejects(
      () =>
        generateLocalEndpointImage({
          endpointUrl: `${base}/text`,
          kind: 'openai_images',
          prompt: 'test text/plain',
          timeoutMs: 5000,
        }),
      /Unsupported returned image content-type/i,
      'text/plain data[0].url response must be rejected',
    );

    await assert.rejects(
      () =>
        generateLocalEndpointImage({
          endpointUrl: `${base}/svg`,
          kind: 'openai_images',
          prompt: 'test image/svg+xml',
          timeoutMs: 5000,
        }),
      /Unsupported returned image content-type/i,
      'image/svg+xml data[0].url response must be rejected',
    );

    pass('8. Local image endpoint redirect & content-type guards', '302 redirect, text/plain, and image/svg+xml rejected');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function main(): Promise<void> {
  verifyPalettes();
  verifyPromptGenerator();
  verifyDefaultRolloutAndPresets();
  verifyLayerComposition();
  verifyQuantizationAndPngEncoding();
  verifyMirroredPayloadCap();
  verifyLocalEndpointUrlValidation();
  await verifyLocalEndpointFetchGuards();
  console.log('\nALL PIXEL PORTRAIT CHECKS PASSED');
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
