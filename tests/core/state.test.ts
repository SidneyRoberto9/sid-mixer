import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { defaultConfig } from "../../src/core/config.js"
import { parseGraph } from "../../src/core/pwgraph.js"
import {
  buildState,
  defaultMicNode,
  holdsDefault,
  type Runtime,
  resolveDefaultMic,
  sourceExists,
} from "../../src/core/state.js"
import {
  BEEP_APP_NAME,
  type Bus,
  type Config,
  type Graph,
  METER_APP_NAME,
  NODE_PREFIX,
  type State,
  type StateBus,
  type StateSource,
} from "../../src/core/types.js"

const dump: object[] = JSON.parse(
  readFileSync(new URL("../../../tests/fixtures/pwdump-sid.json", import.meta.url), "utf8")
)
const snapshot: State = JSON.parse(
  readFileSync(new URL("../../../tests/fixtures/state-real.json", import.meta.url), "utf8")
)

const EDIFIER = "bluez_output.00_11_22_33_44_55.1"
const ANALOG = "alsa_output.pci-0000_04_00.6.analog-stereo"
const SNOWBALL = "alsa_input.usb-MICE_MICROPHONE_USB_MICROPHONE_201308-00.mono-fallback"
const INTERNAL_MIC = "alsa_input.pci-0000_04_00.6.analog-stereo"
const CHROME = "app:Google Chrome"
const ABSENT_HEADSET = "bluez_output.AA_BB_CC_DD_EE_FF.1"

const runtime: Runtime = {
  pipewireVersion: "1.0.5",
  connected: true,
  disconnectedSince: null,
  gnomeOutputName: "EDIFIER W800BT Plus",
  autostart: true,
}

type Fake = {
  id: number
  name: string
  mediaClass: string
  in?: string[]
  out?: string[]
  props?: Record<string, string | number>
  params?: Record<string, object[]>
}

const fakePort = (nodeId: number, direction: "in" | "out", index: number, channel: string) => ({
  id: nodeId * 10 + (direction === "in" ? 0 : 5) + index,
  type: "PipeWire:Interface:Port",
  info: { direction: direction === "in" ? "input" : "output", props: { "node.id": nodeId, "audio.channel": channel } },
})

const fakeNode = (n: Fake): object[] => [
  {
    id: n.id,
    type: "PipeWire:Interface:Node",
    info: { props: { "node.name": n.name, "media.class": n.mediaClass, ...n.props }, params: n.params },
  },
  ...(n.in ?? []).map((channel, i) => fakePort(n.id, "in", i, channel)),
  ...(n.out ?? []).map((channel, i) => fakePort(n.id, "out", i, channel)),
]

const fakeLink = (id: number, outPort: number, inPort: number) => ({
  id,
  type: "PipeWire:Interface:Link",
  info: { "output-port-id": outPort, "input-port-id": inPort },
})

const STEREO = ["FL", "FR"]
const graphWith = (nodes: Fake[], extra: object[] = []): Graph =>
  parseGraph([...dump, ...nodes.flatMap(fakeNode), ...extra])

const withDefaultSink = (name: string): Graph =>
  parseGraph(
    dump.map((o) => {
      const meta = o as { type: string; props?: Record<string, unknown>; metadata?: { key: string }[] }
      if (meta.type !== "PipeWire:Interface:Metadata" || meta.props?.["metadata.name"] !== "default") {
        return o
      }
      const metadata = (meta.metadata ?? []).map((e) =>
        e.key === "default.audio.sink" ? { ...e, value: { name } } : e
      )
      return { ...meta, metadata }
    })
  )

const hardware = (id: string, alias: string, devicePwName: string): Bus => ({
  id,
  kind: "hardware",
  alias,
  devicePwName,
  delayMs: 0,
  volume: 100,
  muted: false,
  pinned: true,
})
const virtual = (id: string, alias = ""): Bus => ({ ...hardware(id, alias, ""), kind: "virtual", devicePwName: null })

