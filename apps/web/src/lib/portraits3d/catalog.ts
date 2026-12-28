import vanguardIdleUrl from '../../assets/portraits3d/vanguard-architect/idle.webp';
import vanguardBlinkUrl from '../../assets/portraits3d/vanguard-architect/blink.webp';
import vanguardWorkingUrl from '../../assets/portraits3d/vanguard-architect/working.webp';
import vanguardWaitingUrl from '../../assets/portraits3d/vanguard-architect/waiting.webp';
import vanguardDepthNormalUrl from '../../assets/portraits3d/vanguard-architect/depth_normal.webp';

import atelierIdleUrl from '../../assets/portraits3d/atelier-strategist/idle.webp';
import atelierBlinkUrl from '../../assets/portraits3d/atelier-strategist/blink.webp';
import atelierWorkingUrl from '../../assets/portraits3d/atelier-strategist/working.webp';
import atelierWaitingUrl from '../../assets/portraits3d/atelier-strategist/waiting.webp';
import atelierDepthNormalUrl from '../../assets/portraits3d/atelier-strategist/depth_normal.webp';

import biolabIdleUrl from '../../assets/portraits3d/biolab-analyst/idle.webp';
import biolabBlinkUrl from '../../assets/portraits3d/biolab-analyst/blink.webp';
import biolabWorkingUrl from '../../assets/portraits3d/biolab-analyst/working.webp';
import biolabWaitingUrl from '../../assets/portraits3d/biolab-analyst/waiting.webp';
import biolabDepthNormalUrl from '../../assets/portraits3d/biolab-analyst/depth_normal.webp';

import cyberIdleUrl from '../../assets/portraits3d/cyber-sentinel/idle.webp';
import cyberBlinkUrl from '../../assets/portraits3d/cyber-sentinel/blink.webp';
import cyberWorkingUrl from '../../assets/portraits3d/cyber-sentinel/working.webp';
import cyberWaitingUrl from '../../assets/portraits3d/cyber-sentinel/waiting.webp';
import cyberDepthNormalUrl from '../../assets/portraits3d/cyber-sentinel/depth_normal.webp';

import novaIdleUrl from '../../assets/portraits3d/nova-engineer/idle.webp';
import novaBlinkUrl from '../../assets/portraits3d/nova-engineer/blink.webp';
import novaWorkingUrl from '../../assets/portraits3d/nova-engineer/working.webp';
import novaWaitingUrl from '../../assets/portraits3d/nova-engineer/waiting.webp';
import novaDepthNormalUrl from '../../assets/portraits3d/nova-engineer/depth_normal.webp';

import aegisIdleUrl from '../../assets/portraits3d/aegis-synth/idle.webp';
import aegisBlinkUrl from '../../assets/portraits3d/aegis-synth/blink.webp';
import aegisWorkingUrl from '../../assets/portraits3d/aegis-synth/working.webp';
import aegisWaitingUrl from '../../assets/portraits3d/aegis-synth/waiting.webp';
import aegisDepthNormalUrl from '../../assets/portraits3d/aegis-synth/depth_normal.webp';

import {
  getSavedAgentPortrait3d,
  hydrateMirroredPortrait3d,
} from './storage.js';
import {
  PORTRAIT_3D_MODEL_IDS,
  type Portrait3dAgentLike,
  type Portrait3dModelId,
  type Portrait3dModelMeta,
} from './types.js';

