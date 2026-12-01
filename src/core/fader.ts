import { MAX_VOLUME_PERCENT, percentToPosition, positionToPercent } from "./format.js"

export const UNITY_VOLUME_PERCENT = 100

export const stepVolume = (percent: number, step: number): number =>
  Math.min(MAX_VOLUME_PERCENT, Math.max(0, Math.round(percent + step)))

export const faderThumbOffset = (percent: number, length: number, thumbSize: number): number =>
  percentToPosition(stepVolume(percent, 0)) * Math.max(0, length - thumbSize)

export const faderPercentAt = (offset: number, length: number, thumbSize: number): number => {
  const position = offset / Math.max(1, length - thumbSize)

  return positionToPercent(Math.min(1, Math.max(0, position)))
}

export const faderTrackLayout = (percent: number, length: number, thumbSize: number) => {
  const thumbOffset = Math.round(faderThumbOffset(percent, length, thumbSize))
  const reach = thumbOffset + thumbSize / 2
  const unity = Math.round(faderThumbOffset(UNITY_VOLUME_PERCENT, length, thumbSize)) + thumbSize / 2

  return { thumbOffset, reach, unity, boostSize: Math.max(0, reach - unity) }
}

const SEND_INTERVAL_MS = 50
const RELEASE_HOLD_MS = 300

export const dragSendDelay = (lastSentAt: number, now: number): number =>
  Math.max(0, Math.ceil(SEND_INTERVAL_MS - (now - lastSentAt)))

export const acceptsVolumeUpdate = (dragging: boolean, releasedAt: number, now: number): boolean =>
  !dragging && now - releasedAt >= RELEASE_HOLD_MS
