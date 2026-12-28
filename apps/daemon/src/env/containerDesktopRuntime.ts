import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeAgentEnvironmentConfig,
  type AgentRecord,
  type ContainerEngineHealthStatus,
  type DesktopContainerState,
  type DesktopContainerStatus,
  type DesktopImageBuildStatus,
  type EnvActivityItem,
  type EnvironmentFileEntry,
  type RecordedStep,
  type TerminalSessionState,
} from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';
import type { EventBus } from '../runtime/eventBus.js';
import { SandboxViolationError } from '../runtime/workspaceManager.js';
import type { SecretRedactor } from '../vault/secretRedactor.js';
import {
  CGROUP_LIMIT_ERROR_RE,
  WSL_CONFIG_SNIPPET,
  resolveDesktopImageDir,
  type OciEngineKind,
  type OciEngineTransport,
  type OciExecResult,
} from './ociTransport.js';
import { PodmanEngineClient } from './podmanEngineClient.js';
import type {
  EnvironmentFileContent,
  EnvironmentRuntime,
  ExecCommandOptions,
  ExecCommandResult,
  TerminalStreamEvent,
} from './environmentRuntime.js';

const MAX_BUFFER_CHARS = 64 * 1024;
const MAX_ACTIVITY_PER_AGENT = 200;
const RECENT_HIGHLIGHT_MS = 10 * 60_000;
const IDLE_CHECK_INTERVAL_MS = 30_000;
const MAX_BUILD_LOGS = 400;

