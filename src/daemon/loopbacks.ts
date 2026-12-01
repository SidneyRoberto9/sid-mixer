import Gio from "gi://Gio"
import GLib from "gi://GLib"
import { busNodeName, busOutNodeName, SYSTEM_NODE, SYSTEM_OUT_NODE } from "../core/planner.js"
import { spaJsonString } from "../core/spa.js"
import type { Bus } from "../core/types.js"

const SIGTERM = 15
const MAX_BACKOFF_MS = 30000
const STABLE_AFTER_MS = 10000
const STOP_GRACE_MS = 2000
// Typing a new bus name sends many renames: only the last one, this long after it, restarts the loopback.
const RELABEL_DEBOUNCE_MS = 300

export const SYSTEM_KEY = "system"

export type LoopbackSpec = {
  key: string
  // Same string = same audio behaviour. A change restarts only this loopback, at once.
  fingerprint: string
  // The node.description other apps see. A change restarts only this loopback too, after RELABEL_DEBOUNCE_MS.
  label: string
  argv: string[]
}

export const systemLoopback = (): LoopbackSpec => ({
  key: SYSTEM_KEY,
  fingerprint: SYSTEM_KEY,
  label: "sid-mixer",
  argv: [
    "pw-loopback",
    "--name",
    SYSTEM_NODE,
    "--capture-props",
    `{ media.class=Audio/Sink node.name=${SYSTEM_NODE} node.description=${spaJsonString("sid-mixer")} audio.position=[FL FR] }`,
    "--playback-props",
    `{ node.name=${SYSTEM_OUT_NODE} node.passive=true node.autoconnect=false audio.position=[FL FR] }`,
  ],
})

export const busLoopback = (bus: Bus): LoopbackSpec => {
  const name = busNodeName(bus.id)
  const out = busOutNodeName(bus.id)
  const label = bus.alias === "" ? bus.id : `${bus.id} · ${bus.alias}`
  const capture = `{ media.class=Audio/Sink node.name=${name} node.description=${spaJsonString(`sid-mixer ${label}`)} }`
  const playback =
    bus.kind === "hardware"
      ? `{ node.name=${out} target.object=${spaJsonString(bus.devicePwName ?? "")} node.dont-reconnect=true node.dont-fallback=true }`
      : `{ media.class=Audio/Source node.name=${out} node.description=${spaJsonString(`sid-mixer ${label}`)} node.dont-fallback=true }`
  const delay = bus.kind === "hardware" && bus.delayMs > 0 ? ["--delay", String(bus.delayMs / 1000)] : []
  return {
    key: bus.id,
    fingerprint: JSON.stringify([bus.kind, bus.devicePwName, bus.delayMs]),
    label,
    argv: ["pw-loopback", "--name", name, ...delay, "--capture-props", capture, "--playback-props", playback],
  }
}

type Entry = {
  spec: LoopbackSpec
  proc: Gio.Subprocess | null
  startedAt: number
  failures: number
  // Planner restarts in a row that did not get the output linked to its device.
  relinks: number
  timer: number
  restarting: boolean
  // The label the running process was started with, and the timer that will restart it for a newer one.
  startedLabel: string
  relabel: number
}

const nowMs = (): number => Math.floor(GLib.get_monotonic_time() / 1000)
const backoffMs = (attempt: number): number => Math.min(MAX_BACKOFF_MS, 1000 * 2 ** (attempt - 1))

// Keeps one pw-loopback child per bus (plus the system one) alive: restarts crashed ones with
// backoff, restarts changed ones, kills them all on shutdown.
export class Loopbacks {
  private entries = new Map<string, Entry>()
  // Stopped processes that have not exited yet: a new one under the same key waits, so names never overlap.
  private dying = new Map<string, Promise<void>>()
  // Set by the final stopAll() on shutdown: nothing may start (or restart) a loopback after that.
  private halted = false

  // `canRun` is asked before every (re)start: a bus whose device is gone must not be started, because
  // WirePlumber could link its output to the default sink (sid-mixer itself) instead.
  constructor(private readonly canRun: (key: string) => boolean) {}

  keys(): string[] {
    return [...this.entries.keys()]
  }

  has(key: string): boolean {
    return this.entries.has(key)
  }

  // True when a loopback runs under this key with different audio behaviour than `spec` asks for.
  changed(spec: LoopbackSpec): boolean {
    const entry = this.entries.get(spec.key)
    return entry !== undefined && entry.spec.fingerprint !== spec.fingerprint
  }

  startedAgoMs(key: string): number {
    const entry = this.entries.get(key)
    return entry === undefined ? Number.POSITIVE_INFINITY : nowMs() - entry.startedAt
  }

  ensure(spec: LoopbackSpec): void {
    if (this.halted) {
      return
    }
    const entry = this.entries.get(spec.key)
    if (entry === undefined) {
      const created: Entry = {
        spec,
        proc: null,
        startedAt: 0,
        failures: 0,
        relinks: 0,
        timer: 0,
        restarting: false,
        startedLabel: spec.label,
        relabel: 0,
      }
      this.entries.set(spec.key, created)
      this.spawn(created)
      return
    }
    const previous = entry.spec
    entry.spec = spec
    if (previous.fingerprint !== spec.fingerprint) {
      this.clearRelabel(entry)
      this.restart(spec.key)
    } else if (previous.label !== spec.label) {
      this.armRelabel(entry)
    }
  }

