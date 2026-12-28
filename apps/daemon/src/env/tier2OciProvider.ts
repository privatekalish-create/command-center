import crypto from 'node:crypto';
import type {
  SandboxCapabilities,
  SandboxHealth,
  SandboxPolicySettings,
  SandboxProviderId,
} from '@command-center/shared';
import {
  CGROUP_LIMIT_ERROR_RE,
  type CreateOciContainerOptions,
  type OciContainerInspect,
  type OciEngineKind,
  type OciEngineTransport,
} from './ociTransport.js';
import type {
  SandboxCreateSpec,
  SandboxExecRequest,
  SandboxExecResponse,
  SandboxHandle,
  SandboxProvider,
} from './sandboxProvider.js';

interface Tier2SandboxEntry {
  containerId: string;
  spec: SandboxCreateSpec;
  handle: SandboxHandle;
  createOpts: CreateOciContainerOptions;
}

const CAPABILITIES_MAP: Record<OciEngineKind, SandboxCapabilities> = {
  'oci-podman': {
    tier: 'tier2_local_oci',
    providerId: 'oci-podman',
    displayName: 'Podman (Rootless Local OCI — Recommended)',
    license: 'Apache-2.0',
    supportsDesktopVm: true,
    supportsOciImages: true,
    supportsWasmModules: false,
    requiresLocalVm: process.platform !== 'linux',
    supportsNetworkAllowlist: true,
    supportsLiveExecStream: true,
  },
  'oci-containerd': {
    tier: 'tier2_local_oci',
    providerId: 'oci-containerd',
    displayName: 'containerd / nerdctl (Optional Local OCI)',
    license: 'Apache-2.0',
    supportsDesktopVm: true,
    supportsOciImages: true,
    supportsWasmModules: false,
    requiresLocalVm: process.platform !== 'linux',
    supportsNetworkAllowlist: true,
    supportsLiveExecStream: true,
  },
};

export class Tier2OciProvider implements SandboxProvider {
  public readonly capabilities: SandboxCapabilities;
  private readonly sandboxes = new Map<string, Tier2SandboxEntry>();
  private readonly activePidTags = new Map<string, Set<string>>();

  constructor(
    public readonly engineKind: OciEngineKind,
    public readonly transport: OciEngineTransport,
  ) {
    this.capabilities = CAPABILITIES_MAP[engineKind];
  }

  async checkHealth(): Promise<SandboxHealth> {
    const checkedAt = new Date().toISOString();
    try {
      const online = await this.transport.ping();
      if (online) {
        const ver = await this.transport.getVersion();
        return {
          providerId: this.capabilities.providerId,
          tier: 'tier2_local_oci',
          available: true,
          status: 'ready',
          version: ver?.version ?? null,
          endpoint: this.transport.endpoint,
          detail:
            this.engineKind === 'oci-podman'
              ? 'Podman is online and ready for Tier 2 rootless containers and isolated desktops.'
              : 'containerd / nerdctl is online for Tier 2 container workloads.',
          canAutoStart: false,
          checkedAt,
        };
      }

      const installed = this.transport.isInstalled ? await this.transport.isInstalled() : false;
      if (installed) {
        const diag = this.transport.diagnoseOffline
          ? await this.transport.diagnoseOffline().catch(() => null)
          : null;
        return {
          providerId: this.capabilities.providerId,
          tier: 'tier2_local_oci',
          available: false,
          status: 'stopped',
          version: null,
          endpoint: this.transport.endpoint,
          detail:
            diag?.splitBrain
              ? diag.message
              : this.engineKind === 'oci-podman'
                ? process.platform === 'win32'
                  ? "Podman CLI installed. Click Start Engine or run 'podman machine start'."
                  : 'Podman installed. Start the Podman socket service to enable Tier 2 containers.'
                : 'nerdctl installed; start the containerd daemon to enable Tier 2 containers.',
          canAutoStart: Boolean(this.transport.startEngine),
          checkedAt,
        };
      }

      return {
        providerId: this.capabilities.providerId,
        tier: 'tier2_local_oci',
        available: false,
        status: 'not_installed',
        version: null,
        endpoint: null,
        detail:
          this.engineKind === 'oci-podman'
            ? 'Optional — install Podman (Apache 2.0, rootless) for Tier 2 containers or isolated Linux desktops.'
            : 'Optional containerd / nerdctl runtime not detected.',
        canAutoStart: false,
        checkedAt,
      };
    } catch (err) {
      return {
        providerId: this.capabilities.providerId,
        tier: 'tier2_local_oci',
        available: false,
        status: 'error',
        version: null,
        endpoint: this.transport.endpoint,
        detail: err instanceof Error ? err.message : String(err),
        canAutoStart: false,
        checkedAt,
      };
    }
  }

