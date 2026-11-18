/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { ENGINE_TIME_ZONE } from "@server/engine-mirror/compare.ts"
import { mirrorEngine } from "@server/engine-mirror/mirror.ts"
import { OLD_ENGINE_TABLES } from "@server/engine-mirror/tables.ts"
import {
  createOldEngine,
  insertRow,
  insertSample,
  SAMPLE_ROWS,
  VIEW_ROWS,
} from "@server/engine-mirror/testing/old-engine.ts"
import { ghCli } from "@server/engine-queue/github.ts"
import {
  anotherRunWorks,
  DecisionKind,
  oldQueueHolds,
  RELEASING,
  WATCHING,
} from "@server/engine-queue/queue.ts"
import { projectFull } from "@server/engine-queue/room.ts"
import { compareDay, dayEnd, dayStart } from "@server/engine-queue/shadow-report.ts"
import { readReportInputs } from "@server/engine-queue/shadow-report-cli.ts"
import { fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { conditions, signals } from "@server/engine-queue/testing/inputs.ts"
import { issue } from "@server/engine-queue/testing/sample.ts"
import { insertDecisions } from "@server/engine-queue/store.ts"
import { tick } from "@server/engine-queue/tick.ts"
import { Cause, classifyQueue } from "@server/engine-parity/classify.ts"
import { main, readViews } from "@server/engine-parity/cli.ts"
import type { ParityReport } from "@server/engine-parity/parity.ts"
import { pushesSection } from "@server/engine-parity/pushes.ts"
import { readLoadHolds } from "@server/engine-parity/read-holds.ts"
import { readPushes } from "@server/engine-parity/read-pushes.ts"
import { readRedMain } from "@server/engine-parity/read-red-main.ts"
import { readReleases } from "@server/engine-parity/read-releases.ts"
import { readReport } from "@server/engine-parity/read-report.ts"
import { HOLD_LAG_MS, LOOKBACK_MS, redMainSection } from "@server/engine-parity/red-main.ts"
import { reportSection } from "@server/engine-parity/report.ts"
import { GOOD_PER_DAY } from "@server/engine-pushes/push.ts"
import { DIGEST_TITLE } from "@server/engine-report/cli.ts"
import {
  at,
  DAY,
  pick,
  SHADOW_MIGRATIONS,
  tickAt,
  withEngineSchema,
} from "./engine-shadow-fixtures.ts"

/**
 * The parity report (docs/engine-parity.md) read from a SQLite file of the old engine's shape and
 * a real Postgres holding the mirror's copy of it and the tick's decisions. Needs `DB_HOST`,
 * `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing
 * rather than skipping.
 */

const MIGRATIONS = [
  ...SHADOW_MIGRATIONS,
  `2026_12_16_0005_engine_transcripts.sql`,
  `2026_12_16_0019_engine_red_main.sql`,
  `2026_12_16_0022_engine_outcomes_causes.sql`,
  `2026_12_16_0023_tick_load_holds.sql`,
].sort()

/** What a real shadow tick writes to, beside what the report reads. */
const TICK_MIGRATIONS = [
  ...MIGRATIONS,
  `2026_12_16_0006_engine_runs.sql`,
  `2026_12_16_0020_gate_sweep.sql`,
  `2026_12_16_0031_queue_claims.sql`,
].sort()

/** One of the old engine's lead runs, as its SQLite file holds it. */
const oldRun = (issue: string, startedAt: Date) => ({
  ...SAMPLE_ROWS.runs[0],
  id: uuidV7(),
  issue,
  project: `financy`,
  started_at: startedAt.toISOString(),
})

Deno.test(`the report compares the views, the day's spend and the queue, each with a verdict`, async () => {
  await withEngineSchema(MIGRATIONS, async (sql) => {
    Deno.env.set(`TZ`, ENGINE_TIME_ZONE)
    const db = createOldEngine()
    insertSample(db)
    insertSample(db, VIEW_ROWS)
    insertRow(db, `runs`, oldRun(`spy4x/financy#1`, at(`05:03`)))
    insertRow(db, `runs`, oldRun(`spy4x/financy#2`, new Date(`2026-11-11T22:00:00.000Z`)))
    insertRow(db, `runs`, oldRun(`spy4x/financy#3`, at(`06:00`)))
    const mirrored = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)
    expect(mirrored.error).toBeUndefined()
    await tickAt(sql, `05:00`, [
      pick(`spy4x/financy#1`, {
        kind: DecisionKind.Skipped,
        reason: projectFull(`financy`, 1, 1),
        rank: 1,
      }),
      pick(`spy4x/financy#2`),
    ])
    await tickAt(sql, `08:00`, [
      pick(``, { kind: DecisionKind.Stopped, project: null, issue: null, reason: `paused` }),
    ])
    const deps = {
      now: () => new Date(`2026-11-13T01:00:00.000Z`),
      views: (day: string) => readViews(db, sql, day),
      shadow: (day: string) => readReportInputs(sql, day),
      holds: (day: string) => readLoadHolds(sql, day),
      releases: () => readReleases(sql),
      pushes: (day: string) => readPushes(sql, day),
      redMain: (day: string) => readRedMain(sql, day),
      report: (day: string) => readReport(db, sql, day),
    }

    const out = await main([`--day`, DAY], deps)
    expect(out.code).toBe(0)
    const report = (out.body as { output: ParityReport }).output
    expect([report.data.clean, report.costs.clean, report.queue.clean, report.clean])
      .toEqual([true, true, false, false])
    expect(report.data.views.every((view) => view.sqlite > 0)).toBe(true)
    expect(report.costs.lines).toEqual([
      {
        kind: `headless`,
        old: { sessions: 1, costUsd: 0.153333 },
        new: { sessions: 1, costUsd: 0.153333 },
        same: true,
      },
      {
        kind: `subagent`,
        old: { sessions: 1, costUsd: 0.050001 },
        new: { sessions: 1, costUsd: 0.050001 },
        same: true,
      },
    ])
    expect(report.queue.lines.map((line) => [line.issue, line.cause, line.explained])).toEqual([
      [`spy4x/financy#1`, Cause.SlotTakenFirst, true],
      [`spy4x/financy#3`, Cause.NoDecisionRow, false],
      [`spy4x/financy#2`, Cause.AlreadyRunning, true],
    ])

    // A row the mirror got wrong shows in the data, and the command still writes the report.
    await sql`UPDATE engine_tool_calls SET duration_ms = 61700 WHERE id = 'toolu_01ciwait'`
    const differs = await main([`--day`, DAY, `--markdown`], deps)
    expect(differs.code).toBe(0)
    expect(differs.markdown).toContain(`## Data: differs`)
    expect(differs.markdown).toContain(`### Unexplained (1)`)
    db.close()
  })
})

