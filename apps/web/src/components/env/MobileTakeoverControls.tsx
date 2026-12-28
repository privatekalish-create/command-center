import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ClipboardPaste,
  CornerDownLeft,
  Delete,
  Expand,
  Hand,
  Lock,
  Maximize2,
  Minimize2,
  MousePointer2,
  MousePointerClick,
  Play,
  RotateCcw,
  Send,
  Smartphone,
} from 'lucide-react';
import { readClipboardText, triggerHaptic } from '../../lib/mobileBridge.js';

export type TakeoverInputMode = 'direct' | 'trackpad';

export interface StickyModifiers {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

export interface RemotePoint {
  x: number;
  y: number;
}

export interface NormalizedPoint {
  x: number;
  y: number;
}

export interface ZoomPanState {
  zoom: number;
  panX: number;
  panY: number;
}

export interface SpecialKeyDef {
  id: string;
  label: string;
  key: string;
  code: string;
  keyCode: number;
  xdo: string;
}

export const DEFAULT_MODIFIERS: StickyModifiers = {
  ctrl: false,
  alt: false,
  shift: false,
  meta: false,
};

export const SPECIAL_KEYS: SpecialKeyDef[] = [
  { id: 'esc', label: 'Esc', key: 'Escape', code: 'Escape', keyCode: 27, xdo: 'Escape' },
  { id: 'tab', label: 'Tab', key: 'Tab', code: 'Tab', keyCode: 9, xdo: 'Tab' },
  { id: 'enter', label: 'Enter', key: 'Enter', code: 'Enter', keyCode: 13, xdo: 'Return' },
  { id: 'bksp', label: 'Bksp', key: 'Backspace', code: 'Backspace', keyCode: 8, xdo: 'BackSpace' },
  { id: 'up', label: '↑', key: 'ArrowUp', code: 'ArrowUp', keyCode: 38, xdo: 'Up' },
  { id: 'down', label: '↓', key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, xdo: 'Down' },
  { id: 'left', label: '←', key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37, xdo: 'Left' },
  { id: 'right', label: '→', key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, xdo: 'Right' },
  { id: 'f5', label: 'F5', key: 'F5', code: 'F5', keyCode: 116, xdo: 'F5' },
  { id: 'del', label: 'Del', key: 'Delete', code: 'Delete', keyCode: 46, xdo: 'Delete' },
  { id: 'home', label: 'Home', key: 'Home', code: 'Home', keyCode: 36, xdo: 'Home' },
  { id: 'end', label: 'End', key: 'End', code: 'End', keyCode: 35, xdo: 'End' },
];

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;
const LONG_PRESS_MS = 400;
const DOUBLE_TAP_MS = 300;
const TAP_MOVE_THRESHOLD_PX = 12;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return MIN_ZOOM;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(zoom * 100) / 100));
}

export function clampPan(
  panX: number,
  panY: number,
  zoom: number,
  viewportW: number,
  viewportH: number,
): { panX: number; panY: number } {
  const z = clampZoom(zoom);
  if (z <= 1.001 || viewportW <= 0 || viewportH <= 0) {
    return { panX: 0, panY: 0 };
  }
  const maxX = ((z - 1) * viewportW) / 2;
  const maxY = ((z - 1) * viewportH) / 2;
  return {
    panX: Math.max(-maxX, Math.min(maxX, panX)),
    panY: Math.max(-maxY, Math.min(maxY, panY)),
  };
}

export function modifiersToFlags(mods: StickyModifiers): number {
  let m = 0;
  if (mods.alt) m |= 1;
  if (mods.ctrl) m |= 2;
  if (mods.meta) m |= 4;
  if (mods.shift) m |= 8;
  return m;
}

export function hasActiveModifier(mods: StickyModifiers): boolean {
  return mods.ctrl || mods.alt || mods.shift || mods.meta;
}

/**
 * Maps screen client coordinates to logical remote framebuffer coordinates.
 * Reading getBoundingClientRect() on the rendered <img> or <canvas> already
 * incorporates any CSS zoom/pan transform applied to the element or its parent,
 * and letterbox adjustment handles object-contain aspect-ratio padding.
 */
export function mapContentPoint(
  el: HTMLImageElement | HTMLCanvasElement | null,
  clientX: number,
  clientY: number,
  logicalW: number,
  logicalH: number,
  respectObjectContain = true,
): RemotePoint | null {
  if (!el || logicalW <= 0 || logicalH <= 0) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;

  let drawW = rect.width;
  let drawH = rect.height;
  let offsetX = 0;
  let offsetY = 0;

  if (respectObjectContain) {
    const natW =
      el instanceof HTMLCanvasElement
        ? el.width || logicalW
        : el.naturalWidth > 0
          ? el.naturalWidth
          : logicalW;
    const natH =
      el instanceof HTMLCanvasElement
        ? el.height || logicalH
        : el.naturalHeight > 0
          ? el.naturalHeight
          : logicalH;
    if (natW > 0 && natH > 0) {
      const natRatio = natW / natH;
      const boxRatio = rect.width / rect.height;
      if (boxRatio > natRatio) {
        drawH = rect.height;
        drawW = drawH * natRatio;
        offsetX = (rect.width - drawW) / 2;
      } else if (boxRatio < natRatio) {
        drawW = rect.width;
        drawH = drawW / natRatio;
        offsetY = (rect.height - drawH) / 2;
      }
    }
  }

  const relX = Math.max(0, Math.min(1, (clientX - rect.left - offsetX) / drawW));
  const relY = Math.max(0, Math.min(1, (clientY - rect.top - offsetY) / drawH));
  return {
    x: Math.max(0, Math.min(logicalW - 1, Math.round(relX * logicalW))),
    y: Math.max(0, Math.min(logicalH - 1, Math.round(relY * logicalH))),
  };
}

