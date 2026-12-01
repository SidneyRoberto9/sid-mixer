#!/usr/bin/env bash
# Integration smoke test for sid-mixerd. Runs on a real desktop session (host `sid`):
#   rsync the repo there, `npm run build` output (dist/) included, then: bash tests/integration/smoke.sh
#
# Safety: the daemon runs on a throw-away session bus (dbus-run-session) with a throw-away config dir.
# The GNOME default output/mic are recorded first and checked again at the end (and restored by the trap
# if a step dies half way). Sound only ever goes through the analog sink, the fake device, or the
# current default sink at the same volume it already had.
#
# Override: SMOKE_SINK=<pwName of the hardware sink used as bus A1>, SMOKE_DEFAULTS=0 to skip the part
# that makes sid-mixer the GNOME default output/mic.
set -euo pipefail

if [ -z "${SID_SMOKE_INNER:-}" ]; then
  exec env SID_SMOKE_INNER=1 dbus-run-session -- bash "$0" "$@"
fi

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
DAEMON="$ROOT/dist/src/daemon/main.js"
PROBE="$ROOT/tests/integration/levels-probe.js"
BUS=io.github.sidneyroberto9.SidMixer
OBJ=/io/github/sidneyroberto9/SidMixer
SINK=${SMOKE_SINK:-alsa_output.pci-0000_04_00.6.analog-stereo}
FAKE=smoke-fake-sink
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
export XDG_CONFIG_HOME=/tmp/sid-mixer-test-config
LOG=/tmp/sid-mixer-smoke-daemon.log
DPID=""
FPID=""
EXTRA=""

# ---------- helpers ----------

fail() {
  echo "FAIL: $*" >&2
  echo "--- daemon log (tail) ---" >&2
  tail -n 25 "$LOG" >&2 || true
  exit 1
}
step() { echo "== $*"; }

wait_until() { # wait_until <seconds> <label> <command...>
  local secs=$1 label=$2 i
  shift 2
  for ((i = 0; i < secs * 5; i++)); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 0.2
  done
  fail "timeout (${secs}s): $label"
}

gcall() { local m=$1; shift; gdbus call --session --dest "$BUS" --object-path "$OBJ" --method "$BUS.$m" -- "$@"; }
state() { gcall GetState | sed -e "s/^('//" -e "s/',)\$//" -e 's/\\\(.\)/\1/g'; }
sj() { state | jq -r "$1"; }
str() { printf "'%s'" "$1"; } # GVariant string literal (no embedded single quotes expected)

nodes() { pw-dump | jq -r '.[]|select(.type=="PipeWire:Interface:Node")|.info.props["node.name"]'; }
node_count() { nodes | grep -cxF -- "$1" || true; }
sid_nodes() { nodes | grep -c '^sid-mixer\.' || true; }
node_id() { pw-dump | jq --arg n "$1" '[.[]|select(.type=="PipeWire:Interface:Node")|select(.info.props["node.name"]==$n)][0].id'; }
links_between() {
  pw-dump | jq --arg a "$1" --arg b "$2" '
    ([.[]|select(.type=="PipeWire:Interface:Node")|{key:.info.props["node.name"], value:.id}]|from_entries) as $n
    | [.[]|select(.type=="PipeWire:Interface:Link")
        |select(.info["output-node-id"]==$n[$a] and .info["input-node-id"]==$n[$b])]|length'
}
prop() { # prop <node.name> <jq path under .info.props>
  pw-dump | jq -r --arg n "$1" "[.[]|select(.type==\"PipeWire:Interface:Node\")|select(.info.props[\"node.name\"]==\$n)][0].info.props[\"$2\"]"
}
chan_vol() { pw-dump | jq --arg n "$1" '[.[]|select(.type=="PipeWire:Interface:Node")|select(.info.props["node.name"]==$n)][0].info.params.Props[0].channelVolumes[0]'; }
chan_mute() { pw-dump | jq --arg n "$1" '[.[]|select(.type=="PipeWire:Interface:Node")|select(.info.props["node.name"]==$n)][0].info.params.Props[0].mute'; }
meta_of() { # meta_of <metadata key>: name stored in the "default" metadata
  pw-dump | jq -r --arg k "$1" '.[]|select(.type=="PipeWire:Interface:Metadata" and .props["metadata.name"]=="default")|.metadata[]|select(.key==$k)|.value.name'
}
default_of() { meta_of "default.audio.$1"; }       # what plays now
configured_of() { meta_of "default.configured.audio.$1"; } # what WirePlumber remembers across restarts
snap() {
  printf 'sink:   %s\nsource: %s\n' "$(wpctl inspect @DEFAULT_AUDIO_SINK@ | head -3 | tr '\n' ' ')" "$(wpctl inspect @DEFAULT_AUDIO_SOURCE@ | head -3 | tr '\n' ' ')"
  printf 'configured sink: %s\nconfigured source: %s\n' "$(configured_of sink)" "$(configured_of source)"
}
loop_pid() { pgrep -f -- "pw-loopback --name $1( |\$)" | head -n 1; }
float_between() { awk -v v="$1" -v lo="$2" -v hi="$3" 'BEGIN{exit !(v>lo && v<hi)}'; }