Deno.test(`an old start the new engine skipped as watching is explained; another skip is not`, async () => {
  await withEngineSchema(MIGRATIONS, async (sql) => {
    Deno.env.set(`TZ`, ENGINE_TIME_ZONE)
    const db = createOldEngine()
    insertRow(db, `runs`, oldRun(`spy4x/financy#1`, at(`05:03`)))
    insertRow(db, `runs`, oldRun(`spy4x/financy#2`, at(`05:03`)))
    insertRow(db, `runs`, oldRun(`spy4x/financy#3`, at(`05:03`)))
    const mirrored = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)
    expect(mirrored.error).toBeUndefined()
    const skip = (reason: string) => ({ kind: DecisionKind.Skipped, reason, rank: 1 })
    await tickAt(sql, `05:00`, [
      pick(`spy4x/financy#1`, skip(WATCHING)),
      pick(`spy4x/financy#2`, skip(oldQueueHolds(`waiting`))),
      pick(`spy4x/financy#3`, skip(oldQueueHolds(`blocked`))),
    ])
    await tickAt(sql, `08:00`, [
      pick(``, { kind: DecisionKind.Stopped, project: null, issue: null, reason: `paused` }),
    ])
    const out = await main([`--day`, DAY], {
      now: () => new Date(`2026-11-13T01:00:00.000Z`),
      views: (day: string) => readViews(db, sql, day),
      shadow: (day: string) => readReportInputs(sql, day),
      holds: (day: string) => readLoadHolds(sql, day),
      releases: () => readReleases(sql),
      pushes: (day: string) => readPushes(sql, day),
      redMain: (day: string) => readRedMain(sql, day),
      report: (day: string) => readReport(db, sql, day),
    })
    const { queue } = (out.body as { output: ParityReport }).output
    expect(queue.lines.map((line) => [line.issue, line.cause, line.explained])).toEqual([
      [`spy4x/financy#1`, Cause.WokenFirst, true],
      [`spy4x/financy#2`, Cause.WokenFirst, true],
      [`spy4x/financy#3`, Cause.OtherDecision, false],
    ])
    db.close()
  })
})

const PARKED_ISSUE = `spy4x/financy#1`
const PIPELINE = `https://ci.antonshubin.com/repos/7/pipeline/41`

/** What the fake GitHub and the mirror show the shadow tick at one pass. */
interface ParkedPass {
  time: string
  /** Whether the blocked-by link on {@link PARKED_ISSUE} still names an open issue. */
  blocked: boolean
  pipeline?: string
  /** The issue changed on GitHub just before this pass, which queues the parked item again. */
  changed?: boolean
  /** The CPU pressure this pass reads, in percent; none by default. */
  pressure?: number
}

/** Runs real shadow ticks over an item blocked through a blocked-by link, then an old start. */
async function parkedLine(
  sql: postgres.Sql,
  oldStart: string,
  passes: ParkedPass[],
  oldRow?: (time: string) => unknown,
) {
  await sql`INSERT INTO engine_projects (name, repo, added_at, position)
    VALUES ('financy', 'spy4x/financy', ${at(`04:00`)}, 0)`
  await sql`INSERT INTO engine_project_limits (project, max_leads, updated_at)
    VALUES ('financy', 2, ${at(`04:00`)})`
  await sql`INSERT INTO gate_sweep (swept_at) VALUES (${at(`12:00`)})`
  await sql`INSERT INTO engine_meta (key, value) VALUES (${`planner_input:spy4x/financy`},
    ${JSON.stringify({ at: at(`05:00`).toISOString(), refs: [PARKED_ISSUE] })})`
  const fake = fakeGh()
  const listed = issue(1, [`p1-critical`])
  fake.issues.set(`spy4x/financy`, [listed])
  for (const repo of [`spy4x/dotfiles`, `spy4x/ringmaster`]) fake.issues.set(repo, [])
  fake.views.set(PARKED_ISSUE, fake.view(listed, `spy4x/financy`))
  for (const pass of passes) {
    if (pass.changed) {
      fake.issues.set(`spy4x/financy`, [{ ...listed, updatedAt: at(pass.time).toISOString() }])
    }
    fake.blockedBy.set(
      PARKED_ISSUE,
      pass.blocked
        ? [{ number: 4, state: `open`, repository_url: `https://api.github.com/repos/spy4x/seed` }]
        : [],
    )
    // Someone else's issue, so the tick does not queue the blocker first.
    const blocker = { ...issue(4), author: { login: `someone-else` } }
    fake.views.set(`spy4x/seed#4`, {
      ...fake.view(blocker, `spy4x/seed`),
      state: pass.blocked ? `OPEN` : `CLOSED`,
    })
    if (pass.time >= oldStart) await oldLeadRun(sql, oldStart)
    await oldRow?.(pass.time)
    await tick({
      sql,
      github: ghCli(fake.exec),
      now: () => at(pass.time),
      signals: signals(pass.pressure),
      conditions: conditions({ pipelineStatus: () => Promise.resolve(pass.pipeline ?? null) }),
    })
  }
  if (passes.every((pass) => pass.time < oldStart)) await oldLeadRun(sql, oldStart)
  const inputs = await readReportInputs(sql, DAY)
  return classifyQueue(compareDay(inputs), inputs.decisions, await readLoadHolds(sql, DAY), [])
    .map((line) => [line.issue, line.cause, line.explained])
}

