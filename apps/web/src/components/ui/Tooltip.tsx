import { useState, type ReactNode } from 'react';

interface TooltipProps {
  label: string;
  shortcut?: string;
  side?: 'top' | 'bottom';
  children: ReactNode;
}

export function Tooltip({ label, shortcut, side = 'bottom', children }: TooltipProps) {
  const [visible, setVisible] = useState(false);

  return (
    <span
      className="relative inline-flex"
      onMouseEnter={() => setVisible(true)}
      onMouseLeave={() => setVisible(false)}
      onFocus={() => setVisible(true)}
      onBlur={() => setVisible(false)}
    >
      {children}
      {visible && (
        <span
          role="tooltip"
          className={`pointer-events-none absolute left-1/2 -translate-x-1/2 z-[60] flex items-center gap-1.5 px-2 py-1 rounded-md border text-[11px] font-medium whitespace-nowrap cc-modal-in ${
            side === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          }`}
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
            boxShadow: 'var(--shadow-popover)',
          }}
        >
          <span>{label}</span>
          {shortcut && (
            <kbd
              className="px-1 py-0.5 rounded text-[9.5px] font-mono-tech border leading-none"
              style={{
                backgroundColor: 'var(--bg-panel)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              {shortcut}
            </kbd>
          )}
        </span>
      )}
    </span>
  );
}
