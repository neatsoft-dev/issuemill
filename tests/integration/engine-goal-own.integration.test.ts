/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { applyMigrations } from "./migrations.ts"

/**
 * `v_session_kind` and `v_goal` count the new engine's own tables (`runs`, `queue_items`) beside
 * the mirror's `engine_*` ones, a run or an issue in both once (docs/engine-mirror.md). Needs
 * `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`; it fails when they are missing rather than
 * skipping.
 */

/** 05:00 UTC is noon on the same engine day (Asia/Ho_Chi_Minh). */
const DAY = `2026-11-20`
const NOON = new Date(`${DAY}T05:00:00.000Z`)

async function withSchema(body: (sql: postgres.Sql) => Promise<void>): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_goal_own_test_${uuidV7().replaceAll(`-`, ``)}`
  const sql = postgres({
    ...settings,
    max: 2,
    connection: { options: `-c search_path=${schema}` },
    onnotice: () => {},
  })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql)
    await body(sql)
  } finally {
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** A run of the new engine; `status` and `mode` as `RunStatus` and `RunMode` number them. */
async function ownRun(
  sql: postgres.Sql,
  over: {
    id?: string
    mode?: number
    status?: number
    costMicros?: number | null
    estimateMicros?: number
    result?: postgres.JSONValue
  } = {},
): Promise<string> {
  const id = over.id ?? uuidV7()
  const status = over.status ?? 2
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, cost_micros, estimate_micros, result)
    VALUES (${id}, 'lead', ${over.mode ?? 3}, 'opus', 'medium', '/home/me/sync/code', 600,
      1000000, 10, ${NOON}, ${status === 1 ? null : NOON}, ${status},
      ${over.costMicros === undefined ? 1_000_000 : over.costMicros}, ${over.estimateMicros ?? 0},
      ${over.result === undefined ? null : sql.json(over.result)})`
  return id
}

/** A run the mirror copied from the old engine. */
async function mirroredRun(
  sql: postgres.Sql,
  over: { id?: string; costMicros?: number; status?: string } = {},
): Promise<string> {
  const id = over.id ?? uuidV7()
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, deadline_sec,
      budget_micros, max_turns, allow, started_at, ended_at, status, cost_micros)
    VALUES (${id}, 'lead', 3, 'opus', 'medium', '/home/me/sync/code', 600, 1000000, 10, '[]',
      ${NOON}, ${NOON}, ${over.status ?? `done`}, ${over.costMicros ?? 1_000_000})`
  return id
}

async function session(
  sql: postgres.Sql,
  id: string,
  over: { parent?: string; subagent?: boolean } = {},
) {
  await sql`INSERT INTO engine_sessions (id, transcript_session, parent_id, is_subagent, project,
      started_at, ended_at)
    VALUES (${id}, ${id}, ${over.parent ?? null}, ${over.subagent ?? false}, 'ringmaster-next',
      ${NOON}, ${NOON})`
}

const project = (sql: postgres.Sql, name: string, shadow: boolean) =>
  sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES (${name}, ${shadow}, now())`

/** A queue item of the new engine; `status` as `QueueStatus` numbers it, 6 done. */
async function ownItem(
  sql: postgres.Sql,
  issue: string,
  over: { status?: number; lastRunStatus?: number | null; reason?: string; merges?: unknown } = {},
) {
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason,
      merges, last_run_status, planned_at, updated_at)
    VALUES (${uuidV7()}, ${issue}, ${issue.split(`/`)[1].split(`#`)[0]}, 'Own item', 'backlog', 1,
      ${over.status ?? 6}, ${over.reason ?? null},
      ${over.merges === undefined ? null : sql.json(over.merges as postgres.JSONValue)},
      ${over.lastRunStatus === undefined ? 2 : over.lastRunStatus}, ${NOON}, ${NOON})`
}

async function mirroredDone(sql: postgres.Sql, issue: string) {
  await sql`INSERT INTO engine_queue (issue, title, source, rank, status, planned_at, updated_at)
    VALUES (${issue}, 't', 'backlog', 1, 'done', ${NOON}, ${NOON})`
}

async function kindOf(sql: postgres.Sql, id: string) {
  const [row] = await sql`SELECT kind, run_id::text FROM v_session_kind WHERE id = ${id}`
  return row
}

async function goal(sql: postgres.Sql) {
  const [row] = await sql`SELECT merged_issues::int, cost_usd, runs_done::int,
      runs_handed::int, runs_parked::int, runs_waiting::int, runs_blocked::int
    FROM v_goal WHERE day = ${DAY}`
  return row ?? null
}

Deno.test(`a session whose id is a new-engine run is headless with that run`, async () => {
  await withSchema(async (sql) => {
    const id = await ownRun(sql)
    await session(sql, id)
    expect(await kindOf(sql, id)).toEqual({ kind: `headless`, run_id: id })
    const [row] = await sql`SELECT kind, cost_usd FROM v_sessions WHERE id = ${id}`
    expect(row).toEqual({ kind: `headless`, cost_usd: 0 })
  })
})

Deno.test(`a session whose id is a mirrored run only stays headless`, async () => {
  await withSchema(async (sql) => {
    const id = await mirroredRun(sql)
    await session(sql, id)
    expect(await kindOf(sql, id)).toEqual({ kind: `headless`, run_id: id })
  })
})

Deno.test(`a session of neither engine's runs is interactive`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await session(sql, id)
    expect(await kindOf(sql, id)).toEqual({ kind: `interactive`, run_id: null })
  })
})

