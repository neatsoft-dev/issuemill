/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { RunMode } from "@domain/engine"
import { HOLD_UNTIL_UNPAUSED } from "./holds.ts"
import { PLAN_MAX_AGE_MS, PLAN_MIN_GAP_MS } from "./plan.ts"
import { planners } from "./planners.ts"
import { DecisionKind, LIVE_LATER } from "./queue.ts"
import type { Slot } from "./room.ts"
import { inputs, item, running } from "./testing/inputs.ts"

const NOW = new Date(`2026-11-12T05:00:00Z`)
const REPO = `spy4x/financy`
const plan = (...numbers: number[]) =>
  numbers.map((n) => ({ issue: `${REPO}#${n}`, title: `Issue ${n}`, source: `backlog` }))
const input = (refs: number[], at = NOW) => ({
  at: at.toISOString(),
  refs: refs.map((n) => `${REPO}#${n}`),
})

/** Runs {@link planners} on spy4x/financy's `candidates` and answers its rows and the slots taken. */
function decide(
  candidates: ReturnType<typeof plan>,
  over: Parameters<typeof inputs>[0] = {},
  live = new Set<string>(),
  started: Slot[] = [],
) {
  const rows = planners([{ repo: REPO, plan: candidates }], inputs(over), [], started, live, NOW)
  return { rows, started }
}

Deno.test(`a plan of two candidates or more with no last input would plan and takes the slot`, () => {
  const { rows, started } = decide(plan(1, 2))
  expect(rows).toEqual([{
    kind: DecisionKind.WouldPlan,
    reason: `plan ${REPO}: 2 candidates`,
    project: `financy`,
    issue: null,
  }])
  expect(started).toEqual([{ project: `financy`, issue: null, exclusive: false, source: `` }])
  expect(decide(plan(1)).rows).toEqual([])
})

Deno.test(`a fresh input that holds every candidate plans nothing; a new candidate or a 7-day-old input does`, () => {
  const planInputs = (value: ReturnType<typeof input>) => new Map([[REPO, value]])
  expect(decide(plan(1, 2), { planInputs: planInputs(input([1, 2, 3])) }).rows).toEqual([])
  const gap = new Date(NOW.getTime() - PLAN_MIN_GAP_MS)
  const added = decide(plan(1, 4), { planInputs: planInputs(input([1, 2, 3], gap)) })
  expect(added.rows.map((row) => row.kind)).toEqual([DecisionKind.WouldPlan])
  const week = new Date(NOW.getTime() - PLAN_MAX_AGE_MS)
  const old = decide(plan(1, 2), { planInputs: planInputs(input([1, 2], week)) })
  expect(old.rows.map((row) => row.kind)).toEqual([DecisionKind.WouldPlan])
  const younger = new Date(week.getTime() + 1)
  expect(decide(plan(1, 2), { planInputs: planInputs(input([1, 2], younger)) }).rows).toEqual([])
})

Deno.test(`a running planning run of the project plans nothing, without a row`, () => {
  const planning = running({ mode: RunMode.Plan, cwd: `/home/me/sync/code/financy` })
  expect(decide(plan(1, 2), { running: [planning], limits: new Map([[`financy`, 2]]) }).rows)
    .toEqual([])
  // A lead run of the project is no planning run: the project's limit decides.
  const lead = decide(plan(1, 2), { running: [running()] })
  expect(lead.rows).toEqual([{
    kind: DecisionKind.Skipped,
    reason: `planning ${REPO}: financy has 1 of 1 lead runs`,
    project: `financy`,
    issue: null,
  }])
  expect(lead.started).toEqual([])
})

Deno.test(`no slot under the ceiling is a skipped row too, and a live project starts nothing`, () => {
  const full = decide(plan(1, 2), { ceiling: 1 }, new Set(), [item(`spy4x/oko#1`)])
  expect(full.rows.map((row) => row.reason)).toEqual([
    `planning ${REPO}: 1 of 1 lead runs are active overall`,
  ])
  const live = decide(plan(1, 2), {}, new Set([`financy`]))
  expect(live.rows).toEqual([{
    kind: DecisionKind.Stopped,
    reason: LIVE_LATER,
    project: `financy`,
    issue: null,
  }])
  expect(live.started).toEqual([])
})

Deno.test(`an idle-held project plans nothing, without a row, until its hold ends`, () => {
  const held = (until: string) => decide(plan(1, 2), { idleHolds: new Map([[`financy`, until]]) })
  expect(held(HOLD_UNTIL_UNPAUSED)).toEqual({ rows: [], started: [] })
  expect(held(new Date(NOW.getTime() + 1).toISOString()).rows).toEqual([])
  // A hold that ended at this tick, or one on another project, holds nothing.
  expect(held(NOW.toISOString()).rows.map((row) => row.kind)).toEqual([DecisionKind.WouldPlan])
  const other = decide(plan(1, 2), { idleHolds: new Map([[`seed`, HOLD_UNTIL_UNPAUSED]]) })
  expect(other.rows.map((row) => row.kind)).toEqual([DecisionKind.WouldPlan])
})

Deno.test(`a new candidate plans nothing while the last input is younger than 12 hours`, () => {
  const at = (ms: number) => new Map([[REPO, input([1, 2], new Date(NOW.getTime() - ms))]])
  expect(decide(plan(1, 2, 3), { planInputs: at(11 * 3_600_000) }).rows).toEqual([])
  expect(decide(plan(1, 2, 3), { planInputs: at(PLAN_MIN_GAP_MS - 1) }).rows).toEqual([])
  const due = decide(plan(1, 2, 3), { planInputs: at(PLAN_MIN_GAP_MS) })
  expect(due.rows.map((row) => row.kind)).toEqual([DecisionKind.WouldPlan])
})
