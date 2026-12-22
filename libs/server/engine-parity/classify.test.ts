import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { toolingWaits } from "@server/engine-queue/milestone-first.ts"
import { GATE_SOURCE } from "@server/engine-queue/gate-sweep.ts"
import {
  anotherRunWorks,
  blockedReason,
  CHECKS_RUNNING,
  DecisionKind,
  MERGING,
  oldQueueHolds,
  RELEASING,
  WAITS_IN_QUEUE,
  waitsInQueue,
  WATCHING,
} from "@server/engine-queue/queue.ts"
import { ceilingReached, projectFull } from "@server/engine-queue/room.ts"
import {
  compareDay,
  type DecisionRow,
  type OldQueueEntry,
  type OldRun,
  type ReportInputs,
} from "@server/engine-queue/shadow-report.ts"
import {
  Cause,
  causeText,
  classifyQueue,
  HOLD_MOMENT_MS,
  type LoadHolds,
  type ParityRelease,
} from "./classify.ts"

const DAY = `2026-11-12`
const at = (time: string) => new Date(`${DAY}T${time}:00.000Z`)
const SEED = `spy4x/seed`

function decision(
  time: string,
  issue: string | null,
  over: Partial<DecisionRow> = {},
): DecisionRow {
  return {
    tickId: `tick-${time}`,
    at: at(time),
    project: `seed`,
    issue,
    kind: DecisionKind.Skipped,
    reason: projectFull(`seed`, 2, 2),
    rank: 1,
    waitsOn: [],
    ...over,
  }
}

const run = (time: string, issue: string, over: Partial<OldRun> = {}): OldRun => ({
  issue,
  project: `seed`,
  startedAt: at(time),
  endedAt: null,
  status: `running`,
  ...over,
})

/** A pass of another project at 08:00, so the window reaches past the old starts. */
const LAST = decision(`08:00`, null, {
  project: `other`,
  kind: DecisionKind.Stopped,
  reason: `paused`,
  rank: null,
})

/** A day neither engine was held for load. */
const NO_HOLDS: LoadHolds = { newTicks: new Set(), old: [] }

/** The classified lines of one day, keyed by issue. */
function classify(
  decisions: DecisionRow[],
  runs: OldRun[],
  queue: OldQueueEntry[] = [],
  holds: LoadHolds = NO_HOLDS,
  releases: readonly ParityRelease[] = [],
) {
  const inputs: ReportInputs = { day: DAY, decisions: [...decisions, LAST], runs, queue }
  const lines = classifyQueue(compareDay(inputs), inputs.decisions, holds, releases)
  return Object.fromEntries(lines.map((line) => [line.issue, line]))
}

Deno.test(`an old start first in line for its project's slot is explained: the slot was taken first`, () => {
  const lines = classify([
    decision(`05:00`, `${SEED}#1`, { rank: 3 }),
    decision(`05:00`, `${SEED}#2`, { rank: 4 }),
    // Better ranked, but in another project or another tick: neither holds #1 back.
    decision(`05:00`, `acme/oko#1`, { project: `oko`, reason: projectFull(`oko`, 1, 1) }),
    decision(`04:50`, `${SEED}#9`, { rank: 1 }),
  ], [run(`05:04`, `${SEED}#1`)])
  expect(lines[`${SEED}#1`]).toMatchObject({
    only: `old`,
    project: `seed`,
    cause: Cause.SlotTakenFirst,
    explained: true,
    detail: null,
  })
})

Deno.test(`an old start ranked behind another slot skip of its project is unexplained and names it`, () => {
  const lines = classify([
    decision(`05:00`, `${SEED}#1`, { rank: 3 }),
    decision(`05:00`, `${SEED}#2`, { rank: 4 }),
    decision(`05:00`, `${SEED}#0`, { rank: 2 }),
  ], [run(`05:04`, `${SEED}#2`)])
  expect(lines[`${SEED}#2`]).toMatchObject({
    cause: Cause.RankedBehind,
    explained: false,
    detail: `${SEED}#0`,
  })
  expect(causeText(lines[`${SEED}#2`])).toBe(
    `skipped for its project's lead slot, ranked behind ${SEED}#0`,
  )
})

Deno.test(`an equal rank is broken by issue, as the tick orders its pass`, () => {
  const pass = [
    decision(`05:00`, `${SEED}#1`, { rank: 3 }),
    decision(`05:00`, `${SEED}#2`, { rank: 3 }),
  ]
  expect(classify(pass, [run(`05:04`, `${SEED}#1`)])[`${SEED}#1`].cause).toBe(Cause.SlotTakenFirst)
  expect(classify(pass, [run(`05:05`, `${SEED}#2`)])[`${SEED}#2`]).toMatchObject({
    cause: Cause.RankedBehind,
    detail: `${SEED}#1`,
  })
})

Deno.test(`an old start behind a slot skip the old engine started after the pass and before it is explained`, () => {
  const lines = classify([
    decision(`05:00`, `${SEED}#1`, { rank: 3 }),
    decision(`05:00`, `${SEED}#2`, { rank: 4 }),
  ], [run(`05:04`, `${SEED}#1`), run(`05:04`, `${SEED}#2`)])
  expect(lines[`${SEED}#2`]).toMatchObject({
    cause: Cause.SlotsFreedTogether,
    explained: true,
    detail: null,
  })
  expect(causeText(lines[`${SEED}#2`])).toBe(
    `several slots freed at once; the old engine started the issues ranked ahead too, before this one`,
  )
})

Deno.test(`a slot skip ahead counts as started when both engines later chose it`, () => {
  const lines = classify([
    decision(`05:00`, `${SEED}#1`, { rank: 3 }),
    decision(`05:00`, `${SEED}#2`, { rank: 4 }),
    decision(`05:10`, `${SEED}#1`, { kind: DecisionKind.WouldStart, reason: `next`, rank: 3 }),
  ], [run(`05:03`, `${SEED}#1`), run(`05:04`, `${SEED}#2`)])
  expect(lines[`${SEED}#1`]).toBeUndefined()
  expect(lines[`${SEED}#2`]).toMatchObject({ cause: Cause.SlotsFreedTogether, explained: true })
})

Deno.test(`an old start behind two slot skips, only one started by the old engine, names the other`, () => {
  const lines = classify([
    decision(`05:00`, `${SEED}#1`, { rank: 2 }),
    decision(`05:00`, `${SEED}#2`, { rank: 3 }),
    decision(`05:00`, `${SEED}#3`, { rank: 4 }),
  ], [run(`05:03`, `${SEED}#1`), run(`05:04`, `${SEED}#3`)])
  expect(lines[`${SEED}#3`]).toMatchObject({
    cause: Cause.RankedBehind,
    explained: false,
    detail: `${SEED}#2`,
  })
})

Deno.test(`a slot skip ahead that the old engine started only after this start holds it back`, () => {
  const lines = classify([
    decision(`05:00`, `${SEED}#1`, { rank: 3 }),
    decision(`05:00`, `${SEED}#2`, { rank: 4 }),
  ], [run(`05:04`, `${SEED}#2`), run(`05:06`, `${SEED}#1`)])
  expect(lines[`${SEED}#2`]).toMatchObject({ cause: Cause.RankedBehind, detail: `${SEED}#1` })
})

