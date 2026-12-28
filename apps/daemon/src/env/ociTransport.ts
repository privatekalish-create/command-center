import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type OciEngineKind = 'oci-podman' | 'oci-containerd';

export const WSL_CONFIG_SNIPPET = `[wsl2]
memory=8GB
processors=4
autoMemoryReclaim=gradual
sparseVhd=true`;

export interface OciContainerSummary {
  id: string;
  names: string[];
  image: string;
  state: string;
  status: string;
  labels: Record<string, string>;
}

export interface OciContainerInspect {
  id: string;
  name: string;
  imageId?: string;
  state: {
    status: string;
    running: boolean;
    startedAt: string | null;
    finishedAt: string | null;
    exitCode: number | null;
  };
  ports: Record<string, Array<{ hostIp: string; hostPort: string }>>;
  mounts: Array<{ source: string; destination: string; rw: boolean }>;
  env: string[];
  labels?: Record<string, string>;
  hostConfig: {
    memory: number;
    nanoCpus: number;
    pidsLimit: number;
    capDrop: string[];
    securityOpt: string[];
    usernsMode?: string;
  };
}

export interface OciImageInfo {
  id: string;
  repoTags: string[];
  created: string;
  size: number;
}

export const CGROUP_LIMIT_ERROR_RE =
  /crun:.*open\s+[`'"]?(?:memory|cpu|pids)\.[a-z_]+[`'"]?|cgroup.*(?:memory\.max|cpu\.max|pids\.max|not delegated|no such file)/i;

export interface CreateOciContainerOptions {
  name: string;
  image: string;
  labels: Record<string, string>;
  binds: string[];
  env: string[];
  memoryBytes: number;
  nanoCpus: number;
  pidsLimit: number;
  screenWidth: number;
  screenHeight: number;
  networkMode?: string;
  usernsMode?: string;
  omitCgroupLimits?: { memory?: boolean; cpu?: boolean; pids?: boolean };
}

export interface OciExecOptions {
  cmd: string[];
  cwd?: string;
  user?: string;
  env?: string[];
  signal?: AbortSignal;
  timeoutMs?: number;
  maxOutputBytes?: number;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  pidTag?: string;
}

export interface OciExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  killed: boolean;
}

export interface WslStatusInfo {
  installed: boolean | null;
  version: string | null;
  distros: string[];
}

export interface OciOfflineDiagnostic {
  splitBrain: boolean;
  machineRunning?: boolean;
  proxyRunning?: boolean;
  staleSocketPath?: string | null;
  message: string;
}

export interface OciEngineTransport {
  readonly engineKind?: OciEngineKind;
  readonly displayName?: string;
  readonly endpoint: string;
  ping(): Promise<boolean>;
  isInstalled?(): boolean | Promise<boolean>;
  diagnoseOffline?(): Promise<OciOfflineDiagnostic | null>;
  resolveTargetEngine?(): Promise<{
    engineKind: OciEngineKind;
    displayName: string;
    endpoint: string;
    installed: boolean;
    online: boolean;
    canAutoStart: boolean;
  } | null>;
  startEngine?():
    | Promise<{
        started: boolean;
        providerId?: OciEngineKind | null;
        displayName?: string;
        endpoint?: string;
        error?: string;
      }>
    | {
        started: boolean;
        providerId?: OciEngineKind | null;
        displayName?: string;
        endpoint?: string;
        error?: string;
      };
  getVersion(): Promise<{ version: string; apiVersion: string } | null>;
  inspectImage(imageName: string): Promise<OciImageInfo | null>;
  buildImage(params: {
    contextDir: string;
    imageName: string;
    onLog: (line: string) => void;
    signal?: AbortSignal;
  }): Promise<{ exitCode: number; error?: string }>;
  listContainers(filters?: { label?: string[] }): Promise<OciContainerSummary[]>;
  inspectContainer(idOrName: string): Promise<OciContainerInspect | null>;
  createContainer(opts: CreateOciContainerOptions): Promise<{ id: string }>;
  startContainer(id: string): Promise<void>;
  stopContainer(id: string, timeoutSec?: number): Promise<void>;
  removeContainer(id: string, force?: boolean): Promise<void>;
  execCommand(containerId: string, opts: OciExecOptions): Promise<OciExecResult>;
  killExec(containerId: string, pidTag: string): Promise<void>;
  hasContainerLogs?(): boolean;
  getContainerLogs?(containerId: string, tail?: number): Promise<string>;
  checkWslStatus(): Promise<WslStatusInfo>;
  getVncProxyTarget(container: OciContainerInspect): string | null;
  captureScreenshot?(containerId: string): Promise<Buffer>;
  getTransportForKind?(kind: OciEngineKind): OciEngineTransport | null;
  getCgroupCapabilities?(): Promise<{ memory: boolean; cpu: boolean; pids: boolean; rootless?: boolean | null }>;
}

