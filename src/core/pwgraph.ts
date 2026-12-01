import { linearToPercent, portLatencyMs } from "./spa.js"
import {
  type BluetoothProfile,
  type Graph,
  type Link,
  NODE_PREFIX,
  type Node,
  type NodeKind,
  type Port,
} from "./types.js"

type Dict = Record<string, unknown>
type RawInfo = {
  props?: Dict
  params?: Record<string, Dict[] | undefined>
  direction?: string
  "output-port-id"?: number
  "input-port-id"?: number
}
type RawMetadata = { key: string; value?: unknown }
type RawObject = { id: number; type: string; props?: Dict; metadata?: RawMetadata[]; info?: RawInfo | null }
type DeviceInfo = { bluetooth: boolean; profile: BluetoothProfile | null }

const DEFAULT_QUANTUM = 1024
const DEFAULT_RATE = 48000

const profileOf = (name: unknown): BluetoothProfile | null => {
  if (typeof name !== "string") {
    return null
  }
  if (name.includes("a2dp")) {
    return "a2dp"
  }
  return /headset-head-unit|hfp|hsp/.test(name) ? "hfp" : null
}

const nodeKind = (name: string, mediaClass: string): NodeKind => {
  if (name.startsWith(NODE_PREFIX)) {
    return "sid"
  }
  switch (mediaClass) {
    case "Audio/Sink":
      return "hw-sink"
    case "Audio/Source":
      return "hw-source"
    case "Stream/Output/Audio":
      return "app-stream"
    default:
      return "other"
  }
}

const text = (v: unknown): string | null => (typeof v === "string" ? v : null)

const toNode = (id: number, info: RawInfo, device: DeviceInfo | undefined, inputLatency: Dict | undefined): Node => {
  const props = info.props ?? {}
  const params = info.params ?? {}
  const name = text(props["node.name"]) ?? ""
  const mediaClass = text(props["media.class"]) ?? ""
  const deviceId = typeof props["device.id"] === "number" ? props["device.id"] : null
  const format = params.Format?.[0]
  const rate = typeof format?.rate === "number" ? format.rate : null
  const quantum = Number(props["clock.quantum"] ?? props["default.clock.quantum"]) || DEFAULT_QUANTUM
  const channelVolumes = params.Props?.[0]?.channelVolumes
  const firstVolume = Array.isArray(channelVolumes) ? channelVolumes[0] : undefined
  return {
    id,
    name,
    description: text(props["node.description"]) ?? name,
    mediaClass,
    kind: nodeKind(name, mediaClass),
    deviceId,
    bluetooth: props["device.api"] === "bluez5" || device?.bluetooth === true,
    profile: device?.profile ?? null,
    rate,
    latencyMs: portLatencyMs(inputLatency, quantum, rate ?? DEFAULT_RATE),
    volume: typeof firstVolume === "number" ? linearToPercent(firstVolume) : null,
    muted: params.Props?.[0]?.mute === true,
    appName: text(props["application.name"]),
    mediaName: text(props["media.name"]),
    ports: { in: [], out: [] },
  }
}

export const parseGraph = (objects: object[]): Graph => {
  const raw = objects as RawObject[]
  const devices = new Map<number, DeviceInfo>()
  const ports = new Map<number, Port>()
  const inputLatency = new Map<number, Dict | undefined>()
  const links: Link[] = []
  const defaultMetadata: RawMetadata[] = []

  for (const o of raw) {
    const info = o.info
    if (o.type === "PipeWire:Interface:Metadata" && o.props?.["metadata.name"] === "default") {
      defaultMetadata.push(...(o.metadata ?? []))
    }
    if (!info) {
      continue
    }
    if (o.type === "PipeWire:Interface:Device") {
      const bluetooth = info.props?.["device.api"] === "bluez5"
      devices.set(o.id, { bluetooth, profile: bluetooth ? profileOf(info.params?.Profile?.[0]?.name) : null })
    } else if (o.type === "PipeWire:Interface:Port") {
      const props = info.props ?? {}
      const nodeId = Number(props["node.id"])
      const direction = info.direction === "input" ? "in" : "out"
      ports.set(o.id, {
        id: o.id,
        nodeId,
        direction,
        channel: text(props["audio.channel"]) ?? "",
        monitor: props["port.monitor"] === true,
      })
      if (direction === "in" && !inputLatency.has(nodeId)) {
        inputLatency.set(
          nodeId,
          info.params?.Latency?.find((entry) => entry.direction === "Input")
        )
      }
    } else if (o.type === "PipeWire:Interface:Link") {
      links.push({ id: o.id, outPort: Number(info["output-port-id"]), inPort: Number(info["input-port-id"]) })
    }
  }

  const nodes = new Map<number, Node>()
  for (const o of raw) {
    if (o.type === "PipeWire:Interface:Node" && o.info) {
      const deviceId = o.info.props?.["device.id"]
      const device = typeof deviceId === "number" ? devices.get(deviceId) : undefined
      nodes.set(o.id, toNode(o.id, o.info, device, inputLatency.get(o.id)))
    }
  }
  for (const port of ports.values()) {
    nodes.get(port.nodeId)?.ports[port.direction].push(port)
  }

  const defaultName = (key: string): string | null => {
    const value = defaultMetadata.find((entry) => entry.key === key)?.value
    return typeof value === "object" && value !== null ? text((value as Dict).name) : null
  }

  return {
    nodes,
    ports,
    links,
    defaults: {
      sink: defaultName("default.audio.sink"),
      source: defaultName("default.audio.source"),
      configuredSink: defaultName("default.configured.audio.sink"),
      configuredSource: defaultName("default.configured.audio.source"),
    },
  }
}
