import fs from 'node:fs';
import {
  SandboxPolicySettingsPatchSchema,
  SandboxPolicySettingsSchema,
  networkPolicyExceedsCeiling,
  normalizeAgentEnvironmentConfig,
  type AgentRecord,
  type ContainerEngineHealthStatus,
  type SandboxCapabilities,
  type SandboxHealth,
  type SandboxPolicySettings,
  type SandboxProviderId,
  type SandboxProviderSummary,
  type SandboxRegistrySnapshot,
  type SandboxTier,
} from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';
import type { ContainerDesktopRuntime } from './containerDesktopRuntime.js';
import type { OciEngineKind } from './ociTransport.js';
import type { Tier1BuiltinProvider } from './tier1BuiltinProvider.js';
import type { Tier2OciSelector } from './tier2OciProvider.js';

export class PolicyLockedError extends Error {
  public readonly statusCode = 403;
  public readonly lockedFields: string[];
  constructor(message: string, lockedFields: string[]) {
    super(message);
    this.name = 'PolicyLockedError';
    this.lockedFields = lockedFields;
  }
}

interface EnterprisePolicyFile {
  path: string;
  overrides: Partial<SandboxPolicySettings>;
  lockedFields: string[];
}

function getDefaultEnterprisePolicyPath(): string {
  return process.platform === 'win32'
    ? 'C:\\ProgramData\\CommandCenter\\sandbox-policy.json'
    : '/etc/command-center/sandbox-policy.json';
}

function loadEnterprisePolicy(): EnterprisePolicyFile | null {
  const envPath = process.env.CC_SANDBOX_POLICY_PATH?.trim();
  const target = envPath || getDefaultEnterprisePolicyPath();
  if (!fs.existsSync(target)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(target, 'utf-8')) as Record<string, unknown>;
    const parsed = SandboxPolicySettingsPatchSchema.safeParse(raw);
    if (!parsed.success) return null;
    const lockedFields = Object.keys(raw).filter((k) => k in SandboxPolicySettingsSchema.shape);
    return {
      path: target,
      overrides: parsed.data,
      lockedFields,
    };
  } catch {
    return null;
  }
}

export interface ResolvedAgentSandbox {
  tier: SandboxTier;
  providerId: SandboxProviderId;
  fallbackUsed: boolean;
  reason: string;
}

export class SandboxRegistry {
  constructor(
    private readonly store: CommandCenterStore,
    public readonly tier1Provider: Tier1BuiltinProvider,
    public readonly tier2Selector: Tier2OciSelector,
    private readonly desktopRuntime?: ContainerDesktopRuntime,
  ) {}

  getEnterprisePolicyMeta(): { locked: boolean; lockedFields: string[]; path: string | null } {
    const ep = loadEnterprisePolicy();
    if (!ep) return { locked: false, lockedFields: [], path: null };
    return { locked: true, lockedFields: ep.lockedFields, path: ep.path };
  }

  getEffectivePolicy(): SandboxPolicySettings {
    const rawGlobal = this.store.getGlobalSettings().desktopEnvironments?.sandboxPolicy;
    const base = SandboxPolicySettingsSchema.parse(rawGlobal ?? {});
    const ep = loadEnterprisePolicy();
    if (!ep) return base;
    return SandboxPolicySettingsSchema.parse({ ...base, ...ep.overrides });
  }

  assertPatchAllowed(patch: Partial<SandboxPolicySettings>): void {
    const ep = loadEnterprisePolicy();
    const effective = this.getEffectivePolicy();

    if (ep) {
      const conflicting = Object.keys(patch).filter(
        (key) => (patch as Record<string, unknown>)[key] !== undefined && ep.lockedFields.includes(key),
      );
      if (conflicting.length > 0) {
        throw new PolicyLockedError(
          `Cannot modify host-locked sandbox policy field(s): ${conflicting.join(', ')}`,
          conflicting,
        );
      }
    }

    const ceiling = patch.maxNetworkPolicy ?? effective.maxNetworkPolicy;
    if (
      patch.defaultNetworkPolicy !== undefined &&
      networkPolicyExceedsCeiling(patch.defaultNetworkPolicy, ceiling)
    ) {
      throw new PolicyLockedError(
        `Default network policy "${patch.defaultNetworkPolicy}" exceeds maxNetworkPolicy ceiling "${ceiling}".`,
        ['defaultNetworkPolicy'],
      );
    }
  }

