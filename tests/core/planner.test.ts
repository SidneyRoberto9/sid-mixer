import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { defaultConfig } from "../../src/core/config.js"
import {
  adoptHardwareBuses,
  adoptSystemOutput,
  beepTargets,
  captureStreams,
  planLinks,
  planReconcile,
  suggestDelays,
  volumeNodes,
} from "../../src/core/planner.js"
import { parseGraph } from "../../src/core/pwgraph.js"
import type { Bus, Config } from "../../src/core/types.js"
import { BEEP_APP_NAME } from "../../src/core/types.js"

const fixture = new URL("../../../tests/fixtures/pwdump-sid.json", import.meta.url)
const dump: object[] = JSON.parse(readFileSync(fixture, "utf8"))

const EDIFIER = "bluez_output.00_11_22_33_44_55.1"
const ANALOG = "alsa_output.pci-0000_04_00.6.analog-stereo"
const SNOWBALL = "alsa_input.usb-MICE_MICROPHONE_USB_MICROPHONE_201308-00.mono-fallback"
const INTERNAL_MIC = "alsa_input.pci-0000_04_00.6.analog-stereo"
const CHROME = "app:Google Chrome"

type Fake = {
  id: number
  name: string
  mediaClass: string
  in?: string[]
  out?: string[]
  props?: Record<string, string>
  params?: Record<string, object[]>
}

const portId = (nodeId: number, direction: "in" | "out", index: number): number =>
  nodeId * 10 + (direction === "in" ? 0 : 5) + index

