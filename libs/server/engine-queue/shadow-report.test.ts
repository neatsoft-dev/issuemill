import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { DecisionKind } from "./queue.ts"
import { NoSlot } from "./room.ts"
import {
  compareDay,
  type DecisionRow,
  type OldQueueEntry,
  type OldRun,
  type ReportInputs,
  reportMarkdown,
} from "./shadow-report.ts"
import { main } from "./shadow-report-cli.ts"

const DAY = `2026-11-12`
const at = (time: string) => new Date(`${DAY}T${time}:00.000Z`)
const SEED = `acme/seed`

function decision(time: string, over: Partial<DecisionRow> = {}): DecisionRow {
  return {
    tickId: `tick-${time}`,
    at: at(time),
    project: `seed`,
    issue: `${SEED}#1`,
    kind: DecisionKind.WouldStart,
    reason: `next in the queue: p1-tooling`,
    rank: 1,
    waitsOn: [],
    ...over,
  }
}

const stopped = (time: string, project: string | null = null) =>
  decision(time, { project, issue: null, kind: DecisionKind.Stopped, reason: `paused`, rank: null })

function run(time: string, over: Partial<OldRun> = {}): OldRun {
  return {
    issue: `${SEED}#1`,
    project: `seed`,
    startedAt: at(time),
    endedAt: null,
    status: `running`,
    ...over,
  }
}

/** A pass of another project at 08:00, so the window reaches past the old starts. */
const LAST = stopped(`08:00`, `other`)

const entry = (issue: string): OldQueueEntry => ({
  issue,
  source: `backlog`,
  rank: 4,
  status: `claimed`,
  merging: false,
})

const report = (
  decisions: DecisionRow[],
  runs: OldRun[] = [],
  queue: OldQueueEntry[] = [],
): ReturnType<typeof compareDay> => compareDay({ day: DAY, decisions, runs, queue })

const seed = (inputs: ReturnType<typeof compareDay>) =>
  inputs.projects.find((p) => p.project === `seed`)!

Deno.test(`an issue both engines chose is in both, with both reasons`, () => {
  const out = seed(report([decision(`05:00`), decision(`06:00`, { issue: `${SEED}#9` })], [
    run(`05:30`),
  ], [entry(`${SEED}#1`)]))
  expect(out.both).toEqual([{
    issue: `${SEED}#1`,
    newAt: `${DAY}T05:00:00.000Z`,
    oldAt: `${DAY}T05:30:00.000Z`,
    oldStarts: 1,
    oldStartedAt: [`${DAY}T05:30:00.000Z`],
    newReason: `would_start, rank 1: next in the queue: p1-tooling`,
    oldReason: `old queue: backlog, rank 4, claimed`,
  }])
})

Deno.test(`every old start of an issue in the window is listed, earliest first`, () => {
  const issue = `${SEED}#2`
  const out = seed(report([decision(`05:00`), decision(`05:00`, { issue: `${SEED}#3` }), LAST], [
    run(`07:00`, { issue }),
    run(`05:30`),
    run(`06:00`, { issue }),
  ]))
  expect(out.both.map((line) => [line.issue, line.oldStartedAt])).toEqual([
    [`${SEED}#1`, [`${DAY}T05:30:00.000Z`]],
  ])
  expect(out.onlyOld.map((line) => [line.issue, line.oldStarts, line.oldStartedAt])).toEqual([
    [issue, 2, [`${DAY}T06:00:00.000Z`, `${DAY}T07:00:00.000Z`]],
  ])
  expect(out.onlyNew.map((line) => [line.issue, line.oldStartedAt])).toEqual([[`${SEED}#3`, []]])
})

Deno.test(`a repeated would_start is one issue, with its first time, reason and rank`, () => {
  const out = seed(report([
    decision(`05:00`),
    decision(`05:05`, { reason: `later`, rank: 7 }),
    decision(`05:10`, { kind: DecisionKind.WouldContinue, reason: `continue parked run x` }),
  ]))
  expect(out.onlyNew.map((line) => [line.issue, line.newAt, line.newReason])).toEqual([
    [`${SEED}#1`, `${DAY}T05:00:00.000Z`, `would_start, rank 1: next in the queue: p1-tooling`],
  ])
})

