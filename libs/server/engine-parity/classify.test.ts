/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { DecisionKind, MERGING, oldQueueHolds } from "@server/engine-queue/queue.ts"
import { ceilingReached, projectFull } from "@server/engine-queue/room.ts"
import {
  compareDay,
  type DecisionRow,
  type OldRun,
  type ReportInputs,
} from "@server/engine-queue/shadow-report.ts"
import { Cause, causeText, classifyQueue } from "./classify.ts"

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

/** The classified lines of one day, keyed by issue. */
function classify(decisions: DecisionRow[], runs: OldRun[]) {
  const inputs: ReportInputs = { day: DAY, decisions: [...decisions, LAST], runs, queue: [] }
  const lines = classifyQueue(compareDay(inputs), inputs.decisions)
  return Object.fromEntries(lines.map((line) => [line.issue, line]))
}

Deno.test(`an old start first in line for its project's slot is explained: the slot was taken first`, () => {
  const lines = classify([
    decision(`05:00`, `${SEED}#1`, { rank: 3 }),
    decision(`05:00`, `${SEED}#2`, { rank: 4 }),
    // Better ranked, but in another project or another tick: neither holds #1 back.
    decision(`05:00`, `spy4x/oko#1`, { project: `oko`, reason: projectFull(`oko`, 1, 1) }),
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
  const lines = classify([
    decision(`05:00`, `${SEED}#1`, { rank: 3 }),
    decision(`05:00`, `${SEED}#2`, { rank: 3 }),
  ], [run(`05:04`, `${SEED}#1`), run(`05:05`, `${SEED}#2`)])
  expect(lines[`${SEED}#1`].cause).toBe(Cause.SlotTakenFirst)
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

Deno.test(`a new choice is explained only when the old engine was already running the issue`, () => {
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
