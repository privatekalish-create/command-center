import type { AgentRecord } from '@command-center/shared';

/** Native pixel grid dimensions for all SNES/GBA tactical RPG bust portraits. */
export const PORTRAIT_NATIVE_SIZE = 48 as const;

/** Minimum and maximum allowed colors in a 16-bit portrait palette. */
export const PORTRAIT_MIN_COLORS = 16 as const;
export const PORTRAIT_MAX_COLORS = 32 as const;

/** localStorage key for per-agent portrait configurations. */
export const PORTRAIT_STORAGE_KEY = 'cc_agent_portraits_v1' as const;

/** Custom browser event dispatched whenever an agent portrait is saved or cleared locally. */
export const PORTRAIT_UPDATED_EVENT = 'cc-portrait-updated' as const;

/** Maximum UTF-8 byte length allowed for `pngDataUrl` mirrored inside `agent.toolPolicy.pixelPortrait`. */
export const MAX_MIRRORED_PNG_BYTES = 16 * 1024; // 16,384 bytes

/** Supported runtime animation states mapped from agent execution status. */
export const PORTRAIT_STATES = ['idle', 'working', 'waiting', 'error'] as const;
export type PortraitState = (typeof PORTRAIT_STATES)[number];

/** Number of animation frames generated for each state. */
export const PORTRAIT_FRAMES_PER_STATE = 4 as const;

export type PortraitMotionMode = 'full' | 'subtle' | 'static';

/** Per-state animation frame interval (ms) so idle stays calm while working types crisply. */
export const PORTRAIT_STATE_TICK_MS: Record<
  PortraitState,
  { full: number; subtle: number }
> = {
  idle: { full: 1500, subtle: 1600 },
  working: { full: 200, subtle: 220 },
  waiting: { full: 450, subtle: 650 },
  error: { full: 350, subtle: 550 },
};

export function getPortraitTickIntervalMs(
  state: PortraitState,
  motionMode: PortraitMotionMode,
): number | null {
  if (motionMode === 'static') return null;
  return PORTRAIT_STATE_TICK_MS[state][motionMode];
}

/**
 * Structured 16-bit SNES/GBA portrait palette containing 16..32 hex colors.
 * Commented role slots map abstract layer tone indices (0..15+) onto crisp ramps
 * anchored by a shared dark outline color for chunky 1px RPG bust silhouettes.
 */
export interface PixelPalette {
  id: string;
  label: string;
  /** 16 to 32 `#rrggbb` colors; index 0 is dark outline, remaining indices cover ramps. */
  colors: readonly string[]; // invariant: 16 <= colors.length <= 32
  /** Semantic color slot indices into `colors` for layer shading. */
  slots: {
    outline: number; // chunky 1px border (#0c0d14 etc.)
    bgDark: number; // subtle bust backdrop fill
    bgRim: number; // backdrop rim / RPG frame highlight
    skinShadow: number;
    skinMid: number;
    skinLight: number;
    hairShadow: number;
    hairMid: number;
    hairLight: number;
    outfitShadow: number;
    outfitMid: number;
    outfitLight: number;
    accentDark: number;
    accentBright: number;
    eyeWhite: number;
    eyeIris: number;
  };
}

export const BODY_TONE_IDS = [
  'porcelain',
  'warm-peach',
  'olive',
  'amber-tan',
  'chestnut',
  'deep-espresso',
  'synth-steel',
  'pale-mint',
] as const;
export type BodyToneId = (typeof BODY_TONE_IDS)[number];

export const EYE_STYLE_IDS = [
  'determined',
  'calm',
  'bright',
  'sharp',
  'visor-slit',
  'cyber-mono',
] as const;
export type EyeStyleId = (typeof EYE_STYLE_IDS)[number];

export const HAIR_STYLE_IDS = [
  'spiky',
  'parted',
  'bob',
  'cropped',
  'ponytail',
  'mohawk',
  'wavy',
  'hooded-shaved',
] as const;
export type HairStyleId = (typeof HAIR_STYLE_IDS)[number];

