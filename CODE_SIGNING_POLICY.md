# Code Signing Policy

Free code signing for **Command Center** Windows releases is provided by [SignPath.io](https://signpath.io/), with a certificate issued by the [SignPath Foundation](https://signpath.org/).

This document defines the scope, build provenance, team roles, privacy guarantees, and verification procedures required for signed releases of **Command Center**.

---

## 1. Scope

Only official Windows release binaries built by this repository's automated GitHub Actions release workflow are submitted for code signing:

- **Signed:**
  - `Command Center.exe` (packed Electron application binary inside `win-unpacked/`)
  - `Command Center-Setup-<version>.exe` (Windows NSIS installer)
  - `Command Center-<version>-portable.exe` (Windows standalone portable executable)
- **Excluded:**
  - Local developer builds
  - Pull request / branch test builds
  - Unreleased artifacts built outside GitHub Actions
  - Third-party optional runtimes or tools users choose to install separately (for example, provider CLIs or Podman)

---

## 2. Build Provenance & Integrity

- All signed binaries are built exclusively from tagged commits (`v*.*.*`) on the canonical GitHub repository (`privatekalish-create/command-center`) using GitHub-hosted `windows-latest` runners executing [`.github/workflows/release-win.yml`](./.github/workflows/release-win.yml).
- No local developer binaries are ever uploaded or submitted to SignPath for signing.
- Every release generates and attaches:
  - **`SHA256SUMS.txt`** computed from the final signed executables.
  - **`latest-build.json`** release metadata matching the final signed installer SHA-256.
  - **GitHub Build Provenance Attestations** (`actions/attest-build-provenance@v2`) linking every signed `.exe` back to its exact workflow run and commit SHA.
- Public release builds strip developer machine paths (`defaultFeedPath` is empty in CI/public builds) and do not execute hidden remote bootstrap scripts during installation.

---

## 3. Team Roles & Approval Process

| Role | GitHub Account(s) | Responsibilities |
| --- | --- | --- |
| **Author / Maintainer** | `@privatekalish-create` | Maintains source code, tags releases, oversees security fixes |
| **Reviewer** | `@privatekalish-create` (plus designated open-source reviewers as added) | Reviews changes prior to tagging release commits |
| **Approver** | `@privatekalish-create` | Approves release signing requests in the SignPath dashboard |

All release signing requests are submitted through the authenticated SignPath GitHub Actions connector (`signpath/github-action-submit-signing-request@v2`). Production release signing requires manual approval in the SignPath dashboard before a signature is applied.

---

## 4. Privacy & Software Conduct

- **License:** Distributed under the OSI-approved [Apache License 2.0](./LICENSE).
- **Zero Telemetry:** Command Center runs strictly locally (`127.0.0.1:4040` by default), stores data in your local SQLite database and AES-256-GCM encrypted Vault, and contains no hidden telemetry, ads, or potentially unwanted programs (PUPs).
- **Explicit Opt-In Feedback:** Bug reports and feature requests are only sent when explicitly initiated by the user or an agent under the user's configured policy.
- **No Unofficial Scraping:** Provider integrations use official APIs and CLIs only.

---

## 5. How Users Can Verify a Download

Run the following commands in PowerShell after downloading a release from GitHub Releases:

### Verify Authenticode Signature
```powershell
Get-AuthenticodeSignature "Command Center-Setup-<version>.exe" | Format-List Status, SignerCertificate, TimeStamperCertificate
```
Confirm `Status` is `Valid` and the signer is **SignPath Foundation**.

### Verify SHA-256 Checksum
```powershell
Get-FileHash "Command Center-Setup-<version>.exe" -Algorithm SHA256
Get-Content SHA256SUMS.txt
```
Confirm the hash matches `SHA256SUMS.txt` byte for byte.

### Verify GitHub Build Provenance Attestation
```powershell
gh attestation verify "Command Center-Setup-<version>.exe" --repo privatekalish-create/command-center
```

---

## 6. Security Reporting

To report a security vulnerability or suspected misuse of a signed binary, follow the private reporting process in [SECURITY.md](./SECURITY.md).