  async ensureReady(signal?: AbortSignal): Promise<{ ready: boolean; detail?: string }> {
    if (await this.transport.ping()) {
      return { ready: true, detail: `${this.capabilities.displayName} is already online.` };
    }
    const starter = this.transport.startEngine;
    if (!starter) {
      return { ready: false, detail: `${this.capabilities.displayName} cannot be started automatically.` };
    }
    const launch = await starter.call(this.transport);
    if (!launch.started) {
      return { ready: false, detail: launch.error ?? `Failed to start ${this.capabilities.displayName}.` };
    }
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      if (signal?.aborted) return { ready: false, detail: 'Engine startup cancelled.' };
      if (await this.transport.ping()) {
        return { ready: true, detail: `${this.capabilities.displayName} is now online.` };
      }
      await new Promise((r) => setTimeout(r, 1_000));
    }
    return { ready: false, detail: `Timed out waiting for ${this.capabilities.displayName} to become ready.` };
  }

  async create(spec: SandboxCreateSpec): Promise<SandboxHandle> {
    const binds: string[] = [];
    if (spec.workspaceAccess !== 'none') {
      binds.push(`${spec.workspaceHostDir}:/home/agent:${spec.workspaceAccess === 'read-only' ? 'ro' : 'rw'}`);
    }
    if (spec.sharedHostDir && spec.sharedAccess !== 'none') {
      binds.push(`${spec.sharedHostDir}:/home/agent/Shared:${spec.sharedAccess === 'read-only' ? 'ro' : 'rw'}`);
    }
    const safeSlug = spec.agentSlug.replace(/[^a-z0-9-]/gi, '-').toLowerCase() || spec.agentId;
    const containerName = `cc-oci-${safeSlug}-${crypto.randomUUID().slice(0, 6)}`;
    const networkMode = spec.networkPolicy.mode === 'none' ? 'none' : undefined;
    const createOpts: CreateOciContainerOptions = {
      name: containerName,
      image: spec.image ?? 'command-center-desktop:latest',
      labels: {
        'cc.managed': 'true',
        'cc.agentId': spec.agentId,
        'cc.engine': this.engineKind,
      },
      binds,
      env: [`CC_SANDBOX_TIER=tier2_local_oci`, `CC_SANDBOX_ENGINE=${this.engineKind}`],
      memoryBytes: Math.round(spec.limits.memoryMb * 1024 * 1024),
      nanoCpus: Math.round(spec.limits.cpuCores * 1e9),
      pidsLimit: spec.limits.pidsLimit,
      screenWidth: 1280,
      screenHeight: 800,
      networkMode,
    };
    const created = await this.transport.createContainer(createOpts);
    const handle: SandboxHandle = {
      sandboxId: created.id,
      agentId: spec.agentId,
      providerId: this.capabilities.providerId,
      tier: 'tier2_local_oci',
      state: 'created',
      vncTarget: null,
      cdpTarget: null,
    };
    this.sandboxes.set(created.id, { containerId: created.id, spec, handle, createOpts });
    return handle;
  }

  async start(sandboxId: string): Promise<SandboxHandle> {
    const entry = this.sandboxes.get(sandboxId);
    let targetContainerId = entry?.containerId ?? sandboxId;
    try {
      await this.transport.startContainer(targetContainerId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!entry || !CGROUP_LIMIT_ERROR_RE.test(msg)) {
        throw err;
      }
      await this.transport.removeContainer(targetContainerId, true).catch(() => {});
      const recreated = await this.transport.createContainer({
        ...entry.createOpts,
        omitCgroupLimits: { memory: true, cpu: true, pids: true },
      });
      targetContainerId = recreated.id;
      entry.containerId = recreated.id;
      await this.transport.startContainer(targetContainerId);
    }
    const insp = await this.transport.inspectContainer(targetContainerId);
    const vncTarget = insp ? this.transport.getVncProxyTarget(insp) : null;
    const cdpPort = insp?.ports['9222/tcp']?.[0]?.hostPort;
    const cdpTarget = cdpPort ? `http://127.0.0.1:${cdpPort}` : null;
    if (entry) {
      entry.handle.state = 'running';
      entry.handle.vncTarget = vncTarget;
      entry.handle.cdpTarget = cdpTarget;
      return entry.handle;
    }
    return {
      sandboxId,
      agentId: '',
      providerId: this.capabilities.providerId,
      tier: 'tier2_local_oci',
      state: 'running',
      vncTarget,
      cdpTarget,
    };
  }

  async exec(req: SandboxExecRequest): Promise<SandboxExecResponse> {
    const startedAt = Date.now();
    const pidTag = crypto.randomUUID().slice(0, 8);
    let tagSet = this.activePidTags.get(req.sandboxId);
    if (!tagSet) {
      tagSet = new Set();
      this.activePidTags.set(req.sandboxId, tagSet);
    }
    tagSet.add(pidTag);
    const cmd = Array.isArray(req.command) ? req.command : ['/bin/sh', '-c', req.command];
    const envArr = req.env ? Object.entries(req.env).map(([k, v]) => `${k}=${v}`) : undefined;
    try {
      const res = await this.transport.execCommand(req.sandboxId, {
        cmd,
        cwd: req.cwd,
        env: envArr,
        signal: req.signal,
        timeoutMs: req.timeoutMs,
        maxOutputBytes: req.maxOutputBytes,
        onStdout: req.onStdout,
        onStderr: req.onStderr,
        pidTag,
      });
      return {
        exitCode: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
        killed: res.killed,
        timedOut: false,
        durationMs: Date.now() - startedAt,
        isolationUsed: `${this.engineKind}-container`,
      };
    } finally {
      tagSet.delete(pidTag);
    }
  }

  async killExec(sandboxId: string): Promise<boolean> {
    const tagSet = this.activePidTags.get(sandboxId);
    if (!tagSet || tagSet.size === 0) return false;
    const tags = Array.from(tagSet);
    tagSet.clear();
    await Promise.all(tags.map((t) => this.transport.killExec(sandboxId, t)));
    return tags.length > 0;
  }

  async sleep(sandboxId: string): Promise<void> {
    await this.transport.stopContainer(sandboxId, 6);
    const entry = this.sandboxes.get(sandboxId);
    if (entry) entry.handle.state = 'asleep';
  }

  async stop(sandboxId: string, timeoutSec = 8): Promise<void> {
    await this.transport.stopContainer(sandboxId, timeoutSec);
    const entry = this.sandboxes.get(sandboxId);
    if (entry) entry.handle.state = 'stopped';
  }

  async destroy(sandboxId: string): Promise<void> {
    await this.transport.removeContainer(sandboxId, true);
    this.sandboxes.delete(sandboxId);
    this.activePidTags.delete(sandboxId);
  }

  async stopAll(): Promise<number> {
    let stopped = 0;
    try {
      const list = await this.transport.listContainers({ label: ['cc.managed=true'] });
      for (const c of list) {
        if (c.state === 'running') {
          await this.transport.stopContainer(c.id, 6);
          stopped += 1;
        }
      }
    } catch {
      // ignore if engine offline
    }
    return stopped;
  }
}

