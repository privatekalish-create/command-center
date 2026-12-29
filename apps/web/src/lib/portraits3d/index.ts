export {
  AgentPortrait3dConfigSchema,
  PORTRAIT_3D_MODEL_IDS,
  PORTRAIT_3D_STATES,
  Portrait3dModelIdSchema,
  Portrait3dStateSchema,
  isAgentActivityTypingPhase,
  resolveAgentPortraitState,
  type AgentActivityPhase,
  type AgentPortrait3dConfig,
  type AgentStatus,
  type Portrait3dAgentLike,
  type Portrait3dModelId,
  type Portrait3dModelMeta,
  type Portrait3dMotionMode,
  type Portrait3dSlotOptions,
  type Portrait3dState,
} from './types.js';

export {
  PORTRAIT_3D_CATALOG,
  getPortrait3dModelMeta,
  resolveAgentPortrait3dModelId,
} from './catalog.js';

export {
  PORTRAIT_3D_STORAGE_KEY,
  PORTRAIT_3D_UPDATED_EVENT,
  buildMirroredPortrait3dPayload,
  deleteSavedAgentPortrait3d,
  dispatchPortrait3dUpdated,
  getSavedAgentPortrait3d,
  hydrateMirroredPortrait3d,
  isPortrait3dModelId,
  loadLocalPortrait3dStore,
  sanitizePortrait3dConfig,
  saveAgentPortrait3d,
  type LocalPortrait3dStoreV1,
} from './storage.js';

export {
  Portrait3dRenderer,
  getEffectivePortrait3dMotionMode,
  portrait3dRenderer,
} from './renderer.js';
