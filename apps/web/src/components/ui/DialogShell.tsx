import { useEffect, type ReactNode } from 'react';
import { X } from 'lucide-react';

export interface DialogTabItem {
  id: string;
  label: string;
  icon?: ReactNode;
  badge?: ReactNode;
}

export type DialogMaxWidth = 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl' | '5xl' | '6xl';

const MAX_WIDTH_CLASS: Record<DialogMaxWidth, string> = {
  md: 'max-w-md',
  lg: 'max-w-lg',
  xl: 'max-w-xl',
  '2xl': 'max-w-2xl',
  '3xl': 'max-w-3xl',
  '4xl': 'max-w-4xl',
  '5xl': 'max-w-5xl',
  '6xl': 'max-w-6xl',
};

interface DialogShellProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  ariaLabel: string;
  closeLabel?: string;
  maxWidth?: DialogMaxWidth;
  heightClass?: string;
  tabs?: DialogTabItem[];
  activeTab?: string;
  onTabChange?: (id: string) => void;
  tabsLayout?: 'sidebar' | 'top';
  tabsAriaLabel?: string;
  headerActions?: ReactNode;
  footer?: ReactNode;
  bodyClassName?: string;
  children: ReactNode;
}

export function DialogShell({
  open,
  onClose,
  title,
  subtitle,
  icon,
  ariaLabel,
  closeLabel = 'Close dialog',
  maxWidth = '4xl',
  heightClass = 'max-h-[88vh]',
  tabs,
  activeTab,
  onTabChange,
  tabsLayout = 'sidebar',
  tabsAriaLabel = 'Sections',
  headerActions,
  footer,
  bodyClassName = 'p-5 sm:p-6',
  children,
}: DialogShellProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const hasSidebarTabs = Boolean(tabs && tabs.length > 0 && tabsLayout === 'sidebar');
  const hasTopTabs = Boolean(tabs && tabs.length > 0 && tabsLayout === 'top');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 cc-backdrop-in"
      style={{
        backgroundColor: 'var(--backdrop-bg)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        className={`w-full ${MAX_WIDTH_CLASS[maxWidth]} ${heightClass} flex flex-col border panel-radius overflow-hidden cc-modal-in`}
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
          boxShadow: 'var(--shadow-modal)',
        }}
      >
        {/* Sticky Header */}
        <header
          className="shrink-0 flex items-center justify-between gap-3 px-5 py-3.5 border-b"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-3 min-w-0">
            {icon && (
              <div
                className="w-8 h-8 rounded-lg flex items-center justify-center border shrink-0"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--accent-primary)',
                  boxShadow: 'var(--highlight-top)',
                }}
              >
                {icon}
              </div>
            )}
            <div className="min-w-0">
              <div
                className="text-[15px] font-semibold leading-tight tracking-[-0.015em] truncate"
                style={{ color: 'var(--text-primary)' }}
              >
                {title}
              </div>
              {subtitle && (
                <div
                  className="text-[12px] leading-snug truncate mt-0.5"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {subtitle}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {headerActions}
            <button
              type="button"
              onClick={onClose}
              aria-label={closeLabel}
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Optional Top Segmented Tab Bar */}
        {hasTopTabs && tabs && (
          <nav
            aria-label={tabsAriaLabel}
            className="shrink-0 px-5 pt-2.5 pb-0 flex items-center gap-1 border-b overflow-x-auto cc-no-scrollbar"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onTabChange?.(tab.id)}
                  className="relative shrink-0 inline-flex items-center gap-1.5 px-3 pb-2.5 pt-1 text-[12.5px] font-medium cursor-pointer border-b-2 transition-colors whitespace-nowrap"
                  style={{
                    borderColor: active ? 'var(--accent-primary)' : 'transparent',
                    color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                  {tab.badge}
                </button>
              );
            })}
          </nav>
        )}

        {/* Body (optional left Linear-style vertical tab rail) */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
          {hasSidebarTabs && tabs && (
            <nav
              aria-label={tabsAriaLabel}
              className="shrink-0 md:w-52 md:border-r border-b md:border-b-0 p-2.5 flex md:flex-col gap-0.5 overflow-x-auto md:overflow-y-auto cc-no-scrollbar"
              style={{
                backgroundColor: 'var(--bg-base)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              {tabs.map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => onTabChange?.(tab.id)}
                    className="relative shrink-0 w-auto md:w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-[12.5px] font-medium cursor-pointer transition-colors whitespace-nowrap text-left"
                    style={{
                      backgroundColor: active ? 'var(--accent-bg)' : 'transparent',
                      color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                    }}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <span
                        className="shrink-0"
                        style={{ color: active ? 'var(--accent-primary)' : 'var(--text-muted)' }}
                      >
                        {tab.icon}
                      </span>
                      <span className="truncate">{tab.label}</span>
                    </span>
                    {tab.badge}
                  </button>
                );
              })}
            </nav>
          )}

          <div
            className={`flex-1 min-w-0 min-h-0 overflow-y-auto ${bodyClassName}`}
            style={{ backgroundColor: 'var(--bg-surface)' }}
          >
            {children}
          </div>
        </div>

        {/* Optional Sticky Footer */}
        {footer && (
          <footer
            className="shrink-0 px-5 py-3 border-t flex items-center justify-between gap-3 flex-wrap"
            style={{
              backgroundColor: 'var(--bg-base)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            {footer}
          </footer>
        )}
      </div>
    </div>
  );
}

interface SettingGroupProps {
  title?: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function SettingGroup({ title, description, action, children, className = '' }: SettingGroupProps) {
  return (
    <section className={`space-y-2 ${className}`}>
      {(title || description || action) && (
        <div className="flex items-end justify-between gap-3 px-0.5">
          <div className="space-y-0.5 min-w-0">
            {title && (
              <h3 className="text-[13px] font-semibold tracking-[-0.01em]" style={{ color: 'var(--text-primary)' }}>
                {title}
              </h3>
            )}
            {description && (
              <p className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                {description}
              </p>
            )}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}
      <div
        className="border rounded-xl overflow-hidden divide-y"
        style={{
          backgroundColor: 'var(--bg-panel)',
          borderColor: 'var(--border-subtle)',
          boxShadow: 'var(--highlight-top)',
        }}
      >
        {children}
      </div>
    </section>
  );
}

interface SettingRowProps {
  label: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  align?: 'center' | 'start';
  className?: string;
}

export function SettingRow({ label, description, children, align = 'center', className = '' }: SettingRowProps) {
  return (
    <div
      className={`px-4 py-3 flex flex-col sm:flex-row sm:justify-between gap-2.5 sm:gap-5 ${
        align === 'start' ? 'sm:items-start' : 'sm:items-center'
      } ${className}`}
      style={{ borderColor: 'var(--border-subtle)' }}
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
          {label}
        </div>
        {description && (
          <div className="text-[12px] leading-snug" style={{ color: 'var(--text-muted)' }}>
            {description}
          </div>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}