/** The old engine's lead run on {@link PARKED_ISSUE}, once. */
const oldLeadRun = (sql: postgres.Sql, time: string) =>
  sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
      budget_micros, max_turns, allow, started_at, status, project)
    SELECT ${uuidV7()}, 'tick', 3, 'opus', 'medium', '/home/me/sync/code', ${PARKED_ISSUE}, 600,
      1000000, 10, '[]', ${at(time)}, 'running', 'financy'
    WHERE NOT EXISTS (SELECT 1 FROM engine_runs WHERE issue = ${PARKED_ISSUE})`

/** The old queue's row on {@link PARKED_ISSUE}: waiting, with a pipeline watch. */
const watchedRow = (sql: postgres.Sql) =>
  sql`INSERT INTO engine_queue (issue, title, source, rank, status, planned_at, updated_at, watches)
    VALUES (${PARKED_ISSUE}, 't', 'p1', 1, 'waiting', ${at(`04:00`)}, ${at(`04:00`)},
      ${sql.json([{ pipeline: PIPELINE, after: `publish` }])})
    ON CONFLICT (issue) DO NOTHING`

Deno.test(`an old start after a blocker closed on an item waiting in the new queue is explained`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    const lines = await parkedLine(sql, `05:12`, [
      { time: `05:00`, blocked: true },
      { time: `05:10`, blocked: true },
      { time: `05:20`, blocked: false },
    ])
    expect(lines).toEqual([[PARKED_ISSUE, Cause.WokenFirst, true]])
  })
})

Deno.test(`an old start after a watch passed on an item waiting in the new queue is explained`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    const lines = await parkedLine(sql, `05:12`, [
      { time: `05:00`, blocked: true, pipeline: `running` },
      { time: `05:10`, blocked: true, pipeline: `running` },
      { time: `05:20`, blocked: true, pipeline: `success` },
    ], () => watchedRow(sql))
    expect(lines).toEqual([[PARKED_ISSUE, Cause.WokenFirst, true]])
  })
})

Deno.test(`a watch the old engine already cleared, with its blocker still open, is explained`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    const lines = await parkedLine(
      sql,
      `05:12`,
      [
        { time: `05:00`, blocked: true, pipeline: `running` },
        { time: `05:10`, blocked: true, pipeline: `running` },
        { time: `05:20`, blocked: true, pipeline: `success` },
      ],
      (time) =>
        time < `05:12`
          ? watchedRow(sql)
          : sql`UPDATE engine_queue SET status = 'running', watches = NULL`,
    )
    expect(lines).toEqual([[PARKED_ISSUE, Cause.WokenFirst, true]])
  })
})

Deno.test(`an old start of an item the next pass still holds waiting stays unexplained`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    const lines = await parkedLine(sql, `05:12`, [
      { time: `05:00`, blocked: true },
      { time: `05:10`, blocked: true },
      { time: `05:20`, blocked: true },
    ])
    expect(lines).toEqual([[PARKED_ISSUE, Cause.OtherDecision, false]])
  })
})

Deno.test(`an old start at the last pass of an item waiting in the new queue is explained`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    const lines = await parkedLine(sql, `05:10`, [
      { time: `05:00`, blocked: true },
      { time: `05:10`, blocked: true },
    ])
    expect(lines).toEqual([[PARKED_ISSUE, Cause.WokenFirst, true]])
  })
})

/** A project limit of 1 until `freeAt`, so the old start's own run fills the project's slot. */
const oneSlotUntil = (sql: postgres.Sql, freeAt: string) => (time: string) =>
  sql`UPDATE engine_project_limits SET max_leads = ${time < freeAt ? 1 : 2}`

/** The reasons of the rows real ticks wrote on {@link PARKED_ISSUE} after an old start at 05:12. */
const reasonsAfterStart = async (sql: postgres.Sql) =>
  (await sql<{ reason: string }[]>`SELECT reason FROM tick_decisions
    WHERE issue = ${PARKED_ISSUE} AND at > ${at(`05:12`)} ORDER BY at`).map((row) => row.reason)

/** The passes before an old start at 05:12, then one that queues the parked item again. */
const requeuedAt0520 = (over: Partial<ParkedPass> = {}): ParkedPass[] => [
  { time: `05:00`, blocked: true },
  { time: `05:10`, blocked: true },
  { time: `05:20`, blocked: true, changed: true, ...over },
]

Deno.test(`a slot skip says nothing about blockers: the waiting row after it decides`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    const lines = await parkedLine(
      sql,
      `05:12`,
      [...requeuedAt0520(), { time: `05:30`, blocked: true }],
      oneSlotUntil(sql, `05:30`),
    )
    expect(await reasonsAfterStart(sql)).toEqual([
      projectFull(`financy`, 1, 1),
      `blocked by spy4x/seed#4`,
    ])
    expect(lines).toEqual([[PARKED_ISSUE, Cause.OtherDecision, false]])
  })
})

Deno.test(`a load hold says nothing about blockers: the waiting row after it decides`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    const lines = await parkedLine(sql, `05:12`, [
      ...requeuedAt0520({ pressure: 50 }),
      { time: `05:30`, blocked: true },
    ])
    expect(await reasonsAfterStart(sql)).toEqual([
      `held: user CPU pressure 50% over 40%`,
      `blocked by spy4x/seed#4`,
    ])
    expect(lines).toEqual([[PARKED_ISSUE, Cause.OtherDecision, false]])
  })
})

Deno.test(`a slot skip with no later row leaves the old start unexplained`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    const lines = await parkedLine(sql, `05:12`, requeuedAt0520(), oneSlotUntil(sql, `05:30`))
    expect(await reasonsAfterStart(sql)).toEqual([projectFull(`financy`, 1, 1)])
    expect(lines).toEqual([[PARKED_ISSUE, Cause.OtherDecision, false]])
  })
})

Deno.test(`a closed blocker with a free slot after a slot skip stays explained`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    const lines = await parkedLine(
      sql,
      `05:12`,
      [...requeuedAt0520(), { time: `05:30`, blocked: false }],
      oneSlotUntil(sql, `05:30`),
    )
    expect(await reasonsAfterStart(sql)).toEqual([
      projectFull(`financy`, 1, 1),
      anotherRunWorks(PARKED_ISSUE),
    ])
    expect(lines).toEqual([[PARKED_ISSUE, Cause.WokenFirst, true]])
  })
})

Deno.test(`the pushes section reads the mirrored pushes, runs, over-$100 events and asks`, async () => {
  await withEngineSchema(MIGRATIONS, async (sql) => {
    const db = createOldEngine()
    const runId = uuidV7()
    insertRow(db, `runs`, {
      ...oldRun(`spy4x/financy#9`, at(`09:00`)),
      id: runId,
      name: `retro`,
      ended_at: at(`10:00`).toISOString(),
      status: `done`,
      result: JSON.stringify({ alert: `CI is red`, good_news: `Merged #9` }),
    })
    insertRow(db, `events`, {
      run_id: runId,
      at: new Date(`2026-11-11T23:55:00.000Z`).toISOString(),
      kind: `over100`,
      detail: `$101.00 (estimate)`,
    })
    insertRow(db, `asks`, {
      ...SAMPLE_ROWS.asks[0],
      id: uuidV7(),
      run_id: runId,
      question: `Ship it?`,
      created_at: at(`11:00`).toISOString(),
    })
    const push = (time: string, kind: string, title: string, run: string | null) =>
      insertRow(db, `pushes`, {
        id: uuidV7(),
        at: at(time).toISOString(),
        kind,
        title,
        run_id: run,
      })
    push(`00:02`, `urgent`, `retro: over $100`, runId)
    push(`02:00`, `digest`, DIGEST_TITLE, null)
    push(`10:00`, `urgent`, `retro: alert`, runId)
    push(`10:00`, `good`, `retro: good news`, runId)
    push(`10:05`, `good`, `Milestone done: Launch`, runId)
    const mirrored = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)
    expect(mirrored.error).toBeUndefined()

    const section = pushesSection(await readPushes(sql, DAY))
    expect([section.matched, section.clean]).toEqual([3, false])
    expect(section.lines.map((line) => [line.only, line.title, line.explained])).toEqual([
      [`old`, `retro: over $100`, true],
      [`old`, `Milestone done: Launch`, false],
      [`new`, `seed: decision needed`, false],
    ])
    db.close()
  })
})

