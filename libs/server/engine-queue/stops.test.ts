/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import {
  budgetOf,
  ceilingOf,
  planInputOf,
  runProject,
  USAGE_MAX_AGE_MS,
  usageOf,
} from "./mirror.ts"
import { stopReason, USAGE_UNKNOWN } from "./stops.ts"
import { inputs, running } from "./testing/inputs.ts"

const NOW = new Date(`2026-11-12T05:00:00Z`)

const lead = running()

Deno.test(`the stops hold in the old engine's order: pause, budget, ceiling, usage`, () => {
  const all = inputs({
    paused: `owner`,
    spentMicros: 300_000_000,
    ceiling: 1,
    running: [lead],
    usage: { session: 95, weekly: 99 },
    focus: [],
  })
  expect(stopReason(all)).toBe(`paused: owner`)
  expect(stopReason({ ...all, paused: null })).toBe(`today's $300.00 reached the $300 budget`)
  const spent = { ...all, paused: null, spentMicros: 299_999_999 }
  expect(stopReason(spent)).toBe(`a lead run is active`)
  expect(stopReason({ ...spent, ceiling: 2, running: [lead, lead] })).toBe(
    `2 lead runs are active`,
  )
  const free = { ...spent, ceiling: 2 }
  expect(stopReason(free)).toBe(`session usage at 95%`)
  expect(stopReason({ ...free, usage: { session: 89, weekly: 95 } })).toBe(`weekly usage at 95%`)
  // No project with a lead limit is the tick's stop, after the parked runs.
  expect(stopReason({ ...free, usage: null })).toBe(null)
})

Deno.test(`usage stops at 90% of the session and 95% of the week, not a point below`, () => {
  const at = (session: number, weekly: number) => stopReason(inputs({ usage: { session, weekly } }))
  expect(at(89, 94)).toBe(null)
  expect(at(89.9, 94.9)).toBe(null)
  expect(at(90, 0)).toBe(`session usage at 90%`)
  expect(at(0, 95)).toBe(`weekly usage at 95%`)
})

Deno.test(`unknown usage stops a live pass, and only a live one`, () => {
  expect(stopReason(inputs({ usage: null }), true)).toBe(USAGE_UNKNOWN)
  expect(stopReason(inputs({ usage: null }), false)).toBe(null)
  expect(stopReason(inputs({ usage: null }))).toBe(null)
})

Deno.test(`a live pass with a usage reading below the limits stops nothing`, () => {
  expect(stopReason(inputs({ usage: { session: 89, weekly: 94 } }), true)).toBe(null)
})

Deno.test(`a live pass checks unknown usage last, after the pause, budget and ceiling`, () => {
  const live = (over: Parameters<typeof inputs>[0]) => stopReason(inputs(over), true)
  expect(live({ paused: `owner` })).toBe(`paused: owner`)
  expect(live({ spentMicros: 300_000_000 })).toBe(`today's $300.00 reached the $300 budget`)
  expect(live({ ceiling: 1, running: [lead] })).toBe(`a lead run is active`)
})

Deno.test(`a live pass keeps the 90% session and 95% weekly stops`, () => {
  expect(stopReason(inputs({ usage: { session: 90, weekly: 0 } }), true)).toBe(
    `session usage at 90%`,
  )
  expect(stopReason(inputs({ usage: { session: 0, weekly: 95 } }), true)).toBe(
    `weekly usage at 95%`,
  )
})

Deno.test(`a run that is no lead or planning run never fills the ceiling`, () => {
  expect(stopReason(inputs({ ceiling: 1, running: [{ ...lead, lead: false }] }))).toBe(null)
})

Deno.test(`a missing, stale, future or unreadable usage cache stops nothing`, () => {
  const cache = (at: number) => JSON.stringify({ at, usage: { session: 99, weekly: 99 } })
  expect(usageOf(cache(NOW.getTime() - 60_000), NOW)).toEqual({ session: 99, weekly: 99 })
  expect(usageOf(undefined, NOW)).toBe(null)
  expect(usageOf(cache(NOW.getTime() - USAGE_MAX_AGE_MS), NOW)).toBe(null)
  expect(usageOf(cache(NOW.getTime() + 1), NOW)).toBe(null)
  expect(usageOf(`{"at": "soon"}`, NOW)).toBe(null)
  expect(usageOf(`not json`, NOW)).toBe(null)
})

Deno.test(`a budget or ceiling the dashboard would refuse falls back to the default`, () => {
  expect(budgetOf(undefined)).toBe(300)
  expect(budgetOf(`0`)).toBe(0)
  expect(budgetOf(`1000`)).toBe(1000)
  for (const bad of [`1001`, `-5`, `05`, `12.5`, ``, `1e3`]) expect(budgetOf(bad)).toBe(300)
  expect(ceilingOf(`2`)).toBe(2)
  for (const bad of [undefined, `0`, `-1`, `two`, `1.5`]) expect(ceilingOf(bad)).toBe(null)
})

Deno.test(`a run's project is its column, else its issue's repository, else its folder`, () => {
  expect(runProject(`seed`, `spy4x/financy#1`, `/`)).toBe(`seed`)
  expect(runProject(null, `spy4x/financy#1`, `/`)).toBe(`financy`)
  expect(runProject(null, null, `/home/me/sync/code/worktrees/seed/feat/x`)).toBe(`seed`)
  expect(runProject(null, null, `/home/me/sync/code/oko`)).toBe(`oko`)
  expect(runProject(null, null, `/home/me/sync/code`)).toBe(`workspace`)
  expect(runProject(null, null, `/tmp`)).toBe(`other`)
})

Deno.test(`a planning input that is no { at, refs } of owner/repo#n is none`, () => {
  const good = { at: `2026-11-12T05:00:00.000Z`, refs: [`spy4x/financy#1`] }
  expect(planInputOf(JSON.stringify(good))).toEqual(good)
  for (
    const bad of [
      `not json`,
      `null`,
      JSON.stringify({ ...good, at: `soon` }),
      JSON.stringify({ ...good, at: 5 }),
      JSON.stringify({ ...good, refs: [`financy#1`] }),
      JSON.stringify({ at: good.at }),
    ]
  ) {
    expect(planInputOf(bad)).toBe(null)
  }
})
