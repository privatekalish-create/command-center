import type { DashboardRecord } from '@command-center/shared';
import {
  BarChart3,
  Check,
  Clock,
  KeyRound,
  LayoutDashboard,
  Plug,
  Plus,
  RefreshCw,
  Server,
  Settings,
  Table2,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { triggerHaptic } from '../../lib/mobileBridge.js';

export interface HubHostItem {
  id: string;
  hostName: string;
  activeUrl: string;
  urls: string[];
  latencyMs?: number | null;
  reachable?: boolean;
  lastConnectedAt?: string | null;
  daemonVersion?: string | null;
}

interface MobileHubViewProps {
  connected: boolean;
  hosts: HubHostItem[];
  activeHostId: string | null;
  probingHostId: string | null;
  onSelectHost: (hostId: string) => void;
  onProbeHosts: () => void;
  onRemoveHost: (hostId: string) => void;
  onAddHost: () => void;
  dashboards: DashboardRecord[];
  scheduledRoutines: number;
  outdatedCliCount: number;
  onOpenDashboard: (dashboardId: string) => void;
  onOpenDashboards: () => void;
  onOpenVault: () => void;
  onOpenAutomations: () => void;
  onOpenProviders: () => void;
  onOpenMcpHub: () => void;
  onOpenTables: () => void;
  onOpenTelemetry: () => void;
  onOpenSettings: () => void;
}

export function MobileHubView({
  connected,
  hosts,
  activeHostId,
  probingHostId,
  onSelectHost,
  onProbeHosts,
  onRemoveHost,
  onAddHost,
  dashboards,
  scheduledRoutines,
  outdatedCliCount,
  onOpenDashboard,
  onOpenDashboards,
  onOpenVault,
  onOpenAutomations,
  onOpenProviders,
  onOpenMcpHub,
  onOpenTables,
  onOpenTelemetry,
  onOpenSettings,
}: MobileHubViewProps) {
  const quickCards = [
    {
      id: 'dashboards',
      label: 'Dashboards',
      sub: dashboards.length > 0 ? `${dashboards.length} live` : 'Create view',
      Icon: LayoutDashboard,
      color: 'var(--accent-primary)',
      onClick: onOpenDashboards,
    },
    {
      id: 'vault',
      label: 'Vault',
      sub: 'Credentials & keys',
      Icon: KeyRound,
      color: '#fbbf24',
      onClick: onOpenVault,
    },
    {
      id: 'automations',
      label: 'Automations',
      sub: `${scheduledRoutines} active`,
      Icon: Clock,
      color: '#34d399',
      onClick: onOpenAutomations,
    },
    {
      id: 'providers',
      label: 'Providers',
      sub: outdatedCliCount > 0 ? `${outdatedCliCount} CLI updates` : 'Models & GPUs',
      Icon: Server,
      color: '#38bdf8',
      onClick: onOpenProviders,
    },
    {
      id: 'mcp',
      label: 'MCP Hub',
      sub: 'Connectors & grants',
      Icon: Plug,
      color: '#a78bfa',
      onClick: onOpenMcpHub,
    },
    {
      id: 'tables',
      label: 'Tables',
      sub: 'Shared datasets',
      Icon: Table2,
      color: '#2dd4bf',
      onClick: onOpenTables,
    },
    {
      id: 'telemetry',
      label: 'Telemetry',
      sub: 'Usage & remote',
      Icon: BarChart3,
      color: '#f472b6',
      onClick: onOpenTelemetry,
    },
    {
      id: 'settings',
      label: 'Settings',
      sub: 'Themes & security',
      Icon: Settings,
      color: 'var(--text-secondary)',
      onClick: onOpenSettings,
    },
  ];

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3 space-y-5">
      {/* Multi-Host Switcher */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-0.5">
          <div className="flex items-center gap-2">
            <h2
              className="text-[11px] font-semibold uppercase tracking-[0.06em]"
              style={{ color: 'var(--text-muted)' }}
            >
              Connected Hosts
            </h2>
            <span
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium"
              style={{
                backgroundColor: connected ? 'var(--status-success-bg)' : 'var(--status-danger-bg)',
                color: connected ? 'var(--status-success)' : 'var(--status-danger-text)',
              }}
            >
              {connected ? <Wifi className="w-2.5 h-2.5" /> : <WifiOff className="w-2.5 h-2.5" />}
              {connected ? 'Live' : 'Reconnecting'}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {hosts.length > 0 && (
              <button
                type="button"
                aria-label="Re-probe hosts"
                onClick={() => {
                  void triggerHaptic('light');
                  onProbeHosts();
                }}
                className="w-9 h-9 rounded-lg border flex items-center justify-center cursor-pointer cc-hover-surface"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${probingHostId ? 'animate-spin' : ''}`} />
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                void triggerHaptic('light');
                onAddHost();
              }}
              className="inline-flex items-center gap-1 px-2.5 h-9 rounded-lg text-[12px] font-medium cursor-pointer"
              style={{
                backgroundColor: 'var(--accent-bg)',
                color: 'var(--accent-primary)',
                border: '1px solid color-mix(in srgb, var(--accent-primary) 30%, transparent)',
              }}
            >
              <Plus className="w-3.5 h-3.5" />
              Add Host
            </button>
          </div>
        </div>

        {hosts.length === 0 ? (
          <div
            className="rounded-xl border p-4 flex items-center justify-between gap-3"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="min-w-0">
              <div className="text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
                Current Web Origin
              </div>
              <div className="text-[11.5px] truncate font-mono-tech" style={{ color: 'var(--text-muted)' }}>
                {typeof window !== 'undefined' ? window.location.origin : ''}
              </div>
            </div>
            <button
              type="button"
              onClick={onAddHost}
              className="px-3 min-h-[40px] rounded-lg text-[12px] font-medium shrink-0 cursor-pointer"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#090a0d',
              }}
            >
              Pair Host
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            {hosts.map((host) => {
              const isActive = host.id === activeHostId;
              const isOnline = host.reachable ?? isActive;
              return (
                <div
                  key={host.id}
                  className="rounded-xl border p-3 flex items-center gap-2.5"
                  style={{
                    backgroundColor: isActive ? 'var(--accent-bg)' : 'var(--bg-panel)',
                    borderColor: isActive
                      ? 'color-mix(in srgb, var(--accent-primary) 42%, transparent)'
                      : 'var(--border-subtle)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      void triggerHaptic('light');
                      onSelectHost(host.id);
                    }}
                    className="flex-1 min-w-0 flex items-center gap-2.5 text-left cursor-pointer"
                  >
                    <span
                      className={`w-2.5 h-2.5 rounded-full shrink-0 ${isOnline ? 'bg-emerald-400' : 'bg-zinc-500'}`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="text-[13px] font-semibold truncate"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {host.hostName}
                        </span>
                        {isActive && (
                          <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                        )}
                      </div>
                      <div
                        className="text-[11px] font-mono-tech truncate"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {host.activeUrl}
                      </div>
                    </div>
                    {typeof host.latencyMs === 'number' && (
                      <span
                        className="text-[10.5px] font-mono-tech tabular-nums shrink-0 px-1.5 py-0.5 rounded"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {host.latencyMs}ms
                      </span>
                    )}
                  </button>
                  {hosts.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Remove ${host.hostName}`}
                      onClick={() => {
                        void triggerHaptic('medium');
                        onRemoveHost(host.id);
                      }}
                      className="w-9 h-9 rounded-lg flex items-center justify-center cursor-pointer cc-hover-surface shrink-0"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Quick Actions Grid */}
      <section className="space-y-2.5">
        <h2
          className="text-[11px] font-semibold uppercase tracking-[0.06em] px-0.5"
          style={{ color: 'var(--text-muted)' }}
        >
          Workspace Tools
        </h2>
        <div className="grid grid-cols-2 gap-2.5">
          {quickCards.map(({ id, label, sub, Icon, color, onClick }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                void triggerHaptic('light');
                onClick();
              }}
              className="rounded-xl border p-3.5 text-left flex flex-col gap-2 min-h-[84px] cursor-pointer active:scale-[0.98] transition-transform"
              style={{
                backgroundColor: 'var(--bg-panel)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <span
                className="w-8 h-8 rounded-lg flex items-center justify-center"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  color,
                }}
              >
                <Icon className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <div className="text-[13px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                  {label}
                </div>
                <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                  {sub}
                </div>
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* Live Dashboards Shortcut List */}
      {dashboards.length > 0 && (
        <section className="space-y-2">
          <h2
            className="text-[11px] font-semibold uppercase tracking-[0.06em] px-0.5"
            style={{ color: 'var(--text-muted)' }}
          >
            Pinned Dashboards
          </h2>
          <div className="space-y-1.5">
            {dashboards.map((dash) => (
              <button
                key={dash.id}
                type="button"
                onClick={() => {
                  void triggerHaptic('light');
                  onOpenDashboard(dash.id);
                }}
                className="w-full rounded-xl border px-3 py-2.5 flex items-center justify-between gap-2 text-left cursor-pointer min-h-[48px] cc-hover-surface"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <LayoutDashboard className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                  <span className="text-[13px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                    {dash.title}
                  </span>
                </div>
                <span className="text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                  {dash.widgets.length} widget{dash.widgets.length === 1 ? '' : 's'}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