eq() { [ "$1" = "$2" ]; }
eq_prop() { [ "$(prop "$1" "$2")" = "$3" ]; }
default_is() { [ "$(default_of "$1")" = "$2" ]; }
zero_sid_nodes() { [ "$(sid_nodes)" = 0 ]; }
mute_is() { [ "$(chan_mute "$1")" = "$2" ]; }
links_eq() { [ "$(links_between "$1" "$2")" = "$3" ]; }
count_is() { eq "$(node_count "$1")" "$2"; }
links_ge() { [ "$(links_between "$1" "$2")" -ge "$3" ]; }
state_is() { eq "$(sj "$1")" "$2"; }

start_daemon() {
  : >"$LOG"
  gjs -m "$DAEMON" >>"$LOG" 2>&1 &
  DPID=$!
  wait_until 15 "daemon owns $BUS and PipeWire is connected" state_is '.pipewire.connected' true
}

stop_daemon() { # SIGTERM, must exit 0
  local rc=0
  kill -TERM "$DPID"
  wait "$DPID" || rc=$?
  DPID=""
  eq "$rc" 0 || fail "daemon exited with $rc on SIGTERM"
  wait_until 5 "no sid-mixer.* node left after SIGTERM" zero_sid_nodes
}

restore_defaults() { # safety net for a step that died half way
  local id
  if [ -n "${ORIG_sink:-}" ] && { [ "$(default_of sink)" != "$ORIG_sink" ] || [ "$(configured_of sink)" != "$ORIG_csink" ]; }; then
    id=$(node_id "$ORIG_sink")
    [ "$id" != null ] && wpctl set-default "$id" || true
  fi
  if [ -n "${ORIG_source:-}" ] && { [ "$(default_of source)" != "$ORIG_source" ] || [ "$(configured_of source)" != "$ORIG_csource" ]; }; then
    id=$(node_id "$ORIG_source")
    [ "$id" != null ] && wpctl set-default "$id" || true
  fi
}

cleanup() {
  local rc=$?
  set +e
  [ -n "$DPID" ] && kill -TERM "$DPID" 2>/dev/null && wait "$DPID" 2>/dev/null
  [ -n "$EXTRA" ] && kill "$EXTRA" 2>/dev/null
  [ -n "$FPID" ] && kill "$FPID" 2>/dev/null
  pkill -f -- 'pw-loopback --name sid-mixer\.' 2>/dev/null
  sleep 0.5
  restore_defaults
  rm -rf "$XDG_CONFIG_HOME"
  if [ "$rc" -ne 0 ]; then echo "(smoke failed, exit $rc)"; fi
  exit "$rc"
}
trap cleanup EXIT

fake_sink() { # a stand-in for a hardware sink that can be unplugged and plugged back
  pw-loopback --name "$FAKE" \
    --capture-props "{ media.class=Audio/Sink node.name=$FAKE node.description=\"smoke fake sink\" }" \
    --playback-props "{ node.name=$FAKE.out node.passive=true node.autoconnect=false }" >/dev/null 2>&1 &
  FPID=$!
  wait_until 5 "fake sink appears" count_is "$FAKE" 1
}
unplug_fake() { kill "$FPID"; wait "$FPID" 2>/dev/null || true; FPID=""; }

# ---------- preflight ----------

step "preflight"
[ -f "$DAEMON" ] || fail "missing $DAEMON: run npm run build and rsync dist/ too"
pw-dump >/dev/null || fail "PipeWire is not reachable"
eq "$(node_count "$SINK")" 1 || fail "hardware sink $SINK not found (set SMOKE_SINK)"
eq "$(sid_nodes)" 0 || fail "sid-mixer.* nodes already exist before the test"
ORIG_sink=$(default_of sink)
ORIG_source=$(default_of source)
ORIG_csink=$(configured_of sink)
ORIG_csource=$(configured_of source)
BEFORE=$(snap)
echo "$BEFORE"
rm -rf "$XDG_CONFIG_HOME"

