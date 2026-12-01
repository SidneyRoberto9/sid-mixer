import Atk from "gi://Atk"
import Clutter from "gi://Clutter"
import GLib from "gi://GLib"
import Pango from "gi://Pango"
import St from "gi://St"
import type { MixerClient } from "./client.js"
import { formatPercent, percentToPosition, positionToPercent } from "./format.js"
import { makeIcon } from "./icons.js"
import { type RowModel, VOLUME_HOLD_MS, volumeSendDelay } from "./viewModel.js"
import {
  FADER_WIDTH,
  iconButton,
  LevelMeter,
  label,
  makeFader,
  routeToggle,
  setButtonIcon,
  setDisabled,
} from "./widgets.js"

const NAME_LINE = 17
const DETAIL_LINE = 15
const ROUTES_PER_LINE = 6
const MUTED_FADER_OPACITY = 102
const DISCONNECTED_FADER_OPACITY = 77

// St has no line-height, and JetBrains Mono's line box (1.32) is taller than the 14/15 px lines of the Doop frames.
// A fixed-height St.Bin with the label centred in it gives the same vertical rhythm without clipping descenders.
const lineBox = (item: St.Label, height: number, styleClass = ""): St.BoxLayout => {
  item.set({ x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.CENTER, translation_y: -1 })
  const box = new St.BoxLayout({ x_expand: true, style_class: styleClass })
  box.set_height(height)
  box.add_child(item)

  return box
}

// Setting the same name again would still notify assistive technology, and rows update on every state.
const setName = (widget: St.Widget, name: string): void => {
  if (widget.accessible_name !== name) {
    widget.accessible_name = name
  }
}

export const monotonicMs = (): number => GLib.get_monotonic_time() / 1000

export type HeldVolume = { percent: number; until: number }

type RowDeps = {
  client: MixerClient
  heldVolumes: Map<string, HeldVolume>
  onDrag: (dragging: boolean) => void
}

// One PopoverRow of the Doop design: icon, name + detail, mute, horizontal fader with meter, route toggles.
export class PopoverRow {
  readonly actor = new St.BoxLayout({ vertical: true, style_class: "sid-mixer-row" })
  readonly targetId: string
  private model: RowModel
  private icon: St.Icon
  private nameLabel = label("sid-mixer-row-name")
  private badge = label("sid-mixer-badge", "principal")
  private detailLabel = label("sid-mixer-row-detail")
  private captionLabel = label("sid-mixer-row-caption")
  private captionBox: St.BoxLayout
  private muteButton: St.Button
  private slider = makeFader()
  private volumeLabel = label("sid-mixer-volume")
  private meter = new LevelMeter()
  private faderRow = new St.BoxLayout({ style_class: "sid-mixer-fader-row" })
  private toggles = new Map<string, St.Button>()
  private syncing = false
  private dragging = false
  private lastSentAt = -Infinity
  private sendId = 0

  constructor(
    model: RowModel,
    private deps: RowDeps
  ) {
    this.model = model
    this.targetId = model.targetId
    this.icon = makeIcon(model.icon, "dim")
    this.muteButton = iconButton("volume", "dim", "Mudo")
    this.muteButton.set_size(32, 32)
    this.muteButton.accessible_role = Atk.Role.TOGGLE_BUTTON
    this.muteButton.connect("clicked", () => deps.client.setMute(this.targetId, !this.model.muted))

    const iconBin = new St.Bin({
      style_class: "sid-mixer-row-icon",
      child: this.icon,
      y_align: Clutter.ActorAlign.CENTER,
    })
    iconBin.set_width(20)
    const texts = new St.BoxLayout({ vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER })
    // The "principal" badge sits right after the name, so the name does not expand.
    this.nameLabel.set({ y_align: Clutter.ActorAlign.CENTER, translation_y: -1 })
    this.badge.set({ y_align: Clutter.ActorAlign.CENTER })
    const title = new St.BoxLayout({ x_expand: true })
    title.set_height(NAME_LINE)
    title.add_child(this.nameLabel)
    title.add_child(this.badge)
    texts.add_child(title)
    texts.add_child(lineBox(this.detailLabel, DETAIL_LINE))
    const head = new St.BoxLayout({ style_class: "sid-mixer-row-head" })
    head.add_child(iconBin)
    head.add_child(texts)
    head.add_child(this.muteButton)
    this.actor.add_child(head)

    const column = new St.BoxLayout({ vertical: true, style_class: "sid-mixer-fader-column" })
    column.set_width(FADER_WIDTH)
    this.slider.set_height(20)
    column.add_child(this.slider)
    column.add_child(this.meter.actor)
    const volumeBin = new St.Bin({ y_align: Clutter.ActorAlign.START })
    volumeBin.set_size(72, 20)
    this.volumeLabel.set({ x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER, x_expand: true })
    const figures = new Pango.AttrList()
    figures.insert(Pango.attr_font_features_new("tnum"))
    this.volumeLabel.clutter_text.set_attributes(figures)
    volumeBin.set_child(this.volumeLabel)
    this.faderRow.add_child(column)
    this.faderRow.add_child(volumeBin)
    this.actor.add_child(this.faderRow)

    this.buildToggles()
    this.captionBox = lineBox(this.captionLabel, DETAIL_LINE, "sid-mixer-row-caption-box")
    this.captionBox.visible = false
    this.actor.add_child(this.captionBox)

    this.slider.connect("notify::value", () => this.onSlider())
    this.slider.connect("drag-begin", () => {
      this.dragging = true
      deps.onDrag(true)
    })
    this.slider.connect("drag-end", () => {
      this.dragging = false
      this.clearSend()
      this.sendVolume(positionToPercent(this.slider.value), monotonicMs())
      this.update(this.model)
      deps.onDrag(false)
    })
    this.actor.connect("destroy", () => this.clearSend())
    this.update(model)
  }