const FINANCY = `spy4x/financy`
const RED_WHY = `main of ${FINANCY} is red (pipeline 7)`
const holdRow = (pr: string) =>
  pick(`${FINANCY}#1`, {
    kind: DecisionKind.WouldHoldMerge,
    reason: `held merge of ${pr}: ${RED_WHY}`,
    rank: null,
  })
const releaseRow = pick(``, {
  kind: DecisionKind.WouldRelease,
  reason: `would release merges: main of ${FINANCY} is green`,
  issue: null,
  rank: null,
})

/** Records `decisions` as one tick at `when`, which may lie outside the fixtures' day. */
const decidedAt = (sql: postgres.Sql, when: Date, ...decisions: Parameters<typeof pick>[1][]) =>
  sql.begin((tx) =>
    insertDecisions(tx, uuidV7(), decisions.map((row) => pick(`${FINANCY}#1`, row)), when)
  )

/** Mirrors the PR `n` of financy, merged at `mergedAt` when it is given. */
const prStat = (sql: postgres.Sql, n: number, mergedAt: Date | null) =>
  sql`INSERT INTO engine_pr_stats (url, repo, number, state, merged_at, checked_at)
    VALUES (${`https://github.com/${FINANCY}/pull/${n}`}, ${FINANCY}, ${n},
      ${mergedAt ? `MERGED` : `OPEN`}, ${mergedAt}, ${at(`23:00`)})`

Deno.test(`a day with no holds reads as empty and its red-main section is clean`, async () => {
  await withEngineSchema(MIGRATIONS, async (sql) => {
    const inputs = await readRedMain(sql, DAY)
    expect(inputs).toEqual({ day: DAY, held: [], releases: [], merges: [] })
    expect(redMainSection(inputs).clean).toBe(true)
  })
})

Deno.test(`the red-main read keeps holds and releases from a day before to the lag after`, async () => {
  await withEngineSchema(MIGRATIONS, async (sql) => {
    const first = new Date(dayStart(DAY).getTime() - LOOKBACK_MS)
    const end = new Date(dayEnd(DAY).getTime() + HOLD_LAG_MS)
    const edges = [
      new Date(first.getTime() - 1),
      first,
      new Date(end.getTime() - 1),
      end,
    ]
    for (const when of edges) await decidedAt(sql, when, holdRow(`${FINANCY}#5`), releaseRow)
    const inputs = await readRedMain(sql, DAY)
    expect(inputs.held).toEqual([{ pr: `${FINANCY}#5`, holds: [edges[1], edges[2]] }])
    expect(inputs.releases).toEqual([
      { at: edges[1], repo: FINANCY },
      { at: edges[2], repo: FINANCY },
    ])
  })
})

Deno.test(`a malformed PR in a hold reason is skipped and the report still reads`, async () => {
  await withEngineSchema(MIGRATIONS, async (sql) => {
    await tickAt(sql, `05:00`, [
      holdRow(`${FINANCY}#oops`),
      holdRow(`${FINANCY}#5' OR 1=1 --`),
      holdRow(`${FINANCY}#5`),
    ])
    await prStat(sql, 5, at(`05:03`))
    const inputs = await readRedMain(sql, DAY)
    expect(inputs.held.map((row) => row.pr)).toEqual([`${FINANCY}#5`])
    expect(redMainSection(inputs).held).toBe(1)
  })
})

Deno.test(`a held PR with no merge time, or no row in the mirror, counts as not merged`, async () => {
  await withEngineSchema(MIGRATIONS, async (sql) => {
    await tickAt(sql, `05:00`, [holdRow(`${FINANCY}#5`), holdRow(`${FINANCY}#6`)])
    await prStat(sql, 5, null)
    const inputs = await readRedMain(sql, DAY)
    expect(inputs.merges).toEqual([])
    expect(redMainSection(inputs).lines).toEqual([])
  })
})

Deno.test(`real rows: a merge on the red main is unexplained, one after the release agrees`, async () => {
  await withEngineSchema(MIGRATIONS, async (sql) => {
    // PR 5 merges on a red main: its hold rows stop right before the merge, as they do live.
    await tickAt(sql, `05:00`, [holdRow(`${FINANCY}#5`), holdRow(`${FINANCY}#6`)])
    await tickAt(sql, `05:10`, [holdRow(`${FINANCY}#5`), holdRow(`${FINANCY}#6`)])
    await prStat(sql, 5, at(`05:12`))
    await tickAt(sql, `05:20`, [holdRow(`${FINANCY}#6`)])
    await tickAt(sql, `06:00`, [releaseRow])
    await prStat(sql, 6, at(`06:30`))
    const section = redMainSection(await readRedMain(sql, DAY))
    expect([section.clean, section.held, section.agreed, section.unexplained])
      .toEqual([false, 2, 1, 1])
    expect(section.lines).toEqual([{
      pr: `${FINANCY}#5`,
      mergedAt: at(`05:12`).toISOString(),
      firstHold: at(`05:00`).toISOString(),
      lastHold: at(`05:10`).toISOString(),
      explained: false,
      cause: `merged while the new engine held it`,
    }])
  })
})

Deno.test(`the pushes read the tick's alert rows and skip one that names no repository`, async () => {
  await withEngineSchema(MIGRATIONS, async (sql) => {
    const alert = (reason: string) =>
      pick(``, { kind: DecisionKind.WouldAlert, reason, issue: null })
    await tickAt(sql, `05:00`, [alert(`would alert: ${RED_WHY}`), alert(`would alert: garbled`)])
    const inputs = await readPushes(sql, DAY)
    expect(inputs.alerts).toEqual([{ at: at(`05:00`), repo: FINANCY }])
  })
})