export function triggerTakeoverHaptic(): void {
  void triggerHaptic('medium').catch(() => {});
}

export function triggerActionHaptic(): void {
  void triggerHaptic('light').catch(() => {});
}

export function formatReconnectBackoff(attempt: number): number {
  const base = 750 * Math.pow(1.8, Math.max(0, attempt - 1));
  return Math.min(15000, Math.round(base));
}

export function useFullscreenLandscape(containerRef: React.RefObject<HTMLElement | null>) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const hideTimerRef = useRef<number | null>(null);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    clearHideTimer();
    if (isFullscreen) {
      hideTimerRef.current = window.setTimeout(() => {
        setControlsVisible(false);
      }, 3600);
    }
  }, [clearHideTimer, isFullscreen]);

  const unlockOrientation = useCallback(() => {
    try {
      const orientation = screen.orientation as ScreenOrientation & { unlock?: () => void };
      orientation?.unlock?.();
    } catch {
      // Orientation unlock unsupported
    }
  }, []);

  const lockLandscape = useCallback(() => {
    try {
      const orientation = screen.orientation as ScreenOrientation & {
        lock?: (mode: string) => Promise<void>;
      };
      if (orientation && typeof orientation.lock === 'function') {
        void orientation.lock('landscape').catch(() => {});
      }
    } catch {
      // Best-effort only
    }
  }, []);

  const exitFullscreen = useCallback(async () => {
    clearHideTimer();
    setIsFullscreen(false);
    setControlsVisible(true);
    unlockOrientation();
    try {
      const doc = document as Document & {
        webkitExitFullscreen?: () => Promise<void>;
        webkitFullscreenElement?: Element | null;
      };
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (doc.webkitFullscreenElement && doc.webkitExitFullscreen) {
        await doc.webkitExitFullscreen();
      }
    } catch {
      // Fallback overlay state already cleared
    }
  }, [clearHideTimer, unlockOrientation]);

  const enterFullscreen = useCallback(async () => {
    const el = containerRef.current as (HTMLElement & {
      webkitRequestFullscreen?: () => Promise<void>;
    }) | null;
    setIsFullscreen(true);
    setControlsVisible(true);
    if (el) {
      try {
        if (typeof el.requestFullscreen === 'function') {
          await el.requestFullscreen();
        } else if (typeof el.webkitRequestFullscreen === 'function') {
          await el.webkitRequestFullscreen();
        }
      } catch {
        // Keep CSS fullscreen mode active when browser blocks Fullscreen API
      }
    }
    lockLandscape();
  }, [containerRef, lockLandscape]);

  const toggleFullscreen = useCallback(() => {
    triggerActionHaptic();
    if (isFullscreen) {
      void exitFullscreen();
    } else {
      void enterFullscreen();
    }
  }, [enterFullscreen, exitFullscreen, isFullscreen]);

  useEffect(() => {
    if (!isFullscreen) {
      clearHideTimer();
      setControlsVisible(true);
      return;
    }
    hideTimerRef.current = window.setTimeout(() => {
      setControlsVisible(false);
    }, 3600);
    return clearHideTimer;
  }, [clearHideTimer, isFullscreen]);

  useEffect(() => {
    const onFsChange = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      const nativeFs = Boolean(document.fullscreenElement || doc.webkitFullscreenElement);
      if (!nativeFs && isFullscreen) {
        // Only auto-exit if native fullscreen was exited externally (Esc/back)
        unlockOrientation();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFullscreen) {
        void exitFullscreen();
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
      window.removeEventListener('keydown', onKeyDown);
      clearHideTimer();
    };
  }, [clearHideTimer, exitFullscreen, isFullscreen, unlockOrientation]);

  return { isFullscreen, controlsVisible, toggleFullscreen, revealControls, exitFullscreen };
}

export interface LongPressRingState {
  active: boolean;
  x: number;
  y: number;
}

interface UseDirectTouchGesturesOptions {
  enabled: boolean;
  inputMode: TakeoverInputMode;
  containerRef: React.RefObject<HTMLElement | null>;
  transform: ZoomPanState;
  onTransformChange: (next: ZoomPanState) => void;
  mapClientPoint: (clientX: number, clientY: number) => RemotePoint | null;
  onLeftClick: (pt: RemotePoint) => void;
  onRightClick: (pt: RemotePoint) => void;
  onDoubleClick: (pt: RemotePoint) => void;
  onScroll: (pt: RemotePoint, deltaX: number, deltaY: number) => void;
  onAnyTouch?: () => void;
}

function touchDistance(a: React.Touch, b: React.Touch): number {
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}

function touchMidpoint(a: React.Touch, b: React.Touch): { x: number; y: number } {
  return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
}

