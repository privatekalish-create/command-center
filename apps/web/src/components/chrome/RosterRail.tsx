import { memo, useMemo, useState } from 'react';
import type { AgentRecord, ChannelWithMembers, DashboardRecord, ProviderKind, ProviderRecord } from '@command-center/shared';
import {
  BarChart3,
  Bug,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  FolderOpen,
  Hash,
  KeyRound,
  LayoutDashboard,
  Lock,
  Plug,
  Plus,
  Search,
  Server,
  Settings,
  Table2,
  X,
} from 'lucide-react';
import { AgentAvatarIcon } from '../icons/AgentAvatarIcon.js';

function getProviderFamilyShort(kind: ProviderKind): string {
  switch (kind) {
    case 'google_acp':
    case 'gemini_api':
      return 'Google';
    case 'claude_cli':
    case 'anthropic_api':
      return 'Claude';
    case 'codex_cli':
    case 'openai_api':
      return 'OpenAI';
    case 'grok_cli':
    case 'xai_api':
      return 'Grok';
    case 'fireworks_api':
      return 'Fireworks';
    case 'openrouter_api':
      return 'OpenRouter';
    case 'openai_compat':
    default:
      return 'Local';
  }
}

interface RosterRailProps {
  agents: AgentRecord[];
  channels: ChannelWithMembers[];
  dashboards: DashboardRecord[];
  providers: ProviderRecord[];
  selectedAgentId: string | null;
  selectedChannelId: string | null;
  selectedDashboardId: string | null;
  queuedCountByChannel?: Record<string, number>;
  scheduledRoutines?: number;
  openFeedbackCount?: number;
  outdatedCliCount?: number;
  hasRateLimitedProvider?: boolean;
  onSelectAgent: (agentId: string) => void;
  onSelectRoom: (channelId: string) => void;
  onSelectDashboard: (dashboardId: string) => void;
  onNewAgent: () => void;
  onNewChannel: () => void;
  onNewDashboard: () => void;
  onOpenSettings?: () => void;
  onOpenProviders?: () => void;
  onOpenMcpHub?: () => void;
  onOpenAutomation?: () => void;
  onOpenVault?: () => void;
  onOpenTables?: () => void;
  onOpenTelemetry?: () => void;
  onOpenFeedback?: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export const RosterRail = memo(function RosterRail({
  agents,
  channels,
  dashboards,
  providers,
  selectedAgentId,
  selectedChannelId,
  selectedDashboardId,
  queuedCountByChannel = {},
  scheduledRoutines = 0,
  openFeedbackCount = 0,
  outdatedCliCount = 0,
  hasRateLimitedProvider = false,
  onSelectAgent,
  onSelectRoom,
  onSelectDashboard,
  onNewAgent,
  onNewChannel,
  onNewDashboard,
  onOpenSettings,
  onOpenProviders,
  onOpenMcpHub,
  onOpenAutomation,
  onOpenVault,
  onOpenTables,
  onOpenTelemetry,
  onOpenFeedback,
  mobileOpen,
  onCloseMobile,
}: RosterRailProps) {
  const [filterText, setFilterText] = useState('');
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const [railCollapsed, setRailCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('cc_roster_collapsed') === '1';
    } catch {
      return false;
    }
  });