Deno.test(`the load holds are both tables' rows of the day, the old ones 5 minutes past each edge`, async () => {
  await withEngineSchema(MIGRATIONS, async (sql) => {
    const newHold = (tickId: string, holdAt: string) =>
      sql`INSERT INTO tick_load_holds (tick_id, at, signal, value, lim)
          VALUES (${tickId}, ${holdAt}, 'cpu-pressure', 50, 40)`
    const held = uuidV7()
    const midnight = uuidV7()
    await newHold(held, at(`05:00`).toISOString())
    await newHold(midnight, `${DAY}T00:00:00.000Z`)
    await newHold(uuidV7(), `2026-11-11T23:59:59.999Z`)
    await newHold(uuidV7(), `2026-11-13T00:00:00.000Z`)

    let rowid = 0
    const oldHold = (holdAt: string, signal: string, letThrough: string[] | null) =>
      sql`INSERT INTO engine_load_holds (source_rowid, at, signal, value, lim, let_through)
          VALUES (${++rowid}, ${holdAt}, ${signal}, 9, 8,
            ${letThrough === null ? null : sql.json(letThrough)})`
    await oldHold(`2026-11-11T23:54:59.999Z`, `load`, [`spy4x/seed#1`])
    await oldHold(`2026-11-11T23:55:00.000Z`, `load`, null)
    await oldHold(at(`05:00`).toISOString(), `cpu-pressure`, [`spy4x/seed#2`, `continue abc`])
    await oldHold(`2026-11-13T00:04:59.999Z`, `ci-pending`, [])
    await oldHold(`2026-11-13T00:05:00.000Z`, `ci-pending`, [`spy4x/seed#3`])

    const holds = await readLoadHolds(sql, DAY)
    expect([...holds.newTicks].sort()).toEqual([held, midnight].sort())
    expect(holds.old).toEqual([
      { at: new Date(`2026-11-11T23:55:00.000Z`), letThrough: [] },
      { at: at(`05:00`), letThrough: [`spy4x/seed#2`, `continue abc`] },
      { at: new Date(`2026-11-13T00:04:59.999Z`), letThrough: [] },
    ])

    // A `let_through` that is no list of labels stops the report: the command answers 1.
    await sql`UPDATE engine_load_holds SET let_through = '{"issue": 1}'::jsonb WHERE signal = 'load'`
    await expect(readLoadHolds(sql, DAY)).rejects.toThrow(`engine_load_holds rows are unreadable`)
  })
})

Deno.test(`real ticks around a hold leave an old-queue waiting issue unexplained and a slot skip explained`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    const FINANCY = `spy4x/financy`
    const [waiting, slotOnly] = [`${FINANCY}#1`, `${FINANCY}#2`]
    const WHY = `user CPU pressure 50% over 40%`
    const oldLead = (ref: string, startedAt: Date) =>
      sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
          budget_micros, max_turns, allow, started_at, status, project)
        VALUES (${uuidV7()}, 'tick', 3, 'opus', 'medium', '/home/me/sync/code', ${ref}, 600,
          1000000, 10, '[]', ${startedAt}, 'running', 'financy')`
    await sql`INSERT INTO engine_projects (name, repo, added_at, position)
      VALUES ('financy', ${FINANCY}, ${at(`04:00`)}, 0)`
    await sql`INSERT INTO engine_project_limits (project, max_leads, updated_at)
      VALUES ('financy', 1, ${at(`04:00`)})`
    // Planned and swept just now, so these passes decide neither a planning run nor a gate sweep.
    const plan = { at: at(`05:00`).toISOString(), refs: [waiting, slotOnly] }
    await sql`INSERT INTO engine_meta (key, value)
      VALUES (${`planner_input:${FINANCY}`}, ${JSON.stringify(plan)})`
    await sql`INSERT INTO gate_sweep (swept_at) VALUES (${at(`05:00`)})`
    await sql`INSERT INTO engine_queue (issue, title, source, rank, status, planned_at, updated_at,
        waits_on, merge_after, merge_stopped)
      VALUES (${waiting}, 't', 'p1', 1, 'waiting', ${at(`04:00`)}, ${at(`04:00`)},
        ${sql.json([`spy4x/seed#4`])}, false, false)`
    // The project's one lead slot is taken, so the unheld passes skip the second issue for it.
    await oldLead(`${FINANCY}#3`, at(`04:55`))

    const open = [issue(1, [`p1-critical`]), issue(2, [`p1-critical`])]
    const fake = fakeGh()
    fake.issues.set(FINANCY, open)
    for (const repo of [`spy4x/dotfiles`, `spy4x/ringmaster`]) fake.issues.set(repo, [])
    for (const each of open) fake.views.set(`${FINANCY}#${each.number}`, fake.view(each, FINANCY))
    fake.views.set(`spy4x/seed#4`, fake.view(issue(4)))
    const pass = (time: string, pressure: number) =>
      tick({
        sql,
        github: ghCli(fake.exec),
        now: () => at(time),
        signals: signals(pressure, 0),
        conditions: conditions(),
      })

    await pass(`05:00`, 0)
    await pass(`05:04`, 50)
    await oldLead(waiting, at(`05:06`))
    await oldLead(slotOnly, at(`05:06`))
    await pass(`05:08`, 0)

    const inputs = await readReportInputs(sql, DAY)
    const reasons = (ref: string) =>
      inputs.decisions.filter((row) => row.issue === ref).map((row) => row.reason)
    expect(reasons(waiting)).toEqual([
      oldQueueHolds(`waiting`),
      `held: ${WHY}`,
      oldQueueHolds(`waiting`),
    ])
    expect(reasons(slotOnly).slice(0, 2)).toEqual([projectFull(`financy`, 1, 1), `held: ${WHY}`])

    const lines = classifyQueue(
      compareDay(inputs),
      inputs.decisions,
      await readLoadHolds(sql, DAY),
      [],
    )
    expect(lines.map((line) => [line.issue, line.cause, line.explained])).toEqual([
      [waiting, Cause.OtherDecision, false],
      [slotOnly, Cause.NewEngineHeld, true],
    ])
  })
})

/** Every engine migration the daily report's reader needs, beside the shadow's. */
const REPORT_MIGRATIONS = [
  ...MIGRATIONS,
  `2026_12_16_0006_engine_runs.sql`,
  `2026_12_16_0009_engine_pushes.sql`,
  `2026_12_16_0011_engine_waiting.sql`,
  `2026_12_16_0012_digest_push_kind.sql`,
  `2026_12_16_0013_engine_lessons.sql`,
  `2026_12_16_0018_daily_budget.sql`,
].sort()

