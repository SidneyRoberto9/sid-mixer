#!/usr/bin/env bash
# A private PipeWire + WirePlumber + pipewire-pulse for integration tests (tests/integration/smoke.sh), so nothing in a
# test run can reach the desktop's real audio session.
#
#   eval "$(bash tests/integration/private-pipewire.sh start [--sinks N] [--sources M] [--dir DIR])"
#   ... run the tests with the exported environment ...
#   bash tests/integration/private-pipewire.sh stop            # uses $SID_PRIVATE_PIPEWIRE, or pass the directory
#
# `start` prints `export` lines on stdout (everything else goes to stderr), e.g.
#   export SID_PRIVATE_PIPEWIRE=/tmp/sid-mixer-private.AbC123 PIPEWIRE_RUNTIME_DIR=... PULSE_SERVER=unix:.../native ...
# Smoke test example (private-sink-1 is the default output, so use another sink for the bus device):
#   SMOKE_SINK=private-sink-2 SMOKE_CONFIG=$SID_PRIVATE_PIPEWIRE/smoke-config bash tests/integration/smoke.sh
#
# What it sets up (all under one temp directory; N=3 sinks and M=1 sources unless told otherwise):
#   - a private session bus, and PIPEWIRE_RUNTIME_DIR / XDG_RUNTIME_DIR / XDG_CONFIG_HOME / XDG_STATE_HOME pointing into
#     the temp directory: the desktop's PipeWire, WirePlumber state (default sink, volumes), pulse socket, session bus
#     and systemd user manager are out of reach of every process that runs with the printed environment;
#   - PipeWire with null sinks private-sink-1..N (Audio/Sink) and silent stereo microphones private-source-1..M
#     (Audio/Source: a pw-loopback each, with its input left unconnected, because a null-audio-sink source only exposes
#     one port) and nothing else: WirePlumber runs with its ALSA, V4L2, libcamera and Bluetooth monitors disabled, so no
#     hardware is opened. private-sink-1 and private-source-1 are the default output and input (highest priority.session)
#     and are stored as the configured defaults, as on a desktop where they were chosen once;
#   - pipewire-pulse listening on $PIPEWIRE_RUNTIME_DIR/pulse/native (PULSE_SERVER is exported), for pactl and GNOME-like
#     clients.
# `stop` signals only the processes `start` recorded (and only while their environment or command line still names this
# directory), then removes the directory. It never pkills by name.
set -euo pipefail

usage() {
  sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//' >&2
  exit 2
}

need() { command -v "$1" >/dev/null 2>&1 || { echo "private-pipewire: missing $1" >&2; exit 1; }; }

# ---------- stop ----------

stop() {
  local dir=${1:-${SID_PRIVATE_PIPEWIRE:-}}
  [ -n "$dir" ] && [ -f "$dir/pids" ] || { echo "private-pipewire: nothing to stop (give the directory)" >&2; exit 1; }
  dir=$(realpath -e -- "$dir")
  local pid i
  # Newest first: the microphones, pipewire-pulse, WirePlumber, PipeWire, the bus.
  for pid in $(tac "$dir/pids"); do
    kill -0 "$pid" 2>/dev/null || continue
    # PID reuse guard: the process must still belong to this directory.
    if tr '\0' '\n' <"/proc/$pid/environ" 2>/dev/null | grep -qxF "PIPEWIRE_RUNTIME_DIR=$dir/run" ||
      tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null | grep -qF -- "$dir"; then
      kill -TERM "$pid" 2>/dev/null || true
      for i in $(seq 1 30); do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.1
      done
      kill -KILL "$pid" 2>/dev/null || true
    fi
  done
  rm -rf -- "$dir"
  echo "private-pipewire: stopped, removed $dir" >&2
}

# ---------- start ----------

null_sinks() { # null_sinks <count>: PipeWire config fragment
  local i
  for i in $(seq 1 "$1"); do
    cat <<EOF
  { factory = adapter
    args = {
      factory.name = support.null-audio-sink
      node.name = private-sink-$i
      node.description = "Private sink $i"
      media.class = Audio/Sink
      audio.position = [ FL FR ]
      priority.session = $((1000 - i))
      priority.driver = $((1000 - i))
    }
  }
EOF
  done
}

start() {
  local sinks=3 sources=1 dir="" i
  while [ $# -gt 0 ]; do
    case $1 in
      --sinks) sinks=$2; shift 2 ;;
      --sources) sources=$2; shift 2 ;;
      --dir) dir=$2; shift 2 ;;
      *) usage ;;
    esac
  done
  case $sinks$sources in *[!0-9]* | "") usage ;; esac
  [ "$sinks" -ge 1 ] || usage
  for tool in pipewire wireplumber pipewire-pulse pw-loopback pw-cli dbus-daemon wpctl pactl; do need "$tool"; done

  if [ -z "$dir" ]; then dir=$(mktemp -d /tmp/sid-mixer-private.XXXXXX); else mkdir -p "$dir"; fi
  dir=$(realpath -e -- "$dir")
  [ ! -e "$dir/pids" ] || { echo "private-pipewire: $dir is already running" >&2; exit 1; }
  mkdir -p "$dir/run" "$dir/xdg" "$dir/config/pipewire/pipewire.conf.d" "$dir/config/wireplumber/main.lua.d" \
    "$dir/config/wireplumber/bluetooth.lua.d" "$dir/state" "$dir/data" "$dir/cache"
  chmod 700 "$dir" "$dir/run" "$dir/xdg"
  : >"$dir/pids"

  # WirePlumber loads its monitors from 90-enable-all.lua: a same-named file in the user config replaces it.
  cat >"$dir/config/wireplumber/main.lua.d/90-enable-all.lua" <<'EOF'
