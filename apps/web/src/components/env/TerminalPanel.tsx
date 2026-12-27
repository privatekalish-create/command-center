import { useEffect, useRef, useState } from 'react';
import type { AgentRecord, TerminalSessionState } from '@command-center/shared';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { Hand, Play, Square, TerminalSquare } from 'lucide-react';
import { api, buildWsUrl } from '../../lib/api.js';

interface TerminalPanelProps {
  agent: AgentRecord;
  terminalState?: TerminalSessionState | null;
  onTerminalStateChange?: (state: TerminalSessionState) => void;
}

export function TerminalPanel({ agent, terminalState: externalState, onTerminalStateChange }: TerminalPanelProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const [connected, setConnected] = useState(false);
  const [state, setState] = useState<TerminalSessionState | null>(externalState ?? null);

  useEffect(() => {
    if (externalState && externalState.agentId === agent.id) {
      setState(externalState);
    }
  }, [externalState, agent.id]);

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12,
      fontFamily: '"JetBrains Mono", Consolas, monospace',
      theme: {
        background: '#090a0d',
        foreground: '#e4e7ec',
        cursor: '#60a5fa',
        selectionBackground: 'rgba(96, 165, 250, 0.24)',
        black: '#111419',
        red: '#f43f5e',
        green: '#34d399',
        yellow: '#fbbf24',
        blue: '#60a5fa',
        magenta: '#a78bfa',
        cyan: '#38bdf8',
        white: '#e4e7ec',
        brightBlack: '#6c7486',
        brightRed: '#fda4af',
        brightGreen: '#6ee7b7',
        brightYellow: '#fde68a',
        brightBlue: '#93c5fd',
        brightMagenta: '#c4b5fd',
        brightCyan: '#7dd3fc',
        brightWhite: '#ffffff',
      },
      convertEol: false,
      scrollback: 2000,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(container);
    try {
      fitAddon.fit();
    } catch {
      // ignore initial zero-size container
    }

    termRef.current = term;
    fitRef.current = fitAddon;

    const ws = new WebSocket(buildWsUrl(`/ws/terminal/${encodeURIComponent(agent.id)}`));
    wsRef.current = ws;

    ws.onopen = () => setConnected(true);
    ws.onclose = () => setConnected(false);
    ws.onerror = () => setConnected(false);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        if (msg.type === 'init') {
          if (typeof msg.buffer === 'string' && msg.buffer) {
            term.write(msg.buffer);
          }
          if (msg.state) {
            const st = msg.state as TerminalSessionState;
            setState(st);
            onTerminalStateChange?.(st);
          }
        } else if (msg.type === 'output' && typeof msg.data === 'string') {
          term.write(msg.data);
        } else if (msg.type === 'state' && msg.state) {
          const st = msg.state as TerminalSessionState;
          setState(st);
          onTerminalStateChange?.(st);
        }
      } catch {
        // ignore malformed packet
      }
    };

    const dataSub = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const resizeObs = new ResizeObserver(() => {
      try {
        fitAddon.fit();
      } catch {
        // ignore
      }
    });
    resizeObs.observe(container);

    return () => {
      resizeObs.disconnect();
      dataSub.dispose();
      ws.close();
      term.dispose();
      wsRef.current = null;
      termRef.current = null;
      fitRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.id]);

  const sendWs = (payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  };

  const isTakeOver = state?.controlMode === 'human_takeover';
  const isRunning = Boolean(state?.runningCommand);

  return (
    <div className="flex flex-col h-full min-h-[380px] gap-2 text-xs">
      {/* Header Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <TerminalSquare className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-success)' }} />
          <span className="font-mono-tech text-[10px] font-semibold px-1.5 py-0.5 border shrink-0" style={{ borderColor: 'var(--status-success-muted)', color: 'var(--status-success)' }}>
            {(state?.runtimeKind ?? 'local').toUpperCase()} SANDBOX
          </span>
          <span className="font-mono-tech text-[9.5px] truncate" style={{ color: 'var(--text-muted)' }} title={state?.cwd}>
            {state?.shell ?? (connected ? 'ready' : 'connecting...')}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isTakeOver ? (
            <button
              type="button"
              data-testid="terminal-hand-back-btn"
              onClick={() => sendWs({ type: 'hand_back' })}
              className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success)', color: 'var(--status-success)' }}
            >
              <Play className="w-3 h-3" />
              Hand Back
            </button>
          ) : (
            <button
              type="button"
              data-testid="terminal-take-over-btn"
              onClick={() => {
                sendWs({ type: 'takeover' });
                termRef.current?.focus();
              }}
              className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--accent-bg-strong)', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
            >
              <Hand className="w-3 h-3" />
              Take Over Terminal
            </button>
          )}

          <button
            type="button"
            data-testid="terminal-kill-btn"
            disabled={!isRunning}
            onClick={() => {
              if (!sendWs({ type: 'kill' })) {
                void api.killAgentTerminal(agent.id);
              }
            }}
            className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-35"
            style={{ borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)', backgroundColor: isRunning ? 'var(--status-danger-bg)' : 'transparent' }}
            title="Kill running terminal command"
          >
            <Square className="w-2.5 h-2.5 fill-current" />
            Kill Command
          </button>
        </div>
      </div>

      {/* Status Line */}
      <div className="flex items-center justify-between gap-2 px-2 py-1 border font-mono-tech text-[9.5px] shrink-0" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
        <span className="truncate">
          {isRunning ? `RUNNING (PID ${state?.runningPid ?? '?'}): ${state?.runningCommand}` : isTakeOver ? 'Interactive mode — type directly below' : 'Watching agent commands (read-only until Take Over)'}
        </span>
        <span style={{ color: connected ? 'var(--status-success)' : 'var(--status-danger-text)' }}>
          {connected ? 'WS LIVE' : 'OFFLINE'}
        </span>
      </div>

      {/* xterm.js Container */}
      <div
        ref={hostRef}
        className="flex-1 min-h-[260px] border overflow-hidden p-1"
        style={{ backgroundColor: '#0b0e14', borderColor: isTakeOver ? 'var(--accent-primary)' : 'var(--border-subtle)' }}
      />
    </div>
  );
}
