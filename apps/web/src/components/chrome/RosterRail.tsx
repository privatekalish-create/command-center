import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentRecord,
  AgentTaskCompletionStatus,
  ChannelWithMembers,
  DashboardRecord,
  ProviderKind,
  ProviderRecord,
} from '@command-center/shared';
import {
  BarChart3,
  Bug,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileUp,
  FolderOpen,
  GitBranch,
  Hash,
  KeyRound,
  LayoutDashboard,
  Lock,
  MessageSquarePlus,
  Pencil,
  Pin,
  PinOff,
  Plug,
  Plus,
  Search,
  Send,
  Server,
  Settings,
  ShieldAlert,
  Table2,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { AgentAvatarIcon } from '../icons/AgentAvatarIcon.js';

const PINNED_AGENTS_STORAGE_KEY = 'cc_pinned_agents';

function loadPinnedAgentIds(): string[] {
  try {
    const raw = localStorage.getItem(PINNED_AGENTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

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
    case 'opencode':
      return 'OpenCode';
    case 'openai_compat':
    default:
      return 'Local';
  }
}

type RosterContextMenuState =
  | {
      kind: 'agent';
      agent: AgentRecord;
      x: number;
      y: number;
      confirmDelete: boolean;
    }
  | {
      kind: 'room';
      channel: ChannelWithMembers;
      x: number;
      y: number;
      confirmDelete: boolean;
    };

interface QuickMessagePopoverState {
  channelId: string;
  title: string;
  subtitle: string;
  anchorY: number;
}

export interface AgentCompletionIndicator {
  count: number;
  status: AgentTaskCompletionStatus;
  summary?: string;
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
  unreadByAgent?: Record<string, number>;
  completedUnreadByAgent?: Record<string, AgentCompletionIndicator>;
  pendingApprovalsByAgent?: Record<string, number>;
  streamingAgentId?: string | null;
  scheduledRoutines?: number;
  openFeedbackCount?: number;
  unseenCompletedFeedbackCount?: number;
  outdatedCliCount?: number;
  hasRateLimitedProvider?: boolean;
  inDrawer?: boolean;
  onSelectAgent: (agentId: string) => void;
  onSelectRoom: (channelId: string) => void;
  onSelectDashboard: (dashboardId: string) => void;
  onNewAgent: () => void;
  onOpenImportAgent?: () => void;
  onNewChannel: () => void;
  onNewDashboard: () => void;
  onQuickMessageTarget?: (channelId: string, text: string) => Promise<void>;
  onFreshChatAgent?: (agentId: string) => void;
  onEditAgent?: (agent: AgentRecord) => void;
  onEditChannel?: (channel: ChannelWithMembers) => void;
  onDeleteAgent?: (agent: AgentRecord) => Promise<void>;
  onDeleteChannel?: (channelId: string) => Promise<void>;
  onOpenSettings?: () => void;
  onOpenProviders?: () => void;
  onOpenMcpHub?: () => void;
  onOpenAutomation?: () => void;
  onOpenVault?: () => void;
  onOpenTables?: () => void;
  onOpenTelemetry?: () => void;
  onOpenFeedback?: () => void;
  onOpenWorkflows?: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onCloseMobileDrawer?: () => void;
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
  unreadByAgent = {},
  completedUnreadByAgent = {},
  pendingApprovalsByAgent = {},
  streamingAgentId = null,
  scheduledRoutines = 0,
  openFeedbackCount = 0,
  unseenCompletedFeedbackCount = 0,
  outdatedCliCount = 0,
  hasRateLimitedProvider = false,
  inDrawer = false,
  onSelectAgent,
  onSelectRoom,
  onSelectDashboard,
  onNewAgent,
  onOpenImportAgent,
  onNewChannel,
  onNewDashboard,
  onQuickMessageTarget,
  onFreshChatAgent,
  onEditAgent,
  onEditChannel,
  onDeleteAgent,
  onDeleteChannel,
  onOpenSettings,
  onOpenProviders,
  onOpenMcpHub,
  onOpenAutomation,
  onOpenVault,
  onOpenTables,
  onOpenTelemetry,
  onOpenFeedback,
  onOpenWorkflows,
  mobileOpen,
  onCloseMobile,
  onCloseMobileDrawer,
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
  const [pinnedAgentIds, setPinnedAgentIds] = useState<string[]>(loadPinnedAgentIds);
  const [contextMenu, setContextMenu] = useState<RosterContextMenuState | null>(null);
  const [menuBusy, setMenuBusy] = useState(false);
  const [menuError, setMenuError] = useState<string | null>(null);
  const [quickMessage, setQuickMessage] = useState<QuickMessagePopoverState | null>(null);
  const [quickDraft, setQuickDraft] = useState('');
  const [quickSending, setQuickSending] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const quickPopoverRef = useRef<HTMLDivElement | null>(null);
  const quickInputRef = useRef<HTMLTextAreaElement | null>(null);

  const closeDrawer = () => {
    onCloseMobile();
    onCloseMobileDrawer?.();
  };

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

  const togglePinAgent = (agentId: string) => {
    setPinnedAgentIds((prev) => {
      const exists = prev.includes(agentId);
      const next = exists ? prev.filter((id) => id !== agentId) : [agentId, ...prev];
      try {
        localStorage.setItem(PINNED_AGENTS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const pinnedSet = useMemo(() => new Set(pinnedAgentIds), [pinnedAgentIds]);

  const orderedAgents = useMemo(() => {
    if (pinnedSet.size === 0) return agents;
    const pinned: AgentRecord[] = [];
    const rest: AgentRecord[] = [];
    for (const a of agents) {
      if (pinnedSet.has(a.id)) pinned.push(a);
      else rest.push(a);
    }
    return [...pinned, ...rest];
  }, [agents, pinnedSet]);

  const providerMap = useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers]);
  const roomChannels = useMemo(() => channels.filter((c) => c.kind === 'room'), [channels]);

  const query = filterText.trim().toLowerCase();
  const filteredAgents = useMemo(() => {
    if (!query) return orderedAgents;
    return orderedAgents.filter(
      (a) =>
        a.name.toLowerCase().includes(query) ||
        a.role.toLowerCase().includes(query) ||
        (a.division ?? '').toLowerCase().includes(query),
    );
  }, [orderedAgents, query]);

  const filteredRooms = useMemo(() => {
    if (!query) return roomChannels;
    return roomChannels.filter((r) => r.name.toLowerCase().includes(query));
  }, [roomChannels, query]);

  const filteredDashboards = useMemo(() => {
    if (!query) return dashboards;
    return dashboards.filter((d) => d.title.toLowerCase().includes(query));
  }, [dashboards, query]);

  // Close context menu on outside click, Escape, scroll, or resize
  useEffect(() => {
    if (!contextMenu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      setContextMenu(null);
      setMenuError(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setContextMenu(null);
        setMenuError(null);
      }
    };
    const onScroll = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      setContextMenu(null);
      setMenuError(null);
    };
    const onResize = () => {
      setContextMenu(null);
      setMenuError(null);
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [contextMenu]);

  // Clamp context menu position if actual rendered height/width exceeds initial estimate
  useEffect(() => {
    if (!contextMenu || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const maxX = Math.max(8, window.innerWidth - rect.width - 8);
    const maxY = Math.max(8, window.innerHeight - rect.height - 8);
    if (rect.left > maxX || rect.top > maxY) {
      setContextMenu((prev) =>
        prev
          ? {
              ...prev,
              x: Math.min(prev.x, maxX),
              y: Math.min(prev.y, maxY),
            }
          : null,
      );
    }
  }, [contextMenu?.x, contextMenu?.y, contextMenu?.confirmDelete]);

  // Close quick message popover on outside click / Escape
  useEffect(() => {
    if (!quickMessage) return;
    quickInputRef.current?.focus();
    const onMouseDown = (e: MouseEvent) => {
      if (quickPopoverRef.current?.contains(e.target as Node)) return;
      setQuickMessage(null);
      setQuickError(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setQuickMessage(null);
        setQuickError(null);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [quickMessage]);

  const openAgentContextMenu = (e: React.MouseEvent, agent: AgentRecord) => {
    e.preventDefault();
    e.stopPropagation();
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const clampedX = Math.max(8, Math.min(e.clientX, vw - 232));
    const clampedY = Math.max(8, Math.min(e.clientY, vh - 250));
    setMenuError(null);
    setContextMenu({
      kind: 'agent',
      agent,
      x: clampedX,
      y: clampedY,
      confirmDelete: false,
    });
  };

  const openRoomContextMenu = (e: React.MouseEvent, channel: ChannelWithMembers) => {
    e.preventDefault();
    e.stopPropagation();
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const clampedX = Math.max(8, Math.min(e.clientX, vw - 232));
    const clampedY = Math.max(8, Math.min(e.clientY, vh - 190));
    setMenuError(null);
    setContextMenu({
      kind: 'room',
      channel,
      x: clampedX,
      y: clampedY,
      confirmDelete: false,
    });
  };

  const openQuickMessagePopover = (channelId: string, title: string, subtitle: string, anchorY: number) => {
    setContextMenu(null);
    setMenuError(null);
    setQuickDraft('');
    setQuickError(null);
    setQuickMessage({ channelId, title, subtitle, anchorY });
  };

  const handleSendQuickMessage = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!quickMessage || !onQuickMessageTarget || quickSending) return;
    const text = quickDraft.trim();
    if (!text) return;
    setQuickSending(true);
    setQuickError(null);
    try {
      await onQuickMessageTarget(quickMessage.channelId, text);
      setQuickDraft('');
      setQuickMessage(null);
    } catch (err) {
      setQuickError(err instanceof Error ? err.message : String(err));
    } finally {
      setQuickSending(false);
    }
  };

  const toolItems = [
    { id: 'workflows', label: 'Workflows', icon: <GitBranch className="w-3.5 h-3.5" />, badge: null, onClick: onOpenWorkflows },
    { id: 'automation', label: 'Automations', icon: <Clock className="w-3.5 h-3.5" />, badge: scheduledRoutines > 0 ? scheduledRoutines : null, onClick: onOpenAutomation },
    { id: 'vault', label: 'Vault', icon: <KeyRound className="w-3.5 h-3.5" />, badge: null, onClick: onOpenVault },
    { id: 'mcp', label: 'MCP Hub', icon: <Plug className="w-3.5 h-3.5" />, badge: null, onClick: onOpenMcpHub },
    { id: 'tables', label: 'Tables', icon: <Table2 className="w-3.5 h-3.5" />, badge: null, onClick: onOpenTables },
    { id: 'telemetry', label: 'Telemetry', icon: <BarChart3 className="w-3.5 h-3.5" />, badge: null, onClick: onOpenTelemetry },
    { id: 'providers', label: 'Providers', icon: <Server className="w-3.5 h-3.5" />, badge: hasRateLimitedProvider ? '!' : outdatedCliCount > 0 ? outdatedCliCount : null, warn: hasRateLimitedProvider || outdatedCliCount > 0, successBadge: false, onClick: onOpenProviders },
    {
      id: 'feedback',
      label: 'Feedback',
      icon: <Bug className="w-3.5 h-3.5" />,
      badge: unseenCompletedFeedbackCount > 0 ? unseenCompletedFeedbackCount : openFeedbackCount > 0 ? openFeedbackCount : null,
      warn: false,
      successBadge: unseenCompletedFeedbackCount > 0,
      badgeTitle:
        unseenCompletedFeedbackCount > 0
          ? `${unseenCompletedFeedbackCount} completed feedback report(s) ready to review`
          : openFeedbackCount > 0
            ? `${openFeedbackCount} open feedback report(s)`
            : undefined,
      onClick: onOpenFeedback,
    },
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

      {onOpenImportAgent && (
        <button
          type="button"
          onClick={onOpenImportAgent}
          title="Import External Agent"
          aria-label="Import agent"
          className="w-8 h-8 rounded-lg flex items-center justify-center border cursor-pointer cc-hover-surface"
          style={{
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-secondary)',
          }}
        >
          <FileUp className="w-4 h-4" />
        </button>
      )}

      <div className="w-6 h-px my-0.5" style={{ backgroundColor: 'var(--border-subtle)' }} />

      <div className="flex-1 overflow-y-auto cc-no-scrollbar flex flex-col items-center gap-1.5 w-full px-1.5">
        {orderedAgents.map((agent) => {
          const selected = agent.id === selectedAgentId;
          const queued = agent.dmChannelId ? queuedCountByChannel[agent.dmChannelId] ?? 0 : 0;
          const unread = unreadByAgent[agent.id] ?? 0;
          const completedUnread = completedUnreadByAgent[agent.id];
          const badgeCount = queued > 0 ? queued : unread;
          return (
            <button
              key={agent.id}
              type="button"
              onClick={() => onSelectAgent(agent.id)}
              onContextMenu={(e) => openAgentContextMenu(e, agent)}
              title={
                completedUnread
                  ? `${agent.name} — Task ${completedUnread.status}${completedUnread.summary ? `: ${completedUnread.summary}` : ''}`
                  : `${agent.name} — ${agent.role}`
              }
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
              <AgentAvatarIcon
                agent={agent}
                status={agent.status}
                activityPhase={streamingAgentId === agent.id ? 'working' : undefined}
                typing={streamingAgentId === agent.id || agent.status === 'executing'}
                pendingApprovalsCount={pendingApprovalsByAgent[agent.id] ?? 0}
                size={28}
                showBadge
              />
              {completedUnread ? (
                <span
                  data-testid={`roster-completed-badge-${agent.id}`}
                  className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full text-[9px] font-mono-tech font-bold flex items-center justify-center"
                  style={{
                    backgroundColor:
                      completedUnread.status === 'failed'
                        ? 'var(--status-danger)'
                        : 'var(--status-success)',
                    color: '#090a0d',
                  }}
                >
                  {completedUnread.status === 'failed' ? '!' : '✓'}
                </span>
              ) : badgeCount > 0 ? (
                <span
                  className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-1 rounded-full text-[9px] font-mono-tech font-bold flex items-center justify-center"
                  style={{ backgroundColor: 'var(--accent-primary)', color: '#090a0d' }}
                >
                  {badgeCount}
                </span>
              ) : null}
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
                  onContextMenu={(e) => openRoomContextMenu(e, room)}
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
        {onOpenWorkflows && (
          <button
            type="button"
            data-testid="roster-workflows-btn"
            onClick={onOpenWorkflows}
            title="Workflows"
            aria-label="Open workflows"
            className="w-8 h-8 rounded-lg flex items-center justify-center cursor-pointer cc-hover-surface"
            style={{ color: 'var(--text-secondary)' }}
          >
            <GitBranch className="w-4 h-4" />
          </button>
        )}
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

  const renderExpandedRail = (isMobileDrawer = false, fillDrawerWidth = false) => {
    const touchSizing = isMobileDrawer || fillDrawerWidth;
    const rowPaddingClass = touchSizing ? 'px-2.5 py-2 min-h-[44px]' : 'px-2 py-1.5';
    const compactBtnHeight = touchSizing ? 'h-9 min-h-[40px]' : 'h-7';

    return (
      <aside
        className={`h-full ${fillDrawerWidth ? 'w-full' : 'w-[248px]'} shrink-0 flex flex-col border-r`}
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        {/* Top Filter + New / Import + Collapse */}
        <div className="px-2.5 pt-2.5 pb-2 space-y-2 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-1.5">
            <div
              className={`flex-1 min-w-0 ${touchSizing ? 'h-9' : 'h-7'} px-2 rounded-md border flex items-center gap-1.5`}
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

            {isMobileDrawer && !fillDrawerWidth ? (
              <button
                type="button"
                onClick={closeDrawer}
                aria-label="Close sidebar"
                className="w-9 h-9 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface shrink-0"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            ) : !fillDrawerWidth ? (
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
            ) : null}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="roster-new-agent-btn"
              onClick={() => {
                onNewAgent();
                if (touchSizing) closeDrawer();
              }}
              title="New Agent"
              aria-label="Create new agent"
              className={`flex-1 ${compactBtnHeight} px-2.5 rounded-md border inline-flex items-center justify-center gap-1 text-[11.5px] font-medium cursor-pointer hover:brightness-110 shrink-0`}
              style={{
                backgroundColor: 'var(--accent-primary)',
                borderColor: 'transparent',
                color: '#090a0d',
              }}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Agent</span>
            </button>

            {onOpenImportAgent && (
              <button
                type="button"
                data-testid="roster-import-agent-btn"
                onClick={() => {
                  onOpenImportAgent();
                  if (touchSizing) closeDrawer();
                }}
                title="Import External Agent (OpenBot / JSON / Markdown)"
                aria-label="Import agent"
                className={`${compactBtnHeight} px-2.5 rounded-md border inline-flex items-center justify-center gap-1 text-[11.5px] font-medium cursor-pointer cc-hover-surface shrink-0`}
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                <FileUp className="w-3.5 h-3.5" />
                <span>Import</span>
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Sections */}
        <div className="flex-1 min-h-0 overflow-y-auto touch-pan-y overscroll-contain px-2 py-2.5 space-y-4">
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
                    {query ? 'No matching agents.' : 'No agents yet. Click New Agent to create one.'}
                  </div>
                ) : (
                  filteredAgents.map((agent) => {
                    const selected = agent.id === selectedAgentId;
                    const primary = agent.primaryProviderId ? providerMap.get(agent.primaryProviderId) : null;
                    const providerShort = primary ? getProviderFamilyShort(primary.kind) : null;
                    const isAuthExpired = primary?.healthStatus === 'auth_expired';
                    const isRateLimited = primary?.healthStatus === 'rate_limited';
                    const queued = agent.dmChannelId ? queuedCountByChannel[agent.dmChannelId] ?? 0 : 0;
                    const unread = unreadByAgent[agent.id] ?? 0;
                    const completedUnread = completedUnreadByAgent[agent.id];
                    const isPinned = pinnedSet.has(agent.id);
                    const allowHostDesktop = agent.toolPolicy?.allowHostDesktopControl === true;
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
                        data-testid={`roster-agent-${agent.id}`}
                        onClick={() => {
                          onSelectAgent(agent.id);
                          closeDrawer();
                        }}
                        onContextMenu={(e) => openAgentContextMenu(e, agent)}
                        className={`relative w-full text-left ${rowPaddingClass} rounded-lg flex items-center gap-2.5 cursor-pointer cc-hover-surface`}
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
                        <AgentAvatarIcon
                          agent={agent}
                          status={agent.status}
                          activityPhase={streamingAgentId === agent.id ? 'working' : undefined}
                          typing={streamingAgentId === agent.id || agent.status === 'executing'}
                          pendingApprovalsCount={pendingApprovalsByAgent[agent.id] ?? 0}
                          size={30}
                          showBadge
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <span
                              className="text-[13px] font-medium truncate"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {agent.name}
                            </span>
                            <div className="flex items-center gap-1 shrink-0">
                              {isPinned && (
                                <span title="Pinned to top">
                                  <Pin className="w-2.5 h-2.5" style={{ color: 'var(--accent-primary)' }} />
                                </span>
                              )}
                              {allowHostDesktop && (
                                <span
                                  data-testid={`roster-host-badge-${agent.id}`}
                                  title="Direct host desktop access enabled"
                                  className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded border font-mono-tech text-[8.5px] font-semibold leading-none"
                                  style={{
                                    borderColor: 'var(--status-warning-border)',
                                    backgroundColor: 'var(--status-warning-bg)',
                                    color: 'var(--status-warning-text)',
                                  }}
                                >
                                  <ShieldAlert className="w-2.5 h-2.5" />
                                  HOST
                                </span>
                              )}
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
                              {completedUnread && (
                                <span
                                  data-testid={`roster-completed-badge-${agent.id}`}
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full border font-mono-tech text-[8.5px] font-semibold leading-none"
                                  style={{
                                    backgroundColor:
                                      completedUnread.status === 'failed'
                                        ? 'var(--status-danger-bg)'
                                        : 'var(--status-success-bg)',
                                    borderColor:
                                      completedUnread.status === 'failed'
                                        ? 'var(--status-danger)'
                                        : 'var(--status-success-muted)',
                                    color:
                                      completedUnread.status === 'failed'
                                        ? 'var(--status-danger-text)'
                                        : 'var(--status-success)',
                                  }}
                                  title={
                                    completedUnread.summary
                                      ? `Background task ${completedUnread.status}: ${completedUnread.summary}`
                                      : `Background task ${completedUnread.status}`
                                  }
                                >
                                  {completedUnread.status === 'failed' ? (
                                    <XCircle className="w-2.5 h-2.5" />
                                  ) : (
                                    <CheckCircle2 className="w-2.5 h-2.5" />
                                  )}
                                  {completedUnread.count > 1
                                    ? completedUnread.count
                                    : completedUnread.status === 'failed'
                                      ? 'ERR'
                                      : 'DONE'}
                                </span>
                              )}
                              {unread > 0 && queued === 0 && !completedUnread && (
                                <span
                                  data-testid={`roster-unread-${agent.id}`}
                                  className="min-w-[16px] h-[16px] px-1 rounded-full text-[9.5px] font-mono-tech font-semibold tabular-nums flex items-center justify-center"
                                  style={{
                                    backgroundColor: 'var(--status-info-bg)',
                                    color: 'var(--status-info)',
                                  }}
                                  title={`${unread} new agent message(s)`}
                                >
                                  {unread}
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
                onClick={() => {
                  onNewChannel();
                  if (touchSizing) closeDrawer();
                }}
                title="Create multi-agent channel"
                aria-label="Create multi-agent channel"
                className={`${touchSizing ? 'w-7 h-7' : 'w-5 h-5'} rounded flex items-center justify-center cursor-pointer cc-hover-surface`}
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
                        data-testid={`roster-room-${room.id}`}
                        onClick={() => {
                          onSelectRoom(room.id);
                          closeDrawer();
                        }}
                        onContextMenu={(e) => openRoomContextMenu(e, room)}
                        className={`relative w-full text-left ${rowPaddingClass} rounded-lg flex items-center justify-between gap-2 cursor-pointer cc-hover-surface`}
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
                onClick={() => {
                  onNewDashboard();
                  if (touchSizing) closeDrawer();
                }}
                title="Create visual dashboard"
                aria-label="Create visual dashboard"
                className={`${touchSizing ? 'w-7 h-7' : 'w-5 h-5'} rounded flex items-center justify-center cursor-pointer cc-hover-surface`}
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
                          closeDrawer();
                        }}
                        className={`relative w-full text-left ${rowPaddingClass} rounded-lg flex items-center justify-between gap-2 cursor-pointer cc-hover-surface`}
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
                  data-testid={item.id === 'feedback' ? 'roster-feedback-btn' : undefined}
                  onClick={() => {
                    item.onClick?.();
                    closeDrawer();
                  }}
                  title={'badgeTitle' in item ? item.badgeTitle : undefined}
                  className={`flex items-center justify-between gap-1 ${inDrawer ? 'px-1.5' : 'px-2'} ${touchSizing ? 'py-2 min-h-[40px]' : 'py-1.5'} rounded-md text-[11.5px] font-medium cursor-pointer cc-hover-surface`}
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                    <span style={{ color: 'var(--text-muted)' }}>{item.icon}</span>
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge !== null && item.badge !== undefined && (
                    <span
                      data-testid={
                        item.id === 'feedback' && item.successBadge
                          ? 'roster-feedback-completed-badge'
                          : undefined
                      }
                      className="text-[9.5px] font-mono-tech font-semibold tabular-nums px-1 rounded-full shrink-0"
                      style={{
                        backgroundColor: item.successBadge
                          ? 'var(--status-success-bg)'
                          : item.warn
                            ? 'var(--status-warning-bg)'
                            : 'var(--bg-elevated)',
                        color: item.successBadge
                          ? 'var(--status-success)'
                          : item.warn
                            ? 'var(--status-warning-text)'
                            : 'var(--text-muted)',
                      }}
                    >
                      {item.successBadge ? `✓${item.badge}` : item.badge}
                    </span>
                  )}
                </button>
              ))}
              {window.commandCenterDesktop?.isDesktop && (
                <button
                  type="button"
                  onClick={() => void window.commandCenterDesktop?.openDataFolder()}
                  className={`flex items-center gap-1.5 px-2 ${touchSizing ? 'py-2 min-h-[40px]' : 'py-1.5'} rounded-md text-[11.5px] font-medium cursor-pointer cc-hover-surface`}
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
                closeDrawer();
              }}
              className={`w-full flex items-center justify-between gap-2 px-2.5 ${touchSizing ? 'py-2 min-h-[42px]' : 'py-1.5'} rounded-lg border text-[12px] font-medium cursor-pointer cc-hover-surface`}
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
              {!inDrawer && !touchSizing && (
                <kbd
                  className="text-[9.5px] font-mono-tech px-1 py-0.5 border rounded leading-none"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                >
                  Ctrl+,
                </kbd>
              )}
            </button>
          )}
        </div>
      </aside>
    );
  };

  return (
    <>
      {inDrawer ? (
        <div className="block h-full w-full shrink-0">{renderExpandedRail(true, true)}</div>
      ) : (
        <>
          <div className="hidden md:block h-full shrink-0">
            {railCollapsed ? renderCollapsedRail() : renderExpandedRail(false, false)}
          </div>
          {mobileOpen && (
            <div className="fixed inset-0 z-50 md:hidden flex cc-backdrop-in">
              <div className="h-full shadow-2xl">{renderExpandedRail(true, false)}</div>
              <button
                type="button"
                className="flex-1 bg-black/60 cursor-pointer"
                style={{ backdropFilter: 'blur(4px)' }}
                onClick={closeDrawer}
                aria-label="Close roster backdrop"
              />
            </div>
          )}
        </>
      )}

      {/* Right-Click Context Menu (#84) */}
      {contextMenu && (
        <div
          ref={menuRef}
          role="menu"
          data-testid="roster-context-menu"
          aria-label={
            contextMenu.kind === 'agent'
              ? `Actions for ${contextMenu.agent.name}`
              : `Actions for #${contextMenu.channel.name}`
          }
          className="fixed z-[70] w-56 rounded-xl border py-1.5 text-[12px]"
          style={{
            left: `${contextMenu.x}px`,
            top: `${contextMenu.y}px`,
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-default)',
            boxShadow: 'var(--shadow-popover)',
            color: 'var(--text-primary)',
          }}
        >
          <div
            className="px-3 py-1 border-b font-mono-tech text-[10px] uppercase tracking-wider truncate"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
          >
            {contextMenu.kind === 'agent' ? contextMenu.agent.name : `#${contextMenu.channel.name}`}
          </div>

          {menuError && (
            <div
              className="mx-2 my-1 px-2 py-1 rounded border text-[11px]"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                borderColor: 'var(--status-danger)',
                color: 'var(--status-danger-text)',
              }}
            >
              {menuError}
            </div>
          )}

          {contextMenu.kind === 'agent' ? (
            <>
              <button
                type="button"
                role="menuitem"
                data-testid="ctx-quick-message"
                disabled={!contextMenu.agent.dmChannelId || !onQuickMessageTarget}
                onClick={() => {
                  if (!contextMenu.agent.dmChannelId) return;
                  openQuickMessagePopover(
                    contextMenu.agent.dmChannelId,
                    `Quick Message · ${contextMenu.agent.name}`,
                    'Sends directly without leaving your current view',
                    contextMenu.y,
                  );
                }}
                className="w-full px-3 py-1.5 text-left flex items-center gap-2 cursor-pointer cc-hover-surface disabled:opacity-40"
              >
                <Send className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                <span>Quick Message</span>
              </button>

              {onFreshChatAgent && (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="ctx-fresh-chat"
                  onClick={() => {
                    const targetId = contextMenu.agent.id;
                    setContextMenu(null);
                    onFreshChatAgent(targetId);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 cursor-pointer cc-hover-surface"
                >
                  <MessageSquarePlus className="w-3.5 h-3.5" style={{ color: 'var(--status-success)' }} />
                  <span>Open Fresh Chat</span>
                </button>
              )}

              <button
                type="button"
                role="menuitem"
                data-testid="ctx-pin-agent"
                onClick={() => {
                  togglePinAgent(contextMenu.agent.id);
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 text-left flex items-center gap-2 cursor-pointer cc-hover-surface"
              >
                {pinnedSet.has(contextMenu.agent.id) ? (
                  <>
                    <PinOff className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
                    <span>Unpin from Top</span>
                  </>
                ) : (
                  <>
                    <Pin className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                    <span>Pin to Top</span>
                  </>
                )}
              </button>

              {onEditAgent && (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="ctx-edit-agent"
                  onClick={() => {
                    const ag = contextMenu.agent;
                    setContextMenu(null);
                    onEditAgent(ag);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 cursor-pointer cc-hover-surface"
                >
                  <Pencil className="w-3.5 h-3.5" style={{ color: 'var(--text-secondary)' }} />
                  <span>Edit Agent</span>
                </button>
              )}

              {onDeleteAgent && (
                <div className="mt-1 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                  {!contextMenu.confirmDelete ? (
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="ctx-delete-agent"
                      onClick={() =>
                        setContextMenu((prev) =>
                          prev && prev.kind === 'agent' ? { ...prev, confirmDelete: true } : prev,
                        )
                      }
                      className="w-full px-3 py-1.5 text-left flex items-center gap-2 cursor-pointer cc-hover-surface"
                      style={{ color: 'var(--status-danger-text)' }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete Agent</span>
                    </button>
                  ) : (
                    <div className="px-3 py-2 space-y-2" data-testid="ctx-delete-agent-confirm">
                      <div className="text-[11px]" style={{ color: 'var(--status-danger-text)' }}>
                        Delete <strong>{contextMenu.agent.name}</strong> and its workspace?
                      </div>
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          disabled={menuBusy}
                          onClick={() =>
                            setContextMenu((prev) =>
                              prev && prev.kind === 'agent' ? { ...prev, confirmDelete: false } : prev,
                            )
                          }
                          className="px-2 py-1 rounded border text-[10.5px] cursor-pointer"
                          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          data-testid="ctx-confirm-delete-agent"
                          disabled={menuBusy}
                          onClick={() => {
                            const target = contextMenu.agent;
                            setMenuBusy(true);
                            setMenuError(null);
                            void onDeleteAgent(target)
                              .then(() => setContextMenu(null))
                              .catch((err) => setMenuError(err instanceof Error ? err.message : String(err)))
                              .finally(() => setMenuBusy(false));
                          }}
                          className="px-2 py-1 rounded border text-[10.5px] font-semibold cursor-pointer disabled:opacity-50"
                          style={{
                            backgroundColor: 'var(--status-danger)',
                            borderColor: 'var(--status-danger)',
                            color: '#ffffff',
                          }}
                        >
                          {menuBusy ? 'Deleting…' : 'Confirm'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                data-testid="ctx-quick-message"
                disabled={!onQuickMessageTarget}
                onClick={() => {
                  openQuickMessagePopover(
                    contextMenu.channel.id,
                    `Quick Message · #${contextMenu.channel.name}`,
                    'Sends directly without switching channels',
                    contextMenu.y,
                  );
                }}
                className="w-full px-3 py-1.5 text-left flex items-center gap-2 cursor-pointer cc-hover-surface disabled:opacity-40"
              >
                <Send className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                <span>Quick Message</span>
              </button>

              {onEditChannel && (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="ctx-edit-room"
                  onClick={() => {
                    const ch = contextMenu.channel;
                    setContextMenu(null);
                    onEditChannel(ch);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 cursor-pointer cc-hover-surface"
                >
                  <Pencil className="w-3.5 h-3.5" style={{ color: 'var(--text-secondary)' }} />
                  <span>Edit Room</span>
                </button>
              )}

              {onDeleteChannel && (
                <div className="mt-1 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                  {!contextMenu.confirmDelete ? (
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="ctx-delete-room"
                      onClick={() =>
                        setContextMenu((prev) =>
                          prev && prev.kind === 'room' ? { ...prev, confirmDelete: true } : prev,
                        )
                      }
                      className="w-full px-3 py-1.5 text-left flex items-center gap-2 cursor-pointer cc-hover-surface"
                      style={{ color: 'var(--status-danger-text)' }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete Room</span>
                    </button>
                  ) : (
                    <div className="px-3 py-2 space-y-2" data-testid="ctx-delete-room-confirm">
                      <div className="text-[11px]" style={{ color: 'var(--status-danger-text)' }}>
                        Delete channel <strong>#{contextMenu.channel.name}</strong>? Agents are kept.
                      </div>
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          disabled={menuBusy}
                          onClick={() =>
                            setContextMenu((prev) =>
                              prev && prev.kind === 'room' ? { ...prev, confirmDelete: false } : prev,
                            )
                          }
                          className="px-2 py-1 rounded border text-[10.5px] cursor-pointer"
                          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          data-testid="ctx-confirm-delete-room"
                          disabled={menuBusy}
                          onClick={() => {
                            const chId = contextMenu.channel.id;
                            setMenuBusy(true);
                            setMenuError(null);
                            void onDeleteChannel(chId)
                              .then(() => setContextMenu(null))
                              .catch((err) => setMenuError(err instanceof Error ? err.message : String(err)))
                              .finally(() => setMenuBusy(false));
                          }}
                          className="px-2 py-1 rounded border text-[10.5px] font-semibold cursor-pointer disabled:opacity-50"
                          style={{
                            backgroundColor: 'var(--status-danger)',
                            borderColor: 'var(--status-danger)',
                            color: '#ffffff',
                          }}
                        >
                          {menuBusy ? 'Deleting…' : 'Confirm'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Inline Quick Message Popover (#84) */}
      {quickMessage && (
        <div
          ref={quickPopoverRef}
          role="dialog"
          aria-label={quickMessage.title}
          data-testid="roster-quick-message-popover"
          className="fixed z-[75] w-[300px] max-w-[calc(100vw-24px)] rounded-xl border p-3 space-y-2.5 cc-modal-in"
          style={{
            left: `${inDrawer ? 12 : railCollapsed ? 68 : 256}px`,
            top: `${Math.max(12, Math.min(quickMessage.anchorY, typeof window !== 'undefined' ? window.innerHeight - 210 : 400))}px`,
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-default)',
            boxShadow: 'var(--shadow-popover)',
            color: 'var(--text-primary)',
          }}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[12px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                {quickMessage.title}
              </div>
              <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                {quickMessage.subtitle}
              </div>
            </div>
            <button
              type="button"
              aria-label="Close quick message"
              onClick={() => {
                setQuickMessage(null);
                setQuickError(null);
              }}
              className="w-6 h-6 rounded flex items-center justify-center cursor-pointer cc-hover-surface shrink-0"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {quickError && (
            <div
              className="px-2 py-1 rounded border text-[11px]"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                borderColor: 'var(--status-danger)',
                color: 'var(--status-danger-text)',
              }}
            >
              {quickError}
            </div>
          )}

          <form onSubmit={(e) => void handleSendQuickMessage(e)} className="space-y-2">
            <textarea
              ref={quickInputRef}
              rows={3}
              data-testid="roster-quick-message-input"
              value={quickDraft}
              onChange={(e) => setQuickDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSendQuickMessage();
                }
              }}
              placeholder="Write a quick message..."
              className="w-full px-2.5 py-1.5 rounded-lg border text-[12px] outline-none resize-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                Enter to send · Esc to cancel
              </span>
              <button
                type="submit"
                data-testid="roster-quick-message-send"
                disabled={quickSending || !quickDraft.trim()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer disabled:opacity-45"
                style={{
                  backgroundColor: 'var(--accent-primary)',
                  color: '#090a0d',
                }}
              >
                <Send className="w-3 h-3" />
                {quickSending ? 'Sending…' : 'Send'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
});