const realConfig = (): Config => ({
  ...defaultConfig(),
  firstRunDone: true,
  buses: [hardware("A1", "Fone", EDIFIER), hardware("A2", "Caixas", ANALOG), virtual("B2", "Chamada")],
  routes: { system: { A1: true, A2: true }, [SNOWBALL]: { B2: true } },
  order: { inputs: [], apps: [], buses: ["A1", "A2", "B2"] },
  prefs: { ...defaultConfig().prefs, defaultOutput: true, defaultMic: "B2" },
})

const withBuses = (buses: Bus[], over: Partial<Config> = {}): Config => ({ ...defaultConfig(), buses, ...over })

const source = (state: State, id: string): StateSource => {
  const found = state.sources.find((s) => s.id === id)
  assert.ok(found, `source ${id} missing`)
  return found
}
const busOf = (state: State, id: string): StateBus => {
  const found = state.buses.find((b) => b.id === id)
  assert.ok(found, `bus ${id} missing`)
  return found
}

const noDefaults = parseGraph([]).defaults
const isMixerNode = (name: string): boolean => name.startsWith(NODE_PREFIX)

test("holdsDefault finds a configured bus microphone after WirePlumber falls back", () => {
  const defaults = { ...noDefaults, source: INTERNAL_MIC, configuredSource: "sid-mixer.B1.out" }
  assert.equal(holdsDefault(defaults, "source", isMixerNode), true)
})

test("holdsDefault finds a configured system sink after WirePlumber falls back", () => {
  const defaults = { ...noDefaults, sink: ANALOG, configuredSink: "sid-mixer.system" }
  assert.equal(holdsDefault(defaults, "sink", isMixerNode), true)
})

test("holdsDefault uses the current default when no configured default exists", () => {
  const defaults = { ...noDefaults, sink: "sid-mixer.system" }
  assert.equal(holdsDefault(defaults, "sink", isMixerNode), true)
})

test("holdsDefault respects a configured hardware device even when the current default is sid-mixer", () => {
  const defaults = {
    sink: "sid-mixer.system",
    configuredSink: ANALOG,
    source: "sid-mixer.B1.out",
    configuredSource: INTERNAL_MIC,
  }
  assert.equal(holdsDefault(defaults, "sink", isMixerNode), false)
  assert.equal(holdsDefault(defaults, "source", isMixerNode), false)
})

test("holdsDefault can recognize a physical mic chosen by sid-mixer after it is unplugged", () => {
  const defaults = { ...noDefaults, source: INTERNAL_MIC, configuredSource: SNOWBALL }
  assert.equal(
    holdsDefault(defaults, "source", (name) => name === SNOWBALL),
    true
  )
})

test("holdsDefault returns false when both defaults for that kind are absent", () => {
  assert.equal(holdsDefault(noDefaults, "source", isMixerNode), false)
})

test("buildState on the real graph and the test config matches the stored snapshot", () => {
  const graph = parseGraph(dump)
  assert.deepEqual(buildState(graph, realConfig(), runtime), snapshot)
})

test("buildState suggests delays from the real reported latencies", () => {
  const state = buildState(parseGraph(dump), realConfig(), runtime)
  assert.deepEqual(
    state.buses.map((b) => [b.id, b.suggestedDelayMs]),
    [
      ["A1", 0],
      ["A2", 150],
      ["B2", null],
    ]
  )
})

test("buildState labels a bus by id alone or by id and alias", () => {
  const state = buildState(parseGraph(dump), withBuses([virtual("B5"), virtual("B2", "Chamada")]), runtime)
  assert.equal(busOf(state, "B5").label, "B5")
  assert.equal(busOf(state, "B2").label, "B2 · Chamada")
})