/**
 * Policy-aware selector over Tier 2 OCI engines (Podman-first by default,
 * with optional containerd/nerdctl compatibility).
 */
export class Tier2OciSelector {
  public readonly providers: Record<OciEngineKind, Tier2OciProvider>;
  private cachedActive: { kind: OciEngineKind | null; at: number } | null = null;
  private cachedPreferredInstalledKind: { kind: OciEngineKind | null; at: number } | null = null;
  private lastKnownKind: OciEngineKind = 'oci-podman';
  private inFlightStarts = new Map<
    string,
    Promise<{ started: boolean; providerId: OciEngineKind | null; error?: string }>
  >();

  constructor(
    transports: Record<OciEngineKind, OciEngineTransport>,
    private readonly getPolicy: () => SandboxPolicySettings,
  ) {
    this.providers = {
      'oci-podman': new Tier2OciProvider('oci-podman', transports['oci-podman']),
      'oci-containerd': new Tier2OciProvider('oci-containerd', transports['oci-containerd']),
    };
  }

  invalidateCache(): void {
    this.cachedActive = null;
    this.cachedPreferredInstalledKind = null;
  }

  getCandidateOrder(policy?: SandboxPolicySettings): OciEngineKind[] {
    const p = policy ?? this.getPolicy();
    if (p.forceTier === 'tier1_builtin') {
      return [];
    }
    const base: OciEngineKind[] =
      p.preferredOciEngine === 'podman'
        ? ['oci-podman']
        : p.preferredOciEngine === 'containerd'
          ? ['oci-containerd']
          : ['oci-podman', 'oci-containerd'];
    const blocked = new Set<SandboxProviderId>(p.blockedProviders);
    return base.filter((id) => !blocked.has(id));
  }

