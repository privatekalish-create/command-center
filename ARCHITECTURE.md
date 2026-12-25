# Architecture

This document describes the runtime architecture, monorepo layout, provider abstraction, token-efficiency pipeline, execution environments, and SQLite schema of **Command Center** (`v0.15.3`).

---

## High-Level System Overview

```mermaid
flowchart TD
  subgraph Clients["Clients"]
    Electron["Electron Shell (apps/desktop)"]
    Browser["Web / Mobile UI (apps/web)"]
  end

  subgraph Daemon["Fastify Daemon (apps/daemon)"]
    Routes["REST + SSE + WebSocket Routes"]
    Orch["AgentOrchestrator"]
    Ctx["ContextBuilder"]
    Router["ModelRouter + 9 Adapters"]
    Tools["ToolRegistry + Built-in Tools"]
    Safety["PolicyEngine + SafetyClassifier + ApprovalGate"]
    MCP["McpHub + AcpToolBridge"]
    Auto["RoutineScheduler + WebhookRouter"]
    Teach["TeachRecorder"]
    Vault["VaultService + SecretRedactor"]
    BrowserMgr["BrowserManager + CdpBridge"]
    EnvRT["CompositeEnvironmentRuntime"]
    LocalRT["LocalEnvironmentRuntime"]
    DeskRT["ContainerDesktopRuntime"]
  end

  subgraph Storage["Local Persistence & Execution"]
    DB["SQLite WAL (data/command-center.db)"]
    WS["Agent Workspaces & Shared Folder"]
    VaultFile["Encrypted Vault (data/vault.enc)"]
    Podman["Podman / OCI Engine (command-center-desktop:latest)"]
  end

  Electron --> Browser
  Browser <-->|REST / SSE / WS| Routes
  Routes --> Orch
  Routes --> EnvRT
  Routes --> BrowserMgr
  Routes --> Vault
  Auto --> Orch
  Teach --> BrowserMgr
  Teach --> DeskRT

  Orch --> Ctx
  Orch --> Router
  Orch --> Tools
  Tools --> Safety
  Tools --> MCP
  Tools --> BrowserMgr
  Tools --> EnvRT
  Tools --> Vault

  EnvRT --> LocalRT
  EnvRT --> DeskRT
  DeskRT <-->|OCI API / exec / VNC / CDP| Podman
  BrowserMgr <-->|Playwright / CDP| LocalRT
  BrowserMgr <-->|Host-bridged CDP| DeskRT

  Orch --> DB
  Ctx --> DB
  Ctx --> WS
  Vault --> VaultFile
  Vault --> DB
  Safety --> DB
  LocalRT --> WS
```

---

## Monorepo Layout

```text
command-center/
├── packages/
│   └── shared/                 # Shared TypeScript types, Zod schemas, changelog metadata
│       └── src/
│           ├── changelog.ts
│           ├── index.ts
│           └── types.ts
├── apps/
│   ├── daemon/                 # Node.js (>=22.5) Fastify backend & agent runtime
│   │   └── src/
│   │       ├── automation/     # cronParser, routineScheduler, webhookRouter
│   │       ├── browser/        # browserManager, cdpBridge, snapshotEngine, teachRecorder
│   │       ├── config/         # config loader (CC_DATA_DIR, CC_HOST, CC_PORT, CC_AUTH_TOKEN)
│   │       ├── db/             # database.ts (node:sqlite WAL store + migrations), seed.ts
│   │       ├── dev/            # Verification suites & mock OpenAI server
│   │       ├── env/            # composite, local, and containerDesktop runtimes + podman/containerd OCI transports
│   │       ├── mcp/            # mcpHub, acpToolBridge
│   │       ├── providers/      # modelRouter, authFlowManager, slotSemaphore, 9 adapters
│   │       ├── routes/         # api.ts (REST + SSE), wsRoutes.ts (WS streams)
│   │       ├── runtime/        # orchestrator, contextBuilder, activityFormatter, agentProvisioner,
│   │       │                   #   eventBus, workspaceManager
│   │       ├── safety/         # policyEngine, safetyClassifier, riskClassifier, approvalGate, untrustedData
│   │       ├── tools/          # toolRegistry, builtinTools
│   │       ├── vault/          # vaultService, masterKeyProvider, secretRedactor, totp
│   │       └── index.ts        # createDaemonApp() composition root
│   ├── web/                    # React + Vite frontend
│   │   └── src/
│   │       └── components/     # chrome, console, dashboards, env, icons, intel, modals
│   └── desktop/                # Electron wrapper & local SHA-256 auto-updater
│       ├── scripts/            # bundle.mjs, installer.nsh, updateInstalled.mjs, verifyUpdater.ts
│       └── src/                # main.ts, preload.ts, updater.ts, updaterCore.ts
├── containers/
│   └── desktop-image/          # Containerfile, entrypoint.sh, mimeapps.list, openbox-autostart, tint2rc
└── scripts/                    # driveSyncHelper.mjs, syncVersion.mjs, verify-activity-box-ui.mjs
```

