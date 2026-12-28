import type { LocalImageGenRequest } from './types.js';

function isValidIpv4Tuple(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number.parseInt(p, 10);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function extractIpv4FromHost(host: string): [number, number, number, number] | null {
  const direct = isValidIpv4Tuple(host);
  if (direct) return direct;

  if (host.startsWith('::ffff:')) {
    const tail = host.slice(7);
    const dotted = isValidIpv4Tuple(tail);
    if (dotted) return dotted;

    // WHATWG URL canonicalizes ::ffff:127.0.0.1 -> ::ffff:7f00:1
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(tail);
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1], 16);
      const lo = Number.parseInt(hexMatch[2], 16);
      return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
    }
  }

  return null;
}

function isAllowedLocalOrLanHost(rawHostname: string): boolean {
  const host = rawHostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;

  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return true;
  }
  if (host === '::1' || host === '0:0:0:0:0:0:0:1') {
    return true;
  }

  const octets = extractIpv4FromHost(host);
  if (!octets) return false;

  const [a, b] = octets;
  // 127.0.0.0/8 loopback
  if (a === 127) return true;
  // 10.0.0.0/8 RFC1918
  if (a === 10) return true;
  // 192.168.0.0/16 RFC1918
  if (a === 192 && b === 168) return true;
  // 172.16.0.0/12 RFC1918
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 100.64.0.0/10 Tailscale CGNAT
  if (a === 100 && b >= 64 && b <= 127) return true;

  return false;
}

/**
 * Validates that an optional local image endpoint (or returned image URL) uses http/https
 * and targets loopback, `.local`, RFC1918 private LAN, or Tailscale CGNAT (`100.64.0.0/10`).
 */
export function validateLocalEndpointUrl(
  rawUrl: string,
): { ok: true; url: URL } | { ok: false; reason: string } {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) {
    return { ok: false, reason: 'Endpoint URL is required' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'Invalid URL format' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      reason: `Unsupported URL protocol "${parsed.protocol}" (only http: and https: are allowed)`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      reason: 'Endpoint URL must not include embedded credentials',
    };
  }

  if (!isAllowedLocalOrLanHost(parsed.hostname)) {
    return {
      ok: false,
      reason: `Host "${parsed.hostname}" is not a loopback, .local, RFC1918 LAN, or Tailscale address`,
    };
  }

  return { ok: true, url: parsed };
}

function resolveEndpointTarget(baseUrl: URL, expectedSuffix: string): string {
  const target = new URL(baseUrl.toString());
  const cleanPath = target.pathname.replace(/\/+$/, '');
  if (cleanPath.endsWith(expectedSuffix)) {
    target.pathname = cleanPath;
  } else {
    target.pathname = `${cleanPath}${expectedSuffix}`;
  }
  return target.toString();
}

function stripBase64DataPrefix(raw: string): string {
  const trimmed = raw.trim();
  const match = /^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/i.exec(trimmed);
  return match ? match[1] : trimmed;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Generates an image from a local/LAN OpenAI-compatible `/v1/images/generations` or
 * Automatic1111 `/sdapi/v1/txt2img` endpoint, enforcing local/LAN SSRF guardrails.
 */
export async function generateLocalEndpointImage(
  req: LocalImageGenRequest,
): Promise<{ dataUrl: string }> {
  const validation = validateLocalEndpointUrl(req.endpointUrl);
  if (!validation.ok) {
    throw new Error(validation.reason);
  }

  const timeoutMs = req.timeoutMs ?? 30_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    if (req.kind === 'a1111_txt2img') {
      const targetUrl = resolveEndpointTarget(validation.url, '/sdapi/v1/txt2img');
      const res = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: req.prompt,
          ...(req.seed !== undefined ? { seed: req.seed } : {}),
          steps: 16,
          width: 256,
          height: 256,
        }),
        redirect: 'error',
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Local image endpoint returned HTTP ${res.status}`);
      }
      const json = (await res.json()) as { images?: unknown[] };
      const first = Array.isArray(json.images) ? json.images[0] : undefined;
      if (typeof first !== 'string' || !first.trim()) {
        throw new Error('A1111 endpoint returned no images[0] data');
      }
      const b64 = stripBase64DataPrefix(first);
      return { dataUrl: `data:image/png;base64,${b64}` };
    }

    // OpenAI-compatible /v1/images/generations
    const targetUrl = resolveEndpointTarget(validation.url, '/v1/images/generations');
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: req.prompt,
        ...(req.model ? { model: req.model } : {}),
        n: 1,
        size: '256x256',
        response_format: 'b64_json',
      }),
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Local image endpoint returned HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      data?: Array<{ b64_json?: unknown; url?: unknown }>;
    };
    const item = Array.isArray(json.data) ? json.data[0] : undefined;
    if (!item) {
      throw new Error('OpenAI image endpoint returned empty data array');
    }

    if (typeof item.b64_json === 'string' && item.b64_json.trim()) {
      const b64 = stripBase64DataPrefix(item.b64_json);
      return { dataUrl: `data:image/png;base64,${b64}` };
    }

    if (typeof item.url === 'string' && item.url.trim()) {
      const returnedUrl = item.url.trim();
      if (/^data:image\/[a-zA-Z0-9.+-]+;base64,/i.test(returnedUrl)) {
        return { dataUrl: returnedUrl };
      }
      const urlCheck = validateLocalEndpointUrl(returnedUrl);
      if (!urlCheck.ok) {
        throw new Error(`Blocked unsafe returned image URL: ${urlCheck.reason}`);
      }
      const imgRes = await fetch(urlCheck.url.toString(), {
        redirect: 'error',
        signal: controller.signal,
      });
      if (!imgRes.ok) {
        throw new Error(`Failed to fetch generated image (${imgRes.status})`);
      }
      const mime = imgRes.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
      if (!mime.startsWith('image/') || mime === 'image/svg+xml') {
        throw new Error(`Unsupported returned image content-type "${mime || 'missing'}"`);
      }
      const buf = await imgRes.arrayBuffer();
      return { dataUrl: `data:${mime};base64,${arrayBufferToBase64(buf)}` };
    }

    throw new Error('OpenAI image endpoint returned neither b64_json nor url');
  } finally {
    clearTimeout(timer);
  }
}
