import {
  getPaletteById,
  hydratePaletteFromColors,
  normalizeHexColor,
  resolveEffectivePalette,
  validatePalette,
} from './palettes.js';
import { utf8ByteLength } from './quantizer.js';
import type {
  LayeredPortraitLayers,
  LocalPortraitStoreV1,
  MirroredPixelPortrait,
  PixelPortraitConfig,
} from './types.js';
import {
  ACCESSORY_IDS,
  BODY_TONE_IDS,
  EYE_STYLE_IDS,
  HAIR_STYLE_IDS,
  MAX_MIRRORED_PNG_BYTES,
  OUTFIT_IDS,
  PORTRAIT_STORAGE_KEY,
  PORTRAIT_UPDATED_EVENT,
} from './types.js';

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
      return window.localStorage;
    }
  } catch {
    // Storage access may throw in restricted contexts
  }
  return null;
}

export function dispatchPortraitUpdated(agentId?: string): void {
  try {
    if (
      typeof window !== 'undefined' &&
      typeof window.dispatchEvent === 'function' &&
      typeof CustomEvent !== 'undefined'
    ) {
      window.dispatchEvent(
        new CustomEvent(PORTRAIT_UPDATED_EVENT, {
          detail: agentId ? { agentId } : undefined,
        }),
      );
    }
  } catch {
    // Ignore in non-DOM environments
  }
}

function sanitizeLayers(raw: unknown): LayeredPortraitLayers | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const bodyTone = BODY_TONE_IDS.includes(obj.bodyTone as LayeredPortraitLayers['bodyTone'])
    ? (obj.bodyTone as LayeredPortraitLayers['bodyTone'])
    : 'warm-peach';
  const eyes = EYE_STYLE_IDS.includes(obj.eyes as LayeredPortraitLayers['eyes'])
    ? (obj.eyes as LayeredPortraitLayers['eyes'])
    : 'determined';
  const hairStyle = HAIR_STYLE_IDS.includes(obj.hairStyle as LayeredPortraitLayers['hairStyle'])
    ? (obj.hairStyle as LayeredPortraitLayers['hairStyle'])
    : 'spiky';
  const outfit = OUTFIT_IDS.includes(obj.outfit as LayeredPortraitLayers['outfit'])
    ? (obj.outfit as LayeredPortraitLayers['outfit'])
    : 'mechanic-coveralls';
  const accessory = ACCESSORY_IDS.includes(obj.accessory as LayeredPortraitLayers['accessory'])
    ? (obj.accessory as LayeredPortraitLayers['accessory'])
    : 'none';

  return {
    bodyTone,
    eyes,
    hairStyle,
    hairColor: normalizeHexColor(typeof obj.hairColor === 'string' ? obj.hairColor : undefined, '#4b3328'),
    outfit,
    outfitColor: normalizeHexColor(typeof obj.outfitColor === 'string' ? obj.outfitColor : undefined, '#4c5f46'),
    accessory,
  };
}

export function sanitizePortraitConfig(raw: unknown): PixelPortraitConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) return null;
  const layers = sanitizeLayers(obj.layers);
  if (!layers) return null;

  const paletteId = typeof obj.paletteId === 'string' ? obj.paletteId : 'workshop-amber';
  const rawPalette = obj.palette as PixelPortraitConfig['palette'] | undefined;
  const palette =
    rawPalette && validatePalette(rawPalette).ok
      ? resolveEffectivePalette(rawPalette, layers)
      : resolveEffectivePalette(getPaletteById(paletteId), layers);

  const metaObj = (obj.meta && typeof obj.meta === 'object'
    ? obj.meta
    : {}) as Record<string, unknown>;
  const source =
    metaObj.source === 'preset' ||
    metaObj.source === 'seeded' ||
    metaObj.source === 'customizer' ||
    metaObj.source === 'prompt' ||
    metaObj.source === 'local-endpoint' ||
    metaObj.source === 'uploaded-image'
      ? metaObj.source
      : 'customizer';

  const customSpriteDataUrl =
    typeof obj.customSpriteDataUrl === 'string' && obj.customSpriteDataUrl.startsWith('data:image/')
      ? obj.customSpriteDataUrl
      : null;

  return {
    version: 1,
    paletteId: palette.id,
    palette,
    layers,
    customSpriteDataUrl,
    meta: {
      source,
      presetId: typeof metaObj.presetId === 'string' ? metaObj.presetId : undefined,
      prompt: typeof metaObj.prompt === 'string' ? metaObj.prompt : undefined,
      seed: typeof metaObj.seed === 'number' ? metaObj.seed : undefined,
      endpointUrl: typeof metaObj.endpointUrl === 'string' ? metaObj.endpointUrl : undefined,
      updatedAt: typeof metaObj.updatedAt === 'string' ? metaObj.updatedAt : new Date().toISOString(),
    },
  };
}

