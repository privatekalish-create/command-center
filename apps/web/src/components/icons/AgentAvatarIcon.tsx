import type { AgentIconId, AgentStatus } from '@command-center/shared';

export interface AgentIconMeta {
  id: AgentIconId;
  label: string;
  category: 'Planning' | 'Engineering' | 'Research' | 'Automation' | 'Security' | 'Comms';
  workingHint: string;
}

export const AGENT_ICON_CATALOG: readonly AgentIconMeta[] = [
  { id: 'terminal-dev', label: 'Terminal', category: 'Engineering', workingHint: 'Typing at terminal' },
  { id: 'code-editor', label: 'Code Editor', category: 'Engineering', workingHint: 'Typing code & cursor' },
  { id: 'strategy-map', label: 'Strategy Map', category: 'Planning', workingHint: 'Rotating map' },
  { id: 'doc-writer', label: 'Document Writer', category: 'Research', workingHint: 'Writing notes' },
  { id: 'gear-engine', label: 'Gear Engine', category: 'Engineering', workingHint: 'Spinning gears' },
  { id: 'hover-bot', label: 'Hover Bot', category: 'Automation', workingHint: 'Hovering & scanning' },
  { id: 'signal-tower', label: 'Signal Tower', category: 'Comms', workingHint: 'Broadcasting signal' },
  { id: 'radar-scanner', label: 'Radar Scanner', category: 'Research', workingHint: 'Sweeping radar' },
  { id: 'security-shield', label: 'Security Shield', category: 'Security', workingHint: 'Checking lock' },
  { id: 'observer-eye', label: 'Observer Eye', category: 'Research', workingHint: 'Scanning feed' },
  { id: 'builder-hammer', label: 'Builder Hammer', category: 'Engineering', workingHint: 'Building & forging' },
  { id: 'lab-flask', label: 'Lab Flask', category: 'Research', workingHint: 'Running experiments' },
  { id: 'data-matrix', label: 'Data Matrix', category: 'Research', workingHint: 'Processing matrix' },
  { id: 'beacon-tower', label: 'Beacon Tower', category: 'Comms', workingHint: 'Projecting signal' },
  { id: 'fast-dispatch', label: 'Fast Dispatch', category: 'Automation', workingHint: 'Sending update' },
  { id: 'balance-scales', label: 'Balance Scales', category: 'Planning', workingHint: 'Weighing options' },
  { id: 'monitor-pod', label: 'Monitor Pod', category: 'Security', workingHint: 'Tracking status' },
  { id: 'neural-net', label: 'Neural Network', category: 'Research', workingHint: 'Updating memory' },
  { id: 'scheduler-clock', label: 'Scheduler Clock', category: 'Automation', workingHint: 'Running schedule' },
  { id: 'web-browser', label: 'Web Browser', category: 'Automation', workingHint: 'Browsing page' },
] as const;

const ICON_META_MAP = new Map<string, AgentIconMeta>(AGENT_ICON_CATALOG.map((m) => [m.id, m]));

export function getAgentIconMeta(id?: string | null): AgentIconMeta {
  return (id && ICON_META_MAP.get(id)) || AGENT_ICON_CATALOG[0];
}