Deno.test(`a would_continue row counts as the new engine's choice`, () => {
  const out = seed(report([
    decision(`05:00`, { kind: DecisionKind.WouldContinue, reason: `continue parked run x` }),
    LAST,
  ], [run(`05:02`)]))
  expect(out.both.map((line) => line.newReason)).toEqual([
    `would_continue, rank 1: continue parked run x`,
  ])
})

Deno.test(`a start row counts as the new engine's choice`, () => {
  const out = seed(report([
    decision(`05:00`, { kind: DecisionKind.Start, reason: `next in the queue: p1` }),
    LAST,
  ], [run(`05:02`)]))
  expect(out.both.map((line) => line.newReason)).toEqual([`start, rank 1: next in the queue: p1`])
})

Deno.test(`an old start outside the window is counted, never a difference`, () => {
  const out = seed(report([
    decision(`05:00`, { issue: `${SEED}#9` }),
    decision(`06:00`, {
      issue: `${SEED}#9`,
    }),
  ], [run(`03:00`), run(`07:00`, { issue: `${SEED}#2` }), run(`05:30`, { issue: `${SEED}#3` })]))
  expect(out.onlyOld.map((line) => line.issue)).toEqual([`${SEED}#3`])
  expect(out.oldStartsOutside).toBe(2)
})

Deno.test(`the window runs from the day's first tick decision to its last`, () => {
  const out = report([decision(`06:00`), stopped(`04:55`), decision(`10:30`)])
  expect(out.window).toEqual({ from: `${DAY}T04:55:00.000Z`, to: `${DAY}T10:30:00.000Z` })
})

Deno.test(`an old start up to 10 minutes before the new engine's choice counts as both`, () => {
  const out = seed(report([decision(`05:00`)], [run(`04:52`)]))
  expect(out.both.map((line) => line.issue)).toEqual([`${SEED}#1`])
  expect(out.oldStartsOutside).toBe(0)
  const late = seed(report([decision(`05:00`)], [run(`04:49`)]))
  expect(late.both).toEqual([])
  expect(late.oldStartsOutside).toBe(1)
})

Deno.test(`an issue only the old engine started shows the new engine's latest decision before it`, () => {
  const out = seed(report([
    decision(`05:00`, { kind: DecisionKind.Skipped, reason: `seed has 2 of 2 lead runs` }),
    decision(`05:30`, {
      kind: DecisionKind.Waiting,
      reason: `blocked by ${SEED}#4`,
      waitsOn: [`${SEED}#4`],
    }),
    decision(`07:00`, { kind: DecisionKind.Dropped, reason: `closed` }),
  ], [run(`06:00`)]))
  expect(out.onlyOld.map((line) => line.newReason)).toEqual([
    `waiting, rank 1: blocked by ${SEED}#4 (waits on ${SEED}#4) (row at ${DAY}T05:30:00.000Z)`,
  ])
})

Deno.test(`an only-old issue's skipped row is its reason`, () => {
  const out = seed(report([
    decision(`05:00`, { kind: DecisionKind.Skipped, reason: `seed has 2 of 2 lead runs` }),
  ], [run(`05:00`)]))
  expect(out.onlyOld[0].newReason).toBe(
    `skipped, rank 1: seed has 2 of 2 lead runs (row at ${DAY}T05:00:00.000Z)`,
  )
  expect(out.onlyOld[0].newDecision).toEqual({
    tickId: `tick-05:00`,
    at: `${DAY}T05:00:00.000Z`,
    project: `seed`,
    kind: DecisionKind.Skipped,
    rank: 1,
    noSlot: NoSlot.Project,
  })
})

Deno.test(`an only-old issue without a row takes a stopped row of the tick before it`, () => {
  const all = seed(report([stopped(`05:00`), decision(`06:00`, { issue: `${SEED}#9` })], [
    run(`05:01`),
  ]))
  expect(all.onlyOld[0].newReason).toBe(`stopped: paused (row at ${DAY}T05:00:00.000Z)`)
  expect(all.onlyOld[0].newDecision?.kind).toBe(DecisionKind.Stopped)
  expect(all.onlyOld[0].newDecision?.noSlot).toBe(null)
  const own = seed(report([stopped(`05:00`, `seed`), stopped(`05:00`, `shop`)], [run(`05:00`)]))
  expect(own.onlyOld[0].newReason).toBe(`stopped: paused (row at ${DAY}T05:00:00.000Z)`)
  const other = seed(report([stopped(`05:00`, `shop`), stopped(`06:00`)], [run(`05:00`)]))
  expect(other.onlyOld[0].newReason).toBe(`no decision row`)
  expect(other.onlyOld[0].newDecision).toBe(null)
})

