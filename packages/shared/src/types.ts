import { z } from 'zod';
import {
  TaughtSkillStepSchema,
  TaughtSkillTargetKindSchema,
  type TaughtSkillWorkflow,
} from './taughtSkill.js';

export * from './approvalPolicy.js';
export * from './taughtSkill.js';

/**
 * Zod v4's `.partial()` wraps each field in `z.optional(...)`, which still runs
 * `.default()` / `.prefault()` when a key is omitted. For PATCH/merge schemas we
 * unwrap defaults/prefaults/optionals (including inside `z.preprocess` pipes)
 * before making each field optional so omitted keys stay `undefined`.
 */
function stripSchemaDefaults(schema: z.ZodTypeAny): z.ZodTypeAny {
  if (
    schema instanceof z.ZodDefault ||
    schema instanceof z.ZodPrefault ||
    schema instanceof z.ZodOptional
  ) {
    return stripSchemaDefaults(schema.unwrap() as z.ZodTypeAny);
  }
  if (schema instanceof z.ZodPipe) {
    const inSchema = schema.def.in as z.ZodTypeAny;
    const outSchema = schema.def.out as z.ZodTypeAny;
    return inSchema.pipe(stripSchemaDefaults(outSchema));
  }
  return schema;
}

function partialWithoutDefaults<T extends z.ZodRawShape>(
  schema: z.ZodObject<T>,
): z.ZodObject<{ [K in keyof T]: z.ZodOptional<z.ZodType<z.output<T[K]>>> }> {
  const nextShape: Record<string, z.ZodTypeAny> = {};
  for (const [key, field] of Object.entries(schema.shape)) {
    nextShape[key] = stripSchemaDefaults(field as z.ZodTypeAny).optional();
  }
  return z.object(nextShape) as unknown as z.ZodObject<{
    [K in keyof T]: z.ZodOptional<z.ZodType<z.output<T[K]>>>;
  }>;
}

// ============================================================================
// Providers
// ============================================================================

export const ProviderKindSchema = z.enum([
  'google_acp',
  'gemini_api',
  'claude_cli',
  'anthropic_api',
  'codex_cli',
  'openai_api',
  'grok_cli',
  'xai_api',
  'fireworks_api',
  'openrouter_api',
  'opencode',
  'opencode_cli',
  'openai_compat',
]);
export type ProviderKind = z.infer<typeof ProviderKindSchema>;

export const ProviderFamilySchema = z.enum([
  'google',
  'claude',
  'chatgpt',
  'grok',
  'fireworks',
  'openrouter',
  'local',
]);
export type ProviderFamily = z.infer<typeof ProviderFamilySchema>;

export const HealthStatusSchema = z.enum([
  'unknown',
  'healthy',
  'degraded',
  'offline',
  'not_configured',
  'auth_expired',
  'rate_limited',
]);
export type HealthStatus = z.infer<typeof HealthStatusSchema>;

export const ReasoningEffortSchema = z.enum([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;

export function formatReasoningEffortLabel(effort: ReasoningEffort): string {
  switch (effort) {
    case 'none':
      return 'None (Off)';
    case 'minimal':
      return 'Minimal';
    case 'low':
      return 'Low';
    case 'medium':
      return 'Medium';
    case 'high':
      return 'High';
    case 'xhigh':
      return 'XHigh';
    case 'max':
      return 'Max';
  }
}

export const ModelPricingTierSchema = z.enum(['free', 'paid']);
export type ModelPricingTier = z.infer<typeof ModelPricingTierSchema>;

export interface ModelCatalogEntry {
  id: string;
  label: string;
  contextWindow: number;
  supportsVision: boolean;
  supportsTools: boolean;
  supportsReasoningEffort: boolean;
  reasoningLevels?: ReasoningEffort[];
  isCustom?: boolean;
  isFree?: boolean;
  pricingTier?: ModelPricingTier;
}

export const CustomModelEntrySchema = z.object({
  id: z.string().trim().min(1).max(240),
  label: z.string().trim().max(120).optional(),
  contextWindow: z.number().int().min(1_024).max(10_000_000).default(256_000),
  supportsVision: z.boolean().default(false),
  supportsTools: z.boolean().default(true),
  supportsReasoningEffort: z.boolean().default(false),
  reasoningLevels: z.array(ReasoningEffortSchema).optional(),
  isFree: z.boolean().optional(),
  pricingTier: ModelPricingTierSchema.optional(),
});
export type CustomModelEntry = z.infer<typeof CustomModelEntrySchema>;

export interface ProviderRuntimeProbe {
  family: ProviderFamily;
  cliCommand: string | null;
  cliInstalled: boolean;
  cliPath: string | null;
  cliVersion: string | null;
  installHint: string | null;
  authMode: 'oauth' | 'api_key' | 'local';
  hasVaultApiKey: boolean;
  vaultKeyHandle: string | null;
}

export interface ProviderAuthSession {
  id: string;
  providerId: string;
  kind: ProviderKind;
  status: 'starting' | 'awaiting_user' | 'completed' | 'failed' | 'cancelled';
  verificationUrl: string | null;
  userCode: string | null;
  instructions: string;
  outputLog: string;
  startedAt: string;
  finishedAt: string | null;
}

export interface ProviderCliInstallSpec {
  method: 'npm_global' | 'official_script';
  packageName: string | null;
  commandPreview: string;
  requiresNpm: boolean;
}

export interface ProviderCliInstallSession {
  id: string;
  family: ProviderFamily;
  displayName: string;
  cliCommand: string;
  packageName: string | null;
  commandPreview: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  outputLog: string;
  error: string | null;
  cliInstalled: boolean;
  cliPath: string | null;
  cliVersion: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export const GoogleAcpConfigSchema = z.object({
  command: z.string().min(1).default('agy'),
  args: z.array(z.string()).default(['acp']),
  model: z.string().default(''),
  persistentSessions: z.boolean().default(true),
  sessionIdleTtlMs: z.number().int().min(1_000).max(86_400_000).default(900_000),
  bridgeTools: z.boolean().default(true),
  authArgs: z.array(z.string()).optional(),
});
export type GoogleAcpConfig = z.infer<typeof GoogleAcpConfigSchema>;

export const OpenAICompatConfigSchema = z.object({
  baseUrl: z.string().url(),
  model: z.string().min(1),
  contextWindow: z.number().int().min(512).max(2_000_000).default(32768),
  apiKey: z.string().default(''),
  vaultKeyHandle: z.string().default(''),
  supportsVision: z.boolean().optional(),
});
export type OpenAICompatConfig = z.infer<typeof OpenAICompatConfigSchema>;

export const GeminiApiConfigSchema = z.object({
  model: z.string().min(1).default('gemini-helium'),
  apiKeyEnv: z.string().default('GEMINI_API_KEY'),
  apiKey: z.string().default(''),
  vaultKeyHandle: z.string().default(''),
  baseUrl: z.string().optional(),
});
export type GeminiApiConfig = z.infer<typeof GeminiApiConfigSchema>;

export const ClaudeCliConfigSchema = z.object({
  command: z.string().min(1).default('claude'),
  args: z.array(z.string()).default([]),
  model: z.string().default('claude-sonnet-5-6'),
  statusArgs: z.array(z.string()).optional(),
  authArgs: z.array(z.string()).optional(),
});
export type ClaudeCliConfig = z.infer<typeof ClaudeCliConfigSchema>;

export const AnthropicApiConfigSchema = z.object({
  model: z.string().min(1).default('claude-sonnet-5-6'),
  apiKeyEnv: z.string().default('ANTHROPIC_API_KEY'),
  apiKey: z.string().default(''),
  vaultKeyHandle: z.string().default(''),
  baseUrl: z.string().default('https://api.anthropic.com'),
  maxTokens: z.number().int().min(256).max(64_000).default(4096),
});
export type AnthropicApiConfig = z.infer<typeof AnthropicApiConfigSchema>;

export const CodexCliConfigSchema = z.object({
  command: z.string().min(1).default('codex'),
  args: z.array(z.string()).default([]),
  model: z.string().default('gpt-6.2-sol'),
  statusArgs: z.array(z.string()).optional(),
  authArgs: z.array(z.string()).optional(),
});
export type CodexCliConfig = z.infer<typeof CodexCliConfigSchema>;

export const OpenAIApiConfigSchema = z.object({
  model: z.string().min(1).default('gpt-6.2-sol'),
  apiKeyEnv: z.string().default('OPENAI_API_KEY'),
  apiKey: z.string().default(''),
  vaultKeyHandle: z.string().default(''),
  baseUrl: z.string().default('https://api.openai.com/v1'),
});
export type OpenAIApiConfig = z.infer<typeof OpenAIApiConfigSchema>;

export const GrokCliConfigSchema = z.object({
  command: z.string().min(1).default('grok'),
  args: z.array(z.string()).default([]),
  model: z.string().default('grok-4.7'),
  statusArgs: z.array(z.string()).optional(),
  authArgs: z.array(z.string()).optional(),
});
export type GrokCliConfig = z.infer<typeof GrokCliConfigSchema>;

export const XaiApiConfigSchema = z.object({
  model: z.string().min(1).default('grok-4.7'),
  apiKeyEnv: z.string().default('XAI_API_KEY'),
  apiKey: z.string().default(''),
  vaultKeyHandle: z.string().default(''),
  baseUrl: z.string().default('https://api.x.ai/v1'),
});
export type XaiApiConfig = z.infer<typeof XaiApiConfigSchema>;

export const FireworksApiConfigSchema = z.object({
  model: z.string().min(1).default('accounts/fireworks/models/deepseek-v4p1-flash'),
  apiKeyEnv: z.string().default('FIREWORKS_API_KEY'),
  apiKey: z.string().default(''),
  vaultKeyHandle: z.string().default(''),
  baseUrl: z.string().default('https://api.fireworks.ai/inference/v1'),
  customModels: z.array(CustomModelEntrySchema).max(100).default([]),
});
export type FireworksApiConfig = z.infer<typeof FireworksApiConfigSchema>;

export const OpenRouterApiConfigSchema = z.object({
  model: z.string().min(1).default('openrouter/auto'),
  apiKeyEnv: z.string().default('OPENROUTER_API_KEY'),
  apiKey: z.string().default(''),
  vaultKeyHandle: z.string().default(''),
  baseUrl: z.string().default('https://openrouter.ai/api/v1'),
});
export type OpenRouterApiConfig = z.infer<typeof OpenRouterApiConfigSchema>;

export const OpenCodeApiConfigSchema = z.object({
  model: z.string().min(1).default('opencode/big-pickle'),
  apiKeyEnv: z.string().default('OPENCODE_API_KEY'),
  apiKey: z.string().default(''),
  vaultKeyHandle: z.string().default(''),
  baseUrl: z.string().default('https://opencode.ai/zen/v1'),
});
export type OpenCodeApiConfig = z.infer<typeof OpenCodeApiConfigSchema>;

export const OpenCodeCliConfigSchema = z.object({
  command: z.string().min(1).default('opencode'),
  model: z.string().default(''),
  args: z.array(z.string()).default([]),
});
export type OpenCodeCliConfig = z.infer<typeof OpenCodeCliConfigSchema>;

export const ProviderConfigSchema = z.union([
  GoogleAcpConfigSchema,
  OpenAICompatConfigSchema,
  GeminiApiConfigSchema,
  ClaudeCliConfigSchema,
  AnthropicApiConfigSchema,
  CodexCliConfigSchema,
  OpenAIApiConfigSchema,
  GrokCliConfigSchema,
  XaiApiConfigSchema,
  FireworksApiConfigSchema,
  OpenRouterApiConfigSchema,
  OpenCodeApiConfigSchema,
  OpenCodeCliConfigSchema,
]);
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

export interface ProviderRecord {
  id: string;
  name: string;
  kind: ProviderKind;
  config: Record<string, unknown>;
  maxSlots: number;
  enabled: boolean;
  healthStatus: HealthStatus;
  healthDetail: string | null;
  lastLatencyMs: number | null;
  lastHealthAt: string | null;
  availableModels: string[];
  supportsVision?: boolean;
  supportsTools?: boolean;
  supportsReasoningEffort?: boolean;
  maxContextTokens?: number;
  modelCatalog?: ModelCatalogEntry[];
  runtimeProbe?: ProviderRuntimeProbe;
  rateLimitResetAt?: string | null;
  activeSlots: number;
  queuedRequests: number;
  pooledSessions?: number;
  createdAt: string;
  updatedAt: string;
}

export const CreateProviderInputSchema = z.object({
  id: z.string().min(2).max(64).regex(/^[a-z0-9-]+$/).optional(),
  name: z.string().min(1).max(120),
  kind: ProviderKindSchema,
  config: z.record(z.string(), z.unknown()),
  maxSlots: z.number().int().min(1).max(64).default(2),
  enabled: z.boolean().default(true),
});
export type CreateProviderInput = z.infer<typeof CreateProviderInputSchema>;

export const UpdateProviderInputSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  kind: ProviderKindSchema.optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  maxSlots: z.number().int().min(1).max(64).optional(),
  enabled: z.boolean().optional(),
});
export type UpdateProviderInput = z.infer<typeof UpdateProviderInputSchema>;

export interface ProviderTelemetry {
  id: string;
  name: string;
  kind: ProviderKind;
  enabled: boolean;
  isLocal: boolean;
  activeSlots: number;
  maxSlots: number;
  queuedRequests: number;
  pooledSessions?: number;
  healthStatus: HealthStatus;
  healthDetail: string | null;
  lastLatencyMs: number | null;
  availableModels: string[];
  supportsVision?: boolean;
  supportsTools?: boolean;
  supportsReasoningEffort?: boolean;
  maxContextTokens?: number;
  rateLimitResetAt?: string | null;
}

export interface ProviderFamilyCatalogItem {
  family: ProviderFamily;
  displayName: string;
  subscriptionLabel: string;
  cliKind: ProviderKind | null;
  apiKind: ProviderKind | null;
  cliCommand: string | null;
  cliInstalled: boolean;
  cliPath: string | null;
  cliVersion: string | null;
  cliInstallSpec?: ProviderCliInstallSpec | null;
  installHint: string;
  apiKeyEnv: string | null;
  defaultApiBaseUrl: string | null;
  defaultModels: ModelCatalogEntry[];
  providers: ProviderRecord[];
}

// ============================================================================
// Agents
// ============================================================================

export const AgentStatusSchema = z.enum(['idle', 'executing', 'awaiting_auth', 'offline']);
export type AgentStatus = z.infer<typeof AgentStatusSchema>;

export const EffectiveApprovalModeSchema = z.enum(['manual', 'smart_auto', 'unrestricted']);
export type EffectiveApprovalMode = z.infer<typeof EffectiveApprovalModeSchema>;

export const AgentApprovalModeSchema = z.enum(['inherit_global', 'manual', 'smart_auto', 'unrestricted']);
export type AgentApprovalMode = z.infer<typeof AgentApprovalModeSchema>;

export const SetAgentApprovalModeInputSchema = z.object({
  approvalMode: AgentApprovalModeSchema,
});
export type SetAgentApprovalModeInput = z.infer<typeof SetAgentApprovalModeInputSchema>;

export const RiskCategorySchema = z.enum([
  'DESTRUCTIVE',
  'PAYMENT_VAULT',
  'EXTERNAL_SEND',
  'PRIVILEGE_SECRETS',
  'UNVERIFIED_SHELL',
  'OUTSIDE_WORKSPACE',
  'CONFIG_CHANGE',
  'UNTRUSTED_CONTENT',
  'MANUAL_APPROVAL',
]);
export type RiskCategory = z.infer<typeof RiskCategorySchema>;

export function formatRiskCategoryLabel(category: RiskCategory): string {
  switch (category) {
    case 'DESTRUCTIVE':
      return 'DESTRUCTIVE';
    case 'PAYMENT_VAULT':
      return 'PAYMENT / VAULT';
    case 'EXTERNAL_SEND':
      return 'EXTERNAL SEND';
    case 'PRIVILEGE_SECRETS':
      return 'PRIVILEGE / SECRETS';
    case 'UNVERIFIED_SHELL':
      return 'UNVERIFIED SHELL';
    case 'OUTSIDE_WORKSPACE':
      return 'OUTSIDE WORKSPACE';
    case 'CONFIG_CHANGE':
      return 'CONFIG CHANGE';
    case 'UNTRUSTED_CONTENT':
      return 'UNTRUSTED CONTENT';
    case 'MANUAL_APPROVAL':
      return 'MANUAL APPROVAL';
  }
}

export const AGENT_ICON_IDS = [
  'terminal-dev',
  'code-editor',
  'strategy-map',
  'doc-writer',
  'gear-engine',
  'hover-bot',
  'signal-tower',
  'radar-scanner',
  'security-shield',
  'observer-eye',
  'builder-hammer',
  'lab-flask',
  'data-matrix',
  'beacon-tower',
  'fast-dispatch',
  'balance-scales',
  'monitor-pod',
  'neural-net',
  'scheduler-clock',
  'web-browser',
] as const;

export const AgentIconIdSchema = z.enum(AGENT_ICON_IDS);
export type AgentIconId = z.infer<typeof AgentIconIdSchema>;
export const DEFAULT_AGENT_ICON_ID: AgentIconId = 'terminal-dev';

export const PORTRAIT_3D_MODEL_IDS = [
  'vanguard-architect',
  'atelier-strategist',
  'biolab-analyst',
  'cyber-sentinel',
  'nova-engineer',
  'aegis-synth',
  'muse-oracle',
  'solaris-muse',
  'kestrel-synth',
  'vesper-automaton',
  'helios-curator',
  'lyra-nexus',
] as const;

export const Portrait3dModelIdSchema = z.enum(PORTRAIT_3D_MODEL_IDS);
export type Portrait3dModelId = z.infer<typeof Portrait3dModelIdSchema>;

export const PORTRAIT_3D_STATES = ['idle', 'working', 'waiting_approval'] as const;
export const Portrait3dStateSchema = z.enum(PORTRAIT_3D_STATES);
export type Portrait3dState = z.infer<typeof Portrait3dStateSchema>;

export const AgentPortrait3dConfigSchema = z.object({
  version: z.literal(1).default(1),
  modelId: Portrait3dModelIdSchema,
  updatedAt: z.string().optional(),
});
export type AgentPortrait3dConfig = z.infer<typeof AgentPortrait3dConfigSchema>;

export function resolveAgentPortraitState(
  status: AgentStatus | undefined,
  pendingApprovalsCount = 0,
): Portrait3dState {
  if (status === 'awaiting_auth' || pendingApprovalsCount > 0) {
    return 'waiting_approval';
  }
  if (status === 'executing') {
    return 'working';
  }
  return 'idle';
}

export const EnvironmentModeSchema = z.enum(['native', 'isolated_desktop']);
export type EnvironmentMode = z.infer<typeof EnvironmentModeSchema>;

export const SharedFolderMountModeSchema = z.enum(['none', 'read-only', 'read-write']);
export type SharedFolderMountMode = z.infer<typeof SharedFolderMountModeSchema>;
export type WorkspaceMountMode = SharedFolderMountMode;

export const AgentEnvironmentConfigSchema = z.object({
  mode: EnvironmentModeSchema.default('native'),
  mountSharedFolder: SharedFolderMountModeSchema.default('none'),
  idleTimeoutMinutes: z.number().int().min(1).max(1440).nullable().default(null),
  memoryLimitMb: z.number().int().min(512).max(32768).nullable().default(null),
  cpuCores: z.number().min(0.5).max(16).nullable().default(null),
});
export type AgentEnvironmentConfig = z.infer<typeof AgentEnvironmentConfigSchema>;
export const AgentEnvironmentConfigPatchSchema = partialWithoutDefaults(AgentEnvironmentConfigSchema);

export function normalizeAgentEnvironmentConfig(raw: unknown): AgentEnvironmentConfig {
  const parsed = AgentEnvironmentConfigSchema.safeParse(raw && typeof raw === 'object' ? raw : {});
  if (parsed.success) return parsed.data;
  return {
    mode: 'native',
    mountSharedFolder: 'none',
    idleTimeoutMinutes: null,
    memoryLimitMb: null,
    cpuCores: null,
  };
}

export const SandboxTierSchema = z.enum([
  'tier1_builtin',
  'tier2_local_oci',
]);
export type SandboxTier = z.infer<typeof SandboxTierSchema>;

export const SandboxProviderIdSchema = z.enum([
  'builtin-native-wasm',
  'oci-podman',
  'oci-containerd',
]);
export type SandboxProviderId = z.infer<typeof SandboxProviderIdSchema>;

export const NetworkPolicyModeSchema = z.enum(['none', 'loopback-only', 'allowlist', 'full']);
export type NetworkPolicyMode = z.infer<typeof NetworkPolicyModeSchema>;

export const NetworkPolicySchema = z.object({
  mode: NetworkPolicyModeSchema.default('full'),
  hosts: z.array(z.string().min(1).max(255)).max(100).default([]),
});
export type NetworkPolicy = z.infer<typeof NetworkPolicySchema>;

export const PreferredOciEngineSchema = z.preprocess(
  (v) => (v === 'docker' ? 'auto_podman_first' : v),
  z.enum(['auto_podman_first', 'podman', 'containerd']),
);
export type PreferredOciEngine = z.infer<typeof PreferredOciEngineSchema>;

const NETWORK_POLICY_RANK: Record<NetworkPolicyMode, number> = {
  none: 0,
  'loopback-only': 1,
  allowlist: 2,
  full: 3,
};

/**
 * Deterministically clamps a requested NetworkPolicy down to an enterprise ceiling.
 * Example: requested `full` with ceiling `loopback-only` becomes `{ mode: 'loopback-only', hosts: [] }`.
 */
export function clampNetworkPolicy(
  requested: NetworkPolicy,
  ceiling: NetworkPolicyMode,
): NetworkPolicy {
  if (NETWORK_POLICY_RANK[requested.mode] <= NETWORK_POLICY_RANK[ceiling]) {
    return requested;
  }
  return {
    mode: ceiling,
    hosts: ceiling === 'allowlist' ? requested.hosts : [],
  };
}

export function networkPolicyExceedsCeiling(
  mode: NetworkPolicyMode,
  ceiling: NetworkPolicyMode,
): boolean {
  return NETWORK_POLICY_RANK[mode] > NETWORK_POLICY_RANK[ceiling];
}

export const SandboxPolicySettingsSchema = z.object({
  preferredOciEngine: PreferredOciEngineSchema.default('auto_podman_first'),
  fallbackToTier1: z.boolean().default(true),
  blockedProviders: z.preprocess(
    (arr) =>
      Array.isArray(arr)
        ? arr.filter((x) => x !== 'oci-docker' && x !== 'remote-firecracker' && x !== 'remote-podman')
        : arr,
    z.array(SandboxProviderIdSchema).default([]),
  ),
  forceTier: z.preprocess(
    (v) => (v === 'tier3_remote_microvm' ? null : v),
    SandboxTierSchema.nullable().default(null),
  ),
  defaultNetworkPolicy: NetworkPolicyModeSchema.default('loopback-only'),
  maxNetworkPolicy: NetworkPolicyModeSchema.default('full'),
  wasmMemoryLimitMb: z.number().int().min(16).max(2048).default(256),
  wasmTimeoutMs: z.number().int().min(1000).max(300000).default(30000),
});
export type SandboxPolicySettings = z.infer<typeof SandboxPolicySettingsSchema>;
export const SandboxPolicySettingsPatchSchema = partialWithoutDefaults(SandboxPolicySettingsSchema);

export type SandboxHealthStatus =
  | 'ready'
  | 'stopped'
  | 'not_installed'
  | 'not_configured'
  | 'blocked_by_policy'
  | 'error';

export interface SandboxCapabilities {
  tier: SandboxTier;
  providerId: SandboxProviderId;
  displayName: string;
  license: string;
  supportsDesktopVm: boolean;
  supportsOciImages: boolean;
  supportsWasmModules: boolean;
  requiresLocalVm: boolean;
  supportsNetworkAllowlist: boolean;
  supportsLiveExecStream: boolean;
}

export interface SandboxHealth {
  providerId: SandboxProviderId;
  tier: SandboxTier;
  available: boolean;
  status: SandboxHealthStatus;
  version: string | null;
  endpoint: string | null;
  detail: string | null;
  canAutoStart: boolean;
  checkedAt: string;
  isolationDetails?: string[];
}

export interface SandboxProviderSummary {
  capabilities: SandboxCapabilities;
  health: SandboxHealth;
}

export interface SandboxRegistrySnapshot {
  providers: SandboxProviderSummary[];
  activeTier1ProviderId: SandboxProviderId;
  activeTier2ProviderId: SandboxProviderId | null;
  effectivePolicy: SandboxPolicySettings;
  enterprisePolicyLocked: boolean;
  lockedFields: string[];
  enterprisePolicyPath: string | null;
}

export type DesktopContainerStatus =
  | 'engine_offline'
  | 'asleep'
  | 'waking'
  | 'running'
  | 'stopping'
  | 'error';

export interface DesktopContainerState {
  agentId: string;
  agentSlug: string;
  agentName: string;
  mode: EnvironmentMode;
  status: DesktopContainerStatus;
  containerId: string | null;
  containerName: string;
  imageName: string;
  homeHostDir: string;
  mountSharedFolder: SharedFolderMountMode;
  vncPort: number | null;
  cdpPort: number | null;
  controlMode: 'agent' | 'human_takeover';
  takeoverRequested: boolean;
  takeoverReason: string | null;
  watchersCount: number;
  memoryLimitMb: number;
  cpuCores: number;
  idleTimeoutMinutes: number;
  lastActiveAt: string | null;
  startedAt: string | null;
  lastError: string | null;
  updatedAt: string;
}

export interface ContainerEngineHealthStatus {
  available: boolean;
  engineKind?: SandboxProviderId | null;
  engineName?: string | null;
  engineInstalled?: boolean;
  engineVersion?: string | null;
  endpoint: string;
  apiVersion: string | null;
  imagePresent: boolean;
  imageName: string;
  imageId: string | null;
  imageCreatedAt: string | null;
  runningDesktops: number;
  maxConcurrentDesktops: number;
  platform: string;
  wslInstalled: boolean | null;
  wslVersion: string | null;
  wslDistros: string[];
  wslConfigSnippet: string;
  wslConfigExists?: boolean;
  error: string | null;
  checkedAt: string;
}

export interface DesktopImageBuildStatus {
  running: boolean;
  imageName: string;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  error: string | null;
  logs: string[];
}

export interface AgentRecord {
  id: string;
  slug: string;
  name: string;
  division: string;
  role: string;
  icon: AgentIconId;
  workspacePath: string;
  primaryProviderId: string | null;
  fallbackProviderId: string | null;
  modelOverride: string | null;
  reasoningEffort: ReasoningEffort | null;
  browserProfileId?: string | null;
  privacyStrict: boolean;
  status: AgentStatus;
  approvalMode?: AgentApprovalMode;
  notifyOnCompletion?: boolean;
  toolPolicy: Record<string, unknown>;
  environment?: AgentEnvironmentConfig;
  dmChannelId: string | null;
  createdAt: string;
  updatedAt: string;
}

export const CreateAgentInputSchema = z.object({
  name: z.string().min(1).max(80),
  slug: z.string().min(2).max(64).regex(/^[a-z0-9-]+$/).optional(),
  division: z.string().min(1).max(60).default('Command'),
  role: z.string().min(1).max(120).default('Specialist Agent'),
  icon: AgentIconIdSchema.default('terminal-dev'),
  primaryProviderId: z.string().nullable().default(null),
  fallbackProviderId: z.string().nullable().default(null),
  modelOverride: z.string().nullable().default(null),
  reasoningEffort: ReasoningEffortSchema.nullable().default(null),
  browserProfileId: z.string().nullable().optional(),
  privacyStrict: z.boolean().default(false),
  approvalMode: AgentApprovalModeSchema.optional(),
  notifyOnCompletion: z.boolean().optional(),
  createIsolatedBrowser: z.boolean().default(true),
  autoApproveBenignBrowserClicks: z.boolean().default(false),
  allowHostDesktopControl: z.boolean().optional(),
  maxToolSteps: z.number().int().min(1).max(100).optional(),
  environment: AgentEnvironmentConfigSchema.optional(),
  portrait3d: AgentPortrait3dConfigSchema.optional(),
  contextCompaction: z
    .object({
      mode: z.enum(['inherit', 'custom']).default('inherit'),
      autoCompactEnabled: z.boolean().optional(),
      compactThresholdPercent: z.number().int().min(15).max(95).optional(),
      keepRecentTurns: z.number().int().min(1).max(40).optional(),
      excludeFromAutoReset: z.boolean().optional(),
    })
    .optional(),
  soulMd: z.string().optional(),
  agentsMd: z.string().optional(),
  memoryMd: z.string().optional(),
});
export type CreateAgentInput = z.infer<typeof CreateAgentInputSchema>;

export const UpdateAgentInputSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  division: z.string().min(1).max(60).optional(),
  role: z.string().min(1).max(120).optional(),
  icon: AgentIconIdSchema.optional(),
  primaryProviderId: z.string().nullable().optional(),
  fallbackProviderId: z.string().nullable().optional(),
  modelOverride: z.string().nullable().optional(),
  reasoningEffort: ReasoningEffortSchema.nullable().optional(),
  browserProfileId: z.string().nullable().optional(),
  privacyStrict: z.boolean().optional(),
  approvalMode: AgentApprovalModeSchema.optional(),
  notifyOnCompletion: z.boolean().optional(),
  allowHostDesktopControl: z.boolean().optional(),
  status: AgentStatusSchema.optional(),
  toolPolicy: z.record(z.string(), z.unknown()).optional(),
  environment: AgentEnvironmentConfigPatchSchema.optional(),
});
export type UpdateAgentInput = z.infer<typeof UpdateAgentInputSchema>;

