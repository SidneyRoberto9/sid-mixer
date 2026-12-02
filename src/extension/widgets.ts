import Atk from "gi://Atk"
import Clutter from "gi://Clutter"
import GObject from "gi://GObject"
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
      cr.setSourceColor(colour("-whismur-track"))
      roundedRect(cr, 0, trackY, width, FADER_TRACK_HEIGHT, FADER_TRACK_HEIGHT / 2)
      cr.fillPreserve()
      cr.clip()
      cr.setSourceColor(colour("-whismur-fill"))
      cr.rectangle(0, trackY, normalWidth, FADER_TRACK_HEIGHT)
      cr.fill()
      cr.setSourceColor(colour("-whismur-warn"))
      cr.rectangle(warnX, trackY, warnWidth, FADER_TRACK_HEIGHT)
      cr.fill()
      cr.restore()

      cr.setSourceColor(colour("-whismur-notch"))
      cr.rectangle(notchX, notchY, 1, FADER_NOTCH_HEIGHT)
      cr.fill()

      const pressed = this.reactive && this.has_style_pseudo_class("active")
      if (this.reactive && (this.has_key_focus() || this.hover || pressed)) {
        cr.setSourceColor(colour(this.has_key_focus() ? "-whismur-ring-focus" : "-whismur-ring-hover"))
        roundedRect(cr, thumbX - 2, thumbY - 2, FADER_THUMB_WIDTH + 4, FADER_THUMB_HEIGHT + 4, 8)
        cr.fill()
      }
      cr.setSourceColor(pressed ? colour("-whismur-thumb-active") : node.get_foreground_color())
      roundedRect(cr, thumbX, thumbY, FADER_THUMB_WIDTH, FADER_THUMB_HEIGHT, FADER_THUMB_WIDTH / 2)
      cr.fill()
      cr.setSourceColor(colour("-whismur-grip"))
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
  slider.set_style_class_name("whismur-slider")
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
  return slider
}

// How much of the band [from, to] a level fills, 0..1.
const fill = (frac: number, from: number, to: number): number => Math.min(Math.max((frac - from) / (to - from), 0), 1)

// One L/R pair of 3 px bars. Each bar is three contiguous segments (ok, warn, danger) whose widths never change: a level
// only scales them from the left edge, so the 30 Hz updates repaint without relaying out the menu.
export class LevelMeter {
  readonly actor = new St.BoxLayout({ vertical: true, style_class: "whismur-meter" })
  private segments: St.Widget[][] = []

  constructor() {
    const okWidth = Math.round(METER_OK_END * FADER_WIDTH)
    const warnWidth = Math.round(METER_WARN_END * FADER_WIDTH) - okWidth
    const widths = [okWidth, warnWidth, FADER_WIDTH - okWidth - warnWidth]
    for (let channel = 0; channel < 2; channel++) {
      const bar = new St.BoxLayout({ style_class: "whismur-meter-bar", clip_to_allocation: true })
      bar.set_width(FADER_WIDTH)
      this.segments.push(
        ["ok", "warn", "danger"].map((tone, index) => {
          const segment = new St.Widget({ style_class: `whismur-meter-${tone}`, scale_x: 0 })
          segment.set_width(widths[index] ?? 0)
          segment.set_pivot_point(0, 0.5)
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
      ok.scale_x = fill(frac, 0, METER_OK_END)
      warn.scale_x = fill(frac, METER_OK_END, METER_WARN_END)
      danger.scale_x = fill(frac, METER_WARN_END, 1)
    })
  }
}

export type IconTone = "dim" | "ink" | "faint" | "danger" | "accent" | "onAccent"

export const iconButton = (icon: IconName, tone: IconTone, label: string): St.Button => {
  return new St.Button({
    style_class: "whismur-icon-button",
    can_focus: true,
    reactive: true,
    track_hover: true,
    accessible_name: label,
    child: makeIcon(icon, tone),
  })
}

export const setButtonIcon = (button: St.Button, icon: IconName, tone: IconTone): void => {
  ;(button.get_child() as St.Icon).gicon = gicon(icon, tone)
}

export const label = (styleClass: string, text = ""): St.Label => new St.Label({ style_class: styleClass, text })

const centred = (text: string): St.Label =>
  new St.Label({ text, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER })

export const routeToggle = (label: string): St.Button =>
  new St.Button({
    style_class: "whismur-route",
    child: centred(label),
    can_focus: true,
    reactive: true,
    track_hover: true,
    accessible_role: Atk.Role.TOGGLE_BUTTON,
  })

export const actionButton = (label: string, tone: "primary" | "secondary"): St.Button =>
  new St.Button({
    style_class: `whismur-button whismur-button-${tone}`,
    child: centred(label),
    can_focus: true,
    reactive: true,
    track_hover: true,
    y_align: Clutter.ActorAlign.CENTER,
  })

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