# ---------- run 1: routing ----------

step "daemon starts, creates sid-mixer.system exactly once"
start_daemon
wait_until 10 "sid-mixer.system exists once" count_is sid-mixer.system 1
eq "$(sj '.pipewire.version')" 1.0.5 || echo "note: pipewire.version is $(sj '.pipewire.version')"

step "CreateBus hardware (analog) and virtual"
eq "$(gcall CreateBus hardware "$(str "$SINK")" Caixas)" "('A1',)" || fail "CreateBus hardware did not return A1"
eq "$(gcall CreateBus virtual "''" Chamada)" "('B1',)" || fail "CreateBus virtual did not return B1"
for n in sid-mixer.system sid-mixer.system.out sid-mixer.A1 sid-mixer.A1.out sid-mixer.B1 sid-mixer.B1.out; do
  wait_until 10 "$n exists once" count_is "$n" 1
done
wait_until 10 "A1.out is linked to the analog sink by WirePlumber" links_ge sid-mixer.A1.out "$SINK" 1

step "names with quotes, = and emoji reach pw-loopback intact"
NAME='Fone "pro" = 1 ção 🎧'
eq "$(gcall CreateBus virtual "''" "'$NAME'")" "('B2',)" || fail "CreateBus B2"
wait_until 10 "sid-mixer.B2 exists" count_is sid-mixer.B2 1
eq "$(prop sid-mixer.B2 node.description)" "sid-mixer B2 · $NAME" || fail "description mangled: $(prop sid-mixer.B2 node.description)"
gcall RemoveBus B2 >/dev/null
wait_until 10 "B2 nodes gone" count_is sid-mixer.B2 0

step "SetRoute system -> A1 creates real links"
gcall SetRoute system A1 true >/dev/null
wait_until 10 "2 links sid-mixer.system.out -> sid-mixer.A1" links_ge sid-mixer.system.out sid-mixer.A1 2
echo "-- pw-link -l | grep sid-mixer"
pw-link -l | grep sid-mixer | head -n 20

step "volume and mute reach the node (amplitude dB, not cubic)"
gcall SetVolume A1 -6.0 >/dev/null
wait_until 10 "A1 channelVolumes ~ 0.501" eval 'float_between "$(chan_vol sid-mixer.A1)" 0.49 0.51'
gcall SetVolume A1 6.0 >/dev/null
wait_until 10 "A1 channelVolumes ~ 1.995" eval 'float_between "$(chan_vol sid-mixer.A1)" 1.98 2.01'
gcall SetVolume A1 0.0 >/dev/null
wait_until 10 "A1 back to 1.0" eval 'float_between "$(chan_vol sid-mixer.A1)" 0.99 1.01'
gcall SetMute A1 true >/dev/null
wait_until 10 "A1 muted" mute_is sid-mixer.A1 true
gcall SetMute A1 false >/dev/null
wait_until 10 "A1 unmuted" mute_is sid-mixer.A1 false

step "SetDelay restarts only A1, with --delay"
P_SYS=$(loop_pid sid-mixer.system)
P_A1=$(loop_pid sid-mixer.A1)
P_B1=$(loop_pid sid-mixer.B1)
gcall SetDelay A1 220 >/dev/null
wait_until 10 "A1 loopback has a new pid" eval '[ -n "$(loop_pid sid-mixer.A1)" ] && [ "$(loop_pid sid-mixer.A1)" != "'"$P_A1"'" ]'
eq "$(loop_pid sid-mixer.system)" "$P_SYS" || fail "system loopback was restarted"
eq "$(loop_pid sid-mixer.B1)" "$P_B1" || fail "B1 loopback was restarted"
tr '\0' ' ' <"/proc/$(loop_pid sid-mixer.A1)/cmdline" | grep -q -- '--delay 0.22' || fail "A1 argv has no --delay 0.22"
wait_until 10 "A1 relinked after the restart" links_ge sid-mixer.system.out sid-mixer.A1 2
eq "$(node_count sid-mixer.A1)" 1 || fail "duplicate A1 after restart"
eq "$(sj '.buses[]|select(.id=="A1").delayMs')" 220 || fail "state delayMs"
msg=$(gcall SetDelay A1 1500 2>&1 || true)
grep -qF 'O máximo é 1000 ms. Acima disso o som fica visivelmente fora do vídeo.' <<<"$msg" || fail "delay error text: $msg"
gcall SetDelay A1 0 >/dev/null
wait_until 10 "A1 restarted without --delay" eval '! tr "\0" " " <"/proc/$(loop_pid sid-mixer.A1)/cmdline" | grep -q -- --delay'

