import Gio from "gi://Gio"
import GLib from "gi://GLib"
import type { Levels, State } from "../core/types.js"

// The extension directory is isolated from src/core, so the contract constants are repeated here
// (values must match shared/io.github.sidneyroberto9.SidMixer.xml and src/core/types.ts).
const BUS_NAME = "io.github.sidneyroberto9.SidMixer"
const OBJECT_PATH = "/io/github/sidneyroberto9/SidMixer"
const CALL_TIMEOUT_MS = 3000

export type ClientHandlers = {
  // null = no daemon on the bus (or an unreadable state).
  onState: (state: State | null) => void
  onLevels: (levels: Levels) => void
  // A pt-BR message for the user: the daemon's Error signal, or a failed call.
  onError: (message: string) => void
}

const logError = (message: string): void => {
  // biome-ignore lint/suspicious/noConsole: extensions report failures to the shell journal
  console.error(`sid-mixer: ${message}`)
}

const parse = <T>(json: string): T | null => {
  try {
    return JSON.parse(json) as T
  } catch {
    return null
  }
}

// The daemon's own pt-BR message when it refused the call; a generic one for a timeout or a lost bus.
const callFailure = (error: unknown): string => {
  if (error instanceof GLib.Error && Gio.DBusError.is_remote_error(error)) {
    Gio.DBusError.strip_remote_error(error)
    return error.message
  }

  return "Não foi possível falar com o sid-mixerd."
}

// Anything that is not a version-1 State (an older or newer daemon, a truncated message) is treated as no state.
const parseState = (json: string): State | null => {
  const state = parse<State>(json)
  if (
    state?.version === 1 &&
    state.pipewire &&
    Array.isArray(state.sources) &&
    Array.isArray(state.buses) &&
    state.order
  ) {
    return state
  }

  logError("ignoring a state that does not match the version 1 contract")
  return null
}

// Talks to sid-mixerd through a plain Gio.DBusProxy (no introspection XML needed: every call builds its own GVariant).
export class MixerClient {
  private proxy: Gio.DBusProxy | null = null
  private cancellable: Gio.Cancellable | null = null
  private signalId = 0
  private ownerId = 0
  private wantLevels = false

  constructor(private handlers: ClientHandlers) {}

  start(): void {
    this.cancellable = new Gio.Cancellable()
    Gio.DBusProxy.new_for_bus(
      Gio.BusType.SESSION,
      Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES | Gio.DBusProxyFlags.DO_NOT_AUTO_START,
      null,
      BUS_NAME,
      OBJECT_PATH,
      BUS_NAME,
      this.cancellable,
      (_source, result) => {
        try {
          this.proxy = Gio.DBusProxy.new_for_bus_finish(result)
        } catch (error) {
          if (!(error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))) {
            logError(`cannot create the D-Bus proxy: ${error}`)
            this.handlers.onState(null)
          }
          return
        }

        this.signalId = this.proxy.connect("g-signal", (_proxy, _sender, signal, parameters) =>
          this.onSignal(signal, parameters)
        )
        this.ownerId = this.proxy.connect("notify::g-name-owner", () => this.onOwnerChanged())
        this.onOwnerChanged()
      }
    )
  }

  destroy(): void {
    this.cancellable?.cancel()
    this.cancellable = null
    if (this.proxy) {
      if (this.wantLevels) {
        this.call("SubscribeLevels", new GLib.Variant("(b)", [false]))
      }
      if (this.signalId) {
        this.proxy.disconnect(this.signalId)
      }
      if (this.ownerId) {
        this.proxy.disconnect(this.ownerId)
      }
    }
    this.signalId = 0
    this.ownerId = 0
    this.proxy = null
  }

  // Asks for the state again ("Tentar de novo"); null when the daemon is not on the bus.
  refresh(): void {
    if (!this.proxy?.get_name_owner()) {
      this.handlers.onState(null)
      return
    }

    this.call("GetState", null, (reply) => {
      const [json] = reply.deepUnpack() as [string]
      this.handlers.onState(parseState(json))
    })
  }

  setRoute(sourceId: string, busId: string, on: boolean): void {
    this.call("SetRoute", new GLib.Variant("(ssb)", [sourceId, busId, on]))
  }

  setVolume(targetId: string, percent: number): void {
    this.call("SetVolume", new GLib.Variant("(su)", [targetId, percent]))
  }

  // A virtual bus id or a physical mic's node.name; errors reach the user through onError.
  setDefaultMic(id: string): void {
    this.call("SetDefaultMic", new GLib.Variant("(s)", [id]))
  }

  setMute(targetId: string, muted: boolean): void {
    this.call("SetMute", new GLib.Variant("(sb)", [targetId, muted]))
  }

  subscribeLevels(on: boolean): void {
    this.wantLevels = on
    this.call("SubscribeLevels", new GLib.Variant("(b)", [on]))
  }

  // The daemon appeared, restarted or vanished: refetch the state and, if the popover is open, subscribe again.
  private onOwnerChanged(): void {
    this.refresh()
    if (this.wantLevels) {
      this.call("SubscribeLevels", new GLib.Variant("(b)", [true]))
    }
  }

  private onSignal(signal: string, parameters: GLib.Variant): void {
    if (signal === "Error") {
      const [, message] = parameters.deepUnpack() as [string, string]
      this.handlers.onError(message)
      return
    }
    if (signal !== "StateChanged" && signal !== "Levels") {
      return
    }
    if (signal === "Levels" && !this.wantLevels) {
      return
    }

    const [json] = parameters.deepUnpack() as [string]
    if (signal === "StateChanged") {
      this.handlers.onState(parseState(json))
      return
    }

    const levels = parse<Levels>(json)
    if (levels) {
      this.handlers.onLevels(levels)
    }
  }

  private call(method: string, parameters: GLib.Variant | null, onReply?: (reply: GLib.Variant) => void): void {
    const proxy = this.proxy
    if (!proxy?.get_name_owner()) {
      return
    }

    proxy.call(
      method,
      parameters,
      Gio.DBusCallFlags.NO_AUTO_START,
      CALL_TIMEOUT_MS,
      this.cancellable,
      (_source, result) => {
        try {
          const reply = proxy.call_finish(result)
          onReply?.(reply)
        } catch (error) {
          if (!(error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))) {
            logError(`${method} failed: ${error}`)
            this.handlers.onError(callFailure(error))
          }
        }
      }
    )
  }
}
