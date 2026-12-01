import GLib from "gi://GLib"
import Graphene from "gi://Graphene"
import Gtk from "gi://Gtk?version=4.0"
import { openChangeDevice } from "./dialogs/changeDevice.js"
import { openDelay } from "./dialogs/delay.js"
import { openNewBus } from "./dialogs/newBus.js"
import { openPreferences } from "./dialogs/preferences.js"
import { openRemoveBus } from "./dialogs/removeBus.js"
import { openRename } from "./dialogs/rename.js"
import type { MixerWindow, WindowOptions } from "./window.js"

// Dev and screenshot flags, loaded by main.ts only when an argument starts with `--` (the release run never imports it).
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

const idle = (run: () => void): void => {
  GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
    run()

    return GLib.SOURCE_REMOVE
  })
}

// Dev flags can't carry spaces, so `_` stands in for them when the literal id is unknown.
const knownId = (mixer: MixerWindow, raw: string): string => {
  const state = mixer.dev.current
  const ids = [...(state?.sources ?? []), ...(state?.buses ?? [])].map((target) => target.id)

  return ids.includes(raw) ? raw : raw.replaceAll("_", " ")
}

const openDialog = (mixer: MixerWindow, spec: string): void => {
  const [name = "", arg = ""] = spec.split(":")
  const open: Record<string, () => void> = {
    "new-bus": () => openNewBus(mixer),
    preferences: () => openPreferences(mixer),
    remove: () => openRemoveBus(mixer, arg),
    delay: () => openDelay(mixer, arg),
    rename: () => openRename(mixer, arg),
    "change-device": () => openChangeDevice(mixer, arg),
  }
  const start = (): void => open[name]?.()
  if (mixer.state()) {
    start()
  } else {
    mixer.client
      .getState()
      .then(() => idle(start))
      .catch(() => {})
  }
}

// For screenshots: opens a ··· menu without a pointer.
const openMenuFor = (mixer: MixerWindow, raw: string): void => {
  const id = knownId(mixer, raw)
  const { current, strips, rows } = mixer.dev
  const source = current?.sources.find((candidate) => candidate.id === id)
  const bus = current?.buses.find((candidate) => candidate.id === id)
  if (source) {
    const strip = strips.get(id)
    if (strip) {
      mixer.openSourceMenu(strip.menuAnchor, source)
    }
  } else if (bus) {
    const row = rows.get(id)
    if (row) {
      mixer.openBusMenu(row.menuAnchor, bus)
    }
  }
}

const showTooltipFor = (mixer: MixerWindow, raw: string): void => {
  const id = knownId(mixer, raw)
  const { current, strips, tooltip } = mixer.dev
  const strip = strips.get(id)
  const source = current?.sources.find((candidate) => candidate.id === id)
  if (strip && source) {
    tooltip.show(strip.handle, `${source.name} · ${source.pwName}`)
  }
}

const demoDrag = (mixer: MixerWindow, spec: string): void => {
  const [id = "", dx = "0", dy = "0"] = spec.split("~")
  for (const list of mixer.dev.lists) {
    if (list.demoDrag(id, Number.parseFloat(dx), Number.parseFloat(dy))) {
      return
    }
  }
}

// The Alt+arrow path (animated move + Reorder call) without a keyboard.
const demoMove = (mixer: MixerWindow, spec: string): void => {
  const [id = "", delta = "0"] = spec.split("~")
  for (const list of mixer.dev.lists) {
    if (list.ids.includes(id)) {
      list.moveBy(id, Number.parseInt(delta, 10))
    }
  }
}

const demoError = (mixer: MixerWindow, spec: string): void => {
  const [id = "", text = ""] = spec.split("~")
  const message = text.replaceAll("_", " ")
  const { strips, rows } = mixer.dev
  strips.get(id)?.showError(message)
  rows.get(id)?.showError(message)
}

const findAll = <T extends Gtk.Widget>(widget: Gtk.Widget, type: new (...args: never[]) => T): T[] => {
  const found: T[] = []
  if (widget instanceof type) {
    found.push(widget)
  }
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
    found.push(...findAll(child, type))
  }

  return found
}

const findButton = (widget: Gtk.Widget, caption: string): Gtk.Button | null => {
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
    const found = findButton(child, caption)
    if (found) {
      return found
    }
  }

  return null
}

// Screenshots of dialog states: type into the dialog's first field, open its select, press a button.
const poke = (mixer: MixerWindow, action: string): void => {
  const dialog = mixer.dev.dialog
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
    const switches = findAll(dialog.root, Gtk.Switch)
    const last = switches[switches.length - 1]
    last?.set_active(!last.get_active())
  } else if (kind === "press") {
    findButton(dialog.root, text)?.emit("clicked")
  }
}

// `open` creates (or reuses) the window and presents it; `quit` ends the app after a screenshot.
export const runDev = (args: string[], open: (options: WindowOptions) => MixerWindow, quit: () => void): void => {
  const flags = parseFlags(args)
  const mixer = open({ width: flags.width, height: flags.height, select: flags.select })
  const afterState = (): void => {
    if (flags.dialog) {
      openDialog(mixer, flags.dialog)
      if (flags.poke) {
        const action = flags.poke
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
          poke(mixer, action)

          return GLib.SOURCE_REMOVE
        })
      }
    }
    if (flags.rail) {
      mixer.dev.openRail()
    }
    if (flags.menu) {
      openMenuFor(mixer, flags.menu)
    }
    if (flags.tooltip) {
      showTooltipFor(mixer, flags.tooltip)
    }
    if (flags.drag) {
      demoDrag(mixer, flags.drag)
    }
    if (flags.error) {
      demoError(mixer, flags.error)
    }
    if (flags.move) {
      demoMove(mixer, flags.move)
    }
  }

  if (!flags.screenshot) {
    afterState()

    return
  }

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
        savePng(mixer.window, target)
        print(`sid-mixer: wrote ${target}`)
      } catch (error) {
        // The very first frame can still be unrealised on a cold start: retry a few times.
        if (++attempts < 20) {
          return GLib.SOURCE_CONTINUE
        }
        printerr(`sid-mixer: screenshot failed: ${String(error)}`)
      }
      quit()

      return GLib.SOURCE_REMOVE
    })
  }
  let started = false
  mixer.client.onState((state) => {
    if (state) {
      if (!started) {
        started = true
        idle(afterState)
      }
      take()
    }
  })
  // The first real state is what gets captured. Only without a daemon (or one that never answers) the daemon-down or
  // loading screen is shot, after a hard timeout.
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10000, () => {
    take()

    return GLib.SOURCE_REMOVE
  })
}
