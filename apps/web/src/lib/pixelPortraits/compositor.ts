import {
  ACCESSORY_TEMPLATES,
  buildBackdropRows,
  createEmptyTokenGrid,
  EYE_TEMPLATES,
  HAIR_TEMPLATES,
  HEAD_BASE_STAMP,
  OUTFIT_TEMPLATES,
  stampOntoGrid,
  tokenToSlotIndex,
  WORKING_HAND_FRAMES,
  WORKING_KEYBOARD_STAMP,
} from './layers.js';
import { parseHexRgb, resolveEffectivePalette } from './palettes.js';
import type {
  ComposedPortraitFrame,
  ComposedPortraitSheet,
  PixelPortraitConfig,
  PortraitState,
} from './types.js';
import { PORTRAIT_FRAMES_PER_STATE, PORTRAIT_NATIVE_SIZE, PORTRAIT_STATES } from './types.js';

const BACKDROP_ROWS = buildBackdropRows();

function clampFrameIndex(frameIndex: number): number {
  const n = Math.floor(frameIndex) % PORTRAIT_FRAMES_PER_STATE;
  return n < 0 ? n + PORTRAIT_FRAMES_PER_STATE : n;
}

/**
 * Composes a single 48x48 RGBA frame for the given character config, state, and frame index (0..3).
 */