Deno.test(`a slot skip ahead that the old engine started only before the pass holds it back`, () => {
  const lines = classify([
    decision(`04:50`, null, { project: `other`, kind: DecisionKind.Stopped, reason: `paused` }),
    decision(`05:00`, `${SEED}#1`, { rank: 3 }),
    decision(`05:00`, `${SEED}#2`, { rank: 4 }),
  ], [run(`04:55`, `${SEED}#1`), run(`05:04`, `${SEED}#2`)])
  expect(lines[`${SEED}#2`]).toMatchObject({ cause: Cause.RankedBehind, detail: `${SEED}#1` })
})

Deno.test(`an old start after a pass the overall ceiling stopped is explained`, () => {
  const ceiling = decision(`05:00`, null, {
    project: null,
    kind: DecisionKind.Stopped,
    reason: ceilingReached(4, 4),
    rank: null,
  })
  const lines = classify([ceiling], [run(`05:04`, `${SEED}#1`)])
  expect(lines[`${SEED}#1`]).toMatchObject({ cause: Cause.CeilingTakenFirst, explained: true })
})

/** A pass that stopped before the queue, for every project. */
const stop = (time: string, reason: string) =>
  decision(time, null, { project: null, kind: DecisionKind.Stopped, reason, rank: null })

Deno.test(`a slot skip is not the cause when a later pass before the start stopped for load`, () => {
  const lines = classify([
    decision(`01:00`, `${SEED}#1`),
    stop(`01:10`, `load 40 is above 16`),
    stop(`02:00`, `load 40 is above 16`),
    stop(`05:00`, `load 40 is above 16`),
  ], [run(`05:05`, `${SEED}#1`)])
  expect(lines[`${SEED}#1`]).toMatchObject({
    cause: Cause.NewEngineStopped,
    explained: false,
    detail: `load 40 is above 16`,
  })
  expect(causeText(lines[`${SEED}#1`])).toBe(
    `the new engine's latest pass before the start stopped: load 40 is above 16`,
  )
})

Deno.test(`a slot skip followed by a pass the overall ceiling stopped is explained by the ceiling`, () => {
  const lines = classify([
    decision(`01:00`, `${SEED}#1`),
    stop(`05:00`, ceilingReached(4, 4)),
  ], [run(`05:05`, `${SEED}#1`)])
  expect(lines[`${SEED}#1`]).toMatchObject({ cause: Cause.CeilingTakenFirst, explained: true })
})

Deno.test(`a slot skip in the latest pass before the start is explained, whatever stopped earlier passes`, () => {
  const lines = classify([
    stop(`01:10`, `load 40 is above 16`),
    decision(`05:00`, `${SEED}#1`),
  ], [run(`05:05`, `${SEED}#1`)])
  expect(lines[`${SEED}#1`]).toMatchObject({ cause: Cause.SlotTakenFirst, explained: true })
})

Deno.test(`a slot skip is not the cause when the latest pass before the start has no row on the issue`, () => {
  const lines = classify([
    decision(`01:00`, `${SEED}#1`),
    decision(`05:00`, `${SEED}#2`, { kind: DecisionKind.WouldStart, reason: `next in the queue` }),
  ], [run(`05:05`, `${SEED}#1`)])
  expect(lines[`${SEED}#1`]).toMatchObject({ cause: Cause.NotInLatestPass, explained: false })
})

Deno.test(`a skip or stop for another reason than a lead slot is unexplained`, () => {
  const lines = classify([
    decision(`05:00`, `${SEED}#1`, { reason: `another run works on ${SEED}#1` }),
    decision(`05:00`, `${SEED}#2`, {
      kind: DecisionKind.Stopped,
      reason: projectFull(`seed`, 2, 2),
    }),
    decision(`05:00`, `${SEED}#3`, { reason: `seed has 2 of 2 lead runs, held` }),
    decision(`05:00`, null, { project: null, kind: DecisionKind.Stopped, reason: `paused` }),
  ], [run(`05:04`, `${SEED}#1`), run(`05:04`, `${SEED}#2`), run(`05:04`, `${SEED}#3`)])
  for (const issue of [`${SEED}#1`, `${SEED}#2`, `${SEED}#3`]) {
    expect([issue, lines[issue].cause, lines[issue].explained])
      .toEqual([issue, Cause.OtherDecision, false])
  }
  const stopped = classify([
    decision(`05:00`, null, { project: null, kind: DecisionKind.Stopped, reason: `paused` }),
  ], [run(`05:04`, `${SEED}#4`)])
  expect(stopped[`${SEED}#4`].cause).toBe(Cause.OtherDecision)
})

Deno.test(`an old start skipped as watching or waiting is explained: the old engine woke it first`, () => {
  const lines = classify([
    decision(`05:00`, `${SEED}#1`, { reason: WATCHING }),
    decision(`05:00`, `${SEED}#2`, { reason: oldQueueHolds(`waiting`) }),
  ], [run(`05:04`, `${SEED}#1`), run(`05:04`, `${SEED}#2`)])
  for (const issue of [`${SEED}#1`, `${SEED}#2`]) {
    expect(lines[issue]).toMatchObject({ cause: Cause.WokenFirst, explained: true, detail: null })
  }
  expect(causeText(lines[`${SEED}#1`])).toBe(
    `the condition it waited on was met; the old engine saw it before the new engine's next pass`,
  )
})

const parked = (time: string, issue: string) => decision(time, issue, { reason: WAITS_IN_QUEUE })

Deno.test(`an old start of an item waiting in the new queue is explained when the next pass let it go`, () => {
  const lines = classify([
    parked(`05:00`, `${SEED}#1`),
    decision(`05:10`, `${SEED}#1`, { reason: `another run works on ${SEED}#1` }),
  ], [run(`05:04`, `${SEED}#1`)])
  expect(lines[`${SEED}#1`]).toMatchObject({ cause: Cause.WokenFirst, explained: true })
})

Deno.test(`an old start of an item waiting in the new queue is explained when the next pass stopped`, () => {
  const lines = classify([parked(`05:00`, `${SEED}#1`)], [run(`05:04`, `${SEED}#1`)])
  expect(lines[`${SEED}#1`]).toMatchObject({ cause: Cause.WokenFirst, explained: true })
})

Deno.test(`a skip that names what the item waits on in the new queue reads as that wait`, () => {
  for (const reason of [waitsInQueue([`${SEED}#4`]), waitsInQueue([])]) {
    const lines = classify([decision(`05:00`, `${SEED}#1`, { reason })], [
      run(`05:04`, `${SEED}#1`),
    ])
    expect(lines[`${SEED}#1`], reason).toMatchObject({ cause: Cause.WokenFirst, explained: true })
  }
})

Deno.test(`an old start of an item the next pass parks again on its blocker stays unexplained`, () => {
  const lines = classify([
    parked(`05:00`, `${SEED}#1`),
    decision(`05:10`, `${SEED}#1`, { kind: DecisionKind.Waiting, reason: `blocked by ${SEED}#4` }),
  ], [run(`05:04`, `${SEED}#1`)])
  expect(lines[`${SEED}#1`]).toMatchObject({ cause: Cause.OtherDecision, explained: false })
})

