import { OpenCodeApiConfigSchema, type ModelCatalogEntry, type ProviderRuntimeProbe } from '@command-center/shared';
import type { VaultService } from '../vault/vaultService.js';
import { classifyProviderHttpError, resolveProviderApiKey } from './providerCatalog.js';
import { SlotSemaphore } from './slotSemaphore.js';
import { parseToolCallArguments } from './toolCallValidation.js';
import type {
  AgentTurnRequest,
  HealthCheckResult,
  ModelProviderAdapter,
  ProviderCapabilities,
  SlotMetrics,
  TurnEvent,
} from './types.js';

export const OPENCODE_DEFAULT_BASE_URL = 'https://opencode.ai/zen/v1';

export const OPENCODE_FREE_MODELS: ModelCatalogEntry[] = [
  {
    id: 'opencode/big-pickle',
    label: 'OpenCode Big Pickle (Free)',
    contextWindow: 200_000,
    supportsVision: false,
    supportsTools: true,
    supportsReasoningEffort: false,
    isFree: true,
    pricingTier: 'free',
  },
  {
    id: 'opencode/grok-code',
    label: 'OpenCode Grok Code (Free)',
    contextWindow: 200_000,
    supportsVision: false,
    supportsTools: true,
    supportsReasoningEffort: false,
    isFree: true,
    pricingTier: 'free',
  },
  {
    id: 'opencode/minimax-m2.5-free',
    label: 'MiniMax M2.5 Free (OpenCode)',
    contextWindow: 128_000,
    supportsVision: false,
    supportsTools: true,
    supportsReasoningEffort: false,
    isFree: true,
    pricingTier: 'free',
  },
  {
    id: 'opencode/glm-4.7-free',
    label: 'GLM 4.7 Free (OpenCode)',
    contextWindow: 128_000,
    supportsVision: false,
    supportsTools: true,
    supportsReasoningEffort: false,
    isFree: true,
    pricingTier: 'free',
  },
];

const NON_CHAT_MODEL_RE = /(embed|whisper|flux|stable-diffusion|sdxl|sd3|rerank|tts|audio-only|imagen|moderation|guard)/i;
const FREE_MODEL_HINT_RE = /(free|pickle|grok-code|:free)$/i;

function mapOpenCodeModel(m: { id?: string; name?: string; context_length?: number; is_free?: boolean }): ModelCatalogEntry | null {
  const id = (m.id || '').trim();
  if (!id || NON_CHAT_MODEL_RE.test(id)) return null;
  const curated = OPENCODE_FREE_MODELS.find((c) => c.id.toLowerCase() === id.toLowerCase());
  if (curated) {
    return {
      ...curated,
      label: m.name?.trim() || curated.label,
      contextWindow:
        typeof m.context_length === 'number' && m.context_length > 0 ? m.context_length : curated.contextWindow,
    };
  }
  const isFree = m.is_free === true || id.startsWith('opencode/') || FREE_MODEL_HINT_RE.test(id);
  return {
    id,
    label: m.name?.trim() || id,
    contextWindow: typeof m.context_length === 'number' && m.context_length > 0 ? m.context_length : 128_000,
    supportsVision: /(vision|vl|gpt-4o|gemini)/i.test(id),
    supportsTools: true,
    supportsReasoningEffort: /(reason|think|o3|o4|r1)/i.test(id),
    isFree,
    pricingTier: isFree ? 'free' : 'paid',
  };
}

function normalizeBaseUrl(url: string): string {
  const clean = url.replace(/\/+$/, '');
  return clean || OPENCODE_DEFAULT_BASE_URL;
}

export class OpenCodeApiAdapter implements ModelProviderAdapter {
  public readonly id: string;
  public readonly name: string;
  public readonly kind = 'opencode' as const;
  public readonly capabilities: ProviderCapabilities;

