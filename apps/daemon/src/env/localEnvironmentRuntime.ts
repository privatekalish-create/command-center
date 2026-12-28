import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type {
  AgentRecord,
  EnvActivityItem,
  EnvironmentFileEntry,
  NetworkPolicy,
  TerminalSessionState,
} from '@command-center/shared';
import { killProcessTree } from '../providers/processUtils.js';
import type { EventBus } from '../runtime/eventBus.js';
import { SandboxViolationError } from '../runtime/workspaceManager.js';
import type { SecretRedactor } from '../vault/secretRedactor.js';
import type {
  EnvironmentFileContent,
  EnvironmentRuntime,
  ExecCommandOptions,
  ExecCommandResult,
  TerminalStreamEvent,
} from './environmentRuntime.js';
import { Tier1BuiltinProvider } from './tier1BuiltinProvider.js';

const MAX_BUFFER_CHARS = 64 * 1024;
const MAX_ACTIVITY_PER_AGENT = 200;
const RECENT_HIGHLIGHT_MS = 10 * 60_000;

interface TerminalSessionInternal {
  agentId: string;
  cwd: string;
  shellLabel: string;
  controlMode: 'agent' | 'human_takeover';
  runningCommand: string | null;
  runningChild: ChildProcessWithoutNullStreams | null;
  buffer: string;
  lineDraft: string;
  history: string[];
  historyIdx: number;
  listeners: Set<(ev: TerminalStreamEvent) => void>;
  updatedAt: string;
}

const MIME_MAP: Record<string, string> = {
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.tsx': 'text/plain; charset=utf-8',
  '.jsx': 'text/plain; charset=utf-8',
  '.py': 'text/plain; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.sql': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
};

