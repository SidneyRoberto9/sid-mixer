import type { RouteState, State, StateBus, StateSource } from "../core/types.js"
import { MAX_VOLUME_PERCENT, percentToPosition, positionToPercent } from "./format.js"

// Pure helpers shared by the popover widgets: State in, plain view data out (no gi:// imports).

export type IconName =
  | "sliders"
  | "micoff"
  | "alert"
  | "mic"
  | "headphones"
  | "speaker"
  | "volume"
  | "mute"
  | "system"
  | "virtual"
  | "bluetooth"
  | "app"
  | "more"
  | "chevron"
  | "chevronup"
  | "check"

export type ToggleModel = { busId: string; state: RouteState }

export type RowModel = {
  key: string
  targetId: string
  title: string
  detail: string
  caption: string | null
  icon: IconName
  micMute: boolean
  volume: number
  muted: boolean
  connected: boolean
  // The mic or bus that is the main microphone: the row shows the "principal" badge.
  principal: boolean
  // False: the row only names something (no fader, no mute), e.g. a default output sid-mixer does not control.
  controls: boolean
  toggles: ToggleModel[]
}

export type MicOption = {
  id: string
  label: string
  detail: string | null
  icon: "mic" | "virtual"
  checked: boolean
  disabled: boolean
  group: "microfones" | "barramentos virtuais"
}

// The compact "Microfone principal · <current>" row of the entrada section and the list it opens.
export type MicSelector = { title: string; current: string; options: MicOption[] }

export type Section = { label: string | null; selector: MicSelector | null; rows: RowModel[] }

export type PopoverModel = {
  mode: "rows" | "fallback"
  header: string
  sections: Section[]
  // together: outputs Som do sistema plays on at once, counted only while the system row is on screen.
  stats: { sources: number; playing: number; together: number }
}

export type PanelState = "normal" | "micmuted" | "error"

// Meter fill (0..1): the accent/warn border of the Doop Meter sits at 78 %, clip at 94 %, 0 dBFS = 94 %.
export const levelToFrac = (db: number): number => Math.min(1, Math.max(0, 0.94 + db * (0.16 / 6)))

export const FADER_THUMB_WIDTH = 12
export const FADER_THUMB_HEIGHT = 16
export const FADER_TRACK_HEIGHT = 4
export const FADER_NOTCH_HEIGHT = 6
export const VOLUME_HOLD_MS = 300

const SEND_INTERVAL_MS = 50
const NORMAL_VOLUME_POSITION = percentToPosition(100)
const STEPS = { arrow: 1, scroll: 1, "shift-scroll": 5, page: 10 } as const

const clampPercent = (percent: number): number => Math.max(0, Math.min(MAX_VOLUME_PERCENT, percent))

export const steppedVolume = (percent: number, direction: -1 | 1, input: keyof typeof STEPS): number =>
  clampPercent(percent + direction * STEPS[input])

const thumbTravel = (width: number): number => Math.max(0, width - FADER_THUMB_WIDTH)

export const faderPositionAt = (x: number, width: number): number => {
  const travel = thumbTravel(width)
  const position = travel > 0 ? (x - FADER_THUMB_WIDTH / 2) / travel : 0
  return percentToPosition(clampPercent(positionToPercent(position)))
}

export const faderGeometry = (width: number, height: number, position: number) => {
  const travel = thumbTravel(width)
  const inset = FADER_THUMB_WIDTH / 2
  const centre = inset + travel * position
  const boundary = inset + travel * NORMAL_VOLUME_POSITION
  return {
    thumbX: centre - inset,
    thumbY: (height - FADER_THUMB_HEIGHT) / 2,
    trackY: (height - FADER_TRACK_HEIGHT) / 2,
    notchX: Math.round(boundary - 0.5),
    notchY: (height - FADER_NOTCH_HEIGHT) / 2,
    normalWidth: position > 0 ? Math.min(centre, boundary) : 0,
    warnX: boundary,
    warnWidth: Math.max(0, centre - boundary),
  }
}

export const volumeSendDelay = (now: number, lastSentAt: number): number =>
  Math.max(0, Math.ceil(lastSentAt + SEND_INTERVAL_MS - now))

