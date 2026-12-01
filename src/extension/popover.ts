import Clutter from "gi://Clutter"
import GLib from "gi://GLib"
import Pango from "gi://Pango"
import St from "gi://St"
import type { Levels, State } from "../core/types.js"
import type { MixerClient } from "./client.js"
import { formatPercent, percentToPosition, positionToPercent } from "./format.js"
import { makeIcon, TONES } from "./icons.js"
import {
  buildPopoverModel,
  formatStats,
  type MicOption,
  type MicSelector,
  type PopoverModel,
  type RowModel,
  VOLUME_HOLD_MS,
  volumeSendDelay,
} from "./viewModel.js"
import {
  actionButton,
  FADER_WIDTH,
  handCursor,
  iconButton,
  LevelMeter,
  makeFader,
  releaseCursor,
  routeToggle,
  setButtonIcon,
  setDisabled,
} from "./widgets.js"

const NAME_LINE = 17
const DETAIL_LINE = 15
const ROUTES_PER_LINE = 6
const RETRY_SECONDS = 5
const MUTED_FADER_OPACITY = 102
const DISCONNECTED_FADER_OPACITY = 77

// The icon column of the rows is 20 px + 12 px gap: the selector's text starts on the same line as theirs.
const SELECT_ICON_GUTTER = 32

const label = (styleClass: string, text = ""): St.Label => new St.Label({ style_class: styleClass, text })

// St has no line-height, and JetBrains Mono's line box (1.32) is taller than the 14/15 px lines of the Doop frames.
// A fixed-height St.Bin with the label centred in it gives the same vertical rhythm without clipping descenders.
const lineBox = (item: St.Label, height: number, styleClass = ""): St.BoxLayout => {
  item.set({ x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.CENTER, translation_y: -1 })
  const box = new St.BoxLayout({ x_expand: true, style_class: styleClass })
  box.set_height(height)
  box.add_child(item)

  return box
}

const monotonicMs = (): number => GLib.get_monotonic_time() / 1000

type HeldVolume = { percent: number; until: number }

type RowDeps = {
  client: MixerClient
  heldVolumes: Map<string, HeldVolume>
  onDrag: (dragging: boolean) => void
}

// One PopoverRow of the Doop design: icon, name + detail, mute, horizontal fader with meter, route toggles.
class PopoverRow {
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

type SelectorDeps = { open: boolean; onToggle: (open: boolean) => void; pick: (id: string) => void }

const optionButton = (option: MicOption, pick: () => void): St.Button => {
  const tone = option.disabled ? "faint" : "dim"
  const name = label("sid-mixer-option-name", option.label)
  name.set({ x_expand: true, y_align: Clutter.ActorAlign.CENTER })
  const row = new St.BoxLayout({ style_class: "sid-mixer-option-row", x_expand: true })
  row.add_child(makeIcon(option.icon, tone))
  row.add_child(name)
  if (option.detail) {
    const detail = label("sid-mixer-option-detail", option.detail)
    detail.set({ y_align: Clutter.ActorAlign.CENTER })
    row.add_child(detail)
  }
  if (option.checked) {
    row.add_child(makeIcon("check", "accent"))
  }
  const button = handCursor(
    new St.Button({
      style_class: "sid-mixer-option",
      child: row,
      can_focus: true,
      reactive: true,
      track_hover: true,
      x_expand: true,
      accessible_name: option.detail ? `${option.label}, ${option.detail}` : option.label,
    })
  )
  setDisabled(button, option.disabled)
  button.connect("clicked", pick)

  return button
}

// SelectRow of the Doop design: "Microfone principal · <current>" and the list it opens inline, mics first, then buses.
class MicSelectorRow {
  readonly actor = new St.BoxLayout({ vertical: true, style_class: "sid-mixer-selector" })