export const ImportAgentSourceFormatSchema = z.enum([
  'auto',
  'openbot_json',
  'generic_json',
  'markdown',
]);
export type ImportAgentSourceFormat = z.infer<typeof ImportAgentSourceFormatSchema>;

export const ImportAgentInputSchema = z
  .object({
    sourceFormat: ImportAgentSourceFormatSchema.optional(),
    rawContent: z.string().max(500_000).optional(),
    definition: z.record(z.string(), z.unknown()).optional(),
    overrides: z
      .object({
        name: z.string().min(1).max(80).optional(),
        slug: z.string().min(2).max(64).regex(/^[a-z0-9-]+$/).optional(),
        division: z.string().min(1).max(60).optional(),
        role: z.string().min(1).max(120).optional(),
        icon: AgentIconIdSchema.optional(),
        primaryProviderId: z.string().nullable().optional(),
        modelOverride: z.string().nullable().optional(),
        environmentMode: EnvironmentModeSchema.optional(),
      })
      .optional(),
    dryRun: z.boolean().optional(),
  })
  .refine(
    (v) =>
      (typeof v.rawContent === 'string' && v.rawContent.trim().length > 0) ||
      (v.definition !== undefined && v.definition !== null),
    {
      message: 'Either rawContent or definition must be provided.',
    },
  );
export type ImportAgentInput = z.infer<typeof ImportAgentInputSchema>;

export const ImportAgentPreviewSchema = z.object({
  name: z.string(),
  slug: z.string(),
  division: z.string(),
  role: z.string(),
  icon: AgentIconIdSchema,
  primaryProviderId: z.string().nullable(),
  modelOverride: z.string().nullable(),
  soulMd: z.string(),
  agentsMd: z.string(),
  memoryMd: z.string(),
  memoryItemsCount: z.number().int().min(0),
  mappedTools: z.array(z.string()),
  unmappedTools: z.array(z.string()),
});
export type ImportAgentPreview = z.infer<typeof ImportAgentPreviewSchema>;

export const ImportAgentReportSchema = z.object({
  dryRun: z.boolean(),
  detectedFormat: z.enum(['openbot_json', 'generic_json', 'markdown']),
  agent: z.custom<AgentRecord>().optional(),
  preview: ImportAgentPreviewSchema,
  importedMemoriesCount: z.number().int().min(0),
  mappedTools: z.array(z.string()),
  unmappedTools: z.array(z.string()),
  warnings: z.array(z.string()),
});
export interface ImportAgentReport {
  dryRun: boolean;
  detectedFormat: 'openbot_json' | 'generic_json' | 'markdown';
  agent?: AgentRecord;
  preview: ImportAgentPreview;
  importedMemoriesCount: number;
  mappedTools: string[];
  unmappedTools: string[];
  warnings: string[];
}

// ============================================================================
// Soul, Memory, Skills & Workspace
// ============================================================================

export const MemoryTierSchema = z.enum(['essential', 'searchable', 'core', 'archive']);
export type MemoryTier = z.infer<typeof MemoryTierSchema>;

export type NormalizedMemoryTier = 'essential' | 'searchable';
export function normalizeMemoryTier(tier: MemoryTier | string): NormalizedMemoryTier {
  if (tier === 'core' || tier === 'essential') return 'essential';
  return 'searchable';
}

export const MemoryAutoCaptureStatusSchema = z.object({
  enabled: z.boolean(),
  runCount: z.number().int().min(0),
  capturedCount: z.number().int().min(0),
  lastRunAt: z.string().nullable(),
  lastCapturedAt: z.string().nullable(),
  lastStatus: z.enum(['captured', 'skipped', 'no_candidates', 'disabled', 'never']),
  lastSkipReason: z.string().nullable().optional(),
  lastCapturedIds: z.array(z.string()),
});
export type MemoryAutoCaptureStatus = z.infer<typeof MemoryAutoCaptureStatusSchema>;

export const MemoryBudgetSummarySchema = z.object({
  essentialBytesUsed: z.number().int().min(0),
  essentialBudgetBytes: z.number().int().min(0),
  essentialCount: z.number().int().min(0),
  searchableCount: z.number().int().min(0),
});
export type MemoryBudgetSummary = z.infer<typeof MemoryBudgetSummarySchema>; 

export const MemoryEntrySourceSchema = z.enum(['manual', 'auto']);
export type MemoryEntrySource = z.infer<typeof MemoryEntrySourceSchema>;

