#!/usr/bin/env bash
# Real README screenshots of sid-mixer on a GNOME 46 desktop (real PipeWire, real devices). Regenerates the PNGs in
# docs/screenshots/ (mixer menu new-bus delay preferences narrow popover desktop).
#
# Run it ON the test desktop, from the repo root, after `npm run build` (dist/ is needed). From another machine, with
# SID_MIXER_TEST_HOST set to the ssh host of the test desktop (the repo has no default for it):
#
#   H="${SID_MIXER_TEST_HOST:?set SID_MIXER_TEST_HOST to the ssh host of your GNOME 46 test desktop}"
#   rsync -a --delete --exclude node_modules --exclude .git --exclude .claude ./ "$H":sid-mixer-shots/
#   ssh "$H" 'cd sid-mixer-shots && bash tests/integration/readme-shots.sh [state | shot names...]'
#   rsync -a --include='*.png' --exclude='*' "$H":sid-mixer-shots-out/ docs/screenshots/
#
# The *.txt files next to the PNGs in the output dir (defaults before/after, state) are logs, not deliverables.
#
# Everything runs inside ONE dbus-run-session (isolated session bus), the REAL sid-mixerd on the real PipeWire, a
# throw-away config dir and a headless GNOME Shell (own Wayland socket) as the compositor for every shot. The default
# sink/source are recorded first, restored by the daemon's SIGTERM (and by the trap if that fails) and compared at the
# end. Nothing is added to the real user session.
#
# Machine-specific demo setup, override with: SHOTS_SINK (pwName of the analog sink used as bus A1), SHOTS_BT_PATTERN
# (regex of the Bluetooth sink used as A2), SHOTS_MIC_PATTERN (regex of the microphone routed to B1+B2).
set -uo pipefail

if [ -z "${SHOTS_INNER:-}" ]; then
  exec env SHOTS_INNER=1 dbus-run-session -- bash "$0" "$@"
fi

