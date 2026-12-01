import Adw from "gi://Adw?version=1"
import Gdk from "gi://Gdk?version=4.0"
import Gio from "gi://Gio"
import GLib from "gi://GLib"
import Graphene from "gi://Graphene"
import Gtk from "gi://Gtk?version=4.0"
import System from "system"
import { APP_ID } from "../core/types.js"
import { MixerClient } from "./client.js"
import { MixerWindow } from "./window.js"

// Flags (all optional, `--name=value`):
//   --dialog=new-bus|preferences|remove:B2|delay:A1|rename:<id>|change-device:<id>   open straight into a dialog
//   --menu=<source or bus id>      open that strip's/bus's ··· menu
//   --tooltip=<source id>          show that strip's tooltip
//   --select=<source id>           start with that strip selected
//   --drag=<id>~<dx>~<dy>          start a drag on that strip/bus row and move it (no pointer needed)
//   --move=<id>~<delta>           move that strip/bus row by delta positions (what Alt+arrows do)
//   --error=<id>~<message>        show an inline error on that strip or bus row
//   --delay=<ms>                  wait this much longer before the screenshot (to poke the daemon with gdbus meanwhile)
//   --poke=type~<text>|select|toggle|press~<button label>   act on the open dialog (`_` stands for a space)
//   --rail                         open the collapsed sidebar overlay (use with a narrow --width)
//   --screenshot=<png> [--width=N --height=N]   render the window to a PNG after the first state + 500 ms, then quit
type Flags = {
  dialog: string | null
  menu: string | null
  tooltip: string | null
  select: string | null
  screenshot: string | null
  width: number
  height: number
  rail: boolean
  drag: string | null
  poke: string | null
  error: string | null
  move: string | null
  delay: number
}

const parseFlags = (args: string[]): Flags => {
  const flags: Flags = {
    dialog: null,
    menu: null,
    tooltip: null,
    select: null,
    screenshot: null,
    width: 1280,
    height: 800,
    rail: false,
    drag: null,
    poke: null,
    error: null,
    move: null,
    delay: 0,
  }
  const take = (index: number, name: string): string | null => {
    const arg = args[index] ?? ""
    if (arg.startsWith(`--${name}=`)) {
      return arg.slice(name.length + 3)
    }

    return arg === `--${name}` ? (args[index + 1] ?? null) : null
  }

  args.forEach((arg, index) => {
    flags.dialog = take(index, "dialog") ?? flags.dialog
    flags.menu = take(index, "menu") ?? flags.menu
    flags.tooltip = take(index, "tooltip") ?? flags.tooltip
    flags.select = take(index, "select") ?? flags.select
    flags.screenshot = take(index, "screenshot") ?? flags.screenshot
    flags.width = Number.parseInt(take(index, "width") ?? "", 10) || flags.width
    flags.height = Number.parseInt(take(index, "height") ?? "", 10) || flags.height
    flags.drag = take(index, "drag") ?? flags.drag
    flags.poke = take(index, "poke") ?? flags.poke
    flags.error = take(index, "error") ?? flags.error
    flags.move = take(index, "move") ?? flags.move
    flags.delay = Number.parseInt(take(index, "delay") ?? "", 10) || flags.delay
    flags.rail = flags.rail || arg === "--rail"
  })

  return flags
}

const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0])

const loadStyle = (): void => {
  const provider = new Gtk.CssProvider()
  provider.load_from_path(GLib.build_filenamev([here, "style.css"]))
  const display = Gdk.Display.get_default()
  if (display) {
    Gtk.StyleContext.add_provider_for_display(display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
  }
}

const savePng = (win: Gtk.Window, path: string): void => {
  const width = win.get_width()
  const height = win.get_height()
  const paintable = new Gtk.WidgetPaintable({ widget: win })
  const snapshot = new Gtk.Snapshot()
  paintable.snapshot(snapshot, width, height)
  const node = snapshot.to_node()
  const renderer = win.get_native()?.get_renderer()
  if (!node || !renderer) {
    throw new Error(
      `could not render the window (node: ${node === null ? "none" : "ok"}, renderer: ${renderer ? "ok" : "none"}, ${width}x${height})`
    )
  }

  const texture = renderer.render_texture(node, new Graphene.Rect().init(0, 0, width, height))
  texture.save_to_png(path)
}

// The daemon owns the bus name `io.github.sidneyroberto9.SidMixer` (APP_ID), so the GApplication that makes this
// window a single instance registers `<APP_ID>.Window` instead. The Wayland app-id (and so the .desktop match and the
// icon) stays APP_ID.
GLib.set_prgname(APP_ID)
const app = new Adw.Application({
  application_id: `${APP_ID}.Window`,
  flags: Gio.ApplicationFlags.HANDLES_COMMAND_LINE,
})
let mixer: MixerWindow | null = null
const client = new MixerClient()

app.connect("command-line", (_app: Adw.Application, commandLine: Gio.ApplicationCommandLine) => {
  try {
    return run(commandLine)
  } catch (error) {
    printerr(`sid-mixer: ${String(error)}\n${(error as Error).stack ?? ""}`)

    return 1
  }
})

const run = (commandLine: Gio.ApplicationCommandLine): number => {
  const flags = parseFlags(commandLine.get_arguments().slice(1))
  Adw.StyleManager.get_default().set_color_scheme(Adw.ColorScheme.FORCE_DARK)
  // The design is laid out with fractional glyph advances (7.8 px per column at 13 px); hinted metrics would round them.
  Gtk.Settings.get_default()?.set_property("gtk-hint-font-metrics", false)
  if (!mixer) {
    loadStyle()
    mixer = new MixerWindow(app, client, { width: flags.width, height: flags.height, select: flags.select })
    client.start()
  }

  mixer.window.present()
  const active = mixer
  const afterState = (): void => {
    if (flags.dialog) {
      active.openDialog(flags.dialog)
      if (flags.poke) {
        const poke = flags.poke
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
          active.poke(poke)

          return GLib.SOURCE_REMOVE
        })
      }
    }
    if (flags.rail) {
      active.openRailOverlay()
    }
    if (flags.menu) {
      active.openMenuFor(flags.menu)
    }
    if (flags.tooltip) {
      active.showTooltipFor(flags.tooltip)
    }
    if (flags.drag) {
      active.demoDrag(flags.drag)
    }
    if (flags.error) {
      active.demoError(flags.error)
    }
    if (flags.move) {
      active.demoMove(flags.move)
    }
  }

  if (flags.screenshot) {
    const target = flags.screenshot
    let shot = false
    const take = (): void => {
      if (shot) {
        return
      }

      shot = true
      let attempts = 0
      GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500 + flags.delay, () => {
        try {
          savePng(active.window, target)
          print(`sid-mixer: wrote ${target}`)
        } catch (error) {
          // The very first frame can still be unrealised on a cold start: retry a few times.
          if (++attempts < 20) {
            return GLib.SOURCE_CONTINUE
          }
          printerr(`sid-mixer: screenshot failed: ${String(error)}`)
        }
        app.quit()

        return GLib.SOURCE_REMOVE
      })
    }
    let started = false
    client.onState((state) => {
      if (state) {
        if (!started) {
          started = true
          GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            afterState()

            return GLib.SOURCE_REMOVE
          })
        }
        take()
      }
    })
    // The first real state is what gets captured. Only without a daemon (or one that never answers) the loading
    // skeleton is shot, after a hard timeout.
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10000, () => {
      take()

      return GLib.SOURCE_REMOVE
    })
  } else {
    afterState()
  }

  return 0
}

app.run([System.programInvocationName, ...System.programArgs])
