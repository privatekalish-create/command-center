# Command Center — Optional Windows 11 Container Engine Setup (Podman + .wslconfig)
# Optional helper for Tier 2 Local OCI / Isolated Linux Desktop environments.
# Command Center works out of the box using Tier 1 (Built-in Sandbox) with ZERO container engine installed.
# No Docker Desktop license or commercial seat is required.

$ErrorActionPreference = 'Continue'
Write-Host "=== Command Center Optional Tier 2 Setup (Podman — Apache 2.0) ===" -ForegroundColor Cyan

# 1. Write tuned %USERPROFILE%\.wslconfig if not already present
$wslConfigPath = Join-Path $env:USERPROFILE ".wslconfig"
if (-not (Test-Path $wslConfigPath)) {
  @"
[wsl2]
memory=8GB
processors=4
autoMemoryReclaim=gradual
sparseVhd=true
"@ | Set-Content -Path $wslConfigPath -Encoding UTF8
  Write-Host "[OK] Created $wslConfigPath" -ForegroundColor Green
} else {
  Write-Host "[SKIP] $wslConfigPath already exists" -ForegroundColor DarkGray
}

# 2. Install/enable WSL2 if missing (used by Podman Machine on Windows)
$wslNeedsReboot = $false
$wslStatus = & wsl.exe --status 2>&1
if ($LASTEXITCODE -ne 0) {
  Write-Host "[STEP] Installing Windows Subsystem for Linux (WSL2)..." -ForegroundColor Yellow
  & wsl.exe --install --no-distribution
  if ($LASTEXITCODE -eq 0) {
    $wslNeedsReboot = $true
    Write-Host "[OK] WSL2 installed (a reboot may be required to finalize virtualization)." -ForegroundColor Green
  } else {
    Write-Host "[WARN] wsl --install exited with code $LASTEXITCODE" -ForegroundColor Red
  }
} else {
  Write-Host "[SKIP] WSL2 is already installed." -ForegroundColor DarkGray
}

# 3. Install Podman CLI (Apache 2.0, open-source, no commercial seat required) via winget if missing
$podmanCmd = Get-Command podman -ErrorAction SilentlyContinue
if (-not $podmanCmd) {
  Write-Host "[STEP] Installing Podman (RedHat.Podman) via winget..." -ForegroundColor Yellow
  & winget.exe install --id RedHat.Podman -e --accept-package-agreements --accept-source-agreements
  if ($LASTEXITCODE -eq 0) {
    Write-Host "[OK] Podman installed." -ForegroundColor Green
  } else {
    Write-Host "[WARN] winget Podman install exited with code $LASTEXITCODE" -ForegroundColor Red
  }
} else {
  Write-Host "[SKIP] Podman is already installed ($($podmanCmd.Source))." -ForegroundColor DarkGray
}

if ($wslNeedsReboot) {
  Write-Host ""
  Write-Host "ACTION REQUIRED: Reboot Windows once to finish enabling WSL2, then run 'podman machine init && podman machine start'." -ForegroundColor Cyan
} else {
  Write-Host ""
  Write-Host "Next steps (optional): run 'podman machine init' (first time only) and 'podman machine start' to enable Tier 2 isolated desktops." -ForegroundColor Cyan
}

Write-Host ""
Write-Host "Setup complete. Press Enter to close this window."
Read-Host | Out-Null
