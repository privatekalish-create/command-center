import crypto from 'node:crypto';
import path from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  APP_VERSION,
  GoogleAcpConfigSchema,
  type ModelCatalogEntry,
  type ProviderRuntimeProbe,
  type ReasoningEffort,
} from '@command-center/shared';
import { findCatalogModel, getFamilyMeta } from './providerCatalog.js';
import { killProcessTree, probeCliRuntime, resolveSpawnTarget } from './processUtils.js';
import { SlotSemaphore } from './slotSemaphore.js';
import type {
  AgentTurnRequest,
  HealthCheckResult,
  ModelProviderAdapter,
  ProviderCapabilities,
  SlotMetrics,
  TurnEvent,
} from './types.js';

interface JsonRpcMessage {
  jsonrpc: '2.0';
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
}

interface ActiveTurnSink {
  events: AsyncEventQueue<TurnEvent>;
  onToolAuthorization: AgentTurnRequest['onToolAuthorization'];
}

interface PooledAcpSession {
  key: string;
  agentId: string;
  fingerprint: string;
  child: ChildProcessWithoutNullStreams;
  sessionId: string | null;
  alive: boolean;
  busy: boolean;
  turnCount: number;
  lastUsedAt: number;
  stderrBuf: string;
  nextRpcId: number;
  pending: Map<number, { resolve: (r: Record<string, unknown>) => void; reject: (e: Error) => void }>;
  bridgeSessionKey: string | null;
  disposeBridge: (() => void) | null;
  supportsImageBlocks: boolean;
  activeSink: ActiveTurnSink | null;
  disposed: boolean;
}

class AsyncEventQueue<T> {
  private items: T[] = [];
  private waiters: Array<(value: IteratorResult<T>) => void> = [];
  private ended = false;

  push(item: T): void {
    if (this.ended) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: item, done: false });
    } else {
      this.items.push(item);
    }
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    while (this.waiters.length > 0) {
      this.waiters.shift()!({ value: undefined as unknown as T, done: true });
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T> {
    while (true) {
      if (this.items.length > 0) {
        yield this.items.shift()!;
        continue;
      }
      if (this.ended) return;
      const next = await new Promise<IteratorResult<T>>((resolve) => this.waiters.push(resolve));
      if (next.done) return;
      yield next.value;
    }
  }
}

function resolveCanonicalAcpToolName(name: unknown, kind: unknown, title: unknown): string {
  const isCleanIdent = (v: unknown): v is string =>
    typeof v === 'string' && /^[a-zA-Z0-9_.:-]{1,64}$/.test(v.trim());
  if (isCleanIdent(name)) return name.trim();
  if (typeof title === 'string') {
    const mcpMatch = title.trim().match(/^MCP\s+Tool\s+([a-zA-Z0-9_.:-]{1,64})$/i);
    if (mcpMatch) return mcpMatch[1];
  }
  if (typeof kind === 'string' && kind.trim()) {
    const k = kind.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_');
    const mapped: Record<string, string> = {
      execute: 'acp_execute',
      exec: 'acp_execute',
      shell: 'acp_execute',
      read: 'acp_read',
      edit: 'acp_edit',
      write: 'acp_edit',
      delete: 'acp_delete',
      search: 'acp_search',
      fetch: 'acp_fetch',
    };
    return mapped[k] ?? `acp_${k.slice(0, 48)}`;
  }
  if (isCleanIdent(title)) return title.trim();
  return 'acp_tool';
}

function attachLineReader(stream: NodeJS.ReadableStream, onLine: (line: string) => void): void {
  let buffer = '';
  stream.on('data', (chunk: Buffer | string) => {
    buffer += chunk.toString('utf-8');
    let newlineIdx = buffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const line = buffer.slice(0, newlineIdx).trim();
      buffer = buffer.slice(newlineIdx + 1);
      if (line) onLine(line);
      newlineIdx = buffer.indexOf('\n');
    }
  });
}

function killQuietly(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.killed || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(resolveTimer);
      resolve();
    };
    child.once('exit', finish);
    killProcessTree(child);
    const resolveTimer = setTimeout(finish, 1800);
    resolveTimer.unref?.();
  });
}

function computeFingerprint(params: {
  systemPrompt: string;
  workspaceDir: string;
  model: string;
  reasoningEffort: string;
  toolSignature: string;
  bridgeTools: boolean;
}): string {
  // Strip per-turn wall-clock timestamp so pooled sessions only invalidate when
  // SOUL.md, AGENTS.md, MEMORY.md, skills, vault handles, model, or tools actually change.
  const stableSystemPrompt = params.systemPrompt.replace(/^Current Time: .*$/gm, 'Current Time: <stable>');
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ ...params, systemPrompt: stableSystemPrompt }), 'utf8')
    .digest('hex');
}

function resolveAcpOptionValue(
  options: Array<{ value?: string; id?: string; modelId?: string; name?: string }>,
  target: string,
  aliases: Record<string, string[]> = {},
): string | null {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const t = target.trim().toLowerCase();
  const tNorm = norm(t);
  const candidates = [t, ...(aliases[t] ?? [])];
  const candidateNorms = new Set(candidates.map(norm));

  const valOf = (o: { value?: string; id?: string; modelId?: string }) =>
    String(o.value ?? o.modelId ?? o.id ?? '').trim();

  // 1. Exact value match
  for (const o of options) {
    const v = valOf(o);
    if (v && v.toLowerCase() === t) return v;
  }
  // 2. Alias exact value/name match
  for (const o of options) {
    const v = valOf(o);
    const n = String(o.name ?? '').trim().toLowerCase();
    if (v && (candidates.includes(v.toLowerCase()) || candidates.includes(n))) return v;
  }
  // 3. Normalized match (e.g. "gemini-4-neon" vs "Gemini Neon", "claude-opus-5-5" vs "Claude Opus 5.5")
  const tNoNum = norm(t.replace(/-\d+-/g, '-'));
  for (const o of options) {
    const v = valOf(o);
    const n = String(o.name ?? '');
    if (!v) continue;
    if (
      candidateNorms.has(norm(v)) ||
      candidateNorms.has(norm(n)) ||
      norm(v) === tNorm ||
      norm(n) === tNorm ||
      norm(n) === tNoNum
    ) {
      return v;
    }
  }
  return null;
}

