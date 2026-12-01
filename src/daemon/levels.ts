import Gio from "gi://Gio"
import GLib from "gi://GLib"
import type Gst from "gi://Gst?version=1.0"
import { spaJsonString } from "../core/spa.js"
import { type Levels, METER_APP_NAME } from "../core/types.js"

const GNOME_LEVEL_METER_APP_ID = "org.gnome.VolumeControl"

const INTERVAL_NS = 33333333
const EMIT_MS = 33
const SILENCE_DB = -120
const PEAKS = /peak=\(GValueArray\)< ([^>]*) >/

type GstModule = typeof Gst

// `sink: true` meters what is played into a sink (its monitor); false meters a source or an app stream.
export type LevelTarget = { id: string; node: string; sink: boolean }

type Meter = { key: string; pipeline: Gst.Pipeline }

const clampDb = (db: number): number =>
  Number.isFinite(db) ? Math.max(SILENCE_DB, Math.round(db * 10) / 10) : SILENCE_DB

// Levels exist only while someone listens: one Gst pipeline per target (pipewiresrc ! level),
// aggregated into one Levels signal at 30 Hz. A client that crashes is dropped through its bus name.
export class LevelMeter {
  private gst: GstModule | null = null
  private subscribers = new Map<string, number>()
  private meters = new Map<string, Meter>()
  private peaks: Levels = {}
  private targets: LevelTarget[] = []
  private timer = 0
  private lastJson = ""

  constructor(private readonly emit: (json: string) => void) {}

  get active(): boolean {
    return this.subscribers.size > 0
  }

  subscribe(sender: string, on: boolean): void {
    if (!on) {
      this.drop(sender)
    } else if (!this.subscribers.has(sender)) {
      const watch = Gio.bus_watch_name(Gio.BusType.SESSION, sender, Gio.BusNameWatcherFlags.NONE, null, (() =>
        this.drop(sender)) as never)
      this.subscribers.set(sender, watch)
      // A new listener gets the current levels even when nothing moves.
      this.lastJson = ""
      if (this.subscribers.size === 1) {
        this.start()
      }
    }
  }

  setTargets(targets: LevelTarget[]): void {
    this.targets = targets
    if (this.active && this.gst !== null) {
      this.sync(this.gst)
    }
  }

  shutdown(): void {
    for (const sender of [...this.subscribers.keys()]) {
      this.drop(sender)
    }
  }

  private drop(sender: string): void {
    const watch = this.subscribers.get(sender)
    if (watch === undefined) {
      return
    }
    Gio.bus_unwatch_name(watch)
    this.subscribers.delete(sender)
    if (this.subscribers.size === 0) {
      this.stop()
    }
  }

  private async start(): Promise<void> {
    try {
      if (this.gst === null) {
        // Loaded on demand: a machine without GStreamer still gets routing, just no meters.
        this.gst = (await import("gi://Gst?version=1.0")).default
        this.gst.init(null)
      }
    } catch (error) {
      console.log(`sid-mixerd: levels unavailable: ${error}`)
      return
    }
    if (!this.active || this.timer !== 0) {
      return
    }
    this.sync(this.gst)
    this.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, EMIT_MS, () => {
      const json = JSON.stringify(this.snapshot())
      if (json !== this.lastJson) {
        this.lastJson = json
        this.emit(json)
      }
      return GLib.SOURCE_CONTINUE
    })
  }

  private stop(): void {
    if (this.timer !== 0) {
      GLib.source_remove(this.timer)
      this.timer = 0
    }
    for (const id of [...this.meters.keys()]) {
      this.close(id)
    }
    this.peaks = {}
    this.lastJson = ""
  }

  private snapshot(): Levels {
    return Object.fromEntries(
      this.targets.map((target) => [target.id, this.peaks[target.id] ?? [SILENCE_DB, SILENCE_DB]])
    )
  }

  private sync(gst: GstModule): void {
    const wanted = new Map(this.targets.map((target) => [target.id, target]))
    for (const [id, meter] of [...this.meters]) {
      const target = wanted.get(id)
      if (target === undefined || meter.key !== this.keyOf(target)) {
        this.close(id)
      }
    }
    for (const target of this.targets) {
      if (!this.meters.has(target.id)) {
        this.open(gst, target)
      }
    }
  }

  private keyOf(target: LevelTarget): string {
    return `${target.node}|${target.sink}`
  }

  private open(gst: GstModule, target: LevelTarget): void {
    const make = (factory: string): Gst.Element => {
      const element = gst.ElementFactory.make(factory, null)
      if (element === null) {
        throw new Error(`GStreamer element ${factory} is missing`)
      }
      return element
    }
    try {
      const pipeline = new gst.Pipeline()
      const source = make("pipewiresrc")
      source.set_property("target-object", target.node)
      // Marked as ours so the HFP warning never takes a meter for an app using the headset microphone.
      // The application.id is the one GNOME Shell skips for its own level meters (status/volume.js),
      // so showing the meters does not light the "microphone in use" indicator in the top bar.
      const props = [
        `application.name=${spaJsonString(METER_APP_NAME)}`,
        `application.id=${spaJsonString(GNOME_LEVEL_METER_APP_ID)}`,
        ...(target.sink ? ["stream.capture.sink=true"] : []),
      ]
      source.set_property("stream-properties", gst.Structure.new_from_string(`props,${props.join(",")}`))
      // GNOME reads the id through pipewire-pulse, which takes application.* from the client too.
      source.set_property("client-properties", gst.Structure.new_from_string(`props,${props.slice(0, 2).join(",")}`))
      const caps = make("capsfilter")
      caps.set_property("caps", gst.Caps.from_string("audio/x-raw,channels=2"))
      const level = make("level")
      level.set_property("interval", INTERVAL_NS)
      level.set_property("post-messages", true)
      const sink = make("fakesink")
      sink.set_property("sync", false)
      const chain = [source, caps, level, sink]
      for (const element of chain) {
        pipeline.add(element)
      }
      for (let i = 0; i + 1 < chain.length; i++) {
        chain[i]?.link(chain[i + 1] as Gst.Element)
      }
      const bus = pipeline.get_bus()
      bus?.add_signal_watch()
      bus?.connect("message::element", (_bus, message) => {
        const structure = message.get_structure()
        const peaks = structure?.get_name() === "level" ? PEAKS.exec(structure.to_string())?.[1] : undefined
        if (peaks !== undefined) {
          const [left, right] = peaks.split(",").map((value) => clampDb(Number.parseFloat(value)))
          this.peaks[target.id] = [left ?? SILENCE_DB, right ?? left ?? SILENCE_DB]
        }
      })
      bus?.connect("message::error", () => {
        this.close(target.id)
        this.peaks[target.id] = [SILENCE_DB, SILENCE_DB]
      })
      this.meters.set(target.id, { key: this.keyOf(target), pipeline })
      pipeline.set_state(gst.State.PLAYING)
    } catch (error) {
      console.log(`sid-mixerd: no meter for ${target.id}: ${error}`)
    }
  }

  private close(id: string): void {
    const meter = this.meters.get(id)
    if (meter === undefined || this.gst === null) {
      return
    }
    this.meters.delete(id)
    meter.pipeline.get_bus()?.remove_signal_watch()
    meter.pipeline.set_state(this.gst.State.NULL)
    delete this.peaks[id]
  }
}
