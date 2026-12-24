import { spawn } from 'node:child_process';
import fs from 'node:fs';
import {
  OciHttpEngineClient,
  WSL_CONFIG_SNIPPET,
  resolveDesktopImageDir,
  type CreateOciContainerOptions,
  type OciContainerInspect,
  type OciContainerSummary,
  type OciEngineTransport,
  type OciExecOptions,
  type OciExecResult,
  type OciImageInfo,
  type WslStatusInfo,
} from './ociTransport.js';

export { WSL_CONFIG_SNIPPET, resolveDesktopImageDir };
export type {
  OciContainerSummary as DockerContainerSummary,
  OciContainerInspect as DockerContainerInspect,
  OciImageInfo as DockerImageInfo,
  CreateOciContainerOptions as CreateDesktopContainerOptions,
  OciExecOptions as DockerExecOptions,
  OciExecResult as DockerExecResult,
  WslStatusInfo,
  OciEngineTransport as DockerEngineTransport,
};

export function resolveDefaultDockerEndpoint(): string {
  if (process.env.CC_DOCKER_SOCKET && process.env.CC_DOCKER_SOCKET.trim()) {
    return process.env.CC_DOCKER_SOCKET.trim();
  }
  return process.platform === 'win32' ? '//./pipe/docker_engine' : '/var/run/docker.sock';
}

/**
 * Optional Tier 2 compatibility client for an already-installed Docker Engine.
 * Never required — Command Center defaults to Tier 1 Built-in and prefers Podman for Tier 2.
 */
export class RealDockerEngineClient extends OciHttpEngineClient {
  constructor(endpoint?: string) {
    super({
      engineKind: 'oci-docker',
      displayName: 'Docker Engine',
      endpoint: endpoint ?? resolveDefaultDockerEndpoint(),
      cliBinary: 'docker',
    });
  }

  isInstalled(): boolean {
    if (process.platform === 'win32') {
      return fs.existsSync('C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe') || fs.existsSync(this.endpoint);
    }
    return fs.existsSync(this.endpoint);
  }

  async startEngine(): Promise<{ started: boolean; error?: string }> {
    if (process.platform === 'win32') {
      const exe = 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe';
      if (!fs.existsSync(exe)) {
        return {
          started: false,
          error: 'Docker Desktop is not installed on this Windows machine. Install Podman (recommended, Apache 2.0) or Docker Desktop.',
        };
      }
      const child = spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: false });
      child.unref();
      return { started: true };
    }
    if (process.platform === 'darwin') {
      if (!fs.existsSync('/Applications/Docker.app')) {
        return { started: false, error: 'Docker Desktop is not installed on this macOS machine.' };
      }
      const child = spawn('open', ['-a', 'Docker'], { detached: true, stdio: 'ignore' });
      child.unref();
      return { started: true };
    }
    if (process.platform === 'linux') {
      const child = spawn('sh', ['-c', 'systemctl --user start docker-desktop || systemctl start docker'], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      return { started: true };
    }
    return { started: false, error: 'Docker Engine auto-launch is not supported on this platform.' };
  }
}
