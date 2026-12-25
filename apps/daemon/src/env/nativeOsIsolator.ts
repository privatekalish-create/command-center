import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import type { NetworkPolicy, WorkspaceMountMode } from '@command-center/shared';
import { killProcessTree } from '../providers/processUtils.js';

const SENSITIVE_EXACT_KEYS = new Set<string>([
  'CC_VAULT_PASSPHRASE',
  'CC_AUTH_TOKEN',
  'CC_PODMAN_SOCKET',
  'GEMINI_API_KEY',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'XAI_API_KEY',
  'FIREWORKS_API_KEY',
  'OPENROUTER_API_KEY',
  'COMPOSIO_API_KEY',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AZURE_CLIENT_SECRET',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'NPM_TOKEN',
  'HF_TOKEN',
  'STRIPE_SECRET_KEY',
  'SENDGRID_API_KEY',
  'TWILIO_AUTH_TOKEN',
]);

const SENSITIVE_KEY_PATTERN = /(SECRET|TOKEN|PASSWORD|PASSKEY|PRIVATE_KEY|API_KEY|CREDENTIAL)/i;

const SAFE_EXACT_ALLOW_PATTERNS = [
  /^PATH$/i,
  /^PATHEXT$/i,
  /^SYSTEMROOT$/i,
  /^WINDIR$/i,
  /^COMSPEC$/i,
  /^SYSTEMDRIVE$/i,
  /^OS$/i,
  /^PROCESSOR_/i,
  /^NUMBER_OF_PROCESSORS$/i,
  /^TEMP$/i,
  /^TMP$/i,
  /^HOME$/i,
  /^USERPROFILE$/i,
  /^HOMEDRIVE$/i,
  /^HOMEPATH$/i,
  /^APPDATA$/i,
  /^LOCALAPPDATA$/i,
  /^PROGRAMDATA$/i,
  /^PROGRAMFILES/i,
  /^COMMONPROGRAMFILES/i,
  /^LANG$/i,
  /^LC_/i,
  /^TERM$/i,
  /^SHELL$/i,
  /^COLORTERM$/i,
  /^TZ$/i,
  /^USER$/i,
  /^USERNAME$/i,
  /^LOGNAME$/i,
  /^XDG_/i,
  /^PSMODULEPATH$/i,
];

function isSensitiveEnvKey(key: string): boolean {
  if (SENSITIVE_EXACT_KEYS.has(key.toUpperCase())) return true;
  if (SENSITIVE_KEY_PATTERN.test(key)) return true;
  return false;
}

/**
 * Produces a strictly scrubbed environment dictionary for Tier 1 sandboxed processes.
 * Host secrets, API keys, Vault passphrases, and auth tokens are NEVER forwarded.
 */
export function buildScrubbedSandboxEnv(
  baseEnv: NodeJS.ProcessEnv,
  extras?: Record<string, string>,
  options?: { networkPolicy?: NetworkPolicy },
): Record<string, string> {
  const out: Record<string, string> = {};

  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue;
    if (isSensitiveEnvKey(k)) continue;
    if (SAFE_EXACT_ALLOW_PATTERNS.some((re) => re.test(k))) {
      out[k] = v;
    }
  }

  if (extras) {
    for (const [k, v] of Object.entries(extras)) {
      if (isSensitiveEnvKey(k)) continue;
      out[k] = v;
    }
  }

  const netMode = options?.networkPolicy?.mode ?? 'full';
  out.CC_SANDBOX_TIER = 'tier1_builtin';
  out.CC_SANDBOX_NETWORK = netMode;

  if (netMode === 'none') {
    // Defense-in-depth for HTTP clients in platforms without kernel netns unshare.
    out.HTTP_PROXY = 'http://127.0.0.1:0';
    out.HTTPS_PROXY = 'http://127.0.0.1:0';
    out.ALL_PROXY = 'http://127.0.0.1:0';
    out.http_proxy = 'http://127.0.0.1:0';
    out.https_proxy = 'http://127.0.0.1:0';
    out.all_proxy = 'http://127.0.0.1:0';
    out.NO_PROXY = '';
    out.no_proxy = '';
  }

  return out;
}