export interface MemoryItem {
  id: string;
  agentId: string;
  tier: MemoryTier;
  category: string;
  content: string;
  pinned: boolean;
  source?: MemoryEntrySource;
  autoCapturedAt?: string | null;
  undoneAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export const MemoryEntrySchema = z.object({
  id: z.string(),
  agentId: z.string(),
  tier: MemoryTierSchema,
  category: z.string().min(1).max(60),
  content: z.string().min(1).max(4000),
  pinned: z.boolean(),
  source: MemoryEntrySourceSchema.optional(),
  autoCapturedAt: z.string().nullable().optional(),
  undoneAt: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type MemoryEntry = z.infer<typeof MemoryEntrySchema>;

export const CreateMemoryItemInputSchema = z.object({
  tier: MemoryTierSchema.default('core'),
  category: z.string().min(1).max(60).default('fact'),
  content: z.string().min(1).max(4000),
  pinned: z.boolean().default(false),
  source: MemoryEntrySourceSchema.optional(),
  autoCapturedAt: z.string().nullable().optional(),
});
export type CreateMemoryItemInput = z.infer<typeof CreateMemoryItemInputSchema>;

export const UpdateMemoryItemInputSchema = z.object({
  tier: MemoryTierSchema.optional(),
  category: z.string().min(1).max(60).optional(),
  content: z.string().min(1).max(4000).optional(),
  pinned: z.boolean().optional(),
  source: MemoryEntrySourceSchema.optional(),
  autoCapturedAt: z.string().nullable().optional(),
  undoneAt: z.string().nullable().optional(),
});
export type UpdateMemoryItemInput = z.infer<typeof UpdateMemoryItemInputSchema>;

export const SkillProvenanceSchema = z.enum(['manual', 'taught', 'learned']);
export type SkillProvenance = z.infer<typeof SkillProvenanceSchema>;

export const SkillStatusSchema = z.enum(['active', 'proposed']);
export type SkillStatus = z.infer<typeof SkillStatusSchema>;

export const SkillRevisionRecordSchema = z.object({
  id: z.string().min(1),
  agentId: z.string().min(1),
  skillFilename: z.string().min(1),
  skillName: z.string(),
  stepIndex: z.number().int().min(0),
  originalStepText: z.string(),
  proposedStepText: z.string(),
  reason: z.string(),
  triggerType: z.enum(['tool_failure', 'user_correction']),
  status: z.enum(['pending', 'approved', 'dismissed']),
  createdAt: z.string(),
  resolvedAt: z.string().nullable().optional(),
});
export type SkillRevisionRecord = z.infer<typeof SkillRevisionRecordSchema>;

export interface SkillFile {
  filename: string;
  name: string;
  description: string;
  content: string;
  provenance?: SkillProvenance;
  status?: SkillStatus;
  triggerSummary?: string;
  workflow?: TaughtSkillWorkflow | null;
  updatedAt: string;
}

export interface WorkspaceFileEntry {
  path: string;
  name: string;
  size: number;
  isDirectory: boolean;
  updatedAt: string;
}

export interface AgentBrainSnapshot {
  agentId: string;
  slug: string;
  workspacePath: string;
  soulMd: string;
  agentsMd: string;
  memoryMd: string;
  memoryItems: MemoryItem[];
  skills: SkillFile[];
  files: WorkspaceFileEntry[];
}

export const MarkdownContentInputSchema = z.object({
  content: z.string().max(200_000),
});
export type MarkdownContentInput = z.infer<typeof MarkdownContentInputSchema>;

// ============================================================================
// Channels, Messages, Jobs & Audits
// ============================================================================

export const ChannelKindSchema = z.enum(['dm', 'room']);
export type ChannelKind = z.infer<typeof ChannelKindSchema>;

export interface ChannelRecord {
  id: string;
  slug: string;
  name: string;
  kind: ChannelKind;
  agentId: string | null;
  coordinatorAgentId: string | null;
  maxHandoffHops: number;
  createdAt: string;
  updatedAt: string;
}

export const MessageSenderTypeSchema = z.enum(['user', 'agent', 'system']);
export type MessageSenderType = z.infer<typeof MessageSenderTypeSchema>;

export interface MessageRecord {
  id: string;
  channelId: string;
  jobId: string | null;
  senderType: MessageSenderType;
  senderAgentId: string | null;
  providerId: string | null;
  modelUsed: string | null;
  contentMd: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export type AgentActivityPhase =
  | 'thinking'
  | 'working'
  | 'waiting_approval'
  | 'writing'
  | 'completed'
  | 'limit_reached'
  | 'stopped'
  | 'error';

export function isAgentActivityTypingPhase(
  phase: AgentActivityPhase | null | undefined,
): boolean {
  return phase === 'thinking' || phase === 'working' || phase === 'writing';
}

export type ActivityStepKind = 'reasoning' | 'tool' | 'status';

export type ActivityStepStatus =
  | 'running'
  | 'success'
  | 'waiting_approval'
  | 'denied'
  | 'error'
  | 'stopped';

export interface MessageActivityStep {
  id: string;
  seq: number;
  kind: ActivityStepKind;
  status: ActivityStepStatus;
  label: string;
  toolName?: string | null;
  source?: 'builtin' | 'mcp' | 'acp' | null;
  targetSummary?: string | null;
  summary?: string | null;
  reasoningText?: string | null;
  inputArgs?: Record<string, unknown> | null;
  outputText?: string | null;
  decision?: string | null;
  riskCategory?: RiskCategory | null;
  riskReason?: string | null;
  modelUsed?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  startedAt: string;
  finishedAt?: string | null;
  durationMs?: number | null;
}

export interface MessageActivitySummary {
  status: 'completed' | 'limit_reached' | 'stopped' | 'error';
  durationMs: number;
  stepCount: number;
  modelRounds?: number | null;
  maxToolSteps?: number | null;
  modelUsed?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  reasoningTokens?: number | null;
}

export const MessageAttachmentKindSchema = z.enum(['image', 'file']);
export type MessageAttachmentKind = z.infer<typeof MessageAttachmentKindSchema>;

export interface MessageAttachmentRecord {
  id: string;
  agentId: string;
  channelId: string;
  messageId: string | null;
  kind: MessageAttachmentKind;
  filename: string;
  storedName: string;
  workspaceRelPath: string;
  mimeType: string;
  sizeBytes: number;
  textPreview: string | null;
  createdAt: string;
}

export const UploadAttachmentInputSchema = z.object({
  agentId: z.string().min(1),
  channelId: z.string().min(1),
  filename: z.string().min(1).max(200),
  mimeType: z.string().min(1).max(120),
  dataBase64: z.string().min(1),
});
export type UploadAttachmentInput = z.infer<typeof UploadAttachmentInputSchema>;

export const SendMessageInputSchema = z
  .object({
    content: z.string().max(100_000).default(''),
    attachmentIds: z.array(z.string().min(1)).max(12).default([]),
  })
  .refine((v) => v.content.trim().length > 0 || v.attachmentIds.length > 0, {
    message: 'Message must contain text or at least one attachment.',
  });
export type SendMessageInput = z.infer<typeof SendMessageInputSchema>;

export const JobStatusSchema = z.enum([
  'queued',
  'running',
  'awaiting_approval',
  'completed',
  'quiet_exit',
  'failed',
  'cancelled',
]);
export type JobStatus = z.infer<typeof JobStatusSchema>;

export const JobTriggerTypeSchema = z.enum(['chat', 'cron', 'webhook', 'handoff']);
export type JobTriggerType = z.infer<typeof JobTriggerTypeSchema>;

export interface JobRecord {
  id: string;
  channelId: string;
  agentId: string;
  triggerType: JobTriggerType;
  status: JobStatus;
  providerId: string | null;
  modelUsed: string | null;
  stepCount: number;
  errorText: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface AuditLogRecord {
  id: string;
  jobId: string | null;
  agentId: string | null;
  actionType: string;
  toolName: string | null;
  accountScope: string | null;
  inputSummary: string | null;
  outputSummary: string | null;
  decision: string;
  riskCategory?: RiskCategory | null;
  riskReason?: string | null;
  durationMs: number | null;
  createdAt: string;
}

// ============================================================================
// Safety, Approvals & Tool Policies (Phase 2)
// ============================================================================

export const RiskTierSchema = z.enum([
  'READ_ONLY',
  'WORKSPACE_WRITE',
  'DESTRUCTIVE',
  'EXTERNAL_SIDE_EFFECT',
  'FINANCIAL',
  'SETTINGS_CHANGE',
]);
export type RiskTier = z.infer<typeof RiskTierSchema>;

export const ApprovalStatusSchema = z.enum([
  'pending',
  'approved',
  'edited_approved',
  'denied',
  'expired',
]);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

export interface ApprovalGrantHint {
  eligible: boolean;
  toolName: string;
  vaultHandle: string | null;
  domainScope: string | null;
  accountScope: string | null;
  reason?: string;
}

export interface ApprovalRecord {
  id: string;
  jobId: string;
  channelId: string | null;
  agentId: string;
  toolName: string;
  riskTier: RiskTier;
  accountScope: string | null;
  scopeSummary: string;
  payload: Record<string, unknown>;
  editedPayload: Record<string, unknown> | null;
  grantHint?: ApprovalGrantHint | null;
  riskCategory?: RiskCategory | null;
  riskReason?: string | null;
  status: ApprovalStatus;
  decisionNote: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export const ResolveApprovalInputSchema = z.object({
  decision: z.enum(['approve', 'edit_approve', 'deny']),
  editedPayload: z.record(z.string(), z.unknown()).optional(),
  note: z.string().max(1000).optional(),
  rememberGrant: z
    .object({
      durationHours: z.number().positive().max(87_600).nullable().optional(),
      label: z.string().max(160).optional(),
    })
    .optional(),
});
export type ResolveApprovalInput = z.infer<typeof ResolveApprovalInputSchema>;

export interface ApprovalGrantRecord {
  id: string;
  agentId: string;
  toolName: string;
  vaultHandle: string | null;
  domainScope: string | null;
  accountScope: string | null;
  label: string;
  expiresAt: string | null;
  useCount: number;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const CreateApprovalGrantInputSchema = z.object({
  agentId: z.string().min(1),
  toolName: z.string().min(1).max(120),
  vaultHandle: z.string().max(80).nullable().optional(),
  domainScope: z.string().max(200).nullable().optional(),
  accountScope: z.string().max(120).nullable().optional(),
  label: z.string().max(160).default(''),
  durationHours: z.number().positive().max(87_600).nullable().optional(),
  expiresAt: z.string().nullable().optional(),
});
export type CreateApprovalGrantInput = z.infer<typeof CreateApprovalGrantInputSchema>;

export const CompactionPresetSchema = z.enum(['balanced', 'aggressive', 'lossless']);
export type CompactionPreset = z.infer<typeof CompactionPresetSchema>;

export const ToolSchemaModeSchema = z.enum(['lazy', 'full']);
export type ToolSchemaMode = z.infer<typeof ToolSchemaModeSchema>;

export const AgentContextCompactionPolicySchema = z.object({
  mode: z.enum(['inherit', 'custom']).default('inherit'),
  autoCompactEnabled: z.boolean().optional(),
  compactionPreset: CompactionPresetSchema.optional(),
  useLlmCompaction: z.boolean().optional(),
  keepRecentMaxTokens: z.number().int().min(500).max(200_000).optional(),
  distillToCoreMemory: z.boolean().optional(),
  toolSchemaMode: ToolSchemaModeSchema.optional(),
  maxContextTokens: z.number().int().min(1024).max(2_000_000).optional(),
  compactThresholdPercent: z.number().int().min(15).max(95).optional(),
  compactThresholdTokens: z.number().int().min(256).max(1_900_000).nullable().optional(),
  keepRecentTurns: z.number().int().min(2).max(50).optional(),
  excludeFromAutoReset: z.boolean().default(false),
});
export type AgentContextCompactionPolicy = z.infer<typeof AgentContextCompactionPolicySchema>;

export const AgentToolPolicySchema = z.object({
  allowedBuiltInTools: z.array(z.string()).default([
    'workspace_list_files',
    'workspace_read_file',
    'workspace_write_file',
    'workspace_delete_file',
    'memory_search',
    'memory_save',
  ]),
  autoApproveWorkspaceWrites: z.boolean().default(false),
  autoApproveBenignBrowserClicks: z.boolean().default(false),
  allowHostDesktopControl: z.boolean().optional(),
  notifyOnCompletion: z.boolean().optional(),
  maxToolSteps: z.number().int().min(1).max(100).default(20),
  contextCompaction: AgentContextCompactionPolicySchema.optional(),
  environment: AgentEnvironmentConfigSchema.optional(),
});
export type AgentToolPolicy = z.infer<typeof AgentToolPolicySchema>;

export interface BuiltInToolMetadata {
  name: string;
  description: string;
  riskTier: RiskTier;
  tainted: boolean;
  inputSchema: Record<string, unknown>;
}

// ============================================================================
// Native Built-in Web Search (#108)
// ============================================================================

export const WebSearchRecencySchema = z.enum(['any', 'day', 'week', 'month', 'year']);
export type WebSearchRecency = z.infer<typeof WebSearchRecencySchema>;

export const WebSearchInputSchema = z.object({
  query: z.string().trim().min(1).max(500),
  maxResults: z.number().int().min(1).max(20).default(5),
  recency: WebSearchRecencySchema.default('any'),
  site: z.string().trim().max(255).optional(),
});
export type WebSearchInput = z.infer<typeof WebSearchInputSchema>;

export const WebSearchResultSchema = z.object({
  rank: z.number().int().min(1),
  title: z.string(),
  url: z.string(),
  snippet: z.string(),
  domain: z.string().optional(),
  publishedAt: z.string().nullable().optional(),
  source: z.string().optional(),
});
export type WebSearchResult = z.infer<typeof WebSearchResultSchema>;

export const WebSearchResponseSchema = z.object({
  query: z.string(),
  engine: z.string(),
  fetchedAt: z.string(),
  /** Web search outputs are always untrusted external data. */
  tainted: z.literal(true).default(true),
  resultCount: z.number().int().min(0),
  results: z.array(WebSearchResultSchema),
  warning: z.string().nullable().optional(),
});
export type WebSearchResponse = z.infer<typeof WebSearchResponseSchema>;

// ============================================================================
// MCP Client Hub & Account Scoping (Phase 2)
// ============================================================================

export const McpTransportSchema = z.enum(['stdio', 'sse', 'streamable_http']);
export type McpTransport = z.infer<typeof McpTransportSchema>;

export const McpConnectionStatusSchema = z.enum([
  'disconnected',
  'connecting',
  'connected',
  'error',
]);
export type McpConnectionStatus = z.infer<typeof McpConnectionStatusSchema>;

export interface McpDiscoveredTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  inferredRiskTier: RiskTier;
}

export interface McpServerRecord {
  id: string;
  name: string;
  transport: McpTransport;
  config: Record<string, unknown>;
  accountLabel: string;
  enabled: boolean;
  status: McpConnectionStatus;
  lastError: string | null;
  discoveredTools: McpDiscoveredTool[];
  createdAt: string;
  updatedAt: string;
}

export const CreateMcpServerInputSchema = z.object({
  id: z.string().min(2).max(64).regex(/^[a-z0-9-]+$/).optional(),
  name: z.string().min(1).max(120),
  transport: McpTransportSchema,
  config: z.record(z.string(), z.unknown()),
  accountLabel: z.string().min(1).max(80).default('default'),
  enabled: z.boolean().default(true),
});
export type CreateMcpServerInput = z.infer<typeof CreateMcpServerInputSchema>;

export const UpdateMcpServerInputSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  transport: McpTransportSchema.optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  accountLabel: z.string().min(1).max(80).optional(),
  enabled: z.boolean().optional(),
});
export type UpdateMcpServerInput = z.infer<typeof UpdateMcpServerInputSchema>;

export interface AgentMcpBindingRecord {
  id: string;
  agentId: string;
  mcpServerId: string;
  accountScope: string;
  allowedTools: string[];
  requireApprovalOverrides: Record<string, boolean>;
  createdAt: string;
  updatedAt: string;
}

export const UpsertAgentMcpBindingInputSchema = z.object({
  accountScope: z.string().min(1).max(80),
  allowedTools: z.array(z.string()).default([]),
  requireApprovalOverrides: z.record(z.string(), z.boolean()).default({}),
});
export type UpsertAgentMcpBindingInput = z.infer<typeof UpsertAgentMcpBindingInputSchema>;

export interface ToolActivityEvent {
  jobId: string;
  channelId: string;
  agentId: string;
  callId: string;
  toolName: string;
  source: 'builtin' | 'mcp' | 'acp';
  accountScope: string | null;
  riskTier: RiskTier;
  phase: 'requested' | 'awaiting_approval' | 'executing' | 'completed' | 'denied' | 'error';
  summary?: string;
  tainted?: boolean;
  durationMs?: number;
}

// ============================================================================
// Phase 3: Routines, Webhooks, Encrypted Vault & Persistent Browsers
// ============================================================================

export interface RoutineRecord {
  id: string;
  name: string;
  agentId: string;
  channelId: string;
  cronExpr: string;
  timezone: string;
  promptMd: string;
  quietExitEnabled: boolean;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: string | null;
  nextRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const CreateRoutineInputSchema = z.object({
  name: z.string().min(1).max(120),
  agentId: z.string().min(1),
  channelId: z.string().optional(),
  cronExpr: z.string().min(5).max(80),
  timezone: z.string().default('UTC'),
  promptMd: z.string().min(1).max(20_000),
  quietExitEnabled: z.boolean().default(true),
  enabled: z.boolean().default(true),
});
export type CreateRoutineInput = z.infer<typeof CreateRoutineInputSchema>;

export const UpdateRoutineInputSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  cronExpr: z.string().min(5).max(80).optional(),
  timezone: z.string().optional(),
  promptMd: z.string().min(1).max(20_000).optional(),
  quietExitEnabled: z.boolean().optional(),
  enabled: z.boolean().optional(),
});
export type UpdateRoutineInput = z.infer<typeof UpdateRoutineInputSchema>;

export interface WebhookRecord {
  id: string;
  name: string;
  slug: string;
  agentId: string;
  channelId: string;
  promptTemplate: string;
  quietExitEnabled: boolean;
  enabled: boolean;
  lastTriggeredAt: string | null;
  triggerCount: number;
  createdAt: string;
  updatedAt: string;
}

export const CreateWebhookInputSchema = z.object({
  name: z.string().min(1).max(120),
  slug: z.string().min(2).max(64).regex(/^[a-z0-9-]+$/).optional(),
  agentId: z.string().min(1),
  channelId: z.string().optional(),
  promptTemplate: z.string().min(1).max(10_000).default('Inspect incoming webhook event and act if needed:\n{{payload}}'),
  quietExitEnabled: z.boolean().default(true),
  enabled: z.boolean().default(true),
});
export type CreateWebhookInput = z.infer<typeof CreateWebhookInputSchema>;

export const UpdateWebhookInputSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  promptTemplate: z.string().min(1).max(10_000).optional(),
  quietExitEnabled: z.boolean().optional(),
  enabled: z.boolean().optional(),
});
export type UpdateWebhookInput = z.infer<typeof UpdateWebhookInputSchema>;

export const WebhookLogEntrySchema = z.object({
  id: z.string(),
  webhookId: z.string(),
  statusCode: z.number().int().min(100).max(599),
  success: z.boolean(),
  jobId: z.string().nullable().optional(),
  payloadPreview: z.string().max(2000).optional(),
  error: z.string().max(1000).nullable().optional(),
  createdAt: z.string(),
});
export type WebhookLogEntry = z.infer<typeof WebhookLogEntrySchema>;

export const RoutineRunSummarySchema = z.object({
  id: z.string(),
  routineId: z.string(),
  jobId: z.string().nullable().optional(),
  status: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().nullable().optional(),
  durationMs: z.number().int().min(0).nullable().optional(),
  error: z.string().max(1000).nullable().optional(),
  summary: z.string().max(2000).nullable().optional(),
});
export type RoutineRunSummary = z.infer<typeof RoutineRunSummarySchema>;

export const VaultKindSchema = z.enum(['login', 'api_key', 'totp', 'secret', 'card', 'contact']);
export type VaultKind = z.infer<typeof VaultKindSchema>;

export interface VaultHandleRecord {
  id: string;
  handle: string;
  label: string;
  kind: VaultKind;
  domainScope: string | null;
  usernameHint: string | null;
  allowedAgentIds: string[];
  hasPassword: boolean;
  hasTotp: boolean;
  hasSecretValue: boolean;
  cardBrand?: string | null;
  cardLast4?: string | null;
  cardExp?: string | null;
  contactSummary?: string | null;
  createdAt: string;
  updatedAt: string;
}

export const CreateVaultEntryInputSchema = z.object({
  handle: z.string().min(2).max(64).regex(/^[a-z0-9._-]+$/),
  label: z.string().min(1).max(120),
  kind: VaultKindSchema.default('login'),
  domainScope: z.string().max(200).nullable().default(null),
  username: z.string().max(200).optional(),
  password: z.string().max(1000).optional(),
  totpSecret: z.string().max(200).optional(),
  secretValue: z.string().max(4000).optional(),
  // Optional payment card fields (encrypted in vault.enc; only brand/last4/exp metadata exposed)
  cardholderName: z.string().max(160).optional(),
  cardNumber: z.string().max(40).optional(),
  cardExpMonth: z.string().max(4).optional(),
  cardExpYear: z.string().max(6).optional(),
  cardCvv: z.string().max(8).optional(),
  billingZip: z.string().max(32).optional(),
  // Optional contact / address fields
  fullName: z.string().max(160).optional(),
  email: z.string().max(200).optional(),
  phone: z.string().max(60).optional(),
  addressLine1: z.string().max(200).optional(),
  addressLine2: z.string().max(200).optional(),
  city: z.string().max(100).optional(),
  state: z.string().max(80).optional(),
  postalCode: z.string().max(32).optional(),
  country: z.string().max(80).optional(),
  allowedAgentIds: z.array(z.string()).default([]),
});
export type CreateVaultEntryInput = z.infer<typeof CreateVaultEntryInputSchema>;

export const UpdateVaultEntryInputSchema = z.object({
  label: z.string().min(1).max(120).optional(),
  kind: VaultKindSchema.optional(),
  domainScope: z.string().max(200).nullable().optional(),
  username: z.string().max(200).optional(),
  password: z.string().max(1000).optional(),
  totpSecret: z.string().max(200).optional(),
  secretValue: z.string().max(4000).optional(),
  cardholderName: z.string().max(160).optional(),
  cardNumber: z.string().max(40).optional(),
  cardExpMonth: z.string().max(4).optional(),
  cardExpYear: z.string().max(6).optional(),
  cardCvv: z.string().max(8).optional(),
  billingZip: z.string().max(32).optional(),
  fullName: z.string().max(160).optional(),
  email: z.string().max(200).optional(),
  phone: z.string().max(60).optional(),
  addressLine1: z.string().max(200).optional(),
  addressLine2: z.string().max(200).optional(),
  city: z.string().max(100).optional(),
  state: z.string().max(80).optional(),
  postalCode: z.string().max(32).optional(),
  country: z.string().max(80).optional(),
  allowedAgentIds: z.array(z.string()).optional(),
});
export type UpdateVaultEntryInput = z.infer<typeof UpdateVaultEntryInputSchema>;

export const BrowserProfileModeSchema = z.enum(['stopped', 'headless', 'headed_takeover']);
export type BrowserProfileMode = z.infer<typeof BrowserProfileModeSchema>;

export const BrowserControlModeSchema = z.enum(['agent', 'human_takeover']);
export type BrowserControlMode = z.infer<typeof BrowserControlModeSchema>;

export interface BrowserTabRecord {
  tabId: string;
  url: string;
  title: string;
  active: boolean;
  pinned: boolean;
  temporary: boolean;
  createdAt: string;
}

export interface BrowserAgentAction {
  actionType: string;
  label: string;
  ref?: string | null;
  box?: { x: number; y: number; width: number; height: number } | null;
  timestamp: string;
}

export interface BrowserTakeoverCardPayload {
  profileId: string;
  agentId: string;
  reason: string;
  url: string | null;
  status: 'waiting' | 'handed_back' | 'cancelled';
  requestedAt: string;
  resolvedAt?: string | null;
}

export interface BrowserProfileRecord {
  id: string;
  name: string;
  slug: string;
  agentId: string | null;
  userDataDir: string;
  headlessDefault: boolean;
  mode: BrowserProfileMode;
  currentUrl: string | null;
  title: string | null;
  takeoverRequested: boolean;
  takeoverReason: string | null;
  lastError: string | null;
  isShared?: boolean;
  controlMode?: BrowserControlMode;
  activeTabId?: string | null;
  tabs?: BrowserTabRecord[];
  activeAction?: BrowserAgentAction | null;
  watcherCount?: number;
  createdAt: string;
  updatedAt: string;
}

// Batch 2 Live Environment forward types
export interface TerminalSessionState {
  agentId: string;
  cwd: string;
  shell: string;
  active: boolean;
  controlMode: 'agent' | 'human_takeover';
  runningCommand: string | null;
  runningPid: number | null;
  runtimeKind: 'local' | 'container';
  updatedAt: string;
}

export interface EnvironmentFileEntry {
  scope: 'workspace' | 'shared';
  path: string;
  name: string;
  size: number;
  isDirectory: boolean;
  updatedAt: string;
  recentAction?: 'created' | 'modified' | null;
}

export interface EnvActivityItem {
  id: string;
  agentId: string;
  category: 'tool' | 'browser' | 'terminal' | 'file' | 'vault';
  title: string;
  detail: string;
  status: 'info' | 'ok' | 'warning' | 'error';
  decision?: 'auto_approved' | 'user_approved' | 'user_denied' | null;
  riskCategory?: RiskCategory | null;
  riskReason?: string | null;
  timestamp: string;
}

export const CreateBrowserProfileInputSchema = z.object({
  name: z.string().min(1).max(100),
  slug: z.string().min(2).max(64).regex(/^[a-z0-9-]+$/).optional(),
  agentId: z.string().nullable().default(null),
  headlessDefault: z.boolean().default(true),
});
export type CreateBrowserProfileInput = z.infer<typeof CreateBrowserProfileInputSchema>;

export const BrowserInteractInputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('click'), x: z.number(), y: z.number() }),
  z.object({ action: z.literal('type'), text: z.string().max(2000) }),
  z.object({ action: z.literal('key'), key: z.string().min(1).max(40) }),
  z.object({ action: z.literal('scroll'), deltaY: z.number() }),
  z.object({ action: z.literal('navigate'), url: z.string().url() }),
]);
export type BrowserInteractInput = z.infer<typeof BrowserInteractInputSchema>;

