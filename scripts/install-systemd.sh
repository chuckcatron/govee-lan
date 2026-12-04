#!/usr/bin/env bash
#
# Linux (a Raspberry Pi, say): keep the schedule and the web page running under
# systemd, as user services that start at boot. Run as the user who ran
# "govee scan", from a shell whose `node` is the one to use:
#
#   ./scripts/install-systemd.sh             schedule, and the page on http://127.0.0.1:4200
#   ./scripts/install-systemd.sh --phone     also phones on the same Wi-Fi
#   ./scripts/install-systemd.sh --uninstall stop both and remove them
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CLI="$REPO_ROOT/bin/govee.mjs"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
PORT=4200
UNITS=(govee-lan-enforce.timer govee-lan-enforce.service govee-lan-ui.service)

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "This installer is for Linux. On a Mac, use install-launchd.sh and install-launchd-ui.sh." >&2
  exit 1
fi
if [[ "$(id -u)" == "0" ]]; then
  echo "Run this as your own user, not root: the lights and schedule are saved under your home folder." >&2
  exit 1
fi
if ! command -v systemctl >/dev/null || ! systemctl --user show-environment >/dev/null 2>&1; then
  echo "systemd's user services aren't available here. Run 'govee enforce' every 5 minutes from cron instead." >&2
  exit 1
fi

PHONE=""
case "${1:-}" in
  --uninstall)
    systemctl --user disable --now govee-lan-enforce.timer govee-lan-ui.service 2>/dev/null || true
    for unit in "${UNITS[@]}"; do rm -f "$UNIT_DIR/$unit"; done
    systemctl --user daemon-reload
    echo "Removed the schedule and the web page. Your devices and schedule in ~/.config/govee-lan are untouched."
    exit 0
    ;;
  --phone) PHONE=" --phone" ;;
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
# The real binary, not a version manager's per-shell link.
NODE_BIN="$("$NODE_ON_PATH" -p process.execPath)"

# One pass by hand first: it proves the schedule exists and the lights answer.
echo "Checking the schedule and the lights (nothing is changed)..."
if ! "$NODE_BIN" "$CLI" enforce --dry-run; then
  echo "Fix the problem above, then run this again." >&2
  exit 1
fi

systemctl --user stop govee-lan-ui.service 2>/dev/null || true
if curl -s -m 3 -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null; then
  echo "Something already answers on port $PORT. Stop it (a 'govee ui' in another terminal?) and run this again." >&2
  exit 1
fi

mkdir -p "$UNIT_DIR"

cat > "$UNIT_DIR/govee-lan-enforce.service" <<EOF
[Unit]
Description=govee-lan: one check of the lights' schedule
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
WorkingDirectory=$REPO_ROOT
ExecStart="$NODE_BIN" "$CLI" enforce
EOF

cat > "$UNIT_DIR/govee-lan-enforce.timer" <<EOF
[Unit]
Description=govee-lan: check the lights' schedule every 5 minutes

[Timer]
OnBootSec=1min
OnUnitActiveSec=5min
AccuracySec=30s

[Install]
WantedBy=timers.target
EOF

cat > "$UNIT_DIR/govee-lan-ui.service" <<EOF
[Unit]
Description=govee-lan: the lights web page
Wants=network-online.target
After=network-online.target

[Service]
WorkingDirectory=$REPO_ROOT
ExecStart="$NODE_BIN" "$CLI" ui --port $PORT$PHONE
Restart=on-failure
RestartSec=30

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now govee-lan-enforce.timer
systemctl --user enable govee-lan-ui.service
systemctl --user restart govee-lan-ui.service

# Without lingering, user services stop at logout and don't start at boot.
if [[ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)" != "yes" ]]; then
  if ! loginctl enable-linger "$USER" 2>/dev/null; then
    echo
    echo "One more step, so this keeps running after you log out and starts at boot:"
    echo "  sudo loginctl enable-linger $USER"
  fi
fi

echo "Installed under $NODE_BIN ($("$NODE_BIN" -v)). Waiting for the page to answer..."
for _ in $(seq 1 30); do
  if curl -s -m 3 -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null; then
    echo "It is up: http://127.0.0.1:$PORT"
    if [[ -n "$PHONE" ]]; then
      echo
      "$NODE_BIN" "$CLI" ui link --port "$PORT" || echo "Run 'govee ui link' for the phone link once this computer is on the network."
    fi
    echo
    echo "Schedule:   govee schedule"
    echo "Logs:       journalctl --user -u govee-lan-enforce -u govee-lan-ui -f"
    echo "Uninstall:  ./scripts/install-systemd.sh --uninstall"
    exit 0
  fi
  sleep 1
done
echo "The page has not answered after 30 seconds:" >&2
journalctl --user -u govee-lan-ui -n 20 --no-pager >&2 || true
exit 1
