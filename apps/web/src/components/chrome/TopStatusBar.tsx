import { useEffect, useRef, useState } from 'react';
import type { AgentRecord, ApprovalRecord, JobRecord, ProviderTelemetry, ResolveApprovalInput, ThemeMode } from '@command-center/shared';
import { Activity, BarChart3, Bug, Cpu, Download, Eye, FolderOpen, KeyRound, LayoutDashboard, OctagonX, PanelLeft, PanelRight, Pause, Play, Plug, Server, Settings, ShieldAlert, Square, Clock, Table2 } from 'lucide-react';
import { ApprovalCard } from '../console/ApprovalCard.js';
import { AppLogoIcon } from '../icons/BrandIcons.js';
import type { DesktopUpdateState } from '../../types/desktop.js';

interface TopStatusBarProps {
  connected: boolean;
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
  dark: 'DARK',
  light: 'LIGHT',
  'high-contrast': 'HI-CON',
};

export function TopStatusBar({
  connected,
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
  scheduledRoutines,
  providers,
  themeMode,
  localModelsPaused = false,
  onToggleLocalModelsPaused,
  onCycleTheme,
  onOpenProviders,
  onOpenLocalGpuSettings,
  onOpenLocalServers,
  onOpenMcpHub,
  onOpenApprovals,
  onOpenAutomation,
  onOpenVault,
  onOpenTables,
  onOpenDashboards,
  onOpenTelemetry,
  onOpenFeedback,
  openFeedbackCount = 0,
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
        top: rect.bottom + 6,
        left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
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
    useEffect(() => {
    if (!opsPopoverOpen) return;
    const updatePos = () => {
      const rect = opsBtnRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = 360;
      setOpsPopoverPos({
        top: rect.bottom + 6,
        left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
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
        top: rect.bottom + 6,
        left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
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
    useEffect(() => {
    if (!opsPopoverOpen) return;
    const updatePos = () => {
      const rect = opsBtnRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = 360;
      setOpsPopoverPos({
        top: rect.bottom + 6,
        left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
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
        top: rect.bottom + 6,
        left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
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

  return (
    <header
      className="h-13 shrink-0 flex items-center justify-between gap-2 px-3 md:px-4 border-b select-none z-20"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      {/* Left: Mobile roster button + Brand */}
      <div className="flex items-center gap-2.5 shrink-0">
        <button
          type="button"
          onClick={onToggleRoster}
          className="md:hidden p-1.5 rounded border hover:brightness-125 cursor-pointer"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}
          title="Toggle Roster"
        >
          <PanelLeft className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-2 shrink-0">
          <span style={{ color: 'var(--accent-primary)', filter: 'drop-shadow(0 0 6px var(--accent-bg))' }}>
            <AppLogoIcon className="w-6 h-6 shrink-0" />
          </span>
          <div className="flex flex-col leading-none shrink-0">
            <div className="flex items-center gap-1.5">
              <span
                className="font-display text-sm font-bold tracking-[0.12em] whitespace-nowrap"
                style={{ color: 'var(--accent-primary)' }}
              >
                COMMAND CENTER
              </span>
              <button
                type="button"
                onClick={onOpenChangelog}
                className="px-1.5 py-0.5 border control-radius font-mono-tech text-[9.5px] font-semibold tracking-wider cursor-pointer hover:brightness-115 whitespace-nowrap"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
                title="View Changelog & Update Status"
                aria-label="Open changelog"
              >
                v{appVersion || '0.6.0'}
              </button>
            </div>
            <span
              className="font-mono-tech text-[9.5px] tracking-[0.14em] hidden sm:inline whitespace-nowrap"
              style={{ color: connected ? 'var(--status-success-muted)' : 'var(--status-danger)' }}
            >
              {connected ? 'LOCAL // ONLINE' : 'DISCONNECTED // RECONNECTING'}
            </span>
          </div>
        </div>
      </div>

      {/* Center: Live Telemetry Strip */}
      <div className="hidden lg:flex items-center gap-1.5 font-mono-tech text-[10.5px] tracking-wider whitespace-nowrap min-w-0 flex-1 justify-center overflow-x-auto">
        <div
          className="flex items-center gap-1.5 px-2 py-1 border control-radius whitespace-nowrap shrink-0"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <Activity className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-success)' }} />
          <span style={{ color: 'var(--text-muted)' }}>AGENTS</span>
          <span style={{ color: 'var(--text-primary)' }}>
            {onlineAgents}/{totalAgents}
          </span>
        </div>

        <button
          ref={gpuBtnRef}
          type="button"
          onClick={() => setGpuPopoverOpen((v) => !v)}
          aria-expanded={gpuPopoverOpen}
          className="flex items-center gap-1.5 px-2 py-1 border control-radius cursor-pointer hover:brightness-110 whitespace-nowrap shrink-0"
          style={{
            backgroundColor: gpuPopoverOpen
              ? 'var(--accent-bg)'
              : localModelsPaused
                ? 'var(--status-danger-bg)'
                : 'var(--bg-elevated)',
            borderColor:
              gpuPopoverOpen || queued > 0
                ? 'var(--accent-primary)'
                : localModelsPaused
                  ? 'var(--status-danger)'
                  : 'var(--border-subtle)',
          }}
          title="Local GPU / Compute Slot Controls"
        >
          <Cpu
            className="w-3.5 h-3.5 shrink-0"
            style={{
              color: localModelsPaused
                ? 'var(--status-danger)'
                : activeSlots > 0
                  ? 'var(--status-success)'
                  : 'var(--accent-primary)',
            }}
          />
          <span style={{ color: localModelsPaused ? 'var(--status-danger-text)' : 'var(--text-muted)' }}>GPU</span>
          <span style={{ color: 'var(--text-primary)' }}>
            {localModelsPaused ? 'PAUSED' : `${activeSlots}/${maxSlots || 0}`}
          </span>
          {!localModelsPaused && (
            <span className="hidden xl:flex items-center gap-0.5" aria-hidden="true">
              {Array.from({ length: slotSegments }).map((_, i) => (
                <span
                  key={i}
                  className="w-1.5 h-2.5"
                  style={{
                    backgroundColor:
                      i < filledSegments ? 'var(--status-success)' : 'rgba(143,152,166,0.22)',
                  }}
                />
              ))}
            </span>
          )}
          {queued > 0 && !localModelsPaused && (
            <span className="px-1 text-[10px] rounded" style={{ backgroundColor: 'var(--accent-bg)', color: 'var(--accent-primary)' }}>
              +{queued}Q
            </span>
          )}
        </button>

        {gpuPopoverOpen && gpuPopoverPos && (
          <div
            ref={gpuPopoverRef}
            role="dialog"
            aria-label="Local GPU & Compute Slots"
            className="fixed z-50 w-80 p-3 border panel-radius shadow-xl space-y-2.5 font-mono-tech text-[10.5px] whitespace-normal"
            style={{
              top: gpuPopoverPos.top,
              left: gpuPopoverPos.left,
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                LOCAL GPU &amp; COMPUTE SLOTS
              </span>
              <span
                className="px-1.5 py-0.5 border text-[9px] font-semibold uppercase"
                style={{
                  color: localModelsPaused
                    ? 'var(--status-danger-text)'
                    : allLocalProviders.length === 0
                      ? 'var(--text-muted)'
                      : 'var(--status-success)',
                  backgroundColor: localModelsPaused
                    ? 'var(--status-danger-bg)'
                    : allLocalProviders.length === 0
                      ? 'var(--bg-elevated)'
                      : 'var(--status-success-bg)',
                  borderColor: localModelsPaused
                    ? 'var(--status-danger)'
                    : allLocalProviders.length === 0
                      ? 'var(--border-subtle)'
                      : 'var(--status-success-muted)',
                }}
              >
                {localModelsPaused ? 'PAUSED' : allLocalProviders.length === 0 ? 'NONE' : 'ACTIVE'}
              </span>
            </div>

            <div
              className="p-2 border control-radius space-y-1.5"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between text-[10px]">
                <span style={{ color: 'var(--text-muted)' }}>SLOT OCCUPANCY</span>
                <span style={{ color: 'var(--text-primary)' }}>
                  {activeSlots}/{maxSlots || 0} active{queued > 0 ? ` · ${queued} queued` : ''}
                </span>
              </div>
              <div className="flex items-center gap-1" aria-hidden="true">
                {Array.from({ length: slotSegments }).map((_, i) => (
                  <span
                    key={i}
                    className="h-2 flex-1"
                    style={{
                      backgroundColor: localModelsPaused
                        ? 'rgba(239,68,68,0.22)'
                        : i < filledSegments
                          ? 'var(--status-success)'
                          : 'rgba(143,152,166,0.2)',
                    }}
                  />
                ))}
              </div>
            </div>

            <div className="space-y-1.5 max-h-44 overflow-y-auto">
              {allLocalProviders.length === 0 ? (
                <div
                  className="p-2 border text-[10px] font-sans"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                >
                  No local GPU servers configured yet (Ollama, llama-server, LM Studio, or vLLM).
                </div>
              ) : (
                allLocalProviders.map((lp) => (
                  <div
                    key={lp.id}
                    className="p-2 border control-radius flex items-center justify-between gap-2"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="min-w-0">
                      <div className="font-sans text-[11px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                        {lp.name}
                      </div>
                      <div className="text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                        {lp.activeSlots}/{lp.maxSlots} slots
                        {lp.queuedRequests > 0 ? ` · ${lp.queuedRequests}q` : ''}
                        {lp.lastLatencyMs !== null ? ` · ${lp.lastLatencyMs}ms` : ''}
                      </div>
                    </div>
                    <span
                      className="text-[9px] uppercase shrink-0"
                      style={{
                        color: !lp.enabled
                          ? 'var(--text-muted)'
                          : lp.healthStatus === 'healthy'
                            ? 'var(--status-success)'
                            : 'var(--status-danger-text)',
                      }}
                    >
                      {!lp.enabled ? 'disabled' : lp.healthStatus}
                    </span>
                  </div>
                ))
              )}
            </div>

            {onToggleLocalModelsPaused && (
              <button
                type="button"
                onClick={() => onToggleLocalModelsPaused(!localModelsPaused)}
                className="w-full py-1.5 px-2.5 border control-radius inline-flex items-center justify-center gap-1.5 text-[10px] font-semibold cursor-pointer hover:brightness-110"
                style={{
                  backgroundColor: localModelsPaused ? 'var(--status-success-bg)' : 'var(--status-danger-bg)',
                  borderColor: localModelsPaused ? 'var(--status-success-muted)' : 'var(--status-danger)',
                  color: localModelsPaused ? 'var(--status-success)' : 'var(--status-danger-text)',
                }}
              >
                {localModelsPaused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                {localModelsPaused ? 'RESUME LOCAL GPU' : 'PAUSE LOCAL GPU (GAMING)'}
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
                className="py-1.5 px-2 border control-radius inline-flex items-center justify-center gap-1 text-[9.5px] font-semibold cursor-pointer hover:brightness-110"
                style={{
                  backgroundColor: 'var(--accent-bg)',
                  borderColor: 'var(--border-focus)',
                  color: 'var(--accent-primary)',
                }}
              >
                <Settings className="w-3 h-3" />
                GPU SETTINGS
              </button>
              <button
                type="button"
                onClick={() => {
                  setGpuPopoverOpen(false);
                  if (onOpenLocalServers) onOpenLocalServers();
                  else onOpenProviders();
                }}
                className="py-1.5 px-2 border control-radius inline-flex items-center justify-center gap-1 text-[9.5px] font-semibold cursor-pointer hover:brightness-110"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                <Server className="w-3 h-3" />
                LOCAL SERVERS
              </button>
            </div>
          </div>
        )}

        <button
          ref={opsBtnRef}
          type="button"
          data-testid="top-ops-pill"
          onClick={() => {
            setGpuPopoverOpen(false);
            setAuthPopoverOpen(false);
            setOpsPopoverOpen((v) => !v);
          }}
          aria-expanded={opsPopoverOpen}
          className="flex items-center gap-1.5 px-2.5 py-1 border control-radius cursor-pointer hover:brightness-125"
          style={{
            backgroundColor: opsPopoverOpen ? 'var(--accent-bg)' : 'var(--bg-elevated)',
            borderColor: opsPopoverOpen ? 'var(--accent-primary)' : runningJobs > 0 ? 'var(--status-success-muted)' : 'var(--border-subtle)',
          }}
          title="View Active Agents & Running Operations"
        >
          <span
            className={`w-2 h-2 rounded-full ${runningJobs > 0 ? 'pip-executing' : 'pip-idle'}`}
          />
          <span style={{ color: 'var(--text-muted)' }}>OPS</span>
          <span style={{ color: runningJobs > 0 ? 'var(--status-success)' : 'var(--text-primary)' }}>
            {runningJobs}
          </span>
        </button>

        {opsPopoverOpen && opsPopoverPos && (
          <div
            ref={opsPopoverRef}
            role="dialog"
            aria-label="Active Agents"
            data-testid="ops-active-agents-popover"
            className="fixed z-50 w-[360px] max-w-[92vw] p-3 border panel-radius shadow-xl space-y-2.5 font-mono-tech text-[10.5px] whitespace-normal"
            style={{
              top: opsPopoverPos.top,
              left: opsPopoverPos.left,
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold tracking-wider" style={{ color: 'var(--accent-primary)' }}>
                ACTIVE AGENTS ({activeJobs.length})
              </span>
              <span
                className="px-1.5 py-0.5 border text-[9px] font-semibold uppercase"
                style={{
                  color: activeJobs.length > 0 ? 'var(--status-success)' : 'var(--text-muted)',
                  backgroundColor: activeJobs.length > 0 ? 'var(--status-success-bg)' : 'var(--bg-elevated)',
                  borderColor: activeJobs.length > 0 ? 'var(--status-success-muted)' : 'var(--border-subtle)',
                }}
              >
                {activeJobs.length > 0 ? 'RUNNING' : 'IDLE'}
              </span>
            </div>

            <div className="max-h-60 overflow-y-auto space-y-1.5">
              {activeJobs.length === 0 ? (
                <div
                  className="p-3 border text-[11px] font-sans text-center"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                >
                  No agents are currently running.
                </div>
              ) : (
                activeJobs.map((job) => {
                  const ag = agents.find((a) => a.id === job.agentId);
                  return (
                    <div
                      key={job.id}
                      className="p-2 border control-radius flex items-center justify-between gap-2"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setOpsPopoverOpen(false);
                          onJumpToAgent?.(job.agentId);
                        }}
                        className="min-w-0 flex-1 text-left cursor-pointer hover:opacity-85"
                        title="Jump to agent chat"
                      >
                        <div className="font-sans text-[11px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                          {ag?.name ?? job.agentId}
                        </div>
                        <div className="text-[9.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                          {job.status.replace('_', ' ')} · {job.modelUsed || job.providerId || 'default'} · {job.stepCount} step{job.stepCount === 1 ? '' : 's'}
                        </div>
                      </button>
                      {onCancelJob && (
                        <button
                          type="button"
                          onClick={() => onCancelJob(job.id)}
                          className="shrink-0 inline-flex items-center gap-1 px-2 py-1 border control-radius text-[9.5px] font-semibold cursor-pointer hover:brightness-115"
                          style={{
                            borderColor: 'var(--status-danger)',
                            backgroundColor: 'var(--status-danger-bg)',
                            color: 'var(--status-danger)',
                          }}
                          title="Stop this job"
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
              <div className="pt-1 border-t space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                <button
                  type="button"
                  onClick={() => setShowRecentOps((v) => !v)}
                  className="w-full text-left text-[9.5px] tracking-wider cursor-pointer hover:opacity-85"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {showRecentOps ? '▾' : '▸'} RECENT COMPLETED RUNS ({Math.min(5, recentJobs.length)})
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
                          className="w-full px-2 py-1 border control-radius flex items-center justify-between gap-2 text-left cursor-pointer hover:brightness-110"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
                        >
                          <span className="truncate font-sans text-[10.5px]" style={{ color: 'var(--text-secondary)' }}>
                            {ag?.name ?? job.agentId}
                          </span>
                          <span className="text-[9px] uppercase shrink-0" style={{ color: job.status === 'failed' ? 'var(--status-danger)' : 'var(--text-muted)' }}>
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

        <button
          ref={authBtnRef}
          type="button"
          onClick={() => {
            setGpuPopoverOpen(false);
            setAuthPopoverOpen((v) => !v);
          }}
          aria-expanded={authPopoverOpen}
          className="flex items-center gap-1.5 px-2.5 py-1 border control-radius cursor-pointer hover:brightness-125"
          style={{
            backgroundColor: authPopoverOpen
              ? 'var(--accent-bg)'
              : pendingApprovals > 0
                ? 'var(--status-danger-bg)'
                : 'var(--bg-elevated)',
            borderColor: authPopoverOpen
              ? 'var(--accent-primary)'
              : pendingApprovals > 0
                ? 'var(--status-danger)'
                : 'var(--border-subtle)',
          }}
          title="View Pending Approvals"
        >
          <ShieldAlert
            className="w-3.5 h-3.5"
            style={{ color: pendingApprovals > 0 ? 'var(--status-danger)' : 'var(--text-muted)' }}
          />
          <span style={{ color: pendingApprovals > 0 ? 'var(--status-danger)' : 'var(--text-muted)' }}>AUTH</span>
          <span style={{ color: pendingApprovals > 0 ? 'var(--status-danger)' : 'var(--text-primary)' }}>
            {pendingApprovals}
          </span>
        </button>

        {authPopoverOpen && authPopoverPos && (
          <div
            ref={authPopoverRef}
            role="dialog"
            aria-label="Pending Approvals"
            data-testid="auth-approvals-popover"
            className="fixed z-50 w-[380px] max-w-[92vw] p-3 border panel-radius shadow-xl space-y-2.5 font-mono-tech text-[10.5px] whitespace-normal"
            style={{
              top: authPopoverPos.top,
              left: authPopoverPos.left,
              backgroundColor: 'var(--bg-surface)',
              borderColor: pendingApprovalItems.length > 0 ? 'var(--status-danger)' : 'var(--border-default)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold tracking-wider" style={{ color: pendingApprovalItems.length > 0 ? 'var(--status-danger)' : 'var(--accent-primary)' }}>
                PENDING APPROVALS ({pendingApprovalItems.length})
              </span>
              <span
                className="px-1.5 py-0.5 border text-[9px] font-semibold uppercase"
                style={{
                  color: pendingApprovalItems.length > 0 ? 'var(--status-danger-text)' : 'var(--status-success)',
                  backgroundColor: pendingApprovalItems.length > 0 ? 'var(--status-danger-bg)' : 'var(--status-success-bg)',
                  borderColor: pendingApprovalItems.length > 0 ? 'var(--status-danger)' : 'var(--status-success-muted)',
                }}
              >
                {pendingApprovalItems.length > 0 ? 'ACTION REQUIRED' : 'CLEAR'}
              </span>
            </div>

            <div className="max-h-72 overflow-y-auto space-y-2">
              {pendingApprovalItems.length === 0 ? (
                <div
                  className="p-3 border text-[11px] font-sans text-center"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                >
                  No pending approvals — all agent actions are currently clear.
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

            <div className="grid grid-cols-2 gap-1.5 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <button
                type="button"
                onClick={() => {
                  setAuthPopoverOpen(false);
                  onOpenStandingApprovals?.();
                }}
                className="py-1.5 px-2 border control-radius inline-flex items-center justify-center gap-1 text-[9.5px] font-semibold cursor-pointer hover:brightness-110"
                style={{
                  backgroundColor: 'var(--accent-bg)',
                  borderColor: 'var(--border-focus)',
                  color: 'var(--accent-primary)',
                }}
              >
                STANDING APPROVALS
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthPopoverOpen(false);
                  onOpenApprovals();
                }}
                className="py-1.5 px-2 border control-radius inline-flex items-center justify-center gap-1 text-[9.5px] font-semibold cursor-pointer hover:brightness-110"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                AGENT OPS DRAWER
              </button>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={onOpenAutomation}
          className="flex items-center gap-1.5 px-2.5 py-1 border control-radius cursor-pointer hover:brightness-125"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          title="Open Cron Routines & Local Webhooks"
        >
          <Clock className="w-3.5 h-3.5" style={{ color: scheduledRoutines > 0 ? 'var(--status-success)' : 'var(--text-muted)' }} />
          <span style={{ color: 'var(--text-muted)' }}>CRON</span>
          <span style={{ color: 'var(--text-primary)' }}>{scheduledRoutines}</span>
        </button>
      </div>

      {/* Right: Controls */}
      <div className="flex items-center gap-1 shrink-0">
        {pendingApprovals > 0 && (
          <button
            type="button"
            onClick={onOpenApprovals}
            className="lg:hidden flex items-center gap-1 px-2 py-1.5 border control-radius font-mono-tech text-[10px] font-bold cursor-pointer"
            style={{
              backgroundColor: 'var(--status-danger-bg)',
              borderColor: 'var(--status-danger)',
              color: 'var(--status-danger-text)',
            }}
            title="Pending Approvals"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            {pendingApprovals}
          </button>
        )}

        <button
          type="button"
          onClick={onOpenTables}
          className="hidden sm:flex items-center gap-1 px-2 py-1.5 border control-radius font-mono-tech text-[10px] tracking-wider cursor-pointer hover:brightness-110"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          title="Shared Structured Tables"
        >
          <Table2 className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
          <span className="hidden 2xl:inline">TABLES</span>
        </button>

        <button
          type="button"
          onClick={onOpenDashboards}
          className="hidden sm:flex items-center gap-1 px-2 py-1.5 border control-radius font-mono-tech text-[10px] tracking-wider cursor-pointer hover:brightness-110"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}
          title="Agent-Maintained Dashboards"
        >
          <LayoutDashboard className="w-3.5 h-3.5" />
          <span className="hidden 2xl:inline">BOARDS</span>
        </button>

        <button
          type="button"
          onClick={onOpenTelemetry}
          className="hidden sm:flex items-center gap-1 px-2 py-1.5 border control-radius font-mono-tech text-[10px] tracking-wider cursor-pointer hover:brightness-110"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--status-success)' }}
          title="Analytics & Remote/Tailscale Access"
        >
          <BarChart3 className="w-3.5 h-3.5" />
          <span className="hidden 2xl:inline">STATS</span>
        </button>

        <button
          type="button"
          onClick={onOpenFeedback}
          className="flex items-center gap-1 px-2 py-1.5 border control-radius font-mono-tech text-[10px] tracking-wider cursor-pointer hover:brightness-110"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: openFeedbackCount > 0 ? 'var(--accent-primary)' : 'var(--border-subtle)',
            color: 'var(--accent-primary)',
          }}
          title="Feedback Hub — Bug Reports & Feature Requests"
        >
          <Bug className="w-3.5 h-3.5" />
          <span className="hidden 2xl:inline">REPORTS</span>
          {openFeedbackCount > 0 && (
            <span
              className="px-1 rounded text-[9px] font-bold"
              style={{ backgroundColor: 'var(--accent-bg)', color: 'var(--accent-primary)' }}
            >
              {openFeedbackCount}
            </span>
          )}
        </button>

        {updateState?.status === 'available' && (
          <button
            type="button"
            onClick={onInstallUpdate}
            className="flex items-center gap-1.5 px-2.5 py-1.5 border control-radius font-mono-tech text-[10.5px] font-semibold tracking-wider cursor-pointer hover:brightness-115"
            style={{
              backgroundColor: 'var(--status-success-bg)',
              borderColor: 'var(--status-success)',
              color: 'var(--status-success)',
            }}
            title={`Install build ${updateState.availableBuildId ?? ''} and restart Command Center`}
          >
            <Download className="w-3.5 h-3.5" />
            <span>{updateState.availableVersion ? `UPDATE v${updateState.availableVersion}` : 'UPDATE READY'}</span>
          </button>
        )}

        {updateState?.status === 'installing' && (
          <span
            className="flex items-center gap-1.5 px-2.5 py-1.5 border control-radius font-mono-tech text-[10.5px] tracking-wider opacity-80"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            UPDATING...
          </span>
        )}

        {window.commandCenterDesktop?.isDesktop && (
          <button
            type="button"
            onClick={() => void window.commandCenterDesktop?.openDataFolder()}
            className="flex items-center gap-1.5 px-2.5 py-1.5 border control-radius font-mono-tech text-[11px] tracking-wider cursor-pointer hover:brightness-110"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--accent-primary)',
            }}
            title="Open Local Data Backup Folder"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">DATA</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenAutomation}
          className="lg:hidden flex items-center gap-1.5 px-2 py-1.5 border control-radius font-mono-tech text-[11px] tracking-wider cursor-pointer hover:brightness-110"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-secondary)',
          }}
          title="Cron Routines & Local Webhooks"
        >
          <Clock className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
          <span className="hidden 2xl:inline">ROUTINES</span>
        </button>

        <button
          type="button"
          onClick={onOpenVault}
          className="flex items-center gap-1.5 px-2 py-1.5 border control-radius font-mono-tech text-[11px] tracking-wider cursor-pointer hover:brightness-110"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--accent-primary)',
          }}
          title="Encrypted Local Vault (AES-256-GCM)"
        >
          <KeyRound className="w-3.5 h-3.5" />
          <span className="hidden 2xl:inline">VAULT</span>
        </button>

        <button
          type="button"
          onClick={onOpenMcpHub}
          className="flex items-center gap-1.5 px-2.5 py-1.5 border control-radius font-mono-tech text-[11px] tracking-wider cursor-pointer hover:brightness-110"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--status-success)',
          }}
          title="Configure MCP Servers & Per-Agent Tool Allowlists"
        >
          <Plug className="w-3.5 h-3.5" />
          <span className="hidden xl:inline">MCP HUB</span>
        </button>

        <button
          type="button"
          onClick={onOpenProviders}
          className="relative flex items-center gap-1.5 px-2.5 py-1.5 border control-radius font-mono-tech text-[11px] tracking-wider cursor-pointer hover:brightness-110"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: hasRateLimitedProvider
              ? 'var(--status-danger)'
              : outdatedCliCount > 0
                ? 'var(--accent-primary)'
                : 'var(--border-subtle)',
            color: 'var(--accent-primary)',
          }}
          title={
            hasRateLimitedProvider
              ? 'One or more providers are rate limited — click to inspect usage'
              : outdatedCliCount > 0
                ? `${outdatedCliCount} provider CLI update(s) available`
                : 'Configure Model Providers & Local GPU Slots'
          }
        >
          <Server className="w-3.5 h-3.5" />
          <span className="hidden xl:inline">PROVIDERS</span>
          {(hasRateLimitedProvider || outdatedCliCount > 0) && (
            <span
              data-testid="providers-status-dot"
              className="w-2 h-2 rounded-full"
              style={{
                backgroundColor: hasRateLimitedProvider ? 'var(--status-danger)' : '#f59e0b',
              }}
            />
          )}
        </button>

        <button
          type="button"
          onClick={onCycleTheme}
          className="flex items-center gap-1.5 px-2.5 py-1.5 border control-radius font-mono-tech text-[11px] tracking-wider cursor-pointer hover:brightness-110"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: themeMode === 'dark' ? 'var(--border-subtle)' : 'var(--accent-primary)',
            color: 'var(--text-primary)',
          }}
          title="Cycle Theme: Dark / Light / High Contrast"
        >
          <Eye className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
          <span className="hidden xl:inline">{THEME_LABELS[themeMode]}</span>
        </button>

        {onStopAll && runningJobs > 0 && (
          <button
            type="button"
            data-testid="stop-all-btn"
            onClick={onStopAll}
            className="flex items-center gap-1 px-2.5 py-1.5 border control-radius font-mono-tech text-[10.5px] font-bold tracking-wider cursor-pointer hover:brightness-125"
            style={{
              backgroundColor: 'var(--status-danger-bg)',
              borderColor: 'var(--status-danger)',
              color: 'var(--status-danger-text)',
            }}
            title="Emergency Kill Switch — stop all active agents, browser actions, and terminal commands"
          >
            <OctagonX className="w-3.5 h-3.5" />
            <span>STOP ALL</span>
          </button>
        )}

        <button
          type="button"
          onClick={onToggleIntel}
          className="flex items-center gap-1.5 px-2 py-1.5 border control-radius cursor-pointer hover:brightness-110"
          style={{
            backgroundColor: intelOpen ? 'var(--accent-bg)' : 'var(--bg-elevated)',
            borderColor: intelOpen ? 'var(--accent-primary)' : 'var(--border-subtle)',
            color: 'var(--accent-primary)',
          }}
          title="Toggle Persona / Memory / Context Drawer"
        >
          <PanelRight className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
}
