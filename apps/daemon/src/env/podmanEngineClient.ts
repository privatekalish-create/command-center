import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OciHttpEngineClient, type OciOfflineDiagnostic } from './ociTransport.js';

let cachedPodmanInstalled: { value: boolean; at: number } | null = null;
let cachedPodmanBinary: { value: string | null; at: number } | null = null;
let cachedPodmanEndpoint: { value: string; at: number } | null = null;
const CACHE_TTL_MS = 3_000;

export function resolvePodmanBinary(forceRefresh = false): string | null {
  const now = Date.now();
  if (!forceRefresh && cachedPodmanBinary && now - cachedPodmanBinary.at < CACHE_TTL_MS) {
    return cachedPodmanBinary.value;
  }

  const candidates: string[] = ['podman'];
  if (process.platform === 'win32') {
    candidates.push('C:\\Program Files\\RedHat\\Podman\\podman.exe');
    if (process.env.LOCALAPPDATA) {
      candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'RedHat', 'Podman', 'podman.exe'));
    }
  }

  for (const bin of candidates) {
    if (bin !== 'podman' && !fs.existsSync(bin)) continue;
    try {
      const res = spawnSync(bin, ['--version'], {
        encoding: 'utf-8',
        timeout: 2_500,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      if (res.status === 0) {
        cachedPodmanBinary = { value: bin, at: now };
        cachedPodmanInstalled = { value: true, at: now };
        return bin;
      }
    } catch {
      // try next candidate
    }
  }

  cachedPodmanBinary = { value: null, at: now };
  cachedPodmanInstalled = { value: false, at: now };
  return null;
}

export function isPodmanCliInstalled(forceRefresh = false): boolean {
  const now = Date.now();
  if (!forceRefresh && cachedPodmanInstalled && now - cachedPodmanInstalled.at < CACHE_TTL_MS) {
    return cachedPodmanInstalled.value;
  }
  return resolvePodmanBinary(forceRefresh) !== null;
}

export function resolveDefaultPodmanEndpoint(forceRefresh = false): string {
  if (process.env.CC_PODMAN_SOCKET && process.env.CC_PODMAN_SOCKET.trim()) {
    return process.env.CC_PODMAN_SOCKET.trim();
  }
  const now = Date.now();
  if (!forceRefresh && cachedPodmanEndpoint && now - cachedPodmanEndpoint.at < CACHE_TTL_MS) {
    return cachedPodmanEndpoint.value;
  }

  let resolved: string;
  const bin = resolvePodmanBinary(forceRefresh);
  if (process.platform === 'win32') {
    resolved = '//./pipe/podman-machine-default';
    if (bin) {
      try {
        const res = spawnSync(
          bin,
          ['machine', 'inspect', '--format', '{{.ConnectionInfo.PodmanPipe.Path}}'],
          { encoding: 'utf-8', timeout: 2_500, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
        );
        const line = (res.stdout || '').trim().split(/\r?\n/)[0]?.trim();
        if (res.status === 0 && line) resolved = line;
      } catch {
        // use default pipe path
      }
    }
  } else if (process.platform === 'darwin') {
    resolved = path.join(os.homedir(), '.local', 'share', 'containers', 'podman', 'machine', 'podman.sock');
    if (bin) {
      try {
        const res = spawnSync(
          bin,
          ['machine', 'inspect', '--format', '{{.ConnectionInfo.PodmanSocket.Path}}'],
          { encoding: 'utf-8', timeout: 2_500, stdio: ['ignore', 'pipe', 'ignore'] },
        );
        const line = (res.stdout || '').trim().split(/\r?\n/)[0]?.trim();
        if (res.status === 0 && line) resolved = line;
      } catch {
        // use fallback socket
      }
    }
  } else {
    const xdg = process.env.XDG_RUNTIME_DIR;
    const candidates = [
      xdg ? path.join(xdg, 'podman', 'podman.sock') : null,
      '/run/podman/podman.sock',
      '/var/run/podman/podman.sock',
    ].filter((p): p is string => Boolean(p));
    resolved = candidates.find((p) => fs.existsSync(p)) ?? candidates[0] ?? '/run/podman/podman.sock';
  }

  cachedPodmanEndpoint = { value: resolved, at: now };
  return resolved;
}

export interface PodmanMachineSummary {
  name: string;
  running: boolean;
  isDefault: boolean;
}

export interface PodmanCommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export interface PodmanRecoveryDeps {
  platform?: NodeJS.Platform;
  resolveBinary?: (forceRefresh?: boolean) => string | null;
  runCommand?: (bin: string, args: string[], timeoutMs: number) => Promise<PodmanCommandResult>;
  isWinSshProxyRunning?: () => boolean;
  fileExists?: (filePath: string) => boolean;
  unlinkFile?: (filePath: string) => void;
  refreshEndpoint?: () => void;
  tmpdir?: () => string;
}

/**
 * Guardrail so stale-socket cleanup can NEVER delete files outside a temp/podman directory.
 */
export function isSafePodmanSocketFile(filePath: string, tmpdirPath: string = os.tmpdir()): boolean {
  const raw = filePath.trim();
  if (!raw || raw.includes('\0')) return false;
  const normalized = path.normalize(raw).toLowerCase();
  if (!normalized.endsWith('.sock')) return false;
  const normTmp = path.normalize(tmpdirPath).toLowerCase();
  const inTmp = normalized.startsWith(normTmp + path.sep) || normalized === normTmp;
  const inPodmanDir = normalized.includes(`${path.sep}podman${path.sep}`);
  return inPodmanDir || (inTmp && path.basename(normalized).includes('podman'));
}

export function parsePodmanMachineListJson(stdout: string): PodmanMachineSummary[] {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(parsed)) return [];
    const results: PodmanMachineSummary[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const rawName = typeof rec.Name === 'string' ? rec.Name : typeof rec.name === 'string' ? rec.name : '';
      const name = rawName.replace(/\*$/, '').trim();
      if (!name) continue;
      results.push({
        name,
        running: Boolean(rec.Running ?? rec.running),
        isDefault: Boolean(rec.Default ?? rec.default ?? rawName.endsWith('*')),
      });
    }
    return results;
  } catch {
    return [];
  }
}

