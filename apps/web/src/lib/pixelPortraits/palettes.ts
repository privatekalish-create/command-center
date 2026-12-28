import type {
  AccessoryId,
  BodyToneId,
  EyeStyleId,
  HairStyleId,
  LayeredPortraitLayers,
  OutfitId,
  PixelPalette,
} from './types.js';
import { PORTRAIT_MAX_COLORS, PORTRAIT_MIN_COLORS } from './types.js';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * Standard 16-bit palette slot layout (indices 0..15) followed by 8 auxiliary
 * metallic / RPG trim / status glint colors (indices 16..23) for 24 total colors.
 */
const STANDARD_SLOTS: PixelPalette['slots'] = {
  outline: 0,
  bgDark: 1,
  bgRim: 2,
  skinShadow: 3,
  skinMid: 4,
  skinLight: 5,
  hairShadow: 6,
  hairMid: 7,
  hairLight: 8,
  outfitShadow: 9,
  outfitMid: 10,
  outfitLight: 11,
  accentDark: 12,
  accentBright: 13,
  eyeWhite: 14,
  eyeIris: 15,
};

/** Skin tone 3-stop ramps (shadow, mid, light) with subtle SNES hue-shifting. */
export const BODY_TONE_RAMPS: Record<
  BodyToneId,
  { label: string; shadow: string; mid: string; light: string }
> = {
  porcelain: { label: 'Porcelain', shadow: '#c5998c', mid: '#f0ccbd', light: '#ffece2' },
  'warm-peach': { label: 'Warm Peach', shadow: '#be8468', mid: '#eab495', light: '#ffd7be' },
  olive: { label: 'Olive', shadow: '#9c7856', mid: '#c7a47b', light: '#e6c8a0' },
  'amber-tan': { label: 'Amber Tan', shadow: '#8e5a3d', mid: '#c1865e', light: '#e2ab82' },
  chestnut: { label: 'Chestnut', shadow: '#6b3e2b', mid: '#975d44', light: '#ba7e62' },
  'deep-espresso': { label: 'Deep Espresso', shadow: '#3d2219', mid: '#5f392c', light: '#825544' },
  'synth-steel': { label: 'Synth Steel', shadow: '#5f6d82', mid: '#8e9fb6', light: '#c3d2e4' },
  'pale-mint': { label: 'Pale Mint', shadow: '#6d9b8b', mid: '#9ed0bd', light: '#cef2e3' },
};

export const EYE_STYLE_LABELS: Record<EyeStyleId, string> = {
  determined: 'Determined',
  calm: 'Calm',
  bright: 'Bright',
  sharp: 'Sharp',
  'visor-slit': 'Visor Slit',
  'cyber-mono': 'Cyber Mono',
};

export const HAIR_STYLE_LABELS: Record<HairStyleId, string> = {
  spiky: 'Spiky',
  parted: 'Parted',
  bob: 'Bob Cut',
  cropped: 'Cropped',
  ponytail: 'Ponytail',
  mohawk: 'Mohawk',
  wavy: 'Wavy',
  'hooded-shaved': 'Shaved',
};

export const OUTFIT_LABELS: Record<OutfitId, string> = {
  'mechanic-coveralls': 'Mechanic Coveralls',
  'tactical-coat': 'Tactical Coat',
  'lab-coat': 'Lab Coat',
  'hooded-cloak': 'Hooded Cloak',
  'field-blazer': 'Field Blazer',
  'cyber-armor': 'Cyber Armor',
  'knit-turtleneck': 'Knit Turtleneck',
};

export const ACCESSORY_LABELS: Record<AccessoryId, string> = {
  none: 'None',
  'brass-goggles': 'Brass Goggles',
  'headset-mic': 'Headset Mic',
  'round-glasses': 'Round Glasses',
  'tactical-visor': 'Tactical Visor',
  beret: 'Beret',
  'knit-beanie': 'Knit Beanie',
  'antenna-crest': 'Antenna Crest',
  'workshop-scarf': 'Workshop Scarf',
};

