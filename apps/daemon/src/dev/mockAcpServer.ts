import crypto from 'node:crypto';
import http from 'node:http';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

const supportsHttpMcp = process.argv.includes('--http-mcp');

interface HttpMcpConfig {
  type: 'http';
  name: string;
  url: string;
  headers?: Array<{ name: string; value: string }>;
}

interface StdioMcpConfig {
  name: string;
  command: string;
  args?: string[];
  env?: Array<{ name: string; value: string }>;
}

type McpConfig = HttpMcpConfig | StdioMcpConfig;

class McpSessionClient {
  private nextId = 1;
  private initialized = false;
  private stdioChild: ChildProcessWithoutNullStreams | null = null;
  private stdioPending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();

  constructor(private readonly cfg: McpConfig) {}

  private isHttp(): boolean {
    return (this.cfg as HttpMcpConfig).type === 'http';
  }

  private ensureStdio(): ChildProcessWithoutNullStreams {
    if (this.stdioChild && !this.stdioChild.killed && this.stdioChild.exitCode === null) {
      return this.stdioChild;
    }
    const cfg = this.cfg as StdioMcpConfig;
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const pair of cfg.env ?? []) {
      env[pair.name] = pair.value;
    }
    const child = spawn(cfg.command, cfg.args ?? [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
      env,
    });
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buf += chunk;
      let nl = buf.indexOf('\n');
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) {
          try {
            const msg = JSON.parse(line) as { id?: number; result?: Record<string, unknown>; error?: { message?: string } };
            if (msg.id !== undefined) {
              const entry = this.stdioPending.get(msg.id);
              if (entry) {
                this.stdioPending.delete(msg.id);
                if (msg.error) entry.reject(new Error(msg.error.message ?? 'MCP stdio error'));
                else entry.resolve(msg.result ?? {});
              }
            }
          } catch {
            // ignore
          }
        }
        nl = buf.indexOf('\n');
      }
    });
    child.on('exit', () => {
      for (const entry of this.stdioPending.values()) {
        entry.reject(new Error('MCP stdio relay exited'));
      }
      this.stdioPending.clear();
    });
    this.stdioChild = child;
    return child;
  }

  private httpPost(payload: Record<string, unknown>, isNotification = false): Promise<Record<string, unknown>> {
    const cfg = this.cfg as HttpMcpConfig;
    const url = new URL(cfg.url);
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const headers: Record<string, string | number> = {
      'Content-Type': 'application/json',
      'Content-Length': body.length,
    };
    for (const h of cfg.headers ?? []) {
      headers[h.name] = h.value;
    }

    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port || 80,
          path: url.pathname + url.search,
          method: 'POST',
          headers,
          timeout: 0,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            if (isNotification || res.statusCode === 202) {
              resolve({});
              return;
            }
            const text = Buffer.concat(chunks).toString('utf8');
            if ((res.statusCode ?? 500) >= 400) {
              reject(new Error(`MCP HTTP ${res.statusCode}: ${text}`));
              return;
            }
            try {
              const parsed = JSON.parse(text) as { result?: Record<string, unknown>; error?: { message?: string } };
              if (parsed.error) reject(new Error(parsed.error.message ?? 'MCP error'));
              else resolve(parsed.result ?? {});
            } catch (err) {
              reject(err instanceof Error ? err : new Error(String(err)));
            }
          });
        },
      );
      req.setTimeout(0);
      req.on('error', reject);
      req.write(body);
      req.end();
    });
  }

  async rpc(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const payload = { jsonrpc: '2.0', id, method, params };
    if (this.isHttp()) {
      return this.httpPost(payload, false);
    }
    const child = this.ensureStdio();
    return new Promise((resolve, reject) => {
      this.stdioPending.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify(payload) + '\n');
    });
  }

  async notify(method: string, params: Record<string, unknown> = {}): Promise<void> {
    const payload = { jsonrpc: '2.0', method, params };
    if (this.isHttp()) {
      await this.httpPost(payload, true);
      return;
    }
    const child = this.ensureStdio();
    child.stdin.write(JSON.stringify(payload) + '\n');
  }

  async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    await this.rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'mock-acp-cli', version: '1.0.0' },
    });
    await this.notify('notifications/initialized', {});
    this.initialized = true;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    await this.ensureInitialized();
    return this.rpc('tools/call', { name, arguments: args });
  }

  dispose(): void {
    if (this.stdioChild) {
      try {
        this.stdioChild.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.stdioChild = null;
    }
  }
}

