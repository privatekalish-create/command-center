import {
  normalizeAgentEnvironmentConfig,
  type AgentRecord,
  type EnvActivityItem,
  type EnvironmentFileEntry,
  type TerminalSessionState,
} from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';
import type { ContainerDesktopRuntime } from './containerDesktopRuntime.js';
import type {
  EnvironmentFileContent,
  EnvironmentRuntime,
  ExecCommandOptions,
  ExecCommandResult,
  TerminalStreamEvent,
} from './environmentRuntime.js';
import type { LocalEnvironmentRuntime } from './localEnvironmentRuntime.js';

/**
 * Routes each agent's terminal, file explorer, and activity calls cleanly to either
 * `LocalEnvironmentRuntime` (`native` mode) or `ContainerDesktopRuntime` (`isolated_desktop` mode).
 */
export class CompositeEnvironmentRuntime implements EnvironmentRuntime {
  public readonly kind = 'local' as const;
  public readonly sharedDir: string;

  constructor(
    private readonly store: CommandCenterStore,
    public readonly localRuntime: LocalEnvironmentRuntime,
    public readonly desktopRuntime: ContainerDesktopRuntime,
  ) {
    this.sharedDir = localRuntime.sharedDir;
  }

  private pick(agent: AgentRecord): EnvironmentRuntime {
    const cfg = normalizeAgentEnvironmentConfig(agent.environment ?? agent.toolPolicy?.environment);
    return cfg.mode === 'isolated_desktop' ? this.desktopRuntime : this.localRuntime;
  }

  private pickById(agentId: string): EnvironmentRuntime {
    const agent = this.store.getAgent(agentId);
    if (!agent) return this.localRuntime;
    return this.pick(agent);
  }

  getTerminalState(agent: AgentRecord): TerminalSessionState {
    return this.pick(agent).getTerminalState(agent);
  }

  getTerminalBuffer(agentId: string): string {
    return this.pickById(agentId).getTerminalBuffer(agentId);
  }

  subscribeTerminal(agent: AgentRecord, listener: (ev: TerminalStreamEvent) => void): () => void {
    return this.pick(agent).subscribeTerminal(agent, listener);
  }

  setTerminalTakeover(agent: AgentRecord, enabled: boolean): TerminalSessionState {
    return this.pick(agent).setTerminalTakeover(agent, enabled);
  }

  sendTerminalInput(agent: AgentRecord, data: string): void {
    this.pick(agent).sendTerminalInput(agent, data);
  }

  runCommand(agent: AgentRecord, command: string, opts: ExecCommandOptions): Promise<ExecCommandResult> {
    return this.pick(agent).runCommand(agent, command, opts);
  }

  killRunningCommand(agentId: string): boolean {
    const a = this.localRuntime.killRunningCommand(agentId);
    const b = this.desktopRuntime.killRunningCommand(agentId);
    return a || b;
  }

  killAll(): number {
    return this.localRuntime.killAll() + this.desktopRuntime.killAll();
  }

  listFiles(agent: AgentRecord, scope?: 'workspace' | 'shared' | 'all'): EnvironmentFileEntry[] {
    return this.pick(agent).listFiles(agent, scope);
  }

  readFile(agent: AgentRecord, scope: 'workspace' | 'shared', relPath: string): EnvironmentFileContent {
    return this.pick(agent).readFile(agent, scope, relPath);
  }

  writeFile(agent: AgentRecord, scope: 'workspace' | 'shared', relPath: string, bytes: Buffer): EnvironmentFileEntry {
    return this.pick(agent).writeFile(agent, scope, relPath, bytes);
  }

  deleteFile(agent: AgentRecord, scope: 'workspace' | 'shared', relPath: string): boolean {
    return this.pick(agent).deleteFile(agent, scope, relPath);
  }

  ensureWatcher(agent: AgentRecord): void {
    this.pick(agent).ensureWatcher(agent);
  }

  recordActivity(item: Omit<EnvActivityItem, 'id' | 'timestamp'>): EnvActivityItem {
    return this.pickById(item.agentId).recordActivity(item);
  }

  listActivity(agentId: string, limit = 100): EnvActivityItem[] {
    const merged = [
      ...this.localRuntime.listActivity(agentId, limit),
      ...this.desktopRuntime.listActivity(agentId, limit),
    ];
    return merged.sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, limit);
  }

  dispose(): void {
    this.localRuntime.dispose();
    this.desktopRuntime.dispose();
  }
}
