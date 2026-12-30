import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AgentMcpBindingRecord,
  AgentRecord,
  ApprovalGrantRecord,
  BuiltInToolMetadata,
  ComposioBrowserAuthSession,
  ComposioCatalogItem,
  ComposioCatalogResponse,
  ComposioConnectLinkResult,
  ComposioDefaultAgentAccess,
  ComposioStatusSnapshot,
  ComposioToolkitRecord,
  ComposioToolRecord,
  ChatBridgeRecord,
  McpServerRecord,
  McpTransport,
  VaultHandleRecord,
} from '@command-center/shared';
import { Check, Clock, Copy, ExternalLink, KeyRound, Lock, Plug, Plus, RefreshCw, Shield, Trash2, Unplug, X } from 'lucide-react';
import { api } from '../../lib/api.js';
import { ChatBridgesPanel } from './ChatBridgesPanel.js';

export type McpHubTab = 'composio' | 'toolkits' | 'bridges' | 'servers' | 'allowlists' | 'grants';

interface McpHubModalProps {
  open: boolean;
  initialTab?: McpHubTab;
  agents: AgentRecord[];
  selectedAgentId: string | null;
  onClose: () => void;
  onAgentsChanged: () => Promise<void>;
}

const HARD_FLOOR = new Set(['DESTRUCTIVE', 'EXTERNAL_SIDE_EFFECT', 'FINANCIAL', 'SETTINGS_CHANGE']);
const POPULAR_COMPOSIO_TOOLKITS = [
  'gmail',
  'github',
  'slack',
  'notion',
  'googlecalendar',
  'googledrive',
  'linear',
  'jira',
  'discord',
  'hubspot',
];

