import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AgentRecord, BrowserAgentAction, BrowserProfileRecord } from '@command-center/shared';
import {
  ArrowLeft,
  ArrowRight,
  Globe,
  Maximize2,
  Minimize2,
  Pin,
  PinOff,
  Plus,
  RotateCw,
  Square,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import { api, buildWsUrl } from '../../lib/api.js';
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
  modifiersToFlags,
  useDirectTouchGestures,
  useFullscreenLandscape,
  type NormalizedPoint,
  type RemotePoint,
  type SpecialKeyDef,
  type StickyModifiers,
  type TakeoverInputMode,
  type ZoomPanState,
} from './MobileTakeoverControls.js';

interface LiveBrowserPanelProps {
  agent?: AgentRecord | null;
  profile: BrowserProfileRecord | null;
  allProfiles?: BrowserProfileRecord[];
  onProfileUpdated: (profile: BrowserProfileRecord) => void;
  onBrowserProfilesChanged?: () => Promise<void>;
  onExpandToggle?: () => void;
  expanded?: boolean;
  isTabletopMode?: boolean;
  tabletopBottomSlot?: boolean;
  tabletopControlsHost?: HTMLElement | null;
}

const VIRTUAL_WIDTH = 1280;
const VIRTUAL_HEIGHT = 800;

function computeModifierFlags(e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): number {
  let m = 0;
  if (e.altKey) m |= 1;
  if (e.ctrlKey) m |= 2;
  if (e.metaKey) m |= 4;
  if (e.shiftKey) m |= 8;
  return m;
}

function mouseButtonName(button: number): 'left' | 'middle' | 'right' | 'none' {
  if (button === 0) return 'left';
  if (button === 1) return 'middle';
  if (button === 2) return 'right';
  return 'none';
}

