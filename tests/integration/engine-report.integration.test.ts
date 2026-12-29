import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { DecisionKind, readLinkVersions, saveBlockerStates } from "@server/engine-queue/+lib.ts"
import {
  cleanSummary,
  CLOSED_MARK,
  type Digest,
  digestText,
  factsJson,
  lastDigestAt,
  type Obstacle,
  readDigest,
  readGroupSections,
  readMissedRetros,
  readRedMains,
  reportCli as main,
  type ReportRun,
  storeDigest,
  SUMMARY_ITEMS_MAX,
  summaryInput,
} from "@server/engine-report/+lib.ts"
import {
  EARLY_MICROS,
  FULL,
  IDS,
  NOW,
  OLD_PRS,
  RUNS,
  SINCE,
} from "@server/engine-report/testing/facts.ts"
import { FULL_TEXT, QUIET_TEXT } from "@server/engine-report/testing/golden.ts"
import { RunEventKind, RunStatus } from "@server/engine-runs/+lib.ts"
import { accountInGroup, engineGroup, onAccount, otherGroup } from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The daily report (docs/engine-report.md) read from a real Postgres holding the mirror's tables:
 * the facts of `facts.ts` written as mirror rows give the old engine's text in `golden.ts`. Needs
 * `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they
 * are missing rather than skipping.
 */

const at = (iso: string) => new Date(`2026-11-${iso}:00.000Z`)

const { withSchema } = migratedSchema({ max: 2 })

Deno.test(`weekly idle hours count only observed intervals and keep concurrent waits separate`, async () => {
  await withSchema(async (sql) => {
    const report = async () => digestText({ ...await readDigest(sql, SINCE, NOW), obstacles: [] })
    expect(await report()).not.toContain(`Idle hours`)
    const edge = NOW.getTime() - 7 * 86_400_000
    const both = { "acme/api": `Main`, "acme/web": `Main` }
    const pass = (minutes: number, reason: string | null, waits: typeof both | null = null) =>
      sql`INSERT INTO tick_passes (tick_id, started_at, duration_ms, counts, idle_reason, merge_waits)
          VALUES (${uuidV7()}, ${new Date(edge + minutes * 60_000)}, 1, '{}', ${reason},
                  ${waits && sql.json(waits)})`
    await pass(-18, `old`)
    await pass(-6, `load`, both)
    await pass(6, `duplicate`)
    await pass(6, `capacity`, both)
    await pass(24, null)
    await pass(42, `load`)
    await pass(48, `outage`)
    const end = 7 * 24 * 60
    await pass(end - 6, `unconfirmed`)
    await pass(end, `future`)
    await pass(end + 6, null)
    const text = await report()
    expect(text.split(`Idle hours`)[1]?.split(`\n\n`)[0]).toBe(
      ` over the past 7 days (waits can overlap)
Start delays
- capacity: 0.30 h
- load: 0.20 h
Merge waits by repository
- acme/api · Main: 0.40 h
- acme/web · Main: 0.40 h`,
    )
  })
})

/** A run's `result` column as the old engine writes it, from the fixture's answer. */
const resultOf = (run: ReportRun) =>
  run.answer && {
    summary: run.answer.summary,
    prs: run.answer.prs,
    good_news: run.answer.goodNews,
    needs_owner: run.answer.needsOwner,
    injection: run.answer.injection,
    ...(run.handed ? { merge: [{ pr: `https://github.com/acme/seed/pull/60` }] } : {}),
  }

interface RunRow {
  id: string
  name: string
  issue: string | null
  status: string
  activity: string | null
  costMicros: number | null
  result: unknown
  start: Date
  end: Date | null
  /** The lead mode when left out. */
  mode?: number
  parent?: string | null
  cause?: string | null
}

