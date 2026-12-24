import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

export interface MockRemoteSandboxRecord {
  sandboxId: string;
  agentId: string;
  agentSlug: string;
  state: 'created' | 'running' | 'asleep' | 'stopped';
  networkPolicy: { mode: string; hosts: string[] };
  files: Map<string, Buffer>;
  activeKill?: () => void;
}

export interface RecordedRemoteRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  bodyText: string;
}

export interface MockRemoteSandboxServerHandle {
  url: string;
  token: string;
  sandboxes: Map<string, MockRemoteSandboxRecord>;
  requests: RecordedRemoteRequest[];
  stopAllCalls: number;
  killCalls: string[];
  close(): Promise<void>;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function sanitizeRelPath(raw: string): string | null {
  if (!raw || raw.includes('\0')) return null;
  const norm = raw.replace(/\\/g, '/');
  if (path.isAbsolute(raw) || norm.startsWith('/') || /^[a-zA-Z]:/.test(norm)) return null;
  const parts = norm.split('/').filter(Boolean);
  if (parts.some((p) => p === '..')) return null;
  return parts.join('/');
}

/**
 * Reference mock server implementing Command Center's v1 Remote Runner protocol
 * (used by verify:sandbox-tier3 and as an executable spec for Firecracker / remote Podman runners).
 */
export async function startMockRemoteSandboxServer(options?: {
  token?: string;
  version?: string;
  kind?: string;
}): Promise<MockRemoteSandboxServerHandle> {
  const token = options?.token ?? `mock-runner-${crypto.randomUUID().slice(0, 12)}`;
  const version = options?.version ?? '1.0.0-mock';
  const kind = options?.kind ?? 'remote-firecracker';
  const sandboxes = new Map<string, MockRemoteSandboxRecord>();
  const requests: RecordedRemoteRequest[] = [];
  let stopAllCalls = 0;
  const killCalls: string[] = [];

  const server = http.createServer(async (req, res) => {
    const urlStr = req.url ?? '/';
    const parsedUrl = new URL(urlStr, 'http://127.0.0.1');
    const method = req.method ?? 'GET';
    const bodyText = await readBody(req);
    const flatHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') flatHeaders[k] = v;
    }
    requests.push({ method, url: urlStr, headers: flatHeaders, bodyText });

    // Require Bearer auth on every route
    if (flatHeaders.authorization !== `Bearer ${token}`) {
      sendJson(res, 401, { error: 'Unauthorized: invalid or missing Bearer token' });
      return;
    }

    if (method === 'GET' && parsedUrl.pathname === '/v1/health') {
      sendJson(res, 200, {
        ok: true,
        kind,
        version,
        kvmAvailable: true,
        runningSandboxes: Array.from(sandboxes.values()).filter((s) => s.state === 'running').length,
      });
      return;
    }

    if (method === 'POST' && parsedUrl.pathname === '/v1/sandboxes/stop-all') {
      stopAllCalls += 1;
      let stopped = 0;
      for (const s of sandboxes.values()) {
        if (s.activeKill) s.activeKill();
        if (s.state === 'running') {
          s.state = 'stopped';
          stopped += 1;
        }
      }
      sendJson(res, 200, { ok: true, stopped });
      return;
    }

    if (method === 'POST' && parsedUrl.pathname === '/v1/sandboxes') {
      const body = JSON.parse(bodyText || '{}') as {
        agentId?: string;
        agentSlug?: string;
        networkPolicy?: { mode: string; hosts: string[] };
      };
      const sandboxId = `fc-${crypto.randomUUID().slice(0, 8)}`;
      sandboxes.set(sandboxId, {
        sandboxId,
        agentId: body.agentId ?? 'unknown',
        agentSlug: body.agentSlug ?? 'agent',
        state: 'created',
        networkPolicy: body.networkPolicy ?? { mode: 'none', hosts: [] },
        files: new Map(),
      });
      sendJson(res, 201, {
        sandboxId,
        agentId: body.agentId ?? 'unknown',
        state: 'created',
        vncTarget: null,
        cdpTarget: null,
      });
      return;
    }

    const sbMatch = parsedUrl.pathname.match(/^\/v1\/sandboxes\/([^/]+)(\/.*)?$/);
    if (!sbMatch) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    const sandboxId = decodeURIComponent(sbMatch[1]);
    const subPath = sbMatch[2] ?? '';
    const sb = sandboxes.get(sandboxId);
    if (!sb) {
      sendJson(res, 404, { error: `Sandbox not found: ${sandboxId}` });
      return;
    }

    if (method === 'POST' && subPath === '/start') {
      sb.state = 'running';
      sendJson(res, 200, {
        sandboxId,
        agentId: sb.agentId,
        state: 'running',
        vncTarget: `wss://remote.local/vnc/${sandboxId}`,
        cdpTarget: `https://remote.local/cdp/${sandboxId}`,
      });
      return;
    }

    if (method === 'POST' && subPath === '/sleep') {
      if (sb.activeKill) sb.activeKill();
      sb.state = 'asleep';
      sendJson(res, 200, { ok: true, state: 'asleep' });
      return;
    }

    if (method === 'POST' && subPath === '/stop') {
      if (sb.activeKill) sb.activeKill();
      sb.state = 'stopped';
      sendJson(res, 200, { ok: true, state: 'stopped' });
      return;
    }

    if (method === 'POST' && subPath === '/kill') {
      killCalls.push(sandboxId);
      if (sb.activeKill) sb.activeKill();
      sendJson(res, 200, { killed: true });
      return;
    }

    if (method === 'DELETE' && subPath === '') {
      if (sb.activeKill) sb.activeKill();
      sandboxes.delete(sandboxId);
      sendJson(res, 200, { deleted: true });
      return;
    }

    if (method === 'POST' && subPath === '/exec') {
      const body = JSON.parse(bodyText || '{}') as { command?: string | string[] };
      const cmdStr = Array.isArray(body.command) ? body.command.join(' ') : String(body.command ?? '');
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-cache' });

      if (cmdStr.includes('SLEEP_FOREVER')) {
        let done = false;
        const finish = (killedFlag: boolean) => {
          if (done) return;
          done = true;
          sb.activeKill = undefined;
          try {
            res.write(JSON.stringify({ type: 'exit', exitCode: killedFlag ? null : 0, killed: killedFlag }) + '\n');
            res.end();
          } catch {
            // client closed
          }
        };
        sb.activeKill = () => finish(true);
        const timer = setTimeout(() => finish(false), 20_000);
        timer.unref?.();
        res.on('close', () => {
          clearTimeout(timer);
          if (!done) finish(true);
        });
        res.write(JSON.stringify({ type: 'stdout', data: 'STARTED\n' }) + '\n');
        return;
      }

      res.write(JSON.stringify({ type: 'stdout', data: `CHUNK1:${cmdStr}\n` }) + '\n');
      setTimeout(() => {
        res.write(JSON.stringify({ type: 'stdout', data: 'CHUNK2:DONE\n' }) + '\n');
        res.write(JSON.stringify({ type: 'exit', exitCode: 0, killed: false }) + '\n');
        res.end();
      }, 25);
      return;
    }

    if (method === 'GET' && subPath === '/files') {
      const files = Array.from(sb.files.entries()).map(([p, buf]) => ({
        path: p,
        name: path.posix.basename(p),
        isDir: false,
        size: buf.length,
      }));
      sendJson(res, 200, { files });
      return;
    }

    if (method === 'GET' && subPath === '/files/content') {
      const rel = sanitizeRelPath(parsedUrl.searchParams.get('path') ?? '');
      if (!rel) {
        sendJson(res, 403, { error: 'Invalid or traversal path rejected' });
        return;
      }
      const buf = sb.files.get(rel);
      if (!buf) {
        sendJson(res, 404, { error: 'File not found' });
        return;
      }
      sendJson(res, 200, { path: rel, dataBase64: buf.toString('base64') });
      return;
    }

    if (method === 'PUT' && subPath === '/files/content') {
      const body = JSON.parse(bodyText || '{}') as { path?: string; dataBase64?: string };
      const rel = sanitizeRelPath(body.path ?? '');
      if (!rel) {
        sendJson(res, 403, { error: 'Invalid or traversal path rejected' });
        return;
      }
      const buf = Buffer.from(body.dataBase64 ?? '', 'base64');
      sb.files.set(rel, buf);
      sendJson(res, 200, {
        file: { path: rel, name: path.posix.basename(rel), isDir: false, size: buf.length },
      });
      return;
    }

    if (method === 'DELETE' && subPath === '/files/content') {
      const rel = sanitizeRelPath(parsedUrl.searchParams.get('path') ?? '');
      if (!rel) {
        sendJson(res, 403, { error: 'Invalid or traversal path rejected' });
        return;
      }
      const deleted = sb.files.delete(rel);
      sendJson(res, 200, { deleted });
      return;
    }

    sendJson(res, 404, { error: `Unknown sandbox route: ${method} ${subPath}` });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${addr.port}`,
    token,
    sandboxes,
    requests,
    get stopAllCalls() {
      return stopAllCalls;
    },
    killCalls,
    async close() {
      for (const s of sandboxes.values()) {
        if (s.activeKill) s.activeKill();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