load_module("metadata")
default_access.enable()
device_defaults.enable()
stream_defaults.enable()
load_script("intended-roles.lua")
load_script("suspend-node.lua")
load_script("sm-objects.lua")
EOF
  : >"$dir/config/wireplumber/bluetooth.lua.d/90-enable-all.lua"

  {
    echo "context.objects = ["
    null_sinks "$sinks"
    echo "]"
  } >"$dir/config/pipewire/pipewire.conf.d/10-private-null.conf"

  # Everything below runs with this environment, and so does whatever the caller runs after `eval`.
  local -a envv=(
    "PIPEWIRE_RUNTIME_DIR=$dir/run" "PIPEWIRE_REMOTE=pipewire-0" "PULSE_RUNTIME_PATH=$dir/run/pulse"
    "XDG_RUNTIME_DIR=$dir/xdg" "XDG_CONFIG_HOME=$dir/config" "XDG_STATE_HOME=$dir/state" "XDG_DATA_HOME=$dir/data"
    "XDG_CACHE_HOME=$dir/cache" "DBUS_SESSION_BUS_ADDRESS=unix:path=$dir/xdg/bus"
  )
  # Whatever the caller exported for another PipeWire or PulseAudio (say, from a previous `start`) must not leak in.
  local -a clean=(env -u PULSE_SERVER -u PULSE_SINK -u PULSE_SOURCE -u PULSE_COOKIE -u PIPEWIRE_DEBUG -u PIPEWIRE_LOG
    -u PIPEWIRE_CONFIG_DIR -u PIPEWIRE_MODULE_DIR -u WIREPLUMBER_CONFIG_DIR "${envv[@]}")
  spawn() { # spawn <log name> <command...>: own session, recorded for `stop`
    local log=$1
    shift
    "${clean[@]}" setsid "$@" >"$dir/$log.log" 2>&1 &
    echo $! >>"$dir/pids"
  }

  "${clean[@]}" dbus-daemon --session --fork --address="unix:path=$dir/xdg/bus" --print-pid=3 3>>"$dir/pids" \
    >"$dir/dbus.log" 2>&1
  # wait_for <what> <command...>: poll for up to 20 s; on failure show the logs and clean up.
  wait_for() {
    local what=$1 i
    shift
    for i in $(seq 1 100); do
      "$@" >/dev/null 2>&1 && return 0
      sleep 0.2
    done
    echo "private-pipewire: $what not ready after 20 s" >&2
    tail -n 15 "$dir"/*.log >&2 || true
    stop "$dir"
    exit 1
  }
  default_is() { [ "$("${clean[@]}" pactl "get-default-$1" 2>/dev/null)" = "$2" ]; }

  spawn pipewire pipewire
  wait_for "PipeWire" "${clean[@]}" pw-cli info 0
  spawn wireplumber wireplumber
  spawn pipewire-pulse pipewire-pulse
  wait_for "the default sink" default_is sink private-sink-1
  for i in $(seq 1 "$sources"); do
    spawn "private-source-$i" pw-loopback --name "private-source-$i" \
      --capture-props "{ node.name=private-source-$i.in node.passive=true node.autoconnect=false audio.position=[FL FR] }" \
      --playback-props "{ media.class=Audio/Source node.name=private-source-$i node.description=\"Private source $i\" audio.position=[FL FR] priority.session=$((1100 - i)) }"
  done
  [ "$sources" = 0 ] || wait_for "the default source" default_is source private-source-1

  # Like a desktop where the person picked them once: WirePlumber now remembers them as default.configured.audio.*.
  # (pipewire-pulse answers "Not supported" until it has bound WirePlumber's metadata, hence the retries.)
  wait_for "pipewire-pulse setting the default sink" "${clean[@]}" pactl set-default-sink private-sink-1
  [ "$sources" = 0 ] ||
    wait_for "pipewire-pulse setting the default source" "${clean[@]}" pactl set-default-source private-source-1
  echo "# private PipeWire in $dir: sinks private-sink-1..$sinks, sources private-source-1..$sources" >&2

  printf 'export SID_PRIVATE_PIPEWIRE=%q\n' "$dir"
  local pair
  for pair in "${envv[@]}"; do
    printf 'export %s=%q\n' "${pair%%=*}" "${pair#*=}"
  done
  printf 'export PULSE_SERVER=%q\n' "unix:$dir/run/pulse/native"
}

case ${1:-} in
  start) shift; start "$@" ;;
  stop) shift; stop "$@" ;;
  *) usage ;;
esac
