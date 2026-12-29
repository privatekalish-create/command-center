import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentRecord, ChannelWithMembers, DashboardRecord } from '@command-center/shared';
import {
  CheckCircle2,
  Grid2X2,
  Hash,
  LayoutDashboard,
  Menu,
  MonitorSmartphone,
  OctagonX,
  PanelLeft,
  WifiOff,
  X,
} from 'lucide-react';
import type { DeviceSizeClass, FoldPosture, HingeRect } from '../../hooks/useDevicePosture.js';
import { triggerHaptic } from '../../lib/mobileBridge.js';
import { AgentAvatarIcon } from '../icons/AgentAvatarIcon.js';
import { MobileBottomNav, type MobileTab } from './MobileBottomNav.js';

interface FoldableWorkspaceShellProps {
  sizeClass: DeviceSizeClass;
  posture: FoldPosture;
  hingeRect: HingeRect;
  connected: boolean;
  hostName?: string | null;
  activeTab: MobileTab;
  onSelectTab: (tab: MobileTab) => void;
  rosterDrawerOpen: boolean;
  onSetRosterDrawerOpen: (open: boolean) => void;
  selectedAgent: AgentRecord | null;
  activeRoom: ChannelWithMembers | null;
  activeDashboard: DashboardRecord | null;
  pendingApprovalsCount: number;
  pendingApprovalsByAgent?: Record<string, number>;
  runningJobsCount: number;
  hasTakeoverAlert?: boolean;
  onStopAll: () => void;
  onTabletopControlsHostChange?: (el: HTMLDivElement | null) => void;
  rosterNode: ReactNode;
  chatNode: ReactNode;
  dashboardNode: ReactNode | null;
  liveViewNode: ReactNode;
  intelPaneNode: ReactNode;
  approvalsNode: ReactNode;
  hubNode: ReactNode;
  tabletopChatCompanionNode?: ReactNode;
}

