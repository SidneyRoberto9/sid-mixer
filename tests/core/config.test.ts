import assert from "node:assert/strict"
import { test } from "node:test"
import {
  changeDevice,
  createBus,
  defaultConfig,
  isBusId,
  isCorruptConfig,
  loadConfig,
  nextBusId,
  removeBus,
  renameBus,
  renameSource,
  reorder,
  setBusPinned,
  setDelay,
  setMute,
  setPref,
  setRoute,
  setSourceFlag,
  setVolume,
  validateAlias,
} from "../../src/core/config.js"
import type { Bus, Config } from "../../src/core/types.js"

const deepFreeze = <T>(value: T): T => {
  if (value !== null && typeof value === "object") {
    Object.values(value).forEach(deepFreeze)
    Object.freeze(value)
  }
  return value
}

const bus = (id: string, over: Partial<Bus> = {}): Bus => ({
  id,
  kind: id.startsWith("A") ? "hardware" : "virtual",
  alias: "",
  devicePwName: id.startsWith("A") ? `dev.${id}` : null,
  delayMs: 0,
  volume: 100,
  muted: false,
  pinned: true,
  ...over,
})

const cfgWith = (buses: Bus[], over: Partial<Config> = {}): Config => {
  const base = defaultConfig()
  return deepFreeze({ ...base, buses, order: { ...base.order, buses: buses.map((b) => b.id) }, ...over })
}

const err = (message: string) => ({ name: "Error", message })

test("defaultConfig returns an independent object on every call", () => {
  const a = defaultConfig()
  a.buses.push(bus("A1"))
  a.order.inputs.push("system")
  assert.deepEqual(defaultConfig().buses, [])
  assert.deepEqual(defaultConfig().order, { inputs: [], apps: [], buses: [] })
})

test("loadConfig falls back to defaults for null, garbage and non-object JSON", () => {
  assert.deepEqual(loadConfig(null), defaultConfig())
  assert.deepEqual(loadConfig("{garbage"), defaultConfig())
  assert.deepEqual(loadConfig("[1,2]"), defaultConfig())
  assert.deepEqual(loadConfig("null"), defaultConfig())
})

test("isCorruptConfig tells a file that is there but unreadable from a missing one", () => {
  assert.equal(isCorruptConfig(null), false)
  assert.equal(isCorruptConfig(JSON.stringify(defaultConfig())), false)
  assert.equal(isCorruptConfig("{garbage"), true)
  assert.equal(isCorruptConfig("[1,2]"), true)
})

test("loadConfig round-trips a valid config and drops unknown keys", () => {
  const cfg = cfgWith([bus("A1", { alias: "Fone", delayMs: 220 }), bus("B1", { alias: "Chamada" })], {
    firstRunDone: true,
    routes: { system: { A1: true, B1: false } },
    sources: { system: { name: "Tudo", pinned: true, volume: 87 } },
    order: { inputs: ["system"], apps: ["app:Chrome"], buses: ["A1", "B1"] },
  })
  assert.deepEqual(loadConfig(JSON.stringify(cfg)), cfg)

  const dirty = JSON.parse(JSON.stringify(cfg))
  dirty.extra = 1
  dirty.prefs.extra = 1
  dirty.buses[0].extra = 1
  dirty.sources.system.extra = 1
  assert.deepEqual(loadConfig(JSON.stringify(dirty)), cfg)
})

test("loadConfig repairs broken entries instead of trusting them", () => {
  const cfg = loadConfig(
    JSON.stringify({
      buses: [
        { id: "A1", alias: "Fone", devicePwName: "dev.a1", delayMs: 5000 },
        { id: "A1", alias: "dup", devicePwName: "dev.dup" },
        { id: "Z9", devicePwName: "dev.z9" },
        { id: "A2" },
        { id: "B1", alias: "Chamada", devicePwName: "ignored", delayMs: 300 },
      ],
      routes: { system: { A1: true, B7: true, B1: "yes" } },
      order: { inputs: ["system", 3], apps: [], buses: ["B1", "B9"] },
      prefs: { defaultMicBus: "A1" },
    })
  )
  assert.deepEqual(
    cfg.buses.map((b) => [b.id, b.kind, b.devicePwName, b.delayMs]),
    [
      ["A1", "hardware", "dev.a1", 1000],
      ["B1", "virtual", null, 0],
    ]
  )
  assert.deepEqual(cfg.routes, { system: { A1: true } })
  assert.deepEqual(cfg.order, { inputs: ["system"], apps: [], buses: ["B1", "A1"] })
  assert.equal(cfg.prefs.defaultMic, null)
  assert.equal("defaultMicBus" in cfg.prefs, false)
})

