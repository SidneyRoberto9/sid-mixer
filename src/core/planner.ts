import {
  BEEP_APP_NAME,
  type Bus,
  type BusKind,
  type Config,
  type Graph,
  NODE_PREFIX,
  type Node,
  type Port,
} from "./types.js"

export const SYSTEM_ID = "system"
export const APP_PREFIX = "app:"
export const SYSTEM_NODE = `${NODE_PREFIX}${SYSTEM_ID}`
export const SYSTEM_OUT_NODE = `${SYSTEM_NODE}.out`

export const busNodeName = (busId: string): string => `${NODE_PREFIX}${busId}`
export const busOutNodeName = (busId: string): string => `${busNodeName(busId)}.out`
export const appSourceId = (node: Node): string => `${APP_PREFIX}${node.appName ?? node.name}`

export type Pair = [outPort: number, inPort: number]
export type LinkPlan = { add: Pair[]; remove: number[] }
export type ReconcilePlan = { createBuses: string[]; destroyNodes: number[]; restartBuses: string[] }
export type DelayInput = { id: string; kind: BusKind; connected: boolean; latencyMs: number | null }

// Duplicated names resolve to the lowest node id, the one planReconcile keeps.
export const nodeByName = (graph: Graph, name: string): Node | undefined => {
  let found: Node | undefined
  for (const node of graph.nodes.values()) {
    if (node.name === name && (found === undefined || node.id < found.id)) {
      found = node
    }
  }
  return found
}

export const busDevice = (graph: Graph, bus: Bus): Node | undefined => {
  const node = bus.devicePwName === null ? undefined : nodeByName(graph, bus.devicePwName)
  return node?.kind === "hw-sink" ? node : undefined
}

export const isBusConnected = (graph: Graph, bus: Bus): boolean =>
  bus.kind === "virtual" || busDevice(graph, bus) !== undefined

// The node that owns a bus or source's volume and mute. An app can have several playback streams.
export const volumeNodes = (graph: Graph, cfg: Config, targetId: string): Node[] => {
  if (targetId.startsWith(APP_PREFIX)) {
    return [...graph.nodes.values()].filter((node) => node.kind === "app-stream" && appSourceId(node) === targetId)
  }
  const bus = cfg.buses.find((candidate) => candidate.id === targetId)
  const node =
    bus?.kind === "hardware"
      ? busDevice(graph, bus)
      : nodeByName(graph, bus === undefined ? (targetId === SYSTEM_ID ? SYSTEM_NODE : targetId) : busNodeName(bus.id))
  return node === undefined ? [] : [node]
}

// The recording streams of an app (what a microphone feeds), found by the same `app:` id the playback strips use.
export const captureStreams = (graph: Graph, sourceId: string): Node[] =>
  [...graph.nodes.values()].filter((node) => node.mediaClass === "Stream/Input/Audio" && appSourceId(node) === sourceId)

const sourceNodes = (graph: Graph, sourceId: string): Node[] => {
  if (sourceId.startsWith(APP_PREFIX)) {
    return [...graph.nodes.values()].filter((node) => node.kind === "app-stream" && appSourceId(node) === sourceId)
  }
  const node = nodeByName(graph, sourceId === SYSTEM_ID ? SYSTEM_OUT_NODE : sourceId)
  return node?.name === SYSTEM_OUT_NODE || node?.kind === "hw-source" ? [node] : []
}

const targetsOf = (out: Port, ins: Port[]): Port[] => {
  const named = (...channels: string[]) => ins.filter((port) => channels.includes(port.channel))
  const same = named(out.channel)
  if (same.length > 0) {
    return same
  }
  if (out.channel === "MONO") {
    return named("FL", "FR")
  }
  return out.channel === "FL" || out.channel === "FR" ? named("MONO") : []
}

const mapPorts = (outs: Port[], ins: Port[]): Pair[] =>
  outs.flatMap((out, index) => {
    const targets = targetsOf(out, ins)
    const byIndex = ins[index]
    const chosen = targets.length === 0 && byIndex !== undefined ? [byIndex] : targets
    return chosen.map((port): Pair => [out.id, port.id])
  })

const key = ([out, inn]: Pair): string => `${out}:${inn}`

