import { execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface SpawnTarget {
  executable: string;
  args: string[];
  resolvedFrom: string;
  extraEnv?: Record<string, string>;
}

export interface CliRuntimeProbeResult {
  installed: boolean;
  path: string | null;
  version: string | null;
}

export function locateOnPath(command: string): string | null {
  if (path.isAbsolute(command) || command.includes('/') || command.includes('\\')) {
    return fs.existsSync(command) ? path.resolve(command) : null;
  }

  const lookupBin = process.platform === 'win32' ? 'where.exe' : 'which';
  try {
    const out = execFileSync(lookupBin, [command], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    });
    const candidates = out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (candidates.length === 0) return null;

    if (process.platform === 'win32') {
      const exe = candidates.find((c) => c.toLowerCase().endsWith('.exe'));
      if (exe) return exe;
      const cmd = candidates.find((c) => c.toLowerCase().endsWith('.cmd') || c.toLowerCase().endsWith('.bat'));
      if (cmd) return cmd;
      const nonPs1 = candidates.find((c) => !c.toLowerCase().endsWith('.ps1'));
      if (nonPs1) return nonPs1;
    }
    return candidates[0];
  } catch {
    // Fall through to well-known official install paths below
  }

  // Fallback for freshly installed binaries not yet reflected in the process PATH
  const base = path.basename(command).toLowerCase();
  if (base === 'agy' || base === 'agy.exe') {
    const candidates =
      process.platform === 'win32'
        ? [
            path.join(process.env.LOCALAPPDATA ?? '', 'agy', 'bin', 'agy.exe'),
            path.join(os.homedir(), 'AppData', 'Local', 'agy', 'bin', 'agy.exe'),
          ]
        : [
            path.join(os.homedir(), '.local', 'bin', 'agy'),
            '/usr/local/bin/agy',
            '/opt/homebrew/bin/agy',
          ];
    for (const c of candidates) {
      if (c && fs.existsSync(c)) return c;
    }
  }
  return null;
}

function parseWindowsNpmCmdShim(cmdPath: string): string | null {
  try {
    const content = fs.readFileSync(cmdPath, 'utf-8');
    const dp0 = path.dirname(cmdPath);
    const match = content.match(/"%dp0%\\([^"]+\.(?:js|mjs|cjs))"/i);
    if (match) {
      const candidate = path.resolve(dp0, match[1]);
      if (fs.existsSync(candidate)) return candidate;
    }
    const match2 = content.match(/node_modules[\\/][^\s"]+\.(?:js|mjs|cjs)/i);
    if (match2) {
      const candidate = path.resolve(dp0, match2[0]);
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Resolves a CLI command safely for child_process.spawn with shell: false.
 * On Windows, unwraps npm .cmd shims to invoke `node.exe <script.js>` directly
 * so restricted PowerShell execution policies never interfere.
 */
export function resolveSpawnTarget(command: string, args: string[]): SpawnTarget {
  const located = locateOnPath(command);
  if (!located) {
    throw new Error(`Executable not found on PATH: "${command}"`);
  }

  const lower = located.toLowerCase();
  const electronNodeEnv = process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : undefined;
  if (process.platform === 'win32' && (lower.endsWith('.cmd') || lower.endsWith('.bat'))) {
    const unwrappedJs = parseWindowsNpmCmdShim(located);
    if (unwrappedJs) {
      return {
        executable: process.execPath,
        args: [unwrappedJs, ...args],
        resolvedFrom: located,
        extraEnv: electronNodeEnv,
      };
    }
    throw new Error(
      `Cannot safely spawn Windows batch shim "${located}" without shell. Point the provider directly at the .exe or .js entrypoint.`,
    );
  }

  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return {
      executable: process.execPath,
      args: [located, ...args],
      resolvedFrom: located,
      extraEnv: electronNodeEnv,
    };
  }

  return {
    executable: located,
    args: [...args],
    resolvedFrom: located,
  };
}

export function probeCliRuntime(command: string, versionArgs: string[] = ['--version']): CliRuntimeProbeResult {
  const located = locateOnPath(command);
  if (!located) {
    return { installed: false, path: null, version: null };
  }
  try {
    const target = resolveSpawnTarget(command, versionArgs);
    const out = execFileSync(target.executable, target.args, {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 3000,
      env: { ...process.env, ...(target.extraEnv ?? {}) },
    });
    const firstLine = out.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? null;
    return { installed: true, path: located, version: firstLine ? firstLine.slice(0, 80) : null };
  } catch {
    return { installed: true, path: located, version: null };
  }
}

export function killProcessTree(child: ChildProcess | null | undefined): void {
  if (!child || !child.pid || child.killed) return;
  const pid = child.pid;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 4000,
      });
      return;
    } catch {
      // fall through
    }
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
      return;
    } catch {
      // fall through
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // ignore already exited
  }
}