async function insertRun(sql: postgres.Sql, run: RunRow) {
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, parent, cause, issue,
      deadline_sec, budget_micros, max_turns, allow, started_at, ended_at, status, activity,
      cost_micros, result)
    VALUES (${run.id}, ${run.name}, ${run.mode ?? 3}, 'opus', 'medium', '/home/u/sync/code',
      ${run.parent ?? null}, ${run.cause ?? null}, ${run.issue}, 600,
      1000000, 10, '[]', ${run.start}, ${run.end}, ${run.status}, ${run.activity},
      ${run.costMicros}, ${
    run.result === null ? null : sql.json(run.result as postgres.JSONValue)
  })`
}

/** When each fixture run started and ended: in the order `RUNS` lists them. */
const TIMES: Record<string, [string, string | null]> = {
  [IDS.running]: [`11T07:00`, null],
  [IDS.merged]: [`11T20:00`, `11T21:30`],
  [IDS.failed]: [`11T22:00`, `11T23:00`],
  [IDS.timedOut]: [`11T23:30`, `11T23:59`],
  [IDS.parked]: [`12T00:30`, `12T01:00`],
  [IDS.retro]: [`12T01:30`, `12T01:45`],
  [IDS.handedLead]: [`12T01:46`, `12T01:50`],
  [IDS.followUp]: [`12T02:00`, `12T02:05`],
  [IDS.handedChild]: [`12T02:06`, `12T02:08`],
  [IDS.timedOutLead]: [`12T02:10`, `12T02:15`],
  [IDS.followUpAgain]: [`12T02:18`, `12T02:20`],
  [IDS.parkedAtDeadline]: [`12T02:22`, `12T02:30`],
}

/** Why the tick started each fixture follow-up run. */
const CAUSES: Record<string, string> = {
  [IDS.followUp]: `merge`,
  [IDS.timedOutLead]: `conflict`,
  [IDS.followUpAgain]: `merge`,
}

async function queue(
  sql: postgres.Sql,
  issue: string,
  status: string,
  updated: string,
  over: { title?: string; reason?: string; runId?: string; waitsOn?: unknown } = {},
) {
  await sql`INSERT INTO engine_queue (issue, title, source, rank, status, reason, run_id,
      planned_at, updated_at, waits_on)
    VALUES (${issue}, ${over.title ?? `t`}, 'backlog', 1, ${status}, ${over.reason ?? null},
      ${over.runId ?? null}, ${at(`10T00:00`)}, ${at(updated)},
      ${over.waitsOn === undefined ? null : sql.json(over.waitsOn as postgres.JSONValue)})`
}

/** Every fact of `FULL` but the obstacles as mirror rows, with rows the window leaves out. */
async function insertFull(sql: postgres.Sql) {
  for (const run of RUNS) {
    const [start, end] = TIMES[run.id]
    // The timed-out run's result has another shape: it reads as no answer, as the fixture has.
    const result = run.id === IDS.timedOut ? { summary: 5 } : resultOf(run)
    // The handed child is a lead by mode, so only its parent keeps it out of the lead counts.
    const child = run.id === IDS.handedChild
    await insertRun(sql, {
      ...run,
      result,
      mode: run.lead || child ? 3 : 1,
      parent: child ? IDS.merged : null,
      cause: CAUSES[run.id] ?? null,
      start: at(start),
      end: end ? at(end) : null,
    })
  }
  const done = { name: `lead`, issue: null, status: `done`, activity: null }
  await insertRun(sql, {
    ...done,
    id: IDS.early,
    costMicros: EARLY_MICROS,
    result: null,
    start: at(`11T18:30`),
    end: at(`11T19:00`),
  })
  await insertRun(sql, {
    ...done,
    id: IDS.old,
    costMicros: 9_000_000,
    result: { prs: OLD_PRS },
    start: at(`10T01:00`),
    end: at(`10T02:00`),
  })

  const event = (rowid: number, runId: string, time: string, kind: string, detail: string) =>
    sql`INSERT INTO engine_events (source_rowid, run_id, at, kind, detail)
      VALUES (${rowid}, ${runId}, ${at(time)}, ${kind}, ${detail})`
  await event(1, IDS.merged, `11T21:40`, `note`, `Rebased on main`)
  await event(2, IDS.merged, `11T21:50`, `note`, `Waiting on CI\nagain`)
  await event(3, IDS.failed, `11T22:30`, `note`, `Gave up`)
  await event(4, IDS.merged, `11T20:30`, `note`, `Before the window`)
  await event(5, IDS.merged, `11T22:00`, `continued`, `Not a note`)
  await event(6, IDS.parkedAtDeadline, `12T02:22`, `start`, ``)
  await event(7, IDS.parkedAtDeadline, `12T02:28`, `stop-request`, `deadline in 2 min`)
  await event(8, IDS.parked, `12T00:50`, `stop-request`, `the owner asked to stop`)

  await queue(sql, `acme/shop#9`, `done`, `11T20:00`, { title: `Before the window` })
  await queue(sql, `acme/shop#10`, `done`, `11T22:00`, {
    title: `Budget screen`,
    runId: IDS.merged,
  })
  await queue(sql, `acme/shop#20`, `done`, `11T22:10`, { title: `Split: import CSV` })
  await queue(sql, `acme/shop#21`, `done`, `11T22:20`, { title: `Import CSV: parse` })
  await queue(sql, `acme/seed#3`, `done`, `11T22:30`, { title: `Plain feature`, runId: IDS.retro })
  await queue(sql, `acme/shop#12`, `queued`, `11T22:00`)
  await queue(sql, `acme/shop#13`, `dropped`, `11T22:00`)
  await queue(sql, `acme/shop#19`, `blocked`, `11T20:00`, { reason: `Before the window` })
  await queue(sql, `acme/shop#11`, `blocked`, `11T23:00`, {
    reason: `Needs a decision:\nwhich chart lib?`,
    runId: IDS.failed,
  })
  await queue(sql, `acme/shop#14`, `blocked`, `11T23:10`)
  await queue(sql, `acme/seed#5`, `waiting`, `12T01:00`, {
    reason: `Waits for review`,
    runId: IDS.parked,
    waitsOn: [],
  })
  await queue(sql, `acme/shop#15`, `waiting`, `12T01:10`, {
    reason: `Needs #16 first`,
    runId: IDS.old,
    waitsOn: [`acme/shop#16`, `acme/seed#2`],
  })
  // A `waits_on` of another shape reads as waiting on nothing.
  await queue(sql, `acme/shop#17`, `waiting`, `12T01:20`, { waitsOn: { x: 1 } })

  const link = (from: string, to: string, kind: string) =>
    sql`INSERT INTO engine_issue_links (from_issue, to_issue, kind, open, seen_at)
      VALUES (${from}, ${to}, ${kind}, TRUE, ${at(`11T00:00`)})`
  await link(`acme/shop#12`, `acme/shop#10`, `blocked_by`)
  await link(`acme/shop#13`, `acme/shop#10`, `blocked_by`)

  const lesson = (
    kind: string,
    time: string,
    detail: string,
    over: { minutes?: number; tokens?: number; runId?: string; status?: string; id?: string } = {},
  ) =>
    sql.begin(async (tx) => {
      // The fixture's lessons name runs that only the mirror holds, so this skips the key to `runs`.
      await tx`SET LOCAL session_replication_role = replica`
      await tx`INSERT INTO lessons (id, run_id, at, kind, minutes, tokens, detail, status)
        VALUES (${over.id ?? uuidV7()}, ${over.runId ?? null}, ${at(time)}, ${kind},
          ${over.minutes ?? null}, ${over.tokens ?? null}, ${detail}, ${over.status ?? `open`})`
    })
  await lesson(`ci-wait`, `10T01:00`, `older`)
  await lesson(`ci-wait`, `10T02:00`, `older`)
  await lesson(`ci-wait`, `12T00:00`, `Waited on CI\nfor 20 min`, {
    minutes: 40,
    tokens: 5000,
    runId: IDS.failed,
  })
  await lesson(`ci-wait`, `12T02:00`, `closed`, { minutes: 100, status: `closed` })
  await lesson(`stall`, `11T23:00`, `Stalled 25 min`, { minutes: 25.4, runId: IDS.parked })
  await lesson(`flaky`, `11T23:00`, `e2e flaked`, { minutes: 10, tokens: 1200 })
  for (let i = 0; i < 2; i++) await lesson(`slow-gh`, `10T00:00`, `older`)
  // Two at the same time: the larger id is the newer.
  await lesson(`slow-gh`, `11T00:00`, `older`, { id: `0199a000-0000-7000-8000-0000000000a1` })
  await lesson(`slow-gh`, `11T00:00`, `gh took 30 s`, {
    id: `0199a000-0000-7000-8000-0000000000a2`,
  })
  await lesson(`denied`, `11T00:00`, `older`)
  await lesson(`denied`, `11T01:00`, `rm -rf refused`, { minutes: 0 })
  // Ties on minutes go to the kind with more open lessons, before the name: `alpha` sorts
  // first but has the fewest, so it is the one cut.
  await lesson(`alpha`, `11T01:00`, `the sixth kind is left out`)

  await sql`INSERT INTO engine_sessions (id, transcript_session, is_subagent, project)
    VALUES ('s1', 's1', FALSE, '-home-me-sync-code-shop')`
  const step = (id: string, name: string, input: unknown, ms: number, time = `11T22:00`) =>
    sql`INSERT INTO engine_tool_calls (id, session_id, name, input, started_at, duration_ms)
      VALUES (${id}, 's1', ${name}, ${JSON.stringify(input)}, ${at(time)}, ${ms})`
  await step(`t1`, `Bash`, { command: `deno task check` }, 299_600)
  await step(`t2`, `Agent`, {}, 200_000)
  await step(`t3`, `Read`, { file_path: `/tmp/x` }, 150_000)
  await step(`t4`, `Grep`, { pattern: `pattern` }, 120_000)
  await step(`t5`, `WebFetch`, { url: `https://example.com` }, 90_000)
  await step(`t6`, `Bash`, { command: `the sixth step is left out` }, 60_000)
  await step(`t7`, `Bash`, { command: `before the window` }, 999_000, `11T20:00`)

  const hold = (
    rowid: number,
    time: string,
    signal: string,
    value: number,
    lim: number | null,
    through: string[] | null,
  ) =>
    sql`INSERT INTO engine_load_holds (source_rowid, at, signal, value, lim, let_through)
      VALUES (${rowid}, ${at(time)}, ${signal}, ${value}, ${lim}, ${through && sql.json(through)})`
  await hold(1, `11T20:00`, `load`, 50, null, [`a`])
  await hold(2, `11T22:00`, `load`, 9.25, null, null)
  await hold(3, `11T23:00`, `cpu-pressure`, 42.5, 30, [
    `merge acme/seed#9`,
    `continue run`,
    `acme/shop#14`,
  ])

  await sql`INSERT INTO engine_meta (key, value) VALUES ('paused', ${FULL.paused!})`
  await limitsOf(sql, 200)
}

/** One group that owns the personal account, at a daily limit of `usd`: the report's sum. */
async function limitsOf(sql: postgres.Sql, usd: number) {
  const group = await engineGroup(sql)
  await accountInGroup(sql, `personal`, group)
  await sql`UPDATE group_daily_limits SET usd = ${usd} WHERE group_id = ${group}`
}

interface World {
  report: (args: string[]) => ReturnType<typeof main>
}

/** The command on `sql`. */
function world(
  sql: postgres.Sql,
  obstacles: Obstacle[] | null = null,
  summarise?: (facts: Digest) => Promise<string | null>,
): World {
  const deps = {
    now: () => NOW,
    read: (since: Date, until: Date) => readDigest(sql, since, until),
    obstacles: () => Promise.resolve(obstacles),
    lastStored: (before: Date) => lastDigestAt(sql, before),
    store: (digest: Parameters<typeof storeDigest>[1]) => storeDigest(sql, digest),
    summarise,
  }
  return { report: (args) => main(args, deps) }
}

Deno.test(`the mirror rows of a full day give the old engine's report`, async () => {
  await withSchema(async (sql) => {
    await insertFull(sql)
    const w = world(sql, FULL.obstacles)
    expect(await w.report([`--since`, `6h`])).toEqual({ code: 0, text: FULL_TEXT })
  })
})

Deno.test(`a fact at or after now is left out of the report`, async () => {
  await withSchema(async (sql) => {
    await insertFull(sql)
    // `now` is 12T03:00: each row below is of the window but for that bound.
    await insertRun(sql, {
      id: uuidV7(),
      name: `late`,
      issue: `acme/shop#40`,
      status: `done`,
      activity: null,
      costMicros: 7_000_000,
      result: { summary: `Ended after now` },
      start: at(`11T00:00`),
      end: at(`12T03:00`),
    })
    // Still running, but started at `now`: a past `now` must not see it.
    await insertRun(sql, {
      id: uuidV7(),
      name: `fresh`,
      issue: null,
      status: `running`,
      activity: null,
      costMicros: null,
      result: null,
      start: at(`12T03:00`),
      end: null,
    })
    await sql`INSERT INTO engine_events (source_rowid, run_id, at, kind, detail)
      VALUES (90, ${IDS.merged}, ${at(`12T03:00`)}, 'note', 'After now')`
    await queue(sql, `acme/shop#41`, `done`, `12T03:00`, { title: `Done after now` })
    await queue(sql, `acme/shop#42`, `blocked`, `12T03:10`, { reason: `After now` })
    await queue(sql, `acme/shop#43`, `waiting`, `12T03:20`, { reason: `After now` })
    await sql`INSERT INTO engine_tool_calls (id, session_id, name, input, started_at, duration_ms)
      VALUES ('t90', 's1', 'Bash', '{"command":"after now"}', ${at(`12T03:00`)}, 9999000)`
    await sql`INSERT INTO engine_load_holds (source_rowid, at, signal, value)
      VALUES (90, ${at(`12T03:00`)}, 'load', 99)`
    const w = world(sql, FULL.obstacles)
    expect(await w.report([`--since`, `6h`])).toEqual({ code: 0, text: FULL_TEXT })
  })
})

/** A finished lead run of the window on `acme/a#1`, the fields in `over` replaced. */
const plainRun = (over: Partial<RunRow>): RunRow => ({
  id: uuidV7(),
  name: `lead`,
  issue: `acme/a#1`,
  status: `done`,
  activity: null,
  costMicros: null,
  result: null,
  start: at(`12T00:00`),
  end: at(`12T00:10`),
  ...over,
})

