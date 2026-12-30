import crypto from 'node:crypto';
import type { DaemonConfig } from '../config/config.js';
import type { CommandCenterStore } from '../db/database.js';

export const SESSION_COOKIE_NAME = 'cc_session';

const SESSION_COOKIE_DOMAIN_SEP = 'command-center:remote-session:v1';
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const DEVICE_LAST_SEEN_THROTTLE_MS = 60_000;

const LOOPBACK_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
const TAILSCALE_ORIGIN_RE = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net(:\d+)?$/i;
const CAPACITOR_ORIGIN_RE = /^(capacitor|ionic):\/\/localhost$/i;

const deviceLastSeenTouchMs = new Map<string, number>();

export function hashDeviceToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function clearDeviceLastSeenCache(deviceId: string): void {
  deviceLastSeenTouchMs.delete(deviceId);
}

export function parseAllowedOriginsEnv(raw = process.env.CC_ALLOWED_ORIGINS ?? ''): Set<string> {
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function isAllowedCorsOrigin(
  origin: string | undefined,
  extraAllowedOrigins?: Set<string>,
  dynamicAllowedOrigin?: string | null,
): boolean {
  if (!origin) return true;
  if (
    LOOPBACK_ORIGIN_RE.test(origin) ||
    TAILSCALE_ORIGIN_RE.test(origin) ||
    CAPACITOR_ORIGIN_RE.test(origin)
  ) {
    return true;
  }
  if (dynamicAllowedOrigin) {
    try {
      const normalizedDynamic = new URL(dynamicAllowedOrigin).origin.toLowerCase();
      if (origin.toLowerCase() === normalizedDynamic) {
        return true;
      }
    } catch {
      // ignore malformed dynamic origin
    }
  }
  const extra = extraAllowedOrigins ?? parseAllowedOriginsEnv();
  return extra.has(origin.toLowerCase());
}

/**
 * Derives an opaque session cookie value from the active bearer token using HMAC-SHA256.
 * Rotating the bearer token immediately invalidates all previously issued cookies, while
 * never placing the raw bearer token inside cookies.
 */
export function deriveSessionCookieValue(bearerToken: string): string {
  return crypto
    .createHmac('sha256', bearerToken)
    .update(SESSION_COOKIE_DOMAIN_SEP)
    .digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function parseCookieHeader(cookieHeader: string | undefined, name: string): string {
  if (!cookieHeader) return '';
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(eqIdx + 1).trim());
    }
  }
  return '';
}

export function isSecureRequest(req: { headers?: Record<string, unknown>; protocol?: string }): boolean {
  const rawForwarded = req.headers?.['x-forwarded-proto'];
  const forwarded = typeof rawForwarded === 'string'
    ? rawForwarded.split(',')[0].trim().toLowerCase()
    : '';
  if (forwarded === 'https') return true;
  return req.protocol === 'https';
}

function tryAuthorizeDeviceToken(token: string, store: CommandCenterStore): boolean {
  if (!token) return false;
  const device = store.findActivePairedDeviceByTokenHash(hashDeviceToken(token));
  if (!device) return false;
  const nowMs = Date.now();
  const prevMs = deviceLastSeenTouchMs.get(device.id) ?? 0;
  if (device.lastSeenAt === null || nowMs - prevMs >= DEVICE_LAST_SEEN_THROTTLE_MS) {
    deviceLastSeenTouchMs.set(device.id, nowMs);
    store.touchPairedDeviceLastSeen(device.id, new Date(nowMs).toISOString());
  }
  return true;
}

export function isRequestAuthorized(
  config: DaemonConfig,
  req: { headers?: Record<string, unknown>; query?: unknown },
  store?: CommandCenterStore,
): boolean {
  if (!config.remoteAccess.enabled || !config.remoteAccess.bearerToken) return true;
  const expected = config.remoteAccess.bearerToken;

  const authHeader = typeof req.headers?.authorization === 'string' ? req.headers.authorization : '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (bearer && safeEqual(bearer, expected)) return true;

  const queryObj = req.query && typeof req.query === 'object' ? (req.query as Record<string, unknown>) : null;
  const queryToken = typeof queryObj?.token === 'string' ? queryObj.token.trim() : '';
  if (queryToken && safeEqual(queryToken, expected)) return true;

  const cookieHeader = typeof req.headers?.cookie === 'string' ? req.headers.cookie : undefined;
  const sessionCookie = parseCookieHeader(cookieHeader, SESSION_COOKIE_NAME);
  if (sessionCookie && safeEqual(sessionCookie, deriveSessionCookieValue(expected))) return true;

  if (store) {
    if (bearer && tryAuthorizeDeviceToken(bearer, store)) return true;
    if (queryToken && tryAuthorizeDeviceToken(queryToken, store)) return true;
  }

  return false;
}

export function buildSessionCookieHeader(bearerToken: string, secure: boolean): string {
  const value = deriveSessionCookieValue(bearerToken);
  return `${SESSION_COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure ? '; Secure' : ''}`;
}

export function buildClearSessionCookieHeader(): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
