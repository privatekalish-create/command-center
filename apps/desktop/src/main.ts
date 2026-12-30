import path from 'node:path';
import {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  shell,
} from 'electron';
import {
  SESSION_COOKIE_NAME,
  createDaemonApp,
  deriveSessionCookieValue,
  loadConfig,
  type DaemonAppHandle,
} from '@command-center/daemon';
import { createDesktopUpdater } from './updater';
import type { DesktopUpdateState, LocalAutoUpdaterCore } from './updaterCore';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let daemonHandle: DaemonAppHandle | null = null;
let updater: LocalAutoUpdaterCore | null = null;
let notifiedBuildId: string | null = null;
let isQuitting = false;
let didShutdown = false;
let shownTrayNotice = false;
let activeUrl = 'http://127.0.0.1:4040';
let activeDataDir = '';

function showAndFocusWindow(): void {
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function getAssetsDir(): string {
  return path.resolve(__dirname, '..', 'assets');
}

function getWebDistDir(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'web-dist');
  }
  return path.resolve(__dirname, '..', 'web-dist');
}

function getDataDir(): string {
  if (process.env.CC_DATA_DIR) {
    return path.resolve(process.env.CC_DATA_DIR);
  }
  if (app.isPackaged) {
    // Store persistent SQLite DB & agent workspaces under %APPDATA%\Command Center\data
    // so single-file portable .exe never wipes state when its temp unpack folder exits.
    return path.join(app.getPath('userData'), 'data');
  }
  return path.resolve(__dirname, '..', '..', '..', 'data');
}

async function shutdownDaemonGracefully(): Promise<void> {
  updater?.dispose();
  if (daemonHandle && !didShutdown) {
    didShutdown = true;
    const handle = daemonHandle;
    daemonHandle = null;
    await handle.close().catch(() => {});
  }
}

