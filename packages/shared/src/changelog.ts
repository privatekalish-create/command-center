import { z } from 'zod';

export const ChangelogChangesSchema = z.object({
  added: z.array(z.string()).optional(),
  changed: z.array(z.string()).optional(),
  fixed: z.array(z.string()).optional(),
});
export type ChangelogChanges = z.infer<typeof ChangelogChangesSchema>;

export const ChangelogEntrySchema = z.object({
  version: z.string(),
  date: z.string(),
  title: z.string(),
  changes: ChangelogChangesSchema,
});

export interface ChangelogEntry {
  version: string;
  date: string;
  title: string;
  changes: {
    added?: string[];
    changed?: string[];
    fixed?: string[];
  };
}

export const AppChangelogQuerySchema = z.object({
  version: z.string().trim().min(1).max(40).optional(),
  limit: z.number().int().min(1).max(50).default(5),
  query: z.string().trim().max(200).optional(),
});
export type AppChangelogQuery = z.infer<typeof AppChangelogQuerySchema>;

export const AppChangelogResponseSchema = z.object({
  currentVersion: z.string(),
  version: z.string(),
  totalEntries: z.number().int().min(0),
  returnedEntries: z.number().int().min(0),
  entries: z.array(ChangelogEntrySchema),
  source: z.enum(['changelog_md', 'bundled']).optional(),
});
export type AppChangelogResponse = z.infer<typeof AppChangelogResponseSchema>;

