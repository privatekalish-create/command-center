import type { AgentIconId, AgentStatus } from '@command-center/shared';
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  composePortraitFrame,
  getPortraitTickIntervalMs,
  PORTRAIT_FRAMES_PER_STATE,
  PORTRAIT_NATIVE_SIZE,
  PORTRAIT_UPDATED_EVENT,
  resolveAgentPortrait,
  type PixelPortraitConfig,
  type PortraitAgentLike,
  type PortraitMotionMode,
  type PortraitState,
} from '../../lib/pixelPortraits/index.js';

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

export interface AgentAvatarIconProps {
  /** Agent record or minimal slice used to resolve stored/mirrored/preset/seeded pixel portrait. */
  agent?: (PortraitAgentLike & { status?: AgentStatus }) | null;
  /** Optional explicit portrait config override (used by PortraitStudio live preview). */
  portraitConfig?: PixelPortraitConfig | null;
  /** Legacy icon ID used for SVG fallback and seeded character salt. */
  icon?: AgentIconId | string | null;
  /** Agent status mapped to idle | working | waiting | error. */
  status?: AgentStatus;
  /** Optional explicit portrait animation state override (e.g. Studio 'error' preview). */
  portraitState?: PortraitState;
  size?: number;
  showBadge?: boolean;
  /** Freeze animation on frame 0 (e.g. historical 20px past-message avatars). */
  freeze?: boolean;
  /** Force legacy static SVG rendering (also triggered automatically if sprite fails to load). */
  forceSvgFallback?: boolean;
  /** Optional click handler (e.g. opens AgentModal directly to Portrait Studio). */
  onClick?: (e: MouseEvent<HTMLButtonElement | HTMLSpanElement>) => void;
  title?: string;
  className?: string;
}

type AvatarMotionMode = PortraitMotionMode;

const MAX_FRAME_CACHE_ENTRIES = 160;

const layeredFrameCache = new Map<string, ImageData>();

function buildFrameCacheKey(
  config: PixelPortraitConfig,
  state: PortraitState,
  frameIndex: number,
): string {
  const { layers, palette } = config;
  return [
    palette.id,
    palette.colors.join(','),
    layers.bodyTone,
    layers.eyes,
    layers.hairStyle,
    layers.hairColor,
    layers.outfit,
    layers.outfitColor,
    layers.accessory,
    state,
    frameIndex,
  ].join('|');
}

function getCachedLayeredImageData(
  ctx: CanvasRenderingContext2D,
  config: PixelPortraitConfig,
  state: PortraitState,
  frameIndex: number,
): ImageData {
  const key = buildFrameCacheKey(config, state, frameIndex);
  const existing = layeredFrameCache.get(key);
  if (existing) {
    return existing;
  }

  const composed = composePortraitFrame(config, state, frameIndex);
  let imageData: ImageData;
  if (typeof ImageData !== 'undefined') {
    imageData = new ImageData(
      new Uint8ClampedArray(composed.rgba),
      PORTRAIT_NATIVE_SIZE,
      PORTRAIT_NATIVE_SIZE,
    );
  } else {
    imageData = ctx.createImageData(PORTRAIT_NATIVE_SIZE, PORTRAIT_NATIVE_SIZE);
    imageData.data.set(composed.rgba);
  }

  if (layeredFrameCache.size >= MAX_FRAME_CACHE_ENTRIES) {
    const oldestKey = layeredFrameCache.keys().next().value;
    if (oldestKey !== undefined) {
      layeredFrameCache.delete(oldestKey);
    }
  }
  layeredFrameCache.set(key, imageData);
  return imageData;
}

// ----------------------------------------------------------------------------
// Shared Global Observers & Ticker Pool (single timer per fps interval)
// ----------------------------------------------------------------------------

function readAvatarMotionMode(): AvatarMotionMode {
  if (typeof document === 'undefined') return 'full';
  const attr = document.documentElement.getAttribute('data-avatar-motion');
  if (attr === 'static' || attr === 'subtle') return attr;
  return 'full';
}

const motionListeners = new Set<(mode: AvatarMotionMode) => void>();
let motionObserver: MutationObserver | null = null;

