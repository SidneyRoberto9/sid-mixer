import Gtk from "gi://Gtk?version=4.0"
import { type IconName, icon } from "../icons.js"
import { hbox, vbox } from "./ui.js"

export type EmptyStateOptions = {
  icon: IconName
  title: string
  text: string
  tone?: "neutral" | "error"
  actions?: Gtk.Widget[]
}

// EmptyState from Doop: the one empty/error screen of the product: icon, title, one sentence, then the action.
export const emptyState = (options: EmptyStateOptions): Gtk.Box => {
  const root = vbox(["whismur-empty"], 8)
  root.set_halign(Gtk.Align.CENTER)
  root.set_valign(Gtk.Align.CENTER)
  if (options.tone === "error") {
    root.add_css_class("tone-error")
  }

  const glyph = new Gtk.Box({ css_classes: ["empty-icon"], halign: Gtk.Align.CENTER })
  const image = icon(options.icon)
  image.set_hexpand(true)
  image.set_vexpand(true)
  glyph.append(image)
  root.append(glyph)
  root.append(
    new Gtk.Label({
      label: options.title,
      css_classes: ["empty-title"],
      wrap: true,
      justify: Gtk.Justification.CENTER,
      halign: Gtk.Align.CENTER,
    })
  )
  root.append(
    new Gtk.Label({
      label: options.text,
      css_classes: ["empty-text"],
      wrap: true,
      justify: Gtk.Justification.CENTER,
      halign: Gtk.Align.CENTER,
      max_width_chars: 37,
    })
  )
  if (options.actions && options.actions.length > 0) {
    const actions = hbox(["empty-actions"], 8)
    actions.set_halign(Gtk.Align.CENTER)
    for (const action of options.actions) {
      actions.append(action)
    }
    root.append(actions)
  }

  return root
}
