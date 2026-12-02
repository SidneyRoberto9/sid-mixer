import Gtk from "gi://Gtk?version=4.0"
import type { StateBus, StateSource } from "../../core/types.js"
import { icon, setIcon } from "../icons.js"
import { sourceIcon, sourceTag } from "../util.js"
import { Fader } from "./fader.js"
import { IconButton } from "./iconButton.js"
import { InlineError } from "./inlineError.js"
import { RouteToggle } from "./routeToggle.js"
import type { TooltipService } from "./tooltip.js"
import { accessibleLabel, accessiblePressed, clipped, hbox, setClass, spacer, vbox, wrapped } from "./ui.js"

export type StripHandlers = {
  setRoute: (sourceId: string, busId: string, on: boolean) => Promise<void>
  setVolume: (targetId: string, percent: number) => void
  setMute: (targetId: string, muted: boolean) => void
  openMenu: (anchor: Gtk.Widget, source: StateSource) => void
  select: (sourceId: string) => void
  tooltip: TooltipService
}

// The name block is two lines tall whatever the name (32 px: two lines of JetBrains Mono at 13 px): a 1-line name leaves
// the second line empty, so the detail, fader, volume and routes line up across strips. The scrolled window never has anything to
// scroll (EXTERNAL, not NEVER: NEVER makes it follow its child); it only pins the height, which a plain label cannot do (GTK sizes it to the lines it has).
const NAME_BLOCK = 32

const fixedHeight = (child: Gtk.Widget, height: number): Gtk.ScrolledWindow =>
  new Gtk.ScrolledWindow({
    child,
    hscrollbar_policy: Gtk.PolicyType.NEVER,
    vscrollbar_policy: Gtk.PolicyType.EXTERNAL,
    min_content_height: height,
    max_content_height: height,
    propagate_natural_height: false,
    focusable: false,
  })

export type StripContext = {
  buses: StateBus[]
  selected: boolean
  highlighted: boolean
}

// Strip from Doop (role=source): header (icon + tag), name and detail, vertical fader with meter, mute and menu, routes.
export class StripWidget {
  readonly root = vbox(["whismur-strip"], 12)
  // The part that starts a reorder drag: icon, tag, name and detail. Fader and routes never do.
  readonly handle = vbox(["strip-grab"], 12)
  // The ··· button: where this strip's menu opens from.
  get menuAnchor(): Gtk.Widget {
    return this.more.root
  }

  private source: StateSource
  private readonly glyph = icon("mic")
  private readonly tag = new Gtk.Label({ css_classes: ["strip-tag"], valign: Gtk.Align.CENTER })
  // Takes the tag's place on the main microphone: 112 px of content hold the icon and one pill, not two.
  private readonly badge = new Gtk.Label({
    label: "principal",
    css_classes: ["whismur-badge"],
    valign: Gtk.Align.CENTER,
    visible: false,
  })
  private readonly name = wrapped("", ["strip-name"], 2, 1)
  private readonly detail = clipped("", ["strip-detail"])
  private readonly off = clipped("desconectado", ["strip-off"])
  private readonly fader: Fader
  private readonly mute: IconButton
  private readonly more: IconButton
  private readonly routes = vbox(["strip-routes"], 0)
  private readonly grid = new Gtk.Grid({ column_spacing: 4, row_spacing: 4, column_homogeneous: true })
  private readonly note = wrapped("", ["strip-note"], 0, 14)
  private readonly notices = vbox([], 0)
  private readonly toggles = new Map<string, RouteToggle>()
  private readonly pending = new Set<string>()
  private busKey = ""
  private failure: InlineError | null = null
  private buses: StateBus[] = []

  constructor(
    source: StateSource,
    private readonly handlers: StripHandlers
  ) {
    this.source = source
    this.fader = new Fader({
      orientation: "vertical",
      label: `Volume de ${source.name}`,
      onChange: (percent) => handlers.setVolume(this.source.id, percent),
    })
    this.mute = new IconButton("volume", `Silenciar ${source.name}`, () =>
      handlers.setMute(this.source.id, !this.source.muted)
    )
    this.more = new IconButton("more", "Mais opções", () => handlers.openMenu(this.more.root, this.source))

    const header = hbox(["strip-header"])
    this.glyph.set_valign(Gtk.Align.CENTER)
    header.append(this.glyph)
    header.append(spacer())
    header.append(this.tag)
    header.append(this.badge)
    const text = vbox(["strip-text"], 4)
    text.append(fixedHeight(this.name, NAME_BLOCK))
    text.append(this.detail)
    text.append(this.off)
    this.handle.append(header)
    this.handle.append(text)

    const faderBox = new Gtk.Box({ halign: Gtk.Align.CENTER, css_classes: ["strip-fader"] })
    faderBox.append(this.fader.root)
    const controls = hbox(["strip-controls"])
    controls.append(this.mute.root)
    controls.append(spacer())
    controls.append(this.more.root)

    this.routes.append(this.grid)
    this.routes.append(this.note)
    this.routes.append(this.notices)
    this.root.append(this.handle)
    this.root.append(faderBox)
    this.root.append(controls)
    this.root.append(this.routes)
    this.root.set_size_request(136, -1)
    this.root.set_hexpand(false)
    this.root.set_valign(Gtk.Align.START)

    handlers.tooltip.attach(this.name, () => `${this.source.name} · ${this.source.pwName}`)
    const press = new Gtk.GestureClick()
    press.connect("pressed", () => handlers.select(this.source.id))
    this.root.add_controller(press)
    const context = new Gtk.GestureClick({ button: 3 })
    context.connect("pressed", () => handlers.openMenu(this.more.root, this.source))
    this.root.add_controller(context)
  }

