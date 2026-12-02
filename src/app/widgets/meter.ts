import GLib from "gi://GLib"
import Gtk from "gi://Gtk?version=4.0"
import { levelToFraction } from "../util.js"
import { hbox, vbox } from "./ui.js"

const FALL_SECONDS = 0.3

// Meter from Doop: stereo VU, accent up to -6 dBFS, warn up to 0, danger on clip. Peaks fall with a 300 ms time constant.
export class Meter {
  readonly root: Gtk.Box
  private readonly bars: Gtk.ProgressBar[]
  private shown = [0, 0]
  private lastTick = 0

  constructor(readonly orientation: "vertical" | "horizontal") {
    const vertical = orientation === "vertical"
    this.bars = [0, 1].map(
      () =>
        new Gtk.ProgressBar({
          orientation: vertical ? Gtk.Orientation.VERTICAL : Gtk.Orientation.HORIZONTAL,
          inverted: vertical,
          hexpand: !vertical,
          css_classes: ["whismur-meter-bar"],
        })
    )
    this.root = vertical ? hbox(["whismur-meter", "vertical"], 2) : vbox(["whismur-meter", "horizontal"], 2)
    for (const bar of this.bars) {
      this.root.append(bar)
    }
    this.root.update_property([Gtk.AccessibleProperty.LABEL], ["Nível"])
  }

  setLevels(left: number, right: number): void {
    const now = GLib.get_monotonic_time() / 1e6
    const dt = this.lastTick === 0 ? 1 : now - this.lastTick
    this.lastTick = now
    const k = 1 - Math.exp(-dt / FALL_SECONDS)
    ;[left, right].forEach((level, index) => {
      const target = levelToFraction(level)
      const current = this.shown[index] ?? 0
      this.shown[index] = target >= current ? target : current + (target - current) * k
    })
    this.paint()
  }

  reset(): void {
    this.shown = [0, 0]
    this.lastTick = 0
    this.paint()
  }

  private paint(): void {
    for (const [index, bar] of this.bars.entries()) {
      bar.set_fraction(this.shown[index] ?? 0)
    }
  }
}