test("buildState disables the routes of a bus whose device is absent and brings them back on reconnect", () => {
  const cfg = withBuses([hardware("A1", "Fone", EDIFIER), hardware("A2", "", ABSENT_HEADSET)], {
    routes: { system: { A1: true, A2: true }, [SNOWBALL]: { A2: true } },
  })
  const gone = buildState(parseGraph(dump), cfg, runtime)
  assert.equal(busOf(gone, "A2").connected, false)
  assert.equal(busOf(gone, "A1").connected, true)
  for (const s of gone.sources) {
    assert.equal(s.routes.A2, "disabled", `${s.id} A2`)
    assert.deepEqual(Object.keys(s.routes).sort(), ["A1", "A2"])
  }
  assert.equal(source(gone, "system").routes.A1, "on")
  assert.equal(source(gone, "system").routes.A2, "disabled")

  const headset: Fake = { id: 400, name: ABSENT_HEADSET, mediaClass: "Audio/Sink", in: STEREO }
  const back = buildState(graphWith([headset]), cfg, runtime)
  assert.equal(busOf(back, "A2").connected, true)
  assert.equal(source(back, "system").routes.A2, "on")
  assert.equal(source(back, SNOWBALL).routes.A2, "on")
  assert.equal(source(back, SNOWBALL).routes.A1, "off")
})

test("buildState keeps a virtual bus connected and shows an absent hardware device by its name", () => {
  const cfg = withBuses([hardware("A1", "", ABSENT_HEADSET), virtual("B1")])
  const state = buildState(parseGraph([]), cfg, {
    ...runtime,
    connected: false,
    disconnectedSince: "2026-12-01T10:00:00Z",
  })
  assert.equal(busOf(state, "B1").connected, true)
  assert.equal(busOf(state, "B1").device, null)
  assert.deepEqual(busOf(state, "A1").device, {
    pwName: ABSENT_HEADSET,
    name: ABSENT_HEADSET,
    bluetooth: true,
    profile: null,
    rate: null,
    latencyMs: null,
  })
  assert.deepEqual(state.pipewire, {
    connected: false,
    version: "1.0.5",
    rate: null,
    disconnectedSince: "2026-12-01T10:00:00Z",
  })
})

test("buildState reports the system source as default only when the graph default sink is sid-mixer.system", () => {
  const notDefault = buildState(parseGraph(dump), realConfig(), runtime)
  assert.equal(notDefault.isDefaultOutput, false)
  assert.equal(source(notDefault, "system").detail, "sid-mixer não é o padrão")

  const isDefault = buildState(withDefaultSink("sid-mixer.system"), realConfig(), runtime)
  assert.equal(isDefault.isDefaultOutput, true)
  assert.equal(source(isDefault, "system").detail, "saída padrão do GNOME")
  assert.equal(isDefault.gnomeOutputName, "EDIFIER W800BT Plus")
})

test("buildState gives the pwName of the device GNOME plays on, or the one sid-mixer took over from", () => {
  const live = buildState(parseGraph(dump), realConfig(), runtime)
  assert.equal(live.gnomeOutputPwName, EDIFIER)

  const cfg = realConfig()
  cfg.prefs.previousSink = ANALOG
  assert.equal(buildState(withDefaultSink("sid-mixer.system"), cfg, runtime).gnomeOutputPwName, ANALOG)
  assert.equal(buildState(parseGraph(dump), cfg, runtime).gnomeOutputPwName, EDIFIER)

  assert.equal(buildState(withDefaultSink("sid-mixer.system"), realConfig(), runtime).gnomeOutputPwName, null)
  cfg.prefs.previousSink = ABSENT_HEADSET
  assert.equal(buildState(withDefaultSink("sid-mixer.system"), cfg, runtime).gnomeOutputPwName, null)
  assert.equal(buildState(parseGraph([]), cfg, { ...runtime, connected: false }).gnomeOutputPwName, null)
})

