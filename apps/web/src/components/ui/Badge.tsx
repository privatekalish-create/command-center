import type { CSSProperties, ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';

interface BadgeProps {
  tone?: BadgeTone;
  dot?: boolean;
  pulse?: boolean;
  className?: string;
  children: ReactNode;
  title?: string;
}

function getToneStyles(tone: BadgeTone): { pill: CSSProperties; dotColor: string } {
  switch (tone) {
    case 'accent':
      return {
        pill: {
          backgroundColor: 'var(--accent-bg)',
          borderColor: 'color-mix(in srgb, var(--accent-primary) 28%, transparent)',
          color: 'var(--accent-primary)',
        },
        dotColor: 'var(--accent-primary)',
      };
    case 'success':
      return {
        pill: {
          backgroundColor: 'var(--status-success-bg)',
          borderColor: 'rgba(16, 185, 129, 0.28)',
          color: 'var(--status-success)',
        },
        dotColor: 'var(--status-success)',
      };
    case 'warning':
      return {
        pill: {
          backgroundColor: 'var(--status-warning-bg)',
          borderColor: 'var(--status-warning-border)',
          color: 'var(--status-warning-text)',
        },
        dotColor: 'var(--status-warning)',
      };
    case 'danger':
      return {
        pill: {
          backgroundColor: 'var(--status-danger-bg)',
          borderColor: 'rgba(244, 63, 94, 0.30)',
          color: 'var(--status-danger-text)',
        },
        dotColor: 'var(--status-danger)',
      };
    case 'info':
      return {
        pill: {
          backgroundColor: 'var(--status-info-bg)',
          borderColor: 'rgba(56, 189, 248, 0.28)',
          color: 'var(--status-info)',
        },
        dotColor: 'var(--status-info)',
      };
    case 'neutral':
    default:
      return {
        pill: {
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-secondary)',
        },
        dotColor: 'var(--text-muted)',
      };
  }
}

export function Badge({ tone = 'neutral', dot = false, pulse = false, className = '', children, title }: BadgeProps) {
  const { pill, dotColor } = getToneStyles(tone);
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-medium leading-none tabular-nums whitespace-nowrap ${className}`}
      style={pill}
    >
      {dot && (
        <span
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${pulse ? 'animate-pulse' : ''}`}
          style={{ backgroundColor: dotColor }}
        />
      )}
      {children}
    </span>
  );
}