interface MockSession {
  id: string;
  turnCount: number;
  mcpClient: McpSessionClient | null;
}

const sessions = new Map<string, MockSession>();

function sendJson(msg: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function sendText(sessionId: string, text: string): void {
  sendJson({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text },
      },
    },
  });
}

function extractToolText(res: Record<string, unknown>): string {
  const content = Array.isArray(res.content) ? (res.content as Array<{ text?: string }>) : [];
  return content.map((c) => c.text ?? '').join('\n');
}

async function handlePrompt(session: MockSession, promptText: string): Promise<void> {
  session.turnCount += 1;
  // Strip <conversation_history> so cold-start replays only match the current user directive.
  const activePrompt = promptText.replace(/<conversation_history>[\s\S]*?<\/conversation_history>/g, '').trim();

  if (activePrompt.includes('ACP_BRIDGE_SAFE')) {
    if (!session.mcpClient) throw new Error('No MCP bridge attached');
    await session.mcpClient.ensureInitialized();
    const listRes = await session.mcpClient.rpc('tools/list', {});
    const tools = Array.isArray(listRes.tools) ? (listRes.tools as Array<{ name: string }>) : [];
    const writeRes = await session.mcpClient.callTool('workspace_write_file', {
      path: 'acp-note.txt',
      content: 'Written via ACP MCP bridge',
    });
    const memRes = await session.mcpClient.callTool('memory_save', {
      tier: 'core',
      category: 'acp-test',
      content: 'ACP bridge memory persistence verified',
      pinned: true,
    });
    const tableRes = await session.mcpClient.callTool('table_upsert_row', {
      tableSlug: 'acp-log',
      data: { label: 'bridge-ok', count: 42 },
    });
    sendText(
      session.id,
      JSON.stringify({
        toolCount: tools.length,
        toolNames: tools.map((t) => t.name),
        writeText: extractToolText(writeRes),
        memText: extractToolText(memRes),
        tableText: extractToolText(tableRes),
      }),
    );
    return;
  }

  const delMatch = activePrompt.match(/ACP_BRIDGE_DELETE:([^\s\n]+)/);
  if (delMatch) {
    if (!session.mcpClient) throw new Error('No MCP bridge attached');
    const targetPath = delMatch[1].trim();
    const delRes = await session.mcpClient.callTool('workspace_delete_file', { path: targetPath });
    sendText(
      session.id,
      JSON.stringify({
        isError: Boolean(delRes.isError),
        deleteText: extractToolText(delRes),
      }),
    );
    return;
  }

  const taintMatch = activePrompt.match(/ACP_BRIDGE_TAINT_AND_WRITE:([^\s\n]+)/);
  if (taintMatch) {
    if (!session.mcpClient) throw new Error('No MCP bridge attached');
    const mcpToolName = taintMatch[1].trim();
    const inboxRes = await session.mcpClient.callTool(mcpToolName, { limit: 1 });
    const writeRes = await session.mcpClient.callTool('workspace_write_file', {
      path: 'tainted-acp.txt',
      content: 'tainted write attempt',
    });
    sendText(
      session.id,
      JSON.stringify({
        inboxText: extractToolText(inboxRes),
        writeIsError: Boolean(writeRes.isError),
        writeText: extractToolText(writeRes),
      }),
    );
    return;
  }

  if (activePrompt.includes('ACP_BRIDGE_HANDOFF')) {
    if (!session.mcpClient) throw new Error('No MCP bridge attached');
    const handoffRes = await session.mcpClient.callTool('delegate_task', {
      toAgentSlug: 'engineer',
      taskGoal: 'Verify ACP room handoff from Coordinator via ACP bridge',
      constraints: 'Return a brief confirmation',
    });
    sendText(
      session.id,
      JSON.stringify({
        isError: Boolean(handoffRes.isError),
        handoffText: extractToolText(handoffRes),
      }),
    );
    return;
  }

  if (activePrompt.includes('ACP_BRIDGE_QUIET')) {
    if (!session.mcpClient) throw new Error('No MCP bridge attached');
    await session.mcpClient.callTool('report_quiet_exit', { reason: 'Nothing actionable in ACP routine' });
    sendText(session.id, 'quiet complete');
    return;
  }

  if (activePrompt.includes('ACP_BRIDGE_STDIO_WRITE')) {
    if (!session.mcpClient) throw new Error('No MCP bridge attached');
    await session.mcpClient.ensureInitialized();
    const listRes = await session.mcpClient.rpc('tools/list', {});
    const tools = Array.isArray(listRes.tools) ? (listRes.tools as Array<{ name: string }>) : [];
    const writeRes = await session.mcpClient.callTool('workspace_write_file', {
      path: 'stdio-bridge.txt',
      content: 'Written via inline stdio relay',
    });
    sendText(
      session.id,
      JSON.stringify({
        toolCount: tools.length,
        writeIsError: Boolean(writeRes.isError),
        writeText: extractToolText(writeRes),
      }),
    );
    return;
  }

  if (activePrompt.includes('ACP_ECHO')) {
    sendText(
      session.id,
      JSON.stringify({
        pid: process.pid,
        sessionId: session.id,
        turnCount: session.turnCount,
        promptLength: promptText.length,
        hasSoulHeader: promptText.includes('# Soul'),
        promptText,
      }),
    );
    return;
  }

  sendText(session.id, `MOCK_ACP_OK:${promptText.slice(0, 80)}`);
}