export const AgentTaskCompletionStatusSchema = z.enum([
  'completed',
  'failed',
  'cancelled',
  'quiet_exit',
]);
export type AgentTaskCompletionStatus = z.infer<typeof AgentTaskCompletionStatusSchema>;

export const AgentTaskCompletionNotificationSchema = z.object({
  id: z.string().min(1),
  agentId: z.string().min(1),
  agentName: z.string().min(1),
  channelId: z.string().min(1),
  jobId: z.string().min(1),
  status: AgentTaskCompletionStatusSchema,
  summary: z.string().max(1000),
  completedAt: z.string().min(1),
  durationMs: z.number().int().min(0).nullable().optional(),
  triggerType: JobTriggerTypeSchema.optional(),
  seenAt: z.string().nullable().optional(),
});
export type AgentTaskCompletionNotification = z.infer<
  typeof AgentTaskCompletionNotificationSchema
>;

export const FeedbackCompletionNotificationSchema = z.object({
  id: z.string().min(1),
  reportId: z.string().min(1),
  kind: z.enum(['bug', 'feature']),
  title: z.string().min(1),
  resolvedVersion: z.string().nullable().optional(),
  resolvedAt: z.string().nullable().optional(),
  resolvedIssueNumber: z.number().int().positive().nullable().optional(),
  githubIssueUrl: z.string().nullable().optional(),
  completedAt: z.string().min(1),
});
export type FeedbackCompletionNotification = z.infer<
  typeof FeedbackCompletionNotificationSchema
>;

export const NotificationKindSchema = z.enum([
  'general',
  'task_completed',
  'feedback_resolved',
]);
export type NotificationKind = z.infer<typeof NotificationKindSchema>;

export const NotificationRecordSchema = z.object({
  id: z.string().min(1),
  level: z.enum(['info', 'warning', 'error', 'approval']),
  kind: NotificationKindSchema.optional(),
  title: z.string(),
  body: z.string(),
  agentId: z.string().nullable().optional(),
  agentName: z.string().nullable().optional(),
  channelId: z.string().nullable().optional(),
  jobId: z.string().nullable().optional(),
  taskCompletion: AgentTaskCompletionNotificationSchema.nullable().optional(),
  feedbackCompletion: FeedbackCompletionNotificationSchema.nullable().optional(),
  createdAt: z.string(),
});

export interface NotificationRecord {
  id: string;
  level: 'info' | 'warning' | 'error' | 'approval';
  kind?: NotificationKind;
  title: string;
  body: string;
  agentId?: string | null;
  agentName?: string | null;
  channelId?: string | null;
  jobId?: string | null;
  taskCompletion?: AgentTaskCompletionNotification | null;
  feedbackCompletion?: FeedbackCompletionNotification | null;
  createdAt: string;
}

// ============================================================================
// Phase 4: Multi-Agent Channels, Handoffs, Teach-a-Task, Tables & Analytics
// ============================================================================

export const CreateChannelInputSchema = z.object({
  name: z.string().min(1).max(80),
  slug: z.string().min(2).max(64).regex(/^[a-z0-9-]+$/).optional(),
  coordinatorAgentId: z.string().min(1),
  memberAgentIds: z.array(z.string().min(1)).min(1),
  maxHandoffHops: z.number().int().min(1).max(10).default(4),
});
export type CreateChannelInput = z.infer<typeof CreateChannelInputSchema>;

export const UpdateChannelInputSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  coordinatorAgentId: z.string().min(1).optional(),
  memberAgentIds: z.array(z.string().min(1)).min(1).optional(),
  maxHandoffHops: z.number().int().min(1).max(10).optional(),
});
export type UpdateChannelInput = z.infer<typeof UpdateChannelInputSchema>;

export interface ChannelWithMembers extends ChannelRecord {
  memberAgentIds: string[];
}

export interface HandoffPacket {
  correlationId: string;
  fromAgentId: string;
  fromAgentName: string;
  toAgentId: string;
  toAgentName: string;
  taskGoal: string;
  constraints?: string;
  artifactPaths?: string[];
  hopCount: number;
  maxHops: number;
  visitedAgentIds: string[];
}

export const RecordedStepSchema = z.object({
  index: z.number().int().min(0),
  timestamp: z.string(),
  action: z.enum(['navigate', 'click', 'fill', 'press', 'submit']),
  url: z.string(),
  selector: z.string().optional(),
  label: z.string().optional(),
  value: z.string().optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  key: z.string().max(120).optional(),
  isSecretPlaceholder: z.boolean().optional(),
});
export type RecordedStep = z.infer<typeof RecordedStepSchema>;

export const TeachRecordingStatusSchema = z.enum(['recording', 'drafted', 'saved']);
export type TeachRecordingStatus = z.infer<typeof TeachRecordingStatusSchema>;

export const TeachTargetSchema = z.enum(['browser', 'desktop_vm']);
export type TeachTarget = z.infer<typeof TeachTargetSchema>;

export interface TeachRecordingRecord {
  id: string;
  agentId: string;
  profileId: string;
  name: string;
  target?: TeachTarget;
  status: TeachRecordingStatus;
  steps: RecordedStep[];
  workflow?: TaughtSkillWorkflow | null;
  draftSkillMd: string;
  savedSkillFilename: string | null;
  createdAt: string;
  updatedAt: string;
}

export const StartTeachInputSchema = z.object({
  agentId: z.string().min(1),
  channelId: z.string().optional(),
  name: z.string().min(1).max(100).optional(),
  startUrl: z.string().url().optional(),
  headless: z.boolean().default(false),
  target: TeachTargetSchema.optional(),
});
export type StartTeachInput = z.infer<typeof StartTeachInputSchema>;

export interface TeachDraftCardPayload {
  recordingId: string;
  agentId: string;
  name: string;
  stepsCount: number;
  status: 'drafted' | 'saved' | 'dismissed';
  draftSkillMd: string;
  suggestedFilename: string;
  savedSkillFilename?: string | null;
  routineId?: string | null;
}

export const SaveTeachSkillInputSchema = z.object({
  filename: z.string().min(1).max(80).regex(/^[a-zA-Z0-9._-]+$/),
  content: z.string().min(1).max(100_000),
  steps: z.array(TaughtSkillStepSchema).max(200).optional(),
  targetKind: TaughtSkillTargetKindSchema.optional(),
  description: z.string().max(1000).optional(),
  createRoutine: z
    .object({
      name: z.string().min(1).max(100),
      cronExpr: z.string().min(5).max(80),
      timezone: z.string().default('UTC'),
    })
    .optional(),
});
export type SaveTeachSkillInput = z.infer<typeof SaveTeachSkillInputSchema>;

export const TableColumnDefSchema = z.object({
  key: z.string().min(1).max(40).regex(/^[a-zA-Z0-9_]+$/),
  label: z.string().min(1).max(60),
  type: z.enum(['text', 'number', 'status', 'date']).default('text'),
  options: z.array(z.string().min(1).max(60)).max(40).optional(),
});
export type TableColumnDef = z.infer<typeof TableColumnDefSchema>;

export const DEFAULT_SHARED_TABLE_STATUS_VALUES: ReadonlySet<string> = new Set([
  'open',
  'closed',
  'pending',
  'todo',
  'to_do',
  'backlog',
  'queued',
  'new',
  'draft',
  'in_progress',
  'running',
  'active',
  'working',
  'review',
  'in_review',
  'blocked',
  'on_hold',
  'paused',
  'waiting',
  'pass',
  'passed',
  'ok',
  'healthy',
  'done',
  'complete',
  'completed',
  'resolved',
  'verified',
  'approved',
  'fixed',
  'shipped',
  'fail',
  'failed',
  'error',
  'denied',
  'rejected',
  'cancelled',
  'canceled',
  'dismissed',
  'skipped',
  'warn',
  'warning',
  'degraded',
  'unknown',
  'low',
  'medium',
  'high',
  'critical',
  'p0',
  'p1',
  'p2',
  'p3',
]);

const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)$/;

function isValidIsoDateString(raw: string): boolean {
  const trimmed = raw.trim();
  const match = ISO_DATE_ONLY_RE.exec(trimmed) ?? ISO_DATETIME_RE.exec(trimmed);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const utcCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day
  ) {
    return false;
  }
  const parsed = Date.parse(trimmed.includes(' ') && !trimmed.includes('T') ? trimmed.replace(' ', 'T') : trimmed);
  return Number.isFinite(parsed);
}

/**
 * Strict schema validation for shared structured table rows.
 * Rejects undeclared column keys and invalid column value types with actionable HTTP 400 errors.
 */
export function validateSharedRowData(
  columns: TableColumnDef[],
  data: Record<string, unknown>,
): Record<string, unknown> {
  const makeError = (msg: string): Error & { statusCode: number } => {
    const err = new Error(msg) as Error & { statusCode: number };
    err.statusCode = 400;
    return err;
  };
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw makeError('Row data must be a plain JSON object matching the table columns.');
  }
  const keys = Object.keys(data);
  if (keys.length === 0) {
    throw makeError('Row data cannot be empty. Provide at least one declared column value.');
  }
  const colMap = new Map(columns.map((c) => [c.key, c]));
  const schemaHint = columns.map((c) => `${c.key} (${c.type}${c.options?.length ? `: ${c.options.join('|')}` : ''})`).join(', ');

  const unknownKeys = keys.filter((k) => !colMap.has(k));
  if (unknownKeys.length > 0) {
    throw makeError(
      `Unknown column key(s): ${unknownKeys.join(', ')}. Valid columns for this table are: ${schemaHint}.`,
    );
  }

  const normalized: Record<string, unknown> = {};
  for (const key of keys) {
    const col = colMap.get(key)!;
    const val = data[key];
    if (val === undefined || val === null) {
      normalized[key] = null;
      continue;
    }
    if (col.type === 'text') {
      if (typeof val !== 'string') {
        throw makeError(`Column "${key}" (text) expected a string or null, got ${typeof val}.`);
      }
      normalized[key] = val;
    } else if (col.type === 'number') {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw makeError(
          `Column "${key}" (number) expected a finite number or null, got ${JSON.stringify(val)}.`,
        );
      }
      normalized[key] = val;
    } else if (col.type === 'date') {
      if (typeof val !== 'string' || !isValidIsoDateString(val)) {
        throw makeError(
          `Column "${key}" (date) expected a valid ISO date/datetime string (e.g. "2026-12-27" or ISO-8601) or null, got ${JSON.stringify(val)}.`,
        );
      }
      normalized[key] = val.trim();
    } else if (col.type === 'status') {
      if (typeof val !== 'string' || val.trim().length === 0) {
        throw makeError(
          `Column "${key}" (status) expected a non-empty status string or null, got ${JSON.stringify(val)}.`,
        );
      }
      const trimmed = val.trim();
      if (col.options && col.options.length > 0) {
        const matched = col.options.find((opt) => opt.toLowerCase() === trimmed.toLowerCase());
        if (!matched) {
          throw makeError(
            `Column "${key}" (status) received invalid value ${JSON.stringify(val)}. Allowed options: ${col.options.join(', ')}.`,
          );
        }
        normalized[key] = matched;
      } else {
        const token = trimmed.toLowerCase().replace(/[\s-]+/g, '_');
        if (!DEFAULT_SHARED_TABLE_STATUS_VALUES.has(token)) {
          throw makeError(
            `Column "${key}" (status) received invalid status ${JSON.stringify(val)}. Use a standard status token (e.g. open, pending, in_progress, pass, fail, done, blocked, resolved, verified, low, medium, high, critical) or define custom column options via table_update_schema.`,
          );
        }
        normalized[key] = trimmed;
      }
    }
  }
  return normalized;
}