/**
 * A parked run of the window with `events` (kind, detail, time), written in that order: the
 * position gives the rowid, after `first`. Returns the run's id.
 */
async function parkedRun(
  sql: postgres.Sql,
  first: number,
  events: [kind: string, detail: string, time: string][],
): Promise<string> {
  const run = plainRun({ status: `parked` })
  await insertRun(sql, run)
  for (const [i, [kind, detail, time]] of events.entries()) {
    await sql`INSERT INTO engine_events (source_rowid, run_id, at, kind, detail)
      VALUES (${first + i}, ${run.id}, ${at(time)}, ${kind}, ${detail})`
  }
  return run.id
}

const ASK = `deadline in 3 min`

Deno.test(`a deadline request counts when no launch event came after it`, async () => {
  await withSchema(async (sql) => {
    const launched = await parkedRun(sql, 1, [
      [`start`, ``, `12T00:00`],
      [`stop-request`, ASK, `12T00:05`],
    ])
    const noLaunch = await parkedRun(sql, 10, [[`stop-request`, ASK, `12T00:05`]])
    const resumed = await parkedRun(sql, 20, [
      [`stop-request`, ASK, `12T00:05`],
      [`resume`, ``, `12T00:06`],
    ])
    const facts = await readDigest(sql, SINCE, NOW)
    expect(facts.parkedAtDeadline.toSorted()).toEqual([launched, noLaunch].toSorted())
    expect(facts.parkedAtDeadline).not.toContain(resumed)
  })
})

Deno.test(`only the latest stop request of a parked run decides, and it must name the deadline`, async () => {
  await withSchema(async (sql) => {
    await parkedRun(sql, 1, [[`stop-request`, `the owner asked to stop`, `12T00:05`]])
    await parkedRun(sql, 10, [[`stop-request`, `stop: deadline in 3 min`, `12T00:05`]])
    await parkedRun(sql, 20, [
      [`stop-request`, ASK, `12T00:05`],
      [`stop-request`, `the owner asked to stop`, `12T00:06`],
    ])
    await insertRun(sql, plainRun({ status: `done`, id: IDS.merged }))
    await sql`INSERT INTO engine_events (source_rowid, run_id, at, kind, detail)
      VALUES (30, ${IDS.merged}, ${at(`12T00:05`)}, 'stop-request', ${ASK})`
    expect((await readDigest(sql, SINCE, NOW)).parkedAtDeadline).toEqual([])
  })
})

Deno.test(`the stop request written last decides, even when its time is earlier`, async () => {
  await withSchema(async (sql) => {
    const run = await parkedRun(sql, 1, [
      [`stop-request`, `the owner asked to stop`, `12T00:06`],
      [`stop-request`, ASK, `12T00:05`],
    ])
    expect((await readDigest(sql, SINCE, NOW)).parkedAtDeadline).toEqual([run])
  })
})

Deno.test(`an event at or after now does not change a past window's deadline count`, async () => {
  await withSchema(async (sql) => {
    const askedLater = await parkedRun(sql, 1, [[`stop-request`, ASK, `12T03:00`]])
    const resumedLater = await parkedRun(sql, 10, [
      [`stop-request`, ASK, `12T00:05`],
      [`resume`, ``, `12T03:00`],
    ])
    const facts = await readDigest(sql, SINCE, NOW)
    expect(facts.parkedAtDeadline).toEqual([resumedLater])
    expect(facts.parkedAtDeadline).not.toContain(askedLater)
  })
})

Deno.test(`a follow-up waits from the latest earlier end of a top-level lead run on its issue`, async () => {
  await withSchema(async (sql) => {
    await insertRun(sql, plainRun({ end: at(`12T00:20`) }))
    await insertRun(sql, plainRun({ end: at(`12T00:30`), mode: 1 }))
    await insertRun(sql, plainRun({ end: at(`12T00:35`), parent: IDS.merged }))
    await insertRun(sql, plainRun({ issue: `acme/a#2`, end: at(`12T00:38`) }))
    await insertRun(sql, plainRun({ end: at(`12T00:50`) }))
    await insertRun(
      sql,
      plainRun({ start: at(`12T00:40`), end: at(`12T00:45`), cause: `merge`, costMicros: 5 }),
    )
    expect((await readDigest(sql, SINCE, NOW)).followUps).toEqual([
      { cause: `merge`, costMicros: 5, waitMinutes: 20 },
    ])
  })
})

Deno.test(`a follow-up after only a non-lead or a later-ending run has no wait`, async () => {
  await withSchema(async (sql) => {
    await insertRun(sql, plainRun({ end: at(`12T00:30`), mode: 1 }))
    await insertRun(sql, plainRun({ end: at(`12T00:35`), parent: IDS.merged }))
    await insertRun(sql, plainRun({ end: at(`12T00:50`) }))
    await insertRun(
      sql,
      plainRun({ start: at(`12T00:40`), end: at(`12T00:45`), cause: `handoff` }),
    )
    expect((await readDigest(sql, SINCE, NOW)).followUps).toEqual([
      { cause: `handoff`, costMicros: null, waitMinutes: null },
    ])
  })
})

Deno.test(`a follow-up that ended the moment it started does not wait on itself`, async () => {
  await withSchema(async (sql) => {
    await insertRun(
      sql,
      plainRun({ start: at(`12T00:40`), end: at(`12T00:40`), cause: `merge` }),
    )
    expect((await readDigest(sql, SINCE, NOW)).followUps).toEqual([
      { cause: `merge`, costMicros: null, waitMinutes: null },
    ])
  })
})

Deno.test(`a follow-up started or ended at or after now is left out`, async () => {
  await withSchema(async (sql) => {
    await insertRun(
      sql,
      plainRun({ start: at(`12T03:00`), end: null, status: `running`, cause: `merge` }),
    )
    await insertRun(
      sql,
      plainRun({ start: at(`11T00:00`), end: at(`12T03:00`), cause: `conflict` }),
    )
    expect((await readDigest(sql, SINCE, NOW)).followUps).toEqual([])
  })
})

Deno.test(`a parked run is handed by its raw merge list, malformed entries included`, async () => {
  await withSchema(async (sql) => {
    const cases: [unknown, string, boolean][] = [
      [{ merge: [{}] }, `parked`, true],
      [{ merge: [3, `x`] }, `parked`, true],
      [{ merge: `x` }, `parked`, false],
      [{ merge: [] }, `parked`, false],
      [{ merge: [{}] }, `done`, false],
      [null, `parked`, false],
    ]
    const ids = []
    for (const [result, status] of cases) {
      const run = plainRun({ result, status })
      ids.push(run.id)
      await insertRun(sql, run)
    }
    const { runs } = await readDigest(sql, SINCE, NOW)
    const handed = new Map(runs.map((run) => [run.id, run.handed]))
    expect(ids.map((id) => handed.get(id))).toEqual(cases.map(([, , want]) => want))
  })
})

/** Each row of the pause table: a project live or not, the own pause, the mirrored one, the report. */
const PAUSE_ROWS: [boolean, string | null, string | null, string | null][] = [
  [true, `own`, `mirror`, `own`],
  [true, `own`, null, `own`],
  [true, null, `mirror`, null],
  [false, `own`, null, null],
  [false, null, `mirror`, `mirror`],
  [false, null, ``, null],
]

for (const [live, own, mirror, shown] of PAUSE_ROWS) {
  Deno.test(`with ${live ? `a live project` : `no live project`}, own pause ${own} and mirrored pause ${JSON.stringify(mirror)}, the report shows ${shown}`, async () => {
    await withSchema(async (sql) => {
      await sql`INSERT INTO queue_projects (project, shadow, updated_at)
        VALUES ('seed', ${!live}, ${NOW})`
      if (own !== null) await sql`INSERT INTO engine_pause (reason) VALUES (${own})`
      if (mirror !== null) {
        await sql`INSERT INTO engine_meta (key, value) VALUES ('paused', ${mirror})`
      }
      expect((await readDigest(sql, SINCE, NOW)).paused).toBe(shown)
    })
  })
}