export function useDirectTouchGestures({
  enabled,
  inputMode,
  containerRef,
  transform,
  onTransformChange,
  mapClientPoint,
  onLeftClick,
  onRightClick,
  onDoubleClick,
  onScroll,
  onAnyTouch,
}: UseDirectTouchGesturesOptions) {
  const [longPressRing, setLongPressRing] = useState<LongPressRingState>({ active: false, x: 0, y: 0 });
  const transformRef = useRef(transform);
  transformRef.current = transform;

  const singleRef = useRef<{
    startX: number;
    startY: number;
    startTime: number;
    moved: boolean;
    longPressed: boolean;
    timer: number | null;
  } | null>(null);

  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);

  const twoFingerRef = useRef<{
    kind: 'undecided' | 'pinch' | 'pan' | 'scroll';
    startDist: number;
    prevDist: number;
    startMidX: number;
    startMidY: number;
    prevMidX: number;
    prevMidY: number;
    startTransform: ZoomPanState;
  } | null>(null);

  const clearLongPressTimer = useCallback(() => {
    if (singleRef.current?.timer !== null && singleRef.current?.timer !== undefined) {
      window.clearTimeout(singleRef.current.timer);
      singleRef.current.timer = null;
    }
    setLongPressRing((prev) => (prev.active ? { active: false, x: 0, y: 0 } : prev));
  }, []);

  useEffect(() => clearLongPressTimer, [clearLongPressTimer]);

  const onTouchStart = useCallback(
    (e: React.TouchEvent) => {
      onAnyTouch?.();
      if (!enabled) return;

      if (e.touches.length === 2) {
        clearLongPressTimer();
        singleRef.current = null;
        const a = e.touches[0];
        const b = e.touches[1];
        const mid = touchMidpoint(a, b);
        const dist = Math.max(10, touchDistance(a, b));
        twoFingerRef.current = {
          kind: 'undecided',
          startDist: dist,
          prevDist: dist,
          startMidX: mid.x,
          startMidY: mid.y,
          prevMidX: mid.x,
          prevMidY: mid.y,
          startTransform: { ...transformRef.current },
        };
        return;
      }

      if (inputMode !== 'direct' || e.touches.length !== 1) return;

      const t = e.touches[0];
      const rect = containerRef.current?.getBoundingClientRect();
      const ringX = rect ? t.clientX - rect.left : t.clientX;
      const ringY = rect ? t.clientY - rect.top : t.clientY;

      clearLongPressTimer();
      const timer = window.setTimeout(() => {
        if (!singleRef.current || singleRef.current.moved) return;
        singleRef.current.longPressed = true;
        setLongPressRing({ active: false, x: 0, y: 0 });
        const pt = mapClientPoint(t.clientX, t.clientY);
        if (pt) {
          triggerActionHaptic();
          onRightClick(pt);
        }
      }, LONG_PRESS_MS);

      singleRef.current = {
        startX: t.clientX,
        startY: t.clientY,
        startTime: performance.now(),
        moved: false,
        longPressed: false,
        timer,
      };
      setLongPressRing({ active: true, x: ringX, y: ringY });
    },
    [clearLongPressTimer, containerRef, enabled, inputMode, mapClientPoint, onAnyTouch, onRightClick],
  );

  const onTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (!enabled) return;

      if (e.touches.length === 2 && twoFingerRef.current) {
        e.preventDefault();
        const a = e.touches[0];
        const b = e.touches[1];
        const mid = touchMidpoint(a, b);
        const curDist = Math.max(10, touchDistance(a, b));
        const st = twoFingerRef.current;

        const cumDistDelta = Math.abs(curDist - st.startDist);
        const cumMidMove = Math.hypot(mid.x - st.startMidX, mid.y - st.startMidY);
        const stepDx = mid.x - st.prevMidX;
        const stepDy = mid.y - st.prevMidY;

        if (st.kind === 'undecided') {
          if (cumDistDelta >= 16) {
            st.kind = 'pinch';
          } else if (cumMidMove >= 14) {
            st.kind = transformRef.current.zoom > 1.02 ? 'pan' : 'scroll';
          }
        } else if (st.kind === 'pan' && cumDistDelta >= 24) {
          st.kind = 'pinch';
        }

        const rect = containerRef.current?.getBoundingClientRect();
        const viewW = rect?.width ?? 0;
        const viewH = rect?.height ?? 0;

        if (st.kind === 'pinch') {
          const prev = transformRef.current;
          const ratio = curDist / Math.max(10, st.prevDist);
          const nextZoom = clampZoom(prev.zoom * ratio);
          const scaleFactor = nextZoom / prev.zoom;
          const cx = (rect?.left ?? 0) + viewW / 2;
          const cy = (rect?.top ?? 0) + viewH / 2;
          const focalDx = mid.x - cx;
          const focalDy = mid.y - cy;
          const rawPanX = focalDx - (focalDx - prev.panX) * scaleFactor + stepDx;
          const rawPanY = focalDy - (focalDy - prev.panY) * scaleFactor + stepDy;
          const clamped = clampPan(rawPanX, rawPanY, nextZoom, viewW, viewH);
          onTransformChange({ zoom: nextZoom, panX: clamped.panX, panY: clamped.panY });
        } else if (st.kind === 'pan') {
          const prev = transformRef.current;
          const clamped = clampPan(prev.panX + stepDx, prev.panY + stepDy, prev.zoom, viewW, viewH);
          onTransformChange({ zoom: prev.zoom, panX: clamped.panX, panY: clamped.panY });
        } else if (st.kind === 'scroll') {
          const pt = mapClientPoint(mid.x, mid.y) ?? { x: 0, y: 0 };
          // Natural scrolling: dragging fingers upward scrolls content downward (positive deltaY)
          if (Math.abs(stepDx) > 0.5 || Math.abs(stepDy) > 0.5) {
            onScroll(pt, Math.round(-stepDx * 2.2), Math.round(-stepDy * 2.2));
          }
        }

        st.prevDist = curDist;
        st.prevMidX = mid.x;
        st.prevMidY = mid.y;
        return;
      }

      if (inputMode !== 'direct' || e.touches.length !== 1 || !singleRef.current) return;
      const t = e.touches[0];
      const dist = Math.hypot(t.clientX - singleRef.current.startX, t.clientY - singleRef.current.startY);
      if (dist > TAP_MOVE_THRESHOLD_PX) {
        singleRef.current.moved = true;
        clearLongPressTimer();
        // When zoomed in during direct touch, dragging pans the viewport smoothly only if user wasn't long-pressing
        if (transformRef.current.zoom > 1.02) {
          e.preventDefault();
          const rect = containerRef.current?.getBoundingClientRect();
          const viewW = rect?.width ?? 0;
          const viewH = rect?.height ?? 0;
          const dx = t.clientX - singleRef.current.startX;
          const dy = t.clientY - singleRef.current.startY;
          singleRef.current.startX = t.clientX;
          singleRef.current.startY = t.clientY;
          const prev = transformRef.current;
          const clamped = clampPan(prev.panX + dx, prev.panY + dy, prev.zoom, viewW, viewH);
          onTransformChange({ zoom: prev.zoom, panX: clamped.panX, panY: clamped.panY });
        }
      }
    },
    [clearLongPressTimer, containerRef, enabled, inputMode, mapClientPoint, onScroll, onTransformChange],
  );

  const onTouchEnd = useCallback(
    (e: React.TouchEvent) => {
      if (e.touches.length < 2) {
        twoFingerRef.current = null;
      }
      if (!enabled || inputMode !== 'direct') {
        clearLongPressTimer();
        singleRef.current = null;
        return;
      }
      const s = singleRef.current;
      clearLongPressTimer();
      singleRef.current = null;
      if (!s || s.longPressed || s.moved) return;

      const t = e.changedTouches[0];
      if (!t) return;
      const pt = mapClientPoint(t.clientX, t.clientY);
      if (!pt) return;

      const now = performance.now();
      const prevTap = lastTapRef.current;
      if (
        prevTap &&
        now - prevTap.time <= DOUBLE_TAP_MS &&
        Math.hypot(t.clientX - prevTap.x, t.clientY - prevTap.y) < 28
      ) {
        lastTapRef.current = null;
        triggerActionHaptic();
        onDoubleClick(pt);
      } else {
        lastTapRef.current = { time: now, x: t.clientX, y: t.clientY };
        triggerActionHaptic();
        onLeftClick(pt);
      }
    },
    [clearLongPressTimer, enabled, inputMode, mapClientPoint, onDoubleClick, onLeftClick],
  );

  const onTouchCancel = useCallback(() => {
    clearLongPressTimer();
    singleRef.current = null;
    twoFingerRef.current = null;
  }, [clearLongPressTimer]);

  return {
    touchHandlers: { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel },
    longPressRing,
  };
}

