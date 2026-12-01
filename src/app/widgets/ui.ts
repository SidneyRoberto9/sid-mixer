import GObject from "gi://GObject"
import Gtk from "gi://Gtk?version=4.0"
import Pango from "gi://Pango"
import { type CursorKind, cursorName } from "../../core/cursor.js"

export const vbox = (classes: string[] = [], spacing = 0): Gtk.Box =>
  new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing, css_classes: classes })

export const hbox = (classes: string[] = [], spacing = 0): Gtk.Box =>
  new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing, css_classes: classes })

// Text that is cut with an ellipsis instead of widening its parent (max_width_chars keeps the natural width tiny).
export const clipped = (text: string, classes: string[] = []): Gtk.Label =>
  new Gtk.Label({
    label: text,
    xalign: 0,
    ellipsize: Pango.EllipsizeMode.END,
    max_width_chars: 1,
    css_classes: classes,
  })

// Text that wraps at the width its parent gives it. `widthChars` is the natural width: keep it near the real width of the
// container (1 inside strips, where the strip must stay 136 px wide): a 1-char natural width stacks one letter per line
// whenever a parent measures it unconstrained.
export const wrapped = (text: string, classes: string[] = [], lines = 0, widthChars = 40): Gtk.Label =>
  new Gtk.Label({
    label: text,
    xalign: 0,
    yalign: 0,
    wrap: true,
    wrap_mode: Pango.WrapMode.WORD_CHAR,
    max_width_chars: widthChars,
    lines,
    ellipsize: lines > 0 ? Pango.EllipsizeMode.END : Pango.EllipsizeMode.NONE,
    css_classes: classes,
  })

// GTK's CSS letter-spacing is whole pixels; the design's tracking is 0.02em (0.24px at 12px), so it is set as a Pango attribute.
export const tracked = (label: Gtk.Label): Gtk.Label => {
  const attributes = new Pango.AttrList()
  attributes.insert(Pango.attr_letter_spacing_new(Math.round(0.24 * Pango.SCALE)))
  label.set_attributes(attributes)

  return label
}

export const setClass = (widget: Gtk.Widget, name: string, on: boolean): void => {
  if (on) {
    widget.add_css_class(name)
  } else {
    widget.remove_css_class(name)
  }
}

// GTK 4.14 CSS has no `cursor` property, so the design's cursors are set per widget, here, once per kind of control. The
// name follows the widget's effective sensitivity (its own or a parent's), so every `set_sensitive` call site is covered.
// The returned function marks the pointer held down on a draggable: grab becomes grabbing.
export const withCursor = (widget: Gtk.Widget, kind: CursorKind): ((held: boolean) => void) => {
  let held = false
  let shown = ""
  const sync = (): void => {
    const name = cursorName(kind, widget.is_sensitive() ? (held ? "active" : "rest") : "disabled")
    if (name !== shown) {
      shown = name
      widget.set_cursor_from_name(name)
    }
  }
  widget.connect("state-flags-changed", sync)
  sync()

  return (value) => {
    held = value
    sync()
  }
}

export const clickable = <W extends Gtk.Widget>(widget: W): W => {
  withCursor(widget, "click")

  return widget
}

export const clearChildren = (box: Gtk.Box): void => {
  let child = box.get_first_child()
  while (child) {
    const next = child.get_next_sibling()
    box.remove(child)
    child = next
  }
}

// GJS turns a JS number into an int GValue, but GTK wants doubles for slider values and an int for tristates.
const numberValue = (value: number): GObject.Value => {
  const gvalue = new GObject.Value()
  gvalue.init(GObject.TYPE_DOUBLE)
  gvalue.set_double(value)

  return gvalue
}

const triValue = (on: boolean): GObject.Value => {
  const gvalue = new GObject.Value()
  gvalue.init(GObject.TYPE_INT)
  gvalue.set_int(on ? 1 : 0)

  return gvalue
}

export const accessibleRange = (widget: Gtk.Accessible, min: number, max: number, now: number, text: string): void => {
  widget.update_property(
    [Gtk.AccessibleProperty.VALUE_MIN, Gtk.AccessibleProperty.VALUE_MAX, Gtk.AccessibleProperty.VALUE_NOW],
    [numberValue(min), numberValue(max), numberValue(now)]
  )
  widget.update_property([Gtk.AccessibleProperty.VALUE_TEXT], [text])
}

export const accessiblePressed = (widget: Gtk.Accessible, pressed: boolean): void => {
  widget.update_state([Gtk.AccessibleState.PRESSED], [triValue(pressed)])
}

export const accessibleLabel = (widget: Gtk.Accessible, text: string): void => {
  widget.update_property([Gtk.AccessibleProperty.LABEL], [text])
}

export const spacer = (): Gtk.Widget => new Gtk.Box({ hexpand: true })