Deno.test(`a pass that stopped before the queue says nothing: the next pass with a row decides`, () => {
  const stop = decision(`05:10`, null, { kind: DecisionKind.Stopped, reason: `paused`, rank: null })
  const held = classify([parked(`05:00`, `${SEED}#1`), stop, parked(`05:20`, `${SEED}#1`)], [
    run(`05:04`, `${SEED}#1`),
  ])
  expect(held[`${SEED}#1`]).toMatchObject({ cause: Cause.OtherDecision, explained: false })
  const free = classify([parked(`05:00`, `${SEED}#1`), stop], [run(`05:04`, `${SEED}#1`)])
  expect(free[`${SEED}#1`]).toMatchObject({ cause: Cause.WokenFirst, explained: true })
})

Deno.test(`an old start of an item the next pass still holds waiting stays unexplained`, () => {
  const lines = classify([
    parked(`05:00`, `${SEED}#1`),
    parked(`05:10`, `${SEED}#1`),
  ], [run(`05:04`, `${SEED}#1`)])
  expect(lines[`${SEED}#1`]).toMatchObject({ cause: Cause.OtherDecision, explained: false })
})

Deno.test(`an old start at the last pass of an item waiting in the new queue is explained`, () => {
  const decisions = [parked(`05:00`, `${SEED}#1`)]
  const inputs = { day: DAY, decisions, runs: [run(`05:00`, `${SEED}#1`)], queue: [] }
  const [line] = classifyQueue(compareDay(inputs), decisions, NO_HOLDS, [])
  expect(line).toMatchObject({ cause: Cause.WokenFirst, explained: true })
})

Deno.test(`a waiting row on another issue in the next pass does not hold this one`, () => {
  const lines = classify([
    parked(`05:00`, `${SEED}#1`),
    parked(`05:10`, `${SEED}#2`),
  ], [run(`05:04`, `${SEED}#1`)])
  expect(lines[`${SEED}#1`]).toMatchObject({ cause: Cause.WokenFirst, explained: true })
})

const PARKED = `${SEED}#1`
const WAITING_ROW = { kind: DecisionKind.Waiting, reason: blockedReason([`${SEED}#4`]) }

/**
 * The line of an old start at 05:04 on {@link PARKED}, parked at 05:00, with these rows after it.
 * `compareDay` moves an issue the new engine chose to `both`, so the report is built without those
 * rows: the rule on them is read on its own.
 */
function afterStart(...later: DecisionRow[]) {
  const decisions = [parked(`05:00`, PARKED), ...later, LAST]
  const report = compareDay({
    day: DAY,
    decisions: decisions.filter((row) =>
      row.kind !== DecisionKind.WouldStart && row.kind !== DecisionKind.Start &&
      row.kind !== DecisionKind.WouldContinue
    ),
    runs: [run(`05:04`, PARKED)],
    queue: [],
  })
  return classifyQueue(report, decisions, NO_HOLDS, [])[0]
}

/** The rows written only after the tick's `check()` found no open blocker. */
const CLEAR_ROWS: [string, Partial<DecisionRow>][] = [
  [`a would_start of the walk`, { kind: DecisionKind.WouldStart, reason: `next in the queue: p1` }],
  [`a start of the walk`, { kind: DecisionKind.Start, reason: `next in the queue: p1` }],
  [`a skip for running checks`, { reason: `${CHECKS_RUNNING} ${SEED}#7` }],
  [`a skip for another run on the issue`, { reason: anotherRunWorks(PARKED) }],
]

/** The rows that say nothing about the issue's blockers, each as its writer words it. */
const SILENT_ROWS: [string, Partial<DecisionRow>][] = [
  [`a merge in code`, { reason: MERGING }],
  [`a release in code`, { reason: RELEASING }],
  [`a pipeline watch`, { reason: WATCHING }],
  [`a load hold`, { reason: `held: host CPU pressure 50% over 40%` }],
  [`the finish cap`, { reason: `held: 2 finishing runs at the cap of 2` }],
  [`the old queue's hold`, { reason: oldQueueHolds(`waiting`) }],
  [`the lower limits`, { reason: `held for the focus: host CPU pressure 30% over 20%` }],
  [`an idle project`, { reason: `its project is held until 2026-11-13T00:00:00.000Z` }],
  [`a rest after empty parks`, { reason: `parked with nothing done, held until 06:00` }],
  [`tooling behind its milestone`, { reason: toolingWaits(`spy4x/seed#3`) }],
  [`a lead slot`, { reason: projectFull(`seed`, 2, 2) }],
  [`a dropped item`, { kind: DecisionKind.Dropped, reason: `no longer a candidate` }],
  [`an unreadable blocker list`, { reason: `gh could not read what blocks it` }],
  [`too many needs`, { reason: `it names 51 issues it needs first, over 50` }],
  [`a live planning run`, { kind: DecisionKind.Plan, reason: `plan ${SEED}: 2 candidates` }],
  [`a continuation`, { kind: DecisionKind.WouldContinue, reason: `continue parked run r1` }],
  [`a refused continuation`, { reason: `continue r1: ${anotherRunWorks(PARKED)}` }],
  [`a gate-sweep start`, {
    kind: DecisionKind.WouldStart,
    reason: `${GATE_SOURCE}: ${SEED}#9 passed its gate on abc1234, so merge on`,
  }],
  [`a gate-sweep skip`, { reason: `${GATE_SOURCE} left ${SEED}#9: a run holds ${PARKED}` }],
  [`an unknown reason`, { reason: `a reason no writer has yet` }],
]

for (const [name, row] of CLEAR_ROWS) {
  Deno.test(`an old start is explained when the next row is clear: ${name}`, () => {
    expect(afterStart(decision(`05:10`, PARKED, row))).toMatchObject({
      cause: Cause.WokenFirst,
      explained: true,
    })
  })
}

Deno.test(`an old start is unexplained when the next pass still records it as waiting`, () => {
  expect(afterStart(parked(`05:10`, PARKED)).cause).toBe(Cause.OtherDecision)
})

for (const [name, row] of SILENT_ROWS) {
  Deno.test(`a later waiting row decides past a row that says nothing: ${name}`, () => {
    const line = afterStart(decision(`05:10`, PARKED, row), decision(`05:20`, PARKED, WAITING_ROW))
    expect(line).toMatchObject({ cause: Cause.OtherDecision, explained: false })
  })

  Deno.test(`a later clear row decides past a row that says nothing: ${name}`, () => {
    const line = afterStart(
      decision(`05:10`, PARKED, row),
      decision(`05:20`, PARKED, { reason: anotherRunWorks(PARKED) }),
    )
    expect(line).toMatchObject({ cause: Cause.WokenFirst, explained: true })
  })

  Deno.test(`rows that say nothing, to the end of the day, explain nothing: ${name}`, () => {
    const line = afterStart(decision(`05:10`, PARKED, row), decision(`05:20`, PARKED, row))
    expect(line).toMatchObject({ cause: Cause.OtherDecision, explained: false })
  })
}

Deno.test(`the oldest pass that decides wins over a later one`, () => {
  const clearFirst = afterStart(
    decision(`05:10`, PARKED, { reason: anotherRunWorks(PARKED) }),
    decision(`05:20`, PARKED, WAITING_ROW),
  )
  expect(clearFirst.cause).toBe(Cause.WokenFirst)
  const heldFirst = afterStart(
    decision(`05:10`, PARKED, WAITING_ROW),
    decision(`05:20`, PARKED, { reason: anotherRunWorks(PARKED) }),
  )
  expect(heldFirst.cause).toBe(Cause.OtherDecision)
})

