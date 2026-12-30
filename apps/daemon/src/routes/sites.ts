import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { PublishSiteInputSchema, type PublishedSiteRecord } from '@command-center/shared';

const SITE_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;
const MAX_SITE_BYTES = 10 * 1024 * 1024;

const SITE_HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' data: blob:;",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
};

function mimeForExt(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html; charset=utf-8';
  if (lower.endsWith('.css')) return 'text/css; charset=utf-8';
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 'application/javascript; charset=utf-8';
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.txt')) return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

function normalizeRelAsset(relativeFile: string): string {
  const cleanRel = relativeFile.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleanRel || cleanRel.includes('\0')) {
    return 'index.html';
  }
  if (path.isAbsolute(relativeFile) || /^[a-zA-Z]:/.test(cleanRel) || cleanRel.split('/').includes('..')) {
    throw new Error(`Path traversal rejected: ${relativeFile}`);
  }
  return cleanRel;
}

export class SitesManager {
  private readonly sitesRoot: string;
  private readonly records = new Map<string, PublishedSiteRecord>();

  constructor(
    private readonly dataDir: string,
    private readonly baseUrl = 'http://127.0.0.1:4040',
  ) {
    this.sitesRoot = path.join(dataDir, 'sites');
    fs.mkdirSync(this.sitesRoot, { recursive: true });
  }

  getSitesRootReal(): string {
    return fs.realpathSync(this.sitesRoot);
  }

  validateSlug(slug: string): string {
    const trimmed = (slug ?? '').trim().toLowerCase();
    if (!SITE_SLUG_RE.test(trimmed)) {
      throw new Error(`Invalid site slug: "${slug}" (must match ${SITE_SLUG_RE.source})`);
    }
    return trimmed;
  }

  resolveContainedSiteFile(slug: string, relativeFile: string): string {
    const safeSlug = this.validateSlug(slug);
    const rootReal = fs.realpathSync(this.sitesRoot);
    const rootPrefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;

    const siteDir = path.resolve(rootReal, safeSlug);
    if (!siteDir.startsWith(rootPrefix)) {
      throw new Error(`Site directory escape rejected: ${slug}`);
    }
    if (!fs.existsSync(siteDir)) {
      fs.mkdirSync(siteDir, { recursive: true });
    }
    const siteDirReal = fs.realpathSync(siteDir);
    if (!siteDirReal.startsWith(rootPrefix)) {
      throw new Error('Site symlink escape rejected');
    }

    const cleanRel = normalizeRelAsset(relativeFile);
    const resolved = path.resolve(siteDirReal, cleanRel);
    if (!resolved.startsWith(siteDirReal + path.sep)) {
      throw new Error(`Path traversal outside site rejected: ${relativeFile}`);
    }
    if (!fs.existsSync(resolved)) {
      return resolved;
    }
    const realTarget = fs.realpathSync(resolved);
    if (!realTarget.startsWith(siteDirReal + path.sep)) {
      throw new Error(`Symlink escape outside site rejected: ${relativeFile}`);
    }
    return realTarget;
  }

