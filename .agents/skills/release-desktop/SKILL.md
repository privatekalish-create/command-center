---
name: release-desktop
description: >-
  Use this skill when bumping version, building, silently installing locally,
  or cutting a public signed Windows desktop release of Command Center.
---

# Desktop Release & Local Install Runbook

## 1. Version Bump (For Tagged Releases Only)
1. Run `npm.cmd run version:bump <X.Y.Z>` (updates all workspace `package.json`, `packages/shared/src/changelog.ts`, and `README.md`).
2. Add a `## [X.Y.Z]` section to `CHANGELOG.md`.

## 2. Verification Gates
```powershell
npm.cmd run typecheck; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm.cmd run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm.cmd run verify:updater; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm.cmd run verify:settings; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm.cmd run verify:mobile-pairing; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm.cmd run verify:wave3; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm.cmd run verify:wave5-bugs; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm.cmd run verify:wave5-features; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

## 3. Local Build & Silent Install
```powershell
npm.cmd run desktop:build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node apps/desktop/scripts/updateInstalled.mjs --launch; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```
Confirm:
- `updateInstalled.mjs` reports matching `app.asar` SHA-256 between `release\win-unpacked` and `C:\Users\User\AppData\Local\Programs\Command Center`.
- `Invoke-RestMethod http://127.0.0.1:4040/api/health` returns `ok: true`.
- **Job-object note:** Automated shell commands may terminate detached child processes launched inside the task when the command exits. If the installed app should stay running afterward, launch it with:
  `explorer.exe "C:\Users\User\AppData\Local\Programs\Command Center\Command Center.exe"`

## 4. Public GitHub Release (SignPath Foundation)
Only when the user asks to push/publish:
1. Commit explicit paths, create annotated tag `v<X.Y.Z>`, and push `main` + tag.
2. Monitor `.github/workflows/release-win.yml` via `gh.cmd run list` / `gh.cmd run watch`.
3. When SignPath secrets are configured, approve the two SignPath prompts (Stage 1b `Command Center.exe`, Stage 2b Setup + Portable `.exe`). See `docs/SIGNPATH-SETUP.md`.
4. Confirm published release includes `Command Center-Setup-<X.Y.Z>.exe`, `Command Center-<X.Y.Z>-portable.exe`, `SHA256SUMS.txt`, `latest-build.json`, and build provenance attestations.
5. Sync `v<X.Y.Z>` builds and the latest CI Android APK to the `Command Center` Google Drive folder (`1tRrxqMlCKYZqKhOzZeG31pZFNPsE1Yt7`) via `scripts/driveSyncHelper.mjs`, replacing the previous APK in place so only the latest APK stays on Drive.