  private readonly baseUrl: string;
  private readonly defaultModel: string;
  private readonly rawConfig: { apiKey?: string; vaultKeyHandle?: string; apiKeyEnv?: string };
  private readonly semaphore: SlotSemaphore;
  private cachedModels: ModelCatalogEntry[] = OPENCODE_FREE_MODELS;

  constructor(
    id: string,
    name: string,
    rawConfig: Record<string, unknown>,
    maxSlots: number,
    onSlotChange?: (metrics: SlotMetrics) => void,
    private readonly vault?: VaultService,
  ) {
    const cfg = OpenCodeApiConfigSchema.parse(rawConfig);
    this.id = id;
    this.name = name;
    this.baseUrl = normalizeBaseUrl(cfg.baseUrl);
    this.defaultModel = cfg.model || 'opencode/big-pickle';
    this.rawConfig = cfg;
    const meta = OPENCODE_FREE_MODELS.find((m) => m.id.toLowerCase() === this.defaultModel.toLowerCase());
    this.capabilities = {
      streaming: true,
      nativeToolLoop: false,
      supportsVision: meta?.supportsVision ?? false,
      supportsTools: meta?.supportsTools ?? true,
      supportsReasoningEffort: meta?.supportsReasoningEffort ?? false,
      maxContextTokens: meta?.contextWindow ?? 200_000,
      isLocal: false,
    };
    if (!this.cachedModels.some((m) => m.id.toLowerCase() === this.defaultModel.toLowerCase())) {
      this.cachedModels = [
        {
          id: this.defaultModel,
          label: this.defaultModel,
          contextWindow: 128_000,
          supportsVision: false,
          supportsTools: true,
          supportsReasoningEffort: false,
          isFree: true,
          pricingTier: 'free',
        },
        ...OPENCODE_FREE_MODELS,
      ];
    }
    this.semaphore = new SlotSemaphore(maxSlots, onSlotChange);
  }

  getSlotMetrics(): SlotMetrics {
    return this.semaphore.getMetrics();
  }

  getModelCatalog(): ModelCatalogEntry[] {
    return this.cachedModels;
  }

  seedModelCatalog(models: ModelCatalogEntry[]): void {
    if (models.length > 0) {
      this.cachedModels = models;
    }
  }

  private getApiKey(): string {
    return resolveProviderApiKey(this.vault, this.rawConfig, 'OPENCODE_API_KEY');
  }

  private headers(includeJson = false): Record<string, string> {
    const h: Record<string, string> = {
      ...(includeJson ? { 'Content-Type': 'application/json' } : {}),
      'X-Title': 'Command Center',
    };
    const apiKey = this.getApiKey();
    if (apiKey) {
      h['Authorization'] = `Bearer ${apiKey}`;
    }
    return h;
  }

  getRuntimeProbe(): ProviderRuntimeProbe {
    const handle = this.rawConfig.vaultKeyHandle || null;
    return {
      family: 'local',
      cliCommand: null,
      cliInstalled: false,
      cliPath: null,
      cliVersion: null,
      installHint: 'Zero-key OpenCode free tier (https://opencode.ai/zen/v1). Optional API key unlocks extra capacity.',
      authMode: 'api_key',
      hasVaultApiKey: Boolean(handle && this.vault?.hasEntry(handle)),
      vaultKeyHandle: handle,
    };
  }