export async function runPodmanCommandCapture(
  bin: string,
  args: string[],
  timeoutMs: number,
): Promise<PodmanCommandResult> {
  return new Promise<PodmanCommandResult>((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (res: PodmanCommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      });
    } catch (err) {
      resolve({ status: null, stdout: '', stderr: '', error: err instanceof Error ? err.message : String(err) });
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore
      }
      finish({ status: null, stdout, stderr, error: `Command timed out after ${Math.round(timeoutMs / 1000)}s` });
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => {
      if (stdout.length < 32_768) stdout += chunk.toString('utf-8');
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 32_768) stderr += chunk.toString('utf-8');
    });
    child.on('error', (err) => {
      finish({ status: null, stdout, stderr, error: err.message });
    });
    child.on('close', (code) => {
      finish({ status: code, stdout, stderr });
    });
  });
}

function defaultIsWinSshProxyRunning(): boolean {
  if (process.platform !== 'win32') return false;
  try {
    const res = spawnSync('tasklist', ['/FI', 'IMAGENAME eq win-sshproxy.exe', '/FO', 'CSV', '/NH'], {
      encoding: 'utf-8',
      timeout: 3_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return (res.stdout || '').toLowerCase().includes('win-sshproxy.exe');
  } catch {
    return false;
  }
}

function formatPodmanCmdError(res: PodmanCommandResult): string {
  const detail = [res.stderr.trim(), res.stdout.trim(), res.error?.trim()].filter(Boolean).join(' | ');
  return detail ? detail.slice(0, 500) : `exit code ${res.status ?? 'unknown'}`;
}

/**
 * Checks whether a file or Windows AF_UNIX socket reparse point exists.
 * On Windows, `fs.existsSync()` / `statSync()` return false/EACCES on stale
 * `IO_REPARSE_TAG_AF_UNIX` reparse points even though the directory entry is present
 * and `win-sshproxy.exe` fails to bind with WSAEADDRINUSE.
 */
export function defaultSocketOrFileExists(filePath: string): boolean {
  if (!filePath) return false;
  try {
    if (fs.existsSync(filePath)) return true;
  } catch {
    // fall through
  }
  try {
    fs.accessSync(filePath, fs.constants.F_OK);
    return true;
  } catch {
    // fall through
  }
  try {
    const dir = path.dirname(filePath);
    const base = path.basename(filePath);
    const entries = fs.readdirSync(dir);
    if (process.platform === 'win32') {
      const lower = base.toLowerCase();
      return entries.some((e) => e.toLowerCase() === lower);
    }
    return entries.includes(base);
  } catch {
    return false;
  }
}

export function defaultUnlinkFile(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'EPERM' || code === 'EACCES') {
      fs.rmSync(filePath, { force: true });
      return;
    }
    throw err;
  }
}