function subscribeAvatarMotion(cb: (mode: AvatarMotionMode) => void): () => void {
  motionListeners.add(cb);
  if (
    !motionObserver &&
    typeof document !== 'undefined' &&
    typeof MutationObserver !== 'undefined'
  ) {
    motionObserver = new MutationObserver(() => {
      const mode = readAvatarMotionMode();
      for (const listener of motionListeners) {
        listener(mode);
      }
    });
    motionObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-avatar-motion'],
    });
  }
  return () => {
    motionListeners.delete(cb);
    if (motionListeners.size === 0 && motionObserver) {
      motionObserver.disconnect();
      motionObserver = null;
    }
  };
}

function readReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const reducedMotionListeners = new Set<(reduced: boolean) => void>();
let reducedMotionMql: MediaQueryList | null = null;
let reducedMotionHandler: ((e: MediaQueryListEvent) => void) | null = null;

function subscribeReducedMotion(cb: (reduced: boolean) => void): () => void {
  reducedMotionListeners.add(cb);
  if (
    !reducedMotionMql &&
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function'
  ) {
    reducedMotionMql = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedMotionHandler = (ev: MediaQueryListEvent) => {
      for (const listener of reducedMotionListeners) {
        listener(ev.matches);
      }
    };
    if (typeof reducedMotionMql.addEventListener === 'function') {
      reducedMotionMql.addEventListener('change', reducedMotionHandler);
    } else if (typeof reducedMotionMql.addListener === 'function') {
      reducedMotionMql.addListener(reducedMotionHandler);
    }
  }
  return () => {
    reducedMotionListeners.delete(cb);
    if (reducedMotionListeners.size === 0 && reducedMotionMql && reducedMotionHandler) {
      if (typeof reducedMotionMql.removeEventListener === 'function') {
        reducedMotionMql.removeEventListener('change', reducedMotionHandler);
      } else if (typeof reducedMotionMql.removeListener === 'function') {
        reducedMotionMql.removeListener(reducedMotionHandler);
      }
      reducedMotionMql = null;
      reducedMotionHandler = null;
    }
  };
}

function readDocumentHidden(): boolean {
  return typeof document !== 'undefined' ? document.hidden : false;
}

const visibilityListeners = new Set<(hidden: boolean) => void>();
let visibilityHandlerAttached = false;

function onDocumentVisibilityChange() {
  const hidden = readDocumentHidden();
  for (const listener of visibilityListeners) {
    listener(hidden);
  }
}

function subscribeDocumentHidden(cb: (hidden: boolean) => void): () => void {
  visibilityListeners.add(cb);
  if (!visibilityHandlerAttached && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onDocumentVisibilityChange);
    visibilityHandlerAttached = true;
  }
  return () => {
    visibilityListeners.delete(cb);
    if (
      visibilityListeners.size === 0 &&
      visibilityHandlerAttached &&
      typeof document !== 'undefined'
    ) {
      document.removeEventListener('visibilitychange', onDocumentVisibilityChange);
      visibilityHandlerAttached = false;
    }
  };
}

const intersectionCallbacks = new WeakMap<Element, (visible: boolean) => void>();
let sharedIntersectionObserver: IntersectionObserver | null = null;

function observeElementVisibility(
  element: Element,
  cb: (visible: boolean) => void,
): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    cb(true);
    return () => {};
  }
  if (!sharedIntersectionObserver) {
    sharedIntersectionObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const listener = intersectionCallbacks.get(entry.target);
          if (listener) {
            listener(entry.isIntersecting);
          }
        }
      },
      { threshold: 0 },
    );
  }
  intersectionCallbacks.set(element, cb);
  sharedIntersectionObserver.observe(element);
  return () => {
    intersectionCallbacks.delete(element);
    sharedIntersectionObserver?.unobserve(element);
  };
}

interface TickerBucket {
  timerId: ReturnType<typeof setInterval>;
  listeners: Set<() => void>;
}

const tickerBuckets = new Map<number, TickerBucket>();

function subscribePortraitTick(
  state: PortraitState,
  motionMode: AvatarMotionMode,
  cb: () => void,
): () => void {
  const intervalMs = getPortraitTickIntervalMs(state, motionMode);
  if (!intervalMs) {
    return () => {};
  }
  let bucket = tickerBuckets.get(intervalMs);
  if (!bucket) {
    const listeners = new Set<() => void>();
    const timerId = setInterval(() => {
      for (const listener of listeners) {
        listener();
      }
    }, intervalMs);
    bucket = { timerId, listeners };
    tickerBuckets.set(intervalMs, bucket);
  }
  bucket.listeners.add(cb);

  return () => {
    const current = tickerBuckets.get(intervalMs);
    if (!current) return;
    current.listeners.delete(cb);
    if (current.listeners.size === 0) {
      clearInterval(current.timerId);
      tickerBuckets.delete(intervalMs);
    }
  };
}

