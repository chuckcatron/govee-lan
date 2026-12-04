#!/usr/bin/env bash
#
# Keep the lights web UI running under launchd: it starts at login and again if
# it stops. macOS only. Run from a shell whose `node` is the one to use:
#
#   ./scripts/install-launchd-ui.sh             Mac only, http://127.0.0.1:4200
#   ./scripts/install-launchd-ui.sh --phone     also phones on the same Wi-Fi
#   ./scripts/install-launchd-ui.sh --uninstall stop it and remove it
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CLI="$REPO_ROOT/bin/govee.mjs"
LABEL="com.govee-lan.ui"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG_DIR="$HOME/Library/Logs/govee-lan"
PORT=4200

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "This installer is for macOS." >&2
  exit 1
fi
DOMAIN="gui/$(id -u)"

is_loaded() { launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; }

unload() {
  is_loaded || return 0
  launchctl bootout "$DOMAIN/$LABEL" || true
  for _ in $(seq 1 30); do
    is_loaded || return 0
    sleep 1
  done
  echo "launchd still has $LABEL loaded after 30 seconds." >&2
  exit 1
}

PHONE_ARG=""
case "${1:-}" in
  --uninstall)
    unload
    rm -f "$PLIST"
    echo "Removed $LABEL."
    exit 0
    ;;
  --phone) PHONE_ARG="<string>--phone</string>" ;;
  "") ;;
  *)
    echo "Unknown option: $1 (use --phone or --uninstall)" >&2
    exit 1
    ;;
esac

NODE_ON_PATH="$(command -v node || true)"
if [[ -z "$NODE_ON_PATH" ]]; then
  echo "node not found on PATH." >&2
  exit 1
fi
# The real binary, not a version manager's per-shell link (fnm, for one, puts
# node behind a link that disappears with the shell, so launchd would lose it).
NODE_BIN="$("$NODE_ON_PATH" -p process.execPath)"

unload
if curl -s -m 3 -o /dev/null "http://127.0.0.1:$PORT/"; then
  echo "Something already answers on port $PORT. Stop it (a 'govee ui' in another terminal?) and run this again." >&2
  exit 1
fi

mkdir -p "$(dirname "$PLIST")" "$LOG_DIR"
: > "$LOG_DIR/ui.error.log"

cat > "$PLIST" <<PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>

  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$CLI</string>
    <string>ui</string>
    <string>--port</string>
    <string>$PORT</string>
    $PHONE_ARG
  </array>

  <key>WorkingDirectory</key>
  <string>$REPO_ROOT</string>

  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>30</integer>

  <key>StandardOutPath</key>
  <string>$LOG_DIR/ui.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/ui.error.log</string>
</dict>
</plist>
PLIST_EOF

launchctl bootstrap "$DOMAIN" "$PLIST"
echo "Started $LABEL under $NODE_BIN ($("$NODE_BIN" -v)). Waiting for it to answer..."
for _ in $(seq 1 30); do
  if curl -s -m 3 -o /dev/null "http://127.0.0.1:$PORT/"; then
    echo "It is up: http://127.0.0.1:$PORT"
    if [[ -n "$PHONE_ARG" ]]; then
      echo
      "$NODE_BIN" "$CLI" ui link --port "$PORT"
      echo
      echo "If the phone can't connect: System Settings, Network, Firewall must allow node."
    fi
    echo
    echo "Log:        tail -f $LOG_DIR/ui.log $LOG_DIR/ui.error.log"
    echo "Uninstall:  ./scripts/install-launchd-ui.sh --uninstall"
    exit 0
  fi
  sleep 1
done
echo "It has not answered after 30 seconds:" >&2
tail -n 20 "$LOG_DIR/ui.error.log" >&2
exit 1
