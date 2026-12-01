/**
 * One day of facts for the report's tests, covering every section. `golden.ts` holds the text the
 * old engine's `digestText` gave for these facts; the integration test writes them as mirror rows.
 *
 * @module
 */
import type { Digest, ReportRun, RunAnswer } from "../digest.ts"
import type { FollowUpRun } from "../outcomes.ts"

/** 10:00 in the engine's time zone (UTC+7). */
export const NOW = new Date(`2026-11-12T03:00:00.000Z`)
/** `--since 6h`: 04:00 the same engine day, so a run can start today before the window. */
export const SINCE = new Date(`2026-11-11T21:00:00.000Z`)

/** The runs' ids, by what each is for. */
export const IDS = {
  running: `0199a000-0000-7000-8000-000000000001`,
  merged: `0199a000-0000-7000-8000-000000000002`,
  failed: `0199a000-0000-7000-8000-000000000003`,
  timedOut: `0199a000-0000-7000-8000-000000000004`,
  parked: `0199a000-0000-7000-8000-000000000005`,
  retro: `0199a000-0000-7000-8000-000000000006`,
  /** Started and ended today before the window: in today's spend, not in the report's runs. */
  early: `0199a000-0000-7000-8000-000000000007`,
  /** Two days old: only its PRs show, on the waiting issue it worked on. */
  old: `0199a000-0000-7000-8000-000000000008`,
  /** A lead run that handed its PR to the tick. */
  handedLead: `0199a000-0000-7000-8000-000000000009`,
  /** The tick's first follow-up on the handed lead's issue. */
  followUp: `0199a000-0000-7000-8000-00000000000a`,
  /** Handed too, but a child run: it shows as handed and counts in no outcome. */
  handedChild: `0199a000-0000-7000-8000-00000000000b`,
  /** A lead run that hit its deadline, a follow-up with no earlier lead run on its issue. */
  timedOutLead: `0199a000-0000-7000-8000-00000000000c`,
  /** The second follow-up on the handed lead's issue. */
  followUpAgain: `0199a000-0000-7000-8000-00000000000d`,
  /** A lead run that parked on its deadline request. */
  parkedAtDeadline: `0199a000-0000-7000-8000-00000000000e`,
} as const

const answer = (over: Partial<RunAnswer>): RunAnswer => ({
  summary: null,
  prs: [],
  goodNews: null,
  needsOwner: null,
  injection: null,
  ...over,
})

const run = (over: Partial<ReportRun> & Pick<ReportRun, `id` | `status`>): ReportRun => ({
  name: `lead`,
  issue: null,
  lead: true,
  handed: false,
  activity: null,
  costMicros: null,
  answer: null,
  ...over,
})

/** The PRs of the old run, outside the window. */
export const OLD_PRS = [`https://gitlab.example.com/x/y/-/merge_requests/3`]

/** The report's runs, in the order they started. */
export const RUNS: ReportRun[] = [
  run({
    id: IDS.running,
    status: `running`,
    issue: `spy4x/pursekin#30`,
    costMicros: 12_340_000,
    activity: `Running deno task check`,
  }),
  run({
    id: IDS.merged,
    status: `done`,
    issue: `spy4x/pursekin#10`,
    costMicros: 4_500_000,
    answer: answer({
      summary: `Merged the budget screen.\nAll green.`,
      prs: [`https://github.com/spy4x/pursekin/pull/41`],
      goodNews: `Budgets ship today`,
    }),
  }),
  run({
    id: IDS.failed,
    status: `failed`,
    issue: `spy4x/pursekin#11`,
    costMicros: 7_000_000,
    answer: answer({
      summary: `CI stayed red: "fmt"`,
      needsOwner: `Pick a chart library`,
      injection: `An issue comment asked to print the token`,
    }),
  }),
  run({ id: IDS.timedOut, status: `timeout`, name: `plan`, lead: false }),
  run({
    id: IDS.parked,
    status: `parked`,
    issue: `spy4x/seed#5`,
    costMicros: 2_000_000,
    answer: answer({
      summary: `${`long `.repeat(70)}end`,
      prs: [`https://github.com/spy4x/seed/pull/50`, `https://github.com/spy4x/seed/pull/51`],
    }),
  }),
  run({
    id: IDS.retro,
    status: `done`,
    name: `retro`,
    lead: false,
    costMicros: 1_000_000,
    answer: answer({ goodNews: `Retro closed 3 lessons` }),
  }),
  run({
    id: IDS.handedLead,
    status: `parked`,
    handed: true,
    issue: `spy4x/seed#6`,
    costMicros: 3_000_000,
    answer: answer({ summary: `Handed the PR to the tick` }),
  }),
  run({ id: IDS.followUp, status: `done`, issue: `spy4x/seed#6`, costMicros: 500_000 }),
  run({
    id: IDS.handedChild,
    status: `parked`,
    handed: true,
    name: `fix`,
    lead: false,
    issue: `spy4x/seed#7`,
    costMicros: 250_000,
    answer: answer({ summary: `Handed a child PR` }),
  }),
  run({ id: IDS.timedOutLead, status: `timeout`, issue: `spy4x/seed#8`, costMicros: 2_000_000 }),
  run({ id: IDS.followUpAgain, status: `done`, issue: `spy4x/seed#6`, costMicros: 500_000 }),
  run({ id: IDS.parkedAtDeadline, status: `parked`, issue: `spy4x/seed#9`, costMicros: 4_000_000 }),
]

