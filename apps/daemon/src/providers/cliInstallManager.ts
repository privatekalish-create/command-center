import crypto from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProviderCliInstallSession, ProviderFamily } from '@command-center/shared';
import {
  killProcessTree,
  locateOnPath,
  probeCliRuntime,
  type resolveNpmSpawnTarget,
  type SpawnTarget,
} from './processUtils.js';
import { getCliInstallSpec, getFamilyMeta } from './providerCatalog.js';

const ANSI_ESCAPE_RE = /\x1B\[[0-?]*[ -/]*[@-~]/g;
const MAX_OUTPUT_LOG_CHARS = 12_000;
const DEFAULT_INSTALL_TIMEOUT_MS = 180_000;

const OFFICIAL_INSTALL_SCRIPT_URLS: Partial<Record<ProviderFamily, { win32: string; unix: string }>> = {
  google: {
    win32: 'https://antigravity.google/cli/install.ps1',
    unix: 'https://antigravity.google/cli/install.sh',
  },
};

const DISALLOWED_NPM_SHELLS = new Set([
  'cmd',
  'cmd.exe',
  'sh',
  'bash',
  'zsh',
  'powershell',
  'powershell.exe',
  'pwsh',
  'pwsh.exe',
]);

function resolveDirectNpmTarget(
  npmArgs: string[],
  locateImpl: typeof locateOnPath,
  platform: NodeJS.Platform,
): SpawnTarget {
  const nodePath = locateImpl('node');
  const npmPath = locateImpl('npm');
  if (!nodePath) {
    throw new Error(
      'Prerequisite missing: Node.js was not found on PATH. Install Node.js LTS from https://nodejs.org, then retry.',
    );
  }
  if (!npmPath) {
    throw new Error(
      'Prerequisite missing: npm was not found on PATH. Install Node.js (which includes npm) from https://nodejs.org, then retry.',
    );
  }

  const lower = npmPath.toLowerCase();
  if (platform === 'win32') {
    if (lower.endsWith('.exe')) {
      return { executable: npmPath, args: [...npmArgs], resolvedFrom: npmPath };
    }
    if (lower.endsWith('.cmd') || lower.endsWith('.bat')) {
      const npmDir = path.dirname(npmPath);
      const npmCliJs = path.join(npmDir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
      if (fs.existsSync(npmCliJs)) {
        const colocatedNode = path.join(npmDir, 'node.exe');
        const nodeExe = fs.existsSync(colocatedNode) ? colocatedNode : nodePath;
        return { executable: nodeExe, args: [npmCliJs, ...npmArgs], resolvedFrom: npmPath };
      }
      throw new Error(
        `Cannot safely execute npm shim "${npmPath}" without npm-cli.js. Reinstall Node.js LTS from https://nodejs.org.`,
      );
    }
  }

  return {
    executable: npmPath,
    args: [...npmArgs],
    resolvedFrom: npmPath,
  };
}

function assertNonShellNpmTarget(target: SpawnTarget): void {
  const exeBase = path.basename(target.executable).toLowerCase();
  if (DISALLOWED_NPM_SHELLS.has(exeBase)) {
    throw new Error(`Refusing to spawn shell executable "${exeBase}" for npm CLI install.`);
  }
  if (
    target.args.some((arg) => {
      const low = arg.toLowerCase();
      return low === '/c' || low === '-c' || low === '-command';
    })
  ) {
    throw new Error('Refusing to pass shell command flags to npm CLI installer.');
  }
}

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
  child: ChildProcess | null;
  timer: NodeJS.Timeout;
  abortController?: AbortController;
  cleanup?: () => void;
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
    this.locateImpl = deps.locateImpl ?? locateOnPath;
    this.platform = deps.platform ?? process.platform;
    this.resolveNpmImpl =
      deps.resolveNpmImpl ??
      ((npmArgs) => resolveDirectNpmTarget(npmArgs, this.locateImpl, this.platform));
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS;
  }

  getSession(family: ProviderFamily): ProviderCliInstallSession | null {
    const s = this.sessions.get(family);
    return s ? { ...s } : null;
  }

  listSessions(): ProviderCliInstallSession[] {
    return Array.from(this.sessions.values()).map((s) => ({ ...s }));
  }

  private attachChildLifecycle(
    family: ProviderFamily,
    entry: ActiveCliInstall,
    child: ChildProcess,
    cliCommand: string,
  ): void {
    entry.child = child;
    const { session, timer } = entry;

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
      if (this.active.get(family) !== entry) return;
      clearTimeout(timer);
      this.active.delete(family);
      entry.cleanup?.();
      session.status = 'failed';
      session.error = err.message;
      session.finishedAt = new Date().toISOString();
      appendOutput(`\n[error] ${err.message}\n`);
    });

    child.on('exit', (code) => {
      if (this.active.get(family) !== entry) return;
      clearTimeout(timer);
      this.active.delete(family);
      entry.cleanup?.();
      session.finishedAt = new Date().toISOString();
      if (session.status === 'cancelled') return;

      const probe = this.probeImpl(cliCommand, ['--version']);
      session.cliInstalled = probe.installed;
      session.cliPath = probe.path;
      session.cliVersion = probe.version;

      if (code === 0 && probe.installed) {
        session.status = 'completed';
        session.error = null;
        void Promise.resolve(this.onInstallCompleted?.(family)).catch(() => {});
      } else if (code === 0 && !probe.installed) {
        session.status = 'failed';
        session.error = `Install command completed, but "${cliCommand}" was still not found on PATH. Add your global CLI bin folder to PATH or restart Command Center and click RECHECK.`;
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

    if (spec.method === 'npm_global') {
      let target: SpawnTarget;
      try {
        if (!spec.packageName) {
          throw new Error(`Missing npm package name for provider family "${family}".`);
        }
        target = this.resolveNpmImpl(['install', '-g', spec.packageName]);
        assertNonShellNpmTarget(target);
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

      const entry: ActiveCliInstall = {
        session,
        child,
        timer: setTimeout(() => {
          if (this.active.get(family) !== entry) return;
          this.active.delete(family);
          session.status = 'failed';
          session.error = 'CLI installation timed out.';
          session.finishedAt = new Date().toISOString();
          session.outputLog = `${session.outputLog}\n[error] CLI installation timed out.\n`.slice(
            -MAX_OUTPUT_LOG_CHARS,
          );
          killProcessTree(entry.child);
        }, this.timeoutMs),
      };
      entry.timer.unref?.();
      this.active.set(family, entry);
      this.attachChildLifecycle(family, entry, child, meta.cliCommand);
      return { ...session };
    }

    // Official script installer: download from allowlisted HTTPS URL and execute file with shell: false
    const scriptUrls = OFFICIAL_INSTALL_SCRIPT_URLS[family];
    if (!scriptUrls) {
      session.status = 'failed';
      session.error = `No allowlisted official installer URL configured for "${family}".`;
      session.outputLog = `${session.outputLog}[error] ${session.error}\n`.slice(-MAX_OUTPUT_LOG_CHARS);
      session.finishedAt = new Date().toISOString();
      return { ...session };
    }

    const isWin = this.platform === 'win32';
    const scriptUrl = isWin ? scriptUrls.win32 : scriptUrls.unix;
    const runnerExe = isWin
      ? (this.locateImpl('powershell.exe') ?? this.locateImpl('pwsh'))
      : (this.locateImpl('sh') ?? '/bin/sh');
    if (!runnerExe) {
      const msg = isWin
        ? 'Prerequisite missing: PowerShell was not found on PATH.'
        : 'Prerequisite missing: POSIX shell (sh) was not found on PATH.';
      session.status = 'failed';
      session.error = msg;
      session.outputLog = `${session.outputLog}[error] ${msg}\n`.slice(-MAX_OUTPUT_LOG_CHARS);
      session.finishedAt = new Date().toISOString();
      return { ...session };
    }

    const abortController = new AbortController();
    const entry: ActiveCliInstall = {
      session,
      child: null,
      abortController,
      timer: setTimeout(() => {
        if (this.active.get(family) !== entry) return;
        this.active.delete(family);
        abortController.abort();
        session.status = 'failed';
        session.error = 'CLI installation timed out.';
        session.finishedAt = new Date().toISOString();
        session.outputLog = `${session.outputLog}\n[error] CLI installation timed out.\n`.slice(
          -MAX_OUTPUT_LOG_CHARS,
        );
        killProcessTree(entry.child);
        entry.cleanup?.();
      }, this.timeoutMs),
    };
    entry.timer.unref?.();
    this.active.set(family, entry);

    void (async () => {
      let tmpDir: string | null = null;
      try {
        const res = await fetch(scriptUrl, { signal: abortController.signal });
        if (!res.ok) {
          throw new Error(`Failed to download official installer script (HTTP ${res.status}).`);
        }
        const scriptBody = await res.text();
        if (this.active.get(family) !== entry || session.status === 'cancelled') return;

        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-cli-install-'));
        const scriptName = isWin ? 'install.ps1' : 'install.sh';
        const scriptPath = path.resolve(tmpDir, scriptName);
        if (!scriptPath.startsWith(tmpDir + path.sep)) {
          throw new Error('Temporary installer script path validation failed.');
        }
        fs.writeFileSync(scriptPath, scriptBody, { encoding: 'utf-8', mode: 0o700 });
        const capturedTmpDir = tmpDir;
        entry.cleanup = () => {
          try {
            fs.rmSync(capturedTmpDir, { recursive: true, force: true });
          } catch {
            // ignore cleanup errors
          }
        };

        const args = isWin
          ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath]
          : [scriptPath];
        const child = this.spawnImpl(runnerExe, args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          shell: false,
          env: {
            ...process.env,
            NO_COLOR: '1',
          },
        });
        this.attachChildLifecycle(family, entry, child, meta.cliCommand!);
      } catch (err) {
        if (tmpDir) {
          try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          } catch {
            // ignore cleanup errors
          }
        }
        if (this.active.get(family) !== entry || session.status === 'cancelled') return;
        clearTimeout(entry.timer);
        this.active.delete(family);
        const msg = err instanceof Error ? err.message : String(err);
        session.status = 'failed';
        session.error = msg;
        session.outputLog = `${session.outputLog}[error] ${msg}\n`.slice(-MAX_OUTPUT_LOG_CHARS);
        session.finishedAt = new Date().toISOString();
      }
    })();

    return { ...session };
  }

  cancelInstall(family: ProviderFamily): boolean {
    const flow = this.active.get(family);
    if (!flow) return false;
    clearTimeout(flow.timer);
    this.active.delete(family);
    flow.abortController?.abort();
    flow.session.status = 'cancelled';
    flow.session.error = 'Installation cancelled by user.';
    flow.session.finishedAt = new Date().toISOString();
    flow.session.outputLog = `${flow.session.outputLog}\n[Cancelled by user]\n`.slice(
      -MAX_OUTPUT_LOG_CHARS,
    );
    killProcessTree(flow.child);
    flow.cleanup?.();
    return true;
  }

  dispose(): void {
    for (const family of Array.from(this.active.keys())) {
      this.cancelInstall(family);
    }
  }
}
