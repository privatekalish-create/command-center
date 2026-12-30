import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { RoutineScheduler } from './automation/routineScheduler.js';
import { EventWaitRegistry } from './automation/eventWaitRegistry.js';
import { registerWebhookRoutes } from './automation/webhookRouter.js';
import { BrowserManager } from './browser/browserManager.js';
import { TeachRecorder } from './browser/teachRecorder.js';
import { ChatBridgeManager } from './bridges/chatBridgeManager.js';
import { registerSiteRoutes, SitesManager } from './routes/sites.js';
import { LocalVoiceService } from './voice/localVoiceService.js';
import { WorkflowEngine } from './workflows/workflowEngine.js';
import { loadConfig, resolveRepoRoot, type DaemonConfig } from './config/config.js';
export { loadConfig } from './config/config.js';
export { SESSION_COOKIE_NAME, deriveSessionCookieValue } from './routes/remoteAuth.js';
import { ComposioService } from './connectors/composioService.js';
import { CommandCenterStore } from './db/database.js';
import { seedInitialData } from './db/seed.js';
import { CompositeEnvironmentRuntime } from './env/compositeEnvironmentRuntime.js';
import { ContainerDesktopRuntime } from './env/containerDesktopRuntime.js';
import { ContainerdEngineClient } from './env/containerdEngineClient.js';
import type { EnvironmentRuntime } from './env/environmentRuntime.js';
import { LocalEnvironmentRuntime } from './env/localEnvironmentRuntime.js';
import { createOfflineOciTransport, type OciEngineKind, type OciEngineTransport } from './env/ociTransport.js';
import { PodmanEngineClient } from './env/podmanEngineClient.js';
import { SandboxRegistry } from './env/sandboxRegistry.js';
import { Tier1BuiltinProvider } from './env/tier1BuiltinProvider.js';
import { Tier2OciSelector } from './env/tier2OciProvider.js';
import { McpHub } from './mcp/mcpHub.js';
import { AcpToolBridge } from './mcp/acpToolBridge.js';
import {
  CloudflareTunnelController,
  type CloudflareTunnelControllerOptions,
} from './network/cloudflareTunnelController.js';
import { AuthFlowManager } from './providers/authFlowManager.js';
import { CliInstallManager } from './providers/cliInstallManager.js';
import { CliUpdateChecker } from './providers/cliUpdateChecker.js';
import { ModelRouter } from './providers/modelRouter.js';
import { getFamilyMeta, getProviderFamily } from './providers/providerCatalog.js';
import { registerApiRoutes } from './routes/api.js';
import { isAllowedCorsOrigin, parseAllowedOriginsEnv } from './routes/remoteAuth.js';
import { registerWsRoutes } from './routes/wsRoutes.js';
import { ContextBuilder } from './runtime/contextBuilder.js';
import { EventBus } from './runtime/eventBus.js';
import { AgentOrchestrator } from './runtime/orchestrator.js';
import { WorkspaceManager } from './runtime/workspaceManager.js';
import { ApprovalGate } from './safety/approvalGate.js';
import { ToolRegistry } from './tools/toolRegistry.js';
import { SecretRedactor } from './vault/secretRedactor.js';
import { VaultService } from './vault/vaultService.js';

export interface DaemonAppHandle {
  app: FastifyInstance;
  config: DaemonConfig;
  store: CommandCenterStore;
  router: ModelRouter;
  authFlowManager: AuthFlowManager;
  cliInstallManager: CliInstallManager;
  cliUpdateChecker: CliUpdateChecker;
  orchestrator: AgentOrchestrator;
  workspaces: WorkspaceManager;
  mcpHub: McpHub;
  composioService: ComposioService;
  toolRegistry: ToolRegistry;
  acpToolBridge: AcpToolBridge;
  approvalGate: ApprovalGate;
  vaultService: VaultService;
  browserManager: BrowserManager;
  environmentRuntime: EnvironmentRuntime;
  desktopRuntime: ContainerDesktopRuntime;
  tier2Selector: Tier2OciSelector;
  sandboxRegistry: SandboxRegistry;
  teachRecorder: TeachRecorder;
  routineScheduler: RoutineScheduler;
  cloudflareTunnel: CloudflareTunnelController;
  eventWaitRegistry: EventWaitRegistry;
  chatBridgeManager: ChatBridgeManager;
  workflowEngine: WorkflowEngine;
  localVoiceService: LocalVoiceService;
  sitesManager: SitesManager;
  url: string;
  dataDir: string;
  close: () => Promise<void>;
}

