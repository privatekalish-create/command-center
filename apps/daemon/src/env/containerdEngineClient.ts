import { execFile, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { killProcessTree } from '../providers/processUtils.js';
import type {
  CreateOciContainerOptions,
  OciContainerInspect,
  OciContainerSummary,
  OciEngineTransport,
  OciExecOptions,
  OciExecResult,
  OciImageInfo,
  WslStatusInfo,
} from './ociTransport.js';

const execFileAsync = promisify(execFile);

export function isNerdctlInstalled(): boolean {
  try {
    const res = spawnSync('nerdctl', ['--version'], {
      encoding: 'utf-8',
      timeout: 2_500,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return res.status === 0;
  } catch {
    return false;
  }
}

/**
 * Optional Tier 2 containerd engine client backed by `nerdctl` (Apache-2.0).
 */
export class ContainerdEngineClient implements OciEngineTransport {
  public readonly engineKind = 'oci-containerd' as const;
  public readonly displayName = 'containerd (nerdctl)';
  public readonly endpoint: string;

  constructor(endpoint?: string) {
    this.endpoint =
      endpoint ??
      (process.platform === 'win32'
        ? '//./pipe/containerd-containerd'
        : '/run/containerd/containerd.sock');
  }

  isInstalled(): boolean {
    return isNerdctlInstalled() || (process.platform !== 'win32' && fs.existsSync(this.endpoint));
  }

  async ping(): Promise<boolean> {
    if (!isNerdctlInstalled()) return false;
    try {
      await execFileAsync('nerdctl', ['info'], { timeout: 3_500, windowsHide: true });
      return true;
    } catch {
      return false;
    }
  }

  startEngine(): { started: boolean; error?: string } {
    return {
      started: false,
      error: 'Start the containerd service on your host (e.g. sudo systemctl start containerd).',
    };
  }

  async getVersion(): Promise<{ version: string; apiVersion: string } | null> {
    if (!isNerdctlInstalled()) return null;
    try {
      const { stdout } = await execFileAsync('nerdctl', ['version', '--format', 'json'], {
        timeout: 3_500,
        windowsHide: true,
      });
      const parsed = JSON.parse(stdout) as { Client?: { Version?: string }; Server?: { Components?: Array<{ Version?: string }> } };
      return {
        version: parsed.Client?.Version ?? 'unknown',
        apiVersion: 'nerdctl',
      };
    } catch {
      return null;
    }
  }

  async inspectImage(imageName: string): Promise<OciImageInfo | null> {
    try {
      const { stdout } = await execFileAsync('nerdctl', ['image', 'inspect', imageName], {
        timeout: 5_000,
        windowsHide: true,
      });
      const arr = JSON.parse(stdout) as Array<{ Id?: string; RepoTags?: string[]; Created?: string; Size?: number }>;
      const first = arr[0];
      if (!first) return null;
      return {
        id: String(first.Id ?? ''),
        repoTags: Array.isArray(first.RepoTags) ? first.RepoTags : [],
        created: String(first.Created ?? ''),
        size: Number(first.Size ?? 0),
      };
    } catch {
      return null;
    }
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
      const child = spawn('nerdctl', args, {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let aborted = false;
      const onAbort = () => {
        aborted = true;
        killProcessTree(child);
      };
      params.signal?.addEventListener('abort', onAbort, { once: true });
      const push = (chunk: Buffer) => {
        for (const line of chunk.toString('utf-8').split(/\r?\n/)) {
          if (line.trim()) params.onLog(line);
        }
      };
      child.stdout.on('data', push);
      child.stderr.on('data', push);
      child.once('error', (err) => {
        params.signal?.removeEventListener('abort', onAbort);
        resolve({ exitCode: 1, error: err.message });
      });
      child.once('close', (code) => {
        params.signal?.removeEventListener('abort', onAbort);
        resolve({
          exitCode: code ?? (aborted ? 130 : 1),
          error: code === 0 ? undefined : aborted ? 'Build cancelled' : `nerdctl build exited with code ${code}`,
        });
      });
    });
  }

  async listContainers(filters?: { label?: string[] }): Promise<OciContainerSummary[]> {
    const args = ['ps', '-a', '--format', 'json'];
    for (const lbl of filters?.label ?? []) {
      args.push('--filter', `label=${lbl}`);
    }
    try {
      const { stdout } = await execFileAsync('nerdctl', args, { timeout: 5_000, windowsHide: true });
      const lines = stdout
        .trim()
        .split(/\r?\n/)
        .filter(Boolean);
      return lines.map((line) => {
        const c = JSON.parse(line) as { ID?: string; Names?: string; Image?: string; Status?: string; Labels?: string };
        const labels: Record<string, string> = {};
        for (const pair of (c.Labels ?? '').split(',').filter(Boolean)) {
          const idx = pair.indexOf('=');
          if (idx > 0) labels[pair.slice(0, idx)] = pair.slice(idx + 1);
        }
        return {
          id: c.ID ?? '',
          names: c.Names ? [c.Names] : [],
          image: c.Image ?? '',
          state: (c.Status ?? '').toLowerCase().includes('up') ? 'running' : 'exited',
          status: c.Status ?? '',
          labels,
        };
      });
    } catch {
      return [];
    }
  }

  async inspectContainer(idOrName: string): Promise<OciContainerInspect | null> {
    try {
      const { stdout } = await execFileAsync('nerdctl', ['inspect', idOrName], {
        timeout: 5_000,
        windowsHide: true,
      });
      const arr = JSON.parse(stdout) as Array<{
        Id: string;
        Name: string;
        Image?: string;
        State?: { Status?: string; Running?: boolean; StartedAt?: string; FinishedAt?: string; ExitCode?: number };
        NetworkSettings?: { Ports?: Record<string, Array<{ HostIp: string; HostPort: string }> | null> };
        Mounts?: Array<{ Source: string; Destination: string; RW: boolean }>;
        Config?: { Env?: string[] };
        HostConfig?: { Memory?: number; NanoCpus?: number; PidsLimit?: number; CapDrop?: string[]; SecurityOpt?: string[] };
      }>;
      const d = arr[0];
      if (!d) return null;
      const ports: Record<string, Array<{ hostIp: string; hostPort: string }>> = {};
      for (const [k, list] of Object.entries(d.NetworkSettings?.Ports ?? {})) {
        ports[k] = (list ?? []).map((p) => ({ hostIp: p.HostIp, hostPort: p.HostPort }));
      }
      return {
        id: d.Id,
        name: (d.Name ?? '').replace(/^\//, ''),
        imageId: d.Image,
        state: {
          status: d.State?.Status ?? 'unknown',
          running: Boolean(d.State?.Running),
          startedAt: d.State?.StartedAt ?? null,
          finishedAt: d.State?.FinishedAt ?? null,
          exitCode: typeof d.State?.ExitCode === 'number' ? d.State.ExitCode : null,
        },
        ports,
        mounts: (d.Mounts ?? []).map((m) => ({ source: m.Source, destination: m.Destination, rw: Boolean(m.RW) })),
        env: d.Config?.Env ?? [],
        hostConfig: {
          memory: Number(d.HostConfig?.Memory ?? 0),
          nanoCpus: Number(d.HostConfig?.NanoCpus ?? 0),
          pidsLimit: Number(d.HostConfig?.PidsLimit ?? 0),
          capDrop: d.HostConfig?.CapDrop ?? [],
          securityOpt: d.HostConfig?.SecurityOpt ?? [],
        },
      };
    } catch {
      return null;
    }
  }

  async createContainer(opts: CreateOciContainerOptions): Promise<{ id: string }> {
    const args: string[] = [
      'create',
      '--name', opts.name,
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges:true',
      '--memory', `${Math.max(128, Math.round(opts.memoryBytes / (1024 * 1024)))}m`,
      '--cpus', `${Math.max(0.5, opts.nanoCpus / 1e9)}`,
      '--pids-limit', `${opts.pidsLimit}`,
      '--shm-size=512m',
      '-p', '127.0.0.1::6901',
      '-p', '127.0.0.1::9222',
      '-e', `SCREEN_WIDTH=${opts.screenWidth}`,
      '-e', `SCREEN_HEIGHT=${opts.screenHeight}`,
      '-e', 'DISPLAY=:1',
    ];
    if (opts.networkMode) args.push('--network', opts.networkMode);
    for (const [k, v] of Object.entries(opts.labels)) {
      args.push('--label', `${k}=${v}`);
    }
    for (const e of opts.env) args.push('-e', e);
    for (const b of opts.binds) args.push('-v', b);
    args.push(opts.image);
    const { stdout } = await execFileAsync('nerdctl', args, { timeout: 20_000, windowsHide: true });
    const id = stdout.trim();
    if (!id) throw new Error('nerdctl create returned empty container ID');
    return { id };
  }

  async startContainer(id: string): Promise<void> {
    await execFileAsync('nerdctl', ['start', id], { timeout: 20_000, windowsHide: true });
  }

  async stopContainer(id: string, timeoutSec = 8): Promise<void> {
    try {
      await execFileAsync('nerdctl', ['stop', '-t', `${timeoutSec}`, id], {
        timeout: (timeoutSec + 10) * 1000,
        windowsHide: true,
      });
    } catch {
      // ignore missing
    }
  }

  async removeContainer(id: string, force = true): Promise<void> {
    const args = ['rm'];
    if (force) args.push('-f');
    args.push(id);
    try {
      await execFileAsync('nerdctl', args, { timeout: 15_000, windowsHide: true });
    } catch {
      // ignore missing
    }
  }

  async execCommand(containerId: string, opts: OciExecOptions): Promise<OciExecResult> {
    const maxBytes = opts.maxOutputBytes ?? 128 * 1024;
    const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? 60_000, 1_000), 300_000);
    const args = ['exec', '-u', opts.user ?? 'agent', '-w', opts.cwd ?? '/home/agent'];
    for (const e of opts.env ?? []) args.push('-e', e);
    args.push(containerId, ...opts.cmd);

    let stdout = '';
    let stderr = '';
    let killed = false;
    const child = spawn('nerdctl', args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true });
    const onKill = () => {
      if (!killed) {
        killed = true;
        killProcessTree(child);
      }
    };
    opts.signal?.addEventListener('abort', onKill, { once: true });
    const timer = setTimeout(onKill, timeoutMs);
    timer.unref?.();

    child.stdout.on('data', (chunk: Buffer) => {
      const txt = chunk.toString('utf-8');
      if (stdout.length < maxBytes) stdout += txt.slice(0, maxBytes - stdout.length);
      opts.onStdout?.(txt);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      const txt = chunk.toString('utf-8');
      if (stderr.length < maxBytes) stderr += txt.slice(0, maxBytes - stderr.length);
      opts.onStderr?.(txt);
    });

    const exitCode = await new Promise<number | null>((resolve) => {
      child.once('error', (err) => {
        stderr += err.message;
        resolve(1);
      });
      child.once('exit', (code) => resolve(code));
    });
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbortSafe(onKill));
    return { exitCode, stdout, stderr, killed };
  }

  async killExec(): Promise<void> {
    // Handled via AbortSignal process-tree kill on nerdctl exec
  }

  async getContainerLogs(containerId: string, tail = 25): Promise<string> {
    try {
      const { stdout, stderr } = await execFileAsync('nerdctl', ['logs', '--tail', `${tail}`, containerId], {
        timeout: 5_000,
        windowsHide: true,
      });
      return `${stdout}\n${stderr}`.trim().slice(-2000);
    } catch {
      return '';
    }
  }

  async checkWslStatus(): Promise<WslStatusInfo> {
    return { installed: null, version: null, distros: [] };
  }

  getVncProxyTarget(container: OciContainerInspect): string | null {
    const hostPort = container.ports['6901/tcp']?.[0]?.hostPort;
    return hostPort ? `ws://127.0.0.1:${hostPort}/websockify` : null;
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

function onAbortSafe(fn: () => void): () => void {
  return fn;
}