test("loadConfig migrates the old prefs.defaultMicBus to prefs.defaultMic", () => {
  const buses = [{ id: "A1", devicePwName: "dev.a1" }, { id: "B1" }, { id: "B2" }]
  const load = (prefs: object): string | null => loadConfig(JSON.stringify({ buses, prefs })).prefs.defaultMic
  assert.equal(load({ defaultMicBus: "B2" }), "B2")
  assert.equal(load({ defaultMicBus: "B9" }), null)
  assert.equal(load({ defaultMicBus: "A1" }), null)
  assert.equal(load({ defaultMic: "B1", defaultMicBus: "B2" }), "B1")
  assert.equal(load({ defaultMic: null, defaultMicBus: "B2" }), null)
})

test("loadConfig keeps a physical mic as defaultMic and drops bus ids and our own nodes that do not fit", () => {
  const buses = [{ id: "A1", devicePwName: "dev.a1" }, { id: "B1" }]
  const load = (defaultMic: unknown): string | null =>
    loadConfig(JSON.stringify({ buses, prefs: { defaultMic } })).prefs.defaultMic
  assert.equal(load("alsa_input.usb-Blue"), "alsa_input.usb-Blue")
  assert.equal(load("B1"), "B1")
  assert.equal(load("B2"), null)
  assert.equal(load("A1"), null)
  assert.equal(load("sid-mixer.B1.out"), null)
  assert.equal(load(""), null)
  assert.equal(load(7), null)
})

test("loadConfig keeps a source called __proto__ as plain data", () => {
  const cfg = loadConfig('{"sources":{"__proto__":{"pinned":true}}}')
  assert.equal(Object.getPrototypeOf(cfg.sources), Object.prototype)
  assert.deepEqual(Object.keys(cfg.sources), ["__proto__"])
})

test("nextBusId picks the lowest free number of that kind", () => {
  const cfg = cfgWith([bus("A1"), bus("A3"), bus("B1")])
  assert.equal(nextBusId(cfg, "hardware"), "A2")
  assert.equal(nextBusId(cfg, "virtual"), "B2")
})

test("nextBusId refuses a tenth bus of either kind", () => {
  const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9]
  assert.throws(
    () => nextBusId(cfgWith(ids.map((n) => bus(`A${n}`))), "hardware"),
    err("Limite de 9 barramentos físicos")
  )
  assert.throws(
    () => nextBusId(cfgWith(ids.map((n) => bus(`B${n}`))), "virtual"),
    err("Limite de 9 barramentos virtuais")
  )
})

test("validateAlias rejects another bus's alias ignoring case and spaces", () => {
  const cfg = cfgWith([bus("B1", { alias: "Stream" }), bus("B2")])
  assert.deepEqual(validateAlias(cfg, "B2", "stream "), {
    ok: false,
    message: "B1 já se chama Stream. Escolha outro nome.",
  })
  assert.deepEqual(validateAlias(cfg, "B2", "Outro"), { ok: true })
})

test("validateAlias accepts an empty alias and a bus keeping its own alias", () => {
  const cfg = cfgWith([bus("B1", { alias: "Stream" }), bus("B2")])
  assert.deepEqual(validateAlias(cfg, "B2", ""), { ok: true })
  assert.deepEqual(validateAlias(cfg, "B1", "STREAM"), { ok: true })
})

test("createBus appends the bus and its order entry with the lowest free id", () => {
  const cfg = cfgWith([bus("A1"), bus("A3")])
  const next = createBus(cfg, "hardware", "dev.new", "Caixas")
  assert.deepEqual(next.buses.at(-1), bus("A2", { alias: "Caixas", devicePwName: "dev.new" }))
  assert.deepEqual(next.order.buses, ["A1", "A3", "A2"])
  assert.equal(next.firstRunDone, true)
})