const EFFORT_ALIASES: Record<string, string[]> = {
  none: ['off', 'none', 'disabled'],
  minimal: ['minimal', 'min', 'low'],
  low: ['low'],
  medium: ['medium', 'med'],
  high: ['high'],
  xhigh: ['xhigh', 'extra', 'extra high'],
  max: ['max', 'maximum'],
};

function normalizeAcpError(rawMessage: string, isAgy: boolean, isGemini: boolean): { code: string; message: string } {
  const msg = rawMessage.trim();
  if (/authentication required|-32000|not logged in|please sign in|unauthorized/i.test(msg)) {
    return {
      code: 'auth_expired',
      message: isAgy
        ? 'Antigravity CLI is not signed in. Click Sign In (or run "agy acp --login") to authenticate your Google account.'
        : msg,
    };
  }
  if (isGemini && /no longer supported for gemini code assist for individuals/i.test(msg)) {
    return {
      code: 'acp_deprecated_client',
      message: `${msg} — Switch this provider to Google Antigravity CLI (command: agy, args: ["acp"]) in Settings > Providers.`,
    };
  }
  return { code: 'acp_turn_error', message: msg };
}

export class GoogleAcpAdapter implements ModelProviderAdapter {
  public readonly id: string;
  public readonly name: string;
  public readonly kind = 'google_acp' as const;
  public readonly capabilities: ProviderCapabilities = {
    streaming: true,
    nativeToolLoop: true,
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: true,
    maxContextTokens: 200_000,
    isLocal: false,
  };

  private cachedModels: ModelCatalogEntry[] = [...getFamilyMeta('google').defaultModels];
  private liveModelsLoaded = false;

  getModelCatalog(): ModelCatalogEntry[] {
    return this.cachedModels;
  }

  private isAgyCommand(): boolean {
    const baseCmd = path
      .basename(this.command)
      .replace(/\.(cmd|exe|bat)$/i, '')
      .toLowerCase();
    return baseCmd === 'agy' || baseCmd === 'antigravity';
  }

  private getNormalizedArgs(): string[] {
    if (this.isAgyCommand()) {
      if (this.args.length === 0) return ['acp'];
      return this.args.map((a) => (a === '--acp' ? 'acp' : a));
    }
    return [...this.args];
  }

