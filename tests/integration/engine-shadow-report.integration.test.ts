/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { type Decision, DecisionKind } from "@server/engine-queue/queue.ts"
import { main, readReportInputs } from "@server/engine-queue/shadow-report-cli.ts"
import { insertDecisions } from "@server/engine-queue/store.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * The shadow report (docs/engine-queue.md) read from a real Postgres holding the mirror's tables
 * and the tick's. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in
 * docs/handoff.md); it fails when they are missing rather than skipping.
 */

const MIGRATIONS = [
  `2026_12_16_0004_engine_tables.sql`,
  `2026_12_16_0007_engine_queue.sql`,
  `2026_12_16_0008_tick_decision_kinds.sql`,
]
const DAY = `2026-11-12`
const at = (time: string) => new Date(`${DAY}T${time}:00.000Z`)

async function withSchema(body: (sql: postgres.Sql) => Promise<void>): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_shadow_test_${uuidV7().replaceAll(`-`, ``)}`
  const sql = postgres({
    ...settings,
    max: 2,
    connection: { options: `-c search_path=${schema}` },
    onnotice: () => {},
  })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql, MIGRATIONS)
    await body(sql)
  } finally {
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

const pick = (issue: string, over: Partial<Decision> = {}): Decision => ({
  kind: DecisionKind.WouldStart,
  reason: `next in the queue: backlog`,
  project: `financy`,
  issue,
  rank: 2,
  waitsOn: [],
  ...over,
})

const tickAt = (sql: postgres.Sql, time: string, decisions: Decision[]) =>
  sql.begin((tx) => insertDecisions(tx, uuidV7(), decisions, at(time)))

async function run(
  sql: postgres.Sql,
  issue: string,
  startedAt: Date,
  status = `running`,
  endedAt: Date | null = null,
) {
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
      budget_micros, max_turns, allow, started_at, ended_at, status, project)
    VALUES (${uuidV7()}, 'tick', 3, 'opus', 'medium', '/home/me/sync/code', ${issue}, 600,
      1000000, 10, '[]', ${startedAt}, ${endedAt}, ${status}, NULL)`
}

Deno.test(`the report reads one UTC day from Postgres and sorts its issues into buckets`, async () => {
  await withSchema(async (sql) => {
    await tickAt(sql, `04:55`, [pick(`spy4x/financy#1`), pick(`spy4x/financy#2`)])
    await tickAt(sql, `05:00`, [
      pick(`spy4x/financy#1`),
      pick(`spy4x/financy#3`, {
        kind: DecisionKind.Waiting,
        reason: `blocked by spy4x/financy#4`,
        waitsOn: [`spy4x/financy#4`],
      }),
    ])
    await tickAt(sql, `10:00`, [pick(`spy4x/financy#1`)])
    await tickAt(sql, `23:59`, [
      pick(``, { kind: DecisionKind.Stopped, project: null, issue: null }),
    ])
    await sql`INSERT INTO tick_decisions (id, tick_id, at, project, issue, kind, reason)
      VALUES (${uuidV7()}, ${uuidV7()}, ${new Date(`2026-11-13T00:00:00.000Z`)}, 'financy',
        'spy4x/financy#9', 1, 'the next day')`
    await run(sql, `spy4x/financy#1`, at(`01:00`), `parked`, at(`02:00`))
    await run(sql, `spy4x/financy#1`, at(`05:02`))
    await run(sql, `spy4x/financy#2`, new Date(`2026-11-11T22:00:00.000Z`))
    await run(sql, `spy4x/financy#3`, at(`06:00`), `done`, at(`07:00`))
    await run(sql, `spy4x/financy#5`, at(`03:00`), `done`, at(`04:00`))
    await sql`INSERT INTO engine_queue (issue, title, source, rank, status, planned_at, updated_at)
      VALUES ('spy4x/financy#1', 't', 'backlog', 3, 'claimed', ${at(`00:00`)}, ${at(`00:00`)})`

    const out = await main([`--day`, DAY], { read: (day) => readReportInputs(sql, day) })
    expect(out.code).toBe(0)
    expect(out.body).toEqual({
      success: true,
      output: {
        day: DAY,
        window: { from: `${DAY}T04:55:00.000Z`, to: `${DAY}T23:59:00.000Z` },
        note: null,
        projects: [{
          project: `financy`,
          both: [{
            issue: `spy4x/financy#1`,
            newAt: `${DAY}T04:55:00.000Z`,
            oldAt: `${DAY}T05:02:00.000Z`,
            oldStarts: 1,
            newReason: `would_start, rank 2: next in the queue: backlog`,
            oldReason: `old queue: backlog, rank 3, claimed; after a parked run`,
          }],
          onlyNew: [{
            issue: `spy4x/financy#2`,
            newAt: `${DAY}T04:55:00.000Z`,
            oldAt: null,
            oldStarts: 0,
            newReason: `would_start, rank 2: next in the queue: backlog`,
            oldReason:
              `not in the old queue; already running in the old engine since 2026-11-11T22:00:00.000Z`,
          }],
          onlyOld: [{
            issue: `spy4x/financy#3`,
            newAt: null,
            oldAt: `${DAY}T06:00:00.000Z`,
            oldStarts: 1,
            newReason:
              `waiting, rank 2: blocked by spy4x/financy#4 (waits on spy4x/financy#4) (row at ${DAY}T05:00:00.000Z)`,
            oldReason: `not in the old queue`,
          }],
          oldStartsOutside: 2,
        }],
      },
    })
    const empty = await main([`--day`, `2026-11-10`], { read: (day) => readReportInputs(sql, day) })
    expect(empty.body).toEqual({
      success: true,
      output: {
        day: `2026-11-10`,
        window: null,
        note: `no tick decisions on 2026-11-10 (UTC)`,
        projects: [],
      },
    })
  })
})
