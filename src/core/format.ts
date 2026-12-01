// For dB readouts: signed, one decimal, "-∞ dB" for silence.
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

export const MAX_VOLUME_PERCENT = 150

export const formatPercent = (percent: number): string => `${percent}%`

export const percentToPosition = (percent: number): number => percent / MAX_VOLUME_PERCENT

export const positionToPercent = (position: number): number => Math.round(position * MAX_VOLUME_PERCENT)
