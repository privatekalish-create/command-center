import type { CDPSession, Page } from 'playwright-core';

export interface MinimalWebSocket {
  readonly readyState: number;
  readonly bufferedAmount?: number;
  send(data: string): void;
}

export interface ScreencastWatcherOptions {
  mobile?: boolean;
  maxWidth?: number;
  maxHeight?: number;
}

interface WatcherEntry {
  ws: MinimalWebSocket;
  mobile: boolean;
  maxWidth: number;
  maxHeight: number;
}

interface ProfileCdpState {
  watchers: Set<WatcherEntry>;
  cdp: CDPSession | null;
  page: Page | null;
  screencastActive: boolean;
  currentQuality: number;
  currentEveryNth: number;
  lastFrame: { data: string; width: number; height: number; timestamp: string } | null;
}

export interface DispatchMouseInput {
  eventType: 'mousePressed' | 'mouseReleased' | 'mouseMoved' | 'mouseWheel';
  x: number;
  y: number;
  button?: 'none' | 'left' | 'middle' | 'right';
  clickCount?: number;
  deltaX?: number;
  deltaY?: number;
  modifiers?: number;
}

export interface DispatchKeyInput {
  eventType: 'keyDown' | 'keyUp' | 'rawKeyDown' | 'char';
  key: string;
  code?: string;
  text?: string;
  windowsVirtualKeyCode?: number;
  modifiers?: number;
}

const WS_OPEN = 1;

export class CdpScreencastBridge {
  private profiles = new Map<string, ProfileCdpState>();
  private maxQuality = 72;
  private maxFps = 15;

  setQualityLimits(limits: { maxQuality?: number; maxFps?: number }): void {
    if (typeof limits.maxQuality === 'number' && Number.isFinite(limits.maxQuality)) {
      this.maxQuality = Math.max(20, Math.min(95, Math.round(limits.maxQuality)));
    }
    if (typeof limits.maxFps === 'number' && Number.isFinite(limits.maxFps)) {
      this.maxFps = Math.max(1, Math.min(30, Math.round(limits.maxFps)));
    }
    for (const st of this.profiles.values()) {
      if (st.screencastActive && st.watchers.size > 0) {
        void this.restartScreencast(st, this.pickAdaptiveParams(st));
      }
    }
  }

  private getOrCreate(profileId: string): ProfileCdpState {
    let st = this.profiles.get(profileId);
    if (!st) {
      st = {
        watchers: new Set(),
        cdp: null,
        page: null,
        screencastActive: false,
        currentQuality: 72,
        currentEveryNth: 1,
        lastFrame: null,
      };
      this.profiles.set(profileId, st);
    }
    return st;
  }

  getWatcherCount(profileId: string): number {
    return this.profiles.get(profileId)?.watchers.size ?? 0;
  }

  broadcast(profileId: string, payload: Record<string, unknown>): void {
    const st = this.profiles.get(profileId);
    if (!st || st.watchers.size === 0) return;
    const raw = JSON.stringify(payload);
    for (const w of st.watchers) {
      if (w.ws.readyState === WS_OPEN) {
        try {
          w.ws.send(raw);
        } catch {
          // ignore closed socket race
        }
      }
    }
  }

  private pickAdaptiveParams(st: ProfileCdpState): { quality: number; everyNthFrame: number; maxWidth: number; maxHeight: number } {
    let anyMobile = false;
    let anyBackpressured = false;
    let maxW = 1280;
    let maxH = 800;
    for (const w of st.watchers) {
      if (w.mobile) anyMobile = true;
      if ((w.ws.bufferedAmount ?? 0) > 256_000) anyBackpressured = true;
      if (w.maxWidth > 0) maxW = Math.max(maxW, Math.min(1280, w.maxWidth));
      if (w.maxHeight > 0) maxH = Math.max(maxH, Math.min(800, w.maxHeight));
    }
    const baseEveryNth = this.maxFps <= 5 ? 4 : this.maxFps <= 10 ? 2 : 1;
    if (anyMobile || anyBackpressured) {
      return {
        quality: Math.min(this.maxQuality, 48),
        everyNthFrame: Math.max(baseEveryNth, 2),
        maxWidth: Math.min(maxW, 1024),
        maxHeight: Math.min(maxH, 640),
      };
    }
    return { quality: this.maxQuality, everyNthFrame: baseEveryNth, maxWidth: 1280, maxHeight: 800 };
  }