Deno.test(`empty mirror tables give the old engine's quiet report`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO engine_meta (key, value) VALUES ('paused', ''), ('daily_budget_usd', '01')`
    await limitsOf(sql, 300)
    expect(await world(sql).report([`--since`, `6h`])).toEqual({ code: 0, text: QUIET_TEXT })
  })
})

Deno.test(`--store stores the digest and records no push`, async () => {
  await withSchema(async (sql) => {
    await insertFull(sql)
    const outcome = await world(sql, FULL.obstacles).report([`--since`, `6h`, `--store`])
    expect(outcome).toEqual({ code: 0, text: FULL_TEXT })
    expect(await sql`SELECT id FROM pushes`).toHaveLength(0)
    const digests = await sql`SELECT at, since, text FROM digests`
    expect([...digests]).toEqual([
      { at: NOW, since: new Date(NOW.getTime() - 6 * 3_600_000), text: FULL_TEXT },
    ])
  })
})

Deno.test(`storeDigest writes a row that reads back with its facts as JSON`, async () => {
  await withSchema(async (sql) => {
    const since = new Date(NOW.getTime() - 6 * 3_600_000)
    const facts = { ...FULL, since, notes: new Map([[IDS.merged, [`a note`]]]) }
    const id = await storeDigest(sql, { at: NOW, since, text: FULL_TEXT, facts, summary: null })
    const [row] = await sql`SELECT id, at, since, text, facts, summary FROM digests`
    expect(row).toEqual({
      id,
      at: NOW,
      since,
      text: FULL_TEXT,
      facts: factsJson(facts),
      summary: null,
    })
    expect(row.facts.notes).toEqual({ [IDS.merged]: [`a note`] })
    expect(row.facts.since).toBe(since.toISOString())
    expect(row.facts.runs).toEqual(JSON.parse(JSON.stringify(FULL.runs)))
  })
})

Deno.test(`--store stores the digest's summary in its row`, async () => {
  await withSchema(async (sql) => {
    await limitsOf(sql, 300)
    const w = world(sql, null, () => Promise.resolve(`Merged 0 issues. Nothing waits on you.`))
    await w.report([`--since`, `6h`, `--store`])
    const failed = world(sql, null, () => Promise.reject(new Error(`no claude`)))
    await failed.report([`--since`, `6h`, `--store`])
    const rows = await sql`SELECT text, summary FROM digests ORDER BY summary NULLS LAST`
    expect([...rows]).toEqual([
      { text: QUIET_TEXT, summary: `Merged 0 issues. Nothing waits on you.` },
      { text: QUIET_TEXT, summary: null },
    ])
  })
})

Deno.test(`the next stored digest covers the hours of a day whose digest failed`, async () => {
  await withSchema(async (sql) => {
    const before = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000)
    const row = { since: before(74), text: ``, facts: FULL, summary: null }
    expect(await lastDigestAt(sql, NOW)).toBeNull()
    // One at `now` itself, or after it, is not where the window before `now` starts.
    for (const at of [before(74), before(50), NOW, before(-1)]) {
      await storeDigest(sql, { ...row, at })
    }
    expect(await lastDigestAt(sql, NOW)).toEqual(before(50))
    await insertRun(sql, plainRun({ id: IDS.merged, start: before(40), end: before(39) }))
    expect((await world(sql).report([`--store`])).code).toBe(0)
    const [stored] = await sql`SELECT since, facts FROM digests ORDER BY id DESC LIMIT 1`
    expect(stored.since).toEqual(before(50))
    expect(stored.facts.runs.map((run: ReportRun) => run.id)).toEqual([IDS.merged])
  })
})

/** A run in the new engine's own `runs` table; status codes as `RunStatus`, 2 done. */
async function insertOwnRun(
  sql: postgres.Sql,
  run: {
    id: string
    issue?: string
    status: number
    start: Date
    end: Date | null
    result?: unknown
    cause?: string
    /** The lead mode when left out. */
    mode?: number
    /** $2.50 when left out; `null` for a run that has none yet. */
    cost?: number | null
    /** 0 when left out. */
    estimate?: number
    /** `lead` when left out. */
    name?: string
  },
) {
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, issue, started_at, ended_at, status, cost_micros, estimate_micros, result, cause)
    VALUES (${run.id}, ${run.name ?? `lead`}, ${
    run.mode ?? 3
  }, 'opus', 'medium', '/home/u/sync/code', 600,
      1000000, 10, ${run.issue ?? null}, ${run.start}, ${run.end}, ${run.status},
      ${run.cost === undefined ? 2500000 : run.cost}, ${run.estimate ?? 0},
      ${run.result === undefined ? null : sql.json(run.result as postgres.JSONValue)},
      ${run.cause ?? null})`
}

/** A finished run of the new engine on `acme/a#1`, as {@link plainRun} gives the mirror's. */
const ownRun = (over: Partial<Parameters<typeof insertOwnRun>[1]> = {}) => ({
  id: uuidV7(),
  issue: `acme/a#1`,
  status: 2,
  start: at(`12T00:00`),
  end: at(`12T00:10`),
  ...over,
})

Deno.test(`a chat run is listed with its cost and status, never a word it or its tools wrote`, async () => {
  await withSchema(async (sql) => {
    const run = async (name: string, who: string) => {
      const id = uuidV7()
      await insertOwnRun(sql, {
        id,
        name,
        status: RunStatus.Done,
        start: at(`12T00:00`),
        end: at(`12T00:10`),
        result: { summary: `${who} answer`, good_news: `${who} news`, injection: `${who} quote` },
      })
      await sql`UPDATE runs SET activity = ${`${who} activity`} WHERE id = ${id}`
      await sql`INSERT INTO asks (id, project, run_id, source, kind, question, context, created_at)
        VALUES (${uuidV7()}, 'seed', ${id}, ${`run:${id}`}, 'injection', ${`${who} quote`}, '',
          ${at(`12T00:10`)})`
      await sql`INSERT INTO run_events (id, run_id, at, kind, detail)
        VALUES (${uuidV7()}, ${id}, ${at(`12T00:05`)}, ${RunEventKind.Note}, ${`${who} note`})`
      await sql`INSERT INTO lessons (id, run_id, at, kind, detail)
        VALUES (${uuidV7()}, ${id}, ${at(`12T00:05`)}, 'denied', ${`Bash: ${who} command`})`
      await sql`INSERT INTO engine_sessions (id, transcript_session, is_subagent, project)
        VALUES (${`${id}:sub`}, ${id}, true, 'p')`
      await sql`INSERT INTO engine_tool_calls (id, session_id, name, input, started_at, duration_ms)
        VALUES (${uuidV7()}, ${`${id}:sub`}, 'Grep', ${
        JSON.stringify({ pattern: `${who} step` })
      }, ${at(`12T00:05`)}, 9000)`
      return id
    }
    const lead = await run(`lead`, `working`)
    const chat = await run(`chat`, `chatty`)
    const facts = await readDigest(sql, SINCE, NOW)
    expect(facts.runs.find((r) => r.id === chat)).toMatchObject({
      name: `chat`,
      status: `done`,
      costMicros: 2500000,
      activity: null,
      answer: null,
    })
    expect([...facts.notes]).toEqual([[lead, [`working note`]]])
    expect(facts.needsYou.map((ask) => ask.title)).toEqual([`working quote`])
    expect(facts.runs.find((r) => r.id === lead)).toMatchObject({ activity: `working activity` })
    // The summary's model reads a lesson's detail; a slow step's text is stored in the digest itself.
    expect(facts.lessons).toMatchObject([{ open: 1, detail: `Bash: working command`, runId: lead }])
    expect(facts.slow.map((step) => step.summary)).toEqual([`working step`])
    const text = digestText({ ...facts, obstacles: null })
    expect(text).toContain(`- chat (done) $2.50`)
    expect(text).not.toContain(`chatty`)
    expect(text).toContain(`run ${lead} wrote "working answer"`)
  })
})

Deno.test(`a new-engine follow-up counts with its cost and waits from the issue's previous lead run`, async () => {
  await withSchema(async (sql) => {
    await insertOwnRun(sql, ownRun({ end: at(`12T00:20`) }))
    await insertOwnRun(sql, ownRun({ end: at(`12T00:30`), mode: 1 }))
    await insertOwnRun(
      sql,
      ownRun({ start: at(`12T00:40`), end: at(`12T00:45`), cause: `handoff` }),
    )
    expect((await readDigest(sql, SINCE, NOW)).followUps).toEqual([
      { cause: `handoff`, costMicros: 2_500_000, waitMinutes: 20 },
    ])
  })
})

Deno.test(`a follow-up in both the mirror and the new engine's table counts once, with the new engine's cause`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await insertRun(
      sql,
      plainRun({ id, start: at(`12T00:40`), end: at(`12T00:45`), cause: `conflict` }),
    )
    await insertOwnRun(
      sql,
      ownRun({ id, start: at(`12T00:40`), end: at(`12T00:45`), cause: `red-ci` }),
    )
    expect((await readDigest(sql, SINCE, NOW)).followUps).toEqual([
      { cause: `red-ci`, costMicros: 2_500_000, waitMinutes: null },
    ])
  })
})

Deno.test(`a new-engine follow-up with no earlier lead run on its issue has no wait`, async () => {
  await withSchema(async (sql) => {
    await insertOwnRun(sql, ownRun({ issue: `acme/a#2`, end: at(`12T00:20`) }))
    await insertOwnRun(sql, ownRun({ start: at(`12T00:40`), end: null, status: 1, cause: `merge` }))
    expect((await readDigest(sql, SINCE, NOW)).followUps).toEqual([
      { cause: `merge`, costMicros: 2_500_000, waitMinutes: null },
    ])
  })
})

Deno.test(`a new-engine follow-up waits from an old-engine lead run on its issue`, async () => {
  await withSchema(async (sql) => {
    await insertRun(sql, plainRun({ end: at(`12T00:25`) }))
    await insertOwnRun(
      sql,
      ownRun({ start: at(`12T00:40`), end: at(`12T00:45`), cause: `merge-stopped` }),
    )
    expect((await readDigest(sql, SINCE, NOW)).followUps).toEqual([
      { cause: `merge-stopped`, costMicros: 2_500_000, waitMinutes: 15 },
    ])
  })
})

