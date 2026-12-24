import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import {
  clampNetworkPolicy,
  isRemoteEndpointAllowed,
  type NetworkPolicy,
  type RemoteRunnerKind,
  type SandboxCapabilities,
  type SandboxHealth,
  type SandboxPolicySettings,
} from '@command-center/shared';
import type { SecretRedactor } from '../vault/secretRedactor.js';
import type { VaultService } from '../vault/vaultService.js';
import { buildScrubbedSandboxEnv } from './nativeOsIsolator.js';
import type {
  SandboxCreateSpec,
  SandboxExecRequest,
  SandboxExecResponse,
  SandboxHandle,
  SandboxProvider,
} from './sandboxProvider.js';

export interface RemoteHealthResponse {
  ok: boolean;
  kind?: RemoteRunnerKind | string;
  version?: string;
  isolation?: string;
  kvmAvailable?: boolean;
  runningSandboxes?: number;
}

export interface RemoteSandboxResponse {
  sandboxId: string;
  agentId: string;
  state: SandboxHandle['state'];
  vncTarget?: string | null;
  cdpTarget?: string | null;
}

export interface RemoteFileEntry {
  path: string;
  name: string;
  isDir: boolean;
  size: number;
  updatedAt?: string;
}

export interface RemoteFileContentResponse {
  path: string;
  bytes: Buffer;
  size: number;
}

export class RemotePolicyError extends Error {
  public readonly statusCode = 403;
  constructor(message: string) {
    super(message);
    this.name = 'RemotePolicyError';
  }
}

const CAPABILITIES: Record<RemoteRunnerKind, SandboxCapabilities> = {
  'remote-firecracker': {
    tier: 'tier3_remote_microvm',
    providerId: 'remote-firecracker',
    displayName: 'Remote Firecracker microVM Runner (Enterprise)',
    license: 'Apache-2.0',
    supportsDesktopVm: true,
    supportsOciImages: true,
    supportsWasmModules: false,
    requiresLocalVm: false,
    supportsNetworkAllowlist: true,
    supportsLiveExecStream: true,
  },
  'remote-podman': {
    tier: 'tier3_remote_microvm',
    providerId: 'remote-podman',
    displayName: 'Remote Podman Runner (Enterprise)',
    license: 'Apache-2.0',
    supportsDesktopVm: true,
    supportsOciImages: true,
    supportsWasmModules: false,
    requiresLocalVm: false,
    supportsNetworkAllowlist: true,
    supportsLiveExecStream: true,
  },
};

function assertSafeRelativeWorkspacePath(rawRelPath: string): string {
  if (!rawRelPath || rawRelPath.includes('\0')) {
    throw new RemotePolicyError(`Invalid workspace path: "${rawRelPath}"`);
  }
  const normalized = rawRelPath.replace(/\\/g, '/');
  if (path.isAbsolute(rawRelPath) || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw new RemotePolicyError(`Absolute path rejected for remote workspace sync: "${rawRelPath}"`);
  }
  const parts = normalized.split('/').filter(Boolean);
  if (parts.some((p) => p === '..')) {
    throw new RemotePolicyError(`Path traversal rejected for remote workspace sync: "${rawRelPath}"`);
  }
  return parts.join('/');
}

/**
 * Tier 3 Enterprise Remote Linux microVM / Remote Podman Sandbox Provider.
 *
 * Security invariants:
 * - Authenticates via host-only Vault Bearer token or mTLS client certificate.
 * - Rejects any endpoint outside enterprise `allowedRemoteEndpoints` before opening a socket.
 * - Clamps requested NetworkPolicy down to enterprise `maxNetworkPolicy`.
 * - Scrubs all host secrets from exec env and scrubs all returned stdout/stderr via SecretRedactor.
 * - Zero Vault secrets are ever mounted or transmitted in sandbox payloads.
 */
export class Tier3RemoteProvider implements SandboxProvider {
  public readonly capabilities: SandboxCapabilities;
  private readonly handles = new Map<string, SandboxHandle>();

  constructor(
    public readonly kind: RemoteRunnerKind,
    private readonly getPolicy: () => SandboxPolicySettings,
    private readonly vaultService?: VaultService,
    private readonly redactor?: SecretRedactor,
  ) {
    this.capabilities = CAPABILITIES[kind];
  }

  private scrub(text: string): string {
    return this.redactor ? this.redactor.redact(text) : text;
  }