export function LongPressRingIndicator({ ring }: { ring: LongPressRingState }) {
  if (!ring.active) return null;
  return (
    <div
      className="pointer-events-none absolute z-30 -translate-x-1/2 -translate-y-1/2 rounded-full border-2"
      style={{
        left: ring.x,
        top: ring.y,
        width: 48,
        height: 48,
        borderColor: 'var(--accent-primary)',
        backgroundColor: 'rgba(245, 158, 11, 0.16)',
        boxShadow: '0 0 18px rgba(245, 158, 11, 0.45)',
        animation: 'cc-long-press-ring 400ms ease-out forwards',
      }}
    >
      <style>{`
        @keyframes cc-long-press-ring {
          0% { transform: translate(-50%, -50%) scale(0.35); opacity: 0.45; }
          100% { transform: translate(-50%, -50%) scale(1.15); opacity: 1; }
        }
      `}</style>
    </div>
  );
}

export function VirtualCursorOverlay({
  position,
  dragging = false,
  visible = true,
}: {
  position: NormalizedPoint;
  dragging?: boolean;
  visible?: boolean;
}) {
  if (!visible) return null;
  const left = `${Math.max(0, Math.min(100, position.x * 100))}%`;
  const top = `${Math.max(0, Math.min(100, position.y * 100))}%`;
  return (
    <div
      className="pointer-events-none absolute z-20 transition-none"
      style={{ left, top }}
      aria-hidden="true"
    >
      {dragging && (
        <span
          className="absolute -left-3 -top-3 w-6 h-6 rounded-full border-2"
          style={{
            borderColor: 'var(--accent-primary)',
            backgroundColor: 'rgba(245, 158, 11, 0.25)',
          }}
        />
      )}
      <MousePointer2
        className="w-5 h-5 drop-shadow-[0_1px_3px_rgba(0,0,0,0.95)]"
        style={{
          color: dragging ? 'var(--accent-primary)' : '#ffffff',
          fill: dragging ? 'var(--accent-primary)' : '#090a0d',
          transform: 'translate(-2px, -2px)',
        }}
      />
    </div>
  );
}

interface TakeOverControlBannerProps {
  isTakeOver: boolean;
  disabled?: boolean;
  label?: string;
  onTakeOver: () => void;
  onRelease: () => void;
  takeOverTestId?: string;
  releaseTestId?: string;
  compact?: boolean;
}