Deno.test(`the runs table refuses a cause the old engine never had`, async () => {
  await withSchema(async (sql) => {
    await expect(insertOwnRun(sql, ownRun({ cause: `retry` }))).rejects.toThrow(
      `runs_cause_check`,
    )
  })
})

Deno.test(`a running new-engine follow-up shows its estimate until its cost is known`, async () => {
  await withSchema(async (sql) => {
    const running = { status: 1, start: at(`12T00:40`), end: null, estimate: 900_000 }
    await insertOwnRun(sql, ownRun({ ...running, cause: `merge`, cost: null }))
    await insertOwnRun(
      sql,
      ownRun({ ...running, issue: `acme/a#2`, start: at(`12T00:50`), cause: `conflict` }),
    )
    const { followUps } = await readDigest(sql, SINCE, NOW)
    expect(followUps.map((f) => [f.cause, f.costMicros])).toEqual([
      [`merge`, 900_000],
      [`conflict`, 2_500_000],
    ])
  })
})

Deno.test(`a new-engine run that parked after its deadline request before now ended at its deadline`, async () => {
  await withSchema(async (sql) => {
    const parked = async (events: [RunEventKind, string][], status = RunStatus.Parked) => {
      const run = ownRun({ status })
      await insertOwnRun(sql, run)
      for (const [kind, time] of events) {
        await sql`INSERT INTO run_events (id, run_id, at, kind, detail)
          VALUES (${uuidV7()}, ${run.id}, ${at(time)}, ${kind}, '')`
      }
      return run.id
    }
    const wrapped = await parked([[RunEventKind.DeadlineWrap, `12T00:05`]])
    await parked([[RunEventKind.StopRequest, `12T00:05`]])
    await parked([[RunEventKind.DeadlineWrap, `12T03:00`]])
    await parked([[RunEventKind.DeadlineWrap, `12T00:05`]], RunStatus.Done)
    // The mirror says this one parked at its deadline; the new engine's row says it did not.
    const both = await parkedRun(sql, 1, [[`stop-request`, ASK, `12T00:05`]])
    await insertOwnRun(sql, ownRun({ id: both, status: RunStatus.Parked }))
    expect((await readDigest(sql, SINCE, NOW)).parkedAtDeadline).toEqual([wrapped])
  })
})

/** A queue item of the new engine; status codes as `QueueStatus`: 2 waiting, 3 dropped, 6 done. */
async function ownItem(
  sql: postgres.Sql,
  issue: string,
  status: number,
  over: {
    runId?: string
    waitsOn?: string[]
    reason?: string
    /** How a run of its own on it last ended, as `RunStatus`; left out, none did. */
    lastRun?: number
    /** 12T01:00 when left out. */
    updated?: string
  } = {},
) {
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, waits_on,
      run_id, reason, last_run_status, planned_at, updated_at)
    VALUES (${uuidV7()}, ${issue}, ${issue.split(`/`)[1].split(`#`)[0]}, 'Own item', 'backlog', 1,
      ${status}, ${over.waitsOn ?? []}::text[], ${over.runId ?? null}, ${over.reason ?? null},
      ${over.lastRun ?? null}, ${at(`10T00:00`)}, ${at(over.updated ?? `12T01:00`)})`
}

/** An open ask of the new engine, asked at `time`, on `issue`. Returns its id. */
async function openAsk(sql: postgres.Sql, issue: string, kind: string, time: string) {
  const id = uuidV7()
  const source = kind === `manual` ? `github:${issue}` : `ask:session:${id}`
  await sql`INSERT INTO asks (id, project, issue, source, kind, question, context, created_at)
    VALUES (${id}, 'seed', ${issue}, ${source}, ${kind}, ${`Which ${issue}?`}, 'Some context',
      ${at(time)})`
  return id
}

Deno.test(`a question asked before the window waits on the owner until it is answered, however many older chores do`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `seed`)
    for (let n = 1; n <= SUMMARY_ITEMS_MAX + 2; n++) {
      await openAsk(sql, `acme/seed#${n}`, `manual`, `01T00:00`)
    }
    await openAsk(sql, `acme/seed#60`, `question`, `10T00:00`)
    const answered = await openAsk(sql, `acme/seed#61`, `question`, `10T00:00`)
    await sql`INSERT INTO ask_answers (id, ask_id, kind, note, answered_by)
      VALUES (${uuidV7()}, ${answered}, 'answer', 'Both.', 1)`
    const facts = { ...await readDigest(sql, SINCE, NOW), obstacles: [] }
    expect(facts.needsYou).toHaveLength(SUMMARY_ITEMS_MAX + 3)
    expect(facts.needsYou.filter((item) => item.kind !== `manual`)).toEqual([
      {
        kind: `question`,
        issue: `acme/seed#60`,
        title: `Which acme/seed#60?`,
        reason: `Some context`,
      },
    ])
    const input = summaryInput(facts)
    expect(input.waitingOnYou[0].issue).toBe(`acme/seed#60`)
    expect(input.waitingOnYouNotListed).toBe(3)
    const naming = (refs: (string | null)[]) => `Merged 0 issues. ${refs.join(`, `)} need you.`
    const refs = input.waitingOnYou.map((item) => item.issue)
    expect(cleanSummary(naming(refs), input)).toBe(naming(refs))
    expect(cleanSummary(naming(refs.slice(1)), input)).toBeNull()
  })
})

const liveProject = (sql: postgres.Sql, project: string, shadow = false) =>
  sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES (${project}, ${shadow}, now())`

Deno.test(`a run in the new engine's own table that ended in the window is in the report`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await insertOwnRun(sql, { id, status: 2, start: at(`12T00:00`), end: at(`12T01:00`) })
    await sql`INSERT INTO run_events (id, run_id, at, kind, detail)
      VALUES (${uuidV7()}, ${id}, ${at(`12T00:30`)}, 10, 'Own note')`
    const facts = await readDigest(sql, SINCE, NOW)
    expect(facts.runs.map((r) => [r.id, r.status, r.lead, r.costMicros])).toEqual([
      [id, `done`, true, 2_500_000],
    ])
    expect(facts.notes.get(id)).toEqual([`Own note`])
  })
})

Deno.test(`a run in both the mirror and the new engine's table counts once, as the new engine's row`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await insertRun(sql, {
      ...plainRun({ id, status: `running`, end: null }),
      start: at(`12T00:00`),
    })
    await insertOwnRun(sql, { id, status: 2, start: at(`12T00:00`), end: at(`12T01:00`) })
    const facts = await readDigest(sql, SINCE, NOW)
    expect(facts.runs.map((r) => [r.id, r.status])).toEqual([[id, `done`]])
  })
})

Deno.test(`an item the new engine finished shows as merged once, with its last run's PRs`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `seed`)
    await insertOwnRun(sql, {
      id: uuidV7(),
      issue: `acme/seed#7`,
      status: 2,
      start: at(`12T00:00`),
      end: at(`12T01:00`),
      result: { summary: `Shipped the form.`, prs: [`https://github.com/acme/seed/pull/8`] },
    })
    await ownItem(sql, `acme/seed#7`, 6, { lastRun: 2 })
    // The mirror has the same issue done too: it counts once.
    await queue(sql, `acme/seed#7`, `done`, `12T00:30`)
    const facts = await readDigest(sql, SINCE, NOW)
    expect(facts.done.map((d) => [d.issue, d.prs, d.summary])).toEqual([
      [`acme/seed#7`, [`https://github.com/acme/seed/pull/8`], `Shipped the form.`],
    ])
    expect(digestText({ ...facts, obstacles: [] })).toContain(`(1 merged for $2.50)`)
  })
})

Deno.test(`a done row carried from the old queue is not merged in the window it was carried`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `seed`)
    // The first live pass copies the old queue's done rows: merged long before this window.
    await ownItem(sql, `acme/seed#30`, 6, { reason: `carried from the old queue, done: merged` })
    const facts = await readDigest(sql, SINCE, NOW)
    expect(facts.done).toEqual([])
    expect(digestText({ ...facts, obstacles: [] })).toContain(`(0 merged for $0.00)`)
  })
})

Deno.test(`an old-engine done row in the window counts once when its carried copy is there too`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `seed`)
    await queue(sql, `acme/seed#31`, `done`, `12T00:30`)
    await ownItem(sql, `acme/seed#31`, 6, { reason: `carried from the old queue, done` })
    expect((await readDigest(sql, SINCE, NOW)).done.map((d) => d.issue)).toEqual([
      `acme/seed#31`,
    ])
  })
})

Deno.test(`an item of a project in shadow mode is left out, as the tick only planned it`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `shop`, true)
    await ownItem(sql, `acme/shop#8`, 6, { lastRun: 2 })
    expect((await readDigest(sql, SINCE, NOW)).done).toEqual([])
  })
})

