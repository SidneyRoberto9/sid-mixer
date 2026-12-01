import Adw from "gi://Adw?version=1"
import Gdk from "gi://Gdk?version=4.0"
import GLib from "gi://GLib"
import Gtk from "gi://Gtk?version=4.0"
import type { Levels, State, StateBus, StateSource } from "../core/types.js"
import type { MixerClient } from "./client.js"
import { openChangeDevice } from "./dialogs/changeDevice.js"
import { openDelay } from "./dialogs/delay.js"
import { openNewBus } from "./dialogs/newBus.js"
import { openPreferences } from "./dialogs/preferences.js"
import { openRemoveBus } from "./dialogs/removeBus.js"
import { openRename } from "./dialogs/rename.js"
import { type DialogHost, type DialogShell, SidButton } from "./dialogs/shell.js"
import { busMenu, type MenuActions, sourceMenu } from "./menus.js"
import { errorMessage, plural } from "./util.js"
import { BusRailItem } from "./widgets/busRail.js"
import { emptyState } from "./widgets/emptyState.js"
import { IconButton } from "./widgets/iconButton.js"
import { InlineError } from "./widgets/inlineError.js"
import { buildMenu, PopupLayer } from "./widgets/menu.js"
import { BusRow } from "./widgets/popoverRow.js"
import { ReorderList } from "./widgets/reorderList.js"
import { StripWidget } from "./widgets/strip.js"
import { TooltipService } from "./widgets/tooltip.js"
import { clearChildren, clipped, hbox, setClass, tracked, vbox } from "./widgets/ui.js"

const SKELETON_DELAY_MS = 300
const HIGHLIGHT_MS = 3000
const NARROW = "max-width: 1100sp"

export type WindowOptions = { width: number; height: number; select?: string | null }

const hhmm = (iso: string | null): string => {
  const time = iso ? GLib.DateTime.new_from_iso8601(iso, null) : null

  return time ? (time.to_local()?.format("%H:%M") ?? "") : ""
}

export class MixerWindow implements DialogHost {
  readonly window: Adw.ApplicationWindow
  readonly popups: PopupLayer
  private readonly overlay = new Gtk.Overlay()
  private readonly tooltip: TooltipService
  private readonly stack = new Gtk.Stack({
    transition_type: Gtk.StackTransitionType.NONE,
    hhomogeneous: false,
    vhomogeneous: false,
  })
  private readonly status = clipped("", ["header-status"])
  private readonly banner = vbox(["sid-banner"], 0)
  private readonly modal = new Gtk.Box({ css_classes: ["sid-scrim"], visible: false, hexpand: true, vexpand: true })
  private readonly sideLayer = hbox(["sid-side-layer"])
  private readonly sidebar = vbox(["sid-sidebar"], 0)
  private readonly sidebarStack = new Gtk.Stack()
  private readonly sidebarTitle = new Gtk.Label({ xalign: 0, css_classes: ["sidebar-title"] })
  private readonly sidebarSubtitle = new Gtk.Label({ xalign: 0, css_classes: ["sidebar-subtitle"] })
  private readonly sidebarHint = new Gtk.Label({ xalign: 0, wrap: true, css_classes: ["sidebar-hint"] })
  private readonly rail = vbox(["sid-rail"], 8)
  private readonly railItems = vbox(["rail-items"], 8)
  private readonly mainRow = hbox(["sid-main"])
  private readonly groups = hbox(["sid-groups"], 24)
  private readonly fade = new Gtk.Box({
    css_classes: ["sid-fade"],
    halign: Gtk.Align.END,
    can_target: false,
    hexpand: false,
  })
  private readonly inputsLabel = tracked(new Gtk.Label({ xalign: 0, css_classes: ["group-label"] }))
  private readonly appsLabel = tracked(new Gtk.Label({ xalign: 0, css_classes: ["group-label"] }))
  private readonly divider = new Gtk.Box({ css_classes: ["group-divider"], vexpand: true })
  private readonly inputsGroup = vbox(["strip-group"], 10)
  private readonly appsGroup = vbox(["strip-group"], 10)
  private readonly emptyHolder = new Gtk.Box({ hexpand: true, vexpand: true })
  private readonly inputs: ReorderList
  private readonly apps: ReorderList
  private readonly busList: ReorderList
  private readonly strips = new Map<string, StripWidget>()
  private readonly rows = new Map<string, BusRow>()
  private readonly rails = new Map<string, BusRailItem>()
  private readonly highlighted = new Set<string>()
  private knownApps: Set<string> | null = null
  private current: State | null = null
  private levels: Levels = {}
  private dialog: DialogShell | null = null
  private selectedId: string | null
  private skipFirstRun = false
  private narrow = false
  private railOpen = false
  private loadingTimer = 0
  private scroller: Gtk.ScrolledWindow

