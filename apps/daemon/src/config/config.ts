import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface DaemonConfig {
  dataDir: string;
  dbPath: string;
  workspacesDir: string;
  configPath: string;
  host: string;
  port: number;
  remoteAccess: {
    enabled: boolean;
    bearerToken: string;
  };
  cloudflareTunnel: {
    namedHostname: string | null;
  };
  healthCheckIntervalMs: number;
}

interface PersistedConfigFile {
  host?: string;
  port?: number;
  remoteAccess?: {
    enabled?: boolean;
    bearerToken?: string;
  };
  cloudflareTunnel?: {
    namedHostname?: string | null;
  };
  healthCheckIntervalMs?: number;
}

export function resolveRepoRoot(): string {
  if (typeof import.meta?.url === 'string' && import.meta.url.startsWith('file:')) {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    // Works from both apps/daemon/src/config and apps/daemon/dist/config
    return path.resolve(thisDir, '..', '..', '..', '..');
  }
  return process.cwd();
}

export function loadConfig(overrides?: {
  dataDir?: string;
  host?: string;
  port?: number;
  bearerToken?: string;
  healthCheckIntervalMs?: number;
}): DaemonConfig {
  const repoRoot = resolveRepoRoot();
  const dataDir = path.resolve(overrides?.dataDir ?? process.env.CC_DATA_DIR ?? path.join(repoRoot, 'data'));
  const workspacesDir = path.join(dataDir, 'workspaces');
  const dbPath = path.join(dataDir, 'command-center.db');
  const configPath = path.join(dataDir, 'config.json');

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspacesDir, { recursive: true });

  let fileCfg: PersistedConfigFile = {};
  if (fs.existsSync(configPath)) {
    try {
      fileCfg = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as PersistedConfigFile;
    } catch {
      fileCfg = {};
    }
  } else {
    const defaultFileCfg: PersistedConfigFile = {
      host: '127.0.0.1',
      port: 4040,
      remoteAccess: {
        enabled: false,
        bearerToken: '',
      },
      healthCheckIntervalMs: 30_000,
    };
    fs.writeFileSync(configPath, JSON.stringify(defaultFileCfg, null, 2) + '\n', 'utf-8');
    fileCfg = defaultFileCfg;
  }

  const host = overrides?.host ?? process.env.CC_HOST ?? fileCfg.host ?? '127.0.0.1';
  const port = overrides?.port ?? (process.env.CC_PORT ? Number(process.env.CC_PORT) : undefined) ?? fileCfg.port ?? 4040;
  const envToken = process.env.CC_AUTH_TOKEN;
  const bearerToken = overrides?.bearerToken ?? envToken ?? fileCfg.remoteAccess?.bearerToken ?? '';
  const remoteEnabled = Boolean(overrides?.bearerToken || envToken || fileCfg.remoteAccess?.enabled);
  const healthCheckIntervalMs = overrides?.healthCheckIntervalMs ?? fileCfg.healthCheckIntervalMs ?? 30_000;
  const namedHostnameRaw = fileCfg.cloudflareTunnel?.namedHostname;
  const namedHostname =
    typeof namedHostnameRaw === 'string' && namedHostnameRaw.trim().length > 0
      ? namedHostnameRaw.trim()
      : null;

  return {
    dataDir,
    dbPath,
    workspacesDir,
    configPath,
    host,
    port,
    remoteAccess: {
      enabled: remoteEnabled && bearerToken.length > 0,
      bearerToken,
    },
    cloudflareTunnel: {
      namedHostname,
    },
    healthCheckIntervalMs,
  };
}

export function readPersistedBindHost(config: DaemonConfig): string {
  if (fs.existsSync(config.configPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(config.configPath, 'utf-8')) as PersistedConfigFile;
      if (typeof parsed.host === 'string' && parsed.host.trim().length > 0) {
        return parsed.host.trim();
      }
    } catch {
      // fall through to runtime host
    }
  }
  return config.host || '127.0.0.1';
}

export function persistRemoteAccessConfig(
  config: DaemonConfig,
  next: { enabled: boolean; bearerToken: string; host?: string },
): void {
  let existing: PersistedConfigFile = {};
  if (fs.existsSync(config.configPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(config.configPath, 'utf-8')) as PersistedConfigFile;
    } catch {
      existing = {};
    }
  }
  const nextHost =
    typeof next.host === 'string' && next.host.trim().length > 0
      ? next.host.trim()
      : typeof existing.host === 'string' && existing.host.trim().length > 0
        ? existing.host.trim()
        : config.host;
  const updated: PersistedConfigFile = {
    ...existing,
    host: nextHost,
    port: existing.port ?? config.port,
    healthCheckIntervalMs: existing.healthCheckIntervalMs ?? config.healthCheckIntervalMs,
    remoteAccess: {
      enabled: next.enabled,
      bearerToken: next.bearerToken,
    },
  };
  fs.writeFileSync(config.configPath, JSON.stringify(updated, null, 2) + '\n', 'utf-8');
  config.remoteAccess.enabled = next.enabled && next.bearerToken.length > 0;
  config.remoteAccess.bearerToken = next.bearerToken;
}

/**
 * Persists ONLY non-secret Cloudflare Tunnel configuration (stable named hostname)
 * into config.json. Tunnel tokens MUST NEVER be stored in config.json; they live
 * exclusively in the encrypted host Vault.
 */
export function persistCloudflareTunnelConfig(
  config: DaemonConfig,
  next: { namedHostname: string | null },
): void {
  let existing: PersistedConfigFile = {};
  if (fs.existsSync(config.configPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(config.configPath, 'utf-8')) as PersistedConfigFile;
    } catch {
      existing = {};
    }
  }
  const cleanHost = next.namedHostname && next.namedHostname.trim().length > 0 ? next.namedHostname.trim() : null;
  const updated: PersistedConfigFile = {
    ...existing,
    host: existing.host ?? config.host,
    port: existing.port ?? config.port,
    healthCheckIntervalMs: existing.healthCheckIntervalMs ?? config.healthCheckIntervalMs,
    cloudflareTunnel: {
      namedHostname: cleanHost,
    },
  };
  fs.writeFileSync(config.configPath, JSON.stringify(updated, null, 2) + '\n', 'utf-8');
  config.cloudflareTunnel.namedHostname = cleanHost;
}
