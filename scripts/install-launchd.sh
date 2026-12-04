#!/usr/bin/env bash
#
# Run "govee enforce" every 5 minutes under launchd, so the schedule is kept
# by this Mac instead of the Govee app. macOS only. Run from a shell whose
# `node` is the one to use:
#
#   ./scripts/install-launchd.sh               install (or reinstall) and start it
#   ./scripts/install-launchd.sh --uninstall   stop it and remove it
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CLI="$REPO_ROOT/bin/govee.mjs"
LABEL="com.govee-lan.enforce"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG_DIR="$HOME/Library/Logs/govee-lan"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "This installer is for macOS. On Linux, run 'govee enforce' from a systemd timer." >&2
  exit 1
fi
DOMAIN="gui/$(id -u)"

is_loaded() { launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; }

# Bootstrapping straight after a bootout can fail with a misleading
# "Input/output error", so wait until launchd has let go.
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

if [[ "${1:-}" == "--uninstall" ]]; then
  unload
  rm -f "$PLIST"
  echo "Removed $LABEL. Your devices and schedule in ~/.config/govee-lan are untouched."
  exit 0
elif [[ -n "${1:-}" ]]; then
  echo "Unknown option: $1 (the only option is --uninstall)" >&2
  exit 1
fi

NODE_ON_PATH="$(command -v node || true)"
if [[ -z "$NODE_ON_PATH" ]]; then
  echo "node not found on PATH." >&2
  exit 1
fi
# The real binary, not a version manager's per-shell link (fnm, for one, puts
# node behind a link that disappears with the shell, so launchd would lose it).
NODE_BIN="$("$NODE_ON_PATH" -p process.execPath)"

# One pass by hand first: it proves the schedule exists and the lights answer,
# and on macOS 15+ it is when the Local Network prompt appears for Terminal.
echo "Checking the schedule and the lights (nothing is changed)..."
if ! "$NODE_BIN" "$CLI" enforce --dry-run; then
  echo "Fix the problem above, then run this again." >&2
  exit 1
fi

unload
mkdir -p "$(dirname "$PLIST")" "$LOG_DIR"
: > "$LOG_DIR/enforce.error.log"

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
    <string>enforce</string>
  </array>

  <key>WorkingDirectory</key>
  <string>$REPO_ROOT</string>

  <!-- Every 5 minutes, and once at login. A pass missed while the Mac slept
       runs on wake. -->
  <key>StartInterval</key>
  <integer>300</integer>
  <key>RunAtLoad</key>
  <true/>

  <key>StandardOutPath</key>
  <string>$LOG_DIR/enforce.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/enforce.error.log</string>
</dict>
</plist>
PLIST_EOF

launchctl bootstrap "$DOMAIN" "$PLIST"
echo "Installed $LABEL under $NODE_BIN ($("$NODE_BIN" -v)). Waiting for its first pass..."

for _ in $(seq 1 20); do
  if [[ -s "$LOG_DIR/enforce.error.log" ]]; then
    break
  fi
  if "$NODE_BIN" "$CLI" schedule --json | "$NODE_BIN" -e '
    let s = ""; process.stdin.on("data", (c) => (s += c)).on("end", () => {
      const run = JSON.parse(s)?.lastRun;
      process.exit(run && Date.now() - Date.parse(run.at) < 60_000 ? 0 : 1);
    });'; then
    break
  fi
  sleep 2
done

echo
"$NODE_BIN" "$CLI" schedule
if [[ -s "$LOG_DIR/enforce.error.log" ]]; then
  echo
  echo "The background run failed:" >&2
  tail -n 5 "$LOG_DIR/enforce.error.log" >&2
  if grep -qE "EHOSTUNREACH|No route to host|No devices" "$LOG_DIR/enforce.error.log"; then
    echo >&2
    echo "macOS may be blocking node from the local network. Open System Settings," >&2
    echo "Privacy & Security, Local Network, switch on node, then run this again." >&2
  fi
  exit 1
fi
echo
echo "Log:        tail -f $LOG_DIR/enforce.log"
echo "Uninstall:  ./scripts/install-launchd.sh --uninstall"