  private async ensureCdpSession(profileId: string, page: Page): Promise<CDPSession> {
    const st = this.getOrCreate(profileId);
    if (st.cdp && st.page === page) {
      return st.cdp;
    }
    await this.detachCdp(st);
    const cdp = await page.context().newCDPSession(page);
    st.cdp = cdp;
    st.page = page;
    cdp.on('Page.screencastFrame', async (ev: { data: string; metadata?: { deviceWidth?: number; deviceHeight?: number }; sessionId: number }) => {
      try {
        await cdp.send('Page.screencastFrameAck', { sessionId: ev.sessionId });
      } catch {
        // page may have closed
      }
      const framePayload = {
        data: ev.data,
        width: Math.round(ev.metadata?.deviceWidth ?? 1280),
        height: Math.round(ev.metadata?.deviceHeight ?? 800),
        timestamp: new Date().toISOString(),
      };
      st.lastFrame = framePayload;
      this.broadcast(profileId, { type: 'frame', ...framePayload });

      // Adaptive throttle check
      const desired = this.pickAdaptiveParams(st);
      if (
        st.screencastActive &&
        (desired.quality !== st.currentQuality || desired.everyNthFrame !== st.currentEveryNth)
      ) {
        void this.restartScreencast(st, desired);
      }
    });
    return cdp;
  }

  private async detachCdp(st: ProfileCdpState): Promise<void> {
    if (st.cdp) {
      const old = st.cdp;
      st.cdp = null;
      st.page = null;
      st.screencastActive = false;
      try {
        await old.send('Page.stopScreencast');
      } catch {
        // ignore
      }
      try {
        await old.detach();
      } catch {
        // ignore
      }
    }
  }

  private async restartScreencast(
    st: ProfileCdpState,
    params: { quality: number; everyNthFrame: number; maxWidth: number; maxHeight: number },
  ): Promise<void> {
    if (!st.cdp || st.watchers.size === 0) return;
    try {
      st.currentQuality = params.quality;
      st.currentEveryNth = params.everyNthFrame;
      await st.cdp.send('Page.stopScreencast').catch(() => {});
      await st.cdp.send('Page.startScreencast', {
        format: 'jpeg',
        quality: params.quality,
        maxWidth: params.maxWidth,
        maxHeight: params.maxHeight,
        everyNthFrame: params.everyNthFrame,
      });
      st.screencastActive = true;
    } catch {
      st.screencastActive = false;
    }
  }

