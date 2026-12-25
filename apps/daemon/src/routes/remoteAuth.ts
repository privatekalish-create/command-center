import crypto from 'node:crypto';
import type { DaemonConfig } from '../config/config.js';

export const SESSION_COOKIE_NAME = 'cc_session';

const SESSION_COOKIE_DOMAIN_SEP = 'command-center:remote-session:v1';
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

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

export function isRequestAuthorized(
  config: DaemonConfig,
  req: { headers?: Record<string, unknown>; query?: unknown },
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

  return false;
}

export function buildSessionCookieHeader(bearerToken: string, secure: boolean): string {
  const value = deriveSessionCookieValue(bearerToken);
  return `${SESSION_COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure ? '; Secure' : ''}`;
}

export function buildClearSessionCookieHeader(): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
