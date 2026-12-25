import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { McpDiscoveredTool, McpServerRecord } from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';
import { resolveSpawnTarget } from '../providers/processUtils.js';
import type { EventBus } from '../runtime/eventBus.js';
import { classifyToolRisk } from '../safety/riskClassifier.js';
import type { VaultService } from '../vault/vaultService.js';

interface ActiveMcpConnection {
  client: Client;
  transport: StdioClientTransport | SSEClientTransport | StreamableHTTPClientTransport;
}

export interface QualifiedMcpTool {
  qualifiedName: string;
  serverId: string;
  serverName: string;
  accountLabel: string;
  rawToolName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  riskTier: McpDiscoveredTool['inferredRiskTier'];
}

function sanitizeSegment(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export class McpHub {
  private connections = new Map<string, ActiveMcpConnection>();
  private qualifiedIndex = new Map<string, { serverId: string; rawToolName: string }>();

  constructor(
    private readonly store: CommandCenterStore,
    private readonly eventBus: EventBus,
    private readonly vaultService?: VaultService,
  ) {}

  private emitStatus(record: McpServerRecord | null): void {
    if (record) {
      this.eventBus.emitEvent({ type: 'mcp_status', data: record });
    }
  }

  private indexServerTools(serverId: string, tools: McpDiscoveredTool[]): void {
    for (const [key, val] of this.qualifiedIndex.entries()) {
      if (val.serverId === serverId) this.qualifiedIndex.delete(key);
    }
    const prefix = `mcp__${sanitizeSegment(serverId)}__`;
    for (const tool of tools) {
      const qName = `${prefix}${sanitizeSegment(tool.name)}`;
      this.qualifiedIndex.set(qName, { serverId, rawToolName: tool.name });
    }
  }

  resolveQualifiedName(qualifiedName: string): { serverId: string; rawToolName: string } | null {
    const cached = this.qualifiedIndex.get(qualifiedName);
    if (cached) return cached;
    if (!qualifiedName.startsWith('mcp__')) return null;

    // Fallback scan over stored servers if index hasn't warmed yet
    for (const srv of this.store.listMcpServers()) {
      const prefix = `mcp__${sanitizeSegment(srv.id)}__`;
      if (!qualifiedName.startsWith(prefix)) continue;
      const suffix = qualifiedName.slice(prefix.length);
      const found = srv.discoveredTools.find((t) => sanitizeSegment(t.name) === suffix || t.name === suffix);
      if (found) {
        const entry = { serverId: srv.id, rawToolName: found.name };
        this.qualifiedIndex.set(qualifiedName, entry);
        return entry;
      }
    }
    return null;
  }

  async connectServer(serverId: string): Promise<McpServerRecord> {
    const server = this.store.getMcpServer(serverId);
    if (!server) {
      const err = new Error(`MCP server not found: ${serverId}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }

    await this.disconnectServer(serverId, false);
    this.emitStatus(this.store.updateMcpServerStatus(serverId, 'connecting', null));

    const client = new Client(
      { name: 'command-center', version: '0.2.0' },
      { capabilities: {} },
    );

    let transport: StdioClientTransport | SSEClientTransport | StreamableHTTPClientTransport;
    try {
      if (server.transport === 'stdio') {
        const command = String(server.config.command ?? '').trim();
        const args = Array.isArray(server.config.args) ? server.config.args.map(String) : [];
        const cwd = typeof server.config.cwd === 'string' && server.config.cwd.trim() ? server.config.cwd.trim() : undefined;
        const customEnv =
          server.config.env && typeof server.config.env === 'object' && !Array.isArray(server.config.env)
            ? Object.fromEntries(
                Object.entries(server.config.env as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
              )
            : {};

        if (!command) {
          throw new Error('stdio MCP server requires config.command');
        }
        const target = resolveSpawnTarget(command, args);
        const mergedEnv: Record<string, string> = {};
        for (const [k, v] of Object.entries(process.env)) {
          if (typeof v === 'string') mergedEnv[k] = v;
        }
        Object.assign(mergedEnv, customEnv, target.extraEnv ?? {});

        transport = new StdioClientTransport({
          command: target.executable,
          args: target.args,
          cwd,
          env: mergedEnv,
          stderr: 'pipe',
        });
      } else if (server.transport === 'sse') {
        const url = String(server.config.url ?? '').trim();
        if (!url) throw new Error('sse MCP server requires config.url');
        transport = new SSEClientTransport(new URL(url));
      } else {
        const url = String(server.config.url ?? '').trim();
        if (!url) throw new Error('streamable_http MCP server requires config.url');
        const headers: Record<string, string> =
          server.config.headers && typeof server.config.headers === 'object' && !Array.isArray(server.config.headers)
            ? Object.fromEntries(
                Object.entries(server.config.headers as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
              )
            : {};
        if (
          this.vaultService &&
          typeof server.config.vaultKeyHandle === 'string' &&
          server.config.vaultKeyHandle.trim() &&
          typeof server.config.vaultHeaderName === 'string' &&
          server.config.vaultHeaderName.trim()
        ) {
          const secret = this.vaultService.resolveInternalSecret(server.config.vaultKeyHandle.trim());
          if (secret) {
            headers[server.config.vaultHeaderName.trim()] = secret;
          }
        }
        const hasHeaders = Object.keys(headers).length > 0;
        transport = new StreamableHTTPClientTransport(new URL(url), {
          requestInit: hasHeaders ? { headers } : undefined,
        });
      }

      await client.connect(transport);
      const listResult = await client.listTools();
      const discovered: McpDiscoveredTool[] = (listResult.tools ?? []).map((t) => {
        const ann = (t as { annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean } }).annotations;
        return {
          name: t.name,
          description: t.description ?? '',
          inputSchema: (t.inputSchema as Record<string, unknown>) ?? { type: 'object', properties: {} },
          inferredRiskTier: classifyToolRisk(t.name, t.description ?? '', ann),
        };
      });

      this.connections.set(serverId, { client, transport });
      this.indexServerTools(serverId, discovered);
      const updated = this.store.updateMcpServerStatus(serverId, 'connected', null, discovered)!;
      this.emitStatus(updated);
      this.store.logAudit({
        actionType: 'mcp_connected',
        accountScope: server.accountLabel,
        decision: 'ok',
        outputSummary: `Connected "${server.name}" (${server.transport}); discovered ${discovered.length} tool(s)`,
      });
      return updated;
    } catch (err) {
      try {
        await client.close();
      } catch {
        // ignore
      }
      const msg = err instanceof Error ? err.message : String(err);
      const updated = this.store.updateMcpServerStatus(serverId, 'error', msg)!;
      this.emitStatus(updated);
      throw err;
    }
  }

  async disconnectServer(serverId: string, emit = true): Promise<McpServerRecord | null> {
    const conn = this.connections.get(serverId);
    if (conn) {
      this.connections.delete(serverId);
      try {
        await conn.client.close();
      } catch {
        // ignore
      }
      try {
        await conn.transport.close();
      } catch {
        // ignore
      }
    }
    const updated = this.store.updateMcpServerStatus(serverId, 'disconnected', null);
    if (emit) this.emitStatus(updated);
    return updated;
  }

  async connectAllEnabled(): Promise<void> {
    const servers = this.store.listMcpServers().filter((s) => s.enabled);
    await Promise.allSettled(servers.map((s) => this.connectServer(s.id)));
  }

  getQualifiedToolsForAgent(agentId: string): QualifiedMcpTool[] {
    const bindings = this.store.listAgentMcpBindings(agentId);
    const results: QualifiedMcpTool[] = [];

    for (const binding of bindings) {
      const server = this.store.getMcpServer(binding.mcpServerId);
      if (!server || !server.enabled || server.status !== 'connected') continue;
      if (!this.connections.has(server.id)) continue;
      // Strict account scope check even before advertising tools to the model
      if (binding.accountScope !== server.accountLabel) continue;

      const prefix = `mcp__${sanitizeSegment(server.id)}__`;
      for (const tool of server.discoveredTools) {
        if (!binding.allowedTools.includes(tool.name)) continue;
        const qualifiedName = `${prefix}${sanitizeSegment(tool.name)}`;
        this.qualifiedIndex.set(qualifiedName, { serverId: server.id, rawToolName: tool.name });
        results.push({
          qualifiedName,
          serverId: server.id,
          serverName: server.name,
          accountLabel: server.accountLabel,
          rawToolName: tool.name,
          description: `[MCP: ${server.name} | account: ${server.accountLabel}] ${tool.description}`.trim(),
          inputSchema: tool.inputSchema,
          riskTier: tool.inferredRiskTier,
        });
      }
    }

    return results;
  }

  async callMcpTool(
    serverId: string,
    rawToolName: string,
    args: Record<string, unknown>,
    timeoutMs = 30_000,
  ): Promise<string> {
    const conn = this.connections.get(serverId);
    if (!conn) {
      throw new Error(`MCP server "${serverId}" is not connected`);
    }

    const callPromise = conn.client.callTool({
      name: rawToolName,
      arguments: args,
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`MCP tool "${rawToolName}" timed out after ${timeoutMs}ms`)), timeoutMs);
      timer.unref?.();
    });

    try {
      const result = (await Promise.race([callPromise, timeoutPromise])) as {
        content?: Array<{ type?: string; text?: string; data?: string; mimeType?: string }>;
        isError?: boolean;
      };
      const parts = Array.isArray(result.content) ? result.content : [];
      const text = parts
        .map((p) => {
          if (p.type === 'text' && typeof p.text === 'string') return p.text;
          if (p.type === 'resource' || p.type === 'image') return `[${p.type}:${p.mimeType ?? 'blob'}]`;
          return JSON.stringify(p);
        })
        .join('\n');

      if (result.isError) {
        throw new Error(text || `MCP tool "${rawToolName}" returned an error`);
      }
      return text || '(empty MCP result)';
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async dispose(): Promise<void> {
    const ids = Array.from(this.connections.keys());
    await Promise.allSettled(ids.map((id) => this.disconnectServer(id, false)));
    this.qualifiedIndex.clear();
  }
}