test("createBus allows an empty alias and ignores the device for a virtual bus", () => {
  const next = createBus(cfgWith([]), "virtual", "dev.ignored", "")
  assert.deepEqual(next.buses, [bus("B1", { devicePwName: null })])
})

test("createBus rejects a device already used by another bus", () => {
  const cfg = cfgWith([bus("A1", { devicePwName: "dev.edifier" })])
  assert.throws(() => createBus(cfg, "hardware", "dev.edifier", "Outra"), err("Essa saída já é A1"))
})

test("createBus rejects a hardware bus without a device and a duplicate alias", () => {
  assert.throws(() => createBus(cfgWith([]), "hardware", "", "Fone"), err("Escolha uma saída"))
  const cfg = cfgWith([bus("B1", { alias: "Stream" })])
  assert.throws(() => createBus(cfg, "virtual", "", "stream"), err("B1 já se chama Stream. Escolha outro nome."))
})

test("removeBus deletes the bus, its routes and its order entry", () => {
  const cfg = cfgWith([bus("A1"), bus("B1")], { routes: { system: { A1: true, B1: true }, mic: { B1: true } } })
  const next = removeBus(cfg, "B1")
  assert.deepEqual(
    next.buses.map((b) => b.id),
    ["A1"]
  )
  assert.deepEqual(next.routes, { system: { A1: true }, mic: {} })
  assert.deepEqual(next.order.buses, ["A1"])
})

test("removeBus clears the default mic only when that bus was it", () => {
  const cfg = cfgWith([bus("A1"), bus("B1"), bus("B2")], {
    prefs: { ...defaultConfig().prefs, defaultMic: "B2" },
  })
  assert.equal(removeBus(cfg, "B2").prefs.defaultMic, null)
  assert.equal(removeBus(cfg, "B1").prefs.defaultMic, "B2")
  const physical = cfgWith([bus("B1")], { prefs: { ...defaultConfig().prefs, defaultMic: "alsa_input.usb-Blue" } })
  assert.equal(removeBus(physical, "B1").prefs.defaultMic, "alsa_input.usb-Blue")
})

test("removeBus of the last hardware bus stops sid-mixer being the default output", () => {
  const prefs = { ...defaultConfig().prefs, defaultOutput: true, previousSink: "old.sink" }
  const two = cfgWith([bus("A1"), bus("A2")], { prefs })
  assert.equal(removeBus(two, "A1").prefs.defaultOutput, true)
  const next = removeBus(cfgWith([bus("A1"), bus("B1")], { prefs }), "A1")
  assert.equal(next.prefs.defaultOutput, false)
  assert.equal(next.prefs.previousSink, "old.sink")
})

test("removeBus, renameBus, setRoute, setDelay and changeDevice reject an unknown bus", () => {
  const cfg = cfgWith([bus("A1")])
  const unknown = err("Barramento inexistente")
  assert.throws(() => removeBus(cfg, "A2"), unknown)
  assert.throws(() => renameBus(cfg, "A2", "x"), unknown)
  assert.throws(() => setRoute(cfg, "system", "A2", true), unknown)
  assert.throws(() => setDelay(cfg, "A2", 10), unknown)
  assert.throws(() => changeDevice(cfg, "A2", "dev.x"), unknown)
})

test("renameBus stores the trimmed alias and rejects a duplicate", () => {
  const cfg = cfgWith([bus("B1", { alias: "Stream" }), bus("B2")])
  assert.equal(renameBus(cfg, "B2", "  Chamada ").buses[1]?.alias, "Chamada")
  assert.throws(() => renameBus(cfg, "B2", "STREAM"), err("B1 já se chama Stream. Escolha outro nome."))
})

test("renameSource sets a trimmed custom name and an empty one restores the original", () => {
  const cfg = cfgWith([], { sources: { x: { name: "Meu mic", pinned: true } } })
  assert.equal(renameSource(cfg, "y", " Novo ").sources.y?.name, "Novo")
  assert.deepEqual(renameSource(cfg, "x", "").sources.x, { pinned: true })
  assert.deepEqual(renameSource(cfg, "z", "").sources, cfg.sources)
})