  private mergeLiveModels(rawList: Array<{ id?: string; name?: string; context_length?: number; is_free?: boolean }>): void {
    const curatedMap = new Map(OPENCODE_FREE_MODELS.map((m) => [m.id.toLowerCase(), m]));
    const liveByKey = new Map<string, ModelCatalogEntry>();
    for (const raw of rawList) {
      const mapped = mapOpenCodeModel(raw);
      if (!mapped) continue;
      const key = mapped.id.toLowerCase();
      if (!liveByKey.has(key)) liveByKey.set(key, mapped);
    }
    if (liveByKey.size === 0) return;
    const mergedCurated = OPENCODE_FREE_MODELS.map((entry) => liveByKey.get(entry.id.toLowerCase()) ?? entry);
    const extras: ModelCatalogEntry[] = [];
    for (const [key, entry] of liveByKey.entries()) {
      if (!curatedMap.has(key)) extras.push(entry);
    }
    extras.sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()));
    this.cachedModels = [...mergedCurated, ...extras];
  }

  async refreshModels(): Promise<ModelCatalogEntry[]> {
    try {
      const res = await fetch(`${this.baseUrl}/models`, {
        method: 'GET',
        headers: this.headers(),
      });
      if (res.ok) {
        const body = (await res.json()) as {
          data?: Array<{ id?: string; name?: string; context_length?: number; is_free?: boolean }>;
          models?: Array<{ id?: string; name?: string; context_length?: number; is_free?: boolean }>;
        };
        const raw = Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : [];
        this.mergeLiveModels(raw);
      }
    } catch {
      // Keep curated zero-key free model list on offline/error paths
    }
    return this.cachedModels;
  }

  async checkHealth(): Promise<HealthCheckResult> {
    const start = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    timer.unref?.();
    try {
      const res = await fetch(`${this.baseUrl}/models`, {
        method: 'GET',
        headers: this.headers(),
        signal: controller.signal,
      });
      if (!res.ok) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          detail: `HTTP ${res.status} from ${this.baseUrl}/models`,
        };
      }
      const body = (await res.json()) as {
        data?: Array<{ id?: string; name?: string; context_length?: number; is_free?: boolean }>;
        models?: Array<{ id?: string; name?: string; context_length?: number; is_free?: boolean }>;
      };
      const raw = Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : [];
      this.mergeLiveModels(raw);
      const models = this.cachedModels.map((m) => m.id);
      return {
        ok: true,
        latencyMs: Date.now() - start,
        models,
        detail: `OpenCode Zen Online (${models.length} model${models.length === 1 ? '' : 's'}, free tier ready)`,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        detail: err instanceof Error ? err.message : String(err),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async *executeTurn(req: AgentTurnRequest): AsyncGenerator<TurnEvent> {
    const release = await this.semaphore.acquire(req.signal);
    const model = req.modelOverride || this.defaultModel;

    try {
      const messages = [
        { role: 'system', content: req.systemPrompt },
        ...req.messages.map((m) => {
          if (m.role === 'tool') {
            return {
              role: 'tool',
              tool_call_id: m.toolCallId ?? '',
              name: m.toolName,
              content: m.content,
            };
          }
          if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
            return {
              role: 'assistant',
              content: m.content || null,
              tool_calls: m.toolCalls.map((tc) => ({
                id: tc.callId,
                type: 'function',
                function: {
                  name: tc.name,
                  arguments: JSON.stringify(tc.args),
                },
              })),
            };
          }
          if (m.role === 'user' && m.images && m.images.length > 0 && this.capabilities.supportsVision) {
            return {
              role: 'user',
              content: [
                { type: 'text', text: m.content || 'Inspect the attached image(s).' },
                ...m.images.map((img) => ({
                  type: 'image_url',
                  image_url: { url: `data:${img.mimeType};base64,${img.dataBase64}` },
                })),
              ],
            };
          }
          return { role: m.role, content: m.content };
        }),
      ];

      const requestBody: Record<string, unknown> = {
        model,
        messages,
        stream: true,
      };
      if (req.reasoningEffort) {
        requestBody.reasoning_effort = req.reasoningEffort;
      }
      if (req.tools.length > 0) {
        requestBody.tools = req.tools.map((t) => ({
          type: 'function',
          function: {
            name: t.name,
            description: t.description,
            parameters: t.inputSchema,
          },
        }));
      }

      const res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: this.headers(true),
        body: JSON.stringify(requestBody),
        signal: req.signal,
      });

      if (!res.ok || !res.body) {
        const errBody = await res.text().catch(() => '');
        const classified = classifyProviderHttpError(res.status, errBody, res.headers.get('retry-after'));
        yield {
          type: 'error',
          code: classified.code,
          message: `OpenCode Zen endpoint returned ${classified.message}`,
          retryable: classified.retryable,
          retryAfterSec: classified.retryAfterSec,
        };
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const toolCallBuffers = new Map<number, { id: string; name: string; argsRaw: string }>();
      let finalUsage:
        | {
            prompt_tokens?: number;
            completion_tokens?: number;
            prompt_tokens_details?: { cached_tokens?: number };
            completion_tokens_details?: { reasoning_tokens?: number };
            model: string;
          }
        | undefined;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let lineEnd = buffer.indexOf('\n');
        while (lineEnd !== -1) {
          const line = buffer.slice(0, lineEnd).trim();
          buffer = buffer.slice(lineEnd + 1);
          lineEnd = buffer.indexOf('\n');

          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;

          try {
            const parsed = JSON.parse(payload) as {
              choices?: Array<{
                delta?: {
                  content?: string;
                  reasoning?: string;
                  reasoning_content?: string;
                  tool_calls?: Array<{
                    index?: number;
                    id?: string;
                    function?: { name?: string; arguments?: string };
                  }>;
                };
                finish_reason?: string | null;
              }>;
              usage?: {
                prompt_tokens?: number;
                completion_tokens?: number;
                prompt_tokens_details?: { cached_tokens?: number };
                completion_tokens_details?: { reasoning_tokens?: number };
              };
              model?: string;
            };
            const choice = parsed.choices?.[0];
            const reasoningChunk = choice?.delta?.reasoning || choice?.delta?.reasoning_content;
            if (reasoningChunk) {
              yield { type: 'reasoning_delta', text: reasoningChunk };
            }
            if (choice?.delta?.content) {
              yield { type: 'text_delta', text: choice.delta.content };
            }
            if (Array.isArray(choice?.delta?.tool_calls)) {
              for (const tc of choice.delta.tool_calls) {
                const idx = typeof tc.index === 'number' ? tc.index : 0;
                const entry = toolCallBuffers.get(idx) ?? { id: tc.id || `call_${idx}_${Date.now()}`, name: '', argsRaw: '' };
                if (tc.id) entry.id = tc.id;
                if (tc.function?.name) entry.name += tc.function.name;
                if (tc.function?.arguments) entry.argsRaw += tc.function.arguments;
                toolCallBuffers.set(idx, entry);
              }
            }
            if (parsed.usage) {
              finalUsage = { ...parsed.usage, model: parsed.model ?? model };
            }
          } catch {
            // Skip malformed SSE frame
          }
        }
      }

      if (finalUsage) {
        yield {
          type: 'usage',
          inputTokens: finalUsage.prompt_tokens,
          outputTokens: finalUsage.completion_tokens,
          cachedTokens: finalUsage.prompt_tokens_details?.cached_tokens,
          reasoningTokens: finalUsage.completion_tokens_details?.reasoning_tokens,
          cachedIncludedInInput: true,
          reasoningIncludedInOutput: true,
          scope: 'step',
          model: finalUsage.model,
        };
      }

      for (const [, tc] of Array.from(toolCallBuffers.entries()).sort((a, b) => a[0] - b[0])) {
        if (!tc.name) continue;
        const parsed = parseToolCallArguments(tc.argsRaw);
        yield {
          type: 'tool_call_requested',
          callId: tc.id,
          name: tc.name,
          args: parsed.args,
          ...(parsed.parseError ? { argsParseError: parsed.parseError, rawArgsText: tc.argsRaw } : {}),
        };
      }

      yield {
        type: 'completed',
        finishReason: req.signal.aborted ? 'cancelled' : 'stop',
        model,
      };
    } catch (err) {
      if (req.signal.aborted) {
        yield { type: 'completed', finishReason: 'cancelled', model };
      } else {
        yield {
          type: 'error',
          code: 'opencode_error',
          message: err instanceof Error ? err.message : String(err),
          retryable: true,
        };
      }
    } finally {
      release();
    }
  }
}
