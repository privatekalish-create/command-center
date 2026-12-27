import type { BrowserTakeoverCardPayload } from '@command-center/shared';
import { Globe, Hand, Play } from 'lucide-react';

interface BrowserTakeoverCardProps {
  payload: BrowserTakeoverCardPayload;
  onTakeOverInBrowser: (profileId: string) => void;
  onHandBack: (profileId: string) => Promise<void>;
}

export function BrowserTakeoverCard({ payload, onTakeOverInBrowser, onHandBack }: BrowserTakeoverCardProps) {
  const isWaiting = payload.status === 'waiting';
  const stripeColor = isWaiting ? 'var(--status-info)' : 'var(--status-success)';
  const tintBg = isWaiting ? 'var(--status-info-bg)' : 'var(--status-success-bg)';
  const borderCol = isWaiting ? 'rgba(56, 189, 248, 0.30)' : 'var(--border-subtle)';

  return (
    <div
      data-testid="browser-takeover-card"
      className="border rounded-xl overflow-hidden flex cc-modal-in"
      style={{
        backgroundColor: 'var(--bg-panel)',
        borderColor: borderCol,
        boxShadow: 'var(--shadow-card)',
      }}
    >
      <div className="w-[3px] shrink-0" style={{ backgroundColor: stripeColor }} />
      <div className="flex-1 min-w-0 p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2 text-[12.5px] font-semibold" style={{ color: stripeColor }}>
            <span
              className="w-6 h-6 rounded-md flex items-center justify-center shrink-0"
              style={{ backgroundColor: tintBg }}
            >
              <Hand className="w-3.5 h-3.5" />
            </span>
            {isWaiting
              ? 'Browser takeover needed'
              : payload.status === 'handed_back'
                ? 'Control handed back'
                : 'Takeover cancelled'}
          </div>
          {payload.url && (
            <span
              className="font-mono-tech text-[10.5px] px-2 py-0.5 rounded-md border truncate max-w-[260px]"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-muted)',
              }}
              title={payload.url}
            >
              {payload.url}
            </span>
          )}
        </div>

        <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-primary)' }}>
          {payload.reason}
        </p>

        {isWaiting && (
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => onTakeOverInBrowser(payload.profileId)}
              className="h-7 inline-flex items-center gap-1.5 px-3 rounded-md text-[12px] font-medium cursor-pointer hover:brightness-110"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#090a0d',
              }}
            >
              <Globe className="w-3.5 h-3.5" />
              Take over in Live Browser
            </button>
            <button
              type="button"
              onClick={() => void onHandBack(payload.profileId)}
              className="h-7 inline-flex items-center gap-1.5 px-3 rounded-md border text-[12px] font-medium cursor-pointer hover:brightness-110"
              style={{
                backgroundColor: 'var(--status-success-bg)',
                borderColor: 'rgba(16, 185, 129, 0.35)',
                color: 'var(--status-success)',
              }}
            >
              <Play className="w-3.5 h-3.5" />
              Hand back to agent
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
