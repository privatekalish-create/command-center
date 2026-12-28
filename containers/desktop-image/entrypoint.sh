#!/bin/bash
set -euo pipefail

export HOME="${HOME:-/home/agent}"
export DISPLAY="${DISPLAY:-:1}"
SCREEN_W="${SCREEN_WIDTH:-1280}"
SCREEN_H="${SCREEN_HEIGHT:-800}"
VNC_PORT="${VNC_PORT:-6901}"
CDP_PORT="${CDP_PORT:-9222}"
INTERNAL_CDP_PORT=9223

mkdir -p "$HOME/Desktop" "$HOME/Documents" "$HOME/Downloads" "$HOME/.config/openbox" "$HOME/.config/tint2" "$HOME/.config/chromium-profile" "$HOME/.vnc"

# Ensure existing persistent desktop-home folders upgrade stale/broken tint2 configs cleanly.
if [[ -f /etc/xdg/tint2/tint2rc ]]; then
  if [[ ! -f "$HOME/.config/tint2/tint2rc" ]]; then
    cp /etc/xdg/tint2/tint2rc "$HOME/.config/tint2/tint2rc"
  elif ! grep -q "cc-desktop-tint2rc-v2" "$HOME/.config/tint2/tint2rc" \
    && grep -qE "iceweasel\.desktop|tint2conf\.desktop|firefox\.desktop|google-chrome\.desktop|Minimal neutral tint2 panel configuration for Command Center" "$HOME/.config/tint2/tint2rc"; then
    echo "[cc-desktop] Upgrading stale tint2rc to cc-desktop-tint2rc-v2..."
    cp /etc/xdg/tint2/tint2rc "$HOME/.config/tint2/tint2rc"
  fi
fi

# Ensure persistent desktop-home folders default plain text/code to mousepad (not LibreOffice).
if [[ -f /etc/xdg/mimeapps.list ]]; then
  if [[ ! -f "$HOME/.config/mimeapps.list" ]] || ! grep -q "cc-desktop-mimeapps-v1" "$HOME/.config/mimeapps.list"; then
    cp /etc/xdg/mimeapps.list "$HOME/.config/mimeapps.list"
  fi
fi

# Clear stale LibreOffice locks & Document Recovery entries left by prior container stops.
rm -f "$HOME/.config/libreoffice/4/.lock" \
      "$HOME/Desktop"/".~lock."*# \
      "$HOME/Documents"/".~lock."*# \
      "$HOME/Downloads"/".~lock."*# 2>/dev/null || true
rm -rf "$HOME/.config/libreoffice/4/user/backup/"* 2>/dev/null || true
LO_REG="$HOME/.config/libreoffice/4/user/registrymodifications.xcu"
if [[ -f "$LO_REG" ]] && command -v python3 >/dev/null 2>&1; then
  python3 - "$LO_REG" <<'PY' 2>/dev/null || true
import re, sys
p = sys.argv[1]
try:
    with open(p, "r", encoding="utf-8", errors="ignore") as f:
        text = f.read()
    cleaned = re.sub(r'<item[^>]*oor:path="/org\.openoffice\.Office\.Recovery/RecoveryList"[^>]*>.*?</item>', '', text, flags=re.S)
    cleaned = re.sub(r'<item[^>]*oor:path="/org\.openoffice\.Office\.Recovery/RecoveryInfo"[^>]*>.*?</item>', '', cleaned, flags=re.S)
    if cleaned != text:
        with open(p, "w", encoding="utf-8") as f:
            f.write(cleaned)
except Exception:
    pass
PY
fi

SHUTTING_DOWN=0
CHROME_SUP_PID=""
SOCAT_PID=""
OB_PID=""
WS_PID=""
VNC_PID=""
DBUS_SESSION_BUS_PID=""

