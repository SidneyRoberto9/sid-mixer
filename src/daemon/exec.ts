import Gio from "gi://Gio"
import GLib from "gi://GLib"

export type Result = { ok: boolean; out: string; err: string }

const DEFAULT_TIMEOUT_MS = 5000

const failed = (error: unknown): Result => ({ ok: false, out: "", err: String(error) })

// argv array only: nothing here ever goes through a shell. LC_ALL=C keeps tool messages in English,
// so callers can recognise them (e.g. pw-link's "File exists"). A tool that does not finish in `timeoutMs`
// is killed and reported as a failed Result (callers only ever look at `ok`), so a hung pw-* tool cannot stall a pass.
export const run = (argv: string[], timeoutMs: number = DEFAULT_TIMEOUT_MS): Promise<Result> =>
  new Promise((resolve) => {
    try {
      const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
      })
      launcher.setenv("LC_ALL", "C", true)
      const proc = launcher.spawnv(argv)
      let timedOut = false
      const killer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
        timedOut = true
        proc.force_exit()
        return GLib.SOURCE_REMOVE
      })
      proc.communicate_utf8_async(null, null, (_source, res) => {
        if (!timedOut) {
          GLib.source_remove(killer)
        }
        let result: Result
        try {
          const [, out, err] = proc.communicate_utf8_finish(res)
          result = { ok: proc.get_successful(), out, err }
        } catch (error) {
          result = failed(error)
        }
        resolve(timedOut ? failed(`${argv[0]} timed out after ${timeoutMs} ms`) : result)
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
