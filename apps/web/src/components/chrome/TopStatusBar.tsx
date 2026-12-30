import { memo, useEffect, useRef, useState } from 'react';
import type { AgentRecord, ApprovalRecord, JobRecord, ProviderTelemetry, ResolveApprovalInput, ThemeMode } from '@command-center/shared';
import {
  Activity,
  Contrast,
  Cpu,
  Download,
  Moon,
  OctagonX,
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  Search,
  Server,
  Settings,
  ShieldAlert,
  Square,
  Sun,
} from 'lucide-react';
import { ApprovalCard } from '../console/ApprovalCard.js';
import { AppLogoIcon } from '../icons/BrandIcons.js';
import { Tooltip } from '../ui/Tooltip.js';
import type { DesktopUpdateState } from '../../types/desktop.js';

export interface ActiveContextInfo {
  kind: 'agent' | 'room' | 'dashboard';
  title: string;
  status?: 'idle' | 'executing' | 'awaiting_auth' | 'offline';
  modelLabel?: string | null;
}

interface TopStatusBarProps {
  connected: boolean;
  activeContext?: ActiveContextInfo | null;
  onlineAgents: number;
  totalAgents: number;
  runningJobs: number;
  activeJobs?: JobRecord[];
  recentJobs?: JobRecord[];
  onJumpToAgent?: (agentId: string) => void;
  onCancelJob?: (jobId: string) => void;
  outdatedCliCount?: number;
  pendingApprovals: number;
  pendingApprovalItems?: ApprovalRecord[];
  agents?: AgentRecord[];
  onResolveApproval?: (approvalId: string, input: ResolveApprovalInput) => Promise<void>;
  onOpenStandingApprovals?: () => void;
  scheduledRoutines: number;
  providers: ProviderTelemetry[];
  themeMode: ThemeMode;
  localModelsPaused?: boolean;
  onToggleLocalModelsPaused?: (paused: boolean) => void;
  onCycleTheme: () => void;
  onOpenCommandPalette?: () => void;
  onOpenSettings?: () => void;
  onOpenProviders: () => void;
  onOpenLocalGpuSettings?: () => void;
  onOpenLocalServers?: () => void;
  onOpenMcpHub: () => void;
  onOpenApprovals: () => void;
  onOpenAutomation: () => void;
  onOpenVault: () => void;
  onOpenTables: () => void;
  onOpenDashboards: () => void;
  onOpenTelemetry: () => void;
  onOpenFeedback: () => void;
  openFeedbackCount?: number;
  onToggleRoster: () => void;
  onToggleIntel: () => void;
  onStopAll?: () => void;
  intelOpen: boolean;
  appVersion?: string;
  onOpenChangelog?: () => void;
  updateState?: DesktopUpdateState | null;
  onInstallUpdate?: () => void;
}

const THEME_LABELS: Record<ThemeMode, string> = {
  dark: 'Theme: Dark',
  light: 'Theme: Light',
  'high-contrast': 'Theme: High Contrast',
};

function ThemeIcon({ mode }: { mode: ThemeMode }) {
  if (mode === 'light') return <Sun className="w-3.5 h-3.5" />;
  if (mode === 'high-contrast') return <Contrast className="w-3.5 h-3.5" />;
  return <Moon className="w-3.5 h-3.5" />;
}