export interface SharedTableRecord {
  id: string;
  name: string;
  slug: string;
  description: string;
  columns: TableColumnDef[];
  rowCount: number;
  isScratch?: boolean;
  expiresAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SharedRowRecord {
  id: string;
  tableId: string;
  data: Record<string, unknown>;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export const CreateSharedTableInputSchema = z.object({
  name: z.string().min(1).max(100),
  slug: z.string().min(2).max(64).regex(/^[a-z0-9-]+$/).optional(),
  description: z.string().max(400).default(''),
  columns: z.array(TableColumnDefSchema).min(1).max(20),
  isScratch: z.boolean().optional(),
  expiresAt: z.string().nullable().optional(),
});
export type CreateSharedTableInput = z.infer<typeof CreateSharedTableInputSchema>;

export const UpdateSharedTableInputSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    description: z.string().max(400).optional(),
    columns: z.array(TableColumnDefSchema).min(1).max(20).optional(),
    isScratch: z.boolean().optional(),
    expiresAt: z.string().nullable().optional(),
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.description !== undefined ||
      v.columns !== undefined ||
      v.isScratch !== undefined ||
      v.expiresAt !== undefined,
    {
      message: 'At least one of name, description, columns, isScratch, or expiresAt must be provided',
    },
  );
export type UpdateSharedTableInput = z.infer<typeof UpdateSharedTableInputSchema>;

export const SweepTablesInputSchema = z.object({
  tableIds: z.array(z.string().min(1)).max(100).optional(),
  deleteScratch: z.boolean().optional(),
  deleteExpired: z.boolean().optional(),
  deleteEmpty: z.boolean().optional(),
  olderThanHours: z.number().min(0).max(87_600).optional(),
  dryRun: z.boolean().optional(),
});
export type SweepTablesInput = z.infer<typeof SweepTablesInputSchema>;

export const TableQueryFilterOperatorSchema = z.enum([
  'eq',
  'neq',
  'contains',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'is_empty',
  'is_not_empty',
]);
export type TableQueryFilterOperator = z.infer<typeof TableQueryFilterOperatorSchema>;

export const TableQueryFilterSchema = z.object({
  column: z.string().min(1).max(60),
  operator: TableQueryFilterOperatorSchema.default('eq'),
  value: z.unknown().optional(),
});
export type TableQueryFilter = z.infer<typeof TableQueryFilterSchema>;

export const TableQuerySortSchema = z.object({
  column: z.string().min(1).max(60),
  direction: z.enum(['asc', 'desc']).default('asc'),
});
export type TableQuerySort = z.infer<typeof TableQuerySortSchema>;

export const TableQueryInputSchema = z.object({
  tableId: z.string().min(1).optional(),
  slug: z.string().min(1).optional(),
  filters: z.array(TableQueryFilterSchema).max(50).optional(),
  sort: TableQuerySortSchema.optional(),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(1000).optional(),
});
export type TableQueryInput = z.infer<typeof TableQueryInputSchema>;

export const TableQueryResultSchema = z.object({
  tableId: z.string(),
  rows: z.array(z.custom<SharedRowRecord>()),
  total: z.number().int().min(0),
  offset: z.number().int().min(0),
  limit: z.number().int().min(1).max(1000),
});
export type TableQueryResult = z.infer<typeof TableQueryResultSchema>;

export const SweepTablesResultSchema = z.object({
  dryRun: z.boolean(),
  deletedCount: z.number().int().min(0),
  deletedTables: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      slug: z.string(),
      reason: z.enum(['scratch', 'expired', 'empty', 'selected']),
      rowCount: z.number().int().min(0),
    }),
  ),
  keptCount: z.number().int().min(0),
});
export interface SweepTablesResult {
  dryRun: boolean;
  deletedCount: number;
  deletedTables: Array<{
    id: string;
    name: string;
    slug: string;
    reason: 'scratch' | 'expired' | 'empty' | 'selected';
    rowCount: number;
  }>;
  keptCount: number;
}

export const UpsertSharedRowInputSchema = z.object({
  rowId: z.string().optional(),
  data: z.record(z.string(), z.unknown()),
  createdBy: z.string().default('user'),
});
export type UpsertSharedRowInput = z.infer<typeof UpsertSharedRowInputSchema>;

// ============================================================================
// Agent-Maintained Dashboards (Declarative, Zero-XSS)
// ============================================================================

export const DashboardToneSchema = z.enum(['accent', 'success', 'danger', 'neutral']);
export type DashboardTone = z.infer<typeof DashboardToneSchema>;

export const DashboardSpanSchema = z.union([
  z.literal(3),
  z.literal(4),
  z.literal(6),
  z.literal(8),
  z.literal(12),
]);
export type DashboardSpan = z.infer<typeof DashboardSpanSchema>;

const DashboardWidgetBaseShape = {
  id: z.string().min(1).max(80),
  title: z.string().min(1).max(120),
  span: DashboardSpanSchema.optional(),
  updatedBy: z.string().max(80).optional(),
  updatedAt: z.string().optional(),
};

const KpiWidgetSchema = z.object({
  ...DashboardWidgetBaseShape,
  type: z.literal('kpi'),
  value: z.union([z.string().max(80), z.number()]),
  unit: z.string().max(24).optional(),
  delta: z.string().max(40).optional(),
  trend: z.enum(['up', 'down', 'flat']).optional(),
  tone: DashboardToneSchema.optional(),
  subtitle: z.string().max(160).optional(),
});

const BarChartWidgetSchema = z.object({
  ...DashboardWidgetBaseShape,
  type: z.literal('bar_chart'),
  unit: z.string().max(24).optional(),
  items: z
    .array(
      z.object({
        label: z.string().min(1).max(80),
        value: z.number(),
        tone: DashboardToneSchema.optional(),
      }),
    )
    .max(40)
    .optional(),
  tableSlug: z.string().max(80).optional(),
  labelKey: z.string().max(60).optional(),
  valueKey: z.string().max(60).optional(),
});

const LineChartWidgetSchema = z.object({
  ...DashboardWidgetBaseShape,
  type: z.literal('line_chart'),
  unit: z.string().max(24).optional(),
  tone: DashboardToneSchema.optional(),
  points: z
    .array(
      z.object({
        label: z.string().min(1).max(80),
        value: z.number(),
      }),
    )
    .max(80)
    .optional(),
  tableSlug: z.string().max(80).optional(),
  labelKey: z.string().max(60).optional(),
  valueKey: z.string().max(60).optional(),
});

const TableWidgetSchema = z.object({
  ...DashboardWidgetBaseShape,
  type: z.literal('table'),
  columns: z.array(z.string().max(80)).max(20).optional(),
  rows: z.array(z.array(z.union([z.string().max(400), z.number(), z.boolean(), z.null()]))).max(200).optional(),
  tableSlug: z.string().max(80).optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

const StatusListWidgetSchema = z.object({
  ...DashboardWidgetBaseShape,
  type: z.literal('status_list'),
  items: z
    .array(
      z.object({
        label: z.string().min(1).max(120),
        status: z.enum(['ok', 'warn', 'error', 'info']),
        detail: z.string().max(240).optional(),
      }),
    )
    .max(40),
});

const MarkdownWidgetSchema = z.object({
  ...DashboardWidgetBaseShape,
  type: z.literal('markdown'),
  markdown: z.string().max(8000),
});

export const UsageSpendWidgetSchema = z.object({
  ...DashboardWidgetBaseShape,
  type: z.literal('usage_spend'),
  range: z.enum(['24h', '7d', '30d', 'all']).optional(),
  agentId: z.string().max(120).optional(),
});
export type UsageSpendWidget = z.infer<typeof UsageSpendWidgetSchema>;

export const DashboardWidgetTypeSchema = z.enum([
  'kpi',
  'bar_chart',
  'line_chart',
  'table',
  'status_list',
  'markdown',
  'usage_spend',
]);
export type DashboardWidgetType = z.infer<typeof DashboardWidgetTypeSchema>;

export const DashboardWidgetSchema = z.discriminatedUnion('type', [
  KpiWidgetSchema,
  BarChartWidgetSchema,
  LineChartWidgetSchema,
  TableWidgetSchema,
  StatusListWidgetSchema,
  MarkdownWidgetSchema,
  UsageSpendWidgetSchema,
]);
export type DashboardWidget = z.infer<typeof DashboardWidgetSchema>;

export const DashboardWidgetInputSchema = z.discriminatedUnion('type', [
  KpiWidgetSchema.extend({ id: z.string().min(1).max(80).optional() }),
  BarChartWidgetSchema.extend({ id: z.string().min(1).max(80).optional() }),
  LineChartWidgetSchema.extend({ id: z.string().min(1).max(80).optional() }),
  TableWidgetSchema.extend({ id: z.string().min(1).max(80).optional() }),
  StatusListWidgetSchema.extend({ id: z.string().min(1).max(80).optional() }),
  MarkdownWidgetSchema.extend({ id: z.string().min(1).max(80).optional() }),
  UsageSpendWidgetSchema.extend({ id: z.string().min(1).max(80).optional() }),
]);
export type DashboardWidgetInput = z.infer<typeof DashboardWidgetInputSchema>;

const StrictDashboardWidgetInputSchemas = {
  kpi: KpiWidgetSchema.extend({ id: z.string().min(1).max(80).optional() }).strict(),
  bar_chart: BarChartWidgetSchema.extend({ id: z.string().min(1).max(80).optional() }).strict(),
  line_chart: LineChartWidgetSchema.extend({ id: z.string().min(1).max(80).optional() }).strict(),
  table: TableWidgetSchema.extend({ id: z.string().min(1).max(80).optional() }).strict(),
  status_list: StatusListWidgetSchema.extend({ id: z.string().min(1).max(80).optional() }).strict(),
  markdown: MarkdownWidgetSchema.extend({ id: z.string().min(1).max(80).optional() }).strict(),
  usage_spend: UsageSpendWidgetSchema.extend({ id: z.string().min(1).max(80).optional() }).strict(),
} as const;

const WIDGET_SCHEMA_HINTS: Record<keyof typeof StrictDashboardWidgetInputSchemas, string> = {
  kpi: 'Use "value" (string|number) plus optional "unit", "delta", "trend" ("up"|"down"|"flat"), "tone", "subtitle".',
  bar_chart: 'Use "items": [{ label, value, tone? }] or bind a shared table via "tableSlug" (+ optional "labelKey", "valueKey").',
  line_chart: 'Use "points": [{ label, value }] or bind a shared table via "tableSlug" (+ optional "labelKey", "valueKey").',
  table: 'Use "columns": string[] + "rows": Array<Array<string|number|boolean|null>> or bind a shared table via "tableSlug" (+ optional "limit").',
  status_list: 'Use "items": [{ label, status: "ok"|"warn"|"error"|"info", detail? }].',
  markdown: 'Use "markdown": string (not "content").',
  usage_spend: 'Use optional "range" ("24h"|"7d"|"30d"|"all") and optional "agentId".',
};

/**
 * Strict validation for agent/tool dashboard widget writes.
 * Rejects unrecognized keys (e.g. `data`/`series`/`content`) and missing data sources
 * with actionable hints instead of silently stripping fields.
 */
export function parseStrictDashboardWidgetInput(raw: unknown): DashboardWidgetInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(
      'Widget must be an object with "type" (kpi | bar_chart | line_chart | table | status_list | markdown) and "title".',
    );
  }
  const obj = raw as Record<string, unknown>;
  const type = typeof obj.type === 'string' ? obj.type : '';
  if (!(type in StrictDashboardWidgetInputSchemas)) {
    throw new Error(
      `Invalid widget type "${type || '(missing)'}". Expected one of: kpi, bar_chart, line_chart, table, status_list, markdown.`,
    );
  }
  const widgetType = type as keyof typeof StrictDashboardWidgetInputSchemas;
  const schema = StrictDashboardWidgetInputSchemas[widgetType];
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const unrecognized = parsed.error.issues
      .filter((i) => i.code === 'unrecognized_keys')
      .flatMap((i) => ('keys' in i && Array.isArray(i.keys) ? i.keys.map(String) : []));
    if (unrecognized.length > 0) {
      throw new Error(
        `Unrecognized field(s) for "${widgetType}" widget: ${unrecognized.join(', ')}. ${WIDGET_SCHEMA_HINTS[widgetType]}`,
      );
    }
    const details = parsed.error.issues
      .map((i) => `${i.path.length > 0 ? `${i.path.join('.')}: ` : ''}${i.message}`)
      .join('; ');
    throw new Error(`Invalid "${widgetType}" widget: ${details}. ${WIDGET_SCHEMA_HINTS[widgetType]}`);
  }
  const widget = parsed.data;
  if (widget.type === 'bar_chart') {
    const hasTable = typeof widget.tableSlug === 'string' && widget.tableSlug.trim().length > 0;
    if (!hasTable && !Array.isArray(widget.items)) {
      throw new Error(`Invalid "bar_chart" widget: missing data source. ${WIDGET_SCHEMA_HINTS.bar_chart}`);
    }
  } else if (widget.type === 'line_chart') {
    const hasTable = typeof widget.tableSlug === 'string' && widget.tableSlug.trim().length > 0;
    if (!hasTable && !Array.isArray(widget.points)) {
      throw new Error(`Invalid "line_chart" widget: missing data source. ${WIDGET_SCHEMA_HINTS.line_chart}`);
    }
  } else if (widget.type === 'table') {
    const hasTable = typeof widget.tableSlug === 'string' && widget.tableSlug.trim().length > 0;
    if (!hasTable && !Array.isArray(widget.rows)) {
      throw new Error(`Invalid "table" widget: missing data source. ${WIDGET_SCHEMA_HINTS.table}`);
    }
  }
  return widget;
}

export interface DashboardRecord {
  id: string;
  slug: string;
  title: string;
  description: string;
  ownerAgentId: string | null;
  widgets: DashboardWidget[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export const CreateDashboardInputSchema = z.object({
  title: z.string().min(1).max(120),
  slug: z.string().min(2).max(64).regex(/^[a-z0-9-]+$/).optional(),
  description: z.string().max(500).default(''),
  ownerAgentId: z.string().nullable().optional(),
  widgets: z.array(DashboardWidgetInputSchema).max(40).default([]),
  createdBy: z.string().max(80).default('user'),
});
export type CreateDashboardInput = z.infer<typeof CreateDashboardInputSchema>;

export const UpdateDashboardInputSchema = z.object({
  title: z.string().min(1).max(120).optional(),
  description: z.string().max(500).optional(),
  ownerAgentId: z.string().nullable().optional(),
  widgets: z.array(DashboardWidgetSchema).max(40).optional(),
});
export type UpdateDashboardInput = z.infer<typeof UpdateDashboardInputSchema>;

export const UpsertDashboardWidgetInputSchema = z.object({
  widget: DashboardWidgetInputSchema,
});
export type UpsertDashboardWidgetInput = z.infer<typeof UpsertDashboardWidgetInputSchema>;

export const UsageSpendTotalsSchema = z.object({
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  cachedTokens: z.number().int().min(0),
  totalTokens: z.number().int().min(0),
  estimatedCostUsd: z.number().min(0),
  requestCount: z.number().int().min(0),
});
export type UsageSpendTotals = z.infer<typeof UsageSpendTotalsSchema>;

export const UsageSpendBreakdownRowSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  cachedTokens: z.number().int().min(0),
  totalTokens: z.number().int().min(0),
  estimatedCostUsd: z.number().min(0),
  requestCount: z.number().int().min(0),
});
export type UsageSpendBreakdownRow = z.infer<typeof UsageSpendBreakdownRowSchema>;

export const UsageSpendDailyRowSchema = z.object({
  date: z.string(),
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  cachedTokens: z.number().int().min(0),
  totalTokens: z.number().int().min(0),
  estimatedCostUsd: z.number().min(0),
  requestCount: z.number().int().min(0),
});
export type UsageSpendDailyRow = z.infer<typeof UsageSpendDailyRowSchema>;

export const UsageSpendReportSchema = z.object({
  range: z.string(),
  totals: UsageSpendTotalsSchema,
  byAgent: z.array(UsageSpendBreakdownRowSchema),
  byModel: z.array(UsageSpendBreakdownRowSchema),
  byProvider: z.array(UsageSpendBreakdownRowSchema),
  daily: z.array(UsageSpendDailyRowSchema),
});
export type UsageSpendReport = z.infer<typeof UsageSpendReportSchema>;

export interface DashboardDetailResponse {
  dashboard: DashboardRecord;
  resolvedTables: Record<string, { table: SharedTableRecord; rows: SharedRowRecord[] }>;
}

export interface TelemetryAnalytics {
  jobsByStatus: Array<{ status: string; count: number }>;
  recentJobDurations: Array<{ jobId: string; agentName: string; status: string; durationMs: number }>;
  toolBreakdown: Array<{ toolName: string; count: number }>;
  auditCountsByDecision: Array<{ decision: string; count: number }>;
  totalMessages: number;
  totalMemories: number;
  activeProviders: number;
  totalProviders: number;
  tokenAnalytics?: TokenAnalyticsSummary;
  generatedAt: string;
}

export type BillingMode = 'subscription' | 'api' | 'local' | 'unknown';

export interface TokenUsageWindowStats {
  window: '5h' | '24h' | '7d' | '30d';
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  requestCount: number;
  providerReportedCount: number;
  estimatedCount: number;
}

export interface SubscriptionUsageSummary {
  providerId: string;
  providerName: string;
  providerKind: ProviderKind;
  family: ProviderFamily;
  healthStatus: HealthStatus;
  rateLimitResetAt: string | null;
  warningLevel: 'none' | 'amber' | 'red';
  warningMessage: string | null;
  windows: TokenUsageWindowStats[];
  dataSource: 'local_telemetry';
}

