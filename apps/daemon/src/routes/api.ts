import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {} from '@fastify/rate-limit';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  APP_VERSION,
  APPROVAL_TIER_METADATA,
  ApprovalStatusSchema,
  AvatarStateFrameStateSchema,
  BrowserInteractInputSchema,
  CHANGELOG,
  type ChangelogEntry,
  CompactSessionInputSchema,
  countUnseenCompletedFeedbackReports,
  CreateAgentInputSchema,
  CreateApprovalGrantInputSchema,
  CreateBrowserProfileInputSchema,
  CreateChannelInputSchema,
  CreateChatBridgeInputSchema,
  UpdateChannelInputSchema,
  CreateDashboardInputSchema,
  CreateFeedbackReportInputSchema,
  CreateMcpServerInputSchema,
  CreateMemoryItemInputSchema,
  CreateProviderInputSchema,
  CreateRoutineInputSchema,
  CreateSharedTableInputSchema,
  CreateVaultEntryInputSchema,
  CreateWebhookInputSchema,
  FeedbackKindSchema,
  FeedbackStatusSchema,
  FreshChatInputSchema,
  GlobalSettingsPatchSchema,
  GlobalSettingsSchema,
  GlobalSettingsSectionSchema,
  ImportAgentInputSchema,
  MarkFeedbackCompletionSeenInputSchema,
  MarkdownContentInputSchema,
  PairDeviceInputSchema,
  parseTaughtSkillWorkflowBlock,
  ProviderFamilySchema,
  ReplayTaughtSkillInputSchema,
  ResolveApprovalInputSchema,
  resolveApprovalModeWithSource,
  resolveEffectiveCompactionPolicy,
  SandboxPolicySettingsPatchSchema,
  SaveTeachSkillInputSchema,
  SendMessageInputSchema,
  SetAgentApprovalModeInputSchema,
  StartCloudflareTunnelInputSchema,
  StartTeachInputSchema,
  SweepTablesInputSchema,
  UpdateAgentInputSchema,
  UpdateChatBridgeInputSchema,
  UpdateCloudflareTunnelConfigInputSchema,
  UpdateDashboardInputSchema,
  UpdateFeedbackReportInputSchema,
  UpdateMcpServerInputSchema,
  UpdateMemoryItemInputSchema,
  UpdateProviderInputSchema,
  UpdateRemoteAccessInputSchema,
  UpdateSharedTableInputSchema,
  UpdateRoutineInputSchema,
  UpdateTaughtSkillWorkflowInputSchema,
  UpdateVaultEntryInputSchema,
  UpdateWebhookInputSchema,
  UploadAttachmentInputSchema,
  UploadBackgroundInputSchema,
  UpsertAgentMcpBindingInputSchema,
  UpsertDashboardWidgetInputSchema,
  UpsertSharedRowInputSchema,
  WorkflowDefinitionSchema,
  type AgentBrainSnapshot,
  type AgentCompactionStatus,
  type AgentContextUsage,
  type AuthStatusResponse,
  type BillingMode,
  type DiskUsageBreakdown,
  type FeedbackCompletionNotification,
  type PairDeviceResponse,
  type PairingSessionPayload,
  type PairingSessionResponse,
  type QueuedMessageMode,
  type RemoteAccessSettings,
  type SseEvent,
} from '@command-center/shared';
import { computeNextRun, parseCronExpression } from '../automation/cronParser.js';
import type { EventWaitRegistry } from '../automation/eventWaitRegistry.js';
import type { RoutineScheduler } from '../automation/routineScheduler.js';
import type { ChatBridgeManager } from '../bridges/chatBridgeManager.js';
import type { WorkflowEngine } from '../workflows/workflowEngine.js';
import { MAX_VOICE_AUDIO_BYTES, type LocalVoiceService } from '../voice/localVoiceService.js';
import { resolveRepoRoot } from '../config/config.js';
import { generateWebhookSecret, hashWebhookSecret } from '../automation/webhookRouter.js';
import type { BrowserManager } from '../browser/browserManager.js';
import type { TeachRecorder } from '../browser/teachRecorder.js';
import { persistRemoteAccessConfig, readPersistedBindHost, type DaemonConfig } from '../config/config.js';
import { COMPOSIO_VAULT_HANDLE, type ComposioService } from '../connectors/composioService.js';
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  clearDeviceLastSeenCache,
  hashDeviceToken,
  isAllowedCorsOrigin,
  isRequestAuthorized,
  isSecureRequest,
  safeEqual,
} from './remoteAuth.js';
import type { CommandCenterStore } from '../db/database.js';
import type { ContainerDesktopRuntime } from '../env/containerDesktopRuntime.js';
import type { EnvironmentRuntime } from '../env/environmentRuntime.js';
import { PolicyLockedError, type SandboxRegistry } from '../env/sandboxRegistry.js';
import type { McpHub } from '../mcp/mcpHub.js';
import type { CloudflareTunnelController } from '../network/cloudflareTunnelController.js';
import type { AuthFlowManager } from '../providers/authFlowManager.js';
import type { CliInstallManager } from '../providers/cliInstallManager.js';
import type { CliUpdateChecker } from '../providers/cliUpdateChecker.js';
import type { ModelRouter } from '../providers/modelRouter.js';
import { OPENCODE_FREE_MODELS } from '../providers/openCodeApiAdapter.js';
import { getFamilyMeta, getProviderFamily, providerVaultHandle } from '../providers/providerCatalog.js';
import { probeCliRuntime } from '../providers/processUtils.js';
import { AgentImportError, importExternalAgent } from '../runtime/agentImporter.js';
import { AgentProvisionError, provisionAgent } from '../runtime/agentProvisioner.js';
import type { EventBus } from '../runtime/eventBus.js';
import {
  buildPrefilledGitHubIssueUrl,
  collectSanitizedDiagnostics,
  formatFeedbackMarkdown,
  resolveEffectiveRelayUrl,
  sanitizeFeedbackField,
  submitFeedbackToGitHub,
  validateFeedbackRelayUrl,
} from '../runtime/feedbackService.js';
import type { AgentOrchestrator } from '../runtime/orchestrator.js';
import {
  buildStructuredCompactionSummary,
  compactActiveSession,
  computeAgentContextUsage,
  sliceUncompactedMessages,
} from '../runtime/sessionCompactor.js';
import { extractSafeTextPreview, SandboxViolationError, type WorkspaceManager } from '../runtime/workspaceManager.js';
import type { ApprovalGate } from '../safety/approvalGate.js';
import {
  BROWSER_INTERACTION_GRANT_TOOLS,
  DEFAULT_BUILTIN_TOOLS,
  isStandingGrantEligible,
  normalizeAgentToolPolicy,
  resolveEffectiveApprovalMode,
  VAULT_LOGIN_GRANT_TOOLS,
} from '../safety/policyEngine.js';
import { classifyToolRisk } from '../safety/riskClassifier.js';
import { BUILTIN_TOOL_CATALOG, validateDashboardWidgetTableBinding } from '../tools/builtinTools.js';
import type { VaultService } from '../vault/vaultService.js';

const VIRTUAL_ADAPTER_PATTERN =
  /vethernet|wsl|hyper-v|default switch|docker|podman|loopback|vmware|virtualbox|vboxnet|virbr|br-|veth|bluetooth|local area connection\*|zerotier|wireguard|\bwg\d*\b|nordlynx|openvpn|\btap\d*\b|hamachi|radmin/i;
const PRIMARY_LAN_ADAPTER_PATTERN = /^(wi-?fi|wireless|wlan\d*|ethernet|en\d+|eth\d+|enp\d)/i;
export const MAX_PAIRING_CANDIDATE_URLS = 5;
const MAX_PAIRING_QR_BYTES = 650;
const SAFE_HOSTNAME_PATTERN = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i;
const TAILSCALE_DETECT_TTL_MS = 30_000;
let tailscaleUrlCache: { value: string | null; expiresAt: number } | null = null;

function stripTrailingChar(value: string, ch: string): string {
  const code = ch.charCodeAt(0);
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === code) end -= 1;
  return value.slice(0, end);
}

export function isVirtualAdapterName(name: string): boolean {
  return VIRTUAL_ADAPTER_PATTERN.test(name);
}

export function capPairingCandidateUrls(
  candidates: readonly string[],
  maxCount = MAX_PAIRING_CANDIDATE_URLS,
): string[] {
  const capped: string[] = [];
  for (const raw of candidates) {
    if (capped.length >= maxCount) break;
    const trimmed = stripTrailingChar(raw.trim(), '/');
    if (!trimmed || capped.includes(trimmed)) continue;
    capped.push(trimmed);
  }
  return capped;
}

export function parseTailscaleDnsUrl(jsonText: string): string | null {
  try {
    const parsed = JSON.parse(jsonText) as { Self?: { DNSName?: unknown; Online?: unknown } } | null;
    const self = parsed?.Self;
    if (!self || self.Online === false) return null;
    if (typeof self.DNSName !== 'string') return null;
    const dnsName = stripTrailingChar(self.DNSName.trim(), '.');
    if (!dnsName || dnsName.includes('..') || !SAFE_HOSTNAME_PATTERN.test(dnsName)) {
      return null;
    }
    return `https://${dnsName}`;
  } catch {
    return null;
  }
}

export async function detectTailscaleHttpsUrl(): Promise<string | null> {
  const now = Date.now();
  if (tailscaleUrlCache && now < tailscaleUrlCache.expiresAt) {
    return tailscaleUrlCache.value;
  }
  const value = await new Promise<string | null>((resolve) => {
    try {
      execFile(
        'tailscale',
        ['status', '--json'],
        { timeout: 1500, windowsHide: true, maxBuffer: 512 * 1024 },
        (err, stdout) => {
          if (err || !stdout) {
            resolve(null);
            return;
          }
          resolve(parseTailscaleDnsUrl(String(stdout)));
        },
      );
    } catch {
      resolve(null);
    }
  });
  tailscaleUrlCache = { value, expiresAt: now + TAILSCALE_DETECT_TTL_MS };
  return value;
}

function slugify(name: string): string {
  const lower = name.toLowerCase();
  let out = '';
  let prevDash = true;
  for (let i = 0; i < lower.length; i += 1) {
    const ch = lower[i];
    const isAlnum = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9');
    if (isAlnum) {
      out += ch;
      prevDash = false;
    } else if (!prevDash) {
      out += '-';
      prevDash = true;
    }
  }
  let end = Math.min(out.length, 48);
  while (end > 0 && out.charCodeAt(end - 1) === 45) end -= 1;
  const base = out.slice(0, end);
  return base || `agent-${Date.now()}`;
}

function ensureReconciledContextUsage(usage: AgentContextUsage): AgentContextUsage {
  if (!usage.breakdown) return usage;
  const systemBaselineTokens = Math.max(0, Math.round(usage.breakdown.systemBaselineTokens));
  const compactedSummaryTokens = Math.max(0, Math.round(usage.breakdown.compactedSummaryTokens));
  const messagesAndMediaTokens = Math.max(0, Math.round(usage.breakdown.messagesAndMediaTokens));
  const providerOverheadTokens = Math.max(0, Math.round(usage.breakdown.providerOverheadTokens ?? 0));
  const currentTokens =
    systemBaselineTokens + compactedSummaryTokens + messagesAndMediaTokens + providerOverheadTokens;
  const maxContextTokens = Math.max(1, usage.maxContextTokens);
  const thresholdTokens = Math.max(1, usage.thresholdTokens);
  return {
    ...usage,
    currentTokens,
    percentUsed: Math.min(999, Math.round((currentTokens / maxContextTokens) * 100)),
    thresholdPercentUsed: Math.min(999, Math.round((currentTokens / thresholdTokens) * 100)),
    breakdown: {
      systemBaselineTokens,
      compactedSummaryTokens,
      messagesAndMediaTokens,
      providerOverheadTokens,
    },
  };
}

export interface ApiDependencies {
  config: DaemonConfig;
  store: CommandCenterStore;
  workspaces: WorkspaceManager;
  router: ModelRouter;
  authFlowManager?: AuthFlowManager;
  cliInstallManager?: CliInstallManager;
  cliUpdateChecker?: CliUpdateChecker;
  orchestrator: AgentOrchestrator;
  eventBus: EventBus;
  approvalGate: ApprovalGate;
  mcpHub: McpHub;
  composioService?: ComposioService;
  vaultService: VaultService;
  browserManager: BrowserManager;
  environmentRuntime?: EnvironmentRuntime;
  desktopRuntime?: ContainerDesktopRuntime;
  sandboxRegistry?: SandboxRegistry;
  teachRecorder: TeachRecorder;
  routineScheduler: RoutineScheduler;
  cloudflareTunnel?: CloudflareTunnelController;
  eventWaitRegistry?: EventWaitRegistry;
  chatBridgeManager?: ChatBridgeManager;
  workflowEngine?: WorkflowEngine;
  localVoiceService?: LocalVoiceService;
  sitesManager?: {
    listSites: () => unknown[];
    publishSite: (agentId: string, input: unknown) => unknown;
    getSite: (slug: string) => unknown | null;
    deleteSite: (slug: string) => boolean;
  };
}