Deno.test(`a hold and a clear row in one pass leave the old start unexplained`, () => {
  const clear = decision(`05:10`, PARKED, { reason: anotherRunWorks(PARKED), rank: 1 })
  const named = { reason: waitsInQueue([`${SEED}#4`]) }
  for (const hold of [WAITING_ROW, { reason: WAITS_IN_QUEUE }, named]) {
    const line = afterStart(clear, decision(`05:10`, PARKED, { ...hold, rank: 2 }))
    expect(line).toMatchObject({ cause: Cause.OtherDecision, explained: false })
  }
})

Deno.test(`a clear row on another issue says nothing about this one`, () => {
  const line = afterStart(
    decision(`05:10`, PARKED, { reason: projectFull(`seed`, 2, 2) }),
    decision(`05:10`, `${SEED}#2`, { reason: anotherRunWorks(`${SEED}#2`) }),
  )
  expect(line.cause).toBe(Cause.OtherDecision)
})

Deno.test(`a skip naming another issue's run is not clear`, () => {
  const line = afterStart(decision(`05:10`, PARKED, { reason: anotherRunWorks(`${SEED}#2`) }))
  expect(line.cause).toBe(Cause.OtherDecision)
})

Deno.test(`an old start skipped for a near reason, or held done or blocked, stays unexplained`, () => {
  const reasons = [
    `${WATCHING}, later`,
    oldQueueHolds(`done`),
    oldQueueHolds(`blocked`),
    `${oldQueueHolds(`waiting`)} still`,
    MERGING,
  ]
  const lines = classify(
    reasons.map((reason, index) => decision(`05:00`, `${SEED}#${index + 1}`, { reason })),
    reasons.map((_, index) => run(`05:04`, `${SEED}#${index + 1}`)),
  )
  reasons.forEach((_, index) => {
    expect(lines[`${SEED}#${index + 1}`]).toMatchObject({
      cause: Cause.OtherDecision,
      explained: false,
    })
  })
})

Deno.test(`a stop that reads like a wake skip stays unexplained`, () => {
  const lines = classify([
    decision(`05:00`, `${SEED}#1`, { kind: DecisionKind.Stopped, reason: WATCHING }),
  ], [run(`05:04`, `${SEED}#1`)])
  expect(lines[`${SEED}#1`]).toMatchObject({ cause: Cause.OtherDecision, explained: false })
})

Deno.test(`a wake skip in an earlier pass does not explain a later pass's stop`, () => {
  const lines = classify([
    decision(`05:00`, `${SEED}#1`, { reason: WATCHING }),
    decision(`05:02`, null, { kind: DecisionKind.Stopped, reason: `paused`, rank: null }),
  ], [run(`05:04`, `${SEED}#1`)])
  expect(lines[`${SEED}#1`]).toMatchObject({ cause: Cause.NewEngineStopped, explained: false })
})

Deno.test(`an item the tick merges in code, ranked ahead, does not hold back an old start`, () => {
  const lines = classify([
    decision(`05:00`, `${SEED}#1`, { rank: 1, reason: MERGING }),
    decision(`05:00`, `${SEED}#2`, { rank: 2 }),
  ], [run(`05:04`, `${SEED}#2`)])
  expect(lines[`${SEED}#2`]).toMatchObject({ cause: Cause.SlotTakenFirst, explained: true })
})

Deno.test(`an item the old queue holds, ranked ahead, does not hold back an old start`, () => {
  const lines = classify([
    decision(`05:00`, `${SEED}#1`, { rank: 1, reason: oldQueueHolds(`waiting`) }),
    decision(`05:00`, `${SEED}#2`, { rank: 2 }),
  ], [run(`05:04`, `${SEED}#2`)])
  expect(lines[`${SEED}#2`]).toMatchObject({ cause: Cause.SlotTakenFirst, explained: true })
})

Deno.test(`an old start without any decision row is unexplained`, () => {
  const lines = classify([decision(`05:00`, `${SEED}#9`)], [run(`05:04`, `${SEED}#1`)])
  expect(lines[`${SEED}#1`]).toMatchObject({ cause: Cause.NoDecisionRow, explained: false })
})

Deno.test(`a new choice is explained when the old engine was already running the issue`, () => {
  const start = { kind: DecisionKind.WouldStart, reason: `next in the queue: backlog` }
  const lines = classify([
    decision(`05:00`, `${SEED}#1`, start),
    decision(`05:00`, `${SEED}#2`, start),
  ], [
    run(`03:00`, `${SEED}#1`, { startedAt: new Date(`2026-11-11T23:00:00.000Z`) }),
    run(`01:00`, `${SEED}#2`, { status: `done`, endedAt: at(`02:00`) }),
  ])
  expect(lines[`${SEED}#1`]).toMatchObject({
    only: `new`,
    cause: Cause.AlreadyRunning,
    explained: true,
  })
  expect(lines[`${SEED}#2`]).toMatchObject({ cause: Cause.NotRunning, explained: false })
})

const gateStart = (issue: string) => ({
  kind: DecisionKind.WouldStart,
  rank: 0,
  reason: `gate-sweep: spy4x/seed#40 passed its gate on abc1234, so merge on green takes ${issue}`,
})

const oldEntry = (issue: string, status: string, merging: boolean): OldQueueEntry => ({
  issue,
  source: `gate-sweep`,
  rank: 0,
  status,
  merging,
})

Deno.test(`a gate-sweep start the old engine merges in code, without a run, is explained`, () => {
  const lines = classify(
    [
      decision(`05:00`, `${SEED}#1`, gateStart(`${SEED}#1`)),
      decision(`05:00`, `${SEED}#2`, gateStart(`${SEED}#2`)),
    ],
    [],
    [oldEntry(`${SEED}#1`, `queued`, true), oldEntry(`${SEED}#2`, `done`, false)],
  )
  for (const issue of [`${SEED}#1`, `${SEED}#2`]) {
    expect(lines[issue]).toMatchObject({ only: `new`, cause: Cause.MergedInCode, explained: true })
  }
  expect(causeText(lines[`${SEED}#1`])).toBe(
    `a gate-sweep start of a PR the old engine merges in code, without a run`,
  )
})

Deno.test(`a gate-sweep start the old engine neither merges nor runs is unexplained`, () => {
  const lines = classify(
    [
      decision(`05:00`, `${SEED}#1`, gateStart(`${SEED}#1`)),
      decision(`05:00`, `${SEED}#2`, gateStart(`${SEED}#2`)),
    ],
    [],
    [oldEntry(`${SEED}#2`, `queued`, false)],
  )
  for (const issue of [`${SEED}#1`, `${SEED}#2`]) {
    expect(lines[issue]).toMatchObject({ cause: Cause.NotRunning, explained: false })
  }
})

Deno.test(`a start that is not the gate sweep's stays unexplained, merges pending or not`, () => {
  const lines = classify(
    [
      decision(`05:00`, `${SEED}#1`, {
        kind: DecisionKind.WouldStart,
        reason: `next in the queue: backlog`,
      }),
    ],
    [],
    [oldEntry(`${SEED}#1`, `queued`, true)],
  )
  expect(lines[`${SEED}#1`]).toMatchObject({ cause: Cause.NotRunning, explained: false })
})

