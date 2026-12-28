# Command Center Mobile (Android)

Capacitor 7 Android client (`com.commandcenter.mobile`, v0.18.0) wrapping the Command Center web app with native foldable/hinge awareness, Android Keystore-backed host storage, CameraX + ML Kit QR pairing scanner, and a private-LAN cleartext network guard.

## Prerequisites

- **Node.js** `>= 22.5.0` and `npm`
- **JDK 21** (recommended) or **JDK 17** — e.g. Eclipse Temurin or Android Studio bundled JBR (`JAVA_HOME` set)
  > Note: If your host only has JDK 25 installed, install JDK 21 (Temurin 21 LTS) and point `JAVA_HOME` to it when running Gradle, as AGP 8.7.x / Kotlin Gradle Plugin target JDK 17–21.
- **Android SDK** with:
  - Platform `android-35` (Android 15)
  - Build Tools `35.0.0` (or latest 35.x)
  - Platform Tools (`adb`)
- Environment variables:
  ```powershell
  $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
  $env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
  $env:JAVA_HOME = "C:\Program Files\Eclipse Adoptium\jdk-21.0.x-hotspot"
  ```
  Alternatively, create `apps/mobile/android/local.properties`:
  ```properties
  sdk.dir=C:\\Users\\<you>\\AppData\\Local\\Android\\Sdk
  ```

## Generating Icons & Splash Assets

Launcher adaptive icons and obsidian (`#090a0d`) splash screens are generated from `apps/desktop/assets/icon.png`:

```powershell
node apps/mobile/scripts/generateAndroidAssets.mjs
```

## Build & Sync Commands

From the repository root:

```powershell
# Build apps/web and sync web bundle + Capacitor plugins into apps/mobile/android
npm run mobile:sync

# Build debug APK (syncs web bundle first)
npm run mobile:apk:debug
# Output: apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk

# Build release APK (unsigned unless signingConfigs are configured)
npm run mobile:apk:release
# Output: apps/mobile/android/app/build/outputs/apk/release/app-release-unsigned.apk
```

You can also open `apps/mobile/android` directly in **Android Studio** to run on an emulator (including Pixel Fold / resizable foldable emulators), inspect Logcat, or configure a release signing keystore.

## Installing & Sideloading

### Via `adb`
```powershell
adb devices
adb install -r apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

### Direct Sideloading
1. Copy `app-debug.apk` to the device (USB, Drive, LocalSend, etc.).
2. Open the APK on Android and allow "Install unknown apps" for your file manager/browser if prompted.
3. Launch **Command Center**.

## Network Security & Cleartext Guard

Android `network_security_config.xml` does not support IPv4 CIDR ranges in `<domain-config>`. Because Command Center connects to self-hosted daemons on private LANs (e.g. `http://192.168.1.50:3001`, `http://10.0.0.12:3001`, `http://100.64.x.x:3001`), cleartext HTTP is allowed at the XML layer and strictly enforced in Kotlin by **`PrivateLanCleartextGuard.kt`**:

- **WebView guard**: `MainActivity` installs a custom `BridgeWebViewClient` whose `shouldInterceptRequest` blocks (returns HTTP `403`) any `http://` request targeting a host outside:
  - `10.0.0.0/8`
  - `172.16.0.0/12`
  - `192.168.0.0/16`
  - `100.64.0.0/10` (Tailscale / CGNAT)
  - `127.0.0.0/8`, `localhost`, `::1`, `*.local`
- **URL validation**: `SecureHostStorePlugin.validateHostUrl` rejects public `http://` URLs before saving; public hosts must use `https://`.

## On-Device QA Checklist

- [ ] **QR Pairing**: On desktop Settings -> Remote Access, generate a QR code; scan it with the Android app's **Scan Host QR Code** button (verify torch toggle, close button, haptic pulse on detection).
- [ ] **Manual Pairing**: Test connecting with host URL + 6-character manual code, and verify live latency/host name probe before entering workspace.
- [ ] **Deep Link**: Open `commandcenter://pair?v=1&data=...` from another app/browser and verify `MainActivity` forwards the pairing payload to the web layer.
- [ ] **Keystore Persistence**: Force-close and reopen the app; confirm paired host profiles and device tokens persist in `EncryptedSharedPreferences` and are not readable in plaintext SharedPreferences.
- [ ] **Network Failover**: Switch between Wi-Fi (LAN IP) and 5G/Tailscale (`https://*.ts.net`); verify automatic host probing and SSE/WebSocket reconnection.
- [ ] **Foldable Postures** (foldable device or emulator):
  - Compact outer screen (`< 600dp`): single-column view with safe-area bottom nav and roster drawer.
  - Unfolded flat/book (`>= 600dp`): dual-pane layout split cleanly around `--fold-hinge-x` / `--fold-hinge-width`.
  - Tabletop / flex mode (`HALF_OPENED`, horizontal fold): content above `--fold-hinge-y`, controls below `--fold-hinge-y + --fold-hinge-height`.
- [ ] **Camera & Photo Upload**: Capture photo via composer Camera button (verify runtime permission grant and denial handling), test EXIF orientation and "Save to Agent Workspace".
- [ ] **Revocation**: Revoke the mobile device from desktop Settings -> Paired Devices; confirm REST and WebSocket immediately reject requests (401) while desktop and other paired devices continue working.
