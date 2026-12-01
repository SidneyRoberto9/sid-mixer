export const BUS_NAME = "io.github.sidneyroberto9.SidMixer"
export const OBJECT_PATH = "/io/github/sidneyroberto9/SidMixer"
export const INTERFACE = BUS_NAME
export const EXTENSION_UUID = "sid-mixer@sidneyroberto9.github.io"
export const APP_ID = BUS_NAME
export const NODE_PREFIX = "sid-mixer."
// application.name of the level-meter streams the daemon opens; they must never count as an app using a device.
export const METER_APP_NAME = "sid-mixer meter"
// application.name of the test beep (pw-play) the daemon starts into each bus sink: not an app, and its links are kept.
export const BEEP_APP_NAME = "sid-mixer beep"

export type NodeKind = "hw-sink" | "hw-source" | "app-stream" | "sid" | "other"
export type BluetoothProfile = "a2dp" | "hfp"
export type PortDirection = "in" | "out"
export type BusKind = "hardware" | "virtual"
export type SourceKind = "system" | "mic" | "virtual" | "app"
export type SourceGroup = "inputs" | "apps"
export type OrderGroup = SourceGroup | "buses"
export type RouteState = "on" | "off" | "disabled"
export type DeviceDirection = "output" | "input"
export type DeviceListState = "free" | "taken" | "off"
export type BusWarningKind = "hfp"

export type Port = {
  id: number
  nodeId: number
  direction: PortDirection
  channel: string
  monitor: boolean
}

export type Link = {
  id: number
  outPort: number
  inPort: number
}

export type Node = {
  id: number
  name: string
  description: string
  mediaClass: string
  kind: NodeKind
  deviceId: number | null
  bluetooth: boolean
  profile: BluetoothProfile | null
  rate: number | null
  latencyMs: number | null
  volumeDb: number | null
  muted: boolean
  appName: string | null
  mediaName: string | null
  ports: { in: Port[]; out: Port[] }
}

export type GraphDefaults = {
  sink: string | null
  source: string | null
  configuredSink: string | null
  configuredSource: string | null
}

export type Graph = {
  nodes: Map<number, Node>
  ports: Map<number, Port>
  links: Link[]
  defaults: GraphDefaults
}

export type Bus = {
  id: string
  kind: BusKind
  alias: string
  devicePwName: string | null
  delayMs: number
  volumeDb: number | null
  muted: boolean
  pinned: boolean
}

export type SourceConfig = {
  name?: string
  pinned?: boolean
  hidden?: boolean
  rememberRoutes?: boolean
  volumeDb?: number | null
  muted?: boolean
}

export type Order = {
  inputs: string[]
  apps: string[]
  buses: string[]
}

export type Prefs = {
  defaultOutput: boolean
  // The microphone GNOME records from by default (what Discord/Meet hear): a virtual bus id ("B1") or a mic source id.
  defaultMic: string | null
  autostart: boolean
  previousSink: string | null
  previousSource: string | null
}

export type Config = {
  version: 1
  firstRunDone: boolean
  buses: Bus[]
  routes: Record<string, Record<string, boolean>>
  sources: Record<string, SourceConfig>
  order: Order
  prefs: Prefs
}

export type StateSource = {
  id: string
  kind: SourceKind
  group: SourceGroup
  name: string
  originalName: string
  detail: string
  pwName: string
  connected: boolean
  muted: boolean
  volumeDb: number | null
  routes: Record<string, RouteState>
  pinned: boolean
  hidden: boolean
  rememberRoutes: boolean
  rateNote: string | null
  // True for the one mic source that is the default microphone (always false for system, virtual and app sources).
  isDefaultMic: boolean
}

export type StateDevice = {
  pwName: string
  name: string
  bluetooth: boolean
  profile: BluetoothProfile | null
  rate: number | null
  latencyMs: number | null
}

export type BusWarning = {
  kind: BusWarningKind
  byApp: string
  // The capturing app as a MoveAppInput id; null when its streams carry no application.name to find them by.
  appSourceId: string | null
  // First connected microphone that is not Bluetooth: where the app can go instead. Null when there is none.
  suggestedMicPwName: string | null
  suggestedMicName: string | null
}

export type StateBus = {
  id: string
  kind: BusKind
  alias: string
  label: string
  device: StateDevice | null
  connected: boolean
  muted: boolean
  volumeDb: number | null
  delayMs: number
  suggestedDelayMs: number | null
  isDefaultMic: boolean
  pinned: boolean
  sourcesCount: number
  warning: BusWarning | null
  rateNote: string | null
}

export type PipewireStatus = {
  connected: boolean
  version: string | null
  rate: number | null
  disconnectedSince: string | null
}

export type State = {
  version: 1
  pipewire: PipewireStatus
  firstRun: boolean
  isDefaultOutput: boolean
  gnomeOutputName: string | null
  // node.name of that device; what FirstRunSetup takes. Null when it is not a present output.
  gnomeOutputPwName: string | null
  // The microphone GNOME records from: the default source, or while sid-mixer holds it, the one it took over from.
  // Null when that device is not a present input.
  gnomeInputName: string | null
  gnomeInputPwName: string | null
  // prefs.defaultMic as it is: a virtual bus id or a mic source id (even one that is unplugged), null when not set.
  defaultMic: string | null
  autostart: boolean
  sources: StateSource[]
  buses: StateBus[]
  order: Order
}

export type Levels = Record<string, [number, number]>

export type DeviceListItem = {
  pwName: string
  name: string
  bluetooth: boolean
  state: DeviceListState
  takenBy: string | null
}
