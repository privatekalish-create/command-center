import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CloudflareTunnelStatus,
  StartCloudflareTunnelInput,
  TunnelMode,
  TunnelState,
  UpdateCloudflareTunnelConfigInput,
} from '@command-center/shared';
import { persistCloudflareTunnelConfig, type DaemonConfig } from '../config/config.js';
import type { SecretRedactor } from '../vault/secretRedactor.js';
import type { VaultService } from '../vault/vaultService.js';

export const CLOUDFLARE_TUNNEL_VAULT_HANDLE = 'cc_cloudflare_tunnel_token';

const TRYCLOUDFLARE_URL_RE = /https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.trycloudflare\.com\b/i;
const NAMED_REGISTERED_RE = /registered tunnel connection|connection\s+[a-f0-9-]+\s+registered/i;
const SAFE_PUBLIC_HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const VERSION_RE = /cloudflared\s+version\s+([^\s]+)/i;

const BINARY_CACHE_TTL_MS = 15_000;
const QUICK_START_TIMEOUT_MS = 20_000;
const NAMED_READY_FALLBACK_MS = 2_500;
const STOP_FORCE_KILL_TIMEOUT_MS = 1_500;

export interface CloudflareTunnelControllerOptions {
  config: DaemonConfig;
  vaultService: VaultService;
  redactor: SecretRedactor;
  getLocalPort: () => number;
  /** Optional binary override (used for custom paths or integration tests). */
  binaryPath?: string;
  /** Optional prefix arguments prepended before `tunnel ...` (used for integration tests). */
  argsPrefix?: string[];
  /** Override quick-start wait timeout (ms) for tests. */
  quickStartTimeoutMs?: number;
  /** Override named-tunnel ready fallback delay (ms) for tests. */
  namedReadyFallbackMs?: number;
}

interface BinaryProbeResult {
  installed: boolean;
  binaryPath: string | null;
  version: string | null;
  checkedAt: number;
}

function makeHttpError(statusCode: number, message: string): Error & { statusCode: number } {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

export function getCloudflaredInstallHint(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    return 'winget install --id Cloudflare.cloudflared';
  }
  if (platform === 'darwin') {
    return 'brew install cloudflared';
  }
  return 'Install cloudflared from https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/';
}

/**
 * Normalizes and strictly validates a Named Tunnel public HTTPS hostname.
 * Accepts "cc.example.com" or "https://cc.example.com", rejects http://, IPs,
 * localhost, paths, query strings, credentials, and malformed hostnames.
 */
export function normalizeNamedTunnelHostname(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw makeHttpError(400, 'A public HTTPS hostname is required for Named Tunnel mode (for example https://cc.example.com).');
  }
  if (/^http:\/\//i.test(trimmed)) {
    throw makeHttpError(400, 'Named Tunnel hostname must use https:// (plain http:// is not allowed).');
  }
  const withScheme = /^https:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw makeHttpError(400, 'Invalid Named Tunnel hostname format. Use a valid domain such as https://cc.example.com.');
  }
  if (parsed.protocol !== 'https:') {
    throw makeHttpError(400, 'Named Tunnel hostname must use https://.');
  }
  if (parsed.username || parsed.password) {
    throw makeHttpError(400, 'Named Tunnel hostname must not contain credentials.');
  }
  if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
    throw makeHttpError(400, 'Named Tunnel hostname must be an origin only (no path, query, or fragment).');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    IPV4_RE.test(host) ||
    host.includes(':') ||
    !SAFE_PUBLIC_HOSTNAME_RE.test(host)
  ) {
    throw makeHttpError(400, 'Named Tunnel hostname must be a valid public domain name (for example https://cc.example.com).');
  }
  const portPart = parsed.port ? `:${parsed.port}` : '';
  return `https://${host}${portPart}`;
}

export function extractTryCloudflareUrl(chunk: string): string | null {
  const match = chunk.match(TRYCLOUDFLARE_URL_RE);
  return match ? match[0].toLowerCase() : null;
}

function validateTunnelToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw makeHttpError(400, 'Cloudflare Named Tunnel token cannot be empty.');
  }
  if (/[\r\n\s]/.test(trimmed)) {
    throw makeHttpError(400, 'Cloudflare Named Tunnel token must not contain whitespace or newlines.');
  }
  if (trimmed.length < 16) {
    throw makeHttpError(400, 'Cloudflare Named Tunnel token looks too short. Paste the full token from Cloudflare Zero Trust.');
  }
  return trimmed;
}

