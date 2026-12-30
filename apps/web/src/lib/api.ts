import type {
  AgentBrainSnapshot,
  AgentCompactionStatus,
  AgentMcpBindingRecord,
  AgentRecord,
  AgentAvatarFramesResponse,
  ApprovalGrantRecord,
  ApprovalRecord,
  AuditLogRecord,
  AuthStatusResponse,
  BackgroundAssetRecord,
  BillingMode,
  BrowserInteractInput,
  BrowserProfileRecord,
  BuiltInToolMetadata,
  ChangelogEntry,
  ChannelWithMembers,
  ChatBridgeRecord,
  CloudflareTunnelStatus,
  ComposioBrowserAuthSession,
  ComposioCatalogResponse,
  ComposioConnectedAccountRecord,
  ComposioConnectLinkResult,
  ComposioSessionResult,
  ComposioSettings,
  ComposioStatusSnapshot,
  ComposioToolkitRecord,
  ComposioToolRecord,
  CreateAgentInput,
  CreateApprovalGrantInput,
  CreateBrowserProfileInput,
  CreateChannelInput,
  CreateChatBridgeInput,
  CreateDashboardInput,
  CreateFeedbackReportInput,
  CreateMcpServerInput,
  CreateMemoryItemInput,
  CreateProviderInput,
  CreateRoutineInput,
  CreateSharedTableInput,
  CreateVaultEntryInput,
  CreateWebhookInput,
  DashboardDetailResponse,
  DashboardRecord,
  DashboardWidget,
  DashboardWidgetInput,
  DesktopContainerState,
  DesktopImageBuildStatus,
  DiskUsageBreakdown,
  ContainerEngineHealthStatus,
  EnvActivityItem,
  EnvironmentFileEntry,
  EventSubscriptionRecord,
  FeedbackKind,
  FeedbackReportRecord,
  FeedbackStatus,
  GlobalSettings,
  GlobalSettingsPatch,
  GlobalSettingsSection,
  ImportAgentInput,
  ImportAgentReport,
  JobRecord,
  MarkFeedbackCompletionSeenInput,
  McpServerRecord,
  MemoryAutoCaptureStatus,
  MemoryBudgetSummary,
  MemoryItem,
  MemoryTier,
  MessageActivityStep,
  MessageAttachmentRecord,
  MessageRecord,
  PairDeviceInput,
  PairDeviceResponse,
  PairedDeviceRecord,
  PairingSessionResponse,
  ReplayTaughtSkillInput,
  ReplayTaughtSkillResult,
  SandboxPolicySettings,
  SandboxRegistrySnapshot,
  ModelCatalogEntry,
  ProviderAuthSession,
  ProviderCliInstallSession,
  ProviderCliUpdateStatus,
  ProviderFamily,
  ProviderFamilyCatalogItem,
  ProviderRecord,
  ProviderTelemetry,
  PublishedSiteRecord,
  PublishSiteInput,
  QueuedMessageMode,
  QueuedMessageRecord,
  RemoteAccessSettings,
  ResolveApprovalInput,
  RoutineRecord,
  SaveTeachSkillInput,
  SharedRowRecord,
  SharedTableRecord,
  SkillFile,
  SkillRevisionRecord,
  SseEvent,
  StartCloudflareTunnelInput,
  StartTeachInput,
  SubscriptionUsageSummary,
  SweepTablesInput,
  SweepTablesResult,
  TaughtSkillWorkflow,
  TeachRecordingRecord,
  TelemetryAnalytics,
  AgentApprovalMode,
  AgentSessionRecord,
  AgentSessionsSnapshot,
  CompactSessionInput,
  CompactSessionResult,
  EffectiveApprovalMode,
  FreshChatInput,
  TelemetrySnapshot,
  TerminalSessionState,
  UpdateAgentInput,
  UpdateChatBridgeInput,
  UpdateDashboardInput,
  UpdateFeedbackReportInput,
  UpdateMcpServerInput,
  UpdateMemoryItemInput,
  UpdateProviderInput,
  UpdateRemoteAccessInput,
  UpdateCloudflareTunnelConfigInput,
  UpdateRoutineInput,
  UpdateSharedTableInput,
  UpdateTaughtSkillWorkflowInput,
  UpdateVaultEntryInput,
  UpdateWebhookInput,
  UploadAttachmentInput,
  UpsertAgentMcpBindingInput,
  UpsertSharedRowInput,
  UsageSpendReport,
  VaultHandleRecord,
  VoiceStatus,
  VoiceTranscribeResponse,
  WebhookRecord,
  WorkflowDefinition,
  WorkflowRunRecord,
} from '@command-center/shared';

const AUTH_TOKEN_STORAGE_KEY = 'cc_auth_token';
const HOST_BASE_URL_STORAGE_KEY = 'cc_host_base_url';

let inMemoryAuthToken: string | null = null;
let inMemoryHostBaseUrl: string | null = null;

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.local') || lower === '::1') {
    return true;
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = Number(m[3]);
  const d = Number(m[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) return false;
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 Tailscale / CGNAT
  return false;
}

export function normalizeHostBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    const bareHost = candidate.split('/')[0].replace(/^\[|\]$/g, '').split(':')[0];
    const scheme = isPrivateOrLocalHostname(bareHost) ? 'http://' : 'https://';
    candidate = `${scheme}${candidate}`;
  }
  try {
    const parsed = new URL(candidate);
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.protocol}//${parsed.host}${cleanPath}`;
  } catch {
    return '';
  }
}

