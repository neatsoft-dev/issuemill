/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { mirrorEngine } from "@server/engine-mirror/mirror.ts"
import { OLD_ENGINE_TABLES } from "@server/engine-mirror/tables.ts"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-mirror/change-notify.ts"
import { createOldEngine, insertRow, RUN_ID } from "@server/engine-mirror/testing/old-engine.ts"
import { readEngineOverview } from "@server/engine-overview/read-overview.ts"
import { FIXTURE_NOW, insertOverviewFixture } from "@server/engine-overview/testing/fixture.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * The dashboard's read model (docs/engine-overview.md) on a Postgres the mirror just filled from
 * the old engine's shape, and the notification a pass sends. The pinned numbers are what the old
 * engine's `readDashboard` answered for the same fixture at the same moment, in the engine's zone
 * (the parity table in the PR that added this file). Needs `DB_HOST`, `DB_USER`, `DB_PASS` and
 * `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const ENGINE_MIGRATIONS = [
  `2026_12_16_0004_engine_tables.sql`,
  `2026_12_16_0005_engine_transcripts.sql`,
]

/**
 * Runs `body` on a fresh schema with the engine tables. `app` reads that schema the way the API
 * does, through a client with `postgres.camel`, which renames columns and the keys of JSON values.
 */
async function withSchema(
  body: (sql: postgres.Sql, app: postgres.Sql) => Promise<void>,
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_overview_test_${uuidV7().replaceAll(`-`, ``)}`
  const sql = postgres({
    ...settings,
    max: 4,
    connection: { options: `-c search_path=${schema}` },
    onnotice: () => {},
  })
  const app = postgres({
    ...settings,
    max: 2,
    transform: postgres.camel,
    connection: { options: `-c search_path=${schema}` },
    onnotice: () => {},
  })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql, ENGINE_MIGRATIONS)
    await body(sql, app)
  } finally {
    await app.end({ timeout: 5 })
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

async function mirrored(sql: postgres.Sql) {
  const db = createOldEngine()
  insertOverviewFixture(db)
  // The transcript tables too, which the transcript import fills on the homelab.
  const result = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)
  if (!result.success) throw new Error(`the pass failed: ${result.error}`)
  return db
}