// Only a link into a sink counts: the level-meter taps are Stream/Input/Audio nodes that also hang off an app's
// output ports, and they must not make a silent app look as if it were playing somewhere.
const hasLink = (graph: Graph, node: Node, ignoring: Set<number>): boolean => {
  const outs = new Set(node.ports.out.map((port) => port.id))
  return graph.links.some((link) => {
    const target = graph.nodes.get(graph.ports.get(link.inPort)?.nodeId ?? -1)
    return outs.has(link.outPort) && !ignoring.has(link.id) && target?.mediaClass === "Audio/Sink"
  })
}

const isSidNode = (node: Node | undefined): node is Node => node?.name.startsWith(NODE_PREFIX) === true

export const planLinks = (graph: Graph, cfg: Config): LinkPlan => {
  const sinks = new Map<number, string>()
  const desired = new Map<string, Pair>()
  for (const bus of cfg.buses) {
    const sink = nodeByName(graph, busNodeName(bus.id))
    if (sink === undefined) {
      continue
    }
    sinks.set(sink.id, bus.id)
    if (!isBusConnected(graph, bus)) {
      continue
    }
    for (const [sourceId, routes] of Object.entries(cfg.routes)) {
      if (routes[bus.id] !== true) {
        continue
      }
      for (const node of sourceNodes(graph, sourceId)) {
        for (const pair of mapPorts(node.ports.out, sink.ports.in)) {
          desired.set(key(pair), pair)
        }
      }
    }
  }

  const existing = new Set(graph.links.map((link) => key([link.outPort, link.inPort])))
  const add = [...desired].filter(([k]) => !existing.has(k)).map(([, pair]) => pair)

  const system = nodeByName(graph, SYSTEM_NODE)
  // A route to a bus whose device is away does not count: the app would play nowhere, so it stays on the system sink.
  const connectedBuses = new Set(cfg.buses.filter((bus) => isBusConnected(graph, bus)).map((bus) => bus.id))
  const isRouted = (node: Node): boolean =>
    node.kind === "app-stream" &&
    Object.entries(cfg.routes[appSourceId(node)] ?? {}).some(([busId, on]) => on && connectedBuses.has(busId))
  const remove = graph.links
    .filter((link) => {
      const inNode = graph.ports.get(link.inPort)?.nodeId
      const outNode = graph.ports.get(link.outPort)?.nodeId
      if (inNode === undefined) {
        return false
      }
      const from = outNode === undefined ? undefined : graph.nodes.get(outNode)
      if (sinks.has(inNode)) {
        return from?.appName !== BEEP_APP_NAME && !desired.has(key([link.outPort, link.inPort]))
      }
      // Feedback guard: what a sid-mixer output may feed is only what the routes plan, anything else would loop.
      if (isSidNode(from) && from.name.endsWith(".out") && isSidNode(graph.nodes.get(inNode))) {
        return !desired.has(key([link.outPort, link.inPort]))
      }
      return inNode === system?.id && from !== undefined && isRouted(from)
    })
    .map((link) => link.id)

  // An app with no route lives on Som do sistema. Nothing relinks it by itself once its last route is
  // switched off (WirePlumber only links new streams), so put back any stream left without a link.
  // Only while sid-mixer is GNOME's default: otherwise WirePlumber put the stream on the real sink.
  const gone = new Set(remove)
  const relink =
    system === undefined || graph.defaults.sink !== SYSTEM_NODE
      ? []
      : [...graph.nodes.values()]
          .filter(
            (node) =>
              node.kind === "app-stream" &&
              node.appName !== BEEP_APP_NAME &&
              !isRouted(node) &&
              !hasLink(graph, node, gone)
          )
          .flatMap((node) => mapPorts(node.ports.out, system.ports.in))
  return { add: [...add, ...relink], remove }
}

const isLinked = (graph: Graph, from: Node, to: Node): boolean => {
  const outs = new Set(from.ports.out.map((port) => port.id))
  const ins = new Set(to.ports.in.map((port) => port.id))
  return graph.links.some((link) => outs.has(link.outPort) && ins.has(link.inPort))
}