export function registerApiRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  const {
    config,
    store,
    workspaces,
    router,
    authFlowManager,
    cliInstallManager,
    cliUpdateChecker,
    orchestrator,
    eventBus,
    approvalGate,
    mcpHub,
    composioService,
    vaultService,
    browserManager,
    environmentRuntime,
    desktopRuntime,
    sandboxRegistry,
    teachRecorder,
    routineScheduler,
    cloudflareTunnel,
    eventWaitRegistry,
    chatBridgeManager,
    workflowEngine,
    localVoiceService,
    sitesManager,
  } = deps;

  const PAIRING_TTL_MS = 5 * 60 * 1000;
  const MANUAL_CODE_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const PAIR_RATE_LIMIT_MAX = 10;
  const PAIR_RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;

  interface PairingSessionEntry {
    sessionId: string;
    pairCode: string;
    manualCode: string;
    expiresAtMs: number;
    expiresAt: string;
  }

  const pairingSessions = new Map<string, PairingSessionEntry>();
  const pairAttemptsByIp = new Map<string, number[]>();

  const pruneExpiredPairingSessions = (nowMs: number): void => {
    for (const [id, entry] of pairingSessions.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        pairingSessions.delete(id);
      }
    }
  };

  const generateManualCode = (): string => {
    const bytes = crypto.randomBytes(6);
    let out = '';
    for (let i = 0; i < 6; i++) {
      out += MANUAL_CODE_CHARSET[bytes[i] & 31];
    }
    return out;
  };

  const isPrivateRfc1918Ipv4 = (ip: string): boolean => {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  };

  const isTailscaleIpv4 = (ip: string): boolean => {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    return parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
  };

  const isLinkLocalIpv4 = (ip: string): boolean => ip.startsWith('169.254.');

  const collectPairingCandidateUrls = async (customPublicUrlRaw?: string): Promise<string[]> => {
    const addrInfo = app.server.address();
    const effectivePort = (typeof addrInfo === 'object' && addrInfo ? addrInfo.port : config.port) || config.port;
    const primaryLanUrls: string[] = [];
    const secondaryLanUrls: string[] = [];
    const tailscaleUrls: string[] = [];
    const ifaces = os.networkInterfaces();
    for (const [name, list] of Object.entries(ifaces)) {
      if (!list || isVirtualAdapterName(name)) continue;
      const isPrimaryLan = PRIMARY_LAN_ADAPTER_PATTERN.test(name.trim());
      for (const iface of list) {
        if (iface.internal || iface.family !== 'IPv4' || isLinkLocalIpv4(iface.address)) continue;
        if (isPrivateRfc1918Ipv4(iface.address)) {
          const url = `http://${iface.address}:${effectivePort}`;
          if (isPrimaryLan) {
            primaryLanUrls.push(url);
          } else {
            secondaryLanUrls.push(url);
          }
        } else if (isTailscaleIpv4(iface.address)) {
          tailscaleUrls.push(`http://${iface.address}:${effectivePort}`);
        }
      }
    }

    const activeTunnelUrl = cloudflareTunnel?.getActivePublicUrl() ?? null;
    const tailscaleHttpsUrl = await detectTailscaleHttpsUrl();

    const urls: string[] = [];
    const addUnique = (raw: string | null | undefined) => {
      if (!raw || urls.length >= MAX_PAIRING_CANDIDATE_URLS) return;
      const trimmed = stripTrailingChar(raw.trim(), '/');
      if (!trimmed) return;
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
      } catch {
        return;
      }
      if (!urls.includes(trimmed)) urls.push(trimmed);
    };

    addUnique(customPublicUrlRaw);
    addUnique(process.env.CC_PUBLIC_URL);
    addUnique(activeTunnelUrl);
    addUnique(tailscaleHttpsUrl);
    for (const u of primaryLanUrls) addUnique(u);
    for (const u of secondaryLanUrls) addUnique(u);
    for (const u of tailscaleUrls) addUnique(u);

    const hostname = os.hostname().trim();
    if (hostname) {
      addUnique(`http://${hostname.toLowerCase()}.local:${effectivePort}`);
    }

    if (urls.length === 0) {
      addUnique(`http://127.0.0.1:${effectivePort}`);
    }
    return capPairingCandidateUrls(urls, MAX_PAIRING_CANDIDATE_URLS);
  };

  // Optional bearer token / HttpOnly session cookie guard for LAN/Tailscale remote access mode
  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!config.remoteAccess.enabled || !config.remoteAccess.bearerToken) return;
    const urlPath = req.url.split('?')[0];
    if (
      (!urlPath.startsWith('/api/') && !urlPath.startsWith('/ws/')) ||
      urlPath === '/api/health' ||
      urlPath === '/api/auth/status' ||
      urlPath === '/api/auth/login' ||
      urlPath === '/api/auth/logout' ||
      urlPath === '/api/auth/pair'
    ) {
      return;
    }

    if (!isRequestAuthorized(config, req, store)) {
      return reply.code(401).send({ error: 'Unauthorized: valid Command Center bearer token required' });
    }
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof SandboxViolationError) {
      return reply.code(403).send({ error: err.message });
    }
    const maybeZod = err as { name?: string; issues?: unknown; statusCode?: number; message?: string };
    if (maybeZod.name === 'ZodError') {
      return reply.code(400).send({ error: 'Validation error', issues: maybeZod.issues });
    }
    const statusCode = maybeZod.statusCode ?? 500;
    return reply.code(statusCode).send({ error: maybeZod.message ?? 'Internal server error' });
  });

  const authRateLimit = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };
  const generalRateLimit = { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } };

  // -------------------------------------------------------------------------
  // Health & Telemetry
  // -------------------------------------------------------------------------

  app.get('/api/health', generalRateLimit, async () => ({
    ok: true,
    service: 'command-center-daemon',
    version: APP_VERSION,
    remoteAuthEnabled: config.remoteAccess.enabled,
    timestamp: new Date().toISOString(),
  }));

  app.get('/api/auth/status', generalRateLimit, async (req): Promise<AuthStatusResponse> => {
    const authenticated = isRequestAuthorized(config, req, store);
    return {
      remoteAuthEnabled: config.remoteAccess.enabled,
      authenticated,
      hostName: os.hostname(),
      daemonVersion: APP_VERSION,
      ...(authenticated ? { agentCount: store.listAgents().length } : {}),
    };
  });

  app.post('/api/auth/login', authRateLimit, async (req, reply) => {
    if (!config.remoteAccess.enabled || !config.remoteAccess.bearerToken) {
      return { ok: true, remoteAuthEnabled: false, authenticated: true };
    }
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { token?: string };
    const supplied = typeof body.token === 'string' ? body.token.trim() : '';
    if (!safeEqual(supplied, config.remoteAccess.bearerToken)) {
      return reply.code(401).send({ error: 'Invalid Command Center bearer token.' });
    }
    reply.header('Set-Cookie', buildSessionCookieHeader(config.remoteAccess.bearerToken, isSecureRequest(req)));
    return { ok: true, remoteAuthEnabled: true, authenticated: true };
  });

  app.post('/api/auth/logout', authRateLimit, async (_req, reply) => {
    reply.header('Set-Cookie', buildClearSessionCookieHeader());
    return { ok: true };
  });

  app.post('/api/auth/pairing-sessions', authRateLimit, async (req): Promise<PairingSessionResponse> => {
    const nowMs = Date.now();
    pruneExpiredPairingSessions(nowMs);

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { customPublicUrl?: unknown };
    const customPublicUrl = typeof body.customPublicUrl === 'string' ? body.customPublicUrl.trim() : undefined;
    const hostName = os.hostname();
    const urls = await collectPairingCandidateUrls(customPublicUrl);
    const sessionId = `psess_${crypto.randomUUID().slice(0, 12)}`;
    const pairCode = `ccpair_${crypto.randomBytes(24).toString('hex')}`;

    let manualCode = generateManualCode();
    const activeManualCodes = new Set(Array.from(pairingSessions.values()).map((s) => s.manualCode));
    for (let attempt = 0; attempt < 8 && activeManualCodes.has(manualCode); attempt++) {
      manualCode = generateManualCode();
    }

    const expiresAtMs = nowMs + PAIRING_TTL_MS;
    const expiresAt = new Date(expiresAtMs).toISOString();

    pairingSessions.set(sessionId, {
      sessionId,
      pairCode,
      manualCode,
      expiresAtMs,
      expiresAt,
    });

    const buildQrPayload = (candidateUrls: string[]): string => {
      const payload: PairingSessionPayload = {
        v: 1,
        hostName,
        urls: candidateUrls,
        pairCode,
        expiresAt,
        daemonVersion: APP_VERSION,
      };
      const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
      return `commandcenter://pair?v=1&data=${encoded}`;
    };

    const qrUrls = [...urls];
    let qrPayload = buildQrPayload(qrUrls);
    while (qrUrls.length > 1 && Buffer.byteLength(qrPayload, 'utf8') > MAX_PAIRING_QR_BYTES) {
      qrUrls.pop();
      qrPayload = buildQrPayload(qrUrls);
    }

    return {
      sessionId,
      hostName,
      urls: qrUrls,
      pairCode,
      manualCode,
      qrPayload,
      expiresAt,
      daemonVersion: APP_VERSION,
      remoteAuthEnabled: config.remoteAccess.enabled,
    };
  });

  app.post('/api/auth/pair', authRateLimit, async (req, reply) => {
    const nowMs = Date.now();
    const ip = req.ip || 'unknown';
    const windowStart = nowMs - PAIR_RATE_LIMIT_WINDOW_MS;
    const recent = (pairAttemptsByIp.get(ip) ?? []).filter((ts) => ts > windowStart);
    if (recent.length >= PAIR_RATE_LIMIT_MAX) {
      pairAttemptsByIp.set(ip, recent);
      return reply.code(429).send({ error: 'Too many pairing attempts. Please wait and try again.' });
    }
    recent.push(nowMs);
    pairAttemptsByIp.set(ip, recent);

    pruneExpiredPairingSessions(nowMs);

    const input = PairDeviceInputSchema.parse(req.body);
    const supplied = input.pairCode.trim();
    const suppliedNormalized = supplied.toUpperCase().replace(/[\s-]+/g, '');

    let matchedSessionId: string | null = null;
    for (const [id, entry] of pairingSessions.entries()) {
      const pairMatch = safeEqual(supplied, entry.pairCode);
      const manualMatch =
        suppliedNormalized.length === 6 && safeEqual(suppliedNormalized, entry.manualCode);
      if (pairMatch || manualMatch) {
        matchedSessionId = id;
        break;
      }
    }

    if (!matchedSessionId) {
      return reply.code(401).send({ error: 'Invalid or expired pairing code.' });
    }

    // Atomically consume the single-use pairing session
    const consumed = pairingSessions.delete(matchedSessionId);
    if (!consumed) {
      return reply.code(401).send({ error: 'Invalid or expired pairing code.' });
    }

    const deviceToken = `ccdev_${crypto.randomBytes(32).toString('hex')}`;
    const device = store.createPairedDevice({
      deviceName: input.deviceName.trim(),
      platform: input.platform,
      appVersion: input.appVersion,
      tokenHash: hashDeviceToken(deviceToken),
    });

    const response: PairDeviceResponse = {
      deviceToken,
      device,
      hostName: os.hostname(),
      daemonVersion: APP_VERSION,
      remoteAuthEnabled: config.remoteAccess.enabled,
    };
    return reply.code(200).send(response);
  });

  app.get('/api/auth/devices', async (req) => {
    const q = (req.query ?? {}) as { includeRevoked?: string };
    const includeRevoked = q.includeRevoked === 'true' || q.includeRevoked === '1';
    return { devices: store.listPairedDevices(includeRevoked) };
  });

  app.delete('/api/auth/devices/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const device = store.revokePairedDevice(id);
    if (!device) {
      return reply.code(404).send({ error: 'Paired device not found' });
    }
    clearDeviceLastSeenCache(id);
    return { ok: true, device };
  });

  app.get('/api/changelog', async () => {
    const parseChangelogMd = (md: string): ChangelogEntry[] => {
      const entries: ChangelogEntry[] = [];
      let current: ChangelogEntry | null = null;
      let section: 'added' | 'changed' | 'fixed' | null = null;
      for (const rawLine of md.split(/\r?\n/)) {
        const line = rawLine.trim();
        const heading = line.match(/^##\s+\[?([^\]]+)\]?(?:\s*[-–—]\s*(.+))?$/);
        if (heading) {
          const ver = heading[1].trim();
          const rest = (heading[2] ?? '').trim();
          const dateMatch = rest.match(/\d{4}-\d{2}-\d{2}/);
          current = {
            version: ver.replace(/^v/i, ''),
            date: dateMatch ? dateMatch[0] : '',
            title: rest.replace(/\d{4}-\d{2}-\d{2}/, '').replace(/^[-–—:\s]+/, '').trim() || `v${ver}`,
            changes: {},
          };
          entries.push(current);
          section = null;
          continue;
        }
        if (!current) continue;
        if (/^###\s+Added/i.test(line)) {
          section = 'added';
          continue;
        }
        if (/^###\s+Changed/i.test(line)) {
          section = 'changed';
          continue;
        }
        if (/^###\s+Fixed/i.test(line)) {
          section = 'fixed';
          continue;
        }
        if (section && /^[-*]\s+/.test(line)) {
          const item = line.replace(/^[-*]\s+/, '').trim();
          if (item) {
            const arr = current.changes[section] ?? [];
            arr.push(item);
            current.changes[section] = arr;
          }
        }
      }
      return entries;
    };
    try {
      const changelogPath = path.join(resolveRepoRoot(), 'CHANGELOG.md');
      if (fs.existsSync(changelogPath)) {
        const parsed = parseChangelogMd(fs.readFileSync(changelogPath, 'utf-8'));
        if (parsed.length > 0) {
          return {
            version: APP_VERSION,
            currentVersion: APP_VERSION,
            totalEntries: parsed.length,
            returnedEntries: parsed.length,
            entries: parsed,
            source: 'changelog_md' as const,
          };
        }
      }
    } catch {
      // Fall back to bundled changelog
    }
    return {
      version: APP_VERSION,
      currentVersion: APP_VERSION,
      totalEntries: CHANGELOG.length,
      returnedEntries: CHANGELOG.length,
      entries: CHANGELOG,
      source: 'bundled' as const,
    };
  });

  app.get('/api/telemetry', async () => orchestrator.getTelemetrySnapshot());

  // -------------------------------------------------------------------------
  // SSE Event Stream
  // -------------------------------------------------------------------------

  app.get('/api/events', async (req, reply) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const sseHeaders: Record<string, string> = {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    };
    if (origin && isAllowedCorsOrigin(origin, undefined, cloudflareTunnel?.getActivePublicUrl())) {
      sseHeaders['Access-Control-Allow-Origin'] = origin;
      sseHeaders['Vary'] = 'Origin';
    }
    reply.raw.writeHead(200, sseHeaders);

    const writeEvent = (ev: SseEvent) => {
      if (reply.raw.destroyed || reply.raw.writableEnded) return;
      reply.raw.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
    };

    writeEvent({ type: 'telemetry_snapshot', data: orchestrator.getTelemetrySnapshot() });

    const unsubscribe = eventBus.subscribe(writeEvent);
    const keepalive = setInterval(() => {
      if (reply.raw.destroyed || reply.raw.writableEnded) return;
      reply.raw.write(': keepalive\n\n');
    }, 15_000);
    keepalive.unref?.();

    const cleanup = () => {
      clearInterval(keepalive);
      unsubscribe();
    };
    req.raw.on('close', cleanup);
    req.raw.on('error', cleanup);
  });

  // -------------------------------------------------------------------------
  // Providers (Google, Claude, ChatGPT, Grok, Local)
  // -------------------------------------------------------------------------

  const sanitizeProviderConfigWithVault = (
    providerId: string,
    providerName: string,
    kind: string,
    rawConfig: Record<string, unknown>,
  ): Record<string, unknown> => {
    const next = { ...rawConfig };
    const rawKey = typeof next.apiKey === 'string' ? next.apiKey.trim() : '';
    if (rawKey) {
      const handle =
        typeof next.vaultKeyHandle === 'string' && next.vaultKeyHandle.trim()
          ? next.vaultKeyHandle.trim()
          : providerVaultHandle(providerId);
      const familyMeta = getFamilyMeta(getProviderFamily(kind as Parameters<typeof getProviderFamily>[0]));
      vaultService.upsertProviderApiKey(handle, `${providerName} API Key`, familyMeta.domainScope, rawKey);
      next.vaultKeyHandle = handle;
      delete next.apiKey;
    }
    return next;
  };

  app.get('/api/providers', async () => ({ providers: router.listProvidersWithTelemetry() }));

  app.get('/api/providers/catalog', async () => ({
    families: router.getFamilyCatalogStatus(),
    providers: router.listProvidersWithTelemetry(),
    opencodeModels: OPENCODE_FREE_MODELS,
  }));

  app.get('/api/providers/presets', async () => ({
    opencode: {
      name: 'OpenCode (Free Tier)',
      kind: 'opencode',
      config: {
        model: 'opencode/big-pickle',
        apiKeyEnv: 'OPENCODE_API_KEY',
        baseUrl: 'https://opencode.ai/zen/v1',
      },
      models: OPENCODE_FREE_MODELS,
    },
  }));

  app.post('/api/providers', async (req, reply) => {
    const input = CreateProviderInputSchema.parse(req.body);
    const id = input.id ?? `prov-${crypto.randomUUID().slice(0, 10)}`;
    const normalizedConfig =
      input.kind === 'opencode'
        ? {
            model: 'opencode/big-pickle',
            apiKeyEnv: 'OPENCODE_API_KEY',
            baseUrl: 'https://opencode.ai/zen/v1',
            ...input.config,
          }
        : input.config;
    const sanitizedConfig = sanitizeProviderConfigWithVault(id, input.name, input.kind, normalizedConfig);
    const created = store.createProvider({ ...input, id, config: sanitizedConfig });
    router.rebuildProvider(created.id);
    const health = created.enabled ? await router.checkProviderHealth(created.id) : null;
    const provider = router.listProvidersWithTelemetry().find((p) => p.id === created.id) ?? created;
    return reply.code(201).send({ provider, health });
  });

  app.patch('/api/providers/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const patch = UpdateProviderInputSchema.parse(req.body);
    const existing = store.getProvider(id);
    if (!existing) return reply.code(404).send({ error: 'Provider not found' });
    const nextConfig = patch.config
      ? sanitizeProviderConfigWithVault(
          id,
          patch.name ?? existing.name,
          patch.kind ?? existing.kind,
          { ...existing.config, ...patch.config },
        )
      : undefined;
    const updated = store.updateProvider(id, { ...patch, ...(nextConfig ? { config: nextConfig } : {}) });
    if (!updated) return reply.code(404).send({ error: 'Provider not found' });
    router.rebuildProvider(id);
    const provider = router.listProvidersWithTelemetry().find((p) => p.id === id) ?? updated;
    return { provider };
  });

  app.delete('/api/providers/:id', generalRateLimit, async (req, reply) => {
    const { id } = req.params as { id: string };
    authFlowManager?.cancelAuthFlow(id);
    const existing = store.getProvider(id);
    const handle = existing && typeof existing.config.vaultKeyHandle === 'string' ? existing.config.vaultKeyHandle : '';
    const deleted = store.deleteProvider(id);
    if (!deleted) return reply.code(404).send({ error: 'Provider not found' });
    if (handle) vaultService.deleteEntry(handle);
    router.rebuildProvider(id);
    return { ok: true };
  });

  app.post('/api/providers/:id/health', async (req, reply) => {
    const { id } = req.params as { id: string };
    const telemetry = await router.checkProviderHealth(id);
    if (!telemetry) return reply.code(404).send({ error: 'Provider not found' });
    return { telemetry };
  });

  app.post('/api/providers/:id/refresh-models', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = store.getProvider(id);
    if (!existing) return reply.code(404).send({ error: 'Provider not found' });
    return await router.refreshProviderModels(id);
  });

  app.post('/api/providers/:id/api-key', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = store.getProvider(id);
    if (!existing) return reply.code(404).send({ error: 'Provider not found' });
    const body = (req.body ?? {}) as { apiKey?: string };
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    if (!apiKey) return reply.code(400).send({ error: 'apiKey is required' });
    const nextConfig = sanitizeProviderConfigWithVault(id, existing.name, existing.kind, {
      ...existing.config,
      apiKey,
    });
    store.updateProvider(id, { config: nextConfig, enabled: true });
    router.rebuildProvider(id);
    await router.checkProviderHealth(id);
    const provider = router.listProvidersWithTelemetry().find((p) => p.id === id) ?? existing;
    return { provider };
  });

  app.post('/api/providers/:id/auth/start', authRateLimit, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = store.getProvider(id);
    if (!existing) return reply.code(404).send({ error: 'Provider not found' });
    if (!authFlowManager) return reply.code(503).send({ error: 'AuthFlowManager unavailable' });
    try {
      const session = authFlowManager.startAuthFlow(existing);
      return { session };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/providers/:id/auth/status', generalRateLimit, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = store.getProvider(id);
    if (!existing) return reply.code(404).send({ error: 'Provider not found' });
    return { session: authFlowManager?.getSession(id) ?? null };
  });

  app.post('/api/providers/:id/auth/cancel', authRateLimit, async (req) => {
    const { id } = req.params as { id: string };
    return { cancelled: authFlowManager?.cancelAuthFlow(id) ?? false };
  });

  app.post('/api/providers/:id/disconnect', authRateLimit, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = store.getProvider(id);
    if (!existing) return reply.code(404).send({ error: 'Provider not found' });
    authFlowManager?.cancelAuthFlow(id);
    await router.resetProviderPool(id);
    const handle = typeof existing.config.vaultKeyHandle === 'string' ? existing.config.vaultKeyHandle : '';
    if (handle) vaultService.deleteEntry(handle);
    const nextConfig = { ...existing.config };
    delete nextConfig.apiKey;
    delete nextConfig.vaultKeyHandle;
    store.updateProvider(id, { config: nextConfig });
    store.updateProviderHealth(id, 'not_configured', null, 'Disconnected by user');
    router.rebuildProvider(id);
    const provider = router.listProvidersWithTelemetry().find((p) => p.id === id) ?? existing;
    return { provider };
  });

  app.post('/api/providers/install-agy', authRateLimit, async (_req, reply) => {
    const cmd =
      process.platform === 'win32'
        ? {
            file: 'powershell.exe',
            args: [
              '-NoProfile',
              '-ExecutionPolicy',
              'Bypass',
              '-Command',
              'irm https://antigravity.google/cli/install.ps1 | iex',
            ],
          }
        : {
            file: 'sh',
            args: ['-c', 'curl -fsSL https://antigravity.google/cli/install.sh | sh'],
          };
    const result = await new Promise<{ ok: boolean; output: string }>((resolve) => {
      execFile(
        cmd.file,
        cmd.args,
        { timeout: 120_000, maxBuffer: 2 * 1024 * 1024 },
        (err, stdout, stderr) => {
          const combined = [stdout, stderr, err ? String(err.message) : '']
            .filter(Boolean)
            .join('\n')
            .trim();
          resolve({ ok: !err, output: combined.slice(-2000) });
        },
      );
    });
    const probe = probeCliRuntime('agy', ['--version']);
    for (const p of store.listProviders()) {
      if (p.kind === 'google_acp') {
        await router.checkProviderHealth(p.id).catch(() => {});
      }
    }
    return reply.code(probe.installed || result.ok ? 200 : 500).send({
      ok: probe.installed,
      installed: probe.installed,
      path: probe.path,
      version: probe.version,
      output: result.output,
    });
  });

  app.get('/api/providers/cli-install', async () => ({
    sessions: cliInstallManager?.listSessions() ?? [],
  }));

  app.get('/api/providers/cli-install/:family', async (req, reply) => {
    const { family } = req.params as { family: string };
    const parsed = ProviderFamilySchema.safeParse(family);
    if (!parsed.success) {
      return reply.code(400).send({ error: `Invalid provider family: ${family}` });
    }
    return { session: cliInstallManager?.getSession(parsed.data) ?? null };
  });

  app.post('/api/providers/cli-install/:family', authRateLimit, async (req, reply) => {
    const { family } = req.params as { family: string };
    const parsed = ProviderFamilySchema.safeParse(family);
    if (!parsed.success) {
      return reply.code(400).send({ error: `Invalid provider family: ${family}` });
    }
    if (!cliInstallManager) {
      return reply.code(503).send({ error: 'CliInstallManager unavailable' });
    }
    try {
      const session = cliInstallManager.startInstall(parsed.data);
      return { session };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/providers/cli-install/:family/cancel', async (req, reply) => {
    const { family } = req.params as { family: string };
    const parsed = ProviderFamilySchema.safeParse(family);
    if (!parsed.success) {
      return reply.code(400).send({ error: `Invalid provider family: ${family}` });
    }
    return {
      cancelled: cliInstallManager?.cancelInstall(parsed.data) ?? false,
      session: cliInstallManager?.getSession(parsed.data) ?? null,
    };
  });

  app.get('/api/providers/subscription-usage', async () => ({
    subscriptions: store.getSubscriptionUsageSummaries(),
    dataSource: 'local_telemetry' as const,
  }));

  app.get('/api/providers/cli-updates', async () => ({
    updates: cliUpdateChecker?.getStatuses() ?? [],
    outdatedCount: cliUpdateChecker?.getOutdatedCount() ?? 0,
    lastCheckedAt: cliUpdateChecker?.getLastCheckedAt() ?? null,
  }));

  app.post('/api/providers/cli-updates/check', generalRateLimit, async (req) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { family?: string };
    if (!cliUpdateChecker) {
      return { updates: [], outdatedCount: 0, lastCheckedAt: null };
    }
    if (body.family) {
      const parsed = ProviderFamilySchema.safeParse(body.family);
      if (parsed.success) {
        await cliUpdateChecker.checkFamily(parsed.data);
      }
    } else {
      await cliUpdateChecker.checkAll();
    }
    return {
      updates: cliUpdateChecker.getStatuses(),
      outdatedCount: cliUpdateChecker.getOutdatedCount(),
      lastCheckedAt: cliUpdateChecker.getLastCheckedAt(),
    };
  });

  app.post('/api/providers/cli-updates/:family/apply', authRateLimit, async (req, reply) => {
    const { family } = req.params as { family: string };
    const parsed = ProviderFamilySchema.safeParse(family);
    if (!parsed.success) {
      return reply.code(400).send({ error: `Invalid provider family: ${family}` });
    }
    if (!cliInstallManager) {
      return reply.code(503).send({ error: 'CliInstallManager unavailable' });
    }
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { force?: boolean };
    const famProviders = new Set(
      store
        .listProviders()
        .filter((p) => getProviderFamily(p.kind) === parsed.data)
        .map((p) => p.id),
    );
    const activeMatchingJobs = store
      .listJobs(50)
      .filter(
        (j) =>
          (j.status === 'running' || j.status === 'awaiting_approval') &&
          j.providerId &&
          famProviders.has(j.providerId),
      );
    if (activeMatchingJobs.length > 0 && !body.force) {
      return reply.code(409).send({
        error: `${activeMatchingJobs.length} active job(s) are currently using this provider family. Pass force: true to update anyway.`,
        activeJobCount: activeMatchingJobs.length,
      });
    }
    cliUpdateChecker?.markUpdating(parsed.data);
    try {
      const session = cliInstallManager.startInstall(parsed.data);
      return { session };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/providers/:id/reset-pool', async (req, reply) => {
    const { id } = req.params as { id: string };
    const provider = store.getProvider(id);
    if (!provider) return reply.code(404).send({ error: 'Provider not found' });
    const cleared = await router.resetProviderPool(id);
    const telemetry = router.getProviderTelemetry(id);
    return { ok: true, cleared, telemetry };
  });

  // -------------------------------------------------------------------------
  // Agents & Soul / Memory / Orders / Skills / Files
  // -------------------------------------------------------------------------

  app.get('/api/agents', async () => ({ agents: store.listAgents() }));

  app.get('/api/agents/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const globalDefault = store.getGlobalSettings().security.defaultApprovalMode;
    const approvalPolicy = resolveApprovalModeWithSource(agent.approvalMode, globalDefault);
    return { agent, approvalPolicy };
  });

  app.post('/api/agents', async (req, reply) => {
    try {
      const rawBody = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const result = provisionAgent(rawBody, {
        store,
        workspaces,
        browserManager,
        environmentRuntime,
        desktopRuntime,
        sandboxRegistry,
        eventBus,
      });
      if (typeof rawBody.notifyOnCompletion === 'boolean') {
        const nextPolicy = {
          ...(result.agent.toolPolicy ?? {}),
          notifyOnCompletion: rawBody.notifyOnCompletion,
        };
        const updated = store.updateAgent(result.agent.id, { toolPolicy: nextPolicy });
        if (updated) {
          result.agent = updated;
          eventBus.emitEvent({ type: 'agent_updated', data: updated });
        }
      }
      if (result.agent.environment?.mode === 'isolated_desktop' && desktopRuntime) {
        await desktopRuntime.syncAgentDesktopState(result.agent);
      }
      return reply.code(201).send(result);
    } catch (err) {
      if (err instanceof AgentProvisionError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post('/api/agents/import', async (req, reply) => {
    const input = ImportAgentInputSchema.parse(req.body ?? {});
    try {
      const report = importExternalAgent(input, {
        store,
        workspaces,
        browserManager,
        environmentRuntime,
        desktopRuntime,
        sandboxRegistry,
        eventBus,
      });
      if (!report.dryRun && report.agent?.environment?.mode === 'isolated_desktop' && desktopRuntime) {
        await desktopRuntime.syncAgentDesktopState(report.agent);
      }
      return reply.code(report.dryRun ? 200 : 201).send(report);
    } catch (err) {
      if (err instanceof AgentImportError || err instanceof AgentProvisionError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post('/api/agents/:id/browser-profile', async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });

    const body = (req.body ?? {}) as { profileId?: string | null };
    let profile;
    if (typeof body.profileId === 'string' && body.profileId.trim()) {
      const target = browserManager.getProfile(body.profileId.trim());
      if (!target) return reply.code(404).send({ error: 'Target browser profile not found' });
      store.updateAgent(agent.id, { browserProfileId: target.id });
      profile = target;
    } else {
      if (agent.browserProfileId) {
        store.updateAgent(agent.id, { browserProfileId: null });
      }
      profile = browserManager.ensureProfileForAgent(agent.id);
    }

    const browserTools = [
      'browser_open',
      'browser_list_tabs',
      'browser_navigate',
      'browser_snapshot',
      'browser_click',
      'browser_hover',
      'browser_drag',
      'browser_type',
      'browser_fill_fields',
      'browser_scroll',
      'browser_select',
      'browser_wait',
      'browser_screenshot',
      'browser_close_tab',
      'browser_vault_fill',
      'browser_request_takeover',
    ];
    const existingRaw = agent.toolPolicy ?? {};
    if (existingRaw.isolatedBrowser === false || Array.isArray(existingRaw.allowedBuiltInTools)) {
      const normalized = normalizeAgentToolPolicy(existingRaw);
      const mergedTools = Array.from(new Set([...normalized.allowedBuiltInTools, ...browserTools]));
      const nextPolicy: Record<string, unknown> = {
        ...existingRaw,
        allowedBuiltInTools: mergedTools,
        autoApproveWorkspaceWrites: normalized.autoApproveWorkspaceWrites,
        autoApproveBenignBrowserClicks: normalized.autoApproveBenignBrowserClicks,
        maxToolSteps: normalized.maxToolSteps,
      };
      delete nextPolicy.isolatedBrowser;
      store.updateAgent(agent.id, { toolPolicy: nextPolicy });
    }

    const audit = store.logAudit({
      agentId: agent.id,
      actionType: 'browser_profile_provisioned',
      decision: 'ok',
      outputSummary: `Provisioned isolated browser profile (${profile.slug}) for ${agent.name}`,
    });
    eventBus.emitEvent({ type: 'audit_logged', data: audit });

    return { profile };
  });

  app.patch('/api/agents/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const patch = UpdateAgentInputSchema.parse(req.body);
    const existing = store.getAgent(id);
    if (!existing) return reply.code(404).send({ error: 'Agent not found' });

    let nextToolPolicy = patch.toolPolicy;
    if (
      patch.environment ||
      patch.allowHostDesktopControl !== undefined ||
      patch.notifyOnCompletion !== undefined
    ) {
      const basePolicy = { ...(nextToolPolicy ?? existing.toolPolicy ?? {}) };
      if (patch.environment) {
        basePolicy.environment = {
          ...(existing.environment ?? { mode: 'native', mountSharedFolder: 'none', idleTimeoutMinutes: null, memoryLimitMb: null, cpuCores: null }),
          ...patch.environment,
        };
      }
      if (patch.allowHostDesktopControl !== undefined) {
        basePolicy.allowHostDesktopControl = patch.allowHostDesktopControl;
      }
      if (patch.notifyOnCompletion !== undefined) {
        basePolicy.notifyOnCompletion = patch.notifyOnCompletion;
      }
      nextToolPolicy = basePolicy;
    }
    const updated = store.updateAgent(id, {
      ...patch,
      ...(nextToolPolicy ? { toolPolicy: nextToolPolicy } : {}),
    });
    if (!updated) return reply.code(404).send({ error: 'Agent not found' });
    if (
      desktopRuntime &&
      (updated.environment?.mode === 'isolated_desktop' ||
        existing.environment?.mode === 'isolated_desktop')
    ) {
      await desktopRuntime.syncAgentDesktopState(updated);
    }
    if (
      patch.primaryProviderId !== undefined ||
      patch.fallbackProviderId !== undefined ||
      patch.modelOverride !== undefined ||
      patch.reasoningEffort !== undefined ||
      Boolean(updated.toolPolicy?.allowHostDesktopControl) !== Boolean(existing.toolPolicy?.allowHostDesktopControl)
    ) {
      await router.invalidateAgentSessions(id);
    }
    eventBus.emitEvent({ type: 'agent_updated', data: updated });
    eventBus.emitEvent({ type: 'agent_status', data: { agentId: updated.id, status: updated.status } });
    return { agent: updated };
  });

  app.get('/api/agents/:id/inbox', async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = store.getAgent(id) ?? store.getAgentBySlug(id.toLowerCase());
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const q = (req.query ?? {}) as { status?: string; limit?: string; includeSent?: string };
    const status = q.status === 'read' || q.status === 'all' ? q.status : 'unread';
    const limit = q.limit ? Math.max(1, Math.min(100, Number(q.limit) || 20)) : 20;
    const includeSent = q.includeSent === 'true' || q.includeSent === '1';
    const messages = store.listAgentInboxMessages(agent.id, { status, limit, includeSent });
    const unreadCount = store.countUnreadAgentInboxMessages(agent.id);
    return { messages, unreadCount };
  });

  app.post('/api/agents/:id/inbox/mark-read', async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = store.getAgent(id) ?? store.getAgentBySlug(id.toLowerCase());
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const body = (req.body ?? {}) as { messageIds?: unknown };
    const messageIds = Array.isArray(body.messageIds)
      ? body.messageIds.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
      : [];
    const markedCount = store.markAgentInboxMessagesRead(agent.id, messageIds);
    const unreadCount = store.countUnreadAgentInboxMessages(agent.id);
    if (markedCount > 0) {
      eventBus.emitEvent({
        type: 'agent_inbox_updated',
        data: {
          toAgentId: agent.id,
          fromAgentId: agent.id,
          messageId: messageIds[0] ?? '',
          unreadCount,
        },
      });
    }
    return { ok: true, markedCount, unreadCount };
  });

  app.patch('/api/agents/:agentId/approval-mode', async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const input = SetAgentApprovalModeInputSchema.parse(req.body);
    const existing = store.getAgent(agentId);
    if (!existing) return reply.code(404).send({ error: 'Agent not found' });
    const updated = store.updateAgent(agentId, { approvalMode: input.approvalMode });
    if (!updated) return reply.code(404).send({ error: 'Agent not found' });
    const globalSecurity = store.getGlobalSettings().security;
    const effectiveApprovalMode = resolveEffectiveApprovalMode(updated, globalSecurity);
    const approvalPolicy = resolveApprovalModeWithSource(
      updated.approvalMode,
      globalSecurity.defaultApprovalMode,
    );
    const audit = store.logAudit({
      agentId: updated.id,
      actionType: 'approval_mode_changed',
      decision: 'ok',
      outputSummary: `Approval mode set to ${input.approvalMode} (effective: ${effectiveApprovalMode}, source: ${approvalPolicy.sourceBadge}) for ${updated.name}`,
    });
    eventBus.emitEvent({ type: 'audit_logged', data: audit });
    eventBus.emitEvent({ type: 'agent_updated', data: updated });
    return { agent: updated, effectiveApprovalMode, approvalPolicy };
  });

  app.delete('/api/agents/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = store.getAgent(id);
    if (!existing) return reply.code(404).send({ error: 'Agent not found' });
    await router.invalidateAgentSessions(id);
    environmentRuntime?.killRunningCommand(id);
    await desktopRuntime?.removeAgentDesktop(id, { removeHomeDir: true });
    await browserManager.deleteProfileForAgent(id, { removeDir: true });
    const deleted = store.deleteAgent(id);
    if (!deleted) return reply.code(404).send({ error: 'Agent not found' });
    try {
      workspaces.deleteAgentWorkspace(existing.workspacePath);
    } catch {
      // ignore non-contained/locked path
    }
    store.deleteEmptyOrphanedRooms();
    return { ok: true };
  });

  // ── Per-Agent Fresh Chat, Session History, Delete Chat & Manual Compaction ─
  app.get('/api/agents/:agentId/sessions', async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const { q } = req.query as { q?: string };
    const agent = store.getAgent(agentId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const { activeSession, archivedSessions } = store.listAgentSessions(agentId, q);
    const contextUsage = ensureReconciledContextUsage(
      computeAgentContextUsage(store, agent, activeSession, router),
    );
    return { activeSession, archivedSessions, contextUsage };
  });

  app.post('/api/agents/:agentId/sessions/fresh', async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const agent = store.getAgent(agentId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const input = FreshChatInputSchema.parse(req.body ?? {});

    let carrySummary: string | null = null;
    if (input.carryOverSummary) {
      const current = store.ensureActiveSessionForAgent(agentId);
      const msgs = store.listMessagesForSession(current.channelId, current.id, 200);
      const uncompacted = sliceUncompactedMessages(msgs, current.compactedUpToMsgId);
      if (current.compactedSummary || uncompacted.length > 0) {
        carrySummary = buildStructuredCompactionSummary({
          priorSummary: current.compactedSummary,
          messages: uncompacted,
        });
      }
    }

    const { archivedSession, activeSession } = store.startFreshSession(agentId, {
      carryOverSummary: carrySummary,
      title: input.title,
    });
    await router.invalidateAgentSessions(agentId);

    if (carrySummary) {
      const note = store.createMessage({
        channelId: activeSession.channelId,
        sessionId: activeSession.id,
        senderType: 'system',
        contentMd:
          'Started a fresh chat with a short handoff summary carried over from the previous archived thread.',
        metadata: { kind: 'session_fresh_handoff', archivedSessionId: archivedSession?.id ?? null },
      });
      eventBus.emitEvent({ type: 'message_created', data: note });
    }

    const audit = store.logAudit({
      agentId,
      actionType: 'session_fresh_chat',
      inputSummary: `carryOverSummary=${Boolean(carrySummary)} archived=${archivedSession?.id ?? 'none'}`,
      outputSummary: `Opened fresh session ${activeSession.id}`,
      decision: 'completed',
    });
    eventBus.emitEvent({ type: 'audit_logged', data: audit });
    eventBus.emitEvent({
      type: 'session_changed',
      data: {
        agentId,
        channelId: activeSession.channelId,
        sessionId: activeSession.id,
        action: 'fresh',
      },
    });
    const contextUsage = ensureReconciledContextUsage(
      computeAgentContextUsage(store, agent, activeSession, router),
    );
    return { activeSession, archivedSession, contextUsage };
  });

  app.post('/api/agents/:agentId/sessions/current/compact', async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const agent = store.getAgent(agentId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const input = CompactSessionInputSchema.parse(req.body ?? {});
    const result = await compactActiveSession({
      store,
      router,
      eventBus,
      agentId,
      keepRecentTurns: input.keepRecentTurns,
      focusNote: input.focusNote,
      source: 'manual',
    });
    return {
      ...result,
      contextUsage: ensureReconciledContextUsage(result.contextUsage),
    };
  });

  app.get('/api/agents/:agentId/sessions/:sessionId/messages', async (req, reply) => {
    const { agentId, sessionId } = req.params as { agentId: string; sessionId: string };
    const session = store.getSession(agentId, sessionId);
    if (!session) return reply.code(404).send({ error: 'Session not found' });
    const messages = store.listMessagesForSession(session.channelId, session.id, 500);
    return { session, messages };
  });

  app.post('/api/agents/:agentId/sessions/:sessionId/activate', async (req, reply) => {
    const { agentId, sessionId } = req.params as { agentId: string; sessionId: string };
    const agent = store.getAgent(agentId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    let activeSession;
    try {
      activeSession = store.activateSession(agentId, sessionId);
    } catch (err) {
      return reply.code(404).send({ error: err instanceof Error ? err.message : String(err) });
    }
    await router.invalidateAgentSessions(agentId);
    eventBus.emitEvent({
      type: 'session_changed',
      data: {
        agentId,
        channelId: activeSession.channelId,
        sessionId: activeSession.id,
        action: 'activate',
      },
    });
    const contextUsage = ensureReconciledContextUsage(
      computeAgentContextUsage(store, agent, activeSession, router),
    );
    return { activeSession, contextUsage };
  });

  app.delete('/api/agents/:agentId/sessions/:sessionId', async (req, reply) => {
    const { agentId, sessionId } = req.params as { agentId: string; sessionId: string };
    const agent = store.getAgent(agentId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const res = store.deleteSession(agentId, sessionId);
    if (!res.deleted) return reply.code(404).send({ error: 'Session not found' });
    await router.invalidateAgentSessions(agentId);
    const activeSession = res.newActiveSession ?? store.ensureActiveSessionForAgent(agentId);
    const audit = store.logAudit({
      agentId,
      actionType: 'session_deleted',
      inputSummary: `sessionId=${sessionId} wasActive=${res.wasActive}`,
      outputSummary: `Permanently deleted single thread for ${agent.name} (workspace/memories untouched)`,
      decision: 'deleted',
    });
    eventBus.emitEvent({ type: 'audit_logged', data: audit });
    eventBus.emitEvent({
      type: 'session_changed',
      data: {
        agentId,
        channelId: activeSession.channelId,
        sessionId: activeSession.id,
        action: 'delete',
      },
    });
    const contextUsage = ensureReconciledContextUsage(
      computeAgentContextUsage(store, agent, activeSession, router),
    );
    return { ok: true, deleted: true, activeSession, contextUsage };
  });

  app.get('/api/agents/:id/brain', async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });

    const snapshot: AgentBrainSnapshot = {
      agentId: agent.id,
      slug: agent.slug,
      workspacePath: agent.workspacePath,
      soulMd: workspaces.readSoul(agent.workspacePath),
      agentsMd: workspaces.readAgentsMd(agent.workspacePath),
      memoryMd: workspaces.readMemoryMd(agent.workspacePath),
      memoryItems: store.listMemoryItems(agent.id),
      skills: workspaces.listSkills(agent.workspacePath).map((skill) => ({
        ...skill,
        workflow: parseTaughtSkillWorkflowBlock(skill.content),
      })),
      files: workspaces.listFiles(agent.workspacePath),
    };
    return snapshot;
  });

  app.put('/api/agents/:id/soul', async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const { content } = MarkdownContentInputSchema.parse(req.body);
    workspaces.writeSoul(agent.workspacePath, content);
    store.logAudit({
      agentId: agent.id,
      actionType: 'soul_updated',
      decision: 'ok',
      outputSummary: `Updated SOUL.md (${content.length} chars)`,
    });
    return { ok: true, soulMd: content };
  });

  app.put('/api/agents/:id/instructions', async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const { content } = MarkdownContentInputSchema.parse(req.body);
    workspaces.writeAgentsMd(agent.workspacePath, content);
    store.logAudit({
      agentId: agent.id,
      actionType: 'instructions_updated',
      decision: 'ok',
      outputSummary: `Updated AGENTS.md (${content.length} chars)`,
    });
    return { ok: true, agentsMd: content };
  });

  app.put('/api/agents/:id/memory', async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const { content } = MarkdownContentInputSchema.parse(req.body);
    workspaces.writeMemoryMd(agent.workspacePath, content);
    store.logAudit({
      agentId: agent.id,
      actionType: 'memory_md_updated',
      decision: 'ok',
      outputSummary: `Updated MEMORY.md (${content.length} chars)`,
    });
    return { ok: true, memoryMd: content };
  });

  app.post('/api/agents/:id/memory/items', async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const input = CreateMemoryItemInputSchema.parse(req.body);
    const res = store.createMemoryItemWithCap({
      agentId: agent.id,
      tier: input.tier,
      category: input.category,
      content: input.content,
      pinned: input.pinned,
      source: input.source,
      autoCapturedAt: input.autoCapturedAt,
    });
    if (!res.saved) {
      eventBus.emitEvent({
        type: 'notification',
        data: {
          id: `ntf-memcap-${Date.now()}`,
          level: 'warning',
          title: `Memory Limit Reached — ${agent.name}`,
          body: res.error ?? `Agent reached its maximum of ${res.limit} memories.`,
          agentId: agent.id,
          createdAt: new Date().toISOString(),
        },
      });
      return reply.code(409).send({
        error: res.error ?? 'Memory limit reached',
        capReached: true,
        currentCount: res.currentCount,
        limit: res.limit,
      });
    }
    return reply.code(201).send({ item: res.item, prunedCount: res.prunedCount });
  });

  app.patch('/api/agents/:id/memory/items/:itemId', async (req, reply) => {
    const { id, itemId } = req.params as { id: string; itemId: string };
    const patch = UpdateMemoryItemInputSchema.parse(req.body);
    const item = store.updateMemoryItem(id, itemId, patch);
    if (!item) return reply.code(404).send({ error: 'Memory item not found' });
    return { item };
  });

  app.delete('/api/agents/:id/memory/items/:itemId', async (req, reply) => {
    const { id, itemId } = req.params as { id: string; itemId: string };
    const ok = store.deleteMemoryItem(id, itemId);
    if (!ok) return reply.code(404).send({ error: 'Memory item not found' });
    return { ok: true };
  });

  app.get('/api/agents/:id/memory/search', async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const q = String((req.query as Record<string, unknown>)?.q ?? '');
    return { items: store.searchMemory(agent.id, q) };
  });

  app.get('/api/agents/:id/memories', async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const q = (req.query as Record<string, unknown>)?.includeUndone;
    const includeUndone = q === 'true' || q === '1' || q === true;
    const items = store.listMemoryItems(agent.id, { includeUndone }).map((item) => ({
      ...item,
      source: item.source ?? 'manual',
      autoCapturedAt: item.autoCapturedAt ?? null,
      undoneAt: item.undoneAt ?? null,
    }));
    return { items, memories: items };
  });

  app.post('/api/agents/:id/memories/:itemId/undo', async (req, reply) => {
    const { id, itemId } = req.params as { id: string; itemId: string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const item = store.undoMemoryItem(agent.id, itemId);
    if (!item) return reply.code(404).send({ error: 'Memory item not found' });
    return { ok: true, item };
  });

  app.post('/api/agents/:id/memories/:itemId/promote', async (req, reply) => {
    const { id, itemId } = req.params as { id: string; itemId: string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const item = store.promoteMemoryItem(agent.id, itemId);
    if (!item) return reply.code(404).send({ error: 'Memory item not found' });
    return { ok: true, item };
  });

  app.put('/api/agents/:id/skills/:filename', async (req, reply) => {
    const { id, filename } = req.params as { id: string; filename: string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const { content } = MarkdownContentInputSchema.parse(req.body);
    const skill = workspaces.writeSkill(agent.workspacePath, filename, content);
    return { skill };
  });

  app.post('/api/agents/:id/skills/:filename/confirm', async (req, reply) => {
    const { id, filename } = req.params as { id: string; filename: string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const skill = workspaces.confirmSkill(agent.workspacePath, filename);
    if (!skill) return reply.code(404).send({ error: 'Skill not found' });
    return reply.code(200).send({ skill });
  });

  app.delete('/api/agents/:id/skills/:filename', async (req, reply) => {
    const { id, filename } = req.params as { id: string; filename: string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const deleted = workspaces.deleteSkill(agent.workspacePath, filename);
    if (!deleted) return reply.code(404).send({ error: 'Skill not found' });
    return { deleted: true };
  });

  // ── Durable, Step-Editable & Replayable Taught Skills (#103, #105) ────────
  app.get('/api/agents/:id/taught-skills', generalRateLimit, async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const skills = teachRecorder.listTaughtSkills(id);
      return { skills };
    } catch (err) {
      const e = err as { statusCode?: number; message?: string };
      if (e?.statusCode === 404 || e?.statusCode === 400) {
        return reply.code(e.statusCode).send({ error: e.message ?? 'Taught skills lookup failed' });
      }
      throw err;
    }
  });

  app.patch('/api/agents/:id/taught-skills/:skillName', generalRateLimit, async (req, reply) => {
    const { id, skillName } = req.params as { id: string; skillName: string };
    const input = UpdateTaughtSkillWorkflowInputSchema.parse(req.body ?? {});
    try {
      const result = teachRecorder.updateTaughtSkill(id, skillName, input);
      return result;
    } catch (err) {
      const e = err as { statusCode?: number; message?: string };
      if (e?.statusCode === 404 || e?.statusCode === 400) {
        return reply.code(e.statusCode).send({ error: e.message ?? 'Taught skill update failed' });
      }
      throw err;
    }
  });

  app.post('/api/agents/:id/taught-skills/:skillName/replay', generalRateLimit, async (req, reply) => {
    const { id, skillName } = req.params as { id: string; skillName: string };
    const input = ReplayTaughtSkillInputSchema.parse(req.body ?? {});
    try {
      const result = await teachRecorder.replayTaughtSkill(id, skillName, input);
      return result;
    } catch (err) {
      const e = err as { statusCode?: number; message?: string };
      if (e?.statusCode === 404 || e?.statusCode === 400 || e?.statusCode === 503) {
        return reply.code(e.statusCode).send({ error: e.message ?? 'Taught skill replay failed' });
      }
      throw err;
    }
  });

  app.get('/api/agents/:id/files/*', async (req, reply) => {
    const { id, '*': wildcard } = req.params as { id: string; '*': string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    // Inspect the raw URL portion as well, because Fastify/URL normalization can collapse `..` segments!
    const rawUrlPath = (req.raw.url ?? '').split('?')[0];
    const filesIdx = rawUrlPath.indexOf('/files/');
    const rawAfterFiles = filesIdx >= 0 ? rawUrlPath.slice(filesIdx + '/files/'.length) : (wildcard ?? '');
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawAfterFiles);
    } catch {
      return reply.code(400).send({ error: 'Malformed percent-encoding in file path.' });
    }
    const file = workspaces.readWorkspaceFile(agent.workspacePath, decoded);
    return file;
  });

  // -------------------------------------------------------------------------
  // Channels & Messages
  // -------------------------------------------------------------------------

  app.get('/api/channels', async () => ({ channels: store.listChannelsWithMembers() }));

  app.post('/api/channels', async (req, reply) => {
    const input = CreateChannelInputSchema.parse(req.body);
    const coord = store.getAgent(input.coordinatorAgentId);
    if (!coord) return reply.code(404).send({ error: 'Coordinator agent not found' });
    let slug = input.slug ?? slugify(input.name);
    if (store.listChannels().some((c) => c.slug === slug)) {
      slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
    }
    const channel = store.createRoomChannel({
      name: input.name,
      slug,
      coordinatorAgentId: input.coordinatorAgentId,
      memberAgentIds: input.memberAgentIds,
      maxHandoffHops: input.maxHandoffHops,
    });
    eventBus.emitEvent({ type: 'channel_created', data: channel });
    return reply.code(201).send({ channel });
  });

  app.patch('/api/channels/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = store.getChannelWithMembers(id);
    if (!existing || existing.kind !== 'room') {
      return reply.code(404).send({ error: 'Room channel not found' });
    }
    const patch = UpdateChannelInputSchema.parse(req.body);
    if (patch.coordinatorAgentId && !store.getAgent(patch.coordinatorAgentId)) {
      return reply.code(404).send({ error: 'Coordinator agent not found' });
    }
    const updated = store.updateRoomChannel(id, {
      name: patch.name?.trim().replace(/^#+/, ''),
      coordinatorAgentId: patch.coordinatorAgentId,
      memberAgentIds: patch.memberAgentIds,
      maxHandoffHops: patch.maxHandoffHops,
    });
    if (!updated) return reply.code(404).send({ error: 'Room channel not found' });
    eventBus.emitEvent({ type: 'channel_updated', data: updated });
    return { channel: updated };
  });

  app.delete('/api/channels/:id/messages', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = store.getChannel(id);
    if (!existing || existing.kind !== 'room') {
      return reply.code(404).send({ error: 'Room channel not found' });
    }
    orchestrator.cancelChannelJobs(id);
    const res = store.clearChannelMessages(id);
    eventBus.emitEvent({ type: 'channel_cleared', data: { channelId: id, deletedCount: res.deletedCount } });
    return { ok: true, deletedCount: res.deletedCount };
  });

  app.delete('/api/channels/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = store.getChannel(id);
    if (!existing || existing.kind !== 'room') {
      return reply.code(404).send({ error: 'Room channel not found' });
    }
    orchestrator.cancelChannelJobs(id);
    const deleted = store.deleteChannel(id);
    if (!deleted) return reply.code(404).send({ error: 'Room channel not found' });
    eventBus.emitEvent({ type: 'channel_deleted', data: { channelId: id } });
    return { ok: true };
  });

  app.get('/api/channels/:id/messages', async (req, reply) => {
    const { id } = req.params as { id: string };
    const channel = store.getChannel(id);
    if (!channel) return reply.code(404).send({ error: 'Channel not found' });
    const q = (req.query ?? {}) as Record<string, unknown>;
    const limit = Number(q.limit ?? 100);
    const includeSteps = q.includeSteps !== 'false' && q.includeSteps !== '0';
    return { messages: store.listMessages(id, Number.isFinite(limit) ? limit : 100, { includeSteps }) };
  });

  app.post('/api/channels/:id/messages', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { content, attachmentIds } = SendMessageInputSchema.parse(req.body);
    const result = orchestrator.startUserTurn(id, content, attachmentIds);
    return reply.code(202).send(result);
  });

  app.post('/api/channels/:channelId/messages/:messageId/resend', async (req, reply) => {
    const { channelId, messageId } = req.params as { channelId: string; messageId: string };
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { mode?: string };
    const mode: QueuedMessageMode = body.mode === 'steer' ? 'steer' : 'queue';
    const result = orchestrator.resendUserMessage(channelId, messageId, mode);
    return reply.code(202).send(result);
  });

  app.get('/api/channels/:channelId/queue', async (req, reply) => {
    const { channelId } = req.params as { channelId: string };
    const channel = store.getChannel(channelId);
    if (!channel) return reply.code(404).send({ error: 'Channel not found' });
    return {
      items: orchestrator.listChannelQueue(channelId),
      activeTurn: orchestrator.hasActiveTurnForChannel(channelId),
    };
  });

  app.post('/api/channels/:channelId/queue', async (req, reply) => {
    const { channelId } = req.params as { channelId: string };
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      content?: string;
      attachmentIds?: string[];
      mode?: string;
    };
    const { content, attachmentIds } = SendMessageInputSchema.parse({
      content: body.content ?? '',
      attachmentIds: Array.isArray(body.attachmentIds) ? body.attachmentIds : [],
    });
    const mode: QueuedMessageMode = body.mode === 'steer' ? 'steer' : 'queue';
    const result = orchestrator.enqueueOrSteerChannelMessage(channelId, content, attachmentIds, mode);
    return reply.code(202).send(result);
  });

  app.patch('/api/channels/:channelId/queue/:queuedId', async (req, reply) => {
    const { channelId, queuedId } = req.params as { channelId: string; queuedId: string };
    const channel = store.getChannel(channelId);
    if (!channel) return reply.code(404).send({ error: 'Channel not found' });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      content?: string;
      mode?: string;
      direction?: string;
    };
    const items = orchestrator.updateQueuedMessage(channelId, queuedId, {
      content: typeof body.content === 'string' ? body.content : undefined,
      mode: body.mode === 'steer' ? 'steer' : body.mode === 'queue' ? 'queue' : undefined,
      direction: body.direction === 'up' ? 'up' : body.direction === 'down' ? 'down' : undefined,
    });
    return { items };
  });

  app.delete('/api/channels/:channelId/queue/:queuedId', async (req, reply) => {
    const { channelId, queuedId } = req.params as { channelId: string; queuedId: string };
    const channel = store.getChannel(channelId);
    if (!channel) return reply.code(404).send({ error: 'Channel not found' });
    return { items: orchestrator.removeQueuedMessage(channelId, queuedId) };
  });

  app.get('/api/messages/:messageId/steps', async (req, reply) => {
    const { messageId } = req.params as { messageId: string };
    const message = store.getMessage(messageId, { includeSteps: false });
    if (!message) return reply.code(404).send({ error: 'Message not found' });
    const steps = store.listMessageSteps(messageId);
    return { messageId, steps };
  });

  // -------------------------------------------------------------------------
  // Message Attachments (Images & Files)
  // -------------------------------------------------------------------------

  const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']);

  app.get('/api/attachments', async (req) => {
    const q = (req.query ?? {}) as { channelId?: string; agentId?: string; limit?: string };
    const limit = q.limit ? Math.max(1, Math.min(200, Number(q.limit) || 50)) : 50;
    const attachments = store.listAttachments({
      channelId: q.channelId?.trim() || undefined,
      agentId: q.agentId?.trim() || undefined,
      limit,
    });
    return { attachments };
  });

  app.post('/api/attachments', async (req, reply) => {
    const input = UploadAttachmentInputSchema.parse(req.body);
    const agent = store.getAgent(input.agentId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const channel = store.getChannel(input.channelId);
    if (!channel) return reply.code(404).send({ error: 'Channel not found' });

    const cleanB64 = input.dataBase64.replace(/^data:[^;]+;base64,/, '').trim();
    const bytes = Buffer.from(cleanB64, 'base64');
    if (bytes.length === 0) {
      return reply.code(400).send({ error: 'Attachment file is empty.' });
    }

    const adv = store.getGlobalSettings().advanced;
    const normalizedMime = input.mimeType.toLowerCase() === 'image/jpg' ? 'image/jpeg' : input.mimeType.toLowerCase();
    const isImage = ALLOWED_IMAGE_MIMES.has(normalizedMime);
    const maxBytes = (isImage ? adv.maxImageUploadMb : adv.maxFileUploadMb) * 1024 * 1024;
    if (bytes.length > maxBytes) {
      const limitLabel = `${isImage ? adv.maxImageUploadMb : adv.maxFileUploadMb} MB`;
      return reply.code(413).send({
        error: `"${input.filename}" exceeds the ${limitLabel} ${isImage ? 'image' : 'file'} upload limit.`,
      });
    }

    const attId = `att-${crypto.randomUUID().slice(0, 12)}`;
    const saved = workspaces.saveAttachmentFile(agent.workspacePath, attId, input.filename, bytes);
    const textPreview = isImage ? null : extractSafeTextPreview(bytes, input.filename, normalizedMime);

    const attachment = store.createAttachment({
      id: attId,
      agentId: agent.id,
      channelId: channel.id,
      kind: isImage ? 'image' : 'file',
      filename: input.filename,
      storedName: saved.storedName,
      workspaceRelPath: saved.workspaceRelPath,
      mimeType: normalizedMime || 'application/octet-stream',
      sizeBytes: saved.sizeBytes,
      textPreview,
    });
    return reply.code(201).send({ attachment });
  });

  app.get('/api/attachments/:id/content', generalRateLimit, async (req, reply) => {
    const { id } = req.params as { id: string };
    const attachment = store.getAttachment(id);
    if (!attachment) return reply.code(404).send({ error: 'Attachment not found' });
    const agent = store.getAgent(attachment.agentId);
    if (!agent) return reply.code(404).send({ error: 'Owning agent not found' });

    const fullPath = workspaces.resolveAttachmentPath(agent.workspacePath, attachment.workspaceRelPath);
    if (!fs.existsSync(fullPath)) return reply.code(404).send({ error: 'Attachment file missing on disk' });

    const download = String((req.query as Record<string, unknown>)?.download ?? '') === '1';
    const lowerMime = attachment.mimeType.toLowerCase();
    const isUnsafeInline =
      lowerMime.includes('html') ||
      lowerMime.includes('svg') ||
      lowerMime.includes('javascript');

    const safeFilename = attachment.filename.replace(/["\r\n]/g, '_');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'private, max-age=3600');

    if (download) {
      reply.header('Content-Type', attachment.mimeType || 'application/octet-stream');
      reply.header('Content-Disposition', `attachment; filename="${safeFilename}"`);
    } else if (isUnsafeInline) {
      reply.header('Content-Type', 'text/plain; charset=utf-8');
      reply.header('Content-Disposition', `inline; filename="${safeFilename}"`);
    } else {
      reply.header('Content-Type', attachment.mimeType || 'application/octet-stream');
      reply.header('Content-Disposition', `inline; filename="${safeFilename}"`);
    }

    return reply.send(fs.readFileSync(fullPath));
  });

  app.delete('/api/attachments/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const attachment = store.getAttachment(id);
    if (!attachment) return reply.code(404).send({ error: 'Attachment not found' });
    if (attachment.messageId) {
      return reply.code(409).send({ error: 'Cannot delete an attachment already linked to a sent message.' });
    }
    const agent = store.getAgent(attachment.agentId);
    if (agent) {
      workspaces.deleteAttachmentFile(agent.workspacePath, attachment.workspaceRelPath);
    }
    store.deleteAttachment(id);
    return { ok: true };
  });

  // -------------------------------------------------------------------------
  // Jobs & Audit Logs
  // -------------------------------------------------------------------------

  app.get('/api/jobs', async () => ({ jobs: store.listJobs(50) }));

  app.post('/api/jobs/cancel-all', async () => {
    const result = orchestrator.cancelAllJobs();
    return { ok: true, ...result };
  });

  app.post('/api/jobs/:id/cancel', async (req, reply) => {
    const { id } = req.params as { id: string };
    const job = orchestrator.cancelJob(id);
    if (!job) return reply.code(404).send({ error: 'Job not found' });
    return { job };
  });

  // -------------------------------------------------------------------------
  // Live Agent Environment (Terminal, Scoped Files + Shared, Activity)
  // -------------------------------------------------------------------------

  app.get('/api/env/:agentId/terminal', async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const agent = store.getAgent(agentId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    if (!environmentRuntime) return reply.code(503).send({ error: 'EnvironmentRuntime unavailable' });
    return {
      state: environmentRuntime.getTerminalState(agent),
      buffer: environmentRuntime.getTerminalBuffer(agent.id),
    };
  });

  app.post('/api/env/:agentId/terminal/takeover', async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const agent = store.getAgent(agentId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    if (!environmentRuntime) return reply.code(503).send({ error: 'EnvironmentRuntime unavailable' });
    const body = (req.body ?? {}) as { enabled?: boolean };
    return { state: environmentRuntime.setTerminalTakeover(agent, Boolean(body.enabled)) };
  });

  app.post('/api/env/:agentId/terminal/kill', async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const agent = store.getAgent(agentId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    if (!environmentRuntime) return reply.code(503).send({ error: 'EnvironmentRuntime unavailable' });
    const killed = environmentRuntime.killRunningCommand(agent.id);
    return { ok: true, killed, state: environmentRuntime.getTerminalState(agent) };
  });

  app.get('/api/env/:agentId/files', async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const agent = store.getAgent(agentId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    if (!environmentRuntime) return reply.code(503).send({ error: 'EnvironmentRuntime unavailable' });
    const q = (req.query ?? {}) as { scope?: string };
    if (q.scope === 'agent_workspace') {
      const wsFiles = workspaces.listFiles(agent.workspacePath).map((f) => ({
        scope: 'workspace' as const,
        path: f.path,
        name: f.name,
        size: f.size,
        isDirectory: f.isDirectory,
        updatedAt: f.updatedAt,
      }));
      return { files: wsFiles, sharedDir: environmentRuntime.sharedDir };
    }
    const scope = q.scope === 'workspace' || q.scope === 'shared' ? q.scope : 'all';
    return {
      files: environmentRuntime.listFiles(agent, scope),
      sharedDir: environmentRuntime.sharedDir,
    };
  });

  app.get('/api/env/:agentId/files/content', generalRateLimit, async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const agent = store.getAgent(agentId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    if (!environmentRuntime) return reply.code(503).send({ error: 'EnvironmentRuntime unavailable' });
    const q = (req.query ?? {}) as { scope?: string; path?: string; download?: string };
    const relPath = String(q.path ?? '');
    if (!relPath) return reply.code(400).send({ error: 'path query param is required' });
    if (q.scope === 'agent_workspace') {
      const { fullPath: full, normalizedPath: norm } = workspaces.resolveFilesPath(agent.workspacePath, relPath);
      if (!fs.existsSync(full)) return reply.code(404).send({ error: `File not found: ${relPath}` });
      const stat = fs.statSync(full);
      if (stat.isDirectory()) return reply.code(400).send({ error: `Path is a directory: ${relPath}` });
      if (stat.size > 15 * 1024 * 1024) return reply.code(413).send({ error: 'File exceeds 15 MB download limit' });
      const bytes = fs.readFileSync(full);
      const ext = path.extname(full).toLowerCase();
      const mimeMap: Record<string, string> = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.gif': 'image/gif',
        '.svg': 'image/svg+xml',
        '.pdf': 'application/pdf',
        '.json': 'application/json',
        '.md': 'text/markdown; charset=utf-8',
        '.txt': 'text/plain; charset=utf-8',
      };
      const mimeType = mimeMap[ext] ?? 'text/plain; charset=utf-8';
      const isBinary = mimeType.startsWith('image/') || mimeType === 'application/pdf' || bytes.subarray(0, 512).includes(0);
      if (q.download === '1' || isBinary) {
        reply.header('Content-Type', mimeType);
        reply.header('X-Content-Type-Options', 'nosniff');
        if (q.download === '1') {
          reply.header('Content-Disposition', `attachment; filename="${path.basename(full).replace(/"/g, '')}"`);
        }
        return reply.send(bytes);
      }
      return {
        scope: 'agent_workspace',
        path: norm,
        name: path.basename(full),
        size: stat.size,
        mimeType,
        content: bytes.subarray(0, 512 * 1024).toString('utf-8'),
      };
    }
    const scope: 'workspace' | 'shared' = q.scope === 'shared' ? 'shared' : 'workspace';
    const file = environmentRuntime.readFile(agent, scope, relPath);
    if (q.download === '1' || file.isBinary) {
      reply.header('Content-Type', file.mimeType);
      reply.header('X-Content-Type-Options', 'nosniff');
      if (q.download === '1') {
        reply.header('Content-Disposition', `attachment; filename="${file.name.replace(/"/g, '')}"`);
      }
      return reply.send(file.bytes ?? Buffer.from(file.content ?? '', 'utf-8'));
    }
    return {
      scope: file.scope,
      path: file.path,
      name: file.name,
      size: file.size,
      mimeType: file.mimeType,
      content: file.content ?? '',
    };
  });

  app.post('/api/env/:agentId/files/upload', generalRateLimit, async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const agent = store.getAgent(agentId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    if (!environmentRuntime) return reply.code(503).send({ error: 'EnvironmentRuntime unavailable' });
    const body = (req.body ?? {}) as { scope?: string; path?: string; dataBase64?: string; content?: string };
    const relPath = String(body.path ?? '').trim();
    if (!relPath) return reply.code(400).send({ error: 'path is required' });
    const rawB64 =
      typeof body.dataBase64 === 'string'
        ? body.dataBase64.replace(/^data:[^;,]+;base64,/i, '')
        : null;
    const bytes =
      rawB64 !== null
        ? Buffer.from(rawB64, 'base64')
        : Buffer.from(String(body.content ?? ''), 'utf-8');
    if (bytes.length > 20 * 1024 * 1024) {
      return reply.code(413).send({ error: 'File exceeds 20 MB upload limit' });
    }
    if (body.scope === 'agent_workspace') {
      const { fullPath: full, normalizedPath: norm } = workspaces.resolveFilesPath(agent.workspacePath, relPath);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      const { fullPath: verified } = workspaces.resolveFilesPath(agent.workspacePath, norm);
      const existed = fs.existsSync(verified);
      fs.writeFileSync(verified, bytes);
      const stat = fs.statSync(verified);
      eventBus.emitEvent({
        type: 'env_file_changed',
        data: {
          agentId: agent.id,
          scope: 'workspace',
          path: norm,
          event: existed ? 'modified' : 'created',
          timestamp: new Date().toISOString(),
        },
      });
      return reply.code(201).send({
        file: {
          scope: 'workspace' as const,
          path: norm,
          name: path.basename(verified),
          size: stat.size,
          isDirectory: false,
          updatedAt: stat.mtime.toISOString(),
        },
      });
    }
    const scope: 'workspace' | 'shared' = body.scope === 'shared' ? 'shared' : 'workspace';
    const entry = environmentRuntime.writeFile(agent, scope, relPath, bytes);
    return reply.code(201).send({ file: entry });
  });

  app.delete('/api/env/:agentId/files', generalRateLimit, async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const agent = store.getAgent(agentId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    if (!environmentRuntime) return reply.code(503).send({ error: 'EnvironmentRuntime unavailable' });
    const q = (req.query ?? {}) as { scope?: string; path?: string };
    const relPath = String(q.path ?? '');
    if (!relPath) return reply.code(400).send({ error: 'path query param is required' });
    if (q.scope === 'agent_workspace') {
      const { fullPath: full } = workspaces.resolveFilesPath(agent.workspacePath, relPath);
      if (!fs.existsSync(full)) return { ok: true, deleted: false };
      const stat = fs.statSync(full);
      if (stat.isDirectory()) {
        return reply.code(400).send({ error: 'Refusing to recursively delete a directory via scope=agent_workspace.' });
      }
      fs.unlinkSync(full);
      return { ok: true, deleted: true };
    }
    const scope: 'workspace' | 'shared' = q.scope === 'shared' ? 'shared' : 'workspace';
    const deleted = environmentRuntime.deleteFile(agent, scope, relPath);
    return { ok: true, deleted };
  });

  app.get('/api/env/:agentId/activity', async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const agent = store.getAgent(agentId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    if (!environmentRuntime) return reply.code(503).send({ error: 'EnvironmentRuntime unavailable' });
    const q = (req.query ?? {}) as { limit?: string };
    const limit = Math.min(Math.max(Number(q.limit ?? 100) || 100, 1), 200);
    return { items: environmentRuntime.listActivity(agent.id, limit) };
  });

  app.get('/api/audit', async (req) => {
    const query = req.query as { agentId?: string; limit?: string };
    const limit = query.limit ? Number(query.limit) : 60;
    return {
      logs: store.listAuditLogs({
        agentId: query.agentId || undefined,
        limit: Number.isFinite(limit) ? limit : 60,
      }),
    };
  });

  // -------------------------------------------------------------------------
  // Approvals (operator approval Queue)
  // -------------------------------------------------------------------------

  app.get('/api/approvals', async (req) => {
    const query = req.query as { status?: string; channelId?: string; agentId?: string; limit?: string };
    const statusParsed = query.status ? ApprovalStatusSchema.safeParse(query.status) : null;
    const limit = query.limit ? Number(query.limit) : 100;
    return {
      approvals: store.listApprovals({
        status: statusParsed?.success ? statusParsed.data : undefined,
        channelId: query.channelId || undefined,
        agentId: query.agentId || undefined,
        limit: Number.isFinite(limit) ? limit : 100,
      }),
    };
  });

  app.post('/api/approvals/:id/resolve', async (req) => {
    const { id } = req.params as { id: string };
    const input = ResolveApprovalInputSchema.parse(req.body);
    const approval = approvalGate.resolveApproval(id, input);
    return { approval };
  });

  // Standing Approval Grants (Scoped, Revocable Long-Term Approvals)
  app.get('/api/approvals/grants', async (req) => {
    const query = req.query as { agentId?: string; includeRevoked?: string };
    const includeRevoked = query.includeRevoked === '1' || query.includeRevoked === 'true';
    return {
      grants: store.listApprovalGrants({
        agentId: query.agentId || undefined,
        includeRevoked,
      }),
    };
  });

  app.post('/api/approvals/grants', async (req, reply) => {
    const input = CreateApprovalGrantInputSchema.parse(req.body);
    const agent = store.getAgent(input.agentId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });

    const rawTool = input.toolName.trim();
    const inferredRisk = classifyToolRisk(rawTool);
    if (!isStandingGrantEligible(rawTool, inferredRisk)) {
      return reply.code(400).send({
        error: `Standing approvals are forbidden for "${rawTool}" (${inferredRisk}). Payments, transfers, deletions, and settings changes always require manual approval.`,
      });
    }

    const cleanHandle = input.vaultHandle
      ? input.vaultHandle.replace(/^vault:\/\//i, '').trim().toLowerCase()
      : null;
    const cleanDomain = input.domainScope?.trim() || null;

    if (VAULT_LOGIN_GRANT_TOOLS.has(rawTool)) {
      if (!cleanHandle) {
        return reply.code(400).send({ error: `vaultHandle is required for standing grant on "${rawTool}".` });
      }
      if (!cleanDomain) {
        return reply.code(400).send({ error: `domainScope is required for standing grant on "${rawTool}".` });
      }
    }
    if (BROWSER_INTERACTION_GRANT_TOOLS.has(rawTool) && !cleanDomain) {
      return reply.code(400).send({ error: `domainScope is required for standing grant on "${rawTool}".` });
    }

    const expiresAt =
      input.expiresAt !== undefined
        ? input.expiresAt
        : typeof input.durationHours === 'number' && Number.isFinite(input.durationHours) && input.durationHours > 0
          ? new Date(Date.now() + input.durationHours * 3600_000).toISOString()
          : null;

    const grant = store.createApprovalGrant({
      agentId: agent.id,
      toolName: rawTool,
      vaultHandle: cleanHandle,
      domainScope: cleanDomain,
      accountScope: input.accountScope ?? (cleanHandle ? `vault://${cleanHandle}` : null),
      label: input.label?.trim() || `${rawTool}${cleanDomain ? ` @ ${cleanDomain}` : ''}`,
      expiresAt,
    });
    eventBus.emitEvent({ type: 'approval_grants_updated', data: { agentId: agent.id } });
    const audit = store.logAudit({
      agentId: agent.id,
      actionType: 'approval_grant_created',
      toolName: rawTool,
      accountScope: grant.accountScope,
      inputSummary: JSON.stringify({
        grantId: grant.id,
        vaultHandle: grant.vaultHandle,
        domainScope: grant.domainScope,
        expiresAt: grant.expiresAt,
      }),
      outputSummary: `Standing grant created: ${grant.label}`,
      decision: 'grant_created',
    });
    eventBus.emitEvent({ type: 'audit_logged', data: audit });
    return reply.code(201).send({ grant });
  });

  app.delete('/api/approvals/grants/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const grant = store.revokeApprovalGrant(id);
    if (!grant) return reply.code(404).send({ error: 'Approval grant not found' });
    eventBus.emitEvent({ type: 'approval_grants_updated', data: { agentId: grant.agentId } });
    const audit = store.logAudit({
      agentId: grant.agentId,
      actionType: 'approval_grant_revoked',
      toolName: grant.toolName,
      accountScope: grant.accountScope,
      inputSummary: JSON.stringify({ grantId: grant.id }),
      outputSummary: `Standing grant revoked: ${grant.label}`,
      decision: 'grant_revoked',
    });
    eventBus.emitEvent({ type: 'audit_logged', data: audit });
    return { ok: true, grant };
  });

  // -------------------------------------------------------------------------
  // Built-in Tools Catalog & MCP Client Hub
  // -------------------------------------------------------------------------

  app.get('/api/tools/builtin', async () => ({ tools: BUILTIN_TOOL_CATALOG }));

  app.get('/api/mcp/servers', async () => ({ servers: store.listMcpServers() }));

  app.post('/api/mcp/servers', async (req, reply) => {
    const input = CreateMcpServerInputSchema.parse(req.body);
    const server = store.createMcpServer(input);
    eventBus.emitEvent({ type: 'mcp_status', data: server });
    return reply.code(201).send({ server });
  });

  app.patch('/api/mcp/servers/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const patch = UpdateMcpServerInputSchema.parse(req.body);
    const updated = store.updateMcpServer(id, patch);
    if (!updated) return reply.code(404).send({ error: 'MCP server not found' });
    eventBus.emitEvent({ type: 'mcp_status', data: updated });
    return { server: updated };
  });

  app.delete('/api/mcp/servers/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    await mcpHub.disconnectServer(id, false);
    const deleted = store.deleteMcpServer(id);
    if (!deleted) return reply.code(404).send({ error: 'MCP server not found' });
    return { ok: true };
  });

  app.post('/api/mcp/servers/:id/connect', async (req) => {
    const { id } = req.params as { id: string };
    const server = await mcpHub.connectServer(id);
    return { server };
  });

  app.post('/api/mcp/servers/:id/disconnect', async (req, reply) => {
    const { id } = req.params as { id: string };
    const server = await mcpHub.disconnectServer(id, true);
    if (!server) return reply.code(404).send({ error: 'MCP server not found' });
    return { server };
  });

  app.get('/api/agents/:id/mcp-bindings', async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    return { bindings: store.listAgentMcpBindings(id) };
  });

  app.put('/api/agents/:id/mcp-bindings/:serverId', async (req, reply) => {
    const { id, serverId } = req.params as { id: string; serverId: string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const server = store.getMcpServer(serverId);
    if (!server) return reply.code(404).send({ error: 'MCP server not found' });
    const input = UpsertAgentMcpBindingInputSchema.parse(req.body);
    const binding = store.upsertAgentMcpBinding({
      agentId: id,
      mcpServerId: serverId,
      accountScope: input.accountScope,
      allowedTools: input.allowedTools,
      requireApprovalOverrides: input.requireApprovalOverrides,
    });
    return { binding };
  });

  app.delete('/api/agents/:id/mcp-bindings/:serverId', async (req, reply) => {
    const { id, serverId } = req.params as { id: string; serverId: string };
    const deleted = store.deleteAgentMcpBinding(id, serverId);
    if (!deleted) return reply.code(404).send({ error: 'MCP binding not found' });
    return { ok: true };
  });

  // -------------------------------------------------------------------------
  // Cron Routines
  // -------------------------------------------------------------------------

  app.get('/api/routines', async () => ({ routines: store.listRoutines() }));

  app.post('/api/routines', async (req, reply) => {
    const input = CreateRoutineInputSchema.parse(req.body);
    parseCronExpression(input.cronExpr);
    const agent = store.getAgent(input.agentId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const channelId = input.channelId ?? agent.dmChannelId;
    if (!channelId) return reply.code(400).send({ error: 'Agent has no target channel' });
    const nextRunAt = input.enabled ? computeNextRun(input.cronExpr, new Date(), input.timezone) : null;
    const routine = store.createRoutine({
      name: input.name,
      agentId: agent.id,
      channelId,
      cronExpr: input.cronExpr,
      timezone: input.timezone,
      promptMd: input.promptMd,
      quietExitEnabled: input.quietExitEnabled,
      enabled: input.enabled,
      nextRunAt,
    });
    eventBus.emitEvent({ type: 'routine_updated', data: routine });
    return reply.code(201).send({ routine });
  });

  app.patch('/api/routines/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = store.getRoutine(id);
    if (!existing) return reply.code(404).send({ error: 'Routine not found' });
    const patch = UpdateRoutineInputSchema.parse(req.body);
    const nextCron = patch.cronExpr ?? existing.cronExpr;
    const nextTz = patch.timezone ?? existing.timezone;
    const nextEnabled = patch.enabled ?? existing.enabled;
    parseCronExpression(nextCron);
    const nextRunAt = nextEnabled ? computeNextRun(nextCron, new Date(), nextTz) : null;
    const routine = store.updateRoutine(id, { ...patch, nextRunAt })!;
    eventBus.emitEvent({ type: 'routine_updated', data: routine });
    return { routine };
  });

  app.delete('/api/routines/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = store.deleteRoutine(id);
    if (!ok) return reply.code(404).send({ error: 'Routine not found' });
    return { ok: true };
  });

  app.post('/api/routines/:id/run', async (req) => {
    const { id } = req.params as { id: string };
    const job = routineScheduler.runRoutineNow(id);
    return { job };
  });

  // -------------------------------------------------------------------------
  // Local Webhooks
  // -------------------------------------------------------------------------

  app.get('/api/webhooks', async () => ({ webhooks: store.listWebhooks() }));

  app.post('/api/webhooks', async (req, reply) => {
    const input = CreateWebhookInputSchema.parse(req.body);
    const agent = store.getAgent(input.agentId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const channelId = input.channelId ?? agent.dmChannelId;
    if (!channelId) return reply.code(400).send({ error: 'Agent has no target channel' });
    const slug = input.slug ?? `${slugify(input.name)}-${Date.now().toString(36).slice(-4)}`;
    const secret = generateWebhookSecret();
    const webhook = store.createWebhook({
      name: input.name,
      slug,
      agentId: agent.id,
      channelId,
      secretHash: hashWebhookSecret(secret),
      promptTemplate: input.promptTemplate,
      quietExitEnabled: input.quietExitEnabled,
      enabled: input.enabled,
    });
    // Secret is returned ONCE upon creation and never retrievable again.
    return reply.code(201).send({ webhook, secret });
  });

  app.patch('/api/webhooks/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const patch = UpdateWebhookInputSchema.parse(req.body);
    const webhook = store.updateWebhook(id, patch);
    if (!webhook) return reply.code(404).send({ error: 'Webhook not found' });
    return { webhook };
  });

  app.post('/api/webhooks/:id/rotate-secret', async (req, reply) => {
    const { id } = req.params as { id: string };
    const secret = generateWebhookSecret();
    const webhook = store.updateWebhook(id, { secretHash: hashWebhookSecret(secret) });
    if (!webhook) return reply.code(404).send({ error: 'Webhook not found' });
    return { webhook, secret };
  });

  app.delete('/api/webhooks/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = store.deleteWebhook(id);
    if (!ok) return reply.code(404).send({ error: 'Webhook not found' });
    return { ok: true };
  });

  // -------------------------------------------------------------------------
  // Encrypted Local Vault (metadata only on GET — NEVER returns plaintext!)
  // -------------------------------------------------------------------------

  app.get('/api/vault/handles', async () => ({
    keySource: vaultService.keySource,
    handles: vaultService.listHandles(),
  }));

  app.post('/api/vault/handles', async (req, reply) => {
    const input = CreateVaultEntryInputSchema.parse(req.body);
    const handle = vaultService.createEntry(input);
    return reply.code(201).send({ handle });
  });

  app.patch('/api/vault/handles/:handle', async (req, reply) => {
    const { handle } = req.params as { handle: string };
    const patch = UpdateVaultEntryInputSchema.parse(req.body);
    const updated = vaultService.updateEntry(handle, patch);
    if (!updated) return reply.code(404).send({ error: 'Vault handle not found' });
    return { handle: updated };
  });

  app.delete('/api/vault/handles/:handle', async (req, reply) => {
    const { handle } = req.params as { handle: string };
    const deleted = vaultService.deleteEntry(handle);
    if (!deleted) return reply.code(404).send({ error: 'Vault handle not found' });
    return { ok: true };
  });

  // -------------------------------------------------------------------------
  // Isolated Persistent Browser Profiles & Human Takeover
  // -------------------------------------------------------------------------

  app.get('/api/browser/profiles', async () => ({ profiles: browserManager.listProfiles() }));

  app.post('/api/browser/profiles', async (req, reply) => {
    const input = CreateBrowserProfileInputSchema.parse(req.body);
    const profile = browserManager.createProfile(input);
    return reply.code(201).send({ profile });
  });

  app.delete('/api/browser/profiles/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = await browserManager.deleteProfile(id, { removeDir: true });
    if (!ok) return reply.code(404).send({ error: 'Browser profile not found' });
    return { ok: true };
  });

  app.post('/api/browser/profiles/:id/navigate', async (req) => {
    const { id } = req.params as { id: string };
    const body = req.body as { url?: string };
    const result = await browserManager.navigate(id, String(body?.url ?? ''));
    return { result, profile: browserManager.getProfile(id) };
  });

  app.get('/api/browser/profiles/:id/screenshot', async (req, reply) => {
    const { id } = req.params as { id: string };
    const buf = await browserManager.captureScreenshot(id);
    reply.header('Content-Type', 'image/jpeg');
    reply.header('Cache-Control', 'no-store');
    return reply.send(buf);
  });

  app.post('/api/browser/profiles/:id/interact', async (req) => {
    const { id } = req.params as { id: string };
    const input = BrowserInteractInputSchema.parse(req.body);
    const profile = await browserManager.interact(id, input);
    return { profile };
  });

  app.post('/api/browser/profiles/:id/takeover', async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { reason?: string; headed?: boolean };
    const profile = body.headed
      ? await browserManager.startHeadedTakeover(id, body.reason)
      : await browserManager.takeOver(id, body.reason);
    return { profile };
  });

  app.post('/api/browser/profiles/:id/hand-back', async (req) => {
    const { id } = req.params as { id: string };
    const profile = await browserManager.handBack(id);
    return { profile };
  });

  app.get('/api/browser/profiles/:id/tabs', async (req) => {
    const { id } = req.params as { id: string };
    return { tabs: browserManager.listTabs(id) };
  });

  app.post('/api/browser/profiles/:id/tabs', async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { url?: string; pinned?: boolean; temporary?: boolean };
    return await browserManager.openTab(id, body);
  });

  app.post('/api/browser/profiles/:id/tabs/:tabId/switch', async (req) => {
    const { id, tabId } = req.params as { id: string; tabId: string };
    return { profile: await browserManager.switchTab(id, tabId) };
  });

  app.post('/api/browser/profiles/:id/tabs/:tabId/pin', async (req) => {
    const { id, tabId } = req.params as { id: string; tabId: string };
    const body = (req.body ?? {}) as { pinned?: boolean };
    return { profile: browserManager.pinTab(id, tabId, Boolean(body.pinned)) };
  });

  app.delete('/api/browser/profiles/:id/tabs/:tabId', async (req) => {
    const { id, tabId } = req.params as { id: string; tabId: string };
    return await browserManager.closeTab(id, tabId);
  });

  app.post('/api/browser/profiles/:id/tabs/close-temp', async (req) => {
    const { id } = req.params as { id: string };
    const closed = await browserManager.closeTemporaryTabs(id);
    return { closed, profile: browserManager.getProfile(id) };
  });

  app.post('/api/browser/profiles/:id/back', async (req) => {
    const { id } = req.params as { id: string };
    return { profile: await browserManager.goBack(id) };
  });

  app.post('/api/browser/profiles/:id/forward', async (req) => {
    const { id } = req.params as { id: string };
    return { profile: await browserManager.goForward(id) };
  });

  app.post('/api/browser/profiles/:id/reload', async (req) => {
    const { id } = req.params as { id: string };
    return { profile: await browserManager.reload(id) };
  });

  app.post('/api/browser/profiles/:id/resume', async (req) => {
    const { id } = req.params as { id: string };
    const profile = await browserManager.resumeHeadless(id);
    return { profile };
  });

  app.post('/api/browser/profiles/:id/stop', async (req) => {
    const { id } = req.params as { id: string };
    const profile = await browserManager.stopProfile(id);
    return { profile };
  });

  // -------------------------------------------------------------------------
  // Teach a Task Workflow Recorder (Phase 4)
  // -------------------------------------------------------------------------

  app.get('/api/teach', async () => ({
    recordings: teachRecorder
      ? store.listTeachRecordings().map((r) => teachRecorder.enrichRecording(r))
      : [],
  }));

  app.post('/api/teach/start', async (req, reply) => {
    const input = StartTeachInputSchema.parse(req.body);
    try {
      const recording = await teachRecorder.startRecording(input);
      return reply.code(201).send({ recording });
    } catch (err) {
      const e = err as { statusCode?: number; message?: string };
      if (e?.statusCode === 400 || e?.statusCode === 404 || e?.statusCode === 503) {
        return reply.code(e.statusCode).send({ error: e.message ?? 'Teach recording failed to start' });
      }
      throw err;
    }
  });

  app.post('/api/teach/:id/stop', async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { channelId?: string; postToChat?: boolean; name?: string };
    const recording = await teachRecorder.stopAndDraft(id, {
      channelId: typeof body.channelId === 'string' ? body.channelId : undefined,
      postToChat: Boolean(body.postToChat),
      name: typeof body.name === 'string' ? body.name : undefined,
    });
    return { recording };
  });

  app.post('/api/teach/:id/cancel', async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = await teachRecorder.cancelRecording(id);
    if (!ok) return reply.code(404).send({ error: 'Recording not found' });
    return { ok: true };
  });

  app.post('/api/teach/:id/dismiss', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { channelId?: string };
    const ok = teachRecorder.dismissDraft(id, typeof body.channelId === 'string' ? body.channelId : undefined);
    if (!ok) return reply.code(404).send({ error: 'Recording not found' });
    return { ok: true };
  });

  app.post('/api/teach/:id/save', async (req) => {
    const { id } = req.params as { id: string };
    const input = SaveTeachSkillInputSchema.parse(req.body);
    return teachRecorder.saveSkill(id, input);
  });

  app.delete('/api/teach/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = store.deleteTeachRecording(id);
    if (!ok) return reply.code(404).send({ error: 'Recording not found' });
    return { ok: true };
  });

  // -------------------------------------------------------------------------
  // Shared Structured Tables (Phase 4)
  // -------------------------------------------------------------------------

  app.get('/api/tables', async () => ({ tables: store.listSharedTables() }));

  app.post('/api/tables', async (req, reply) => {
    const input = CreateSharedTableInputSchema.parse(req.body);
    let slug = input.slug ?? slugify(input.name);
    if (store.getSharedTable(slug)) {
      slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
    }
    const table = store.createSharedTable({
      name: input.name,
      slug,
      description: input.description,
      columns: input.columns,
      isScratch: input.isScratch,
      expiresAt: input.expiresAt,
    });
    eventBus.emitEvent({ type: 'table_updated', data: { tableId: table.id, tableSlug: table.slug } });
    return reply.code(201).send({ table });
  });

  app.post('/api/tables/sweep', async (req) => {
    const input = SweepTablesInputSchema.parse(req.body ?? {});
    const result = store.sweepSharedTables(input);
    if (!result.dryRun && result.deletedCount > 0) {
      for (const t of result.deletedTables) {
        eventBus.emitEvent({ type: 'table_updated', data: { tableId: t.id, tableSlug: t.slug } });
      }
    }
    return result;
  });

  app.patch('/api/tables/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const input = UpdateSharedTableInputSchema.parse(req.body);
    if (input.columns) {
      const seen = new Set<string>();
      for (const col of input.columns) {
        if (seen.has(col.key)) {
          return reply.code(400).send({ error: `Duplicate column key: ${col.key}` });
        }
        seen.add(col.key);
      }
    }
    const res = store.updateSharedTableWithReport(id, input);
    if (!res) return reply.code(404).send({ error: 'Table not found' });
    eventBus.emitEvent({ type: 'table_updated', data: { tableId: res.table.id, tableSlug: res.table.slug } });
    return {
      table: res.table,
      ...(res.migrationReport ? { migrationReport: res.migrationReport } : {}),
      ...(res.migrationReport?.warning ? { warning: res.migrationReport.warning } : {}),
    };
  });

  app.delete('/api/tables/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const table = store.getSharedTable(id);
    if (!table) return reply.code(404).send({ error: 'Table not found' });
    store.deleteSharedTable(table.id);
    eventBus.emitEvent({ type: 'table_updated', data: { tableId: table.id, tableSlug: table.slug } });
    return { ok: true };
  });

  app.get('/api/tables/:id/rows', async (req, reply) => {
    const { id } = req.params as { id: string };
    const table = store.getSharedTable(id);
    if (!table) return reply.code(404).send({ error: 'Table not found' });
    return { table, rows: store.listSharedRows(table.id) };
  });

  app.post('/api/tables/:id/rows', async (req, reply) => {
    const { id } = req.params as { id: string };
    const table = store.getSharedTable(id);
    if (!table) return reply.code(404).send({ error: 'Table not found' });
    const input = UpsertSharedRowInputSchema.parse(req.body);
    const row = store.upsertSharedRow({
      tableId: table.id,
      rowId: input.rowId,
      data: input.data,
      createdBy: input.createdBy,
    });
    eventBus.emitEvent({ type: 'table_updated', data: { tableId: table.id, tableSlug: table.slug } });
    return reply.code(201).send({ row });
  });

  app.patch('/api/tables/:id/rows/:rowId', async (req, reply) => {
    const { id, rowId } = req.params as { id: string; rowId: string };
    const table = store.getSharedTable(id);
    if (!table) return reply.code(404).send({ error: 'Table not found' });
    if (!store.getSharedRow(table.id, rowId)) {
      return reply.code(404).send({ error: 'Row not found' });
    }
    const input = UpsertSharedRowInputSchema.parse(req.body);
    const row = store.upsertSharedRow({
      tableId: table.id,
      rowId,
      data: input.data,
      createdBy: input.createdBy,
    });
    eventBus.emitEvent({ type: 'table_updated', data: { tableId: table.id, tableSlug: table.slug } });
    return { row };
  });

  app.delete('/api/tables/:id/rows/:rowId', async (req, reply) => {
    const { id, rowId } = req.params as { id: string; rowId: string };
    const table = store.getSharedTable(id);
    if (!table) return reply.code(404).send({ error: 'Table not found' });
    const ok = store.deleteSharedRow(table.id, rowId);
    if (!ok) return reply.code(404).send({ error: 'Row not found' });
    eventBus.emitEvent({ type: 'table_updated', data: { tableId: table.id, tableSlug: table.slug } });
    return { ok: true };
  });

  // -------------------------------------------------------------------------
  // Agent-Maintained Dashboards
  // -------------------------------------------------------------------------

  app.get('/api/dashboards', async () => ({ dashboards: store.listDashboards() }));

  app.get('/api/dashboards/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const dashboard = store.getDashboard(id);
    if (!dashboard) return reply.code(404).send({ error: 'Dashboard not found' });
    return { dashboard, resolvedTables: store.resolveDashboardTables(dashboard) };
  });

  app.post('/api/dashboards', async (req, reply) => {
    const input = CreateDashboardInputSchema.parse(req.body);
    let slug = input.slug ?? slugify(input.title);
    if (store.getDashboard(slug)) {
      slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
    }
    for (const w of input.widgets ?? []) {
      validateDashboardWidgetTableBinding(store, w);
    }
    const dashboard = store.createDashboard({
      slug,
      title: input.title,
      description: input.description,
      ownerAgentId: input.ownerAgentId ?? null,
      widgets: input.widgets,
      createdBy: input.createdBy,
    });
    eventBus.emitEvent({ type: 'dashboard_updated', data: dashboard });
    return reply.code(201).send({ dashboard });
  });

  app.patch('/api/dashboards/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const patch = UpdateDashboardInputSchema.parse(req.body);
    for (const w of patch.widgets ?? []) {
      validateDashboardWidgetTableBinding(store, w);
    }
    const updated = store.updateDashboard(id, patch);
    if (!updated) return reply.code(404).send({ error: 'Dashboard not found' });
    eventBus.emitEvent({ type: 'dashboard_updated', data: updated });
    return { dashboard: updated };
  });

  app.post('/api/dashboards/:id/widgets', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { widget } = UpsertDashboardWidgetInputSchema.parse(req.body);
    validateDashboardWidgetTableBinding(store, widget);
    const result = store.upsertDashboardWidget(id, widget, 'user');
    if (!result) return reply.code(404).send({ error: 'Dashboard not found' });
    eventBus.emitEvent({ type: 'dashboard_updated', data: result.dashboard });
    return result;
  });

  app.delete('/api/dashboards/:id/widgets/:widgetId', async (req, reply) => {
    const { id, widgetId } = req.params as { id: string; widgetId: string };
    const res = store.deleteDashboardWidget(id, widgetId);
    if (!res) return reply.code(404).send({ error: 'Dashboard not found' });
    if (!res.deleted) return reply.code(404).send({ error: `Widget not found: ${widgetId}` });
    eventBus.emitEvent({ type: 'dashboard_updated', data: res.dashboard });
    return { dashboard: res.dashboard };
  });

  app.delete('/api/dashboards/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = store.getDashboard(id);
    if (!existing) return reply.code(404).send({ error: 'Dashboard not found' });
    store.deleteDashboard(existing.id);
    eventBus.emitEvent({ type: 'dashboard_deleted', data: { dashboardId: existing.id } });
    return { ok: true };
  });

  // -------------------------------------------------------------------------
  // Telemetry Analytics & Remote / Tailscale Settings (Phase 4)
  // -------------------------------------------------------------------------

  app.get('/api/telemetry/analytics', async (req) => {
    const q = (req.query ?? {}) as { range?: string; billing?: string };
    const range: '24h' | '7d' | '30d' | 'all' =
      q.range === '24h' || q.range === '7d' || q.range === '30d' || q.range === 'all' ? q.range : '30d';
    const billing: 'all' | BillingMode =
      q.billing === 'subscription' || q.billing === 'api' || q.billing === 'local' || q.billing === 'unknown'
        ? q.billing
        : 'all';
    return store.getTelemetryAnalytics({ range, billing });
  });

  const buildRemoteAccessSettings = (): RemoteAccessSettings => {
    const configuredHost = readPersistedBindHost(config);
    return {
      host: config.host,
      configuredHost,
      port: config.port,
      enabled: config.remoteAccess.enabled,
      lanListen: configuredHost === '0.0.0.0',
      restartRequired: configuredHost !== config.host,
      hasToken: config.remoteAccess.bearerToken.length > 0,
      tailscaleHint: `tailscale serve https / http://127.0.0.1:${config.port}`,
    };
  };

  app.get('/api/settings/remote-access', generalRateLimit, async () => ({
    settings: buildRemoteAccessSettings(),
  }));

  app.post('/api/settings/remote-access', authRateLimit, async (req, reply) => {
    const input = UpdateRemoteAccessInputSchema.parse(req.body);
    const nextEnabled = input.enabled ?? config.remoteAccess.enabled;

    // Security invariant: never permit unauthenticated 0.0.0.0 bind
    if (input.lanListen === true && !nextEnabled) {
      return reply.code(400).send({
        error: 'Remote Auth must be enabled before binding to 0.0.0.0 (LAN access).',
      });
    }

    let bearerToken = config.remoteAccess.bearerToken;
    let newToken: string | null = null;
    if (input.rotateToken || (nextEnabled && !bearerToken)) {
      bearerToken = `cc_${crypto.randomBytes(24).toString('hex')}`;
      newToken = bearerToken;
    }

    let nextHost: string | undefined;
    if (!nextEnabled) {
      // Disabling Remote Auth must always revert persisted bind host to loopback
      nextHost = '127.0.0.1';
    } else if (input.lanListen === true) {
      nextHost = '0.0.0.0';
    } else if (input.lanListen === false) {
      nextHost = '127.0.0.1';
    }

    persistRemoteAccessConfig(config, {
      enabled: nextEnabled,
      bearerToken,
      ...(nextHost !== undefined ? { host: nextHost } : {}),
    });

    // Fail-closed security invariant: immediately stop any active Cloudflare Tunnel when Remote Auth is disabled
    if (!config.remoteAccess.enabled && cloudflareTunnel) {
      await cloudflareTunnel.stop().catch(() => {});
    }

    if (config.remoteAccess.enabled && config.remoteAccess.bearerToken) {
      reply.header('Set-Cookie', buildSessionCookieHeader(config.remoteAccess.bearerToken, isSecureRequest(req)));
    } else {
      reply.header('Set-Cookie', buildClearSessionCookieHeader());
    }

    return { settings: buildRemoteAccessSettings(), generatedToken: newToken };
  });

  // -------------------------------------------------------------------------
  // Managed Cloudflare Tunnel (cloudflared) for Off-LAN / 5G Pairing
  // -------------------------------------------------------------------------

  app.get('/api/settings/cloudflare-tunnel', generalRateLimit, async (req, reply) => {
    if (!cloudflareTunnel) {
      return reply.code(503).send({ error: 'Cloudflare Tunnel controller is not available.' });
    }
    const q = (req.query ?? {}) as { refresh?: string };
    const refresh = q.refresh === 'true' || q.refresh === '1';
    const tunnel = await cloudflareTunnel.getStatus(refresh);
    return { tunnel };
  });

  app.post('/api/settings/cloudflare-tunnel/start', authRateLimit, async (req, reply) => {
    if (!cloudflareTunnel) {
      return reply.code(503).send({ error: 'Cloudflare Tunnel controller is not available.' });
    }
    const input = StartCloudflareTunnelInputSchema.parse(req.body ?? {});
    const tunnel = await cloudflareTunnel.start(input);
    return { tunnel };
  });

  app.post('/api/settings/cloudflare-tunnel/stop', authRateLimit, async (_req, reply) => {
    if (!cloudflareTunnel) {
      return reply.code(503).send({ error: 'Cloudflare Tunnel controller is not available.' });
    }
    const tunnel = await cloudflareTunnel.stop();
    return { tunnel };
  });

  app.post('/api/settings/cloudflare-tunnel/config', authRateLimit, async (req, reply) => {
    if (!cloudflareTunnel) {
      return reply.code(503).send({ error: 'Cloudflare Tunnel controller is not available.' });
    }
    const input = UpdateCloudflareTunnelConfigInputSchema.parse(req.body ?? {});
    const tunnel = await cloudflareTunnel.updateConfig(input);
    return { tunnel };
  });

  // -------------------------------------------------------------------------
  // Unified Global Settings, Custom Backgrounds, Disk Usage & Online Backups
  // -------------------------------------------------------------------------

  const backgroundsDir = path.join(config.dataDir, 'backgrounds');
  const backupsDir = path.join(config.dataDir, 'backups');
  fs.mkdirSync(backgroundsDir, { recursive: true });
  fs.mkdirSync(backupsDir, { recursive: true });

  const buildCompactionStatus = (settings: ReturnType<typeof store.getGlobalSettings>): AgentCompactionStatus[] => {
    const provs = new Map(store.listProviders().map((p) => [p.id, p]));
    return store.listAgents().map((agent) => {
      const primary = agent.primaryProviderId ? provs.get(agent.primaryProviderId) : null;
      const isLocal = primary?.kind === 'openai_compat';
      const raw = agent.toolPolicy?.contextCompaction as { mode?: string } | undefined;
      const mode: 'inherit' | 'custom' = raw?.mode === 'custom' ? 'custom' : 'inherit';
      return {
        agentId: agent.id,
        agentName: agent.name,
        mode,
        isLocalProvider: Boolean(isLocal),
        effective: resolveEffectiveCompactionPolicy(agent, settings, Boolean(isLocal)),
      };
    });
  };

  const applySettingsSideEffects = (settings: ReturnType<typeof store.getGlobalSettings>) => {
    browserManager.cdpBridge.setQualityLimits({
      maxQuality: settings.advanced.screencastQuality,
      maxFps: settings.advanced.screencastMaxFps,
    });
  };

  const computeDirSize = (dir: string): number => {
    if (!fs.existsSync(dir)) return 0;
    let total = 0;
    const stack = [dir];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(cur, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        const full = path.join(cur, e.name);
        try {
          if (e.isDirectory()) {
            stack.push(full);
          } else if (e.isFile()) {
            total += fs.statSync(full).size;
          }
        } catch {
          // ignore transient locked files
        }
      }
    }
    return total;
  };

  app.get('/api/settings/global', async () => {
    const settings = store.getGlobalSettings();
    const globalDefault = settings.security.defaultApprovalMode;
    return {
      settings,
      backgrounds: store.listBackgroundAssets(),
      compactionStatus: buildCompactionStatus(settings),
      approvalPolicySummary: {
        globalDefault,
        tierMeta: APPROVAL_TIER_METADATA[globalDefault],
      },
    };
  });

  app.patch('/api/settings/global', async (req, reply) => {
    const patch = GlobalSettingsPatchSchema.parse(req.body);
    if (patch.advanced?.feedbackRelayUrl !== undefined && patch.advanced.feedbackRelayUrl.trim() !== '') {
      const check = validateFeedbackRelayUrl(patch.advanced.feedbackRelayUrl);
      if (!check.valid) {
        return reply.code(400).send({ error: check.error });
      }
      patch.advanced.feedbackRelayUrl = check.url;
    }
    if (patch.desktopEnvironments?.sandboxPolicy && sandboxRegistry) {
      try {
        sandboxRegistry.assertPatchAllowed(patch.desktopEnvironments.sandboxPolicy);
      } catch (err) {
        if (err instanceof PolicyLockedError) {
          return reply.code(403).send({ error: err.message, lockedFields: err.lockedFields });
        }
        throw err;
      }
    }
    const prev = store.getGlobalSettings();
    const settings = store.patchGlobalSettings(patch);
    applySettingsSideEffects(settings);
    if (
      !prev.providers.localModelsPaused &&
      settings.providers.localModelsPaused &&
      settings.desktopEnvironments.stopDesktopsOnGamingMode
    ) {
      if (sandboxRegistry) {
        void sandboxRegistry.stopAll();
      } else if (desktopRuntime) {
        void desktopRuntime.stopAllDesktops('gaming_mode');
      }
    }
    if (patch.contextMemory?.maxMemoriesPerAgent !== undefined || patch.contextMemory?.memoryCapBehavior === 'prune_oldest') {
      if (settings.contextMemory.memoryCapBehavior === 'prune_oldest') {
        for (const ag of store.listAgents()) {
          store.enforceMemoryCapForAgent(ag.id, settings.contextMemory.maxMemoriesPerAgent, 'prune_oldest', 0);
        }
      }
    }
    eventBus.emitEvent({ type: 'settings_updated', data: settings });
    return {
      settings,
      compactionStatus: buildCompactionStatus(settings),
    };
  });

  app.post('/api/settings/global/reset', async (req) => {
    const body = (req.body ?? {}) as { section?: string };
    const parsedSection = body.section ? GlobalSettingsSectionSchema.parse(body.section) : undefined;
    const settings = store.resetGlobalSettings(parsedSection);
    applySettingsSideEffects(settings);
    eventBus.emitEvent({ type: 'settings_updated', data: settings });
    return {
      settings,
      compactionStatus: buildCompactionStatus(settings),
    };
  });

  app.get('/api/settings/global/export', async () => ({
    exportedAt: new Date().toISOString(),
    version: APP_VERSION,
    settings: store.getGlobalSettings(),
  }));

  app.post('/api/settings/global/import', async (req, reply) => {
    const rawBody = (req.body ?? {}) as Record<string, unknown>;
    const candidate = rawBody.settings && typeof rawBody.settings === 'object' ? rawBody.settings : rawBody;
    const validated = GlobalSettingsSchema.parse(candidate);
    if (validated.advanced.feedbackRelayUrl.trim() !== '') {
      const check = validateFeedbackRelayUrl(validated.advanced.feedbackRelayUrl);
      if (!check.valid) {
        return reply.code(400).send({ error: check.error });
      }
      validated.advanced.feedbackRelayUrl = check.url;
    }
    const settings = store.patchGlobalSettings(validated);
    applySettingsSideEffects(settings);
    eventBus.emitEvent({ type: 'settings_updated', data: settings });
    return {
      settings,
      compactionStatus: buildCompactionStatus(settings),
    };
  });

  const ALLOWED_BG_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);
  const MAX_BG_BYTES = 15 * 1024 * 1024;

  app.post('/api/settings/backgrounds', generalRateLimit, async (req, reply) => {
    const input = UploadBackgroundInputSchema.parse(req.body);
    const cleanMime = input.mimeType.toLowerCase() === 'image/jpg' ? 'image/jpeg' : input.mimeType.toLowerCase();
    if (!ALLOWED_BG_MIMES.has(cleanMime)) {
      return reply.code(400).send({ error: 'Only .png, .jpg, and .webp background images are supported.' });
    }
    const cleanB64 = input.dataBase64.replace(/^data:[^;]+;base64,/, '').trim();
    const bytes = Buffer.from(cleanB64, 'base64');
    if (bytes.length === 0) return reply.code(400).send({ error: 'Background image is empty.' });
    if (bytes.length > MAX_BG_BYTES) {
      return reply.code(413).send({ error: 'Background image exceeds the 15 MB limit.' });
    }

    const ext = cleanMime === 'image/png' ? '.png' : cleanMime === 'image/webp' ? '.webp' : '.jpg';
    const id = `bg-${crypto.randomUUID().slice(0, 12)}`;
    const storedName = `${id}${ext}`;
    fs.mkdirSync(backgroundsDir, { recursive: true });
    fs.writeFileSync(path.join(backgroundsDir, storedName), bytes);

    const asset = store.createBackgroundAsset({
      id,
      filename: input.filename,
      storedName,
      mimeType: cleanMime,
      sizeBytes: bytes.length,
    });
    return reply.code(201).send({ asset });
  });

  app.get('/api/settings/backgrounds/:id/content', generalRateLimit, async (req, reply) => {
    const { id } = req.params as { id: string };
    const asset = store.getBackgroundAsset(id);
    if (!asset) return reply.code(404).send({ error: 'Background image not found' });
    const fullPath = path.resolve(backgroundsDir, path.basename(asset.storedName));
    if (!fs.existsSync(fullPath)) return reply.code(404).send({ error: 'Background file missing on disk' });
    reply.header('Content-Type', asset.mimeType);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'private, max-age=86400');
    return reply.send(fs.readFileSync(fullPath));
  });

  app.delete('/api/settings/backgrounds/:id', generalRateLimit, async (req, reply) => {
    const { id } = req.params as { id: string };
    const asset = store.getBackgroundAsset(id);
    if (!asset) return reply.code(404).send({ error: 'Background image not found' });
    const fullPath = path.resolve(backgroundsDir, path.basename(asset.storedName));
    try {
      if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
    } catch {
      // ignore
    }
    store.deleteBackgroundAsset(id);

    const current = store.getGlobalSettings();
    if (current.appearance.backgroundImageId === id) {
      const next = store.patchGlobalSettings({
        appearance: { backgroundImageId: null, backgroundSource: 'none' },
      });
      eventBus.emitEvent({ type: 'settings_updated', data: next });
    }
    return { ok: true };
  });

  app.get('/api/settings/disk-usage', generalRateLimit, async () => {
    let sqliteBytes = 0;
    for (const f of [config.dbPath, `${config.dbPath}-wal`, `${config.dbPath}-shm`]) {
      try {
        if (fs.existsSync(f)) sqliteBytes += fs.statSync(f).size;
      } catch {
        // ignore
      }
    }
    let uploadsBytes = 0;
    if (fs.existsSync(config.workspacesDir)) {
      try {
        for (const entry of fs.readdirSync(config.workspacesDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          uploadsBytes += computeDirSize(path.join(config.workspacesDir, entry.name, 'files', 'attachments'));
        }
      } catch {
        // ignore
      }
    }
    const backgroundsBytes = computeDirSize(backgroundsDir);
    const browserProfilesBytes = computeDirSize(path.join(config.dataDir, 'browser-profiles'));
    const desktopHomesBytes = computeDirSize(path.join(config.dataDir, 'agents'));
    const backupsBytes = computeDirSize(backupsDir);
    const breakdown: DiskUsageBreakdown = {
      sqliteBytes,
      uploadsBytes,
      backgroundsBytes,
      browserProfilesBytes,
      desktopHomesBytes,
      backupsBytes,
      totalBytes:
        sqliteBytes + uploadsBytes + backgroundsBytes + browserProfilesBytes + desktopHomesBytes + backupsBytes,
    };
    return breakdown;
  });

  // ── Pluggable Sandbox Provider APIs (Tier 1 / Tier 2 / Tier 3) ────────────
  app.get('/api/sandboxes/providers', async (_req, reply) => {
    if (!sandboxRegistry) return reply.code(503).send({ error: 'Sandbox registry not initialized' });
    return sandboxRegistry.getSnapshot();
  });

  app.get('/api/sandboxes/health', async (_req, reply) => {
    if (!sandboxRegistry) return reply.code(503).send({ error: 'Sandbox registry not initialized' });
    const snapshot = await sandboxRegistry.getSnapshot();
    return {
      providers: snapshot.providers,
      activeTier1ProviderId: snapshot.activeTier1ProviderId,
      activeTier2ProviderId: snapshot.activeTier2ProviderId,
      enterprisePolicyLocked: snapshot.enterprisePolicyLocked,
      lockedFields: snapshot.lockedFields,
    };
  });

  app.patch('/api/sandboxes/policy', async (req, reply) => {
    if (!sandboxRegistry) return reply.code(503).send({ error: 'Sandbox registry not initialized' });
    const patch = SandboxPolicySettingsPatchSchema.parse(req.body ?? {});
    try {
      sandboxRegistry.assertPatchAllowed(patch);
    } catch (err) {
      if (err instanceof PolicyLockedError) {
        return reply.code(403).send({ error: err.message, lockedFields: err.lockedFields });
      }
      throw err;
    }
    const settings = store.patchGlobalSettings({
      desktopEnvironments: { sandboxPolicy: patch },
    });
    eventBus.emitEvent({ type: 'settings_updated', data: settings });
    return sandboxRegistry.getSnapshot();
  });

  app.post('/api/sandboxes/stop-all', async (_req, reply) => {
    if (!sandboxRegistry) return reply.code(503).send({ error: 'Sandbox registry not initialized' });
    const stopped = await sandboxRegistry.stopAll();
    return { ok: true, stopped };
  });

  app.post('/api/environments/engine/start', async (req, reply) => {
    if (!sandboxRegistry) return reply.code(503).send({ error: 'Sandbox registry not initialized' });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      providerId?: 'oci-podman' | 'oci-containerd';
      waitForReady?: boolean;
      timeoutMs?: number;
    };
    const requested = body.providerId;
    if (requested) {
      const policy = sandboxRegistry.getEffectivePolicy();
      if (policy.blockedProviders.includes(requested)) {
        return reply.code(403).send({
          started: false,
          providerId: requested,
          error: `Container engine '${requested}' is blocked by active sandbox policy.`,
        });
      }
    }
    const res = await sandboxRegistry.startTier2Engine(requested, {
      waitForReady: body.waitForReady,
      timeoutMs: body.timeoutMs,
    });
    return res;
  });

  // ── On-Demand Isolated Desktop Container APIs ─────────────────────────────
  app.get('/api/desktops/health', generalRateLimit, async () => {
    if (!desktopRuntime) return { available: false, error: 'Desktop runtime not initialized' };
    return desktopRuntime.getEngineHealth();
  });

  app.get('/api/desktops', async () => {
    if (desktopRuntime) {
      await desktopRuntime.ensureInitialHealthChecked({ maxOfflineStaleMs: 5_000 });
    }
    return {
      desktops: desktopRuntime ? desktopRuntime.listDesktopStates() : [],
    };
  });

  app.get('/api/desktops/image/status', async () => {
    if (!desktopRuntime) return { running: false, imageName: '', startedAt: null, finishedAt: null, exitCode: null, error: 'Unavailable', logs: [] };
    return desktopRuntime.getImageBuildStatus();
  });

  app.post('/api/desktops/image/build', async (_req, reply) => {
    if (!desktopRuntime) return reply.code(503).send({ error: 'Desktop runtime unavailable' });
    return desktopRuntime.startImageBuild();
  });

  app.post('/api/environments/setup/wslconfig', generalRateLimit, async (req, reply) => {
    if (!desktopRuntime) return reply.code(503).send({ error: 'Desktop runtime unavailable' });
    const body = (req.body ?? {}) as { overwrite?: boolean };
    return desktopRuntime.writeRecommendedWslConfig(Boolean(body.overwrite));
  });

  app.post('/api/environments/setup/prerequisites', authRateLimit, async (_req, reply) => {
    if (!desktopRuntime) return reply.code(503).send({ error: 'Desktop runtime unavailable' });
    return await desktopRuntime.launchWindowsPrerequisitesSetup();
  });

  app.post('/api/desktops/stop-all', async (_req, reply) => {
    if (!desktopRuntime) return reply.code(503).send({ error: 'Desktop runtime unavailable' });
    const stopped = await desktopRuntime.stopAllDesktops('manual_stop_all');
    return { ok: true, stopped };
  });

  app.get('/api/desktops/:agentId', async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const agent = store.getAgent(agentId);
    if (!agent || !desktopRuntime) return reply.code(404).send({ error: 'Desktop not found' });
    await desktopRuntime.ensureInitialHealthChecked({ maxOfflineStaleMs: 5_000 });
    return { desktop: desktopRuntime.getDesktopState(agent) };
  });

  app.post('/api/desktops/:agentId/wake', async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const agent = store.getAgent(agentId);
    if (!agent || !desktopRuntime) return reply.code(404).send({ error: 'Agent not found' });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      autoStartEngine?: boolean;
    };
    try {
      const desktop = await desktopRuntime.wakeDesktop(agent, {
        autoStartEngine: Boolean(body.autoStartEngine),
      });
      return { desktop };
    } catch (err) {
      return reply.code(503).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/desktops/:agentId/sleep', async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const agent = store.getAgent(agentId);
    if (!agent || !desktopRuntime) return reply.code(404).send({ error: 'Agent not found' });
    const desktop = await desktopRuntime.sleepDesktop(agentId, 'manual');
    return { desktop };
  });

  app.post('/api/desktops/:agentId/takeover', async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const agent = store.getAgent(agentId);
    if (!agent || !desktopRuntime) return reply.code(404).send({ error: 'Agent not found' });
    const desktop = await desktopRuntime.takeOverDesktop(agent);
    return { desktop };
  });

  app.post('/api/desktops/:agentId/hand-back', async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const agent = store.getAgent(agentId);
    if (!agent || !desktopRuntime) return reply.code(404).send({ error: 'Agent not found' });
    const desktop = await desktopRuntime.handBackDesktop(agent);
    return { desktop };
  });

  app.post('/api/desktops/:agentId/input', async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const agent = store.getAgent(agentId);
    if (!agent || !desktopRuntime) return reply.code(404).send({ error: 'Agent not found' });
    const payload = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const result = await desktopRuntime.forwardHumanInput(agent, payload);
    return result;
  });

  app.post('/api/desktops/:agentId/resize', async (req, reply) => {
    const { agentId } = req.params as { agentId: string };
    const agent = store.getAgent(agentId);
    if (!agent || !desktopRuntime) return reply.code(404).send({ error: 'Agent not found' });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      width?: number;
      height?: number;
    };
    const result = await desktopRuntime.resizeDesktopViewport(
      agent,
      Number(body.width ?? 1280),
      Number(body.height ?? 800),
    );
    return result;
  });

  app.post('/api/settings/backup-now', generalRateLimit, async () => {
    fs.mkdirSync(backupsDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dbBackupName = `command-center-${stamp}.db`;
    const dbBackupPath = path.join(backupsDir, dbBackupName);
    const settingsBackupPath = path.join(backupsDir, `settings-${stamp}.json`);

    store.createOnlineBackup(dbBackupPath);
    const settingsSnapshot = store.getGlobalSettings();
    fs.writeFileSync(
      settingsBackupPath,
      JSON.stringify({ exportedAt: new Date().toISOString(), version: APP_VERSION, settings: settingsSnapshot }, null, 2) + '\n',
      'utf-8',
    );

    // Enforce retention policy on dated backups
    const keep = settingsSnapshot.notificationsBackup.backupRetentionCount;
    const dbBackups = fs
      .readdirSync(backupsDir)
      .filter((n) => n.startsWith('command-center-') && n.endsWith('.db'))
      .sort()
      .reverse();
    for (const stale of dbBackups.slice(keep)) {
      try {
        fs.unlinkSync(path.join(backupsDir, stale));
        const pairJson = stale.replace(/^command-center-/, 'settings-').replace(/\.db$/, '.json');
        const pairPath = path.join(backupsDir, pairJson);
        if (fs.existsSync(pairPath)) fs.unlinkSync(pairPath);
      } catch {
        // ignore
      }
    }

    const sizeBytes = fs.existsSync(dbBackupPath) ? fs.statSync(dbBackupPath).size : 0;
    const createdAt = new Date().toISOString();
    const updated = store.patchGlobalSettings({
      notificationsBackup: { lastBackupAt: createdAt, lastBackupPath: dbBackupPath },
    });
    eventBus.emitEvent({ type: 'settings_updated', data: updated });
    return { ok: true, backupPath: dbBackupPath, settingsPath: settingsBackupPath, sizeBytes, createdAt };
  });

  // ── Feedback Hub (Bug Reports & Feature Requests) ────────────────────────
  app.get('/api/feedback', async (req) => {
    const q = (req.query ?? {}) as {
      kind?: string;
      status?: string;
      agentId?: string;
      q?: string;
      limit?: string;
    };
    const kindParsed = q.kind ? FeedbackKindSchema.safeParse(q.kind) : null;
    const statusParsed = q.status ? FeedbackStatusSchema.safeParse(q.status) : null;
    const limitNum = q.limit ? Number(q.limit) : undefined;
    const reports = store.listFeedbackReports({
      kind: kindParsed?.success ? kindParsed.data : undefined,
      status: statusParsed?.success ? statusParsed.data : undefined,
      agentId: q.agentId?.trim() || undefined,
      query: q.q?.trim() || undefined,
      limit: Number.isFinite(limitNum) ? limitNum : 100,
    });
    return {
      reports,
      openCount: store.countOpenFeedbackReports(),
      unseenCompletedCount: countUnseenCompletedFeedbackReports(reports),
    };
  });

  app.post('/api/feedback', async (req, reply) => {
    const parsed = CreateFeedbackReportInputSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid feedback report payload', details: parsed.error.flatten() });
    }
    const data = parsed.data;
    const agent = data.agentId ? store.getAgent(data.agentId) : null;
    const title = sanitizeFeedbackField(data.title);
    const summary = sanitizeFeedbackField(data.summary);
    if (!title || !summary) {
      return reply.code(400).send({ error: 'Title and summary are required.' });
    }
    const diagnostics = data.includeDiagnostics
      ? await collectSanitizedDiagnostics({ agent, sandboxRegistry, desktopRuntime })
      : null;

    const report = store.createFeedbackReport({
      kind: data.kind,
      title: title.slice(0, 200),
      summary: summary.slice(0, 4000),
      stepsToReproduce: sanitizeFeedbackField(data.stepsToReproduce),
      expectedBehavior: sanitizeFeedbackField(data.expectedBehavior),
      actualBehavior: sanitizeFeedbackField(data.actualBehavior),
      proposedSolution: sanitizeFeedbackField(data.proposedSolution),
      severity: data.severity,
      component: sanitizeFeedbackField(data.component),
      agentId: agent?.id ?? data.agentId ?? null,
      agentName: agent?.name ?? null,
      channelId: data.channelId ?? null,
      source: agent ? 'agent' : 'user',
      diagnostics,
    });
    eventBus.emitEvent({ type: 'feedback_created', data: report });

    let finalReport = report;
    let githubSubmitted = false;
    let githubTransport: string | undefined;
    let githubError: string | undefined;
    const rawBody = (req.body && typeof req.body === 'object' ? req.body : {}) as { skipGithubAuto?: boolean };
    const adv = store.getGlobalSettings().advanced;
    const relayUrl = resolveEffectiveRelayUrl(store);
    if (
      adv.feedbackGithubSubmitMode === 'auto' &&
      (relayUrl || adv.feedbackGithubRepo?.trim()) &&
      !rawBody.skipGithubAuto
    ) {
      try {
        const ghRes = await submitFeedbackToGitHub({
          report,
          store,
          vaultService,
        });
        finalReport = ghRes.report;
        githubSubmitted = true;
        githubTransport = ghRes.transport;
        eventBus.emitEvent({ type: 'feedback_updated', data: finalReport });
      } catch (err) {
        githubError = err instanceof Error ? err.message : String(err);
      }
    }
    const prefilledIssueUrl = !githubSubmitted
      ? buildPrefilledGitHubIssueUrl(finalReport, adv.feedbackGithubRepo)
      : null;

    return reply.code(201).send({
      report: finalReport,
      markdown: formatFeedbackMarkdown(finalReport),
      githubSubmitted,
      ...(githubTransport ? { transport: githubTransport } : {}),
      ...(prefilledIssueUrl ? { prefilledIssueUrl } : {}),
      ...(githubError ? { githubError } : {}),
    });
  });

  app.get('/api/feedback/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const report = store.getFeedbackReport(id);
    if (!report) return reply.code(404).send({ error: 'Feedback report not found' });
    return { report, markdown: formatFeedbackMarkdown(report) };
  });

  app.patch('/api/feedback/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = store.getFeedbackReport(id);
    if (!existing) return reply.code(404).send({ error: 'Feedback report not found' });

    const rawBody =
      req.body && typeof req.body === 'object'
        ? { ...(req.body as Record<string, unknown>) }
        : req.body;
    if (
      rawBody &&
      typeof rawBody === 'object' &&
      ((rawBody as Record<string, unknown>).status === 'completed' ||
        (rawBody as Record<string, unknown>).status === 'closed')
    ) {
      (rawBody as Record<string, unknown>).status = 'resolved';
    }

    const parsed = UpdateFeedbackReportInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid feedback update payload', details: parsed.error.flatten() });
    }
    const patch = parsed.data;
    const nextStatus = patch.status ?? existing.status;
    const transitionedToResolved = existing.status !== 'resolved' && nextStatus === 'resolved';
    const nowIsoStr = new Date().toISOString();

    const updated = store.updateFeedbackReport(id, {
      ...patch,
      title: patch.title !== undefined ? (sanitizeFeedbackField(patch.title) ?? patch.title) : undefined,
      summary: patch.summary !== undefined ? (sanitizeFeedbackField(patch.summary) ?? patch.summary) : undefined,
      component: patch.component !== undefined ? sanitizeFeedbackField(patch.component) : undefined,
      ...(transitionedToResolved
        ? {
            resolvedAt: patch.resolvedAt ?? existing.resolvedAt ?? nowIsoStr,
            resolvedVersion: patch.resolvedVersion ?? existing.resolvedVersion ?? APP_VERSION,
            resolvedIssueNumber:
              patch.resolvedIssueNumber ??
              patch.githubIssueNumber ??
              existing.resolvedIssueNumber ??
              existing.githubIssueNumber ??
              null,
            completionSeenAt: patch.completionSeenAt !== undefined ? patch.completionSeenAt : null,
          }
        : {}),
    });
    if (!updated) return reply.code(404).send({ error: 'Feedback report not found' });
    eventBus.emitEvent({ type: 'feedback_updated', data: updated });

    if (
      transitionedToResolved &&
      store.getGlobalSettings().notificationsBackup.notifyOnFeedbackResolved !== false
    ) {
      const resolvedIssueNumber =
        updated.resolvedIssueNumber ?? updated.githubIssueNumber ?? null;
      const resolvedVersion = updated.resolvedVersion ?? APP_VERSION;
      const resolvedAt = updated.resolvedAt ?? nowIsoStr;
      const notifId = `ntf-fb-resolved-${updated.id}-${Date.now()}`;
      const feedbackCompletion: FeedbackCompletionNotification = {
        id: notifId,
        reportId: updated.id,
        kind: updated.kind,
        title: updated.title,
        resolvedVersion,
        resolvedAt,
        resolvedIssueNumber,
        githubIssueUrl: updated.githubIssueUrl ?? null,
        completedAt: resolvedAt,
      };
      const issueLabel = resolvedIssueNumber ? `#${resolvedIssueNumber} · ` : '';
      eventBus.emitEvent({
        type: 'notification',
        data: {
          id: notifId,
          level: 'info',
          kind: 'feedback_resolved',
          title: `${updated.kind === 'bug' ? 'Bug Fixed' : 'Feature Shipped'}: ${updated.title}`,
          body: `${issueLabel}Resolved in v${resolvedVersion}`,
          agentId: updated.agentId,
          agentName: updated.agentName,
          channelId: updated.channelId,
          feedbackCompletion,
          createdAt: nowIsoStr,
        },
      });
    }

    return {
      report: updated,
      unseenCompletedCount: store.countUnseenCompletedFeedbackReports(),
    };
  });

  app.post('/api/feedback/:id/mark-seen', async (req, reply) => {
    const { id } = req.params as { id: string };
    const report = store.markFeedbackCompletionSeen(id);
    if (!report) return reply.code(404).send({ error: 'Feedback report not found' });
    eventBus.emitEvent({ type: 'feedback_updated', data: report });
    return {
      ok: true,
      report,
      unseenCompletedCount: store.countUnseenCompletedFeedbackReports(),
    };
  });

  app.post('/api/feedback/mark-all-seen', async (req) => {
    const input = MarkFeedbackCompletionSeenInputSchema.parse(req.body ?? {});
    const { markedCount, reports } = store.markAllFeedbackCompletionsSeen(
      input.markAll ? undefined : input.reportIds,
    );
    for (const report of reports) {
      eventBus.emitEvent({ type: 'feedback_updated', data: report });
    }
    return {
      ok: true,
      markedCount,
      unseenCompletedCount: store.countUnseenCompletedFeedbackReports(),
    };
  });

  app.delete('/api/feedback/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = store.deleteFeedbackReport(id);
    if (!ok) return reply.code(404).send({ error: 'Feedback report not found' });
    eventBus.emitEvent({ type: 'feedback_deleted', data: { id } });
    return { ok: true };
  });

  app.post('/api/feedback/:id/github', generalRateLimit, async (req, reply) => {
    const { id } = req.params as { id: string };
    const report = store.getFeedbackReport(id);
    if (!report) return reply.code(404).send({ error: 'Feedback report not found' });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      repo?: string;
      relayUrl?: string;
    };
    if (typeof body.relayUrl === 'string' && body.relayUrl.trim()) {
      const check = validateFeedbackRelayUrl(body.relayUrl);
      const configured = resolveEffectiveRelayUrl(store);
      if (!check.valid || check.url !== configured) {
        return reply.code(400).send({
          error:
            'Custom per-request relayUrl is not permitted. Configure a validated public HTTPS Feedback Relay URL in Global Settings > Advanced.',
        });
      }
    }
    try {
      const res = await submitFeedbackToGitHub({
        report,
        repo: body.repo,
        store,
        vaultService,
      });
      eventBus.emitEvent({ type: 'feedback_updated', data: res.report });
      return res;
    } catch (err) {
      const prefilledIssueUrl = buildPrefilledGitHubIssueUrl(
        report,
        body.repo || store.getGlobalSettings().advanced.feedbackGithubRepo,
      );
      return reply.code(400).send({
        error: err instanceof Error ? err.message : String(err),
        ...(prefilledIssueUrl ? { prefilledIssueUrl } : {}),
      });
    }
  });

  // -------------------------------------------------------------------------
  // Native Composio Connector (Official v3 REST API + Vault-Encrypted Key)
  // -------------------------------------------------------------------------

  app.get('/api/connectors/composio/status', async (req, reply) => {
    if (!composioService) return reply.code(503).send({ error: 'Composio service unavailable' });
    const q = (req.query ?? {}) as { refresh?: string };
    const status = await composioService.getStatus({ refreshAccounts: q.refresh === 'true' || q.refresh === '1' });
    return { status };
  });

  app.post('/api/connectors/composio/auth/start', authRateLimit, async (req, reply) => {
    if (!composioService) return reply.code(503).send({ error: 'Composio service unavailable' });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      scope?: 'project' | 'user';
    };
    const scope = body.scope === 'project' ? 'project' : 'user';
    try {
      const session = await composioService.startBrowserAuth({ scope });
      return { session };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/connectors/composio/auth/status', generalRateLimit, async (_req, reply) => {
    if (!composioService) return reply.code(503).send({ error: 'Composio service unavailable' });
    return {
      session: composioService.getBrowserAuthSession(),
      status: composioService.getCachedStatus(),
    };
  });

  app.post('/api/connectors/composio/auth/cancel', authRateLimit, async (_req, reply) => {
    if (!composioService) return reply.code(503).send({ error: 'Composio service unavailable' });
    return {
      session: composioService.cancelBrowserAuth(),
    };
  });

  app.post('/api/connectors/composio/api-key', async (req, reply) => {
    if (!composioService) return reply.code(503).send({ error: 'Composio service unavailable' });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { apiKey?: string };
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    if (!apiKey) return reply.code(400).send({ error: 'apiKey is required' });
    try {
      const status = await composioService.saveApiKey(apiKey);
      return { status };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch('/api/connectors/composio/config', async (req, reply) => {
    if (!composioService) return reply.code(503).send({ error: 'Composio service unavailable' });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const status = composioService.updateConfig({
      ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
      ...(typeof body.baseUrl === 'string' ? { baseUrl: body.baseUrl } : {}),
      ...(typeof body.userId === 'string' ? { userId: body.userId } : {}),
      ...(Array.isArray(body.enabledToolkits) ? { enabledToolkits: body.enabledToolkits.map(String) } : {}),
      ...(body.defaultAgentAccess === 'all_enabled_toolkits' || body.defaultAgentAccess === 'per_agent_opt_in'
        ? { defaultAgentAccess: body.defaultAgentAccess }
        : {}),
    });
    return { status };
  });

  app.post('/api/connectors/composio/test', async (_req, reply) => {
    if (!composioService) return reply.code(503).send({ error: 'Composio service unavailable' });
    const status = await composioService.testConnection();
    return { status };
  });

  app.post('/api/connectors/composio/disconnect', async (_req, reply) => {
    if (!composioService) return reply.code(503).send({ error: 'Composio service unavailable' });
    const status = composioService.disconnect();
    return { status };
  });

  app.get('/api/connectors/composio/toolkits', async (req, reply) => {
    if (!composioService) return reply.code(503).send({ error: 'Composio service unavailable' });
    const q = (req.query ?? {}) as { search?: string; category?: string; limit?: string };
    try {
      const toolkits = await composioService.listToolkits({
        search: q.search,
        category: q.category,
        limit: q.limit ? Number(q.limit) : undefined,
      });
      return { toolkits };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/connectors/composio/accounts', async (req, reply) => {
    if (!composioService) return reply.code(503).send({ error: 'Composio service unavailable' });
    const q = (req.query ?? {}) as { toolkitSlug?: string };
    try {
      const accounts = await composioService.listConnectedAccounts({ toolkitSlug: q.toolkitSlug });
      return { accounts };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/connectors/composio/accounts/connect', async (req, reply) => {
    if (!composioService) return reply.code(503).send({ error: 'Composio service unavailable' });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      toolkitSlug?: string;
      authConfigId?: string;
      callbackUrl?: string;
    };
    const toolkitSlug = typeof body.toolkitSlug === 'string' ? body.toolkitSlug.trim() : '';
    if (!toolkitSlug) return reply.code(400).send({ error: 'toolkitSlug is required' });
    try {
      const link = await composioService.initiateConnection(toolkitSlug, {
        authConfigId: body.authConfigId,
        callbackUrl: body.callbackUrl,
      });
      return { link, status: composioService.getCachedStatus() };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/connectors/composio/accounts/:id', async (req, reply) => {
    if (!composioService) return reply.code(503).send({ error: 'Composio service unavailable' });
    const { id } = req.params as { id: string };
    try {
      await composioService.deleteConnectedAccount(id);
      return { ok: true, status: composioService.getCachedStatus() };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/connectors/composio/tools', async (req, reply) => {
    if (!composioService) return reply.code(503).send({ error: 'Composio service unavailable' });
    const q = (req.query ?? {}) as { toolkitSlug?: string; query?: string; limit?: string };
    try {
      const tools = await composioService.searchTools({
        toolkitSlug: q.toolkitSlug,
        query: q.query,
        limit: q.limit ? Number(q.limit) : undefined,
      });
      return { tools };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/connectors/composio/session', async (req, reply) => {
    if (!composioService) return reply.code(503).send({ error: 'Composio service unavailable' });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      toolkits?: string[];
      registerMcpServer?: boolean;
    };
    try {
      const session = await composioService.createToolRouterSession({
        toolkits: Array.isArray(body.toolkits) ? body.toolkits.map(String) : undefined,
      });
      if (body.registerMcpServer) {
        const settings = composioService.getSettings();
        const extraHeaders = composioService.getVaultExtraHeaders();
        const mcpConfig = {
          url: session.mcpUrl,
          vaultHeaderName: composioService.getVaultHeaderName(),
          vaultKeyHandle: settings.vaultKeyHandle || COMPOSIO_VAULT_HANDLE,
          sessionId: session.sessionId,
          ...(Object.keys(extraHeaders).length > 0 ? { headers: extraHeaders } : {}),
        };
        const existing = store.listMcpServers().find((s) => s.name === 'Composio Session');
        if (existing) {
          store.updateMcpServer(existing.id, {
            transport: 'streamable_http',
            config: mcpConfig,
            accountLabel: `composio:${settings.userId}`,
            enabled: true,
          });
          session.mcpServerId = existing.id;
        } else {
          const created = store.createMcpServer({
            name: 'Composio Session',
            transport: 'streamable_http',
            config: mcpConfig,
            accountLabel: `composio:${settings.userId}`,
            enabled: true,
          });
          session.mcpServerId = created.id;
        }
      }
      return { session };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // -------------------------------------------------------------------------
  // Wave 10 Routes (#129, #130, #132, #137, #142, #143, #144, #145, #146)
  // -------------------------------------------------------------------------

  app.get('/api/analytics/usage-report', generalRateLimit, async (req) => {
    const q = (req.query ?? {}) as { range?: string; agentId?: string };
    const range =
      q.range === '24h' || q.range === '7d' || q.range === '30d' || q.range === 'all' ? q.range : '30d';
    return store.getUsageSpendReport({ range, agentId: q.agentId?.trim() || undefined });
  });

  app.get('/api/composio/catalog', generalRateLimit, async (req, reply) => {
    if (!composioService) return reply.code(503).send({ error: 'Composio service unavailable' });
    const q = (req.query ?? {}) as { category?: string; q?: string; search?: string; status?: string };
    const catalog = await composioService.getCatalog({
      category: q.category,
      q: q.q ?? q.search,
      status:
        q.status === 'connected' || q.status === 'enabled' || q.status === 'available'
          ? q.status
          : undefined,
    });
    return catalog;
  });

  const AVATAR_STATES = ['idle', 'working', 'waiting', 'typing_a', 'typing_b', 'blink'] as const;
  const avatarAssetsRoot = path.resolve(resolveRepoRoot(), 'apps', 'web', 'src', 'assets', 'portraits3d');

  app.get('/api/agents/:id/avatar-frames', generalRateLimit, async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const modelId = agent.icon || 'terminal-dev';
    const rootReal = fs.existsSync(avatarAssetsRoot) ? fs.realpathSync(avatarAssetsRoot) : avatarAssetsRoot;
    const frames = AVATAR_STATES.map((state) => {
      const candidate = path.resolve(rootReal, modelId, `${state}.webp`);
      const rel = path.relative(rootReal, candidate);
      const contained = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
      const exists =
        contained && fs.existsSync(candidate) && fs.realpathSync(candidate).startsWith(rootReal + path.sep);
      return {
        state,
        mimeType: exists ? 'image/webp' : 'image/svg+xml',
        width: 512,
        height: 512,
        url: `/api/agents/${encodeURIComponent(agent.id)}/avatar-frames/${state}`,
      };
    });
    return {
      agentId: agent.id,
      modelId,
      currentState: agent.status === 'executing' ? 'working' : agent.status === 'awaiting_auth' ? 'waiting' : 'idle',
      frames,
    };
  });

  app.get('/api/agents/:id/avatar-frames/:state', generalRateLimit, async (req, reply) => {
    const { id, state } = req.params as { id: string; state: string };
    const parsedState = AvatarStateFrameStateSchema.safeParse(state);
    if (!parsedState.success) return reply.code(400).send({ error: 'Invalid avatar state' });
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const modelId = String(agent.icon || 'terminal-dev').replace(/[^a-z0-9_-]/gi, '');
    reply.header('X-Content-Type-Options', 'nosniff');
    if (fs.existsSync(avatarAssetsRoot)) {
      try {
        const rootReal = fs.realpathSync(avatarAssetsRoot);
        const target = path.resolve(rootReal, modelId, `${parsedState.data}.webp`);
        const rel = path.relative(rootReal, target);
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && fs.existsSync(target)) {
          const targetReal = fs.realpathSync(target);
          if (targetReal.startsWith(rootReal + path.sep)) {
            reply.header('Content-Type', 'image/webp');
            return reply.send(fs.readFileSync(targetReal));
          }
        }
      } catch {
        // Fall through to SVG fallback
      }
    }
    const AVATAR_FALLBACK_SVGS: Record<string, string> = {
      idle: '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" rx="64" fill="#1a1b26"/><circle cx="256" cy="216" r="108" fill="#7aa2f7"/><text x="256" y="450" text-anchor="middle" fill="#c0caf5" font-family="sans-serif" font-size="36">idle</text></svg>',
      working: '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" rx="64" fill="#1a1b26"/><circle cx="256" cy="216" r="108" fill="#7dcfff"/><text x="256" y="450" text-anchor="middle" fill="#c0caf5" font-family="sans-serif" font-size="36">working</text></svg>',
      waiting: '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" rx="64" fill="#1a1b26"/><circle cx="256" cy="216" r="108" fill="#e0af68"/><text x="256" y="450" text-anchor="middle" fill="#c0caf5" font-family="sans-serif" font-size="36">waiting</text></svg>',
      typing_a: '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" rx="64" fill="#1a1b26"/><circle cx="256" cy="216" r="108" fill="#9ece6a"/><text x="256" y="450" text-anchor="middle" fill="#c0caf5" font-family="sans-serif" font-size="36">typing_a</text></svg>',
      typing_b: '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" rx="64" fill="#1a1b26"/><circle cx="256" cy="216" r="108" fill="#9ece6a"/><text x="256" y="450" text-anchor="middle" fill="#c0caf5" font-family="sans-serif" font-size="36">typing_b</text></svg>',
      blink: '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" rx="64" fill="#1a1b26"/><circle cx="256" cy="216" r="108" fill="#a9b1d6"/><text x="256" y="450" text-anchor="middle" fill="#c0caf5" font-family="sans-serif" font-size="36">blink</text></svg>',
    };
    const svg = AVATAR_FALLBACK_SVGS[parsedState.data] ?? AVATAR_FALLBACK_SVGS.idle;
    reply.header('Content-Security-Policy', 'sandbox');
    reply.header('Content-Type', 'image/svg+xml; charset=utf-8');
    return reply.send(svg);
  });

  app.post('/api/sites', generalRateLimit, async (req, reply) => {
    if (!sitesManager) return reply.code(503).send({ error: 'Sites manager unavailable' });
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { agentId?: string };
      const record = sitesManager.publishSite(body.agentId || 'user', req.body);
      return reply.code(201).send({ site: record });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
  app.get('/api/sites', generalRateLimit, async (req, reply) => {
    if (!sitesManager) return reply.code(503).send({ error: 'Sites manager unavailable' });
    return { sites: sitesManager.listSites() };
  });
  app.get('/api/sites/:slug', generalRateLimit, async (req, reply) => {
    if (!sitesManager) return reply.code(503).send({ error: 'Sites manager unavailable' });
    const site = sitesManager.getSite((req.params as { slug: string }).slug);
    if (!site) return reply.code(404).send({ error: 'Site not found' });
    return { site };
  });
  app.delete('/api/sites/:slug', generalRateLimit, async (req, reply) => {
    if (!sitesManager) return reply.code(503).send({ error: 'Sites manager unavailable' });
    const deleted = sitesManager.deleteSite((req.params as { slug: string }).slug);
    return { deleted };
  });

  app.get('/api/agents/:id/memory-auto-capture/status', generalRateLimit, async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = store.getAgent(id);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const settings = store.getGlobalSettings();
    const enabled = settings.contextMemory?.autoCaptureMemories !== false;
    return {
      status: store.getMemoryAutoCaptureStatus(agent.id, enabled),
      budget: store.getMemoryBudgetSummary(agent.id),
    };
  });

  app.patch('/api/agents/:id/memory/:memoryId', generalRateLimit, async (req, reply) => {
    const { id, memoryId } = req.params as { id: string; memoryId: string };
    const raw = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    if (typeof raw.tier === 'string') patch.tier = raw.tier;
    if (typeof raw.pinned === 'boolean') patch.pinned = raw.pinned;
    if (typeof raw.content === 'string') patch.content = raw.content;
    if (typeof raw.category === 'string') patch.category = raw.category;
    if (Object.keys(patch).length === 0) {
      return reply.code(400).send({ error: 'No valid memory fields provided' });
    }
    const item = store.updateMemoryItem(id, memoryId, patch as { tier?: 'essential' | 'searchable' | 'core' | 'archive'; pinned?: boolean; content?: string; category?: string });
    if (!item) return reply.code(404).send({ error: 'Memory item not found' });
    return { ok: true, item };
  });

  app.get('/api/agents/:id/skill-revisions', generalRateLimit, async (req) => {
    const { id } = req.params as { id: string };
    const q = (req.query ?? {}) as { status?: string };
    return { revisions: store.listSkillRevisions(id, q.status) };
  });

  app.post('/api/agents/:id/skill-revisions', generalRateLimit, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    if (typeof body.skillFilename !== 'string' || !body.skillFilename.trim()) {
      return reply.code(400).send({ error: 'skillFilename is required' });
    }
    const revision = store.createSkillRevision({
      agentId: id,
      skillFilename: body.skillFilename.trim(),
      skillName: typeof body.skillName === 'string' && body.skillName.trim() ? body.skillName.trim() : body.skillFilename.trim(),
      stepIndex: typeof body.stepIndex === 'number' ? body.stepIndex : 0,
      originalStepText: typeof body.originalStepText === 'string' ? body.originalStepText : '',
      proposedStepText: typeof body.proposedStepText === 'string' ? body.proposedStepText : '',
      reason: typeof body.reason === 'string' ? body.reason : 'Manual revision request',
      triggerType: body.triggerType === 'tool_failure' ? 'tool_failure' : 'user_correction',
    });
    return reply.code(201).send({ revision });
  });

  app.post('/api/agents/:id/skill-revisions/:revId/approve', generalRateLimit, async (req, reply) => {
    const { id, revId } = req.params as { id: string; revId: string };
    const revision = store.getSkillRevision(revId);
    if (!revision || revision.agentId !== id) return reply.code(404).send({ error: 'Skill revision not found' });
    const updated = store.updateSkillRevisionStatus(revId, 'approved');
    if (!updated) return reply.code(404).send({ error: 'Skill revision not found' });
    return { ok: true, revision: updated };
  });

  app.post('/api/agents/:id/skill-revisions/:revId/dismiss', generalRateLimit, async (req, reply) => {
    const { id, revId } = req.params as { id: string; revId: string };
    const revision = store.getSkillRevision(revId);
    if (!revision || revision.agentId !== id) return reply.code(404).send({ error: 'Skill revision not found' });
    const updated = store.updateSkillRevisionStatus(revId, 'dismissed');
    if (!updated) return reply.code(404).send({ error: 'Skill revision not found' });
    return { ok: true, revision: updated };
  });

  app.get('/api/events/subscriptions', generalRateLimit, async (req) => {
    const q = (req.query ?? {}) as { agentId?: string };
    const subscriptions = eventWaitRegistry
      ? eventWaitRegistry.list(q.agentId)
      : store.listEventSubscriptions(q.agentId);
    return { subscriptions };
  });

  app.delete('/api/events/subscriptions/:id', generalRateLimit, async (req, reply) => {
    const { id } = req.params as { id: string };
    let cancelled = false;
    if (eventWaitRegistry) cancelled = eventWaitRegistry.cancel(id);
    const updated = store.updateEventSubscriptionStatus(id, 'cancelled');
    cancelled = cancelled || Boolean(updated);
    if (!cancelled) return reply.code(404).send({ error: 'Subscription not found' });
    return { ok: true, cancelled: true };
  });

  // #129 Chat Bridges API + inbound webhook route
  app.get('/api/bridges', generalRateLimit, async (req, reply) => {
    if (!chatBridgeManager) return reply.code(503).send({ error: 'ChatBridgeManager unavailable' });
    return { bridges: chatBridgeManager.listBridges() };
  });
  app.post('/api/bridges', generalRateLimit, async (req, reply) => {
    if (!chatBridgeManager) return reply.code(503).send({ error: 'ChatBridgeManager unavailable' });
    try {
      const input = CreateChatBridgeInputSchema.parse(req.body ?? {});
      const bridge = chatBridgeManager.createBridge(input);
      store.upsertChatBridge(bridge);
      return reply.code(201).send({ bridge });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
  app.patch('/api/bridges/:id', generalRateLimit, async (req, reply) => {
    if (!chatBridgeManager) return reply.code(503).send({ error: 'ChatBridgeManager unavailable' });
    try {
      const patch = UpdateChatBridgeInputSchema.parse(req.body ?? {});
      const bridge = chatBridgeManager.updateBridge((req.params as { id: string }).id, patch);
      if (!bridge) return reply.code(404).send({ error: 'Bridge not found' });
      store.upsertChatBridge(bridge);
      return { bridge };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
  app.delete('/api/bridges/:id', generalRateLimit, async (req, reply) => {
    if (!chatBridgeManager) return reply.code(503).send({ error: 'ChatBridgeManager unavailable' });
    const id = (req.params as { id: string }).id;
    const deleted = chatBridgeManager.deleteBridge(id);
    store.deleteChatBridge(id);
    if (!deleted) return reply.code(404).send({ error: 'Bridge not found' });
    return { ok: true, deleted: true };
  });
  app.post('/api/bridges/:id/test', authRateLimit, async (req, reply) => {
    if (!chatBridgeManager) return reply.code(503).send({ error: 'ChatBridgeManager unavailable' });
    const bridge = chatBridgeManager.getBridge((req.params as { id: string }).id);
    if (!bridge) return reply.code(404).send({ error: 'Bridge not found' });
    const result = await chatBridgeManager.sendOutboundReply(bridge.id, 'Command Center bridge test');
    return { ok: true, bridgeId: bridge.id, result };
  });
  app.post('/bridges/:platform/:bridgeId', authRateLimit, async (req, reply) => {
    if (!chatBridgeManager) return reply.code(503).send({ error: 'ChatBridgeManager unavailable' });
    const { platform, bridgeId } = req.params as { platform: string; bridgeId: string };
    const bridge = chatBridgeManager.getBridge(bridgeId);
    if (!bridge || bridge.platform !== platform) return reply.code(404).send({ error: 'Bridge not found' });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const token =
      (typeof req.headers['x-bridge-token'] === 'string' ? req.headers['x-bridge-token'] : '') ||
      (typeof body.token === 'string' ? body.token : '');
    if (!chatBridgeManager.verifyBridgeRequest(bridge, token)) {
      return reply.code(401).send({ error: 'Unauthorized bridge request' });
    }
    const externalUserId = typeof body.userId === 'string' ? body.userId : 'external';
    const text = typeof body.text === 'string' ? body.text : '';
    const inbound = chatBridgeManager.handleInboundMessage({
      bridgeId,
      platform: bridge.platform,
      externalUserId,
      text,
      rawPayload: body,
    });
    return { ok: inbound.accepted, command: inbound.command, initialTainted: true };
  });

  // #130 Workflows API
  app.get('/api/workflows', generalRateLimit, async () => ({ workflows: store.listWorkflows() }));
  app.post('/api/workflows', generalRateLimit, async (req, reply) => {
    const now = new Date().toISOString();
    const raw = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const parsed = WorkflowDefinitionSchema.parse({
      ...raw,
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `wf-${crypto.randomUUID().slice(0, 12)}`,
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'Untitled Workflow',
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now,
      updatedAt: now,
    });
    const validation = workflowEngine?.registerWorkflow(parsed) ?? { valid: true, errors: [] };
    if (!validation.valid) return reply.code(400).send({ error: 'Invalid workflow DAG', errors: validation.errors });
    const saved = store.upsertWorkflow(parsed);
    return reply.code(201).send({ workflow: saved });
  });
  app.patch('/api/workflows/:id', generalRateLimit, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = store.getWorkflow(id);
    if (!existing) return reply.code(404).send({ error: 'Workflow not found' });
    const raw = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const merged = WorkflowDefinitionSchema.parse({ ...existing, ...raw, id, updatedAt: new Date().toISOString() });
    const validation = workflowEngine?.registerWorkflow(merged) ?? { valid: true, errors: [] };
    if (!validation.valid) return reply.code(400).send({ error: 'Invalid workflow DAG', errors: validation.errors });
    const saved = store.upsertWorkflow(merged);
    return { workflow: saved };
  });
  app.delete('/api/workflows/:id', generalRateLimit, async (req, reply) => {
    const deleted = store.deleteWorkflow((req.params as { id: string }).id);
    if (!deleted) return reply.code(404).send({ error: 'Workflow not found' });
    return { ok: true, deleted: true };
  });
  app.post('/api/workflows/:id/run', generalRateLimit, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!workflowEngine) return reply.code(503).send({ error: 'WorkflowEngine unavailable' });
    const wf = store.getWorkflow(id);
    if (!wf) return reply.code(404).send({ error: 'Workflow not found' });
    workflowEngine.registerWorkflow(wf);
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const run = await workflowEngine.startRun(id, 'manual', body);
    store.upsertWorkflowRun(run);
    return reply.code(202).send({ run });
  });
  app.get('/api/workflows/runs', generalRateLimit, async (req) => {
    const q = (req.query ?? {}) as { workflowId?: string };
    return { runs: store.listWorkflowRuns(q.workflowId?.trim() || undefined) };
  });
  app.get('/api/workflows/:id/runs', generalRateLimit, async (req) => {
    const { id } = req.params as { id: string };
    return { runs: store.listWorkflowRuns(id) };
  });
  app.post('/api/workflows/runs/:runId/approve', generalRateLimit, async (req, reply) => {
    if (!workflowEngine) return reply.code(503).send({ error: 'WorkflowEngine unavailable' });
    const runId = (req.params as { runId: string }).runId;
    const run = await workflowEngine.approveWorkflowRun(runId);
    if (!run) return reply.code(404).send({ error: 'Workflow run not found' });
    store.upsertWorkflowRun(run);
    return { run };
  });
  app.post('/api/workflows/runs/:runId/deny', generalRateLimit, async (req, reply) => {
    if (!workflowEngine) return reply.code(503).send({ error: 'WorkflowEngine unavailable' });
    const runId = (req.params as { runId: string }).runId;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { reason?: string; note?: string };
    const run = await workflowEngine.denyWorkflowRun(runId, body.reason ?? body.note);
    if (!run) return reply.code(404).send({ error: 'Workflow run not found' });
    store.upsertWorkflowRun(run);
    return { run };
  });
  app.post('/api/workflow-runs/:runId/approve', generalRateLimit, async (req, reply) => {
    if (!workflowEngine) return reply.code(503).send({ error: 'WorkflowEngine unavailable' });
    const runId = (req.params as { runId: string }).runId;
    const run = await workflowEngine.approveWorkflowRun(runId);
    if (!run) return reply.code(404).send({ error: 'Workflow run not found' });
    store.upsertWorkflowRun(run);
    return { run };
  });
  app.post('/api/workflow-runs/:runId/deny', generalRateLimit, async (req, reply) => {
    if (!workflowEngine) return reply.code(503).send({ error: 'WorkflowEngine unavailable' });
    const runId = (req.params as { runId: string }).runId;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { reason?: string };
    const run = await workflowEngine.denyWorkflowRun(runId, body.reason);
    if (!run) return reply.code(404).send({ error: 'Workflow run not found' });
    store.upsertWorkflowRun(run);
    return { run };
  });

  // #132 Voice API
  app.get('/api/voice/status', generalRateLimit, async () => {
    return localVoiceService
      ? localVoiceService.probeStatus()
      : { localWhisperAvailable: false, whisperPath: null, privacyStrictSafe: true };
  });
  app.post('/api/voice/transcribe', authRateLimit, async (req, reply) => {
    if (!localVoiceService) return reply.code(503).send({ error: 'LocalVoiceService unavailable' });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { audioBase64?: string; filename?: string; model?: string };
    if (typeof body.audioBase64 !== 'string' || !body.audioBase64.trim()) {
      return reply.code(400).send({ error: 'audioBase64 is required' });
    }
    const buf = Buffer.from(body.audioBase64, 'base64');
    if (buf.length > MAX_VOICE_AUDIO_BYTES) {
      return reply.code(413).send({ error: 'Audio exceeds 15 MB limit' });
    }
    try {
      const result = await localVoiceService.transcribeLocalAudio(buf, body.filename ?? 'audio.webm', body.model ?? 'base');
      return result;
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/agents/:id/export', generalRateLimit, async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = store.getAgent(id) ?? store.getAgentBySlug(id.toLowerCase());
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    return {
      format: 'command-center-agent-v1',
      exportedAt: new Date().toISOString(),
      slug: agent.slug,
      name: agent.name,
      division: agent.division,
      role: agent.role,
      icon: agent.icon,
      avatarStateFrames: {
        modelId: agent.icon,
        states: [...AVATAR_STATES],
      },
      modelOverride: agent.modelOverride,
      reasoningEffort: agent.reasoningEffort,
      environmentMode: agent.environment?.mode ?? 'native',
      soulMd: workspaces.readSoul(agent.workspacePath),
      agentsMd: workspaces.readAgentsMd(agent.workspacePath),
      memoryMd: workspaces.readMemoryMd(agent.workspacePath),
      memories: store.listMemoryItems(agent.id).map((m) => ({
        category: m.category,
        content: m.content,
        tier: m.tier,
        pinned: m.pinned,
      })),
      allowedBuiltInTools: agent.toolPolicy?.allowedBuiltInTools ?? [],
    };
  });
}
