// Stand-in for a UI client: subscribes to Levels for a few seconds and prints the loudest peak per target.
// Usage (inside the same session bus as the daemon): gjs -m tests/integration/levels-probe.js [seconds]
import Gio from "gi://Gio"
import GLib from "gi://GLib"
import System from "system"

const BUS = "io.github.sidneyroberto9.SidMixer"
const seconds = Number(System.programArgs[0] ?? 3)
const peaks = {}
const loop = new GLib.MainLoop(null, false)
const proxy = Gio.DBusProxy.new_for_bus_sync(
  Gio.BusType.SESSION,
  Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES,
  null,
  BUS,
  "/io/github/sidneyroberto9/SidMixer",
  BUS,
  null
)

proxy.connect("g-signal", (_proxy, _sender, signal, params) => {
  if (signal !== "Levels") {
    return
  }
  const [json] = params.deepUnpack()
  for (const [id, [left, right]] of Object.entries(JSON.parse(json))) {
    peaks[id] = Math.max(peaks[id] ?? -120, left, right)
  }
})
proxy.call_sync("SubscribeLevels", new GLib.Variant("(b)", [true]), Gio.DBusCallFlags.NONE, -1, null)
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
  print(JSON.stringify(peaks))
  loop.quit()
  return GLib.SOURCE_REMOVE
})
// Exits without unsubscribing on purpose: the daemon must notice the vanished bus name.
loop.run()