/**
 * Primary Tier 2 Local OCI Engine client powered by rootless Podman (Apache-2.0).
 * Requires NO commercial container runtime installation or seat license.
 */
export class PodmanEngineClient extends OciHttpEngineClient {
  private readonly recoveryDeps: Required<PodmanRecoveryDeps>;

  constructor(endpoint?: string, recoveryDeps?: PodmanRecoveryDeps) {
    super({
      engineKind: 'oci-podman',
      displayName: 'Podman',
      endpoint: endpoint ?? resolveDefaultPodmanEndpoint(),
      cliBinary: 'podman',
      defaultUsernsMode: 'keep-id:uid=1000,gid=1000',
      tryLocalhostImagePrefix: true,
    });
    this.recoveryDeps = {
      platform: recoveryDeps?.platform ?? process.platform,
      resolveBinary: recoveryDeps?.resolveBinary ?? ((force) => resolvePodmanBinary(force)),
      runCommand: recoveryDeps?.runCommand ?? runPodmanCommandCapture,
      isWinSshProxyRunning: recoveryDeps?.isWinSshProxyRunning ?? defaultIsWinSshProxyRunning,
      fileExists: recoveryDeps?.fileExists ?? defaultSocketOrFileExists,
      unlinkFile: recoveryDeps?.unlinkFile ?? defaultUnlinkFile,
      refreshEndpoint: recoveryDeps?.refreshEndpoint ?? (() => {
        cachedPodmanEndpoint = null;
      }),
      tmpdir: recoveryDeps?.tmpdir ?? (() => os.tmpdir()),
    };
  }

  isInstalled(): boolean {
    return this.recoveryDeps.resolveBinary() !== null || this.recoveryDeps.fileExists(this.endpoint);
  }

  private async inspectMachines(bin: string): Promise<PodmanMachineSummary[]> {
    const res = await this.recoveryDeps.runCommand(bin, ['machine', 'list', '--format', 'json'], 5_000);
    if (res.status !== 0) return [];
    return parsePodmanMachineListJson(res.stdout);
  }

  private async inspectSocketPath(bin: string, machineName: string): Promise<string | null> {
    const res = await this.recoveryDeps.runCommand(
      bin,
      ['machine', 'inspect', machineName, '--format', '{{.ConnectionInfo.PodmanSocket.Path}}'],
      4_000,
    );
    const line = (res.stdout || '').trim().split(/\r?\n/)[0]?.trim();
    if (res.status === 0 && line) return line;
    if (this.recoveryDeps.platform === 'win32') {
      return path.join(this.recoveryDeps.tmpdir(), 'podman', `${machineName}-api.sock`);
    }
    return null;
  }

  private tryCleanupStaleSocket(socketPath: string | null): boolean {
    if (!socketPath) return false;
    if (!isSafePodmanSocketFile(socketPath, this.recoveryDeps.tmpdir())) return false;
    if (this.recoveryDeps.isWinSshProxyRunning()) return false;
    if (!this.recoveryDeps.fileExists(socketPath)) return false;
    try {
      this.recoveryDeps.unlinkFile(socketPath);
      return true;
    } catch {
      return false;
    }
  }