/** Curated hair swatches for the Portrait Studio. */
export const HAIR_COLOR_SWATCHES: readonly { label: string; hex: string }[] = [
  { label: 'Espresso', hex: '#4b3328' },
  { label: 'Obsidian', hex: '#282c3a' },
  { label: 'Chestnut', hex: '#7a452e' },
  { label: 'Copper', hex: '#b9582c' },
  { label: 'Honey Gold', hex: '#d79e47' },
  { label: 'Silver Slate', hex: '#9aa8c2' },
  { label: 'Teal Pine', hex: '#296b67' },
  { label: 'Indigo', hex: '#444b8f' },
  { label: 'Crimson', hex: '#a63342' },
  { label: 'Violet', hex: '#764896' },
];

/** Curated outfit swatches for the Portrait Studio. */
export const OUTFIT_COLOR_SWATCHES: readonly { label: string; hex: string }[] = [
  { label: 'Workshop Olive', hex: '#4c5f46' },
  { label: 'Tactical Slate', hex: '#394c6e' },
  { label: 'Lab Ivory', hex: '#d2dae2' },
  { label: 'Charcoal', hex: '#313644' },
  { label: 'Vanguard Crimson', hex: '#8f303c' },
  { label: 'Field Ochre', hex: '#9e6c32' },
  { label: 'Emerald', hex: '#2c705a' },
  { label: 'Arcane Plum', hex: '#593c74' },
  { label: 'Cobalt', hex: '#2e659e' },
  { label: 'Rust', hex: '#8d4832' },
];

/**
 * Curated 24-color 16-bit SNES/GBA palettes (all within 16..32 colors).
 * Colors 16..23 provide shared metallics, status lights, and highlights so
 * custom accessories and quantized uploads stay rich without exceeding 32 colors.
 */