/** The old engine's `digests` table, which the shared old schema does not hold. */
const DIGESTS_DDL = `CREATE TABLE digests (id TEXT PRIMARY KEY, at TEXT NOT NULL,
  since TEXT NOT NULL, text TEXT NOT NULL, data TEXT, summary TEXT) STRICT`

Deno.test(`the report section reads the old daily report from SQLite and compares it with the mirror's`, async () => {
  await withEngineSchema(REPORT_MIGRATIONS, async (sql) => {
    const db = createOldEngine()
    expect(await readReport(db, sql, DAY)).toEqual({ day: DAY, table: false, digests: [] })
    db.exec(DIGESTS_DDL)
    insertRow(db, `runs`, {
      ...oldRun(`spy4x/financy#5`, new Date(`2026-11-11T10:00:00.000Z`)),
      name: `lead`,
      status: `done`,
      ended_at: `2026-11-11T11:00:00.000Z`,
      cost_micros: 1_000_000,
      result: null,
    })
    const waiting = (issue: string, reason: string, updatedAt: string) =>
      insertRow(db, `queue`, {
        ...SAMPLE_ROWS.queue[0],
        issue,
        reason,
        run_id: null,
        waits_on: `[]`,
        updated_at: updatedAt,
      })
    waiting(`spy4x/financy#7`, `Waits for review`, at(`01:00`).toISOString())
    // Updated after the old report: it was waiting then, and is read as it is now.
    waiting(`spy4x/financy#8`, `Needs a decision`, at(`03:00`).toISOString())
    insertRow(db, `meta`, { key: `daily_budget_usd`, value: `200` })
    const old = [
      `Since 2026-11-11 02:00 UTC`,
      `Outcomes: 1 done, 0 handed to merge, 0 parked with work left, 0 waiting, 0 blocked`,
      `Follow-up runs: merge 1 ($1.00)`,
      ``,
      `Achievements`,
      `- none`,
      ``,
      `Spend: $0.50 today of $200, $1.00 in the window, at API prices.`,
      `Merged issues per $100, this window: – (0 merged for $1.00)`,
      ``,
      `Waiting`,
      `- spy4x/financy#7: "Waits for review"`,
      `- spy4x/financy#8: "Needs a decision"`,
      ``,
      `Obstacles`,
      `- spy4x/seed#1 "slow CI"`,
      ``,
      `The loop is running.`,
      ``,
      `Runs`,
      `- lead (done) spy4x/financy#5 $1.00`,
    ].join(`\n`)
    const digest = (id: string, time: string) =>
      insertRow(db, `digests`, {
        id,
        at: time,
        since: `2026-11-11T02:00:00.000Z`,
        text: old,
        data: null,
        summary: null,
      })
    digest(uuidV7(), at(`02:00`).toISOString())
    // Another day's report is not read.
    digest(uuidV7(), `2026-11-13T02:00:00.000Z`)
    const mirrored = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)
    expect(mirrored.error).toBeUndefined()

    const inputs = await readReport(db, sql, DAY)
    expect(inputs.digests.map((d) => [d.at, d.since, d.changed])).toEqual([
      [at(`02:00`), new Date(`2026-11-11T02:00:00.000Z`), [`spy4x/financy#8`]],
    ])
    const section = reportSection(inputs)
    expect([section.clean, section.explained, section.unexplained]).toEqual([true, 4, 0])
    expect(section.digests[0].lines.map((line) => [line.only, line.text, line.explained]))
      .toEqual([
        [`new`, `Spend: $0.00 today of $200, $1.00 in the window, at API prices.`, true],
        [`old`, `Spend: $0.50 today of $200, $1.00 in the window, at API prices.`, true],
        [`old`, `- spy4x/financy#8: "Needs a decision"`, true],
        [`old`, `- spy4x/seed#1 "slow CI"`, true],
      ])

    // A row whose time is no date stops the report: the command answers 1.
    digest(uuidV7(), `${DAY}Tlate`)
    await expect(readReport(db, sql, DAY)).rejects.toThrow(`digests rows are unreadable`)
    db.close()
  })
})

Deno.test(`good news is capped from the engine day's start, before the report's UTC day`, async () => {
  await withEngineSchema(MIGRATIONS, async (sql) => {
    const db = createOldEngine()
    // 2026-11-11 17:00Z starts the engine day (Asia/Ho_Chi_Minh) that holds the report's day.
    const evening = (hour: number) => new Date(`2026-11-11T${hour}:00:00.000Z`)
    const run = (name: string, endedAt: Date) => {
      const id = uuidV7()
      insertRow(db, `runs`, {
        ...oldRun(`spy4x/financy#9`, new Date(endedAt.getTime() - 3_600_000)),
        id,
        name,
        ended_at: endedAt.toISOString(),
        status: `done`,
        result: JSON.stringify({ good_news: `Merged` }),
      })
      return id
    }
    const push = (pushAt: Date, title: string, runId: string | null) =>
      insertRow(db, `pushes`, {
        id: uuidV7(),
        at: pushAt.toISOString(),
        kind: `good`,
        title,
        run_id: runId,
      })
    // The evening before: two runs' good news and one manual push fill the old cap of three.
    expect(GOOD_PER_DAY).toBe(3)
    push(evening(18), `early1: good news`, run(`early1`, evening(18)))
    push(evening(19), `early2: good news`, run(`early2`, evening(19)))
    push(evening(20), `Decided: ship`, null)
    run(`late1`, at(`10:00`))
    run(`late2`, at(`11:00`))
    const mirrored = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)
    expect(mirrored.error).toBeUndefined()

    // The new engine's third good news is late1's, explained by the old cap; late2's is capped.
    const section = pushesSection(await readPushes(sql, DAY))
    expect(section.kinds.find((kind) => kind.kind === `good`)).toEqual({
      kind: `good`,
      old: 0,
      new: 1,
    })
    expect(
      section.lines.filter((line) => line.kind === `good`).map((line) => [
        line.only,
        line.title,
        line.explained,
      ]),
    ).toEqual([[`new`, `late1: good news`, true]])
    db.close()
  })
})

const RELEASED = `spy4x/financy#70`

