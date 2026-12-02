import Gtk from "gi://Gtk?version=4.0"
import { icon } from "../icons.js"
import { setClass, vbox, wrapped } from "./ui.js"

// InlineError from Doop: a notice stuck to one item. tone=error is pink, tone=warn is yellow; the action slot is optional.
export class InlineError {
  readonly root: Gtk.Box
  private readonly text: Gtk.Label
  private readonly body = vbox(["inline-error-body"], 8)
  private actions: Gtk.Box | null = null

  constructor(message: string, tone: "error" | "warn" = "error", widthChars = 40) {
    this.root = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 8,
      css_classes: ["whismur-inline-error"],
      accessible_role: Gtk.AccessibleRole.ALERT,
    })
    const glyph = icon("alert")
    glyph.set_valign(Gtk.Align.START)
    this.text = wrapped(message, ["inline-error-text"], 0, widthChars)
    this.body.set_hexpand(true)
    this.body.append(this.text)
    this.root.append(glyph)
    this.root.append(this.body)
    this.setTone(tone)
  }

  setTone(tone: "error" | "warn"): void {
    setClass(this.root, "warn", tone === "warn")
  }

  setText(message: string): void {
    this.text.set_label(message)
  }

  addAction(widget: Gtk.Widget): void {
    if (!this.actions) {
      this.actions = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 8, halign: Gtk.Align.START })
      this.body.append(this.actions)
    }
    this.actions.append(widget)
  }
}