const MIME_MAP: Record<string, string> = {
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.py': 'text/plain; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

function inferMime(filePath: string): string {
  return MIME_MAP[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

function isWithinBase(baseReal: string, target: string): boolean {
  const rel = path.relative(baseReal, target);
  if (rel === '') return true;
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function resolveContainedPath(rootDir: string, rawRelPath: string): string {
  if (rawRelPath.includes('\0')) {
    throw new SandboxViolationError('Null byte rejected in path');
  }
  const normalized = rawRelPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (path.isAbsolute(rawRelPath) || rawRelPath.replace(/\\/g, '/').startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw new SandboxViolationError(`Absolute or drive-qualified path rejected: ${rawRelPath}`);
  }
  if (normalized.split('/').some((seg) => seg === '..')) {
    throw new SandboxViolationError(`Path traversal rejected: ${rawRelPath}`);
  }

  fs.mkdirSync(rootDir, { recursive: true });
  const baseReal = fs.realpathSync(rootDir);
  const resolved = normalized ? path.resolve(baseReal, normalized) : baseReal;
  if (!isWithinBase(baseReal, resolved)) {
    throw new SandboxViolationError(`Path escape outside sandbox rejected: ${rawRelPath}`);
  }
  if (fs.existsSync(resolved)) {
    const targetReal = fs.realpathSync(resolved);
    if (!isWithinBase(baseReal, targetReal)) {
      throw new SandboxViolationError(`Symlink escape outside sandbox rejected: ${rawRelPath}`);
    }
    return targetReal;
  }
  let ancestor = path.dirname(resolved);
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  if (fs.existsSync(ancestor)) {
    const ancestorReal = fs.realpathSync(ancestor);
    if (!isWithinBase(baseReal, ancestorReal)) {
      throw new SandboxViolationError(`Ancestor symlink escape rejected: ${rawRelPath}`);
    }
  }
  return resolved;
}

export interface DesktopWatcherSocket {
  readyState: number;
  send(data: string): void;
}

interface PendingTakeoverWaiter {
  agentId: string;
  channelId: string | null;
  reason: string;
  resolve: (result: { status: 'handed_back' | 'cancelled' }) => void;
  cleanup: () => void;
}

interface ControlWaiter {
  resolve: () => void;
  reject: (err: Error) => void;
  cleanup: () => void;
}

interface DesktopMeta {
  agentId: string;
  status: DesktopContainerStatus;
  containerId: string | null;
  containerName: string;
  engineKind: OciEngineKind | null;
  vncPort: number | null;
  cdpPort: number | null;
  controlMode: 'agent' | 'human_takeover';
  takeoverRequested: boolean;
  takeoverReason: string | null;
  lastActiveAt: number | null;
  startedAt: string | null;
  lastError: string | null;
  updatedAt: string;
  watchers: Set<DesktopWatcherSocket>;
  vncWatchers: number;
  frameTimer: ReturnType<typeof setInterval> | null;
  capturingFrame: boolean;
  immediateFrameTimer?: ReturnType<typeof setTimeout> | null;
}

const LONE_MODIFIER_KEYS = new Set([
  'control',
  'ctrl',
  'shift',
  'alt',
  'meta',
  'super',
  'os',
  'altgraph',
  'capslock',
  'numlock',
  'scrolllock',
]);

const XDO_KEY_MAP: Record<string, string> = {
  backspace: 'BackSpace',
  enter: 'Return',
  return: 'Return',
  esc: 'Escape',
  escape: 'Escape',
  tab: 'Tab',
  ' ': 'space',
  space: 'space',
  spacebar: 'space',
  delete: 'Delete',
  del: 'Delete',
  insert: 'Insert',
  ins: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'Prior',
  prior: 'Prior',
  pagedown: 'Next',
  next: 'Next',
  arrowup: 'Up',
  up: 'Up',
  arrowdown: 'Down',
  down: 'Down',
  arrowleft: 'Left',
  left: 'Left',
  arrowright: 'Right',
  right: 'Right',
};

export function normalizeXdoKey(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed === ' ') return 'space';

  // Split combos like "ctrl+shift+t" or "Alt+ArrowLeft" while preserving literal "+"
  const rawParts = trimmed === '+' ? ['+'] : trimmed.split('+').map((p) => p.trim()).filter((p) => p.length > 0);
  if (rawParts.length === 0) return null;

  const mods: string[] = [];
  const keys: string[] = [];
  for (let i = 0; i < rawParts.length; i += 1) {
    const part = rawParts[i];
    const lower = part.toLowerCase();
    const isLast = i === rawParts.length - 1;
    if (!isLast || LONE_MODIFIER_KEYS.has(lower)) {
      if (lower === 'ctrl' || lower === 'control') {
        mods.push('ctrl');
        continue;
      }
      if (lower === 'alt' || lower === 'altgraph') {
        mods.push('alt');
        continue;
      }
      if (lower === 'shift') {
        mods.push('shift');
        continue;
      }
      if (lower === 'meta' || lower === 'super' || lower === 'os' || lower === 'cmd') {
        mods.push('super');
        continue;
      }
      if (LONE_MODIFIER_KEYS.has(lower)) {
        continue;
      }
    }

    if (lower in XDO_KEY_MAP) {
      keys.push(XDO_KEY_MAP[lower]);
    } else if (/^f([1-9]|1[0-2])$/i.test(part)) {
      keys.push(part.toUpperCase());
    } else if (part.length === 1) {
      keys.push(mods.length > 0 ? part.toLowerCase() : part);
    } else {
      keys.push(part);
    }
  }

  // Lone modifier presses produce no X11 action key — ignore cleanly.
  if (keys.length === 0) return null;
  return [...mods, ...keys].join('+');
}

interface ContainerTerminalInternal {
  agentId: string;
  cwd: string;
  controlMode: 'agent' | 'human_takeover';
  runningCommand: string | null;
  runningPidTag: string | null;
  runningAbort: AbortController | null;
  buffer: string;
  lineDraft: string;
  history: string[];
  historyIdx: number;
  listeners: Set<(ev: TerminalStreamEvent) => void>;
  updatedAt: string;
}

export type DesktopStepListener = (agentId: string, step: Omit<RecordedStep, 'index' | 'timestamp'>) => void;

export class ContainerDesktopRuntime implements EnvironmentRuntime {
  public readonly kind = 'container' as const;
  public readonly sharedDir: string;
  public readonly agentsDir: string;
  public readonly transport: OciEngineTransport;

  private metas = new Map<string, DesktopMeta>();
  private wakePromises = new Map<string, Promise<DesktopContainerState>>();
  private inputQueues = new Map<string, Promise<void>>();
  private pendingMouseMove = new Map<string, { x: number; y: number }>();
  private terminalSessions = new Map<string, ContainerTerminalInternal>();
  private activityByAgent = new Map<string, EnvActivityItem[]>();
  private recentChanges = new Map<string, { action: 'created' | 'modified'; at: number }>();
  private takeoverWaiters = new Map<string, PendingTakeoverWaiter>();
  private controlWaiters = new Map<string, Set<ControlWaiter>>();
  private stepListeners = new Set<DesktopStepListener>();
  private beforeSleepHook: ((agentId: string) => Promise<void>) | null = null;
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private lastEngineOnline = false;
  private engineHealthChecked = false;
  private lastEngineCheckAt = 0;
  private initialProbePromise: Promise<boolean> | null = null;
  private engineStartPromises = new Map<
    string,
    Promise<{
      ok: boolean;
      alreadyRunning: boolean;
      started: boolean;
      ready: boolean;
      engineKind: string;
      engineName: string;
      engineInstalled: boolean;
      engineVersion: string | null;
      imagePresent: boolean;
      elapsedMs: number;
      message: string;
    }>
  >();
  private buildAbort: AbortController | null = null;
  private buildStatus: DesktopImageBuildStatus = {
    running: false,
    imageName: 'command-center-desktop:latest',
    startedAt: null,
    finishedAt: null,
    exitCode: null,
    error: null,
    logs: [],
  };

  constructor(
    private readonly dataDir: string,
    private readonly store: CommandCenterStore,
    private readonly eventBus: EventBus,
    private readonly redactor?: SecretRedactor,
    transport?: OciEngineTransport,
  ) {
    this.sharedDir = path.join(dataDir, 'shared');
    this.agentsDir = path.join(dataDir, 'agents');
    fs.mkdirSync(this.sharedDir, { recursive: true });
    fs.mkdirSync(this.agentsDir, { recursive: true });
    this.transport = transport ?? new PodmanEngineClient();
    this.startIdleLoop();
  }

  public setBeforeSleepHook(fn: (agentId: string) => Promise<void>): void {
    this.beforeSleepHook = fn;
  }

  public addDesktopStepListener(fn: DesktopStepListener): () => void {
    this.stepListeners.add(fn);
    return () => {
      this.stepListeners.delete(fn);
    };
  }

  private emitDesktopStep(agentId: string, step: Omit<RecordedStep, 'index' | 'timestamp'>): void {
    for (const fn of this.stepListeners) {
      try {
        fn(agentId, step);
      } catch {
        // ignore listener failure
      }
    }
  }

  private scrub(text: string): string {
    return this.redactor ? this.redactor.redact(text) : text;
  }

  public getHomeHostDir(agentId: string): string {
    const safeId = agentId.replace(/[^a-zA-Z0-9._-]/g, '_');
    if (!safeId || safeId === '.' || safeId === '..') {
      throw new SandboxViolationError(`Invalid agentId for desktop home: ${agentId}`);
    }
    const agentsRoot = fs.existsSync(this.agentsDir)
      ? fs.realpathSync(this.agentsDir)
      : path.resolve(this.agentsDir);
    const agentRoot = path.resolve(agentsRoot, safeId);
    if (!agentRoot.startsWith(agentsRoot + path.sep)) {
      throw new SandboxViolationError(`Desktop home escape rejected: ${agentId}`);
    }
    const homeDir = path.resolve(agentRoot, 'desktop-home');
    if (!homeDir.startsWith(agentRoot + path.sep)) {
      throw new SandboxViolationError(`Desktop home escape rejected: ${agentId}`);
    }
    return homeDir;
  }

  public ensureHomeDirs(agentId: string): string {
    const homeDir = this.getHomeHostDir(agentId);
    for (const sub of ['Desktop', 'Documents', 'Downloads', path.join('.config', 'chromium-profile')]) {
      fs.mkdirSync(path.join(homeDir, sub), { recursive: true });
    }
    return homeDir;
  }

  private getContainerName(agentId: string): string {
    const clean = agentId.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 40);
    return `cc-desktop-${clean}`;
  }

  private getEffectiveLimits(agent: AgentRecord) {
    const settings = this.store.getGlobalSettings().desktopEnvironments;
    const cfg = normalizeAgentEnvironmentConfig(agent.environment ?? agent.toolPolicy?.environment);
    return {
      cfg,
      settings,
      memoryLimitMb: cfg.memoryLimitMb ?? settings.defaultMemoryLimitMb,
      cpuCores: cfg.cpuCores ?? settings.defaultCpuCores,
      idleTimeoutMinutes: cfg.idleTimeoutMinutes ?? settings.defaultIdleTimeoutMinutes,
    };
  }

  private ensureMeta(agent: AgentRecord): DesktopMeta {
    let m = this.metas.get(agent.id);
    if (!m) {
      m = {
        agentId: agent.id,
        status: this.lastEngineOnline ? 'asleep' : 'engine_offline',
        containerId: null,
        containerName: this.getContainerName(agent.id),
        engineKind: null,
        vncPort: null,
        cdpPort: null,
        controlMode: 'agent',
        takeoverRequested: false,
        takeoverReason: null,
        lastActiveAt: null,
        startedAt: null,
        lastError: null,
        updatedAt: new Date().toISOString(),
        watchers: new Set(),
        vncWatchers: 0,
        frameTimer: null,
        capturingFrame: false,
      };
      this.metas.set(agent.id, m);
    }
    return m;
  }

  private toState(agent: AgentRecord, m: DesktopMeta): DesktopContainerState {
    const { cfg, settings, memoryLimitMb, cpuCores, idleTimeoutMinutes } = this.getEffectiveLimits(agent);
    return {
      agentId: agent.id,
      agentSlug: agent.slug,
      agentName: agent.name,
      mode: cfg.mode,
      status: m.status,
      containerId: m.containerId,
      containerName: m.containerName,
      imageName: settings.imageName,
      homeHostDir: this.getHomeHostDir(agent.id),
      mountSharedFolder: cfg.mountSharedFolder,
      vncPort: m.vncPort,
      cdpPort: m.cdpPort,
      controlMode: m.controlMode,
      takeoverRequested: m.takeoverRequested,
      takeoverReason: m.takeoverReason,
      watchersCount: m.watchers.size,
      memoryLimitMb,
      cpuCores,
      idleTimeoutMinutes,
      lastActiveAt: m.lastActiveAt ? new Date(m.lastActiveAt).toISOString() : null,
      startedAt: m.startedAt,
      lastError: m.lastError,
      updatedAt: m.updatedAt,
    };
  }

  private emitState(agent: AgentRecord): DesktopContainerState {
    const m = this.ensureMeta(agent);
    m.updatedAt = new Date().toISOString();
    const state = this.toState(agent, m);
    this.eventBus.emitEvent({ type: 'desktop_state', data: state });
    const msg = JSON.stringify({ type: 'state', state });
    for (const ws of m.watchers) {
      if (ws.readyState === 1) {
        try {
          ws.send(msg);
        } catch {
          // ignore closed socket
        }
      }
    }
    return state;
  }

  private getPinnedTransport(m: DesktopMeta | undefined | null): OciEngineTransport {
    if (m?.engineKind && this.transport.getTransportForKind) {
      return this.transport.getTransportForKind(m.engineKind) ?? this.transport;
    }
    return this.transport;
  }

  private getPinnedTransportForAgent(agentId: string): OciEngineTransport {
    return this.getPinnedTransport(this.metas.get(agentId));
  }

  private touch(agentId: string): void {
    const m = this.metas.get(agentId);
    if (m) m.lastActiveAt = Date.now();
  }

  // -------------------------------------------------------------------------
  // Health & Image Build
  // -------------------------------------------------------------------------

  private async describeOfflineEngine(): Promise<{
    engineKind: string;
    engineName: string;
    endpoint: string;
    installed: boolean;
    canAutoStart: boolean;
    message: string;
  }> {
    const target = this.transport.resolveTargetEngine
      ? await this.transport.resolveTargetEngine()
      : null;

    if (this.transport.resolveTargetEngine && !target) {
      return {
        engineKind: this.transport.engineKind ?? 'oci-podman',
        engineName: 'Container Engine',
        endpoint: this.transport.endpoint,
        installed: false,
        canAutoStart: false,
        message:
          'All local container engines are disabled or blocked by sandbox policy. Switch this agent to Native (Tier 1) mode or update sandbox policy in Global Settings > Environments.',
      };
    }

    const engineKind = target?.engineKind ?? this.transport.engineKind ?? 'oci-podman';
    const engineName = target?.displayName ?? this.transport.displayName ?? 'Container Engine';
    const endpoint = target?.endpoint ?? this.transport.endpoint;
    const installed = target
      ? target.installed
      : this.transport.isInstalled
        ? await this.transport.isInstalled()
        : false;
    const canAutoStart = target
      ? target.canAutoStart
      : Boolean(this.transport.startEngine);

    let message: string;
    if (installed && canAutoStart) {
      const diag = this.transport.diagnoseOffline
        ? await this.transport.diagnoseOffline().catch(() => null)
        : null;
      message = diag?.splitBrain
        ? diag.message
        : `Container engine (${engineName}) is installed but stopped (${endpoint}) — call desktop_start_engine to start it, or click Start Engine in Global Settings > Environments.`;
    } else if (installed) {
      message = `Container engine (${engineName}) is installed but stopped (${endpoint}). Start it manually or switch container engines in Global Settings > Environments.`;
    } else {
      message = `No local container engine is installed (${engineName} was not found on this host). Install Podman (Apache 2.0, recommended) in Global Settings > Environments, or switch this agent to Native (Tier 1) mode.`;
    }

    return { engineKind, engineName, endpoint, installed, canAutoStart, message };
  }

  public hasCheckedEngineHealth(): boolean {
    return this.engineHealthChecked;
  }

  public async ensureInitialHealthChecked(opts?: { maxOfflineStaleMs?: number }): Promise<boolean> {
    if (
      this.engineHealthChecked &&
      (this.lastEngineOnline ||
        opts?.maxOfflineStaleMs === undefined ||
        Date.now() - this.lastEngineCheckAt < opts.maxOfflineStaleMs)
    ) {
      return this.lastEngineOnline;
    }
    if (this.initialProbePromise) {
      return this.initialProbePromise;
    }
    const task = (async () => {
      const online = await this.transport.ping().catch(() => false);
      this.lastEngineOnline = online;
      this.engineHealthChecked = true;
      this.lastEngineCheckAt = Date.now();
      for (const ag of this.store.listAgents()) {
        const cfg = normalizeAgentEnvironmentConfig(ag.environment ?? ag.toolPolicy?.environment);
        if (cfg.mode !== 'isolated_desktop') continue;
        const m = this.metas.get(ag.id);
        if (!m) continue;
        if (online && m.status === 'engine_offline') {
          m.status = 'asleep';
          m.lastError = null;
          this.emitState(ag);
        } else if (!online && m.status === 'asleep') {
          m.status = 'engine_offline';
          this.emitState(ag);
        }
      }
      return online;
    })().finally(() => {
      this.initialProbePromise = null;
    });
    this.initialProbePromise = task;
    return task;
  }

  async getEngineHealth(): Promise<ContainerEngineHealthStatus> {
    const settings = this.store.getGlobalSettings().desktopEnvironments;
    const online = await this.transport.ping();
    this.lastEngineOnline = online;
    this.engineHealthChecked = true;
    this.lastEngineCheckAt = Date.now();

    const wsl = await this.transport.checkWslStatus();
    const wslConfigExists = fs.existsSync(path.join(os.homedir(), '.wslconfig'));
    const runningDesktops = Array.from(this.metas.values()).filter((m) => m.status === 'running').length;

    if (!online) {
      const offline = await this.describeOfflineEngine();
      for (const ag of this.store.listAgents()) {
        const cfg = normalizeAgentEnvironmentConfig(ag.environment ?? ag.toolPolicy?.environment);
        if (cfg.mode !== 'isolated_desktop') continue;
        const m = this.ensureMeta(ag);
        if (m.status === 'asleep' || m.status === 'running' || m.status === 'waking') {
          m.status = 'engine_offline';
          m.vncPort = null;
          m.cdpPort = null;
          this.emitState(ag);
        }
      }
      return {
        available: false,
        engineKind: offline.engineKind as ContainerEngineHealthStatus['engineKind'],
        engineName: offline.engineName,
        engineInstalled: offline.installed,
        engineVersion: null,
        endpoint: offline.endpoint,
        apiVersion: null,
        imagePresent: false,
        imageName: settings.imageName,
        imageId: null,
        imageCreatedAt: null,
        runningDesktops: 0,
        maxConcurrentDesktops: settings.maxConcurrentDesktops,
        platform: process.platform,
        wslInstalled: wsl.installed,
        wslVersion: wsl.version,
        wslDistros: wsl.distros,
        wslConfigSnippet: WSL_CONFIG_SNIPPET,
        wslConfigExists,
        error: offline.message,
        checkedAt: new Date().toISOString(),
      };
    }

    // Reconcile offline metas back to asleep when container engine comes back online
    for (const ag of this.store.listAgents()) {
      const cfg = normalizeAgentEnvironmentConfig(ag.environment ?? ag.toolPolicy?.environment);
      if (cfg.mode !== 'isolated_desktop') continue;
      const m = this.ensureMeta(ag);
      if (m.status === 'engine_offline') {
        m.status = 'asleep';
        m.lastError = null;
        this.emitState(ag);
      }
    }

    const ver = await this.transport.getVersion();
    const img = await this.transport.inspectImage(settings.imageName);

    return {
      available: true,
      engineKind: this.transport.engineKind ?? 'oci-podman',
      engineName: this.transport.displayName ?? 'Container Engine',
      engineInstalled: true,
      engineVersion: ver?.version ?? null,
      endpoint: this.transport.endpoint,
      apiVersion: ver?.apiVersion ?? null,
      imagePresent: Boolean(img),
      imageName: settings.imageName,
      imageId: img?.id ?? null,
      imageCreatedAt: img?.created ?? null,
      runningDesktops,
      maxConcurrentDesktops: settings.maxConcurrentDesktops,
      platform: process.platform,
      wslInstalled: wsl.installed,
      wslVersion: wsl.version,
      wslDistros: wsl.distros,
      wslConfigSnippet: WSL_CONFIG_SNIPPET,
      wslConfigExists,
      error: null,
      checkedAt: new Date().toISOString(),
    };
  }

  private autoBuildAttempted = false;

  async maybeAutoBuildImage(): Promise<boolean> {
    if (this.autoBuildAttempted || this.buildStatus.running) return false;
    const settings = this.store.getGlobalSettings().desktopEnvironments;
    if (settings.autoBuildImageOnStartup === false) return false;
    const health = await this.getEngineHealth();
    if (!health.available || health.imagePresent) return false;
    this.autoBuildAttempted = true;
    await this.startImageBuild();
    return true;
  }

  writeRecommendedWslConfig(overwrite = false): { path: string; wrote: boolean } {
    const configPath = path.join(os.homedir(), '.wslconfig');
    if (!overwrite && fs.existsSync(configPath)) {
      return { path: configPath, wrote: false };
    }
    fs.writeFileSync(configPath, `${WSL_CONFIG_SNIPPET.trim()}\n`, 'utf-8');
    return { path: configPath, wrote: true };
  }

  async ensureEngineStarted(opts?: {
    agentId?: string;
    waitForReady?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<{
    ok: boolean;
    alreadyRunning: boolean;
    started: boolean;
    ready: boolean;
    engineKind: string;
    engineName: string;
    engineInstalled: boolean;
    engineVersion: string | null;
    imagePresent: boolean;
    elapsedMs: number;
    message: string;
  }> {
    const target = this.transport.resolveTargetEngine
      ? await this.transport.resolveTargetEngine()
      : null;
    const lockKey = target?.engineKind ?? this.transport.engineKind ?? '__auto__';

    let shared = this.engineStartPromises.get(lockKey);
    if (!shared) {
      shared = this.doEnsureEngineStarted({
        agentId: opts?.agentId,
        waitForReady: opts?.waitForReady,
        timeoutMs: opts?.timeoutMs,
      }).finally(() => {
        this.engineStartPromises.delete(lockKey);
      });
      this.engineStartPromises.set(lockKey, shared);
    }

    if (!opts?.signal) {
      return shared;
    }
    if (opts.signal.aborted) {
      throw new Error(`Aborted while waiting for ${target?.displayName ?? 'container engine'} to start.`);
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        reject(new Error(`Aborted while waiting for ${target?.displayName ?? 'container engine'} to start.`));
      };
      opts.signal!.addEventListener('abort', onAbort, { once: true });
      shared!.then(
        (res) => {
          opts.signal!.removeEventListener('abort', onAbort);
          resolve(res);
        },
        (err) => {
          opts.signal!.removeEventListener('abort', onAbort);
          reject(err);
        },
      );
    });
  }

  private async doEnsureEngineStarted(opts?: {
    agentId?: string;
    waitForReady?: boolean;
    timeoutMs?: number;
  }): Promise<{
    ok: boolean;
    alreadyRunning: boolean;
    started: boolean;
    ready: boolean;
    engineKind: string;
    engineName: string;
    engineInstalled: boolean;
    engineVersion: string | null;
    imagePresent: boolean;
    elapsedMs: number;
    message: string;
  }> {
    const startTs = Date.now();
    const waitForReady = opts?.waitForReady !== false;
    const timeoutMs = Math.min(120_000, Math.max(5_000, opts?.timeoutMs ?? 60_000));
    const target = this.transport.resolveTargetEngine
      ? await this.transport.resolveTargetEngine()
      : null;

    let engineKind: string = target?.engineKind ?? this.transport.engineKind ?? 'oci-podman';
    let engineName: string = target?.displayName ?? this.transport.displayName ?? 'Container Engine';
    let engineInstalled = target
      ? target.installed
      : this.transport.isInstalled
        ? await this.transport.isInstalled()
        : false;

    if (await this.transport.ping()) {
      const health = await this.getEngineHealth();
      const resolvedKind = health.engineKind ?? engineKind;
      const ver = health.engineVersion ?? null;
      return {
        ok: true,
        alreadyRunning: true,
        started: false,
        ready: true,
        engineKind: resolvedKind,
        engineName: health.engineName ?? engineName,
        engineInstalled: true,
        engineVersion: ver,
        imagePresent: health.imagePresent,
        elapsedMs: Date.now() - startTs,
        message: `${health.engineName ?? engineName} is already running.`,
      };
    }

    if (this.transport.resolveTargetEngine && !target) {
      return {
        ok: false,
        alreadyRunning: false,
        started: false,
        ready: false,
        engineKind,
        engineName,
        engineInstalled: false,
        engineVersion: null,
        imagePresent: false,
        elapsedMs: Date.now() - startTs,
        message:
          'All local container engines are disabled or blocked by sandbox policy. Switch this agent to Native (Tier 1) mode or update sandbox policy in Global Settings > Environments.',
      };
    }

    if (!engineInstalled && this.transport.resolveTargetEngine) {
      return {
        ok: false,
        alreadyRunning: false,
        started: false,
        ready: false,
        engineKind,
        engineName,
        engineInstalled: false,
        engineVersion: null,
        imagePresent: false,
        elapsedMs: Date.now() - startTs,
        message: `${engineName} is not installed on this machine. Install Podman (Apache 2.0, recommended) in Global Settings > Environments, or switch this agent to Native (Tier 1) mode.`,
      };
    }

    const launch = this.transport.startEngine
      ? await this.transport.startEngine()
      : { started: false, error: `${engineName} cannot be started automatically.` };

    if ('providerId' in launch && typeof launch.providerId === 'string' && launch.providerId) {
      engineKind = launch.providerId;
    }
    if ('displayName' in launch && typeof launch.displayName === 'string' && launch.displayName) {
      engineName = launch.displayName;
    }
    if (!launch.started) {
      return {
        ok: false,
        alreadyRunning: false,
        started: false,
        ready: false,
        engineKind,
        engineName,
        engineInstalled,
        engineVersion: null,
        imagePresent: false,
        elapsedMs: Date.now() - startTs,
        message: launch.error ?? `Unable to launch ${engineName}.`,
      };
    }

    if (opts?.agentId) {
      this.recordActivity({
        agentId: opts.agentId,
        category: 'terminal',
        title: `Started ${engineName}`,
        detail: waitForReady ? `Waiting up to ${Math.round(timeoutMs / 1000)}s for readiness` : 'Launched in background',
        status: 'ok',
      });
    }

    if (!waitForReady) {
      return {
        ok: true,
        alreadyRunning: false,
        started: true,
        ready: false,
        engineKind,
        engineName,
        engineInstalled: true,
        engineVersion: null,
        imagePresent: false,
        elapsedMs: Date.now() - startTs,
        message: `Launched ${engineName} (not waiting for readiness).`,
      };
    }

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.transport.ping()) {
        const health = await this.getEngineHealth();
        const resolvedKind = health.engineKind ?? engineKind;
        const ver = health.engineVersion ?? null;
        return {
          ok: true,
          alreadyRunning: false,
          started: true,
          ready: true,
          engineKind: resolvedKind,
          engineName: health.engineName ?? engineName,
          engineInstalled: true,
          engineVersion: ver,
          imagePresent: health.imagePresent,
          elapsedMs: Date.now() - startTs,
          message: `${health.engineName ?? engineName} started and is ready.`,
        };
      }
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 500);
      });
    }

    const diag = await this.transport.diagnoseOffline?.().catch(() => null);
    const baseMsg = `Launched ${engineName}, but it did not respond within ${Math.round(timeoutMs / 1000)}s.`;
    return {
      ok: false,
      alreadyRunning: false,
      started: true,
      ready: false,
      engineKind,
      engineName,
      engineInstalled: true,
      engineVersion: null,
      imagePresent: false,
      elapsedMs: Date.now() - startTs,
      message: diag?.message ? `${baseMsg} ${diag.message}` : baseMsg,
    };
  }

  async launchWindowsPrerequisitesSetup(): Promise<{ launched: boolean; scriptPath?: string; error?: string }> {
    if (process.platform !== 'win32') {
      return { launched: false, error: 'Windows prerequisite setup is only supported on Windows.' };
    }
    const candidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'scripts', 'setupPrerequisites.ps1') : '',
      path.resolve(resolveDesktopImageDir(), '..', '..', 'apps', 'desktop', 'scripts', 'setupPrerequisites.ps1'),
      path.resolve(process.cwd(), 'apps', 'desktop', 'scripts', 'setupPrerequisites.ps1'),
    ].filter(Boolean);
    const scriptPath = candidates.find((p) => fs.existsSync(p));
    if (!scriptPath) {
      return { launched: false, error: 'setupPrerequisites.ps1 was not found in the installation resources.' };
    }

    const sysRoot = process.env.SystemRoot || 'C:\\Windows';
    const psExe = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const esc = (s: string) => s.replace(/'/g, "''");
    // Double-layer UTF-16LE Base64 -EncodedCommand avoids ALL quoting/space bugs
    // with paths like "C:\Users\...\Command Center\..." across Start-Process -Verb RunAs.
    const innerScript = `& '${esc(scriptPath)}'`;
    const innerB64 = Buffer.from(innerScript, 'utf16le').toString('base64');
    const outerScript = [
      "$ErrorActionPreference = 'Stop'",
      `Start-Process -FilePath '${esc(psExe)}' -Verb RunAs -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${innerB64}')`,
    ].join('; ');
    const outerB64 = Buffer.from(outerScript, 'utf16le').toString('base64');

    return new Promise((resolve) => {
      let stderr = '';
      let settled = false;
      const done = (res: { launched: boolean; scriptPath?: string; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      };
      const child = spawn(
        psExe,
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', outerB64],
        { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: false },
      );
      const timer = setTimeout(() => {
        try { child.kill(); } catch {}
        done({ launched: false, scriptPath, error: 'Timed out waiting for the Windows UAC elevation prompt (60s).' });
      }, 60_000);
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', (err) => {
        done({ launched: false, scriptPath, error: `Failed to start PowerShell: ${err.message}` });
      });
      child.on('close', (code) => {
        if (code === 0) {
          done({ launched: true, scriptPath });
        } else {
          const cleanErr = stderr
            .replace(/#< CLIXML[\s\S]*$/m, '')
            .replace(/\s+/g, ' ')
            .trim();
          const cancelled = /canceled by the user|cancelled by the user|1223/i.test(cleanErr);
          done({
            launched: false,
            scriptPath,
            error: cancelled
              ? 'UAC prompt was cancelled. Click again and choose Yes, or use Copy Commands in an Admin PowerShell.'
              : cleanErr || `Elevated setup failed to launch (exit code ${code ?? 'unknown'}). Try Copy Commands in an Admin PowerShell.`,
          });
        }
      });
    });
  }

  getImageBuildStatus(): DesktopImageBuildStatus {
    return { ...this.buildStatus, logs: [...this.buildStatus.logs] };
  }

  async startImageBuild(): Promise<DesktopImageBuildStatus> {
    if (this.buildStatus.running) return this.getImageBuildStatus();
    const settings = this.store.getGlobalSettings().desktopEnvironments;
    const online = await this.transport.ping();
    if (!online) {
      this.buildStatus = {
        running: false,
        imageName: settings.imageName,
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        exitCode: 1,
        error: 'Container engine is offline. Start Podman (recommended) or another configured OCI engine first.',
        logs: ['[build] Aborted: Container engine is offline. Start Podman (recommended) or another configured OCI engine first.'],
      };
      this.eventBus.emitEvent({ type: 'desktop_image_build', data: this.getImageBuildStatus() });
      return this.getImageBuildStatus();
    }
    const contextDir = resolveDesktopImageDir();
    const engineLabel = this.transport.displayName ?? 'OCI';
    this.buildAbort = new AbortController();
    this.buildStatus = {
      running: true,
      imageName: settings.imageName,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      exitCode: null,
      error: null,
      logs: [`[build] Starting ${engineLabel} build -t ${settings.imageName} "${contextDir}"`],
    };
    this.eventBus.emitEvent({ type: 'desktop_image_build', data: this.getImageBuildStatus() });

    void this.transport
      .buildImage({
        contextDir,
        imageName: settings.imageName,
        signal: this.buildAbort.signal,
        onLog: (line) => {
          this.buildStatus.logs.push(line);
          if (this.buildStatus.logs.length > MAX_BUILD_LOGS) {
            this.buildStatus.logs.splice(0, this.buildStatus.logs.length - MAX_BUILD_LOGS);
          }
          this.eventBus.emitEvent({ type: 'desktop_image_build', data: this.getImageBuildStatus() });
        },
      })
      .then((res) => {
        this.buildStatus.running = false;
        this.buildStatus.finishedAt = new Date().toISOString();
        this.buildStatus.exitCode = res.exitCode;
        this.buildStatus.error = res.error ?? null;
        this.buildStatus.logs.push(
          res.exitCode === 0
            ? `[build] Completed successfully (${settings.imageName}).`
            : `[build] Failed (exit=${res.exitCode}): ${res.error ?? 'unknown error'}`,
        );
        this.eventBus.emitEvent({ type: 'desktop_image_build', data: this.getImageBuildStatus() });
      })
      .catch((err) => {
        this.buildStatus.running = false;
        this.buildStatus.finishedAt = new Date().toISOString();
        this.buildStatus.exitCode = 1;
        this.buildStatus.error = err instanceof Error ? err.message : String(err);
        this.eventBus.emitEvent({ type: 'desktop_image_build', data: this.getImageBuildStatus() });
      });

    return this.getImageBuildStatus();
  }

  // -------------------------------------------------------------------------
  // State Queries & On-Demand Wake / Sleep Lifecycle
  // -------------------------------------------------------------------------

  listDesktopStates(): DesktopContainerState[] {
    return this.store
      .listAgents()
      .filter((a) => normalizeAgentEnvironmentConfig(a.environment ?? a.toolPolicy?.environment).mode === 'isolated_desktop')
      .map((a) => this.toState(a, this.ensureMeta(a)));
  }

  getDesktopState(agent: AgentRecord): DesktopContainerState {
    return this.toState(agent, this.ensureMeta(agent));
  }

  public async syncAgentDesktopState(agent: AgentRecord): Promise<DesktopContainerState> {
    const mode = normalizeAgentEnvironmentConfig(agent.environment ?? agent.toolPolicy?.environment).mode;
    if (mode === 'isolated_desktop') {
      this.ensureHomeDirs(agent.id);
      await this.ensureInitialHealthChecked({ maxOfflineStaleMs: 5_000 });
      const m = this.ensureMeta(agent);
      if (m.status === 'engine_offline' || m.status === 'asleep') {
        m.status = this.lastEngineOnline ? 'asleep' : 'engine_offline';
        if (this.lastEngineOnline) {
          m.lastError = null;
        }
      }
      return this.emitState(agent);
    }
    if (this.metas.has(agent.id)) {
      const m = this.metas.get(agent.id)!;
      if (m.status === 'running' || m.status === 'waking') {
        await this.sleepDesktop(agent.id, 'mode_changed_to_native');
      }
      return this.emitState(agent);
    }
    return this.getDesktopState(agent);
  }

  getVncProxyTarget(agentId: string): { url: string; controlMode: 'agent' | 'human_takeover' } | null {
    const m = this.metas.get(agentId);
    if (!m || m.status !== 'running' || !m.vncPort) return null;
    return {
      url: `ws://127.0.0.1:${m.vncPort}/websockify`,
      controlMode: m.controlMode,
    };
  }

  getControlMode(agentId: string): 'agent' | 'human_takeover' {
    return this.metas.get(agentId)?.controlMode ?? 'agent';
  }

  private async readContainerLogTail(containerId: string, tail = 25): Promise<string> {
    if (!this.transport.getContainerLogs) return '';
    try {
      const logs = await this.transport.getContainerLogs(containerId, tail);
      return logs.trim();
    } catch {
      return '';
    }
  }

  private async waitForCdpReady(containerId: string, cdpPort: number, timeoutMs = 15_000): Promise<void> {
    // Only probe real HTTP CDP port when using the real OciHttpEngineClient (mock transports expose Playwright CDP directly).
    if (!this.transport.getContainerLogs) return;
    const url = `http://127.0.0.1:${cdpPort}/json/version`;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const live = await this.transport.inspectContainer(containerId);
      if (!live || !live.state.running) {
        const tail = await this.readContainerLogTail(containerId, 25);
        throw new Error(
          `Isolated desktop container stopped before CDP became ready${tail ? `.\nContainer logs:\n${tail}` : '.'}`,
        );
      }
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(1_000) });
        if (res.ok) return;
      } catch {
        // retry until Chromium finishes booting
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    const tail = await this.readContainerLogTail(containerId, 25);
    throw new Error(
      `Timed out waiting for Chromium CDP on 127.0.0.1:${cdpPort} after ${Math.round(timeoutMs / 1000)}s${tail ? `.\nContainer logs:\n${tail}` : '.'}`,
    );
  }

  private async waitForDesktopReady(
    containerId: string,
    cdpPort: number | null,
    timeoutMs = 18_000,
  ): Promise<void> {
    // Only poll real OCI containers (mock transports do not implement getContainerLogs or Xvnc).
    const supportsLogs = this.transport.hasContainerLogs
      ? this.transport.hasContainerLogs()
      : Boolean(this.transport.getContainerLogs);
    if (!supportsLogs) return;
    const deadline = Date.now() + timeoutMs;

    // Phase A: Wait for X11 :1 AND Openbox window manager (_NET_SUPPORTING_WM_CHECK).
    let wmReady = false;
    while (Date.now() < deadline) {
      const live = await this.transport.inspectContainer(containerId);
      if (!live || !live.state.running) {
        const tail = await this.readContainerLogTail(containerId, 25);
        throw new Error(
          `Isolated desktop container stopped before desktop WM became ready${tail ? `.\nContainer logs:\n${tail}` : '.'}`,
        );
      }
      try {
        const probe = await this.transport.execCommand(containerId, {
          cmd: ['xprop', '-root', '-display', ':1', '_NET_SUPPORTING_WM_CHECK'],
          env: ['DISPLAY=:1'],
          timeoutMs: 2_000,
        });
        if (probe.exitCode === 0 && /window id #/i.test(probe.stdout)) {
          wmReady = true;
          break;
        }
      } catch {
        // retry until Xvnc + Openbox finish initializing
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!wmReady) {
      const tail = await this.readContainerLogTail(containerId, 25);
      throw new Error(
        `Timed out waiting for X11 display :1 and Openbox WM after ${Math.round(timeoutMs / 1000)}s${tail ? `.\nContainer logs:\n${tail}` : '.'}`,
      );
    }

    // Phase B: Best-effort wait for Chromium CDP so the initial window has painted before cold-boot screenshot.
    if (cdpPort) {
      const url = `http://127.0.0.1:${cdpPort}/json/version`;
      while (Date.now() < deadline) {
        const live = await this.transport.inspectContainer(containerId);
        if (!live || !live.state.running) {
          const tail = await this.readContainerLogTail(containerId, 25);
          throw new Error(
            `Isolated desktop container stopped while waiting for Chromium paint${tail ? `.\nContainer logs:\n${tail}` : '.'}`,
          );
        }
        try {
          const res = await fetch(url, { signal: AbortSignal.timeout(1_000) });
          if (res.ok) break;
        } catch {
          // retry until Chromium binds CDP
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    }

    // Short settle for initial framebuffer paint (prevents solid black cold-boot scrot captures).
    await new Promise((r) => setTimeout(r, 300));
  }

  async ensureCdpEndpoint(agent: AgentRecord): Promise<string> {
    const state = await this.wakeDesktop(agent);
    if (!state.cdpPort || !state.containerId) {
      throw new Error(`Desktop container for ${agent.name} has no loopback CDP port exposed.`);
    }
    await this.waitForCdpReady(state.containerId, state.cdpPort, 15_000);
    this.touch(agent.id);
    return `http://127.0.0.1:${state.cdpPort}`;
  }

  private async enforceConcurrentCap(targetAgentId: string, maxConcurrent: number): Promise<void> {
    const running = Array.from(this.metas.values()).filter(
      (m) => m.agentId !== targetAgentId && (m.status === 'running' || m.status === 'waking'),
    );
    if (running.length < maxConcurrent) return;

    // Auto-sleep oldest idle unwatched container first
    const candidates = running
      .filter((m) => {
        const term = this.terminalSessions.get(m.agentId);
        return (
          m.status === 'running' &&
          m.watchers.size === 0 &&
          m.vncWatchers === 0 &&
          m.controlMode === 'agent' &&
          !term?.runningCommand
        );
      })
      .sort((a, b) => (a.lastActiveAt ?? 0) - (b.lastActiveAt ?? 0));

    while (running.length >= maxConcurrent && candidates.length > 0) {
      const oldest = candidates.shift()!;
      await this.sleepDesktop(oldest.agentId, 'concurrency_cap');
      const idx = running.findIndex((r) => r.agentId === oldest.agentId);
      if (idx >= 0) running.splice(idx, 1);
    }

    if (running.length >= maxConcurrent) {
      throw new Error(
        `Maximum concurrent isolated desktops reached (${maxConcurrent}). Sleep an idle desktop or increase Max Concurrent Desktops in Global Settings > Environments.`,
      );
    }
  }

  async wakeDesktop(
    agent: AgentRecord,
    opts?: { autoStartEngine?: boolean; signal?: AbortSignal },
  ): Promise<DesktopContainerState> {
    const existingWake = this.wakePromises.get(agent.id);
    if (existingWake) return existingWake;

    const task = this.doWakeDesktop(agent, opts).finally(() => {
      this.wakePromises.delete(agent.id);
    });
    this.wakePromises.set(agent.id, task);
    return task;
  }

  private async doWakeDesktop(
    agent: AgentRecord,
    opts?: { autoStartEngine?: boolean; signal?: AbortSignal },
  ): Promise<DesktopContainerState> {
    const m = this.ensureMeta(agent);
    const { cfg, settings, memoryLimitMb, cpuCores } = this.getEffectiveLimits(agent);
    if (cfg.mode !== 'isolated_desktop') {
      throw new Error(`Agent "${agent.name}" is configured for native mode, not isolated_desktop.`);
    }

    if (m.status === 'running' && m.containerId && m.cdpPort && m.vncPort) {
      // Pre-flight verify live container state & image freshness ON THE PINNED ENGINE
      // so a different OCI engine coming online mid-session never breaks or orphans this container.
      const pinned = this.getPinnedTransport(m);
      const live = await pinned.inspectContainer(m.containerId);
      const settingsCheck = this.store.getGlobalSettings().desktopEnvironments;
      const latestImg = await pinned.inspectImage(settingsCheck.imageName);
      const imageMatches = !latestImg || !live?.imageId || live.imageId === latestImg.id;
      if (live?.state.running && imageMatches) {
        this.touch(agent.id);
        return this.toState(agent, m);
      }
      // Container crashed, stopped externally, or base image was rebuilt — reset and recreate/restart cleanly
      m.status = 'asleep';
      m.vncPort = null;
      m.cdpPort = null;
    }

    let online = await this.transport.ping();
    this.lastEngineOnline = online;
    this.engineHealthChecked = true;
    this.lastEngineCheckAt = Date.now();
    if (!online) {
      if (opts?.autoStartEngine === true) {
        const target = this.transport.resolveTargetEngine
          ? await this.transport.resolveTargetEngine()
          : null;
        const canTryAutoStart = target
          ? target.installed && target.canAutoStart
          : Boolean(
              this.transport.startEngine &&
                (!this.transport.isInstalled || (await this.transport.isInstalled())),
            );
        if (canTryAutoStart) {
          m.status = 'waking';
          m.lastError = null;
          this.emitState(agent);
          const startRes = await this.ensureEngineStarted({
            agentId: agent.id,
            waitForReady: true,
            timeoutMs: 60_000,
            signal: opts.signal,
          });
          if (!startRes.ok || !startRes.ready) {
            m.status = 'engine_offline';
            m.lastError = startRes.message;
            this.emitState(agent);
            throw new Error(startRes.message);
          }
          online = true;
          this.lastEngineOnline = true;
          this.engineHealthChecked = true;
          this.lastEngineCheckAt = Date.now();
        }
      }
      if (!online) {
        const offline = await this.describeOfflineEngine();
        m.status = 'engine_offline';
        m.lastError = offline.message;
        this.emitState(agent);
        throw new Error(m.lastError);
      }
    }

    const activeKind = this.transport.engineKind ?? null;
    const img = await this.transport.inspectImage(settings.imageName);
    if (!img) {
      m.status = 'error';
      const engName = this.transport.displayName ?? 'your container engine';
      m.lastError = `Desktop image "${settings.imageName}" is not built in ${engName} yet. Open Global Settings > Environments and click Build / Update Desktop Image.`;
      this.emitState(agent);
      throw new Error(m.lastError);
    }

    // If switching from an older engine that still had a container, clean it up so it is never orphaned.
    if (m.engineKind && activeKind && m.engineKind !== activeKind && m.containerId) {
      const oldTransport = this.transport.getTransportForKind?.(m.engineKind);
      if (oldTransport) {
        try {
          await oldTransport.stopContainer(m.containerId, 5);
        } catch {
          // ignore if old engine offline
        }
        try {
          await oldTransport.removeContainer(m.containerId, true);
        } catch {
          // ignore
        }
      }
      m.containerId = null;
      m.engineKind = null;
    }

    await this.enforceConcurrentCap(agent.id, settings.maxConcurrentDesktops);

    m.status = 'waking';
    m.lastError = null;
    this.emitState(agent);

    try {
      const homeHostDir = this.ensureHomeDirs(agent.id);
      // STRICT isolation: mount ONLY this agent's desktop-home/ and optionally Shared/ (zero host drives, zero Vault files!)
      const binds: string[] = [`${homeHostDir}:/home/agent:rw`];
      if (cfg.mountSharedFolder === 'read-only') {
        binds.push(`${this.sharedDir}:/home/agent/Shared:ro`);
      } else if (cfg.mountSharedFolder === 'read-write') {
        binds.push(`${this.sharedDir}:/home/agent/Shared:rw`);
      }

      // Check existing container (recreate if mountSharedFolder or base image changed)
      let inspected = await this.transport.inspectContainer(m.containerName);
      if (inspected) {
        const expectedShared =
          cfg.mountSharedFolder === 'none'
            ? null
            : { dest: '/home/agent/Shared', rw: cfg.mountSharedFolder === 'read-write' };
        const actualShared = inspected.mounts.find((mt) => mt.destination === '/home/agent/Shared') ?? null;
        const sharedMismatch =
          (expectedShared === null && actualShared !== null) ||
          (expectedShared !== null &&
            (!actualShared || actualShared.rw !== expectedShared.rw));
        const imageMismatch = Boolean(inspected.imageId && img.id && inspected.imageId !== img.id);
        const failedExited =
          !inspected.state.running &&
          inspected.state.exitCode !== null &&
          inspected.state.exitCode !== 0;
        let usernsMismatch = false;
        if (activeKind === 'oci-podman' && !inspected.state.running) {
          const caps = await this.transport.getCgroupCapabilities?.().catch(() => null);
          const actualUserns = inspected.hostConfig.usernsMode || '';
          const hasKeepId =
            actualUserns === 'private' ||
            actualUserns.startsWith('keep-id') ||
            inspected.labels?.['cc.userns'] === 'keep-id:uid=1000,gid=1000';
          if (caps?.rootless === true && !hasKeepId) {
            usernsMismatch = true;
          }
        }
        if (sharedMismatch || imageMismatch || failedExited || usernsMismatch) {
          await this.transport.removeContainer(inspected.id, true);
          inspected = null;
        }
      }

      const baseCreateOpts = {
        name: m.containerName,
        image: settings.imageName,
        labels: {
          'cc.managed': 'true',
          'cc.agentId': agent.id,
          'cc.agentSlug': agent.slug,
          ...(activeKind === 'oci-podman' ? { 'cc.userns': 'keep-id:uid=1000,gid=1000' } : {}),
        },
        binds,
        // NEVER pass host env vars or Vault secrets into container!
        env: [
          `CC_AGENT_ID=${agent.id}`,
          `CC_AGENT_SLUG=${agent.slug}`,
        ],
        memoryBytes: memoryLimitMb * 1024 * 1024,
        nanoCpus: Math.round(cpuCores * 1_000_000_000),
        pidsLimit: settings.pidsLimit,
        screenWidth: settings.screenWidth,
        screenHeight: settings.screenHeight,
      };

      let containerId = inspected?.id ?? null;
      if (!containerId) {
        const created = await this.transport.createContainer(baseCreateOpts);
        containerId = created.id;
      }

      try {
        await this.transport.startContainer(containerId);
      } catch (startErr) {
        const startMsg = startErr instanceof Error ? startErr.message : String(startErr);
        if (!CGROUP_LIMIT_ERROR_RE.test(startMsg)) {
          throw startErr;
        }
        await this.transport.removeContainer(containerId, true).catch(() => {});
        const recreated = await this.transport.createContainer({
          ...baseCreateOpts,
          omitCgroupLimits: { memory: true, cpu: true, pids: true },
        });
        containerId = recreated.id;
        await this.transport.startContainer(containerId);
        this.recordActivity({
          agentId: agent.id,
          category: 'terminal',
          title: 'Cgroup v2 limits omitted (rootless WSL2 Podman)',
          detail:
            'Cgroup controllers are not delegated by this container runtime; started cleanly without memory/CPU/PID cgroup limits while preserving CapDrop=ALL, no-new-privileges, isolated mounts, and zero host secrets.',
          status: 'warning',
        });
      }
      const runningInfo = await this.transport.inspectContainer(containerId);
      if (!runningInfo || !runningInfo.state.running) {
        const tail = await this.readContainerLogTail(containerId, 25);
        throw new Error(
          `Container started but exited unexpectedly (exitCode=${runningInfo?.state.exitCode ?? 'unknown'})${tail ? `.\nContainer logs:\n${tail}` : '.'}`,
        );
      }

      const vncPortRaw = runningInfo.ports['6901/tcp']?.[0]?.hostPort;
      const cdpPortRaw = runningInfo.ports['9222/tcp']?.[0]?.hostPort;

      // Wait for X11 :1 + Openbox WM + Chromium CDP paint so cold-boot desktop_screenshot never captures a black frame.
      await this.waitForDesktopReady(containerId, cdpPortRaw ? Number(cdpPortRaw) : null, 18_000);

      m.containerId = containerId;
      m.engineKind = activeKind;
      m.vncPort = vncPortRaw ? Number(vncPortRaw) : null;
      m.cdpPort = cdpPortRaw ? Number(cdpPortRaw) : null;
      m.status = 'running';
      m.startedAt = runningInfo.state.startedAt ?? new Date().toISOString();
      m.lastActiveAt = Date.now();
      m.lastError = null;
      this.recordActivity({
        agentId: agent.id,
        category: 'terminal',
        title: 'Isolated desktop woken',
        detail: `${m.containerName} (RAM ${memoryLimitMb}MB, ${cpuCores} CPU)`,
        status: 'ok',
      });
      if (m.watchers.size > 0) this.ensureFrameLoop(agent);
      return this.emitState(agent);
    } catch (err) {
      m.status = 'error';
      m.lastError = err instanceof Error ? err.message : String(err);
      this.emitState(agent);
      throw err;
    }
  }

  async sleepDesktop(agentId: string, reason = 'manual'): Promise<DesktopContainerState | null> {
    const agent = this.store.getAgent(agentId);
    const m = this.metas.get(agentId);
    if (!m) return agent ? this.getDesktopState(agent) : null;

    this.stopFrameLoop(m);
    if (m.status === 'asleep' || m.status === 'engine_offline') {
      return agent ? this.toState(agent, m) : null;
    }

    m.status = 'stopping';
    if (agent) this.emitState(agent);

    // Flush/disconnect host CDP bridge before stopping container so cookies flush cleanly (bounded timeout)
    if (this.beforeSleepHook) {
      try {
        await Promise.race([
          this.beforeSleepHook(agentId),
          new Promise<void>((r) => setTimeout(r, 3000)),
        ]);
      } catch {
        // ignore disconnect failure
      }
    }
    this.killRunningCommand(agentId);

    try {
      if (m.containerId) {
        await this.getPinnedTransport(m).stopContainer(m.containerId, 8);
      }
    } catch {
      // ignore if already stopped
    }

    m.status = this.lastEngineOnline ? 'asleep' : 'engine_offline';
    m.vncPort = null;
    m.cdpPort = null;
    m.controlMode = 'agent';
    m.takeoverRequested = false;
    m.takeoverReason = null;
    this.abortTakeoverWaiter(agentId);
    if (agent) {
      this.recordActivity({
        agentId,
        category: 'terminal',
        title: 'Isolated desktop asleep',
        detail: `reason=${reason} (home folder preserved)`,
        status: 'info',
      });
      return this.emitState(agent);
    }
    return null;
  }

  async stopAllDesktops(reason = 'stop_all'): Promise<number> {
    let count = 0;
    for (const m of Array.from(this.metas.values())) {
      if (m.status === 'running' || m.status === 'waking' || m.containerId) {
        await this.sleepDesktop(m.agentId, reason);
        count += 1;
      }
    }
    return count;
  }

  async removeAgentDesktop(agentId: string, opts?: { removeHomeDir?: boolean }): Promise<void> {
    await this.sleepDesktop(agentId, 'agent_deleted');
    const m = this.metas.get(agentId);
    if (m?.containerId) {
      try {
        await this.getPinnedTransport(m).removeContainer(m.containerId, true);
      } catch {
        // ignore
      }
      m.engineKind = null;
    }
    this.metas.delete(agentId);
    this.terminalSessions.delete(agentId);
    this.activityByAgent.delete(agentId);
    if (opts?.removeHomeDir) {
      const safeId = agentId.replace(/[^a-zA-Z0-9._-]/g, '_');
      if (safeId && safeId !== '.' && safeId !== '..') {
        const agentsRoot = fs.existsSync(this.agentsDir)
          ? fs.realpathSync(this.agentsDir)
          : path.resolve(this.agentsDir);
        const agentRoot = path.resolve(agentsRoot, safeId);
        if (agentRoot.startsWith(agentsRoot + path.sep)) {
          try {
            if (fs.existsSync(agentRoot)) {
              const realAgentRoot = fs.realpathSync(agentRoot);
              if (realAgentRoot.startsWith(agentsRoot + path.sep)) {
                fs.rmSync(realAgentRoot, { recursive: true, force: true });
              }
            }
          } catch {
            // ignore locked files
          }
        }
      }
    }
  }

  private startIdleLoop(): void {
    this.idleTimer = setInterval(() => {
      const now = Date.now();
      for (const m of Array.from(this.metas.values())) {
        if (m.status !== 'running') continue;
        if (m.watchers.size > 0 || m.vncWatchers > 0 || m.controlMode === 'human_takeover') continue;
        const term = this.terminalSessions.get(m.agentId);
        if (term?.runningCommand) continue;
        const agent = this.store.getAgent(m.agentId);
        if (!agent) continue;
        const { idleTimeoutMinutes } = this.getEffectiveLimits(agent);
        const lastActive = m.lastActiveAt ?? now;
        if (now - lastActive >= idleTimeoutMinutes * 60_000) {
          void this.sleepDesktop(m.agentId, 'idle_timeout');
        }
      }
    }, IDLE_CHECK_INTERVAL_MS);
    this.idleTimer.unref?.();
  }

  // -------------------------------------------------------------------------
  // Watch / Take Over Gate & Live Frame Watchers
  // -------------------------------------------------------------------------

  private captureAndBroadcastFrame(agent: AgentRecord): void {
    const m = this.ensureMeta(agent);
    if (m.watchers.size === 0 || m.vncWatchers > 0 || m.status !== 'running' || !m.containerId || m.capturingFrame) return;
    const pinned = this.getPinnedTransport(m);
    if (!pinned.captureScreenshot) return;
    m.capturingFrame = true;
    void pinned
      .captureScreenshot(m.containerId)
      .then((buf) => {
        const payload = JSON.stringify({
          type: 'frame',
          mime: 'image/png',
          data: buf.toString('base64'),
          timestamp: Date.now(),
        });
        for (const ws of m.watchers) {
          if (ws.readyState === 1) {
            try {
              ws.send(payload);
            } catch {
              // ignore
            }
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        m.capturingFrame = false;
      });
  }

  private scheduleImmediateFrame(agent: AgentRecord, delayMs = 80): void {
    const m = this.ensureMeta(agent);
    if (m.watchers.size === 0 || m.status !== 'running') return;
    if (m.immediateFrameTimer) return;
    m.immediateFrameTimer = setTimeout(() => {
      m.immediateFrameTimer = null;
      this.captureAndBroadcastFrame(agent);
    }, delayMs);
    m.immediateFrameTimer.unref?.();
  }

  private ensureFrameLoop(agent: AgentRecord): void {
    const m = this.ensureMeta(agent);
    if (m.frameTimer || m.watchers.size === 0 || m.vncWatchers > 0 || m.status !== 'running' || !m.containerId) return;
    if (!this.transport.captureScreenshot) return;
    const fps = Math.max(1, Math.min(10, this.store.getGlobalSettings().desktopEnvironments.vncMaxFps));
    const intervalMs = Math.max(150, Math.round(1000 / Math.min(fps, 5)));
    m.frameTimer = setInterval(() => {
      this.captureAndBroadcastFrame(agent);
    }, intervalMs);
    m.frameTimer.unref?.();
  }

  private stopFrameLoop(m: DesktopMeta): void {
    if (m.frameTimer) {
      clearInterval(m.frameTimer);
      m.frameTimer = null;
    }
    if (m.immediateFrameTimer) {
      clearTimeout(m.immediateFrameTimer);
      m.immediateFrameTimer = null;
    }
  }

  attachVncWatcher(agentId: string): () => void {
    const agent = this.store.getAgent(agentId);
    const m = this.metas.get(agentId) ?? (agent ? this.ensureMeta(agent) : null);
    if (!m) return () => {};
    m.vncWatchers += 1;
    this.touch(agentId);
    // Pause redundant PNG scrot polling while live RFB/VNC streaming is active.
    this.stopFrameLoop(m);
    let detached = false;
    return () => {
      if (detached) return;
      detached = true;
      m.vncWatchers = Math.max(0, m.vncWatchers - 1);
      if (m.vncWatchers === 0 && m.watchers.size > 0 && m.status === 'running') {
        const freshAgent = this.store.getAgent(agentId);
        if (freshAgent) this.ensureFrameLoop(freshAgent);
      }
    };
  }

  attachDesktopWatcher(agent: AgentRecord, ws: DesktopWatcherSocket): () => void {
    const m = this.ensureMeta(agent);
    m.watchers.add(ws);
    this.touch(agent.id);
    if (m.status === 'running') {
      this.ensureFrameLoop(agent);
    }
    this.emitState(agent);
    return () => {
      m.watchers.delete(ws);
      if (m.watchers.size === 0) {
        this.stopFrameLoop(m);
      }
      this.emitState(agent);
    };
  }

  async takeOverDesktop(agent: AgentRecord, reason?: string): Promise<DesktopContainerState> {
    const m = this.ensureMeta(agent);
    m.controlMode = 'human_takeover';
    m.takeoverRequested = false;
    m.takeoverReason = reason ?? null;
    this.touch(agent.id);
    this.recordActivity({
      agentId: agent.id,
      category: 'browser',
      title: 'Operator took over desktop',
      detail: reason ?? 'Manual control active',
      status: 'info',
    });
    return this.emitState(agent);
  }

  async handBackDesktop(agent: AgentRecord): Promise<DesktopContainerState> {
    const m = this.ensureMeta(agent);
    m.controlMode = 'agent';
    m.takeoverRequested = false;
    m.takeoverReason = null;
    this.touch(agent.id);

    const waiter = this.takeoverWaiters.get(agent.id);
    if (waiter) {
      this.takeoverWaiters.delete(agent.id);
      waiter.cleanup();
      waiter.resolve({ status: 'handed_back' });
    }

    const ctrlSet = this.controlWaiters.get(agent.id);
    if (ctrlSet) {
      this.controlWaiters.delete(agent.id);
      for (const w of ctrlSet) {
        w.cleanup();
        w.resolve();
      }
    }

    this.recordActivity({
      agentId: agent.id,
      category: 'browser',
      title: 'Desktop handed back to agent',
      detail: 'Agent control resumed',
      status: 'ok',
    });
    return this.emitState(agent);
  }

  async waitForAgentControl(agent: AgentRecord, signal?: AbortSignal): Promise<void> {
    const m = this.ensureMeta(agent);
    if (m.controlMode === 'agent') return;
    await new Promise<void>((resolve, reject) => {
      const set = this.controlWaiters.get(agent.id) ?? new Set<ControlWaiter>();
      this.controlWaiters.set(agent.id, set);
      const onAbort = () => {
        w.cleanup();
        reject(new Error('Desktop action aborted while awaiting hand-back.'));
      };
      const w: ControlWaiter = {
        resolve,
        reject,
        cleanup: () => {
          set.delete(w);
          signal?.removeEventListener('abort', onAbort);
        },
      };
      set.add(w);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  async requestTakeoverAndWait(
    agent: AgentRecord,
    params: { channelId?: string; reason: string; waitForHandBack: boolean; signal?: AbortSignal },
  ): Promise<{ ok: boolean; status: 'waiting' | 'handed_back' | 'cancelled' }> {
    const m = this.ensureMeta(agent);
    m.takeoverRequested = true;
    m.takeoverReason = params.reason;
    m.controlMode = 'human_takeover';
    this.emitState(agent);

    const chId = params.channelId ?? agent.dmChannelId;
    if (chId) {
      const msg = this.store.createMessage({
        channelId: chId,
        senderType: 'system',
        contentMd: `**Desktop Take Over Needed (${agent.name}):** ${params.reason}\n\nOpen the **Desktop** tab, complete the action, and click **Hand Back** to resume.`,
        metadata: {
          cardType: 'desktop_takeover',
          agentId: agent.id,
          reason: params.reason,
        },
      });
      this.eventBus.emitEvent({ type: 'message_created', data: msg });
    }

    this.eventBus.emitEvent({
      type: 'notification',
      data: {
        id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
        level: 'warning',
        title: `Desktop Take Over Needed — ${agent.name}`,
        body: params.reason,
        agentId: agent.id,
        channelId: chId ?? undefined,
        createdAt: new Date().toISOString(),
      },
    });
    this.eventBus.emitEvent({
      type: 'desktop_takeover_requested',
      data: { agentId: agent.id, agentName: agent.name, reason: params.reason, channelId: chId ?? null },
    });

    if (!params.waitForHandBack) {
      return { ok: true, status: 'waiting' };
    }

    this.abortTakeoverWaiter(agent.id);
    const result = await new Promise<{ status: 'handed_back' | 'cancelled' }>((resolve) => {
      const onAbort = () => {
        this.takeoverWaiters.delete(agent.id);
        cleanup();
        resolve({ status: 'cancelled' });
      };
      const cleanup = () => {
        params.signal?.removeEventListener('abort', onAbort);
      };
      this.takeoverWaiters.set(agent.id, {
        agentId: agent.id,
        channelId: chId ?? null,
        reason: params.reason,
        resolve,
        cleanup,
      });
      params.signal?.addEventListener('abort', onAbort, { once: true });
    });

    return { ok: result.status === 'handed_back', status: result.status };
  }

  private abortTakeoverWaiter(agentId: string): void {
    const waiter = this.takeoverWaiters.get(agentId);
    if (waiter) {
      this.takeoverWaiters.delete(agentId);
      waiter.cleanup();
      waiter.resolve({ status: 'cancelled' });
    }
    const ctrlSet = this.controlWaiters.get(agentId);
    if (ctrlSet) {
      this.controlWaiters.delete(agentId);
      for (const w of ctrlSet) {
        w.cleanup();
        w.reject(new Error('Desktop takeover cancelled.'));
      }
    }
  }

  abortAllTakeovers(): void {
    for (const agentId of Array.from(this.takeoverWaiters.keys())) {
      this.abortTakeoverWaiter(agentId);
    }
    for (const agentId of Array.from(this.controlWaiters.keys())) {
      this.abortTakeoverWaiter(agentId);
    }
  }

  private enqueueInput<T>(agentId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.inputQueues.get(agentId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.inputQueues.set(agentId, tail);
    void tail.finally(() => {
      if (this.inputQueues.get(agentId) === tail) {
        this.inputQueues.delete(agentId);
      }
    });
    return next;
  }

  private checkXdoResult(res: OciExecResult): { forwarded: boolean; reason?: string } {
    if (res.exitCode !== 0 && res.exitCode !== null) {
      const detail = (res.stderr || res.stdout || '').trim();
      return {
        forwarded: false,
        reason: detail || `xdotool exited with code ${res.exitCode}`,
      };
    }
    return { forwarded: true };
  }

  // Forward human input from WS /ws/desktop/:agentId or REST fallback ONLY when controlMode === 'human_takeover'
  async forwardHumanInput(
    agent: AgentRecord,
    msg: Record<string, unknown>,
  ): Promise<{ forwarded: boolean; reason?: string }> {
    const m = this.ensureMeta(agent);
    if (m.controlMode !== 'human_takeover') {
      return { forwarded: false, reason: 'Watch mode is view-only. Click Take Over to send input.' };
    }
    if (m.status !== 'running' || !m.containerId) {
      return { forwarded: false, reason: 'Desktop container is not running.' };
    }
    this.touch(agent.id);
    const containerId = m.containerId;
    const type = String(msg.type ?? '');

    if (type === 'mouse') {
      const x = Math.round(Number(msg.x ?? 0));
      const y = Math.round(Number(msg.y ?? 0));
      const eventType = String(msg.eventType ?? 'click');
      const buttonNum = msg.button === 'right' ? '3' : msg.button === 'middle' ? '2' : '1';

      if (eventType === 'mouseMoved') {
        const hadPending = this.pendingMouseMove.has(agent.id);
        this.pendingMouseMove.set(agent.id, { x, y });
        if (hadPending) {
          return { forwarded: true };
        }
        return this.enqueueInput(agent.id, async () => {
          const latest = this.pendingMouseMove.get(agent.id);
          this.pendingMouseMove.delete(agent.id);
          if (!latest || m.controlMode !== 'human_takeover' || m.status !== 'running' || !m.containerId) {
            return { forwarded: false, reason: 'Desktop input skipped.' };
          }
          const res = await this.transport.execCommand(m.containerId, {
            cmd: ['xdotool', 'mousemove', String(latest.x), String(latest.y)],
            env: ['DISPLAY=:1'],
            timeoutMs: 3_000,
          });
          return this.checkXdoResult(res);
        });
      }

      return this.enqueueInput(agent.id, async () => {
        this.pendingMouseMove.delete(agent.id);
        if (m.controlMode !== 'human_takeover' || m.status !== 'running' || !m.containerId) {
          return { forwarded: false, reason: 'Desktop container is not accepting input.' };
        }
        let cmd: string[];
        if (eventType === 'mousePressed') {
          cmd = ['xdotool', 'mousemove', '--sync', String(x), String(y), 'mousedown', buttonNum];
        } else if (eventType === 'mouseReleased') {
          cmd = ['xdotool', 'mousemove', '--sync', String(x), String(y), 'mouseup', buttonNum];
        } else if (eventType === 'dblclick') {
          cmd = ['xdotool', 'mousemove', '--sync', String(x), String(y), 'click', '--repeat', '2', buttonNum];
        } else {
          cmd = ['xdotool', 'mousemove', '--sync', String(x), String(y), 'click', buttonNum];
        }
        const res = await this.transport.execCommand(containerId, {
          cmd,
          env: ['DISPLAY=:1'],
          timeoutMs: 5_000,
        });
        const checked = this.checkXdoResult(res);
        if (checked.forwarded && (eventType === 'click' || eventType === 'dblclick' || eventType === 'mousePressed' || eventType === 'mouseReleased')) {
          if (eventType !== 'mouseReleased') {
            this.emitDesktopStep(agent.id, { action: 'click', url: 'desktop://', label: `Desktop ${eventType} (${x}, ${y})` });
          }
          this.scheduleImmediateFrame(agent);
        }
        return checked;
      });
    }

    if (type === 'wheel') {
      const dx = Number(msg.deltaX ?? 0);
      const dy = Number(msg.deltaY ?? 0);
      const hasCoords = typeof msg.x === 'number' && typeof msg.y === 'number';
      const x = hasCoords ? Math.round(msg.x as number) : null;
      const y = hasCoords ? Math.round(msg.y as number) : null;
      const isHoriz = Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 0;
      const btn = isHoriz ? (dx < 0 ? '6' : '7') : (dy < 0 ? '4' : '5');
      const mag = isHoriz ? Math.abs(dx) : Math.abs(dy);
      const ticks = Math.max(1, Math.min(8, Math.round(mag / 40) || 1));

      return this.enqueueInput(agent.id, async () => {
        if (m.controlMode !== 'human_takeover' || m.status !== 'running' || !m.containerId) {
          return { forwarded: false, reason: 'Desktop container is not accepting input.' };
        }
        const cmd =
          x !== null && y !== null
            ? ['xdotool', 'mousemove', '--sync', String(x), String(y), 'click', '--repeat', String(ticks), btn]
            : ['xdotool', 'click', '--repeat', String(ticks), btn];
        const res = await this.transport.execCommand(containerId, {
          cmd,
          env: ['DISPLAY=:1'],
          timeoutMs: 4_000,
        });
        const checked = this.checkXdoResult(res);
        if (checked.forwarded) this.scheduleImmediateFrame(agent);
        return checked;
      });
    }

    if (type === 'key') {
      const normalizedKey = normalizeXdoKey(String(msg.key ?? ''));
      if (!normalizedKey) {
        return { forwarded: true };
      }
      return this.enqueueInput(agent.id, async () => {
        if (m.controlMode !== 'human_takeover' || m.status !== 'running' || !m.containerId) {
          return { forwarded: false, reason: 'Desktop container is not accepting input.' };
        }
        const res = await this.transport.execCommand(containerId, {
          cmd: ['xdotool', 'key', '--clearmodifiers', normalizedKey],
          env: ['DISPLAY=:1'],
          timeoutMs: 4_000,
        });
        const checked = this.checkXdoResult(res);
        if (checked.forwarded) {
          this.emitDesktopStep(agent.id, { action: 'press', url: 'desktop://', value: normalizedKey, label: `Key ${normalizedKey}` });
          this.scheduleImmediateFrame(agent);
        }
        return checked;
      });
    }

    if (type === 'insert_text') {
      const text = String(msg.text ?? '');
      if (!text) return { forwarded: true };
      return this.enqueueInput(agent.id, async () => {
        if (m.controlMode !== 'human_takeover' || m.status !== 'running' || !m.containerId) {
          return { forwarded: false, reason: 'Desktop container is not accepting input.' };
        }
        const res = await this.transport.execCommand(containerId, {
          cmd: ['xdotool', 'type', '--clearmodifiers', '--delay', '8', '--', text],
          env: ['DISPLAY=:1'],
          timeoutMs: 8_000,
        });
        const checked = this.checkXdoResult(res);
        if (checked.forwarded) {
          this.emitDesktopStep(agent.id, { action: 'fill', url: 'desktop://', value: text.slice(0, 120), label: 'Desktop text input' });
          this.scheduleImmediateFrame(agent);
        }
        return checked;
      });
    }

    if (type === 'clipboard') {
      const text = String(msg.text ?? '');
      return this.enqueueInput(agent.id, async () => {
        if (m.controlMode !== 'human_takeover' || m.status !== 'running' || !m.containerId) {
          return { forwarded: false, reason: 'Desktop container is not accepting input.' };
        }
        const res = await this.transport.execCommand(containerId, {
          cmd: ['/bin/sh', '-c', 'printf %s "$1" | DISPLAY=:1 xclip -selection clipboard', '_', text],
          env: ['DISPLAY=:1'],
          timeoutMs: 4_000,
        });
        return this.checkXdoResult(res);
      });
    }

    return { forwarded: false, reason: `Unknown input type: ${type}` };
  }

  // -------------------------------------------------------------------------
  // Hybrid Agent Desktop Automation Tools (argv-only, no shell injection)
  // -------------------------------------------------------------------------

  async desktopScreenshot(agent: AgentRecord): Promise<Buffer> {
    const state = await this.wakeDesktop(agent);
    if (!state.containerId) throw new Error('Container unavailable');
    this.touch(agent.id);
    const pinned = this.getPinnedTransportForAgent(agent.id);
    if (!pinned.captureScreenshot) {
      throw new Error('Screenshot capture unsupported by current container engine transport.');
    }
    return pinned.captureScreenshot(state.containerId);
  }

  async resizeDesktopViewport(
    agent: AgentRecord,
    width: number,
    height: number,
  ): Promise<{ ok: boolean; width: number; height: number; detail?: string }> {
    const clampEven = (val: number, min: number, max: number) => {
      const clamped = Math.max(min, Math.min(max, Math.round(val)));
      return Math.max(min, Math.floor(clamped / 4) * 4);
    };
    const safeW = clampEven(Number.isFinite(width) ? width : 1280, 800, 2560);
    const safeH = clampEven(Number.isFinite(height) ? height : 800, 500, 1600);
    const m = this.ensureMeta(agent);
    if (m.status !== 'running' || !m.containerId) {
      return { ok: false, width: safeW, height: safeH, detail: 'Desktop container is not running.' };
    }
    this.touch(agent.id);
    const pinned = this.getPinnedTransportForAgent(agent.id);
    const res = await pinned.execCommand(m.containerId, {
      cmd: ['/bin/sh', '-c', `xrandr --fb ${safeW}x${safeH} 2>&1 || true`],
      env: ['DISPLAY=:1'],
      timeoutMs: 6_000,
    });
    if (res.exitCode !== 0) {
      return { ok: false, width: safeW, height: safeH, detail: (res.stderr || res.stdout || 'xrandr failed').trim() };
    }
    this.scheduleImmediateFrame(agent);
    return { ok: true, width: safeW, height: safeH, detail: res.stdout.trim() || undefined };
  }

  async desktopOpenFile(agent: AgentRecord, relPath: string): Promise<{ ok: boolean; containerPath: string }> {
    const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized || normalized.includes('..') || /^[a-zA-Z]:/.test(normalized)) {
      throw new SandboxViolationError(`Invalid desktop file path: ${relPath}`);
    }

    // Verify existence inside the agent's allowed host mount before waking/launching.
    if (normalized === 'Shared' || normalized.startsWith('Shared/')) {
      const { cfg } = this.getEffectiveLimits(agent);
      if (cfg.mountSharedFolder === 'none') {
        throw new Error(`File not found: ${normalized}`);
      }
      const sharedRoot = path.resolve(this.sharedDir);
      const sub = normalized.slice('Shared'.length).replace(/^\/+/, '');
      const resolved = path.resolve(sharedRoot, sub);
      if (resolved !== sharedRoot && !resolved.startsWith(sharedRoot + path.sep)) {
        throw new SandboxViolationError(`Invalid desktop file path: ${relPath}`);
      }
      if (!fs.existsSync(resolved)) {
        throw new Error(`File not found: ${normalized}`);
      }
    } else {
      const homeRoot = path.resolve(this.getHomeHostDir(agent.id));
      const resolved = path.resolve(homeRoot, normalized);
      if (resolved !== homeRoot && !resolved.startsWith(homeRoot + path.sep)) {
        throw new SandboxViolationError(`Invalid desktop file path: ${relPath}`);
      }
      if (!fs.existsSync(resolved)) {
        throw new Error(`File not found: ${normalized}`);
      }
    }

    const state = await this.wakeDesktop(agent);
    if (!state.containerId) throw new Error('Container unavailable');
    const containerPath = `/home/agent/${normalized}`;
    const ext = path.extname(normalized).toLowerCase();
    const TEXT_EXTS = new Set([
      '.txt', '.md', '.markdown', '.log', '.json', '.yaml', '.yml', '.toml', '.ini', '.conf',
      '.cfg', '.csv', '.js', '.ts', '.tsx', '.jsx', '.py', '.sh', '.css', '.html', '.xml',
    ]);
    const OFFICE_EXTS = new Set([
      '.odt', '.ods', '.odp', '.docx', '.xlsx', '.pptx', '.doc', '.xls', '.ppt', '.rtf',
    ]);
    let launchSnippet = 'nohup xdg-open "$1" >/dev/null 2>&1 &';
    let launcherLabel = 'xdg-open';
    if (TEXT_EXTS.has(ext)) {
      launchSnippet = 'if command -v mousepad >/dev/null 2>&1; then nohup mousepad "$1" >/dev/null 2>&1 & else nohup xdg-open "$1" >/dev/null 2>&1 & fi';
      launcherLabel = 'mousepad';
    } else if (OFFICE_EXTS.has(ext)) {
      launchSnippet = 'if command -v libreoffice >/dev/null 2>&1; then nohup libreoffice --norestore --nologo "$1" >/dev/null 2>&1 & else nohup xdg-open "$1" >/dev/null 2>&1 & fi';
      launcherLabel = 'libreoffice --norestore';
    } else if (ext === '.pdf') {
      launchSnippet = 'if command -v evince >/dev/null 2>&1; then nohup evince "$1" >/dev/null 2>&1 & else nohup xdg-open "$1" >/dev/null 2>&1 & fi';
      launcherLabel = 'evince';
    }

    const pinned = this.getPinnedTransportForAgent(agent.id);
    const res = await pinned.execCommand(state.containerId, {
      cmd: [
        '/bin/sh',
        '-c',
        `if [ ! -e "$1" ]; then echo "File not found: $1" >&2; exit 44; fi; ${launchSnippet}`,
        '_',
        containerPath,
      ],
      env: ['DISPLAY=:1'],
      timeoutMs: 8_000,
    });
    if (res.exitCode === 44) {
      throw new Error(`File not found: ${normalized}`);
    }
    if (res.exitCode !== 0 && res.exitCode !== null) {
      throw new Error(`Failed to open ${normalized}: ${(res.stderr || res.stdout).trim() || `exit ${res.exitCode}`}`);
    }
    this.touch(agent.id);
    this.recordActivity({
      agentId: agent.id,
      category: 'file',
      title: `Opened ${normalized}`,
      detail: `${launcherLabel} in isolated desktop`,
      status: 'ok',
    });
    return { ok: true, containerPath };
  }

  async desktopClick(
    agent: AgentRecord,
    params: { x: number; y: number; button?: 'left' | 'right' | 'middle'; clickCount?: number },
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; x: number; y: number }> {
    await this.waitForAgentControl(agent, signal);
    const state = await this.wakeDesktop(agent);
    if (!state.containerId) throw new Error('Container unavailable');
    const btn = params.button === 'right' ? '3' : params.button === 'middle' ? '2' : '1';
    const repeat = Math.max(1, Math.min(3, params.clickCount ?? 1));
    await this.getPinnedTransportForAgent(agent.id).execCommand(state.containerId, {
      cmd: ['xdotool', 'mousemove', String(Math.round(params.x)), String(Math.round(params.y)), 'click', '--repeat', String(repeat), btn],
      env: ['DISPLAY=:1'],
      signal,
      timeoutMs: 8_000,
    });
    this.touch(agent.id);
    return { ok: true, x: Math.round(params.x), y: Math.round(params.y) };
  }

  async desktopType(agent: AgentRecord, text: string, signal?: AbortSignal): Promise<{ ok: boolean; length: number }> {
    await this.waitForAgentControl(agent, signal);
    const state = await this.wakeDesktop(agent);
    if (!state.containerId) throw new Error('Container unavailable');
    await this.getPinnedTransportForAgent(agent.id).execCommand(state.containerId, {
      cmd: ['xdotool', 'type', '--delay', '12', '--', text],
      env: ['DISPLAY=:1'],
      signal,
      timeoutMs: 15_000,
    });
    this.touch(agent.id);
    return { ok: true, length: text.length };
  }

  async desktopHotkey(agent: AgentRecord, keys: string, signal?: AbortSignal): Promise<{ ok: boolean; keys: string }> {
    await this.waitForAgentControl(agent, signal);
    const state = await this.wakeDesktop(agent);
    if (!state.containerId) throw new Error('Container unavailable');
    const xdoKeys = keys
      .trim()
      .split('+')
      .map((rawKey) => {
        const k = rawKey.trim();
        const lk = k.toLowerCase();
        if (lk === 'ctrl' || lk === 'control') return 'ctrl';
        if (lk === 'alt') return 'alt';
        if (lk === 'shift') return 'shift';
        if (lk === 'meta' || lk === 'super' || lk === 'cmd') return 'super';
        if (lk === 'enter') return 'Return';
        if (lk === 'esc' || lk === 'escape') return 'Escape';
        if (lk === 'tab') return 'Tab';
        return k;
      })
      .join('+');
    await this.getPinnedTransportForAgent(agent.id).execCommand(state.containerId, {
      cmd: ['xdotool', 'key', xdoKeys],
      env: ['DISPLAY=:1'],
      signal,
      timeoutMs: 8_000,
    });
    this.touch(agent.id);
    return { ok: true, keys: xdoKeys };
  }

  async desktopScroll(
    agent: AgentRecord,
    params: { x: number; y: number; direction: 'up' | 'down' | 'left' | 'right'; amount?: number },
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; x: number; y: number; direction: string; amount: number }> {
    await this.waitForAgentControl(agent, signal);
    const state = await this.wakeDesktop(agent);
    if (!state.containerId) throw new Error('Container unavailable');
    const btnMap: Record<string, string> = { up: '4', down: '5', left: '6', right: '7' };
    const btn = btnMap[params.direction] ?? '5';
    const amount = Math.max(1, Math.min(20, Math.round(params.amount ?? 3)));
    const x = Math.round(params.x);
    const y = Math.round(params.y);
    await this.getPinnedTransportForAgent(agent.id).execCommand(state.containerId, {
      cmd: ['xdotool', 'mousemove', '--sync', String(x), String(y), 'click', '--repeat', String(amount), btn],
      env: ['DISPLAY=:1'],
      signal,
      timeoutMs: 10_000,
    });
    this.touch(agent.id);
    return { ok: true, x, y, direction: params.direction, amount };
  }

  async desktopDrag(
    agent: AgentRecord,
    params: { fromX: number; fromY: number; toX: number; toY: number; button?: 'left' | 'right' | 'middle' },
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; fromX: number; fromY: number; toX: number; toY: number; button: string }> {
    await this.waitForAgentControl(agent, signal);
    const state = await this.wakeDesktop(agent);
    if (!state.containerId) throw new Error('Container unavailable');
    const button = params.button === 'right' || params.button === 'middle' ? params.button : 'left';
    const btn = button === 'right' ? '3' : button === 'middle' ? '2' : '1';
    const fx = Math.round(params.fromX);
    const fy = Math.round(params.fromY);
    const tx = Math.round(params.toX);
    const ty = Math.round(params.toY);
    await this.getPinnedTransportForAgent(agent.id).execCommand(state.containerId, {
      cmd: [
        'xdotool',
        'mousemove', '--sync', String(fx), String(fy),
        'mousedown', btn,
        'mousemove', '--sync', String(tx), String(ty),
        'mouseup', btn,
      ],
      env: ['DISPLAY=:1'],
      signal,
      timeoutMs: 12_000,
    });
    this.touch(agent.id);
    return { ok: true, fromX: fx, fromY: fy, toX: tx, toY: ty, button };
  }

  async listWindows(
    agent: AgentRecord,
    signal?: AbortSignal,
  ): Promise<{
    activeWindowId: string | null;
    windows: Array<{ id: string; title: string; wmClass: string | null; pid: number | null; active: boolean }>;
  }> {
    const state = await this.wakeDesktop(agent);
    if (!state.containerId) throw new Error('Container unavailable');
    const script = [
      'active=$(xdotool getactivewindow 2>/dev/null || true)',
      'printf "ACTIVE:%s\\n" "$active"',
      'for wid in $(xdotool search --onlyvisible --name "" 2>/dev/null); do',
      '  title=$(xdotool getwindowname "$wid" 2>/dev/null | tr "\\n\\r\\t" "   ")',
      '  pid=$(xdotool getwindowpid "$wid" 2>/dev/null || true)',
      '  wclass=$(xprop -id "$wid" WM_CLASS 2>/dev/null | sed -n "s/^WM_CLASS(STRING) = //p" | tr "\\n\\r\\t" "   ")',
      '  printf "WIN:%s\\t%s\\t%s\\t%s\\n" "$wid" "$pid" "$wclass" "$title"',
      'done',
    ].join('\n');
    const res = await this.getPinnedTransportForAgent(agent.id).execCommand(state.containerId, {
      cmd: ['/bin/sh', '-c', script],
      env: ['DISPLAY=:1'],
      signal,
      timeoutMs: 8_000,
    });
    this.touch(agent.id);

    let activeWindowId: string | null = null;
    const windows: Array<{ id: string; title: string; wmClass: string | null; pid: number | null; active: boolean }> = [];
    for (const line of (res.stdout ?? '').split(/\r?\n/)) {
      if (line.startsWith('ACTIVE:')) {
        const val = line.slice('ACTIVE:'.length).trim();
        activeWindowId = val || null;
      } else if (line.startsWith('WIN:')) {
        const parts = line.slice('WIN:'.length).split('\t');
        const id = (parts[0] ?? '').trim();
        if (!id) continue;
        const pidRaw = (parts[1] ?? '').trim();
        const pid = pidRaw && /^\d+$/.test(pidRaw) ? Number(pidRaw) : null;
        const wmClass = (parts[2] ?? '').trim() || null;
        const title = (parts.slice(3).join(' ') ?? '').trim();
        windows.push({
          id,
          title: this.scrub(title),
          wmClass,
          pid,
          active: activeWindowId !== null && id === activeWindowId,
        });
      }
    }
    return { activeWindowId, windows };
  }

  async focusWindow(
    agent: AgentRecord,
    opts: { windowId?: string; title?: string },
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; windowId: string; title: string | null }> {
    await this.waitForAgentControl(agent, signal);
    const windowId = typeof opts.windowId === 'string' ? opts.windowId.trim() : '';
    const title = typeof opts.title === 'string' ? opts.title.trim() : '';
    if (!windowId && !title) {
      throw new Error('focusWindow requires either windowId or title.');
    }
    if (windowId && !/^(0x[0-9a-fA-F]+|\d+)$/.test(windowId)) {
      throw new Error(`Invalid windowId format: "${windowId}".`);
    }
    if (title.includes('\0')) {
      throw new Error('Invalid null byte in window title.');
    }

    const state = await this.wakeDesktop(agent);
    if (!state.containerId) throw new Error('Container unavailable');
    const pinned = this.getPinnedTransportForAgent(agent.id);

    let res: OciExecResult;
    if (windowId) {
      res = await pinned.execCommand(state.containerId, {
        cmd: [
          '/bin/sh',
          '-c',
          'xdotool windowactivate --sync "$1" && xdotool windowraise "$1" && printf "%s\\n" "$1" && xdotool getwindowname "$1" 2>/dev/null || true',
          '_',
          windowId,
        ],
        env: ['DISPLAY=:1'],
        signal,
        timeoutMs: 8_000,
      });
    } else {
      res = await pinned.execCommand(state.containerId, {
        cmd: [
          '/bin/sh',
          '-c',
          'wid=$(xdotool search --onlyvisible --name "$1" 2>/dev/null | head -n 1); if [ -z "$wid" ]; then echo "No matching visible window found for title" >&2; exit 44; fi; xdotool windowactivate --sync "$wid" && xdotool windowraise "$wid" && printf "%s\\n" "$wid" && xdotool getwindowname "$wid" 2>/dev/null || true',
          '_',
          title,
        ],
        env: ['DISPLAY=:1'],
        signal,
        timeoutMs: 8_000,
      });
    }
    if (res.exitCode !== 0 && res.exitCode !== null) {
      const detail = (res.stderr || res.stdout || '').trim();
      throw new Error(detail || `Failed to focus window (exit ${res.exitCode}).`);
    }
    const lines = (res.stdout ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const resolvedId = lines[0] || windowId;
    const resolvedTitle = lines[1] ? this.scrub(lines[1]) : title || null;
    this.touch(agent.id);
    this.scheduleImmediateFrame(agent);
    return { ok: true, windowId: resolvedId, title: resolvedTitle };
  }

  async getClipboard(
    agent: AgentRecord,
    signal?: AbortSignal,
  ): Promise<{ text: string; length: number }> {
    const state = await this.wakeDesktop(agent);
    if (!state.containerId) throw new Error('Container unavailable');
    const res = await this.getPinnedTransportForAgent(agent.id).execCommand(state.containerId, {
      cmd: [
        '/bin/sh',
        '-c',
        'out=$(xclip -selection clipboard -o 2>/dev/null); rc=$?; if [ "$rc" -ne 0 ]; then out=$(xclip -selection primary -o 2>/dev/null || true); fi; printf %s "$out"',
      ],
      env: ['DISPLAY=:1'],
      signal,
      timeoutMs: 6_000,
    });
    this.touch(agent.id);
    const scrubbed = this.scrub(res.stdout ?? '');
    return { text: scrubbed, length: scrubbed.length };
  }

  async setClipboard(
    agent: AgentRecord,
    text: string,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; length: number }> {
    if (typeof text !== 'string' || text.includes('\0')) {
      throw new Error('Clipboard text must be a valid string without null bytes.');
    }
    await this.waitForAgentControl(agent, signal);
    const state = await this.wakeDesktop(agent);
    if (!state.containerId) throw new Error('Container unavailable');
    const res = await this.getPinnedTransportForAgent(agent.id).execCommand(state.containerId, {
      cmd: ['/bin/sh', '-c', 'printf %s "$1" | DISPLAY=:1 xclip -selection clipboard', '_', text],
      env: ['DISPLAY=:1'],
      signal,
      timeoutMs: 6_000,
    });
    if (res.exitCode !== 0 && res.exitCode !== null) {
      const detail = (res.stderr || res.stdout || '').trim();
      throw new Error(detail || `Failed to set clipboard (exit ${res.exitCode}).`);
    }
    this.touch(agent.id);
    return { ok: true, length: text.length };
  }

  async launchApp(
    agent: AgentRecord,
    opts: { command: string; args?: string[] },
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; command: string; args: string[]; pid: number | null }> {
    await this.waitForAgentControl(agent, signal);
    const command = typeof opts.command === 'string' ? opts.command.trim() : '';
    if (!command || command.includes('\0') || /[\r\n\t;&|`$<>()]/.test(command)) {
      throw new Error('launchApp requires a clean executable name or path without shell metacharacters.');
    }
    const rawArgs = Array.isArray(opts.args) ? opts.args : [];
    const safeArgs = rawArgs.map((a) => {
      const s = String(a ?? '');
      if (s.includes('\0')) {
        throw new Error('Null byte rejected in launchApp args.');
      }
      return s;
    });

    const state = await this.wakeDesktop(agent);
    if (!state.containerId) throw new Error('Container unavailable');
    const res = await this.getPinnedTransportForAgent(agent.id).execCommand(state.containerId, {
      cmd: [
        '/bin/sh',
        '-c',
        'cmd="$1"; shift; if ! command -v "$cmd" >/dev/null 2>&1 && [ ! -x "$cmd" ]; then echo "Command not found: $cmd" >&2; exit 44; fi; nohup "$cmd" "$@" >/tmp/cc-launched-app.log 2>&1 </dev/null & echo $!',
        '_',
        command,
        ...safeArgs,
      ],
      cwd: '/home/agent',
      user: 'agent',
      env: ['DISPLAY=:1'],
      signal,
      timeoutMs: 8_000,
    });
    if (res.exitCode !== 0 && res.exitCode !== null) {
      const detail = (res.stderr || res.stdout || '').trim();
      throw new Error(detail || `Failed to launch "${command}" (exit ${res.exitCode}).`);
    }
    const pidText = (res.stdout ?? '').trim().split(/\s+/).pop() ?? '';
    const pid = /^\d+$/.test(pidText) ? Number(pidText) : null;
    this.touch(agent.id);
    this.recordActivity({
      agentId: agent.id,
      category: 'tool',
      title: `Launched ${command}`,
      detail: safeArgs.length > 0 ? safeArgs.join(' ').slice(0, 160) : 'Inside isolated desktop (:1)',
      status: 'ok',
    });
    this.scheduleImmediateFrame(agent, 250);
    return { ok: true, command, args: safeArgs, pid };
  }

  async getScreenInfo(
    agent: AgentRecord,
    signal?: AbortSignal,
  ): Promise<{
    width: number;
    height: number;
    display: string;
    activeWindowId: string | null;
    activeWindowTitle: string | null;
    raw: string;
  }> {
    const state = await this.wakeDesktop(agent);
    if (!state.containerId) throw new Error('Container unavailable');
    const settings = this.store.getGlobalSettings().desktopEnvironments;
    const res = await this.getPinnedTransportForAgent(agent.id).execCommand(state.containerId, {
      cmd: [
        '/bin/sh',
        '-c',
        'xrandr --current 2>/dev/null || xdpyinfo 2>/dev/null | grep -E "dimensions|resolution" || true; echo "---ACTIVE---"; aw=$(xdotool getactivewindow 2>/dev/null || true); echo "$aw"; if [ -n "$aw" ]; then xdotool getwindowname "$aw" 2>/dev/null || true; fi',
      ],
      env: ['DISPLAY=:1'],
      signal,
      timeoutMs: 6_000,
    });
    this.touch(agent.id);
    const full = res.stdout ?? '';
    const [screenPart, activePart = ''] = full.split('---ACTIVE---');
    let width = settings.screenWidth;
    let height = settings.screenHeight;
    const currentMatch =
      screenPart.match(/current\s+(\d+)\s*x\s*(\d+)/i) ??
      screenPart.match(/(\d{3,4})x(\d{3,4})\s+[^\n]*\*/) ??
      screenPart.match(/dimensions:\s*(\d+)x(\d+)\s+pixels/i);
    if (currentMatch) {
      width = Number(currentMatch[1]) || width;
      height = Number(currentMatch[2]) || height;
    }
    const activeLines = activePart.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const activeWindowId = activeLines[0] ?? null;
    const activeWindowTitle = activeLines[1] ? this.scrub(activeLines[1]) : null;
    return {
      width,
      height,
      display: ':1',
      activeWindowId,
      activeWindowTitle,
      raw: screenPart.trim().slice(0, 1000),
    };
  }

  // -------------------------------------------------------------------------
  // EnvironmentRuntime — Terminal via container exec
  // -------------------------------------------------------------------------

  private ensureTerminalSession(agent: AgentRecord): ContainerTerminalInternal {
    let sess = this.terminalSessions.get(agent.id);
    if (!sess) {
      sess = {
        agentId: agent.id,
        cwd: '/home/agent',
        controlMode: 'agent',
        runningCommand: null,
        runningPidTag: null,
        runningAbort: null,
        buffer: `\x1b[36m[Command Center Isolated Desktop Terminal]\x1b[0m /home/agent\r\n`,
        lineDraft: '',
        history: [],
        historyIdx: 0,
        listeners: new Set(),
        updatedAt: new Date().toISOString(),
      };
      this.terminalSessions.set(agent.id, sess);
    }
    return sess;
  }

  private toTerminalState(sess: ContainerTerminalInternal): TerminalSessionState {
    return {
      agentId: sess.agentId,
      cwd: sess.cwd,
      shell: 'container exec /bin/bash',
      active: sess.listeners.size > 0 || sess.runningCommand !== null,
      controlMode: sess.controlMode,
      runningCommand: sess.runningCommand,
      runningPid: null,
      runtimeKind: 'container',
      updatedAt: sess.updatedAt,
    };
  }

  private emitTerminalState(sess: ContainerTerminalInternal): TerminalSessionState {
    sess.updatedAt = new Date().toISOString();
    const state = this.toTerminalState(sess);
    this.eventBus.emitEvent({ type: 'terminal_state', data: state });
    for (const fn of sess.listeners) {
      try {
        fn({ type: 'state', state });
      } catch {
        // ignore
      }
    }
    return state;
  }

  private appendTerminalOutput(sess: ContainerTerminalInternal, chunk: string): void {
    const safe = this.scrub(chunk).replace(/\r?\n/g, '\r\n');
    sess.buffer += safe;
    if (sess.buffer.length > MAX_BUFFER_CHARS) sess.buffer = sess.buffer.slice(-MAX_BUFFER_CHARS);
    for (const fn of sess.listeners) {
      try {
        fn({ type: 'output', data: safe });
      } catch {
        // ignore
      }
    }
  }

  getTerminalState(agent: AgentRecord): TerminalSessionState {
    return this.toTerminalState(this.ensureTerminalSession(agent));
  }

  getTerminalBuffer(agentId: string): string {
    return this.terminalSessions.get(agentId)?.buffer ?? '';
  }

  subscribeTerminal(agent: AgentRecord, listener: (ev: TerminalStreamEvent) => void): () => void {
    const sess = this.ensureTerminalSession(agent);
    sess.listeners.add(listener);
    this.emitTerminalState(sess);
    return () => {
      sess.listeners.delete(listener);
      this.emitTerminalState(sess);
    };
  }

  setTerminalTakeover(agent: AgentRecord, enabled: boolean): TerminalSessionState {
    const sess = this.ensureTerminalSession(agent);
    sess.controlMode = enabled ? 'human_takeover' : 'agent';
    sess.lineDraft = '';
    this.appendTerminalOutput(
      sess,
      enabled ? '\r\n\x1b[33m[Operator took over container terminal]\x1b[0m\r\nagent$ ' : '\r\n\x1b[32m[Terminal handed back to agent]\x1b[0m\r\n',
    );
    return this.emitTerminalState(sess);
  }

  sendTerminalInput(agent: AgentRecord, data: string): void {
    const sess = this.ensureTerminalSession(agent);
    if (sess.controlMode !== 'human_takeover') return;
    if (data.includes('\x03')) {
      this.appendTerminalOutput(sess, '^C\r\n');
      this.killRunningCommand(agent.id);
      sess.lineDraft = '';
      this.appendTerminalOutput(sess, 'agent$ ');
      return;
    }
    for (const ch of data) {
      if (ch === '\r' || ch === '\n') {
        const cmd = sess.lineDraft.trim();
        sess.lineDraft = '';
        this.appendTerminalOutput(sess, '\r\n');
        if (!cmd) {
          this.appendTerminalOutput(sess, 'agent$ ');
          continue;
        }
        void this.runCommand(agent, cmd, { initiatedBy: 'human' }).finally(() => {
          if (sess.controlMode === 'human_takeover' && !sess.runningCommand) {
            this.appendTerminalOutput(sess, 'agent$ ');
          }
        });
      } else if (ch === '\x7f' || ch === '\b') {
        if (sess.lineDraft.length > 0) {
          sess.lineDraft = sess.lineDraft.slice(0, -1);
          for (const fn of sess.listeners) fn({ type: 'output', data: '\b \b' });
        }
      } else if (ch >= ' ') {
        sess.lineDraft += ch;
        for (const fn of sess.listeners) fn({ type: 'output', data: ch });
      }
    }
  }

  async runCommand(agent: AgentRecord, command: string, opts: ExecCommandOptions): Promise<ExecCommandResult> {
    const sess = this.ensureTerminalSession(agent);
    const trimmed = command.trim();
    if (!trimmed) {
      return { command: '', exitCode: 0, stdout: '', stderr: '', killed: false, durationMs: 0 };
    }
    if (opts.initiatedBy === 'agent' && sess.controlMode === 'human_takeover') {
      throw new Error('Container terminal is taken over by operator.');
    }
    if (sess.runningCommand) {
      throw new Error(`Another command is already running: ${sess.runningCommand}`);
    }

    const startedAt = Date.now();
    const state = await this.wakeDesktop(agent);
    if (!state.containerId) throw new Error('Container unavailable.');

    const pidTag = crypto.randomUUID().slice(0, 8);
    const localAbort = new AbortController();
    const forwardAbort = () => localAbort.abort();
    opts.signal?.addEventListener('abort', forwardAbort, { once: true });

    sess.runningCommand = trimmed;
    sess.runningPidTag = pidTag;
    sess.runningAbort = localAbort;
    this.emitTerminalState(sess);
    this.appendTerminalOutput(
      sess,
      `${opts.initiatedBy === 'agent' ? '\x1b[32m' : '\x1b[36m'}[${opts.initiatedBy.toUpperCase()}@container] $\x1b[0m ${trimmed}\r\n`,
    );

    const res = await this.getPinnedTransportForAgent(agent.id).execCommand(state.containerId, {
      cmd: ['/bin/sh', '-c', trimmed],
      cwd: sess.cwd,
      user: 'agent',
      signal: localAbort.signal,
      timeoutMs: opts.timeoutMs,
      maxOutputBytes: opts.maxOutputBytes,
      pidTag,
      onStdout: (c) => this.appendTerminalOutput(sess, c),
      onStderr: (c) => this.appendTerminalOutput(sess, `\x1b[31m${c}\x1b[0m`),
    });

    opts.signal?.removeEventListener('abort', forwardAbort);
    if (sess.runningPidTag === pidTag) {
      sess.runningCommand = null;
      sess.runningPidTag = null;
      sess.runningAbort = null;
      this.emitTerminalState(sess);
    }

    const durationMs = Date.now() - startedAt;
    this.touch(agent.id);
    this.recordActivity({
      agentId: agent.id,
      category: 'terminal',
      title: res.killed ? `Killed: ${trimmed.slice(0, 60)}` : `Ran: ${trimmed.slice(0, 60)}`,
      detail: `container exec exit=${res.exitCode ?? 'killed'} (${durationMs}ms)`,
      status: res.killed ? 'warning' : res.exitCode === 0 ? 'ok' : 'error',
    });

    return {
      command: trimmed,
      exitCode: res.exitCode,
      stdout: this.scrub(res.stdout),
      stderr: this.scrub(res.stderr),
      killed: res.killed,
      durationMs,
    };
  }

  killRunningCommand(agentId: string): boolean {
    const sess = this.terminalSessions.get(agentId);
    if (!sess?.runningAbort) return false;
    const pidTag = sess.runningPidTag;
    const containerId = this.metas.get(agentId)?.containerId;
    sess.runningAbort.abort();
    if (pidTag && containerId) {
      void this.getPinnedTransportForAgent(agentId).killExec(containerId, pidTag);
    }
    sess.runningCommand = null;
    sess.runningPidTag = null;
    sess.runningAbort = null;
    this.appendTerminalOutput(sess, '\r\n\x1b[31m[Killed by Kill Switch]\x1b[0m\r\n');
    this.emitTerminalState(sess);
    return true;
  }

  killAll(): number {
    this.abortAllTakeovers();
    let count = 0;
    for (const agentId of Array.from(this.terminalSessions.keys())) {
      if (this.killRunningCommand(agentId)) count += 1;
    }
    return count;
  }

  // -------------------------------------------------------------------------
  // Direct Host Files Access (works even while container is asleep!)
  // -------------------------------------------------------------------------

  private getSharedMode(agent: AgentRecord) {
    return normalizeAgentEnvironmentConfig(agent.environment ?? agent.toolPolicy?.environment).mountSharedFolder;
  }

  private getScopeRoot(agent: AgentRecord, scope: 'workspace' | 'shared', isWrite: boolean): string {
    if (scope === 'shared') {
      const mode = this.getSharedMode(agent);
      if (mode === 'none') {
        const err = new SandboxViolationError(`Shared folder is not mounted for ${agent.name} (mountSharedFolder=none).`);
        throw err;
      }
      if (isWrite && mode === 'read-only') {
        const err = new SandboxViolationError(`Shared folder is mounted read-only for ${agent.name}.`);
        throw err;
      }
      return this.sharedDir;
    }
    return this.ensureHomeDirs(agent.id);
  }

  private walkFiles(rootDir: string, scope: 'workspace' | 'shared', agentId: string): EnvironmentFileEntry[] {
    if (!fs.existsSync(rootDir)) return [];
    const results: EnvironmentFileEntry[] = [];
    const now = Date.now();
    const walk = (dir: string, relPrefix: string, depth: number) => {
      if (depth > 4 || results.length > 300) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') && entry.name !== '.config') continue;
        if (entry.name === '.config') continue;
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        let safePath: string;
        let stat: fs.Stats;
        try {
          safePath = resolveContainedPath(rootDir, rel);
          stat = fs.statSync(safePath);
        } catch {
          continue;
        }
        const changeKey = `${scope}:${scope === 'shared' ? 'global' : agentId}:${rel}`;
        const recent = this.recentChanges.get(changeKey);
        results.push({
          scope,
          path: rel,
          name: entry.name,
          size: stat.size,
          isDirectory: entry.isDirectory(),
          updatedAt: stat.mtime.toISOString(),
          recentAction: recent && now - recent.at < RECENT_HIGHLIGHT_MS ? recent.action : null,
        });
        if (entry.isDirectory()) walk(safePath, rel, depth + 1);
      }
    };
    walk(rootDir, '', 0);
    return results.sort((a, b) => a.path.localeCompare(b.path));
  }

  listFiles(agent: AgentRecord, scope: 'workspace' | 'shared' | 'all' = 'all'): EnvironmentFileEntry[] {
    const out: EnvironmentFileEntry[] = [];
    if (scope === 'workspace' || scope === 'all') {
      out.push(...this.walkFiles(this.ensureHomeDirs(agent.id), 'workspace', agent.id));
    }
    if ((scope === 'shared' || scope === 'all') && this.getSharedMode(agent) !== 'none') {
      out.push(...this.walkFiles(this.sharedDir, 'shared', agent.id));
    }
    return out;
  }

  readFile(agent: AgentRecord, scope: 'workspace' | 'shared', relPath: string): EnvironmentFileContent {
    const root = this.getScopeRoot(agent, scope, false);
    const target = resolveContainedPath(root, relPath);
    if (!fs.existsSync(target)) {
      const err = new Error(`File not found: ${relPath}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    const stat = fs.statSync(target);
    if (stat.isDirectory()) {
      const err = new Error(`Path is a directory: ${relPath}`) as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }
    if (stat.size > 15 * 1024 * 1024) {
      const err = new Error('File exceeds 15 MB download limit') as Error & { statusCode?: number };
      err.statusCode = 413;
      throw err;
    }
    const bytes = fs.readFileSync(target);
    const mimeType = inferMime(target);
    const isBinary = mimeType.startsWith('image/') || mimeType === 'application/pdf' || bytes.subarray(0, 512).includes(0);
    return {
      scope,
      path: relPath.replace(/\\/g, '/'),
      name: path.basename(target),
      size: stat.size,
      mimeType,
      isBinary,
      content: isBinary ? undefined : bytes.subarray(0, 512 * 1024).toString('utf-8'),
      bytes,
    };
  }

  writeFile(agent: AgentRecord, scope: 'workspace' | 'shared', relPath: string, bytes: Buffer): EnvironmentFileEntry {
    const root = this.getScopeRoot(agent, scope, true);
    const rootReal = fs.realpathSync(root);
    const target = resolveContainedPath(root, relPath);
    if (path.resolve(target) === rootReal) {
      throw new SandboxViolationError('Cannot overwrite the root directory');
    }
    const existed = fs.existsSync(target);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const verified = resolveContainedPath(root, relPath);
    fs.writeFileSync(verified, bytes);
    const normRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const action = existed ? 'modified' : 'created';
    this.recentChanges.set(`${scope}:${scope === 'shared' ? 'global' : agent.id}:${normRel}`, { action, at: Date.now() });
    this.eventBus.emitEvent({
      type: 'env_file_changed',
      data: { agentId: agent.id, scope, path: normRel, event: action, timestamp: new Date().toISOString() },
    });
    const stat = fs.statSync(verified);
    return {
      scope,
      path: normRel,
      name: path.basename(verified),
      size: stat.size,
      isDirectory: false,
      updatedAt: stat.mtime.toISOString(),
      recentAction: action,
    };
  }

  deleteFile(agent: AgentRecord, scope: 'workspace' | 'shared', relPath: string): boolean {
    const root = this.getScopeRoot(agent, scope, true);
    const target = resolveContainedPath(root, relPath);
    if (path.resolve(target) === path.resolve(fs.realpathSync(root))) {
      throw new SandboxViolationError('Cannot delete root directory');
    }
    if (!fs.existsSync(target)) return false;
    if (fs.statSync(target).isDirectory()) {
      throw new SandboxViolationError('Refusing to recursively delete directory');
    }
    fs.unlinkSync(target);
    const normRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    this.eventBus.emitEvent({
      type: 'env_file_changed',
      data: { agentId: agent.id, scope, path: normRel, event: 'deleted', timestamp: new Date().toISOString() },
    });
    return true;
  }

  ensureWatcher(_agent: AgentRecord): void {
    // Desktop-home files are polled cleanly on open & updated immediately on write/delete.
  }

  recordActivity(item: Omit<EnvActivityItem, 'id' | 'timestamp'>): EnvActivityItem {
    const full: EnvActivityItem = {
      id: `dact-${crypto.randomUUID().slice(0, 10)}`,
      timestamp: new Date().toISOString(),
      ...item,
      detail: this.scrub(item.detail).slice(0, 280),
    };
    const list = this.activityByAgent.get(item.agentId) ?? [];
    list.unshift(full);
    if (list.length > MAX_ACTIVITY_PER_AGENT) list.length = MAX_ACTIVITY_PER_AGENT;
    this.activityByAgent.set(item.agentId, list);
    this.eventBus.emitEvent({ type: 'env_activity', data: full });
    return full;
  }

  listActivity(agentId: string, limit = 100): EnvActivityItem[] {
    return (this.activityByAgent.get(agentId) ?? []).slice(0, limit);
  }

  dispose(): void {
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    this.buildAbort?.abort();
    this.killAll();
    for (const m of this.metas.values()) {
      this.stopFrameLoop(m);
      if (m.containerId) {
        void this.getPinnedTransport(m).stopContainer(m.containerId, 5).catch(() => {});
      }
    }
  }
}
