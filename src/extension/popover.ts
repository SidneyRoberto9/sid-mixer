import Clutter from "gi://Clutter"
import GLib from "gi://GLib"
import Pango from "gi://Pango"
import St from "gi://St"
import type { Levels, State } from "../core/types.js"
import type { MixerClient } from "./client.js"
import { emptyState } from "./emptyState.js"
import { TONES } from "./icons.js"
import { MicSelectorRow } from "./micSelector.js"
import { type HeldVolume, monotonicMs, PopoverRow } from "./popoverRow.js"
import { buildPopoverModel, formatStats, type PopoverModel } from "./viewModel.js"
import { actionButton, label, setDisabled } from "./widgets.js"

const ERROR_SECONDS = 5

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
  private selector: MicSelectorRow | null = null
  private stats = ""
  private error = ""
  private errorId = 0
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
    this.clearError()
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
      this.clearError()
      this.setLevels({})
      this.launchHint = false
      this.selectorOpen = false
      this.selector?.collapse()
    }
  }

  // The launcher of the mixer window is not installed: say how to get it, in the place the rows were.
  showLaunchHint(): void {
    this.launchHint = true
    this.finishDrags()
    this.signature = "hint:launch"
    this.clearBody()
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

  // A failed action: a short caption in the footer until the next state or a few seconds, whichever comes first.
  showError(message: string): void {
    if (!this.visible) {
      return
    }

    this.clearError()
    this.error = message
    this.errorId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, ERROR_SECONDS, () => {
      this.errorId = 0
      this.clearError()
      return GLib.SOURCE_REMOVE
    })
    this.updateFooter()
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

    this.clearError()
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

  private clearBody(): void {
    this.body.destroy_all_children()
    this.rows.clear()
    this.rowActors = []
    this.selector = null
  }

  private rebuild(model: PopoverModel): void {
    this.clearBody()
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
        this.selector = new MicSelectorRow(section.selector, {
          open: this.selectorOpen,
          onToggle: (open) => {
            this.selectorOpen = open
          },
          pick: (id) => this.deps.client.setDefaultMic(id),
        })
        this.body.add_child(this.selector.actor)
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
      this.clearBody()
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
    this.stats = daemonUp ? "PipeWire desconectado" : "sid-mixerd parado"
    this.updateFooter()
  }

  private clearError(): void {
    if (this.errorId !== 0) {
      GLib.source_remove(this.errorId)
      this.errorId = 0
    }
    if (this.error) {
      this.error = ""
      this.updateFooter()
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
    if (this.error) {
      this.footerText.text = this.error
      this.footerText.add_style_class_name("sid-mixer-footer-error")
      return
    }

    this.footerText.remove_style_class_name("sid-mixer-footer-error")
    const adjustment = this.scroll.vadjustment
    const bottom = adjustment.value + adjustment.page_size
    const hidden =
      adjustment.upper > adjustment.page_size + 1
        ? this.rowActors.filter((row) => row.get_allocation_box().y2 > bottom + 1).length
        : 0
    this.footerText.text = hidden > 0 ? `role para ver mais ${hidden}` : this.stats
  }
}
