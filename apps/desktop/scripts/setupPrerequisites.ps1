# Command Center — Optional Windows 11 Container Engine Setup (Podman + WSL2 + Machine Init/Start)
# Optional helper for Tier 2 Local OCI / Isolated Linux Desktop environments.
# Command Center works out of the box using Tier 1 (Built-in Sandbox) with ZERO container engine installed.
# No commercial container runtime license or seat is required.

$ErrorActionPreference = 'Continue'
Write-Host "=== Command Center Optional Tier 2 Setup (Podman — Apache 2.0) ===" -ForegroundColor Cyan

function Resolve-PodmanExe {
  $cmd = Get-Command podman -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) { return $cmd.Source }
  $candidates = @(
    'C:\Program Files\RedHat\Podman\podman.exe',
    (Join-Path $env:LOCALAPPDATA 'Programs\RedHat\Podman\podman.exe')
  )
  foreach ($c in $candidates) {
    if ($c -and (Test-Path $c)) { return $c }
  }
  return $null
}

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
$podmanExe = Resolve-PodmanExe
if (-not $podmanExe) {
  Write-Host "[STEP] Installing Podman (RedHat.Podman) via winget..." -ForegroundColor Yellow
  & winget.exe install --id RedHat.Podman -e --accept-package-agreements --accept-source-agreements
  if ($LASTEXITCODE -eq 0) {
    Write-Host "[OK] Podman installed." -ForegroundColor Green
  } else {
    Write-Host "[WARN] winget Podman install exited with code $LASTEXITCODE" -ForegroundColor Red
  }
  $podmanExe = Resolve-PodmanExe
} else {
  Write-Host "[SKIP] Podman is already installed ($podmanExe)." -ForegroundColor DarkGray
}

# 4. Initialize and start the default Podman machine automatically when WSL2 does not need a reboot
if ($wslNeedsReboot) {
  Write-Host ""
  Write-Host "ACTION REQUIRED: Reboot Windows once to finish enabling WSL2, then run 'podman machine init; podman machine start' (or re-run this installer)." -ForegroundColor Cyan
} elseif ($podmanExe) {
  Write-Host "[STEP] Checking Podman machine status..." -ForegroundColor Yellow
  $machines = @(& $podmanExe machine list --format "{{.Name}}" 2>$null | Where-Object { $_ -and $_.Trim() })
  if ($machines.Count -eq 0) {
    Write-Host "[STEP] Initializing default Podman machine (first-time setup)..." -ForegroundColor Yellow
    & $podmanExe machine init
    if ($LASTEXITCODE -eq 0) {
      Write-Host "[OK] Podman machine initialized." -ForegroundColor Green
    } else {
      Write-Host "[WARN] 'podman machine init' exited with code $LASTEXITCODE" -ForegroundColor Red
    }
  } else {
    Write-Host "[SKIP] Podman machine already initialized ($($machines -join ', '))." -ForegroundColor DarkGray
  }

  $running = (& $podmanExe machine list --format "{{.Running}}" 2>$null) -join ' '
  if ($running -notmatch 'true') {
    Write-Host "[STEP] Starting Podman machine..." -ForegroundColor Yellow
    & $podmanExe machine start
    if ($LASTEXITCODE -eq 0) {
      Write-Host "[OK] Podman machine is initialized and running. Return to Command Center and click Recheck." -ForegroundColor Green
    } else {
      Write-Host "[WARN] 'podman machine start' exited with code $LASTEXITCODE" -ForegroundColor Red
    }
  } else {
    Write-Host "[OK] Podman machine is initialized and running. Return to Command Center and click Recheck." -ForegroundColor Green
  }
} else {
  Write-Host ""
  Write-Host "[WARN] Podman executable was not detected after install. Open a new terminal and run 'podman machine init; podman machine start'." -ForegroundColor Yellow
}

Write-Host ""
Write-Host "Setup complete. Press Enter to close this window."
Read-Host | Out-Null
