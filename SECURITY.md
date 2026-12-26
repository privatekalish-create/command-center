# Security Model

**Command Center** is designed for local-first, single-owner operation where security boundaries are enforced in backend TypeScript code rather than model prompts.

---

## Core Principles

1. **Local-First, Zero Telemetry:** All chats, memories, workspaces, browser profiles, Vault entries, and audit logs remain on your machine. No external hosted control plane or telemetry endpoint is used.
2. **Official Provider Auth Paths Only:** Subscriptions connect exclusively through official local CLIs (`agy`, `claude`, `codex`, `grok`) or official API keys stored in the encrypted Vault — never browser cookie scraping or unofficial web-session hacks.
3. **Code-Enforced Safety:** Every tool call (built-in, MCP, or ACP-bridged) passes through `PolicyEngine`, `SafetyClassifier`, and `ApprovalGate` in the backend daemon before execution. Prompt instructions are treated as guidance, never as a security boundary.
4. **Untrusted Data Isolation:** Web pages, emails, webhooks, and external tool outputs are wrapped in explicit structural fences (`<untrusted_tool_output>`) by `apps/daemon/src/safety/untrustedData.ts`, truncating at 24 KB and neutralizing breakout tags.

---

## Approval Modes & `SafetyClassifier`

Every agent has an effective approval mode resolved from its per-agent setting (or inherited from `global_settings.security.defaultApprovalMode`):

- **`manual`:** Auto-allows read-only tools inside scope. Every mutating action pauses and renders an in-chat Approval Card (`Approve`, `Edit`, `Deny`).
- **`smart_auto` (Smart Auto-Approve):** Auto-runs routine, reversible work inside the agent's workspace and records each call as `auto_approved`. Runs every tool call through `apps/daemon/src/safety/safetyClassifier.ts` and fails closed into an Approval Card on any risky category.
- **`unrestricted`:** Auto-runs mutations without prompts while keeping hard payment / Vault card actions gated in code.

### Risk Categories (`packages/shared/src/types.ts`)

| Category | Trigger Summary |
| --- | --- |
| `DESTRUCTIVE` | Deleting files/folders, overwriting system/config files, destructive git ops, registry/service/firewall changes, `Delete Chat` |
| `PAYMENT_VAULT` | Any `FINANCIAL` risk-tier tool, checkout/purchase actions, and Vault fill tools (`vault_fill_card`, `vault_fill_login`, `vault_fill_totp`, `vault_fill_contact`, `browser_vault_fill`). `FINANCIAL` and `vault_fill_card` set `neverPermanentBypass = true` |
| `EXTERNAL_SEND` | Sending emails, messages, SMS, posts, external form submissions, or deployments |
| `PRIVILEGE_SECRETS` | Elevated execution (`sudo`, `RunAs`), reading/exporting `.env`, SSH keys, `vault.enc`, `vault.key`, DB files, or credential files |
| `UNVERIFIED_SHELL` | Encoded/obfuscated shell, remote script pipes (`irm \| iex`, `curl \| sh`), or chained unrecognized mutating commands |
| `OUTSIDE_WORKSPACE` | Accessing paths outside the agent's workspace or allowed `Shared` mount |
| `CONFIG_CHANGE` | Modifying Global Settings, Agent Settings, models, routines, skills, or MCP configs |
| `UNTRUSTED_CONTENT` | Mutating or external actions immediately following untrusted web, email, or webhook tool output (taint guard against indirect prompt injection) |
| `MANUAL_APPROVAL` | Catch-all pause required in `manual` mode |

### Kill Switch
Per-agent **Stop** and global **Stop All** trigger backend `AbortController` cancellation across active LLM streams, CLI subprocesses, in-flight browser actions, and running terminal commands, marking interrupted steps as `Stopped` in `message_steps`.

---

## Encrypted Local Vault & Secret Redaction

### Encryption & Key Wrapping (`apps/daemon/src/vault/`)
- **Cipher:** AES-256-GCM encrypted payload stored in `data/vault.enc`.
- **Master Key Protection (`masterKeyProvider.ts`):**
  1. If `CC_VAULT_PASSPHRASE` is set: 32-byte key derived via `scrypt` using persisted `data/vault.salt`.
  2. On Windows (default): Random 32-byte key sealed with Windows DPAPI (`CurrentUser` scope) into `data/vault.key.dpapi`.
  3. On Linux/POSIX (default): Random 32-byte key stored in `data/vault.key` with `0o600` permissions.
- **Metadata Separation:** SQLite (`vault_handles`) stores non-secret metadata only (label, allowed domain scope, masked last-4 digits, permitted agents). Raw passwords, full PANs, CVVs, TOTP seeds, and API keys are never stored in SQLite.

### Blind Autofill & Domain Guard
- `vault_list_items` returns safe metadata only.
- Injection tools (`vault_fill_login`, `vault_fill_totp`, `vault_fill_card`, `vault_fill_contact`, `vault_use_api_key`) verify the active page hostname against the entry's allowed domain scope (`domainMatchesScope`) before injecting values straight into Playwright/CDP or HTTP headers.
- Raw secrets are never returned to the LLM context, chat messages, or desktop containers.

### Outbound Secret Redaction (`secretRedactor.ts`)
All tool outputs, audit summaries, terminal buffers, and live activity events (including **Verbose Mode**) pass through `SecretRedactor` before streaming to clients or writing to SQLite, scrubbing Vault values, API keys, Bearer tokens, cookies, and sensitive `.env` patterns.

---

## Workspace & Isolated Desktop Container Hardening

