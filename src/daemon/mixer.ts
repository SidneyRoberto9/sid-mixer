import GLib from "gi://GLib"
import {
  changeDevice,
  createBus,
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
import {
  APP_PREFIX,
  appSourceId,
  busNodeName,
  busOutNodeName,
  captureStreams,
  isBusConnected,
  nodeByName,
  planLinks,
  planReconcile,
  SYSTEM_ID,
  SYSTEM_NODE,
  SYSTEM_OUT_NODE,
} from "../core/planner.js"
import { parseGraph } from "../core/pwgraph.js"
import { buildState, gnomeOutput } from "../core/state.js"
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
import { delay } from "./exec.js"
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
const VOLUME_TOLERANCE_DB = 0.15
const READY_TIMEOUT_MS = 4000

const SYSTEM_NOT_READY = "O som do sistema do sid-mixer ainda está iniciando. Tente de novo em instantes."
const MIC_NOT_READY = "O microfone virtual ainda está iniciando. Tente de novo em instantes."
const NEEDS_OUTPUT = "Crie uma saída física antes de tornar o sid-mixer o padrão."
const DEFAULT_FAILED = "Não consegui trocar o padrão do GNOME. Tente de novo."
const BEEP_FAILED = "Não consegui tocar o som de teste."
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

// undefined = leave the node as it is
type Want = { db: number | null | undefined; muted: boolean | undefined }

const sameDb = (actual: number | null, want: number | null): boolean =>
  want === null ? actual === null : actual !== null && Math.abs(actual - want) <= VOLUME_TOLERANCE_DB

const hasHardware = (cfg: Config): boolean => cfg.buses.some((bus) => bus.kind === "hardware")

// The daemon is an adapter: it feeds PipeWire's graph and the config to core, performs the plan
// core returns through the CLI tools, and publishes core's State.
export class Mixer {
  private graph: Graph = parseGraph([])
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

  // Restores what GNOME had before sid-mixer took over, then stops everything it started.
  async shutdown(): Promise<void> {
    this.monitor.stop()
    this.meter.shutdown()
    await this.restoreOutput()
    await this.restoreMic()
    await this.loops.stopAll()
    this.store.flush()
  }

  get cfg(): Config {
    return this.store.config
  }

  stateJson(): string {
    return JSON.stringify(this.buildState())
  }

  subscribeLevels(on: boolean, sender: string): void {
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
    await this.commit(setRoute(this.cfg, sourceId, busId, on))
  }

  async setVolume(targetId: string, db: number): Promise<void> {
    await this.commit(setVolume(this.cfg, targetId, db))
  }

  async setMute(targetId: string, muted: boolean): Promise<void> {
    await this.commit(setMute(this.cfg, targetId, muted))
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
    if (before.prefs.defaultMicBus === busId && next.prefs.defaultMicBus === null) {
      await this.restoreMic()
    }
  }

  async rename(targetId: string, name: string): Promise<void> {
    const isBus = this.cfg.buses.some((bus) => bus.id === targetId)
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
    const isBus = this.cfg.buses.some((bus) => bus.id === targetId)
    await this.commit(
      isBus ? setBusPinned(this.cfg, targetId, pinned) : setSourceFlag(this.cfg, targetId, "pinned", pinned)
    )
  }

  async setHidden(targetId: string, hidden: boolean): Promise<void> {
    await this.commit(setSourceFlag(this.cfg, targetId, "hidden", hidden))
  }

  async setRememberRoutes(sourceId: string, remember: boolean): Promise<void> {
    await this.commit(setSourceFlag(this.cfg, sourceId, "rememberRoutes", remember))
  }

  async makeDefaultOutput(): Promise<void> {
    const system = nodeByName(this.graph, SYSTEM_NODE)
    if (system === undefined) {
      throw new Error(SYSTEM_NOT_READY)
    }
    if (!hasHardware(this.cfg)) {
      throw new Error(NEEDS_OUTPUT)
    }
    const current = this.graph.defaults.sink
    await this.setDefault(system)
    let next = setPref(this.cfg, "defaultOutput", true)
    if (current !== null && current !== SYSTEM_NODE) {
      next = setPref(next, "previousSink", current)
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
    if (this.graph.defaults.sink === SYSTEM_NODE) {
      await this.setDefault(device)
    }
    await this.commit(setPref(this.cfg, "defaultOutput", false))
  }

  async moveAppInput(appId: string, sourcePwName: string): Promise<void> {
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

  async setDefaultMic(busId: string): Promise<void> {
    setPref(this.cfg, "defaultMicBus", busId)
    const out = nodeByName(this.graph, busOutNodeName(busId))
    if (out === undefined) {
      throw new Error(MIC_NOT_READY)
    }
    const current = this.graph.defaults.source
    await this.setDefault(out)
    let next = setPref(this.cfg, "defaultMicBus", busId)
    if (current !== null && !current.startsWith(NODE_PREFIX)) {
      next = setPref(next, "previousSource", current)
    }
    await this.commit(next)
  }

  async setAutostart(on: boolean): Promise<void> {
    await setAutostart(on)
    this.autostart = on
    await this.commit(setPref(this.cfg, "autostart", on))
  }

  async firstRunSetup(devicePwName: string): Promise<void> {
    const created = createBus(this.cfg, "hardware", devicePwName, "")
    const busId = created.buses[created.buses.length - 1]?.id ?? ""
    await this.commit(setRoute(created, SYSTEM_ID, busId, true))
    // Switch the default only once the route exists, so the sound does not drop in between.
    await this.waitFor(() => this.isFed(busId))
    await this.makeDefaultOutput()
  }

  async playTestBeep(): Promise<void> {
    if (!(await playTestBeep(SYSTEM_NODE)).ok) {
      throw new Error(BEEP_FAILED)
    }
  }

  // ---- PipeWire events ----

  private onSnapshot(snapshot: PwSnapshot): void {
    this.graph = parseGraph(snapshot.objects)
    this.version = snapshot.version
    this.connected = true
    this.disconnectedSince = null
    this.reconcile()
  }

  private onLost(): void {
    this.connected = false
    this.disconnectedSince ??= new Date().toISOString()
    this.graph = parseGraph([])
    this.adopted = false
    this.assertedOutput = false
    this.assertedMic = false
    this.loops.stopAll()
    this.publish()
  }

  // ---- reconcile: one serialized pass at a time; callers get the promise of the pass that covers them ----

  private commit(next: Config): Promise<void> {
    this.store.set(next)
    return this.reconcile()
  }

  private reconcile(): Promise<void> {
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
      } while (this.dirty)
    })().finally(() => {
      this.running = null
    })
    return this.running
  }

  private recheckIn(ms: number): void {
    if (this.recheck === 0) {
      this.recheck = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        this.recheck = 0
        this.reconcile()
        return GLib.SOURCE_REMOVE
      })
    }
  }

  private async pass(): Promise<void> {
    if (!this.connected) {
      this.publish()
      return
    }
    if (!(await this.adopt())) {
      return
    }
    this.forgetGoneApps()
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
        this.loops.stop(bus.id)
      }
    }
    for (const key of this.loops.keys()) {
      if (key !== SYSTEM_KEY && !cfg.buses.some((bus) => bus.id === key)) {
        this.loops.stop(key)
      }
    }

    if (this.settling()) {
      this.recheckIn(SETTLE_MS)
    } else {
      await this.destroy(plan.destroyNodes)
      for (const id of plan.restartBuses) {
        this.loops.restart(id)
      }
    }

    await this.applyLinks(cfg, graph)
    await this.applyVolumes(cfg, graph)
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

  private canRun(key: string): boolean {
    const bus = this.cfg.buses.find((candidate) => candidate.id === key)
    return key === SYSTEM_KEY || (bus !== undefined && isBusConnected(this.graph, bus))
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
    for (const id of plan.remove) {
      if (this.due(`unlink|${id}`)) {
        await pwUnlink(id)
      }
    }
    for (const [outPort, inPort] of plan.add) {
      if (!this.due(`link|${outPort}|${inPort}`)) {
        continue
      }
      const result = await pwLink(outPort, inPort)
      if (!result.ok && !result.err.includes("File exists")) {
        const source = this.sourceOfPort(graph, outPort)
        console.log(`sid-mixerd: pw-link ${outPort} ${inPort} failed: ${result.err.trim()}`)
        this.out.error(source ?? "", "Não consegui conectar essa rota. Tente de novo.")
      }
    }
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

  private nodesOf(graph: Graph, cfg: Config, targetId: string): Node[] {
    if (targetId === SYSTEM_ID) {
      return [nodeByName(graph, SYSTEM_NODE)].filter((node): node is Node => node !== undefined)
    }
    if (cfg.buses.some((bus) => bus.id === targetId)) {
      return [nodeByName(graph, busNodeName(targetId))].filter((node): node is Node => node !== undefined)
    }
    if (targetId.startsWith(APP_PREFIX)) {
      return [...graph.nodes.values()].filter((node) => node.kind === "app-stream" && appSourceId(node) === targetId)
    }
    return [nodeByName(graph, targetId)].filter((node): node is Node => node !== undefined)
  }

  // Buses and Som do sistema always carry the configured volume; mics and apps only once the person set one.
  private applyVolumes(cfg: Config, graph: Graph): Promise<unknown> {
    const wants = new Map<string, Want>()
    for (const [id, source] of Object.entries(cfg.sources)) {
      wants.set(id, { db: source.volumeDb, muted: source.muted })
    }
    wants.set(SYSTEM_ID, { db: cfg.sources[SYSTEM_ID]?.volumeDb ?? 0, muted: cfg.sources[SYSTEM_ID]?.muted ?? false })
    for (const bus of cfg.buses) {
      wants.set(bus.id, { db: bus.volumeDb, muted: bus.muted })
    }
    const jobs: Promise<unknown>[] = []
    for (const [id, want] of wants) {
      for (const node of this.nodesOf(graph, cfg, id)) {
        if (want.db !== undefined && !sameDb(node.volumeDb, want.db) && this.due(`${node.id}|v`)) {
          jobs.push(wpctlVolume(node.id, want.db))
        }
        if (want.muted !== undefined && node.muted !== want.muted && this.due(`${node.id}|m`)) {
          jobs.push(wpctlMute(node.id, want.muted))
        }
      }
    }
    return Promise.all(jobs)
  }

  // Throttle: at most one wpctl write per node and field each second, so a node that never
  // reports the value we set cannot make us loop.
  private due(key: string): boolean {
    const now = Date.now()
    if (now - (this.lastSet.get(key) ?? 0) < SETTLE_MS) {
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

  // Once per daemon run (autostart at login): put sid-mixer back as GNOME's default if the person chose that.
  private async assertDefaults(cfg: Config, graph: Graph): Promise<void> {
    const system = nodeByName(graph, SYSTEM_NODE)
    if (!this.assertedOutput && cfg.prefs.defaultOutput && system !== undefined && hasHardware(cfg)) {
      this.assertedOutput = true
      if (graph.defaults.sink !== SYSTEM_NODE) {
        const current = graph.defaults.sink
        if (current !== null) {
          this.store.set(setPref(this.cfg, "previousSink", current))
        }
        await wpctlSetDefault(system.id)
      }
    }
    const mic = cfg.prefs.defaultMicBus
    const micOut = mic === null ? undefined : nodeByName(graph, busOutNodeName(mic))
    if (!this.assertedMic && micOut !== undefined) {
      this.assertedMic = true
      if (graph.defaults.source !== micOut.name) {
        const current = graph.defaults.source
        if (current !== null && !current.startsWith(NODE_PREFIX)) {
          this.store.set(setPref(this.cfg, "previousSource", current))
        }
        await wpctlSetDefault(micOut.id)
      }
    }
  }

  private async setDefault(node: Node): Promise<void> {
    if (!(await wpctlSetDefault(node.id)).ok) {
      throw new Error(DEFAULT_FAILED)
    }
  }

  private async restoreOutput(): Promise<void> {
    const previous = this.cfg.prefs.previousSink
    const node = previous === null ? undefined : nodeByName(this.graph, previous)
    if (this.graph.defaults.sink === SYSTEM_NODE && node?.kind === "hw-sink") {
      console.log(`sid-mixerd: default output back to ${node.name}`)
      await wpctlSetDefault(node.id)
    }
  }

  private async restoreMic(): Promise<void> {
    const previous = this.cfg.prefs.previousSource
    const node = previous === null ? undefined : nodeByName(this.graph, previous)
    if (this.graph.defaults.source?.startsWith(NODE_PREFIX) === true && node?.kind === "hw-source") {
      console.log(`sid-mixerd: default mic back to ${node.name}`)
      await wpctlSetDefault(node.id)
    }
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