Deno.test(`a day's merged issues are the ones the dashboard counts for that day`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `seed`)
    // The engine's day of 12 November runs from 17:00 to 17:00 UTC.
    const [since, now] = [at(`11T17:00`), at(`12T17:00`)]
    const lastRun = RunStatus.Done
    await ownItem(sql, `acme/seed#40`, 6, { lastRun, updated: `11T16:59` })
    await ownItem(sql, `acme/seed#41`, 6, { lastRun, updated: `11T17:00` })
    await ownItem(sql, `acme/seed#42`, 3, { lastRun, updated: `12T01:00`, reason: `closed` })
    await queue(sql, `acme/seed#43`, `done`, `12T02:00`)
    await ownItem(sql, `acme/seed#43`, 6, { reason: `carried from the old queue, done` })
    await ownItem(sql, `acme/seed#44`, 6, { lastRun, updated: `12T16:59` })
    await ownItem(sql, `acme/seed#45`, 6, { lastRun, updated: `12T17:00` })
    const { done } = await readDigest(sql, since, now)
    expect(done.map((d) => d.issue)).toEqual([41, 42, 43, 44].map((n) => `acme/seed#${n}`))
    const [day] = await sql`SELECT merged_issues::int4 AS merged FROM v_goal_merged
      WHERE day = '2026-11-12'`
    expect(done).toHaveLength(day.merged)
  })
})

Deno.test(`a merged issue counts when its PR merged, even when its queue row settled later`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `seed`)
    await insertOwnRun(sql, { id: uuidV7(), ...SETTLING })
    await sql`INSERT INTO engine_pr_stats (url, repo, number, state, merged_at, checked_at)
      VALUES (${SETTLING.result.prs[0]}, 'acme/seed', 8, 'MERGED', ${at(`12T02:59`)}, ${NOW})`
    await ownItem(sql, `acme/seed#7`, 6, { lastRun: 2, updated: `12T03:10` })
    expect((await readDigest(sql, SINCE, NOW)).done.map((d) => d.issue)).toEqual([`acme/seed#7`])
    expect((await readDigest(sql, NOW, at(`12T04:00`))).done).toEqual([])
  })
})

Deno.test(`a merged issue's title and dependents come from the new engine, else from the mirror`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `seed`)
    await ownItem(sql, `acme/seed#7`, 6, { lastRun: 2 })
    await queue(sql, `acme/seed#7`, `done`, `12T00:30`, { title: `Old title` })
    await queue(sql, `acme/seed#8`, `done`, `12T01:30`, { title: `Only mirrored` })
    await ownItem(sql, `acme/seed#50`, 1)
    await queue(sql, `acme/seed#51`, `queued`, `12T00:30`)
    await sql`INSERT INTO issue_links (from_issue, to_issue, kind, open, at)
      VALUES ('acme/seed#50', 'acme/seed#7', 'blocked_by', FALSE, ${at(`11T00:00`)})`
    for (const to of [`acme/seed#7`, `acme/seed#8`]) {
      await sql`INSERT INTO engine_issue_links (from_issue, to_issue, kind, open, seen_at)
        VALUES ('acme/seed#51', ${to}, 'blocked_by', FALSE, ${at(`11T00:00`)})`
    }
    const { done } = await readDigest(sql, SINCE, NOW)
    expect(done.map((d) => [d.issue, d.title, d.dependents])).toEqual([
      [`acme/seed#7`, `Own item`, [`acme/seed#50`]],
      [`acme/seed#8`, `Only mirrored`, [`acme/seed#51`]],
    ])
  })
})

/** The lead run that finished `acme/seed#7`, ended when {@link ownItem} marks the item done. */
const SETTLING = {
  issue: `acme/seed#7`,
  status: 2,
  start: at(`12T00:00`),
  end: at(`12T01:00`),
  result: { summary: `Shipped the form.`, prs: [`https://github.com/acme/seed/pull/8`] },
}
const SETTLED = [SETTLING.issue, SETTLING.result.prs, SETTLING.result.summary]

Deno.test(`a done item shows its finishing lead run's PRs, not a later read-only run's`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `seed`)
    await insertOwnRun(sql, { id: uuidV7(), ...SETTLING, end: at(`12T00:40`) })
    // It ended before the item's last change too, so only its mode tells it apart.
    await insertOwnRun(sql, {
      id: uuidV7(),
      issue: `acme/seed#7`,
      mode: 1,
      status: 2,
      start: at(`12T00:45`),
      end: at(`12T00:50`),
      result: { summary: `Read the issue.` },
    })
    await ownItem(sql, `acme/seed#7`, 6, { lastRun: 2 })
    const facts = await readDigest(sql, SINCE, NOW)
    expect(facts.done.map((d) => [d.issue, d.prs, d.summary])).toEqual([SETTLED])
  })
})

Deno.test(`a done item shows its finishing lead run's PRs, not a lead run that failed after it was done`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `seed`)
    await insertOwnRun(sql, { id: uuidV7(), ...SETTLING })
    await insertOwnRun(sql, {
      id: uuidV7(),
      issue: `acme/seed#7`,
      status: 6,
      start: at(`12T01:30`),
      end: at(`12T02:00`),
      result: { summary: `Failed.` },
    })
    await ownItem(sql, `acme/seed#7`, 6, { lastRun: 2 })
    const facts = await readDigest(sql, SINCE, NOW)
    expect(facts.done.map((d) => [d.issue, d.prs, d.summary])).toEqual([SETTLED])
  })
})

Deno.test(`a done item whose only lead run ended after it was done shows that run, not an earlier read-only run`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `seed`)
    await insertOwnRun(sql, {
      id: uuidV7(),
      issue: `acme/seed#7`,
      mode: 1,
      status: 2,
      start: at(`12T00:00`),
      end: at(`12T00:30`),
      result: { summary: `Read the issue.` },
    })
    await insertOwnRun(sql, { id: uuidV7(), ...SETTLING, end: at(`12T01:30`) })
    await ownItem(sql, `acme/seed#7`, 6, { lastRun: 2 })
    const facts = await readDigest(sql, SINCE, NOW)
    expect(facts.done.map((d) => [d.issue, d.prs, d.summary])).toEqual([SETTLED])
  })
})

Deno.test(`a running own run costs its estimate in the report, as today's spend counts it`, async () => {
  await withSchema(async (sql) => {
    await insertOwnRun(sql, {
      id: uuidV7(),
      status: 1,
      start: at(`12T02:00`),
      end: null,
      cost: null,
      estimate: 1_200_000,
    })
    const facts = await readDigest(sql, SINCE, NOW)
    expect(facts.runs.map((r) => r.costMicros)).toEqual([1_200_000])
    expect(facts.todayMicros).toBe(1_200_000)
  })
})

Deno.test(`an ended own run costs its cost in the report, not its estimate`, async () => {
  await withSchema(async (sql) => {
    await insertOwnRun(sql, { ...ownRun(), estimate: 900_000 })
    expect((await readDigest(sql, SINCE, NOW)).runs.map((r) => r.costMicros)).toEqual([2_500_000])
  })
})

/** A decision the tick recorded for `project` at `time`. */
const decision = (sql: postgres.Sql, project: string, kind: DecisionKind, time: string) =>
  sql`INSERT INTO tick_decisions (id, tick_id, at, project, kind, reason)
    VALUES (${uuidV7()}, ${uuidV7()}, ${at(time)}, ${project}, ${kind}, 'test')`

Deno.test(`a done item of a project set back to shadow mode is left out, as on the dashboard`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `shop`, true)
    await decision(sql, `shop`, DecisionKind.Start, `11T23:00`)
    await ownItem(sql, `acme/shop#8`, 6, { lastRun: 2 })
    expect((await readDigest(sql, SINCE, NOW)).done).toEqual([])
  })
})

Deno.test(`a waiting item of a shadow project is left out when the tick only would have started work`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `shop`, true)
    await decision(sql, `shop`, DecisionKind.WouldStart, `11T23:00`)
    await ownItem(sql, `acme/shop#8`, 2)
    expect((await readDigest(sql, SINCE, NOW)).waiting).toEqual([])
  })
})

Deno.test(`a waiting item of a shadow project is left out when the tick started work there only before the window`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `shop`, true)
    await decision(sql, `shop`, DecisionKind.Start, `11T20:00`)
    await ownItem(sql, `acme/shop#8`, 2)
    expect((await readDigest(sql, SINCE, NOW)).waiting).toEqual([])
  })
})

Deno.test(`a waiting item of a project set back to shadow mode is kept, its mirrored copy hidden`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `shop`, true)
    await decision(sql, `shop`, DecisionKind.Start, `11T23:00`)
    await ownItem(sql, `acme/shop#9`, 2, { waitsOn: [`acme/shop#1`] })
    await queue(sql, `acme/shop#9`, `waiting`, `12T00:00`)
    const facts = await readDigest(sql, SINCE, NOW)
    expect(facts.waiting.map((w) => [w.issue, w.waitsOn])).toEqual([
      [`acme/shop#9`, [`acme/shop#1`]],
    ])
  })
})

