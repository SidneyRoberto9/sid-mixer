import type { StateBus, StateSource } from "../core/types.js"

// Fader position (0..1) <-> dB. Breakpoints copied from the Doop Fader component (-inf, -24, -12, -6, 0, +6 dB).
const POS_STOPS: [number, number][] = [
  [0, -60],
  [0.3, -24],
  [0.55, -12],
  [0.68, -6],
  [0.8, 0],
  [1, 6],
]
const SILENT_POS = 0.004

export const dbToPos = (db: number | null): number => {
  if (db === null || db === -Infinity) {
    return 0
  }

  const clamped = Math.min(6, Math.max(-60, db))
  for (let i = 1; i < POS_STOPS.length; i++) {
    const lo = POS_STOPS[i - 1]
    const hi = POS_STOPS[i]
    if (lo && hi && clamped <= hi[1]) {
      return lo[0] + ((clamped - lo[1]) / (hi[1] - lo[1])) * (hi[0] - lo[0])
    }
  }

  return 1
}

export const posToDb = (pos: number): number | null => {
  if (pos <= SILENT_POS) {
    return null
  }

  for (let i = 1; i < POS_STOPS.length; i++) {
    const lo = POS_STOPS[i - 1]
    const hi = POS_STOPS[i]
    if (lo && hi && pos <= hi[0]) {
      const db = lo[1] + ((pos - lo[0]) / (hi[0] - lo[0])) * (hi[1] - lo[1])

      return Math.round(db * 2) / 2
    }
  }

  return 6
}

// Meter: -60 dBFS is empty, -6 dBFS is where the accent ends (78%), 0 dBFS is 94%, clip fills the rest.
export const levelToFraction = (dbfs: number): number => {
  if (dbfs <= -60) {
    return 0
  }
  if (dbfs <= -6) {
    return ((dbfs + 60) / 54) * 0.78
  }
  if (dbfs <= 0) {
    return 0.78 + ((dbfs + 6) / 6) * 0.16
  }

  return 1
}

export const formatDb = (db: number | null): string => {
  if (db === null || db === -Infinity) {
    return "-∞ dB"
  }

  const rounded = Math.round(db * 10) / 10

  return `${rounded === 0 ? "0.0" : rounded.toFixed(1)} dB`
}

export const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

export const sourceTag = (source: StateSource): string => {
  const tags = { system: "sistema", mic: "mic", virtual: "virtual", app: "app" }

  return tags[source.kind]
}

export const sourceIcon = (source: StateSource): "system" | "mic" | "virtual" | "app" => source.kind

export const busIcon = (bus: StateBus): "headphones" | "speaker" | "bluetooth" | "virtual" => {
  if (bus.kind === "virtual") {
    return "virtual"
  }
  if (bus.device?.bluetooth) {
    return "bluetooth"
  }

  return /fone|headset|headphone|hyperx|cloud|buds|airpods/i.test(`${bus.alias} ${bus.device?.name ?? ""}`)
    ? "headphones"
    : "speaker"
}

// The state has no bus.detail, so the line under the bus name is built from the facts the state does carry.
export const busDetail = (bus: StateBus): string => {
  const parts: string[] = []
  if (bus.kind === "virtual") {
    parts.push("virtual")
    parts.push(bus.isDefaultMic ? "microfone padrão do GNOME" : plural(bus.sourcesCount, "fonte", "fontes"))

    return parts.join(" · ")
  }

  const device = bus.device
  parts.push(device?.name ?? "sem dispositivo")
  const hfp = device?.bluetooth === true && device.profile === "hfp"
  if (device?.bluetooth) {
    parts.push(hfp ? "modo chamada" : "bluetooth")
  }
  const extras: string[] = []
  if (bus.delayMs > 0) {
    extras.push(`atraso ${bus.delayMs} ms`)
  }
  if (bus.rateNote) {
    extras.push(bus.rateNote)
  }
  parts.push(...extras)
  if (extras.length === 0 && !hfp) {
    parts.push(plural(bus.sourcesCount, "fonte", "fontes"))
  }

  return parts.join(" · ")
}

export const busTitle = (bus: StateBus): string => bus.label

export const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

export const errorMessage = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message
  }

  return String(error)
}
