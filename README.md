# Command Center

**Command Center** is a self-hosted, locally run multi-agent workspace for Windows 11 (primary) and Linux. It ships as both a local web app and a packaged Electron desktop application (`.exe`), storing all chats, agent workspaces, memory, tool audit logs, dashboards, and encrypted credentials on your own disk in SQLite with zero telemetry and no external control plane.

> **Version:** `0.15.11` — see [CHANGELOG.md](./CHANGELOG.md) for full release history.

---

## Key Features

### Unified 7-Provider Model Layer (Official Paths Only)
Every agent can be pinned to its own provider, model, reasoning effort level, and optional fallback model. No cookie scraping or unofficial session hacks are used.

- **Google:** Official Antigravity ACP CLI (`agy`) or Gemini API key (`GEMINI_API_KEY`).
- **Claude (Anthropic):** Official Claude Code CLI (`claude`) or Anthropic API key (`ANTHROPIC_API_KEY`).
- **ChatGPT (OpenAI):** Official OpenAI Codex CLI (`codex`) or OpenAI API key (`OPENAI_API_KEY`).
- **Grok (xAI):** Official Grok CLI (`grok`, OAuth / device-code) or xAI API key (`XAI_API_KEY`).
- **Fireworks AI:** Official Fireworks AI Serverless API key (`FIREWORKS_API_KEY`, `https://api.fireworks.ai/inference/v1`) with live `/models` discovery, reasoning, vision, and tool calling.
- **OpenRouter:** Official OpenRouter Unified API key (`OPENROUTER_API_KEY`, `https://openrouter.ai/api/v1`) with `/key` validation, live `/models` discovery (200+ models across Anthropic, OpenAI, Google, DeepSeek, Meta, and more), unified reasoning, vision, and tool calling.
- **Local Models:** OpenAI-compatible servers (`llama-server` / `llama.cpp`, Ollama, LM Studio, vLLM) with concurrency slot limits, health checks, and a **Gaming Mode / Pause Local Models** toggle.

### Native Composio Connector (250+ Apps)
- Connect Gmail, GitHub, Slack, Notion, Google Calendar, Linear, Jira, and more via Composio's official v3 REST API (`https://backend.composio.dev/api/v3`) using either 1-click **Browser Login** (`SIGN IN WITH BROWSER`, which pairs via Composio's official CLI login session and stores the key directly in the Vault) or a manual Vault-encrypted `COMPOSIO_API_KEY` (zero plaintext in SQLite).
- Includes Composio-managed OAuth Connect Links, per-agent toolkit allowlists, 4 token-efficient native tools (`composio_list_toolkits`, `composio_search_tools`, `composio_get_connect_link`, `composio_execute_tool`) hidden when disabled, dynamic per-tool risk gating (`READ_ONLY` / `EXTERNAL_SIDE_EFFECT` / `DESTRUCTIVE` / `FINANCIAL`), untrusted output fencing, and optional Hosted MCP Session sync.

### Persistent Multi-Agent Team
- Each agent has an isolated workspace directory containing `AGENTS.md`, `SOUL.md`, `SKILL.md` procedure files, and private `files/`.
- Two-tier long-term memory stored in SQLite with FTS5 full-text search (bounded Essential Memory injected into prompts + searchable archive).
- Animated 8-bit avatar library reflecting live agent state, 1-on-1 direct chats, multi-agent rooms with structured handoffs and anti-loop safeguards, and agent-managed dashboards.
- Self-learning skill loop with a built-in `session-hygiene` skill, version history, and configurable modes (`Suggest`, `Draft`, `Auto`).

### Live Agent Activity Box & Verbose Mode
- Active replies display an animated 3-dot status header (`Thinking`, `Working`, `Waiting for approval`, `Writing`) with elapsed time and step count.
- Collapsible activity drawer inside each message bubble backed by persisted SQLite `message_steps` records.
- Optional **Verbose Mode** (toggle in the composer footer or Global Settings) expands live reasoning, tool inputs/outputs, latency, model info, and safety verdicts — with strict backend secret redaction always enabled.

### Per-Agent Approval Modes & Code-Enforced Safety
Switch approval strictness per agent directly from the composer footer (with global defaults in **Global Settings > Vault & Security**):
- **Manual:** Auto-allows read-only actions inside scope; pauses with an in-chat Approval Card (`Approve`, `Edit`, `Deny`) before every mutation.
- **Smart Auto-Approve:** Auto-runs safe, reversible workspace work; fails closed through a deterministic backend `SafetyClassifier` whenever an action hits a risky category (destructive ops, payments/Vault, external sends, privilege/secrets, unverified shell, outside workspace, config changes, or tainted untrusted data).
- **Unrestricted:** Auto-runs mutations without prompts while keeping hard payment / `vault_fill_card` approvals enforced in code.
- **Kill Switch:** Per-agent **Stop** and global **Stop All** buttons immediately abort active LLM streams, CLI subprocesses, browser actions, and terminal commands.

