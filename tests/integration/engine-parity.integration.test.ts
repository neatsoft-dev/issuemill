/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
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
import { DecisionKind } from "@server/engine-queue/queue.ts"
import { projectFull } from "@server/engine-queue/room.ts"
import { readReportInputs } from "@server/engine-queue/shadow-report-cli.ts"
import { Cause } from "@server/engine-parity/classify.ts"
import { main, readViews } from "@server/engine-parity/cli.ts"
import type { ParityReport } from "@server/engine-parity/parity.ts"
import { pushesSection } from "@server/engine-parity/pushes.ts"
import { readPushes } from "@server/engine-parity/read-pushes.ts"
import { readReport } from "@server/engine-parity/read-report.ts"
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
      pushes: (day: string) => readPushes(sql, day),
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