export function resolveDesktopImageDir(): string {
  const candidates = [
    process.env.CC_DESKTOP_IMAGE_DIR,
    typeof process.resourcesPath === 'string'
      ? path.join(process.resourcesPath, 'containers', 'desktop-image')
      : undefined,
    path.resolve(process.cwd(), 'containers', 'desktop-image'),
    path.resolve(process.cwd(), '..', '..', 'containers', 'desktop-image'),
  ].filter((p): p is string => Boolean(p));
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'Containerfile'))) {
      return dir;
    }
  }
  return path.resolve(process.cwd(), 'containers', 'desktop-image');
}

export function demuxOciStream(
  buf: Buffer,
  onStdout: (text: string) => void,
  onStderr: (text: string) => void,
): Buffer {
  let offset = 0;
  while (offset + 8 <= buf.length) {
    const streamType = buf[offset];
    const len = buf.readUInt32BE(offset + 4);
    if (offset + 8 + len > buf.length) break;
    const payload = buf.subarray(offset + 8, offset + 8 + len).toString('utf-8');
    if (streamType === 2) {
      onStderr(payload);
    } else {
      onStdout(payload);
    }
    offset += 8 + len;
  }
  return buf.subarray(offset);
}

export interface OciHttpEngineClientOptions {
  engineKind: OciEngineKind;
  displayName: string;
  endpoint: string;
  cliBinary: string;
  defaultUsernsMode?: string;
  tryLocalhostImagePrefix?: boolean;
}

/**
 * Shared OCI-compatible HTTP API transport used by Podman (primary Tier 2 engine).
 */
export class OciHttpEngineClient implements OciEngineTransport {
  public readonly engineKind: OciEngineKind;
  public readonly displayName: string;
  public readonly endpoint: string;
  protected readonly cliBinary: string;
  protected readonly defaultUsernsMode?: string;
  protected readonly tryLocalhostImagePrefix: boolean;
  private cachedCgroupCaps: {
    memory: boolean;
    cpu: boolean;
    pids: boolean;
    rootless: boolean | null;
    at: number;
  } | null = null;

  constructor(opts: OciHttpEngineClientOptions) {
    this.engineKind = opts.engineKind;
    this.displayName = opts.displayName;
    this.endpoint = opts.endpoint;
    this.cliBinary = opts.cliBinary;
    this.defaultUsernsMode = opts.defaultUsernsMode;
    this.tryLocalhostImagePrefix = Boolean(opts.tryLocalhostImagePrefix);
  }

  private isWindowsNamedPipe(): boolean {
    return (
      process.platform === 'win32' &&
      (this.endpoint.startsWith('//./pipe/') || this.endpoint.startsWith('\\\\.\\pipe\\'))
    );
  }