function mapStatusToPortraitState(status: AgentStatus | undefined): PortraitState {
  switch (status) {
    case 'executing':
      return 'working';
    case 'awaiting_auth':
      return 'waiting';
    case 'offline':
      return 'error';
    default:
      return 'idle';
  }
}

function drawCustomSpriteFrame(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  config: PixelPortraitConfig,
  state: PortraitState,
  frameIndex: number,
): void {
  const f = frameIndex % PORTRAIT_FRAMES_PER_STATE;
  const outline = config.palette.colors[config.palette.slots.outline] ?? '#0c0d14';
  const bgDark = config.palette.colors[config.palette.slots.bgDark] ?? '#1a1d26';
  const skinMid = config.palette.colors[config.palette.slots.skinMid] ?? '#e5ae8d';
  const skinLight = config.palette.colors[config.palette.slots.skinLight] ?? '#ffd4b8';
  const accentBright = config.palette.colors[config.palette.slots.accentBright] ?? '#f0a83a';
  const eyeWhite = config.palette.colors[config.palette.slots.eyeWhite] ?? '#f4f6fb';
  const steelMid = config.palette.colors[19] ?? '#5b6577';
  const alertCrimson = config.palette.colors[21] ?? '#e34857';

  ctx.clearRect(0, 0, PORTRAIT_NATIVE_SIZE, PORTRAIT_NATIVE_SIZE);
  ctx.fillStyle = bgDark;
  ctx.fillRect(0, 0, PORTRAIT_NATIVE_SIZE, PORTRAIT_NATIVE_SIZE);

  let dx = 0;
  let dy = 0;
  if (state === 'idle') {
    dy = 0;
  } else if (state === 'working') {
    dy = f === 1 || f === 3 ? 1 : 0;
  } else if (state === 'waiting') {
    dy = f === 2 ? 1 : 0;
  } else if (state === 'error') {
    dx = f === 1 ? 1 : 0;
    dy = f === 1 ? 1 : 0;
  }

  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, dx, dy, PORTRAIT_NATIVE_SIZE, PORTRAIT_NATIVE_SIZE);

  if (state === 'working') {
    // Desk edge + mini pixel keyboard (y = 43..47)
    ctx.fillStyle = outline;
    ctx.fillRect(10, 43, 28, 5);
    ctx.fillRect(6, 44, 36, 4);
    ctx.fillStyle = steelMid;
    ctx.fillRect(11, 44, 26, 3);
    ctx.fillStyle = eyeWhite;
    for (let kx = 13; kx <= 33; kx += 4) {
      ctx.fillRect(kx, 44, 2, 1);
    }
    ctx.fillStyle = accentBright;
    ctx.fillRect(19, 45, 10, 1);

    // Alternating left/right pixel typing hands
    const drawHand = (hx: number, hy: number) => {
      ctx.fillStyle = outline;
      ctx.fillRect(hx, hy, 6, 4);
      ctx.fillStyle = skinMid;
      ctx.fillRect(hx + 1, hy + 1, 4, 2);
      ctx.fillStyle = skinLight;
      ctx.fillRect(hx + 2, hy + 1, 2, 1);
    };

    if (f === 0) {
      drawHand(13, 42); // left down
      drawHand(29, 40); // right up
      ctx.fillStyle = eyeWhite;
      ctx.fillRect(17, 44, 2, 1);
    } else if (f === 1) {
      drawHand(15, 41); // both tap/mid
      drawHand(27, 41);
      ctx.fillStyle = accentBright;
      ctx.fillRect(21, 44, 2, 1);
    } else if (f === 2) {
      drawHand(13, 40); // left up
      drawHand(29, 42); // right down
      ctx.fillStyle = eyeWhite;
      ctx.fillRect(29, 44, 2, 1);
    } else {
      drawHand(14, 41); // alternate tap
      drawHand(28, 41);
      ctx.fillStyle = accentBright;
      ctx.fillRect(25, 44, 2, 1);
    }
  } else if (state === 'waiting') {
    ctx.fillStyle = f === 2 ? '#ffffff' : accentBright;
    ctx.fillRect(40, 7, 2, 2);
    if (f === 2) {
      ctx.fillStyle = accentBright;
      ctx.fillRect(39, 7, 1, 1);
      ctx.fillRect(42, 7, 1, 1);
    }
  } else if (state === 'error') {
    if (f === 1 || f === 3) {
      ctx.strokeStyle = alertCrimson;
      ctx.lineWidth = 1;
      ctx.strokeRect(1.5, 1.5, PORTRAIT_NATIVE_SIZE - 3, PORTRAIT_NATIVE_SIZE - 3);
    }
    ctx.fillStyle = f % 2 === 0 ? alertCrimson : accentBright;
    ctx.fillRect(40, 7, 2, 2);
  }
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
  agent,
  portraitConfig,
  icon,
  status,
  portraitState,
  size = 30,
  showBadge = false,
  freeze = false,
  forceSvgFallback = false,
  onClick,
  title,
  className = '',
}: AgentAvatarIconProps) {
  const effectiveStatus: AgentStatus = status ?? agent?.status ?? 'idle';
  const meta = getAgentIconMeta(icon ?? agent?.icon);
  const resolvedState: PortraitState = portraitState ?? mapStatusToPortraitState(effectiveStatus);

  const wrapperRef = useRef<HTMLSpanElement | HTMLButtonElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [portraitRevision, setPortraitRevision] = useState(0);
  const [motionMode, setMotionMode] = useState<AvatarMotionMode>(() => readAvatarMotionMode());
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => readReducedMotion());
  const [docHidden, setDocHidden] = useState<boolean>(() => readDocumentHidden());
  const [isVisible, setIsVisible] = useState<boolean>(true);
  const [frameTick, setFrameTick] = useState<number>(0);

  const [contextFailed, setContextFailed] = useState<boolean>(false);
  const [compositionFailed, setCompositionFailed] = useState<boolean>(false);
  const [customImgState, setCustomImgState] = useState<{
    url: string;
    img: HTMLImageElement | null;
    failed: boolean;
  } | null>(null);

  // Subscribe to localStorage portrait updates for immediate re-render
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const agentId = agent?.id;
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string }> | undefined)?.detail;
      if (!detail?.agentId || (agentId && detail.agentId === agentId)) {
        setPortraitRevision((r) => r + 1);
      }
    };
    window.addEventListener(PORTRAIT_UPDATED_EVENT, handler);
    return () => window.removeEventListener(PORTRAIT_UPDATED_EVENT, handler);
  }, [agent?.id]);

  // Subscribe to global motion mode, reduced-motion, visibilitychange, and viewport visibility
  useEffect(() => subscribeAvatarMotion(setMotionMode), []);
  useEffect(() => subscribeReducedMotion(setReducedMotion), []);
  useEffect(() => subscribeDocumentHidden(setDocHidden), []);

  const isInteractive = Boolean(onClick);

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    return observeElementVisibility(el, setIsVisible);
  }, [isInteractive]);

  const resolvedConfig = useMemo<PixelPortraitConfig>(() => {
    if (portraitConfig) return portraitConfig;
    if (agent) return resolveAgentPortrait(agent);
    return resolveAgentPortrait({ icon: meta.id });
  }, [
    portraitConfig,
    agent?.id,
    agent?.slug,
    agent?.name,
    agent?.role,
    agent?.icon,
    agent?.toolPolicy,
    meta.id,
    portraitRevision,
  ]);

  const customUrl = resolvedConfig.customSpriteDataUrl ?? null;

  // Reset transient canvas/composition errors when config or fallback override changes
  useEffect(() => {
    setContextFailed(false);
    setCompositionFailed(false);
  }, [resolvedConfig, forceSvgFallback]);

  // Decode customSpriteDataUrl into an Image (or trigger SVG fallback on error)
  useEffect(() => {
    if (!customUrl || forceSvgFallback || typeof Image === 'undefined') {
      setCustomImgState(null);
      return;
    }
    let cancelled = false;
    const img = new Image();
    setCustomImgState({ url: customUrl, img: null, failed: false });
    img.onload = () => {
      if (!cancelled) {
        setCustomImgState({ url: customUrl, img, failed: false });
      }
    };
    img.onerror = () => {
      if (!cancelled) {
        setCustomImgState({ url: customUrl, img: null, failed: true });
      }
    };
    img.src = customUrl;
    return () => {
      cancelled = true;
    };
  }, [customUrl, forceSvgFallback]);

  const customDecodeFailed = Boolean(
    customUrl && customImgState?.url === customUrl && customImgState.failed,
  );
  const useSvgFallback =
    forceSvgFallback || contextFailed || compositionFailed || customDecodeFailed;

  const isFrozen =
    Boolean(freeze) ||
    motionMode === 'static' ||
    reducedMotion ||
    !isVisible ||
    docHidden;

  const frameIndex = isFrozen ? 0 : frameTick % PORTRAIT_FRAMES_PER_STATE;

  // Subscribe to shared ticker only when live, visible, non-frozen, and using canvas
  useEffect(() => {
    if (isFrozen || useSvgFallback) {
      setFrameTick(0);
      return;
    }
    return subscribePortraitTick(resolvedState, motionMode, () => {
      setFrameTick((prev) => (prev + 1) % PORTRAIT_FRAMES_PER_STATE);
    });
  }, [isFrozen, motionMode, resolvedState, useSvgFallback]);

  // Draw current frame onto the 48x48 pixelated <canvas>
  useEffect(() => {
    if (useSvgFallback) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setContextFailed(true);
      return;
    }

    if (customUrl) {
      if (customImgState?.url === customUrl && customImgState.img) {
        try {
          drawCustomSpriteFrame(ctx, customImgState.img, resolvedConfig, resolvedState, frameIndex);
        } catch {
          setCompositionFailed(true);
        }
      }
      return;
    }

    try {
      const imageData = getCachedLayeredImageData(
        ctx,
        resolvedConfig,
        resolvedState,
        frameIndex,
      );
      ctx.putImageData(imageData, 0, 0);
    } catch {
      setCompositionFailed(true);
    }
  }, [
    useSvgFallback,
    customUrl,
    customImgState,
    resolvedConfig,
    resolvedState,
    frameIndex,
  ]);

  const svgSize = Math.round(size * 0.78);
  const badgeSize = Math.max(7, Math.round(size * 0.25));
  const resolvedTitle =
    title ??
    `${agent?.name ? `${agent.name} — ` : ''}${meta.label}${effectiveStatus === 'executing' ? ` — ${meta.workingHint}` : ''}`;

  const baseClassName = `cc-avatar cc-avatar--${effectiveStatus}${onClick ? ' cc-avatar--interactive' : ''} control-radius shrink-0 ${className}`;

  const innerContent = (
    <>
      {useSvgFallback ? (
        <svg
          viewBox="0 0 32 32"
          width={svgSize}
          height={svgSize}
          fill="none"
          aria-hidden="true"
          data-portrait-fallback="svg"
        >
          {renderIconArtwork(meta.id)}
        </svg>
      ) : (
        <canvas
          ref={canvasRef}
          width={PORTRAIT_NATIVE_SIZE}
          height={PORTRAIT_NATIVE_SIZE}
          className="cc-pixel-portrait"
          style={{ width: '100%', height: '100%', imageRendering: 'pixelated' }}
          aria-hidden="true"
          data-portrait-state={resolvedState}
          data-portrait-frame={frameIndex}
          data-portrait-frozen={isFrozen ? 'true' : 'false'}
          data-portrait-source={resolvedConfig.meta.source}
          data-portrait-preset={resolvedConfig.meta.presetId ?? ''}
        />
      )}
      {showBadge && (
        <span
          className={`rounded-full ${pipClass(effectiveStatus)}`}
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
    </>
  );

  if (onClick) {
    return (
      <button
        ref={(node) => {
          wrapperRef.current = node;
        }}
        type="button"
        onClick={onClick}
        className={baseClassName}
        style={{ width: size, height: size }}
        title={resolvedTitle}
        aria-label={title ?? `Customize ${agent?.name ?? meta.label} portrait`}
        data-icon-id={meta.id}
        data-status={effectiveStatus}
        data-portrait-fallback={useSvgFallback ? 'svg' : undefined}
      >
        {innerContent}
      </button>
    );
  }

  return (
    <span
      ref={(node) => {
        wrapperRef.current = node;
      }}
      className={baseClassName}
      style={{ width: size, height: size }}
      title={resolvedTitle}
      data-icon-id={meta.id}
      data-status={effectiveStatus}
      data-portrait-fallback={useSvgFallback ? 'svg' : undefined}
    >
      {innerContent}
    </span>
  );
}