export const PORTRAIT_3D_CATALOG: readonly Portrait3dModelMeta[] = [
  {
    id: 'vanguard-architect',
    label: 'Vanguard Architect',
    archetype: 'Systems Architect',
    accentHex: '#38bdf8',
    description:
      'Matte charcoal technical mock-neck with brushed titanium single-ear comms for systems engineering and builds.',
    assets: {
      idleUrl: vanguardIdleUrl,
      blinkUrl: vanguardBlinkUrl,
      workingUrl: vanguardWorkingUrl,
      waitingUrl: vanguardWaitingUrl,
      depthNormalUrl: vanguardDepthNormalUrl,
    },
    defaultForSlugs: ['engineer', 'builder', 'architect'],
  },
  {
    id: 'atelier-strategist',
    label: 'Atelier Strategist',
    archetype: 'Operations Commander',
    accentHex: '#60a5fa',
    description:
      'Tailored navy blazer over crisp ivory collar with fine brushed-titanium eyeglasses for operations and strategy.',
    assets: {
      idleUrl: atelierIdleUrl,
      blinkUrl: atelierBlinkUrl,
      workingUrl: atelierWorkingUrl,
      waitingUrl: atelierWaitingUrl,
      depthNormalUrl: atelierDepthNormalUrl,
    },
    defaultForSlugs: ['coordinator', 'commander'],
  },
  {
    id: 'biolab-analyst',
    label: 'Biolab Analyst',
    archetype: 'Research Analyst',
    accentHex: '#34d399',
    description:
      'Structured off-white lab coat over dark graphite ribbed turtleneck for deep research and synthesis.',
    assets: {
      idleUrl: biolabIdleUrl,
      blinkUrl: biolabBlinkUrl,
      workingUrl: biolabWorkingUrl,
      waitingUrl: biolabWaitingUrl,
      depthNormalUrl: biolabDepthNormalUrl,
    },
    defaultForSlugs: ['researcher', 'analyst'],
  },
  {
    id: 'cyber-sentinel',
    label: 'Cyber Sentinel',
    archetype: 'Security Sentinel',
    accentHex: '#818cf8',
    description:
      'Heavy ballistic-weave high-collar tactical jacket with anodized titanium clasps for security and defense.',
    assets: {
      idleUrl: cyberIdleUrl,
      blinkUrl: cyberBlinkUrl,
      workingUrl: cyberWorkingUrl,
      waitingUrl: cyberWaitingUrl,
      depthNormalUrl: cyberDepthNormalUrl,
    },
    defaultForSlugs: ['security', 'sentinel'],
  },
  {
    id: 'nova-engineer',
    label: 'Nova Engineer',
    archetype: 'Autonomous Systems',
    accentHex: '#a3e635',
    description:
      'Olive-charcoal utility studio jacket with matte-carbon neckband headphones for robotics and automation.',
    assets: {
      idleUrl: novaIdleUrl,
      blinkUrl: novaBlinkUrl,
      workingUrl: novaWorkingUrl,
      waitingUrl: novaWaitingUrl,
      depthNormalUrl: novaDepthNormalUrl,
    },
    defaultForSlugs: ['robotics', 'nova', 'devops'],
  },
  {
    id: 'aegis-synth',
    label: 'Aegis Synth',
    archetype: 'Humanoid AI Core',
    accentHex: '#fbbf24',
    description:
      'Translucent synthetic skin with hairline porcelain-titanium seams and warm amber eyes in obsidian armor.',
    assets: {
      idleUrl: aegisIdleUrl,
      blinkUrl: aegisBlinkUrl,
      workingUrl: aegisWorkingUrl,
      waitingUrl: aegisWaitingUrl,
      depthNormalUrl: aegisDepthNormalUrl,
    },
    defaultForSlugs: ['synth', 'aegis'],
  },
] as const;

const MODEL_META_MAP = new Map<Portrait3dModelId, Portrait3dModelMeta>(
  PORTRAIT_3D_CATALOG.map((meta) => [meta.id, meta]),
);

export function getPortrait3dModelMeta(
  modelId?: Portrait3dModelId | string | null,
): Portrait3dModelMeta {
  if (modelId && MODEL_META_MAP.has(modelId as Portrait3dModelId)) {
    return MODEL_META_MAP.get(modelId as Portrait3dModelId)!;
  }
  return PORTRAIT_3D_CATALOG[0];
}

function hashAgentIdentity(seedKey: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seedKey.length; i += 1) {
    hash ^= seedKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Resolves an agent's 3D portrait model ID using strict 4-step precedence:
 * 1. `localStorage['cc_agent_portraits_3d_v1'].portraits[agent.id]`
 * 2. `agent.toolPolicy?.portrait3d`
 * 3. Built-in defaults by slug/name across `PORTRAIT_3D_CATALOG`
 * 4. Deterministic hash over `${agent.id}:${agent.slug}:${agent.name}` across `PORTRAIT_3D_MODEL_IDS`.
 */
export function resolveAgentPortrait3dModelId(
  agent?: Portrait3dAgentLike | null,
): Portrait3dModelId {
  if (!agent) {
    return PORTRAIT_3D_MODEL_IDS[0];
  }

  // 1. Local browser storage override
  const savedLocal = getSavedAgentPortrait3d(agent.id);
  if (savedLocal) {
    return savedLocal.modelId;
  }

  // 2. Daemon-mirrored toolPolicy.portrait3d (legacy toolPolicy.pixelPortrait ignored)
  const toolPolicy = agent.toolPolicy;
  if (toolPolicy && typeof toolPolicy === 'object') {
    const mirrored = hydrateMirroredPortrait3d(
      (toolPolicy as Record<string, unknown>).portrait3d,
    );
    if (mirrored) {
      return mirrored.modelId;
    }
  }

  // 3. Built-in defaults by slug / name
  const identityText = `${agent.slug ?? ''} ${agent.name ?? ''}`.toLowerCase();
  for (const meta of PORTRAIT_3D_CATALOG) {
    for (const token of meta.defaultForSlugs) {
      if (identityText.includes(token)) {
        return meta.id;
      }
    }
  }

  // 4. Deterministic hash across PORTRAIT_3D_MODEL_IDS
  const hashKey = `${agent.id ?? ''}:${agent.slug ?? ''}:${agent.name ?? ''}`;
  const index = hashAgentIdentity(hashKey) % PORTRAIT_3D_MODEL_IDS.length;
  return PORTRAIT_3D_MODEL_IDS[index];
}
