import "./testing.ts"
import { expect } from "@std/expect"
import type { Priorities } from "@domain/engine"
import { mergePriorities, viewPriorities } from "./priorities.ts"

/** a and b in the writer's groups, X and Y in a group they are not in. */
const FULL: Priorities = {
  order: [`a`, `X`, `b`, `Y`],
  weights: { a: 1, X: 3, b: 2, Y: 4 },
  focus: [`X`],
  mode: `share`,
  waitHours: 6,
}
const VISIBLE = new Set([`a`, `b`])

Deno.test(`a writer who sees every project gets exactly the value they sent`, () => {
  const value: Priorities = {
    order: [`Y`, `b`, `X`, `a`],
    weights: { a: 0, X: 10, b: 5, Y: 1 },
    focus: [`a`, `Y`],
    mode: `strict`,
    waitHours: 0,
  }
  const all = new Set(FULL.order)
  expect(mergePriorities(FULL, value, all)).toEqual({ ...value, focus: [`Y`, `a`] })
})

Deno.test(`out-of-scope projects keep their places and the writer's fill the others in order`, () => {
  const value = { ...viewPriorities(FULL, VISIBLE), order: [`b`, `a`] }
  expect(mergePriorities(FULL, value, VISIBLE).order).toEqual([`b`, `X`, `a`, `Y`])
})

Deno.test(`out-of-scope weights and focus stay when the writer changes their own`, () => {
  const value: Priorities = {
    order: [`a`, `b`],
    weights: { a: 9, b: 8 },
    focus: [`b`],
    mode: `share`,
    waitHours: 6,
  }
  const merged = mergePriorities(FULL, value, VISIBLE)
  expect(merged.weights).toEqual({ a: 9, X: 3, b: 8, Y: 4 })
  expect(merged.focus).toEqual([`X`, `b`])
})

Deno.test(`the writer turns their own projects' focus on and off`, () => {
  const on = { ...FULL, focus: [`a`, `X`] }
  const value = { ...viewPriorities(on, VISIBLE), focus: [`b`] }
  expect(mergePriorities(on, value, VISIBLE).focus).toEqual([`X`, `b`])
})

Deno.test(`the mode and the longest wait come from the value`, () => {
  const value = { ...viewPriorities(FULL, VISIBLE), mode: `strict` as const, waitHours: 12 }
  const merged = mergePriorities(FULL, value, VISIBLE)
  expect([merged.mode, merged.waitHours]).toEqual([`strict`, 12])
})

Deno.test(`the view drops out-of-scope names from the order, weights and focus, keeping mode and wait`, () => {
  expect(viewPriorities({ ...FULL, focus: [`X`, `b`] }, VISIBLE)).toEqual({
    order: [`a`, `b`],
    weights: { a: 1, b: 2 },
    focus: [`b`],
    mode: `share`,
    waitHours: 6,
  })
})

Deno.test(`a writer who sees no project views none and leaves the order as it is`, () => {
  const none = new Set<string>()
  const view = viewPriorities(FULL, none)
  expect(view).toEqual({ order: [], weights: {}, focus: [], mode: `share`, waitHours: 6 })
  expect(mergePriorities(FULL, view, none)).toEqual(FULL)
})