  constructor(model: MicSelector, deps: SelectorDeps) {
    let open = deps.open
    const list = new St.BoxLayout({ vertical: true, style_class: "sid-mixer-select-list", visible: open })
    const chevron = new St.Bin({
      y_align: Clutter.ActorAlign.CENTER,
      child: makeIcon(open ? "chevronup" : "chevron", "dim", 14),
    })
    const iconBin = new St.Bin({
      child: makeIcon("mic", "dim"),
      x_align: Clutter.ActorAlign.START,
      y_align: Clutter.ActorAlign.CENTER,
    })
    iconBin.set_width(SELECT_ICON_GUTTER)
    const value = label("sid-mixer-select-value", model.current)
    value.set({ x_expand: true, y_align: Clutter.ActorAlign.CENTER })
    const caption = label("sid-mixer-select-label", `${model.title} ·`)
    caption.set({ y_align: Clutter.ActorAlign.CENTER })
    const row = new St.BoxLayout({ style_class: "sid-mixer-select-row", x_expand: true })
    row.add_child(iconBin)
    row.add_child(caption)
    row.add_child(value)
    row.add_child(chevron)
    const button = handCursor(
      new St.Button({
        style_class: "sid-mixer-select",
        child: row,
        can_focus: true,
        reactive: true,
        track_hover: true,
        x_expand: true,
        accessible_name: `${model.title}: ${model.current}`,
      })
    )
    button.connect("clicked", () => {
      open = !open
      list.visible = open
      chevron.set_child(makeIcon(open ? "chevronup" : "chevron", "dim", 14))
      deps.onToggle(open)
    })

    let group = ""
    for (const option of model.options) {
      if (option.group !== group) {
        group = option.group
        list.add_child(label("sid-mixer-select-group", group))
      }
      list.add_child(
        optionButton(option, () => {
          open = false
          list.visible = false
          deps.onToggle(false)
          deps.pick(option.id)
        })
      )
    }
    this.actor.add_child(button)
    this.actor.add_child(list)
  }
}

type EmptyOptions = {
  icon: "alert"
  title: string
  text: string
  action: St.Button
}

const emptyState = ({ icon, title, text, action }: EmptyOptions): St.BoxLayout => {
  const box = new St.BoxLayout({ vertical: true, style_class: "sid-mixer-empty" })
  const iconBox = new St.Bin({
    style_class: "sid-mixer-empty-icon",
    child: makeIcon(icon, "danger"),
    x_align: Clutter.ActorAlign.CENTER,
  })
  iconBox.set_size(40, 40)
  const body = label("sid-mixer-empty-text", text)
  body.clutter_text.set({ line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE })
  const actionBox = new St.BoxLayout({ style_class: "sid-mixer-empty-action", x_align: Clutter.ActorAlign.CENTER })
  actionBox.add_child(action)
  box.add_child(iconBox)
  box.add_child(label("sid-mixer-empty-title", title))
  box.add_child(body)
  box.add_child(actionBox)

  return box
}

const hintBox = (): St.Label => {
  const hint = label("sid-mixer-hint")
  hint.clutter_text.set({ line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE })
  hint.clutter_text.set_markup(
    `Ainda não há nada fixado aqui. No mixer, use o menu ··· de uma faixa ou barramento e escolha <span foreground="${TONES.ink}">Fixar no painel</span>.`
  )

  return hint
}

const clockOf = (iso: string | null): string => {
  const time = iso ? GLib.DateTime.new_from_iso8601(iso, null) : null

  return time ? (time.to_local()?.format("%H:%M") ?? "") : ""
}

type Deps = { client: MixerClient; openMixer: () => void }

export class Popover {
  readonly actor = new St.BoxLayout({ vertical: true, style_class: "sid-mixer-popover" })
  private header = label("sid-mixer-header", "sid-mixer")
  private scroll = new St.ScrollView({
    style_class: "sid-mixer-scroll",
    hscrollbar_policy: St.PolicyType.NEVER,
    vscrollbar_policy: St.PolicyType.AUTOMATIC,
    overlay_scrollbars: true,
  })
  private body = new St.BoxLayout({ vertical: true })
  private footerText = label("sid-mixer-footer-text")
  private openButton = actionButton("Abrir mixer", "primary")
  private state: State | null | undefined
  private dirty = true
  private visible = false
  private dragging = 0
  private launchHint = false
  private signature = ""
  private rows = new Map<string, PopoverRow>()
  private heldVolumes = new Map<string, HeldVolume>()
  private selectorOpen = false
  private rowActors: Clutter.Actor[] = []
  private stats = ""
  private retryId = 0
  private retryLeft = RETRY_SECONDS
  private scrollIds: number[] = []