/** One of the old engine's releases of {@link RELEASED}, as its SQLite file holds it. */
const oldRelease = (id: number, stage: string, updatedAt: Date, createdAt = at(`04:00`)) => ({
  ...SAMPLE_ROWS.releases[0],
  id,
  source: `source-${id}`,
  repo: `spy4x/financy`,
  issue: RELEASED,
  stage,
  created_at: createdAt.toISOString(),
  updated_at: updatedAt.toISOString(),
})

/** The queue line of an old start at 05:03, after a pass at 05:00 skipped it for `release`. */
async function startAfterRelease(sql: postgres.Sql, release: ReturnType<typeof oldRelease>) {
  Deno.env.set(`TZ`, ENGINE_TIME_ZONE)
  const db = createOldEngine()
  insertRow(db, `runs`, oldRun(RELEASED, at(`05:03`)))
  insertRow(db, `releases`, release)
  const mirrored = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)
  expect(mirrored.error).toBeUndefined()
  await tickAt(sql, `05:00`, [pick(RELEASED, { kind: DecisionKind.Skipped, reason: RELEASING })])
  await tickAt(sql, `08:00`, [
    pick(``, { kind: DecisionKind.Stopped, project: null, issue: null, reason: `paused` }),
  ])
  const out = await main([`--day`, DAY], {
    now: () => new Date(`2026-11-13T01:00:00.000Z`),
    views: (day: string) => readViews(db, sql, day),
    shadow: (day: string) => readReportInputs(sql, day),
    holds: (day: string) => readLoadHolds(sql, day),
    releases: () => readReleases(sql),
    pushes: (day: string) => readPushes(sql, day),
    redMain: (day: string) => readRedMain(sql, day),
    report: (day: string) => readReport(db, sql, day),
  })
  db.close()
  expect(out.code).toBe(0)
  return (out.body as { output: ParityReport }).output.queue.lines
    .map((line) => [line.issue, line.cause, line.explained])
}

Deno.test(`an old start right after its release is done is explained from the mirrored rows`, async () => {
  await withEngineSchema(MIGRATIONS, async (sql) => {
    expect(await startAfterRelease(sql, oldRelease(1, `done`, at(`05:02`)))).toEqual([
      [RELEASED, Cause.ReleaseEndedFirst, true],
    ])
  })
})

Deno.test(`an old start while its release is unfinished stays unexplained from the mirrored rows`, async () => {
  await withEngineSchema(MIGRATIONS, async (sql) => {
    expect(await startAfterRelease(sql, oldRelease(1, `publish`, at(`05:02`)))).toEqual([
      [RELEASED, Cause.OtherDecision, false],
    ])
  })
})

/** A mirrored release of {@link RELEASED} at `stage`, as the mirror's table holds it. */
const mirroredRelease = (sql: postgres.Sql, id: number, stage: string) =>
  sql`INSERT INTO engine_releases (id, source, repo, issue, level, recipe, stage, created_at,
      updated_at)
    VALUES (${id}, ${`source-${id}`}, 'spy4x/financy', ${RELEASED}, 'patch', ${sql.json({})},
      ${stage}, ${at(`04:00`)}, ${at(`04:00`)})`

/**
 * The line of {@link RELEASED}, closed at merge, after real shadow ticks at 04:50 and 05:00 saw its
 * releases at `seen` (unfinished unless a release names it) and its old queue row `done`. The mirror
 * copies the `ends` from the old engine's file only after them, and the old engine starts the issue
 * at 05:03. With `busy`, another queued issue waits for the lead slot.
 */
async function closedIssueStart(
  sql: postgres.Sql,
  ends: { id: number; stage: string; after?: string; seen?: string }[],
  busy = false,
) {
  await sql`INSERT INTO engine_projects (name, repo, added_at, position)
    VALUES ('financy', 'spy4x/financy', ${at(`04:00`)}, 0)`
  await sql`INSERT INTO engine_project_limits (project, max_leads, updated_at)
    VALUES ('financy', 1, ${at(`04:00`)})`
  await sql`INSERT INTO gate_sweep (swept_at) VALUES (${at(`12:00`)})`
  await sql`INSERT INTO engine_queue (issue, title, source, rank, status, planned_at, updated_at)
    VALUES (${RELEASED}, 't', 'p1', 1, 'done', ${at(`04:00`)}, ${at(`04:00`)})`
  for (const { id, seen } of ends) await mirroredRelease(sql, id, seen ?? `publish`)
  const waiting = issue(2, [`p1-critical`])
  const plan = { at: at(`05:00`).toISOString(), refs: busy ? [`spy4x/financy#2`] : [] }
  await sql`INSERT INTO engine_meta (key, value)
    VALUES (${`planner_input:spy4x/financy`}, ${JSON.stringify(plan)})`
  const fake = fakeGh()
  fake.issues.set(`spy4x/financy`, busy ? [waiting] : [])
  for (const repo of [`spy4x/dotfiles`, `spy4x/ringmaster`]) fake.issues.set(repo, [])
  fake.views.set(`spy4x/financy#2`, fake.view(waiting, `spy4x/financy`))
  const lead = (ref: string, time: string) =>
    sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
        budget_micros, max_turns, allow, started_at, status, project)
      VALUES (${uuidV7()}, 'tick', 3, 'opus', 'medium', '/home/me/sync/code', ${ref}, 600,
        1000000, 10, '[]', ${at(time)}, 'running', 'financy')`
  if (busy) await lead(`spy4x/financy#3`, `04:40`)
  for (const time of [`04:50`, `05:00`]) {
    await tick({
      sql,
      github: ghCli(fake.exec),
      now: () => at(time),
      signals: signals(),
      conditions: conditions(),
    })
  }
  const db = createOldEngine()
  for (const { id, stage, after } of ends) {
    insertRow(db, `releases`, { ...oldRelease(id, stage, at(`05:02`)), after: after ?? null })
  }
  const copied = await mirrorEngine(
    db,
    sql,
    OLD_ENGINE_TABLES.filter((spec) => spec.source === `releases`),
  )
  db.close()
  expect(copied.error).toBeUndefined()
  await lead(RELEASED, `05:03`)
  // The report's window ends at the day's last pass, so one must come after the start.
  await tickAt(sql, `08:00`, [
    pick(``, { kind: DecisionKind.Stopped, project: null, issue: null, reason: `paused` }),
  ])
  const inputs = await readReportInputs(sql, DAY)
  const latest = inputs.decisions.filter((row) => row.at.getTime() === at(`05:00`).getTime())
  expect(latest.filter((row) => row.issue === RELEASED)).toEqual([])
  expect(latest.filter((row) => row.issue === null).map((row) => row.reason)).toEqual([
    busy ? `1 queued item(s) skipped, none started` : `no queued item`,
  ])
  const lines = classifyQueue(
    compareDay(inputs),
    inputs.decisions,
    await readLoadHolds(sql, DAY),
    await readReleases(sql),
  )
  return lines.filter((line) => line.issue === RELEASED)
    .map((line) => [line.issue, line.cause, line.explained])
}

