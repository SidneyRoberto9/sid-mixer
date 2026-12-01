import { isBusId, NOT_A_MIC, setPref } from "./config.js"
import {
  APP_PREFIX,
  appSourceId,
  busDevice,
  busOutNodeName,
  isBusConnected,
  nodeByName,
  SYSTEM_ID,
  SYSTEM_NODE,
  suggestDelays,
} from "./planner.js"
import {
  BEEP_APP_NAME,
  type Bus,
  type BusWarning,
  type Config,
  type Graph,
  type GraphDefaults,
  METER_APP_NAME,
  NODE_PREFIX,
  type Node,
  type RouteState,
  type SourceKind,
  type State,
  type StateBus,
  type StateDevice,
  type StateSource,
} from "./types.js"

export type Runtime = {
  pipewireVersion: string | null
  connected: boolean
  disconnectedSince: string | null
  gnomeOutputName: string | null
  autostart: boolean
}

const MIXER_RATE = 48000
const SYSTEM_NAME = "Som do sistema"

type Draft = {
  id: string
  kind: SourceKind
  originalName: string
  detail: string
  pwName: string
  connected: boolean
  node: Node | null
  rateNote: string | null
}

type BusView = { bus: Bus; device: Node | undefined; connected: boolean }

// WirePlumber can keep a configured default after the node disappears and the current default falls back.
export const holdsDefault = (
  defaults: GraphDefaults,
  kind: "sink" | "source",
  isOurs: (name: string) => boolean
): boolean => {
  const configured = kind === "sink" ? defaults.configuredSink : defaults.configuredSource
  const held = configured ?? defaults[kind]
  return held !== null && isOurs(held)
}

const khz = (hz: number): string => {
  const value = hz / 1000
  return (Number.isInteger(value) ? String(value) : value.toFixed(1)).replace(".", ",")
}

const rateNote = (rate: number | null): string | null =>
  rate === null || rate === MIXER_RATE ? null : `${khz(rate)} kHz → ${khz(MIXER_RATE)} kHz`

const arrange = (saved: string[], present: string[]): string[] => [
  ...saved.filter((id) => present.includes(id)),
  ...present.filter((id) => !saved.includes(id)),
]

const byId = (a: Node, b: Node): number => a.id - b.id

const makeSource = (cfg: Config, views: BusView[], draft: Draft): StateSource => {
  const own = cfg.sources[draft.id] ?? {}
  const routes: Record<string, RouteState> = {}
  for (const { bus, connected } of views) {
    routes[bus.id] = !connected ? "disabled" : cfg.routes[draft.id]?.[bus.id] === true ? "on" : "off"
  }
  return {
    id: draft.id,
    kind: draft.kind,
    group: draft.kind === "app" ? "apps" : "inputs",
    name: own.name ?? draft.originalName,
    originalName: draft.originalName,
    detail: draft.detail,
    pwName: draft.pwName,
    connected: draft.connected,
    muted: own.muted ?? draft.node?.muted ?? false,
    volume: own.volume ?? draft.node?.volume ?? 100,
    routes,
    pinned: own.pinned ?? draft.id === SYSTEM_ID,
    hidden: own.hidden ?? false,
    rememberRoutes: own.rememberRoutes ?? true,
    rateNote: draft.rateNote,
    isDefaultMic: draft.kind === "mic" && cfg.prefs.defaultMic === draft.id,
  }
}

// An unplugged mic stays listed while it has a route, a name, or is the default mic (so the popover can still name it).
const hasRememberedRoute = (cfg: Config, id: string): boolean =>
  Object.values(cfg.routes[id] ?? {}).some(Boolean) ||
  cfg.sources[id]?.name !== undefined ||
  cfg.prefs.defaultMic === id