test("setRoute stores the flag and keeps the other routes", () => {
  const cfg = cfgWith([bus("A1"), bus("B1")], { routes: { system: { A1: true } } })
  const on = setRoute(cfg, "system", "B1", true)
  assert.deepEqual(on.routes, { system: { A1: true, B1: true } })
  assert.deepEqual(setRoute(on, "system", "A1", false).routes, { system: { A1: false, B1: true } })
  assert.deepEqual(setRoute(cfg, "mic", "A1", true).routes, { system: { A1: true }, mic: { A1: true } })
})

test("setDelay rounds to the 10 ms step and accepts the 0 and 1000 limits", () => {
  const cfg = cfgWith([bus("A1")])
  assert.equal(setDelay(cfg, "A1", 225).buses[0]?.delayMs, 230)
  assert.equal(setDelay(cfg, "A1", 0).buses[0]?.delayMs, 0)
  assert.equal(setDelay(cfg, "A1", 1000).buses[0]?.delayMs, 1000)
})

test("setDelay rejects values outside 0-1000 ms with the UI copy", () => {
  const cfg = cfgWith([bus("A1")])
  assert.throws(
    () => setDelay(cfg, "A1", 1500),
    err("O máximo é 1000 ms. Acima disso o som fica visivelmente fora do vídeo.")
  )
  assert.throws(() => setDelay(cfg, "A1", -10), err("O mínimo é 0 ms"))
  assert.throws(() => setDelay(cfg, "A1", Number.NaN), err("O mínimo é 0 ms"))
})

test("setDelay is refused on a virtual bus", () => {
  assert.throws(() => setDelay(cfgWith([bus("B1")]), "B1", 100), err("Atraso só existe em barramento físico"))
})

test("reorder refuses to move an app into inputs and an input into apps", () => {
  const cfg = cfgWith([], { order: { inputs: ["system"], apps: ["app:Chrome"], buses: [] } })
  assert.throws(() => reorder(cfg, "inputs", ["app:Chrome", "system"]), err("apps ficam no grupo apps"))
  assert.throws(() => reorder(cfg, "apps", ["system", "app:Chrome"]), err("entradas ficam no grupo entradas"))
})

test("reorder tells apps from inputs by the app: prefix when the id is not ordered yet", () => {
  const cfg = cfgWith([])
  assert.deepEqual(reorder(cfg, "apps", ["app:Spotify", "app:Chrome"]).order.apps, ["app:Spotify", "app:Chrome"])
  assert.throws(() => reorder(cfg, "inputs", ["app:Spotify"]), err("apps ficam no grupo apps"))
})

test("reorder keeps omitted ids appended in their previous order and drops repeats", () => {
  const cfg = cfgWith([], { order: { inputs: ["a", "b", "c", "d"], apps: [], buses: [] } })
  assert.deepEqual(reorder(cfg, "inputs", ["c", "a", "c"]).order.inputs, ["c", "a", "b", "d"])
})

test("reorder reorders buses and rejects an unknown bus id", () => {
  const cfg = cfgWith([bus("A1"), bus("A2"), bus("B1")])
  assert.deepEqual(reorder(cfg, "buses", ["B1", "A1"]).order.buses, ["B1", "A1", "A2"])
  assert.throws(() => reorder(cfg, "buses", ["B1", "B7"]), err("Barramento inexistente"))
})

test("setSourceFlag sets one flag and keeps the rest of the source config", () => {
  const cfg = cfgWith([], { sources: { x: { name: "Mic", pinned: false } } })
  assert.deepEqual(setSourceFlag(cfg, "x", "pinned", true).sources.x, { name: "Mic", pinned: true })
  assert.deepEqual(setSourceFlag(cfg, "app:Chrome", "rememberRoutes", true).sources["app:Chrome"], {
    rememberRoutes: true,
  })
})

test("setPref sets a preference and keeps the others", () => {
  const next = setPref(cfgWith([]), "autostart", false)
  assert.deepEqual(next.prefs, { ...defaultConfig().prefs, autostart: false })
  assert.equal(setPref(cfgWith([]), "previousSink", "old.sink").prefs.previousSink, "old.sink")
})

