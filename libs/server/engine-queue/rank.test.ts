/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import {
  type Policy,
  type Ranking,
  rankProjects,
  scheduledItems,
  scheduleItems,
  type Standing,
} from "./rank.ts"
import { item } from "./testing/inputs.ts"

const NOW = Date.parse(`2026-11-12T05:00:00.000Z`)
const HOUR = 3600_000
const SHARE: Policy = { mode: `share`, waitHours: 6 }
const NO_WAIT: Policy = { mode: `share`, waitHours: 0 }

/** A project at `position` with weight 1, no focus, no hours, started an hour ago, idle, no pace. */
const standing = (name: string, position: number, over: Partial<Standing> = {}): Standing => ({
  name,
  position,
  weight: 1,
  focused: false,
  runHours: 0,
  lastStart: NOW - HOUR,
  running: 0,
  pace: 0,
  ...over,
})

/** The ranked names with their reasons. */
const ranked = (
  standings: Standing[],
  policy: Policy,
  queued?: (name: string) => boolean,
) => rankProjects(standings, policy, NOW, queued).map((r) => [r.standing.name, r.reason])

Deno.test(`a project never started past the longest wait goes first, ahead of a focused one`, () => {
  expect(
    ranked([standing(`f`, 0, { focused: true }), standing(`a`, 1, { lastStart: null })], SHARE),
  )
    .toEqual([[`a`, `wait`], [`f`, `focus`]])
})

Deno.test(`of two projects past the longest wait, the one that started longest ago goes first`, () => {
  expect(ranked([
    standing(`a`, 0, { lastStart: NOW - 7 * HOUR }),
    standing(`b`, 1, { lastStart: NOW - 8 * HOUR }),
  ], SHARE)).toEqual([[`b`, `wait`], [`a`, `wait`]])
})

Deno.test(`a project with a run running takes no longest wait`, () => {
  expect(ranked([standing(`a`, 0, { lastStart: null, running: 1 })], SHARE))
    .toEqual([[`a`, `share`]])
})

Deno.test(`a project of weight 0 past the longest wait is spare, not waited`, () => {
  expect(ranked([standing(`a`, 0, { lastStart: null, weight: 0 })], SHARE))
    .toEqual([[`a`, `spare`]])
})

Deno.test(`a longest wait of 0 gives nobody the wait`, () => {
  expect(ranked([standing(`a`, 0, { lastStart: null })], NO_WAIT)).toEqual([[`a`, `share`]])
})

Deno.test(`a project that started 5 hours ago under a 6-hour longest wait is not waited`, () => {
  expect(ranked([standing(`a`, 0, { lastStart: NOW - 5 * HOUR })], SHARE))
    .toEqual([[`a`, `share`]])
})

Deno.test(`a focused project goes ahead of an unfocused one earlier in the order`, () => {
  expect(ranked([standing(`b`, 0), standing(`a`, 1, { focused: true })], NO_WAIT))
    .toEqual([[`a`, `focus`], [`b`, `share`]])
})

Deno.test(`in share mode, fewer run hours per weight go first`, () => {
  expect(ranked([
    standing(`a`, 0, { runHours: 4, weight: 2 }),
    standing(`b`, 1, { runHours: 1, weight: 1 }),
  ], NO_WAIT)).toEqual([[`b`, `share`], [`a`, `share`]])
})

Deno.test(`in strict mode, the earlier place in the order goes first, whatever the hours`, () => {
  expect(ranked([
    standing(`b`, 1, { runHours: 1, weight: 1 }),
    standing(`a`, 0, { runHours: 4, weight: 2 }),
  ], { mode: `strict`, waitHours: 0 })).toEqual([[`a`, `order`], [`b`, `order`]])
})

Deno.test(`a project of weight 0 goes after every weighted one, though first in the order`, () => {
  expect(ranked([standing(`c`, 0, { weight: 0 }), standing(`d`, 1)], NO_WAIT))
    .toEqual([[`d`, `share`], [`c`, `spare`]])
})

Deno.test(`a starved project with no queued work takes no longest wait`, () => {
  expect(ranked([standing(`a`, 0, { lastStart: null })], SHARE, () => false))
    .toEqual([[`a`, `share`]])
})

Deno.test(`in share mode, of two equal shares the one whose account is behind its pace goes first`, () => {
  expect(ranked([standing(`a`, 0), standing(`b`, 1, { pace: 1.5 })], NO_WAIT))
    .toEqual([[`b`, `share`], [`a`, `share`]])
})

Deno.test(`in share mode, shares in one band with equal pace go by the exact share`, () => {
  expect(
    ranked([standing(`a`, 0, { runHours: 0.4 }), standing(`b`, 1, { runHours: 0.1 })], NO_WAIT),
  )
    .toEqual([[`b`, `share`], [`a`, `share`]])
})