  publishSite(agentId: string, input: unknown): PublishedSiteRecord {
    const parsed = PublishSiteInputSchema.parse(input);
    const slug = this.validateSlug(parsed.slug);
    const rootReal = fs.realpathSync(this.sitesRoot);
    const rootPrefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
    const siteDir = path.resolve(rootReal, slug);
    if (!siteDir.startsWith(rootPrefix)) {
      throw new Error(`Site directory escape rejected: ${slug}`);
    }
    if (!fs.existsSync(siteDir)) {
      fs.mkdirSync(siteDir, { recursive: true });
    }
    const siteDirReal = fs.realpathSync(siteDir);
    if (!siteDirReal.startsWith(rootPrefix)) {
      throw new Error('Site symlink escape rejected');
    }

    const indexPath = path.resolve(siteDirReal, 'index.html');
    if (!indexPath.startsWith(siteDirReal + path.sep)) {
      throw new Error('Invalid site index path');
    }
    fs.writeFileSync(indexPath, parsed.html, 'utf-8');
    let totalBytes = Buffer.byteLength(parsed.html, 'utf-8');

    if (parsed.assetFiles) {
      for (const [relName, content] of Object.entries(parsed.assetFiles)) {
        const cleanRel = normalizeRelAsset(relName);
        const target = path.resolve(siteDirReal, cleanRel);
        if (!target.startsWith(siteDirReal + path.sep)) {
          throw new Error(`Path traversal outside site rejected: ${relName}`);
        }
        const parentDir = path.dirname(target);
        if (!fs.existsSync(parentDir)) {
          fs.mkdirSync(parentDir, { recursive: true });
        }
        const parentReal = fs.realpathSync(parentDir);
        if (!parentReal.startsWith(siteDirReal + path.sep) && parentReal !== siteDirReal) {
          throw new Error('Asset symlink escape rejected');
        }
        fs.writeFileSync(target, content, 'utf-8');
        totalBytes += Buffer.byteLength(content, 'utf-8');
        if (totalBytes > MAX_SITE_BYTES) {
          throw new Error(`Site exceeds ${MAX_SITE_BYTES} byte limit`);
        }
      }
    }

    const existing = this.records.get(slug);
    const now = new Date().toISOString();
    const record: PublishedSiteRecord = {
      id: existing?.id ?? `site-${crypto.randomUUID().slice(0, 12)}`,
      slug,
      agentId,
      title: parsed.title,
      description: parsed.description ?? '',
      entryFile: 'index.html',
      publicAccess: existing?.publicAccess ?? false,
      localUrl: `${this.baseUrl}/sites/${slug}/`,
      remoteUrl: existing?.remoteUrl ?? null,
      sizeBytes: totalBytes,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.records.set(slug, record);
    return record;
  }

  listSites(): PublishedSiteRecord[] {
    return Array.from(this.records.values());
  }

  getSite(slug: string): PublishedSiteRecord | null {
    return this.records.get(slug) ?? null;
  }

  deleteSite(slug: string): boolean {
    const safeSlug = this.validateSlug(slug);
    this.records.delete(safeSlug);
    const rootReal = fs.realpathSync(this.sitesRoot);
    const rootPrefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
    const siteDir = path.resolve(rootReal, safeSlug);
    if (!siteDir.startsWith(rootPrefix)) return false;
    if (fs.existsSync(siteDir)) {
      const siteDirReal = fs.realpathSync(siteDir);
      if (!siteDirReal.startsWith(rootPrefix)) return false;
      fs.rmSync(siteDirReal, { recursive: true, force: true });
    }
    return true;
  }

  resolveRequestFile(slug: string, wildcardPath?: string): string {
    const safeSlug = this.validateSlug(slug);
    const rel = wildcardPath && wildcardPath.trim() ? wildcardPath : 'index.html';
    return this.resolveContainedSiteFile(safeSlug, rel);
  }
}

export function registerSiteRoutes(app: FastifyInstance, sites: SitesManager): void {
  const sendFile = (
    reply: {
      code: (n: number) => unknown;
      header: (k: string, v: string) => unknown;
      send: (b: unknown) => unknown;
    },
    filePath: string,
    fallbackHtml: string,
  ) => {
    for (const [k, v] of Object.entries(SITE_HEADERS)) {
      reply.header(k, v);
    }
    const rootReal = sites.getSitesRootReal();
    const rootPrefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(rootPrefix)) {
      reply.code(403);
      reply.header('Content-Type', 'text/plain; charset=utf-8');
      return reply.send('Forbidden');
    }
    if (!fs.existsSync(resolved)) {
      reply.code(404);
      reply.header('Content-Type', 'text/html; charset=utf-8');
      return reply.send(fallbackHtml);
    }
    const realFile = fs.realpathSync(resolved);
    if (!realFile.startsWith(rootPrefix) || !fs.statSync(realFile).isFile()) {
      reply.code(404);
      reply.header('Content-Type', 'text/html; charset=utf-8');
      return reply.send(fallbackHtml);
    }
    reply.header('Content-Type', mimeForExt(realFile));
    return reply.send(fs.readFileSync(realFile));
  };

  app.get<{ Params: { slug: string } }>('/sites/:slug', async (req, reply) => {
    try {
      const safeSlug = sites.validateSlug(req.params.slug);
      return reply.redirect(`/sites/${safeSlug}/`, 302);
    } catch {
      reply.code(404);
      return reply.send('Site not found');
    }
  });

  app.get<{ Params: { slug: string } }>('/sites/:slug/', async (req, reply) => {
    try {
      const filePath = sites.resolveRequestFile(req.params.slug, 'index.html');
      return sendFile(reply, filePath, 'Site not published');
    } catch {
      reply.code(404);
      return reply.send('Site not found');
    }
  });

  app.get<{ Params: { slug: string; '*': string } }>('/sites/:slug/*', async (req, reply) => {
    try {
      const filePath = sites.resolveRequestFile(req.params.slug, req.params['*']);
      return sendFile(reply, filePath, 'Asset not found');
    } catch {
      reply.code(404);
      return reply.send('Site not found');
    }
  });
}
