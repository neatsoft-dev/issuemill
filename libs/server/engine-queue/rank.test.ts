import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import {
  type Policy,
  type Ranking,
  rankProjects,
  scheduledItems,
  scheduleItems,
  type Standing,
} from "./rank.ts"
import type { QueueItem } from "./queue.ts"
import { item } from "./testing/inputs.ts"

const NOW = Date.parse(`2026-11-12T05:00:00.000Z`)
const HOUR = 3600_000
const SHARE: Policy = { waitHours: 6 }
const NO_WAIT: Policy = { waitHours: 0 }

/** A project at `position` with weight 1, no hours, started an hour ago, idle, no pace. */
const standing = (name: string, position: number, over: Partial<Standing> = {}): Standing => ({
  name,
  position,
  weight: 1,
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

Deno.test(`a project never started past the longest wait goes first`, () => {
  expect(ranked([standing(`f`, 0), standing(`a`, 1, { lastStart: null })], SHARE))
    .toEqual([[`a`, `wait`], [`f`, `share`]])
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

Deno.test(`fewer run hours per weight go first`, () => {
  expect(ranked([
    standing(`a`, 0, { runHours: 4, weight: 2 }),
    standing(`b`, 1, { runHours: 1, weight: 1 }),
  ], NO_WAIT)).toEqual([[`b`, `share`], [`a`, `share`]])
})

Deno.test(`a project of weight 0 goes after every weighted one, though first in the order`, () => {
  expect(ranked([standing(`c`, 0, { weight: 0 }), standing(`d`, 1)], NO_WAIT))
    .toEqual([[`d`, `share`], [`c`, `spare`]])
})

Deno.test(`a starved project with no queued work takes no longest wait`, () => {
  expect(ranked([standing(`a`, 0, { lastStart: null })], SHARE, () => false))
    .toEqual([[`a`, `share`]])
})

Deno.test(`of two equal shares the one whose account is behind its pace goes first`, () => {
  expect(ranked([standing(`a`, 0), standing(`b`, 1, { pace: 1.5 })], NO_WAIT))
    .toEqual([[`b`, `share`], [`a`, `share`]])
})

Deno.test(`shares in one band with equal pace go by the exact share`, () => {
  expect(
    ranked([standing(`a`, 0, { runHours: 0.4 }), standing(`b`, 1, { runHours: 0.1 })], NO_WAIT),
  )
    .toEqual([[`b`, `share`], [`a`, `share`]])
})

Deno.test(`a lower share in a lower band goes first, whatever the pace`, () => {
  expect(ranked([
    standing(`a`, 0, { runHours: 2, pace: 5 }),
    standing(`b`, 1, { runHours: 0.2 }),
  ], NO_WAIT)).toEqual([[`b`, `share`], [`a`, `share`]])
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
/** The walk over `items`, none unranked, where `took` says which take a slot. */
const scheduled = (
  items: string[],
  standings: Standing[],
  policy: Policy,
  took: (item: string) => boolean = () => true,
) => [...scheduleItems(items, projectOf, standings, policy, NOW, () => false, took)]

Deno.test(`scheduled items interleave by run hours per weight and keep each project's order`, () => {
  const items = [...issues(`a`, 4), ...issues(`b`, 2)]
  const standings = [
    standing(`a`, 0, { weight: 2, lastStart: null }),
    standing(`b`, 1, { lastStart: null }),
  ]
  expect(scheduled(items, standings, SHARE))
    .toEqual([`a#1`, `b#1`, `a#2`, `a#3`, `b#2`, `a#4`])
})

Deno.test(`a project behind its pace takes the first item, then shares by run hours again`, () => {
  const items = [...issues(`a`, 2), ...issues(`b`, 2)]
  const standings = [standing(`a`, 0), standing(`b`, 1, { pace: 2 })]
  expect(scheduled(items, standings, NO_WAIT))
    .toEqual([`b#1`, `a#1`, `b#2`, `a#2`])
})

Deno.test(`an item of a project with no standing competes at weight 1 after the known ones`, () => {
  const items = [`x#1`, ...issues(`a`, 2)]
  expect(scheduled(items, [standing(`a`, 0)], NO_WAIT))
    .toEqual([`a#1`, `x#1`, `a#2`])
})

Deno.test(`every item of a weight-0 project is scheduled after all others`, () => {
  const items = [`z#1`, `a#1`, `z#2`, `a#2`]
  const standings = [standing(`z`, 0, { weight: 0, lastStart: null }), standing(`a`, 1)]
  expect(scheduled(items, standings, SHARE))
    .toEqual([`a#1`, `a#2`, `z#1`, `z#2`])
})

Deno.test(`a project past the longest wait keeps first place until one of its items takes a slot`, () => {
  const items = [...issues(`busy`, 10), ...issues(`starved`, 4)]
  const standings = [standing(`busy`, 0), standing(`starved`, 1, { lastStart: null })]
  const held = new Set([`starved#1`, `starved#2`, `starved#3`])
  const started: string[] = []
  // Two free slots.
  const walk = scheduled(
    items,
    standings,
    { waitHours: 24 },
    (item) => !held.has(item) && started.push(item) <= 2,
  )
  expect(walk.slice(0, 5))
    .toEqual([`starved#1`, `starved#2`, `starved#3`, `starved#4`, `busy#1`])
})

Deno.test(`an item that takes no slot adds no run hours to its project`, () => {
  const items = [...issues(`a`, 3), ...issues(`b`, 2)]
  const skipped = new Set([`a#1`, `a#2`])
  expect(scheduled(
    items,
    [standing(`a`, 0), standing(`b`, 1)],
    NO_WAIT,
    (item) => !skipped.has(item),
  ))
    .toEqual([`a#1`, `a#2`, `a#3`, `b#1`, `b#2`])
})

/** shop behind seed by run hours, both weight 1, no longest wait. */
const RANKING: Ranking = {
  policy: NO_WAIT,
  standings: [standing(`shop`, 0, { runHours: 3 }), standing(`seed`, 1)],
}
const refs = (items: { issue: string }[]) => items.map((each) => each.issue)
/** A pass's walk over `items` in which every item takes a slot. */
const walked = (
  items: QueueItem[],
  ranking: Ranking | undefined,
) => [...scheduledItems(items, ranking, new Date(NOW), () => true)]

Deno.test(`after one unblock start the first ranked project gets a turn`, () => {
  const items = [
    item(`acme/shop#1`),
    item(`acme/shop#2`, { source: `unblock:spy4x/seed#9` }),
    item(`spy4x/seed#3`),
    item(`acme/shop#4`, { source: `unblock:acme/oko#9` }),
  ]
  expect(refs(walked(items, RANKING))).toEqual([
    `acme/shop#2`,
    `spy4x/seed#3`,
    `acme/shop#4`,
    `acme/shop#1`,
  ])
})

const blocker = (ref: string) => item(ref, { source: `unblock:acme/app#9` })

Deno.test(`#2969 a spare blocker waits for weighted work, then gets the first spare turn`, () => {
  const spare = item(`acme/tools#1`)
  const dependency = blocker(`acme/lib#1`)
  const ready = item(`acme/app#2`)
  const priorities = {
    policy: NO_WAIT,
    standings: [
      standing(`tools`, 0, { weight: 0 }),
      standing(`lib`, 1, { weight: 0 }),
      standing(`app`, 2),
    ],
  }
  const items = [dependency, spare, ready]
  expect(walked(items, priorities)).toEqual([ready, dependency, spare])
  priorities.standings[2].weight = 0
  expect(walked(items, priorities)).toEqual([dependency, spare, ready])
})

const ranking = {
  policy: NO_WAIT,
  standings: [
    standing(`app`, 0),
    standing(`lib`, 1, { runHours: 4 }),
    standing(`tools`, 2, { runHours: 5 }),
  ],
}

Deno.test(`#2659 after a blocker, spare work waits for every weighted project`, () => {
  const first = blocker(`acme/app#1`)
  const next = item(`acme/app#2`)
  const spare = item(`acme/lib#1`)
  const other = item(`acme/tools#1`)
  const priorities = {
    policy: NO_WAIT,
    standings: [
      standing(`app`, 0),
      standing(`lib`, 1, { weight: 0 }),
      standing(`tools`, 2, { runHours: 5 }),
    ],
  }
  const items = [first, spare, next]
  expect(walked(items, priorities)).toEqual([first, next, spare])
  const skipped = scheduledItems(items, priorities, new Date(NOW), (row) => row !== next)
  expect([...skipped]).toEqual([first, next, spare])
  expect(walked([...items, other], priorities)).toEqual([first, other, next, spare])
})

Deno.test(`#2659 fresh dependencies leave a turn for urgent work every pass`, () => {
  for (const n of [1, 3, 5]) {
    const first = blocker(`acme/lib#${n}`)
    const urgent = item(`acme/app#${n}`)
    const items = [first, blocker(`acme/lib#${n + 1}`), blocker(`acme/tools#1`), urgent]
    expect(refs(walked(items, ranking).slice(0, 2))).toEqual([first.issue, urgent.issue])
  }
})

Deno.test(`when the first project also has blockers it shares starts and tries its blockers first`, () => {
  const items = [
    item(`acme/app#1`),
    blocker(`acme/app#2`),
    blocker(`acme/app#3`),
    blocker(`acme/lib#1`),
  ]
  expect(refs(walked(items, ranking))).toEqual([
    `acme/app#2`,
    `acme/lib#1`,
    `acme/app#3`,
    `acme/app#1`,
  ])
})

Deno.test(`a skipped blocker keeps the first opportunity and a skipped project leaves both starts free`, () => {
  const a = blocker(`acme/lib#1`)
  const b = blocker(`acme/lib#2`)
  const c = item(`acme/app#1`)
  const d = item(`acme/app#2`)
  const items = [a, b, c, d]
  const cases = [
    { skip: [a], expected: [b, c] },
    { skip: [c, d], expected: [a, b] },
    { skip: [a, b], expected: [c, d] },
  ]
  for (const { skip, expected } of cases) {
    const took = (row: QueueItem) => !skip.includes(row)
    const order = [...scheduledItems(items, ranking, new Date(NOW), took)]
    expect(refs(order.filter(took).slice(0, 2))).toEqual(refs(expected))
  }
})

Deno.test(`finishing work leaves the other project's new turn open`, () => {
  const finish = item(`acme/lib#1`)
  const items = [blocker(`acme/app#1`), blocker(`acme/app#2`), finish, item(`acme/lib#2`)]
  const order = scheduledItems(
    items,
    ranking,
    new Date(NOW),
    (row) => row === finish ? `finishing` : true,
  )
  expect(refs([...order])).toEqual([`acme/app#1`, `acme/lib#1`, `acme/lib#2`, `acme/app#2`])
})

Deno.test(`without a ranking a pass's items keep their rank order`, () => {
  const items = [item(`acme/shop#1`), item(`acme/app#3`), blocker(`acme/shop#4`)]
  expect(refs(walked(items, undefined)))
    .toEqual([`acme/shop#1`, `acme/app#3`, `acme/shop#4`])
})
