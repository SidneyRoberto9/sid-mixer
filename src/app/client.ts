import Gio from "gi://Gio"
import GLib from "gi://GLib"
import {
  BUS_NAME,
  type BusKind,
  type DeviceDirection,
  type DeviceListItem,
  INTERFACE,
  type Levels,
  OBJECT_PATH,
  type OrderGroup,
  type State,
} from "../core/types.js"

type Listener<T extends unknown[]> = (...args: T) => void

const decoder = new TextDecoder()
const readText = (path: string): string => decoder.decode(GLib.file_get_contents(path)[1])

const sharedXml = (): string => {
  const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0])
  const candidates = [
    GLib.build_filenamev([here, "..", "..", "shared", `${BUS_NAME}.xml`]),
    GLib.build_filenamev([here, "..", "shared", `${BUS_NAME}.xml`]),
    GLib.build_filenamev([here, `${BUS_NAME}.xml`]),
  ]
  for (const path of candidates) {
    if (GLib.file_test(path, GLib.FileTest.EXISTS)) {
      return readText(path)
    }
  }

  throw new Error(`${BUS_NAME}.xml not found next to the app`)
}

const cleanError = (error: unknown): Error => {
  if (error instanceof GLib.Error) {
    Gio.DBusError.strip_remote_error(error)

    return new Error(error.message)
  }

  return error instanceof Error ? error : new Error(String(error))
}

let warned = false

// Anything that is not a version-1 State (an older or newer daemon, a truncated message) is treated as no state.
const parseState = (json: string): State | null => {
  let state: State | null = null
  try {
    state = JSON.parse(json) as State
  } catch {
    state = null
  }
  if (
    state?.version === 1 &&
    state.pipewire &&
    Array.isArray(state.sources) &&
    Array.isArray(state.buses) &&
    state.order
  ) {
    return state
  }

  if (!warned) {
    warned = true
    printerr("sid-mixer: ignoring a state that does not match the version 1 contract")
  }

  return null
}

// Thin typed wrapper over the session-bus proxy. It holds no UI state: callers re-render from `State`.
export class MixerClient {
  private proxy: Gio.DBusProxy | null = null
  private stateListeners: Listener<[State | null]>[] = []
  private levelListeners: Listener<[Levels]>[] = []
  private errorListeners: Listener<[string, string]>[] = []
  private ownerListeners: Listener<[boolean]>[] = []
  private levelsWanted = false

  onState(listener: Listener<[State | null]>): void {
    this.stateListeners.push(listener)
  }

  onLevels(listener: Listener<[Levels]>): void {
    this.levelListeners.push(listener)
  }

  onError(listener: Listener<[string, string]>): void {
    this.errorListeners.push(listener)
  }

  onOwner(listener: Listener<[boolean]>): void {
    this.ownerListeners.push(listener)
  }

  start(): void {
    const info = Gio.DBusNodeInfo.new_for_xml(sharedXml()).lookup_interface(INTERFACE)
    Gio.DBusProxy.new_for_bus(
      Gio.BusType.SESSION,
      Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES | Gio.DBusProxyFlags.DO_NOT_AUTO_START,
      info,
      BUS_NAME,
      OBJECT_PATH,
      INTERFACE,
      null,
      ((_source: unknown, result: Gio.AsyncResult) => {
        try {
          this.attach(Gio.DBusProxy.new_for_bus_finish(result))
        } catch (error) {
          printerr(`sid-mixer: cannot reach the session bus: ${String(error)}`)
        }
      }) as never
    )
  }

  private attach(proxy: Gio.DBusProxy): void {
    this.proxy = proxy
    proxy.connect("g-signal", ((
      _proxy: Gio.DBusProxy,
      _sender: string | null,
      signal: string,
      params: GLib.Variant
    ) => {
      const args = params.deepUnpack() as string[]
      if (signal === "StateChanged" && args[0] !== undefined) {
        this.emitState(parseState(args[0]))
      } else if (signal === "Levels" && args[0] !== undefined) {
        for (const listener of this.levelListeners) {
          listener(JSON.parse(args[0]) as Levels)
        }
      } else if (signal === "Error" && args[0] !== undefined && args[1] !== undefined) {
        for (const listener of this.errorListeners) {
          listener(args[0], args[1])
        }
      }
    }) as never)
    proxy.connect("notify::g-name-owner", () => this.syncOwner())
    this.syncOwner()
  }

