import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[Command Center UI ErrorBoundary]', error, info.componentStack);
  }

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const message = this.state.error?.message || 'An unexpected interface error occurred.';
    const stack = this.state.error?.stack ?? '';

    return (
      <div
        className="min-h-screen w-full flex items-center justify-center p-6"
        style={{ backgroundColor: 'var(--bg-base, #090a0d)', color: 'var(--text-primary, #f4f5f7)' }}
        role="alert"
      >
        <div
          className="w-full max-w-xl p-6 border panel-radius space-y-4"
          style={{
            backgroundColor: 'var(--bg-surface, #0f1115)',
            borderColor: 'var(--border-default, rgba(255,255,255,0.12))',
            boxShadow: 'var(--shadow-modal)',
          }}
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="w-6 h-6 shrink-0 mt-0.5"
              style={{ color: 'var(--status-danger, #ef4444)' }}
            />
            <div className="space-y-1 min-w-0">
              <h1 className="font-mono-tech text-sm font-semibold tracking-wider uppercase">
                Command Center Hit a Renderer Error
              </h1>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary, #94a3b8)' }}>
                Your local daemon, chats, and workspace data are safe. Reload the interface to continue.
              </p>
            </div>
          </div>

          <div
            className="p-3 border control-radius font-mono-tech text-[11px] break-words"
            style={{
              backgroundColor: 'var(--bg-input, #090c11)',
              borderColor: 'var(--border-subtle, #1e293b)',
              color: 'var(--status-danger-text, #fca5a5)',
            }}
          >
            {message}
          </div>

          {stack && (
            <details className="text-[10.5px]">
              <summary className="cursor-pointer font-mono-tech" style={{ color: 'var(--text-muted, #64748b)' }}>
                Technical stack details
              </summary>
              <pre
                className="mt-2 p-2.5 border control-radius font-mono-tech text-[9.5px] whitespace-pre-wrap max-h-48 overflow-auto"
                style={{
                  backgroundColor: 'var(--bg-code, #090c11)',
                  borderColor: 'var(--border-subtle, #1e293b)',
                  color: 'var(--text-muted, #94a3b8)',
                }}
              >
                {stack}
              </pre>
            </details>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, error: null })}
              className="px-3 py-1.5 border control-radius font-mono-tech text-[10.5px] cursor-pointer hover:brightness-115"
              style={{
                borderColor: 'var(--border-default, #334155)',
                color: 'var(--text-secondary, #cbd5e1)',
              }}
            >
              Try Recover
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 border control-radius font-mono-tech text-[10.5px] font-semibold cursor-pointer hover:brightness-115"
              style={{
                backgroundColor: 'var(--accent-bg-strong, rgba(96,165,250,0.2))',
                borderColor: 'var(--accent-primary, #60a5fa)',
                color: 'var(--accent-primary, #60a5fa)',
              }}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Reload Command Center
            </button>
          </div>
        </div>
      </div>
    );
  }
}
