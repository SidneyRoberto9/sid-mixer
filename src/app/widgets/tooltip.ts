import GLib from "gi://GLib"
import Gtk from "gi://Gtk?version=4.0"
import { wrapped } from "./ui.js"

const DELAY_MS = 500

// Tooltip from Doop. GTK's own tooltips live in separate surfaces and can't be styled or captured like the rest of
// the window, so this one is an overlay widget: it shows 500 ms after the pointer rests on (or keyboard focus reaches) a widget.
export class TooltipService {
  readonly layer = new Gtk.Fixed({ can_target: false, visible: false })
  private readonly bubble = new Gtk.Box({
    css_classes: ["whismur-tooltip"],
    halign: Gtk.Align.START,
    accessible_role: Gtk.AccessibleRole.TOOLTIP,
  })
  private readonly text = wrapped("", ["tooltip-text"], 0, 40)
  private timer = 0
  private current: Gtk.Widget | null = null

  constructor(private readonly overlay: Gtk.Overlay) {
    this.bubble.append(this.text)
    this.layer.put(this.bubble, 0, 0)
  }

  attach(widget: Gtk.Widget, getText: () => string | null): void {
    const motion = new Gtk.EventControllerMotion()
    motion.connect("enter", () => this.schedule(widget, getText))
    motion.connect("leave", () => this.hide())
    motion.connect("motion", () => {
      if (this.current !== widget) {
        this.schedule(widget, getText)
      }
    })
    widget.add_controller(motion)

    const focus = new Gtk.EventControllerFocus()
    focus.connect("enter", () => {
      if (widget.has_visible_focus()) {
        this.schedule(widget, getText)
      }
    })
    focus.connect("leave", () => this.hide())
    widget.add_controller(focus)

    const click = new Gtk.GestureClick()
    click.connect("pressed", () => this.hide())
    widget.add_controller(click)
  }

  private schedule(widget: Gtk.Widget, getText: () => string | null): void {
    this.hide()
    this.current = widget
    this.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DELAY_MS, () => {
      this.timer = 0
      const content = getText()
      if (content) {
        this.show(widget, content)
      }

      return GLib.SOURCE_REMOVE
    })
  }

  show(widget: Gtk.Widget, content: string): void {
    const [ok, bounds] = widget.compute_bounds(this.overlay)
    if (!ok) {
      return
    }

    this.text.set_label(content)
    this.layer.set_visible(true)
    // Gtk.Fixed allocates children at their minimum size, so the natural width is pinned as the request.
    this.bubble.set_size_request(-1, -1)
    const [, width] = this.bubble.measure(Gtk.Orientation.HORIZONTAL, -1)
    this.bubble.set_size_request(width, -1)
    const [, height] = this.bubble.measure(Gtk.Orientation.VERTICAL, width)
    const maxX = this.overlay.get_width() - width - 8
    const x = Math.max(8, Math.min(bounds.get_x(), maxX))
    const below = bounds.get_y() + bounds.get_height() + 4
    const y = below + height > this.overlay.get_height() - 8 ? bounds.get_y() - height - 4 : below
    this.layer.move(this.bubble, Math.round(x), Math.round(y))
  }

  hide(): void {
    if (this.timer !== 0) {
      GLib.source_remove(this.timer)
      this.timer = 0
    }
    this.current = null
    this.layer.set_visible(false)
  }
}
