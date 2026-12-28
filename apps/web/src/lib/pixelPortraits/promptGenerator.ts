import {
  CURATED_PALETTES,
  getPaletteById,
  HAIR_COLOR_SWATCHES,
  OUTFIT_COLOR_SWATCHES,
  resolveEffectivePalette,
} from './palettes.js';
import type {
  AccessoryId,
  BodyToneId,
  EyeStyleId,
  GeneratedPortraitResult,
  GeneratePortraitInput,
  HairStyleId,
  LayeredPortraitLayers,
  OutfitId,
  PixelPortraitConfig,
} from './types.js';
import {
  ACCESSORY_IDS,
  BODY_TONE_IDS,
  EYE_STYLE_IDS,
  HAIR_STYLE_IDS,
  OUTFIT_IDS,
} from './types.js';

/** 32-bit FNV-1a hash for deterministic seeding across Node & Browser. */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Mulberry32 deterministic PRNG returning floats in `[0, 1)`. */
export function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function normalizeSeed(seed: string | number | undefined, prompt: string): number {
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return (Math.floor(Math.abs(seed)) >>> 0) || 1;
  }
  if (typeof seed === 'string' && seed.trim().length > 0) {
    const trimmed = seed.trim();
    if (/^\d+$/.test(trimmed)) {
      return (Number.parseInt(trimmed, 10) >>> 0) || 1;
    }
    return fnv1a32(trimmed) || 1;
  }
  return fnv1a32(prompt.trim().toLowerCase() || 'command-center-agent') || 1;
}

function pickFrom<T>(arr: readonly T[], rng: () => number): T {
  return arr[Math.floor(rng() * arr.length) % arr.length];
}

function matchFirst<T>(
  text: string,
  rules: readonly { pattern: RegExp; value: T; keyword: string }[],
  matchedKeywords: string[],
): T | undefined {
  for (const rule of rules) {
    if (rule.pattern.test(text)) {
      matchedKeywords.push(rule.keyword);
      return rule.value;
    }
  }
  return undefined;
}

/**
 * Converts a character description + optional seed + optional paletteId into a
 * deterministic `PixelPortraitConfig` using FNV-1a + Mulberry32 + keyword rules.
 * Identical `(prompt, seed, paletteId)` inputs always return deeply equal results.
 */