const fakePort = (nodeId: number, direction: "in" | "out", index: number, channel: string) => ({
  id: portId(nodeId, direction, index),
  type: "PipeWire:Interface:Port",
  info: {
    direction: direction === "in" ? "input" : "output",
    props: { "node.id": nodeId, "audio.channel": channel },
  },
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
const SID_NODES: Fake[] = [
  { id: 200, name: "sid-mixer.system", mediaClass: "Audio/Sink", in: STEREO },
  { id: 201, name: "sid-mixer.system.out", mediaClass: "Stream/Output/Audio", out: STEREO },
  { id: 210, name: "sid-mixer.A1", mediaClass: "Audio/Sink", in: STEREO },
  { id: 211, name: "sid-mixer.A1.out", mediaClass: "Stream/Output/Audio", out: STEREO },
  { id: 220, name: "sid-mixer.B2", mediaClass: "Audio/Sink", in: STEREO },
  { id: 221, name: "sid-mixer.B2.out", mediaClass: "Audio/Source", out: STEREO },
  { id: 230, name: "sid-mixer.B3", mediaClass: "Audio/Sink", in: ["MONO"] },
  { id: 250, name: "sid-mixer.A2", mediaClass: "Audio/Sink", in: STEREO },
  { id: 251, name: "sid-mixer.A2.out", mediaClass: "Stream/Output/Audio", out: STEREO },
]

const graphWith = (nodes: Fake[], links: object[] = []) => parseGraph([...dump, ...nodes.flatMap(fakeNode), ...links])

const hardware = (id: string, devicePwName: string): Bus => ({
  id,
  kind: "hardware",
  alias: "",
  devicePwName,
  delayMs: 0,
  volume: 100,
  muted: false,
  pinned: true,
})
const virtual = (id: string): Bus => ({ ...hardware(id, ""), kind: "virtual", devicePwName: null })

const BUSES = [hardware("A1", EDIFIER), hardware("A2", ANALOG), virtual("B2"), virtual("B3")]
const cfgWith = (routes: Config["routes"], buses: Bus[] = BUSES): Config => ({ ...defaultConfig(), buses, routes })

type Pair = [number, number]
const sorted = (pairs: Pair[]): Pair[] => [...pairs].sort((a, b) => a[0] - b[0] || a[1] - b[1])

test("planLinks links a MONO source to both FL and FR of a stereo bus", () => {
  const plan = planLinks(graphWith(SID_NODES), cfgWith({ [SNOWBALL]: { B2: true } }))
  assert.deepEqual(sorted(plan.add), [
    [62, portId(220, "in", 0)],
    [62, portId(220, "in", 1)],
  ])
  assert.deepEqual(plan.remove, [])
})

test("planLinks links a stereo source to a MONO bus through FL and FR", () => {
  const plan = planLinks(graphWith(SID_NODES), cfgWith({ [INTERNAL_MIC]: { B3: true } }))
  assert.deepEqual(sorted(plan.add), [
    [60, portId(230, "in", 0)],
    [61, portId(230, "in", 0)],
  ])
})

test("planLinks matches channels by name for the system source", () => {
  const plan = planLinks(graphWith(SID_NODES), cfgWith({ system: { A1: true } }))
  assert.deepEqual(sorted(plan.add), [
    [portId(201, "out", 0), portId(210, "in", 0)],
    [portId(201, "out", 1), portId(210, "in", 1)],
  ])
})

test("planLinks falls back to port index when channel names do not match", () => {
  const aux: Fake = { id: 240, name: "alsa_input.aux", mediaClass: "Audio/Source", out: ["AUX0", "AUX1"] }
  const plan = planLinks(graphWith([...SID_NODES, aux]), cfgWith({ "alsa_input.aux": { A1: true } }))
  assert.deepEqual(sorted(plan.add), [
    [portId(240, "out", 0), portId(210, "in", 0)],
    [portId(240, "out", 1), portId(210, "in", 1)],
  ])
})

test("planLinks routes an app source from every stream of that app", () => {
  const plan = planLinks(graphWith(SID_NODES), cfgWith({ [CHROME]: { A1: true } }))
  assert.deepEqual(sorted(plan.add), [
    [82, portId(210, "in", 0)],
    [84, portId(210, "in", 1)],
  ])
})

test("planLinks adds nothing for a route to a bus whose device is absent", () => {
  const offline = hardware("A3", "bluez_output.AA_BB_CC_DD_EE_FF.1")
  const nodes: Fake[] = [...SID_NODES, { id: 260, name: "sid-mixer.A3", mediaClass: "Audio/Sink", in: STEREO }]
  const plan = planLinks(graphWith(nodes), cfgWith({ system: { A3: true } }, [...BUSES, offline]))
  assert.deepEqual(plan.add, [])
})

test("planLinks does not re-add a link that already exists", () => {
  const existing = fakeLink(900, portId(201, "out", 0), portId(210, "in", 0))
  const plan = planLinks(graphWith(SID_NODES, [existing]), cfgWith({ system: { A1: true } }))
  assert.deepEqual(plan.add, [[portId(201, "out", 1), portId(210, "in", 1)]])
  assert.deepEqual(plan.remove, [])
})

const BUSY_LINKS = [
  fakeLink(900, 82, portId(200, "in", 0)),
  fakeLink(901, 62, portId(220, "in", 0)),
  fakeLink(902, portId(211, "out", 0), 79),
  fakeLink(903, 60, 56),
]

test("planLinks removes stale bus links and unlinks a routed app from the system sink", () => {
  const graph = graphWith(SID_NODES, BUSY_LINKS)
  const plan = planLinks(graph, cfgWith({ [CHROME]: { A1: true }, [SNOWBALL]: { B2: false } }))
  assert.deepEqual([...plan.remove].sort(), [900, 901])
})

test("planLinks never removes a link that does not end in a sid-mixer sink", () => {
  const graph = graphWith(SID_NODES, BUSY_LINKS)
  const plan = planLinks(graph, cfgWith({ [CHROME]: { A1: true } }))
  for (const untouched of [86, 83, 902, 903]) {
    assert.ok(!plan.remove.includes(untouched), `link ${untouched} must stay`)
  }
})

test("planLinks leaves an app with no routes on the system sink", () => {
  const graph = graphWith(SID_NODES, BUSY_LINKS)
  const plan = planLinks(graph, cfgWith({}))
  assert.ok(!plan.remove.includes(900))
})

// Chrome (node 85, ports 82 FL / 84 FR) in the real dump is linked to the EDIFIER and sid-mixer is not the default.
// These graphs drop those two links and make sid-mixer.system GNOME's default sink, as when the app runs through it.
const CHROME_LINKS = [83, 86]
const asSidDefault = (o: object): object => {
  const meta = o as { type: string; props?: Record<string, unknown>; metadata?: { key: string }[] }
  if (meta.type !== "PipeWire:Interface:Metadata" || meta.props?.["metadata.name"] !== "default") {
    return o
  }
  const metadata = (meta.metadata ?? []).map((e) =>
    e.key === "default.audio.sink" ? { ...e, value: { name: "sid-mixer.system" } } : e
  )
  return { ...meta, metadata }
}
const sidDefaultGraph = (links: object[] = [], defaultIsSid = true) =>
  parseGraph([
    ...dump
      .filter((o) => !CHROME_LINKS.includes((o as { id: number }).id))
      .map((o) => (defaultIsSid ? asSidDefault(o) : o)),
    ...SID_NODES.flatMap(fakeNode),
    ...links,
  ])
const CHROME_TO_SYSTEM: Pair[] = [
  [82, portId(200, "in", 0)],
  [84, portId(200, "in", 1)],
]

test("planLinks puts an app back on the system sink when its last route goes off", () => {
  const stale = [fakeLink(901, 82, portId(210, "in", 0)), fakeLink(902, 84, portId(210, "in", 1))]
  const plan = planLinks(sidDefaultGraph(stale), cfgWith({ [CHROME]: { A1: false } }))
  assert.deepEqual([...plan.remove].sort(), [901, 902])
  assert.deepEqual(sorted(plan.add), CHROME_TO_SYSTEM)
})

test("planLinks links an unrouted app that is not linked anywhere to the system sink", () => {
  const plan = planLinks(sidDefaultGraph(), cfgWith({}))
  assert.deepEqual(sorted(plan.add), CHROME_TO_SYSTEM)
  assert.deepEqual(plan.remove, [])
})

test("planLinks does not put an app on the system sink while it is routed or already linked somewhere", () => {
  const routed = planLinks(sidDefaultGraph(), cfgWith({ [CHROME]: { A1: true } }))
  assert.deepEqual(sorted(routed.add), [
    [82, portId(210, "in", 0)],
    [84, portId(210, "in", 1)],
  ])
  const onSystem = [fakeLink(900, 82, portId(200, "in", 0)), fakeLink(903, 84, portId(200, "in", 1))]
  assert.deepEqual(planLinks(sidDefaultGraph(onSystem), cfgWith({})).add, [])
  assert.deepEqual(planLinks(parseGraph(dump), cfgWith({})).add, [])
})

test("planLinks leaves an unlinked app alone while sid-mixer is not GNOME's default output", () => {
  assert.deepEqual(planLinks(sidDefaultGraph([], false), cfgWith({})).add, [])
})

test("captureStreams finds the recording streams of an app and not its playback streams", () => {
  const nodes: Fake[] = [
    { id: 500, name: "discord.capture", mediaClass: "Stream/Input/Audio", in: ["MONO"] },
    { id: 501, name: "discord.capture2", mediaClass: "Stream/Input/Audio", in: ["MONO"] },
    { id: 502, name: "discord.playback", mediaClass: "Stream/Output/Audio", out: STEREO },
    { id: 503, name: "obs.capture", mediaClass: "Stream/Input/Audio", in: ["MONO"] },
  ]
  const named = nodes.map((n) => ({ ...n, props: { "application.name": n.name.split(".")[0] ?? "" } }))
  const graph = parseGraph([...named.flatMap(fakeNode)])
  assert.deepEqual(
    captureStreams(graph, "app:discord").map((node) => node.id),
    [500, 501]
  )
  assert.deepEqual(captureStreams(graph, "app:nobody"), [])
})

test("planReconcile lists every bus whose loopback does not exist yet", () => {
  const plan = planReconcile(parseGraph(dump), cfgWith({}))
  assert.deepEqual(plan, { createBuses: ["A1", "A2", "B2", "B3"], destroyNodes: [], restartBuses: [] })
})

test("planReconcile does not create a hardware bus while its device is absent", () => {
  const offline = hardware("A3", "bluez_output.AA_BB_CC_DD_EE_FF.1")
  const plan = planReconcile(parseGraph(dump), cfgWith({}, [offline]))
  assert.deepEqual(plan.createBuses, [])
})

test("planReconcile destroys the higher id of duplicated sid-mixer nodes, once", () => {
  const twin: Fake = { id: 300, name: "sid-mixer.A1", mediaClass: "Audio/Sink", in: STEREO }
  const plan = planReconcile(graphWith([...SID_NODES, twin]), cfgWith({}))
  assert.deepEqual(plan.destroyNodes, [300])
  assert.deepEqual(plan.createBuses, [])
})

test("planReconcile destroys sid-mixer nodes that match no bus and keeps the system pair", () => {
  const stale: Fake[] = [
    { id: 310, name: "sid-mixer.A7", mediaClass: "Audio/Sink", in: STEREO },
    { id: 311, name: "sid-mixer.A7.out", mediaClass: "Stream/Output/Audio", out: STEREO },
  ]
  const plan = planReconcile(graphWith([...SID_NODES, ...stale]), cfgWith({}))
  assert.deepEqual(plan.destroyNodes, [310, 311])
})

const OUT_TO_EDIFIER = fakeLink(910, portId(211, "out", 0), 79)

test("planReconcile restarts a bus whose loopback lost its device link and the device is back", () => {
  const plan = planReconcile(graphWith(SID_NODES), cfgWith({}))
  assert.deepEqual(plan.restartBuses, ["A1", "A2"])
})

test("planReconcile leaves a bus alone while its loopback is linked to the configured device", () => {
  const withBoth = [OUT_TO_EDIFIER, fakeLink(911, portId(251, "out", 0), 56)]
  const plan = planReconcile(graphWith(SID_NODES, withBoth), cfgWith({}))
  assert.deepEqual(plan.restartBuses, [])
})

test("planReconcile restarts a bus whose device changed", () => {
  const links = [OUT_TO_EDIFIER, fakeLink(911, portId(251, "out", 0), 56)]
  const changed = [hardware("A1", ANALOG), hardware("A2", EDIFIER), virtual("B2"), virtual("B3")]
  const plan = planReconcile(graphWith(SID_NODES, links), cfgWith({}, changed))
  assert.deepEqual(plan.restartBuses, ["A1", "A2"])
})

test("planReconcile does not restart a bus while its device is still absent", () => {
  const gone = hardware("A3", "bluez_output.AA_BB_CC_DD_EE_FF.1")
  const nodes: Fake[] = [
    { id: 320, name: "sid-mixer.A3", mediaClass: "Audio/Sink", in: STEREO },
    { id: 321, name: "sid-mixer.A3.out", mediaClass: "Stream/Output/Audio", out: STEREO },
  ]
  const plan = planReconcile(graphWith(nodes), cfgWith({}, [gone]))
  assert.deepEqual(plan.restartBuses, [])
})

test("suggestDelays puts the slowest bus at 0 and delays the faster ones", () => {
  const buses = [
    { id: "A1", kind: "hardware", connected: true, latencyMs: 12 },
    { id: "A3", kind: "hardware", connected: true, latencyMs: 232 },
    { id: "A2", kind: "hardware", connected: true, latencyMs: null },
  ] as const
  assert.deepEqual(suggestDelays([...buses]), { A1: 220, A3: 0, A2: null })
})

test("suggestDelays gives a single bus 0", () => {
  assert.deepEqual(suggestDelays([{ id: "A1", kind: "hardware", connected: true, latencyMs: 171.3 }]), { A1: 0 })
})

test("suggestDelays uses the real EDIFIER and analog latencies", () => {
  const graph = parseGraph(dump)
  const edifier = graph.nodes.get(71)?.latencyMs
  const analog = graph.nodes.get(54)?.latencyMs
  assert.equal(edifier, 171.3)
  assert.equal(analog, 21.3)
  const hw = (id: string, latencyMs: number | null) => ({ id, kind: "hardware" as const, connected: true, latencyMs })
  assert.deepEqual(suggestDelays([hw("A1", edifier ?? null), hw("A2", analog ?? null)]), { A1: 0, A2: 150 })
})

test("suggestDelays skips virtual buses and gives a disconnected bus null", () => {
  const plan = suggestDelays([
    { id: "A1", kind: "hardware", connected: true, latencyMs: 100 },
    { id: "A2", kind: "hardware", connected: false, latencyMs: 400 },
    { id: "B1", kind: "virtual", connected: true, latencyMs: null },
  ])
  assert.deepEqual(plan, { A1: 0, A2: null })
})

// A level-meter tap (Gst pipewiresrc) is a Stream/Input/Audio node fed by the app's output ports.
const TAP: Fake = {
  id: 600,
  name: "pw-tap",
  mediaClass: "Stream/Input/Audio",
  in: STEREO,
  props: { "application.name": "sid-mixer meter" },
}
const CHROME_TAPPED = [fakeLink(950, 82, portId(600, "in", 0)), fakeLink(951, 84, portId(600, "in", 1))]
const withTap = (links: object[]) =>
  parseGraph([
    ...dump.filter((o) => !CHROME_LINKS.includes((o as { id: number }).id)).map((o) => asSidDefault(o)),
    ...[...SID_NODES, TAP].flatMap(fakeNode),
    ...links,
  ])

test("planLinks puts an app back on the system sink even while a level meter taps it", () => {
  const stale = [fakeLink(901, 82, portId(210, "in", 0)), fakeLink(902, 84, portId(210, "in", 1))]
  const plan = planLinks(withTap([...stale, ...CHROME_TAPPED]), cfgWith({ [CHROME]: { A1: false } }))
  assert.deepEqual([...plan.remove].sort(), [901, 902])
  assert.deepEqual(sorted(plan.add), CHROME_TO_SYSTEM)
  assert.deepEqual(sorted(planLinks(withTap(CHROME_TAPPED), cfgWith({})).add), CHROME_TO_SYSTEM)
})

test("planLinks leaves an app that really is on a sink alone while it is also tapped", () => {
  const onSystem = [fakeLink(900, 82, portId(200, "in", 0)), fakeLink(903, 84, portId(200, "in", 1))]
  assert.deepEqual(planLinks(withTap([...onSystem, ...CHROME_TAPPED]), cfgWith({})).add, [])
})

// The test beep: a pw-play stream the daemon starts straight into each bus sink.
const BEEP: Fake = {
  id: 700,
  name: "pw-play",
  mediaClass: "Stream/Output/Audio",
  out: STEREO,
  props: { "application.name": BEEP_APP_NAME },
}
const BEEP_INTO_A1 = [fakeLink(970, portId(700, "out", 0), portId(210, "in", 0))]

test("planLinks keeps the test beep linked into a bus sink, while any other unplanned link there is cut", () => {
  const stranger = fakeLink(971, 82, portId(210, "in", 0))
  const plan = planLinks(graphWith([...SID_NODES, BEEP], [...BEEP_INTO_A1, stranger]), cfgWith({}))
  assert.deepEqual(plan.remove, [971])
})

test("planLinks does not put the test beep on the system sink", () => {
  const graph = parseGraph([
    ...dump.filter((o) => !CHROME_LINKS.includes((o as { id: number }).id)).map((o) => asSidDefault(o)),
    ...[...SID_NODES, BEEP].flatMap(fakeNode),
  ])
  assert.deepEqual(sorted(planLinks(graph, cfgWith({})).add), CHROME_TO_SYSTEM)
})

const OFFLINE = hardware("A3", "bluez_output.AA_BB_CC_DD_EE_FF.1")

test("planLinks keeps an app on the system sink while its only routes go to a disconnected bus", () => {
  const cfg = cfgWith({ [CHROME]: { A3: true } }, [...BUSES, OFFLINE])
  assert.deepEqual(sorted(planLinks(sidDefaultGraph(), cfg).add), CHROME_TO_SYSTEM)
  const onSystem = [fakeLink(900, 82, portId(200, "in", 0)), fakeLink(903, 84, portId(200, "in", 1))]
  assert.deepEqual(planLinks(sidDefaultGraph(onSystem), cfg).remove, [])
})

test("planLinks still moves an app off the system sink when one of its routes reaches a connected bus", () => {
  const cfg = cfgWith({ [CHROME]: { A3: true, A1: true } }, [...BUSES, OFFLINE])
  const onSystem = [fakeLink(900, 82, portId(200, "in", 0)), fakeLink(903, 84, portId(200, "in", 1))]
  assert.deepEqual([...planLinks(sidDefaultGraph(onSystem), cfg).remove].sort(), [900, 903])
})

test("planLinks cuts every unplanned link from a sid-mixer output into a sid-mixer input", () => {
  const loops = [
    fakeLink(960, portId(211, "out", 0), portId(200, "in", 0)),
    fakeLink(961, portId(221, "out", 0), portId(210, "in", 0)),
    fakeLink(962, portId(201, "out", 0), portId(200, "in", 1)),
    fakeLink(963, portId(251, "out", 0), portId(210, "in", 1)),
  ]
  const planned = fakeLink(964, portId(201, "out", 0), portId(210, "in", 0))
  const toDevice = fakeLink(965, portId(211, "out", 0), 79)
  const plan = planLinks(graphWith(SID_NODES, [...loops, planned, toDevice]), cfgWith({ system: { A1: true } }))
  assert.deepEqual([...plan.remove].sort(), [960, 961, 962, 963])
})

test("beepTargets lists the sink of every connected hardware bus and nothing else", () => {
  assert.deepEqual(beepTargets(graphWith(SID_NODES), cfgWith({})), ["sid-mixer.A1", "sid-mixer.A2"])
  const withOffline = cfgWith({}, [...BUSES, OFFLINE])
  assert.deepEqual(beepTargets(graphWith(SID_NODES), withOffline), ["sid-mixer.A1", "sid-mixer.A2"])
  const noA1Sink = SID_NODES.filter((n) => n.id !== 210)
  assert.deepEqual(beepTargets(graphWith(noA1Sink), cfgWith({})), ["sid-mixer.A2"])
  assert.deepEqual(beepTargets(graphWith(SID_NODES), cfgWith({}, [virtual("B2")])), [])
})

const systemNode = (volume: number, mute: boolean): Fake => ({
  id: 200,
  name: "sid-mixer.system",
  mediaClass: "Audio/Sink",
  in: STEREO,
  params: { Props: [{ channelVolumes: [volume, volume], mute }] },
})
const withSystem = (volume: number, mute: boolean) =>
  graphWith([systemNode(volume, mute), ...SID_NODES.filter((n) => n.id !== 200)])

test("adoptSystemOutput takes a volume or mute set from outside into the config", () => {
  const cfg = cfgWith({})
  const volume = adoptSystemOutput(withSystem(0.5, false), cfg)
  assert.equal(volume.sources.system?.volume, 79)
  assert.equal(volume.sources.system?.muted, undefined)
  const muted = adoptSystemOutput(withSystem(1, true), cfg)
  assert.equal(muted.sources.system?.muted, true)
  assert.equal(muted.sources.system?.volume, undefined)
  assert.equal(adoptSystemOutput(withSystem(0, false), cfg).sources.system?.volume, 0)
})

test("adoptSystemOutput changes nothing when the node already matches the config or is absent", () => {
  const cfg = cfgWith({})
  assert.equal(adoptSystemOutput(withSystem(1, false), cfg), cfg)
  assert.equal(adoptSystemOutput(withSystem(0.9885, false), cfg), cfg, "rounds to the same percent")
  const set = { ...cfg, sources: { system: { volume: 79, muted: true } } }
  assert.equal(adoptSystemOutput(withSystem(0.5, true), set), set)
  assert.equal(adoptSystemOutput(parseGraph(dump), cfg), cfg)
  const silent = { ...cfg, sources: { system: { volume: 0 } } }
  assert.equal(adoptSystemOutput(withSystem(0, false), silent), silent)
})

test("volume and mute targets map to the hardware sink, virtual sink, system, mic, and all playback streams", () => {
  const graph = graphWith([
    ...SID_NODES,
    {
      id: 901,
      name: "chrome.second",
      mediaClass: "Stream/Output/Audio",
      props: { "application.name": "Google Chrome" },
    },
  ])
  const cfg = cfgWith({})
  assert.deepEqual(
    volumeNodes(graph, cfg, "A1").map((node) => node.id),
    [71]
  )
  assert.deepEqual(
    volumeNodes(graph, cfg, "B2").map((node) => node.id),
    [220]
  )
  assert.deepEqual(
    volumeNodes(graph, cfg, "system").map((node) => node.id),
    [200]
  )
  assert.deepEqual(
    volumeNodes(graph, cfg, SNOWBALL).map((node) => node.id),
    [33]
  )
  assert.deepEqual(
    volumeNodes(graph, cfg, CHROME).map((node) => node.id),
    [85, 901]
  )
})

test("hardware buses adopt external device volume and mute while keeping virtual and disconnected buses", () => {
  const graph = graphWith([
    ...SID_NODES,
    {
      id: 71,
      name: EDIFIER,
      mediaClass: "Audio/Sink",
      params: { Props: [{ channelVolumes: [0.216], mute: true }] },
    },
  ])
  const cfg = cfgWith({}, [...BUSES, hardware("A3", "off")])
  const adopted = adoptHardwareBuses(graph, cfg)
  assert.deepEqual(
    adopted.buses.map(({ volume, muted }) => [volume, muted]),
    [
      [60, true],
      [100, false],
      [100, false],
      [100, false],
      [100, false],
    ]
  )
  assert.equal(adoptHardwareBuses(graph, adopted), adopted)

  const held = adoptHardwareBuses(graph, cfg, (id, field) => id === "A1" && field === "volume")
  assert.equal(held.buses[0]?.volume, 100)
  assert.equal(held.buses[0]?.muted, true)
})
