import type {
  HealthStatus,
  ModelCatalogEntry,
  ProviderKind,
  ProviderRuntimeProbe,
  ReasoningEffort,
} from '@command-center/shared';

export interface ProviderCapabilities {
  streaming: boolean;
  nativeToolLoop: boolean;
  supportsVision: boolean;
  supportsTools: boolean;
  supportsReasoningEffort: boolean;
  maxContextTokens: number;
  isLocal: boolean;
}

export interface ToolCallRef {
  callId: string;
  name: string;
  args: Record<string, unknown>;
  argsParseError?: string;
  rawArgsText?: string;
}

export interface MessageImagePart {
  attachmentId: string;
  filename: string;
  mimeType: string;
  dataBase64: string;
  localPath: string;
}

export interface NormalizedMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  images?: MessageImagePart[];
  toolCalls?: ToolCallRef[];
  toolCallId?: string;
  toolName?: string;
}

export interface ToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolAuthRequest {
  callId: string;
  toolName: string;
  kind?: string;
  title?: string;
  args: Record<string, unknown>;
  options?: Array<{ optionId: string; name: string; kind: string }>;
  accountScope?: string;
}

export interface ToolAuthDecision {
  allowed: boolean;
  selectedOptionId?: string;
  reason?: string;
}

export interface AcpBridgeSessionRegistration {
  sessionKey: string;
  mcpServerConfig: Record<string, unknown>;
  dispose: () => void;
}

export interface AcpBridgeHandle {
  createSession(opts: {
    supportsHttpMcp: boolean;
    channelKind?: 'dm' | 'room';
    quietExitEnabled?: boolean;
  }): AcpBridgeSessionRegistration | null;
  bindTurn(sessionKey: string): () => void;
}

export interface AgentTurnRequest {
  runId: string;
  agentId: string;
  channelId?: string;
  sessionEphemeral?: boolean;
  toolSignature?: string;
  acpBridge?: AcpBridgeHandle;
  workspaceDir: string;
  systemPrompt: string;
  systemPromptStatic?: string;
  systemPromptDynamic?: string;
  messages: NormalizedMessage[];
  tools: ToolDescriptor[];
  modelOverride?: string;
  reasoningEffort?: ReasoningEffort | null;
  signal: AbortSignal;
  onToolAuthorization: (req: ToolAuthRequest) => Promise<ToolAuthDecision>;
}

export type TurnEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'reasoning_delta'; text: string }
  | {
      type: 'tool_call_requested';
      callId: string;
      name: string;
      kind?: string;
      title?: string;
      args: Record<string, unknown>;
      argsParseError?: string;
      rawArgsText?: string;
    }
  | {
      type: 'tool_call_updated';
      callId: string;
      status?: 'running' | 'completed' | 'failed';
      title?: string;
      output?: string;
    }
  | { type: 'tool_call_result'; callId: string; output: string; tainted: boolean }
  | {
      type: 'usage';
      inputTokens?: number;
      outputTokens?: number;
      cachedTokens?: number;
      reasoningTokens?: number;
      cachedIncludedInInput?: boolean;
      reasoningIncludedInOutput?: boolean;
      cacheCreationTokens?: number;
      scope?: 'step' | 'turn_total' | 'context_window';
      model: string;
    }
  | { type: 'completed'; finishReason: 'stop' | 'quiet_exit' | 'cancelled'; model?: string }
  | { type: 'error'; code: string; message: string; retryable: boolean; retryAfterSec?: number };

export interface HealthCheckResult {
  ok: boolean;
  latencyMs: number;
  status?: HealthStatus;
  rateLimitResetAt?: string | null;
  models?: string[];
  detail?: string;
  runtimeProbe?: ProviderRuntimeProbe;
}

export interface SlotMetrics {
  activeSlots: number;
  maxSlots: number;
  queuedRequests: number;
}

export interface ModelProviderAdapter {
  readonly id: string;
  readonly name: string;
  readonly kind: ProviderKind;
  readonly capabilities: ProviderCapabilities;

  checkHealth(): Promise<HealthCheckResult>;
  executeTurn(req: AgentTurnRequest): AsyncGenerator<TurnEvent>;
  getSlotMetrics(): SlotMetrics;
  refreshModels?(): Promise<ModelCatalogEntry[]>;
  getModelCatalog?(): ModelCatalogEntry[];
  seedModelCatalog?(models: ModelCatalogEntry[]): void;
  getRuntimeProbe?(): ProviderRuntimeProbe;
  getPooledSessionCount?(): number;
  hasActivePersistentSession?(agentId: string): boolean;
  invalidateAgentSessions?(agentId: string): Promise<number>;
  resetPool?(): Promise<number>;
  dispose?(): Promise<void>;
}