Deno.test(`a gate-sweep start the old engine was already running is explained as running`, () => {
  const lines = classify(
    [decision(`05:00`, `${SEED}#1`, gateStart(`${SEED}#1`))],
    [run(`03:00`, `${SEED}#1`, { startedAt: new Date(`2026-11-11T23:00:00.000Z`) })],
    [oldEntry(`${SEED}#1`, `queued`, true)],
  )
  expect(lines[`${SEED}#1`]).toMatchObject({ cause: Cause.AlreadyRunning, explained: true })
})

const ISSUE = `${SEED}#1`
const HELD_TICK = `tick-05:00`
const WHY = `host CPU pressure 50% over 40%`

/** The `stopped` row that ends the held pass at `time`. */
const heldStopRow = (time: string) =>
  decision(time, null, {
    project: null,
    kind: DecisionKind.Stopped,
    reason: WHY,
    rank: null,
  })

/** The held pass at `time` alone: its hold skip of {@link ISSUE} and its stop. */
const heldRows = (time: string, reason = `held: ${WHY}`) => [
  decision(time, ISSUE, { reason }),
  heldStopRow(time),
]

/** The held pass at `time`, after a pass at 04:50 that only lacked a lead slot for {@link ISSUE}. */
const heldPass = (time: string) => [decision(`04:50`, ISSUE), ...heldRows(time)]

/** The new engine's choice of {@link ISSUE} at 05:00. */
const CHOICE = decision(`05:00`, ISSUE, {
  kind: DecisionKind.WouldStart,
  reason: `next in the queue: backlog`,
})

/** `time` of the day moved by `ms`. */
const moved = (time: string, ms: number) => new Date(at(time).getTime() + ms)

/** Holds of the old engine alone. */
const oldHolds = (...old: LoadHolds[`old`]): LoadHolds => ({ newTicks: new Set(), old })

/** The new pass at 05:00 held, with `old` as the old engine's holds. */
const newHeld = (...old: LoadHolds[`old`]): LoadHolds => ({ newTicks: new Set([HELD_TICK]), old })

/** The line of {@link ISSUE}, which the old engine alone started at 05:03. */
const onlyOld = (rows: DecisionRow[], holds: LoadHolds) =>
  classify(rows, [run(`05:03`, ISSUE)], [], holds)[ISSUE]

/** The line of {@link ISSUE}, which the new engine alone chose at 05:00. */
const onlyNew = (holds: LoadHolds, rows: DecisionRow[] = [CHOICE]) =>
  classify(rows, [], [], holds)[ISSUE]

Deno.test(`an old start is explained when the new pass before it was held and the old engine was not`, () => {
  const line = onlyOld(heldPass(`05:00`), newHeld())
  expect(line).toMatchObject({ only: `old`, cause: Cause.NewEngineHeld, explained: true })
  expect(causeText(line)).toBe(
    `the new engine's pass before the start was held for load; the old was not`,
  )
})

for (
  const reason of [
    `held: ${WHY}`,
    `held: ${WHY}; 2 finishing run(s) active, the cap while held is 2`,
    `continue 019a0000-0000-7000-8000-000000000001: held: ${WHY}`,
  ]
) {
  Deno.test(`an old start is explained when the held pass skipped the issue with "${reason}"`, () => {
    const rows = [decision(`04:50`, ISSUE), ...heldRows(`05:00`, reason)]
    expect(onlyOld(rows, newHeld()).cause).toBe(Cause.NewEngineHeld)
  })
}

Deno.test(`a held issue that earlier only lacked its project's lead slot is explained`, () => {
  const slot = decision(`04:50`, ISSUE, { reason: projectFull(`seed`, 2, 2) })
  expect(onlyOld([slot, ...heldRows(`05:00`)], newHeld())).toMatchObject({
    cause: Cause.NewEngineHeld,
    explained: true,
  })
})

for (
  const [name, kind] of [
    [`would_start`, DecisionKind.WouldStart],
    [`start`, DecisionKind.Start],
    [`would_continue`, DecisionKind.WouldContinue],
  ] as const
) {
  Deno.test(`a held issue with an earlier ${name} row is explained`, () => {
    // `compareDay` files an issue the new engine chose under `both`, so the report is built without
    // the choice and only the classifier reads it.
    const held = heldRows(`05:00`)
    const inputs = { day: DAY, decisions: [...held, LAST], runs: [run(`05:03`, ISSUE)], queue: [] }
    const choice = decision(`04:50`, ISSUE, { kind, reason: `next in the queue: backlog` })
    const [line] = classifyQueue(compareDay(inputs), [choice, ...inputs.decisions], newHeld(), [])
    expect(line).toMatchObject({ issue: ISSUE, cause: Cause.NewEngineHeld, explained: true })
  })
}

Deno.test(`a held issue with a blocker or a milestone before the hold stays unexplained`, () => {
  const earlier = [
    decision(`04:50`, ISSUE, {
      kind: DecisionKind.Waiting,
      reason: blockedReason([`${SEED}#4`]),
      waitsOn: [`${SEED}#4`],
    }),
    decision(`04:50`, ISSUE, { reason: toolingWaits(`Launch`) }),
  ]
  for (const row of earlier) {
    expect(onlyOld([row, ...heldRows(`05:00`)], newHeld())).toMatchObject({
      cause: Cause.OtherDecision,
      explained: false,
    })
  }
})

Deno.test(`a held issue with no earlier row that day stays unexplained: nothing proves it startable`, () => {
  // Another issue's slot skip says nothing about this one.
  for (const earlier of [[], [decision(`04:50`, `${SEED}#2`)]]) {
    expect(onlyOld([...earlier, ...heldRows(`05:00`)], newHeld())).toMatchObject({
      cause: Cause.OtherDecision,
      explained: false,
    })
  }
})

Deno.test(`a slot skip after the held pass proves nothing`, () => {
  const waiting = decision(`04:50`, ISSUE, { reason: oldQueueHolds(`waiting`) })
  const rows = [waiting, ...heldRows(`05:00`), decision(`05:10`, ISSUE)]
  expect(onlyOld(rows, newHeld())).toMatchObject({ cause: Cause.OtherDecision, explained: false })
})

Deno.test(`held passes in a row are skipped over to the slot skip before them`, () => {
  const rows = [decision(`04:40`, ISSUE), ...heldRows(`04:50`), ...heldRows(`05:00`)]
  const holds = { newTicks: new Set([`tick-04:50`, HELD_TICK]), old: [] }
  expect(onlyOld(rows, holds).cause).toBe(Cause.NewEngineHeld)
})

Deno.test(`a slot skip inside an earlier held pass proves nothing`, () => {
  const rows = [decision(`04:50`, ISSUE), ...heldRows(`05:00`)]
  const holds = { newTicks: new Set([`tick-04:50`, HELD_TICK]), old: [] }
  expect(onlyOld(rows, holds)).toMatchObject({ cause: Cause.OtherDecision, explained: false })
})

Deno.test(`only the latest unheld pass before the hold counts, in whatever order the rows come`, () => {
  const slot = (time: string) => decision(time, ISSUE)
  const waiting = (time: string) => decision(time, ISSUE, { reason: oldQueueHolds(`waiting`) })
  const held = heldRows(`05:00`)
  expect(onlyOld([slot(`04:50`), waiting(`04:40`), ...held], newHeld()).cause)
    .toBe(Cause.NewEngineHeld)
  expect(onlyOld([waiting(`04:50`), slot(`04:40`), ...held], newHeld()).cause)
    .toBe(Cause.OtherDecision)
})

