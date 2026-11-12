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
import { loadOf, stopReason } from "./stops.ts"
import { inputs, running } from "./testing/inputs.ts"

const NOW = new Date(`2026-11-12T05:00:00Z`)

const lead = running()

Deno.test(`the stops hold in the old engine's order: pause, budget, ceiling, usage, load`, () => {
  const all = inputs({
    paused: `owner`,
    spentMicros: 300_000_000,
    ceiling: 1,
    running: [lead],
    usage: { session: 95, weekly: 99 },
    focus: [],
  })
  const busy = { average: 17, cpus: 16 }
  expect(stopReason(all, busy)).toBe(`paused: owner`)
  expect(stopReason({ ...all, paused: null }, busy)).toBe(`today's $300.00 reached the $300 budget`)
  const spent = { ...all, paused: null, spentMicros: 299_999_999 }
  expect(stopReason(spent, busy)).toBe(`a lead run is active`)
  expect(stopReason({ ...spent, ceiling: 2, running: [lead, lead] }, busy)).toBe(
    `2 lead runs are active`,
  )
  const free = { ...spent, ceiling: 2 }
  expect(stopReason(free, busy)).toBe(`session usage at 95%`)
  expect(stopReason({ ...free, usage: { session: 89, weekly: 95 } }, busy)).toBe(
    `weekly usage at 95%`,
  )
  const idle = { ...free, usage: null }
  expect(stopReason(idle, busy)).toBe(`load average 17 over 16 CPUs`)
  // No project with a lead limit is the tick's stop, after the parked runs.
  expect(stopReason(idle, null)).toBe(null)
})

Deno.test(`usage stops at 90% of the session and 95% of the week, not a point below`, () => {
  const at = (session: number, weekly: number) =>
    stopReason(inputs({ usage: { session, weekly } }), null)
  expect(at(89, 94)).toBe(null)
  expect(at(89.9, 94.9)).toBe(null)
  expect(at(90, 0)).toBe(`session usage at 90%`)
  expect(at(0, 95)).toBe(`weekly usage at 95%`)
})

Deno.test(`a load average above the CPU count stops, one equal to it does not`, () => {
  expect(stopReason(inputs(), { average: 16, cpus: 16 })).toBe(null)
  expect(stopReason(inputs(), { average: 16.01, cpus: 16 })).toBe(`load average 16.01 over 16 CPUs`)
})

Deno.test(`the load is the first number of /proc/loadavg, and none when it cannot be read`, () => {
  expect(loadOf(`16.01 9.50 4.20 3/1200 4242\n`, 8)).toEqual({ average: 16.01, cpus: 8 })
  expect(loadOf(null, 8)).toBe(null)
  expect(loadOf(``, 8)).toBe(null)
  expect(loadOf(`busy`, 8)).toBe(null)
})

Deno.test(`a run that is no lead or planning run never fills the ceiling`, () => {
  expect(stopReason(inputs({ ceiling: 1, running: [{ ...lead, lead: false }] }), null)).toBe(null)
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
