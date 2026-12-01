import Gio from "gi://Gio"
import GLib from "gi://GLib"

export type Result = { ok: boolean; out: string; err: string }

const failed = (error: unknown): Result => ({ ok: false, out: "", err: String(error) })

// argv array only: nothing here ever goes through a shell. LC_ALL=C keeps tool messages in English,
// so callers can recognise them (e.g. pw-link's "File exists").
export const run = (argv: string[]): Promise<Result> =>
  new Promise((resolve) => {
    try {
      const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
      })
      launcher.setenv("LC_ALL", "C", true)
      const proc = launcher.spawnv(argv)
      proc.communicate_utf8_async(null, null, (_source, res) => {
        try {
          const [, out, err] = proc.communicate_utf8_finish(res)
          resolve({ ok: proc.get_successful(), out, err })
        } catch (error) {
          resolve(failed(error))
        }
      })
    } catch (error) {
      resolve(failed(error))
    }
  })

export const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve()
      return GLib.SOURCE_REMOVE
    })
  })