Deno.test(`a tick's load hold counts when a project set back to shadow mode started work in the window`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `shop`, true)
    await decision(sql, `shop`, DecisionKind.Continue, `11T22:00`)
    await tickHold(sql, `11T23:00`)
    expect((await readDigest(sql, SINCE, NOW)).loadHolds.map((h) => h.value)).toEqual([12])
  })
})

Deno.test(`a waiting item shows what it waits on, its closed blockers marked closed`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `ringmaster-next`)
    const runId = uuidV7()
    await insertOwnRun(sql, {
      id: runId,
      issue: `acme/ringmaster-next#205`,
      status: 5,
      start: at(`12T00:00`),
      end: at(`12T01:00`),
      result: { prs: [`https://github.com/spy4x/ringmaster-next/pull/210`] },
    })
    await ownItem(sql, `acme/ringmaster-next#205`, 2, {
      runId,
      waitsOn: [`acme/ringmaster-next#204`, `acme/ringmaster-next#300`],
    })
    const link = (to: string, open: boolean) =>
      sql`INSERT INTO issue_links (from_issue, to_issue, kind, open, at)
        VALUES ('acme/ringmaster-next#205', ${to}, 'blocked_by', ${open}, ${at(`11T00:00`)})`
    await link(`acme/ringmaster-next#204`, false)
    await link(`acme/ringmaster-next#300`, true)
    // A mirrored item whose blocker is done in the mirror's queue.
    await queue(sql, `acme/seed#9`, `waiting`, `12T00:00`, { waitsOn: [`acme/seed#10`] })
    await queue(sql, `acme/seed#10`, `done`, `11T10:00`)
    const facts = await readDigest(sql, SINCE, NOW)
    expect(facts.waiting.map((w) => [w.issue, w.waitsOn, w.prs])).toEqual([
      [`acme/seed#9`, [`acme/seed#10${CLOSED_MARK}`], []],
      [
        `acme/ringmaster-next#205`,
        [`acme/ringmaster-next#204${CLOSED_MARK}`, `acme/ringmaster-next#300`],
        [`https://github.com/spy4x/ringmaster-next/pull/210`],
      ],
    ])
  })
})

Deno.test(`a blocker a tick found closed on GitHub shows as closed, its old open link and no link alike`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `seed`)
    const item = { issue: `acme/seed#20`, waitsOn: [`acme/seed#21`, `acme/Seed#22`] }
    await ownItem(sql, item.issue, 2, { waitsOn: item.waitsOn })
    // #21 was linked while open; #22 came from "Needs first" text and has no link yet.
    await sql`INSERT INTO issue_links (from_issue, to_issue, kind, open, at)
      VALUES (${item.issue}, 'acme/seed#21', 'blocked_by', true, ${at(`11T00:00`)})`
    const closed = { open: false, title: `Done` }
    await sql.begin(async (tx) =>
      saveBlockerStates(
        tx,
        [item],
        new Map([[`acme/seed#21`, closed], [`acme/seed#22`, closed]]),
        await readLinkVersions(tx),
        at(`12T02:00`),
      )
    )
    expect((await readDigest(sql, SINCE, NOW)).waiting.map((w) => w.waitsOn)).toEqual([
      [`acme/seed#21${CLOSED_MARK}`, `acme/Seed#22${CLOSED_MARK}`],
    ])
  })
})

Deno.test(`a blocker's newer related link, in either engine's table, never reopens it`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `seed`)
    const item = { issue: `acme/seed#20`, waitsOn: [`acme/seed#21`] }
    await ownItem(sql, item.issue, 2, { waitsOn: item.waitsOn })
    await sql`INSERT INTO issue_links (from_issue, to_issue, kind, open, at)
      VALUES (${item.issue}, 'acme/seed#21', 'blocked_by', false, ${at(`11T00:00`)})`
    // Newer rows of another kind say open: only a blocked_by link tells the blocker's state.
    await sql`INSERT INTO issue_links (from_issue, to_issue, kind, open, at)
      VALUES (${item.issue}, 'acme/seed#21', 'related', true, ${at(`12T01:00`)})`
    await sql`INSERT INTO engine_issue_links (from_issue, to_issue, kind, open, seen_at)
      VALUES (${item.issue}, 'acme/seed#21', 'related', true, ${at(`12T02:00`)})`
    expect((await readDigest(sql, SINCE, NOW)).waiting.map((w) => w.waitsOn)).toEqual([
      [`acme/seed#21${CLOSED_MARK}`],
    ])
  })
})

Deno.test(`this engine's blocker link wins over a newer mirrored one, which stands alone`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `seed`)
    const item = { issue: `acme/seed#20`, waitsOn: [`acme/seed#21`, `acme/seed#22`] }
    await ownItem(sql, item.issue, 2, { waitsOn: item.waitsOn })
    // `at` is when the link last changed, so an untouched own link can be older than the frozen copy.
    await sql`INSERT INTO issue_links (from_issue, to_issue, kind, open, at)
      VALUES (${item.issue}, 'acme/seed#21', 'blocked_by', false, ${at(`11T00:00`)})`
    for (const [to, open] of [[`acme/seed#21`, true], [`acme/seed#22`, false]] as const) {
      await sql`INSERT INTO engine_issue_links (from_issue, to_issue, kind, open, seen_at)
        VALUES (${item.issue}, ${to}, 'blocked_by', ${open}, ${at(`12T00:00`)})`
    }
    expect((await readDigest(sql, SINCE, NOW)).waiting.map((w) => w.waitsOn)).toEqual([
      [`acme/seed#21${CLOSED_MARK}`, `acme/seed#22${CLOSED_MARK}`],
    ])
  })
})

Deno.test(`an issue the old engine finished stays merged when the new queue only dropped it`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `seed`)
    await queue(sql, `acme/seed#11`, `done`, `12T00:30`)
    // The tick drops an issue that closed: a plan, not work the new engine did.
    await ownItem(sql, `acme/seed#11`, 3)
    expect((await readDigest(sql, SINCE, NOW)).done.map((d) => d.issue)).toEqual([
      `acme/seed#11`,
    ])
  })
})

Deno.test(`a blocker done in the new engine's queue is marked closed`, async () => {
  await withSchema(async (sql) => {
    await queue(sql, `acme/seed#12`, `waiting`, `12T00:00`, { waitsOn: [`acme/seed#13`] })
    await ownItem(sql, `acme/seed#13`, 6)
    expect((await readDigest(sql, SINCE, NOW)).waiting.map((w) => w.waitsOn)).toEqual([
      [`acme/seed#13${CLOSED_MARK}`],
    ])
  })
})

Deno.test(`only the new engine's open lessons are listed, not the switched off engine's`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO engine_lessons (id, at, kind, minutes, tokens, detail)
      VALUES (${uuidV7()}, ${at(`11T14:00`)}, 'ci-wait', 30, 100, 'Old engine waited')`
    await sql`INSERT INTO lessons (id, at, kind, minutes, tokens, detail)
      VALUES (${uuidV7()}, ${at(`11T12:00`)}, 'ci-wait', 15, 50, 'New engine waited')`
    await sql`INSERT INTO lessons (id, at, kind, minutes, detail, status)
      VALUES (${uuidV7()}, ${at(`11T13:00`)}, 'ci-wait', 99, 'Closed one', 'closed')`
    expect((await readDigest(sql, SINCE, NOW)).lessons).toEqual([
      {
        kind: `ci-wait`,
        open: 1,
        minutes: 15,
        tokens: 50,
        detail: `New engine waited`,
        runId: null,
      },
    ])
  })
})

/** A held tick pass of the new engine at `time`. */
const tickHold = (sql: postgres.Sql, time: string, value = 12) =>
  sql`INSERT INTO tick_load_holds (tick_id, at, signal, value, lim, let_through)
    VALUES (${uuidV7()}, ${at(time)}, 'cpu-pressure', ${value}, 10, ${sql.json([`continue x`])})`

Deno.test(`a tick's load hold in the window counts with a live project, after the mirrored ones`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `ringmaster-next`)
    await tickHold(sql, `11T23:00`)
    await sql`INSERT INTO engine_load_holds (source_rowid, at, signal, value)
      VALUES (1, ${at(`11T22:00`)}, 'load', 9)`
    expect((await readDigest(sql, SINCE, NOW)).loadHolds).toEqual([
      { signal: `load`, value: 9, limit: null, letThrough: 0 },
      { signal: `cpu-pressure`, value: 12, limit: 10, letThrough: 1 },
    ])
  })
})

Deno.test(`a tick's load hold is left out with no live project`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `seed`, true)
    await tickHold(sql, `11T23:00`)
    expect((await readDigest(sql, SINCE, NOW)).loadHolds).toEqual([])
  })
})

Deno.test(`a tick's load hold before the window or at or after now is left out`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `ringmaster-next`)
    await tickHold(sql, `11T20:59`)
    await tickHold(sql, `12T03:00`)
    expect((await readDigest(sql, SINCE, NOW)).loadHolds).toEqual([])
  })
})

