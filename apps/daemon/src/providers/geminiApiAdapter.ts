import { GoogleGenAI } from '@google/genai';
import {
  GeminiApiConfigSchema,
  type ModelCatalogEntry,
  type ProviderRuntimeProbe,
  type ReasoningEffort,
} from '@command-center/shared';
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

export function buildGeminiThinkingConfig(
  effort: ReasoningEffort | null | undefined,
): Record<string, unknown> | undefined {
  if (!effort) return undefined;
  if (effort === 'none') {
    return { thinkingBudget: 0 };
  }
  const map: Record<Exclude<ReasoningEffort, 'none'>, string> = {
    minimal: 'MINIMAL',
    low: 'LOW',
    medium: 'MEDIUM',
    high: 'HIGH',
    xhigh: 'XHIGH',
    max: 'XHIGH',
  };
  return { thinkingLevel: map[effort] };
}

export class GeminiApiAdapter implements ModelProviderAdapter {
  public readonly id: string;
  public readonly name: string;
  public readonly kind = 'gemini_api' as const;
  public readonly capabilities: ProviderCapabilities = {
    streaming: true,
    nativeToolLoop: false,
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: true,
    maxContextTokens: 1_000_000,
    isLocal: false,
  };

  private readonly defaultModel: string;
  private readonly apiKeyEnv: string;
  private readonly rawConfig: { apiKey?: string; vaultKeyHandle?: string; apiKeyEnv?: string };
  private readonly semaphore: SlotSemaphore;

  constructor(
    id: string,
    name: string,
    rawConfig: Record<string, unknown>,
    maxSlots: number,
    onSlotChange?: (metrics: SlotMetrics) => void,
    private readonly vault?: VaultService,
  ) {
    const cfg = GeminiApiConfigSchema.parse(rawConfig);
    this.id = id;
    this.name = name;
    this.defaultModel = cfg.model;
    this.apiKeyEnv = cfg.apiKeyEnv;
    this.rawConfig = cfg;
    this.semaphore = new SlotSemaphore(maxSlots, onSlotChange);
  }

  getSlotMetrics(): SlotMetrics {
    return this.semaphore.getMetrics();
  }

  private cachedModels: ModelCatalogEntry[] = getFamilyMeta('google').defaultModels.filter(
    (m) => !/^claude-/i.test(m.id),
  );

  getModelCatalog(): ModelCatalogEntry[] {
    return this.cachedModels;
  }