export function LiveBrowserPanel({
  agent,
  profile,
  allProfiles = [],
  onProfileUpdated,
  onBrowserProfilesChanged,
  onExpandToggle,
  expanded = false,
  isTabletopMode = false,
  tabletopBottomSlot = false,
  tabletopControlsHost = null,
}: LiveBrowserPanelProps) {
  const [urlInput, setUrlInput] = useState(profile?.currentUrl ?? 'https://example.com');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const [frameSize, setFrameSize] = useState<{ width: number; height: number }>({
    width: VIRTUAL_WIDTH,
    height: VIRTUAL_HEIGHT,
  });
  const [liveAction, setLiveAction] = useState<BrowserAgentAction | null>(profile?.activeAction ?? null);
  const [mobileText, setMobileText] = useState('');
  const [showProfilePicker, setShowProfilePicker] = useState(false);
  const [newSharedName, setNewSharedName] = useState('');
  const [inputMode, setInputMode] = useState<TakeoverInputMode>(isTabletopMode ? 'trackpad' : 'direct');
  const [zoomPan, setZoomPan] = useState<ZoomPanState>({ zoom: 1, panX: 0, panY: 0 });
  const [modifiers, setModifiers] = useState<StickyModifiers>(DEFAULT_MODIFIERS);
  const [virtualCursor, setVirtualCursor] = useState<NormalizedPoint>({ x: 0.5, y: 0.5 });
  const [holdDrag, setHoldDrag] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const viewportWrapRef = useRef<HTMLDivElement>(null);
  const profileUpdatedRef = useRef(onProfileUpdated);
  profileUpdatedRef.current = onProfileUpdated;

  const { isFullscreen, controlsVisible, toggleFullscreen, revealControls } = useFullscreenLandscape(rootRef);

  const isTakeOver = profile?.controlMode === 'human_takeover' || profile?.mode === 'headed_takeover';

  useEffect(() => {
    if (isTabletopMode) {
      setInputMode('trackpad');
    }
  }, [isTabletopMode]);

  useEffect(() => {
    if (profile?.currentUrl && document.activeElement?.getAttribute('data-role') !== 'browser-url-bar') {
      setUrlInput(profile.currentUrl);
    }
  }, [profile?.id, profile?.currentUrl]);

  useEffect(() => {
    setLiveAction(profile?.activeAction ?? null);
  }, [profile?.activeAction]);

  const sendWs = useCallback((payload: Record<string, unknown>): boolean => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }, []);

  // Release any sticky drag/modifier state when leaving Take Over
  useEffect(() => {
    if (!isTakeOver && holdDrag) {
      setHoldDrag(false);
      sendWs({
        type: 'mouse',
        eventType: 'mouseReleased',
        x: Math.round(virtualCursor.x * VIRTUAL_WIDTH),
        y: Math.round(virtualCursor.y * VIRTUAL_HEIGHT),
        button: 'left',
        clickCount: 1,
        modifiers: 0,
      });
    }
    if (!isTakeOver) {
      setModifiers(DEFAULT_MODIFIERS);
    }
  }, [holdDrag, isTakeOver, sendWs, virtualCursor.x, virtualCursor.y]);

  // Connect CDP screencast WebSocket with exponential backoff + online/visibilitychange resume
  useEffect(() => {
    if (!profile?.id) return;
    setFrameSrc(null);
    setReconnecting(false);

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
      setReconnecting(true);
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
      const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
      const url = buildWsUrl(`/ws/browser/${encodeURIComponent(profile.id)}`, {
        mobile: isMobile ? 1 : 0,
      });
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed || wsRef.current !== ws) return;
        attempts = 0;
        setWsConnected(true);
        setReconnecting(false);
        setError(null);
        ws.send(JSON.stringify({ type: 'viewport', mobile: isMobile }));
      };
      ws.onmessage = (ev) => {
        if (disposed || wsRef.current !== ws) return;
        try {
          const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          if (msg.type === 'frame' && typeof msg.data === 'string') {
            setFrameSrc(`data:image/jpeg;base64,${msg.data}`);
            if (typeof msg.width === 'number' && typeof msg.height === 'number' && msg.width > 0 && msg.height > 0) {
              setFrameSize({ width: msg.width, height: msg.height });
            }
          } else if (msg.type === 'state' && msg.profile) {
            const rec = msg.profile as BrowserProfileRecord;
            profileUpdatedRef.current(rec);
            if (rec.activeAction !== undefined) setLiveAction(rec.activeAction ?? null);
          } else if (msg.type === 'action') {
            setLiveAction((msg.action as BrowserAgentAction | null) ?? null);
          } else if (msg.type === 'error' && typeof msg.message === 'string') {
            setError(msg.message);
          }
        } catch {
          // ignore malformed frame
        }
      };
      ws.onclose = () => {
        if (wsRef.current === ws) wsRef.current = null;
        if (disposed) return;
        setWsConnected(false);
        scheduleReconnect();
      };
      ws.onerror = () => {
        if (disposed) return;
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
        setReconnecting(true);
        connect();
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
  }, [profile?.id]);

  const mapCoords = useCallback((clientX: number, clientY: number): RemotePoint | null => {
    return mapContentPoint(imgRef.current, clientX, clientY, VIRTUAL_WIDTH, VIRTUAL_HEIGHT, true);
  }, []);

  const normalizedToRemote = useCallback((pos: NormalizedPoint): RemotePoint => {
    return {
      x: Math.max(0, Math.min(VIRTUAL_WIDTH - 1, Math.round(pos.x * VIRTUAL_WIDTH))),
      y: Math.max(0, Math.min(VIRTUAL_HEIGHT - 1, Math.round(pos.y * VIRTUAL_HEIGHT))),
    };
  }, []);

  const sendClick = useCallback(
    (pt: RemotePoint, button: 'left' | 'right' = 'left', clickCount = 1) => {
      const modFlags = modifiersToFlags(modifiers);
      sendWs({
        type: 'mouse',
        eventType: 'mousePressed',
        x: pt.x,
        y: pt.y,
        button,
        clickCount,
        modifiers: modFlags,
      });
      sendWs({
        type: 'mouse',
        eventType: 'mouseReleased',
        x: pt.x,
        y: pt.y,
        button,
        clickCount,
        modifiers: modFlags,
      });
    },
    [modifiers, sendWs],
  );

  const handleTouchScroll = useCallback(
    (pt: RemotePoint, deltaX: number, deltaY: number) => {
      sendWs({
        type: 'mouse',
        eventType: 'mouseWheel',
        x: pt.x,
        y: pt.y,
        deltaX,
        deltaY,
        modifiers: modifiersToFlags(modifiers),
      });
    },
    [modifiers, sendWs],
  );

  const { touchHandlers, longPressRing } = useDirectTouchGestures({
    enabled: Boolean(profile) && isTakeOver,
    inputMode,
    containerRef: viewportWrapRef,
    transform: zoomPan,
    onTransformChange: setZoomPan,
    mapClientPoint: mapCoords,
    onLeftClick: (pt) => sendClick(pt, 'left', 1),
    onRightClick: (pt) => sendClick(pt, 'right', 1),
    onDoubleClick: (pt) => sendClick(pt, 'left', 2),
    onScroll: handleTouchScroll,
    onAnyTouch: revealControls,
  });

  const handleHoldDragChange = useCallback(
    (next: boolean) => {
      setHoldDrag(next);
      const pt = normalizedToRemote(virtualCursor);
      sendWs({
        type: 'mouse',
        eventType: next ? 'mousePressed' : 'mouseReleased',
        x: pt.x,
        y: pt.y,
        button: 'left',
        clickCount: 1,
        modifiers: modifiersToFlags(modifiers),
      });
    },
    [modifiers, normalizedToRemote, sendWs, virtualCursor],
  );

  const handleSpecialKey = useCallback(
    (spec: SpecialKeyDef, mods: StickyModifiers) => {
      const modFlags = modifiersToFlags(mods);
      sendWs({
        type: 'key',
        eventType: 'keyDown',
        key: spec.key,
        code: spec.code,
        text: spec.key === 'Enter' ? '\r' : undefined,
        windowsVirtualKeyCode: spec.keyCode,
        modifiers: modFlags,
      });
      sendWs({
        type: 'key',
        eventType: 'keyUp',
        key: spec.key,
        code: spec.code,
        windowsVirtualKeyCode: spec.keyCode,
        modifiers: modFlags,
      });
    },
    [sendWs],
  );

  const handlePasteText = useCallback(
    (text: string) => {
      if (!sendWs({ type: 'insert_text', text })) {
        setError('Live browser connection is reconnecting. Please wait a moment and try pasting again.');
      }
    },
    [sendWs],
  );

  if (!profile) {
    const handleCreateProfile = async () => {
      if (!agent) return;
      setBusy(true);
      setError(null);
      try {
        const created = await api.ensureAgentBrowserProfile(agent.id);
        onProfileUpdated(created);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    return (
      <div className="p-6 text-center rounded-xl border space-y-3" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
        <div className="w-10 h-10 mx-auto rounded-xl border flex items-center justify-center" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
          <Globe className="w-4 h-4" />
        </div>
        <div className="text-[12.5px]">No browser profile assigned to this agent yet.</div>
        {error && (
          <div className="p-2.5 rounded-lg border text-[11.5px] text-left" style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'rgba(244,63,94,0.35)', color: 'var(--status-danger-text)' }}>
            {error}
          </div>
        )}
        {agent && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleCreateProfile()}
            className="h-8 inline-flex items-center gap-1.5 px-3.5 rounded-lg text-[12px] font-medium cursor-pointer disabled:opacity-40 hover:brightness-110"
            style={{ backgroundColor: 'var(--accent-primary)', color: '#090a0d' }}
          >
            <Globe className="w-3.5 h-3.5" />
            {busy ? 'Provisioning…' : 'Create isolated browser'}
          </button>
        )}
      </div>
    );
  }

  const tabs = profile.tabs ?? [];
  const sharedProfiles = allProfiles.filter((p) => p.agentId === null);

  const runRest = async (fn: () => Promise<BrowserProfileRecord | null>) => {
    setBusy(true);
    setError(null);
    try {
      const updated = await fn();
      if (updated) onProfileUpdated(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleTakeOver = () => {
    if (!sendWs({ type: 'takeover' })) {
      void runRest(() => api.takeoverBrowser(profile.id, undefined, false));
    }
  };

  const handleHandBack = () => {
    if (holdDrag) {
      handleHoldDragChange(false);
    }
    if (!sendWs({ type: 'hand_back' })) {
      void runRest(() => api.handBackBrowser(profile.id));
    }
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!isTakeOver) return;
    viewportWrapRef.current?.focus();
    const pt = mapCoords(e.clientX, e.clientY);
    if (!pt) return;
    sendWs({
      type: 'mouse',
      eventType: 'mousePressed',
      x: pt.x,
      y: pt.y,
      button: mouseButtonName(e.button),
      clickCount: e.detail >= 2 ? 2 : 1,
      modifiers: computeModifierFlags(e) | modifiersToFlags(modifiers),
    });
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!isTakeOver) return;
    const pt = mapCoords(e.clientX, e.clientY);
    if (!pt) return;
    sendWs({
      type: 'mouse',
      eventType: 'mouseReleased',
      x: pt.x,
      y: pt.y,
      button: mouseButtonName(e.button),
      clickCount: e.detail >= 2 ? 2 : 1,
      modifiers: computeModifierFlags(e) | modifiersToFlags(modifiers),
    });
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!isTakeOver) return;
    const pt = mapCoords(e.clientX, e.clientY);
    if (!pt) return;
    sendWs({
      type: 'mouse',
      eventType: 'mouseMoved',
      x: pt.x,
      y: pt.y,
      button: 'none',
      modifiers: computeModifierFlags(e) | modifiersToFlags(modifiers),
    });
  };

  const handleWheel = (e: React.WheelEvent<HTMLImageElement>) => {
    if (!isTakeOver) return;
    e.preventDefault();
    const pt = mapCoords(e.clientX, e.clientY);
    if (!pt) return;
    sendWs({
      type: 'mouse',
      eventType: 'mouseWheel',
      x: pt.x,
      y: pt.y,
      deltaX: Math.round(e.deltaX),
      deltaY: Math.round(e.deltaY),
      modifiers: computeModifierFlags(e) | modifiersToFlags(modifiers),
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isTakeOver) return;
    if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
    e.preventDefault();
    const mergedMods = computeModifierFlags(e) | modifiersToFlags(modifiers);
    sendWs({
      type: 'key',
      eventType: 'keyDown',
      key: e.key,
      code: e.code,
      text: e.key.length === 1 && !(mergedMods & 6) ? e.key : undefined,
      windowsVirtualKeyCode: e.keyCode,
      modifiers: mergedMods,
    });
  };

  const handleKeyUp = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isTakeOver) return;
    if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
    e.preventDefault();
    sendWs({
      type: 'key',
      eventType: 'keyUp',
      key: e.key,
      code: e.code,
      windowsVirtualKeyCode: e.keyCode,
      modifiers: computeModifierFlags(e) | modifiersToFlags(modifiers),
    });
  };

  const handleNavigate = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = urlInput.trim();
    if (!raw) return;
    const full = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    if (!sendWs({ type: 'navigate', url: full })) {
      void runRest(() => api.navigateBrowser(profile.id, full));
    }
  };

  const handleCreateShared = async () => {
    const name = newSharedName.trim();
    if (!name || !agent) return;
    setBusy(true);
    setError(null);
    try {
      const shared = await api.createBrowserProfile({ name, agentId: null, headlessDefault: true });
      const attached = await api.ensureAgentBrowserProfile(agent.id, shared.id);
      setNewSharedName('');
      setShowProfilePicker(false);
      onProfileUpdated(attached);
      await onBrowserProfilesChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const boxStyle =
    liveAction?.box && frameSize.width > 0 && frameSize.height > 0
      ? {
          left: `${(liveAction.box.x / VIRTUAL_WIDTH) * 100}%`,
          top: `${(liveAction.box.y / VIRTUAL_HEIGHT) * 100}%`,
          width: `${Math.max(1.5, (liveAction.box.width / VIRTUAL_WIDTH) * 100)}%`,
          height: `${Math.max(2, (liveAction.box.height / VIRTUAL_HEIGHT) * 100)}%`,
        }
      : null;

  const companionControls = isTakeOver ? (
    <div className="flex flex-col gap-1.5 h-full min-h-0">
      {inputMode === 'trackpad' && (
        <VirtualTrackpadSurface
          cursor={virtualCursor}
          onCursorChange={setVirtualCursor}
          holdDrag={holdDrag}
          onHoldDragChange={handleHoldDragChange}
          onMove={(pos) => {
            const pt = normalizedToRemote(pos);
            sendWs({
              type: 'mouse',
              eventType: 'mouseMoved',
              x: pt.x,
              y: pt.y,
              button: holdDrag ? 'left' : 'none',
              modifiers: modifiersToFlags(modifiers),
            });
          }}
          onLeftClick={(pos) => sendClick(normalizedToRemote(pos), 'left', 1)}
          onRightClick={(pos) => sendClick(normalizedToRemote(pos), 'right', 1)}
          onDoubleClick={(pos) => sendClick(normalizedToRemote(pos), 'left', 2)}
          onScroll={(pos, dx, dy) => handleTouchScroll(normalizedToRemote(pos), dx, dy)}
          className={tabletopControlsHost ? 'flex-1 min-h-0' : ''}
        />
      )}
      <MobileSpecialKeyStrip
        mobileText={mobileText}
        onMobileTextChange={setMobileText}
        onSendText={(text) => {
          sendWs({ type: 'insert_text', text });
        }}
        onPasteText={handlePasteText}
        modifiers={modifiers}
        onModifiersChange={setModifiers}
        onSpecialKey={handleSpecialKey}
        placeholder="Click page above, then type or send text here..."
      />
    </div>
  ) : isTabletopMode && (tabletopControlsHost || tabletopBottomSlot) ? (
    <div className="flex flex-col items-center justify-center h-full gap-2.5 p-3 text-center">
      <div className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
        Take over to enable the Virtual Trackpad and shortcut keys on the lower deck.
      </div>
      <TakeOverControlBanner
        isTakeOver={false}
        disabled={busy}
        onTakeOver={handleTakeOver}
        onRelease={handleHandBack}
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
          : 'flex flex-col h-full gap-2 text-xs min-w-0'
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
    >
      {/* Compact Header (auto-hides during fullscreen landscape idle) */}
      {(!isFullscreen || controlsVisible) && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  profile.takeoverRequested
                    ? 'pip-awaiting'
                    : isTakeOver
                      ? 'pip-awaiting'
                      : profile.mode === 'headless'
                        ? 'pip-online'
                        : 'pip-offline'
                }`}
              />
              <button
                type="button"
                onClick={() => setShowProfilePicker((v) => !v)}
                className="inline-flex items-center gap-1 px-2 py-0.5 border control-radius font-mono-tech text-[10px] font-semibold truncate max-w-[190px] cursor-pointer hover:brightness-125"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: profile.isShared ? 'var(--accent-primary)' : 'var(--border-subtle)',
                  color: profile.isShared ? 'var(--accent-primary)' : 'var(--text-primary)',
                }}
                title={`Profile: ${profile.name} (${profile.isShared ? 'Shared' : 'Isolated'}) — click to manage`}
              >
                <Globe className="w-3 h-3 shrink-0" />
                <span className="truncate">{profile.name}</span>
                <span className="text-[8.5px] opacity-75 shrink-0">{profile.isShared ? 'SHARED' : 'ISOLATED'}</span>
              </button>
              {reconnecting ? (
                <span
                  data-testid="browser-reconnecting-badge"
                  className="inline-flex items-center gap-1 font-mono-tech text-[9px] px-1.5 py-0.5 border shrink-0"
                  style={{
                    backgroundColor: 'rgba(245, 158, 11, 0.1)',
                    borderColor: 'rgba(245, 158, 11, 0.45)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  <WifiOff className="w-2.5 h-2.5" />
                  Reconnecting...
                </span>
              ) : (
                <span
                  className="font-mono-tech text-[9px] px-1.5 py-0.5 border shrink-0"
                  style={{
                    borderColor: wsConnected ? 'var(--status-success-muted)' : 'var(--border-subtle)',
                    color: wsConnected ? 'var(--status-success)' : 'var(--text-muted)',
                  }}
                >
                  {wsConnected ? 'LIVE CDP' : 'CONNECTING'}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {!isTakeOver && (
                <TakeOverControlBanner
                  isTakeOver={false}
                  disabled={busy}
                  onTakeOver={handleTakeOver}
                  onRelease={handleHandBack}
                  takeOverTestId="browser-take-over-btn"
                  releaseTestId="browser-hand-back-btn"
                />
              )}
              {onExpandToggle && !isFullscreen && (
                <button
                  type="button"
                  onClick={onExpandToggle}
                  className="p-1.5 border control-radius cursor-pointer hover:brightness-125"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                  title={expanded ? 'Exit expanded view' : 'Expand Live Browser'}
                  aria-label={expanded ? 'Exit expanded view' : 'Expand Live Browser'}
                >
                  {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                </button>
              )}
            </div>
          </div>

          {/* Prominent Amber Control Banner during Take Over */}
          {isTakeOver && (
            <TakeOverControlBanner
              isTakeOver
              disabled={busy}
              label="BROWSER CONTROL ACTIVE · TOUCH OR TYPE"
              onTakeOver={handleTakeOver}
              onRelease={handleHandBack}
              takeOverTestId="browser-take-over-btn"
              releaseTestId="browser-hand-back-btn"
              compact={isFullscreen}
            />
          )}

          {/* Optional Profile Switcher / Shared Profile Creator */}
          {showProfilePicker && agent && (
            <div
              className="p-2 border control-radius space-y-2 text-[11px] shrink-0"
              style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-default)' }}
            >
              <div className="flex items-center justify-between">
                <span className="font-mono-tech text-[9.5px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                  BROWSER PROFILE ({profile.isShared ? 'SHARED' : 'ISOLATED'})
                </span>
                <button type="button" onClick={() => setShowProfilePicker(false)} className="cursor-pointer" style={{ color: 'var(--text-muted)' }}>
                  <X className="w-3 h-3" />
                </button>
              </div>
              {profile.isShared && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    void runRest(async () => {
                      const isolated = await api.ensureAgentBrowserProfile(agent.id, null);
                      await onBrowserProfilesChanged?.();
                      setShowProfilePicker(false);
                      return isolated;
                    });
                  }}
                  className="w-full px-2 py-1 border font-mono-tech text-[9.5px] font-semibold cursor-pointer hover:brightness-125"
                  style={{
                    borderColor: 'var(--status-success-muted)',
                    backgroundColor: 'var(--status-success-bg)',
                    color: 'var(--status-success)',
                  }}
                >
                  Switch to Isolated Profile
                </button>
              )}
              {sharedProfiles.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {sharedProfiles.map((sp) => (
                    <div
                      key={sp.id}
                      className="inline-flex items-center border"
                      style={{
                        borderColor: sp.id === profile.id ? 'var(--accent-primary)' : 'var(--border-subtle)',
                      }}
                    >
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          void runRest(async () => {
                            const attached = await api.ensureAgentBrowserProfile(agent.id, sp.id);
                            await onBrowserProfilesChanged?.();
                            return attached;
                          });
                        }}
                        className="px-2 py-0.5 font-mono-tech text-[9.5px] cursor-pointer"
                        style={{
                          color: sp.id === profile.id ? 'var(--accent-primary)' : 'var(--text-secondary)',
                        }}
                      >
                        Use {sp.name}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        title={`Delete shared profile ${sp.name}`}
                        aria-label={`Delete shared profile ${sp.name}`}
                        onClick={() => {
                          void runRest(async () => {
                            await api.deleteBrowserProfile(sp.id);
                            await onBrowserProfilesChanged?.();
                            return null;
                          });
                        }}
                        className="px-1 py-0.5 border-l cursor-pointer hover:brightness-125"
                        style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-danger)' }}
                      >
                        <Trash2 className="w-2.5 h-2.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex gap-1.5">
                <input
                  value={newSharedName}
                  onChange={(e) => setNewSharedName(e.target.value)}
                  placeholder="New shared profile name..."
                  className="flex-1 min-w-0 px-2 py-1 border outline-none text-[10.5px]"
                  style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                />
                <button
                  type="button"
                  disabled={!newSharedName.trim() || busy}
                  onClick={() => void handleCreateShared()}
                  className="px-2 py-1 border font-mono-tech text-[9.5px] font-semibold cursor-pointer disabled:opacity-40"
                  style={{ borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
                >
                  CREATE SHARED
                </button>
              </div>
            </div>
          )}

          {/* Takeover Needed Banner */}
          {profile.takeoverRequested && (
            <div
              className="p-2 border control-radius shrink-0 space-y-0.5"
              style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)' }}
            >
              <div className="font-mono-tech text-[10px] font-bold" style={{ color: 'var(--status-danger-text)' }}>
                TAKE OVER NEEDED
              </div>
              <div className="text-[11px]" style={{ color: 'var(--text-primary)' }}>
                {profile.takeoverReason || 'Manual verification, CAPTCHA, or sign-in required.'}
              </div>
            </div>
          )}

          {error && (
            <div
              className="px-2 py-1 border text-[11px] flex items-center justify-between gap-2 shrink-0"
              style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}
            >
              <span className="truncate">{error}</span>
              <button type="button" onClick={() => setError(null)} className="cursor-pointer"><X className="w-3 h-3" /></button>
            </div>
          )}

          {/* Tab Strip */}
          {!isFullscreen && (
            <div className="flex items-center gap-1 overflow-x-auto pb-0.5 shrink-0">
              {tabs.map((tab) => (
                <div
                  key={tab.tabId}
                  className="inline-flex items-center gap-1 px-2 py-1 border control-radius max-w-[160px] shrink-0"
                  style={{
                    backgroundColor: tab.active ? 'var(--accent-bg)' : 'var(--bg-input)',
                    borderColor: tab.active ? 'var(--border-focus)' : 'var(--border-subtle)',
                    color: tab.active ? 'var(--accent-primary)' : 'var(--text-secondary)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => sendWs({ type: 'switch_tab', tabId: tab.tabId })}
                    className="truncate text-[10px] font-mono-tech cursor-pointer text-left max-w-[96px]"
                    title={tab.url}
                  >
                    {tab.title || (tab.url && tab.url !== 'about:blank' ? tab.url.replace(/^https?:\/\//, '') : 'New Tab')}
                  </button>
                  <button
                    type="button"
                    onClick={() => sendWs({ type: 'pin_tab', tabId: tab.tabId, pinned: !tab.pinned })}
                    className="opacity-70 hover:opacity-100 cursor-pointer"
                    title={tab.pinned ? 'Unpin tab' : 'Pin tab'}
                  >
                    {tab.pinned ? <Pin className="w-2.5 h-2.5" /> : <PinOff className="w-2.5 h-2.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => sendWs({ type: 'close_tab', tabId: tab.tabId })}
                    className="opacity-70 hover:opacity-100 cursor-pointer"
                    title="Close tab"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() => sendWs({ type: 'new_tab' })}
                className="p-1 border control-radius cursor-pointer shrink-0 hover:brightness-125"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}
                title="Open new tab"
                aria-label="Open new tab"
              >
                <Plus className="w-3 h-3" />
              </button>
              {tabs.some((t) => t.temporary && !t.pinned) && (
                <button
                  type="button"
                  onClick={() => void runRest(() => api.closeTempBrowserTabs(profile.id).then((r) => r.profile))}
                  className="p-1 border control-radius cursor-pointer shrink-0 hover:brightness-125"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                  title="Close temporary task tabs"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>
          )}

          {/* Navigation Bar */}
          <form onSubmit={handleNavigate} className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => sendWs({ type: 'back' })}
              className="p-1.5 border cursor-pointer disabled:opacity-35"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)', backgroundColor: 'var(--bg-input)' }}
              title="Back"
              aria-label="Back"
            >
              <ArrowLeft className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => sendWs({ type: 'forward' })}
              className="p-1.5 border cursor-pointer disabled:opacity-35"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)', backgroundColor: 'var(--bg-input)' }}
              title="Forward"
              aria-label="Forward"
            >
              <ArrowRight className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => sendWs({ type: 'reload' })}
              className="p-1.5 border cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)', backgroundColor: 'var(--bg-input)' }}
              title="Reload"
              aria-label="Reload"
            >
              <RotateCw className="w-3 h-3" />
            </button>
            <input
              data-role="browser-url-bar"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              disabled={!isTakeOver && profile.mode !== 'stopped'}
              className="flex-1 min-w-0 px-2 py-1 border outline-none font-mono-tech text-[10.5px] disabled:opacity-75"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: isTakeOver ? 'var(--accent-primary)' : 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
              placeholder="https://..."
            />
            <button
              type="submit"
              disabled={busy}
              className="px-2 py-1 border font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
              style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)', backgroundColor: 'var(--bg-elevated)' }}
            >
              GO
            </button>
            {profile.mode !== 'stopped' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void runRest(() => api.stopBrowser(profile.id))}
                className="p-1.5 border cursor-pointer"
                style={{ borderColor: 'var(--status-danger)', color: 'var(--status-danger)' }}
                title="Stop browser context (cookies stay saved)"
                aria-label="Stop browser"
              >
                <Square className="w-3 h-3 fill-current" />
              </button>
            )}
          </form>
        </>
      )}

      {/* Live Screencast Viewport */}
      <div
        ref={viewportWrapRef}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        onTouchStart={touchHandlers.onTouchStart}
        onTouchMove={touchHandlers.onTouchMove}
        onTouchEnd={touchHandlers.onTouchEnd}
        onTouchCancel={touchHandlers.onTouchCancel}
        onClick={() => {
          if (isFullscreen && !controlsVisible) revealControls();
        }}
        className="relative flex-1 min-h-[220px] border overflow-hidden bg-black flex items-center justify-center outline-none focus:ring-1 touch-none"
        style={{
          borderColor: isTakeOver ? 'var(--accent-primary)' : 'var(--border-subtle)',
        }}
      >
        {frameSrc ? (
          <div
            className="relative max-w-full max-h-full w-full flex items-center justify-center will-change-transform"
            style={{
              transform: `translate3d(${zoomPan.panX}px, ${zoomPan.panY}px, 0) scale(${zoomPan.zoom})`,
              transformOrigin: 'center center',
            }}
          >
            <div className="relative w-full">
              <img
                ref={imgRef}
                src={frameSrc}
                alt={profile.title || 'Live agent browser'}
                draggable={false}
                onMouseDown={handleMouseDown}
                onMouseUp={handleMouseUp}
                onMouseMove={handleMouseMove}
                onWheel={handleWheel}
                onContextMenu={(e) => {
                  if (isTakeOver) e.preventDefault();
                }}
                className={`w-full h-auto block select-none ${isTakeOver ? 'cursor-pointer' : 'cursor-default'}`}
              />
              {boxStyle && (
                <div
                  className="pointer-events-none absolute border-2 rounded-[2px] transition-all duration-150"
                  style={{
                    ...boxStyle,
                    borderColor: 'var(--status-success)',
                    boxShadow: '0 0 12px rgba(74, 222, 128, 0.55)',
                  }}
                />
              )}
              <VirtualCursorOverlay
                position={virtualCursor}
                dragging={holdDrag}
                visible={isTakeOver && inputMode === 'trackpad'}
              />
            </div>
          </div>
        ) : (
          <div className="p-4 text-center font-mono-tech text-[10.5px] space-y-1.5" style={{ color: 'var(--text-muted)' }}>
            <div>
              {profile.mode === 'stopped'
                ? 'Browser is stopped. Enter a URL and press GO or click Take Over to start.'
                : reconnecting
                  ? 'Connection interrupted. Reconnecting to live CDP stream...'
                  : 'Waiting for first live CDP frame...'}
            </div>
          </div>
        )}

        {/* Long-press expanding ring feedback */}
        <LongPressRingIndicator ring={longPressRing} />

        {/* Floating Mobile Takeover Pill */}
        {frameSrc && (isTakeOver || isFullscreen) && (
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

        {/* Live Agent Action Pill */}
        {liveAction && (!isFullscreen || controlsVisible) && (
          <div
            className="pointer-events-none absolute bottom-2 left-2 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold flex items-center gap-1.5"
            style={{
              backgroundColor: 'rgba(11, 13, 17, 0.88)',
              borderColor: 'var(--status-success)',
              color: 'var(--status-success)',
            }}
          >
            <span className="w-1.5 h-1.5 rounded-full pip-executing" />
            {liveAction.label}
          </div>
        )}

        {/* Control Mode Corner Badge */}
        {(!isFullscreen || controlsVisible) && (
          <div
            className="pointer-events-none absolute bottom-2 right-2 px-2 py-0.5 border font-mono-tech text-[9px] font-semibold"
            style={{
              backgroundColor: 'rgba(11, 13, 17, 0.82)',
              borderColor: isTakeOver ? 'var(--accent-primary)' : 'var(--border-subtle)',
              color: isTakeOver ? 'var(--accent-primary)' : 'var(--text-secondary)',
            }}
          >
            {isTakeOver ? 'YOU ARE IN CONTROL' : 'WATCHING AGENT'}
          </div>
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
