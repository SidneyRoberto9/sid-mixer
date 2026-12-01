import assert from "node:assert/strict"
import { test } from "node:test"
import { fillPlaceholders, toGtkDefines } from "../../scripts/gen-css.js"

test("toGtkDefines emits one @define-color per colour token and skips the rest", () => {
  assert.equal(toGtkDefines({ "color-accent": "#A970FF", "radius-control": "2px" }), "@define-color accent #A970FF;\n")
})

test("fillPlaceholders replaces {{token}} with its literal value", () => {
  assert.equal(fillPlaceholders("a{color:{{color-ink}}}", { "color-ink": "#E9DEFF" }), "a{color:#E9DEFF}")
})

test("fillPlaceholders throws naming an unknown token", () => {
  assert.throws(() => fillPlaceholders("a{color:{{color-nope}}}", {}), { name: "Error", message: /color-nope/ })
})