  // Waits for the old process to exit before the new one starts, so names never overlap.
  restart(key: string): void {
    const entry = this.entries.get(key)
    if (entry === undefined || this.halted) {
      return
    }
    entry.restarting = true
    if (entry.proc === null) {
      this.respawn(entry, 0)
    } else {
      entry.proc.send_signal(SIGTERM)
    }
  }

  // The planner asks for a restart while the output is not linked to its device. WirePlumber can link it late or
  // never: the first restart is at once, each further one in a row waits longer, until linked() says it came up.
  relink(key: string): void {
    const entry = this.entries.get(key)
    if (entry === undefined || this.halted || entry.restarting || entry.timer !== 0) {
      return
    }
    entry.relinks++
    if (entry.relinks === 1) {
      this.restart(key)
      return
    }
    entry.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, backoffMs(entry.relinks - 1), () => {
      entry.timer = 0
      this.restart(key)
      return GLib.SOURCE_REMOVE
    })
  }

  linked(key: string): void {
    const entry = this.entries.get(key)
    if (entry === undefined || entry.relinks === 0) {
      return
    }
    entry.relinks = 0
    // With the process running, a pending timer can only be a relink that is no longer needed.
    if (entry.proc !== null) {
      this.clearTimer(entry)
    }
  }

  // Resolves once the process is gone: SIGTERM, then SIGKILL after STOP_GRACE_MS.
  stop(key: string): Promise<void> {
    const entry = this.entries.get(key)
    if (entry === undefined) {
      return Promise.resolve()
    }
    this.entries.delete(key)
    this.clearTimer(entry)
    this.clearRelabel(entry)
    const proc = entry.proc
    if (proc === null) {
      return Promise.resolve()
    }
    proc.send_signal(SIGTERM)
    let killer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, STOP_GRACE_MS, () => {
      killer = 0
      proc.force_exit()
      return GLib.SOURCE_REMOVE
    })
    const exit = new Promise<void>((resolve) => {
      proc.wait_async(null, () => {
        if (killer !== 0) {
          GLib.source_remove(killer)
        }
        if (this.dying.get(key) === exit) {
          this.dying.delete(key)
        }
        resolve()
      })
    })
    this.dying.set(key, exit)
    return exit
  }

  // `final`: the daemon is shutting down, so no loopback may be started again afterwards.
  async stopAll(final = false): Promise<void> {
    this.halted = final || this.halted
    await Promise.all([...this.keys().map((key) => this.stop(key)), ...this.dying.values()])
  }

  private armRelabel(entry: Entry): void {
    this.clearRelabel(entry)
    entry.relabel = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RELABEL_DEBOUNCE_MS, () => {
      entry.relabel = 0
      if (this.entries.get(entry.spec.key) === entry && entry.spec.label !== entry.startedLabel) {
        this.restart(entry.spec.key)
      }
      return GLib.SOURCE_REMOVE
    })
  }

  private clearRelabel(entry: Entry): void {
    if (entry.relabel !== 0) {
      GLib.source_remove(entry.relabel)
      entry.relabel = 0
    }
  }

  private clearTimer(entry: Entry): void {
    if (entry.timer !== 0) {
      GLib.source_remove(entry.timer)
      entry.timer = 0
    }
  }

  private spawn(entry: Entry): void {
    const dying = this.dying.get(entry.spec.key)
    if (dying !== undefined) {
      void dying.then(() => {
        if (this.entries.get(entry.spec.key) === entry && entry.proc === null) {
          this.spawn(entry)
        }
      })
      return
    }
    entry.restarting = false
    if (this.halted || !this.canRun(entry.spec.key)) {
      this.entries.delete(entry.spec.key)
      return
    }
    entry.startedAt = nowMs()
    entry.startedLabel = entry.spec.label
    let proc: Gio.Subprocess
    try {
      proc = Gio.Subprocess.new(entry.spec.argv, Gio.SubprocessFlags.NONE)
    } catch (error) {
      console.log(`sid-mixerd: cannot start ${entry.spec.key} loopback: ${error}`)
      this.exited(entry)
      return
    }
    entry.proc = proc
    proc.wait_async(null, () => {
      if (entry.proc === proc) {
        entry.proc = null
        this.exited(entry)
      }
    })
  }

  private exited(entry: Entry): void {
    if (this.entries.get(entry.spec.key) !== entry) {
      return
    }
    if (entry.restarting) {
      this.respawn(entry, 0)
      return
    }
    entry.failures = nowMs() - entry.startedAt > STABLE_AFTER_MS ? 1 : entry.failures + 1
    const wait = backoffMs(entry.failures)
    console.log(`sid-mixerd: ${entry.spec.key} loopback exited, restarting in ${wait} ms`)
    this.respawn(entry, wait)
  }

  private respawn(entry: Entry, waitMs: number): void {
    this.clearTimer(entry)
    if (waitMs === 0) {
      this.spawn(entry)
      return
    }
    entry.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, waitMs, () => {
      entry.timer = 0
      this.spawn(entry)
      return GLib.SOURCE_REMOVE
    })
  }
}
