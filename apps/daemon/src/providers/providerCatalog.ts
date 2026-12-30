import type {
  ModelCatalogEntry,
  ProviderCliInstallSpec,
  ProviderFamily,
  ProviderKind,
  ReasoningEffort,
} from '@command-center/shared';
import type { VaultService } from '../vault/vaultService.js';

export interface ProviderFamilyMeta {
  family: ProviderFamily;
  displayName: string;
  subscriptionLabel: string;
  cliKind: ProviderKind | null;
  apiKind: ProviderKind | null;
  cliCommand: string | null;
  cliInstall: {
    method: 'npm_global' | 'official_script';
    packageName: string | null;
    windowsCommand: string;
    unixCommand: string;
  } | null;
  installHint: string;
  apiKeyEnv: string | null;
  defaultApiBaseUrl: string | null;
  domainScope: string | null;
  defaultModels: ModelCatalogEntry[];
}

export const PROVIDER_FAMILIES: ProviderFamilyMeta[] = [
  {
    family: 'google',
    displayName: 'Google (Gemini / Antigravity)',
    subscriptionLabel: 'Google AI Pro / Ultra via Antigravity CLI (agy acp)',
    cliKind: 'google_acp',
    apiKind: 'gemini_api',
    cliCommand: 'agy',
    cliInstall: {
      method: 'official_script',
      packageName: null,
      windowsCommand: 'irm https://antigravity.google/cli/install.ps1 | iex',
      unixCommand: 'curl -fsSL https://antigravity.google/cli/install.sh | sh',
    },
    installHint: 'irm https://antigravity.google/cli/install.ps1 | iex (Windows) or curl -fsSL https://antigravity.google/cli/install.sh | sh (macOS/Linux)',
    apiKeyEnv: 'GEMINI_API_KEY',
    defaultApiBaseUrl: 'https://generativelanguage.googleapis.com',
    domainScope: 'generativelanguage.googleapis.com',
    defaultModels: [
      {
        id: 'gemini-4-carbon',
        label: 'Gemini 4 Carbon',
        contextWindow: 1_000_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'gemini-4-neon',
        label: 'Gemini 4 Neon',
        contextWindow: 1_000_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high', 'xhigh'],
      },
      {
        id: 'gemini-4-argon',
        label: 'Gemini 4 Argon',
        contextWindow: 1_000_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'gemini-helium',
        label: 'Gemini Helium',
        contextWindow: 1_000_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['minimal', 'low', 'medium', 'high', 'xhigh'],
      },
      {
        id: 'claude-opus-5-5',
        label: 'Claude Opus 5.5 (via Google)',
        contextWindow: 200_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high', 'max'],
      },
      {
        id: 'claude-sonnet-5-5',
        label: 'Claude Sonnet 5.5 (via Google)',
        contextWindow: 200_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high', 'max'],
      },
    ],
  },
  {
    family: 'claude',
    displayName: 'Claude (Anthropic)',
    subscriptionLabel: 'Anthropic Pro / Max via Claude Code CLI',
    cliKind: 'claude_cli',
    apiKind: 'anthropic_api',
    cliCommand: 'claude',
    cliInstall: {
      method: 'npm_global',
      packageName: '@anthropic-ai/claude-code',
      windowsCommand: 'npm install -g @anthropic-ai/claude-code',
      unixCommand: 'npm install -g @anthropic-ai/claude-code',
    },
    installHint: 'npm install -g @anthropic-ai/claude-code (then run: claude auth login)',
    apiKeyEnv: 'ANTHROPIC_API_KEY',
    defaultApiBaseUrl: 'https://api.anthropic.com',
    domainScope: 'api.anthropic.com',
    defaultModels: [
      {
        id: 'claude-opus-5-6',
        label: 'Claude Opus 5.6',
        contextWindow: 200_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        id: 'claude-sonnet-5-6',
        label: 'Claude Sonnet 5.6',
        contextWindow: 200_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        id: 'claude-haiku-5-5',
        label: 'Claude Haiku 5.5',
        contextWindow: 200_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        id: 'claude-fable-5-2',
        label: 'Claude Fable 5.2',
        contextWindow: 200_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
    ],
  },
  {
    family: 'chatgpt',
    displayName: 'ChatGPT (OpenAI)',
    subscriptionLabel: 'OpenAI Plus / Pro via Codex CLI',
    cliKind: 'codex_cli',
    apiKind: 'openai_api',
    cliCommand: 'codex',
    cliInstall: {
      method: 'npm_global',
      packageName: '@openai/codex',
      windowsCommand: 'npm install -g @openai/codex',
      unixCommand: 'npm install -g @openai/codex',
    },
    installHint: 'npm install -g @openai/codex (then run: codex login)',
    apiKeyEnv: 'OPENAI_API_KEY',
    defaultApiBaseUrl: 'https://api.openai.com/v1',
    domainScope: 'api.openai.com',
    defaultModels: [
      {
        id: 'gpt-6.3-astra',
        label: 'GPT-6.3 Astra',
        contextWindow: 400_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        id: 'gpt-6.2-sol',
        label: 'GPT-6.2 Sol',
        contextWindow: 400_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'],
      },
      {
        id: 'gpt-6.1-terra',
        label: 'GPT-6.1 Terra',
        contextWindow: 400_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'],
      },
      {
        id: 'gpt-6-luna',
        label: 'GPT-6 Luna',
        contextWindow: 400_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['none', 'minimal', 'low', 'medium', 'high'],
      },
    ],
  },
  {
    family: 'grok',
    displayName: 'Grok (xAI)',
    subscriptionLabel: 'SuperGrok / X Premium+ via Grok CLI (OAuth / device-code)',
    cliKind: 'grok_cli',
    apiKind: 'xai_api',
    cliCommand: 'grok',
    cliInstall: {
      method: 'npm_global',
      packageName: '@xai-org/grok-cli',
      windowsCommand: 'npm install -g @xai-org/grok-cli',
      unixCommand: 'npm install -g @xai-org/grok-cli',
    },
    installHint: 'npm install -g @xai-org/grok-cli (then run: grok auth login --device-code)',
    apiKeyEnv: 'XAI_API_KEY',
    defaultApiBaseUrl: 'https://api.x.ai/v1',
    domainScope: 'api.x.ai',
    defaultModels: [
      {
        id: 'grok-4.7',
        label: 'Grok 4.7',
        contextWindow: 500_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high', 'xhigh'],
      },
      {
        id: 'grok-build-0.1',
        label: 'Grok Build 0.1',
        contextWindow: 256_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high', 'xhigh'],
      },
    ],
  },
  {
    family: 'fireworks',
    displayName: 'Fireworks AI',
    subscriptionLabel: 'Official Fireworks AI Serverless API (fireworks.ai)',
    cliKind: null,
    apiKind: 'fireworks_api',
    cliCommand: null,
    cliInstall: null,
    installHint: 'One API key unlocks all Fireworks serverless models. Generate a key at https://fireworks.ai/account/api-keys and save it in the encrypted Vault.',
    apiKeyEnv: 'FIREWORKS_API_KEY',
    defaultApiBaseUrl: 'https://api.fireworks.ai/inference/v1',
    domainScope: 'api.fireworks.ai',
    defaultModels: [
      {
        id: 'accounts/fireworks/models/deepseek-v4p1-flash',
        label: 'DeepSeek V4.1 Flash',
        contextWindow: 256_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'accounts/fireworks/models/deepseek-v4-pro',
        label: 'DeepSeek V4 Pro',
        contextWindow: 256_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'accounts/fireworks/models/deepseek-v3p2',
        label: 'DeepSeek V3.2',
        contextWindow: 163_840,
        supportsVision: false,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'accounts/fireworks/models/deepseek-v3p1',
        label: 'DeepSeek V3.1',
        contextWindow: 163_840,
        supportsVision: false,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'accounts/fireworks/models/deepseek-r1',
        label: 'DeepSeek R1',
        contextWindow: 163_840,
        supportsVision: false,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'accounts/fireworks/models/kimi-k3p1-pro',
        label: 'Kimi K3.1 Pro',
        contextWindow: 256_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'accounts/fireworks/models/kimi-k3',
        label: 'Kimi K3',
        contextWindow: 256_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'accounts/fireworks/models/kimi-k2p6',
        label: 'Kimi K2.6',
        contextWindow: 256_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'accounts/fireworks/models/glm-5p3',
        label: 'GLM 5.3',
        contextWindow: 200_000,
        supportsVision: false,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'accounts/fireworks/models/glm-5p3-flash',
        label: 'GLM 5.3 Flash',
        contextWindow: 200_000,
        supportsVision: false,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'accounts/fireworks/models/minimax-m4',
        label: 'MiniMax M4',
        contextWindow: 200_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'accounts/fireworks/models/minimax-m3p1-flash',
        label: 'MiniMax M3.1 Flash',
        contextWindow: 200_000,
        supportsVision: false,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'accounts/fireworks/models/qwen3-coder-480b-a35b-instruct',
        label: 'Qwen3 Coder 480B (Coding)',
        contextWindow: 262_144,
        supportsVision: false,
        supportsTools: true,
        supportsReasoningEffort: false,
      },
      {
        id: 'accounts/fireworks/models/qwen3-235b-a22b',
        label: 'Qwen3 235B A22B',
        contextWindow: 131_072,
        supportsVision: false,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'accounts/fireworks/models/qwen3-vl-8b-instruct',
        label: 'Qwen3 VL 8B (Vision)',
        contextWindow: 131_072,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: false,
      },
      {
        id: 'accounts/fireworks/models/qwen2-5-vl-72b-instruct',
        label: 'Qwen 2.5 VL 72B (Vision)',
        contextWindow: 128_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: false,
      },
      {
        id: 'accounts/fireworks/models/gpt-oss-120b',
        label: 'GPT-OSS 120B',
        contextWindow: 131_072,
        supportsVision: false,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'accounts/fireworks/models/llama4-maverick-instruct-basic',
        label: 'Llama 4 Maverick (Vision)',
        contextWindow: 1_000_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: false,
      },
      {
        id: 'accounts/fireworks/models/llama-v3p3-70b-instruct',
        label: 'Llama 3.3 70B Instruct',
        contextWindow: 131_072,
        supportsVision: false,
        supportsTools: true,
        supportsReasoningEffort: false,
      },
      {
        id: 'accounts/fireworks/models/llama-v3p1-70b-instruct',
        label: 'Llama 3.1 70B Instruct',
        contextWindow: 131_072,
        supportsVision: false,
        supportsTools: true,
        supportsReasoningEffort: false,
      },
    ],
  },
  {
    family: 'openrouter',
    displayName: 'OpenRouter',
    subscriptionLabel: 'Official OpenRouter Unified API (openrouter.ai)',
    cliKind: null,
    apiKind: 'openrouter_api',
    cliCommand: null,
    cliInstall: null,
    installHint: 'One API key unlocks 200+ models across Anthropic, OpenAI, Google, DeepSeek, Meta, and more. Generate a key at https://openrouter.ai/keys and save it in the encrypted Vault.',
    apiKeyEnv: 'OPENROUTER_API_KEY',
    defaultApiBaseUrl: 'https://openrouter.ai/api/v1',
    domainScope: 'openrouter.ai',
    defaultModels: [
      {
        id: 'openrouter/auto',
        label: 'OpenRouter Auto (Best Router)',
        contextWindow: 200_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'openrouter/auto-code',
        label: 'OpenRouter Auto Code',
        contextWindow: 200_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'openrouter/free',
        label: 'OpenRouter Free Router',
        contextWindow: 128_000,
        supportsVision: false,
        supportsTools: true,
        supportsReasoningEffort: false,
      },
      {
        id: 'anthropic/claude-opus-5.5',
        label: 'Claude Opus 5.5 (via OpenRouter)',
        contextWindow: 200_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high', 'xhigh'],
      },
      {
        id: 'anthropic/claude-sonnet-5.5',
        label: 'Claude Sonnet 5.5 (via OpenRouter)',
        contextWindow: 200_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high', 'xhigh'],
      },
      {
        id: 'openai/gpt-6-astra',
        label: 'GPT-6 Astra (via OpenRouter)',
        contextWindow: 400_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high', 'xhigh'],
      },
      {
        id: 'openai/gpt-4o',
        label: 'GPT-4o (via OpenRouter)',
        contextWindow: 128_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: false,
      },
      {
        id: 'openai/gpt-oss-120b',
        label: 'GPT-OSS 120B (via OpenRouter)',
        contextWindow: 131_072,
        supportsVision: false,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'google/gemini-3.8-flash',
        label: 'Gemini 3.8 Flash (via OpenRouter)',
        contextWindow: 1_000_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['minimal', 'low', 'medium', 'high'],
      },
      {
        id: 'deepseek/deepseek-v4.1-flash',
        label: 'DeepSeek V4.1 Flash (via OpenRouter)',
        contextWindow: 256_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'deepseek/deepseek-v4-pro',
        label: 'DeepSeek V4 Pro (via OpenRouter)',
        contextWindow: 256_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high'],
      },
      {
        id: 'x-ai/grok-4',
        label: 'Grok 4 (via OpenRouter)',
        contextWindow: 256_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: true,
        reasoningLevels: ['low', 'medium', 'high', 'xhigh'],
      },
      {
        id: 'google/gemma-4-31b-it:free',
        label: 'Gemma 4 31B Free (via OpenRouter)',
        contextWindow: 128_000,
        supportsVision: true,
        supportsTools: true,
        supportsReasoningEffort: false,
      },
    ],
  },
  {
    family: 'local',
    displayName: 'Local Models',
    subscriptionLabel: 'llama-server / Ollama / LM Studio / vLLM (OpenAI-compatible)',
    cliKind: null,
    apiKind: 'openai_compat',
    cliCommand: null,
    cliInstall: null,
    installHint: 'Run llama-server, Ollama (http://127.0.0.1:11434/v1), LM Studio, or vLLM locally.',
    apiKeyEnv: null,
    defaultApiBaseUrl: 'http://127.0.0.1:8080/v1',
    domainScope: null,
    defaultModels: [],
  },
  {
    family: 'opencode' as ProviderFamily,
    displayName: 'OpenCode',
    subscriptionLabel: 'OpenCode CLI & OpenCode Zen API',
    cliKind: 'opencode_cli',
    apiKind: 'opencode',
    cliCommand: 'opencode',
    cliInstall: {
      method: 'npm_global',
      packageName: 'opencode-ai',
      windowsCommand: 'npm install -g opencode-ai',
      unixCommand: 'npm install -g opencode-ai',
    },
    installHint: 'npm install -g opencode-ai',
    apiKeyEnv: 'OPENCODE_API_KEY',
    defaultApiBaseUrl: 'https://opencode.ai/zen/v1',
    domainScope: 'opencode.ai',
    defaultModels: [],
  },
];

export function getProviderFamily(kind: ProviderKind): ProviderFamily {
  switch (kind) {
    case 'google_acp':
    case 'gemini_api':
      return 'google';
    case 'claude_cli':
    case 'anthropic_api':
      return 'claude';
    case 'codex_cli':
    case 'openai_api':
      return 'chatgpt';
    case 'grok_cli':
    case 'xai_api':
      return 'grok';
    case 'fireworks_api':
      return 'fireworks';
    case 'openrouter_api':
      return 'openrouter';
    case 'opencode_cli':
    case 'opencode':
      return 'opencode' as ProviderFamily;
    case 'openai_compat':
      return 'local';
  }
}

export function getFamilyMeta(family: ProviderFamily): ProviderFamilyMeta {
  return PROVIDER_FAMILIES.find((f) => f.family === family || (String(f.family) === String(family)))!;
}

export function getCliInstallSpec(
  family: ProviderFamily,
  platform: NodeJS.Platform = process.platform,
): ProviderCliInstallSpec | null {
  const meta = getFamilyMeta(family);
  if (!meta.cliInstall) return null;
  return {
    method: meta.cliInstall.method,
    packageName: meta.cliInstall.packageName,
    commandPreview:
      platform === 'win32' ? meta.cliInstall.windowsCommand : meta.cliInstall.unixCommand,
    requiresNpm: meta.cliInstall.method === 'npm_global',
  };
}

export function isApiProviderKind(kind: ProviderKind): boolean {
  return (
    kind === 'gemini_api' ||
    kind === 'anthropic_api' ||
    kind === 'openai_api' ||
    kind === 'xai_api' ||
    kind === 'fireworks_api' ||
    kind === 'openrouter_api' ||
    kind === 'opencode'
  );
}

export function isCliProviderKind(kind: ProviderKind): boolean {
  return (
    kind === 'google_acp' ||
    kind === 'claude_cli' ||
    kind === 'codex_cli' ||
    kind === 'grok_cli' ||
    kind === 'opencode_cli'
  );
}

export function providerVaultHandle(providerId: string): string {
  const safe = providerId.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 48);
  return `provider-${safe}`.slice(0, 64);
}

