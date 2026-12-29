import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import type {
  BrowserAgentAction,
  BrowserControlMode,
  BrowserInteractInput,
  BrowserProfileMode,
  BrowserProfileRecord,
  BrowserTabRecord,
  BrowserTakeoverCardPayload,
  EnvActivityItem,
} from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';
import type { ContainerDesktopRuntime } from '../env/containerDesktopRuntime.js';
import type { EventBus } from '../runtime/eventBus.js';
import type { VaultService } from '../vault/vaultService.js';
import {
  CdpScreencastBridge,
  type DispatchKeyInput,
  type DispatchMouseInput,
  type MinimalWebSocket,
  type ScreencastWatcherOptions,
} from './cdpBridge.js';
import {
  captureSnapshotWithRefs,
  inspectLocatorRisk,
  inspectPointTarget,
  resolveElementTarget,
  type BrowserSnapshotResult,
  type BrowserTargetInspection,
  type SnapshotElementRef,
} from './snapshotEngine.js';

interface TabEntry {
  tabId: string;
  page: Page;
  url: string;
  title: string;
  pinned: boolean;
  temporary: boolean;
  createdAt: string;
}

interface PendingTakeoverWaiter {
  agentId: string;
  channelId: string | null;
  messageId: string | null;
  reason: string;
  url: string | null;
  requestedAt: string;
  resolve: (result: { status: 'handed_back' | 'cancelled'; snapshot?: BrowserSnapshotResult }) => void;
  cleanup: () => void;
}

interface ControlWaiter {
  agentId?: string;
  resolve: () => void;
  reject: (err: Error) => void;
  cleanup: () => void;
}

interface ActiveBrowserSession {
  context: BrowserContext;
  remoteBrowser?: Browser;
  tabs: TabEntry[];
  activeTabId: string;
  mode: BrowserProfileMode;
  controlMode: BrowserControlMode;
  currentUrl: string | null;
  title: string | null;
  takeoverRequested: boolean;
  takeoverReason: string | null;
  activeAction: BrowserAgentAction | null;
  lastError: string | null;
  refMap: Map<string, SnapshotElementRef>;
  pageMap: WeakMap<Page, string>;
}

export interface BrowserDownloadEntry {
  id: string;
  filename: string;
  url: string;
  state: 'downloading' | 'completed' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  savedPath?: string;
  failure: string | null;
}

export function detectBrowserExecutable(): string | undefined {
  if (process.env.CC_BROWSER_EXECUTABLE && fs.existsSync(process.env.CC_BROWSER_EXECUTABLE)) {
    return process.env.CC_BROWSER_EXECUTABLE;
  }

  try {
    const pwPath = chromium.executablePath();
    if (pwPath && fs.existsSync(pwPath)) return pwPath;
  } catch {
    // ignore
  }

  const candidates =
    process.platform === 'win32'
      ? [
          path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
          path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
          path.join(process.env.LOCALAPPDATA ?? '', 'Google\\Chrome\\Application\\chrome.exe'),
          path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
          path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
        ]
      : [
          '/usr/bin/google-chrome',
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
          '/usr/bin/microsoft-edge',
        ];

  return candidates.find((p) => p && fs.existsSync(p));
}

const SAFE_PROFILE_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

function sanitizeProfileSlug(raw: string, maxLen = 44): string {
  const lower = raw.toLowerCase();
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
  let end = Math.min(out.length, maxLen);
  while (end > 0 && out.charCodeAt(end - 1) === 45) end -= 1;
  return out.slice(0, end);
}

function validateHttpUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Only http/https URLs are allowed in Command Center browser, got "${parsed.protocol}"`);
  }
  return parsed;
}

export class BrowserManager {
  private readonly profilesRoot: string;
  public readonly cdpBridge = new CdpScreencastBridge();
  private sessions = new Map<string, ActiveBrowserSession>();
  private runtimeMeta = new Map<
    string,
    {
      currentUrl: string | null;
      title: string | null;
      controlMode: BrowserControlMode;
      takeoverRequested: boolean;
      takeoverReason: string | null;
      lastError: string | null;
    }
  >();
  private takeoverWaiters = new Map<string, PendingTakeoverWaiter>();
  private controlWaiters = new Map<string, Set<ControlWaiter>>();
  private desktopRuntime?: ContainerDesktopRuntime;
  private downloadsByProfile = new Map<string, BrowserDownloadEntry[]>();
  private trackedDownloadPages = new WeakSet<Page>();

  private trackDownloadsForPage(profileId: string, page: Page): void {
    if (this.trackedDownloadPages.has(page)) return;
    this.trackedDownloadPages.add(page);
    page.on('download', (dl) => {
      const entry: BrowserDownloadEntry = {
        id: `dl-${crypto.randomBytes(6).toString('hex')}`,
        filename: dl.suggestedFilename() || 'download.bin',
        url: dl.url(),
        state: 'downloading',
        startedAt: new Date().toISOString(),
        finishedAt: null,
        failure: null,
      };
      const list = this.downloadsByProfile.get(profileId) ?? [];
      this.downloadsByProfile.set(profileId, [entry, ...list].slice(0, 50));
      void Promise.resolve(dl.path())
        .then((savedPath) => {
          entry.savedPath = savedPath;
          entry.state = 'completed';
          entry.finishedAt = new Date().toISOString();
        })
        .catch((err) => {
          entry.state = 'failed';
          entry.finishedAt = new Date().toISOString();
          entry.failure = err instanceof Error ? err.message : String(err);
        });
    });
  }

  public setDesktopRuntime(runtime: ContainerDesktopRuntime): void {
    this.desktopRuntime = runtime;
    runtime.setBeforeSleepHook(async (agentId) => {
      await this.disconnectAgentSession(agentId);
    });
  }

  public async disconnectAgentSession(agentId: string): Promise<void> {
    const profile = this.store.getBrowserProfileByAgent(agentId);
    if (!profile) return;
    const session = this.sessions.get(profile.id);
    if (!session) return;
    this.sessions.delete(profile.id);
    await this.cdpBridge.disposeProfile(profile.id);
    try {
      if (session.remoteBrowser) {
        await session.remoteBrowser.close();
      } else {
        await session.context.close();
      }
    } catch {
      // ignore closed remote CDP context
    }
    this.emitState(profile.id);
  }

  constructor(
    dataDir: string,
    private readonly store: CommandCenterStore,
    private readonly vault: VaultService,
    private readonly eventBus: EventBus,
    private readonly onActivity?: (item: Omit<EnvActivityItem, 'id' | 'timestamp'>) => void,
  ) {
    this.profilesRoot = path.join(dataDir, 'browser-profiles');
    fs.mkdirSync(this.profilesRoot, { recursive: true });
    this.ensureDefaultAgentProfiles();
  }

  private emitActivity(agentId: string | null | undefined, category: EnvActivityItem['category'], title: string, detail: string, status: EnvActivityItem['status'] = 'ok'): void {
    if (!agentId || !this.onActivity) return;
    this.onActivity({ agentId, category, title, detail, status });
  }

  private resolveSafeProfileDir(slug: string): string {
    if (!SAFE_PROFILE_SLUG_RE.test(slug)) {
      throw new Error(`Invalid browser profile slug: "${slug}"`);
    }
    const rootDir = path.resolve(this.profilesRoot);
    const resolved = path.resolve(rootDir, slug);
    if (resolved === rootDir || !resolved.startsWith(rootDir + path.sep)) {
      throw new Error(`Browser profile path escapes profiles root: "${slug}"`);
    }
    return resolved;
  }

  private ensureContainedProfileDir(userDataDir: string): string {
    const rootDir = path.resolve(this.profilesRoot);
    const resolved = path.resolve(userDataDir);
    if (resolved === rootDir || !resolved.startsWith(rootDir + path.sep)) {
      throw new Error('Browser profile directory escapes profiles root.');
    }
    fs.mkdirSync(resolved, { recursive: true });
    return resolved;
  }

  private allocateUniqueProfile(baseSlug: string): { slug: string; userDataDir: string } {
    const base = sanitizeProfileSlug(baseSlug, 44) || 'agent';
    const rootDir = path.resolve(this.profilesRoot);
    let candidate = base;
    let candidateDir = this.resolveSafeProfileDir(candidate);
    while (
      this.store.getBrowserProfileBySlug(candidate) !== null ||
      (candidateDir.startsWith(rootDir + path.sep) && fs.existsSync(candidateDir))
    ) {
      candidate = `${base}-${crypto.randomBytes(3).toString('hex')}`;
      candidateDir = this.resolveSafeProfileDir(candidate);
    }
    const userDataDir = path.resolve(rootDir, candidate);
    if (userDataDir === rootDir || !userDataDir.startsWith(rootDir + path.sep)) {
      throw new Error(`Browser profile path escapes profiles root: "${candidate}"`);
    }
    fs.mkdirSync(userDataDir, { recursive: true });
    return { slug: candidate, userDataDir };
  }

  private ensureDefaultAgentProfiles(): void {
    for (const agent of this.store.listAgents()) {
      if (agent.browserProfileId) continue;
      if (agent.toolPolicy?.isolatedBrowser === false) continue;
      const existing = this.store.getBrowserProfileByAgent(agent.id);
      if (!existing) {
        const { slug, userDataDir } = this.allocateUniqueProfile(agent.slug);
        this.store.createBrowserProfile({
          name: `${agent.name} Browser`,
          slug,
          agentId: agent.id,
          userDataDir,
          headlessDefault: true,
        });
      }
    }
  }

  private getActiveTab(session: ActiveBrowserSession): TabEntry | null {
    return session.tabs.find((t) => t.tabId === session.activeTabId) ?? session.tabs[0] ?? null;
  }

  private buildTabRecords(session: ActiveBrowserSession | undefined): BrowserTabRecord[] {
    if (!session) return [];
    return session.tabs.map((t) => ({
      tabId: t.tabId,
      url: t.url,
      title: t.title,
      active: t.tabId === session.activeTabId,
      pinned: t.pinned,
      temporary: t.temporary,
      createdAt: t.createdAt,
    }));
  }

  private toRecord(base: ReturnType<CommandCenterStore['getBrowserProfile']>): BrowserProfileRecord {
    const sess = this.sessions.get(base!.id);
    const meta = this.runtimeMeta.get(base!.id);
    const activeTab = sess ? this.getActiveTab(sess) : null;
    return {
      ...base!,
      isShared: base!.agentId === null,
      mode: sess?.mode ?? 'stopped',
      controlMode: sess?.controlMode ?? meta?.controlMode ?? 'agent',
      activeTabId: activeTab?.tabId ?? null,
      tabs: this.buildTabRecords(sess),
      activeAction: sess?.activeAction ?? null,
      watcherCount: this.cdpBridge.getWatcherCount(base!.id),
      currentUrl: activeTab?.url ?? sess?.currentUrl ?? meta?.currentUrl ?? null,
      title: activeTab?.title ?? sess?.title ?? meta?.title ?? null,
      takeoverRequested: sess?.takeoverRequested ?? meta?.takeoverRequested ?? false,
      takeoverReason: sess?.takeoverReason ?? meta?.takeoverReason ?? null,
      lastError: sess?.lastError ?? meta?.lastError ?? null,
    };
  }

  private emitState(profileId: string): BrowserProfileRecord | null {
    const base = this.store.getBrowserProfile(profileId);
    if (!base) return null;
    const rec = this.toRecord(base);
    this.eventBus.emitEvent({ type: 'browser_state', data: rec });
    this.cdpBridge.broadcast(profileId, { type: 'state', profile: rec });
    return rec;
  }

  private setActiveAction(profileId: string, action: BrowserAgentAction | null): void {
    const sess = this.sessions.get(profileId);
    if (sess) {
      sess.activeAction = action;
    }
    this.cdpBridge.broadcast(profileId, { type: 'action', action });
    this.emitState(profileId);
  }

  private async runWithActionHighlight<T>(
    profileId: string,
    action: Omit<BrowserAgentAction, 'timestamp'>,
    fn: () => Promise<T>,
  ): Promise<T> {
    this.setActiveAction(profileId, { ...action, timestamp: new Date().toISOString() });
    try {
      return await fn();
    } finally {
      this.setActiveAction(profileId, null);
    }
  }

  listProfiles(): BrowserProfileRecord[] {
    return this.store.listBrowserProfiles().map((p) => this.toRecord(p));
  }

  getProfile(profileId: string): BrowserProfileRecord | null {
    const base = this.store.getBrowserProfile(profileId);
    return base ? this.toRecord(base) : null;
  }

  /**
   * Resolves the browser profile assigned to an agent: checks explicit shared profile
   * (`agent.browserProfileId`) first, then falls back to the agent's isolated profile.
   */
  resolveProfileForAgent(agentId: string): BrowserProfileRecord {
    const agent = this.store.getAgent(agentId);
    if (!agent) throw new Error(`Agent not found: ${agentId}`);
    if (agent.browserProfileId) {
      const shared = this.store.getBrowserProfile(agent.browserProfileId);
      if (shared) {
        this.ensureContainedProfileDir(shared.userDataDir);
        return this.toRecord(shared);
      }
    }
    return this.ensureProfileForAgent(agentId);
  }

  ensureProfileForAgent(agentId: string): BrowserProfileRecord {
    const agent = this.store.getAgent(agentId);
    if (!agent) throw new Error(`Agent not found: ${agentId}`);
    if (agent.browserProfileId) {
      const shared = this.store.getBrowserProfile(agent.browserProfileId);
      if (shared) {
        this.ensureContainedProfileDir(shared.userDataDir);
        return this.toRecord(shared);
      }
    }
    const existing = this.store.getBrowserProfileByAgent(agentId);
    if (existing) {
      this.ensureContainedProfileDir(existing.userDataDir);
      return this.toRecord(existing);
    }
    const { slug, userDataDir } = this.allocateUniqueProfile(agent.slug);
    const created = this.store.createBrowserProfile({
      name: `${agent.name} Browser`,
      slug,
      agentId: agent.id,
      userDataDir,
      headlessDefault: true,
    });
    const rec = this.toRecord(created);
    this.eventBus.emitEvent({ type: 'browser_state', data: rec });
    return rec;
  }

  createProfile(input: { name: string; slug?: string; agentId: string | null; headlessDefault: boolean }): BrowserProfileRecord {
    const rawSlug = input.slug ? sanitizeProfileSlug(input.slug, 40) : sanitizeProfileSlug(input.name, 40);
    const { slug, userDataDir } = this.allocateUniqueProfile(rawSlug || 'profile');
    const created = this.store.createBrowserProfile({
      name: input.name,
      slug,
      agentId: input.agentId,
      userDataDir,
      headlessDefault: input.headlessDefault,
    });
    const rec = this.toRecord(created);
    this.eventBus.emitEvent({ type: 'browser_state', data: rec });
    return rec;
  }

  private registerTab(
    profileId: string,
    session: ActiveBrowserSession,
    page: Page,
    opts?: { pinned?: boolean; temporary?: boolean; makeActive?: boolean },
  ): TabEntry {
    const existingId = session.pageMap.get(page);
    if (existingId) {
      const found = session.tabs.find((t) => t.tabId === existingId);
      if (found) {
        if (opts?.pinned !== undefined) found.pinned = opts.pinned;
        if (opts?.temporary !== undefined) found.temporary = opts.temporary;
        if (opts?.makeActive) session.activeTabId = found.tabId;
        return found;
      }
    }

    const tabId = `tab-${crypto.randomUUID().slice(0, 8)}`;
    const entry: TabEntry = {
      tabId,
      page,
      url: page.url() || 'about:blank',
      title: '',
      pinned: Boolean(opts?.pinned),
      temporary: Boolean(opts?.temporary),
      createdAt: new Date().toISOString(),
    };
    session.tabs.push(entry);
    session.pageMap.set(page, tabId);
    if (opts?.makeActive || !session.activeTabId) {
      session.activeTabId = tabId;
    }

    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame()) return;
      entry.url = frame.url() || 'about:blank';
      if (session.activeTabId === tabId) {
        session.currentUrl = entry.url;
        session.refMap.clear();
      }
      void page
        .title()
        .then((t) => {
          entry.title = t;
          if (session.activeTabId === tabId) session.title = t;
          this.emitState(profileId);
        })
        .catch(() => this.emitState(profileId));
    });

    page.on('close', () => {
      const idx = session.tabs.findIndex((t) => t.tabId === tabId);
      if (idx === -1) return;
      session.tabs.splice(idx, 1);
      if (session.activeTabId === tabId) {
        const next = session.tabs[Math.max(0, idx - 1)] ?? session.tabs[0] ?? null;
        session.activeTabId = next?.tabId ?? '';
        session.currentUrl = next?.url ?? null;
        session.title = next?.title ?? null;
        session.refMap.clear();
        void this.cdpBridge.switchPage(profileId, next?.page ?? null);
      }
      this.emitState(profileId);
    });

    return entry;
  }

  private async ensureSession(profileId: string, headless: boolean): Promise<ActiveBrowserSession> {
    const existing = this.sessions.get(profileId);
    const desiredMode: BrowserProfileMode = headless ? 'headless' : 'headed_takeover';
    if (existing && existing.mode === desiredMode) {
      if (existing.tabs.length === 0) {
        const p = await existing.context.newPage();
        this.registerTab(profileId, existing, p, { makeActive: true });
        await this.cdpBridge.switchPage(profileId, p);
      }
      return existing;
    }
    if (existing) {
      await this.stopProfile(profileId);
    }

    const base = this.store.getBrowserProfile(profileId);
    if (!base) {
      const err = new Error(`Browser profile not found: ${profileId}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    const safeUserDataDir = this.ensureContainedProfileDir(base.userDataDir);

    // Host-bridged Playwright CDP for isolated_desktop agents (Vault stays host-only!)
    const ownerAgent = base.agentId ? this.store.getAgent(base.agentId) : null;
    const isIsolatedDesktop =
      ownerAgent && (ownerAgent.environment?.mode ?? (ownerAgent.toolPolicy?.environment as { mode?: string } | undefined)?.mode) === 'isolated_desktop';

    try {
      let context: BrowserContext;
      let remoteBrowser: Browser | undefined;
      if (isIsolatedDesktop && ownerAgent && this.desktopRuntime) {
        const cdpUrl = await this.desktopRuntime.ensureCdpEndpoint(ownerAgent);
        remoteBrowser = await chromium.connectOverCDP(cdpUrl);
        context = remoteBrowser.contexts()[0] ?? (await remoteBrowser.newContext({ viewport: { width: 1280, height: 800 } }));
      } else {
        const executablePath = detectBrowserExecutable();
        if (!executablePath) {
          throw new Error('No Chromium, Google Chrome, or Microsoft Edge executable found. Set CC_BROWSER_EXECUTABLE.');
        }
        context = await chromium.launchPersistentContext(safeUserDataDir, {
          headless,
          executablePath,
          viewport: { width: 1280, height: 800 },
          args: ['--no-first-run', '--no-default-browser-check'],
        });
      }
      const prevMeta = this.runtimeMeta.get(profileId);
      const session: ActiveBrowserSession = {
        context,
        remoteBrowser,
        tabs: [],
        activeTabId: '',
        mode: desiredMode,
        controlMode: prevMeta?.controlMode ?? 'agent',
        currentUrl: prevMeta?.currentUrl ?? null,
        title: prevMeta?.title ?? null,
        takeoverRequested: !headless ? false : prevMeta?.takeoverRequested ?? false,
        takeoverReason: !headless ? null : prevMeta?.takeoverReason ?? null,
        activeAction: null,
        lastError: null,
        refMap: new Map(),
        pageMap: new WeakMap(),
      };

      const initialPages = context.pages();
      const firstPage = initialPages[0] ?? (await context.newPage());
      for (const p of initialPages.length > 0 ? initialPages : [firstPage]) {
        this.trackDownloadsForPage(profileId, p);
        this.registerTab(profileId, session, p, { makeActive: p === firstPage });
      }
      session.currentUrl = firstPage.url() && firstPage.url() !== 'about:blank' ? firstPage.url() : prevMeta?.currentUrl ?? null;

      context.on('page', (newPage) => {
        const cur = this.sessions.get(profileId);
        if (!cur || cur.context !== context) return;
        this.trackDownloadsForPage(profileId, newPage);
        this.registerTab(profileId, cur, newPage, { makeActive: true, temporary: true });
        void this.cdpBridge.switchPage(profileId, newPage);
        this.emitState(profileId);
      });

      context.on('close', () => {
        const cur = this.sessions.get(profileId);
        if (cur && cur.context === context) {
          this.sessions.delete(profileId);
          void this.cdpBridge.disposeProfile(profileId);
          this.emitState(profileId);
        }
      });

      this.sessions.set(profileId, session);
      await this.cdpBridge.switchPage(profileId, firstPage);
      this.emitState(profileId);
      return session;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.runtimeMeta.set(profileId, {
        currentUrl: this.runtimeMeta.get(profileId)?.currentUrl ?? null,
        title: this.runtimeMeta.get(profileId)?.title ?? null,
        controlMode: 'agent',
        takeoverRequested: false,
        takeoverReason: null,
        lastError: msg,
      });
      this.emitState(profileId);
      throw err;
    }
  }

  private async syncPageMeta(profileId: string, session: ActiveBrowserSession): Promise<void> {
    const active = this.getActiveTab(session);
    if (active) {
      try {
        active.url = active.page.url() || 'about:blank';
        active.title = await active.page.title();
        session.currentUrl = active.url;
        session.title = active.title;
        session.lastError = null;
        this.runtimeMeta.set(profileId, {
          currentUrl: session.currentUrl,
          title: session.title,
          controlMode: session.controlMode,
          takeoverRequested: session.takeoverRequested,
          takeoverReason: session.takeoverReason,
          lastError: null,
        });
      } catch {
        // ignore closed page race
      }
    }
    this.emitState(profileId);
  }

  // -------------------------------------------------------------------------
  // Human Take Over / Hand Back Control Gate
  // -------------------------------------------------------------------------

  async waitUntilAgentControl(profileId: string, agentId?: string, signal?: AbortSignal): Promise<void> {
    const sess = this.sessions.get(profileId);
    const mode = sess?.controlMode ?? this.runtimeMeta.get(profileId)?.controlMode ?? 'agent';
    if (mode === 'agent') return;
    if (signal?.aborted) {
      throw new Error('Browser action aborted while paused for human takeover.');
    }

    await new Promise<void>((resolve, reject) => {
      const set = this.controlWaiters.get(profileId) ?? new Set<ControlWaiter>();
      this.controlWaiters.set(profileId, set);

      const onAbort = () => {
        set.delete(waiter);
        waiter.cleanup();
        reject(new Error('Browser action aborted while paused for human takeover.'));
      };
      const waiter: ControlWaiter = {
        agentId,
        resolve: () => {
          set.delete(waiter);
          waiter.cleanup();
          resolve();
        },
        reject: (err) => {
          set.delete(waiter);
          waiter.cleanup();
          reject(err);
        },
        cleanup: () => {
          signal?.removeEventListener('abort', onAbort);
        },
      };
      set.add(waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private wakeControlWaiters(profileId: string): void {
    const set = this.controlWaiters.get(profileId);
    if (!set) return;
    for (const w of Array.from(set)) {
      w.resolve();
    }
    this.controlWaiters.delete(profileId);
  }

  /**
   * Embedded Take Over: keeps Chromium headless + live CDP stream running so the operator
   * interacts right inside Command Center (desktop or Tailscale/mobile) with zero popup windows.
   */
  async takeOver(profileId: string, reason?: string): Promise<BrowserProfileRecord> {
    const session = await this.ensureSession(profileId, true);
    session.controlMode = 'human_takeover';
    session.activeAction = null;
    if (reason) session.takeoverReason = reason;
    this.runtimeMeta.set(profileId, {
      currentUrl: session.currentUrl,
      title: session.title,
      controlMode: 'human_takeover',
      takeoverRequested: session.takeoverRequested,
      takeoverReason: session.takeoverReason,
      lastError: null,
    });
    const active = this.getActiveTab(session);
    if (active) await this.cdpBridge.switchPage(profileId, active.page);
    return this.emitState(profileId)!;
  }

  private updateTakeoverChatCard(
    channelId: string | null,
    messageId: string | null,
    status: 'handed_back' | 'cancelled',
  ): void {
    if (!channelId || !messageId) return;
    const msgs = this.store.listMessages(channelId, 200);
    const msg = msgs.find((m) => m.id === messageId);
    if (!msg || !msg.metadata?.browserTakeover) return;
    const prev = msg.metadata.browserTakeover as BrowserTakeoverCardPayload;
    const updated = this.store.updateMessageMetadata(messageId, {
      ...msg.metadata,
      browserTakeover: {
        ...prev,
        status,
        resolvedAt: new Date().toISOString(),
      } satisfies BrowserTakeoverCardPayload,
    });
    if (updated) {
      this.eventBus.emitEvent({ type: 'message_updated', data: updated });
    }
  }

  async handBack(profileId: string): Promise<BrowserProfileRecord> {
    const sess = this.sessions.get(profileId);
    let freshSnap: BrowserSnapshotResult | undefined;
    if (sess) {
      sess.controlMode = 'agent';
      sess.takeoverRequested = false;
      sess.takeoverReason = null;
      await this.syncPageMeta(profileId, sess);
      const active = this.getActiveTab(sess);
      if (active) {
        try {
          freshSnap = await captureSnapshotWithRefs(active.page);
          sess.refMap.clear();
          for (const el of freshSnap.elements) sess.refMap.set(el.ref, el);
        } catch {
          // ignore snapshot race
        }
      }
    }

    const prevMeta = this.runtimeMeta.get(profileId);
    this.runtimeMeta.set(profileId, {
      currentUrl: sess?.currentUrl ?? prevMeta?.currentUrl ?? null,
      title: sess?.title ?? prevMeta?.title ?? null,
      controlMode: 'agent',
      takeoverRequested: false,
      takeoverReason: null,
      lastError: null,
    });

    const waiter = this.takeoverWaiters.get(profileId);
    if (waiter) {
      this.takeoverWaiters.delete(profileId);
      waiter.cleanup();
      this.updateTakeoverChatCard(waiter.channelId, waiter.messageId, 'handed_back');
      this.store.setAgentStatus(waiter.agentId, 'executing');
      this.eventBus.emitEvent({ type: 'agent_status', data: { agentId: waiter.agentId, status: 'executing' } });
      waiter.resolve({ status: 'handed_back', snapshot: freshSnap });
    }

    this.wakeControlWaiters(profileId);
    return this.emitState(profileId)!;
  }

  abortAgentActions(agentId: string): void {
    for (const [profileId, waiter] of Array.from(this.takeoverWaiters.entries())) {
      if (waiter.agentId !== agentId) continue;
      this.takeoverWaiters.delete(profileId);
      waiter.cleanup();
      this.updateTakeoverChatCard(waiter.channelId, waiter.messageId, 'cancelled');
      waiter.resolve({ status: 'cancelled' });
    }
    for (const [profileId, set] of Array.from(this.controlWaiters.entries())) {
      for (const w of Array.from(set)) {
        if (w.agentId === agentId) {
          w.reject(new Error('Agent stopped by Kill Switch.'));
        }
      }
      if (set.size === 0) this.controlWaiters.delete(profileId);
    }
  }

  abortAllActions(): void {
    for (const [profileId, waiter] of Array.from(this.takeoverWaiters.entries())) {
      this.takeoverWaiters.delete(profileId);
      waiter.cleanup();
      this.updateTakeoverChatCard(waiter.channelId, waiter.messageId, 'cancelled');
      waiter.resolve({ status: 'cancelled' });
    }
    for (const [profileId, set] of Array.from(this.controlWaiters.entries())) {
      for (const w of Array.from(set)) {
        w.reject(new Error('All agents stopped by Stop All Kill Switch.'));
      }
      this.controlWaiters.delete(profileId);
    }
  }

  // -------------------------------------------------------------------------
  // CDP Screencast & Direct Input Forwarding
  // -------------------------------------------------------------------------

  async attachWatcher(
    profileId: string,
    ws: MinimalWebSocket,
    opts?: ScreencastWatcherOptions,
  ): Promise<() => Promise<void>> {
    const sess = this.sessions.get(profileId);
    const activePage = sess ? this.getActiveTab(sess)?.page ?? null : null;
    const detach = await this.cdpBridge.addWatcher(profileId, ws, activePage, opts);
    this.emitState(profileId);
    return async () => {
      await detach();
      this.emitState(profileId);
    };
  }

  async forwardMouse(profileId: string, input: DispatchMouseInput): Promise<void> {
    const sess = this.sessions.get(profileId);
    if (!sess) return;
    if (sess.controlMode !== 'human_takeover') {
      throw new Error('Take Over mode must be active before sending browser mouse input.');
    }
    const active = this.getActiveTab(sess);
    if (!active) return;
    await this.cdpBridge.dispatchMouse(profileId, active.page, input);
  }

  async forwardKey(profileId: string, input: DispatchKeyInput): Promise<void> {
    const sess = this.sessions.get(profileId);
    if (!sess) return;
    if (sess.controlMode !== 'human_takeover') {
      throw new Error('Take Over mode must be active before sending browser keyboard input.');
    }
    const active = this.getActiveTab(sess);
    if (!active) return;
    await this.cdpBridge.dispatchKey(profileId, active.page, input);
  }

  async forwardInsertText(profileId: string, text: string): Promise<void> {
    const sess = this.sessions.get(profileId);
    if (!sess) return;
    if (sess.controlMode !== 'human_takeover') {
      throw new Error('Take Over mode must be active before typing into browser.');
    }
    const active = this.getActiveTab(sess);
    if (!active) return;
    await this.cdpBridge.insertText(profileId, active.page, text);
  }

  // -------------------------------------------------------------------------
  // Tab Management
  // -------------------------------------------------------------------------

  listTabs(profileId: string): BrowserTabRecord[] {
    return this.buildTabRecords(this.sessions.get(profileId));
  }

  async openTab(
    profileId: string,
    opts?: { url?: string; pinned?: boolean; temporary?: boolean },
  ): Promise<{ tab: BrowserTabRecord; profile: BrowserProfileRecord }> {
    const session = await this.ensureSession(profileId, true);
    const page = await session.context.newPage();
    const entry = this.registerTab(profileId, session, page, {
      pinned: opts?.pinned,
      temporary: opts?.temporary ?? !opts?.pinned,
      makeActive: true,
    });
    if (opts?.url) {
      const parsed = validateHttpUrl(opts.url);
      await page.goto(parsed.toString(), { waitUntil: 'domcontentloaded', timeout: 20_000 });
      entry.url = page.url();
      entry.title = await page.title().catch(() => '');
    }
    await this.cdpBridge.switchPage(profileId, page);
    await this.syncPageMeta(profileId, session);
    const profile = this.getProfile(profileId)!;
    const tab = (profile.tabs ?? []).find((t) => t.tabId === entry.tabId)!;
    return { tab, profile };
  }

  async switchTab(
    profileId: string,
    tabId: string,
    opts?: { agentId?: string; signal?: AbortSignal },
  ): Promise<BrowserProfileRecord> {
    if (opts?.agentId) {
      await this.waitUntilAgentControl(profileId, opts.agentId, opts.signal);
    }
    const session = this.sessions.get(profileId);
    if (!session) throw new Error('Browser profile is stopped');
    const target = session.tabs.find((t) => t.tabId === tabId);
    if (!target) throw new Error(`Tab not found: ${tabId}`);
    session.activeTabId = tabId;
    session.refMap.clear();
    await target.page.bringToFront().catch(() => {});
    await this.cdpBridge.switchPage(profileId, target.page);
    await this.syncPageMeta(profileId, session);
    return this.getProfile(profileId)!;
  }

  pinTab(profileId: string, tabId: string, pinned: boolean): BrowserProfileRecord {
    const session = this.sessions.get(profileId);
    if (!session) throw new Error('Browser profile is stopped');
    const target = session.tabs.find((t) => t.tabId === tabId);
    if (!target) throw new Error(`Tab not found: ${tabId}`);
    target.pinned = pinned;
    if (pinned) target.temporary = false;
    return this.emitState(profileId)!;
  }

  async closeTab(profileId: string, tabId?: string): Promise<{ closed: boolean; profile: BrowserProfileRecord | null }> {
    const session = this.sessions.get(profileId);
    if (!session) return { closed: false, profile: this.getProfile(profileId) };
    const target = tabId ? session.tabs.find((t) => t.tabId === tabId) : this.getActiveTab(session);
    if (!target) return { closed: false, profile: this.getProfile(profileId) };
    await target.page.close().catch(() => {});
    await this.syncPageMeta(profileId, session);
    return { closed: true, profile: this.getProfile(profileId) };
  }

  async closeTemporaryTabs(profileId: string): Promise<number> {
    const session = this.sessions.get(profileId);
    if (!session) return 0;
    const targets = session.tabs.filter((t) => t.temporary && !t.pinned);
    for (const t of targets) {
      await t.page.close().catch(() => {});
    }
    await this.syncPageMeta(profileId, session);
    return targets.length;
  }

  async goBack(
    profileId: string,
    opts?: { agentId?: string; signal?: AbortSignal },
  ): Promise<BrowserProfileRecord> {
    const session = await this.ensureSession(profileId, true);
    if (opts?.agentId) {
      await this.waitUntilAgentControl(profileId, opts.agentId, opts.signal);
    }
    const active = this.getActiveTab(session);
    if (active) {
      await active.page.goBack({ waitUntil: 'domcontentloaded', timeout: 10_000 }).catch(() => {});
      session.refMap.clear();
      await this.syncPageMeta(profileId, session);
    }
    return this.getProfile(profileId)!;
  }

  async goForward(profileId: string): Promise<BrowserProfileRecord> {
    const session = await this.ensureSession(profileId, true);
    const active = this.getActiveTab(session);
    if (active) {
      await active.page.goForward({ waitUntil: 'domcontentloaded', timeout: 10_000 }).catch(() => {});
      await this.syncPageMeta(profileId, session);
    }
    return this.getProfile(profileId)!;
  }

  async reload(
    profileId: string,
    opts?: { agentId?: string; signal?: AbortSignal },
  ): Promise<BrowserProfileRecord> {
    const session = await this.ensureSession(profileId, true);
    if (opts?.agentId) {
      await this.waitUntilAgentControl(profileId, opts.agentId, opts.signal);
    }
    const active = this.getActiveTab(session);
    if (active) {
      await active.page.reload({ waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
      session.refMap.clear();
      await this.syncPageMeta(profileId, session);
    }
    return this.getProfile(profileId)!;
  }

  async pressKey(
    profileId: string,
    key: string,
    opts?: { agentId?: string; signal?: AbortSignal },
  ): Promise<{ ok: boolean; key: string; url: string | null; title: string | null }> {
    const cleanKey = key.trim();
    if (!cleanKey) throw new Error('key is required (e.g. "Enter", "Escape", "Tab", "Control+k")');
    const session = await this.ensureSession(profileId, true);
    await this.waitUntilAgentControl(profileId, opts?.agentId, opts?.signal);
    const active = this.getActiveTab(session);
    if (!active) throw new Error('No active browser tab');
    await active.page.keyboard.press(cleanKey);
    session.refMap.clear();
    await this.syncPageMeta(profileId, session);
    return {
      ok: true,
      key: cleanKey,
      url: session.currentUrl ?? null,
      title: session.title ?? null,
    };
  }

  // -------------------------------------------------------------------------
  // Agent Browser Tool Methods (13 Tools + Vault Blind Autofill)
  // -------------------------------------------------------------------------

  async navigate(
    profileId: string,
    rawUrl: string,
    opts?: { agentId?: string; signal?: AbortSignal; bypassControlGate?: boolean },
  ): Promise<{ url: string; title: string; snippet: string }> {
    const parsed = validateHttpUrl(rawUrl);
    const session = await this.ensureSession(profileId, true);
    if (!opts?.bypassControlGate) {
      await this.waitUntilAgentControl(profileId, opts?.agentId, opts?.signal);
    }
    const active = this.getActiveTab(session)!;
    return await this.runWithActionHighlight(
      profileId,
      { actionType: 'navigate', label: `Navigating to ${parsed.hostname}` },
      async () => {
        await active.page.goto(parsed.toString(), { waitUntil: 'domcontentloaded', timeout: 20_000 });
        session.refMap.clear();
        await this.syncPageMeta(profileId, session);
        const snippet = await active.page
          .evaluate(() => (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 1200))
          .catch(() => '');
        return {
          url: session.currentUrl ?? parsed.toString(),
          title: session.title ?? '',
          snippet,
        };
      },
    );
  }

  async snapshot(profileId: string): Promise<BrowserSnapshotResult> {
    const session = await this.ensureSession(profileId, true);
    const active = this.getActiveTab(session)!;
    const snap = await captureSnapshotWithRefs(active.page);
    session.refMap.clear();
    for (const el of snap.elements) {
      session.refMap.set(el.ref, el);
    }
    await this.syncPageMeta(profileId, session);
    return snap;
  }

  async resolveTarget(profileId: string, target: { ref?: string; selector?: string }) {
    const session = await this.ensureSession(profileId, true);
    const active = this.getActiveTab(session)!;
    return await resolveElementTarget(active.page, target, session.refMap);
  }

  getCurrentHostname(profileId: string): string {
    const session = this.sessions.get(profileId);
    const urlStr = session ? this.getActiveTab(session)?.url ?? session.currentUrl : this.runtimeMeta.get(profileId)?.currentUrl;
    if (!urlStr || urlStr === 'about:blank') return '';
    try {
      return new URL(urlStr).hostname.toLowerCase();
    } catch {
      return '';
    }
  }

  async inspectClickTarget(
    profileId: string,
    target: { ref?: string; selector?: string; x?: number; y?: number },
  ): Promise<BrowserTargetInspection> {
    const session = await this.ensureSession(profileId, true);
    const active = this.getActiveTab(session)!;
    if (target.ref?.trim() || target.selector?.trim()) {
      return await inspectLocatorRisk(active.page, { ref: target.ref, selector: target.selector }, session.refMap);
    }
    if (typeof target.x === 'number' && Number.isFinite(target.x) && typeof target.y === 'number' && Number.isFinite(target.y)) {
      return await inspectPointTarget(active.page, target.x, target.y);
    }
    return await inspectPointTarget(active.page, -1, -1);
  }

  async inspectDragTarget(
    profileId: string,
    params: {
      fromRef?: string;
      fromSelector?: string;
      fromX?: number;
      fromY?: number;
      toRef?: string;
      toSelector?: string;
      toX?: number;
      toY?: number;
    },
  ): Promise<{
    riskTier: 'FINANCIAL' | 'DESTRUCTIVE' | 'EXTERNAL_SIDE_EFFECT';
    benignEligible: boolean;
    isCanvasOrMedia: boolean;
    reason: string;
  }> {
    const src = await this.inspectClickTarget(profileId, {
      ref: params.fromRef,
      selector: params.fromSelector,
      x: params.fromX,
      y: params.fromY,
    });
    const dst = await this.inspectClickTarget(profileId, {
      ref: params.toRef,
      selector: params.toSelector,
      x: params.toX,
      y: params.toY,
    });
    const priority = (t: 'FINANCIAL' | 'DESTRUCTIVE' | 'EXTERNAL_SIDE_EFFECT') =>
      t === 'FINANCIAL' ? 3 : t === 'DESTRUCTIVE' ? 2 : 1;
    const highest = priority(src.riskTier) >= priority(dst.riskTier) ? src : dst;
    return {
      riskTier: highest.riskTier,
      benignEligible: Boolean(src.benignEligible && dst.benignEligible && !src.isCanvasOrMedia && !dst.isCanvasOrMedia),
      isCanvasOrMedia: Boolean(src.isCanvasOrMedia || dst.isCanvasOrMedia),
      reason:
        src.benignEligible && dst.benignEligible
          ? `Drag from "${src.label || src.tag}" to "${dst.label || dst.tag}"`
          : !src.benignEligible
            ? src.reason
            : dst.reason,
    };
  }

  async click(
    profileId: string,
    selectorOrTarget:
      | string
      | {
          ref?: string;
          selector?: string;
          x?: number;
          y?: number;
          button?: 'left' | 'right' | 'middle';
          clickCount?: number;
        },
    opts?: { agentId?: string; signal?: AbortSignal },
  ): Promise<{ ok: true; url: string; title: string; label: string }> {
    const session = await this.ensureSession(profileId, true);
    await this.waitUntilAgentControl(profileId, opts?.agentId, opts?.signal);
    const active = this.getActiveTab(session)!;
    const targetObj = typeof selectorOrTarget === 'string' ? { selector: selectorOrTarget } : selectorOrTarget;
    const button = targetObj.button ?? 'left';
    const clickCount =
      typeof targetObj.clickCount === 'number' && Number.isFinite(targetObj.clickCount)
        ? Math.max(1, Math.min(3, Math.round(targetObj.clickCount)))
        : 1;

    if (targetObj.ref?.trim() || targetObj.selector?.trim()) {
      const resolved = await resolveElementTarget(active.page, targetObj, session.refMap);
      return await this.runWithActionHighlight(
        profileId,
        { actionType: 'click', label: `Clicking "${resolved.label.slice(0, 48)}"`, ref: resolved.ref, box: resolved.box },
        async () => {
          await resolved.locator.click({ button, clickCount, timeout: 10_000 });
          await active.page.waitForLoadState('domcontentloaded', { timeout: 5_000 }).catch(() => {});
          await this.syncPageMeta(profileId, session);
          return { ok: true, url: session.currentUrl ?? '', title: session.title ?? '', label: resolved.label };
        },
      );
    }

    if (
      typeof targetObj.x === 'number' &&
      Number.isFinite(targetObj.x) &&
      typeof targetObj.y === 'number' &&
      Number.isFinite(targetObj.y)
    ) {
      const x = Math.round(targetObj.x);
      const y = Math.round(targetObj.y);
      const inspected = await inspectPointTarget(active.page, x, y);
      const label = inspected.label || `(${x}, ${y})`;
      return await this.runWithActionHighlight(
        profileId,
        {
          actionType: 'click',
          label: `Clicking ${label.slice(0, 42)}`,
          box: { x: Math.max(0, x - 10), y: Math.max(0, y - 10), width: 20, height: 20 },
        },
        async () => {
          await active.page.mouse.click(x, y, { button, clickCount });
          await active.page.waitForLoadState('domcontentloaded', { timeout: 5_000 }).catch(() => {});
          await this.syncPageMeta(profileId, session);
          return { ok: true, url: session.currentUrl ?? '', title: session.title ?? '', label };
        },
      );
    }

    throw new Error('browser_click requires either "ref", "selector", or finite "x" and "y" coordinates.');
  }

  async hoverElement(
    profileId: string,
    target: { ref?: string; selector?: string; x?: number; y?: number },
    opts?: { agentId?: string; signal?: AbortSignal },
  ): Promise<{ ok: true; label: string; url: string; title: string }> {
    const session = await this.ensureSession(profileId, true);
    await this.waitUntilAgentControl(profileId, opts?.agentId, opts?.signal);
    const active = this.getActiveTab(session)!;

    if (target.ref?.trim() || target.selector?.trim()) {
      const resolved = await resolveElementTarget(active.page, target, session.refMap);
      return await this.runWithActionHighlight(
        profileId,
        { actionType: 'hover', label: `Hovering "${resolved.label.slice(0, 48)}"`, ref: resolved.ref, box: resolved.box },
        async () => {
          await resolved.locator.hover({ timeout: 10_000 });
          await active.page.waitForTimeout(120);
          await this.syncPageMeta(profileId, session);
          return { ok: true, label: resolved.label, url: session.currentUrl ?? '', title: session.title ?? '' };
        },
      );
    }

    if (typeof target.x === 'number' && Number.isFinite(target.x) && typeof target.y === 'number' && Number.isFinite(target.y)) {
      const x = Math.round(target.x);
      const y = Math.round(target.y);
      return await this.runWithActionHighlight(
        profileId,
        { actionType: 'hover', label: `Hovering (${x}, ${y})`, box: { x: Math.max(0, x - 10), y: Math.max(0, y - 10), width: 20, height: 20 } },
        async () => {
          await active.page.mouse.move(x, y);
          await active.page.waitForTimeout(120);
          await this.syncPageMeta(profileId, session);
          return { ok: true, label: `(${x}, ${y})`, url: session.currentUrl ?? '', title: session.title ?? '' };
        },
      );
    }

    throw new Error('browser_hover requires either "ref", "selector", or finite "x" and "y" coordinates.');
  }

  async dragElement(
    profileId: string,
    params: {
      fromRef?: string;
      fromSelector?: string;
      fromX?: number;
      fromY?: number;
      toRef?: string;
      toSelector?: string;
      toX?: number;
      toY?: number;
      steps?: number;
    },
    opts?: { agentId?: string; signal?: AbortSignal },
  ): Promise<{ ok: true; from: { x: number; y: number }; to: { x: number; y: number }; url: string; title: string }> {
    const session = await this.ensureSession(profileId, true);
    await this.waitUntilAgentControl(profileId, opts?.agentId, opts?.signal);
    const active = this.getActiveTab(session)!;

    const resolvePoint = async (
      ref?: string,
      selector?: string,
      x?: number,
      y?: number,
    ): Promise<{ x: number; y: number; label: string; box: { x: number; y: number; width: number; height: number } | null }> => {
      if (ref?.trim() || selector?.trim()) {
        const resolved = await resolveElementTarget(active.page, { ref, selector }, session.refMap);
        if (!resolved.box) {
          throw new Error(`Could not resolve bounding box for drag target "${resolved.label}".`);
        }
        return {
          x: Math.round(resolved.box.x + resolved.box.width / 2),
          y: Math.round(resolved.box.y + resolved.box.height / 2),
          label: resolved.label,
          box: resolved.box,
        };
      }
      if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) {
        return { x: Math.round(x), y: Math.round(y), label: `(${Math.round(x)}, ${Math.round(y)})`, box: null };
      }
      throw new Error('Drag endpoint requires ref, selector, or finite x/y coordinates.');
    };

    const src = await resolvePoint(params.fromRef, params.fromSelector, params.fromX, params.fromY);
    const dst = await resolvePoint(params.toRef, params.toSelector, params.toX, params.toY);
    const steps =
      typeof params.steps === 'number' && Number.isFinite(params.steps)
        ? Math.max(1, Math.min(30, Math.round(params.steps)))
        : 10;

    return await this.runWithActionHighlight(
      profileId,
      { actionType: 'drag', label: `Dragging "${src.label.slice(0, 24)}" → "${dst.label.slice(0, 24)}"`, box: src.box },
      async () => {
        await active.page.mouse.move(src.x, src.y);
        await active.page.mouse.down();
        await active.page.mouse.move(dst.x, dst.y, { steps });
        await active.page.mouse.up();
        await active.page.waitForTimeout(150);
        await this.syncPageMeta(profileId, session);
        return {
          ok: true,
          from: { x: src.x, y: src.y },
          to: { x: dst.x, y: dst.y },
          url: session.currentUrl ?? '',
          title: session.title ?? '',
        };
      },
    );
  }

  async typeText(
    profileId: string,
    params: { ref?: string; selector?: string; text: string; clear?: boolean; submit?: boolean },
    opts?: { agentId?: string; signal?: AbortSignal },
  ): Promise<{ ok: true; url: string; title: string; label: string }> {
    const session = await this.ensureSession(profileId, true);
    await this.waitUntilAgentControl(profileId, opts?.agentId, opts?.signal);
    const active = this.getActiveTab(session)!;
    const resolved = await resolveElementTarget(active.page, params, session.refMap);

    return await this.runWithActionHighlight(
      profileId,
      { actionType: 'type', label: `Typing into "${resolved.label.slice(0, 40)}"`, ref: resolved.ref, box: resolved.box },
      async () => {
        if (params.clear !== false) {
          await resolved.locator.fill(params.text, { timeout: 10_000 });
        } else {
          await resolved.locator.click({ timeout: 10_000 });
          await active.page.keyboard.type(params.text);
        }
        if (params.submit) {
          await active.page.keyboard.press('Enter');
          await active.page.waitForLoadState('domcontentloaded', { timeout: 5_000 }).catch(() => {});
        }
        await this.syncPageMeta(profileId, session);
        return { ok: true, url: session.currentUrl ?? '', title: session.title ?? '', label: resolved.label };
      },
    );
  }

  async fillFields(
    profileId: string,
    fields: Array<{ ref?: string; selector?: string; value: string }>,
    opts?: { agentId?: string; signal?: AbortSignal; submitTarget?: { ref?: string; selector?: string } },
  ): Promise<{ ok: true; filledCount: number; url: string; title: string }> {
    const session = await this.ensureSession(profileId, true);
    await this.waitUntilAgentControl(profileId, opts?.agentId, opts?.signal);
    const active = this.getActiveTab(session)!;

    let filledCount = 0;
    for (const f of fields) {
      await this.waitUntilAgentControl(profileId, opts?.agentId, opts?.signal);
      const resolved = await resolveElementTarget(active.page, f, session.refMap);
      await this.runWithActionHighlight(
        profileId,
        { actionType: 'fill', label: `Filling "${resolved.label.slice(0, 36)}"`, ref: resolved.ref, box: resolved.box },
        async () => {
          await resolved.locator.fill(f.value, { timeout: 8_000 });
        },
      );
      filledCount += 1;
    }

    if (opts?.submitTarget) {
      const sub = await resolveElementTarget(active.page, opts.submitTarget, session.refMap);
      await this.runWithActionHighlight(
        profileId,
        { actionType: 'click', label: `Submitting "${sub.label.slice(0, 36)}"`, ref: sub.ref, box: sub.box },
        async () => {
          await Promise.allSettled([
            active.page.waitForLoadState('domcontentloaded', { timeout: 6_000 }),
            sub.locator.click({ timeout: 8_000 }),
          ]);
        },
      );
    }

    await this.syncPageMeta(profileId, session);
    return { ok: true, filledCount, url: session.currentUrl ?? '', title: session.title ?? '' };
  }

  async scrollPage(
    profileId: string,
    params: { direction?: 'up' | 'down' | 'top' | 'bottom'; deltaY?: number },
    opts?: { agentId?: string; signal?: AbortSignal },
  ): Promise<{ ok: true; scrollY: number }> {
    const session = await this.ensureSession(profileId, true);
    await this.waitUntilAgentControl(profileId, opts?.agentId, opts?.signal);
    const active = this.getActiveTab(session)!;
    const dir = params.direction ?? 'down';
    const delta = params.deltaY ?? (dir === 'up' ? -600 : 600);

    return await this.runWithActionHighlight(
      profileId,
      { actionType: 'scroll', label: `Scrolling ${dir}` },
      async () => {
        if (dir === 'top') {
          await active.page.evaluate(() => window.scrollTo(0, 0));
        } else if (dir === 'bottom') {
          await active.page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        } else {
          await active.page.mouse.wheel(0, delta);
        }
        await active.page.waitForTimeout(150);
        const scrollY = await active.page.evaluate(() => Math.round(window.scrollY)).catch(() => 0);
        return { ok: true, scrollY };
      },
    );
  }

  async selectOption(
    profileId: string,
    params: { ref?: string; selector?: string; value: string },
    opts?: { agentId?: string; signal?: AbortSignal },
  ): Promise<{ ok: true; selected: string[] }> {
    const session = await this.ensureSession(profileId, true);
    await this.waitUntilAgentControl(profileId, opts?.agentId, opts?.signal);
    const active = this.getActiveTab(session)!;
    const resolved = await resolveElementTarget(active.page, params, session.refMap);

    return await this.runWithActionHighlight(
      profileId,
      { actionType: 'select', label: `Selecting "${params.value}"`, ref: resolved.ref, box: resolved.box },
      async () => {
        const selected = await resolved.locator.selectOption(params.value, { timeout: 8_000 });
        await this.syncPageMeta(profileId, session);
        return { ok: true, selected };
      },
    );
  }

  async uploadFile(
    profileId: string,
    params: { ref?: string; selector?: string; filePath: string },
    opts?: { agentId?: string; signal?: AbortSignal },
  ): Promise<{ ok: true; files: string[] }> {
    const session = await this.ensureSession(profileId, true);
    await this.waitUntilAgentControl(profileId, opts?.agentId, opts?.signal);
    const active = this.getActiveTab(session)!;
    const resolved = await resolveElementTarget(
      active.page,
      { ref: params.ref, selector: params.selector },
      session.refMap,
    );
    return await this.runWithActionHighlight(
      profileId,
      { actionType: 'click', label: `Uploading ${path.basename(params.filePath)}`, ref: resolved.ref, box: resolved.box },
      async () => {
        await resolved.locator.setInputFiles(params.filePath, { timeout: 10_000 });
        return { ok: true as const, files: [params.filePath] };
      },
    );
  }

  getDownloads(profileId: string, limit = 25): BrowserDownloadEntry[] {
    const capped = Math.max(1, Math.min(100, Math.round(limit)));
    return (this.downloadsByProfile.get(profileId) ?? []).slice(0, capped);
  }

  async evaluateScript(
    profileId: string,
    expression: string,
    opts?: { agentId?: string; signal?: AbortSignal },
  ): Promise<{ ok: true; result: unknown }> {
    const session = await this.ensureSession(profileId, true);
    await this.waitUntilAgentControl(profileId, opts?.agentId, opts?.signal);
    const active = this.getActiveTab(session)!;
    return await this.runWithActionHighlight(
      profileId,
      { actionType: 'click', label: 'Evaluating page script' },
      async () => {
        const result = await active.page.evaluate(expression);
        return { ok: true as const, result };
      },
    );
  }

  async waitForCondition(
    profileId: string,
    params: { selector?: string; text?: string; ms?: number; timeoutMs?: number },
  ): Promise<{ ok: true }> {
    const session = await this.ensureSession(profileId, true);
    const active = this.getActiveTab(session)!;
    const timeout = Math.min(Math.max(params.timeoutMs ?? 10_000, 500), 30_000);
    if (params.selector) {
      await active.page.locator(params.selector).first().waitFor({ state: 'visible', timeout });
    } else if (params.text) {
      await active.page.getByText(params.text).first().waitFor({ state: 'visible', timeout });
    } else {
      await active.page.waitForTimeout(Math.min(Math.max(params.ms ?? 1000, 100), 15_000));
    }
    await this.syncPageMeta(profileId, session);
    return { ok: true };
  }

  /**
   * Injects Vault credentials directly into Playwright inputs without EVER returning
   * plaintext passwords, API keys, card numbers, CVVs, or TOTP codes to LLM context or chat history.
   */
  async vaultFill(
    profileId: string,
    params: {
      agentId: string;
      handle: string;
      usernameSelector?: string;
      passwordSelector?: string;
      totpSelector?: string;
      submitSelector?: string;
    },
  ): Promise<{ ok: true; handle: string; domain: string; filled: string[]; url: string; title: string }> {
    const session = await this.ensureSession(profileId, true);
    const active = this.getActiveTab(session)!;
    const currentUrl = active.page.url();
    const hostname = currentUrl && currentUrl !== 'about:blank' ? new URL(currentUrl).hostname : '';
    const creds = this.vault.resolveForRuntime(params.handle, params.agentId, hostname);

    const filled: string[] = [];
    if (params.usernameSelector && creds.username) {
      await active.page.locator(params.usernameSelector).first().fill(creds.username, { timeout: 8000 });
      filled.push('username');
    }
    if (params.passwordSelector && creds.password) {
      await active.page.locator(params.passwordSelector).first().fill(creds.password, { timeout: 8000 });
      filled.push('password');
    }
    if (params.totpSelector && creds.totpCode) {
      await active.page.locator(params.totpSelector).first().fill(creds.totpCode, { timeout: 8000 });
      filled.push('totp');
    }
    if (params.submitSelector) {
      await Promise.allSettled([
        active.page.waitForLoadState('domcontentloaded', { timeout: 6000 }),
        active.page.locator(params.submitSelector).first().click({ timeout: 8000 }),
      ]);
      filled.push('submit');
    }

    await this.syncPageMeta(profileId, session);
    this.emitActivity(params.agentId, 'vault', `Autofilled vault://${creds.handle}`, `${filled.join(', ')} on ${hostname || 'page'}`, 'ok');
    return {
      ok: true,
      handle: creds.handle,
      domain: hostname,
      filled,
      url: session.currentUrl ?? '',
      title: session.title ?? '',
    };
  }

  async vaultFillTotp(
    profileId: string,
    params: { agentId: string; handle: string; target: { ref?: string; selector?: string }; submitTarget?: { ref?: string; selector?: string } },
  ): Promise<{ ok: true; handle: string; domain: string; filled: string[] }> {
    const session = await this.ensureSession(profileId, true);
    const active = this.getActiveTab(session)!;
    const hostname = active.page.url() && active.page.url() !== 'about:blank' ? new URL(active.page.url()).hostname : '';
    const creds = this.vault.resolveForRuntime(params.handle, params.agentId, hostname);
    if (!creds.totpCode) {
      throw new Error(`Vault entry vault://${creds.handle} does not have a TOTP secret configured.`);
    }
    const resolved = await resolveElementTarget(active.page, params.target, session.refMap);
    await resolved.locator.fill(creds.totpCode, { timeout: 8000 });
    const filled = ['totp'];
    if (params.submitTarget) {
      const sub = await resolveElementTarget(active.page, params.submitTarget, session.refMap);
      await Promise.allSettled([
        active.page.waitForLoadState('domcontentloaded', { timeout: 6000 }),
        sub.locator.click({ timeout: 8000 }),
      ]);
      filled.push('submit');
    }
    await this.syncPageMeta(profileId, session);
    this.emitActivity(params.agentId, 'vault', `Autofilled TOTP vault://${creds.handle}`, `on ${hostname || 'page'}`, 'ok');
    return { ok: true, handle: creds.handle, domain: hostname, filled };
  }

  async vaultFillCard(
    profileId: string,
    params: {
      agentId: string;
      handle: string;
      cardholderTarget?: { ref?: string; selector?: string };
      numberTarget?: { ref?: string; selector?: string };
      expMonthTarget?: { ref?: string; selector?: string };
      expYearTarget?: { ref?: string; selector?: string };
      expTarget?: { ref?: string; selector?: string };
      cvvTarget?: { ref?: string; selector?: string };
      zipTarget?: { ref?: string; selector?: string };
    },
  ): Promise<{ ok: true; handle: string; domain: string; filled: string[]; cardLast4: string | null }> {
    const session = await this.ensureSession(profileId, true);
    const active = this.getActiveTab(session)!;
    const hostname = active.page.url() && active.page.url() !== 'about:blank' ? new URL(active.page.url()).hostname : '';
    const creds = this.vault.resolveForRuntime(params.handle, params.agentId, hostname);
    const meta = this.vault.getSafeMetadata(params.handle);
    if (!creds.cardNumber) {
      throw new Error(`Vault entry vault://${creds.handle} does not have a payment card number.`);
    }

    const filled: string[] = [];
    const fillOne = async (target: { ref?: string; selector?: string } | undefined, val: string | undefined, key: string) => {
      if (!target || !val) return;
      const resolved = await resolveElementTarget(active.page, target, session.refMap);
      await resolved.locator.fill(val, { timeout: 8000 });
      filled.push(key);
    };

    await fillOne(params.cardholderTarget, creds.cardholderName, 'cardholderName');
    await fillOne(params.numberTarget, creds.cardNumber, 'cardNumber');
    await fillOne(params.expMonthTarget, creds.cardExpMonth, 'expMonth');
    await fillOne(params.expYearTarget, creds.cardExpYear, 'expYear');
    await fillOne(params.expTarget, meta?.cardExp ?? undefined, 'exp');
    await fillOne(params.cvvTarget, creds.cardCvv, 'cvv');
    await fillOne(params.zipTarget, creds.billingZip, 'billingZip');

    await this.syncPageMeta(profileId, session);
    this.emitActivity(
      params.agentId,
      'vault',
      `Autofilled Card ${meta?.cardBrand ?? 'Card'} •••• ${meta?.cardLast4 ?? '****'}`,
      `vault://${creds.handle} (${filled.join(', ')}) on ${hostname || 'page'}`,
      'ok',
    );
    return {
      ok: true,
      handle: creds.handle,
      domain: hostname,
      filled,
      cardLast4: meta?.cardLast4 ?? null,
    };
  }

  async vaultFillContact(
    profileId: string,
    params: {
      agentId: string;
      handle: string;
      nameTarget?: { ref?: string; selector?: string };
      emailTarget?: { ref?: string; selector?: string };
      phoneTarget?: { ref?: string; selector?: string };
      addressTarget?: { ref?: string; selector?: string };
      cityTarget?: { ref?: string; selector?: string };
      stateTarget?: { ref?: string; selector?: string };
      postalCodeTarget?: { ref?: string; selector?: string };
      countryTarget?: { ref?: string; selector?: string };
    },
  ): Promise<{ ok: true; handle: string; domain: string; filled: string[] }> {
    const session = await this.ensureSession(profileId, true);
    const active = this.getActiveTab(session)!;
    const hostname = active.page.url() && active.page.url() !== 'about:blank' ? new URL(active.page.url()).hostname : '';
    const creds = this.vault.resolveForRuntime(params.handle, params.agentId, hostname);

    const filled: string[] = [];
    const fillOne = async (target: { ref?: string; selector?: string } | undefined, val: string | undefined, key: string) => {
      if (!target || !val) return;
      const resolved = await resolveElementTarget(active.page, target, session.refMap);
      await resolved.locator.fill(val, { timeout: 8000 });
      filled.push(key);
    };

    await fillOne(params.nameTarget, creds.fullName, 'fullName');
    await fillOne(params.emailTarget, creds.email, 'email');
    await fillOne(params.phoneTarget, creds.phone, 'phone');
    await fillOne(params.addressTarget, creds.addressLine1, 'addressLine1');
    await fillOne(params.cityTarget, creds.city, 'city');
    await fillOne(params.stateTarget, creds.state, 'state');
    await fillOne(params.postalCodeTarget, creds.postalCode, 'postalCode');
    await fillOne(params.countryTarget, creds.country, 'country');

    await this.syncPageMeta(profileId, session);
    this.emitActivity(params.agentId, 'vault', `Autofilled contact vault://${creds.handle}`, `${filled.join(', ')} on ${hostname || 'page'}`, 'ok');
    return { ok: true, handle: creds.handle, domain: hostname, filled };
  }

  async captureScreenshot(profileId: string): Promise<Buffer> {
    const session = this.sessions.get(profileId);
    if (!session) {
      const err = new Error('Browser profile is stopped') as Error & { statusCode?: number };
      err.statusCode = 409;
      throw err;
    }
    const active = this.getActiveTab(session);
    if (!active) {
      const err = new Error('No active browser tab') as Error & { statusCode?: number };
      err.statusCode = 409;
      throw err;
    }
    return await active.page.screenshot({ type: 'jpeg', quality: 72 });
  }

  async interact(profileId: string, input: BrowserInteractInput): Promise<BrowserProfileRecord> {
    const session = await this.ensureSession(profileId, true);
    const active = this.getActiveTab(session)!;
    switch (input.action) {
      case 'click':
        await active.page.mouse.click(input.x, input.y);
        break;
      case 'type':
        await active.page.keyboard.type(input.text);
        break;
      case 'key':
        await active.page.keyboard.press(input.key);
        break;
      case 'scroll':
        await active.page.mouse.wheel(0, input.deltaY);
        break;
      case 'navigate': {
        const parsed = validateHttpUrl(input.url);
        await active.page.goto(parsed.toString(), { waitUntil: 'domcontentloaded', timeout: 20_000 });
        break;
      }
    }
    await this.syncPageMeta(profileId, session);
    return this.getProfile(profileId)!;
  }

  requestTakeover(profileId: string, reason: string): BrowserProfileRecord {
    const base = this.store.getBrowserProfile(profileId);
    if (!base) throw new Error(`Browser profile not found: ${profileId}`);
    const sess = this.sessions.get(profileId);
    if (sess) {
      sess.takeoverRequested = true;
      sess.takeoverReason = reason;
      sess.controlMode = 'human_takeover';
      sess.activeAction = null;
    }
    this.runtimeMeta.set(profileId, {
      currentUrl: sess?.currentUrl ?? this.runtimeMeta.get(profileId)?.currentUrl ?? null,
      title: sess?.title ?? this.runtimeMeta.get(profileId)?.title ?? null,
      controlMode: 'human_takeover',
      takeoverRequested: true,
      takeoverReason: reason,
      lastError: null,
    });
    const rec = this.emitState(profileId)!;
    this.eventBus.emitEvent({
      type: 'notification',
      data: {
        id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
        level: 'warning',
        title: `Human Takeover Requested — ${base.name}`,
        body: reason,
        agentId: base.agentId,
        createdAt: new Date().toISOString(),
      },
    });
    return rec;
  }

  /**
   * Agent-requested takeover: flips controlMode to human_takeover, posts an in-chat
   * "Take Over Needed" card, emits a push notification, sets agent status to awaiting_auth,
   * and (unless waitForHandBack === false) pauses the agent turn until the operator clicks Hand Back.
   */
  async requestTakeoverAndWait(
    profileId: string,
    params: {
      agentId: string;
      channelId?: string | null;
      reason: string;
      waitForHandBack?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<{
    ok: boolean;
    status: 'waiting' | 'handed_back' | 'cancelled';
    profile: BrowserProfileRecord;
    snapshot?: BrowserSnapshotResult;
  }> {
    const profile = this.requestTakeover(profileId, params.reason);
    const requestedAt = new Date().toISOString();
    let cardMessageId: string | null = null;

    if (params.channelId) {
      const payload: BrowserTakeoverCardPayload = {
        profileId,
        agentId: params.agentId,
        reason: params.reason,
        url: profile.currentUrl,
        status: 'waiting',
        requestedAt,
      };
      const msg = this.store.createMessage({
        channelId: params.channelId,
        senderType: 'system',
        senderAgentId: params.agentId,
        contentMd: `**Take Over Needed:** ${params.reason}`,
        metadata: { browserTakeover: payload },
      });
      cardMessageId = msg.id;
      this.eventBus.emitEvent({ type: 'message_created', data: msg });
    }

    if (params.waitForHandBack === false) {
      return { ok: true, status: 'waiting', profile };
    }

    this.store.setAgentStatus(params.agentId, 'awaiting_auth');
    this.eventBus.emitEvent({ type: 'agent_status', data: { agentId: params.agentId, status: 'awaiting_auth' } });

    const waitResult = await new Promise<{ status: 'handed_back' | 'cancelled'; snapshot?: BrowserSnapshotResult }>((resolve) => {
      const onAbort = () => {
        const cur = this.takeoverWaiters.get(profileId);
        if (!cur) return;
        this.takeoverWaiters.delete(profileId);
        cur.cleanup();
        this.updateTakeoverChatCard(cur.channelId, cur.messageId, 'cancelled');
        resolve({ status: 'cancelled' });
      };
      const waiter: PendingTakeoverWaiter = {
        agentId: params.agentId,
        channelId: params.channelId ?? null,
        messageId: cardMessageId,
        reason: params.reason,
        url: profile.currentUrl,
        requestedAt,
        resolve,
        cleanup: () => {
          params.signal?.removeEventListener('abort', onAbort);
        },
      };
      this.takeoverWaiters.set(profileId, waiter);
      params.signal?.addEventListener('abort', onAbort, { once: true });
      if (params.signal?.aborted) onAbort();
    });

    return {
      ok: waitResult.status === 'handed_back',
      status: waitResult.status,
      profile: this.getProfile(profileId)!,
      snapshot: waitResult.snapshot,
    };
  }

  async startHeadedTakeover(profileId: string, reason?: string): Promise<BrowserProfileRecord> {
    const prevUrl = this.sessions.get(profileId)?.currentUrl ?? this.runtimeMeta.get(profileId)?.currentUrl ?? null;
    await this.stopProfile(profileId);
    const session = await this.ensureSession(profileId, false);
    const active = this.getActiveTab(session);
    if (active && prevUrl && prevUrl !== 'about:blank') {
      await active.page.goto(prevUrl, { waitUntil: 'domcontentloaded', timeout: 20_000 }).catch(() => {});
    }
    session.takeoverRequested = false;
    session.takeoverReason = reason ?? null;
    session.controlMode = 'human_takeover';
    await this.syncPageMeta(profileId, session);
    return this.getProfile(profileId)!;
  }

  async resumeHeadless(profileId: string): Promise<BrowserProfileRecord> {
    const prevUrl = this.sessions.get(profileId)?.currentUrl ?? this.runtimeMeta.get(profileId)?.currentUrl ?? null;
    await this.stopProfile(profileId);
    this.runtimeMeta.set(profileId, {
      currentUrl: prevUrl,
      title: this.runtimeMeta.get(profileId)?.title ?? null,
      controlMode: 'agent',
      takeoverRequested: false,
      takeoverReason: null,
      lastError: null,
    });
    const session = await this.ensureSession(profileId, true);
    const active = this.getActiveTab(session);
    if (active && prevUrl && prevUrl !== 'about:blank') {
      await active.page.goto(prevUrl, { waitUntil: 'domcontentloaded', timeout: 20_000 }).catch(() => {});
    }
    await this.syncPageMeta(profileId, session);
    this.wakeControlWaiters(profileId);
    return this.getProfile(profileId)!;
  }

  async getOrLaunchSession(profileId: string, headless: boolean): Promise<{ context: BrowserContext; page: Page }> {
    const session = await this.ensureSession(profileId, headless);
    return { context: session.context, page: this.getActiveTab(session)!.page };
  }

  async stopProfile(profileId: string): Promise<BrowserProfileRecord | null> {
    const session = this.sessions.get(profileId);
    if (session) {
      this.runtimeMeta.set(profileId, {
        currentUrl: session.currentUrl,
        title: session.title,
        controlMode: session.controlMode,
        takeoverRequested: session.takeoverRequested,
        takeoverReason: session.takeoverReason,
        lastError: session.lastError,
      });
      this.sessions.delete(profileId);
      await this.cdpBridge.disposeProfile(profileId);
      try {
        if (session.remoteBrowser) {
          await session.remoteBrowser.close();
        } else {
          await session.context.close();
        }
      } catch {
        // ignore
      }
    }
    return this.emitState(profileId);
  }

  async deleteProfile(profileId: string, opts?: { removeDir?: boolean }): Promise<boolean> {
    const base = this.store.getBrowserProfile(profileId);
    await this.stopProfile(profileId);
    this.runtimeMeta.delete(profileId);
    this.store.clearBrowserProfileAssignment(profileId);
    const ok = this.store.deleteBrowserProfile(profileId);
    if (opts?.removeDir && base?.userDataDir) {
      const rootResolved = path.resolve(this.profilesRoot);
      const dirResolved = path.resolve(base.userDataDir);
      if (dirResolved.startsWith(rootResolved + path.sep)) {
        try {
          fs.rmSync(dirResolved, { recursive: true, force: true });
        } catch {
          // Windows Chromium lock release race; allocateUniqueProfile still guarantees isolation.
        }
      }
    }
    return ok;
  }

  async deleteProfileForAgent(agentId: string, opts?: { removeDir?: boolean }): Promise<boolean> {
    const profile = this.store.getBrowserProfileByAgent(agentId);
    if (!profile) return false;
    return await this.deleteProfile(profile.id, opts);
  }

  async dispose(): Promise<void> {
    this.abortAllActions();
    await this.cdpBridge.dispose();
    const ids = Array.from(this.sessions.keys());
    await Promise.allSettled(ids.map((id) => this.stopProfile(id)));
  }
}
