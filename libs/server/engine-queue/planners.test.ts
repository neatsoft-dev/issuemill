import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { RunMode } from "@domain/engine"
import { HOLD_UNTIL_UNPAUSED } from "./holds.ts"
import { PLAN_MAX_AGE_MS, PLAN_MIN_GAP_MS, projectPlans } from "./plan.ts"
import { planners } from "./planners.ts"
import { DecisionKind } from "./queue.ts"
import type { Slot } from "./room.ts"
import { planRefusal } from "./starter.ts"
import { inputs, item, running } from "./testing/inputs.ts"
import { issue } from "./testing/sample.ts"

const NOW = new Date(`2026-11-12T05:00:00Z`)
const REPO = `acme/shop`
const plan = (...numbers: number[]) =>
  numbers.map((n) => ({ issue: `${REPO}#${n}`, title: `Issue ${n}`, source: `backlog` }))
const input = (refs: number[], at = NOW) => ({
  at: at.toISOString(),
  refs: refs.map((n) => `${REPO}#${n}`),
})

/** Runs {@link planners} on acme/shop's `candidates` and answers its rows and the slots taken. */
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
    project: `shop`,
    issue: null,
  }])
  expect(started).toEqual([{ project: `shop`, issue: null, exclusive: false, source: `` }])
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
  const planning = running({ mode: RunMode.Plan, cwd: `/home/u/sync/code/shop` })
  expect(decide(plan(1, 2), { running: [planning], limits: new Map([[`shop`, 2]]) }).rows)
    .toEqual([])
  // A lead run of the project is no planning run: the project's limit decides.
  const lead = decide(plan(1, 2), { running: [running()] })
  expect(lead.rows).toEqual([{
    kind: DecisionKind.Skipped,
    reason: `planning ${REPO}: shop has 1 of 1 lead runs`,
    project: `shop`,
    issue: null,
  }])
  expect(lead.started).toEqual([])
})

Deno.test(`a running planning run of another project's repository does not hold this plan back`, () => {
  const other = running({ mode: RunMode.Plan, project: `oko`, cwd: `/home/u/sync/code/oko` })
  expect(decide(plan(1, 2), { running: [other] }).rows.map((row) => row.kind)).toEqual([
    DecisionKind.WouldPlan,
  ])
})

Deno.test(`no slot under the ceiling is a skipped row too, for a live project as well`, () => {
  for (const live of [new Set<string>(), new Set([`shop`])]) {
    const full = decide(plan(1, 2), { ceiling: 1 }, live, [item(`acme/oko#1`)])
    expect(full.rows.map((row) => row.reason)).toEqual([
      `planning ${REPO}: 1 of 1 lead runs are active overall`,
    ])
  }
})

Deno.test(`a live project gets a plan decision with its repository and candidates, and it takes the slot`, () => {
  const live = decide(plan(1, 2), {}, new Set([`shop`]))
  expect(live.rows).toEqual([{
    kind: DecisionKind.Plan,
    reason: `plan ${REPO}: 2 candidates`,
    project: `shop`,
    issue: null,
    plan: { repo: REPO, candidates: plan(1, 2) },
  }])
  expect(live.started).toEqual([{ project: `shop`, issue: null, exclusive: false, source: `` }])
  // Another project's live mode leaves this one in shadow mode.
  expect(decide(plan(1, 2), {}, new Set([`seed`])).rows.map((row) => row.kind)).toEqual([
    DecisionKind.WouldPlan,
  ])
})

Deno.test(`the first focus repository's plan with a p2-high tooling fix passes the starter's check`, () => {
  const focus = { repo: REPO, issues: [issue(1), issue(2)], milestones: [] }
  const tooling = [{ repo: `acme/dotfiles`, issues: [issue(7, [`p2-high`])] }]
  const plans = projectPlans([focus], tooling, new Set())
  const rows = planners(plans, inputs(), [], [], new Set([`shop`]), NOW)
  expect(rows.map((row) => row.kind)).toEqual([DecisionKind.Plan])
  expect(rows[0].plan!.candidates.map((c) => c.issue)).toContain(`acme/dotfiles#7`)
  expect(planRefusal(rows[0].plan!)).toBe(null)
})

Deno.test(`a live plan the starter would refuse is skipped and takes no lead slot`, () => {
  const candidates = [...plan(1), { issue: `spy4x/seed#9`, title: `X`, source: `p1` }]
  const { rows, started } = decide(candidates, {}, new Set([`shop`]))
  expect(rows).toEqual([{
    kind: DecisionKind.Skipped,
    reason: `planning ${REPO}: its candidate spy4x/seed#9 is no issue of ${REPO} ` +
      `or a tooling repository`,
    project: `shop`,
    issue: null,
    refusal: true,
  }])
  expect(started).toEqual([])
})

Deno.test(`a running planning run of a live project plans nothing, without a row`, () => {
  const planning = running({ mode: RunMode.Plan, cwd: `/home/u/sync/code/shop` })
  const live = new Set([`shop`])
  const limits = new Map([[`shop`, 2]])
  expect(decide(plan(1, 2), { running: [planning], limits }, live).rows).toEqual([])
})

Deno.test(`an idle-held project plans nothing, without a row, until its hold ends`, () => {
  const held = (until: string) => decide(plan(1, 2), { idleHolds: new Map([[`shop`, until]]) })
  expect(held(HOLD_UNTIL_UNPAUSED)).toEqual({ rows: [], started: [] })
  expect(held(new Date(NOW.getTime() + 1).toISOString()).rows).toEqual([])
  // A hold that ended at this tick, or one on another project, holds nothing.
  expect(held(NOW.toISOString()).rows.map((row) => row.kind)).toEqual([DecisionKind.WouldPlan])
  const other = decide(plan(1, 2), { idleHolds: new Map([[`seed`, HOLD_UNTIL_UNPAUSED]]) })
  expect(other.rows.map((row) => row.kind)).toEqual([DecisionKind.WouldPlan])
})

Deno.test(`a stopped live project plans nothing, without a row, and plans again once the stop is cleared`, () => {
  const live = new Set([`shop`])
  const stopped = decide(plan(1, 2), { stops: new Map([[`shop`, `broken CI`]]) }, live)
  expect(stopped).toEqual({ rows: [], started: [] })
  // A stop of another project, or none, stops nothing here.
  const other = decide(plan(1, 2), { stops: new Map([[`seed`, `broken CI`]]) }, live)
  expect(other.rows.map((row) => row.kind)).toEqual([DecisionKind.Plan])
  expect(decide(plan(1, 2), {}, live).rows.map((row) => row.kind)).toEqual([DecisionKind.Plan])
})

Deno.test(`a new candidate plans nothing while the last input is younger than 12 hours`, () => {
  const at = (ms: number) => new Map([[REPO, input([1, 2], new Date(NOW.getTime() - ms))]])
  expect(decide(plan(1, 2, 3), { planInputs: at(11 * 3_600_000) }).rows).toEqual([])
  expect(decide(plan(1, 2, 3), { planInputs: at(PLAN_MIN_GAP_MS - 1) }).rows).toEqual([])
  const due = decide(plan(1, 2, 3), { planInputs: at(PLAN_MIN_GAP_MS) })
  expect(due.rows.map((row) => row.kind)).toEqual([DecisionKind.WouldPlan])
})