export const APP_VERSION = '0.27.0';

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: '0.27.0',
    date: '2026-12-30',
    title: 'Tailscale-Only Mobile Server Connection',
    changes: {
      changed: [
        '**Tailscale-Only Mobile Pairing (`types.ts`, `api.ts`, `remoteAuth.ts`, `main.ts`, `preload.ts`, `hostProfiles.ts`, `MobilePairingCard.tsx`, `MobileOnboarding.tsx`, `PrivateLanCleartextGuard.kt`):** Restricted mobile pairing to Tailscale only (`https://*.ts.net` preferred, `http://100.64.x.x:4040` fallback), removed Managed Cloudflare Tunnel and Windows Firewall LAN pairing controls, and tightened daemon, web, and Android guards to accept only Tailscale and loopback hosts.',
      ],
    },
  },
  {
    version: '0.26.1',
    date: '2026-12-30',
    title: 'Wave 10 CodeQL Security Hardening',
    changes: {
      fixed: [
        '**CodeQL `#112`–`#126` Resolved (Zero Open Alerts):** Replaced backtracking regexes in `ChatBridgeManager.parseCommand` and `skillAutoReviser` with linear string parsing, switched `avatar-frames` SVG fallback to static constant SVGs with `Content-Security-Policy: sandbox`, and hardened `SitesManager` / `registerSiteRoutes` with inline `fs.realpathSync` + `startsWith(rootPrefix)` containment before every filesystem access.',
      ],
    },
  },
  {
    version: '0.26.0',
    date: '2026-12-30',
    title: 'Wave 10: CodeQL Zero, Bugs #134/#136, Wave 10 Features & Windows/Android Epics',
    changes: {
      added: [
        '**Chat Bridges (`#129`):** Added `chat_bridges` persistence, `ChatBridgeManager`, and `ChatBridgesPanel` with approval and digest routing controls.',
        '**Visual Workflows (`#130`):** Added `workflows` and `workflow_runs` tables, `WorkflowEngine` DAG validation, approval nodes, and `WorkflowCanvasModal`.',
        '**Local Voice Dictation (`#132`):** Added `LocalVoiceService` with local Whisper probe, privacy-strict safety, 15 MB audio limit, and `VoiceDictationPane`.',
        '**Two-Tier Memory (`#135`, `#138`):** Normalized memory tiers to `essential` and `searchable`, added `memory_auto_capture_meta` run tracking, and enforced essential-memory prompt budgeting with `memory_search` guidance.',
        '**Skill Auto-Revision (`#137`):** Added `skill_revisions` persistence and `skillAutoReviser` correction detection.',
        '**Wave 10 Built-In Tools (`#139`–`#144`, `#146`):** Added `routine_no_update`, `html_render` bounded card (`HtmlCardFrame`), `site_publish` / `site_get` (`SitesManager`, `PublishedSitesPanel`), `await_event` (`EventWaitRegistry`), `agent_usage_report` spend report, and `agent_export` avatar state frames.',
        '**Composio Catalog (`#145`):** Added offline fallback catalog with category filtering and install-state classification.',
      ],
      fixed: [
        '**CodeQL Zero (`#107`–`#111`):** Hardened static-analysis invariants across daemon and web with zero suppressions and zero open CodeQL alerts.',
        '**OpenCode API & CLI (`#134`, `#136`):** Fixed OpenCode API adapter issues and registered the `opencode_cli` provider family with CLI parity.',
      ],
    },
  },
  {
    version: '0.25.0',
    date: '2026-12-29',
    title: 'Tailscale-Free LAN QR Pairing & Managed Cloudflare Tunnel',
    changes: {
      added: [
        '**Option 1 — Same-Wi-Fi LAN QR Pairing (`capacitor.config.ts`, `remoteAuth.ts`, `main.ts`, `preload.ts`, `MobilePairingCard.tsx`, `hostProfiles.ts`):** Switched Capacitor `server.androidScheme` to `http` (keeping `allowMixedContent: false` and private-LAN-only guards) so Android can pair over direct `http://192.168.x.x:4040` Wi-Fi without Tailscale. Added Private Network Access CORS headers, expanded virtual-adapter filtering and `<= 5` QR URL capping (`MAX_PAIRING_QR_BYTES = 650`), raced candidate probes with a ~200ms LAN grace window, stopped overriding saved `config.json` `port` unless `CC_PORT` is set, added Windows Defender Firewall status + Public/Private NIC detection with one-click UAC rule creation, and gated loopback-only or `restartRequired` QR codes.',
        '**Option 2 — Managed Cloudflare Tunnel (`cloudflareTunnelController.ts`, `config.ts`, `index.ts`, `api.ts`, `types.ts`, `MobilePairingCard.tsx`):** Added a managed `cloudflared` controller supporting zero-account Quick Tunnels (`https://*.trycloudflare.com`) and Named Tunnels (custom `https://` hostname with Vault-encrypted token `cc_cloudflare_tunnel_token`). Enforces fail-closed HTTP `400` when Remote Auth is disabled, stops on Remote Auth disable or daemon shutdown, injects active tunnel HTTPS URLs into QR pairing candidates, and adds setup/status/privacy controls in `MobilePairingCard.tsx`.',
      ],
      fixed: [
        '**Mobile Onboarding Port Placeholder (`MobileOnboarding.tsx`):** Updated stale `4310` placeholder port to `4040`.',
      ],
    },
  },
  {
    version: '0.24.1',
    date: '2026-12-29',
    title: 'Unfolded Foldable UI Overhaul & Single-Latest-APK Drive Sync',
    changes: {
      changed: [
        '**Unfolded Foldable Dual-Pane UX Overhaul (`FoldableWorkspaceShell.tsx`, `ChatComposer.tsx`, `OperationsConsole.tsx`, `IntelDrawer.tsx`, `RosterRail.tsx`, `theme.css`):** Eliminated 3-column crush on unfolded foldables (600-1039px) by routing the roster toggle to the slide-over drawer below 1040px, added a toggleable right pane for full-width chat, widened flat dual-pane splits to 54% Chat / 46% Right Pane, added CSS container queries for a full-width 2-row chat composer below 460px, made empty-state prompt cards container-responsive, kept docked inspector tabs on a single scrollable row, and cleaned up touch-drawer footer badges and shortcuts.',
        '**Single-Latest-APK Google Drive Sync (`scripts/driveSyncHelper.mjs`, release skills):** Added `androidApk` tracking to `SYNC_MANIFEST.json` so each release replaces and renames the existing Command Center APK in place on Google Drive, keeping only the latest APK present.',
      ],
    },
  },
  {
    version: '0.24.0',
    date: '2026-12-29',
    title: 'Wave 9: CodeQL Zero, Core Bug Fixes & Feature Upgrades (#119–#128, #133)',
    changes: {
      added: [
        '**Full Auto Approval Label (`#120`):** Renamed user-facing `"Unrestricted"` labels to `"Full Auto"` while keeping `unrestricted` enum compatibility and hard-floor qualifier.',
        '**SOUL → Persona Rename & 9 Starter Presets (`#121`):** Renamed user-facing `"SOUL"` copy to `"Persona"` and added 9 curated `PERSONA_PRESETS` in `@command-center/shared` wired into the Persona picker.',
        '**Auto-Capture Durable Memories (`#123`):** Added post-turn deterministic memory extraction with dedupe, undo/pin-to-core routes and UI actions, and an Auto-Capture Memories toggle.',
        '**20 New Built-In Agent Tools — 135 Total (`#128`):** Added `web_fetch`, `feedback_get_report`, webhook CRUD/logs, `desktop_copy_*`, `routine_get_runs`, channel room CRUD, `table_query` filter/sort/pagination, `agent_compact_context`, browser upload/downloads/evaluate, `env_delete_shared_file`, and `agent_delete`/`import`/`export` with 1:1 safety parity and `verify:wave9` (10/10).',
        '**OpenCode Free-Tier Provider (`#133`):** Added OpenCode Zen adapter (zero-key free tier + optional key) with `isFree` model metadata and `FREE` badges in UI model pickers.',
      ],
      fixed: [
        '**CodeQL #105 & #106:** Replaced variable-duration timeout in `waitForInboxReply` with fixed-interval deadline polling and blocked all `data:` URIs in `hasDangerousUriScheme`.',
        '**Context Telemetry (`#119`):** Restored provider-exact `source: "provider"` telemetry and `providerOverheadTokens`.',
        '**Persona Directive Precedence (`#122`):** Framed Persona directives with binding `<directive_precedence>` over standing orders.',
        '**Desktop, Tool Search, Dashboard & Inbox Bugs (`#124`–`#127`):** Filtered X11 ghost windows and unescaped `wmClass`; fixed `tool_search` category boundaries & DM filtering; prevented duplicate widget titles; returned explicit `mountMode: "none"` and refreshed read status/timestamp.',
      ],
    },
  },
  {
    version: '0.23.1',
    date: '2026-12-29',
    title: 'Workstation Typing Portrait Animations & 3D Renderer Polish',
    changes: {
      changed: [
        '**Seated-at-Keyboard Typing Poses Across All 12 Models (`apps/web/src/assets/portraits3d/`, `catalog.ts`, `types.ts`, `buildPortraitAssets.py`, `renderer.ts`):** Reworked typing animations with identity-locked seated workstation frames (`typing_a.webp`, `typing_b.webp`, `typing_depth_normal.webp` across all 12 characters — 96 offline WebP assets / `3.10 MB`), scale-matched camera dolly pullback and bust crossfade, motion-compensated alternating hand/fingertip strikes, backlit mechanical keycap LED flares, per-model keyboard bounds, overscan orbit backdrop skirt geometry (`PLANE_OUTER_SIZE = 2.24`), and 2D fallback typing playback.',
        '**3D Renderer Performance & Idle Polish (`renderer.ts`):** Added eye-strip masked blinking (`eyeMaskY`/`eyeMaskX`), two-tier geometry LOD (`28×28` for `<= 96px` thumbnails vs `96×96` for large portraits), settled idle thumbnail pacing (`~10fps` when `> 4` slots are active), clamped simulation clock (`simTimeSec`) to avoid wall-clock stall phase aliasing, and per-slot delta timing for smooth `subtle` motion mode transitions.',
      ],
    },
  },
  {
    version: '0.23.0',
    date: '2026-12-28',
    title: 'Live Portrait Typing Animations & 6 Meta Muse-Inspired 3D Avatars',
    changes: {
      added: [
        '**Live Portrait Typing Animations (`apps/web/src/lib/portraits3d/renderer.ts`, `packages/shared/src/types.ts`, `AgentAvatarIcon.tsx`, `OperationsConsole.tsx`, `RosterRail.tsx`, `App.tsx`, `theme.css`):** Added `isAgentActivityTypingPhase` and `LiveTurnActivity.agentId` to drive live 3D depth-mesh typing kinematics directly on agent portraits (forward focus lean, alternating shoulder typing cadence, keystroke nod/scan, cyan-emerald console screen bounce & Fresnel rim pulse, smooth settle to idle), throttled 2D fallback typing loop, `data-portrait-typing` sync, `prefers-reduced-motion` support, and `waiting_approval` / `offline` / `freeze` precedence rules.',
        '**6 New Meta Muse-Inspired 3D Avatars — 12 Total (`apps/web/src/assets/portraits3d/`, `catalog.ts`, `PortraitStudio.tsx`):** Added 6 new offline Meta Muse-inspired character portrait sets (`muse-oracle`, `solaris-muse`, `kestrel-synth`, `vesper-automaton`, `helios-curator`, `lyra-nexus`) compiled into 30 new `512×512` WebP assets (`60` total offline WebPs, `2.20 MB`), expanding `PORTRAIT_3D_MODEL_IDS` to 12 selectable models.',
        '**Expanded 3D Portrait Verification Suite (`verify3dPortraits.ts`):** Expanded `npm run verify:portraits-3d` (8/8) covering 12-model persistence, idle→typing→settled-idle cadence, waiting_approval precedence, DM↔Room hero transitions, clipping bounds, and 2D fallback animation.',
      ],
    },
  },
  {
    version: '0.22.0',
    date: '2026-12-28',
    title: 'CodeQL Security Hardening (104 Alerts) & Wave 8 Release (#101–#111)',
    changes: {
      added: [
        '**Built-in App Changelog Tool (`#101`):** Added read-only `app_get_changelog` tool returning current version, build info, and release notes with zero approval required.',
        '**Feedback Hub Completion Notifications (`#102`):** Added SQLite resolution metadata, `POST /api/feedback/:id/mark-seen` & `mark-all-seen`, SSE `feedback_resolved` toast, `RosterRail` unseen badge, and separated **Recently Completed** section in `FeedbackModal`.',
        '**Teach a Task Parity (`#103`, `#105`):** Embedded structured `TaughtSkillWorkflow` markdown blocks, added `GET/PATCH /api/agents/:id/taught-skills` & `POST .../replay` (Browser & Isolated Desktop VM), added `taught_skill_replay` tool, and built `TaughtSkillStepEditor` with Replay / Edit / Re-record / Last Run badges.',
        '**Background Task Completion Notices (`#104`, `#106`):** Emitted `task_completed` SSE notifications gated by `shouldNotifyOnAgentTaskCompletion`, with completion toasts (**Open** / **Mute** / **Dismiss**), `RosterRail` badges, per-agent toggle, and mute settings.',
        '**Canonical Approval Policy Matrix (`#111`):** Unified daemon and Web UI onto `packages/shared/src/approvalPolicy.ts` (10 action classes across `manual`, `smart_auto`, `unrestricted`) with live `GLOBAL` / `OVERRIDE` badges, reset, and inline tier diff preview.',
        '**Built-in Native Web Search (`#108`):** Added zero-API-key `web_search` tool (`tainted: true` untrusted fencing; 115 built-in tools total with `migration_wave8_tools_v1`).',
        '**Wave 8 Verification Suite (`verifyWave8Backend.ts`):** Added `npm run verify:wave8` (7/7 checks).',
      ],
      fixed: [
        '**104 CodeQL Code Scanning Alerts Resolved (Zero Suppressions):** Fixed critical SSRF (`feedbackService.ts`, fail-closed `feedbackRelayUrl`), installed `@fastify/rate-limit@^10.3.0` (`0` vulnerabilities) across all 27 missing rate-limiting alerts, eliminated 36 polynomial ReDoS patterns + `new RegExp` injection (linear Thompson NFA), hardened 16 path-injection checks (`realpathSync` containment), fixed 8 DOM XSS sinks + `LiveDesktopPanel.tsx` raster Blob frames, fixed `<script>` fixed-point scanner, clamped timer/buffer allocations, removed shell execution in `cliInstallManager.ts`, and redacted env logs in `runGradle.mjs`.',
        '**Unrestricted Mode Prompting Bugs (`#107`):** Evaluated `unrestricted` before tainted/manual/MCP overrides and reloaded live agent config per call while preserving hard security floors (`vault_fill_card`, `dashboard_delete`, `table_delete`, opt-in `host_desktop_*`).',
        '**Malformed Tool Calls & Elided Output Flags (`#109`):** Added `toolCallValidation.ts` across all 7 non-CLI API adapters, raw-text tool-call detection with bounded retry error surfacing, and `[OUTPUT_ELIDED: ...]` markers.',
        '**Context Panel Breakdown Arithmetic (`#110`):** Fixed `sessionCompactor.ts` and `SessionHistoryModal.tsx` (Hamilton rounding) so the 4 buckets sum cleanly to the displayed header Total.',
      ],
    },
  },
  {
    version: '0.21.0',
    date: '2026-12-28',
    title: 'Hyper-Realistic 3D Depth-Displaced Agent Portraits & State Animations',
    changes: {
      added: [
        '**6 Offline Hyper-Realistic 3D Portrait Models (`apps/web/src/assets/portraits3d/`, `catalog.ts`, `types.ts`):** Added 6 studio CGI characters (`vanguard-architect`, `atelier-strategist`, `biolab-analyst`, `cyber-sentinel`, `nova-engineer`, `aegis-synth`) compiled into 30 bundled `512×512` WebP assets (`idle`, `blink`, `working`, `waiting`, and lossless RGBA `depth_normal` maps totaling `1.06 MB`), operating 100% offline with zero external network requests.',
        '**Three.js 3D Depth-Displaced Bust & Shader Engine (`renderer.ts`):** Built a shared single-context WebGL renderer driving a `96×96` depth-displaced bust mesh with custom GLSL shaders for organic breathing, 3D head/neck tilt and lean, randomized per-slot natural blinking, pixel-locked expression crossfading, normal-mapped Fresnel studio rim lighting, `working` console screen bounce, `subtle` / `static` / `prefers-reduced-motion` support, `webglcontextlost` recovery, and photorealistic 2D Canvas fallback.',
        '**Live State Animations & Interactive 3D Portrait Studio (`AgentAvatarIcon.tsx`, `PortraitStudio.tsx`, `agentProvisioner.ts`):** Wired `resolveAgentPortraitState(status, pendingApprovalsCount)` across Web, Windows Desktop, and Android with interactive drag-to-orbit inspection, `IDLE` / `WORKING` / `WAITING APPROVAL` state switcher, 6-model gallery, and `toolPolicy.portrait3d` persistence.',
        '**Offline Portrait Compiler & Verification Suite (`buildPortraitAssets.py`, `verify3dPortraits.ts`):** Added env-configurable `CC_PORTRAIT_SOURCE_DIR` asset compiler and `npm run verify:portraits-3d` (7/7 checks covering all 30 WebP assets, state/persistence units, desktop frame-diffs, foldable/mobile layouts, zero external requests, and disabled-WebGL 2D fallback).',
      ],
      changed: [
        '**Legacy Pixel-Art Portrait Removal & Cross-Surface Bundle Sync:** Replaced `apps/web/src/lib/pixelPortraits/*` and `verifyPixelPortraits.ts` with the 3D portrait engine, shrunk `three-vendor` from `652.60 kB` to `524.73 kB`, and synced all 30 hashed `.webp` assets to Capacitor Android and Windows Desktop.',
      ],
    },
  },
  {
    version: '0.20.0',
    date: '2026-12-28',
    title: 'Wave 7 Release: 21 Issues & Features (ACP Context/Inbox, Desktop & Host Control, Tables/Inspector UX & Skills)',
    changes: {
      added: [
        '**Isolated Desktop Introspection & Control (`#70`):** Added 6 `isolated_desktop`-gated `desktop_*` tools for window/screen inspection and control in `containerDesktopRuntime.ts` and `builtinTools.ts` (112 built-in tools total).',
        '**Multi-Agent Channel, Inbox & Discovery Tools (`#82`, `#83`):** Added `channel_post_message`, `channel_read_messages`, `agent_archive_inbox`, `awaitReplyTimeoutMs`, rich peer metadata, tokenized `tool_search`, and `agent_message_delivery` SSE + durable delivery indicators replacing `qwake-*` queue pollution.',
        '**Sidebar Context Menu, Tables Revamp & Dashboard Reordering (`#84`, `#85`, `#90`, `#92`):** Added sidebar right-click context menu & inline Quick Message (`RosterRail.tsx`), master-detail UX overhaul for `TablesModal.tsx`, scratch tables with `/api/tables/sweep`, and widget reordering in `DashboardView.tsx`.',
        '**Learned/Taught Skills Lifecycle & Teach Target Selector (`#88`, `#100`):** Added Inspector **Approve & Keep** / inline **Edit** / **Delete** skill controls (`IntelDrawer.tsx`) and Browser vs. Isolated Desktop VM target selection in `TeachTaskModal.tsx` and `teachRecorder.ts`.',
        '**Opt-In Host Desktop Control, Agent Import & Tier 1 Clarity (`#89`, `#91`, `#93`):** Added per-agent `allowHostDesktopControl` (`hostDesktopDriver.ts`) with fail-closed approval floors and Vault/API-key redaction, `POST /api/agents/import` (`agentImporter.ts`, OpenBot JSON + Markdown), and `"Sandboxed Host"` Tier 1 labeling.',
        '**Vertical Inspector Flow & Calm Pixel Portraits (`#94`, `#98`):** Reflowed `IntelDrawer.tsx` into a vertical top-to-bottom layout and updated pixel-art portraits (`AgentAvatarIcon.tsx`, `pixelPortraits/`) with calm idle breathing and animated working typing states.',
        '**Wave 7 Verification Suites (`verifyWave7Bugs.ts`, `verifyWave7Features.ts`, `verifyWave7Ui.ts`):** Added `verify:wave7-bugs` (5/5), `verify:wave7-features` (9/9), and `verify:wave7-ui` (Playwright desktop + mobile).',
      ],
      fixed: [
        '**Session Context Meter & ACP Context Lifecycle (`#81`, `#96`):** Fixed session context meter breakdown and `messageCount`/`preview` consistency (`SessionHistoryModal.tsx`), fixed ACP `hasActivePersistentSession` single-colon key lookup, added `turn_total` context tracking with pre/post-turn auto-compact + session invalidation, and added `agent_get_context_status`.',
        '**Mid-Turn Inbox Surfacing & Readable Peer Names (`#95`, `#97`):** Replaced raw `aim-...` IDs with human-readable peer names and surfaced busy-recipient mid-turn inbox messages across stateless and `acpToolBridge` loops with post-turn wake.',
        '**Mobile/Tailscale Drawer Scroll, Exec Truncation Metadata & Webcam Capture (`#86`, `#87`, `#99`):** Fixed mobile/Tailscale drawer visibility & touch scrolling (synced to Capacitor Android), added explicit truncation metadata to `terminal_exec` / `desktop_exec`, and added `WebcamCaptureModal.tsx` with `getUserMedia` capture, workspace `photos/` upload, and media-track cleanup.',
      ],
    },
  },
  {
    version: '0.19.1',
    date: '2026-12-28',
    title: 'Dependency Security Remediation & Zod v4 Upgrade',
    changes: {
      fixed: [
        '**GitHub Dependabot Security Remediation (23 Alerts Resolved — 20 High, 3 Moderate):** Upgraded `zod` from `^3.25.76` to `^4.6.7`, added version-range-pinned npm `overrides` (`tar@^8.2.3`, `minimatch@^11.0.28` for `^9.0.3`/`^10.2.5`, `semver@^7.8.6` for `~7.7.3`) while preserving legacy Electron packaging trees (`minimatch@3/5`, `semver@5/6`), and regenerated `package-lock.json` to reach `0` open Dependabot alerts and `0` `npm audit` vulnerabilities.',
        '**Zod v4 Schema Compatibility & Partial-Patch Regression Guard (`types.ts`, `sandboxRegistry.ts`, `api.ts`, `builtinTools.ts`, `verifySettings.ts`):** Converted single-argument `z.record(...)` calls to `z.record(z.string(), ...)` and nested `.default({})` schemas to `.prefault({})`, added `stripSchemaDefaults` / `partialWithoutDefaults` with exported patch schemas (`AgentEnvironmentConfigPatchSchema`, `AppearanceSettingsPatchSchema`, `SandboxPolicySettingsPatchSchema`) so partial PATCH requests never clobber omitted fields with defaults, and added Check 11 to `verifySettings.ts`.',
      ],
    },
  },
  {
    version: '0.19.0',
    date: '2026-12-27',
    title: 'Animated 16-Bit Pixel-Art Agent Portraits, Customizer & Prompt Studio',
    changes: {
      added: [
        '**Animated 48×48 16-Bit Pixel-Art Portrait Renderer (`AgentAvatarIcon.tsx`, `apps/web/src/lib/pixelPortraits/`, `theme.css`):** Replaced static avatars with native `48×48` `<canvas>` SNES/GBA RPG bust sprites scaled with `image-rendering: pixelated`, pooled `8–12 fps` animations (`idle`, `working`, `waiting`, `error`), frame-0 freezing on historical `20px` past-message avatars, automatic `IntersectionObserver` / `visibilitychange` pausing, `data-avatar-motion` and `prefers-reduced-motion` support, and automatic legacy SVG fallback (`data-portrait-fallback="svg"`).',
        '**Layered Character Customizer & Cross-Device Persistence (`PortraitStudio.tsx`, `AgentModal.tsx`, `storage.ts`):** Added 8 curated 24-color 16-bit palettes and live layered composition (`bodyTone`, `eyes`, `hairStyle` + `hairColor`, `outfit` + `outfitColor`, `accessory`) with swatches, prev/next arrows, randomize, and 4-state live preview; persisted locally in `localStorage` (`cc_agent_portraits_v1`) and mirrored to `agent.toolPolicy.pixelPortrait` via `api.updateAgent` (capping mirrored PNG data URLs at `<= 16 KB` with zero backend/SQLite migrations).',
        '**Deterministic Prompt-to-Character Generator & Image Quantizer (`promptGenerator.ts`, `quantizer.ts`, `localImageClient.ts`):** Added seeded keyword-to-layer/palette generation with `Regenerate`, `Randomize Seed`, and `Save to Agent`, local image upload/drop `48×48` palette quantization + indexed PNG encoding, and SSRF-hardened optional local image model endpoints (`/v1/images/generations` and `/sdapi/v1/txt2img` restricted to loopback/LAN/Tailscale).',
        '**Signature Default Rollout & Quick Studio Access:** Enabled animated pixel portraits for all agents by default (Engineer goggled-mechanic demo, Coordinator commander, Researcher archivist, plus deterministic seeded characters), wired all 7 avatar call sites (`RosterRail`, `OperationsConsole`, `DashboardView`, `FoldableWorkspaceShell`, `MobileApprovalsJobsView`, `App`, `AgentModal`), and made clicking the active agent\'s portrait in the chat header or empty-chat hero open `AgentModal` directly to the Portrait Studio.',
        '**Pixel Portrait Verification Suite (`verifyPixelPortraits.ts`):** Added `npm run verify:pixel-portraits` (8/8 checks covering palettes, prompt determinism, rollout presets, 48×48 layer composition, quantization, 16 KB mirror cap, and SSRF/redirect/content-type guards).',
      ],
    },
  },
  {
    version: '0.18.1',
    date: '2026-12-27',
    title: 'Wave 6 Desktop VM Fixes, Android Companion APK & Safe LAN Pairing',
    changes: {
      fixed: [
        '**VM Engine One-Click Recovery & Auto-Refresh UI (`#67`):** Deduplicated concurrent engine starts in `Tier2OciSelector` and `ContainerDesktopRuntime`, added readiness polling with refreshed `health` and `sandboxSnapshot` on `POST /api/environments/engine/start`, added opt-in `{ autoStartEngine: true }` on `POST /api/desktops/:agentId/wake`, added header `Start Engine` + offline card `Start & Wake` / `Start / Recover Engine` with progress spinner in `LiveDesktopPanel`, and added top-level `START / RECOVER ENGINE` + offline banner above Tier 1 + loading/auto-refresh state in `GlobalSettingsModal > Environments`.',
        '**VM tint2 Chromium Launcher Zygote Crash (`#68`):** Added `/usr/local/bin/chromium` wrapper (`--no-sandbox --test-type --disable-gpu --disable-software-rasterizer --password-store=basic --disable-dev-shm-usage --no-first-run --no-default-browser-check --user-data-dir`), symlinked `chromium-browser`, patched `/usr/share/applications/chromium.desktop`, and updated `entrypoint.sh` to invoke `/usr/bin/chromium` directly.',
        '**`terminal_exec` Isolated VM Boundary Clarity (`#69`):** Updated static tool descriptions, returned `cwd` + `runtimeKind` from `terminal_exec` / `desktop_exec`, tailored `terminal_exec` per agent mode in `ToolRegistry.listAllowedToolsForAgent()`, and documented the container `/home/agent` vs host `files/` + `attachment_*` boundary in `ContextBuilder`.',
        '**Startup Wake Button Visibility & `agent_updated` Desktop Sync (`#71`):** Added startup/lazy engine health probing (`ensureInitialHealthChecked()`) and `syncAgentDesktopState()` on `POST/PATCH /api/agents`, `GET /api/desktops`, `GET /api/desktops/:agentId`, and `/ws/desktop/:agentId`, plus SSE `agent_updated` desktop list refresh & stale-entry pruning in `App.tsx`.',
        '**Electron Restart Deadlock & Multi-Interface QR Capacity:** Forcefully closed idle/active HTTP connections on daemon shutdown with timeout so open SSE/WebSocket clients never deadlock restarts, and extended the QR encoder to versions 1–20 (`666B` ECC-M) for multi-interface pairing payloads.',
      ],
      added: [
        '**Capacitor 7 Android Companion APK, Safe LAN Bind & Tailscale Pairing:** Added `apps/mobile/` Capacitor 7 Android companion prototype, QR pairing with per-device tokens, Tailscale & safe LAN bind enforcement (HTTP 400 without Remote Bearer Auth; reverts to `127.0.0.1` when disabled), foldable drawer docking, cold deep links, and Android APK CI workflow.',
        '**Wave 6 Bug Verification Suite (`verifyWave6Bugs.ts`):** Added `npm run verify:wave6-bugs` (4/4 checks covering `#67`, `#68`, `#69`, `#71`).',
      ],
    },
  },
  {
    version: '0.18.0',
    date: '2026-12-27',
    title: 'Wave 5 Features: Tool Parity, File Suite, VM Simplification & Token Efficiency',
    changes: {
      added: [
        '**Missing Built-in Agent Tools & CLI MCP Bridge (`#60`):** Added 24 built-in tools (`dashboard_update`, `dashboard_delete` hard-gated even in `unrestricted`, `memory_list`, `memory_update`, `memory_delete`, `feedback_update_report`, `routine_list`, `routine_create`, `routine_update`, `routine_delete`, `routine_run`, `webhook_list`, `workspace_search`, `vault_list_handles`, `browser_switch_tab`, `browser_press_key`, `browser_back`, `browser_reload`, `desktop_scroll`, `desktop_drag`, `desktop_double_click`, `desktop_right_click`, `channel_list`, `agent_update`) with 1:1 `BUILTIN_RISK_MAP` / `DEFAULT_BUILTIN_TOOLS` / `TOOL_LABELS` parity and `migration_wave5_tools_v1`. Wired `AcpToolBridge` HTTP MCP configs into `ClaudeCliAdapter` (`--mcp-config`), `CodexCliAdapter` (`-c mcp_servers...`), and probe-gated `GrokCliAdapter`.',
        '**File-Handling Agent Tool Suite (`#64`):** Added `readWorkspaceFileRange` (line-range & byte-offset reads up to 50 MB), atomic `editWorkspaceFile`, and `moveWorkspaceFile` in `WorkspaceManager`; enforced `mountSharedFolder` permissions in `LocalEnvironmentRuntime`; added `GET /api/attachments` & `store.listAttachments`; upgraded `workspace_read_file` with range options; and added `workspace_edit_file`, `workspace_move_file`, `env_list_shared_files`, `env_read_shared_file`, `env_write_shared_file`, `attachment_list`, and `attachment_read`.',
        '**Token Efficiency & Next-Gen Context Compaction (`#66`):** Added `capToolOutputWithOverflow` (saves >24 KB outputs to `files/.tool-overflow/` with pointer), `pruneStaleToolOutputsInLoop` observation masking, `ContextBuilder.buildPromptParts` (separating static cache-stable prefix from volatile `<dynamic_runtime_state>`), explicit Anthropic `cache_control: { type: "ephemeral" }` breakpoints, `googleAcpAdapter` static-prompt fingerprinting, lazy tool schema loading (`tool_search` + `filterToolsForTurn`, cutting default schema payload by ~85%), LLM semantic compaction with heuristic fallback + token-budgeted `keepRecentMaxTokens` + Core Memory fact distillation + presets (`balanced`/`aggressive`/`lossless`), and summary-first/paginated `feedback_list_reports`, `dashboard_list`, and `table_query`.',
        '**Wave 5 Feature Verification Suite (`verifyWave5Features.ts`):** Added `npm run verify:wave5-features` (6/6 checks) verifying all `#60`, `#64`, `#65`, and `#66` behaviors.',
      ],
      changed: [
        '**Simplified VM & Environment Setup (`#65`):** Removed the Personal vs. Enterprise setup profile split (`deploymentProfile`) and Tier 3 remote microVM runner (`tier3RemoteProvider.ts`, `mockRemoteSandboxServer.ts`, `verifySandboxTier3.ts`, `docs/REMOTE-SANDBOX-PROTOCOL.md`, `POST /api/sandboxes/tier3/test`) in favor of a clean 2-tier model: **Tier 1 Built-in Sandbox** (default, zero-install) vs. **Tier 2 Local OCI Isolated Desktop VM** (Podman / containerd). Added idempotent `migration_remove_enterprise_profile_v1` and legacy schema coercions while preserving low-level `CC_SANDBOX_POLICY_PATH` policy lock files.',
      ],
    },
  },
  {
    version: '0.17.1',
    date: '2026-12-27',
    title: 'Wave 4 & Wave 5 Bug Fixes: Token Accuracy, UI Perf, Podman AF_UNIX, Policy Parity, File Sandbox & Room UX',
    changes: {
      fixed: [
        '**Token Measurement & Reasoning Cost Accuracy (`geminiApiAdapter.ts`, `fireworksApiAdapter.ts`, `xaiApiAdapter.ts`, `openRouterApiAdapter.ts`, `openAICompatAdapter.ts`, `anthropicApiAdapter.ts`, `claudeCliAdapter.ts`, `codexCliAdapter.ts`, `grokCliAdapter.ts`, `pricingCatalog.ts`, `database.ts`, `orchestrator.ts`, `sessionCompactor.ts`):** Excluded phantom historical `message_steps` when stateless/post-compaction, buffered final SSE stream usage so Gemini/Fireworks/xAI/OpenRouter never multiply tokens by chunks, stopped double-billing/double-counting inclusive reasoning tokens while keeping Gemini thoughts additive, captured `cache_creation_input_tokens` & CLI cache fields, stored same-scope `lastStepCachedTokens`, recorded ledger rows on `quiet_exit` and errors, stripped inline `### Prior Compacted Context` headings globally, and included `systemBaselineTokens` in compaction receipts (`#52`).',
        '**UI Performance, Lazy Activity Steps & Idle CPU (`ChatComposer.tsx`, `OperationsConsole.tsx`, `AgentActivityBox.tsx`, `App.tsx`, `TopStatusBar.tsx`, `RosterRail.tsx`, `IntelDrawer.tsx`, `BackgroundLayer.tsx`, `theme.css`, `database.ts`, `routes/api.ts`):** Extracted isolated `ChatComposer` with rAF textarea auto-resize, hoisted `REMARK_PLUGINS`, memoized markdown & chrome components, added transcript windowing (`60` + Load earlier) and instant streaming scroll, batched SSE deltas via `requestAnimationFrame`, added `?includeSteps=false` lazy loading on message lists with on-expand `GET /api/messages/:messageId/steps`, replaced pulsing `.pip-executing` on static online indicators with `.pip-online`, defaulted `AgentModal` preview status to `idle`, and changed `.cc-avatar--awaiting_auth` to opacity animation (`#53`).',
        '**Podman Windows `AF_UNIX` Stale Socket Recovery (`podmanEngineClient.ts`, `containerDesktopRuntime.ts`):** Added `defaultSocketOrFileExists` (`existsSync` → `accessSync(F_OK)` → `readdirSync`) and `defaultUnlinkFile` so Windows `IO_REPARSE_TAG_AF_UNIX` stale sockets are detected and removed before restart, retried on `WSAEADDRINUSE` / `error listening on socket`, and appended `diagnoseOffline()` diagnostics on readiness timeouts (`#46`, `#54`).',
        '**Tool Policy, Risk-Map 1:1 Parity & Safety Precedence (`builtinTools.ts`, `riskClassifier.ts`, `safetyClassifier.ts`, `policyEngine.ts`, `toolRegistry.ts`):** Aligned `BUILTIN_TOOL_CATALOG` and exported `BUILTIN_RISK_MAP` (`terminal_exec = EXTERNAL_SIDE_EFFECT`, `dashboard_delete_widget = DESTRUCTIVE`, `browser_screenshot = READ_ONLY`, `agent_send_message = WORKSPACE_WRITE`), added `agent_list_peers`/`agent_read_inbox`/`agent_send_message` to policy & safety tables so read-only peer calls no longer fail closed, enforced `!safety.safeToAutoApprove` inside Manual `WORKSPACE_WRITE`, and gated all 8 `desktop_*` tools for non-`isolated_desktop` agents (`#58`).',
        '**Prompt Gating, ACP `quietExitEnabled`, Canonical Tool Names & Activity Labels (`contextBuilder.ts`, `acpToolBridge.ts`, `googleAcpAdapter.ts`, `activityFormatter.ts`, `builtinTools.ts`, `McpHubModal.tsx`):** Suppressed tool prompt blocks when `supportsTools: false` and gated every block on `allowedBuiltInTools`, defaulted ACP `tools/list` `quietExitEnabled` to `false` (and blocked `report_quiet_exit` when off), mapped ACP `tool_name` canonically instead of storing raw shell commands/paths, updated `TOOL_LABELS` with all 11 missing tools and token-boundary fallback matching, added `name` alias on `table_create`/`table_update_schema`, and synced `McpHubModal` `maxToolSteps` default `20` / max `100` (`#59`).',
        '**File-Handling Sandbox Escape, Benign `..` Names & Truncation (`workspaceManager.ts`, `localEnvironmentRuntime.ts`, `containerDesktopRuntime.ts`, `safetyClassifier.ts`, `routes/api.ts`):** Confined `scope=agent_workspace` read/upload/delete strictly inside `files/` via `resolveFilesPath`, blocked directory deletion (`unlinkSync`), fixed `isWithinBase` and naive `..` substring checks so filenames like `v1..v2.diff` and `..notes.txt` work, reported `truncated` metadata from `workspace_list_files`, and fixed `/api/agents/:id/files/*` first-occurrence splitting (`#62`).',
        '**Dashboard & Shared Table Integrity (`database.ts`, `builtinTools.ts`, `routes/api.ts`, `DashboardView.tsx`):** Validated `tableSlug`, `labelKey`, and `valueKey` on dashboard create/upsert/PATCH, failed cleanly on missing `widgetId` delete, auto-derived columns for inline table widgets with rows, added `updateSharedTableWithReport` pruning dropped columns and warning on non-conforming rows, prevented cross-table `rowId` SQLite UNIQUE errors (409), returned 404 on missing `PATCH /api/tables/:id/rows/:rowId`, rejected explicit duplicate slugs, and flagged `slugRenamed` on auto-slug collisions (`#55`, `#61`, `#63`).',
        '**Channel Header SOUL/MEMORY Separation & Safe Room Management (`types.ts`, `database.ts`, `orchestrator.ts`, `routes/api.ts`, `api.ts`, `OperationsConsole.tsx`, `ChannelModal.tsx`, `AgentModal.tsx`, `App.tsx`):** Gated `SOUL`, `MEMORY`, and `Edit Agent` strictly behind `!activeRoom`, added room-scoped `Channel Settings`, `Clear`, and `Delete` controls with 2-step confirmations, added `PATCH /api/channels/:id`, `DELETE /api/channels/:id/messages`, `cancelChannelJobs`, and `channel_updated`/`channel_deleted`/`channel_cleared` SSE events, and added 2-step confirmation to agent deletion (`#57`).',
        '**Inter-Agent Inbox Auto-Wake & Wave 4 Stability (`builtinTools.ts`, `toolRegistry.ts`, `acpToolBridge.ts`, `orchestrator.ts`, `index.ts`, `themeEngine.ts`, `theme.css`, `GlobalSettingsModal.tsx`, `AgentModal.tsx`):** Added `wakeRecipient` + `delivery` status (`woken`/`queued_for_busy_peer`/`skipped_hop_limit`/`skipped_no_provider`/`stored_only`) with `MAX_INBOX_WAKE_HOPS = 2` on `agent_send_message`, strict appearance preset enum validation + legacy DB recovery, `maxToolSteps` ceiling `100` (default `20`), chat box opacity/glass controls, DM `delegate_task` symmetry + staged `artifactPaths`, MCP disconnect aborting orphaned handoffs, and cross-agent speaker attribution (`#44`–`#51`, `#56`).',
      ],
      added: [
        '**Wave 4 & Wave 5 Bug Verification Suites (`verifyWave4Issues.ts`, `verifyWave5Bugs.ts`):** Added `npm run verify:wave4` (8/8) and `npm run verify:wave5-bugs` (9/9) covering `#44`–`#59` and `#61`–`#63`.',
      ],
    },
  },
  {
    version: '0.17.0',
    date: '2026-12-27',
    title: 'Linear / Raycast Obsidian Dark UI Redesign & Global Command Palette',
    changes: {
      changed: [
        '**Stepped Obsidian Dark Surfaces & Typography (`theme.css`, `themeEngine.ts`):** Moved to refined neutral charcoal/obsidian elevation steps (`#090a0d`–`#1a1e26`), translucent 1px hairlines, specular top highlights, `Inter` + `JetBrains Mono` hierarchy, `tabular-nums`, snappy transitions respecting `prefers-reduced-motion`, and updated `dark`, `light`, and `high-contrast` modes with automatic WCAG contrast checks across all 6 accent presets.',
        '**Slim `TopStatusBar` & Collapsible `RosterRail` (`TopStatusBar.tsx`, `RosterRail.tsx`, `App.tsx`):** Streamlined the top bar to a quiet `46px` strip with active context breadcrumb, `Ctrl+K` Command Palette trigger, and compact utility popovers (Notifications, GPU, Auth, Ops, Inspector, Settings). Upgraded the left sidebar into a collapsible `248px` / `60px` icon rail with inline filtering and a pinned tools footer.',
        '**Editorial `OperationsConsole` & High-Signal Action Cards (`OperationsConsole.tsx`, `AgentActivityBox.tsx`, `ApprovalCard.tsx`, `BrowserTakeoverCard.tsx`, `TeachDraftCard.tsx`):** Centered a `max-w-3xl` reading column with an empty-chat hero and 4 quick-start prompt pills, fenced code-block language headers with one-click Copy, hover Copy/Resend/Edit actions, a floating Jump-to-latest pill, a floating rounded-2xl auto-growing composer, collapsed single-line activity pills, and left-striped human-in-the-loop cards.',
        '**Resizable `IntelDrawer` & Bento `DashboardView` (`IntelDrawer.tsx`, `TerminalPanel.tsx`, `FilesPanel.tsx`, `ActivityPanel.tsx`, `LiveBrowserPanel.tsx`, `DashboardView.tsx`):** Added persisted drag-to-resize workspace layout, matched xterm ANSI palette to obsidian tokens, upgraded file-type icons and breadcrumbs in `FilesPanel`, refined framed live browser/desktop toolbars, and upgraded dashboards to uniform bento cards.',
        '**Unified Modal Suite (`apps/web/src/components/modals/*`, `AttachmentPreviewModal.tsx`):** Migrated all 14 modals and attachment preview onto the shared `DialogShell` with backdrop blur, sticky headers/footers, left vertical tab rails, and grouped setting rows.',
      ],
      added: [
        '**Reusable UI Primitives & Global Command Palette (`apps/web/src/components/ui/*`):** Added `DialogShell`, `SettingGroup`, `SettingRow`, `Button`, `Badge`, `Tooltip`, `EmptyState`, `Skeleton`, and a keyboard-navigable Raycast-style `CommandPalette` (`Ctrl+K` / `Cmd+K`) to jump between agents, channels, dashboards, modals, and quick actions.',
      ],
    },
  },
  {
    version: '0.16.1',
    date: '2026-12-27',
    title: 'Top-Bar Crash Fix, Drawer Layout, Strict Table Validation, Token Accounting, Spell Check & Resend',
    changes: {
      fixed: [
        '**Top-Bar `GPU` / `AUTH` Crash & Root ErrorBoundary (`TopStatusBar.tsx`, `ErrorBoundary.tsx`, `main.tsx`):** Removed accidentally nested `useEffect` blocks inside the `gpuPopoverOpen` and `authPopoverOpen` effects (fixing React Error #321 blank screen), enforced mutual popover closing, and wrapped `<App />` in a top-level `ErrorBoundary` recovery screen (`#37`).',
        '**Right Workspace Drawer Header Overlap & Narrow-Width Presets (`IntelDrawer.tsx`, `theme.css`):** Added `min-w-0 flex-1 overflow-x-auto cc-no-scrollbar` to the tab strip with mouse-wheel horizontal scroll, added a crisp divider before right-side controls, removed the redundant expand button, and collapsed `Chat | 50/50 | Stage | Full` into a compact dropdown menu when narrow (`< 46%`) so tabs never clip or collide (`#34`, `#40`).',
        '**Isolated Desktop VM Cursor (`LiveDesktopPanel.tsx`):** Removed the `crosshair` cursor during manual Takeover on both the VNC `<canvas>` and PNG fallback `<img>` (`#35`).',
        '**Strict Shared Table Row Validation (`types.ts`, `database.ts`, `builtinTools.ts`, `TablesModal.tsx`):** Added `validateSharedRowData(columns, data)` and optional `options` on `status` columns — rejecting undeclared column keys, non-finite numbers, unparseable/invalid calendar dates, and invalid status values in both `table_upsert_row` and REST routes (`400`), with typed form parsing in `TablesModal` (`#41`, `#43`).',
        '**Token Accounting, Unclamped Cache, Reasoning Tokens & Compaction Hygiene (`types.ts`, `pricingCatalog.ts`, `database.ts`, `googleAcpAdapter.ts`, cloud adapters, `orchestrator.ts`, `sessionCompactor.ts`, `SessionHistoryModal.tsx`, `TelemetryModal.tsx`):** Separated context-window occupancy from cumulative turn billing, stopped clamping `cachedTokens` to `uncached` input tokens (preserving all cached read tokens), captured reasoning/thought tokens across ACP and cloud APIs, flattened nested `### Prior Compacted Context` headings, filtered non-path prose slash pairs (`50/50`, `off/on`, `VNC/noVNC`, `Cut/Copy/Paste`), added a context breakdown line, and fixed `EXACT (PROVIDER)` badge wrapping (`#38`).',
        '**Multi-Step Tool Loop Spacing, Budget & `limit_reached` Pill (`types.ts`, `policyEngine.ts`, `orchestrator.ts`, `AgentActivityBox.tsx`):** Inserted paragraph breaks (`\\n\\n`) between multi-step tool loop text outputs, raised default `maxToolSteps` from `8` → `20` (max `50`), added a final tool-free wrap-up call when the budget is exhausted, and replaced the contradictory green `Completed` badge with an amber `Limit reached (X/Y rounds • N steps)` pill (`#42`).',
      ],
      added: [
        '**Custom & Auto-Discovered Fireworks AI Models (`types.ts`, `fireworksApiAdapter.ts`, `modelRouter.ts`, `sessionCompactor.ts`, `orchestrator.ts`, `api.ts`, `ProvidersModal.tsx`, `OperationsConsole.tsx`, `AgentModal.tsx`):** Automatically discover private account and fine-tuned LoRA/PEFT (`HF_PEFT_ADDON`) Fireworks chat models via `/v1/accounts/{account}/models` with `peftDetails.baseModel` context/vision/tools/reasoning inheritance and `Account` badges, plus stop filtering PEFT/LoRA kinds on `/inference/v1/models`. Also supports manually registering, editing, removing, and running any custom Fireworks model ID (`accounts/<account>/models/<model-id>`) with configurable context window (up to 10M, including 1M preset), vision, tools, and reasoning flags from `Settings > Providers` or the chat model switcher.',
        '**Offline Built-In Spell Check & Right-Click Suggestions (`main.ts`, `preload.ts`, `desktop.d.ts`, `themeEngine.ts`, `GlobalSettingsModal.tsx`, `OperationsConsole.tsx`, `IntelDrawer.tsx`):** Enabled Electron native spellcheck with right-click suggestions & `Add to dictionary` context menu, persisted `spellCheckEnabled` / `spellCheckLanguages` settings (offline local dictionaries respecting Privacy Strict), and wired `spellCheck` across prose editors (`#36`).',
        '**One-Click Resend & Edit-and-Resend for User Messages (`orchestrator.ts`, `database.ts`, `api.ts`, `OperationsConsole.tsx`, `App.tsx`):** Added `POST /api/channels/:channelId/messages/:messageId/resend` preserving original text and attachments without stealing DB links (`AND message_id IS NULL`), plus `Resend` and `Edit & Resend` actions in chat integrating cleanly with `#19` queueing when busy (`#39`).',
        '**Wave 3 Verification Suite (`verifyWave3Issues.ts`, `package.json`):** Added `npm run verify:wave3` covering `#35`, `#36`, `#37`, `#38`, `#39`, `#41`, `#42`, and `#43`.',
      ],
    },
  },
  {
    version: '0.16.0',
    date: '2026-12-26',
    title: 'Wave 2 Feature Release: Queue/Steer, Token Analytics, Subscription Usage, CLI Updates, Scaling & Workspace Layout',
    changes: {
      added: [
        '**Message Queueing & Live Mid-Run Steering (`orchestrator.ts`, `api.ts`, `OperationsConsole.tsx`, `App.tsx`):** Keep the composer active while an agent is working with `QUEUE` (Enter) and `STEER` (Ctrl+Enter) actions, a Pending Queue Tray (edit, reorder, promote/demote, remove), mid-turn steer injection between tool steps (priority-first on native-loop turns), `STEERED` message badges, and safe queue clearing on abort (`#19`).',
        '**Expanded Analytics with Token Usage & API-Equivalent Costs (`pricingCatalog.ts`, `database.ts`, `TelemetryModal.tsx`):** Added the `token_usage_ledger` SQLite table, reference API-equivalent pricing catalog with cached-input discounts and `$0` local inference, time-range (`24h`/`7d`/`30d`/`all`) & billing-mode (`subscription`/`api`/`local`) filters, CSV/JSON export, stacked daily SVG bar chart, and sortable Agent/Provider/Model attribution table labeled `Provider Telemetry` vs `Estimated` (`#29`).',
        '**Subscription Usage Strip (`database.ts`, `api.ts`, `ProvidersModal.tsx`):** Added rolling `5h` / `24h` / `7d` / `30d` subscription usage telemetry labeled `LOCAL TELEMETRY` (distinct from provider-side quota caps) with amber/red warning banners and rate-limit status (`#18`).',
        '**Daily Provider CLI Update Checker (`cliUpdateChecker.ts`, `index.ts`, `api.ts`, `ProvidersModal.tsx`, `TopStatusBar.tsx`):** Added a 24h check-only background npm registry check for `@anthropic-ai/claude-code`, `@openai/codex`, and `@xai-org/grok-cli` (graceful script-managed status for `agy`), `CHECK UPDATES`, `UPDATE AVAILABLE` badge, top-bar amber status dot, and user-controlled `UPDATE NOW` with active-job warning/force confirmation (`#28`).',
        '**1-Click Auto-Provisioned Browser Sign-In (`ProvidersModal.tsx`):** Added **`SIGN IN IN BROWSER`** on CLI-backed subscription cards that auto-installs the official CLI if missing and immediately launches official OAuth sign-in upon completion; also updated `google_acp` default args from `[\'--acp\']` to `[\'acp\']` (`#7`).',
        '**Global UI & Text Scaling (`main.ts`, `preload.ts`, `desktop.d.ts`, `themeEngine.ts`, `theme.css`, `GlobalSettingsModal.tsx`, `builtinTools.ts`, `App.tsx`):** Added `uiScale` (80–150%) via Electron `webContents.setZoomFactor` (with browser root font-size fallback) and `textScale` (85–150%) via `--cc-text-scale`, Reset 100%, `Ctrl + +`/`-`/`0` persisted shortcuts, `ui_update_appearance` support, and horizontal-scroll markdown tables with nowrap headers (`#32`).',
        '**Workspace Layout Splitter, Presets & VM Fit (`IntelDrawer.tsx`, `LiveDesktopPanel.tsx`, `containerDesktopRuntime.ts`, `api.ts`):** Added a draggable persisted splitter (`cc_workspace_split_pct`), `Chat` / `50/50` / `Stage` / `Full` presets, 50% default for Desktop/Browser, auto-widen on `Take Over`, and a `Fit VM` button backed by `POST /api/desktops/:agentId/resize` (`xrandr --fb`) (`#20`).',
        '**Clickable Top-Bar `OPS` Active Agents Popover (`TopStatusBar.tsx`, `App.tsx`):** Clicking `OPS <n>` opens a fixed-position popover listing running/awaiting_approval jobs with Jump to Agent and per-agent Stop controls, plus a collapsible list of the 5 most recent runs (`#33`).',
        '**Wave 2 Verification Suite (`verifyWave2Features.ts`, `package.json`):** Added `npm run verify:wave2` covering all backend/API behaviors across `#18`, `#19`, `#20`, `#27`, `#28`, `#29`, and `#32`.',
      ],
      changed: [
        '**Right-Drawer Tab Cleanup & `RULES` Naming (`IntelDrawer.tsx`, `FilesPanel.tsx`, `api.ts`):** Removed duplicate `SOUL` and `MEM` tabs from the sliding right-drawer tab bar (still opened via chat header pills), renamed `ORD` → `RULES`, added hover tooltips on all tabs, formatted workspace file sizes (`B`/`KB`/`MB`), and added the `WORKSPACE` (`agent_workspace`) file scope toggle for `isolated_desktop` agents (`#22`, `#27`).',
      ],
    },
  },
  {
    version: '0.15.15',
    date: '2026-12-26',
    title: 'Wave 1 Bug Fixes: Live VNC Takeover, ACP Live Activity, Accurate Token Tracking, Files Navigation & Scoped Ops',
    changes: {
      fixed: [
        '**Live VNC Takeover & Podman Exec Latency/Race (`rfbClient.ts`, `LiveDesktopPanel.tsx`, `wsRoutes.ts`, `containerDesktopRuntime.ts`, `ociTransport.ts`, `verifyIsolatedDesktop.ts`):** Added a zero-dependency RFC 6143 RFB 3.8 WebSocket Canvas client auto-connecting to `/ws/desktop/:agentId/vnc` (supporting Raw, CopyRect, Hextile, DesktopSize, mouse/wheel/keyboard input, clipboard, and clean PNG fallback), buffered early client handshake frames until upstream opens, paused redundant `scrot` PNG polling while live VNC is active, tightened Windows named-pipe polling with a `220ms` delayed-first-stdout grace (preventing empty `exit 0` responses), used UUID temp filenames with retry in `captureScreenshot()`, and added Check 15 (`#17`).',
        '**SSE Exhaustiveness, 0ms Optimistic Running State & Live Agent Sidebar Updates (`api.ts`, `App.tsx`):** Replaced the incomplete manual SSE event list with an exhaustively typed `Record<SseEvent[\'type\'], true>` map (fixing dropped `agent_created`, `agent_updated`, `status_change`, `thinking_delta`, `tool_start`, `tool_output`, `tool_end`, `approval_wait`, `turn_summary`, and `session_changed` events), synced `desktopStatesByAgent` on `agent_created`, and added an immediate 0ms optimistic running indicator upon message send while preserving elapsed timer continuity (`#21`, `#23`, `#24`).',
        '**ACP-Native Live Tool & Reasoning Streaming (`types.ts`, `googleAcpAdapter.ts`, `orchestrator.ts`):** Parsed `agent_thought_chunk`, `tool_call`, `tool_call_update`, `usage_update`, and `session/prompt` `usage` payloads from ACP sessions and emitted live `tool_start`/`tool_end` steps for non-bridged ACP-native tools alongside bridged MCP tools (`#24`, `#25`).',
        '**Accurate Context Token Tracking & Reconciled Message Counts (`types.ts`, `database.ts`, `sessionCompactor.ts`, `orchestrator.ts`, `SessionHistoryModal.tsx`, `OperationsConsole.tsx`, `verifySessions.ts`):** Persisted real provider/ACP input, output, and cached token telemetry on `agent_sessions` (resetting on compaction), expanded fallback estimation to include `message_steps` tool arguments/outputs, reasoning, image budgets (`1,600` tok/image), file previews, and system/tool schema baselines, drove auto-compaction off the accurate total, badged `Exact (Provider)` vs `Estimated`, and reconciled `conversational = uncompacted + compacted` plus `system` message counts (`#25`).',
        '**Interactive Folder Navigation in `FILES` Panel (`FilesPanel.tsx`):** Made folder rows clickable with breadcrumb navigation, up-folder button, item counts (`empty` / `1 item` / `N items`), empty-folder states, and folder-targeted `UPLOAD` (`#26`).',
        '**Top-Bar `AUTH` Pill Pending Approvals Popover (`TopStatusBar.tsx`, `App.tsx`):** Clicking the top-bar `AUTH <n>` pill now opens a dedicated fixed-position **Pending Approvals** popover with Approve/Deny cards, explicit clear state when 0, `STANDING APPROVALS` shortcut (`grants` tab), and `AGENT OPS DRAWER` link (`#30`).',
        '**Agent-Scoped Right-Drawer `OPS` Tab (`IntelDrawer.tsx`):** Scoped the right-drawer `OPS` tab to the selected agent by default with a `THIS AGENT | ALL AGENTS` toggle, explicit empty approval states, and agent badges, timestamps, step counts, and durations on job and audit cards (`#31`).',
      ],
    },
  },
  {
    version: '0.15.14',
    date: '2026-12-26',
    title: 'Rootless Podman Permission & Windows Named-Pipe Exec Fix',
    changes: {
      fixed: [
        '**Rootless Podman `keep-id:uid=1000,gid=1000` & Stale Container Recovery (`podmanEngineClient.ts`, `ociTransport.ts`, `tier2OciProvider.ts`, `containerDesktopRuntime.ts`, `verifyIsolatedDesktop.ts`):** Enabled `defaultUsernsMode: \'keep-id:uid=1000,gid=1000\'` for rootless Podman across Windows/macOS/Linux (skipping `keep-id` on rootful Podman via `/v5.0.0/libpod/info` `host.security.rootless`), raised `POST /containers/create` timeout to `120s` for first-time overlay UID-shift, labeled containers with `cc.userns`, accepted Podman\'s reported `HostConfig.UsernsMode: "private"`, and automatically recreated stale exited/non-`keep-id` containers while preserving `desktop-home/`—fixing `cp: cannot stat \'/home/agent/.config/tint2/tint2rc\': Permission denied` (`exitCode=1`).',
        '**Windows Podman Named-Pipe `execCommand()` Hang & Pipe Hygiene (`ociTransport.ts`, `verifyIsolatedDesktop.ts`):** Updated `POST /exec/:id/start` to send `AttachStdin: false`, `agent: false`, and `Connection: Upgrade` / `Upgrade: tcp`, handle `HTTP 101` `upgrade` + `head` buffer, and poll `GET /exec/:id/json` with a `120ms` idle drain (reset on each chunk, capped at `2000ms`) on Windows named pipes so `win-sshproxy`/`go-winio` zero-byte `CloseWrite()` EOF signals never hang `waitForDesktopReady()`, `captureScreenshot()`, `desktop_exec`, or Take Over input; disabled keep-alive pooling (`agent: false`, `Connection: close`) on Windows named pipes in `requestJson()` and `getContainerLogs()`; started `pidTag` cleanup execs detached; and added Check 14 to `verify:desktop-env`.',
      ],
    },
  },
  {
    version: '0.15.13',
    date: '2026-12-26',
    title: 'Podman WSL2 Cgroup v2 Fix, Composio Backfill, Strict Dashboard Schemas, Table Delete Gate & Top-Bar Polish',
    changes: {
      added: [
        '**Local GPU & Compute Slots Popover (`TopStatusBar.tsx`, `ProvidersModal.tsx`, `App.tsx`):** Clicking the top-bar **`GPU`** pill now opens a dedicated fixed-position popover showing live slot occupancy, configured local servers, a 1-click **Pause / Resume Local GPU (Gaming Mode)** toggle (`api.patchGlobalSettings`), **`GPU SETTINGS`**, and **`LOCAL SERVERS`** (highlighting and scrolling directly to the **Local Models** card via `focusFamily="local"`) (`#9` — `fb-d411504a-a38`).',
      ],
      fixed: [
        '**Podman WSL2 Cgroup v2 `memory.max` Startup Failure (`ociTransport.ts`, `containerDesktopRuntime.ts`, `tier2OciProvider.ts`, `verifyIsolatedDesktop.ts`):** Added cached proactive versioned Podman endpoint detection (`/v5.0.0/libpod/info`, `/v4.0.0/libpod/info`, `/libpod/info`) so undelegated `Memory` / `NanoCpus` / `PidsLimit` controllers are omitted at container creation (Docker-compat `/info` falsely reports `MemoryLimit: true` on rootless WSL2 Podman 5.8.11), plus reactive `CGROUP_LIMIT_ERROR_RE` remove-and-recreate fallback for pre-existing containers while preserving `CapDrop=ALL`, `no-new-privileges`, and isolated mounts (`#5`, `#11` — `fb-3feed628-ff8`, `fb-a7522146-d43`).',
        '**Composio Tools Missing from MCP & `POLICY_DENIED` (`database.ts`, `contextBuilder.ts`, `verifyComposio.ts`):** Added idempotent `migration_composio_tools_v1` backfill granting all 4 `composio_*` tools to existing agents and gated the `<composio>` prompt block on `allowedBuiltInTools` so the prompt never advertises unavailable tools (`#6` — `fb-5e919860-4d7`).',
        '**Dashboard MCP Widget Schemas & Silent Field Stripping (`types.ts`, `builtinTools.ts`, `verifyDashboards.ts`):** Added explicit `DASHBOARD_WIDGET_JSON_SCHEMA` documenting every widget type and shared-table binding field on `dashboard_create` and `dashboard_upsert_widget`, plus `parseStrictDashboardWidgetInput()` rejecting unrecognized keys (`data`, `series`, `content`, etc.) and missing data sources with actionable hints while keeping legacy SQLite reads non-strict (`#8` — `fb-17118130-a13`).',
        '**`table_delete` Bypassing Operator Approval Card (`policyEngine.ts`, `toolRegistry.ts`, `verifyPhase4.ts`, `verifyApprovalModes.ts`):** Hard-gated `table_delete` behind explicit operator approval even in `unrestricted` mode (`neverPermanentBypass: true`), added `tableSlug` hints to `buildScopeSummary()`, and enriched Approval cards with `tableName`, `tableSlug`, `rowCount`, and an irreversible-deletion warning (`#15` — `fb-407a58c5-802`).',
        '**Top Header Overlap & Duplicate Cron Button (`TopStatusBar.tsx`):** Marked the left brand block `shrink-0`, updated the center telemetry strip to `min-w-0 flex-1 overflow-x-auto` with the GPU bar `hidden xl:flex`, moved right-bar text labels to `hidden xl:inline` so `AGENTS` never overlaps `COMMAND CENTER`, and hid the duplicate standalone Clock button on desktop (`lg:hidden`) (`#16`, `#10` — `fb-8ab86091-4e9`, `fb-bb7c1c9a-49e`).',
      ],
    },
  },
  {
    version: '0.15.12',
    date: '2026-12-25',
    title: 'Dedicated Toolkits Tab, Full Shared Table Tools & One-Click Provider CLI Installer',
    changes: {
      added: [
        '**Dedicated Toolkits Tab in Connectors & MCP Hub (`McpHubModal.tsx`, `App.tsx`):** Promoted **TOOLKITS** to a top-level tab with an enabled/connected count badge, `ALL` / `ENABLED` / `CONNECTED` filter pills, search with `CLEAR` & `REFRESH`, quick-filter chips, full-height scrolling without cramped nested clipping, and an `OPEN TOOLKITS →` shortcut from the **COMPOSIO** tab (`fb-7646a875-d7b`).',
        '**Full Shared Structured Table Lifecycle Tools (`builtinTools.ts`, `database.ts`, `api.ts`, `safetyClassifier.ts`, `verifyPhase4.ts`, `verifyAcpBridge.ts`, `verifyApprovalModes.ts`):** Added `table_create`, `table_update_schema`, `table_delete_row`, and `table_delete` with explicit typed column schemas (`text`, `number`, `status`, `date`), duplicate-key checks, `DESTRUCTIVE` gating for deletes, `table_create` hints on missing-table errors, `PATCH /api/tables/:id` + slug-safe `DELETE` routes, `<shared_tables>` prompt summary, and idempotent `migration_shared_table_tools_v1` backfill for existing agents (`fb-0722a3db-c61`).',
        '**Universal One-Click Provider CLI Installer (`cliInstallManager.ts`, `processUtils.ts`, `providerCatalog.ts`, `ProvidersModal.tsx`, `verifyProviders.ts`):** Added **`INSTALL CLI`** next to **`SIGN IN`** and **`RECHECK`** on all CLI-backed provider cards (`agy`, `@anthropic-ai/claude-code`, `@openai/codex`, `@xai-org/grok-cli`) with inline command/package confirmation, live ANSI-stripped output streaming, Node.js/npm/curl prerequisite checks, Windows `npm-cli.js` spawn resolution, `%APPDATA%\\npm` PATH fallbacks, cancellation, and automatic post-install `RECHECK` unlocking **`SIGN IN`** immediately (`fb-9334844b-03b`).',
      ],
    },
  },
  {
    version: '0.15.11',
    date: '2026-12-25',
    title: 'SignPath Code-Signing Pipeline, Apache-2.0 License & Pre-Public Security Hardening',
    changes: {
      added: [
        '**SignPath Foundation CI Release Pipeline (`.github/workflows/release-win.yml`, `buildWin.mjs`):** Added 2-stage Windows build/signing support (`--dir-only`, `--prepackaged`, `--finalize-feed`), `SHA256SUMS.txt` checksum generation, GitHub Build Provenance Attestations (`actions/attest-build-provenance@v2`), and `signpath/github-action-submit-signing-request@v2` integration (automatically saving unsigned draft releases until SignPath secrets are configured after going public).',
        '**Apache-2.0 License & Governance Docs (`LICENSE`, `CODE_SIGNING_POLICY.md`, `docs/SIGNPATH-SETUP.md`):** Added verbatim Apache License 2.0, declared `"license": "Apache-2.0"` across all 5 workspace `package.json` files, and published the public Code Signing Policy and SignPath setup guide.',
      ],
      changed: [
        '**Pre-Public Security Hardening (`index.ts`, `bundle.mjs`, `updaterCore.ts`, `electron-builder.json`):** Restricted daemon CORS to an explicit allowlist (loopback, Tailscale HTTPS `*.ts.net`, and optional `CC_ALLOWED_ORIGINS`), stripped developer absolute `defaultFeedPath` and `installerPath` in CI/public builds (`CI=true` / `CC_PUBLIC_RELEASE=1`), removed the hidden PowerShell script (`apps/desktop/scripts/installer.nsh`), and verified via `verify:updater` (**9/9**) and `verify:settings` (**10/10**).',
      ],
    },
  },
  {
    version: '0.15.10',
    date: '2026-12-25',
    title: 'Remote / Tailscale Browser Sign-In & Zero-Lockout Desktop Auto-Auth',
    changes: {
      added: [
        '**Browser Sign-In Screen & Remote Auth Controls (`App.tsx`, `api.ts`, `AttachmentPreviewModal.tsx`, `TelemetryModal.tsx`, `GlobalSettingsModal.tsx`, `verifySettings.ts`):** Added a clean **Browser Sign-In** screen with `#cc_token=` magic-link exchange (`COPY SIGN-IN LINK`), **Enable / Disable / Rotate** controls in **Global Settings > Vault & Security** as well as **Telemetry**, `credentials: \'same-origin\'` on previews/fetches, and **Check 9** in `verify:settings` (**9/9** passed).',
      ],
      fixed: [
        '**Fixed Remote / Tailscale Bearer Auth Lockout (`remoteAuth.ts`, `api.ts`, `wsRoutes.ts`):** Added HMAC-SHA256 `HttpOnly` `cc_session` cookie authentication accepted across all HTTP APIs, attachment/image endpoints, SSE, and all 5 WebSocket routes (rotating the bearer token automatically invalidates all prior cookies), plus `/api/auth/status`, `/api/auth/login`, `/api/auth/logout`, and automatic cookie issuance on `POST /api/settings/remote-access`.',
        '**Electron Host Auto-Auth (`apps/desktop/src/main.ts`, `apps/daemon/src/index.ts`):** Syncs the `HttpOnly` `cc_session` cookie on the host desktop window before loading the UI so the local desktop app stays authenticated automatically across restarts even when Remote / Tailscale Auth is enabled.',
      ],
    },
  },
  {
    version: '0.15.9',
    date: '2026-12-25',
    title: 'Composio Browser Login PKCE & User Key Scoping Fix',
    changes: {
      fixed: [
        '**Fixed Composio Browser Login URL & PKCE S256 Protocol (`composioService.ts`):** Fixed `verificationUrl` to pass the session UUID (`id`) in `https://dashboard.composio.dev/?cliKey=<id>` instead of the 6-character confirmation code, added RFC 7636 S256 PKCE (`code_challenge` / `code_challenge_method: "S256"` on `POST /api/v3.1/cli/create-session` and private `x-cli-session-secret` verifier header on `GET /api/v3.1/cli/get-session`), and switched default login scope to `\'user\'` (matching the official Composio CLI).',
        '**Automatic User API Key (`uak_`) Org/Project Resolution (`types.ts`, `composioService.ts`, `api.ts`):** Added `orgId` and `projectId` fields to `ComposioSettings`, auto-resolved via `GET /api/v3.1/auth/session/info` (with `/org/list` + `/org/consumer/project/resolve` fallback) when saving or testing a `uak_` key, and forwarded `x-org-id` / `x-project-id` headers on REST calls and Hosted MCP Session sync.',
        '**UI & Verification (`McpHubModal.tsx`, `verifyComposio.ts`):** Clarified the 6-character code label as **CONFIRMATION CODE** and expanded `verify:composio` Check 8 to verify PKCE S256, `cliKey=<id>`, `x-user-api-key` + `x-org-id` / `x-project-id`, and zero secret leakage (**8/8** passed).',
      ],
    },
  },
  {
    version: '0.15.8',
    date: '2026-12-25',
    title: 'Composio 1-Click Browser Login',
    changes: {
      added: [
        '**1-Click Browser Login for Native Composio Connector (`composioService.ts` + 3 `/api/connectors/composio/auth/*` routes):** Official CLI browser-login session pairing (`POST /api/v3/cli/create-session` + background polling on `GET /api/v3/cli/get-session` with `/api/v3.1` 404 fallback), saving the provisioned API key straight into the AES-256-GCM Vault (`connector-composio`) with zero raw key exposure in status endpoints, logs, or SQLite.',
        '**Project & User Key Header Support:** Automatic `x-api-key` vs. `x-user-api-key` (`uak_`) header selection for REST requests and Hosted MCP Session sync, plus clean timer disposal on cancel, disconnect, and daemon shutdown.',
        '**UI & Verification:** 2-tab auth mode switcher (`BROWSER LOGIN (1-CLICK)` / `API KEY (VAULT)`) with 6-character pairing code, copy button, live 1.5s status polling, `CANCEL`, and `I\'VE SIGNED IN — REFRESH ACCOUNTS` in `McpHubModal.tsx`, verified by **Check 8** in `verify:composio` (**8/8** passed).',
      ],
    },
  },
  {
    version: '0.15.7',
    date: '2026-12-25',
    title: 'Native Composio Connector (API v3 & OAuth Connect Links)',
    changes: {
      added: [
        '**Native Composio Connector (`composioService.ts` + 11 `/api/connectors/composio/*` routes):** Official Composio v3 REST integration (`https://backend.composio.dev/api/v3`) using a single Vault-encrypted `COMPOSIO_API_KEY` (`connector-composio`, scoped to `backend.composio.dev`, scrubbed from native OS sandboxes), auto-creating Composio-managed OAuth auth configs (`use_composio_managed_auth`) and hosted Connect Links, with sanitized connected account management and optional Hosted MCP Session sync (`mcpHub.ts` Vault header injection — zero plaintext keys in SQLite).',
        '**4 Token-Efficient Native Agent Tools & Dynamic Safety Gating:** Added `composio_list_toolkits`, `composio_search_tools`, `composio_get_connect_link`, and `composio_execute_tool` (hidden when disabled for zero prompt overhead), with per-agent toolkit/tool allowlists, dynamic per-tool risk classification (`READ_ONLY`, `EXTERNAL_SIDE_EFFECT`, `DESTRUCTIVE`, `FINANCIAL`), Approval / Payment Approval Cards, `<untrusted_data>` output fencing, Audit Logs, and Kill Switch abort.',
        '**Composio UI & Verification:** Added a dedicated **COMPOSIO** tab inside **Connectors & MCP Hub** (`McpHubModal.tsx`), per-agent Composio access controls in **Agent Allowlists** and **Create / Edit Agent** (`AgentModal.tsx`), a quick status card in **Global Settings > Providers & Local**, and `verify:composio` (**7/7** passed).',
      ],
    },
  },
  {
    version: '0.15.6',
    date: '2026-12-25',
    title: 'OpenRouter Unified API Provider Compatibility',
    changes: {
      added: [
        '**OpenRouter (`openrouter_api`) Provider Adapter & Vault Integration:** Added official OpenRouter unified API support (`https://openrouter.ai/api/v1`, `OPENROUTER_API_KEY` stored in AES-256-GCM Vault scoped to `openrouter.ai`, scrubbed from native OS sandbox environments) with `GET /api/v1/key` auth validation, unified `reasoning: { effort }` requests, `delta.reasoning` / `delta.reasoning_content` streaming, multimodal vision, tool calling, `401`/`429` error classification, and Kill Switch abort support. One API key unlocks 200+ models.',
        '**Curated OpenRouter Catalog & Rich `/models` Discovery:** Added 13 curated models (`openrouter/auto`, `openrouter/auto-code`, `openrouter/free`, Claude Opus/Sonnet 5.5, GPT-6 Astra, GPT-4o, GPT-OSS 120B, Gemini 3.8 Flash, DeepSeek V4.1 Flash / V4 Pro, Grok 4, Gemma 4 31B Free) merged ahead of live `/models` discovery with `architecture.input_modalities` / `output_modalities`, `supported_parameters`, and `context_length` parsing (filtering out image-only and embedding endpoints).',
        '**UI & Verification Coverage:** Wired OpenRouter across **Settings > Providers** (`ProvidersModal.tsx`), **Create / Edit Agent** (`AgentModal.tsx`), `RosterRail.tsx` (`OPENROUTER` badge), **Quick Model Switcher**, `GlobalSettingsModal.tsx`, `README.md`, `ARCHITECTURE.md`, and **Check 9** in `verify:providers` (**9/9** passed).',
      ],
    },
  },
  {
    version: '0.15.5',
    date: '2026-12-24',
    title: 'Fireworks AI API Provider & Searchable Model Selection',
    changes: {
      added: [
        '**Fireworks AI (`fireworks_api`) Provider Adapter & Vault Integration:** Added official Fireworks AI serverless API support (`https://api.fireworks.ai/inference/v1`, `FIREWORKS_API_KEY` stored in AES-256-GCM Vault scoped to `api.fireworks.ai`, scrubbed from native OS sandbox environments) with streaming SSE, reasoning traces (`reasoning_content` + `reasoning_effort`), multimodal vision, tool calling, `401`/`429` error classification, and Kill Switch abort support. One API key unlocks all Fireworks serverless models.',
        '**Curated Fireworks Serverless Catalog & Live `/models` Merge:** Added 20 curated serverless models (DeepSeek V4.1 Flash / V4 Pro / V3.2 / V3.1 / R1, Kimi K3.1 Pro / K3 / K2.6, GLM 5.3 / 5.3 Flash, MiniMax M4 / M3.1 Flash, Qwen3 Coder 480B / Qwen3 235B / Qwen3 VL 8B / Qwen 2.5 VL 72B, GPT-OSS 120B, Llama 4 Maverick / Llama 3.3 70B / Llama 3.1 70B) merged ahead of live discovered `/models` entries while filtering out non-chat/image/audio/embedding endpoints.',
        '**Inline & Searchable Model Pickers Everywhere:** Added inline **Default Model** dropdowns on configured cloud/CLI cards and Edit/Add forms in **Settings > Providers** (`ProvidersModal.tsx`), an automatic search/filter bar for 10+ model catalogs in **Create / Edit Agent** (`AgentModal.tsx`), and a clickable **Quick Model Switcher** popover (with search, live refresh, and reasoning effort pills) directly on the agent chat header (`OperationsConsole.tsx`).',
      ],
      changed: [
        '**Catalog Preservation & Per-Model Context Windows:** `ModelRouter.rebuildProvider` now preserves live-refreshed model catalogs when updating a provider\'s default model (same `kind|baseUrl|vaultKeyHandle` signature), and `sessionCompactor.ts` resolves per-model catalog `contextWindow` values when explicit provider overrides are unset.',
      ],
    },
  },
  {
    version: '0.15.4',
    date: '2026-12-24',
    title: 'Zero-Docker Architecture, Personal vs. Enterprise Setup Profiles & Legacy Cleanup',
    changes: {
      added: [
        '**Personal vs. Enterprise Setup Profiles (`deploymentProfile`):** Added a 2-card setup profile selector globally in **Global Settings > Environments** (with matching status banner and lock in **Vault & Security**) and per agent in **Create / Edit Agent** (`AgentModal.tsx`) plus `agent_create` / `agent_list_creation_options`.',
        '**Profile-Aware Routing & Safety Enforcement:** Personal `isolated_desktop` agents route to local Tier 2 (**Podman** / `containerd`); Enterprise agents skip local Tier 2 containers (routing to Tier 3 Remote microVMs or zero-VM Tier 1 fallback), default to `manual` approval mode, reject `unrestricted` with HTTP `400`, and clamp inherited `unrestricted` fail-closed to `manual`. Host `sandbox-policy.json` Enterprise locks return HTTP `403` when attempting `personal` overrides.',
        '**Idempotent Upgrade Migrations:** Added `migration_remove_docker_v1` (removes `desktop_start_docker`, normalizes legacy `preferredOciEngine: "docker"` / `blockedProviders: ["oci-docker"]`) plus Zod coercion in `packages/shared/src/types.ts`, and `migration_remove_legacy_40k_agents_v1` (automatically removes legacy `Strategos Prime`, `Magos-Dev`, and `Archivist-Vex` prebuilt agents and orphaned rooms from existing databases).',
      ],
      changed: [
        '**Complete Docker Removal:** Deleted `apps/daemon/src/env/dockerClient.ts`, relocated `docker/desktop-image/` → `containers/desktop-image/` (`Dockerfile` → `Containerfile`), updated `electron-builder.json`, `ociTransport.ts`, and `containerdEngineClient.ts` to build with `-f Containerfile`, renamed `DockerHealthStatus` → `ContainerEngineHealthStatus`, `getDockerHealth()` → `getEngineHealth()`, and `runtimeKind` `"docker"` → `"container"`.',
        'Removed `oci-docker`, `docker_offline`, `dockerVersion`, `dockerDesktopInstalled`, `startDockerDesktop`, `ensureDockerStarted`, `desktop_start_docker`, and `POST /api/environments/setup/start-docker` across shared types, daemon, UI, scripts, and docs.',
        'Renamed residual legacy variable identifiers across verification suites (`verifyAcpBridge`, `verifyDashboards`, `verifyPhase1`–`verifyPhase4`) to neutral names (`engineer` / `researcher`).',
      ],
    },
  },
  {
    version: '0.15.3',
    date: '2026-12-24',
    title: 'Zero-Setup Feedback Relay, Mid-Session OCI Engine Pinning & Desktop File Associations',
    changes: {
      added: [
        '**Zero-Setup Cloudflare Workers Feedback Relay (`relay/feedback-worker/`):** Deployed live serverless relay (`wrangler.jsonc`, Workers Logs/Traces/Issues observability, streaming `32 KB` body cap, `15/hr` per-IP rate limiting, server-side secret scrubbing) so testers auto-submit bugs and feature requests to GitHub Issues with zero login or tokens required.',
        'Baked `DEFAULT_FEEDBACK_RELAY_URL` (`https://command-center-feedback-relay.cc-feedback-relay.workers.dev`), added `advanced.feedbackRelayUrl`, `RELAY` badge in `FeedbackModal.tsx`, and 1-click pre-filled GitHub Issue link fallback (`buildPrefilledGitHubIssueUrl`, `OPEN ON GITHUB`).',
        'Expanded `verify:feedback-oci` to **6/6** checks covering mid-session engine pinning, `mousepad` / `libreoffice --norestore` launchers, and zero-setup relay delivery.',
      ],
      fixed: [
        '**Mid-Session Engine Switch Pinning (`fb-26086b65-049`):** Pinned running desktop containers (`containerEngineMap`, `DesktopMeta.engineKind`, `getTransportForKind()`) to their launch OCI engine so another engine coming online mid-session never breaks active desktops or orphans containers; omitted `dockerVersion` on non-Docker responses and cleaned up `desktop_start_docker` parameter description.',
        '**Plain-Text & LibreOffice Recovery (`fb-7d862b5a-e53`):** Added `docker/desktop-image/mimeapps.list` (`.txt`/code → `mousepad`, PDFs → `evince`, images → `ristretto`), `/usr/local/bin/libreoffice` `--norestore --nologo` wrapper + `.desktop` patches, boot-time recovery/lock cleanup in `entrypoint.sh`, and immediate extension-aware launchers inside `desktopOpenFile()`.',
      ],
    },
  },
  {
    version: '0.15.2',
    date: '2026-12-24',
    title: '1-Click Podman Installer, Tier 2 OCI Engine Fixes & Feedback Hub',
    changes: {
      added: [
        '**Feedback Hub (Bug Reports & Feature Requests From Chat):** Added `feedback_reports` SQLite table, `feedbackService.ts` (secret redaction, sanitized non-secret diagnostics, Markdown formatting, automatic/manual GitHub Issue export via Encrypted Vault PAT handle, `gh` CLI, or `GITHUB_TOKEN`), `feedback_submit_report` / `feedback_list_reports` agent tools, global **GitHub Bug Report Submission Mode** (`auto` by default vs. `manual` with Approval Card), 6 `/api/feedback` routes, `FeedbackModal.tsx`, `REPORTS` top-bar badge, and `verify:feedback-oci` (**4/4** passed).',
        '**Opt-In 1-Click Podman Installer:** Restored `INSTALL PODMAN (1-CLICK)` (plus `COPY PODMAN INSTALL`) inside **Global Settings > Environments** (Tier 2 header and Podman card) and added an inline installer shortcut inside **Agent Modal** when selecting `Isolated Desktop` with no container engine installed.',
        'Upgraded `apps/desktop/scripts/setupPrerequisites.ps1` with `Resolve-PodmanExe` and automatic `podman machine init` + `podman machine start` (when WSL2 does not need a reboot).',
      ],
      fixed: [
        '**Tier 2 OCI Engine Split-Brain Fix:** Fixed `desktop_start_engine` reporting `engineName: "Podman"` while failing with `"Docker Engine (Optional Existing Install) cannot be started automatically."` via `cachedPreferredInstalledKind` + `resolveTargetEngine()` in `tier2OciProvider.ts`.',
        'Added `RealDockerEngineClient.startEngine()` (`dockerClient.ts`) and `resolvePodmanBinary()` (`podmanEngineClient.ts`, checking `PATH` plus standard Windows install locations).',
        'Distinguished **not installed** vs. **installed but stopped** vs. **blocked by policy** in `containerDesktopRuntime.ts`, standardized offline status to `engine_offline`, added `engineInstalled` / `engineVersion` metadata, and updated `browser_list_tabs` with `engineStatus`, `engineKind`, and `engineName`.',
      ],
    },
  },
  {
    version: '0.15.1',
    date: '2026-12-24',
    title: 'Per-Agent Fresh Chat, Manual Compaction, Context Usage Meter & Session History',
    changes: {
      added: [
        '**Per-Agent Session Threads (`agent_sessions` + `messages.session_id`):** Added SQLite-backed session tracking scoped strictly per `agentId` with idempotent legacy DM backfill, `ensureActiveSessionForAgent`, `startFreshSession`, `activateSession`, `listAgentSessions` (search), and scoped `deleteSession` (never touching workspace files, `AGENTS.md`, `SOUL.md`, `MEMORY.md`, skills, memories, Vault, or other agents).',
        '**Manual & Automatic Compaction (`sessionCompactor.ts`):** Added `computeAgentContextUsage()` (`green`/`amber`/`red`, `global`/`global_provider`/`custom`), `buildStructuredCompactionSummary()`, and `compactActiveSession()`, invalidating warm provider/ACP pooled sessions, recording a receipt message plus `context_compacted` audit entry, and emitting `session_changed` SSE events.',
        '**Session REST API (6 endpoints):** Added `GET /api/agents/:agentId/sessions?q=`, `POST /api/agents/:agentId/sessions/fresh`, `POST /api/agents/:agentId/sessions/current/compact`, `GET /api/agents/:agentId/sessions/:sessionId/messages`, `POST /api/agents/:agentId/sessions/:sessionId/activate`, and `DELETE /api/agents/:agentId/sessions/:sessionId`.',
        '**Header Context Meter & `SessionHistoryModal.tsx`:** Added a live Context Usage Meter pill, one-click `COMPACT` button, and `FRESH CHAT` dropdown popover (carry-over handoff toggle, Session History launcher, and inline Delete Current Chat confirmation) in `OperationsConsole.tsx`, backed by `SessionHistoryModal.tsx` with search, summary inspection, optional focus note, `REOPEN`, and scoped delete confirmation.',
        'Added `verify:sessions` (`apps/daemon/src/dev/verifySessions.ts`, **5/5** passed).',
      ],
      changed: [
        'Updated `orchestrator.ts` DM turns to load active session messages strictly after `compactedUpToMsgId`, prepend `<compacted_context_summary>`, and persist auto-compaction via `saveSessionCompaction`.',
      ],
    },
  },
  {
    version: '0.15.0',
    date: '2026-12-24',
    title: 'Pluggable 3-Tier Sandbox Provider Layer (Docker Desktop No Longer Required)',
    changes: {
      added: [
        '**Tier 1 Built-in Sandbox (`tier1BuiltinProvider.ts`, `wasmRunner.ts`, `nativeOsIsolator.ts`):** Zero-install default requiring no Docker, WSL2, or VM. Combines Wasmtime / built-in Node `worker_threads` + `node:wasi` Preview1 execution (capability-scoped `/workspace`, zero sockets, memory/timeout Kill Switch) with native OS isolation (`bubblewrap`, Seatbelt, or secret-scrubbed scoped Windows subprocess).',
        '**Tier 2 Podman-First OCI Runner (`ociTransport.ts`, `podmanEngineClient.ts`, `containerdEngineClient.ts`, `tier2OciProvider.ts`):** Replaces Docker Desktop for optional local containers and `isolated_desktop` Linux VMs using rootless **Podman** (Apache 2.0) first, with optional `containerd` (`nerdctl`) and existing Docker Engine compatibility.',
        '**Tier 3 Remote Linux microVM Runner (`tier3RemoteProvider.ts`, `mockRemoteSandboxServer.ts`, `docs/REMOTE-SANDBOX-PROTOCOL.md`):** Authenticated HTTPS/NDJSON client (host-only Vault Bearer handle or mTLS) for enterprise Firecracker microVMs or remote Podman, enforcing `allowedRemoteEndpoints`, wire `maxNetworkPolicy` clamping, and zero-leak secret scrubbing.',
        '**`SandboxRegistry` & Enterprise Policy Lockdown:** Added `GET /api/sandboxes/providers`, `GET /api/sandboxes/health`, `PATCH /api/sandboxes/policy`, `POST /api/sandboxes/stop-all`, `POST /api/sandboxes/tier3/test`, and `POST /api/environments/engine/start`, with HTTP `403` locks on both `/api/sandboxes/policy` and `/api/settings/global`.',
        'Added engine-agnostic `desktop_start_engine` tool (with `desktop_start_docker` alias), `migration_desktop_start_engine_v1`, root `NOTICE` Apache-2.0 attributions, and verification suites `verify:sandbox-tier1`, `verify:sandbox-tier2`, and `verify:sandbox-tier3`.',
      ],
      changed: [
        'Refactored **Global Settings > Environments**, `AgentModal`, `LiveDesktopPanel`, and `setupPrerequisites.ps1` to be Docker-agnostic (Podman install option, `START ENGINE`, disabled Build/Wake when offline, live Tier 3 config + Test Connection, and Enterprise Lock badge).',
        'Increased `OciHttpEngineClient.ping()` timeout to `5s` and added `hasContainerLogs()` proxy delegation on `OciEngineTransport` to eliminate Resource Saver wake flakes and mock transport probe stalls.',
      ],
    },
  },
  {
    version: '0.14.4',
    date: '2026-12-23',
    title: 'Token Efficiency Optimizations (ACP Cache Fix, Tool Gating & Compact Snapshots)',
    changes: {
      changed: [
        'Replaced per-millisecond `Current Time` in `contextBuilder.ts` with date-only `Current Date: YYYY-MM-DD`, restoring warm `GoogleAcpAdapter` pooled session reuse and cloud prefix prompt caching.',
        'Context-gated built-in tool schemas in `toolRegistry.ts`, `orchestrator.ts`, and `acpToolBridge.ts` (hiding 8 `desktop_*` tools on `native` agents, `delegate_task` in DMs, `report_quiet_exit` when quiet exit is disabled, and 5 `vault_*` fill tools when no handles are granted).',
        'Added `formatCompactBrowserSnapshot()` (**76% smaller** LLM payloads), `truncateToolOutputForLlm()` (head + tail preservation for `workspace_read_file`, `terminal_exec`, and `desktop_exec`), and automatic pruning of superseded earlier `browser_snapshot` messages in multi-step tool loops.',
      ],
      added: [
        'Added `verify:tokens` (`apps/daemon/src/dev/verifyTokenEfficiency.ts`, **3/3** passed).',
      ],
    },
  },
  {
    version: '0.14.3',
    date: '2026-12-23',
    title: 'Fixed VM Take Over Mouse, Keyboard, Drag, Wheel & Coordinate Mapping',
    changes: {
      fixed: [
        'Added a sequential per-agent `inputQueues` serializer (coalescing rapid `mouseMoved` events), `normalizeXdoKey()` mapping DOM keys to valid X11 keysyms (`BackSpace`, `Return`, `Up`/`Down`/`Left`/`Right`, `Prior`/`Next`, `space`) while ignoring lone modifiers, and `res.exitCode` error propagation in `containerDesktopRuntime.ts`.',
        'Added `mousemove --sync` support for `mousePressed`, `mouseReleased`, `dblclick`, `click`, `mouseMoved`, vertical/horizontal `wheel` at cursor coordinates, `--clearmodifiers` for keys/typing, and an 80ms debounced immediate frame push after human input.',
        'Fixed `object-contain` letterbox coordinate offsets in `LiveDesktopPanel.tsx`, added auto-focus on **Take Over** and click (`INPUT LIVE · FOCUSED` / `CLICK DESKTOP TO TYPE`), wired full mouse/drag/double-click/wheel/keyboard handlers, surfaced `input_ignored`/`error` notices, and added WebSocket auto-reconnect.',
        'Added REST input fallback (`POST /api/desktops/:agentId/input` and `api.sendDesktopInput`) so controls never silently drop during WebSocket reconnects.',
      ],
    },
  },
  {
    version: '0.14.2',
    date: '2026-12-23',
    title: 'Isolated Desktop VM Apps, CLI Utilities & Lifecycle Fixes',
    changes: {
      added: [
        'Installed GUI desktop apps in `docker/desktop-image/Dockerfile`: `xfce4-terminal`, `pcmanfm`, `mousepad`, `evince`, `ristretto`, and `feh`.',
        'Installed CLI and diagnostic utilities: `iputils-ping`, `dnsutils`, `netcat-openbsd`, `zip`, `unzip`, `file`, `less`, `nano`, `vim`, `nodejs`, `npm`, and `ffmpeg`.',
        'Added `# cc-desktop-tint2rc-v2` marker and valid launchers for Chromium, `pcmanfm`, and `xfce4-terminal` in `docker/desktop-image/tint2rc`.',
      ],
      fixed: [
        'Replaced `waitForX11Ready()` with `waitForDesktopReady()` in `containerDesktopRuntime.ts` (waiting for Openbox `_NET_SUPPORTING_WM_CHECK`, best-effort CDP `/json/version`, and a 300ms settle) to prevent solid black cold-boot `desktop_screenshot` captures.',
        'Updated `docker/desktop-image/entrypoint.sh` to automatically upgrade stale legacy/v1 `tint2rc` files on persistent `/home/agent` mounts.',
        'Fixed the Chromium shutdown subshell bug (`SIGTERM` forwarded cleanly to child Chromium inside `run_chromium_loop()`), reset `exit_type: "Normal"` / `exited_cleanly: true` in `Preferences` before launch, and added `--hide-crash-restore-bubble`.',
      ],
    },
  },
  {
    version: '0.14.1',
    date: '2026-12-23',
    title: 'VM-Only desktop_start_docker Tool',
    changes: {
      added: [
        'Added built-in `desktop_start_docker` tool (`waitForReady`, `timeoutMs`) allowing agents granted an isolated desktop VM (`environment.mode === "isolated_desktop"`) to start Docker Engine / Docker Desktop and wait for readiness with Kill Switch abort support.',
        'Enforced multi-layer VM gating: hidden from `listAllowedToolsForAgent()` for `native` agents, explicitly denied in `policyEngine.evaluateToolCall()` and `executeBuiltInTool()` if not `isolated_desktop`, classified as `WORKSPACE_WRITE` (auto-approved on clean turns in `smart_auto`/`unrestricted`; pauses in `manual` mode and on tainted turns with `UNTRUSTED_CONTENT`), and labeled `Start Docker` in `AgentActivityBox`.',
        'Added idempotent `migration_desktop_start_docker_v1` backfill in `database.ts`, documented `desktop_start_docker` inside `<isolated_desktop>` (`contextBuilder.ts`), and updated Docker-offline recovery hints.',
        'Added Check 11 to `verify:desktop-env` (`11/11` passed), plus `verify:approval-modes` (`8/8`) and `verify:activity` (`5/5`).',
      ],
    },
  },
  {
    version: '0.14.0',
    date: '2026-12-23',
    title: 'Agent Activity Box, Animated Working Dots & Verbose Mode',
    changes: {
      added: [
        'Added `AgentActivityBox` inside assistant message bubbles with animated 3-dot working indicator, live phase labels (`Thinking`, `Running <tool>`, `Waiting for approval`, `Writing`), elapsed timer, step counter, and quiet completed/stopped summary bars.',
        'Added a collapsible `Show activity` / `Hide activity` inline drawer (collapsed by default in Standard mode) with human-friendly tool labels, target previews, per-step durations, and respectful auto-scroll.',
        'Added **Verbose Mode** toggle in the composer footer and **Global Settings > Appearance > Activity Display Mode** (`appearance.verboseActivityMode`), auto-expanding live drawers with raw reasoning, formatted tool args, expandable outputs (`Show full output`), safety verdicts, model name, and token counts.',
        'Added structured turn-activity SSE events (`status_change`, `thinking_delta`, `tool_start`, `tool_output`, `tool_end`, `approval_wait`, `turn_summary`), SQLite `message_steps` persistence, and `GET /api/messages/:messageId/steps`.',
        'Extended `SecretRedactor` with pattern and recursive JSON scrubbing (`redactSensitiveText` / `redactSensitiveValue`) so Vault secrets, TOTP codes, Bearer tokens, API keys, cookies, PEM keys, and sensitive `.env` values are redacted even in Verbose Mode.',
        'Added `verify:activity` (`5/5`) and `scripts/verify-activity-box-ui.mjs` (`4/4` Playwright UI checks).',
      ],
    },
  },
  {
    version: '0.13.2',
    date: '2026-12-23',
    title: 'Isolated Desktop Cold-Boot X11 Readiness, File Checks & Image Polish',
    changes: {
      fixed: [
        'Added `waitForX11Ready()` polling `xdpyinfo -display :1` in `ContainerDesktopRuntime.doWakeDesktop()` so cold-boot `desktop_screenshot` and X11 desktop tools wait until `Xvnc :1` is accepting clients.',
        'Validated target file existence in `desktop_open_file` (both host mount containment and container `test -e`) before invoking `xdg-open`, returning `File not found` instead of `ok: true` for missing files while keeping path-traversal protection.',
        'Installed `fonts-wqy-zenhei` in `docker/desktop-image/Dockerfile` so Chinese and CJK glyphs render cleanly in Chromium.',
        'Removed redundant `--disable-setuid-sandbox` and added `--test-type`, `--password-store=basic`, `--disable-component-update`, and `--disable-features=MediaRouter,WebBluetooth` in `docker/desktop-image/entrypoint.sh` to suppress the unsupported-flag infobar and reduce log noise.',
        'Added a minimal neutral `docker/desktop-image/tint2rc` with only `/usr/share/applications/chromium.desktop` and initialized a container-scoped D-Bus session bus (`dbus-launch --sh-syntax`) in `entrypoint.sh`.',
        'Updated the `browser_screenshot` tool schema description in `builtinTools.ts` to match `files/attachments/shot-<filename>`.',
      ],
    },
  },
  {
    version: '0.13.1',
    date: '2026-12-23',
    title: 'Isolated Desktop Chromium Sandbox Fix, Pre-Flight Health Checks & Log Diagnostics',
    changes: {
      fixed: [
        'Added `--no-sandbox`, `--disable-setuid-sandbox`, `--disable-gpu`, and `--disable-software-rasterizer` to Chromium in `docker/desktop-image/entrypoint.sh` so it runs cleanly inside hardened containers (`User=agent`, `CapDrop=ALL`, `no-new-privileges:true`).',
        'Supervised Chromium separately with exponential backoff (up to 5 retries) so browser crashes never tear down the desktop or mask exit codes as `0`; display server exits now propagate their real exit code.',
        'Added pre-flight `State.Running` and image-ID verification in `ContainerDesktopRuntime.doWakeDesktop()` so crashed containers restart and rebuilt images automatically recreate.',
        'Added `getContainerLogs()` and `waitForCdpReady()` so `browser_open` waits for Chromium `/json/version` and surfaces container log tails instead of raw `ECONNREFUSED`.',
        'Added `containerStatus` and `error` to `browser_list_tabs` for `isolated_desktop` agents when the container is offline or errored.',
        'Installed `python3-xdg`, pre-created `/tmp/.X11-unix` (`1777`), and added default `/var/lib/openbox/debian-menu.xml` in `Dockerfile`.',
        'Fixed approval toast title to `Approval Required (<tier>)` and truncated long command names to 100 chars.',
      ],
    },
  },
  {
    version: '0.13.0',
    date: '2026-12-23',
    title: 'Full Neutral Internal Codebase Refactor',
    changes: {
      changed: [
        'Consolidated UI icons into `BrandIcons.tsx` (`AppLogoIcon`, `SoulIcon`, `MemoryIcon`, `ApprovalShieldIcon`) and standardized approvals on `ApprovalCard.tsx`.',
        'Replaced all 20 animated avatar IDs in `AGENT_ICON_IDS` / `AgentAvatarIcon.tsx` with clean neutral IDs (`terminal-dev`, `code-editor`, `strategy-map`, `doc-writer`, etc.) with automatic SQLite migration (`migration_neutral_icons_v1`).',
        'Replaced all legacy CSS tokens and classes (`--bg-base`, `--bg-surface`, `--border-default`, `--border-subtle`, `--border-focus`, `--accent-primary`, `--status-success`, `--status-danger`, `--ring-*`, `.app-shell`, `.markdown-body`, `.panel-radius`, `.control-radius`).',
        'Updated dashboard tones to `accent | success | danger | neutral`, approval IDs to `appr-*`, and audit actions to `approval_requested` / `approval_decision`.',
        'Removed obsolete one-time legacy cleanup module after moving default provider upgrades and orphan room cleanup into `migration_default_provider_upgrade_v1`.',
      ],
    },
  },
  {
    version: '0.12.1',
    date: '2026-12-23',
    title: 'Unrestricted Mode, ACP Permission Fix, Windows UAC Setup & Friendly Docker Hints',
    changes: {
      added: [
        'Added **Unrestricted** approval mode (`unrestricted`) alongside **Manual** and **Smart Auto-Approve** in the composer footer pill, Create/Edit Agent modal, and **Global Settings > Vault & Security** default selector — auto-runs all allowed tools (file writes, deletes, shell, browser, external, config, tainted turns) without asking while keeping **payment cards (`FINANCIAL` / `vault_fill_card`)** gated, **Kill Switch** active, and full **audit logging** recorded as `auto_approved`.',
        'Added `LAUNCHING UAC...` loading state and a **COPY COMMANDS** fallback button beside **1-CLICK INSTALL WSL2 & DOCKER** in **Global Settings > Environments**.',
      ],
      fixed: [
        'Eliminated duplicate and spurious **Approval Required** cards on Google Antigravity (`agy acp`) turns: bridged Command Center tools (like `MCP Tool browser_open`, `MCP Tool browser_list_tabs`, `MCP Tool browser_snapshot`) now delegate directly to `ToolRegistry` so `READ_ONLY` calls run immediately and mutating calls obey your per-agent **Approval Mode** and **SafetyClassifier** once.',
        'Non-bridged ACP-native read operations (`kind === "read"` or safe `READ_ONLY`) auto-allow without prompting, and Smart Auto-Approve now applies to safe ACP-native calls with `riskCategory`/`riskReason` attached when paused.',
        'Completed `BUILTIN_RISK_MAP` in `riskClassifier.ts` to cover all 47 built-in tools (including `browser_open`, `browser_list_tabs`, `browser_scroll`, `browser_screenshot`, `browser_close_tab`, `dashboard_*`, `vault_*`, and `terminal_exec`).',
        'Fixed **1-Click Install WSL2 & Docker** UAC elevation failure on Windows paths containing spaces by using absolute `%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe` with double-layer UTF-16LE Base64 `-EncodedCommand`, awaiting exit, and returning clear cancellation/error feedback.',
        'Added actionable recovery guidance to `Docker Engine is offline` errors telling users whether Docker Desktop is stopped or not yet installed (and how to switch an agent to **Native** mode without Docker).',
      ],
    },
  },
  {
    version: '0.12.0',
    date: '2026-12-23',
    title: 'Per-Agent Approval Modes (Manual vs Smart Auto-Approve) & Fail-Closed Safety Classifier',
    changes: {
      added: [
        'Added per-agent **Approval Mode** (`inherit_global` | `manual` | `smart_auto`) stored in SQLite (`agents.approval_mode`) with live switching via `PATCH /api/agents/:agentId/approval-mode` and `agent_updated` SSE broadcasts.',
        'Added deterministic, fail-closed backend **`SafetyClassifier`** (`apps/daemon/src/safety/safetyClassifier.ts`) enforcing 6 hard unsafe rules in Smart Auto-Approve mode: Destructive actions, Payment / Vault cards, External sends, Privilege escalation / secrets / obfuscated / piped / chained shell commands, Outside-workspace / config changes, and Untrusted-content taint guard.',
        'Added compact **Approval Mode** pill switcher (`ApprovalModeSwitcher`) on the **right side directly below the chat input box** with upward popover to toggle **Manual** vs **Smart Auto-Approve** (plus reset to global default) strictly scoped per agent.',
        'Added **DEFAULT APPROVAL MODE** and 3 Smart Auto-Approve strictness checkboxes (*Always ask before any shell command*, *Always ask before any browser click/submit*, *Always ask before editing or accessing files outside workspace*) in **Global Settings > Vault & Security**, plus **APPROVAL MODE** selector in Create/Edit Agent modal.',
        'Enhanced **Approval Cards** (`ApprovalCard`) with Risk Category badges (`DESTRUCTIVE`, `PAYMENT / VAULT`, `EXTERNAL SEND`, `PRIVILEGE / SECRETS`, `UNVERIFIED SHELL`, `OUTSIDE WORKSPACE`, `CONFIG CHANGE`, `UNTRUSTED CONTENT`, `MANUAL APPROVAL`), 1-line plain-English `riskReason`, and `APPROVE ONCE` when standing grants are forbidden.',
        'Added `decision` (`auto_approved`, `user_approved`, `user_denied`), `riskCategory`, and `riskReason` columns in SQLite `audit_logs` / `approvals` and rendered live decision/risk badges in the **Activity** tab.',
      ],
    },
  },
  {
    version: '0.11.5',
    date: '2026-12-23',
    title: 'Antigravity CLI (agy acp), Legacy Cleanup & Ready-to-Go Setup',
    changes: {
      fixed: [
        'Migrated default Google ACP provider from deprecated `gemini --acp` to official **`agy acp`** (`Google Antigravity (ACP)`), with automatic fallback discovery of `%LOCALAPPDATA%\\agy\\bin\\agy.exe` and `~/.local/bin/agy`.',
        'Updated `GoogleAcpAdapter` to negotiate `model` and `thought_level` over ACP JSON-RPC (`session/set_config_option` / `session/set_model`) instead of CLI flags for `agy acp`, supporting `gemini-4-neon`, `gemini-4-carbon`, `gemini-helium`, `claude-opus-5-5`, `claude-sonnet-5-5`, and `low`/`medium`/`high`/`xhigh`.',
        'Fixed stuck `BUILDING...` button by checking Docker Engine availability inside `ContainerDesktopRuntime.startImageBuild()` and wiring live `desktop_image_build` SSE updates into `GlobalSettingsModal`.',
        'Renamed legacy default provider labels to `"Local Server (OpenAI-Compat)"`, migrated untouched `google-acp-default` to `agy acp`, cleaned legacy UI copy in `IntelDrawer`, and standardized approval wording in `agent_create`.',
      ],
      added: [
        'Bundled `apps/desktop/scripts/installer.nsh` (best-effort auto-install of `agy` CLI and tuned `%USERPROFILE%\\.wslconfig` during NSIS setup) and `apps/desktop/scripts/setupPrerequisites.ps1`.',
        'Added 1-click **INSTALL ANTIGRAVITY CLI** (`POST /api/providers/install-agy`) in **Settings > Providers**, plus **1-CLICK INSTALL WSL2 & DOCKER**, **START DOCKER DESKTOP**, **WRITE .WSLCONFIG**, and **Auto-build desktop base image on startup** in **Global Settings > Environments**.',
      ],
    },
  },
  {
    version: '0.11.4',
    date: '2026-12-23',
    title: 'Google-Hosted Claude 5.5 Models & Agent Creation Tools',
    changes: {
      added: [
        'Added **`claude-opus-5-5`** (**Claude Opus 5.5 (via Google)**) and **`claude-sonnet-5-5`** (**Claude Sonnet 5.5 (via Google)**) to the Google provider catalog with thinking levels `low`, `medium`, `high`, and `max`, per official Google Antigravity documentation.',
        'Added Antigravity CLI (`agy` / `antigravity`) `--effort` flag forwarding in `GoogleAcpAdapter.buildAcpArgs()` (mapping `minimal` -> `low`; leaving `gemini` CLI untouched) and assigned `200K` context and `["low", "medium", "high", "max"]` for discovered `claude-*` models.',
        'Added **Agent Creation & Customization Tools** (`agent_list_creation_options` and `agent_create`): agents can inspect all providers, current models, effort levels, 20 icons, shared browser profiles, and environment modes, and propose creating a customized agent behind a mandatory `SETTINGS_CHANGE` approval card.',
        'Extracted shared `provisionAgent()` helper for both `POST /api/agents` and `agent_create`, added `migration_agent_creation_tools_v1`, and added live `agent_created` SSE updates so new agents immediately appear in the sidebar.',
      ],
      changed: [
        'Filtered `GeminiApiAdapter` (direct `GEMINI_API_KEY`) to first-party Gemini models only, since partner Claude models are only available through Google Antigravity / Google subscription plans.',
      ],
    },
  },
  {
    version: '0.11.3',
    date: '2026-12-23',
    title: 'Full Reasoning / Thinking Effort Support Across All Models',
    changes: {
      added: [
        'Expanded `ReasoningEffortSchema` to all 7 official effort levels (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`) plus shared `formatReasoningEffortLabel()`.',
        'Updated official per-model `reasoningLevels` across Google (`gemini-helium` incl. `minimal` & `xhigh`, `gemini-4-carbon`, `gemini-4-neon`, `gemini-4-argon`), Claude (`claude-opus-5-6`, `claude-sonnet-5-6`, `claude-haiku-5-5`, `claude-fable-5-2` — all `low..max`), ChatGPT (`gpt-6.3-astra` `low..max`, `gpt-6.2-sol`/`gpt-6.1-terra` `none..xhigh`, `gpt-6-luna` `none..high`), and Grok (`grok-4.7`, `grok-build-0.1` `low..xhigh`).',
        'Added `buildGeminiThinkingConfig()` to forward `thinkingConfig.thinkingLevel` (and `thinkingBudget: 0` for `none`) in `GeminiApiAdapter`, plus automatic reasoning-model inference and `reasoning_effort` forwarding in `OpenAICompatAdapter`.',
      ],
      fixed: [
        'Wired `output_config.effort` alongside `thinking.budget_tokens` in `AnthropicApiAdapter`, and removed the `!== "xhigh"` filter in `ClaudeCliAdapter` so `xhigh` and `max` forward cleanly.',
        'Stopped downgrading `xhigh` to `high` in `OpenAIApiAdapter` and clamped `none` -> `low` only on models that reject `none` (`astra`, `o1`/`o3`/`o4`) across `OpenAIApiAdapter` and `CodexCliAdapter`.',
        'Forwarded `low`/`medium`/`high`/`xhigh` natively in `XaiApiAdapter` for `grok-4.7` and `grok-build-0.1`, added `--effort` forwarding in `GrokCliAdapter`, and included `reasoningEffort` in `GoogleAcpAdapter` session fingerprinting.',
        'Updated `AgentModal` to display all 7 formatted effort labels, show supported effort levels in the model summary, and reset `reasoningEffort` automatically when switching to a model that does not support the previous selection.',
      ],
    },
  },
  {
    version: '0.11.2',
    date: '2026-12-23',
    title: 'Current-Only Model Picker (Gemini Helium Replaces Hydrogen)',
    changes: {
      changed: [
        'Trimmed all cloud provider catalogs (`providerCatalog.ts`) and defaults (`types.ts`, `seed.ts`) to **only the most current generation models**, replacing `gemini-4-hydrogen` with **`gemini-helium`** (**Gemini Helium**): **Google** (`gemini-4-carbon`, `gemini-4-neon`, `gemini-4-argon`, `gemini-helium`), **Claude** (`claude-opus-5-6`, `claude-sonnet-5-6`, `claude-haiku-5-5`, `claude-fable-5-2`), **ChatGPT** (`gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6.1-terra`, `gpt-6-luna`), and **Grok** (`grok-4.7`, `grok-build-0.1`).',
        'Updated live `refreshModels()` filters in `googleAcpAdapter.ts` and `geminiApiAdapter.ts` to exclude legacy `gemini-1.x`/`2.x`/`3.x` and `hydrogen` IDs so refreshed pickers stay strictly current-only.',
      ],
    },
  },
  {
    version: '0.11.1',
    date: '2026-12-23',
    title: 'Modal Form Stability Fix & Up-to-Date Model Picker / Live Discovery',
    changes: {
      fixed: [
        '**Form Clearing on Live SSE Updates:** Removed live SSE-updated `providers`, `agents`, and `editingAgent` references from form-initialization `useEffect` dependency arrays in `AgentModal`, `ChannelModal`, `AutomationModal`, `McpHubModal`, and `TeachTaskModal`, preventing periodic health checks from wiping typed text, checkboxes, or dropdown selections.',
        'Split skill selection out of the `SOUL.md` / `AGENTS.md` / `MEMORY.md` sync effect in `IntelDrawer` so adding or updating skills never discards unsaved edits.',
      ],
      added: [
        'Inline **Refresh** button next to the **MODEL** dropdown in `AgentModal` to pull live model catalogs without resetting form fields.',
        'Live `refreshModels()` discovery for **Google ACP / Gemini CLI** (`gemini --list-models -o json`, lazily populated after health check) and **Gemini API** (`GET /v1beta/models`), merged with current default catalogs.',
        'Updated `ModelRouter.checkProviderHealth` to keep cached `modelCatalog` synced whenever adapters refresh live models.',
      ],
      changed: [
        'Updated curated `providerCatalog.ts` and schema defaults to current December 2026 models across **Google** (`gemini-4-carbon`, `gemini-4-neon`, `gemini-4-hydrogen`, `gemini-4-argon`, `gemini-3.8-flash`, `gemini-3.6-flash`, `gemini-3.5-flash`, `gemini-3.5-flash-lite`, `gemini-3.1-pro-preview`, `gemini-3.1-flash-lite`, `gemini-2.5-pro`, `gemini-2.5-flash`), **Claude** (`claude-opus-5-6`, `claude-sonnet-5-6`, `claude-haiku-5-5`, `claude-fable-5-2`, `claude-opus-4-6`, `claude-sonnet-4-6`, `claude-haiku-4-5`), **ChatGPT** (`gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6.1-terra`, `gpt-6-luna`, `gpt-5.3-codex`, `gpt-5-codex`), and **Grok** (`grok-4.7`, `grok-4.6`, `grok-4.5`, `grok-4.3`, `grok-4.20-0309-reasoning`, `grok-4.20-0309-non-reasoning`, `grok-build-0.1`, `grok-4`).',
        'Updated GPT-6 vision/reasoning capability detection in `openaiApiAdapter.ts` and Claude Fable reasoning detection in `anthropicApiAdapter.ts`.',
      ],
    },
  },
  {
    version: '0.11.0',
    date: '2026-12-23',
    title: 'On-Demand Isolated Desktop Environments (Docker / WSL2)',
    changes: {
      added: [
        'Opt-in per-agent **`isolated_desktop`** environment mode (`AgentModal` & `PATCH /api/agents/:id`) alongside default `native` mode (zero Docker required for native agents).',
        'Shared lightweight Linux base image (`docker/desktop-image/Dockerfile`, `entrypoint.sh`, `openbox-autostart`): `debian:bookworm-slim` with Openbox, `tint2`, KasmVNC (with TigerVNC+websockify fallback), Chromium with loopback CDP, LibreOffice, PDF utilities, Python 3, and non-root `agent` user (`uid=1000`). Bundled into Electron `extraResources`.',
        'Windows 11 WSL2 (`//./pipe/docker_engine`) & Linux (`/var/run/docker.sock`) Docker Engine client (`dockerClient.ts`) with pluggable `DockerEngineTransport`, graceful **`Docker Offline`** fallback, WSL2 status detection, and copyable `.wslconfig` memory-cap snippet.',
        '`ContainerDesktopRuntime` & `CompositeEnvironmentRuntime`: strict per-agent `data/agents/<agentId>/desktop-home/` -> `/home/agent` isolation, optional `mountSharedFolder` (`none` | `read-only` | `read-write`, default `none`), host-only Vault boundary (zero secrets in container env/mounts), `CapDrop: ALL`, `no-new-privileges`, loopback-only ports, RAM/CPU/PIDs limits, `maxConcurrentDesktops`, and idle auto-sleep (default 15m).',
        '**Environment Drawer > `DESKTOP` Tab (`LiveDesktopPanel`)**: Authenticated `WS /ws/desktop/:agentId` frame/control stream and raw `WS /ws/desktop/:agentId/vnc` RFB proxy (drops input packets in Watch Mode), Wake/Sleep/Recheck, Fullscreen, Take Over/Hand Back, clipboard sync, mobile input bar, and Teach a Task desktop step recording.',
        '**Global Settings > `Environments` Tab**: Docker/WSL2 health card, **Build / Update Desktop Image** with live build logs, global resource/idle/concurrency defaults, desktop agent list, Gaming Mode **Stop all running agent desktop containers** checkbox + **`STOP ALL DESKTOPS`** button, and `Isolated Desktop Homes` disk usage row.',
        'Host-bridged Playwright CDP (`chromium.connectOverCDP`) inside `BrowserManager` preserving host-only Vault autofill, plus 7 hybrid desktop tools (`desktop_screenshot`, `desktop_open_file`, `desktop_exec`, `desktop_click`, `desktop_type`, `desktop_hotkey`, `desktop_request_takeover`) via `migration_isolated_desktop_tools_v1`.',
        'Direct host `Files` browsing (`DESKTOP HOME (/home/agent)`) while asleep, `docker exec` container Terminal tab, and automated `verify:desktop-env` suite (10/10 checks) + Playwright UI checks (4/4 checks).',
      ],
    },
  },
  {
    version: '0.10.0',
    date: '2026-12-23',
    title: 'Unified Global Settings, Live Appearance & Wallpaper Engine, Context & Memory Caps',
    changes: {
      added: [
        '**Global Settings** gear button pinned to the bottom of the left sidebar (`Ctrl+,` / `Cmd+,`) opening a responsive 7-tab Settings modal (`Appearance`, `Context & Memory`, `Providers & Local`, `Skills & Learning`, `Vault & Security`, `Alerts & Backups`, `Advanced`) with live visual preview, **Unsaved Changes / Save**, and **Reset Section to Defaults**.',
        'Unified SQLite `global_settings` & `background_assets` tables with Zod-validated REST API (`GET/PATCH /api/settings/global`, `POST /api/settings/global/reset`, `GET/POST /api/settings/global/export|import`, `POST/DELETE /api/settings/backgrounds`, `GET /api/settings/disk-usage`, `POST /api/settings/backup-now`).',
        'Realtime **`settings:updated`** WebSocket broadcast on `WS /ws/events` (plus SSE `settings_updated`) so every open desktop/mobile tab updates theme colors, wallpapers, and limits instantly.',
        '**Appearance Engine** (`themeEngine.ts` + `BackgroundLayer.tsx`): Base theme (`Dark`/`Light`/`System`/`High Contrast`), 6 curated accent presets + 4 custom hex color pickers with automatic WCAG contrast safeguards, custom backgrounds (`None`, 5 built-in presets, uploaded `.png`/`.jpg`/`.webp` gallery stored under `data/backgrounds/`, or sandboxed HTML iframe), Dim/Blur sliders, Fit Mode (`Cover`/`Contain`/`Tile`), **Center Chat Readability Shield**, Avatar Motion (`Full`/`Subtle`/`Static`), and Chat Density (`Compact`/`Comfortable`).',
        '**Global Context Auto-Compact & Per-Agent Override**: Master defaults + Cloud/Local provider overrides, live `Inherit Global` vs `Custom Override` badge, per-agent override controls in `AgentModal`, and automatic compaction in `orchestrator.ts` preserving full SQLite transcripts.',
        '**Memory Limits & Prompt Budget Enforcement**: `maxMemoriesPerAgent` (`20–2000`, `prune_oldest` preserving pinned items vs `notify_stop` returning HTTP 409 + notification), `essentialMemoryBudgetBytes` enforced inside `ContextBuilder`, and auto post-turn extraction settings.',
        '**Local Models Paused / Gaming Mode** enforcement inside `ModelRouter`, dynamic attachment upload MB limits, live CDP screencast FPS/quality cap hot-reload, online SQLite backup (`VACUUM INTO`), disk usage breakdown, and non-secret Settings JSON export/import.',
        'Agent-callable UI appearance tools **`ui_get_appearance`** (`READ_ONLY`) and **`ui_update_appearance`** (`WORKSPACE_WRITE`, auto-allowed on clean user-initiated turns and hard-gated for approval on tainted turns) with preset color auto-fill, workspace image installation (`workspaceImagePath`), `<script>`-stripped sandboxed `backgroundHtml`, `<ui_appearance>` prompt context, and live gallery refresh on modal open.',
        'Idempotent SQLite migration `migration_ui_appearance_tools_v1` granting the new UI appearance tools to existing agents.',
        'New automated `verify:settings` suite (7/7 checks) and Playwright UI verification (desktop + mobile, 4/4 checks).',
      ],
    },
  },
  {
    version: '0.9.3',
    date: '2026-12-23',
    title: 'Rename WEB Tab to BROWSER',
    changes: {
      changed: [
        'Renamed the agent browser environment tab in `IntelDrawer` from `WEB` to `BROWSER`.',
      ],
    },
  },
  {
    version: '0.9.2',
    date: '2026-12-23',
    title: 'Legacy Theme Cleanup & Full Per-Agent Isolated Environments',
    changes: {
      added: [
        'One-time idempotent startup cleanup that purges legacy prebuilt browser profiles, orphaned workspace directories, and empty orphaned room channels without touching any user-created agents or data.',
        '`DELETE /api/agents/:id` now terminates running terminal commands, closes and deletes the agent\'s browser profile directory, deletes its private workspace directory on disk, and removes any empty orphaned room channels.',
        '`POST /api/agents` now checks disk workspace collisions and eagerly initializes each new agent\'s complete isolated environment (dedicated persistent browser profile, private workspace folder, and scoped terminal directory) immediately upon creation.',
        '**Switch to Isolated Profile** and shared-profile delete controls in the Live Browser profile switcher popover (`LiveBrowserPanel`).',
        'Added **Check 11** to `verify:environment` verifying orphan room cleanup and full create/delete agent environment isolation.',
      ],
      changed: [
        '`AgentModal` creation card updated to **ISOLATED AGENT ENVIRONMENT (DEFAULT)** describing the dedicated browser profile, private workspace, and scoped terminal created for every new agent.',
        '`DELETE /api/browser/profiles/:id` now clears any `agents.browser_profile_id` assignment and removes the profile directory on disk.',
      ],
    },
  },
  {
    version: '0.9.1',
    date: '2026-12-23',
    title: 'Mouse Tools, Benign Click Auto-Approve & Scoped Standing Approvals',
    changes: {
      added: [
        'Browser mouse tools `browser_hover` (`READ_ONLY`, tooltip/menu reveals), `browser_drag` (`EXTERNAL_SIDE_EFFECT`, ref/selector/coordinate drag-and-drop), and fallback viewport `(x, y)` click support (with `button` and `clickCount`) on `browser_click`.',
        'Optional per-agent **Auto-approve benign browsing clicks** (`autoApproveBenignBrowserClicks`, default `false`) in `AgentModal` and `McpHubModal`. Verified navigation links, tabs, and non-submit UI toggles run automatically when enabled, while payments/transfers, form submits, Vault fills, deletions, and uninspectable `<canvas>`/iframe targets remain hard-gated.',
        'Scoped, revocable **Long-Term Standing Approvals** (`approval_grants` SQLite table + `GET/POST/DELETE /api/approvals/grants`) enabling automated account login checks (e.g. bank logins) scoped strictly by `agentId`, `toolName`, `vaultHandle`, exact `domainScope`, and optional expiration (`24h`, `7d`, `30d`, `90d`, or `Until revoked`).',
        '**Remember approval (scoped)** selector directly on grant-eligible approval cards (`ApprovalCard`), **ALLOW AUTO-LOGIN** quick-grant bar on login/TOTP Vault entries (`VaultModal`), and a **STANDING APPROVALS** tab (`McpHubModal`) with use count, last-used timestamp, and 1-click **REVOKE**.',
        'Full audit logging (`decision: \'grant_approved\'`, zero secret exposure) and hard non-bypassable backend safety floor blocking standing grants on `FINANCIAL`, `DESTRUCTIVE`, `SETTINGS_CHANGE`, `vault_fill_card`, and `workspace_delete_file`.',
        'Expanded `verify:environment` E2E suite to 10/10 checks (Checks 9 & 10) plus Playwright UI checks covering all new controls.',
      ],
    },
  },
  {
    version: '0.9.0',
    date: '2026-12-23',
    title: 'Embedded Agent Browser, Live Environment Panel & Payment Approval Cards',
    changes: {
      added: [
        'Embedded **Live Browser** powered by Playwright + adaptive CDP `Page.startScreencast` over WebSocket (`WS /ws/browser/:profileId`), auto-pausing frame streaming when closed (zero external VNC or desktop popup required).',
        'Shared named browser profiles (`agents.browser_profile_id`) alongside default isolated per-agent profiles, full tab strip (open/switch/pin/close/close-temp), Back/Forward/Reload/URL bar, and live agent action target highlights.',
        'Seamless **Take Over** / **Hand Back to Agent** control gate with direct CDP mouse/wheel/keyboard/IME forwarding, plus blocking `browser_request_takeover` with in-chat **Take Over Needed** card and desktop/mobile push notifications.',
        'Expandable **Environment Drawer / Split View** (`Normal`, `Wide 50%`, `Full-Screen`) with new `TERM` (`xterm.js` streaming shell + Take Over Terminal + Kill Command), `FILES` (private `files/` + mounted `Shared/` folder with previews & upload/download), and `ACT` (live chronological activity timeline) tabs.',
        'Future-ready pluggable `EnvironmentRuntime` interface (`LocalEnvironmentRuntime` default on Windows 11/Linux; Docker-ready).',
        'Full 13-tool browser toolset (`browser_open`, `browser_list_tabs`, `browser_navigate`, `browser_snapshot` with `data-cc-ref` refs, `browser_click`, `browser_type`, `browser_fill_fields`, `browser_scroll`, `browser_select`, `browser_wait`, `browser_screenshot`, `browser_close_tab`, `browser_request_takeover`) plus `terminal_exec`.',
        'Expanded Encrypted Vault supporting `card` and `contact` entries, 4 blind autofill tools (`vault_fill_login`, `vault_fill_totp`, `vault_fill_card`, `vault_fill_contact`), domain-scope guards, and mandatory **Payment Approval Card** (`FINANCIAL` tier, brand + last-4 only — never PAN/CVV).',
        'Global **STOP ALL** emergency Kill Switch button in the top bar aborting active LLM streams, browser takeover waits, and running terminal processes.',
        'Automated `verify:environment` E2E verification suite (8/8 checks).',
      ],
      changed: [
        'Teach a Task (`+` menu) now runs directly inside the embedded Live Browser in Take Over mode with zero popup window.',
        'Remote LAN/Tailscale bearer auth guard now protects `/ws/*` WebSocket endpoints as well as `/api/*`.',
      ],
    },
  },
  {
    version: '0.8.0',
    date: '2026-12-23',
    title: 'Multi-Provider Support: Google, Claude, ChatGPT, Grok & Local',
    changes: {
      added: [
        'Official provider adapters for Claude (Claude Code CLI + Anthropic Messages API), ChatGPT (Codex CLI + OpenAI Responses API), and Grok (Grok CLI OAuth/device-code + xAI API) alongside Google and Local OpenAI-compatible servers.',
        'Provider catalog (`GET /api/providers/catalog`) with CLI detection, install hints, curated model lists, context windows, and vision/tools/reasoning capability flags.',
        'Vault-backed API key storage (`POST /api/providers/:id/api-key`) migrating all API keys out of SQLite into encrypted `vault.enc` (`allowedAgentIds: []`).',
        'Official CLI OAuth / device-code sign-in manager (`AuthFlowManager`) with live verification link, copyable user code, and automatic post-login health verification.',
        'Redesigned **Settings > Providers** modal with 5 family cards (Google, Claude, ChatGPT, Grok, Local), Auth Mode switch, Recheck CLI, Test Connection, Refresh Models, and Disconnect.',
        'Model Picker & Reasoning / Thinking Effort selector in `AgentModal`, provider family badges in `RosterRail`, and inline `Auth Expired` / `Rate Limited` recovery banners (`Re-authenticate` / `Switch Model`) that preserve unsent chat drafts.',
        'Automated `verify:providers` test suite covering official API adapters, Vault-only keys, mock CLIs, device-code login, quota isolation, kill-switch cancellation, and live model switching.',
      ],
      changed: [
        'Backup / Fallback Model defaults explicitly to `None` so Command Center never silently spends another provider\'s quota.',
        'Idempotent SQLite migration expands `providers.kind` and adds `agents.reasoning_effort` cleanly on existing databases.',
        'Upgraded `googleAcpAdapter`, `geminiApiAdapter`, and `openAICompatAdapter` with capability metadata, Vault key resolution, and `killProcessTree` termination.',
      ],
    },
  },
  {
    version: '0.7.0',
    date: '2026-12-23',
    title: 'Composer `+` Action Menu, Multimodal Attachments & Inline Teach a Task',
    changes: {
      added: [
        'Keyboard-navigable `+` action menu inside the agent chat composer (`Insert Image`, `Insert File`, `Teach a Task`).',
        'Multi-select upload, drag-and-drop onto chat, and `Ctrl+V` clipboard image paste with a pending attachment tray (thumbnails, file chips, upload spinners, and `×` remove).',
        'Workspace-scoped attachment storage (`files/attachments/`), SQLite `message_attachments` metadata, `/api/attachments` upload/serve/delete endpoints, and XSS-safe content headers.',
        'Multimodal vision delivery for Gemini API, ACP image-capable sessions, and vision-enabled OpenAI-compatible local models (with non-blocking notices on non-vision models).',
        'Inline image rendering with full-size preview modal and clickable file cards with preview/download actions.',
        'Inline Teach a Task recording bar above the composer (`Stop & Draft Skill/Routine` + `Cancel`) and editable `TeachDraftCard` posted directly into chat.',
        'Automated `verify:composer` backend suite and desktop/mobile Playwright verification.',
      ],
      changed: [
        'Removed the standalone `TEACH` button from the top bar so Teach a Task lives cleanly in the composer `+` menu.',
        'Increased Fastify daemon JSON `bodyLimit` to 32 MB to support base64 image/file uploads up to 10 MB / 20 MB.',
        'Added a `Vision-capable model` toggle for OpenAI-compatible providers in `ProvidersModal`.',
      ],
    },
  },
  {
    version: '0.6.0',
    date: '2026-12-23',
    title: 'Version Tracking & In-App Changelog',
    changes: {
      added: [
        'Single-source-of-truth changelog (`packages/shared/src/changelog.ts` and root `CHANGELOG.md`).',
        'GET `/api/changelog` endpoint returning the running version and full release history.',
        'Clickable `v0.6.0` version badge in the top bar opening the Changelog & Update Status modal.',
        '`npm run version:bump <x.y.z>` helper (`scripts/syncVersion.mjs`) to synchronize versions across all packages.',
        'SemVer comparison (`compareSemver`) and downgrade protection in the local auto-updater.',
      ],
      changed: [
        'Propagated `APP_VERSION` dynamically to `/api/health`, ACP/MCP tool metadata, Electron preload, and Windows `.exe` file/product version headers.',
        '`buildWin.mjs` removes stale previous-version installer/portable `.exe` and `.blockmap` files before packaging.',
        'Google Drive sync tracks `CHANGELOG.md` and uses in-place `update_and_rename` when version numbers change.',
      ],
    },
  },
  {
    version: '0.5.0',
    date: '2026-12-23',
    title: 'Default Isolated Browsers & Local Auto-Updater',
    changes: {
      added: [
        'Every new agent automatically receives a dedicated, persistent, isolated Chromium/Playwright browser profile immediately on creation (`createIsolatedBrowser` defaults to `true`).',
        'On-demand `POST /api/agents/:id/browser-profile` provisioning and Create Isolated Browser button in the WEB panel.',
        'Local SHA-256-verified auto-updater with atomic `release/latest-build.json` feed, silent launch update, 5-minute anti-loop cooldown, live `fs.watch` detection, `UPDATE READY` top bar button, and System Tray update controls.',
        '`npm run desktop:update` script and graceful `--quit` single-instance flag.',
      ],
      changed: [
        'Collision-free `allocateUniqueProfile` ensures recreated agents never hit slug conflicts or inherit stale cookies from deleted profiles.',
        'Deleting an agent cleanly closes its active browser session and removes its isolated profile row and directory.',
      ],
    },
  },
  {
    version: '0.4.0',
    date: '2026-12-23',
    title: 'Modern Neutral UI Redesign',
    changes: {
      changed: [
        'Replaced prior themed styling with Modern Neutral Dark (default), Light, and High Contrast modes.',
        'Updated typography (`Inter` + `JetBrains Mono`), rounded card styling, neutral slate/blue/emerald desktop icon, and neutral UI copy.',
        'Renamed starter team and dashboard to neutral defaults (`Coordinator`, `Engineer`, `Researcher`, and `Operations Overview`).',
      ],
    },
  },
  {
    version: '0.3.0',
    date: '2026-12-23',
    title: 'Animated Agent Icons & Agent-Maintained Dashboards',
    changes: {
      added: [
        'Library of 20 original animated SVG agent icons (`AgentAvatarIcon`) with role-specific active animations when an agent is working.',
        'Declarative 6-widget Dashboards (`kpi`, `bar_chart`, `line_chart`, `table`, `status_list`, `markdown`) with live Shared Table bindings.',
        '4 built-in agent dashboard tools (`dashboard_list`, `dashboard_create`, `dashboard_upsert_widget`, `dashboard_delete_widget`) with live SSE updates.',
      ],
    },
  },
  {
    version: '0.2.0',
    date: '2026-12-23',
    title: 'Google Drive Backup & ACP Bridge Upgrade',
    changes: {
      added: [
        'Local loopback Bearer-authenticated MCP Tool Bridge (`acpToolBridge.ts`) exposing built-in and MCP tools to ACP runtimes (HTTP + inline stdio relay fallback).',
        'Persistent pooled ACP sessions (`googleAcpAdapter.ts`) with automatic invalidation on `SOUL.md` / `AGENTS.md` / `MEMORY.md` edits and idle TTL cleanup.',
        'Incremental SHA-256 Google Drive backup helper (`scripts/driveSyncHelper.mjs`).',
      ],
    },
  },
  {
    version: '0.1.0',
    date: '2026-12-23',
    title: 'Core Multi-Agent Workspace MVP',
    changes: {
      added: [
        'Local Node.js/Fastify daemon, React/Vite web UI, and SQLite storage with zero external cloud lock-in.',
        'Unified provider layer supporting official Google ACP / Gemini API and local OpenAI-compatible servers with GPU slot throttling and privacy-strict locks.',
        'Per-agent persistent workspaces with `SOUL.md`, `AGENTS.md`, `MEMORY.md`, FTS5 searchable memory archive, and `SKILL.md` procedures.',
        'MCP Hub with per-agent tool allowlists, account scoping, untrusted data fencing, and hard code-level Approval Gate (Approve / Edit / Deny).',
        'Cron routines, local HMAC/secret-authenticated webhooks, encrypted AES-256-GCM local Vault with TOTP, and persistent Playwright browsers with human takeover.',
        'Multi-agent collaboration rooms with structured handoffs and anti-loop guards, Teach-a-Task workflow recorder, shared structured tables, and Windows desktop `.exe` packaging.',
      ],
    },
  },
];