Deno.test(`a closed issue's start after a failed release is explained`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    expect(await closedIssueStart(sql, [{ id: 1, stage: `failed` }])).toEqual([
      [RELEASED, Cause.ReleaseEndedFirst, true],
    ])
  })
})

Deno.test(`a closed issue's start after a done release with after-steps is explained`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    expect(await closedIssueStart(sql, [{ id: 1, stage: `done`, after: `announce it` }])).toEqual([
      [RELEASED, Cause.ReleaseEndedFirst, true],
    ])
  })
})

Deno.test(`a closed issue's start after a done release with no after-steps stays unexplained`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    expect(await closedIssueStart(sql, [{ id: 1, stage: `done` }])).toEqual([
      [RELEASED, Cause.OtherDecision, false],
    ])
  })
})

Deno.test(`a closed issue's start after a done release with an empty after stays unexplained`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    expect(await closedIssueStart(sql, [{ id: 1, stage: `done`, after: `` }])).toEqual([
      [RELEASED, Cause.OtherDecision, false],
    ])
  })
})

Deno.test(`a closed issue's start after a release seen failed before the pass and resolved inside the window stays unexplained`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    const ends = [{ id: 1, stage: `resolved`, seen: `failed` }]
    expect(await closedIssueStart(sql, ends)).toEqual([
      [RELEASED, Cause.OtherDecision, false],
    ])
    expect((await readReleases(sql))[0].failedSeenAt).toEqual(at(`04:50`))
  })
})

Deno.test(`a closed issue's start after a failed release the latest pass already saw stays unexplained`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    const ends = [{ id: 1, stage: `failed`, seen: `failed` }]
    expect(await closedIssueStart(sql, ends)).toEqual([
      [RELEASED, Cause.OtherDecision, false],
    ])
    expect((await readReleases(sql))[0].failedSeenAt).toEqual(at(`04:50`))
  })
})

Deno.test(`a closed issue's start after a done release with after-steps the latest pass already saw stays unexplained`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    const ends = [{ id: 1, stage: `done`, after: `announce it`, seen: `done` }]
    expect(await closedIssueStart(sql, ends)).toEqual([
      [RELEASED, Cause.OtherDecision, false],
    ])
    expect((await readReleases(sql))[0].doneSeenAt).toEqual(at(`04:50`))
  })
})

Deno.test(`a closed issue's start is explained when the pass skipped another queued issue`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    expect(await closedIssueStart(sql, [{ id: 1, stage: `failed` }], true)).toEqual([
      [RELEASED, Cause.ReleaseEndedFirst, true],
    ])
  })
})

Deno.test(`a closed issue's start stays unexplained while any release of it is unfinished`, async () => {
  await withEngineSchema(TICK_MIGRATIONS, async (sql) => {
    const ends = [{ id: 1, stage: `failed` }, { id: 2, stage: `publish` }]
    expect(await closedIssueStart(sql, ends)).toEqual([
      [RELEASED, Cause.OtherDecision, false],
    ])
  })
})

Deno.test(`the releases read carry the first pass that saw each one failed or done`, async () => {
  await withEngineSchema(MIGRATIONS, async (sql) => {
    const db = createOldEngine()
    insertRow(db, `releases`, oldRelease(1, `resolved`, at(`06:00`)))
    insertRow(db, `releases`, {
      ...oldRelease(2, `done`, at(`05:02`)),
      issue: `spy4x/financy#71`,
      after: `announce it`,
    })
    insertRow(db, `releases`, {
      ...oldRelease(3, `failed`, at(`05:02`), at(`05:00`)),
      issue: `spy4x/financy#72`,
    })
    const mirrored = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)
    expect(mirrored.error).toBeUndefined()
    db.close()
    const step = (issue: string, reason: string) =>
      pick(issue, { kind: DecisionKind.WouldReleaseStep, reason, rank: null })
    const failed = `release of spy4x/financy reached failed`
    await tickAt(sql, `05:10`, [
      // Another repository's release of the issue, and another stage of this one.
      step(RELEASED, `release of spy4x/seed reached failed`),
      step(RELEASED, `release of spy4x/financy reached checks`),
    ])
    await tickAt(sql, `05:20`, [step(RELEASED, failed)])
    await tickAt(sql, `05:30`, [step(RELEASED, failed)])
    const done = `release of spy4x/financy reached done`
    await tickAt(sql, `05:25`, [step(`spy4x/financy#71`, done)])
    await tickAt(sql, `05:35`, [step(`spy4x/financy#71`, done)])
    // Before release 3 existed: this row is about an older release of its issue.
    await tickAt(sql, `04:30`, [step(`spy4x/financy#72`, failed)])

    expect(await readReleases(sql)).toEqual([
      {
        issue: RELEASED,
        stage: `resolved`,
        createdAt: at(`04:00`),
        updatedAt: at(`06:00`),
        failedSeenAt: at(`05:20`),
        doneSeenAt: null,
        hasAfterSteps: false,
      },
      {
        issue: `spy4x/financy#71`,
        stage: `done`,
        createdAt: at(`04:00`),
        updatedAt: at(`05:02`),
        failedSeenAt: null,
        doneSeenAt: at(`05:25`),
        hasAfterSteps: true,
      },
      {
        issue: `spy4x/financy#72`,
        stage: `failed`,
        createdAt: at(`05:00`),
        updatedAt: at(`05:02`),
        failedSeenAt: null,
        doneSeenAt: null,
        hasAfterSteps: false,
      },
    ])
  })
})

Deno.test(`an unreadable release row or a failed query throws`, async () => {
  await withEngineSchema(MIGRATIONS, async (sql) => {
    const db = createOldEngine()
    insertRow(db, `releases`, oldRelease(1, `done`, at(`05:02`)))
    const mirrored = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)
    expect(mirrored.error).toBeUndefined()
    db.close()
    await sql`ALTER TABLE engine_releases ALTER COLUMN updated_at TYPE text`
    await expect(readReleases(sql)).rejects.toThrow(`engine_releases rows are unreadable`)
    await sql`DROP TABLE engine_releases`
    await expect(readReleases(sql)).rejects.toThrow(`engine_releases`)
  })
})
