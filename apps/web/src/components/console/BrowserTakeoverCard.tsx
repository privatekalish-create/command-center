import type { BrowserTakeoverCardPayload } from '@command-center/shared';
import { Globe, Hand, Play } from 'lucide-react';

interface BrowserTakeoverCardProps {
  payload: BrowserTakeoverCardPayload;
  onTakeOverInBrowser: (profileId: string) => void;
  onHandBack: (profileId: string) => Promise<void>;
}

export function BrowserTakeoverCard({ payload, onTakeOverInBrowser, onHandBack }: BrowserTakeoverCardProps) {
  const isWaiting = payload.status === 'waiting';
  return (
    <div
      data-testid="browser-takeover-card"
      className="border control-radius px-4 py-3 space-y-2.5"
      style={{
        backgroundColor: isWaiting ? 'var(--status-danger-bg)' : 'var(--bg-elevated)',
        borderColor: isWaiting ? 'var(--status-danger)' : 'var(--border-subtle)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="inline-flex items-center gap-1.5 font-mono-tech text-[10.5px] font-bold tracking-wider uppercase"
          style={{ color: isWaiting ? 'var(--status-danger-text)' : 'var(--status-success)' }}
        >
          <Hand className="w-3.5 h-3.5" />
          {isWaiting
            ? 'Take Over Needed'
            : payload.status === 'handed_back'
              ? 'Control Handed Back'
              : 'Take Over Cancelled'}
        </div>
        <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
          {payload.url ? payload.url.slice(0, 60) : 'Browser'}
        </span>
      </div>

      <p className="text-xs leading-relaxed" style={{ color: 'var(--text-primary)' }}>
        {payload.reason}
      </p>

      {isWaiting && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <button
            type="button"
            onClick={() => onTakeOverInBrowser(payload.profileId)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer hover:brightness-125"
            style={{
              backgroundColor: 'var(--accent-bg-strong)',
              borderColor: 'var(--accent-primary)',
              color: 'var(--accent-primary)',
            }}
          >
            <Globe className="w-3.5 h-3.5" />
            Take Over in Live Browser
          </button>
          <button
            type="button"
            onClick={() => void onHandBack(payload.profileId)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer hover:brightness-125"
            style={{
              backgroundColor: 'var(--status-success-bg)',
              borderColor: 'var(--status-success)',
              color: 'var(--status-success)',
            }}
          >
            <Play className="w-3.5 h-3.5" />
            Hand Back to Agent
          </button>
        </div>
      )}
    </div>
  );
}
