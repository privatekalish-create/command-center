import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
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
  hostConfig: {
    memory: number;
    nanoCpus: number;
    pidsLimit: number;
    capDrop: string[];
    securityOpt: string[];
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

export interface OciEngineTransport {
  readonly engineKind?: OciEngineKind;
  readonly displayName?: string;
  readonly endpoint: string;
  ping(): Promise<boolean>;
  isInstalled?(): boolean | Promise<boolean>;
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
  private cachedCgroupCaps: { memory: boolean; cpu: boolean; pids: boolean; at: number } | null = null;

  constructor(opts: OciHttpEngineClientOptions) {
    this.engineKind = opts.engineKind;
    this.displayName = opts.displayName;
    this.endpoint = opts.endpoint;
    this.cliBinary = opts.cliBinary;
    this.defaultUsernsMode = opts.defaultUsernsMode;
    this.tryLocalhostImagePrefix = Boolean(opts.tryLocalhostImagePrefix);
  }

  protected requestJson<T>(
    method: string,
    reqPath: string,
    body?: unknown,
    timeoutMs = 15_000,
  ): Promise<{ status: number; data: T }> {
    return new Promise((resolve, reject) => {
      const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf-8') : undefined;
      const req = http.request(
        {
          socketPath: this.endpoint,
          path: reqPath,
          method,
          timeout: timeoutMs,
          headers: payload
            ? {
                'Content-Type': 'application/json',
                'Content-Length': payload.length,
              }
            : undefined,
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
        Config?: { Env?: string[] };
        HostConfig?: {
          Memory?: number;
          NanoCpus?: number;
          PidsLimit?: number;
          CapDrop?: string[];
          SecurityOpt?: string[];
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
        hostConfig: {
          memory: Number(res.data.HostConfig?.Memory ?? 0),
          nanoCpus: Number(res.data.HostConfig?.NanoCpus ?? 0),
          pidsLimit: Number(res.data.HostConfig?.PidsLimit ?? 0),
          capDrop: res.data.HostConfig?.CapDrop ?? [],
          securityOpt: res.data.HostConfig?.SecurityOpt ?? [],
        },
      };
    } catch {
      return null;
    }
  }

  async getCgroupCapabilities(): Promise<{ memory: boolean; cpu: boolean; pids: boolean }> {
    const now = Date.now();
    if (this.cachedCgroupCaps && now - this.cachedCgroupCaps.at < 30_000) {
      return {
        memory: this.cachedCgroupCaps.memory,
        cpu: this.cachedCgroupCaps.cpu,
        pids: this.cachedCgroupCaps.pids,
      };
    }

    let caps = { memory: true, cpu: true, pids: true };
    if (this.engineKind === 'oci-podman') {
      for (const infoPath of ['/v5.0.0/libpod/info', '/v4.0.0/libpod/info', '/libpod/info']) {
        try {
          const res = await this.requestJson<{ host?: { cgroupControllers?: unknown[] } }>(
            'GET',
            infoPath,
            undefined,
            3_000,
          );
          if (res.status === 200 && Array.isArray(res.data?.host?.cgroupControllers)) {
            const set = new Set(res.data.host.cgroupControllers.map((c) => String(c).toLowerCase()));
            caps = {
              memory: set.has('memory'),
              cpu: set.has('cpu'),
              pids: set.has('pids'),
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
    if (usernsMode) hostConfig.UsernsMode = usernsMode;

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
      20_000,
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
    const maxBytes = opts.maxOutputBytes ?? 128 * 1024;
    const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? 60_000, 1_000), 300_000);
    const wrappedCmd = opts.pidTag
      ? ['/bin/sh', '-c', `echo $$ > /tmp/cc-exec-${opts.pidTag}.pid; exec "$@"`, '_', ...opts.cmd]
      : opts.cmd;

    const createRes = await this.requestJson<{ Id?: string; message?: string }>(
      'POST',
      `/containers/${encodeURIComponent(containerId)}/exec`,
      {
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

    const startBody = Buffer.from(JSON.stringify({ Detach: false, Tty: false }), 'utf-8');
    await new Promise<void>((resolve) => {
      const req = http.request(
        {
          socketPath: this.endpoint,
          path: `/exec/${encodeURIComponent(execId)}/start`,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': startBody.length,
          },
        },
        (res) => {
          let pending: Buffer = Buffer.alloc(0);
          res.on('data', (chunk: Buffer) => {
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
          });
          res.on('end', () => resolve());
          res.on('error', () => resolve());
        },
      );

      const abortHandler = () => {
        if (!killed) {
          killed = true;
          if (opts.pidTag) {
            void this.killExec(containerId, opts.pidTag);
          }
          req.destroy();
          resolve();
        }
      };
      opts.signal?.addEventListener('abort', abortHandler, { once: true });
      const timer = setTimeout(abortHandler, timeoutMs);
      timer.unref?.();

      req.on('error', (err) => {
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', abortHandler);
        if (!killed) stderr += err.message;
        resolve();
      });
      req.on('close', () => {
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', abortHandler);
      });
      req.write(startBody);
      req.end();
    });

    if (opts.pidTag) {
      void this.requestJson('POST', `/containers/${encodeURIComponent(containerId)}/exec`, {
        AttachStdout: false,
        AttachStderr: false,
        Cmd: ['/bin/rm', '-f', `/tmp/cc-exec-${opts.pidTag}.pid`],
      }).catch(() => {});
    }

    let exitCode: number | null = killed ? null : 0;
    if (!killed) {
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
    return new Promise((resolve) => {
      const req = http.request(
        {
          socketPath: this.endpoint,
          path: `/containers/${encodeURIComponent(containerId)}/logs?stdout=1&stderr=1&tail=${safeTail}`,
          method: 'GET',
          timeout: 5_000,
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
    const tmp = `/tmp/cc-shot-${Date.now()}.png`;
    const res = await this.execCommand(containerId, {
      cmd: ['/bin/sh', '-c', `DISPLAY=:1 scrot -o "${tmp}" && base64 -w 0 "${tmp}" && rm -f "${tmp}"`],
      timeoutMs: 10_000,
      maxOutputBytes: 12 * 1024 * 1024,
    });
    if (res.exitCode !== 0 || !res.stdout.trim()) {
      throw new Error(`Desktop screenshot failed: ${res.stderr || `exit ${res.exitCode}`}`);
    }
    return Buffer.from(res.stdout.trim(), 'base64');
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