  async resolveActiveKind(forceRefresh = false): Promise<OciEngineKind | null> {
    const now = Date.now();
    if (!forceRefresh && this.cachedActive && now - this.cachedActive.at < 1_000) {
      const candidates = this.getCandidateOrder();
      if (this.cachedActive.kind === null || candidates.includes(this.cachedActive.kind)) {
        return this.cachedActive.kind;
      }
    }
    const candidates = this.getCandidateOrder();
    for (const kind of candidates) {
      try {
        if (await this.providers[kind].transport.ping()) {
          this.cachedActive = { kind, at: now };
          this.lastKnownKind = kind;
          return kind;
        }
      } catch {
        // try next engine
      }
    }
    this.cachedActive = { kind: null, at: now };
    return null;
  }

  async resolveActiveProvider(forceRefresh = false): Promise<Tier2OciProvider | null> {
    const kind = await this.resolveActiveKind(forceRefresh);
    return kind ? this.providers[kind] : null;
  }

  async resolvePreferredProviderForStart(requestedId?: OciEngineKind): Promise<Tier2OciProvider | null> {
    const policy = this.getPolicy();
    const blocked = new Set<SandboxProviderId>(policy.blockedProviders);
    if (requestedId) {
      if (blocked.has(requestedId)) return null;
      return this.providers[requestedId];
    }
    const candidates = this.getCandidateOrder(policy);
    if (candidates.length === 0) return null;
    const now = Date.now();
    // Pass 1: prefer the highest-priority candidate explicitly installed on the host.
    for (const kind of candidates) {
      const t = this.providers[kind].transport;
      if (t.isInstalled && (await t.isInstalled())) {
        this.cachedPreferredInstalledKind = { kind, at: now };
        return this.providers[kind];
      }
    }
    // Pass 2: compatibility for mock transports in tests that omit isInstalled().
    for (const kind of candidates) {
      const t = this.providers[kind].transport;
      if (t.isInstalled === undefined && t.startEngine) {
        this.cachedPreferredInstalledKind = { kind, at: now };
        return this.providers[kind];
      }
    }
    // Pass 3: none installed.
    this.cachedPreferredInstalledKind = { kind: null, at: now };
    return this.providers[candidates[0]];
  }

