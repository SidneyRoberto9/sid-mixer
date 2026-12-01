import GLib from "gi://GLib"
import Gtk from "gi://Gtk?version=4.0"
import { clamp, dbToPos, formatDb, posToDb } from "../util.js"
import { Meter } from "./meter.js"
import { accessibleRange, setClass, withCursor } from "./ui.js"

const VERTICAL_TRACK = 280
const SEND_INTERVAL_MS = 40

export type FaderOptions = {
  orientation: "vertical" | "horizontal"
  label: string
  onChange: (db: number | null) => void
}

// Fader from Doop: vertical 280px (window strips) or horizontal (bus rows), with the meter glued to it.
// It owns no truth: `setDb` comes from State; while the pointer is down the local value wins.
export class Fader {
  readonly root: Gtk.Grid
  readonly meter: Meter
  private readonly track: Gtk.Fixed
  private readonly bar = new Gtk.Box({ css_classes: ["fader-bar"] })
  private readonly fill = new Gtk.Box({ css_classes: ["fader-fill"] })
  private readonly thumb = new Gtk.Box({ css_classes: ["fader-thumb"] })
  private readonly readout: Gtk.Label
  private readonly vertical: boolean
  private pos = 0
  private length = VERTICAL_TRACK
  private dragging = false
  private sendTimer = 0
  private dragStart = { x: 0, y: 0 }
  // grab on the track (the thumb is just a child of it), grabbing while the pointer is down.
  private readonly holdCursor: (held: boolean) => void

  constructor(private readonly options: FaderOptions) {
    this.vertical = options.orientation === "vertical"
    this.meter = new Meter(options.orientation)
    this.readout = new Gtk.Label({
      label: "0.0 dB",
      css_classes: ["fader-readout"],
      halign: this.vertical ? Gtk.Align.CENTER : Gtk.Align.END,
      xalign: this.vertical ? 0.5 : 1,
    })
    this.track = new Gtk.Fixed({
      focusable: true,
      accessible_role: Gtk.AccessibleRole.SLIDER,
      css_classes: ["fader-track", options.orientation],
    })
    this.holdCursor = withCursor(this.track, "drag")
    this.track.put(this.bar, 0, 0)
    this.track.put(this.fill, 0, 0)
    this.track.put(this.thumb, 0, 0)
    this.root = new Gtk.Grid({ css_classes: ["sid-fader", options.orientation] })
    this.build()
    this.wireInput()
    this.layout()
    this.root.update_property([Gtk.AccessibleProperty.LABEL], [options.label])
  }

  private build(): void {
    if (this.vertical) {
      this.track.set_size_request(28, VERTICAL_TRACK)
      this.thumb.set_size_request(28, 12)
      this.root.set_column_spacing(10)
      this.root.set_row_spacing(6)
      this.root.attach(this.meter.root, 0, 0, 1, 1)
      this.root.attach(this.track, 1, 0, 1, 1)
      this.root.attach(this.readout, 0, 1, 2, 1)

      return
    }

    // The sizing area reports the real width; the Fixed on top positions the thumb against it.
    const sizing = new Gtk.DrawingArea({ content_height: 20, hexpand: true })
    sizing.connect("resize", (_area: Gtk.DrawingArea, width: number) => {
      this.length = Math.max(1, width)
      this.layout()
    })
    const overlay = new Gtk.Overlay({ child: sizing, hexpand: true })
    overlay.add_overlay(this.track)
    this.thumb.set_size_request(12, 16)
    this.readout.set_size_request(72, -1)
    this.root.set_column_spacing(12)
    this.root.set_row_spacing(4)
    this.root.attach(overlay, 0, 0, 1, 1)
    this.root.attach(this.readout, 1, 0, 1, 1)
    this.root.attach(this.meter.root, 0, 1, 1, 1)
  }

