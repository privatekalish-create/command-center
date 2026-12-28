import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { CodexCliConfigSchema, type ModelCatalogEntry, type ProviderRuntimeProbe } from '@command-center/shared';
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

export class CodexCliAdapter implements ModelProviderAdapter {
  public readonly id: string;
  public readonly name: string;
  public readonly kind = 'codex_cli' as const;
  public readonly capabilities: ProviderCapabilities;

  private readonly command: string;
  private readonly extraArgs: string[];
  private readonly defaultModel: string;
  private readonly statusArgs: string[];
  private readonly semaphore: SlotSemaphore;
  private activeChildren = new Set<ChildProcessWithoutNullStreams>();

  constructor(
    id: string,
    name: string,
    rawConfig: Record<string, unknown>,
    maxSlots: number,
    onSlotChange?: (metrics: SlotMetrics) => void,
  ) {
    const cfg = CodexCliConfigSchema.parse(rawConfig);
    this.id = id;
    this.name = name;
    this.command = cfg.command;
    this.extraArgs = cfg.args;
    this.defaultModel = cfg.model || 'gpt-6.2-sol';
    this.statusArgs = cfg.statusArgs ?? ['login', 'status'];
    const meta = findCatalogModel('chatgpt', this.defaultModel);
    this.capabilities = {
      streaming: true,
      nativeToolLoop: true,
      supportsVision: meta?.supportsVision ?? true,
      supportsTools: true,
      supportsReasoningEffort: meta?.supportsReasoningEffort ?? true,
      maxContextTokens: meta?.contextWindow ?? 400_000,
      isLocal: false,
    };
    this.semaphore = new SlotSemaphore(maxSlots, onSlotChange);
  }

  getSlotMetrics(): SlotMetrics {
    return this.semaphore.getMetrics();
  }

  getModelCatalog(): ModelCatalogEntry[] {
    return getFamilyMeta('chatgpt').defaultModels;
  }

  getRuntimeProbe(): ProviderRuntimeProbe {
    const probe = probeCliRuntime(this.command, ['--version']);
    return {
      family: 'chatgpt',
      cliCommand: this.command,
      cliInstalled: probe.installed,
      cliPath: probe.path,
      cliVersion: probe.version,
      installHint: getFamilyMeta('chatgpt').installHint,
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
      if (/not logged in|logged out|unauthenticated|expired/i.test(out)) {
        return {
          ok: false,
          status: 'auth_expired',
          latencyMs: Date.now() - start,
          detail: 'Codex CLI is not signed in. Click Sign In to authenticate with ChatGPT.',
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
        detail: classified.message || 'Codex CLI sign-in required.',
        runtimeProbe,
        models: this.getModelCatalog().map((m) => m.id),
      };
    }
  }

  async *executeTurn(req: AgentTurnRequest): AsyncGenerator<TurnEvent> {
    const release = await this.semaphore.acquire(req.signal);
    const model = req.modelOverride || this.defaultModel;
    const latest = req.messages[req.messages.length - 1];
    const imageArgs: string[] = [];
    if (latest?.images && latest.images.length > 0) {
      for (const img of latest.images) {
        imageArgs.push('--image', img.localPath);
      }
    }
    const cliEffort = req.reasoningEffort
      ? req.reasoningEffort === 'none' && /astra|^o[134]/i.test(model)
        ? 'low'
        : req.reasoningEffort
      : null;
    let disposeBridge: (() => void) | null = null;
    let unbindBridge: (() => void) | null = null;
    const mcpArgs: string[] = [];
    if (req.acpBridge) {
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
          mcpArgs.push('-c', `mcp_servers.command_center.url=${JSON.stringify(cfg.url)}`);
          if (auth) {
            mcpArgs.push(
              '-c',
              `mcp_servers.command_center.http_headers.Authorization=${JSON.stringify(auth)}`,
            );
          }
          mcpArgs.push('--sandbox', 'read-only');
        }
      }
    }

    const args = [
      ...this.extraArgs,
      'exec',
      '--json',
      ...(model ? ['--model', model] : []),
      ...(cliEffort ? ['-c', `model_reasoning_effort=${cliEffort}`] : []),
      ...mcpArgs,
      ...imageArgs,
      '-',
    ];

    let child: ChildProcessWithoutNullStreams | null = null;
    try {
      const target = resolveSpawnTarget(this.command, args);
      const historyLines = req.messages
        .slice(0, -1)
        .map((m) => `[${m.role.toUpperCase()}]\n${m.content}`)
        .join('\n\n');
      const stdinPrompt = [req.systemPrompt, historyLines, latest?.content ?? ''].filter(Boolean).join('\n\n');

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
            if (ev.type === 'item.completed' || ev.type === 'item.updated') {
              const item = ev.item as { type?: string; text?: string } | undefined;
              if (item?.type === 'agent_message' && typeof item.text === 'string' && item.text) {
                emittedText = true;
                yield { type: 'text_delta', text: item.text };
              } else if (item?.type === 'reasoning' && typeof item.text === 'string' && item.text) {
                yield { type: 'reasoning_delta', text: item.text };
              }
            } else if (ev.type === 'text_delta' && typeof ev.text === 'string') {
              emittedText = true;
              yield { type: 'text_delta', text: ev.text };
            } else if (ev.type === 'turn.completed') {
              const usage = ev.usage as
                | {
                    input_tokens?: number;
                    output_tokens?: number;
                    cached_input_tokens?: number;
                    reasoning_output_tokens?: number;
                  }
                | undefined;
              if (usage) {
                yield {
                  type: 'usage',
                  inputTokens: usage.input_tokens,
                  outputTokens: usage.output_tokens,
                  cachedTokens: usage.cached_input_tokens,
                  reasoningTokens: usage.reasoning_output_tokens,
                  cachedIncludedInInput: true,
                  reasoningIncludedInOutput: true,
                  scope: 'turn_total',
                  model,
                };
              }
            } else if (ev.type === 'error' || ev.type === 'turn.failed') {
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
        yield { type: 'error', ...classifyCliError(sawError || stderrBuf || `codex exited with code ${exitCode}`) };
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