---

## Provider Abstraction & ACP Session Pooling

All model providers implement a single normalized `ModelProviderAdapter` contract defined in `apps/daemon/src/providers/types.ts`, exposing capability flags (`streaming`, `nativeToolLoop`, `supportsVision`, `supportsTools`, `supportsReasoningEffort`, `maxContextTokens`, `isLocal`), normalized messages (including multimodal `MessageImagePart[]`), tool call references, and abort signals.

| Provider Family | Subscription / CLI Adapter | Official API Adapter |
| --- | --- | --- |
| Google | `googleAcpAdapter.ts` (Antigravity ACP / `agy`) | `geminiApiAdapter.ts` |
| Claude (Anthropic) | `claudeCliAdapter.ts` (`claude`) | `anthropicApiAdapter.ts` |
| ChatGPT (OpenAI) | `codexCliAdapter.ts` (`codex`) | `openaiApiAdapter.ts` |
| Grok (xAI) | `grokCliAdapter.ts` (`grok`) | `xaiApiAdapter.ts` |
| Fireworks AI | — | `fireworksApiAdapter.ts` (`api.fireworks.ai/inference/v1`) |
| OpenRouter | — | `openRouterApiAdapter.ts` (`openrouter.ai/api/v1`) |
| Local Servers | — | `openAICompatAdapter.ts` (Ollama, `llama-server`, LM Studio, vLLM) |

Supporting components:
- **`modelRouter.ts`:** Per-agent provider/model resolution, periodic health checks, optional fallback routing, and **Gaming Mode / Local Pause** awareness.
- **`slotSemaphore.ts`:** Enforces per-provider `max_slots` concurrency limits so parallel agents do not overload a local GPU server.
- **`authFlowManager.ts`:** Coordinates official CLI OAuth / device-code flows and refreshes model catalogs after sign-in.
- **`GoogleAcpAdapter` Warm Session Pooling:** Reuses warm ACP sessions when the system prompt prefix is unchanged, reducing startup latency and maximizing prompt cache reuse.
- **`acpToolBridge.ts`:** Exposes Command Center's policy-gated tools to ACP subprocesses over a local authenticated bridge so all tool calls flow through the same approval and audit pipeline.
- **`composioService.ts`:** Native Composio v3 connector storing `COMPOSIO_API_KEY` in the encrypted Vault (`connector-composio`), supporting Composio-managed OAuth Connect Links, per-agent toolkit/tool allowlists, 4 token-efficient native tools with dynamic `SafetyClassifier` risk tiers, untrusted output fencing, and optional Vault-authenticated Hosted MCP Session sync (`mcpHub.ts`).

---

## Agent Turn Lifecycle, Streaming & Token Efficiency