step "Rename refreshes the node.description other apps see, restarting only that loopback"
P_SYS=$(loop_pid sid-mixer.system)
P_A1=$(loop_pid sid-mixer.A1)
P_B1=$(loop_pid sid-mixer.B1)
for typed in Ou Out Outra; do # typing: only the last name may restart the loopback
  gcall Rename B1 "$(str "$typed")" >/dev/null
  sleep 0.05
done
wait_until 10 "B1 description follows the new name" eq_prop sid-mixer.B1 node.description "sid-mixer B1 · Outra"
wait_until 10 "B1.out description follows too" eq_prop sid-mixer.B1.out node.description "sid-mixer B1 · Outra"
[ "$(loop_pid sid-mixer.B1)" != "$P_B1" ] || fail "B1 loopback was not restarted by the rename"
eq "$(loop_pid sid-mixer.system)" "$P_SYS" || fail "system loopback was restarted by a rename"
eq "$(loop_pid sid-mixer.A1)" "$P_A1" || fail "A1 loopback was restarted by a rename"
eq "$(node_count sid-mixer.B1)" 1 || fail "duplicate B1 after the rename"
gcall Rename B1 Chamada >/dev/null
wait_until 10 "B1 description back to Chamada" eq_prop sid-mixer.B1 node.description "sid-mixer B1 · Chamada"

step "mono mic -> stereo bus links FL and FR (Review Focus 3)"
MIC=$(sj '[.sources[]|select(.kind=="mic" and .connected)] as $m | (($m|map(select(.id|test("mono")))[0]) // $m[0]).id // empty')
if [ -n "$MIC" ]; then
  gcall SetRoute "$(str "$MIC")" B1 true >/dev/null
  wait_until 10 "mic -> B1 links (FL and FR)" links_ge "$MIC" sid-mixer.B1 2
  echo "mic $MIC -> B1: $(links_between "$MIC" sid-mixer.B1) link(s)"
  gcall SetRoute "$(str "$MIC")" B1 false >/dev/null
  wait_until 10 "mic -> B1 unlinked" links_eq "$MIC" sid-mixer.B1 0
else
  echo "no capture device present: skipped"
fi

step "Levels reach a subscriber while it lives, and stop when it dies"
gcall SetRoute system A1 false >/dev/null
wait_until 10 "system unlinked from A1 (the beep must stay silent)" links_eq sid-mixer.system.out sid-mixer.A1 0
STREAMS_BEFORE=$(pw-dump | jq '[.[]|select(.info.props["media.class"]=="Stream/Input/Audio")]|length')
(sleep 1 && gcall PlayTestBeep >/dev/null) &
EXTRA=$!
PEAKS=$(gjs -m "$PROBE" 3)
wait "$EXTRA" || true
EXTRA=""
echo "peaks: $PEAKS"
float_between "$(jq '.system // -120' <<<"$PEAKS")" -40 0 || fail "no level on system after the beep: $PEAKS"
wait_until 10 "meters torn down after the subscriber died" eval \
  '[ "$(pw-dump | jq "[.[]|select(.info.props[\"media.class\"]==\"Stream/Input/Audio\")]|length")" = "'"$STREAMS_BEFORE"'" ]'

