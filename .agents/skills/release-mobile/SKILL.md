---
name: release-mobile
description: >-
  Use this skill when syncing Capacitor Android assets, updating Kotlin plugins
  or foldable UI, triggering CI app-debug.apk builds, or troubleshooting phone
  pairing over LAN Wi-Fi and Tailscale.
---

# Android Companion & Pairing Runbook

## 1. Sync & Verify
```powershell
npm.cmd run mobile:sync; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm.cmd run verify:mobile-pairing; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```
- Check `git diff --stat apps/mobile/android/app/capacitor.build.gradle apps/mobile/android/capacitor.settings.gradle` after `cap sync android`; restore CRLF-only no-op diffs before committing.

## 2. Mobile Security & UX Invariants
- **`PrivateLanCleartextGuard.kt`:** Blocks public `http://`; permits plain `http://` only for RFC1918 LAN, Tailscale `100.64.0.0/10`, loopback, and `*.local`.
- **Cold-launch deep links:** `MainActivity.kt` buffers `commandcenter://pair` URIs in `AtomicReference<String?>`; `FoldableBridgePlugin.consumePendingDeepLink()` returns and clears them; `App.tsx` consumes on mount and dedupes with `appUrlOpen` / `commandcenter:pair`.
- **Foldable dual-pane (`760×840`, `medium`):** Pass `docked={true}` to `IntelDrawer` inside `FoldableWorkspaceShell` so there is no fixed overlay, backdrop, or overlap over the Chat pane.
- **QR payload capacity:** `apps/web/src/lib/qrEncoder.ts` supports versions 1–20 (666B ECC-M). Filter virtual adapters (`vEthernet`, WSL, Hyper-V, Docker, Podman, Loopback) in `POST /api/auth/pairing-sessions`.

## 3. CI Debug APK Build
- Pushing changes under `apps/mobile/**`, `apps/web/**`, or `packages/shared/**` to `main` triggers `.github/workflows/android-apk.yml`.
- Download artifact **`command-center-android-debug-apk`** (`app-debug.apk`, retained 30 days) from the completed GitHub Actions run.

### Google Drive APK Sync (Single Latest APK Policy)
- Always keep **only the newest Command Center APK** in the `Command Center` Google Drive folder (`1tRrxqMlCKYZqKhOzZeG31pZFNPsE1Yt7`), updated in place so old APKs never accumulate:
  1. Download `command-center-android-debug-apk` via `gh.cmd run download <run-id> ...`, remove older `release\Command Center-*-android*.apk`, and save to `release\Command Center-<X.Y.Z>-android-debug.apk`.
  2. Run `node scripts/driveSyncHelper.mjs stage`. For `androidApk`: first run uses `gdrive mutate upload ... --parent 1tRrxqMlCKYZqKhOzZeG31pZFNPsE1Yt7 --mime-type application/vnd.android.package-archive`; every subsequent version uses `gdrive mutate update <fileId> <apk> --mime-type application/vnd.android.package-archive` + `gdrive mutate rename <fileId> "Command Center-<X.Y.Z>-android-debug.apk"`.
  3. Trash any stray older Command Center `.apk` (`app-debug.apk` or older `Command Center-*-android*.apk`) on Drive (`gdrive mutate trash <id>`); never touch unrelated APKs and never run `empty-trash`.
  4. Run `node scripts/driveSyncHelper.mjs commit ... --record androidApk=<fileId>`, update `SYNC_MANIFEST.json` (`1r5DWRD9NRSeZiLIz2GyRdwOc1jjlx2Cu`), then `node scripts/driveSyncHelper.mjs clean`.

## 4. Live Phone Pairing Checklist (Windows Host)
1. **Daemon bind:** Confirm `Get-NetTCPConnection -LocalPort 4040 -State Listen` shows **`0.0.0.0`** (with `remoteAuthEnabled: true`). Check `%APPDATA%\@command-center\desktop\data\config.json` (never print `bearerToken`).
2. **Tailscale HTTPS (works on 5G + Tailscale without firewall rules):**
   ```powershell
   tailscale serve status
   # If unconfigured:
   tailscale serve --bg http://127.0.0.1:4040
   Invoke-RestMethod https://<your-dns>.ts.net/api/health
   ```
3. **Direct LAN Wi-Fi (`http://192.168.x.x:4040`):** Allow TCP port `4040` on Private networks in Windows Defender Firewall (if Ethernet is set to `Public`, either switch it to `Private` or prefer Tailscale HTTPS Serve).