export interface NativeIsolatorInfo {
  id: 'linux-bwrap' | 'linux-scrubbed-subprocess' | 'macos-seatbelt' | 'win-scoped-process';
  label: string;
  available: boolean;
  binaryPath: string | null;
  detail: string;
}

let cachedIsolator: NativeIsolatorInfo | null = null;

export function detectNativeIsolator(forceRefresh = false): NativeIsolatorInfo {
  if (cachedIsolator && !forceRefresh) return cachedIsolator;

  if (process.platform === 'linux') {
    try {
      const res = spawnSync('which', ['bwrap'], { encoding: 'utf-8', timeout: 2_000, stdio: ['ignore', 'pipe', 'ignore'] });
      const bin = (res.stdout || '').trim();
      if (res.status === 0 && bin && fs.existsSync(bin)) {
        cachedIsolator = {
          id: 'linux-bwrap',
          label: 'Linux bubblewrap (bwrap)',
          available: true,
          binaryPath: bin,
          detail: 'Mount, PID, and optional network namespace isolation via bubblewrap.',
        };
        return cachedIsolator;
      }
    } catch {
      // fall through
    }
    cachedIsolator = {
      id: 'linux-scrubbed-subprocess',
      label: 'Linux Scoped Subprocess',
      available: true,
      binaryPath: null,
      detail: 'Install bubblewrap (bwrap) to enable namespace isolation on Linux.',
    };
    return cachedIsolator;
  }

  if (process.platform === 'darwin') {
    const bin = '/usr/bin/sandbox-exec';
    if (fs.existsSync(bin)) {
      cachedIsolator = {
        id: 'macos-seatbelt',
        label: 'macOS Seatbelt (sandbox-exec)',
        available: true,
        binaryPath: bin,
        detail: 'Seatbelt profile scoping writes to the workspace and enforcing network policy.',
      };
      return cachedIsolator;
    }
  }

  cachedIsolator = {
    id: 'win-scoped-process',
    label: 'Windows Scoped Process (Job-Tree + Scrubbed Env)',
    available: true,
    binaryPath: null,
    detail: 'Workspace-scoped execution with secret-scrubbed environment, proxy network blocking, and process-tree Kill Switch.',
  };
  return cachedIsolator;
}

export interface SpawnIsolatedShellOptions {
  command: string;
  cwd: string;
  workspaceHostDir: string;
  workspaceAccess: WorkspaceMountMode;
  sharedHostDir?: string | null;
  sharedAccess?: WorkspaceMountMode;
  networkPolicy: NetworkPolicy;
  env: Record<string, string>;
  timeoutMs: number;
  maxOutputBytes: number;
  signal?: AbortSignal;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  onChildSpawn?: (child: ChildProcessWithoutNullStreams) => void;
  registerKill?: (killFn: () => void) => () => void;
}

export interface SpawnIsolatedShellResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  killed: boolean;
  timedOut: boolean;
  durationMs: number;
  isolationUsed: string;
}

function escapeSeatbeltString(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function buildSeatbeltProfile(
  workspaceDir: string,
  workspaceAccess: WorkspaceMountMode,
  sharedDir: string | null | undefined,
  sharedAccess: WorkspaceMountMode,
  networkPolicy: NetworkPolicy,
): string {
  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    '(allow file-write* (literal "/dev/null") (subpath "/tmp") (subpath "/private/tmp"))',
  ];
  if (workspaceAccess === 'read-write') {
    lines.push(`(allow file-write* (subpath "${escapeSeatbeltString(workspaceDir)}"))`);
  }
  if (sharedDir && sharedAccess === 'read-write') {
    lines.push(`(allow file-write* (subpath "${escapeSeatbeltString(sharedDir)}"))`);
  }
  if (networkPolicy.mode === 'none') {
    lines.push('(deny network*)');
  } else if (networkPolicy.mode === 'loopback-only') {
    lines.push('(deny network*)');
    lines.push('(allow network* (remote ip "localhost:*") (remote ip "127.0.0.1:*"))');
  }
  return lines.join('\n');
}

