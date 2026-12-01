import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import type { State } from "../../src/core/types.js"
import {
  buildPopoverModel,
  dbToPos,
  formatDb,
  formatStats,
  panelState,
  posToDb,
} from "../../src/extension/viewModel.js"

const root = fileURLToPath(new URL("../../../", import.meta.url))
const fixture = (name: string): State =>
  JSON.parse(readFileSync(`${root}tests/fixtures/state-${name}.json`, "utf8")) as State

test("fader maps -inf..+6 dB to 0..1 and back, one decimal", () => {
  assert.equal(dbToPos(null), 0)
  assert.equal(posToDb(0), null)
  assert.equal(dbToPos(6), 1)
  assert.equal(dbToPos(0), 0.8)
  for (const db of [-24, -12, -6, -1.5, 0, 3.5, 6]) {
    assert.equal(posToDb(dbToPos(db)), db)
  }
  assert.equal(formatDb(null), "-∞")
  assert.equal(formatDb(-22.5), "-22.5")
  assert.equal(formatDb(-0.04), "0.0")
})

test("popover model: system row first, then pinned sources, then pinned buses", () => {
  const model = buildPopoverModel(fixture("default"))
  assert.equal(model.mode, "rows")
  assert.deepEqual(
    model.sections.map((s) => s.label),
    [null, "entrada", "barramentos"]
  )
  const system = model.sections[0]?.rows[0]
  assert.equal(system?.title, "Som do sistema")
  assert.equal(system?.detail, "tocando em A1 e A2")
  assert.deepEqual(
    system?.toggles.map((t) => `${t.busId}:${t.state}`),
    ["A1:on", "A2:on", "B1:off", "B2:off"]
  )
  assert.deepEqual(
    model.sections[2]?.rows.map((r) => r.title),
    ["A1 · Fone", "A2 · Caixas", "B1 · Stream"]
  )
})

test("popover model: system on 3 outputs lists them in a caption; bus detail carries rate note and delay", () => {
  const model = buildPopoverModel(fixture("system3"))
  assert.equal(model.sections[0]?.rows[0]?.detail, "tocando em 3 saídas")
  assert.equal(model.sections[0]?.rows[0]?.caption, "A1 Fone · A2 Caixinha · A3 Fone 2")
  const buses = model.sections[2]?.rows ?? []
  assert.equal(buses[0]?.detail, "HyperX Cloud II · +220 ms")
  assert.equal(buses[1]?.detail, "JBL Go 3 · 44,1 kHz → 48 kHz · +40 ms")
})

test("popover model: first run falls back to the default output and input rows", () => {
  const model = buildPopoverModel(fixture("firstrun"))
  assert.equal(model.mode, "fallback")
  assert.deepEqual(
    model.sections[0]?.rows.map((r) => [r.title, r.detail]),
    [
      ["Saída padrão", "HyperX Cloud II"],
      ["Entrada padrão", "Microfone Blue Yeti"],
    ]
  )
  assert.equal(formatStats(model.stats), "3 fontes · 0 tocando")
})

test("popover footer says how many outputs play together once the system row lists them in a caption", () => {
  assert.equal(formatStats(buildPopoverModel(fixture("system3")).stats), "3 saídas juntas")

  const four = fixture("system3")
  const system = four.sources.find((s) => s.kind === "system")
  assert.ok(system)
  system.routes.B1 = "on"
  assert.equal(formatStats(buildPopoverModel(four).stats), "4 saídas juntas")

  system.routes.A1 = "disabled"
  system.routes.A2 = "off"
  assert.equal(formatStats(buildPopoverModel(four).stats), "4 fontes · 4 tocando")
})

test("popover footer keeps the source count for one or two outputs and in the first-run fallback", () => {
  assert.equal(formatStats(buildPopoverModel(fixture("default")).stats), "8 fontes · 6 tocando")
  const firstRun = fixture("system3")
  firstRun.firstRun = true
  assert.equal(buildPopoverModel(firstRun).mode, "fallback")
  assert.equal(formatStats(buildPopoverModel(firstRun).stats), "4 fontes · 4 tocando")
})

test("panel icon: error when the daemon or PipeWire is down, micmuted when the default mic bus is muted", () => {
  assert.equal(panelState(null), "error")
  assert.equal(panelState(fixture("pwdown")), "error")
  assert.equal(panelState(fixture("default")), "normal")
  const state = fixture("default")
  const mic = state.buses.find((b) => b.id === state.defaultMicBus)
  assert.ok(mic)
  mic.muted = true
  assert.equal(panelState(state), "micmuted")
})

test("embedded icon colours mirror the design tokens", () => {
  const source = readFileSync(`${root}src/extension/icons.ts`, "utf8")
  const tokens = JSON.parse(readFileSync(`${root}src/tokens.json`, "utf8")) as Record<string, string>
  const expected = {
    ink: "color-ink",
    dim: "color-ink-dim",
    faint: "color-ink-faint",
    danger: "color-danger",
    onAccent: "color-on-accent",
  }
  for (const [tone, token] of Object.entries(expected)) {
    const match = new RegExp(`${tone}: "(#[0-9A-Fa-f]{6})"`).exec(source)
    assert.equal(match?.[1]?.toUpperCase(), tokens[token]?.toUpperCase(), tone)
  }
})

test("popover fallback: the default output row only has a fader and mute while sid-mixer is the default output", () => {
  const off = buildPopoverModel(fixture("firstrun")).sections[0]?.rows[0]
  assert.equal(off?.title, "Saída padrão")
  assert.equal(off?.controls, false)
  const on = fixture("firstrun")
  on.isDefaultOutput = true
  assert.equal(buildPopoverModel(on).sections[0]?.rows[0]?.controls, true)
  assert.equal(buildPopoverModel(on).sections[0]?.rows[0]?.targetId, "system")
})

test("popover fallback: the default input row follows GNOME's real default microphone, not the first one found", () => {
  const state = fixture("firstrun")
  const first = state.sources.find((s) => s.kind === "mic")
  assert.ok(first)
  const second = {
    ...first,
    id: "alsa_input.usb-Shure",
    pwName: "alsa_input.usb-Shure",
    name: "Shure SM7B",
    volumeDb: -9,
  }
  state.sources.push(second)
  state.gnomeInputPwName = second.id
  state.gnomeInputName = "Shure SM7B original"
  const row = buildPopoverModel(state).sections[0]?.rows[1]
  assert.equal(row?.title, "Entrada padrão")
  assert.equal(row?.targetId, second.id)
  assert.equal(row?.detail, "Shure SM7B")
  assert.equal(row?.volumeDb, -9)
  assert.equal(row?.controls, true)
})

test("popover fallback: no default input row when GNOME's default microphone is unknown and no mic bus is set", () => {
  const state = fixture("firstrun")
  state.gnomeInputPwName = null
  state.gnomeInputName = null
  assert.deepEqual(
    buildPopoverModel(state).sections[0]?.rows.map((r) => r.title),
    ["Saída padrão"]
  )
})

test("popover fallback: the default input row falls back to the default mic bus only without a known GNOME microphone", () => {
  const state = fixture("default")
  state.firstRun = true
  state.gnomeInputPwName = null
  state.gnomeInputName = null
  const row = buildPopoverModel(state).sections[0]?.rows[1]
  assert.equal(row?.targetId, state.defaultMicBus)
  assert.equal(row?.detail, state.buses.find((b) => b.id === state.defaultMicBus)?.label)
})
