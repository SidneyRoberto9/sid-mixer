import GLib from "gi://GLib"
import { Extension } from "resource:///org/gnome/shell/extensions/extension.js"
import * as Main from "resource:///org/gnome/shell/ui/main.js"
import { clearIconCache } from "./icons.js"
import { Indicator } from "./indicator.js"

export default class WhismurExtension extends Extension {
  private indicator: Indicator | null = null
  private stopShot: (() => void) | null = null

  enable(): void {
    this.indicator = new Indicator()
    Main.panel.addToStatusArea(this.uuid, this.indicator.button, 0, "right")
    this.indicator.start()
    this.loadDevShot(this.indicator)
  }

  disable(): void {
    this.stopShot?.()
    this.stopShot = null
    this.indicator?.destroy()
    this.indicator = null
    clearIconCache()
  }

  // Screenshot hook for README and review images. devShot.js is not part of the shipped extension: it is only
  // imported, and only when WHISMUR_SCREENSHOT is set, so a normal session never looks for it.
  private loadDevShot(indicator: Indicator): void {
    if (!GLib.getenv("WHISMUR_SCREENSHOT")) {
      return
    }
    import("./devShot.js")
      .then((devShot) => {
        if (this.indicator === indicator) {
          this.stopShot = devShot.startDevShot(indicator.button)
        }
      })
      .catch((error: unknown) => {
        // biome-ignore lint/suspicious/noConsole: extensions report failures to the shell journal
        console.error(`whismur: screenshot hook not loaded: ${error}`)
      })
  }
}