step "a hardware device disappears and comes back (Review Focus 1)"
gcall SetRoute system A1 true >/dev/null
fake_sink
eq "$(gcall CreateBus hardware "$(str "$FAKE")" Fake)" "('A2',)" || fail "CreateBus A2"
gcall SetRoute system A2 true >/dev/null
wait_until 10 "A2 fed" links_ge sid-mixer.system.out sid-mixer.A2 2
unplug_fake
wait_until 10 "A2 reported disconnected" state_is '.buses[]|select(.id=="A2").connected' false
eq "$(sj '.sources[]|select(.id=="system").routes.A2')" disabled || fail "route to A2 not disabled"
eq "$(sj '.sources[]|select(.id=="system").routes.A1')" on || fail "A1 route lost"
links_ge sid-mixer.system.out sid-mixer.A1 2 || fail "A1 stopped playing while A2 was away"
fake_sink
wait_until 20 "A2 connected again" state_is '.buses[]|select(.id=="A2").connected' true
wait_until 20 "A2 routed again without user action" links_ge sid-mixer.system.out sid-mixer.A2 2
wait_until 10 "A2.out linked to the fake sink" links_ge sid-mixer.A2.out "$FAKE" 1
eq "$(node_count sid-mixer.A2)" 1 || fail "duplicate A2"
gcall RemoveBus A2 >/dev/null
unplug_fake
wait_until 10 "A2 nodes gone" count_is sid-mixer.A2 0

# ---------- GNOME defaults ----------

if [ "${SMOKE_DEFAULTS:-1}" = 1 ]; then
  step "FirstRunSetup on the current default output, default mic, SIGTERM restores both"
  gcall SetRoute system A1 false >/dev/null # only the device the person already listens on stays audible
  eq "$(sj '.gnomeOutputPwName')" "$ORIG_sink" || fail "gnomeOutputPwName is $(sj '.gnomeOutputPwName'), not the default sink"
  gcall FirstRunSetup "$(str "$(sj '.gnomeOutputPwName')")" >/dev/null
  wait_until 15 "sid-mixer.system is the default sink" default_is sink sid-mixer.system
  wait_until 10 "state says isDefaultOutput" state_is .isDefaultOutput true
  eq "$(sj '.firstRun')" false || fail "firstRun"
  FR=$(sj ".buses[]|select(.device.pwName==\"$ORIG_sink\").id")
  eq "$(sj ".sources[]|select(.id==\"system\").routes.$FR")" on || fail "system not routed to $FR"
  if [ -n "$MIC" ]; then # apps recording from the default mic keep hearing the real one through B1
    gcall SetRoute "$(str "$MIC")" B1 true >/dev/null
    wait_until 10 "mic -> B1 links" links_ge "$MIC" sid-mixer.B1 2
  fi
  gcall SetDefaultMic B1 >/dev/null
  wait_until 10 "sid-mixer.B1.out is the default source" default_is source sid-mixer.B1.out

  step "an app that loses its last route goes back to Som do sistema, from planLinks alone"
  gst-launch-1.0 -q audiotestsrc wave=silence is-live=true ! audioconvert ! \
    pipewiresink stream-properties="props,application.name=smokeapp,node.name=smoke-app" >/dev/null 2>&1 &
  EXTRA=$!
  wait_until 10 "the silent app is on sid-mixer.system" links_ge smoke-app sid-mixer.system 2
  gcall SetRoute "$(str app:smokeapp)" A1 true >/dev/null
  wait_until 10 "the app moved to A1 and left sid-mixer.system" eval 'links_ge smoke-app sid-mixer.A1 2 && links_eq smoke-app sid-mixer.system 0'
  gcall SetRoute "$(str app:smokeapp)" A1 false >/dev/null
  wait_until 10 "the app is back on sid-mixer.system" eval 'links_ge smoke-app sid-mixer.system 2 && links_eq smoke-app sid-mixer.A1 0'
  kill "$EXTRA"
  wait "$EXTRA" 2>/dev/null || true
  EXTRA=""

  step "MoveAppInput moves a recording stream to another microphone"
  MICS=$(sj '[.sources[]|select(.kind=="mic" and .connected)|.id]|join(" ")')
  read -r MIC1 MIC2 _ <<<"$MICS"
  if [ -n "$MIC2" ]; then
    pw-record --target "$MIC1" -P '{ application.name=smokerec node.name=smoke-rec }' /dev/null &
    EXTRA=$!
    wait_until 10 "the recording stream is fed by $MIC1" links_ge "$MIC1" smoke-rec 1
    gcall MoveAppInput "$(str app:smokerec)" "$(str "$MIC2")" >/dev/null
    wait_until 10 "the recording stream moved to $MIC2" eval 'links_ge "$MIC2" smoke-rec 1 && links_eq "$MIC1" smoke-rec 0'
    msg=$(gcall MoveAppInput "$(str app:nobody)" "$(str "$MIC2")" 2>&1 || true)
    grep -qF 'Esse app não está mais gravando.' <<<"$msg" || fail "MoveAppInput error text: $msg"
    kill "$EXTRA"
    wait "$EXTRA" 2>/dev/null || true
    EXTRA=""
  else
    echo "fewer than two capture devices: skipped"
  fi

  step "ReleaseDefaultOutput gives the output back and turns the preference off"
  gcall ReleaseDefaultOutput >/dev/null
  wait_until 10 "default sink is the original again" default_is sink "$ORIG_sink"
  wait_until 10 "state says isDefaultOutput false" state_is .isDefaultOutput false
  gcall MakeDefaultOutput >/dev/null
  wait_until 10 "sid-mixer.system is the default sink again" default_is sink sid-mixer.system
  echo "-- while sid-mixer is default: $(snap | tr '\n' ' ')"
  stop_daemon
  eq "$(default_of sink)" "$ORIG_sink" || fail "default sink not restored: $(default_of sink)"
  eq "$(default_of source)" "$ORIG_source" || fail "default source not restored: $(default_of source)"
  eq "$(configured_of sink)" "$ORIG_csink" || fail "configured sink left at $(configured_of sink)"
  eq "$(configured_of source)" "$ORIG_csource" || fail "configured source left at $(configured_of source)"

  step "restart re-asserts the defaults; removing the default mic and the last output restores them (Review Focus 5)"
  start_daemon
  wait_until 20 "default sink asserted again" default_is sink sid-mixer.system
  eq "$(sj '.gnomeOutputPwName')" "$ORIG_sink" || fail "gnomeOutputPwName lost while sid-mixer is the default: $(sj '.gnomeOutputPwName')"
  wait_until 20 "default source asserted again" default_is source sid-mixer.B1.out
  gcall RemoveBus B1 >/dev/null
  wait_until 10 "default source back to the previous mic" default_is source "$ORIG_source"
  eq "$(sj '.defaultMicBus')" null || fail "defaultMicBus kept"
  gcall RemoveBus A1 >/dev/null
  eq "$(default_of sink)" sid-mixer.system || fail "output changed while a hardware bus remains"
  gcall RemoveBus "$FR" >/dev/null
  wait_until 10 "default sink back to the previous device" default_is sink "$ORIG_sink"
  wait_until 10 "state says isDefaultOutput false" state_is .isDefaultOutput false
  stop_daemon
