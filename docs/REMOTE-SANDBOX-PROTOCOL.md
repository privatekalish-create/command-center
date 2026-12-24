# Remote Sandbox Runner Protocol (`v1`)

This specification defines the authenticated HTTPS + NDJSON contract between **Command Center** (Tier 3 client in `apps/daemon/src/env/tier3RemoteProvider.ts`) and an enterprise-hosted **Firecracker microVM** or **Remote Podman** runner.

A reference mock implementation is available at [`apps/daemon/src/dev/mockRemoteSandboxServer.ts`](../apps/daemon/src/dev/mockRemoteSandboxServer.ts).

---

## Security & Authentication

- **Transport:** HTTPS strongly recommended (HTTP permitted only on trusted loopback tests).
- **Authentication Modes:**
  - **Bearer Token (`bearer`):** Token is resolved host-side from Command Center's encrypted Vault (`remoteRunnerVaultHandle`) or `CC_REMOTE_SANDBOX_TOKEN`.
  - **Mutual TLS (`mtls`):** Client certificates configured via `remoteRunnerTlsCaPath`, `remoteRunnerTlsCertPath`, and `remoteRunnerTlsKeyPath` with strict TLS verification (`rejectUnauthorized: true`).
- **Host-Only Vault Boundary:** Command Center **never** sends Vault credentials, API keys, or host secret environment variables in `POST /v1/sandboxes` or `POST /v1/sandboxes/:id/exec`.
- **Network Policy Ceiling:** Every `create` and `exec` payload passes a clamped `networkPolicy` respecting enterprise `maxNetworkPolicy` (`none < loopback-only < allowlist < full`).

---

## Endpoints

### `GET /v1/health`
Returns runner health and hardware isolation status.

```json
{
  "ok": true,
  "kind": "remote-firecracker",
  "version": "1.0.0",
  "kvmAvailable": true,
  "runningSandboxes": 2
}
```

### `POST /v1/sandboxes`
Creates a new isolated microVM or container sandbox.

```json
{
  "agentId": "ag-123",
  "agentSlug": "researcher",
  "workspaceAccess": "read-write",
  "sharedAccess": "none",
  "networkPolicy": { "mode": "loopback-only", "hosts": [] },
  "limits": {
    "cpuCores": 2,
    "memoryMb": 2048,
    "pidsLimit": 256,
    "defaultTimeoutMs": 60000,
    "maxOutputBytes": 131072
  },
  "image": "command-center-desktop:latest",
  "desktopEnabled": true,
  "runnerKind": "remote-firecracker"
}
```

Response (`201 Created`):
```json
{
  "sandboxId": "fc-a1b2c3d4",
  "agentId": "ag-123",
  "state": "created",
  "vncTarget": null,
  "cdpTarget": null
}
```

### `POST /v1/sandboxes/:sandboxId/start`
Boots the microVM/container and returns live tunnel endpoints (`vncTarget` / `cdpTarget` if `desktopEnabled`).

### `POST /v1/sandboxes/:sandboxId/exec`
Executes a command inside the sandbox and streams **NDJSON** (`application/x-ndjson`) events:

```json
{"type":"stdout","data":"line 1\n"}
{"type":"stderr","data":"warning\n"}
{"type":"exit","exitCode":0,"killed":false}
```

### `POST /v1/sandboxes/:sandboxId/kill`
Immediately aborts the currently running command inside the sandbox (wired to Command Center's Kill Switch).

### `POST /v1/sandboxes/:sandboxId/sleep` | `POST /v1/sandboxes/:sandboxId/stop`
Suspends or stops the sandbox while preserving persistent workspace state.

### `DELETE /v1/sandboxes/:sandboxId`
Destroys the sandbox and reclaims host resources.

### `POST /v1/sandboxes/stop-all`
Stops all running sandboxes managed by this runner (wired to Gaming Mode & global `STOP ALL`).

### Scoped Workspace File Sync
All paths must be relative inside the sandbox workspace (`..`, null bytes, and absolute paths MUST return `403`):
- `GET /v1/sandboxes/:sandboxId/files`
- `GET /v1/sandboxes/:sandboxId/files/content?path=<relPath>`
- `PUT /v1/sandboxes/:sandboxId/files/content` (`{ path, dataBase64 }`)
- `DELETE /v1/sandboxes/:sandboxId/files/content?path=<relPath>`

---

## Enterprise Policy File (`sandbox-policy.json`)

Administrators can deploy a read-only policy file at:
- **Windows:** `C:\ProgramData\CommandCenter\sandbox-policy.json`
- **Linux / macOS:** `/etc/command-center/sandbox-policy.json`
- Or override via `CC_SANDBOX_POLICY_PATH`.

```json
{
  "forceTier": "tier3_remote_microvm",
  "blockedProviders": ["oci-podman", "oci-containerd"],
  "fallbackToTier1": false,
  "maxNetworkPolicy": "allowlist",
  "defaultNetworkPolicy": "none",
  "remoteRunnerKind": "remote-firecracker",
  "remoteRunnerUrl": "https://sandboxes.corp.internal",
  "remoteRunnerAuthMode": "mtls",
  "allowedRemoteEndpoints": ["https://sandboxes.corp.internal"]
}
```

Any field present in this file is locked read-only: both `PATCH /api/sandboxes/policy` and `PATCH /api/settings/global` return HTTP `403` when attempting to modify locked fields, disallow unapproved endpoints, or exceed `maxNetworkPolicy`.