function execFileText(
  command: string,
  args: string[],
  timeoutMs = 3000,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    try {
      execFile(
        command,
        args,
        { timeout: timeoutMs, windowsHide: true, maxBuffer: 512 * 1024 },
        (err, stdout, stderr) => {
          resolve({
            ok: !err,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
          });
        },
      );
    } catch {
      resolve({ ok: false, stdout: '', stderr: '' });
    }
  });
}

function candidateWindowsPaths(): string[] {
  const out: string[] = [];
  const programFiles = process.env.ProgramFiles;
  const programFilesX86 = process.env['ProgramFiles(x86)'];
  const localAppData = process.env.LOCALAPPDATA;
  if (programFiles) {
    out.push(path.join(programFiles, 'cloudflared', 'cloudflared.exe'));
  }
  if (programFilesX86) {
    out.push(path.join(programFilesX86, 'cloudflared', 'cloudflared.exe'));
  }
  if (localAppData) {
    out.push(path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'));
  }
  return out;
}

export class CloudflareTunnelController {
  private readonly config: DaemonConfig;
  private readonly vaultService: VaultService;
  private readonly redactor: SecretRedactor;
  private readonly getLocalPort: () => number;
  private readonly binaryOverride?: string;
  private readonly argsPrefix: string[];
  private readonly quickStartTimeoutMs: number;
  private readonly namedReadyFallbackMs: number;

  private binaryCache: BinaryProbeResult | null = null;
  private child: ChildProcess | null = null;
  private state: TunnelState = 'stopped';
  private mode: TunnelMode | null = null;
  private publicUrl: string | null = null;
  private startedAt: string | null = null;
  private lastError: string | null = null;
  private intentionalStop = false;
  private activeSecretToScrub: string | null = null;

  constructor(options: CloudflareTunnelControllerOptions) {
    this.config = options.config;
    this.vaultService = options.vaultService;
    this.redactor = options.redactor;
    this.getLocalPort = options.getLocalPort;
    this.binaryOverride = options.binaryPath?.trim() || undefined;
    this.argsPrefix = options.argsPrefix ?? [];
    this.quickStartTimeoutMs = options.quickStartTimeoutMs ?? QUICK_START_TIMEOUT_MS;
    this.namedReadyFallbackMs = options.namedReadyFallbackMs ?? NAMED_READY_FALLBACK_MS;
  }

  private scrubText(raw: string): string {
    let out = this.redactor.redact(raw);
    if (this.activeSecretToScrub && out.includes(this.activeSecretToScrub)) {
      out = out.split(this.activeSecretToScrub).join('[REDACTED:TUNNEL_TOKEN]');
    }
    return out;
  }

  private async resolveBinaryPath(): Promise<string | null> {
    const explicit = this.binaryOverride ?? process.env.CC_CLOUDFLARED_PATH?.trim();
    if (explicit) {
      if (fs.existsSync(explicit)) return explicit;
      return null;
    }

    const locator = process.platform === 'win32' ? 'where.exe' : 'which';
    const locateRes = await execFileText(locator, ['cloudflared'], 2500);
    if (locateRes.ok) {
      const firstLine = locateRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0 && fs.existsSync(l));
      if (firstLine) return firstLine;
    }

    if (process.platform === 'win32') {
      for (const candidate of candidateWindowsPaths()) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }

    return null;
  }

  async detectBinary(forceRefresh = false): Promise<BinaryProbeResult> {
    const now = Date.now();
    if (!forceRefresh && this.binaryCache && now - this.binaryCache.checkedAt < BINARY_CACHE_TTL_MS) {
      return this.binaryCache;
    }

    const binPath = await this.resolveBinaryPath();
    if (!binPath) {
      this.binaryCache = {
        installed: false,
        binaryPath: null,
        version: null,
        checkedAt: now,
      };
      return this.binaryCache;
    }

    const verRes = await execFileText(binPath, [...this.argsPrefix, '--version'], 3000);
    const combined = `${verRes.stdout}\n${verRes.stderr}`;
    const match = combined.match(VERSION_RE);
    const version = match
      ? match[1]
      : verRes.ok
        ? combined.trim().split(/\r?\n/)[0]?.slice(0, 64) || null
        : null;

    this.binaryCache = {
      installed: true,
      binaryPath: binPath,
      version,
      checkedAt: now,
    };
    return this.binaryCache;
  }

  getActivePublicUrl(): string | null {
    if (!this.config.remoteAccess.enabled || !this.config.remoteAccess.bearerToken) {
      return null;
    }
    if (this.state !== 'running' || !this.publicUrl) {
      return null;
    }
    return this.publicUrl;
  }

  async getStatus(forceRefreshBinary = false): Promise<CloudflareTunnelStatus> {
    const probe = await this.detectBinary(forceRefreshBinary);
    return {
      installed: probe.installed,
      binaryPath: probe.binaryPath,
      version: probe.version,
      installHint: getCloudflaredInstallHint(),
      state: this.state,
      mode: this.mode,
      publicUrl: this.state === 'running' ? this.publicUrl : null,
      namedHostname: this.config.cloudflareTunnel.namedHostname,
      hasStoredToken: this.vaultService.hasEntry(CLOUDFLARE_TUNNEL_VAULT_HANDLE),
      startedAt: this.startedAt,
      lastError: this.lastError,
      remoteAuthEnabled: this.config.remoteAccess.enabled,
    };
  }

  async updateConfig(input: UpdateCloudflareTunnelConfigInput): Promise<CloudflareTunnelStatus> {
    if (input.hostname !== undefined) {
      if (input.hostname === null || input.hostname.trim() === '') {
        persistCloudflareTunnelConfig(this.config, { namedHostname: null });
      } else {
        const normalized = normalizeNamedTunnelHostname(input.hostname);
        persistCloudflareTunnelConfig(this.config, { namedHostname: normalized });
      }
    }

    if (input.token !== undefined) {
      if (input.token === null || input.token.trim() === '') {
        this.vaultService.deleteEntry(CLOUDFLARE_TUNNEL_VAULT_HANDLE);
      } else {
        const cleanToken = validateTunnelToken(input.token);
        this.vaultService.upsertProviderApiKey(
          CLOUDFLARE_TUNNEL_VAULT_HANDLE,
          'Cloudflare Tunnel Token',
          'cloudflare.com',
          cleanToken,
        );
      }
    }

    return await this.getStatus(false);
  }

  async start(input: StartCloudflareTunnelInput): Promise<CloudflareTunnelStatus> {
    // Hard fail-closed security invariant: never expose an unauthenticated daemon over a public tunnel
    if (!this.config.remoteAccess.enabled || !this.config.remoteAccess.bearerToken) {
      throw makeHttpError(
        400,
        'Remote Bearer Auth must be enabled before starting a Cloudflare Tunnel.',
      );
    }

    let namedHostname = this.config.cloudflareTunnel.namedHostname;
    let namedToken: string | null = null;

    if (input.mode === 'named') {
      if (typeof input.hostname === 'string' && input.hostname.trim().length > 0) {
        namedHostname = normalizeNamedTunnelHostname(input.hostname);
        persistCloudflareTunnelConfig(this.config, { namedHostname });
      }
      if (!namedHostname) {
        throw makeHttpError(
          400,
          'Configure a stable HTTPS hostname (for example https://cc.example.com) before starting a Named Tunnel.',
        );
      }

      if (typeof input.token === 'string' && input.token.trim().length > 0) {
        const cleanToken = validateTunnelToken(input.token);
        this.vaultService.upsertProviderApiKey(
          CLOUDFLARE_TUNNEL_VAULT_HANDLE,
          'Cloudflare Tunnel Token',
          'cloudflare.com',
          cleanToken,
        );
        namedToken = cleanToken;
      } else {
        namedToken = this.vaultService.resolveInternalSecret(CLOUDFLARE_TUNNEL_VAULT_HANDLE);
      }

      if (!namedToken) {
        throw makeHttpError(
          400,
          'A Cloudflare Named Tunnel token is required. Paste your tunnel token to store it encrypted in the host Vault.',
        );
      }
    }

    const probe = await this.detectBinary(!this.binaryCache?.installed);
    if (!probe.installed || !probe.binaryPath) {
      throw makeHttpError(
        400,
        `cloudflared is not installed on this host. Install it first (${getCloudflaredInstallHint()}) and retry.`,
      );
    }

    if (this.child || this.state === 'running' || this.state === 'starting') {
      await this.stop();
    }

    const localPort = this.getLocalPort();
    const spawnArgs =
      input.mode === 'quick'
        ? [...this.argsPrefix, 'tunnel', '--url', `http://127.0.0.1:${localPort}`]
        : [...this.argsPrefix, 'tunnel', 'run', '--token', namedToken!];

    this.state = 'starting';
    this.mode = input.mode;
    this.publicUrl = null;
    this.startedAt = null;
    this.lastError = null;
    this.intentionalStop = false;
    this.activeSecretToScrub = namedToken;

    const proc = spawn(probe.binaryPath, spawnArgs, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
    this.child = proc;

    const logTail: string[] = [];
    const appendTail = (rawChunk: string) => {
      const scrubbed = this.scrubText(rawChunk);
      const lines = scrubbed
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      for (const line of lines) {
        logTail.push(line);
        if (logTail.length > 12) logTail.shift();
      }
      return scrubbed;
    };

    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        let readyTimer: ReturnType<typeof setTimeout> | undefined;

        const finishOk = (url: string) => {
          if (settled) return;
          settled = true;
          if (readyTimer) clearTimeout(readyTimer);
          this.state = 'running';
          this.publicUrl = url;
          this.startedAt = new Date().toISOString();
          this.lastError = null;
          resolve();
        };

        const finishErr = (message: string) => {
          if (settled) return;
          settled = true;
          if (readyTimer) clearTimeout(readyTimer);
          const cleanMsg = this.scrubText(message);
          this.state = 'error';
          this.publicUrl = null;
          this.startedAt = null;
          this.lastError = cleanMsg;
          reject(makeHttpError(502, cleanMsg));
        };

        const handleOutput = (buf: Buffer) => {
          const text = appendTail(buf.toString('utf8'));
          if (settled) return;
          if (input.mode === 'quick') {
            const url = extractTryCloudflareUrl(text);
            if (url) {
              finishOk(url);
            }
          } else if (NAMED_REGISTERED_RE.test(text) && namedHostname) {
            finishOk(namedHostname);
          }
        };

        proc.stdout?.on('data', handleOutput);
        proc.stderr?.on('data', handleOutput);

        proc.once('error', (err) => {
          if (this.child === proc) this.child = null;
          finishErr(`Failed to launch cloudflared: ${err.message}`);
        });

        proc.once('exit', (code, signal) => {
          if (this.child === proc) {
            this.child = null;
            this.activeSecretToScrub = null;
          }
          if (!settled) {
            const detail = logTail.slice(-3).join(' | ');
            finishErr(
              `cloudflared exited before tunnel became ready (code=${code ?? 'null'}, signal=${signal ?? 'none'})${detail ? `: ${detail}` : ''}`,
            );
            return;
          }
          if (!this.intentionalStop) {
            const detail = logTail.slice(-2).join(' | ');
            this.state = 'error';
            this.publicUrl = null;
            this.startedAt = null;
            this.lastError = this.scrubText(
              `cloudflared exited unexpectedly (code=${code ?? 'null'})${detail ? `: ${detail}` : ''}`,
            );
          }
        });

        if (input.mode === 'quick') {
          readyTimer = setTimeout(() => {
            const detail = logTail.slice(-2).join(' | ');
            finishErr(
              `Timed out waiting for cloudflared Quick Tunnel URL${detail ? `: ${detail}` : ''}`,
            );
          }, this.quickStartTimeoutMs);
          readyTimer.unref?.();
        } else {
          readyTimer = setTimeout(() => {
            if (!settled && proc.exitCode === null && !proc.killed && namedHostname) {
              finishOk(namedHostname);
            }
          }, this.namedReadyFallbackMs);
          readyTimer.unref?.();
        }
      });
    } catch (err) {
      // Ensure failed startup process is terminated and not orphaned
      await this.terminateProcess(proc);
      if (this.child === proc) {
        this.child = null;
        this.activeSecretToScrub = null;
      }
      throw err;
    }

    return await this.getStatus(false);
  }

  private async terminateProcess(proc: ChildProcess | null): Promise<void> {
    if (!proc || proc.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(forceTimer);
        clearTimeout(hardTimer);
        resolve();
      };

      proc.once('exit', finish);
      proc.once('close', finish);

      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore if already dead
      }

      const forceTimer = setTimeout(() => {
        if (done || proc.exitCode !== null) {
          finish();
          return;
        }
        if (process.platform === 'win32' && proc.pid) {
          execFile(
            'taskkill.exe',
            ['/PID', String(proc.pid), '/T', '/F'],
            { timeout: 2000, windowsHide: true },
            () => finish(),
          );
        } else {
          try {
            proc.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }, STOP_FORCE_KILL_TIMEOUT_MS);
      forceTimer.unref?.();

      const hardTimer = setTimeout(finish, STOP_FORCE_KILL_TIMEOUT_MS + 1500);
      hardTimer.unref?.();
    });
  }

  async stop(): Promise<CloudflareTunnelStatus> {
    const proc = this.child;
    this.intentionalStop = true;
    this.child = null;
    this.state = 'stopped';
    this.mode = null;
    this.publicUrl = null;
    this.startedAt = null;
    this.lastError = null;
    this.activeSecretToScrub = null;
    await this.terminateProcess(proc);
    return await this.getStatus(false);
  }

  async dispose(): Promise<void> {
    const proc = this.child;
    this.intentionalStop = true;
    this.child = null;
    this.state = 'stopped';
    this.mode = null;
    this.publicUrl = null;
    this.startedAt = null;
    this.activeSecretToScrub = null;
    await this.terminateProcess(proc);
  }
}
