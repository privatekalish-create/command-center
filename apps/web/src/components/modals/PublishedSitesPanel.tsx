import { useCallback, useEffect, useState } from 'react';
import type {
  AgentRecord,
  PublishedSiteRecord,
  PublishSiteInput,
} from '@command-center/shared';
import { Check, Copy, ExternalLink, Globe, Plus, RefreshCw, Trash2 } from 'lucide-react';

export interface PublishedSitesPanelProps {
  sites?: PublishedSiteRecord[];
  agents?: AgentRecord[];
  onSitesChange?: (sites: PublishedSiteRecord[]) => void;
  onSitePublished?: (site: PublishedSiteRecord) => void;
  apiBaseUrl?: string;
}

function authHeaders(): Record<string, string> {
  const token = typeof localStorage !== 'undefined' ? localStorage.getItem('cc_auth_token') : null;
  return token ? { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } : { 'Content-Type': 'application/json' };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function PublishedSitesPanel({ sites: controlledSites, agents = [], onSitesChange, onSitePublished, apiBaseUrl = '' }: PublishedSitesPanelProps) {
  const [sites, setSites] = useState<PublishedSiteRecord[]>(controlledSites ?? []);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [showPublishForm, setShowPublishForm] = useState(false);
  const [slug, setSlug] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [html, setHtml] = useState('');
  const [agentId, setAgentId] = useState(agents[0]?.id ?? '');

  const syncSites = useCallback(
    (next: PublishedSiteRecord[]) => {
      setSites(next);
      onSitesChange?.(next);
    },
    [onSitesChange],
  );

  const loadSites = useCallback(async () => {
    if (controlledSites) {
      setSites(controlledSites);
      return;
    }
    try {
      const res = await fetch(`${apiBaseUrl}/api/published-sites`, { headers: authHeaders(), credentials: 'include' });
      if (!res.ok) return;
      const data = (await res.json()) as { sites?: PublishedSiteRecord[] } | PublishedSiteRecord[];
      if (Array.isArray(data)) syncSites(data);
      else if (Array.isArray(data.sites)) syncSites(data.sites);
    } catch {
      // Keep local list if endpoint is unavailable.
    }
  }, [apiBaseUrl, controlledSites, syncSites]);

  useEffect(() => {
    void loadSites();
  }, [loadSites]);

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!slug.trim() || !title.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const input: PublishSiteInput = {
        slug: slug.trim().toLowerCase().replace(/[^a-z0-9-_]+/g, '-'),
        title: title.trim(),
        description: description.trim() || undefined,
        html,
      };
      const res = await fetch(`${apiBaseUrl}/api/published-sites`, {
        method: 'POST',
        headers: authHeaders(),
        credentials: 'include',
        body: JSON.stringify(input),
      });

      let created: PublishedSiteRecord | null = null;
      if (res.ok) {
        const parsed = (await res.json()) as PublishedSiteRecord | { site?: PublishedSiteRecord };
        created = 'site' in parsed && parsed.site ? parsed.site : (parsed as PublishedSiteRecord);
      }
      if (!created) {
        const ts = new Date().toISOString();
        created = {
          id: `site-${Date.now()}`,
          slug: input.slug,
          agentId: agentId || agents[0]?.id || 'local',
          title: input.title,
          description: input.description ?? '',
          entryFile: 'index.html',
          publicAccess: false,
          localUrl: `/sites/${input.slug}/`,
          remoteUrl: null,
          sizeBytes: new Blob([input.html]).size,
          createdAt: ts,
          updatedAt: ts,
        };
      }

      const next = [created, ...sites.filter((s) => s.slug !== created!.slug)];
      syncSites(next);
      onSitePublished?.(created);
      setSlug('');
      setTitle('');
      setDescription('');
      setHtml('');
      setShowPublishForm(false);
      setNotice(`Published site "${created.title}" at ${created.localUrl}.`);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = (site: PublishedSiteRecord) => {
    syncSites(sites.filter((s) => s.id !== site.id));
    setNotice(`Deleted published site "${site.slug}".`);
  };

  const handleCopy = async (url: string, id: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // Clipboard unavailable.
    }
  };

  return (
    <div className="space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Globe className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
          <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            Published Static Sites
          </h3>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void loadSites()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] cursor-pointer"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          >
            <RefreshCw className="w-3 h-3" />
            REFRESH
          </button>
          <button
            type="button"
            onClick={() => setShowPublishForm((prev) => !prev)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
            style={{ backgroundColor: 'var(--accent-bg-strong)', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
          >
            <Plus className="w-3 h-3" />
            QUICK PUBLISH HTML
          </button>
        </div>
      </div>

      {notice && (
        <div
          className="px-3 py-2 border control-radius font-mono-tech text-[10.5px]"
          style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success-muted)', color: 'var(--status-success)' }}
        >
          {notice}
        </div>
      )}

      {showPublishForm && (
        <form
          onSubmit={(e) => void handlePublish(e)}
          className="p-3.5 border control-radius space-y-3"
          style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                SLUG
              </span>
              <input
                type="text"
                required
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="my-landing-page"
                className="w-full px-2.5 py-1.5 border control-radius text-xs"
                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              />
            </label>
            <label className="block space-y-1">
              <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                TITLE
              </span>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Landing Page"
                className="w-full px-2.5 py-1.5 border control-radius text-xs"
                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
              DESCRIPTION
            </span>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional summary"
              className="w-full px-2.5 py-1.5 border control-radius text-xs"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </label>

          <label className="block space-y-1">
            <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
              HTML SOURCE
            </span>
            <textarea
              rows={5}
              required
              value={html}
              onChange={(e) => setHtml(e.target.value)}
              placeholder="<!doctype html><html>...</html>"
              className="w-full px-2.5 py-2 border control-radius font-mono-tech text-[11px]"
              style={{ backgroundColor: 'var(--bg-code)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </label>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowPublishForm(false)}
              className="px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] cursor-pointer"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
            >
              CANCEL
            </button>
            <button
              type="submit"
              disabled={busy || !slug.trim() || !title.trim()}
              className="px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: 'var(--accent-bg-strong)', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
            >
              PUBLISH SITE
            </button>
          </div>
        </form>
      )}

      {sites.length === 0 ? (
        <div
          className="p-6 border control-radius text-center space-y-1"
          style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
        >
          <p className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
            No sites published yet.
          </p>
          <p className="text-[11px]">Use Quick Publish HTML or publish directly from an HTML Card.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {sites.map((site) => {
            const agent = agents.find((a) => a.id === site.agentId);
            const activeUrl = site.remoteUrl || site.localUrl;
            return (
              <div
                key={site.id}
                className="p-3 border control-radius space-y-2"
                style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                        {site.title}
                      </span>
                      <span
                        className="px-1.5 py-0.5 border font-mono-tech text-[9.5px]"
                        style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
                      >
                        /{site.slug}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      <span>agent: {agent?.name ?? site.agentId}</span>
                      <span>size: {formatBytes(site.sizeBytes)}</span>
                      <span>updated: {new Date(site.updatedAt).toLocaleString()}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <a
                      href={activeUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] no-underline"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}
                    >
                      <ExternalLink className="w-3 h-3" />
                      OPEN
                    </a>
                    <button
                      type="button"
                      onClick={() => void handleCopy(activeUrl, site.id)}
                      className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      {copiedId === site.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      {copiedId === site.id ? 'COPIED' : 'COPY URL'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(site)}
                      aria-label={`Delete site ${site.slug}`}
                      className="p-1 border control-radius cursor-pointer"
                      style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 font-mono-tech text-[10px]" style={{ color: 'var(--text-secondary)' }}>
                  <span className="truncate">Local: {site.localUrl}</span>
                  {site.remoteUrl && (
                    <span className="truncate" style={{ color: 'var(--status-success)' }}>
                      LAN/Tunnel: {site.remoteUrl}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