/**
 * Queries the built-in app changelog cleanly for both REST routes and agent tools (#101).
 */
export function queryAppChangelog(opts?: {
  version?: string;
  limit?: number;
  query?: string;
}): AppChangelogResponse {
  const normalizedVersion = opts?.version?.trim().replace(/^[vV]/, '') ?? '';
  const needle = opts?.query?.trim().toLowerCase() ?? '';
  const limit =
    typeof opts?.limit === 'number' && Number.isFinite(opts.limit)
      ? Math.min(50, Math.max(1, Math.trunc(opts.limit)))
      : 5;

  let filtered: ChangelogEntry[] = CHANGELOG;
  if (normalizedVersion) {
    filtered = filtered.filter((entry) => entry.version === normalizedVersion);
  }
  if (needle) {
    filtered = filtered.filter((entry) => {
      if (entry.version.toLowerCase().includes(needle)) return true;
      if (entry.title.toLowerCase().includes(needle)) return true;
      const buckets = [
        ...(entry.changes.added ?? []),
        ...(entry.changes.changed ?? []),
        ...(entry.changes.fixed ?? []),
      ];
      return buckets.some((line) => line.toLowerCase().includes(needle));
    });
  }

  const entries = normalizedVersion ? filtered : filtered.slice(0, limit);
  return {
    currentVersion: APP_VERSION,
    version: APP_VERSION,
    totalEntries: CHANGELOG.length,
    returnedEntries: entries.length,
    entries,
  };
}

/**
 * Finds the most recent built-in changelog entry that references `#<issueNumber>`.
 */
export function findChangelogEntryForIssue(issueNumber: number): ChangelogEntry | null {
  if (!Number.isInteger(issueNumber) || issueNumber <= 0) return null;
  const tag = `#${issueNumber}`;
  const isWordChar = (ch: string | undefined): boolean =>
    Boolean(ch && /[0-9a-zA-Z_]/.test(ch));

  const containsIssueTag = (text: string): boolean => {
    let idx = text.indexOf(tag);
    while (idx !== -1) {
      const before = idx > 0 ? text[idx - 1] : undefined;
      const after = text[idx + tag.length];
      if (!isWordChar(before) && !isWordChar(after)) {
        return true;
      }
      idx = text.indexOf(tag, idx + tag.length);
    }
    return false;
  };

  for (const entry of CHANGELOG) {
    if (containsIssueTag(entry.title)) return entry;
    const lines = [
      ...(entry.changes.added ?? []),
      ...(entry.changes.changed ?? []),
      ...(entry.changes.fixed ?? []),
    ];
    if (lines.some(containsIssueTag)) {
      return entry;
    }
  }
  return null;
}