  private resolveValidatedBaseUrl(policy: SandboxPolicySettings): string {
    const raw = policy.remoteRunnerUrl?.trim().replace(/\/+$/, '');
    if (!raw) {
      throw new Error('Tier 3 remote runner URL is not configured.');
    }
    if (!isRemoteEndpointAllowed(raw, policy.allowedRemoteEndpoints)) {
      throw new RemotePolicyError(
        `Remote runner endpoint "${raw}" is not permitted by enterprise allowedRemoteEndpoints policy.`,
      );
    }
    return raw;
  }

  private buildHeadersAndAgent(
    policy: SandboxPolicySettings,
    extraHeaders?: Record<string, string>,
  ): { headers: Record<string, string>; agent?: https.Agent } {
    const headers: Record<string, string> = { ...(extraHeaders ?? {}) };
    if (policy.remoteRunnerAuthMode === 'bearer') {
      const handle = policy.remoteRunnerVaultHandle?.trim();
      const token =
        (handle && this.vaultService ? this.vaultService.resolveInternalSecret(handle) : null) ??
        process.env.CC_REMOTE_SANDBOX_TOKEN?.trim() ??
        null;
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }

    let agent: https.Agent | undefined;
    if (policy.remoteRunnerAuthMode === 'mtls') {
      const opts: https.AgentOptions = { rejectUnauthorized: true };
      if (policy.remoteRunnerTlsCaPath?.trim() && fs.existsSync(policy.remoteRunnerTlsCaPath.trim())) {
        opts.ca = fs.readFileSync(policy.remoteRunnerTlsCaPath.trim());
      }
      if (policy.remoteRunnerTlsCertPath?.trim() && fs.existsSync(policy.remoteRunnerTlsCertPath.trim())) {
        opts.cert = fs.readFileSync(policy.remoteRunnerTlsCertPath.trim());
      }
      if (policy.remoteRunnerTlsKeyPath?.trim() && fs.existsSync(policy.remoteRunnerTlsKeyPath.trim())) {
        opts.key = fs.readFileSync(policy.remoteRunnerTlsKeyPath.trim());
      }
      agent = new https.Agent(opts);
    }
    return { headers, agent };
  }

