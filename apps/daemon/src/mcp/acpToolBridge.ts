import crypto from 'node:crypto';
import type {} from '@fastify/rate-limit';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { APP_VERSION, type RiskCategory, type RiskTier } from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';
import type { DelegateTaskHandler, InboxWakeHandler } from '../tools/builtinTools.js';
import type { ToolExecutionOutcome, ToolRegistry } from '../tools/toolRegistry.js';

export interface AcpBridgeToolStep {
  callId: string;
  toolName: string;
  source: 'builtin' | 'mcp';
  accountScope: string | null;
  riskTier: RiskTier;
  decision: ToolExecutionOutcome['decision'];
  tainted: boolean;
  durationMs: number;
}

export interface AcpBridgeTurnContext {
  agentId: string;
  jobId: string;
  channelId: string;
  channelKind?: 'dm' | 'room';
  quietExitEnabled?: boolean;
  signal: AbortSignal;
  getTurnTainted: () => boolean;
  markTainted: () => void;
  markMutatedBrain: () => void;
  setQuietExitReason: (reason: string) => void;
  recordToolStep: (step: AcpBridgeToolStep) => void;
  consumeLiveInboxNotice?: () => string | null;
  onDelegateTask?: DelegateTaskHandler;
  onInboxMessageSent?: InboxWakeHandler;
  activityCallbacks?: {
    onStart?: (info: { callId: string; toolName: string; source: 'builtin' | 'mcp'; args: Record<string, unknown> }) => void;
    onApprovalWait?: (info: {
      callId: string;
      toolName: string;
      scopeSummary: string;
      riskCategory?: RiskCategory | null;
      riskReason?: string | null;
    }) => void;
    onResume?: (info: { callId: string; toolName: string }) => void;
    onEnd?: (outcome: ToolExecutionOutcome & { callId: string; toolName: string; rawOutputRedacted: string }) => void;
  };
}

interface BridgeSession {
  sessionKey: string;
  agentId: string;
  defaultChannelKind?: 'dm' | 'room';
  defaultQuietExitEnabled?: boolean;
  tokenHash: Buffer;
  activeTurn: AcpBridgeTurnContext | null;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
}

const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 600;
const RATE_LIMIT_MAX_FAILED_AUTH = 60;

// Inline Node stdio-to-HTTP relay for ACP CLIs that do not advertise mcpCapabilities.http.
// Uses node:http with timeout: 0 so long operator approval waits never time out inside undici.
// Works seamlessly inside packaged Electron app.asar via ELECTRON_RUN_AS_NODE=1.
const INLINE_STDIO_RELAY_JS = `
const http = require('node:http');
const url = new URL(process.env.CC_MCP_URL);
const token = process.env.CC_MCP_TOKEN;
let buf = '';
let queue = Promise.resolve();

function forward(line) {
  return new Promise((resolve) => {
    let parsedId = null;
    try {
      const p = JSON.parse(line);
      if (p && p.id !== undefined) parsedId = p.id;
    } catch {}
    const payload = Buffer.from(line, 'utf8');
    const req = http.request({
      hostname: url.hostname,
      port: url.port || 80,
      path: url.pathname + url.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': payload.length,
        'Authorization': 'Bearer ' + token,
      },
      timeout: 0,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8').trim();
        if (res.statusCode === 200 && body) {
          process.stdout.write(body + '\\n');
        } else if (res.statusCode >= 400 && parsedId !== null) {
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: parsedId,
            error: { code: -32603, message: 'Bridge HTTP ' + res.statusCode + ': ' + body.slice(0, 200) },
          }) + '\\n');
        }
        resolve();
      });
    });
    req.setTimeout(0);
    req.on('error', (err) => {
      if (parsedId !== null) {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: parsedId,
          error: { code: -32603, message: 'Bridge relay error: ' + err.message },
        }) + '\\n');
      }
      resolve();
    });
    req.write(payload);
    req.end();
  });
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let nl = buf.indexOf('\\n');
  while (nl !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (line) queue = queue.then(() => forward(line));
    nl = buf.indexOf('\\n');
  }
});
process.stdin.on('end', () => {
  const tail = buf.trim();
  if (tail) queue = queue.then(() => forward(tail));
  queue.then(() => process.exit(0));
});
`.trim();

