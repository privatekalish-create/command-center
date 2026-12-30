import type {
  AgentRecord,
  HealthStatus,
  ModelCatalogEntry,
  ProviderFamilyCatalogItem,
  ProviderRecord,
  ProviderRuntimeProbe,
  ProviderTelemetry,
} from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';
import type { EventBus } from '../runtime/eventBus.js';
import type { VaultService } from '../vault/vaultService.js';
import { AnthropicApiAdapter } from './anthropicApiAdapter.js';
import { ClaudeCliAdapter } from './claudeCliAdapter.js';
import { CodexCliAdapter } from './codexCliAdapter.js';
import { FireworksApiAdapter } from './fireworksApiAdapter.js';
import { GeminiApiAdapter } from './geminiApiAdapter.js';
import { GoogleAcpAdapter } from './googleAcpAdapter.js';
import { GrokCliAdapter } from './grokCliAdapter.js';
import { OpenAIApiAdapter } from './openaiApiAdapter.js';
import { OpenAICompatAdapter } from './openAICompatAdapter.js';
import { OpenCodeApiAdapter } from './openCodeApiAdapter.js';
import { OpenCodeCliAdapter } from './openCodeCliAdapter.js';
import { OpenRouterApiAdapter } from './openRouterApiAdapter.js';
import { probeCliRuntime } from './processUtils.js';
import { getCliInstallSpec, getProviderFamily, PROVIDER_FAMILIES } from './providerCatalog.js';
import type { ModelProviderAdapter } from './types.js';
import { XaiApiAdapter } from './xaiApiAdapter.js';

export interface RouteSelection {
  adapter: ModelProviderAdapter;
  provider: ProviderRecord;
  usedFallback: boolean;
  reason?: string;
}

export class ModelRouter {
  private adapters = new Map<string, ModelProviderAdapter>();
  private availableModels = new Map<string, string[]>();
  private modelCatalogs = new Map<string, ModelCatalogEntry[]>();
  private providerSignatures = new Map<string, string>();
  private runtimeProbes = new Map<string, ProviderRuntimeProbe>();
  private rateLimitResetByProvider = new Map<string, string | null>();
  private healthTimer: ReturnType<typeof setInterval> | null = null;

  private computeProviderSignature(record: ProviderRecord): string {
    return `${record.kind}|${String(record.config.baseUrl ?? '')}|${String(record.config.vaultKeyHandle ?? '')}`;
  }

  constructor(
    private readonly store: CommandCenterStore,
    private readonly eventBus: EventBus,
    private readonly healthCheckIntervalMs = 30_000,
    private readonly vault?: VaultService,
  ) {
    this.syncFromStore();
  }

  private buildAdapter(record: ProviderRecord): ModelProviderAdapter {
    const onSlotChange = () => {
      const tel = this.getProviderTelemetry(record.id);
      if (tel) this.eventBus.emitEvent({ type: 'provider_telemetry', data: tel });
    };

    switch (record.kind) {
      case 'google_acp':
        return new GoogleAcpAdapter(record.id, record.name, record.config, record.maxSlots, onSlotChange);
      case 'gemini_api':
        return new GeminiApiAdapter(record.id, record.name, record.config, record.maxSlots, onSlotChange, this.vault);
      case 'claude_cli':
        return new ClaudeCliAdapter(record.id, record.name, record.config, record.maxSlots, onSlotChange);
      case 'anthropic_api':
        return new AnthropicApiAdapter(record.id, record.name, record.config, record.maxSlots, onSlotChange, this.vault);
      case 'codex_cli':
        return new CodexCliAdapter(record.id, record.name, record.config, record.maxSlots, onSlotChange);
      case 'openai_api':
        return new OpenAIApiAdapter(record.id, record.name, record.config, record.maxSlots, onSlotChange, this.vault);
      case 'grok_cli':
        return new GrokCliAdapter(record.id, record.name, record.config, record.maxSlots, onSlotChange);
      case 'xai_api':
        return new XaiApiAdapter(record.id, record.name, record.config, record.maxSlots, onSlotChange, this.vault);
      case 'fireworks_api':
        return new FireworksApiAdapter(record.id, record.name, record.config, record.maxSlots, onSlotChange, this.vault);
      case 'openrouter_api':
        return new OpenRouterApiAdapter(record.id, record.name, record.config, record.maxSlots, onSlotChange, this.vault);
      case 'opencode':
        return new OpenCodeApiAdapter(record.id, record.name, record.config, record.maxSlots, onSlotChange, this.vault);
      case 'opencode_cli':
        return new OpenCodeCliAdapter(record.id, record.name, record.config, record.maxSlots, onSlotChange);
      case 'openai_compat':
        return new OpenAICompatAdapter(record.id, record.name, record.config, record.maxSlots, onSlotChange, this.vault);
    }
  }