export function generatePortraitFromPrompt(
  input: GeneratePortraitInput,
): GeneratedPortraitResult {
  const prompt = (input.prompt ?? '').trim();
  const normalizedPrompt = prompt.toLowerCase();
  const seed = normalizeSeed(input.seed, prompt);
  const combinedHash = fnv1a32(`${normalizedPrompt}|${seed}|${input.paletteId ?? ''}`);
  const rng = createMulberry32(combinedHash);
  const matchedKeywords: string[] = [];

  // 1. Palette selection (explicit paletteId takes precedence, otherwise keyword match, otherwise seeded)
  let chosenPaletteId: string | undefined = input.paletteId
    ? getPaletteById(input.paletteId).id
    : undefined;

  if (!chosenPaletteId) {
    chosenPaletteId = matchFirst<string>(
      normalizedPrompt,
      [
        { pattern: /\b(cyber|neon|hologram|matrix)\b/, value: 'cyber-cyan', keyword: 'palette:cyber-cyan' },
        { pattern: /\b(emerald|green|forest|jade|mint|scholar)\b/, value: 'scholar-emerald', keyword: 'palette:scholar-emerald' },
        { pattern: /\b(amber|gold|brass|copper|warm|workshop|forge)\b/, value: 'workshop-amber', keyword: 'palette:workshop-amber' },
        { pattern: /\b(crimson|red|rose|ruby|vanguard)\b/, value: 'crimson-vanguard', keyword: 'palette:crimson-vanguard' },
        { pattern: /\b(violet|purple|arcane|mage)\b/, value: 'arcane-violet', keyword: 'palette:arcane-violet' },
        { pattern: /\b(mono|noir|shadow|obsidian)\b/, value: 'obsidian-noir', keyword: 'palette:obsidian-noir' },
        { pattern: /\b(pastel|hearth|cozy)\b/, value: 'hearth-pastel', keyword: 'palette:hearth-pastel' },
        { pattern: /\b(cyan|tech|blue|indigo|slate|tactical|commander)\b/, value: 'tactical-indigo', keyword: 'palette:tactical-indigo' },
      ],
      matchedKeywords,
    );
  }

  const basePalette = getPaletteById(
    chosenPaletteId ?? pickFrom(CURATED_PALETTES, rng).id,
  );

  // 2. Outfit
  const outfit =
    matchFirst<OutfitId>(
      normalizedPrompt,
      [
        { pattern: /\b(mechanic|engineer|wrench|builder|forge|coveralls)\b/, value: 'mechanic-coveralls', keyword: 'outfit:mechanic-coveralls' },
        { pattern: /\b(commander|coordinator|tactical|officer|captain|coat)\b/, value: 'tactical-coat', keyword: 'outfit:tactical-coat' },
        { pattern: /\b(researcher|scientist|lab|doctor|chemist|archivist)\b/, value: 'lab-coat', keyword: 'outfit:lab-coat' },
        { pattern: /\b(rogue|stealth|hood|cloak|assassin)\b/, value: 'hooded-cloak', keyword: 'outfit:hooded-cloak' },
        { pattern: /\b(exec|suit|blazer|analyst)\b/, value: 'field-blazer', keyword: 'outfit:field-blazer' },
        { pattern: /\b(cyber|robot|android|mech|armor)\b/, value: 'cyber-armor', keyword: 'outfit:cyber-armor' },
        { pattern: /\b(cozy|writer|sweater|turtleneck|knit)\b/, value: 'knit-turtleneck', keyword: 'outfit:knit-turtleneck' },
      ],
      matchedKeywords,
    ) ?? pickFrom(OUTFIT_IDS, rng);

  // 3. Accessory
  const accessory =
    matchFirst<AccessoryId>(
      normalizedPrompt,
      [
        { pattern: /\bgoggl/, value: 'brass-goggles', keyword: 'accessory:brass-goggles' },
        { pattern: /\b(glasses|spectacles)\b/, value: 'round-glasses', keyword: 'accessory:round-glasses' },
        { pattern: /\b(headset|mic|comms)\b/, value: 'headset-mic', keyword: 'accessory:headset-mic' },
        { pattern: /\b(visor|shades)\b/, value: 'tactical-visor', keyword: 'accessory:tactical-visor' },
        { pattern: /\bberet\b/, value: 'beret', keyword: 'accessory:beret' },
        { pattern: /\b(beanie|cap|hat)\b/, value: 'knit-beanie', keyword: 'accessory:knit-beanie' },
        { pattern: /\b(antenna|bot)\b/, value: 'antenna-crest', keyword: 'accessory:antenna-crest' },
        { pattern: /\bscarf\b/, value: 'workshop-scarf', keyword: 'accessory:workshop-scarf' },
        { pattern: /\b(bare|unadorned)\b/, value: 'none', keyword: 'accessory:none' },
      ],
      matchedKeywords,
    ) ?? pickFrom(ACCESSORY_IDS, rng);

  // 4. Hair style
  const hairStyle =
    matchFirst<HairStyleId>(
      normalizedPrompt,
      [
        { pattern: /\b(spiky|spiked|spike)\b/, value: 'spiky', keyword: 'hair:spiky' },
        { pattern: /\bbob\b/, value: 'bob', keyword: 'hair:bob' },
        { pattern: /\bponytail\b/, value: 'ponytail', keyword: 'hair:ponytail' },
        { pattern: /\bmohawk\b/, value: 'mohawk', keyword: 'hair:mohawk' },
        { pattern: /\b(wavy|long|curly|curls)\b/, value: 'wavy', keyword: 'hair:wavy' },
        { pattern: /\b(short|cropped|buzz)\b/, value: 'cropped', keyword: 'hair:cropped' },
        { pattern: /\b(parted|neat|swept)\b/, value: 'parted', keyword: 'hair:parted' },
        { pattern: /\b(bald|shaved)\b/, value: 'hooded-shaved', keyword: 'hair:hooded-shaved' },
      ],
      matchedKeywords,
    ) ?? pickFrom(HAIR_STYLE_IDS, rng);

  // 5. Eyes
  const eyes =
    matchFirst<EyeStyleId>(
      normalizedPrompt,
      [
        { pattern: /\b(robot|cyber|android|mono)\b/, value: 'cyber-mono', keyword: 'eyes:cyber-mono' },
        { pattern: /\b(visor|cybernetic)\b/, value: 'visor-slit', keyword: 'eyes:visor-slit' },
        { pattern: /\b(calm|gentle|relaxed|serene)\b/, value: 'calm', keyword: 'eyes:calm' },
        { pattern: /\b(bright|wide|curious|eager)\b/, value: 'bright', keyword: 'eyes:bright' },
        { pattern: /\b(sharp|fierce|stern)\b/, value: 'sharp', keyword: 'eyes:sharp' },
        { pattern: /\b(determined|focused)\b/, value: 'determined', keyword: 'eyes:determined' },
      ],
      matchedKeywords,
    ) ?? pickFrom(EYE_STYLE_IDS, rng);

  // 6. Body / skin tone
  const bodyTone =
    matchFirst<BodyToneId>(
      normalizedPrompt,
      [
        { pattern: /\b(steel|robot|synth|android|chrome)\b/, value: 'synth-steel', keyword: 'body:synth-steel' },
        { pattern: /\b(mint|alien)\b/, value: 'pale-mint', keyword: 'body:pale-mint' },
        { pattern: /\b(porcelain|pale|fair)\b/, value: 'porcelain', keyword: 'body:porcelain' },
        { pattern: /\b(amber|tan|bronze)\b/, value: 'amber-tan', keyword: 'body:amber-tan' },
        { pattern: /\bolive\b/, value: 'olive', keyword: 'body:olive' },
        { pattern: /\b(espresso|ebony)\b/, value: 'deep-espresso', keyword: 'body:deep-espresso' },
        { pattern: /\bchestnut\b/, value: 'chestnut', keyword: 'body:chestnut' },
        { pattern: /\b(peach|warm)\b/, value: 'warm-peach', keyword: 'body:warm-peach' },
      ],
      matchedKeywords,
    ) ?? pickFrom(BODY_TONE_IDS, rng);

  // 7. Hair color (keyword or palette default / seeded)
  const hairColor =
    matchFirst<string>(
      normalizedPrompt,
      [
        { pattern: /\b(blonde|blond|golden|yellow)\b/, value: '#d79e47', keyword: 'hairColor:blonde' },
        { pattern: /\b(ginger|copper|auburn)\b/, value: '#b9582c', keyword: 'hairColor:copper' },
        { pattern: /\b(red\s+hair|crimson\s+hair)\b/, value: '#a63342', keyword: 'hairColor:crimson' },
        { pattern: /\b(silver|white|grey|gray|platinum)\b/, value: '#9aa8c2', keyword: 'hairColor:silver' },
        { pattern: /\b(blue\s+hair|indigo\s+hair|cobalt\s+hair)\b/, value: '#444b8f', keyword: 'hairColor:indigo' },
        { pattern: /\b(green\s+hair|teal\s+hair|emerald\s+hair)\b/, value: '#296b67', keyword: 'hairColor:teal' },
        { pattern: /\b(purple\s+hair|violet\s+hair)\b/, value: '#764896', keyword: 'hairColor:violet' },
        { pattern: /\b(black\s+hair|raven|ebony)\b/, value: '#282c3a', keyword: 'hairColor:obsidian' },
        { pattern: /\b(brown\s+hair|brunette|espresso)\b/, value: '#4b3328', keyword: 'hairColor:espresso' },
      ],
      matchedKeywords,
    ) ??
    (chosenPaletteId
      ? basePalette.colors[basePalette.slots.hairMid]
      : pickFrom(HAIR_COLOR_SWATCHES, rng).hex);

  // 8. Outfit color
  const outfitColor =
    matchFirst<string>(
      normalizedPrompt,
      [
        { pattern: /\b(white\s+coat|lab\s+coat|ivory)\b/, value: '#d2dae2', keyword: 'outfitColor:ivory' },
        { pattern: /\b(crimson|red)\b/, value: '#8f303c', keyword: 'outfitColor:crimson' },
        { pattern: /\b(emerald|green)\b/, value: '#2c705a', keyword: 'outfitColor:emerald' },
        { pattern: /\b(olive|khaki|mechanic)\b/, value: '#4c5f46', keyword: 'outfitColor:olive' },
        { pattern: /\b(cobalt|navy|blue|tactical|indigo)\b/, value: '#394c6e', keyword: 'outfitColor:slate' },
        { pattern: /\b(purple|violet|plum)\b/, value: '#593c74', keyword: 'outfitColor:plum' },
        { pattern: /\b(ochre|gold|amber)\b/, value: '#9e6c32', keyword: 'outfitColor:ochre' },
        { pattern: /\b(rust|orange)\b/, value: '#8d4832', keyword: 'outfitColor:rust' },
        { pattern: /\b(black|charcoal|noir)\b/, value: '#313644', keyword: 'outfitColor:charcoal' },
      ],
      matchedKeywords,
    ) ??
    (chosenPaletteId
      ? basePalette.colors[basePalette.slots.outfitMid]
      : pickFrom(OUTFIT_COLOR_SWATCHES, rng).hex);

  const layers: LayeredPortraitLayers = {
    bodyTone,
    eyes,
    hairStyle,
    hairColor,
    outfit,
    outfitColor,
    accessory,
  };

  const effectivePalette = resolveEffectivePalette(basePalette, layers);
  // Deterministic timestamp derived from seed so identical (prompt, seed, paletteId)
  // always produces deeply equal PixelPortraitConfig objects across repeated runs.
  const deterministicDate = new Date(Date.UTC(2026, 0, 1) + (seed % 86_400) * 1000).toISOString();

  const config: PixelPortraitConfig = {
    version: 1,
    paletteId: effectivePalette.id,
    palette: effectivePalette,
    layers,
    customSpriteDataUrl: null,
    meta: {
      source: 'prompt',
      prompt,
      seed,
      updatedAt: deterministicDate,
    },
  };

  return {
    config,
    matchedKeywords,
    seed,
  };
}
