import Gtk from "gi://Gtk?version=4.0"
import { accessibleLabel, accessiblePressed, clickable, setClass } from "./ui.js"

export type RouteVisual = "on" | "off" | "disabled" | "loading"

// RouteToggle from Doop: on = full accent, off = border only, disabled = dashed, loading = spinner in place of the label.
export class RouteToggle {
  readonly root: Gtk.Button
  private readonly caption: Gtk.Label
  private readonly spinner = new Gtk.Spinner({ halign: Gtk.Align.CENTER, valign: Gtk.Align.CENTER, visible: false })
  private visual: RouteVisual = "off"

  constructor(code: string, onToggle: (turnOn: boolean) => void) {
    this.caption = new Gtk.Label({ label: code })
    const overlay = new Gtk.Overlay({ child: this.caption })
    overlay.add_overlay(this.spinner)
    this.root = clickable(
      new Gtk.Button({ child: overlay, css_classes: ["whismur-route"], focus_on_click: false, hexpand: true })
    )
    this.root.connect("clicked", () => onToggle(this.visual !== "on"))
  }

  set(visual: RouteVisual, description: string): void {
    this.visual = visual
    for (const name of ["on", "off", "disabled", "loading"]) {
      setClass(this.root, name, name === visual)
    }
    this.spinner.set_visible(visual === "loading")
    this.spinner.set_spinning(visual === "loading")
    this.root.set_sensitive(visual === "on" || visual === "off")
    accessiblePressed(this.root, visual === "on")
    accessibleLabel(this.root, description)
  }
}
