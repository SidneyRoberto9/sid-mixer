import { MAX_VOLUME_PERCENT } from "./format.js"
import { linearToPercent } from "./spa.js"
import {
  type Bus,
  type BusKind,
  type Config,
  NODE_PREFIX,
  type OrderGroup,
  type Prefs,
  type SourceConfig,
  type SourceGroup,
} from "./types.js"

const MAX_BUSES = 9
const MAX_NAME_LENGTH = 64
const MAX_DELAY_MS = 1000
const DELAY_STEP_MS = 10
const BUS_ID = /^([AB])[1-9]$/
const ID_PREFIX: Record<BusKind, string> = { hardware: "A", virtual: "B" }
const LIMIT_MESSAGE: Record<BusKind, string> = {
  hardware: "Limite de 9 barramentos físicos",
  virtual: "Limite de 9 barramentos virtuais",
}
const WRONG_GROUP_MESSAGE: Record<SourceGroup, string> = {
  inputs: "apps ficam no grupo apps",
  apps: "entradas ficam no grupo entradas",
}
const UNKNOWN_BUS = "Barramento inexistente"
const BAD_KIND = "Tipo de barramento inválido"
const NAME_TOO_LONG = `Nome muito longo (máximo ${MAX_NAME_LENGTH} caracteres)`
const PICK_OUTPUT = "Escolha uma saída"
export const NOT_A_MIC = "Só microfone ou barramento virtual pode ser o microfone principal"

export type AliasCheck = { ok: true } | { ok: false; message: string }

export const defaultConfig = (): Config => ({
  version: 1,
  firstRunDone: false,
  buses: [],
  routes: {},
  sources: {},
  order: { inputs: [], apps: [], buses: [] },
  prefs: { defaultOutput: false, defaultMic: null, autostart: true, previousSink: null, previousSource: null },
})

type Rec = Record<string, unknown>

const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v)
const entriesOf = (v: unknown): [string, unknown][] => (isRec(v) ? Object.entries(v) : [])
const uniq = <T>(xs: T[]): T[] => [...new Set(xs)]
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? uniq(v.filter((x): x is string => typeof x === "string")) : []
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === "boolean" ? v : fallback)
const isVolume = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_VOLUME_PERCENT

const parseVolume = ({ volume, volumeDb }: Rec): number | undefined => {
  if (isVolume(volume)) {
    return volume
  }
  if (volumeDb === null) {
    return 0
  }
  return typeof volumeDb === "number" && Number.isFinite(volumeDb) ? linearToPercent(10 ** (volumeDb / 20)) : undefined
}

export const validateVolume = (percent: number): void => {
  if (!isVolume(percent)) {
    throw new Error("O volume vai de 0% a 150%")
  }
}
const snapDelay = (ms: number): number => Math.round(ms / DELAY_STEP_MS) * DELAY_STEP_MS
const clampDelay = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(MAX_DELAY_MS, Math.max(0, snapDelay(v))) : 0
const normAlias = (alias: string): string => alias.trim().replace(/\s+/g, " ").toLowerCase()
const tooLong = (name: string): boolean => [...name.trim()].length > MAX_NAME_LENGTH
// previousSink/previousSource remember what GNOME had before sid-mixer: never one of our own nodes.
const isOwnNode = (value: unknown): boolean => typeof value === "string" && value.startsWith(NODE_PREFIX)

// Ids shaped like a bus (A1..A9, B1..B9) always mean a bus: the reducers answer for them, never the source list.
export const isBusId = (id: string): boolean => BUS_ID.test(id)

const kindOfId = (id: string): BusKind | null => {
  const match = BUS_ID.exec(id)
  if (match === null) {
    return null
  }
  return match[1] === "A" ? "hardware" : "virtual"
}

const parseBus = (raw: unknown): Bus | null => {
  if (!isRec(raw) || typeof raw.id !== "string") {
    return null
  }
  const kind = kindOfId(raw.id)
  const device = typeof raw.devicePwName === "string" ? raw.devicePwName : ""
  if (kind === null || (kind === "hardware" && device === "")) {
    return null
  }
  return {
    id: raw.id,
    kind,
    alias: typeof raw.alias === "string" ? raw.alias : "",
    devicePwName: kind === "hardware" ? device : null,
    delayMs: kind === "hardware" ? clampDelay(raw.delayMs) : 0,
    volume: parseVolume(raw) ?? 100,
    muted: raw.muted === true,
    pinned: raw.pinned !== false,
  }
}