Deno.test(`a pass with a slot skip and another row on the issue proves nothing, in either order`, () => {
  const slot = decision(`04:50`, ISSUE)
  const refused = decision(`04:50`, ISSUE, {
    reason: `continue 019a0000-0000-7000-8000-000000000001: another run works on ${ISSUE}`,
  })
  for (const rows of [[slot, refused], [refused, slot]]) {
    expect(onlyOld([...rows, ...heldRows(`05:00`)], newHeld()).cause).toBe(Cause.OtherDecision)
  }
})

Deno.test(`the same old start with no hold on either side stays unexplained`, () => {
  expect(onlyOld(heldPass(`05:00`), NO_HOLDS)).toMatchObject({
    cause: Cause.OtherDecision,
    explained: false,
  })
})

Deno.test(`a held pass with no row on the issue leaves the old start unexplained`, () => {
  expect(onlyOld([decision(`04:50`, ISSUE), heldStopRow(`05:00`)], newHeld())).toMatchObject({
    cause: Cause.NewEngineStopped,
    explained: false,
    detail: WHY,
  })
})

Deno.test(`an issue waiting through a held pass, then started by the old engine, stays unexplained`, () => {
  const waiting = decision(`04:50`, ISSUE, { reason: oldQueueHolds(`waiting`) })
  expect(onlyOld([waiting, ...heldRows(`05:00`)], newHeld())).toMatchObject({
    cause: Cause.OtherDecision,
    explained: false,
  })
})

Deno.test(`a held pass earlier than the latest one before the start explains nothing`, () => {
  const rows = [...heldPass(`05:00`), decision(`05:02`, ISSUE, { reason: `waiting` })]
  expect(onlyOld(rows, newHeld())).toMatchObject({
    cause: Cause.OtherDecision,
    explained: false,
  })
})

Deno.test(`a held pass whose row on the issue has another reason keeps the existing cause`, () => {
  const before = decision(`04:50`, ISSUE)
  const slot = [before, decision(`05:00`, ISSUE), heldStopRow(`05:00`)]
  expect(onlyOld(slot, newHeld()).cause).toBe(Cause.SlotTakenFirst)
  const inside = [before, decision(`05:00`, ISSUE, { reason: `not held: ${WHY}` })]
  expect(onlyOld(inside, newHeld()).cause).toBe(Cause.OtherDecision)
})

Deno.test(`a held pass whose row on the issue is no skip keeps the existing cause`, () => {
  const rows = [
    decision(`04:50`, ISSUE),
    decision(`05:00`, ISSUE, { kind: DecisionKind.Stopped, reason: `held: ${WHY}` }),
  ]
  expect(onlyOld(rows, newHeld())).toMatchObject({
    cause: Cause.OtherDecision,
    explained: false,
  })
})

Deno.test(`an old hold that let this issue through leaves the old start unexplained`, () => {
  const hold = { at: at(`05:02`), letThrough: [ISSUE] }
  expect(onlyOld(heldPass(`05:00`), newHeld(hold))).toMatchObject({
    cause: Cause.OtherDecision,
    explained: false,
  })
})

Deno.test(`an old hold with a continue label leaves the old start unexplained: it may be this run`, () => {
  const hold = { at: at(`05:02`), letThrough: [`continue 019a0000-0000-7000-8000-000000000001`] }
  expect(onlyOld(heldPass(`05:00`), newHeld(hold))).toMatchObject({
    cause: Cause.OtherDecision,
    explained: false,
  })
})

Deno.test(`an old hold that let only another issue through still explains the old start`, () => {
  const hold = { at: at(`05:02`), letThrough: [`${SEED}#2`] }
  expect(onlyOld(heldPass(`05:00`), newHeld(hold)).cause).toBe(Cause.NewEngineHeld)
})

Deno.test(`an old hold counts against the old start from 5 minutes before it up to the start`, () => {
  const stop = heldPass(`05:00`)
  const through = (holdAt: Date) => newHeld({ at: holdAt, letThrough: [ISSUE] })
  expect(onlyOld(stop, through(moved(`05:03`, -HOLD_MOMENT_MS))).cause).toBe(Cause.OtherDecision)
  expect(onlyOld(stop, through(at(`05:03`))).cause).toBe(Cause.OtherDecision)
  expect(onlyOld(stop, through(moved(`05:03`, -HOLD_MOMENT_MS - 1))).cause)
    .toBe(Cause.NewEngineHeld)
  expect(onlyOld(stop, through(moved(`05:03`, 1))).cause).toBe(Cause.NewEngineHeld)
})

Deno.test(`a new choice is explained when the old engine held its tick at that moment`, () => {
  const line = onlyNew(oldHolds({ at: at(`05:01`), letThrough: [] }))
  expect(line).toMatchObject({ only: `new`, cause: Cause.OldEngineHeld, explained: true })
  expect(causeText(line)).toBe(`the old engine held its tick for load when the new engine chose it`)
})

Deno.test(`the same new choice with no hold on either side stays unexplained`, () => {
  expect(onlyNew(NO_HOLDS)).toMatchObject({ cause: Cause.NotRunning, explained: false })
})

Deno.test(`an old hold exactly 5 minutes from the new choice explains it, on either side`, () => {
  for (const ms of [-HOLD_MOMENT_MS, HOLD_MOMENT_MS]) {
    const hold = { at: moved(`05:00`, ms), letThrough: [] }
    expect(onlyNew(oldHolds(hold)).cause).toBe(Cause.OldEngineHeld)
  }
})

Deno.test(`an old hold 5 minutes and 1 ms from the new choice leaves it unexplained, on either side`, () => {
  for (const ms of [-HOLD_MOMENT_MS - 1, HOLD_MOMENT_MS + 1]) {
    const hold = { at: moved(`05:00`, ms), letThrough: [] }
    expect(onlyNew(oldHolds(hold))).toMatchObject({ cause: Cause.NotRunning, explained: false })
  }
})

Deno.test(`a held new pass that let the choice through stays unexplained: a rules difference`, () => {
  const hold = { at: at(`05:01`), letThrough: [] }
  expect(onlyNew(newHeld(hold), [CHOICE, heldStopRow(`05:00`)])).toMatchObject({
    cause: Cause.NotRunning,
    explained: false,
  })
})

Deno.test(`an old hold that let the chosen issue through leaves the new choice unexplained`, () => {
  const hold = { at: at(`05:01`), letThrough: [ISSUE] }
  expect(onlyNew(oldHolds(hold))).toMatchObject({ cause: Cause.NotRunning, explained: false })
})

Deno.test(`a gate-sweep choice stays unexplained with an old hold 2 minutes later: no hold stops the sweep`, () => {
  const sweep = decision(`05:00`, ISSUE, gateStart(ISSUE))
  const hold = oldHolds({ at: at(`05:02`), letThrough: [] })
  expect(classify([sweep], [], [oldEntry(ISSUE, `queued`, false)], hold)[ISSUE]).toMatchObject({
    cause: Cause.NotRunning,
    explained: false,
  })
})