  private async startScreencastIfNeeded(profileId: string, page: Page): Promise<void> {
    const st = this.getOrCreate(profileId);
    if (st.watchers.size === 0) return;
    const cdp = await this.ensureCdpSession(profileId, page);
    const params = this.pickAdaptiveParams(st);
    st.currentQuality = params.quality;
    st.currentEveryNth = params.everyNthFrame;

    if (!st.screencastActive) {
      try {
        await cdp.send('Page.startScreencast', {
          format: 'jpeg',
          quality: params.quality,
          maxWidth: params.maxWidth,
          maxHeight: params.maxHeight,
          everyNthFrame: params.everyNthFrame,
        });
        st.screencastActive = true;
      } catch {
        st.screencastActive = false;
      }
    }

    // Push an immediate frame so newly opened panels don't wait for a page repaint.
    try {
      const snap = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: params.quality });
      if (snap?.data) {
        const framePayload = {
          data: snap.data,
          width: 1280,
          height: 800,
          timestamp: new Date().toISOString(),
        };
        st.lastFrame = framePayload;
        this.broadcast(profileId, { type: 'frame', ...framePayload });
      }
    } catch {
      // ignore if page is navigating/closing
    }
  }

  async addWatcher(
    profileId: string,
    ws: MinimalWebSocket,
    activePage: Page | null,
    opts?: ScreencastWatcherOptions,
  ): Promise<() => Promise<void>> {
    const st = this.getOrCreate(profileId);
    const entry: WatcherEntry = {
      ws,
      mobile: Boolean(opts?.mobile),
      maxWidth: opts?.maxWidth ?? 1280,
      maxHeight: opts?.maxHeight ?? 800,
    };
    const wasEmpty = st.watchers.size === 0;
    st.watchers.add(entry);

    if (st.lastFrame && ws.readyState === WS_OPEN && !wasEmpty) {
      try {
        ws.send(JSON.stringify({ type: 'frame', ...st.lastFrame }));
      } catch {
        // ignore
      }
    }

    if (activePage) {
      if (wasEmpty || st.page !== activePage || !st.screencastActive) {
        await this.startScreencastIfNeeded(profileId, activePage).catch(() => {});
      }
    }

    return async () => {
      await this.removeWatcher(profileId, entry);
    };
  }

  updateWatcherOptions(profileId: string, ws: MinimalWebSocket, opts: ScreencastWatcherOptions): void {
    const st = this.profiles.get(profileId);
    if (!st) return;
    for (const w of st.watchers) {
      if (w.ws === ws) {
        if (opts.mobile !== undefined) w.mobile = opts.mobile;
        if (opts.maxWidth !== undefined) w.maxWidth = opts.maxWidth;
        if (opts.maxHeight !== undefined) w.maxHeight = opts.maxHeight;
      }
    }
    const desired = this.pickAdaptiveParams(st);
    if (st.screencastActive && (desired.quality !== st.currentQuality || desired.everyNthFrame !== st.currentEveryNth)) {
      void this.restartScreencast(st, desired);
    }
  }

  private async removeWatcher(profileId: string, entry: WatcherEntry): Promise<void> {
    const st = this.profiles.get(profileId);
    if (!st) return;
    st.watchers.delete(entry);
    if (st.watchers.size === 0 && st.cdp) {
      st.screencastActive = false;
      try {
        await st.cdp.send('Page.stopScreencast');
      } catch {
        // ignore
      }
    }
  }

  async switchPage(profileId: string, page: Page | null): Promise<void> {
    const st = this.profiles.get(profileId);
    if (!st) return;
    if (!page) {
      await this.detachCdp(st);
      return;
    }
    if (st.page === page && st.cdp) return;
    await this.detachCdp(st);
    if (st.watchers.size > 0) {
      await this.startScreencastIfNeeded(profileId, page).catch(() => {});
    }
  }

  async dispatchMouse(profileId: string, page: Page, input: DispatchMouseInput): Promise<void> {
    const cdp = await this.ensureCdpSession(profileId, page);
    await cdp.send('Input.dispatchMouseEvent', {
      type: input.eventType,
      x: Math.round(input.x),
      y: Math.round(input.y),
      button: input.button ?? 'none',
      clickCount: input.clickCount ?? (input.eventType === 'mousePressed' || input.eventType === 'mouseReleased' ? 1 : 0),
      deltaX: input.deltaX ?? 0,
      deltaY: input.deltaY ?? 0,
      modifiers: input.modifiers ?? 0,
    });
  }

  async dispatchKey(profileId: string, page: Page, input: DispatchKeyInput): Promise<void> {
    const cdp = await this.ensureCdpSession(profileId, page);
    await cdp.send('Input.dispatchKeyEvent', {
      type: input.eventType,
      key: input.key,
      code: input.code,
      text: input.text,
      windowsVirtualKeyCode: input.windowsVirtualKeyCode,
      modifiers: input.modifiers ?? 0,
    });
  }

  async insertText(profileId: string, page: Page, text: string): Promise<void> {
    const cdp = await this.ensureCdpSession(profileId, page);
    await cdp.send('Input.insertText', { text });
  }

  async disposeProfile(profileId: string): Promise<void> {
    const st = this.profiles.get(profileId);
    if (!st) return;
    await this.detachCdp(st);
    st.watchers.clear();
    this.profiles.delete(profileId);
  }

  async dispose(): Promise<void> {
    for (const id of Array.from(this.profiles.keys())) {
      await this.disposeProfile(id);
    }
  }
}
