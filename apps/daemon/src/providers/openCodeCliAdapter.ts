import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { OpenCodeCliConfigSchema, type ModelCatalogEntry, type ProviderRuntimeProbe } from '@command-center/shared';
import { OPENCODE_FREE_MODELS, normalizeOpenCodeModelId } from './openCodeApiAdapter.js';
import { killProcessTree, probeCliRuntime, resolveSpawnTarget } from './processUtils.js';
import { classifyCliError } from './providerCatalog.js';
import { SlotSemaphore } from './slotSemaphore.js';
import type {
  AgentTurnRequest,
  HealthCheckResult,
  ModelProviderAdapter,
  ProviderCapabilities,
  SlotMetrics,
  TurnEvent,
} from './types.js';

export const OPENCODE_CLI_INSTALL_HINT =
  'Install OpenCode CLI (npm install -g opencode-ai) or authenticate via https://opencode.ai/auth';

export class OpenCodeCliAdapter implements ModelProviderAdapter {
  public readonly id: string;
  public readonly name: string;
  public readonly kind = 'opencode_cli' as const;
  public readonly capabilities: ProviderCapabilities;

  private readonly command: string;
  private readonly extraArgs: string[];
  private readonly defaultModel: string;
  private readonly semaphore: SlotSemaphore;
  private activeChildren = new Set<ChildProcessWithoutNullStreams>();

  constructor(
    id: string,
    name: string,
    rawConfig: Record<string, unknown>,
    maxSlots: number,
    onSlotChange?: (metrics: SlotMetrics) => void,
  ) {
    const cfg = OpenCodeCliConfigSchema.parse(rawConfig);
    this.id = id;
    this.name = name;
    this.command = cfg.command;
    this.extraArgs = cfg.args;
    this.defaultModel = normalizeOpenCodeModelId(cfg.model || 'big-pickle');
    const meta = OPENCODE_FREE_MODELS.find((m) => m.id.toLowerCase() === this.defaultModel.toLowerCase());
    this.capabilities = {
      streaming: true,
      nativeToolLoop: true,
      supportsVision: meta?.supportsVision ?? false,
      supportsTools: meta?.supportsTools ?? true,
      supportsReasoningEffort: meta?.supportsReasoningEffort ?? false,
      maxContextTokens: meta?.contextWindow ?? 200_000,
      isLocal: false,
    };
    this.semaphore = new SlotSemaphore(maxSlots, onSlotChange);
  }

  getSlotMetrics(): SlotMetrics {
    return this.semaphore.getMetrics();
  }

  getModelCatalog(): ModelCatalogEntry[] {
    return OPENCODE_FREE_MODELS;
  }

  getRuntimeProbe(): ProviderRuntimeProbe {
    const probe = probeCliRuntime(this.command, ['--version']);
    return {
      family: 'local',
      cliCommand: this.command,
      cliInstalled: probe.installed,
      cliPath: probe.path,
      cliVersion: probe.version,
      installHint: OPENCODE_CLI_INSTALL_HINT,
      authMode: 'oauth',
      hasVaultApiKey: false,
      vaultKeyHandle: null,
    };
  }

  private static detectSupportedRunFlags(command: string): { formatJson: boolean } {
    try {
      const target = resolveSpawnTarget(command, ['run', '--help']);
      const out = execFileSync(target.executable, target.args, {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 3000,
        env: { ...process.env, ...(target.extraEnv ?? {}) },
      });
      return { formatJson: /--format\b/i.test(out) };
    } catch (err) {
      const stdout =
        err && typeof err === 'object' && 'stdout' in err ? String((err as { stdout?: unknown }).stdout ?? '') : '';
      return { formatJson: /--format\b/i.test(stdout) };
    }
  }

