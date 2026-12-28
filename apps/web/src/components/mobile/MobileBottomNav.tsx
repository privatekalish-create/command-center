import { Bot, CheckCircle2, Grid2X2, MonitorSmartphone } from 'lucide-react';
import { triggerHaptic } from '../../lib/mobileBridge.js';

export type MobileTab = 'chats' | 'live' | 'approvals' | 'hub';

interface MobileBottomNavProps {
  activeTab: MobileTab;
  onSelectTab: (tab: MobileTab) => void;
  pendingApprovalsCount: number;
  runningJobsCount: number;
  hasTakeoverAlert?: boolean;
}

const TABS: Array<{
  id: MobileTab;
  label: string;
  Icon: typeof Bot;
}> = [
  { id: 'chats', label: 'Chats', Icon: Bot },
  { id: 'live', label: 'Live View', Icon: MonitorSmartphone },
  { id: 'approvals', label: 'Approvals', Icon: CheckCircle2 },
  { id: 'hub', label: 'Hub', Icon: Grid2X2 },
];

export function MobileBottomNav({
  activeTab,
  onSelectTab,
  pendingApprovalsCount,
  runningJobsCount,
  hasTakeoverAlert = false,
}: MobileBottomNavProps) {
  return (
    <nav
      aria-label="Mobile navigation"
      className="shrink-0 border-t cc-safe-bottom cc-safe-x z-30"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
        boxShadow: '0 -4px 16px rgba(0, 0, 0, 0.25)',
      }}
    >
      <div className="flex items-stretch justify-around min-h-[56px]">
        {TABS.map(({ id, label, Icon }) => {
          const active = activeTab === id;
          const showApprovalsBadge = id === 'approvals' && pendingApprovalsCount > 0;
          const showJobsBadge = id === 'approvals' && pendingApprovalsCount === 0 && runningJobsCount > 0;
          const showLiveBadge = id === 'live' && hasTakeoverAlert;

          return (
            <button
              key={id}
              type="button"
              onClick={() => {
                void triggerHaptic('light');
                onSelectTab(id);
              }}
              aria-current={active ? 'page' : undefined}
              className="relative flex-1 flex flex-col items-center justify-center gap-0.5 min-h-[48px] min-w-[48px] px-1 py-1.5 cursor-pointer transition-colors"
              style={{
                color: active ? 'var(--accent-primary)' : 'var(--text-muted)',
              }}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 left-1/2 -translate-x-1/2 h-[2px] w-8 rounded-full"
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                />
              )}
              <span className="relative inline-flex items-center justify-center">
                <Icon className="w-[21px] h-[21px]" strokeWidth={active ? 2.2 : 1.8} />
                {showApprovalsBadge && (
                  <span
                    className="absolute -top-1.5 -right-2.5 min-w-[17px] h-[17px] px-1 rounded-full flex items-center justify-center text-[10px] font-semibold tabular-nums"
                    style={{
                      backgroundColor: 'var(--status-warning)',
                      color: '#090a0d',
                    }}
                  >
                    {pendingApprovalsCount > 99 ? '99+' : pendingApprovalsCount}
                  </span>
                )}
                {showJobsBadge && (
                  <span
                    className="absolute -top-1.5 -right-2.5 min-w-[17px] h-[17px] px-1 rounded-full flex items-center justify-center text-[10px] font-semibold tabular-nums"
                    style={{
                      backgroundColor: 'var(--status-success)',
                      color: '#090a0d',
                    }}
                  >
                    {runningJobsCount > 99 ? '99+' : runningJobsCount}
                  </span>
                )}
                {showLiveBadge && (
                  <span
                    className="absolute -top-1 -right-1.5 w-2.5 h-2.5 rounded-full pip-awaiting"
                    style={{ backgroundColor: 'var(--status-warning)' }}
                  />
                )}
              </span>
              <span
                className="text-[10.5px] leading-tight tracking-[-0.01em]"
                style={{ fontWeight: active ? 600 : 500 }}
              >
                {label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
