import { useEffect, useRef, useState } from 'react';
import type { AgentRecord, BrowserAgentAction, BrowserProfileRecord } from '@command-center/shared';
import {
  ArrowLeft,
  ArrowRight,
  Globe,
  Hand,
  Maximize2,
  Minimize2,
  Pin,
  PinOff,
  Play,
  Plus,
  RotateCw,
  Send,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { api, buildWsUrl } from '../../lib/api.js';

interface LiveBrowserPanelProps {
  agent?: AgentRecord | null;
  profile: BrowserProfileRecord | null;
  allProfiles?: BrowserProfileRecord[];
  onProfileUpdated: (profile: BrowserProfileRecord) => void;
  onBrowserProfilesChanged?: () => Promise<void>;
  onExpandToggle?: () => void;
  expanded?: boolean;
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
}: LiveBrowserPanelProps) {
  const [urlInput, setUrlInput] = useState(profile?.currentUrl ?? 'https://example.com');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const [frameSize, setFrameSize] = useState<{ width: number; height: number }>({
    width: VIRTUAL_WIDTH,
    height: VIRTUAL_HEIGHT,
  });
  const [liveAction, setLiveAction] = useState<BrowserAgentAction | null>(profile?.activeAction ?? null);
  const [mobileText, setMobileText] = useState('');
  const [showProfilePicker, setShowProfilePicker] = useState(false);
  const [newSharedName, setNewSharedName] = useState('');
  const wsRef = useRef<WebSocket | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const viewportWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (profile?.currentUrl && document.activeElement?.getAttribute('data-role') !== 'browser-url-bar') {
      setUrlInput(profile.currentUrl);
    }
  }, [profile?.id, profile?.currentUrl]);

  useEffect(() => {
    setLiveAction(profile?.activeAction ?? null);
  }, [profile?.activeAction]);

  // Connect CDP screencast WebSocket strictly while this panel is mounted
  useEffect(() => {
    if (!profile?.id) return;
    setFrameSrc(null);
    const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
    const url = buildWsUrl(`/ws/browser/${encodeURIComponent(profile.id)}`, {
      mobile: isMobile ? 1 : 0,
    });
    const ws = new WebSocket(url);
    wsRef.current = ws;

    ws.onopen = () => {
      setWsConnected(true);
      setError(null);
      ws.send(JSON.stringify({ type: 'viewport', mobile: isMobile }));
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        if (msg.type === 'frame' && typeof msg.data === 'string') {
          setFrameSrc(`data:image/jpeg;base64,${msg.data}`);
          if (typeof msg.width === 'number' && typeof msg.height === 'number' && msg.width > 0 && msg.height > 0) {
            setFrameSize({ width: msg.width, height: msg.height });
          }
        } else if (msg.type === 'state' && msg.profile) {
          const rec = msg.profile as BrowserProfileRecord;
          onProfileUpdated(rec);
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
      setWsConnected(false);
    };
    ws.onerror = () => {
      setWsConnected(false);
    };

    return () => {
      wsRef.current = null;
      ws.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.id]);

  const sendWs = (payload: Record<string, unknown>): boolean => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  };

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

  const isTakeOver = profile.controlMode === 'human_takeover' || profile.mode === 'headed_takeover';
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

  const mapCoords = (e: { clientX: number; clientY: number }): { x: number; y: number } | null => {
    const el = imgRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(VIRTUAL_WIDTH, ((e.clientX - rect.left) / rect.width) * VIRTUAL_WIDTH));
    const y = Math.max(0, Math.min(VIRTUAL_HEIGHT, ((e.clientY - rect.top) / rect.height) * VIRTUAL_HEIGHT));
    return { x: Math.round(x), y: Math.round(y) };
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!isTakeOver) return;
    viewportWrapRef.current?.focus();
    const pt = mapCoords(e);
    if (!pt) return;
    sendWs({
      type: 'mouse',
      eventType: 'mousePressed',
      x: pt.x,
      y: pt.y,
      button: mouseButtonName(e.button),
      clickCount: e.detail >= 2 ? 2 : 1,
      modifiers: computeModifierFlags(e),
    });
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!isTakeOver) return;
    const pt = mapCoords(e);
    if (!pt) return;
    sendWs({
      type: 'mouse',
      eventType: 'mouseReleased',
      x: pt.x,
      y: pt.y,
      button: mouseButtonName(e.button),
      clickCount: e.detail >= 2 ? 2 : 1,
      modifiers: computeModifierFlags(e),
    });
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!isTakeOver) return;
    const pt = mapCoords(e);
    if (!pt) return;
    sendWs({
      type: 'mouse',
      eventType: 'mouseMoved',
      x: pt.x,
      y: pt.y,
      button: 'none',
      modifiers: computeModifierFlags(e),
    });
  };

  const handleWheel = (e: React.WheelEvent<HTMLImageElement>) => {
    if (!isTakeOver) return;
    e.preventDefault();
    const pt = mapCoords(e);
    if (!pt) return;
    sendWs({
      type: 'mouse',
      eventType: 'mouseWheel',
      x: pt.x,
      y: pt.y,
      deltaX: Math.round(e.deltaX),
      deltaY: Math.round(e.deltaY),
      modifiers: computeModifierFlags(e),
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isTakeOver) return;
    if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
    e.preventDefault();
    sendWs({
      type: 'key',
      eventType: 'keyDown',
      key: e.key,
      code: e.code,
      text: e.key.length === 1 && !e.ctrlKey && !e.metaKey ? e.key : undefined,
      windowsVirtualKeyCode: e.keyCode,
      modifiers: computeModifierFlags(e),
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
      modifiers: computeModifierFlags(e),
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

  return (
    <div className="flex flex-col h-full gap-2 text-xs min-w-0">
      {/* Compact Header: Profile Badge, Control Mode & Expand */}
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              profile.takeoverRequested
                ? 'pip-awaiting'
                : isTakeOver
                  ? 'pip-awaiting'
                  : profile.mode === 'headless'
                    ? 'pip-executing'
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
          <span
            className="font-mono-tech text-[9px] px-1.5 py-0.5 border shrink-0"
            style={{
              borderColor: wsConnected ? 'var(--status-success-muted)' : 'var(--border-subtle)',
              color: wsConnected ? 'var(--status-success)' : 'var(--text-muted)',
            }}
          >
            {wsConnected ? 'LIVE CDP' : 'CONNECTING'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isTakeOver ? (
            <button
              type="button"
              data-testid="browser-hand-back-btn"
              disabled={busy}
              onClick={() => {
                if (!sendWs({ type: 'hand_back' })) {
                  void runRest(() => api.handBackBrowser(profile.id));
                }
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer hover:brightness-125"
              style={{
                backgroundColor: 'var(--status-success-bg)',
                borderColor: 'var(--status-success)',
                color: 'var(--status-success)',
              }}
            >
              <Play className="w-3 h-3" />
              Hand Back to Agent
            </button>
          ) : (
            <button
              type="button"
              data-testid="browser-take-over-btn"
              disabled={busy}
              onClick={() => {
                if (!sendWs({ type: 'takeover' })) {
                  void runRest(() => api.takeoverBrowser(profile.id, undefined, false));
                }
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer hover:brightness-125"
              style={{
                backgroundColor: 'var(--accent-bg-strong)',
                borderColor: 'var(--accent-primary)',
                color: 'var(--accent-primary)',
              }}
            >
              <Hand className="w-3 h-3" />
              Take Over
            </button>
          )}
          {onExpandToggle && (
            <button
              type="button"
              onClick={onExpandToggle}
              className="p-1 border control-radius cursor-pointer hover:brightness-125"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              title={expanded ? 'Exit expanded view' : 'Expand Live Browser'}
              aria-label={expanded ? 'Exit expanded view' : 'Expand Live Browser'}
            >
              {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>
      </div>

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

      {/* Live Screencast Viewport */}
      <div
        ref={viewportWrapRef}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        className="relative flex-1 min-h-[240px] border overflow-hidden bg-black flex items-center justify-center outline-none focus:ring-1"
        style={{
          borderColor: isTakeOver ? 'var(--accent-primary)' : 'var(--border-subtle)',
        }}
      >
        {frameSrc ? (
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
          </div>
        ) : (
          <div className="p-4 text-center font-mono-tech text-[10.5px] space-y-1.5" style={{ color: 'var(--text-muted)' }}>
            <div>
              {profile.mode === 'stopped'
                ? 'Browser is stopped. Enter a URL and press GO or click Take Over to start.'
                : 'Waiting for first live CDP frame...'}
            </div>
          </div>
        )}

        {/* Live Agent Action Pill */}
        {liveAction && (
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
        <div
          className="pointer-events-none absolute top-2 right-2 px-2 py-0.5 border font-mono-tech text-[9px] font-semibold"
          style={{
            backgroundColor: 'rgba(11, 13, 17, 0.82)',
            borderColor: isTakeOver ? 'var(--accent-primary)' : 'var(--border-subtle)',
            color: isTakeOver ? 'var(--accent-primary)' : 'var(--text-secondary)',
          }}
        >
          {isTakeOver ? 'YOU ARE IN CONTROL' : 'WATCHING AGENT'}
        </div>
      </div>

      {/* Mobile / IME Quick Text Input Bar (visible during Take Over) */}
      {isTakeOver && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!mobileText) return;
            sendWs({ type: 'insert_text', text: mobileText });
            setMobileText('');
          }}
          className="flex gap-1.5 shrink-0"
        >
          <input
            value={mobileText}
            onChange={(e) => setMobileText(e.target.value)}
            placeholder="Click page above, then type directly or send text here..."
            className="flex-1 min-w-0 px-2 py-1 border outline-none text-[11px]"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          />
          <button
            type="submit"
            className="inline-flex items-center gap-1 px-2.5 py-1 border font-mono-tech text-[10px] font-semibold cursor-pointer"
            style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
          >
            <Send className="w-3 h-3" />
            SEND
          </button>
        </form>
      )}
    </div>
  );
}