### Native Workspaces
`WorkspaceManager` enforces canonical path-boundary checks so agents cannot traverse outside their own workspace directory (or the explicitly mounted `Shared` folder).

### Isolated Desktop Containers (`ContainerDesktopRuntime`)
When an agent is opted into `isolated_desktop` mode:
- **Process & Privilege Hardening:** Runs as non-root `agent`, with `CapDrop=[ALL]`, `SecurityOpt=[no-new-privileges:true]`, and configurable memory, CPU, PID, and max-concurrent-desktop limits.
- **Storage Isolation:** Only `data/agents/<agentId>/desktop-home/` is mounted to `/home/agent`. Agent A cannot see Agent B's files, processes, or browser cookies, nor host OS drives. The `Shared` folder mount defaults to `none`.
- **Host-Only Vault Boundary:** Raw Vault files and secrets are never mounted or passed into container environment variables. Autofill executes from the host daemon over the internal CDP bridge after domain verification.
- **Loopback-Only Control Ports:** KasmVNC and CDP stay bound privately and are exposed to the UI solely through Command Center's authenticated daemon proxy.
- **3-Layer Gating on `desktop_start_engine`:** Enforced simultaneously in `ToolRegistry.listAllowedToolsForAgent`, `policyEngine.evaluateToolCall`, and `executeBuiltInTool` so only `isolated_desktop` agents can see or invoke container engine startup, and calls pause for approval in `manual` mode or on tainted turns.

### 3-Tier Pluggable Sandbox Providers, Setup Profiles & Enterprise Policy Lockdown
- **Personal vs. Enterprise Setup Profiles:** Each agent (and global default) declares `deploymentProfile` (`personal` or `enterprise`). Enterprise agents never route to local Tier 2 containers (only Tier 3 Remote microVM or zero-VM Tier 1 fallback), default to `manual` approval mode, and reject/clamp `unrestricted` approval mode fail-closed across provisioning, API, and policy evaluation.
- **Tier 1 (`builtin-native-wasm`):** Zero-install default using Wasmtime / Node WASI Preview1 worker (strict `/workspace` preopen, zero sockets, memory/timeout limits) and native OS isolation (`bubblewrap`, Seatbelt, or secret-scrubbed scoped Windows subprocess with process-tree Kill Switch).
- **Tier 2 (`oci-podman` / `oci-containerd`):** Podman-first rootless local OCI runner (Apache 2.0) with optional `containerd` (`nerdctl`).
- **Tier 3 (`remote-firecracker` / `remote-podman`):** Authenticated HTTPS/NDJSON remote microVM runner using host-only Vault Bearer tokens or mTLS, strict `allowedRemoteEndpoints` checks, and `maxNetworkPolicy` clamping.
- **Admin Policy Lock (`sandbox-policy.json`):** Optional read-only policy file (`CC_SANDBOX_POLICY_PATH`, `C:\ProgramData\CommandCenter\sandbox-policy.json`, or `/etc/command-center/sandbox-policy.json`). Locked fields (`forceTier`, `blockedProviders`, `maxNetworkPolicy`, `allowedRemoteEndpoints`, etc.) return HTTP `403` on both `PATCH /api/sandboxes/policy` and `PATCH /api/settings/global`. See [docs/REMOTE-SANDBOX-PROTOCOL.md](./docs/REMOTE-SANDBOX-PROTOCOL.md).

---

## Network & Authentication Boundaries

- **Default Bind:** `127.0.0.1:4040` (loopback only). Do not expose directly to the public internet.
- **Remote Access:** For phone or secondary-device access, prefer a private overlay network such as **Tailscale** and configure `CC_AUTH_TOKEN` for bearer authentication.
- **Data Directory Hygiene:** `.gitignore` excludes `data/`, `release/`, `node_modules/`, `dist/`, `.env`, `*.log`, `*.db-wal`, `*.db-shm`, and `.drive-sync-staging/`. Back up `data/` securely since it contains agent workspaces, SQLite state, and the encrypted Vault.

---

## Pre-Public Distribution Hardening Status

All pre-public hardening items are implemented:

1. **Restricted CORS Origins (`apps/daemon/src/index.ts`):** Uses an explicit allowlist covering loopback (`127.0.0.1`, `localhost`, `[::1]`), Tailscale HTTPS (`*.ts.net`), and optional `CC_ALLOWED_ORIGINS` — blocking arbitrary cross-origin websites.
2. **Stripped Local Build Feed Paths (`apps/desktop/scripts/bundle.mjs`, `buildWin.mjs`):** CI/public release builds (`CI=true` or `CC_PUBLIC_RELEASE=1`) omit developer absolute paths (`defaultFeedPath: ""` and relative `installerPath`).
3. **Removed Hidden Remote Script Execution in Installer:** Removed `apps/desktop/scripts/installer.nsh` so NSIS setup runs no hidden `powershell -ExecutionPolicy Bypass` downloads. Provider CLIs and WSL2 tuning remain explicit opt-in controls inside the app.
4. **Apache-2.0 `LICENSE` & Code Signing Policy:** Added root [LICENSE](./LICENSE) (Apache License 2.0), declared `"license": "Apache-2.0"` across all workspace packages, and published [CODE_SIGNING_POLICY.md](./CODE_SIGNING_POLICY.md) for SignPath Foundation automated GitHub Actions signing.

---

## Reporting a Vulnerability

If you discover a security issue in Command Center:
- Do **not** open a public issue containing exploit details, credentials, or sensitive data.
- Report privately via **GitHub Security Advisories** (once hosted on GitHub) or directly to the repository maintainer with reproduction steps, affected version, and impact assessment.