cleanup() {
  local exit_code="${1:-0}"
  if [[ "$SHUTTING_DOWN" == "1" ]]; then
    return
  fi
  SHUTTING_DOWN=1
  echo "[cc-desktop] Shutting down (exit=${exit_code}) — flushing Chromium profile..."
  if [[ -n "$CHROME_SUP_PID" ]] && kill -0 "$CHROME_SUP_PID" 2>/dev/null; then
    kill -TERM "$CHROME_SUP_PID" 2>/dev/null || true
    pkill -TERM -P "$CHROME_SUP_PID" 2>/dev/null || true
    for _ in $(seq 1 25); do
      kill -0 "$CHROME_SUP_PID" 2>/dev/null || break
      sleep 0.2
    done
  fi
  if [[ -n "$SOCAT_PID" ]]; then kill -TERM "$SOCAT_PID" 2>/dev/null || true; fi
  if [[ -n "$OB_PID" ]]; then kill -TERM "$OB_PID" 2>/dev/null || true; fi
  if [[ -n "$WS_PID" ]]; then kill -TERM "$WS_PID" 2>/dev/null || true; fi
  if [[ -n "$VNC_PID" ]]; then kill -TERM "$VNC_PID" 2>/dev/null || true; fi
  if [[ -n "$DBUS_SESSION_BUS_PID" ]]; then kill -TERM "$DBUS_SESSION_BUS_PID" 2>/dev/null || true; fi
  exit "$exit_code"
}
trap 'cleanup 0' SIGTERM SIGINT

# Clean stale locks left by hard kills
rm -f "/tmp/.X1-lock" "/tmp/.X11-unix/X1" "$HOME/.config/chromium-profile/SingletonLock"

# Start display server (KasmVNC preferred; TigerVNC + websockify fallback)
if command -v vncserver >/dev/null 2>&1 && vncserver -help 2>&1 | grep -qi "kasm"; then
  echo "[cc-desktop] Starting KasmVNC on ${DISPLAY} (${SCREEN_W}x${SCREEN_H}) port ${VNC_PORT}"
  cat > "$HOME/.vnc/kasmvnc.yaml" <<EOF
network:
  protocol: http
  interface: 0.0.0.0
  websocket_port: ${VNC_PORT}
  ssl:
    require_ssl: false
  use_ipv4: true
desktop:
  resolution:
    width: ${SCREEN_W}
    height: ${SCREEN_H}
security:
  brute_force_protection:
    blacklist_threshold: 0
EOF
  Xvnc "$DISPLAY" -geometry "${SCREEN_W}x${SCREEN_H}" -depth 24 -httpd /usr/share/kasmvnc/www -websocketPort "$VNC_PORT" -interface 0.0.0.0 -DisableBasicAuth 1 -rfbauth /dev/null &
  VNC_PID=$!
else
  echo "[cc-desktop] Starting TigerVNC + websockify fallback on ${DISPLAY} (${SCREEN_W}x${SCREEN_H}) port ${VNC_PORT}"
  Xtigervnc "$DISPLAY" -geometry "${SCREEN_W}x${SCREEN_H}" -depth 24 -rfbport 5901 -SecurityTypes None -localhost yes &
  VNC_PID=$!
  websockify --web=/usr/share/novnc/ "0.0.0.0:${VNC_PORT}" 127.0.0.1:5901 &
  WS_PID=$!
fi

# Wait briefly for X display
for _ in $(seq 1 30); do
  xdpyinfo -display "$DISPLAY" >/dev/null 2>&1 && break
  sleep 0.2
done

# Start a clean container-scoped D-Bus session bus so Chromium/Openbox do not log D-Bus address errors.
if command -v dbus-launch >/dev/null 2>&1; then
  eval "$(dbus-launch --sh-syntax)" 2>/dev/null || true
fi

# Start Openbox window manager + panel
openbox-session &
OB_PID=$!