const routedBuses = (source: StateSource, buses: StateBus[]): StateBus[] =>
  buses.filter((bus) => source.routes[bus.id] === "on")

const orderedBuses = (state: State): StateBus[] =>
  state.order.buses.flatMap((id) => state.buses.find((bus) => bus.id === id) ?? [])

const KIND_LABEL = { system: "sistema", mic: "mic", virtual: "virtual", app: "app" } as const
const SOURCE_ICON = { system: "system", mic: "mic", virtual: "virtual", app: "app" } as const
const HEADPHONES = /fone|head|buds|airpod|cloud|wh-|xm\d/i

const busIcon = (bus: StateBus): IconName =>
  bus.kind === "virtual"
    ? "virtual"
    : HEADPHONES.test(`${bus.alias} ${bus.device?.name ?? ""}`)
      ? "headphones"
      : "speaker"

const toggles = (source: StateSource, buses: StateBus[]): ToggleModel[] =>
  buses.map((bus) => ({ busId: bus.id, state: source.routes[bus.id] ?? "off" }))

// From this many outputs the system row lists them in a caption and the footer counts them.
const CAPTION_FROM = 3

const systemDetail = (on: StateBus[]): { detail: string; caption: string | null } => {
  if (on.length === 0) {
    return { detail: "sem saída", caption: null }
  }
  if (on.length < CAPTION_FROM) {
    return { detail: `tocando em ${on.map((bus) => bus.id).join(" e ")}`, caption: null }
  }

  return {
    detail: `tocando em ${on.length} saídas`,
    caption: on.map((bus) => (bus.alias ? `${bus.id} ${bus.alias}` : bus.id)).join(" · "),
  }
}

const sourceRow = (source: StateSource, buses: StateBus[]): RowModel => {
  const on = routedBuses(source, buses)
  const isSystem = source.kind === "system"
  const sys = isSystem ? systemDetail(on) : null
  const flow = on.length === 0 ? "sem rota" : `indo para ${on.map((bus) => bus.id).join(", ")}`

  return {
    key: `source:${source.id}`,
    targetId: source.id,
    title: source.name,
    detail: sys?.detail ?? `${KIND_LABEL[source.kind]} · ${source.connected ? flow : "desconectado"}`,
    caption: sys?.caption ?? null,
    icon: SOURCE_ICON[source.kind],
    micMute: source.kind === "mic",
    volume: source.volume,
    muted: source.muted,
    connected: source.connected,
    principal: source.isDefaultMic,
    controls: true,
    toggles: toggles(source, buses),
  }
}

const busDetail = (bus: StateBus): string => {
  const parts = bus.device
    ? [bus.device.name, bus.rateNote, bus.delayMs > 0 ? `+${bus.delayMs} ms` : null]
    : ["virtual"]

  return [...parts, bus.connected ? null : "desconectado"].filter(Boolean).join(" · ")
}

const busRow = (bus: StateBus): RowModel => ({
  key: `bus:${bus.id}`,
  targetId: bus.id,
  title: bus.label,
  detail: busDetail(bus),
  caption: null,
  icon: busIcon(bus),
  micMute: false,
  volume: bus.volume,
  muted: bus.muted,
  connected: bus.connected,
  principal: bus.isDefaultMic,
  controls: true,
  toggles: [],
})

const pinnedSources = (state: State): StateSource[] =>
  [...state.order.inputs, ...state.order.apps].flatMap((id) => {
    const source = state.sources.find((s) => s.id === id)

    return source && source.kind !== "system" && source.pinned && !source.hidden ? [source] : []
  })