export interface TokenAnalyticsBreakdownRow {
  key: string;
  label: string;
  sublabel?: string;
  billingMode: BillingMode;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  reasoningTokens?: number;
  totalTokens: number;
  estimatedCostUsd: number;
  requestCount: number;
  providerReportedCount: number;
  estimatedCount: number;
}

export interface TokenAnalyticsDailyPoint {
  date: string;
  subscriptionTokens: number;
  apiTokens: number;
  localTokens: number;
  estimatedCostUsd: number;
  requestCount: number;
}

export interface TokenAnalyticsSummary {
  range: '24h' | '7d' | '30d' | 'all';
  billingFilter: 'all' | BillingMode;
  totals: {
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
    reasoningTokens?: number;
    totalTokens: number;
    estimatedCostUsd: number;
    requestCount: number;
    providerReportedCount: number;
    estimatedCount: number;
  };
  byAgent: TokenAnalyticsBreakdownRow[];
  byProvider: TokenAnalyticsBreakdownRow[];
  byModel: TokenAnalyticsBreakdownRow[];
  dailySeries: TokenAnalyticsDailyPoint[];
  pricingUpdatedAt: string;
}

export interface ProviderCliUpdateStatus {
  family: ProviderFamily;
  displayName: string;
  cliCommand: string;
  packageName: string | null;
  method: 'npm_global' | 'official_script';
  installed: boolean;
  currentVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  status: 'up_to_date' | 'update_available' | 'not_installed' | 'check_unavailable' | 'checking' | 'updating' | 'error';
  detail: string | null;
  checkedAt: string | null;
}

export type QueuedMessageMode = 'queue' | 'steer';

export interface QueuedMessageRecord {
  id: string;
  channelId: string;
  agentId: string;
  content: string;
  attachmentIds: string[];
  mode: QueuedMessageMode;
  createdAt: string;
}

export interface RemoteAccessSettings {
  host: string;
  configuredHost: string;
  port: number;
  enabled: boolean;
  lanListen: boolean;
  restartRequired: boolean;
  hasToken: boolean;
  tailscaleHint: string;
}

export const UpdateRemoteAccessInputSchema = z.object({
  enabled: z.boolean().optional(),
  rotateToken: z.boolean().default(false),
  lanListen: z.boolean().optional(),
});
export type UpdateRemoteAccessInput = z.infer<typeof UpdateRemoteAccessInputSchema>;

// ============================================================================
// Mobile Pairing & Paired Devices
// ============================================================================

export const MobileDevicePlatformSchema = z.enum(['android', 'ios', 'web']);
export type MobileDevicePlatform = z.infer<typeof MobileDevicePlatformSchema>;

export interface PairedDeviceRecord {
  id: string;
  deviceName: string;
  platform: MobileDevicePlatform;
  appVersion: string;
  createdAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

export interface PairingSessionPayload {
  v: 1;
  hostName: string;
  urls: string[];
  pairCode: string;
  expiresAt: string;
  daemonVersion: string;
}

export interface PairingSessionResponse {
  sessionId: string;
  hostName: string;
  urls: string[];
  pairCode: string;
  manualCode: string;
  qrPayload: string;
  expiresAt: string;
  daemonVersion: string;
  remoteAuthEnabled: boolean;
}

export const PairDeviceInputSchema = z.object({
  pairCode: z.string().min(4).max(128),
  deviceName: z.string().min(1).max(120),
  platform: MobileDevicePlatformSchema.default('android'),
  appVersion: z.string().max(40).default('0.18.0'),
});
export type PairDeviceInput = z.infer<typeof PairDeviceInputSchema>;

export interface PairDeviceResponse {
  deviceToken: string;
  device: PairedDeviceRecord;
  hostName: string;
  daemonVersion: string;
  remoteAuthEnabled: boolean;
}

export interface AuthStatusResponse {
  remoteAuthEnabled: boolean;
  authenticated: boolean;
  hostName?: string;
  daemonVersion?: string;
  agentCount?: number;
}

// ============================================================================
// Tailscale-Only Mobile Server URL Helpers
// ============================================================================

const TAILSCALE_REJECT_REASON =
  'Only Tailscale URLs (https://*.ts.net or http://100.64.x.x:4040) are allowed.';

const VALID_DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const STRICT_IPV4_RE =
  /^((?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))\.((?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))\.((?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))\.((?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))$/;

function parseStrictIpv4Octets(hostname: string): [number, number, number, number] | null {
  const match = STRICT_IPV4_RE.exec(hostname);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
}

function isTailscaleCgnatIpv4(hostname: string): boolean {
  const octets = parseStrictIpv4Octets(hostname);
  if (!octets) return false;
  const [a, b] = octets;
  return a === 100 && b >= 64 && b <= 127;
}

function isTailscaleDnsHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower.length === 0 || lower.length > 253) return false;
  if (!lower.endsWith('.ts.net')) return false;
  const labels = lower.split('.');
  if (labels.length < 3) return false;
  if (labels[labels.length - 2] !== 'ts' || labels[labels.length - 1] !== 'net') return false;
  return labels.every((label) => VALID_DNS_LABEL_RE.test(label));
}

export function isTailscaleHostname(hostname: string): boolean {
  if (typeof hostname !== 'string' || hostname.length === 0) return false;
  const lower = hostname.toLowerCase();
  return isTailscaleDnsHostname(lower) || isTailscaleCgnatIpv4(lower);
}

export function isAllowedTailscaleMobileUrl(rawUrl: string): {
  ok: boolean;
  kind?: 'tailscale_https' | 'tailscale_ip' | 'loopback';
  reason?: string;
} {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    return { ok: false, reason: TAILSCALE_REJECT_REASON };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: TAILSCALE_REJECT_REASON };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: TAILSCALE_REJECT_REASON };
  }

  const host = parsed.hostname;
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1') {
    return { ok: true, kind: 'loopback' };
  }

  if (isTailscaleCgnatIpv4(host)) {
    return { ok: true, kind: 'tailscale_ip' };
  }

  if (parsed.protocol === 'https:' && isTailscaleDnsHostname(host)) {
    return { ok: true, kind: 'tailscale_https' };
  }

  return { ok: false, reason: TAILSCALE_REJECT_REASON };
}

// ============================================================================
// Telemetry & SSE Events
// ============================================================================

export interface TelemetrySnapshot {
  onlineAgents: number;
  totalAgents: number;
  runningJobs: number;
  pendingApprovals: number;
  scheduledRoutines: number;
  providers: ProviderTelemetry[];
  agents: Array<{ id: string; status: AgentStatus }>;
  timestamp: string;
}

export type SseEvent =
  | { type: 'telemetry_snapshot'; data: TelemetrySnapshot }
  | { type: 'agent_status'; data: { agentId: string; status: AgentStatus } }
  | { type: 'agent_created'; data: AgentRecord }
  | { type: 'agent_updated'; data: AgentRecord }
  | { type: 'provider_telemetry'; data: ProviderTelemetry }
  | { type: 'message_created'; data: MessageRecord }
  | { type: 'message_updated'; data: MessageRecord }
  | { type: 'message_delta'; data: { channelId: string; messageId: string; jobId: string; delta: string; kind: 'text' | 'reasoning' } }
  | { type: 'message_completed'; data: MessageRecord }
  | {
      type: 'status_change';
      data: {
        channelId: string;
        messageId: string;
        jobId: string;
        agentId: string;
        phase: AgentActivityPhase;
        label: string;
        toolName?: string | null;
        modelUsed?: string | null;
        startedAt: string;
        stepCount: number;
      };
    }
  | {
      type: 'thinking_delta';
      data: {
        channelId: string;
        messageId: string;
        jobId: string;
        stepId: string;
        delta: string;
        summary?: string;
      };
    }
  | { type: 'tool_start'; data: { channelId: string; messageId: string; jobId: string; step: MessageActivityStep } }
  | {
      type: 'tool_output';
      data: {
        channelId: string;
        messageId: string;
        jobId: string;
        stepId: string;
        chunk: string;
        stream?: 'stdout' | 'stderr' | 'output';
      };
    }
  | { type: 'tool_end'; data: { channelId: string; messageId: string; jobId: string; step: MessageActivityStep } }
  | {
      type: 'approval_wait';
      data: {
        channelId: string;
        messageId: string;
        jobId: string;
        stepId: string;
        toolName: string;
        label: string;
        scopeSummary: string;
        riskCategory?: RiskCategory | null;
        riskReason?: string | null;
      };
    }
  | {
      type: 'turn_summary';
      data: {
        channelId: string;
        messageId: string;
        jobId: string;
        summary: MessageActivitySummary;
        steps: MessageActivityStep[];
      };
    }
  | { type: 'job_updated'; data: JobRecord }
  | { type: 'audit_logged'; data: AuditLogRecord }
  | { type: 'approval_requested'; data: ApprovalRecord }
  | { type: 'approval_resolved'; data: ApprovalRecord }
  | { type: 'approval_grants_updated'; data: { agentId: string } }
  | { type: 'tool_activity'; data: ToolActivityEvent }
  | { type: 'mcp_status'; data: McpServerRecord }
  | { type: 'notification'; data: NotificationRecord }
  | { type: 'routine_updated'; data: RoutineRecord }
  | { type: 'browser_state'; data: BrowserProfileRecord }
  | { type: 'teach_step_recorded'; data: { recordingId: string; step: RecordedStep; stepCount: number } }
  | { type: 'teach_recording_updated'; data: TeachRecordingRecord }
  | { type: 'teach_recording_removed'; data: { recordingId: string; agentId: string } }
  | { type: 'channel_created'; data: ChannelWithMembers }
  | { type: 'channel_updated'; data: ChannelWithMembers }
  | { type: 'channel_deleted'; data: { channelId: string } }
  | { type: 'channel_cleared'; data: { channelId: string; deletedCount: number } }
  | { type: 'dashboard_updated'; data: DashboardRecord }
  | { type: 'dashboard_deleted'; data: { dashboardId: string } }
  | { type: 'table_updated'; data: { tableId: string; tableSlug: string } }
  | { type: 'env_activity'; data: EnvActivityItem }
  | { type: 'env_file_changed'; data: { agentId: string; scope: 'workspace' | 'shared'; path: string; event: 'created' | 'modified' | 'deleted'; timestamp: string } }
  | { type: 'terminal_state'; data: TerminalSessionState }
  | { type: 'desktop_state'; data: DesktopContainerState }
  | { type: 'desktop_image_build'; data: DesktopImageBuildStatus }
  | { type: 'desktop_takeover_requested'; data: { agentId: string; agentName: string; reason: string; channelId?: string | null } }
  | { type: 'settings_updated'; data: GlobalSettings }
  | {
      type: 'session_changed';
      data: {
        agentId: string;
        channelId: string;
        sessionId: string;
        action: 'fresh' | 'compact' | 'activate' | 'delete';
      };
    }
  | {
      type: 'channel_queue_updated';
      data: {
        channelId: string;
        items: QueuedMessageRecord[];
      };
    }
  | {
      type: 'turn_steered';
      data: {
        channelId: string;
        jobId: string;
        queuedId: string;
        content: string;
      };
    }
  | { type: 'feedback_created'; data: FeedbackReportRecord }
  | { type: 'feedback_updated'; data: FeedbackReportRecord }
  | { type: 'feedback_deleted'; data: { id: string } }
  | {
      type: 'agent_inbox_updated';
      data: {
        toAgentId: string;
        fromAgentId: string;
        messageId: string;
        unreadCount: number;
      };
    }
  | { type: 'agent_message_delivery'; data: AgentMessageDeliveryEvent }
  | { type: 'skill_proposed'; data: { agentId: string; filename: string; name: string } }
  | { type: 'memory_auto_captured'; data: { agentId: string; capturedCount: number; capturedIds?: string[]; skippedReason?: string | null } }
  | { type: 'skill_revision_proposed'; data: SkillRevisionRecord }
  | { type: 'bridge_status_updated'; data: ChatBridgeRecord }
  | { type: 'workflow_run_updated'; data: WorkflowRunRecord }
  | { type: 'error'; data: { channelId?: string; jobId?: string; agentId?: string; providerId?: string; code: string; message: string } };

// ============================================================================
// Wave 10: HTML Cards, Published Sites, Event Subscriptions, Composio, Avatars,
// Chat Bridges, Workflow Canvas & Local Voice
// ============================================================================

export const HtmlCardAttachmentSchema = z.object({
  id: z.string().min(1),
  title: z.string().max(200).default(''),
  html: z.string(),
  heightPx: z.number().int().min(40).max(2000).default(320),
  allowScripts: z.boolean().default(false),
  createdAt: z.string(),
});
export type HtmlCardAttachment = z.infer<typeof HtmlCardAttachmentSchema>;

export const PublishedSiteRecordSchema = z.object({
  id: z.string().min(1),
  slug: z.string().min(1).max(80),
  agentId: z.string().min(1),
  title: z.string(),
  description: z.string().default(''),
  entryFile: z.string().default('index.html'),
  publicAccess: z.boolean().default(false),
  localUrl: z.string(),
  remoteUrl: z.string().nullable(),
  sizeBytes: z.number().int().min(0).default(0),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PublishedSiteRecord = z.infer<typeof PublishedSiteRecordSchema>;

export const PublishSiteInputSchema = z.object({
  slug: z.string().min(1).max(80),
  title: z.string().min(1).max(200),
  description: z.string().max(1000).optional(),
  html: z.string(),
  assetFiles: z.record(z.string(), z.string()).optional(),
});
export type PublishSiteInput = z.infer<typeof PublishSiteInputSchema>;

export const EventSubscriptionRecordSchema = z.object({
  id: z.string().min(1),
  agentId: z.string().min(1),
  channelId: z.string().nullable().optional(),
  jobId: z.string().nullable().optional(),
  eventType: z.enum(['webhook', 'file_change', 'inbox', 'custom']),
  matchKey: z.string(),
  resumePrompt: z.string(),
  status: z.enum(['waiting', 'triggered', 'expired', 'cancelled']),
  expiresAt: z.string().nullable().optional(),
  triggeredAt: z.string().nullable().optional(),
  createdAt: z.string(),
});
export type EventSubscriptionRecord = z.infer<typeof EventSubscriptionRecordSchema>;

export const ComposioCatalogItemSchema = z.object({
  slug: z.string().min(1),
  name: z.string(),
  description: z.string(),
  category: z.string(),
  logoUrl: z.string().nullable().optional(),
  installState: z.enum(['connected', 'enabled', 'available']),
  connectedAccountCount: z.number().int().min(0),
  toolCount: z.number().int().min(0),
});
export type ComposioCatalogItem = z.infer<typeof ComposioCatalogItemSchema>;

export const ComposioCatalogResponseSchema = z.object({
  categories: z.array(z.string()),
  items: z.array(ComposioCatalogItemSchema),
  total: z.number().int().min(0),
  connectedCount: z.number().int().min(0),
  configured: z.boolean(),
});
export type ComposioCatalogResponse = z.infer<typeof ComposioCatalogResponseSchema>;

export const AvatarStateFrameStateSchema = z.enum([
  'idle',
  'working',
  'waiting',
  'typing_a',
  'typing_b',
  'blink',
]);
export type AvatarStateFrameState = z.infer<typeof AvatarStateFrameStateSchema>;

export const AvatarStateFrameDescriptorSchema = z.object({
  state: AvatarStateFrameStateSchema,
  mimeType: z.string().min(1),
  width: z.number().int().min(1),
  height: z.number().int().min(1),
  url: z.string().min(1),
});
export type AvatarStateFrameDescriptor = z.infer<typeof AvatarStateFrameDescriptorSchema>;

export const AgentAvatarFramesResponseSchema = z.object({
  agentId: z.string().min(1),
  modelId: z.string().min(1),
  currentState: AvatarStateFrameStateSchema,
  frames: z.array(AvatarStateFrameDescriptorSchema),
});
export type AgentAvatarFramesResponse = z.infer<typeof AgentAvatarFramesResponseSchema>;

export const ChatBridgePlatformSchema = z.enum(['slack', 'telegram', 'discord', 'whatsapp']);
export type ChatBridgePlatform = z.infer<typeof ChatBridgePlatformSchema>;

export const ChatBridgeStatusSchema = z.enum(['disconnected', 'connecting', 'connected', 'error']);
export type ChatBridgeStatus = z.infer<typeof ChatBridgeStatusSchema>;

export const ChatBridgeRecordSchema = z.object({
  id: z.string().min(1),
  platform: ChatBridgePlatformSchema,
  name: z.string(),
  enabled: z.boolean(),
  status: ChatBridgeStatusSchema,
  defaultAgentId: z.string().nullable().optional(),
  channelId: z.string().nullable().optional(),
  vaultTokenHandle: z.string().nullable().optional(),
  vaultSecretHandle: z.string().nullable().optional(),
  allowApprovals: z.boolean(),
  allowDigestRouting: z.boolean(),
  allowedExternalUsers: z.array(z.string()),
  webhookUrl: z.string().nullable().optional(),
  lastInboundAt: z.string().nullable().optional(),
  lastError: z.string().nullable().optional(),
  config: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ChatBridgeRecord = z.infer<typeof ChatBridgeRecordSchema>;

export const CreateChatBridgeInputSchema = z.object({
  platform: ChatBridgePlatformSchema,
  name: z.string().min(1).max(120),
  enabled: z.boolean().default(true),
  defaultAgentId: z.string().nullable().optional(),
  channelId: z.string().nullable().optional(),
  vaultTokenHandle: z.string().nullable().optional(),
  vaultSecretHandle: z.string().nullable().optional(),
  allowApprovals: z.boolean().default(false),
  allowDigestRouting: z.boolean().default(false),
  allowedExternalUsers: z.array(z.string()).default([]),
  webhookUrl: z.string().nullable().optional(),
  config: z.record(z.string(), z.unknown()).prefault({}),
});
export type CreateChatBridgeInput = z.infer<typeof CreateChatBridgeInputSchema>;

export const UpdateChatBridgeInputSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  enabled: z.boolean().optional(),
  defaultAgentId: z.string().nullable().optional(),
  channelId: z.string().nullable().optional(),
  vaultTokenHandle: z.string().nullable().optional(),
  vaultSecretHandle: z.string().nullable().optional(),
  allowApprovals: z.boolean().optional(),
  allowDigestRouting: z.boolean().optional(),
  allowedExternalUsers: z.array(z.string()).optional(),
  webhookUrl: z.string().nullable().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});
export type UpdateChatBridgeInput = z.infer<typeof UpdateChatBridgeInputSchema>;

export const WorkflowNodeTypeSchema = z.enum(['trigger', 'agent', 'condition', 'approval', 'output']);
export type WorkflowNodeType = z.infer<typeof WorkflowNodeTypeSchema>;

export const WorkflowNodeSchema = z.object({
  id: z.string().min(1),
  type: WorkflowNodeTypeSchema,
  label: z.string(),
  x: z.number().finite(),
  y: z.number().finite(),
  config: z.record(z.string(), z.unknown()).prefault({}),
});
export type WorkflowNode = z.infer<typeof WorkflowNodeSchema>;

export const WorkflowEdgeSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  target: z.string().min(1),
  branch: z.enum(['default', 'true', 'false']).optional(),
});
export type WorkflowEdge = z.infer<typeof WorkflowEdgeSchema>;

