import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { canonOf } from "./aliases.ts"
import type { Issue } from "./github.ts"
import {
  buildPlan,
  byDue,
  drainedProjects,
  type FocusState,
  isCandidate,
  ordered,
  PLAN_MAX_AGE_MS,
  planHashes,
  projectPlans,
  replanReason,
  settledIssues,
} from "./plan.ts"
import { type QueueItem, QueueStatus, UNBLOCK } from "./queue.ts"
import { inputs, item, running } from "./testing/inputs.ts"
import { issue } from "./testing/sample.ts"

/** acme/dotfiles' open issues, as the tick hands them to the plan. */
const fixes = (...issues: Issue[]) => [{ repo: `acme/dotfiles`, issues }]
const none = new Set<string>()

/** Every project's plan, one after the other. */
const buildPlans = (...args: Parameters<typeof projectPlans>) =>
  projectPlans(...args).flatMap((p) => p.plan)

Deno.test(`every priority counts, other authors and claims never`, () => {
  expect(isCandidate(issue(1, [`p4-low`]))).toBe(true)
  expect(isCandidate(issue(1, [`p5-someday`]))).toBe(true)
  expect(isCandidate({ ...issue(1), author: { login: `stranger` } })).toBe(false)
  expect(isCandidate(issue(1, [`in-progress`]))).toBe(false)
  expect(isCandidate(issue(1, [`needs-decision`]))).toBe(false)
})

Deno.test(`milestones run due first, undated last`, () => {
  const order = byDue([
    { number: 1, title: `undated`, due_on: null, open_issues: 1, closed_issues: 0 },
    {
      number: 2,
      title: `december`,
      due_on: `2026-12-01T00:00:00Z`,
      open_issues: 1,
      closed_issues: 0,
    },
    {
      number: 3,
      title: `november`,
      due_on: `2026-11-20T00:00:00Z`,
      open_issues: 1,
      closed_issues: 0,
    },
  ])
  expect(order.map((m) => m.title)).toEqual([`november`, `december`, `undated`])
})

Deno.test(`several focus repositories plan each in its own order, as listed, no issue twice`, () => {
  const shop = {
    repo: `acme/shop`,
    issues: [issue(2), issue(1, [`p1-critical`])],
    milestones: [],
  }
  const seed = { repo: `spy4x/seed`, issues: [issue(3), issue(4, [`p1-critical`])], milestones: [] }
  const tooling = fixes(issue(5, [`p2-high`]))
  expect(buildPlans([shop], tooling, none)).toEqual(buildPlan(shop, tooling, none))
  expect(buildPlans([shop, seed], tooling, none).map((c) => c.issue)).toEqual([
    `acme/shop#1`,
    `acme/dotfiles#5`,
    `acme/shop#2`,
    `spy4x/seed#4`,
    `spy4x/seed#3`,
  ])
  // acme/dotfiles as a later focus repository: its p2-high fix is already planned as tooling.
  const dotfiles = { ...tooling[0], milestones: [] }
  const twice = buildPlans([shop, dotfiles], tooling, none)
  expect(twice.filter((c) => c.issue === `acme/dotfiles#5`).length).toBe(1)
})

Deno.test(`a project's plan takes only the tooling issues of repositories on its own account`, () => {
  const next = { repo: `acme/ringmaster-next`, issues: [issue(1)], milestones: [] }
  const shop = { repo: `acme/shop`, issues: [issue(2)], milestones: [] }
  const tooling = [
    ...fixes(issue(3, [`p2-high`])),
    { repo: `acme/ringmaster`, issues: [issue(4, [`p2-high`])] },
  ]
  const accounts = new Map([
    [`acme/ringmaster-next`, `neatsoft`],
    [`acme/ringmaster`, `neatsoft`],
    [`acme/shop`, `personal`],
    [`acme/dotfiles`, `personal`],
  ])
  const plans = projectPlans([next, shop], tooling, none, new Map(), new Set(), accounts)
  expect(plans.map((p) => [p.repo, p.plan.map((c) => c.issue)])).toEqual([
    [`acme/ringmaster-next`, [`acme/ringmaster#4`, `acme/ringmaster-next#1`]],
    [`acme/shop`, [`acme/dotfiles#3`, `acme/shop#2`]],
  ])
  // With no personal project in focus, the dotfiles issue is planned nowhere.
  const alone = buildPlans([next], tooling, none, new Map(), new Set(), accounts)
  expect(alone.map((c) => c.issue)).toEqual([`acme/ringmaster#4`, `acme/ringmaster-next#1`])
})