const fallbackRows = (state: State): RowModel[] => {
  const system = state.sources.find((s) => s.kind === "system")
  // GNOME's microphone, or while that is unknown the main mic sid-mixer chose.
  const mic = state.sources.find(
    (s) =>
      s.kind === "mic" &&
      s.connected &&
      s.id === (state.gnomeInputPwName === null ? state.defaultMic : state.gnomeInputPwName)
  )
  const micBus = mic ? undefined : state.buses.find((bus) => bus.id === state.defaultMic)
  const rows: RowModel[] = []
  if (system) {
    rows.push({
      key: "default:out",
      targetId: system.id,
      title: "Saída padrão",
      detail: state.gnomeOutputName ?? "sem saída",
      caption: null,
      icon: "headphones",
      micMute: false,
      volume: system.volume,
      muted: system.muted,
      connected: system.connected,
      principal: false,
      // Som do sistema only is GNOME's output while sid-mixer is the default: otherwise its fader would move nothing.
      controls: state.isDefaultOutput,
      toggles: [],
    })
  }
  if (mic || micBus) {
    rows.push({
      key: "default:in",
      targetId: mic?.id ?? micBus?.id ?? "",
      title: "Entrada padrão",
      detail: mic?.name ?? micBus?.label ?? "",
      caption: null,
      icon: "mic",
      micMute: true,
      volume: mic?.volume ?? micBus?.volume ?? 100,
      muted: mic ? mic.muted : (micBus?.muted ?? false),
      connected: true,
      principal: false,
      controls: true,
      toggles: [],
    })
  }

  return rows
}

const MIC_TITLE = "Microfone principal"

// Physical mics first, then virtual buses. A mic that is unplugged stays in the list, dimmed, with the reason.
const micSelector = (state: State): MicSelector | null => {
  const mics = state.sources
    .filter((source) => source.kind === "mic")
    .map(
      (source): MicOption => ({
        id: source.id,
        label: source.name,
        detail: source.connected ? null : "desconectado",
        icon: "mic",
        checked: source.isDefaultMic,
        disabled: !source.connected,
        group: "microfones",
      })
    )
  const virtual = state.buses
    .filter((bus) => bus.kind === "virtual")
    .map(
      (bus): MicOption => ({
        id: bus.id,
        label: bus.label,
        detail: "virtual",
        icon: "virtual",
        checked: bus.isDefaultMic,
        disabled: false,
        group: "barramentos virtuais",
      })
    )
  const options = [...mics, ...virtual]
  if (options.length === 0) {
    return null
  }

  return {
    title: MIC_TITLE,
    current: options.find((o) => o.checked)?.label ?? state.gnomeInputName ?? "Nenhum",
    options,
  }
}

const statsOf = (state: State, together: number): PopoverModel["stats"] => {
  const shown = state.sources.filter((s) => !s.hidden)

  return {
    together,
    sources: shown.length,
    playing: shown.filter((s) => s.connected && !s.muted && Object.values(s.routes).some((route) => route === "on"))
      .length,
  }
}

export const buildPopoverModel = (state: State): PopoverModel => {
  const buses = orderedBuses(state)
  const sources = pinnedSources(state)
  const pinnedBuses = buses.filter((bus) => bus.pinned)
  const pinned = sources.length + pinnedBuses.length
  const system = state.sources.find((s) => s.kind === "system")
  if (state.firstRun || pinned === 0) {
    return {
      mode: "fallback",
      header: "sid-mixer",
      sections: [{ label: null, selector: null, rows: fallbackRows(state) }],
      stats: statsOf(state, 0),
    }
  }

  const sections: Section[] = [
    { label: null, selector: null, rows: system ? [sourceRow(system, buses)] : [] },
    { label: "entrada", selector: micSelector(state), rows: sources.map((source) => sourceRow(source, buses)) },
    { label: "barramentos", selector: null, rows: pinnedBuses.map(busRow) },
  ]

  return {
    mode: "rows",
    header: pinned > 4 ? `sid-mixer · ${pinned} fixados` : "sid-mixer",
    sections: sections.filter((section) => section.rows.length > 0 || section.selector !== null),
    stats: statsOf(state, system ? routedBuses(system, buses).length : 0),
  }
}

export const formatStats = ({ sources, playing, together }: PopoverModel["stats"]): string =>
  together >= CAPTION_FROM
    ? `${together} saídas juntas`
    : `${sources} ${sources === 1 ? "fonte" : "fontes"} · ${playing} tocando`

export const panelState = (state: State | null): PanelState => {
  if (!state?.pipewire.connected) {
    return "error"
  }

  const mic =
    state.buses.find((bus) => bus.id === state.defaultMic) ?? state.sources.find((s) => s.id === state.defaultMic)

  return mic?.muted ? "micmuted" : "normal"
}