  syncFromStore(): void {
    const records = this.store.listProviders();
    const validIds = new Set(records.map((r) => r.id));

    for (const [id, adapter] of this.adapters.entries()) {
      if (!validIds.has(id)) {
        void adapter.dispose?.();
        this.adapters.delete(id);
        this.availableModels.delete(id);
        this.modelCatalogs.delete(id);
        this.providerSignatures.delete(id);
        this.runtimeProbes.delete(id);
        this.rateLimitResetByProvider.delete(id);
      }
    }

    for (const record of records) {
      const existing = this.adapters.get(record.id);
      if (existing) {
        void existing.dispose?.();
      }
      try {
        const adapter = this.buildAdapter(record);
        this.adapters.set(record.id, adapter);
        this.providerSignatures.set(record.id, this.computeProviderSignature(record));
        if (adapter.getModelCatalog) {
          this.modelCatalogs.set(record.id, adapter.getModelCatalog());
        }
      } catch (err) {
        this.store.updateProviderHealth(
          record.id,
          'offline',
          null,
          `Invalid config: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  rebuildProvider(id: string): void {
    const record = this.store.getProvider(id);
    const existing = this.adapters.get(id);
    const prevSig = this.providerSignatures.get(id);
    const prevCatalog = this.modelCatalogs.get(id);
    if (existing) {
      void existing.dispose?.();
      this.adapters.delete(id);
    }
    if (!record) {
      this.availableModels.delete(id);
      this.modelCatalogs.delete(id);
      this.providerSignatures.delete(id);
      this.runtimeProbes.delete(id);
      this.rateLimitResetByProvider.delete(id);
      return;
    }
    const nextSig = this.computeProviderSignature(record);
    try {
      const adapter = this.buildAdapter(record);
      this.adapters.set(record.id, adapter);
      this.providerSignatures.set(record.id, nextSig);
      const baseCatalog = adapter.getModelCatalog?.() ?? [];
      if (prevSig && prevSig === nextSig && prevCatalog && prevCatalog.length > 0) {
        adapter.seedModelCatalog?.(prevCatalog);
        const mergedCatalog = adapter.getModelCatalog?.() ?? prevCatalog;
        this.modelCatalogs.set(record.id, mergedCatalog);
        this.availableModels.set(record.id, mergedCatalog.map((m) => m.id));
      } else {
        if (adapter.getModelCatalog) {
          this.modelCatalogs.set(record.id, baseCatalog);
        } else {
          this.modelCatalogs.delete(record.id);
        }
        if (prevSig !== nextSig) {
          this.availableModels.delete(id);
        }
      }
      this.rateLimitResetByProvider.delete(id);
    } catch (err) {
      this.store.updateProviderHealth(
        record.id,
        'offline',
        null,
        `Invalid config: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const tel = this.getProviderTelemetry(id);
    if (tel) this.eventBus.emitEvent({ type: 'provider_telemetry', data: tel });
  }

  getAdapter(providerId: string): ModelProviderAdapter | null {
    return this.adapters.get(providerId) ?? null;
  }

  listProvidersWithTelemetry(): ProviderRecord[] {
    return this.store.listProviders().map((p) => {
      const adapter = this.adapters.get(p.id);
      const metrics = adapter?.getSlotMetrics() ?? { activeSlots: 0, maxSlots: p.maxSlots, queuedRequests: 0 };
      const catalog = this.modelCatalogs.get(p.id) ?? adapter?.getModelCatalog?.() ?? [];
      return {
        ...p,
        activeSlots: metrics.activeSlots,
        maxSlots: metrics.maxSlots,
        queuedRequests: metrics.queuedRequests,
        pooledSessions: adapter?.getPooledSessionCount?.() ?? 0,
        availableModels: this.availableModels.get(p.id) ?? catalog.map((m) => m.id),
        supportsVision: adapter?.capabilities.supportsVision ?? false,
        supportsTools: adapter?.capabilities.supportsTools ?? false,
        supportsReasoningEffort: adapter?.capabilities.supportsReasoningEffort ?? false,
        maxContextTokens: adapter?.capabilities.maxContextTokens ?? 32768,
        modelCatalog: catalog,
        runtimeProbe: this.runtimeProbes.get(p.id),
        rateLimitResetAt: this.rateLimitResetByProvider.get(p.id) ?? null,
      };
    });
  }

  getProviderTelemetry(id: string): ProviderTelemetry | null {
    const p = this.store.getProvider(id);
    if (!p) return null;
    const adapter = this.adapters.get(p.id);
    const metrics = adapter?.getSlotMetrics() ?? { activeSlots: 0, maxSlots: p.maxSlots, queuedRequests: 0 };
    const catalog = this.modelCatalogs.get(p.id) ?? adapter?.getModelCatalog?.() ?? [];
    return {
      id: p.id,
      name: p.name,
      kind: p.kind,
      enabled: p.enabled,
      isLocal: adapter?.capabilities.isLocal ?? p.kind === 'openai_compat',
      activeSlots: metrics.activeSlots,
      maxSlots: metrics.maxSlots,
      queuedRequests: metrics.queuedRequests,
      pooledSessions: adapter?.getPooledSessionCount?.() ?? 0,
      healthStatus: p.healthStatus,
      healthDetail: p.healthDetail,
      lastLatencyMs: p.lastLatencyMs,
      availableModels: this.availableModels.get(p.id) ?? catalog.map((m) => m.id),
      supportsVision: adapter?.capabilities.supportsVision ?? false,
      supportsTools: adapter?.capabilities.supportsTools ?? false,
      supportsReasoningEffort: adapter?.capabilities.supportsReasoningEffort ?? false,
      maxContextTokens: adapter?.capabilities.maxContextTokens ?? 32768,
      rateLimitResetAt: this.rateLimitResetByProvider.get(p.id) ?? null,
    };
  }

  listTelemetry(): ProviderTelemetry[] {
    return this.store
      .listProviders()
      .map((p) => this.getProviderTelemetry(p.id))
      .filter((t): t is ProviderTelemetry => t !== null);
  }

  getFamilyCatalogStatus(): ProviderFamilyCatalogItem[] {
    const allProviders = this.listProvidersWithTelemetry();
    return PROVIDER_FAMILIES.map((meta) => {
      const cliProbe = meta.cliCommand ? probeCliRuntime(meta.cliCommand, ['--version']) : null;
      const providers = allProviders.filter((p) => getProviderFamily(p.kind) === meta.family);
      return {
        family: meta.family,
        displayName: meta.displayName,
        subscriptionLabel: meta.subscriptionLabel,
        cliKind: meta.cliKind,
        apiKind: meta.apiKind,
        cliCommand: meta.cliCommand,
        cliInstalled: cliProbe?.installed ?? false,
        cliPath: cliProbe?.path ?? null,
        cliVersion: cliProbe?.version ?? null,
        cliInstallSpec: getCliInstallSpec(meta.family),
        installHint: meta.installHint,
        apiKeyEnv: meta.apiKeyEnv,
        defaultApiBaseUrl: meta.defaultApiBaseUrl,
        defaultModels: meta.defaultModels,
        providers,
      };
    });
  }

  recordProviderRuntimeError(
    providerId: string,
    code: 'auth_expired' | 'rate_limited' | 'not_configured',
    message: string,
    retryAfterSec?: number,
  ): void {
    const p = this.store.getProvider(providerId);
    if (!p) return;
    if (code === 'rate_limited') {
      const resetAt = new Date(Date.now() + (retryAfterSec ?? 60) * 1000).toISOString();
      this.rateLimitResetByProvider.set(providerId, resetAt);
    }
    this.store.updateProviderHealth(providerId, code, p.lastLatencyMs, message.slice(0, 400));
    const tel = this.getProviderTelemetry(providerId);
    if (tel) this.eventBus.emitEvent({ type: 'provider_telemetry', data: tel });
  }

  async refreshProviderModels(id: string): Promise<{ provider: ProviderRecord | null; models: ModelCatalogEntry[] }> {
    const adapter = this.adapters.get(id);
    if (!adapter) {
      return { provider: this.listProvidersWithTelemetry().find((p) => p.id === id) ?? null, models: [] };
    }
    const models = adapter.refreshModels ? await adapter.refreshModels() : (adapter.getModelCatalog?.() ?? []);
    this.modelCatalogs.set(id, models);
    this.availableModels.set(id, models.map((m) => m.id));
    const tel = this.getProviderTelemetry(id);
    if (tel) this.eventBus.emitEvent({ type: 'provider_telemetry', data: tel });
    return { provider: this.listProvidersWithTelemetry().find((p) => p.id === id) ?? null, models };
  }

  async checkProviderHealth(id: string): Promise<ProviderTelemetry | null> {
    const record = this.store.getProvider(id);
    if (!record) return null;
    if (!record.enabled) {
      this.store.updateProviderHealth(id, 'offline', null, 'Provider disabled');
      const tel = this.getProviderTelemetry(id);
      if (tel) this.eventBus.emitEvent({ type: 'provider_telemetry', data: tel });
      return tel;
    }

    let adapter = this.adapters.get(id);
    if (!adapter) {
      this.rebuildProvider(id);
      adapter = this.adapters.get(id);
    }
    if (!adapter) {
      return this.getProviderTelemetry(id);
    }

    const res = await adapter.checkHealth();
    const status: HealthStatus = res.status ?? (res.ok ? 'healthy' : 'offline');
    if (res.runtimeProbe) {
      this.runtimeProbes.set(id, res.runtimeProbe);
    }
    if (status === 'healthy') {
      this.rateLimitResetByProvider.delete(id);
    } else if (res.rateLimitResetAt) {
      this.rateLimitResetByProvider.set(id, res.rateLimitResetAt);
    }
    if (res.models) {
      this.availableModels.set(id, res.models);
    }
    if (adapter.getModelCatalog) {
      const liveCatalog = adapter.getModelCatalog();
      if (liveCatalog.length > 0) {
        this.modelCatalogs.set(id, liveCatalog);
      }
    }
    this.store.updateProviderHealth(id, status, res.latencyMs, res.detail ?? null);
    const tel = this.getProviderTelemetry(id);
    if (tel) this.eventBus.emitEvent({ type: 'provider_telemetry', data: tel });
    return tel;
  }

  async checkAllHealth(): Promise<void> {
    const providers = this.store.listProviders();
    await Promise.allSettled(providers.filter((p) => p.enabled).map((p) => this.checkProviderHealth(p.id)));
  }

  startHealthLoop(): void {
    if (this.healthTimer) return;
    if (this.healthCheckIntervalMs <= 0) return;
    void this.checkAllHealth();
    this.healthTimer = setInterval(() => {
      void this.checkAllHealth();
    }, this.healthCheckIntervalMs);
    this.healthTimer.unref?.();
  }

  async selectProvider(agent: AgentRecord): Promise<RouteSelection> {
    if (!agent.primaryProviderId) {
      throw new Error(`Agent "${agent.name}" has no primary provider assigned.`);
    }

    const primary = this.store.getProvider(agent.primaryProviderId);
    const primaryAdapter = primary ? this.adapters.get(primary.id) : null;
    const localModelsPaused = this.store.getGlobalSettings().providers.localModelsPaused;

    if (primary && primaryAdapter?.capabilities.isLocal && localModelsPaused) {
      if (!agent.privacyStrict && agent.fallbackProviderId) {
        const fallback = this.store.getProvider(agent.fallbackProviderId);
        const fallbackAdapter = fallback ? this.adapters.get(fallback.id) : null;
        if (fallback && fallback.enabled && fallbackAdapter && !fallbackAdapter.capabilities.isLocal) {
          return {
            adapter: fallbackAdapter,
            provider: fallback,
            usedFallback: true,
            reason: 'Local models paused (Gaming Mode)',
          };
        }
      }
      throw new Error(
        'LOCAL_MODELS_PAUSED: Local models are currently paused (Gaming Mode). Unpause in Settings > Providers or configure a cloud fallback.',
      );
    }

    if (primary && primary.enabled && primaryAdapter) {
      // Allow retrying a rate_limited provider once its cooldown expires.
      const resetAt = this.rateLimitResetByProvider.get(primary.id);
      const rateLimitCleared = resetAt ? Date.now() >= Date.parse(resetAt) : false;

      let status: HealthStatus;
      if (primary.healthStatus === 'healthy' && !primaryAdapter.capabilities.isLocal) {
        status = 'healthy';
      } else if (primary.healthStatus === 'rate_limited' && !rateLimitCleared) {
        status = 'rate_limited';
      } else {
        status = (await this.checkProviderHealth(primary.id))?.healthStatus ?? 'offline';
      }

      if (status === 'healthy') {
        return { adapter: primaryAdapter, provider: this.store.getProvider(primary.id)!, usedFallback: false };
      }

      if (!agent.fallbackProviderId) {
        const fresh = this.store.getProvider(primary.id);
        const tag =
          status === 'auth_expired'
            ? '[AUTH_EXPIRED] '
            : status === 'rate_limited'
              ? '[RATE_LIMITED] '
              : status === 'not_configured'
                ? '[NOT_CONFIGURED] '
                : '';
        throw new Error(
          `${tag}Primary provider "${primary.name}" is ${status} (${fresh?.healthDetail ?? 'unreachable'}) and no fallback is configured.`,
        );
      }

      const fallback = this.store.getProvider(agent.fallbackProviderId);
      const fallbackAdapter = fallback ? this.adapters.get(fallback.id) : null;
      if (!fallback || !fallback.enabled || !fallbackAdapter) {
        throw new Error(
          `Primary provider "${primary.name}" is ${status} and fallback provider is unavailable or disabled.`,
        );
      }

      if (agent.privacyStrict && !fallbackAdapter.capabilities.isLocal) {
        throw new Error(
          `PRIVACY LOCK: Agent "${agent.name}" refused failover from "${primary.name}" to non-local provider "${fallback.name}".`,
        );
      }

      return {
        adapter: fallbackAdapter,
        provider: fallback,
        usedFallback: true,
        reason: `Primary "${primary.name}" was ${status}`,
      };
    }

    if (agent.fallbackProviderId) {
      const fallback = this.store.getProvider(agent.fallbackProviderId);
      const fallbackAdapter = fallback ? this.adapters.get(fallback.id) : null;
      if (fallback && fallback.enabled && fallbackAdapter) {
        if (agent.privacyStrict && !fallbackAdapter.capabilities.isLocal) {
          throw new Error(
            `PRIVACY LOCK: Agent "${agent.name}" refused failover to non-local provider "${fallback.name}".`,
          );
        }
        return {
          adapter: fallbackAdapter,
          provider: fallback,
          usedFallback: true,
          reason: `Primary provider unavailable`,
        };
      }
    }

    throw new Error(`No enabled provider available for agent "${agent.name}".`);
  }

  async resetProviderPool(id: string): Promise<number> {
    const adapter = this.adapters.get(id);
    if (!adapter?.resetPool) return 0;
    const cleared = await adapter.resetPool();
    const tel = this.getProviderTelemetry(id);
    if (tel) this.eventBus.emitEvent({ type: 'provider_telemetry', data: tel });
    return cleared;
  }

  hasActivePersistentSession(agentId: string): boolean {
    for (const adapter of this.adapters.values()) {
      if (adapter.hasActivePersistentSession?.(agentId)) return true;
    }
    return false;
  }

  async invalidateAgentSessions(agentId: string): Promise<number> {
    let total = 0;
    for (const [id, adapter] of this.adapters.entries()) {
      if (adapter.invalidateAgentSessions) {
        const cleared = await adapter.invalidateAgentSessions(agentId);
        if (cleared > 0) {
          total += cleared;
          const tel = this.getProviderTelemetry(id);
          if (tel) this.eventBus.emitEvent({ type: 'provider_telemetry', data: tel });
        }
      }
    }
    return total;
  }

  async dispose(): Promise<void> {
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
    for (const adapter of this.adapters.values()) {
      await adapter.dispose?.();
    }
    this.adapters.clear();
  }
}