test("buildState names the system source, microphones and apps", () => {
  const cfg = realConfig()
  cfg.sources[SNOWBALL] = { name: "Microfone" }
  const state = buildState(parseGraph(dump), cfg, runtime)
  assert.deepEqual(
    { ...source(state, "system"), routes: {} },
    {
      id: "system",
      kind: "system",
      group: "inputs",
      name: "Som do sistema",
      originalName: "Som do sistema",
      detail: "sid-mixer não é o padrão",
      pwName: "sid-mixer.system",
      connected: true,
      muted: false,
      volume: 100,
      routes: {},
      pinned: true,
      hidden: false,
      rememberRoutes: true,
      rateNote: null,
      isDefaultMic: false,
    }
  )
  const mic = source(state, SNOWBALL)
  assert.deepEqual(
    [mic.kind, mic.group, mic.name, mic.originalName, mic.detail, mic.pwName, mic.connected],
    ["mic", "inputs", "Microfone", "Blue Snowball Mono", "entrada", SNOWBALL, true]
  )
  const chrome = source(state, CHROME)
  assert.deepEqual(
    [chrome.kind, chrome.group, chrome.name, chrome.originalName, chrome.detail, chrome.pwName],
    ["app", "apps", "Google Chrome", "Google Chrome", "Playback", "Google Chrome"]
  )
})

test("buildState falls back to reproduzindo for an app without a media name and marks Bluetooth inputs", () => {
  const nodes: Fake[] = [
    {
      id: 410,
      name: "discord.stream",
      mediaClass: "Stream/Output/Audio",
      out: STEREO,
      props: { "application.name": "Discord" },
    },
    { id: 411, name: "bluez_input.AA.0", mediaClass: "Audio/Source", out: ["MONO"], props: { "device.api": "bluez5" } },
  ]
  const state = buildState(graphWith(nodes), withBuses([]), runtime)
  assert.equal(source(state, "app:Discord").detail, "reproduzindo")
  assert.equal(source(state, "bluez_input.AA.0").detail, "Bluetooth · entrada")
})

test("buildState reads volume and mute from the config first and the live node otherwise", () => {
  const cfg = realConfig()
  cfg.sources[SNOWBALL] = { volume: 0, muted: true }
  cfg.sources.system = { volume: 79 }
  const state = buildState(parseGraph(dump), cfg, runtime)
  assert.equal(source(state, SNOWBALL).volume, 0)
  assert.equal(source(state, SNOWBALL).muted, true)
  assert.equal(source(state, "system").volume, 79)
  assert.equal(source(state, INTERNAL_MIC).muted, false)
})

test("buildState lists a remembered hardware source that is not in the graph as disconnected", () => {
  const cfg = withBuses([virtual("B1")], {
    routes: { "alsa_input.usb-gone": { B1: true }, "alsa_input.unrouted": { B1: false } },
    sources: { "alsa_input.renamed": { name: "Interface" }, "alsa_input.flag-only": { pinned: false } },
  })
  const state = buildState(parseGraph(dump), cfg, runtime)
  const gone = source(state, "alsa_input.usb-gone")
  assert.deepEqual(
    [gone.kind, gone.group, gone.connected, gone.detail, gone.name, gone.routes],
    ["mic", "inputs", false, "desconectado", "alsa_input.usb-gone", { B1: "on" }]
  )
  const renamed = source(state, "alsa_input.renamed")
  assert.deepEqual([renamed.name, renamed.connected, renamed.detail], ["Interface", false, "desconectado"])
  assert.equal(
    state.sources.some((s) => s.id === "alsa_input.unrouted" || s.id === "alsa_input.flag-only"),
    false
  )
})

test("buildState orders saved ids first, drops absent ones and appends new ones", () => {
  const discord: Fake = {
    id: 410,
    name: "discord.stream",
    mediaClass: "Stream/Output/Audio",
    out: STEREO,
    props: { "application.name": "Discord" },
  }
  const cfg = withBuses([virtual("B1"), virtual("B2")], {
    order: { inputs: [SNOWBALL, "alsa_input.gone", "system"], apps: ["app:Spotify", CHROME], buses: ["B2", "B1"] },
  })
  const state = buildState(graphWith([discord]), cfg, runtime)
  assert.deepEqual(state.order, {
    inputs: [SNOWBALL, "system", INTERNAL_MIC],
    apps: [CHROME, "app:Discord"],
    buses: ["B2", "B1"],
  })
})

