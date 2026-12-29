import type { BillingMode, ProviderKind } from '@command-center/shared';

export interface ModelPricingRate {
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
  cachedInputPerMillionUsd: number;
}

export const PRICING_CATALOG_UPDATED_AT = '2026-12-01';

const DEFAULT_API_RATE: ModelPricingRate = {
  inputPerMillionUsd: 2.0,
  outputPerMillionUsd: 8.0,
  cachedInputPerMillionUsd: 0.5,
};

const ZERO_RATE: ModelPricingRate = {
  inputPerMillionUsd: 0,
  outputPerMillionUsd: 0,
  cachedInputPerMillionUsd: 0,
};

/**
 * Reference API-equivalent pricing table (USD per 1M tokens).
 * Used strictly for local cost estimation and API-equivalent attribution.
 */
const MODEL_PRICING_RULES: Array<{ match: RegExp; rate: ModelPricingRate }> = [
  // Claude / Anthropic
  { match: /claude[-_ ]?opus/i, rate: { inputPerMillionUsd: 15.0, outputPerMillionUsd: 75.0, cachedInputPerMillionUsd: 1.5 } },
  { match: /claude[-_ ]?sonnet/i, rate: { inputPerMillionUsd: 3.0, outputPerMillionUsd: 15.0, cachedInputPerMillionUsd: 0.3 } },
  { match: /claude[-_ ]?haiku/i, rate: { inputPerMillionUsd: 0.8, outputPerMillionUsd: 4.0, cachedInputPerMillionUsd: 0.08 } },
  { match: /claude[-_ ]?fable/i, rate: { inputPerMillionUsd: 5.0, outputPerMillionUsd: 25.0, cachedInputPerMillionUsd: 0.5 } },

  // Gemini / Google
  { match: /gemini[-_ ]?4[-_ ]?neon/i, rate: { inputPerMillionUsd: 1.5, outputPerMillionUsd: 7.5, cachedInputPerMillionUsd: 0.15 } },
  { match: /gemini[-_ ]?4[-_ ]?carbon/i, rate: { inputPerMillionUsd: 3.0, outputPerMillionUsd: 15.0, cachedInputPerMillionUsd: 0.3 } },
  { match: /gemini[-_ ]?4[-_ ]?argon/i, rate: { inputPerMillionUsd: 0.75, outputPerMillionUsd: 3.5, cachedInputPerMillionUsd: 0.075 } },
  { match: /gemini[-_ ]?helium/i, rate: { inputPerMillionUsd: 0.5, outputPerMillionUsd: 2.0, cachedInputPerMillionUsd: 0.05 } },
  { match: /gemini.*pro/i, rate: { inputPerMillionUsd: 1.25, outputPerMillionUsd: 10.0, cachedInputPerMillionUsd: 0.125 } },
  { match: /gemini.*flash/i, rate: { inputPerMillionUsd: 0.3, outputPerMillionUsd: 2.5, cachedInputPerMillionUsd: 0.03 } },

  // OpenAI / Codex
  { match: /gpt[-_ ]?6\.3[-_ ]?astra/i, rate: { inputPerMillionUsd: 5.0, outputPerMillionUsd: 20.0, cachedInputPerMillionUsd: 0.5 } },
  { match: /gpt[-_ ]?6\.2[-_ ]?sol/i, rate: { inputPerMillionUsd: 2.5, outputPerMillionUsd: 10.0, cachedInputPerMillionUsd: 0.25 } },
  { match: /gpt[-_ ]?6\.1[-_ ]?terra/i, rate: { inputPerMillionUsd: 1.25, outputPerMillionUsd: 5.0, cachedInputPerMillionUsd: 0.125 } },
  { match: /gpt[-_ ]?6[-_ ]?luna/i, rate: { inputPerMillionUsd: 0.4, outputPerMillionUsd: 1.6, cachedInputPerMillionUsd: 0.04 } },
  { match: /gpt[-_ ]?5|o3|o4/i, rate: { inputPerMillionUsd: 2.5, outputPerMillionUsd: 10.0, cachedInputPerMillionUsd: 0.25 } },
  { match: /gpt[-_ ]?4o[-_ ]?mini/i, rate: { inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.6, cachedInputPerMillionUsd: 0.075 } },

  // xAI / Grok
  { match: /grok[-_ ]?4\.7/i, rate: { inputPerMillionUsd: 3.0, outputPerMillionUsd: 15.0, cachedInputPerMillionUsd: 0.75 } },
  { match: /grok[-_ ]?build/i, rate: { inputPerMillionUsd: 1.5, outputPerMillionUsd: 6.0, cachedInputPerMillionUsd: 0.35 } },
  { match: /grok.*mini|grok.*fast/i, rate: { inputPerMillionUsd: 0.3, outputPerMillionUsd: 0.5, cachedInputPerMillionUsd: 0.075 } },
  { match: /grok/i, rate: { inputPerMillionUsd: 3.0, outputPerMillionUsd: 15.0, cachedInputPerMillionUsd: 0.75 } },

  // Fireworks / Open-weights hosted
  { match: /deepseek.*flash|deepseek.*v4/i, rate: { inputPerMillionUsd: 0.35, outputPerMillionUsd: 1.1, cachedInputPerMillionUsd: 0.09 } },
  { match: /deepseek/i, rate: { inputPerMillionUsd: 0.55, outputPerMillionUsd: 2.19, cachedInputPerMillionUsd: 0.14 } },
  { match: /llama|qwen|mistral|kimi/i, rate: { inputPerMillionUsd: 0.4, outputPerMillionUsd: 0.9, cachedInputPerMillionUsd: 0.1 } },
];