Deno.test(`a tick's load hold within 5 minutes of a mirrored one is the same hold, counted once`, async () => {
  await withSchema(async (sql) => {
    await liveProject(sql, `ringmaster-next`)
    await sql`INSERT INTO engine_load_holds (source_rowid, at, signal, value)
      VALUES (1, ${at(`11T22:00`)}, 'load', 9)`
    await tickHold(sql, `11T22:04`, 13)
    await tickHold(sql, `11T22:06`, 14)
    expect((await readDigest(sql, SINCE, NOW)).loadHolds.map((h) => h.value)).toEqual([9, 14])
  })
})

Deno.test(`two groups and the projects of no group each get their section of the window`, async () => {
  await withSchema(async (sql) => {
    // Engine tests owns `personal` at its $1000 limit; Client owns `work` and `shop` at $1.
    await accountInGroup(sql, `personal`)
    const client = await otherGroup(sql)
    await accountInGroup(sql, `work`, client)
    await onAccount(sql, `shop`, `work`)
    await sql`UPDATE group_daily_limits SET usd = 1 WHERE group_id = ${client}`
    // A new-engine run of no project counts for the group of its account, `personal`.
    await insertOwnRun(sql, { id: uuidV7(), status: 2, start: at(`12T00:00`), end: at(`12T00:30`) })
    // A new-engine run on `personal` of a Client project counts for Client.
    await insertOwnRun(sql, {
      id: uuidV7(),
      issue: `acme/shop#2`,
      status: 2,
      start: at(`12T00:00`),
      end: at(`12T01:00`),
    })
    // A run in both tables counts once.
    const both = uuidV7()
    await insertRun(sql, plainRun({ id: both, issue: `acme/shop#3` }))
    await insertOwnRun(sql, {
      id: both,
      issue: `acme/shop#3`,
      status: 2,
      start: at(`12T00:00`),
      end: at(`12T00:10`),
    })
    // A mirrored run of a project of no group, and one before the window, which is left out.
    await insertRun(sql, plainRun({ issue: `acme/zond#1`, costMicros: 400_000 }))
    await insertRun(sql, plainRun({ start: at(`11T10:00`), end: at(`11T11:00`) }))
    const facts = await readDigest(sql, SINCE, NOW)
    const done = [`acme/shop#9`, `acme/zond#4`].map((issue) => ({
      issue,
      title: `t`,
      prs: [],
      summary: null,
      dependents: [],
    }))
    const groups = await readGroupSections(sql, SINCE, NOW, done)
    expect(groups).toEqual([
      {
        name: `Client`,
        runs: 2,
        merged: 1,
        windowMicros: 5_000_000,
        todayMicros: 5_000_000,
        limitUsd: 1,
        held: true,
      },
      {
        name: `Engine tests`,
        runs: 1,
        merged: 0,
        windowMicros: 2_500_000,
        todayMicros: 2_500_000,
        limitUsd: 1000,
        held: false,
      },
      {
        name: null,
        runs: 1,
        merged: 1,
        windowMicros: 400_000,
        todayMicros: 0,
        limitUsd: 0,
        held: false,
      },
    ])
    expect(digestText({ ...facts, obstacles: [], groups })).toContain(
      [
        `The loop is running.`,
        ``,
        `Group Client`,
        `- 2 runs, 1 merged, $5.00 spent in the window`,
        `- Today: $5.00 of $1, held`,
        ``,
        `Group Engine tests`,
        `- 1 run, 0 merged, $2.50 spent in the window`,
        `- Today: $2.50 of $1000`,
        ``,
        `No group`,
        `- 1 run, 1 merged, $0.40 spent in the window`,
        ``,
        `Runs`,
      ].join(`\n`),
    )
  })
})

/** A red streak of `repo` that began `hours` before {@link NOW}, with its fix issue. */
async function redStreak(sql: postgres.Sql, repo: string, hours: number, issue: string | null) {
  const since = new Date(NOW.getTime() - hours * 3_600_000)
  await sql`INSERT INTO tick_red_mains (repo, pipeline, issue, since)
    VALUES (${repo}, 7, ${issue}, ${since})`
  return since
}

Deno.test(`a red main over 3 hours old is listed with how its fix waits, oldest first`, async () => {
  await withSchema(async (sql) => {
    const queued = await redStreak(sql, `acme/queued`, 4, `ACME/queued#1`)
    const held = await redStreak(sql, `acme/held`, 5, `acme/held#2`)
    const running = await redStreak(sql, `acme/running`, 6, `acme/running#3`)
    const gone = await redStreak(sql, `acme/gone`, 7, `acme/gone#4`)
    const none = await redStreak(sql, `acme/none`, 8, null)
    await ownItem(sql, `acme/queued#1`, 1)
    await ownItem(sql, `acme/held#2`, 2, { reason: `waits on acme/held#9` })
    await ownItem(sql, `acme/running#3`, 1)
    await sql`UPDATE queue_items SET status = 4, run_id = ${uuidV7()}, lease_until = ${NOW}
      WHERE issue = 'acme/running#3'`
    expect(await readRedMains(sql, NOW)).toEqual([
      { since: none, line: `main of acme/none is red and has no fix issue yet.` },
      {
        since: gone,
        line: `main of acme/gone is red; its fix acme/gone#4 is held: not in the queue.`,
      },
      { since: running, line: `main of acme/running is red; its fix acme/running#3 is running.` },
      {
        since: held,
        line: `main of acme/held is red; its fix acme/held#2 is held: waits on acme/held#9.`,
      },
      { since: queued, line: `main of acme/queued is red; its fix ACME/queued#1 is queued.` },
    ])
  })
})

Deno.test(`a red main 3 hours old or younger is not listed`, async () => {
  await withSchema(async (sql) => {
    await redStreak(sql, `acme/young`, 2, `acme/young#1`)
    await redStreak(sql, `acme/edge`, 3, `acme/edge#1`)
    expect(await readRedMains(sql, NOW)).toEqual([])
  })
})

Deno.test(`a red streak written without a start begins now`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO tick_red_mains (repo, pipeline) VALUES ('acme/new', 7)`
    const [{ fresh }] = await sql`SELECT since > now() - interval '1 minute' AS fresh
      FROM tick_red_mains`
    expect(fresh).toBe(true)
  })
})

/** A run named `retro` that started at `iso` and ended with `status`. */
async function retroRun(sql: postgres.Sql, iso: string, status = RunStatus.Done) {
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status)
    VALUES (${uuidV7()}, 'retro', 2, 'opus', 'high', '/w', 3600, 1, 1, ${new Date(iso)},
      ${new Date(iso)}, ${status})`
}

/** 10:00 on 2026-12-23 in the installation's zone, UTC+7, and 48 hours before. */
const REPORT_NOW = new Date(`2026-12-23T03:00:00.000Z`)
const REPORT_SINCE = new Date(`2026-12-21T03:00:00.000Z`)

/** The missed days of the 48 hours before {@link REPORT_NOW} after retros `runs`. */
async function missedAfter(...runs: [string, RunStatus?][]): Promise<string[]> {
  let missed: string[] = []
  await withSchema(async (sql) => {
    for (const [iso, status] of runs) await retroRun(sql, iso, status)
    missed = await readMissedRetros(sql, REPORT_SINCE, REPORT_NOW)
  })
  return missed
}

/** A counted retro on 2026-12-19, before every day of the window. */
const EARLIER: [string] = [`2026-12-19T03:00:00.000Z`]
/** A counted retro on 2026-12-22. */
const ON_22: [string] = [`2026-12-22T03:00:00.000Z`]

Deno.test(`a day with a counted retro is not named as missed`, async () => {
  expect(await missedAfter(EARLIER, [`2026-12-21T03:00:00.000Z`], ON_22)).toEqual([])
})

Deno.test(`a day whose retros all failed or hit the usage limit is named as missed`, async () => {
  expect(
    await missedAfter(
      EARLIER,
      [`2026-12-21T03:00:00.000Z`, RunStatus.Failed],
      [`2026-12-21T04:00:00.000Z`, RunStatus.Limited],
      ON_22,
    ),
  ).toEqual([`2026-12-21`])
})

Deno.test(`a day with no retro is named as missed`, async () => {
  expect(await missedAfter(EARLIER, ON_22)).toEqual([`2026-12-21`])
})

Deno.test(`two missed days of a 48 hour window are both named, oldest first, and never today`, async () => {
  expect(await missedAfter(EARLIER)).toEqual([`2026-12-21`, `2026-12-22`])
})

Deno.test(`a day with no counted retro before it is not named as missed`, async () => {
  expect(await missedAfter()).toEqual([])
  expect(await missedAfter([`2026-12-19T03:00:00.000Z`, RunStatus.Failed])).toEqual([])
  expect(await missedAfter([`2026-12-21T03:00:00.000Z`])).toEqual([`2026-12-22`])
  // The first retro ever ran on the 22nd, so the empty 21st before it is not named.
  expect(await missedAfter(ON_22)).toEqual([])
})

Deno.test(`a retro at 17:05 UTC counts for the next day in the installation's zone`, async () => {
  expect(await missedAfter(EARLIER, [`2026-12-21T17:05:00.000Z`])).toEqual([`2026-12-21`])
})
