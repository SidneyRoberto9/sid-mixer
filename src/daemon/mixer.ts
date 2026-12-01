import GLib from "gi://GLib"
import {
  changeDevice,
  createBus,
  isBusId,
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
} from "../core/config.js"
import { LatestWrites } from "../core/latest-writes.js"
import {
  adoptHardwareBuses,
  adoptSystemOutput,
  appSourceId,
  beepTargets,
  busDevice,
  busNodeName,
  busOutNodeName,
  type ControlField,
  captureStreams,
  isBusConnected,
  nodeByName,
  planLinks,
  planReconcile,
  SYSTEM_ID,
  SYSTEM_NODE,
  SYSTEM_OUT_NODE,
  volumeNodes,
} from "../core/planner.js"
import { parseGraph } from "../core/pwgraph.js"
import {
  buildState,
  defaultMicNode,
  gnomeOutput,
  holdsDefault,
  resolveDefaultMic,
  sourceExists,
} from "../core/state.js"
import {
  type BusKind,
  type Config,
  type DeviceDirection,
  type DeviceListItem,
  type Graph,
  NODE_PREFIX,
  type Node,
  type OrderGroup,
  type State,
} from "../core/types.js"
import { isAutostartEnabled, setAutostart } from "./autostart.js"
import { delay, type Result } from "./exec.js"
import { LevelMeter, type LevelTarget } from "./levels.js"
import { busLoopback, Loopbacks, SYSTEM_KEY, systemLoopback } from "./loopbacks.js"
import {
  PwMonitor,
  type PwSnapshot,
  playTestBeep,
  pwDestroy,
  pwLink,
  pwSetTarget,
  pwUnlink,
  wpctlMute,
  wpctlSetDefault,
  wpctlVolume,
} from "./pipewire.js"
import type { Store } from "./store.js"

const SETTLE_MS = 1000
const READY_TIMEOUT_MS = 4000
// Allow the monitor time to acknowledge writes to controls shared with GNOME.
const PUSH_MS = 3000

const SYSTEM_NOT_READY = "O som do sistema do sid-mixer ainda está iniciando. Tente de novo em instantes."
const MIC_NOT_READY = "O microfone virtual ainda está iniciando. Tente de novo em instantes."
const NEEDS_OUTPUT = "Conecte uma saída física antes de usar o sid-mixer como padrão"
const DEFAULT_FAILED = "Não consegui trocar o padrão do GNOME. Tente de novo."
const BEEP_FAILED = "Não consegui tocar o som de teste."
const BEEP_NO_OUTPUT = "Conecte uma saída física para tocar o som de teste."
const STOPPING = "O sid-mixer está encerrando. Tente de novo em instantes."
const UNKNOWN_SOURCE = "Fonte inexistente"
const NO_PREVIOUS_OUTPUT = "Não achei a saída que o GNOME usava antes. Escolha uma em Configurações › Som."
const MIC_GONE = "Esse microfone não está mais disponível."
const APP_NOT_RECORDING = "Esse app não está mais gravando."
const MOVE_FAILED = "Não consegui mover o app para esse microfone. Tente de novo."
const BAD_DIRECTION = "Direção inválida"

export type MixerOutput = {
  state: (json: string) => void
  levels: (json: string) => void
  error: (targetId: string, message: string) => void
}

type ControlWrite = { field: "volume"; value: number } | { field: "muted"; value: boolean }
type ControlPush = { nodeId: number; generation: number | null; until: number }

// A hardware bus whose device is present: only then does sound still come out once sid-mixer is GNOME's default.
const hasConnectedHardware = (cfg: Config, graph: Graph): boolean =>
  cfg.buses.some((bus) => bus.kind === "hardware" && isBusConnected(graph, bus))

const isMixerOutput = (name: string): boolean => name === SYSTEM_NODE
const isMixerMic = (name: string, chosen: string | null): boolean =>
  name.startsWith(NODE_PREFIX) || (name === chosen && !isBusId(name))

