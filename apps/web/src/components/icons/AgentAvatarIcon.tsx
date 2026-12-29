import {
  isAgentActivityTypingPhase,
  type AgentActivityPhase,
  type AgentIconId,
  type AgentStatus,
} from '@command-center/shared';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  PORTRAIT_3D_STORAGE_KEY,
  PORTRAIT_3D_UPDATED_EVENT,
  getPortrait3dModelMeta,
  portrait3dRenderer,
  resolveAgentPortrait3dModelId,
  type Portrait3dAgentLike,
  type Portrait3dModelId,
  type Portrait3dState,
} from '../../lib/portraits3d/index.js';

export interface AgentAvatarIconProps {
  /** Agent record or minimal slice used to resolve stored/mirrored/default 3D portrait model. */
  agent?: (Portrait3dAgentLike & { status?: AgentStatus; icon?: AgentIconId | string | null }) | null;
  /** Optional explicit 3D model override (e.g. PortraitStudio gallery / preview). */
  modelId?: Portrait3dModelId;
  /** Optional legacy icon prop kept for backward compatibility (ignored by 3D renderer). */
  icon?: AgentIconId | string | null;
  /** Agent status mapped to idle | working | waiting_approval | offline. */
  status?: AgentStatus;
  /** Optional live turn activity phase (e.g. thinking | working | writing | waiting_approval). */
  activityPhase?: AgentActivityPhase | null;
  /** Optional explicit typing override; suppressed automatically on waiting_approval, offline, freeze, or terminal phases. */
  typing?: boolean;
  /** Optional explicit 3D animation state override (e.g. Studio state preview). */
  portraitState?: Portrait3dState;
  /** Per-agent pending approvals count; >0 triggers waiting_approval animation state. */
  pendingApprovalsCount?: number;
  size?: number;
  showBadge?: boolean;
  /** Freeze animation on a deterministic pose (e.g. historical 20px message avatars). */
  freeze?: boolean;
  /** Enable interactive pointer drag-to-orbit inspection on the 3D portrait canvas. */
  interactiveOrbit?: boolean;
  /** Controlled orbit yaw (radians) when interactiveOrbit is enabled. */
  orbitYaw?: number;
  /** Controlled orbit pitch (radians) when interactiveOrbit is enabled. */
  orbitPitch?: number;
  /** Optional callback notified whenever user drags to orbit. */
  onOrbitChange?: (yaw: number, pitch: number) => void;
  /** Optional click handler (e.g. opens AgentModal directly to Portrait Studio). */
  onClick?: (e: MouseEvent<HTMLButtonElement | HTMLSpanElement>) => void;
  title?: string;
  className?: string;
}

