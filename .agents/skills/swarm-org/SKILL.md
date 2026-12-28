---
name: swarm-org
description: >-
  Use this skill when coordinating multi-area work, running /swarm waves across
  Command Center's monorepo, or organizing subagents under one HQ conversation.
---

# Swarm Organization Runbook

Keep project memory in `AGENTS.md`, `.agents/skills/`, and **GitHub Issues**—never in sprawling chat history. Run all work from a single HQ conversation that spawns short-lived, non-overlapping `/swarm` waves and compacts between milestones.

## Wave Structure

1. **Wave 1 — `contracts` (only when `packages/shared/` changes):**
   - Owns `packages/shared/`.
   - Posts exact updated Zod schemas / TS types to the board before downstream lanes edit dependent lines.
2. **Wave 2 — Parallel Implementation (spawn only lanes touched by the task):**
   - `daemon-core` (`apps/daemon/`)
   - `web-ui` (`apps/web/src/`)
   - `desktop-win` (`apps/desktop/`)
   - `android-mobile` (`apps/mobile/`)
   - Remind authors NOT to run full `npm.cmd run build` / `desktop:build` concurrently; leave full builds to `verifier-qa`.
3. **Wave 3 — `verifier-qa` (read-only):**
   - Reviews diff against `AGENTS.md` invariants.
   - Runs `typecheck`, `build`, relevant `verify:*` suites, `mobile:sync`, and (when requested) `desktop:build` + `updateInstalled.mjs` + Playwright screenshots.
   - Never edits source files—reports exact failures back to the owning lane by `@name`.

## Board & Scaling Rules

- **Channels:** For waves with 6+ workers or 2+ independent epics, create channels (`#daemon`, `#web`, `#desktop`, `#mobile`, `#qa`) and keep `main` for cross-area decisions only.
- **No copy-paste relays:** Reference earlier board posts by `#seq` (`@verifier check #4 and #6`).
- **Wake intentionally:** `@mention` only the peer(s) who act next; do not CC `@coordinator` on routine handoffs.
- **Finish cleanly:** Post one un-mentioned `[done] <summary>` line so `monitor` goes quiet, kill finished author/verifier workers (never kill `monitor` mid-swarm), and run `/compact` in the HQ chat before the next major wave.
