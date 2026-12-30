import crypto from 'node:crypto';
import {
  AgentComposioPolicySchema,
  type AgentComposioPolicy,
  type AgentRecord,
  type ComposioBrowserAuthSession,
  type ComposioConnectedAccountRecord,
  type ComposioCatalogItem,
  type ComposioCatalogResponse,
  type ComposioConnectLinkResult,
  type ComposioSessionResult,
  type ComposioSettings,
  type ComposioStatusSnapshot,
  type ComposioToolkitRecord,
  type ComposioToolRecord,
  type HealthStatus,
} from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';
import { classifyProviderHttpError } from '../providers/providerCatalog.js';
import type { EventBus } from '../runtime/eventBus.js';
import { classifyToolRisk } from '../safety/riskClassifier.js';
import type { SecretRedactor } from '../vault/secretRedactor.js';
import type { VaultService } from '../vault/vaultService.js';

export const COMPOSIO_VAULT_HANDLE = 'connector-composio';
export const COMPOSIO_DOMAIN_SCOPE = 'backend.composio.dev';

function normalizeSlugList(items: string[] | undefined): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const clean = String(raw ?? '').trim().toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function extractArray(body: unknown): Record<string, unknown>[] {
  if (Array.isArray(body)) {
    return body.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
  }
  if (body && typeof body === 'object') {
    const rec = body as Record<string, unknown>;
    for (const key of ['items', 'data', 'results', 'toolkits', 'tools']) {
      if (Array.isArray(rec[key])) {
        return (rec[key] as unknown[]).filter(
          (item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'),
        );
      }
    }
  }
  return [];
}

export class ComposioService {
  private healthStatus: HealthStatus = 'not_configured';
  private healthDetail: string | null = null;
  private lastLatencyMs: number | null = null;
  private cachedTools = new Map<string, ComposioToolRecord>();
  private cachedAccounts: ComposioConnectedAccountRecord[] = [];
  private activeAuthSession: ComposioBrowserAuthSession | null = null;
  private authPollBaseUrl: string | null = null;
  private authSessionVerifier: string | null = null;
  private authPollTimer: ReturnType<typeof setInterval> | null = null;
  private authPollInFlight = false;

  constructor(
    private readonly store: CommandCenterStore,
    private readonly vault: VaultService,
    private readonly redactor: SecretRedactor,
    private readonly eventBus: EventBus,
  ) {}

  getSettings(): ComposioSettings {
    return this.store.getGlobalSettings().composio;
  }

  private resolveApiKey(): string {
    const settings = this.getSettings();
    if (settings.vaultKeyHandle) {
      const secret = this.vault.resolveInternalSecret(settings.vaultKeyHandle);
      if (secret) return secret;
    }
    const fallbackHandle = this.vault.hasEntry(COMPOSIO_VAULT_HANDLE) ? COMPOSIO_VAULT_HANDLE : '';
    if (fallbackHandle) {
      const secret = this.vault.resolveInternalSecret(fallbackHandle);
      if (secret) return secret;
    }
    if (process.env.COMPOSIO_API_KEY?.trim()) {
      return process.env.COMPOSIO_API_KEY.trim();
    }
    return '';
  }

  private getBaseUrl(): string {
    return (this.getSettings().baseUrl || 'https://backend.composio.dev/api/v3').replace(/\/+$/, '');
  }

  private getV31BaseUrl(): string {
    const base = this.getBaseUrl();
    if (base.endsWith('/api/v3')) {
      return `${base.slice(0, -'/api/v3'.length)}/api/v3.1`;
    }
    return base;
  }

  private scrub(text: string): string {
    return this.redactor.redact(text);
  }

  getVaultHeaderName(): 'x-api-key' | 'x-user-api-key' {
    return this.resolveApiKey().startsWith('uak_') ? 'x-user-api-key' : 'x-api-key';
  }

  getVaultExtraHeaders(): Record<string, string> {
    if (!this.resolveApiKey().startsWith('uak_')) return {};
    const settings = this.getSettings();
    return {
      ...(settings.orgId?.trim() ? { 'x-org-id': settings.orgId.trim() } : {}),
      ...(settings.projectId?.trim() ? { 'x-project-id': settings.projectId.trim() } : {}),
    };
  }

  private buildHeaders(apiKey: string, includeJson = false): Record<string, string> {
    const isUserKey = apiKey.startsWith('uak_');
    const settings = this.getSettings();
    return {
      [isUserKey ? 'x-user-api-key' : 'x-api-key']: apiKey,
      ...(isUserKey && settings.orgId?.trim() ? { 'x-org-id': settings.orgId.trim() } : {}),
      ...(isUserKey && settings.projectId?.trim() ? { 'x-project-id': settings.projectId.trim() } : {}),
      ...(includeJson ? { 'Content-Type': 'application/json' } : {}),
    };
  }

  private async resolveUserKeyScope(apiKey: string): Promise<{
    orgId: string;
    projectId: string;
    email: string | null;
  }> {
    let orgId = '';
    let projectId = '';
    let email: string | null = null;
    const v31 = this.getV31BaseUrl();
    const primary = this.getBaseUrl();
    const candidateBases = v31 !== primary ? [v31, primary] : [primary];

    try {
      for (let i = 0; i < candidateBases.length; i++) {
        const res = await fetch(`${candidateBases[i]}/auth/session/info`, {
          method: 'GET',
          headers: { 'x-user-api-key': apiKey },
          signal: AbortSignal.timeout(8_000),
        });
        if (res.status === 404 && i < candidateBases.length - 1) continue;
        if (!res.ok) break;
        const info = (await res.json()) as Record<string, unknown>;
        const project =
          info.project && typeof info.project === 'object'
            ? (info.project as Record<string, unknown>)
            : null;
        const org =
          project?.org && typeof project.org === 'object'
            ? (project.org as Record<string, unknown>)
            : null;
        const member =
          info.org_member && typeof info.org_member === 'object'
            ? (info.org_member as Record<string, unknown>)
            : null;
        orgId = String(org?.id ?? project?.org_id ?? '').trim();
        projectId = String(project?.nano_id ?? project?.id ?? '').trim();
        if (typeof member?.email === 'string' && member.email.trim()) {
          email = member.email.trim();
        }
        break;
      }

      if (!orgId) {
        const orgRes = await fetch(`${v31}/org/list?limit=1`, {
          method: 'GET',
          headers: { 'x-user-api-key': apiKey },
          signal: AbortSignal.timeout(8_000),
        });
        if (orgRes.ok) {
          const orgBody = (await orgRes.json()) as Record<string, unknown>;
          const orgs = Array.isArray(orgBody.organizations) ? orgBody.organizations : [];
          const first = orgs[0] as Record<string, unknown> | undefined;
          if (first && typeof first.id === 'string') orgId = first.id.trim();
        }
      }

      if (orgId && !projectId) {
        const projRes = await fetch(`${v31}/org/consumer/project/resolve`, {
          method: 'POST',
          headers: { 'x-user-api-key': apiKey, 'x-org-id': orgId },
          signal: AbortSignal.timeout(8_000),
        });
        if (projRes.ok) {
          const projBody = (await projRes.json()) as Record<string, unknown>;
          projectId = String(projBody.project_nano_id ?? projBody.project_id ?? '').trim();
        }
      }
    } catch {
      // Best-effort lookup — never break custom/mock backends
    }

    return { orgId, projectId, email };
  }

  private clearAuthPoll(): void {
    if (this.authPollTimer) {
      clearInterval(this.authPollTimer);
      this.authPollTimer = null;
    }
    this.authPollBaseUrl = null;
    this.authSessionVerifier = null;
    this.authPollInFlight = false;
  }

  dispose(): void {
    this.clearAuthPoll();
  }

  getBrowserAuthSession(): ComposioBrowserAuthSession | null {
    if (
      this.activeAuthSession &&
      this.activeAuthSession.status === 'pending' &&
      Date.now() > Date.parse(this.activeAuthSession.expiresAt)
    ) {
      this.activeAuthSession = {
        ...this.activeAuthSession,
        status: 'expired',
        error: 'Browser login session expired. Start a new login to try again.',
      };
      this.clearAuthPoll();
    }
    return this.activeAuthSession ? { ...this.activeAuthSession } : null;
  }

  cancelBrowserAuth(): ComposioBrowserAuthSession | null {
    this.clearAuthPoll();
    if (this.activeAuthSession && this.activeAuthSession.status === 'pending') {
      this.activeAuthSession = {
        ...this.activeAuthSession,
        status: 'cancelled',
        error: null,
      };
    }
    return this.activeAuthSession ? { ...this.activeAuthSession } : null;
  }

  async startBrowserAuth(opts?: {
    scope?: 'project' | 'user';
    pollIntervalMs?: number;
  }): Promise<ComposioBrowserAuthSession> {
    this.clearAuthPoll();
    const scope: 'project' | 'user' = opts?.scope === 'project' ? 'project' : 'user';
    const primaryBase = this.getBaseUrl();
    const v31Base = this.getV31BaseUrl();
    const candidateBases = v31Base !== primaryBase ? [v31Base, primaryBase] : [primaryBase];

    // Official Composio CLI login binds each session to an RFC 7636 S256 PKCE verifier.
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

    let usedBase = v31Base;
    let payload: Record<string, unknown> | null = null;
    let lastError: Error | null = null;

    for (let i = 0; i < candidateBases.length; i++) {
      const base = candidateBases[i];
      const res = await fetch(`${base}/cli/create-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope,
          source: 'Command Center',
          code_challenge: challenge,
          code_challenge_method: 'S256',
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 404 && i < candidateBases.length - 1) {
        continue;
      }
      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        const classified = classifyProviderHttpError(res.status, this.scrub(bodyText), res.headers.get('retry-after'));
        lastError = new Error(`Failed to start Composio browser login: ${classified.message}`);
        break;
      }
      usedBase = base;
      payload = (await res.json()) as Record<string, unknown>;
      break;
    }

    if (!payload) {
      throw lastError ?? new Error('Failed to start Composio browser login session.');
    }

    const id = String(payload.id ?? payload.session_id ?? '').trim();
    const code = String(payload.code ?? payload.cli_code ?? payload.user_code ?? '').trim();
    if (!id || !code) {
      throw new Error('Composio did not return a valid browser login session ID and code.');
    }
    const rawExpires = payload.expiresAt ?? payload.expires_at;
    const expiresAt =
      typeof rawExpires === 'string' && !Number.isNaN(Date.parse(rawExpires))
        ? rawExpires
        : new Date(Date.now() + 10 * 60_000).toISOString();
    // Official Composio dashboard URL passes the session UUID (`id`) as `?cliKey=`, not the 6-char confirmation code.
    const verificationUrl =
      typeof payload.verification_url === 'string' && payload.verification_url.trim()
        ? payload.verification_url.trim()
        : typeof payload.verificationUrl === 'string' && payload.verificationUrl.trim()
          ? payload.verificationUrl.trim()
          : typeof payload.url === 'string' && payload.url.trim()
            ? payload.url.trim()
            : `https://dashboard.composio.dev/?cliKey=${encodeURIComponent(id)}`;

    this.activeAuthSession = {
      id,
      code,
      verificationUrl,
      scope,
      status: 'pending',
      accountEmail: null,
      error: null,
      expiresAt,
      createdAt: new Date().toISOString(),
    };
    this.authPollBaseUrl = usedBase;
    this.authSessionVerifier = verifier;
    const intervalMs = Math.max(50, opts?.pollIntervalMs ?? 2_000);
    this.authPollTimer = setInterval(() => {
      void this.pollBrowserAuthOnce();
    }, intervalMs);
    this.authPollTimer.unref?.();

    return { ...this.activeAuthSession };
  }

  private async pollBrowserAuthOnce(): Promise<void> {
    const current = this.activeAuthSession;
    const pollBase = this.authPollBaseUrl;
    if (!current || current.status !== 'pending' || !pollBase || this.authPollInFlight) {
      return;
    }
    if (Date.now() > Date.parse(current.expiresAt)) {
      this.activeAuthSession = {
        ...current,
        status: 'expired',
        error: 'Browser login session expired. Start a new login to try again.',
      };
      this.clearAuthPoll();
      return;
    }

    this.authPollInFlight = true;
    try {
      const res = await fetch(`${pollBase}/cli/get-session?id=${encodeURIComponent(current.id)}`, {
        method: 'GET',
        headers: this.authSessionVerifier
          ? { 'x-cli-session-secret': this.authSessionVerifier }
          : undefined,
        signal: AbortSignal.timeout(8_000),
      });
      if (!this.activeAuthSession || this.activeAuthSession.id !== current.id || this.activeAuthSession.status !== 'pending') {
        return;
      }
      if (!res.ok) {
        if (res.status === 401) {
          this.activeAuthSession = {
            ...current,
            status: 'failed',
            error: 'Composio rejected the browser login session proof. Start a new login.',
          };
          this.clearAuthPoll();
        } else if (res.status === 409) {
          this.activeAuthSession = {
            ...current,
            status: 'failed',
            error: 'This login session was already used or conflicted with another account. Start a new login.',
          };
          this.clearAuthPoll();
        } else if (res.status === 404 || res.status === 410) {
          this.activeAuthSession = {
            ...current,
            status: 'expired',
            error: 'Browser login session expired or was not found.',
          };
          this.clearAuthPoll();
        }
        return;
      }

      const body = (await res.json()) as Record<string, unknown>;
      if (!this.activeAuthSession || this.activeAuthSession.id !== current.id || this.activeAuthSession.status !== 'pending') {
        return;
      }
      const status = String(body.status ?? '').trim().toLowerCase();
      if (status === 'expired') {
        this.activeAuthSession = {
          ...current,
          status: 'expired',
          error: 'Browser login session expired. Start a new login to try again.',
        };
        this.clearAuthPoll();
        return;
      }
      if (status === 'failed' || status === 'cancelled' || status === 'canceled') {
        this.activeAuthSession = {
          ...current,
          status: status === 'failed' ? 'failed' : 'cancelled',
          error: typeof body.error === 'string' ? this.scrub(body.error) : null,
        };
        this.clearAuthPoll();
        return;
      }
      if (status !== 'linked' && status !== 'completed' && status !== 'active' && status !== 'success') {
        return;
      }

      const accountObj =
        body.account && typeof body.account === 'object'
          ? (body.account as Record<string, unknown>)
          : null;
      const accountEmail =
        typeof accountObj?.email === 'string' && accountObj.email.trim()
          ? accountObj.email.trim()
          : typeof body.email === 'string' && body.email.trim()
            ? body.email.trim()
            : null;
      const candidates = [
        body.api_key,
        body.apiKey,
        body.key,
        accountObj?.api_key,
        accountObj?.apiKey,
        body.cliKey,
      ];
      // Never mistake the short 6-character pairing code for a provisioned API key.
      const apiKey =
        candidates
          .map((c) => (typeof c === 'string' ? c.trim() : ''))
          .find((c) => c.length > 10 && c.toLowerCase() !== current.code.toLowerCase()) ?? '';

      if (!apiKey) {
        this.activeAuthSession = {
          ...current,
          status: 'failed',
          accountEmail,
          error: 'Composio session was linked, but no API key was returned.',
        };
        this.clearAuthPoll();
        return;
      }

      this.clearAuthPoll();
      try {
        await this.saveApiKey(apiKey);
        this.activeAuthSession = {
          ...current,
          status: 'linked',
          accountEmail,
          error: null,
        };
      } catch (err) {
        this.activeAuthSession = {
          ...current,
          status: 'failed',
          accountEmail,
          error: this.scrub(err instanceof Error ? err.message : String(err)).slice(0, 300),
        };
      }
    } catch {
      // Transient network error — keep polling until expiry or cancel
    } finally {
      this.authPollInFlight = false;
    }
  }

  private async requestJson<T = unknown>(
    apiPath: string,
    opts?: {
      method?: 'GET' | 'POST' | 'DELETE';
      body?: Record<string, unknown>;
      signal?: AbortSignal;
      timeoutMs?: number;
    },
  ): Promise<T> {
    const apiKey = this.resolveApiKey();
    if (!apiKey) {
      throw new Error('Composio API key is not configured. Add it in Connectors & MCP Hub > Composio.');
    }

    const url = `${this.getBaseUrl()}${apiPath}`;
    const method = opts?.method ?? 'GET';
    const timeoutSignal = AbortSignal.timeout(opts?.timeoutMs ?? 20_000);
    const signal = opts?.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;

    const res = await fetch(url, {
      method,
      headers: this.buildHeaders(apiKey, method === 'POST'),
      body: opts?.body ? JSON.stringify(opts.body) : undefined,
      signal,
    });

    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      const classified = classifyProviderHttpError(res.status, this.scrub(bodyText), res.headers.get('retry-after'));
      const err = new Error(classified.message) as Error & { statusCode?: number; code?: string };
      err.statusCode = res.status;
      err.code = classified.code;
      throw err;
    }

    if (res.status === 204) {
      return {} as T;
    }
    const text = await res.text();
    if (!text.trim()) return {} as T;
    return JSON.parse(text) as T;
  }

  getCachedStatus(): ComposioStatusSnapshot {
    const settings = this.getSettings();
    const hasVaultApiKey = Boolean(settings.vaultKeyHandle && this.vault.hasEntry(settings.vaultKeyHandle));
    const configured = Boolean(this.resolveApiKey());
    const effectiveHealth: HealthStatus = !configured ? 'not_configured' : this.healthStatus;
    return {
      enabled: settings.enabled,
      configured,
      hasVaultApiKey,
      vaultKeyHandle: settings.vaultKeyHandle || null,
      baseUrl: this.getBaseUrl(),
      userId: settings.userId || 'command-center-owner',
      orgId: settings.orgId || null,
      projectId: settings.projectId || null,
      enabledToolkits: settings.enabledToolkits,
      defaultAgentAccess: settings.defaultAgentAccess,
      healthStatus: effectiveHealth,
      healthDetail: !configured ? 'No Composio API key configured.' : this.healthDetail,
      lastLatencyMs: this.lastLatencyMs,
      connectedAccounts: this.cachedAccounts,
      connectedAccountCount: this.cachedAccounts.filter((a) => a.status.toUpperCase() === 'ACTIVE').length,
    };
  }

  async getStatus(opts?: { refreshAccounts?: boolean }): Promise<ComposioStatusSnapshot> {
    if (opts?.refreshAccounts && this.resolveApiKey()) {
      try {
        await this.listConnectedAccounts();
      } catch {
        // leave cached accounts
      }
    }
    return this.getCachedStatus();
  }

  async saveApiKey(apiKey: string): Promise<ComposioStatusSnapshot> {
    const trimmed = apiKey.trim();
    if (!trimmed) {
      throw new Error('Composio API key cannot be empty.');
    }
    this.vault.upsertProviderApiKey(
      COMPOSIO_VAULT_HANDLE,
      'Composio API Key',
      COMPOSIO_DOMAIN_SCOPE,
      trimmed,
    );
    let orgId = '';
    let projectId = '';
    if (trimmed.startsWith('uak_')) {
      const resolved = await this.resolveUserKeyScope(trimmed);
      orgId = resolved.orgId;
      projectId = resolved.projectId;
    }
    const current = this.getSettings();
    const next = this.store.patchGlobalSettings({
      composio: {
        ...current,
        orgId,
        projectId,
        vaultKeyHandle: COMPOSIO_VAULT_HANDLE,
        enabled: true,
      },
    });
    this.eventBus.emitEvent({ type: 'settings_updated', data: next });
    return this.testConnection();
  }

  updateConfig(patch: Partial<ComposioSettings>): ComposioStatusSnapshot {
    const current = this.getSettings();
    const nextComposio: Partial<ComposioSettings> = {
      ...current,
      ...(patch.enabled !== undefined ? { enabled: Boolean(patch.enabled) } : {}),
      ...(patch.baseUrl !== undefined && patch.baseUrl.trim()
        ? { baseUrl: patch.baseUrl.trim().replace(/\/+$/, '') }
        : {}),
      ...(patch.userId !== undefined && patch.userId.trim()
        ? { userId: patch.userId.trim() }
        : {}),
      ...(patch.enabledToolkits !== undefined
        ? { enabledToolkits: normalizeSlugList(patch.enabledToolkits) }
        : {}),
      ...(patch.defaultAgentAccess !== undefined
        ? { defaultAgentAccess: patch.defaultAgentAccess }
        : {}),
      // Always preserve vaultKeyHandle through config updates
      vaultKeyHandle: current.vaultKeyHandle,
    };
    const updated = this.store.patchGlobalSettings({ composio: nextComposio });
    this.eventBus.emitEvent({ type: 'settings_updated', data: updated });
    return this.getCachedStatus();
  }

  disconnect(): ComposioStatusSnapshot {
    this.cancelBrowserAuth();
    const current = this.getSettings();
    const handle = current.vaultKeyHandle || COMPOSIO_VAULT_HANDLE;
    if (this.vault.hasEntry(handle)) {
      this.vault.deleteEntry(handle);
    }
    this.healthStatus = 'not_configured';
    this.healthDetail = 'Disconnected by user.';
    this.lastLatencyMs = null;
    this.cachedAccounts = [];
    this.cachedTools.clear();
    const updated = this.store.patchGlobalSettings({
      composio: {
        ...current,
        orgId: '',
        projectId: '',
        vaultKeyHandle: '',
        enabled: false,
      },
    });
    this.eventBus.emitEvent({ type: 'settings_updated', data: updated });
    return this.getCachedStatus();
  }

  async testConnection(): Promise<ComposioStatusSnapshot> {
    const startedAt = Date.now();
    const apiKey = this.resolveApiKey();
    if (!apiKey) {
      this.healthStatus = 'not_configured';
      this.healthDetail = 'No Composio API key configured.';
      this.lastLatencyMs = null;
      return this.getCachedStatus();
    }

    try {
      const currentSettings = this.getSettings();
      if (apiKey.startsWith('uak_') && (!currentSettings.orgId?.trim() || !currentSettings.projectId?.trim())) {
        const resolved = await this.resolveUserKeyScope(apiKey);
        if (resolved.orgId || resolved.projectId) {
          const updated = this.store.patchGlobalSettings({
            composio: {
              ...currentSettings,
              ...(resolved.orgId ? { orgId: resolved.orgId } : {}),
              ...(resolved.projectId ? { projectId: resolved.projectId } : {}),
            },
          });
          this.eventBus.emitEvent({ type: 'settings_updated', data: updated });
        }
      }
      await this.requestJson('/toolkits?limit=1', { timeoutMs: 5_000 });
      this.lastLatencyMs = Date.now() - startedAt;
      this.healthStatus = 'healthy';
      try {
        await this.listConnectedAccounts();
      } catch {
        // best-effort account list refresh
      }
      const activeCount = this.cachedAccounts.filter((a) => a.status.toUpperCase() === 'ACTIVE').length;
      this.healthDetail = `Connected (${activeCount} active account${activeCount === 1 ? '' : 's'})`;
    } catch (err) {
      this.lastLatencyMs = Date.now() - startedAt;
      const code = (err as { code?: string }).code;
      this.healthStatus =
        code === 'auth_expired' ? 'auth_expired' : code === 'rate_limited' ? 'rate_limited' : 'offline';
      this.healthDetail = this.scrub(err instanceof Error ? err.message : String(err)).slice(0, 300);
    }
    return this.getCachedStatus();
  }

  async listToolkits(opts?: {
    search?: string;
    category?: string;
    limit?: number;
  }): Promise<ComposioToolkitRecord[]> {
    const qs = new URLSearchParams();
    if (opts?.search?.trim()) qs.set('search', opts.search.trim());
    if (opts?.category?.trim()) qs.set('category', opts.category.trim());
    qs.set('limit', String(Math.max(1, Math.min(200, opts?.limit ?? 50))));
    const body = await this.requestJson(`/toolkits?${qs.toString()}`);
    return extractArray(body)
      .map((item): ComposioToolkitRecord | null => {
        const slug = String(item.slug ?? item.key ?? '').trim().toLowerCase();
        if (!slug) return null;
        const meta = item.meta && typeof item.meta === 'object' ? (item.meta as Record<string, unknown>) : null;
        const rawCats = Array.isArray(item.categories)
          ? item.categories
          : Array.isArray(meta?.categories)
            ? (meta.categories as unknown[])
            : [];
        const categories = rawCats
          .map((c) => (typeof c === 'string' ? c : (c as { name?: string; slug?: string })?.name ?? (c as { slug?: string })?.slug ?? ''))
          .filter(Boolean);
        const rawSchemes = Array.isArray(item.auth_schemes)
          ? item.auth_schemes
          : Array.isArray(item.authSchemes)
            ? item.authSchemes
            : [];
        const authSchemes = rawSchemes.map(String).filter(Boolean);
        return {
          slug,
          name: String(item.name ?? slug),
          description: String(item.description ?? meta?.description ?? '').slice(0, 260),
          logo: typeof item.logo === 'string' ? item.logo : typeof meta?.logo === 'string' ? meta.logo : null,
          categories,
          authSchemes,
          noAuth: Boolean(item.no_auth ?? item.noAuth ?? false),
        };
      })
      .filter((t): t is ComposioToolkitRecord => t !== null);
  }

  async listConnectedAccounts(opts?: {
    userId?: string;
    toolkitSlug?: string;
  }): Promise<ComposioConnectedAccountRecord[]> {
    const settings = this.getSettings();
    const userId = opts?.userId?.trim() || settings.userId || 'command-center-owner';
    const qs = new URLSearchParams();
    qs.set('user_ids', userId);
    if (opts?.toolkitSlug?.trim()) {
      qs.set('toolkit_slugs', opts.toolkitSlug.trim().toLowerCase());
    }
    const body = await this.requestJson(`/connected_accounts?${qs.toString()}`);
    const parsed = extractArray(body)
      .map((item): ComposioConnectedAccountRecord | null => {
        const id = String(item.id ?? item.nanoid ?? '').trim();
        if (!id) return null;
        const tk = item.toolkit && typeof item.toolkit === 'object' ? (item.toolkit as Record<string, unknown>) : null;
        const ac =
          item.auth_config && typeof item.auth_config === 'object'
            ? (item.auth_config as Record<string, unknown>)
            : null;
        const toolkitSlug = String(tk?.slug ?? item.toolkit_slug ?? item.appName ?? '').trim().toLowerCase();
        return {
          id,
          toolkitSlug,
          status: String(item.status ?? 'UNKNOWN').toUpperCase(),
          authConfigId: typeof ac?.id === 'string' ? ac.id : typeof item.auth_config_id === 'string' ? item.auth_config_id : null,
          createdAt: typeof item.created_at === 'string' ? item.created_at : typeof item.createdAt === 'string' ? item.createdAt : null,
          updatedAt: typeof item.updated_at === 'string' ? item.updated_at : typeof item.updatedAt === 'string' ? item.updatedAt : null,
        };
      })
      .filter((a): a is ComposioConnectedAccountRecord => a !== null);

    if (!opts?.toolkitSlug) {
      this.cachedAccounts = parsed;
    }
    return parsed;
  }

  async initiateConnection(
    toolkitSlug: string,
    opts?: { callbackUrl?: string; authConfigId?: string; userId?: string },
  ): Promise<ComposioConnectLinkResult> {
    const slug = toolkitSlug.trim().toLowerCase();
    if (!slug) throw new Error('toolkitSlug is required.');
    const userId = opts?.userId?.trim() || this.getSettings().userId || 'command-center-owner';

    let authConfigId = opts?.authConfigId?.trim() || '';
    if (!authConfigId) {
      const existingBody = await this.requestJson(`/auth_configs?toolkit_slug=${encodeURIComponent(slug)}`);
      const existingItems = extractArray(existingBody);
      const activeCfg = existingItems.find((item) => {
        const status = String(item.status ?? 'ENABLED').toUpperCase();
        return status !== 'DISABLED' && status !== 'DELETED';
      });
      if (activeCfg && typeof activeCfg.id === 'string' && activeCfg.id.trim()) {
        authConfigId = activeCfg.id.trim();
      }
    }

    if (!authConfigId) {
      const createdCfg = await this.requestJson<Record<string, unknown>>('/auth_configs', {
        method: 'POST',
        body: {
          toolkit: { slug },
          auth_config: {
            type: 'use_composio_managed_auth',
            name: `${slug} (Command Center)`,
          },
        },
      });
      const nested =
        createdCfg.auth_config && typeof createdCfg.auth_config === 'object'
          ? (createdCfg.auth_config as Record<string, unknown>)
          : null;
      authConfigId = String(nested?.id ?? createdCfg.id ?? '').trim();
      if (!authConfigId) {
        throw new Error(`Failed to create Composio auth config for toolkit "${slug}".`);
      }
    }

    const linkBody = await this.requestJson<Record<string, unknown>>('/connected_accounts/link', {
      method: 'POST',
      body: {
        auth_config_id: authConfigId,
        user_id: userId,
        ...(opts?.callbackUrl?.trim() ? { callback_url: opts.callbackUrl.trim() } : {}),
      },
    });
    const redirectUrl = String(linkBody.redirect_url ?? linkBody.redirectUrl ?? linkBody.url ?? '').trim();
    if (!redirectUrl) {
      throw new Error(`Composio did not return a redirect URL for toolkit "${slug}".`);
    }
    const connectedAccountId =
      typeof linkBody.connected_account_id === 'string'
        ? linkBody.connected_account_id
        : typeof linkBody.id === 'string'
          ? linkBody.id
          : null;

    // Auto-add toolkit to enabledToolkits when initiating a connection
    const current = this.getSettings();
    if (!current.enabledToolkits.includes(slug)) {
      this.updateConfig({ enabledToolkits: [...current.enabledToolkits, slug] });
    }

    return {
      toolkitSlug: slug,
      authConfigId,
      connectedAccountId,
      redirectUrl,
    };
  }

  async deleteConnectedAccount(connectedAccountId: string): Promise<void> {
    const id = connectedAccountId.trim();
    if (!id) throw new Error('connectedAccountId is required.');
    await this.requestJson(`/connected_accounts/${encodeURIComponent(id)}`, { method: 'DELETE' });
    this.cachedAccounts = this.cachedAccounts.filter((a) => a.id !== id);
  }

  async searchTools(opts: {
    toolkitSlug?: string;
    query?: string;
    limit?: number;
  }): Promise<ComposioToolRecord[]> {
    const qs = new URLSearchParams();
    if (opts.toolkitSlug?.trim()) qs.set('toolkit_slug', opts.toolkitSlug.trim().toLowerCase());
    if (opts.query?.trim()) qs.set('search', opts.query.trim());
    qs.set('toolkit_versions', 'latest');
    qs.set('limit', String(Math.max(1, Math.min(50, opts.limit ?? 20))));
    const body = await this.requestJson(`/tools?${qs.toString()}`);

    const parsed = extractArray(body)
      .map((item): ComposioToolRecord | null => {
        const slug = String(item.slug ?? item.tool_slug ?? item.name ?? '').trim();
        if (!slug) return null;
        const tk = item.toolkit && typeof item.toolkit === 'object' ? (item.toolkit as Record<string, unknown>) : null;
        const toolkitSlug = String(
          tk?.slug ?? item.toolkit_slug ?? opts.toolkitSlug ?? slug.split('_')[0] ?? '',
        )
          .trim()
          .toLowerCase();
        const description = String(item.description ?? '').trim();
        const rawSchema =
          (item.input_parameters as Record<string, unknown> | undefined) ??
          (item.input_schema as Record<string, unknown> | undefined) ??
          (item.parameters as Record<string, unknown> | undefined) ?? { type: 'object', properties: {} };
        const record: ComposioToolRecord = {
          slug,
          toolkitSlug,
          name: String(item.name ?? slug),
          description,
          inputSchema: rawSchema,
          inferredRiskTier: classifyToolRisk(slug, description),
        };
        this.cachedTools.set(slug.toLowerCase(), record);
        return record;
      })
      .filter((t): t is ComposioToolRecord => t !== null);
    return parsed;
  }

  async executeTool(params: {
    toolSlug: string;
    arguments: Record<string, unknown>;
    connectedAccountId?: string;
    userId?: string;
    signal?: AbortSignal;
  }): Promise<{ ok: boolean; data: unknown; error?: string }> {
    const slug = params.toolSlug.trim();
    if (!slug) throw new Error('toolSlug is required.');
    const userId = params.userId?.trim() || this.getSettings().userId || 'command-center-owner';

    try {
      const result = await this.requestJson<Record<string, unknown>>(
        `/tools/execute/${encodeURIComponent(slug)}`,
        {
          method: 'POST',
          body: {
            user_id: userId,
            arguments: params.arguments ?? {},
            ...(params.connectedAccountId?.trim()
              ? { connected_account_id: params.connectedAccountId.trim() }
              : {}),
            version: 'latest',
          },
          signal: params.signal,
          timeoutMs: 60_000,
        },
      );
      const ok = result.successful !== false && !result.error;
      return {
        ok,
        data: result.data !== undefined ? result.data : result,
        ...(result.error ? { error: this.scrub(String(result.error)) } : {}),
      };
    } catch (err) {
      if (params.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return { ok: false, data: null, error: 'Cancelled by Kill Switch abort signal.' };
      }
      return {
        ok: false,
        data: null,
        error: this.scrub(err instanceof Error ? err.message : String(err)),
      };
    }
  }

  async createToolRouterSession(opts?: {
    toolkits?: string[];
    userId?: string;
  }): Promise<ComposioSessionResult> {
    const settings = this.getSettings();
    const userId = opts?.userId?.trim() || settings.userId || 'command-center-owner';
    const enabled = normalizeSlugList(opts?.toolkits ?? settings.enabledToolkits);
    const body = await this.requestJson<Record<string, unknown>>('/tool_router/session', {
      method: 'POST',
      body: {
        user_id: userId,
        ...(enabled.length > 0 ? { toolkits: { enabled } } : {}),
        manage_connections: { enabled: true },
      },
    });
    const mcp = body.mcp && typeof body.mcp === 'object' ? (body.mcp as Record<string, unknown>) : null;
    const sessionId = String(body.session_id ?? body.id ?? '').trim();
    const mcpUrl = String(mcp?.url ?? body.mcp_url ?? '').trim();
    if (!sessionId || !mcpUrl) {
      throw new Error('Composio did not return a valid session_id and MCP URL.');
    }
    const tools = Array.isArray(body.tool_router_tools)
      ? body.tool_router_tools.map(String)
      : [];
    return { sessionId, mcpUrl, tools };
  }

  resolveAgentPolicy(agent: AgentRecord): AgentComposioPolicy {
    const raw = agent.toolPolicy?.composio;
    const parsed = AgentComposioPolicySchema.safeParse(raw ?? {});
    if (parsed.success) return parsed.data;
    return { mode: 'inherit', allowedToolkits: [], allowedTools: [] };
  }

  resolveAgentScope(agent: AgentRecord): {
    available: boolean;
    mode: 'inherit' | 'enabled' | 'disabled';
    allowedToolkits: string[];
    allowedTools: string[];
  } {
    const settings = this.getSettings();
    const policy = this.resolveAgentPolicy(agent);
    const globalReady = Boolean(settings.enabled && this.resolveApiKey());
    if (!globalReady || policy.mode === 'disabled') {
      return {
        available: false,
        mode: policy.mode,
        allowedToolkits: [],
        allowedTools: [],
      };
    }
    if (policy.mode === 'inherit' && settings.defaultAgentAccess === 'per_agent_opt_in') {
      return {
        available: false,
        mode: policy.mode,
        allowedToolkits: [],
        allowedTools: [],
      };
    }
    const allowedToolkits = normalizeSlugList(policy.allowedToolkits);
    const effectiveToolkits =
      allowedToolkits.length > 0 ? allowedToolkits : normalizeSlugList(settings.enabledToolkits);
    const allowedTools = (policy.allowedTools ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean);
    return {
      available: true,
      mode: policy.mode,
      allowedToolkits: effectiveToolkits,
      allowedTools,
    };
  }

  isAvailableForAgent(agent: AgentRecord): boolean {
    return this.resolveAgentScope(agent).available;
  }

  getCachedToolMeta(toolSlug: string): ComposioToolRecord | undefined {
    return this.cachedTools.get(toolSlug.trim().toLowerCase());
  }

  inferToolkitSlug(toolSlug: string, toolkitHint?: string): string {
    if (toolkitHint?.trim()) return toolkitHint.trim().toLowerCase();
    const cached = this.getCachedToolMeta(toolSlug);
    if (cached?.toolkitSlug) return cached.toolkitSlug.toLowerCase();
    const idx = toolSlug.indexOf('_');
    if (idx > 0) return toolSlug.slice(0, idx).toLowerCase();
    return toolSlug.trim().toLowerCase();
  }

  checkAgentToolAccess(
    agent: AgentRecord,
    toolSlug: string,
    toolkitHint?: string,
  ): { allowed: boolean; toolkitSlug: string; reason?: string } {
    const toolkitSlug = this.inferToolkitSlug(toolSlug, toolkitHint);
    const scope = this.resolveAgentScope(agent);
    if (!scope.available) {
      return {
        allowed: false,
        toolkitSlug,
        reason: `Composio connector is disabled or not configured for ${agent.name}.`,
      };
    }
    if (scope.allowedToolkits.length > 0 && !scope.allowedToolkits.includes(toolkitSlug)) {
      return {
        allowed: false,
        toolkitSlug,
        reason: `Toolkit "${toolkitSlug}" is not in ${agent.name}'s allowed Composio toolkits (${scope.allowedToolkits.join(', ')}).`,
      };
    }
    if (
      toolSlug.trim() &&
      scope.allowedTools.length > 0 &&
      !scope.allowedTools.includes(toolSlug.trim().toLowerCase())
    ) {
      return {
        allowed: false,
        toolkitSlug,
        reason: `Tool "${toolSlug}" is not in ${agent.name}'s allowed Composio tools.`,
      };
    }
    return { allowed: true, toolkitSlug };
  }

  private classifyToolkitCategory(slug: string, rawCategory?: string): string {
    const s = `${slug} ${rawCategory ?? ''}`.toLowerCase();
    if (/(slack|discord|telegram|whatsapp|twilio|teams|zoom)/.test(s)) return 'Communication';
    if (/(gmail|outlook|calendar|email|mail)/.test(s)) return 'Calendar & Email';
    if (/(drive|dropbox|box|onedrive|storage|file|s3|notion)/.test(s)) return 'Files & Storage';
    if (/(github|gitlab|bitbucket|jira|linear|vercel|netlify|sentry|engineering|dev|code)/.test(s)) return 'Engineering & Dev';
    if (/(hubspot|salesforce|pipedrive|crm|sales|intercom|zendesk)/.test(s)) return 'CRM & Sales';
    if (/(twitter|linkedin|facebook|instagram|marketing|mailchimp|buffer|social)/.test(s)) return 'Social & Marketing';
    if (/(openai|anthropic|gemini|ai|data|snowflake|bigquery|sql|analytics)/.test(s)) return 'AI & Data';
    if (/(notion|asana|trello|monday|productivity|todo|task|sheets|docs)/.test(s)) return 'Productivity';
    return 'Other';
  }

  async getCatalog(opts?: {
    category?: string;
    q?: string;
    status?: 'connected' | 'enabled' | 'available';
  }): Promise<ComposioCatalogResponse> {
    const configured = Boolean(this.resolveApiKey());
    const settings = this.getSettings();
    const enabledSet = new Set(normalizeSlugList(settings.enabledToolkits));
    const accountCounts = new Map<string, number>();
    for (const acc of this.cachedAccounts) {
      if (acc.status.toUpperCase() !== 'ACTIVE') continue;
      const slug = (acc.toolkitSlug || '').toLowerCase();
      if (slug) accountCounts.set(slug, (accountCounts.get(slug) ?? 0) + 1);
    }

    const rawItems: Array<{
      slug: string;
      name: string;
      description: string;
      category?: string;
      logoUrl?: string | null;
      toolCount?: number;
    }> = [];

    if (configured) {
      try {
        const toolkits = await this.listToolkits({ limit: 200 });
        for (const tk of toolkits) {
          rawItems.push({
            slug: tk.slug,
            name: tk.name,
            description: tk.description ?? '',
            category: tk.categories?.join(' '),
            logoUrl: tk.logo ?? null,
            toolCount: 0,
          });
        }
      } catch {
        // Fall through to curated fallback catalog
      }
    }

    if (rawItems.length === 0) {
      const fallback: Array<[string, string, string, string, number]> = [
        ['slack', 'Slack', 'Send messages and manage channels in Slack', 'Communication', 24],
        ['discord', 'Discord', 'Post updates and interact with Discord channels', 'Communication', 18],
        ['telegram', 'Telegram', 'Send and receive Telegram bot messages', 'Communication', 12],
        ['gmail', 'Gmail', 'Search, draft, and send Gmail emails', 'Calendar & Email', 20],
        ['googlecalendar', 'Google Calendar', 'Inspect and schedule calendar events', 'Calendar & Email', 14],
        ['github', 'GitHub', 'Inspect repositories, issues, and pull requests', 'Engineering & Dev', 32],
        ['jira', 'Jira', 'Track issues, sprints, and project boards', 'Engineering & Dev', 22],
        ['linear', 'Linear', 'Manage Linear issues and cycles', 'Engineering & Dev', 16],
        ['notion', 'Notion', 'Query and create Notion workspace pages and databases', 'Productivity', 19],
        ['googledrive', 'Google Drive', 'Browse and upload files in Google Drive', 'Files & Storage', 15],
        ['dropbox', 'Dropbox', 'Access and manage Dropbox files', 'Files & Storage', 13],
        ['hubspot', 'HubSpot', 'Manage CRM contacts, deals, and pipelines', 'CRM & Sales', 28],
        ['salesforce', 'Salesforce', 'Query and update Salesforce CRM records', 'CRM & Sales', 25],
        ['twitter', 'X (Twitter)', 'Publish and monitor X posts', 'Social & Marketing', 11],
      ];
      for (const [slug, name, description, category, toolCount] of fallback) {
        rawItems.push({ slug, name, description, category, logoUrl: null, toolCount });
      }
    }

    const allCategories = [
      'Communication',
      'Productivity',
      'Engineering & Dev',
      'CRM & Sales',
      'Files & Storage',
      'Calendar & Email',
      'Social & Marketing',
      'AI & Data',
      'Other',
    ];

    let items: ComposioCatalogItem[] = rawItems.map((raw) => {
      const slug = raw.slug.toLowerCase();
      const connectedAccounts = accountCounts.get(slug) ?? 0;
      const installState: ComposioCatalogItem['installState'] =
        connectedAccounts > 0 ? 'connected' : enabledSet.has(slug) ? 'enabled' : 'available';
      return {
        slug,
        name: raw.name,
        description: raw.description,
        category: this.classifyToolkitCategory(slug, raw.category),
        logoUrl: raw.logoUrl ?? null,
        installState,
        connectedAccountCount: connectedAccounts,
        toolCount: raw.toolCount ?? 0,
      };
    });

    // Deduplicate by slug
    const dedup = new Map<string, ComposioCatalogItem>();
    for (const it of items) dedup.set(it.slug, it);
    items = Array.from(dedup.values());

    if (opts?.category) {
      const cat = opts.category.trim().toLowerCase();
      items = items.filter((i) => i.category.toLowerCase() === cat);
    }
    if (opts?.q) {
      const q = opts.q.trim().toLowerCase();
      items = items.filter(
        (i) =>
          i.slug.includes(q) ||
          i.name.toLowerCase().includes(q) ||
          i.description.toLowerCase().includes(q),
      );
    }
    if (opts?.status) {
      items = items.filter((i) => i.installState === opts.status);
    }

    return {
      categories: allCategories,
      items,
      total: items.length,
      connectedCount: items.filter((i) => i.installState === 'connected').length,
      configured,
    };
  }
}
