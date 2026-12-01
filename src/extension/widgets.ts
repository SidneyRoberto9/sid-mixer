import Clutter from "gi://Clutter"
import GObject from "gi://GObject"
import Meta from "gi://Meta"
import St from "gi://St"
import { Slider } from "resource:///org/gnome/shell/ui/slider.js"
import { percentToPosition, positionToPercent } from "./format.js"
import { gicon, makeIcon } from "./icons.js"
import {
  FADER_NOTCH_HEIGHT,
  FADER_THUMB_HEIGHT,
  FADER_THUMB_WIDTH,
  FADER_TRACK_HEIGHT,
  faderGeometry,
  faderPositionAt,
  type IconName,
  levelToFrac,
  steppedVolume,
} from "./viewModel.js"

// Popover geometry (px): 400 wide - 2x1 border - 2x16 padding - 32 icon gutter - 12 gap - 72 px volume label.
export const FADER_WIDTH = 250
const METER_OK_END = 0.78
const METER_WARN_END = 0.94

// St actors never change the pointer by themselves, so every clickable actor in the popover asks the display for the
// hand while the pointer is over it. Meta.Cursor (Shell 46) has no grab/grabbing: POINTING_HAND is also what the
// fader slider shows, while hovering and while dragging. The hand follows one actor at a time (`over`); it drops back
// to the default arrow when the pointer leaves, the actor is disabled, hidden or destroyed, or the menu closes.
let over: Clutter.Actor | null = null

const dropHand = (actor: Clutter.Actor): void => {
  if (over === actor) {
    over = null
    global.display.set_cursor(Meta.Cursor.DEFAULT)
  }
}

// Called when the popover closes or is destroyed (also from disable()): never leave a hand behind.
export const releaseCursor = (): void => {
  if (over) {
    over = null
    global.display.set_cursor(Meta.Cursor.DEFAULT)
  }
}

export const handCursor = <A extends Clutter.Actor>(actor: A): A => {
  actor.connect("enter-event", () => {
    over = actor
    global.display.set_cursor(Meta.Cursor.POINTING_HAND)

    return Clutter.EVENT_PROPAGATE
  })
  actor.connect("leave-event", () => {
    dropHand(actor)

    return Clutter.EVENT_PROPAGATE
  })
  actor.connect("notify::reactive", () => {
    if (!actor.reactive) {
      dropHand(actor)
    }
  })
  actor.connect("notify::mapped", () => {
    if (!actor.mapped) {
      dropHand(actor)
    }
  })
  actor.connect("destroy", () => dropHand(actor))

  return actor
}

type Cairo = {
  setSourceColor(color: unknown): void
  rectangle(x: number, y: number, w: number, h: number): void
  arc(x: number, y: number, r: number, a0: number, a1: number): void
  closePath(): void
  fill(): void
  clip(): void
  fillPreserve(): void
  save(): void
  restore(): void
  $dispose(): void
}

const roundedRect = (cr: Cairo, x: number, y: number, w: number, h: number, r: number): void => {
  const tau = Math.PI * 2
  cr.arc(x + w - r, y + r, r, tau * 0.75, tau)
  cr.arc(x + w - r, y + h - r, r, 0, tau * 0.25)
  cr.arc(x + r, y + h - r, r, tau * 0.25, tau * 0.5)
  cr.arc(x + r, y + r, r, tau * 0.5, tau * 0.75)
  cr.closePath()
}

