import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface BuildInfo {
  version: string;
  buildId: string;
  builtAt: string;
  contentHash: string;
  defaultFeedPath: string;
}

export interface ReleaseFeed {
  version: string;
  buildId: string;
  builtAt: string;
  contentHash?: string;
  installerFile: string;
  installerPath: string;
  installerSha256: string;
  installerSizeBytes: number;
}

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'installing'
  | 'unsupported'
  | 'error';

export interface DesktopUpdateState {
  status: UpdateStatus;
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

export interface UpdaterSettings {
  autoUpdateOnLaunch: boolean;
  feedPath?: string;
}

export interface AttemptRecord {
  targetBuildId: string;
  fromBuildId: string;
  attemptedAt: string;
}

export interface LaunchInstallerParams {
  installerPath: string;
  installedExe: string;
  installDir: string;
  targetBuildId: string;
  fromBuildId: string;
}

export interface LocalAutoUpdaterOptions {
  buildInfo: BuildInfo;
  userDataDir: string;
  installedExe: string;
  supported: boolean;
  envFeedPath?: string;
  cooldownMs?: number;
  pollIntervalMs?: number;
  onLaunchInstaller?: (params: LaunchInstallerParams) => Promise<void> | void;
  onStateChange?: (state: DesktopUpdateState) => void;
}

const DEFAULT_COOLDOWN_MS = 300_000;
const DEFAULT_POLL_MS = 300_000;

export function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((part) => {
        const n = Number.parseInt(part, 10);
        return Number.isFinite(n) && n >= 0 ? n : 0;
      });
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export function readBuildInfo(distDir: string): BuildInfo {
  const filePath = path.join(distDir, 'build-info.json');
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<BuildInfo>;
      if (
        parsed.version &&
        parsed.buildId &&
        parsed.builtAt &&
        typeof parsed.defaultFeedPath === 'string'
      ) {
        return {
          version: parsed.version,
          buildId: parsed.buildId,
          builtAt: parsed.builtAt,
          contentHash: parsed.contentHash ?? '',
          defaultFeedPath: parsed.defaultFeedPath,
        };
      }
    }
  } catch {
    // fall through to dev fallback
  }
  let fallbackVersion = '0.6.0';
  try {
    const pkgPath = path.resolve(distDir, '..', 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
      if (pkg.version) fallbackVersion = pkg.version;
    }
  } catch {
    // ignore
  }
  return {
    version: fallbackVersion,
    buildId: `${fallbackVersion}-dev`,
    builtAt: new Date(0).toISOString(),
    contentHash: '',
    defaultFeedPath: path.resolve(distDir, '..', '..', '..', 'release', 'latest-build.json'),
  };
}