export function FoldableWorkspaceShell({
  sizeClass,
  posture,
  hingeRect,
  connected,
  hostName,
  activeTab,
  onSelectTab,
  rosterDrawerOpen,
  onSetRosterDrawerOpen,
  selectedAgent,
  activeRoom,
  activeDashboard,
  pendingApprovalsCount,
  pendingApprovalsByAgent = {},
  runningJobsCount,
  hasTakeoverAlert = false,
  onStopAll,
  onTabletopControlsHostChange,
  rosterNode,
  chatNode,
  dashboardNode,
  liveViewNode,
  intelPaneNode,
  approvalsNode,
  hubNode,
  tabletopChatCompanionNode,
}: FoldableWorkspaceShellProps) {
  const [rightPaneView, setRightPaneView] = useState<'intel' | 'approvals' | 'hub'>('intel');
  const [rightPaneOpen, setRightPaneOpen] = useState(true);
  const [desktopRosterInline, setDesktopRosterInline] = useState(false);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1024,
  );
  const swipeStartRef = useRef<{ x: number; y: number; mode: 'open' | 'close' } | null>(null);
  const tabletopHostRef = useRef<HTMLDivElement | null>(null);

  const allowInlineRoster = sizeClass === 'expanded' && viewportWidth >= 1040;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setViewportWidth(window.innerWidth);
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!allowInlineRoster && desktopRosterInline) {
      setDesktopRosterInline(false);
    }
  }, [allowInlineRoster, desktopRosterInline]);

  const setHostEl = useCallback(
    (el: HTMLDivElement | null) => {
      tabletopHostRef.current = el;
      onTabletopControlsHostChange?.(el);
    },
    [onTabletopControlsHostChange],
  );

  // Sync external tab selection into right pane when in dual-pane book/flat mode
  useEffect(() => {
    if (sizeClass === 'compact' || posture === 'tabletop') return;
    if (activeTab === 'approvals') {
      setRightPaneView('approvals');
      setRightPaneOpen(true);
    } else if (activeTab === 'hub') {
      setRightPaneView('hub');
      setRightPaneOpen(true);
    } else if (activeTab === 'live') {
      setRightPaneView('intel');
      setRightPaneOpen(true);
    }
  }, [activeTab, sizeClass, posture]);

  // Clear portal host when leaving tabletop live view
  useEffect(() => {
    if (posture !== 'tabletop' || activeTab !== 'live') {
      onTabletopControlsHostChange?.(null);
    }
  }, [posture, activeTab, onTabletopControlsHostChange]);

  const handleTouchStart = (e: React.TouchEvent) => {
    const touch = e.touches[0];
    if (!touch) return;
    if (!rosterDrawerOpen && touch.clientX <= 28) {
      swipeStartRef.current = { x: touch.clientX, y: touch.clientY, mode: 'open' };
    } else if (rosterDrawerOpen) {
      swipeStartRef.current = { x: touch.clientX, y: touch.clientY, mode: 'close' };
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start) return;
    const touch = e.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = Math.abs(touch.clientY - start.y);
    if (dy > Math.abs(dx) * 0.8) return;
    if (start.mode === 'open' && dx > 56) {
      void triggerHaptic('light');
      onSetRosterDrawerOpen(true);
    } else if (start.mode === 'close' && dx < -56) {
      void triggerHaptic('light');
      onSetRosterDrawerOpen(false);
    }
  };

  const renderTopTitle = () => {
    if (activeTab === 'approvals' && (sizeClass === 'compact' || posture === 'tabletop')) {
      return (
        <div className="min-w-0">
          <div className="text-[14px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
            Approvals &amp; Jobs
          </div>
          <div className="text-[10.5px] truncate" style={{ color: 'var(--text-muted)' }}>
            {pendingApprovalsCount} pending · {runningJobsCount} active
          </div>
        </div>
      );
    }
    if (activeTab === 'hub' && (sizeClass === 'compact' || posture === 'tabletop')) {
      return (
        <div className="min-w-0">
          <div className="text-[14px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
            Workspace Hub
          </div>
          {hostName && (
            <div className="text-[10.5px] truncate" style={{ color: 'var(--text-muted)' }}>
              {hostName}
            </div>
          )}
        </div>
      );
    }
    if (activeDashboard) {
      return (
        <div className="flex items-center gap-2 min-w-0">
          <LayoutDashboard className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
          <div className="text-[14px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
            {activeDashboard.title}
          </div>
        </div>
      );
    }
    if (activeRoom) {
      return (
        <div className="flex items-center gap-2 min-w-0">
          <Hash className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
          <div className="min-w-0">
            <div className="text-[14px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              {activeRoom.name}
            </div>
            <div className="text-[10.5px] truncate" style={{ color: 'var(--text-muted)' }}>
              {activeRoom.memberAgentIds.length} member{activeRoom.memberAgentIds.length === 1 ? '' : 's'}
            </div>
          </div>
        </div>
      );
    }
    if (selectedAgent) {
      const pipClass =
        selectedAgent.status === 'executing'
          ? 'pip-executing'
          : selectedAgent.status === 'awaiting_auth'
            ? 'pip-awaiting'
            : selectedAgent.status === 'offline'
              ? 'pip-offline'
              : 'pip-idle';
      return (
        <div className="flex items-center gap-2.5 min-w-0">
          <AgentAvatarIcon
            agent={selectedAgent}
            status={selectedAgent.status}
            pendingApprovalsCount={pendingApprovalsByAgent[selectedAgent.id] ?? 0}
            size={28}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[14px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                {selectedAgent.name}
              </span>
              <span className={`w-2 h-2 rounded-full shrink-0 ${pipClass}`} />
            </div>
            <div className="text-[10.5px] truncate" style={{ color: 'var(--text-muted)' }}>
              {activeTab === 'live' && sizeClass === 'compact'
                ? 'Live View'
                : hostName || selectedAgent.role}
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="text-[14px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
        Command Center
      </div>
    );
  };

  const compactTopBar = (isDualPane: boolean) => (
    <header
      className="shrink-0 border-b cc-safe-top cc-safe-x z-20"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div className="flex items-center justify-between gap-2 min-h-[50px] px-2.5">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <button
            type="button"
            aria-label="Toggle agents roster"
            onClick={() => {
              void triggerHaptic('light');
              if (isDualPane && allowInlineRoster) setDesktopRosterInline((v) => !v);
              else onSetRosterDrawerOpen(!rosterDrawerOpen);
            }}
            className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0 cursor-pointer cc-hover-surface"
            style={{ color: 'var(--text-secondary)' }}
          >
            {isDualPane && allowInlineRoster ? <PanelLeft className="w-[19px] h-[19px]" /> : <Menu className="w-5 h-5" />}
          </button>
          {renderTopTitle()}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!connected && (
            <span
              className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10.5px] font-medium"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                color: 'var(--status-danger-text)',
              }}
            >
              <WifiOff className="w-3 h-3" />
              Offline
            </span>
          )}

          {isDualPane && (
            <div
              className="flex items-center p-0.5 rounded-lg border"
              style={{
                backgroundColor: 'var(--bg-panel)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              {(
                [
                  { id: 'intel', label: 'Live', Icon: MonitorSmartphone },
                  { id: 'approvals', label: 'Ops', Icon: CheckCircle2 },
                  { id: 'hub', label: 'Hub', Icon: Grid2X2 },
                ] as const
              ).map(({ id, label, Icon }) => {
                const active = rightPaneOpen && rightPaneView === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    title={active ? `Hide ${label} pane for full-width chat` : `Show ${label} pane`}
                    onClick={() => {
                      void triggerHaptic('light');
                      if (rightPaneOpen && rightPaneView === id) {
                        setRightPaneOpen(false);
                        return;
                      }
                      setRightPaneView(id);
                      setRightPaneOpen(true);
                      if (id === 'approvals') onSelectTab('approvals');
                      else if (id === 'hub') onSelectTab('hub');
                      else onSelectTab('live');
                    }}
                    className="relative inline-flex items-center gap-1 px-2.5 h-8 rounded-md text-[11.5px] font-medium cursor-pointer transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                      color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                    }}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">{label}</span>
                    {id === 'approvals' && pendingApprovalsCount > 0 && (
                      <span
                        className="w-4 h-4 rounded-full text-[9.5px] font-semibold flex items-center justify-center tabular-nums"
                        style={{
                          backgroundColor: 'var(--status-warning)',
                          color: '#090a0d',
                        }}
                      >
                        {pendingApprovalsCount > 9 ? '9+' : pendingApprovalsCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {runningJobsCount > 0 && (
            <button
              type="button"
              aria-label="Emergency stop all running jobs"
              onClick={() => {
                void triggerHaptic('heavy');
                onStopAll();
              }}
              className="inline-flex items-center gap-1 px-2.5 h-9 rounded-lg text-[11.5px] font-semibold cursor-pointer active:scale-[0.96] transition-transform"
              style={{
                backgroundColor: 'var(--status-danger)',
                color: '#ffffff',
              }}
            >
              <OctagonX className="w-3.5 h-3.5" />
              Stop
            </button>
          )}
        </div>
      </div>
    </header>
  );

  // Slide-over roster drawer for compact / tabletop modes
  const rosterOverlayDrawer = rosterDrawerOpen ? (
    <>
      <div
        className="fixed inset-0 z-40 cc-backdrop-in"
        style={{ backgroundColor: 'var(--backdrop-bg)' }}
        onClick={() => onSetRosterDrawerOpen(false)}
      />
      <aside
        data-testid="mobile-roster-drawer"
        className="fixed inset-y-0 left-0 z-50 w-[84vw] max-w-[320px] h-full flex flex-col border-r cc-safe-top cc-safe-bottom"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
          boxShadow: 'var(--shadow-modal)',
        }}
      >
        <div
          className="shrink-0 flex items-center justify-between px-3 py-2 border-b"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <span className="text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            {hostName || 'Agents & Channels'}
          </span>
          <button
            type="button"
            aria-label="Close roster drawer"
            onClick={() => onSetRosterDrawerOpen(false)}
            className="w-10 h-10 rounded-lg flex items-center justify-center cursor-pointer cc-hover-surface"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 min-h-0 flex flex-col touch-pan-y overflow-y-auto overscroll-contain">
          {rosterNode}
        </div>
      </aside>
    </>
  ) : null;

  // ---------------------------------------------------------------------------
  // Posture 1: Tabletop / Flex Mode (Horizontal Crease)
  // ---------------------------------------------------------------------------
  if (posture === 'tabletop') {
    const hasHorizontalHinge = hingeRect.y > 0;
    const topPaneStyle = hasHorizontalHinge
      ? { height: `${hingeRect.y}px`, flexShrink: 0 }
      : { height: '50%', flexShrink: 0 };
    const creaseHeight = hasHorizontalHinge ? Math.max(0, hingeRect.height) : 0;

    return (
      <div
        className="app-shell"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        {compactTopBar(false)}
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Top half above the horizontal hinge */}
          <div className="min-h-0 flex flex-col overflow-hidden" style={topPaneStyle}>
            {activeTab === 'live'
              ? liveViewNode
              : activeTab === 'approvals'
                ? approvalsNode
                : activeTab === 'hub'
                  ? hubNode
                  : dashboardNode ?? chatNode}
          </div>

          {/* Physical hinge gap */}
          {creaseHeight > 0 && (
            <div
              aria-hidden="true"
              className="shrink-0 cc-fold-crease-h"
              style={{ height: `${creaseHeight}px` }}
            />
          )}

          {/* Bottom half below the horizontal hinge */}
          <div
            className="flex-1 min-h-0 flex flex-col overflow-hidden border-t"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            {activeTab === 'live' ? (
              <div
                ref={setHostEl}
                data-tabletop-controls-host="true"
                className="flex-1 min-h-0 flex flex-col overflow-y-auto"
              />
            ) : (
              <div className="flex-1 min-h-0 flex flex-col overflow-y-auto">
                {tabletopChatCompanionNode ?? (
                  <div className="p-3 space-y-2">
                    <div
                      className="text-[11px] font-semibold uppercase tracking-[0.06em]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Tabletop Controls
                    </div>
                    <div className="text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                      Switch to <strong>Live View</strong> for the angled screen + Virtual Trackpad deck.
                    </div>
                    {activeTab === 'chats' && approvalsNode}
                  </div>
                )}
              </div>
            )}
            <MobileBottomNav
              activeTab={activeTab}
              onSelectTab={onSelectTab}
              pendingApprovalsCount={pendingApprovalsCount}
              runningJobsCount={runningJobsCount}
              hasTakeoverAlert={hasTakeoverAlert}
            />
          </div>
        </div>
        {rosterOverlayDrawer}
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Posture 2: Unfolded Flat / Book Dual-Pane Mode (Vertical Crease)
  // ---------------------------------------------------------------------------
  if (sizeClass === 'medium' || sizeClass === 'expanded') {
    const showInlineRoster = allowInlineRoster && desktopRosterInline;
    const hasVerticalHinge = rightPaneOpen && posture === 'book' && hingeRect.x > 0;
    const leftPaneStyle = !rightPaneOpen
      ? { flex: 1, minWidth: 0 }
      : hasVerticalHinge
        ? { width: `${hingeRect.x}px`, flexShrink: 0 }
        : { width: '54%', minWidth: '320px', flexShrink: 0 };
    const creaseWidth = hasVerticalHinge ? Math.max(0, hingeRect.width) : 0;

    return (
      <div
        className="app-shell"
        onTouchStart={!allowInlineRoster ? handleTouchStart : undefined}
        onTouchEnd={!allowInlineRoster ? handleTouchEnd : undefined}
      >
        {compactTopBar(true)}
        <div className="flex-1 min-h-0 flex overflow-hidden cc-safe-x cc-safe-bottom">
          {/* Optional collapsible inline roster on wide expanded displays only */}
          {showInlineRoster && (
            <div
              className="w-[248px] shrink-0 border-r flex flex-col min-h-0 overflow-hidden"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              {rosterNode}
            </div>
          )}

          {/* Left Pane: Chat / Dashboard */}
          <div
            className="min-h-0 min-w-0 flex flex-col overflow-hidden"
            style={
              showInlineRoster && hasVerticalHinge
                ? { width: `${Math.max(280, hingeRect.x - 248)}px`, flexShrink: 0 }
                : showInlineRoster && rightPaneOpen
                  ? { flex: 1, minWidth: '300px' }
                  : leftPaneStyle
            }
          >
            {dashboardNode ?? chatNode}
          </div>

          {rightPaneOpen && (
            <>
              {/* Physical vertical hinge gap */}
              {creaseWidth > 0 ? (
                <div
                  aria-hidden="true"
                  className="shrink-0 cc-fold-crease-v"
                  style={{ width: `${creaseWidth}px` }}
                />
              ) : (
                <div
                  aria-hidden="true"
                  className="w-[1px] shrink-0"
                  style={{ backgroundColor: 'var(--border-subtle)' }}
                />
              )}

              {/* Right Pane: Live View / Intel / Approvals / Hub */}
              <div
                className="flex-1 min-h-0 min-w-0 flex flex-col overflow-hidden"
                style={{ backgroundColor: 'var(--bg-base)' }}
              >
                {rightPaneView === 'approvals'
                  ? approvalsNode
                  : rightPaneView === 'hub'
                    ? hubNode
                    : intelPaneNode}
              </div>
            </>
          )}
        </div>
        {!allowInlineRoster && rosterOverlayDrawer}
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Posture 3: Compact Phone Single-Column Mode
  // ---------------------------------------------------------------------------
  return (
    <div
      className="app-shell"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      {compactTopBar(false)}
      <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {activeTab === 'chats' && (dashboardNode ?? chatNode)}
        {activeTab === 'live' && liveViewNode}
        {activeTab === 'approvals' && approvalsNode}
        {activeTab === 'hub' && hubNode}
      </main>
      <MobileBottomNav
        activeTab={activeTab}
        onSelectTab={onSelectTab}
        pendingApprovalsCount={pendingApprovalsCount}
        runningJobsCount={runningJobsCount}
        hasTakeoverAlert={hasTakeoverAlert}
      />
      {rosterOverlayDrawer}
    </div>
  );
}
