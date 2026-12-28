import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GrokCliConfigSchema, type ModelCatalogEntry, type ProviderRuntimeProbe } from '@command-center/shared';
import { killProcessTree, probeCliRuntime, resolveSpawnTarget } from './processUtils.js';
import { classifyCliError, findCatalogModel, getFamilyMeta } from './providerCatalog.js';
import { SlotSemaphore } from './slotSemaphore.js';
import type {
  AgentTurnRequest,
  HealthCheckResult,
  ModelProviderAdapter,
  ProviderCapabilities,
  SlotMetrics,
  TurnEvent,
} from './types.js';

export class GrokCliAdapter implements ModelProviderAdapter {
  public readonly id: string;
  public readonly name: string;
  public readonly kind = 'grok_cli' as const;
  public readonly capabilities: ProviderCapabilities;

  private readonly command: string;
  private readonly extraArgs: string[];
  private readonly defaultModel: string;
  private readonly statusArgs: string[];
  private readonly semaphore: SlotSemaphore;
  private activeChildren = new Set<ChildProcessWithoutNullStreams>();
  private mcpSupportCache: boolean | null = null;

  private probeMcpSupport(): boolean {
    if (this.mcpSupportCache !== null) return this.mcpSupportCache;
    try {
      const target = resolveSpawnTarget(this.command, ['prompt', '--help']);
      const out = execFileSync(target.executable, target.args, {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 2500,
        env: { ...process.env, ...(target.extraEnv ?? {}) },
      });
      this.mcpSupportCache = /--mcp-config\b/i.test(out);
    } catch {
      this.mcpSupportCache = false;
    }
    if (this.mcpSupportCache) {
      this.capabilities.supportsTools = true;
      this.capabilities.nativeToolLoop = true;
    }
    return this.mcpSupportCache;
  }

  constructor(
    id: string,
    name: string,
    rawConfig: Record<string, unknown>,
    maxSlots: number,
    onSlotChange?: (metrics: SlotMetrics) => void,
  ) {
    const cfg = GrokCliConfigSchema.parse(rawConfig);
    this.id = id;
    this.name = name;
    this.command = cfg.command;
    this.extraArgs = cfg.args;
    this.defaultModel = cfg.model || 'grok-4.7';
    this.statusArgs = cfg.statusArgs ?? ['auth', 'status'];
    const meta = findCatalogModel('grok', this.defaultModel);
    this.capabilities = {
      streaming: true,
      nativeToolLoop: false,
      supportsVision: meta?.supportsVision ?? true,
      supportsTools: false,
      supportsReasoningEffort: meta?.supportsReasoningEffort ?? true,
      maxContextTokens: meta?.contextWindow ?? 256_000,
      isLocal: false,
    };
    this.semaphore = new SlotSemaphore(maxSlots, onSlotChange);
  }

  getSlotMetrics(): SlotMetrics {
    return this.semaphore.getMetrics();
  }

  getModelCatalog(): ModelCatalogEntry[] {
    return getFamilyMeta('grok').defaultModels;
  }

  getRuntimeProbe(): ProviderRuntimeProbe {
    const probe = probeCliRuntime(this.command, ['--version']);
    return {
      family: 'grok',
      cliCommand: this.command,
      cliInstalled: probe.installed,
      cliPath: probe.path,
      cliVersion: probe.version,
      installHint: getFamilyMeta('grok').installHint,
      authMode: 'oauth',
      hasVaultApiKey: false,
      vaultKeyHandle: null,
    };
  }

