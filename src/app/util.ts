import type { StateBus, StateSource } from "../core/types.js"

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
    parts.push(plural(bus.sourcesCount, "fonte", "fontes"))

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