export const CURATED_PALETTES: readonly PixelPalette[] = [
  {
    id: 'workshop-amber',
    label: 'Workshop Amber',
    colors: [
      '#0c0d14', // 0: outline
      '#1a1d26', // 1: bgDark
      '#2c3342', // 2: bgRim
      '#b87e62', // 3: skinShadow
      '#e5ae8d', // 4: skinMid
      '#ffd4b8', // 5: skinLight
      '#2d1d17', // 6: hairShadow
      '#4b3328', // 7: hairMid
      '#725142', // 8: hairLight
      '#313e2e', // 9: outfitShadow
      '#4c5f46', // 10: outfitMid
      '#6d8563', // 11: outfitLight
      '#9d5e20', // 12: accentDark
      '#f0a83a', // 13: accentBright
      '#f4f6fb', // 14: eyeWhite
      '#3886a8', // 15: eyeIris
      '#6b441e', // 16: brassShadow
      '#c88732', // 17: brassMid
      '#ffd56b', // 18: brassHighlight
      '#5b6577', // 19: steelMid
      '#98a5ba', // 20: steelLight
      '#c93c46', // 21: alertCrimson
      '#ff6e54', // 22: sparkOrange
      '#e4dec9', // 23: warmTrim
    ],
    slots: { ...STANDARD_SLOTS },
  },
  {
    id: 'tactical-indigo',
    label: 'Tactical Indigo',
    colors: [
      '#0c0d14', // 0
      '#14192b', // 1
      '#26314f', // 2
      '#9c7856', // 3
      '#c7a47b', // 4
      '#e6c8a0', // 5
      '#5c6782', // 6
      '#9aa8c2', // 7
      '#d1dcf0', // 8
      '#233048', // 9
      '#394c6e', // 10
      '#566f99', // 11
      '#2d6f9e', // 12
      '#5bc0eb', // 13
      '#f4f7fc', // 14
      '#4194cc', // 15
      '#7a5a26', // 16
      '#c9963b', // 17
      '#f8ce6a', // 18
      '#465066', // 19
      '#8493b0', // 20
      '#cc3f4c', // 21
      '#f0a83a', // 22
      '#dbe3f2', // 23
    ],
    slots: { ...STANDARD_SLOTS },
  },
  {
    id: 'scholar-emerald',
    label: 'Scholar Emerald',
    colors: [
      '#0c0d14', // 0
      '#121f1c', // 1
      '#213933', // 2
      '#8e5a3d', // 3
      '#c1865e', // 4
      '#e2ab82', // 5
      '#173d3b', // 6
      '#296b67', // 7
      '#489891', // 8
      '#8a96a6', // 9
      '#cbd5e0', // 10
      '#eef4f8', // 11
      '#1d6952', // 12
      '#42c79a', // 13
      '#f5faf8', // 14
      '#2e9975', // 15
      '#785926', // 16
      '#c2923c', // 17
      '#f5cf6c', // 18
      '#4b5c58', // 19
      '#859e96', // 20
      '#cc434f', // 21
      '#f0b044', // 22
      '#d5eae0', // 23
    ],
    slots: { ...STANDARD_SLOTS },
  },
  {
    id: 'crimson-vanguard',
    label: 'Crimson Vanguard',
    colors: [
      '#0c0d14', // 0
      '#1f1419', // 1
      '#39222d', // 2
      '#be8468', // 3
      '#eab495', // 4
      '#ffd7be', // 5
      '#1c1e28', // 6
      '#2f3344', // 7
      '#505873', // 8
      '#571a24', // 9
      '#8f303c', // 10
      '#be4b58', // 11
      '#9e6a26', // 12
      '#f2b64b', // 13
      '#f7f5f7', // 14
      '#c93f52', // 15
      '#6d4b23', // 16
      '#ba8536', // 17
      '#f7cf6a', // 18
      '#4c5163', // 19
      '#8e96ad', // 20
      '#e34857', // 21
      '#ff9848', // 22
      '#efe2db', // 23
    ],
    slots: { ...STANDARD_SLOTS },
  },
  {
    id: 'cyber-cyan',
    label: 'Cyber Neon',
    colors: [
      '#090b12', // 0
      '#0f1726', // 1
      '#1b2d47', // 2
      '#5f6d82', // 3
      '#8e9fb6', // 4
      '#c3d2e4', // 5
      '#1b2238', // 6
      '#314068', // 7
      '#526ca8', // 8
      '#1b2334', // 9
      '#2c3a54', // 10
      '#465b80', // 11
      '#147d96', // 12
      '#36e2f2', // 13
      '#f0faff', // 14
      '#2ad8eb', // 15
      '#5c4c26', // 16
      '#b38e3e', // 17
      '#f4d168', // 18
      '#46566e', // 19
      '#849bbd', // 20
      '#e83f62', // 21
      '#f7b643', // 22
      '#cde7f5', // 23
    ],
    slots: { ...STANDARD_SLOTS },
  },
  {
    id: 'arcane-violet',
    label: 'Arcane Violet',
    colors: [
      '#0c0a14', // 0
      '#181326', // 1
      '#2d2347', // 2
      '#c5998c', // 3
      '#f0ccbd', // 4
      '#ffece2', // 5
      '#46285e', // 6
      '#764896', // 7
      '#a874cb', // 8
      '#322045', // 9
      '#593c74', // 10
      '#815ca3', // 11
      '#9d6428', // 12
      '#f0bd52', // 13
      '#f7f4fc', // 14
      '#b46ce8', // 15
      '#684a28', // 16
      '#bd8d40', // 17
      '#f7d574', // 18
      '#514a66', // 19
      '#9187ad', // 20
      '#db4265', // 21
      '#f2aa48', // 22
      '#e8dcf5', // 23
    ],
    slots: { ...STANDARD_SLOTS },
  },
  {
    id: 'obsidian-noir',
    label: 'Obsidian Noir',
    colors: [
      '#08090d', // 0
      '#12141a', // 1
      '#222732', // 2
      '#6b3e2b', // 3
      '#975d44', // 4
      '#ba7e62', // 5
      '#171921', // 6
      '#282c3a', // 7
      '#464d63', // 8
      '#1a1d26', // 9
      '#313644', // 10
      '#50586d', // 11
      '#8c6429', // 12
      '#e0a94f', // 13
      '#eff2f7', // 14
      '#6aa1d6', // 15
      '#5f4421', // 16
      '#ad7c35', // 17
      '#efc766', // 18
      '#454b59', // 19
      '#7f889e', // 20
      '#cf404d', // 21
      '#eb9b42', // 22
      '#d5dae3', // 23
    ],
    slots: { ...STANDARD_SLOTS },
  },
  {
    id: 'hearth-pastel',
    label: 'Hearth Pastel',
    colors: [
      '#141016', // 0
      '#241c24', // 1
      '#3d303d', // 2
      '#be8468', // 3
      '#eab495', // 4
      '#ffd7be', // 5
      '#833c23', // 6
      '#b9582c', // 7
      '#df8252', // 8
      '#6e4924', // 9
      '#9e6c32', // 10
      '#c99552', // 11
      '#2e7667', // 12
      '#5cc9ae', // 13
      '#fbf7f2', // 14
      '#48a38d', // 15
      '#765226', // 16
      '#c78d3c', // 17
      '#f7d270', // 18
      '#635763', // 19
      '#a698a6', // 20
      '#d44858', // 21
      '#f7a64d', // 22
      '#f3e5d6', // 23
    ],
    slots: { ...STANDARD_SLOTS },
  },
] as const;

