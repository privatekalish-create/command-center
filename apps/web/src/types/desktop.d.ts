export type DesktopUpdateStatus =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'installing'
  | 'unsupported'
  | 'error';

export interface DesktopUpdateState {
  status: DesktopUpdateStatus;
  supported: boolean;
  currentVersion: string;
  currentBuildId: string;
  currentBuiltAt: string;
  availableBuildId: string | null;
  availableBuiltAt: string | null;
  availableVersion: string | null;
  autoUpdateOnLaunch: boolean;
  feedPath: string;
  lastCheckedAt: string | null;
  message: string | null;
}

export interface CommandCenterDesktopBridge {
  isDesktop: boolean;
  appVersion: string;
  openDataFolder: () => Promise<void>;
  openInBrowser: () => Promise<void>;
  restartApp?: () => Promise<void>;
  getUpdateState?: () => Promise<DesktopUpdateState | null>;
  checkForUpdates?: () => Promise<DesktopUpdateState | null>;
  installUpdate?: () => Promise<boolean>;
  setAutoUpdateOnLaunch?: (enabled: boolean) => Promise<DesktopUpdateState | null>;
  setZoomFactor?: (factor: number) => Promise<number>;
  setSpellCheck?: (enabled: boolean, languages?: string[]) => Promise<{ enabled: boolean }>;
  getSpellCheckLanguages?: () => Promise<string[]>;
  onUpdateState?: (cb: (state: DesktopUpdateState) => void) => () => void;
}

declare global {
  interface Window {
    commandCenterDesktop?: CommandCenterDesktopBridge;
  }
}