  async refreshModels(): Promise<ModelCatalogEntry[]> {
    const defaults = getFamilyMeta('google').defaultModels;
    const isAgy = this.isAgyCommand();
    const isGemini = this.command.toLowerCase().includes('gemini');
    if (!isGemini && !isAgy) {
      return this.cachedModels;
    }

    if (isAgy) {
      let target;
      try {
        target = resolveSpawnTarget(this.command, ['models']);
      } catch {
        return this.cachedModels;
      }
      const raw = await new Promise<string | null>((resolve) => {
        let settled = false;
        let stdout = '';
        let child: ChildProcessWithoutNullStreams | null = null;
        const done = (val: string | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (child) void killQuietly(child);
          resolve(val);
        };
        const timer = setTimeout(() => done(null), 6000);
        timer.unref?.();
        try {
          child = spawn(target.executable, target.args, {
            stdio: ['pipe', 'pipe', 'pipe'],
            shell: false,
            windowsHide: true,
            env: { ...process.env, ...(target.extraEnv ?? {}) },
          });
        } catch {
          done(null);
          return;
        }
        child.stdout.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf-8');
        });
        child.once('error', () => done(null));
        child.once('exit', (code) => done(code === 0 ? stdout : null));
      });
      if (!raw) return this.cachedModels;
      const seen = new Set<string>();
      const merged: ModelCatalogEntry[] = [];
      for (const line of raw.split(/\r?\n/)) {
        const match = line.match(/\b((?:gemini|claude)-[a-z0-9.-]+)\b/i);
        if (!match) continue;
        let id = match[1].toLowerCase().replace(/-(low|medium|high|xhigh|max)$/i, '');
        if (/^gemini-[123]\b/i.test(id) || /hydrogen/i.test(id) || /orchestrator/i.test(id)) continue;
        if (seen.has(id)) continue;
        seen.add(id);
        const known = findCatalogModel('google', id);
        const isClaude = /^claude-/i.test(id);
        merged.push(
          known ?? {
            id,
            label: id,
            contextWindow: isClaude ? 200_000 : 1_000_000,
            supportsVision: true,
            supportsTools: true,
            supportsReasoningEffort: true,
            reasoningLevels: isClaude
              ? ['low', 'medium', 'high', 'max']
              : /helium/i.test(id)
                ? ['minimal', 'low', 'medium', 'high', 'xhigh']
                : /neon/i.test(id)
                  ? ['low', 'medium', 'high', 'xhigh']
                  : ['low', 'medium', 'high'],
          },
        );
      }
      for (const d of defaults) {
        if (!seen.has(d.id.toLowerCase())) {
          seen.add(d.id.toLowerCase());
          merged.push(d);
        }
      }
      if (merged.length > 0) {
        this.cachedModels = merged;
        this.liveModelsLoaded = true;
      }
      return this.cachedModels;
    }

    let target;
    try {
      target = resolveSpawnTarget(this.command, ['--list-models', '-o', 'json']);
    } catch {
      return this.cachedModels;
    }

    const raw = await new Promise<string | null>((resolve) => {
      let settled = false;
      let stdout = '';
      let child: ChildProcessWithoutNullStreams | null = null;
      const done = (val: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (child) void killQuietly(child);
        resolve(val);
      };
      const timer = setTimeout(() => done(null), 6000);
      timer.unref?.();
      let proc: ChildProcessWithoutNullStreams;
      try {
        proc = spawn(target.executable, target.args, {
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
          windowsHide: true,
          env: { ...process.env, ...(target.extraEnv ?? {}) },
        });
        child = proc;
      } catch {
        done(null);
        return;
      }
      proc.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf-8');
      });
      proc.once('error', () => done(null));
      proc.once('exit', (code) => done(code === 0 ? stdout : null));
    });

    if (!raw) return this.cachedModels;
    try {
      const startIdx = raw.indexOf('[');
      const endIdx = raw.lastIndexOf(']');
      if (startIdx < 0 || endIdx <= startIdx) return this.cachedModels;
      const parsed = JSON.parse(raw.slice(startIdx, endIdx + 1)) as Array<{
        modelId?: string;
        id?: string;
        displayName?: string;
        name?: string;
        contextLimits?: { inputTokens?: number };
      }>;
      if (!Array.isArray(parsed) || parsed.length === 0) return this.cachedModels;

      const seen = new Set<string>();
      const merged: ModelCatalogEntry[] = [];
      for (const item of parsed) {
        const id = String(item.modelId || item.id || '').trim();
        if (!id || seen.has(id.toLowerCase())) continue;
        // Keep only current-generation models (auto, Gemini 4+, Helium); skip legacy 1.x/2.x/3.x & retired hydrogen
        if (id.toLowerCase() === 'auto') {
          seen.add('auto');
          merged.push({
            id: 'auto',
            label: 'Auto (Gemini CLI)',
            contextWindow: item.contextLimits?.inputTokens ?? 1_048_576,
            supportsVision: true,
            supportsTools: true,
            supportsReasoningEffort: true,
            reasoningLevels: ['minimal', 'low', 'medium', 'high', 'xhigh'],
          });
          continue;
        }
        if (/^gemini-[123]\b/i.test(id) || /hydrogen/i.test(id)) continue;
        seen.add(id.toLowerCase());
        const known = findCatalogModel('google', id);
        const isClaude = /^claude-/i.test(id);
        const reasoningLevels: ReasoningEffort[] = isClaude
          ? ['low', 'medium', 'high', 'max']
          : /helium/i.test(id)
            ? ['minimal', 'low', 'medium', 'high', 'xhigh']
            : /neon/i.test(id)
              ? ['low', 'medium', 'high', 'xhigh']
              : /flash-lite/i.test(id)
                ? ['minimal', 'low', 'medium', 'high']
                : ['low', 'medium', 'high'];
        merged.push(
          known ?? {
            id,
            label: item.displayName && item.displayName !== id ? item.displayName : id,
            contextWindow: item.contextLimits?.inputTokens ?? (isClaude ? 200_000 : 1_000_000),
            supportsVision: true,
            supportsTools: true,
            supportsReasoningEffort: true,
            reasoningLevels,
          },
        );
      }

      for (const d of defaults) {
        if (!seen.has(d.id.toLowerCase())) {
          seen.add(d.id.toLowerCase());
          merged.push(d);
        }
      }

      if (merged.length > 0) {
        this.cachedModels = merged;
        this.liveModelsLoaded = true;
      }
    } catch {
      // keep existing catalog on malformed output
    }
    return this.cachedModels;
  }

  getRuntimeProbe(): ProviderRuntimeProbe {
    const probe = probeCliRuntime(this.command, ['--version']);
    return {
      family: 'google',
      cliCommand: this.command,
      cliInstalled: probe.installed,
      cliPath: probe.path,
      cliVersion: probe.version,
      installHint: getFamilyMeta('google').installHint,
      authMode: 'oauth',
      hasVaultApiKey: false,
      vaultKeyHandle: null,
    };
  }

  private readonly command: string;
  private readonly args: string[];
  private readonly defaultModel: string;
  private readonly persistentSessions: boolean;
  private readonly sessionIdleTtlMs: number;
  private readonly bridgeTools: boolean;
  private readonly semaphore: SlotSemaphore;
  private readonly onSlotChange?: (metrics: SlotMetrics) => void;

  private sessions = new Map<string, PooledAcpSession>();
  private keyLocks = new Map<string, Promise<void>>();
  private reaperTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    id: string,
    name: string,
    rawConfig: Record<string, unknown>,
    maxSlots: number,
    onSlotChange?: (metrics: SlotMetrics) => void,
  ) {
    const cfg = GoogleAcpConfigSchema.parse(rawConfig);
    this.id = id;
    this.name = name;
    this.command = cfg.command;
    this.args = cfg.args;
    this.defaultModel = cfg.model;
    this.persistentSessions = cfg.persistentSessions;
    this.sessionIdleTtlMs = cfg.sessionIdleTtlMs;
    this.bridgeTools = cfg.bridgeTools;
    this.onSlotChange = onSlotChange;
    this.semaphore = new SlotSemaphore(maxSlots, onSlotChange);

    if (this.persistentSessions) {
      const intervalMs = Math.min(Math.max(Math.floor(this.sessionIdleTtlMs / 2), 250), 30_000);
      this.reaperTimer = setInterval(() => {
        this.reapIdleSessions();
      }, intervalMs);
      this.reaperTimer.unref?.();
    }
  }

  getSlotMetrics(): SlotMetrics {
    return this.semaphore.getMetrics();
  }

  getPooledSessionCount(): number {
    let count = 0;
    for (const session of this.sessions.values()) {
      if (session.alive && !session.disposed) count += 1;
    }
    return count;
  }

  hasActivePersistentSession(agentId: string): boolean {
    if (!this.persistentSessions) return false;
    const prefix = `${agentId}::`;
    for (const [key, session] of this.sessions.entries()) {
      if (key.startsWith(prefix) && session.alive && !session.disposed) return true;
    }
    return false;
  }

  private emitTelemetry(): void {
    this.onSlotChange?.(this.semaphore.getMetrics());
  }

  private reapIdleSessions(): void {
    const now = Date.now();
    for (const [key, session] of this.sessions.entries()) {
      if (!session.busy && now - session.lastUsedAt >= this.sessionIdleTtlMs) {
        void this.disposeSession(session, key);
      }
    }
  }

  private sendRpc(session: PooledAcpSession, msg: JsonRpcMessage): void {
    if (!session.alive || session.child.stdin.destroyed) return;
    session.child.stdin.write(JSON.stringify(msg) + '\n');
  }

  private requestRpc(
    session: PooledAcpSession,
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!session.alive || session.child.stdin.destroyed) {
      return Promise.reject(new Error(`ACP session process is not alive for ${method}`));
    }
    const id = session.nextRpcId++;
    return new Promise((resolve, reject) => {
      session.pending.set(id, { resolve, reject });
      this.sendRpc(session, { jsonrpc: '2.0', id, method, params });
    });
  }

  private rejectAllPending(session: PooledAcpSession, err: Error): void {
    for (const entry of session.pending.values()) {
      entry.reject(err);
    }
    session.pending.clear();
  }

  private async disposeSession(session: PooledAcpSession, poolKey?: string): Promise<void> {
    if (session.disposed) return;
    session.disposed = true;
    session.alive = false;

    const key = poolKey ?? session.key;
    if (this.sessions.get(key) === session) {
      this.sessions.delete(key);
    }

    try {
      session.disposeBridge?.();
    } catch {
      // ignore
    }
    session.disposeBridge = null;
    session.bridgeSessionKey = null;

    this.rejectAllPending(session, new Error('ACP session disposed'));
    await killQuietly(session.child);
    this.emitTelemetry();
  }

  async invalidateAgentSessions(agentId: string): Promise<number> {
    const targets: PooledAcpSession[] = [];
    for (const session of this.sessions.values()) {
      if (session.agentId === agentId) targets.push(session);
    }
    await Promise.all(targets.map((s) => this.disposeSession(s)));
    return targets.length;
  }

  async resetPool(): Promise<number> {
    const targets = [...this.sessions.values()];
    await Promise.all(targets.map((s) => this.disposeSession(s)));
    return targets.length;
  }

  async dispose(): Promise<void> {
    if (this.reaperTimer) {
      clearInterval(this.reaperTimer);
      this.reaperTimer = null;
    }
    await this.resetPool();
  }

  private buildAcpArgs(modelOverride?: string): string[] {
    const args = this.getNormalizedArgs();
    // agy acp selects model and thought_level dynamically over ACP JSON-RPC (session/set_config_option),
    // not via CLI --model / --effort / --approval-mode flags.
    if (this.isAgyCommand()) {
      return args;
    }
    const baseCmd = path
      .basename(this.command)
      .replace(/\.(cmd|exe|bat)$/i, '')
      .toLowerCase();
    // Enforce strict approval mode for Gemini CLI so tool calls always ask permission.
    const isGemini = baseCmd.includes('gemini');
    if (isGemini && !args.includes('--approval-mode')) {
      args.push('--approval-mode', 'default');
    }
    const model = modelOverride || this.defaultModel;
    if (model && !args.includes('-m') && !args.includes('--model')) {
      args.push('--model', model);
    }
    return args;
  }

  async checkHealth(): Promise<HealthCheckResult> {
    const start = Date.now();
    let target;
    try {
      target = resolveSpawnTarget(this.command, this.getNormalizedArgs());
    } catch (err) {
      return {
        ok: false,
        status: 'not_configured',
        latencyMs: Date.now() - start,
        detail: err instanceof Error ? err.message : String(err),
      };
    }

    return new Promise<HealthCheckResult>((resolve) => {
      let settled = false;
      let child: ChildProcessWithoutNullStreams | null = null;
      let stderrBuf = '';

      const finish = (res: HealthCheckResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (child) void killQuietly(child);
        resolve(res);
      };

      const timer = setTimeout(() => {
        finish({
          ok: false,
          latencyMs: Date.now() - start,
          detail: `ACP initialize timed out after 6000ms (${stderrBuf.trim().slice(0, 200) || 'no stderr'})`,
        });
      }, 6000);
      timer.unref?.();

      try {
        child = spawn(target.executable, target.args, {
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
          windowsHide: true,
          env: { ...process.env, ...(target.extraEnv ?? {}) },
        });
      } catch (err) {
        finish({
          ok: false,
          latencyMs: Date.now() - start,
          detail: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      child.stderr.on('data', (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf-8');
      });

      child.on('error', (err) => {
        finish({ ok: false, latencyMs: Date.now() - start, detail: err.message });
      });

      child.on('exit', (code) => {
        finish({
          ok: false,
          latencyMs: Date.now() - start,
          detail: `ACP process exited early (code ${code ?? 'null'}). ${stderrBuf.trim().slice(0, 240)}`.trim(),
        });
      });

      attachLineReader(child.stdout, (line) => {
        try {
          const msg = JSON.parse(line) as JsonRpcMessage;
          if (msg.id === 1 && msg.result) {
            const info = (msg.result.agentInfo ?? {}) as { title?: string; name?: string; version?: string };
            const label = [info.title ?? info.name ?? this.command, info.version].filter(Boolean).join(' ');
            if (!this.liveModelsLoaded && this.command.toLowerCase().includes('gemini')) {
              this.liveModelsLoaded = true;
              void this.refreshModels();
            }
            finish({
              ok: true,
              latencyMs: Date.now() - start,
              detail: `ACP ready: ${label}`,
            });
          } else if (msg.id === 1 && msg.error) {
            finish({
              ok: false,
              latencyMs: Date.now() - start,
              detail: msg.error.message ?? 'ACP initialize error',
            });
          }
        } catch {
          // ignore non-JSON banner lines
        }
      });

      const initPayload: JsonRpcMessage = {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
          clientInfo: { name: 'command-center', version: APP_VERSION },
        },
      };
      child.stdin.write(JSON.stringify(initPayload) + '\n');
    });
  }

  private async createSession(
    poolKey: string,
    fingerprint: string,
    req: AgentTurnRequest,
  ): Promise<PooledAcpSession> {
    const target = resolveSpawnTarget(
      this.command,
      this.buildAcpArgs(req.modelOverride),
    );
    const child = spawn(target.executable, target.args, {
      cwd: req.workspaceDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
      env: { ...process.env, ...(target.extraEnv ?? {}) },
    });

    const session: PooledAcpSession = {
      key: poolKey,
      agentId: req.agentId,
      fingerprint,
      child,
      sessionId: null,
      alive: true,
      busy: false,
      turnCount: 0,
      lastUsedAt: Date.now(),
      stderrBuf: '',
      nextRpcId: 1,
      pending: new Map(),
      bridgeSessionKey: null,
      disposeBridge: null,
      supportsImageBlocks: false,
      activeSink: null,
      disposed: false,
    };

    child.stderr.on('data', (chunk: Buffer) => {
      session.stderrBuf += chunk.toString('utf-8');
      if (session.stderrBuf.length > 4000) session.stderrBuf = session.stderrBuf.slice(-4000);
    });

    child.on('error', (err) => {
      session.alive = false;
      this.rejectAllPending(session, err);
      if (this.sessions.get(poolKey) === session) {
        this.sessions.delete(poolKey);
      }
      try {
        session.disposeBridge?.();
      } catch {
        // ignore
      }
      session.disposeBridge = null;
      session.bridgeSessionKey = null;
      if (session.activeSink) {
        session.activeSink.events.push({
          type: 'error',
          code: 'acp_spawn_error',
          message: err.message,
          retryable: false,
        });
        session.activeSink.events.close();
      }
      this.emitTelemetry();
    });

    child.on('exit', (code) => {
      session.alive = false;
      if (this.sessions.get(poolKey) === session) {
        this.sessions.delete(poolKey);
      }
      try {
        session.disposeBridge?.();
      } catch {
        // ignore
      }
      session.disposeBridge = null;
      session.bridgeSessionKey = null;

      const hadPending = session.pending.size > 0;
      if (hadPending) {
        const err = new Error(
          `ACP process exited unexpectedly (code ${code ?? 'null'}). ${session.stderrBuf.trim().slice(0, 300)}`.trim(),
        );
        this.rejectAllPending(session, err);
      } else if (session.activeSink) {
        session.activeSink.events.close();
      }
      this.emitTelemetry();
    });

    attachLineReader(child.stdout, (line) => {
      let msg: JsonRpcMessage;
      try {
        msg = JSON.parse(line) as JsonRpcMessage;
      } catch {
        return;
      }

      // Response to our request
      if (msg.id !== undefined && msg.method === undefined) {
        const entry = session.pending.get(Number(msg.id));
        if (entry) {
          session.pending.delete(Number(msg.id));
          if (msg.error) {
            entry.reject(new Error(msg.error.message ?? `ACP JSON-RPC error ${msg.error.code ?? ''}`));
          } else {
            entry.resolve(msg.result ?? {});
          }
        }
        return;
      }

      // Notification: session/update
      if (msg.method === 'session/update' && msg.params) {
        const sink = session.activeSink;
        if (!sink) return;
        const update = (msg.params.update ?? msg.params) as Record<string, unknown>;
        const kind = String(update.sessionUpdate ?? '');
        const content = update.content as { type?: string; text?: string } | undefined;
        const activeModel = req.modelOverride || this.defaultModel || this.command;

        const extractUsage = (
          raw: unknown,
        ): {
          inputTokens?: number;
          outputTokens?: number;
          cachedTokens?: number;
          reasoningTokens?: number;
          hasContextUsedOnly?: boolean;
        } | null => {
          if (!raw || typeof raw !== 'object') return null;
          const u = raw as Record<string, unknown>;
          const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
          const explicitInput =
            num(u.inputTokens) ??
            num(u.promptTokens) ??
            num(u.input_tokens) ??
            num(u.prompt_tokens);
          const usedOnly = explicitInput === undefined ? num(u.used) : undefined;
          const inputTokens = explicitInput ?? usedOnly;
          const outputTokens =
            num(u.outputTokens) ??
            num(u.completionTokens) ??
            num(u.output_tokens) ??
            num(u.completion_tokens);
          const cachedTokens =
            num(u.cachedReadTokens) ??
            num(u.cachedTokens) ??
            num(u.cached_read_tokens) ??
            num(u.cached_tokens);
          const reasoningTokens =
            num(u.thoughtTokens) ??
            num(u.thoughtsTokenCount) ??
            num(u.reasoningTokens) ??
            num(u.reasoning_tokens);
          if (
            inputTokens === undefined &&
            outputTokens === undefined &&
            cachedTokens === undefined &&
            reasoningTokens === undefined
          ) {
            return null;
          }
          return {
            inputTokens,
            outputTokens,
            cachedTokens,
            reasoningTokens,
            hasContextUsedOnly:
              usedOnly !== undefined &&
              outputTokens === undefined &&
              cachedTokens === undefined &&
              reasoningTokens === undefined,
          };
        };

        if (kind === 'agent_message_chunk' && content?.type === 'text' && typeof content.text === 'string') {
          sink.events.push({ type: 'text_delta', text: content.text });
        } else if (kind === 'agent_thought_chunk') {
          const thoughtText =
            content?.type === 'text' && typeof content.text === 'string'
              ? content.text
              : typeof update.text === 'string'
                ? update.text
                : typeof update.thought === 'string'
                  ? update.thought
                  : '';
          if (thoughtText) {
            sink.events.push({ type: 'reasoning_delta', text: thoughtText });
          }
        } else if (kind === 'tool_call') {
          const args =
            (update.rawInput as Record<string, unknown>) ??
            (update.arguments as Record<string, unknown>) ??
            {};
          const rawTitle = typeof update.title === 'string' ? update.title : undefined;
          const rawKind = typeof update.kind === 'string' ? update.kind : undefined;
          sink.events.push({
            type: 'tool_call_requested',
            callId: String(update.toolCallId ?? `acp-${Date.now()}`),
            name: resolveCanonicalAcpToolName(update.name, rawKind, rawTitle),
            kind: rawKind,
            title: rawTitle,
            args,
          });
        } else if (kind === 'tool_call_update') {
          const callId = String(update.toolCallId ?? '');
          const rawStatus = String(update.status ?? '').toLowerCase();
          const mappedStatus: 'running' | 'completed' | 'failed' =
            rawStatus === 'completed' || rawStatus === 'done' || rawStatus === 'succeeded' || rawStatus === 'ok'
              ? 'completed'
              : rawStatus === 'failed' || rawStatus === 'error' || rawStatus === 'cancelled' || rawStatus === 'denied'
                ? 'failed'
                : 'running';
          let output = '';
          if (typeof update.rawOutput === 'string') {
            output = update.rawOutput;
          } else if (update.rawOutput !== undefined && update.rawOutput !== null) {
            try {
              output = JSON.stringify(update.rawOutput);
            } catch {
              output = String(update.rawOutput);
            }
          } else if (Array.isArray(update.content)) {
            output = (update.content as Array<Record<string, unknown>>)
              .map((item) => {
                if (typeof item?.text === 'string') return item.text;
                const inner = item?.content as { text?: string } | undefined;
                return typeof inner?.text === 'string' ? inner.text : '';
              })
              .filter(Boolean)
              .join('\n');
          }
          if (callId) {
            sink.events.push({
              type: 'tool_call_updated',
              callId,
              status: mappedStatus,
              title: typeof update.title === 'string' ? update.title : undefined,
              output: output || undefined,
            });
          }
        } else if (kind === 'usage_update') {
          const parsedUsage = extractUsage(update.usage ?? update);
          if (parsedUsage) {
            if (parsedUsage.hasContextUsedOnly) {
              sink.events.push({
                type: 'usage',
                inputTokens: parsedUsage.inputTokens,
                scope: 'context_window',
                cachedIncludedInInput: true,
                model: activeModel,
              });
            } else {
              sink.events.push({
                type: 'usage',
                inputTokens: parsedUsage.inputTokens,
                outputTokens: parsedUsage.outputTokens,
                cachedTokens: parsedUsage.cachedTokens,
                reasoningTokens: parsedUsage.reasoningTokens,
                cachedIncludedInInput: false,
                reasoningIncludedInOutput: false,
                scope: 'step',
                model: activeModel,
              });
            }
          }
        }

        if (kind !== 'usage_update' && update.usage) {
          const parsedUsage = extractUsage(update.usage);
          if (parsedUsage) {
            sink.events.push({
              type: 'usage',
              inputTokens: parsedUsage.inputTokens,
              outputTokens: parsedUsage.outputTokens,
              cachedTokens: parsedUsage.cachedTokens,
              reasoningTokens: parsedUsage.reasoningTokens,
              cachedIncludedInInput: parsedUsage.hasContextUsedOnly ? true : false,
              scope: parsedUsage.hasContextUsedOnly ? 'context_window' : 'step',
              model: activeModel,
            });
          }
        }
        return;
      }

      // Server-to-client permission request -> route through unified operator approval callback
      if (msg.method === 'session/request_permission' && msg.id !== undefined) {
        const params = msg.params ?? {};
        const toolCall = (params.toolCall ?? {}) as Record<string, unknown>;
        const options = Array.isArray(params.options)
          ? (params.options as Array<{ optionId: string; name: string; kind: string }>)
          : [];
        const sink = session.activeSink;
        if (!sink) {
          this.sendRpc(session, {
            jsonrpc: '2.0',
            id: msg.id,
            result: { outcome: { outcome: 'cancelled' } },
          });
          return;
        }
        void sink
          .onToolAuthorization({
            callId: String(toolCall.toolCallId ?? msg.id),
            toolName: resolveCanonicalAcpToolName(toolCall.name, toolCall.kind, toolCall.title),
            kind: typeof toolCall.kind === 'string' ? toolCall.kind : undefined,
            title: typeof toolCall.title === 'string' ? toolCall.title : undefined,
            args: (toolCall.rawInput as Record<string, unknown>) ?? {},
            options,
          })
          .then((decision) => {
            if (decision.allowed && decision.selectedOptionId) {
              this.sendRpc(session, {
                jsonrpc: '2.0',
                id: msg.id,
                result: { outcome: { outcome: 'selected', optionId: decision.selectedOptionId } },
              });
            } else {
              const rejectOpt = options.find((o) => o.kind?.includes('reject'));
              this.sendRpc(session, {
                jsonrpc: '2.0',
                id: msg.id,
                result: rejectOpt
                  ? { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } }
                  : { outcome: { outcome: 'cancelled' } },
              });
            }
          });
      }
    });

    try {
      const initResult = await this.requestRpc(session, 'initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
        clientInfo: { name: 'command-center', version: APP_VERSION },
      });

      const agentCaps = (initResult.agentCapabilities ?? {}) as {
        mcpCapabilities?: { http?: boolean };
        promptCapabilities?: { image?: boolean };
      };
      const supportsHttpMcp = Boolean(agentCaps.mcpCapabilities?.http);
      session.supportsImageBlocks = Boolean(agentCaps.promptCapabilities?.image);

      const mcpServers: Array<Record<string, unknown>> = [];
      if (this.bridgeTools && req.acpBridge) {
        const reg = req.acpBridge.createSession({ supportsHttpMcp });
        if (reg) {
          session.bridgeSessionKey = reg.sessionKey;
          session.disposeBridge = reg.dispose;
          mcpServers.push(reg.mcpServerConfig);
        }
      }

      const sessionResult = await this.requestRpc(session, 'session/new', {
        cwd: req.workspaceDir,
        mcpServers,
      });
      const sessionId = String(sessionResult.sessionId ?? '');
      if (!sessionId) {
        throw new Error('ACP session/new did not return a sessionId');
      }
      session.sessionId = sessionId;

      // Dynamically apply model & thinking level via ACP JSON-RPC when advertised (e.g. agy acp)
      type AcpConfigOpt = {
        id?: string;
        category?: string;
        options?: Array<{ value?: string; name?: string }>;
      };
      let configOptions = Array.isArray(sessionResult.configOptions)
        ? (sessionResult.configOptions as AcpConfigOpt[])
        : [];
      const targetModel = (req.modelOverride || this.defaultModel || '').trim();
      if (targetModel) {
        const modelOpt = configOptions.find((o) => o.id === 'model' || o.category === 'model');
        if (modelOpt && Array.isArray(modelOpt.options)) {
          const matchedVal = resolveAcpOptionValue(modelOpt.options, targetModel);
          if (matchedVal) {
            try {
              const cfgRes = await this.requestRpc(session, 'session/set_config_option', {
                sessionId,
                configId: modelOpt.id ?? 'model',
                value: matchedVal,
              });
              if (Array.isArray(cfgRes.configOptions)) {
                configOptions = cfgRes.configOptions as AcpConfigOpt[];
              }
            } catch {
              // ignore non-fatal model option error on legacy servers
            }
          }
        } else {
          const modelsObj = sessionResult.models as
            | { availableModels?: Array<{ modelId?: string; name?: string }> }
            | undefined;
          if (Array.isArray(modelsObj?.availableModels)) {
            const matchedId = resolveAcpOptionValue(modelsObj.availableModels, targetModel);
            if (matchedId) {
              try {
                await this.requestRpc(session, 'session/set_model', {
                  sessionId,
                  modelId: matchedId,
                });
              } catch {
                // ignore if server does not implement session/set_model
              }
            }
          }
        }
      }

      if (req.reasoningEffort) {
        const effortOpt = configOptions.find(
          (o) => o.id === 'thought_level' || o.category === 'thought_level' || o.id === 'effort',
        );
        if (effortOpt && Array.isArray(effortOpt.options)) {
          const matchedEffort = resolveAcpOptionValue(
            effortOpt.options,
            req.reasoningEffort,
            EFFORT_ALIASES,
          );
          if (matchedEffort) {
            try {
              await this.requestRpc(session, 'session/set_config_option', {
                sessionId,
                configId: effortOpt.id ?? 'thought_level',
                value: matchedEffort,
              });
            } catch {
              // ignore non-fatal effort error
            }
          }
        }
      }

      session.lastUsedAt = Date.now();
      return session;
    } catch (err) {
      await this.disposeSession(session, poolKey);
      throw err;
    }
  }

  private async acquireKeyLock(poolKey: string): Promise<() => void> {
    const prev = this.keyLocks.get(poolKey) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => current);
    this.keyLocks.set(poolKey, chained);
    await prev;
    return () => {
      release();
      if (this.keyLocks.get(poolKey) === chained) {
        this.keyLocks.delete(poolKey);
      }
    };
  }

  async *executeTurn(req: AgentTurnRequest): AsyncGenerator<TurnEvent> {
    const releaseSlot = await this.semaphore.acquire(req.signal);
    const usePool = this.persistentSessions && !req.sessionEphemeral;
    const poolKey = `${req.agentId}:${req.channelId ?? 'default'}`;
    const releaseKeyLock = usePool ? await this.acquireKeyLock(poolKey) : () => {};

    const events = new AsyncEventQueue<TurnEvent>();
    let session: PooledAcpSession | null = null;
    let unbindBridge: (() => void) | null = null;
    let turnErrored = false;

    const fingerprint = computeFingerprint({
      systemPrompt: req.systemPromptStatic || req.systemPrompt,
      workspaceDir: req.workspaceDir,
      model: req.modelOverride || this.defaultModel,
      reasoningEffort: req.reasoningEffort ?? '',
      toolSignature: req.toolSignature ?? '',
      bridgeTools: this.bridgeTools,
    });

    const onAbort = () => {
      if (session?.sessionId && session.alive) {
        this.sendRpc(session, {
          jsonrpc: '2.0',
          method: 'session/cancel',
          params: { sessionId: session.sessionId },
        });
      }
      if (session) {
        void this.disposeSession(session, poolKey);
      }
    };
    req.signal.addEventListener('abort', onAbort, { once: true });

    const run = async (): Promise<void> => {
      try {
        if (usePool) {
          const existing = this.sessions.get(poolKey);
          if (existing && existing.alive && !existing.disposed && existing.fingerprint === fingerprint) {
            session = existing;
          } else {
            if (existing) {
              await this.disposeSession(existing, poolKey);
            }
            session = await this.createSession(poolKey, fingerprint, req);
            this.sessions.set(poolKey, session);
            this.emitTelemetry();
          }
        } else {
          session = await this.createSession(`${poolKey}:ephemeral:${req.runId}`, fingerprint, req);
        }

        session.busy = true;
        session.activeSink = {
          events,
          onToolAuthorization: req.onToolAuthorization,
        };

        if (session.bridgeSessionKey && req.acpBridge) {
          unbindBridge = req.acpBridge.bindTurn(session.bridgeSessionKey);
        }

        const latestMsg = req.messages[req.messages.length - 1];
        const latestUser = latestMsg?.content ?? '';
        const latestImages = latestMsg?.images ?? [];
        const imagePathFallback =
          latestImages.length > 0 && !session.supportsImageBlocks
            ? `\n\n[Attached images (saved locally): ${latestImages.map((img) => `${img.filename} (${img.localPath})`).join(', ')}]`
            : '';
        let promptText: string;
        if (session.turnCount === 0) {
          const historyText = req.messages
            .slice(0, -1)
            .map((m) => `[${m.role.toUpperCase()}]\n${m.content}`)
            .join('\n\n');
          promptText = [
            req.systemPrompt,
            historyText ? `<conversation_history>\n${historyText}\n</conversation_history>` : '',
            latestUser + imagePathFallback,
          ]
            .filter(Boolean)
            .join('\n\n');
        } else {
          // Warm pooled session: send incremental message only!
          promptText = latestUser + imagePathFallback;
        }

        const promptBlocks: Array<Record<string, unknown>> = [{ type: 'text', text: promptText }];
        if (session.supportsImageBlocks && latestImages.length > 0) {
          for (const img of latestImages) {
            promptBlocks.push({
              type: 'image',
              mimeType: img.mimeType,
              data: img.dataBase64,
            });
          }
        }

        const promptResult = await this.requestRpc(session, 'session/prompt', {
          sessionId: session.sessionId,
          prompt: promptBlocks,
        });

        session.turnCount += 1;
        session.lastUsedAt = Date.now();

        const activeModel = req.modelOverride || this.defaultModel || this.command;
        if (promptResult.usage && typeof promptResult.usage === 'object') {
          const u = promptResult.usage as Record<string, unknown>;
          const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
          const inputTokens =
            num(u.inputTokens) ?? num(u.promptTokens) ?? num(u.input_tokens) ?? num(u.prompt_tokens);
          const outputTokens =
            num(u.outputTokens) ?? num(u.completionTokens) ?? num(u.output_tokens) ?? num(u.completion_tokens);
          const cachedTokens =
            num(u.cachedReadTokens) ?? num(u.cachedTokens) ?? num(u.cached_read_tokens) ?? num(u.cached_tokens);
          const reasoningTokens =
            num(u.thoughtTokens) ??
            num(u.thoughtsTokenCount) ??
            num(u.reasoningTokens) ??
            num(u.reasoning_tokens);
          if (
            inputTokens !== undefined ||
            outputTokens !== undefined ||
            cachedTokens !== undefined ||
            reasoningTokens !== undefined
          ) {
            events.push({
              type: 'usage',
              inputTokens,
              outputTokens,
              cachedTokens,
              reasoningTokens,
              cachedIncludedInInput: false,
              reasoningIncludedInOutput: false,
              scope: 'turn_total',
              model: activeModel,
            });
          }
        }

        const stopReason = String(promptResult.stopReason ?? 'end_turn');
        events.push({
          type: 'completed',
          finishReason: req.signal.aborted || stopReason === 'cancelled' ? 'cancelled' : 'stop',
          model: activeModel,
        });
      } catch (err) {
        turnErrored = true;
        if (req.signal.aborted) {
          events.push({ type: 'completed', finishReason: 'cancelled' });
        } else {
          const normalized = normalizeAcpError(
            err instanceof Error ? err.message : String(err),
            this.isAgyCommand(),
            this.command.toLowerCase().includes('gemini'),
          );
          events.push({
            type: 'error',
            code: normalized.code,
            message: normalized.message,
            retryable: false,
          });
        }
      } finally {
        req.signal.removeEventListener('abort', onAbort);
        if (unbindBridge) {
          unbindBridge();
          unbindBridge = null;
        }
        if (session) {
          session.activeSink = null;
          session.busy = false;
          session.lastUsedAt = Date.now();
          if (!usePool || turnErrored || req.signal.aborted || !session.alive) {
            await this.disposeSession(session, usePool ? poolKey : session.key);
          }
        }
        events.close();
      }
    };

    const runPromise = run();

    try {
      for await (const ev of events) {
        yield ev;
      }
    } finally {
      await runPromise;
      req.signal.removeEventListener('abort', onAbort);
      releaseKeyLock();
      releaseSlot();
    }
  }
}