### Pluggable 3-Tier Sandbox Providers & Personal / Enterprise Setup Profiles
- **Personal vs. Enterprise Setup Profiles:** Choose **Personal** (local-first Tier 1 + optional Tier 2 Podman / `containerd` isolated desktops; full approval mode choices) or **Enterprise** (hardened zero-VM Tier 1 baseline or Tier 3 Remote microVMs; skips local Tier 2 containers and disables `Unrestricted` approval mode) globally in **Global Settings > Environments** and per agent during creation/editing.
- **Tier 1 — Built-in Sandbox (Default, Zero-Install):** Works out of the box with zero external container engine, WSL2, or VM required. Combines WebAssembly/WASI execution (**Wasmtime** Apache 2.0 when installed, or built-in Node `worker_threads` + `node:wasi` Preview1 worker) with native OS isolation (`bubblewrap` on Linux, Seatbelt on macOS, secret-scrubbed scoped subprocess + process-tree Kill Switch on Windows).
- **Tier 2 — Local OCI Runner (Podman-First, Optional):** Runs `isolated_desktop` Linux desktop VMs using rootless **Podman** (Apache 2.0) by default, with optional `containerd` (`nerdctl`) detection.
- **Tier 3 — Remote Linux microVM Runner (Enterprise, Optional):** Connects over authenticated HTTPS/NDJSON (Bearer via host-only Vault handle or mTLS) to a company-hosted **Firecracker** microVM (Apache 2.0) or remote Podman runner, enforcing read-only enterprise policy files (`sandbox-policy.json`). See [docs/REMOTE-SANDBOX-PROTOCOL.md](./docs/REMOTE-SANDBOX-PROTOCOL.md) and [NOTICE](./NOTICE).
- **VM-Only Engine Wake:** Agents granted an `isolated_desktop` environment get `desktop_start_engine`, strictly hidden and blocked for Tier 1 agents.

### Encrypted Local Vault
- AES-256-GCM encrypted store (`data/vault.enc`) protected by Windows DPAPI (`CurrentUser`), POSIX `0o600` key file, or an optional `CC_VAULT_PASSPHRASE` environment variable.
- Stores website logins, TOTP 2FA secrets, payment cards, contacts/addresses, and API keys.
- Domain-verified blind autofill injects credentials directly into Playwright/CDP without ever exposing raw secrets to chat history, LLM context, activity traces, or desktop containers.

### Automation, Composer & Desktop Packaging
- **MCP Hub:** Attach external Model Context Protocol servers per agent with tool allowlists and explicit account scoping.
- **Cron Routines & Local Webhooks:** Scheduled runs with **Test Run / Dry Run**, run history logs, and quiet `"nothing to report"` exits.
- **Composer `+` Menu:** Multi-image/file uploads (also drag-and-drop & `Ctrl+V` paste) plus **Teach a Task** workflow recording that drafts reusable skills or routines from live browser/desktop demonstrations.
- **Global Settings (`Ctrl+,`):** Appearance (themes, custom colors, uploaded/animated wallpapers, dim/blur sliders, Verbose Mode), Context & Memory (global/per-agent auto-compact, memory caps), Providers & Local, Skills & Learning, Vault & Security, Alerts & Backups (desktop toasts, Web Push / `ntfy` / Discord / Telegram, online SQLite backups), Environments (Personal/Enterprise setup profile, Podman/WSL2 health, desktop image builder, Tier 3 remote microVM), and Advanced.
- **Local Auto-Updater:** Packaged Windows `.exe` builds (portable + NSIS installer) check a SHA-256-verified local build feed on startup.

---

## Downloads & Code Signing

Official Windows release installers (`Command Center-Setup-<version>.exe` and `Command Center-<version>-portable.exe`) are built via GitHub Actions ([`.github/workflows/release-win.yml`](./.github/workflows/release-win.yml)) with `SHA256SUMS.txt` and GitHub Build Provenance Attestations.

Free code signing is provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/). See [CODE_SIGNING_POLICY.md](./CODE_SIGNING_POLICY.md) and [docs/SIGNPATH-SETUP.md](./docs/SIGNPATH-SETUP.md).

Licensed under the [Apache License 2.0](./LICENSE).

---

## Prerequisites

- **Node.js `>= 22.5.0`** (uses built-in `node:sqlite`)
- **npm** (workspaces enabled)
- **Optional — Official Provider CLIs:** Install and sign in to whichever subscriptions you use (`agy`, `claude`, `codex`, `grok`), or provide official API keys inside **Settings > Providers & Local**.
- **Optional — Podman (Apache 2.0) / WSL2 (Windows):** Required only if you enable local Tier 2 `isolated_desktop` VM environments for Personal agents (built-in 1-Click Podman installer available inside **Global Settings > Environments**).

