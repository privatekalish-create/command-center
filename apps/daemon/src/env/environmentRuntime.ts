import type { AgentRecord, EnvActivityItem, EnvironmentFileEntry, TerminalSessionState } from '@command-center/shared';

export interface ExecCommandOptions {
  initiatedBy: 'agent' | 'human';
  signal?: AbortSignal;
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export interface ExecCommandResult {
  command: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  killed: boolean;
  durationMs: number;
}

export type TerminalStreamEvent =
  | { type: 'output'; data: string }
  | { type: 'state'; state: TerminalSessionState };

export interface EnvironmentFileContent {
  scope: 'workspace' | 'shared';
  path: string;
  name: string;
  size: number;
  mimeType: string;
  isBinary: boolean;
  content?: string;
  bytes?: Buffer;
}

/**
 * Future-ready isolation contract for per-agent execution environments.
 * Default implementation: `LocalEnvironmentRuntime` (native Windows 11 / Linux sandboxing).
 * A `DockerEnvironmentRuntime` can plug into this exact interface later without rewriting tools or UI.
 */
export interface EnvironmentRuntime {
  readonly kind: 'local' | 'docker' | 'sandbox';
  readonly sharedDir: string;

  // Terminal streaming, human takeover & Kill Switch
  getTerminalState(agent: AgentRecord): TerminalSessionState;
  getTerminalBuffer(agentId: string): string;
  subscribeTerminal(agent: AgentRecord, listener: (ev: TerminalStreamEvent) => void): () => void;
  setTerminalTakeover(agent: AgentRecord, enabled: boolean): TerminalSessionState;
  sendTerminalInput(agent: AgentRecord, data: string): void;
  runCommand(agent: AgentRecord, command: string, opts: ExecCommandOptions): Promise<ExecCommandResult>;
  killRunningCommand(agentId: string): boolean;
  killAll(): number;

  // Scoped workspace + mounted Shared folder
  listFiles(agent: AgentRecord, scope?: 'workspace' | 'shared' | 'all'): EnvironmentFileEntry[];
  readFile(agent: AgentRecord, scope: 'workspace' | 'shared', relPath: string): EnvironmentFileContent;
  writeFile(agent: AgentRecord, scope: 'workspace' | 'shared', relPath: string, bytes: Buffer): EnvironmentFileEntry;
  deleteFile(agent: AgentRecord, scope: 'workspace' | 'shared', relPath: string): boolean;
  ensureWatcher(agent: AgentRecord): void;

  // Activity feed
  recordActivity(item: Omit<EnvActivityItem, 'id' | 'timestamp'>): EnvActivityItem;
  listActivity(agentId: string, limit?: number): EnvActivityItem[];

  dispose(): void;
}