function rebuildTrayMenu(): void {
  if (!tray) return;
  const updateState = updater?.getState();
  const items: Electron.MenuItemConstructorOptions[] = [];

  if (updateState?.status === 'available') {
    items.push(
      {
        label: 'Install Update & Restart',
        click: () => {
          isQuitting = true;
          void updater?.applyUpdateAndRestart(shutdownDaemonGracefully);
        },
      },
      { type: 'separator' },
    );
  }

  items.push(
    {
      label: 'Open Command Center',
      click: () => showAndFocusWindow(),
    },
    {
      label: 'Open in Web Browser',
      click: () => void shell.openExternal(activeUrl),
    },
    {
      label: 'Open Local Data Folder',
      click: () => {
        if (activeDataDir) void shell.openPath(activeDataDir);
      },
    },
    { type: 'separator' },
    {
      label: 'Check for Updates',
      enabled: Boolean(updateState?.supported),
      click: () => {
        void updater?.checkForUpdates().then((st) => {
          if (!Notification.isSupported()) return;
          if (st.status === 'up_to_date') {
            new Notification({
              title: 'Command Center',
              body: 'You are already running the latest build.',
              silent: true,
            }).show();
          } else if (st.status === 'error' && st.message) {
            new Notification({
              title: 'Command Center — Update Check',
              body: st.message,
              silent: true,
            }).show();
          }
        });
      },
    },
    {
      label: 'Auto-Update on Launch',
      type: 'checkbox',
      checked: updateState?.autoUpdateOnLaunch ?? true,
      enabled: Boolean(updateState?.supported),
      click: (menuItem) => {
        updater?.setAutoUpdateOnLaunch(menuItem.checked);
      },
    },
    { type: 'separator' },
    {
      label: 'Quit Command Center',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  );

  tray.setContextMenu(Menu.buildFromTemplate(items));
}

function handleUpdateStateChange(state: DesktopUpdateState): void {
  mainWindow?.webContents.send('cc:update-state', state);
  rebuildTrayMenu();

  if (
    state.status === 'available' &&
    state.availableBuildId &&
    notifiedBuildId !== state.availableBuildId &&
    mainWindow &&
    Notification.isSupported()
  ) {
    notifiedBuildId = state.availableBuildId;
    new Notification({
      title: 'Command Center Update Ready',
      body: "A new build is available. Click 'Update Ready' or reopen Command Center to update.",
      silent: true,
    }).show();
  }
}

function applySpellCheckSettings(win: BrowserWindow | null, enabled: boolean, languages: string[] = []): void {
  if (!win) return;
  const sess = win.webContents.session;
  sess.setSpellCheckerEnabled(enabled);
  if (enabled && Array.isArray(languages) && languages.length > 0) {
    const available = new Set(sess.availableSpellCheckerLanguages);
    const filtered = languages.filter((l) => available.has(l));
    if (filtered.length > 0) {
      sess.setSpellCheckerLanguages(filtered);
    }
  }
}

async function syncDesktopAuthCookie(win: BrowserWindow): Promise<void> {
  try {
    const remoteAccess =
      daemonHandle?.config.remoteAccess ?? loadConfig({ dataDir: activeDataDir }).remoteAccess;
    if (remoteAccess.enabled && remoteAccess.bearerToken) {
      await win.webContents.session.cookies.set({
        url: activeUrl,
        name: SESSION_COOKIE_NAME,
        value: deriveSessionCookieValue(remoteAccess.bearerToken),
        path: '/',
        httpOnly: true,
        sameSite: 'lax',
        expirationDate: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60,
      });
    } else {
      await win.webContents.session.cookies.remove(activeUrl, SESSION_COOKIE_NAME).catch(() => {});
    }
  } catch {
    // ignore cookie sync error — renderer falls back to sign-in prompt if needed
  }
}

function createWindow(): void {
  const iconFile = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  const iconPath = path.join(getAssetsDir(), iconFile);

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 620,
    title: 'Command Center',
    backgroundColor: '#0b0d11',
    autoHideMenuBar: true,
    icon: iconPath,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });

  // Apply persisted spell-check preference (strictly offline built-in Electron dictionaries)
  try {
    const appearance = daemonHandle?.store.getGlobalSettings().appearance;
    const enabled = appearance?.spellCheckEnabled ?? true;
    const langs = appearance?.spellCheckLanguages ?? [];
    applySpellCheckSettings(mainWindow, enabled, langs);
  } catch {
    // ignore if settings unavailable during early boot
  }

  mainWindow.webContents.on('context-menu', (_event, params) => {
    const template: Electron.MenuItemConstructorOptions[] = [];
    if (params.misspelledWord) {
      for (const suggestion of params.dictionarySuggestions.slice(0, 6)) {
        template.push({
          label: suggestion,
          click: () => mainWindow?.webContents.replaceMisspelling(suggestion),
        });
      }
      if (params.dictionarySuggestions.length > 0) {
        template.push({ type: 'separator' });
      }
      template.push({
        label: `Add "${params.misspelledWord}" to dictionary`,
        click: () => mainWindow?.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
      });
      if (params.isEditable || params.selectionText) {
        template.push({ type: 'separator' });
      }
    }
    if (params.isEditable) {
      template.push(
        { role: 'cut', enabled: params.editFlags.canCut },
        { role: 'copy', enabled: params.editFlags.canCopy },
        { role: 'paste', enabled: params.editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll', enabled: params.editFlags.canSelectAll },
      );
    } else if (params.selectionText) {
      template.push({ role: 'copy', enabled: params.editFlags.canCopy });
    }
    if (template.length > 0 && mainWindow) {
      Menu.buildFromTemplate(template).popup({ window: mainWindow });
    }
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(activeUrl)) {
      event.preventDefault();
      if (url.startsWith('http://') || url.startsWith('https://')) {
        void shell.openExternal(url);
      }
    }
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
      if (!shownTrayNotice && Notification.isSupported()) {
        shownTrayNotice = true;
        new Notification({
          title: 'Command Center',
          body: 'Command Center is still running in the background. Right-click the tray icon to quit.',
          silent: true,
        }).show();
      }
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  void syncDesktopAuthCookie(mainWindow).finally(() => {
    void mainWindow?.loadURL(activeUrl);
  });
}

function createTray(): void {
  const trayPath = path.join(getAssetsDir(), 'tray.png');
  const trayImage = nativeImage.createFromPath(trayPath);
  tray = new Tray(trayImage);
  tray.setToolTip('Command Center — Running');
  rebuildTrayMenu();
  tray.on('double-click', () => showAndFocusWindow());
}

async function probeExistingDaemon(host: string, port: number): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(`http://${host}:${port}/api/health`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return false;
    const body = (await res.json()) as { ok?: boolean; service?: string };
    return body.ok === true && body.service === 'command-center-daemon';
  } catch {
    return false;
  }
}


function toLoopbackHost(bindHost: string): string {
  return bindHost === '0.0.0.0' || bindHost === '::' || bindHost === '[::]' ? '127.0.0.1' : bindHost;
}

function normalizeActiveUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (u.hostname === '0.0.0.0' || u.hostname === '::' || u.hostname === '[::]') {
      u.hostname = '127.0.0.1';
    }
    return u.toString().replace(/\/+$/, '');
  } catch {
    return rawUrl.replace('0.0.0.0', '127.0.0.1');
  }
}