Deno.test(`the backlog waits until no milestone has work, and never holds a milestone issue`, () => {
  const focus = {
    repo: `acme/shop`,
    issues: [
      issue(1, [], `Now`),
      issue(2, [], `Later`),
      issue(3, [`p3-medium`], `Later`),
      issue(4),
    ],
    milestones: [
      { number: 1, title: `Now`, due_on: `2026-11-20T00:00:00Z`, open_issues: 1, closed_issues: 0 },
      { number: 2, title: `Later`, due_on: null, open_issues: 1, closed_issues: 0 },
    ],
  }
  expect(buildPlan(focus, [], none)).toEqual([
    { issue: `acme/shop#1`, title: `Issue 1`, source: `milestone:Now` },
  ])
  const waiting = new Set([`acme/shop#1`, `acme/shop#2`, `acme/shop#3`])
  expect(buildPlan(focus, [], waiting)).toEqual([
    { issue: `acme/shop#4`, title: `Issue 4`, source: `backlog` },
  ])
})

Deno.test(`the backlog plans p2-high, p3-medium and unlabelled issues, never p4-low or p5-someday`, () => {
  const focus = {
    repo: `acme/shop`,
    issues: [
      issue(7, [`p4-low`]),
      issue(1, [`p5-someday`]),
      issue(2, [`p4-low`]),
      issue(3, [`p3-medium`]),
      issue(4),
      issue(5, [`p2-high`]),
      issue(6, [`p3-medium`, `p4-low`]),
    ],
    milestones: [],
  }
  expect(buildPlan(focus, [], none).map((c) => [c.issue, c.source])).toEqual([
    [`acme/shop#3`, `backlog`],
    [`acme/shop#4`, `backlog`],
    [`acme/shop#5`, `backlog`],
  ])
})

Deno.test(`p4-low and p5-someday in the current milestone are still planned, not in a later milestone`, () => {
  const focus = {
    repo: `acme/shop`,
    issues: [
      issue(1, [`p4-low`], `Now`),
      issue(2, [`p5-someday`], `Now`),
      issue(3, [`p4-low`], `Later`),
    ],
    milestones: [
      { number: 1, title: `Now`, due_on: `2026-11-20T00:00:00Z`, open_issues: 2, closed_issues: 0 },
      { number: 2, title: `Later`, due_on: null, open_issues: 1, closed_issues: 0 },
    ],
  }
  expect(buildPlan(focus, [], none).map((c) => [c.issue, c.source])).toEqual([
    [`acme/shop#1`, `milestone:Now`],
    [`acme/shop#2`, `milestone:Now`],
  ])
})

Deno.test(`a project with only p4-low and p5-someday issues has an empty plan and is not drained`, () => {
  const focus = {
    repo: `acme/shop`,
    issues: [issue(1, [`p4-low`]), issue(2, [`p5-someday`])],
    milestones: [],
  }
  const plans = projectPlans([focus], [], none)
  expect(plans[0].plan).toEqual([])
  expect(drainedProjects(plans, new Map(), canonOf(new Map()))).toEqual([])
})