Deno.test(`in share mode, a lower share in a lower band goes first, whatever the pace`, () => {
  expect(ranked([
    standing(`a`, 0, { runHours: 2, pace: 5 }),
    standing(`b`, 1, { runHours: 0.2 }),
  ], NO_WAIT)).toEqual([[`b`, `share`], [`a`, `share`]])
})

Deno.test(`in strict mode, the order goes first, whatever the pace`, () => {
  expect(
    ranked([standing(`a`, 0), standing(`b`, 1, { pace: 5 })], { mode: `strict`, waitHours: 0 }),
  )
    .toEqual([[`a`, `order`], [`b`, `order`]])
})

Deno.test(`a focused project goes ahead of an unfocused one behind its pace`, () => {
  expect(ranked([standing(`b`, 0, { pace: 5 }), standing(`a`, 1, { focused: true })], NO_WAIT))
    .toEqual([[`a`, `focus`], [`b`, `share`]])
})

Deno.test(`a project past the longest wait goes ahead of one behind its pace`, () => {
  expect(ranked([standing(`b`, 0, { pace: 5 }), standing(`a`, 1, { lastStart: null })], SHARE))
    .toEqual([[`a`, `wait`], [`b`, `share`]])
})

Deno.test(`a project of weight 0 goes after a weighted one, whatever its pace`, () => {
  expect(ranked([standing(`c`, 0, { weight: 0, pace: 5 }), standing(`d`, 1)], NO_WAIT))
    .toEqual([[`d`, `share`], [`c`, `spare`]])
})

const issues = (project: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${project}#${i + 1}`)
const projectOf = (item: string) => item.split(`#`)[0]

Deno.test(`scheduled items interleave by run hours per weight and keep each project's order`, () => {
  const items = [...issues(`a`, 4), ...issues(`b`, 2)]
  const standings = [
    standing(`a`, 0, { weight: 2, lastStart: null }),
    standing(`b`, 1, { lastStart: null }),
  ]
  expect(scheduleItems(items, projectOf, standings, SHARE, NOW))
    .toEqual([`a#1`, `b#1`, `a#2`, `a#3`, `b#2`, `a#4`])
})

Deno.test(`a project behind its pace takes the first item, then shares by run hours again`, () => {
  const items = [...issues(`a`, 2), ...issues(`b`, 2)]
  const standings = [standing(`a`, 0), standing(`b`, 1, { pace: 2 })]
  expect(scheduleItems(items, projectOf, standings, NO_WAIT, NOW))
    .toEqual([`b#1`, `a#1`, `b#2`, `a#2`])
})

Deno.test(`an item of a project with no standing competes at weight 1 after the known ones`, () => {
  const items = [`x#1`, ...issues(`a`, 2)]
  expect(scheduleItems(items, projectOf, [standing(`a`, 0)], NO_WAIT, NOW))
    .toEqual([`a#1`, `x#1`, `a#2`])
})

Deno.test(`every item of a weight-0 project is scheduled after all others`, () => {
  const items = [`z#1`, `a#1`, `z#2`, `a#2`]
  const standings = [standing(`z`, 0, { weight: 0, lastStart: null }), standing(`a`, 1)]
  expect(scheduleItems(items, projectOf, standings, SHARE, NOW))
    .toEqual([`a#1`, `a#2`, `z#1`, `z#2`])
})

/** pursekin behind seed by run hours, both weight 1, no longest wait. */
const RANKING: Ranking = {
  policy: NO_WAIT,
  standings: [standing(`pursekin`, 0, { runHours: 3 }), standing(`seed`, 1)],
}
const refs = (items: { issue: string }[]) => items.map((each) => each.issue)

Deno.test(`a pass's items go unblock items first in rank order, then the rest by the ranking`, () => {
  const items = [
    item(`spy4x/pursekin#1`),
    item(`spy4x/pursekin#2`, { source: `unblock:spy4x/seed#9` }),
    item(`spy4x/seed#3`),
    item(`spy4x/pursekin#4`, { source: `unblock:spy4x/oko#9` }),
  ]
  expect(refs(scheduledItems(items, RANKING, new Date(NOW)))).toEqual([
    `spy4x/pursekin#2`,
    `spy4x/pursekin#4`,
    `spy4x/seed#3`,
    `spy4x/pursekin#1`,
  ])
})

Deno.test(`without a ranking a pass's items keep their rank order`, () => {
  const items = [item(`spy4x/pursekin#1`), item(`spy4x/seed#3`)]
  expect(refs(scheduledItems(items, undefined, new Date(NOW))))
    .toEqual([`spy4x/pursekin#1`, `spy4x/seed#3`])
})