Deno.test(`a subagent of a new-engine run is a subagent`, async () => {
  await withSchema(async (sql) => {
    const parent = await ownRun(sql)
    await session(sql, parent)
    await session(sql, `${parent}:agent`, { parent, subagent: true })
    expect((await kindOf(sql, `${parent}:agent`)).kind).toBe(`subagent`)
  })
})

Deno.test(`an issue a new-engine run finished in a live project counts as merged on its day`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `ringmaster-next`, false)
    await ownItem(sql, `spy4x/ringmaster-next#1`)
    expect((await goal(sql))?.merged_issues).toBe(1)
  })
})

Deno.test(`an issue dropped as closed with a parked run's merges counts as merged`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `ringmaster-next`, false)
    const merges = [{ pr: `https://github.com/spy4x/ringmaster-next/pull/2`, head: `abc` }]
    await ownItem(sql, `spy4x/ringmaster-next#1`, {
      status: 3,
      reason: `closed`,
      lastRunStatus: 3,
      merges,
    })
    // Dropped as closed without merges, or as no longer a candidate: nothing merged.
    await ownItem(sql, `spy4x/ringmaster-next#3`, { status: 3, reason: `closed`, lastRunStatus: 3 })
    await ownItem(sql, `spy4x/ringmaster-next#4`, {
      status: 3,
      reason: `no longer a candidate`,
      lastRunStatus: 3,
      merges,
    })
    expect((await goal(sql))?.merged_issues).toBe(1)
  })
})

Deno.test(`a done item carried over from the old queue, with no run of its own, is not counted`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `ringmaster-next`, false)
    await ownItem(sql, `spy4x/ringmaster-next#1`, { lastRunStatus: null })
    expect(await goal(sql)).toBeNull()
  })
})

Deno.test(`a done item of a project in shadow mode is not counted`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `seed`, true)
    await ownItem(sql, `spy4x/seed#1`)
    expect(await goal(sql)).toBeNull()
  })
})

Deno.test(`an issue done in both queues counts once, whatever its letter case`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `ringmaster-next`, false)
    await ownItem(sql, `spy4x/ringmaster-next#1`)
    await mirroredDone(sql, `Spy4x/Ringmaster-next#1`)
    expect((await goal(sql))?.merged_issues).toBe(1)
  })
})

Deno.test(`an issue done in the mirrored queue only counts, as before`, async () => {
  await withSchema(async (sql) => {
    await mirroredDone(sql, `spy4x/seed#1`)
    expect((await goal(sql))?.merged_issues).toBe(1)
  })
})

Deno.test(`a run in both engines' tables costs once, and both engines' runs add up`, async () => {
  await withSchema(async (sql) => {
    const both = await mirroredRun(sql, { costMicros: 2_000_000 })
    await ownRun(sql, { id: both, costMicros: 2_000_000 })
    await ownRun(sql, { costMicros: 500_000 })
    expect((await goal(sql))?.cost_usd).toBe(2.5)
  })
})

Deno.test(`a new-engine run without a final cost counts its estimate`, async () => {
  await withSchema(async (sql) => {
    await ownRun(sql, { costMicros: null, estimateMicros: 750_000 })
    expect((await goal(sql))?.cost_usd).toBe(0.75)
  })
})

Deno.test(`a new-engine lead run parked with a merge list counts as handed`, async () => {
  await withSchema(async (sql) => {
    await ownRun(sql, { status: 3, result: { merge: [{ pr: `p` }] } })
    await ownRun(sql, { status: 3, result: { merge: [] } })
    expect(await goal(sql)).toMatchObject({ runs_handed: 1, runs_parked: 1 })
  })
})

Deno.test(`each new-engine lead run counts under its status, a run in both tables once`, async () => {
  await withSchema(async (sql) => {
    for (const status of [2, 3, 4, 5]) await ownRun(sql, { status })
    const both = await mirroredRun(sql, { status: `done` })
    await ownRun(sql, { id: both, status: 2 })
    expect(await goal(sql)).toMatchObject({
      runs_done: 2,
      runs_parked: 1,
      runs_blocked: 1,
      runs_waiting: 1,
      runs_handed: 0,
    })
  })
})

Deno.test(`a new-engine read or write run is no lead run outcome`, async () => {
  await withSchema(async (sql) => {
    await ownRun(sql, { mode: 1 })
    await ownRun(sql, { mode: 2 })
    expect(await goal(sql)).toMatchObject({ runs_done: 0, runs_parked: 0 })
  })
})