function renderIconArtwork(id: AgentIconId) {
  switch (id) {
    case 'terminal-dev':
      return (
        <>
          <rect x="6" y="6" width="20" height="13" rx="1.5" stroke="currentColor" strokeWidth="1.6" fill="currentColor" fillOpacity="0.1" />
          <line className="cc-anim-type-1" x1="9" y1="10" x2="21" y2="10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <line className="cc-anim-type-2" x1="9" y1="13" x2="18" y2="13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <line className="cc-anim-type-3" x1="9" y1="16" x2="15" y2="16" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <rect className="cc-anim-cursor-blink" x="19.5" y="14.5" width="2.5" height="2.4" fill="currentColor" />
          <path d="M5 22h22l1.5 4h-25L5 22Z" stroke="currentColor" strokeWidth="1.4" fill="currentColor" fillOpacity="0.1" />
          <rect className="cc-anim-key-1" x="8" y="23.4" width="3" height="1.3" fill="currentColor" />
          <rect className="cc-anim-key-2" x="12.5" y="23.4" width="3" height="1.3" fill="currentColor" />
          <rect className="cc-anim-key-3" x="17" y="23.4" width="3" height="1.3" fill="currentColor" />
          <rect className="cc-anim-key-1" x="21.5" y="23.4" width="2.5" height="1.3" fill="currentColor" />
        </>
      );

    case 'code-editor':
      return (
        <>
          <rect x="4.5" y="6" width="23" height="20" rx="1.5" stroke="currentColor" strokeWidth="1.5" fill="currentColor" fillOpacity="0.08" />
          <path d="M10.5 11.5L7.5 14.5L10.5 17.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M21.5 11.5L24.5 14.5L21.5 17.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          <line className="cc-anim-type-1" x1="12.5" y1="12" x2="19.5" y2="12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <line className="cc-anim-type-2" x1="12.5" y1="15.5" x2="18" y2="15.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <line className="cc-anim-type-3" x1="8" y1="21.5" x2="19" y2="21.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <rect className="cc-anim-cursor-blink" x="20.5" y="20" width="2.6" height="3" fill="currentColor" />
        </>
      );

    case 'strategy-map':
      return (
        <>
          <path d="M6 23h20l-2 3.5H8L6 23Z" stroke="currentColor" strokeWidth="1.4" fill="currentColor" fillOpacity="0.16" />
          <g className="cc-anim-spin">
            <polygon points="16,5.5 24,10 24,18 16,22.5 8,18 8,10" stroke="currentColor" strokeWidth="1.5" fill="currentColor" fillOpacity="0.09" />
            <circle cx="16" cy="5.5" r="1.4" fill="currentColor" />
            <circle cx="24" cy="18" r="1.4" fill="currentColor" />
            <circle cx="8" cy="18" r="1.4" fill="currentColor" />
          </g>
          <polygon className="cc-anim-pulse-1" points="16,10.5 19.8,14 16,17.5 12.2,14" fill="currentColor" opacity="0.85" />
        </>
      );

    case 'doc-writer':
      return (
        <>
          <rect x="6" y="6" width="16" height="20" rx="1.5" stroke="currentColor" strokeWidth="1.5" fill="currentColor" fillOpacity="0.08" />
          <line className="cc-anim-type-1" x1="9" y1="11" x2="19" y2="11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <line className="cc-anim-type-2" x1="9" y1="15" x2="18.5" y2="15" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <line className="cc-anim-type-3" x1="9" y1="19" x2="17" y2="19" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <g className="cc-anim-pen">
            <path d="M26 7c-3.5.5-6.5 3.5-7.5 7l-3.5 7.5 7.5-3.5c3.5-1 6.5-4 7-7.5L26 7Z" stroke="currentColor" strokeWidth="1.35" fill="currentColor" fillOpacity="0.24" />
            <line x1="15" y1="21.5" x2="24" y2="11.5" stroke="currentColor" strokeWidth="1.2" />
          </g>
        </>
      );

    case 'gear-engine':
      return (
        <>
          <g className="cc-anim-spin">
            <circle cx="12.5" cy="18.5" r="5" stroke="currentColor" strokeWidth="1.8" fill="currentColor" fillOpacity="0.14" />
            <path d="M12.5 11.2v2M12.5 23.8v2M5.2 18.5h2M17.8 18.5h2M7.3 13.3l1.4 1.4M16.3 22.3l1.4 1.4M17.7 13.3l-1.4 1.4M8.7 22.3l-1.4 1.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            <circle cx="12.5" cy="18.5" r="1.8" fill="currentColor" />
          </g>
          <g className="cc-anim-spin-rev">
            <circle cx="21.8" cy="10.2" r="3.4" stroke="currentColor" strokeWidth="1.6" fill="currentColor" fillOpacity="0.16" />
            <path d="M21.8 5v1.6M21.8 13.8v1.6M16.6 10.2h1.6M25.4 10.2h1.6M18.2 6.6l1.1 1.1M24.3 12.7l1.1 1.1M25.4 6.6l-1.1 1.1M19.3 12.7l-1.1 1.1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            <circle cx="21.8" cy="10.2" r="1.2" fill="currentColor" />
          </g>
        </>
      );

    case 'hover-bot':
      return (
        <g className="cc-anim-bob">
          <path d="M6 12l4 2M26 12l-4 2M8 22l4-2M24 22l-4-2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="16" cy="15.5" r="6.8" stroke="currentColor" strokeWidth="1.7" fill="currentColor" fillOpacity="0.12" />
          <circle cx="16" cy="15.5" r="3.2" stroke="currentColor" strokeWidth="1.2" />
          <circle className="cc-anim-eye-scan" cx="16" cy="15.5" r="1.45" fill="currentColor" />
          <line x1="16" y1="5.5" x2="16" y2="8.7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <circle className="cc-anim-pulse-1" cx="16" cy="4.8" r="1.4" fill="currentColor" />
        </g>
      );

    case 'signal-tower':
      return (
        <>
          <path d="M13 26l3-11 3 11M11.5 26h9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="16" cy="13.5" r="2.2" fill="currentColor" />
          <path className="cc-anim-wave-1" d="M11 9.5a6.5 6.5 0 0 0 0 8M21 9.5a6.5 6.5 0 0 1 0 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <path className="cc-anim-wave-2" d="M7.5 6.5a10.5 10.5 0 0 0 0 14M24.5 6.5a10.5 10.5 0 0 1 0 14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.7" />
        </>
      );

    case 'radar-scanner':
      return (
        <>
          <circle cx="16" cy="16" r="10.5" stroke="currentColor" strokeWidth="1.6" fill="currentColor" fillOpacity="0.08" />
          <circle cx="16" cy="16" r="6" stroke="currentColor" strokeWidth="1" opacity="0.55" />
          <line x1="16" y1="5.5" x2="16" y2="26.5" stroke="currentColor" strokeWidth="0.9" opacity="0.35" />
          <line x1="5.5" y1="16" x2="26.5" y2="16" stroke="currentColor" strokeWidth="0.9" opacity="0.35" />
          <g className="cc-anim-sweep">
            <line x1="16" y1="16" x2="23.5" y2="9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            <path d="M16 16 L23.5 9 A10.5 10.5 0 0 0 16 5.5 Z" fill="currentColor" opacity="0.22" />
          </g>
          <circle className="cc-anim-blip" cx="21" cy="11.5" r="2" fill="currentColor" />
          <circle cx="16" cy="16" r="1.4" fill="currentColor" />
        </>
      );

    case 'security-shield':
      return (
        <>
          <path d="M16 4l9 4v7.5c0 5.6-3.8 9.6-9 11.5-5.2-1.9-9-5.9-9-11.5V8l9-4Z" stroke="currentColor" strokeWidth="1.6" fill="currentColor" fillOpacity="0.1" />
          <g className="cc-anim-spin">
            <circle cx="16" cy="15" r="4.6" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3.2 2.2" />
            <circle cx="16" cy="10.4" r="1" fill="currentColor" />
          </g>
          <circle cx="16" cy="15" r="1.6" fill="currentColor" />
        </>
      );

    case 'observer-eye':
      return (
        <>
          <path d="M4.5 16C7.5 10.2 11.5 8 16 8s8.5 2.2 11.5 8c-3 5.8-7 8-11.5 8s-8.5-2.2-11.5-8Z" stroke="currentColor" strokeWidth="1.6" fill="currentColor" fillOpacity="0.09" />
          <circle cx="16" cy="16" r="4.4" stroke="currentColor" strokeWidth="1.4" />
          <g className="cc-anim-eye-scan">
            <circle cx="16" cy="16" r="2.1" fill="currentColor" />
            <circle cx="16.8" cy="15.2" r="0.65" fill="var(--bg-base)" />
          </g>
          <line x1="16" y1="4" x2="16" y2="6.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <line x1="16" y1="25.8" x2="16" y2="28" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </>
      );

    case 'builder-hammer':
      return (
        <>
          <path d="M7 20.5h15l2.5 2H19v3H10v-3H7v-2Z" stroke="currentColor" strokeWidth="1.5" fill="currentColor" fillOpacity="0.16" />
          <g className="cc-anim-hammer">
            <line x1="21" y1="19" x2="13.5" y2="10.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            <rect x="8.8" y="6.8" width="7.2" height="4.2" rx="0.8" transform="rotate(-38 12.4 8.9)" fill="currentColor" />
          </g>
          <g className="cc-anim-spark">
            <path d="M12.5 18.5l-2.5-2.5M14.5 18l1-3M16.5 18.5l2.5-1.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </g>
        </>
      );

    case 'lab-flask':
      return (
        <>
          <path d="M13 6h6M14 6v6L7.5 23.2A1.8 1.8 0 0 0 9.1 26h13.8a1.8 1.8 0 0 0 1.6-2.8L18 12V6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M10.2 19.5h11.6l2.4 4.2a.8.8 0 0 1-.7 1.2H8.5a.8.8 0 0 1-.7-1.2l2.4-4.2Z" fill="currentColor" opacity="0.28" />
          <circle className="cc-anim-bubble-1" cx="14" cy="18" r="1.4" fill="currentColor" />
          <circle className="cc-anim-bubble-2" cx="18.2" cy="16.5" r="1.15" fill="currentColor" />
          <circle className="cc-anim-pulse-1" cx="16" cy="9.5" r="1" fill="currentColor" />
        </>
      );

    case 'data-matrix':
      return (
        <>
          <rect className="cc-anim-matrix-1" x="6" y="6" width="5.2" height="5.2" rx="0.8" fill="currentColor" />
          <rect className="cc-anim-matrix-2" x="13.4" y="6" width="5.2" height="5.2" rx="0.8" fill="currentColor" />
          <rect className="cc-anim-matrix-3" x="20.8" y="6" width="5.2" height="5.2" rx="0.8" fill="currentColor" />
          <rect className="cc-anim-matrix-3" x="6" y="13.4" width="5.2" height="5.2" rx="0.8" fill="currentColor" />
          <rect className="cc-anim-matrix-1" x="13.4" y="13.4" width="5.2" height="5.2" rx="0.8" fill="currentColor" />
          <rect className="cc-anim-matrix-2" x="20.8" y="13.4" width="5.2" height="5.2" rx="0.8" fill="currentColor" />
          <rect className="cc-anim-matrix-2" x="6" y="20.8" width="5.2" height="5.2" rx="0.8" fill="currentColor" />
          <rect className="cc-anim-matrix-3" x="13.4" y="20.8" width="5.2" height="5.2" rx="0.8" fill="currentColor" />
          <rect className="cc-anim-matrix-1" x="20.8" y="20.8" width="5.2" height="5.2" rx="0.8" fill="currentColor" />
        </>
      );

    case 'beacon-tower':
      return (
        <>
          <g className="cc-anim-spin">
            <polygon points="16,13 6,8 6,18" fill="currentColor" opacity="0.22" />
            <polygon points="16,13 26,8 26,18" fill="currentColor" opacity="0.22" />
          </g>
          <path d="M12.5 26l1.5-10h4l1.5 10M10.5 26h11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          <polygon className="cc-anim-pulse-1" points="16,5 17.8,9.8 22.5,11.5 17.8,13.2 16,18 14.2,13.2 9.5,11.5 14.2,9.8" fill="currentColor" />
        </>
      );

    case 'fast-dispatch':
      return (
        <>
          <path className="cc-anim-wing-l" d="M15 16L4.5 9.5l3 6.5-2.5 4.5L15 17.5" stroke="currentColor" strokeWidth="1.5" fill="currentColor" fillOpacity="0.2" strokeLinejoin="round" />
          <path className="cc-anim-wing-r" d="M17 16L27.5 9.5l-3 6.5 2.5 4.5L17 17.5" stroke="currentColor" strokeWidth="1.5" fill="currentColor" fillOpacity="0.2" strokeLinejoin="round" />
          <polygon points="16,9 18.8,16 16,23 13.2,16" stroke="currentColor" strokeWidth="1.4" fill="currentColor" fillOpacity="0.85" />
          <line className="cc-anim-type-1" x1="12" y1="26" x2="20" y2="26" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </>
      );

    case 'balance-scales':
      return (
        <>
          <line x1="16" y1="7" x2="16" y2="25" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <line x1="10.5" y1="25" x2="21.5" y2="25" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <g className="cc-anim-tilt">
            <line x1="6.5" y1="11.5" x2="25.5" y2="11.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            <path d="M6.5 11.5L4 17.5h5L6.5 11.5Z" stroke="currentColor" strokeWidth="1.2" fill="currentColor" fillOpacity="0.18" />
            <path d="M25.5 11.5L23 17.5h5l-2.5-6Z" stroke="currentColor" strokeWidth="1.2" fill="currentColor" fillOpacity="0.18" />
          </g>
          <circle cx="16" cy="7" r="1.5" fill="currentColor" />
        </>
      );

    case 'monitor-pod':
      return (
        <>
          <path d="M6.5 25v-3.5a9.5 9.5 0 0 1 19 0V25H6.5Z" stroke="currentColor" strokeWidth="1.6" fill="currentColor" fillOpacity="0.12" />
          <g className="cc-anim-pod">
            <line x1="14" y1="14" x2="14" y2="6.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            <line x1="18" y1="14" x2="18" y2="6.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            <circle cx="16" cy="17" r="4.2" stroke="currentColor" strokeWidth="1.5" fill="var(--bg-base)" />
          </g>
          <circle className="cc-anim-blip" cx="16" cy="17" r="1.8" fill="currentColor" />
        </>
      );

    case 'neural-net':
      return (
        <>
          <path d="M16 6l8 5v10l-8 5-8-5V11l8-5ZM16 6v10M8 11l8 5 8-5M8 21l8-5 8 5" stroke="currentColor" strokeWidth="1.2" opacity="0.65" />
          <circle className="cc-anim-pulse-1" cx="16" cy="6" r="2.2" fill="currentColor" />
          <circle className="cc-anim-pulse-2" cx="24" cy="11" r="2.1" fill="currentColor" />
          <circle className="cc-anim-pulse-1" cx="24" cy="21" r="2.1" fill="currentColor" />
          <circle className="cc-anim-pulse-2" cx="16" cy="26" r="2.2" fill="currentColor" />
          <circle className="cc-anim-pulse-1" cx="8" cy="21" r="2.1" fill="currentColor" />
          <circle className="cc-anim-pulse-2" cx="8" cy="11" r="2.1" fill="currentColor" />
          <circle cx="16" cy="16" r="2.6" fill="currentColor" />
        </>
      );

    case 'scheduler-clock':
      return (
        <>
          <circle cx="16" cy="16" r="10" stroke="currentColor" strokeWidth="1.7" fill="currentColor" fillOpacity="0.09" />
          <path d="M16 6.5v2M16 23.5v2M6.5 16h2M23.5 16h2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <line className="cc-anim-clock-slow" x1="16" y1="16" x2="16" y2="10.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <line className="cc-anim-clock-fast" x1="16" y1="16" x2="22" y2="16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="16" cy="16" r="1.6" fill="currentColor" />
        </>
      );

    case 'web-browser':
      return (
        <>
          <rect x="4.5" y="6.5" width="23" height="19" rx="1.5" stroke="currentColor" strokeWidth="1.5" fill="currentColor" fillOpacity="0.08" />
          <line x1="4.5" y1="11.5" x2="27.5" y2="11.5" stroke="currentColor" strokeWidth="1.3" />
          <circle cx="8" cy="9" r="0.95" fill="currentColor" />
          <circle cx="11" cy="9" r="0.95" fill="currentColor" />
          <circle className="cc-anim-blip" cx="19" cy="18.5" r="3" stroke="currentColor" strokeWidth="1.1" fill="none" />
          <path className="cc-anim-pointer" d="M15 14l1.5 9.2 2.4-2.5 3.6.7L15 14Z" fill="currentColor" stroke="var(--bg-base)" strokeWidth="0.6" strokeLinejoin="round" />
        </>
      );
  }
}