export const WorkflowRunStatusSchema = z.enum([
  'running',
  'waiting_approval',
  'completed',
  'failed',
  'cancelled',
]);
export type WorkflowRunStatus = z.infer<typeof WorkflowRunStatusSchema>;

export const WorkflowDefinitionSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  description: z.string().default(''),
  enabled: z.boolean().default(true),
  nodes: z.array(WorkflowNodeSchema).default([]),
  edges: z.array(WorkflowEdgeSchema).default([]),
  lastRunAt: z.string().nullable().optional(),
  lastStatus: WorkflowRunStatusSchema.nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type WorkflowDefinition = z.infer<typeof WorkflowDefinitionSchema>;

export const WorkflowRunRecordSchema = z.object({
  id: z.string().min(1),
  workflowId: z.string().min(1),
  status: WorkflowRunStatusSchema,
  triggerType: z.string(),
  nodeStates: z.record(z.string(), z.unknown()),
  pendingApprovalNodeId: z.string().nullable().optional(),
  startedAt: z.string(),
  finishedAt: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
});
export type WorkflowRunRecord = z.infer<typeof WorkflowRunRecordSchema>;

export const VoiceSettingsSchema = z.object({
  sttProvider: z.enum(['browser_speech', 'local_whisper']).default('browser_speech'),
  whisperCommand: z.string().default('whisper'),
  whisperModel: z.string().default('base'),
  ttsEnabled: z.boolean().default(true),
  ttsVoice: z.string().default(''),
  autoSendOnFinal: z.boolean().default(false),
});
export type VoiceSettings = z.infer<typeof VoiceSettingsSchema>;

export const VoiceStatusSchema = z.object({
  localWhisperAvailable: z.boolean(),
  whisperPath: z.string().nullable(),
  privacyStrictSafe: z.literal(true),
});
export type VoiceStatus = z.infer<typeof VoiceStatusSchema>;

export const VoiceTranscribeResponseSchema = z.object({
  text: z.string(),
  provider: z.enum(['browser_speech', 'local_whisper']),
  durationMs: z.number().min(0),
});
export type VoiceTranscribeResponse = z.infer<typeof VoiceTranscribeResponseSchema>;

// ============================================================================
// UI Theme & Unified Global Settings
// ============================================================================

export const ThemeModeSchema = z.enum(['dark', 'light', 'high-contrast']);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

export const BaseThemeSchema = z.enum(['dark', 'light', 'system', 'high-contrast']);
export type BaseTheme = z.infer<typeof BaseThemeSchema>;

export const BackgroundSourceSchema = z.enum(['none', 'preset', 'image', 'html']);
export type BackgroundSource = z.infer<typeof BackgroundSourceSchema>;

export const BackgroundFitSchema = z.enum(['cover', 'contain', 'tile']);
export type BackgroundFit = z.infer<typeof BackgroundFitSchema>;

export const AvatarMotionSchema = z.enum(['full', 'subtle', 'static']);
export type AvatarMotion = z.infer<typeof AvatarMotionSchema>;

export const ChatDensitySchema = z.enum(['compact', 'comfortable']);
export type ChatDensity = z.infer<typeof ChatDensitySchema>;

export const MemoryCapBehaviorSchema = z.enum(['prune_oldest', 'notify_stop']);
export type MemoryCapBehavior = z.infer<typeof MemoryCapBehaviorSchema>;

export const SkillLearningModeSchema = z.enum(['suggest', 'draft', 'auto']);
export type SkillLearningMode = z.infer<typeof SkillLearningModeSchema>;

export const ApprovalStrictnessSchema = z.enum(['strict', 'balanced']);
export type ApprovalStrictness = z.infer<typeof ApprovalStrictnessSchema>;

export const LogVerbositySchema = z.enum(['error', 'warn', 'info', 'debug']);
export type LogVerbosity = z.infer<typeof LogVerbositySchema>;

export const ACCENT_PRESET_IDS = [
  'slate-blue',
  'emerald',
  'amber',
  'crimson',
  'violet',
  'neutral',
] as const;
export const AccentPresetIdSchema = z.enum([...ACCENT_PRESET_IDS, 'custom']);
export type AccentPresetId = z.infer<typeof AccentPresetIdSchema>;

export const BACKGROUND_PRESET_IDS = [
  'subtle-grid',
  'radial-aurora',
  'dot-matrix',
  'horizon-glow',
  'blueprint-mesh',
] as const;
export const BackgroundPresetIdSchema = z.enum(BACKGROUND_PRESET_IDS);
export type BackgroundPresetId = z.infer<typeof BackgroundPresetIdSchema>;

export const AgentMessageDeliveryStatusSchema = z.enum([
  'woken',
  'queued_for_busy_peer',
  'surfaced_mid_turn',
  'stored_only',
  'skipped_hop_limit',
  'skipped_no_provider',
]);
export type AgentMessageDeliveryStatus = z.infer<typeof AgentMessageDeliveryStatusSchema>;

export const AgentMessageDeliveryEventSchema = z.object({
  fromAgentId: z.string(),
  fromAgentName: z.string(),
  fromAgentSlug: z.string().optional(),
  toAgentId: z.string(),
  toAgentName: z.string(),
  toAgentSlug: z.string().optional(),
  senderChannelId: z.string().nullable().optional(),
  recipientChannelId: z.string().nullable().optional(),
  subject: z.string(),
  deliveryStatus: AgentMessageDeliveryStatusSchema,
  detail: z.string().optional(),
  timestamp: z.string(),
});
export interface AgentMessageDeliveryEvent {
  fromAgentId: string;
  fromAgentName: string;
  fromAgentSlug?: string;
  toAgentId: string;
  toAgentName: string;
  toAgentSlug?: string;
  senderChannelId?: string | null;
  recipientChannelId?: string | null;
  subject: string;
  deliveryStatus: AgentMessageDeliveryStatus;
  detail?: string;
  timestamp: string;
}

export const AgentInboxMessageStatusSchema = z.enum(['unread', 'read', 'archived']);
export type AgentInboxMessageStatus = z.infer<typeof AgentInboxMessageStatusSchema>;

export interface AgentInboxMessageRecord {
  id: string;
  fromAgentId: string;
  fromAgentSlug: string;
  fromAgentName: string;
  toAgentId: string;
  toAgentSlug: string;
  toAgentName: string;
  subject: string;
  body: string;
  payload: Record<string, unknown> | null;
  status: AgentInboxMessageStatus;
  replyToId: string | null;
  createdAt: string;
  readAt: string | null;
}

const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Must be a 6-digit hex color like #60a5fa');

export const AppearanceSettingsSchema = z.object({
  baseTheme: BaseThemeSchema.default('dark'),
  accentPreset: AccentPresetIdSchema.default('slate-blue'),
  accentColor: HexColorSchema.default('#60a5fa'),
  surfaceTint: HexColorSchema.default('#11141b'),
  userBubbleColor: HexColorSchema.default('#1d3557'),
  agentBubbleColor: HexColorSchema.default('#191e29'),
  backgroundSource: BackgroundSourceSchema.default('none'),
  backgroundPresetId: BackgroundPresetIdSchema.default('subtle-grid'),
  backgroundImageId: z.string().max(100).nullable().default(null),
  backgroundHtml: z.string().max(32_000).default(''),
  dimOpacity: z.number().min(0).max(90).default(45),
  blurPx: z.number().min(0).max(24).default(0),
  fitMode: BackgroundFitSchema.default('cover'),
  chatReadabilityShield: z.boolean().default(true),
  chatBubbleOpacity: z.number().int().min(0).max(100).default(72),
  chatBubbleBlurPx: z.number().int().min(0).max(20).default(4),
  chatShieldOpacity: z.number().int().min(0).max(90).default(55),
  surfaceOpacity: z.number().int().min(40).max(100).default(88),
  avatarMotion: AvatarMotionSchema.default('full'),
  chatDensity: ChatDensitySchema.default('comfortable'),
  verboseActivityMode: z.boolean().default(false),
  uiScale: z.number().int().min(80).max(150).default(100),
  textScale: z.number().int().min(85).max(150).default(100),
  spellCheckEnabled: z.boolean().default(true),
  spellCheckLanguages: z.array(z.string().min(2).max(20)).max(5).default([]),
});
export type AppearanceSettings = z.infer<typeof AppearanceSettingsSchema>;
export const AppearanceSettingsPatchSchema = partialWithoutDefaults(AppearanceSettingsSchema);

export const ProviderCompactionDefaultSchema = z.object({
  enabled: z.boolean().default(false),
  compactThresholdPercent: z.number().int().min(15).max(95).default(65),
  compactThresholdTokens: z.number().int().min(256).max(1_900_000).nullable().default(null),
  keepRecentTurns: z.number().int().min(2).max(50).default(8),
});
export type ProviderCompactionDefault = z.infer<typeof ProviderCompactionDefaultSchema>;

export const ContextMemorySettingsSchema = z.object({
  autoCompactEnabled: z.boolean().default(true),
  compactionPreset: CompactionPresetSchema.default('balanced'),
  useLlmCompaction: z.boolean().default(true),
  keepRecentMaxTokens: z.number().int().min(500).max(200_000).default(12_000),
  distillToCoreMemory: z.boolean().default(true),
  toolSchemaMode: ToolSchemaModeSchema.default('lazy'),
  compactThresholdPercent: z.number().int().min(15).max(95).default(60),
  compactThresholdTokens: z.number().int().min(256).max(1_900_000).nullable().default(null),
  keepRecentTurns: z.number().int().min(2).max(50).default(8),
  providerDefaults: z
    .object({
      cloud: ProviderCompactionDefaultSchema.default({
        enabled: false,
        compactThresholdPercent: 65,
        compactThresholdTokens: null,
        keepRecentTurns: 8,
      }),
      local: ProviderCompactionDefaultSchema.default({
        enabled: true,
        compactThresholdPercent: 45,
        compactThresholdTokens: null,
        keepRecentTurns: 6,
      }),
    })
    .default({
      cloud: { enabled: false, compactThresholdPercent: 65, compactThresholdTokens: null, keepRecentTurns: 8 },
      local: { enabled: true, compactThresholdPercent: 45, compactThresholdTokens: null, keepRecentTurns: 6 },
    }),
  maxMemoriesPerAgent: z.number().int().min(20).max(2000).default(256),
  essentialMemoryBudgetBytes: z.number().int().min(512).max(65536).default(8192),
  memoryCapBehavior: MemoryCapBehaviorSchema.default('prune_oldest'),
  autoExtractMemory: z.boolean().default(false),
  autoCaptureMemories: z.boolean().default(true),
  memoryExtractorModel: z.string().max(120).default('agent_own'),
});
export type ContextMemorySettings = z.infer<typeof ContextMemorySettingsSchema>;

export const ProvidersGlobalSettingsSchema = z.object({
  localModelsPaused: z.boolean().default(false),
  autoProbeLocalMs: z.number().int().min(5000).max(600_000).default(30_000),
});
export type ProvidersGlobalSettings = z.infer<typeof ProvidersGlobalSettingsSchema>;

export const SkillsSettingsSchema = z.object({
  learningMode: SkillLearningModeSchema.default('suggest'),
  sharedSkillsEnabled: z.boolean().default(true),
  stripSecretsOnLearn: z.boolean().default(true),
});
export type SkillsSettings = z.infer<typeof SkillsSettingsSchema>;

export const SecuritySettingsSchema = z.object({
  ownerAuthEnabled: z.boolean().default(false),
  ownerPinHint: z.string().max(80).default(''),
  sessionTimeoutMinutes: z.number().int().min(5).max(10_080).default(720),
  vaultIdleLockMinutes: z.number().int().min(1).max(1440).default(30),
  approvalStrictness: ApprovalStrictnessSchema.default('strict'),
  defaultApprovalMode: EffectiveApprovalModeSchema.default('manual'),
  smartAutoAlwaysAskShell: z.boolean().default(false),
  smartAutoAlwaysAskBrowserClick: z.boolean().default(true),
  smartAutoAlwaysAskOutsideWorkspace: z.boolean().default(true),
});
export type SecuritySettings = z.infer<typeof SecuritySettingsSchema>;

export const NotificationsBackupSettingsSchema = z.object({
  desktopToastsEnabled: z.boolean().default(true),
  notifyOnComplete: z.boolean().default(true),
  notifyOnApproval: z.boolean().default(true),
  notifyOnError: z.boolean().default(true),
  notifyOnFeedbackResolved: z.boolean().default(true),
  mutedAgentIds: z.array(z.string().min(1).max(120)).max(200).default([]),
  webhookProvider: z.enum(['none', 'ntfy', 'discord', 'telegram']).default('none'),
  webhookUrl: z.string().max(500).default(''),
  backupSchedule: z.enum(['manual', 'daily', 'weekly']).default('manual'),
  backupRetentionCount: z.number().int().min(1).max(60).default(7),
  lastBackupAt: z.string().nullable().default(null),
  lastBackupPath: z.string().nullable().default(null),
});
export type NotificationsBackupSettings = z.infer<typeof NotificationsBackupSettingsSchema>;

/**
 * Resolves whether background task completion notifications should fire for a given agent,
 * honoring both global `mutedAgentIds` and per-agent `notifyOnCompletion` overrides (#104, #106).
 */
export function shouldNotifyOnAgentTaskCompletion(params: {
  agent: Pick<AgentRecord, 'id' | 'notifyOnCompletion' | 'toolPolicy'>;
  notifications: Pick<NotificationsBackupSettings, 'notifyOnComplete' | 'mutedAgentIds'>;
}): boolean {
  if (params.notifications.mutedAgentIds?.includes(params.agent.id)) {
    return false;
  }
  const agentPref =
    typeof params.agent.notifyOnCompletion === 'boolean'
      ? params.agent.notifyOnCompletion
      : typeof params.agent.toolPolicy?.notifyOnCompletion === 'boolean'
        ? params.agent.toolPolicy.notifyOnCompletion
        : undefined;
  if (agentPref !== undefined) {
    return agentPref;
  }
  return params.notifications.notifyOnComplete !== false;
}

export const FeedbackSubmitModeSchema = z.enum(['auto', 'manual']);
export type FeedbackSubmitMode = z.infer<typeof FeedbackSubmitModeSchema>;

/**
 * Optional built-in relay URL baked into distributed builds so testers can
 * auto-submit bug reports to GitHub Issues with zero setup or tokens.
 * Override per-install via Global Settings > Advanced or CC_FEEDBACK_RELAY_URL.
 */
export const DEFAULT_FEEDBACK_RELAY_URL = 'https://command-center-feedback-relay.cc-feedback-relay.workers.dev';

export const AdvancedSettingsSchema = z.object({
  screencastMaxFps: z.number().int().min(1).max(30).default(15),
  screencastQuality: z.number().int().min(20).max(95).default(72),
  maxImageUploadMb: z.number().int().min(1).max(50).default(10),
  maxFileUploadMb: z.number().int().min(1).max(100).default(20),
  logVerbosity: LogVerbositySchema.default('info'),
  feedbackGithubRepo: z.string().trim().max(200).default(''),
  feedbackGithubSubmitMode: FeedbackSubmitModeSchema.default('auto'),
  feedbackGithubVaultHandle: z.string().trim().max(120).default(''),
  feedbackRelayUrl: z.string().trim().max(500).default(''),
});
export type AdvancedSettings = z.infer<typeof AdvancedSettingsSchema>;

export const DesktopEnvironmentsSettingsSchema = z.object({
  imageName: z.string().min(1).max(160).default('command-center-desktop:latest'),
  defaultIdleTimeoutMinutes: z.number().int().min(1).max(1440).default(15),
  defaultMemoryLimitMb: z.number().int().min(512).max(32768).default(2048),
  defaultCpuCores: z.number().min(0.5).max(16).default(2),
  pidsLimit: z.number().int().min(64).max(4096).default(256),
  maxConcurrentDesktops: z.number().int().min(1).max(16).default(2),
  stopDesktopsOnGamingMode: z.boolean().default(true),
  autoBuildImageOnStartup: z.boolean().default(true),
  vncQuality: z.number().int().min(0).max(9).default(6),
  vncMaxFps: z.number().int().min(1).max(30).default(15),
  screenWidth: z.number().int().min(800).max(1920).default(1280),
  screenHeight: z.number().int().min(600).max(1200).default(800),
  sandboxPolicy: SandboxPolicySettingsSchema.prefault({}),
});
export type DesktopEnvironmentsSettings = z.infer<typeof DesktopEnvironmentsSettingsSchema>;

export const ComposioDefaultAgentAccessSchema = z.enum([
  'all_enabled_toolkits',
  'per_agent_opt_in',
]);
export type ComposioDefaultAgentAccess = z.infer<typeof ComposioDefaultAgentAccessSchema>;

