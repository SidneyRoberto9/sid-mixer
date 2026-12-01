import Gio from "gi://Gio"
import GLib from "gi://GLib"
import System from "system"
import { validateVolume } from "../src/core/config.js"
import {
  BUS_NAME,
  type BusKind,
  type DeviceDirection,
  type DeviceListItem,
  type Levels,
  OBJECT_PATH,
  type OrderGroup,
  type State,
  type StateBus,
  type StateSource,
} from "../src/core/types.js"

// Stand-in for sid-mixerd: serves a fixture on the real bus name so the app and the extension
// can be built and screenshotted without PipeWire. Usage: gjs -m dist/tests/fake-daemon.js <state.json>

const root = GLib.path_get_dirname(
  GLib.path_get_dirname(GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]))
)
const decoder = new TextDecoder()
const readText = (path: string): string => decoder.decode(GLib.file_get_contents(path)[1])

const fixture = System.programArgs[0]
if (!fixture) {
  throw new Error("usage: gjs -m dist/tests/fake-daemon.js <path/to/state.json>")
}

const xml = readText(GLib.build_filenamev([root, "shared", `${BUS_NAME}.xml`]))
const state = JSON.parse(readText(fixture)) as State

const DEVICES: Record<DeviceDirection, { pwName: string; name: string; bluetooth: boolean; off?: boolean }[]> = {
  output: [
    { pwName: "alsa_output.usb-Kingston_HyperX_Cloud_II-00.analog-stereo", name: "HyperX Cloud II", bluetooth: false },
    { pwName: "alsa_output.usb-EDIFIER_R1280DB-00.analog-stereo", name: "Edifier R1280DB", bluetooth: false },
    { pwName: "alsa_output.pci-0000_01_00.1.hdmi-stereo", name: "LG OLED", bluetooth: false },
    { pwName: "alsa_output.pci-0000_00_1f.3.analog-stereo", name: "Áudio interno · Analógico", bluetooth: false },
    { pwName: "bluez_output.4C_87_5D_11_22_33.1", name: "JBL Go 3", bluetooth: true },
    { pwName: "bluez_output.38_18_4C_AA_BB_CC.1", name: "Sony WH-1000XM4", bluetooth: true },
    { pwName: "bluez_output.00_11_22_33_44_55.1", name: "EDIFIER W800BT Plus", bluetooth: true },
    { pwName: "bluez_output.A0_B1_C2_D3_E4_F5.1", name: "Galaxy Buds2", bluetooth: true, off: true },
  ],
  input: [
    {
      pwName: "alsa_input.usb-Blue_Microphones_Yeti_Stereo_Microphone_REV8-00.analog-stereo",
      name: "Microfone Blue Yeti",
      bluetooth: false,
    },
    { pwName: "alsa_input.usb-Focusrite_Scarlett_2i2_USB-00.analog-stereo", name: "Shure SM7B", bluetooth: false },
    {
      pwName: "alsa_input.usb-FIFINE_Microphone_K669B-00.analog-stereo",
      name: "Fifine K669B USB Microphone Analog Stereo",
      bluetooth: false,
      off: true,
    },
  ],
}

const NOT_FOUND = "Esse item não existe mais."
const round1 = (n: number): number => Math.round(n * 10) / 10
const findSource = (id: string): StateSource | undefined => state.sources.find((s) => s.id === id)
const findBus = (id: string): StateBus | undefined => state.buses.find((b) => b.id === id)
const need = <T>(value: T | undefined): T => {
  if (value === undefined) {
    throw new Error(NOT_FOUND)
  }

  return value
}

const validateAlias = (busId: string, alias: string): void => {
  const key = alias.replace(/\s+/g, "").toLowerCase()
  const clash = state.buses.find(
    (b) => b.id !== busId && key !== "" && b.alias.replace(/\s+/g, "").toLowerCase() === key
  )
  if (clash) {
    throw new Error(`${clash.id} já se chama ${clash.alias}. Escolha outro nome.`)
  }
}

const setAlias = (bus: StateBus, alias: string): void => {
  bus.alias = alias.trim()
  bus.label = bus.alias ? `${bus.id} · ${bus.alias}` : bus.id
}

const levelsTimer = { id: 0, subscribers: 0 }
let emitter: Gio.DBusExportedObject

const emit = (signal: string, json: string): void => {
  emitter.emit_signal(signal, new GLib.Variant("(s)", [json]))
}

const commit = (): void => {
  for (const source of state.sources) {
    source.isDefaultMic = source.kind === "mic" && source.id === state.defaultMic
  }
  for (const bus of state.buses) {
    bus.isDefaultMic = bus.id === state.defaultMic
    bus.sourcesCount = state.sources.filter((s) => s.kind !== "system" && s.routes[bus.id] === "on").length
  }
  emit("StateChanged", JSON.stringify(state))
}

