import crypto from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import type { ProviderCliInstallSession, ProviderFamily } from '@command-center/shared';
import {
  killProcessTree,
  locateOnPath,
  probeCliRuntime,
  resolveNpmSpawnTarget,
  type SpawnTarget,
} from './processUtils.js';
import { getCliInstallSpec, getFamilyMeta } from './providerCatalog.js';

const ANSI_ESCAPE_RE = /\x1B\[[0-?]*[ -/]*[@-~]/g;
const MAX_OUTPUT_LOG_CHARS = 12_000;
const DEFAULT_INSTALL_TIMEOUT_MS = 180_000;

export interface CliInstallManagerDeps {
  onInstallCompleted?: (family: ProviderFamily) => Promise<void> | void;
  spawnImpl?: typeof spawn;
  probeImpl?: typeof probeCliRuntime;
  resolveNpmImpl?: typeof resolveNpmSpawnTarget;
  locateImpl?: typeof locateOnPath;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
}

interface ActiveCliInstall {
  session: ProviderCliInstallSession;
  child: ChildProcess;
  timer: NodeJS.Timeout;
}

export class CliInstallManager {
  private readonly sessions = new Map<ProviderFamily, ProviderCliInstallSession>();
  private readonly active = new Map<ProviderFamily, ActiveCliInstall>();
  private readonly onInstallCompleted?: (family: ProviderFamily) => Promise<void> | void;
  private readonly spawnImpl: typeof spawn;
  private readonly probeImpl: typeof probeCliRuntime;
  private readonly resolveNpmImpl: typeof resolveNpmSpawnTarget;
  private readonly locateImpl: typeof locateOnPath;
  private readonly platform: NodeJS.Platform;
  private readonly timeoutMs: number;

  constructor(deps: CliInstallManagerDeps = {}) {
    this.onInstallCompleted = deps.onInstallCompleted;
    this.spawnImpl = deps.spawnImpl ?? spawn;
    this.probeImpl = deps.probeImpl ?? probeCliRuntime;
    this.resolveNpmImpl = deps.resolveNpmImpl ?? resolveNpmSpawnTarget;
    this.locateImpl = deps.locateImpl ?? locateOnPath;
    this.platform = deps.platform ?? process.platform;
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS;
  }

  getSession(family: ProviderFamily): ProviderCliInstallSession | null {
    const s = this.sessions.get(family);
    return s ? { ...s } : null;
  }

  listSessions(): ProviderCliInstallSession[] {
    return Array.from(this.sessions.values()).map((s) => ({ ...s }));
  }

  startInstall(family: ProviderFamily): ProviderCliInstallSession {
    const meta = getFamilyMeta(family);
    const spec = getCliInstallSpec(family, this.platform);
    if (!meta.cliCommand || !spec) {
      throw new Error(`CLI installation is not supported for provider family "${family}".`);
    }

    const existingActive = this.active.get(family);
    if (existingActive) {
      return { ...existingActive.session };
    }

    const session: ProviderCliInstallSession = {
      id: `cli-inst-${crypto.randomUUID().slice(0, 10)}`,
      family,
      displayName: meta.displayName,
      cliCommand: meta.cliCommand,
      packageName: spec.packageName,
      commandPreview: spec.commandPreview,
      status: 'running',
      outputLog: `$ ${spec.commandPreview}\n`,
      error: null,
      cliInstalled: false,
      cliPath: null,
      cliVersion: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    this.sessions.set(family, session);

    let target: SpawnTarget;
    try {
      if (spec.method === 'npm_global') {
        target = this.resolveNpmImpl(['install', '-g', spec.packageName!]);
      } else if (this.platform === 'win32') {
        const psPath = this.locateImpl('powershell.exe') ?? this.locateImpl('pwsh');
        if (!psPath) {
          throw new Error('Prerequisite missing: PowerShell was not found on PATH.');
        }
        target = {
          executable: psPath,
          args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', spec.commandPreview],
          resolvedFrom: psPath,
        };
      } else {
        const curlPath = this.locateImpl('curl');
        if (!curlPath) {
          throw new Error('Prerequisite missing: curl was not found on PATH. Install curl and retry.');
        }
        target = {
          executable: 'sh',
          args: ['-c', spec.commandPreview],
          resolvedFrom: 'sh',
        };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      session.status = 'failed';
      session.error = msg;
      session.outputLog = `${session.outputLog}[error] ${msg}\n`.slice(-MAX_OUTPUT_LOG_CHARS);
      session.finishedAt = new Date().toISOString();
      return { ...session };
    }

    let child: ChildProcess;
    try {
      child = this.spawnImpl(target.executable, target.args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        env: {
          ...process.env,
          ...(target.extraEnv ?? {}),
          NO_COLOR: '1',
          npm_config_progress: 'false',
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      session.status = 'failed';
      session.error = msg;
      session.outputLog = `${session.outputLog}[error] ${msg}\n`.slice(-MAX_OUTPUT_LOG_CHARS);
      session.finishedAt = new Date().toISOString();
      return { ...session };
    }

    const timer = setTimeout(() => {
      if (this.active.get(family)?.child !== child) return;
      this.active.delete(family);
      session.status = 'failed';
      session.error = 'CLI installation timed out.';
      session.finishedAt = new Date().toISOString();
      session.outputLog = `${session.outputLog}\n[error] CLI installation timed out.\n`.slice(
        -MAX_OUTPUT_LOG_CHARS,
      );
      killProcessTree(child);
    }, this.timeoutMs);
    timer.unref?.();

    this.active.set(family, { session, child, timer });

    const appendOutput = (chunk: Buffer | string) => {
      const text = (typeof chunk === 'string' ? chunk : chunk.toString('utf-8')).replace(
        ANSI_ESCAPE_RE,
        '',
      );
      session.outputLog = (session.outputLog + text).slice(-MAX_OUTPUT_LOG_CHARS);
    };

    child.stdout?.on('data', appendOutput);
    child.stderr?.on('data', appendOutput);

    child.on('error', (err) => {
      if (this.active.get(family)?.child !== child) return;
      clearTimeout(timer);
      this.active.delete(family);
      session.status = 'failed';
      session.error = err.message;
      session.finishedAt = new Date().toISOString();
      appendOutput(`\n[error] ${err.message}\n`);
    });

    child.on('exit', (code) => {
      if (this.active.get(family)?.child !== child) return;
      clearTimeout(timer);
      this.active.delete(family);
      session.finishedAt = new Date().toISOString();
      if (session.status === 'cancelled') return;

      const probe = this.probeImpl(meta.cliCommand!, ['--version']);
      session.cliInstalled = probe.installed;
      session.cliPath = probe.path;
      session.cliVersion = probe.version;

      if (code === 0 && probe.installed) {
        session.status = 'completed';
        session.error = null;
        void Promise.resolve(this.onInstallCompleted?.(family)).catch(() => {});
      } else if (code === 0 && !probe.installed) {
        session.status = 'failed';
        session.error = `Install command completed, but "${meta.cliCommand}" was still not found on PATH. Add your global CLI bin folder to PATH or restart Command Center and click RECHECK.`;
      } else {
        session.status = 'failed';
        if (/EACCES|EPERM|permission denied/i.test(session.outputLog)) {
          session.error =
            'Permission denied while installing globally. Check global npm prefix permissions or run as administrator / configure npm prefix in your user directory.';
        } else {
          session.error = `Install exited with code ${code ?? 'unknown'}. See output log below for details.`;
        }
      }
    });

    return { ...session };
  }

  cancelInstall(family: ProviderFamily): boolean {
    const flow = this.active.get(family);
    if (!flow) return false;
    clearTimeout(flow.timer);
    this.active.delete(family);
    flow.session.status = 'cancelled';
    flow.session.error = 'Installation cancelled by user.';
    flow.session.finishedAt = new Date().toISOString();
    flow.session.outputLog = `${flow.session.outputLog}\n[Cancelled by user]\n`.slice(
      -MAX_OUTPUT_LOG_CHARS,
    );
    killProcessTree(flow.child);
    return true;
  }

  dispose(): void {
    for (const family of Array.from(this.active.keys())) {
      this.cancelInstall(family);
    }
  }
}