Deno.test(`raising a p4-low issue to p3-medium in an empty project puts it in the plan and drains the project`, async () => {
  const focus: FocusState = {
    repo: `acme/shop`,
    issues: [issue(1, [`p3-medium`]), issue(2, [`p5-someday`])],
    milestones: [],
  }
  const plans = projectPlans([focus], [], none)
  expect(plans[0].plan.map((c) => [c.issue, c.source])).toEqual([[`acme/shop#1`, `backlog`]])
  const drained = drainedProjects(plans, new Map(), canonOf(new Map()))
  expect(drained).toEqual([`acme/shop`])
  const hashes = await planHashes([focus], [])
  const last = { ...hashes, plannedAt: new Date(Date.now()) }
  expect(replanReason(drained, last, hashes, new Date(Date.now()))).toBe(
    `no queued item in acme/shop`,
  )
})

Deno.test(`ordered keeps p1 and p1-tooling ahead, and applies the stored order across all other sources`, () => {
  // Code order, and where each source lands when the stored order reverses it: `p1` and
  // `p1-tooling` first, then the rest reversed.
  const cases: [string, number][] = [
    [`p1`, 0],
    [`p1-tooling`, 1],
    [`milestone:Now`, 5],
    [`tooling`, 4],
    [`backlog`, 3],
    [`${UNBLOCK}acme/shop#9`, 2],
  ]
  const plan = cases.map(([source], n) => ({ issue: `acme/shop#${n}`, title: ``, source }))
  const sorted = ordered(plan, plan.map((c) => c.issue).reverse())
  for (const [source, at] of cases) {
    expect(sorted.findIndex((c) => c.source === source), source).toBe(at)
  }
})

Deno.test(`an issue the order leaves out keeps its code order behind the named ones of its group`, () => {
  const plan = [`backlog`, `backlog`, `backlog`, `p1`].map((
    source,
    n,
  ) => ({ issue: `acme/shop#${n}`, title: ``, source }))
  expect(ordered(plan, [`acme/shop#2`]).map((c) => c.issue)).toEqual([
    `acme/shop#3`,
    `acme/shop#2`,
    `acme/shop#0`,
    `acme/shop#1`,
  ])
})

Deno.test(`a milestone whose only issue is waiting falls through to the next one`, () => {
  const focus = {
    repo: `acme/shop`,
    issues: [issue(1, [], `Now`), issue(2, [], `Later`)],
    milestones: [
      { number: 1, title: `Now`, due_on: `2026-11-20T00:00:00Z`, open_issues: 1, closed_issues: 0 },
      { number: 2, title: `Later`, due_on: null, open_issues: 1, closed_issues: 0 },
    ],
  }
  const plan = buildPlan(focus, [], new Set([`acme/shop#1`]))
  expect(plan.map((c) => c.source)).toEqual([`milestone:Later`])
})

Deno.test(`a milestone item waiting, claimed, run, blocked or done is settled; a finished run's claim is not`, () => {
  const focus = {
    repo: `acme/shop`,
    issues: [issue(1, [], `Now`), issue(2, [], `Later`)],
    milestones: [
      { number: 1, title: `Now`, due_on: `2026-11-20T00:00:00Z`, open_issues: 1, closed_issues: 0 },
      { number: 2, title: `Later`, due_on: null, open_issues: 1, closed_issues: 0 },
    ],
  }
  const ref = `acme/shop#1`
  const queued = [item(ref)]
  const cases = [
    { name: `waiting`, items: [item(ref, { status: QueueStatus.Waiting })], over: {} },
    { name: `claimed`, items: queued, over: { taken: [ref] } },
    { name: `run`, items: queued, over: { running: [running({ issue: ref })] } },
    { name: `blocked or done`, items: queued, over: { blockedOrDone: [ref] } },
  ]
  for (const { name, items, over } of cases) {
    const plan = buildPlan(focus, [], settledIssues(items, inputs(over)))
    expect({ name, sources: plan.map((c) => c.source) }).toEqual({
      name,
      sources: [`milestone:Later`],
    })
  }
  // `claimed` keeps every issue a run ever took, so it settles nothing.
  const open = buildPlan(focus, [], settledIssues(queued, inputs({ claimed: [ref] })))
  expect(open.map((c) => c.source)).toEqual([`milestone:Now`])
})