test("setPref accepts a virtual bus or a physical mic id as default mic, or null", () => {
  const cfg = cfgWith([bus("A1"), bus("B1")])
  assert.equal(setPref(cfg, "defaultMic", "B1").prefs.defaultMic, "B1")
  assert.equal(setPref(cfg, "defaultMic", "alsa_input.usb-Blue").prefs.defaultMic, "alsa_input.usb-Blue")
  assert.equal(setPref(setPref(cfg, "defaultMic", "B1"), "defaultMic", null).prefs.defaultMic, null)
  assert.throws(() => setPref(cfg, "defaultMic", "B2"), err("Barramento inexistente"))
  const notAMic = err("Só microfone ou barramento virtual pode ser o microfone principal")
  assert.throws(() => setPref(cfg, "defaultMic", "A1"), notAMic)
  assert.throws(() => setPref(cfg, "defaultMic", "sid-mixer.B1.out"), notAMic)
})

test("changeDevice swaps the device and keeps alias, delay and routes", () => {
  const cfg = cfgWith([bus("A1", { alias: "Fone", delayMs: 220 })], { routes: { system: { A1: true } } })
  const next = changeDevice(cfg, "A1", "dev.new")
  assert.deepEqual(next.buses[0], bus("A1", { alias: "Fone", delayMs: 220, devicePwName: "dev.new" }))
  assert.deepEqual(next.routes, cfg.routes)
  assert.deepEqual(changeDevice(cfg, "A1", "dev.A1"), cfg)
})

test("changeDevice rejects a device used by another bus, an empty device and a virtual bus", () => {
  const cfg = cfgWith([bus("A1"), bus("A2"), bus("B1")])
  assert.throws(() => changeDevice(cfg, "A2", "dev.A1"), err("Essa saída já é A1"))
  assert.throws(() => changeDevice(cfg, "A2", ""), err("Escolha uma saída"))
  assert.throws(() => changeDevice(cfg, "B1", "dev.x"), err("Barramento virtual não tem saída para trocar"))
})

test("reducers return new configs and leave a deeply frozen input untouched", () => {
  const cfg = cfgWith([bus("A1"), bus("B1")], {
    routes: { system: { A1: true } },
    sources: { x: { name: "Mic" } },
    order: { inputs: ["system"], apps: [], buses: ["A1", "B1"] },
  })
  const before = JSON.stringify(cfg)
  const results = [
    createBus(cfg, "hardware", "dev.new", "Novo"),
    removeBus(cfg, "B1"),
    renameBus(cfg, "B1", "Chamada"),
    renameSource(cfg, "x", ""),
    setRoute(cfg, "system", "B1", true),
    setDelay(cfg, "A1", 100),
    reorder(cfg, "inputs", ["system"]),
    setSourceFlag(cfg, "x", "hidden", true),
    setPref(cfg, "autostart", false),
    changeDevice(cfg, "A1", "dev.other"),
    setVolume(cfg, "A1", 60),
    setVolume(cfg, "x", 60),
    setMute(cfg, "A1", true),
    setMute(cfg, "x", true),
    setBusPinned(cfg, "A1", false),
  ]
  assert.equal(JSON.stringify(cfg), before)
  for (const next of results) {
    assert.notEqual(next, cfg)
  }
})

test("loadConfig migrates old dB values, including silence, and prefers a saved percent", () => {
  const cfg = loadConfig(
    JSON.stringify({
      buses: [
        { id: "A1", devicePwName: "sink", volumeDb: -12.5 },
        { id: "B1", volumeDb: null },
        { id: "B2", volume: 150, volumeDb: -6 },
        { id: "B3" },
      ],
      sources: { system: { volumeDb: 0 }, mic: { volumeDb: null }, app: { volumeDb: 6 }, unset: {} },
    })
  )
  assert.deepEqual(
    cfg.buses.map((bus) => bus.volume),
    [62, 0, 150, 100]
  )
  assert.deepEqual(cfg.sources, { system: { volume: 100 }, mic: { volume: 0 }, app: { volume: 126 }, unset: {} })
  assert.equal(JSON.stringify(cfg).includes("volumeDb"), false)
})

test("setVolume stores integer percentages on a bus and on a source", () => {
  const cfg = cfgWith([bus("A1")], { sources: { x: { name: "Mic" } } })
  for (const percent of [0, 60, 100, 150]) {
    assert.equal(setVolume(cfg, "A1", percent).buses[0]?.volume, percent)
    assert.deepEqual(setVolume(cfg, "x", percent).sources.x, { name: "Mic", volume: percent })
  }
})