export const DEFAULT_PALETTE_ID = 'workshop-amber';

const PALETTE_MAP = new Map<string, PixelPalette>(CURATED_PALETTES.map((p) => [p.id, p]));

export function getPaletteById(id?: string | null): PixelPalette {
  return (id && PALETTE_MAP.get(id)) || CURATED_PALETTES[0];
}

export function normalizeHexColor(value: string | undefined | null, fallback = '#4b3328'): string {
  if (!value) return fallback.toLowerCase();
  const trimmed = value.trim();
  if (HEX_COLOR_RE.test(trimmed)) return trimmed.toLowerCase();
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) return `#${trimmed.toLowerCase()}`;
  return fallback.toLowerCase();
}

export function parseHexRgb(hex: string): [number, number, number] {
  const clean = normalizeHexColor(hex).slice(1);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
  );
}

/**
 * Derives a 3-stop 16-bit shading ramp (shadow, mid, light) from a single hex color.
 * Applies subtle SNES-style hue-shifting (cooler shadow, slightly warmer highlight).
 */
export function deriveColorRamp(midHex: string): {
  shadow: string;
  mid: string;
  light: string;
} {
  const mid = normalizeHexColor(midHex);
  const [r, g, b] = parseHexRgb(mid);

  // Darken toward cool shadow (#101222) while preserving hue character
  const sr = r * 0.62 + 12 * 0.14;
  const sg = g * 0.60 + 14 * 0.14;
  const sb = b * 0.68 + 28 * 0.14;

  // Lift toward warm specular highlight (#fff7ea)
  const lr = r + (255 - r) * 0.34;
  const lg = g + (248 - g) * 0.32;
  const lb = b + (232 - b) * 0.26;

  return {
    shadow: rgbToHex(sr, sg, sb),
    mid,
    light: rgbToHex(lr, lg, lb),
  };
}

const REQUIRED_PALETTE_SLOTS = Object.keys(STANDARD_SLOTS) as readonly (keyof PixelPalette['slots'])[];