test("buildState puts the system source first when nothing was ordered yet", () => {
  const state = buildState(parseGraph(dump), withBuses([]), runtime)
  assert.equal(state.order.inputs[0], "system")
  assert.deepEqual([...state.order.inputs].sort(), ["system", INTERNAL_MIC, SNOWBALL].sort())
  assert.deepEqual(state.order.apps, [CHROME])
})

const HFP_NODES: Fake[] = [
  { id: 901, name: "bluez_output.CC_DD.1", mediaClass: "Audio/Sink", in: ["MONO"], props: { "device.id": 900 } },
  { id: 902, name: "bluez_input.CC_DD.0", mediaClass: "Audio/Source", out: ["MONO"], props: { "device.id": 900 } },
  {
    id: 903,
    name: "discord.capture",
    mediaClass: "Stream/Input/Audio",
    in: ["MONO"],
    props: { "application.name": "Discord" },
  },
]
const hfpDevice = (profile: string) => ({
  id: 900,
  type: "PipeWire:Interface:Device",
  info: { props: { "device.api": "bluez5" }, params: { Profile: [{ name: profile }] } },
})
const headsetCfg = () => withBuses([hardware("A1", "Fone", "bluez_output.CC_DD.1")])

test("buildState warns about HFP with the app that holds the headset microphone", () => {
  const capture = fakeLink(950, 9025, 9030)
  const state = buildState(graphWith(HFP_NODES, [hfpDevice("headset-head-unit"), capture]), headsetCfg(), runtime)
  assert.deepEqual(busOf(state, "A1").warning, {
    kind: "hfp",
    byApp: "Discord",
    appSourceId: "app:Discord",
    suggestedMicPwName: SNOWBALL,
    suggestedMicName: "Blue Snowball Mono",
  })
  assert.equal(busOf(state, "A1").device?.profile, "hfp")
})

test("buildState suggests the first connected non-Bluetooth microphone, by the name the person gave it", () => {
  const capture = fakeLink(950, 9025, 9030)
  const cfg = headsetCfg()
  cfg.sources[SNOWBALL] = { name: "Microfone" }
  const named = buildState(graphWith(HFP_NODES, [hfpDevice("headset-head-unit"), capture]), cfg, runtime)
  assert.equal(busOf(named, "A1").warning?.suggestedMicName, "Microfone")

  const usb: Fake = {
    id: 905,
    name: "alsa_input.usb-X",
    mediaClass: "Audio/Source",
    out: ["MONO"],
    props: { "node.description": "Mic USB" },
  }
  const skipsHeadset = buildState(
    parseGraph([...[...HFP_NODES, usb].flatMap(fakeNode), hfpDevice("headset-head-unit"), capture]),
    headsetCfg(),
    runtime
  )
  assert.equal(busOf(skipsHeadset, "A1").warning?.suggestedMicPwName, "alsa_input.usb-X")
  assert.equal(busOf(skipsHeadset, "A1").warning?.suggestedMicName, "Mic USB")

  const noOther = buildState(
    parseGraph([...HFP_NODES.flatMap(fakeNode), hfpDevice("headset-head-unit"), capture]),
    headsetCfg(),
    runtime
  )
  const warning = busOf(noOther, "A1").warning
  assert.equal(warning?.byApp, "Discord")
  assert.equal(warning?.suggestedMicPwName, null)
  assert.equal(warning?.suggestedMicName, null)
})

test("buildState has no app to move when the capturing stream has no application name", () => {
  const anonymous = HFP_NODES.map((n) => (n.id === 903 ? { ...n, props: {} } : n))
  const capture = fakeLink(950, 9025, 9030)
  const state = buildState(graphWith(anonymous, [hfpDevice("headset-head-unit"), capture]), headsetCfg(), runtime)
  assert.equal(busOf(state, "A1").warning?.byApp, "discord.capture")
  assert.equal(busOf(state, "A1").warning?.appSourceId, null)
})

