import type {
  NetworkPolicy,
  SandboxCapabilities,
  SandboxHealth,
  SandboxProviderId,
  SandboxTier,
  WorkspaceMountMode,
} from '@command-center/shared';

export interface SandboxResourceLimits {
  cpuCores: number;
  memoryMb: number;
  pidsLimit: number;
  defaultTimeoutMs: number;
  maxOutputBytes: number;
}

export interface SandboxCreateSpec {
  agentId: string;
  agentSlug: string;
  workspaceHostDir: string;
  workspaceAccess: WorkspaceMountMode;
  sharedHostDir?: string | null;
  sharedAccess: WorkspaceMountMode;
  networkPolicy: NetworkPolicy;
  limits: SandboxResourceLimits;
  image?: string;
  desktopEnabled?: boolean;
}

export interface SandboxExecRequest {
  sandboxId: string;
  command: string | string[];
  runtime?: 'shell' | 'wasm';
  wasmPath?: string;
  wasmArgs?: string[];
  cwd?: string;
  env?: Record<string, string>;
  networkPolicy?: NetworkPolicy;
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  /** Optional hook allowing terminal UI layers to track active child PID / stdin. */
  onChildSpawn?: (child: import('node:child_process').ChildProcessWithoutNullStreams) => void;
}

export interface SandboxExecResponse {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  killed: boolean;
  timedOut: boolean;
  durationMs: number;
  isolationUsed: string;
}

export interface SandboxHandle {
  sandboxId: string;
  agentId: string;
  providerId: SandboxProviderId;
  tier: SandboxTier;
  state: 'created' | 'running' | 'asleep' | 'stopped' | 'error';
  vncTarget?: string | null;
  cdpTarget?: string | null;
}

/**
 * Provider-agnostic execution sandbox contract.
 * Implemented by Tier 1 (Built-in Native OS + WebAssembly), Tier 2 (Podman-first OCI),
 * and Tier 3 (Remote enterprise microVM) runners.
 *
 * Security invariant: Vault secrets are NEVER passed in SandboxCreateSpec or exec env.
 */
export interface SandboxProvider {
  readonly capabilities: SandboxCapabilities;
  checkHealth(): Promise<SandboxHealth>;
  ensureReady?(signal?: AbortSignal): Promise<{ ready: boolean; detail?: string }>;
  create(spec: SandboxCreateSpec): Promise<SandboxHandle>;
  start(sandboxId: string, signal?: AbortSignal): Promise<SandboxHandle>;
  exec(req: SandboxExecRequest): Promise<SandboxExecResponse>;
  killExec(sandboxId: string): Promise<boolean>;
  sleep(sandboxId: string): Promise<void>;
  stop(sandboxId: string, timeoutSec?: number): Promise<void>;
  destroy(sandboxId: string): Promise<void>;
  stopAll(): Promise<number>;
}