export async function spawnIsolatedShell(opts: SpawnIsolatedShellOptions): Promise<SpawnIsolatedShellResult> {
  const startedAt = Date.now();
  const isolator = detectNativeIsolator();
  const isWin = process.platform === 'win32';

  let exe: string;
  let args: string[];
  let isolationUsed: string = isolator.id;

  if (isolator.id === 'linux-bwrap' && isolator.binaryPath) {
    const bwrapArgs = [
      '--ro-bind', '/', '/',
      '--dev', '/dev',
      '--proc', '/proc',
      '--tmpfs', '/tmp',
      '--unshare-pid',
      '--die-with-parent',
    ];
    if (opts.workspaceAccess === 'read-write') {
      bwrapArgs.push('--bind', opts.workspaceHostDir, opts.workspaceHostDir);
    } else if (opts.workspaceAccess === 'read-only') {
      bwrapArgs.push('--ro-bind', opts.workspaceHostDir, opts.workspaceHostDir);
    }
    if (opts.sharedHostDir && opts.sharedAccess === 'read-write') {
      bwrapArgs.push('--bind', opts.sharedHostDir, opts.sharedHostDir);
    } else if (opts.sharedHostDir && opts.sharedAccess === 'read-only') {
      bwrapArgs.push('--ro-bind', opts.sharedHostDir, opts.sharedHostDir);
    }
    if (opts.networkPolicy.mode === 'none') {
      bwrapArgs.push('--unshare-net');
    }
    bwrapArgs.push('--chdir', opts.cwd, '--', '/bin/sh', '-c', opts.command);
    exe = isolator.binaryPath;
    args = bwrapArgs;
  } else if (isolator.id === 'macos-seatbelt' && isolator.binaryPath) {
    const profile = buildSeatbeltProfile(
      opts.workspaceHostDir,
      opts.workspaceAccess,
      opts.sharedHostDir,
      opts.sharedAccess ?? 'none',
      opts.networkPolicy,
    );
    exe = isolator.binaryPath;
    args = ['-p', profile, '/bin/sh', '-c', opts.command];
  } else if (isWin) {
    exe = 'powershell.exe';
    args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', opts.command];
  } else {
    exe = '/bin/sh';
    args = ['-c', opts.command];
  }

  let stdout = '';
  let stderr = '';
  let killed = false;
  let timedOut = false;

  const child = spawn(exe, args, {
    cwd: opts.cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
    env: opts.env,
    windowsHide: true,
  });

  opts.onChildSpawn?.(child);

  const doKill = (isTimeout: boolean) => {
    if (killed) return;
    killed = true;
    if (isTimeout) timedOut = true;
    killProcessTree(child);
  };

  const onAbort = () => doKill(false);
  if (opts.signal?.aborted) {
    doKill(false);
  } else {
    opts.signal?.addEventListener('abort', onAbort, { once: true });
  }
  const unregisterKill = opts.registerKill?.(() => doKill(false));

  const timer = setTimeout(() => doKill(true), opts.timeoutMs);
  timer.unref?.();

  child.stdout.on('data', (chunk: Buffer) => {
    const txt = chunk.toString('utf-8');
    if (stdout.length < opts.maxOutputBytes) {
      stdout += txt.slice(0, opts.maxOutputBytes - stdout.length);
    }
    opts.onStdout?.(txt);
  });

  child.stderr.on('data', (chunk: Buffer) => {
    const txt = chunk.toString('utf-8');
    if (stderr.length < opts.maxOutputBytes) {
      stderr += txt.slice(0, opts.maxOutputBytes - stderr.length);
    }
    opts.onStderr?.(txt);
  });

  const exitCode = await new Promise<number | null>((resolve) => {
    child.once('error', (err) => {
      stderr += err.message;
      opts.onStderr?.(err.message);
      resolve(1);
    });
    child.once('exit', (code) => resolve(code));
  });

  clearTimeout(timer);
  opts.signal?.removeEventListener('abort', onAbort);
  unregisterKill?.();

  return {
    exitCode,
    stdout,
    stderr,
    killed,
    timedOut,
    durationMs: Date.now() - startedAt,
    isolationUsed,
  };
}
