!macro customInstall
  ; Best-effort: install official Google Antigravity CLI (agy) if not yet present.
  ; Non-fatal and hidden so offline installs never block or fail setup.
  IfFileExists "$LOCALAPPDATA\agy\bin\agy.exe" +2 0
    nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-Expression (Invoke-WebRequest -Uri https://antigravity.google/cli/install.ps1 -UseBasicParsing -TimeoutSec 25).Content } catch {}"'

  ; Best-effort: write tuned %USERPROFILE%\.wslconfig if missing so WSL2/Podman is capped cleanly.
  IfFileExists "$PROFILE\.wslconfig" skip_wslconfig 0
    FileOpen $0 "$PROFILE\.wslconfig" w
    IfErrors skip_wslconfig
    FileWrite $0 "[wsl2]$\r$\n"
    FileWrite $0 "memory=8GB$\r$\n"
    FileWrite $0 "processors=4$\r$\n"
    FileWrite $0 "autoMemoryReclaim=gradual$\r$\n"
    FileWrite $0 "sparseVhd=true$\r$\n"
    FileClose $0
  skip_wslconfig:
!macroend
