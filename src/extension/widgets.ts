import Clutter from "gi://Clutter"
import GObject from "gi://GObject"
import Meta from "gi://Meta"
import St from "gi://St"
import { Slider } from "resource:///org/gnome/shell/ui/slider.js"
import { gicon, makeIcon } from "./icons.js"
import type { IconName } from "./viewModel.js"
import { levelToFrac } from "./viewModel.js"

// Popover geometry (px): 400 wide - 2x1 border - 2x16 padding - 32 icon gutter - 12 gap - 72 px volume label.
export const FADER_WIDTH = 250
const THUMB_WIDTH = 12
const THUMB_HEIGHT = 16
const TRACK_HEIGHT = 4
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
  stroke(): void
  setLineWidth(width: number): void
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

// ui/slider.js keeps the drag, scroll and keyboard handling; only the painting is replaced so the thumb is the
// rounded 12x16 handle of the Doop Fader instead of the round Shell one. Colours come from the stylesheet.
const FaderSlider = GObject.registerClass(
  class FaderSlider extends Slider {
    private pressed = false

    constructor() {
      super(0)
      this.set_style_class_name("sid-mixer-slider")
      this.track_hover = true
      this.connect("notify::hover", () => this.queue_repaint())
      this.connect("key-focus-in", () => this.queue_repaint())
      this.connect("key-focus-out", () => this.queue_repaint())
      this.connect("drag-begin", () => {
        this.pressed = true
        this.queue_repaint()
      })
      this.connect("drag-end", () => {
        this.pressed = false
        this.queue_repaint()
      })
    }

    vfunc_repaint(): void {
      const cr = this.get_context() as unknown as Cairo
      const node = this.get_theme_node()
      const [width, height] = this.get_surface_size()
      const colour = (name: string): unknown => node.lookup_color(name, false)[1]
      const half = THUMB_WIDTH / 2
      const centre = half + (width - THUMB_WIDTH) * this.value
      const trackY = (height - TRACK_HEIGHT) / 2

      cr.setSourceColor(colour("-sid-track"))
      roundedRect(cr, 0, trackY, width, TRACK_HEIGHT, TRACK_HEIGHT / 2)
      cr.fill()
      cr.setSourceColor(colour("-sid-fill"))
      roundedRect(cr, 0, trackY, centre, TRACK_HEIGHT, TRACK_HEIGHT / 2)
      cr.fill()

      const thumbX = centre - half
      const thumbY = (height - THUMB_HEIGHT) / 2
      const ring = this.has_key_focus() ? "-sid-ring-focus" : this.hover || this.pressed ? "-sid-ring-hover" : null
      if (ring) {
        cr.setSourceColor(colour(ring))
        roundedRect(cr, thumbX - 2, thumbY - 2, THUMB_WIDTH + 4, THUMB_HEIGHT + 4, 8)
        cr.fill()
      }
      cr.setSourceColor(this.pressed ? colour("-sid-thumb-active") : node.get_foreground_color())
      roundedRect(cr, thumbX, thumbY, THUMB_WIDTH, THUMB_HEIGHT, 6)
      cr.fill()
      cr.setSourceColor(colour("-sid-notch"))
      cr.rectangle(centre - 1, thumbY + 4, 2, THUMB_HEIGHT - 8)
      cr.fill()
      cr.$dispose()
    }
  }
)

export const makeFader = (): Slider => handCursor(new FaderSlider())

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

export const setDisabled = (button: St.Button, disabled: boolean): void => {
  button.reactive = !disabled
  button.can_focus = !disabled
  if (disabled) {
    button.add_style_pseudo_class("disabled")
  } else {
    button.remove_style_pseudo_class("disabled")
  }
}
