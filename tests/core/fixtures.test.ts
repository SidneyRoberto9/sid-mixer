import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import type { State } from "../../src/core/types.js"

const dir = fileURLToPath(new URL("../../../tests/fixtures/", import.meta.url))
const files = readdirSync(dir).filter((f) => /^state-.+\.json$/.test(f))

const TOP =
  "version pipewire firstRun isDefaultOutput gnomeOutputName gnomeOutputPwName gnomeInputName gnomeInputPwName defaultMic autostart sources buses order"
const WARNING = "kind byApp appSourceId suggestedMicPwName suggestedMicName"
const SOURCE =
  "id kind group name originalName detail pwName connected muted volume routes pinned hidden rememberRoutes rateNote isDefaultMic"
const BUS =
  "id kind alias label device connected muted volume delayMs suggestedDelayMs isDefaultMic pinned sourcesCount warning rateNote"
const keys = (list: string): string[] => list.split(" ").sort()

test("there is at least one state-*.json fixture", () => {
  assert.ok(files.length >= 6)
})

for (const file of files) {
  test(`${file} matches the State contract`, () => {
    const state = JSON.parse(readFileSync(dir + file, "utf8")) as State
    assert.deepEqual(Object.keys(state).sort(), keys(TOP))

    const busIds = new Set(state.buses.map((b) => b.id))
    assert.equal(busIds.size, state.buses.length, "bus ids are unique")
    for (const bus of state.buses) {
      assert.deepEqual(Object.keys(bus).sort(), keys(BUS), `bus ${bus.id}`)
      if (bus.warning !== null) {
        assert.deepEqual(Object.keys(bus.warning).sort(), keys(WARNING), `warning of ${bus.id}`)
      }
    }
    for (const source of state.sources) {
      assert.deepEqual(Object.keys(source).sort(), keys(SOURCE), `source ${source.id}`)
      assert.deepEqual(Object.keys(source.routes).sort(), [...busIds].sort(), `routes of ${source.id}`)
    }

    for (const { id, volume } of [...state.buses, ...state.sources]) {
      assert.ok(Number.isInteger(volume) && volume >= 0 && volume <= 150, `volume of ${id}`)
    }

    const flagged = [
      ...state.sources.filter((s) => s.isDefaultMic).map((s) => s.id),
      ...state.buses.filter((b) => b.isDefaultMic).map((b) => b.id),
    ]
    assert.deepEqual(flagged, state.defaultMic === null ? [] : [state.defaultMic])
    if (state.defaultMic !== null) {
      const owner = [
        ...state.sources.filter((s) => s.kind === "mic"),
        ...state.buses.filter((b) => b.kind === "virtual"),
      ]
      assert.ok(
        owner.some((o) => o.id === state.defaultMic),
        "defaultMic names a mic source or a virtual bus"
      )
    }
  })
}