export function resolveProviderApiKey(
  vault: VaultService | undefined,
  config: { apiKey?: string; vaultKeyHandle?: string; apiKeyEnv?: string },
  defaultEnvName?: string,
): string {
  if (config.vaultKeyHandle && vault) {
    const secret = vault.resolveInternalSecret(config.vaultKeyHandle);
    if (secret) return secret;
  }
  if (config.apiKey) return config.apiKey;
  const envKey = config.apiKeyEnv || defaultEnvName;
  if (envKey && process.env[envKey]) return process.env[envKey]!;
  return '';
}

export function findCatalogModel(family: ProviderFamily, modelId: string): ModelCatalogEntry | undefined {
  const meta = getFamilyMeta(family);
  const lower = modelId.toLowerCase();
  return meta.defaultModels.find((m) => m.id.toLowerCase() === lower);
}

export function mapReasoningBudgetTokens(effort: ReasoningEffort | null | undefined): number | null {
  switch (effort) {
    case 'none':
      return 0;
    case 'minimal':
      return 512;
    case 'low':
      return 1024;
    case 'medium':
      return 4096;
    case 'high':
      return 10240;
    case 'xhigh':
      return 24576;
    case 'max':
      return 32768;
    default:
      return null;
  }
}

export interface ClassifiedError {
  code: 'auth_expired' | 'rate_limited' | 'not_configured' | 'http_error' | 'cli_error';
  message: string;
  retryable: boolean;
  retryAfterSec?: number;
}

