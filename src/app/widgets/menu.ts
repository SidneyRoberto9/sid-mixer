import Gtk from "gi://Gtk?version=4.0"
import Pango from "gi://Pango"
import { type IconName, icon } from "../icons.js"
import { accessibleLabel, clickable, clipped, setClass, vbox } from "./ui.js"

export type MenuEntry = {
  label: string
  icon?: IconName
  detail?: string
  checked?: boolean
  disabled?: boolean
  danger?: boolean
  separatorBefore?: boolean
  // A small group caption above this entry (the mic list: "microfones", "barramentos virtuais").
  heading?: string
  onSelect?: () => void
}

export type PopupOptions = {
  // "end" lines the popup's right edge up with the anchor's right edge (menus); "start" the left edges (selects).
  align?: "start" | "end"
  matchWidth?: boolean
}

const MENU_MAX_WIDTH = 340
// A long device name is cut with an ellipsis here instead of widening the menu past MENU_MAX_WIDTH.
const LABEL_CHARS = 30

const firstFocusable = (widget: Gtk.Widget): Gtk.Widget | null => {
  if (widget instanceof Gtk.Button && widget.get_sensitive()) {
    return widget
  }

  let child = widget.get_first_child()
  while (child) {
    const found = firstFocusable(child)
    if (found) {
      return found
    }
    child = child.get_next_sibling()
  }

  return null
}

// Floating layer for menus and select lists. They are plain widgets in an overlay (not xdg popups) so they get the same
// CSS, shadow and screenshot path as the rest of the window. Opens below the anchor and flips up near the bottom edge.
export class PopupLayer {
  readonly catcher = new Gtk.Fixed({ visible: false, hexpand: true, vexpand: true })
  private content: Gtk.Widget | null = null
  private onClose: (() => void) | null = null
  private opener: Gtk.Widget | null = null

  constructor(private readonly overlay: Gtk.Overlay) {
    const click = new Gtk.GestureClick()
    click.connect("pressed", () => this.close())
    this.catcher.add_controller(click)
  }

  // The open menu's content, to tell whether it is still the one a late reply was meant for.
  get active(): Gtk.Widget | null {
    return this.content
  }

  get isOpen(): boolean {
    return this.content !== null
  }

  open(anchor: Gtk.Widget, content: Gtk.Widget, options: PopupOptions = {}, onClose?: () => void): void {
    this.close()
    const [ok, bounds] = anchor.compute_bounds(this.overlay)
    if (!ok) {
      return
    }

    this.content = content
    this.onClose = onClose ?? null
    this.opener = anchor
    if (options.matchWidth) {
      content.set_size_request(Math.round(bounds.get_width()), -1)
    }
    this.catcher.put(content, 0, 0)
    this.catcher.set_visible(true)
    const [, natural] = content.measure(Gtk.Orientation.HORIZONTAL, -1)
    const width = Math.min(Math.max(natural, options.matchWidth ? bounds.get_width() : 240), MENU_MAX_WIDTH)
    content.set_size_request(Math.round(options.matchWidth ? bounds.get_width() : width), -1)
    const [, height] = content.measure(Gtk.Orientation.VERTICAL, width)
    const alignedEnd = options.align !== "start"
    const rawX = alignedEnd ? bounds.get_x() + bounds.get_width() - width : bounds.get_x()
    const x = Math.max(8, Math.min(rawX, this.overlay.get_width() - width - 8))
    const below = bounds.get_y() + bounds.get_height() + 4
    const flip = below + height > this.overlay.get_height() - 8
    const y = flip ? Math.max(8, bounds.get_y() - height - 4) : below
    this.catcher.move(content, Math.round(x), Math.round(y))
    this.focusFirst(content)
  }

  private focusFirst(content: Gtk.Widget): void {
    const target = firstFocusable(content)
    target?.grab_focus()
  }

  close(): boolean {
    if (!this.content) {
      return false
    }

    this.catcher.remove(this.content)
    this.catcher.set_visible(false)
    const opener = this.opener
    const callback = this.onClose
    this.content = null
    this.onClose = null
    this.opener = null
    callback?.()
    opener?.grab_focus()

    return true
  }
}

const buildItem = (entry: MenuEntry, close: () => void): Gtk.Button => {
  const row = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 10 })
  const glyph = entry.icon ? icon(entry.icon) : new Gtk.Box({ width_request: 16 })
  glyph.add_css_class("menu-icon")
  row.append(glyph)
  row.append(
    new Gtk.Label({
      label: entry.label,
      xalign: 0,
      hexpand: true,
      ellipsize: Pango.EllipsizeMode.END,
      max_width_chars: LABEL_CHARS,
      css_classes: ["menu-label"],
    })
  )
  if (entry.detail) {
    row.append(new Gtk.Label({ label: entry.detail, css_classes: ["menu-detail"], xalign: 1 }))
  }
  if (entry.checked) {
    const check = icon("check")
    check.add_css_class("menu-check")
    row.append(check)
  }

  const button = clickable(new Gtk.Button({ child: row, css_classes: ["whismur-menu-item"], focus_on_click: false }))
  setClass(button, "danger", entry.danger === true)
  setClass(button, "disabled", entry.disabled === true)
  button.set_sensitive(entry.disabled !== true)
  accessibleLabel(button, entry.detail ? `${entry.label}, ${entry.detail}` : entry.label)
  button.connect("clicked", () => {
    close()
    entry.onSelect?.()
  })

  return button
}

export const buildMenu = (title: string, entries: MenuEntry[], close: () => void): Gtk.Widget => {
  const menu = vbox(["whismur-menu"], 0)
  menu.append(clipped(title, ["menu-title"]))
  const items = vbox(["menu-items"], 2)
  for (const entry of entries) {
    if (entry.separatorBefore) {
      items.append(new Gtk.Box({ css_classes: ["menu-separator"] }))
    }
    if (entry.heading) {
      items.append(clipped(entry.heading, ["menu-group"]))
    }
    items.append(buildItem(entry, close))
  }
  menu.append(items)

  return menu
}