  protected requestJson<T>(
    method: string,
    reqPath: string,
    body?: unknown,
    timeoutMs = 15_000,
  ): Promise<{ status: number; data: T }> {
    return new Promise((resolve, reject) => {
      const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf-8') : undefined;
      const winPipe = this.isWindowsNamedPipe();
      const headers: http.OutgoingHttpHeaders = {};
      if (winPipe) headers.Connection = 'close';
      if (payload) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = payload.length;
      }
      const req = http.request(
        {
          socketPath: this.endpoint,
          path: reqPath,
          method,
          timeout: timeoutMs,
          ...(winPipe ? { agent: false } : {}),
          headers: Object.keys(headers).length > 0 ? headers : undefined,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf-8');
            let data: unknown = null;
            if (raw.trim()) {
              try {
                data = JSON.parse(raw);
              } catch {
                data = raw;
              }
            }
            resolve({ status: res.statusCode ?? 0, data: data as T });
          });
        },
      );
      req.on('timeout', () => {
        req.destroy(new Error(`${this.displayName} API timeout (${method} ${reqPath})`));
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  async ping(): Promise<boolean> {
    try {
      const res = await this.requestJson<string>('GET', '/_ping', undefined, 5_000);
      return res.status >= 200 && res.status < 300;
    } catch {
      return false;
    }
  }

  async getVersion(): Promise<{ version: string; apiVersion: string } | null> {
    try {
      const res = await this.requestJson<{ Version?: string; ApiVersion?: string }>(
        'GET',
        '/version',
        undefined,
        3_000,
      );
      if (res.status !== 200) return null;
      return {
        version: String(res.data?.Version ?? 'unknown'),
        apiVersion: String(res.data?.ApiVersion ?? 'unknown'),
      };
    } catch {
      return null;
    }
  }

  async inspectImage(imageName: string): Promise<OciImageInfo | null> {
    const candidates = [imageName];
    if (this.tryLocalhostImagePrefix && !imageName.includes('/')) {
      candidates.push(`localhost/${imageName}`);
    }
    for (const ref of candidates) {
      try {
        const res = await this.requestJson<{
          Id?: string;
          RepoTags?: string[];
          Created?: string;
          Size?: number;
        }>('GET', `/images/${encodeURIComponent(ref)}/json`, undefined, 5_000);
        if (res.status === 200 && res.data) {
          return {
            id: String(res.data.Id ?? ''),
            repoTags: Array.isArray(res.data.RepoTags) ? res.data.RepoTags : [],
            created: String(res.data.Created ?? ''),
            size: Number(res.data.Size ?? 0),
          };
        }
      } catch {
        // try next candidate
      }
    }
    return null;
  }

  async buildImage(params: {
    contextDir: string;
    imageName: string;
    onLog: (line: string) => void;
    signal?: AbortSignal;
  }): Promise<{ exitCode: number; error?: string }> {
    return new Promise((resolve) => {
      const containerfile = path.join(params.contextDir, 'Containerfile');
      const args = fs.existsSync(containerfile)
        ? ['build', '-f', containerfile, '-t', params.imageName, params.contextDir]
        : ['build', '-t', params.imageName, params.contextDir];
      const child = spawn(this.cliBinary, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let aborted = false;
      const onAbort = () => {
        aborted = true;
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      };
      params.signal?.addEventListener('abort', onAbort, { once: true });

      const pushChunk = (chunk: Buffer) => {
        for (const line of chunk.toString('utf-8').split(/\r?\n/)) {
          if (line.trim()) params.onLog(line);
        }
      };
      child.stdout.on('data', pushChunk);
      child.stderr.on('data', pushChunk);
      child.once('error', (err) => {
        params.signal?.removeEventListener('abort', onAbort);
        resolve({ exitCode: 1, error: err.message });
      });
      child.once('close', (code) => {
        params.signal?.removeEventListener('abort', onAbort);
        resolve({
          exitCode: code ?? (aborted ? 130 : 1),
          error:
            code === 0
              ? undefined
              : aborted
                ? 'Build cancelled'
                : `${this.cliBinary} build exited with code ${code}`,
        });
      });
    });
  }

  async listContainers(filters?: { label?: string[] }): Promise<OciContainerSummary[]> {
    const filterParam = filters ? `&filters=${encodeURIComponent(JSON.stringify(filters))}` : '';
    const res = await this.requestJson<
      Array<{
        Id: string;
        Names?: string[];
        Image?: string;
        State?: string;
        Status?: string;
        Labels?: Record<string, string>;
      }>
    >('GET', `/containers/json?all=1${filterParam}`, undefined, 5_000);
    if (res.status !== 200 || !Array.isArray(res.data)) return [];
    return res.data.map((c) => ({
      id: c.Id,
      names: c.Names ?? [],
      image: c.Image ?? '',
      state: c.State ?? 'unknown',
      status: c.Status ?? '',
      labels: c.Labels ?? {},
    }));
  }

  async inspectContainer(idOrName: string): Promise<OciContainerInspect | null> {
    try {
      const res = await this.requestJson<{
        Id: string;
        Name: string;
        Image?: string;
        State: { Status: string; Running: boolean; StartedAt?: string; FinishedAt?: string; ExitCode?: number };
        NetworkSettings?: { Ports?: Record<string, Array<{ HostIp: string; HostPort: string }> | null> };
        Mounts?: Array<{ Source: string; Destination: string; RW: boolean }>;
        Config?: { Env?: string[]; Labels?: Record<string, string> };
        HostConfig?: {
          Memory?: number;
          NanoCpus?: number;
          PidsLimit?: number;
          CapDrop?: string[];
          SecurityOpt?: string[];
          UsernsMode?: string;
        };
      }>('GET', `/containers/${encodeURIComponent(idOrName)}/json`, undefined, 5_000);
      if (res.status !== 200) return null;
      const ports: Record<string, Array<{ hostIp: string; hostPort: string }>> = {};
      for (const [k, list] of Object.entries(res.data.NetworkSettings?.Ports ?? {})) {
        ports[k] = (list ?? []).map((p) => ({ hostIp: p.HostIp, hostPort: p.HostPort }));
      }
      return {
        id: res.data.Id,
        name: (res.data.Name ?? '').replace(/^\//, ''),
        imageId: res.data.Image,
        state: {
          status: res.data.State?.Status ?? 'unknown',
          running: Boolean(res.data.State?.Running),
          startedAt: res.data.State?.StartedAt ?? null,
          finishedAt: res.data.State?.FinishedAt ?? null,
          exitCode: typeof res.data.State?.ExitCode === 'number' ? res.data.State.ExitCode : null,
        },
        ports,
        mounts: (res.data.Mounts ?? []).map((m) => ({
          source: m.Source,
          destination: m.Destination,
          rw: Boolean(m.RW),
        })),
        env: res.data.Config?.Env ?? [],
        labels: res.data.Config?.Labels ?? {},
        hostConfig: {
          memory: Number(res.data.HostConfig?.Memory ?? 0),
          nanoCpus: Number(res.data.HostConfig?.NanoCpus ?? 0),
          pidsLimit: Number(res.data.HostConfig?.PidsLimit ?? 0),
          capDrop: res.data.HostConfig?.CapDrop ?? [],
          securityOpt: res.data.HostConfig?.SecurityOpt ?? [],
          usernsMode: String(res.data.HostConfig?.UsernsMode ?? ''),
        },
      };
    } catch {
      return null;
    }
  }

  async getCgroupCapabilities(): Promise<{
    memory: boolean;
    cpu: boolean;
    pids: boolean;
    rootless: boolean | null;
  }> {
    const now = Date.now();
    if (this.cachedCgroupCaps && now - this.cachedCgroupCaps.at < 30_000) {
      return {
        memory: this.cachedCgroupCaps.memory,
        cpu: this.cachedCgroupCaps.cpu,
        pids: this.cachedCgroupCaps.pids,
        rootless: this.cachedCgroupCaps.rootless,
      };
    }

    let caps: { memory: boolean; cpu: boolean; pids: boolean; rootless: boolean | null } = {
      memory: true,
      cpu: true,
      pids: true,
      rootless: null,
    };
    if (this.engineKind === 'oci-podman') {
      for (const infoPath of ['/v5.0.0/libpod/info', '/v4.0.0/libpod/info', '/libpod/info']) {
        try {
          const res = await this.requestJson<{
            host?: { cgroupControllers?: unknown[]; security?: { rootless?: boolean } };
          }>('GET', infoPath, undefined, 3_000);
          if (res.status === 200 && Array.isArray(res.data?.host?.cgroupControllers)) {
            const set = new Set(res.data.host.cgroupControllers.map((c) => String(c).toLowerCase()));
            const rootless =
              typeof res.data.host.security?.rootless === 'boolean'
                ? res.data.host.security.rootless
                : null;
            caps = {
              memory: set.has('memory'),
              cpu: set.has('cpu'),
              pids: set.has('pids'),
              rootless,
            };
            this.cachedCgroupCaps = { ...caps, at: now };
            return caps;
          }
        } catch {
          // Try next versioned libpod endpoint
        }
      }
    }

    try {
      const res = await this.requestJson<{
        MemoryLimit?: boolean;
        CpuCfsQuota?: boolean;
        PidsLimit?: boolean;
      }>('GET', '/info', undefined, 3_000);
      if (res.status === 200 && res.data && typeof res.data === 'object') {
        caps = {
          memory: res.data.MemoryLimit !== false,
          cpu: res.data.CpuCfsQuota !== false,
          pids: res.data.PidsLimit !== false,
          rootless: null,
        };
      }
    } catch {
      // Keep default true if endpoint unavailable
    }
    this.cachedCgroupCaps = { ...caps, at: now };
    return caps;
  }

  async createContainer(opts: CreateOciContainerOptions): Promise<{ id: string }> {
    const usernsMode = opts.usernsMode ?? this.defaultUsernsMode;
    const caps = await this.getCgroupCapabilities();
    const hostConfig: Record<string, unknown> = {
      Binds: opts.binds,
      PortBindings: {
        '6901/tcp': [{ HostIp: '127.0.0.1', HostPort: '' }],
        '9222/tcp': [{ HostIp: '127.0.0.1', HostPort: '' }],
      },
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges:true'],
      ShmSize: 512 * 1024 * 1024,
      RestartPolicy: { Name: 'no' },
    };
    if (!opts.omitCgroupLimits?.memory && caps.memory && opts.memoryBytes > 0) {
      hostConfig.Memory = opts.memoryBytes;
    }
    if (!opts.omitCgroupLimits?.cpu && caps.cpu && opts.nanoCpus > 0) {
      hostConfig.NanoCpus = opts.nanoCpus;
    }
    if (!opts.omitCgroupLimits?.pids && caps.pids && opts.pidsLimit > 0) {
      hostConfig.PidsLimit = opts.pidsLimit;
    }
    if (opts.networkMode) hostConfig.NetworkMode = opts.networkMode;
    if (usernsMode && !(usernsMode.startsWith('keep-id') && caps.rootless === false)) {
      hostConfig.UsernsMode = usernsMode;
    }

    const body = {
      Image: opts.image,
      Labels: opts.labels,
      Env: [
        `SCREEN_WIDTH=${opts.screenWidth}`,
        `SCREEN_HEIGHT=${opts.screenHeight}`,
        `DISPLAY=:1`,
        ...opts.env,
      ],
      ExposedPorts: {
        '6901/tcp': {},
        '9222/tcp': {},
      },
      HostConfig: hostConfig,
    };
    const res = await this.requestJson<{ Id?: string; message?: string }>(
      'POST',
      `/containers/create?name=${encodeURIComponent(opts.name)}`,
      body,
      120_000,
    );
    if (res.status < 200 || res.status >= 300 || !res.data?.Id) {
      throw new Error(`Failed to create container (${this.displayName}): ${res.data?.message ?? `HTTP ${res.status}`}`);
    }
    return { id: res.data.Id };
  }

  async startContainer(id: string): Promise<void> {
    const res = await this.requestJson<{ message?: string }>(
      'POST',
      `/containers/${encodeURIComponent(id)}/start`,
      undefined,
      20_000,
    );
    if (res.status !== 204 && res.status !== 304 && res.status !== 200) {
      throw new Error(`Failed to start container (${this.displayName}): ${res.data?.message ?? `HTTP ${res.status}`}`);
    }
  }

  async stopContainer(id: string, timeoutSec = 8): Promise<void> {
    const res = await this.requestJson<{ message?: string }>(
      'POST',
      `/containers/${encodeURIComponent(id)}/stop?t=${timeoutSec}`,
      undefined,
      (timeoutSec + 10) * 1000,
    );
    if (res.status !== 204 && res.status !== 304 && res.status !== 404 && res.status !== 200) {
      throw new Error(`Failed to stop container (${this.displayName}): ${res.data?.message ?? `HTTP ${res.status}`}`);
    }
  }

  async removeContainer(id: string, force = true): Promise<void> {
    const res = await this.requestJson<{ message?: string }>(
      'DELETE',
      `/containers/${encodeURIComponent(id)}?force=${force ? '1' : '0'}`,
      undefined,
      15_000,
    );
    if (res.status !== 204 && res.status !== 404 && res.status !== 200) {
      throw new Error(`Failed to remove container (${this.displayName}): ${res.data?.message ?? `HTTP ${res.status}`}`);
    }
  }

  async execCommand(containerId: string, opts: OciExecOptions): Promise<OciExecResult> {
    const MIN_EXEC_TIMEOUT_MS = 1_000;
    const DEFAULT_EXEC_TIMEOUT_MS = 60_000;
    const MAX_EXEC_TIMEOUT_MS = 300_000;
    const maxBytes = opts.maxOutputBytes ?? 128 * 1024;
    const rawTimeout = Number(opts.timeoutMs);
    const timeoutMs = Number.isFinite(rawTimeout)
      ? Math.min(Math.max(MIN_EXEC_TIMEOUT_MS, Math.trunc(rawTimeout)), MAX_EXEC_TIMEOUT_MS)
      : DEFAULT_EXEC_TIMEOUT_MS;
    const wrappedCmd = opts.pidTag
      ? ['/bin/sh', '-c', `echo $$ > /tmp/cc-exec-${opts.pidTag}.pid; exec "$@"`, '_', ...opts.cmd]
      : opts.cmd;

    const createRes = await this.requestJson<{ Id?: string; message?: string }>(
      'POST',
      `/containers/${encodeURIComponent(containerId)}/exec`,
      {
        AttachStdin: false,
        AttachStdout: true,
        AttachStderr: true,
        Tty: false,
        Cmd: wrappedCmd,
        WorkingDir: opts.cwd ?? '/home/agent',
        User: opts.user ?? 'agent',
        Env: opts.env,
      },
      10_000,
    );
    if (createRes.status < 200 || createRes.status >= 300 || !createRes.data?.Id) {
      throw new Error(`Failed to create exec: ${createRes.data?.message ?? `HTTP ${createRes.status}`}`);
    }
    const execId = createRes.data.Id;

    let stdout = '';
    let stderr = '';
    let killed = false;
    let inspectedExitCode: number | null = null;

    const winPipe = this.isWindowsNamedPipe();
    const startBody = Buffer.from(JSON.stringify({ Detach: false, Tty: false }), 'utf-8');
    await new Promise<void>((resolve) => {
      let finished = false;
      let upgradedSocket: net.Socket | null = null;
      let pollTimer: ReturnType<typeof setTimeout> | null = null;
      let drainTimer: ReturnType<typeof setTimeout> | null = null;
      let hardDrainTimer: ReturnType<typeof setTimeout> | null = null;
      let runningFalseSeenAt: number | null = null;
      let bytesReceived = 0;
      let pending: Buffer = Buffer.alloc(0);
      let req: http.ClientRequest | null = null;

      const DRAIN_IDLE_AFTER_DATA_MS = 80;
      const DRAIN_INITIAL_GRACE_MS = 220;
      const DRAIN_MAX_MS = 2_000;

      const clearTimers = () => {
        clearTimeout(timeoutTimer);
        if (pollTimer) {
          clearTimeout(pollTimer);
          pollTimer = null;
        }
        if (drainTimer) {
          clearTimeout(drainTimer);
          drainTimer = null;
        }
        if (hardDrainTimer) {
          clearTimeout(hardDrainTimer);
          hardDrainTimer = null;
        }
      };

      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimers();
        opts.signal?.removeEventListener('abort', abortHandler);
        if (upgradedSocket && !upgradedSocket.destroyed) {
          upgradedSocket.destroy();
        }
        if (req && !req.destroyed) {
          req.destroy();
        }
        resolve();
      };

      const scheduleDrain = (delayOverride?: number) => {
        if (finished) return;
        if (drainTimer) {
          clearTimeout(drainTimer);
          drainTimer = null;
        }
        const elapsedSinceExit = runningFalseSeenAt !== null ? Date.now() - runningFalseSeenAt : 0;
        const remainingCap = Math.max(0, DRAIN_MAX_MS - elapsedSinceExit);
        if (remainingCap === 0) {
          finish();
          return;
        }
        const targetDelay = delayOverride ?? DRAIN_IDLE_AFTER_DATA_MS;
        drainTimer = setTimeout(() => finish(), Math.min(targetDelay, remainingCap));
        drainTimer.unref?.();
      };

      const handleChunk = (chunk: Buffer) => {
        if (!chunk || chunk.length === 0) return;
        bytesReceived += chunk.length;
        pending = Buffer.concat([pending, chunk]) as Buffer;
        pending = demuxOciStream(
          pending,
          (out) => {
            if (stdout.length < maxBytes) stdout += out.slice(0, maxBytes - stdout.length);
            opts.onStdout?.(out);
          },
          (err) => {
            if (stderr.length < maxBytes) stderr += err.slice(0, maxBytes - stderr.length);
            opts.onStderr?.(err);
          },
        ) as Buffer;
        if (runningFalseSeenAt !== null) {
          scheduleDrain(DRAIN_IDLE_AFTER_DATA_MS);
        }
      };

      const abortHandler = () => {
        if (!killed) {
          killed = true;
          if (opts.pidTag) {
            void this.killExec(containerId, opts.pidTag);
          }
          finish();
        }
      };

      opts.signal?.addEventListener('abort', abortHandler, { once: true });
      const boundedTimeoutMs = Math.min(
        Math.max(
          MIN_EXEC_TIMEOUT_MS,
          Number.isFinite(timeoutMs) ? Math.trunc(timeoutMs) : DEFAULT_EXEC_TIMEOUT_MS,
        ),
        MAX_EXEC_TIMEOUT_MS,
      );
      if (boundedTimeoutMs > MAX_EXEC_TIMEOUT_MS) {
        throw new RangeError(`Exec timeout exceeds maximum (${MAX_EXEC_TIMEOUT_MS}ms)`);
      }
      const timeoutTimer = setTimeout(abortHandler, boundedTimeoutMs);
      timeoutTimer.unref?.();

      req = http.request(
        {
          socketPath: this.endpoint,
          path: `/exec/${encodeURIComponent(execId)}/start`,
          method: 'POST',
          agent: false,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': startBody.length,
            Connection: 'Upgrade',
            Upgrade: 'tcp',
          },
        },
        (res) => {
          res.on('data', (chunk: Buffer) => handleChunk(chunk));
          res.on('end', () => finish());
          res.on('close', () => finish());
          res.on('error', () => finish());
        },
      );

      req.on('upgrade', (_res, socket, head) => {
        upgradedSocket = socket;
        if (head && head.length > 0) {
          handleChunk(head);
        }
        socket.on('data', (chunk: Buffer) => handleChunk(chunk));
        socket.on('end', () => finish());
        socket.on('close', () => finish());
        socket.on('error', (err) => {
          if (!killed && !finished) stderr += err.message;
          finish();
        });
      });

      req.on('error', (err) => {
        if (!killed && !finished) stderr += err.message;
        finish();
      });

      // On Windows named pipes (Podman win-sshproxy / go-winio), remote EOF is sent as
      // a zero-byte message that Node.js/libuv ignores, so socket 'end'/'close' never fires.
      // Poll /exec/:id/json and drain until idle after Running === false (never call socket.end()
      // on upgrade because that prematurely aborts long-running commands before output arrives).
      if (winPipe) {
        const pollDelays = [25, 40, 60, 100, 200];
        let pollStep = 0;
        const schedulePoll = () => {
          if (finished) return;
          const delay = pollDelays[Math.min(pollStep, pollDelays.length - 1)];
          pollStep += 1;
          pollTimer = setTimeout(async () => {
            pollTimer = null;
            if (finished) return;
            try {
              const inspect = await this.requestJson<{ Running?: boolean; ExitCode?: number }>(
                'GET',
                `/exec/${encodeURIComponent(execId)}/json`,
                undefined,
                3_000,
              );
              if (finished) return;
              if (inspect.status === 200 && inspect.data && inspect.data.Running === false) {
                inspectedExitCode = typeof inspect.data.ExitCode === 'number' ? inspect.data.ExitCode : 0;
                runningFalseSeenAt = Date.now();
                hardDrainTimer = setTimeout(() => finish(), DRAIN_MAX_MS);
                hardDrainTimer.unref?.();
                // Never short-circuit immediately on zero bytes: give win-sshproxy time to flush stdout.
                scheduleDrain(bytesReceived > 0 ? DRAIN_IDLE_AFTER_DATA_MS : DRAIN_INITIAL_GRACE_MS);
                return;
              }
            } catch {
              // ignore transient poll error; retry until exec finishes or times out
            }
            schedulePoll();
          }, delay);
          pollTimer.unref?.();
        };
        schedulePoll();
      }

      req.write(startBody);
      req.end();
    });

    if (opts.pidTag) {
      void this.requestJson<{ Id?: string }>('POST', `/containers/${encodeURIComponent(containerId)}/exec`, {
        AttachStdin: false,
        AttachStdout: false,
        AttachStderr: false,
        Cmd: ['/bin/rm', '-f', `/tmp/cc-exec-${opts.pidTag}.pid`],
      })
        .then((res) => {
          if (res.data?.Id) {
            return this.requestJson(
              'POST',
              `/exec/${encodeURIComponent(res.data.Id)}/start`,
              { Detach: true, Tty: false },
              5_000,
            );
          }
          return undefined;
        })
        .catch(() => {});
    }

    let exitCode: number | null = killed ? null : 0;
    if (!killed) {
      if (typeof inspectedExitCode === 'number') {
        exitCode = inspectedExitCode;
      } else {
        try {
          const inspect = await this.requestJson<{ ExitCode?: number }>(
            'GET',
            `/exec/${encodeURIComponent(execId)}/json`,
            undefined,
            5_000,
          );
          if (typeof inspect.data?.ExitCode === 'number') {
            exitCode = inspect.data.ExitCode;
          }
        } catch {
          exitCode = null;
        }
      }
    }

    return { exitCode, stdout, stderr, killed };
  }

  async killExec(containerId: string, pidTag: string): Promise<void> {
    try {
      const safeTag = pidTag.replace(/[^a-zA-Z0-9_-]/g, '');
      await this.execCommand(containerId, {
        cmd: [
          '/bin/sh',
          '-c',
          `f=/tmp/cc-exec-${safeTag}.pid; if [ -f "$f" ]; then p=$(cat "$f"); kill -TERM -"$p" "$p" 2>/dev/null || true; sleep 0.3; kill -KILL -"$p" "$p" 2>/dev/null || true; rm -f "$f"; fi`,
        ],
        timeoutMs: 5_000,
      });
    } catch {
      // ignore
    }
  }

  async getContainerLogs(containerId: string, tail = 25): Promise<string> {
    const safeTail = Math.max(1, Math.min(200, Math.floor(tail)));
    const winPipe = this.isWindowsNamedPipe();
    return new Promise((resolve) => {
      const req = http.request(
        {
          socketPath: this.endpoint,
          path: `/containers/${encodeURIComponent(containerId)}/logs?stdout=1&stderr=1&tail=${safeTail}`,
          method: 'GET',
          timeout: 5_000,
          ...(winPipe ? { agent: false, headers: { Connection: 'close' } } : {}),
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const buf = Buffer.concat(chunks);
            const out: string[] = [];
            let offset = 0;
            let looksMultiplexed =
              buf.length >= 8 &&
              (buf[0] === 1 || buf[0] === 2) &&
              buf[1] === 0 &&
              buf[2] === 0 &&
              buf[3] === 0;
            if (looksMultiplexed) {
              while (offset + 8 <= buf.length) {
                const streamType = buf[offset];
                const frameLen = buf.readUInt32BE(offset + 4);
                offset += 8;
                if ((streamType === 1 || streamType === 2 || streamType === 0) && offset + frameLen <= buf.length) {
                  out.push(buf.subarray(offset, offset + frameLen).toString('utf-8'));
                  offset += frameLen;
                } else {
                  looksMultiplexed = false;
                  break;
                }
              }
            }
            const text = looksMultiplexed && out.length > 0 ? out.join('') : buf.toString('utf-8');
            resolve(text.trim().slice(-2000));
          });
        },
      );
      req.on('error', () => resolve(''));
      req.on('timeout', () => {
        req.destroy();
        resolve('');
      });
      req.end();
    });
  }

