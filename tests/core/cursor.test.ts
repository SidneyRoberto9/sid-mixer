import assert from "node:assert/strict"
import { test } from "node:test"
import { cursorName } from "../../src/core/cursor.js"

test("clickable controls show a pointer, draggable ones grab, disabled ones refuse", () => {
  assert.equal(cursorName("click"), "pointer")
  assert.equal(cursorName("click", "active"), "pointer")
  assert.equal(cursorName("drag"), "grab")
  assert.equal(cursorName("drag", "active"), "grabbing")
  assert.equal(cursorName("click", "disabled"), "not-allowed")
  assert.equal(cursorName("drag", "disabled"), "not-allowed")
})