// The daemon is an adapter: it feeds PipeWire's graph and the config to core, performs the plan
// core returns through the CLI tools, and publishes core's State.
export class Mixer {
  private graph: Graph = parseGraph([])
  // The last graph PipeWire reported while connected: restore decisions use it when pw-dump is already gone.
  private lastGraph: Graph = parseGraph([])
  private stopping = false
  private systemSeen = -1
  private graphGeneration = 0
  private readonly controlPushes = new Map<string, ControlPush>()
  private readonly controlWrites = new LatestWrites()
  private version: string | null = null
  private connected = false
  private disconnectedSince: string | null = null
  private autostart = false
  private adopted = false
  private assertedOutput = false
  private assertedMic = false
  private lastJson = ""
  private running: Promise<void> | null = null
  private dirty = false
  private recheck = 0
  private apps = new Set<string>()
  private lastSet = new Map<string, number>()
  private readonly loops = new Loopbacks((key) => this.canRun(key))
  private readonly meter: LevelMeter
  private readonly monitor: PwMonitor

  constructor(
    private readonly store: Store,
    private readonly out: MixerOutput
  ) {
    this.meter = new LevelMeter(out.levels)
    this.monitor = new PwMonitor({
      onSnapshot: (snapshot) => this.onSnapshot(snapshot),
      onLost: () => this.onLost(),
    })
  }

  start(): void {
    this.monitor.start()
    isAutostartEnabled().then((enabled) => {
      this.autostart = enabled
      this.publish()
    })
  }

  // Restores what GNOME had before sid-mixer took over, then stops everything it started. From the first line on
  // nothing starts a pass, a D-Bus change or a loopback any more, and the graph decisions are made on is frozen.
  async shutdown(): Promise<void> {
    this.stopping = true
    this.cancelRecheck()
    this.monitor.stop()
    this.meter.shutdown()
    await this.running
    await this.controlWrites.settled()
    await this.restoreOutput()
    await this.restoreMic()
    await this.loops.stopAll(true)
    this.store.flush()
  }

  get cfg(): Config {
    return this.store.config
  }

  stateJson(): string {
    return JSON.stringify(this.buildState())
  }

  subscribeLevels(on: boolean, sender: string): void {
    if (this.stopping) {
      return
    }
    this.meter.subscribe(sender, on)
    this.publish()
  }

  listDevices(direction: DeviceDirection): string {
    const kind = direction === "output" ? "hw-sink" : direction === "input" ? "hw-source" : null
    if (kind === null) {
      throw new Error(BAD_DIRECTION)
    }
    const items: DeviceListItem[] = [...this.graph.nodes.values()]
      .filter((node) => node.kind === kind)
      .map((node) => {
        const bus = this.cfg.buses.find((b) => b.devicePwName === node.name)
        return {
          pwName: node.name,
          name: node.description,
          bluetooth: node.bluetooth,
          state: bus === undefined ? "free" : "taken",
          takenBy: bus?.id ?? null,
        }
      })
    for (const bus of direction === "output" ? this.cfg.buses : []) {
      if (bus.devicePwName !== null && nodeByName(this.graph, bus.devicePwName) === undefined) {
        items.push({
          pwName: bus.devicePwName,
          name: bus.devicePwName,
          bluetooth: bus.devicePwName.startsWith("bluez_"),
          state: "off",
          takenBy: bus.id,
        })
      }
    }
    const rank = { free: 0, taken: 1, off: 2 }
    return JSON.stringify(items.sort((a, b) => rank[a.state] - rank[b.state]))
  }

  // ---- D-Bus actions: reducers validate (and throw pt-BR messages), then the plan is applied ----

  async setRoute(sourceId: string, busId: string, on: boolean): Promise<void> {
    this.requireSource(sourceId)
    await this.commit(setRoute(this.cfg, sourceId, busId, on))
  }

  async setVolume(targetId: string, percent: number): Promise<void> {
    this.assertLive()
    const next = setVolume(this.cfg, targetId, percent)
    this.requireTarget(targetId)
    this.store.set(next)
    await this.writeControl(targetId, { field: "volume", value: percent })
  }

  async setMute(targetId: string, muted: boolean): Promise<void> {
    this.assertLive()
    this.requireTarget(targetId)
    this.store.set(setMute(this.cfg, targetId, muted))
    await this.writeControl(targetId, { field: "muted", value: muted })
  }

  async createBus(kind: BusKind, devicePwName: string, alias: string): Promise<string> {
    const next = createBus(this.cfg, kind, devicePwName, alias)
    await this.commit(next)
    return next.buses[next.buses.length - 1]?.id ?? ""
  }