  private async requestJson<T>(
    method: string,
    apiPath: string,
    body?: unknown,
    timeoutMs = 15_000,
    signal?: AbortSignal,
  ): Promise<{ status: number; data: T }> {
    const policy = this.getPolicy();
    const baseUrl = this.resolveValidatedBaseUrl(policy);
    const fullUrl = new URL(`${baseUrl}${apiPath}`);
    const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf-8') : undefined;
    const { headers, agent } = this.buildHeadersAndAgent(
      policy,
      payload
        ? {
            'Content-Type': 'application/json',
            'Content-Length': String(payload.length),
          }
        : undefined,
    );
    const transport = fullUrl.protocol === 'https:' ? https : http;

    return new Promise((resolve, reject) => {
      const req = transport.request(
        fullUrl,
        {
          method,
          headers,
          timeout: timeoutMs,
          agent: fullUrl.protocol === 'https:' ? agent : undefined,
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
                data = { message: raw };
              }
            }
            resolve({ status: res.statusCode ?? 0, data: data as T });
          });
        },
      );
      const onAbort = () => req.destroy(new Error('Remote sandbox request aborted.'));
      signal?.addEventListener('abort', onAbort, { once: true });
      req.on('close', () => signal?.removeEventListener('abort', onAbort));
      req.on('timeout', () => req.destroy(new Error(`Remote runner timeout (${method} ${apiPath})`)));
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  async checkHealth(): Promise<SandboxHealth> {
    const checkedAt = new Date().toISOString();
    const policy = this.getPolicy();
    if (policy.blockedProviders.includes(this.capabilities.providerId)) {
      return {
        providerId: this.capabilities.providerId,
        tier: 'tier3_remote_microvm',
        available: false,
        status: 'blocked_by_policy',
        version: null,
        endpoint: null,
        detail: 'Blocked by active sandbox policy.',
        canAutoStart: false,
        checkedAt,
      };
    }

    const rawUrl = policy.remoteRunnerUrl?.trim();
    if (!rawUrl) {
      return {
        providerId: this.capabilities.providerId,
        tier: 'tier3_remote_microvm',
        available: false,
        status: 'not_configured',
        version: null,
        endpoint: null,
        detail: 'Configure an enterprise Remote Runner URL (HTTPS/Bearer or mTLS) in Global Settings > Environments.',
        canAutoStart: false,
        checkedAt,
      };
    }

    if (!isRemoteEndpointAllowed(rawUrl, policy.allowedRemoteEndpoints)) {
      return {
        providerId: this.capabilities.providerId,
        tier: 'tier3_remote_microvm',
        available: false,
        status: 'blocked_by_policy',
        version: null,
        endpoint: rawUrl,
        detail: 'Endpoint rejected by enterprise allowedRemoteEndpoints policy.',
        canAutoStart: false,
        checkedAt,
      };
    }

    try {
      const res = await this.requestJson<RemoteHealthResponse & { error?: string }>('GET', '/v1/health', undefined, 5_000);
      if (res.status >= 200 && res.status < 300 && res.data?.ok) {
        return {
          providerId: this.capabilities.providerId,
          tier: 'tier3_remote_microvm',
          available: true,
          status: 'ready',
          version: res.data.version ?? null,
          endpoint: rawUrl,
          detail:
            this.kind === 'remote-firecracker'
              ? `Connected to Firecracker microVM runner (${res.data.kvmAvailable === false ? 'non-KVM dev mode' : 'KVM hardware-isolated'}).`
              : 'Connected to remote Podman runner.',
          canAutoStart: false,
          checkedAt,
          isolationDetails: [
            `Transport: ${policy.remoteRunnerAuthMode.toUpperCase()} -> ${rawUrl}`,
            `Network ceiling: ${policy.maxNetworkPolicy}`,
            'Host-only Vault boundary: zero credentials transmitted into remote sandboxes',
          ],
        };
      }
      return {
        providerId: this.capabilities.providerId,
        tier: 'tier3_remote_microvm',
        available: false,
        status: 'error',
        version: null,
        endpoint: rawUrl,
        detail: res.data?.error ?? `Remote runner returned HTTP ${res.status}.`,
        canAutoStart: false,
        checkedAt,
      };
    } catch (err) {
      return {
        providerId: this.capabilities.providerId,
        tier: 'tier3_remote_microvm',
        available: false,
        status: 'error',
        version: null,
        endpoint: rawUrl,
        detail: err instanceof Error ? err.message : String(err),
        canAutoStart: false,
        checkedAt,
      };
    }
  }

  async create(spec: SandboxCreateSpec): Promise<SandboxHandle> {
    const policy = this.getPolicy();
    const effectiveNet: NetworkPolicy = clampNetworkPolicy(spec.networkPolicy, policy.maxNetworkPolicy);
    const body = {
      agentId: spec.agentId,
      agentSlug: spec.agentSlug,
      workspaceAccess: spec.workspaceAccess,
      sharedAccess: spec.sharedAccess,
      networkPolicy: effectiveNet,
      limits: spec.limits,
      image: spec.image,
      desktopEnabled: Boolean(spec.desktopEnabled),
      runnerKind: this.kind,
    };
    const res = await this.requestJson<RemoteSandboxResponse & { error?: string }>('POST', '/v1/sandboxes', body, 20_000);
    if (res.status < 200 || res.status >= 300 || !res.data?.sandboxId) {
      throw new Error(`Remote sandbox create failed: ${res.data?.error ?? `HTTP ${res.status}`}`);
    }
    const handle: SandboxHandle = {
      sandboxId: res.data.sandboxId,
      agentId: spec.agentId,
      providerId: this.capabilities.providerId,
      tier: 'tier3_remote_microvm',
      state: res.data.state ?? 'created',
      vncTarget: res.data.vncTarget ?? null,
      cdpTarget: res.data.cdpTarget ?? null,
    };
    this.handles.set(handle.sandboxId, handle);
    return handle;
  }

  async start(sandboxId: string, signal?: AbortSignal): Promise<SandboxHandle> {
    const res = await this.requestJson<RemoteSandboxResponse & { error?: string }>(
      'POST',
      `/v1/sandboxes/${encodeURIComponent(sandboxId)}/start`,
      {},
      30_000,
      signal,
    );
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Remote sandbox start failed: ${res.data?.error ?? `HTTP ${res.status}`}`);
    }
    const handle: SandboxHandle = {
      sandboxId: res.data.sandboxId ?? sandboxId,
      agentId: res.data.agentId ?? this.handles.get(sandboxId)?.agentId ?? '',
      providerId: this.capabilities.providerId,
      tier: 'tier3_remote_microvm',
      state: res.data.state ?? 'running',
      vncTarget: res.data.vncTarget ?? null,
      cdpTarget: res.data.cdpTarget ?? null,
    };
    this.handles.set(sandboxId, handle);
    return handle;
  }

  async exec(req: SandboxExecRequest): Promise<SandboxExecResponse> {
    const startedAt = Date.now();
    const policy = this.getPolicy();
    const baseUrl = this.resolveValidatedBaseUrl(policy);
    const fullUrl = new URL(`${baseUrl}/v1/sandboxes/${encodeURIComponent(req.sandboxId)}/exec`);
    const effectiveNet = clampNetworkPolicy(
      req.networkPolicy ?? { mode: policy.defaultNetworkPolicy, hosts: [] },
      policy.maxNetworkPolicy,
    );
    // Strictly scrub env — host API keys, Vault passphrases, and secrets NEVER leave the host.
    const scrubbedEnv = buildScrubbedSandboxEnv({}, req.env, { networkPolicy: effectiveNet });
    const timeoutMs = Math.min(Math.max(req.timeoutMs ?? 60_000, 100), 300_000);
    const maxOutputBytes = req.maxOutputBytes ?? 128 * 1024;

    const payload = Buffer.from(
      JSON.stringify({
        command: req.command,
        cwd: req.cwd,
        env: scrubbedEnv,
        networkPolicy: effectiveNet,
        timeoutMs,
      }),
      'utf-8',
    );
    const { headers, agent } = this.buildHeadersAndAgent(policy, {
      'Content-Type': 'application/json',
      'Content-Length': String(payload.length),
      Accept: 'application/x-ndjson',
    });
    const transport = fullUrl.protocol === 'https:' ? https : http;

    let stdout = '';
    let stderr = '';
    let exitCode: number | null = null;
    let killed = false;
    let timedOut = false;

    await new Promise<void>((resolve, reject) => {
      let lineBuf = '';
      const reqHttp = transport.request(
        fullUrl,
        {
          method: 'POST',
          headers,
          agent: fullUrl.protocol === 'https:' ? agent : undefined,
        },
        (res) => {
          if ((res.statusCode ?? 0) >= 400) {
            const errChunks: Buffer[] = [];
            res.on('data', (c: Buffer) => errChunks.push(c));
            res.on('end', () => {
              reject(new Error(`Remote exec failed (HTTP ${res.statusCode}): ${Buffer.concat(errChunks).toString('utf-8')}`));
            });
            return;
          }
          res.on('data', (chunk: Buffer) => {
            lineBuf += chunk.toString('utf-8');
            let nlIdx: number;
            while ((nlIdx = lineBuf.indexOf('\n')) >= 0) {
              const line = lineBuf.slice(0, nlIdx).trim();
              lineBuf = lineBuf.slice(nlIdx + 1);
              if (!line) continue;
              try {
                const ev = JSON.parse(line) as { type?: string; data?: string; exitCode?: number | null; killed?: boolean };
                if (ev.type === 'stdout' && typeof ev.data === 'string') {
                  if (stdout.length < maxOutputBytes) stdout += ev.data.slice(0, maxOutputBytes - stdout.length);
                  req.onStdout?.(this.scrub(ev.data));
                } else if (ev.type === 'stderr' && typeof ev.data === 'string') {
                  if (stderr.length < maxOutputBytes) stderr += ev.data.slice(0, maxOutputBytes - stderr.length);
                  req.onStderr?.(this.scrub(ev.data));
                } else if (ev.type === 'exit') {
                  exitCode = typeof ev.exitCode === 'number' ? ev.exitCode : null;
                  if (ev.killed) killed = true;
                }
              } catch {
                // ignore malformed NDJSON fragment
              }
            }
          });
          res.on('end', () => resolve());
          res.on('error', () => resolve());
        },
      );

      const abortRemote = (isTimeout: boolean) => {
        if (killed) return;
        killed = true;
        if (isTimeout) timedOut = true;
        void this.killExec(req.sandboxId);
        reqHttp.destroy();
        resolve();
      };

      const onAbort = () => abortRemote(false);
      if (req.signal?.aborted) {
        abortRemote(false);
        return;
      }
      req.signal?.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => abortRemote(true), timeoutMs);
      timer.unref?.();

      reqHttp.on('close', () => {
        clearTimeout(timer);
        req.signal?.removeEventListener('abort', onAbort);
      });
      reqHttp.on('error', (err) => {
        clearTimeout(timer);
        req.signal?.removeEventListener('abort', onAbort);
        if (killed) resolve();
        else reject(err);
      });

      reqHttp.write(payload);
      reqHttp.end();
    });

    return {
      exitCode: killed ? null : exitCode ?? 0,
      stdout: this.scrub(stdout),
      stderr: this.scrub(stderr),
      killed,
      timedOut,
      durationMs: Date.now() - startedAt,
      isolationUsed: this.kind === 'remote-firecracker' ? 'remote-firecracker-microvm' : 'remote-podman-container',
    };
  }

  async killExec(sandboxId: string): Promise<boolean> {
    try {
      const res = await this.requestJson<{ killed?: boolean }>(
        'POST',
        `/v1/sandboxes/${encodeURIComponent(sandboxId)}/kill`,
        {},
        5_000,
      );
      return res.status >= 200 && res.status < 300;
    } catch {
      return false;
    }
  }

  async sleep(sandboxId: string): Promise<void> {
    await this.requestJson('POST', `/v1/sandboxes/${encodeURIComponent(sandboxId)}/sleep`, {}, 15_000);
    const h = this.handles.get(sandboxId);
    if (h) h.state = 'asleep';
  }

  async stop(sandboxId: string, timeoutSec = 8): Promise<void> {
    await this.requestJson(
      'POST',
      `/v1/sandboxes/${encodeURIComponent(sandboxId)}/stop`,
      { timeoutSec },
      (timeoutSec + 10) * 1000,
    );
    const h = this.handles.get(sandboxId);
    if (h) h.state = 'stopped';
  }

  async destroy(sandboxId: string): Promise<void> {
    await this.requestJson('DELETE', `/v1/sandboxes/${encodeURIComponent(sandboxId)}`, undefined, 15_000);
    this.handles.delete(sandboxId);
  }

  async stopAll(): Promise<number> {
    const policy = this.getPolicy();
    if (!policy.remoteRunnerUrl?.trim() || policy.blockedProviders.includes(this.capabilities.providerId)) {
      return 0;
    }
    try {
      const res = await this.requestJson<{ stopped?: number }>('POST', '/v1/sandboxes/stop-all', {}, 10_000);
      return res.status >= 200 && res.status < 300 ? Number(res.data?.stopped ?? 0) : 0;
    } catch {
      return 0;
    }
  }

  // ── Scoped Remote Workspace File Sync (Strict Traversal Guard) ────────────
  async listWorkspaceFiles(sandboxId: string): Promise<RemoteFileEntry[]> {
    const res = await this.requestJson<{ files?: RemoteFileEntry[]; error?: string }>(
      'GET',
      `/v1/sandboxes/${encodeURIComponent(sandboxId)}/files`,
      undefined,
      10_000,
    );
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Remote file list failed: ${res.data?.error ?? `HTTP ${res.status}`}`);
    }
    return res.data?.files ?? [];
  }

  async getWorkspaceFile(sandboxId: string, relPath: string): Promise<RemoteFileContentResponse> {
    const safePath = assertSafeRelativeWorkspacePath(relPath);
    const res = await this.requestJson<{ path?: string; dataBase64?: string; error?: string }>(
      'GET',
      `/v1/sandboxes/${encodeURIComponent(sandboxId)}/files/content?path=${encodeURIComponent(safePath)}`,
      undefined,
      15_000,
    );
    if (res.status < 200 || res.status >= 300 || typeof res.data?.dataBase64 !== 'string') {
      throw new Error(`Remote file read failed: ${res.data?.error ?? `HTTP ${res.status}`}`);
    }
    const bytes = Buffer.from(res.data.dataBase64, 'base64');
    return { path: safePath, bytes, size: bytes.length };
  }

  async putWorkspaceFile(sandboxId: string, relPath: string, bytes: Buffer): Promise<RemoteFileEntry> {
    const safePath = assertSafeRelativeWorkspacePath(relPath);
    const res = await this.requestJson<{ file?: RemoteFileEntry; error?: string }>(
      'PUT',
      `/v1/sandboxes/${encodeURIComponent(sandboxId)}/files/content`,
      { path: safePath, dataBase64: bytes.toString('base64') },
      20_000,
    );
    if (res.status < 200 || res.status >= 300 || !res.data?.file) {
      throw new Error(`Remote file write failed: ${res.data?.error ?? `HTTP ${res.status}`}`);
    }
    return res.data.file;
  }

  async deleteWorkspaceFile(sandboxId: string, relPath: string): Promise<boolean> {
    const safePath = assertSafeRelativeWorkspacePath(relPath);
    const res = await this.requestJson<{ deleted?: boolean }>(
      'DELETE',
      `/v1/sandboxes/${encodeURIComponent(sandboxId)}/files/content?path=${encodeURIComponent(safePath)}`,
      undefined,
      10_000,
    );
    return res.status >= 200 && res.status < 300 && Boolean(res.data?.deleted);
  }
}