/** Validates that a PixelPalette obeys the 16..32 hex color invariant and valid slot indices. */
export function validatePalette(palette: PixelPalette): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!palette || typeof palette !== 'object') {
    return { ok: false, errors: ['Palette object is missing'] };
  }
  const len = Array.isArray(palette.colors) ? palette.colors.length : 0;
  if (len < PORTRAIT_MIN_COLORS || len > PORTRAIT_MAX_COLORS) {
    errors.push(`Palette must have ${PORTRAIT_MIN_COLORS}..${PORTRAIT_MAX_COLORS} colors (got ${len})`);
  }
  for (let i = 0; i < len; i++) {
    if (!HEX_COLOR_RE.test(palette.colors[i])) {
      errors.push(`Invalid hex color at index ${i}: ${String(palette.colors[i])}`);
    }
  }
  if (!palette.slots || typeof palette.slots !== 'object') {
    errors.push('Palette slots object is missing');
  } else {
    const slotRecord = palette.slots as Record<string, unknown>;
    for (const slotName of REQUIRED_PALETTE_SLOTS) {
      const idx = slotRecord[slotName];
      if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= len) {
        errors.push(`Slot "${slotName}" index ${String(idx)} out of range 0..${len - 1}`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

export function assertValidPalette(palette: PixelPalette): PixelPalette {
  const res = validatePalette(palette);
  if (!res.ok) {
    throw new Error(`Invalid PixelPalette "${palette?.id}": ${res.errors.join('; ')}`);
  }
  return palette;
}

/**
 * Produces an effective 16..32 color palette incorporating the character's chosen
 * `bodyTone`, `hairColor`, and `outfitColor` ramps into the semantic palette slots.
 */
export function resolveEffectivePalette(
  basePalette: PixelPalette,
  layers: Pick<LayeredPortraitLayers, 'bodyTone' | 'hairColor' | 'outfitColor'>,
): PixelPalette {
  const colors = [...basePalette.colors];
  const slots = { ...basePalette.slots };

  // Guarantee valid palette length (16..32) even if caller supplied a partial array
  while (colors.length < PORTRAIT_MIN_COLORS) {
    colors.push(CURATED_PALETTES[0].colors[colors.length] ?? '#303648');
  }
  if (colors.length > PORTRAIT_MAX_COLORS) {
    colors.length = PORTRAIT_MAX_COLORS;
  }

  const skinRamp = BODY_TONE_RAMPS[layers.bodyTone] ?? BODY_TONE_RAMPS['warm-peach'];
  const hairRamp = deriveColorRamp(layers.hairColor);
  const outfitRamp = deriveColorRamp(layers.outfitColor);

  colors[slots.skinShadow] = skinRamp.shadow;
  colors[slots.skinMid] = skinRamp.mid;
  colors[slots.skinLight] = skinRamp.light;

  colors[slots.hairShadow] = hairRamp.shadow;
  colors[slots.hairMid] = hairRamp.mid;
  colors[slots.hairLight] = hairRamp.light;

  colors[slots.outfitShadow] = outfitRamp.shadow;
  colors[slots.outfitMid] = outfitRamp.mid;
  colors[slots.outfitLight] = outfitRamp.light;

  return {
    id: basePalette.id,
    label: basePalette.label,
    colors: colors.map((c) => normalizeHexColor(c)),
    slots,
  };
}

/**
 * Reconstructs a valid 16..32 color `PixelPalette` from persisted `paletteId` and `paletteColors`,
 * then applies `layers` color ramps if provided.
 */
export function hydratePaletteFromColors(
  paletteId: string,
  paletteColors: readonly string[] | undefined | null,
  layers?: Pick<LayeredPortraitLayers, 'bodyTone' | 'hairColor' | 'outfitColor'>,
): PixelPalette {
  const base = getPaletteById(paletteId);
  const validColors = Array.isArray(paletteColors)
    ? paletteColors.filter((c): c is string => typeof c === 'string' && HEX_COLOR_RE.test(c.trim())).map((c) => c.trim().toLowerCase())
    : [];

  let mergedColors: string[];
  if (validColors.length >= PORTRAIT_MIN_COLORS && validColors.length <= PORTRAIT_MAX_COLORS) {
    mergedColors = validColors;
  } else {
    mergedColors = [...base.colors];
    for (let i = 0; i < Math.min(validColors.length, PORTRAIT_MAX_COLORS); i++) {
      mergedColors[i] = validColors[i];
    }
  }

  const hydrated: PixelPalette = {
    id: base.id,
    label: base.label,
    colors: mergedColors.slice(0, PORTRAIT_MAX_COLORS),
    slots: { ...base.slots },
  };

  return layers ? resolveEffectivePalette(hydrated, layers) : hydrated;
}