const createBus = (kind: BusKind, devicePwName: string, alias: string): string => {
  const prefix = kind === "hardware" ? "A" : "B"
  const taken = new Set(state.buses.map((b) => b.id))
  let n = 1
  while (taken.has(`${prefix}${n}`)) {
    n++
  }
  if (n > 9) {
    throw new Error(`Limite de 9 barramentos ${kind === "hardware" ? "físicos" : "virtuais"}`)
  }

  const id = `${prefix}${n}`
  validateAlias(id, alias)
  let device: StateBus["device"] = null
  if (kind === "hardware") {
    const found = need(DEVICES.output.find((d) => d.pwName === devicePwName))
    const used = state.buses.find((b) => b.device?.pwName === devicePwName)
    if (used) {
      throw new Error(`Essa saída já é ${used.id}`)
    }

    device = {
      pwName: found.pwName,
      name: found.name,
      bluetooth: found.bluetooth,
      profile: found.bluetooth ? "a2dp" : null,
      rate: 48000,
      latencyMs: null,
    }
  }

  const bus: StateBus = {
    id,
    kind,
    alias: "",
    label: id,
    device,
    connected: true,
    muted: false,
    volume: 100,
    delayMs: 0,
    suggestedDelayMs: null,
    isDefaultMic: false,
    pinned: false,
    sourcesCount: 0,
    warning: null,
    rateNote: null,
  }
  setAlias(bus, alias)
  state.buses.push(bus)
  state.order.buses.push(id)
  for (const source of state.sources) {
    source.routes[id] = "off"
  }

  return id
}

const remove = <T>(list: T[], keep: (item: T) => boolean): void => {
  list.splice(0, list.length, ...list.filter(keep))
}

const fakeLevels = (): Levels => {
  const t = GLib.get_monotonic_time() / 1e6
  const levels: Levels = {}
  for (const target of [...state.sources, ...state.buses]) {
    let hash = 0
    for (const ch of target.id) {
      hash = (hash * 31 + ch.charCodeAt(0)) % 9973
    }

    const left = -31.5 + 28.5 * Math.sin(t * (0.3 + (hash % 5) / 10) + hash)
    levels[target.id] = target.connected ? [round1(left), round1(Math.max(-60, left - 2))] : [-120, -120]
  }

  return levels
}