---

## Quick Start

```bash
# 1. Install workspace dependencies
npm install

# 2. Run in development mode (shared watcher + daemon on :4040 + Vite web UI)
npm run dev
```

For production/standalone execution:

```bash
# Build shared, daemon, and web bundles
npm run build

# Start the daemon (serves the built web UI from http://127.0.0.1:4040)
npm start
```

### Desktop Packaging & Maintenance Commands

| Command | Purpose |
| --- | --- |
| `npm run desktop:dev` | Build all packages and launch Electron in dev mode |
| `npm run desktop:build` | Build all packages and generate portable `.exe` + NSIS installer in `release/` |
| `npm run desktop:update` | Update a local installed copy from the built release feed |
| `npm run typecheck` | Type-check `shared`, `daemon`, `web`, and `desktop` |
| `npm run version:bump` | Synchronize version metadata across workspaces |
| `npm run mock-llm` | Start a local mock OpenAI-compatible server for testing |

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `CC_DATA_DIR` | `./data` | Root directory for SQLite DB, Vault, agent workspaces, browser profiles, backgrounds, and backups |
| `CC_HOST` | `127.0.0.1` | Interface the Fastify daemon binds to (keep loopback unless using Tailscale/LAN intentionally) |
| `CC_PORT` | `4040` | HTTP / WebSocket port for the daemon |
| `CC_AUTH_TOKEN` | *(unset)* | Optional bearer token for API/WebSocket authentication |
| `CC_VAULT_PASSPHRASE` | *(unset)* | Optional passphrase deriving the Vault master key via `scrypt` instead of OS key wrapping |

---

## Verification Suites

All backend subsystems ship with standalone verification scripts runnable via `npm run <script>`:

| Script | Coverage |
| --- | --- |
| `verify:phase1` | Core daemon, SQLite store, multi-agent chat, workspaces, and provider routing |
| `verify:phase2` | MCP hub, tool allowlists, hard approval gate, and structured memory |
| `verify:phase3` | Cron routines, webhooks, background queue, Playwright profiles, and Vault |
| `verify:phase4` | Multi-agent rooms/handoffs, Teach a Task, telemetry, and shared tables |
| `verify:acp` | Google Antigravity ACP bridge and warm session pooling |
| `verify:dashboards` | Agent-managed dashboards and widget CRUD |
| `verify:composer` | Composer `+` menu attachments, multimodal payloads, and Teach a Task flow |
| `verify:providers` | 5-provider adapter normalization, CLI detection, auth/rate-limit handling, abort |
| `verify:environment` | Local environment runtime, browser CDP bridge, terminal streaming, files |
| `verify:desktop-env` | Isolated desktop lifecycle, hardening, Take Over input, `desktop_start_engine` |
| `verify:sandbox-tier1` | Tier 1 Built-in Sandbox (zero-install startup, env scrubbing, WASI sandbox, Kill Switch, policy) |
| `verify:sandbox-tier2` | Tier 2 Podman-first OCI runner, policy blocking, dynamic switching, `localhost/` image tags |
| `verify:sandbox-tier3` | Tier 3 Remote Firecracker runner, NDJSON streaming, file sync, zero-leak Vault, enterprise locks |
| `verify:feedback-oci` | Tier 2 OCI engine fallback/naming fixes, Feedback Hub agent tools, redaction, and REST CRUD |
| `verify:settings` | Global settings persistence, live hot-reload, backgrounds, and memory cap enforcement |
| `verify:approval-modes` | `Manual` / `Smart Auto-Approve` / `Unrestricted` and `SafetyClassifier` rules |
| `verify:activity` | Activity streaming events, SQLite `message_steps`, redaction, and abort handling |
| `verify:tokens` | Prompt-cache prefix stability, context-gated tool schemas, compact snapshots, truncation |
| `verify:updater` | Desktop updater feed validation and SHA-256 verification |

---

## Documentation

- [ARCHITECTURE.md](./ARCHITECTURE.md) — System design, monorepo layout, provider abstraction, token-efficiency pipeline, execution runtimes, and SQLite schema.
- [SECURITY.md](./SECURITY.md) — Approval modes, `SafetyClassifier`, Encrypted Vault, 3-tier sandbox isolation, network boundaries, and pre-public hardening checklist.
- [docs/REMOTE-SANDBOX-PROTOCOL.md](./docs/REMOTE-SANDBOX-PROTOCOL.md) — Tier 3 HTTPS/NDJSON remote microVM runner protocol & enterprise policy JSON spec.
- [NOTICE](./NOTICE) — Apache-2.0 attributions for Wasmtime, Podman, and Firecracker.
- [CHANGELOG.md](./CHANGELOG.md) — Release-by-release changelog.