  async checkHealth(): Promise<HealthCheckResult> {
    const start = Date.now();
    const runtimeProbe = this.getRuntimeProbe();
    if (!runtimeProbe.cliInstalled) {
      return {
        ok: false,
        status: 'not_configured',
        latencyMs: Date.now() - start,
        detail: `CLI "${this.command}" not installed. ${runtimeProbe.installHint}`,
        runtimeProbe,
        models: this.getModelCatalog().map((m) => m.id),
      };
    }

    try {
      const target = resolveSpawnTarget(this.command, this.statusArgs);
      const out = execFileSync(target.executable, target.args, {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 4000,
        env: { ...process.env, ...(target.extraEnv ?? {}) },
      });
      if (/not logged in|logged out|unauthenticated|expired|sign in/i.test(out)) {
        return {
          ok: false,
          status: 'auth_expired',
          latencyMs: Date.now() - start,
          detail: 'Grok CLI is not signed in. Click Sign In to authenticate via auth.x.ai device code.',
          runtimeProbe,
          models: this.getModelCatalog().map((m) => m.id),
        };
      }
      return {
        ok: true,
        status: 'healthy',
        latencyMs: Date.now() - start,
        detail: `Connected (${runtimeProbe.cliVersion || this.command})`,
        runtimeProbe,
        models: this.getModelCatalog().map((m) => m.id),
      };
    } catch (err) {
      const stderr = err && typeof err === 'object' && 'stderr' in err ? String((err as { stderr?: unknown }).stderr ?? '') : '';
      const msg = (stderr || (err instanceof Error ? err.message : String(err))).trim();
      const classified = classifyCliError(msg);
      return {
        ok: false,
        status: classified.code === 'rate_limited' ? 'rate_limited' : 'auth_expired',
        latencyMs: Date.now() - start,
        detail: classified.message || 'Grok CLI sign-in required.',
        runtimeProbe,
        models: this.getModelCatalog().map((m) => m.id),
      };
    }
  }