const dbus = {
  GetState: (): string => JSON.stringify(state),

  ListDevices: (direction: DeviceDirection): string => {
    const rank = { free: 0, taken: 1, off: 2 }
    const items: DeviceListItem[] = DEVICES[direction].map((d) => {
      const bus = state.buses.find((b) => b.device?.pwName === d.pwName)

      return {
        pwName: d.pwName,
        name: d.name,
        bluetooth: d.bluetooth,
        state: d.off ? "off" : bus ? "taken" : "free",
        takenBy: bus?.id ?? null,
      }
    })

    return JSON.stringify(items.sort((a, b) => rank[a.state] - rank[b.state]))
  },

  SetRoute: (sourceId: string, busId: string, on: boolean): void => {
    const source = need(findSource(sourceId))
    if (need(findBus(busId)).connected) {
      source.routes[busId] = on ? "on" : "off"
    }
    commit()
  },

  SetVolume: (targetId: string, percent: number): void => {
    validateVolume(percent)
    need(findSource(targetId) ?? findBus(targetId)).volume = percent
    commit()
  },

  SetMute: (targetId: string, muted: boolean): void => {
    need(findSource(targetId) ?? findBus(targetId)).muted = muted
    commit()
  },

  CreateBus: (kind: BusKind, devicePwName: string, alias: string): string => {
    const id = createBus(kind, devicePwName, alias)
    commit()

    return id
  },

  RemoveBus: (busId: string): void => {
    need(findBus(busId))
    remove(state.buses, (b) => b.id !== busId)
    remove(state.order.buses, (id) => id !== busId)
    for (const source of state.sources) {
      delete source.routes[busId]
    }
    if (state.defaultMic === busId) {
      state.defaultMic = null
    }
    if (state.buses.every((b) => b.kind !== "hardware")) {
      state.isDefaultOutput = false
    }
    commit()
  },

  Rename: (targetId: string, name: string): void => {
    const source = findSource(targetId)
    if (source) {
      source.name = name.trim() || source.originalName
    } else {
      const bus = need(findBus(targetId))
      validateAlias(bus.id, name)
      setAlias(bus, name)
    }
    commit()
  },

  ChangeDevice: (targetId: string, pwName: string): void => {
    const bus = findBus(targetId)
    const found = DEVICES.output.find((d) => d.pwName === pwName)
    if (bus?.device && found) {
      Object.assign(bus.device, {
        pwName,
        name: found.name,
        bluetooth: found.bluetooth,
        profile: found.bluetooth ? "a2dp" : null,
      })
    }
    commit()
  },

  SetDelay: (busId: string, ms: number): void => {
    const bus = need(findBus(busId))
    if (bus.kind !== "hardware") {
      throw new Error("Atraso só existe em barramento físico")
    }
    if (ms > 1000) {
      throw new Error("O máximo é 1000 ms. Acima disso o som fica visivelmente fora do vídeo.")
    }

    bus.delayMs = Math.round(ms / 10) * 10
    commit()
  },

  Reorder: (group: OrderGroup, ids: string[]): void => {
    const current = state.order[group]
    state.order[group] = [...ids.filter((id) => current.includes(id)), ...current.filter((id) => !ids.includes(id))]
    commit()
  },

  SetPinned: (targetId: string, pinned: boolean): void => {
    need(findSource(targetId) ?? findBus(targetId)).pinned = pinned
    commit()
  },

  SetHidden: (targetId: string, hidden: boolean): void => {
    need(findSource(targetId)).hidden = hidden
    commit()
  },

  SetRememberRoutes: (sourceId: string, remember: boolean): void => {
    need(findSource(sourceId)).rememberRoutes = remember
    commit()
  },

  MakeDefaultOutput: (): void => {
    if (!state.buses.some((b) => b.kind === "hardware" && b.connected)) {
      throw new Error("Conecte uma saída física antes de usar o sid-mixer como padrão")
    }

    state.isDefaultOutput = true
    commit()
  },

  ReleaseDefaultOutput: (): void => {
    state.isDefaultOutput = false
    commit()
  },

  MoveAppInput: (appSourceId: string, sourcePwName: string): void => {
    need(DEVICES.input.find((d) => d.pwName === sourcePwName && !d.off))
    for (const bus of state.buses) {
      if (bus.warning?.appSourceId === appSourceId) {
        bus.warning = null
      }
    }
    commit()
  },

  SetDefaultMic: (id: string): void => {
    if (/^[AB][1-9]$/.test(id)) {
      const bus = findBus(id)
      if (!bus) {
        throw new Error("Barramento inexistente")
      }
      if (bus.kind !== "virtual") {
        throw new Error("Só microfone ou barramento virtual pode ser o microfone principal")
      }
    } else {
      const source = findSource(id)
      if (!source) {
        throw new Error("Fonte inexistente")
      }
      if (source.kind !== "mic") {
        throw new Error("Só microfone ou barramento virtual pode ser o microfone principal")
      }
      if (!source.connected) {
        throw new Error("Esse microfone não está mais disponível.")
      }
    }

    state.defaultMic = id
    commit()
  },

  SetAutostart: (on: boolean): void => {
    state.autostart = on
    commit()
  },

  FirstRunSetup: (devicePwName: string): void => {
    const id = createBus("hardware", devicePwName, "")
    state.firstRun = false
    state.isDefaultOutput = true
    need(findSource("system")).routes[id] = "on"
    commit()
  },

  SubscribeLevels: (on: boolean): void => {
    levelsTimer.subscribers = Math.max(0, levelsTimer.subscribers + (on ? 1 : -1))
    if (levelsTimer.subscribers > 0 && levelsTimer.id === 0) {
      levelsTimer.id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 33, () => {
        emit("Levels", JSON.stringify(fakeLevels()))

        return GLib.SOURCE_CONTINUE
      })
    } else if (levelsTimer.subscribers === 0 && levelsTimer.id !== 0) {
      GLib.source_remove(levelsTimer.id)
      levelsTimer.id = 0
    }
  },

  PlayTestBeep: (): void => {},
}

const loop = new GLib.MainLoop(null, false)
emitter = Gio.DBusExportedObject.wrapJSObject(xml, dbus)

// Gio.bus_own_name takes JS functions at runtime, but the generated typings ask for GObject.Closure.
Gio.bus_own_name(
  Gio.BusType.SESSION,
  BUS_NAME,
  Gio.BusNameOwnerFlags.NONE,
  ((connection: Gio.DBusConnection) => emitter.export(connection, OBJECT_PATH)) as never,
  (() => print(`fake sid-mixerd owns ${BUS_NAME} with ${fixture}`)) as never,
  (() => {
    printerr(`could not own ${BUS_NAME}`)
    loop.quit()
  }) as never
)
loop.run()