export const planReconcile = (graph: Graph, cfg: Config): ReconcilePlan => {
  const valid = new Set([
    SYSTEM_NODE,
    SYSTEM_OUT_NODE,
    ...cfg.buses.flatMap((bus) => [busNodeName(bus.id), busOutNodeName(bus.id)]),
  ])
  const present = new Set<string>()
  const destroyNodes: number[] = []
  const sidNodes = [...graph.nodes.values()].filter((node) => node.kind === "sid").sort((a, b) => a.id - b.id)
  for (const node of sidNodes) {
    if (valid.has(node.name) && !present.has(node.name)) {
      present.add(node.name)
    } else {
      destroyNodes.push(node.id)
    }
  }

  // A hardware loopback is only created while its device exists: with the target missing,
  // WirePlumber could fall back to the default sink and feed sid-mixer into itself.
  const createBuses = cfg.buses
    .filter((bus) => !present.has(busNodeName(bus.id)) && isBusConnected(graph, bus))
    .map((bus) => bus.id)

  // The loopback was started with `node.dont-reconnect`: once its link to the device is gone
  // (device returned, or the bus now points at another device) only a restart relinks it.
  const restartBuses = cfg.buses
    .filter((bus) => {
      const out = nodeByName(graph, busOutNodeName(bus.id))
      const device = busDevice(graph, bus)
      return out !== undefined && device !== undefined && !isLinked(graph, out, device)
    })
    .map((bus) => bus.id)
  return { createBuses, destroyNodes, restartBuses }
}

const roundTo10 = (ms: number): number => Math.round(ms / 10) * 10

export const suggestDelays = (buses: DelayInput[]): Record<string, number | null> => {
  const hardware = buses.filter((bus) => bus.kind === "hardware")
  const known = hardware.filter((bus) => bus.connected && bus.latencyMs !== null)
  const slowest = Math.max(...known.map((bus) => bus.latencyMs ?? 0))
  return Object.fromEntries(
    hardware.map((bus) => [bus.id, bus.connected && bus.latencyMs !== null ? roundTo10(slowest - bus.latencyMs) : null])
  )
}

// Where the test beep plays: the sink of every connected hardware bus, so it comes out of each output at once.
export const beepTargets = (graph: Graph, cfg: Config): string[] =>
  cfg.buses
    .filter((bus) => bus.kind === "hardware" && isBusConnected(graph, bus))
    .map((bus) => busNodeName(bus.id))
    .filter((name) => nodeByName(graph, name) !== undefined)

export type ControlField = "volume" | "muted"
type HoldControl = (targetId: string, field: ControlField, node: Node, matches: boolean) => boolean

// Merge observed controls independently so an in-flight volume change cannot mask an external mute change.
const observedControls = (
  node: Node,
  targetId: string,
  controls: { volume?: number; muted?: boolean },
  hold?: HoldControl
): { volume?: number; muted?: boolean } => {
  const sameVolume = node.volume === (controls.volume ?? 100)
  const sameMute = node.muted === (controls.muted ?? false)
  const volumeHeld = hold?.(targetId, "volume", node, sameVolume)
  const muteHeld = hold?.(targetId, "muted", node, sameMute)
  return {
    ...(node.volume !== null && !sameVolume && !volumeHeld ? { volume: node.volume } : {}),
    ...(!sameMute && !muteHeld ? { muted: node.muted } : {}),
  }
}

export const adoptSystemOutput = (graph: Graph, cfg: Config, hold?: HoldControl): Config => {
  const node = nodeByName(graph, SYSTEM_NODE)
  if (node === undefined) {
    return cfg
  }
  const own = cfg.sources[SYSTEM_ID] ?? {}
  const observed = observedControls(node, SYSTEM_ID, own, hold)
  if (observed.volume === undefined && observed.muted === undefined) {
    return cfg
  }
  return { ...cfg, sources: { ...cfg.sources, [SYSTEM_ID]: { ...own, ...observed } } }
}

export const adoptHardwareBuses = (graph: Graph, cfg: Config, hold?: HoldControl): Config => {
  let changed = false
  const buses = cfg.buses.map((bus) => {
    const device = bus.kind === "hardware" ? busDevice(graph, bus) : undefined
    if (device === undefined) {
      return bus
    }
    const observed = observedControls(device, bus.id, bus, hold)
    if (observed.volume === undefined && observed.muted === undefined) {
      return bus
    }
    changed = true
    return { ...bus, ...observed }
  })
  return changed ? { ...cfg, buses } : cfg
}