export interface CreateDaemonOptions {
  dataDir?: string;
  webDistDir?: string;
  host?: string;
  port?: number;
  bearerToken?: string;
  healthCheckIntervalMs?: number;
  serveWeb?: boolean;
  logger?: boolean;
  autoConnectMcp?: boolean;
  startScheduler?: boolean;
  ociTransports?: Partial<Record<OciEngineKind, OciEngineTransport>>;
  cloudflareTunnel?: Partial<
    Pick<
      CloudflareTunnelControllerOptions,
      'binaryPath' | 'argsPrefix' | 'quickStartTimeoutMs' | 'namedReadyFallbackMs'
    >
  >;
}

export async function createDaemonApp(options?: CreateDaemonOptions): Promise<DaemonAppHandle> {
  const config = loadConfig({
    dataDir: options?.dataDir,
    host: options?.host,
    port: options?.port,
    bearerToken: options?.bearerToken,
    healthCheckIntervalMs: options?.healthCheckIntervalMs,
  });

  const store = new CommandCenterStore(config.dbPath);
  const workspaces = new WorkspaceManager(config.workspacesDir);
  seedInitialData(store, workspaces);

  const eventBus = new EventBus();
  const redactor = new SecretRedactor();
  const vaultService = new VaultService(config.dataDir, store, redactor);
  const tier1Provider = new Tier1BuiltinProvider(redactor);
  const localRuntime = new LocalEnvironmentRuntime(config.dataDir, eventBus, redactor, tier1Provider);
  let sandboxRegistryRef: SandboxRegistry | null = null;
  const tier2Transports: Record<OciEngineKind, OciEngineTransport> = options?.ociTransports
    ? {
        'oci-podman': options.ociTransports['oci-podman'] ?? createOfflineOciTransport('oci-podman', 'Podman'),
        'oci-containerd':
          options.ociTransports['oci-containerd'] ??
          createOfflineOciTransport('oci-containerd', 'containerd (nerdctl)'),
      }
    : {
        'oci-podman': new PodmanEngineClient(),
        'oci-containerd': new ContainerdEngineClient(),
      };
  const tier2Selector = new Tier2OciSelector(tier2Transports, () =>
    sandboxRegistryRef
      ? sandboxRegistryRef.getEffectivePolicy()
      : store.getGlobalSettings().desktopEnvironments.sandboxPolicy,
  );
  const desktopRuntime = new ContainerDesktopRuntime(
    config.dataDir,
    store,
    eventBus,
    redactor,
    tier2Selector.createDynamicTransport(),
  );
  const sandboxRegistry = new SandboxRegistry(
    store,
    tier1Provider,
    tier2Selector,
    desktopRuntime,
  );
  sandboxRegistryRef = sandboxRegistry;
  const environmentRuntime = new CompositeEnvironmentRuntime(store, localRuntime, desktopRuntime);
  const browserManager = new BrowserManager(config.dataDir, store, vaultService, eventBus, (item) => {
    environmentRuntime.recordActivity(item);
  });
  browserManager.setDesktopRuntime(desktopRuntime);
  const initAdv = store.getGlobalSettings().advanced;
  browserManager.cdpBridge.setQualityLimits({
    maxQuality: initAdv.screencastQuality,
    maxFps: initAdv.screencastMaxFps,
  });
  store.deleteEmptyOrphanedRooms();
  const teachRecorder = new TeachRecorder(store, workspaces, browserManager, eventBus);
  teachRecorder.attachDesktopRuntime(desktopRuntime);
  const router = new ModelRouter(store, eventBus, config.healthCheckIntervalMs, vaultService);
  const authFlowManager = new AuthFlowManager(async (providerId) => {
    await router.checkProviderHealth(providerId);
    await router.refreshProviderModels(providerId);
  });
  const cliUpdateChecker = new CliUpdateChecker();
  const cliInstallManager = new CliInstallManager({
    onInstallCompleted: async (family) => {
      const cliKind = getFamilyMeta(family).cliKind;
      for (const p of store.listProviders()) {
        if (p.kind === cliKind || getProviderFamily(p.kind) === family) {
          await router.checkProviderHealth(p.id).catch(() => {});
        }
      }
      await cliUpdateChecker.checkFamily(family).catch(() => {});
    },
  });
  const mcpHub = new McpHub(store, eventBus, vaultService);
  const composioService = new ComposioService(store, vaultService, redactor, eventBus);
  const approvalGate = new ApprovalGate(store, eventBus);
  const toolRegistry = new ToolRegistry(
    store,
    workspaces,
    mcpHub,
    approvalGate,
    eventBus,
    browserManager,
    redactor,
    environmentRuntime,
    vaultService,
    config.dataDir,
    desktopRuntime,
    router,
    sandboxRegistry,
    composioService,
  );
  const acpToolBridge = new AcpToolBridge(store, toolRegistry);
  const contextBuilder = new ContextBuilder(store, workspaces, vaultService, composioService);
  const orchestrator = new AgentOrchestrator(
    store,
    router,
    contextBuilder,
    eventBus,
    toolRegistry,
    approvalGate,
    redactor,
    acpToolBridge,
    workspaces,
    browserManager,
    environmentRuntime,
    desktopRuntime,
  );
  toolRegistry.setDefaultInboxWakeHandler((req) => orchestrator.wakeAgentForInboxMessage(req));
  const routineScheduler = new RoutineScheduler(store, orchestrator, eventBus);
  toolRegistry.setRoutineScheduler(routineScheduler);
  toolRegistry.setTeachRecorder(teachRecorder);
  const eventWaitRegistry = new EventWaitRegistry({
    store,
    onWake: (sub, payload) => {
      const channel = sub.channelId ? store.getChannel(sub.channelId) : null;
      if (channel) {
        orchestrator.startAutomatedTurn({
          channelId: channel.id,
          agentId: sub.agentId,
          promptMd: `${sub.resumePrompt}\n\nEvent payload:\n${JSON.stringify(payload).slice(0, 8000)}`,
          triggerType: 'webhook',
          quietExitEnabled: false,
          initialTainted: true,
          routineName: `Event: ${sub.eventType}:${sub.matchKey}`,
        });
      }
    },
  });
  const chatBridgeManager = new ChatBridgeManager(store, vaultService, eventBus);
  const workflowEngine = new WorkflowEngine(store, eventBus);
  const localVoiceService = new LocalVoiceService();
  const sitesManager = new SitesManager(config.dataDir, `http://127.0.0.1:${config.port}`);
  toolRegistry.setSitesManager(sitesManager);
  toolRegistry.setEventWaitRegistry(eventWaitRegistry);

  let boundPort = config.port;
  const cloudflareTunnel = new CloudflareTunnelController({
    config,
    vaultService,
    redactor,
    getLocalPort: () => boundPort,
    binaryPath: options?.cloudflareTunnel?.binaryPath,
    argsPrefix: options?.cloudflareTunnel?.argsPrefix,
    quickStartTimeoutMs: options?.cloudflareTunnel?.quickStartTimeoutMs,
    namedReadyFallbackMs: options?.cloudflareTunnel?.namedReadyFallbackMs,
  });

  const app = Fastify({ logger: options?.logger ?? false, bodyLimit: 32 * 1024 * 1024 });
  const extraAllowedOrigins = parseAllowedOriginsEnv();
  await app.register(cors, {
    origin: (origin, cb) => {
      return cb(
        null,
        isAllowedCorsOrigin(origin, extraAllowedOrigins, cloudflareTunnel.getActivePublicUrl()),
      );
    },
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.method === 'OPTIONS') {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      if (
        origin &&
        isAllowedCorsOrigin(origin, extraAllowedOrigins, cloudflareTunnel.getActivePublicUrl())
      ) {
        reply.header('Access-Control-Allow-Private-Network', 'true');
      }
    }
    return payload;
  });
  await app.register(websocket);
  await app.register(rateLimit, {
    global: true,
    max: 600,
    timeWindow: '1 minute',
  });
  acpToolBridge.registerRoutes(app);

  registerApiRoutes(app, {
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
  });
  registerSiteRoutes(app, sitesManager);
  registerWsRoutes(app, { config, browserManager, store, environmentRuntime, desktopRuntime, eventBus });
  registerWebhookRoutes(app, { store, orchestrator, eventWaitRegistry, workflowEngine });

  const webDist = options?.webDistDir ?? path.join(resolveRepoRoot(), 'apps', 'web', 'dist');
  const shouldServeWeb = options?.serveWeb !== false && fs.existsSync(path.join(webDist, 'index.html'));
  if (shouldServeWeb) {
    await app.register(fastifyStatic, {
      root: webDist,
      prefix: '/',
      wildcard: false,
    });
    app.setNotFoundHandler(async (req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/hooks/')) {
        return reply.code(404).send({ error: `Route not found: ${req.method} ${req.url}` });
      }
      return reply.sendFile('index.html');
    });
  }

  const address = await app.listen({ host: config.host, port: config.port });
  const addrInfo = app.server.address();
  boundPort = typeof addrInfo === 'object' && addrInfo ? addrInfo.port : config.port;
  acpToolBridge.setLoopbackBaseUrl(`http://127.0.0.1:${boundPort}`);
  router.startHealthLoop();
  if (options?.startScheduler !== false) {
    routineScheduler.start();
  }
  if (options?.autoConnectMcp !== false) {
    void mcpHub.connectAllEnabled();
  }
  if (config.healthCheckIntervalMs > 0) {
    void desktopRuntime.ensureInitialHealthChecked().catch(() => {});
    void desktopRuntime.maybeAutoBuildImage().catch(() => {});
    cliUpdateChecker.startDailySchedule();
  }

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    routineScheduler.stop();
    await cloudflareTunnel.dispose().catch(() => {});
    approvalGate.dispose();
    orchestrator.abortAll();
    teachRecorder.dispose();
    await sandboxRegistry.stopAll();
    environmentRuntime.dispose();
    await browserManager.dispose();
    composioService.dispose();
    eventWaitRegistry.dispose();
    chatBridgeManager.dispose();
    await mcpHub.dispose();
    cliUpdateChecker.dispose();
    cliInstallManager.dispose();
    authFlowManager.dispose();
    await router.dispose();
    acpToolBridge.dispose();
    vaultService.dispose();
    app.server?.closeIdleConnections?.();
    const closePromise = app.close().catch(() => {});
    const forceCloseTimer = setTimeout(() => {
      app.server?.closeAllConnections?.();
    }, 50);
    forceCloseTimer.unref?.();
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<void>((resolve) => {
      timeoutHandle = setTimeout(() => {
        app.server?.closeAllConnections?.();
        resolve();
      }, 3000);
      timeoutHandle.unref?.();
    });
    await Promise.race([closePromise, timeoutPromise]);
    clearTimeout(forceCloseTimer);
    if (timeoutHandle) clearTimeout(timeoutHandle);
    store.close();
  };

  return {
    app,
    config,
    store,
    router,
    authFlowManager,
    cliInstallManager,
    cliUpdateChecker,
    orchestrator,
    workspaces,
    mcpHub,
    composioService,
    toolRegistry,
    acpToolBridge,
    approvalGate,
    vaultService,
    browserManager,
    environmentRuntime,
    desktopRuntime,
    tier2Selector,
    sandboxRegistry,
    teachRecorder,
    routineScheduler,
    cloudflareTunnel,
    eventWaitRegistry,
    chatBridgeManager,
    workflowEngine,
    localVoiceService,
    sitesManager,
    url: address,
    dataDir: config.dataDir,
    close,
  };
}

const currentFile =
  typeof import.meta?.url === 'string' && import.meta.url.startsWith('file:')
    ? fileURLToPath(import.meta.url)
    : '';
const isEntrypoint =
  !process.versions.electron &&
  Boolean(currentFile) &&
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(currentFile);

if (isEntrypoint) {
  createDaemonApp({ logger: false })
    .then((handle) => {
      console.log(`[COMMAND CENTER] Daemon online at ${handle.url}`);
      console.log(`[COMMAND CENTER] Local data directory: ${handle.dataDir}`);
      const shutdown = () => {
        console.log('\n[COMMAND CENTER] Shutting down...');
        void handle.close().then(() => process.exit(0));
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('[COMMAND CENTER] Fatal startup error:', err);
      process.exit(1);
    });
}
