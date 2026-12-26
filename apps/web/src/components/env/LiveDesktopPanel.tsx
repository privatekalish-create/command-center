import { useEffect, useRef, useState } from 'react';
import type { AgentRecord, DesktopContainerState } from '@command-center/shared';
import {
  ClipboardPaste,
  Hand,
  Maximize2,
  Minimize2,
  Monitor,
  Moon,
  Play,
  Power,
  RefreshCw,
  Send,
  Settings,
  ShieldAlert,
} from 'lucide-react';
import { api, buildWsUrl } from '../../lib/api.js';
import { domKeyToX11Keysym, RfbVncClient } from './rfbClient.js';

interface LiveDesktopPanelProps {
  agent: AgentRecord;
  desktopState: DesktopContainerState | null;
  onDesktopStateUpdated: (state: DesktopContainerState) => void;
  onOpenEnvironmentsSettings?: () => void;
  onTakeOverAutoWiden?: () => void;
  onExpandToggle?: () => void;
  expanded?: boolean;
}

const VIRTUAL_WIDTH = 1280;
const VIRTUAL_HEIGHT = 800;

export function LiveDesktopPanel({
  agent,
  desktopState,
  onDesktopStateUpdated,
  onOpenEnvironmentsSettings,
  onTakeOverAutoWiden,
  onExpandToggle,
  expanded = false,
}: LiveDesktopPanelProps) {
  const [wsConnected, setWsConnected] = useState(false);
  const [vncConnected, setVncConnected] = useState(false);
  const [vncFallback, setVncFallback] = useState(false);
  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewportFocused, setViewportFocused] = useState(false);
  const [mobileText, setMobileText] = useState('');
  const [clipboardText, setClipboardText] = useState('');
  const [showClipboard, setShowClipboard] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const rfbRef = useRef<RfbVncClient | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const viewportWrapRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const lastMoveSentRef = useRef(0);
  const prevTakeOverRef = useRef(false);

  const isIsolated = agent.environment?.mode === 'isolated_desktop';
  const status = desktopState?.status ?? 'engine_offline';
  const isTakeOver = desktopState?.controlMode === 'human_takeover';

  useEffect(() => {
    if (!isIsolated) return;
    setFrameSrc(null);
    let disposed = false;
    let reconnectTimer: number | null = null;
    let attempts = 0;

    const connect = () => {
      if (disposed) return;
      const ws = new WebSocket(buildWsUrl(`/ws/desktop/${encodeURIComponent(agent.id)}`));
      wsRef.current = ws;

      ws.onopen = () => {
        attempts = 0;
        setWsConnected(true);
        setError(null);
        void api
          .getDesktopState(agent.id)
          .then((st) => {
            if (!disposed) onDesktopStateUpdated(st);
          })
          .catch(() => {});
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          if (msg.type === 'state' && msg.state) {
            onDesktopStateUpdated(msg.state as DesktopContainerState);
          } else if (msg.type === 'frame' && typeof msg.data === 'string') {
            setFrameSrc(`data:${String(msg.mime ?? 'image/png')};base64,${msg.data}`);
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
        if (!disposed) {
          attempts += 1;
          const delay = Math.min(3000, attempts * 1000);
          reconnectTimer = window.setTimeout(connect, delay);
        }
      };
      ws.onerror = () => {
        setWsConnected(false);
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      const cur = wsRef.current;
      wsRef.current = null;
      cur?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.id, isIsolated]);

  // Auto-connect low-latency RFC 6143 RFB/VNC WebSocket stream whenever container is running
  useEffect(() => {
    if (!isIsolated || status !== 'running' || !canvasRef.current) {
      rfbRef.current?.disconnect();
      rfbRef.current = null;
      setVncConnected(false);
      setVncFallback(false);
      return;
    }

    let disposed = false;
    let reconnectTimer: number | null = null;
    let attempts = 0;

    const connectVnc = () => {
      if (disposed || !canvasRef.current) return;
      const client = new RfbVncClient(
        buildWsUrl(`/ws/desktop/${encodeURIComponent(agent.id)}/vnc`),
        canvasRef.current,
        {
          onConnect: () => {
            if (disposed) return;
            attempts = 0;
            setVncConnected(true);
            setVncFallback(false);
          },
          onDisconnect: () => {
            if (rfbRef.current === client) rfbRef.current = null;
            if (disposed) return;
            setVncConnected(false);
            setVncFallback(true);
            attempts += 1;
            const delay = Math.min(4000, attempts * 1000);
            reconnectTimer = window.setTimeout(connectVnc, delay);
          },
        },
      );
      rfbRef.current = client;
      client.connect();
    };

    connectVnc();

    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      const cur = rfbRef.current;
      rfbRef.current = null;
      cur?.disconnect();
      setVncConnected(false);
    };
  }, [agent.id, isIsolated, status]);

  // Auto-focus desktop viewport & release stuck input whenever Take Over toggles
  useEffect(() => {
    if (isTakeOver && !prevTakeOverRef.current && status === 'running') {
      window.setTimeout(() => viewportWrapRef.current?.focus(), 0);
    } else if (!isTakeOver && prevTakeOverRef.current) {
      rfbRef.current?.releaseAllInput();
    }
    prevTakeOverRef.current = isTakeOver;
  }, [isTakeOver, status]);

  const sendWs = (payload: Record<string, unknown>): boolean => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  };

  const sendInput = (payload: Record<string, unknown>) => {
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
  };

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
      setFrameSrc(null);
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
    if (!sendWs({ type: 'hand_back' })) {
      const next = await api.handBackDesktop(agent.id);
      onDesktopStateUpdated(next);
    }
  };

  const mapElementCoords = (el: HTMLImageElement | HTMLCanvasElement | null, clientX: number, clientY: number) => {
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    // Map against the actual painted image/canvas area (handles object-contain letterboxing too).
    const natW =
      el instanceof HTMLCanvasElement
        ? el.width || VIRTUAL_WIDTH
        : el.naturalWidth > 0
          ? el.naturalWidth
          : VIRTUAL_WIDTH;
    const natH =
      el instanceof HTMLCanvasElement
        ? el.height || VIRTUAL_HEIGHT
        : el.naturalHeight > 0
          ? el.naturalHeight
          : VIRTUAL_HEIGHT;
    const natRatio = natW / natH;
    const boxRatio = rect.width / rect.height;

    let drawW = rect.width;
    let drawH = rect.height;
    let offsetX = 0;
    let offsetY = 0;
    if (boxRatio > natRatio) {
      drawH = rect.height;
      drawW = drawH * natRatio;
      offsetX = (rect.width - drawW) / 2;
    } else if (boxRatio < natRatio) {
      drawW = rect.width;
      drawH = drawW / natRatio;
      offsetY = (rect.height - drawH) / 2;
    }

    const relX = (clientX - rect.left - offsetX) / drawW;
    const relY = (clientY - rect.top - offsetY) / drawH;
    const x = Math.round(relX * natW);
    const y = Math.round(relY * natH);
    return {
      x: Math.max(0, Math.min(natW - 1, x)),
      y: Math.max(0, Math.min(natH - 1, y)),
    };
  };

  const mapPointerCoords = (clientX: number, clientY: number) => {
    const activeEl = vncConnected ? canvasRef.current : imgRef.current;
    return mapElementCoords(activeEl, clientX, clientY);
  };

  const buttonName = (button: number): 'left' | 'middle' | 'right' =>
    button === 2 ? 'right' : button === 1 ? 'middle' : 'left';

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
      e.ctrlKey ? 'ctrl' : '',
      e.altKey ? 'alt' : '',
      e.metaKey ? 'super' : '',
      e.shiftKey && (k.length > 1 || e.ctrlKey || e.altKey || e.metaKey) ? 'shift' : '',
      keySym,
    ]
      .filter(Boolean)
      .join('+');
  };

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

  if (!isIsolated) {
    return (
      <div className="p-4 border control-radius space-y-2 text-xs" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}>
        <div className="font-mono-tech text-[11px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
          BUILT-IN SANDBOX (TIER 1) ACTIVE
        </div>
        <p style={{ color: 'var(--text-secondary)' }}>
          {agent.name} uses the zero-install Tier 1 Built-in Sandbox (Native OS + WebAssembly) and embedded Playwright browser. To run a full isolated Linux desktop container via Podman or another OCI engine, edit this agent and switch Environment Mode to <strong>Isolated Desktop (Optional Linux OCI Container)</strong>.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full min-h-[380px] gap-2 text-xs" data-testid="live-desktop-panel">
      {/* Compact Header Strip */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <Monitor className="w-3.5 h-3.5 shrink-0" style={{ color: pill.color }} />
          <span
            data-testid="desktop-status-pill"
            className="px-2 py-0.5 border font-mono-tech text-[9.5px] font-semibold whitespace-nowrap"
            style={{ backgroundColor: pill.bg, borderColor: pill.color, color: pill.color }}
          >
            {pill.label}
          </span>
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
              <span className="font-mono-tech text-[9px]" style={{ color: isTakeOver ? (viewportFocused ? 'var(--status-success)' : 'var(--accent-primary)') : 'var(--text-muted)' }}>
                {isTakeOver
                  ? viewportFocused
                    ? 'INPUT LIVE · FOCUSED'
                    : 'CLICK DESKTOP TO TYPE'
                  : wsConnected
                    ? 'WATCH ONLY'
                    : 'RECONNECTING...'}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-1 flex-wrap">
          {status === 'engine_offline' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRecheck()}
              className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
              style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
            >
              <RefreshCw className={`w-3 h-3 ${busy ? 'animate-spin' : ''}`} />
              Recheck
            </button>
          ) : status === 'running' ? (
            <>
              {isTakeOver ? (
                <button
                  type="button"
                  data-testid="desktop-hand-back-btn"
                  onClick={() => void handleHandBack()}
                  className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
                  style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success)', color: 'var(--status-success)' }}
                >
                  <Play className="w-3 h-3" />
                  Hand Back
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="desktop-take-over-btn"
                  onClick={() => void handleTakeOver()}
                  className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
                  style={{ backgroundColor: 'var(--accent-bg-strong)', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
                >
                  <Hand className="w-3 h-3" />
                  Take Over
                </button>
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

          {onExpandToggle && (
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
                if (rfbRef.current?.isConnected) {
                  rfbRef.current.sendClipboardText(clipboardText);
                } else {
                  sendInput({ type: 'clipboard', text: clipboardText });
                }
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
        className="relative flex-1 min-h-[260px] border overflow-hidden flex items-center justify-center outline-none"
        style={{
          backgroundColor: '#090c11',
          borderColor: isTakeOver ? (viewportFocused ? 'var(--status-success)' : 'var(--accent-primary)') : 'var(--border-subtle)',
        }}
      >
        <canvas
          ref={canvasRef}
          width={VIRTUAL_WIDTH}
          height={VIRTUAL_HEIGHT}
          className={status === 'running' && vncConnected ? 'max-w-full max-h-full w-auto h-auto block select-none' : 'hidden'}
          style={{ cursor: isTakeOver ? 'crosshair' : 'default' }}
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

        {status === 'running' && !vncConnected && frameSrc ? (
          <img
            ref={imgRef}
            src={frameSrc}
            alt={`${agent.name} isolated desktop`}
            draggable={false}
            className="max-w-full max-h-full w-auto h-auto block select-none"
            style={{ cursor: isTakeOver ? 'crosshair' : 'default' }}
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
        ) : status === 'running' && vncConnected ? null : status === 'engine_offline' ? (
          <div className="p-4 max-w-sm text-center space-y-2.5">
            <Monitor className="w-8 h-8 mx-auto opacity-50" style={{ color: 'var(--status-danger)' }} />
            <div className="font-mono-tech text-[11px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              NO LOCAL CONTAINER ENGINE ONLINE
            </div>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Start <strong>Podman</strong> (recommended, Apache 2.0, rootless) or another compatible OCI engine to wake this isolated Linux desktop. All Tier 1 Built-in Sandbox agents continue working normally with zero container engine required.
            </p>
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => void handleRecheck()}
                className="px-2.5 py-1 border font-mono-tech text-[10px] cursor-pointer"
                style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
              >
                Recheck
              </button>
              {onOpenEnvironmentsSettings && (
                <button
                  type="button"
                  onClick={onOpenEnvironmentsSettings}
                  className="inline-flex items-center gap-1 px-2.5 py-1 border font-mono-tech text-[10px] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                >
                  <Settings className="w-3 h-3" />
                  Setup Guide
                </button>
              )}
            </div>
          </div>
        ) : (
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
        )}
      </div>

      {/* Mobile Text Input Bar (visible when Take Over is active) */}
      {status === 'running' && isTakeOver && (
        <div className="flex items-center gap-1.5 shrink-0">
          <input
            value={mobileText}
            onChange={(e) => setMobileText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && mobileText.trim()) {
                if (rfbRef.current?.isConnected) rfbRef.current.sendText(mobileText);
                else sendInput({ type: 'insert_text', text: mobileText });
                setMobileText('');
              }
            }}
            placeholder="Type text to send to desktop..."
            className="flex-1 px-2 py-1 border text-[11px] outline-none"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          />
          <button
            type="button"
            onClick={() => {
              if (mobileText.trim()) {
                if (rfbRef.current?.isConnected) rfbRef.current.sendText(mobileText);
                else sendInput({ type: 'insert_text', text: mobileText });
                setMobileText('');
              }
            }}
            className="inline-flex items-center gap-1 px-2 py-1 border font-mono-tech text-[10px] cursor-pointer"
            style={{ borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
          >
            <Send className="w-3 h-3" />
          </button>
        </div>
      )}
    </div>
  );
}