test("setVolume rejects an unknown bus and values outside the integer percent range", () => {
  const cfg = cfgWith([bus("A1")])
  assert.throws(() => setVolume(cfg, "B4", 0), err("Barramento inexistente"))
  for (const percent of [-1, 151, 60.5, Number.NaN, Infinity]) {
    assert.throws(() => setVolume(cfg, "A1", percent), err("O volume vai de 0% a 150%"))
  }
})

test("setMute mutes a bus and a source and rejects an unknown bus", () => {
  const cfg = cfgWith([bus("A1")])
  assert.equal(setMute(cfg, "A1", true).buses[0]?.muted, true)
  assert.equal(setMute(setMute(cfg, "A1", true), "A1", false).buses[0]?.muted, false)
  assert.equal(setMute(cfg, "system", true).sources.system?.muted, true)
  assert.throws(() => setMute(cfg, "A2", true), err("Barramento inexistente"))
})

test("setBusPinned pins and unpins a bus and rejects an unknown bus", () => {
  const cfg = cfgWith([bus("A1"), bus("B1")])
  const unpinned = setBusPinned(cfg, "B1", false)
  assert.deepEqual(
    unpinned.buses.map((b) => b.pinned),
    [true, false]
  )
  assert.equal(setBusPinned(unpinned, "B1", true).buses[1]?.pinned, true)
  assert.throws(() => setBusPinned(cfg, "B3", false), err("Barramento inexistente"))
})

test("isBusId tells bus-shaped ids from source ids", () => {
  for (const id of ["A1", "B9"]) {
    assert.equal(isBusId(id), true, id)
  }
  for (const id of ["system", "A0", "A10", "C1", "app:A1", "sid-mixer.A1", ""]) {
    assert.equal(isBusId(id), false, id)
  }
})

test("createBus rejects a kind that is neither hardware nor virtual", () => {
  assert.throws(() => createBus(cfgWith([]), "wireless" as never, "dev.X", ""), err("Tipo de barramento inválido"))
  assert.throws(() => createBus(cfgWith([]), "" as never, "", ""), err("Tipo de barramento inválido"))
})

test("names and aliases are capped at 64 characters, counting emoji once", () => {
  const long = "x".repeat(65)
  const limit = "x".repeat(64)
  const tooLong = err("Nome muito longo (máximo 64 caracteres)")
  assert.throws(() => createBus(cfgWith([]), "virtual", "", long), tooLong)
  assert.equal(createBus(cfgWith([]), "virtual", "", limit).buses[0]?.alias, limit)
  assert.equal(createBus(cfgWith([]), "virtual", "", "🎧".repeat(64)).buses[0]?.alias, "🎧".repeat(64))
  assert.throws(() => renameBus(cfgWith([bus("B1")]), "B1", long), tooLong)
  assert.throws(() => renameSource(cfgWith([]), "app:Chrome", long), tooLong)
  assert.equal(renameSource(cfgWith([]), "app:Chrome", limit).sources["app:Chrome"]?.name, limit)
  assert.deepEqual(validateAlias(cfgWith([bus("B1")]), "B1", long), { ok: false, message: tooLong.message })
  assert.deepEqual(validateAlias(cfgWith([bus("B1")]), "B1", limit), { ok: true })
})

test("previousSink and previousSource never keep one of sid-mixer's own nodes", () => {
  const cfg = cfgWith([], { prefs: { ...defaultConfig().prefs, previousSink: "real.sink" } })
  assert.equal(setPref(cfg, "previousSink", "sid-mixer.system").prefs.previousSink, "real.sink")
  assert.equal(setPref(cfg, "previousSource", "sid-mixer.B1.out").prefs.previousSource, null)
  assert.equal(setPref(cfg, "previousSource", "real.mic").prefs.previousSource, "real.mic")
  assert.equal(setPref(cfg, "previousSink", null).prefs.previousSink, null)
  const polluted = JSON.stringify({ prefs: { previousSink: "sid-mixer.system", previousSource: "real.mic" } })
  assert.deepEqual(
    [loadConfig(polluted).prefs.previousSink, loadConfig(polluted).prefs.previousSource],
    [null, "real.mic"]
  )
})