Deno.test(`an only-old issue with no decision row at all says so`, () => {
  const out = seed(report([
    decision(`05:00`, { issue: `${SEED}#9` }),
    decision(`06:00`, {
      issue: `${SEED}#9`,
    }),
  ], [run(`05:30`)]))
  expect(out.onlyOld[0].newReason).toBe(`no decision row`)
})

Deno.test(`a start after the issue's parked run says so`, () => {
  const out = seed(report([decision(`05:00`), decision(`06:00`, { issue: `${SEED}#9` })], [
    run(`01:00`, { status: `parked`, endedAt: at(`02:00`) }),
    run(`05:30`),
  ], [entry(`${SEED}#1`)]))
  expect(out.both[0].oldReason).toBe(`old queue: backlog, rank 4, claimed; after a parked run`)
  expect(out.oldStartsOutside).toBe(1)
})

Deno.test(`a start after a parked run and a later done run reads the done run`, () => {
  const out = seed(report([decision(`05:00`), LAST], [
    run(`01:00`, { status: `parked`, endedAt: at(`02:00`) }),
    run(`03:00`, { status: `done`, endedAt: at(`04:00`) }),
    run(`05:30`),
  ]))
  expect(out.both[0].oldReason).toBe(`not in the old queue`)
})

Deno.test(`an old start after the window's last decision stays outside and is not running`, () => {
  const out = seed(report([decision(`05:00`), LAST], [run(`09:00`)]))
  expect([out.both, out.oldStartsOutside]).toEqual([[], 1])
  expect(out.onlyNew.map((line) => [line.oldReason, line.oldRunningSince])).toEqual([
    [`not in the old queue; not running in the old engine`, null],
  ])
})

Deno.test(`a both line takes its project from the decision, not the old run`, () => {
  const out = report([decision(`05:00`), LAST], [run(`05:30`, { project: `elsewhere` })])
  expect(out.projects.map((p) => [p.project, p.both.map((line) => line.issue)])).toEqual([
    [`seed`, [`${SEED}#1`]],
  ])
})

Deno.test(`an issue absent from the old queue says so`, () => {
  const out = seed(report([decision(`05:00`)], [run(`05:00`)]))
  expect(out.both[0].oldReason).toBe(`not in the old queue`)
})

Deno.test(`an issue only the new engine chose says whether the old engine was running it`, () => {
  const out = seed(report([decision(`05:00`), decision(`06:00`, { issue: `${SEED}#2` })], [
    run(`04:00`, { startedAt: new Date(`2026-11-11T23:00:00.000Z`) }),
    run(`01:00`, { issue: `${SEED}#2`, status: `done`, endedAt: at(`02:00`) }),
  ]))
  expect(out.onlyNew.map((line) => [line.issue, line.oldReason])).toEqual([
    [
      `${SEED}#1`,
      `not in the old queue; already running in the old engine since 2026-11-11T23:00:00.000Z`,
    ],
    [`${SEED}#2`, `not in the old queue; not running in the old engine`],
  ])
  expect(out.onlyNew.map((line) => line.oldRunningSince)).toEqual([
    `2026-11-11T23:00:00.000Z`,
    null,
  ])
})

const GATE =
  `gate-sweep: acme/seed#40 passed its gate on abc1234, so merge on green takes ${SEED}#1`

Deno.test(`a gate-sweep start the old engine then ran in the window is in both`, () => {
  const out = seed(report([decision(`05:00`, { reason: GATE, rank: 0 }), LAST], [run(`05:30`)]))
  expect([out.both.map((line) => line.issue), out.onlyNew]).toEqual([[`${SEED}#1`], []])
})

Deno.test(`the old reason says when the old queue row has merges pending`, () => {
  const out = seed(report([decision(`05:00`, { reason: GATE, rank: 0 })], [], [
    { ...entry(`${SEED}#1`), source: `gate-sweep`, rank: 0, status: `queued`, merging: true },
  ]))
  expect(out.onlyNew[0].oldReason).toBe(
    `old queue: gate-sweep, rank 0, queued, merges pending; not running in the old engine`,
  )
})