  async *executeTurn(req: AgentTurnRequest): AsyncGenerator<TurnEvent> {
    const release = await this.semaphore.acquire(req.signal);
    const model = req.modelOverride || this.defaultModel;
    const cliEffort = req.reasoningEffort
      ? req.reasoningEffort === 'none' || req.reasoningEffort === 'minimal'
        ? 'low'
        : req.reasoningEffort === 'max'
          ? 'xhigh'
          : req.reasoningEffort
      : null;
    const supportsMcp = this.probeMcpSupport();
    let mcpConfigFile: string | null = null;
    let disposeBridge: (() => void) | null = null;
    let unbindBridge: (() => void) | null = null;
    const mcpArgs: string[] = [];
    if (supportsMcp && req.acpBridge) {
      const reg = req.acpBridge.createSession({ supportsHttpMcp: true });
      if (reg) {
        disposeBridge = reg.dispose;
        unbindBridge = req.acpBridge.bindTurn(reg.sessionKey);
        const cfg = reg.mcpServerConfig as {
          url?: string;
          headers?: Array<{ name: string; value: string }>;
        };
        const auth = cfg.headers?.find((h) => h.name.toLowerCase() === 'authorization')?.value;
        if (cfg.url) {
          mcpConfigFile = path.join(os.tmpdir(), `cc-grok-mcp-${reg.sessionKey}.json`);
          const serverDef: Record<string, unknown> = { type: 'http', url: cfg.url };
          if (auth) serverDef.headers = { Authorization: auth };
          fs.writeFileSync(
            mcpConfigFile,
            JSON.stringify({ mcpServers: { 'command-center': serverDef } }),
            { encoding: 'utf-8', mode: 0o600 },
          );
          mcpArgs.push('--mcp-config', mcpConfigFile);
        }
      }
    }

    const args = [
      ...this.extraArgs,
      'prompt',
      '--output-format',
      'stream-json',
      ...(model ? ['--model', model] : []),
      ...(cliEffort ? ['--effort', cliEffort] : []),
      ...mcpArgs,
    ];

    let child: ChildProcessWithoutNullStreams | null = null;
    try {
      const target = resolveSpawnTarget(this.command, args);
      const historyLines = req.messages
        .slice(0, -1)
        .map((m) => `[${m.role.toUpperCase()}]\n${m.content}`)
        .join('\n\n');
      const latest = req.messages[req.messages.length - 1];
      const imgNote =
        latest?.images && latest.images.length > 0
          ? `\n\n[Attached images: ${latest.images.map((i) => i.localPath).join(', ')}]`
          : '';
      const stdinPrompt = [req.systemPrompt, historyLines, (latest?.content ?? '') + imgNote].filter(Boolean).join('\n\n');

      child = spawn(target.executable, target.args, {
        cwd: req.workspaceDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        env: { ...process.env, ...(target.extraEnv ?? {}) },
      });
      this.activeChildren.add(child);

      const onAbort = () => killProcessTree(child);
      req.signal.addEventListener('abort', onAbort, { once: true });

      child.stdin.write(stdinPrompt);
      child.stdin.end();

      let stderrBuf = '';
      child.stderr.on('data', (chunk) => {
        stderrBuf = (stderrBuf + chunk.toString('utf-8')).slice(-2000);
      });

      let buffer = '';
      let emittedText = false;
      let sawError: string | null = null;

      for await (const chunk of child.stdout) {
        buffer += chunk.toString('utf-8');
        let idx = buffer.indexOf('\n');
        while (idx !== -1) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          idx = buffer.indexOf('\n');
          if (!line) continue;
          try {
            const ev = JSON.parse(line) as Record<string, unknown>;
            if (ev.type === 'text_delta' && typeof ev.text === 'string') {
              emittedText = true;
              yield { type: 'text_delta', text: ev.text };
            } else if (ev.type === 'reasoning_delta' && typeof ev.text === 'string') {
              yield { type: 'reasoning_delta', text: ev.text };
            } else if (ev.type === 'usage') {
              const cached = Number(ev.cached_tokens ?? ev.cache_read_tokens ?? 0) || undefined;
              const reasoning = Number(ev.reasoning_tokens ?? 0) || undefined;
              yield {
                type: 'usage',
                inputTokens: Number(ev.input_tokens ?? 0) || undefined,
                outputTokens: Number(ev.output_tokens ?? 0) || undefined,
                cachedTokens: cached,
                reasoningTokens: reasoning,
                cachedIncludedInInput: true,
                reasoningIncludedInOutput: true,
                scope: 'turn_total',
                model,
              };
            } else if (ev.type === 'error') {
              sawError = String((ev.error as { message?: string } | undefined)?.message ?? ev.message ?? line);
            }
          } catch {
            emittedText = true;
            yield { type: 'text_delta', text: line + '\n' };
          }
        }
      }

      const exitCode = await new Promise<number | null>((resolve) => {
        if (child!.exitCode !== null) resolve(child!.exitCode);
        else child!.once('exit', (code) => resolve(code));
      });
      req.signal.removeEventListener('abort', onAbort);

      if (req.signal.aborted) {
        yield { type: 'completed', finishReason: 'cancelled', model };
        return;
      }
      if (sawError || (exitCode !== 0 && !emittedText)) {
        yield { type: 'error', ...classifyCliError(sawError || stderrBuf || `grok exited with code ${exitCode}`) };
        return;
      }
      yield { type: 'completed', finishReason: 'stop', model };
    } catch (err) {
      if (req.signal.aborted) {
        yield { type: 'completed', finishReason: 'cancelled', model };
      } else {
        yield { type: 'error', ...classifyCliError(err instanceof Error ? err.message : String(err)) };
      }
    } finally {
      if (child) {
        this.activeChildren.delete(child);
        killProcessTree(child);
      }
      if (unbindBridge) {
        try { unbindBridge(); } catch { /* ignore */ }
      }
      if (disposeBridge) {
        try { disposeBridge(); } catch { /* ignore */ }
      }
      if (mcpConfigFile) {
        try { fs.rmSync(mcpConfigFile, { force: true }); } catch { /* ignore */ }
      }
      release();
    }
  }

  async dispose(): Promise<void> {
    for (const child of this.activeChildren) {
      killProcessTree(child);
    }
    this.activeChildren.clear();
  }
}
