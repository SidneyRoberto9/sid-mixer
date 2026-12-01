import GLib from "gi://GLib"
import GLibUnix from "gi://GLibUnix"
import System from "system"
import type { BusKind, DeviceDirection, OrderGroup } from "../core/types.js"
import { type Method, publish, type Service } from "./dbus.js"
import { Mixer } from "./mixer.js"
import { Store } from "./store.js"

const SIGINT = 2
const SIGTERM = 15
const SHUTDOWN_TIMEOUT_MS = 8000

let service: Service | null = null
const mixer = new Mixer(new Store(), {
  state: (json) => service?.emit("StateChanged", json),
  levels: (json) => service?.emit("Levels", json),
  error: (targetId, message) => service?.emit("Error", targetId, message),
})

// One line per D-Bus method of shared/io.github.sidneyroberto9.SidMixer.xml; all logic lives in Mixer and core/.
const methods: Record<string, Method> = {
  GetState: () => mixer.stateJson(),
  ListDevices: (direction: DeviceDirection) => mixer.listDevices(direction),
  SetRoute: (sourceId: string, busId: string, on: boolean) => mixer.setRoute(sourceId, busId, on),
  SetVolume: (targetId: string, percent: number) => mixer.setVolume(targetId, percent),
  SetMute: (targetId: string, muted: boolean) => mixer.setMute(targetId, muted),
  CreateBus: (kind: BusKind, devicePwName: string, alias: string) => mixer.createBus(kind, devicePwName, alias),
  RemoveBus: (busId: string) => mixer.removeBus(busId),
  Rename: (targetId: string, name: string) => mixer.rename(targetId, name),
  ChangeDevice: (targetId: string, pwName: string) => mixer.changeDevice(targetId, pwName),
  SetDelay: (busId: string, ms: number) => mixer.setDelay(busId, ms),
  Reorder: (group: OrderGroup, ids: string[]) => mixer.reorder(group, ids),
  SetPinned: (targetId: string, pinned: boolean) => mixer.setPinned(targetId, pinned),
  SetHidden: (targetId: string, hidden: boolean) => mixer.setHidden(targetId, hidden),
  SetRememberRoutes: (sourceId: string, remember: boolean) => mixer.setRememberRoutes(sourceId, remember),
  MakeDefaultOutput: () => mixer.makeDefaultOutput(),
  ReleaseDefaultOutput: () => mixer.releaseDefaultOutput(),
  SetDefaultMic: (id: string) => mixer.setDefaultMic(id),
  SetAutostart: (on: boolean) => mixer.setAutostart(on),
  FirstRunSetup: (devicePwName: string) => mixer.firstRunSetup(devicePwName),
  SubscribeLevels: (on: boolean, sender: string) => mixer.subscribeLevels(on, sender),
  PlayTestBeep: () => mixer.playTestBeep(),
  MoveAppInput: (appSourceId: string, sourcePwName: string) => mixer.moveAppInput(appSourceId, sourcePwName),
}

const loop = new GLib.MainLoop(null, false)
let stopping = false

// SIGTERM/SIGINT: hand GNOME its previous default output/mic back, stop the loopbacks, exit 0.
const stop = async (): Promise<void> => {
  if (stopping) {
    return
  }
  stopping = true
  console.log("sid-mixerd: stopping")
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, SHUTDOWN_TIMEOUT_MS, () => {
    console.log("sid-mixerd: shutdown timed out")
    System.exit(0)
    return GLib.SOURCE_REMOVE
  })
  try {
    await mixer.shutdown()
  } catch (error) {
    console.log(`sid-mixerd: shutdown failed: ${error}`)
  }
  loop.quit()
}

for (const signum of [SIGTERM, SIGINT]) {
  GLibUnix.signal_add_full(GLib.PRIORITY_DEFAULT, signum, () => {
    stop()
    return GLib.SOURCE_REMOVE
  })
}

publish(methods, {
  onAcquired: (acquired) => {
    service = acquired
    mixer.start()
    console.log("sid-mixerd: started")
  },
  onLost: (connection) => {
    // Another sid-mixerd owns the name: leave quietly (exit 0, so systemd does not restart-loop).
    console.log(connection === null ? "sid-mixerd: no session bus" : "sid-mixerd: already running")
    System.exit(connection === null ? 1 : 0)
  },
})

loop.run()
