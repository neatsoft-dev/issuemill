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
import { groupLimitStop } from "@domain/engine"
import { projectHold } from "./holds.ts"
import { accountStop, stopReason, USAGE_UNKNOWN } from "./stops.ts"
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

Deno.test(`a live pass never stops on usage as a whole: each account holds its own projects`, () => {
  expect(stopReason(inputs({ usage: null }), true)).toBe(null)
  expect(stopReason(inputs({ usage: { session: 99, weekly: 99 } }), true)).toBe(null)
  expect(stopReason(inputs({ usage: null }), false)).toBe(null)
})

Deno.test(`a live pass still stops on the pause, budget and ceiling`, () => {
  const live = (over: Parameters<typeof inputs>[0]) => stopReason(inputs(over), true)
  expect(live({ paused: `owner` })).toBe(`paused: owner`)
  expect(live({ spentMicros: 300_000_000 })).toBe(`today's $300.00 reached the $300 budget`)
  expect(live({ ceiling: 1, running: [lead] })).toBe(`a lead run is active`)
})

Deno.test(`an account holds on no sign-in first, then 90% session or 95% weekly`, () => {
  expect(accountStop(`neatsoft`, false, { session: 99, weekly: 99 })).toBe(
    `No sign-in for account neatsoft`,
  )
  expect(accountStop(`neatsoft`, true, { session: 90, weekly: 99 })).toBe(
    `session usage of neatsoft at 90%`,
  )
  expect(accountStop(`neatsoft`, true, { session: 89, weekly: 95 })).toBe(
    `weekly usage of neatsoft at 95%`,
  )
  expect(accountStop(`neatsoft`, true, { session: 89, weekly: 94 })).toBe(null)
  expect(accountStop(`personal`, true, { session: 0, weekly: 95 })).toBe(
    `weekly usage of personal at 95%`,
  )
})

Deno.test(`a refusal's hold stops the account until it ends, even with no usage read`, () => {
  const until = new Date(NOW.getTime() + 3_600_000)
  expect(accountStop(`neatsoft`, true, null, until, NOW)).toBe(
    `Anthropic refused a run of neatsoft at its usage limit; it waits until ${until.toISOString()}`,
  )
  expect(accountStop(`neatsoft`, true, null, until, until)).toBe(null)
  expect(accountStop(`neatsoft`, false, null, until, NOW)).toBe(`No sign-in for account neatsoft`)
})

Deno.test(`unknown usage holds personal, whose usage is read, and no other account`, () => {
  expect(accountStop(`personal`, true, null)).toBe(USAGE_UNKNOWN)
  expect(USAGE_UNKNOWN).toBe(
    `usage of personal is unknown, so its projects start nothing until it can be read`,
  )
  expect(accountStop(`neatsoft`, true, null)).toBe(null)
  expect(accountStop(`personal`, false, null)).toBe(`No sign-in for account personal`)
})

Deno.test(`a project is held by its own account only, never personal's, and its stop comes first`, () => {
  const held = inputs({
    accounts: new Map([[`financy`, `neatsoft`]]),
    accountHolds: new Map([[`neatsoft`, `session usage of neatsoft at 91%`]]),
  })
  expect(projectHold(held, `financy`)).toBe(
    `its account is held: session usage of neatsoft at 91%`,
  )
  expect(projectHold(held, `seed`)).toBe(null)
  const personal = {
    ...held,
    accountHolds: new Map([[`personal`, `No sign-in for account personal`]]),
  }
  // `seed` has no account: `personal`'s hold is not its (it is held as having none, in `stops`).
  expect(projectHold(personal, `seed`)).toBe(null)
  expect(projectHold({ ...personal, accounts: new Map([[`seed`, `personal`]]) }, `seed`)).toBe(
    `its account is held: No sign-in for account personal`,
  )
  expect(projectHold(personal, `financy`)).toBe(null)
  const stopped = { ...held, stops: new Map([[`financy`, `broken CI`]]) }
  expect(projectHold(stopped, `financy`)).toBe(`its project is stopped: broken CI`)
})

Deno.test(`a project whose group reached its daily limit is held, another group's is not, and its own stop or account hold comes first`, () => {
  const reason = groupLimitStop(`Clients`, 50_000_000, 50)!
  const held = inputs({
    accounts: new Map([[`financy`, `neatsoft`], [`seed`, `personal`]]),
    groupHolds: new Map([[`financy`, reason]]),
  })
  expect(projectHold(held, `financy`)).toBe(
    `its group is held: group Clients spent $50.00 today, its $50 daily limit`,
  )
  expect(projectHold(held, `seed`)).toBe(null)
  const account = { ...held, accountHolds: new Map([[`neatsoft`, `No sign-in`]]) }
  expect(projectHold(account, `financy`)).toBe(`its account is held: No sign-in`)
  const stopped = { ...held, stops: new Map([[`financy`, `broken CI`]]) }
  expect(projectHold(stopped, `financy`)).toBe(`its project is stopped: broken CI`)
})

Deno.test(`a group's limit holds once today's spend reaches it, and a limit of 0 holds at once`, () => {
  expect(groupLimitStop(`Own`, 49_999_999, 50)).toBe(null)
  expect(groupLimitStop(`Own`, 50_000_000, 50)).toBe(
    `group Own spent $50.00 today, its $50 daily limit`,
  )
  expect(groupLimitStop(`New`, 0, 0)).toBe(`group New has no daily limit set yet`)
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