### Context Assembly (`contextBuilder.ts`)
Each turn builds a deterministic prompt ordering:
1. Core agent instructions (`AGENTS.md`) and persona (`SOUL.md`).
2. Enabled reusable procedure files (`SKILL.md`).
3. Bounded **Essential Memory** (enforcing `essentialMemoryBudgetBytes` from `global_settings`).
4. Scoped workspace/environment context and active date (`Current Date: YYYY-MM-DD`, omitting volatile timestamps to preserve prompt-cache prefix hits and warm ACP sessions).
5. Recent conversation turns, optional compaction handoff block, and active user message/attachments.

### Token Efficiency Pipeline
- **Context-Gated Tool Schemas (`toolRegistry.ts` / `orchestrator.ts` / `acpToolBridge.ts`):** Only tools relevant to the active agent and channel are advertised (for example, container desktop tools and `desktop_start_engine` are omitted for `native` agents; `delegate_task` is omitted in 1-on-1 DMs).
- **Compact Browser Accessibility Snapshots (`formatCompactBrowserSnapshot`):** Strips verbose metadata from Playwright/ARIA snapshots before returning them to the model.
- **Head + Tail Output Truncation (`truncateToolOutputForLlm`):** Bounds large responses from `workspace_read_file`, `terminal_exec`, and `desktop_exec` while preserving both the start and end of output.
- **Superseded Snapshot Pruning:** Drops stale earlier `browser_snapshot` tool results inside multi-step browser loops so the model only reasons over current page state.
- **Auto-Compaction (Global + Per-Agent):** When an active thread crosses its effective threshold (`maxContextTokens` / percent or token trigger), older turns are summarized into a structured handoff block while keeping the full verbatim transcript archived in SQLite.

### Live Activity Streaming & Persistence
During execution, `EventBus` emits structured SSE turn events:
- `status_change` (`Thinking`, `Working`, `Waiting for approval`, `Writing`)
- `thinking_delta`
- `tool_start`, `tool_output`, `tool_end`
- `approval_wait`
- `turn_summary`

Every event passes through `SecretRedactor` before streaming to `AgentActivityBox` (UI) or persisting to the SQLite `message_steps` table.

---

## Execution Environments (`EnvironmentRuntime` & 3-Tier `SandboxProvider`)

`SandboxRegistry` (`apps/daemon/src/env/sandboxRegistry.ts`) manages three pluggable execution tiers behind a unified `SandboxProvider` contract (`apps/daemon/src/env/sandboxProvider.ts`), enforcing optional enterprise policies from `sandbox-policy.json` (`CC_SANDBOX_POLICY_PATH`):

1. **Tier 1 — Built-in Sandbox (`tier1BuiltinProvider.ts`, default, zero-install):**
   - Combines `wasmRunner.ts` (**Wasmtime** CLI or built-in Node `worker_threads` + `node:wasi` Preview1 worker) with `nativeOsIsolator.ts` (`bubblewrap`, Seatbelt, or secret-scrubbed scoped Windows subprocess with process-tree Kill Switch).
   - Wired directly into `LocalEnvironmentRuntime` (`native` mode).
2. **Tier 2 — Local OCI Runner (`tier2OciProvider.ts`, Podman-first, optional):**
   - `Tier2OciSelector` probes `PodmanEngineClient` first, then optional `ContainerdEngineClient` (`nerdctl`), all implementing `OciEngineTransport` (`ociTransport.ts`).
   - Drives `ContainerDesktopRuntime` dynamically via `createDynamicTransport()` with zero restart on policy switches.
3. **Tier 3 — Remote Linux microVM Runner (`tier3RemoteProvider.ts`, enterprise, optional):**
   - Authenticated HTTPS/NDJSON client (Bearer via host-only Vault handle or mTLS) targeting **Firecracker** microVMs or remote Podman runners, enforcing `allowedRemoteEndpoints`, `maxNetworkPolicy` clamping, host-only Vault boundary, and scoped workspace file sync. See [docs/REMOTE-SANDBOX-PROTOCOL.md](./docs/REMOTE-SANDBOX-PROTOCOL.md).

`CompositeEnvironmentRuntime` dispatches per-agent operations based on `agent.environment.mode`:

1. **`LocalEnvironmentRuntime` (`native`, default):**
   - Scopes file operations to the agent's private workspace directory (plus the optional `Shared` folder).
   - Streams shell sessions to the UI Terminal tab (`xterm.js` over WebSocket) with live takeover and Kill Switch termination.
   - Connects to `BrowserManager` for per-agent persistent Playwright/Chromium profiles streamed via CDP `Page.startScreencast`.

2. **`ContainerDesktopRuntime` (`isolated_desktop`, opt-in per agent):**
   - Manages on-demand OCI containers built from `containers/desktop-image/Containerfile` (`command-center-desktop:latest`), connected over Windows named pipe (`//./pipe/podman-machine-default`) or Unix OCI socket via `podmanEngineClient.ts` / `ociTransport.ts`.
   - Mounts only the agent's persistent `data/agents/<agentId>/desktop-home/` to `/home/agent` (plus optional `Shared` mount, `none` by default).
   - **`waitForDesktopReady()`:** Polls X11 display `:1`, Openbox `_NET_SUPPORTING_WM_CHECK`, and Chromium CDP `/json/version` before marking the desktop ready so cold-boot screenshots never return black frames.
   - **Take Over Input Pipeline:** Uses sequential per-agent `inputQueues` (coalescing `mouseMoved`), DOM-to-X11 keysym mapping (`normalizeXdoKey`), `xdotool mousemove --sync` + `--clearmodifiers`, 80ms debounced frame pushes, WebSocket streaming, and a REST fallback (`POST /api/desktops/:agentId/input`).
   - **Hybrid Control:** KasmVNC provides the live Desktop view through an authenticated daemon WebSocket proxy, while Playwright connects to the container's Chromium over a host-only CDP bridge for snapshot-based web tools and host Vault blind autofill.
   - **Lifecycle:** Auto-wakes on demand, auto-sleeps after idle timeout (default 15 minutes), respects global RAM/CPU/PID and concurrent desktop caps, and shuts down cleanly on **Gaming Mode** or Kill Switch teardown.

---

## SQLite Storage Schema

Command Center uses Node's built-in `node:sqlite` (`DatabaseSync`) in WAL mode (`data/command-center.db`) across **28 tables**:

| Group | Tables | Purpose |
| --- | --- | --- |
| **Agents & Providers** | `providers`, `agents` | Provider definitions, slot limits, health telemetry, agent profiles, model routing, approval mode, and environment config |
| **Messaging & Activity** | `channels`, `channel_members`, `agent_sessions`, `messages`, `message_attachments`, `message_steps`, `jobs` | 1-on-1 DMs and multi-agent rooms, per-agent session history/compaction, transcripts, file/image attachment metadata, sanitized activity step traces, and async background jobs |
| **Memory** | `memory_items`, `memory_fts` | Two-tier per-agent memory (`essential` / `searchable`) with SQLite FTS5 full-text indexing |
| **Safety & Audit** | `approvals`, `approval_grants`, `audit_logs` | Pending/resolved Approval Cards, scoped recurring grants, and full tool-call decision audit history |
| **Extensions & Browser** | `mcp_servers`, `agent_mcp_bindings`, `browser_profiles`, `teach_recordings` | MCP server definitions, per-agent tool allowlists/account scopes, persistent Playwright profile metadata, and Teach a Task recordings |
| **Automation** | `routines`, `webhooks` | Cron schedules, run logs, quiet-exit metadata, and local HTTP webhook triggers |
| **Vault** | `vault_handles` | Non-secret metadata only (labels, allowed domains, masked last-4, agent access scope); encrypted secrets live in `data/vault.enc` |
| **Data & UI** | `shared_tables`, `shared_rows`, `dashboards`, `background_assets`, `feedback_reports`, `global_settings`, `schema_meta` | Shared structured tables, agent-managed dashboards, uploaded wallpaper assets, agent/user bug reports & feature requests, typed global settings store, and schema migration tracking |