  private syncOwner(): void {
    const owned = this.proxy?.get_name_owner() != null
    for (const listener of this.ownerListeners) {
      listener(owned)
    }
    if (!owned) {
      this.emitState(null)

      return
    }

    this.getState()
      .then((state) => this.emitState(state))
      .catch((error) => printerr(`sid-mixer: GetState failed: ${String(error)}`))
    if (this.levelsWanted) {
      this.subscribeLevels(true).catch(() => {})
    }
  }

  private emitState(state: State | null): void {
    for (const listener of this.stateListeners) {
      listener(state)
    }
  }

  private call(method: string, params: GLib.Variant | null): Promise<GLib.Variant> {
    return new Promise((resolve, reject) => {
      if (!this.proxy || this.proxy.get_name_owner() === null) {
        reject(new Error("O sid-mixerd não está rodando."))

        return
      }

      this.proxy.call(method, params, Gio.DBusCallFlags.NONE, 10000, null, ((
        source: Gio.DBusProxy,
        result: Gio.AsyncResult
      ) => {
        try {
          resolve(source.call_finish(result))
        } catch (error) {
          reject(cleanError(error))
        }
      }) as never)
    })
  }

  private async run(method: string, signature: string, args: unknown[]): Promise<void> {
    await this.call(method, new GLib.Variant(signature, args))
  }

  async getState(): Promise<State | null> {
    const reply = await this.call("GetState", null)

    return parseState((reply.deepUnpack() as string[])[0] ?? "")
  }

  async listDevices(direction: DeviceDirection): Promise<DeviceListItem[]> {
    const reply = await this.call("ListDevices", new GLib.Variant("(s)", [direction]))

    return JSON.parse((reply.deepUnpack() as string[])[0] ?? "[]") as DeviceListItem[]
  }

  setRoute(sourceId: string, busId: string, on: boolean): Promise<void> {
    return this.run("SetRoute", "(ssb)", [sourceId, busId, on])
  }

  setVolume(targetId: string, percent: number): Promise<void> {
    return this.run("SetVolume", "(su)", [targetId, percent])
  }

  setMute(targetId: string, muted: boolean): Promise<void> {
    return this.run("SetMute", "(sb)", [targetId, muted])
  }

  async createBus(kind: BusKind, devicePwName: string, alias: string): Promise<string> {
    const reply = await this.call("CreateBus", new GLib.Variant("(sss)", [kind, devicePwName, alias]))

    return (reply.deepUnpack() as string[])[0] ?? ""
  }

  removeBus(busId: string): Promise<void> {
    return this.run("RemoveBus", "(s)", [busId])
  }

  rename(targetId: string, name: string): Promise<void> {
    return this.run("Rename", "(ss)", [targetId, name])
  }

  changeDevice(targetId: string, pwName: string): Promise<void> {
    return this.run("ChangeDevice", "(ss)", [targetId, pwName])
  }

  setDelay(busId: string, ms: number): Promise<void> {
    return this.run("SetDelay", "(su)", [busId, ms])
  }

  reorder(group: OrderGroup, ids: string[]): Promise<void> {
    return this.call("Reorder", new GLib.Variant("(sas)", [group, ids])).then(() => {})
  }

  setPinned(targetId: string, pinned: boolean): Promise<void> {
    return this.run("SetPinned", "(sb)", [targetId, pinned])
  }

  setHidden(targetId: string, hidden: boolean): Promise<void> {
    return this.run("SetHidden", "(sb)", [targetId, hidden])
  }

  setRememberRoutes(sourceId: string, remember: boolean): Promise<void> {
    return this.run("SetRememberRoutes", "(sb)", [sourceId, remember])
  }

  makeDefaultOutput(): Promise<void> {
    return this.call("MakeDefaultOutput", null).then(() => {})
  }

  releaseDefaultOutput(): Promise<void> {
    return this.call("ReleaseDefaultOutput", null).then(() => {})
  }

  moveAppInput(appSourceId: string, sourcePwName: string): Promise<void> {
    return this.run("MoveAppInput", "(ss)", [appSourceId, sourcePwName])
  }

  // A virtual bus id or a physical mic's node.name.
  setDefaultMic(id: string): Promise<void> {
    return this.run("SetDefaultMic", "(s)", [id])
  }

  setAutostart(on: boolean): Promise<void> {
    return this.run("SetAutostart", "(b)", [on])
  }

  firstRunSetup(devicePwName: string): Promise<void> {
    return this.run("FirstRunSetup", "(s)", [devicePwName])
  }

  subscribeLevels(on: boolean): Promise<void> {
    this.levelsWanted = on

    return this.run("SubscribeLevels", "(b)", [on])
  }

  playTestBeep(): Promise<void> {
    return this.call("PlayTestBeep", null).then(() => {})
  }
}