  async checkWslStatus(): Promise<WslStatusInfo> {
    if (process.platform !== 'win32') {
      return { installed: null, version: null, distros: [] };
    }
    try {
      const { stdout } = await execFileAsync('wsl', ['--status'], { timeout: 4_000, windowsHide: true });
      const text = stdout.replace(/\0/g, '');
      const verMatch = text.match(/Default Version:\s*(\S+)/i);
      let distros: string[] = [];
      try {
        const listRes = await execFileAsync('wsl', ['-l', '-q'], { timeout: 4_000, windowsHide: true });
        distros = listRes.stdout
          .replace(/\0/g, '')
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
      } catch {
        // ignore
      }
      return { installed: true, version: verMatch?.[1] ?? '2', distros };
    } catch {
      return { installed: false, version: null, distros: [] };
    }
  }

  getVncProxyTarget(container: OciContainerInspect): string | null {
    const bindings = container.ports['6901/tcp'];
    const hostPort = bindings?.[0]?.hostPort;
    if (!hostPort) return null;
    return `ws://127.0.0.1:${hostPort}/websockify`;
  }

  async captureScreenshot(containerId: string): Promise<Buffer> {
    let lastErr = '';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const tmp = `/tmp/cc-shot-${crypto.randomUUID().slice(0, 10)}.png`;
      const res = await this.execCommand(containerId, {
        cmd: ['/bin/sh', '-c', `DISPLAY=:1 scrot -o "${tmp}" && base64 -w 0 "${tmp}" && rm -f "${tmp}"`],
        timeoutMs: 10_000,
        maxOutputBytes: 12 * 1024 * 1024,
      });
      const b64 = res.stdout.trim();
      if (res.exitCode === 0 && b64.length > 0) {
        return Buffer.from(b64, 'base64');
      }
      lastErr = res.stderr || (res.exitCode === 0 ? 'empty screenshot output (exit 0)' : `exit ${res.exitCode}`);
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 120));
      }
    }
    throw new Error(`Desktop screenshot failed: ${lastErr}`);
  }
}

export function createOfflineOciTransport(engineKind: OciEngineKind, displayName: string): OciEngineTransport {
  return {
    engineKind,
    displayName,
    endpoint: `offline://${engineKind}`,
    async ping() {
      return false;
    },
    isInstalled() {
      return false;
    },
    async getVersion() {
      return null;
    },
    async inspectImage() {
      return null;
    },
    async buildImage() {
      return { exitCode: 1, error: `${displayName} is offline.` };
    },
    async listContainers() {
      return [];
    },
    async inspectContainer() {
      return null;
    },
    async createContainer() {
      throw new Error(`${displayName} is offline.`);
    },
    async startContainer() {
      throw new Error(`${displayName} is offline.`);
    },
    async stopContainer() {},
    async removeContainer() {},
    async execCommand() {
      throw new Error(`${displayName} is offline.`);
    },
    async killExec() {},
    async checkWslStatus() {
      return { installed: null, version: null, distros: [] };
    },
    getVncProxyTarget() {
      return null;
    },
  };
}