export const ComposioSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  baseUrl: z.string().default('https://backend.composio.dev/api/v3'),
  userId: z.string().default('command-center-owner'),
  orgId: z.string().default(''),
  projectId: z.string().default(''),
  vaultKeyHandle: z.string().default(''),
  enabledToolkits: z.array(z.string()).default([]),
  defaultAgentAccess: ComposioDefaultAgentAccessSchema.default('all_enabled_toolkits'),
});
export type ComposioSettings = z.infer<typeof ComposioSettingsSchema>;

export const AgentComposioPolicySchema = z.object({
  mode: z.enum(['inherit', 'enabled', 'disabled']).default('inherit'),
  allowedToolkits: z.array(z.string()).default([]),
  allowedTools: z.array(z.string()).default([]),
});
export type AgentComposioPolicy = z.infer<typeof AgentComposioPolicySchema>;

export interface ComposioToolkitRecord {
  slug: string;
  name: string;
  description: string;
  logo: string | null;
  categories: string[];
  authSchemes: string[];
  noAuth: boolean;
}

export interface ComposioConnectedAccountRecord {
  id: string;
  toolkitSlug: string;
  status: string;
  authConfigId: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface ComposioToolRecord {
  slug: string;
  toolkitSlug: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  inferredRiskTier: RiskTier;
}

export interface ComposioConnectLinkResult {
  toolkitSlug: string;
  authConfigId: string;
  connectedAccountId: string | null;
  redirectUrl: string;
}

export interface ComposioSessionResult {
  sessionId: string;
  mcpUrl: string;
  tools: string[];
  mcpServerId?: string;
}

export interface ComposioStatusSnapshot {
  enabled: boolean;
  configured: boolean;
  hasVaultApiKey: boolean;
  vaultKeyHandle: string | null;
  baseUrl: string;
  userId: string;
  orgId?: string | null;
  projectId?: string | null;
  enabledToolkits: string[];
  defaultAgentAccess: ComposioDefaultAgentAccess;
  healthStatus: HealthStatus;
  healthDetail: string | null;
  lastLatencyMs: number | null;
  connectedAccounts: ComposioConnectedAccountRecord[];
  connectedAccountCount: number;
}

export interface ComposioBrowserAuthSession {
  id: string;
  code: string;
  verificationUrl: string;
  scope: 'project' | 'user';
  status: 'pending' | 'linked' | 'expired' | 'failed' | 'cancelled';
  accountEmail: string | null;
  error: string | null;
  expiresAt: string;
  createdAt: string;
}

export const GlobalSettingsSchema = z.object({
  appearance: AppearanceSettingsSchema.prefault({}),
  contextMemory: ContextMemorySettingsSchema.prefault({}),
  providers: ProvidersGlobalSettingsSchema.prefault({}),
  composio: ComposioSettingsSchema.prefault({}),
  skills: SkillsSettingsSchema.prefault({}),
  security: SecuritySettingsSchema.prefault({}),
  notificationsBackup: NotificationsBackupSettingsSchema.prefault({}),
  desktopEnvironments: DesktopEnvironmentsSettingsSchema.prefault({}),
  advanced: AdvancedSettingsSchema.prefault({}),
  updatedAt: z.string().optional(),
});
export type GlobalSettings = z.infer<typeof GlobalSettingsSchema>;

export const GlobalSettingsSectionSchema = z.enum([
  'appearance',
  'contextMemory',
  'providers',
  'composio',
  'skills',
  'security',
  'notificationsBackup',
  'desktopEnvironments',
  'advanced',
]);
export type GlobalSettingsSection = z.infer<typeof GlobalSettingsSectionSchema>;

export const GlobalSettingsPatchSchema = z.object({
  appearance: AppearanceSettingsPatchSchema.optional(),
  contextMemory: z
    .object({
      autoCompactEnabled: z.boolean().optional(),
      compactThresholdPercent: z.number().int().min(15).max(95).optional(),
      compactThresholdTokens: z.number().int().min(256).max(1_900_000).nullable().optional(),
      keepRecentTurns: z.number().int().min(2).max(50).optional(),
      providerDefaults: z
        .object({
          cloud: partialWithoutDefaults(ProviderCompactionDefaultSchema).optional(),
          local: partialWithoutDefaults(ProviderCompactionDefaultSchema).optional(),
        })
        .optional(),
      maxMemoriesPerAgent: z.number().int().min(20).max(2000).optional(),
      essentialMemoryBudgetBytes: z.number().int().min(512).max(65536).optional(),
      memoryCapBehavior: MemoryCapBehaviorSchema.optional(),
      autoExtractMemory: z.boolean().optional(),
      autoCaptureMemories: z.boolean().optional(),
      memoryExtractorModel: z.string().max(120).optional(),
    })
    .optional(),
  providers: partialWithoutDefaults(ProvidersGlobalSettingsSchema).optional(),
  composio: partialWithoutDefaults(ComposioSettingsSchema).optional(),
  skills: partialWithoutDefaults(SkillsSettingsSchema).optional(),
  security: partialWithoutDefaults(SecuritySettingsSchema).optional(),
  notificationsBackup: partialWithoutDefaults(NotificationsBackupSettingsSchema).optional(),
  desktopEnvironments: partialWithoutDefaults(DesktopEnvironmentsSettingsSchema)
    .extend({
      sandboxPolicy: SandboxPolicySettingsPatchSchema.optional(),
    })
    .optional(),
  advanced: partialWithoutDefaults(AdvancedSettingsSchema).optional(),
});
export type GlobalSettingsPatch = z.infer<typeof GlobalSettingsPatchSchema>;

export interface BackgroundAssetRecord {
  id: string;
  filename: string;
  storedName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export const UploadBackgroundInputSchema = z.object({
  filename: z.string().min(1).max(200),
  mimeType: z.string().min(1).max(80),
  dataBase64: z.string().min(1),
});
export type UploadBackgroundInput = z.infer<typeof UploadBackgroundInputSchema>;

// ─── Feedback Hub (Bug Reports & Feature Requests) ──────────────────────────

export const FeedbackKindSchema = z.enum(['bug', 'feature']);
export type FeedbackKind = z.infer<typeof FeedbackKindSchema>;

export const FeedbackSeveritySchema = z.enum(['low', 'medium', 'high', 'critical']);
export type FeedbackSeverity = z.infer<typeof FeedbackSeveritySchema>;

export const FeedbackStatusSchema = z.enum(['open', 'triaged', 'resolved', 'dismissed']);
export type FeedbackStatus = z.infer<typeof FeedbackStatusSchema>;

export interface FeedbackDiagnostics {
  appVersion: string;
  platform: string;
  arch: string;
  agentEnvMode?: string | null;
  providerId?: string | null;
  modelId?: string | null;
  activeTier1ProviderId?: string | null;
  activeTier2ProviderId?: string | null;
  engineKind?: string | null;
  engineName?: string | null;
  engineAvailable?: boolean | null;
  engineInstalled?: boolean | null;
  capturedAt: string;
}

export interface FeedbackReportRecord {
  id: string;
  kind: FeedbackKind;
  title: string;
  summary: string;
  stepsToReproduce: string | null;
  expectedBehavior: string | null;
  actualBehavior: string | null;
  proposedSolution: string | null;
  severity: FeedbackSeverity;
  component: string | null;
  status: FeedbackStatus;
  agentId: string | null;
  agentName: string | null;
  channelId: string | null;
  source: 'agent' | 'user';
  diagnostics: FeedbackDiagnostics | null;
  githubIssueUrl: string | null;
  githubIssueNumber: number | null;
  resolvedVersion?: string | null;
  resolvedAt?: string | null;
  resolvedIssueNumber?: number | null;
  completionSeenAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export const CreateFeedbackReportInputSchema = z.object({
  kind: FeedbackKindSchema,
  title: z.string().trim().min(3).max(200),
  summary: z.string().trim().min(3).max(4000),
  stepsToReproduce: z.string().trim().max(4000).optional().nullable(),
  expectedBehavior: z.string().trim().max(2000).optional().nullable(),
  actualBehavior: z.string().trim().max(2000).optional().nullable(),
  proposedSolution: z.string().trim().max(4000).optional().nullable(),
  severity: FeedbackSeveritySchema.default('medium'),
  component: z.string().trim().max(120).optional().nullable(),
  agentId: z.string().trim().max(120).optional().nullable(),
  channelId: z.string().trim().max(120).optional().nullable(),
  includeDiagnostics: z.boolean().default(true),
});
export type CreateFeedbackReportInput = z.infer<typeof CreateFeedbackReportInputSchema>;

export const UpdateFeedbackReportInputSchema = z.object({
  status: FeedbackStatusSchema.optional(),
  severity: FeedbackSeveritySchema.optional(),
  title: z.string().trim().min(3).max(200).optional(),
  summary: z.string().trim().max(4000).min(3).optional(),
  component: z.string().trim().max(120).nullable().optional(),
  githubIssueUrl: z.string().trim().max(500).nullable().optional(),
  githubIssueNumber: z.number().int().positive().nullable().optional(),
  resolvedVersion: z.string().trim().max(40).nullable().optional(),
  resolvedAt: z.string().trim().max(64).nullable().optional(),
  resolvedIssueNumber: z.number().int().positive().nullable().optional(),
  completionSeenAt: z.string().trim().max(64).nullable().optional(),
});
export type UpdateFeedbackReportInput = z.infer<typeof UpdateFeedbackReportInputSchema>;

export const MarkFeedbackCompletionSeenInputSchema = z.object({
  reportIds: z.array(z.string().min(1)).max(200).optional(),
  markAll: z.boolean().optional(),
});
export type MarkFeedbackCompletionSeenInput = z.infer<
  typeof MarkFeedbackCompletionSeenInputSchema
>;

export function isFeedbackCompletionUnseen(
  report: Pick<FeedbackReportRecord, 'status' | 'completionSeenAt'>,
): boolean {
  return report.status === 'resolved' && !report.completionSeenAt;
}

export function countUnseenCompletedFeedbackReports(
  reports: ReadonlyArray<Pick<FeedbackReportRecord, 'status' | 'completionSeenAt'>>,
): number {
  let count = 0;
  for (const r of reports) {
    if (isFeedbackCompletionUnseen(r)) count += 1;
  }
  return count;
}

export interface DiskUsageBreakdown {
  sqliteBytes: number;
  uploadsBytes: number;
  backgroundsBytes: number;
  browserProfilesBytes: number;
  desktopHomesBytes: number;
  backupsBytes: number;
  totalBytes: number;
}

export interface EffectiveCompactionPolicy {
  source: 'global' | 'global_provider' | 'custom';
  autoCompactEnabled: boolean;
  compactionPreset: CompactionPreset;
  useLlmCompaction: boolean;
  keepRecentMaxTokens: number;
  distillToCoreMemory: boolean;
  toolSchemaMode: ToolSchemaMode;
  maxContextTokens: number | null;
  compactThresholdPercent: number;
  compactThresholdTokens: number | null;
  keepRecentTurns: number;
  excludeFromAutoReset: boolean;
}

export interface AgentCompactionStatus {
  agentId: string;
  agentName: string;
  mode: 'inherit' | 'custom';
  isLocalProvider: boolean;
  effective: EffectiveCompactionPolicy;
}

export const AgentSessionStatusSchema = z.enum(['active', 'archived']);
export type AgentSessionStatus = z.infer<typeof AgentSessionStatusSchema>;

export interface AgentSessionRecord {
  id: string;
  agentId: string;
  channelId: string;
  title: string;
  status: AgentSessionStatus;
  compactedSummary: string | null;
  compactedUpToMsgId: string | null;
  compactedAt: string | null;
  compactedTurnCount: number;
  lastProviderInputTokens?: number | null;
  lastProviderOutputTokens?: number | null;
  lastProviderCachedTokens?: number | null;
  lastUsageAt?: string | null;
  usageSource?: 'provider' | 'estimated' | null;
  messageCount: number;
  preview: string | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export interface AgentContextUsage {
  agentId: string;
  sessionId: string | null;
  currentTokens: number;
  thresholdTokens: number;
  maxContextTokens: number;
  percentUsed: number;
  thresholdPercentUsed: number;
  estimatedTotalTokens: number;
  level: 'green' | 'amber' | 'red';
  policySource: 'global' | 'provider_default' | 'custom';
  autoCompactEnabled: boolean;
  keepRecentTurns: number;
  uncompactedMessageCount: number;
  totalMessageCount: number;
  conversationalMessageCount?: number;
  compactedMessageCount?: number;
  systemMessageCount?: number;
  compactedTurnCount: number;
  hasCompactedSummary: boolean;
  usageSource?: 'provider' | 'estimated';
  providerInputTokens?: number | null;
  providerOutputTokens?: number | null;
  providerCachedTokens?: number | null;
  breakdown?: {
    systemBaselineTokens: number;
    compactedSummaryTokens: number;
    messagesAndMediaTokens: number;
    providerOverheadTokens?: number;
  };
}

export interface AgentSessionsSnapshot {
  activeSession: AgentSessionRecord;
  archivedSessions: AgentSessionRecord[];
  contextUsage: AgentContextUsage;
}

export const FreshChatInputSchema = z.object({
  carryOverSummary: z.boolean().default(false),
  title: z.string().max(120).optional(),
});
export type FreshChatInput = z.infer<typeof FreshChatInputSchema>;

export const CompactSessionInputSchema = z.object({
  keepRecentTurns: z.number().int().min(0).max(50).optional(),
  focusNote: z.string().max(400).optional(),
});
export type CompactSessionInput = z.infer<typeof CompactSessionInputSchema>;

export interface CompactSessionResult {
  compacted: boolean;
  session: AgentSessionRecord;
  droppedMessages: number;
  keptMessages: number;
  beforeTokens: number;
  afterTokens: number;
  summary: string | null;
  compactionMethod?: 'llm' | 'heuristic';
  distilledFactsCount?: number;
  contextUsage: AgentContextUsage;
}

export function resolveEffectiveCompactionPolicy(
  agent: Pick<AgentRecord, 'toolPolicy'>,
  settings: GlobalSettings,
  isLocalProvider: boolean,
): EffectiveCompactionPolicy {
  const raw = agent.toolPolicy?.contextCompaction as Partial<AgentContextCompactionPolicy> | undefined;
  const globalCm = settings.contextMemory;
  const provDefault = isLocalProvider ? globalCm.providerDefaults.local : globalCm.providerDefaults.cloud;

  const applyPreset = (base: Omit<EffectiveCompactionPolicy, 'compactionPreset'> & { compactionPreset: CompactionPreset }): EffectiveCompactionPolicy => {
    if (base.compactionPreset === 'aggressive') {
      return {
        ...base,
        compactThresholdPercent: Math.min(base.compactThresholdPercent, 45),
        keepRecentMaxTokens: Math.min(base.keepRecentMaxTokens, 4_000),
        keepRecentTurns: Math.min(base.keepRecentTurns, 4),
      };
    }
    if (base.compactionPreset === 'lossless') {
      return {
        ...base,
        compactThresholdPercent: Math.max(base.compactThresholdPercent, 75),
        keepRecentMaxTokens: Math.max(base.keepRecentMaxTokens, 24_000),
      };
    }
    return base;
  };

  if (raw?.mode === 'custom') {
    return applyPreset({
      source: 'custom',
      autoCompactEnabled: raw.autoCompactEnabled ?? globalCm.autoCompactEnabled,
      compactionPreset: raw.compactionPreset ?? globalCm.compactionPreset ?? 'balanced',
      useLlmCompaction: raw.useLlmCompaction ?? globalCm.useLlmCompaction ?? true,
      keepRecentMaxTokens: raw.keepRecentMaxTokens ?? globalCm.keepRecentMaxTokens ?? 12_000,
      distillToCoreMemory: raw.distillToCoreMemory ?? globalCm.distillToCoreMemory ?? true,
      toolSchemaMode: raw.toolSchemaMode ?? globalCm.toolSchemaMode ?? 'lazy',
      maxContextTokens: raw.maxContextTokens ?? null,
      compactThresholdPercent: raw.compactThresholdPercent ?? globalCm.compactThresholdPercent,
      compactThresholdTokens: raw.compactThresholdTokens !== undefined ? raw.compactThresholdTokens : globalCm.compactThresholdTokens,
      keepRecentTurns: raw.keepRecentTurns ?? globalCm.keepRecentTurns,
      excludeFromAutoReset: Boolean(raw.excludeFromAutoReset),
    });
  }

  if (provDefault?.enabled) {
    return applyPreset({
      source: 'global_provider',
      autoCompactEnabled: globalCm.autoCompactEnabled,
      compactionPreset: globalCm.compactionPreset ?? 'balanced',
      useLlmCompaction: globalCm.useLlmCompaction ?? true,
      keepRecentMaxTokens: globalCm.keepRecentMaxTokens ?? 12_000,
      distillToCoreMemory: globalCm.distillToCoreMemory ?? true,
      toolSchemaMode: globalCm.toolSchemaMode ?? 'lazy',
      maxContextTokens: null,
      compactThresholdPercent: provDefault.compactThresholdPercent,
      compactThresholdTokens: provDefault.compactThresholdTokens,
      keepRecentTurns: provDefault.keepRecentTurns,
      excludeFromAutoReset: Boolean(raw?.excludeFromAutoReset),
    });
  }

  return applyPreset({
    source: 'global',
    autoCompactEnabled: globalCm.autoCompactEnabled,
    compactionPreset: globalCm.compactionPreset ?? 'balanced',
    useLlmCompaction: globalCm.useLlmCompaction ?? true,
    keepRecentMaxTokens: globalCm.keepRecentMaxTokens ?? 12_000,
    distillToCoreMemory: globalCm.distillToCoreMemory ?? true,
    toolSchemaMode: globalCm.toolSchemaMode ?? 'lazy',
    maxContextTokens: null,
    compactThresholdPercent: globalCm.compactThresholdPercent,
    compactThresholdTokens: globalCm.compactThresholdTokens,
    keepRecentTurns: globalCm.keepRecentTurns,
    excludeFromAutoReset: Boolean(raw?.excludeFromAutoReset),
  });
}
