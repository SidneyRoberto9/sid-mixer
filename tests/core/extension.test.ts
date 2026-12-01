import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import type { State } from "../../src/core/types.js"
import { formatPercent, percentToPosition, positionToPercent } from "../../src/extension/format.js"
import {
  buildPopoverModel,
  faderGeometry,
  faderPositionAt,
  formatStats,
  panelState,
  steppedVolume,
  volumeSendDelay,
} from "../../src/extension/viewModel.js"

const root = fileURLToPath(new URL("../../../", import.meta.url))
const fixture = (name: string): State =>
  JSON.parse(readFileSync(`${root}tests/fixtures/state-${name}.json`, "utf8")) as State

test("fader drag maps the thumb travel to integer percentages", () => {
  assert.equal(percentToPosition(100), 2 / 3)
  assert.equal(formatPercent(60), "60%")
  assert.equal(faderPositionAt(-10, 252), 0)
  assert.equal(faderPositionAt(250, 252), 1)
  assert.equal(faderPositionAt(5, 12), 0)
  for (let percent = 0; percent <= 150; percent++) {
    const x = 6 + (240 * percent) / 150
    assert.equal(positionToPercent(faderPositionAt(x, 252)), percent)
  }
  assert.equal(positionToPercent(faderPositionAt(103, 252)), 61)
})

test("fader wheel and key steps clamp to the percentage range", () => {
  assert.equal(steppedVolume(99, 1, "arrow"), 100)
  assert.equal(steppedVolume(100, -1, "arrow"), 99)
  assert.equal(steppedVolume(100, 1, "scroll"), 101)
  assert.equal(steppedVolume(100, -1, "scroll"), 99)
  assert.equal(steppedVolume(98, 1, "shift-scroll"), 103)
  assert.equal(steppedVolume(100, -1, "shift-scroll"), 95)
  assert.equal(steppedVolume(95, 1, "page"), 105)
  assert.equal(steppedVolume(100, -1, "page"), 90)
  assert.equal(steppedVolume(149, 1, "page"), 150)
  assert.equal(steppedVolume(3, -1, "shift-scroll"), 0)
})

test("drag writes can start immediately and then wait until 50 ms after the last send", () => {
  assert.equal(volumeSendDelay(100, -Infinity), 0)
  assert.equal(volumeSendDelay(100, 100), 50)
  assert.equal(volumeSendDelay(149.2, 100), 1)
  assert.equal(volumeSendDelay(150, 100), 0)
  assert.equal(volumeSendDelay(200, 100), 0)
})

test("fader geometry keeps the thumb inside the track and splits fill at 100 percent", () => {
  const geometry = (percent: number) => faderGeometry(252, 20, percentToPosition(percent))
  assert.deepEqual(geometry(0), {
    thumbX: 0,
    thumbY: 2,
    trackY: 8,
    notchX: 166,
    notchY: 7,
    normalWidth: 0,
    warnX: 166,
    warnWidth: 0,
  })
  assert.equal(geometry(60).normalWidth, 102)
  assert.equal(geometry(60).warnWidth, 0)
  assert.equal(geometry(100).normalWidth, 166)
  assert.equal(geometry(100).warnWidth, 0)
  assert.equal(geometry(125).normalWidth, 166)
  assert.equal(geometry(125).warnWidth, 40)
  assert.equal(geometry(150).thumbX, 240)
  assert.equal(geometry(150).warnWidth, 80)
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
  const mic = state.sources.find((s) => s.id === state.defaultMic)
  assert.ok(mic)
  mic.muted = true
  assert.equal(panelState(state), "micmuted")
  const bus = fixture("system3")
  const virtual = bus.buses.find((b) => b.id === bus.defaultMic)
  assert.ok(virtual)
  virtual.muted = true
  assert.equal(panelState(bus), "micmuted")
})