  async diagnoseOffline(): Promise<OciOfflineDiagnostic | null> {
    if (this.recoveryDeps.platform !== 'win32') return null;
    const bin = this.recoveryDeps.resolveBinary();
    if (!bin) return null;

    const machines = await this.inspectMachines(bin);
    const target = machines.find((m) => m.isDefault) ?? machines[0];
    if (!target || !target.running) return null;

    const proxyRunning = this.recoveryDeps.isWinSshProxyRunning();
    const socketPath = await this.inspectSocketPath(bin, target.name);
    const hasStaleSocket =
      Boolean(socketPath) &&
      !proxyRunning &&
      isSafePodmanSocketFile(socketPath!, this.recoveryDeps.tmpdir()) &&
      this.recoveryDeps.fileExists(socketPath!);

    return {
      splitBrain: true,
      machineRunning: true,
      proxyRunning,
      staleSocketPath: hasStaleSocket ? socketPath : null,
      message:
        `Podman VM "${target.name}" is running, but Windows API pipe ${this.endpoint} is offline ` +
        `(${proxyRunning ? 'win-sshproxy is not serving the pipe' : 'win-sshproxy exited'})` +
        `${hasStaleSocket ? ` — stale socket detected at ${socketPath}` : ''}. ` +
        `Call desktop_start_engine or click Start Engine in Global Settings > Environments to recover automatically.`,
    };
  }

  async startEngine(): Promise<{ started: boolean; error?: string }> {
    const bin = this.recoveryDeps.resolveBinary(true);
    if (!bin) {
      return {
        started: false,
        error:
          this.recoveryDeps.platform === 'win32'
            ? "Podman is not installed. Install Podman (Apache 2.0): 'winget install -e --id RedHat.Podman'."
            : 'Podman is not installed. Install Podman (Apache 2.0) via your package manager.',
      };
    }

    if (this.recoveryDeps.platform === 'win32' || this.recoveryDeps.platform === 'darwin') {
      try {
        const machines = await this.inspectMachines(bin);
        if (machines.length === 0) {
          return {
            started: false,
            error: "No Podman machine initialized yet. Run 'podman machine init' then 'podman machine start'.",
          };
        }
        const target = machines.find((m) => m.isDefault) ?? machines[0];
        const isWin = this.recoveryDeps.platform === 'win32';
        const socketPath = isWin ? await this.inspectSocketPath(bin, target.name) : null;

        const stopAndClean = async (): Promise<void> => {
          await this.recoveryDeps.runCommand(bin, ['machine', 'stop', target.name], 20_000);
          if (isWin) {
            this.tryCleanupStaleSocket(socketPath);
          }
        };

        // Self-heal split-brain on Windows: VM reports Running: true while API pipe is offline
        if (isWin && target.running) {
          await stopAndClean();
        } else if (isWin) {
          this.tryCleanupStaleSocket(socketPath);
        }

        let startRes = await this.recoveryDeps.runCommand(bin, ['machine', 'start', target.name], 45_000);
        if (
          startRes.status !== 0 &&
          /already running|already started|WSAEADDRINUSE|Only one usage of each socket address|error listening on socket/i.test(
            `${startRes.stderr}\n${startRes.stdout}`,
          )
        ) {
          await stopAndClean();
          startRes = await this.recoveryDeps.runCommand(bin, ['machine', 'start', target.name], 45_000);
        }

        if (startRes.status !== 0) {
          return {
            started: false,
            error: `Podman (${target.name}) failed to start: ${formatPodmanCmdError(startRes)}`,
          };
        }

        this.recoveryDeps.refreshEndpoint();
        return { started: true };
      } catch (err) {
        return { started: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    // Linux rootless Podman socket activation
    try {
      const systemctl = spawnSync('systemctl', ['--user', 'start', 'podman.socket'], {
        encoding: 'utf-8',
        timeout: 5_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (systemctl.status === 0) {
        return { started: true };
      }
      const child = spawn(bin, ['system', 'service', '--time=0', `unix://${this.endpoint}`], {
        detached: true,
        stdio: 'ignore',
        shell: false,
      });
      child.unref();
      return { started: true };
    } catch (err) {
      return { started: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
