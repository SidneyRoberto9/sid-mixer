import Gio from "gi://Gio"
import GLib from "gi://GLib"
import { dbToLinear, spaJsonString } from "../core/spa.js"
import { BEEP_APP_NAME } from "../core/types.js"
import { type Result, run } from "./exec.js"

const DEBOUNCE_MS = 50
const RETRY_MS = 5000
const CORE = "PipeWire:Interface:Core"

type RawEntry = { subject?: number; key?: string; value?: unknown }
type RawObject = { id: number; type?: string; info?: { version?: unknown } | null; metadata?: RawEntry[] }

// A Metadata update lists only the keys that changed; a null value removes the key.
const mergeMetadata = (old: RawEntry[], update: RawEntry[]): RawEntry[] => [
  ...old.filter((entry) => !update.some((u) => u.subject === entry.subject && u.key === entry.key)),
  ...update.filter((entry) => entry.value !== null && entry.value !== undefined),
]

export type PwSnapshot = { objects: object[]; version: string | null }

export type PwMonitorEvents = {
  // Debounced: called once per burst of pw-dump updates.
  onSnapshot: (snapshot: PwSnapshot) => void
  // pw-dump is gone: PipeWire stopped or cannot be reached. A retry is already scheduled.
  onLost: () => void
}

// One long-lived `pw-dump --monitor`: the first array is the full graph, every later array
// carries the objects that changed (full object each time) or `{ id, info: null }` for removals.
export class PwMonitor {
  private objects = new Map<number, RawObject>()
  private proc: Gio.Subprocess | null = null
  private debounce = 0
  private retry = 0
  private stopped = false
  private ready = false

  constructor(private readonly events: PwMonitorEvents) {}

  start(): void {
    this.stopped = false
    this.spawn()
  }

  stop(): void {
    this.stopped = true
    this.cancel()
    this.proc?.force_exit()
    this.proc = null
  }

  private cancel(): void {
    for (const id of [this.debounce, this.retry]) {
      if (id !== 0) {
        GLib.source_remove(id)
      }
    }
    this.debounce = 0
    this.retry = 0
  }

  private spawn(): void {
    this.objects.clear()
    this.ready = false
    let proc: Gio.Subprocess
    try {
      proc = Gio.Subprocess.new(["pw-dump", "--monitor", "--no-colors"], Gio.SubprocessFlags.STDOUT_PIPE)
    } catch (error) {
      console.log(`sid-mixerd: cannot start pw-dump: ${error}`)
      this.lost()
      return
    }
    this.proc = proc
    const stdout = proc.get_stdout_pipe()
    if (stdout === null) {
      this.lost()
      return
    }
    const lines = Gio.DataInputStream.new(stdout)
    const buffer: string[] = []
    const next = (): void => {
      lines.read_line_async(GLib.PRIORITY_DEFAULT, null, (_source, res) => {
        let line: string | null = null
        try {
          line = lines.read_line_finish_utf8(res)[0]
        } catch {
          line = null
        }
        if (line === null) {
          this.proc = null
          if (!this.stopped) {
            this.lost()
          }
          return
        }
        buffer.push(line)
        if (line === "]") {
          try {
            this.apply(JSON.parse(buffer.join("\n")) as RawObject[])
          } catch (error) {
            console.log(`sid-mixerd: unreadable pw-dump batch: ${error}`)
          }
          buffer.length = 0
        }
        next()
      })
    }
    next()
  }

