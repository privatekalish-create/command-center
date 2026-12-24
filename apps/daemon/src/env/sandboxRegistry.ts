import fs from 'node:fs';
import {
  SandboxPolicySettingsSchema,
  isRemoteEndpointAllowed,
  networkPolicyExceedsCeiling,
  normalizeAgentEnvironmentConfig,
  type AgentRecord,
  type DeploymentProfile,
  type RemoteRunnerKind,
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
import { Tier3RemoteProvider } from './tier3RemoteProvider.js';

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
    const parsed = SandboxPolicySettingsSchema.partial().safeParse(raw);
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
  public readonly tier3Providers: Record<RemoteRunnerKind, Tier3RemoteProvider>;

  constructor(
    private readonly store: CommandCenterStore,
    public readonly tier1Provider: Tier1BuiltinProvider,
    public readonly tier2Selector: Tier2OciSelector,
    private readonly desktopRuntime?: ContainerDesktopRuntime,
    tier3Providers?: Record<RemoteRunnerKind, Tier3RemoteProvider>,
  ) {
    this.tier3Providers = tier3Providers ?? {
      'remote-firecracker': new Tier3RemoteProvider('remote-firecracker', () => this.getEffectivePolicy()),
      'remote-podman': new Tier3RemoteProvider('remote-podman', () => this.getEffectivePolicy()),
    };
  }

  getTier3Provider(kind?: RemoteRunnerKind): Tier3RemoteProvider {
    const selected = kind ?? this.getEffectivePolicy().remoteRunnerKind ?? 'remote-firecracker';
    return this.tier3Providers[selected];
  }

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
          `Cannot modify enterprise-locked sandbox policy field(s): ${conflicting.join(', ')}`,
          conflicting,
        );
      }
    }

    if (
      patch.remoteRunnerUrl !== undefined &&
      patch.remoteRunnerUrl.trim() !== '' &&
      effective.allowedRemoteEndpoints.length > 0 &&
      !isRemoteEndpointAllowed(patch.remoteRunnerUrl, effective.allowedRemoteEndpoints)
    ) {
      throw new PolicyLockedError(
        `Remote runner URL "${patch.remoteRunnerUrl}" is not in enterprise allowedRemoteEndpoints.`,
        ['remoteRunnerUrl'],
      );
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

  async testTier3Connection(): Promise<{ health: SandboxHealth; snapshot: SandboxRegistrySnapshot }> {
    const policy = this.getEffectivePolicy();
    const selected = this.getTier3Provider(policy.remoteRunnerKind);
    if (policy.blockedProviders.includes(selected.capabilities.providerId)) {
      throw new PolicyLockedError(
        `Tier 3 runner "${selected.capabilities.providerId}" is blocked by active sandbox policy.`,
        ['blockedProviders'],
      );
    }
    if (
      policy.remoteRunnerUrl.trim() &&
      policy.allowedRemoteEndpoints.length > 0 &&
      !isRemoteEndpointAllowed(policy.remoteRunnerUrl, policy.allowedRemoteEndpoints)
    ) {
      throw new PolicyLockedError(
        `Remote runner endpoint "${policy.remoteRunnerUrl}" is not permitted by enterprise allowedRemoteEndpoints.`,
        ['remoteRunnerUrl'],
      );
    }
    const health = await selected.checkHealth();
    const snapshot = await this.getSnapshot();
    return { health, snapshot };
  }

  async startTier2Engine(requestedId?: OciEngineKind): Promise<{
    started: boolean;
    providerId: OciEngineKind | null;
    error?: string;
  }> {
    this.tier2Selector.invalidateCache();
    return this.tier2Selector.startEngine(requestedId);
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

    const fcProv = this.tier3Providers['remote-firecracker'];
    const rpProv = this.tier3Providers['remote-podman'];
    const selectedKind = policy.remoteRunnerKind ?? 'remote-firecracker';

    const probeOneTier3 = async (prov: Tier3RemoteProvider): Promise<SandboxHealth> => {
      if (blocked.has(prov.capabilities.providerId)) {
        return this.blockedHealth(prov.capabilities, checkedAt);
      }
      if (prov.kind === selectedKind) {
        return prov.checkHealth();
      }
      return {
        providerId: prov.capabilities.providerId,
        tier: 'tier3_remote_microvm',
        available: false,
        status: 'not_configured',
        version: null,
        endpoint: null,
        detail: `Standby (active Tier 3 runner kind is ${selectedKind}).`,
        canAutoStart: false,
        checkedAt,
      };
    };

    const [fcHealth, rpHealth] = await Promise.all([probeOneTier3(fcProv), probeOneTier3(rpProv)]);

    const providers: SandboxProviderSummary[] = [
      { capabilities: this.tier1Provider.capabilities, health: t1Health },
      { capabilities: podmanProv.capabilities, health: podmanHealth },
      { capabilities: containerdProv.capabilities, health: containerdHealth },
      { capabilities: fcProv.capabilities, health: fcHealth },
      { capabilities: rpProv.capabilities, health: rpHealth },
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

    const activeTier3ProviderId = fcHealth.available
      ? 'remote-firecracker'
      : rpHealth.available
        ? 'remote-podman'
        : null;

    return {
      providers,
      activeTier1ProviderId: 'builtin-native-wasm',
      activeTier2ProviderId,
      activeTier3ProviderId,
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

    // Enterprise forceTier=tier3_remote_microvm NEVER falls back to Tier 1 or Tier 2.
    if (policy.forceTier === 'tier3_remote_microvm') {
      return {
        tier: 'tier3_remote_microvm',
        providerId: snap.activeTier3ProviderId ?? policy.remoteRunnerKind ?? 'remote-firecracker',
        fallbackUsed: false,
        reason: snap.activeTier3ProviderId
          ? `Enterprise policy enforces Tier 3 (${snap.activeTier3ProviderId}).`
          : 'Enterprise policy enforces Tier 3 Remote microVM (offline/not configured — fallback forbidden).',
      };
    }

    if (policy.forceTier === 'tier1_builtin') {
      return {
        tier: 'tier1_builtin',
        providerId: 'builtin-native-wasm',
        fallbackUsed: envCfg.mode === 'isolated_desktop',
        reason: 'Policy forces Tier 1 Built-in Sandbox.',
      };
    }

    const profile: DeploymentProfile = agent.deploymentProfile ?? policy.deploymentProfile ?? 'personal';

    if (profile === 'enterprise') {
      if (envCfg.mode === 'isolated_desktop') {
        if (snap.activeTier3ProviderId) {
          return {
            tier: 'tier3_remote_microvm',
            providerId: snap.activeTier3ProviderId,
            fallbackUsed: false,
            reason: `Enterprise agent routed to Tier 3 Remote microVM (${snap.activeTier3ProviderId}).`,
          };
        }
        if (policy.fallbackToTier1) {
          return {
            tier: 'tier1_builtin',
            providerId: 'builtin-native-wasm',
            fallbackUsed: true,
            reason:
              'Enterprise agent: Tier 3 Remote microVM is offline; falling back to Tier 1 Built-in Sandbox (local Tier 2 containers are skipped for Enterprise agents).',
          };
        }
        return {
          tier: 'tier3_remote_microvm',
          providerId: policy.remoteRunnerKind ?? 'remote-firecracker',
          fallbackUsed: false,
          reason:
            'Enterprise agent requires Tier 3 Remote microVM, which is offline, and Tier 1 fallback is disabled.',
        };
      }

      return {
        tier: 'tier1_builtin',
        providerId: 'builtin-native-wasm',
        fallbackUsed: false,
        reason: 'Enterprise zero-VM Tier 1 Built-in Sandbox baseline (Native OS + WebAssembly).',
      };
    }

    // Personal setup profile: local-first Tier 1 + Tier 2 Podman/containerd
    if (envCfg.mode === 'isolated_desktop') {
      if (snap.activeTier2ProviderId) {
        return {
          tier: 'tier2_local_oci',
          providerId: snap.activeTier2ProviderId,
          fallbackUsed: false,
          reason: `Personal agent routed to Tier 2 OCI engine (${snap.activeTier2ProviderId}).`,
        };
      }
      if (policy.fallbackToTier1) {
        return {
          tier: 'tier1_builtin',
          providerId: 'builtin-native-wasm',
          fallbackUsed: true,
          reason: 'No Tier 2 OCI engine online; falling back to Tier 1 Built-in Sandbox.',
        };
      }
      return {
        tier: 'tier2_local_oci',
        providerId: 'oci-podman',
        fallbackUsed: false,
        reason: 'No Tier 2 OCI engine online and Tier 1 fallback is disabled by policy.',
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
    const t3 = await this.getTier3Provider().stopAll();
    return t1 + Math.max(t2Desk, t2Oci) + t3;
  }
}