ROOT=$(pwd)
[ -f "$ROOT/dist/src/daemon/main.js" ] || { echo "run from the repo root after npm run build (dist/ missing)" >&2; exit 2; }
SHOTS=("$@")
[ ${#SHOTS[@]} -eq 0 ] && SHOTS=(mixer menu new-bus delay preferences narrow popover desktop)

BUS=io.github.sidneyroberto9.SidMixer
OBJ=/io/github/sidneyroberto9/SidMixer
SINK=${SHOTS_SINK:-alsa_output.pci-0000_04_00.6.analog-stereo}
BT_PATTERN=${SHOTS_BT_PATTERN:-EDIFIER}
MIC_PATTERN=${SHOTS_MIC_PATTERN:-Snowball}
UUID=sid-mixer@sidneyroberto9.github.io
export XDG_RUNTIME_DIR=/run/user/$(id -u)
export LANG=pt_BR.UTF-8
CFG=/tmp/sid-mixer-shots-config # the daemon's XDG_CONFIG_HOME
WORK=/tmp/sid-mixer-shots-work  # logs + the headless shell's XDG dirs
OUT=${OUT:-$HOME/sid-mixer-shots-out}
WL=sid-mixer-shots-wl
DLOG=$WORK/daemon.log
PIDS=()
declare -A WAVPID

mkdir -p "$WORK" "$OUT"
rm -rf "$CFG"
: >"$DLOG"

# ---------- helpers ----------

step() { echo "== $*"; }
fail() { echo "FAIL: $*" >&2; tail -n 20 "$DLOG" >&2; exit 1; }
wait_until() { # wait_until <seconds> <label> <command...>
  local secs=$1 label=$2 i
  shift 2
  for ((i = 0; i < secs * 5; i++)); do
    "$@" >/dev/null 2>&1 && return 0
    sleep 0.2
  done
  fail "timeout (${secs}s): $label"
}
gcall() { local m=$1; shift; gdbus call --session --dest "$BUS" --object-path "$OBJ" --method "$BUS.$m" -- "$@"; }
unq() { sed -e "s/^('//" -e "s/',)\$//" -e 's/\\\(.\)/\1/g'; }
state() { gcall GetState | unq; }
sj() { state | jq -r "$@"; }
str() { printf "'%s'" "$1"; }
nodes() { pw-dump | jq -r '.[]|select(.type=="PipeWire:Interface:Node")|.info.props["node.name"]'; }
sid_nodes() { nodes | grep -c '^sid-mixer\.' || true; }
meta_of() { pw-dump | jq -r --arg k "$1" '.[]|select(.type=="PipeWire:Interface:Metadata" and .props["metadata.name"]=="default")|.metadata[]|select(.key==$k)|.value.name'; }
snap() {
  printf 'default sink:       %s\ndefault source:     %s\nconfigured sink:    %s\nconfigured source:  %s\n' \
    "$(meta_of default.audio.sink)" "$(meta_of default.audio.source)" \
    "$(meta_of default.configured.audio.sink)" "$(meta_of default.configured.audio.source)"
  printf 'volumes: sink %s | source %s | analog sink %s\n' "$(wpctl get-volume @DEFAULT_AUDIO_SINK@)" "$(wpctl get-volume @DEFAULT_AUDIO_SOURCE@)" "$(wpctl get-volume "$(node_id "$SINK")")"
  printf 'wpctl sink:   %s\nwpctl source: %s\n' "$(wpctl inspect @DEFAULT_AUDIO_SINK@ | sed -n 's/.*node.description = //p')" "$(wpctl inspect @DEFAULT_AUDIO_SOURCE@ | sed -n 's/.*node.description = //p')"
}
node_id() { pw-dump | jq --arg n "$1" '[.[]|select(.type=="PipeWire:Interface:Node")|select(.info.props["node.name"]==$n)][0].id'; }
restore_defaults() {
  local id
  for kind in sink source; do
    local orig=ORIG_$kind
    [ -n "${!orig:-}" ] || continue
    if [ "$(meta_of default.audio.$kind)" != "${!orig}" ]; then
      id=$(node_id "${!orig}")
      [ "$id" != null ] && wpctl set-default "$id"
    fi
  done
}
bg() { "$@" & PIDS+=($!); }

cleanup() {
  local rc=$?
  set +e
  [ -n "${HIDER:-}" ] && kill "$HIDER" 2>/dev/null
  for p in "${WAVPID[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done
  pkill -f -- "sid-mixer-shots-.*\\.wav" 2>/dev/null
  for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done
  [ -n "${DPID:-}" ] && kill -TERM "$DPID" 2>/dev/null && wait "$DPID" 2>/dev/null
  pkill -f -- 'pw-loopback --name sid-mixer\.' 2>/dev/null
  sleep 0.5
  restore_defaults
  pkill -f -- "wayland-display=$WL" 2>/dev/null
  rm -rf "$CFG" "$WORK" "$XDG_RUNTIME_DIR"/sid-mixer-shots-*
  rm -f "$XDG_RUNTIME_DIR/$WL" "$XDG_RUNTIME_DIR/$WL.lock"
  exit "$rc"
}
trap cleanup EXIT

# ---------- preflight ----------

step "preflight"
pw-dump >/dev/null || fail "PipeWire is not reachable"
[ "$(sid_nodes)" = 0 ] || fail "sid-mixer.* nodes already exist"
ORIG_sink=$(meta_of default.audio.sink)
ORIG_source=$(meta_of default.audio.source)
BEFORE=$(snap)
echo "$BEFORE"
echo "$BEFORE" >"$OUT/defaults-before.txt"

# ---------- demo audio: quiet, generated, looped (20 s of signal repeated to ~5 min, no restarts in a session) ----------

step "generate demo WAVs in $XDG_RUNTIME_DIR"
python3 - <<'PY'
import math, os, random, struct, wave
rate, secs, reps = 22050, 20, 15
d = os.environ["XDG_RUNTIME_DIR"]
random.seed(7)
def env(t, f, lo=0.25):  # slow amplitude envelope, period divides 20 s
    return lo + (1 - lo) * (0.5 + 0.5 * math.sin(2 * math.pi * f * t))
def spotify(t):
    return env(t, 0.5, .4) * sum(math.sin(2 * math.pi * f * t) for f in (220.0, 277.2, 329.6)) / 3
def firefox(t):
    return env(t, 0.2, .3) * (random.random() * 2 - 1) * 0.9
def discord(t):
    syl = abs(math.sin(2 * math.pi * 1.5 * t)) ** 0.7 * env(t, 0.1, .5)
    return syl * sum(math.sin(2 * math.pi * 180 * k * t) / k for k in (1, 2, 3, 4)) / 2.1
def system(t):
    return env(t, 0.25, .35) * math.sin(2 * math.pi * 440 * t)
for name, fn, amp in (("spotify", spotify, .9), ("firefox", firefox, .9), ("discord", discord, .9), ("system", system, .9)):
    frames = b"".join(struct.pack("<h", int(32767 * amp * fn(i / rate))) for i in range(rate * secs))
    with wave.open(f"{d}/sid-mixer-shots-{name}.wav", "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
        for _ in range(reps):
            w.writeframes(frames)
PY

# ---------- the real daemon ----------

step "start the real sid-mixerd (config in $CFG)"
XDG_CONFIG_HOME=$CFG gjs -m "$ROOT/dist/src/daemon/main.js" >>"$DLOG" 2>&1 &
DPID=$!
wait_until 20 "daemon owns $BUS and PipeWire is connected" eval '[ "$(sj .pipewire.connected)" = true ]'
echo "PipeWire reported by the daemon: $(sj .pipewire.version)"

step "buses: A1 Caixas (analog), A2 Fone (Bluetooth), B1 Chamada, B2 Stream"
BT=$(gcall ListDevices output | unq | jq -r --arg re "$BT_PATTERN" '[.[]|select(.bluetooth and (.name|test($re)))][0].pwName // empty')
[ -n "$BT" ] || fail "no Bluetooth sink matching $BT_PATTERN in ListDevices"
[ "$(gcall CreateBus hardware "$(str "$SINK")" Caixas)" = "('A1',)" ] || fail "A1"
[ "$(gcall CreateBus hardware "$(str "$BT")" Fone)" = "('A2',)" ] || fail "A2"
[ "$(gcall CreateBus virtual "''" Chamada)" = "('B1',)" ] || fail "B1"
[ "$(gcall CreateBus virtual "''" Stream)" = "('B2',)" ] || fail "B2"
for n in A1 A2 B1 B2; do wait_until 15 "sid-mixer.$n exists" eval "nodes | grep -qx sid-mixer.$n"; done
wait_until 15 "bus A2 connected" eval '[ "$(sj ".buses[]|select(.id==\"A2\").connected")" = true ]'

step "GNOME defaults: sid-mixer as default output (system -> A1+A2) and default mic B1"
MIC=$(sj --arg re "$MIC_PATTERN" '[.sources[]|select(.kind=="mic" and .connected and (.name|test($re)))][0].id // empty')
[ -n "$MIC" ] || fail "no microphone matching $MIC_PATTERN in the state"
gcall MakeDefaultOutput >/dev/null
gcall SetRoute system A1 true >/dev/null
gcall SetRoute system A2 true >/dev/null
gcall SetRoute "$(str "$MIC")" B1 true >/dev/null
gcall SetRoute "$(str "$MIC")" B2 true >/dev/null
gcall SetDefaultMic B1 >/dev/null
for t in system A1 A2 B1; do gcall SetPinned "$t" true >/dev/null; done
gcall SetPinned B2 false >/dev/null
gcall SetPinned "$(str "$MIC")" true >/dev/null
# every other real microphone/line-in is not part of the demo: "Ocultar" it, like a person would
sj --arg re "$MIC_PATTERN" '.sources[]|select(.kind=="mic" and (.name|test($re)|not))|.id' | while IFS= read -r id; do gcall SetHidden "$(str "$id")" true >/dev/null; done
gcall SetVolume A2 -6.0 >/dev/null
gcall SetVolume B1 -6.0 >/dev/null
gcall SetVolume B2 -4.0 >/dev/null
wait_until 15 "sid-mixer.system is the default sink" eval '[ "$(meta_of default.audio.sink)" = sid-mixer.system ]'
wait_until 15 "sid-mixer.B1.out is the default source" eval '[ "$(meta_of default.audio.source)" = sid-mixer.B1.out ]'

step "privacy: hide every app that is not one of the demo clients (kept running in the background)"
DEMO=$'app:Spotify\napp:Firefox\napp:Discord\napp:Alertas do sistema'
hide_foreign() {
  local id
  state | jq -r '.sources[]|select(.kind=="app" and .hidden==false)|.id' | grep -vxF -f <(printf '%s\n' "$DEMO") | while IFS= read -r id; do
    gcall SetHidden "$(str "$id")" true >/dev/null 2>&1 && echo "hidden: $id" >>"$WORK/hidden.txt"
  done
}
hide_foreign
( while :; do hide_foreign; sleep 1; done ) &
HIDER=$!

step "demo clients (pw-play, volume 0.05): Spotify, Firefox, Discord + a tone for Som do sistema"
play() { # play <wav> <application.name> <media.name>
  ( while :; do
      LC_NUMERIC=C pw-play --volume 0.05 --media-role Music \
        -P "{ application.name=\"$2\" node.name=\"$2\" media.name=\"$3\" }" "$XDG_RUNTIME_DIR/sid-mixer-shots-$1.wav" || sleep 1
    done ) >/dev/null 2>&1 &
  WAVPID[$1]=$!
}
play spotify Spotify "Radiohead — Reckoner"
play firefox Firefox "YouTube · reproduzindo"
play discord Discord "voz · 3 na call"
play system "Alertas do sistema" "tom de teste"
for a in Spotify Firefox Discord "Alertas do sistema"; do
  wait_until 15 "app:$a in the state" eval "[ \"\$(sj '[.sources[]|select(.id==\"app:$a\")]|length')\" = 1 ]"
done
hide_foreign
gcall SetHidden "$(str "app:Alertas do sistema")" true >/dev/null
gcall SetRoute app:Spotify A1 true >/dev/null
gcall SetRoute app:Spotify A2 true >/dev/null
gcall SetRoute app:Firefox A1 true >/dev/null
gcall SetRoute app:Discord A2 true >/dev/null
gcall SetRoute app:Discord B2 true >/dev/null
gcall Reorder apps "['app:Spotify','app:Firefox','app:Discord']" >/dev/null

step "delay: A1 waits for the slowest output by what PipeWire reports"
SUG=$(sj '.buses[]|select(.id=="A1").suggestedDelayMs')
echo "A1 suggestedDelayMs from GetState = $SUG (A2 latencyMs = $(sj '.buses[]|select(.id=="A2").device.latencyMs'))"
if [ "$SUG" != null ] && [ -n "$SUG" ]; then gcall SetDelay A1 "$SUG" >/dev/null; fi
sleep 3
wait_until 15 "A1 connected after the delay restart" eval '[ "$(sj ".buses[]|select(.id==\"A1\").connected")" = true ]'

step "levels (SubscribeLevels) really move"
gjs -m "$ROOT/tests/integration/levels-probe.js" 3 | tee "$WORK/peaks.txt"

state >"$OUT/state.json.txt"
echo "-- final state summary"
state | jq -c '{def:.isDefaultOutput, mic:.defaultMicBus, buses:[.buses[]|{id,label,delayMs,sug:.suggestedDelayMs,connected}], sources:[.sources[]|{id:(.id|sub("alsa_input.*";"<mic>")),name,hidden,routes}]}'
pw-link -l | grep -c 'sid-mixer' | sed 's/^/pw-link lines with sid-mixer: /'
[ "${SHOTS[0]}" = state ] && { echo "(state only)"; exit 0; }

# ---------- headless GNOME Shell ----------

XDG=$WORK/xdg
prep_xdg() { # prep_xdg: fresh XDG dirs + the built extension (a throw-away copy, never the repo)
  rm -rf "$XDG"
  mkdir -p "$XDG/data/gnome-shell/extensions/$UUID" "$XDG/config" "$XDG/cache"
  # The whole of dist/src/extension, devShot.js included: the release extension does not ship it, the extension only
  # imports it when SID_MIXER_SCREENSHOT is set (see tests/integration/ext-shot.sh).
  cp -r "$ROOT"/dist/src/extension/. "$XDG/data/gnome-shell/extensions/$UUID/"
  env XDG_CONFIG_HOME="$XDG/config" GSETTINGS_BACKEND=keyfile gsettings set org.gnome.shell enabled-extensions "[\"$UUID\"]"
  env XDG_CONFIG_HOME="$XDG/config" GSETTINGS_BACKEND=keyfile gsettings set org.gnome.shell disable-user-extensions false
}
SHELLPID=""
start_shell() { # start_shell <WxH> [VAR=value ...]
  local size=$1
  shift
  rm -f "$XDG_RUNTIME_DIR/$WL" "$XDG_RUNTIME_DIR/$WL.lock"
  env XDG_DATA_HOME="$XDG/data" XDG_CONFIG_HOME="$XDG/config" XDG_CACHE_HOME="$XDG/cache" GSETTINGS_BACKEND=keyfile \
    XDG_SESSION_TYPE=wayland "$@" \
    gnome-shell --headless --wayland --no-x11 --wayland-display=$WL --virtual-monitor "$size" 2>"$WORK/shell.log" &
  SHELLPID=$!
  wait_until 30 "headless shell socket" test -S "$XDG_RUNTIME_DIR/$WL"
}
stop_shell() {
  [ -n "$SHELLPID" ] && kill "$SHELLPID" 2>/dev/null
  wait "$SHELLPID" 2>/dev/null
  SHELLPID=""
}
app() { # app <args...>: the GTK window as a client of the headless compositor
  env GDK_BACKEND=wayland WAYLAND_DISPLAY=$WL GSETTINGS_BACKEND=keyfile XDG_CONFIG_HOME="$XDG/config" \
    timeout 40 gjs -m "$ROOT/dist/src/app/main.js" "$@"
}
FAILED=0
shot() { # shot <png-name> <args...>: the app waits for the first real state itself, --delay lets the meters move
  local png=$1
  shift
  rm -f "$OUT/$png"
  app --screenshot="$OUT/$png" "$@" >"$WORK/app-$png.log" 2>&1
  sed 's/^/   /' "$WORK/app-$png.log" | grep -v "^   $" | head -20
  [ -s "$OUT/$png" ] || { echo "   !! no $png"; FAILED=1; }
}
shell_shot() { # shell_shot <png-name> <WxH> [VAR=value ...]: the extension's devShot hook writes the PNG, then we stop
  local png=$1 size=$2
  shift 2
  rm -f "$OUT/$png"
  start_shell "$size" SID_MIXER_SCREENSHOT="$OUT/$png" "$@"
}
wait_devshot() {
  for _ in $(seq 120); do grep -q "devShot: saved\|devShot: failed" "$WORK/shell.log" 2>/dev/null && break; sleep 0.3; done
  sleep 1
}
want() { printf '%s\n' "${SHOTS[@]}" | grep -qx "$1"; }

if want mixer || want menu || want new-bus || want delay || want preferences || want narrow; then
  step "window shots (compositor: headless shell, 1600x1000 so a 1280x800 window fits)"
  prep_xdg
  start_shell 1600x1000
  sleep 3
  want mixer       && shot mixer.png --width 1280 --height 800 --delay 2000
  want menu        && shot menu.png --width 1280 --height 800 --menu=A1 --delay 1500
  want new-bus     && shot new-bus.png --width 1280 --height 800 --dialog=new-bus --delay 1500
  want delay       && shot delay.png --width 1280 --height 800 --dialog=delay:A1 --delay 1500
  want preferences && shot preferences.png --width 1280 --height 800 --dialog=preferences --delay 1500
  want narrow      && shot narrow.png --width 960 --height 720 --delay 2000
  stop_shell
fi

if want popover; then
  step "popover (devShot hook; BODY_MAX_HEIGHT lifts the popover's 440 px scroll limit so every row is visible)"
  prep_xdg
  # Only in this throw-away copy of the extension, never in the repo: the release stylesheet keeps 440 px.
  sed -i "s/max-height: 440px/max-height: ${BODY_MAX_HEIGHT:-700}px/" "$XDG/data/gnome-shell/extensions/$UUID/stylesheet.css"
  shell_shot popover.png 1280x1100
  wait_devshot
  stop_shell
  [ -s "$OUT/popover.png" ] || { echo "   !! no popover.png"; grep -i "devShot\|error" "$WORK/shell.log" | head -5; FAILED=1; }
fi

if want desktop; then
  step "desktop (SID_MIXER_SCREENSHOT_STAGE=1: whole screen, mixer window moved top-left, popover open on top)"
  prep_xdg
  shell_shot desktop.png 1280x800 SID_MIXER_SCREENSHOT_STAGE=1
  bg app --width "${DESK_W:-840}" --height "${DESK_H:-680}"
  APP=$!
  wait_devshot
  kill "$APP" 2>/dev/null
  stop_shell
  [ -s "$OUT/desktop.png" ] || { echo "   !! no desktop.png"; grep -i "devShot\|error" "$WORK/shell.log" | head -5; FAILED=1; }
fi

# ---------- teardown: SIGTERM must restore the defaults ----------

step "stop the demo clients and the daemon, verify the defaults"
kill "$HIDER" 2>/dev/null; wait "$HIDER" 2>/dev/null; HIDER=""
for p in "${WAVPID[@]}"; do kill "$p" 2>/dev/null; done
pkill -f -- "sid-mixer-shots-.*\\.wav" 2>/dev/null
kill -TERM "$DPID"
wait "$DPID"; echo "daemon exit code: $?"
DPID=""
sleep 1
AFTER=$(snap)
echo "$AFTER" >"$OUT/defaults-after.txt"
echo "$AFTER"
[ "$AFTER" = "$BEFORE" ] && echo "DEFAULTS RESTORED: identical to the snapshot before" || { echo "DEFAULTS DIFFER" >&2; diff <(echo "$BEFORE") <(echo "$AFTER") >&2; }
echo "sid-mixer.* nodes left: $(sid_nodes)"
[ -f "$WORK/hidden.txt" ] && { echo "apps hidden during the run:"; sort -u "$WORK/hidden.txt"; }
[ "$FAILED" = 0 ] || exit 1