  private apply(batch: RawObject[]): void {
    // pw-dump may print a few change events (e.g. a removal) before the full dump, which is the
    // first batch that holds the Core object. Anything earlier is older than that dump.
    if (!this.ready) {
      if (!batch.some((object) => object.type === CORE)) {
        return
      }
      this.ready = true
    }
    for (const object of batch) {
      if (object.info === null) {
        this.objects.delete(object.id)
      } else {
        const known = this.objects.get(object.id)?.metadata
        const metadata =
          known !== undefined && object.metadata !== undefined ? mergeMetadata(known, object.metadata) : object.metadata
        this.objects.set(object.id, metadata === undefined ? object : { ...object, metadata })
      }
    }
    if (this.debounce === 0) {
      this.debounce = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DEBOUNCE_MS, () => {
        this.debounce = 0
        const objects = [...this.objects.values()]
        const core = objects.find((o) => o.type === CORE)
        const version = typeof core?.info?.version === "string" ? core.info.version : null
        this.events.onSnapshot({ objects, version })
        return GLib.SOURCE_REMOVE
      })
    }
  }

  private lost(): void {
    this.cancel()
    this.objects.clear()
    this.events.onLost()
    if (!this.stopped) {
      this.retry = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RETRY_MS, () => {
        this.retry = 0
        this.spawn()
        return GLib.SOURCE_REMOVE
      })
    }
  }
}

export const pwLink = (outPort: number, inPort: number): Promise<Result> =>
  run(["pw-link", String(outPort), String(inPort)])

export const pwUnlink = (linkId: number): Promise<Result> => run(["pw-link", "-d", String(linkId)])

// Removes a node another client created; its pw-loopback exits with it.
export const pwDestroy = (nodeId: number): Promise<Result> => run(["pw-cli", "destroy", String(nodeId)])

// wpctl volumes are cubic: the node ends up with channelVolumes = value^3. The state contract
// talks amplitude dB (what pw-dump reports), so the wpctl value is the cube root of the amplitude.
export const wpctlVolume = (nodeId: number, db: number | null): Promise<Result> =>
  run(["wpctl", "set-volume", String(nodeId), (dbToLinear(db) ** (1 / 3)).toFixed(4)])

export const wpctlMute = (nodeId: number, muted: boolean): Promise<Result> =>
  run(["wpctl", "set-mute", String(nodeId), muted ? "1" : "0"])

export const wpctlSetDefault = (nodeId: number): Promise<Result> => run(["wpctl", "set-default", String(nodeId)])

// WirePlumber 0.4 relinks a stream to the node named in its `target.object` entry of the default metadata.
export const pwSetTarget = (streamId: number, nodeName: string): Promise<Result> =>
  run(["pw-metadata", String(streamId), "target.object", nodeName, "Spa:String"])

const BEEP_RATE = 48000
const BEEP_MS = 200
const BEEP_HZ = 1000
const BEEP_PEAK = 0.2
const BEEP_FADE_MS = 10

const beepWav = (): Uint8Array => {
  const frames = (BEEP_RATE * BEEP_MS) / 1000
  const fade = (BEEP_RATE * BEEP_FADE_MS) / 1000
  const bytes = new Uint8Array(44 + frames * 4)
  const view = new DataView(bytes.buffer)
  const tag = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i))
    }
  }
  tag(0, "RIFF")
  view.setUint32(4, 36 + frames * 4, true)
  tag(8, "WAVEfmt ")
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 2, true)
  view.setUint32(24, BEEP_RATE, true)
  view.setUint32(28, BEEP_RATE * 4, true)
  view.setUint16(32, 4, true)
  view.setUint16(34, 16, true)
  tag(36, "data")
  view.setUint32(40, frames * 4, true)
  for (let i = 0; i < frames; i++) {
    const envelope = Math.min(1, i / fade, (frames - 1 - i) / fade)
    const sample = Math.round(Math.sin((2 * Math.PI * BEEP_HZ * i) / BEEP_RATE) * envelope * BEEP_PEAK * 32767)
    view.setInt16(44 + i * 4, sample, true)
    view.setInt16(46 + i * 4, sample, true)
  }
  return bytes
}

// Plays into every given sink at once (one pw-play each), so the beep comes out of every output together. The streams
// carry BEEP_APP_NAME: core knows them, keeps their links into the bus sinks and does not show them as an app.
export const playTestBeep = async (targets: string[]): Promise<Result[]> => {
  const path = GLib.build_filenamev([GLib.get_user_runtime_dir(), "sid-mixer-beep.wav"])
  GLib.file_set_contents(path, beepWav())
  const props = `{ application.name=${spaJsonString(BEEP_APP_NAME)} }`
  return Promise.all(targets.map((target) => run(["pw-play", "--target", target, "-P", props, path])))
}
