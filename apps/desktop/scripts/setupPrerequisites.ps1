# Command Center — Windows 11 Prerequisites Setup (WSL2 + Docker Desktop + .wslconfig)
# Run elevated (UAC) from Global Settings > Environments -> "1-Click Install WSL2 & Docker".

$ErrorActionPreference = 'Continue'
Write-Host "=== Command Center Environment Setup ===" -ForegroundColor Cyan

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

# 2. Install/enable WSL2 if missing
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

# 3. Install Docker Desktop via winget if missing
$dockerExe = "C:\Program Files\Docker\Docker\Docker Desktop.exe"
if (-not (Test-Path $dockerExe)) {
  Write-Host "[STEP] Installing Docker Desktop via winget..." -ForegroundColor Yellow
  & winget.exe install --id Docker.DockerDesktop -e --accept-package-agreements --accept-source-agreements
  if ($LASTEXITCODE -eq 0) {
    Write-Host "[OK] Docker Desktop installed." -ForegroundColor Green
  } else {
    Write-Host "[WARN] winget Docker Desktop install exited with code $LASTEXITCODE" -ForegroundColor Red
  }
} else {
  Write-Host "[SKIP] Docker Desktop is already installed." -ForegroundColor DarkGray
}

# 4. Launch Docker Desktop if installed and reboot not strictly required
if ((Test-Path $dockerExe) -and -not $wslNeedsReboot) {
  Write-Host "[STEP] Starting Docker Desktop..." -ForegroundColor Yellow
  Start-Process -FilePath $dockerExe
} elseif ($wslNeedsReboot) {
  Write-Host ""
  Write-Host "ACTION REQUIRED: Please reboot Windows once to finish enabling WSL2, then open Command Center and Docker Desktop will auto-build the base desktop image." -ForegroundColor Cyan
}

Write-Host ""
Write-Host "Setup complete. Press Enter to close this window."
Read-Host | Out-Null
