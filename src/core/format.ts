// The one dB readout of the window and the popover: signed, one decimal, "-∞ dB" for silence.
export const formatDb = (db: number | null): string => {
  if (db === null || !Number.isFinite(db)) {
    return "-∞ dB"
  }
  const rounded = Math.round(db * 10) / 10
  if (rounded === 0) {
    return "0.0 dB"
  }
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)} dB`
}