test("buildState has no HFP warning on A2DP or when no app holds the microphone", () => {
  const capture = fakeLink(950, 9025, 9030)
  const a2dp = buildState(graphWith(HFP_NODES, [hfpDevice("a2dp-sink"), capture]), headsetCfg(), runtime)
  assert.equal(busOf(a2dp, "A1").warning, null)
  const idle = buildState(graphWith(HFP_NODES, [hfpDevice("headset-head-unit")]), headsetCfg(), runtime)
  assert.equal(busOf(idle, "A1").warning, null)
})

test("buildState formats a sample-rate note with a decimal comma for devices that are not at 48 kHz", () => {
  const nodes: Fake[] = [
    {
      id: 420,
      name: "alsa_output.cd",
      mediaClass: "Audio/Sink",
      in: STEREO,
      params: { Format: [{ rate: 44100 }] },
    },
    {
      id: 421,
      name: "alsa_input.hires",
      mediaClass: "Audio/Source",
      out: STEREO,
      params: { Format: [{ rate: 96000 }] },
    },
  ]
  const cfg = withBuses([hardware("A1", "", "alsa_output.cd"), hardware("A2", "", EDIFIER), virtual("B1")])
  const state = buildState(graphWith(nodes), cfg, runtime)
  assert.equal(busOf(state, "A1").rateNote, "44,1 kHz → 48 kHz")
  assert.equal(busOf(state, "A2").rateNote, null)
  assert.equal(busOf(state, "B1").rateNote, null)
  assert.equal(source(state, "alsa_input.hires").rateNote, "96 kHz → 48 kHz")
  assert.equal(source(state, SNOWBALL).rateNote, null)
})

test("buildState counts routed sources per bus, leaving the system source out", () => {
  const cfg = realConfig()
  cfg.routes = {
    system: { A1: true, A2: true },
    [SNOWBALL]: { A1: true, B2: true },
    [INTERNAL_MIC]: { A1: true, B2: false },
    [CHROME]: { A1: true },
    "alsa_input.usb-gone": { A1: true },
  }
  const state = buildState(parseGraph(dump), cfg, runtime)
  assert.deepEqual(
    state.buses.map((b) => [b.id, b.sourcesCount]),
    [
      ["A1", 4],
      ["A2", 0],
      ["B2", 1],
    ]
  )
})

test("buildState passes the runtime and preference flags through", () => {
  const cfg = withBuses([virtual("B1"), virtual("B2")], {
    prefs: { ...defaultConfig().prefs, defaultMic: "B2" },
  })
  const state = buildState(parseGraph(dump), cfg, { ...runtime, autostart: false })
  assert.equal(state.version, 1)
  assert.equal(state.firstRun, true)
  assert.equal(state.autostart, false)
  assert.equal(state.defaultMic, "B2")
  assert.deepEqual(
    state.buses.map((b) => b.isDefaultMic),
    [false, true]
  )
  assert.deepEqual(state.pipewire, { connected: true, version: "1.0.5", rate: 48000, disconnectedSince: null })
})

const withDefaultSource = (name: string): Graph =>
  parseGraph(
    dump.map((o) => {
      const meta = o as { type: string; props?: Record<string, unknown>; metadata?: { key: string }[] }
      if (meta.type !== "PipeWire:Interface:Metadata" || meta.props?.["metadata.name"] !== "default") {
        return o
      }
      const metadata = (meta.metadata ?? []).map((e) =>
        e.key === "default.audio.source" ? { ...e, value: { name } } : e
      )
      return { ...meta, metadata }
    })
  )

