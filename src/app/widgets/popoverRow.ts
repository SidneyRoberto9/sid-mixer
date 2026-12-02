import Gtk from "gi://Gtk?version=4.0"
import Pango from "gi://Pango"
import type { StateBus } from "../../core/types.js"
import { WhismurButton } from "../dialogs/shell.js"
import { icon, setIcon } from "../icons.js"
import { busDetail, busIcon, errorMessage } from "../util.js"
import { Fader } from "./fader.js"
import { IconButton } from "./iconButton.js"
import { InlineError } from "./inlineError.js"
import type { TooltipService } from "./tooltip.js"
import { hbox, setClass, vbox, wrapped } from "./ui.js"

// Longest bus label shown before it is cut: the "principal" badge sits right after it, so it cannot be hexpand.
const TITLE_CHARS = 34

// The sidebar is 400 px: past this the "Usar <mic> no <app>" label is cut instead of widening it.
const MOVE_LABEL_CHARS = 32

export type BusRowHandlers = {
  setVolume: (targetId: string, percent: number) => void
  setMute: (targetId: string, muted: boolean) => void
  openMenu: (anchor: Gtk.Widget, bus: StateBus) => void
  moveAppInput: (appSourceId: string, sourcePwName: string) => Promise<void>
  tooltip: TooltipService
}

// PopoverRow from Doop as used in the window sidebar: icon, name + detail, menu, horizontal fader with meter.
export class BusRow {
  readonly root = vbox(["whismur-bus-row"], 8)
  // Reorder drag handle: the icon and the two text lines.
  readonly handle = hbox(["bus-grab"], 12)
  private bus: StateBus
  private readonly glyph = icon("headphones")
  private readonly title = new Gtk.Label({
    xalign: 0,
    ellipsize: Pango.EllipsizeMode.END,
    max_width_chars: TITLE_CHARS,
    css_classes: ["bus-name"],
  })
  private readonly badge = new Gtk.Label({
    label: "principal",
    css_classes: ["whismur-badge"],
    valign: Gtk.Align.CENTER,
    visible: false,
  })
  private readonly detail = wrapped("", ["bus-detail"], 0, 34)
  private readonly fader: Fader
  private readonly mute: IconButton
  private readonly more: IconButton
  private readonly notice = vbox([], 0)
  private warning: InlineError | null = null
  private moveApp: WhismurButton | null = null
  private failure: InlineError | null = null

  constructor(
    bus: StateBus,
    private readonly handlers: BusRowHandlers
  ) {
    this.bus = bus
    this.fader = new Fader({
      orientation: "horizontal",
      label: `Volume de ${bus.label}`,
      onChange: (percent) => handlers.setVolume(this.bus.id, percent),
    })
    this.mute = new IconButton("mute", "Reativar o som", () => handlers.setMute(this.bus.id, false))
    this.mute.setTone("mute")
    this.more = new IconButton("more", "Mais opções", () => handlers.openMenu(this.more.root, this.bus))

    const text = vbox(["bus-text"], 0)
    text.set_hexpand(true)
    const heading = hbox(["bus-heading"], 8)
    heading.append(this.title)
    heading.append(this.badge)
    text.append(heading)
    text.append(this.detail)
    this.glyph.set_halign(Gtk.Align.START)
    this.glyph.set_valign(Gtk.Align.CENTER)
    const glyphCell = new Gtk.Box({ valign: Gtk.Align.CENTER })
    glyphCell.set_size_request(20, -1)
    glyphCell.append(this.glyph)
    text.set_valign(Gtk.Align.CENTER)
    this.handle.append(glyphCell)
    this.handle.append(text)
    this.handle.set_hexpand(true)
    const actions = hbox(["bus-actions"], 0)
    actions.append(this.mute.root)
    actions.append(this.more.root)
    const top = hbox(["bus-top"], 12)
    top.append(this.handle)
    top.append(actions)
    const body = hbox(["bus-body"], 0)
    body.set_margin_start(32)
    this.fader.root.set_hexpand(true)
    body.append(this.fader.root)
    this.notice.set_margin_start(32)
    this.notice.set_visible(false)

    this.root.append(top)
    this.root.append(body)
    this.root.append(this.notice)
    handlers.tooltip.attach(
      this.title,
      () => `${this.bus.label} · ${this.bus.device?.pwName ?? `whismur.${this.bus.id}`}`
    )
    handlers.tooltip.attach(this.detail, () => busDetail(this.bus))
  }

  update(bus: StateBus): void {
    this.bus = bus
    setIcon(this.glyph, busIcon(bus))
    this.title.set_label(bus.label)
    this.badge.set_visible(bus.isDefaultMic)
    this.detail.set_label(busDetail(bus))
    this.fader.setVolume(bus.volume)
    this.fader.setDisabled(!bus.connected)
    this.mute.root.set_visible(bus.muted)
    setClass(this.root, "muted", bus.muted)
    setClass(this.root, "disconnected", !bus.connected)
    this.syncWarning()
  }

  setLevels(levels: [number, number] | undefined): void {
    if (levels) {
      this.fader.setLevels(levels[0], levels[1])
    } else {
      this.fader.meter.reset()
    }
  }

  get menuAnchor(): Gtk.Widget {
    return this.more.root
  }

  showError(message: string | null): void {
    if (this.failure) {
      this.notice.remove(this.failure.root)
      this.failure = null
    }
    if (message) {
      this.failure = new InlineError(message, "error", 34)
      this.notice.append(this.failure.root)
    }
    this.notice.set_visible(this.failure !== null || this.warning !== null)
  }

  private syncWarning(): void {
    const warning = this.bus.warning
    if (!warning) {
      if (this.warning) {
        this.notice.remove(this.warning.root)
        this.warning = null
        this.moveApp = null
      }
      this.notice.set_visible(this.failure !== null)

      return
    }

    const device = this.bus.device?.name ?? "fone"
    const text = `O ${warning.byApp} está usando o mic do ${device}, então ele caiu para o modo chamada e o som piorou.`
    if (!this.warning) {
      this.warning = new InlineError(text, "warn", 34)
      this.moveApp = new WhismurButton("", "secondary", () => this.moveCapture())
      this.moveApp.limitWidth(MOVE_LABEL_CHARS)
      this.warning.addAction(this.moveApp.root)
      this.notice.append(this.warning.root)
    } else {
      this.warning.setText(text)
    }
    this.moveApp?.root.set_visible(warning.appSourceId !== null && warning.suggestedMicPwName !== null)
    this.moveApp?.setLabel(`Usar ${warning.suggestedMicName ?? "outro mic"} no ${warning.byApp}`)
    this.notice.set_visible(true)
  }

  // Moves the app's recording to the suggested microphone; the warning goes away with the next state.
  private moveCapture(): void {
    const warning = this.bus.warning
    if (warning?.appSourceId == null || warning.suggestedMicPwName === null) {
      return
    }

    this.moveApp?.setLoading(true)
    this.handlers
      .moveAppInput(warning.appSourceId, warning.suggestedMicPwName)
      .catch((error: unknown) => this.showError(errorMessage(error)))
      .finally(() => this.moveApp?.setLoading(false))
  }
}
