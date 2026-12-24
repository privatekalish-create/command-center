import { FireworksApiConfigSchema, type ModelCatalogEntry, type ProviderRuntimeProbe } from '@command-center/shared';
import type { VaultService } from '../vault/vaultService.js';
import {
  classifyProviderHttpError,
  findCatalogModel,
  getFamilyMeta,
  resolveProviderApiKey,
} from './providerCatalog.js';
import { SlotSemaphore } from './slotSemaphore.js';
import type {
  AgentTurnRequest,
  HealthCheckResult,
  ModelProviderAdapter,
  ProviderCapabilities,
  SlotMetrics,
  TurnEvent,
} from './types.js';

interface FireworksModelRaw {
  id?: string;
  context_length?: number;
  supports_image_input?: boolean;
  supports_tools?: boolean;
  supports_chat?: boolean;
  kind?: string;
  serverless?: boolean;
}

const NON_CHAT_MODEL_RE = /(embed|whisper|flux|stable-diffusion|sdxl|sd3|rerank|tts|audio|speech|imagen|kokoro|orpheus|playground|moderation|guard)/i;
const NON_CHAT_KIND_RE = /(image|audio|embed|rerank|peft|addon|lora|tts|stt|whisper)/i;
const VISION_MODEL_RE = /(vl|vision|kimi|llama4|llama-4|deepseek-v4|minimax-m4|pixtral)/i;
const REASONING_MODEL_RE = /(deepseek|kimi|glm-5|minimax|gpt-oss|qwq|qwen3-235b|r1|reasoning|thinking)/i;

