#!/usr/bin/env bash
# Removes everything install.sh installed. Your settings in ~/.config/whismur are kept
# unless you pass --purge.
set -euo pipefail

UUID="whismur@sidneyroberto9.github.io"
APP_ID="io.github.sidneyroberto9.Whismur"
UNIT="whismurd.service"

DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
CONFIG_DIR="$CONFIG_HOME/whismur"

say() { printf '==> %s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }

purge=0
for arg in "$@"; do
  case "$arg" in
    --purge) purge=1 ;;
    -h | --help)
      printf 'Usage: ./uninstall.sh [--purge]\n  --purge  also delete %s (routes, buses, aliases)\n' "$CONFIG_DIR"
      exit 0
      ;;
    *)
      printf 'error: unknown option: %s\n' "$arg" >&2
      exit 2
      ;;
  esac
done

# Stop the daemon first: on SIGTERM it puts the previous default output and mic back.
say "Stopping $UNIT"
if ! systemctl --user disable --now "$UNIT"; then
  warn "Could not stop $UNIT (not installed, or no systemd user session). Continuing."
fi

say "Disabling the GNOME Shell extension"
if ! gnome-extensions disable "$UUID" 2>/dev/null; then
  warn "Could not disable the extension (GNOME Shell may not know it). Continuing."
fi

say "Removing installed files"
rm -rf "$DATA_HOME/whismur" "$DATA_HOME/gnome-shell/extensions/$UUID"
rm -f "$DATA_HOME/applications/$APP_ID.desktop" \
  "$DATA_HOME/icons/hicolor/scalable/apps/$APP_ID.svg" \
  "$CONFIG_HOME/systemd/user/$UNIT"
systemctl --user daemon-reload || warn "systemctl --user daemon-reload failed."

if ((purge)); then
  say "Deleting $CONFIG_DIR"
  rm -rf "$CONFIG_DIR"
elif [[ -d $CONFIG_DIR ]]; then
  say "Kept $CONFIG_DIR (run ./uninstall.sh --purge to delete it)"
fi

say "Done. If the extension icon is still in the top bar, log out and back in once."