  update(source: StateSource, context: StripContext): void {
    this.source = source
    this.buses = context.buses
    setIcon(this.glyph, sourceIcon(source))
    this.tag.set_label(sourceTag(source))
    this.tag.set_visible(!source.isDefaultMic)
    this.badge.set_visible(source.isDefaultMic)
    this.name.set_label(source.name)
    this.detail.set_label(source.detail)
    this.detail.set_visible(source.connected)
    this.off.set_visible(!source.connected)
    this.fader.setVolume(source.volume)
    this.fader.setDisabled(!source.connected)
    this.mute.setTone(source.muted ? "mute" : "neutral")
    this.mute.setIcon(source.muted ? "mute" : "volume")
    accessibleLabel(this.mute.root, `Silenciar ${source.name}`)
    accessiblePressed(this.mute.root, source.muted)
    this.root.update_property([Gtk.AccessibleProperty.LABEL], [source.name])
    setClass(this.root, "muted", source.muted)
    setClass(this.root, "disconnected", !source.connected)
    setClass(this.root, "selected", context.selected || context.highlighted)
    this.refreshRoutes()
  }

  setLevels(levels: [number, number] | undefined): void {
    if (levels) {
      this.fader.setLevels(levels[0], levels[1])
    } else {
      this.fader.meter.reset()
    }
  }

  showError(message: string | null): void {
    if (this.failure) {
      this.notices.remove(this.failure.root)
      this.failure = null
    }
    if (message) {
      this.failure = new InlineError(message, "error", 8)
      this.notices.append(this.failure.root)
    }
  }

  private refreshRoutes(): void {
    const buses = this.buses
    const key = buses.map((bus) => bus.id).join(",")
    if (key !== this.busKey) {
      this.busKey = key
      this.rebuildGrid(buses)
    }
    for (const bus of buses) {
      const toggle = this.toggles.get(bus.id)
      if (!toggle) {
        continue
      }

      const state = this.pending.has(bus.id) ? "loading" : (this.source.routes[bus.id] ?? "off")
      toggle.set(state, `${this.source.name} para ${bus.label}`)
    }

    const none = buses.length === 0
    this.grid.set_visible(!none)
    this.note.set_visible(none)
    this.note.set_label(this.source.group === "apps" ? "tocando na saída padrão" : "sem barramento para rotear")
    const silent =
      this.source.kind === "system" && buses.length > 0 && !buses.some((b) => this.source.routes[b.id] === "on")
    this.setNoOutputWarning(silent)
  }

  private warning: InlineError | null = null

  private setNoOutputWarning(on: boolean): void {
    if (on && !this.warning) {
      this.warning = new InlineError("Sem saída", "warn", 8)
      this.notices.prepend(this.warning.root)
    } else if (!on && this.warning) {
      this.notices.remove(this.warning.root)
      this.warning = null
    }
  }

  private rebuildGrid(buses: StateBus[]): void {
    let child = this.grid.get_first_child()
    while (child) {
      const next = child.get_next_sibling()
      this.grid.remove(child)
      child = next
    }
    this.toggles.clear()
    buses.forEach((bus, index) => {
      const toggle = new RouteToggle(bus.id, (turnOn) => this.toggle(bus.id, turnOn))
      this.toggles.set(bus.id, toggle)
      this.grid.attach(toggle.root, index % 2, Math.floor(index / 2), 1, 1)
    })
  }

  private toggle(busId: string, turnOn: boolean): void {
    this.showError(null)
    this.pending.add(busId)
    this.refreshRoutes()
    this.handlers
      .setRoute(this.source.id, busId, turnOn)
      .catch((error: Error) => this.showError(error.message))
      .finally(() => {
        this.pending.delete(busId)
        this.refreshRoutes()
      })
  }
}
