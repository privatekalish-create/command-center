import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { NetworkPolicy, WorkspaceMountMode } from '@command-center/shared';
import { killProcessTree } from '../providers/processUtils.js';

export interface WasmRuntimeInfo {
  engine: 'wasmtime' | 'node-wasi-worker';
  label: string;
  version: string | null;
  binaryPath: string | null;
}

let cachedWasmRuntime: WasmRuntimeInfo | null = null;

function probeBinaryVersion(bin: string, args: string[]): string | null {
  try {
    const res = spawnSync(bin, args, {
      encoding: 'utf-8',
      timeout: 2_500,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (res.status !== 0) return null;
    const line = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim().split(/\r?\n/)[0]?.trim();
    return line || 'detected';
  } catch {
    return null;
  }
}

export function detectWasmtime(forceRefresh = false): WasmRuntimeInfo {
  if (cachedWasmRuntime && !forceRefresh) return cachedWasmRuntime;

  const exeName = process.platform === 'win32' ? 'wasmtime.exe' : 'wasmtime';
  const candidates = [
    process.env.CC_WASMTIME_BIN,
    typeof process.resourcesPath === 'string'
      ? path.join(process.resourcesPath, 'bin', exeName)
      : undefined,
    'wasmtime',
  ].filter((c): c is string => Boolean(c));

  for (const bin of candidates) {
    if (bin !== 'wasmtime' && !fs.existsSync(bin)) continue;
    const ver = probeBinaryVersion(bin, ['--version']);
    if (ver) {
      cachedWasmRuntime = {
        engine: 'wasmtime',
        label: `Wasmtime (${ver})`,
        version: ver,
        binaryPath: bin,
      };
      return cachedWasmRuntime;
    }
  }

  cachedWasmRuntime = {
    engine: 'node-wasi-worker',
    label: `Built-in WASI Preview1 Worker (Node ${process.versions.node})`,
    version: process.versions.node,
    binaryPath: null,
  };
  return cachedWasmRuntime;
}

export interface RunWasmOptions {
  wasmPath: string;
  wasmArgs?: string[];
  workspaceHostDir: string;
  workspaceAccess: WorkspaceMountMode;
  env: Record<string, string>;
  networkPolicy: NetworkPolicy;
  memoryLimitMb: number;
  timeoutMs: number;
  maxOutputBytes: number;
  signal?: AbortSignal;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  registerKill?: (killFn: () => void) => () => void;
}

export interface RunWasmResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  killed: boolean;
  timedOut: boolean;
  durationMs: number;
  isolationUsed: string;
}

function isContained(baseDir: string, candidate: string): boolean {
  const baseReal = fs.realpathSync(baseDir);
  const candReal = fs.realpathSync(candidate);
  const rel = path.relative(baseReal, candReal);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// Inline CommonJS worker script so it works identically under tsx, tsc dist/, and esbuild Electron bundles.
const INLINE_WASI_WORKER_SCRIPT = `
'use strict';
const fs = require('node:fs');
const { WASI } = require('node:wasi');
const { parentPort, workerData } = require('node:worker_threads');

(async () => {
  const { wasmBytes, args, env, preopens, stdoutPath, stderrPath } = workerData;
  const stdoutFd = fs.openSync(stdoutPath, 'w');
  const stderrFd = fs.openSync(stderrPath, 'w');
  try {
    const wasi = new WASI({
      version: 'preview1',
      args,
      env,
      preopens,
      stdout: stdoutFd,
      stderr: stderrFd,
      returnOnExit: true,
    });
    const compiled = await WebAssembly.compile(wasmBytes);
    const instance = await WebAssembly.instantiate(compiled, wasi.getImportObject());
    const exitCode = wasi.start(instance);
    parentPort.postMessage({ ok: true, exitCode: typeof exitCode === 'number' ? exitCode : 0 });
  } catch (err) {
    try {
      fs.writeSync(stderrFd, String(err && err.message ? err.message : err) + '\\n');
    } catch {}
    parentPort.postMessage({ ok: false, exitCode: 1, error: String(err && err.message ? err.message : err) });
  } finally {
    try { fs.closeSync(stdoutFd); } catch {}
    try { fs.closeSync(stderrFd); } catch {}
  }
})();
`;

export async function runWasmSandboxed(opts: RunWasmOptions): Promise<RunWasmResult> {
  const startedAt = Date.now();
  const resolvedWasm = path.isAbsolute(opts.wasmPath)
    ? opts.wasmPath
    : path.resolve(opts.workspaceHostDir, opts.wasmPath);

  if (!fs.existsSync(resolvedWasm)) {
    const msg = `WASM module not found: ${opts.wasmPath}`;
    return {
      exitCode: 1,
      stdout: '',
      stderr: msg,
      killed: false,
      timedOut: false,
      durationMs: Date.now() - startedAt,
      isolationUsed: 'wasi-preflight',
    };
  }
  if (!isContained(opts.workspaceHostDir, resolvedWasm)) {
    const msg = `WASM module path escapes agent workspace: ${opts.wasmPath}`;
    return {
      exitCode: 1,
      stdout: '',
      stderr: msg,
      killed: false,
      timedOut: false,
      durationMs: Date.now() - startedAt,
      isolationUsed: 'wasi-preflight',
    };
  }

  const runtime = detectWasmtime();
  if (runtime.engine === 'wasmtime' && runtime.binaryPath) {
    return runViaWasmtimeCli(runtime.binaryPath, resolvedWasm, opts, startedAt);
  }
  return runViaNodeWasiWorker(resolvedWasm, opts, startedAt);
}

async function runViaWasmtimeCli(
  bin: string,
  resolvedWasm: string,
  opts: RunWasmOptions,
  startedAt: number,
): Promise<RunWasmResult> {
  const args: string[] = ['run'];
  if (opts.workspaceAccess === 'read-write') {
    args.push(`--dir=${opts.workspaceHostDir}::/workspace`);
  } else if (opts.workspaceAccess === 'read-only') {
    args.push(`--dir=${opts.workspaceHostDir}::/workspace`);
  }
  // Zero network sockets by default in Wasmtime (never pass -S inherit-network unless explicitly allowed).
  for (const [k, v] of Object.entries(opts.env)) {
    args.push('--env', `${k}=${v}`);
  }
  args.push('--', resolvedWasm, ...(opts.wasmArgs ?? []));

  let stdout = '';
  let stderr = '';
  let killed = false;
  let timedOut = false;

  const child = spawn(bin, args, {
    cwd: opts.workspaceHostDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
    env: {},
  });

  const doKill = (isTimeout: boolean) => {
    if (killed) return;
    killed = true;
    if (isTimeout) timedOut = true;
    killProcessTree(child);
  };
  const onAbort = () => doKill(false);
  if (opts.signal?.aborted) doKill(false);
  else opts.signal?.addEventListener('abort', onAbort, { once: true });
  const unregisterKill = opts.registerKill?.(() => doKill(false));

  const timer = setTimeout(() => doKill(true), opts.timeoutMs);
  timer.unref?.();

  child.stdout.on('data', (chunk: Buffer) => {
    const txt = chunk.toString('utf-8');
    if (stdout.length < opts.maxOutputBytes) stdout += txt.slice(0, opts.maxOutputBytes - stdout.length);
    opts.onStdout?.(txt);
  });
  child.stderr.on('data', (chunk: Buffer) => {
    const txt = chunk.toString('utf-8');
    if (stderr.length < opts.maxOutputBytes) stderr += txt.slice(0, opts.maxOutputBytes - stderr.length);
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
  opts.signal?.removeEventListener('abort', onAbort);
  unregisterKill?.();

  return {
    exitCode,
    stdout,
    stderr,
    killed,
    timedOut,
    durationMs: Date.now() - startedAt,
    isolationUsed: 'wasmtime-wasi',
  };
}

async function runViaNodeWasiWorker(
  resolvedWasm: string,
  opts: RunWasmOptions,
  startedAt: number,
): Promise<RunWasmResult> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-wasi-'));
  const stdoutPath = path.join(tmpDir, 'stdout.txt');
  const stderrPath = path.join(tmpDir, 'stderr.txt');
  const wasmBytes = fs.readFileSync(resolvedWasm);
  const preopens: Record<string, string> =
    opts.workspaceAccess === 'none' ? {} : { '/workspace': opts.workspaceHostDir };

  let killed = false;
  let timedOut = false;
  let settled = false;

  const memMb = Math.max(16, Math.min(2048, opts.memoryLimitMb));
  const worker = new Worker(INLINE_WASI_WORKER_SCRIPT, {
    eval: true,
    workerData: {
      wasmBytes,
      args: [path.basename(resolvedWasm), ...(opts.wasmArgs ?? [])],
      env: opts.env,
      preopens,
      stdoutPath,
      stderrPath,
    },
    resourceLimits: {
      maxOldGenerationSizeMb: memMb,
      maxYoungGenerationSizeMb: Math.max(8, Math.min(64, Math.floor(memMb / 4))),
    },
  });

  const terminateWorker = (isTimeout: boolean) => {
    if (killed || settled) return;
    killed = true;
    if (isTimeout) timedOut = true;
    void worker.terminate();
  };

  const onAbort = () => terminateWorker(false);
  if (opts.signal?.aborted) {
    terminateWorker(false);
  } else {
    opts.signal?.addEventListener('abort', onAbort, { once: true });
  }
  const unregisterKill = opts.registerKill?.(() => terminateWorker(false));

  const timer = setTimeout(() => terminateWorker(true), opts.timeoutMs);
  timer.unref?.();

  const exitCode = await new Promise<number | null>((resolve) => {
    worker.once('message', (msg: { exitCode?: number }) => {
      if (settled) return;
      settled = true;
      resolve(typeof msg?.exitCode === 'number' ? msg.exitCode : 0);
    });
    worker.once('error', (err) => {
      if (settled) return;
      settled = true;
      try {
        fs.appendFileSync(stderrPath, `${err.message}\n`);
      } catch {
        // ignore
      }
      resolve(1);
    });
    worker.once('exit', (code) => {
      if (settled) return;
      settled = true;
      resolve(killed ? null : code);
    });
  });

  clearTimeout(timer);
  opts.signal?.removeEventListener('abort', onAbort);
  unregisterKill?.();

  let stdout = '';
  let stderr = '';
  try {
    if (fs.existsSync(stdoutPath)) {
      stdout = fs.readFileSync(stdoutPath, 'utf-8').slice(0, opts.maxOutputBytes);
    }
    if (fs.existsSync(stderrPath)) {
      stderr = fs.readFileSync(stderrPath, 'utf-8').slice(0, opts.maxOutputBytes);
    }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }

  if (stdout) opts.onStdout?.(stdout);
  if (stderr) opts.onStderr?.(stderr);

  return {
    exitCode,
    stdout,
    stderr,
    killed,
    timedOut,
    durationMs: Date.now() - startedAt,
    isolationUsed: 'node-wasi-worker',
  };
}
