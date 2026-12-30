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

export interface FirewallNetworkProfile {
  interfaceAlias: string;
  name: string;
  networkCategory: 'Private' | 'Public' | 'DomainAuthenticated' | 'Unknown';
}

export interface FirewallPortStatus {
  supported: boolean;
  port: number;
  ruleExists: boolean;
  ruleEnabled: boolean;
  matchingRuleNames: string[];
  networkProfiles: FirewallNetworkProfile[];
  hasPublicProfile: boolean;
  hasPrivateProfile: boolean;
  error: string | null;
}

export interface AllowFirewallPortResult {
  ok: boolean;
  port: number;
  cancelled?: boolean;
  message: string;
  status?: FirewallPortStatus;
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
  getFirewallPortStatus?: (port?: number) => Promise<FirewallPortStatus>;
  allowFirewallPort?: (port?: number) => Promise<AllowFirewallPortResult>;
  onUpdateState?: (cb: (state: DesktopUpdateState) => void) => () => void;
}

declare global {
  interface Window {
    commandCenterDesktop?: CommandCenterDesktopBridge;
  }
}