  private blockedHealth(caps: SandboxCapabilities, checkedAt: string): SandboxHealth {
    return {
      providerId: caps.providerId,
      tier: caps.tier,
      available: false,
      status: 'blocked_by_policy',
      version: null,
      endpoint: null,
      detail: 'Blocked by active sandbox policy.',
      canAutoStart: false,
      checkedAt,
    };
  }

  async startTier2Engine(
    requestedId?: OciEngineKind,
    opts?: { waitForReady?: boolean; timeoutMs?: number },
  ): Promise<{
    ok: boolean;
    started: boolean;
    ready: boolean;
    alreadyRunning: boolean;
    providerId: OciEngineKind | null;
    engineName: string | null;
    engineInstalled: boolean;
    elapsedMs: number;
    message: string;
    error?: string;
    health?: ContainerEngineHealthStatus;
    sandboxSnapshot?: SandboxRegistrySnapshot;
  }> {
    const startTs = Date.now();
    const waitForReady = opts?.waitForReady !== false;
    const timeoutMs = Math.min(120_000, Math.max(5_000, opts?.timeoutMs ?? 60_000));
    this.tier2Selector.invalidateCache();

    const policy = this.getEffectivePolicy();
    if (requestedId && policy.blockedProviders.includes(requestedId)) {
      const msg = `Container engine '${requestedId}' is blocked by active sandbox policy.`;
      return {
        ok: false,
        started: false,
        ready: false,
        alreadyRunning: false,
        providerId: requestedId,
        engineName: this.tier2Selector.providers[requestedId]?.transport.displayName ?? requestedId,
        engineInstalled: false,
        elapsedMs: Date.now() - startTs,
        message: msg,
        error: msg,
      };
    }

    const activeOrRequested = requestedId
      ? this.tier2Selector.providers[requestedId]
      : await this.tier2Selector.resolveActiveProvider(true);
    const alreadyOnline = activeOrRequested
      ? await activeOrRequested.transport.ping().catch(() => false)
      : false;
    if (alreadyOnline && activeOrRequested) {
      this.tier2Selector.invalidateCache();
      const health = this.desktopRuntime ? await this.desktopRuntime.getEngineHealth() : undefined;
      const sandboxSnapshot = await this.getSnapshot();
      const engineName = activeOrRequested.transport.displayName ?? activeOrRequested.engineKind;
      return {
        ok: true,
        started: false,
        ready: true,
        alreadyRunning: true,
        providerId: activeOrRequested.engineKind,
        engineName,
        engineInstalled: true,
        elapsedMs: Date.now() - startTs,
        message: `${engineName} is already running.`,
        health,
        sandboxSnapshot,
      };
    }

    const launch = await this.tier2Selector.startEngine(requestedId);
    const resolvedProv = launch.providerId ? this.tier2Selector.providers[launch.providerId] : null;
    const engineName = resolvedProv
      ? (resolvedProv.transport.displayName ?? launch.providerId)
      : null;
    const engineInstalled = resolvedProv
      ? resolvedProv.transport.isInstalled
        ? await Promise.resolve(resolvedProv.transport.isInstalled()).catch(() => false)
        : Boolean(resolvedProv.transport.startEngine)
      : false;

    if (!launch.started) {
      const msg = launch.error ?? `Unable to start ${engineName ?? 'container engine'}.`;
      return {
        ok: false,
        started: false,
        ready: false,
        alreadyRunning: false,
        providerId: launch.providerId,
        engineName,
        engineInstalled,
        elapsedMs: Date.now() - startTs,
        message: msg,
        error: launch.error ?? msg,
      };
    }

    let ready = false;
    if (waitForReady) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const isUp = resolvedProv
          ? await resolvedProv.transport.ping().catch(() => false)
          : (await this.tier2Selector.resolveActiveKind(true)) !== null;
        if (isUp) {
          ready = true;
          break;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 500));
      }
    }

    this.tier2Selector.invalidateCache();
    const health = this.desktopRuntime ? await this.desktopRuntime.getEngineHealth() : undefined;
    const sandboxSnapshot = await this.getSnapshot();
    const label = engineName ?? launch.providerId ?? 'Container engine';

    if (waitForReady && !ready) {
      const msg = `Launched ${label}, but it did not respond within ${Math.round(timeoutMs / 1000)}s.`;
      return {
        ok: false,
        started: true,
        ready: false,
        alreadyRunning: false,
        providerId: launch.providerId,
        engineName: label,
        engineInstalled: true,
        elapsedMs: Date.now() - startTs,
        message: msg,
        error: msg,
        health,
        sandboxSnapshot,
      };
    }

    return {
      ok: true,
      started: true,
      ready,
      alreadyRunning: false,
      providerId: launch.providerId,
      engineName: label,
      engineInstalled: true,
      elapsedMs: Date.now() - startTs,
      message: ready ? `${label} started and is ready.` : `Launched ${label} (not waiting for readiness).`,
      health,
      sandboxSnapshot,
    };
  }

  async getSnapshot(): Promise<SandboxRegistrySnapshot> {
    const checkedAt = new Date().toISOString();
    const policy = this.getEffectivePolicy();
    const ep = this.getEnterprisePolicyMeta();
    const blocked = new Set<SandboxProviderId>(policy.blockedProviders);

    const t1Health = blocked.has(this.tier1Provider.capabilities.providerId)
      ? this.blockedHealth(this.tier1Provider.capabilities, checkedAt)
      : await this.tier1Provider.checkHealth();

    const podmanProv = this.tier2Selector.providers['oci-podman'];
    const containerdProv = this.tier2Selector.providers['oci-containerd'];

    const [podmanHealth, containerdHealth] = await Promise.all([
      blocked.has('oci-podman') ? Promise.resolve(this.blockedHealth(podmanProv.capabilities, checkedAt)) : podmanProv.checkHealth(),
      blocked.has('oci-containerd') ? Promise.resolve(this.blockedHealth(containerdProv.capabilities, checkedAt)) : containerdProv.checkHealth(),
    ]);

    const providers: SandboxProviderSummary[] = [
      { capabilities: this.tier1Provider.capabilities, health: t1Health },
      { capabilities: podmanProv.capabilities, health: podmanHealth },
      { capabilities: containerdProv.capabilities, health: containerdHealth },
    ];

    const tier2Order = this.tier2Selector.getCandidateOrder(policy);
    let activeTier2ProviderId: SandboxProviderId | null = null;
    for (const id of tier2Order) {
      const found = providers.find((p) => p.capabilities.providerId === id);
      if (found && found.health.available) {
        activeTier2ProviderId = id;
        break;
      }
    }

    return {
      providers,
      activeTier1ProviderId: 'builtin-native-wasm',
      activeTier2ProviderId,
      effectivePolicy: policy,
      enterprisePolicyLocked: ep.locked,
      lockedFields: ep.lockedFields,
      enterprisePolicyPath: ep.path,
    };
  }

  async resolveForAgent(agent: AgentRecord): Promise<ResolvedAgentSandbox> {
    const policy = this.getEffectivePolicy();
    const envCfg = normalizeAgentEnvironmentConfig(agent.environment ?? agent.toolPolicy?.environment);
    const snap = await this.getSnapshot();

    if (policy.forceTier === 'tier1_builtin') {
      return {
        tier: 'tier1_builtin',
        providerId: 'builtin-native-wasm',
        fallbackUsed: envCfg.mode === 'isolated_desktop',
        reason: 'Policy forces Tier 1 Built-in Sandbox.',
      };
    }

    if (envCfg.mode === 'isolated_desktop') {
      if (snap.activeTier2ProviderId) {
        return {
          tier: 'tier2_local_oci',
          providerId: snap.activeTier2ProviderId,
          fallbackUsed: false,
          reason: `Agent routed to local OCI engine (${snap.activeTier2ProviderId}).`,
        };
      }
      if (policy.fallbackToTier1) {
        return {
          tier: 'tier1_builtin',
          providerId: 'builtin-native-wasm',
          fallbackUsed: true,
          reason: 'No local OCI engine online; falling back to Tier 1 Built-in Sandbox.',
        };
      }
      return {
        tier: 'tier2_local_oci',
        providerId: 'oci-podman',
        fallbackUsed: false,
        reason: 'No local OCI engine online and Tier 1 fallback is disabled by policy.',
      };
    }

    return {
      tier: 'tier1_builtin',
      providerId: 'builtin-native-wasm',
      fallbackUsed: false,
      reason: 'Default Tier 1 Built-in Sandbox (Native OS + WebAssembly).',
    };
  }

  async stopAll(): Promise<number> {
    const t1 = await this.tier1Provider.stopAll();
    const t2Desk = this.desktopRuntime ? await this.desktopRuntime.stopAllDesktops('sandbox_stop_all') : 0;
    const t2Oci = await this.tier2Selector.stopAll();
    return t1 + Math.max(t2Desk, t2Oci);
  }
}
