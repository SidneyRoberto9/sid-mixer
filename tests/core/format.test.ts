import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { formatDb, formatPercent } from "../../src/core/format.js"

test("formatDb shows the sign, one decimal and the unit", () => {
  assert.equal(formatDb(6), "+6.0 dB")
  assert.equal(formatDb(0.04), "0.0 dB")
  assert.equal(formatDb(0), "0.0 dB")
  assert.equal(formatDb(-0.04), "0.0 dB")
  assert.equal(formatDb(-0.5), "-0.5 dB")
  assert.equal(formatDb(-12.5), "-12.5 dB")
  assert.equal(formatDb(-60), "-60.0 dB")
})

test("formatDb shows silence as -∞", () => {
  assert.equal(formatDb(null), "-∞ dB")
  assert.equal(formatDb(Number.NEGATIVE_INFINITY), "-∞ dB")
})

// The extension directory is isolated: the build copies the compiled core formatter into it instead of importing it.
test("the extension ships the very same formatter as the core one", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url))
  assert.equal(
    readFileSync(`${root}dist/src/extension/format.js`, "utf8"),
    readFileSync(`${root}dist/src/core/format.js`, "utf8")
  )
})

test("formatPercent shows integer volume with the percent sign", () => {
  assert.deepEqual([0, 60, 100, 150].map(formatPercent), ["0%", "60%", "100%", "150%"])
})
