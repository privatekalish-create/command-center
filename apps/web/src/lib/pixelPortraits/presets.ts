import { getPaletteById, resolveEffectivePalette } from './palettes.js';
import { generatePortraitFromPrompt } from './promptGenerator.js';
import { getSavedAgentPortrait, hydrateMirroredPortrait } from './storage.js';
import type { LayeredPortraitLayers, PixelPortraitConfig, PortraitAgentLike } from './types.js';

function makePreset(
  presetId: string,
  paletteId: string,
  layers: LayeredPortraitLayers,
): PixelPortraitConfig {
  const palette = resolveEffectivePalette(getPaletteById(paletteId), layers);
  return {
    version: 1,
    paletteId: palette.id,
    palette,
    layers,
    customSpriteDataUrl: null,
    meta: {
      source: 'preset',
      presetId,
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  };
}

/** Sample default portrait for Engineer: goggled mechanic with warm workshop amber palette. */
export const ENGINEER_GOGGLED_MECHANIC_PRESET: PixelPortraitConfig = makePreset(
  'engineer-goggled-mechanic',
  'workshop-amber',
  {
    bodyTone: 'warm-peach',
    eyes: 'determined',
    hairStyle: 'spiky',
    hairColor: '#4b3328',
    outfit: 'mechanic-coveralls',
    outfitColor: '#4c5f46',
    accessory: 'brass-goggles',
  },
);

/** Signature default portrait for Coordinator: tactical commander with comms headset. */
export const COORDINATOR_COMMANDER_PRESET: PixelPortraitConfig = makePreset(
  'coordinator-tactical-commander',
  'tactical-indigo',
  {
    bodyTone: 'olive',
    eyes: 'sharp',
    hairStyle: 'parted',
    hairColor: '#9aa8c2',
    outfit: 'tactical-coat',
    outfitColor: '#394c6e',
    accessory: 'headset-mic',
  },
);

/** Signature default portrait for Researcher: local archivist in lab coat with round glasses. */
export const RESEARCHER_ARCHIVIST_PRESET: PixelPortraitConfig = makePreset(
  'researcher-local-archivist',
  'scholar-emerald',
  {
    bodyTone: 'amber-tan',
    eyes: 'bright',
    hairStyle: 'bob',
    hairColor: '#296b67',
    outfit: 'lab-coat',
    outfitColor: '#d2dae2',
    accessory: 'round-glasses',
  },
);

export function getSignaturePresetForAgent(
  agent: Pick<PortraitAgentLike, 'slug' | 'name'> | null | undefined,
): PixelPortraitConfig | null {
  if (!agent) return null;
  const slug = (agent.slug ?? '').trim().toLowerCase();
  const name = (agent.name ?? '').trim().toLowerCase();

  if (slug === 'engineer' || name === 'engineer') {
    return ENGINEER_GOGGLED_MECHANIC_PRESET;
  }
  if (slug === 'coordinator' || name === 'coordinator') {
    return COORDINATOR_COMMANDER_PRESET;
  }
  if (slug === 'researcher' || name === 'researcher') {
    return RESEARCHER_ARCHIVIST_PRESET;
  }
  return null;
}

export function createSeededPortraitForAgent(
  agent: Partial<Pick<PortraitAgentLike, 'id' | 'slug' | 'name' | 'role' | 'icon'>> | null | undefined,
): PixelPortraitConfig {
  const id = agent?.id ?? '';
  const slug = agent?.slug ?? '';
  const name = agent?.name ?? '';
  const role = agent?.role ?? '';
  const icon = agent?.icon ?? '';
  const seedKey = `${id}:${slug}:${name}:${role}:${icon}`;

  const result = generatePortraitFromPrompt({
    prompt: `${name} ${role}`.trim(),
    seed: seedKey,
  });

  return {
    ...result.config,
    meta: {
      source: 'seeded',
      seed: result.seed,
      updatedAt: result.config.meta.updatedAt,
    },
  };
}

/**
 * Resolves the effective pixel portrait for an agent using the canonical precedence:
 * 1. `localStorage['cc_agent_portraits_v1'].portraits[agent.id]`
 * 2. `agent.toolPolicy?.pixelPortrait`
 * 3. Signature preset (`engineer`, `coordinator`, `researcher`)
 * 4. Deterministic seeded portrait from `${agent.id}:${agent.slug}:${agent.name}:${agent.role}:${agent.icon}`
 */
export function resolveAgentPortrait(
  agent: Partial<PortraitAgentLike> | null | undefined,
): PixelPortraitConfig {
  if (agent?.id) {
    const saved = getSavedAgentPortrait(agent.id);
    if (saved) return saved;
  }

  const rawMirrored =
    agent?.toolPolicy && typeof agent.toolPolicy === 'object'
      ? (agent.toolPolicy as Record<string, unknown>).pixelPortrait
      : undefined;
  const mirrored = hydrateMirroredPortrait(rawMirrored);
  if (mirrored) return mirrored;

  const preset = getSignaturePresetForAgent(
    agent ? { slug: agent.slug ?? '', name: agent.name ?? '' } : null,
  );
  if (preset) return preset;

  return createSeededPortraitForAgent(agent);
}
