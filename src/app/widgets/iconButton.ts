import Gtk from "gi://Gtk?version=4.0"
import { type IconName, icon, setIcon } from "../icons.js"
import { accessibleLabel, clickable, setClass } from "./ui.js"

// IconButton from Doop: 32x32, no border, icon only. tone=mute is the engaged mute (pink).
export class IconButton {
  readonly root: Gtk.Button
  private readonly image: Gtk.Image
  private readonly spinner = new Gtk.Spinner({ halign: Gtk.Align.CENTER, valign: Gtk.Align.CENTER, visible: false })

  constructor(name: IconName, label: string, onClick?: () => void) {
    this.image = icon(name)
    const overlay = new Gtk.Overlay({ child: this.image })
    overlay.add_overlay(this.spinner)
    this.root = clickable(
      new Gtk.Button({ child: overlay, css_classes: ["whismur-icon-button"], focus_on_click: false })
    )
    accessibleLabel(this.root, label)
    if (onClick) {
      this.root.connect("clicked", onClick)
    }
  }

  setIcon(name: IconName): void {
    setIcon(this.image, name)
  }

  setTone(tone: "neutral" | "mute"): void {
    setClass(this.root, "mute", tone === "mute")
  }

  setLoading(loading: boolean): void {
    setClass(this.root, "loading", loading)
    this.spinner.set_visible(loading)
    this.spinner.set_spinning(loading)
    this.root.set_sensitive(!loading)
  }
}
