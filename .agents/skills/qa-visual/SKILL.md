---
name: qa-visual
description: >-
  Use this skill when visually verifying Command Center desktop or foldable/mobile
  UI changes with headless Playwright screenshots against an isolated temp daemon.
---

# Visual QA Runbook (Playwright)

## Rules
- **Never** touch the repo's real `data/` directory or include real keys/emails/PII.
- **Never** write scratch scripts inside the repo workspace; place them under `<Artifact Directory Path>/scratch/`.
- Inspect **every** captured PNG with `read_file` before reporting pass.

## Standard Capture Setup
1. Create a disposable `CC_DATA_DIR`:
   ```ts
   const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-qa-'));
   ```
   Clean it up in `finally` wrapped in `try/catch` (Windows SQLite WAL handle timing).
2. Boot the daemon in-process against the built `apps/web/dist`:
   ```ts
   const handle = await createDaemonApp({
     dataDir: tempDir,
     host: '127.0.0.1',
     port: 0,
     serveWeb: true,
     logger: false,
     healthCheckIntervalMs: 0,
     autoConnectMcp: false,
     startScheduler: false,
   });
   ```
3. Launch `playwright-core` with local Chrome (`C:\Program Files\Google\Chrome\Application\chrome.exe`) or Edge fallback (`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`).
4. Capture target viewports:
   - **Desktop:** `1440×900`, `deviceScaleFactor: 1`
   - **Unfolded foldable (`medium`):** `760×840`, `deviceScaleFactor: 1` (verify `IntelDrawer` docks flush with no backdrop/overlay dimming the left Chat pane).
5. Assert zero console errors and zero page errors, move mouse away from buttons before final screenshots to avoid clipped hover tooltips, and check for zero clipped text, blank skeletons, or auth walls.

## Swarm Timeline Screenshots
When running inside a `/swarm`, save screenshots under your own `<appData>/brain/<worker-conversation-id>/` folder and flag each on its own line in your board post:
```
Screenshot: <absolute path> | what changed, at most 10 words
```