test("buildState gives the microphone GNOME records from, or the one sid-mixer took over from", () => {
  const live = buildState(parseGraph(dump), realConfig(), runtime)
  assert.equal(live.gnomeInputPwName, SNOWBALL)
  assert.equal(live.gnomeInputName, source(live, SNOWBALL).originalName)

  const cfg = realConfig()
  cfg.prefs.previousSource = INTERNAL_MIC
  const taken = buildState(withDefaultSource("sid-mixer.B2.out"), cfg, runtime)
  assert.equal(taken.gnomeInputPwName, INTERNAL_MIC)
  assert.equal(taken.gnomeInputName, source(taken, INTERNAL_MIC).originalName)
  assert.equal(buildState(parseGraph(dump), cfg, runtime).gnomeInputPwName, SNOWBALL)

  assert.equal(buildState(withDefaultSource("sid-mixer.B2.out"), realConfig(), runtime).gnomeInputPwName, null)
  cfg.prefs.previousSource = "alsa_input.unplugged"
  const gone = buildState(withDefaultSource("sid-mixer.B2.out"), cfg, runtime)
  assert.deepEqual([gone.gnomeInputPwName, gone.gnomeInputName], [null, null])
  const down = buildState(parseGraph([]), cfg, { ...runtime, connected: false })
  assert.deepEqual([down.gnomeInputPwName, down.gnomeInputName], [null, null])
})

const TAP: Fake = {
  id: 904,
  name: "pw-tap",
  mediaClass: "Stream/Input/Audio",
  in: ["MONO"],
  props: { "application.name": METER_APP_NAME },
}

test("buildState does not take sid-mixer's own level meter for the app holding the headset microphone", () => {
  const meter = fakeLink(951, 9025, 9040)
  const capture = fakeLink(950, 9025, 9030)
  const both = buildState(
    graphWith([...HFP_NODES, TAP], [hfpDevice("headset-head-unit"), meter, capture]),
    headsetCfg(),
    runtime
  )
  assert.equal(busOf(both, "A1").warning?.byApp, "Discord")
  const only = buildState(
    graphWith([...HFP_NODES.slice(0, 2), TAP], [hfpDevice("headset-head-unit"), meter]),
    headsetCfg(),
    runtime
  )
  assert.equal(busOf(only, "A1").warning, null)
})

test("buildState does not list the test beep as an app", () => {
  const beep: Fake = {
    id: 700,
    name: "pw-play",
    mediaClass: "Stream/Output/Audio",
    out: STEREO,
    props: { "application.name": BEEP_APP_NAME },
  }
  const state = buildState(graphWith([beep]), realConfig(), runtime)
  assert.deepEqual(
    state.sources.filter((s) => s.kind === "app").map((s) => s.id),
    [CHROME]
  )
  assert.deepEqual(state.order.apps, [CHROME])
})

test("sourceExists knows the system source, present and remembered sources and nothing else", () => {
  const cfg = realConfig()
  cfg.routes["alsa_input.unplugged"] = { A1: true }
  const graph = parseGraph(dump)
  for (const id of ["system", SNOWBALL, INTERNAL_MIC, CHROME, "alsa_input.unplugged"]) {
    assert.equal(sourceExists(graph, cfg, id), true, id)
  }
  for (const id of ["sid-mixer.A1", "A1", "app:Nobody", "bluez_output.00_11_22_33_44_55.1", ""]) {
    assert.equal(sourceExists(graph, cfg, id), false, id)
  }
})

const micConfig = (defaultMic: string | null): Config =>
  withBuses([hardware("A1", "Fone", EDIFIER), virtual("B1", "Stream"), virtual("B2", "Chamada")], {
    prefs: { ...defaultConfig().prefs, defaultMic },
  })

test("a physical mic can be the default mic: only that source is flagged", () => {
  const state = buildState(parseGraph(dump), micConfig(SNOWBALL), runtime)
  assert.equal(state.defaultMic, SNOWBALL)
  assert.deepEqual(
    state.sources.filter((s) => s.isDefaultMic).map((s) => s.id),
    [SNOWBALL]
  )
  assert.deepEqual(
    state.buses.filter((b) => b.isDefaultMic),
    []
  )
})

test("a virtual bus as default mic flags the bus and no source", () => {
  const state = buildState(parseGraph(dump), micConfig("B2"), runtime)
  assert.equal(state.defaultMic, "B2")
  assert.deepEqual(
    state.buses.map((b) => [b.id, b.isDefaultMic]),
    [
      ["A1", false],
      ["B1", false],
      ["B2", true],
    ]
  )
  assert.equal(
    state.sources.some((s) => s.isDefaultMic),
    false
  )
  assert.equal(
    state.sources.some((s) => s.id === "B2"),
    false
  )
})

