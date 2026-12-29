import type {
  AgentActivityPhase,
  AgentPortrait3dConfig,
  AgentRecord,
  AgentStatus,
  Portrait3dModelId,
  Portrait3dState,
} from '@command-center/shared';
import {
  AgentPortrait3dConfigSchema,
  PORTRAIT_3D_MODEL_IDS,
  PORTRAIT_3D_STATES,
  Portrait3dModelIdSchema,
  Portrait3dStateSchema,
  isAgentActivityTypingPhase,
  resolveAgentPortraitState,
} from '@command-center/shared';

export {
  AgentPortrait3dConfigSchema,
  PORTRAIT_3D_MODEL_IDS,
  PORTRAIT_3D_STATES,
  Portrait3dModelIdSchema,
  Portrait3dStateSchema,
  isAgentActivityTypingPhase,
  resolveAgentPortraitState,
};

export type {
  AgentActivityPhase,
  AgentPortrait3dConfig,
  AgentStatus,
  Portrait3dModelId,
  Portrait3dState,
};

export type Portrait3dMotionMode = 'full' | 'subtle' | 'static';

export type Portrait3dAgentLike = Partial<
  Pick<AgentRecord, 'id' | 'slug' | 'name' | 'role' | 'status' | 'toolPolicy'>
>;

export interface Portrait3dModelAssets {
  idleUrl: string;
  blinkUrl: string;
  workingUrl: string;
  waitingUrl: string;
  depthNormalUrl: string;
  typingAUrl: string;
  typingBUrl: string;
  typingDepthNormalUrl: string;
}

export interface Portrait3dModelMeta {
  id: Portrait3dModelId;
  label: string;
  archetype: string;
  accentHex: string;
  description: string;
  assets: Portrait3dModelAssets;
  /** Optional normalized [minX, maxX] horizontal bounds of the keyboard keybed in typing frames (default [0.12, 0.88]). */
  typingKeyboardRange?: readonly [number, number];
  defaultForSlugs: readonly string[];
}

export interface Portrait3dSlotOptions {
  canvas: HTMLCanvasElement;
  modelId: Portrait3dModelId;
  state: Portrait3dState;
  typing?: boolean;
  offline?: boolean;
  freeze?: boolean;
  orbitYaw?: number;
  orbitPitch?: number;
}
