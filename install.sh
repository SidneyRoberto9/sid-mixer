#!/usr/bin/env bash
# Installs sid-mixer for the current user. No root needed. Safe to run again: it replaces
# what an earlier run installed. Undo with ./uninstall.sh.
set -euo pipefail

UUID="sid-mixer@sidneyroberto9.github.io"
APP_ID="io.github.sidneyroberto9.SidMixer"
UNIT="sid-mixerd.service"

DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
APP_DIR="$DATA_HOME/sid-mixer"
EXT_DIR="$DATA_HOME/gnome-shell/extensions/$UUID"
DESKTOP_FILE="$DATA_HOME/applications/$APP_ID.desktop"
ICON_FILE="$DATA_HOME/icons/hicolor/scalable/apps/$APP_ID.svg"
UNIT_FILE="$CONFIG_HOME/systemd/user/$UNIT"

cd "$(dirname "${BASH_SOURCE[0]}")"

say() { printf '==> %s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

# ---- dependencies -----------------------------------------------------------------------------

problems=()
problem() { problems+=("$1"); }
need() {
  if ! command -v "$1" >/dev/null 2>&1; then
    problem "'$1' not found. $2"
  fi
}

PW_HINT="Install the PipeWire tools (package pipewire-bin on Debian/Ubuntu/Zorin, pipewire-utils on Fedora)."

need gnome-shell "Install GNOME Shell 46 or newer."
need gjs "Install GJS (package gjs)."
need pw-dump "$PW_HINT"
need pw-loopback "$PW_HINT"
need pw-link "$PW_HINT"
need pw-cli "$PW_HINT"
need pw-metadata "$PW_HINT"
need pw-play "$PW_HINT"
need wpctl "Install WirePlumber (package wireplumber)."
need gst-inspect-1.0 "Install the GStreamer tools (package gstreamer1.0-tools on Debian/Ubuntu/Zorin, gstreamer1 on Fedora)."
need systemctl "sid-mixer runs as a systemd user service."

shell_major=""
if command -v gnome-shell >/dev/null 2>&1; then
  shell_major=$(gnome-shell --version 2>/dev/null | sed -n 's/^GNOME Shell \([0-9][0-9]*\).*/\1/p' || true)
  if [[ -z $shell_major ]]; then
    problem "Could not read the GNOME Shell version from 'gnome-shell --version'."
  elif ((shell_major < 46)); then
    problem "GNOME Shell $shell_major found, but 46 or newer is required."
  fi
fi

if command -v gst-inspect-1.0 >/dev/null 2>&1; then
  if ! gst-inspect-1.0 pipewiresrc >/dev/null 2>&1; then
    problem "GStreamer element 'pipewiresrc' not found. Install gstreamer1.0-pipewire (Debian/Ubuntu/Zorin) or pipewire-gstreamer (Fedora)."
  fi
  if ! gst-inspect-1.0 level >/dev/null 2>&1; then
    problem "GStreamer element 'level' not found. Install gstreamer1.0-plugins-good (Debian/Ubuntu/Zorin) or gstreamer1-plugins-good (Fedora)."
  fi
fi

if command -v systemctl >/dev/null 2>&1 && ! systemctl --user show-environment >/dev/null 2>&1; then
  problem "Cannot reach the systemd user manager ('systemctl --user' fails). Run this script from a terminal inside your desktop session."
fi

if ((${#problems[@]} > 0)); then
  printf 'error: sid-mixer cannot be installed yet:\n' >&2
  printf '  - %s\n' "${problems[@]}" >&2
  exit 1
fi

fonts=""
if command -v fc-list >/dev/null 2>&1; then
  fonts=$(fc-list : family 2>/dev/null || true)
fi
if ! grep -qi 'JetBrains Mono' <<<"$fonts"; then
  warn "JetBrains Mono font not found. The UI falls back to the system monospace font. Install fonts-jetbrains-mono (Debian/Ubuntu/Zorin) or jetbrains-mono-fonts (Fedora)."
fi

# ---- build ------------------------------------------------------------------------------------

# A checkout (src/ present) is always rebuilt, so a stale dist/ from an older version is never installed.
# A release tarball ships dist/ without src/ and is used as it is.
if [[ -d src ]]; then
  if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    die "The sources have to be built, but node/npm are not installed. Install Node.js 20 or newer (https://nodejs.org), or use a release tarball, which already contains dist/."
  fi
  node_major=$(node -p 'process.versions.node.split(".")[0]')
  if ((node_major < 20)); then
    die "Node.js $node_major found, but 20 or newer is required to build. Install a newer Node.js, or use a release tarball, which already contains dist/."
  fi
  if [[ ! -d node_modules ]]; then
    say "Installing the build dependencies (npm ci)"
    npm ci
  fi
  say "Building (npm run build)"
  npm run build
elif [[ -d dist ]]; then
  say "Using the prebuilt dist/"
else
  die "Neither src/ nor dist/ found. Run this script from a checkout or a release tarball of sid-mixer."
fi

for f in src/daemon/main.js src/app/main.js src/extension/extension.js src/extension/metadata.json \
  src/extension/stylesheet.css shared \
  "data/$UNIT" "data/$APP_ID.desktop" "data/icons/$APP_ID.svg"; do
  if [[ ! -e dist/$f ]]; then
    die "dist/$f is missing, so dist/ is incomplete. Delete dist/ and run ./install.sh again to rebuild it."
  fi
done

if [[ -n $shell_major ]] && ! grep -q "\"$shell_major\"" dist/src/extension/metadata.json; then
  warn "The extension does not list GNOME Shell $shell_major in its metadata.json, so GNOME Shell may refuse to load it."
fi

# ---- install ----------------------------------------------------------------------------------

say "Installing the daemon and app to $APP_DIR"
rm -rf "$APP_DIR"
mkdir -p "$APP_DIR"
cp -r dist/src dist/shared dist/data "$APP_DIR/"

say "Installing the GNOME Shell extension to $EXT_DIR"
extension_was_installed=0
if [[ -d $EXT_DIR ]]; then
  extension_was_installed=1
fi
rm -rf "$EXT_DIR"
mkdir -p "$EXT_DIR"
# Only what GNOME Shell loads: no .d.ts or other build output, and not devShot.js (the screenshot hook is dev-only).
(
  cd dist/src/extension
  for f in *.js; do
    if [[ $f != devShot.js ]]; then
      cp -- "$f" "$EXT_DIR/"
    fi
  done
  cp -- metadata.json stylesheet.css "$EXT_DIR/"
)

say "Installing the launcher and icon"
mkdir -p "$(dirname "$DESKTOP_FILE")"
# .desktop Exec does not expand %h or ~, so the absolute install path is written in here.
while IFS= read -r line || [[ -n $line ]]; do
  printf '%s\n' "${line//@SID_MIXER_DIR@/"$APP_DIR"}"
done <"dist/data/$APP_ID.desktop" >"$DESKTOP_FILE"
install -Dm644 "dist/data/icons/$APP_ID.svg" "$ICON_FILE"

say "Installing and starting $UNIT"
gjs_path=$(command -v gjs)
# The unit gets absolute paths: systemd does not search PATH or expand XDG_DATA_HOME. A literal % is %% in a unit.
first_install=0
if [[ ! -e $UNIT_FILE ]]; then
  first_install=1
fi
mkdir -p "$(dirname "$UNIT_FILE")"
while IFS= read -r line || [[ -n $line ]]; do
  line=${line//@GJS@/"${gjs_path//%/%%}"}
  printf '%s\n' "${line//@SID_MIXER_DIR@/"${APP_DIR//%/%%}"}"
done <"dist/data/$UNIT" >"$UNIT_FILE"
chmod 644 "$UNIT_FILE"
was_active=0
if systemctl --user is-active --quiet "$UNIT"; then
  was_active=1
fi
systemctl --user daemon-reload
# Autostart is only switched on the first time: someone who turned it off keeps it off across re-installs.
if ((first_install)); then
  systemctl --user enable --now "$UNIT"
elif ((was_active)); then
  systemctl --user restart "$UNIT"
else
  systemctl --user start "$UNIT"
fi
if ! systemctl --user is-active --quiet "$UNIT"; then
  warn "$UNIT is not running. See: journalctl --user -u sid-mixerd -n 100"
fi

say "Enabling the GNOME Shell extension"
extension_info=""
if command -v gnome-extensions >/dev/null 2>&1 && gnome-extensions enable "$UUID" 2>/dev/null; then
  extension_info=$(LC_ALL=C gnome-extensions info "$UUID" 2>/dev/null || true)
fi
if grep -qE 'State:[[:space:]]+(ACTIVE|ENABLED)' <<<"$extension_info"; then
  say "Extension is active"
  if ((extension_was_installed)); then
    warn "The extension was already installed: GNOME Shell keeps running its old code. Log out and back in (Wayland) to load the new one."
  fi
else
  warn "GNOME Shell has not loaded the extension yet. On Wayland, log out and back in once, then run: gnome-extensions enable $UUID"
fi

say "Done. Open sid-mixer from the app grid, or click its icon in the top bar."