  async removeBus(busId: string): Promise<void> {
    const before = this.cfg
    const next = removeBus(before, busId)
    await this.commit(next)
    if (before.prefs.defaultOutput && !next.prefs.defaultOutput) {
      await this.restoreOutput()
    }
    if (before.prefs.defaultMic === busId && next.prefs.defaultMic === null) {
      await this.restoreMic()
    }
  }

  async rename(targetId: string, name: string): Promise<void> {
    this.requireTarget(targetId)
    const isBus = isBusId(targetId)
    await this.commit(isBus ? renameBus(this.cfg, targetId, name) : renameSource(this.cfg, targetId, name))
  }

  async changeDevice(targetId: string, pwName: string): Promise<void> {
    await this.commit(changeDevice(this.cfg, targetId, pwName))
  }

  async setDelay(busId: string, ms: number): Promise<void> {
    await this.commit(setDelay(this.cfg, busId, ms))
  }

  async reorder(group: OrderGroup, ids: string[]): Promise<void> {
    await this.commit(reorder(this.cfg, group, ids))
  }

  async setPinned(targetId: string, pinned: boolean): Promise<void> {
    this.requireTarget(targetId)
    const isBus = isBusId(targetId)
    await this.commit(
      isBus ? setBusPinned(this.cfg, targetId, pinned) : setSourceFlag(this.cfg, targetId, "pinned", pinned)
    )
  }

  async setHidden(targetId: string, hidden: boolean): Promise<void> {
    this.requireSource(targetId)
    await this.commit(setSourceFlag(this.cfg, targetId, "hidden", hidden))
  }

  async setRememberRoutes(sourceId: string, remember: boolean): Promise<void> {
    this.requireSource(sourceId)
    await this.commit(setSourceFlag(this.cfg, sourceId, "rememberRoutes", remember))
  }

  async makeDefaultOutput(): Promise<void> {
    const system = nodeByName(this.graph, SYSTEM_NODE)
    if (system === undefined) {
      throw new Error(SYSTEM_NOT_READY)
    }
    if (!hasConnectedHardware(this.cfg, this.graph)) {
      throw new Error(NEEDS_OUTPUT)
    }
    const { defaults } = this.graph
    await this.setDefault(system)
    let next = setPref(this.cfg, "defaultOutput", true)
    if (defaults.sink !== null && !holdsDefault(defaults, "sink", isMixerOutput)) {
      next = setPref(next, "previousSink", defaults.sink)
    }
    await this.commit(next)
  }

  // The device is chosen before anything changes, so a missing one leaves the toggle on with a message.
  async releaseDefaultOutput(): Promise<void> {
    const previous = this.cfg.prefs.previousSink
    const device = previous === null ? undefined : nodeByName(this.graph, previous)
    if (device?.kind !== "hw-sink") {
      throw new Error(NO_PREVIOUS_OUTPUT)
    }
    if (holdsDefault(this.graph.defaults, "sink", isMixerOutput)) {
      await this.setDefault(device)
    }
    await this.commit(setPref(this.cfg, "defaultOutput", false))
  }

  async moveAppInput(appId: string, sourcePwName: string): Promise<void> {
    this.assertLive()
    const mic = nodeByName(this.graph, sourcePwName)
    if (mic?.kind !== "hw-source") {
      throw new Error(MIC_GONE)
    }
    const streams = captureStreams(this.graph, appId)
    if (streams.length === 0) {
      throw new Error(APP_NOT_RECORDING)
    }
    const moved = await Promise.all(streams.map((stream) => pwSetTarget(stream.id, mic.name)))
    if (!moved.every((result) => result.ok)) {
      throw new Error(MOVE_FAILED)
    }
  }

  // A virtual bus or a physical mic. previousSource is only taken from a default that is not already sid-mixer's own
  // choice, so changing the main mic again keeps what GNOME had before sid-mixer.
  async setDefaultMic(id: string): Promise<void> {
    this.assertLive()
    if (isBusId(id)) {
      // A virtual bus's output node comes up a moment after the bus (and reaches the daemon's graph a moment after
      // that): wait for it the way FirstRunSetup waits for its route. An unknown bus throws at once.
      await this.waitFor(() => resolveDefaultMic(this.graph, this.cfg, id) !== undefined)
      this.assertLive()
    }
    const node = resolveDefaultMic(this.graph, this.cfg, id)
    if (node === undefined) {
      throw new Error(isBusId(id) ? MIC_NOT_READY : MIC_GONE)
    }
    const { defaults } = this.graph
    const chosen = this.cfg.prefs.defaultMic
    const held = holdsDefault(defaults, "source", (name) => isMixerMic(name, chosen))
    await this.setDefault(node)
    let next = setPref(this.cfg, "defaultMic", id)
    if (defaults.source !== null && !held) {
      next = setPref(next, "previousSource", defaults.source)
    }
    await this.commit(next)
  }