const parseBuses = (raw: unknown): Bus[] =>
  (Array.isArray(raw) ? raw : [])
    .map(parseBus)
    .filter((bus): bus is Bus => bus !== null)
    .filter((bus, i, all) => all.findIndex((other) => other.id === bus.id) === i)

const parseSource = (raw: Rec): SourceConfig => {
  const out: SourceConfig = {}
  if (typeof raw.name === "string" && raw.name !== "") {
    out.name = raw.name
  }
  for (const flag of ["pinned", "hidden", "rememberRoutes", "muted"] as const) {
    const value = raw[flag]
    if (typeof value === "boolean") {
      out[flag] = value
    }
  }
  const volume = parseVolume(raw)
  if (volume !== undefined) {
    out.volume = volume
  }
  return out
}

const parseRoutes = (raw: unknown, busIds: Set<string>): Config["routes"] =>
  Object.fromEntries(
    entriesOf(raw)
      .filter(([, routes]) => isRec(routes))
      .map(([sourceId, routes]) => [
        sourceId,
        Object.fromEntries(entriesOf(routes).filter(([busId, on]) => busIds.has(busId) && typeof on === "boolean")),
      ])
  ) as Config["routes"]

const parseSources = (raw: unknown): Config["sources"] =>
  Object.fromEntries(
    entriesOf(raw)
      .filter(([, source]) => isRec(source))
      .map(([sourceId, source]) => [sourceId, parseSource(source as Rec)])
  )

const parseOrder = (raw: unknown, buses: Bus[]): Config["order"] => {
  const order = isRec(raw) ? raw : {}
  const busIds = buses.map((bus) => bus.id)
  return {
    inputs: strings(order.inputs),
    apps: strings(order.apps),
    buses: uniq([...strings(order.buses).filter((id) => busIds.includes(id)), ...busIds]),
  }
}

// A bus id must name an existing virtual bus; anything else is a mic source id (checked against the graph by the daemon).
const parseDefaultMic = (value: unknown, buses: Bus[]): string | null => {
  if (typeof value !== "string" || value === "" || isOwnNode(value)) {
    return null
  }
  if (isBusId(value)) {
    return buses.some((bus) => bus.id === value && bus.kind === "virtual") ? value : null
  }
  return value
}

const parsePrefs = (raw: unknown, buses: Bus[]): Prefs => {
  const prefs = isRec(raw) ? raw : {}
  const defaults = defaultConfig().prefs
  // Files from before the physical mic could be chosen carry the bus id as prefs.defaultMicBus.
  const mic = "defaultMic" in prefs ? prefs.defaultMic : prefs.defaultMicBus
  return {
    defaultOutput: bool(prefs.defaultOutput, defaults.defaultOutput),
    defaultMic: parseDefaultMic(mic, buses),
    autostart: bool(prefs.autostart, defaults.autostart),
    previousSink: typeof prefs.previousSink === "string" && !isOwnNode(prefs.previousSink) ? prefs.previousSink : null,
    previousSource:
      typeof prefs.previousSource === "string" && !isOwnNode(prefs.previousSource) ? prefs.previousSource : null,
  }
}

// Text that is there but is no config object: the daemon sets it aside instead of saving defaults over it.
export const isCorruptConfig = (json: string | null): boolean => {
  if (json === null) {
    return false
  }
  try {
    return !isRec(JSON.parse(json))
  } catch {
    return true
  }
}

export const loadConfig = (json: string | null): Config => {
  if (json === null) {
    return defaultConfig()
  }
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    return defaultConfig()
  }
  if (!isRec(raw)) {
    return defaultConfig()
  }
  const buses = parseBuses(raw.buses)
  return {
    version: 1,
    firstRunDone: raw.firstRunDone === true,
    buses,
    routes: parseRoutes(raw.routes, new Set(buses.map((bus) => bus.id))),
    sources: parseSources(raw.sources),
    order: parseOrder(raw.order, buses),
    prefs: parsePrefs(raw.prefs, buses),
  }
}

