import { MAX_VOLUME_PERCENT } from "./format.js"

export type LatencyParam = { maxQuantum?: number; maxRate?: number; maxNs?: number }

const oneDecimal = (x: number): number => {
  const rounded = Math.round(x * 10) / 10
  return rounded === 0 ? 0 : rounded
}

export const spaJsonString = (s: string): string => JSON.stringify(s)

// PipeWire reports linear channel amplitude; GNOME and wpctl use its cube root.
export const linearToPercent = (linear: number): number =>
  Math.min(MAX_VOLUME_PERCENT, Math.max(0, Math.round(Math.cbrt(linear) * 100)))

export const percentToWpctl = (percent: number): number => percent / 100

export const portLatencyMs = (
  latencyParam: LatencyParam | null | undefined,
  quantum: number,
  rate: number
): number | null => {
  const { maxQuantum, maxRate, maxNs } = latencyParam ?? {}
  if (typeof maxQuantum !== "number" && typeof maxRate !== "number" && typeof maxNs !== "number") {
    return null
  }
  const samples = (maxQuantum ?? 0) * quantum + (maxRate ?? 0)
  return oneDecimal((samples / rate) * 1000 + (maxNs ?? 0) / 1e6)
}