  async setAutostart(on: boolean): Promise<void> {
    this.assertLive()
    await setAutostart(on)
    this.autostart = on
    await this.commit(setPref(this.cfg, "autostart", on))
  }

  async firstRunSetup(devicePwName: string): Promise<void> {
    const created = createBus(this.cfg, "hardware", devicePwName, "")
    const bus = created.buses[created.buses.length - 1]
    const busId = bus?.id ?? ""
    if (bus === undefined || !isBusConnected(this.graph, bus)) {
      throw new Error(NEEDS_OUTPUT)
    }
    await this.commit(setRoute(created, SYSTEM_ID, busId, true))
    // Switch the default only once the route exists, so the sound does not drop in between.
    await this.waitFor(() => this.isFed(busId))
    await this.makeDefaultOutput()
  }

  // Plays into the sink of every connected hardware bus, so the beep comes out of all the outputs together.
  async playTestBeep(): Promise<void> {
    this.assertLive()
    const targets = beepTargets(this.graph, this.cfg)
    if (targets.length === 0) {
      throw new Error(BEEP_NO_OUTPUT)
    }
    const results = await playTestBeep(targets)
    results.forEach((result, index) => {
      if (!result.ok) {
        console.log(`sid-mixerd: pw-play into ${targets[index]} failed: ${result.err.trim()}`)
      }
    })
    if (!results.some((result) => result.ok)) {
      throw new Error(BEEP_FAILED)
    }
  }

  // ---- PipeWire events ----

  private onSnapshot(snapshot: PwSnapshot): void {
    if (this.stopping) {
      return
    }
    this.graph = parseGraph(snapshot.objects)
    this.graphGeneration++
    this.lastGraph = this.graph
    this.version = snapshot.version
    this.connected = true
    this.disconnectedSince = null
    this.reconcile()
  }

  private onLost(): void {
    if (this.stopping) {
      return
    }
    this.connected = false
    this.disconnectedSince ??= new Date().toISOString()
    this.graph = parseGraph([])
    // The loopbacks keep running: pw-dump can end while PipeWire is fine, and when PipeWire is gone they exit by
    // themselves (canRun keeps them from starting again until it is back). planReconcile sorts out their nodes.
    this.assertedOutput = false
    this.assertedMic = false
    this.systemSeen = -1
    this.controlPushes.clear()
    this.lastSet.clear()
    this.publish()
  }

  // ---- reconcile: one serialized pass at a time; callers get the promise of the pass that covers them ----

  private assertLive(): void {
    if (this.stopping) {
      throw new Error(STOPPING)
    }
  }

  private requireSource(id: string): void {
    if (!sourceExists(this.graph, this.cfg, id)) {
      throw new Error(UNKNOWN_SOURCE)
    }
  }

  // A bus (the reducers check that it exists) or a source that exists: never an arbitrary node name.
  private requireTarget(id: string): void {
    if (!isBusId(id)) {
      this.requireSource(id)
    }
  }

  private commit(next: Config): Promise<void> {
    this.assertLive()
    this.store.set(next)
    return this.reconcile()
  }

  private reconcile(): Promise<void> {
    if (this.stopping) {
      return this.running ?? Promise.resolve()
    }
    if (this.running !== null) {
      this.dirty = true
      return this.running
    }
    this.running = (async () => {
      do {
        this.dirty = false
        try {
          await this.pass()
        } catch (error) {
          console.log(`sid-mixerd: reconcile failed: ${error}`)
        }
      } while (this.dirty && !this.stopping)
    })().finally(() => {
      this.running = null
    })
    return this.running
  }

  private cancelRecheck(): void {
    if (this.recheck !== 0) {
      GLib.source_remove(this.recheck)
      this.recheck = 0
    }
  }