Deno.test(`a blocked or done queue row is settled`, () => {
  const rows = [
    item(`spy4x/seed#1`, { status: QueueStatus.Blocked }),
    item(`spy4x/seed#2`, { status: QueueStatus.Done }),
  ]
  expect([...settledIssues(rows, inputs())].sort()).toEqual([`spy4x/seed#1`, `spy4x/seed#2`])
})

Deno.test(`a claimed queue row is settled, a queued or dropped one is not`, () => {
  const rows = [
    item(`spy4x/seed#1`, { status: QueueStatus.Claimed }),
    item(`spy4x/seed#2`),
    item(`spy4x/seed#3`, { status: QueueStatus.Dropped }),
  ]
  expect([...settledIssues(rows, inputs())]).toEqual([`spy4x/seed#1`])
})

Deno.test(`p2-high issues of every tooling repository given are planned as tooling`, () => {
  const shop = { repo: `acme/shop`, issues: [issue(1)], milestones: [] }
  const tooling = [
    ...fixes(issue(3, [`p2-high`])),
    { repo: `acme/ringmaster`, issues: [issue(2, [`p2-high`]), issue(4, [`p3-medium`])] },
  ]
  expect(buildPlan(shop, tooling, none)).toEqual([
    { issue: `acme/ringmaster#2`, title: `Issue 2`, source: `tooling` },
    { issue: `acme/dotfiles#3`, title: `Issue 3`, source: `tooling` },
    { issue: `acme/shop#1`, title: `Issue 1`, source: `backlog` },
  ])
})

Deno.test(`p1-tooling obstacles come after p1-critical and before tooling fixes and milestones`, () => {
  const shop = {
    repo: `acme/shop`,
    issues: [issue(1, [], `Now`), issue(2, [`p1-tooling`]), issue(6, [`p1-critical`])],
    milestones: [{ number: 1, title: `Now`, due_on: null, open_issues: 1, closed_issues: 0 }],
  }
  const tooling = [
    ...fixes(issue(3, [`p2-high`]), issue(4, [`p1-tooling`]), issue(7, [`p1-tooling`, `manual`])),
    { repo: `acme/ringmaster`, issues: [issue(5, [`p1-critical`])] },
  ]
  expect(buildPlan(shop, tooling, none)).toEqual([
    { issue: `acme/ringmaster#5`, title: `Issue 5`, source: `p1` },
    { issue: `acme/shop#6`, title: `Issue 6`, source: `p1` },
    { issue: `acme/shop#2`, title: `Issue 2`, source: `p1-tooling` },
    { issue: `acme/dotfiles#4`, title: `Issue 4`, source: `p1-tooling` },
    { issue: `acme/dotfiles#3`, title: `Issue 3`, source: `tooling` },
    { issue: `acme/shop#1`, title: `Issue 1`, source: `milestone:Now` },
  ])
})

Deno.test(`a p1-tooling issue of the planned milestone is milestone work and keeps its place`, () => {
  const shop = {
    repo: `acme/shop`,
    issues: [issue(1, [`p1-tooling`], `Now`), issue(2, [`p1-tooling`], `Later`), issue(3)],
    milestones: [
      { number: 1, title: `Now`, due_on: `2026-11-20T00:00:00Z`, open_issues: 1, closed_issues: 0 },
      { number: 2, title: `Later`, due_on: null, open_issues: 1, closed_issues: 0 },
    ],
  }
  const tooling = fixes(issue(4, [`p1-tooling`]))
  expect(buildPlan(shop, tooling, none)).toEqual([
    { issue: `acme/shop#1`, title: `Issue 1`, source: `milestone:Now` },
    { issue: `acme/shop#2`, title: `Issue 2`, source: `p1-tooling` },
    { issue: `acme/dotfiles#4`, title: `Issue 4`, source: `p1-tooling` },
  ])
  // A waiting obstacle leaves its milestone without open work; a queued one is the next
  // milestone's open work, so the backlog issue waits.
  expect(buildPlan(shop, [], new Set([`acme/shop#1`]))).toEqual([
    { issue: `acme/shop#1`, title: `Issue 1`, source: `p1-tooling` },
    { issue: `acme/shop#2`, title: `Issue 2`, source: `milestone:Later` },
  ])
})