export function isAllowedHostUrl(url: string): { ok: boolean; reason?: string } {
  const trimmed = url.trim();
  if (!trimmed) {
    return { ok: false, reason: 'Host URL is required.' };
  }
  const normalized = normalizeHostBaseUrl(trimmed);
  if (!normalized) {
    return { ok: false, reason: 'Invalid host URL format.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return { ok: false, reason: 'Invalid host URL format.' };
  }
  if (parsed.protocol === 'https:') {
    return { ok: true };
  }
  if (parsed.protocol === 'http:') {
    if (isPrivateOrLocalHostname(parsed.hostname)) {
      return { ok: true };
    }
    return {
      ok: false,
      reason:
        'Plain HTTP is only allowed for localhost, *.local, private LAN, or Tailscale addresses. Use HTTPS for public domains.',
    };
  }
  return { ok: false, reason: 'Host URL must use http:// or https://.' };
}

export function getHostBaseUrl(): string {
  if (inMemoryHostBaseUrl !== null) {
    return inMemoryHostBaseUrl;
  }
  try {
    return localStorage.getItem(HOST_BASE_URL_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setHostBaseUrl(url: string, persist = false): void {
  const normalized = normalizeHostBaseUrl(url);
  if (!normalized) {
    clearHostBaseUrl();
    return;
  }
  const check = isAllowedHostUrl(normalized);
  if (!check.ok) {
    throw new Error(check.reason ?? 'Host URL is not allowed.');
  }
  inMemoryHostBaseUrl = normalized;
  if (persist) {
    try {
      localStorage.setItem(HOST_BASE_URL_STORAGE_KEY, normalized);
    } catch {
      // ignore storage failures
    }
  }
}

export function clearHostBaseUrl(): void {
  inMemoryHostBaseUrl = '';
  try {
    localStorage.removeItem(HOST_BASE_URL_STORAGE_KEY);
  } catch {
    // ignore storage failures
  }
}

export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = getHostBaseUrl();
  if (!base) return path;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

export function buildAuthenticatedAssetUrl(path: string): string {
  const resolved = resolveApiUrl(path);
  const token = getAuthToken();
  if (!token) return resolved;
  const hashIdx = resolved.indexOf('#');
  const basePart = hashIdx >= 0 ? resolved.slice(0, hashIdx) : resolved;
  const hashPart = hashIdx >= 0 ? resolved.slice(hashIdx) : '';
  const queryIdx = basePart.indexOf('?');
  if (queryIdx >= 0) {
    const queryStr = basePart.slice(queryIdx + 1);
    const params = new URLSearchParams(queryStr);
    if (!params.has('token')) {
      params.set('token', token);
    }
    return `${basePart.slice(0, queryIdx)}?${params.toString()}${hashPart}`;
  }
  return `${basePart}?token=${encodeURIComponent(token)}${hashPart}`;
}

export function getAuthToken(): string {
  if (inMemoryAuthToken !== null) {
    return inMemoryAuthToken;
  }
  try {
    return localStorage.getItem(AUTH_TOKEN_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setAuthToken(token: string, opts?: { persist?: boolean }): void {
  const trimmed = token.trim();
  const persist = opts?.persist !== false;
  inMemoryAuthToken = trimmed;
  if (persist) {
    try {
      if (trimmed) {
        localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, trimmed);
      } else {
        localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
      }
    } catch {
      // ignore storage failures
    }
  }
}

export function clearAuthToken(): void {
  inMemoryAuthToken = '';
  try {
    localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    // ignore storage failures
  }
}

export function buildWsUrl(wsPath: string, extraParams?: Record<string, string | number | boolean>): string {
  const base = getHostBaseUrl();
  let proto: string;
  let host: string;
  let prefix = '';
  if (base) {
    const parsed = new URL(base);
    proto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    host = parsed.host;
    prefix = parsed.pathname.replace(/\/+$/, '');
  } else {
    proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    host = window.location.host;
  }
  const params = new URLSearchParams();
  const token = getAuthToken();
  if (token) params.set('token', token);
  if (extraParams) {
    for (const [k, v] of Object.entries(extraParams)) {
      params.set(k, String(v));
    }
  }
  const qs = params.toString();
  const normalizedPath = wsPath.startsWith('/') ? wsPath : `/${wsPath}`;
  return `${proto}//${host}${prefix}${normalizedPath}${qs ? `?${qs}` : ''}`;
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (init?.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const hasRemoteHost = Boolean(getHostBaseUrl());
  const res = await fetch(resolveApiUrl(url), {
    ...init,
    headers,
    credentials: hasRemoteHost ? 'omit' : 'same-origin',
  });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) message = data.error;
    } catch {
      // ignore
    }
    if (res.status === 401 && url !== '/api/auth/login' && url !== '/api/auth/pair') {
      window.dispatchEvent(new CustomEvent('cc:auth-required'));
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export const api = {
  getAuthStatus: () => apiFetch<AuthStatusResponse>('/api/auth/status'),
  loginWithToken: (token: string) =>
    apiFetch<{ ok: boolean; remoteAuthEnabled: boolean; authenticated: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),
  logoutSession: () => apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  createPairingSession: (customPublicUrl?: string) =>
    apiFetch<PairingSessionResponse>('/api/auth/pairing-sessions', {
      method: 'POST',
      body: JSON.stringify(customPublicUrl?.trim() ? { customPublicUrl: customPublicUrl.trim() } : {}),
    }),
  pairWithHost: async (baseUrl: string, input: PairDeviceInput): Promise<PairDeviceResponse> => {
    const normalized = normalizeHostBaseUrl(baseUrl);
    const check = isAllowedHostUrl(normalized);
    if (!check.ok) {
      throw new Error(check.reason ?? 'Host URL is not allowed.');
    }
    const res = await fetch(`${normalized}/api/auth/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      credentials: 'omit',
    });
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try {
        const data = (await res.json()) as { error?: string };
        if (data.error) message = data.error;
      } catch {
        // ignore
      }
      throw new Error(message);
    }
    return (await res.json()) as PairDeviceResponse;
  },
  probeHostStatus: async (
    baseUrl: string,
    token?: string,
    timeoutMs = 2500,
    externalSignal?: AbortSignal,
  ): Promise<{ ok: boolean; latencyMs: number; status: AuthStatusResponse | null }> => {
    const normalized = normalizeHostBaseUrl(baseUrl);
    const check = isAllowedHostUrl(normalized);
    if (!check.ok) {
      return { ok: false, latencyMs: 0, status: null };
    }
    if (externalSignal?.aborted) {
      return { ok: false, latencyMs: 0, status: null };
    }
    const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = {};
      if (token?.trim()) {
        headers['Authorization'] = `Bearer ${token.trim()}`;
      }
      const res = await fetch(`${normalized}/api/auth/status`, {
        method: 'GET',
        headers,
        credentials: 'omit',
        signal: controller.signal,
      });
      const elapsed = Math.round(
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - start,
      );
      if (!res.ok) {
        return { ok: false, latencyMs: elapsed, status: null };
      }
      const status = (await res.json()) as AuthStatusResponse;
      return { ok: true, latencyMs: elapsed, status };
    } catch {
      const elapsed = Math.round(
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - start,
      );
      return { ok: false, latencyMs: elapsed, status: null };
    } finally {
      globalThis.clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  },
  listPairedDevices: () =>
    apiFetch<{ devices: PairedDeviceRecord[] }>('/api/auth/devices').then((r) => r.devices),
  revokePairedDevice: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/auth/devices/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getTelemetry: () => apiFetch<TelemetrySnapshot>('/api/telemetry'),
  getChangelog: () => apiFetch<{ version: string; entries: ChangelogEntry[] }>('/api/changelog'),

  // ── Wave 10: Memory Auto-Capture & Tiers (#135, #138) ───────────────────
  getMemoryAutoCaptureStatus: (agentId: string) =>
    apiFetch<{ status: MemoryAutoCaptureStatus; budget?: MemoryBudgetSummary }>(
      `/api/agents/${encodeURIComponent(agentId)}/memory-auto-capture/status`,
    ),
  updateMemoryTier: (agentId: string, memoryId: string, tier: MemoryTier) =>
    apiFetch<{ ok?: boolean; item?: MemoryItem }>(
      `/api/agents/${encodeURIComponent(agentId)}/memory/${encodeURIComponent(memoryId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ tier }),
      },
    ),
  // ── Wave 10: Skill Auto-Revisions (#137) ────────────────────────────────
  listSkillRevisions: (agentId: string, status?: 'pending' | 'approved' | 'dismissed') => {
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    return apiFetch<{ revisions: SkillRevisionRecord[] }>(
      `/api/agents/${encodeURIComponent(agentId)}/skill-revisions${qs}`,
    ).then((r) => r.revisions);
  },
  approveSkillRevision: (agentId: string, revisionId: string) =>
    apiFetch<{ ok?: boolean; revision?: SkillRevisionRecord }>(
      `/api/agents/${encodeURIComponent(agentId)}/skill-revisions/${encodeURIComponent(revisionId)}/approve`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  dismissSkillRevision: (agentId: string, revisionId: string) =>
    apiFetch<{ ok?: boolean; revision?: SkillRevisionRecord }>(
      `/api/agents/${encodeURIComponent(agentId)}/skill-revisions/${encodeURIComponent(revisionId)}/dismiss`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  // ── Wave 10: Published Static Sites (#140) ──────────────────────────────
  listSites: () =>
    apiFetch<{ sites: PublishedSiteRecord[] }>('/api/sites').then((r) => r.sites),
  publishSite: (input: PublishSiteInput & { agentId?: string }) =>
    apiFetch<{ site: PublishedSiteRecord }>('/api/sites', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.site),
  deleteSite: (slug: string) =>
    apiFetch<{ ok: boolean }>(`/api/sites/${encodeURIComponent(slug)}`, { method: 'DELETE' }),
  // ── Wave 10: Event Subscriptions (#142) ─────────────────────────────────
  listEventSubscriptions: (agentId?: string) =>
    apiFetch<{ subscriptions: EventSubscriptionRecord[] }>(
      agentId ? `/api/events/subscriptions?agentId=${encodeURIComponent(agentId)}` : '/api/events/subscriptions',
    ).then((r) => r.subscriptions),
  deleteEventSubscription: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/events/subscriptions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  // ── Wave 10: Usage & Spend Report (#143) ────────────────────────────────
  getUsageSpendReport: (range: '24h' | '7d' | '30d' | 'all' = '7d') =>
    apiFetch<UsageSpendReport>(`/api/analytics/usage-report?range=${encodeURIComponent(range)}`),
  // ── Wave 10: Composio Catalog (#145) ────────────────────────────────────
  getComposioCatalog: (opts?: { category?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (opts?.category) qs.set('category', opts.category);
    if (opts?.search) qs.set('search', opts.search);
    const q = qs.toString();
    return apiFetch<ComposioCatalogResponse>(`/api/composio/catalog${q ? `?${q}` : ''}`);
  },
  // ── Wave 10: Avatar Frames (#146) ───────────────────────────────────────
  getAgentAvatarFrames: (agentId: string) =>
    apiFetch<AgentAvatarFramesResponse>(`/api/agents/${encodeURIComponent(agentId)}/avatar-frames`),
  // ── Wave 10: Chat Bridges (#129) ────────────────────────────────────────
  listBridges: () =>
    apiFetch<{ bridges: ChatBridgeRecord[] }>('/api/bridges').then((r) => r.bridges),
  createBridge: (input: CreateChatBridgeInput) =>
    apiFetch<{ bridge: ChatBridgeRecord }>('/api/bridges', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.bridge),
  updateBridge: (id: string, patch: UpdateChatBridgeInput) =>
    apiFetch<{ bridge: ChatBridgeRecord }>(`/api/bridges/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }).then((r) => r.bridge),
  deleteBridge: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/bridges/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testBridge: (id: string) =>
    apiFetch<{ ok: boolean; detail?: string }>(`/api/bridges/${encodeURIComponent(id)}/test`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  // ── Wave 10: Workflow Canvas (#130) ─────────────────────────────────────
  listWorkflows: () =>
    apiFetch<{ workflows: WorkflowDefinition[] }>('/api/workflows').then((r) => r.workflows),
  createWorkflow: (input: Partial<WorkflowDefinition> & { name: string }) =>
    apiFetch<{ workflow: WorkflowDefinition }>('/api/workflows', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.workflow),
  updateWorkflow: (id: string, patch: Partial<WorkflowDefinition>) =>
    apiFetch<{ workflow: WorkflowDefinition }>(`/api/workflows/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }).then((r) => r.workflow),
  deleteWorkflow: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/workflows/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  runWorkflow: (id: string) =>
    apiFetch<{ run: WorkflowRunRecord }>(`/api/workflows/${encodeURIComponent(id)}/run`, {
      method: 'POST',
      body: JSON.stringify({}),
    }).then((r) => r.run),
  listWorkflowRuns: (workflowId?: string) =>
    apiFetch<{ runs: WorkflowRunRecord[] }>(
      workflowId ? `/api/workflows/runs?workflowId=${encodeURIComponent(workflowId)}` : '/api/workflows/runs',
    ).then((r) => r.runs),
  approveWorkflowRun: (runId: string, note?: string) =>
    apiFetch<{ run: WorkflowRunRecord }>(`/api/workflows/runs/${encodeURIComponent(runId)}/approve`, {
      method: 'POST',
      body: JSON.stringify(note ? { note } : {}),
    }).then((r) => r.run),
  denyWorkflowRun: (runId: string, note?: string) =>
    apiFetch<{ run: WorkflowRunRecord }>(`/api/workflows/runs/${encodeURIComponent(runId)}/deny`, {
      method: 'POST',
      body: JSON.stringify(note ? { note } : {}),
    }).then((r) => r.run),
  // ── Wave 10: Local Voice (#132) ─────────────────────────────────────────
  getVoiceStatus: () => apiFetch<VoiceStatus>('/api/voice/status'),
  transcribeVoiceAudio: (audioBase64: string, mimeType: string) =>
    apiFetch<VoiceTranscribeResponse>('/api/voice/transcribe', {
      method: 'POST',
      body: JSON.stringify({ audioBase64, mimeType }),
    }),

  listProviders: () => apiFetch<{ providers: ProviderRecord[] }>('/api/providers').then((r) => r.providers),
  getProviderCatalog: () =>
    apiFetch<{ families: ProviderFamilyCatalogItem[]; providers: ProviderRecord[] }>('/api/providers/catalog'),
  createProvider: (input: CreateProviderInput) =>
    apiFetch<{ provider: ProviderRecord; health: ProviderTelemetry | null }>('/api/providers', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateProvider: (id: string, patch: UpdateProviderInput) =>
    apiFetch<{ provider: ProviderRecord }>(`/api/providers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }).then((r) => r.provider),
  deleteProvider: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/providers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  checkProviderHealth: (id: string) =>
    apiFetch<{ telemetry: ProviderTelemetry }>(`/api/providers/${encodeURIComponent(id)}/health`, {
      method: 'POST',
    }).then((r) => r.telemetry),
  resetProviderPool: (id: string) =>
    apiFetch<{ ok: boolean; cleared: number; telemetry: ProviderTelemetry | null }>(
      `/api/providers/${encodeURIComponent(id)}/reset-pool`,
      { method: 'POST' },
    ),
  refreshProviderModels: (id: string) =>
    apiFetch<{ provider: ProviderRecord | null; models: ModelCatalogEntry[] }>(
      `/api/providers/${encodeURIComponent(id)}/refresh-models`,
      { method: 'POST' },
    ),
  saveProviderApiKey: (id: string, apiKey: string) =>
    apiFetch<{ provider: ProviderRecord }>(`/api/providers/${encodeURIComponent(id)}/api-key`, {
      method: 'POST',
      body: JSON.stringify({ apiKey }),
    }).then((r) => r.provider),
  startProviderAuth: (id: string) =>
    apiFetch<{ session: ProviderAuthSession }>(`/api/providers/${encodeURIComponent(id)}/auth/start`, {
      method: 'POST',
    }).then((r) => r.session),
  getProviderAuthStatus: (id: string) =>
    apiFetch<{ session: ProviderAuthSession | null }>(`/api/providers/${encodeURIComponent(id)}/auth/status`).then(
      (r) => r.session,
    ),
  cancelProviderAuth: (id: string) =>
    apiFetch<{ cancelled: boolean }>(`/api/providers/${encodeURIComponent(id)}/auth/cancel`, { method: 'POST' }),
  disconnectProvider: (id: string) =>
    apiFetch<{ provider: ProviderRecord }>(`/api/providers/${encodeURIComponent(id)}/disconnect`, { method: 'POST' }).then(
      (r) => r.provider,
    ),

  listAgents: () => apiFetch<{ agents: AgentRecord[] }>('/api/agents').then((r) => r.agents),
  createAgent: (input: CreateAgentInput) =>
    apiFetch<{ agent: AgentRecord; browserProfile?: BrowserProfileRecord | null }>('/api/agents', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.agent),
  ensureAgentBrowserProfile: (agentId: string, profileId?: string | null) =>
    apiFetch<{ profile: BrowserProfileRecord }>(`/api/agents/${encodeURIComponent(agentId)}/browser-profile`, {
      method: 'POST',
      body: JSON.stringify(profileId ? { profileId } : {}),
    }).then((r) => r.profile),
  updateAgent: (id: string, patch: UpdateAgentInput) =>
    apiFetch<{ agent: AgentRecord }>(`/api/agents/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }).then((r) => r.agent),
  setAgentApprovalMode: (agentId: string, approvalMode: AgentApprovalMode) =>
    apiFetch<{ agent: AgentRecord; effectiveApprovalMode: EffectiveApprovalMode }>(
      `/api/agents/${encodeURIComponent(agentId)}/approval-mode`,
      {
        method: 'PATCH',
        body: JSON.stringify({ approvalMode }),
      },
    ),
  deleteAgent: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/agents/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  importAgent: (input: ImportAgentInput) =>
    apiFetch<ImportAgentReport>('/api/agents/import', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getAgentBrain: (id: string) => apiFetch<AgentBrainSnapshot>(`/api/agents/${encodeURIComponent(id)}/brain`),
  saveSoul: (id: string, content: string) =>
    apiFetch<{ ok: boolean; soulMd: string }>(`/api/agents/${encodeURIComponent(id)}/soul`, {
      method: 'PUT',
      body: JSON.stringify({ content }),
    }),
  saveInstructions: (id: string, content: string) =>
    apiFetch<{ ok: boolean; agentsMd: string }>(`/api/agents/${encodeURIComponent(id)}/instructions`, {
      method: 'PUT',
      body: JSON.stringify({ content }),
    }),
  saveMemoryMd: (id: string, content: string) =>
    apiFetch<{ ok: boolean; memoryMd: string }>(`/api/agents/${encodeURIComponent(id)}/memory`, {
      method: 'PUT',
      body: JSON.stringify({ content }),
    }),
  createMemoryItem: (id: string, input: CreateMemoryItemInput) =>
    apiFetch<{ item: MemoryItem }>(`/api/agents/${encodeURIComponent(id)}/memory/items`, {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.item),
  updateMemoryItem: (agentId: string, itemId: string, patch: UpdateMemoryItemInput) =>
    apiFetch<{ item: MemoryItem }>(
      `/api/agents/${encodeURIComponent(agentId)}/memory/items/${encodeURIComponent(itemId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    ).then((r) => r.item),
  deleteMemoryItem: (agentId: string, itemId: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/agents/${encodeURIComponent(agentId)}/memory/items/${encodeURIComponent(itemId)}`,
      { method: 'DELETE' },
    ),
  undoAgentMemory: (agentId: string, itemId: string) =>
    apiFetch<{ ok?: boolean; item?: MemoryItem; pruned?: boolean }>(
      `/api/agents/${encodeURIComponent(agentId)}/memories/${encodeURIComponent(itemId)}/undo`,
      { method: 'POST' },
    ),
  promoteAgentMemory: (agentId: string, itemId: string) =>
    apiFetch<{ ok?: boolean; item?: MemoryItem }>(
      `/api/agents/${encodeURIComponent(agentId)}/memories/${encodeURIComponent(itemId)}/promote`,
      { method: 'POST' },
    ),
  searchMemory: (agentId: string, q: string) =>
    apiFetch<{ items: MemoryItem[] }>(
      `/api/agents/${encodeURIComponent(agentId)}/memory/search?q=${encodeURIComponent(q)}`,
    ).then((r) => r.items),
  saveSkill: (agentId: string, filename: string, content: string) =>
    apiFetch<{ skill: SkillFile }>(
      `/api/agents/${encodeURIComponent(agentId)}/skills/${encodeURIComponent(filename)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ content }),
      },
    ).then((r) => r.skill),
  confirmSkill: (agentId: string, filename: string) =>
    apiFetch<{ skill: SkillFile }>(
      `/api/agents/${encodeURIComponent(agentId)}/skills/${encodeURIComponent(filename)}/confirm`,
      {
        method: 'POST',
      },
    ).then((r) => r.skill),
  deleteSkill: (agentId: string, filename: string) =>
    apiFetch<{ deleted: true }>(
      `/api/agents/${encodeURIComponent(agentId)}/skills/${encodeURIComponent(filename)}`,
      {
        method: 'DELETE',
      },
    ),

  listChannels: () => apiFetch<{ channels: ChannelWithMembers[] }>('/api/channels').then((r) => r.channels),
  createChannel: (input: CreateChannelInput) =>
    apiFetch<{ channel: ChannelWithMembers }>('/api/channels', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.channel),
  updateChannel: (
    id: string,
    patch: { name?: string; coordinatorAgentId?: string; memberAgentIds?: string[]; maxHandoffHops?: number },
  ) =>
    apiFetch<{ channel: ChannelWithMembers }>(`/api/channels/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }).then((r) => r.channel),
  clearChannelMessages: (id: string) =>
    apiFetch<{ ok: boolean; deletedCount: number }>(`/api/channels/${encodeURIComponent(id)}/messages`, {
      method: 'DELETE',
    }),
  deleteChannel: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/channels/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listMessages: (channelId: string, opts?: { includeSteps?: boolean }) => {
    const qs = opts?.includeSteps === false ? '?includeSteps=false' : '';
    return apiFetch<{ messages: MessageRecord[] }>(
      `/api/channels/${encodeURIComponent(channelId)}/messages${qs}`,
    ).then((r) => r.messages);
  },
  sendMessage: (channelId: string, content: string, attachmentIds: string[] = []) =>
    apiFetch<{ userMessage: MessageRecord; job: JobRecord }>(
      `/api/channels/${encodeURIComponent(channelId)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({ content, attachmentIds }),
      },
    ),
  getMessageSteps: (messageId: string) =>
    apiFetch<{ messageId: string; steps: MessageActivityStep[] }>(
      `/api/messages/${encodeURIComponent(messageId)}/steps`,
    ),

  uploadAttachment: (input: UploadAttachmentInput) =>
    apiFetch<{ attachment: MessageAttachmentRecord }>('/api/attachments', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.attachment),
  deleteAttachment: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/attachments/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  listJobs: () => apiFetch<{ jobs: JobRecord[] }>('/api/jobs').then((r) => r.jobs),
  cancelJob: (jobId: string) =>
    apiFetch<{ job: JobRecord }>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }).then(
      (r) => r.job,
    ),
  cancelAllJobs: () =>
    apiFetch<{ ok: boolean; cancelledJobs: number; killedTerminals: number }>('/api/jobs/cancel-all', {
      method: 'POST',
    }),

  // Live Environment (Terminal, Files + Shared, Activity)
  killAgentTerminal: (agentId: string) =>
    apiFetch<{ ok: boolean; killed: boolean; state: TerminalSessionState }>(
      `/api/env/${encodeURIComponent(agentId)}/terminal/kill`,
      { method: 'POST' },
    ),
  listEnvFiles: (agentId: string, scope: 'workspace' | 'shared' | 'agent_workspace' | 'all' = 'all') =>
    apiFetch<{ files: EnvironmentFileEntry[]; sharedDir: string }>(
      `/api/env/${encodeURIComponent(agentId)}/files?scope=${scope}`,
    ),
  getEnvFileContent: (agentId: string, scope: 'workspace' | 'shared' | 'agent_workspace', filePath: string) =>
    apiFetch<{ scope: string; path: string; name: string; size: number; mimeType: string; content: string }>(
      `/api/env/${encodeURIComponent(agentId)}/files/content?scope=${scope}&path=${encodeURIComponent(filePath)}`,
    ),
  uploadEnvFile: (agentId: string, input: { scope: 'workspace' | 'shared' | 'agent_workspace'; path: string; dataBase64?: string; content?: string }) =>
    apiFetch<{ file: EnvironmentFileEntry }>(`/api/env/${encodeURIComponent(agentId)}/files/upload`, {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.file),
  deleteEnvFile: (agentId: string, scope: 'workspace' | 'shared' | 'agent_workspace', filePath: string) =>
    apiFetch<{ ok: boolean; deleted: boolean }>(
      `/api/env/${encodeURIComponent(agentId)}/files?scope=${scope}&path=${encodeURIComponent(filePath)}`,
      { method: 'DELETE' },
    ),
  listEnvActivity: (agentId: string, limit = 100) =>
    apiFetch<{ items: EnvActivityItem[] }>(`/api/env/${encodeURIComponent(agentId)}/activity?limit=${limit}`).then(
      (r) => r.items,
    ),

  listAudit: (agentId?: string) =>
    apiFetch<{ logs: AuditLogRecord[] }>(
      agentId ? `/api/audit?agentId=${encodeURIComponent(agentId)}&limit=80` : '/api/audit?limit=80',
    ).then((r) => r.logs),

  // Approvals (Approval)
  listApprovals: (status?: string) =>
    apiFetch<{ approvals: ApprovalRecord[] }>(
      status ? `/api/approvals?status=${encodeURIComponent(status)}` : '/api/approvals',
    ).then((r) => r.approvals),
  resolveApproval: (id: string, input: ResolveApprovalInput) =>
    apiFetch<{ approval: ApprovalRecord }>(`/api/approvals/${encodeURIComponent(id)}/resolve`, {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.approval),
  listApprovalGrants: (agentId?: string, includeRevoked = false) => {
    const params = new URLSearchParams();
    if (agentId) params.set('agentId', agentId);
    if (includeRevoked) params.set('includeRevoked', '1');
    const qs = params.toString();
    return apiFetch<{ grants: ApprovalGrantRecord[] }>(`/api/approvals/grants${qs ? `?${qs}` : ''}`).then(
      (r) => r.grants,
    );
  },
  createApprovalGrant: (input: CreateApprovalGrantInput) =>
    apiFetch<{ grant: ApprovalGrantRecord }>('/api/approvals/grants', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.grant),
  revokeApprovalGrant: (id: string) =>
    apiFetch<{ ok: boolean; grant: ApprovalGrantRecord }>(`/api/approvals/grants/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Built-in Tools & MCP Hub
  listBuiltInTools: () => apiFetch<{ tools: BuiltInToolMetadata[] }>('/api/tools/builtin').then((r) => r.tools),
  listMcpServers: () => apiFetch<{ servers: McpServerRecord[] }>('/api/mcp/servers').then((r) => r.servers),
  createMcpServer: (input: CreateMcpServerInput) =>
    apiFetch<{ server: McpServerRecord }>('/api/mcp/servers', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.server),
  updateMcpServer: (id: string, patch: UpdateMcpServerInput) =>
    apiFetch<{ server: McpServerRecord }>(`/api/mcp/servers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }).then((r) => r.server),
  deleteMcpServer: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/mcp/servers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  connectMcpServer: (id: string) =>
    apiFetch<{ server: McpServerRecord }>(`/api/mcp/servers/${encodeURIComponent(id)}/connect`, {
      method: 'POST',
    }).then((r) => r.server),
  disconnectMcpServer: (id: string) =>
    apiFetch<{ server: McpServerRecord }>(`/api/mcp/servers/${encodeURIComponent(id)}/disconnect`, {
      method: 'POST',
    }).then((r) => r.server),
  listAgentMcpBindings: (agentId: string) =>
    apiFetch<{ bindings: AgentMcpBindingRecord[] }>(`/api/agents/${encodeURIComponent(agentId)}/mcp-bindings`).then(
      (r) => r.bindings,
    ),
  upsertAgentMcpBinding: (agentId: string, serverId: string, input: UpsertAgentMcpBindingInput) =>
    apiFetch<{ binding: AgentMcpBindingRecord }>(
      `/api/agents/${encodeURIComponent(agentId)}/mcp-bindings/${encodeURIComponent(serverId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(input),
      },
    ).then((r) => r.binding),
  deleteAgentMcpBinding: (agentId: string, serverId: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/agents/${encodeURIComponent(agentId)}/mcp-bindings/${encodeURIComponent(serverId)}`,
      { method: 'DELETE' },
    ),

  // Cron Routines & Local Webhooks
  listRoutines: () => apiFetch<{ routines: RoutineRecord[] }>('/api/routines').then((r) => r.routines),
  createRoutine: (input: CreateRoutineInput) =>
    apiFetch<{ routine: RoutineRecord }>('/api/routines', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.routine),
  updateRoutine: (id: string, patch: UpdateRoutineInput) =>
    apiFetch<{ routine: RoutineRecord }>(`/api/routines/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }).then((r) => r.routine),
  deleteRoutine: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/routines/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  runRoutineNow: (id: string) =>
    apiFetch<{ job: JobRecord }>(`/api/routines/${encodeURIComponent(id)}/run`, { method: 'POST' }).then((r) => r.job),

  listWebhooks: () => apiFetch<{ webhooks: WebhookRecord[] }>('/api/webhooks').then((r) => r.webhooks),
  createWebhook: (input: CreateWebhookInput) =>
    apiFetch<{ webhook: WebhookRecord; secret: string }>('/api/webhooks', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateWebhook: (id: string, patch: UpdateWebhookInput) =>
    apiFetch<{ webhook: WebhookRecord }>(`/api/webhooks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }).then((r) => r.webhook),
  deleteWebhook: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Encrypted Local Vault (metadata only on GET)
  listVaultHandles: () =>
    apiFetch<{ keySource: string; handles: VaultHandleRecord[] }>('/api/vault/handles'),
  createVaultEntry: (input: CreateVaultEntryInput) =>
    apiFetch<{ handle: VaultHandleRecord }>('/api/vault/handles', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.handle),
  updateVaultEntry: (handle: string, patch: UpdateVaultEntryInput) =>
    apiFetch<{ handle: VaultHandleRecord }>(`/api/vault/handles/${encodeURIComponent(handle)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }).then((r) => r.handle),
  deleteVaultEntry: (handle: string) =>
    apiFetch<{ ok: boolean }>(`/api/vault/handles/${encodeURIComponent(handle)}`, { method: 'DELETE' }),

  // Isolated Persistent Browsers
  listBrowserProfiles: () => apiFetch<{ profiles: BrowserProfileRecord[] }>('/api/browser/profiles').then((r) => r.profiles),
  createBrowserProfile: (input: CreateBrowserProfileInput) =>
    apiFetch<{ profile: BrowserProfileRecord }>('/api/browser/profiles', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.profile),
  deleteBrowserProfile: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/browser/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  navigateBrowser: (id: string, url: string) =>
    apiFetch<{ profile: BrowserProfileRecord }>(`/api/browser/profiles/${encodeURIComponent(id)}/navigate`, {
      method: 'POST',
      body: JSON.stringify({ url }),
    }).then((r) => r.profile),
  interactBrowser: (id: string, input: BrowserInteractInput) =>
    apiFetch<{ profile: BrowserProfileRecord }>(`/api/browser/profiles/${encodeURIComponent(id)}/interact`, {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.profile),
  takeoverBrowser: (id: string, reason?: string, headed = false) =>
    apiFetch<{ profile: BrowserProfileRecord }>(`/api/browser/profiles/${encodeURIComponent(id)}/takeover`, {
      method: 'POST',
      body: JSON.stringify({ reason, headed }),
    }).then((r) => r.profile),
  handBackBrowser: (id: string) =>
    apiFetch<{ profile: BrowserProfileRecord }>(`/api/browser/profiles/${encodeURIComponent(id)}/hand-back`, {
      method: 'POST',
    }).then((r) => r.profile),
  openBrowserTab: (id: string, opts?: { url?: string; pinned?: boolean }) =>
    apiFetch<{ profile: BrowserProfileRecord }>(`/api/browser/profiles/${encodeURIComponent(id)}/tabs`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    }).then((r) => r.profile),
  switchBrowserTab: (id: string, tabId: string) =>
    apiFetch<{ profile: BrowserProfileRecord }>(`/api/browser/profiles/${encodeURIComponent(id)}/tabs/${encodeURIComponent(tabId)}/switch`, {
      method: 'POST',
    }).then((r) => r.profile),
  pinBrowserTab: (id: string, tabId: string, pinned: boolean) =>
    apiFetch<{ profile: BrowserProfileRecord }>(`/api/browser/profiles/${encodeURIComponent(id)}/tabs/${encodeURIComponent(tabId)}/pin`, {
      method: 'POST',
      body: JSON.stringify({ pinned }),
    }).then((r) => r.profile),
  closeBrowserTab: (id: string, tabId: string) =>
    apiFetch<{ profile: BrowserProfileRecord | null }>(`/api/browser/profiles/${encodeURIComponent(id)}/tabs/${encodeURIComponent(tabId)}`, {
      method: 'DELETE',
    }).then((r) => r.profile),
  closeTempBrowserTabs: (id: string) =>
    apiFetch<{ closed: number; profile: BrowserProfileRecord | null }>(`/api/browser/profiles/${encodeURIComponent(id)}/tabs/close-temp`, {
      method: 'POST',
    }),
  browserBack: (id: string) =>
    apiFetch<{ profile: BrowserProfileRecord }>(`/api/browser/profiles/${encodeURIComponent(id)}/back`, { method: 'POST' }).then((r) => r.profile),
  browserForward: (id: string) =>
    apiFetch<{ profile: BrowserProfileRecord }>(`/api/browser/profiles/${encodeURIComponent(id)}/forward`, { method: 'POST' }).then((r) => r.profile),
  browserReload: (id: string) =>
    apiFetch<{ profile: BrowserProfileRecord }>(`/api/browser/profiles/${encodeURIComponent(id)}/reload`, { method: 'POST' }).then((r) => r.profile),
  resumeBrowser: (id: string) =>
    apiFetch<{ profile: BrowserProfileRecord }>(`/api/browser/profiles/${encodeURIComponent(id)}/resume`, {
      method: 'POST',
    }).then((r) => r.profile),
  stopBrowser: (id: string) =>
    apiFetch<{ profile: BrowserProfileRecord }>(`/api/browser/profiles/${encodeURIComponent(id)}/stop`, {
      method: 'POST',
    }).then((r) => r.profile),

  // Teach a Task Recorder
  listTeachRecordings: () =>
    apiFetch<{ recordings: TeachRecordingRecord[] }>('/api/teach').then((r) => r.recordings),
  startTeachRecording: (input: StartTeachInput) =>
    apiFetch<{ recording: TeachRecordingRecord }>('/api/teach/start', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.recording),
  stopTeachRecording: (id: string, opts?: { channelId?: string; postToChat?: boolean; name?: string }) =>
    apiFetch<{ recording: TeachRecordingRecord }>(`/api/teach/${encodeURIComponent(id)}/stop`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    }).then((r) => r.recording),
  cancelTeachRecording: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/teach/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  dismissTeachDraft: (id: string, channelId?: string) =>
    apiFetch<{ ok: boolean }>(`/api/teach/${encodeURIComponent(id)}/dismiss`, {
      method: 'POST',
      body: JSON.stringify({ channelId }),
    }),
  saveTeachSkill: (id: string, input: SaveTeachSkillInput) =>
    apiFetch<{ recording: TeachRecordingRecord; skillFilename: string; routineId?: string }>(
      `/api/teach/${encodeURIComponent(id)}/save`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    ),
  deleteTeachRecording: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/teach/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listTaughtSkills: (agentId: string) =>
    apiFetch<{ skills: TaughtSkillWorkflow[] }>(
      `/api/agents/${encodeURIComponent(agentId)}/taught-skills`,
    ).then((r) => r.skills),
  updateTaughtSkill: (agentId: string, skillName: string, patch: UpdateTaughtSkillWorkflowInput) =>
    apiFetch<{ skill: SkillFile; workflow: TaughtSkillWorkflow }>(
      `/api/agents/${encodeURIComponent(agentId)}/taught-skills/${encodeURIComponent(skillName)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    ).then((r) => r.workflow),
  replayTaughtSkill: (agentId: string, skillName: string, input?: ReplayTaughtSkillInput) =>
    apiFetch<ReplayTaughtSkillResult>(
      `/api/agents/${encodeURIComponent(agentId)}/taught-skills/${encodeURIComponent(skillName)}/replay`,
      {
        method: 'POST',
        body: JSON.stringify(input ?? {}),
      },
    ),

  // Shared Structured Tables
  listTables: () => apiFetch<{ tables: SharedTableRecord[] }>('/api/tables').then((r) => r.tables),
  createTable: (input: CreateSharedTableInput) =>
    apiFetch<{ table: SharedTableRecord }>('/api/tables', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.table),
  updateTable: (id: string, patch: UpdateSharedTableInput) =>
    apiFetch<{ table: SharedTableRecord }>(`/api/tables/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }).then((r) => r.table),
  sweepTables: (input: SweepTablesInput) =>
    apiFetch<SweepTablesResult>('/api/tables/sweep', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  deleteTable: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/tables/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listTableRows: (tableId: string) =>
    apiFetch<{ table: SharedTableRecord; rows: SharedRowRecord[] }>(`/api/tables/${encodeURIComponent(tableId)}/rows`),
  upsertTableRow: (tableId: string, input: UpsertSharedRowInput) =>
    apiFetch<{ row: SharedRowRecord }>(`/api/tables/${encodeURIComponent(tableId)}/rows`, {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.row),
  deleteTableRow: (tableId: string, rowId: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/tables/${encodeURIComponent(tableId)}/rows/${encodeURIComponent(rowId)}`,
      { method: 'DELETE' },
    ),

  // Agent-Maintained Dashboards
  listDashboards: () => apiFetch<{ dashboards: DashboardRecord[] }>('/api/dashboards').then((r) => r.dashboards),
  getDashboard: (idOrSlug: string) =>
    apiFetch<DashboardDetailResponse>(`/api/dashboards/${encodeURIComponent(idOrSlug)}`),
  createDashboard: (input: CreateDashboardInput) =>
    apiFetch<{ dashboard: DashboardRecord }>('/api/dashboards', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.dashboard),
  updateDashboard: (idOrSlug: string, patch: UpdateDashboardInput) =>
    apiFetch<{ dashboard: DashboardRecord }>(`/api/dashboards/${encodeURIComponent(idOrSlug)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }).then((r) => r.dashboard),
  upsertDashboardWidget: (idOrSlug: string, widget: DashboardWidgetInput) =>
    apiFetch<{ dashboard: DashboardRecord; widget: DashboardWidget }>(
      `/api/dashboards/${encodeURIComponent(idOrSlug)}/widgets`,
      {
        method: 'POST',
        body: JSON.stringify({ widget }),
      },
    ),
  deleteDashboardWidget: (idOrSlug: string, widgetId: string) =>
    apiFetch<{ dashboard: DashboardRecord }>(
      `/api/dashboards/${encodeURIComponent(idOrSlug)}/widgets/${encodeURIComponent(widgetId)}`,
      { method: 'DELETE' },
    ).then((r) => r.dashboard),
  deleteDashboard: (idOrSlug: string) =>
    apiFetch<{ ok: boolean }>(`/api/dashboards/${encodeURIComponent(idOrSlug)}`, {
      method: 'DELETE',
    }),

  // Telemetry Analytics & Remote Access
  getAnalytics: (params?: { range?: '24h' | '7d' | '30d' | 'all'; billing?: 'all' | BillingMode }) => {
    const qs = new URLSearchParams();
    if (params?.range) qs.set('range', params.range);
    if (params?.billing) qs.set('billing', params.billing);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<TelemetryAnalytics>(`/api/telemetry/analytics${suffix}`);
  },
  // Channel Queue & Mid-Run Steering
  listChannelQueue: (channelId: string) =>
    apiFetch<{ items: QueuedMessageRecord[]; activeTurn: boolean }>(
      `/api/channels/${encodeURIComponent(channelId)}/queue`,
    ),
  enqueueOrSteerMessage: (
    channelId: string,
    content: string,
    attachmentIds: string[] = [],
    mode: QueuedMessageMode = 'queue',
  ) =>
    apiFetch<{ queued: boolean; item?: QueuedMessageRecord; queue: QueuedMessageRecord[] }>(
      `/api/channels/${encodeURIComponent(channelId)}/queue`,
      {
        method: 'POST',
        body: JSON.stringify({ content, attachmentIds, mode }),
      },
    ),
  resendMessage: (channelId: string, messageId: string, mode: QueuedMessageMode = 'queue') =>
    apiFetch<{ queued: boolean; item?: QueuedMessageRecord; queue: QueuedMessageRecord[] }>(
      `/api/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}/resend`,
      {
        method: 'POST',
        body: JSON.stringify({ mode }),
      },
    ),
  updateQueuedMessage: (
    channelId: string,
    queuedId: string,
    patch: { content?: string; mode?: QueuedMessageMode; direction?: 'up' | 'down' },
  ) =>
    apiFetch<{ items: QueuedMessageRecord[] }>(
      `/api/channels/${encodeURIComponent(channelId)}/queue/${encodeURIComponent(queuedId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    ),
  removeQueuedMessage: (channelId: string, queuedId: string) =>
    apiFetch<{ items: QueuedMessageRecord[] }>(
      `/api/channels/${encodeURIComponent(channelId)}/queue/${encodeURIComponent(queuedId)}`,
      { method: 'DELETE' },
    ),
  getRemoteAccess: () =>
    apiFetch<{ settings: RemoteAccessSettings }>('/api/settings/remote-access').then((r) => r.settings),
  updateRemoteAccess: (input: Partial<UpdateRemoteAccessInput>) =>
    apiFetch<{ settings: RemoteAccessSettings; generatedToken: string | null }>('/api/settings/remote-access', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  getCloudflareTunnelStatus: (refresh = false) =>
    apiFetch<{ tunnel: CloudflareTunnelStatus }>(
      refresh ? '/api/settings/cloudflare-tunnel?refresh=true' : '/api/settings/cloudflare-tunnel',
    ).then((r) => r.tunnel),
  startCloudflareTunnel: (input: StartCloudflareTunnelInput) =>
    apiFetch<{ tunnel: CloudflareTunnelStatus }>('/api/settings/cloudflare-tunnel/start', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.tunnel),
  stopCloudflareTunnel: () =>
    apiFetch<{ tunnel: CloudflareTunnelStatus }>('/api/settings/cloudflare-tunnel/stop', {
      method: 'POST',
      body: JSON.stringify({}),
    }).then((r) => r.tunnel),
  updateCloudflareTunnelConfig: (input: UpdateCloudflareTunnelConfigInput) =>
    apiFetch<{ tunnel: CloudflareTunnelStatus }>('/api/settings/cloudflare-tunnel/config', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.tunnel),

  // Unified Global Settings, Backgrounds, Disk Usage & Backups
  getGlobalSettings: () =>
    apiFetch<{ settings: GlobalSettings; backgrounds: BackgroundAssetRecord[]; compactionStatus: AgentCompactionStatus[] }>(
      '/api/settings/global',
    ),
  patchGlobalSettings: (patch: GlobalSettingsPatch) =>
    apiFetch<{ settings: GlobalSettings; compactionStatus: AgentCompactionStatus[] }>('/api/settings/global', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  resetGlobalSettings: (section?: GlobalSettingsSection) =>
    apiFetch<{ settings: GlobalSettings; compactionStatus: AgentCompactionStatus[] }>('/api/settings/global/reset', {
      method: 'POST',
      body: JSON.stringify(section ? { section } : {}),
    }),
  uploadBackground: (input: { filename: string; mimeType: string; dataBase64: string }) =>
    apiFetch<{ asset: BackgroundAssetRecord }>('/api/settings/backgrounds', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.asset),
  deleteBackground: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/settings/backgrounds/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getDiskUsage: () => apiFetch<DiskUsageBreakdown>('/api/settings/disk-usage'),
  runBackupNow: () =>
    apiFetch<{ ok: boolean; backupPath: string; settingsPath: string; sizeBytes: number; createdAt: string }>(
      '/api/settings/backup-now',
      { method: 'POST' },
    ),
  exportGlobalSettings: () =>
    apiFetch<{ exportedAt: string; version: string; settings: GlobalSettings }>('/api/settings/global/export'),
  importGlobalSettings: (settings: GlobalSettings) =>
    apiFetch<{ settings: GlobalSettings; compactionStatus: AgentCompactionStatus[] }>('/api/settings/global/import', {
      method: 'POST',
      body: JSON.stringify({ settings }),
    }),

  // Per-Agent Fresh Chat, Session History, Delete Chat & Manual Compaction
  getAgentSessions: (agentId: string, q?: string) => {
    const qs = q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    return apiFetch<AgentSessionsSnapshot>(`/api/agents/${encodeURIComponent(agentId)}/sessions${qs}`);
  },
  startFreshChat: (agentId: string, input?: Partial<FreshChatInput>) =>
    apiFetch<{
      activeSession: AgentSessionRecord;
      archivedSession: AgentSessionRecord | null;
      contextUsage: AgentSessionsSnapshot['contextUsage'];
    }>(`/api/agents/${encodeURIComponent(agentId)}/sessions/fresh`, {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
    }),
  compactAgentSession: (agentId: string, input?: Partial<CompactSessionInput>) =>
    apiFetch<CompactSessionResult>(`/api/agents/${encodeURIComponent(agentId)}/sessions/current/compact`, {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
    }),
  getSessionMessages: (agentId: string, sessionId: string) =>
    apiFetch<{ session: AgentSessionRecord; messages: MessageRecord[] }>(
      `/api/agents/${encodeURIComponent(agentId)}/sessions/${encodeURIComponent(sessionId)}/messages`,
    ),
  activateAgentSession: (agentId: string, sessionId: string) =>
    apiFetch<{ activeSession: AgentSessionRecord; contextUsage: AgentSessionsSnapshot['contextUsage'] }>(
      `/api/agents/${encodeURIComponent(agentId)}/sessions/${encodeURIComponent(sessionId)}/activate`,
      { method: 'POST' },
    ),
  // ── Feedback Hub (Bug Reports & Feature Requests) ────────────────────────
  listFeedbackReports: (params?: {
    kind?: FeedbackKind;
    status?: FeedbackStatus;
    agentId?: string;
    q?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.kind) qs.set('kind', params.kind);
    if (params?.status) qs.set('status', params.status);
    if (params?.agentId) qs.set('agentId', params.agentId);
    if (params?.q) qs.set('q', params.q);
    if (params?.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ reports: FeedbackReportRecord[]; openCount: number }>(`/api/feedback${suffix}`);
  },
  createFeedbackReport: (input: CreateFeedbackReportInput) =>
    apiFetch<{ report: FeedbackReportRecord; markdown: string }>('/api/feedback', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  getFeedbackReport: (id: string) =>
    apiFetch<{ report: FeedbackReportRecord; markdown: string }>(`/api/feedback/${encodeURIComponent(id)}`),
  updateFeedbackReport: (id: string, input: UpdateFeedbackReportInput) =>
    apiFetch<{ report: FeedbackReportRecord }>(`/api/feedback/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  deleteFeedbackReport: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/feedback/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  submitFeedbackToGitHub: (id: string, repo?: string) =>
    apiFetch<{ report: FeedbackReportRecord; issueUrl: string; issueNumber: number | null }>(
      `/api/feedback/${encodeURIComponent(id)}/github`,
      {
        method: 'POST',
        body: JSON.stringify({ repo }),
      },
    ),
  markFeedbackCompletionSeen: (id: string) =>
    apiFetch<{ ok: boolean; report: FeedbackReportRecord; unseenCompletedCount: number }>(
      `/api/feedback/${encodeURIComponent(id)}/mark-seen`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
    ),
  markAllFeedbackCompletionsSeen: (input?: MarkFeedbackCompletionSeenInput) =>
    apiFetch<{ ok: boolean; markedCount: number; unseenCompletedCount: number }>(
      '/api/feedback/mark-all-seen',
      {
        method: 'POST',
        body: JSON.stringify(input ?? { markAll: true }),
      },
    ),

  deleteAgentSession: (agentId: string, sessionId: string) =>
    apiFetch<{
      ok: boolean;
      deleted: boolean;
      activeSession: AgentSessionRecord;
      contextUsage: AgentSessionsSnapshot['contextUsage'];
    }>(`/api/agents/${encodeURIComponent(agentId)}/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    }),

  // Pluggable Sandbox Providers (Tier 1 / Tier 2 / Tier 3)
  getSandboxProviders: () => apiFetch<SandboxRegistrySnapshot>('/api/sandboxes/providers'),
  updateSandboxPolicy: (patch: Partial<SandboxPolicySettings>) =>
    apiFetch<SandboxRegistrySnapshot>('/api/sandboxes/policy', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  stopAllSandboxes: () =>
    apiFetch<{ ok: boolean; stopped: number }>('/api/sandboxes/stop-all', { method: 'POST' }),
  startContainerEngine: (
    input?:
      | 'oci-podman'
      | 'oci-containerd'
      | {
          providerId?: 'oci-podman' | 'oci-containerd';
          waitForReady?: boolean;
          timeoutMs?: number;
        },
  ) => {
    const body =
      typeof input === 'string'
        ? { providerId: input }
        : input
          ? {
              ...(input.providerId ? { providerId: input.providerId } : {}),
              ...(input.waitForReady !== undefined ? { waitForReady: input.waitForReady } : {}),
              ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
            }
          : {};
    return apiFetch<{
      ok?: boolean;
      started: boolean;
      ready?: boolean;
      alreadyRunning?: boolean;
      providerId: string | null;
      engineName?: string | null;
      engineInstalled?: boolean;
      elapsedMs?: number;
      message?: string;
      error?: string;
      health?: ContainerEngineHealthStatus;
      sandboxSnapshot?: SandboxRegistrySnapshot;
    }>('/api/environments/engine/start', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  // On-Demand Isolated Desktop Containers
  getContainerEngineHealth: () => apiFetch<ContainerEngineHealthStatus>('/api/desktops/health'),
  listDesktops: () => apiFetch<{ desktops: DesktopContainerState[] }>('/api/desktops').then((r) => r.desktops),
  getDesktopState: (agentId: string) =>
    apiFetch<{ desktop: DesktopContainerState }>(`/api/desktops/${encodeURIComponent(agentId)}`).then((r) => r.desktop),
  wakeDesktop: (agentId: string, opts?: { autoStartEngine?: boolean }) =>
    apiFetch<{ desktop: DesktopContainerState }>(
      `/api/desktops/${encodeURIComponent(agentId)}/wake`,
      opts?.autoStartEngine
        ? { method: 'POST', body: JSON.stringify({ autoStartEngine: true }) }
        : { method: 'POST' },
    ).then((r) => r.desktop),
  sleepDesktop: (agentId: string) =>
    apiFetch<{ desktop: DesktopContainerState | null }>(`/api/desktops/${encodeURIComponent(agentId)}/sleep`, { method: 'POST' }).then((r) => r.desktop),
  takeOverDesktop: (agentId: string) =>
    apiFetch<{ desktop: DesktopContainerState }>(`/api/desktops/${encodeURIComponent(agentId)}/takeover`, { method: 'POST' }).then((r) => r.desktop),
  handBackDesktop: (agentId: string) =>
    apiFetch<{ desktop: DesktopContainerState }>(`/api/desktops/${encodeURIComponent(agentId)}/hand-back`, { method: 'POST' }).then((r) => r.desktop),
  sendDesktopInput: (agentId: string, payload: Record<string, unknown>) =>
    apiFetch<{ forwarded: boolean; reason?: string }>(`/api/desktops/${encodeURIComponent(agentId)}/input`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  resizeDesktop: (agentId: string, width: number, height: number) =>
    apiFetch<{ ok: boolean; width: number; height: number; detail?: string }>(
      `/api/desktops/${encodeURIComponent(agentId)}/resize`,
      {
        method: 'POST',
        body: JSON.stringify({ width, height }),
      },
    ),
  stopAllDesktops: () =>
    apiFetch<{ ok: boolean; stopped: number }>('/api/desktops/stop-all', { method: 'POST' }),
  getDesktopImageStatus: () => apiFetch<DesktopImageBuildStatus>('/api/desktops/image/status'),
  buildDesktopImage: () =>
    apiFetch<DesktopImageBuildStatus>('/api/desktops/image/build', { method: 'POST' }),
  writeRecommendedWslConfig: (overwrite = false) =>
    apiFetch<{ path: string; wrote: boolean }>('/api/environments/setup/wslconfig', {
      method: 'POST',
      body: JSON.stringify({ overwrite }),
    }),
  launchPrerequisitesSetup: () =>
    apiFetch<{ launched: boolean; scriptPath?: string; error?: string }>('/api/environments/setup/prerequisites', {
      method: 'POST',
    }),
  installAntigravityCli: () =>
    apiFetch<{ ok: boolean; installed: boolean; path: string | null; version: string | null; output: string }>(
      '/api/providers/install-agy',
      { method: 'POST' },
    ),
  listProviderCliInstalls: () =>
    apiFetch<{ sessions: ProviderCliInstallSession[] }>('/api/providers/cli-install').then(
      (r) => r.sessions,
    ),
  startProviderCliInstall: (family: ProviderFamily) =>
    apiFetch<{ session: ProviderCliInstallSession }>(
      `/api/providers/cli-install/${encodeURIComponent(family)}`,
      { method: 'POST' },
    ).then((r) => r.session),
  getProviderCliInstallStatus: (family: ProviderFamily) =>
    apiFetch<{ session: ProviderCliInstallSession | null }>(
      `/api/providers/cli-install/${encodeURIComponent(family)}`,
    ).then((r) => r.session),
  cancelProviderCliInstall: (family: ProviderFamily) =>
    apiFetch<{ cancelled: boolean; session: ProviderCliInstallSession | null }>(
      `/api/providers/cli-install/${encodeURIComponent(family)}/cancel`,
      { method: 'POST' },
    ),
  getSubscriptionUsage: () =>
    apiFetch<{ subscriptions: SubscriptionUsageSummary[]; dataSource: 'local_telemetry' }>(
      '/api/providers/subscription-usage',
    ),
  getProviderCliUpdates: () =>
    apiFetch<{ updates: ProviderCliUpdateStatus[]; outdatedCount: number; lastCheckedAt: string | null }>(
      '/api/providers/cli-updates',
    ),
  checkProviderCliUpdates: (family?: ProviderFamily) =>
    apiFetch<{ updates: ProviderCliUpdateStatus[]; outdatedCount: number; lastCheckedAt: string | null }>(
      '/api/providers/cli-updates/check',
      {
        method: 'POST',
        body: JSON.stringify(family ? { family } : {}),
      },
    ),
  applyProviderCliUpdate: (family: ProviderFamily, force = false) =>
    apiFetch<{ session: ProviderCliInstallSession }>(
      `/api/providers/cli-updates/${encodeURIComponent(family)}/apply`,
      {
        method: 'POST',
        body: JSON.stringify({ force }),
      },
    ).then((r) => r.session),

  // Native Composio Connector
  getComposioStatus: (refresh = false) =>
    apiFetch<{ status: ComposioStatusSnapshot }>(
      `/api/connectors/composio/status${refresh ? '?refresh=true' : ''}`,
    ).then((r) => r.status),
  startComposioBrowserAuth: (scope: 'project' | 'user' = 'user') =>
    apiFetch<{ session: ComposioBrowserAuthSession }>('/api/connectors/composio/auth/start', {
      method: 'POST',
      body: JSON.stringify({ scope }),
    }).then((r) => r.session),
  getComposioBrowserAuthStatus: () =>
    apiFetch<{ session: ComposioBrowserAuthSession | null; status: ComposioStatusSnapshot }>(
      '/api/connectors/composio/auth/status',
    ),
  cancelComposioBrowserAuth: () =>
    apiFetch<{ session: ComposioBrowserAuthSession | null }>('/api/connectors/composio/auth/cancel', {
      method: 'POST',
    }).then((r) => r.session),
  saveComposioApiKey: (apiKey: string) =>
    apiFetch<{ status: ComposioStatusSnapshot }>('/api/connectors/composio/api-key', {
      method: 'POST',
      body: JSON.stringify({ apiKey }),
    }).then((r) => r.status),
  updateComposioConfig: (patch: Partial<ComposioSettings>) =>
    apiFetch<{ status: ComposioStatusSnapshot }>('/api/connectors/composio/config', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }).then((r) => r.status),
  testComposioConnection: () =>
    apiFetch<{ status: ComposioStatusSnapshot }>('/api/connectors/composio/test', {
      method: 'POST',
    }).then((r) => r.status),
  disconnectComposio: () =>
    apiFetch<{ status: ComposioStatusSnapshot }>('/api/connectors/composio/disconnect', {
      method: 'POST',
    }).then((r) => r.status),
  listComposioToolkits: (opts?: { search?: string; category?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (opts?.search) qs.set('search', opts.search);
    if (opts?.category) qs.set('category', opts.category);
    if (opts?.limit) qs.set('limit', String(opts.limit));
    const q = qs.toString();
    return apiFetch<{ toolkits: ComposioToolkitRecord[] }>(
      `/api/connectors/composio/toolkits${q ? `?${q}` : ''}`,
    ).then((r) => r.toolkits);
  },
  listComposioAccounts: (toolkitSlug?: string) =>
    apiFetch<{ accounts: ComposioConnectedAccountRecord[] }>(
      `/api/connectors/composio/accounts${toolkitSlug ? `?toolkitSlug=${encodeURIComponent(toolkitSlug)}` : ''}`,
    ).then((r) => r.accounts),
  connectComposioToolkit: (input: { toolkitSlug: string; authConfigId?: string; callbackUrl?: string }) =>
    apiFetch<{ link: ComposioConnectLinkResult; status: ComposioStatusSnapshot }>(
      '/api/connectors/composio/accounts/connect',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    ),
  deleteComposioAccount: (id: string) =>
    apiFetch<{ ok: boolean; status: ComposioStatusSnapshot }>(
      `/api/connectors/composio/accounts/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
  searchComposioTools: (opts?: { toolkitSlug?: string; query?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (opts?.toolkitSlug) qs.set('toolkitSlug', opts.toolkitSlug);
    if (opts?.query) qs.set('query', opts.query);
    if (opts?.limit) qs.set('limit', String(opts.limit));
    const q = qs.toString();
    return apiFetch<{ tools: ComposioToolRecord[] }>(
      `/api/connectors/composio/tools${q ? `?${q}` : ''}`,
    ).then((r) => r.tools);
  },
  createComposioSession: (input?: { toolkits?: string[]; registerMcpServer?: boolean }) =>
    apiFetch<{ session: ComposioSessionResult }>('/api/connectors/composio/session', {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
    }).then((r) => r.session),
};

export function subscribeSettingsWs(onSettings: (settings: GlobalSettings) => void): () => void {
  let disposed = false;
  let ws: WebSocket | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = () => {
    if (disposed) return;
    try {
      ws = new WebSocket(buildWsUrl('/ws/events'));
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as { type?: string; data?: GlobalSettings };
          if ((msg.type === 'settings:updated' || msg.type === 'settings:init') && msg.data) {
            onSettings(msg.data);
          }
        } catch {
          // ignore malformed message
        }
      };
      ws.onclose = () => {
        if (disposed) return;
        retryTimer = setTimeout(connect, 3000);
      };
      ws.onerror = () => {
        // onclose handles retry
      };
    } catch {
      retryTimer = setTimeout(connect, 3000);
    }
  };

  connect();
  return () => {
    disposed = true;
    if (retryTimer) clearTimeout(retryTimer);
    ws?.close();
  };
}

const SSE_EVENT_TYPE_MAP: Record<SseEvent['type'], true> = {
  telemetry_snapshot: true,
  agent_status: true,
  agent_created: true,
  agent_updated: true,
  provider_telemetry: true,
  message_created: true,
  message_updated: true,
  message_delta: true,
  message_completed: true,
  status_change: true,
  thinking_delta: true,
  tool_start: true,
  tool_output: true,
  tool_end: true,
  approval_wait: true,
  turn_summary: true,
  job_updated: true,
  audit_logged: true,
  approval_requested: true,
  approval_resolved: true,
  approval_grants_updated: true,
  tool_activity: true,
  mcp_status: true,
  notification: true,
  routine_updated: true,
  browser_state: true,
  teach_step_recorded: true,
  teach_recording_updated: true,
  teach_recording_removed: true,
  channel_created: true,
  channel_updated: true,
  channel_deleted: true,
  channel_cleared: true,
  dashboard_updated: true,
  dashboard_deleted: true,
  table_updated: true,
  env_activity: true,
  env_file_changed: true,
  terminal_state: true,
  desktop_state: true,
  desktop_image_build: true,
  desktop_takeover_requested: true,
  settings_updated: true,
  session_changed: true,
  channel_queue_updated: true,
  turn_steered: true,
  feedback_created: true,
  feedback_updated: true,
  feedback_deleted: true,
  agent_inbox_updated: true,
  agent_message_delivery: true,
  skill_proposed: true,
  memory_auto_captured: true,
  skill_revision_proposed: true,
  bridge_status_updated: true,
  workflow_run_updated: true,
  error: true,
};

export function subscribeSse(onEvent: (event: SseEvent) => void, onStatus?: (connected: boolean) => void): () => void {
  const token = getAuthToken();
  const baseUrl = resolveApiUrl('/api/events');
  const url = token ? `${baseUrl}?token=${encodeURIComponent(token)}` : baseUrl;
  const es = new EventSource(url);

  const eventTypes = Object.keys(SSE_EVENT_TYPE_MAP) as SseEvent['type'][];

  for (const t of eventTypes) {
    es.addEventListener(t, (ev: Event) => {
      const msg = ev as MessageEvent<string>;
      try {
        onEvent(JSON.parse(msg.data) as SseEvent);
      } catch {
        // ignore malformed event
      }
    });
  }

  es.onopen = () => onStatus?.(true);
  es.onerror = () => onStatus?.(false);

  return () => {
    es.close();
  };
}