else
  stop_daemon
fi

# ---------- run 3: restarts never duplicate ----------

step "double start and a killed daemon leave no duplicate nodes (Review Focus 2)"
rm -rf "$XDG_CONFIG_HOME"
start_daemon
gcall CreateBus hardware "$(str "$SINK")" Caixas >/dev/null
gcall SetRoute system A1 true >/dev/null
wait_until 10 "A1 fed" links_ge sid-mixer.system.out sid-mixer.A1 2
gjs -m "$DAEMON" >/tmp/sid-mixer-smoke-second.log 2>&1 && echo "second instance exited 0: $(tail -n 1 /tmp/sid-mixer-smoke-second.log)"
for n in sid-mixer.system sid-mixer.A1 sid-mixer.A1.out; do
  eq "$(node_count "$n")" 1 || fail "second instance duplicated $n"
done
sleep 1 # config writes are debounced by 500 ms: let this one reach the disk before the "crash"
kill -KILL "$DPID"
wait "$DPID" 2>/dev/null || true
DPID=""
sleep 1
echo "orphaned loopbacks after SIGKILL: $(pgrep -fc 'pw-loopback --name sid-mixer\.' || true)"
start_daemon
wait_until 15 "orphans replaced: one of each" eval '[ "$(node_count sid-mixer.system)" = 1 ] && [ "$(node_count sid-mixer.A1)" = 1 ] && [ "$(node_count sid-mixer.A1.out)" = 1 ]'
for i in 1 2 3 4 5 6 7 8 9 10; do
  [ "$(node_count sid-mixer.A1)" -le 1 ] || fail "duplicate A1 while settling"
  sleep 0.3
done
wait_until 10 "A1 fed after the restart" links_ge sid-mixer.system.out sid-mixer.A1 2
eq "$(pgrep -fc 'pw-loopback --name sid-mixer\.' || true)" 2 || fail "expected exactly 2 loopback processes"
stop_daemon

step "defaults are exactly as they were"
AFTER=$(snap)
echo "$AFTER"
eq "$AFTER" "$BEFORE" || fail "default sink/source changed"
eq "$(sid_nodes)" 0 || fail "sid-mixer.* nodes left"
echo "SMOKE OK"
