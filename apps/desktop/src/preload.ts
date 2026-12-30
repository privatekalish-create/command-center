import { contextBridge, ipcRenderer } from 'electron';

declare const __APP_VERSION__: string | undefined;

contextBridge.exposeInMainWorld('commandCenterDesktop', {
  isDesktop: true,
  appVersion: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.6.0',
  openDataFolder: (): Promise<void> => ipcRenderer.invoke('cc:open-data-folder'),
  openInBrowser: (): Promise<void> => ipcRenderer.invoke('cc:open-in-browser'),
  restartApp: (): Promise<void> => ipcRenderer.invoke('cc:restart-app'),
  getUpdateState: () => ipcRenderer.invoke('cc:get-update-state'),
  checkForUpdates: () => ipcRenderer.invoke('cc:check-for-updates'),
  installUpdate: () => ipcRenderer.invoke('cc:install-update'),
  setAutoUpdateOnLaunch: (enabled: boolean) => ipcRenderer.invoke('cc:set-auto-update', enabled),
  setZoomFactor: (factor: number): Promise<number> => ipcRenderer.invoke('cc:set-zoom-factor', factor),
  setSpellCheck: (enabled: boolean, languages?: string[]): Promise<{ enabled: boolean }> =>
    ipcRenderer.invoke('cc:set-spellcheck', enabled, languages ?? []),
  getSpellCheckLanguages: (): Promise<string[]> => ipcRenderer.invoke('cc:get-spellcheck-languages'),
  getFirewallPortStatus: (port?: number) => ipcRenderer.invoke('cc:get-firewall-port-status', port),
  allowFirewallPort: (port?: number) => ipcRenderer.invoke('cc:allow-firewall-port', port),
  onUpdateState: (cb: (state: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: unknown) => cb(state);
    ipcRenderer.on('cc:update-state', handler);
    return () => {
      ipcRenderer.removeListener('cc:update-state', handler);
    };
  },
});
