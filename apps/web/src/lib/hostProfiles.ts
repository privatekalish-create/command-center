import { APP_VERSION, type AuthStatusResponse, type PairingSessionPayload } from '@command-center/shared';
import {
  api,
  clearAuthToken,
  clearHostBaseUrl,
  isAllowedHostUrl,
  normalizeHostBaseUrl,
  setAuthToken,
  setHostBaseUrl,
} from './api.js';
import { isNativeAndroid, SecureHostStore, subscribeNetworkChange } from './mobileBridge.js';

export interface HostProfile {
  id: string;
  hostName: string;
  urls: string[];
  activeUrl: string;
  token: string;
  deviceId?: string;
  deviceName?: string;
  daemonVersion?: string;
  lastConnectedAt?: string;
  lastLatencyMs?: number | null;
  createdAt: string;
}

export interface HostProbeResult {
  bestUrl: string | null;
  latencyMs: number | null;
  status: AuthStatusResponse | null;
  results: Array<{
    url: string;
    ok: boolean;
    latencyMs: number;
    status: AuthStatusResponse | null;
  }>;
}

function isPrivateLanUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host.endsWith('.local')) return true;
    const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return false;
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 192 && b === 168) return true;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    return false;
  } catch {
    return false;
  }
}

function decodeBase64Url(input: string): string {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function parsePairingQrPayload(raw: string): PairingSessionPayload | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let encoded = trimmed;
  if (trimmed.toLowerCase().startsWith('commandcenter://')) {
    try {
      const uri = new URL(trimmed);
      if (uri.hostname.toLowerCase() !== 'pair') return null;
      const v = uri.searchParams.get('v');
      if (v && v !== '1') return null;
      const dataParam = uri.searchParams.get('data');
      if (!dataParam) return null;
      encoded = dataParam;
    } catch {
      return null;
    }
  }

  let parsed: unknown;
  try {
    if (encoded.startsWith('{')) {
      parsed = JSON.parse(encoded);
    } else {
      parsed = JSON.parse(decodeBase64Url(encoded));
    }
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== 1) return null;
  if (!Array.isArray(obj.urls) || obj.urls.length === 0) return null;
  if (typeof obj.pairCode !== 'string' || !obj.pairCode.trim()) return null;
  if (typeof obj.hostName !== 'string' || !obj.hostName.trim()) return null;

  const cleanUrls: string[] = [];
  for (const item of obj.urls) {
    if (typeof item !== 'string') continue;
    const norm = normalizeHostBaseUrl(item);
    if (!norm) continue;
    if (isAllowedHostUrl(norm).ok && !cleanUrls.includes(norm)) {
      cleanUrls.push(norm);
    }
  }
  if (cleanUrls.length === 0) return null;

  return {
    v: 1,
    hostName: obj.hostName.trim(),
    urls: cleanUrls,
    pairCode: obj.pairCode.trim(),
    expiresAt: typeof obj.expiresAt === 'string' ? obj.expiresAt : '',
    daemonVersion: typeof obj.daemonVersion === 'string' ? obj.daemonVersion : '',
  };
}

export async function loadHostProfiles(): Promise<{ profiles: HostProfile[]; activeHostId: string | null }> {
  const [{ profilesJson }, { activeHostId }] = await Promise.all([
    SecureHostStore.getProfiles(),
    SecureHostStore.getActiveHostId(),
  ]);
  let parsed: HostProfile[] = [];
  try {
    const raw = JSON.parse(profilesJson || '[]');
    if (Array.isArray(raw)) {
      parsed = raw.filter(
        (p): p is HostProfile =>
          Boolean(p && typeof p === 'object' && typeof p.id === 'string' && typeof p.activeUrl === 'string' && Array.isArray(p.urls)),
      );
    }
  } catch {
    parsed = [];
  }
  const resolvedActiveId =
    activeHostId && parsed.some((p) => p.id === activeHostId)
      ? activeHostId
      : parsed[0]?.id ?? null;
  return { profiles: parsed, activeHostId: resolvedActiveId };
}