reset_chromium_crash_state() {
  local prefs="$HOME/.config/chromium-profile/Default/Preferences"
  if [[ -f "$prefs" ]] && command -v python3 >/dev/null 2>&1; then
    python3 - "$prefs" <<'PY' 2>/dev/null || true
import json, sys
p = sys.argv[1]
try:
    with open(p, "r", encoding="utf-8") as f:
        data = json.load(f)
    prof = data.setdefault("profile", {})
    changed = False
    if prof.get("exit_type") != "Normal":
        prof["exit_type"] = "Normal"
        changed = True
    if prof.get("exited_cleanly") is not True:
        prof["exited_cleanly"] = True
        changed = True
    if changed:
        with open(p, "w", encoding="utf-8") as f:
            json.dump(data, f)
except Exception:
    pass
PY
  fi
}

# Supervise Chromium separately so a browser crash restarts with backoff
# and NEVER tears down the entire desktop session or masks exit codes.
run_chromium_loop() {
  local attempts=0
  local max_attempts=5
  local backoff=1
  local sup_stopping=0
  local child_pid=""

  trap 'sup_stopping=1; if [[ -n "$child_pid" ]] && kill -0 "$child_pid" 2>/dev/null; then kill -TERM "$child_pid" 2>/dev/null || true; fi' SIGTERM SIGINT

  while true; do
    if [[ "$sup_stopping" == "1" ]]; then
      break
    fi
    rm -f "$HOME/.config/chromium-profile/SingletonLock" \
          "$HOME/.config/chromium-profile/SingletonSocket" \
          "$HOME/.config/chromium-profile/SingletonCookie"
    reset_chromium_crash_state
    echo "[cc-desktop] Starting Chromium (CDP internal=${INTERNAL_CDP_PORT}, attempt=$((attempts + 1))/${max_attempts})..."
    # --no-sandbox is required under OCI CapDrop=ALL + no-new-privileges:true;
    # the hardened container itself is the outer security sandbox.
    # --test-type suppresses the unsupported-flag infobar without adding --disable-setuid-sandbox.
    /usr/bin/chromium \
      --no-sandbox \
      --test-type \
      --hide-crash-restore-bubble \
      --disable-gpu \
      --disable-software-rasterizer \
      --password-store=basic \
      --disable-component-update \
      --disable-features=MediaRouter,WebBluetooth \
      --user-data-dir="$HOME/.config/chromium-profile" \
      --remote-debugging-port="$INTERNAL_CDP_PORT" \
      --remote-allow-origins=* \
      --no-first-run \
      --no-default-browser-check \
      --disable-dev-shm-usage \
      --window-size="${SCREEN_W},${SCREEN_H}" \
      "about:blank" &
    child_pid=$!
    set +e
    wait "$child_pid"
    local rc=$?
    set -e
    if [[ "$sup_stopping" == "1" ]]; then
      if kill -0 "$child_pid" 2>/dev/null; then
        for _ in $(seq 1 20); do
          kill -0 "$child_pid" 2>/dev/null || break
          sleep 0.2
        done
      fi
      child_pid=""
      break
    fi
    child_pid=""
    attempts=$((attempts + 1))
    echo "[cc-desktop] WARN: Chromium exited with code ${rc} (attempt ${attempts}/${max_attempts})."
    if [[ "$attempts" -ge "$max_attempts" ]]; then
      echo "[cc-desktop] ERROR: Chromium crashed ${max_attempts} times; stopping auto-restart (desktop remains up)."
      break
    fi
    sleep "$backoff"
    backoff=$((backoff * 2))
  done
}
run_chromium_loop &
CHROME_SUP_PID=$!

# Expose CDP strictly on container eth0 (host OCI runtime binds 127.0.0.1:<ephemeral>:9222 only!)
socat "TCP-LISTEN:${CDP_PORT},bind=0.0.0.0,fork,reuseaddr" "TCP:127.0.0.1:${INTERNAL_CDP_PORT}" &
SOCAT_PID=$!

echo "[cc-desktop] Ready (DISPLAY=${DISPLAY}, VNC=${VNC_PORT}, CDP=${CDP_PORT})"
set +e
wait "$VNC_PID"
VNC_EXIT=$?
set -e
echo "[cc-desktop] ERROR: Display server exited with code ${VNC_EXIT}"
cleanup "${VNC_EXIT:-1}"
