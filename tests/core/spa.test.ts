import assert from "node:assert/strict"
import { test } from "node:test"
import { dbToLinear, linearToDb, portLatencyMs, spaJsonString } from "../../src/core/spa.js"

test("spaJsonString keeps quotes, equals, accents and emoji intact inside one double-quoted literal", () => {
  assert.equal(spaJsonString('Fone "pro" = 1 ção 🎧'), '"Fone \\"pro\\" = 1 ção 🎧"')
})

test("spaJsonString escapes backslashes and newlines", () => {
  assert.equal(spaJsonString("a\\b\nc"), '"a\\\\b\\nc"')
})

test("dbToLinear maps -inf (null) to 0 and +6 dB to about 1.9953", () => {
  assert.equal(dbToLinear(null), 0)
  assert.ok(Math.abs(dbToLinear(6) - 1.9953) < 0.0001)
})

test("linearToDb returns one decimal, null for silence and never -0", () => {
  assert.equal(linearToDb(1), 0)
  assert.equal(linearToDb(0), null)
  assert.equal(linearToDb(0.835616), -1.6)
  assert.equal(linearToDb(0.999), 0)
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