export async function saveHostProfiles(profiles: HostProfile[], activeHostId: string | null): Promise<void> {
  await Promise.all([
    SecureHostStore.saveProfiles({ profilesJson: JSON.stringify(profiles) }),
    SecureHostStore.setActiveHostId({ activeHostId }),
  ]);
}

export async function upsertHostProfile(profile: HostProfile, makeActive = true): Promise<HostProfile[]> {
  const { profiles, activeHostId } = await loadHostProfiles();
  const next = profiles.some((p) => p.id === profile.id)
    ? profiles.map((p) => (p.id === profile.id ? profile : p))
    : [profile, ...profiles];
  await saveHostProfiles(next, makeActive ? profile.id : activeHostId);
  return next;
}

export async function removeHostProfile(hostId: string): Promise<{ profiles: HostProfile[]; activeHostId: string | null }> {
  const { profiles, activeHostId } = await loadHostProfiles();
  const next = profiles.filter((p) => p.id !== hostId);
  const nextActive = activeHostId === hostId ? next[0]?.id ?? null : activeHostId;
  await saveHostProfiles(next, nextActive);
  if (activeHostId === hostId && !nextActive) {
    clearHostBaseUrl();
    clearAuthToken();
  }
  return { profiles: next, activeHostId: nextActive };
}

export async function probeCandidateUrls(
  urls: string[],
  token?: string,
  timeoutMs = 2500,
  graceWindowMs = 200,
): Promise<HostProbeResult> {
  const deduped: string[] = [];
  for (const raw of urls) {
    const norm = normalizeHostBaseUrl(raw);
    if (norm && !deduped.includes(norm) && isAllowedHostUrl(norm).ok) {
      deduped.push(norm);
    }
  }
  if (deduped.length === 0) {
    return { bestUrl: null, latencyMs: null, status: null, results: [] };
  }

  const raceController = new AbortController();
  const safeGraceMs = Math.max(0, Math.min(graceWindowMs, timeoutMs));
  let graceTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let lanGraceArmed = false;

  const armGraceAbort = (delayMs: number, isLan: boolean) => {
    if (deduped.length <= 1 || raceController.signal.aborted) return;
    if (lanGraceArmed) return;
    if (isLan) {
      lanGraceArmed = true;
      if (graceTimer !== null) {
        globalThis.clearTimeout(graceTimer);
        graceTimer = null;
      }
      graceTimer = globalThis.setTimeout(() => {
        raceController.abort();
      }, delayMs);
    } else if (graceTimer === null) {
      graceTimer = globalThis.setTimeout(() => {
        raceController.abort();
      }, delayMs);
    }
  };

  let settled: Array<{
    url: string;
    ok: boolean;
    latencyMs: number;
    status: AuthStatusResponse | null;
  }>;
  try {
    settled = await Promise.all(
      deduped.map(async (url) => {
        const res = await api.probeHostStatus(url, token, timeoutMs, raceController.signal);
        if (res.ok && res.status) {
          const lan = isPrivateLanUrl(url);
          // Once a reachable LAN host responds, allow a short grace window (~200ms) for any
          // faster peer LAN interface and abort slow/dead Tailscale or secondary NIC probes.
          // If an HTTPS/Tailscale host responds first, allow a brief window (<=250ms) so a
          // same-Wi-Fi LAN host can still win without stalling for the full 2.5s timeout on 5G.
          const delay = lan ? safeGraceMs : Math.min(timeoutMs, Math.max(safeGraceMs, 250));
          armGraceAbort(delay, lan);
        }
        return { url, ...res };
      }),
    );
  } finally {
    if (graceTimer !== null) {
      globalThis.clearTimeout(graceTimer);
      graceTimer = null;
    }
  }

  const reachable = settled.filter((r) => r.ok && r.status);
  if (reachable.length === 0) {
    return { bestUrl: null, latencyMs: null, status: null, results: settled };
  }

  // Prefer LAN on tie (within 50ms) so Wi-Fi stays local even when a tunnel/Tailscale URL is present
  reachable.sort((a, b) => {
    const diff = a.latencyMs - b.latencyMs;
    if (Math.abs(diff) <= 50) {
      const aLan = isPrivateLanUrl(a.url) ? 0 : 1;
      const bLan = isPrivateLanUrl(b.url) ? 0 : 1;
      if (aLan !== bLan) return aLan - bLan;
    }
    return diff;
  });

  const best = reachable[0];
  return {
    bestUrl: best.url,
    latencyMs: best.latencyMs,
    status: best.status,
    results: settled,
  };
}

