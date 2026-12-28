import { OpenAIApiConfigSchema, type ModelCatalogEntry, type ProviderRuntimeProbe } from '@command-center/shared';
import type { VaultService } from '../vault/vaultService.js';
import {
  classifyProviderHttpError,
  findCatalogModel,
  getFamilyMeta,
  resolveProviderApiKey,
} from './providerCatalog.js';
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

export class OpenAIApiAdapter implements ModelProviderAdapter {
  public readonly id: string;
  public readonly name: string;
  public readonly kind = 'openai_api' as const;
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
    const cfg = OpenAIApiConfigSchema.parse(rawConfig);
    this.id = id;
    this.name = name;
    this.defaultModel = cfg.model;
    this.apiKeyEnv = cfg.apiKeyEnv;
    this.rawConfig = cfg;
    this.baseUrl = cfg.baseUrl.replace(/\/+$/, '');
    this.cachedModels = getFamilyMeta('chatgpt').defaultModels;
    const meta = findCatalogModel('chatgpt', this.defaultModel);
    this.capabilities = {
      streaming: true,
      nativeToolLoop: false,
      supportsVision: meta?.supportsVision ?? true,
      supportsTools: true,
      supportsReasoningEffort: meta?.supportsReasoningEffort ?? true,
      maxContextTokens: meta?.contextWindow ?? 400_000,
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

  private getApiKey(): string {
    return resolveProviderApiKey(this.vault, this.rawConfig, this.apiKeyEnv);
  }

  getRuntimeProbe(): ProviderRuntimeProbe {
    const handle = this.rawConfig.vaultKeyHandle || null;
    return {
      family: 'chatgpt',
      cliCommand: null,
      cliInstalled: false,
      cliPath: null,
      cliVersion: null,
      installHint: getFamilyMeta('chatgpt').installHint,
      authMode: 'api_key',
      hasVaultApiKey: Boolean(handle && this.vault?.hasEntry(handle)),
      vaultKeyHandle: handle,
    };
  }

  async refreshModels(): Promise<ModelCatalogEntry[]> {
    const key = this.getApiKey();
    if (!key) return this.cachedModels;
    try {
      const res = await fetch(`${this.baseUrl}/models`, {
        headers: { Authorization: `Bearer ${key}` },
      });
      if (!res.ok) return this.cachedModels;
      const body = (await res.json()) as { data?: Array<{ id?: string }> };
      if (Array.isArray(body.data) && body.data.length > 0) {
        const filtered = body.data
          .map((m) => String(m.id ?? ''))
          .filter((id) => id && /^(gpt-|o[134])/i.test(id));
        if (filtered.length > 0) {
          this.cachedModels = filtered.map((id) => {
            const known = findCatalogModel('chatgpt', id);
            return (
              known ?? {
                id,
                label: id,
                contextWindow: 200_000,
                supportsVision: /gpt-[56]|gpt-4o|o[34]/i.test(id),
                supportsTools: true,
                supportsReasoningEffort: /gpt-[56]|^o[134]/i.test(id),
                reasoningLevels: /astra/i.test(id)
                  ? ['low', 'medium', 'high', 'xhigh', 'max']
                  : /gpt-6/i.test(id)
                    ? ['none', 'minimal', 'low', 'medium', 'high', 'xhigh']
                    : /gpt-5|^o[134]/i.test(id)
                      ? ['minimal', 'low', 'medium', 'high', 'xhigh']
                      : undefined,
              }
            );
          });
        }
      }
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
        detail: `No OpenAI API key configured. Save a key in the Vault or set ${this.apiKeyEnv}.`,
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
        const body = (await res.json()) as { data?: Array<{ id?: string }> };
        if (Array.isArray(body.data) && body.data.length > 0) {
          const filtered = body.data
            .map((m) => String(m.id ?? ''))
            .filter((id) => id && /^(gpt-|o[134])/i.test(id));
          if (filtered.length > 0) {
            this.cachedModels = filtered.map((id) => {
              const known = findCatalogModel('chatgpt', id);
              return (
                known ?? {
                  id,
                  label: id,
                  contextWindow: 200_000,
                  supportsVision: /gpt-[56]|gpt-4o|o[34]/i.test(id),
                  supportsTools: true,
                  supportsReasoningEffort: /gpt-[56]|^o[134]/i.test(id),
                  reasoningLevels: /astra/i.test(id)
                    ? ['low', 'medium', 'high', 'xhigh', 'max']
                    : /gpt-6/i.test(id)
                      ? ['none', 'minimal', 'low', 'medium', 'high', 'xhigh']
                      : /gpt-5|^o[134]/i.test(id)
                        ? ['minimal', 'low', 'medium', 'high', 'xhigh']
                        : undefined,
                }
              );
            });
          }
        }
      } catch {
        // ignore JSON parse issues if health returned empty body
      }

      return {
        ok: true,
        status: 'healthy',
        latencyMs,
        models: this.cachedModels.map((m) => m.id),
        detail: `Connected (${this.defaultModel})`,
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

  async *executeTurn(req: AgentTurnRequest): AsyncGenerator<TurnEvent> {
    const key = this.getApiKey();
    if (!key) {
      yield {
        type: 'error',
        code: 'auth_expired',
        message: `OpenAI API key missing. Add it in Settings > Providers or set ${this.apiKeyEnv}.`,
        retryable: false,
      };
      return;
    }

    const release = await this.semaphore.acquire(req.signal);
    const model = req.modelOverride || this.defaultModel;

    try {
      const input: Array<Record<string, unknown>> = [];
      for (const m of req.messages) {
        if (m.role === 'tool') {
          input.push({
            type: 'function_call_output',
            call_id: m.toolCallId ?? '',
            output: m.content,
          });
        } else if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
          if (m.content) {
            input.push({ role: 'assistant', content: m.content });
          }
          for (const tc of m.toolCalls) {
            input.push({
              type: 'function_call',
              call_id: tc.callId,
              name: tc.name,
              arguments: JSON.stringify(tc.args),
            });
          }
        } else if (m.role === 'user' && m.images && m.images.length > 0) {
          input.push({
            role: 'user',
            content: [
              { type: 'input_text', text: m.content || 'Inspect the attached image(s).' },
              ...m.images.map((img) => ({
                type: 'input_image',
                image_url: `data:${img.mimeType};base64,${img.dataBase64}`,
              })),
            ],
          });
        } else {
          input.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content });
        }
      }

      const bodyPayload: Record<string, unknown> = {
        model,
        instructions: req.systemPrompt,
        input,
        stream: true,
      };
      if (req.reasoningEffort) {
        const effort =
          req.reasoningEffort === 'none' && /astra|^o[134]/i.test(model)
            ? 'low'
            : req.reasoningEffort;
        bodyPayload.reasoning = { effort };
      }
      if (req.tools.length > 0) {
        bodyPayload.tools = req.tools.map((t) => ({
          type: 'function',
          name: t.name,
          description: t.description,
          parameters: t.inputSchema,
        }));
      }

      const res = await fetch(`${this.baseUrl}/responses`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(bodyPayload),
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
      const callBuffers = new Map<string, { callId: string; name: string; argsRaw: string }>();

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
            const ev = JSON.parse(payload) as Record<string, unknown>;
            if (ev.type === 'response.output_text.delta' && typeof ev.delta === 'string') {
              yield { type: 'text_delta', text: ev.delta };
            } else if (ev.type === 'response.reasoning_summary_text.delta' && typeof ev.delta === 'string') {
              yield { type: 'reasoning_delta', text: ev.delta };
            } else if (ev.type === 'response.output_item.added') {
              const item = ev.item as { id?: string; call_id?: string; type?: string; name?: string } | undefined;
              if (item?.type === 'function_call' && item.id && item.name) {
                callBuffers.set(item.id, {
                  callId: item.call_id || item.id,
                  name: item.name,
                  argsRaw: '',
                });
              }
            } else if (ev.type === 'response.function_call_arguments.delta') {
              const itemId = String(ev.item_id ?? '');
              const entry = callBuffers.get(itemId);
              if (entry && typeof ev.delta === 'string') entry.argsRaw += ev.delta;
            } else if (ev.type === 'response.output_item.done') {
              const item = ev.item as { id?: string; call_id?: string; type?: string; name?: string; arguments?: string } | undefined;
              if (item?.type === 'function_call' && item.name) {
                const rawArgs = item.arguments ?? callBuffers.get(item.id ?? '')?.argsRaw ?? '';
                const parsed = parseToolCallArguments(rawArgs);
                if (item.id) callBuffers.delete(item.id);
                yield {
                  type: 'tool_call_requested',
                  callId: item.call_id || item.id || `call_${Date.now()}`,
                  name: item.name,
                  args: parsed.args,
                  ...(parsed.parseError ? { argsParseError: parsed.parseError, rawArgsText: rawArgs } : {}),
                };
              }
            } else if (ev.type === 'response.completed') {
              const resp = ev.response as {
                usage?: {
                  input_tokens?: number;
                  output_tokens?: number;
                  input_tokens_details?: { cached_tokens?: number };
                  output_tokens_details?: { reasoning_tokens?: number };
                };
              } | undefined;
              if (resp?.usage) {
                yield {
                  type: 'usage',
                  inputTokens: resp.usage.input_tokens,
                  outputTokens: resp.usage.output_tokens,
                  cachedTokens: resp.usage.input_tokens_details?.cached_tokens,
                  reasoningTokens: resp.usage.output_tokens_details?.reasoning_tokens,
                  cachedIncludedInInput: true,
                  reasoningIncludedInOutput: true,
                  scope: 'step',
                  model,
                };
              }
            } else if (ev.type === 'error' || ev.type === 'response.failed') {
              const msg = String((ev.error as { message?: string } | undefined)?.message ?? 'OpenAI Responses error');
              yield { type: 'error', ...classifyProviderHttpError(500, msg) };
              return;
            }
          } catch {
            // skip malformed SSE event
          }
        }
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