export function classifyProviderHttpError(status: number, bodyText: string, retryAfterHeader?: string | null): ClassifiedError {
  const trimmed = bodyText.slice(0, 400).trim();
  if (status === 401 || status === 403 || /invalid[_\s-]?api[_\s-]?key|unauthorized|authentication|expired token/i.test(trimmed)) {
    return {
      code: 'auth_expired',
      message: trimmed || `HTTP ${status}: authentication failed or expired.`,
      retryable: false,
    };
  }
  if (status === 429 || /rate[_\s-]?limit|quota exceeded|too many requests/i.test(trimmed)) {
    const parsedRetry = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) : NaN;
    return {
      code: 'rate_limited',
      message: trimmed || `HTTP 429: provider rate limit reached.`,
      retryable: true,
      retryAfterSec: Number.isFinite(parsedRetry) && parsedRetry > 0 ? parsedRetry : undefined,
    };
  }
  return {
    code: 'http_error',
    message: `HTTP ${status}: ${trimmed || 'request failed'}`,
    retryable: status >= 500,
  };
}

export function classifyCliError(text: string): ClassifiedError {
  const clean = text.slice(0, 500).trim();
  if (/not found on path|enoent|command not found/i.test(clean)) {
    return { code: 'not_configured', message: clean, retryable: false };
  }
  if (/unauthorized|not logged in|please log in|auth expired|token expired|invalid api key|login required|401|sign in/i.test(clean)) {
    return { code: 'auth_expired', message: clean || 'CLI authentication expired. Please re-authenticate.', retryable: false };
  }
  if (/rate[_\s-]?limit|quota|too many requests|429|usage limit/i.test(clean)) {
    return { code: 'rate_limited', message: clean || 'Provider rate limit reached.', retryable: true };
  }
  return { code: 'cli_error', message: clean || 'CLI subprocess error', retryable: false };
}