async function bootstrap(): Promise<void> {
  nativeTheme.themeSource = 'dark';
  activeDataDir = getDataDir();
  const webDistDir = getWebDistDir();
  const explicitHost = process.env.CC_HOST?.trim() || undefined;
  const explicitPortRaw = process.env.CC_PORT?.trim();
  const parsedExplicitPort = explicitPortRaw ? Number(explicitPortRaw) : undefined;
  const explicitPort =
    parsedExplicitPort !== undefined &&
    Number.isInteger(parsedExplicitPort) &&
    parsedExplicitPort >= 1 &&
    parsedExplicitPort <= 65535
      ? parsedExplicitPort
      : undefined;

  try {
    daemonHandle = await createDaemonApp({
      dataDir: activeDataDir,
      webDistDir,
      ...(explicitHost ? { host: explicitHost } : {}),
      ...(explicitPort !== undefined ? { port: explicitPort } : {}),
      serveWeb: true,
      logger: false,
    });
    activeUrl = normalizeActiveUrl(daemonHandle.url);
    activeDataDir = daemonHandle.dataDir;
  } catch (err) {
    const code = (err as { code?: string })?.code;
    const savedCfg = loadConfig({ dataDir: activeDataDir });
    const effectiveHost = explicitHost ?? savedCfg.host;
    const effectivePort = explicitPort ?? savedCfg.port;
    const probeHost = toLoopbackHost(effectiveHost);
    if (code === 'EADDRINUSE' && (await probeExistingDaemon(probeHost, effectivePort))) {
      activeUrl = `http://${probeHost}:${effectivePort}`;
    } else {
      dialog.showErrorBox(
        'Command Center — Startup Fault',
        `Could not start the local daemon on ${effectiveHost}:${effectivePort}.\n\n${err instanceof Error ? err.message : String(err)}`,
      );
      isQuitting = true;
      app.quit();
      return;
    }
  }

  ipcMain.handle('cc:open-data-folder', async () => {
    if (activeDataDir) await shell.openPath(activeDataDir);
  });

  ipcMain.handle('cc:open-in-browser', async () => {
    await shell.openExternal(activeUrl);
  });

  ipcMain.handle('cc:restart-app', async () => {
    setTimeout(() => {
      void (async () => {
        isQuitting = true;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.destroy();
          mainWindow = null;
        }
        if (tray && !tray.isDestroyed()) {
          tray.destroy();
          tray = null;
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          shutdownDaemonGracefully().catch(() => {}),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 3500);
          }),
        ]);
        if (timer) clearTimeout(timer);
        app.relaunch();
        app.exit(0);
      })();
    }, 80);
  });

  ipcMain.handle('cc:get-update-state', () => updater?.getState() ?? null);
  ipcMain.handle('cc:check-for-updates', async () => (updater ? await updater.checkForUpdates() : null));
  ipcMain.handle('cc:install-update', async () => {
    if (!updater) return false;
    isQuitting = true;
    return await updater.applyUpdateAndRestart(shutdownDaemonGracefully);
  });
  ipcMain.handle('cc:set-auto-update', (_event, enabled: boolean) =>
    updater ? updater.setAutoUpdateOnLaunch(Boolean(enabled)) : null,
  );
  ipcMain.handle('cc:set-zoom-factor', (_event, factor: number) => {
    const safe = Math.max(0.8, Math.min(1.5, Number.isFinite(factor) ? factor : 1));
    mainWindow?.webContents.setZoomFactor(safe);
    return safe;
  });
  ipcMain.handle('cc:set-spellcheck', (_event, enabled: boolean, languages?: string[]) => {
    applySpellCheckSettings(mainWindow, Boolean(enabled), Array.isArray(languages) ? languages : []);
    return { enabled: Boolean(enabled) };
  });
  ipcMain.handle('cc:get-spellcheck-languages', () => {
    return mainWindow?.webContents.session.availableSpellCheckerLanguages ?? [];
  });

  createTray();
  createWindow();
  updater?.startWatching();
}

const singleLock = app.requestSingleInstanceLock();
if (!singleLock) {
  app.quit();
} else if (process.argv.includes('--quit')) {
  // No running instance existed; exit immediately without starting daemon/window.
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (argv.includes('--quit')) {
      isQuitting = true;
      app.quit();
      return;
    }
    showAndFocusWindow();
  });

  app.whenReady().then(async () => {
    updater = createDesktopUpdater(handleUpdateStateChange);
    const updating = await updater.checkAndAutoApplyOnLaunch();
    if (updating) return;
    void bootstrap();
  });

  app.on('activate', () => {
    showAndFocusWindow();
  });

  app.on('before-quit', (event) => {
    isQuitting = true;
    updater?.dispose();
    if (daemonHandle && !didShutdown) {
      didShutdown = true;
      event.preventDefault();
      const handle = daemonHandle;
      daemonHandle = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      void Promise.race([
        handle.close().catch(() => {}),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 3500);
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
        app.quit();
      });
    }
  });

  app.on('window-all-closed', () => {
    // Keep running in the system tray until explicit Quit.
    if (process.platform === 'darwin' && !isQuitting) return;
  });
}
