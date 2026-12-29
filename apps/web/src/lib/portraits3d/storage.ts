import {
  PORTRAIT_3D_MODEL_IDS,
  type AgentPortrait3dConfig,
  type Portrait3dModelId,
} from './types.js';

export const PORTRAIT_3D_STORAGE_KEY = 'cc_agent_portraits_3d_v1' as const;
export const PORTRAIT_3D_UPDATED_EVENT = 'cc-portrait-3d-updated' as const;

export interface LocalPortrait3dStoreV1 {
  version: 1;
  portraits: Record<string, AgentPortrait3dConfig>;
}

const MODEL_ID_SET = new Set<string>(PORTRAIT_3D_MODEL_IDS);

export function isPortrait3dModelId(value: unknown): value is Portrait3dModelId {
  return typeof value === 'string' && MODEL_ID_SET.has(value);
}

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

export function dispatchPortrait3dUpdated(agentId?: string): void {
  try {
    if (
      typeof window !== 'undefined' &&
      typeof window.dispatchEvent === 'function' &&
      typeof CustomEvent !== 'undefined'
    ) {
      window.dispatchEvent(
        new CustomEvent(PORTRAIT_3D_UPDATED_EVENT, {
          detail: agentId ? { agentId } : undefined,
        }),
      );
    }
  } catch {
    // Ignore in non-DOM environments
  }
}

export function sanitizePortrait3dConfig(raw: unknown): AgentPortrait3dConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== undefined && obj.version !== 1) return null;
  if (!isPortrait3dModelId(obj.modelId)) return null;

  return {
    version: 1,
    modelId: obj.modelId,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : undefined,
  };
}

export function loadLocalPortrait3dStore(): LocalPortrait3dStoreV1 {
  const ls = getSafeLocalStorage();
  if (!ls) {
    return { version: 1, portraits: {} };
  }
  try {
    const rawText = ls.getItem(PORTRAIT_3D_STORAGE_KEY);
    if (!rawText) return { version: 1, portraits: {} };
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    if (
      !parsed ||
      parsed.version !== 1 ||
      !parsed.portraits ||
      typeof parsed.portraits !== 'object'
    ) {
      return { version: 1, portraits: {} };
    }
    const portraits: Record<string, AgentPortrait3dConfig> = {};
    for (const [agentId, entry] of Object.entries(
      parsed.portraits as Record<string, unknown>,
    )) {
      const sanitized = sanitizePortrait3dConfig(entry);
      if (sanitized) portraits[agentId] = sanitized;
    }
    return { version: 1, portraits };
  } catch {
    return { version: 1, portraits: {} };
  }
}

export function getSavedAgentPortrait3d(
  agentId: string | undefined | null,
): AgentPortrait3dConfig | null {
  if (!agentId) return null;
  const store = loadLocalPortrait3dStore();
  return store.portraits[agentId] ?? null;
}

export function saveAgentPortrait3d(
  agentId: string,
  modelIdOrConfig: Portrait3dModelId | AgentPortrait3dConfig,
): AgentPortrait3dConfig {
  const config: AgentPortrait3dConfig =
    typeof modelIdOrConfig === 'string'
      ? {
          version: 1,
          modelId: isPortrait3dModelId(modelIdOrConfig)
            ? modelIdOrConfig
            : PORTRAIT_3D_MODEL_IDS[0],
          updatedAt: new Date().toISOString(),
        }
      : sanitizePortrait3dConfig({
          ...modelIdOrConfig,
          updatedAt: modelIdOrConfig.updatedAt ?? new Date().toISOString(),
        }) ?? {
          version: 1,
          modelId: PORTRAIT_3D_MODEL_IDS[0],
          updatedAt: new Date().toISOString(),
        };

  const ls = getSafeLocalStorage();
  if (ls) {
    const store = loadLocalPortrait3dStore();
    store.portraits[agentId] = config;
    try {
      ls.setItem(PORTRAIT_3D_STORAGE_KEY, JSON.stringify(store));
    } catch {
      // Ignore quota failures; toolPolicy mirror still persists compact config
    }
  }
  dispatchPortrait3dUpdated(agentId);
  return config;
}

export function deleteSavedAgentPortrait3d(agentId: string): void {
  const ls = getSafeLocalStorage();
  if (ls) {
    const store = loadLocalPortrait3dStore();
    if (agentId in store.portraits) {
      delete store.portraits[agentId];
      try {
        ls.setItem(PORTRAIT_3D_STORAGE_KEY, JSON.stringify(store));
      } catch {
        // Ignore
      }
    }
  }
  dispatchPortrait3dUpdated(agentId);
}

export function buildMirroredPortrait3dPayload(
  modelIdOrConfig: Portrait3dModelId | AgentPortrait3dConfig,
): AgentPortrait3dConfig {
  if (typeof modelIdOrConfig === 'string') {
    return {
      version: 1,
      modelId: isPortrait3dModelId(modelIdOrConfig)
        ? modelIdOrConfig
        : PORTRAIT_3D_MODEL_IDS[0],
      updatedAt: new Date().toISOString(),
    };
  }
  const sanitized = sanitizePortrait3dConfig(modelIdOrConfig);
  return (
    sanitized ?? {
      version: 1,
      modelId: PORTRAIT_3D_MODEL_IDS[0],
      updatedAt: new Date().toISOString(),
    }
  );
}

export function hydrateMirroredPortrait3d(
  raw: unknown,
): AgentPortrait3dConfig | null {
  return sanitizePortrait3dConfig(raw);
}
