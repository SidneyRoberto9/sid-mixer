export type LatencyParam = { maxQuantum?: number; maxRate?: number; maxNs?: number }

const oneDecimal = (x: number): number => {
  const rounded = Math.round(x * 10) / 10
  return rounded === 0 ? 0 : rounded
}

export const spaJsonString = (s: string): string => JSON.stringify(s)

export const dbToLinear = (db: number | null): number => (db === null ? 0 : 10 ** (db / 20))

export const linearToDb = (x: number): number | null => (x > 0 ? oneDecimal(20 * Math.log10(x)) : null)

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