const drafts = (graph: Graph, cfg: Config, isDefaultOutput: boolean): Draft[] => {
  const nodes = [...graph.nodes.values()].sort(byId)
  const system: Draft = {
    id: SYSTEM_ID,
    kind: "system",
    originalName: SYSTEM_NAME,
    detail: isDefaultOutput ? "saída padrão do GNOME" : "sid-mixer não é o padrão",
    pwName: SYSTEM_NODE,
    connected: true,
    node: nodeByName(graph, SYSTEM_NODE) ?? null,
    rateNote: null,
  }
  const mics = nodes
    .filter((node) => node.kind === "hw-source")
    .map(
      (node): Draft => ({
        id: node.name,
        kind: "mic",
        originalName: node.description,
        detail: node.bluetooth ? "Bluetooth · entrada" : "entrada",
        pwName: node.name,
        connected: true,
        node,
        rateNote: rateNote(node.rate),
      })
    )
  const present = new Set(mics.map((mic) => mic.id))
  const known = [...Object.keys(cfg.routes), ...Object.keys(cfg.sources), cfg.prefs.defaultMic ?? ""]
  const remembered = [...new Set(known)]
    .filter(
      (id) =>
        id !== "" &&
        id !== SYSTEM_ID &&
        !id.startsWith(APP_PREFIX) &&
        !isBusId(id) &&
        !present.has(id) &&
        hasRememberedRoute(cfg, id)
    )
    .map(
      (id): Draft => ({
        id,
        kind: "mic",
        originalName: id,
        detail: "desconectado",
        pwName: id,
        connected: false,
        node: null,
        rateNote: null,
      })
    )
  const streams = new Map<string, Node[]>()
  for (const node of nodes.filter((n) => n.kind === "app-stream" && n.appName !== BEEP_APP_NAME)) {
    const id = appSourceId(node)
    streams.set(id, [...(streams.get(id) ?? []), node])
  }
  const apps: Draft[] = []
  for (const [id, group] of streams) {
    const first = group[0]
    if (first !== undefined) {
      apps.push({
        id,
        kind: "app",
        originalName: first.appName ?? first.name,
        detail: group.find((n) => n.mediaName !== null)?.mediaName ?? "reproduzindo",
        pwName: first.name,
        connected: true,
        node: first,
        rateNote: null,
      })
    }
  }
  return [system, ...mics, ...remembered, ...apps]
}

const stateDevice = (pwName: string, device: Node | undefined): StateDevice => ({
  pwName,
  name: device?.description ?? pwName,
  bluetooth: device?.bluetooth ?? pwName.startsWith("bluez_"),
  profile: device?.profile ?? null,
  rate: device?.rate ?? null,
  latencyMs: device?.latencyMs ?? null,
})

// Another Bluetooth microphone would only push that headset into the call profile too.
const suggestedMic = (
  graph: Graph,
  sources: StateSource[]
): Pick<BusWarning, "suggestedMicPwName" | "suggestedMicName"> => {
  const mic = [...graph.nodes.values()].filter((n) => n.kind === "hw-source" && !n.bluetooth).sort(byId)[0]
  return {
    suggestedMicPwName: mic?.name ?? null,
    suggestedMicName: mic === undefined ? null : (sources.find((s) => s.id === mic.name)?.name ?? mic.description),
  }
}

// A Bluetooth headset drops to the call profile when an app opens its microphone.
const hfpWarning = (graph: Graph, sink: Node, sources: StateSource[]): BusWarning | null => {
  if (sink.profile !== "hfp" || sink.deviceId === null) {
    return null
  }
  const mics = new Set(
    [...graph.nodes.values()].filter((n) => n.kind === "hw-source" && n.deviceId === sink.deviceId).map((n) => n.id)
  )
  for (const link of graph.links) {
    const from = graph.ports.get(link.outPort)?.nodeId
    const to = graph.ports.get(link.inPort)?.nodeId
    const app = to === undefined ? undefined : graph.nodes.get(to)
    if (
      from !== undefined &&
      mics.has(from) &&
      app?.mediaClass === "Stream/Input/Audio" &&
      app.appName !== METER_APP_NAME
    ) {
      return {
        kind: "hfp",
        byApp: app.appName ?? app.name,
        appSourceId: app.appName === null ? null : appSourceId(app),
        ...suggestedMic(graph, sources),
      }
    }
  }
  return null
}

// The output GNOME plays on: the default sink, or while sid-mixer holds the default, the one it took over from.
export const gnomeOutput = (graph: Graph, cfg: Config): Node | undefined => {
  const name = graph.defaults.sink === SYSTEM_NODE ? cfg.prefs.previousSink : graph.defaults.sink
  const node = name === null ? undefined : nodeByName(graph, name)
  return node?.kind === "hw-sink" ? node : undefined
}

// The microphone GNOME records from: the default source, or while sid-mixer holds it, the one it took over from.
export const gnomeInput = (graph: Graph, cfg: Config): Node | undefined => {
  const current = graph.defaults.source
  const name = current?.startsWith(NODE_PREFIX) === true ? cfg.prefs.previousSource : current
  const node = name === null || name === undefined ? undefined : nodeByName(graph, name)
  return node?.kind === "hw-source" ? node : undefined
}