  async resolveTargetEngine(forceRefresh = false): Promise<{
    engineKind: OciEngineKind;
    displayName: string;
    endpoint: string;
    installed: boolean;
    online: boolean;
    canAutoStart: boolean;
  } | null> {
    const activeKind = await this.resolveActiveKind(forceRefresh);
    if (activeKind) {
      const t = this.providers[activeKind].transport;
      this.cachedPreferredInstalledKind = { kind: activeKind, at: Date.now() };
      return {
        engineKind: activeKind,
        displayName: t.displayName ?? activeKind,
        endpoint: t.endpoint,
        installed: true,
        online: true,
        canAutoStart: false,
      };
    }

    const candidates = this.getCandidateOrder();
    if (candidates.length === 0) return null;
    const now = Date.now();

    for (const kind of candidates) {
      const t = this.providers[kind].transport;
      if (t.isInstalled && (await t.isInstalled())) {
        this.cachedPreferredInstalledKind = { kind, at: now };
        return {
          engineKind: kind,
          displayName: t.displayName ?? kind,
          endpoint: t.endpoint,
          installed: true,
          online: false,
          canAutoStart: Boolean(t.startEngine),
        };
      }
    }

    for (const kind of candidates) {
      const t = this.providers[kind].transport;
      if (t.isInstalled === undefined && t.startEngine) {
        this.cachedPreferredInstalledKind = { kind, at: now };
        return {
          engineKind: kind,
          displayName: t.displayName ?? kind,
          endpoint: t.endpoint,
          installed: true,
          online: false,
          canAutoStart: true,
        };
      }
    }

    this.cachedPreferredInstalledKind = { kind: null, at: now };
    const first = candidates[0];
    const t = this.providers[first].transport;
    return {
      engineKind: first,
      displayName: t.displayName ?? first,
      endpoint: t.endpoint,
      installed: false,
      online: false,
      canAutoStart: false,
    };
  }

  async startEngine(requestedId?: OciEngineKind): Promise<{
    started: boolean;
    providerId: OciEngineKind | null;
    error?: string;
  }> {
    const target = await this.resolvePreferredProviderForStart(requestedId);
    if (!target) {
      return {
        started: false,
        providerId: null,
        error: requestedId
          ? `Container engine '${requestedId}' is blocked by active sandbox policy.`
          : 'No allowed Tier 2 container engine is available under active sandbox policy.',
      };
    }
    if (await target.transport.ping()) {
      this.invalidateCache();
      this.lastKnownKind = target.engineKind;
      this.cachedPreferredInstalledKind = { kind: target.engineKind, at: Date.now() };
      return { started: true, providerId: target.engineKind };
    }
    const lockKey = target.engineKind ?? requestedId ?? '__auto__';
    const existingStart = this.inFlightStarts.get(lockKey);
    if (existingStart) {
      return existingStart;
    }
    if (target.transport.isInstalled && !(await target.transport.isInstalled())) {
      this.cachedPreferredInstalledKind = { kind: null, at: Date.now() };
      return {
        started: false,
        providerId: target.engineKind,
        error: `${target.transport.displayName ?? target.engineKind} is not installed on this machine. Install Podman (Apache 2.0, recommended) or switch the preferred container engine in Global Settings > Environments.`,
      };
    }
    const starter = target.transport.startEngine;
    if (!starter) {
      return {
        started: false,
        providerId: target.engineKind,
        error: `${target.capabilities.displayName} cannot be started automatically.`,
      };
    }
    const existingAfterCheck = this.inFlightStarts.get(lockKey);
    if (existingAfterCheck) {
      return existingAfterCheck;
    }
    this.cachedPreferredInstalledKind = { kind: target.engineKind, at: Date.now() };
    const startPromise = (async () => {
      const res = await starter.call(target.transport);
      this.invalidateCache();
      if (res.started) {
        this.lastKnownKind = target.engineKind;
        this.cachedPreferredInstalledKind = { kind: target.engineKind, at: Date.now() };
      }
      return {
        started: res.started,
        providerId: target.engineKind,
        error: res.error,
      };
    })().finally(() => {
      this.inFlightStarts.delete(lockKey);
    });
    this.inFlightStarts.set(lockKey, startPromise);
    return startPromise;
  }

