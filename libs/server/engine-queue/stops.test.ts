/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { ceilingOf, planInputOf, runProject } from "./mirror.ts"
import { groupLimitStop } from "@domain/engine"
import { projectHold } from "./holds.ts"
import { accountStop, stopReason } from "./stops.ts"
import { inputs, running } from "./testing/inputs.ts"

const NOW = new Date(`2026-11-12T05:00:00Z`)

const lead = running()

Deno.test(`the stops hold in the old engine's order: pause, then ceiling`, () => {
  const all = inputs({ paused: `owner`, ceiling: 1, running: [lead], focus: [] })
  expect(stopReason(all)).toBe(`paused: owner`)
  const spent = { ...all, paused: null }
  expect(stopReason(spent)).toBe(`a lead run is active`)
  expect(stopReason({ ...spent, ceiling: 2, running: [lead, lead] })).toBe(
    `2 lead runs are active`,
  )
  // No project with a lead limit is the tick's stop, after the parked runs.
  expect(stopReason({ ...spent, ceiling: 2 })).toBe(null)
})

Deno.test(`an account holds on no sign-in, and never on its usage percentages`, () => {
  expect(accountStop(`neatsoft`, false)).toBe(`No sign-in for account neatsoft`)
  expect(accountStop(`neatsoft`, true)).toBe(null)
  expect(accountStop(`personal`, true)).toBe(null)
})

Deno.test(`a refusal's hold stops the account until it ends`, () => {
  const until = new Date(NOW.getTime() + 3_600_000)
  expect(accountStop(`neatsoft`, true, until, NOW)).toBe(
    `Anthropic refused a run of neatsoft at its usage limit; it waits until ${until.toISOString()}`,
  )
  expect(accountStop(`neatsoft`, true, until, until)).toBe(null)
  expect(accountStop(`neatsoft`, false, until, NOW)).toBe(`No sign-in for account neatsoft`)
})

Deno.test(`a project is held by its own account only, never personal's, and its stop comes first`, () => {
  const held = inputs({
    accounts: new Map([[`pursekin`, `neatsoft`]]),
    accountHolds: new Map([[`neatsoft`, `No sign-in for account neatsoft`]]),
  })
  expect(projectHold(held, `pursekin`)).toBe(
    `its account is held: No sign-in for account neatsoft`,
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
  expect(projectHold(personal, `pursekin`)).toBe(null)
  const stopped = { ...held, stops: new Map([[`pursekin`, `broken CI`]]) }
  expect(projectHold(stopped, `pursekin`)).toBe(`its project is stopped: broken CI`)
})

Deno.test(`a project whose group reached its daily limit is held, another group's is not, and its own stop or account hold comes first`, () => {
  const reason = groupLimitStop(`Clients`, 50_000_000, 50)!
  const held = inputs({
    accounts: new Map([[`pursekin`, `neatsoft`], [`seed`, `personal`]]),
    groupHolds: new Map([[`pursekin`, reason]]),
  })
  expect(projectHold(held, `pursekin`)).toBe(
    `its group is held: group Clients spent $50.00 today, its $50 daily limit`,
  )
  expect(projectHold(held, `seed`)).toBe(null)
  const account = { ...held, accountHolds: new Map([[`neatsoft`, `No sign-in`]]) }
  expect(projectHold(account, `pursekin`)).toBe(`its account is held: No sign-in`)
  const stopped = { ...held, stops: new Map([[`pursekin`, `broken CI`]]) }
  expect(projectHold(stopped, `pursekin`)).toBe(`its project is stopped: broken CI`)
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

Deno.test(`a ceiling the dashboard would refuse is none`, () => {
  expect(ceilingOf(`2`)).toBe(2)
  for (const bad of [undefined, `0`, `-1`, `two`, `1.5`]) expect(ceilingOf(bad)).toBe(null)
})

Deno.test(`a run's project is its column, else its issue's repository, else its folder`, () => {
  expect(runProject(`seed`, `spy4x/pursekin#1`, `/`)).toBe(`seed`)
  expect(runProject(null, `spy4x/pursekin#1`, `/`)).toBe(`pursekin`)
  expect(runProject(null, null, `/home/me/sync/code/worktrees/seed/feat/x`)).toBe(`seed`)
  expect(runProject(null, null, `/home/me/sync/code/oko`)).toBe(`oko`)
  expect(runProject(null, null, `/home/me/sync/code`)).toBe(`workspace`)
  expect(runProject(null, null, `/tmp`)).toBe(`other`)
})

Deno.test(`a planning input that is no { at, refs } of owner/repo#n is none`, () => {
  const good = { at: `2026-11-12T05:00:00.000Z`, refs: [`spy4x/pursekin#1`] }
  expect(planInputOf(JSON.stringify(good))).toEqual(good)
  for (
    const bad of [
      `not json`,
      `null`,
      JSON.stringify({ ...good, at: `soon` }),
      JSON.stringify({ ...good, at: 5 }),
      JSON.stringify({ ...good, refs: [`pursekin#1`] }),
      JSON.stringify({ at: good.at }),
    ]
  ) {
    expect(planInputOf(bad)).toBe(null)
  }
})
