import { AnthropicApiConfigSchema, type ModelCatalogEntry, type ProviderRuntimeProbe } from '@command-center/shared';
import type { VaultService } from '../vault/vaultService.js';
import {
  classifyProviderHttpError,
  findCatalogModel,
  getFamilyMeta,
  mapReasoningBudgetTokens,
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

export class AnthropicApiAdapter implements ModelProviderAdapter {
  public readonly id: string;
  public readonly name: string;
  public readonly kind = 'anthropic_api' as const;
  public readonly capabilities: ProviderCapabilities;

  private readonly defaultModel: string;
  private readonly apiKeyEnv: string;
  private readonly rawConfig: { apiKey?: string; vaultKeyHandle?: string; apiKeyEnv?: string };
  private readonly baseUrl: string;
  private readonly maxTokens: number;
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
    const cfg = AnthropicApiConfigSchema.parse(rawConfig);
    this.id = id;
    this.name = name;
    this.defaultModel = cfg.model;
    this.apiKeyEnv = cfg.apiKeyEnv;
    this.rawConfig = cfg;
    this.baseUrl = cfg.baseUrl.replace(/\/+$/, '');
    this.maxTokens = cfg.maxTokens;
    this.cachedModels = getFamilyMeta('claude').defaultModels;
    const meta = findCatalogModel('claude', this.defaultModel);
    this.capabilities = {
      streaming: true,
      nativeToolLoop: false,
      supportsVision: meta?.supportsVision ?? true,
      supportsTools: true,
      supportsReasoningEffort: meta?.supportsReasoningEffort ?? true,
      maxContextTokens: meta?.contextWindow ?? 200_000,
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
      family: 'claude',
      cliCommand: null,
      cliInstalled: false,
      cliPath: null,
      cliVersion: null,
      installHint: getFamilyMeta('claude').installHint,
      authMode: 'api_key',
      hasVaultApiKey: Boolean(handle && this.vault?.hasEntry(handle)),
      vaultKeyHandle: handle,
    };
  }

  async refreshModels(): Promise<ModelCatalogEntry[]> {
    const key = this.getApiKey();
    if (!key) return this.cachedModels;
    try {
      const res = await fetch(`${this.baseUrl}/v1/models`, {
        headers: {
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
        },
      });
      if (!res.ok) return this.cachedModels;
      const body = (await res.json()) as { data?: Array<{ id?: string; display_name?: string }> };
      if (Array.isArray(body.data) && body.data.length > 0) {
        this.cachedModels = body.data
          .filter((m) => Boolean(m.id))
          .map((m) => {
            const known = findCatalogModel('claude', m.id!);
            return (
              known ?? {
                id: m.id!,
                label: m.display_name || m.id!,
                contextWindow: 200_000,
                supportsVision: true,
                supportsTools: true,
                supportsReasoningEffort: /opus|sonnet|fable|haiku-5/i.test(m.id!),
                reasoningLevels: /opus|sonnet|fable|haiku-5/i.test(m.id!) ? ['low', 'medium', 'high', 'xhigh', 'max'] : undefined,
              }
            );
          });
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
        detail: `No Anthropic API key configured. Save a key in the Vault or set ${this.apiKeyEnv}.`,
        runtimeProbe,
        models: this.cachedModels.map((m) => m.id),
      };
    }

    try {
      const res = await fetch(`${this.baseUrl}/v1/models`, {
        headers: {
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
        },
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
        const body = (await res.json()) as { data?: Array<{ id?: string; display_name?: string }> };
        if (Array.isArray(body.data) && body.data.length > 0) {
          this.cachedModels = body.data
            .filter((m) => Boolean(m.id))
            .map((m) => {
              const known = findCatalogModel('claude', m.id!);
              return (
                known ?? {
                  id: m.id!,
                  label: m.display_name || m.id!,
                  contextWindow: 200_000,
                  supportsVision: true,
                  supportsTools: true,
                  supportsReasoningEffort: /opus|sonnet|fable|haiku-5/i.test(m.id!),
                  reasoningLevels: /opus|sonnet|fable|haiku-5/i.test(m.id!) ? ['low', 'medium', 'high', 'xhigh', 'max'] : undefined,
                }
              );
            });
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
        message: `Anthropic API key missing. Add it in Settings > Providers or set ${this.apiKeyEnv}.`,
        retryable: false,
      };
      return;
    }

    const release = await this.semaphore.acquire(req.signal);
    const model = req.modelOverride || this.defaultModel;

    try {
      const messages = req.messages.map((m) => {
        if (m.role === 'tool') {
          return {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: m.toolCallId ?? '',
                content: m.content,
              },
            ],
          };
        }
        if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
          const blocks: Array<Record<string, unknown>> = [];
          if (m.content) blocks.push({ type: 'text', text: m.content });
          for (const tc of m.toolCalls) {
            blocks.push({ type: 'tool_use', id: tc.callId, name: tc.name, input: tc.args });
          }
          return { role: 'assistant', content: blocks };
        }
        if (m.role === 'user' && m.images && m.images.length > 0) {
          const blocks: Array<Record<string, unknown>> = [
            ...m.images.map((img) => ({
              type: 'image',
              source: {
                type: 'base64',
                media_type: img.mimeType,
                data: img.dataBase64,
              },
            })),
            { type: 'text', text: m.content || 'Inspect the attached image(s).' },
          ];
          return { role: 'user', content: blocks };
        }
        return { role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content };
      });

      const hasEffort = Boolean(req.reasoningEffort && req.reasoningEffort !== 'none');
      const budgetTokens = hasEffort
        ? Math.max(1024, mapReasoningBudgetTokens(req.reasoningEffort) ?? 1024)
        : null;

      // Explicit Anthropic prompt-cache breakpoint on penultimate history message
      if (messages.length >= 2) {
        const idx = messages.length - 2;
        const target = messages[idx] as { role: string; content: unknown };
        if (typeof target.content === 'string') {
          if (target.content.length > 0) {
            target.content = [
              { type: 'text', text: target.content, cache_control: { type: 'ephemeral' } },
            ];
          }
        } else if (Array.isArray(target.content) && target.content.length > 0) {
          const lastBlock = target.content[target.content.length - 1] as Record<string, unknown>;
          target.content[target.content.length - 1] = {
            ...lastBlock,
            cache_control: { type: 'ephemeral' },
          };
        }
      }

      const staticSystem = (req.systemPromptStatic ?? req.systemPrompt ?? '').trim();
      const dynamicSystem = (req.systemPromptDynamic ?? '').trim();
      const systemBlocks: Array<Record<string, unknown>> = [];
      if (staticSystem) {
        systemBlocks.push({
          type: 'text',
          text: staticSystem,
          cache_control: { type: 'ephemeral' },
        });
      }
      if (dynamicSystem) {
        systemBlocks.push({ type: 'text', text: dynamicSystem });
      }

      const bodyPayload: Record<string, unknown> = {
        model,
        max_tokens: budgetTokens ? Math.max(this.maxTokens, budgetTokens + 1024) : this.maxTokens,
        system: systemBlocks.length > 0 ? systemBlocks : req.systemPrompt,
        messages,
        stream: true,
      };
      if (hasEffort && budgetTokens) {
        const mappedEffort =
          req.reasoningEffort === 'minimal' ? 'low' : req.reasoningEffort;
        bodyPayload.thinking = { type: 'enabled', budget_tokens: budgetTokens };
        bodyPayload.output_config = { effort: mappedEffort };
      }
      if (req.tools.length > 0) {
        bodyPayload.tools = req.tools.map((t, idx) => ({
          name: t.name,
          description: t.description,
          input_schema: t.inputSchema,
          ...(idx === req.tools.length - 1 ? { cache_control: { type: 'ephemeral' } } : {}),
        }));
      }

      const res = await fetch(`${this.baseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(bodyPayload),
        signal: req.signal,
      });

      if (!res.ok || !res.body) {
        const errBody = await res.text().catch(() => '');
        const classified = classifyProviderHttpError(res.status, errBody, res.headers.get('retry-after'));
        yield { type: 'error', ...classified };
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const toolBlocks = new Map<number, { id: string; name: string; jsonBuf: string }>();
      let inputTokens = 0;
      let cachedTokens = 0;
      let cacheCreationTokens = 0;
      let outputTokens = 0;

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
          if (!payload) continue;
          try {
            const ev = JSON.parse(payload) as Record<string, unknown>;
            if (ev.type === 'message_start') {
              const u = (ev.message as {
                usage?: {
                  input_tokens?: number;
                  cache_read_input_tokens?: number;
                  cache_creation_input_tokens?: number;
                };
              } | undefined)?.usage;
              if (u?.input_tokens) inputTokens = u.input_tokens;
              if (u?.cache_read_input_tokens) cachedTokens = u.cache_read_input_tokens;
              if (u?.cache_creation_input_tokens) cacheCreationTokens = u.cache_creation_input_tokens;
            } else if (ev.type === 'content_block_start') {
              const idx = Number(ev.index ?? 0);
              const block = ev.content_block as { type?: string; id?: string; name?: string } | undefined;
              if (block?.type === 'tool_use' && block.name) {
                toolBlocks.set(idx, { id: block.id || `tool_${idx}`, name: block.name, jsonBuf: '' });
              }
            } else if (ev.type === 'content_block_delta') {
              const idx = Number(ev.index ?? 0);
              const delta = ev.delta as Record<string, unknown> | undefined;
              if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
                yield { type: 'text_delta', text: delta.text };
              } else if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') {
                yield { type: 'reasoning_delta', text: delta.thinking };
              } else if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
                const tb = toolBlocks.get(idx);
                if (tb) tb.jsonBuf += delta.partial_json;
              }
            } else if (ev.type === 'message_delta') {
              const u = ev.usage as { output_tokens?: number } | undefined;
              if (u?.output_tokens) outputTokens = u.output_tokens;
            } else if (ev.type === 'error') {
              const msg = String((ev.error as { message?: string } | undefined)?.message ?? 'Anthropic stream error');
              yield { type: 'error', ...classifyProviderHttpError(500, msg) };
              return;
            }
          } catch {
            // ignore malformed SSE chunk
          }
        }
      }

      if (inputTokens > 0 || outputTokens > 0 || cachedTokens > 0 || cacheCreationTokens > 0) {
        yield {
          type: 'usage',
          inputTokens,
          cachedTokens: cachedTokens > 0 ? cachedTokens : undefined,
          cacheCreationTokens: cacheCreationTokens > 0 ? cacheCreationTokens : undefined,
          outputTokens,
          cachedIncludedInInput: false,
          reasoningIncludedInOutput: true,
          scope: 'step',
          model,
        };
      }

      for (const [, tb] of Array.from(toolBlocks.entries()).sort((a, b) => a[0] - b[0])) {
        const parsed = parseToolCallArguments(tb.jsonBuf);
        yield {
          type: 'tool_call_requested',
          callId: tb.id,
          name: tb.name,
          args: parsed.args,
          ...(parsed.parseError ? { argsParseError: parsed.parseError, rawArgsText: tb.jsonBuf } : {}),
        };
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