export const OUTFIT_IDS = [
  'mechanic-coveralls',
  'tactical-coat',
  'lab-coat',
  'hooded-cloak',
  'field-blazer',
  'cyber-armor',
  'knit-turtleneck',
] as const;
export type OutfitId = (typeof OUTFIT_IDS)[number];

export const ACCESSORY_IDS = [
  'none',
  'brass-goggles',
  'headset-mic',
  'round-glasses',
  'tactical-visor',
  'beret',
  'knit-beanie',
  'antenna-crest',
  'workshop-scarf',
] as const;
export type AccessoryId = (typeof ACCESSORY_IDS)[number];

/**
 * Declarative layered character configuration.
 * Every field maps deterministically to 48x48 pixel layer templates and color ramps.
 */
export interface LayeredPortraitLayers {
  bodyTone: BodyToneId;
  eyes: EyeStyleId;
  hairStyle: HairStyleId;
  hairColor: string; // hex `#rrggbb` (auto-shaded into shadow/mid/light inside effective palette)
  outfit: OutfitId;
  outfitColor: string; // hex `#rrggbb` (auto-shaded into shadow/mid/light inside effective palette)
  accessory: AccessoryId;
}

export interface PortraitGenerationMeta {
  source: 'preset' | 'seeded' | 'customizer' | 'prompt' | 'local-endpoint' | 'uploaded-image';
  presetId?: string;
  prompt?: string;
  seed?: number;
  endpointUrl?: string;
  updatedAt: string;
}

export interface PixelPortraitConfig {
  version: 1;
  paletteId: string;
  /** Effective 16..32 color palette used to render and quantize. */
  palette: PixelPalette;
  layers: LayeredPortraitLayers;
  /**
   * Optional 48x48 quantized PNG data URL (from upload or local endpoint).
   * Cleared when editing layers or clicking Randomize/Regenerate.
   */
  customSpriteDataUrl?: string | null;
  meta: PortraitGenerationMeta;
}

/** Stored in localStorage under `cc_agent_portraits_v1`. */
export interface LocalPortraitStoreV1 {
  version: 1;
  portraits: Record<string, PixelPortraitConfig>; // keyed by agent.id
}

/**
 * Compact payload mirrored inside `agent.toolPolicy.pixelPortrait` via existing `api.updateAgent`.
 * `pngDataUrl` (when included for uploaded/local-endpoint sprites or snapshots) is strictly capped at <= 16,384 bytes.
 */
export interface MirroredPixelPortrait {
  version: 1;
  paletteId: string;
  /** Compact array of 16..32 `#rrggbb` colors. */
  paletteColors: string[];
  layers: LayeredPortraitLayers;
  /** Quantized 48x48 PNG data URL, strictly <= 16,384 UTF-8 bytes (omitted if oversized). */
  pngDataUrl?: string;
  /** True if a larger custom image exists only in local browser storage. */
  localOnlyLargeImage?: boolean;
  meta: PortraitGenerationMeta;
}

export interface ComposedPortraitFrame {
  width: 48;
  height: 48;
  /** RGBA byte buffer of length 48 * 48 * 4 = 9216. */
  rgba: Uint8ClampedArray;
}

export type ComposedPortraitSheet = Record<PortraitState, ComposedPortraitFrame[]>; // 4 frames per state

export interface GeneratePortraitInput {
  prompt: string;
  seed?: string | number;
  paletteId?: string;
}

export interface GeneratedPortraitResult {
  config: PixelPortraitConfig;
  matchedKeywords: string[];
  seed: number;
}

export interface QuantizeOptions {
  targetSize?: number; // default 48
  palette: PixelPalette;
  alphaThreshold?: number; // default 128
  addOutline?: boolean; // optional 1px outline around opaque silhouette
}

export type LocalImageEndpointKind = 'openai_images' | 'a1111_txt2img';

export interface LocalImageGenRequest {
  endpointUrl: string;
  kind: LocalImageEndpointKind;
  prompt: string;
  seed?: number;
  model?: string;
  timeoutMs?: number; // default 30_000
}

/** Minimal agent slice required to resolve or seed a portrait. */
export type PortraitAgentLike = Pick<
  AgentRecord,
  'id' | 'slug' | 'name' | 'role' | 'icon' | 'toolPolicy'
>;