function sha256Buf(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

export class AcpToolBridge {
  private sessions = new Map<string, BridgeSession>();
  private requestTimestamps = new Map<string, number[]>();
  private failedAuthTimestamps = new Map<string, number[]>();
  private loopbackBaseUrl = '';

  constructor(
    private readonly store: CommandCenterStore,
    private readonly toolRegistry: ToolRegistry,
  ) {}

  setLoopbackBaseUrl(url: string): void {
    let end = url.length;
    while (end > 0 && url[end - 1] === '/') end -= 1;
    this.loopbackBaseUrl = url.slice(0, end);
  }

  getLoopbackBaseUrl(): string {
    return this.loopbackBaseUrl;
  }

  createSession(params: {
    agentId: string;
    supportsHttpMcp: boolean;
    channelKind?: 'dm' | 'room';
    quietExitEnabled?: boolean;
  }): {
    sessionKey: string;
    mcpServerConfig: Record<string, unknown>;
    dispose: () => void;
  } | null {
    if (!this.loopbackBaseUrl) return null;

    const sessionKey = `cc-mcp-${crypto.randomBytes(12).toString('hex')}`;
    const token = crypto.randomBytes(32).toString('hex');
    this.sessions.set(sessionKey, {
      sessionKey,
      agentId: params.agentId,
      defaultChannelKind: params.channelKind,
      defaultQuietExitEnabled: params.quietExitEnabled ?? false,
      tokenHash: sha256Buf(token),
      activeTurn: null,
    });

    const endpointUrl = `${this.loopbackBaseUrl}/internal/mcp/${sessionKey}`;
    const mcpServerConfig: Record<string, unknown> = params.supportsHttpMcp
      ? {
          type: 'http',
          name: 'command-center',
          url: endpointUrl,
          headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
        }
      : {
          name: 'command-center',
          command: process.execPath,
          args: ['-e', INLINE_STDIO_RELAY_JS],
          env: [
            { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
            { name: 'CC_MCP_URL', value: endpointUrl },
            { name: 'CC_MCP_TOKEN', value: token },
          ],
        };

    return {
      sessionKey,
      mcpServerConfig,
      dispose: () => {
        this.sessions.delete(sessionKey);
      },
    };
  }

  bindTurn(sessionKey: string, turnCtx: AcpBridgeTurnContext): () => void {
    const session = this.sessions.get(sessionKey);
    if (!session) return () => {};
    session.activeTurn = turnCtx;
    let unbound = false;
    return () => {
      if (unbound) return;
      unbound = true;
      const cur = this.sessions.get(sessionKey);
      if (cur && cur.activeTurn === turnCtx) {
        cur.activeTurn = null;
      }
    };
  }

  private enforceRateLimit(
    bucket: Map<string, number[]>,
    key: string,
    maxCount: number,
  ): boolean {
    const now = Date.now();
    const cutoff = now - RATE_LIMIT_WINDOW_MS;
    const existing = bucket.get(key);
    const recent = existing ? existing.filter((ts) => ts > cutoff) : [];
    if (recent.length >= maxCount) {
      bucket.set(key, recent);
      return false;
    }
    recent.push(now);
    bucket.set(key, recent);
    return true;
  }

  private verifyAccess(req: FastifyRequest, reply: FastifyReply, sessionKey: string): BridgeSession | null {
    const remoteIp = req.ip || '';
    if (!LOOPBACK_IPS.has(remoteIp)) {
      void reply.code(403).send({ error: 'ACP MCP bridge is restricted to loopback connections.' });
      return null;
    }

    if (!this.enforceRateLimit(this.requestTimestamps, remoteIp, RATE_LIMIT_MAX_REQUESTS)) {
      void reply.code(429).send({ error: 'Too many ACP MCP bridge requests. Please slow down.' });
      return null;
    }

    const session = this.sessions.get(sessionKey);
    if (!session) {
      if (!this.enforceRateLimit(this.failedAuthTimestamps, remoteIp, RATE_LIMIT_MAX_FAILED_AUTH)) {
        void reply.code(429).send({ error: 'Too many failed ACP MCP bridge authentication attempts.' });
        return null;
      }
      void reply.code(401).send({ error: 'Unknown or expired ACP MCP bridge session.' });
      return null;
    }

    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      if (!this.enforceRateLimit(this.failedAuthTimestamps, remoteIp, RATE_LIMIT_MAX_FAILED_AUTH)) {
        void reply.code(429).send({ error: 'Too many failed ACP MCP bridge authentication attempts.' });
        return null;
      }
      void reply.code(401).send({ error: 'Missing Bearer token.' });
      return null;
    }

    const providedHash = sha256Buf(token);
    if (providedHash.length !== session.tokenHash.length || !crypto.timingSafeEqual(providedHash, session.tokenHash)) {
      if (!this.enforceRateLimit(this.failedAuthTimestamps, remoteIp, RATE_LIMIT_MAX_FAILED_AUTH)) {
        void reply.code(429).send({ error: 'Too many failed ACP MCP bridge authentication attempts.' });
        return null;
      }
      void reply.code(401).send({ error: 'Invalid Bearer token.' });
      return null;
    }

    return session;
  }

  registerRoutes(app: FastifyInstance): void {
    const bridgeRateLimit = { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } };

    app.get('/internal/mcp/:sessionKey', bridgeRateLimit, async (_req, reply) => {
      return reply.code(405).send({ error: 'Method Not Allowed: stateless MCP HTTP endpoint does not offer SSE GET stream.' });
    });

    app.delete('/internal/mcp/:sessionKey', bridgeRateLimit, async (req, reply) => {
      const { sessionKey } = req.params as { sessionKey: string };
      const session = this.verifyAccess(req, reply, sessionKey);
      if (!session) return;
      return reply.code(200).send({ ok: true });
    });

    app.post('/internal/mcp/:sessionKey', bridgeRateLimit, async (req, reply) => {
      const { sessionKey } = req.params as { sessionKey: string };
      const session = this.verifyAccess(req, reply, sessionKey);
      if (!session) return;

      const msg = (req.body ?? {}) as JsonRpcRequest;
      // Notifications carry no id -> HTTP 202 empty body per MCP Streamable HTTP spec
      if (msg.id === undefined) {
        return reply.code(202).send();
      }

      const id = msg.id;
      const method = typeof msg.method === 'string' ? msg.method : '';
      const params = msg.params && typeof msg.params === 'object' ? msg.params : {};

      if (method === 'initialize') {
        const protocolVersion =
          typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26';
        return reply.code(200).send({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'command-center-tools', version: APP_VERSION },
          },
        });
      }

      if (method === 'ping') {
        return reply.code(200).send({ jsonrpc: '2.0', id, result: {} });
      }

      if (method === 'tools/list') {
        const agent = this.store.getAgent(session.agentId);
        if (!agent) {
          return reply.code(200).send({
            jsonrpc: '2.0',
            id,
            error: { code: -32000, message: `Agent "${session.agentId}" no longer exists.` },
          });
        }
        const tools = this.toolRegistry
          .listAllowedToolsForAgent(agent, {
            channelKind: session.activeTurn?.channelKind ?? session.defaultChannelKind,
            quietExitEnabled: session.activeTurn?.quietExitEnabled ?? session.defaultQuietExitEnabled ?? false,
          })
          .map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          }));
        return reply.code(200).send({ jsonrpc: '2.0', id, result: { tools } });
      }

      if (method === 'tools/call') {
        const turn = session.activeTurn;
        if (!turn) {
          return reply.code(200).send({
            jsonrpc: '2.0',
            id,
            error: {
              code: -32000,
              message: 'No active Command Center turn bound to this ACP bridge session',
            },
          });
        }

        const agent = this.store.getAgent(session.agentId);
        if (!agent) {
          return reply.code(200).send({
            jsonrpc: '2.0',
            id,
            error: { code: -32000, message: `Agent "${session.agentId}" no longer exists.` },
          });
        }

        const toolName = typeof params.name === 'string' ? params.name : '';
        const effectiveChannelKind = turn.channelKind ?? session.defaultChannelKind;
        const effectiveQuietExit = turn.quietExitEnabled ?? session.defaultQuietExitEnabled ?? false;
        if (toolName === 'report_quiet_exit' && !effectiveQuietExit) {
          return reply.code(200).send({
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    error: 'POLICY_DENIED',
                    reason:
                      'report_quiet_exit is only available on automated background routines/webhooks and quiet-exit inbox wakes.',
                  }),
                },
              ],
              isError: true,
            },
          });
        }
        if (toolName === 'delegate_task' && effectiveChannelKind === 'dm') {
          return reply.code(200).send({
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    error: 'POLICY_DENIED',
                    reason:
                      'delegate_task is only available in shared multi-agent rooms. Use agent_send_message / agent_read_inbox to communicate with other agents from a 1-on-1 DM.',
                  }),
                },
              ],
              isError: true,
            },
          });
        }

        const rawArgs = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
        const callId = `acp-mcp-${crypto.randomUUID().slice(0, 8)}`;

        // Bind per-call AbortController to BOTH turn.signal and client HTTP disconnect
        // (Node 22 pitfall: listen to reply.raw 'close' checking !writableEnded + req.raw 'aborted', NOT req.raw 'close').
        const callAbort = new AbortController();
        let callSettled = false;
        const onTurnAbort = () => {
          if (!callAbort.signal.aborted) {
            callAbort.abort(turn.signal.reason ?? new Error('Turn aborted'));
          }
        };
        const onDisconnect = () => {
          if (!callSettled && !reply.raw.writableEnded && !callAbort.signal.aborted) {
            callAbort.abort(new Error('MCP client disconnected or timed out'));
          }
        };
        if (turn.signal.aborted) {
          onTurnAbort();
        } else {
          turn.signal.addEventListener('abort', onTurnAbort, { once: true });
        }
        reply.raw.on('close', onDisconnect);
        req.raw.on('aborted', onDisconnect);

        let outcome: ToolExecutionOutcome;
        try {
          outcome = await this.toolRegistry.executeToolCall({
            agent,
            jobId: turn.jobId,
            channelId: turn.channelId,
            callId,
            qualifiedName: toolName,
            args: rawArgs,
            turnTainted: turn.getTurnTainted(),
            signal: callAbort.signal,
            onDelegateTask: turn.onDelegateTask,
            onInboxMessageSent: turn.onInboxMessageSent,
            activityCallbacks: turn.activityCallbacks,
            channelKind: effectiveChannelKind,
            quietExitEnabled: effectiveQuietExit,
          });
        } finally {
          callSettled = true;
          turn.signal.removeEventListener('abort', onTurnAbort);
          reply.raw.removeListener('close', onDisconnect);
          req.raw.removeListener('aborted', onDisconnect);
        }

        if (outcome.tainted) turn.markTainted();
        if (outcome.mutatedBrain) turn.markMutatedBrain();
        if (outcome.quietExitReason) turn.setQuietExitReason(outcome.quietExitReason);
        turn.recordToolStep({
          callId,
          toolName,
          source: outcome.source,
          accountScope: outcome.accountScope,
          riskTier: outcome.riskTier,
          decision: outcome.decision,
          tainted: outcome.tainted,
          durationMs: outcome.durationMs,
        });

        if (reply.raw.destroyed || reply.raw.writableEnded) {
          return;
        }

        const content: Array<{ type: 'text'; text: string }> = [{ type: 'text', text: outcome.output }];
        const liveNotice = turn.consumeLiveInboxNotice?.();
        if (liveNotice && liveNotice.trim()) {
          content.push({ type: 'text', text: liveNotice });
        }

        return reply.code(200).send({
          jsonrpc: '2.0',
          id,
          result: {
            content,
            isError: outcome.decision === 'denied' || outcome.decision === 'error',
          },
        });
      }

      return reply.code(200).send({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    });
  }

  dispose(): void {
    this.sessions.clear();
    this.requestTimestamps.clear();
    this.failedAuthTimestamps.clear();
  }
}
