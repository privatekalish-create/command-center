import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AgentRecord, DesktopContainerState } from '@command-center/shared';
import {
  ClipboardPaste,
  Maximize2,
  Minimize2,
  Monitor,
  Moon,
  Power,
  RefreshCw,
  Settings,
  ShieldAlert,
  WifiOff,
} from 'lucide-react';
import { api, buildWsUrl } from '../../lib/api.js';
import { domKeyToX11Keysym, RfbVncClient } from './rfbClient.js';
import {
  DEFAULT_MODIFIERS,
  LongPressRingIndicator,
  MobileSpecialKeyStrip,
  MobileTakeoverPill,
  TakeOverControlBanner,
  VirtualCursorOverlay,
  VirtualTrackpadSurface,
  formatReconnectBackoff,
  mapContentPoint,
  useDirectTouchGestures,
  useFullscreenLandscape,
  type NormalizedPoint,
  type RemotePoint,
  type SpecialKeyDef,
  type StickyModifiers,
  type TakeoverInputMode,
  type ZoomPanState,
} from './MobileTakeoverControls.js';

interface LiveDesktopPanelProps {
  agent: AgentRecord;
  desktopState: DesktopContainerState | null;
  onDesktopStateUpdated: (state: DesktopContainerState) => void;
  onOpenEnvironmentsSettings?: () => void;
  onTakeOverAutoWiden?: () => void;
  onExpandToggle?: () => void;
  expanded?: boolean;
  isTabletopMode?: boolean;
  tabletopBottomSlot?: boolean;
  tabletopControlsHost?: HTMLElement | null;
}

const VIRTUAL_WIDTH = 1280;
const VIRTUAL_HEIGHT = 800;

const X11_MOD_KEYSYMS: Array<{ key: keyof StickyModifiers; sym: number }> = [
  { key: 'ctrl', sym: 0xffe3 },
  { key: 'alt', sym: 0xffe9 },
  { key: 'shift', sym: 0xffe1 },
  { key: 'meta', sym: 0xffeb },
];

const BASE64_FRAME_RE = /^[A-Za-z0-9+/=]+$/;

function createSafeDesktopFrameUrl(mime: unknown, data: unknown): string | null {
  if (typeof data !== 'string') return null;
  const compact = data.replace(/\s+/g, '');
  if (!compact || !BASE64_FRAME_RE.test(compact)) return null;
  const normalizedMime = typeof mime === 'string' ? mime.trim().toLowerCase() : 'image/png';
  let safeMime: 'image/png' | 'image/jpeg' | 'image/webp' | null = null;
  if (normalizedMime === 'image/png' || mime === undefined || mime === null || mime === '') {
    safeMime = 'image/png';
  } else if (normalizedMime === 'image/jpeg' || normalizedMime === 'image/jpg') {
    safeMime = 'image/jpeg';
  } else if (normalizedMime === 'image/webp') {
    safeMime = 'image/webp';
  }
  if (!safeMime) return null;
  try {
    const binary = window.atob(compact);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: safeMime });
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

function toSafeBlobFrameUrl(rawUrl: string | null): string | null {
  if (!rawUrl || !rawUrl.startsWith('blob:')) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'blob:') return null;
    const expectedOrigin =
      typeof window !== 'undefined' &&
      window.location?.origin &&
      window.location.origin !== 'null'
        ? window.location.origin
        : null;
    if (expectedOrigin && parsed.origin !== 'null' && parsed.origin !== expectedOrigin) {
      return null;
    }
    return rawUrl;
  } catch {
    return null;
  }
}

