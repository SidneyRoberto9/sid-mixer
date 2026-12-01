import Gio from "gi://Gio"
import GLib from "gi://GLib"
import { isCorruptConfig, loadConfig } from "../core/config.js"
import type { Config } from "../core/types.js"

const SAVE_DELAY_MS = 500
const RETRY_MS = 5000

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
    const text = readText(path)
    if (isCorruptConfig(text)) {
      this.setAside()
    }
    this.current = loadConfig(text)
  }

  get config(): Config {
    return this.current
  }

  set(next: Config): void {
    this.current = next
    this.arm(SAVE_DELAY_MS)
  }

  // Writes now, e.g. on shutdown, instead of waiting for the debounce.
  flush(): void {
    if (this.timer !== 0) {
      GLib.source_remove(this.timer)
      this.timer = 0
      this.write()
    }
  }

  private arm(ms: number): void {
    if (this.timer === 0) {
      this.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        this.timer = 0
        this.write()
        return GLib.SOURCE_REMOVE
      })
    }
  }

  // The first save would overwrite a file that could not be read: keep it as config.json.bad for the user.
  private setAside(): void {
    const bad = `${this.path}.bad`
    try {
      Gio.File.new_for_path(this.path).move(Gio.File.new_for_path(bad), Gio.FileCopyFlags.OVERWRITE, null, null)
      console.log(`sid-mixerd: ${this.path} is unreadable, moved to ${bad}; starting with defaults`)
    } catch (error) {
      console.log(`sid-mixerd: ${this.path} is unreadable and could not be moved to ${bad}: ${error}`)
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
      console.log(`sid-mixerd: could not write ${this.path}, retrying: ${error}`)
      this.arm(RETRY_MS)
    }
  }
}