function psEscapeSingleQuoted(value: string): string {
  return value.replace(/'/g, "''");
}

export function buildWindowsUpdaterScript(params: {
  parentPid: number;
  installedExe: string;
  installDir: string;
  installerPath: string;
  logPath: string;
  targetBuildId: string;
}): string {
  const installedExe = psEscapeSingleQuoted(params.installedExe);
  const installDir = psEscapeSingleQuoted(params.installDir);
  const installerPath = psEscapeSingleQuoted(params.installerPath);
  const logPath = psEscapeSingleQuoted(params.logPath);
  const targetBuildId = psEscapeSingleQuoted(params.targetBuildId);

  return `$ErrorActionPreference = 'SilentlyContinue'
$ParentPid = ${params.parentPid}
$InstalledExe = '${installedExe}'
$InstallDir = '${installDir}'
$InstallerPath = '${installerPath}'
$LogPath = '${logPath}'
$TargetBuildId = '${targetBuildId}'

function Write-UpdateLog([string]$Msg) {
  $ts = (Get-Date).ToUniversalTime().ToString('o')
  Add-Content -LiteralPath $LogPath -Value "[$ts] $Msg" -ErrorAction SilentlyContinue
}

$deadline = (Get-Date).AddSeconds(20)
while ((Get-Date) -lt $deadline) {
  $parentAlive = Get-Process -Id $ParentPid -ErrorAction SilentlyContinue
  $matching = Get-CimInstance Win32_Process -Filter "Name = 'Command Center.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -and ($_.ExecutablePath.ToLowerInvariant() -eq $InstalledExe.ToLowerInvariant()) }
  if (-not $parentAlive -and -not $matching) {
    break
  }
  Start-Sleep -Milliseconds 250
}

Start-Sleep -Milliseconds 400
Write-UpdateLog "Starting silent update to $TargetBuildId from $InstallerPath"

$proc = Start-Process -FilePath $InstallerPath -ArgumentList "/S /currentuser /D=$InstallDir" -Wait -PassThru -WindowStyle Hidden
$exitCode = if ($proc) { $proc.ExitCode } else { -1 }
Write-UpdateLog "Installer finished with exitCode=$exitCode for $TargetBuildId"

Start-Sleep -Milliseconds 300
if (Test-Path -LiteralPath $InstalledExe) {
  Start-Process -FilePath $InstalledExe
  Write-UpdateLog "Relaunched $InstalledExe"
} else {
  Write-UpdateLog "ERROR: Installed executable missing at $InstalledExe"
}

Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
`;
}

function isValidReleaseFeed(raw: unknown): raw is ReleaseFeed {
  if (!raw || typeof raw !== 'object') return false;
  const f = raw as Record<string, unknown>;
  return (
    typeof f.version === 'string' &&
    typeof f.buildId === 'string' &&
    typeof f.builtAt === 'string' &&
    typeof f.installerFile === 'string' &&
    typeof f.installerPath === 'string' &&
    typeof f.installerSha256 === 'string' &&
    f.installerSha256.length >= 32
  );
}

export class LocalAutoUpdaterCore {
  private readonly settingsPath: string;
  private readonly attemptPath: string;
  private readonly cooldownMs: number;
  private readonly pollIntervalMs: number;
  private settings: UpdaterSettings;
  private state: DesktopUpdateState;
  private pendingFeed: ReleaseFeed | null = null;
  private pendingInstallerPath: string | null = null;
  private watcher: fs.FSWatcher | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private checkInFlight: Promise<DesktopUpdateState> | null = null;

  constructor(private readonly opts: LocalAutoUpdaterOptions) {
    this.settingsPath = path.join(opts.userDataDir, 'updater-settings.json');
    this.attemptPath = path.join(opts.userDataDir, 'updater-attempt.json');
    this.cooldownMs = opts.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.pollIntervalMs = opts.pollIntervalMs ?? DEFAULT_POLL_MS;
    this.settings = this.loadSettings();

    const feedPath = this.getEffectiveFeedPath();
    this.state = {
      status: opts.supported ? 'idle' : 'unsupported',
      supported: opts.supported,
      currentVersion: opts.buildInfo.version,
      currentBuildId: opts.buildInfo.buildId,
      currentBuiltAt: opts.buildInfo.builtAt,
      availableBuildId: null,
      availableBuiltAt: null,
      availableVersion: null,
      autoUpdateOnLaunch: this.settings.autoUpdateOnLaunch,
      feedPath,
      lastCheckedAt: null,
      message: opts.supported ? null : 'Auto-update applies only to the installed Windows app.',
    };
  }

  getEffectiveFeedPath(): string {
    return this.opts.envFeedPath || this.settings.feedPath || this.opts.buildInfo.defaultFeedPath;
  }

  getState(): DesktopUpdateState {
    return { ...this.state };
  }

  private emit(): void {
    this.opts.onStateChange?.(this.getState());
  }

  private loadSettings(): UpdaterSettings {
    try {
      if (fs.existsSync(this.settingsPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8')) as Partial<UpdaterSettings>;
        return {
          autoUpdateOnLaunch:
            typeof parsed.autoUpdateOnLaunch === 'boolean' ? parsed.autoUpdateOnLaunch : true,
          feedPath: typeof parsed.feedPath === 'string' && parsed.feedPath.trim() ? parsed.feedPath : undefined,
        };
      }
    } catch {
      // ignore corrupted settings file
    }
    return { autoUpdateOnLaunch: true };
  }

  private saveSettings(): void {
    fs.mkdirSync(path.dirname(this.settingsPath), { recursive: true });
    fs.writeFileSync(this.settingsPath, JSON.stringify(this.settings, null, 2) + '\n', 'utf8');
  }

  private readAttempt(): AttemptRecord | null {
    try {
      if (fs.existsSync(this.attemptPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.attemptPath, 'utf8')) as Partial<AttemptRecord>;
        if (parsed.targetBuildId && parsed.fromBuildId && parsed.attemptedAt) {
          return {
            targetBuildId: parsed.targetBuildId,
            fromBuildId: parsed.fromBuildId,
            attemptedAt: parsed.attemptedAt,
          };
        }
      }
    } catch {
      // ignore
    }
    return null;
  }

  private writeAttempt(targetBuildId: string): void {
    const rec: AttemptRecord = {
      targetBuildId,
      fromBuildId: this.opts.buildInfo.buildId,
      attemptedAt: new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(this.attemptPath), { recursive: true });
    fs.writeFileSync(this.attemptPath, JSON.stringify(rec, null, 2) + '\n', 'utf8');
  }

  setAutoUpdateOnLaunch(enabled: boolean): DesktopUpdateState {
    this.settings = { ...this.settings, autoUpdateOnLaunch: Boolean(enabled) };
    this.saveSettings();
    this.state = { ...this.state, autoUpdateOnLaunch: this.settings.autoUpdateOnLaunch };
    this.emit();
    return this.getState();
  }

  async checkForUpdates(): Promise<DesktopUpdateState> {
    if (this.checkInFlight) return this.checkInFlight;
    this.checkInFlight = this.runCheck().finally(() => {
      this.checkInFlight = null;
    });
    return this.checkInFlight;
  }

  private async runCheck(): Promise<DesktopUpdateState> {
    const feedPath = this.getEffectiveFeedPath();
    if (!this.opts.supported) {
      this.state = {
        ...this.state,
        status: 'unsupported',
        feedPath,
        message: 'Auto-update applies only to the installed Windows app.',
      };
      this.emit();
      return this.getState();
    }

    this.state = { ...this.state, status: 'checking', feedPath, message: null };
    this.emit();

    const now = new Date().toISOString();

    if (!feedPath || !fs.existsSync(feedPath)) {
      this.pendingFeed = null;
      this.pendingInstallerPath = null;
      this.state = {
        ...this.state,
        status: 'up_to_date',
        availableBuildId: null,
        availableBuiltAt: null,
        availableVersion: null,
        lastCheckedAt: now,
        message: feedPath ? 'No local release feed found' : 'No local release feed configured',
      };
      this.emit();
      return this.getState();
    }

    let feed: unknown;
    try {
      feed = JSON.parse(fs.readFileSync(feedPath, 'utf8'));
    } catch (err) {
      this.pendingFeed = null;
      this.pendingInstallerPath = null;
      this.state = {
        ...this.state,
        status: 'error',
        lastCheckedAt: now,
        message: `Invalid update feed JSON: ${err instanceof Error ? err.message : String(err)}`,
      };
      this.emit();
      return this.getState();
    }

    if (!isValidReleaseFeed(feed)) {
      this.pendingFeed = null;
      this.pendingInstallerPath = null;
      this.state = {
        ...this.state,
        status: 'error',
        lastCheckedAt: now,
        message: 'Update feed is missing required metadata fields.',
      };
      this.emit();
      return this.getState();
    }

    const semverCmp = compareSemver(feed.version, this.opts.buildInfo.version);
    if (semverCmp < 0) {
      this.pendingFeed = null;
      this.pendingInstallerPath = null;
      this.state = {
        ...this.state,
        status: 'up_to_date',
        availableBuildId: null,
        availableBuiltAt: null,
        availableVersion: null,
        lastCheckedAt: now,
        message: 'Local release feed version is older than the running build.',
      };
      this.emit();
      return this.getState();
    }

    if (semverCmp === 0) {
      if (feed.buildId === this.opts.buildInfo.buildId) {
        this.pendingFeed = null;
        this.pendingInstallerPath = null;
        this.state = {
          ...this.state,
          status: 'up_to_date',
          availableBuildId: null,
          availableBuiltAt: null,
          availableVersion: null,
          lastCheckedAt: now,
          message: 'Already running the latest build.',
        };
        this.emit();
        return this.getState();
      }

      const feedTime = Date.parse(feed.builtAt);
      const currentTime = Date.parse(this.opts.buildInfo.builtAt);
      if (!Number.isNaN(feedTime) && !Number.isNaN(currentTime) && feedTime <= currentTime) {
        this.pendingFeed = null;
        this.pendingInstallerPath = null;
        this.state = {
          ...this.state,
          status: 'up_to_date',
          availableBuildId: null,
          availableBuiltAt: null,
          availableVersion: null,
          lastCheckedAt: now,
          message: 'Local release feed is older than the running build.',
        };
        this.emit();
        return this.getState();
      }
    }

    const siblingInstaller = path.join(path.dirname(feedPath), feed.installerFile);
    const resolvedInstaller = fs.existsSync(siblingInstaller) ? siblingInstaller : feed.installerPath;

    if (!resolvedInstaller.toLowerCase().endsWith('.exe') || !fs.existsSync(resolvedInstaller)) {
      this.pendingFeed = null;
      this.pendingInstallerPath = null;
      this.state = {
        ...this.state,
        status: 'error',
        lastCheckedAt: now,
        message: `Installer not found: ${resolvedInstaller}`,
      };
      this.emit();
      return this.getState();
    }

    let actualHash = '';
    try {
      actualHash = await computeFileSha256(resolvedInstaller);
    } catch (err) {
      this.pendingFeed = null;
      this.pendingInstallerPath = null;
      this.state = {
        ...this.state,
        status: 'error',
        lastCheckedAt: now,
        message: `Could not hash installer: ${err instanceof Error ? err.message : String(err)}`,
      };
      this.emit();
      return this.getState();
    }

    if (actualHash.toLowerCase() !== feed.installerSha256.toLowerCase()) {
      this.pendingFeed = null;
      this.pendingInstallerPath = null;
      this.state = {
        ...this.state,
        status: 'error',
        lastCheckedAt: now,
        message: 'Update checksum mismatch (build may still be writing).',
      };
      this.emit();
      return this.getState();
    }

    this.pendingFeed = feed;
    this.pendingInstallerPath = resolvedInstaller;
    this.state = {
      ...this.state,
      status: 'available',
      availableBuildId: feed.buildId,
      availableBuiltAt: feed.builtAt,
      availableVersion: feed.version,
      lastCheckedAt: now,
      message: `Version v${feed.version} (${feed.buildId}) is ready to install.`,
    };
    this.emit();
    return this.getState();
  }

  async checkAndAutoApplyOnLaunch(beforeExit?: () => Promise<void>): Promise<boolean> {
    const state = await this.checkForUpdates();
    if (state.status !== 'available' || !this.settings.autoUpdateOnLaunch || !this.pendingFeed) {
      return false;
    }

    const lastAttempt = this.readAttempt();
    if (lastAttempt && lastAttempt.targetBuildId === this.pendingFeed.buildId) {
      const elapsed = Date.now() - Date.parse(lastAttempt.attemptedAt);
      if (!Number.isNaN(elapsed) && elapsed < this.cooldownMs) {
        this.state = {
          ...this.state,
          status: 'error',
          message: 'Previous auto-update attempt did not complete. Click Update Ready to retry.',
        };
        this.emit();
        return false;
      }
    }

    return await this.applyUpdateAndRestart(beforeExit);
  }

  async applyUpdateAndRestart(beforeExit?: () => Promise<void>): Promise<boolean> {
    if (!this.opts.supported) return false;
    if (!this.pendingFeed || !this.pendingInstallerPath) {
      const checked = await this.checkForUpdates();
      if (checked.status !== 'available' || !this.pendingFeed || !this.pendingInstallerPath) {
        return false;
      }
    }

    const feed = this.pendingFeed;
    const installerPath = this.pendingInstallerPath;

    if (!fs.existsSync(installerPath)) {
      this.state = {
        ...this.state,
        status: 'error',
        message: `Installer disappeared before launch: ${installerPath}`,
      };
      this.emit();
      return false;
    }

    const currentHash = await computeFileSha256(installerPath);
    if (currentHash.toLowerCase() !== feed.installerSha256.toLowerCase()) {
      this.state = {
        ...this.state,
        status: 'error',
        message: 'Update checksum mismatch right before install.',
      };
      this.emit();
      return false;
    }

    this.writeAttempt(feed.buildId);
    this.state = {
      ...this.state,
      status: 'installing',
      message: `Installing build ${feed.buildId} and restarting...`,
    };
    this.emit();

    if (beforeExit) {
      await beforeExit();
    }

    if (this.opts.onLaunchInstaller) {
      await this.opts.onLaunchInstaller({
        installerPath,
        installedExe: this.opts.installedExe,
        installDir: path.dirname(this.opts.installedExe),
        targetBuildId: feed.buildId,
        fromBuildId: this.opts.buildInfo.buildId,
      });
    }
    return true;
  }

  startWatching(): void {
    if (!this.opts.supported) return;
    this.dispose();

    const feedPath = this.getEffectiveFeedPath();
    if (!feedPath) return;
    const feedDir = path.dirname(feedPath);
    const feedFile = path.basename(feedPath).toLowerCase();

    if (fs.existsSync(feedDir)) {
      try {
        this.watcher = fs.watch(feedDir, (_eventType, filename) => {
          if (filename && filename.toString().toLowerCase() !== feedFile) return;
          if (this.debounceTimer) clearTimeout(this.debounceTimer);
          this.debounceTimer = setTimeout(() => {
            this.debounceTimer = null;
            void this.checkForUpdates();
          }, 1500);
        });
      } catch {
        // fallback polling will handle checks
      }
    }

    if (this.pollIntervalMs > 0) {
      this.pollTimer = setInterval(() => {
        void this.checkForUpdates();
      }, this.pollIntervalMs);
      this.pollTimer.unref?.();
    }
  }

  dispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // ignore
      }
      this.watcher = null;
    }
  }
}
