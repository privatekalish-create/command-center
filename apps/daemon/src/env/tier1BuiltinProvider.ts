import crypto from 'node:crypto';
import fs from 'node:fs';
import type { SandboxCapabilities, SandboxHealth } from '@command-center/shared';
import type { SecretRedactor } from '../vault/secretRedactor.js';
import {
  buildScrubbedSandboxEnv,
  detectNativeIsolator,
  spawnIsolatedShell,
} from './nativeOsIsolator.js';
import type {
  SandboxCreateSpec,
  SandboxExecRequest,
  SandboxExecResponse,
  SandboxHandle,
  SandboxProvider,
} from './sandboxProvider.js';
import { detectWasmtime, runWasmSandboxed } from './wasmRunner.js';

interface Tier1SandboxRecord {
  spec: SandboxCreateSpec;
  handle: SandboxHandle;
  activeKills: Set<() => void>;
}

/**
 * Tier 1 Default Sandbox Provider (Zero-Install).
 * Combines WebAssembly/WASI execution (Wasmtime CLI if present, or built-in Node WASI worker)
 * with Native OS isolation (bubblewrap on Linux, Seatbelt on macOS, scoped scrubbed subprocess on Windows).
 *
 * Requires NO external container engine, NO WSL2, NO VM, and NO commercial license.
 */
export class Tier1BuiltinProvider implements SandboxProvider {
  public readonly capabilities: SandboxCapabilities = {
    tier: 'tier1_builtin',
    providerId: 'builtin-native-wasm',
    displayName: 'Sandboxed Host (Built-in Tier 1 — OS + WebAssembly)',
    license: 'Apache-2.0 (Wasmtime / WASI) + Built-in OS Isolation',
    supportsDesktopVm: false,
    supportsOciImages: false,
    supportsWasmModules: true,
    requiresLocalVm: false,
    supportsNetworkAllowlist: false,
    supportsLiveExecStream: true,
  };

  private sandboxes = new Map<string, Tier1SandboxRecord>();

  constructor(private readonly redactor?: SecretRedactor) {}

  private scrub(text: string): string {
    return this.redactor ? this.redactor.redact(text) : text;
  }

  async checkHealth(): Promise<SandboxHealth> {
    const wasm = detectWasmtime();
    const osIso = detectNativeIsolator();
    return {
      providerId: this.capabilities.providerId,
      tier: this.capabilities.tier,
      available: true,
      status: 'ready',
      version: wasm.version,
      endpoint: 'in-process',
      detail: `Sandboxed Host (Built-in Tier 1): Ready — scoped workspace isolation (no host desktop access); zero external container engine, WSL2, or VM required. OS: ${osIso.label}. WASM: ${wasm.label}.`,
      canAutoStart: false,
      checkedAt: new Date().toISOString(),
      isolationDetails: [
        `OS Isolator: ${osIso.label} — ${osIso.detail}`,
        `WASM Runtime: ${wasm.label} — capability-scoped /workspace, zero sockets by default`,
      ],
    };
  }

  async create(spec: SandboxCreateSpec): Promise<SandboxHandle> {
    const sandboxId = `t1-${spec.agentSlug || spec.agentId}-${crypto.randomUUID().slice(0, 8)}`;
    if (spec.workspaceAccess !== 'none') {
      fs.mkdirSync(spec.workspaceHostDir, { recursive: true });
    }
    const handle: SandboxHandle = {
      sandboxId,
      agentId: spec.agentId,
      providerId: this.capabilities.providerId,
      tier: this.capabilities.tier,
      state: 'running',
      vncTarget: null,
      cdpTarget: null,
    };
    this.sandboxes.set(sandboxId, {
      spec,
      handle,
      activeKills: new Set(),
    });
    return handle;
  }

  async start(sandboxId: string): Promise<SandboxHandle> {
    const rec = this.sandboxes.get(sandboxId);
    if (!rec) throw new Error(`Tier 1 sandbox not found: ${sandboxId}`);
    rec.handle.state = 'running';
    return rec.handle;
  }