Deno.test(`an old hold does not replace the causes that already explain a new choice`, () => {
  const hold = oldHolds({ at: at(`05:01`), letThrough: [] })
  const running = run(`03:00`, ISSUE, { startedAt: new Date(`2026-11-11T23:00:00.000Z`) })
  expect(classify([CHOICE], [running], [], hold)[ISSUE].cause).toBe(Cause.AlreadyRunning)
  const sweep = decision(`05:00`, ISSUE, gateStart(ISSUE))
  expect(classify([sweep], [], [oldEntry(ISSUE, `queued`, true)], hold)[ISSUE].cause)
    .toBe(Cause.MergedInCode)
})

const RELEASED = `${SEED}#70`

/** The pass at 05:00 that skipped {@link RELEASED} for its unfinished release. */
const RELEASING_PASS = decision(`05:00`, RELEASED, { reason: RELEASING })

/** A release of {@link RELEASED} created at 04:00 that last changed at `updated`. */
const release = (
  stage: string,
  updated: string,
  over: Partial<ParityRelease> = {},
): ParityRelease => ({
  issue: RELEASED,
  stage,
  createdAt: at(`04:00`),
  updatedAt: at(updated),
  failedSeenAt: null,
  doneSeenAt: null,
  hasAfterSteps: false,
  ...over,
})

/** The line of {@link RELEASED}, which the old engine alone started at 05:04. */
const startAfter = (
  releases: readonly ParityRelease[],
  rows: DecisionRow[] = [RELEASING_PASS],
  holds: LoadHolds = NO_HOLDS,
) => classify(rows, [run(`05:04`, RELEASED)], [], holds, releases)[RELEASED]

const expectExplained = (line: ReturnType<typeof startAfter>) =>
  expect(line).toMatchObject({ cause: Cause.ReleaseEndedFirst, explained: true })

const expectUnexplained = (line: ReturnType<typeof startAfter>) =>
  expect(line).toMatchObject({ cause: Cause.OtherDecision, explained: false })

Deno.test(`an old start right after its release is done is explained, and says why`, () => {
  const line = startAfter([release(`done`, `05:02`)])
  expectExplained(line)
  expect(causeText(line)).toBe(
    `its release ended just before the old start; the new engine's latest pass had not seen that yet`,
  )
})

Deno.test(`an old start after its release failed is explained`, () => {
  expectExplained(startAfter([release(`failed`, `05:02`)]))
})

Deno.test(`an old start after its release was resolved is explained`, () => {
  expectExplained(startAfter([release(`resolved`, `05:02`)]))
})

for (
  const stage of [`joined`, `queued`, `bump-pr`, `checks`, `tag-build`, `publish`, `new-stage`]
) {
  Deno.test(`an old start while its release is at ${stage} stays unexplained`, () => {
    expectUnexplained(startAfter([release(stage, `05:02`)]))
  })
}

Deno.test(`a resolved release updated after the start counts when a pass saw it failed within 15 minutes`, () => {
  const seen = (time: string) => release(`resolved`, `05:30`, { failedSeenAt: at(time) })
  expectExplained(startAfter([seen(`05:10`)]))
  expectExplained(startAfter([seen(`05:04`)]))
  expectExplained(startAfter([seen(`05:19`)]))
})

Deno.test(`a resolved release updated after the start and seen failed beyond 15 minutes stays unexplained`, () => {
  expectUnexplained(startAfter([release(`resolved`, `05:30`, { failedSeenAt: at(`05:20`) })]))
})

Deno.test(`a resolved release updated after the start and seen failed before it stays unexplained`, () => {
  expectUnexplained(startAfter([release(`resolved`, `05:30`, { failedSeenAt: at(`05:03`) })]))
})

Deno.test(`a resolved release updated after the start that no pass saw failed stays unexplained`, () => {
  expectUnexplained(startAfter([release(`resolved`, `05:30`)]))
})

Deno.test(`a release that ended after the start stays unexplained`, () => {
  expectUnexplained(startAfter([release(`done`, `05:05`)]))
  expectUnexplained(startAfter([release(`failed`, `05:05`)]))
})

Deno.test(`a release that ended exactly at the start is explained`, () => {
  expectExplained(startAfter([release(`done`, `05:04`)]))
})

Deno.test(`a release that ended more than 5 minutes before the pass stays unexplained`, () => {
  expectUnexplained(startAfter([release(`done`, `04:54`)]))
})

Deno.test(`a release that ended exactly 5 minutes before the pass is explained`, () => {
  expectExplained(startAfter([release(`done`, `04:55`)]))
})

Deno.test(`two releases with one unfinished stay unexplained`, () => {
  expectUnexplained(startAfter([release(`done`, `05:02`), release(`publish`, `05:02`)]))
})

Deno.test(`two ended releases are explained when one of them ended inside the lag window`, () => {
  expectExplained(startAfter([release(`done`, `03:00`), release(`done`, `05:02`)]))
})

Deno.test(`a release created after the start is ignored`, () => {
  const later = release(`publish`, `05:30`, { createdAt: moved(`05:04`, 1) })
  expectExplained(startAfter([release(`done`, `05:02`), later]))
  expectUnexplained(startAfter([later]))
})

Deno.test(`a release created exactly at the start counts`, () => {
  const same = release(`publish`, `05:30`, { createdAt: at(`05:04`) })
  expectUnexplained(startAfter([release(`done`, `05:02`), same]))
})

Deno.test(`an old start skipped for a release with no release row stays unexplained`, () => {
  expectUnexplained(startAfter([]))
})

Deno.test(`another issue's ended release explains nothing`, () => {
  expectUnexplained(startAfter([release(`done`, `05:02`, { issue: `${SEED}#71` })]))
})

/** A pass at 05:00 that wrote a row on another issue only. */
const OTHER_ISSUE_PASS = decision(`05:00`, `${SEED}#71`)

Deno.test(`a release skip from an older pass than the latest stays unexplained`, () => {
  const older = decision(`04:50`, RELEASED, { reason: RELEASING })
  const ended = [release(`done`, `05:02`)]
  const blocked = decision(`05:00`, RELEASED, { reason: oldQueueHolds(`blocked`) })
  expectUnexplained(startAfter(ended, [older, blocked]))
  expect(startAfter(ended, [older, OTHER_ISSUE_PASS])).toMatchObject({
    cause: Cause.NotInLatestPass,
    explained: false,
  })
})

Deno.test(`a release skip from an older pass is explained when a failed release reopened the issue`, () => {
  const older = decision(`04:50`, RELEASED, { reason: RELEASING })
  expectExplained(startAfter([release(`failed`, `05:02`)], [older, OTHER_ISSUE_PASS]))
})

/** The stop of the pass at 05:00, for all projects unless `over` says otherwise. */
const passStop = (reason: string, over: Partial<DecisionRow> = {}) =>
  decision(`05:00`, null, {
    kind: DecisionKind.Stopped,
    project: null,
    reason,
    rank: null,
    ...over,
  })

Deno.test(`a closed issue the latest pass has no row on is explained when its release just ended`, () => {
  expectExplained(startAfter([release(`failed`, `05:02`)], [OTHER_ISSUE_PASS]))
})

/** The line of a start after a pass at 05:00 that wrote no row on {@link RELEASED}. */
const startUnseen = (...releases: ParityRelease[]) => startAfter(releases, [OTHER_ISSUE_PASS])