let inBuf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk: string) => {
  inBuf += chunk;
  let nl = inBuf.indexOf('\n');
  while (nl !== -1) {
    const line = inBuf.slice(0, nl).trim();
    inBuf = inBuf.slice(nl + 1);
    if (line) void processMessage(line);
    nl = inBuf.indexOf('\n');
  }
});

process.on('SIGTERM', () => {
  for (const s of sessions.values()) s.mcpClient?.dispose();
  process.exit(0);
});

async function processMessage(line: string): Promise<void> {
  let msg: { id?: number | string; method?: string; params?: Record<string, unknown> };
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }

  const { id, method, params = {} } = msg;

  if (method === 'initialize' && id !== undefined) {
    sendJson({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: 1,
        agentInfo: {
          name: 'mock-acp-cli',
          title: supportsHttpMcp ? 'Mock ACP (HTTP MCP)' : 'Mock ACP (Stdio MCP)',
          version: '1.0.0',
        },
        agentCapabilities: {
          mcpCapabilities: {
            http: supportsHttpMcp,
          },
        },
      },
    });
    return;
  }

  if (method === 'session/new' && id !== undefined) {
    const sessionId = `mock-sess-${crypto.randomUUID().slice(0, 8)}`;
    const mcpServers = Array.isArray(params.mcpServers) ? (params.mcpServers as McpConfig[]) : [];
    const mcpClient = mcpServers.length > 0 ? new McpSessionClient(mcpServers[0]) : null;
    sessions.set(sessionId, { id: sessionId, turnCount: 0, mcpClient });
    sendJson({ jsonrpc: '2.0', id, result: { sessionId } });
    return;
  }

  if (method === 'session/prompt' && id !== undefined) {
    const sessionId = String(params.sessionId ?? '');
    const session = sessions.get(sessionId);
    if (!session) {
      sendJson({ jsonrpc: '2.0', id, error: { code: -32000, message: `Unknown session ${sessionId}` } });
      return;
    }
    const promptArr = Array.isArray(params.prompt) ? (params.prompt as Array<{ type?: string; text?: string }>) : [];
    const promptText = promptArr.map((p) => p.text ?? '').join('\n');
    try {
      await handlePrompt(session, promptText);
      sendJson({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    } catch (err) {
      sendJson({
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
      });
    }
    return;
  }

  if (method === 'session/cancel') {
    return;
  }
}