  async checkHealth(): Promise<HealthCheckResult> {
    const start = Date.now();
    const runtimeProbe = this.getRuntimeProbe();
    if (!runtimeProbe.cliInstalled) {
      return {
        ok: false,
        status: 'not_configured',
        latencyMs: Date.now() - start,
        detail: `CLI "${this.command}" not installed. ${OPENCODE_CLI_INSTALL_HINT}`,
        runtimeProbe,
        models: OPENCODE_FREE_MODELS.map((m) => m.id),
      };
    }
    return {
      ok: true,
      status: 'healthy',
      latencyMs: Date.now() - start,
      detail: `Connected (${runtimeProbe.cliVersion || this.command})`,
      runtimeProbe,
      models: OPENCODE_FREE_MODELS.map((m) => m.id),
    };
  }

  async *executeTurn(req: AgentTurnRequest): AsyncGenerator<TurnEvent> {
    const release = await this.semaphore.acquire(req.signal);
    const model = normalizeOpenCodeModelId(req.modelOverride || this.defaultModel);
    const flags = OpenCodeCliAdapter.detectSupportedRunFlags(this.command);

    const args = [
      ...this.extraArgs,
      'run',
      '--model',
      model,
      ...(flags.formatJson ? ['--format', 'json'] : []),
    ];

    let child: ChildProcessWithoutNullStreams | null = null;
    try {
      const target = resolveSpawnTarget(this.command, args);
      const historyLines = req.messages
        .slice(0, -1)
        .map((m) => `[${m.role.toUpperCase()}]\n${m.content}`)
        .join('\n\n');
      const latest = req.messages[req.messages.length - 1];
      const imageNote =
        latest?.images && latest.images.length > 0
          ? `\n\n[Attached images: ${latest.images.map((i) => i.localPath).join(', ')}]`
          : '';
      const stdinPrompt = [req.systemPrompt, historyLines, (latest?.content ?? '') + imageNote]
        .filter(Boolean)
        .join('\n\n');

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
            const evType = typeof ev.type === 'string' ? ev.type : '';
            if (evType === 'text' || evType === 'text_delta' || evType === 'assistant') {
              const text =
                typeof ev.text === 'string'
                  ? ev.text
                  : typeof ev.delta === 'string'
                    ? ev.delta
                    : typeof ev.content === 'string'
                      ? ev.content
                      : '';
              if (text) {
                emittedText = true;
                yield { type: 'text_delta', text };
              }
            } else if (evType === 'reasoning' || evType === 'reasoning_delta' || evType === 'thinking') {
              const text = typeof ev.text === 'string' ? ev.text : typeof ev.delta === 'string' ? ev.delta : '';
              if (text) {
                yield { type: 'reasoning_delta', text };
              }
            } else if (evType === 'step_finish' || evType === 'usage') {
              const usage = ev.usage as
                | { input_tokens?: number; output_tokens?: number; cached_tokens?: number }
                | undefined;
              if (usage) {
                yield {
                  type: 'usage',
                  inputTokens: usage.input_tokens,
                  outputTokens: usage.output_tokens,
                  cachedTokens: usage.cached_tokens,
                  cachedIncludedInInput: true,
                  reasoningIncludedInOutput: true,
                  scope: 'turn_total',
                  model,
                };
              }
            } else if (evType === 'completed' || evType === 'turn.completed') {
              if (typeof ev.text === 'string' && ev.text && !emittedText) {
                emittedText = true;
                yield { type: 'text_delta', text: ev.text };
              }
            } else if (evType === 'error' || evType === 'turn.failed') {
              sawError = String(
                (ev.error as { message?: string } | undefined)?.message ?? ev.message ?? line,
              );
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
        yield {
          type: 'error',
          ...classifyCliError(sawError || stderrBuf || `opencode exited with code ${exitCode}`),
        };
        return;
      }
      yield { type: 'completed', finishReason: 'stop', model };
    } catch (err) {
      if (req.signal.aborted) {
        yield { type: 'completed', finishReason: 'cancelled', model };
      } else {
        yield {
          type: 'error',
          ...classifyCliError(err instanceof Error ? err.message : String(err)),
        };
      }
    } finally {
      if (child) {
        this.activeChildren.delete(child);
        killProcessTree(child);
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