export function LiveDesktopPanel({
  agent,
  desktopState,
  onDesktopStateUpdated,
  onOpenEnvironmentsSettings,
  onTakeOverAutoWiden,
  onExpandToggle,
  expanded = false,
  isTabletopMode = false,
  tabletopBottomSlot = false,
  tabletopControlsHost = null,
}: LiveDesktopPanelProps) {
  const [wsConnected, setWsConnected] = useState(false);
  const [wsReconnecting, setWsReconnecting] = useState(false);
  const [vncConnected, setVncConnected] = useState(false);
  const [vncFallback, setVncFallback] = useState(false);
  const [vncReconnecting, setVncReconnecting] = useState(false);
  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [startingEngine, setStartingEngine] = useState(false);
  const [engineActionStatus, setEngineActionStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewportFocused, setViewportFocused] = useState(false);
  const [mobileText, setMobileText] = useState('');
  const [clipboardText, setClipboardText] = useState('');
  const [showClipboard, setShowClipboard] = useState(false);
  const [inputMode, setInputMode] = useState<TakeoverInputMode>(isTabletopMode ? 'trackpad' : 'direct');
  const [zoomPan, setZoomPan] = useState<ZoomPanState>({ zoom: 1, panX: 0, panY: 0 });
  const [modifiers, setModifiers] = useState<StickyModifiers>(DEFAULT_MODIFIERS);
  const [virtualCursor, setVirtualCursor] = useState<NormalizedPoint>({ x: 0.5, y: 0.5 });
  const [holdDrag, setHoldDrag] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const rfbRef = useRef<RfbVncClient | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const viewportWrapRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const lastMoveSentRef = useRef(0);
  const prevTakeOverRef = useRef(false);
  const activeFrameUrlRef = useRef<string | null>(null);
  const stateUpdatedRef = useRef(onDesktopStateUpdated);
  stateUpdatedRef.current = onDesktopStateUpdated;

  const updateFrameSrc = useCallback((nextUrl: string | null) => {
    const prev = activeFrameUrlRef.current;
    activeFrameUrlRef.current = nextUrl;
    setFrameSrc(nextUrl);
    if (prev && prev !== nextUrl) {
      window.setTimeout(() => URL.revokeObjectURL(prev), 0);
    }
  }, []);

  useEffect(() => {
    return () => {
      const cur = activeFrameUrlRef.current;
      activeFrameUrlRef.current = null;
      if (cur) URL.revokeObjectURL(cur);
    };
  }, []);

  const { isFullscreen, controlsVisible, toggleFullscreen, revealControls } = useFullscreenLandscape(rootRef);

  const isIsolated = agent.environment?.mode === 'isolated_desktop';
  const status = desktopState?.status ?? 'engine_offline';
  const isTakeOver = desktopState?.controlMode === 'human_takeover';

  useEffect(() => {
    if (isTabletopMode) {
      setInputMode('trackpad');
    }
  }, [isTabletopMode]);

  // Control WebSocket with exponential backoff + online/visibilitychange resume
  useEffect(() => {
    if (!isIsolated) return;
    updateFrameSrc(null);
    setWsReconnecting(false);

    let disposed = false;
    let reconnectTimer: number | null = null;
    let attempts = 0;

    const clearTimer = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const scheduleReconnect = () => {
      if (disposed || reconnectTimer !== null) return;
      attempts += 1;
      setWsReconnecting(true);
      const delay = formatReconnectBackoff(attempts);
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    };

    const connect = () => {
      if (disposed) return;
      const cur = wsRef.current;
      if (cur && (cur.readyState === WebSocket.OPEN || cur.readyState === WebSocket.CONNECTING)) {
        return;
      }
      const ws = new WebSocket(buildWsUrl(`/ws/desktop/${encodeURIComponent(agent.id)}`));
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed || wsRef.current !== ws) return;
        attempts = 0;
        setWsConnected(true);
        setWsReconnecting(false);
        setError(null);
        void api
          .getDesktopState(agent.id)
          .then((st) => {
            if (!disposed) stateUpdatedRef.current(st);
          })
          .catch(() => {});
      };
      ws.onmessage = (ev) => {
        if (disposed || wsRef.current !== ws) return;
        try {
          const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          if (msg.type === 'state' && msg.state) {
            stateUpdatedRef.current(msg.state as DesktopContainerState);
          } else if (msg.type === 'frame' && typeof msg.data === 'string') {
            const nextFrameUrl = createSafeDesktopFrameUrl(msg.mime, msg.data);
            if (nextFrameUrl) {
              updateFrameSrc(nextFrameUrl);
            }
          } else if (msg.type === 'input_ignored' && typeof msg.reason === 'string') {
            setError(msg.reason);
          } else if (msg.type === 'error' && typeof msg.message === 'string') {
            setError(msg.message);
          }
        } catch {
          // ignore malformed packet
        }
      };
      ws.onclose = () => {
        if (wsRef.current === ws) wsRef.current = null;
        setWsConnected(false);
        if (!disposed) scheduleReconnect();
      };
      ws.onerror = () => {
        setWsConnected(false);
      };
    };

    const handleResumeOrOnline = () => {
      if (disposed) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const cur = wsRef.current;
      if (!cur || cur.readyState === WebSocket.CLOSED || cur.readyState === WebSocket.CLOSING) {
        clearTimer();
        attempts = 0;
        setWsReconnecting(true);
        connect();
      } else {
        void api
          .getDesktopState(agent.id)
          .then((st) => {
            if (!disposed) stateUpdatedRef.current(st);
          })
          .catch(() => {});
      }
    };

    connect();
    window.addEventListener('online', handleResumeOrOnline);
    document.addEventListener('visibilitychange', handleResumeOrOnline);

    return () => {
      disposed = true;
      clearTimer();
      window.removeEventListener('online', handleResumeOrOnline);
      document.removeEventListener('visibilitychange', handleResumeOrOnline);
      const cur = wsRef.current;
      wsRef.current = null;
      cur?.close();
    };
  }, [agent.id, isIsolated, updateFrameSrc]);

  // Auto-connect low-latency RFC 6143 RFB/VNC WebSocket stream with resume/network resilience
  useEffect(() => {
    if (!isIsolated || status !== 'running' || !canvasRef.current) {
      rfbRef.current?.disconnect();
      rfbRef.current = null;
      setVncConnected(false);
      setVncFallback(false);
      setVncReconnecting(false);
      return;
    }

    let disposed = false;
    let reconnectTimer: number | null = null;
    let attempts = 0;

    const clearTimer = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const connectVnc = () => {
      if (disposed || !canvasRef.current) return;
      if (rfbRef.current?.isConnected) return;
      const client = new RfbVncClient(
        buildWsUrl(`/ws/desktop/${encodeURIComponent(agent.id)}/vnc`),
        canvasRef.current,
        {
          onConnect: () => {
            if (disposed) return;
            attempts = 0;
            setVncConnected(true);
            setVncFallback(false);
            setVncReconnecting(false);
          },
          onDisconnect: () => {
            if (rfbRef.current === client) rfbRef.current = null;
            if (disposed) return;
            setVncConnected(false);
            setVncFallback(true);
            setVncReconnecting(true);
            attempts += 1;
            const delay = formatReconnectBackoff(attempts);
            reconnectTimer = window.setTimeout(() => {
              reconnectTimer = null;
              connectVnc();
            }, delay);
          },
        },
      );
      rfbRef.current = client;
      client.connect();
    };

    const handleResumeOrOnline = () => {
      if (disposed) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (!rfbRef.current || !rfbRef.current.isConnected) {
        clearTimer();
        attempts = 0;
        setVncReconnecting(true);
        rfbRef.current?.disconnect();
        rfbRef.current = null;
        connectVnc();
      }
    };

    connectVnc();
    window.addEventListener('online', handleResumeOrOnline);
    document.addEventListener('visibilitychange', handleResumeOrOnline);

    return () => {
      disposed = true;
      clearTimer();
      window.removeEventListener('online', handleResumeOrOnline);
      document.removeEventListener('visibilitychange', handleResumeOrOnline);
      const cur = rfbRef.current;
      rfbRef.current = null;
      cur?.disconnect();
      setVncConnected(false);
      setVncReconnecting(false);
    };
  }, [agent.id, isIsolated, status]);

  // Auto-focus desktop viewport & release stuck input whenever Take Over toggles
  useEffect(() => {
    if (isTakeOver && !prevTakeOverRef.current && status === 'running') {
      window.setTimeout(() => viewportWrapRef.current?.focus(), 0);
    } else if (!isTakeOver && prevTakeOverRef.current) {
      rfbRef.current?.releaseAllInput();
      setHoldDrag(false);
      setModifiers(DEFAULT_MODIFIERS);
    }
    prevTakeOverRef.current = isTakeOver;
  }, [isTakeOver, status]);

  const sendWs = useCallback((payload: Record<string, unknown>): boolean => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }, []);

  const sendInput = useCallback(
    (payload: Record<string, unknown>) => {
      setError(null);
      if (sendWs(payload)) return;
      void api
        .sendDesktopInput(agent.id, payload)
        .then((res) => {
          if (!res.forwarded && res.reason) setError(res.reason);
        })
        .catch((err) => {
          setError(err instanceof Error ? err.message : String(err));
        });
    },
    [agent.id, sendWs],
  );

  const getLogicalDims = useCallback((): { w: number; h: number } => {
    const rfb = rfbRef.current;
    if (rfb && rfb.isConnected && rfb.width > 0 && rfb.height > 0) {
      return { w: rfb.width, h: rfb.height };
    }
    const img = imgRef.current;
    if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
      return { w: img.naturalWidth, h: img.naturalHeight };
    }
    return { w: VIRTUAL_WIDTH, h: VIRTUAL_HEIGHT };
  }, []);

  const mapElementCoords = useCallback(
    (el: HTMLImageElement | HTMLCanvasElement | null, clientX: number, clientY: number): RemotePoint | null => {
      if (!el) return null;
      const logicalW =
        el instanceof HTMLCanvasElement
          ? el.width || VIRTUAL_WIDTH
          : el.naturalWidth > 0
            ? el.naturalWidth
            : VIRTUAL_WIDTH;
      const logicalH =
        el instanceof HTMLCanvasElement
          ? el.height || VIRTUAL_HEIGHT
          : el.naturalHeight > 0
            ? el.naturalHeight
            : VIRTUAL_HEIGHT;
      return mapContentPoint(el, clientX, clientY, logicalW, logicalH, true);
    },
    [],
  );

  const mapPointerCoords = useCallback(
    (clientX: number, clientY: number): RemotePoint | null => {
      const activeEl = vncConnected ? canvasRef.current : imgRef.current;
      return mapElementCoords(activeEl, clientX, clientY);
    },
    [mapElementCoords, vncConnected],
  );

  const normalizedToRemote = useCallback(
    (pos: NormalizedPoint): RemotePoint => {
      const { w, h } = getLogicalDims();
      return {
        x: Math.max(0, Math.min(w - 1, Math.round(pos.x * w))),
        y: Math.max(0, Math.min(h - 1, Math.round(pos.y * h))),
      };
    },
    [getLogicalDims],
  );

  const sendRemoteClick = useCallback(
    (pt: RemotePoint, button: 'left' | 'right' = 'left', clickCount = 1) => {
      if (rfbRef.current?.isConnected) {
        for (let i = 0; i < clickCount; i += 1) {
          rfbRef.current.setButtonDown(pt.x, pt.y, button, true);
          rfbRef.current.setButtonDown(pt.x, pt.y, button, false);
        }
        return;
      }
      if (clickCount >= 2 && button === 'left') {
        sendInput({ type: 'mouse', eventType: 'dblclick', x: pt.x, y: pt.y, button: 'left' });
      } else {
        sendInput({ type: 'mouse', eventType: 'mousePressed', x: pt.x, y: pt.y, button });
        sendInput({ type: 'mouse', eventType: 'mouseReleased', x: pt.x, y: pt.y, button });
      }
    },
    [sendInput],
  );

  const sendRemoteScroll = useCallback(
    (pt: RemotePoint, deltaX: number, deltaY: number) => {
      if (rfbRef.current?.isConnected) {
        rfbRef.current.sendWheel(pt.x, pt.y, deltaX, deltaY);
        return;
      }
      sendInput({ type: 'wheel', x: pt.x, y: pt.y, deltaX, deltaY });
    },
    [sendInput],
  );

  const { touchHandlers, longPressRing } = useDirectTouchGestures({
    enabled: isIsolated && status === 'running' && isTakeOver,
    inputMode,
    containerRef: viewportWrapRef,
    transform: zoomPan,
    onTransformChange: setZoomPan,
    mapClientPoint: mapPointerCoords,
    onLeftClick: (pt) => sendRemoteClick(pt, 'left', 1),
    onRightClick: (pt) => sendRemoteClick(pt, 'right', 1),
    onDoubleClick: (pt) => sendRemoteClick(pt, 'left', 2),
    onScroll: sendRemoteScroll,
    onAnyTouch: revealControls,
  });

  const handleHoldDragChange = useCallback(
    (next: boolean) => {
      setHoldDrag(next);
      const pt = normalizedToRemote(virtualCursor);
      if (rfbRef.current?.isConnected) {
        rfbRef.current.setButtonDown(pt.x, pt.y, 'left', next);
      } else {
        sendInput({
          type: 'mouse',
          eventType: next ? 'mousePressed' : 'mouseReleased',
          x: pt.x,
          y: pt.y,
          button: 'left',
        });
      }
    },
    [normalizedToRemote, sendInput, virtualCursor],
  );

  const mapDomKeyToXdo = (e: React.KeyboardEvent): string | null => {
    const k = e.key;
    if (
      k === 'Control' ||
      k === 'Shift' ||
      k === 'Alt' ||
      k === 'Meta' ||
      k === 'Super' ||
      k === 'OS' ||
      k === 'AltGraph' ||
      k === 'CapsLock' ||
      k === 'NumLock'
    ) {
      return null;
    }
    const specialMap: Record<string, string> = {
      Backspace: 'BackSpace',
      Enter: 'Return',
      Escape: 'Escape',
      Tab: 'Tab',
      ' ': 'space',
      Delete: 'Delete',
      Insert: 'Insert',
      Home: 'Home',
      End: 'End',
      PageUp: 'Prior',
      PageDown: 'Next',
      ArrowUp: 'Up',
      ArrowDown: 'Down',
      ArrowLeft: 'Left',
      ArrowRight: 'Right',
    };
    const keySym = specialMap[k] ?? (k.length === 1 && (e.ctrlKey || e.altKey || e.metaKey) ? k.toLowerCase() : k);
    return [
      e.ctrlKey || modifiers.ctrl ? 'ctrl' : '',
      e.altKey || modifiers.alt ? 'alt' : '',
      e.metaKey || modifiers.meta ? 'super' : '',
      (e.shiftKey || modifiers.shift) && (k.length > 1 || e.ctrlKey || e.altKey || e.metaKey || modifiers.ctrl || modifiers.alt || modifiers.meta)
        ? 'shift'
        : '',
      keySym,
    ]
      .filter(Boolean)
      .join('+');
  };

  const handleSpecialKey = useCallback(
    (spec: SpecialKeyDef, mods: StickyModifiers) => {
      if (rfbRef.current?.isConnected) {
        const fakeEv = { key: spec.key, code: spec.code } as KeyboardEvent;
        const ks = domKeyToX11Keysym(fakeEv);
        if (ks !== null) {
          const pressedMods = X11_MOD_KEYSYMS.filter((m) => mods[m.key]).map((m) => m.sym);
          for (const mSym of pressedMods) rfbRef.current.sendKey(mSym, true);
          rfbRef.current.sendKey(ks, true);
          rfbRef.current.sendKey(ks, false);
          for (const mSym of pressedMods.reverse()) rfbRef.current.sendKey(mSym, false);
        }
        return;
      }
      const combo = [
        mods.ctrl ? 'ctrl' : '',
        mods.alt ? 'alt' : '',
        mods.meta ? 'super' : '',
        mods.shift ? 'shift' : '',
        spec.xdo,
      ]
        .filter(Boolean)
        .join('+');
      sendInput({ type: 'key', key: combo });
    },
    [sendInput],
  );

  const handlePasteText = useCallback(
    (text: string) => {
      if (rfbRef.current?.isConnected) {
        rfbRef.current.sendClipboardText(text);
        rfbRef.current.sendKey(0xffe3, true); // Ctrl down
        rfbRef.current.sendKey(0x76, true); // v down
        rfbRef.current.sendKey(0x76, false); // v up
        rfbRef.current.sendKey(0xffe3, false); // Ctrl up
      } else {
        sendInput({ type: 'clipboard', text });
        sendInput({ type: 'key', key: 'ctrl+v' });
      }
    },
    [sendInput],
  );

  const handleWake = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await api.wakeDesktop(agent.id);
      onDesktopStateUpdated(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSleep = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await api.sleepDesktop(agent.id);
      updateFrameSrc(null);
      if (next) onDesktopStateUpdated(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRecheck = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.getContainerEngineHealth();
      const next = await api.getDesktopState(agent.id);
      onDesktopStateUpdated(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStartEngine = async () => {
    if (startingEngine || busy) return;
    setStartingEngine(true);
    setError(null);
    setEngineActionStatus('Starting / recovering local container engine (10–45s on Windows)...');
    try {
      const res = await api.startContainerEngine({ waitForReady: true, timeoutMs: 60_000 });
      await api.getDesktopState(agent.id).then(onDesktopStateUpdated).catch(() => {});
      if (!res.ok) {
        setError(res.error ?? res.message ?? 'Failed to start container engine.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await api.getDesktopState(agent.id).then(onDesktopStateUpdated).catch(() => {});
    } finally {
      setStartingEngine(false);
      setEngineActionStatus(null);
    }
  };

  const handleStartAndWake = async () => {
    if (startingEngine || busy) return;
    setStartingEngine(true);
    setBusy(true);
    setError(null);
    setEngineActionStatus('Starting container engine & waking desktop VM...');
    try {
      const next = await api.wakeDesktop(agent.id, { autoStartEngine: true });
      onDesktopStateUpdated(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await api.getDesktopState(agent.id).then(onDesktopStateUpdated).catch(() => {});
    } finally {
      setStartingEngine(false);
      setBusy(false);
      setEngineActionStatus(null);
    }
  };

  const handleTakeOver = async () => {
    onTakeOverAutoWiden?.();
    if (!sendWs({ type: 'takeover' })) {
      const next = await api.takeOverDesktop(agent.id);
      onDesktopStateUpdated(next);
    }
  };

  const handleFitVm = async () => {
    const rect = viewportWrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    setBusy(true);
    setError(null);
    try {
      const targetW = Math.max(800, Math.min(2560, Math.round(rect.width)));
      const targetH = Math.max(500, Math.min(1600, Math.round(rect.height)));
      const res = await api.resizeDesktop(agent.id, targetW, targetH);
      if (!res.ok) {
        setError(res.detail || 'Could not resize desktop viewport.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleHandBack = async () => {
    if (holdDrag) handleHoldDragChange(false);
    if (!sendWs({ type: 'hand_back' })) {
      const next = await api.handBackDesktop(agent.id);
      onDesktopStateUpdated(next);
    }
  };

  const buttonName = (button: number): 'left' | 'middle' | 'right' =>
    button === 2 ? 'right' : button === 1 ? 'middle' : 'left';

  const statusMeta: Record<string, { label: string; color: string; bg: string }> = {
    engine_offline: { label: 'Container Engine Offline', color: 'var(--status-danger)', bg: 'var(--status-danger-bg)' },
    asleep: { label: 'Asleep', color: 'var(--text-muted)', bg: 'var(--bg-elevated)' },
    waking: { label: 'Waking...', color: 'var(--accent-primary)', bg: 'var(--accent-bg)' },
    stopping: { label: 'Stopping...', color: 'var(--accent-primary)', bg: 'var(--accent-bg)' },
    running: isTakeOver
      ? { label: 'You Are in Control', color: 'var(--accent-primary)', bg: 'var(--accent-bg-strong)' }
      : { label: 'Running', color: 'var(--status-success)', bg: 'var(--status-success-bg)' },
    error: { label: 'Error', color: 'var(--status-danger)', bg: 'var(--status-danger-bg)' },
  };
  const pill = statusMeta[status] ?? statusMeta.asleep;
  const anyReconnecting = wsReconnecting || (status === 'running' && vncReconnecting && !vncConnected);
  const safeFrameSrc = toSafeBlobFrameUrl(frameSrc);

  if (!isIsolated) {
    return (
      <div className="p-4 border control-radius space-y-2 text-xs" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}>
        <div className="font-mono-tech text-[11px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
          SANDBOXED HOST (TIER 1 BUILT-IN SANDBOX) ACTIVE
        </div>
        <p style={{ color: 'var(--text-secondary)' }}>
          {agent.name} uses the zero-install <strong>Sandboxed Host (Tier 1 Built-in Sandbox)</strong> — files and terminal stay scoped inside the agent&apos;s workspace (NOT full host desktop access) alongside the embedded Playwright browser. Direct host mouse/keyboard control is disabled by default and requires explicit per-agent opt-in + per-action approval. To run a full isolated Linux desktop container via Podman or containerd, edit this agent and switch Environment Mode to <strong>Isolated Desktop VM</strong>.
        </p>
      </div>
    );
  }

  const companionControls =
    status === 'running' && isTakeOver ? (
      <div className="flex flex-col gap-1.5 h-full min-h-0">
        {inputMode === 'trackpad' && (
          <VirtualTrackpadSurface
            cursor={virtualCursor}
            onCursorChange={setVirtualCursor}
            holdDrag={holdDrag}
            onHoldDragChange={handleHoldDragChange}
            onMove={(pos) => {
              const now = performance.now();
              if (now - lastMoveSentRef.current < (holdDrag ? 24 : 32)) return;
              lastMoveSentRef.current = now;
              const pt = normalizedToRemote(pos);
              if (rfbRef.current?.isConnected) {
                rfbRef.current.sendPointer(pt.x, pt.y);
              } else {
                sendInput({ type: 'mouse', eventType: 'mouseMoved', x: pt.x, y: pt.y });
              }
            }}
            onLeftClick={(pos) => sendRemoteClick(normalizedToRemote(pos), 'left', 1)}
            onRightClick={(pos) => sendRemoteClick(normalizedToRemote(pos), 'right', 1)}
            onDoubleClick={(pos) => sendRemoteClick(normalizedToRemote(pos), 'left', 2)}
            onScroll={(pos, dx, dy) => sendRemoteScroll(normalizedToRemote(pos), dx, dy)}
            className={tabletopControlsHost ? 'flex-1 min-h-0' : ''}
          />
        )}
        <MobileSpecialKeyStrip
          mobileText={mobileText}
          onMobileTextChange={setMobileText}
          onSendText={(text) => {
            if (rfbRef.current?.isConnected) rfbRef.current.sendText(text);
            else sendInput({ type: 'insert_text', text });
          }}
          onPasteText={handlePasteText}
          modifiers={modifiers}
          onModifiersChange={setModifiers}
          onSpecialKey={handleSpecialKey}
          placeholder="Type text to send to desktop..."
        />
      </div>
    ) : isTabletopMode && status === 'running' && (tabletopControlsHost || tabletopBottomSlot) ? (
      <div className="flex flex-col items-center justify-center h-full gap-2.5 p-3 text-center">
        <div className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
          Take over to enable the Virtual Trackpad and shortcut keys on the lower deck.
        </div>
        <TakeOverControlBanner
          isTakeOver={false}
          disabled={busy}
          onTakeOver={() => void handleTakeOver()}
          onRelease={() => void handleHandBack()}
        />
      </div>
    ) : null;

  const shouldPortalControls = isTabletopMode && Boolean(tabletopControlsHost);

  return (
    <div
      ref={rootRef}
      className={
        isFullscreen
          ? 'fixed inset-0 z-[120] flex flex-col gap-2 p-2 text-xs bg-[#06070a]'
          : 'flex flex-col h-full min-h-[380px] gap-2 text-xs'
      }
      style={
        isFullscreen
          ? {
              paddingTop: 'max(8px, env(safe-area-inset-top, 0px))',
              paddingBottom: 'max(8px, env(safe-area-inset-bottom, 0px))',
              paddingLeft: 'max(8px, env(safe-area-inset-left, 0px))',
              paddingRight: 'max(8px, env(safe-area-inset-right, 0px))',
            }
          : undefined
      }
      data-testid="live-desktop-panel"
    >
      {/* Compact Header Strip */}
      {(!isFullscreen || controlsVisible) && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-1.5 shrink-0">
            <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
              <Monitor className="w-3.5 h-3.5 shrink-0" style={{ color: pill.color }} />
              <span
                data-testid="desktop-status-pill"
                className="px-2 py-0.5 border font-mono-tech text-[9.5px] font-semibold whitespace-nowrap"
                style={{ backgroundColor: pill.bg, borderColor: pill.color, color: pill.color }}
              >
                {pill.label}
              </span>
              {anyReconnecting && (
                <span
                  data-testid="desktop-reconnecting-badge"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 border font-mono-tech text-[8.5px] whitespace-nowrap"
                  style={{
                    backgroundColor: 'rgba(245, 158, 11, 0.1)',
                    borderColor: 'rgba(245, 158, 11, 0.45)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  <WifiOff className="w-2.5 h-2.5" />
                  Reconnecting...
                </span>
              )}
              {status === 'running' && (
                <>
                  <span
                    className="px-1.5 py-0.5 border font-mono-tech text-[8.5px] whitespace-nowrap"
                    style={{
                      borderColor: vncConnected ? 'var(--status-success-muted)' : 'var(--border-subtle)',
                      color: vncConnected ? 'var(--status-success)' : 'var(--text-muted)',
                    }}
                  >
                    {vncConnected ? 'LIVE VNC' : vncFallback ? 'PNG FALLBACK' : 'CONNECTING VNC'}
                  </span>
                  <span
                    className="font-mono-tech text-[9px]"
                    style={{ color: isTakeOver ? (viewportFocused ? 'var(--status-success)' : 'var(--accent-primary)') : 'var(--text-muted)' }}
                  >
                    {isTakeOver
                      ? viewportFocused
                        ? 'INPUT LIVE · FOCUSED'
                        : 'TAP OR CLICK DESKTOP'
                      : wsConnected
                        ? 'WATCH ONLY'
                        : 'RECONNECTING...'}
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-1 flex-wrap">
              {status === 'engine_offline' ? (
                <>
                  <button
                    type="button"
                    data-testid="desktop-start-engine-btn"
                    disabled={busy || startingEngine}
                    onClick={() => void handleStartEngine()}
                    className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                    style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success)', color: 'var(--status-success)' }}
                  >
                    {startingEngine ? (
                      <>
                        <RefreshCw className="w-3 h-3 animate-spin" />
                        Starting Engine...
                      </>
                    ) : (
                      <>
                        <Power className="w-3 h-3" />
                        Start Engine
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    data-testid="desktop-recheck-btn"
                    disabled={busy || startingEngine}
                    onClick={() => void handleRecheck()}
                    className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer disabled:opacity-40"
                    style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
                  >
                    <RefreshCw className={`w-3 h-3 ${busy && !startingEngine ? 'animate-spin' : ''}`} />
                    Recheck
                  </button>
                </>
              ) : status === 'running' ? (
                <>
                  {!isTakeOver && (
                    <TakeOverControlBanner
                      isTakeOver={false}
                      disabled={busy}
                      onTakeOver={() => void handleTakeOver()}
                      onRelease={() => void handleHandBack()}
                      takeOverTestId="desktop-take-over-btn"
                      releaseTestId="desktop-hand-back-btn"
                    />
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSleep()}
                    className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    title="Sleep container (preserves /home/agent)"
                  >
                    <Moon className="w-3 h-3" />
                    Sleep
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={busy || status === 'waking' || status === 'stopping'}
                  onClick={() => void handleWake()}
                  data-testid="desktop-wake-btn"
                  className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                  style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success)', color: 'var(--status-success)' }}
                >
                  <Power className="w-3 h-3" />
                  {status === 'waking' ? 'Waking...' : 'Wake'}
                </button>
              )}

              {status === 'running' && (
                <button
                  type="button"
                  disabled={busy}
                  data-testid="desktop-fit-vm-btn"
                  onClick={() => void handleFitVm()}
                  className="px-1.5 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer disabled:opacity-40"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                  title="Resize VM display to fit panel dimensions"
                >
                  Fit VM
                </button>
              )}

              {status === 'running' && isTakeOver && (
                <button
                  type="button"
                  onClick={() => setShowClipboard((v) => !v)}
                  className="p-1 border cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                  title="Send clipboard text to desktop"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                </button>
              )}

              {onExpandToggle && !isFullscreen && (
                <button
                  type="button"
                  onClick={onExpandToggle}
                  className="p-1 border cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                  title={expanded ? 'Exit fullscreen' : 'Pop-out / fullscreen'}
                >
                  {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                </button>
              )}
            </div>
          </div>

          {status === 'running' && isTakeOver && (
            <TakeOverControlBanner
              isTakeOver
              disabled={busy}
              label="DESKTOP CONTROL ACTIVE · TOUCH, TRACKPAD, OR KEYBOARD"
              onTakeOver={() => void handleTakeOver()}
              onRelease={() => void handleHandBack()}
              takeOverTestId="desktop-take-over-btn"
              releaseTestId="desktop-hand-back-btn"
              compact={isFullscreen}
            />
          )}

          {desktopState?.takeoverRequested && desktopState.takeoverReason && (
            <div
              className="px-2.5 py-2 border control-radius flex items-start gap-2 text-[11px]"
              style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--text-primary)' }}
            >
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--status-danger)' }} />
              <div>
                <strong>Take Over Needed:</strong> {desktopState.takeoverReason}
              </div>
            </div>
          )}

          {(error || desktopState?.lastError) && (
            <div
              className="px-2.5 py-1.5 border text-[10.5px] font-mono-tech"
              style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger)' }}
            >
              {error ?? desktopState?.lastError}
            </div>
          )}

          {showClipboard && isTakeOver && (
            <div className="flex items-center gap-1.5">
              <input
                value={clipboardText}
                onChange={(e) => setClipboardText(e.target.value)}
                placeholder="Paste text to container clipboard..."
                className="flex-1 px-2 py-1 border text-[11px] outline-none"
                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              />
              <button
                type="button"
                onClick={() => {
                  if (clipboardText) {
                    handlePasteText(clipboardText);
                    setClipboardText('');
                    setShowClipboard(false);
                  }
                }}
                className="px-2 py-1 border font-mono-tech text-[10px] cursor-pointer"
                style={{ borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
              >
                Send
              </button>
            </div>
          )}
        </>
      )}

      {/* Viewport Surface */}
      <div
        ref={viewportWrapRef}
        tabIndex={0}
        onFocus={() => setViewportFocused(true)}
        onBlur={() => {
          setViewportFocused(false);
          draggingRef.current = false;
          rfbRef.current?.releaseAllInput();
        }}
        onTouchStart={touchHandlers.onTouchStart}
        onTouchMove={touchHandlers.onTouchMove}
        onTouchEnd={touchHandlers.onTouchEnd}
        onTouchCancel={touchHandlers.onTouchCancel}
        onClick={() => {
          if (isFullscreen && !controlsVisible) revealControls();
        }}
        onKeyDown={(e) => {
          if (!isTakeOver) return;
          const target = e.target as HTMLElement | null;
          if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          if (rfbRef.current?.isConnected) {
            const ks = domKeyToX11Keysym(e.nativeEvent);
            if (ks !== null) rfbRef.current.sendKey(ks, true);
            return;
          }
          if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
            sendInput({ type: 'insert_text', text: e.key });
          } else {
            const combo = mapDomKeyToXdo(e);
            if (combo) sendInput({ type: 'key', key: combo });
          }
        }}
        onKeyUp={(e) => {
          if (!isTakeOver || !rfbRef.current?.isConnected) return;
          const target = e.target as HTMLElement | null;
          if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          const ks = domKeyToX11Keysym(e.nativeEvent);
          if (ks !== null) rfbRef.current.sendKey(ks, false);
        }}
        className="relative flex-1 min-h-[240px] border overflow-hidden flex items-center justify-center outline-none touch-none"
        style={{
          backgroundColor: '#090c11',
          borderColor: isTakeOver ? (viewportFocused ? 'var(--status-success)' : 'var(--accent-primary)') : 'var(--border-subtle)',
        }}
      >
        <div
          className={
            status === 'running' && (vncConnected || safeFrameSrc)
              ? 'relative max-w-full max-h-full flex items-center justify-center will-change-transform'
              : 'hidden'
          }
          style={{
            transform: `translate3d(${zoomPan.panX}px, ${zoomPan.panY}px, 0) scale(${zoomPan.zoom})`,
            transformOrigin: 'center center',
          }}
        >
          <canvas
            ref={canvasRef}
            width={VIRTUAL_WIDTH}
            height={VIRTUAL_HEIGHT}
            className={status === 'running' && vncConnected ? 'max-w-full max-h-full w-auto h-auto block select-none' : 'hidden'}
            style={{ cursor: 'default' }}
            onMouseDown={(e) => {
              if (!isTakeOver || !rfbRef.current?.isConnected) return;
              e.preventDefault();
              viewportWrapRef.current?.focus();
              draggingRef.current = true;
              const pt = mapElementCoords(canvasRef.current, e.clientX, e.clientY);
              if (pt) rfbRef.current.setButtonDown(pt.x, pt.y, buttonName(e.button), true);
            }}
            onMouseUp={(e) => {
              if (!isTakeOver || !rfbRef.current?.isConnected) return;
              e.preventDefault();
              draggingRef.current = false;
              const pt = mapElementCoords(canvasRef.current, e.clientX, e.clientY);
              if (pt) rfbRef.current.setButtonDown(pt.x, pt.y, buttonName(e.button), false);
            }}
            onMouseMove={(e) => {
              if (!isTakeOver || !rfbRef.current?.isConnected) return;
              const now = performance.now();
              if (now - lastMoveSentRef.current < 16) return;
              lastMoveSentRef.current = now;
              const pt = mapElementCoords(canvasRef.current, e.clientX, e.clientY);
              if (pt) rfbRef.current.sendPointer(pt.x, pt.y);
            }}
            onContextMenu={(e) => {
              if (isTakeOver) e.preventDefault();
            }}
            onWheel={(e) => {
              if (!isTakeOver || !rfbRef.current?.isConnected) return;
              e.preventDefault();
              const pt = mapElementCoords(canvasRef.current, e.clientX, e.clientY);
              if (pt) rfbRef.current.sendWheel(pt.x, pt.y, e.deltaX, e.deltaY);
            }}
          />

          {status === 'running' && !vncConnected && safeFrameSrc && (
            <img
              ref={imgRef}
              src={safeFrameSrc}
              alt={`${agent.name} isolated desktop`}
              draggable={false}
              className="max-w-full max-h-full w-auto h-auto block select-none"
              style={{ cursor: 'default' }}
              onMouseDown={(e) => {
                if (!isTakeOver) return;
                e.preventDefault();
                viewportWrapRef.current?.focus();
                draggingRef.current = true;
                const pt = mapPointerCoords(e.clientX, e.clientY);
                if (pt) {
                  sendInput({
                    type: 'mouse',
                    eventType: 'mousePressed',
                    x: pt.x,
                    y: pt.y,
                    button: buttonName(e.button),
                  });
                }
              }}
              onMouseUp={(e) => {
                if (!isTakeOver) return;
                e.preventDefault();
                draggingRef.current = false;
                const pt = mapPointerCoords(e.clientX, e.clientY);
                if (pt) {
                  sendInput({
                    type: 'mouse',
                    eventType: 'mouseReleased',
                    x: pt.x,
                    y: pt.y,
                    button: buttonName(e.button),
                  });
                }
              }}
              onMouseMove={(e) => {
                if (!isTakeOver) return;
                const now = performance.now();
                if (now - lastMoveSentRef.current < (draggingRef.current ? 45 : 120)) return;
                lastMoveSentRef.current = now;
                const pt = mapPointerCoords(e.clientX, e.clientY);
                if (pt) {
                  sendInput({ type: 'mouse', eventType: 'mouseMoved', x: pt.x, y: pt.y });
                }
              }}
              onDoubleClick={(e) => {
                if (!isTakeOver) return;
                e.preventDefault();
                const pt = mapPointerCoords(e.clientX, e.clientY);
                if (pt) {
                  sendInput({ type: 'mouse', eventType: 'dblclick', x: pt.x, y: pt.y, button: 'left' });
                }
              }}
              onContextMenu={(e) => {
                if (!isTakeOver) return;
                e.preventDefault();
              }}
              onWheel={(e) => {
                if (!isTakeOver) return;
                e.preventDefault();
                const pt = mapPointerCoords(e.clientX, e.clientY);
                sendInput({
                  type: 'wheel',
                  ...(pt ?? {}),
                  deltaX: e.deltaX,
                  deltaY: e.deltaY,
                });
              }}
            />
          )}

          <VirtualCursorOverlay
            position={virtualCursor}
            dragging={holdDrag}
            visible={status === 'running' && isTakeOver && inputMode === 'trackpad'}
          />
        </div>

        {status === 'engine_offline' ? (
          <div className="p-4 max-w-sm text-center space-y-2.5">
            <Monitor className="w-8 h-8 mx-auto opacity-50" style={{ color: 'var(--status-danger)' }} />
            <div className="font-mono-tech text-[11px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              NO LOCAL CONTAINER ENGINE ONLINE
            </div>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Start <strong>Podman</strong> (recommended, Apache 2.0, rootless) or another compatible OCI engine to wake this isolated Linux desktop. All Tier 1 Built-in Sandbox agents continue working normally with zero container engine required.
            </p>
            {engineActionStatus && (
              <div
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] w-full"
                style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
              >
                <RefreshCw className="w-3 h-3 animate-spin shrink-0" />
                <span>{engineActionStatus}</span>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                data-testid="desktop-start-and-wake-btn"
                disabled={busy || startingEngine}
                onClick={() => void handleStartAndWake()}
                className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success)', color: 'var(--status-success)' }}
              >
                <Power className="w-3 h-3" />
                Start &amp; Wake
              </button>
              <button
                type="button"
                data-testid="desktop-offline-start-engine-btn"
                disabled={busy || startingEngine}
                onClick={() => void handleStartEngine()}
                className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
              >
                {startingEngine ? <RefreshCw className="w-3 h-3 animate-spin" /> : <Power className="w-3 h-3" />}
                Start / Recover Engine
              </button>
              <button
                type="button"
                disabled={busy || startingEngine}
                onClick={() => void handleRecheck()}
                className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer disabled:opacity-40"
                style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
              >
                Recheck
              </button>
              {onOpenEnvironmentsSettings && (
                <button
                  type="button"
                  onClick={onOpenEnvironmentsSettings}
                  className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                >
                  <Settings className="w-3 h-3" />
                  Setup Guide
                </button>
              )}
            </div>
          </div>
        ) : !(status === 'running' && (vncConnected || safeFrameSrc)) ? (
          <div className="p-4 max-w-sm text-center space-y-2">
            <Moon className="w-8 h-8 mx-auto opacity-60" style={{ color: 'var(--accent-primary)' }} />
            <div className="font-mono-tech text-[11px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              {status === 'waking' ? 'WAKING CONTAINER...' : status === 'running' ? 'AWAITING FIRST FRAME...' : 'DESKTOP ASLEEP (0 MB RAM)'}
            </div>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Files inside <code>/home/agent</code> persist on disk and remain browsable in the <strong>FILES</strong> tab even while asleep.
            </p>
            <div className="font-mono-tech text-[9.5px] opacity-75" style={{ color: 'var(--text-secondary)' }}>
              {desktopState?.memoryLimitMb ?? 2048} MB RAM · {desktopState?.cpuCores ?? 2} CPU · Shared: {desktopState?.mountSharedFolder ?? 'none'} · Auto-sleep: {desktopState?.idleTimeoutMinutes ?? 15}m
            </div>
          </div>
        ) : null}

        {/* Long-press expanding ring feedback */}
        <LongPressRingIndicator ring={longPressRing} />

        {/* Floating Mobile Takeover Pill */}
        {status === 'running' && (vncConnected || safeFrameSrc) && (isTakeOver || isFullscreen) && (
          <MobileTakeoverPill
            inputMode={inputMode}
            onInputModeChange={(next) => {
              setInputMode(next);
              if (next !== 'trackpad' && holdDrag) handleHoldDragChange(false);
            }}
            zoom={zoomPan.zoom}
            onFitZoom={() => setZoomPan({ zoom: 1, panX: 0, panY: 0 })}
            isFullscreen={isFullscreen}
            onToggleFullscreen={toggleFullscreen}
            visible={!isFullscreen || controlsVisible}
            onReveal={revealControls}
            className="absolute top-2 left-1/2 -translate-x-1/2 z-20"
          />
        )}
      </div>

      {/* Companion Controls (Virtual Trackpad + Special Keys Strip) */}
      {shouldPortalControls && tabletopControlsHost
        ? createPortal(companionControls, tabletopControlsHost)
        : !isFullscreen || controlsVisible
          ? companionControls
          : null}
    </div>
  );
}