interface AgentAvatarIconProps {
  icon?: AgentIconId | string | null;
  status?: AgentStatus;
  size?: number;
  showBadge?: boolean;
  className?: string;
}

function pipClass(status: AgentStatus): string {
  switch (status) {
    case 'executing':
      return 'pip-executing';
    case 'awaiting_auth':
      return 'pip-awaiting';
    case 'offline':
      return 'pip-offline';
    default:
      return 'pip-idle';
  }
}

export function AgentAvatarIcon({
  icon,
  status = 'idle',
  size = 30,
  showBadge = false,
  className = '',
}: AgentAvatarIconProps) {
  const meta = getAgentIconMeta(icon);
  const svgSize = Math.round(size * 0.78);
  const badgeSize = Math.max(7, Math.round(size * 0.25));

  return (
    <span
      className={`cc-avatar cc-avatar--${status} control-radius shrink-0 ${className}`}
      style={{ width: size, height: size }}
      title={`${meta.label}${status === 'executing' ? ` — ${meta.workingHint}` : ''}`}
      data-icon-id={meta.id}
      data-status={status}
    >
      <svg
        viewBox="0 0 32 32"
        width={svgSize}
        height={svgSize}
        fill="none"
        aria-hidden="true"
      >
        {renderIconArtwork(meta.id)}
      </svg>
      {showBadge && (
        <span
          className={`rounded-full ${pipClass(status)}`}
          style={{
            position: 'absolute',
            right: -1,
            bottom: -1,
            width: badgeSize,
            height: badgeSize,
            border: '1.5px solid var(--bg-base)',
          }}
        />
      )}
    </span>
  );
}
