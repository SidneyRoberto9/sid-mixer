import type Clutter from "gi://Clutter"
import Gio from "gi://Gio"
import GLib from "gi://GLib"
import Shell from "gi://Shell"
import St from "gi://St"
import * as Main from "resource:///org/gnome/shell/ui/main.js"
import type * as PanelMenu from "resource:///org/gnome/shell/ui/panelMenu.js"

// Development hook for README and review screenshots. Inert unless SID_MIXER_SCREENSHOT (a file path) is set in the
// gnome-shell environment: ~1.5 s after enable it hides the overview, opens the popover, waits 3 s for the meters of a
// real daemon to get data, saves the top-right corner (panel + popover) to that path with Shell.Screenshot, then closes
// the popover. With SID_MIXER_SCREENSHOT_STAGE=1 it first waits for an app window (the mixer, started by the caller),
// moves every window to the top-left and saves the whole screen instead, popover open on top (the README hero).
const OPEN_DELAY_MS = 1500
const OVERVIEW_HIDE_MS = 800
const SETTLE_MS = 3000
const AREA_WIDTH = 480
const BOTTOM_PAD = 8
const WINDOW_POLL_MS = 300
const WINDOW_POLL_TRIES = 100
const STAGE_WINDOW_X = 24
const STAGE_WINDOW_Y = 64

// With SID_MIXER_SCREENSHOT_SELECTOR=1 it also clicks the "Microfone principal" row, so the capture shows its list open.
const findByClass = (actor: Clutter.Actor, name: string): St.Button | null => {
  if (actor instanceof St.Button && actor.has_style_class_name(name)) {
    return actor
  }
  for (const child of actor.get_children()) {
    const found = findByClass(child, name)
    if (found) {
      return found
    }
  }

  return null
}

const report = (message: string): void => {
  // biome-ignore lint/suspicious/noConsole: dev-only hook, reports to the shell journal
  console.log(`sid-mixer devShot: ${message}`)
}

export const startDevShot = (button: PanelMenu.Button): (() => void) | null => {
  const path = GLib.getenv("SID_MIXER_SCREENSHOT")
  if (!path) {
    return null
  }

  let timerId = 0
  const wait = (ms: number, then: () => void): void => {
    timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      timerId = 0
      then()
      return GLib.SOURCE_REMOVE
    })
  }

  const stage = GLib.getenv("SID_MIXER_SCREENSHOT_STAGE") === "1"

  const capture = (): void => {
    const monitor = Main.layoutManager.primaryMonitor
    const [, top] = button.menu.actor.get_transformed_position()
    const popoverHeight = Math.ceil(top + button.menu.actor.get_height() + BOTTOM_PAD)
    const right = (monitor?.x ?? 0) + (monitor?.width ?? global.screen_width)
    const x = stage ? (monitor?.x ?? 0) : Math.max(0, right - AREA_WIDTH)
    const height = stage ? global.screen_height : Math.min(popoverHeight, global.screen_height)
    const stream = Gio.File.new_for_path(path).replace(null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null)
    const shooter = new Shell.Screenshot()
    shooter.screenshot_area(x, 0, right - x, height, stream, (_source, result) => {
      try {
        shooter.screenshot_area_finish(result)
        report(`saved ${path}`)
      } catch (error) {
        report(`failed: ${error}`)
      }
      stream.close(null)
      button.menu.close(false)
    })
  }

  const open = (): void => {
    Main.overview.hide()
    wait(OVERVIEW_HIDE_MS, () => {
      if (stage) {
        for (const actor of global.get_window_actors()) {
          actor.meta_window.move_frame(true, STAGE_WINDOW_X, STAGE_WINDOW_Y)
        }
      }
      button.menu.open(false)
      if (GLib.getenv("SID_MIXER_SCREENSHOT_SELECTOR") === "1") {
        wait(OVERVIEW_HIDE_MS, () => {
          findByClass(button.menu.actor, "sid-mixer-select")?.emit("clicked", 1)
          wait(SETTLE_MS, capture)
        })
        return
      }
      wait(SETTLE_MS, capture)
    })
  }

  const whenWindowMapped = (tries: number): void => {
    if (global.get_window_actors().length > 0 || tries >= WINDOW_POLL_TRIES) {
      open()
      return
    }
    wait(WINDOW_POLL_MS, () => whenWindowMapped(tries + 1))
  }

  wait(OPEN_DELAY_MS, () => (stage ? whenWindowMapped(0) : open()))

  return () => {
    if (timerId !== 0) {
      GLib.source_remove(timerId)
      timerId = 0
    }
  }
}