function inferMime(filePath: string): string {
  return MIME_MAP[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

function isWithinBase(baseReal: string, target: string): boolean {
  const rel = path.relative(baseReal, target);
  if (rel === '') return true;
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function resolveContainedPath(rootDir: string, rawRelPath: string): string {
  if (rawRelPath.includes('\0')) {
    throw new SandboxViolationError('Null byte rejected in path');
  }
  const normalized = rawRelPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (path.isAbsolute(rawRelPath) || rawRelPath.replace(/\\/g, '/').startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw new SandboxViolationError(`Absolute or drive-qualified path rejected: ${rawRelPath}`);
  }
  if (normalized.split('/').some((seg) => seg === '..')) {
    throw new SandboxViolationError(`Path traversal rejected: ${rawRelPath}`);
  }

  fs.mkdirSync(rootDir, { recursive: true });
  const baseReal = fs.realpathSync(rootDir);
  const resolved = normalized ? path.resolve(baseReal, normalized) : baseReal;
  if (!isWithinBase(baseReal, resolved)) {
    throw new SandboxViolationError(`Path escape outside sandbox rejected: ${rawRelPath}`);
  }

  if (fs.existsSync(resolved)) {
    const targetReal = fs.realpathSync(resolved);
    if (!isWithinBase(baseReal, targetReal)) {
      throw new SandboxViolationError(`Symlink escape outside sandbox rejected: ${rawRelPath}`);
    }
    return targetReal;
  }

  let ancestor = path.dirname(resolved);
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  if (fs.existsSync(ancestor)) {
    const ancestorReal = fs.realpathSync(ancestor);
    if (!isWithinBase(baseReal, ancestorReal)) {
      throw new SandboxViolationError(`Ancestor symlink escape rejected: ${rawRelPath}`);
    }
  }
  return resolved;
}

export class LocalEnvironmentRuntime implements EnvironmentRuntime {
  public readonly kind = 'local' as const;
  public readonly sharedDir: string;

  private sessions = new Map<string, TerminalSessionInternal>();
  private sandboxIds = new Map<string, string>();
  private activityByAgent = new Map<string, EnvActivityItem[]>();
  private watchers = new Map<string, fs.FSWatcher>();
  private sharedWatcher: fs.FSWatcher | null = null;
  private recentChanges = new Map<string, { action: 'created' | 'modified'; at: number }>();
  public readonly tier1Provider: Tier1BuiltinProvider;

  constructor(
    dataDir: string,
    private readonly eventBus: EventBus,
    private readonly redactor?: SecretRedactor,
    tier1Provider?: Tier1BuiltinProvider,
  ) {
    this.sharedDir = path.join(dataDir, 'shared');
    fs.mkdirSync(this.sharedDir, { recursive: true });
    this.tier1Provider = tier1Provider ?? new Tier1BuiltinProvider(redactor);
  }

  private async ensureTier1Sandbox(agent: AgentRecord, networkPolicy?: NetworkPolicy): Promise<string> {
    const existing = this.sandboxIds.get(agent.id);
    if (existing) return existing;
    const handle = await this.tier1Provider.create({
      agentId: agent.id,
      agentSlug: agent.slug,
      workspaceHostDir: this.getWorkspaceFilesDir(agent),
      workspaceAccess: 'read-write',
      sharedHostDir: this.sharedDir,
      sharedAccess: 'read-write',
      networkPolicy: networkPolicy ?? { mode: 'full', hosts: [] },
      limits: {
        cpuCores: 2,
        memoryMb: 512,
        pidsLimit: 256,
        defaultTimeoutMs: 60_000,
        maxOutputBytes: 128 * 1024,
      },
    });
    this.sandboxIds.set(agent.id, handle.sandboxId);
    return handle.sandboxId;
  }

  async runWasmModule(
    agent: AgentRecord,
    relWasmPath: string,
    opts?: {
      args?: string[];
      timeoutMs?: number;
      maxOutputBytes?: number;
      signal?: AbortSignal;
      networkPolicy?: NetworkPolicy;
    },
  ): Promise<ExecCommandResult & { timedOut: boolean; isolationUsed: string }> {
    const sandboxId = await this.ensureTier1Sandbox(agent, opts?.networkPolicy);
    const res = await this.tier1Provider.exec({
      sandboxId,
      runtime: 'wasm',
      command: relWasmPath,
      wasmPath: relWasmPath,
      wasmArgs: opts?.args,
      networkPolicy: opts?.networkPolicy ?? { mode: 'none', hosts: [] },
      timeoutMs: opts?.timeoutMs,
      maxOutputBytes: opts?.maxOutputBytes,
      signal: opts?.signal,
    });
    this.recordActivity({
      agentId: agent.id,
      category: 'terminal',
      title: `WASM (${res.isolationUsed}): ${relWasmPath.slice(0, 50)}`,
      detail: `exit=${res.exitCode ?? 'killed'} (${res.durationMs}ms)`,
      status: res.killed ? 'warning' : res.exitCode === 0 ? 'ok' : 'error',
    });
    return {
      command: `wasm:${relWasmPath}`,
      exitCode: res.exitCode,
      stdout: res.stdout,
      stderr: res.stderr,
      killed: res.killed,
      timedOut: res.timedOut,
      durationMs: res.durationMs,
      isolationUsed: res.isolationUsed,
    };
  }

  private scrub(text: string): string {
    return this.redactor ? this.redactor.redact(text) : text;
  }

  private getWorkspaceFilesDir(agent: AgentRecord): string {
    const dir = path.join(agent.workspacePath, 'files');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private getScopeRoot(agent: AgentRecord, scope: 'workspace' | 'shared', write = false): string {
    if (scope === 'shared') {
      const mode = agent.environment?.mountSharedFolder;
      if (mode === 'none') {
        throw new SandboxViolationError(
          `Shared folder access is disabled for ${agent.name} (mountSharedFolder=none).`,
        );
      }
      if (write && mode === 'read-only') {
        throw new SandboxViolationError(
          `Shared folder is mounted read-only for ${agent.name} (mountSharedFolder=read-only).`,
        );
      }
      return this.sharedDir;
    }
    return this.getWorkspaceFilesDir(agent);
  }

  private ensureSession(agent: AgentRecord): TerminalSessionInternal {
    let sess = this.sessions.get(agent.id);
    if (!sess) {
      const cwd = this.getWorkspaceFilesDir(agent);
      const isWin = process.platform === 'win32';
      sess = {
        agentId: agent.id,
        cwd,
        shellLabel: isWin ? 'powershell.exe' : '/bin/sh',
        controlMode: 'agent',
        runningCommand: null,
        runningChild: null,
        buffer: `\x1b[36m[Command Center Local Sandbox]\x1b[0m cwd=${cwd}\r\n\x1b[90mShared dir: ${this.sharedDir}\x1b[0m\r\n`,
        lineDraft: '',
        history: [],
        historyIdx: 0,
        listeners: new Set(),
        updatedAt: new Date().toISOString(),
      };
      this.sessions.set(agent.id, sess);
    }
    return sess;
  }

  private toState(sess: TerminalSessionInternal): TerminalSessionState {
    return {
      agentId: sess.agentId,
      cwd: sess.cwd,
      shell: sess.shellLabel,
      active: sess.listeners.size > 0 || sess.runningChild !== null,
      controlMode: sess.controlMode,
      runningCommand: sess.runningCommand,
      runningPid: sess.runningChild?.pid ?? null,
      runtimeKind: 'local',
      updatedAt: sess.updatedAt,
    };
  }

  private emitTerminalState(sess: TerminalSessionInternal): TerminalSessionState {
    sess.updatedAt = new Date().toISOString();
    const state = this.toState(sess);
    this.eventBus.emitEvent({ type: 'terminal_state', data: state });
    for (const fn of sess.listeners) {
      try {
        fn({ type: 'state', state });
      } catch {
        // ignore listener error
      }
    }
    return state;
  }

  private appendOutput(sess: TerminalSessionInternal, rawChunk: string): void {
    const safe = this.scrub(rawChunk).replace(/\r?\n/g, '\r\n');
    sess.buffer += safe;
    if (sess.buffer.length > MAX_BUFFER_CHARS) {
      sess.buffer = sess.buffer.slice(-MAX_BUFFER_CHARS);
    }
    for (const fn of sess.listeners) {
      try {
        fn({ type: 'output', data: safe });
      } catch {
        // ignore listener error
      }
    }
  }

  getTerminalState(agent: AgentRecord): TerminalSessionState {
    return this.toState(this.ensureSession(agent));
  }

  getTerminalBuffer(agentId: string): string {
    return this.sessions.get(agentId)?.buffer ?? '';
  }

  subscribeTerminal(agent: AgentRecord, listener: (ev: TerminalStreamEvent) => void): () => void {
    const sess = this.ensureSession(agent);
    sess.listeners.add(listener);
    this.emitTerminalState(sess);
    return () => {
      sess.listeners.delete(listener);
      this.emitTerminalState(sess);
    };
  }

  private promptStr(sess: TerminalSessionInternal): string {
    const base = path.basename(sess.cwd) || 'files';
    return `\x1b[33m${base}>\x1b[0m `;
  }

  setTerminalTakeover(agent: AgentRecord, enabled: boolean): TerminalSessionState {
    const sess = this.ensureSession(agent);
    sess.controlMode = enabled ? 'human_takeover' : 'agent';
    sess.lineDraft = '';
    if (enabled) {
      this.appendOutput(sess, `\r\n\x1b[33m[Operator took over terminal]\x1b[0m\r\n`);
      if (!sess.runningChild) this.appendOutput(sess, this.promptStr(sess));
    } else {
      this.appendOutput(sess, `\r\n\x1b[32m[Terminal handed back to agent]\x1b[0m\r\n`);
    }
    this.recordActivity({
      agentId: agent.id,
      category: 'terminal',
      title: enabled ? 'Terminal Take Over enabled' : 'Terminal handed back',
      detail: sess.cwd,
      status: 'info',
    });
    return this.emitTerminalState(sess);
  }

  sendTerminalInput(agent: AgentRecord, data: string): void {
    const sess = this.ensureSession(agent);
    if (sess.controlMode !== 'human_takeover') return;

    // Ctrl+C always kills active command
    if (data.includes('\x03')) {
      if (sess.runningChild) {
        this.appendOutput(sess, '^C\r\n');
        this.killRunningCommand(agent.id);
      } else {
        sess.lineDraft = '';
        this.appendOutput(sess, `^C\r\n${this.promptStr(sess)}`);
      }
      return;
    }

    // If a child command is currently running, forward stdin directly
    if (sess.runningChild && sess.runningChild.stdin.writable) {
      try {
        sess.runningChild.stdin.write(data.replace(/\r/g, '\n'));
        this.appendOutput(sess, data.replace(/\r/g, '\r\n'));
      } catch {
        // ignore closed stdin
      }
      return;
    }

    // Simple interactive line editor when idle
    if (data === '\x0c') {
      // Ctrl+L clear
      sess.buffer = '';
      for (const fn of sess.listeners) {
        fn({ type: 'output', data: `\x1b[2J\x1b[H${this.promptStr(sess)}${sess.lineDraft}` });
      }
      return;
    }

    if (data === '\x1b[A') {
      // Up arrow history
      if (sess.history.length > 0 && sess.historyIdx > 0) {
        sess.historyIdx -= 1;
        const cmd = sess.history[sess.historyIdx];
        this.appendOutput(sess, `\r\x1b[2K${this.promptStr(sess)}${cmd}`);
        sess.lineDraft = cmd;
      }
      return;
    }

    if (data === '\x1b[B') {
      // Down arrow history
      if (sess.historyIdx < sess.history.length - 1) {
        sess.historyIdx += 1;
        const cmd = sess.history[sess.historyIdx];
        this.appendOutput(sess, `\r\x1b[2K${this.promptStr(sess)}${cmd}`);
        sess.lineDraft = cmd;
      } else {
        sess.historyIdx = sess.history.length;
        sess.lineDraft = '';
        this.appendOutput(sess, `\r\x1b[2K${this.promptStr(sess)}`);
      }
      return;
    }

    for (const ch of data) {
      if (ch === '\r' || ch === '\n') {
        const cmd = sess.lineDraft.trim();
        sess.lineDraft = '';
        this.appendOutput(sess, '\r\n');
        if (!cmd) {
          this.appendOutput(sess, this.promptStr(sess));
          continue;
        }
        sess.history.push(cmd);
        if (sess.history.length > 50) sess.history.shift();
        sess.historyIdx = sess.history.length;

        // Handle sandboxed `cd <rel>` locally
        if (/^cd\s+/i.test(cmd)) {
          const targetArg = cmd.slice(3).trim().replace(/^["']|["']$/g, '');
          try {
            const filesRoot = this.getWorkspaceFilesDir(agent);
            const relFromRoot = path.relative(filesRoot, path.resolve(sess.cwd, targetArg));
            if (relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
              throw new SandboxViolationError('Cannot cd outside agent workspace files/ directory.');
            }
            const nextDir = resolveContainedPath(filesRoot, relFromRoot);
            if (!fs.existsSync(nextDir) || !fs.statSync(nextDir).isDirectory()) {
              this.appendOutput(sess, `\x1b[31mDirectory not found: ${targetArg}\x1b[0m\r\n`);
            } else {
              sess.cwd = nextDir;
            }
          } catch (err) {
            this.appendOutput(sess, `\x1b[31m${err instanceof Error ? err.message : String(err)}\x1b[0m\r\n`);
          }
          this.emitTerminalState(sess);
          this.appendOutput(sess, this.promptStr(sess));
          continue;
        }

        void this.runCommand(agent, cmd, { initiatedBy: 'human' }).finally(() => {
          if (sess.controlMode === 'human_takeover' && !sess.runningChild) {
            this.appendOutput(sess, this.promptStr(sess));
          }
        });
      } else if (ch === '\x7f' || ch === '\b') {
        if (sess.lineDraft.length > 0) {
          sess.lineDraft = sess.lineDraft.slice(0, -1);
          for (const fn of sess.listeners) {
            fn({ type: 'output', data: '\b \b' });
          }
        }
      } else if (ch >= ' ') {
        sess.lineDraft += ch;
        for (const fn of sess.listeners) {
          fn({ type: 'output', data: ch });
        }
      }
    }
  }

  async runCommand(agent: AgentRecord, command: string, opts: ExecCommandOptions): Promise<ExecCommandResult> {
    const sess = this.ensureSession(agent);
    const trimmed = command.trim();
    if (!trimmed) {
      return { command: '', exitCode: 0, stdout: '', stderr: '', killed: false, durationMs: 0 };
    }
    if (opts.initiatedBy === 'agent' && sess.controlMode === 'human_takeover') {
      throw new Error('Terminal is currently taken over by the operator. Hand back terminal control first.');
    }
    if (sess.runningChild) {
      throw new Error(`Another command is already running in ${agent.name}'s terminal: ${sess.runningCommand}`);
    }

    const startedAt = Date.now();
    const headerColor = opts.initiatedBy === 'agent' ? '\x1b[32m' : '\x1b[36m';
    this.appendOutput(sess, `${headerColor}[${opts.initiatedBy.toUpperCase()}] $\x1b[0m ${trimmed}\r\n`);

    const maxBytes = opts.maxOutputBytes ?? 128 * 1024;
    const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? 60_000, 1_000), 300_000);
    const sandboxId = await this.ensureTier1Sandbox(agent);
    let spawnedChild: ChildProcessWithoutNullStreams | null = null;

    const res = await this.tier1Provider.exec({
      sandboxId,
      runtime: 'shell',
      command: trimmed,
      cwd: sess.cwd,
      env: {
        CC_AGENT_ID: agent.id,
        CC_AGENT_SLUG: agent.slug,
        CC_WORKSPACE_FILES: this.getWorkspaceFilesDir(agent),
        CC_SHARED_DIR: this.sharedDir,
      },
      networkPolicy: { mode: 'full', hosts: [] },
      timeoutMs,
      maxOutputBytes: maxBytes,
      signal: opts.signal,
      onChildSpawn: (child) => {
        spawnedChild = child;
        sess.runningCommand = trimmed;
        sess.runningChild = child;
        this.emitTerminalState(sess);
      },
      onStdout: (txt) => {
        this.appendOutput(sess, txt);
      },
      onStderr: (txt) => {
        this.appendOutput(sess, `\x1b[31m${txt}\x1b[0m`);
      },
    });

    if (spawnedChild && sess.runningChild === spawnedChild) {
      sess.runningChild = null;
      sess.runningCommand = null;
      this.emitTerminalState(sess);
    }

    const durationMs = res.durationMs || Date.now() - startedAt;
    if (res.killed) {
      this.appendOutput(sess, `\x1b[31m[Command terminated after ${durationMs}ms]\x1b[0m\r\n`);
    } else if (res.exitCode !== 0) {
      this.appendOutput(sess, `\x1b[90m[exit ${res.exitCode ?? 'null'} · ${durationMs}ms]\x1b[0m\r\n`);
    }

    this.recordActivity({
      agentId: agent.id,
      category: 'terminal',
      title: res.killed ? `Killed: ${trimmed.slice(0, 60)}` : `Ran: ${trimmed.slice(0, 60)}`,
      detail: `exit=${res.exitCode ?? 'killed'} (${durationMs}ms · ${res.isolationUsed})`,
      status: res.killed ? 'warning' : res.exitCode === 0 ? 'ok' : 'error',
    });

    return {
      command: trimmed,
      exitCode: res.exitCode,
      stdout: this.scrub(res.stdout),
      stderr: this.scrub(res.stderr),
      killed: res.killed,
      durationMs,
    };
  }

  killRunningCommand(agentId: string): boolean {
    const sess = this.sessions.get(agentId);
    const sandboxId = this.sandboxIds.get(agentId);
    if (sandboxId) {
      void this.tier1Provider.killExec(sandboxId);
    }
    if (!sess?.runningChild) return false;
    const child = sess.runningChild;
    sess.runningChild = null;
    sess.runningCommand = null;
    killProcessTree(child);
    this.appendOutput(sess, `\r\n\x1b[31m[Killed by Kill Switch]\x1b[0m\r\n`);
    this.emitTerminalState(sess);
    this.recordActivity({
      agentId,
      category: 'terminal',
      title: 'Running command killed',
      detail: 'Terminated via Kill Switch',
      status: 'warning',
    });
    return true;
  }

  killAll(): number {
    let count = 0;
    for (const agentId of Array.from(this.sessions.keys())) {
      if (this.killRunningCommand(agentId)) count += 1;
    }
    void this.tier1Provider.stopAll();
    return count;
  }

  // -------------------------------------------------------------------------
  // Scoped Workspace + Mounted Shared Folder
  // -------------------------------------------------------------------------

  private walkFiles(rootDir: string, scope: 'workspace' | 'shared', agentId: string): EnvironmentFileEntry[] {
    if (!fs.existsSync(rootDir)) return [];
    const results: EnvironmentFileEntry[] = [];
    const now = Date.now();

    const walk = (dir: string, relPrefix: string, depth: number) => {
      if (depth > 4 || results.length > 300) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        let safePath: string;
        let stat: fs.Stats;
        try {
          safePath = resolveContainedPath(rootDir, rel);
          stat = fs.statSync(safePath);
        } catch {
          continue;
        }
        const changeKey = `${scope}:${scope === 'shared' ? 'global' : agentId}:${rel}`;
        const recent = this.recentChanges.get(changeKey);
        const recentAction = recent && now - recent.at < RECENT_HIGHLIGHT_MS ? recent.action : null;
        results.push({
          scope,
          path: rel,
          name: entry.name,
          size: stat.size,
          isDirectory: entry.isDirectory(),
          updatedAt: stat.mtime.toISOString(),
          recentAction,
        });
        if (entry.isDirectory()) {
          walk(safePath, rel, depth + 1);
        }
      }
    };

    walk(rootDir, '', 0);
    return results.sort((a, b) => a.path.localeCompare(b.path));
  }

  listFiles(agent: AgentRecord, scope: 'workspace' | 'shared' | 'all' = 'all'): EnvironmentFileEntry[] {
    this.ensureWatcher(agent);
    const out: EnvironmentFileEntry[] = [];
    if (scope === 'workspace' || scope === 'all') {
      out.push(...this.walkFiles(this.getWorkspaceFilesDir(agent), 'workspace', agent.id));
    }
    if (scope === 'shared' || scope === 'all') {
      const mode = agent.environment?.mountSharedFolder;
      if (scope === 'shared' && mode === 'none') {
        throw new SandboxViolationError(
          `Shared folder access is disabled for ${agent.name} (mountSharedFolder=none).`,
        );
      }
      if (mode !== 'none') {
        out.push(...this.walkFiles(this.sharedDir, 'shared', agent.id));
      }
    }
    return out;
  }

  readFile(agent: AgentRecord, scope: 'workspace' | 'shared', relPath: string): EnvironmentFileContent {
    const root = this.getScopeRoot(agent, scope);
    const target = resolveContainedPath(root, relPath);
    if (!fs.existsSync(target)) {
      const err = new Error(`File not found: ${relPath}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    const stat = fs.statSync(target);
    if (stat.isDirectory()) {
      const err = new Error(`Path is a directory: ${relPath}`) as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }
    if (stat.size > 15 * 1024 * 1024) {
      const err = new Error('File exceeds 15 MB download limit') as Error & { statusCode?: number };
      err.statusCode = 413;
      throw err;
    }
    const bytes = fs.readFileSync(target);
    const mimeType = inferMime(target);
    const isBinary = mimeType.startsWith('image/') || mimeType === 'application/pdf' || bytes.subarray(0, 512).includes(0);
    return {
      scope,
      path: relPath.replace(/\\/g, '/'),
      name: path.basename(target),
      size: stat.size,
      mimeType,
      isBinary,
      content: isBinary ? undefined : bytes.subarray(0, 512 * 1024).toString('utf-8'),
      bytes,
    };
  }

  writeFile(agent: AgentRecord, scope: 'workspace' | 'shared', relPath: string, bytes: Buffer): EnvironmentFileEntry {
    const root = this.getScopeRoot(agent, scope, true);
    const rootReal = fs.realpathSync(root);
    const target = resolveContainedPath(root, relPath);
    if (path.resolve(target) === rootReal) {
      throw new SandboxViolationError('Cannot overwrite the root directory');
    }
    const existed = fs.existsSync(target);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const verified = resolveContainedPath(root, relPath);
    fs.writeFileSync(verified, bytes);
    const normRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const action = existed ? 'modified' : 'created';
    this.recentChanges.set(`${scope}:${scope === 'shared' ? 'global' : agent.id}:${normRel}`, { action, at: Date.now() });
    this.eventBus.emitEvent({
      type: 'env_file_changed',
      data: { agentId: agent.id, scope, path: normRel, event: action, timestamp: new Date().toISOString() },
    });
    this.recordActivity({
      agentId: agent.id,
      category: 'file',
      title: `${existed ? 'Updated' : 'Created'} ${scope}:${normRel}`,
      detail: `${bytes.length} bytes`,
      status: 'ok',
    });
    const stat = fs.statSync(verified);
    return {
      scope,
      path: normRel,
      name: path.basename(verified),
      size: stat.size,
      isDirectory: false,
      updatedAt: stat.mtime.toISOString(),
      recentAction: action,
    };
  }

  deleteFile(agent: AgentRecord, scope: 'workspace' | 'shared', relPath: string): boolean {
    const root = this.getScopeRoot(agent, scope, true);
    const target = resolveContainedPath(root, relPath);
    if (path.resolve(target) === path.resolve(fs.realpathSync(root))) {
      throw new SandboxViolationError('Cannot delete root directory');
    }
    if (!fs.existsSync(target)) return false;
    const stat = fs.statSync(target);
    if (stat.isDirectory()) {
      throw new SandboxViolationError('Refusing to recursively delete directory');
    }
    fs.unlinkSync(target);
    const normRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    this.eventBus.emitEvent({
      type: 'env_file_changed',
      data: { agentId: agent.id, scope, path: normRel, event: 'deleted', timestamp: new Date().toISOString() },
    });
    this.recordActivity({
      agentId: agent.id,
      category: 'file',
      title: `Deleted ${scope}:${normRel}`,
      detail: 'Removed from sandbox',
      status: 'warning',
    });
    return true;
  }

  ensureWatcher(agent: AgentRecord): void {
    if (!this.watchers.has(agent.id)) {
      const filesDir = this.getWorkspaceFilesDir(agent);
      try {
        const w = fs.watch(filesDir, { recursive: true }, (_ev, filename) => {
          if (!filename) return;
          const normRel = filename.replace(/\\/g, '/');
          if (normRel.startsWith('.')) return;
          const exists = fs.existsSync(path.join(filesDir, normRel));
          const eventType: 'created' | 'modified' | 'deleted' = exists
            ? this.recentChanges.has(`workspace:${agent.id}:${normRel}`)
              ? 'modified'
              : 'created'
            : 'deleted';
          if (eventType !== 'deleted') {
            this.recentChanges.set(`workspace:${agent.id}:${normRel}`, { action: eventType, at: Date.now() });
          }
          this.eventBus.emitEvent({
            type: 'env_file_changed',
            data: { agentId: agent.id, scope: 'workspace', path: normRel, event: eventType, timestamp: new Date().toISOString() },
          });
        });
        this.watchers.set(agent.id, w);
      } catch {
        // recursive watch unsupported on some filesystems
      }
    }

    if (!this.sharedWatcher) {
      try {
        this.sharedWatcher = fs.watch(this.sharedDir, { recursive: true }, (_ev, filename) => {
          if (!filename) return;
          const normRel = filename.replace(/\\/g, '/');
          if (normRel.startsWith('.')) return;
          const exists = fs.existsSync(path.join(this.sharedDir, normRel));
          const eventType: 'created' | 'modified' | 'deleted' = exists ? 'modified' : 'deleted';
          if (eventType !== 'deleted') {
            this.recentChanges.set(`shared:global:${normRel}`, { action: 'modified', at: Date.now() });
          }
          this.eventBus.emitEvent({
            type: 'env_file_changed',
            data: { agentId: '*', scope: 'shared', path: normRel, event: eventType, timestamp: new Date().toISOString() },
          });
        });
      } catch {
        // ignore
      }
    }
  }

  // -------------------------------------------------------------------------
  // Activity Feed Ring Buffer
  // -------------------------------------------------------------------------

  recordActivity(item: Omit<EnvActivityItem, 'id' | 'timestamp'>): EnvActivityItem {
    const full: EnvActivityItem = {
      id: `act-${crypto.randomUUID().slice(0, 10)}`,
      timestamp: new Date().toISOString(),
      ...item,
      detail: this.scrub(item.detail).slice(0, 280),
    };
    const list = this.activityByAgent.get(item.agentId) ?? [];
    list.unshift(full);
    if (list.length > MAX_ACTIVITY_PER_AGENT) list.length = MAX_ACTIVITY_PER_AGENT;
    this.activityByAgent.set(item.agentId, list);
    this.eventBus.emitEvent({ type: 'env_activity', data: full });
    return full;
  }

  listActivity(agentId: string, limit = 100): EnvActivityItem[] {
    return (this.activityByAgent.get(agentId) ?? []).slice(0, limit);
  }

  dispose(): void {
    this.killAll();
    for (const w of this.watchers.values()) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    this.watchers.clear();
    if (this.sharedWatcher) {
      try {
        this.sharedWatcher.close();
      } catch {
        // ignore
      }
      this.sharedWatcher = null;
    }
  }
}
