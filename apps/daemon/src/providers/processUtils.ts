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
  const candidates: string[] = [];
  if (base === 'agy' || base === 'agy.exe') {
    if (process.platform === 'win32') {
      candidates.push(
        path.join(process.env.LOCALAPPDATA ?? '', 'agy', 'bin', 'agy.exe'),
        path.join(os.homedir(), 'AppData', 'Local', 'agy', 'bin', 'agy.exe'),
      );
    } else {
      candidates.push(
        path.join(os.homedir(), '.local', 'bin', 'agy'),
        '/usr/local/bin/agy',
        '/opt/homebrew/bin/agy',
      );
    }
  }
  if (process.platform === 'win32') {
    const stem = base.replace(/\.(?:exe|cmd|bat)$/i, '');
    const npmBinDir = path.join(
      process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'),
      'npm',
    );
    candidates.push(path.join(npmBinDir, `${stem}.exe`), path.join(npmBinDir, `${stem}.cmd`));
    const nodeDir = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'nodejs');
    if (stem === 'node') {
      candidates.push(path.join(nodeDir, 'node.exe'));
    }
    if (stem === 'npm') {
      candidates.push(path.join(nodeDir, 'npm.cmd'));
    }
  } else {
    candidates.push(
      path.join(os.homedir(), '.npm-global', 'bin', base),
      path.join(os.homedir(), '.local', 'bin', base),
      path.join('/usr/local/bin', base),
      path.join('/opt/homebrew/bin', base),
    );
  }
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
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

/**
 * Resolves `npm` safely for child_process.spawn without relying on parseWindowsNpmCmdShim
 * (which can match npm-prefix.js ahead of npm-cli.js inside Windows npm.cmd).
 */
export function resolveNpmSpawnTarget(npmArgs: string[]): SpawnTarget {
  const nodePath = locateOnPath('node');
  const npmPath = locateOnPath('npm');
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
  if (process.platform === 'win32') {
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
      return {
        executable: process.env.ComSpec || 'cmd.exe',
        args: ['/d', '/s', '/c', npmPath, ...npmArgs],
        resolvedFrom: npmPath,
      };
    }
  }

  return {
    executable: npmPath,
    args: [...npmArgs],
    resolvedFrom: npmPath,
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
