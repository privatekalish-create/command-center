# Command Center — Agent & Team Guide

**Command Center** is a self-hosted, local-first multi-agent workspace for Windows 11 (primary) and Linux, with a Capacitor 7 Android companion APK. It stores chats, agent workspaces, memory, tool audit logs, dashboards, and encrypted credentials on disk in SQLite (`node:sqlite` WAL) with zero telemetry.

- **Public GitHub Repo:** `https://github.com/privatekalish-create/command-center` (Apache-2.0, SignPath Foundation signing)
- **Stack:** Node `>= 22.5.0`, Fastify, SQLite WAL + FTS5, React + Vite, Electron, Capacitor 7 (Android)

---

## Monorepo Layout & 6-Lane Team Ownership

When running `/swarm` or multi-agent waves, assign each worker **one exclusive lane** so edits never collide:

| Lane | Exclusive Ownership | Responsibilities |
| --- | --- | --- |
| `contracts` | `packages/shared/` | Shared Zod schemas & TS types. Run in **Wave 1** whenever cross-package contracts change and post exact signatures before downstream lanes edit. |
| `daemon-core` | `apps/daemon/` | Fastify routes, SQLite WAL/FTS5, 7-provider router, approval/safety engine, 92 built-in tools, MCP Hub, Composio, Tier 1/2 sandboxes, `verify:*` suites. |
| `web-ui` | `apps/web/src/` | React UI, Obsidian/Light/High-Contrast themes, modals, Command Palette, foldable shell, API & mobile bridge callers. |
| `desktop-win` | `apps/desktop/` | Electron `main.ts`, `preload.ts` (bundled to `dist/preload.cjs`), tray, local auto-updater, Windows NSIS/portable packaging & installer scripts. |
| `android-mobile` | `apps/mobile/` | Capacitor 7 config, Kotlin plugins (`MainActivity`, `FoldableBridgePlugin`, `SecureHostStorePlugin`, `QrScannerPlugin`, `PrivateLanCleartextGuard`), AndroidManifest, Gradle. |
| `verifier-qa` | *(read-only — never edits code)* | Reviews security invariants, runs `typecheck`/`verify:*`/`mobile:sync`, builds & installs desktop locally, captures Playwright visual screenshots. |

### Choke-Point Coordination Rules
- Only **one** worker may edit `packages/shared/src/types.ts`, `apps/daemon/src/routes/api.ts`, or `apps/web/src/App.tsx` at a time.
- If two features must edit the same subsystem simultaneously, use `workspace:"share"` worktrees and integrate cleanly before killing workers.
- Keep the backlog in **GitHub Issues** (labeled with `bug` / `enhancement` and `area:*` labels), not in long chat histories.
- Kill finished workers between waves (never kill `monitor` during an active swarm).

---

## Hard Security & Architectural Invariants

1. **Zero Docker Desktop:** Tier 1 Built-in Sandbox (Wasmtime/WASI + native OS isolation) is the default. Tier 2 is optional rootless **Podman** (Apache-2.0) + optional `containerd`. Never re-add Docker Desktop prompts or required dependencies.
2. **Host-Only Vault:** Secrets live encrypted in `data/vault.enc` (AES-256-GCM). Never expose raw Vault secrets to LLM context, chat history, activity traces, or containers.
3. **Fail-Closed Safety & LAN Bind Auth:**
   - Refuse `0.0.0.0` (`lanListen: true`) with HTTP `400` unless Remote Bearer Auth is enabled.
   - Disabling Remote Auth must ALWAYS revert persisted `host` in `data/config.json` back to `127.0.0.1`.
   - Keep hard payment (`vault_fill_card`) and `dashboard_delete` approval floors enforced in daemon code.
   - `apps/daemon/src/index.ts` must forcefully close idle/active HTTP connections on shutdown (with timeout) so open SSE/WebSocket clients never deadlock Electron restarts.
4. **Static Regression Guards (`verify:wave3` Check 6):**
   - `apps/web/src/components/env/LiveDesktopPanel.tsx` must **never** contain the substring `crosshair`.
   - `apps/web/src/components/chrome/TopStatusBar.tsx` must **never** nest `useEffect` calls.
5. **README Version Sync:** Preserve `> **Version:** \`X.Y.Z\`` in `README.md` so `scripts/syncVersion.mjs` keeps updating it automatically.
6. **Public Repo Hygiene:** Keep `privatekalish-create/command-center` **public** (required for SignPath Foundation code signing). Never commit PII, real keys, or screenshots captured from real `data/`.

---

## Environment & Tooling Conventions

- **Shell (Windows PowerShell 5.1):** Always invoke `npm.cmd` and `npx.cmd`. Chain dependent steps with `; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }` (never `&&` or `||`).
- **Git & GitHub CLI:** Use the GitHub plugin's `gh.cmd` launcher and **never** chain `git` and `gh.cmd` in the same shell command.
- **Untracked Folder:** **NEVER** touch, delete, or stage `troodon-valley/`. Always `git add` explicit paths (never `git add -A`).
- **Isolated Testing:** Always run verification scripts and Playwright captures against a disposable temp `CC_DATA_DIR` (`os.tmpdir()`), never against the repo's `data/` folder.
- **Push Policy:** Do not push to `origin` unless the user asks for it.

### Key Scripts

```powershell
npm.cmd run typecheck                 # Builds shared + daemon, typechecks web + desktop
npm.cmd run build                     # Builds shared, daemon, and web bundles
npm.cmd run desktop:build             # Packages Windows portable + NSIS installer into release/
npm.cmd run desktop:update            # Silently updates installed Windows desktop app from release/
npm.cmd run mobile:sync               # Builds web bundle & runs Capacitor sync for Android
npm.cmd run verify:mobile-pairing     # QR pairing, per-device tokens, LAN bind & Tailscale tests
npm.cmd run verify:settings           # Settings, remote auth cookies, CORS, backups
npm.cmd run verify:updater            # Desktop updater feed & SHA-256 verification
npm.cmd run verify:wave3              # Table validation, tokens, static regression guards
npm.cmd run verify:wave5-bugs         # Bug regression suite
npm.cmd run verify:wave5-features     # Tool parity, file suite, caching, lazy schemas
npm.cmd run verify:sandbox-tier1      # Tier 1 Built-in Sandbox
npm.cmd run verify:sandbox-tier2      # Tier 2 Podman-first OCI runner
```

---

## Workspace Skills (`.agents/skills/`)

Load the relevant skill on demand before running its workflow:

- `swarm-org` — Organizing `/swarm` waves, channels, and single-HQ execution across the 6 lanes.
- `bug-wave` — Triaging, fixing, verifying, commenting, and closing GitHub issue waves.
- `release-desktop` — Version bumps, local Windows builds/installs, and SignPath GitHub releases.
- `release-mobile` — Capacitor Android sync, Kotlin/foldable invariants, CI APK builds, and LAN/Tailscale pairing.
- `qa-visual` — Headless Playwright visual verification at `1440×900` (desktop) and `760×840` (foldable).