const findBus = (cfg: Config, busId: string): Bus => {
  const found = cfg.buses.find((bus) => bus.id === busId)
  if (found === undefined) {
    throw new Error(UNKNOWN_BUS)
  }
  return found
}

const patchBus = (cfg: Config, busId: string, patch: Partial<Bus>): Config => ({
  ...cfg,
  buses: cfg.buses.map((bus) => (bus.id === busId ? { ...bus, ...patch } : bus)),
})

const patchSource = (cfg: Config, sourceId: string, patch: SourceConfig): Config => ({
  ...cfg,
  sources: { ...cfg.sources, [sourceId]: { ...cfg.sources[sourceId], ...patch } },
})

const assertDeviceFree = (cfg: Config, pwName: string, busId: string): void => {
  if (pwName === "") {
    throw new Error(PICK_OUTPUT)
  }
  const owner = cfg.buses.find((bus) => bus.id !== busId && bus.devicePwName === pwName)
  if (owner !== undefined) {
    throw new Error(`Essa saída já é ${owner.id}`)
  }
}

export const nextBusId = (cfg: Config, kind: BusKind): string => {
  const taken = new Set(cfg.buses.map((bus) => bus.id))
  for (let n = 1; n <= MAX_BUSES; n++) {
    const id = `${ID_PREFIX[kind]}${n}`
    if (!taken.has(id)) {
      return id
    }
  }
  throw new Error(LIMIT_MESSAGE[kind])
}

export const validateAlias = (cfg: Config, busId: string, alias: string): AliasCheck => {
  if (tooLong(alias)) {
    return { ok: false, message: NAME_TOO_LONG }
  }
  const wanted = normAlias(alias)
  const clash = wanted === "" ? undefined : cfg.buses.find((bus) => bus.id !== busId && normAlias(bus.alias) === wanted)
  if (clash !== undefined) {
    return { ok: false, message: `${clash.id} já se chama ${clash.alias}. Escolha outro nome.` }
  }
  return { ok: true }
}

const assertAlias = (cfg: Config, busId: string, alias: string): void => {
  const check = validateAlias(cfg, busId, alias)
  if (!check.ok) {
    throw new Error(check.message)
  }
}

export const createBus = (cfg: Config, kind: BusKind, devicePwName: string, alias: string): Config => {
  if (kind !== "hardware" && kind !== "virtual") {
    throw new Error(BAD_KIND)
  }
  const id = nextBusId(cfg, kind)
  if (kind === "hardware") {
    assertDeviceFree(cfg, devicePwName, id)
  }
  assertAlias(cfg, id, alias)
  const created: Bus = {
    id,
    kind,
    alias: alias.trim(),
    devicePwName: kind === "hardware" ? devicePwName : null,
    delayMs: 0,
    volume: 100,
    muted: false,
    pinned: true,
  }
  return {
    ...cfg,
    firstRunDone: true,
    buses: [...cfg.buses, created],
    order: { ...cfg.order, buses: [...cfg.order.buses, id] },
  }
}

// previousSink/previousSource are kept on purpose: the daemon restores them after this reducer ran.
export const removeBus = (cfg: Config, busId: string): Config => {
  const removed = findBus(cfg, busId)
  const buses = cfg.buses.filter((bus) => bus.id !== busId)
  const lastHardware = removed.kind === "hardware" && !buses.some((bus) => bus.kind === "hardware")
  return {
    ...cfg,
    buses,
    routes: Object.fromEntries(
      Object.entries(cfg.routes).map(([sourceId, routes]) => [
        sourceId,
        Object.fromEntries(Object.entries(routes).filter(([id]) => id !== busId)),
      ])
    ),
    order: { ...cfg.order, buses: cfg.order.buses.filter((id) => id !== busId) },
    prefs: {
      ...cfg.prefs,
      defaultMic: cfg.prefs.defaultMic === busId ? null : cfg.prefs.defaultMic,
      defaultOutput: cfg.prefs.defaultOutput && !lastHardware,
    },
  }
}

export const renameBus = (cfg: Config, busId: string, alias: string): Config => {
  findBus(cfg, busId)
  assertAlias(cfg, busId, alias)
  return patchBus(cfg, busId, { alias: alias.trim() })
}