export function applyActiveHostConnection(baseUrl: string, token: string): void {
  setHostBaseUrl(baseUrl, false);
  if (token.trim()) {
    setAuthToken(token.trim(), { persist: false });
  } else {
    clearAuthToken();
  }
}

export async function probeAndSelectBestUrl(
  profile: HostProfile,
  timeoutMs = 2500,
): Promise<{ selectedUrl: string; latencyMs: number | null; status: AuthStatusResponse | null; reachable: boolean }> {
  const candidates = Array.from(new Set([profile.activeUrl, ...profile.urls].filter(Boolean)));
  const probe = await probeCandidateUrls(candidates, profile.token, timeoutMs);

  if (probe.bestUrl) {
    applyActiveHostConnection(probe.bestUrl, profile.token);
    return {
      selectedUrl: probe.bestUrl,
      latencyMs: probe.latencyMs,
      status: probe.status,
      reachable: true,
    };
  }

  // Keep existing active URL configured so offline/reconnecting banner can recover on retry
  applyActiveHostConnection(profile.activeUrl, profile.token);
  return {
    selectedUrl: profile.activeUrl,
    latencyMs: null,
    status: null,
    reachable: false,
  };
}

export async function pairFromSessionPayload(
  payload: PairingSessionPayload,
  deviceName = 'Android Device',
): Promise<{ profile: HostProfile; probe: HostProbeResult }> {
  const probe = await probeCandidateUrls(payload.urls, undefined, 2500);
  if (!probe.bestUrl) {
    throw new Error(
      `Could not reach ${payload.hostName} on any advertised address (${payload.urls.join(', ')}). Check Wi-Fi or Tailscale.`,
    );
  }

  const pairRes = await api.pairWithHost(probe.bestUrl, {
    pairCode: payload.pairCode,
    deviceName,
    platform: isNativeAndroid() ? 'android' : 'web',
    appVersion: APP_VERSION,
  });

  const now = new Date().toISOString();
  const profile: HostProfile = {
    id: `host-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    hostName: pairRes.hostName || payload.hostName,
    urls: Array.from(new Set([probe.bestUrl, ...payload.urls])),
    activeUrl: probe.bestUrl,
    token: pairRes.deviceToken,
    deviceId: pairRes.device.id,
    deviceName: pairRes.device.deviceName,
    daemonVersion: pairRes.daemonVersion || payload.daemonVersion,
    lastConnectedAt: now,
    lastLatencyMs: probe.latencyMs,
    createdAt: now,
  };

  applyActiveHostConnection(profile.activeUrl, profile.token);
  await upsertHostProfile(profile, true);
  return { profile, probe };
}

export function subscribeHostFailoverReprobe(
  getActiveProfile: () => HostProfile | null,
  onSwitched: (profile: HostProfile, latencyMs: number | null, reachable: boolean) => void,
): () => void {
  let timer: number | null = null;
  let running = false;

  const unsubscribe = subscribeNetworkChange((connected) => {
    if (!connected) return;
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (running) return;
      const current = getActiveProfile();
      if (!current || current.urls.length < 1) return;
      running = true;
      void probeAndSelectBestUrl(current, 2500)
        .then(async (res) => {
          const updated: HostProfile = {
            ...current,
            activeUrl: res.selectedUrl,
            lastLatencyMs: res.latencyMs,
            lastConnectedAt: res.reachable ? new Date().toISOString() : current.lastConnectedAt,
            hostName: res.status?.hostName || current.hostName,
            daemonVersion: res.status?.daemonVersion || current.daemonVersion,
          };
          if (res.reachable && res.selectedUrl !== current.activeUrl) {
            await upsertHostProfile(updated, true);
          }
          onSwitched(updated, res.latencyMs, res.reachable);
        })
        .catch(() => {})
        .finally(() => {
          running = false;
        });
    }, 650);
  });

  return () => {
    if (timer !== null) window.clearTimeout(timer);
    unsubscribe();
  };
}
