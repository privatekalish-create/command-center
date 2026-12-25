import { useState } from 'react';
import type { AgentRecord, ChannelWithMembers, DashboardRecord, ProviderKind, ProviderRecord } from '@command-center/shared';
import { ChevronDown, ChevronRight, Hash, LayoutDashboard, Lock, Plus, Settings, X } from 'lucide-react';
import { AgentAvatarIcon } from '../icons/AgentAvatarIcon.js';

function getProviderFamilyBadge(kind: ProviderKind): string {
  switch (kind) {
    case 'google_acp':
    case 'gemini_api':
      return 'GOOGLE';
    case 'claude_cli':
    case 'anthropic_api':
      return 'CLAUDE';
    case 'codex_cli':
    case 'openai_api':
      return 'CHATGPT';
    case 'grok_cli':
    case 'xai_api':
      return 'GROK';
    case 'fireworks_api':
      return 'FIREWORKS';
    case 'openrouter_api':
      return 'OPENROUTER';
    case 'openai_compat':
    default:
      return 'LOCAL';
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
  onSelectAgent: (agentId: string) => void;
  onSelectRoom: (channelId: string) => void;
  onSelectDashboard: (dashboardId: string) => void;
  onNewAgent: () => void;
  onNewChannel: () => void;
  onNewDashboard: () => void;
  onOpenSettings?: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function RosterRail({
  agents,
  channels,
  dashboards,
  providers,
  selectedAgentId,
  selectedChannelId,
  selectedDashboardId,
  onSelectAgent,
  onSelectRoom,
  onSelectDashboard,
  onNewAgent,
  onNewChannel,
  onNewDashboard,
  onOpenSettings,
  mobileOpen,
  onCloseMobile,
}: RosterRailProps) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const providerMap = new Map(providers.map((p) => [p.id, p]));
  const roomChannels = channels.filter((c) => c.kind === 'room');

  const divisions = new Map<string, AgentRecord[]>();
  for (const agent of agents) {
    const key = agent.division || 'Command';
    const list = divisions.get(key) ?? [];
    list.push(agent);
    divisions.set(key, list);
  }

  const content = (
    <aside
      className="h-full w-64 shrink-0 flex flex-col border-r"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div
        className="px-3.5 py-2.5 flex items-center justify-between border-b"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <span
          className="font-mono-tech text-[11px] font-semibold tracking-[0.16em]"
          style={{ color: 'var(--accent-primary)' }}
        >
          AGENTS // TEAMS
        </span>
        <button
          type="button"
          onClick={onCloseMobile}
          className="md:hidden p-1 rounded hover:brightness-125 cursor-pointer"
          style={{ color: 'var(--text-muted)' }}
          aria-label="Close roster"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto py-2 px-2 space-y-3">
        {Array.from(divisions.entries()).map(([division, list]) => {
          const isCollapsed = collapsed[division];
          return (
            <div key={division}>
              <button
                type="button"
                onClick={() => setCollapsed((prev) => ({ ...prev, [division]: !prev[division] }))}
                className="w-full flex items-center justify-between px-2 py-1 text-left cursor-pointer group"
              >
                <span
                  className="font-mono-tech text-[10px] font-semibold tracking-[0.18em] uppercase flex items-center gap-1"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {isCollapsed ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                  {division}
                </span>
                <span className="font-mono-tech text-[10px]" style={{ color: 'var(--border-default)' }}>
                  {list.length}
                </span>
              </button>

              {!isCollapsed && (
                <div className="mt-1 space-y-1">
                  {list.map((agent) => {
                    const selected = agent.id === selectedAgentId;
                    const primary = agent.primaryProviderId ? providerMap.get(agent.primaryProviderId) : null;
                    const shortProvider = primary ? getProviderFamilyBadge(primary.kind) : 'NONE';
                    const isAuthExpired = primary?.healthStatus === 'auth_expired';
                    const isRateLimited = primary?.healthStatus === 'rate_limited';
                    const rawModel =
                      agent.modelOverride ||
                      (typeof primary?.config?.model === 'string' && primary.config.model.trim()) ||
                      '';
                    const activeModel =
                      primary?.modelCatalog?.find((m) => m.id.toLowerCase() === rawModel.toLowerCase())?.label ||
                      rawModel.replace(/^accounts\/[^/]+\/models\//, '');
                    const badgeTitle = primary
                      ? `${primary.name}${activeModel ? ` · ${activeModel}` : ''}${
                          isAuthExpired ? ' (Auth Expired)' : isRateLimited ? ' (Rate Limited)' : ''
                        }`
                      : 'No provider assigned';

                    return (
                      <button
                        key={agent.id}
                        type="button"
                        onClick={() => {
                          onSelectAgent(agent.id);
                          onCloseMobile();
                        }}
                        className="w-full text-left px-2.5 py-2 border transition-colors cursor-pointer control-radius"
                        style={{
                          backgroundColor: selected ? 'var(--accent-bg)' : 'transparent',
                          borderColor: selected ? 'var(--border-focus)' : 'transparent',
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <AgentAvatarIcon icon={agent.icon} status={agent.status} size={30} showBadge />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1.5">
                                <span
                                  className="text-[13px] font-semibold truncate"
                                  style={{ color: selected ? 'var(--accent-primary)' : 'var(--text-primary)' }}
                                >
                                  {agent.name}
                                </span>
                                {agent.privacyStrict && (
                                  <span title="Privacy Strict — Local Only">
                                    <Lock className="w-3 h-3 shrink-0" style={{ color: 'var(--status-success-muted)' }} />
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 flex items-center justify-between gap-1.5">
                                <span className="text-[10.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                                  {agent.role}
                                </span>
                                <span
                                  title={badgeTitle}
                                  className="font-mono-tech text-[9px] px-1 py-0.2 border rounded-[2px] shrink-0"
                                  style={{
                                    borderColor: isAuthExpired
                                      ? 'var(--status-danger)'
                                      : isRateLimited
                                        ? 'var(--accent-primary)'
                                        : primary?.healthStatus === 'healthy'
                                          ? 'var(--status-success-muted)'
                                          : 'rgba(143,152,166,0.28)',
                                    backgroundColor: isAuthExpired
                                      ? 'var(--status-danger-bg)'
                                      : isRateLimited
                                        ? 'var(--accent-bg)'
                                        : 'transparent',
                                    color: isAuthExpired
                                      ? 'var(--status-danger-text)'
                                      : isRateLimited
                                        ? 'var(--accent-primary)'
                                        : primary?.healthStatus === 'healthy'
                                          ? 'var(--status-success)'
                                          : 'var(--text-muted)',
                                  }}
                                >
                                  {isAuthExpired ? `${shortProvider} !` : isRateLimited ? `${shortProvider} 429` : shortProvider}
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}

        <div className="pt-2 border-t space-y-1" style={{ borderColor: 'var(--accent-bg)' }}>
          <div className="px-2 py-1 flex items-center justify-between">
            <span className="font-mono-tech text-[10px] font-semibold tracking-[0.16em]" style={{ color: 'var(--text-muted)' }}>
              CHANNELS
            </span>
            <button
              type="button"
              onClick={onNewChannel}
              className="p-0.5 cursor-pointer hover:brightness-125"
              style={{ color: 'var(--accent-primary)' }}
              title="Create multi-agent collaboration room"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
          {roomChannels.map((room) => {
            const active = selectedChannelId === room.id;
            return (
              <button
                key={room.id}
                type="button"
                onClick={() => {
                  onSelectRoom(room.id);
                  onCloseMobile();
                }}
                className="w-full text-left px-2.5 py-1.5 border control-radius flex items-center justify-between gap-2 cursor-pointer"
                style={{
                  backgroundColor: active ? 'var(--accent-bg)' : 'transparent',
                  borderColor: active ? 'var(--border-focus)' : 'transparent',
                }}
              >
                <span className="flex items-center gap-1.5 text-[12px] font-medium truncate" style={{ color: active ? 'var(--accent-primary)' : 'var(--text-secondary)' }}>
                  <Hash className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                  {room.name}
                </span>
                <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                  {room.memberAgentIds.length}
                </span>
              </button>
            );
          })}
        </div>

        <div className="pt-2 border-t space-y-1" style={{ borderColor: 'var(--accent-bg)' }}>
          <div className="px-2 py-1 flex items-center justify-between">
            <span className="font-mono-tech text-[10px] font-semibold tracking-[0.16em]" style={{ color: 'var(--text-muted)' }}>
              DASHBOARDS
            </span>
            <button
              type="button"
              onClick={onNewDashboard}
              className="p-0.5 cursor-pointer hover:brightness-125"
              style={{ color: 'var(--accent-primary)' }}
              title="Create visual dashboard"
              aria-label="Create visual dashboard"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
          {dashboards.map((dash) => {
            const active = selectedDashboardId === dash.id;
            return (
              <button
                key={dash.id}
                type="button"
                onClick={() => {
                  onSelectDashboard(dash.id);
                  onCloseMobile();
                }}
                className="w-full text-left px-2.5 py-1.5 border control-radius flex items-center justify-between gap-2 cursor-pointer"
                style={{
                  backgroundColor: active ? 'var(--accent-bg)' : 'transparent',
                  borderColor: active ? 'var(--border-focus)' : 'transparent',
                }}
              >
                <span className="flex items-center gap-1.5 text-[12px] font-medium truncate" style={{ color: active ? 'var(--accent-primary)' : 'var(--text-secondary)' }}>
                  <LayoutDashboard className="w-3.5 h-3.5 shrink-0" style={{ color: active ? 'var(--status-success)' : 'var(--accent-primary)' }} />
                  <span className="truncate">{dash.title}</span>
                </span>
                <span className="font-mono-tech text-[9.5px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                  {dash.widgets.length}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="p-2.5 border-t space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
        <button
          type="button"
          onClick={onNewAgent}
          className="w-full flex items-center justify-center gap-1.5 py-2 px-3 border control-radius font-mono-tech text-[11px] font-semibold tracking-wider cursor-pointer hover:brightness-115"
          style={{
            backgroundColor: 'var(--accent-bg)',
            borderColor: 'var(--border-default)',
            color: 'var(--accent-primary)',
          }}
        >
          <Plus className="w-3.5 h-3.5" />
          NEW AGENT
        </button>
        {onOpenSettings && (
          <button
            type="button"
            data-testid="global-settings-btn"
            onClick={() => {
              onOpenSettings();
              onCloseMobile();
            }}
            className="w-full flex items-center justify-between gap-2 py-2 px-3 border control-radius font-mono-tech text-[10.5px] font-semibold tracking-wider cursor-pointer hover:brightness-115"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
            title="Global Settings (Ctrl+,)"
          >
            <span className="flex items-center gap-1.5">
              <Settings className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
              GLOBAL SETTINGS
            </span>
            <span className="text-[9px] px-1 py-0.5 border rounded-[3px]" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
              Ctrl+,
            </span>
          </button>
        )}
        <div className="flex items-center justify-between px-1 font-mono-tech text-[9px]" style={{ color: 'var(--text-muted)' }}>
          <span className="flex items-center gap-1"><i className="w-1.5 h-1.5 rounded-full pip-idle inline-block" /> IDLE</span>
          <span className="flex items-center gap-1"><i className="w-1.5 h-1.5 rounded-full pip-executing inline-block" /> WORKING</span>
          <span className="flex items-center gap-1"><i className="w-1.5 h-1.5 rounded-full pip-awaiting inline-block" /> APPROVAL</span>
        </div>
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden md:block h-full shrink-0">{content}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div className="h-full shadow-2xl">{content}</div>
          <button
            type="button"
            className="flex-1 bg-black/60 cursor-pointer"
            onClick={onCloseMobile}
            aria-label="Close roster backdrop"
          />
        </div>
      )}
    </>
  );
}