  update(model: RowModel): void {
    this.model = model
    this.nameLabel.text = model.title
    setName(this.muteButton, `Mudo: ${model.title}`)
    setName(this.slider, `Volume de ${model.title}`)
    this.badge.visible = model.principal
    this.detailLabel.text = model.detail
    this.captionLabel.text = model.caption ?? ""
    this.captionBox.visible = model.caption !== null
    if (model.connected) {
      this.actor.remove_style_pseudo_class("disconnected")
    } else {
      this.actor.add_style_pseudo_class("disconnected")
    }

    this.muteButton.visible = model.controls
    this.faderRow.visible = model.controls || this.dragging
    this.faderRow.opacity = !model.connected ? DISCONNECTED_FADER_OPACITY : model.muted ? MUTED_FADER_OPACITY : 255
    this.faderRow.reactive = model.connected
    setDisabled(this.slider, !model.connected && !this.dragging)
    this.muteButton.checked = model.muted
    setDisabled(this.muteButton, !model.connected)
    const glyph = model.micMute ? (model.muted ? "micoff" : "mic") : model.muted ? "mute" : "volume"
    setButtonIcon(this.muteButton, glyph, !model.connected ? "faint" : model.muted ? "onAccent" : "dim")

    if (!this.dragging) {
      const held = this.deps.heldVolumes.get(this.targetId)
      const percent = held && monotonicMs() < held.until ? held.percent : model.volume
      this.syncing = true
      this.slider.value = percentToPosition(percent)
      this.syncing = false
      this.volumeLabel.text = formatPercent(percent)
    }
    for (const toggle of model.toggles) {
      const button = this.toggles.get(toggle.busId)
      if (button) {
        setName(button, `${model.title} para ${toggle.busId}`)
        button.checked = toggle.state === "on"
        setDisabled(button, toggle.state === "disabled")
      }
    }
  }

  finishDrag(): void {
    if (this.dragging) {
      this.slider.finishDrag()
    }
  }

  setLevels(levels: [number, number] | null): void {
    this.meter.setLevels(this.model.connected ? levels : null)
  }

  private buildToggles(): void {
    if (this.model.toggles.length === 0) {
      return
    }

    const lines = new St.BoxLayout({ vertical: true, style_class: "sid-mixer-routes" })
    let line: St.BoxLayout | null = null
    this.model.toggles.forEach((toggle, index) => {
      if (index % ROUTES_PER_LINE === 0) {
        line = new St.BoxLayout({ style_class: "sid-mixer-routes-line" })
        lines.add_child(line)
      }

      const button = routeToggle(toggle.busId)
      button.set_size(52, 32)
      button.connect("clicked", () => {
        const current = this.model.toggles.find((t) => t.busId === toggle.busId)
        this.deps.client.setRoute(this.targetId, toggle.busId, current?.state !== "on")
      })
      this.toggles.set(toggle.busId, button)
      line?.add_child(button)
    })
    this.actor.add_child(lines)
  }

  private onSlider(): void {
    if (this.syncing) {
      return
    }

    const percent = positionToPercent(this.slider.value)
    this.volumeLabel.text = formatPercent(percent)
    const now = monotonicMs()
    if (!this.dragging) {
      this.sendVolume(percent, now)
      return
    }

    if (this.sendId === 0) {
      const delay = volumeSendDelay(now, this.lastSentAt)
      if (delay === 0) {
        this.sendVolume(percent, now)
      } else {
        this.sendId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
          this.sendId = 0
          this.sendVolume(positionToPercent(this.slider.value), monotonicMs())
          return GLib.SOURCE_REMOVE
        })
      }
    }
  }

  private sendVolume(percent: number, now: number): void {
    if (!this.model.connected || !this.model.controls) {
      return
    }
    if (!this.dragging) {
      this.deps.heldVolumes.set(this.targetId, { percent, until: now + VOLUME_HOLD_MS })
    }
    this.lastSentAt = now
    this.deps.client.setVolume(this.targetId, percent)
  }

  private clearSend(): void {
    if (this.sendId !== 0) {
      GLib.source_remove(this.sendId)
      this.sendId = 0
    }
  }
}