/** Waits until `check` holds, for at most `ms`; the notification arrives on its own connection. */
async function until(check: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

Deno.test(`the overview of a mirrored fixture, read through the API's camelCase client, gives the old dashboard's numbers`, async () => {
  await withSchema(async (sql, app) => {
    await mirrored(sql)
    const overview = await readEngineOverview(app, new Date(FIXTURE_NOW))
    expect(await readEngineOverview(sql, new Date(FIXTURE_NOW))).toEqual(overview)

    expect(overview.now).toBe(FIXTURE_NOW)
    expect(overview.empty).toBe(false)
    expect(overview.todayUsd).toBe(121.25)
    expect(overview.banner).toEqual({
      now: FIXTURE_NOW,
      paused: `two failed runs in a row`,
      todayUsd: 121.25,
      budgetUsd: 200,
      runs: [
        {
          id: RUN_ID,
          issue: `spy4x/ringmaster#49`,
          status: `running`,
          startedAt: `2026-11-11T20:52:52.552Z`,
          costUsd: 1.25,
        },
        {
          id: `01a1cc62-7632-750d-be7e-f3d10bd7a56e`,
          issue: `spy4x/seed#5`,
          status: `failed`,
          startedAt: `2026-11-11T18:00:00.000Z`,
          costUsd: 120,
        },
      ],
      stalls: [`2026-11-11T20:15:02.250Z`],
      lastImport: `2026-11-11T21:10:00.500Z`,
    })
    expect(overview.kpis).toEqual({
      merged7: 2,
      cost7: 125.45,
      merged30: 2,
      cost30: 125.45,
      runsToday: 2,
      runningNow: 1,
      failed7: 1,
    })

    const { days, kinds } = overview.daily
    expect([days.length, days[0], days[29]]).toEqual([30, `2026-10-14`, `2026-11-12`])
    expect(Object.keys(kinds).sort()).toEqual([`headless`, `interactive`, `subagent`])
    expect([kinds.headless[29], kinds.subagent[29], kinds.interactive[28]]).toEqual([
      0.153333,
      0.050001,
      0.000007,
    ])
    expect(Object.values(kinds).flat().reduce((sum, usd) => sum + usd, 0)).toBeCloseTo(0.203341)

    expect(overview.runs.map((run) => [run.id, run.title, run.costUsd, run.status])).toEqual([
      [RUN_ID, `Rebuild 15`, 1.25, `running`],
      [`01a1cc62-7632-750d-be7e-f3d10bd7a56e`, null, 120, `failed`],
      [`01a1b000-0000-7000-8000-000000000003`, null, 4.2, `done`],
    ])
    expect([overview.runs[0].reviewRounds, overview.runs[0].ciWaitSec]).toEqual([2, 61.6])
    expect(overview.runs[2].project).toBe(`other`)

    expect(overview.waiting).toEqual({
      rows: [{
        project: `seed`,
        kind: `blocked`,
        title: `Parked item`,
        url: null,
        issue: `spy4x/seed#7`,
        runId: `01a1cc62-7632-750d-be7e-f3d10bd7a56e`,
        reason: `needs the owner`,
        since: `2026-11-11T19:00:00.000Z`,
        ask: false,
      }],
      checkedAt: `2026-11-11T20:45:54.012Z`,
      failures: [{ repo: `spy4x/ringmaster`, at: `2026-11-11T20:40:00.000Z`, error: `HTTP 502` }],
    })

    expect(overview.queue).toEqual({
      counts: { waiting: 1, done: 2, blocked: 1 },
      open: [
        {
          issue: `spy4x/seed#7`,
          title: `Parked item`,
          status: `blocked`,
          reason: `needs the owner`,
          attempts: 2,
          prs: [`https://github.com/spy4x/seed/pull/9`],
          waitsOn: [],
        },
        {
          issue: `spy4x/ringmaster#62`,
          title: `Rebuild 15`,
          status: `waiting`,
          reason: `blocked by spy4x/ringmaster#61`,
          attempts: 0,
          prs: [],
          waitsOn: [`spy4x/ringmaster#61`],
        },
      ],
    })
  })
})

Deno.test(`an empty mirror reads as the first run, with nothing in any card`, async () => {
  await withSchema(async (sql) => {
    const overview = await readEngineOverview(sql, new Date(FIXTURE_NOW))
    expect(overview.empty).toBe(true)
    expect(overview.runs).toEqual([])
    expect(overview.queue).toEqual({ counts: {}, open: [] })
    expect(overview.waiting).toEqual({ rows: [], checkedAt: null, failures: [] })
    expect(overview.kpis.runsToday).toBe(0)
  })
})

Deno.test(`a pass that changes rows notifies once, and an unchanged pass stays silent`, async () => {
  await withSchema(async (sql) => {
    // The raw channel, not the validating listener, so a payload the listener would drop still counts.
    const heard: number[] = []
    const listener = await sql.listen(
      ENGINE_CHANGE_CHANNEL,
      (payload) => heard.push(JSON.parse(payload).changed),
    )
    try {
      const db = await mirrored(sql)
      await until(() => heard.length === 1)
      expect(heard[0]).toBeGreaterThan(0)

      const unchanged = await mirrorEngine(db, sql)
      if (!unchanged.success) throw new Error(unchanged.error)
      // A notification is sent on commit; a later one proves the silent pass sent none before it.
      insertRow(db, `meta`, { key: `max_leads`, value: `3` })
      const next = await mirrorEngine(db, sql)
      if (!next.success) throw new Error(next.error)
      await until(() => heard.length >= 2)
      expect(heard).toEqual([heard[0], 1])
    } finally {
      await listener.unlisten()
    }
  })
})