function pipClass(status: AgentStatus, effectiveState: Portrait3dState): string {
  if (status === 'offline') return 'pip-offline';
  if (effectiveState === 'waiting_approval' || status === 'awaiting_auth') return 'pip-awaiting';
  if (effectiveState === 'working' || status === 'executing') return 'pip-executing';
  return 'pip-idle';
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function AgentAvatarIcon({
  agent,
  modelId,
  status,
  activityPhase,
  typing,
  portraitState,
  pendingApprovalsCount = 0,
  size = 30,
  showBadge = false,
  freeze = false,
  interactiveOrbit = false,
  orbitYaw = 0,
  orbitPitch = 0,
  onOrbitChange,
  onClick,
  title,
  className = '',
}: AgentAvatarIconProps) {
  const effectiveStatus: AgentStatus = status ?? agent?.status ?? 'idle';
  const isOffline = effectiveStatus === 'offline';
  const isTerminalPhase =
    activityPhase === 'completed' ||
    activityPhase === 'limit_reached' ||
    activityPhase === 'stopped' ||
    activityPhase === 'error';
  const isWaitingApproval =
    pendingApprovalsCount > 0 ||
    effectiveStatus === 'awaiting_auth' ||
    activityPhase === 'waiting_approval';
  const effectiveState: Portrait3dState =
    portraitState ??
    (isWaitingApproval
      ? 'waiting_approval'
      : !isOffline &&
          !isTerminalPhase &&
          (isAgentActivityTypingPhase(activityPhase) || effectiveStatus === 'executing')
        ? 'working'
        : 'idle');
  const isTyping =
    !freeze &&
    !isOffline &&
    !isTerminalPhase &&
    !isWaitingApproval &&
    effectiveState === 'working' &&
    (typing ?? true);

  const [portraitRevision, setPortraitRevision] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const slotIdRef = useRef<string | null>(null);

  const orbitRef = useRef<{ yaw: number; pitch: number }>({
    yaw: orbitYaw,
    pitch: orbitPitch,
  });
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startYaw: number;
    startPitch: number;
  } | null>(null);
  const [dragging, setDragging] = useState(false);

  // Sync controlled orbit resets (e.g. Reset View button)
  useEffect(() => {
    orbitRef.current = { yaw: orbitYaw, pitch: orbitPitch };
    if (slotIdRef.current) {
      portrait3dRenderer.setSlotOrbit(slotIdRef.current, orbitYaw, orbitPitch);
    }
  }, [orbitYaw, orbitPitch]);

  // Listen to same-tab custom event and cross-tab storage updates for immediate refresh
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const agentId = agent?.id;
    const handleCustom = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string }> | undefined)?.detail;
      if (!detail?.agentId || !agentId || detail.agentId === agentId) {
        setPortraitRevision((r) => r + 1);
      }
    };
    const handleStorage = (ev: StorageEvent) => {
      if (ev.key === null || ev.key === PORTRAIT_3D_STORAGE_KEY) {
        setPortraitRevision((r) => r + 1);
      }
    };
    window.addEventListener(PORTRAIT_3D_UPDATED_EVENT, handleCustom);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(PORTRAIT_3D_UPDATED_EVENT, handleCustom);
      window.removeEventListener('storage', handleStorage);
    };
  }, [agent?.id]);

  const effectiveModelId = useMemo<Portrait3dModelId>(() => {
    if (modelId) return modelId;
    return resolveAgentPortrait3dModelId(agent);
  }, [
    modelId,
    agent?.id,
    agent?.slug,
    agent?.name,
    agent?.role,
    agent?.toolPolicy,
    portraitRevision,
  ]);

  const modelMeta = useMemo(
    () => getPortrait3dModelMeta(effectiveModelId),
    [effectiveModelId],
  );

  const isClickable = Boolean(onClick);

  // Register and clean up WebGL renderer slot (re-register if root element swaps between <button> and <span>)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const slotId = portrait3dRenderer.registerSlot({
      canvas,
      modelId: effectiveModelId,
      state: effectiveState,
      typing: isTyping,
      offline: isOffline,
      freeze,
      orbitYaw: orbitRef.current.yaw,
      orbitPitch: orbitRef.current.pitch,
    });
    slotIdRef.current = slotId;
    return () => {
      slotIdRef.current = null;
      portrait3dRenderer.unregisterSlot(slotId);
    };
    // Re-register on mount/unmount or root tag switch (<button> <-> <span>); prop updates go through updateSlot below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isClickable]);

  // Push live prop updates into the registered slot without tearing down WebGL state
  useEffect(() => {
    if (!slotIdRef.current) return;
    portrait3dRenderer.updateSlot(slotIdRef.current, {
      modelId: effectiveModelId,
      state: effectiveState,
      typing: isTyping,
      offline: isOffline,
      freeze,
    });
  }, [effectiveModelId, effectiveState, isTyping, isOffline, freeze]);

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!interactiveOrbit) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer events without capture target
    }
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startYaw: orbitRef.current.yaw,
      startPitch: orbitRef.current.pitch,
    };
    setDragging(true);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!interactiveOrbit || !dragRef.current) return;
    if (dragRef.current.pointerId !== e.pointerId) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    const nextYaw = clamp(dragRef.current.startYaw + dx * 0.006, -0.46, 0.46);
    const nextPitch = clamp(dragRef.current.startPitch + dy * 0.005, -0.26, 0.26);
    orbitRef.current = { yaw: nextYaw, pitch: nextPitch };
    if (slotIdRef.current) {
      portrait3dRenderer.setSlotOrbit(slotIdRef.current, nextYaw, nextPitch);
    }
    onOrbitChange?.(nextYaw, nextPitch);
  };

  const handlePointerEnd = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current || dragRef.current.pointerId !== e.pointerId) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore
    }
    dragRef.current = null;
    setDragging(false);
  };

  const badgeSize = Math.max(7, Math.min(14, Math.round(size * 0.22)));
  const radiusClass = size >= 64 ? 'rounded-[14px]' : 'rounded-[8px]';
  const frameStatusClass =
    effectiveStatus === 'offline'
      ? 'cc-avatar--offline'
      : effectiveState === 'waiting_approval'
        ? 'cc-avatar--awaiting_auth cc-avatar--waiting_approval'
        : effectiveState === 'working'
          ? `cc-avatar--executing cc-avatar--working${isTyping ? ' cc-avatar--typing' : ''}`
          : 'cc-avatar--idle';

  const stateHint =
    effectiveStatus === 'offline'
      ? 'Offline'
      : effectiveState === 'waiting_approval'
        ? 'Waiting for approval'
        : isTyping
          ? 'Working / Typing'
          : effectiveState === 'working'
            ? 'Working'
            : 'Idle';

  const resolvedTitle =
    title ??
    `${agent?.name ? `${agent.name} — ` : ''}${modelMeta.label} (${stateHint})`;

  const baseClassName = `cc-avatar cc-portrait-3d-frame ${frameStatusClass}${
    isClickable ? ' cc-avatar--interactive' : ''
  } ${radiusClass} shrink-0 ${className}`;

  const canvasPixelHint = Math.min(512, Math.max(48, Math.round(size * 2)));

  const innerContent = (
    <>
      <span className={`cc-portrait-3d-clip ${radiusClass}`}>
        <canvas
          ref={canvasRef}
          width={canvasPixelHint}
          height={canvasPixelHint}
          className={`cc-portrait-3d ${radiusClass}${interactiveOrbit ? (dragging ? ' cursor-grabbing' : ' cursor-grab') : ''}`}
          style={{
            width: '100%',
            height: '100%',
            touchAction: interactiveOrbit ? 'none' : undefined,
          }}
          aria-hidden="true"
          onPointerDown={interactiveOrbit ? handlePointerDown : undefined}
          onPointerMove={interactiveOrbit ? handlePointerMove : undefined}
          onPointerUp={interactiveOrbit ? handlePointerEnd : undefined}
          onPointerCancel={interactiveOrbit ? handlePointerEnd : undefined}
        />
        {isTyping && !freeze && (
          <span className="cc-portrait-typing-bar" aria-hidden="true" />
        )}
      </span>
      {showBadge && (
        <span
          className={`rounded-full ${pipClass(effectiveStatus, effectiveState)}`}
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
        type="button"
        onClick={onClick}
        className={baseClassName}
        style={{ width: size, height: size }}
        title={resolvedTitle}
        aria-label={title ?? `Customize ${agent?.name ?? modelMeta.label} portrait`}
        data-model-id={effectiveModelId}
        data-status={effectiveStatus}
        data-portrait-state={effectiveState}
        data-portrait-typing={isTyping ? 'true' : 'false'}
      >
        {innerContent}
      </button>
    );
  }

  return (
    <span
      className={baseClassName}
      style={{ width: size, height: size }}
      title={resolvedTitle}
      data-model-id={effectiveModelId}
      data-status={effectiveStatus}
      data-portrait-state={effectiveState}
      data-portrait-typing={isTyping ? 'true' : 'false'}
    >
      {innerContent}
    </span>
  );
}
