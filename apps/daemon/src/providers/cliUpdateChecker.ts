import type { ProviderCliUpdateStatus, ProviderFamily } from '@command-center/shared';
import { probeCliRuntime } from './processUtils.js';
import { getCliInstallSpec, getFamilyMeta, PROVIDER_FAMILIES } from './providerCatalog.js';

const DAILY_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8_000;

export interface CliUpdateCheckerDeps {
  fetchImpl?: typeof fetch;
  probeImpl?: typeof probeCliRuntime;
  platform?: NodeJS.Platform;
  checkIntervalMs?: number;
  now?: () => number;
}

/**
 * Compares two semver-like strings (e.g. "1.2.3", "v1.2.4", "2.0.0-beta.1").
 * Returns > 0 if `b` is newer than `a`, 0 if equal, < 0 if `b` is older.
 */
export function compareSemver(a: string | null | undefined, b: string | null | undefined): number {
  const parse = (raw: string | null | undefined) => {
    if (!raw) return null;
    const match = raw.trim().match(/(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
    if (!match) return null;
    return {
      major: Number(match[1]),
      minor: Number(match[2]),
      patch: Number(match[3]),
      pre: match[4] ?? null,
    };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return 0;
  if (pb.major !== pa.major) return pb.major - pa.major;
  if (pb.minor !== pa.minor) return pb.minor - pa.minor;
  if (pb.patch !== pa.patch) return pb.patch - pa.patch;
  // Release beats prerelease of the same core version
  if (pa.pre && !pb.pre) return 1;
  if (!pa.pre && pb.pre) return -1;
  return 0;
}

function extractSemver(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = raw.match(/v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/);
  return m ? m[1] : null;
}

export class CliUpdateChecker {
  private readonly cache = new Map<ProviderFamily, ProviderCliUpdateStatus>();
  private readonly fetchImpl: typeof fetch;
  private readonly probeImpl: typeof probeCliRuntime;
  private readonly platform: NodeJS.Platform;
  private readonly checkIntervalMs: number;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | null = null;
  private lastCheckedAt: string | null = null;
  private checking = false;

  constructor(deps: CliUpdateCheckerDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.probeImpl = deps.probeImpl ?? probeCliRuntime;
    this.platform = deps.platform ?? process.platform;
    this.checkIntervalMs = deps.checkIntervalMs ?? DAILY_CHECK_INTERVAL_MS;
    this.now = deps.now ?? (() => Date.now());
  }

  private cliFamilies() {
    return PROVIDER_FAMILIES.filter((f) => Boolean(f.cliCommand));
  }

  getLastCheckedAt(): string | null {
    return this.lastCheckedAt;
  }

  getStatuses(): ProviderCliUpdateStatus[] {
    const out: ProviderCliUpdateStatus[] = [];
    for (const meta of this.cliFamilies()) {
      const existing = this.cache.get(meta.family);
      if (existing) {
        out.push({ ...existing });
        continue;
      }
      const spec = getCliInstallSpec(meta.family, this.platform);
      const probe = this.probeImpl(meta.cliCommand!, ['--version']);
      const currentVersion = extractSemver(probe.version) ?? probe.version ?? null;
      out.push({
        family: meta.family,
        displayName: meta.displayName,
        cliCommand: meta.cliCommand!,
        packageName: spec?.packageName ?? null,
        method: spec?.method ?? 'official_script',
        installed: probe.installed,
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        status: !probe.installed
          ? 'not_installed'
          : spec?.method === 'official_script'
            ? 'check_unavailable'
            : 'up_to_date',
        detail: !probe.installed
          ? 'CLI is not installed on this machine.'
          : spec?.method === 'official_script'
            ? 'Managed by official installer script; remote version check unavailable.'
            : null,
        checkedAt: null,
      });
    }
    return out;
  }

  getOutdatedCount(): number {
    let count = 0;
    for (const s of this.cache.values()) {
      if (s.updateAvailable && s.installed) count += 1;
    }
    return count;
  }

  markUpdating(family: ProviderFamily): void {
    const existing = this.cache.get(family);
    if (existing) {
      this.cache.set(family, { ...existing, status: 'updating' });
    }
  }

  async checkAll(families?: ProviderFamily[]): Promise<ProviderCliUpdateStatus[]> {
    if (this.checking && !families) {
      return this.getStatuses();
    }
    const targetFamilies = families?.length
      ? this.cliFamilies().filter((f) => families.includes(f.family))
      : this.cliFamilies();

    if (!families) this.checking = true;
    try {
      await Promise.all(targetFamilies.map((meta) => this.checkFamily(meta.family)));
      this.lastCheckedAt = new Date(this.now()).toISOString();
    } finally {
      if (!families) this.checking = false;
    }
    return this.getStatuses();
  }

  async checkFamily(family: ProviderFamily): Promise<ProviderCliUpdateStatus> {
    const meta = getFamilyMeta(family);
    const spec = getCliInstallSpec(family, this.platform);
    const checkedAt = new Date(this.now()).toISOString();

    if (!meta.cliCommand || !spec) {
      const status: ProviderCliUpdateStatus = {
        family,
        displayName: meta.displayName,
        cliCommand: meta.cliCommand ?? family,
        packageName: null,
        method: 'official_script',
        installed: false,
        currentVersion: null,
        latestVersion: null,
        updateAvailable: false,
        status: 'check_unavailable',
        detail: 'No CLI update source configured for this provider.',
        checkedAt,
      };
      this.cache.set(family, status);
      return { ...status };
    }

    const probe = this.probeImpl(meta.cliCommand, ['--version']);
    const currentVersion = extractSemver(probe.version) ?? probe.version ?? null;

    if (!probe.installed) {
      const status: ProviderCliUpdateStatus = {
        family,
        displayName: meta.displayName,
        cliCommand: meta.cliCommand,
        packageName: spec.packageName,
        method: spec.method,
        installed: false,
        currentVersion: null,
        latestVersion: null,
        updateAvailable: false,
        status: 'not_installed',
        detail: 'CLI is not installed locally.',
        checkedAt,
      };
      this.cache.set(family, status);
      return { ...status };
    }

    if (spec.method !== 'npm_global' || !spec.packageName) {
      const status: ProviderCliUpdateStatus = {
        family,
        displayName: meta.displayName,
        cliCommand: meta.cliCommand,
        packageName: spec.packageName,
        method: spec.method,
        installed: true,
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        status: 'check_unavailable',
        detail: 'Managed by official installer script; check upstream installer for updates.',
        checkedAt,
      };
      this.cache.set(family, status);
      return { ...status };
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      timeout.unref?.();
      const encodedPkg = encodeURIComponent(spec.packageName).replaceAll('%40', '@');
      const url = `https://registry.npmjs.org/${encodedPkg}/latest`;
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }

      if (!res.ok) {
        throw new Error(`Registry HTTP ${res.status}`);
      }
      const data = (await res.json()) as { version?: unknown };
      const latestVersion = typeof data.version === 'string' ? extractSemver(data.version) ?? data.version : null;
      if (!latestVersion) {
        throw new Error('Registry response missing version field');
      }

      const cmp = compareSemver(currentVersion, latestVersion);
      const updateAvailable = Boolean(currentVersion && cmp > 0);
      const status: ProviderCliUpdateStatus = {
        family,
        displayName: meta.displayName,
        cliCommand: meta.cliCommand,
        packageName: spec.packageName,
        method: spec.method,
        installed: true,
        currentVersion,
        latestVersion,
        updateAvailable,
        status: updateAvailable ? 'update_available' : 'up_to_date',
        detail: updateAvailable
          ? `Update available: ${currentVersion ?? 'unknown'} → ${latestVersion}`
          : currentVersion
            ? `Up to date (${currentVersion})`
            : `Latest published: ${latestVersion}`,
        checkedAt,
      };
      this.cache.set(family, status);
      return { ...status };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status: ProviderCliUpdateStatus = {
        family,
        displayName: meta.displayName,
        cliCommand: meta.cliCommand,
        packageName: spec.packageName,
        method: spec.method,
        installed: true,
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        status: 'error',
        detail: `Could not check npm registry: ${msg}`,
        checkedAt,
      };
      this.cache.set(family, status);
      return { ...status };
    }
  }

  startDailySchedule(): void {
    if (this.timer) return;
    // Initial non-blocking check shortly after daemon boot (never auto-upgrades)
    const initial = setTimeout(() => {
      void this.checkAll().catch(() => {});
    }, 15_000);
    initial.unref?.();

    this.timer = setInterval(() => {
      void this.checkAll().catch(() => {});
    }, this.checkIntervalMs);
    this.timer.unref?.();
  }

  dispose(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
