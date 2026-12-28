# SignPath Foundation Code-Signing Setup Guide

**Command Center** is pre-configured to sign Windows release binaries for free using [SignPath Foundation](https://signpath.org/open-source) inside GitHub Actions ([`.github/workflows/release-win.yml`](../.github/workflows/release-win.yml)).

---

## 1. Prerequisites Before Applying

1. **Make the GitHub repository public:** SignPath Foundation only grants free certificates to publicly accessible open-source repositories.
2. **Confirm Apache-2.0 license:** Root [`LICENSE`](../LICENSE) is already included and declared in all `package.json` files.
3. **Confirm required docs are pushed to `main`:**
   - [`CODE_SIGNING_POLICY.md`](../CODE_SIGNING_POLICY.md)
   - [`README.md`](../README.md) (with the SignPath Foundation credit)
   - [`SECURITY.md`](../SECURITY.md)
   - [`.github/workflows/release-win.yml`](../.github/workflows/release-win.yml)
4. **Publish at least one unsigned release on GitHub** (if requested during review — the workflow automatically uploads draft unsigned releases when SignPath secrets aren't set yet).
5. **Recommended GitHub hygiene:** Enable branch protection / rulesets on `main` (require status checks / signed commits if desired) and resolve or triage Dependabot alerts.

---

## 2. Apply to SignPath Foundation

1. Go to <https://signpath.org/open-source> and submit the application for **`privatekalish-create/command-center`**.
2. Provide links to:
   - Repository: `https://github.com/privatekalish-create/command-center`
   - Code Signing Policy: `https://github.com/privatekalish-create/command-center/blob/main/CODE_SIGNING_POLICY.md`
   - License: `https://github.com/privatekalish-create/command-center/blob/main/LICENSE`
3. Wait for approval from the SignPath Foundation team (they will create your organization on `signpath.io` and link your GitHub repository).

---

## 3. Configure SignPath Dashboard

Inside your SignPath organization:

1. **Project:** Create a project with slug **`command-center`** (or set GitHub repository variable `SIGNPATH_PROJECT_SLUG`).
2. **Signing Policy:** Create a policy with slug **`release-signing`** linked to the **SignPath Foundation** certificate, with yourself listed as an **Approver** (manual approval recommended).
3. **Trusted Build System:** Connect **GitHub Actions** for `privatekalish-create/command-center`, install/authorize the **SignPath GitHub App** on the repository (required for `@v3`), and allow `.github/workflows/release-win.yml`.
4. **Artifact Configuration:** Create an artifact configuration with slug **`windows-zip-pe`** (GitHub Actions `actions/upload-artifact@v4` wraps uploaded files in a `.zip` archive). Use this XML:

```xml
<?xml version="1.0" encoding="utf-8"?>
<artifact-configuration xmlns="http://signpath.io/artifact-configuration/v1">
  <zip-file>
    <pe-file path="*.exe" />
  </zip-file>
</artifact-configuration>
```

> **Tip:** Both Stage 1 (`Command Center.exe`) and Stage 2 (`Command Center-Setup-*.exe` and `Command Center-*-portable.exe`) are uploaded as `.zip` GitHub Actions artifacts containing root-level `.exe` files, so a single `windows-zip-pe` configuration signs both stages cleanly.

5. **API Token:** Create a SignPath CI user/API token scoped to submit signing requests for `command-center` / `release-signing`.

---

## 4. Configure GitHub Repository Secrets & Variables

In GitHub: **Settings → Secrets and variables → Actions**

### Required Secrets
| Name | Value |
| --- | --- |
| `SIGNPATH_API_TOKEN` | API token created in SignPath |
| `SIGNPATH_ORGANIZATION_ID` | Organization UUID from SignPath (**Settings → Organization** — accepted as either a Secret or a Variable) |

### Optional Variables (defaults shown)
| Name | Default |
| --- | --- |
| `SIGNPATH_PROJECT_SLUG` | `command-center` |
| `SIGNPATH_SIGNING_POLICY_SLUG` | `release-signing` |
| `SIGNPATH_ARTIFACT_CONFIG_SLUG` | `windows-zip-pe` |

---

## 5. Cut Your First Signed Release

```powershell
# Update version + CHANGELOG.md, commit, and push a release tag
git tag v0.18.1
git push origin main
git push origin v0.18.1
```

1. GitHub Actions runs **Release Windows (SignPath)** on `windows-latest`:
   - Runs `typecheck`, `verify:updater`, and `verify:settings`.
   - Builds `win-unpacked/Command Center.exe` with `CC_PUBLIC_RELEASE=1` (no local paths).
   - **Stage 1b:** Submits `Command Center.exe` to SignPath → approve in SignPath dashboard → verifies `Status == Valid`.
   - **Stage 2:** Packages the signed `win-unpacked/` into NSIS Setup + Portable `.exe`.
   - **Stage 2b:** Submits both `.exe` installers to SignPath → approve in SignPath dashboard → verifies `Status == Valid` on both.
   - **Stage 3:** Recomputes `SHA256SUMS.txt` and `latest-build.json` from the final signed binaries.
   - **Stage 4:** Records GitHub Build Provenance Attestations.
   - **Stage 5:** Publishes the GitHub Release with release notes, binaries, `SHA256SUMS.txt`, and `latest-build.json`.
2. *(Before SignPath secrets are added, pushing a tag or dispatching the workflow manually builds unsigned binaries and saves a **draft** GitHub Release with a clear unsigned notice.)*

---

## 6. Windows SmartScreen Reputation Note

Even with a valid SignPath Foundation Authenticode signature, Windows SmartScreen builds download reputation per file/certificate over time. New releases may briefly show an informational prompt until enough users install and run them — a valid signature + GitHub attestations significantly accelerates reputation compared to unsigned installers.