Deno.test(`a gate-sweep start the old engine merges in code, without a run, says so`, () => {
  const issues = [1, 2, 3, 4, 5].map((n) => `${SEED}#${n}`)
  const out = seed(report(
    [
      decision(`05:00`, { issue: issues[0], reason: GATE }),
      decision(`05:00`, { issue: issues[1], reason: GATE }),
      decision(`05:00`, { issue: issues[2], reason: GATE }),
      decision(`05:00`, { issue: issues[3], reason: GATE }),
      decision(`05:00`, { issue: issues[4] }),
    ],
    [],
    [
      { ...entry(issues[0]), status: `queued`, merging: true },
      { ...entry(issues[1]), status: `done` },
      { ...entry(issues[2]), status: `queued` },
      { ...entry(issues[4]), status: `queued`, merging: true },
    ],
  ))
  // Merging, done, queued without merges, not in the old queue, not a gate-sweep start.
  expect(out.onlyNew.map((line) => line.oldMergedInCode)).toEqual([true, true, false, false, false])
  expect(out.onlyNew.map((line) => line.newGateSweep)).toEqual([true, true, true, true, false])
})

Deno.test(`a day without tick decisions is an empty report that says so`, () => {
  const out = report([], [run(`05:00`)])
  expect(out).toEqual({
    day: DAY,
    window: null,
    note: `no tick decisions on ${DAY} (UTC)`,
    projects: [],
  })
  expect(reportMarkdown(out)).toContain(`no tick decisions on ${DAY} (UTC)`)
})

Deno.test(`decisions and starts are grouped per project`, () => {
  const out = report([
    decision(`05:00`),
    decision(`05:00`, { project: `shop`, issue: `acme/shop#3` }),
    LAST,
  ], [run(`05:30`, { issue: `acme/shop#7`, project: `shop` })])
  expect(out.projects.map((p) => [p.project, p.onlyNew.length, p.onlyOld.length])).toEqual([
    [`seed`, 1, 0],
    [`shop`, 1, 1],
  ])
})

Deno.test(`the Markdown report has a section per project and a table per bucket`, () => {
  const text = reportMarkdown(
    report([decision(`05:00`, { reason: `a | b` }), LAST], [run(`05:30`)]),
  )
  expect(text).toContain(`Compared window: ${DAY}T05:00:00.000Z to ${DAY}T08:00:00.000Z.`)
  expect(text).toContain(`## seed`)
  expect(text).toContain(`### Both engines chose (1)`)
  expect(text).toContain(`### Only the new engine chose (0)`)
  expect(text).toContain(
    `| ${SEED}#1 | ${DAY}T05:00:00.000Z | ${DAY}T05:30:00.000Z | 1 | would_start, rank 1: a \\| b | not in the old queue |`,
  )
})

const inputs: ReportInputs = { day: DAY, decisions: [decision(`05:00`)], runs: [], queue: [] }

Deno.test(`the command answers the report for --day, as JSON or Markdown`, async () => {
  const days: string[] = []
  const read = (day: string) => {
    days.push(day)
    return Promise.resolve(inputs)
  }
  const json = await main([`--day`, DAY], { read })
  expect(json.code).toBe(0)
  expect(json.markdown).toBeUndefined()
  expect(json.body).toEqual({ success: true, output: compareDay(inputs) })
  const md = await main([`--day`, DAY, `--markdown`], { read })
  expect(md.markdown).toBe(reportMarkdown(compareDay(inputs)))
  expect(days).toEqual([DAY, DAY])
})

Deno.test(`a missing, impossible or extra argument answers 2 and reads nothing`, async () => {
  const read = () => Promise.reject(new Error(`read`))
  for (
    const args of [
      [],
      [`--day`],
      [`--day`, `2026-02-30`],
      [`--day`, `2026-13-01`],
      [`--day`, `12.11.2026`],
      [`--day`, DAY, `--extra`],
      [`--day`, DAY, DAY],
    ]
  ) {
    const out = await main(args, { read })
    expect([args, out.code]).toEqual([args, 2])
    expect(out.body.success).toBe(false)
  }
})

Deno.test(`a failed read answers 1 with its error`, async () => {
  const out = await main([`--day`, DAY], {
    read: () => Promise.reject(new Error(`connect ECONNREFUSED`)),
  })
  expect(out).toEqual({ code: 1, body: { success: false, error: `connect ECONNREFUSED` } })
})