export function TakeOverControlBanner({
  isTakeOver,
  disabled = false,
  label = 'LIVE CONTROL ACTIVE',
  onTakeOver,
  onRelease,
  takeOverTestId,
  releaseTestId,
  compact = false,
}: TakeOverControlBannerProps) {
  if (isTakeOver) {
    return (
      <div
        className={`flex items-center justify-between gap-2 border control-radius shrink-0 ${
          compact ? 'px-2 py-1' : 'px-2.5 py-1.5'
        }`}
        style={{
          backgroundColor: 'rgba(245, 158, 11, 0.14)',
          borderColor: 'var(--accent-primary)',
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className="w-2 h-2 rounded-full shrink-0 animate-pulse"
            style={{ backgroundColor: 'var(--accent-primary)' }}
          />
          <span
            className="font-mono-tech text-[10px] font-bold truncate"
            style={{ color: 'var(--accent-primary)' }}
          >
            {label}
          </span>
        </div>
        <button
          type="button"
          data-testid={releaseTestId}
          disabled={disabled}
          onClick={() => {
            triggerTakeoverHaptic();
            onRelease();
          }}
          className="inline-flex items-center gap-1.5 px-2.5 min-h-[34px] border control-radius font-mono-tech text-[10px] font-bold shrink-0 cursor-pointer disabled:opacity-40 hover:brightness-110 active:scale-[0.98]"
          style={{
            backgroundColor: 'var(--status-success-bg)',
            borderColor: 'var(--status-success)',
            color: 'var(--status-success)',
          }}
        >
          <Play className="w-3 h-3" />
          Release Control to Agent
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      data-testid={takeOverTestId}
      disabled={disabled}
      onClick={() => {
        triggerTakeoverHaptic();
        onTakeOver();
      }}
      className="inline-flex items-center gap-1.5 px-3 min-h-[36px] border control-radius font-mono-tech text-[10.5px] font-bold cursor-pointer disabled:opacity-40 hover:brightness-115 active:scale-[0.98] shrink-0"
      style={{
        backgroundColor: 'var(--accent-bg-strong)',
        borderColor: 'var(--accent-primary)',
        color: 'var(--accent-primary)',
      }}
    >
      <Hand className="w-3.5 h-3.5" />
      Take Over
    </button>
  );
}

interface MobileTakeoverPillProps {
  inputMode: TakeoverInputMode;
  onInputModeChange: (mode: TakeoverInputMode) => void;
  zoom: number;
  onFitZoom: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  visible?: boolean;
  onReveal?: () => void;
  className?: string;
}

export function MobileTakeoverPill({
  inputMode,
  onInputModeChange,
  zoom,
  onFitZoom,
  isFullscreen,
  onToggleFullscreen,
  visible = true,
  onReveal,
  className = '',
}: MobileTakeoverPillProps) {
  if (!visible) {
    return (
      <button
        type="button"
        onClick={onReveal}
        aria-label="Show takeover controls"
        className="absolute top-2 left-1/2 -translate-x-1/2 z-30 px-3 py-1 rounded-full border font-mono-tech text-[9.5px] font-semibold cursor-pointer opacity-80 hover:opacity-100"
        style={{
          backgroundColor: 'rgba(9, 10, 13, 0.78)',
          borderColor: 'var(--border-default)',
          color: 'var(--text-secondary)',
        }}
      >
        Controls
      </button>
    );
  }

  return (
    <div
      className={`inline-flex items-center gap-1 p-1 rounded-full border shadow-lg backdrop-blur-md ${className}`}
      style={{
        backgroundColor: 'rgba(11, 13, 18, 0.9)',
        borderColor: 'rgba(255, 255, 255, 0.14)',
      }}
      onTouchStart={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div
        className="inline-flex items-center rounded-full p-0.5 border"
        style={{ backgroundColor: 'rgba(255,255,255,0.04)', borderColor: 'rgba(255,255,255,0.08)' }}
      >
        <button
          type="button"
          onClick={() => {
            triggerActionHaptic();
            onInputModeChange('direct');
          }}
          className="inline-flex items-center gap-1 px-2.5 min-h-[30px] rounded-full font-mono-tech text-[9.5px] font-semibold cursor-pointer transition-colors"
          style={{
            backgroundColor: inputMode === 'direct' ? 'var(--accent-primary)' : 'transparent',
            color: inputMode === 'direct' ? '#090a0d' : 'var(--text-secondary)',
          }}
          title="Direct Touch mode"
        >
          <MousePointerClick className="w-3 h-3" />
          Direct
        </button>
        <button
          type="button"
          onClick={() => {
            triggerActionHaptic();
            onInputModeChange('trackpad');
          }}
          className="inline-flex items-center gap-1 px-2.5 min-h-[30px] rounded-full font-mono-tech text-[9.5px] font-semibold cursor-pointer transition-colors"
          style={{
            backgroundColor: inputMode === 'trackpad' ? 'var(--accent-primary)' : 'transparent',
            color: inputMode === 'trackpad' ? '#090a0d' : 'var(--text-secondary)',
          }}
          title="Virtual Trackpad mode"
        >
          <Smartphone className="w-3 h-3" />
          Trackpad
        </button>
      </div>

      <span
        className="px-1.5 font-mono-tech text-[9.5px] font-semibold tabular-nums"
        style={{ color: zoom > 1.01 ? 'var(--accent-primary)' : 'var(--text-secondary)' }}
      >
        {zoom.toFixed(1)}x
      </span>

      <button
        type="button"
        onClick={() => {
          triggerActionHaptic();
          onFitZoom();
        }}
        className="inline-flex items-center gap-1 px-2 min-h-[30px] rounded-full border font-mono-tech text-[9.5px] font-semibold cursor-pointer hover:brightness-125"
        style={{
          borderColor: 'rgba(255,255,255,0.12)',
          color: zoom > 1.01 ? 'var(--accent-primary)' : 'var(--text-secondary)',
        }}
        title="Reset zoom to fit"
      >
        <RotateCcw className="w-2.5 h-2.5" />
        Fit
      </button>

      <button
        type="button"
        onClick={onToggleFullscreen}
        className="inline-flex items-center justify-center w-8 h-[30px] rounded-full border cursor-pointer hover:brightness-125"
        style={{
          borderColor: isFullscreen ? 'var(--accent-primary)' : 'rgba(255,255,255,0.12)',
          backgroundColor: isFullscreen ? 'var(--accent-bg-strong)' : 'transparent',
          color: isFullscreen ? 'var(--accent-primary)' : 'var(--text-secondary)',
        }}
        title={isFullscreen ? 'Exit fullscreen landscape' : 'Fullscreen landscape'}
        aria-label={isFullscreen ? 'Exit fullscreen landscape' : 'Fullscreen landscape'}
      >
        {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
      </button>
    </div>
  );
}

export interface VirtualTrackpadSurfaceProps {
  cursor: NormalizedPoint;
  onCursorChange: (next: NormalizedPoint) => void;
  holdDrag: boolean;
  onHoldDragChange: (next: boolean) => void;
  onMove: (pos: NormalizedPoint) => void;
  onLeftClick: (pos: NormalizedPoint) => void;
  onRightClick: (pos: NormalizedPoint) => void;
  onDoubleClick: (pos: NormalizedPoint) => void;
  onScroll: (pos: NormalizedPoint, deltaX: number, deltaY: number) => void;
  sensitivity?: number;
  disabled?: boolean;
  className?: string;
}

export function VirtualTrackpadSurface({
  cursor,
  onCursorChange,
  holdDrag,
  onHoldDragChange,
  onMove,
  onLeftClick,
  onRightClick,
  onDoubleClick,
  onScroll,
  sensitivity = 1.45,
  disabled = false,
  className = '',
}: VirtualTrackpadSurfaceProps) {
  const padRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef(cursor);
  cursorRef.current = cursor;

  const touchStateRef = useRef<{
    count: number;
    startTime: number;
    moved: boolean;
    lastX: number;
    lastY: number;
    isScrollZone: boolean;
    isTwoFingerTap: boolean;
    twoFingerStartY: number;
    lastTwoFingerY: number;
  } | null>(null);
  const lastTapTimeRef = useRef(0);

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.stopPropagation();
    const rect = padRef.current?.getBoundingClientRect();
    if (e.touches.length === 2) {
      const avgY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      touchStateRef.current = {
        count: 2,
        startTime: performance.now(),
        moved: false,
        lastX: (e.touches[0].clientX + e.touches[1].clientX) / 2,
        lastY: avgY,
        isScrollZone: false,
        isTwoFingerTap: true,
        twoFingerStartY: avgY,
        lastTwoFingerY: avgY,
      };
      return;
    }
    if (e.touches.length === 1) {
      const t = e.touches[0];
      const inScrollZone = rect ? t.clientX >= rect.right - 46 : false;
      touchStateRef.current = {
        count: 1,
        startTime: performance.now(),
        moved: false,
        lastX: t.clientX,
        lastY: t.clientY,
        isScrollZone: inScrollZone,
        isTwoFingerTap: false,
        twoFingerStartY: t.clientY,
        lastTwoFingerY: t.clientY,
      };
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (disabled || !touchStateRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const st = touchStateRef.current;

    if (e.touches.length === 2) {
      const avgX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const avgY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      const dy = avgY - st.lastTwoFingerY;
      if (Math.abs(avgY - st.twoFingerStartY) > 10) {
        st.isTwoFingerTap = false;
        st.moved = true;
      }
      if (!st.isTwoFingerTap && Math.abs(dy) > 0.5) {
        onScroll(cursorRef.current, 0, Math.round(-dy * 2.5));
      }
      st.lastX = avgX;
      st.lastY = avgY;
      st.lastTwoFingerY = avgY;
      return;
    }

    if (e.touches.length === 1 && st.count === 1) {
      const t = e.touches[0];
      const dx = t.clientX - st.lastX;
      const dy = t.clientY - st.lastY;
      if (Math.hypot(dx, dy) > 1.5) st.moved = true;

      if (st.isScrollZone) {
        if (Math.abs(dy) > 0.5) {
          onScroll(cursorRef.current, 0, Math.round(-dy * 2.8));
        }
      } else {
        const rect = padRef.current?.getBoundingClientRect();
        const w = Math.max(120, rect?.width ?? 320);
        const h = Math.max(80, rect?.height ?? 160);
        const next: NormalizedPoint = {
          x: Math.max(0, Math.min(1, cursorRef.current.x + (dx / w) * sensitivity)),
          y: Math.max(0, Math.min(1, cursorRef.current.y + (dy / h) * sensitivity)),
        };
        cursorRef.current = next;
        onCursorChange(next);
        onMove(next);
      }
      st.lastX = t.clientX;
      st.lastY = t.clientY;
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.stopPropagation();
    const st = touchStateRef.current;
    if (!st) return;

    const elapsed = performance.now() - st.startTime;
    if (st.count === 2 && st.isTwoFingerTap && elapsed < 360) {
      touchStateRef.current = null;
      triggerActionHaptic();
      onRightClick(cursorRef.current);
      return;
    }

    if (e.touches.length === 0) {
      touchStateRef.current = null;
      if (!st.moved && !st.isScrollZone && st.count === 1 && elapsed < 300) {
        const now = performance.now();
        if (now - lastTapTimeRef.current <= DOUBLE_TAP_MS) {
          lastTapTimeRef.current = 0;
          triggerActionHaptic();
          onDoubleClick(cursorRef.current);
        } else {
          lastTapTimeRef.current = now;
          triggerActionHaptic();
          onLeftClick(cursorRef.current);
        }
      }
    }
  };

  return (
    <div
      className={`flex flex-col gap-1.5 select-none ${className}`}
      data-testid="virtual-trackpad-surface"
    >
      <div
        ref={padRef}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={() => {
          touchStateRef.current = null;
        }}
        className="relative flex-1 min-h-[124px] rounded-xl border overflow-hidden touch-none flex"
        style={{
          backgroundColor: 'rgba(13, 16, 22, 0.96)',
          borderColor: holdDrag ? 'var(--accent-primary)' : 'var(--border-default)',
          backgroundImage:
            'radial-gradient(rgba(255,255,255,0.06) 1px, transparent 1px)',
          backgroundSize: '18px 18px',
        }}
      >
        <div className="flex-1 flex flex-col items-center justify-center pointer-events-none px-4 text-center">
          <Expand className="w-4 h-4 mb-1 opacity-35" style={{ color: 'var(--text-secondary)' }} />
          <div className="font-mono-tech text-[9.5px] opacity-60" style={{ color: 'var(--text-secondary)' }}>
            {holdDrag ? 'DRAG LOCKED · Slide to drag item' : 'Slide to glide · Tap click · 2-finger tap right-click'}
          </div>
          <div className="font-mono-tech text-[8.5px] opacity-40 mt-0.5 tabular-nums" style={{ color: 'var(--text-muted)' }}>
            Cursor {Math.round(cursor.x * 100)}%, {Math.round(cursor.y * 100)}%
          </div>
        </div>

        {/* Right-edge vertical scroll strip */}
        <div
          className="w-[46px] shrink-0 border-l flex flex-col items-center justify-between py-2.5 pointer-events-none"
          style={{
            borderColor: 'rgba(255,255,255,0.08)',
            backgroundColor: 'rgba(255,255,255,0.025)',
          }}
        >
          <span className="font-mono-tech text-[7.5px] tracking-widest opacity-55" style={{ color: 'var(--text-muted)' }}>
            ▲
          </span>
          <div className="flex flex-col items-center gap-1.5 opacity-45">
            <span className="w-4 h-[2px] rounded-full" style={{ backgroundColor: 'var(--text-secondary)' }} />
            <span className="w-4 h-[2px] rounded-full" style={{ backgroundColor: 'var(--text-secondary)' }} />
            <span className="font-mono-tech text-[7px] [writing-mode:vertical-rl] tracking-wider" style={{ color: 'var(--text-muted)' }}>
              SCROLL
            </span>
            <span className="w-4 h-[2px] rounded-full" style={{ backgroundColor: 'var(--text-secondary)' }} />
            <span className="w-4 h-[2px] rounded-full" style={{ backgroundColor: 'var(--text-secondary)' }} />
          </div>
          <span className="font-mono-tech text-[7.5px] tracking-widest opacity-55" style={{ color: 'var(--text-muted)' }}>
            ▼
          </span>
        </div>
      </div>

      {/* Tactile mouse buttons */}
      <div className="grid grid-cols-3 gap-1.5 shrink-0">
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            triggerActionHaptic();
            onLeftClick(cursorRef.current);
          }}
          className="min-h-[42px] rounded-lg border font-mono-tech text-[10px] font-semibold cursor-pointer active:scale-[0.98] disabled:opacity-40"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          Left Click
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            triggerActionHaptic();
            onHoldDragChange(!holdDrag);
          }}
          className="inline-flex items-center justify-center gap-1 min-h-[42px] rounded-lg border font-mono-tech text-[10px] font-semibold cursor-pointer active:scale-[0.98] disabled:opacity-40"
          style={{
            backgroundColor: holdDrag ? 'var(--accent-bg-strong)' : 'var(--bg-elevated)',
            borderColor: holdDrag ? 'var(--accent-primary)' : 'var(--border-default)',
            color: holdDrag ? 'var(--accent-primary)' : 'var(--text-secondary)',
          }}
        >
          <Lock className="w-3 h-3" />
          {holdDrag ? 'Dragging' : 'Hold-Drag'}
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            triggerActionHaptic();
            onRightClick(cursorRef.current);
          }}
          className="min-h-[42px] rounded-lg border font-mono-tech text-[10px] font-semibold cursor-pointer active:scale-[0.98] disabled:opacity-40"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          Right Click
        </button>
      </div>
    </div>
  );
}

interface MobileSpecialKeyStripProps {
  mobileText: string;
  onMobileTextChange: (val: string) => void;
  onSendText: (text: string) => void;
  onPasteText: (text: string) => void;
  modifiers: StickyModifiers;
  onModifiersChange: (next: StickyModifiers) => void;
  onSpecialKey: (spec: SpecialKeyDef, modifiers: StickyModifiers) => void;
  placeholder?: string;
  className?: string;
}

export function MobileSpecialKeyStrip({
  mobileText,
  onMobileTextChange,
  onSendText,
  onPasteText,
  modifiers,
  onModifiersChange,
  onSpecialKey,
  placeholder = 'Type or paste text to send...',
  className = '',
}: MobileSpecialKeyStripProps) {
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);

  const handlePasteFromPhone = async () => {
    triggerActionHaptic();
    try {
      const text = await readClipboardText();
      if (!text) {
        setPasteNotice('Phone clipboard is empty');
        window.setTimeout(() => setPasteNotice(null), 1800);
        return;
      }
      onPasteText(text);
      setPasteNotice('Pasted');
      window.setTimeout(() => setPasteNotice(null), 1200);
    } catch {
      setPasteNotice('Clipboard access denied');
      window.setTimeout(() => setPasteNotice(null), 2200);
    }
  };

  const toggleMod = (key: keyof StickyModifiers) => {
    triggerActionHaptic();
    onModifiersChange({ ...modifiers, [key]: !modifiers[key] });
  };

  const modButtons: { key: keyof StickyModifiers; label: string }[] = [
    { key: 'ctrl', label: 'Ctrl' },
    { key: 'alt', label: 'Alt' },
    { key: 'shift', label: 'Shift' },
    { key: 'meta', label: 'Win' },
  ];

  return (
    <div
      className={`flex flex-col gap-1.5 pt-1.5 border-t shrink-0 ${className}`}
      style={{
        borderColor: 'var(--border-subtle)',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
      }}
      data-testid="mobile-special-key-strip"
    >
      {/* Modifier & quick special key row */}
      <div className="flex items-center gap-1 overflow-x-auto pb-0.5 no-scrollbar">
        {modButtons.map((m) => {
          const active = modifiers[m.key];
          return (
            <button
              key={m.key}
              type="button"
              onClick={() => toggleMod(m.key)}
              className="px-2.5 min-h-[34px] rounded-md border font-mono-tech text-[10px] font-bold shrink-0 cursor-pointer active:scale-[0.96]"
              style={{
                backgroundColor: active ? 'var(--accent-primary)' : 'var(--bg-elevated)',
                borderColor: active ? 'var(--accent-primary)' : 'var(--border-default)',
                color: active ? '#090a0d' : 'var(--text-primary)',
              }}
              aria-pressed={active}
            >
              {m.label}
            </button>
          );
        })}

        <span className="w-[1px] h-5 mx-0.5 shrink-0" style={{ backgroundColor: 'var(--border-subtle)' }} />

        {SPECIAL_KEYS.map((spec) => (
          <button
            key={spec.id}
            type="button"
            onClick={() => {
              triggerActionHaptic();
              onSpecialKey(spec, modifiers);
              if (hasActiveModifier(modifiers)) {
                onModifiersChange(DEFAULT_MODIFIERS);
              }
            }}
            className="inline-flex items-center justify-center px-2.5 min-h-[34px] min-w-[36px] rounded-md border font-mono-tech text-[10px] font-semibold shrink-0 cursor-pointer hover:brightness-125 active:scale-[0.96]"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
            title={spec.label}
          >
            {spec.id === 'enter' ? (
              <CornerDownLeft className="w-3 h-3" />
            ) : spec.id === 'bksp' ? (
              <Delete className="w-3 h-3" />
            ) : (
              spec.label
            )}
          </button>
        ))}
      </div>

      {/* Text input + Paste from phone clipboard + Send */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!mobileText) return;
          triggerActionHaptic();
          onSendText(mobileText);
          onMobileTextChange('');
        }}
        className="flex items-center gap-1.5"
      >
        <button
          type="button"
          onClick={() => void handlePasteFromPhone()}
          className="inline-flex items-center gap-1 px-2.5 min-h-[38px] rounded-md border font-mono-tech text-[10px] font-semibold shrink-0 cursor-pointer hover:brightness-125 active:scale-[0.97]"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-default)',
            color: 'var(--accent-primary)',
          }}
          title="Paste from phone clipboard"
        >
          <ClipboardPaste className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Paste</span>
        </button>
        <input
          value={mobileText}
          onChange={(e) => onMobileTextChange(e.target.value)}
          placeholder={pasteNotice ?? placeholder}
          className="flex-1 min-w-0 min-h-[38px] px-2.5 border rounded-md outline-none text-[12px]"
          style={{
            backgroundColor: 'var(--bg-input)',
            borderColor: pasteNotice ? 'var(--accent-primary)' : 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        />
        <button
          type="submit"
          className="inline-flex items-center gap-1 px-3 min-h-[38px] rounded-md border font-mono-tech text-[10px] font-bold shrink-0 cursor-pointer hover:brightness-115 active:scale-[0.97]"
          style={{
            backgroundColor: 'var(--accent-bg-strong)',
            borderColor: 'var(--accent-primary)',
            color: 'var(--accent-primary)',
          }}
        >
          <Send className="w-3.5 h-3.5" />
          SEND
        </button>
      </form>
    </div>
  );
}