  const toggleRailCollapsed = () => {
    setRailCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('cc_roster_collapsed', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };

  const providerMap = useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers]);
  const roomChannels = useMemo(() => channels.filter((c) => c.kind === 'room'), [channels]);

  const query = filterText.trim().toLowerCase();
  const filteredAgents = useMemo(() => {
    if (!query) return agents;
    return agents.filter(
      (a) =>
        a.name.toLowerCase().includes(query) ||
        a.role.toLowerCase().includes(query) ||
        (a.division ?? '').toLowerCase().includes(query),
    );
  }, [agents, query]);

  const filteredRooms = useMemo(() => {
    if (!query) return roomChannels;
    return roomChannels.filter((r) => r.name.toLowerCase().includes(query));
  }, [roomChannels, query]);

  const filteredDashboards = useMemo(() => {
    if (!query) return dashboards;
    return dashboards.filter((d) => d.title.toLowerCase().includes(query));
  }, [dashboards, query]);

  const toolItems = [
    { id: 'automation', label: 'Automations', icon: <Clock className="w-3.5 h-3.5" />, badge: scheduledRoutines > 0 ? scheduledRoutines : null, onClick: onOpenAutomation },
    { id: 'vault', label: 'Vault', icon: <KeyRound className="w-3.5 h-3.5" />, badge: null, onClick: onOpenVault },
    { id: 'mcp', label: 'MCP Hub', icon: <Plug className="w-3.5 h-3.5" />, badge: null, onClick: onOpenMcpHub },
    { id: 'tables', label: 'Tables', icon: <Table2 className="w-3.5 h-3.5" />, badge: null, onClick: onOpenTables },
    { id: 'telemetry', label: 'Telemetry', icon: <BarChart3 className="w-3.5 h-3.5" />, badge: null, onClick: onOpenTelemetry },
    { id: 'providers', label: 'Providers', icon: <Server className="w-3.5 h-3.5" />, badge: hasRateLimitedProvider ? '!' : outdatedCliCount > 0 ? outdatedCliCount : null, warn: hasRateLimitedProvider || outdatedCliCount > 0, onClick: onOpenProviders },
    { id: 'feedback', label: 'Feedback', icon: <Bug className="w-3.5 h-3.5" />, badge: openFeedbackCount > 0 ? openFeedbackCount : null, onClick: onOpenFeedback },
  ].filter((t) => Boolean(t.onClick));

  const renderCollapsedRail = () => (
    <aside
      className="h-full w-[60px] shrink-0 flex flex-col items-center border-r py-2.5 gap-2"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <button
        type="button"
        onClick={toggleRailCollapsed}
        title="Expand sidebar"
        aria-label="Expand sidebar"
        className="w-8 h-8 rounded-lg flex items-center justify-center border cursor-pointer cc-hover-surface"
        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
      >
        <ChevronRight className="w-4 h-4" />
      </button>

      <button
        type="button"
        onClick={onNewAgent}
        title="New Agent"
        aria-label="Create new agent"
        className="w-8 h-8 rounded-lg flex items-center justify-center border cursor-pointer hover:brightness-110"
        style={{
          backgroundColor: 'var(--accent-bg)',
          borderColor: 'color-mix(in srgb, var(--accent-primary) 30%, transparent)',
          color: 'var(--accent-primary)',
        }}
      >
        <Plus className="w-4 h-4" />
      </button>

      <div className="w-6 h-px my-0.5" style={{ backgroundColor: 'var(--border-subtle)' }} />

      <div className="flex-1 overflow-y-auto cc-no-scrollbar flex flex-col items-center gap-1.5 w-full px-1.5">
        {agents.map((agent) => {
          const selected = agent.id === selectedAgentId;
          const queued = agent.dmChannelId ? queuedCountByChannel[agent.dmChannelId] ?? 0 : 0;
          return (
            <button
              key={agent.id}
              type="button"
              onClick={() => onSelectAgent(agent.id)}
              title={`${agent.name} — ${agent.role}`}
              aria-label={`Select agent ${agent.name}`}
              className="relative w-10 h-10 rounded-lg flex items-center justify-center cursor-pointer transition-colors"
              style={{
                backgroundColor: selected ? 'var(--accent-bg)' : 'transparent',
              }}
            >
              {selected && (
                <span
                  className="absolute left-0 top-2 bottom-2 w-[2px] rounded-full"
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                />
              )}
              <AgentAvatarIcon agent={agent} icon={agent.icon} status={agent.status} size={28} showBadge />
              {queued > 0 && (
                <span
                  className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-1 rounded-full text-[9px] font-mono-tech font-bold flex items-center justify-center"
                  style={{ backgroundColor: 'var(--accent-primary)', color: '#090a0d' }}
                >
                  {queued}
                </span>
              )}
            </button>
          );
        })}

        {roomChannels.length > 0 && (
          <>
            <div className="w-6 h-px my-1" style={{ backgroundColor: 'var(--border-subtle)' }} />
            {roomChannels.map((room) => {
              const active = selectedChannelId === room.id;
              return (
                <button
                  key={room.id}
                  type="button"
                  onClick={() => onSelectRoom(room.id)}
                  title={`#${room.name}`}
                  aria-label={`Open channel ${room.name}`}
                  className="relative w-9 h-9 rounded-lg flex items-center justify-center cursor-pointer cc-hover-surface"
                  style={{
                    backgroundColor: active ? 'var(--accent-bg)' : 'transparent',
                    color: active ? 'var(--accent-primary)' : 'var(--text-muted)',
                  }}
                >
                  <Hash className="w-4 h-4" />
                </button>
              );
            })}
          </>
        )}

        {dashboards.length > 0 && (
          <>
            <div className="w-6 h-px my-1" style={{ backgroundColor: 'var(--border-subtle)' }} />
            {dashboards.map((dash) => {
              const active = selectedDashboardId === dash.id;
              return (
                <button
                  key={dash.id}
                  type="button"
                  onClick={() => onSelectDashboard(dash.id)}
                  title={dash.title}
                  aria-label={`Open dashboard ${dash.title}`}
                  className="relative w-9 h-9 rounded-lg flex items-center justify-center cursor-pointer cc-hover-surface"
                  style={{
                    backgroundColor: active ? 'var(--accent-bg)' : 'transparent',
                    color: active ? 'var(--accent-primary)' : 'var(--text-muted)',
                  }}
                >
                  <LayoutDashboard className="w-4 h-4" />
                </button>
              );
            })}
          </>
        )}
      </div>

      <div className="w-6 h-px my-0.5" style={{ backgroundColor: 'var(--border-subtle)' }} />

      <div className="flex flex-col items-center gap-1">
        {onOpenProviders && (
          <button
            type="button"
            onClick={onOpenProviders}
            title="Providers"
            aria-label="Open providers"
            className="w-8 h-8 rounded-lg flex items-center justify-center cursor-pointer cc-hover-surface"
            style={{ color: 'var(--text-secondary)' }}
          >
            <Server className="w-4 h-4" />
          </button>
        )}
        {onOpenSettings && (
          <button
            type="button"
            data-testid="global-settings-btn"
            onClick={onOpenSettings}
            title="Settings (Ctrl+,)"
            aria-label="Open settings"
            className="w-8 h-8 rounded-lg flex items-center justify-center cursor-pointer cc-hover-surface"
            style={{ color: 'var(--text-secondary)' }}
          >
            <Settings className="w-4 h-4" />
          </button>
        )}
      </div>
    </aside>
  );

  const renderExpandedRail = (isMobileDrawer = false) => (
    <aside
      className="h-full w-[248px] shrink-0 flex flex-col border-r"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      {/* Top Filter + New + Collapse */}
      <div className="px-2.5 pt-2.5 pb-2 space-y-2 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center gap-1.5">
          <div
            className="flex-1 min-w-0 h-7 px-2 rounded-md border flex items-center gap-1.5"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <Search className="w-3 h-3 shrink-0" style={{ color: 'var(--text-muted)' }} />
            <input
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="Filter…"
              aria-label="Filter sidebar items"
              className="flex-1 min-w-0 bg-transparent border-0 outline-none text-[12px]"
              style={{ color: 'var(--text-primary)', boxShadow: 'none' }}
            />
            {filterText && (
              <button
                type="button"
                onClick={() => setFilterText('')}
                aria-label="Clear filter"
                className="cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onNewAgent}
            title="New Agent"
            aria-label="Create new agent"
            className="h-7 px-2 rounded-md border inline-flex items-center gap-1 text-[11.5px] font-medium cursor-pointer hover:brightness-110 shrink-0"
            style={{
              backgroundColor: 'var(--accent-primary)',
              borderColor: 'transparent',
              color: '#090a0d',
            }}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New</span>
          </button>

          {isMobileDrawer ? (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close sidebar"
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface shrink-0"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={toggleRailCollapsed}
              title="Collapse sidebar"
              aria-label="Collapse sidebar"
              className="w-7 h-7 rounded-md hidden md:flex items-center justify-center cursor-pointer cc-hover-surface shrink-0"
              style={{ color: 'var(--text-muted)' }}
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Sections */}
      <div className="flex-1 overflow-y-auto px-2 py-2.5 space-y-4">
        {/* Agents */}
        <section className="space-y-1">
          <div className="px-2 flex items-center justify-between">
            <button
              type="button"
              onClick={() => setCollapsedSections((prev) => ({ ...prev, agents: !prev.agents }))}
              className="inline-flex items-center gap-1 cc-section-label cursor-pointer hover:brightness-125"
            >
              {collapsedSections.agents ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              Agents
            </button>
            <span className="font-mono-tech text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
              {filteredAgents.length}
            </span>
          </div>

          {!collapsedSections.agents && (
            <div className="space-y-0.5">
              {filteredAgents.length === 0 ? (
                <div className="px-2 py-2 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                  {query ? 'No matching agents.' : 'No agents yet. Click New to create one.'}
                </div>
              ) : (
                filteredAgents.map((agent) => {
                  const selected = agent.id === selectedAgentId;
                  const primary = agent.primaryProviderId ? providerMap.get(agent.primaryProviderId) : null;
                  const providerShort = primary ? getProviderFamilyShort(primary.kind) : null;
                  const isAuthExpired = primary?.healthStatus === 'auth_expired';
                  const isRateLimited = primary?.healthStatus === 'rate_limited';
                  const queued = agent.dmChannelId ? queuedCountByChannel[agent.dmChannelId] ?? 0 : 0;
                  const statusTitle =
                    agent.status === 'executing'
                      ? 'Working'
                      : agent.status === 'awaiting_auth'
                        ? 'Waiting for approval'
                        : agent.status === 'offline'
                          ? 'Offline'
                          : 'Idle';

                  return (
                    <button
                      key={agent.id}
                      type="button"
                      onClick={() => {
                        onSelectAgent(agent.id);
                        onCloseMobile();
                      }}
                      className="relative w-full text-left px-2 py-1.5 rounded-lg flex items-center gap-2.5 cursor-pointer cc-hover-surface"
                      style={{
                        backgroundColor: selected ? 'var(--accent-bg)' : undefined,
                      }}
                    >
                      {selected && (
                        <span
                          className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full"
                          style={{ backgroundColor: 'var(--accent-primary)' }}
                        />
                      )}
                      <AgentAvatarIcon agent={agent} icon={agent.icon} status={agent.status} size={28} showBadge />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span
                            className="text-[13px] font-medium truncate"
                            style={{ color: selected ? 'var(--text-primary)' : 'var(--text-primary)' }}
                          >
                            {agent.name}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            {agent.privacyStrict && (
                              <span title="Privacy Strict — Local Only">
                                <Lock className="w-2.5 h-2.5" style={{ color: 'var(--status-success-muted)' }} />
                              </span>
                            )}
                            {queued > 0 && (
                              <span
                                className="min-w-[16px] h-[16px] px-1 rounded-full text-[9.5px] font-mono-tech font-semibold tabular-nums flex items-center justify-center"
                                style={{
                                  backgroundColor: 'var(--accent-bg-strong)',
                                  color: 'var(--accent-primary)',
                                }}
                                title={`${queued} queued message(s)`}
                              >
                                {queued}
                              </span>
                            )}
                            {agent.status === 'executing' && (
                              <span className="w-1.5 h-1.5 rounded-full pip-executing" title={statusTitle} />
                            )}
                            {agent.status === 'awaiting_auth' && (
                              <span className="w-1.5 h-1.5 rounded-full pip-awaiting" title={statusTitle} />
                            )}
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-1.5 mt-0.5">
                          <span className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                            {agent.role}
                          </span>
                          {providerShort && (isAuthExpired || isRateLimited) ? (
                            <span
                              className="text-[9.5px] font-mono-tech px-1 rounded shrink-0"
                              style={{
                                backgroundColor: isAuthExpired ? 'var(--status-danger-bg)' : 'var(--status-warning-bg)',
                                color: isAuthExpired ? 'var(--status-danger-text)' : 'var(--status-warning-text)',
                              }}
                              title={isAuthExpired ? `${providerShort} auth expired` : `${providerShort} rate limited`}
                            >
                              {isAuthExpired ? 'Auth!' : '429'}
                            </span>
                          ) : providerShort ? (
                            <span className="text-[10px] shrink-0 opacity-70" style={{ color: 'var(--text-muted)' }}>
                              {providerShort}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </section>

        {/* Channels */}
        <section className="space-y-1">
          <div className="px-2 flex items-center justify-between">
            <button
              type="button"
              onClick={() => setCollapsedSections((prev) => ({ ...prev, channels: !prev.channels }))}
              className="inline-flex items-center gap-1 cc-section-label cursor-pointer hover:brightness-125"
            >
              {collapsedSections.channels ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              Channels
            </button>
            <button
              type="button"
              onClick={onNewChannel}
              title="Create multi-agent channel"
              aria-label="Create multi-agent channel"
              className="w-5 h-5 rounded flex items-center justify-center cursor-pointer cc-hover-surface"
              style={{ color: 'var(--text-muted)' }}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          {!collapsedSections.channels && (
            <div className="space-y-0.5">
              {filteredRooms.length === 0 ? (
                <div className="px-2 py-1 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                  {query ? 'No matching channels.' : 'No channels yet.'}
                </div>
              ) : (
                filteredRooms.map((room) => {
                  const active = selectedChannelId === room.id;
                  const queued = queuedCountByChannel[room.id] ?? 0;
                  return (
                    <button
                      key={room.id}
                      type="button"
                      onClick={() => {
                        onSelectRoom(room.id);
                        onCloseMobile();
                      }}
                      className="relative w-full text-left px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 cursor-pointer cc-hover-surface"
                      style={{
                        backgroundColor: active ? 'var(--accent-bg)' : undefined,
                      }}
                    >
                      {active && (
                        <span
                          className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full"
                          style={{ backgroundColor: 'var(--accent-primary)' }}
                        />
                      )}
                      <span
                        className="flex items-center gap-2 text-[12.5px] font-medium truncate"
                        style={{ color: active ? 'var(--text-primary)' : 'var(--text-secondary)' }}
                      >
                        <Hash className="w-3.5 h-3.5 shrink-0" style={{ color: active ? 'var(--accent-primary)' : 'var(--text-muted)' }} />
                        <span className="truncate">{room.name}</span>
                      </span>
                      <span className="font-mono-tech text-[10px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                        {queued > 0 ? `${queued}q` : room.memberAgentIds.length}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </section>

        {/* Dashboards */}
        <section className="space-y-1">
          <div className="px-2 flex items-center justify-between">
            <button
              type="button"
              onClick={() => setCollapsedSections((prev) => ({ ...prev, dashboards: !prev.dashboards }))}
              className="inline-flex items-center gap-1 cc-section-label cursor-pointer hover:brightness-125"
            >
              {collapsedSections.dashboards ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              Dashboards
            </button>
            <button
              type="button"
              onClick={onNewDashboard}
              title="Create visual dashboard"
              aria-label="Create visual dashboard"
              className="w-5 h-5 rounded flex items-center justify-center cursor-pointer cc-hover-surface"
              style={{ color: 'var(--text-muted)' }}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          {!collapsedSections.dashboards && (
            <div className="space-y-0.5">
              {filteredDashboards.length === 0 ? (
                <div className="px-2 py-1 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                  {query ? 'No matching dashboards.' : 'No dashboards yet.'}
                </div>
              ) : (
                filteredDashboards.map((dash) => {
                  const active = selectedDashboardId === dash.id;
                  return (
                    <button
                      key={dash.id}
                      type="button"
                      onClick={() => {
                        onSelectDashboard(dash.id);
                        onCloseMobile();
                      }}
                      className="relative w-full text-left px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 cursor-pointer cc-hover-surface"
                      style={{
                        backgroundColor: active ? 'var(--accent-bg)' : undefined,
                      }}
                    >
                      {active && (
                        <span
                          className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full"
                          style={{ backgroundColor: 'var(--accent-primary)' }}
                        />
                      )}
                      <span
                        className="flex items-center gap-2 text-[12.5px] font-medium truncate"
                        style={{ color: active ? 'var(--text-primary)' : 'var(--text-secondary)' }}
                      >
                        <LayoutDashboard
                          className="w-3.5 h-3.5 shrink-0"
                          style={{ color: active ? 'var(--accent-primary)' : 'var(--text-muted)' }}
                        />
                        <span className="truncate">{dash.title}</span>
                      </span>
                      <span className="font-mono-tech text-[10px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                        {dash.widgets.length}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </section>
      </div>

      {/* Pinned Workspace Footer */}
      <div className="p-2 border-t space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
        {toolItems.length > 0 && (
          <div className="grid grid-cols-2 gap-0.5">
            {toolItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  item.onClick?.();
                  onCloseMobile();
                }}
                className="flex items-center justify-between gap-1 px-2 py-1.5 rounded-md text-[11.5px] font-medium cursor-pointer cc-hover-surface"
                style={{ color: 'var(--text-secondary)' }}
              >
                <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                  <span style={{ color: 'var(--text-muted)' }}>{item.icon}</span>
                  <span className="truncate">{item.label}</span>
                </span>
                {item.badge !== null && item.badge !== undefined && (
                  <span
                    className="text-[9.5px] font-mono-tech tabular-nums px-1 rounded-full shrink-0"
                    style={{
                      backgroundColor: item.warn ? 'var(--status-warning-bg)' : 'var(--bg-elevated)',
                      color: item.warn ? 'var(--status-warning-text)' : 'var(--text-muted)',
                    }}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            ))}
            {window.commandCenterDesktop?.isDesktop && (
              <button
                type="button"
                onClick={() => void window.commandCenterDesktop?.openDataFolder()}
                className="flex items-center gap-1.5 px-2 py-1.5 rounded-md text-[11.5px] font-medium cursor-pointer cc-hover-surface"
                style={{ color: 'var(--text-secondary)' }}
                title="Open Local Data Backup Folder"
              >
                <FolderOpen className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                <span className="truncate">Data</span>
              </button>
            )}
          </div>
        )}

        {onOpenSettings && (
          <button
            type="button"
            data-testid="global-settings-btn"
            onClick={() => {
              onOpenSettings();
              onCloseMobile();
            }}
            className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-[12px] font-medium cursor-pointer cc-hover-surface"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
            title="Global Settings (Ctrl+,)"
          >
            <span className="inline-flex items-center gap-2">
              <Settings className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
              <span>Settings</span>
            </span>
            <kbd
              className="text-[9.5px] font-mono-tech px-1 py-0.5 border rounded leading-none"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
            >
              Ctrl+,
            </kbd>
          </button>
        )}
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden md:block h-full shrink-0">
        {railCollapsed ? renderCollapsedRail() : renderExpandedRail(false)}
      </div>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex cc-backdrop-in">
          <div className="h-full shadow-2xl">{renderExpandedRail(true)}</div>
          <button
            type="button"
            className="flex-1 bg-black/60 cursor-pointer"
            style={{ backdropFilter: 'blur(4px)' }}
            onClick={onCloseMobile}
            aria-label="Close roster backdrop"
          />
        </div>
      )}
    </>
  );
});