// Keep Shell's pointer and touch grabs, with Doop painting and whole-percentage input steps.
const FaderSlider = GObject.registerClass(
  class FaderSlider extends Slider {
    // Shell 46 records the touch sequence that owns the inherited grab.
    protected declare _grabbedSequence: Clutter.EventSequence | null

    vfunc_repaint(): void {
      const cr = this.get_context() as unknown as Cairo
      const node = this.get_theme_node()
      const [width, height] = this.get_surface_size()
      const { thumbX, thumbY, trackY, notchX, notchY, normalWidth, warnX, warnWidth } = faderGeometry(
        width,
        height,
        this.value
      )
      const colour = (name: string): unknown => node.lookup_color(name, false)[1]

      cr.save()
      cr.setSourceColor(colour("-sid-track"))
      roundedRect(cr, 0, trackY, width, FADER_TRACK_HEIGHT, FADER_TRACK_HEIGHT / 2)
      cr.fillPreserve()
      cr.clip()
      cr.setSourceColor(colour("-sid-fill"))
      cr.rectangle(0, trackY, normalWidth, FADER_TRACK_HEIGHT)
      cr.fill()
      cr.setSourceColor(colour("-sid-warn"))
      cr.rectangle(warnX, trackY, warnWidth, FADER_TRACK_HEIGHT)
      cr.fill()
      cr.restore()

      cr.setSourceColor(colour("-sid-notch"))
      cr.rectangle(notchX, notchY, 1, FADER_NOTCH_HEIGHT)
      cr.fill()

      const pressed = this.reactive && this.has_style_pseudo_class("active")
      if (this.reactive && (this.has_key_focus() || this.hover || pressed)) {
        cr.setSourceColor(colour(this.has_key_focus() ? "-sid-ring-focus" : "-sid-ring-hover"))
        roundedRect(cr, thumbX - 2, thumbY - 2, FADER_THUMB_WIDTH + 4, FADER_THUMB_HEIGHT + 4, 8)
        cr.fill()
      }
      cr.setSourceColor(pressed ? colour("-sid-thumb-active") : node.get_foreground_color())
      roundedRect(cr, thumbX, thumbY, FADER_THUMB_WIDTH, FADER_THUMB_HEIGHT, FADER_THUMB_WIDTH / 2)
      cr.fill()
      cr.setSourceColor(colour("-sid-grip"))
      cr.rectangle(thumbX + FADER_THUMB_WIDTH / 2 - 1, thumbY + 4, 2, FADER_THUMB_HEIGHT - 8)
      cr.fill()
      cr.$dispose()
    }

    protected _moveHandle(absX: number, absY: number): void {
      const [ok, x] = this.transform_stage_point(absX, absY)
      if (ok) {
        this.value = faderPositionAt(x, this.get_width())
      }
    }

    scroll(event: Clutter.Event): boolean {
      if (!this.reactive || (event.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED) !== 0) {
        return Clutter.EVENT_PROPAGATE
      }

      const direction = event.get_scroll_direction()
      let delta: number
      switch (direction) {
        case Clutter.ScrollDirection.UP:
        case Clutter.ScrollDirection.DOWN:
          delta = direction === Clutter.ScrollDirection.UP ? -1 : 1
          break
        case Clutter.ScrollDirection.SMOOTH:
          delta = event.get_scroll_delta()[1]
          break
        default:
          return Clutter.EVENT_PROPAGATE
      }
      if (delta === 0) {
        return Clutter.EVENT_PROPAGATE
      }

      const shifted = (event.get_state() & Clutter.ModifierType.SHIFT_MASK) !== 0
      this.value = percentToPosition(
        steppedVolume(positionToPercent(this.value), delta < 0 ? 1 : -1, shifted ? "shift-scroll" : "scroll")
      )
      return Clutter.EVENT_STOP
    }

    vfunc_key_press_event(event: Clutter.Event): boolean {
      if (!this.reactive) {
        return Clutter.EVENT_PROPAGATE
      }

      const key = event.get_key_symbol()
      const up = key === Clutter.KEY_Right || key === Clutter.KEY_Up || key === Clutter.KEY_Page_Up
      const down = key === Clutter.KEY_Left || key === Clutter.KEY_Down || key === Clutter.KEY_Page_Down
      if (!up && !down) {
        return super.vfunc_key_press_event(event)
      }

      const page = key === Clutter.KEY_Page_Up || key === Clutter.KEY_Page_Down
      this.value = percentToPosition(steppedVolume(positionToPercent(this.value), up ? 1 : -1, page ? "page" : "arrow"))
      return Clutter.EVENT_STOP
    }

    vfunc_touch_event(event: Clutter.Event): boolean {
      if (
        event.type() === Clutter.EventType.TOUCH_CANCEL &&
        this._grabbedSequence &&
        event.get_event_sequence().get_slot() === this._grabbedSequence.get_slot()
      ) {
        return this._endDragging()
      }
      return super.vfunc_touch_event(event)
    }

    protected _getMinimumIncrement(): number {
      return percentToPosition(1)
    }

    finishDrag(): void {
      this._endDragging()
    }
  }
)