export function loadLocalPortraitStore(): LocalPortraitStoreV1 {
  const ls = getSafeLocalStorage();
  if (!ls) {
    return { version: 1, portraits: {} };
  }
  try {
    const rawText = ls.getItem(PORTRAIT_STORAGE_KEY);
    if (!rawText) return { version: 1, portraits: {} };
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    if (!parsed || parsed.version !== 1 || !parsed.portraits || typeof parsed.portraits !== 'object') {
      return { version: 1, portraits: {} };
    }
    const portraits: Record<string, PixelPortraitConfig> = {};
    for (const [agentId, entry] of Object.entries(parsed.portraits as Record<string, unknown>)) {
      const sanitized = sanitizePortraitConfig(entry);
      if (sanitized) portraits[agentId] = sanitized;
    }
    return { version: 1, portraits };
  } catch {
    return { version: 1, portraits: {} };
  }
}

export function getSavedAgentPortrait(agentId: string | undefined | null): PixelPortraitConfig | null {
  if (!agentId) return null;
  const store = loadLocalPortraitStore();
  return store.portraits[agentId] ?? null;
}

export function saveAgentPortrait(agentId: string, config: PixelPortraitConfig): PixelPortraitConfig {
  const sanitized = sanitizePortraitConfig(config) ?? config;
  const ls = getSafeLocalStorage();
  if (ls) {
    const store = loadLocalPortraitStore();
    store.portraits[agentId] = sanitized;
    try {
      ls.setItem(PORTRAIT_STORAGE_KEY, JSON.stringify(store));
    } catch {
      // Ignore quota failures; toolPolicy mirror still persists compact config
    }
  }
  dispatchPortraitUpdated(agentId);
  return sanitized;
}

export function deleteSavedAgentPortrait(agentId: string): void {
  const ls = getSafeLocalStorage();
  if (ls) {
    const store = loadLocalPortraitStore();
    if (agentId in store.portraits) {
      delete store.portraits[agentId];
      try {
        ls.setItem(PORTRAIT_STORAGE_KEY, JSON.stringify(store));
      } catch {
        // Ignore
      }
    }
  }
  dispatchPortraitUpdated(agentId);
}

/**
 * Builds the compact `MirroredPixelPortrait` payload stored in `agent.toolPolicy.pixelPortrait`.
 * Strictly enforces `utf8ByteLength(pngDataUrl) <= 16,384` bytes; oversized images are stripped
 * and flagged with `localOnlyLargeImage: true` so large images remain in `localStorage` only.
 */
export function buildMirroredPortraitPayload(
  config: PixelPortraitConfig,
  fallbackSnapshotPngDataUrl?: string | null,
): MirroredPixelPortrait {
  const effectivePalette = resolveEffectivePalette(config.palette, config.layers);
  const candidatePng =
    (typeof config.customSpriteDataUrl === 'string' && config.customSpriteDataUrl.length > 0
      ? config.customSpriteDataUrl
      : undefined) ??
    (typeof fallbackSnapshotPngDataUrl === 'string' && fallbackSnapshotPngDataUrl.length > 0
      ? fallbackSnapshotPngDataUrl
      : undefined);

  const mirrored: MirroredPixelPortrait = {
    version: 1,
    paletteId: effectivePalette.id,
    paletteColors: [...effectivePalette.colors],
    layers: { ...config.layers },
    meta: { ...config.meta },
  };

  if (candidatePng) {
    if (utf8ByteLength(candidatePng) <= MAX_MIRRORED_PNG_BYTES) {
      mirrored.pngDataUrl = candidatePng;
    } else {
      mirrored.localOnlyLargeImage = true;
    }
  }

  return mirrored;
}

/** Hydrates a `MirroredPixelPortrait` read from `agent.toolPolicy.pixelPortrait`. */
export function hydrateMirroredPortrait(raw: unknown): PixelPortraitConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) return null;

  const layers = sanitizeLayers(obj.layers);
  if (!layers) return null;

  const paletteId = typeof obj.paletteId === 'string' ? obj.paletteId : 'workshop-amber';
  const paletteColors = Array.isArray(obj.paletteColors)
    ? (obj.paletteColors as string[])
    : [];
  const palette = hydratePaletteFromColors(paletteId, paletteColors, layers);

  const metaObj = (obj.meta && typeof obj.meta === 'object'
    ? obj.meta
    : {}) as Record<string, unknown>;
  const source =
    metaObj.source === 'preset' ||
    metaObj.source === 'seeded' ||
    metaObj.source === 'customizer' ||
    metaObj.source === 'prompt' ||
    metaObj.source === 'local-endpoint' ||
    metaObj.source === 'uploaded-image'
      ? metaObj.source
      : 'customizer';

  const isCustomRasterSource = source === 'uploaded-image' || source === 'local-endpoint';
  const customSpriteDataUrl =
    isCustomRasterSource &&
    typeof obj.pngDataUrl === 'string' &&
    obj.pngDataUrl.startsWith('data:image/')
      ? obj.pngDataUrl
      : null;

  return {
    version: 1,
    paletteId: palette.id,
    palette,
    layers,
    customSpriteDataUrl,
    meta: {
      source,
      presetId: typeof metaObj.presetId === 'string' ? metaObj.presetId : undefined,
      prompt: typeof metaObj.prompt === 'string' ? metaObj.prompt : undefined,
      seed: typeof metaObj.seed === 'number' ? metaObj.seed : undefined,
      endpointUrl: typeof metaObj.endpointUrl === 'string' ? metaObj.endpointUrl : undefined,
      updatedAt: typeof metaObj.updatedAt === 'string' ? metaObj.updatedAt : new Date().toISOString(),
    },
  };
}
