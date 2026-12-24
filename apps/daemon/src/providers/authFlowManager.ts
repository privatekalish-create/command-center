import crypto from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import type { ProviderAuthSession, ProviderRecord } from '@command-center/shared';
import { killProcessTree, resolveSpawnTarget } from './processUtils.js';

interface ActiveAuthFlow {
  session: ProviderAuthSession;
  child: ChildProcess;
  timer: NodeJS.Timeout;
}

function defaultAuthArgs(provider: ProviderRecord): { command: string; args: string[]; instructions: string } {
  const cfg = provider.config;
  const command = String(cfg.command ?? '');
  const overrideArgs = Array.isArray(cfg.authArgs) ? cfg.authArgs.map((a) => String(a)) : null;

  switch (provider.kind) {
    case 'claude_cli':
      return {
        command: command || 'claude',
        args: overrideArgs ?? ['auth', 'login'],
        instructions: 'Complete Anthropic OAuth sign-in in your browser or follow the verification link below.',
      };
    case 'codex_cli':
      return {
        command: command || 'codex',
        args: overrideArgs ?? ['login', '--device-auth'],
        instructions: 'Open the OpenAI verification link below and enter the device code to sign in with ChatGPT.',
      };
    case 'grok_cli':
      return {
        command: command || 'grok',
        args: overrideArgs ?? ['auth', 'login', '--device-code'],
        instructions: 'Open the xAI verification link (auth.x.ai) and enter the device code to sign in with Grok.',
      };
    case 'google_acp': {
      const cmd = command || 'agy';
      const isAgy = cmd.toLowerCase().includes('agy') || cmd.toLowerCase().includes('antigravity');
      return {
        command: cmd,
        args: overrideArgs ?? (isAgy ? ['acp', '--login'] : []),
        instructions: isAgy
          ? 'Sign in to your Google Account (Antigravity CLI shares sign-in with Antigravity App). Complete the browser flow or paste the login code if prompted.'
          : 'Complete Google OAuth sign-in in your browser to link your Google AI subscription.',
      };
    }
    default:
      throw new Error(`Interactive CLI sign-in is not supported for provider kind "${provider.kind}"`);
  }
}

function parseVerificationInfo(text: string): { url: string | null; code: string | null } {
  const urlMatch = text.match(/https?:\/\/[^\s"'<>]+/i);
  const explicitCodeMatch = text.match(/(?:code|enter(?:\s+code)?)\s*[:=]\s*([A-Z0-9]{4,6}-[A-Z0-9]{4,6})/i);
  const standaloneCodeMatch = text.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/);
  return {
    url: urlMatch ? urlMatch[0].replace(/[.,;)]+$/, '') : null,
    code: explicitCodeMatch ? explicitCodeMatch[1] : standaloneCodeMatch ? standaloneCodeMatch[1] : null,
  };
}

export class AuthFlowManager {
  private sessions = new Map<string, ProviderAuthSession>();
  private active = new Map<string, ActiveAuthFlow>();

  constructor(private readonly onAuthCompleted?: (providerId: string) => Promise<void> | void) {}

  getSession(providerId: string): ProviderAuthSession | null {
    return this.sessions.get(providerId) ?? null;
  }

  startAuthFlow(provider: ProviderRecord): ProviderAuthSession {
    this.cancelAuthFlow(provider.id);

    const { command, args, instructions } = defaultAuthArgs(provider);
    const target = resolveSpawnTarget(command, args);

    const session: ProviderAuthSession = {
      id: `auth-${crypto.randomUUID().slice(0, 10)}`,
      providerId: provider.id,
      kind: provider.kind,
      status: 'starting',
      verificationUrl: null,
      userCode: null,
      instructions,
      outputLog: '',
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    this.sessions.set(provider.id, session);

    const child = spawn(target.executable, target.args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      env: { ...process.env, ...(target.extraEnv ?? {}), NO_COLOR: '1' },
    });

    const timer = setTimeout(() => {
      if (this.active.get(provider.id)?.child === child) {
        session.status = 'failed';
        session.finishedAt = new Date().toISOString();
        session.outputLog += '\n[Timed out waiting for sign-in completion]';
        killProcessTree(child);
        this.active.delete(provider.id);
      }
    }, 5 * 60_000);
    timer.unref?.();

    this.active.set(provider.id, { session, child, timer });

    const appendOutput = (chunk: Buffer) => {
      const text = chunk.toString('utf-8');
      session.outputLog = (session.outputLog + text).slice(-4000);
      const parsed = parseVerificationInfo(session.outputLog);
      if (parsed.url && !session.verificationUrl) session.verificationUrl = parsed.url;
      if (parsed.code && !session.userCode) session.userCode = parsed.code;
      if ((session.verificationUrl || session.userCode) && session.status === 'starting') {
        session.status = 'awaiting_user';
      }
    };

    child.stdout?.on('data', appendOutput);
    child.stderr?.on('data', appendOutput);

    child.on('error', (err) => {
      if (this.active.get(provider.id)?.child !== child) return;
      clearTimeout(timer);
      this.active.delete(provider.id);
      session.status = 'failed';
      session.finishedAt = new Date().toISOString();
      session.outputLog += `\n${err.message}`;
    });

    child.on('exit', (code) => {
      if (this.active.get(provider.id)?.child !== child) return;
      clearTimeout(timer);
      this.active.delete(provider.id);
      session.finishedAt = new Date().toISOString();
      if (code === 0) {
        session.status = 'completed';
        void this.onAuthCompleted?.(provider.id);
      } else if (session.status !== 'cancelled') {
        session.status = 'failed';
        if (!session.outputLog.trim()) {
          session.outputLog = `Sign-in exited with code ${code ?? 'null'}`;
        }
      }
    });

    return { ...session };
  }

  cancelAuthFlow(providerId: string): boolean {
    const flow = this.active.get(providerId);
    if (!flow) return false;
    clearTimeout(flow.timer);
    flow.session.status = 'cancelled';
    flow.session.finishedAt = new Date().toISOString();
    killProcessTree(flow.child);
    this.active.delete(providerId);
    return true;
  }

  dispose(): void {
    for (const id of Array.from(this.active.keys())) {
      this.cancelAuthFlow(id);
    }
  }
}
