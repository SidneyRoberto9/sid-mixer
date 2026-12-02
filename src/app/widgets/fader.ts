import Gdk from "gi://Gdk?version=4.0"
import GLib from "gi://GLib"
import Gtk from "gi://Gtk?version=4.0"
import {
  acceptsVolumeUpdate,
  dragSendDelay,
  faderPercentAt,
  faderThumbOffset,
  faderTrackLayout,
  stepVolume,
  UNITY_VOLUME_PERCENT,
} from "../../core/fader.js"
import { formatPercent, MAX_VOLUME_PERCENT } from "../../core/format.js"
import { Meter } from "./meter.js"
import { accessibleRange, setClass, withCursor } from "./ui.js"

const VERTICAL_TRACK = 280
const THUMB = 12
const HALF_THUMB = THUMB / 2
const nowMs = (): number => GLib.get_monotonic_time() / 1000

const KEY_STEPS = new Map([
  [Gdk.KEY_Up, 1],
  [Gdk.KEY_Right, 1],
  [Gdk.KEY_Down, -1],
  [Gdk.KEY_Left, -1],
  [Gdk.KEY_Page_Up, 10],
  [Gdk.KEY_Page_Down, -10],
])

export type FaderOptions = {
  orientation: "vertical" | "horizontal"
  label: string
  onChange: (percent: number) => void
}

// Fader from Doop: vertical 280px (window strips) or horizontal (bus rows), with a stereo meter alongside.
export class Fader {
  readonly root: Gtk.Grid
  readonly meter: Meter
  private readonly track: Gtk.Fixed
  private readonly bar = new Gtk.Box({ css_classes: ["fader-bar"] })
  private readonly fill = new Gtk.Box({ css_classes: ["fader-fill"] })
  private readonly boost = new Gtk.Box({ css_classes: ["fader-boost"] })
  private readonly notch = new Gtk.Box({ css_classes: ["fader-notch"] })
  private readonly thumb = new Gtk.Box({ css_classes: ["fader-thumb"] })
  private readonly readout: Gtk.Label
  private readonly vertical: boolean
  private percent = 0
  private length = VERTICAL_TRACK
  private dragOrigin: number | null = null
  private previousPressOnThumb = false
  private releasedAt = -Infinity
  private lastSentAt = -Infinity
  private lastSentPercent = 0
  private sendTimer = 0
  private readonly holdCursor: (held: boolean) => void

  constructor(private readonly options: FaderOptions) {
    this.vertical = options.orientation === "vertical"
    this.meter = new Meter(options.orientation)
    this.readout = new Gtk.Label({
      css_classes: ["fader-readout"],
      halign: this.vertical ? Gtk.Align.CENTER : Gtk.Align.END,
      xalign: this.vertical ? 0.5 : 1,
    })
    this.track = new Gtk.Fixed({
      focusable: true,
      accessible_role: Gtk.AccessibleRole.SLIDER,
      css_classes: ["fader-track", options.orientation],
    })
    this.track.update_property([Gtk.AccessibleProperty.LABEL], [options.label])
    this.holdCursor = withCursor(this.track, "drag")
    this.track.put(this.bar, 0, 0)
    this.track.put(this.fill, 0, 0)
    this.track.put(this.boost, 0, 0)
    this.track.put(this.notch, 0, 0)
    this.track.put(this.thumb, 0, 0)
    this.root = new Gtk.Grid({ css_classes: ["whismur-fader", options.orientation] })
    this.build()
    this.wireInput()
    this.layoutTrack()
    this.updateReadout()
  }

  private build(): void {
    if (this.vertical) {
      this.track.set_size_request(28, VERTICAL_TRACK)
      this.thumb.set_size_request(28, THUMB)
      this.root.set_column_spacing(10)
      this.root.set_row_spacing(8)
      this.root.attach(this.meter.root, 0, 0, 1, 1)
      this.root.attach(this.track, 1, 0, 1, 1)
      this.root.attach(this.readout, 0, 1, 2, 1)

      return
    }

    // The sizing area reports the allocated width to the Fixed above it.
    const sizing = new Gtk.DrawingArea({ content_height: 20, hexpand: true })
    sizing.connect("resize", (_area: Gtk.DrawingArea, width: number) => {
      this.length = width
      this.layoutTrack()
    })
    const overlay = new Gtk.Overlay({ child: sizing, hexpand: true })
    overlay.add_overlay(this.track)
    this.thumb.set_size_request(THUMB, 16)
    this.readout.set_size_request(72, -1)
    this.root.set_column_spacing(12)
    this.root.set_row_spacing(4)
    this.root.attach(overlay, 0, 0, 1, 1)
    this.root.attach(this.readout, 1, 0, 1, 1)
    this.root.attach(this.meter.root, 0, 1, 1, 1)
  }

  private wireInput(): void {
    const click = new Gtk.GestureClick()
    click.connect("pressed", (_g, nPress, x, y) => this.beginDrag(nPress, x, y))
    this.track.add_controller(click)

    const drag = new Gtk.GestureDrag()
    drag.connect("drag-update", (gesture, dx, dy) => {
      gesture.set_state(Gtk.EventSequenceState.CLAIMED)
      this.moveDrag(dx, dy)
    })
    drag.connect("drag-end", (_g, dx, dy) => this.moveDrag(dx, dy, true))
    drag.connect("cancel", () => this.endDrag(false))
    this.track.add_controller(drag)
    drag.group(click)
    this.track.connect("unmap", () => this.endDrag(false))

    const scroll = new Gtk.EventControllerScroll({
      flags: Gtk.EventControllerScrollFlags.BOTH_AXES | Gtk.EventControllerScrollFlags.DISCRETE,
    })
    scroll.connect("scroll", (controller, dx, dy) => {
      const shift = (controller.get_current_event_state() & Gdk.ModifierType.SHIFT_MASK) !== 0
      this.changeVolume(stepVolume(this.percent, -(dy || dx) * (shift ? 5 : 1)))

      return true
    })
    this.track.add_controller(scroll)

    const keys = new Gtk.EventControllerKey()
    keys.connect("key-pressed", (_c, keyval) => this.onKey(keyval))
    this.track.add_controller(keys)
  }