export function classifyBillingMode(kind: ProviderKind | string | null | undefined): BillingMode {
  switch (kind) {
    case 'google_acp':
    case 'claude_cli':
    case 'codex_cli':
    case 'grok_cli':
      return 'subscription';
    case 'gemini_api':
    case 'anthropic_api':
    case 'openai_api':
    case 'xai_api':
    case 'fireworks_api':
    case 'openrouter_api':
    case 'opencode':
      return 'api';
    case 'openai_compat':
      return 'local';
    default:
      return 'unknown';
  }
}

export function resolveModelPricing(
  modelId: string | null | undefined,
  billingMode: BillingMode,
): ModelPricingRate {
  if (billingMode === 'local') return ZERO_RATE;
  const normalized = (modelId ?? '').trim();
  if (!normalized) return DEFAULT_API_RATE;
  if (/(?:opencode\/(?:big-pickle|grok-code|minimax.*free|glm.*free)|-free$|:free$)/i.test(normalized)) {
    return ZERO_RATE;
  }
  for (const rule of MODEL_PRICING_RULES) {
    if (rule.match.test(normalized)) {
      return rule.rate;
    }
  }
  return DEFAULT_API_RATE;
}

export function computeEstimatedCostUsd(input: {
  modelId: string | null | undefined;
  billingMode: BillingMode;
  inputTokens: number;
  uncachedInputTokens?: number;
  outputTokens: number;
  cachedTokens?: number;
  cacheCreationTokens?: number;
  reasoningTokens?: number;
  cachedIncludedInInput?: boolean;
  /**
   * When false (e.g. Gemini `thoughtsTokenCount`), reasoningTokens are additive on top of outputTokens.
   * When true or omitted (canonical ledger & OpenAI/Anthropic/Fireworks/xAI/OpenRouter),
   * reasoningTokens are already included inside outputTokens and MUST NOT be double-billed.
   */
  reasoningIncludedInOutput?: boolean;
}): number {
  if (input.billingMode === 'local') return 0;
  const rate = resolveModelPricing(input.modelId, input.billingMode);
  const safeInput = Math.max(0, Number.isFinite(input.inputTokens) ? input.inputTokens : 0);
  const safeOutput = Math.max(0, Number.isFinite(input.outputTokens) ? input.outputTokens : 0);
  const safeReasoning = Math.max(0, Number.isFinite(input.reasoningTokens ?? 0) ? (input.reasoningTokens ?? 0) : 0);
  const rawCached = Math.max(0, Number.isFinite(input.cachedTokens ?? 0) ? (input.cachedTokens ?? 0) : 0);
  const safeCacheCreate = Math.max(
    0,
    Number.isFinite(input.cacheCreationTokens ?? 0) ? (input.cacheCreationTokens ?? 0) : 0,
  );

  let uncachedInput: number;
  let safeCached: number;
  if (input.uncachedInputTokens !== undefined && Number.isFinite(input.uncachedInputTokens)) {
    uncachedInput = Math.max(0, input.uncachedInputTokens);
    safeCached = rawCached;
  } else if (input.cachedIncludedInInput === false) {
    uncachedInput = safeInput;
    safeCached = rawCached;
  } else {
    const totalInput = Math.max(safeInput, rawCached);
    safeCached = Math.min(totalInput, rawCached);
    uncachedInput = Math.max(0, totalInput - safeCached);
  }

  const billedOutput =
    input.reasoningIncludedInOutput === false
      ? safeOutput + safeReasoning
      : Math.max(safeOutput, safeReasoning);

  const usd =
    (uncachedInput / 1_000_000) * rate.inputPerMillionUsd +
    (safeCached / 1_000_000) * rate.cachedInputPerMillionUsd +
    (safeCacheCreate / 1_000_000) * (rate.inputPerMillionUsd * 1.25) +
    (billedOutput / 1_000_000) * rate.outputPerMillionUsd;
  return Math.round(usd * 1_000_000) / 1_000_000;
}
