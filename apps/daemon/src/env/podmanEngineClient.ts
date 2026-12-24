import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OciHttpEngineClient } from './ociTransport.js';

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

/**
 * Primary Tier 2 Local OCI Engine client powered by rootless Podman (Apache-2.0).
 * Requires NO commercial container runtime installation or seat license.
 */
export class PodmanEngineClient extends OciHttpEngineClient {
  constructor(endpoint?: string) {
    super({
      engineKind: 'oci-podman',
      displayName: 'Podman',
      endpoint: endpoint ?? resolveDefaultPodmanEndpoint(),
      cliBinary: 'podman',
      defaultUsernsMode: process.platform === 'linux' ? 'keep-id' : undefined,
      tryLocalhostImagePrefix: true,
    });
  }

  isInstalled(): boolean {
    return isPodmanCliInstalled() || fs.existsSync(this.endpoint);
  }

  async startEngine(): Promise<{ started: boolean; error?: string }> {
    const bin = resolvePodmanBinary(true);
    if (!bin) {
      return {
        started: false,
        error:
          process.platform === 'win32'
            ? "Podman is not installed. Install Podman (Apache 2.0): 'winget install -e --id RedHat.Podman'."
            : 'Podman is not installed. Install Podman (Apache 2.0) via your package manager.',
      };
    }

    if (process.platform === 'win32' || process.platform === 'darwin') {
      try {
        const inspect = spawnSync(bin, ['machine', 'list', '--format', '{{.Name}}'], {
          encoding: 'utf-8',
          timeout: 4_000,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const machines = (inspect.stdout || '')
          .trim()
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (machines.length === 0) {
          return {
            started: false,
            error: "No Podman machine initialized yet. Run 'podman machine init' then 'podman machine start'.",
          };
        }
        const child = spawn(bin, ['machine', 'start'], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          shell: false,
        });
        child.unref();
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