  constructor(private deps: Deps) {
    this.scroll.add_child(this.body)
    const footer = new St.BoxLayout({ style_class: "sid-mixer-footer" })
    this.footerText.set({ x_expand: true, y_align: Clutter.ActorAlign.CENTER })
    footer.add_child(this.footerText)
    footer.add_child(this.openButton)
    this.actor.add_child(this.header)
    this.actor.add_child(this.scroll)
    this.actor.add_child(footer)
    this.openButton.connect("clicked", () => deps.openMixer())
    const adjustment = this.scroll.vadjustment
    this.scrollIds = [
      adjustment.connect("notify::value", () => this.updateFooter()),
      adjustment.connect("changed", () => this.updateFooter()),
    ]
  }

  destroy(): void {
    this.visible = false
    this.finishDrags()
    this.heldVolumes.clear()
    releaseCursor()
    this.stopRetry()
    for (const id of this.scrollIds) {
      this.scroll.vadjustment.disconnect(id)
    }
    this.scrollIds = []
    this.rows.clear()
    this.actor.destroy()
  }

  setState(state: State | null): void {
    this.state = state
    this.dirty = true
    if (this.visible) {
      this.render()
    }
  }

  setOpen(open: boolean): void {
    this.visible = open
    if (open) {
      this.render()
    } else {
      this.finishDrags()
      releaseCursor()
      this.stopRetry()
      this.setLevels({})
      this.launchHint = false
      this.selectorOpen = false
      this.signature = ""
    }
  }

  // The launcher of the mixer window is not installed: say how to get it, in the place the rows were.
  showLaunchHint(): void {
    this.launchHint = true
    this.finishDrags()
    this.signature = "hint:launch"
    this.body.destroy_all_children()
    this.rows.clear()
    this.rowActors = []
    const back = actionButton("Voltar", "secondary")
    back.connect("clicked", () => {
      this.launchHint = false
      this.signature = ""
      this.render()
    })
    this.body.add_child(
      emptyState({
        icon: "alert",
        title: "O mixer não está instalado",
        text: "Instale o sid-mixer com ./install.sh",
        action: back,
      })
    )
  }

  setLevels(levels: Levels): void {
    for (const row of this.rows.values()) {
      row.setLevels(levels[row.targetId] ?? null)
    }
  }

  private render(): void {
    if (this.state === undefined || this.launchHint) {
      return
    }

    const state = this.state
    if (state === null || !state.pipewire.connected) {
      if (this.dragging === 0) {
        this.dirty = false
        this.heldVolumes.clear()
        this.renderDown(state)
      }
      return
    }

    const now = monotonicMs()
    for (const [targetId, held] of this.heldVolumes) {
      if (now >= held.until) {
        this.heldVolumes.delete(targetId)
      }
    }

    this.stopRetry()
    const model = buildPopoverModel(state)
    this.header.text = model.header
    this.stats = formatStats(model.stats)
    const signature = JSON.stringify([
      model.mode,
      model.sections.map((s) => [
        s.label,
        s.selector && [s.selector.current, s.selector.options.map((o) => [o.id, o.label, o.checked, o.disabled])],
        s.rows.map((r) => [r.key, r.targetId, r.icon, r.toggles.map((t) => t.busId), r.caption !== null]),
      ]),
    ])
    // Keep the grabbed actor until release, but apply new data to rows that still match.
    this.dirty = signature !== this.signature && this.dragging > 0
    if (signature !== this.signature && !this.dirty) {
      this.signature = signature
      this.rebuild(model)
    }
    for (const row of model.sections.flatMap((section) => section.rows)) {
      const existing = this.rows.get(row.key)
      if (existing?.targetId === row.targetId) {
        existing.update(row)
      }
    }
    setDisabled(this.openButton, false)
    this.updateFooter()
  }

