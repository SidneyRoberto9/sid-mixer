import Gtk from "gi://Gtk?version=4.0"
import type { StateBus } from "../../core/types.js"
import { levelToFraction } from "../util.js"
import { accessibleLabel, clickable, setClass, vbox } from "./ui.js"

// BusRailItem from Doop: the collapsed sidebar shows each bus as its code plus a minimal VU; click opens the full sidebar.
export class BusRailItem {
  readonly root: Gtk.Button
  private readonly code = new Gtk.Label({ css_classes: ["rail-code"] })
  private readonly vu = new Gtk.ProgressBar({ css_classes: ["rail-vu"] })

  constructor(onOpen: () => void) {
    const content = vbox(["rail-content"], 6)
    content.set_halign(Gtk.Align.CENTER)
    content.set_valign(Gtk.Align.CENTER)
    content.append(this.code)
    content.append(this.vu)
    this.root = clickable(new Gtk.Button({ child: content, css_classes: ["whismur-rail-item"], focus_on_click: false }))
    this.root.connect("clicked", onOpen)
  }

  update(bus: StateBus): void {
    this.code.set_label(bus.id)
    setClass(this.root, "muted", bus.muted)
    setClass(this.root, "disconnected", !bus.connected)
    accessibleLabel(this.root, `Abrir barramentos, ${bus.label}`)
  }

  setLevels(levels: [number, number] | undefined): void {
    const fraction = levels ? levelToFraction(Math.max(levels[0], levels[1])) : 0
    this.vu.set_fraction(fraction)
    setClass(this.vu, "hot", fraction > 0.78)
  }
}
