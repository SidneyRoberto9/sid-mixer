#!/usr/bin/env bash
# Screenshot the extension popover in a HEADLESS, fully isolated GNOME Shell (host `sid`, GNOME 46).
#
#   bash tests/integration/ext-shot.sh <state-fixture.json> <out.png>
#
# Run from the repo root on a machine that has gnome-shell 46, gjs and dbus-run-session, after `npm run build`.
# Nothing of the real session is touched: private session bus (dbus-run-session), keyfile gsettings backend and
# XDG_DATA_HOME/XDG_CONFIG_HOME/XDG_CACHE_HOME under ./xdg, its own Wayland socket, and the fake daemon instead of
# sid-mixerd. The extension's SID_MIXER_SCREENSHOT hook (src/extension/devShot.ts, imported dynamically and only when that
# variable is set) opens the popover and saves the PNG. devShot.js is not in the installed extension or the pack zip, so
# this script copies the whole of dist/src/extension, devShot.js included.
set -euo pipefail

FIXTURE=${1:?usage: ext-shot.sh <state-fixture.json> <out.png>}
OUT=${2:?usage: ext-shot.sh <state-fixture.json> <out.png>}
case "$FIXTURE" in /*) ;; *) FIXTURE=$(pwd)/$FIXTURE ;; esac
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
UUID=sid-mixer@sidneyroberto9.github.io
LOG=${SHELL_LOG:-/tmp/ext-shot-shell.log}
SIZE=${SHELL_SIZE:-1280x800}

rm -rf "$ROOT/xdg" "$OUT" "$LOG"
mkdir -p "$ROOT/xdg/data/gnome-shell/extensions/$UUID" "$ROOT/xdg/config" "$ROOT/xdg/cache"
cp -r "$ROOT"/dist/src/extension/. "$ROOT/xdg/data/gnome-shell/extensions/$UUID/"
# Optional: BODY_MAX_HEIGHT=900 lifts the 440 px scroll limit (only in this throw-away copy) to see every row at once.
if [ -n "${BODY_MAX_HEIGHT:-}" ]; then
  sed -i "s/max-height: 440px/max-height: ${BODY_MAX_HEIGHT}px/" "$ROOT/xdg/data/gnome-shell/extensions/$UUID/stylesheet.css"
fi

export XDG_DATA_HOME=$ROOT/xdg/data XDG_CONFIG_HOME=$ROOT/xdg/config XDG_CACHE_HOME=$ROOT/xdg/cache
export XDG_RUNTIME_DIR=/run/user/$(id -u) XDG_SESSION_TYPE=wayland GSETTINGS_BACKEND=keyfile
export SID_MIXER_SCREENSHOT=$OUT FIXTURE LOG SIZE UUID ROOT

dbus-run-session -- bash -c '
  gsettings set org.gnome.shell enabled-extensions "[\"$UUID\"]"
  gsettings set org.gnome.shell disable-user-extensions false
  gjs -m "$ROOT/dist/tests/fake-daemon.js" "$FIXTURE" >/dev/null 2>&1 &
  DAEMON=$!
  timeout 40 gnome-shell --headless --wayland --no-x11 --wayland-display=sid-mixer-dev-ext --virtual-monitor "$SIZE" 2>"$LOG" &
  SHELL_PID=$!
  for _ in $(seq 100); do
    grep -q "devShot: saved\|devShot: failed" "$LOG" 2>/dev/null && break
    sleep 0.3
  done
  sleep 1
  kill "$SHELL_PID" "$DAEMON" 2>/dev/null || true
  wait 2>/dev/null || true
'

[ -s "$OUT" ] && echo "saved $OUT" || { echo "no screenshot; see $LOG" >&2; exit 1; }
