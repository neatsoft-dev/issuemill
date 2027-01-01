import "./testing.ts"
import { expect } from "@std/expect"
import type { Priorities } from "@domain/engine"
import { mergePriorities, viewPriorities } from "./priorities.ts"

/** a and b in the writer's groups, X and Y in a group they are not in. */
const FULL: Priorities = {
  order: [`a`, `X`, `b`, `Y`],
  weights: { a: 1, X: 3, b: 2, Y: 4 },
  waitHours: 6,
}
const VISIBLE = new Set([`a`, `b`])

Deno.test(`a writer who sees every project gets exactly the value they sent`, () => {
  const value: Priorities = {
    order: [`Y`, `b`, `X`, `a`],
    weights: { a: 0, X: 10, b: 5, Y: 1 },
    waitHours: 0,
  }
  const all = new Set(FULL.order)
  expect(mergePriorities(FULL, value, all)).toEqual(value)
})

Deno.test(`out-of-scope projects keep their places and the writer's fill the others in order`, () => {
  const value = { ...viewPriorities(FULL, VISIBLE), order: [`b`, `a`] }
  expect(mergePriorities(FULL, value, VISIBLE).order).toEqual([`b`, `X`, `a`, `Y`])
})

Deno.test(`out-of-scope weights stay when the writer changes their own`, () => {
  const value: Priorities = {
    order: [`a`, `b`],
    weights: { a: 9, b: 8 },
    waitHours: 6,
  }
  expect(mergePriorities(FULL, value, VISIBLE).weights).toEqual({ a: 9, X: 3, b: 8, Y: 4 })
})

Deno.test(`the longest wait comes from the value`, () => {
  const value = { ...viewPriorities(FULL, VISIBLE), waitHours: 12 }
  expect(mergePriorities(FULL, value, VISIBLE).waitHours).toBe(12)
})

Deno.test(`the view drops out-of-scope names from the order and weights, keeping the wait`, () => {
  expect(viewPriorities(FULL, VISIBLE)).toEqual({
    order: [`a`, `b`],
    weights: { a: 1, b: 2 },
    waitHours: 6,
  })
})

Deno.test(`a writer who sees no project views none and leaves the order as it is`, () => {
  const none = new Set<string>()
  const view = viewPriorities(FULL, none)
  expect(view).toEqual({ order: [], weights: {}, waitHours: 6 })
  expect(mergePriorities(FULL, view, none)).toEqual(FULL)
})
