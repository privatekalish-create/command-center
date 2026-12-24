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
}
