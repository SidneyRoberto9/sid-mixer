import Gio from "gi://Gio"
import GLib from "gi://GLib"
import { loadConfig } from "../core/config.js"
import type { Config } from "../core/types.js"

const SAVE_DELAY_MS = 500

// $XDG_CONFIG_HOME/sid-mixer/config.json (GLib honours XDG_CONFIG_HOME).
export const configPath = (): string => GLib.build_filenamev([GLib.get_user_config_dir(), "sid-mixer", "config.json"])

const readText = (path: string): string | null => {
  try {
    const [ok, bytes] = GLib.file_get_contents(path)
    return ok ? new TextDecoder().decode(bytes) : null
  } catch {
    return null
  }
}

export class Store {
  private current: Config
  private timer = 0

  constructor(private readonly path: string = configPath()) {
    this.current = loadConfig(readText(path))
  }

  get config(): Config {
    return this.current
  }

  set(next: Config): void {
    this.current = next
    if (this.timer === 0) {
      this.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SAVE_DELAY_MS, () => {
        this.timer = 0
        this.write()
        return GLib.SOURCE_REMOVE
      })
    }
  }

  // Writes now, e.g. on shutdown, instead of waiting for the debounce.
  flush(): void {
    if (this.timer !== 0) {
      GLib.source_remove(this.timer)
      this.timer = 0
      this.write()
    }
  }

  private write(): void {
    try {
      GLib.mkdir_with_parents(GLib.path_get_dirname(this.path), 0o755)
      // replace_contents writes a temp file and renames it over the target: atomic.
      Gio.File.new_for_path(this.path).replace_contents(
        JSON.stringify(this.current, null, 2),
        null,
        false,
        Gio.FileCreateFlags.REPLACE_DESTINATION,
        null
      )
    } catch (error) {
      console.log(`sid-mixerd: could not write ${this.path}: ${error}`)
    }
  }
}
