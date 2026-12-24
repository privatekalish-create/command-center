import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AgentMcpBindingRecord,
  AgentRecord,
  ApprovalGrantRecord,
  BuiltInToolMetadata,
  McpServerRecord,
  McpTransport,
  VaultHandleRecord,
} from '@command-center/shared';
import { Clock, Lock, Plug, Plus, RefreshCw, Shield, Trash2, Unplug, X } from 'lucide-react';
import { api } from '../../lib/api.js';

interface McpHubModalProps {
  open: boolean;
  initialTab?: 'servers' | 'allowlists' | 'grants';
  agents: AgentRecord[];
  selectedAgentId: string | null;
  onClose: () => void;
  onAgentsChanged: () => Promise<void>;
}

const HARD_FLOOR = new Set(['DESTRUCTIVE', 'EXTERNAL_SIDE_EFFECT', 'FINANCIAL', 'SETTINGS_CHANGE']);

export function McpHubModal({ open, initialTab = 'servers', agents, selectedAgentId, onClose, onAgentsChanged }: McpHubModalProps) {
  const [tab, setTab] = useState<'servers' | 'allowlists' | 'grants'>(initialTab);
  const [servers, setServers] = useState<McpServerRecord[]>([]);
  const [builtInTools, setBuiltInTools] = useState<BuiltInToolMetadata[]>([]);
  const [grants, setGrants] = useState<ApprovalGrantRecord[]>([]);
  const [showRevoked, setShowRevoked] = useState(false);
  const [vaultHandles, setVaultHandles] = useState<VaultHandleRecord[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Quick-grant bank/account login form
  const [grantAgentId, setGrantAgentId] = useState('');
  const [grantVaultHandle, setGrantVaultHandle] = useState('');
  const [grantDomain, setGrantDomain] = useState('');
  const [grantDuration, setGrantDuration] = useState<'24' | '168' | '720' | '2160' | 'forever'>('720');
  const [grantIncludeClicks, setGrantIncludeClicks] = useState(false);

  // Add/Edit server form
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [transport, setTransport] = useState<McpTransport>('stdio');
  const [accountLabel, setAccountLabel] = useState('default');
  const [command, setCommand] = useState('');
  const [argsText, setArgsText] = useState('');
  const [url, setUrl] = useState('http://127.0.0.1:3001/mcp');

  // Allowlists tab state
  const [activeAgentId, setActiveAgentId] = useState<string>('');
  const [bindings, setBindings] = useState<AgentMcpBindingRecord[]>([]);
  const [allowedBuiltIns, setAllowedBuiltIns] = useState<string[]>([]);
  const [autoApproveWrites, setAutoApproveWrites] = useState(false);
  const [autoApproveBenignClicks, setAutoApproveBenignClicks] = useState(false);
  const [maxToolSteps, setMaxToolSteps] = useState(8);

  const loadServers = useCallback(async () => {
    const [srv, bt] = await Promise.all([api.listMcpServers(), api.listBuiltInTools()]);
    setServers(srv);
    setBuiltInTools(bt);
  }, []);

  const loadGrants = useCallback(async () => {
    const [g, vh] = await Promise.all([
      api.listApprovalGrants(undefined, showRevoked),
      api.listVaultHandles(),
    ]);
    setGrants(g);
    setVaultHandles(vh.handles.filter((h) => h.kind === 'login' || h.kind === 'totp'));
  }, [showRevoked]);

  const loadAgentPolicy = useCallback(
    async (agentId: string) => {
      const agent = agents.find((a) => a.id === agentId);
      if (!agent) return;
      const pol = agent.toolPolicy ?? {};
      setAllowedBuiltIns(
        Array.isArray(pol.allowedBuiltInTools)
          ? (pol.allowedBuiltInTools as string[])
          : builtInTools.map((t) => t.name),
      );
      setAutoApproveWrites(Boolean(pol.autoApproveWorkspaceWrites));
      setAutoApproveBenignClicks(Boolean(pol.autoApproveBenignBrowserClicks));
      setMaxToolSteps(typeof pol.maxToolSteps === 'number' ? pol.maxToolSteps : 8);
      setBindings(await api.listAgentMcpBindings(agentId));
    },
    [agents, builtInTools],
  );

  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const loadServersRef = useRef(loadServers);
  loadServersRef.current = loadServers;
  const loadGrantsRef = useRef(loadGrants);
  loadGrantsRef.current = loadGrants;

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setError(null);
    setNotice(null);
    void loadServersRef.current();
    void loadGrantsRef.current();
    const initial = selectedAgentId || agentsRef.current[0]?.id || '';
    setActiveAgentId(initial);
    setGrantAgentId(initial);
  }, [open, initialTab, selectedAgentId]);

  useEffect(() => {
    if (!open) return;
    void loadGrants();
  }, [open, showRevoked, loadGrants]);

  useEffect(() => {
    if (!open || !activeAgentId) return;
    void loadAgentPolicy(activeAgentId);
  }, [open, activeAgentId, loadAgentPolicy]);

  if (!open) return null;

  const handleCreateServer = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const config =
      transport === 'stdio'
        ? {
            command: command.trim(),
            args: argsText
              .trim()
              .split(/\s+/)
              .filter(Boolean),
          }
        : { url: url.trim() };

    try {
      const created = await api.createMcpServer({
        name: name.trim(),
        transport,
        config,
        accountLabel: accountLabel.trim() || 'default',
        enabled: true,
      });
      setAdding(false);
      setName('');
      setCommand('');
      setArgsText('');
      await loadServers();
      setNotice(`Registered MCP server "${created.name}". Click CONNECT to discover tools.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleConnect = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      await api.connectMcpServer(id);
      await loadServers();
      setNotice('MCP server connected & tools discovered.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await loadServers();
    } finally {
      setBusyId(null);
    }
  };

  const handleDisconnect = async (id: string) => {
    setBusyId(id);
    try {
      await api.disconnectMcpServer(id);
      await loadServers();
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteServer = async (id: string) => {
    await api.deleteMcpServer(id);
    await loadServers();
  };

  const handleSaveBuiltInPolicy = async () => {
    if (!activeAgentId) return;
    setError(null);
    try {
      const agent = agents.find((a) => a.id === activeAgentId);
      await api.updateAgent(activeAgentId, {
        toolPolicy: {
          ...(agent?.toolPolicy ?? {}),
          allowedBuiltInTools: allowedBuiltIns,
          autoApproveWorkspaceWrites: autoApproveWrites,
          autoApproveBenignBrowserClicks: autoApproveBenignClicks,
          maxToolSteps,
        },
      });
      await onAgentsChanged();
      setNotice('Agent built-in tool allowlist saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleQuickGrantLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!grantAgentId || !grantVaultHandle || !grantDomain.trim()) {
      setError('Select an agent, Vault login handle, and domain scope.');
      return;
    }
    const vh = vaultHandles.find((v) => v.handle === grantVaultHandle);
    const durationHours = grantDuration === 'forever' ? null : Number(grantDuration);
    const domainScope = grantDomain.trim();
    const toolsToGrant = ['vault_fill_login', 'browser_vault_fill'];
    if (vh?.hasTotp) toolsToGrant.push('vault_fill_totp');
    try {
      for (const toolName of toolsToGrant) {
        await api.createApprovalGrant({
          agentId: grantAgentId,
          toolName,
          vaultHandle: grantVaultHandle,
          domainScope,
          durationHours,
          label: `Auto-login vault://${grantVaultHandle} @ ${domainScope}`,
        });
      }
      if (grantIncludeClicks) {
        await api.createApprovalGrant({
          agentId: grantAgentId,
          toolName: 'browser_click',
          domainScope,
          durationHours,
          label: `Non-financial clicks @ ${domainScope}`,
        });
      }
      await loadGrants();
      setNotice(`Standing login approval created for vault://${grantVaultHandle} on ${domainScope}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRevokeGrant = async (id: string) => {
    setError(null);
    try {
      await api.revokeApprovalGrant(id);
      await loadGrants();
      setNotice('Standing approval revoked.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleMcpTool = async (server: McpServerRecord, toolName: string) => {
    if (!activeAgentId) return;
    const existing = bindings.find((b) => b.mcpServerId === server.id);
    const currentTools = existing?.allowedTools ?? [];
    const nextTools = currentTools.includes(toolName)
      ? currentTools.filter((t) => t !== toolName)
      : [...currentTools, toolName];
    await api.upsertAgentMcpBinding(activeAgentId, server.id, {
      accountScope: existing?.accountScope ?? server.accountLabel,
      allowedTools: nextTools,
      requireApprovalOverrides: existing?.requireApprovalOverrides ?? {},
    });
    setBindings(await api.listAgentMcpBindings(activeAgentId));
    setNotice(`Updated allowlist for ${server.name}.`);
  };

  const handleRemoveBinding = async (serverId: string) => {
    if (!activeAgentId) return;
    await api.deleteAgentMcpBinding(activeAgentId, serverId);
    setBindings(await api.listAgentMcpBindings(activeAgentId));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="MCP Hub and Tool Allowlists"
        className="w-full max-w-3xl max-h-[90vh] flex flex-col border panel-radius overflow-hidden"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
      >
        <div
          className="shrink-0 px-4 py-3 border-b flex items-center justify-between"
          style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
        >
          <div>
            <h2 className="font-mono-tech text-xs font-semibold tracking-[0.16em]" style={{ color: 'var(--accent-primary)' }}>
              MCP HUB // ACCOUNT SCOPING &amp; HARD ALLOWLISTS
            </h2>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              External MCP tools and per-agent allowlists enforced in backend TypeScript.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close MCP Hub modal"
            onClick={onClose}
            className="p-1 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sub-tabs */}
        <div className="shrink-0 flex border-b px-4 gap-4 overflow-x-auto" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-panel)' }}>
          {(['servers', 'allowlists', 'grants'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className="py-2 font-mono-tech text-[10.5px] font-semibold tracking-[0.14em] uppercase border-b-2 cursor-pointer whitespace-nowrap"
              style={{
                borderColor: tab === t ? 'var(--accent-primary)' : 'transparent',
                color: tab === t ? 'var(--accent-primary)' : 'var(--text-muted)',
              }}
            >
              {t === 'servers'
                ? `MCP SERVERS (${servers.length})`
                : t === 'allowlists'
                  ? 'AGENT ALLOWLISTS'
                  : `STANDING APPROVALS (${grants.filter((g) => !g.revokedAt).length})`}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
          {error && (
            <div
              className="p-2 border text-xs"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                borderColor: 'var(--status-danger)',
                color: 'var(--status-danger-text)',
              }}
            >
              {error}
            </div>
          )}
          {notice && (
            <div
              className="p-2 border text-xs font-mono-tech"
              style={{
                backgroundColor: 'var(--status-success-bg)',
                borderColor: 'var(--status-success-muted)',
                color: 'var(--status-success)',
              }}
            >
              ✓ {notice}
            </div>
          )}

          {tab === 'servers' ? (
            <>
              {!adding ? (
                <>
                  {servers.length === 0 ? (
                    <div
                      className="p-6 text-center border font-mono-tech text-[11px]"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                    >
                      No external MCP servers registered yet. Built-in sandboxed workspace &amp; memory tools are already active.
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {servers.map((srv) => (
                        <div
                          key={srv.id}
                          className="p-3 border control-radius space-y-2"
                          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span
                                  className={`w-2 h-2 rounded-full ${
                                    srv.status === 'connected'
                                      ? 'pip-executing'
                                      : srv.status === 'error'
                                        ? 'pip-awaiting'
                                        : 'pip-offline'
                                  }`}
                                />
                                <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                                  {srv.name}
                                </span>
                                <span
                                  className="font-mono-tech text-[9px] px-1.5 py-0.5 border uppercase"
                                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}
                                >
                                  {srv.transport}
                                </span>
                                <span
                                  className="font-mono-tech text-[9px] px-1.5 py-0.5 border"
                                  style={{ borderColor: 'var(--status-success-muted)', color: 'var(--status-success)' }}
                                >
                                  ACCT: {srv.accountLabel}
                                </span>
                              </div>
                              <div className="mt-1 font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                                {srv.transport === 'stdio'
                                  ? `${String(srv.config.command ?? '')} ${Array.isArray(srv.config.args) ? srv.config.args.join(' ') : ''}`
                                  : String(srv.config.url ?? '')}
                              </div>
                              {srv.lastError && (
                                <div className="mt-1 text-[11px]" style={{ color: 'var(--status-danger)' }}>
                                  {srv.lastError}
                                </div>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              {srv.status === 'connected' ? (
                                <button
                                  type="button"
                                  disabled={busyId === srv.id}
                                  onClick={() => void handleDisconnect(srv.id)}
                                  className="inline-flex items-center gap-1 px-2 py-1 border font-mono-tech text-[10px] cursor-pointer"
                                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                                >
                                  <Unplug className="w-3 h-3" />
                                  DISCONNECT
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busyId === srv.id}
                                  onClick={() => void handleConnect(srv.id)}
                                  className="inline-flex items-center gap-1 px-2 py-1 border font-mono-tech text-[10px] cursor-pointer"
                                  style={{ borderColor: 'var(--status-success-muted)', color: 'var(--status-success)' }}
                                >
                                  {busyId === srv.id ? <RefreshCw className="w-3 h-3 animate-spin" /> : <Plug className="w-3 h-3" />}
                                  CONNECT
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handleDeleteServer(srv.id)}
                                className="p-1 border cursor-pointer"
                                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                                title="Delete MCP server"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>

                          {srv.discoveredTools.length > 0 && (
                            <div className="pt-2 border-t flex flex-wrap gap-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                              {srv.discoveredTools.map((t) => (
                                <span
                                  key={t.name}
                                  className="font-mono-tech text-[9.5px] px-1.5 py-0.5 border inline-flex items-center gap-1"
                                  style={{
                                    borderColor: HARD_FLOOR.has(t.inferredRiskTier)
                                      ? 'rgba(239,68,68,0.45)'
                                      : 'var(--border-subtle)',
                                    color: HARD_FLOOR.has(t.inferredRiskTier) ? 'var(--status-danger-text)' : 'var(--text-secondary)',
                                  }}
                                >
                                  {t.name}
                                  <span style={{ opacity: 0.7 }}>[{t.inferredRiskTier}]</span>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => setAdding(true)}
                    className="w-full py-2 border control-radius flex items-center justify-center gap-1.5 font-mono-tech text-[11px] font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'var(--accent-bg)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--accent-primary)',
                    }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    REGISTER MCP SERVER
                  </button>
                </>
              ) : (
                <form onSubmit={(e) => void handleCreateServer(e)} className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <label className="space-y-1 sm:col-span-2">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        SERVER NAME
                      </span>
                      <input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        required
                        className="w-full px-2.5 py-1.5 border outline-none"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                        placeholder="e.g. Work Email MCP"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        ACCOUNT LABEL
                      </span>
                      <input
                        value={accountLabel}
                        onChange={(e) => setAccountLabel(e.target.value)}
                        required
                        className="w-full px-2.5 py-1.5 border outline-none font-mono-tech"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                        placeholder="work / personal"
                      />
                    </label>
                  </div>

                  <label className="block space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      TRANSPORT
                    </span>
                    <select
                      value={transport}
                      onChange={(e) => setTransport(e.target.value as McpTransport)}
                      className="w-full px-2 py-1.5 border outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    >
                      <option value="stdio">stdio (local subprocess)</option>
                      <option value="streamable_http">Streamable HTTP</option>
                      <option value="sse">SSE</option>
                    </select>
                  </label>

                  {transport === 'stdio' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="space-y-1">
                        <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          COMMAND
                        </span>
                        <input
                          value={command}
                          onChange={(e) => setCommand(e.target.value)}
                          required
                          className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px]"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                          placeholder="npx or full script path"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          ARGS (SPACE-SEPARATED)
                        </span>
                        <input
                          value={argsText}
                          onChange={(e) => setArgsText(e.target.value)}
                          className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px]"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                        />
                      </label>
                    </div>
                  ) : (
                    <label className="block space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        ENDPOINT URL
                      </span>
                      <input
                        value={url}
                        onChange={(e) => setUrl(e.target.value)}
                        required
                        className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px]"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      />
                    </label>
                  )}

                  <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                    <button
                      type="button"
                      onClick={() => setAdding(false)}
                      className="px-3 py-1.5 border font-mono-tech text-[10px] cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      CANCEL
                    </button>
                    <button
                      type="submit"
                      className="px-4 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
                      style={{
                        backgroundColor: 'var(--accent-bg-strong)',
                        borderColor: 'var(--border-focus)',
                        color: 'var(--accent-primary)',
                      }}
                    >
                      REGISTER
                    </button>
                  </div>
                </form>
              )}
            </>
          ) : tab === 'allowlists' ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <label className="flex items-center gap-2">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    AGENT:
                  </span>
                  <select
                    value={activeAgentId}
                    onChange={(e) => setActiveAgentId(e.target.value)}
                    className="px-2.5 py-1 border outline-none"
                    style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
                  >
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.division})
                      </option>
                    ))}
                  </select>
                </label>

                <span
                  className="inline-flex items-center gap-1 font-mono-tech text-[10px] px-2 py-1 border"
                  style={{ borderColor: 'rgba(239,68,68,0.4)', color: 'var(--status-danger-text)', backgroundColor: 'var(--status-danger-bg)' }}
                >
                  <Lock className="w-3 h-3" />
                  HARD FLOOR: DESTRUCTIVE / EXTERNAL / FINANCIAL / SETTINGS ALWAYS ASK
                </span>
              </div>

              {/* Built-in Tools Policy */}
              <div
                className="p-3 border control-radius space-y-2.5"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono-tech text-[10.5px] font-semibold tracking-wider flex items-center gap-1.5" style={{ color: 'var(--accent-primary)' }}>
                    <Shield className="w-3.5 h-3.5" />
                    BUILT-IN WORKSPACE &amp; MEMORY TOOLS
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleSaveBuiltInPolicy()}
                    className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
                    style={{ borderColor: 'var(--status-success)', color: 'var(--status-success)' }}
                  >
                    SAVE POLICY
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {builtInTools.map((tool) => {
                    const checked = allowedBuiltIns.includes(tool.name);
                    return (
                      <label
                        key={tool.name}
                        className="flex items-start gap-2 p-2 border cursor-pointer"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setAllowedBuiltIns((prev) =>
                              prev.includes(tool.name) ? prev.filter((n) => n !== tool.name) : [...prev, tool.name],
                            )
                          }
                          className="mt-0.5"
                        />
                        <div className="min-w-0">
                          <div className="font-mono-tech text-[10.5px] flex items-center gap-1.5">
                            <span style={{ color: 'var(--text-primary)' }}>{tool.name}</span>
                            <span
                              className="text-[9px]"
                              style={{ color: HARD_FLOOR.has(tool.riskTier) ? 'var(--status-danger)' : 'var(--accent-primary)' }}
                            >
                              [{tool.riskTier}]
                            </span>
                          </div>
                          <div className="text-[10px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                            {tool.description}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between gap-4 pt-1 flex-wrap">
                  <div className="space-y-1.5">
                    <label className="flex items-center gap-2 cursor-pointer text-[11px]">
                      <input
                        type="checkbox"
                        checked={autoApproveWrites}
                        onChange={(e) => setAutoApproveWrites(e.target.checked)}
                      />
                      <span style={{ color: 'var(--text-secondary)' }}>
                        Auto-approve clean workspace writes (tainted turns still force Approval)
                      </span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-[11px]">
                      <input
                        type="checkbox"
                        checked={autoApproveBenignClicks}
                        onChange={(e) => setAutoApproveBenignClicks(e.target.checked)}
                      />
                      <span style={{ color: 'var(--text-secondary)' }}>
                        Auto-approve benign browsing clicks (payments, submits, Vault fills, deletes, and canvas always ask)
                      </span>
                    </label>
                  </div>
                  <label className="flex items-center gap-1.5 font-mono-tech text-[10px]">
                    <span style={{ color: 'var(--text-muted)' }}>MAX STEPS:</span>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={maxToolSteps}
                      onChange={(e) => setMaxToolSteps(Math.max(1, Math.min(20, Number(e.target.value) || 8)))}
                      className="w-14 px-1.5 py-0.5 border outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                </div>
              </div>

              {/* MCP Server Tool Bindings */}
              <div className="space-y-2">
                <span className="font-mono-tech text-[10.5px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                  MCP SERVER BINDINGS &amp; ACCOUNT SCOPES
                </span>
                {servers.length === 0 ? (
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Register and connect an MCP server first to grant scoped tool access.
                  </div>
                ) : (
                  servers.map((srv) => {
                    const binding = bindings.find((b) => b.mcpServerId === srv.id);
                    return (
                      <div
                        key={srv.id}
                        className="p-3 border control-radius space-y-2"
                        style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="font-mono-tech text-[11px]">
                            <span style={{ color: 'var(--text-primary)' }}>{srv.name}</span>
                            <span className="ml-2" style={{ color: 'var(--status-success)' }}>
                              [scope: {binding?.accountScope ?? srv.accountLabel}]
                            </span>
                          </div>
                          {binding && (
                            <button
                              type="button"
                              onClick={() => void handleRemoveBinding(srv.id)}
                              className="text-[10px] font-mono-tech cursor-pointer"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              REVOKE ALL
                            </button>
                          )}
                        </div>
                        {srv.discoveredTools.length === 0 ? (
                          <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                            No discovered tools yet (connect server to list tools).
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {srv.discoveredTools.map((tool) => {
                              const allowed = Boolean(binding?.allowedTools.includes(tool.name));
                              return (
                                <label
                                  key={tool.name}
                                  className="inline-flex items-center gap-1.5 px-2 py-1 border font-mono-tech text-[10px] cursor-pointer"
                                  style={{
                                    borderColor: allowed ? 'var(--status-success)' : 'var(--border-subtle)',
                                    backgroundColor: allowed ? 'var(--status-success-bg)' : 'var(--bg-input)',
                                    color: allowed ? 'var(--status-success)' : 'var(--text-secondary)',
                                  }}
                                >
                                  <input
                                    type="checkbox"
                                    checked={allowed}
                                    onChange={() => void handleToggleMcpTool(srv, tool.name)}
                                  />
                                  <span>{tool.name}</span>
                                  <span style={{ opacity: 0.7 }}>({tool.inferredRiskTier})</span>
                                </label>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div
                className="flex items-center gap-2 p-2.5 border text-[11px]"
                style={{ borderColor: 'rgba(239,68,68,0.4)', backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}
              >
                <Lock className="w-3.5 h-3.5 shrink-0" />
                <span>
                  Transfers, bill pay, checkout payments, card fills, deletions, and account settings changes ALWAYS require manual approval.
                </span>
              </div>

              <form
                onSubmit={(e) => void handleQuickGrantLogin(e)}
                className="p-3 border control-radius space-y-2.5"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="font-mono-tech text-[10.5px] font-semibold tracking-wider flex items-center gap-1.5" style={{ color: 'var(--accent-primary)' }}>
                  <Clock className="w-3.5 h-3.5" />
                  QUICK GRANT: AUTOMATED ACCOUNT LOGIN CHECKS
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>AGENT</span>
                    <select
                      aria-label="Grant Agent"
                      value={grantAgentId}
                      onChange={(e) => setGrantAgentId(e.target.value)}
                      className="w-full px-2 py-1.5 border outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    >
                      <option value="">-- Select Agent --</option>
                      {agents.map((a) => (
                        <option key={a.id} value={a.id}>{a.name}</option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>VAULT LOGIN / TOTP HANDLE</span>
                    <select
                      aria-label="Grant Vault Handle"
                      value={grantVaultHandle}
                      onChange={(e) => {
                        const h = e.target.value;
                        setGrantVaultHandle(h);
                        const match = vaultHandles.find((v) => v.handle === h);
                        if (match?.domainScope) setGrantDomain(match.domainScope);
                      }}
                      className="w-full px-2 py-1.5 border outline-none font-mono-tech"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    >
                      <option value="">-- Select Vault Login --</option>
                      {vaultHandles.map((vh) => (
                        <option key={vh.id} value={vh.handle}>
                          vault://{vh.handle} ({vh.label})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>EXACT DOMAIN SCOPE</span>
                    <input
                      aria-label="Grant Domain Scope"
                      value={grantDomain}
                      onChange={(e) => setGrantDomain(e.target.value)}
                      placeholder="e.g. online.mybank.com"
                      className="w-full px-2 py-1.5 border outline-none font-mono-tech"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>DURATION</span>
                    <select
                      aria-label="Grant Duration"
                      value={grantDuration}
                      onChange={(e) => setGrantDuration(e.target.value as typeof grantDuration)}
                      className="w-full px-2 py-1.5 border outline-none font-mono-tech"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    >
                      <option value="24">24 hours</option>
                      <option value="168">7 days</option>
                      <option value="720">30 days</option>
                      <option value="2160">90 days</option>
                      <option value="forever">Until revoked</option>
                    </select>
                  </label>
                </div>

                <label className="flex items-center gap-2 text-[11px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={grantIncludeClicks}
                    onChange={(e) => setGrantIncludeClicks(e.target.checked)}
                  />
                  <span style={{ color: 'var(--text-secondary)' }}>
                    Also allow non-financial clicks on this domain (Sign In / Next / View Statements)
                  </span>
                </label>

                <button
                  type="submit"
                  className="px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--accent-bg-strong)',
                    borderColor: 'var(--border-focus)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  GRANT STANDING APPROVAL
                </button>
              </form>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono-tech text-[10.5px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                    ACTIVE &amp; RECORDED GRANTS ({grants.length})
                  </span>
                  <label className="inline-flex items-center gap-1.5 font-mono-tech text-[10px] cursor-pointer" style={{ color: 'var(--text-muted)' }}>
                    <input
                      type="checkbox"
                      checked={showRevoked}
                      onChange={(e) => setShowRevoked(e.target.checked)}
                    />
                    Show revoked
                  </label>
                </div>

                {grants.length === 0 ? (
                  <div
                    className="p-4 text-center border font-mono-tech text-[11px]"
                    style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                  >
                    No standing approvals configured yet.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {grants.map((g) => {
                      const ag = agents.find((a) => a.id === g.agentId);
                      const isRevoked = Boolean(g.revokedAt);
                      const isExpired = Boolean(g.expiresAt && Date.parse(g.expiresAt) <= Date.now());
                      return (
                        <div
                          key={g.id}
                          className="p-2.5 border control-radius flex items-start justify-between gap-2"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: isRevoked || isExpired ? 'var(--border-subtle)' : 'var(--status-success-muted)',
                            opacity: isRevoked || isExpired ? 0.65 : 1,
                          }}
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-1.5 flex-wrap font-mono-tech text-[10.5px]">
                              <span className="font-semibold" style={{ color: 'var(--accent-primary)' }}>{ag?.name ?? g.agentId}</span>
                              <span style={{ color: 'var(--text-primary)' }}>{g.toolName}</span>
                              {g.vaultHandle && (
                                <span style={{ color: 'var(--status-success)' }}>vault://{g.vaultHandle}</span>
                              )}
                              {g.domainScope && (
                                <span className="px-1 border text-[9.5px]" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                                  {g.domainScope}
                                </span>
                              )}
                              {isRevoked && <span style={{ color: 'var(--status-danger)' }}>[REVOKED]</span>}
                              {!isRevoked && isExpired && <span style={{ color: 'var(--status-danger)' }}>[EXPIRED]</span>}
                            </div>
                            <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                              Used {g.useCount}×
                              {g.lastUsedAt ? ` · Last: ${new Date(g.lastUsedAt).toLocaleString()}` : ''}
                              {' · '}
                              {g.expiresAt ? `Expires: ${new Date(g.expiresAt).toLocaleDateString()}` : 'Until revoked'}
                            </div>
                          </div>
                          {!isRevoked && (
                            <button
                              type="button"
                              onClick={() => void handleRevokeGrant(g.id)}
                              className="px-2 py-1 border font-mono-tech text-[9.5px] font-semibold cursor-pointer shrink-0"
                              style={{ borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}
                            >
                              REVOKE
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