test("an unplugged default mic stays listed as a disconnected source so the popover can name it", () => {
  const gone = "alsa_input.usb-Rode_NT-USB-00.analog-stereo"
  const state = buildState(parseGraph(dump), micConfig(gone), runtime)
  const entry = source(state, gone)
  assert.equal(entry.connected, false)
  assert.equal(entry.isDefaultMic, true)
  assert.equal(state.defaultMic, gone)
})

test("no default mic: state.defaultMic is null and nothing is flagged", () => {
  const state = buildState(parseGraph(dump), micConfig(null), runtime)
  assert.equal(state.defaultMic, null)
  assert.equal(
    state.sources.some((s) => s.isDefaultMic),
    false
  )
})

const busOut = (id: string): Fake => ({ id: 900, name: `sid-mixer.${id}.out`, mediaClass: "Audio/Source", out: STEREO })

test("resolveDefaultMic returns the node to make the default: a mic source or a virtual bus output", () => {
  const graph = graphWith([busOut("B2")])
  assert.equal(resolveDefaultMic(graph, micConfig(null), SNOWBALL)?.name, SNOWBALL)
  assert.equal(resolveDefaultMic(graph, micConfig(null), "B2")?.name, "sid-mixer.B2.out")
  assert.equal(resolveDefaultMic(graph, micConfig(null), "B1"), undefined)
})

test("resolveDefaultMic: a mic that is not plugged in has no node yet", () => {
  const gone = "alsa_input.usb-Rode_NT-USB-00.analog-stereo"
  const cfg: Config = { ...micConfig(null), sources: { [gone]: { name: "Rode" } } }
  assert.equal(resolveDefaultMic(parseGraph(dump), cfg, gone), undefined)
})

test("resolveDefaultMic rejects what cannot be a microphone, in Brazilian Portuguese", () => {
  const graph = parseGraph(dump)
  const cfg = micConfig(null)
  const why = (id: string): string | undefined => {
    try {
      resolveDefaultMic(graph, cfg, id)
    } catch (error) {
      return (error as Error).message
    }
    return undefined
  }
  const notAMic = "Só microfone ou barramento virtual pode ser o microfone principal"
  assert.equal(why("A1"), notAMic)
  assert.equal(why("system"), notAMic)
  assert.equal(why(CHROME), notAMic)
  assert.equal(why("B7"), "Barramento inexistente")
  assert.equal(why("alsa_input.nope"), "Fonte inexistente")
})

test("defaultMicNode finds the node of the chosen mic or bus, and nothing when unset or absent", () => {
  const graph = graphWith([busOut("B2")])
  assert.equal(defaultMicNode(graph, micConfig(null)), undefined)
  assert.equal(defaultMicNode(graph, micConfig(SNOWBALL))?.name, SNOWBALL)
  assert.equal(defaultMicNode(graph, micConfig("B2"))?.name, "sid-mixer.B2.out")
  assert.equal(defaultMicNode(graph, micConfig("B1")), undefined)
  assert.equal(defaultMicNode(parseGraph(dump), micConfig("alsa_input.nope")), undefined)
})

test("buildState reports hardware controls from its device sink, regardless of the loopback volume", () => {
  const graph = graphWith([
    { id: 71, name: EDIFIER, mediaClass: "Audio/Sink", params: { Props: [{ channelVolumes: [0.216], mute: true }] } },
    {
      id: 210,
      name: "sid-mixer.A1",
      mediaClass: "Audio/Sink",
      params: { Props: [{ channelVolumes: [1], mute: false }] },
    },
  ])
  const state = buildState(graph, realConfig(), runtime)
  assert.equal(busOf(state, "A1").volume, 60)
  assert.equal(busOf(state, "A1").muted, true)
})