test("embedded icon colours mirror the design tokens", () => {
  const source = readFileSync(`${root}src/extension/icons.ts`, "utf8")
  const tokens = JSON.parse(readFileSync(`${root}src/tokens.json`, "utf8")) as Record<string, string>
  const expected = {
    ink: "color-ink",
    dim: "color-ink-dim",
    faint: "color-ink-faint",
    danger: "color-danger",
    accent: "color-accent",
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
    volume: 71,
  }
  state.sources.push(second)
  state.gnomeInputPwName = second.id
  state.gnomeInputName = "Shure SM7B original"
  const row = buildPopoverModel(state).sections[0]?.rows[1]
  assert.equal(row?.title, "Entrada padrão")
  assert.equal(row?.targetId, second.id)
  assert.equal(row?.detail, "Shure SM7B")
  assert.equal(row?.volume, 71)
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
  const state = fixture("system3")
  state.firstRun = true
  state.gnomeInputPwName = null
  state.gnomeInputName = null
  const row = buildPopoverModel(state).sections[0]?.rows[1]
  assert.equal(row?.targetId, state.defaultMic)
  assert.equal(row?.detail, state.buses.find((b) => b.id === state.defaultMic)?.label)
})

test("popover fallback: without a known GNOME microphone the main mic is a physical one", () => {
  const state = fixture("default")
  state.firstRun = true
  state.gnomeInputPwName = null
  state.gnomeInputName = null
  const row = buildPopoverModel(state).sections[0]?.rows[1]
  assert.equal(row?.targetId, state.defaultMic)
  assert.equal(row?.detail, state.sources.find((s) => s.id === state.defaultMic)?.name)
})

test("popover: the entrada section starts with the mic selector, mics first, then virtual buses, current checked", () => {
  const state = fixture("default")
  const section = buildPopoverModel(state).sections.find((s) => s.label === "entrada")
  const selector = section?.selector
  assert.ok(selector)
  assert.equal(selector.title, "Microfone principal")
  assert.equal(selector.current, "Microfone Blue Yeti")
  assert.deepEqual(
    selector.options.map((o) => [o.group, o.label, o.checked, o.disabled, o.detail]),
    [
      ["microfones", "Microfone Blue Yeti", true, false, null],
      ["microfones", "Fifine K669B USB Microphone Analog Stereo", false, true, "desconectado"],
      ["barramentos virtuais", "B1 · Stream", false, false, "virtual"],
      ["barramentos virtuais", "B2 · Chamada", false, false, "virtual"],
    ]
  )
})

test("popover: a virtual bus as main mic is the current choice and the other options stay unchecked", () => {
  const selector = buildPopoverModel(fixture("system3")).sections.find((s) => s.label === "entrada")?.selector
  assert.equal(selector?.current, "B1 · Chamada")
  assert.deepEqual(
    selector?.options.filter((o) => o.checked).map((o) => o.id),
    ["B1"]
  )
})

test("popover: no main mic set shows GNOME's microphone name, or Nenhum, and checks nothing", () => {
  const state = fixture("default")
  state.defaultMic = null
  for (const s of state.sources) {
    s.isDefaultMic = false
  }
  const selector = () => buildPopoverModel(state).sections.find((s) => s.label === "entrada")?.selector
  assert.equal(selector()?.current, "Microfone Blue Yeti")
  assert.equal(
    selector()?.options.some((o) => o.checked),
    false
  )
  state.gnomeInputName = null
  assert.equal(selector()?.current, "Nenhum")
})

test("popover: the main mic row and bus row carry the principal flag, no 'microfone padrão' in the bus detail", () => {
  const state = fixture("default")
  const rows = buildPopoverModel(state).sections.flatMap((s) => s.rows)
  assert.deepEqual(
    rows.filter((r) => r.principal).map((r) => r.targetId),
    [state.defaultMic]
  )
  const bus = fixture("system3")
  const busRows = buildPopoverModel(bus).sections.flatMap((s) => s.rows)
  assert.deepEqual(
    busRows.filter((r) => r.principal).map((r) => r.targetId),
    ["B1"]
  )
  assert.equal(
    busRows.some((r) => r.detail.includes("padrão")),
    false
  )
})

test("popover: a state without mics or virtual buses has no selector", () => {
  const state = fixture("default")
  state.sources = state.sources.filter((s) => s.kind !== "mic")
  state.buses = state.buses.filter((b) => b.kind !== "virtual")
  assert.equal(buildPopoverModel(state).sections.find((s) => s.label === "entrada")?.selector ?? null, null)
})