Deno.test(`a stored order goes first, the rest keep code order, and it never adds an issue`, () => {
  const focus = {
    repo: `acme/shop`,
    issues: [
      issue(1, [], `Now`),
      issue(2, [], `Now`),
      issue(3, [], `Now`),
      issue(4, [`manual`], `Now`),
      { ...issue(5, [], `Now`), author: { login: `stranger` } },
      issue(6, [], `Later`),
      issue(7),
    ],
    milestones: [
      { number: 1, title: `Now`, due_on: `2026-11-20T00:00:00Z`, open_issues: 1, closed_issues: 0 },
      { number: 2, title: `Later`, due_on: null, open_issues: 1, closed_issues: 0 },
    ],
  }
  const order = [`#4`, `#3`, `#6`, `#5`, `#7`, `#1`].map((n) => `acme/shop${n}`)
  const plan = buildPlans(
    [focus],
    fixes(issue(8, [`p2-high`])),
    none,
    new Map([[focus.repo, order]]),
  )
  expect(plan.map((c) => c.issue)).toEqual([
    `acme/shop#3`,
    `acme/shop#1`,
    `acme/dotfiles#8`,
    `acme/shop#2`,
  ])
})

Deno.test(`a stored order never puts a new p1-critical or p1-tooling issue behind other work`, () => {
  const focus = {
    repo: `acme/shop`,
    issues: [
      issue(1, [], `Now`),
      issue(2, [], `Now`),
      issue(3, [`p1-tooling`]),
      issue(4, [`p1-tooling`]),
      issue(5, [`p1-critical`]),
    ],
    milestones: [{ number: 1, title: `Now`, due_on: null, open_issues: 1, closed_issues: 0 }],
  }
  const order = [`#2`, `#1`, `#4`].map((n) => `acme/shop${n}`)
  const plan = buildPlans([focus], [], none, new Map([[focus.repo, order]]))
  expect(plan.map((c) => c.issue)).toEqual([
    `acme/shop#5`,
    `acme/shop#4`,
    `acme/shop#3`,
    `acme/shop#2`,
    `acme/shop#1`,
  ])
})

const PLANNED = new Date(`2026-11-12T05:00:00Z`)
const later = (ms: number) => new Date(PLANNED.getTime() + ms)
/** acme/shop with a current milestone `m1` holding #1, and #2 outside it at `p3-medium`. */
const shop = (...extra: Issue[]): FocusState => ({
  repo: `acme/shop`,
  issues: [issue(1, [], `m1`), issue(2, [`p3-medium`]), ...extra],
  milestones: [{ number: 1, title: `m1`, due_on: null, open_issues: 1, closed_issues: 0 }],
})
const tooling = (...issues: Issue[]) => [{ repo: `acme/ringmaster`, issues }]

/** The reason a tick at `at` plans again after a plan of `before` when it reads `after`. */
async function replanAfter(
  before: [FocusState[], ReturnType<typeof tooling>],
  after: [FocusState[], ReturnType<typeof tooling>],
  at = later(60_000),
  drained: string[] = [],
): Promise<string | null> {
  const last = { ...await planHashes(...before), plannedAt: PLANNED }
  return replanReason(drained, last, await planHashes(...after), at)
}

Deno.test(`the queue keeps its order while nothing the old engine hashes changed`, async () => {
  const same: [FocusState[], ReturnType<typeof tooling>] = [[shop()], tooling()]
  expect(await replanAfter(same, same)).toBe(null)
  // Raising an issue outside the milestone, or a title or label change, never plans again.
  const raised = { ...shop(issue(3, [`p4-low`])) }
  const after = {
    ...raised,
    issues: raised.issues.map((i) => i.number === 3 ? issue(3, [`p3-medium`]) : i),
  }
  expect(await replanAfter([[raised], tooling()], [[after], tooling(issue(9, [`p3-medium`]))]))
    .toBe(null)
})