  constructor(
    app: Adw.Application,
    readonly client: MixerClient,
    options: WindowOptions
  ) {
    this.selectedId = options.select ?? null
    this.window = new Adw.ApplicationWindow({
      application: app,
      title: "sid-mixer",
      default_width: options.width,
      default_height: options.height,
      css_classes: ["sid-window"],
    })
    this.window.set_size_request(640, 600)
    this.tooltip = new TooltipService(this.overlay)
    this.popups = new PopupLayer(this.overlay)
    this.scroller = new Gtk.ScrolledWindow({
      hexpand: true,
      propagate_natural_height: true,
      hscrollbar_policy: Gtk.PolicyType.EXTERNAL,
      vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
      overlay_scrolling: false,
      css_classes: ["sid-strips-scroller"],
    })
    this.inputs = new ReorderList({
      axis: "x",
      gap: 8,
      mainSize: 136,
      scroller: this.scroller,
      hint: "entradas ficam no grupo entradas",
      describe: (id, index, total) => `${this.nameOf(id)} movido para a posição ${index + 1} de ${total} em entradas`,
      onReorder: (ids) => this.reorder("inputs", ids),
    })
    this.apps = new ReorderList({
      axis: "x",
      gap: 8,
      mainSize: 136,
      scroller: this.scroller,
      hint: "apps ficam no grupo apps",
      describe: (id, index, total) => `${this.nameOf(id)} movido para a posição ${index + 1} de ${total} em apps`,
      onReorder: (ids) => this.reorder("apps", ids),
    })
    this.busList = new ReorderList({
      axis: "y",
      gap: 0,
      crossSize: 399,
      hint: "barramentos ficam na lateral",
      describe: (id, index, total) => `${id} movido para a posição ${index + 1} de ${total} em barramentos`,
      onReorder: (ids) => this.reorder("buses", ids),
    })
    this.busList.root.add_css_class("sid-bus-list")
    this.buildChrome()
    this.wireClient()
    this.window.connect("map", () => this.client.subscribeLevels(true).catch(() => {}))
    this.window.connect("unmap", () => {
      this.client.subscribeLevels(false).catch(() => {})
      for (const strip of this.strips.values()) {
        strip.setLevels(undefined)
      }
    })
    this.loadingTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SKELETON_DELAY_MS, () => {
      this.loadingTimer = 0
      if (!this.current) {
        this.stack.set_visible_child_name("loading")
      }

      return GLib.SOURCE_REMOVE
    })
  }

  // --- DialogHost -----------------------------------------------------------------------------------------------

  state(): State | null {
    return this.current
  }

  show(dialog: DialogShell): void {
    this.close()
    this.dialog = dialog
    this.modal.append(dialog.root)
    this.modal.set_visible(true)
    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      const target = dialog.initialFocus
      if (target instanceof Gtk.Entry) {
        target.grab_focus_without_selecting()
      } else {
        target?.grab_focus()
      }

      return GLib.SOURCE_REMOVE
    })
  }

  close(): void {
    this.popups.close()
    if (!this.dialog) {
      return
    }

    this.modal.remove(this.dialog.root)
    this.modal.set_visible(false)
    this.dialog = null
  }

  openDialog(spec: string): void {
    const [name = "", arg = ""] = spec.split(":")

    const open: Record<string, () => void> = {
      "new-bus": () => openNewBus(this),
      preferences: () => openPreferences(this),
      remove: () => openRemoveBus(this, arg),
      delay: () => openDelay(this, arg),
      rename: () => openRename(this, arg),
      "change-device": () => openChangeDevice(this, arg),
    }
    const start = (): void => open[name]?.()
    if (this.current) {
      start()
    } else {
      const handle = this.client.getState()
      handle
        .then(() =>
          GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            start()

            return GLib.SOURCE_REMOVE
          })
        )
        .catch(() => {})
    }
  }

  // For screenshots: opens a ··· menu without a pointer.
  openMenuFor(raw: string): void {
    const id = this.knownId(raw)
    const source = this.current?.sources.find((candidate) => candidate.id === id)
    const bus = this.current?.buses.find((candidate) => candidate.id === id)
    if (source) {
      const strip = this.strips.get(id)
      if (strip) {
        this.openSourceMenu(strip.menuAnchor, source)
      }
    } else if (bus) {
      const row = this.rows.get(id)
      if (row) {
        this.openBusMenu(row.menuAnchor, bus)
      }
    }
  }

  demoDrag(spec: string): void {
    const [id = "", dx = "0", dy = "0"] = spec.split("~")
    for (const list of [this.inputs, this.apps, this.busList]) {
      if (list.demoDrag(id, Number.parseFloat(dx), Number.parseFloat(dy))) {
        return
      }
    }
  }

  // Dev hook: the Alt+arrow path (animated move + Reorder call) without a keyboard.
  demoMove(spec: string): void {
    const [id = "", delta = "0"] = spec.split("~")
    for (const list of [this.inputs, this.apps, this.busList]) {
      if (list.ids.includes(id)) {
        list.moveBy(id, Number.parseInt(delta, 10))
      }
    }
  }

  demoError(spec: string): void {
    const [id = "", text = ""] = spec.split("~")
    const message = text.replaceAll("_", " ")
    this.strips.get(id)?.showError(message)
    this.rows.get(id)?.showError(message)
  }

  // Dev flags can't carry spaces, so `_` stands in for them when the literal id is unknown.
  private knownId(raw: string): string {
    const ids = [...(this.current?.sources ?? []), ...(this.current?.buses ?? [])].map((target) => target.id)

    return ids.includes(raw) ? raw : raw.replaceAll("_", " ")
  }

  showTooltipFor(raw: string): void {
    const id = this.knownId(raw)
    const strip = this.strips.get(id)
    const source = this.current?.sources.find((candidate) => candidate.id === id)
    if (strip && source) {
      this.tooltip.show(strip.handle, `${source.name} · ${source.pwName}`)
    }
  }

  // Dev hooks for screenshots of dialog states: type into the dialog's first field, open its select, press a button.
  poke(action: string): void {
    const dialog = this.dialog
    if (!dialog) {
      return
    }

    const [kind = "", value = ""] = action.split("~")
    const text = value.replaceAll("_", " ")
    if (kind === "type" && dialog.initialFocus instanceof Gtk.Entry) {
      dialog.initialFocus.set_text(text)
    } else if (kind === "select" && dialog.initialFocus instanceof Gtk.Button) {
      dialog.initialFocus.emit("clicked")
    } else if (kind === "toggle") {
      const switches = this.findAll(dialog.root, Gtk.Switch)
      const last = switches[switches.length - 1]
      last?.set_active(!last.get_active())
    } else if (kind === "press") {
      this.findButton(dialog.root, text)?.emit("clicked")
    }
  }

  private findAll<T extends Gtk.Widget>(widget: Gtk.Widget, type: new (...args: never[]) => T): T[] {
    const found: T[] = []
    if (widget instanceof type) {
      found.push(widget)
    }
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
      found.push(...this.findAll(child, type))
    }

    return found
  }

  private findButton(widget: Gtk.Widget, caption: string): Gtk.Button | null {
    if (widget instanceof Gtk.Button) {
      let child = widget.get_child()
      while (child && !(child instanceof Gtk.Label)) {
        child = child.get_first_child()
      }
      if (child instanceof Gtk.Label && child.get_label() === caption) {
        return widget
      }
    }

    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
      const found = this.findButton(child, caption)
      if (found) {
        return found
      }
    }

    return null
  }

  openRailOverlay(): void {
    this.setRailOpen(true)
  }

  // --- chrome ---------------------------------------------------------------------------------------------------

  private buildChrome(): void {
    const header = hbox(["sid-header"], 12)
    const title = new Gtk.Label({ label: "sid-mixer", css_classes: ["header-title"] })
    title.set_valign(Gtk.Align.BASELINE_FILL)
    this.status.set_hexpand(true)
    const prefs = new IconButton("settings", "Preferências", () => openPreferences(this))
    const closeButton = new IconButton("x", "Fechar", () => this.window.close())
    const actions = hbox(["header-actions"], 4)
    actions.append(prefs.root)
    actions.append(closeButton.root)
    header.append(title)
    header.append(this.status)
    header.append(actions)

    this.stack.add_named(this.buildMain(), "main")
    this.stack.add_named(this.emptyHolder, "empty")
    this.stack.add_named(this.buildSkeleton(), "loading")
    this.stack.set_vexpand(true)

    const content = vbox(["sid-content"], 0)
    content.append(new Gtk.WindowHandle({ child: header }))
    content.append(this.banner)
    content.append(this.stack)
    this.banner.set_visible(false)
    this.overlay.set_child(content)

    this.sideLayer.set_visible(false)
    this.sideLayer.set_margin_top(48)
    const closer = new Gtk.Box({ hexpand: true, css_classes: ["side-closer"] })
    const click = new Gtk.GestureClick()
    click.connect("pressed", () => this.setRailOpen(false))
    closer.add_controller(click)
    this.sideLayer.append(closer)
    this.overlay.add_overlay(this.sideLayer)
    this.overlay.add_overlay(this.modal)
    this.overlay.add_overlay(this.popups.catcher)
    this.overlay.add_overlay(this.tooltip.layer)
    this.window.set_content(this.overlay)

    const keys = new Gtk.EventControllerKey({ propagation_phase: Gtk.PropagationPhase.CAPTURE })
    keys.connect("key-pressed", (_c: Gtk.EventControllerKey, keyval: number) =>
      keyval === Gdk.KEY_Escape ? this.escape() : false
    )
    this.window.add_controller(keys)

    const breakpoint = new Adw.Breakpoint({ condition: Adw.BreakpointCondition.parse(NARROW) })
    breakpoint.connect("apply", () => this.setNarrow(true))
    breakpoint.connect("unapply", () => this.setNarrow(false))
    this.window.add_breakpoint(breakpoint)
    this.stack.set_visible_child_name("loading")
  }

  private escape(): boolean {
    if (ReorderList.active?.cancel()) {
      return true
    }
    if (this.popups.close()) {
      return true
    }
    if (this.dialog) {
      this.dialog.onEscape()

      return true
    }
    if (this.railOpen) {
      this.setRailOpen(false)

      return true
    }

    return false
  }

  private buildMain(): Gtk.Widget {
    this.inputsGroup.append(this.inputsLabel)
    this.inputsGroup.append(this.inputs.root)
    this.appsGroup.append(this.appsLabel)
    this.appsGroup.append(this.apps.root)
    this.groups.set_valign(Gtk.Align.START)
    this.groups.append(this.inputsGroup)
    this.groups.append(this.divider)
    this.groups.append(this.appsGroup)
    this.scroller.set_child(this.groups)
    const hadj = this.scroller.get_hadjustment()
    const scroll = this.buildStripScroll(hadj)
    const column = vbox([], 0)
    column.set_vexpand(true)
    column.append(this.scroller)
    column.append(scroll)
    const area = new Gtk.Overlay({ child: column, hexpand: true })
    area.add_overlay(this.fade)
    this.fade.set_vexpand(true)
    this.fade.set_size_request(96, -1)
    const syncFade = (): void => {
      const more = hadj.get_value() + hadj.get_page_size() < hadj.get_upper() - 1
      this.fade.set_visible(more)
    }
    hadj.connect("changed", syncFade)
    hadj.connect("value-changed", syncFade)

    this.buildSidebar()
    this.buildRail()
    this.mainRow.append(area)
    this.mainRow.append(this.rail)
    this.mainRow.append(this.sidebar)

    return this.mainRow
  }

  // StripScroll (Doop): the bar sits 12 px under the strips, not at the window's bottom edge, with the count of
  // hidden strips on each side. ponytail: counts assume one 136 + 8 px slot per strip, so the 24 px group gap can
  // be off by one near the divider; measure the strips' allocations if that ever matters.
  private buildStripScroll(hadj: Gtk.Adjustment): Gtk.Widget {
    const slot = 136 + 8
    const before = new Gtk.Label({ css_classes: ["strip-scroll-count"] })
    const after = new Gtk.Label({ css_classes: ["strip-scroll-count"] })
    const bar = new Gtk.Scrollbar({
      orientation: Gtk.Orientation.HORIZONTAL,
      adjustment: hadj,
      hexpand: true,
      valign: Gtk.Align.CENTER,
      css_classes: ["strip-scroll-bar"],
    })
    const row = hbox(["sid-strip-scroll"], 12)
    row.append(before)
    row.append(bar)
    row.append(after)
    const label = (n: number, sign: string): string => (n > 0 ? `${sign}${plural(n, "faixa", "faixas")}` : "")
    const sync = (): void => {
      const left = Math.ceil(Math.max(hadj.get_value() - 20, 0) / slot)
      const right = Math.ceil(Math.max(hadj.get_upper() - hadj.get_value() - hadj.get_page_size() - 20, 0) / slot)
      before.set_label(label(left, ""))
      after.set_label(label(right, "+"))
      before.set_visible(left > 0)
      after.set_visible(right > 0)
      row.set_visible(hadj.get_upper() - hadj.get_page_size() > 1)
    }
    hadj.connect("changed", sync)
    hadj.connect("value-changed", sync)
    sync()

    return row
  }

  private buildSidebar(): void {
    const header = hbox(["sidebar-header"], 12)
    const titles = vbox(["sidebar-titles"], 0)
    titles.set_hexpand(true)
    titles.set_valign(Gtk.Align.CENTER)
    titles.append(this.sidebarTitle)
    titles.append(this.sidebarSubtitle)
    const create = new SidButton("Novo barramento", "primary", () => openNewBus(this))
    create.root.set_valign(Gtk.Align.CENTER)
    header.append(titles)
    header.append(create.root)

    const list = vbox(["sidebar-list"], 0)
    list.append(this.busList.root)
    list.append(this.sidebarHint)
    const scroller = new Gtk.ScrolledWindow({
      child: list,
      vexpand: true,
      hscrollbar_policy: Gtk.PolicyType.NEVER,
      css_classes: ["sid-sidebar-scroller"],
    })
    const rows = vbox([], 0)
    rows.append(header)
    rows.append(scroller)
    this.sidebarStack.add_named(rows, "rows")
    const none = emptyState({
      icon: "plus",
      title: "Nenhum barramento ainda",
      text: "Crie um barramento para mandar as fontes para um fone, uma caixa ou para um app como o OBS ou o Discord.",
      actions: [new SidButton("Novo barramento", "primary", () => openNewBus(this)).root],
    })
    none.set_vexpand(true)
    this.sidebarStack.add_named(none, "empty")
    this.sidebar.set_size_request(400, -1)
    this.sidebar.set_hexpand(false)
    this.sidebar.append(this.sidebarStack)
    this.sidebarStack.set_vexpand(true)
  }

  private buildRail(): void {
    const add = new IconButton("plus", "Novo barramento", () => openNewBus(this))
    add.root.set_halign(Gtk.Align.CENTER)
    this.rail.set_size_request(72, -1)
    this.rail.set_hexpand(false)
    this.rail.append(add.root)
    this.rail.append(new Gtk.Box({ css_classes: ["rail-divider"] }))
    this.rail.append(this.railItems)
    this.rail.set_visible(false)
  }

  private buildSkeleton(): Gtk.Widget {
    const row = hbox(["sid-skeleton"], 8)
    for (let i = 0; i < 2; i++) {
      const card = vbox(["skeleton-card"], 12)
      card.set_valign(Gtk.Align.START)
      for (const cls of ["skel-tag", "skel-name", "skel-detail", "skel-fader", "skel-routes"]) {
        const block = new Gtk.Box({ css_classes: ["skel", cls] })
        block.set_halign(
          cls === "skel-tag" || cls === "skel-detail"
            ? Gtk.Align.START
            : cls === "skel-fader"
              ? Gtk.Align.CENTER
              : Gtk.Align.FILL
        )
        card.append(block)
      }
      row.append(card)
    }

    // Wrapped so the skeleton's height never becomes the window's minimum.
    return new Gtk.ScrolledWindow({
      child: row,
      vscrollbar_policy: Gtk.PolicyType.EXTERNAL,
      hscrollbar_policy: Gtk.PolicyType.NEVER,
    })
  }

  private setNarrow(narrow: boolean): void {
    this.narrow = narrow
    this.layoutSidebar()
  }

  private setRailOpen(open: boolean): void {
    this.railOpen = open && this.narrow
    this.layoutSidebar()
  }

  // Wide: sidebar sits beside the strips. Narrow: a 72 px rail, and the sidebar floats over the strips when opened.
  private layoutSidebar(): void {
    const floating = this.narrow && this.railOpen
    const parent = this.sidebar.get_parent()
    if (this.narrow) {
      if (parent === this.mainRow) {
        this.mainRow.remove(this.sidebar)
      }
      if (this.sidebar.get_parent() !== this.sideLayer) {
        this.sideLayer.append(this.sidebar)
      }
    } else {
      if (parent === this.sideLayer) {
        this.sideLayer.remove(this.sidebar)
      }
      if (this.sidebar.get_parent() !== this.mainRow) {
        this.mainRow.append(this.sidebar)
      }
    }

    setClass(this.sidebar, "floating", floating)
    this.sideLayer.set_visible(floating)
    this.syncRailVisibility()
    if (this.narrow) {
      this.sidebar.set_visible(floating)
    } else {
      this.sidebar.set_visible(true)
    }
  }

  private syncRailVisibility(): void {
    const hasBuses = (this.current?.buses.length ?? 0) > 0
    this.rail.set_visible(this.narrow && hasBuses)
  }

  // --- state ----------------------------------------------------------------------------------------------------

  private wireClient(): void {
    this.client.onState((state) => this.render(state))
    this.client.onLevels((levels) => this.applyLevels(levels))
    this.client.onError((targetId, message) => {
      this.strips.get(targetId)?.showError(message)
      this.rows.get(targetId)?.showError(message)
    })
  }

  private nameOf(id: string): string {
    return this.current?.sources.find((source) => source.id === id)?.name ?? id
  }

  private reorder(group: "inputs" | "apps" | "buses", ids: string[]): void {
    this.client
      .reorder(group, ids)
      .catch(() => {})
      .finally(() => {
        if (this.current) {
          this.renderLists(this.current)
        }
      })
  }

  render(state: State | null): void {
    this.current = state
    if (!state) {
      this.stack.set_visible_child_name(this.loadingTimer === 0 ? "loading" : "loading")

      return
    }

    if (this.loadingTimer !== 0) {
      GLib.source_remove(this.loadingTimer)
      this.loadingTimer = 0
    }
    this.status.set_label(this.statusText(state))
    this.renderBanner(state)
    if (!state.pipewire.connected) {
      this.showPipewireDown(state)
    } else if (state.firstRun && !this.skipFirstRun) {
      this.showFirstRun(state)
    } else {
      this.stack.set_visible_child_name("main")
      this.renderMain(state)
    }
    this.dialog?.refresh(state)
  }

  private statusText(state: State): string {
    const pw = state.pipewire
    if (!pw.connected) {
      return `PipeWire desconectado desde ${hhmm(pw.disconnectedSince)} · tentando de novo em 5s`
    }

    const rate = pw.rate ? `${(pw.rate / 1000).toString().replace(".", ",")} kHz` : ""
    const base = ["PipeWire", pw.version, "·", rate].filter(Boolean).join(" ")
    if (state.firstRun && !this.skipFirstRun) {
      return `${base} · primeira vez`
    }
    if (!state.isDefaultOutput && state.buses.length > 0) {
      return "sid-mixer não é a saída padrão do GNOME"
    }

    const buses =
      state.buses.length === 0 ? "nenhum barramento" : plural(state.buses.length, "barramento", "barramentos")

    const shown = state.sources.filter((source) => !source.hidden).length

    return `${base} · ${plural(shown, "fonte", "fontes")} · ${buses}`
  }

  private renderBanner(state: State): void {
    const show = state.pipewire.connected && !state.isDefaultOutput && state.buses.length > 0 && !state.firstRun
    this.banner.set_visible(show)
    if (!show) {
      return
    }

    clearChildren(this.banner)
    const name = state.gnomeOutputName ?? "dispositivo atual"
    const notice = new InlineError(
      `O GNOME está tocando direto no ${name}, então o som do sistema não passa pelo mixer.`,
      "warn",
      100
    )
    notice.addAction(
      new SidButton("Tornar sid-mixer o padrão", "secondary", () => this.client.makeDefaultOutput().catch(() => {}))
        .root
    )
    this.banner.append(notice.root)
  }

  private showPipewireDown(state: State): void {
    const routes = state.sources.reduce(
      (n, source) => n + Object.values(source.routes).filter((r) => r === "on").length,
      0
    )
    const saved =
      routes + state.buses.length > 0
        ? `Suas ${plural(routes, "rota", "rotas")} e ${plural(state.buses.length, "barramento", "barramentos")} estão salvos e voltam sozinhos quando ele reconectar.`
        : "Suas rotas e barramentos ficam salvos e voltam sozinhos quando ele reconectar."
    const retry = new SidButton("Tentar de novo", "secondary", () => {
      this.client
        .getState()
        .then((fresh) => this.render(fresh))
        .catch(() => {})
    })
    this.setEmpty(
      emptyState({
        icon: "alert",
        tone: "error",
        title: "Sem conexão com o PipeWire",
        text: `O serviço de áudio parou de responder. ${saved} Se não voltar, rode systemctl --user restart pipewire.`,
        actions: [retry.root],
      })
    )
  }

  private showFirstRun(state: State): void {
    const name = state.gnomeOutputName ?? "sua saída atual"
    const scratch = new SidButton("Começar do zero", "ghost", () => {
      this.skipFirstRun = true
      if (this.current) {
        this.render(this.current)
      }
    })
    const create = new SidButton(`Criar A1 com ${name}`, "primary", () => {
      create.setLoading(true)
      this.client.firstRunSetup(state.gnomeOutputPwName ?? "").catch((error: unknown) => {
        create.setLoading(false)
        printerr(`sid-mixer: ${errorMessage(error)}`)
      })
    })
    create.setEnabled(state.gnomeOutputPwName !== null)
    this.setEmpty(
      emptyState({
        icon: "headphones",
        title: "Vamos começar pela sua saída atual",
        text: `O GNOME está tocando no ${name}. Crio o A1 com ele e ligo o Som do sistema nele: nada muda no que você ouve, e daí você adiciona outras saídas.`,
        actions: [scratch.root, create.root],
      })
    )
  }

  private setEmpty(content: Gtk.Widget): void {
    let child = this.emptyHolder.get_first_child()
    while (child) {
      const next = child.get_next_sibling()
      this.emptyHolder.remove(child)
      child = next
    }
    this.emptyHolder.append(content)
    this.stack.set_visible_child_name("empty")
    this.sideLayer.set_visible(false)
  }

  private renderMain(state: State): void {
    this.trackNewApps(state)
    this.renderLists(state)
    this.applyLevels(this.levels)
    this.layoutSidebar()
  }

  private trackNewApps(state: State): void {
    const apps = new Set(state.sources.filter((source) => source.group === "apps").map((source) => source.id))
    if (this.knownApps) {
      for (const id of apps) {
        if (!this.knownApps.has(id)) {
          this.highlighted.add(id)
          GLib.timeout_add(GLib.PRIORITY_DEFAULT, HIGHLIGHT_MS, () => {
            this.highlighted.delete(id)
            if (this.current) {
              this.renderLists(this.current)
            }

            return GLib.SOURCE_REMOVE
          })
        }
      }
    }
    this.knownApps = apps
  }

  private orderedSources(state: State, group: "inputs" | "apps"): StateSource[] {
    const inGroup = state.sources.filter((source) => source.group === group && !source.hidden)
    const byId = new Map(inGroup.map((source) => [source.id, source]))
    const ordered = state.order[group].map((id) => byId.get(id)).filter((source): source is StateSource => !!source)
    const rest = inGroup.filter((source) => !state.order[group].includes(source.id))

    return [...ordered, ...rest]
  }

  private orderedBuses(state: State): StateBus[] {
    const byId = new Map(state.buses.map((bus) => [bus.id, bus]))
    const ordered = state.order.buses.map((id) => byId.get(id)).filter((bus): bus is StateBus => !!bus)

    return [...ordered, ...state.buses.filter((bus) => !state.order.buses.includes(bus.id))]
  }

  private renderLists(state: State): void {
    const buses = this.orderedBuses(state)
    const sourceHandlers = {
      setRoute: (sourceId: string, busId: string, on: boolean) => this.client.setRoute(sourceId, busId, on),
      setVolume: (id: string, percent: number) => void this.client.setVolume(id, percent).catch(() => {}),
      setMute: (id: string, muted: boolean) => void this.client.setMute(id, muted).catch(() => {}),
      openMenu: (anchor: Gtk.Widget, source: StateSource) => this.openSourceMenu(anchor, source),
      select: (id: string) => this.select(id),
      tooltip: this.tooltip,
    }
    const seen = new Set<string>()
    const build = (list: ReorderList, group: "inputs" | "apps", label: Gtk.Label, box: Gtk.Box): void => {
      const sources = this.orderedSources(state, group)
      label.set_label(`${group === "inputs" ? "entradas" : "apps"} · ${sources.length}`)
      box.set_visible(sources.length > 0)
      const items = sources.map((source) => {
        let strip = this.strips.get(source.id)
        if (!strip) {
          strip = new StripWidget(source, sourceHandlers)
          this.strips.set(source.id, strip)
        }
        seen.add(source.id)
        strip.update(source, {
          buses,
          selected: this.selectedId === source.id,
          highlighted: this.highlighted.has(source.id),
        })

        return { id: source.id, widget: strip.root, handle: strip.handle }
      })
      list.setItems(items)
    }
    build(this.inputs, "inputs", this.inputsLabel, this.inputsGroup)
    build(this.apps, "apps", this.appsLabel, this.appsGroup)
    this.divider.set_visible(this.inputsGroup.get_visible() && this.appsGroup.get_visible())
    for (const id of [...this.strips.keys()]) {
      if (!seen.has(id)) {
        this.strips.delete(id)
      }
    }

    this.renderSidebar(state, buses)
  }

  private renderSidebar(state: State, buses: StateBus[]): void {
    this.syncRailVisibility()
    if (buses.length === 0) {
      this.sidebarStack.set_visible_child_name("empty")
      clearChildren(this.railItems)
      this.rails.clear()

      return
    }

    this.sidebarStack.set_visible_child_name("rows")
    this.sidebarTitle.set_label(buses.length > 4 ? `Barramentos · ${buses.length}` : "Barramentos")
    const system = state.sources.find((source) => source.kind === "system")
    const together = buses.filter((bus) => bus.kind === "hardware" && system?.routes[bus.id] === "on").length
    this.sidebarSubtitle.set_label(together >= 3 ? `${together} saídas tocando juntas` : "para onde o som vai")
    const first = buses[0]?.id ?? "A1"
    const last = buses[buses.length - 1]?.id ?? "B2"
    this.sidebarHint.set_label(
      `Ligue ${first === last ? first : `${first}…${last}`} em cada faixa para mandar a fonte ao barramento. Barramento virtual aparece como microfone para outros apps.`
    )

    const handlers = {
      setVolume: (id: string, percent: number) => void this.client.setVolume(id, percent).catch(() => {}),
      setMute: (id: string, muted: boolean) => void this.client.setMute(id, muted).catch(() => {}),
      openMenu: (anchor: Gtk.Widget, bus: StateBus) => this.openBusMenu(anchor, bus),
      moveAppInput: (appId: string, micPwName: string) => this.client.moveAppInput(appId, micPwName),
      tooltip: this.tooltip,
    }
    const items = buses.map((bus) => {
      let row = this.rows.get(bus.id)
      if (!row) {
        row = new BusRow(bus, handlers)
        this.rows.set(bus.id, row)
      }
      row.update(bus)

      return { id: bus.id, widget: row.root, handle: row.handle }
    })
    this.busList.setItems(items)
    for (const id of [...this.rows.keys()]) {
      if (!buses.some((bus) => bus.id === id)) {
        this.rows.delete(id)
      }
    }

    clearChildren(this.railItems)
    const railIds = new Set(buses.map((bus) => bus.id))
    for (const id of [...this.rails.keys()]) {
      if (!railIds.has(id)) {
        this.rails.delete(id)
      }
    }
    for (const bus of buses) {
      let item = this.rails.get(bus.id)
      if (!item) {
        item = new BusRailItem(() => this.setRailOpen(true))
        this.rails.set(bus.id, item)
      }
      item.update(bus)
      this.railItems.append(item.root)
    }
  }

  private select(id: string): void {
    if (this.selectedId === id) {
      return
    }

    this.selectedId = id
    if (this.current) {
      this.renderLists(this.current)
    }
  }

  private applyLevels(levels: Levels): void {
    this.levels = levels
    for (const [id, strip] of this.strips) {
      strip.setLevels(levels[id])
    }
    for (const [id, row] of this.rows) {
      row.setLevels(levels[id])
    }
    for (const [id, item] of this.rails) {
      item.setLevels(levels[id])
    }
  }

  // --- menus ----------------------------------------------------------------------------------------------------

  private actions(): MenuActions {
    return {
      client: this.client,
      rename: (id) => openRename(this, id),
      changeDevice: (id) => openChangeDevice(this, id),
      delay: (id) => openDelay(this, id),
      remove: (id) => openRemoveBus(this, id),
    }
  }

  private async openSourceMenu(anchor: Gtk.Widget, source: StateSource): Promise<void> {
    let freeInputs: number | null = null
    if (source.kind === "mic" || source.kind === "virtual") {
      try {
        freeInputs = (await this.client.listDevices("input")).filter((device) => device.state === "free").length
      } catch {
        freeInputs = null
      }
    }

    const menu = buildMenu(source.name, sourceMenu(source, freeInputs, this.actions()), () => this.popups.close())
    this.popups.open(anchor, menu, { align: "end" })
  }

  private async openBusMenu(anchor: Gtk.Widget, bus: StateBus): Promise<void> {
    let freeOutputs: number | null = null
    if (bus.kind === "hardware") {
      try {
        freeOutputs = (await this.client.listDevices("output")).filter((device) => device.state === "free").length
      } catch {
        freeOutputs = null
      }
    }

    const menu = buildMenu(bus.label, busMenu(bus, freeOutputs, this.current, this.actions()), () =>
      this.popups.close()
    )
    this.popups.open(anchor, menu, { align: "end" })
  }
}