export function composePortraitFrame(
  config: PixelPortraitConfig,
  state: PortraitState,
  frameIndex: number,
): ComposedPortraitFrame {
  const f = clampFrameIndex(frameIndex);
  const palette = resolveEffectivePalette(config.palette, config.layers);
  const { layers } = config;
  const grid = createEmptyTokenGrid();

  // 1. Backdrop
  for (let y = 0; y < PORTRAIT_NATIVE_SIZE; y++) {
    const row = BACKDROP_ROWS[y];
    for (let x = 0; x < PORTRAIT_NATIVE_SIZE; x++) {
      grid[y][x] = row[x];
    }
  }

  // Per-state bobbing and micro-sway offsets
  // Idle sits calmly grounded (no vertical bounce or horizontal sway; blink only on frame 2).
  let headBobY = 0;
  let torsoBobY = 0;
  let swayDx = 0;

  if (state === 'idle') {
    headBobY = 0;
    torsoBobY = 0;
    swayDx = 0;
  } else if (state === 'working') {
    // Subtle forward concentration nod while typing at keyboard
    headBobY = f === 1 || f === 3 ? 1 : 0;
    torsoBobY = 0;
    swayDx = 0;
  } else if (state === 'waiting') {
    headBobY = f === 2 ? 1 : 0;
    torsoBobY = f === 2 ? 1 : 0;
  } else if (state === 'error') {
    headBobY = f === 1 ? 1 : 0;
    torsoBobY = f === 1 ? 1 : 0;
  }

  const hair = HAIR_TEMPLATES[layers.hairStyle] ?? HAIR_TEMPLATES.spiky;
  const eyes = EYE_TEMPLATES[layers.eyes] ?? EYE_TEMPLATES.determined;
  const outfit = OUTFIT_TEMPLATES[layers.outfit] ?? OUTFIT_TEMPLATES['mechanic-coveralls'];
  const accessory = ACCESSORY_TEMPLATES[layers.accessory];

  // 2. Back hair
  stampOntoGrid(grid, hair.back, 0, headBobY);

  // 3. Shoulders, collar, and outfit
  stampOntoGrid(grid, outfit, 0, torsoBobY);

  // 4. Head silhouette, ears, nose, mouth, neck
  stampOntoGrid(grid, HEAD_BASE_STAMP, 0, headBobY);

  // 5. Eyes (idle blink on frame 2; working focused screen-lit eyes)
  let eyeStamp = eyes.open;
  if (state === 'idle' && f === 2) {
    eyeStamp = eyes.blink;
  } else if (state === 'waiting' && f === 3) {
    eyeStamp = eyes.blink;
  } else if (state === 'error' && (f === 1 || f === 3)) {
    eyeStamp = eyes.blink;
  } else if (state === 'working' && eyes.focused) {
    eyeStamp = eyes.focused;
  }
  stampOntoGrid(grid, eyeStamp, 0, headBobY);

  // 6. Front bangs + optional sway pixels
  stampOntoGrid(grid, hair.front, 0, headBobY);
  if (hair.swayHint && swayDx !== 0) {
    stampOntoGrid(grid, hair.swayHint, swayDx, headBobY);
  }

  // 7. Accessory (goggles on brow, headset, glasses, visor, hat, scarf, etc.)
  if (accessory) {
    const accDy = layers.accessory === 'workshop-scarf' ? torsoBobY : headBobY;
    const accDx = layers.accessory === 'workshop-scarf' && swayDx > 0 ? 1 : 0;
    stampOntoGrid(grid, accessory, accDx, accDy);
  }

  // 8. State-specific micro-animations & indicator overlays
  if (state === 'working') {
    // Crisp lower-foreground desk/keyboard + alternating typing hands (y = 40..47)
    stampOntoGrid(grid, WORKING_KEYBOARD_STAMP, 0, 0);
    const handFrame = WORKING_HAND_FRAMES[f];
    if (handFrame.keyGlow) {
      stampOntoGrid(grid, handFrame.keyGlow, 0, 0);
    }
    stampOntoGrid(grid, handFrame.leftHand, 0, 0);
    stampOntoGrid(grid, handFrame.rightHand, 0, 0);

    // Subtle goggle/visor screen reflection glint
    if (layers.accessory === 'brass-goggles') {
      const gx = f % 2 === 0 ? 19 : 29;
      grid[14 + headBobY][gx] = 'W';
    } else if (layers.accessory === 'tactical-visor') {
      const vx = 18 + f * 3;
      grid[18 + headBobY][vx] = 'W';
    }
  } else if (state === 'waiting') {
    // Pulsing amber status glint badge in top-right RPG frame corner
    if (f === 0) {
      grid[7][40] = 'G';
      grid[7][41] = 'P';
      grid[8][40] = 'P';
      grid[8][41] = 'G';
    } else if (f === 1 || f === 3) {
      grid[7][40] = 'P';
      grid[7][41] = 'y';
      grid[8][40] = 'y';
      grid[8][41] = 'P';
    } else {
      grid[6][40] = 'P';
      grid[7][39] = 'P';
      grid[7][40] = 'y';
      grid[7][41] = 'W';
      grid[7][42] = 'P';
      grid[8][40] = 'y';
      grid[8][41] = 'y';
      grid[9][40] = 'P';
    }
  } else if (state === 'error') {
    // Crimson inner-frame pulse + pulsing crimson alert pip
    if (f === 1 || f === 3) {
      for (let i = 2; i < PORTRAIT_NATIVE_SIZE - 2; i++) {
        grid[1][i] = 'R';
        grid[PORTRAIT_NATIVE_SIZE - 2][i] = 'R';
        grid[i][1] = 'R';
        grid[i][PORTRAIT_NATIVE_SIZE - 2] = 'R';
      }
    }
    const alertToken = f % 2 === 0 ? 'R' : 'P';
    grid[7][40] = alertToken;
    grid[7][41] = 'W';
    grid[8][40] = 'R';
    grid[8][41] = alertToken;

    // Subtle horizontal scanline glitch shift on alternate frames
    if (f === 1 || f === 3) {
      const glitchRows = f === 1 ? [16, 17, 34] : [19, 20, 36];
      for (const gy of glitchRows) {
        const shifted = [...grid[gy]];
        for (let x = 3; x < PORTRAIT_NATIVE_SIZE - 3; x++) {
          shifted[x] = grid[gy][x - 1];
        }
        grid[gy] = shifted;
      }
    }
  }

  // 9. Rasterize token grid into 48x48 RGBA Uint8ClampedArray using effective palette
  const paletteRgb = palette.colors.map((hex) => parseHexRgb(hex));
  const rgba = new Uint8ClampedArray(PORTRAIT_NATIVE_SIZE * PORTRAIT_NATIVE_SIZE * 4);

  for (let y = 0; y < PORTRAIT_NATIVE_SIZE; y++) {
    for (let x = 0; x < PORTRAIT_NATIVE_SIZE; x++) {
      const token = grid[y][x];
      const slotIdx = tokenToSlotIndex(token, palette.slots, paletteRgb.length);
      const offset = (y * PORTRAIT_NATIVE_SIZE + x) * 4;
      if (slotIdx < 0) {
        rgba[offset] = 0;
        rgba[offset + 1] = 0;
        rgba[offset + 2] = 0;
        rgba[offset + 3] = 0;
        continue;
      }

      let [r, g, b] = paletteRgb[slotIdx] ?? [12, 13, 20];

      // Subtle crimson-dimmed backdrop tint in error state
      if (state === 'error' && (token === 'B' || token === 'b')) {
        r = Math.min(255, Math.round(r * 0.85 + 24));
        g = Math.round(g * 0.58);
        b = Math.round(b * 0.62);
      }

      rgba[offset] = r;
      rgba[offset + 1] = g;
      rgba[offset + 2] = b;
      rgba[offset + 3] = 255;
    }
  }

  return {
    width: PORTRAIT_NATIVE_SIZE,
    height: PORTRAIT_NATIVE_SIZE,
    rgba,
  };
}

/**
 * Generates all 4 animation frames for every portrait state (`idle`, `working`, `waiting`, `error`).
 */
export function composePortraitFrames(config: PixelPortraitConfig): ComposedPortraitSheet {
  const sheet = {} as ComposedPortraitSheet;
  for (const state of PORTRAIT_STATES) {
    const frames: ComposedPortraitFrame[] = [];
    for (let f = 0; f < PORTRAIT_FRAMES_PER_STATE; f++) {
      frames.push(composePortraitFrame(config, state, f));
    }
    sheet[state] = frames;
  }
  return sheet;
}
