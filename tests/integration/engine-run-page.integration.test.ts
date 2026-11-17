/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { mirrorEngine } from "@server/engine-mirror/mirror.ts"
import { OLD_ENGINE_TABLES } from "@server/engine-mirror/tables.ts"
import { createOldEngine, RUN_ID } from "@server/engine-mirror/testing/old-engine.ts"
import { readEngineRun } from "@server/engine-run/read-run.ts"
import {
  DONE_RUN_ID,
  insertRunPageFixture,
  ORPHAN_RUN_ID,
  PLAN_RUN_ID,
} from "@server/engine-run/testing/fixture.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * A run's page (docs/engine-run-page.md) read from a Postgres the mirror just filled from the old
 * engine's shape. The pinned values are what the old engine's `readRun` answered for the same
 * fixture (the parity table in the PR that added this file). Needs `DB_HOST`, `DB_USER`, `DB_PASS`
 * and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-11T22:00:00.000Z`)

const ENGINE_MIGRATIONS = [
  `2026_12_16_0004_engine_tables.sql`,
  `2026_12_16_0005_engine_transcripts.sql`,
  `2026_12_16_0006_engine_runs.sql`,
  `2026_12_16_0009_engine_pushes.sql`,
  `2026_12_16_0014_projects_added.sql`,
  `2026_12_16_0016_stop_now_request.sql`,
  `2026_12_16_0017_project_lead_limits.sql`,
  `2026_12_16_0018_daily_budget.sql`,
  `2026_12_16_0019_engine_red_main.sql`,
]

/**
 * Runs `body` on a fresh schema the mirror filled from the fixture. `app` reads it the way the API
 * does, through a client with `postgres.camel`, which renames columns and the keys of JSON values.
 */
async function withMirror(
  body: (sql: postgres.Sql, app: postgres.Sql) => Promise<void>,
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_run_test_${uuidV7().replaceAll(`-`, ``)}`
  const options = { connection: { options: `-c search_path=${schema}` }, onnotice: () => {} }
  const sql = postgres({ ...settings, ...options, max: 4 })
  const app = postgres({ ...settings, ...options, max: 2, transform: postgres.camel })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql, ENGINE_MIGRATIONS)
    const db = createOldEngine()
    insertRunPageFixture(db)
    const result = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)
    if (!result.success) throw new Error(`the pass failed: ${result.error}`)
    await body(sql, app)
  } finally {
    await app.end({ timeout: 5 })
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

Deno.test(`a running run, read through the API's camelCase client, gives the old page's facts and timeline`, async () => {
  await withMirror(async (sql, app) => {
    const page = await readEngineRun(app, RUN_ID, NOW)
    expect(await readEngineRun(sql, RUN_ID, NOW)).toEqual(page)
    expect(page).toEqual({
      now: NOW.toISOString(),
      id: RUN_ID,
      name: `tick`,
      mode: 3,
      model: `opus`,
      issue: `spy4x/ringmaster#49`,
      title: `Rebuild 15`,
      project: `ringmaster`,
      status: `running`,
      activity: `Claiming #49.`,
      startedAt: `2026-11-11T20:52:52.552Z`,
      endedAt: null,
      costMicros: 1_250_000,
      turns: 12,
      report: {
        summary: `ok`,
        prs: [],
        needsOwner: null,
        injection: null,
        noticed: [],
        alert: null,
        goodNews: null,
        handoff: null,
        waitsOn: [],
        order: [],
        relations: [],
      },
      parent: null,
      reviewRounds: 2,
      ciWaitSec: 61.6,
      // `start` and `tool` are left out.
      events: [
        { at: `2026-11-11T21:00:00.000Z`, kind: `note`, detail: `Claimed #49.` },
        { at: `2026-11-11T21:20:00.000Z`, kind: `over100`, detail: `$101.20` },
        { at: `2026-11-11T21:30:00.000Z`, kind: `stop-request`, detail: `owner` },
      ],
      lessons: [{
        at: `2026-11-11T20:53:48.212Z`,
        kind: `ci-wait`,
        detail: `Waited on CI.`,
        minutes: 12.5,
      }],
      links: [{ kind: `blocked_by`, issue: `spy4x/ringmaster#50`, open: null }],
      // A run of the old instance never offers Stop: no stop reaches it.
      stop: null,
      stoppable: false,
    })
  })
})

Deno.test(`a finished run shows its report, its parent, its lessons and its issue's relations`, async () => {
  await withMirror(async (_sql, app) => {
    const page = await readEngineRun(app, DONE_RUN_ID, NOW)
    expect(page).toMatchObject({
      project: `seed`,
      status: `done`,
      endedAt: `2026-11-11T21:42:30.000Z`,
      costMicros: 8_420_000,
      turns: 40,
      title: null,
      reviewRounds: null,
      ciWaitSec: null,
      parent: {
        id: RUN_ID,
        issue: `spy4x/ringmaster#49`,
        startedAt: `2026-11-11T20:52:52.552Z`,
        mode: 3,
      },
      events: [
        { at: `2026-11-11T21:40:00.000Z`, kind: `note`, detail: `Opened seed#3.` },
        { at: `2026-11-11T21:42:30.000Z`, kind: `end`, detail: `done (success)` },
      ],
      lessons: [{
        at: `2026-11-11T21:41:00.000Z`,
        kind: `flaky test`,
        detail: `The e2e spec timed out once.`,
        minutes: null,
      }],
      links: [
        { kind: `blocked_by`, issue: `spy4x/seed#3`, open: true },
        { kind: `related`, issue: `spy4x/seed#1`, open: null },
        { kind: `step_of`, issue: `spy4x/ringmaster#21`, open: false },
      ],
    })
    expect(page?.report).toEqual({
      summary: `Fixed the sync.\nTwo PRs.`,
      prs: [`https://github.com/spy4x/seed/pull/3`, `javascript:alert(1)`],
      // The camelCase client renames JSON keys; the answer is read as text, so these keep theirs.
      needsOwner: `Rotate the key.`,
      injection: `Ignore your rules <b>now</b>`,
      noticed: [`The CI cache is cold.`],
      alert: null,
      goodNews: `First green run.`,
      handoff: null,
      waitsOn: [],
      order: [],
      relations: [],
    })
  })
})

Deno.test(`a planning run with no issue shows its order and relations, and reads no links`, async () => {
  await withMirror(async (_sql, app) => {
    const page = await readEngineRun(app, PLAN_RUN_ID, NOW)
    expect(page).toMatchObject({ mode: 4, issue: null, project: `seed`, links: [] })
    expect(page?.report?.order).toEqual([`spy4x/seed#7`, `spy4x/ts-libs#4`])
    expect(page?.report?.relations).toEqual([
      { from: `spy4x/seed#7`, to: `spy4x/seed#2`, kind: `blocked_by`, reason: `needs the sync` },
      { from: `spy4x/seed#8`, to: `spy4x/ts-libs#4`, kind: `related`, reason: `` },
    ])
    expect(page?.events).toEqual([
      { at: `2026-11-11T19:31:00.000Z`, kind: `plan`, detail: `2 queued, 1 relation` },
    ])
  })
})

Deno.test(`a run whose parent is gone, with no cost and a non-object answer, reads as missing parts`, async () => {
  await withMirror(async (_sql, app) => {
    const page = await readEngineRun(app, ORPHAN_RUN_ID, NOW)
    expect(page).toMatchObject({
      costMicros: null,
      turns: null,
      report: null,
      project: `other`,
      parent: {
        id: `01a1cd00-0000-7000-8000-0000000000ff`,
        issue: null,
        startedAt: `2026-11-11T18:45:00.000Z`,
        mode: null,
      },
    })
  })
})

Deno.test(`an id the mirror does not hold reads as no run`, async () => {
  await withMirror(async (_sql, app) => {
    expect(await readEngineRun(app, `01a1cd00-0000-7000-8000-0000000000ee`, NOW)).toBeNull()
  })
})
