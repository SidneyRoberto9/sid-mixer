import assert from "node:assert/strict"
import { test } from "node:test"
import { parseGraph } from "../../src/core/pwgraph.js"
import { applyBatch, type RawObject, syncMetadata, touchesGraph } from "../../src/core/pwview.js"

const META = "PipeWire:Interface:Metadata"

// A "default" metadata object as pw-dump prints it: only the entries it lists.
const defaults = (entries: Record<string, string>): RawObject => ({
  id: 36,
  type: META,
  props: { "metadata.name": "default" },
  metadata: Object.entries(entries).map(([key, name]) => ({
    subject: 0,
    key,
    type: "Spa:String:JSON",
    value: { name },
  })),
})

const viewOf = (...batches: RawObject[][]): Map<number, RawObject> => {
  const view = new Map<number, RawObject>()
  for (const batch of batches) {
    applyBatch(view, batch)
  }
  return view
}

const sinkOf = (view: Map<number, RawObject>) => parseGraph([...view.values()]).defaults

const FULL = {
  "default.audio.sink": "bluez_output.x.1",
  "default.audio.source": "alsa_input.mic",
  "default.configured.audio.sink": "sid-mixer.system",
}

test("a pw-dump update lists only the changed keys: the rest of the metadata stays", () => {
  const view = viewOf([defaults(FULL)], [defaults({ "default.audio.sink": "sid-mixer.system" })])
  assert.equal(sinkOf(view).sink, "sid-mixer.system")
  assert.equal(sinkOf(view).source, "alsa_input.mic")
  assert.equal(sinkOf(view).configuredSink, "sid-mixer.system")
})

test("a removal drops the object", () => {
  const view = viewOf([defaults(FULL)], [{ id: 36, info: null }])
  assert.equal(sinkOf(view).sink, null)
})

// PipeWire 1.0.5 does not forward a metadata change to a listener that is already bound while another client's bind
// is pending (module-metadata: `impl->pending == 0 || d->pong_seq != 0`), and pw-dump never reports a deleted key.
// The long-lived monitor therefore keeps the old value forever; a fresh read of the metadata is the truth.
test("a fresh metadata read heals an update the monitor never received", () => {
  const view = viewOf([defaults(FULL)])
  assert.equal(sinkOf(view).sink, "bluez_output.x.1")
  const changed = syncMetadata(view, [defaults({ ...FULL, "default.audio.sink": "sid-mixer.system" })])
  assert.equal(changed, true)
  assert.equal(sinkOf(view).sink, "sid-mixer.system")
})

test("a fresh metadata read forgets a key PipeWire deleted", () => {
  const view = viewOf([defaults(FULL)])
  const { "default.audio.source": _gone, ...rest } = FULL
  assert.equal(syncMetadata(view, [defaults(rest)]), true)
  assert.equal(sinkOf(view).source, null)
  assert.equal(sinkOf(view).sink, "bluez_output.x.1")
})

test("a fresh metadata read that says the same thing changes nothing, whatever the key order", () => {
  const view = viewOf([defaults(FULL)], [defaults({ "default.audio.sink": "bluez_output.x.1" })])
  const reordered = Object.fromEntries(Object.entries(FULL).reverse())
  assert.equal(syncMetadata(view, [defaults(reordered)]), false)
})

test("a fresh metadata read leaves every other object alone", () => {
  const node: RawObject = { id: 7, type: "PipeWire:Interface:Node", info: {} }
  const view = viewOf([defaults(FULL), node])
  syncMetadata(view, [defaults(FULL)])
  assert.equal(view.get(7), node)
})

// Every pw-dump or wpctl run is a new Client: its add and its removal must not cost a full pass.
test("a batch of objects the graph ignores, or their removal, does not touch the graph", () => {
  const client: RawObject = { id: 90, type: "PipeWire:Interface:Client", info: {} }
  const node: RawObject = { id: 7, type: "PipeWire:Interface:Node", info: {} }
  const view = viewOf([defaults(FULL), node, client])
  assert.equal(touchesGraph(view, [client]), false)
  assert.equal(touchesGraph(view, [{ id: 90, info: null }]), false)
  assert.equal(touchesGraph(view, [{ id: 91, info: null }]), false)
  assert.equal(touchesGraph(view, [client, node]), true)
  assert.equal(touchesGraph(view, [{ id: 7, info: null }]), true)
  assert.equal(touchesGraph(view, [defaults({ "default.audio.sink": "x" })]), true)
})
