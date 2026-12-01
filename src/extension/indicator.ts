import Gio from "gi://Gio"
import GLib from "gi://GLib"
import St from "gi://St"
import * as PanelMenu from "resource:///org/gnome/shell/ui/panelMenu.js"
import type * as PopupMenu from "resource:///org/gnome/shell/ui/popupMenu.js"
import type { State } from "../core/types.js"
import { MixerClient } from "./client.js"
import { makeIcon } from "./icons.js"
import { Popover } from "./popover.js"
import { type PanelState, panelState } from "./viewModel.js"

const APP_ID = "io.github.sidneyroberto9.SidMixer"

// ui/popupMenu.js signals are untyped in @girs/gnome-shell.
type OpenStateSource = {
  connect(signal: "open-state-changed", callback: (menu: unknown, open: boolean) => void): number
  disconnect(id: number): void
}

// The top-bar button: sliders glyph, plus a pink mic-off (default mic muted) or alert (PipeWire down) beside it.
export class Indicator {
  readonly button = new PanelMenu.Button(0.5, "sid-mixer", false)
  private client: MixerClient
  private popover: Popover
  private micIcon = makeIcon("micoff", "danger")
  private alertIcon = makeIcon("alert", "danger")
  private openId = 0

  constructor() {
    this.client = new MixerClient({
      onState: (state) => this.onState(state),
      onLevels: (levels) => this.popover.setLevels(levels),
    })
    this.popover = new Popover({ client: this.client, openMixer: () => this.openMixer() })

    const glyphs = new St.BoxLayout({ style_class: "sid-mixer-glyphs" })
    glyphs.add_child(makeIcon("sliders", "ink"))
    glyphs.add_child(this.micIcon)
    glyphs.add_child(this.alertIcon)
    this.button.add_style_class_name("sid-mixer-indicator")
    this.button.add_child(glyphs)
    this.applyPanelState("normal")

    const menu = this.button.menu as PopupMenu.PopupMenu
    menu.actor.add_style_class_name("sid-mixer-menu")
    menu.box.add_child(this.popover.actor)
    this.openId = (menu as unknown as OpenStateSource).connect("open-state-changed", (_menu, open) => {
      this.popover.setOpen(open)
      this.client.subscribeLevels(open)
    })
  }

  start(): void {
    this.client.start()
  }

  destroy(): void {
    ;(this.button.menu as unknown as OpenStateSource).disconnect(this.openId)
    this.client.destroy()
    this.popover.destroy()
    this.button.destroy()
  }

  private onState(state: State | null): void {
    this.popover.setState(state)
    this.applyPanelState(panelState(state))
  }

  private applyPanelState(state: PanelState): void {
    this.micIcon.visible = state === "micmuted"
    this.alertIcon.visible = state === "error"
  }

  private openMixer(): void {
    this.button.menu.close(false)
    const app = Gio.DesktopAppInfo.new(`${APP_ID}.desktop`)
    try {
      if (app?.launch([], global.create_app_launch_context(0, -1))) {
        return
      }
    } catch {
      // fall through to the direct launch
    }

    const script = GLib.build_filenamev([GLib.get_user_data_dir(), "sid-mixer", "src", "app", "main.js"])
    try {
      Gio.Subprocess.new(["gjs", "-m", script], Gio.SubprocessFlags.NONE)
    } catch (error) {
      // biome-ignore lint/suspicious/noConsole: extensions report failures to the shell journal
      console.error(`sid-mixer: cannot start the mixer window: ${error}`)
    }
  }
}
