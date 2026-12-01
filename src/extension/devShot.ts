import Gio from "gi://Gio"
import GLib from "gi://GLib"
import Shell from "gi://Shell"
import * as Main from "resource:///org/gnome/shell/ui/main.js"
import type * as PanelMenu from "resource:///org/gnome/shell/ui/panelMenu.js"

// Development hook for README and review screenshots. Inert unless SID_MIXER_SCREENSHOT (a file path) is set in the
// gnome-shell environment: ~1.5 s after enable it opens the popover, waits 700 ms, saves the top-right corner
// (panel + popover) to that path with Shell.Screenshot, then closes the popover.
const OPEN_DELAY_MS = 1500
const SETTLE_MS = 700
const AREA_WIDTH = 480
const BOTTOM_PAD = 8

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

  const capture = (): void => {
    const monitor = Main.layoutManager.primaryMonitor
    const [, top] = button.menu.actor.get_transformed_position()
    const height = Math.ceil(top + button.menu.actor.get_height() + BOTTOM_PAD)
    const right = (monitor?.x ?? 0) + (monitor?.width ?? global.screen_width)
    const x = Math.max(0, right - AREA_WIDTH)
    const stream = Gio.File.new_for_path(path).replace(null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null)
    const shooter = new Shell.Screenshot()
    shooter.screenshot_area(x, 0, right - x, Math.min(height, global.screen_height), stream, (_source, result) => {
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

  wait(OPEN_DELAY_MS, () => {
    button.menu.open(false)
    wait(SETTLE_MS, capture)
  })

  return () => {
    if (timerId !== 0) {
      GLib.source_remove(timerId)
      timerId = 0
    }
  }
}