export const TopStatusBar = memo(function TopStatusBar({
  connected,
  activeContext,
  onlineAgents,
  totalAgents,
  runningJobs,
  activeJobs = [],
  recentJobs = [],
  onJumpToAgent,
  onCancelJob,
  outdatedCliCount = 0,
  pendingApprovals,
  pendingApprovalItems = [],
  agents = [],
  onResolveApproval,
  onOpenStandingApprovals,
  providers,
  themeMode,
  localModelsPaused = false,
  onToggleLocalModelsPaused,
  onCycleTheme,
  onOpenCommandPalette,
  onOpenSettings,
  onOpenProviders,
  onOpenLocalGpuSettings,
  onOpenLocalServers,
  onOpenApprovals,
  onToggleRoster,
  onToggleIntel,
  onStopAll,
  intelOpen,
  appVersion,
  onOpenChangelog,
  updateState,
  onInstallUpdate,
}: TopStatusBarProps) {
  const [gpuPopoverOpen, setGpuPopoverOpen] = useState(false);
  const [gpuPopoverPos, setGpuPopoverPos] = useState<{ top: number; left: number } | null>(null);
  const gpuBtnRef = useRef<HTMLButtonElement | null>(null);
  const gpuPopoverRef = useRef<HTMLDivElement | null>(null);

  const [authPopoverOpen, setAuthPopoverOpen] = useState(false);
  const [authPopoverPos, setAuthPopoverPos] = useState<{ top: number; left: number } | null>(null);
  const authBtnRef = useRef<HTMLButtonElement | null>(null);
  const authPopoverRef = useRef<HTMLDivElement | null>(null);

  const [opsPopoverOpen, setOpsPopoverOpen] = useState(false);
  const [opsPopoverPos, setOpsPopoverPos] = useState<{ top: number; left: number } | null>(null);
  const [showRecentOps, setShowRecentOps] = useState(false);
  const opsBtnRef = useRef<HTMLButtonElement | null>(null);
  const opsPopoverRef = useRef<HTMLDivElement | null>(null);
  const [unseenChangelog, setUnseenChangelog] = useState(false);

  useEffect(() => {
    const ver = appVersion || '0.16.1';
    try {
      const lastSeen = localStorage.getItem('cc_last_seen_changelog_version');
      setUnseenChangelog(lastSeen !== ver);
    } catch {
      setUnseenChangelog(false);
    }
  }, [appVersion]);

  const hasRateLimitedProvider = providers.some((p) => p.enabled && p.healthStatus === 'rate_limited');
  const localProviders = providers.filter((p) => p.isLocal && p.enabled);
  const allLocalProviders = providers.filter((p) => p.isLocal);
  const activeSlots = localProviders.reduce((sum, p) => sum + p.activeSlots, 0);
  const maxSlots = localProviders.reduce((sum, p) => sum + p.maxSlots, 0);
  const queued = localProviders.reduce((sum, p) => sum + p.queuedRequests, 0);
  const slotSegments = Math.min(Math.max(maxSlots, 1), 8);
  const filledSegments = maxSlots > 0 ? Math.round((activeSlots / maxSlots) * slotSegments) : 0;

  useEffect(() => {
    if (!gpuPopoverOpen) return;
    const updatePos = () => {
      const rect = gpuBtnRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = 320;
      setGpuPopoverPos({
        top: rect.bottom + 8,
        left: Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12)),
      });
    };
    updatePos();
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (gpuPopoverRef.current?.contains(target) || gpuBtnRef.current?.contains(target)) return;
      setGpuPopoverOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setGpuPopoverOpen(false);
    };
    window.addEventListener('resize', updatePos);
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', updatePos);
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [gpuPopoverOpen]);

  useEffect(() => {
    if (!authPopoverOpen) return;
    const updatePos = () => {
      const rect = authBtnRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = 380;
      setAuthPopoverPos({
        top: rect.bottom + 8,
        left: Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12)),
      });
    };
    updatePos();
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (authPopoverRef.current?.contains(target) || authBtnRef.current?.contains(target)) return;
      setAuthPopoverOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAuthPopoverOpen(false);
    };
    window.addEventListener('resize', updatePos);
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', updatePos);
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [authPopoverOpen]);

  useEffect(() => {
    if (!opsPopoverOpen) return;
    const updatePos = () => {
      const rect = opsBtnRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = 360;
      setOpsPopoverPos({
        top: rect.bottom + 8,
        left: Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12)),
      });
    };
    updatePos();
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (opsPopoverRef.current?.contains(target) || opsBtnRef.current?.contains(target)) return;
      setOpsPopoverOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpsPopoverOpen(false);
    };
    window.addEventListener('resize', updatePos);
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', updatePos);
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [opsPopoverOpen]);

  const contextStatusDotClass =
    activeContext?.status === 'executing'
      ? 'pip-executing'
      : activeContext?.status === 'awaiting_auth'
        ? 'pip-awaiting'
        : activeContext?.status === 'offline'
          ? 'pip-offline'
          : 'pip-idle';

  return (
    <header
      className="h-[46px] shrink-0 flex items-center justify-between gap-3 px-3 md:px-4 border-b select-none z-20"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      {/* Left: Brand + Active Context Breadcrumb */}
      <div className="flex items-center gap-2 min-w-0 shrink-0 max-w-[42vw]">
        <button
          type="button"
          onClick={onToggleRoster}
          className="md:hidden w-7 h-7 flex items-center justify-center rounded-md border cursor-pointer cc-hover-surface"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          aria-label="Toggle roster sidebar"
        >
          <PanelLeft className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-2 shrink-0">
          <AppLogoIcon className="w-6 h-6 rounded-md overflow-hidden object-contain shrink-0" />
          <span
            className="font-display text-[13px] font-semibold tracking-[-0.015em] whitespace-nowrap hidden sm:inline"
            style={{ color: 'var(--text-primary)' }}
          >
            Command Center
          </span>
          <button
            type="button"
            onClick={() => {
              setUnseenChangelog(false);
              onOpenChangelog?.();
            }}
            aria-label="Open changelog"
            title={unseenChangelog ? 'What’s New in Command Center' : 'View Changelog & Updates'}
            className="relative px-1.5 py-0.5 rounded-md border font-mono-tech text-[10px] tabular-nums cursor-pointer cc-hover-surface whitespace-nowrap hidden sm:inline-flex items-center gap-1"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: unseenChangelog ? 'var(--accent-primary)' : 'var(--border-subtle)',
              color: unseenChangelog ? 'var(--accent-primary)' : 'var(--text-muted)',
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                backgroundColor: connected ? 'var(--status-success)' : 'var(--status-danger)',
              }}
              title={connected ? 'Local daemon online' : 'Reconnecting to local daemon'}
            />
            v{appVersion || '0.16.1'}
            {unseenChangelog && (
              <span
                data-testid="changelog-whats-new-dot"
                title="What's New"
                className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: 'var(--accent-primary)' }}
              />
            )}
          </button>
        </div>

        {activeContext && (
          <div className="hidden md:flex items-center gap-2 min-w-0">
            <span className="h-3.5 w-px shrink-0" style={{ backgroundColor: 'var(--border-default)' }} />
            <div className="flex items-center gap-1.5 min-w-0">
              {activeContext.kind === 'agent' && (
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${contextStatusDotClass}`} />
              )}
              <span
                className="text-[12.5px] font-medium truncate max-w-[180px]"
                style={{ color: 'var(--text-primary)' }}
                title={activeContext.title}
              >
                {activeContext.kind === 'room' ? `# ${activeContext.title}` : activeContext.title}
              </span>
              {activeContext.modelLabel && (
                <span
                  className="hidden xl:inline-flex px-1.5 py-0.5 rounded-md border font-mono-tech text-[10px] truncate max-w-[170px]"
                  style={{
                    backgroundColor: 'var(--bg-panel)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-muted)',
                  }}
                  title={activeContext.modelLabel}
                >
                  {activeContext.modelLabel}
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Center: Raycast-style Command Palette Trigger */}
      <div className="flex-1 flex justify-center min-w-0 max-w-md">
        <button
          type="button"
          data-testid="command-palette-trigger"
          onClick={onOpenCommandPalette}
          aria-label="Open command palette"
          className="w-full max-w-[320px] h-[30px] px-2.5 rounded-lg border flex items-center justify-between gap-2 text-[12px] cursor-pointer cc-hover-surface"
          style={{
            backgroundColor: 'var(--bg-input)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-muted)',
            boxShadow: 'var(--highlight-top)',
          }}
        >
          <span className="inline-flex items-center gap-2 min-w-0 truncate">
            <Search className="w-3.5 h-3.5 shrink-0 opacity-75" />
            <span className="truncate">Search or jump…</span>
          </span>
          <kbd
            className="hidden sm:inline-flex px-1.5 py-0.5 rounded text-[9.5px] font-mono-tech border leading-none shrink-0"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            Ctrl K
          </kbd>
        </button>
      </div>

      {/* Right: Quiet Utility Cluster */}
      <div className="flex items-center gap-1 shrink-0">
        {updateState?.status === 'available' && (
          <button
            type="button"
            onClick={onInstallUpdate}
            className="h-7 inline-flex items-center gap-1.5 px-2 rounded-md border text-[11px] font-medium cursor-pointer hover:brightness-110 whitespace-nowrap"
            style={{
              backgroundColor: 'var(--status-success-bg)',
              borderColor: 'rgba(16, 185, 129, 0.35)',
              color: 'var(--status-success)',
            }}
            title={`Install build ${updateState.availableBuildId ?? ''} and restart`}
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden lg:inline">
              {updateState.availableVersion ? `Update v${updateState.availableVersion}` : 'Update Ready'}
            </span>
          </button>
        )}

        {updateState?.status === 'installing' && (
          <span
            className="h-7 inline-flex items-center px-2 rounded-md border text-[11px] font-medium opacity-80"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            Updating…
          </span>
        )}

        {onStopAll && runningJobs > 0 && (
          <button
            type="button"
            data-testid="stop-all-btn"
            onClick={onStopAll}
            className="h-7 inline-flex items-center gap-1.5 px-2.5 rounded-md border text-[11px] font-semibold cursor-pointer hover:brightness-115 whitespace-nowrap"
            style={{
              backgroundColor: 'var(--status-danger-bg)',
              borderColor: 'rgba(244, 63, 94, 0.45)',
              color: 'var(--status-danger-text)',
            }}
            title="Emergency Stop All — halt active agents, browser actions, and terminal commands"
          >
            <OctagonX className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Stop all</span>
          </button>
        )}

        {/* Active Operations (OPS) Popover */}
        <button
          ref={opsBtnRef}
          type="button"
          data-testid="top-ops-pill"
          aria-expanded={opsPopoverOpen}
          aria-label={`Active operations: ${runningJobs}`}
          onClick={() => {
            setGpuPopoverOpen(false);
            setAuthPopoverOpen(false);
            setOpsPopoverOpen((v) => !v);
          }}
          className="h-7 inline-flex items-center gap-1.5 px-2 rounded-md border text-[11.5px] font-medium tabular-nums cursor-pointer cc-hover-surface"
          style={{
            backgroundColor: opsPopoverOpen
              ? 'var(--accent-bg)'
              : runningJobs > 0
                ? 'var(--status-success-bg)'
                : 'transparent',
            borderColor: opsPopoverOpen
              ? 'var(--border-focus)'
              : runningJobs > 0
                ? 'rgba(16, 185, 129, 0.28)'
                : 'var(--border-subtle)',
            color: runningJobs > 0 ? 'var(--status-success)' : 'var(--text-secondary)',
          }}
          title="Active agents & running operations"
        >
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${runningJobs > 0 ? 'pip-executing' : 'pip-idle'}`} />
          <span className="hidden xl:inline text-[11px]">Runs</span>
          <span>{runningJobs}</span>
        </button>

        {opsPopoverOpen && opsPopoverPos && (
          <div
            ref={opsPopoverRef}
            role="dialog"
            aria-label="Active Agents"
            data-testid="ops-active-agents-popover"
            className="fixed z-50 w-[360px] max-w-[92vw] p-3.5 border panel-radius space-y-2.5 cc-modal-in"
            style={{
              top: opsPopoverPos.top,
              left: opsPopoverPos.left,
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-default)',
              boxShadow: 'var(--shadow-popover)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                <span className="text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Active Agents ({activeJobs.length})
                </span>
              </div>
              <span className="text-[10.5px] font-mono-tech tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {onlineAgents}/{totalAgents} online
              </span>
            </div>

            <div className="max-h-60 overflow-y-auto space-y-1.5">
              {activeJobs.length === 0 ? (
                <div
                  className="p-3 rounded-lg border text-[12px] text-center"
                  style={{
                    backgroundColor: 'var(--bg-panel)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-muted)',
                  }}
                >
                  All quiet — no agents are currently running.
                </div>
              ) : (
                activeJobs.map((job) => {
                  const ag = agents.find((a) => a.id === job.agentId);
                  return (
                    <div
                      key={job.id}
                      className="p-2.5 rounded-lg border flex items-center justify-between gap-2"
                      style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setOpsPopoverOpen(false);
                          onJumpToAgent?.(job.agentId);
                        }}
                        className="min-w-0 flex-1 text-left cursor-pointer hover:opacity-85"
                      >
                        <div className="text-[12.5px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                          {ag?.name ?? job.agentId}
                        </div>
                        <div className="text-[11px] font-mono-tech tabular-nums truncate" style={{ color: 'var(--text-muted)' }}>
                          {job.status.replace('_', ' ')} · {job.modelUsed || job.providerId || 'default'} · {job.stepCount} step{job.stepCount === 1 ? '' : 's'}
                        </div>
                      </button>
                      {onCancelJob && (
                        <button
                          type="button"
                          onClick={() => onCancelJob(job.id)}
                          className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium cursor-pointer hover:brightness-110"
                          style={{
                            borderColor: 'rgba(244, 63, 94, 0.35)',
                            backgroundColor: 'var(--status-danger-bg)',
                            color: 'var(--status-danger-text)',
                          }}
                        >
                          <Square className="w-2.5 h-2.5 fill-current" />
                          Stop
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {recentJobs.length > 0 && (
              <div className="pt-2 border-t space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                <button
                  type="button"
                  onClick={() => setShowRecentOps((v) => !v)}
                  className="w-full text-left text-[11px] font-medium cursor-pointer hover:opacity-85"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {showRecentOps ? '▾' : '▸'} Recent runs ({Math.min(5, recentJobs.length)})
                </button>
                {showRecentOps && (
                  <div className="space-y-1 max-h-36 overflow-y-auto">
                    {recentJobs.slice(0, 5).map((job) => {
                      const ag = agents.find((a) => a.id === job.agentId);
                      return (
                        <button
                          key={job.id}
                          type="button"
                          onClick={() => {
                            setOpsPopoverOpen(false);
                            onJumpToAgent?.(job.agentId);
                          }}
                          className="w-full px-2.5 py-1.5 rounded-md border flex items-center justify-between gap-2 text-left cursor-pointer cc-hover-surface"
                          style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
                        >
                          <span className="truncate text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                            {ag?.name ?? job.agentId}
                          </span>
                          <span
                            className="text-[10.5px] font-mono-tech uppercase shrink-0"
                            style={{ color: job.status === 'failed' ? 'var(--status-danger-text)' : 'var(--text-muted)' }}
                          >
                            {job.status}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Pending Approvals Popover */}
        <button
          ref={authBtnRef}
          type="button"
          aria-expanded={authPopoverOpen}
          aria-label={`Pending approvals: ${pendingApprovals}`}
          onClick={() => {
            setGpuPopoverOpen(false);
            setOpsPopoverOpen(false);
            setAuthPopoverOpen((v) => !v);
          }}
          className="relative h-7 inline-flex items-center gap-1 px-2 rounded-md border text-[11.5px] font-medium tabular-nums cursor-pointer cc-hover-surface"
          style={{
            backgroundColor: authPopoverOpen
              ? 'var(--accent-bg)'
              : pendingApprovals > 0
                ? 'var(--status-warning-bg)'
                : 'transparent',
            borderColor: authPopoverOpen
              ? 'var(--border-focus)'
              : pendingApprovals > 0
                ? 'var(--status-warning-border)'
                : 'var(--border-subtle)',
            color: pendingApprovals > 0 ? 'var(--status-warning-text)' : 'var(--text-secondary)',
          }}
          title="Pending approvals"
        >
          <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
          {pendingApprovals > 0 && <span>{pendingApprovals}</span>}
        </button>

        {authPopoverOpen && authPopoverPos && (
          <div
            ref={authPopoverRef}
            role="dialog"
            aria-label="Pending Approvals"
            data-testid="auth-approvals-popover"
            className="fixed z-50 w-[380px] max-w-[92vw] p-3.5 border panel-radius space-y-2.5 cc-modal-in"
            style={{
              top: authPopoverPos.top,
              left: authPopoverPos.left,
              backgroundColor: 'var(--bg-elevated)',
              borderColor: pendingApprovalItems.length > 0 ? 'var(--status-warning-border)' : 'var(--border-default)',
              boxShadow: 'var(--shadow-popover)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className="text-[12.5px] font-semibold"
                style={{ color: pendingApprovalItems.length > 0 ? 'var(--status-warning-text)' : 'var(--text-primary)' }}
              >
                Pending Approvals ({pendingApprovalItems.length})
              </span>
              <span
                className="px-1.5 py-0.5 rounded-full text-[10px] font-medium border"
                style={{
                  color: pendingApprovalItems.length > 0 ? 'var(--status-warning-text)' : 'var(--status-success)',
                  backgroundColor: pendingApprovalItems.length > 0 ? 'var(--status-warning-bg)' : 'var(--status-success-bg)',
                  borderColor: pendingApprovalItems.length > 0 ? 'var(--status-warning-border)' : 'rgba(16,185,129,0.28)',
                }}
              >
                {pendingApprovalItems.length > 0 ? 'Action needed' : 'Clear'}
              </span>
            </div>

            <div className="max-h-72 overflow-y-auto space-y-2">
              {pendingApprovalItems.length === 0 ? (
                <div
                  className="p-3 rounded-lg border text-[12px] text-center"
                  style={{
                    backgroundColor: 'var(--bg-panel)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-muted)',
                  }}
                >
                  No pending approvals — all actions are clear.
                </div>
              ) : (
                pendingApprovalItems.map((ap) => (
                  <ApprovalCard
                    key={ap.id}
                    approval={ap}
                    agentName={agents.find((a) => a.id === ap.agentId)?.name}
                    compact
                    onResolve={onResolveApproval ?? (async () => {})}
                  />
                ))
              )}
            </div>

            <div className="grid grid-cols-2 gap-1.5 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <button
                type="button"
                onClick={() => {
                  setAuthPopoverOpen(false);
                  onOpenStandingApprovals?.();
                }}
                className="py-1.5 px-2 rounded-md border text-[11px] font-medium cursor-pointer cc-hover-surface"
                style={{
                  backgroundColor: 'var(--accent-bg)',
                  borderColor: 'var(--border-focus)',
                  color: 'var(--accent-primary)',
                }}
              >
                Standing Approvals
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthPopoverOpen(false);
                  onOpenApprovals();
                }}
                className="py-1.5 px-2 rounded-md border text-[11px] font-medium cursor-pointer cc-hover-surface"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                Open Ops Drawer
              </button>
            </div>
          </div>
        )}

        {/* GPU / Gaming Mode Quick Toggle Popover */}
        <button
          ref={gpuBtnRef}
          type="button"
          aria-expanded={gpuPopoverOpen}
          aria-label="Local GPU slots"
          onClick={() => {
            setOpsPopoverOpen(false);
            setAuthPopoverOpen(false);
            setGpuPopoverOpen((v) => !v);
          }}
          className="relative w-7 h-7 hidden sm:inline-flex items-center justify-center rounded-md border cursor-pointer cc-hover-surface"
          style={{
            backgroundColor: gpuPopoverOpen
              ? 'var(--accent-bg)'
              : localModelsPaused
                ? 'var(--status-danger-bg)'
                : 'transparent',
            borderColor: gpuPopoverOpen
              ? 'var(--border-focus)'
              : localModelsPaused
                ? 'rgba(244, 63, 94, 0.35)'
                : 'transparent',
            color: localModelsPaused
              ? 'var(--status-danger-text)'
              : activeSlots > 0
                ? 'var(--status-success)'
                : 'var(--text-secondary)',
          }}
          title={localModelsPaused ? 'Local GPU Paused (Gaming Mode)' : `Local GPU Slots (${activeSlots}/${maxSlots || 0})`}
        >
          <Cpu className="w-3.5 h-3.5" />
          {(activeSlots > 0 || queued > 0 || localModelsPaused) && (
            <span
              className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full"
              style={{
                backgroundColor: localModelsPaused ? 'var(--status-danger)' : 'var(--status-success)',
              }}
            />
          )}
        </button>

        {gpuPopoverOpen && gpuPopoverPos && (
          <div
            ref={gpuPopoverRef}
            role="dialog"
            aria-label="Local GPU & Compute Slots"
            className="fixed z-50 w-80 p-3.5 border panel-radius space-y-2.5 cc-modal-in"
            style={{
              top: gpuPopoverPos.top,
              left: gpuPopoverPos.left,
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-default)',
              boxShadow: 'var(--shadow-popover)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                Local GPU &amp; Compute
              </span>
              <span
                className="px-1.5 py-0.5 rounded-full border text-[10px] font-medium"
                style={{
                  color: localModelsPaused
                    ? 'var(--status-danger-text)'
                    : allLocalProviders.length === 0
                      ? 'var(--text-muted)'
                      : 'var(--status-success)',
                  backgroundColor: localModelsPaused
                    ? 'var(--status-danger-bg)'
                    : allLocalProviders.length === 0
                      ? 'var(--bg-panel)'
                      : 'var(--status-success-bg)',
                  borderColor: localModelsPaused
                    ? 'rgba(244,63,94,0.3)'
                    : allLocalProviders.length === 0
                      ? 'var(--border-subtle)'
                      : 'rgba(16,185,129,0.28)',
                }}
              >
                {localModelsPaused ? 'Paused' : allLocalProviders.length === 0 ? 'None' : 'Active'}
              </span>
            </div>

            <div
              className="p-2.5 rounded-lg border space-y-1.5"
              style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between text-[11px] tabular-nums">
                <span style={{ color: 'var(--text-muted)' }}>Slot occupancy</span>
                <span style={{ color: 'var(--text-primary)' }}>
                  {activeSlots}/{maxSlots || 0} active{queued > 0 ? ` · ${queued} queued` : ''}
                </span>
              </div>
              <div className="flex items-center gap-1" aria-hidden="true">
                {Array.from({ length: slotSegments }).map((_, i) => (
                  <span
                    key={i}
                    className="h-1.5 flex-1 rounded-full"
                    style={{
                      backgroundColor: localModelsPaused
                        ? 'rgba(244,63,94,0.25)'
                        : i < filledSegments
                          ? 'var(--status-success)'
                          : 'var(--border-default)',
                    }}
                  />
                ))}
              </div>
            </div>

            <div className="space-y-1.5 max-h-40 overflow-y-auto">
              {allLocalProviders.length === 0 ? (
                <div
                  className="p-2.5 rounded-lg border text-[11.5px]"
                  style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                >
                  No local servers configured yet (Ollama, llama-server, LM Studio, or vLLM).
                </div>
              ) : (
                allLocalProviders.map((lp) => (
                  <div
                    key={lp.id}
                    className="p-2 rounded-lg border flex items-center justify-between gap-2"
                    style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="min-w-0">
                      <div className="text-[12px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                        {lp.name}
                      </div>
                      <div className="text-[10.5px] font-mono-tech tabular-nums" style={{ color: 'var(--text-muted)' }}>
                        {lp.activeSlots}/{lp.maxSlots} slots
                        {lp.queuedRequests > 0 ? ` · ${lp.queuedRequests}q` : ''}
                        {lp.lastLatencyMs !== null ? ` · ${lp.lastLatencyMs}ms` : ''}
                      </div>
                    </div>
                    <span
                      className="text-[10px] font-mono-tech uppercase shrink-0"
                      style={{
                        color: !lp.enabled
                          ? 'var(--text-muted)'
                          : lp.healthStatus === 'healthy'
                            ? 'var(--status-success)'
                            : 'var(--status-danger-text)',
                      }}
                    >
                      {!lp.enabled ? 'off' : lp.healthStatus}
                    </span>
                  </div>
                ))
              )}
            </div>

            {onToggleLocalModelsPaused && (
              <button
                type="button"
                onClick={() => onToggleLocalModelsPaused(!localModelsPaused)}
                className="w-full py-1.5 px-2.5 rounded-md border inline-flex items-center justify-center gap-1.5 text-[11.5px] font-medium cursor-pointer hover:brightness-110"
                style={{
                  backgroundColor: localModelsPaused ? 'var(--status-success-bg)' : 'var(--status-danger-bg)',
                  borderColor: localModelsPaused ? 'rgba(16,185,129,0.32)' : 'rgba(244,63,94,0.32)',
                  color: localModelsPaused ? 'var(--status-success)' : 'var(--status-danger-text)',
                }}
              >
                {localModelsPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                {localModelsPaused ? 'Resume local GPU' : 'Pause local GPU (Gaming)'}
              </button>
            )}

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setGpuPopoverOpen(false);
                  if (onOpenLocalGpuSettings) onOpenLocalGpuSettings();
                  else onOpenProviders();
                }}
                className="py-1.5 px-2 rounded-md border inline-flex items-center justify-center gap-1 text-[11px] font-medium cursor-pointer cc-hover-surface"
                style={{
                  backgroundColor: 'var(--accent-bg)',
                  borderColor: 'var(--border-focus)',
                  color: 'var(--accent-primary)',
                }}
              >
                <Settings className="w-3 h-3" />
                GPU Settings
              </button>
              <button
                type="button"
                onClick={() => {
                  setGpuPopoverOpen(false);
                  if (onOpenLocalServers) onOpenLocalServers();
                  else onOpenProviders();
                }}
                className="py-1.5 px-2 rounded-md border inline-flex items-center justify-center gap-1 text-[11px] font-medium cursor-pointer cc-hover-surface"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                <Server className="w-3 h-3" />
                Local Servers
              </button>
            </div>
          </div>
        )}

        <span className="h-4 w-px mx-0.5 hidden sm:inline-block" style={{ backgroundColor: 'var(--border-subtle)' }} />

        <Tooltip label="Providers" >
          <button
            type="button"
            onClick={onOpenProviders}
            aria-label="Open model providers"
            className="relative w-7 h-7 hidden sm:inline-flex items-center justify-center rounded-md cursor-pointer cc-hover-surface"
            style={{ color: hasRateLimitedProvider ? 'var(--status-danger)' : 'var(--text-secondary)' }}
          >
            <Server className="w-3.5 h-3.5" />
            {(hasRateLimitedProvider || outdatedCliCount > 0) && (
              <span
                data-testid="providers-status-dot"
                className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: hasRateLimitedProvider ? 'var(--status-danger)' : 'var(--status-warning)' }}
              />
            )}
          </button>
        </Tooltip>

        <Tooltip label={THEME_LABELS[themeMode]}>
          <button
            type="button"
            onClick={onCycleTheme}
            aria-label="Cycle color theme"
            className="w-7 h-7 inline-flex items-center justify-center rounded-md cursor-pointer cc-hover-surface"
            style={{ color: 'var(--text-secondary)' }}
          >
            <ThemeIcon mode={themeMode} />
          </button>
        </Tooltip>

        {onOpenSettings && (
          <Tooltip label="Settings" shortcut="Ctrl+,">
            <button
              type="button"
              onClick={onOpenSettings}
              aria-label="Open settings"
              className="w-7 h-7 hidden sm:inline-flex items-center justify-center rounded-md cursor-pointer cc-hover-surface"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Settings className="w-3.5 h-3.5" />
            </button>
          </Tooltip>
        )}

        <Tooltip label={intelOpen ? 'Hide Inspector' : 'Show Inspector'}>
          <button
            type="button"
            onClick={onToggleIntel}
            aria-label="Toggle workspace inspector"
            className="w-7 h-7 inline-flex items-center justify-center rounded-md border cursor-pointer cc-hover-surface"
            style={{
              backgroundColor: intelOpen ? 'var(--accent-bg)' : 'transparent',
              borderColor: intelOpen ? 'color-mix(in srgb, var(--accent-primary) 30%, transparent)' : 'transparent',
              color: intelOpen ? 'var(--accent-primary)' : 'var(--text-secondary)',
            }}
          >
            <PanelRight className="w-3.5 h-3.5" />
          </button>
        </Tooltip>
      </div>
    </header>
  );
});
