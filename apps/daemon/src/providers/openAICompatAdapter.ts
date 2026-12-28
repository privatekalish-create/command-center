import { OpenAICompatConfigSchema, type ModelCatalogEntry, type ProviderRuntimeProbe } from '@command-center/shared';
import type { VaultService } from '../vault/vaultService.js';
import { classifyProviderHttpError, getFamilyMeta, resolveProviderApiKey } from './providerCatalog.js';
import { SlotSemaphore } from './slotSemaphore.js';
import type {
  AgentTurnRequest,
  HealthCheckResult,
  ModelProviderAdapter,
  ProviderCapabilities,
  SlotMetrics,
  TurnEvent,
} from './types.js';

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

function inferVisionModel(model: string): boolean {
  return /(vision|llava|-vl|\bvl\b|pixtral|gemma3|gemma-3|minicpm-v|internvl|moondream|gpt-4o|claude-3|gemini)/i.test(model);
}

function inferReasoningModel(model: string): boolean {
  return /(deepseek-?r1|\br1\b|qwq|qwen3|gpt-oss|thinking|reasoner|gemma-?4)/i.test(model);
}

function isLocalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.endsWith('.local') ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    );
  } catch {
    return false;
  }
}

export class OpenAICompatAdapter implements ModelProviderAdapter {
  public readonly id: string;
  public readonly name: string;
  public readonly kind = 'openai_compat' as const;
  public readonly capabilities: ProviderCapabilities;

  private readonly baseUrl: string;
  private readonly defaultModel: string;
  private readonly rawConfig: { apiKey?: string; vaultKeyHandle?: string };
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
    const cfg = OpenAICompatConfigSchema.parse(rawConfig);
    this.id = id;
    this.name = name;
    this.baseUrl = normalizeBaseUrl(cfg.baseUrl);
    this.defaultModel = cfg.model;
    this.rawConfig = cfg;
    this.capabilities = {
      streaming: true,
      nativeToolLoop: false,
      supportsVision: cfg.supportsVision ?? inferVisionModel(cfg.model),
      supportsTools: true,
      supportsReasoningEffort: inferReasoningModel(cfg.model),
      maxContextTokens: cfg.contextWindow,
      isLocal: isLocalUrl(this.baseUrl),
    };
    this.cachedModels = [
      {
        id: this.defaultModel,
        label: this.defaultModel,
        contextWindow: cfg.contextWindow,
        supportsVision: this.capabilities.supportsVision,
        supportsTools: true,
        supportsReasoningEffort: inferReasoningModel(cfg.model),
        reasoningLevels: inferReasoningModel(cfg.model)
          ? ['none', 'minimal', 'low', 'medium', 'high']
          : undefined,
      },
    ];
    this.semaphore = new SlotSemaphore(maxSlots, onSlotChange);
  }

  getSlotMetrics(): SlotMetrics {
    return this.semaphore.getMetrics();
  }

  getModelCatalog(): ModelCatalogEntry[] {
    return this.cachedModels;
  }

  getRuntimeProbe(): ProviderRuntimeProbe {
    const handle = this.rawConfig.vaultKeyHandle || null;
    return {
      family: 'local',
      cliCommand: null,
      cliInstalled: false,
      cliPath: null,
      cliVersion: null,
      installHint: getFamilyMeta('local').installHint,
      authMode: 'local',
      hasVaultApiKey: Boolean(handle && this.vault?.hasEntry(handle)),
      vaultKeyHandle: handle,
    };
  }

  async refreshModels(): Promise<ModelCatalogEntry[]> {
    const res = await this.checkHealth();
    if (res.models && res.models.length > 0) {
      this.cachedModels = res.models.map((id) => {
        const supportsReasoning = inferReasoningModel(id);
        return {
          id,
          label: id,
          contextWindow: this.capabilities.maxContextTokens,
          supportsVision: inferVisionModel(id),
          supportsTools: true,
          supportsReasoningEffort: supportsReasoning,
          reasoningLevels: supportsReasoning
            ? ['none', 'minimal', 'low', 'medium', 'high']
            : undefined,
        };
      });
    }
    return this.cachedModels;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    const apiKey = resolveProviderApiKey(this.vault, this.rawConfig);
    if (apiKey) {
      h['Authorization'] = `Bearer ${apiKey}`;
    }
    return h;
  }

  async checkHealth(): Promise<HealthCheckResult> {
    const start = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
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
      const body = (await res.json()) as { data?: Array<{ id?: string }> };
      const models = Array.isArray(body.data)
        ? body.data.map((m) => String(m.id ?? '')).filter(Boolean)
        : [];
      return {
        ok: true,
        latencyMs: Date.now() - start,
        models,
        detail: models.length > 0 ? `Online (${models.length} model${models.length === 1 ? '' : 's'})` : 'Online',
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
        headers: this.headers(),
        body: JSON.stringify(requestBody),
        signal: req.signal,
      });

      if (!res.ok || !res.body) {
        const errBody = await res.text().catch(() => '');
        const classified = classifyProviderHttpError(res.status, errBody, res.headers.get('retry-after'));
        yield {
          type: 'error',
          code: classified.code,
          message: `OpenAI-compatible endpoint returned ${classified.message}`,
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
            if (choice?.delta?.reasoning_content) {
              yield { type: 'reasoning_delta', text: choice.delta.reasoning_content };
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

      // Emit assembled tool calls cleanly once stream completes
      for (const [, tc] of Array.from(toolCallBuffers.entries()).sort((a, b) => a[0] - b[0])) {
        if (!tc.name) continue;
        let parsedArgs: Record<string, unknown> = {};
        if (tc.argsRaw.trim()) {
          try {
            const raw = JSON.parse(tc.argsRaw);
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
              parsedArgs = raw as Record<string, unknown>;
            }
          } catch {
            parsedArgs = { _raw: tc.argsRaw };
          }
        }
        yield {
          type: 'tool_call_requested',
          callId: tc.id,
          name: tc.name,
          args: parsedArgs,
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
          code: 'openai_compat_error',
          message: err instanceof Error ? err.message : String(err),
          retryable: true,
        };
      }
    } finally {
      release();
    }
  }
}
