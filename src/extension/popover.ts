import Clutter from "gi://Clutter"
import GLib from "gi://GLib"
import Pango from "gi://Pango"
import St from "gi://St"
import type { Levels, State } from "../core/types.js"
import type { MixerClient } from "./client.js"
import { makeIcon, TONES } from "./icons.js"
import {
  buildPopoverModel,
  dbToPos,
  formatDb,
  formatStats,
  type PopoverModel,
  posToDb,
  type RowModel,
} from "./viewModel.js"
import {
  actionButton,
  FADER_WIDTH,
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
const SEND_INTERVAL_MS = 40
const HOLD_MS = 500
const ROUTES_PER_LINE = 6
const RETRY_SECONDS = 5
const MUTED_FADER_OPACITY = 102
const DISCONNECTED_FADER_OPACITY = 77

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

type RowDeps = {
  client: MixerClient
  onDrag: (dragging: boolean) => void
}

// One PopoverRow of the Doop design: icon, name + detail, mute, horizontal fader with meter, route toggles.
class PopoverRow {
  readonly actor = new St.BoxLayout({ vertical: true, style_class: "sid-mixer-row" })
  readonly targetId: string
  private model: RowModel
  private icon: St.Icon
  private nameLabel = label("sid-mixer-row-name")
  private detailLabel = label("sid-mixer-row-detail")
  private captionLabel = label("sid-mixer-row-caption")
  private captionBox: St.BoxLayout
  private muteButton: St.Button
  private slider = makeFader()
  private dbLabel = label("sid-mixer-db")
  private meter = new LevelMeter()
  private faderRow = new St.BoxLayout({ style_class: "sid-mixer-fader-row" })
  private toggles = new Map<string, St.Button>()
  private syncing = false
  private heldUntil = 0
  private pendingDb: number | null | undefined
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
    texts.add_child(lineBox(this.nameLabel, NAME_LINE))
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
    const dbBin = new St.Bin({ y_align: Clutter.ActorAlign.START })
    dbBin.set_size(72, 20)
    this.dbLabel.set({ x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER, x_expand: true })
    dbBin.set_child(this.dbLabel)
    this.faderRow.add_child(column)
    this.faderRow.add_child(dbBin)
    this.actor.add_child(this.faderRow)

    this.buildToggles()
    this.captionBox = lineBox(this.captionLabel, DETAIL_LINE, "sid-mixer-row-caption-box")
    this.captionBox.visible = false
    this.actor.add_child(this.captionBox)

    this.slider.connect("notify::value", () => this.onSlider())
    this.slider.connect("drag-begin", () => deps.onDrag(true))
    this.slider.connect("drag-end", () => {
      this.flush()
      deps.onDrag(false)
    })
    this.actor.connect("destroy", () => this.clearSend())
    this.update(model)
  }

  update(model: RowModel): void {
    this.model = model
    this.nameLabel.text = model.title
    this.detailLabel.text = model.detail
    this.captionLabel.text = model.caption ?? ""
    this.captionBox.visible = model.caption !== null
    if (model.connected) {
      this.actor.remove_style_pseudo_class("disconnected")
    } else {
      this.actor.add_style_pseudo_class("disconnected")
    }

    this.muteButton.visible = model.controls
    this.faderRow.visible = model.controls
    this.faderRow.opacity = !model.connected ? DISCONNECTED_FADER_OPACITY : model.muted ? MUTED_FADER_OPACITY : 255
    this.faderRow.reactive = model.connected
    this.slider.reactive = model.connected
    this.slider.can_focus = model.connected
    this.muteButton.checked = model.muted
    setDisabled(this.muteButton, !model.connected)
    const glyph = model.micMute ? (model.muted ? "micoff" : "mic") : model.muted ? "mute" : "volume"
    setButtonIcon(this.muteButton, glyph, !model.connected ? "faint" : model.muted ? "onAccent" : "dim")

    if (this.sendId === 0 && GLib.get_monotonic_time() / 1000 >= this.heldUntil) {
      this.syncing = true
      this.slider.value = dbToPos(model.volumeDb)
      this.syncing = false
      this.dbLabel.text = `${formatDb(model.volumeDb)} dB`
    }
    for (const toggle of model.toggles) {
      const button = this.toggles.get(toggle.busId)
      if (button) {
        button.checked = toggle.state === "on"
        setDisabled(button, toggle.state === "disabled")
      }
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

    const db = posToDb(this.slider.value)
    this.dbLabel.text = `${formatDb(db)} dB`
    this.pendingDb = db
    this.heldUntil = GLib.get_monotonic_time() / 1000 + HOLD_MS
    if (this.sendId === 0) {
      this.sendId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SEND_INTERVAL_MS, () => {
        this.sendId = 0
        this.flush()
        return GLib.SOURCE_REMOVE
      })
    }
  }

  private flush(): void {
    this.clearSend()
    if (this.pendingDb !== undefined) {
      this.deps.client.setVolume(this.targetId, this.pendingDb)
      this.pendingDb = undefined
    }
  }

  private clearSend(): void {
    if (this.sendId !== 0) {
      GLib.source_remove(this.sendId)
      this.sendId = 0
    }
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
      releaseCursor()
      this.stopRetry()
      this.setLevels({})
      this.launchHint = false
      this.signature = ""
    }
  }

  // The launcher of the mixer window is not installed: say how to get it, in the place the rows were.
  showLaunchHint(): void {
    this.launchHint = true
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
    if (this.dragging > 0 || this.state === undefined || this.launchHint) {
      return
    }

    this.dirty = false
    const state = this.state
    if (state === null || !state.pipewire.connected) {
      this.renderDown(state)
      return
    }

    this.stopRetry()
    const model = buildPopoverModel(state)
    this.header.text = model.header
    this.stats = formatStats(model.stats)
    const signature = JSON.stringify([
      model.mode,
      model.sections.map((s) => [
        s.label,
        s.rows.map((r) => [r.key, r.targetId, r.icon, r.toggles.map((t) => t.busId), r.caption !== null]),
      ]),
    ])
    if (signature !== this.signature) {
      this.signature = signature
      this.rebuild(model)
    }
    for (const row of model.sections.flatMap((section) => section.rows)) {
      this.rows.get(row.key)?.update(row)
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
      onDrag: (dragging: boolean) => this.onDrag(dragging),
    }
    for (const section of model.sections) {
      if (section.label) {
        this.body.add_child(label("sid-mixer-section", section.label))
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
