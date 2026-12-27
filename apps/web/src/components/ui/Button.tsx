import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'success';
export type ButtonSize = 'xs' | 'sm' | 'md';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: ReactNode;
  children?: ReactNode;
}

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: 'h-6 px-2 text-[11px] gap-1 rounded-md',
  sm: 'h-7 px-2.5 text-[12px] gap-1.5 rounded-md',
  md: 'h-8 px-3.5 text-[12.5px] gap-1.5 rounded-lg',
};

function variantStyle(variant: ButtonVariant): CSSProperties {
  switch (variant) {
    case 'primary':
      return {
        backgroundColor: 'var(--accent-primary)',
        borderColor: 'transparent',
        color: '#090a0d',
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.22)',
      };
    case 'secondary':
      return {
        backgroundColor: 'var(--bg-elevated)',
        borderColor: 'var(--border-default)',
        color: 'var(--text-primary)',
        boxShadow: 'var(--highlight-top)',
      };
    case 'danger':
      return {
        backgroundColor: 'var(--status-danger-bg)',
        borderColor: 'rgba(244, 63, 94, 0.35)',
        color: 'var(--status-danger-text)',
      };
    case 'success':
      return {
        backgroundColor: 'var(--status-success-bg)',
        borderColor: 'rgba(16, 185, 129, 0.35)',
        color: 'var(--status-success)',
      };
    case 'ghost':
    default:
      return {
        backgroundColor: 'transparent',
        borderColor: 'transparent',
        color: 'var(--text-secondary)',
      };
  }
}

export function Button({
  variant = 'secondary',
  size = 'sm',
  loading = false,
  icon,
  disabled,
  className = '',
  style,
  type = 'button',
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center font-medium border cursor-pointer transition-all duration-150 disabled:opacity-45 disabled:cursor-not-allowed hover:brightness-110 active:scale-[0.98] whitespace-nowrap ${SIZE_CLASSES[size]} ${className}`}
      style={{ ...variantStyle(variant), ...style }}
      {...rest}
    >
      {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : icon ? <span className="shrink-0 flex">{icon}</span> : null}
      {children}
    </button>
  );
}
