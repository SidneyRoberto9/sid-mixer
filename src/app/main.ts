import Adw from "gi://Adw?version=1"
import Gdk from "gi://Gdk?version=4.0"
import Gio from "gi://Gio"
import GLib from "gi://GLib"
import Gtk from "gi://Gtk?version=4.0"
import System from "system"
import { APP_ID } from "../core/types.js"
import { MixerClient } from "./client.js"
import { MixerWindow, type WindowOptions } from "./window.js"

const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0])

const loadStyle = (): void => {
  const provider = new Gtk.CssProvider()
  provider.load_from_path(GLib.build_filenamev([here, "style.css"]))
  const display = Gdk.Display.get_default()
  if (display) {
    Gtk.StyleContext.add_provider_for_display(display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
  }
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

const open = (options: WindowOptions): MixerWindow => {
  Adw.StyleManager.get_default().set_color_scheme(Adw.ColorScheme.FORCE_DARK)
  // The design is laid out with fractional glyph advances (7.8 px per column at 13 px); hinted metrics would round them.
  Gtk.Settings.get_default()?.set_property("gtk-hint-font-metrics", false)
  if (!mixer) {
    loadStyle()
    mixer = new MixerWindow(app, client, options)
    client.start()
  }

  mixer.window.present()

  return mixer
}

const run = (commandLine: Gio.ApplicationCommandLine): number => {
  const args = commandLine.get_arguments().slice(1)
  if (!args.some((arg) => arg.startsWith("--"))) {
    open({ width: 1280, height: 800 })

    return 0
  }

  // Screenshot and demo flags live in devHooks.ts, which a normal run never loads. The hold keeps the app alive
  // until the window exists.
  app.hold()
  import("./devHooks.js")
    .then((dev) => dev.runDev(args, open, () => app.quit()))
    .catch((error: unknown) => printerr(`sid-mixer: ${String(error)}\n${(error as Error).stack ?? ""}`))
    .finally(() => app.release())

  return 0
}

app.run([System.programInvocationName, ...System.programArgs])