  private onKey(keyval: number): boolean {
    const step = KEY_STEPS.get(keyval)
    if (step !== undefined) {
      this.changeVolume(stepVolume(this.percent, step))
    } else if (keyval === Gdk.KEY_Home || keyval === Gdk.KEY_End) {
      this.changeVolume(keyval === Gdk.KEY_Home ? 0 : MAX_VOLUME_PERCENT)
    } else {
      return false
    }

    return true
  }

  private beginDrag(nPress: number, x: number, y: number): void {
    const onThumb = this.track.pick(x, y, Gtk.PickFlags.DEFAULT) === this.thumb
    const reset = nPress === 2 && onThumb && this.previousPressOnThumb
    this.previousPressOnThumb = onThumb
    this.lastSentPercent = this.percent
    this.lastSentAt = nowMs()
    this.holdCursor(true)
    this.thumb.add_css_class("active")
    this.track.grab_focus()

    // Keep the grab point on the thumb. A track click instead places its centre under the pointer.
    const offset = (this.vertical ? this.length - y : x) - HALF_THUMB
    const percent = reset ? UNITY_VOLUME_PERCENT : this.percent
    this.dragOrigin = onThumb ? faderThumbOffset(percent, this.length, THUMB) : offset
    this.changeVolume(faderPercentAt(this.dragOrigin, this.length, THUMB))
  }

  private moveDrag(dx: number, dy: number, released = false): void {
    if (this.dragOrigin === null) {
      return
    }

    const offset = this.dragOrigin + (this.vertical ? -dy : dx)
    const percent = faderPercentAt(offset, this.length, THUMB)
    if (released) {
      this.setLocalVolume(percent)
      this.endDrag(true)
    } else {
      this.changeVolume(percent)
    }
  }

  private endDrag(commit: boolean): void {
    if (this.dragOrigin === null) {
      return
    }

    this.dragOrigin = null
    this.holdCursor(false)
    this.thumb.remove_css_class("active")
    if (this.sendTimer !== 0) {
      GLib.source_remove(this.sendTimer)
      this.sendTimer = 0
    }
    if (commit) {
      this.releasedAt = nowMs()
      this.options.onChange(this.percent)
    } else {
      this.setLocalVolume(this.lastSentPercent)
    }
  }

  private changeVolume(percent: number): void {
    if (percent === this.percent) {
      return
    }

    this.setLocalVolume(percent)
    if (this.dragOrigin === null) {
      this.options.onChange(percent)
    } else if (this.sendTimer === 0 && percent !== this.lastSentPercent) {
      const delay = dragSendDelay(this.lastSentAt, nowMs())
      if (delay === 0) {
        this.sendDragVolume()
      } else {
        this.sendTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
          this.sendTimer = 0
          this.sendDragVolume()

          return GLib.SOURCE_REMOVE
        })
      }
    }
  }

  private sendDragVolume(): void {
    if (this.percent !== this.lastSentPercent) {
      this.lastSentAt = nowMs()
      this.lastSentPercent = this.percent
      this.options.onChange(this.percent)
    }
  }

  private setLocalVolume(percent: number): void {
    if (this.percent !== percent) {
      this.percent = percent
      this.layoutTrack()
      this.updateReadout()
    }
  }

  private layoutTrack(): void {
    const len = this.length
    const { thumbOffset, reach, unity, boostSize } = faderTrackLayout(this.percent, len, THUMB)
    this.boost.set_visible(boostSize > 0)

    if (this.vertical) {
      this.bar.set_size_request(4, len)
      this.fill.set_size_request(4, reach)
      this.boost.set_size_request(4, boostSize)
      this.notch.set_size_request(8, 1)
      this.track.move(this.bar, 12, 0)
      this.track.move(this.fill, 12, len - reach)
      this.track.move(this.boost, 12, len - reach)
      this.track.move(this.notch, 10, len - unity)
      this.track.move(this.thumb, 0, len - thumbOffset - THUMB)
    } else {
      this.bar.set_size_request(len, 4)
      this.fill.set_size_request(reach, 4)
      this.boost.set_size_request(boostSize, 4)
      this.notch.set_size_request(1, 8)
      this.track.move(this.bar, 0, 8)
      this.track.move(this.fill, 0, 8)
      this.track.move(this.boost, unity, 8)
      this.track.move(this.notch, unity, 6)
      this.track.move(this.thumb, thumbOffset, 2)
    }
  }

  private updateReadout(): void {
    const text = formatPercent(this.percent)
    this.readout.set_label(text)
    accessibleRange(this.track, 0, MAX_VOLUME_PERCENT, this.percent, text)
  }

  setVolume(percent: number): void {
    if (acceptsVolumeUpdate(this.dragOrigin !== null, this.releasedAt, nowMs())) {
      this.setLocalVolume(percent)
    }
  }

  setDisabled(disabled: boolean): void {
    if (disabled) {
      this.endDrag(false)
    }
    setClass(this.root, "disabled", disabled)
    this.root.set_sensitive(!disabled)
  }

  setLevels(left: number, right: number): void {
    this.meter.setLevels(left, right)
  }
}