export const renameSource = (cfg: Config, sourceId: string, name: string): Config => {
  const trimmed = name.trim()
  if (tooLong(trimmed)) {
    throw new Error(NAME_TOO_LONG)
  }
  if (trimmed !== "") {
    return patchSource(cfg, sourceId, { name: trimmed })
  }
  const current = cfg.sources[sourceId]
  if (current === undefined) {
    return { ...cfg }
  }
  const { name: _original, ...rest } = current
  return { ...cfg, sources: { ...cfg.sources, [sourceId]: rest } }
}

export const setRoute = (cfg: Config, sourceId: string, busId: string, on: boolean): Config => {
  findBus(cfg, busId)
  return { ...cfg, routes: { ...cfg.routes, [sourceId]: { ...cfg.routes[sourceId], [busId]: on } } }
}

export const setDelay = (cfg: Config, busId: string, ms: number): Config => {
  if (findBus(cfg, busId).kind === "virtual") {
    throw new Error("Atraso só existe em barramento físico")
  }
  if (!(ms >= 0)) {
    throw new Error("O mínimo é 0 ms")
  }
  if (ms > MAX_DELAY_MS) {
    throw new Error("O máximo é 1000 ms. Acima disso o som fica visivelmente fora do vídeo.")
  }
  return patchBus(cfg, busId, { delayMs: snapDelay(ms) })
}

const groupOf = (cfg: Config, sourceId: string): SourceGroup => {
  if (cfg.order.apps.includes(sourceId)) {
    return "apps"
  }
  if (cfg.order.inputs.includes(sourceId)) {
    return "inputs"
  }
  return sourceId.startsWith("app:") ? "apps" : "inputs"
}

export const reorder = (cfg: Config, group: OrderGroup, ids: string[]): Config => {
  if (group === "buses") {
    for (const id of ids) {
      findBus(cfg, id)
    }
  } else if (ids.some((id) => groupOf(cfg, id) !== group)) {
    throw new Error(WRONG_GROUP_MESSAGE[group])
  }
  const wanted = uniq(ids)
  const omitted = cfg.order[group].filter((id) => !wanted.includes(id))
  return { ...cfg, order: { ...cfg.order, [group]: [...wanted, ...omitted] } }
}

export const setSourceFlag = (
  cfg: Config,
  sourceId: string,
  flag: "pinned" | "hidden" | "rememberRoutes",
  value: boolean
): Config => patchSource(cfg, sourceId, { [flag]: value })

export const setPref = <K extends keyof Prefs>(cfg: Config, key: K, value: Prefs[K]): Config => {
  if (key === "defaultMic" && typeof value === "string") {
    if (isOwnNode(value) || (isBusId(value) && findBus(cfg, value).kind !== "virtual")) {
      throw new Error(NOT_A_MIC)
    }
  }
  if ((key === "previousSink" || key === "previousSource") && isOwnNode(value)) {
    return cfg
  }
  return { ...cfg, prefs: { ...cfg.prefs, [key]: value } }
}

export const changeDevice = (cfg: Config, busId: string, pwName: string): Config => {
  if (findBus(cfg, busId).kind === "virtual") {
    throw new Error("Barramento virtual não tem saída para trocar")
  }
  assertDeviceFree(cfg, pwName, busId)
  return patchBus(cfg, busId, { devicePwName: pwName })
}

const patchTarget = (cfg: Config, targetId: string, patch: Pick<Bus, "volume"> | Pick<Bus, "muted">): Config => {
  if (kindOfId(targetId) === null) {
    return patchSource(cfg, targetId, patch)
  }
  findBus(cfg, targetId)
  return patchBus(cfg, targetId, patch)
}

export const setVolume = (cfg: Config, targetId: string, percent: number): Config => {
  validateVolume(percent)
  return patchTarget(cfg, targetId, { volume: percent })
}

export const setMute = (cfg: Config, targetId: string, muted: boolean): Config => patchTarget(cfg, targetId, { muted })

export const setBusPinned = (cfg: Config, busId: string, pinned: boolean): Config => {
  findBus(cfg, busId)
  return patchBus(cfg, busId, { pinned })
}