export const makeFader = (): Slider & { finishDrag(): void } => {
  const slider = new FaderSlider(0)
  slider.set_style_class_name("sid-mixer-slider")
  slider.track_hover = true
  slider.connect("notify::hover", () => slider.queue_repaint())
  slider.connect("key-focus-in", () => slider.queue_repaint())
  slider.connect("key-focus-out", () => slider.queue_repaint())
  slider.connect("drag-begin", () => {
    slider.add_style_pseudo_class("active")
    slider.queue_repaint()
  })
  slider.connect("drag-end", () => {
    slider.remove_style_pseudo_class("active")
    slider.queue_repaint()
  })
  return handCursor(slider)
}

// One L/R pair of 3 px bars. Each bar is three contiguous segments (ok, warn, danger) sized from the level.
export class LevelMeter {
  readonly actor = new St.BoxLayout({ vertical: true, style_class: "sid-mixer-meter" })
  private segments: St.Widget[][] = []

  constructor() {
    for (let channel = 0; channel < 2; channel++) {
      const bar = new St.BoxLayout({ style_class: "sid-mixer-meter-bar", clip_to_allocation: true })
      bar.set_width(FADER_WIDTH)
      this.segments.push(
        ["ok", "warn", "danger"].map((tone) => {
          const segment = new St.Widget({ style_class: `sid-mixer-meter-${tone}` })
          segment.set_width(0)
          bar.add_child(segment)
          return segment
        })
      )
      this.actor.add_child(bar)
    }
  }

  setLevels(levels: [number, number] | null): void {
    this.segments.forEach((segments, channel) => {
      const frac = levels ? levelToFrac(levels[channel] ?? -120) : 0
      const [ok, warn, danger] = segments as [St.Widget, St.Widget, St.Widget]
      ok.set_width(Math.round(Math.min(frac, METER_OK_END) * FADER_WIDTH))
      warn.set_width(
        Math.round(Math.min(Math.max(frac - METER_OK_END, 0), METER_WARN_END - METER_OK_END) * FADER_WIDTH)
      )
      danger.set_width(Math.round(Math.max(frac - METER_WARN_END, 0) * FADER_WIDTH))
    })
  }
}

export type IconTone = "dim" | "ink" | "faint" | "danger" | "accent" | "onAccent"

export const iconButton = (icon: IconName, tone: IconTone, label: string): St.Button => {
  return handCursor(
    new St.Button({
      style_class: "sid-mixer-icon-button",
      can_focus: true,
      reactive: true,
      track_hover: true,
      accessible_name: label,
      child: makeIcon(icon, tone),
    })
  )
}

export const setButtonIcon = (button: St.Button, icon: IconName, tone: IconTone): void => {
  ;(button.get_child() as St.Icon).gicon = gicon(icon, tone)
}

const centred = (text: string): St.Label =>
  new St.Label({ text, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER })

export const routeToggle = (label: string): St.Button =>
  handCursor(
    new St.Button({
      style_class: "sid-mixer-route",
      child: centred(label),
      can_focus: true,
      reactive: true,
      track_hover: true,
    })
  )

export const actionButton = (label: string, tone: "primary" | "secondary"): St.Button =>
  handCursor(
    new St.Button({
      style_class: `sid-mixer-button sid-mixer-button-${tone}`,
      child: centred(label),
      can_focus: true,
      reactive: true,
      track_hover: true,
      y_align: Clutter.ActorAlign.CENTER,
    })
  )

export const setButtonLabel = (button: St.Button, text: string): void => {
  ;(button.get_child() as St.Label).text = text
}

export const setDisabled = (widget: St.Widget, disabled: boolean): void => {
  widget.reactive = !disabled
  widget.can_focus = !disabled
  if (disabled) {
    widget.add_style_pseudo_class("disabled")
  } else {
    widget.remove_style_pseudo_class("disabled")
  }
}
