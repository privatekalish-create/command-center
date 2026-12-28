---
name: bug-wave
description: >-
  Use this skill when triaging, fixing, verifying, commenting on, and closing
  waves of GitHub bug reports or feature requests on privatekalish-create/command-center.
---

# GitHub Issue & Bug-Wave Runbook

## 1. Pull & Categorize Issues
Run via the GitHub plugin's `gh.cmd` launcher (never chain `gh.cmd` with `git`):

```powershell
& "$HOME\.gemini\config\plugins\github\skills\github\scripts\gh.cmd" issue list -R privatekalish-create/command-center --state open --limit 50 --json number,title,labels,body
```

- Separate **bug fixes** (`bug`) and **feature requests** (`enhancement`) into distinct updates/waves when requested.
- Apply area labels so ownership is clear: `area:shared`, `area:daemon`, `area:web`, `area:desktop`, `area:mobile`, `area:sandbox`.

## 2. Implement in Disjoint Lanes
- Split fixes across `contracts`, `daemon-core`, `web-ui`, `desktop-win`, and `android-mobile` per `AGENTS.md`.
- Add or extend deterministic regression assertions in the relevant `apps/daemon/src/dev/verify*.ts` script for every bug fix.

## 3. Verify Before Shipping
Run sequentially (Windows PowerShell 5.1):
```powershell
npm.cmd run typecheck; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm.cmd run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm.cmd run verify:wave3; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm.cmd run verify:wave5-bugs; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm.cmd run verify:wave5-features; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```
Plus any subsystem-specific suites touched (`verify:mobile-pairing`, `verify:settings`, `verify:sandbox-tier1`, `verify:sandbox-tier2`, `verify:updater`, `mobile:sync`).

## 4. Ship & Close Issues (Only After User Approves Push)
- Commit explicit paths (never `troodon-valley/`), push `main`, and verify CI is green.
- Comment root cause + fix commit SHA on each resolved issue and close via `gh.cmd issue close <num> -R privatekalish-create/command-center --comment "..."`.
- Use single-quoted PowerShell strings for `--comment` so embedded quotes/ampersands don't break parsing.