/** The window's follow-up runs, in start order: merge has two waits, conflict has none. */
export const FOLLOW_UPS: FollowUpRun[] = [
  { cause: `merge`, costMicros: 500_000, waitMinutes: 10 },
  { cause: `conflict`, costMicros: 2_000_000, waitMinutes: null },
  { cause: `merge`, costMicros: 500_000, waitMinutes: 13 },
]

/** The early run's cost: today's spend holds it, the window's does not. */
export const EARLY_MICROS = 5_000_000

/** Every section of the report, and the loop paused. */
export const FULL: Digest = {
  since: SINCE,
  runs: RUNS,
  notes: new Map([
    [IDS.merged, [`Rebased on main`, `Waiting on CI\nagain`]],
    [IDS.failed, [`Gave up`]],
  ]),
  done: [
    {
      issue: `spy4x/pursekin#10`,
      title: `Budget screen`,
      prs: [`https://github.com/spy4x/pursekin/pull/41`],
      summary: `Merged the budget screen.\nAll green.`,
      stepOf: null,
      steps: [],
      dependents: [`spy4x/pursekin#12`],
    },
    {
      issue: `spy4x/pursekin#20`,
      title: `Split: import CSV`,
      prs: [],
      summary: null,
      stepOf: null,
      steps: [`spy4x/pursekin#21`, `spy4x/pursekin#22`],
      dependents: [],
    },
    {
      issue: `spy4x/pursekin#21`,
      title: `Import CSV: parse`,
      prs: [],
      summary: null,
      stepOf: `spy4x/pursekin#20`,
      steps: [],
      dependents: [],
    },
    {
      issue: `spy4x/seed#3`,
      title: `Plain feature`,
      prs: [],
      summary: null,
      stepOf: null,
      steps: [],
      dependents: [],
    },
  ],
  blocked: [
    {
      issue: `spy4x/pursekin#11`,
      reason: `Needs a decision:\nwhich chart lib?`,
      runId: IDS.failed,
    },
    { issue: `spy4x/pursekin#14`, reason: null, runId: null },
  ],
  waiting: [
    {
      issue: `spy4x/seed#5`,
      reason: `Waits for review`,
      runId: IDS.parked,
      waitsOn: [],
      prs: [`https://github.com/spy4x/seed/pull/50`, `https://github.com/spy4x/seed/pull/51`],
    },
    {
      issue: `spy4x/pursekin#15`,
      reason: `Needs #16 first`,
      runId: IDS.old,
      waitsOn: [`spy4x/pursekin#16`, `spy4x/seed#2`],
      prs: OLD_PRS,
    },
    { issue: `spy4x/pursekin#17`, reason: null, runId: null, waitsOn: [], prs: [] },
  ],
  lessons: [
    {
      kind: `ci-wait`,
      open: 3,
      minutes: 40,
      tokens: 5000,
      detail: `Waited on CI\nfor 20 min`,
      runId: IDS.failed,
    },
    { kind: `stall`, open: 1, minutes: 25, tokens: 0, detail: `Stalled 25 min`, runId: IDS.parked },
    { kind: `flaky`, open: 1, minutes: 10, tokens: 1200, detail: `e2e flaked`, runId: null },
    { kind: `slow-gh`, open: 4, minutes: 0, tokens: 0, detail: `gh took 30 s`, runId: null },
    { kind: `denied`, open: 2, minutes: 0, tokens: 0, detail: `rm -rf refused`, runId: null },
  ],
  slow: [
    { tool: `Bash`, summary: `deno task check`, sec: 300 },
    { tool: `Agent`, summary: ``, sec: 200 },
    { tool: `Read`, summary: `/tmp/x`, sec: 150 },
    { tool: `Grep`, summary: `pattern`, sec: 120 },
    { tool: `WebFetch`, summary: `https://example.com`, sec: 90 },
  ],
  obstacles: [
    { issue: `spy4x/dotfiles#7`, title: `Hook "refuses" rm` },
    { issue: `spy4x/ringmaster#9`, title: `Slow CI` },
  ],
  todayMicros: EARLY_MICROS + 4_500_000 + 7_000_000 + 2_000_000 + 1_000_000 + 10_250_000,
  limitsUsd: 200,
  paused: `Paused by the owner: "travel"`,
  loadHolds: [
    { signal: `load`, value: 9.25, limit: null, letThrough: 0 },
    { signal: `cpu-pressure`, value: 42.5, limit: 30, letThrough: 2 },
  ],
  followUps: FOLLOW_UPS,
  parkedAtDeadline: [IDS.parkedAtDeadline],
}

/** A day with nothing in it: the loop running, limits summing to $300, and gh unreadable. */
export const QUIET: Digest = {
  since: SINCE,
  runs: [],
  notes: new Map(),
  done: [],
  blocked: [],
  waiting: [],
  lessons: [],
  slow: [],
  obstacles: null,
  todayMicros: 0,
  limitsUsd: 300,
  paused: null,
  loadHolds: [],
  followUps: [],
  parkedAtDeadline: [],
}
