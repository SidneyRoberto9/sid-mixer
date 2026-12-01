import assert from "node:assert/strict"
import { test } from "node:test"
import { LatestWrites } from "../../src/core/latest-writes.js"

test("writes start immediately and coalesce only pending values for the same target", async () => {
  const queue = new LatestWrites()
  const applied: number[] = []
  let release!: () => void
  const first = new Promise<void>((resolve) => {
    release = resolve
  })
  const done = queue.enqueue("A1", async () => {
    applied.push(60)
    await first
  })
  queue.enqueue("A1", async () => applied.push(80))
  const final = queue.enqueue("A1", async () => applied.push(150))
  await queue.enqueue("B1", async () => applied.push(0))
  assert.equal(final, done)
  assert.equal(queue.has("A1"), true)
  assert.deepEqual(applied, [60, 0])
  release()
  await final
  assert.deepEqual(applied, [60, 0, 150])
  assert.equal(queue.has("A1"), false)
})

test("a failed in-flight command leaves the latest pending write intact", async () => {
  const queue = new LatestWrites()
  let fail!: (error: Error) => void
  const first = new Promise<void>((_, reject) => {
    fail = reject
  })
  let applied = false
  queue.enqueue("A1", () => first)
  const done = queue.enqueue("A1", async () => {
    applied = true
  })
  fail(new Error("wpctl failed"))
  await done
  assert.ok(applied)
})