export function McpHubModal({ open, initialTab = 'servers', agents, selectedAgentId, onClose, onAgentsChanged }: McpHubModalProps) {
  const [tab, setTab] = useState<McpHubTab>(initialTab);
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
  const [maxToolSteps, setMaxToolSteps] = useState(20);
  const [agentComposioMode, setAgentComposioMode] = useState<'inherit' | 'enabled' | 'disabled'>('inherit');
  const [agentComposioToolkits, setAgentComposioToolkits] = useState<string[]>([]);

  // Native Composio tab state
  const [composioStatus, setComposioStatus] = useState<ComposioStatusSnapshot | null>(null);
  const [composioAuthMode, setComposioAuthMode] = useState<'browser' | 'api_key'>('browser');
  const [composioAuthSession, setComposioAuthSession] = useState<ComposioBrowserAuthSession | null>(null);
  const [composioCodeCopied, setComposioCodeCopied] = useState(false);
  const [composioApiKey, setComposioApiKey] = useState('');
  const [composioEnabled, setComposioEnabled] = useState(false);
  const [composioUserId, setComposioUserId] = useState('command-center-owner');
  const [composioBaseUrl, setComposioBaseUrl] = useState('https://backend.composio.dev/api/v3');
  const [composioDefaultAccess, setComposioDefaultAccess] =
    useState<ComposioDefaultAgentAccess>('all_enabled_toolkits');
  const [composioToolkits, setComposioToolkits] = useState<ComposioToolkitRecord[]>([]);
  const [composioSearch, setComposioSearch] = useState('');
  const [toolkitFilter, setToolkitFilter] = useState<'all' | 'enabled' | 'connected'>('all');
  const [composioBusy, setComposioBusy] = useState(false);
  const [composioConnectingSlug, setComposioConnectingSlug] = useState<string | null>(null);
  const [composioConnectLink, setComposioConnectLink] = useState<ComposioConnectLinkResult | null>(null);
  const [inspectedToolkit, setInspectedToolkit] = useState<string | null>(null);
  const [inspectedTools, setInspectedTools] = useState<ComposioToolRecord[]>([]);

  // Wave 10 Plugin Catalog Browser (#145) + Chat Bridges (#129)
  const [catalog, setCatalog] = useState<ComposioCatalogResponse | null>(null);
  const [catalogCategory, setCatalogCategory] = useState('All');
  const [catalogQuery, setCatalogQuery] = useState('');
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [bridges, setBridges] = useState<ChatBridgeRecord[]>([]);

  const loadCatalog = useCallback(async () => {
    setCatalogBusy(true);
    try {
      const res = await api.getComposioCatalog({
        category: catalogCategory === 'All' ? undefined : catalogCategory,
        search: catalogQuery.trim() || undefined,
      });
      setCatalog(res);
    } catch {
      // Keep previous catalog on transient error
    } finally {
      setCatalogBusy(false);
    }
  }, [catalogCategory, catalogQuery]);

  useEffect(() => {
    if (!open || tab !== 'toolkits') return;
    void loadCatalog();
  }, [open, tab, loadCatalog]);

  useEffect(() => {
    if (!open || tab !== 'bridges') return;
    void api
      .listBridges()
      .then((list) => setBridges(list))
      .catch(() => {});
  }, [open, tab]);

  const loadComposio = useCallback(async (refreshAccounts = false) => {
    try {
      const [st, authState] = await Promise.all([
        api.getComposioStatus(refreshAccounts),
        api.getComposioBrowserAuthStatus().catch(() => null),
      ]);
      setComposioStatus(st);
      if (authState) {
        setComposioAuthSession(authState.session);
      }
      setComposioEnabled(st.enabled);
      setComposioUserId(st.userId);
      setComposioBaseUrl(st.baseUrl);
      setComposioDefaultAccess(st.defaultAgentAccess);
      if (st.configured) {
        const list = await api.listComposioToolkits({ limit: 40 }).catch(() => []);
        setComposioToolkits(list);
      } else {
        setComposioToolkits([]);
      }
    } catch {
      // leave previous composio state
    }
  }, []);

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
      setMaxToolSteps(typeof pol.maxToolSteps === 'number' ? Math.max(1, Math.min(100, pol.maxToolSteps)) : 20);
      const comp = pol.composio as { mode?: string; allowedToolkits?: string[] } | undefined;
      setAgentComposioMode(
        comp?.mode === 'enabled' ? 'enabled' : comp?.mode === 'disabled' ? 'disabled' : 'inherit',
      );
      setAgentComposioToolkits(Array.isArray(comp?.allowedToolkits) ? comp.allowedToolkits : []);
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
  const loadComposioRef = useRef(loadComposio);
  loadComposioRef.current = loadComposio;

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setError(null);
    setNotice(null);
    setComposioConnectLink(null);
    setToolkitFilter('all');
    void loadServersRef.current();
    void loadGrantsRef.current();
    void loadComposioRef.current(false);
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

  useEffect(() => {
    if (!open || composioAuthSession?.status !== 'pending') return;
    const timer = setInterval(() => {
      void api
        .getComposioBrowserAuthStatus()
        .then((res) => {
          setComposioAuthSession(res.session);
          if (res.session?.status === 'linked') {
            setComposioStatus(res.status);
            setComposioEnabled(res.status.enabled);
            setNotice(
              `Signed in to Composio${res.session.accountEmail ? ` (${res.session.accountEmail})` : ''}. API key saved to encrypted Vault.`,
            );
            void loadComposioRef.current(true);
          } else if (res.session?.status === 'failed' || res.session?.status === 'expired') {
            if (res.session.error) setError(res.session.error);
          }
        })
        .catch(() => {
          // keep polling on transient error
        });
    }, 1500);
    return () => clearInterval(timer);
  }, [open, composioAuthSession?.status]);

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

  const handleSaveComposioPolicy = async () => {
    if (!activeAgentId) return;
    setError(null);
    try {
      const agent = agents.find((a) => a.id === activeAgentId);
      const prevComp = (agent?.toolPolicy?.composio as Record<string, unknown> | undefined) ?? {};
      await api.updateAgent(activeAgentId, {
        toolPolicy: {
          ...(agent?.toolPolicy ?? {}),
          composio: {
            ...prevComp,
            mode: agentComposioMode,
            allowedToolkits: agentComposioToolkits,
          },
        },
      });
      await onAgentsChanged();
      setNotice('Agent Composio connector policy saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleComposioStartBrowserAuth = async () => {
    setComposioBusy(true);
    setError(null);
    setNotice(null);
    setComposioCodeCopied(false);
    try {
      const session = await api.startComposioBrowserAuth('user');
      setComposioAuthSession(session);
      setNotice(`Browser login started. Confirm code ${session.code} matches in Composio.`);
      window.open(session.verificationUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setComposioBusy(false);
    }
  };

  const handleComposioCancelBrowserAuth = async () => {
    setComposioBusy(true);
    try {
      const session = await api.cancelComposioBrowserAuth();
      setComposioAuthSession(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setComposioBusy(false);
    }
  };

  const handleComposioCopyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setComposioCodeCopied(true);
      setTimeout(() => setComposioCodeCopied(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  const handleComposioSaveKey = async () => {
    const trimmed = composioApiKey.trim();
    if (!trimmed) {
      setError('Enter your Composio API key first.');
      return;
    }
    setComposioBusy(true);
    setError(null);
    setNotice(null);
    try {
      const st = await api.saveComposioApiKey(trimmed);
      setComposioApiKey('');
      setComposioStatus(st);
      setComposioEnabled(st.enabled);
      setNotice('Composio API key saved to encrypted Vault and verified.');
      await loadComposio(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setComposioBusy(false);
    }
  };

  const handleComposioSaveConfig = async () => {
    setComposioBusy(true);
    setError(null);
    setNotice(null);
    try {
      const st = await api.updateComposioConfig({
        enabled: composioEnabled,
        userId: composioUserId.trim() || 'command-center-owner',
        baseUrl: composioBaseUrl.trim() || 'https://backend.composio.dev/api/v3',
        defaultAgentAccess: composioDefaultAccess,
      });
      setComposioStatus(st);
      setNotice('Composio connector settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setComposioBusy(false);
    }
  };

  const handleComposioToggleToolkit = async (slug: string) => {
    const current = composioStatus?.enabledToolkits ?? [];
    const next = current.includes(slug) ? current.filter((s) => s !== slug) : [...current, slug];
    setError(null);
    try {
      const st = await api.updateComposioConfig({ enabledToolkits: next });
      setComposioStatus(st);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleComposioConnect = async (slug: string) => {
    setComposioConnectingSlug(slug);
    setError(null);
    setNotice(null);
    try {
      const res = await api.connectComposioToolkit({ toolkitSlug: slug });
      setComposioStatus(res.status);
      setComposioConnectLink(res.link);
      setNotice(`OAuth Connect Link ready for "${slug}". Complete sign-in in the opened tab.`);
      window.open(res.link.redirectUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setComposioConnectingSlug(null);
    }
  };

  const handleComposioSearchToolkits = async (q?: string) => {
    const term = q !== undefined ? q : composioSearch;
    if (q !== undefined) setComposioSearch(q);
    if (!composioStatus?.configured) return;
    setComposioBusy(true);
    setError(null);
    try {
      const list = await api.listComposioToolkits({ search: term.trim() || undefined, limit: 40 });
      setComposioToolkits(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setComposioBusy(false);
    }
  };

  const handleComposioInspectTools = async (slug: string) => {
    if (inspectedToolkit === slug) {
      setInspectedToolkit(null);
      setInspectedTools([]);
      return;
    }
    setError(null);
    setInspectedToolkit(slug);
    setInspectedTools([]);
    try {
      const list = await api.searchComposioTools({ toolkitSlug: slug, limit: 25 });
      setInspectedTools(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleComposioSyncSession = async () => {
    setComposioBusy(true);
    setError(null);
    setNotice(null);
    try {
      const session = await api.createComposioSession({ registerMcpServer: true });
      await loadServers();
      setNotice(`Synced Composio Hosted MCP Session (${session.sessionId}) with Vault-injected auth.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setComposioBusy(false);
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

  const enabledToolkitSet = new Set(composioStatus?.enabledToolkits ?? []);
  const connectedToolkitSet = new Set(
    (composioStatus?.connectedAccounts ?? [])
      .filter((a) => a.status === 'ACTIVE')
      .map((a) => a.toolkitSlug),
  );
  const toolkitBadgeCount = new Set([...enabledToolkitSet, ...connectedToolkitSet]).size;

  const toolkitMap = new Map<string, { slug: string; name: string; description?: string }>();
  for (const tk of composioToolkits) {
    toolkitMap.set(tk.slug, { slug: tk.slug, name: tk.name, description: tk.description });
  }
  if (toolkitFilter === 'enabled' || toolkitFilter === 'connected') {
    const extraSlugs = toolkitFilter === 'enabled' ? enabledToolkitSet : connectedToolkitSet;
    for (const slug of extraSlugs) {
      if (!toolkitMap.has(slug)) {
        toolkitMap.set(slug, { slug, name: slug });
      }
    }
  }
  const searchTerm = composioSearch.trim().toLowerCase();
  const filteredToolkits = [...toolkitMap.values()].filter((tk) => {
    if (toolkitFilter === 'enabled' && !enabledToolkitSet.has(tk.slug)) return false;
    if (toolkitFilter === 'connected' && !connectedToolkitSet.has(tk.slug)) return false;
    if (searchTerm && toolkitFilter !== 'all') {
      return (
        tk.slug.toLowerCase().includes(searchTerm) ||
        tk.name.toLowerCase().includes(searchTerm) ||
        (tk.description ?? '').toLowerCase().includes(searchTerm)
      );
    }
    return true;
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 cc-backdrop-in"
      style={{ backgroundColor: 'var(--backdrop-bg)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="MCP Hub and Tool Allowlists"
        className="w-full max-w-5xl max-h-[88vh] flex flex-col border panel-radius overflow-hidden cc-modal-in"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', boxShadow: 'var(--shadow-modal)' }}
      >
        <div
          className="shrink-0 px-5 py-3.5 border-b flex items-center justify-between gap-3"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-[-0.015em]" style={{ color: 'var(--text-primary)' }}>
              Connectors &amp; MCP Hub
            </h2>
            <p className="text-[12px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
              Native Composio connector, toolkits, external MCP servers, and per-agent allowlists.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close MCP Hub modal"
            onClick={onClose}
            className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sub-tabs */}
        <div className="shrink-0 flex border-b px-4 gap-4 overflow-x-auto" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-panel)' }}>
          {(['composio', 'toolkits', 'bridges', 'servers', 'allowlists', 'grants'] as const).map((t) => (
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
              {t === 'composio'
                ? 'COMPOSIO'
                : t === 'toolkits'
                  ? `PLUGIN CATALOG${catalog?.connectedCount ? ` (${catalog.connectedCount})` : ''}`
                  : t === 'bridges'
                    ? 'CHAT BRIDGES'
                    : t === 'servers'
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

          {tab === 'composio' ? (
            <div className="space-y-4">
              {/* Connection & Vault API Key */}
              <div
                className="p-3.5 border control-radius space-y-3"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-start justify-between gap-2 flex-wrap">
                  <div>
                    <div className="font-mono-tech text-[11px] font-semibold tracking-wider flex items-center gap-1.5" style={{ color: 'var(--accent-primary)' }}>
                      <KeyRound className="w-3.5 h-3.5" />
                      NATIVE COMPOSIO CONNECTOR (API v3)
                    </div>
                    <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      Connect Gmail, GitHub, Slack, Notion, Calendar, Linear, and 250+ apps with 1-click browser login or a Vault-encrypted <code>COMPOSIO_API_KEY</code>.
                    </p>
                  </div>
                  <span
                    className="px-2 py-0.5 border font-mono-tech text-[9.5px] font-semibold uppercase"
                    style={{
                      color:
                        composioStatus?.healthStatus === 'healthy'
                          ? 'var(--status-success)'
                          : composioStatus?.healthStatus === 'auth_expired'
                            ? 'var(--status-danger-text)'
                            : 'var(--text-muted)',
                      borderColor:
                        composioStatus?.healthStatus === 'healthy'
                          ? 'var(--status-success-muted)'
                          : composioStatus?.healthStatus === 'auth_expired'
                            ? 'var(--status-danger)'
                            : 'var(--border-subtle)',
                      backgroundColor:
                        composioStatus?.healthStatus === 'healthy'
                          ? 'var(--status-success-bg)'
                          : composioStatus?.healthStatus === 'auth_expired'
                            ? 'var(--status-danger-bg)'
                            : 'var(--bg-input)',
                    }}
                  >
                    {composioStatus?.healthStatus === 'healthy'
                      ? 'CONNECTED'
                      : composioStatus?.healthStatus === 'auth_expired'
                        ? 'AUTH EXPIRED'
                        : composioStatus?.healthStatus === 'rate_limited'
                          ? 'RATE LIMITED'
                          : composioStatus?.healthStatus === 'offline'
                            ? 'OFFLINE'
                            : 'NOT CONFIGURED'}
                  </span>
                </div>

                {/* 2-Tab Auth Mode Switcher */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div
                      className="inline-flex border control-radius overflow-hidden"
                      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-input)' }}
                    >
                      <button
                        type="button"
                        onClick={() => setComposioAuthMode('browser')}
                        className="px-2.5 py-1 font-mono-tech text-[9.5px] font-semibold cursor-pointer"
                        style={{
                          backgroundColor: composioAuthMode === 'browser' ? 'var(--accent-bg)' : 'transparent',
                          color: composioAuthMode === 'browser' ? 'var(--accent-primary)' : 'var(--text-muted)',
                        }}
                      >
                        BROWSER LOGIN (1-CLICK)
                      </button>
                      <button
                        type="button"
                        onClick={() => setComposioAuthMode('api_key')}
                        className="px-2.5 py-1 font-mono-tech text-[9.5px] font-semibold border-l cursor-pointer"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          backgroundColor: composioAuthMode === 'api_key' ? 'var(--accent-bg)' : 'transparent',
                          color: composioAuthMode === 'api_key' ? 'var(--accent-primary)' : 'var(--text-muted)',
                        }}
                      >
                        API KEY (VAULT)
                      </button>
                    </div>
                    {composioStatus?.configured && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={composioBusy}
                          onClick={() => {
                            setComposioBusy(true);
                            setError(null);
                            void api
                              .testComposioConnection()
                              .then((st) => {
                                setComposioStatus(st);
                                setNotice(st.healthDetail || 'Composio connection tested.');
                                return loadComposio(true);
                              })
                              .catch((err) => setError(err instanceof Error ? err.message : String(err)))
                              .finally(() => setComposioBusy(false));
                          }}
                          className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
                          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                        >
                          TEST
                        </button>
                        <button
                          type="button"
                          disabled={composioBusy}
                          onClick={() => {
                            setComposioBusy(true);
                            setError(null);
                            void api
                              .disconnectComposio()
                              .then((st) => {
                                setComposioStatus(st);
                                setComposioAuthSession(null);
                                setComposioEnabled(false);
                                setComposioToolkits([]);
                                setNotice('Composio connector disconnected and Vault key removed.');
                              })
                              .catch((err) => setError(err instanceof Error ? err.message : String(err)))
                              .finally(() => setComposioBusy(false));
                          }}
                          className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
                          style={{ borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}
                        >
                          DISCONNECT
                        </button>
                      </div>
                    )}
                  </div>

                  {composioAuthMode === 'browser' ? (
                    composioAuthSession?.status === 'pending' ? (
                      <div
                        className="p-3 border control-radius space-y-2.5"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--accent-primary)' }}
                      >
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="space-y-0.5">
                            <div className="font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                              WAITING FOR BROWSER APPROVAL — CONFIRMATION CODE
                            </div>
                            <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                              Confirm that this code matches the Composio page in your browser, then approve sign-in. Your key will be saved straight into the encrypted Vault automatically.
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <span
                              className="px-2.5 py-1 border font-mono-tech text-xs font-bold tracking-[0.2em]"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderColor: 'var(--border-focus)',
                                color: 'var(--text-primary)',
                              }}
                            >
                              {composioAuthSession.code}
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleComposioCopyCode(composioAuthSession.code)}
                              className="p-1.5 border control-radius cursor-pointer"
                              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                              title="Copy pairing code"
                            >
                              {composioCodeCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <a
                            href={composioAuthSession.verificationUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold"
                            style={{
                              backgroundColor: 'var(--accent-bg-strong)',
                              borderColor: 'var(--accent-primary)',
                              color: 'var(--accent-primary)',
                            }}
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            OPEN COMPOSIO LOGIN
                          </a>
                          <button
                            type="button"
                            disabled={composioBusy}
                            onClick={() => void handleComposioCancelBrowserAuth()}
                            className="px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] cursor-pointer disabled:opacity-40"
                            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                          >
                            CANCEL
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                          {composioAuthSession?.status === 'linked' && composioStatus?.configured ? (
                            <span style={{ color: 'var(--status-success)' }}>
                              Signed in{composioAuthSession.accountEmail ? ` as ${composioAuthSession.accountEmail}` : ''}. Click below to re-authenticate or switch accounts.
                            </span>
                          ) : (
                            'Opens Composio in your browser, pairs with a 6-character code, and stores the key straight into the encrypted Vault.'
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={composioBusy}
                          onClick={() => void handleComposioStartBrowserAuth()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                          style={{
                            backgroundColor: 'var(--accent-bg)',
                            borderColor: 'var(--border-focus)',
                            color: 'var(--accent-primary)',
                          }}
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          SIGN IN WITH BROWSER
                        </button>
                      </div>
                    )
                  ) : (
                    <div className="flex gap-1.5 flex-wrap sm:flex-nowrap">
                      <input
                        type="password"
                        value={composioApiKey}
                        onChange={(e) => setComposioApiKey(e.target.value)}
                        placeholder={
                          composioStatus?.hasVaultApiKey
                            ? 'Stored in encrypted Vault — paste new key to rotate'
                            : 'Paste Composio API key (from app.composio.dev/settings)...'
                        }
                        className="flex-1 min-w-[200px] px-2.5 py-1.5 border outline-none font-mono-tech text-[10.5px]"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      />
                      <button
                        type="button"
                        disabled={composioBusy}
                        onClick={() => void handleComposioSaveKey()}
                        className="px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                        style={{
                          backgroundColor: 'var(--status-success-bg)',
                          borderColor: 'var(--status-success-muted)',
                          color: 'var(--status-success)',
                        }}
                      >
                        SAVE KEY
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                      COMPOSIO USER ID
                    </span>
                    <input
                      value={composioUserId}
                      onChange={(e) => setComposioUserId(e.target.value)}
                      className="w-full px-2 py-1 border font-mono-tech text-[10.5px] outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                      DEFAULT AGENT ACCESS
                    </span>
                    <select
                      value={composioDefaultAccess}
                      onChange={(e) => setComposioDefaultAccess(e.target.value as ComposioDefaultAgentAccess)}
                      className="w-full px-2 py-1 border text-[10.5px] outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    >
                      <option value="all_enabled_toolkits">All Enabled Toolkits</option>
                      <option value="per_agent_opt_in">Per-Agent Opt-In Only</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                      API BASE URL
                    </span>
                    <input
                      value={composioBaseUrl}
                      onChange={(e) => setComposioBaseUrl(e.target.value)}
                      className="w-full px-2 py-1 border font-mono-tech text-[10.5px] outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                </div>

                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label className="inline-flex items-center gap-2 text-[11px] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={composioEnabled}
                      onChange={(e) => setComposioEnabled(e.target.checked)}
                    />
                    <span style={{ color: 'var(--text-primary)' }}>
                      Enable native Composio tools for eligible agents
                    </span>
                  </label>
                  <div className="flex items-center gap-1.5">
                    {composioStatus?.configured && (
                      <button
                        type="button"
                        disabled={composioBusy}
                        onClick={() => void handleComposioSyncSession()}
                        className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer disabled:opacity-40"
                        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                        title="Create or update a Composio Hosted MCP Session using Vault-injected x-api-key"
                      >
                        SYNC HOSTED MCP SESSION
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={composioBusy}
                      onClick={() => void handleComposioSaveConfig()}
                      className="px-3 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                      style={{
                        backgroundColor: 'var(--accent-bg)',
                        borderColor: 'var(--border-focus)',
                        color: 'var(--accent-primary)',
                      }}
                    >
                      SAVE CONFIG
                    </button>
                  </div>
                </div>
              </div>

              {/* Connected Accounts */}
              {composioStatus?.configured && (
                <div
                  className="p-3 border control-radius space-y-2"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="font-mono-tech text-[10.5px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                      CONNECTED ACCOUNTS ({composioStatus.connectedAccounts.length})
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setTab('toolkits')}
                        className="inline-flex items-center gap-1 px-2 py-0.5 border font-mono-tech text-[9.5px] font-semibold cursor-pointer"
                        style={{
                          backgroundColor: 'var(--accent-bg)',
                          borderColor: 'var(--border-focus)',
                          color: 'var(--accent-primary)',
                        }}
                      >
                        OPEN TOOLKITS →
                      </button>
                      <button
                        type="button"
                        onClick={() => void loadComposio(true)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 border font-mono-tech text-[9.5px] cursor-pointer"
                        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                      >
                        <RefreshCw className="w-3 h-3" />
                        REFRESH
                      </button>
                    </div>
                  </div>
                  {composioStatus.connectedAccounts.length === 0 ? (
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      No connected app accounts yet. Open the Toolkits tab to browse and connect apps.
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {composioStatus.connectedAccounts.map((acc) => (
                        <div
                          key={acc.id}
                          className="px-2.5 py-1.5 border flex items-center justify-between gap-2"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
                        >
                          <div className="min-w-0 font-mono-tech text-[10px]">
                            <span className="font-semibold uppercase" style={{ color: 'var(--text-primary)' }}>
                              {acc.toolkitSlug}
                            </span>
                            <span className="ml-2" style={{ color: acc.status === 'ACTIVE' ? 'var(--status-success)' : 'var(--text-muted)' }}>
                              [{acc.status}]
                            </span>
                            <span className="ml-2 opacity-60" style={{ color: 'var(--text-muted)' }}>
                              {acc.id}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              void api
                                .deleteComposioAccount(acc.id)
                                .then((r) => {
                                  setComposioStatus(r.status);
                                  setNotice(`Disconnected ${acc.toolkitSlug} account.`);
                                })
                                .catch((err) => setError(err instanceof Error ? err.message : String(err)))
                            }
                            className="p-1 cursor-pointer"
                            style={{ color: 'var(--text-muted)' }}
                            title="Disconnect account"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : tab === 'bridges' ? (
            <ChatBridgesPanel
              agents={agents}
              bridges={bridges}
              onBridgesChange={setBridges}
            />
          ) : tab === 'toolkits' ? (
            <div className="space-y-3" data-testid="plugin-catalog-browser">
              {composioConnectLink && (
                <div
                  className="p-3 border control-radius flex items-center justify-between gap-3 flex-wrap"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--accent-primary)' }}
                >
                  <div className="text-[11px]">
                    <div className="font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                      OAUTH CONNECT LINK READY — {composioConnectLink.toolkitSlug.toUpperCase()}
                    </div>
                    <div style={{ color: 'var(--text-secondary)' }}>
                      Complete sign-in in your browser, then click Refresh below.
                    </div>
                  </div>
                  <a
                    href={composioConnectLink.redirectUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold"
                    style={{
                      backgroundColor: 'var(--accent-bg-strong)',
                      borderColor: 'var(--accent-primary)',
                      color: 'var(--accent-primary)',
                    }}
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    OPEN OAUTH LINK
                  </a>
                </div>
              )}

              <div
                className="p-3 border control-radius space-y-2.5"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="font-mono-tech text-[10.5px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                    PLUGIN CATALOG BROWSER ({catalog?.total ?? 0} TOOLKITS)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <input
                      value={catalogQuery}
                      onChange={(e) => setCatalogQuery(e.target.value)}
                      placeholder="Search plugin catalog..."
                      className="px-2 py-1 border font-mono-tech text-[10.5px] outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                    <button
                      type="button"
                      disabled={catalogBusy}
                      onClick={() => void loadCatalog()}
                      className="inline-flex items-center gap-1 px-2 py-1 border font-mono-tech text-[10px] cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      <RefreshCw className={`w-3 h-3 ${catalogBusy ? 'animate-spin' : ''}`} />
                      REFRESH
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1" data-testid="plugin-catalog-category-chips">
                  {['All', ...(catalog?.categories ?? [])].map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCatalogCategory(cat)}
                      className="px-2 py-0.5 border font-mono-tech text-[9.5px] font-semibold cursor-pointer"
                      style={{
                        backgroundColor: catalogCategory === cat ? 'var(--accent-bg)' : 'var(--bg-input)',
                        borderColor: catalogCategory === cat ? 'var(--accent-primary)' : 'var(--border-subtle)',
                        color: catalogCategory === cat ? 'var(--accent-primary)' : 'var(--text-muted)',
                      }}
                    >
                      {cat}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {(catalog?.items ?? []).map((item: ComposioCatalogItem) => {
                  const badgeColor =
                    item.installState === 'connected'
                      ? 'var(--status-success)'
                      : item.installState === 'enabled'
                        ? 'var(--accent-primary)'
                        : 'var(--text-muted)';
                  return (
                    <div
                      key={item.slug}
                      data-testid={`catalog-item-${item.slug}`}
                      className="p-2.5 border control-radius space-y-1.5"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-semibold text-[11.5px] truncate" style={{ color: 'var(--text-primary)' }}>
                            {item.name}
                          </div>
                          <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                            {item.slug} · {item.category} · {item.toolCount} tools
                          </div>
                        </div>
                        <span
                          className="px-1.5 py-0.5 border font-mono-tech text-[8.5px] font-semibold uppercase shrink-0"
                          style={{ borderColor: badgeColor, color: badgeColor }}
                        >
                          {item.installState}
                        </span>
                      </div>
                      <p className="text-[10.5px] line-clamp-2" style={{ color: 'var(--text-secondary)' }}>
                        {item.description}
                      </p>
                      <div className="flex items-center justify-between gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={() => void handleComposioInspectTools(item.slug)}
                          className="px-2 py-0.5 border font-mono-tech text-[9.5px] cursor-pointer"
                          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                        >
                          DETAIL
                        </button>
                        <button
                          type="button"
                          disabled={composioConnectingSlug === item.slug}
                          onClick={() => void handleComposioConnect(item.slug)}
                          className="px-2 py-0.5 border font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40"
                          style={{
                            backgroundColor: 'var(--accent-bg)',
                            borderColor: 'var(--accent-primary)',
                            color: 'var(--accent-primary)',
                          }}
                        >
                          {composioConnectingSlug === item.slug ? 'CONNECTING...' : 'CONNECT OAUTH'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (tab as string) === 'toolkits' ? (
            !composioStatus?.configured ? (
              <div
                className="p-6 border control-radius text-center space-y-3"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="font-mono-tech text-[11px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                  COMPOSIO NOT CONFIGURED YET
                </div>
                <p className="text-[11px] max-w-md mx-auto" style={{ color: 'var(--text-muted)' }}>
                  Sign in with 1-click browser login or add a Vault-encrypted API key on the Composio tab to browse and connect 250+ app toolkits.
                </p>
                <button
                  type="button"
                  onClick={() => setTab('composio')}
                  className="px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--accent-bg)',
                    borderColor: 'var(--border-focus)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  GO TO COMPOSIO SETUP
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                {composioConnectLink && (
                  <div
                    className="p-3 border control-radius flex items-center justify-between gap-3 flex-wrap"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--accent-primary)' }}
                  >
                    <div className="text-[11px]">
                      <div className="font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                        OAUTH CONNECT LINK READY — {composioConnectLink.toolkitSlug.toUpperCase()}
                      </div>
                      <div style={{ color: 'var(--text-secondary)' }}>
                        Complete sign-in in your browser, then click Refresh Accounts below.
                      </div>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <a
                        href={composioConnectLink.redirectUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold"
                        style={{
                          backgroundColor: 'var(--accent-bg-strong)',
                          borderColor: 'var(--accent-primary)',
                          color: 'var(--accent-primary)',
                        }}
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        OPEN OAUTH LINK
                      </a>
                      <button
                        type="button"
                        onClick={() => {
                          void loadComposio(true);
                          setComposioConnectLink(null);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10px] cursor-pointer"
                        style={{
                          borderColor: 'var(--status-success-muted)',
                          backgroundColor: 'var(--status-success-bg)',
                          color: 'var(--status-success)',
                        }}
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        I&apos;VE SIGNED IN — REFRESH ACCOUNTS
                      </button>
                    </div>
                  </div>
                )}

                <div
                  className="p-3 border control-radius space-y-2.5"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="font-mono-tech text-[10.5px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                      TOOLKITS &amp; OAUTH CONNECT
                    </span>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleComposioSearchToolkits();
                        }}
                        className="flex items-center gap-1.5"
                      >
                        <input
                          value={composioSearch}
                          onChange={(e) => setComposioSearch(e.target.value)}
                          placeholder="Search toolkits..."
                          className="px-2 py-1 border font-mono-tech text-[10.5px] outline-none"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                        />
                        <button
                          type="submit"
                          disabled={composioBusy}
                          className="px-2.5 py-1 border font-mono-tech text-[10px] cursor-pointer disabled:opacity-40"
                          style={{ borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}
                        >
                          SEARCH
                        </button>
                        {composioSearch.trim() !== '' && (
                          <button
                            type="button"
                            disabled={composioBusy}
                            onClick={() => void handleComposioSearchToolkits('')}
                            className="px-2 py-1 border font-mono-tech text-[10px] cursor-pointer disabled:opacity-40"
                            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                          >
                            CLEAR
                          </button>
                        )}
                      </form>
                      <button
                        type="button"
                        onClick={() => void loadComposio(true)}
                        className="inline-flex items-center gap-1 px-2 py-1 border font-mono-tech text-[10px] cursor-pointer"
                        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                        title="Refresh connected accounts and toolkit status"
                      >
                        <RefreshCw className="w-3 h-3" />
                        REFRESH
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex flex-wrap gap-1">
                      {POPULAR_COMPOSIO_TOOLKITS.map((slug) => (
                        <button
                          key={slug}
                          type="button"
                          onClick={() => {
                            setToolkitFilter('all');
                            void handleComposioSearchToolkits(slug);
                          }}
                          className="px-1.5 py-0.5 border font-mono-tech text-[9.5px] cursor-pointer hover:brightness-115"
                          style={{
                            backgroundColor: enabledToolkitSet.has(slug) ? 'var(--accent-bg)' : 'var(--bg-input)',
                            borderColor: enabledToolkitSet.has(slug) ? 'var(--border-focus)' : 'var(--border-subtle)',
                            color: enabledToolkitSet.has(slug) ? 'var(--accent-primary)' : 'var(--text-muted)',
                          }}
                        >
                          {slug}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {(
                        [
                          { id: 'all', label: 'ALL' },
                          { id: 'enabled', label: `ENABLED (${enabledToolkitSet.size})` },
                          { id: 'connected', label: `CONNECTED (${connectedToolkitSet.size})` },
                        ] as const
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setToolkitFilter(f.id)}
                          className="px-2 py-0.5 border font-mono-tech text-[9.5px] font-semibold cursor-pointer"
                          style={{
                            backgroundColor: toolkitFilter === f.id ? 'var(--accent-bg)' : 'var(--bg-input)',
                            borderColor: toolkitFilter === f.id ? 'var(--border-focus)' : 'var(--border-subtle)',
                            color: toolkitFilter === f.id ? 'var(--accent-primary)' : 'var(--text-muted)',
                          }}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  {filteredToolkits.length === 0 ? (
                    <div
                      className="p-4 border text-center text-[11px]"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                    >
                      {toolkitFilter === 'enabled'
                        ? 'No enabled toolkits match the current filter.'
                        : toolkitFilter === 'connected'
                          ? 'No connected toolkits match the current filter.'
                          : 'Search a toolkit name or pick a quick chip above.'}
                    </div>
                  ) : (
                    filteredToolkits.map((tk) => {
                      const enabled = enabledToolkitSet.has(tk.slug);
                      const connected = connectedToolkitSet.has(tk.slug);
                      return (
                        <div
                          key={tk.slug}
                          className="p-2.5 border space-y-1.5"
                          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                        >
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-semibold text-[11]" style={{ color: 'var(--text-primary)' }}>
                                  {tk.name}
                                </span>
                                <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                                  {tk.slug}
                                </span>
                                {connected && (
                                  <span className="font-mono-tech text-[9px]" style={{ color: 'var(--status-success)' }}>
                                    CONNECTED
                                  </span>
                                )}
                              </div>
                              {tk.description && (
                                <div className="text-[10px] truncate max-w-lg" style={{ color: 'var(--text-muted)' }}>
                                  {tk.description}
                                </div>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <label className="inline-flex items-center gap-1 font-mono-tech text-[9.5px] cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={enabled}
                                  onChange={() => void handleComposioToggleToolkit(tk.slug)}
                                />
                                <span style={{ color: enabled ? 'var(--accent-primary)' : 'var(--text-muted)' }}>
                                  ENABLE
                                </span>
                              </label>
                              <button
                                type="button"
                                onClick={() => void handleComposioInspectTools(tk.slug)}
                                className="px-2 py-0.5 border font-mono-tech text-[9.5px] cursor-pointer"
                                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                              >
                                TOOLS
                              </button>
                              <button
                                type="button"
                                disabled={composioConnectingSlug === tk.slug}
                                onClick={() => void handleComposioConnect(tk.slug)}
                                className="px-2 py-0.5 border font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40"
                                style={{
                                  backgroundColor: 'var(--accent-bg)',
                                  borderColor: 'var(--border-focus)',
                                  color: 'var(--accent-primary)',
                                }}
                              >
                                {composioConnectingSlug === tk.slug ? '...' : 'CONNECT (OAUTH)'}
                              </button>
                            </div>
                          </div>

                          {inspectedToolkit === tk.slug && (
                            <div className="pt-1.5 border-t space-y-1 max-h-56 overflow-y-auto" style={{ borderColor: 'var(--border-subtle)' }}>
                              {inspectedTools.length === 0 ? (
                                <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                                  Loading / no tools returned...
                                </div>
                              ) : (
                                inspectedTools.map((tool) => (
                                  <div key={tool.slug} className="font-mono-tech text-[9.5px] flex items-center justify-between gap-2">
                                    <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
                                      {tool.slug}
                                    </span>
                                    <span
                                      style={{
                                        color: HARD_FLOOR.has(tool.inferredRiskTier)
                                          ? 'var(--status-danger)'
                                          : 'var(--status-success)',
                                      }}
                                    >
                                      [{tool.inferredRiskTier}]
                                    </span>
                                  </div>
                                ))
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )
          ) : tab === 'servers' ? (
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
                                      ? 'pip-online'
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
                      max={100}
                      value={maxToolSteps}
                      onChange={(e) => setMaxToolSteps(Math.max(1, Math.min(100, Number(e.target.value) || 20)))}
                      className="w-14 px-1.5 py-0.5 border outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                </div>
              </div>

              {/* Composio Connector Access */}
              <div
                className="p-3 border control-radius space-y-2"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="font-mono-tech text-[10.5px] font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                    COMPOSIO CONNECTOR ACCESS
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleSaveComposioPolicy()}
                    className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
                    style={{ borderColor: 'var(--status-success)', color: 'var(--status-success)' }}
                  >
                    SAVE COMPOSIO POLICY
                  </button>
                </div>
                <div className="flex items-center gap-3 flex-wrap">
                  <label className="flex items-center gap-2 text-[11px]">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>MODE:</span>
                    <select
                      value={agentComposioMode}
                      onChange={(e) => setAgentComposioMode(e.target.value as 'inherit' | 'enabled' | 'disabled')}
                      className="px-2 py-1 border text-[11px] outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    >
                      <option value="inherit">Inherit Global</option>
                      <option value="enabled">Enabled</option>
                      <option value="disabled">Disabled</option>
                    </select>
                  </label>
                </div>
                {(composioStatus?.enabledToolkits ?? []).length > 0 && agentComposioMode !== 'disabled' && (
                  <div className="flex flex-wrap gap-1.5">
                    {(composioStatus?.enabledToolkits ?? []).map((slug) => {
                      const checked = agentComposioToolkits.includes(slug);
                      return (
                        <label
                          key={slug}
                          className="inline-flex items-center gap-1.5 px-2 py-0.5 border font-mono-tech text-[10px] cursor-pointer"
                          style={{
                            backgroundColor: checked ? 'var(--accent-bg)' : 'var(--bg-input)',
                            borderColor: checked ? 'var(--border-focus)' : 'var(--border-subtle)',
                            color: checked ? 'var(--accent-primary)' : 'var(--text-secondary)',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setAgentComposioToolkits((prev) =>
                                prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug],
                              )
                            }
                          />
                          {slug}
                        </label>
                      );
                    })}
                    <span className="text-[10px] self-center" style={{ color: 'var(--text-muted)' }}>
                      (Leave all unchecked to allow all globally enabled toolkits)
                    </span>
                  </div>
                )}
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
