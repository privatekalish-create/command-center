import type { FastifyInstance } from 'fastify';
import type { BrowserManager } from '../browser/browserManager.js';
import type { DaemonConfig } from '../config/config.js';
import type { CommandCenterStore } from '../db/database.js';
import type { ContainerDesktopRuntime } from '../env/containerDesktopRuntime.js';
import type { EnvironmentRuntime } from '../env/environmentRuntime.js';
import type { EventBus } from '../runtime/eventBus.js';
import type { DispatchKeyInput, DispatchMouseInput, MinimalWebSocket } from '../browser/cdpBridge.js';

export interface WsRoutesDependencies {
  config: DaemonConfig;
  browserManager: BrowserManager;
  store?: CommandCenterStore;
  environmentRuntime?: EnvironmentRuntime;
  desktopRuntime?: ContainerDesktopRuntime;
  eventBus?: EventBus;
}

export function registerWsRoutes(app: FastifyInstance, deps: WsRoutesDependencies): void {
  const { config, browserManager, store, environmentRuntime, desktopRuntime, eventBus } = deps;

  app.get('/ws/events', { websocket: true }, (socket, req) => {
    const ws = socket as unknown as MinimalWebSocket & {
      on(event: 'message', cb: (data: Buffer | string) => void): void;
      on(event: 'close', cb: () => void): void;
      on(event: 'error', cb: () => void): void;
      close(code?: number, reason?: string): void;
    };

    if (config.remoteAccess.enabled && config.remoteAccess.bearerToken) {
      const authHeader = req.headers.authorization;
      const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const queryToken =
        typeof (req.query as Record<string, unknown>)?.token === 'string'
          ? ((req.query as Record<string, unknown>).token as string)
          : '';
      if ((bearer || queryToken) !== config.remoteAccess.bearerToken) {
        try {
          ws.send(JSON.stringify({ type: 'error', message: 'Unauthorized' }));
          ws.close(4401, 'Unauthorized');
        } catch {
          // ignore
        }
        return;
      }
    }

    let closed = false;
    const sendJson = (payload: Record<string, unknown>) => {
      if (closed || ws.readyState !== 1) return;
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        // ignore
      }
    };

    if (store) {
      sendJson({ type: 'settings:init', data: store.getGlobalSettings() });
    }

    const unsub = eventBus
      ? eventBus.subscribe((ev) => {
          if (ev.type === 'settings_updated') {
            sendJson({ type: 'settings:updated', data: ev.data });
          }
        })
      : () => {};

    const cleanup = () => {
      if (closed) return;
      closed = true;
      unsub();
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);
  });

  app.get('/ws/browser/:profileId', { websocket: true }, (socket, req) => {
    const ws = socket as unknown as MinimalWebSocket & {
      on(event: 'message', cb: (data: Buffer | string) => void): void;
      on(event: 'close', cb: () => void): void;
      on(event: 'error', cb: () => void): void;
      close(code?: number, reason?: string): void;
    };

    // Enforce optional LAN/Tailscale bearer token guard
    if (config.remoteAccess.enabled && config.remoteAccess.bearerToken) {
      const authHeader = req.headers.authorization;
      const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const queryToken =
        typeof (req.query as Record<string, unknown>)?.token === 'string'
          ? ((req.query as Record<string, unknown>).token as string)
          : '';
      if ((bearer || queryToken) !== config.remoteAccess.bearerToken) {
        try {
          ws.send(JSON.stringify({ type: 'error', message: 'Unauthorized' }));
          ws.close(4401, 'Unauthorized');
        } catch {
          // ignore
        }
        return;
      }
    }

    const { profileId } = req.params as { profileId: string };
    const profile = browserManager.getProfile(profileId);
    if (!profile) {
      try {
        ws.send(JSON.stringify({ type: 'error', message: `Browser profile not found: ${profileId}` }));
        ws.close(4404, 'Not Found');
      } catch {
        // ignore
      }
      return;
    }

    const q = (req.query ?? {}) as Record<string, unknown>;
    const initialMobile = q.mobile === '1' || q.mobile === 'true';

    let detach: (() => Promise<void>) | null = null;
    let closed = false;

    const sendJson = (payload: Record<string, unknown>) => {
      if (closed || ws.readyState !== 1) return;
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        // ignore
      }
    };

    sendJson({ type: 'state', profile });

    void browserManager
      .attachWatcher(profileId, ws, { mobile: initialMobile })
      .then((fn) => {
        if (closed) {
          void fn();
        } else {
          detach = fn;
        }
      })
      .catch((err) => {
        sendJson({ type: 'error', message: err instanceof Error ? err.message : String(err) });
      });

    ws.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(raw)) as Record<string, unknown>;
      } catch {
        return;
      }
      const type = String(msg.type ?? '');

      void (async () => {
        try {
          switch (type) {
            case 'viewport':
              browserManager.cdpBridge.updateWatcherOptions(profileId, ws, {
                mobile: typeof msg.mobile === 'boolean' ? msg.mobile : undefined,
                maxWidth: typeof msg.maxWidth === 'number' ? msg.maxWidth : undefined,
                maxHeight: typeof msg.maxHeight === 'number' ? msg.maxHeight : undefined,
              });
              break;
            case 'takeover':
              await browserManager.takeOver(profileId);
              break;
            case 'hand_back':
              await browserManager.handBack(profileId);
              break;
            case 'mouse':
              await browserManager.forwardMouse(profileId, {
                eventType: String(msg.eventType ?? 'mouseMoved') as DispatchMouseInput['eventType'],
                x: Number(msg.x ?? 0),
                y: Number(msg.y ?? 0),
                button: (msg.button as DispatchMouseInput['button']) ?? 'none',
                clickCount: typeof msg.clickCount === 'number' ? msg.clickCount : undefined,
                deltaX: typeof msg.deltaX === 'number' ? msg.deltaX : undefined,
                deltaY: typeof msg.deltaY === 'number' ? msg.deltaY : undefined,
                modifiers: typeof msg.modifiers === 'number' ? msg.modifiers : undefined,
              });
              break;
            case 'key':
              await browserManager.forwardKey(profileId, {
                eventType: String(msg.eventType ?? 'keyDown') as DispatchKeyInput['eventType'],
                key: String(msg.key ?? ''),
                code: typeof msg.code === 'string' ? msg.code : undefined,
                text: typeof msg.text === 'string' ? msg.text : undefined,
                windowsVirtualKeyCode:
                  typeof msg.windowsVirtualKeyCode === 'number' ? msg.windowsVirtualKeyCode : undefined,
                modifiers: typeof msg.modifiers === 'number' ? msg.modifiers : undefined,
              });
              break;
            case 'insert_text':
              if (typeof msg.text === 'string' && msg.text.length > 0) {
                await browserManager.forwardInsertText(profileId, msg.text);
              }
              break;
            case 'navigate':
              if (typeof msg.url === 'string' && msg.url.trim()) {
                const rawUrl = msg.url.trim();
                const fullUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
                await browserManager.navigate(profileId, fullUrl, { bypassControlGate: true });
              }
              break;
            case 'back':
              await browserManager.goBack(profileId);
              break;
            case 'forward':
              await browserManager.goForward(profileId);
              break;
            case 'reload':
              await browserManager.reload(profileId);
              break;
            case 'new_tab':
              await browserManager.openTab(profileId, {
                url: typeof msg.url === 'string' && msg.url.trim() ? msg.url.trim() : undefined,
                pinned: Boolean(msg.pinned),
              });
              break;
            case 'switch_tab':
              if (typeof msg.tabId === 'string') {
                await browserManager.switchTab(profileId, msg.tabId);
              }
              break;
            case 'close_tab':
              await browserManager.closeTab(
                profileId,
                typeof msg.tabId === 'string' ? msg.tabId : undefined,
              );
              break;
            case 'pin_tab':
              if (typeof msg.tabId === 'string') {
                browserManager.pinTab(profileId, msg.tabId, Boolean(msg.pinned));
              }
              break;
            default:
              break;
          }
        } catch (err) {
          sendJson({ type: 'error', message: err instanceof Error ? err.message : String(err) });
        }
      })();
    });

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (detach) {
        const fn = detach;
        detach = null;
        void fn();
      }
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);
  });

  app.get('/ws/terminal/:agentId', { websocket: true }, (socket, req) => {
    const ws = socket as unknown as MinimalWebSocket & {
      on(event: 'message', cb: (data: Buffer | string) => void): void;
      on(event: 'close', cb: () => void): void;
      on(event: 'error', cb: () => void): void;
      close(code?: number, reason?: string): void;
    };

    if (config.remoteAccess.enabled && config.remoteAccess.bearerToken) {
      const authHeader = req.headers.authorization;
      const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const queryToken =
        typeof (req.query as Record<string, unknown>)?.token === 'string'
          ? ((req.query as Record<string, unknown>).token as string)
          : '';
      if ((bearer || queryToken) !== config.remoteAccess.bearerToken) {
        try {
          ws.send(JSON.stringify({ type: 'error', message: 'Unauthorized' }));
          ws.close(4401, 'Unauthorized');
        } catch {
          // ignore
        }
        return;
      }
    }

    const { agentId } = req.params as { agentId: string };
    const agent = store?.getAgent(agentId) ?? null;
    if (!agent || !environmentRuntime) {
      try {
        ws.send(JSON.stringify({ type: 'error', message: `Terminal unavailable for agent: ${agentId}` }));
        ws.close(4404, 'Not Found');
      } catch {
        // ignore
      }
      return;
    }

    let closed = false;
    const sendJson = (payload: Record<string, unknown>) => {
      if (closed || ws.readyState !== 1) return;
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        // ignore
      }
    };

    sendJson({
      type: 'init',
      buffer: environmentRuntime.getTerminalBuffer(agent.id),
      state: environmentRuntime.getTerminalState(agent),
    });

    const unsub = environmentRuntime.subscribeTerminal(agent, (ev) => {
      if (ev.type === 'output') {
        sendJson({ type: 'output', data: ev.data });
      } else {
        sendJson({ type: 'state', state: ev.state });
      }
    });

    ws.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(raw)) as Record<string, unknown>;
      } catch {
        return;
      }
      const type = String(msg.type ?? '');
      try {
        if (type === 'input' && typeof msg.data === 'string') {
          environmentRuntime.sendTerminalInput(agent, msg.data);
        } else if (type === 'takeover') {
          environmentRuntime.setTerminalTakeover(agent, true);
        } else if (type === 'hand_back') {
          environmentRuntime.setTerminalTakeover(agent, false);
        } else if (type === 'kill') {
          environmentRuntime.killRunningCommand(agent.id);
        }
      } catch (err) {
        sendJson({ type: 'error', message: err instanceof Error ? err.message : String(err) });
      }
    });

    const cleanup = () => {
      if (closed) return;
      closed = true;
      unsub();
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);
  });

  // ── Authenticated Desktop Control & Frame Stream ──────────────────────────
  app.get('/ws/desktop/:agentId', { websocket: true }, (socket, req) => {
    const ws = socket as unknown as MinimalWebSocket & {
      on(event: 'message', cb: (data: Buffer | string) => void): void;
      on(event: 'close', cb: () => void): void;
      on(event: 'error', cb: () => void): void;
      close(code?: number, reason?: string): void;
    };

    if (config.remoteAccess.enabled && config.remoteAccess.bearerToken) {
      const authHeader = req.headers.authorization;
      const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const queryToken =
        typeof (req.query as Record<string, unknown>)?.token === 'string'
          ? ((req.query as Record<string, unknown>).token as string)
          : '';
      if ((bearer || queryToken) !== config.remoteAccess.bearerToken) {
        try {
          ws.send(JSON.stringify({ type: 'error', message: 'Unauthorized' }));
          ws.close(4401, 'Unauthorized');
        } catch {
          // ignore
        }
        return;
      }
    }

    const { agentId } = req.params as { agentId: string };
    const agent = store?.getAgent(agentId) ?? null;
    if (!agent || !desktopRuntime) {
      try {
        ws.send(JSON.stringify({ type: 'error', message: `Desktop unavailable for agent: ${agentId}` }));
        ws.close(4404, 'Not Found');
      } catch {
        // ignore
      }
      return;
    }

    let closed = false;
    const sendJson = (payload: Record<string, unknown>) => {
      if (closed || ws.readyState !== 1) return;
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        // ignore
      }
    };

    sendJson({ type: 'state', state: desktopRuntime.getDesktopState(agent) });
    const detach = desktopRuntime.attachDesktopWatcher(agent, ws);

    ws.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(raw)) as Record<string, unknown>;
      } catch {
        return;
      }
      const type = String(msg.type ?? '');
      void (async () => {
        try {
          if (type === 'wake') {
            await desktopRuntime.wakeDesktop(agent);
          } else if (type === 'sleep') {
            await desktopRuntime.sleepDesktop(agent.id, 'manual');
          } else if (type === 'takeover') {
            await desktopRuntime.takeOverDesktop(agent);
          } else if (type === 'hand_back') {
            await desktopRuntime.handBackDesktop(agent);
          } else if (
            type === 'mouse' ||
            type === 'wheel' ||
            type === 'key' ||
            type === 'insert_text' ||
            type === 'clipboard'
          ) {
            const res = await desktopRuntime.forwardHumanInput(agent, msg);
            if (!res.forwarded && res.reason) {
              sendJson({ type: 'input_ignored', reason: res.reason });
            }
          }
        } catch (err) {
          sendJson({ type: 'error', message: err instanceof Error ? err.message : String(err) });
        }
      })();
    });

    const cleanup = () => {
      if (closed) return;
      closed = true;
      detach();
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);
  });

  // ── Authenticated Raw KasmVNC / websockify RFB Proxy (Watch-mode drops RFB input!) ──
  app.get('/ws/desktop/:agentId/vnc', { websocket: true }, (socket, req) => {
    const clientWs = socket as unknown as {
      readyState: number;
      send(data: Buffer | string): void;
      on(event: 'message', cb: (data: Buffer | ArrayBuffer | Buffer[], isBinary?: boolean) => void): void;
      on(event: 'close', cb: () => void): void;
      on(event: 'error', cb: () => void): void;
      close(code?: number, reason?: string): void;
    };

    if (config.remoteAccess.enabled && config.remoteAccess.bearerToken) {
      const authHeader = req.headers.authorization;
      const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const queryToken =
        typeof (req.query as Record<string, unknown>)?.token === 'string'
          ? ((req.query as Record<string, unknown>).token as string)
          : '';
      if ((bearer || queryToken) !== config.remoteAccess.bearerToken) {
        try {
          clientWs.close(4401, 'Unauthorized');
        } catch {
          // ignore
        }
        return;
      }
    }

    const { agentId } = req.params as { agentId: string };
    const target = desktopRuntime?.getVncProxyTarget(agentId) ?? null;
    if (!target || !desktopRuntime) {
      try {
        clientWs.close(4404, 'Desktop not running');
      } catch {
        // ignore
      }
      return;
    }

    let upstream: WebSocket | null = null;
    let closed = false;
    try {
      upstream = new WebSocket(target.url);
      upstream.binaryType = 'arraybuffer';
    } catch {
      clientWs.close(1011, 'Upstream VNC connect failed');
      return;
    }

    upstream.addEventListener('message', (ev) => {
      if (closed || clientWs.readyState !== 1) return;
      try {
        const data = ev.data;
        if (data instanceof ArrayBuffer) {
          clientWs.send(Buffer.from(data));
        } else {
          clientWs.send(String(data));
        }
      } catch {
        // ignore
      }
    });
    upstream.addEventListener('close', () => {
      if (!closed) {
        closed = true;
        try {
          clientWs.close();
        } catch {
          // ignore
        }
      }
    });
    upstream.addEventListener('error', () => {
      if (!closed) {
        closed = true;
        try {
          clientWs.close(1011, 'Upstream VNC error');
        } catch {
          // ignore
        }
      }
    });

    clientWs.on('message', (raw) => {
      if (closed || !upstream || upstream.readyState !== WebSocket.OPEN) return;
      const buf = Array.isArray(raw)
        ? Buffer.concat(raw)
        : raw instanceof ArrayBuffer
          ? Buffer.from(raw)
          : Buffer.from(raw);
      // Drop RFB client->server KeyEvent (0x04) & PointerEvent (0x05) whenever Watch Mode is active!
      if (buf.length > 0 && (buf[0] === 0x04 || buf[0] === 0x05 || buf[0] === 0x06)) {
        if (desktopRuntime.getControlMode(agentId) !== 'human_takeover') {
          return;
        }
      }
      try {
        upstream.send(buf);
      } catch {
        // ignore
      }
    });

    const cleanup = () => {
      if (closed) return;
      closed = true;
      try {
        upstream?.close();
      } catch {
        // ignore
      }
    };
    clientWs.on('close', cleanup);
    clientWs.on('error', cleanup);
  });
}
