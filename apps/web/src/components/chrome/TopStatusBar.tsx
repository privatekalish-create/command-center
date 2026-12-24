import type { ProviderTelemetry, ThemeMode } from '@command-center/shared';
import { Activity, BarChart3, Bug, Cpu, Download, Eye, FolderOpen, KeyRound, LayoutDashboard, OctagonX, PanelLeft, PanelRight, Plug, Server, ShieldAlert, Clock, Table2 } from 'lucide-react';
import { AppLogoIcon } from '../icons/BrandIcons.js';
import type { DesktopUpdateState } from '../../types/desktop.js';

interface TopStatusBarProps {
  connected: boolean;
  onlineAgents: number;
  totalAgents: number;
  runningJobs: number;
  pendingApprovals: number;
  scheduledRoutines: number;
  providers: ProviderTelemetry[];
  themeMode: ThemeMode;
  onCycleTheme: () => void;
  onOpenProviders: () => void;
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
  pendingApprovals,
  scheduledRoutines,
  providers,
  themeMode,
  onCycleTheme,
  onOpenProviders,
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
  const localProviders = providers.filter((p) => p.isLocal && p.enabled);
  const activeSlots = localProviders.reduce((sum, p) => sum + p.activeSlots, 0);
  const maxSlots = localProviders.reduce((sum, p) => sum + p.maxSlots, 0);
  const queued = localProviders.reduce((sum, p) => sum + p.queuedRequests, 0);
  const slotSegments = Math.min(Math.max(maxSlots, 1), 8);
  const filledSegments = maxSlots > 0 ? Math.round((activeSlots / maxSlots) * slotSegments) : 0;

  return (
    <header
      className="h-13 shrink-0 flex items-center justify-between gap-2 px-3 md:px-4 border-b select-none z-20"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      {/* Left: Mobile roster button + Brand */}
      <div className="flex items-center gap-2.5 min-w-0">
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
      <div className="hidden lg:flex items-center gap-1.5 font-mono-tech text-[10.5px] tracking-wider whitespace-nowrap">
        <div
          className="flex items-center gap-1.5 px-2 py-1 border control-radius whitespace-nowrap"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <Activity className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-success)' }} />
          <span style={{ color: 'var(--text-muted)' }}>AGENTS</span>
          <span style={{ color: 'var(--text-primary)' }}>
            {onlineAgents}/{totalAgents}
          </span>
        </div>

        <button
          type="button"
          onClick={onOpenProviders}
          className="flex items-center gap-1.5 px-2 py-1 border control-radius cursor-pointer hover:brightness-110 whitespace-nowrap"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: queued > 0 ? 'var(--accent-primary)' : 'var(--border-subtle)',
          }}
          title="Local GPU / Model Slot Occupancy"
        >
          <Cpu className="w-3.5 h-3.5 shrink-0" style={{ color: activeSlots > 0 ? 'var(--status-success)' : 'var(--accent-primary)' }} />
          <span style={{ color: 'var(--text-muted)' }}>GPU</span>
          <span style={{ color: 'var(--text-primary)' }}>
            {activeSlots}/{maxSlots || 0}
          </span>
          <span className="flex items-center gap-0.5" aria-hidden="true">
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
          {queued > 0 && (
            <span className="px-1 text-[10px] rounded" style={{ backgroundColor: 'var(--accent-bg)', color: 'var(--accent-primary)' }}>
              +{queued}Q
            </span>
          )}
        </button>

        <div
          className="flex items-center gap-1.5 px-2.5 py-1 border control-radius"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <span
            className={`w-2 h-2 rounded-full ${runningJobs > 0 ? 'pip-executing' : 'pip-idle'}`}
          />
          <span style={{ color: 'var(--text-muted)' }}>OPS</span>
          <span style={{ color: runningJobs > 0 ? 'var(--status-success)' : 'var(--text-primary)' }}>
            {runningJobs}
          </span>
        </div>

        <button
          type="button"
          onClick={onOpenApprovals}
          className="flex items-center gap-1.5 px-2.5 py-1 border control-radius cursor-pointer hover:brightness-125"
          style={{
            backgroundColor: pendingApprovals > 0 ? 'var(--status-danger-bg)' : 'var(--bg-elevated)',
            borderColor: pendingApprovals > 0 ? 'var(--status-danger)' : 'var(--border-subtle)',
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
            <span className="hidden sm:inline">DATA</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenAutomation}
          className="flex items-center gap-1.5 px-2 py-1.5 border control-radius font-mono-tech text-[11px] tracking-wider cursor-pointer hover:brightness-110"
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
          <span className="hidden sm:inline">MCP HUB</span>
        </button>

        <button
          type="button"
          onClick={onOpenProviders}
          className="flex items-center gap-1.5 px-2.5 py-1.5 border control-radius font-mono-tech text-[11px] tracking-wider cursor-pointer hover:brightness-110"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--accent-primary)',
          }}
          title="Configure Model Providers & Local GPU Slots"
        >
          <Server className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">PROVIDERS</span>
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
          <span className="hidden sm:inline">{THEME_LABELS[themeMode]}</span>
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