// Whether `id` names a source the mixer shows (or remembers): the only ids a client may route, mute or rename.
export const sourceExists = (graph: Graph, cfg: Config, id: string): boolean =>
  drafts(graph, cfg, false).some((draft) => draft.id === id)

// The PipeWire node a default-mic id stands for: a virtual bus's output, or a hardware microphone.
const micNode = (graph: Graph, id: string): Node | undefined => {
  const node = nodeByName(graph, isBusId(id) ? busOutNodeName(id) : id)
  return node?.kind === "sid" || node?.kind === "hw-source" ? node : undefined
}

// The node of the mic the config chose as default; undefined while unset, unplugged or (a bus) still starting.
export const defaultMicNode = (graph: Graph, cfg: Config): Node | undefined =>
  cfg.prefs.defaultMic === null ? undefined : micNode(graph, cfg.prefs.defaultMic)

// Validates what SetDefaultMic was asked for (throws the pt-BR message) and returns the node to make the default,
// or undefined when that mic or bus has no node right now.
export const resolveDefaultMic = (graph: Graph, cfg: Config, id: string): Node | undefined => {
  if (isBusId(id)) {
    setPref(cfg, "defaultMic", id)
    return micNode(graph, id)
  }
  const draft = drafts(graph, cfg, false).find((candidate) => candidate.id === id)
  if (draft === undefined) {
    throw new Error("Fonte inexistente")
  }
  if (draft.kind !== "mic") {
    throw new Error(NOT_A_MIC)
  }
  return micNode(graph, id)
}

export const buildState = (graph: Graph, cfg: Config, runtime: Runtime): State => {
  const isDefaultOutput = graph.defaults.sink === SYSTEM_NODE
  const views = cfg.buses.map((bus): BusView => {
    const device = busDevice(graph, bus)
    return { bus, device, connected: isBusConnected(graph, bus) }
  })
  const suggestions = suggestDelays(
    views.map(({ bus, device, connected }) => ({
      id: bus.id,
      kind: bus.kind,
      connected,
      latencyMs: device?.latencyMs ?? null,
    }))
  )
  const sources = drafts(graph, cfg, isDefaultOutput).map((draft) => makeSource(cfg, views, draft))
  const buses = views.map(
    ({ bus, device, connected }): StateBus => ({
      id: bus.id,
      kind: bus.kind,
      alias: bus.alias,
      label: bus.alias === "" ? bus.id : `${bus.id} · ${bus.alias}`,
      device: bus.devicePwName === null ? null : stateDevice(bus.devicePwName, device),
      connected,
      muted: device?.muted ?? bus.muted,
      volume: device?.volume ?? bus.volume,
      delayMs: bus.delayMs,
      suggestedDelayMs: suggestions[bus.id] ?? null,
      isDefaultMic: cfg.prefs.defaultMic === bus.id,
      pinned: bus.pinned,
      sourcesCount: sources.filter((s) => s.id !== SYSTEM_ID && cfg.routes[s.id]?.[bus.id] === true).length,
      warning: device === undefined ? null : hfpWarning(graph, device, sources),
      rateNote: rateNote(device?.rate ?? null),
    })
  )
  const input = gnomeInput(graph, cfg)
  const idsOf = (group: StateSource["group"]) => sources.filter((s) => s.group === group).map((s) => s.id)
  const savedInputs = cfg.order.inputs.includes(SYSTEM_ID) ? cfg.order.inputs : [SYSTEM_ID, ...cfg.order.inputs]
  return {
    version: 1,
    pipewire: {
      connected: runtime.connected,
      version: runtime.pipewireVersion,
      rate: runtime.connected ? MIXER_RATE : null,
      disconnectedSince: runtime.disconnectedSince,
    },
    firstRun: !cfg.firstRunDone,
    isDefaultOutput,
    gnomeOutputName: runtime.gnomeOutputName,
    gnomeOutputPwName: gnomeOutput(graph, cfg)?.name ?? null,
    gnomeInputName: input?.description ?? null,
    gnomeInputPwName: input?.name ?? null,
    defaultMic: cfg.prefs.defaultMic,
    autostart: runtime.autostart,
    sources,
    buses,
    order: {
      inputs: arrange(savedInputs, idsOf("inputs")),
      apps: arrange(cfg.order.apps, idsOf("apps")),
      buses: arrange(
        cfg.order.buses,
        buses.map((b) => b.id)
      ),
    },
  }
}