const expectNotReopened = (line: ReturnType<typeof startAfter>) =>
  expect(line).toMatchObject({ cause: Cause.NoDecisionRow, explained: false })

Deno.test(`a done release without after-steps does not reopen the issue`, () => {
  expectNotReopened(startUnseen(release(`done`, `05:02`)))
})

Deno.test(`a done release with after-steps reopens the issue inside the lag window only`, () => {
  const done = (updated: string) => release(`done`, updated, { hasAfterSteps: true })
  expectExplained(startUnseen(done(`05:02`)))
  expectExplained(startUnseen(done(`04:55`)))
  expectNotReopened(startUnseen(done(`04:54`)))
})

Deno.test(`a failed release exactly 5 minutes before the pass reopens the issue`, () => {
  expectExplained(startUnseen(release(`failed`, `04:55`)))
})

Deno.test(`a resolved release seen failed at or before the pass does not reopen the issue`, () => {
  const seen = (time: string) => release(`resolved`, `05:02`, { failedSeenAt: at(time) })
  expectNotReopened(startUnseen(seen(`05:00`)))
  expectNotReopened(startUnseen(seen(`04:58`)))
})

Deno.test(`a pass that would start another issue, with no stop row, still explains a reopening`, () => {
  const starts = decision(`05:00`, `${SEED}#71`, {
    kind: DecisionKind.WouldStart,
    reason: `next in the queue: p1`,
  })
  expectExplained(startAfter([release(`failed`, `05:02`)], [starts]))
})

Deno.test(`a failed release a pass saw at or before the latest one does not reopen the issue`, () => {
  const seen = (time: string) => release(`failed`, `04:58`, { failedSeenAt: at(time) })
  expectNotReopened(startUnseen(seen(`04:59`)))
  expectNotReopened(startUnseen(seen(`05:00`)))
})

Deno.test(`a done release with after-steps a pass saw at or before the latest one does not reopen the issue`, () => {
  const seen = (time: string) =>
    release(`done`, `04:58`, { hasAfterSteps: true, doneSeenAt: at(time) })
  expectNotReopened(startUnseen(seen(`04:59`)))
  expectNotReopened(startUnseen(seen(`05:00`)))
})

Deno.test(`a failed or done release first seen after the latest pass reopens the issue`, () => {
  const after = moved(`05:00`, 1)
  expectExplained(startUnseen(release(`failed`, `05:02`, { failedSeenAt: after })))
  expectExplained(
    startUnseen(release(`done`, `05:02`, { hasAfterSteps: true, doneSeenAt: after })),
  )
})

Deno.test(`a resolved release first seen failed after the pass reopens the issue`, () => {
  const seen = (time: string) => release(`resolved`, `05:02`, { failedSeenAt: at(time) })
  expectExplained(startUnseen(release(`resolved`, `05:02`, { failedSeenAt: moved(`05:00`, 1) })))
  expectExplained(startUnseen(seen(`05:10`)))
  expectExplained(startUnseen(release(`resolved`, `05:30`, { failedSeenAt: at(`05:10`) })))
})

Deno.test(`a resolved release first seen failed over 15 minutes after the start does not reopen the issue`, () => {
  const seen = (time: string) => release(`resolved`, `05:02`, { failedSeenAt: at(time) })
  expectExplained(startUnseen(seen(`05:19`)))
  expectNotReopened(startUnseen(seen(`05:20`)))
})

Deno.test(`a resolved release no pass saw failed reopens the issue inside the lag window only`, () => {
  expectExplained(startUnseen(release(`resolved`, `05:02`)))
  expectNotReopened(startUnseen(release(`resolved`, `04:54`)))
})

Deno.test(`a done release without after-steps beside a failed one that reopens is explained`, () => {
  expectExplained(startUnseen(release(`done`, `05:01`), release(`failed`, `05:02`)))
})

Deno.test(`a reopening release beside an unfinished one stays unexplained`, () => {
  expectNotReopened(startUnseen(release(`failed`, `05:02`), release(`publish`, `05:02`)))
})

for (const reason of [`no queued item`, `3 queued item(s) skipped, none started`]) {
  Deno.test(`a pass that walked its queue and ended with "${reason}" explains a just-ended release`, () => {
    expectExplained(startAfter([release(`failed`, `05:02`)], [passStop(reason)]))
  })
}

Deno.test(`a pass with no row on the issue and a release that ended outside the lag window stays unexplained`, () => {
  const ended = [release(`failed`, `04:54`)]
  expect(startAfter(ended, [OTHER_ISSUE_PASS])).toMatchObject({
    cause: Cause.NoDecisionRow,
    explained: false,
  })
  const older = decision(`04:50`, RELEASED, { reason: RELEASING })
  expect(startAfter(ended, [older, OTHER_ISSUE_PASS])).toMatchObject({
    cause: Cause.NotInLatestPass,
    explained: false,
  })
})

Deno.test(`a pass with no row on the issue and no release keeps today's cause`, () => {
  expect(startAfter([], [OTHER_ISSUE_PASS]).cause).toBe(Cause.NoDecisionRow)
  const older = decision(`04:50`, RELEASED, { reason: RELEASING })
  expect(startAfter([], [older, OTHER_ISSUE_PASS]).cause).toBe(Cause.NotInLatestPass)
})

Deno.test(`a latest pass that stopped before the queue keeps its cause even when a release just ended`, () => {
  const ended = [release(`failed`, `05:02`)]
  const older = decision(`04:50`, RELEASED, { reason: RELEASING })
  expect(startAfter(ended, [older, passStop(`paused`)])).toMatchObject({
    cause: Cause.NewEngineStopped,
    explained: false,
    detail: `paused`,
  })
  expect(startAfter(ended, [older, passStop(`paused`, { project: `seed` })]).cause)
    .toBe(Cause.NewEngineStopped)
  expect(startAfter(ended, [older, passStop(ceilingReached(4, 4))]).cause)
    .toBe(Cause.CeilingTakenFirst)
  expect(startAfter(ended, [older, passStop(`held: ${WHY}`)]).cause).toBe(Cause.NewEngineStopped)
})

Deno.test(`another project's stop in the latest pass does not hide a just-ended release`, () => {
  const stop = passStop(`paused`, { project: `oko` })
  expectExplained(startAfter([release(`failed`, `05:02`)], [stop]))
})

Deno.test(`a row of another reason in the latest pass keeps its cause when a release just ended`, () => {
  const ended = [release(`failed`, `05:02`)]
  expect(startAfter(ended, [decision(`05:00`, RELEASED)]).cause).toBe(Cause.SlotTakenFirst)
  expectUnexplained(startAfter(ended, [decision(`05:00`, RELEASED, { reason: MERGING })]))
})

Deno.test(`a skip for another reason is not explained by an ended release`, () => {
  const merging = decision(`05:00`, RELEASED, { reason: MERGING })
  expectUnexplained(startAfter([release(`failed`, `05:02`)], [merging]))
})

Deno.test(`a held pass is still decided by the hold, whatever the releases show`, () => {
  const rows = [
    decision(`04:50`, RELEASED),
    decision(`05:00`, RELEASED, { reason: `held: ${WHY}` }),
    heldStopRow(`05:00`),
  ]
  expect(startAfter([release(`done`, `05:02`)], rows, newHeld()).cause).toBe(Cause.NewEngineHeld)
})
