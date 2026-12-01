import assert from "node:assert/strict"
import { test } from "node:test"
import { linearToPercent, percentToWpctl, portLatencyMs, spaJsonString } from "../../src/core/spa.js"

test("spaJsonString keeps quotes, equals, accents and emoji intact inside one double-quoted literal", () => {
  assert.equal(spaJsonString('Fone "pro" = 1 ção 🎧'), '"Fone \\"pro\\" = 1 ção 🎧"')
})

test("spaJsonString escapes backslashes and newlines", () => {
  assert.equal(spaJsonString("a\\b\nc"), '"a\\\\b\\nc"')
})

test("converts both directions between node amplitude and GNOME's cubic scale", () => {
  for (const [percent, wpctl, linear] of [
    [0, 0, 0],
    [60, 0.6, 0.216],
    [100, 1, 1],
    [150, 1.5, 3.375],
  ] as const) {
    assert.equal(percentToWpctl(percent), wpctl)
    assert.equal(linearToPercent(linear), percent)
    assert.equal(linearToPercent(percentToWpctl(percent) ** 3), percent)
  }
})

test("rounds node amplitude to an integer percent within the contract range", () => {
  assert.equal(linearToPercent(0.835616), 94)
  assert.equal(linearToPercent(0.6049 ** 3), 60)
  assert.equal(linearToPercent(0.6051 ** 3), 61)
  assert.equal(linearToPercent(8), 150)
})

test("portLatencyMs converts quanta to ms with one decimal", () => {
  const oneQuantum = { minQuantum: 1, maxQuantum: 1, minRate: 0, maxRate: 0, minNs: 0, maxNs: 0 }
  assert.equal(portLatencyMs(oneQuantum, 1024, 48000), 21.3)
})

test("portLatencyMs adds the nanosecond part reported by PipeWire", () => {
  const bluetooth = { minQuantum: 1, maxQuantum: 1, minRate: 0, maxRate: 0, minNs: 150000000, maxNs: 150000000 }
  assert.equal(portLatencyMs(bluetooth, 1024, 48000), 171.3)
})

test("portLatencyMs is 0 for an all-zero param and null when PipeWire reports nothing", () => {
  const zero = { minQuantum: 0, maxQuantum: 0, minRate: 0, maxRate: 0, minNs: 0, maxNs: 0 }
  assert.equal(portLatencyMs(zero, 1024, 48000), 0)
  assert.equal(portLatencyMs(undefined, 1024, 48000), null)
  assert.equal(portLatencyMs({}, 1024, 48000), null)
})