  private recheckIn(ms: number): void {
    if (this.recheck === 0 && !this.stopping) {
      this.recheck = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        this.recheck = 0
        this.reconcile()
        return GLib.SOURCE_REMOVE
      })
    }
  }

  private async pass(): Promise<void> {
    if (this.stopping) {
      return
    }
    this.monitor.setMetadataPoll(this.cfg.prefs.defaultOutput || this.cfg.prefs.defaultMic !== null)
    if (!this.connected) {
      this.publish()
      return
    }
    if (!(await this.adopt())) {
      return
    }
    this.forgetGoneApps()
    this.adoptControls()
    const cfg = this.cfg
    const graph = this.graph
    const plan = planReconcile(graph, cfg)

    this.loops.ensure(systemLoopback())
    const create = new Set(plan.createBuses)
    for (const bus of cfg.buses) {
      const spec = busLoopback(bus)
      if (create.has(bus.id) || (this.loops.has(bus.id) && isBusConnected(graph, bus))) {
        this.loops.ensure(spec)
      } else if (this.loops.changed(spec)) {
        void this.loops.stop(bus.id)
      }
    }
    for (const key of this.loops.keys()) {
      if (key !== SYSTEM_KEY && !cfg.buses.some((bus) => bus.id === key)) {
        void this.loops.stop(key)
      }
    }

    const restart = new Set(plan.restartBuses)
    for (const bus of cfg.buses) {
      if (
        !restart.has(bus.id) &&
        busDevice(graph, bus) !== undefined &&
        nodeByName(graph, busOutNodeName(bus.id)) !== undefined
      ) {
        this.loops.linked(bus.id)
      }
    }
    if (this.settling()) {
      this.recheckIn(SETTLE_MS)
    } else {
      await this.destroy(plan.destroyNodes)
      for (const id of restart) {
        this.loops.relink(id)
      }
    }

    await this.applyLinks(cfg, graph)
    await this.applyVolumes()
    await this.assertDefaults(cfg, graph)
    this.publish()
  }

  // Nodes left by a previous daemon (or a PipeWire restart) are removed before anything is created.
  private async adopt(): Promise<boolean> {
    if (this.adopted) {
      return true
    }
    this.adopted = true
    const stale = [...this.graph.nodes.values()].filter((node) => node.kind === "sid")
    if (stale.length === 0) {
      return true
    }
    console.log(`sid-mixerd: removing ${stale.length} stale sid-mixer node(s)`)
    await this.destroy(stale.map((node) => node.id))
    this.recheckIn(500)
    this.publish()
    return false
  }

  // Push saved controls to a newly created system loopback. Hardware sinks keep their own controls
  // across daemon restarts, bus creation and device changes.
  private adoptControls(): void {
    const system = nodeByName(this.graph, SYSTEM_NODE)
    if (system !== undefined && system.id !== this.systemSeen) {
      this.systemSeen = system.id
      for (const field of ["volume", "muted"] as const) {
        const key = this.controlKey(SYSTEM_ID, field)
        if (this.controlPushes.get(key)?.nodeId !== system.id) {
          this.controlPushes.set(key, { nodeId: system.id, generation: null, until: Date.now() + PUSH_MS })
        }
      }
    }
    const hold = (id: string, field: ControlField, node: Node, matches: boolean): boolean => {
      const key = this.controlKey(id, field)
      if (this.controlWrites.has(key)) {
        return true
      }
      const push = this.controlPushes.get(key)
      const now = Date.now()
      if (push?.nodeId === node.id && now < push.until) {
        const acknowledged = matches && (push.generation === null || this.graphGeneration > push.generation)
        if (!acknowledged) {
          this.recheckIn(Math.min(SETTLE_MS, push.until - now))
          return true
        }
      }
      this.controlPushes.delete(key)
      return false
    }
    const withSystem = adoptSystemOutput(this.graph, this.cfg, hold)
    const next = adoptHardwareBuses(this.graph, withSystem, hold)
    if (next !== this.cfg) {
      this.store.set(next)
    }
  }

  private canRun(key: string): boolean {
    const bus = this.cfg.buses.find((candidate) => candidate.id === key)
    return this.connected && (key === SYSTEM_KEY || (bus !== undefined && isBusConnected(this.graph, bus)))
  }

  private async destroy(ids: number[]): Promise<void> {
    const results = await Promise.all(ids.map((id) => pwDestroy(id)))
    results.forEach((result, index) => {
      if (!result.ok) {
        console.log(`sid-mixerd: pw-cli destroy ${ids[index]} failed: ${result.err.trim()}`)
      }
    })
  }

  // A just (re)started loopback is still being linked by WirePlumber: do not judge it yet.
  private settling(): boolean {
    return this.loops.keys().some((key) => this.loops.startedAgoMs(key) < SETTLE_MS)
  }

  private async applyLinks(cfg: Config, graph: Graph): Promise<void> {
    const plan = planLinks(graph, cfg)
    const planned = new Map(graph.links.map((link) => [link.id, link]))
    for (const id of plan.remove) {
      // Link ids are reused and the graph moved on while earlier commands ran: cut only the link that was planned.
      const was = planned.get(id)
      const now = this.graph.links.find((link) => link.id === id)
      if (now === undefined || now.outPort !== was?.outPort || now.inPort !== was?.inPort) {
        continue
      }
      if (this.due(`unlink|${id}`)) {
        await pwUnlink(id)
      }
    }
    const adds = plan.add.filter(([outPort, inPort]) => this.due(`link|${outPort}|${inPort}`))
    await Promise.all(
      adds.map(async ([outPort, inPort]) => {
        const result = await pwLink(outPort, inPort)
        if (!result.ok && !result.err.includes("File exists")) {
          const source = this.sourceOfPort(graph, outPort)
          console.log(`sid-mixerd: pw-link ${outPort} ${inPort} failed: ${result.err.trim()}`)
          this.out.error(source ?? "", "Não consegui conectar essa rota. Tente de novo.")
        }
      })
    )
  }

  private sourceOfPort(graph: Graph, portId: number): string | undefined {
    const port = graph.ports.get(portId)
    const node = port === undefined ? undefined : graph.nodes.get(port.nodeId)
    if (node === undefined) {
      return undefined
    }
    if (node.name === SYSTEM_OUT_NODE) {
      return SYSTEM_ID
    }
    return node.kind === "app-stream" ? appSourceId(node) : node.name
  }

  private controlKey(targetId: string, field: ControlField): string {
    return `${field}|${targetId}`
  }

  private async writeControl(targetId: string, write: ControlWrite): Promise<void> {
    const key = this.controlKey(targetId, write.field)
    const bus = this.cfg.buses.find(({ id }) => id === targetId)
    const done = this.controlWrites.enqueue(key, async () => {
      // A queued request belongs to the device selected when the request arrived.
      const current = this.cfg.buses.find(({ id }) => id === targetId)
      if (bus !== undefined && (current === undefined || current.devicePwName !== bus.devicePwName)) {
        return
      }
      const nodes = volumeNodes(this.graph, this.cfg, targetId)
      const [node] = nodes
      const push =
        node !== undefined && (targetId === SYSTEM_ID || bus?.kind === "hardware")
          ? { nodeId: node.id, generation: this.graphGeneration, until: Date.now() + PUSH_MS }
          : undefined
      if (push !== undefined) {
        this.controlPushes.set(key, push)
      }
      const results = await Promise.all(
        nodes.map((node) => {
          // Background reconciliation can still be looking at the pre-write snapshot.
          this.lastSet.set(this.controlKey(String(node.id), write.field), Date.now())
          return this.applyControl(node, write)
        })
      )
      if (push !== undefined && this.controlPushes.get(key) === push) {
        push.until = Date.now() + PUSH_MS
      }
      for (const result of results) {
        if (!result.ok) {
          console.log(`sid-mixerd: wpctl for ${targetId} failed: ${result.err.trim()}`)
        }
      }
    })
    this.publish()
    await done
    void this.reconcile()
  }

  private applyControl(node: Node, write: ControlWrite): Promise<Result> {
    return write.field === "volume" ? wpctlVolume(node.id, write.value) : wpctlMute(node.id, write.value)
  }

  private applyVolumes(): Promise<unknown> {
    const { cfg, graph } = this
    const jobs: Promise<unknown>[] = []
    const apply = (id: string, nodes: Node[], write: ControlWrite): void => {
      const key = this.controlKey(id, write.field)
      if (this.controlWrites.has(key) || this.stopping) {
        return
      }
      const changed = nodes.filter(
        (node) => node[write.field] !== write.value && this.due(this.controlKey(String(node.id), write.field))
      )
      if (changed.length > 0) {
        jobs.push(
          this.controlWrites.enqueue(key, () => Promise.all(changed.map((node) => this.applyControl(node, write))))
        )
      }
    }
    for (const [id, { volume, muted }] of Object.entries(cfg.sources)) {
      if (id === SYSTEM_ID) {
        continue
      }
      const nodes = volumeNodes(graph, cfg, id)
      if (volume !== undefined) {
        apply(id, nodes, { field: "volume", value: volume })
      }
      if (muted !== undefined) {
        apply(id, nodes, { field: "muted", value: muted })
      }
    }
    const system = volumeNodes(graph, cfg, SYSTEM_ID)
    const own = cfg.sources[SYSTEM_ID]
    if (this.controlPushes.get(this.controlKey(SYSTEM_ID, "volume"))?.generation === null) {
      apply(SYSTEM_ID, system, { field: "volume", value: own?.volume ?? 100 })
    }
    if (this.controlPushes.get(this.controlKey(SYSTEM_ID, "muted"))?.generation === null) {
      apply(SYSTEM_ID, system, { field: "muted", value: own?.muted ?? false })
    }
    for (const bus of cfg.buses) {
      const sink = nodeByName(graph, busNodeName(bus.id))
      if (sink !== undefined) {
        const id = bus.kind === "hardware" ? sink.name : bus.id
        apply(id, [sink], { field: "volume", value: bus.kind === "hardware" ? 100 : bus.volume })
        apply(id, [sink], { field: "muted", value: bus.kind === "virtual" && bus.muted })
      }
    }
    return Promise.all(jobs)
  }

  // Throttle: at most one wpctl write per node and field each second, so a node that never
  // reports the value we set cannot make us loop. Callers only ask while the wanted value still differs, so a
  // throttled write is retried after the settle time: the last value always lands.
  private due(key: string): boolean {
    const now = Date.now()
    if (now - (this.lastSet.get(key) ?? 0) < SETTLE_MS) {
      this.recheckIn(SETTLE_MS)
      return false
    }
    this.lastSet.set(key, now)
    return true
  }

  // With "remember routes" off, an app's routes go away when its stream does.
  private forgetGoneApps(): void {
    const present = new Set(
      [...this.graph.nodes.values()].filter((node) => node.kind === "app-stream").map((node) => appSourceId(node))
    )
    let cfg = this.cfg
    for (const id of this.apps) {
      if (!present.has(id) && cfg.sources[id]?.rememberRoutes === false) {
        for (const [busId, on] of Object.entries(cfg.routes[id] ?? {})) {
          cfg = on ? setRoute(cfg, id, busId, false) : cfg
        }
      }
    }
    this.apps = present
    if (cfg !== this.cfg) {
      this.store.set(cfg)
    }
  }

  // Assert the saved defaults at startup and when a device returns after a fallback.
  private async assertDefaults(cfg: Config, graph: Graph): Promise<void> {
    const system = nodeByName(graph, SYSTEM_NODE)
    const connectedOutput = hasConnectedHardware(cfg, graph)
    // Give the default back while every hardware bus is unplugged. A successful restore allows reassertion later.
    if (cfg.prefs.defaultOutput && !connectedOutput) {
      if (await this.restoreOutput(false)) {
        this.assertedOutput = false
      }
    } else if (!this.assertedOutput && cfg.prefs.defaultOutput && system !== undefined) {
      this.assertedOutput = true
      if (graph.defaults.sink !== SYSTEM_NODE) {
        const current = graph.defaults.sink
        if (current !== null && !holdsDefault(graph.defaults, "sink", isMixerOutput)) {
          this.store.set(setPref(this.cfg, "previousSink", current))
        }
        await this.switchDefault(system.id)
      }
    }
    const micOut = defaultMicNode(graph, cfg)
    const chosen = cfg.prefs.defaultMic
    if (chosen !== null && !isBusId(chosen) && micOut === undefined) {
      if (await this.restoreMic(false)) {
        this.assertedMic = false
      }
    } else if (!this.assertedMic && micOut !== undefined) {
      this.assertedMic = true
      if (graph.defaults.source !== micOut.name) {
        const current = graph.defaults.source
        if (current !== null && !holdsDefault(graph.defaults, "source", (name) => isMixerMic(name, chosen))) {
          this.store.set(setPref(this.cfg, "previousSource", current))
        }
        await this.switchDefault(micOut.id)
      }
    }
  }

  private async setDefault(node: Node): Promise<void> {
    this.assertLive()
    if (!(await this.switchDefault(node.id)).ok) {
      throw new Error(DEFAULT_FAILED)
    }
  }

  // wpctl binds the default metadata, which can hide the change it makes from the monitor. Read it again and take it as
  // the graph right away: the monitor's own snapshot comes up to 50 ms later, and a request that follows at once (a
  // bus removed just after it became the default mic) must not be decided on the view from before this change.
  private async switchDefault(nodeId: number): Promise<Result> {
    const result = await wpctlSetDefault(nodeId)
    if (!this.stopping) {
      const now = await this.monitor.current()
      if (now !== null) {
        this.onSnapshot(now)
      }
    }
    return result
  }

  // A restore someone asked for (a bus removed, the service stopping) is decided on the graph as PipeWire reports it
  // now: the daemon's graph can trail it, and a default the monitor never heard about is wrong for good. The checks
  // that run on every pass use the daemon's graph (`fresh` false): they come round again with the next one, and a
  // pw-dump per pass would not do. Once pw-dump is gone (the whole service is being stopped) the live graph is empty
  // and would make these look as if there was nothing to restore, so the last graph reported counts.
  private async restoreGraph(fresh: boolean): Promise<Graph> {
    const now = fresh && this.connected ? await this.monitor.current() : null
    return now !== null ? parseGraph(now.objects) : this.connected ? this.graph : this.lastGraph
  }

  private async restoreOutput(fresh = true): Promise<boolean> {
    const graph = await this.restoreGraph(fresh)
    const previous = this.cfg.prefs.previousSink
    const node = previous === null ? undefined : nodeByName(graph, previous)
    if (node?.kind === "hw-sink" && holdsDefault(graph.defaults, "sink", isMixerOutput)) {
      console.log(`sid-mixerd: default output back to ${node.name}`)
      return (await this.switchDefault(node.id)).ok
    }
    return false
  }

  // Gives the default mic back when sid-mixer holds it: a virtual bus's output, or the physical mic it chose.
  private async restoreMic(fresh = true): Promise<boolean> {
    const graph = await this.restoreGraph(fresh)
    const { defaultMic, previousSource } = this.cfg.prefs
    const node = previousSource === null ? undefined : nodeByName(graph, previousSource)
    const needsRestore = (name: string): boolean => name !== previousSource && isMixerMic(name, defaultMic)
    if (node?.kind === "hw-source" && holdsDefault(graph.defaults, "source", needsRestore)) {
      console.log(`sid-mixerd: default mic back to ${node.name}`)
      return (await this.switchDefault(node.id)).ok
    }
    return false
  }

  // ---- state ----

  private isFed(busId: string): boolean {
    const sink = nodeByName(this.graph, busNodeName(busId))
    const ins = new Set(sink?.ports.in.map((port) => port.id))
    return this.graph.links.some((link) => ins.has(link.inPort))
  }

  private async waitFor(done: () => boolean): Promise<void> {
    for (let waited = 0; waited < READY_TIMEOUT_MS && !done(); waited += 100) {
      await delay(100)
    }
  }

  private buildState(): State {
    const { graph } = this
    const cfg = this.cfg
    return buildState(graph, cfg, {
      pipewireVersion: this.version,
      connected: this.connected,
      disconnectedSince: this.disconnectedSince,
      gnomeOutputName: gnomeOutput(graph, cfg)?.description ?? null,
      autostart: this.autostart,
    })
  }

  private publish(): void {
    const state = this.buildState()
    const json = JSON.stringify(state)
    this.meter.setTargets(this.levelTargets(state))
    if (json !== this.lastJson) {
      this.lastJson = json
      this.out.state(json)
    }
  }

  private levelTargets(state: State): LevelTarget[] {
    const targets: LevelTarget[] = []
    for (const source of state.sources) {
      if (source.connected && nodeByName(this.graph, source.pwName) !== undefined) {
        targets.push({ id: source.id, node: source.pwName, sink: source.kind === "system" })
      }
    }
    for (const bus of state.buses) {
      if (bus.connected && nodeByName(this.graph, busNodeName(bus.id)) !== undefined) {
        targets.push({ id: bus.id, node: busNodeName(bus.id), sink: true })
      }
    }
    return targets
  }
}