  async stopAll(): Promise<number> {
    let total = 0;
    for (const p of Object.values(this.providers)) {
      total += await p.stopAll();
    }
    return total;
  }

  /**
   * Returns a dynamic OciEngineTransport proxy used by ContainerDesktopRuntime so every
   * container operation routes seamlessly to the highest-priority online non-blocked engine
   * (Podman first by default) with zero restart on policy changes.
   */
  createDynamicTransport(): OciEngineTransport {
    const selector = this;
    const containerEngineMap = new Map<string, OciEngineKind>();

    const getFallbackKind = (): OciEngineKind => {
      const candidates = selector.getCandidateOrder();
      if (candidates.length > 0) return candidates[0];
      return selector.lastKnownKind;
    };

    const getEffectiveKind = (): OciEngineKind => {
      return selector.cachedActive?.kind ?? selector.cachedPreferredInstalledKind?.kind ?? getFallbackKind();
    };

    const pickForRead = async (): Promise<Tier2OciProvider> => {
      const active = await selector.resolveActiveProvider();
      if (active) return active;
      const pref = await selector.resolvePreferredProviderForStart();
      return pref ?? selector.providers[getFallbackKind()];
    };

    const pickForContainer = async (idOrName: string): Promise<Tier2OciProvider | null> => {
      const pinned = containerEngineMap.get(idOrName);
      if (pinned) {
        try {
          if (await selector.providers[pinned].transport.ping()) {
            return selector.providers[pinned];
          }
        } catch {
          // fall through to active engine lookup
        }
      }
      return selector.resolveActiveProvider();
    };

    const pickOnline = async (): Promise<Tier2OciProvider> => {
      const active = await selector.resolveActiveProvider();
      if (active) return active;
      const candidates = selector.getCandidateOrder();
      if (candidates.length === 0) {
        throw new Error('All Tier 2 container engines are blocked or disabled by sandbox policy.');
      }
      throw new Error(
        `No local OCI container engine is online (checked: ${candidates.join(', ')}). Start Podman (recommended) or another allowed OCI engine.`,
      );
    };

    return {
      get engineKind(): OciEngineKind {
        return getEffectiveKind();
      },
      get displayName(): string {
        const k = getEffectiveKind();
        return selector.providers[k].transport.displayName ?? k;
      },
      get endpoint(): string {
        const k = getEffectiveKind();
        return selector.providers[k].transport.endpoint;
      },
      async ping() {
        const kind = await selector.resolveActiveKind(true);
        return kind !== null;
      },
      async isInstalled() {
        const target = await selector.resolveTargetEngine(true);
        return Boolean(target?.installed);
      },
      async diagnoseOffline() {
        const target = await selector.resolveTargetEngine(true);
        if (!target || target.online || !target.installed) return null;
        const t = selector.providers[target.engineKind]?.transport;
        if (!t?.diagnoseOffline) return null;
        return t.diagnoseOffline();
      },
      async resolveTargetEngine() {
        return selector.resolveTargetEngine(true);
      },
      async startEngine() {
        const res = await selector.startEngine();
        return {
          started: res.started,
          providerId: res.providerId,
          displayName: res.providerId
            ? (selector.providers[res.providerId].transport.displayName ?? res.providerId)
            : undefined,
          endpoint: res.providerId ? selector.providers[res.providerId].transport.endpoint : undefined,
          error: res.error,
        };
      },
      async getVersion() {
        const p = await pickForRead();
        return p.transport.getVersion();
      },
      getTransportForKind(kind: OciEngineKind) {
        return selector.providers[kind]?.transport ?? null;
      },
      async inspectImage(imageName) {
        const p = await pickOnline();
        return p.transport.inspectImage(imageName);
      },
      async buildImage(params) {
        const p = await pickOnline();
        return p.transport.buildImage(params);
      },
      async listContainers(filters) {
        const active = await selector.resolveActiveProvider();
        if (!active) return [];
        return active.transport.listContainers(filters);
      },
      async inspectContainer(idOrName) {
        const pinned = containerEngineMap.get(idOrName);
        if (pinned) {
          try {
            if (await selector.providers[pinned].transport.ping()) {
              const found = await selector.providers[pinned].transport.inspectContainer(idOrName);
              if (found) {
                containerEngineMap.set(found.id, pinned);
                containerEngineMap.set(idOrName, pinned);
                return found;
              }
            }
          } catch {
            // fall through to active engine
          }
        }
        const active = await selector.resolveActiveProvider();
        if (!active) return null;
        const found = await active.transport.inspectContainer(idOrName);
        if (found) {
          containerEngineMap.set(found.id, active.engineKind);
          containerEngineMap.set(idOrName, active.engineKind);
        }
        return found;
      },
      async createContainer(opts) {
        const p = await pickOnline();
        const created = await p.transport.createContainer(opts);
        containerEngineMap.set(created.id, p.engineKind);
        containerEngineMap.set(opts.name, p.engineKind);
        return created;
      },
      async startContainer(id) {
        const p = (await pickForContainer(id)) ?? (await pickOnline());
        return p.transport.startContainer(id);
      },
      async stopContainer(id, timeoutSec) {
        const target = await pickForContainer(id);
        if (!target) return;
        return target.transport.stopContainer(id, timeoutSec);
      },
      async removeContainer(id, force) {
        const target = await pickForContainer(id);
        if (target) {
          await target.transport.removeContainer(id, force);
        }
        containerEngineMap.delete(id);
      },
      async execCommand(containerId, opts) {
        const p = (await pickForContainer(containerId)) ?? (await pickOnline());
        return p.transport.execCommand(containerId, opts);
      },
      async killExec(containerId, pidTag) {
        const target = await pickForContainer(containerId);
        if (!target) return;
        return target.transport.killExec(containerId, pidTag);
      },
      hasContainerLogs() {
        const k = getEffectiveKind();
        return Boolean(selector.providers[k].transport.getContainerLogs);
      },
      async getContainerLogs(containerId, tail) {
        const target = await pickForContainer(containerId);
        if (!target?.transport.getContainerLogs) return '';
        return target.transport.getContainerLogs(containerId, tail);
      },
      async checkWslStatus() {
        const p = await pickForRead();
        return p.transport.checkWslStatus();
      },
      getVncProxyTarget(container: OciContainerInspect) {
        const k = getEffectiveKind();
        return selector.providers[k].transport.getVncProxyTarget(container);
      },
      async captureScreenshot(containerId) {
        const p = (await pickForContainer(containerId)) ?? (await pickOnline());
        if (!p.transport.captureScreenshot) {
          throw new Error(`${p.capabilities.displayName} does not support screenshots.`);
        }
        return p.transport.captureScreenshot(containerId);
      },
      async getCgroupCapabilities() {
        const active = await selector.resolveActiveProvider();
        if (!active?.transport.getCgroupCapabilities) {
          return { memory: true, cpu: true, pids: true, rootless: null };
        }
        return active.transport.getCgroupCapabilities();
      },
    };
  }
}