Deno.test(`a drained project plans again and is named`, async () => {
  const same: [FocusState[], ReturnType<typeof tooling>] = [[shop()], tooling()]
  expect(await replanAfter(same, same, later(60_000), [`acme/shop`, `spy4x/seed`]))
    .toBe(`no queued item in acme/shop, spy4x/seed`)
})

/**
 * The drained repositories when acme/shop's plan holds `issues` and the queue holds `rows`, with
 * `canon` naming each.
 */
const drained = (rows: QueueItem[], issues = [`acme/shop#1`], canon = canonOf(new Map())) =>
  drainedProjects(
    [{ repo: `acme/shop`, plan: issues.map((ref) => ({ issue: ref, title: ref, source: `p1` })) }],
    new Map(rows.map((row) => [row.issue, row])),
    canon,
  )

Deno.test(`a project with a queued item of its own is not drained`, () => {
  expect(drained([item(`acme/shop#9`)])).toEqual([])
})

Deno.test(`a project is drained when a candidate of its plan has no row`, () => {
  expect(drained([])).toEqual([`acme/shop`])
})

Deno.test(`a project is drained when a candidate of its plan has a dropped row`, () => {
  expect(drained([item(`acme/shop#1`, { status: QueueStatus.Dropped })])).toEqual([`acme/shop`])
})

Deno.test(`a project is not drained when every candidate's row waits, runs, is blocked or done`, () => {
  for (
    const status of [
      QueueStatus.Waiting,
      QueueStatus.Claimed,
      QueueStatus.Blocked,
      QueueStatus.Done,
    ]
  ) {
    expect(drained([item(`acme/shop#1`, { status })])).toEqual([])
  }
})

Deno.test(`a project whose plan holds no candidate is not drained`, () => {
  expect(drained([], [])).toEqual([])
})

Deno.test(`another repository's queued item does not keep a drained project from being planned`, () => {
  const rows = [item(`spy4x/seed#2`), item(`acme/dotfiles#3`)]
  expect(drained(rows, [`acme/dotfiles#3`, `acme/shop#1`])).toEqual([`acme/shop`])
})

Deno.test(`a renamed repository's candidate and queued row count under its registered name`, () => {
  const canon = canonOf(new Map([[`acme/store`, `acme/shop`]]))
  expect(drained([item(`acme/store#9`)], [`acme/shop#1`], canon)).toEqual([])
  const claimed = item(`acme/shop#1`, { status: QueueStatus.Claimed })
  expect(drained([claimed], [`acme/store#1`], canon)).toEqual([])
})

Deno.test(`no plan yet, or another list of focus repositories, plans again`, async () => {
  const now = await planHashes([shop()], tooling())
  expect(replanReason([], null, now, PLANNED)).toBe(`the project list changed`)
  const seed = { ...shop(), repo: `spy4x/seed` }
  expect(await replanAfter([[shop()], tooling()], [[shop(), seed], tooling()]))
    .toBe(`the project list changed`)
  expect(await replanAfter([[shop(), seed], tooling()], [[seed, shop()], tooling()]))
    .toBe(`the project list changed`)
})

Deno.test(`another current milestone or set of its issues plans again`, async () => {
  const before: [FocusState[], ReturnType<typeof tooling>] = [[shop()], tooling()]
  expect(await replanAfter(before, [[shop(issue(4, [], `m1`))], tooling()]))
    .toBe(`the milestone's issues changed`)
  const sooner = shop()
  sooner.milestones = [...sooner.milestones, {
    number: 2,
    title: `m0`,
    due_on: `2026-11-20T00:00:00Z`,
    open_issues: 1,
    closed_issues: 0,
  }]
  expect(await replanAfter(before, [[sooner], tooling()])).toBe(`the milestone's issues changed`)
})