  private rebuild(model: PopoverModel): void {
    this.body.destroy_all_children()
    this.rows.clear()
    this.rowActors = []
    const deps = {
      client: this.deps.client,
      heldVolumes: this.heldVolumes,
      onDrag: (dragging: boolean) => this.onDrag(dragging),
    }
    for (const section of model.sections) {
      if (section.label) {
        this.body.add_child(label("sid-mixer-section", section.label))
      }
      if (section.selector) {
        const selector = new MicSelectorRow(section.selector, {
          open: this.selectorOpen,
          onToggle: (open) => {
            this.selectorOpen = open
          },
          pick: (id) => this.deps.client.setDefaultMic(id),
        })
        this.body.add_child(selector.actor)
      }
      for (const rowModel of section.rows) {
        const row = new PopoverRow(rowModel, deps)
        this.rows.set(rowModel.key, row)
        this.rowActors.push(row.actor)
        this.body.add_child(row.actor)
      }
    }
    if (model.mode === "fallback") {
      this.body.add_child(hintBox())
    }
  }

  private renderDown(state: State | null): void {
    this.header.text = "sid-mixer"
    const daemonUp = state !== null
    const signature = `down:${daemonUp}:${state?.pipewire.disconnectedSince ?? ""}`
    if (signature !== this.signature) {
      this.signature = signature
      this.body.destroy_all_children()
      this.rows.clear()
      this.rowActors = []
      const retry = actionButton("Tentar de novo", "secondary")
      retry.connect("clicked", () => this.deps.client.refresh())
      const since = clockOf(state?.pipewire.disconnectedSince ?? null)
      this.body.add_child(
        emptyState({
          icon: "alert",
          title: daemonUp ? "Sem conexão com o PipeWire" : "O sid-mixer não está rodando",
          text: daemonUp
            ? `O serviço de áudio parou de responder${since ? ` às ${since}` : ""}. As rotas ficam salvas e voltam quando ele reconectar.`
            : "O serviço sid-mixerd não respondeu. As rotas ficam salvas.\nInicie com systemctl --user start sid-mixerd.",
          action: retry,
        })
      )
    }

    setDisabled(this.openButton, true)
    this.startRetry()
  }

  private startRetry(): void {
    if (this.retryId !== 0) {
      return
    }

    this.retryLeft = RETRY_SECONDS
    this.footerText.text = `tentando de novo em ${this.retryLeft}s`
    this.retryId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
      this.retryLeft -= 1
      if (this.retryLeft <= 0) {
        this.retryLeft = RETRY_SECONDS
        this.deps.client.refresh()
      }
      this.footerText.text = `tentando de novo em ${this.retryLeft}s`
      return GLib.SOURCE_CONTINUE
    })
  }

  private stopRetry(): void {
    if (this.retryId !== 0) {
      GLib.source_remove(this.retryId)
      this.retryId = 0
    }
  }

  private finishDrags(): void {
    for (const row of this.rows.values()) {
      row.finishDrag()
    }
  }

  private onDrag(dragging: boolean): void {
    this.dragging += dragging ? 1 : -1
    if (this.dragging === 0 && this.dirty && this.visible) {
      this.render()
    }
  }

  // The footer shows the source count, or how many rows are still below the fold while the body scrolls.
  private updateFooter(): void {
    if (this.retryId !== 0) {
      return
    }

    const adjustment = this.scroll.vadjustment
    const bottom = adjustment.value + adjustment.page_size
    const hidden =
      adjustment.upper > adjustment.page_size + 1
        ? this.rowActors.filter((row) => row.get_allocation_box().y2 > bottom + 1).length
        : 0
    this.footerText.text = hidden > 0 ? `role para ver mais ${hidden}` : this.stats
  }
}
