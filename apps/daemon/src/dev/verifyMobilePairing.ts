import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type {
  AuthStatusResponse,
  CloudflareTunnelStatus,
  PairDeviceResponse,
  PairedDeviceRecord,
  PairingSessionPayload,
  PairingSessionResponse,
  RemoteAccessSettings,
} from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import {
  capPairingCandidateUrls,
  isVirtualAdapterName,
  MAX_PAIRING_CANDIDATE_URLS,
  parseTailscaleDnsUrl,
} from '../routes/api.js';
import {
  CLOUDFLARE_TUNNEL_VAULT_HANDLE,
  extractTryCloudflareUrl,
  normalizeNamedTunnelHostname,
} from '../network/cloudflareTunnelController.js';

interface TestResult {
  name: string;
  ok: boolean;
  detail?: string;
}

const results: TestResult[] = [];

async function runCheck(name: string, fn: () => Promise<string | void>): Promise<void> {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: detail ?? undefined });
    console.log(`[PASS] ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    results.push({ name, ok: false, detail: message });
    console.error(`[FAIL] ${name} — ${message}`);
    throw err;
  }
}

function decodeQrPayload(qrPayload: string): PairingSessionPayload {
  const prefix = 'commandcenter://pair?v=1&data=';
  assert.ok(qrPayload.startsWith(prefix), `QR payload must start with ${prefix}`);
  const b64 = qrPayload.slice(prefix.length);
  const raw = Buffer.from(b64, 'base64url').toString('utf8');
  return JSON.parse(raw) as PairingSessionPayload;
}

async function checkWsUpgradeStatus(baseUrl: string, token: string): Promise<number> {
  const url = new URL(`/ws/events?token=${encodeURIComponent(token)}`, baseUrl);
  return await new Promise<number>((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
        },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('upgrade', (_res, socket) => {
      socket.destroy();
      resolve(101);
    });
    req.on('error', reject);
    req.end();
  });
}

async function openWsEvents(
  baseUrl: string,
  token: string,
): Promise<{ closeCode: number | null; gotInit: boolean; error: string | null }> {
  const wsUrl = `${baseUrl.replace(/^http/i, 'ws')}/ws/events?token=${encodeURIComponent(token)}`;
  return await new Promise((resolve) => {
    let settled = false;
    let gotInit = false;
    let closeCode: number | null = null;
    let error: string | null = null;
    const ws = new WebSocket(wsUrl);

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // ignore
      }
      resolve({ closeCode, gotInit, error });
    };

    const timer = setTimeout(finish, 3000);

    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { type?: string; message?: string };
        if (msg.type === 'settings:init') {
          gotInit = true;
          finish();
        } else if (msg.type === 'error') {
          error = msg.message ?? 'error';
        }
      } catch {
        // ignore non-JSON frames
      }
    });

    ws.addEventListener('close', (ev) => {
      closeCode = ev.code;
      finish();
    });

    ws.addEventListener('error', () => {
      error = error ?? 'ws_error';
    });
  });
}

async function main(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-verify-mobile-pairing-'));
  const bearerToken = `cc_test_${crypto.randomBytes(16).toString('hex')}`;
  const origDateNow = Date.now;
  let clockOffsetMs = 0;
  Date.now = () => origDateNow() + clockOffsetMs;

  const handle = await createDaemonApp({
    dataDir: tmpDir,
    host: '127.0.0.1',
    port: 0,
    bearerToken,
    healthCheckIntervalMs: 0,
    serveWeb: false,
    autoConnectMcp: false,
    startScheduler: false,
    logger: false,
  });

  const baseUrl = handle.url;
  const authHeaders = {
    Authorization: `Bearer ${bearerToken}`,
    'Content-Type': 'application/json',
  };

  try {
    // 1. Auth status (unauthenticated vs authenticated)
    await runCheck('GET /api/auth/status reflects auth state & host metadata', async () => {
      const unauthRes = await fetch(`${baseUrl}/api/auth/status`);
      assert.equal(unauthRes.status, 200);
      const unauth = (await unauthRes.json()) as AuthStatusResponse;
      assert.equal(unauth.remoteAuthEnabled, true);
      assert.equal(unauth.authenticated, false);
      assert.ok(unauth.hostName && unauth.hostName.length > 0);
      assert.ok(unauth.daemonVersion && unauth.daemonVersion.length > 0);
      assert.equal(unauth.agentCount, undefined);

      const authRes = await fetch(`${baseUrl}/api/auth/status`, {
        headers: { Authorization: `Bearer ${bearerToken}` },
      });
      assert.equal(authRes.status, 200);
      const auth = (await authRes.json()) as AuthStatusResponse;
      assert.equal(auth.authenticated, true);
      assert.equal(typeof auth.agentCount, 'number');
      return `host=${auth.hostName} agents=${auth.agentCount}`;
    });

    // 2. Pairing session creation & QR payload decoding
    let session1!: PairingSessionResponse;
    await runCheck('POST /api/auth/pairing-sessions creates valid QR payload & manual code', async () => {
      const res = await fetch(`${baseUrl}/api/auth/pairing-sessions`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ customPublicUrl: 'https://my-host.tail1234.ts.net' }),
      });
      assert.equal(res.status, 200);
      session1 = (await res.json()) as PairingSessionResponse;
      assert.ok(session1.sessionId.startsWith('psess_'));
      assert.ok(session1.pairCode.startsWith('ccpair_'));
      assert.match(session1.manualCode, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
      assert.equal(session1.remoteAuthEnabled, true);
      assert.ok(
        session1.urls.some((candidate) => {
          try {
            const parsed = new URL(candidate);
            return parsed.origin === 'https://my-host.tail1234.ts.net';
          } catch {
            return false;
          }
        }),
        `Expected https://my-host.tail1234.ts.net in pairing URLs: ${JSON.stringify(session1.urls)}`,
      );

      const decoded = decodeQrPayload(session1.qrPayload);
      assert.equal(decoded.v, 1);
      assert.equal(decoded.hostName, session1.hostName);
      assert.equal(decoded.pairCode, session1.pairCode);
      assert.equal(decoded.expiresAt, session1.expiresAt);
      assert.equal(decoded.daemonVersion, session1.daemonVersion);
      assert.deepEqual(decoded.urls, session1.urls);
      return `urls=${session1.urls.length} manualCode=${session1.manualCode}`;
    });

    // Unauthorized request to create pairing session must fail with 401
    await runCheck('POST /api/auth/pairing-sessions requires auth (401)', async () => {
      const res = await fetch(`${baseUrl}/api/auth/pairing-sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(res.status, 401);
    });

    // 3. Single-use pairCode redemption
    let device1!: PairDeviceResponse;
    await runCheck('POST /api/auth/pair redeems single-use pairCode', async () => {
      const res = await fetch(`${baseUrl}/api/auth/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pairCode: session1.pairCode,
          deviceName: 'Pixel 9 Pro Fold',
          platform: 'android',
          appVersion: '0.18.0',
        }),
      });
      assert.equal(res.status, 200);
      device1 = (await res.json()) as PairDeviceResponse;
      assert.ok(device1.deviceToken.startsWith('ccdev_'));
      assert.equal(device1.device.deviceName, 'Pixel 9 Pro Fold');
      assert.equal(device1.device.platform, 'android');
      assert.equal(device1.device.revokedAt, null);
      assert.equal(device1.remoteAuthEnabled, true);
      const rawDevice = device1.device as unknown as Record<string, unknown>;
      assert.equal('tokenHash' in rawDevice, false);
      assert.equal('token_hash' in rawDevice, false);
      return `deviceId=${device1.device.id}`;
    });

    // 4. Replay rejection
    await runCheck('Replayed pairCode is rejected with 401', async () => {
      const res = await fetch(`${baseUrl}/api/auth/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pairCode: session1.pairCode,
          deviceName: 'Replay Attempt',
          platform: 'android',
        }),
      });
      assert.equal(res.status, 401);
    });

    // 5. 6-char manualCode redemption (case-insensitive & spaced)
    let device2!: PairDeviceResponse;
    await runCheck('6-char manualCode redeems case-insensitively', async () => {
      const sessRes = await fetch(`${baseUrl}/api/auth/pairing-sessions`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({}),
      });
      assert.equal(sessRes.status, 200);
      const sess2 = (await sessRes.json()) as PairingSessionResponse;

      const formattedManual = `${sess2.manualCode.slice(0, 3).toLowerCase()} ${sess2.manualCode.slice(3).toLowerCase()}`;
      const pairRes = await fetch(`${baseUrl}/api/auth/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pairCode: formattedManual,
          deviceName: 'Galaxy Z Fold6',
          platform: 'android',
          appVersion: '0.18.0',
        }),
      });
      assert.equal(pairRes.status, 200);
      device2 = (await pairRes.json()) as PairDeviceResponse;
      assert.ok(device2.deviceToken.startsWith('ccdev_'));
      assert.notEqual(device2.deviceToken, device1.deviceToken);
      return `device2Id=${device2.device.id}`;
    });

    // 6. Expired session rejection (advance clock by 6 minutes)
    await runCheck('Expired pairing session is rejected with 401', async () => {
      const sessRes = await fetch(`${baseUrl}/api/auth/pairing-sessions`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({}),
      });
      assert.equal(sessRes.status, 200);
      const sess3 = (await sessRes.json()) as PairingSessionResponse;

      clockOffsetMs += 6 * 60 * 1000;
      const pairRes = await fetch(`${baseUrl}/api/auth/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pairCode: sess3.pairCode,
          deviceName: 'Late Device',
          platform: 'android',
        }),
      });
      assert.equal(pairRes.status, 401);
    });

    // 7. Rate-limit 429 enforcement (fresh 5-minute window)
    await runCheck('POST /api/auth/pair enforces 10/5min IP rate limit (429)', async () => {
      clockOffsetMs += 6 * 60 * 1000;
      for (let i = 1; i <= 10; i++) {
        const res = await fetch(`${baseUrl}/api/auth/pair`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pairCode: `BADCODE${i}`,
            deviceName: `Brute ${i}`,
            platform: 'android',
          }),
        });
        assert.equal(res.status, 401, `Attempt ${i} should return 401, got ${res.status}`);
      }
      const blocked = await fetch(`${baseUrl}/api/auth/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pairCode: 'BADCODE11',
          deviceName: 'Brute 11',
          platform: 'android',
        }),
      });
      assert.equal(blocked.status, 429);
      return '10 failed attempts -> 11th returned 429';
    });

    // 8. Per-device token acceptance on REST & WS
    await runCheck('Per-device token authorized on REST (/api/agents, /api/auth/status) & WS (/ws/events)', async () => {
      const agentsRes = await fetch(`${baseUrl}/api/agents`, {
        headers: { Authorization: `Bearer ${device1.deviceToken}` },
      });
      assert.equal(agentsRes.status, 200);

      const statusRes = await fetch(`${baseUrl}/api/auth/status`, {
        headers: { Authorization: `Bearer ${device1.deviceToken}` },
      });
      assert.equal(statusRes.status, 200);
      const status = (await statusRes.json()) as AuthStatusResponse;
      assert.equal(status.authenticated, true);
      assert.equal(typeof status.agentCount, 'number');

      const wsRes = await openWsEvents(baseUrl, device1.deviceToken);
      assert.equal(wsRes.gotInit, true, `Expected settings:init on WS, got ${JSON.stringify(wsRes)}`);
    });

    // 9. GET /api/auth/devices omits tokenHash and populates lastSeenAt
    await runCheck('GET /api/auth/devices omits tokenHash and populates lastSeenAt', async () => {
      const res = await fetch(`${baseUrl}/api/auth/devices`, {
        headers: { Authorization: `Bearer ${bearerToken}` },
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { devices: PairedDeviceRecord[] };
      assert.equal(body.devices.length, 2);
      for (const dev of body.devices) {
        const raw = dev as unknown as Record<string, unknown>;
        assert.equal('tokenHash' in raw, false);
        assert.equal('token_hash' in raw, false);
      }
      const d1 = body.devices.find((d) => d.id === device1.device.id);
      assert.ok(d1, 'device1 should be listed');
      assert.ok(d1.lastSeenAt, 'device1.lastSeenAt should be populated after REST/WS auth');
      return `lastSeenAt=${d1.lastSeenAt}`;
    });

    // 10. DELETE /api/auth/devices/:id revokes device 1 only
    await runCheck('DELETE /api/auth/devices/:id revokes device 1 on REST & WS without affecting others', async () => {
      const delRes = await fetch(`${baseUrl}/api/auth/devices/${device1.device.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${bearerToken}` },
      });
      assert.equal(delRes.status, 200);

      // Revoked device gets 401 on REST & rejected (401 on upgrade or 4401 close) on WS
      const d1Rest = await fetch(`${baseUrl}/api/agents`, {
        headers: { Authorization: `Bearer ${device1.deviceToken}` },
      });
      assert.equal(d1Rest.status, 401);
      const d1WsUpgradeStatus = await checkWsUpgradeStatus(baseUrl, device1.deviceToken);
      assert.equal(d1WsUpgradeStatus, 401, `Expected HTTP 401 on revoked WS upgrade, got ${d1WsUpgradeStatus}`);
      const d1Ws = await openWsEvents(baseUrl, device1.deviceToken);
      assert.equal(d1Ws.gotInit, false);
      assert.ok(
        d1Ws.closeCode === 4401 || d1Ws.closeCode === 1006,
        `Expected WS close 4401 or 1006 (HTTP 401 upgrade reject), got ${JSON.stringify(d1Ws)}`,
      );

      // Primary bearer token keeps working
      const primaryRest = await fetch(`${baseUrl}/api/agents`, {
        headers: { Authorization: `Bearer ${bearerToken}` },
      });
      assert.equal(primaryRest.status, 200);

      // Second paired device keeps working on REST & WS
      const d2Rest = await fetch(`${baseUrl}/api/agents`, {
        headers: { Authorization: `Bearer ${device2.deviceToken}` },
      });
      assert.equal(d2Rest.status, 200);
      const d2Ws = await openWsEvents(baseUrl, device2.deviceToken);
      assert.equal(d2Ws.gotInit, true);

      // Default list excludes revoked device; includeRevoked shows it with revokedAt
      const listRes = await fetch(`${baseUrl}/api/auth/devices`, {
        headers: { Authorization: `Bearer ${bearerToken}` },
      });
      const listBody = (await listRes.json()) as { devices: PairedDeviceRecord[] };
      assert.equal(listBody.devices.length, 1);
      assert.equal(listBody.devices[0].id, device2.device.id);

      const listAllRes = await fetch(`${baseUrl}/api/auth/devices?includeRevoked=true`, {
        headers: { Authorization: `Bearer ${bearerToken}` },
      });
      const listAllBody = (await listAllRes.json()) as { devices: PairedDeviceRecord[] };
      assert.equal(listAllBody.devices.length, 2);
      const revoked = listAllBody.devices.find((d) => d.id === device1.device.id);
      assert.ok(revoked?.revokedAt, 'revoked device must have revokedAt set');

      const missingRes = await fetch(`${baseUrl}/api/auth/devices/dev-does-not-exist`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${bearerToken}` },
      });
      assert.equal(missingRes.status, 404);
    });

    // 11. CORS preflight (including Private Network Access) & SSE /api/events headers
    await runCheck(
      'CORS preflight (with PNA header) & SSE /api/events permit http://localhost, https://localhost, capacitor://localhost',
      async () => {
        for (const origin of [
          'http://localhost',
          'https://localhost',
          'capacitor://localhost',
          'ionic://localhost',
        ]) {
          const preflight = await fetch(`${baseUrl}/api/agents`, {
            method: 'OPTIONS',
            headers: {
              Origin: origin,
              'Access-Control-Request-Method': 'GET',
              'Access-Control-Request-Headers': 'Authorization, Content-Type',
              'Access-Control-Request-Private-Network': 'true',
            },
          });
          assert.ok(
            preflight.status === 200 || preflight.status === 204,
            `Preflight ${origin} status=${preflight.status}`,
          );
          assert.equal(
            preflight.headers.get('access-control-allow-origin'),
            origin,
            `Preflight ACAO mismatch for ${origin}`,
          );
          assert.equal(
            preflight.headers.get('access-control-allow-private-network'),
            'true',
            `Preflight ACAPN mismatch for ${origin}`,
          );
        }

        const evilPreflight = await fetch(`${baseUrl}/api/agents`, {
          method: 'OPTIONS',
          headers: {
            Origin: 'https://evil.example.com',
            'Access-Control-Request-Method': 'GET',
            'Access-Control-Request-Private-Network': 'true',
          },
        });
        assert.equal(evilPreflight.headers.get('access-control-allow-origin'), null);
        assert.equal(evilPreflight.headers.get('access-control-allow-private-network'), null);

        for (const origin of ['http://localhost', 'https://localhost', 'capacitor://localhost']) {
          const ac = new AbortController();
          const sseRes = await fetch(`${baseUrl}/api/events?token=${encodeURIComponent(bearerToken)}`, {
            headers: { Origin: origin, Accept: 'text/event-stream' },
            signal: ac.signal,
          });
          assert.equal(sseRes.status, 200);
          assert.equal(
            sseRes.headers.get('access-control-allow-origin'),
            origin,
            `SSE ACAO mismatch for ${origin}`,
          );
          assert.equal(sseRes.headers.get('vary'), 'Origin', `SSE Vary mismatch for ${origin}`);
          ac.abort();
        }

        const evilAc = new AbortController();
        const evilSse = await fetch(`${baseUrl}/api/events?token=${encodeURIComponent(bearerToken)}`, {
          headers: { Origin: 'https://evil.example.com', Accept: 'text/event-stream' },
          signal: evilAc.signal,
        });
        assert.equal(evilSse.status, 200);
        assert.equal(evilSse.headers.get('access-control-allow-origin'), null);
        evilAc.abort();
      },
    );

    // 12. Virtual adapter filtering helper & QR candidate URL capping
    await runCheck(
      'isVirtualAdapterName filters expanded virtual/VPN adapters and capPairingCandidateUrls enforces <= 5 & QR size',
      async () => {
        const excluded = [
          'vEthernet (WSL)',
          'vEthernet (Default Switch)',
          'Hyper-V Virtual Ethernet Adapter',
          'podman0',
          'docker0',
          'Loopback Pseudo-Interface 1',
          'VMware Network Adapter VMnet8',
          'vboxnet0',
          'virbr0',
          'br-1234567890ab',
          'vethabcdef',
          'Bluetooth Network Connection',
          'Local Area Connection* 10',
          'Local Area Connection* 11',
          'ZeroTier One [abc123def456]',
          'WireGuard Tunnel',
          'wg0',
          'wg1',
          'NordLynx',
          'OpenVPN Data Channel Offload',
          'TAP-Windows Adapter V9',
          'tap0',
          'Hamachi',
          'Radmin VPN',
        ];
        for (const name of excluded) {
          assert.equal(isVirtualAdapterName(name), true, `Expected virtual adapter to be excluded: ${name}`);
        }
        const kept = ['Wi-Fi', 'Ethernet', 'wlan0', 'eth0', 'Tailscale', 'Local Area Connection'];
        for (const name of kept) {
          assert.equal(isVirtualAdapterName(name), false, `Expected real adapter to be kept: ${name}`);
        }

        const manyUrls = Array.from({ length: 10 }, (_, idx) => `http://192.168.1.${10 + idx}:4040`);
        const capped = capPairingCandidateUrls(manyUrls);
        assert.equal(capped.length, MAX_PAIRING_CANDIDATE_URLS);
        assert.ok(capped.length <= 5, 'Candidate URLs must be capped to <= 5');

        assert.ok(
          session1.urls.length <= MAX_PAIRING_CANDIDATE_URLS,
          `Pairing session returned ${session1.urls.length} URLs (expected <= ${MAX_PAIRING_CANDIDATE_URLS})`,
        );
        assert.ok(
          Buffer.byteLength(session1.qrPayload, 'utf8') <= 666,
          `QR payload must fit within Version 20 666-byte limit (got ${Buffer.byteLength(session1.qrPayload, 'utf8')})`,
        );
      },
    );

    // 13. Tailscale DNS URL parser helper
    await runCheck('parseTailscaleDnsUrl strips trailing dot, rejects offline, emits https URL', async () => {
      assert.equal(
        parseTailscaleDnsUrl(JSON.stringify({ Self: { DNSName: 'desk-pc.tail1234.ts.net.', Online: true } })),
        'https://desk-pc.tail1234.ts.net',
      );
      assert.equal(
        parseTailscaleDnsUrl(JSON.stringify({ Self: { DNSName: 'desk-pc.tail1234.ts.net.' } })),
        'https://desk-pc.tail1234.ts.net',
      );
      assert.equal(
        parseTailscaleDnsUrl(JSON.stringify({ Self: { DNSName: 'desk-pc.tail1234.ts.net.', Online: false } })),
        null,
      );
      assert.equal(
        parseTailscaleDnsUrl(JSON.stringify({ Self: { DNSName: 'bad host/path', Online: true } })),
        null,
      );
      assert.equal(parseTailscaleDnsUrl('not-json'), null);
    });

    // 14. Remote access LAN bind security invariants (fresh disabled daemon)
    await runCheck('POST /api/settings/remote-access enforces LAN bind & auth invariants', async () => {
      const lanTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-verify-lan-bind-'));
      const lanHandle = await createDaemonApp({
        dataDir: lanTmpDir,
        host: '127.0.0.1',
        port: 0,
        healthCheckIntervalMs: 0,
        serveWeb: false,
        autoConnectMcp: false,
        startScheduler: false,
        logger: false,
      });
      try {
        // Refuses lanListen: true when enabled: false
        const refuseExplicit = await fetch(`${lanHandle.url}/api/settings/remote-access`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: false, lanListen: true }),
        });
        assert.equal(refuseExplicit.status, 400);

        // Refuses lanListen: true when currently disabled and enabled omitted
        const refuseImplicit = await fetch(`${lanHandle.url}/api/settings/remote-access`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lanListen: true }),
        });
        assert.equal(refuseImplicit.status, 400);

        // Accepts enabled: true, lanListen: true -> auto-generates token, persists 0.0.0.0, restartRequired: true, sets cc_session cookie
        const enableLanRes = await fetch(`${lanHandle.url}/api/settings/remote-access`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: true, lanListen: true }),
        });
        assert.equal(enableLanRes.status, 200);
        const enableLanBody = (await enableLanRes.json()) as {
          settings: RemoteAccessSettings;
          generatedToken: string | null;
        };
        assert.ok(enableLanBody.generatedToken && enableLanBody.generatedToken.startsWith('cc_'));
        assert.equal(enableLanBody.settings.enabled, true);
        assert.equal(enableLanBody.settings.hasToken, true);
        assert.equal(enableLanBody.settings.host, '127.0.0.1');
        assert.equal(enableLanBody.settings.configuredHost, '0.0.0.0');
        assert.equal(enableLanBody.settings.lanListen, true);
        assert.equal(enableLanBody.settings.restartRequired, true);
        const setCookie = enableLanRes.headers.get('set-cookie') ?? '';
        assert.ok(setCookie.startsWith('cc_session=') && setCookie.includes('HttpOnly'));
        const sessionCookie = setCookie.split(';')[0];

        const persistedOn = JSON.parse(fs.readFileSync(lanHandle.config.configPath, 'utf-8')) as { host?: string };
        assert.equal(persistedOn.host, '0.0.0.0');

        // GET /api/settings/remote-access reflects persisted host & restartRequired using session cookie
        const getRes = await fetch(`${lanHandle.url}/api/settings/remote-access`, {
          headers: { Cookie: sessionCookie },
        });
        assert.equal(getRes.status, 200);
        const getBody = (await getRes.json()) as { settings: RemoteAccessSettings };
        assert.equal(getBody.settings.host, '127.0.0.1');
        assert.equal(getBody.settings.configuredHost, '0.0.0.0');
        assert.equal(getBody.settings.lanListen, true);
        assert.equal(getBody.settings.restartRequired, true);

        // Disabling Remote Auth ALWAYS reverts persisted host to 127.0.0.1 (lanListen: false)
        const disableRes = await fetch(`${lanHandle.url}/api/settings/remote-access`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
          body: JSON.stringify({ enabled: false }),
        });
        assert.equal(disableRes.status, 200);
        const disableBody = (await disableRes.json()) as { settings: RemoteAccessSettings };
        assert.equal(disableBody.settings.enabled, false);
        assert.equal(disableBody.settings.configuredHost, '127.0.0.1');
        assert.equal(disableBody.settings.lanListen, false);
        assert.equal(disableBody.settings.restartRequired, false);

        const persistedOff = JSON.parse(fs.readFileSync(lanHandle.config.configPath, 'utf-8')) as { host?: string };
        assert.equal(persistedOff.host, '127.0.0.1');
      } finally {
        await lanHandle.close();
        fs.rmSync(lanTmpDir, { recursive: true, force: true });
      }
    });

    // 15. Managed Cloudflare Tunnel controller (fail-closed auth, Quick/Named modes, Vault token, QR injection, clean shutdown)
    await runCheck(
      'Managed Cloudflare Tunnel enforces fail-closed auth, Vault token secrecy, QR injection, and clean shutdown',
      async () => {
        // Pure helper sanity checks
        assert.equal(
          extractTryCloudflareUrl('INF +--- https://bright-forest-42.trycloudflare.com ---+'),
          'https://bright-forest-42.trycloudflare.com',
        );
        assert.equal(normalizeNamedTunnelHostname('cc.example.test'), 'https://cc.example.test');
        assert.throws(() => normalizeNamedTunnelHostname('http://cc.example.test'));
        assert.throws(() => normalizeNamedTunnelHostname('https://192.168.1.10'));
        assert.throws(() => normalizeNamedTunnelHostname('https://cc.example.test/path'));

        const cfTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-verify-cf-tunnel-'));
        const pidFile = path.join(cfTmpDir, 'fake-cf.pid');
        const fakeCloudflaredScript = path.join(cfTmpDir, 'fake-cloudflared.mjs');
        fs.writeFileSync(
          fakeCloudflaredScript,
          [
            "import fs from 'node:fs';",
            'const args = process.argv.slice(2);',
            "if (args.includes('--version')) {",
            "  console.log('cloudflared version 2025.9.0 (built 2025-09-01)');",
            '  process.exit(0);',
            '}',
            `fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
            "if (args[0] === 'tunnel' && args[1] === '--url') {",
            "  console.error('INF Your quick Tunnel has been created! Visit it at:');",
            "  console.error('INF |  https://fast-owl-verify.trycloudflare.com  |');",
            "  setInterval(() => {}, 1000);",
            "} else if (args[0] === 'tunnel' && args[1] === 'run' && args[2] === '--token' && args[3]) {",
            "  console.error('INF Registered tunnel connection connIndex=0');",
            "  setInterval(() => {}, 1000);",
            '} else {',
            "  console.error('ERR invalid arguments');",
            '  process.exit(2);',
            '}',
            "process.on('SIGTERM', () => process.exit(0));",
            "process.on('SIGINT', () => process.exit(0));",
          ].join('\n'),
          'utf-8',
        );

        const cfHandle = await createDaemonApp({
          dataDir: cfTmpDir,
          host: '127.0.0.1',
          port: 0,
          healthCheckIntervalMs: 0,
          serveWeb: false,
          autoConnectMcp: false,
          startScheduler: false,
          logger: false,
          cloudflareTunnel: {
            binaryPath: process.execPath,
            argsPrefix: [fakeCloudflaredScript],
            quickStartTimeoutMs: 5000,
            namedReadyFallbackMs: 800,
          },
        });

        try {
          // Status detects fake binary while remoteAuthEnabled is false
          const initRes = await fetch(`${cfHandle.url}/api/settings/cloudflare-tunnel`);
          assert.equal(initRes.status, 200);
          const initBody = (await initRes.json()) as { tunnel: CloudflareTunnelStatus };
          assert.equal(initBody.tunnel.installed, true);
          assert.equal(initBody.tunnel.version, '2025.9.0');
          assert.equal(initBody.tunnel.state, 'stopped');
          assert.equal(initBody.tunnel.remoteAuthEnabled, false);

          // Fail-closed: MUST refuse Quick and Named tunnels with HTTP 400 when Remote Auth is OFF
          const refuseQuick = await fetch(`${cfHandle.url}/api/settings/cloudflare-tunnel/start`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: 'quick' }),
          });
          assert.equal(refuseQuick.status, 400);

          const refuseNamed = await fetch(`${cfHandle.url}/api/settings/cloudflare-tunnel/start`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              mode: 'named',
              hostname: 'https://cc.example.test',
              token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_fake_named_token_0001',
            }),
          });
          assert.equal(refuseNamed.status, 400);

          // Enable Remote Auth first
          const enableAuth = await fetch(`${cfHandle.url}/api/settings/remote-access`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: true }),
          });
          assert.equal(enableAuth.status, 200);
          const enableBody = (await enableAuth.json()) as {
            settings: RemoteAccessSettings;
            generatedToken: string | null;
          };
          assert.ok(enableBody.generatedToken);
          const cfAuthHeaders = {
            Authorization: `Bearer ${enableBody.generatedToken}`,
            'Content-Type': 'application/json',
          };

          // Start Quick Tunnel -> parses trycloudflare URL & injects into pairing session URLs
          const startQuick = await fetch(`${cfHandle.url}/api/settings/cloudflare-tunnel/start`, {
            method: 'POST',
            headers: cfAuthHeaders,
            body: JSON.stringify({ mode: 'quick' }),
          });
          assert.equal(startQuick.status, 200);
          const quickBody = (await startQuick.json()) as { tunnel: CloudflareTunnelStatus };
          assert.equal(quickBody.tunnel.state, 'running');
          assert.equal(quickBody.tunnel.mode, 'quick');
          assert.equal(quickBody.tunnel.publicUrl, 'https://fast-owl-verify.trycloudflare.com');

          const pairWithQuickRes = await fetch(`${cfHandle.url}/api/auth/pairing-sessions`, {
            method: 'POST',
            headers: cfAuthHeaders,
            body: JSON.stringify({}),
          });
          assert.equal(pairWithQuickRes.status, 200);
          const pairWithQuick = (await pairWithQuickRes.json()) as PairingSessionResponse;
          assert.ok(
            pairWithQuick.urls.some((candidate) => {
              try {
                return new URL(candidate).origin === 'https://fast-owl-verify.trycloudflare.com';
              } catch {
                return false;
              }
            }),
            `Expected active Quick Tunnel URL in pairing URLs: ${JSON.stringify(pairWithQuick.urls)}`,
          );
          assert.ok(pairWithQuick.urls.length <= MAX_PAIRING_CANDIDATE_URLS);

          // Active tunnel origin permitted in CORS preflight while running
          const tunnelCors = await fetch(`${cfHandle.url}/api/agents`, {
            method: 'OPTIONS',
            headers: {
              Origin: 'https://fast-owl-verify.trycloudflare.com',
              'Access-Control-Request-Method': 'GET',
            },
          });
          assert.equal(
            tunnelCors.headers.get('access-control-allow-origin'),
            'https://fast-owl-verify.trycloudflare.com',
          );

          // Stop Quick Tunnel -> removed from next pairing session & CORS
          const stopQuick = await fetch(`${cfHandle.url}/api/settings/cloudflare-tunnel/stop`, {
            method: 'POST',
            headers: cfAuthHeaders,
            body: JSON.stringify({}),
          });
          assert.equal(stopQuick.status, 200);
          const stoppedBody = (await stopQuick.json()) as { tunnel: CloudflareTunnelStatus };
          assert.equal(stoppedBody.tunnel.state, 'stopped');
          assert.equal(stoppedBody.tunnel.publicUrl, null);

          const tunnelCorsAfterStop = await fetch(`${cfHandle.url}/api/agents`, {
            method: 'OPTIONS',
            headers: {
              Origin: 'https://fast-owl-verify.trycloudflare.com',
              'Access-Control-Request-Method': 'GET',
            },
          });
          assert.equal(tunnelCorsAfterStop.headers.get('access-control-allow-origin'), null);

          // Named Tunnel -> stores token ONLY in encrypted Vault (never config.json, never agent-accessible, never returned)
          const secretNamedToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_SUPER_SECRET_CF_TOKEN_987654';
          const startNamed = await fetch(`${cfHandle.url}/api/settings/cloudflare-tunnel/start`, {
            method: 'POST',
            headers: cfAuthHeaders,
            body: JSON.stringify({
              mode: 'named',
              hostname: 'cc.example.test',
              token: secretNamedToken,
            }),
          });
          assert.equal(startNamed.status, 200);
          const namedRawText = await startNamed.text();
          assert.equal(
            namedRawText.includes(secretNamedToken),
            false,
            'Named tunnel response must NEVER contain raw tunnel token',
          );
          const namedBody = JSON.parse(namedRawText) as { tunnel: CloudflareTunnelStatus };
          assert.equal(namedBody.tunnel.state, 'running');
          assert.equal(namedBody.tunnel.mode, 'named');
          assert.equal(namedBody.tunnel.publicUrl, 'https://cc.example.test');
          assert.equal(namedBody.tunnel.namedHostname, 'https://cc.example.test');
          assert.equal(namedBody.tunnel.hasStoredToken, true);

          const rawConfigText = fs.readFileSync(cfHandle.config.configPath, 'utf-8');
          assert.equal(
            rawConfigText.includes(secretNamedToken),
            false,
            'config.json must NEVER contain plaintext Cloudflare Tunnel token',
          );
          assert.equal(
            (JSON.parse(rawConfigText) as { cloudflareTunnel?: { namedHostname?: string } }).cloudflareTunnel
              ?.namedHostname,
            'https://cc.example.test',
            'config.json should persist non-secret namedHostname',
          );

          // Vault entry must deny agent runtime resolution (allowedAgentIds: [])
          assert.throws(
            () => cfHandle.vaultService.resolveForRuntime(CLOUDFLARE_TUNNEL_VAULT_HANDLE, 'any-agent-id'),
            /VAULT DENIED/,
          );

          const pairWithNamedRes = await fetch(`${cfHandle.url}/api/auth/pairing-sessions`, {
            method: 'POST',
            headers: cfAuthHeaders,
            body: JSON.stringify({}),
          });
          assert.equal(pairWithNamedRes.status, 200);
          const pairWithNamed = (await pairWithNamedRes.json()) as PairingSessionResponse;
          assert.ok(
            pairWithNamed.urls.some((candidate) => {
              try {
                return new URL(candidate).origin === 'https://cc.example.test';
              } catch {
                return false;
              }
            }),
            `Expected Named Tunnel URL in pairing URLs: ${JSON.stringify(pairWithNamed.urls)}`,
          );

          // Fail-closed: disabling Remote Auth MUST immediately stop active Cloudflare Tunnel
          const disableAuth = await fetch(`${cfHandle.url}/api/settings/remote-access`, {
            method: 'POST',
            headers: cfAuthHeaders,
            body: JSON.stringify({ enabled: false }),
          });
          assert.equal(disableAuth.status, 200);

          const afterDisableRes = await fetch(`${cfHandle.url}/api/settings/cloudflare-tunnel`);
          assert.equal(afterDisableRes.status, 200);
          const afterDisable = (await afterDisableRes.json()) as { tunnel: CloudflareTunnelStatus };
          assert.equal(afterDisable.tunnel.state, 'stopped');
          assert.equal(afterDisable.tunnel.publicUrl, null);
          assert.equal(afterDisable.tunnel.remoteAuthEnabled, false);

          // Clean daemon shutdown while tunnel is running must not hang and must terminate child PID
          const reEnable = await fetch(`${cfHandle.url}/api/settings/remote-access`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: true }),
          });
          const reEnableBody = (await reEnable.json()) as { generatedToken: string | null };
          const reAuthHeaders = {
            Authorization: `Bearer ${reEnableBody.generatedToken ?? enableBody.generatedToken}`,
            'Content-Type': 'application/json',
          };
          const restartQuick = await fetch(`${cfHandle.url}/api/settings/cloudflare-tunnel/start`, {
            method: 'POST',
            headers: reAuthHeaders,
            body: JSON.stringify({ mode: 'quick' }),
          });
          assert.equal(restartQuick.status, 200);
          const childPid = Number(fs.readFileSync(pidFile, 'utf-8').trim());
          assert.ok(Number.isInteger(childPid) && childPid > 0, `Expected valid child PID, got ${childPid}`);

          const closeStart = origDateNow();
          await cfHandle.close();
          const closeElapsed = origDateNow() - closeStart;
          assert.ok(closeElapsed < 3000, `Daemon close with active tunnel took too long (${closeElapsed}ms)`);

          let childAlive = true;
          try {
            process.kill(childPid, 0);
          } catch {
            childAlive = false;
          }
          assert.equal(childAlive, false, `Expected cloudflared child PID ${childPid} to be terminated on daemon close`);
          return `quick+named+vault+fail-closed+shutdown(${closeElapsed}ms)`;
        } finally {
          await cfHandle.close().catch(() => {});
          fs.rmSync(cfTmpDir, { recursive: true, force: true });
        }
      },
    );

    console.log(`\nALL ${results.length} MOBILE PAIRING CHECKS PASSED.`);
  } finally {
    Date.now = origDateNow;
    await handle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('verifyMobilePairing failed:', err);
  process.exit(1);
});