  async exec(req: SandboxExecRequest): Promise<SandboxExecResponse> {
    const rec = this.sandboxes.get(req.sandboxId);
    if (!rec) throw new Error(`Tier 1 sandbox not found: ${req.sandboxId}`);

    const networkPolicy = req.networkPolicy ?? rec.spec.networkPolicy;
    const timeoutMs = Math.min(
      Math.max(req.timeoutMs ?? rec.spec.limits.defaultTimeoutMs ?? 60_000, 100),
      300_000,
    );
    const maxOutputBytes = req.maxOutputBytes ?? rec.spec.limits.maxOutputBytes ?? 128 * 1024;
    const scrubbedEnv = buildScrubbedSandboxEnv(process.env, req.env, { networkPolicy });

    const registerKill = (killFn: () => void) => {
      rec.activeKills.add(killFn);
      return () => {
        rec.activeKills.delete(killFn);
      };
    };

    if (req.runtime === 'wasm') {
      const wasmPath = req.wasmPath ?? (Array.isArray(req.command) ? req.command[0] : req.command);
      const wasmArgs = req.wasmArgs ?? (Array.isArray(req.command) ? req.command.slice(1) : []);
      const res = await runWasmSandboxed({
        wasmPath,
        wasmArgs,
        workspaceHostDir: rec.spec.workspaceHostDir,
        workspaceAccess: rec.spec.workspaceAccess,
        env: scrubbedEnv,
        networkPolicy,
        memoryLimitMb: rec.spec.limits.memoryMb,
        timeoutMs,
        maxOutputBytes,
        signal: req.signal,
        onStdout: req.onStdout,
        onStderr: req.onStderr,
        registerKill,
      });
      return {
        ...res,
        stdout: this.scrub(res.stdout),
        stderr: this.scrub(res.stderr),
      };
    }

    const commandStr = Array.isArray(req.command) ? req.command.join(' ') : req.command;
    const cwd = req.cwd || rec.spec.workspaceHostDir;
    const res = await spawnIsolatedShell({
      command: commandStr,
      cwd,
      workspaceHostDir: rec.spec.workspaceHostDir,
      workspaceAccess: rec.spec.workspaceAccess,
      sharedHostDir: rec.spec.sharedHostDir,
      sharedAccess: rec.spec.sharedAccess,
      networkPolicy,
      env: scrubbedEnv,
      timeoutMs,
      maxOutputBytes,
      signal: req.signal,
      onStdout: req.onStdout,
      onStderr: req.onStderr,
      onChildSpawn: req.onChildSpawn,
      registerKill,
    });
    return {
      ...res,
      stdout: this.scrub(res.stdout),
      stderr: this.scrub(res.stderr),
    };
  }

  async killExec(sandboxId: string): Promise<boolean> {
    const rec = this.sandboxes.get(sandboxId);
    if (!rec || rec.activeKills.size === 0) return false;
    const kills = Array.from(rec.activeKills);
    rec.activeKills.clear();
    for (const fn of kills) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
    return kills.length > 0;
  }

  async sleep(sandboxId: string): Promise<void> {
    await this.killExec(sandboxId);
    const rec = this.sandboxes.get(sandboxId);
    if (rec) rec.handle.state = 'asleep';
  }

  async stop(sandboxId: string): Promise<void> {
    await this.killExec(sandboxId);
    const rec = this.sandboxes.get(sandboxId);
    if (rec) rec.handle.state = 'stopped';
  }

  async destroy(sandboxId: string): Promise<void> {
    await this.killExec(sandboxId);
    this.sandboxes.delete(sandboxId);
  }

  async stopAll(): Promise<number> {
    let killed = 0;
    for (const sandboxId of Array.from(this.sandboxes.keys())) {
      if (await this.killExec(sandboxId)) killed += 1;
    }
    return killed;
  }
}
