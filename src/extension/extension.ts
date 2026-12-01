import { Extension } from "resource:///org/gnome/shell/extensions/extension.js"
import * as Main from "resource:///org/gnome/shell/ui/main.js"
import { startDevShot } from "./devShot.js"
import { clearIconCache } from "./icons.js"
import { Indicator } from "./indicator.js"

export default class SidMixerExtension extends Extension {
  private indicator: Indicator | null = null
  private stopShot: (() => void) | null = null

  enable(): void {
    this.indicator = new Indicator()
    Main.panel.addToStatusArea(this.uuid, this.indicator.button, 0, "right")
    this.indicator.start()
    this.stopShot = startDevShot(this.indicator.button)
  }

  disable(): void {
    this.stopShot?.()
    this.stopShot = null
    this.indicator?.destroy()
    this.indicator = null
    clearIconCache()
  }
}
