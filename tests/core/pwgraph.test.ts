import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { parseGraph } from "../../src/core/pwgraph.js"

const fixture = new URL("../../../tests/fixtures/pwdump-sid.json", import.meta.url)
const dump: object[] = JSON.parse(readFileSync(fixture, "utf8"))
const graph = parseGraph(dump)

const nodeById = (id: number) => {
  const node = graph.nodes.get(id)
  assert.ok(node, `node ${id} missing from the graph`)
  return node
}

const synthetic = (id: number, props: Record<string, string | number>, params?: Record<string, object[]>) => ({
  id,
  type: "PipeWire:Interface:Node",
  info: { props: { "object.id": id, ...props }, params },
})

test("parses real sinks", () => {
  const bluetooth = nodeById(71)
  assert.deepEqual(
    {
      kind: bluetooth.kind,
      bluetooth: bluetooth.bluetooth,
      profile: bluetooth.profile,
      name: bluetooth.name,
      description: bluetooth.description,
      rate: bluetooth.rate,
      deviceId: bluetooth.deviceId,
    },
    {
      kind: "hw-sink",
      bluetooth: true,
      profile: "a2dp",
      name: "bluez_output.00_11_22_33_44_55.1",
      description: "EDIFIER W800BT Plus",
      rate: 48000,
      deviceId: 70,
    }
  )
  const analog = nodeById(54)
  assert.equal(analog.kind, "hw-sink")
  assert.equal(analog.bluetooth, false)
  assert.equal(analog.profile, null)
})

test("parses a mono microphone as hw-source with a single MONO output port", () => {
  const snowball = nodeById(33)
  assert.equal(snowball.kind, "hw-source")
  assert.deepEqual(
    snowball.ports.out.map((port) => port.channel),
    ["MONO"]
  )
  assert.equal(snowball.ports.in.length, 0)
})

test("parses ports with direction, channel and monitor flag, and links by port id", () => {
  const edifier = nodeById(71)
  assert.deepEqual(
    edifier.ports.in.map((port) => [port.id, port.channel, port.monitor]),
    [
      [79, "FL", false],
      [73, "FR", false],
    ]
  )
  assert.deepEqual(
    edifier.ports.out.map((port) => [port.id, port.channel, port.monitor]),
    [
      [69, "FL", true],
      [80, "FR", true],
    ]
  )
  assert.equal(graph.ports.get(79)?.nodeId, 71)
  assert.deepEqual(graph.links, [
    { id: 86, outPort: 82, inPort: 79 },
    { id: 83, outPort: 84, inPort: 73 },
  ])
})

test("parses app streams", () => {
  const chrome = nodeById(85)
  assert.equal(chrome.kind, "app-stream")
  assert.equal(chrome.appName, "Google Chrome")
  assert.equal(chrome.mediaName, "Playback")
})

test("reads defaults from the default metadata object", () => {
  assert.equal(graph.defaults.sink, "bluez_output.00_11_22_33_44_55.1")
  assert.ok(graph.defaults.source?.endsWith("mono-fallback"))
  assert.equal(graph.defaults.configuredSink, "bluez_output.00_11_22_33_44_55.1")
  assert.ok(graph.defaults.configuredSource?.endsWith("mono-fallback"))
})

test("volume comes from the first channel volume, as a rounded GNOME percent", () => {
  assert.equal(nodeById(71).volume, 94)
  assert.equal(nodeById(71).muted, false)
  assert.equal(nodeById(54).volume, 100)
})

test("latency is the first input port Latency param, quanta plus ns", () => {
  assert.equal(nodeById(71).latencyMs, 171.3)
  assert.equal(nodeById(54).latencyMs, 21.3)
  assert.equal(nodeById(33).latencyMs, null)
})

test("ignores non-audio nodes", () => {
  assert.equal(nodeById(51).kind, "other")
  assert.equal(nodeById(45).kind, "other")
})

test("nodes named sid-mixer.* are kind sid even when they are Audio/Sink", () => {
  const parsed = parseGraph([synthetic(900, { "node.name": "sid-mixer.A1", "media.class": "Audio/Sink" })])
  assert.equal(parsed.nodes.get(900)?.kind, "sid")
})

test("a bluetooth device in the headset-head-unit profile is hfp", () => {
  const device = {
    id: 70,
    type: "PipeWire:Interface:Device",
    info: { props: { "device.api": "bluez5" }, params: { Profile: [{ index: 1, name: "headset-head-unit-msbc" }] } },
  }
  const sink = synthetic(71, { "node.name": "bluez_output.x", "media.class": "Audio/Sink", "device.id": 70 })
  assert.equal(parseGraph([device, sink]).nodes.get(71)?.profile, "hfp")
})

test("a bluetooth node without a device object is still bluetooth when the node says so", () => {
  const sink = synthetic(72, { "node.name": "bluez_output.y", "media.class": "Audio/Sink", "device.api": "bluez5" })
  const node = parseGraph([sink]).nodes.get(72)
  assert.equal(node?.bluetooth, true)
  assert.equal(node?.profile, null)
})