  private wireInput(): void {
    const drag = new Gtk.GestureDrag()
    drag.connect("drag-begin", (_g: Gtk.GestureDrag, x: number, y: number) => {
      this.dragging = true
      this.holdCursor(true)
      this.dragStart = { x, y }
      this.thumb.add_css_class("active")
      this.track.grab_focus()
      this.moveTo(x, y)
    })
    drag.connect("drag-update", (_g: Gtk.GestureDrag, dx: number, dy: number) => {
      this.moveTo(this.dragStart.x + dx, this.dragStart.y + dy)
    })
    drag.connect("drag-end", () => {
      this.dragging = false
      this.holdCursor(false)
      this.thumb.remove_css_class("active")
      this.flush()
    })
    this.track.add_controller(drag)

    const click = new Gtk.GestureClick()
    click.connect("pressed", (_g: Gtk.GestureClick, nPress: number) => {
      if (nPress === 2) {
        this.setPos(dbToPos(0))
        this.options.onChange(0)
      }
    })
    this.track.add_controller(click)

    const keys = new Gtk.EventControllerKey()
    keys.connect("key-pressed", (_c: Gtk.EventControllerKey, keyval: number) => this.onKey(keyval))
    this.track.add_controller(keys)
  }

  private onKey(keyval: number): boolean {
    const db = posToDb(this.pos)
    const current = db === null ? -60 : db
    const steps: Record<number, number> = {
      65362: 0.5, // Up
      65363: 0.5, // Right
      65364: -0.5, // Down
      65361: -0.5, // Left
      65365: 3, // Page Up
      65366: -3, // Page Down
    }
    const step = steps[keyval]
    if (step !== undefined) {
      this.setPos(dbToPos(clamp(current + step, -60, 6)))
      this.options.onChange(posToDb(this.pos))

      return true
    }
    if (keyval === 65360 || keyval === 65367) {
      this.setPos(keyval === 65360 ? 0 : 1)
      this.options.onChange(posToDb(this.pos))

      return true
    }

    return false
  }

  private moveTo(x: number, y: number): void {
    const raw = this.vertical ? 1 - y / this.length : x / this.length
    this.setPos(clamp(raw, 0, 1))
    if (this.sendTimer === 0) {
      this.sendTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SEND_INTERVAL_MS, () => {
        this.sendTimer = 0
        this.options.onChange(posToDb(this.pos))

        return GLib.SOURCE_REMOVE
      })
    }
  }

  private flush(): void {
    if (this.sendTimer !== 0) {
      GLib.source_remove(this.sendTimer)
      this.sendTimer = 0
    }
    this.options.onChange(posToDb(this.pos))
  }

  private setPos(pos: number): void {
    this.pos = pos
    this.layout()
  }

  private layout(): void {
    const len = this.length
    const filled = this.pos * len
    this.readout.set_label(formatDb(posToDb(this.pos)))
    if (this.vertical) {
      this.bar.set_size_request(4, len)
      this.fill.set_size_request(4, Math.max(0, Math.round(filled)))
      this.track.move(this.bar, 12, 0)
      this.track.move(this.fill, 12, Math.round(len - filled))
      this.track.move(this.thumb, 0, Math.round(len - filled - 6))
    } else {
      this.bar.set_size_request(len, 4)
      this.fill.set_size_request(Math.max(0, Math.round(filled)), 4)
      this.track.move(this.bar, 0, 8)
      this.track.move(this.fill, 0, 8)
      this.track.move(this.thumb, Math.round(filled - 6), 2)
    }
    const db = posToDb(this.pos)
    accessibleRange(this.track, -60, 6, db === null ? -60 : db, formatDb(db))
  }

  setDb(db: number | null): void {
    if (!this.dragging) {
      this.setPos(dbToPos(db))
    }
  }

  setDisabled(disabled: boolean): void {
    setClass(this.root, "disabled", disabled)
    this.root.set_sensitive(!disabled)
  }

  setLevels(left: number, right: number): void {
    this.meter.setLevels(left, right)
  }
}
