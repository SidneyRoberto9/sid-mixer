import Gtk from "gi://Gtk?version=4.0"
import Pango from "gi://Pango"
import type { State } from "../../core/types.js"
import type { MixerClient } from "../client.js"
import { IconButton } from "../widgets/iconButton.js"
import type { PopupLayer } from "../widgets/menu.js"
import { clickable, clipped, hbox, setClass, spacer, vbox } from "../widgets/ui.js"

// What the window offers to dialogs. Dialogs never touch UI state: they call the client and re-render from State.
export type DialogHost = {
  client: MixerClient
  popups: PopupLayer
  state: () => State | null
  show: (dialog: DialogShell) => void
  close: () => void
}

// Dialog from Doop: 440px card on the scrim; header with title and close, body, footer with the main action last.
export class DialogShell {
  readonly root = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    css_classes: ["whismur-dialog"],
    accessible_role: Gtk.AccessibleRole.DIALOG,
  })
  readonly body = vbox(["dialog-body"], 14)
  readonly footer = hbox(["dialog-footer"], 8)
  private readonly title: Gtk.Label
  private readonly closeButton: IconButton
  refresh: (state: State) => void = () => {}
  onEscape: () => void = () => this.dismiss()
  initialFocus: Gtk.Widget | null = null

  constructor(
    title: string,
    private readonly host: DialogHost
  ) {
    this.title = clipped(title, ["dialog-title"])
    this.title.set_hexpand(true)
    this.closeButton = new IconButton("x", "Fechar", () => this.dismiss())
    const header = hbox(["dialog-header"])
    header.append(this.title)
    header.append(this.closeButton.root)
    this.footer.append(spacer())
    this.root.set_size_request(440, -1)
    this.root.set_halign(Gtk.Align.CENTER)
    this.root.set_valign(Gtk.Align.CENTER)
    this.root.append(header)
    this.root.append(this.body)
    this.root.append(this.footer)
    this.root.update_property([Gtk.AccessibleProperty.LABEL], [title])
  }

  setTitle(text: string): void {
    this.title.set_label(text)
  }

  dismiss(): void {
    this.host.close()
  }

  // Locks everything while a call is in flight (the design greys the fields and keeps the button width).
  lock(locked: boolean): void {
    setClass(this.root, "busy", locked)
    this.body.set_sensitive(!locked)
    this.closeButton.root.set_sensitive(!locked)
  }

  addButton(label: string, tone: "primary" | "secondary" | "ghost" | "danger", onClick: () => void): WhismurButton {
    const button = new WhismurButton(label, tone, onClick)
    this.footer.append(button.root)

    return button
  }
}

// Button from Doop: tones primary / secondary / ghost / danger, with disabled and loading states.
export class WhismurButton {
  readonly root: Gtk.Button
  private readonly caption: Gtk.Label
  private readonly spinner = new Gtk.Spinner({ halign: Gtk.Align.CENTER, valign: Gtk.Align.CENTER, visible: false })

  constructor(label: string, tone: "primary" | "secondary" | "ghost" | "danger", onClick: () => void) {
    this.caption = new Gtk.Label({ label })
    const overlay = new Gtk.Overlay({ child: this.caption })
    overlay.add_overlay(this.spinner)
    this.root = clickable(
      new Gtk.Button({ child: overlay, css_classes: ["whismur-button", tone], focus_on_click: false })
    )
    this.root.connect("clicked", onClick)
  }

  setLabel(label: string): void {
    this.caption.set_label(label)
  }

  setEnabled(enabled: boolean): void {
    this.root.set_sensitive(enabled)
  }

  // Keeps a long, dynamic label from stretching its container: it is cut in the middle past this many characters.
  limitWidth(chars: number): void {
    this.caption.set_ellipsize(Pango.EllipsizeMode.MIDDLE)
    this.caption.set_max_width_chars(chars)
  }

  setLoading(loading: boolean): void {
    setClass(this.root, "loading", loading)
    this.spinner.set_visible(loading)
    this.spinner.set_spinning(loading)
    this.root.set_sensitive(!loading)
  }
}

export const centered = (widget: Gtk.Widget): Gtk.Widget => {
  const row = hbox(["dialog-center"])
  row.append(spacer())
  row.append(widget)
  row.append(spacer())

  return row
}