function mapFireworksModelEntry(m: FireworksModelRaw): ModelCatalogEntry | null {
  const id = m.id?.trim();
  if (!id) return null;
  if (m.supports_chat === false) return null;
  if (typeof m.kind === 'string' && NON_CHAT_KIND_RE.test(m.kind)) return null;
  if (NON_CHAT_MODEL_RE.test(id)) return null;
  const known = findCatalogModel('fireworks', id);
  if (known) {
    return {
      ...known,
      contextWindow:
        typeof m.context_length === 'number' && m.context_length > 0 ? m.context_length : known.contextWindow,
      supportsVision:
        typeof m.supports_image_input === 'boolean' ? m.supports_image_input : known.supportsVision,
      supportsTools:
        typeof m.supports_tools === 'boolean' ? m.supports_tools : known.supportsTools,
    };
  }
  const supportsReasoningEffort = REASONING_MODEL_RE.test(id);
  return {
    id,
    label: id.replace(/^accounts\/[^/]+\/models\//, ''),
    contextWindow: typeof m.context_length === 'number' && m.context_length > 0 ? m.context_length : 131_072,
    supportsVision: typeof m.supports_image_input === 'boolean' ? m.supports_image_input : VISION_MODEL_RE.test(id),
    supportsTools: typeof m.supports_tools === 'boolean' ? m.supports_tools : true,
    supportsReasoningEffort,
    reasoningLevels: supportsReasoningEffort ? ['low', 'medium', 'high'] : undefined,
  };
}

export class FireworksApiAdapter implements ModelProviderAdapter {
  public readonly id: string;
  public readonly name: string;
  public readonly kind = 'fireworks_api' as const;
  public readonly capabilities: ProviderCapabilities;

  private readonly defaultModel: string;
  private readonly apiKeyEnv: string;
  private readonly rawConfig: { apiKey?: string; vaultKeyHandle?: string; apiKeyEnv?: string };
  private readonly baseUrl: string;
  private readonly semaphore: SlotSemaphore;
  private cachedModels: ModelCatalogEntry[] = [];

  constructor(
    id: string,
    name: string,
    rawConfig: Record<string, unknown>,
    maxSlots: number,
    onSlotChange?: (metrics: SlotMetrics) => void,
    private readonly vault?: VaultService,
  ) {
    const cfg = FireworksApiConfigSchema.parse(rawConfig);
    this.id = id;
    this.name = name;
    this.defaultModel = cfg.model;
    this.apiKeyEnv = cfg.apiKeyEnv;
    this.rawConfig = cfg;
    this.baseUrl = cfg.baseUrl.replace(/\/+$/, '');
    this.cachedModels = getFamilyMeta('fireworks').defaultModels;
    const meta = findCatalogModel('fireworks', this.defaultModel);
    this.capabilities = {
      streaming: true,
      nativeToolLoop: false,
      supportsVision: meta?.supportsVision ?? VISION_MODEL_RE.test(this.defaultModel),
      supportsTools: true,
      supportsReasoningEffort: meta?.supportsReasoningEffort ?? REASONING_MODEL_RE.test(this.defaultModel),
      maxContextTokens: meta?.contextWindow ?? 131_072,
      isLocal: false,
    };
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
    return resolveProviderApiKey(this.vault, this.rawConfig, this.apiKeyEnv);
  }

  getRuntimeProbe(): ProviderRuntimeProbe {
    const handle = this.rawConfig.vaultKeyHandle || null;
    return {
      family: 'fireworks',
      cliCommand: null,
      cliInstalled: false,
      cliPath: null,
      cliVersion: null,
      installHint: getFamilyMeta('fireworks').installHint,
      authMode: 'api_key',
      hasVaultApiKey: Boolean(handle && this.vault?.hasEntry(handle)),
      vaultKeyHandle: handle,
    };
  }

  private ingestModelsPayload(body: { data?: FireworksModelRaw[] }): void {
    if (!Array.isArray(body.data) || body.data.length === 0) return;
    const curated = getFamilyMeta('fireworks').defaultModels;
    const curatedMap = new Map<string, ModelCatalogEntry>(
      curated.map((entry) => [entry.id.toLowerCase(), entry]),
    );
    const liveByKey = new Map<string, ModelCatalogEntry>();
    for (const raw of body.data) {
      const mapped = mapFireworksModelEntry(raw);
      if (!mapped) continue;
      const key = mapped.id.toLowerCase();
      if (!liveByKey.has(key)) {
        liveByKey.set(key, mapped);
      }
    }
    if (liveByKey.size === 0) return;

    const curatedMerged = curated.map((entry) => liveByKey.get(entry.id.toLowerCase()) ?? entry);
    const extras: ModelCatalogEntry[] = [];
    for (const [key, entry] of liveByKey.entries()) {
      if (!curatedMap.has(key)) {
        extras.push(entry);
      }
    }
    extras.sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()));
    this.cachedModels = [...curatedMerged, ...extras];
  }

  async refreshModels(): Promise<ModelCatalogEntry[]> {
    const key = this.getApiKey();
    if (!key) return this.cachedModels;
    try {
      const res = await fetch(`${this.baseUrl}/models`, {
        headers: { Authorization: `Bearer ${key}` },
      });
      if (!res.ok) return this.cachedModels;
      const body = (await res.json()) as { data?: FireworksModelRaw[] };
      this.ingestModelsPayload(body);
    } catch {
      // keep cached catalog
    }
    return this.cachedModels;
  }

  async checkHealth(): Promise<HealthCheckResult> {
    const start = Date.now();
    const key = this.getApiKey();
    const runtimeProbe = this.getRuntimeProbe();
    if (!key) {
      return {
        ok: false,
        status: 'not_configured',
        latencyMs: 0,
        detail: `No Fireworks AI API key configured. Save a key in the Vault or set ${this.apiKeyEnv}.`,
        runtimeProbe,
        models: this.cachedModels.map((m) => m.id),
      };
    }

    try {
      const res = await fetch(`${this.baseUrl}/models`, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(5000),
      });
      const latencyMs = Date.now() - start;
      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        const classified = classifyProviderHttpError(
          res.status,
          bodyText,
          res.headers.get('retry-after'),
        );
        const status =
          classified.code === 'auth_expired'
            ? 'auth_expired'
            : classified.code === 'rate_limited'
              ? 'rate_limited'
              : 'offline';
        const rateLimitResetAt =
          classified.retryAfterSec != null
            ? new Date(Date.now() + classified.retryAfterSec * 1000).toISOString()
            : null;
        return {
          ok: false,
          status,
          rateLimitResetAt,
          latencyMs,
          detail: classified.message,
          runtimeProbe,
          models: this.cachedModels.map((m) => m.id),
        };
      }

      try {
        const body = (await res.json()) as { data?: FireworksModelRaw[] };
        this.ingestModelsPayload(body);
      } catch {
        // ignore JSON parse issues if health returned empty body
      }

      const meta =
        this.cachedModels.find((m) => m.id.toLowerCase() === this.defaultModel.toLowerCase()) ??
        findCatalogModel('fireworks', this.defaultModel);
      const shortModel = meta?.label ?? this.defaultModel.replace(/^accounts\/[^/]+\/models\//, '');
      return {
        ok: true,
        status: 'healthy',
        latencyMs,
        models: this.cachedModels.map((m) => m.id),
        detail: `Connected (${shortModel})`,
        runtimeProbe,
      };
    } catch (err) {
      return {
        ok: false,
        status: 'offline',
        latencyMs: Date.now() - start,
        detail: err instanceof Error ? err.message : String(err),
        runtimeProbe,
        models: this.cachedModels.map((m) => m.id),
      };
    }
  }

  private modelSupportsReasoning(model: string): boolean {
    const known =
      this.cachedModels.find((m) => m.id.toLowerCase() === model.toLowerCase()) ??
      findCatalogModel('fireworks', model);
    if (known) return known.supportsReasoningEffort;
    return REASONING_MODEL_RE.test(model);
  }

  async *executeTurn(req: AgentTurnRequest): AsyncGenerator<TurnEvent> {
    const key = this.getApiKey();
    if (!key) {
      yield {
        type: 'error',
        code: 'auth_expired',
        message: `Fireworks AI API key missing. Add it in Settings > Providers or set ${this.apiKeyEnv}.`,
        retryable: false,
      };
      return;
    }

    const release = await this.semaphore.acquire(req.signal);
    const model = req.modelOverride || this.defaultModel;

    try {
      const messages = [
        { role: 'system', content: req.systemPrompt },
        ...req.messages.map((m) => {
          if (m.role === 'tool') {
            return { role: 'tool', tool_call_id: m.toolCallId ?? '', name: m.toolName, content: m.content };
          }
          if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
            return {
              role: 'assistant',
              content: m.content || null,
              tool_calls: m.toolCalls.map((tc) => ({
                id: tc.callId,
                type: 'function',
                function: { name: tc.name, arguments: JSON.stringify(tc.args) },
              })),
            };
          }
          if (m.role === 'user' && m.images && m.images.length > 0) {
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
        stream_options: { include_usage: true },
      };

      if (req.reasoningEffort && req.reasoningEffort !== 'none' && this.modelSupportsReasoning(model)) {
        requestBody.reasoning_effort =
          req.reasoningEffort === 'minimal'
            ? 'low'
            : req.reasoningEffort === 'xhigh' || req.reasoningEffort === 'max'
              ? 'high'
              : req.reasoningEffort;
      }

      if (req.tools.length > 0) {
        requestBody.tools = req.tools.map((t) => ({
          type: 'function',
          function: { name: t.name, description: t.description, parameters: t.inputSchema },
        }));
      }

      const res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(requestBody),
        signal: req.signal,
      });

      if (!res.ok || !res.body) {
        const errBody = await res.text().catch(() => '');
        yield {
          type: 'error',
          ...classifyProviderHttpError(res.status, errBody, res.headers.get('retry-after')),
        };
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const toolCallBuffers = new Map<number, { id: string; name: string; argsRaw: string }>();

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
                  reasoning_content?: string;
                  tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
                };
              }>;
              usage?: { prompt_tokens?: number; completion_tokens?: number };
              model?: string;
            };
            const choice = parsed.choices?.[0];
            if (choice?.delta?.reasoning_content) {
              yield { type: 'reasoning_delta', text: choice.delta.reasoning_content };
            }
            if (choice?.delta?.content) {
              yield { type: 'text_delta', text: choice.delta.content };
            }
            if (Array.isArray(choice?.delta?.tool_calls)) {
              for (const tc of choice.delta.tool_calls) {
                const idx = typeof tc.index === 'number' ? tc.index : 0;
                const entry = toolCallBuffers.get(idx) ?? {
                  id: tc.id || `call_${idx}_${Date.now()}`,
                  name: '',
                  argsRaw: '',
                };
                if (tc.id) entry.id = tc.id;
                if (tc.function?.name) entry.name += tc.function.name;
                if (tc.function?.arguments) entry.argsRaw += tc.function.arguments;
                toolCallBuffers.set(idx, entry);
              }
            }
            if (parsed.usage) {
              yield {
                type: 'usage',
                inputTokens: parsed.usage.prompt_tokens,
                outputTokens: parsed.usage.completion_tokens,
                model: parsed.model ?? model,
              };
            }
          } catch {
            // ignore malformed SSE chunk
          }
        }
      }

      for (const [, tc] of Array.from(toolCallBuffers.entries()).sort((a, b) => a[0] - b[0])) {
        if (!tc.name) continue;
        let args: Record<string, unknown> = {};
        if (tc.argsRaw.trim()) {
          try {
            args = JSON.parse(tc.argsRaw) as Record<string, unknown>;
          } catch {
            args = { _raw: tc.argsRaw };
          }
        }
        yield { type: 'tool_call_requested', callId: tc.id, name: tc.name, args };
      }

      yield { type: 'completed', finishReason: req.signal.aborted ? 'cancelled' : 'stop', model };
    } catch (err) {
      if (req.signal.aborted) {
        yield { type: 'completed', finishReason: 'cancelled', model };
      } else {
        yield {
          type: 'error',
          code: 'http_error',
          message: err instanceof Error ? err.message : String(err),
          retryable: true,
        };
      }
    } finally {
      release();
    }
  }
}