Deno.test(`a new p1-critical, p1-tooling or p2-high tooling candidate plans again`, async () => {
  const before: [FocusState[], ReturnType<typeof tooling>] = [[shop()], tooling()]
  const reason = `the p1-critical or tooling issues changed`
  expect(await replanAfter(before, [[shop(issue(5, [`p1-critical`]))], tooling()])).toBe(reason)
  expect(await replanAfter(before, [[shop(issue(5, [`p1-tooling`]))], tooling()])).toBe(reason)
  expect(await replanAfter(before, [[shop()], tooling(issue(5, [`p2-high`]))])).toBe(reason)
  // A p2-high issue in a focus repository that is no tooling repository is no urgent candidate.
  expect(await replanAfter(before, [[shop(issue(5, [`p2-high`]))], tooling()])).toBe(null)
})

Deno.test(`a plan 7 days old plans again, one a millisecond younger does not`, async () => {
  const same: [FocusState[], ReturnType<typeof tooling>] = [[shop()], tooling()]
  expect(await replanAfter(same, same, later(PLAN_MAX_AGE_MS - 1))).toBe(null)
  expect(await replanAfter(same, same, later(PLAN_MAX_AGE_MS))).toBe(`the plan is 7 days old`)
})

Deno.test(`an in-progress issue is planned only when the claim is passed over, other labels never`, () => {
  expect(isCandidate(issue(1, [`in-progress`]), true)).toBe(true)
  expect(isCandidate(issue(1, [`in-progress`, `manual`]), true)).toBe(false)
  expect(isCandidate(issue(1, [`p4-low`, `manual`]), true)).toBe(false)
  const focus = {
    repo: `acme/shop`,
    issues: [issue(1, [`in-progress`, `p1-critical`]), issue(2, [`in-progress`]), issue(3)],
    milestones: [],
  }
  const ours = new Set([`acme/shop#1`, `acme/shop#2`])
  expect(buildPlan(focus, [], none).map((c) => c.issue)).toEqual([`acme/shop#3`])
  expect(buildPlan(focus, [], none, ours).map((c) => [c.issue, c.source])).toEqual([
    [`acme/shop#1`, `p1`],
    [`acme/shop#2`, `backlog`],
    [`acme/shop#3`, `backlog`],
  ])
  expect(buildPlans([focus], [], none, new Map(), ours).length).toBe(3)
})

Deno.test(`each focus repository's plan is kept apart, the tooling fixes with the first`, () => {
  const shop = { repo: `acme/shop`, issues: [issue(1)], milestones: [] }
  const seed = { repo: `spy4x/seed`, issues: [issue(2), issue(3)], milestones: [] }
  const plans = projectPlans([shop, seed], fixes(issue(4, [`p2-high`])), none)
  expect(plans.map(({ repo, plan }) => [repo, plan.map((c) => c.issue)])).toEqual([
    [`acme/shop`, [`acme/dotfiles#4`, `acme/shop#1`]],
    [`spy4x/seed`, [`spy4x/seed#2`, `spy4x/seed#3`]],
  ])
})

Deno.test(`needs-consumer keeps an issue out unless wanted, and never past another never-label`, () => {
  expect(isCandidate(issue(1, [`needs-consumer`]))).toBe(false)
  expect(isCandidate(issue(1, [`needs-consumer`]), false, true)).toBe(true)
  expect(isCandidate(issue(1, [`needs-consumer`, `manual`]), false, true)).toBe(false)
})

Deno.test(`the plan skips a p3-medium proposal labelled needs-consumer and keeps a p3-medium bug`, () => {
  const focus = {
    repo: `acme/shop`,
    issues: [issue(1, [`p3-medium`, `needs-consumer`]), issue(2, [`p3-medium`, `bug`])],
    milestones: [],
  }
  expect(buildPlan(focus, [], none).map((c) => c.issue)).toEqual([`acme/shop#2`])
})
