import assert from "node:assert/strict"
import { test } from "node:test"
import {
  acceptsVolumeUpdate,
  dragSendDelay,
  faderPercentAt,
  faderThumbOffset,
  faderTrackLayout,
  stepVolume,
  UNITY_VOLUME_PERCENT,
} from "../../src/core/fader.js"

test("the thumb fits inside the track and 100% is two thirds of its travel", () => {
  for (const length of [280, 240]) {
    const travel = length - 12
    assert.equal(faderThumbOffset(0, length, 12), 0)
    assert.equal(faderThumbOffset(UNITY_VOLUME_PERCENT, length, 12), (2 / 3) * travel)
    assert.equal(faderThumbOffset(150, length, 12), travel)
    for (let percent = 0; percent <= 150; percent++) {
      assert.equal(faderPercentAt(faderThumbOffset(percent, length, 12), length, 12), percent)
    }
  }
  assert.equal(faderThumbOffset(150, 8, 12), 0)
})

test("fader input rounds to the nearest percent and clamps at both ends", () => {
  assert.equal(faderPercentAt(109, 280, 12), 61)
  assert.equal(faderPercentAt(-6, 280, 12), 0)
  assert.equal(faderPercentAt(275, 280, 12), 150)
  assert.equal(stepVolume(99, 1), 100)
  assert.equal(stepVolume(101, -5), 96)
  assert.equal(stepVolume(1, -10), 0)
  assert.equal(stepVolume(145, 10), 150)
})

test("the boost fill starts at the 100% notch and ends at the thumb centre", () => {
  for (const length of [280, 240]) {
    const below = faderTrackLayout(60, length, 12)
    const at = faderTrackLayout(UNITY_VOLUME_PERCENT, length, 12)
    const above = faderTrackLayout(125, length, 12)
    assert.equal(below.boostSize, 0)
    assert.equal(at.boostSize, 0)
    assert.equal(at.reach, at.unity)
    assert.equal(above.unity, at.unity)
    assert.equal(above.reach, above.thumbOffset + 6)
    assert.ok(above.boostSize > 0)
    assert.equal(above.unity + above.boostSize, above.reach)
  }
})

test("drag writes are spaced by at least 50 ms", () => {
  assert.equal(dragSendDelay(100, 100), 50)
  assert.equal(dragSendDelay(100, 120), 30)
  assert.equal(dragSendDelay(100, 149.8), 1)
  assert.equal(dragSendDelay(100, 150), 0)
  assert.equal(dragSendDelay(100, 200), 0)
})

test("state volume is ignored during a drag and for 300 ms after release", () => {
  assert.equal(acceptsVolumeUpdate(false, -Infinity, 0), true)
  assert.equal(acceptsVolumeUpdate(true, -Infinity, 500), false)
  assert.equal(acceptsVolumeUpdate(false, 100, 100), false)
  assert.equal(acceptsVolumeUpdate(false, 100, 399.9), false)
  assert.equal(acceptsVolumeUpdate(false, 100, 400), true)
})