  async refreshModels(): Promise<ModelCatalogEntry[]> {
    const key = this.resolveApiKey();
    if (!key) return this.cachedModels;
    const defaults = getFamilyMeta('google').defaultModels.filter((m) => !/^claude-/i.test(m.id));
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}&pageSize=100`,
      );
      if (!res.ok) return this.cachedModels;
      const body = (await res.json()) as {
        models?: Array<{
          name?: string;
          displayName?: string;
          inputTokenLimit?: number;
          supportedGenerationMethods?: string[];
        }>;
      };
      if (!Array.isArray(body.models) || body.models.length === 0) return this.cachedModels;

      const seen = new Set<string>();
      const merged: ModelCatalogEntry[] = [];
      for (const m of body.models) {
        const methods = m.supportedGenerationMethods ?? [];
        if (!methods.includes('generateContent')) continue;
        const id = String(m.name ?? '').replace(/^models\//, '').trim();
        if (!id || /(embedding|aqa|imagen|veo|tts|transcribe|live-translate|hydrogen)/i.test(id)) continue;
        if (!/^gemini-(4|helium|[5-9])/i.test(id)) continue;
        if (seen.has(id.toLowerCase())) continue;
        seen.add(id.toLowerCase());
        const known = findCatalogModel('google', id);
        const reasoningLevels: ReasoningEffort[] = /helium/i.test(id)
          ? ['minimal', 'low', 'medium', 'high', 'xhigh']
          : /neon/i.test(id)
            ? ['low', 'medium', 'high', 'xhigh']
            : /flash-lite/i.test(id)
              ? ['minimal', 'low', 'medium', 'high']
              : ['low', 'medium', 'high'];
        merged.push(
          known ?? {
            id,
            label: m.displayName || id,
            contextWindow: m.inputTokenLimit ?? 1_000_000,
            supportsVision: true,
            supportsTools: true,
            supportsReasoningEffort: true,
            reasoningLevels,
          },
        );
      }

      for (const d of defaults) {
        if (!seen.has(d.id.toLowerCase())) {
          seen.add(d.id.toLowerCase());
          merged.push(d);
        }
      }

      if (merged.length > 0) {
        this.cachedModels = merged;
      }
    } catch {
      // keep existing catalog on error
    }
    return this.cachedModels;
  }

  getRuntimeProbe(): ProviderRuntimeProbe {
    const handle = this.rawConfig.vaultKeyHandle || null;
    return {
      family: 'google',
      cliCommand: null,
      cliInstalled: false,
      cliPath: null,
      cliVersion: null,
      installHint: getFamilyMeta('google').installHint,
      authMode: 'api_key',
      hasVaultApiKey: Boolean(handle && this.vault?.hasEntry(handle)),
      vaultKeyHandle: handle,
    };
  }

  private resolveApiKey(): string {
    return resolveProviderApiKey(this.vault, this.rawConfig, this.apiKeyEnv || 'GEMINI_API_KEY');
  }

  async checkHealth(): Promise<HealthCheckResult> {
    const key = this.resolveApiKey();
    const runtimeProbe = this.getRuntimeProbe();
    if (!key) {
      return {
        ok: false,
        status: 'not_configured',
        latencyMs: 0,
        detail: `No API key configured (save in Vault or set env ${this.apiKeyEnv})`,
        runtimeProbe,
        models: this.getModelCatalog().map((m) => m.id),
      };
    }
    return {
      ok: true,
      status: 'healthy',
      latencyMs: 1,
      models: this.getModelCatalog().map((m) => m.id),
      detail: `API key configured (${this.defaultModel})`,
      runtimeProbe,
    };
  }

  async *executeTurn(req: AgentTurnRequest): AsyncGenerator<TurnEvent> {
    const key = this.resolveApiKey();
    if (!key) {
      yield {
        type: 'error',
        code: 'missing_api_key',
        message: `Gemini API key is missing. Configure it in Providers or set ${this.apiKeyEnv}.`,
        retryable: false,
      };
      return;
    }

    const release = await this.semaphore.acquire(req.signal);
    const model = req.modelOverride || this.defaultModel;

    try {
      const ai = new GoogleGenAI({ vertexai: false, apiKey: key });
      const contents = req.messages.map((m) => {
        if (m.role === 'tool') {
          return {
            role: 'user' as const,
            parts: [
              {
                functionResponse: {
                  name: m.toolName ?? 'tool',
                  response: { result: m.content },
                },
              },
            ],
          };
        }
        if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
          const parts: Array<Record<string, unknown>> = [];
          if (m.content) parts.push({ text: m.content });
          for (const tc of m.toolCalls) {
            parts.push({ functionCall: { name: tc.name, args: tc.args } });
          }
          return { role: 'model' as const, parts };
        }
        if (m.role === 'user' && m.images && m.images.length > 0) {
          const parts: Array<Record<string, unknown>> = [
            { text: m.content || 'Inspect the attached image(s).' },
            ...m.images.map((img) => ({
              inlineData: { mimeType: img.mimeType, data: img.dataBase64 },
            })),
          ];
          return { role: 'user' as const, parts };
        }
        return {
          role: m.role === 'assistant' ? ('model' as const) : ('user' as const),
          parts: [{ text: m.content }],
        };
      });

      const config: Record<string, unknown> = {
        systemInstruction: req.systemPrompt,
        abortSignal: req.signal,
      };
      const thinkingConfig = buildGeminiThinkingConfig(req.reasoningEffort);
      if (thinkingConfig) {
        config.thinkingConfig = thinkingConfig;
      }
      if (req.tools.length > 0) {
        config.tools = [
          {
            functionDeclarations: req.tools.map((t) => ({
              name: t.name,
              description: t.description,
              parametersJsonSchema: t.inputSchema,
            })),
          },
        ];
      }

      const stream = await ai.models.generateContentStream({
        model,
        contents,
        config,
      });

      let fcIdx = 0;
      let latestUsageMeta:
        | {
            promptTokenCount?: number;
            candidatesTokenCount?: number;
            cachedContentTokenCount?: number;
            thoughtsTokenCount?: number;
          }
        | undefined;
      for await (const chunk of stream) {
        if (req.signal.aborted) break;
        const meta = (chunk as {
          usageMetadata?: {
            promptTokenCount?: number;
            candidatesTokenCount?: number;
            cachedContentTokenCount?: number;
            thoughtsTokenCount?: number;
          };
        }).usageMetadata;
        if (meta) {
          latestUsageMeta = meta;
        }
        const text = chunk.text;
        if (text) {
          yield { type: 'text_delta', text };
        }
        if (Array.isArray(chunk.functionCalls)) {
          for (const fc of chunk.functionCalls) {
            if (!fc.name) continue;
            const rawFcArgs = fc.args as unknown;
            let parsedArgs: Record<string, unknown> = {};
            let argsParseError: string | undefined;
            let rawArgsText: string | undefined;
            if (rawFcArgs === undefined || rawFcArgs === null) {
              parsedArgs = {};
            } else if (typeof rawFcArgs === 'string') {
              const p = parseToolCallArguments(rawFcArgs);
              parsedArgs = p.args;
              argsParseError = p.parseError;
              rawArgsText = rawFcArgs;
            } else if (typeof rawFcArgs === 'object' && !Array.isArray(rawFcArgs)) {
              parsedArgs = rawFcArgs as Record<string, unknown>;
            } else {
              parsedArgs = { _raw: rawFcArgs };
              argsParseError = 'Tool arguments must be a JSON object.';
              rawArgsText = JSON.stringify(rawFcArgs);
            }
            yield {
              type: 'tool_call_requested',
              callId: fc.id ?? `gfc-${Date.now()}-${fcIdx++}`,
              name: fc.name,
              args: parsedArgs,
              ...(argsParseError ? { argsParseError, rawArgsText } : {}),
            };
          }
        }
      }

      if (latestUsageMeta) {
        yield {
          type: 'usage',
          inputTokens:
            typeof latestUsageMeta.promptTokenCount === 'number' ? latestUsageMeta.promptTokenCount : undefined,
          outputTokens:
            typeof latestUsageMeta.candidatesTokenCount === 'number'
              ? latestUsageMeta.candidatesTokenCount
              : undefined,
          cachedTokens:
            typeof latestUsageMeta.cachedContentTokenCount === 'number'
              ? latestUsageMeta.cachedContentTokenCount
              : undefined,
          reasoningTokens:
            typeof latestUsageMeta.thoughtsTokenCount === 'number'
              ? latestUsageMeta.thoughtsTokenCount
              : undefined,
          cachedIncludedInInput: true,
          reasoningIncludedInOutput: false,
          scope: 'step',
          model,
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
        const msg = err instanceof Error ? err.message : String(err);
        const status = /429|quota|rate.?limit/i.test(msg) ? 429 : /401|403|api.?key|unauthorized/i.test(msg) ? 401 : 500;
        const classified = classifyProviderHttpError(status, msg);
        yield {
          type: 'error',
          code: classified.code,
          message: classified.message,
          retryable: classified.retryable,
        };
      }
    } finally {
      release();
    }
  }
}
